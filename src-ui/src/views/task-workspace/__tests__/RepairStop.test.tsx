// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { RepairStop } from '../RepairStop';

afterEach(cleanup);
const at = '2026-12-28T10:00:00.000Z';

test('says that nothing ran, what helps, and keeps the report behind Details', () => {
  render(
    <RepairStop
      stop={{ ran: false, reason: 'docker', detail: 'daemon not running', at }}
    />,
  );
  expect(
    screen.getByRole('region', { name: "Repair didn't start" }).textContent,
  ).toContain(
    "Station couldn't use Docker. No model ran and nothing was spent.",
  );
  expect(
    screen.getByText('Start Docker. The next failure starts a new repair.'),
  ).toBeTruthy();
  const details = screen.getByText('Details').closest('details');
  expect(details?.open).toBe(false);
  expect(details?.textContent).toContain('daemon not running');
});

test('says that the result is unknown, without an empty Details', () => {
  render(<RepairStop stop={{ ran: true, reason: 'other', at }} />);
  expect(screen.getByRole('region', { name: 'Repair stopped' })).toBeTruthy();
  expect(screen.getByText(/Its result is unknown/)).toBeTruthy();
  expect(screen.queryByText('Details')).toBeNull();
});
