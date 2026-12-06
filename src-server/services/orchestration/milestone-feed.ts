/**
 * #5868: the milestone feed. A bounded, in-memory list of the moments a
 * person following several chats waits for (a turn ended, a person is
 * needed, a scheduled run settled), read by poll.
 *
 * It is not a log. Nothing is written to disk, a restart empties it, and
 * turning its Feature Preview off empties it at once. It does not run on a
 * hosted Station.
 *
 * **Partitions.** One per owner: the owner a Session's start recorded, the
 * one Station's read rules key on. A partition holds at most
 * `MILESTONE_PARTITION_CAPACITY` rows. The feed holds at most
 * `MILESTONE_MAX_PARTITIONS` partitions and never evicts one: when it is
 * full, a new owner gets no partition, that owner's moments are not kept,
 * and that owner's readers are told they missed them. One owner's activity
 * never moves, fills or removes another owner's rows.
 *
 * **Order.** Every kept moment takes the next publication position. Rows are
 * read in that order and a reader's place is a position, so a clock that
 * moves cannot reorder or skip a row. `occurredAt` is wall-clock time for
 * display and nothing else.
 *
 * **Per row.** Inside a partition every row is decided when it is read, by
 * the rules the route passes. A row the reader may not see is skipped without
 * a trace in what is returned. What remains: inside one partition, a reader
 * that falls behind is told so (`missed`) even when every row it missed was
 * one it could not have read.
 *
 * **Cursors.** A cursor is the reader's position, encrypted with a key that
 * lives as long as one run of the feed, and bound to the reader and the
 * filter it was issued for. It has one width. Anything else handed in as a
 * cursor reads as `missed: restarted`.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import {
  type Milestone,
  type MilestoneKind,
  type MilestonesMissed,
  milestoneId,
} from '@kontourai/station-contracts/milestone-feed';
import type { RunOutputRef } from '@kontourai/station-contracts/runs';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import {
  automationTargetConversationId,
  type SchedulerJob,
  type SchedulerLogEntry,
} from '@kontourai/station-contracts/scheduler';
import { canonicalTerminalOutcome } from './canonical-terminal-outcome.js';
import type { EventBus } from './event-bus.js';
import { projectSchedulerLogToRun } from './run-projection.js';
import { digestTurnOutcome } from './session-digest.js';

/**
 * Rows one partition holds. A row is a handful of short ids (about 300
 * bytes). One owner's chats publish a few per chat per hour, so five hundred
 * is a working day or more for one person: long enough to reconnect after a
 * network drop, short enough that nobody mistakes it for history.
 */
const MILESTONE_PARTITION_CAPACITY = 500;
/**
 * Partitions the feed holds: 64 owners, about 10 MB at the very most. An
 * owner is a person of this self-hosted Station (the operator, a deployment
 * account, a paired device with its own identity), so 64 is several times a
 * team sharing one Station. It is a ceiling on memory, not a working size:
 * past it nothing is evicted, a new owner simply gets no partition.
 */
const MILESTONE_MAX_PARTITIONS = 64;
/**
 * Owners remembered as refused a partition, so their readers are told. Past
 * it, every reader without a partition is told.
 */
const MILESTONE_REFUSALS_REMEMBERED = 256;

/** At most this many held polls per reader, and in all. */
const MILESTONE_READERS_MAX_PER_READER = 4;
const MILESTONE_READERS_MAX_TOTAL = 128;

/**
 * What identifies a settled run to the scheduler's own read rule: its
 * provider and job name, and the run's own record of its job id and target.
 * Never sent. The job itself is not kept: it is looked up again, as it
 * stands, every time the run is about to be delivered.
 */
export interface MilestoneRunRecord {
  readonly providerId: string;
  readonly jobName: string;
  readonly jobId?: string;
  readonly runTarget?: SchedulerLogEntry['runTarget'];
}

