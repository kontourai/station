/** @vitest-environment jsdom */

import { nextOccurrences } from '@kontourai/ephemeris';
import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * #1536 D1 — L1 fixed WHEN a job fires and left the preview describing the old
 * behaviour, which is worse than either alone: the form told the reader a
 * different time from the one it was about to save.
 *
 * Two independent errors, both measured on America/Denver before the fix:
 *
 *  - the occurrences came back from a request carrying no zone, so the server
 *    projected `0 8 * * 1-5` as 08:00 UTC;
 *  - `cronToHuman` applied `setUTCHours` to the cron's hour and then labelled
 *    the result with the READER's zone abbreviation, so the same expression
 *    rendered "2:00 AM MDT" for a job that fires at 8:00 AM MDT.
 *
 * `cronToHuman` had no unit coverage at all, which is how both survived.
 */

const previewCalls = vi.hoisted(
  () => [] as Array<{ cron: string | null; timezone?: string }>,
);
const previewState = vi.hoisted(() => ({
  data: [] as string[],
  isLoading: false,
}));

vi.mock('../hooks/useScheduler', () => ({
  usePreviewSchedule: (cron: string | null, timezone?: string) => {
    previewCalls.push({ cron, timezone });
    return { data: previewState.data, isLoading: previewState.isLoading };
  },
}));

import { browserTimeZone } from '../components/scheduler/scheduleValue';
import { cronToHuman, scheduleSentence } from '../lib/scheduleSentence';
import {
  ScheduleReadBack,
  scheduleMoment,
} from '../views/schedule/ScheduleReadBack';
import { getScheduleStarterTemplates } from '../views/schedule/utils';

const BRISBANE = 'Australia/Brisbane'; // UTC+10, no DST
const DENVER = 'America/Denver'; // UTC−6/−7, the machine the audit measured on

