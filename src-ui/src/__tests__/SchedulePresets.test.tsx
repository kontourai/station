/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { SchedulePresets } from '../components/scheduler/SchedulePresets';

const timezone = 'America/New_York';
const initial = { kind: 'cron' as const, expr: '0 8 * * 1-5', timezone };

function choose(name: string) {
  fireEvent.click(screen.getByRole('button', { name, exact: true }));
}

test('each preset writes the schedule kind it names, with the time zone', () => {
  const onChange = vi.fn();
  render(<SchedulePresets initial={initial} onChange={onChange} />);
  for (const [preset, expr] of [
    ['Every day', '0 8 * * *'],
    ['Weekdays', '0 8 * * 1-5'],
    ['Weekly', '0 8 * * 1,2,3,4,5'],
  ]) {
    choose(preset);
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'cron', expr, timezone });
  }
  choose('Sunday');
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'cron',
    expr: '0 8 * * 0,1,2,3,4,5',
    timezone,
  });
  choose('Every few hours');
  fireEvent.change(screen.getByLabelText('Hours between runs'), {
    target: { value: '6' },
  });
  fireEvent.change(screen.getByLabelText(`Time in ${timezone}`), {
    target: { value: '21:15' },
  });
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'cron',
    expr: '15 3,9,15,21 * * *',
    timezone,
  });
  choose('Once');
  fireEvent.change(screen.getByLabelText('Run once at'), {
    target: { value: '2030-01-02T09:00' },
  });
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'at',
    timeMs: new Date('2030-01-02T09:00').getTime(),
    deleteAfterRun: false,
  });
  choose('Custom');
  fireEvent.change(screen.getByLabelText('minute'), {
    target: { value: '*/15' },
  });
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'cron',
    expr: '*/15 8 * * 1-5',
    timezone,
  });
  choose('Exact interval');
  fireEvent.change(screen.getByLabelText('Interval value'), {
    target: { value: '15' },
  });
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'every',
    everyMs: 900_000,
  });
});

test.each([
  ['0 8 * * 1-5', 'Weekdays'],
  ['0 20 * * 0', 'Weekly'],
  ['15 3,9,15,21 * * *', 'Every few hours'],
  ['5 3 1 * *', 'Custom'],
  ['15 21/6 * * *', 'Custom'],
])(
  'an existing schedule %s opens on %s without changing its value',
  (expr, preset) => {
    const onChange = vi.fn();
    render(
      <SchedulePresets initial={{ ...initial, expr }} onChange={onChange} />,
    );
    expect(
      screen
        .getByRole('button', { name: preset, exact: true })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(onChange).not.toHaveBeenCalled();
  },
);
