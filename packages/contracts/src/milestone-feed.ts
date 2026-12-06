/**
 * #5868: the milestone feed. One bounded, in-memory list of the moments a
 * person following several chats waits for, read by poll instead of polling
 * each chat.
 *
 * A milestone carries ids and times only. It never carries message text, a
 * title, a description, tool output, a file path or a person's name: a
 * reader that needs any of those reads the chat with its own authority.
 */

/**
 * - `turn.finished`: a turn completed.
 * - `turn.stopped`: a turn was stopped before it finished: a person stopped
 *   it, or it was interrupted (a restart, an engine that cancelled it).
 * - `turn.failed`: an engine error ended the turn.
 * - `person.needed`: the chat opened an approval or a question.
 * - `pull-request.feedback-waiting`: feedback on the chat's linked pull
 *   request is waiting on a person, because delivery paused or the agent has
 *   stopped. Station publishes no other pull request moment today.
 * - `run.finished` / `run.failed`: a scheduled Automation run whose own
 *   record names a chat settled.
 *
 * A turn milestone is published when the turn's ending is recorded, not after
 * the short hold notifications wait out, so a turn an engine at once follows
 * with another is reported as each ends.
 */
export const MILESTONE_KINDS = [
  'turn.finished',
  'turn.stopped',
  'turn.failed',
  'person.needed',
  'pull-request.feedback-waiting',
  'run.finished',
  'run.failed',
] as const;
export type MilestoneKind = (typeof MILESTONE_KINDS)[number];

export interface Milestone {
  kind: MilestoneKind;
  /** The Session (one engine run of a chat) the moment happened in. */
  sessionId: string;
  /** Present only when the reader may read the whole conversation. */
  conversationId?: string;
  /** The Project's id on this Station; absent in the global space. */
  projectId?: string;
  requestId?: string;
  /** The pull request's number on its forge, as the chat's link records it. */
  pullRequest?: { ref: string };
  runId?: string;
  /**
   * Wall-clock time the moment was published, for display. It is not a
   * position and does not order a page: a page is in publication order.
   */
  occurredAt: string;
}

/**
 * Why a reader may have missed milestones.
 *
 * - `restarted`: the feed cannot continue from the cursor it was given. The
 *   feed started over (Station restarted, or the feed was turned off and
 *   on), or the value is not a cursor this feed issued to this reader for
 *   this read. The page is everything still held that the reader may read.
 * - `behind`: the reader fell further behind than the feed holds, or the
 *   feed is holding as many owners as it can and none of this reader's
 *   milestones are kept. The page is what is still held after the cursor.
 */
export interface MilestonesMissed {
  reason: 'restarted' | 'behind';
}

export interface MilestonePage {
  /** Oldest first. */
  milestones: Milestone[];
  /**
   * Pass back as `after` to read what comes next. Opaque: its content is not
   * an interface, it is not comparable, and it is good only for the person
   * and the Project filter it was returned to, on this Station, until the
   * feed starts over.
   */
  cursor: string;
  missed?: MilestonesMissed;
}

/** The most milestones one page returns, and the default. */
export const MILESTONE_PAGE_MAX_LIMIT = 500;
export const MILESTONE_PAGE_DEFAULT_LIMIT = 100;
/** The longest one poll holds open waiting for a milestone. */
export const MILESTONE_WAIT_MAX_MS = 50_000;

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
/**
 * The one rule every id on a milestone meets: at most 128 characters, a
 * letter or digit first, then letters, digits, `.`, `_`, `:` and `-` only.
 * No space, slash or backslash, so an id is never a sentence or a path. A
 * value that fails is not an id and is left out.
 */
export function milestoneId(value: unknown): string | undefined {
  return typeof value === 'string' && ID.test(value) ? value : undefined;
}

/**
 * One milestone as this contract documents it, or `undefined` when the value
 * is not one. A field this contract does not name is dropped, so a client
 * never passes on whatever else a newer Station adds.
 */
export function parseMilestone(value: unknown): Milestone | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const raw = value as Record<string, unknown>;
  const kind = MILESTONE_KINDS.find((known) => known === raw.kind);
  const sessionId = milestoneId(raw.sessionId);
  const occurredAt =
    typeof raw.occurredAt === 'string' &&
    raw.occurredAt.length <= 40 &&
    !Number.isNaN(Date.parse(raw.occurredAt))
      ? raw.occurredAt
      : undefined;
  if (!kind || !sessionId || !occurredAt) return undefined;
  const conversationId = milestoneId(raw.conversationId);
  const projectId = milestoneId(raw.projectId);
  const requestId = milestoneId(raw.requestId);
  const runId = milestoneId(raw.runId);
  const ref = milestoneId(
    (raw.pullRequest as { ref?: unknown } | null | undefined)?.ref,
  );
  return {
    kind,
    sessionId,
    ...(conversationId ? { conversationId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(requestId ? { requestId } : {}),
    ...(ref ? { pullRequest: { ref } } : {}),
    ...(runId ? { runId } : {}),
    occurredAt,
  };
}

/** The `missed` notice as this contract documents it, or `undefined`. */
export function parseMilestonesMissed(
  value: unknown,
): MilestonesMissed | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const reason = (value as { reason?: unknown }).reason;
  return reason === 'restarted' || reason === 'behind' ? { reason } : undefined;
}

/** One page as this contract documents it, or `undefined` when it is not one. */
export function parseMilestonePage(value: unknown): MilestonePage | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.cursor !== 'string' ||
    raw.cursor.length === 0 ||
    raw.cursor.length > 256 ||
    !Array.isArray(raw.milestones)
  )
    return undefined;
  const missed = parseMilestonesMissed(raw.missed);
  return {
    milestones: raw.milestones.flatMap((entry) => {
      const milestone = parseMilestone(entry);
      return milestone ? [milestone] : [];
    }),
    cursor: raw.cursor,
    ...(missed ? { missed } : {}),
  };
}
