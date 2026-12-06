/**
 * #5868: the milestone feed. A bounded, in-memory list of the moments the
 * Station's operator waits for across their chats (a turn ended, a chat
 * needs a person, pull request feedback is waiting), read by poll.
 *
 * It is not a log. Nothing is written to disk, a restart empties it, and
 * turning its Feature Preview off empties it at once. It does not run on a
 * hosted Station.
 *
 * **One reader, one buffer.** The feed has one kind of reader, the Station's
 * operator, who may read every row in it: only a Session whose recorded
 * owner is the operator is ever published. Anyone else's Session never
 * enters the buffer, never wakes a poll and never changes a response. So
 * nothing about the buffer (what it lost, when it woke someone, how long an
 * answer took) says anything about a row its reader may not read.
 *
 * **Order.** Every kept moment takes the next publication position. Rows are
 * read in that order and a reader's place is a position, so a clock that
 * moves cannot reorder or skip a row.
 *
 * **What a row holds.** The Session id, the kind, a request id or a pull
 * request number, and the time. A conversation or a Project is never kept:
 * the route resolves them when it assembles a response, from the same
 * records that authorize the row.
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
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { canonicalTerminalOutcome } from './canonical-terminal-outcome.js';
import type { EventBus } from './event-bus.js';
import { digestTurnOutcome } from './session-digest.js';

/**
 * Rows the feed holds. A row is a handful of short ids (about 300 bytes), so
 * the whole buffer is about 150 kB. One person's chats publish a few per
 * chat per hour, so five hundred is a working day or more: long enough to
 * reconnect after a network drop, short enough that nobody mistakes it for
 * history.
 */
const MILESTONE_CAPACITY = 500;

/**
 * Polls in flight at once, counted from the moment a request arrives until
 * its response is decided. Four per credential: a terminal following the
 * feed, a script or two, and one retry. Sixteen in all: the operator's own
 * devices, four of them at their cap. Each poll is one timer, one waiter
 * and, every time the feed wakes it, one authority round-trip, so sixteen is
 * the most of that work the feed can ask for.
 */
const MILESTONE_POLLS_MAX_PER_CREDENTIAL = 4;
const MILESTONE_POLLS_MAX_TOTAL = 16;

/** What a source knows of a moment. Its ids are checked before any is kept. */
export interface MilestoneFact {
  readonly kind: MilestoneKind;
  readonly sessionId: string;
  /**
   * `conversation`: the moment belongs to the conversation, not to one
   * Session of it (pull request feedback). Its Session is the conversation's
   * current one when it is published.
   */
  readonly scope?: 'session' | 'conversation';
  /** Read only to tell one end of a turn from a repeat of it. Never kept. */
  readonly turnId?: string;
  readonly requestId?: string;
  readonly pullRequestRef?: string;
}

/** One held row. Nothing in it names a conversation or a Project. */
export interface MilestoneRow {
  readonly kind: MilestoneKind;
  readonly sessionId: string;
  readonly scope: 'session' | 'conversation';
  readonly requestId?: string;
  readonly pullRequestRef?: string;
  readonly occurredAt: string;
}

interface MilestoneFeedPorts {
  /**
   * Whether the Session's recorded owner is the Station's operator. Only
   * such a Session is published.
   */
  isOperatorSession(sessionId: string): boolean;
  /** Milliseconds, for `occurredAt` only; injected so a test owns the clock. */
  now?(): number;
  capacity?: number;
}

interface Held {
  /** The publication position: rises by one for every moment kept. */
  readonly position: number;
  readonly row: MilestoneRow;
}

/** One read: what the reader may see after its cursor. */
interface MilestoneRead {
  readonly after?: string;
  readonly limit: number;
  /**
   * Who is reading and through which filter. A cursor is good only for the
   * binding it was issued to.
   */
  readonly binding: string;
  /**
   * The milestone to deliver for one row, as the records stand now, or
   * `undefined` to leave it out. A row left out is as if it had never been
   * published: it changes neither `missed` nor where the page ends.
   */
  project(row: MilestoneRow): Milestone | undefined;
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
  private readonly capacity: number;
  private readonly now: () => number;
  /** New for every run of the feed, so a cursor never outlives its run. */
  private key = randomBytes(32);
  /** Oldest first. */
  private held: Held[] = [];
  /** The position of the newest row dropped; 0 when none was. */
  private droppedThrough = 0;
  /** The publication position of the newest moment. Never sent. */
  private position = 0;
  /** Each Session's newest turn that ended, so one end is one row. */
  private endedTurns = new Map<string, string>();
  private running = false;
  private runs = 0;
  private readonly waiting = new Set<() => void>();
  private readonly pollsBy = new Map<string, number>();
  private polls = 0;
  private guarded = 0;

  constructor(private readonly ports: MilestoneFeedPorts) {
    this.capacity = ports.capacity ?? MILESTONE_CAPACITY;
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

  /** Rows held (for tests and diagnostics). */
  get size(): number {
    return this.held.length;
  }

  /** The polls holding a slot right now: every request in flight. */
  get activePolls(): number {
    return this.polls;
  }

  /** The polls waiting for the next moment right now. */
  get waiters(): number {
    return this.waiting.size;
  }

  /**
   * Rows a response left out because its own read check refused them. The
   * reader may read every row, so this stays at zero unless something is
   * wrong. Nothing a client can see depends on it.
   */
  get guardedRows(): number {
    return this.guarded;
  }

  /** Count one row left out by the read check; returns the new count. */
  noteGuardedRow(): number {
    this.guarded += 1;
    return this.guarded;
  }

  /** Turn the feed on, empty, with a key of its own. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.runs += 1;
    this.key = randomBytes(32);
  }

  /**
   * Turn the feed off: drop everything, and wake every waiting poll so it
   * ends. A cursor from before reads `missed: restarted` afterwards.
   */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.runs += 1;
    this.held = [];
    this.droppedThrough = 0;
    this.position = 0;
    this.endedTurns = new Map();
    this.key = randomBytes(32);
    this.wake();
  }

