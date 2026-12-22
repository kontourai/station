// @vitest-environment jsdom
import type { MachineLoad as Reading } from '@kontourai/station-contracts/system-status';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { MachineLoad } from '../MachineLoad';

afterEach(cleanup);

const GIB = 1024 ** 3;
const reading: Reading = {
  sampledAt: 1,
  cpu: { level: 'fine', busyPercent: 97, cpuCount: 8 },
  memory: { level: 'fine', totalBytes: 48 * GIB, availableBytes: 12 * GIB },
  storage: {
    level: 'elevated',
    totalBytes: 500 * GIB,
    availableBytes: 18 * GIB,
  },
};

test('leads with the level, and a busy CPU alone is not a problem', () => {
  render(<MachineLoad load={{ ...reading, storage: undefined }} />);
  const section = within(screen.getByRole('region', { name: 'Machine load' }));
  expect(section.getByText('Running well')).toBeTruthy();
  expect(section.getByText('97% of 8 cores')).toBeTruthy();
  expect(section.getByText('12.0 GB free of 48.0 GB')).toBeTruthy();
  expect(section.queryByText('Disk')).toBeNull();
  expect(
    section.getByRole('meter', { name: 'Memory in use' }).getAttribute('value'),
  ).toBe('75');
});

test('the worst resource sets the level, and says why in words', () => {
  const { rerender } = render(<MachineLoad load={reading} />);
  expect(screen.getByText('Under strain')).toBeTruthy();
  expect(screen.getByText('Running low')).toBeTruthy();
  expect(
    screen
      .getByRole('meter', { name: 'Disk in use' })
      .getAttribute('aria-valuetext'),
  ).toBe('18.0 GB free of 500.0 GB. Running low');
  rerender(
    <MachineLoad
      load={{
        ...reading,
        cpu: { level: 'severe', busyPercent: 100, cpuCount: 1 },
      }}
    />,
  );
  expect(screen.getByText('Overloaded')).toBeTruthy();
  expect(screen.getByText('Work is stalling')).toBeTruthy();
  expect(screen.getByText('100% of 1 core')).toBeTruthy();
});

test('shows nothing when nothing was read', () => {
  const { container } = render(<MachineLoad load={{ sampledAt: 1 }} />);
  expect(container.firstChild).toBeNull();
});
