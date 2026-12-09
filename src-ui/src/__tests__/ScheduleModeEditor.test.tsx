/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import {
  compileWeeklySchedule,
  parseFriendlySchedule,
  ScheduleModeEditor,
} from '../components/scheduler/ScheduleModeEditor';

describe('ScheduleModeEditor', () => {
  test('recognizes friendly schedules and preserves arbitrary cron', () => {
    expect(parseFriendlySchedule('*/15 * * * *')).toMatchObject({
      mode: 'interval',
      intervalValue: 15,
      intervalUnit: 'minutes',
    });
    expect(parseFriendlySchedule('30 15 * * 1-5')).toMatchObject({
      mode: 'weekly',
      weeklyDays: [1, 2, 3, 4, 5],
      localTime: '15:30',
    });
    expect(parseFriendlySchedule('5 3 1 * *').mode).toBe('cron');
  });

  test('preserves the wall-clock hour and weekday in the schedule zone', () => {
    expect(compileWeeklySchedule('20:00', [0])).toBe('0 20 * * 0');
    expect(parseFriendlySchedule('0 20 * * 0')).toMatchObject({
      mode: 'weekly',
      weeklyDays: [0],
      localTime: '20:00',
    });
  });

  test('offers accessible weekday controls that compile a weekly cron', () => {
    const onChange = vi.fn();
    render(
      <ScheduleModeEditor
        value="0 16 * * 1-5"
        mode="weekly"
        onChange={onChange}
        timezone="America/Denver"
      />,
    );

    expect(
      screen
        .getByRole('button', { name: 'Monday' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Saturday' }));
    expect(onChange).toHaveBeenLastCalledWith('0 16 * * 1,2,3,4,5,6');
    // The zone is in the time field's name, not repeated as visible text.
    expect(screen.getByLabelText('Time in America/Denver')).toBeTruthy();
    expect(screen.queryByText('America/Denver')).toBeNull();
  });

  test('shows the cron fields in cron mode', () => {
    render(
      <ScheduleModeEditor
        value="5 3 1 * *"
        mode="cron"
        onChange={vi.fn()}
        timezone="UTC"
      />,
    );
    expect(screen.getByLabelText('minute')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Run on days' })).toBeNull();
  });
});
