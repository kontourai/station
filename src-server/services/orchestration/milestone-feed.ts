/**
 * #5868: the milestone feed. A bounded, in-memory list of the moments a
 * follower of several chats waits for (a turn ended, a person is needed, a
 * scheduled run settled), filled by one subscriber per existing event source
 * and read by poll or by stream.
 *
 * It is not a log. Nothing is written to disk, so a restart empties it, and
 * it holds at most `MILESTONE_FEED_CAPACITY` milestones, so a reader that
 * falls further behind than that is told it missed some (`missed`).
 *
 * What a reader may see is decided when it reads, per milestone, by the
 * predicate its route passes (`admits`). Three things keep a milestone the
 * reader may not see from showing through:
 *
 * - a position (`seq`) is the milestone's own time in milliseconds, moved
 *   forward only as far as it takes to stay unique, and `occurredAt` is that
 *   same number. It is never a count, so the gap between two milestones a
 *   reader receives says how much time passed and nothing about how many
 *   others were published in between;
 * - the cursor an empty or exhausted page returns is the feed's clock, not
 *   the position of the last milestone examined;
 * - `missed` names the earliest milestone the reader may read, never the
 *   earliest one held.
 *
 * What remains: `missed.reason: 'behind'` tells a reader that the whole
 * Station published at least a feed's worth of milestones since its cursor.
 * A bounded feed cannot say "you fell behind" without saying that much.
 */
