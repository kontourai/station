/**
 * #5868: the milestone feed. A bounded, in-memory list of the moments a
 * follower of several chats waits for (a turn ended, a person is needed, a
 * scheduled run settled), read by poll or by stream.
 *
 * It is not a log. Nothing is written to disk, a restart empties it, and
 * turning its Feature Preview off empties it at once.
 *
 * **Partitions.** Station's read rules key on a Session's recorded owner,
 * and on a hosted Station on its tenant as well. The feed is partitioned by
 * exactly that pair (the same opaque subject the orchestration stream's
 * presence uses), so one owner's activity never moves, fills or evicts
 * another owner's rows. Each partition holds at most
 * `MILESTONE_PARTITION_CAPACITY` rows and has its own positions; the feed
 * holds at most `MILESTONE_MAX_PARTITIONS` partitions and evicts the one
 * published to least recently. A reader reads only the partitions its own
 * authority admits (`reads`), and learns of loss only from those.
 *
 * **Per row.** Inside a partition every row is still decided when it is
 * read, by the projection the route passes (`project`): the Project rule,
 * the agent scope rule, the conversation rule and the scheduler's run rule.
 * A row the reader may not see is skipped without a trace in what is
 * returned. What remains: inside one partition, a reader that falls behind
 * is told so (`missed`) even when every row it missed was one it could not
 * have read.
 *
 * **Cursors.** A cursor is the reader's position in each partition it read,
 * encrypted with a key that lives as long as this process. Its content is
 * not an interface, and a position is never shown anywhere else: a milestone
 * carries a wall-clock time and no position.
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
  milestoneTurnId,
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
import {
  type OrchestrationStreamPresenceSubject,
  sameOrchestrationStreamPresenceSubject,
} from './orchestration-stream-presence.js';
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
 * Partitions the feed holds: 64 owners with recent activity, about 10 MB at
 * the very most. Past it the partition published to least recently goes.
 */
const MILESTONE_MAX_PARTITIONS = 64;
/** Evictions remembered, so a reader of an evicted partition is told. */
const MILESTONE_EVICTIONS_REMEMBERED = 256;

/** At most this many polls and streams per reader, and in all. */
const MILESTONE_READERS_MAX_PER_READER = 4;
const MILESTONE_READERS_MAX_TOTAL = 128;

/**
 * What the scheduler's own read rule needs to decide a run: the job's facts
 * and the run's own record of its job id and target. Never sent.
 */
export interface MilestoneRunRecord {
  readonly job: SchedulerJob;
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
  readonly turnId?: string;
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
    ...(row.turnId ? { turnId: row.turnId } : {}),
    ...(row.requestId ? { requestId: row.requestId } : {}),
    ...(row.pullRequestRef ? { pullRequest: { ref: row.pullRequestRef } } : {}),
    ...(row.runId ? { runId: row.runId } : {}),
    occurredAt: row.occurredAt,
  };
}

interface MilestoneFeedPorts {
  /**
   * The partition a Session's rows belong to: its recorded owner (and tenant).
   * A Session with none is readable by no one, so its moments are not kept.
   */
  partitionOf(
    sessionId: string,
  ): OrchestrationStreamPresenceSubject | undefined;
  /** The conversation a Session belongs to, from Station's own records. */
  conversationOf?(sessionId: string): string | undefined;
  /** The Project (its id on this Station) a Session runs in, if any. */
  projectOf?(sessionId: string): string | undefined;
  /** Milliseconds; injected so a test owns the clock. */
  now?(): number;
  partitionCapacity?: number;
  maxPartitions?: number;
}

interface Held {
  readonly pos: number;
  readonly atMs: number;
  readonly row: MilestoneRow;
}

interface Partition {
  /** Unique for the life of this feed; never reused after an eviction. */
  readonly id: number;
  readonly subject: OrchestrationStreamPresenceSubject;
  /** Oldest first; positions rise by one. */
  held: Held[];
  lastPos: number;
  /** The position of the newest row dropped; 0 when none was. */
  droppedThrough: number;
  /** The feed's tick when this partition last dropped a row. */
  droppedAtTick: number;
  publishedAtTick: number;
  /** Each Session's newest turn that ended, so one end is one row. */
  readonly endedTurns: Map<string, string>;
}

interface CursorState {
  /** The feed's tick when the cursor was issued. */
  readonly tick: number;
  readonly positions: ReadonlyMap<number, number>;
}

/** A reader's rules, as they stand at one moment. */
export interface MilestoneReaderRules {
  /** Whether the reader's own authority admits a partition's owner. */
  reads(partition: OrchestrationStreamPresenceSubject): boolean;
  /** The milestone to deliver for one row, or `undefined`. */
  project(row: MilestoneRow): Milestone | undefined;
}

