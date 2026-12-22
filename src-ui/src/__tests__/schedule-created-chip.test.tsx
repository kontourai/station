/** @vitest-environment jsdom */
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  noteJustCreated,
  useJustCreatedPage,
} from '../components/scheduler/justCreated';
import { ScheduleAutomationList } from '../views/schedule/ScheduleAutomationList';

/**
 * After a create the list says which row is new: a success "Created" chip in
 * the row's status track, announced as a status, kept until the person leaves
 * the page, with the row scrolled into view. The dialog that made it has
 * closed, so the list learns of it through `noteJustCreated`, which names the
 * provider and the name: two providers can each hold a job of one name.
 */
// The row's Run now is its own operation (`useRunNow`) and its navigation is the
// shell's; this file is about the Created chip, so both are at rest.
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../views/schedule/useAutomationWarnings', () => ({
  useAutomationWarnings: () => () => [],
}));
vi.mock('../views/schedule/useRunNow', () => ({
  useRunNow: () => ({
    state: { kind: 'idle' },
    ranFailed: null,
    pending: false,
    start: vi.fn(),
    check: vi.fn(),
    retry: vi.fn(),
  }),
}));

const job = (name: string, provider = 'built-in'): SchedulerJob => ({
  name,
  provider,
  prompt: 'x',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
});

function Page({ jobs }: { jobs: SchedulerJob[] }) {
  useJustCreatedPage();
  return (
    <ScheduleAutomationList
      jobs={jobs}
      agents={[]}
      projectName={() => undefined}
      onOpen={() => {}}
      isRunning={() => false}
      getMissedCount={() => 0}
      actions={{} as never}
    />
  );
}

/** The scroll waits for the page to settle: a few animation frames. */
const settleFrames = () =>
  act(() => {
    vi.advanceTimersByTime(200);
  });

describe('the Created chip', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test('sits in the new row’s status track as a status, and not in its details line', () => {
    render(<Page jobs={[job('digest'), job('weekly')]} />);
    expect(screen.queryByText('Created')).toBeNull();

    act(() => noteJustCreated({ provider: 'built-in', name: 'weekly' }));
    const chip = screen.getByRole('status');
    expect(chip.textContent).toBe('Created');
    const row = screen.getByTestId('job-row-weekly');
    expect(row.contains(chip)).toBe(true);
    const statusTrack = chip.closest('.automations-row__status');
    expect(statusTrack, 'the chip is in the status track').not.toBeNull();
    expect(within(statusTrack as HTMLElement).getByText('Active')).toBeTruthy();
    expect(
      row.querySelector('.automations-row__who')?.contains(chip),
      'the chip is not beside the row’s own tags',
    ).toBe(false);
    expect(screen.queryAllByRole('status')).toHaveLength(1);
    settleFrames();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(
      document.getElementById('automation-row-built-in-weekly'),
    );
  });

  test('has no timer: it is still there long after a create', () => {
    render(<Page jobs={[job('weekly')]} />);
    act(() => noteJustCreated({ provider: 'built-in', name: 'weekly' }));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.queryByText('Created')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(screen.queryByText('Created')).not.toBeNull();
  });

  test('a job of the same name from another provider is not the row that was made', () => {
    render(
      <Page
        jobs={[job('digest', 'built-in'), job('digest', 'cloud-scheduler')]}
      />,
    );
    act(() => noteJustCreated({ provider: 'cloud-scheduler', name: 'digest' }));
    const chips = screen.getAllByText('Created');
    expect(chips).toHaveLength(1);
    const rows = screen.getAllByTestId('job-row-digest');
    expect(rows).toHaveLength(2);
    const made = document.getElementById(
      'automation-row-cloud-scheduler-digest',
    );
    expect(made?.contains(chips[0] as Node)).toBe(true);
    expect(
      document
        .getElementById('automation-row-built-in-digest')
        ?.contains(chips[0] as Node),
    ).toBe(false);
    settleFrames();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(made);
  });

  test('leaving the page ends it: a return to the page does not show the row as new', () => {
    const first = render(<Page jobs={[job('weekly')]} />);
    act(() => noteJustCreated({ provider: 'built-in', name: 'weekly' }));
    expect(screen.queryByText('Created')).not.toBeNull();

    first.unmount();
    render(<Page jobs={[job('weekly')]} />);
    expect(screen.queryByText('Created')).toBeNull();
  });

  test('a create made while no Automations page is open is not kept for a later visit', () => {
    act(() => noteJustCreated({ provider: 'built-in', name: 'weekly' }));
    render(<Page jobs={[job('weekly')]} />);
    expect(screen.queryByText('Created')).toBeNull();
    settleFrames();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  test('a job the list does not hold shows no chip and scrolls nothing', () => {
    render(<Page jobs={[job('digest')]} />);
    act(() => noteJustCreated({ provider: 'built-in', name: 'someone-else' }));
    expect(screen.queryByText('Created')).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
