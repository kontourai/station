/**
 * #5868: the milestone feed. A read the Station's operator repeats to learn
 * which of their own chats ended a turn or need a person, without asking each
 * chat. Station holds nothing between two reads: each is answered at once from
 * the durable event record, and a follower is a client that asks again after
 * a pause.
 *
 * A milestone carries ids and a time only. It never carries message text, a
 * title, a description, tool output, a file path, a turn id, a request id or a
 * person's name: a reader that needs any of those reads the chat with its own
 * authority.
 */

/**
 * - `turn.finished`: a turn completed.
 * - `turn.stopped`: a turn was stopped before it finished: a person stopped
 *   it, or an engine cancelled it.
 * - `turn.failed`: an engine error ended the turn.
 * - `person.needed`: the Session opened an approval or a question.
 *
 * A turn is one row: its first terminal event, however the engine's later
 * writes for the same turn (a Stop is followed by the engine's own
 * cancelled completion) fall across reads.
 */
export const MILESTONE_KINDS = [
  'turn.finished',
  'turn.stopped',
  'turn.failed',
  'person.needed',
] as const;
export type MilestoneKind = (typeof MILESTONE_KINDS)[number];

export interface Milestone {
  kind: MilestoneKind;
  /** The Session (one engine run of a chat) the moment happened in. */
  sessionId: string;
  /** When Station recorded the moment, as an ISO 8601 time. */
  at: string;
}

export interface MilestonePage {
  /** Oldest first. */
  milestones: Milestone[];
  /**
   * Pass back as `after` to read what comes next. Opaque: its content is not
   * an interface and it is not comparable. It is a place in this Station's
   * event record, good on this Station only.
   */
  cursor: string;
  /**
   * `true` when the read stopped at its limit or at the most events one read
   * examines, so asking again at once may find more. `false`: this page
   * reached the end of the record, so a follower pauses before it asks again.
   */
  more: boolean;
}

/** The most milestones one page returns, and the default. */
export const MILESTONE_PAGE_MAX_LIMIT = 100;
export const MILESTONE_PAGE_DEFAULT_LIMIT = 50;

/**
 * The shortest pause a follower may take between two reads that reached the
 * end of the record. The server does not enforce it: it is the least a client
 * agrees to, so no follower spins.
 */
export const MILESTONE_FOLLOW_MIN_INTERVAL_MS = 1_000;
/** The longest pause: an hour, well inside what a timer can hold. */
export const MILESTONE_FOLLOW_MAX_INTERVAL_MS = 3_600_000;
/** How long one read may take before the client gives up on it. */
export const MILESTONE_READ_DEADLINE_MS = 30_000;

/** Control characters, built by code point so no invisible byte is typed. */
const CONTROL_CHARACTER = new RegExp(
  `[${String.fromCodePoint(0)}-${String.fromCodePoint(0x1f)}${String.fromCodePoint(0x7f)}-${String.fromCodePoint(0x9f)}]`,
  'u',
);

/**
 * The one rule every id on a milestone meets: a non-empty string of at most
 * 256 characters with no control character, so an id is never a line break
 * or an escape sequence. A value that fails is not an id.
 */
export function milestoneId(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    !CONTROL_CHARACTER.test(value)
    ? value
    : undefined;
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
  const at =
    typeof raw.at === 'string' &&
    raw.at.length <= 40 &&
    !Number.isNaN(Date.parse(raw.at))
      ? raw.at
      : undefined;
  if (!kind || !sessionId || !at) return undefined;
  return { kind, sessionId, at };
}

/**
 * One page as this contract documents it, or `undefined` when it is not one.
 * A row that is not a milestone makes the page not a page: a client never
 * continues past a row it could not read.
 */
export function parseMilestonePage(value: unknown): MilestonePage | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.cursor !== 'string' ||
    raw.cursor.length === 0 ||
    raw.cursor.length > 256 ||
    typeof raw.more !== 'boolean' ||
    !Array.isArray(raw.milestones)
  )
    return undefined;
  const milestones: Milestone[] = [];
  for (const entry of raw.milestones) {
    const milestone = parseMilestone(entry);
    if (!milestone) return undefined;
    milestones.push(milestone);
  }
  return { milestones, cursor: raw.cursor, more: raw.more };
}
