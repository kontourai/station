/** @vitest-environment jsdom */
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AutomationWhen } from '../views/schedule/AutomationFacts';

const instants = vi.hoisted(() => [
  '2026-12-07T07:42:00Z',
  '2026-12-08T07:42:00Z',
]);
vi.mock('../hooks/useScheduler', () => ({
  usePreviewSchedule: () => ({ data: instants }),
}));

const job: SchedulerJob = {
  name: 'digest',
  provider: 'built-in',
  prompt: 'x',
  enabled: true,
  schedule: { kind: 'cron', expr: '42 2 * * *', timezone: 'America/New_York' },
};

const scheduledMoment = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'America/New_York',
  timeZoneName: 'short',
});

afterEach(cleanup);

describe('the When card’s times', () => {
  test('lists the forecast in the schedule’s time zone', () => {
    render(<AutomationWhen job={job} paused={false} finished={false} />);
    const expected = instants.map((time) =>
      scheduledMoment.format(new Date(time)),
    );
    expect(screen.getByText(/^Next:/).textContent).toBe(
      `Next: ${expected.join(' · ')}`,
    );
  });

  test('shows the first scheduled time after resuming a paused Automation', () => {
    render(
      <AutomationWhen
        job={{ ...job, enabled: false }}
        paused
        finished={false}
      />,
    );
    const first = scheduledMoment.format(new Date(instants[0]!));
    expect(screen.getByText(/Resumes with the next/).textContent).toBe(
      `No runs while paused. Resumes with the next ${first}.`,
    );
  });
});
