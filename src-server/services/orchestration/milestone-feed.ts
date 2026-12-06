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
 * (`digestTurnOutcome`), so a milestone and a digest cannot disagree. Pull
 * request feedback belongs to a conversation, not to one stored Session
 * event, so it is not a milestone.
 *
 * **Bounded work.** A read examines at most `MILESTONE_EXAMINE_MAX` events
 * after its cursor, through the index on the store's own position
 * (`scanMilestoneEvents`), and returns the position of the last event it
 * examined. 2,000 is a few busy turns' worth of events: one read is a handful
 * of milliseconds, and a follower that fell behind catches up in a few more
 * reads, each answered at once.
 *
 * **Cursor.** The store's position of the last event examined, with a tag of
 * the store's identity so a position from another store, or one from before a
 * restore, is refused rather than followed. A cursor the store cannot have
 * produced (not one of ours, a position past its head) is `invalid_cursor`.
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
    | 'readMilestoneEndFacts'
    | 'headGlobalSequence'
    | 'eventStreamEpoch'
    | 'conversationForSession'
  >;
  /** The person recorded as owning a Session, if one is. */
  sessionOwnerId(sessionId: string): string | undefined;
  /** The `ProjectConfig.id` a Session is in, if it is in one. */
  projectIdOf(sessionId: string): string | undefined;
  /** The existing read check on a whole conversation, for this reader. */
  readsConversation(conversationId: string): boolean;
  /** The one person whose Sessions are read. */
  operatorId: string;
  /** Overrides {@link MILESTONE_EXAMINE_MAX}, for a test of the bound. */
  examineMax?: number;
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

  const scan = eventStore.scanMilestoneEvents(
    after,
    reads.examineMax ?? MILESTONE_EXAMINE_MAX,
  );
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
  for (const event of scan.events) {
    if (!isOperators(event.threadId)) continue;
    if (projectOf(event.threadId) !== query.projectId) continue;
    const kind = kindOf(reads, event);
    if (!kind) continue;
    const conversationId = eventStore.conversationForSession(
      event.threadId,
    )?.conversationId;
    milestones.push({
      kind,
      sessionId: event.threadId,
      ...(conversationId && reads.readsConversation(conversationId)
        ? { conversationId }
        : {}),
      at: event.at,
    });
    if (milestones.length === query.limit) {
      // Stopped here: what was examined after this row is read again.
      position = event.globalSequence;
      break;
    }
  }
  return {
    milestones,
    cursor: cursorAt(reads, position),
    more: position < eventStore.headGlobalSequence(),
  };
}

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
  const facts = reads.eventStore.readMilestoneEndFacts(event.globalSequence);
  if (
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