  /**
   * Keep a moment of one of the operator's own Sessions. Anything else is
   * dropped here, before it takes a position, a row or a wake-up.
   */
  publish(fact: MilestoneFact): MilestoneRow | undefined {
    if (!this.running) return undefined;
    const sessionId = milestoneId(fact.sessionId);
    if (!sessionId) return undefined;
    let operators = false;
    try {
      operators = this.ports.isOperatorSession(sessionId) === true;
    } catch {
      // A record Station cannot read names no owner.
    }
    if (!operators) return undefined;
    if (fact.kind.startsWith('turn.') && fact.turnId) {
      // An error and the abort that follows it are one end of one turn.
      const turn = digest(fact.turnId);
      if (this.endedTurns.get(sessionId) === turn) return undefined;
      this.endedTurns.delete(sessionId);
      this.endedTurns.set(sessionId, turn);
      if (this.endedTurns.size > this.capacity)
        this.endedTurns.delete(this.endedTurns.keys().next().value!);
    }
    const requestId = milestoneId(fact.requestId);
    const pullRequestRef = milestoneId(fact.pullRequestRef);
    const row: MilestoneRow = {
      kind: fact.kind,
      sessionId,
      scope: fact.scope ?? 'session',
      ...(requestId ? { requestId } : {}),
      ...(pullRequestRef ? { pullRequestRef } : {}),
      occurredAt: new Date(Math.floor(this.now())).toISOString(),
    };
    this.position += 1;
    this.held.push({ position: this.position, row });
    if (this.held.length > this.capacity) {
      const dropped = this.held.splice(0, this.held.length - this.capacity);
      this.droppedThrough = dropped.at(-1)!.position;
    }
    this.wake();
    return row;
  }

  private wake(): void {
    for (const resume of [...this.waiting]) {
      try {
        resume();
      } catch {
        // One poll's failure is not another's, nor the publisher's.
      }
    }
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
   * A cursor for a reader that has read nothing yet: everything held now
   * comes after it, and it reports nothing missed.
   */
  startCursor(binding: string): string {
    return this.encode(this.droppedThrough, binding);
  }

  /**
   * One page: what the reader may see after its cursor, in publication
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
    // Rows dropped before a first read are not rows this reader missed.
    const behind = known !== undefined && this.droppedThrough > known;
    let through = this.position;
    let examined = from;
    const milestones: Milestone[] = [];
    for (const held of this.held) {
      if (held.position <= from) continue;
      let milestone: Milestone | undefined;
      try {
        milestone = request.project(held.row);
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

  /**
   * Take one of the poll slots, or say which cap refused. Synchronous: a
   * request takes its slot the moment it arrives, before anything it waits
   * for. The caller releases it when its response is decided.
   */
  acquire(
    credential: string,
  ):
    | { readonly kind: 'held'; release(): void }
    | { readonly kind: 'capacity'; readonly scope: 'credential' | 'station' } {
    const held = this.pollsBy.get(credential) ?? 0;
    if (held >= MILESTONE_POLLS_MAX_PER_CREDENTIAL)
      return { kind: 'capacity', scope: 'credential' };
    if (this.polls >= MILESTONE_POLLS_MAX_TOTAL)
      return { kind: 'capacity', scope: 'station' };
    this.pollsBy.set(credential, held + 1);
    this.polls += 1;
    let released = false;
    return {
      kind: 'held',
      release: () => {
        if (released) return;
        released = true;
        this.polls -= 1;
        const left = (this.pollsBy.get(credential) ?? 1) - 1;
        if (left <= 0) this.pollsBy.delete(credential);
        else this.pollsBy.set(credential, left);
      },
    };
  }

  /**
   * Settles when the feed next changes or is turned off, when `timeoutMs`
   * passes, or when `signal` aborts. It decides nothing: whoever waited reads
   * again, with its authority as it then stands. It subscribes before it
   * returns, so a moment published after the caller's last read is never
   * missed.
   */
  nextChange(request: {
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  }): Promise<'changed' | 'timeout' | 'aborted'> {
    return new Promise((resolve) => {
      if (!this.running) return resolve('changed');
      if (request.signal?.aborted) return resolve('aborted');
      const finish = (outcome: 'changed' | 'timeout' | 'aborted') => {
        clearTimeout(timer);
        this.waiting.delete(resume);
        request.signal?.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      const onAbort = () => finish('aborted');
      const resume = () => finish('changed');
      const timer = setTimeout(
        () => finish('timeout'),
        Math.max(0, request.timeoutMs),
      );
      timer.unref?.();
      this.waiting.add(resume);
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

/**
 * Runs the feed with its Feature Preview. `sync` turns the feed on or off to
 * match the preview: it is called when the preview changes, before every
 * read and at every moment a subscribed source reports, so a change made any
 * other way is caught by the next request or the next moment.
 *
 * On: the feed starts empty and every source subscribes. Off: every source
 * unsubscribes, the feed drops everything and every waiting poll ends, so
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