/** What a source knows of a moment. Its ids are checked before any is kept. */
export interface MilestoneFact {
  readonly kind: MilestoneKind;
  readonly sessionId: string;
  /**
   * `conversation`: the moment belongs to the conversation, not to one
   * Session of it (pull request feedback, a run that targets a chat). It is
   * delivered only to a reader that may read the whole conversation.
   */
  readonly scope?: 'session' | 'conversation';
  /** Given by a conversation-scoped source; else read from Station's records. */
  readonly conversationId?: string;
  /** Read only to tell one end of a turn from a repeat of it. Never kept. */
  readonly turnId?: string;
  readonly requestId?: string;
  readonly pullRequestRef?: string;
  readonly runId?: string;
  readonly run?: MilestoneRunRecord;
}

/** One held row: checked ids, its scope, and what only the server reads. */
export interface MilestoneRow {
  readonly kind: MilestoneKind;
  readonly sessionId: string;
  readonly scope: 'session' | 'conversation';
  readonly conversationId?: string;
  readonly projectId?: string;
  readonly requestId?: string;
  readonly pullRequestRef?: string;
  readonly runId?: string;
  readonly run?: MilestoneRunRecord;
  readonly occurredAt: string;
}

/**
 * The milestone a row is for a reader that may see all of it. `conversation`
 * is whether the reader may read the row's whole conversation: without it the
 * conversation id is left out.
 */
export function milestoneOfRow(
  row: MilestoneRow,
  conversation: boolean,
): Milestone {
  return {
    kind: row.kind,
    sessionId: row.sessionId,
    ...(conversation && row.conversationId
      ? { conversationId: row.conversationId }
      : {}),
    ...(row.projectId ? { projectId: row.projectId } : {}),
    ...(row.requestId ? { requestId: row.requestId } : {}),
    ...(row.pullRequestRef ? { pullRequest: { ref: row.pullRequestRef } } : {}),
    ...(row.runId ? { runId: row.runId } : {}),
    occurredAt: row.occurredAt,
  };
}

interface MilestoneFeedPorts {
  /**
   * The owner a Session's start recorded: its partition. A Session with none
   * is readable by no one, so its moments are not kept.
   */
  ownerOf(sessionId: string): string | undefined;
  /** The conversation a Session belongs to, from Station's own records. */
  conversationOf?(sessionId: string): string | undefined;
  /** The Project (its id on this Station) a Session runs in, if any. */
  projectOf?(sessionId: string): string | undefined;
  /** Milliseconds, for `occurredAt` only; injected so a test owns the clock. */
  now?(): number;
  partitionCapacity?: number;
  maxPartitions?: number;
}

interface Held {
  /** The publication position: rises by one for every moment kept or refused. */
  readonly position: number;
  readonly row: MilestoneRow;
}

interface Partition {
  /** Oldest first. */
  held: Held[];
  /** The position of the newest row dropped; 0 when none was. */
  droppedThrough: number;
  /** Each Session's newest turn that ended, so one end is one row. */
  readonly endedTurns: Map<string, string>;
}

/** A reader's rules, as they stand at the moment of one read. */
export interface MilestoneReaderRules {
  /** The owners whose partitions the reader's own authority admits. */
  readonly owners: readonly string[];
  /** The milestone to deliver for one row, or `undefined`. */
  project(row: MilestoneRow): Milestone | undefined;
}

/** One read: what this reader may see after its cursor. */
interface MilestoneRead {
  readonly after?: string;
  readonly limit: number;
  /**
   * Who is reading and through which filter. A cursor is good only for the
   * binding it was issued to.
   */
  readonly binding: string;
  readonly rules: MilestoneReaderRules;
}

export interface MilestoneReadResult {
  /** Oldest first. */
  readonly milestones: readonly Milestone[];
  /** The cursor after everything examined. */
  readonly cursor: string;
  readonly missed?: MilestonesMissed;
}

