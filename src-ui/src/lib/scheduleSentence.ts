import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import { formatSchedule } from '../components/scheduler/scheduleValue';
import type { LocaleContextValue } from '../i18n/LocaleContext';

const WEEKDAYS = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays',
];

/** "8:00 AM" for an hour and minute of the wall clock, in the reader's locale. */
function wallClock(hour: number, minute: number): string {
  return new Date(Date.UTC(2001, 0, 1, hour, minute)).toLocaleTimeString(
    undefined,
    { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' },
  );
}

/** ", Denver time" when the rule's zone is not the reader's; "" when it is. */
function zoneSuffix(zone: string, readerZone: string | undefined): string {
  if (zone === readerZone) return '';
  if (/^(Etc\/)?(UTC|GMT|UCT|Zulu|Universal)$/.test(zone)) return ', UTC';
  // POSIX signs are inverted: Etc/GMT+5 is five hours behind UTC.
  const fixed = /^Etc\/GMT([+-])(\d{1,2})$/.exec(zone);
  if (fixed) return `, UTC${fixed[1] === '+' ? '\u2212' : '+'}${fixed[2]}`;
  const city = zone.split('/').at(-1)?.replaceAll('_', ' ');
  return `, ${city ?? zone} time`;
}

/**
 * The schedule as a sentence: "Weekdays at 8:00 AM", "Mondays at 9:00 AM",
 * "Every 2 hours". A cron rule reads in the zone it is written in; the zone
 * is named only when it is not the reader's. A rule this cannot say plainly
 * falls back to a longer cron description with the same zone wording.
 */
export function scheduleSentence(
  schedule: SchedulerSchedule,
  readerZone: string | undefined,
  locale?: LocaleContextValue,
): string {
  if (schedule.kind === 'every') return formatSchedule(schedule);
  if (schedule.kind === 'at')
    return `Once, ${new Date(schedule.timeMs).toLocaleString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    })}`;
  const zone = schedule.timezone ?? 'UTC';
  const fields = schedule.expr.trim().split(/\s+/);
  const [minute, hour, dom, month, dow] = fields;
  const plain = (value: string | undefined) =>
    value !== undefined && /^\d{1,2}$/.test(value);
  if (fields.length === 5 && plain(minute) && plain(hour) && dom === '*') {
    const time = locale?.translation
      ? locale.formatDate(Date.UTC(2001, 0, 1, Number(hour), Number(minute)), {
          hour: 'numeric',
          minute: '2-digit',
          timeZone: 'UTC',
        })
      : wallClock(Number(hour), Number(minute));
    const days =
      month !== '*'
        ? null
        : dow === '*'
          ? 'Every day'
          : dow === '1-5' || dow === '1,2,3,4,5'
            ? 'Weekdays'
            : dow === '0,6' || dow === '6,0'
              ? 'Weekends'
              : /^[0-6]$/.test(dow ?? '')
                ? WEEKDAYS[Number(dow)]
                : null;
    if (days && locale?.translation) {
      // January 7, 2001 is a Sunday, cron day zero. Keep the rule's wall clock.
      const dayLabel = /^[0-6]$/.test(dow)
        ? locale.formatDate(Date.UTC(2001, 0, 7 + Number(dow)), {
            weekday: 'long',
            timeZone: 'UTC',
          })
        : locale.builtIn(days);
      const phrase = locale.message('schedule.time', { days: dayLabel, time });
      return zone === readerZone ? phrase : `${phrase} · \u2068${zone}\u2069`;
    }
    if (days) return `${days} at ${time}${zoneSuffix(zone, readerZone)}`;
  }
  const description = describeCron(schedule.expr) ?? 'Custom schedule';
  return `${description}${zoneSuffix(zone, readerZone)}`;
}

/**
 * #1536 D1: the SCHEDULE's zone, because a cron expression alone does not say
 * what its hour means. This used to take a reference `Date` and apply
 * `setUTCHours`, then label the result with the READER's zone abbreviation —
 * two independent errors that compounded: `0 8 * * 1-5` in America/Denver
 * rendered as "2:00 AM MDT" for a job that fires at 8:00 AM MDT. The reference
 * date existed only to serve that UTC assumption and is gone with it.
 *
 * Absent `timezone` is labelled UTC, which is what the scheduler actually does
 * with an unzoned schedule (`nextOccurrences`) — not a guess, and not silence.
 */
export function cronToHuman(
  cron: string,
  options?: { timezone?: string },
): string | null {
  return describeCron(cron, options?.timezone ?? 'UTC');
}

function describeCron(cron: string, zoneLabel?: string): string | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  if (parts.some((p) => !/^[\d*,\-/]+$/.test(p))) return null;
  const [min, hour, dom, mon, dow] = parts;

  const DAYS = [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ];
  const MONTHS = [
    '',
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];

  const fmtTime = (hour: string, minute: string) => {
    const time = wallClock(
      Number.parseInt(hour, 10),
      Number.parseInt(minute, 10),
    );
    return zoneLabel ? `${time} · ${zoneLabel}` : time;
  };

  const fmtDow = (d: string) => {
    if (d === '*') return '';
    if (d === '1-5') return 'Monday through Friday';
    if (d === '0,6') return 'weekends';
    return d
      .split(',')
      .map((v) => {
        if (v.includes('-')) {
          const [a, b] = v.split('-').map(Number);
          return `${DAYS[a]} through ${DAYS[b]}`;
        }
        return DAYS[parseInt(v, 10)] || v;
      })
      .join(', ');
  };

  const fmtDom = (d: string) => (d === '*' ? '' : `on day ${d} of the month`);
  const fmtMon = (m: string) =>
    m === '*'
      ? ''
      : `in ${m
          .split(',')
          .map((v) => MONTHS[parseInt(v, 10)] || v)
          .join(', ')}`;

  const parseStep = (field: string) => {
    if (!field.includes('/')) return null;
    const [, step] = field.split('/');
    return { step: parseInt(step, 10) };
  };

  try {
    const minStep = parseStep(min);
    const hourStep = parseStep(hour);

    if (minStep && hour === '*' && dom === '*' && mon === '*' && dow === '*')
      return `Every ${minStep.step} minutes`;

    if (minStep && hour.includes('-') && !hourStep) {
      const [hStart, hEnd] = hour.split('-');
      const start = fmtTime(hStart, '0').replace(/:00\s/, ' ');
      const end = fmtTime(hEnd, '0').replace(/:00\s/, ' ');
      const dowStr = fmtDow(dow);
      const base = `Every ${minStep.step} min, ${start}–${end}`;
      return dowStr ? `${base}, ${dowStr}` : base;
    }

    if (
      hourStep &&
      /^\d+$/.test(min) &&
      hour.startsWith('*/') &&
      dom === '*' &&
      mon === '*' &&
      dow === '*'
    )
      return `Every ${hourStep.step} hours at :${min.padStart(2, '0')}`;

    if (
      hour.includes(',') &&
      /^\d+$/.test(min) &&
      dom === '*' &&
      mon === '*' &&
      dow === '*'
    ) {
      const hours = hour.split(',').map(Number);
      const spacing = hours[1] - hours[0];
      if (
        hours.every(
          (value, index) =>
            Number.isInteger(value) &&
            value >= 0 &&
            value < 24 &&
            value === hours[0] + index * spacing,
        ) &&
        spacing > 0 &&
        spacing * hours.length === 24
      )
        return `Every ${spacing} hours, including ${fmtTime(String(hours[0]), min)}`;
    }

    if (!/^(?:\*|\d+)$/.test(hour) || !/^(?:\*|\d+)$/.test(min)) return null;

    const time =
      hour !== '*' && min !== '*'
        ? fmtTime(hour, min)
        : hour === '*' && min === '*'
          ? 'every minute'
          : hour === '*' && min !== '*'
            ? `every hour at :${/^\d+$/.test(min) ? min.padStart(2, '0') : min}`
            : `at minute ${min} of every hour`;
    const dowStr = fmtDow(dow);
    const domStr = fmtDom(dom);
    const monStr = fmtMon(mon);

    if (
      hour !== '*' &&
      min !== '*' &&
      dom === '*' &&
      mon === '*' &&
      dow === '*'
    )
      return `Daily at ${time}`;
    if (
      hour !== '*' &&
      min !== '*' &&
      dom === '*' &&
      mon === '*' &&
      dow === '1-5'
    )
      return `Weekdays at ${time}`;
    if (hour !== '*' && min !== '*' && dom === '*' && mon === '*' && dowStr)
      return `At ${time} on ${dowStr}`;
    if (hour !== '*' && min !== '*' && domStr && mon === '*' && dow === '*')
      return `At ${time} ${domStr}`;

    const pieces = [time, domStr, monStr, dowStr ? `on ${dowStr}` : ''].filter(
      Boolean,
    );
    return pieces.join(' ') || null;
  } catch {
    return null;
  }
}