/** One read: what this reader may see after its cursor. */
interface MilestoneRead {
  readonly after?: string;
  readonly limit: number;
  /**
   * The reader's rules, asked for afresh by every read, so a poll that holds
   * open and a stream decide again each time they look.
   */
  rules(): MilestoneReaderRules;
  /** Give each entry its own cursor (a stream resumes after any one). */
  readonly entryCursors?: boolean;
}

export interface MilestoneEntry {
  readonly row: MilestoneRow;
  readonly milestone: Milestone;
  /** The cursor just after this row; empty unless `entryCursors` was asked. */
  readonly cursor: string;
}

export interface MilestoneReadResult {
  readonly entries: readonly MilestoneEntry[];
  /** The cursor after everything examined. */
  readonly cursor: string;
  /** The cursor this read started from, after any `missed` was resolved. */
  readonly start: string;
  readonly missed?: MilestonesMissed;
}

type MilestoneWaitOutcome =
  | ({ readonly kind: 'page' } & MilestoneReadResult)
  | { readonly kind: 'aborted' }
  /** The feed was turned off while this poll waited. */
  | { readonly kind: 'stopped' }
  /** The reader's credential stopped being current while this poll waited. */
  | { readonly kind: 'revoked' }
  | { readonly kind: 'capacity'; readonly scope: 'reader' | 'station' };

const CURSOR = /^m2\.([0-9a-f]{16})\.([A-Za-z0-9_-]{38,2048})$/u;

const turnKey = (turnId: string) =>
  createHash('sha256').update(turnId).digest('base64url').slice(0, 22);

export class MilestoneFeed {
  private readonly partitionCapacity: number;
  private readonly maxPartitions: number;
  private readonly now: () => number;
  private readonly key = randomBytes(32);
  private epoch = randomBytes(8).toString('hex');
  private partitions: Partition[] = [];
  private evictions: {
    tick: number;
    subject: OrchestrationStreamPresenceSubject;
  }[] = [];
  private nextPartitionId = 1;
  /** Rises on every publish, drop and eviction; orders them for cursors. */
  private tick = 0;
  private running = false;
  private runs = 0;
  private readonly listeners = new Set<() => void>();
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
   * on or off, so work begun in one run cannot publish into the next.
   */
  get generation(): number {
    return this.runs;
  }

  /** Rows held across every partition (for tests and diagnostics). */
  get size(): number {
    return this.partitions.reduce((sum, p) => sum + p.held.length, 0);
  }

  get partitionCount(): number {
    return this.partitions.length;
  }

  /** The polls and streams holding a slot right now. */
  get activeReaders(): number {
    return this.readers;
  }

