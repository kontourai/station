/**
 * #5868: the milestone feed. One bounded, in-memory list of the moments a
 * follower of several chats waits for, read by poll or by stream instead of
 * polling each chat.
 *
 * A milestone carries ids and times only. It never carries message text, a
 * title, a description, tool output, a file path or a person's name: a
 * reader that needs any of those reads the chat with its own authority.
 */

/**
 * - `turn.finished`: a turn completed.
 * - `turn.failed`: a turn ended without completing (stopped, aborted, or an
 *   engine error that ended it).
 * - `person.needed`: the chat opened an approval or a question.
 * - `pull-request.feedback-waiting`: feedback on the chat's linked pull
 *   request is waiting on a person, because delivery paused or the agent has
 *   stopped. Station publishes no other pull request moment today.
 * - `run.finished` / `run.failed`: a scheduled Automation run that targets a
 *   chat settled.
 */
export const MILESTONE_KINDS = [
  'turn.finished',
  'turn.failed',
  'person.needed',
  'pull-request.feedback-waiting',
  'run.finished',
  'run.failed',
] as const;
export type MilestoneKind = (typeof MILESTONE_KINDS)[number];

export interface Milestone {
  /**
   * The milestone's position in the feed. It rises with time and is NOT a
   * count: the gap between two positions says how much time passed, never
   * how many milestones another reader received in between.
   */
  seq: number;
  kind: MilestoneKind;
  /** The Session (one engine run of a chat) the moment happened in. */
  sessionId: string;
  conversationId?: string;
  /** The Project's id on this Station; absent in the global space. */
  projectId?: string;
  turnId?: string;
  requestId?: string;
  /** The pull request's number on its forge, as the chat's link records it. */
  pullRequest?: { ref: string };
  runId?: string;
  occurredAt: string;
}

/**
 * Why a reader may have missed milestones: Station restarted (or the feed
 * was turned off and on), or the reader fell further behind than the feed
 * holds. `earliestSeq` is the earliest milestone still held that this reader
 * may read, when there is one.
 */
export interface MilestonesMissed {
  reason: 'restarted' | 'behind';
  earliestSeq?: number;
}

export interface MilestonePage {
  /** Oldest first. */
  milestones: Milestone[];
  /** Pass back as `after` to read what comes next. Opaque. */
  cursor: string;
  missed?: MilestonesMissed;
}

/** The most milestones one page returns, and the default. */
export const MILESTONE_PAGE_MAX_LIMIT = 500;
export const MILESTONE_PAGE_DEFAULT_LIMIT = 100;
/** The longest one poll holds open waiting for a milestone. */
export const MILESTONE_WAIT_MAX_MS = 50_000;

const ID_MAX_CHARS = 512;

const id = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= ID_MAX_CHARS
    ? value
    : undefined;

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
  const sessionId = id(raw.sessionId);
  const occurredAt = id(raw.occurredAt);
  if (
    !kind ||
    !sessionId ||
    !occurredAt ||
    Number.isNaN(Date.parse(occurredAt)) ||
    typeof raw.seq !== 'number' ||
    !Number.isSafeInteger(raw.seq) ||
    raw.seq < 1
  )
    return undefined;
  const conversationId = id(raw.conversationId);
  const projectId = id(raw.projectId);
  const turnId = id(raw.turnId);
  const requestId = id(raw.requestId);
  const runId = id(raw.runId);
  const ref = id(
    (raw.pullRequest as { ref?: unknown } | null | undefined)?.ref,
  );
  return {
    seq: raw.seq,
    kind,
    sessionId,
    ...(conversationId ? { conversationId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(turnId ? { turnId } : {}),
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
  const raw = value as Record<string, unknown>;
  if (raw.reason !== 'restarted' && raw.reason !== 'behind') return undefined;
  return {
    reason: raw.reason,
    ...(typeof raw.earliestSeq === 'number' &&
    Number.isSafeInteger(raw.earliestSeq)
      ? { earliestSeq: raw.earliestSeq }
      : {}),
  };
}

/** One page as this contract documents it, or `undefined` when it is not one. */
export function parseMilestonePage(value: unknown): MilestonePage | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const cursor = id(raw.cursor);
  if (!cursor || !Array.isArray(raw.milestones)) return undefined;
  const missed = parseMilestonesMissed(raw.missed);
  return {
    milestones: raw.milestones.flatMap((entry) => {
      const milestone = parseMilestone(entry);
      return milestone ? [milestone] : [];
    }),
    cursor,
    ...(missed ? { missed } : {}),
  };
}