import { randomBytes } from 'node:crypto';
import type {
  Milestone,
  MilestoneKind,
  MilestonePage,
  MilestonesMissed,
} from '@kontourai/station-contracts/milestone-feed';
import {
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import type { EventBus } from './event-bus.js';

/**
 * How many milestones the feed holds. A milestone is five or six short ids
 * (about 300 bytes), so a full feed is well under a megabyte. A busy Station
 * publishes a few per chat per hour, which makes a thousand roughly a
 * working day for one person and still many minutes for a crowded Station:
 * long enough for a follower to reconnect after a network drop, short
 * enough that nobody mistakes it for history.
 */
const MILESTONE_FEED_CAPACITY = 1000;

/** At most this many polls and streams per reader, and in all. */
const MILESTONE_READERS_MAX_PER_READER = 4;
const MILESTONE_READERS_MAX_TOTAL = 128;

/** A position a reader resumes from: this boot's feed, and a clock reading. */
export interface MilestoneCursor {
  readonly epoch: string;
  readonly seq: number;
}

const CURSOR = /^m1\.([0-9a-f]{16})\.([0-9a-z]{1,11})$/u;

export function encodeMilestoneCursor(cursor: MilestoneCursor): string {
  return `m1.${cursor.epoch}.${cursor.seq.toString(36)}`;
}

/** The cursor a string names, or `undefined` when this feed never wrote it. */
export function decodeMilestoneCursor(
  value: string,
): MilestoneCursor | undefined {
  const match = CURSOR.exec(value);
  if (!match) return undefined;
  const seq = Number.parseInt(match[2]!, 36);
  return Number.isSafeInteger(seq) && seq >= 0
    ? { epoch: match[1]!, seq }
    : undefined;
}

/** What a source knows of a moment; the feed adds its position and time. */
interface MilestoneFact {
  readonly kind: MilestoneKind;
  readonly sessionId: string;
  readonly turnId?: string;
  readonly requestId?: string;
  readonly pullRequestRef?: string;
  readonly runId?: string;
}

interface MilestoneFeedPorts {
  /** The conversation a Session belongs to, from Station's own records. */
  conversationOf?(sessionId: string): string | undefined;
  /** The Project (its id on this Station) a Session runs in, if any. */
  projectOf?(sessionId: string): string | undefined;
  /** Milliseconds; injected so a test owns the clock. */
  now?(): number;
  capacity?: number;
  epoch?: string;
}

/** One read: the milestones after a cursor that the reader may see. */
interface MilestoneRead {
  readonly after?: MilestoneCursor;
  readonly limit: number;
  /**
   * The reader's own rule. Asked for afresh on every read, so a poll that
   * holds open and a stream decide again each time they look, and the rule
   * it returns is asked once per milestone.
   */
  admitter(): (milestone: Milestone) => boolean;
}

type MilestoneWaitOutcome =
  | ({ readonly kind: 'page' } & MilestonePage)
  | { readonly kind: 'aborted' }
  | { readonly kind: 'capacity'; readonly scope: 'reader' | 'station' };

const TURN_ENDS: Partial<
  Record<CanonicalRuntimeEvent['method'], MilestoneKind>
> = {
  'turn.completed': 'turn.finished',
  'turn.aborted': 'turn.failed',
  'runtime.error': 'turn.failed',
};

/**
 * The milestone a runtime event is, or `undefined`. Only the event's ids are
 * read: its text, title and description never leave this function.
 *
 * A `runtime.error` counts only when it names the turn it ended; one the
 * engine will retry on the same turn is not an end.
 */
function milestoneFactOfRuntimeEvent(
  event: CanonicalRuntimeEvent,
): MilestoneFact | undefined {
  if (typeof event.threadId !== 'string' || event.threadId.length === 0)
    return undefined;
  if (event.method === 'request.opened')
    return typeof event.requestId === 'string' && event.requestId.length > 0
      ? {
          kind: 'person.needed',
          sessionId: event.threadId,
          requestId: event.requestId,
          ...(event.turnId ? { turnId: event.turnId } : {}),
        }
      : undefined;
  const kind = TURN_ENDS[event.method];
  if (!kind || !event.turnId || isDeferredRetriableTurnError(event))
    return undefined;
  return { kind, sessionId: event.threadId, turnId: event.turnId };
}

export class MilestoneFeed {
  readonly epoch: string;
  private readonly capacity: number;
  private readonly now: () => number;
  /** Oldest first; positions strictly rise. */
  private held: Milestone[] = [];
  /** The newest position handed out, to a milestone or to a cursor. */
  private lastSeq = 0;
  /** The position of the newest milestone dropped; 0 when none was. */
  private droppedThrough = 0;
  /** Each Session's newest turn that ended, so one end is one milestone. */
  private readonly endedTurns = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly readersBy = new Map<string, number>();
  private readers = 0;

  constructor(private readonly ports: MilestoneFeedPorts = {}) {
    this.capacity = ports.capacity ?? MILESTONE_FEED_CAPACITY;
    this.now = ports.now ?? Date.now;
    this.epoch = ports.epoch ?? randomBytes(8).toString('hex');
  }

  /** How many milestones are held (for tests and diagnostics). */
  get size(): number {
    return this.held.length;
  }

  /** The polls and streams holding a slot right now. */
  get activeReaders(): number {
    return this.readers;
  }

  /**
   * A position no milestone has, at or after every one handed out. The next
   * milestone lands after it, so a reader resuming from it loses nothing.
   */
  private position(): number {
    this.lastSeq = Math.max(this.lastSeq, Math.floor(this.now()));
    return this.lastSeq;
  }

  /** Add a milestone and wake every waiting reader. */
  publish(fact: MilestoneFact): Milestone | undefined {
    if (fact.turnId && fact.kind !== 'person.needed') {
      // An error and the abort that follows it are one end of one turn.
      if (this.endedTurns.get(fact.sessionId) === fact.turnId) return undefined;
      this.endedTurns.delete(fact.sessionId);
      this.endedTurns.set(fact.sessionId, fact.turnId);
      if (this.endedTurns.size > this.capacity)
        this.endedTurns.delete(this.endedTurns.keys().next().value!);
    }
    const seq = Math.max(this.lastSeq + 1, Math.floor(this.now()));
    this.lastSeq = seq;
    const conversationId = this.lookup(this.ports.conversationOf, fact);
    const projectId = this.lookup(this.ports.projectOf, fact);
    const milestone: Milestone = {
      seq,
      kind: fact.kind,
      sessionId: fact.sessionId,
      ...(conversationId ? { conversationId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(fact.turnId ? { turnId: fact.turnId } : {}),
      ...(fact.requestId ? { requestId: fact.requestId } : {}),
      ...(fact.pullRequestRef
        ? { pullRequest: { ref: fact.pullRequestRef } }
        : {}),
      ...(fact.runId ? { runId: fact.runId } : {}),
      occurredAt: new Date(seq).toISOString(),
    };
    this.held.push(milestone);
    if (this.held.length > this.capacity) {
      const dropped = this.held.splice(0, this.held.length - this.capacity);
      this.droppedThrough = dropped.at(-1)!.seq;
    }
    this.wake();
    return milestone;
  }

  private lookup(
    read: ((sessionId: string) => string | undefined) | undefined,
    fact: MilestoneFact,
  ): string | undefined {
    try {
      return read?.(fact.sessionId) || undefined;
    } catch {
      // A record Station cannot read names nothing; the milestone still stands.
      return undefined;
    }
  }

  /**
   * Forget everything, because a moment happened while the feed was turned
   * off. That moment is not held, so a reader holding a cursor from before
   * it is told it fell behind, whether or not anything was held.
   */
  clear(): void {
    this.droppedThrough = this.position();
    this.held = [];
    this.endedTurns.clear();
    this.wake();
  }

  private wake(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** Call `listener` when the feed changes; returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** One page: what this reader may see after its cursor, oldest first. */
  read(request: MilestoneRead): MilestonePage {
    const { after } = request;
    const restarted = after !== undefined && after.epoch !== this.epoch;
    const behind =
      after !== undefined && !restarted && after.seq < this.droppedThrough;
    const from = after === undefined || restarted || behind ? 0 : after.seq;
    const milestones: Milestone[] = [];
    let more = false;
    const admits = request.admitter();
    for (const milestone of this.held) {
      if (milestone.seq <= from || !admits(milestone)) continue;
      if (milestones.length >= request.limit) {
        more = true;
        break;
      }
      milestones.push(milestone);
    }
    const missed: MilestonesMissed | undefined =
      restarted || behind
        ? {
            reason: restarted ? 'restarted' : 'behind',
            ...(milestones[0] ? { earliestSeq: milestones[0].seq } : {}),
          }
        : undefined;
    return {
      milestones,
      // A full page resumes after its last milestone, which the reader has
      // seen. Anything else resumes from the clock, so the cursor never
      // carries the position of a milestone the reader was not shown.
      cursor: encodeMilestoneCursor({
        epoch: this.epoch,
        seq: more ? milestones.at(-1)!.seq : this.position(),
      }),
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
   * `missed`), else an empty page when `timeoutMs` runs out. It only reads;
   * giving up changes nothing.
   */
  async wait(
    request: MilestoneRead & {
      readonly reader: string;
      readonly timeoutMs: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<MilestoneWaitOutcome> {
    const first = this.read(request);
    if (first.milestones.length > 0 || first.missed || request.timeoutMs <= 0)
      return { kind: 'page', ...first };
    if (request.signal?.aborted) return { kind: 'aborted' };
    const slot = this.acquire(request.reader);
    if (slot.kind === 'capacity') return slot;
    let cursor = decodeMilestoneCursor(first.cursor)!;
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
          const page = this.read({ ...request, after: cursor });
          if (page.milestones.length > 0 || page.missed)
            finish({ kind: 'page', ...page });
          // Nothing for this reader: move past what was just examined.
          else cursor = decodeMilestoneCursor(page.cursor)!;
        };
        request.signal?.addEventListener('abort', onAbort, { once: true });
        // Subscribe before the next read, so a milestone landing between the
        // two is seen by one of them.
        unsubscribe = this.subscribe(check);
        timer = setTimeout(
          () =>
            finish({
              kind: 'page',
              ...this.read({ ...request, after: cursor }),
            }),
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

const RUN_ENDS: Record<string, MilestoneKind> = {
  'job.completed': 'run.finished',
  'job.failed': 'run.failed',
};

/**
 * Fill the feed from the orchestration event channel Station already
 * publishes on: one subscriber, no poller. Returns `record`, for the sources
 * that call in instead (pull request feedback, scheduled runs).
 *
 * `enabled` is the Feature Preview, read at every moment. Off, nothing is
 * published and what the feed held is dropped, so the feed holds nothing
 * while it is off.
 */
export function observeMilestones(
  feed: MilestoneFeed,
  sources: { enabled(): boolean; eventBus: Pick<EventBus, 'subscribe'> },
): (fact: MilestoneFact) => void {
  const record = (fact: MilestoneFact): void => {
    if (sources.enabled()) feed.publish(fact);
    else feed.clear();
  };
  sources.eventBus.subscribe((frame) => {
    if (frame.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
    const event = frame.data?.event as CanonicalRuntimeEvent | undefined;
    // Most frames are streamed text: decide on the method before anything
    // else, so the preview is read once per milestone and not once per token.
    const fact = event ? milestoneFactOfRuntimeEvent(event) : undefined;
    if (fact) record(fact);
  });
  return record;
}

/**
 * Scheduled runs, from the scheduler's own broadcast. `sessionOfJob` is the
 * Session a job's runs land in when the job targets a chat; a job with no
 * chat publishes nothing, because a milestone is read through its chat.
 */
export function observeScheduledRuns(
  record: (fact: MilestoneFact) => void,
  scheduler: {
    subscribe(send: (data: string) => void): () => void;
    sessionOfJob(jobName: string): Promise<string | undefined>;
  },
): () => void {
  return scheduler.subscribe((data) => {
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
    void scheduler
      .sessionOfJob(job)
      .then((sessionId) => {
        if (sessionId) record({ kind, sessionId, runId });
      })
      // A job Station cannot read names no chat: nothing is published.
      .catch(() => undefined);
  });
}