  /** Turn the feed on, empty. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.runs += 1;
  }

  /**
   * Turn the feed off: drop every partition, and wake every waiting reader
   * so it ends. A cursor from before reads `missed: restarted` afterwards.
   */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.runs += 1;
    this.partitions = [];
    this.evictions = [];
    this.epoch = randomBytes(8).toString('hex');
    this.wake();
  }

  /** Keep a moment, unless the feed is off or it names no usable Session. */
  publish(fact: MilestoneFact): MilestoneRow | undefined {
    if (!this.running) return undefined;
    const sessionId = milestoneId(fact.sessionId);
    if (!sessionId) return undefined;
    const subject = this.lookup(() => this.ports.partitionOf(sessionId));
    if (!subject) return undefined;
    const partition = this.partitionFor(subject);
    const ends = fact.kind.startsWith('turn.');
    if (ends && fact.turnId) {
      // An error and the abort that follows it are one end of one turn.
      const key = turnKey(fact.turnId);
      if (partition.endedTurns.get(sessionId) === key) return undefined;
      partition.endedTurns.delete(sessionId);
      partition.endedTurns.set(sessionId, key);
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
    const turnId = milestoneTurnId(fact.turnId);
    const requestId = milestoneId(fact.requestId);
    const pullRequestRef = milestoneId(fact.pullRequestRef);
    const runId = milestoneId(fact.runId);
    const atMs = Math.floor(this.now());
    const row: MilestoneRow = {
      kind: fact.kind,
      sessionId,
      scope: fact.scope ?? 'session',
      ...(conversationId ? { conversationId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(turnId ? { turnId } : {}),
      ...(requestId ? { requestId } : {}),
      ...(pullRequestRef ? { pullRequestRef } : {}),
      ...(runId ? { runId } : {}),
      ...(fact.run ? { run: fact.run } : {}),
      occurredAt: new Date(atMs).toISOString(),
    };
    this.tick += 1;
    partition.lastPos += 1;
    partition.publishedAtTick = this.tick;
    partition.held.push({ pos: partition.lastPos, atMs, row });
    if (partition.held.length > this.partitionCapacity) {
      const dropped = partition.held.splice(
        0,
        partition.held.length - this.partitionCapacity,
      );
      partition.droppedThrough = dropped.at(-1)!.pos;
      partition.droppedAtTick = this.tick;
    }
    this.wake();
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

  private partitionFor(subject: OrchestrationStreamPresenceSubject): Partition {
    const found = this.partitions.find((p) =>
      sameOrchestrationStreamPresenceSubject(p.subject, subject),
    );
    if (found) return found;
    if (this.partitions.length >= this.maxPartitions) {
      // The partition published to least recently goes, and is remembered so
      // a reader that was following it is told.
      const oldest = this.partitions.reduce((a, b) =>
        a.publishedAtTick <= b.publishedAtTick ? a : b,
      );
      this.partitions = this.partitions.filter((p) => p !== oldest);
      this.tick += 1;
      this.evictions.push({ tick: this.tick, subject: oldest.subject });
      if (this.evictions.length > MILESTONE_EVICTIONS_REMEMBERED)
        this.evictions.shift();
    }
    const created: Partition = {
      id: this.nextPartitionId,
      subject,
      held: [],
      lastPos: 0,
      droppedThrough: 0,
      droppedAtTick: 0,
      publishedAtTick: this.tick,
      endedTurns: new Map(),
    };
    this.nextPartitionId += 1;
    this.partitions.push(created);
    return created;
  }

  private wake(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // One reader's failure is not another's, nor the publisher's.
      }
    }
  }

  /** Call `listener` when the feed changes; returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private encode(positions: ReadonlyMap<number, number>): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([
      cipher.update(JSON.stringify([this.tick, [...positions]]), 'utf8'),
      cipher.final(),
    ]);
    return `m2.${this.epoch}.${Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url')}`;
  }

  /**
   * What a cursor string is to this feed: `invalid` when it never wrote it,
   * `restarted` when an earlier run of the feed did, else its positions.
   */
  private decode(value: string): CursorState | 'invalid' | 'restarted' {
    const match = CURSOR.exec(value);
    if (!match) return 'invalid';
    if (match[1] !== this.epoch) return 'restarted';
    try {
      const raw = Buffer.from(match[2]!, 'base64url');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        raw.subarray(0, 12),
      );
      decipher.setAuthTag(raw.subarray(raw.length - 16));
      const [tick, positions] = JSON.parse(
        Buffer.concat([
          decipher.update(raw.subarray(12, raw.length - 16)),
          decipher.final(),
        ]).toString('utf8'),
      ) as [number, [number, number][]];
      return { tick, positions: new Map(positions) };
    } catch {
      return 'invalid';
    }
  }

  /** Whether `value` has the shape of a cursor this feed could have written. */
  acceptsCursor(value: string): boolean {
    return this.decode(value) !== 'invalid';
  }

  /**
   * Where a reader stands: which partitions it reads, from where in each,
   * and whether it missed rows in any of them.
   */
  private stand(
    after: string | undefined,
    reads: MilestoneReaderRules['reads'],
  ): {
    readable: Partition[];
    from: Map<number, number>;
    missed?: MilestonesMissed;
  } {
    const decoded = after === undefined ? undefined : this.decode(after);
    const restarted = decoded === 'restarted' || decoded === 'invalid';
    const state = decoded && !restarted ? (decoded as CursorState) : undefined;
    const admits = (subject: OrchestrationStreamPresenceSubject) => {
      try {
        return reads(subject) === true;
      } catch {
        return false;
      }
    };
    const readable = this.partitions.filter((p) => admits(p.subject));
    let behind = false;
    if (state)
      behind = this.evictions.some(
        (gone) => gone.tick > state.tick && admits(gone.subject),
      );
    const from = new Map<number, number>();
    for (const partition of readable) {
      const known = state?.positions.get(partition.id);
      if (state && known === undefined)
        // New to this reader since its cursor: it missed whatever the
        // partition has already dropped since then.
        behind ||= partition.droppedAtTick > state.tick;
      else if (known !== undefined && known < partition.droppedThrough)
        behind = true;
      from.set(partition.id, Math.max(known ?? 0, partition.droppedThrough));
    }
    return {
      readable,
      from,
      ...(restarted
        ? { missed: { reason: 'restarted' as const } }
        : behind
          ? { missed: { reason: 'behind' as const } }
          : {}),
    };
  }

  /** Whether a reader at `after` has missed rows it could have read. */
  isBehind(
    after: string | undefined,
    reads: MilestoneReaderRules['reads'],
  ): boolean {
    return this.stand(after, reads).missed !== undefined;
  }

  /** One page: what this reader may see after its cursor, oldest first. */
  read(request: MilestoneRead): MilestoneReadResult {
    const rules = request.rules();
    const { readable, from, missed } = this.stand(request.after, rules.reads);
    const start = this.encode(from);
    const pending = readable
      .flatMap((partition) =>
        partition.held
          .filter((held) => held.pos > from.get(partition.id)!)
          .map((held) => ({ partition, held })),
      )
      .sort(
        (a, b) =>
          a.held.atMs - b.held.atMs ||
          a.partition.id - b.partition.id ||
          a.held.pos - b.held.pos,
      );
    const positions = new Map(from);
    const entries: MilestoneEntry[] = [];
    for (const { partition, held } of pending) {
      let milestone: Milestone | undefined;
      try {
        milestone = rules.project(held.row);
      } catch {
        // A row Station cannot decide is one the reader does not see.
      }
      if (milestone && entries.length >= request.limit) break;
      positions.set(partition.id, held.pos);
      if (milestone)
        entries.push({
          row: held.row,
          milestone,
          cursor: request.entryCursors ? this.encode(positions) : '',
        });
    }
    return {
      entries,
      cursor: this.encode(positions),
      start,
      ...(missed ? { missed } : {}),
    };
  }

  /**
   * Take one of the reader slots, or say which cap refused. The caller
   * releases it when its poll or stream ends.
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
   * A poll that holds open: the first page with a milestone in it (or a
   * `missed`), else an empty page when `timeoutMs` runs out. It ends at once
   * when the feed is turned off (`stopped`). It only reads.
   */
  async wait(
    request: MilestoneRead & {
      readonly reader: string;
      readonly timeoutMs: number;
      readonly signal?: AbortSignal;
      /**
       * Whether the reader's credential is still good. Asked each time the
       * poll is about to answer after waiting, so a poll opened before a
       * revocation delivers nothing after it.
       */
      current?(): boolean;
    },
  ): Promise<MilestoneWaitOutcome> {
    if (!this.running) return { kind: 'stopped' };
    const current = () => {
      try {
        return request.current?.() !== false;
      } catch {
        return false;
      }
    };
    const first = this.read(request);
    if (first.entries.length > 0 || first.missed || request.timeoutMs <= 0)
      return { kind: 'page', ...first };
    if (request.signal?.aborted) return { kind: 'aborted' };
    const slot = this.acquire(request.reader);
    if (slot.kind === 'capacity') return slot;
    let after = first.cursor;
    try {
      return await new Promise<MilestoneWaitOutcome>((resolve) => {
        let finished = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let unsubscribe: (() => void) | undefined;
        const finish = (outcome: MilestoneWaitOutcome) => {
          if (finished) return;
          finished = true;
          if (timer) clearTimeout(timer);
          unsubscribe?.();
          request.signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        const onAbort = () => finish({ kind: 'aborted' });
        const check = () => {
          if (finished) return;
          if (!this.running) return finish({ kind: 'stopped' });
          if (!current()) return finish({ kind: 'revoked' });
          const page = this.read({ ...request, after });
          if (page.entries.length > 0 || page.missed)
            finish({ kind: 'page', ...page });
          // Nothing for this reader: move past what was just examined.
          else after = page.cursor;
        };
        request.signal?.addEventListener('abort', onAbort, { once: true });
        // Subscribe before the next read, so a row landing between the two
        // is seen by one of them.
        unsubscribe = this.subscribe(check);
        timer = setTimeout(
          () =>
            finish(
              !this.running
                ? { kind: 'stopped' }
                : !current()
                  ? { kind: 'revoked' }
                  : { kind: 'page', ...this.read({ ...request, after }) },
            ),
          request.timeoutMs,
        );
        timer.unref?.();
        check();
      });
    } finally {
      slot.release();
    }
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
      ...(event.turnId ? { turnId: event.turnId } : {}),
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
  /** For a source that calls in (pull request feedback) rather than emits. */
  record(fact: MilestoneFact): void;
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
      // Off, this returns at once: nothing is read, not even the preview.
      if (feed.active) fenced(feed.generation)(fact);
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
 * names. The job as it stands now is read only for the facts the scheduler's
 * read rule needs, and that rule refuses a job whose id is not the run's.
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
          job,
          ...(entry.jobId ? { jobId: entry.jobId } : {}),
          runTarget: entry.runTarget,
        },
      }
    : undefined;
}