/** `m3.` and 36 bytes: a 12-byte nonce, an 8-byte position, a 16-byte tag. */
const CURSOR = /^m3\.[A-Za-z0-9_-]{48}$/u;
const CURSOR_LENGTH = 51;

const digest = (value: string) =>
  createHash('sha256').update(value).digest('base64url');

export class MilestoneFeed {
  private readonly partitionCapacity: number;
  private readonly maxPartitions: number;
  private readonly now: () => number;
  /** New for every run of the feed, so a cursor never outlives its run. */
  private key = randomBytes(32);
  private partitions = new Map<string, Partition>();
  /** Owners refused a partition, and the position of their newest moment. */
  private refused = new Map<string, number>();
  /** The newest moment of an owner refused after `refused` filled. */
  private refusedUnnamed = 0;
  /** The publication position of the newest moment. Never sent. */
  private position = 0;
  private running = false;
  private runs = 0;
  private readonly listeners = new Set<{
    owners: ReadonlySet<string>;
    wake(): void;
  }>();
  private readonly readersBy = new Map<string, number>();
  private readers = 0;

  constructor(private readonly ports: MilestoneFeedPorts) {
    this.partitionCapacity =
      ports.partitionCapacity ?? MILESTONE_PARTITION_CAPACITY;
    this.maxPartitions = ports.maxPartitions ?? MILESTONE_MAX_PARTITIONS;
    this.now = ports.now ?? Date.now;
  }

  /** Whether the feed is on. Off, it holds nothing and keeps nothing. */
  get active(): boolean {
    return this.running;
  }

  /**
   * Which run of the feed this is. It changes every time the feed is turned
   * on or off, so work begun in one run cannot publish into, or answer from,
   * the next.
   */
  get generation(): number {
    return this.runs;
  }

  /** Rows held across every partition (for tests and diagnostics). */
  get size(): number {
    let rows = 0;
    for (const partition of this.partitions.values())
      rows += partition.held.length;
    return rows;
  }

  get partitionCount(): number {
    return this.partitions.size;
  }

  /** The held polls holding a slot right now. */
  get activeReaders(): number {
    return this.readers;
  }

