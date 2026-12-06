/** @vitest-environment jsdom */
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { noteJustCreated } from '../components/scheduler/justCreated';
import { ScheduleAutomationList } from '../views/schedule/ScheduleAutomationList';

/**
 * After a create the list says which row is new: a success "Created" chip for
 * three seconds, with the row scrolled into view. The dialog that made it has
 * closed, so the list learns of it through `noteJustCreated`.
 */
const job = (name: string): SchedulerJob => ({
  name,
  provider: 'built-in',
  prompt: 'x',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
});

function renderList(jobs: SchedulerJob[]) {
  return render(
    <ScheduleAutomationList
      jobs={jobs}
      agents={[]}
      projectName={() => undefined}
      onOpen={() => {}}
      isRunning={() => false}
      getMissedCount={() => 0}
      actions={{} as never}
    />,
  );
}

describe('the Created chip', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    cleanup();
    act(() => {
      vi.runAllTimers();
    });
    vi.useRealTimers();
  });

  test('shows on the new row only, scrolls it into view, and clears after three seconds', () => {
    renderList([job('digest'), job('weekly')]);
    expect(screen.queryByText('Created')).toBeNull();

    act(() => noteJustCreated('weekly'));
    const chips = screen.getAllByText('Created');
    expect(chips).toHaveLength(1);
    expect(
      screen.getByTestId('job-row-weekly').contains(chips[0]),
      'the chip is on the row that was made',
    ).toBe(true);
    expect(scrollIntoView).toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(2_900);
    });
    expect(screen.queryByText('Created')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByText('Created')).toBeNull();
  });

  test('a name the list does not hold shows no chip and scrolls nothing', () => {
    renderList([job('digest')]);
    act(() => noteJustCreated('someone-else'));
    expect(screen.queryByText('Created')).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
