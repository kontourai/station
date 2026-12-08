/**
 * #5868: the milestone feed's read. It holds nothing: a page is computed from
 * the durable event record at the moment it is asked for, and the next
 * request starts again from the cursor it returned. There is no buffer, no
 * waiter, no timer and no hook into anything that publishes.
 *
 * **What a milestone is.** One stored Session event of the Station's operator,
 * in one Project:
 *
 * - `turn.completed` is `turn.finished`, or `turn.stopped` when the engine
 *   reports it as cancelled;
 * - `turn.aborted` is `turn.stopped`;
 * - `runtime.error` on a turn is `turn.failed` (a Codex error the engine will
 *   retry is not a failure);
 * - `request.opened` is `person.needed`.
 *
 * The turn kinds are the server's own terminal classification
 * (`canonicalTerminalOutcome`) read the way the Session digest reads it
 * (`digestTurnOutcome`). Pull request feedback belongs to a conversation, not
 * to one stored Session event, so it is not a milestone.
 *
 * **One row per turn.** A turn's row is its first terminal event, in the
 * order the store holds them. A Stop writes `turn.aborted` at once, and the
 * engine may later write `turn.completed` with `finishReason: cancelled` for
 * the same turn. The digest selects the last terminal event
 * (`readTurnDigestFacts`), which can change after a reader has been given a
 * row; the first cannot, so a turn is one row however the writes fall across
 * a reader's requests. Whether a terminal event has an earlier one is looked
 * for among the `MILESTONE_LOOKBACK_MAX` (200) events of the same Session and
 * turn that immediately precede it, newest first, stopping at the first
 * terminal one (`readMilestoneTurnEnd`, through the existing
 * `(thread_id, turn_id, sequence)` index). **Limit:** a turn that records a
 * second terminal event more than 200 of its own events after the first would
 * produce a second row; Station does not write turns that way.
 *
 * **A row names a Session and a time**, never a conversation: reading the
 * conversation's lineage is unbounded work and is not this read's to do.
 * A Session is in a Project when its own start record says so
 * (`projectIdOf`).
 *
 * **Bounded work.** A read examines at most `MILESTONE_EXAMINE_MAX` events
 * after its cursor, through the index on the store's own position
 * (`scanMilestoneEvents`), and returns the position of the last event it
 * examined. 2,000 is a few busy turns' worth of events: one read is a handful
 * of milliseconds, and a follower that fell behind catches up in a few more
 * reads, each answered at once. Past the window the read does, for each
 * Session of the operator that has a candidate event in it, the owner and
 * Project lookups, and for each event that would become a row (owner and
 * Project already matched) a lookback of at most 200 index rows. A page holds
 * at most `limit` (at most 100) rows, so one request visits at most 6 (the
 * cursor, the Project, the head) + 2,000 (the window's count) + 2,000 (its
 * candidate rows) + 3 x 2,000 (an owner and up to two Project reads for each
 * distinct Session with a candidate, at the extreme of 2,000 Sessions) +
 * 100 x 201 (a row read and its lookback) = 30,106 rows, and a few hundred in
 * practice.
 *
 * **A Session is in a Project** only when its own start record names the
 * Project's id. A Session attached from outside Station records a slug and no
 * id, so it is not in the feed yet: it produces no row, and the cursor moves
 * past it.
 *
 * **Cursor.** The store's position of the last event examined, with a tag of
 * the store's identity so a position from another store, or one from before a
 * restore, is refused rather than followed. A cursor the store cannot have
 * produced (not one of ours, a position past its head) is `invalid_cursor`.
 * When the window is not full and no row was cut by the limit, the cursor is
 * the store's head, read in the window's own snapshot: positions that no
 * longer hold events (a deleted Session's tail) are passed, and `more` is
 * false, so a follower pauses.
 *
 * **Archived events.** The read covers the events in the live table.
 * Retention moves a conversation's events out of it only after the whole
 * conversation has been idle for the retention period (at least one day); a
 * milestone in a Session archived before it is read is not returned, and one
 * restored later sits at its old position behind the cursor and is not
 * returned either.
 */
import { createHash } from 'node:crypto';
import type {
  Milestone,
  MilestoneKind,
  MilestonePage,
} from '@kontourai/station-contracts/milestone-feed';
import { canonicalTerminalOutcome } from './canonical-terminal-outcome.js';
import type { EventStore } from './event-store.js';
import { digestTurnOutcome } from './session-digest.js';

/** The most events one read examines past its cursor. */
export const MILESTONE_EXAMINE_MAX = 2_000;

/**
 * The most events of a turn's own, immediately before a terminal event, that
 * are looked at to see whether the turn already ended.
 */
export const MILESTONE_LOOKBACK_MAX = 200;

const DIGEST_KIND = {
  completed: 'turn.finished',
  interrupted: 'turn.stopped',
  failed: 'turn.failed',
} as const;

/** Everything a read asks of the rest of Station. */
export interface MilestoneFeedReads {
  eventStore: Pick<
    EventStore,
    | 'scanMilestoneEvents'
    | 'readMilestoneTurnEnd'
    | 'headGlobalSequence'
    | 'eventStreamEpoch'
  >;
  /** The person recorded as owning a Session, if one is. */
  sessionOwnerId(sessionId: string): string | undefined;
  /** The `ProjectConfig.id` a Session is in, if it is in one. */
  projectIdOf(sessionId: string): string | undefined;
  /** The one person whose Sessions are read. */
  operatorId: string;
  /** Overrides {@link MILESTONE_EXAMINE_MAX}, for a test of the bound. */
  examineMax?: number;
  /** Overrides {@link MILESTONE_LOOKBACK_MAX}, for a test of the bound. */
  lookbackMax?: number;
}