  /** Turn the feed on, empty, with a key of its own. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.runs += 1;
    this.key = randomBytes(32);
  }

  /**
   * Turn the feed off: drop everything, and wake every waiting reader so it
   * ends. A cursor from before reads `missed: restarted` afterwards.
   */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.runs += 1;
    this.partitions = new Map();
    this.refused = new Map();
    this.refusedUnnamed = 0;
    this.position = 0;
    this.key = randomBytes(32);
    for (const listener of [...this.listeners]) this.wake(listener);
  }

  /** Keep a moment, unless the feed is off or it names no usable Session. */
  publish(fact: MilestoneFact): MilestoneRow | undefined {
    if (!this.running) return undefined;
    const sessionId = milestoneId(fact.sessionId);
    if (!sessionId) return undefined;
    const owner = this.lookup(() => this.ports.ownerOf(sessionId));
    if (!owner) return undefined;
    const ownerKey = digest(owner);
    let partition = this.partitions.get(ownerKey);
    if (!partition) {
      if (this.partitions.size >= this.maxPartitions) {
        // Full. Nothing is evicted: this owner's moment is not kept, and
        // this owner's readers are told.
        this.position += 1;
        if (
          this.refused.has(ownerKey) ||
          this.refused.size < MILESTONE_REFUSALS_REMEMBERED
        )
          this.refused.set(ownerKey, this.position);
        else this.refusedUnnamed = this.position;
        this.wakeOwner(ownerKey);
        return undefined;
      }
      partition = { held: [], droppedThrough: 0, endedTurns: new Map() };
      this.partitions.set(ownerKey, partition);
    }
    if (fact.kind.startsWith('turn.') && fact.turnId) {
      // An error and the abort that follows it are one end of one turn.
      const turn = digest(fact.turnId);
      if (partition.endedTurns.get(sessionId) === turn) return undefined;
      partition.endedTurns.delete(sessionId);
      partition.endedTurns.set(sessionId, turn);
      if (partition.endedTurns.size > this.partitionCapacity)
        partition.endedTurns.delete(partition.endedTurns.keys().next().value!);
    }
    const conversationId = milestoneId(
      fact.conversationId ??
        this.lookup(() => this.ports.conversationOf?.(sessionId)),
    );
    const projectId = milestoneId(
      this.lookup(() => this.ports.projectOf?.(sessionId)),
    );
    const requestId = milestoneId(fact.requestId);
    const pullRequestRef = milestoneId(fact.pullRequestRef);
    const runId = milestoneId(fact.runId);
    const row: MilestoneRow = {
      kind: fact.kind,
      sessionId,
      scope: fact.scope ?? 'session',
      ...(conversationId ? { conversationId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(requestId ? { requestId } : {}),
      ...(pullRequestRef ? { pullRequestRef } : {}),
      ...(runId ? { runId } : {}),
      ...(fact.run ? { run: fact.run } : {}),
      occurredAt: new Date(Math.floor(this.now())).toISOString(),
    };
    this.position += 1;
    partition.held.push({ position: this.position, row });
    if (partition.held.length > this.partitionCapacity) {
      const dropped = partition.held.splice(
        0,
        partition.held.length - this.partitionCapacity,
      );
      partition.droppedThrough = dropped.at(-1)!.position;
    }
    this.wakeOwner(ownerKey);
    return row;
  }

  private lookup<T>(read: () => T | undefined): T | undefined {
    try {
      return read() || undefined;
    } catch {
      // A record Station cannot read names nothing.
      return undefined;
    }
  }

  private wake(listener: { wake(): void }): void {
    try {
      listener.wake();
    } catch {
      // One reader's failure is not another's, nor the publisher's.
    }
  }

  /** Wake only the readers of this owner: nobody else's poll stirs. */
  private wakeOwner(ownerKey: string): void {
    for (const listener of [...this.listeners])
      if (listener.owners.has(ownerKey)) this.wake(listener);
  }

  private encode(position: number, binding: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(createHash('sha256').update(binding).digest());
    const plain = Buffer.alloc(8);
    plain.writeBigUInt64BE(BigInt(position));
    return `m3.${Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]).toString('base64url')}`;
  }

  /**
   * The position a cursor holds, or `undefined` for anything this run of the
   * feed did not issue to this binding: another reader's, another filter's,
   * an earlier run's or boot's, or not a cursor at all. One length check, one
   * pattern and one decryption of 36 bytes, whatever was handed in.
   */
  private decode(value: string, binding: string): number | undefined {
    if (value.length !== CURSOR_LENGTH || !CURSOR.test(value)) return undefined;
    try {
      const raw = Buffer.from(value.slice(3), 'base64url');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        raw.subarray(0, 12),
      );
      decipher.setAAD(createHash('sha256').update(binding).digest());
      decipher.setAuthTag(raw.subarray(20));
      const plain = Buffer.concat([
        decipher.update(raw.subarray(12, 20)),
        decipher.final(),
      ]);
      const position = Number(plain.readBigUInt64BE());
      return position <= this.position ? position : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * One page: what this reader may see after its cursor, in publication
   * order. A cursor this feed cannot continue from is answered `missed:
   * restarted` and what is still held, never refused and never silently
   * accepted.
   */
  read(request: MilestoneRead): MilestoneReadResult {
    const known =
      request.after === undefined
        ? undefined
        : this.decode(request.after, request.binding);
    const restarted = request.after !== undefined && known === undefined;
    const from = known ?? 0;
    let behind = false;
    const pending: Held[] = [];
    for (const ownerKey of new Set(request.rules.owners.map(digest))) {
      const partition = this.partitions.get(ownerKey);
      if (!partition) {
        // An owner refused a partition: its moments were never kept.
        behind ||= (this.refused.get(ownerKey) ?? this.refusedUnnamed) > from;
        continue;
      }
      // Rows dropped before a first read are not rows this reader missed.
      behind ||= known !== undefined && partition.droppedThrough > known;
      for (const held of partition.held)
        if (held.position > from) pending.push(held);
    }
    pending.sort((a, b) => a.position - b.position);
    let through = this.position;
    let examined = from;
    const milestones: Milestone[] = [];
    for (const held of pending) {
      let milestone: Milestone | undefined;
      try {
        milestone = request.rules.project(held.row);
      } catch {
        // A row Station cannot decide is one the reader does not see.
      }
      if (milestone && milestones.length >= request.limit) {
        through = examined;
        break;
      }
      examined = held.position;
      if (milestone) milestones.push(milestone);
    }
    return {
      milestones,
      cursor: this.encode(through, request.binding),
      ...(restarted
        ? { missed: { reason: 'restarted' as const } }
        : behind
          ? { missed: { reason: 'behind' as const } }
          : {}),
    };
  }

  /** Whether any of these owners' partitions holds a scheduled run. */
  holdsRun(owners: readonly string[]): boolean {
    for (const owner of owners)
      if (
        this.partitions
          .get(digest(owner))
          ?.held.some((held) => held.row.run !== undefined)
      )
        return true;
    return false;
  }

  /**
   * Take one of the reader slots, or say which cap refused. The caller
   * releases it when its poll ends.
   */
  acquire(
    reader: string,
  ):
    | { readonly kind: 'held'; release(): void }
    | { readonly kind: 'capacity'; readonly scope: 'reader' | 'station' } {
    const held = this.readersBy.get(reader) ?? 0;
    if (held >= MILESTONE_READERS_MAX_PER_READER)
      return { kind: 'capacity', scope: 'reader' };
    if (this.readers >= MILESTONE_READERS_MAX_TOTAL)
      return { kind: 'capacity', scope: 'station' };
    this.readersBy.set(reader, held + 1);
    this.readers += 1;
    let released = false;
    return {
      kind: 'held',
      release: () => {
        if (released) return;
        released = true;
        this.readers -= 1;
        const left = (this.readersBy.get(reader) ?? 1) - 1;
        if (left <= 0) this.readersBy.delete(reader);
        else this.readersBy.set(reader, left);
      },
    };
  }

  /**
   * Settles when one of these owners' partitions next changes, the feed is
   * turned off, `timeoutMs` passes or `signal` aborts. It decides nothing:
   * whoever waited reads again, with its authority as it then stands. It
   * subscribes before it returns, so a moment published after the caller's
   * last read is never missed.
   */
  nextChange(request: {
    readonly owners: readonly string[];
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  }): Promise<'changed' | 'timeout' | 'aborted'> {
    return new Promise((resolve) => {
      if (!this.running) return resolve('changed');
      if (request.signal?.aborted) return resolve('aborted');
      const finish = (outcome: 'changed' | 'timeout' | 'aborted') => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        request.signal?.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      const onAbort = () => finish('aborted');
      const listener = {
        owners: new Set(request.owners.map(digest)),
        wake: () => finish('changed'),
      };
      const timer = setTimeout(
        () => finish('timeout'),
        Math.max(0, request.timeoutMs),
      );
      timer.unref?.();
      this.listeners.add(listener);
      request.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}

const TURN_KINDS = {
  completed: 'turn.finished',
  interrupted: 'turn.stopped',
  failed: 'turn.failed',
} as const;

/**
 * The moment a runtime event is, or `undefined`. Only the event's ids are
 * read: its text, title and description never leave this function.
 *
 * Whether an event ends a turn is the server's one terminal classification
 * (`canonicalTerminalOutcome`), and how it ended is the reading the Session
 * digest takes of the same event (`digestTurnOutcome`): an abort, or a
 * completion an engine reports as cancelled, is a stop.
 */
function milestoneFactOfRuntimeEvent(
  event: CanonicalRuntimeEvent,
): MilestoneFact | undefined {
  if (typeof event.threadId !== 'string') return undefined;
  if (event.method === 'request.opened')
    return {
      kind: 'person.needed',
      sessionId: event.threadId,
      requestId: event.requestId,
    };
  if (!event.turnId || !canonicalTerminalOutcome(event)) return undefined;
  const outcome = digestTurnOutcome({
    method: event.method as 'turn.completed' | 'turn.aborted' | 'runtime.error',
    ...(event.method === 'turn.completed' && event.finishReason
      ? { finishReason: event.finishReason }
      : {}),
  });
  if (outcome === 'open') return undefined;
  return {
    kind: TURN_KINDS[outcome],
    sessionId: event.threadId,
    turnId: event.turnId,
  };
}

/** A source of moments: subscribes when the feed turns on, returns its stop. */
type MilestoneSource = (record: (fact: MilestoneFact) => void) => () => void;

/** Turn ends and opened requests, from the orchestration event channel. */
export function runtimeEventMilestones(
  eventBus: Pick<EventBus, 'subscribe'>,
): MilestoneSource {
  return (record) =>
    eventBus.subscribe((frame) => {
      if (frame.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const event = frame.data?.event as CanonicalRuntimeEvent | undefined;
      const fact = event ? milestoneFactOfRuntimeEvent(event) : undefined;
      if (fact) record(fact);
    });
}

const RUN_ENDS: Record<string, MilestoneKind> = {
  'job.completed': 'run.finished',
  'job.failed': 'run.failed',
};

/** A settled run as its own record states it: its chat and its read facts. */
export interface SettledMilestoneRun {
  readonly conversationId: string;
  /** The conversation's current Session. */
  readonly sessionId: string;
  readonly run: MilestoneRunRecord;
}

/**
 * Scheduled runs, from the scheduler's own broadcast. `settledRun` reads the
 * run's own record (the target captured when the run was claimed), never the
 * job as it stands when the run settles; a run whose record names no chat
 * publishes nothing, because a milestone is read through its chat.
 */
export function scheduledRunMilestones(scheduler: {
  subscribe(send: (data: string) => void): () => void;
  settledRun(
    jobName: string,
    runId: string,
  ): Promise<SettledMilestoneRun | undefined>;
}): MilestoneSource {
  return (record) =>
    scheduler.subscribe((data) => {
      let frame: { event?: unknown; job?: unknown; id?: unknown };
      try {
        frame = JSON.parse(data) as typeof frame;
      } catch {
        return;
      }
      const kind =
        typeof frame.event === 'string' ? RUN_ENDS[frame.event] : undefined;
      const { job, id: runId } = frame;
      if (!kind || typeof job !== 'string' || typeof runId !== 'string') return;
      void Promise.resolve()
        .then(() => scheduler.settledRun(job, runId))
        .then((settled) => {
          if (settled)
            record({
              kind,
              scope: 'conversation',
              sessionId: settled.sessionId,
              conversationId: settled.conversationId,
              runId,
              run: settled.run,
            });
        })
        // A run Station cannot read names no chat: nothing is published.
        .catch(() => undefined);
    });
}

/**
 * Runs the feed with its Feature Preview. `sync` turns the feed on or off to
 * match the preview: it is called when the preview changes, before every
 * read and at every moment a subscribed source reports, so a change made any
 * other way is caught by the next request or the next moment.
 *
 * On: the feed starts empty and every source subscribes. Off: every source
 * unsubscribes, the feed drops everything and every waiting reader ends, so
 * nothing runs and nothing is held while it is off. A source's late
 * completion from an earlier run is dropped by the feed's generation.
 *
 * Nothing a source or the feed throws reaches the publisher it listens to.
 */
export function runMilestoneFeed(
  feed: MilestoneFeed,
  enabled: () => boolean,
): {
  sync(): void;
  /**
   * For a source that calls in (pull request feedback) rather than emits.
   * `fact` is asked for only while the feed is on: off, this returns before
   * anything is read or resolved.
   */
  record(fact: () => MilestoneFact | undefined): void;
  /** Add a source; it subscribes now if the feed is on. */
  addSource(source: MilestoneSource): void;
} {
  const sources: MilestoneSource[] = [];
  const stops: (() => void)[] = [];
  /**
   * A source's way in. It asks the preview again at every moment, so a change
   * nobody announced still keeps the moment out, and it publishes only into
   * the run of the feed it was subscribed in.
   */
  const fenced = (generation: number) => (fact: MilestoneFact) => {
    try {
      sync();
      if (feed.active && feed.generation === generation) feed.publish(fact);
    } catch {
      // The feed's failure is never its publisher's.
    }
  };
  const subscribe = (source: MilestoneSource) => {
    try {
      stops.push(source(fenced(feed.generation)));
    } catch {
      // A source that cannot subscribe publishes nothing.
    }
  };
  const sync = () => {
    let on = false;
    try {
      on = enabled() === true;
    } catch {
      // An unreadable preview is off.
    }
    if (on === feed.active) return;
    if (on) {
      feed.start();
      for (const source of sources) subscribe(source);
      return;
    }
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
        // Already gone.
      }
    }
    feed.stop();
  };
  return {
    sync,
    record: (fact) => {
      // Off, this returns at once: nothing is read, resolved or asked.
      if (!feed.active) return;
      try {
        const found = fact();
        if (found) fenced(feed.generation)(found);
      } catch {
        // The feed's failure is never its publisher's.
      }
    },
    addSource: (source) => {
      sources.push(source);
      if (feed.active) subscribe(source);
    },
  };
}

/**
 * A settled run as the scheduler's own records state it.
 *
 * The chat comes from the run's own record and nowhere else: the target the
 * scheduler captured when it claimed the run (`runTarget`), or, for a Project
 * schedule (whose run starts a Task chat), the chat that run's stored output
 * names. The job as it stands now is read only for its provider and to tell a
 * Project schedule; who may read the run is decided later, at delivery,
 * against the job as it stands then.
 * `undefined` when the record names no chat: a file run, a failed Project run.
 */
export async function settledScheduledRun(
  scheduler: {
    listJobs(): Promise<SchedulerJob[]>;
    getJobLogs(jobName: string, count?: number): Promise<SchedulerLogEntry[]>;
    readOutputRef(ref: RunOutputRef): Promise<string>;
  },
  currentSessionOf: (conversationId: string) => string | undefined,
  jobName: string,
  runId: string,
): Promise<SettledMilestoneRun | undefined> {
  const entry = (await scheduler.getJobLogs(jobName, 50)).find(
    (candidate) => candidate.id === runId,
  );
  const job = (await scheduler.listJobs()).find(
    (candidate) => candidate.name === jobName,
  );
  if (!entry || !job) return undefined;
  let conversationId = automationTargetConversationId(
    entry.runTarget ?? undefined,
  );
  if (!conversationId && entry.runTarget === null && job.projectId) {
    const ref = projectSchedulerLogToRun(job.provider, entry).outputRef;
    if (!ref) return undefined;
    const named = (
      JSON.parse(await scheduler.readOutputRef(ref)) as {
        conversationId?: unknown;
      } | null
    )?.conversationId;
    conversationId = milestoneId(named);
  }
  if (!conversationId) return undefined;
  const sessionId = currentSessionOf(conversationId);
  return sessionId
    ? {
        conversationId,
        sessionId,
        run: {
          providerId: job.provider,
          jobName,
          ...(entry.jobId ? { jobId: entry.jobId } : {}),
          runTarget: entry.runTarget,
        },
      }
    : undefined;
}
