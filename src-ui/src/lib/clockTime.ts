let clockFormatter: Intl.DateTimeFormat | undefined;

/** "8:00 AM" for an hour and minute of the wall clock, in the reader's locale. */
export function wallClock(hour: number, minute: number): string {
  const time = Date.UTC(2001, 0, 1, hour, minute);
  if (Number.isNaN(time)) return new Date(time).toLocaleTimeString();
  if (!clockFormatter) {
    clockFormatter = new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
    });
    // Share the formatter across the list, then pick up any locale change.
    queueMicrotask(() => {
      clockFormatter = undefined;
    });
  }
  return clockFormatter.format(time);
}

/** A stored "08:00" as the reader writes it; anything else reads as nothing. */
export function readClock(value: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  return match ? wallClock(Number(match[1]), Number(match[2])) : '';
}

/** Every half hour of the day, in clock order, as stored values. */
export const HALF_HOURS: readonly string[] = Array.from(
  { length: 48 },
  (_, index) =>
    `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`,
);

const squash = (text: string) => text.toLowerCase().replace(/[\s.\u202f]/g, '');

/** On the way to a time: "8:" or "8:1". Nothing is wrong with it yet. */
export function startsClock(text: string): boolean {
  return /^\d{1,2}[:.h]\d?$/.test(text.trim().toLowerCase());
}

/**
 * What someone typed as a stored "HH:MM": "8", "815", "8:15 pm", "14:00", or a
 * time as this reader's locale writes it. Undefined when it is not a time.
 */
export function parseClock(text: string): string | undefined {
  const typed = squash(text);
  const listed = HALF_HOURS.find((value) => squash(readClock(value)) === typed);
  if (listed) return listed;
  const match = /^(\d{1,2})(?:[:h]?(\d{2}))?(am?|pm?)?$/.exec(typed);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const half = match[3]?.[0];
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half === 'p' ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return undefined;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
