/** @vitest-environment jsdom */
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runInstant } from '../utils/relativeTime';
import { AutomationWhen } from '../views/schedule/AutomationFacts';

/**
 * One time format: the When card's times are the Runs table's times. The Runs
 * table draws a run with `runInstant(at, { date: true })`; the card's next runs
 * and its "Resumes with the next …" line go through the same function, so the
 * two cannot drift (a two-digit hour here, "2:42 AM" there).
 */
const preview = vi.hoisted(() => ({ data: [] as string[] }));
vi.mock('../hooks/useScheduler', () => ({
  usePreviewSchedule: () => ({ data: preview.data }),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));

const job = {
  name: 'digest',
  provider: 'built-in',
  prompt: 'x',
  enabled: true,
  schedule: { kind: 'cron', expr: '42 2 * * *', timezone: 'UTC' },
} as SchedulerJob;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** An instant at 02:42 UTC tomorrow, where a two-digit hour would differ. */
function nextRuns() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
  const times = ['2026-12-07T02:42:00Z', '2026-12-08T02:42:00Z'];
  preview.data = times;
  return times.map((time) => Date.parse(time));
}

describe('the When card’s times', () => {
  test('each next run reads as the time part of the Runs table’s time', () => {
    const instants = nextRuns();
    render(<AutomationWhen job={job} paused={false} finished={false} />);
    const items = within(
      screen.getByRole('list', { name: 'Next runs' }),
    ).getAllByRole('listitem');
    expect(items).toHaveLength(instants.length);
    for (const [index, instant] of instants.entries()) {
      const runsTable = runInstant(instant, { date: true });
      const cardTime = items[index]?.querySelector(
        '.automation-page__muted',
      )?.textContent;
      expect(cardTime).toBe(runInstant(instant));
      expect(
        runsTable.endsWith(cardTime ?? 'missing'),
        `"${runsTable}" ends with the card's "${cardTime}"`,
      ).toBe(true);
    }
  });

  test('the paused automation’s resume time is the same function’s answer', () => {
    const [first] = nextRuns();
    render(
      <AutomationWhen
        job={{ ...job, enabled: false }}
        paused
        finished={false}
      />,
    );
    expect(screen.getByText(/Resumes with the next/).textContent).toContain(
      `Resumes with the next ${runInstant(first as number)}.`,
    );
  });
});
