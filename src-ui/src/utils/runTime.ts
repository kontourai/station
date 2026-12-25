import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';

// A module of its own, not part of `relativeTime.ts`: that one is on the eager
// entry path (the held-read note and the Station switcher format with it), and
// a lazy view importing a new export from an eager module makes the export
// part of the entry bundle. Only the schedule surfaces read these.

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
  parts: {
    weekday?: boolean;
    date?: boolean;
    zone?: boolean;
    timeZone?: string;
  } = {},
): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  return date.toLocaleString(undefined, {
    ...(parts.weekday ? { weekday: 'short' } : {}),
    ...(parts.date ? { day: 'numeric', month: 'short' } : {}),
    hour: 'numeric',
    minute: '2-digit',
    timeZone: parts.timeZone,
    ...(parts.zone ? { timeZoneName: 'short' } : {}),
  });
}

/**
 * Whether a schedule's rule names a zone that is not the reader's, the same
 * question `scheduleSentence` asks. Then a time beside it on the reader's
 * clock says whose clock it is.
 */
export function inAnotherZone(
  schedule: SchedulerSchedule,
  readerZone: string | undefined,
): boolean {
  return (
    schedule.kind === 'cron' && (schedule.timezone ?? 'UTC') !== readerZone
  );
}

/** How long a run took: "2 min", or seconds for a run under a minute. */
export function durationText(secs: number | undefined): string {
  if (secs === undefined || !Number.isFinite(secs)) return '—';
  if (secs < 60) return `${Math.max(0, Math.round(secs))} sec`;
  return `${Math.round(secs / 60)} min`;
}

/**
 * A time and its AM or PM, joined by a no-break space (code point 0xA0), so a
 * narrow row breaks at its separators and never between "8:00" and "AM".
 * Apply it where the text is drawn, not to a string other code compares.
 */
export function keepMeridiem(text: string): string {
  return text.replace(/\s([AP]M)\b/gi, `${String.fromCharCode(0xa0)}$1`);
}
