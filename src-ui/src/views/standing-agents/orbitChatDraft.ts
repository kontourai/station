import type { OrbitChatHandoff } from '../../lib/put-in-orbit';

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/**
 * The setup draft a chat proposes. It is the person's own words, copied: the
 * first message becomes the brief and the later ones become notes.
 */
export function orbitDraftFromChat(
  handoff: Pick<OrbitChatHandoff, 'chatTitle' | 'requests'>,
) {
  const [first = '', ...later] = handoff.requests;
  return {
    name: handoff.chatTitle.trim().slice(0, 100),
    brief: first.slice(0, 12_000),
    notes: later.join('\n\n').slice(0, 8000),
  };
}

function clock(time: string): [number, number] | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

/** The next time this local weekday and clock time comes around. */
export function nextLocalOccurrence(
  day: number,
  time: string,
  now = new Date(),
): Date | undefined {
  const parts = clock(time);
  if (!parts) return undefined;
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    parts[0],
    parts[1],
  );
  const ahead = (day - next.getDay() + 7) % 7;
  next.setDate(next.getDate() + (ahead === 0 && next <= now ? 7 : ahead));
  return next;
}

/**
 * Older hosts run on UTC cron. `utcOffsetMinutes` is what the local time adds to
 * reach UTC (`Date#getTimezoneOffset`), so the weekday can move with it.
 */
export function weeklyUtcSchedule(
  day: number,
  time: string,
  utcOffsetMinutes: number,
): { cron: string; day: number; time: string } | undefined {
  const parts = clock(time);
  if (!parts || !Number.isInteger(day) || day < 0 || day > 6) return undefined;
  const week = 7 * 24 * 60;
  const minutes =
    (((day * 24 + parts[0]) * 60 + parts[1] + utcOffsetMinutes) % week) + week;
  const utcDay = Math.floor(minutes / (24 * 60)) % 7;
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  return {
    cron: `${minute} ${hour} * * ${utcDay}`,
    day: utcDay,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/** The same weekly time as cron in the routine's own time zone. */
export function weeklyCron(day: number, time: string): string | undefined {
  const parts = clock(time);
  if (!parts || !Number.isInteger(day) || day < 0 || day > 6) return undefined;
  return `${parts[1]} ${parts[0]} * * ${day}`;
}
