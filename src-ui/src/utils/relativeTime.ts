/**
 * THE one time format for the work surfaces (Home, the inboxes, Activity,
 * the hover card and Details sheet). The default compact form uses `now`
 * under a minute, then `2m`, `41m`, `1h`, `2d`, and a short date (`Sep 12`)
 * once a week has passed, because "9d" stops being a duration anyone reads.
 * The absolute instant belongs in a tooltip (`absoluteTime`), never in body
 * text.
 *
 * archive#1795: `updatedAt` is only ever a real epoch-ms stamp when it is
 * positive — a real `Date.now`-derived value is never 0 or negative. The
 * reported bug was exactly this guard's absence: an un-timestamped item's
 * `updatedAt` reduced to a literal 0 upstream and this function happily
 * computed "20668d" (elapsed since 1970) as if that were a real duration.
 * The upstream fix (home-view-model.ts's `latestChatTimestamp`) means a real
 * item should never reach here with `updatedAt <= 0` anymore, but this is
 * the last-resort display guard the issue asked for — no relative-time
 * string here is ever allowed to read as a plausible multi-year duration
 * derived from the absence of data.
 */
import { parseEpochMs } from './parseEpochMs';

const DAY_MS = 24 * 60 * 60_000;
const SHORT_DATE_AFTER_MS = 7 * DAY_MS;

const DATE_FORMATS = {
  short: { month: 'short', day: 'numeric' },
  year: { month: 'short', day: 'numeric', year: 'numeric' },
  absolute: {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  },
  clock: { hour: 'numeric', minute: '2-digit' },
  weekday: { weekday: 'short' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

let dateFormatters:
  | Partial<Record<keyof typeof DATE_FORMATS, Intl.DateTimeFormat>>
  | undefined;

function formatLocalDate(
  date: Date,
  format: keyof typeof DATE_FORMATS,
): string {
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  if (!dateFormatters) {
    dateFormatters = {};
    queueMicrotask(() => {
      dateFormatters = undefined;
    });
  }
  dateFormatters[format] ??= new Intl.DateTimeFormat(
    undefined,
    DATE_FORMATS[format],
  );
  return dateFormatters[format].format(date);
}

export function relativeTime(
  updatedAt: number,
  now: number,
  form: 'compact' | 'explicit' = 'compact',
): string {
  const compact = compactRelativeTime(updatedAt, now);
  if (form === 'compact') return compact;
  if (compact === 'now') return 'just now';
  return /^\d+[mhd]$/.test(compact) ? `${compact} ago` : `on ${compact}`;
}

function compactRelativeTime(updatedAt: number, now: number): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return 'now';
  const elapsed = Math.max(0, now - updatedAt);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  if (elapsed < SHORT_DATE_AFTER_MS) return `${Math.floor(hours / 24)}d`;
  return shortDate(updatedAt, now);
}

/** "Sep 12", or "Sep 12, 2025" once the year differs from `now`'s. */
function shortDate(at: number, now: number): string {
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return formatLocalDate(date, sameYear ? 'short' : 'year');
}

/**
 * The absolute instant, for a `title` tooltip beside a relative time:
 * "1 Oct 2026, 17:32". Empty for a stamp that is not a real time, so a
 * caller can set no tooltip rather than one that says the epoch.
 */
export function absoluteTime(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  return formatLocalDate(new Date(at), 'absolute');
}

/**
 * The absolute date and time (`absoluteTime`'s format) for an ISO stamp or an
 * epoch-ms value, for detail text that states when something happened.
 * `fallback` (nothing, by default) stands in for a stamp that is absent or
 * unparseable, so no surface prints "Invalid Date".
 */
export function formatDateTime(
  value: string | number | null | undefined,
  fallback = '',
): string {
  const at = typeof value === 'number' ? value : parseEpochMs(value);
  return (at === undefined ? '' : absoluteTime(at)) || fallback;
}

/**
 * A future instant as a wall-clock time, for a sentence that says when
 * something will happen ("Resets 11:00 PM"): the local time, with the short
 * weekday when it is not on `now`'s day ("Mon 11:00 PM"). Not a row time:
 * rows say how long ago with `relativeTime`.
 */
export function clockTime(at: number, now: number): string {
  const date = new Date(at);
  const time = formatLocalDate(date, 'clock');
  return date.toDateString() === new Date(now).toDateString()
    ? time
    : `${formatLocalDate(date, 'weekday')} ${time}`;
}

/**
 * When a snooze ends, so each choice tells days apart: the local time today
 * ("6:00 PM"), "tomorrow 9:00 AM", the short weekday within six days
 * ("Mon 9:00 AM"), and the short date after that ("Nov 30 9:00 AM"). Days are
 * counted on the calendar, so a daylight-saving change does not shift them.
 */
export function wakeTime(at: number, now: number): string {
  const date = new Date(at);
  const time = formatLocalDate(date, 'clock');
  const day = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(date) - day(new Date(now))) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days < 7) return `${formatLocalDate(date, 'weekday')} ${time}`;
  return `${formatLocalDate(date, 'short')} ${time}`;
}