describe('cronToHuman names the zone its hour is written in', () => {
  test.each([BRISBANE, DENVER])(
    "reads the expression's own hour in %s",
    (timezone) => {
      const human = cronToHuman('0 8 * * 1-5', { timezone });
      // The hour in the expression IS the hour a reader is promised. Before the
      // fix this said "2:00 AM MDT" for Denver — shifted AND mislabelled.
      expect(human).toContain('8:00 AM');
      expect(human).toContain(timezone);
      // The composed line's own weekday phrasing ("Weekdays"), unchanged.
      expect(human).toContain('Weekdays');
    },
  );

  test("says UTC — not the reader's zone — for an expression with no zone", () => {
    // An unzoned schedule really is evaluated as UTC by the scheduler, so this
    // is the one case where naming UTC is a fact rather than a default.
    const human = cronToHuman('0 8 * * 1-5');
    expect(human).toContain('8:00 AM');
    expect(human).toContain('UTC');
  });

  test("never labels an hour with the reader's own zone abbreviation", () => {
    // The exact shape of the old defect: the READER's short abbreviation
    // ("MDT") appended to the hour. Pin the reader to Denver so the
    // abbreviation is known rather than whatever this runner happens to be.
    const previousTz = process.env.TZ;
    process.env.TZ = DENVER;
    try {
      const readerAbbreviation = new Intl.DateTimeFormat(undefined, {
        timeZoneName: 'short',
      })
        .formatToParts(new Date(Date.UTC(2026, 6, 1)))
        .find((part) => part.type === 'timeZoneName')?.value;
      // Proves the reader zone took effect, so the negative below is not
      // vacuous (July in Denver is MDT, or its GMT-6 spelling).
      expect(readerAbbreviation).toMatch(/^(MDT|GMT-6)$/);

      const human = cronToHuman('0 8 * * 1-5', { timezone: BRISBANE });
      expect(human).toContain(`8:00 AM · ${BRISBANE}`);
      // A regression would format whatever date it runs on, so reject Denver
      // under both halves of its DST year, in either spelling.
      for (const spelling of ['MDT', 'MST', 'GMT-6', 'GMT-7']) {
        expect(human).not.toContain(spelling);
      }
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});

describe("ScheduleReadBack asks the server in the schedule's zone", () => {
  beforeEach(() => {
    previewCalls.length = 0;
    previewState.data = [];
    previewState.isLoading = false;
  });

  test('a Project hold replaces a pending forecast without hiding the rule', () => {
    const schedule = { kind: 'cron', expr: '0 8 * * 1-5' } as const;
    previewState.isLoading = true;
    const { rerender } = render(<ScheduleReadBack schedule={schedule} />);
    expect(
      screen.getByRole('status', { name: 'Loading next runs' }),
    ).toBeTruthy();
    rerender(
      <ScheduleReadBack schedule={schedule} holdReason="Project unavailable" />,
    );
    expect(previewCalls.at(-1)?.cron).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText(/^Weekdays at 8:00 AM/)).toBeTruthy();
    expect(screen.getByText('Project unavailable')).toBeTruthy();
  });

  test('reads the rule with the next three dates, once for Once, and about for an interval', () => {
    previewState.data = [
      '2030-01-07T08:00:00Z',
      '2030-01-08T08:00:00Z',
      '2030-01-09T08:00:00Z',
      '2030-01-10T08:00:00Z',
    ];
    const { rerender } = render(
      <ScheduleReadBack
        schedule={{ kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' }}
      />,
    );
    expect(
      screen.getByText(
        scheduleSentence(
          { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
          browserTimeZone(),
        ),
      ).className,
    ).toBe('schedule-read-back__rule');
    expect(screen.getByText(/^Next:/).className).toBe(
      'schedule-read-back__next',
    );
    expect(screen.getByText(/^Next:/).textContent?.split(' · ')).toHaveLength(
      3,
    );
    rerender(
      <ScheduleReadBack
        schedule={{ kind: 'at', timeMs: Date.parse('2030-01-07T08:00:00Z') }}
      />,
    );
    expect(screen.getByText('Runs once')).toBeTruthy();
    expect(screen.queryByText(/^Next:/)).toBeNull();
    rerender(
      <ScheduleReadBack schedule={{ kind: 'every', everyMs: 900_000 }} />,
    );
    expect(
      screen.getByText(/^First run about .*then every 15 minutes$/),
    ).toBeTruthy();
  });

  test('weekly chips and the Weekdays preset read the same when they select the same days', () => {
    const timezone = browserTimeZone() ?? 'UTC';
    const { rerender } = render(
      <ScheduleReadBack
        schedule={{ kind: 'cron', expr: '0 8 * * 1-5', timezone }}
      />,
    );
    const cadence = screen.getByText(/^Weekdays at 8:00 AM/).textContent;
    rerender(
      <ScheduleReadBack
        schedule={{ kind: 'cron', expr: '0 8 * * 1,2,3,4,5', timezone }}
      />,
    );
    expect(screen.getByText(cadence ?? '').className).toBe(
      'schedule-read-back__rule',
    );
  });

  test.each([
    ['*/15 * * * *', 'Every 15 minutes'],
    ['30 */2 * * *', 'Every 2 hours at :30'],
    ['*/15 9-17 * * 1-5', 'Every 15 min, 9 AM–5:45 PM, Monday through Friday'],
    ['0 8 * * 7', 'Sundays at 8:00 AM'],
    ['0 8 * * 1-7', 'At 8:00 AM on Monday through Sunday'],
    ['0 8 * * 1-5/2', 'Custom schedule'],
    ['0 8 * 1-5 *', 'Custom schedule'],
    ['0 8 1 * 3', 'Custom schedule'],
    ['15-30/5 * * * *', 'Custom schedule'],
    ['0 */5 * * *', 'Custom schedule'],
    ['* 8 * * *', 'Custom schedule'],
    [
      '30 1,3,5,7,9,11,13,15,17,19,21,23 * * *',
      'Every 2 hours, including 1:30 AM',
    ],
    ['0 9 15 * *', 'At 9:00 AM on day 15 of the month'],
    ['0 8,11 * * *', 'Custom schedule'],
  ])('names the zone once before the forecast for %s', (expr, words) => {
    vi.stubEnv('TZ', DENVER);
    try {
      const schedule = {
        kind: 'cron',
        expr,
        timezone: 'Pacific/Chatham',
      } as const;
      expect(nextOccurrences(schedule, 1, Date.UTC(2026, 0, 1))).toHaveLength(
        1,
      );
      render(<ScheduleReadBack schedule={schedule} previewEnabled={false} />);
      expect(screen.getByText(`${words}, Chatham time`)).toBeTruthy();
      expect(screen.queryByText(/^Next:/)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('keeps the reader’s own zone implicit in a fallback description', () => {
    vi.stubEnv('TZ', DENVER);
    try {
      render(
        <ScheduleReadBack
          schedule={{ kind: 'cron', expr: '0 9 15 * *', timezone: DENVER }}
          previewEnabled={false}
        />,
      );
      expect(
        screen.getByText('At 9:00 AM on day 15 of the month'),
      ).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('sends the zone with the expression', () => {
    render(
      <ScheduleReadBack
        schedule={{ kind: 'cron', expr: '0 8 * * 1-5', timezone: BRISBANE }}
      />,
    );

    expect(previewCalls).toEqual([{ cron: '0 8 * * 1-5', timezone: BRISBANE }]);
  });

  test('sends no zone for an unzoned schedule and names UTC when the reader is in a different zone', () => {
    render(
      <ScheduleReadBack schedule={{ kind: 'cron', expr: '0 8 * * 1-5' }} />,
    );

    expect(previewCalls).toEqual([
      { cron: '0 8 * * 1-5', timezone: undefined },
    ]);
    const label =
      browserTimeZone() === 'UTC'
        ? 'Weekdays at 8:00 AM'
        : 'Weekdays at 8:00 AM, UTC';
    expect(screen.getByText(label)).toBeTruthy();
  });

  test('forecasts the next occurrence while paused and hides stale dates during a changed cadence', () => {
    previewState.data = ['2030-01-07T08:00:00Z'];
    const schedule = {
      kind: 'cron',
      expr: '0 8 * * 1-5',
      timezone: 'UTC',
    } as const;
    const { rerender } = render(
      <ScheduleReadBack schedule={schedule} paused />,
    );
    expect(
      screen.getByText(
        `No runs while paused. Resumes with the next ${scheduleMoment(
          Date.parse('2030-01-07T08:00:00Z'),
        )}${browserTimeZone() === 'UTC' ? '' : ' your time'}.`,
      ),
    ).toBeTruthy();
    rerender(
      <ScheduleReadBack
        schedule={{ ...schedule, expr: '0 9 * * *' }}
        previewEnabled={false}
      />,
    );
    expect(screen.getByText(/^Every day at 9:00 AM/)).toBeTruthy();
    expect(screen.queryByText(/^Next:/)).toBeNull();
    expect(previewCalls.at(-1)?.cron).toBeNull();
  });

  test("the editor renders each occurrence in the schedule's zone, the one the rule names", () => {
    // One zone for the whole editor: the occurrences read in the schedule's
    // zone like the rule above them, so the hour a person typed (8) is the hour
    // the preview shows, wherever the reader is.
    const previousTz = process.env.TZ;
    process.env.TZ = DENVER;
    try {
      previewState.data = ['2026-09-06T22:00:00.000Z'];
      render(
        <ScheduleReadBack
          schedule={{ kind: 'cron', expr: '0 8 * * 1-5', timezone: BRISBANE }}
          showScheduleZone
        />,
      );

      const times = screen
        .getAllByText(/2026|Mon|Sun|AM|PM|:/)
        .map((node) => node.textContent ?? '')
        .join(' | ');
      // 22:00Z is 8:00 AM on Monday in Brisbane, and 4:00 PM Sunday in Denver.
      expect(times).toContain('Mon');
      expect(times).toContain('8:00');
      expect(times).not.toContain('Sun');
      expect(
        screen.getByText('Weekdays at 8:00 AM · Australia/Brisbane'),
      ).toBeTruthy();
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});

/**
 * #1536 D6 — the verification the L1 commit claimed but did not run: the
 * starter's schedule, through the SAME projector the scheduler uses, landing on
 * the hour the empty page reads back for it, on the weekdays it names.
 */
describe('a starter schedule fires when its read-back says', () => {
  test('the daily repo digest lands on 8:00 on weekdays in Australia/Brisbane', () => {
    const morning = getScheduleStarterTemplates()[0];
    // What the empty page shows beside it, read back from the schedule.
    expect(
      scheduleSentence(
        morning.schedule,
        morning.schedule.kind === 'cron' ? morning.schedule.timezone : 'UTC',
      ),
    ).toBe('Weekdays at 8:00 AM');
    expect(morning.schedule.kind).toBe('cron');
    if (morning.schedule.kind !== 'cron') return;

    // The reader's own zone is whatever this machine is; pin the zone under
    // test explicitly so the assertion means the same thing everywhere.
    const schedule: SchedulerSchedule = {
      ...morning.schedule,
      timezone: BRISBANE,
    };
    const occurrences = nextOccurrences(
      schedule as never,
      6,
      Date.UTC(2026, 8, 1),
    );
    expect(occurrences).toHaveLength(6);

    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: BRISBANE,
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: false,
    });
    for (const ms of occurrences) {
      const rendered = parts.format(new Date(ms));
      // Every occurrence at 08:00 local…
      expect(rendered, `occurrence rendered ${rendered}`).toContain('08:00');
      // …and never on a weekend. Shifting only the HOUR into UTC put these on
      // Tue–Sat at this offset, which is the defect L1 fixed and this pins.
      expect(rendered).not.toContain('Sat');
      expect(rendered).not.toContain('Sun');
    }
  });
});