/** The tag a cursor carries for this store: not the identity itself. */
const storeTag = (reads: MilestoneFeedReads): string =>
  createHash('sha256')
    .update(
      `station-milestone-cursor/v1\n${reads.eventStore.eventStreamEpoch()}`,
    )
    .digest('hex')
    .slice(0, 12);

const CURSOR = /^([0-9a-f]{12})-(0|[1-9][0-9]{0,15})$/u;

/** The position a cursor names, or `undefined` when this store did not issue it. */
function positionOf(
  reads: MilestoneFeedReads,
  cursor: string,
): number | undefined {
  const match = CURSOR.exec(cursor);
  if (!match || match[1] !== storeTag(reads)) return undefined;
  const position = Number(match[2]);
  return Number.isSafeInteger(position) &&
    position <= reads.eventStore.headGlobalSequence()
    ? position
    : undefined;
}

const cursorAt = (reads: MilestoneFeedReads, position: number): string =>
  `${storeTag(reads)}-${position}`;

/**
 * The page after `after`, or `undefined` when `after` is not a cursor this
 * store issued. Without `after` the page is empty and its cursor is the head
 * of the record: a follower that starts here sees what happens from now on.
 */
export function readMilestonePage(
  reads: MilestoneFeedReads,
  query: { projectId: string; after?: string; limit: number },
): MilestonePage | undefined {
  const { eventStore } = reads;
  if (query.after === undefined)
    return {
      milestones: [],
      cursor: cursorAt(reads, eventStore.headGlobalSequence()),
      more: false,
    };
  const after = positionOf(reads, query.after);
  if (after === undefined) return undefined;

  const examineMax = reads.examineMax ?? MILESTONE_EXAMINE_MAX;
  const scan = eventStore.scanMilestoneEvents(after, examineMax);
  // Decided once per Session in this read.
  const owners = new Map<string, boolean>();
  const isOperators = (sessionId: string) => {
    let owned = owners.get(sessionId);
    if (owned === undefined) {
      owned = reads.sessionOwnerId(sessionId) === reads.operatorId;
      owners.set(sessionId, owned);
    }
    return owned;
  };
  const projects = new Map<string, string | undefined>();
  const projectOf = (sessionId: string) => {
    if (!projects.has(sessionId))
      projects.set(sessionId, reads.projectIdOf(sessionId));
    return projects.get(sessionId);
  };

  const milestones: Milestone[] = [];
  let position = scan.last;
  let cutByLimit = false;
  // A page looks back at most `limit` times, whether or not a look gives a
  // row: a late second end of a turn costs a look and gives none.
  let lookups = 0;
  let processed = after;
  for (const event of scan.events) {
    if (
      isOperators(event.threadId) &&
      projectOf(event.threadId) === query.projectId
    ) {
      const looksBack = needsLookback(event);
      if (looksBack && lookups === query.limit) {
        // The looks are spent. Stop before this event: the next read starts
        // at it. At least one event was processed, so the cursor moved.
        position = processed;
        cutByLimit = true;
        break;
      }
      if (looksBack) lookups += 1;
      const kind = kindOf(reads, event);
      if (kind) {
        milestones.push({ kind, sessionId: event.threadId, at: event.at });
        if (milestones.length === query.limit) {
          // Stopped here: what was examined after this row is read again.
          position = event.globalSequence;
          cutByLimit = true;
          break;
        }
      }
    }
    processed = event.globalSequence;
  }
  // A window that is not full reached the end of the record: everything past
  // `last` up to the head is a position that holds no event.
  if (!cutByLimit && scan.examined < examineMax)
    position = Math.max(position, scan.head);
  return {
    milestones,
    cursor: cursorAt(reads, position),
    more: position < scan.head,
  };
}

/** Whether deciding this event's row takes a look at its turn's earlier events. */
const needsLookback = (event: { turnId?: string; method: string }): boolean =>
  event.method !== 'request.opened' && Boolean(event.turnId);

function kindOf(
  reads: MilestoneFeedReads,
  event: {
    globalSequence: number;
    turnId?: string;
    provider: string;
    method: string;
  },
): MilestoneKind | undefined {
  if (event.method === 'request.opened') return 'person.needed';
  if (!event.turnId) return undefined;
  const facts = reads.eventStore.readMilestoneTurnEnd(
    event.globalSequence,
    reads.lookbackMax ?? MILESTONE_LOOKBACK_MAX,
  );
  if (
    facts.earlierEnd ||
    !canonicalTerminalOutcome({
      method: event.method,
      turnId: event.turnId,
      provider: event.provider,
      ...(facts.retriable ? { retriable: true } : {}),
    })
  )
    return undefined;
  const outcome = digestTurnOutcome({
    method: event.method as 'turn.completed' | 'turn.aborted' | 'runtime.error',
    ...(facts.finishReason ? { finishReason: facts.finishReason } : {}),
  });
  return outcome === 'open' ? undefined : DIGEST_KIND[outcome];
}