/**
 * A transcript row's own clock time, for the phone answer's meta row: the
 * local time ("7:36 AM") on `now`'s day, and with the short date otherwise
 * ("Oct 3, 7:36 AM"; the year too once it differs). Unlike the work
 * surfaces' relative `relativeTime`, a transcript reads as a log, so the row
 * states when it happened. Empty for a stamp that is not a real time.
 */
export function messageTime(at: number, now: number): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  const time = formatLocalDate(date, 'clock');
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return `${shortDate(at, now)}, ${time}`;
}

/**
 * A run's moment in the reader's own zone, the one formatter for the schedule
 * surfaces (the automation row, its facts, the run table and the project
 * schedule list). Named parts say how precise it is: `weekday` ("Fri"),
 * `date` ("20 Nov"; day and month in the reader's order) and `zone` (a
 * short zone label, for an instant read beside a rule stated in another zone).
 * Always the hour and minute. A schedule's own zone is a different question
 * and stays with the schedule rule.
 */
export function runInstant(
  at: number,
  parts: { weekday?: boolean; date?: boolean; zone?: boolean } = {},
): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  return date.toLocaleString(undefined, {
    ...(parts.weekday ? { weekday: 'short' } : {}),
    ...(parts.date ? { day: 'numeric', month: 'short' } : {}),
    hour: 'numeric',
    minute: '2-digit',
    ...(parts.zone ? { timeZoneName: 'short' } : {}),
  });
}

/**
 * A time and its AM or PM, joined by a no-break space (code point 0xA0), so a
 * narrow row breaks at its separators and never between "8:00" and "AM".
 * Apply it where the text is drawn, not to a string other code compares.
 */
export function keepMeridiem(text: string): string {
  return text.replace(/\s([AP]M)\b/gi, `${String.fromCharCode(0xa0)}$1`);
}

/** How long a run took: "2 min", or seconds for a run under a minute. */
export function durationText(secs: number | undefined): string {
  if (secs === undefined || !Number.isFinite(secs)) return '—';
  if (secs < 60) return `${Math.max(0, Math.round(secs))} sec`;
  return `${Math.round(secs / 60)} min`;
}

/**
 * "2m ago" / "just now": the sentence form, for prose that needs a clause
 * ("checked just now"). The compact work row also uses this wording
 * to distinguish recency from its elapsed and scheduled clocks.
 */
export function relativeTimeAgo(updatedAt: number, now: number): string {
  return relativeTime(updatedAt, now, 'explicit');
}

/**
 * `relativeTime` for an ISO stamp, so a surface holding a wire timestamp does
 * not write its own parse-and-bucket copy. `fallback` (nothing, by default)
 * stands in for a stamp that is absent or unparseable.
 */
export function relativeTimeFromIso(
  iso: string | null | undefined,
  now: number = Date.now(),
  fallback = '',
): string {
  const at = parseEpochMs(iso);
  return at === undefined ? fallback : relativeTime(at, now);
}

/** `relativeTimeAgo` for an ISO stamp; see `relativeTimeFromIso`. */
export function relativeTimeAgoFromIso(
  iso: string | null | undefined,
  now: number = Date.now(),
  fallback = '',
): string {
  const at = parseEpochMs(iso);
  return at === undefined ? fallback : relativeTimeAgo(at, now);
}

/**
 * The one elapsed-duration format, distinct from relative timestamps:
 * `12s` under a minute, then `4m 10s`, then `1h 4m` (`2h` on the hour). How long
 * a turn has run, how long a run has been quiet — every row, card, strip and
 * sentence that says how long something has lasted reads it here, so the
 * same item never reads "4m 10s" on one surface and "4m" on another.
 * Live clocks retain seconds under an hour.
 */
export function formatDuration(
  elapsedMs: number,
  mode: 'live' | 'coarse' = 'live',
): string {
  const seconds = Number.isFinite(elapsedMs)
    ? Math.max(0, Math.floor(elapsedMs / 1000))
    : 0;
  if (mode === 'coarse') {
    const minutes = Math.round(seconds / 60);
    if (minutes < 1) return 'under a minute';
    if (minutes < 60)
      return `about ${minutes} minute${minutes === 1 ? '' : 's'}`;
    const hours = Math.round(minutes / 60);
    return `about ${hours} hour${hours === 1 ? '' : 's'}`;
  }
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}
