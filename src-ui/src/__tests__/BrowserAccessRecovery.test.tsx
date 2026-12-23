/** @vitest-environment jsdom */

import { fireEvent, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { BrowserAccessRecovery } from '../components/LocalUiSessionGate';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

test('a browser whose access ended says so, names the Station by its address, and offers the way back', async () => {
  renderWithIsolatedConnections(<BrowserAccessRecovery />);

  expect(
    screen.getByRole('heading', { name: 'This browser no longer has access' }),
  ).toBeTruthy();
  const notice = screen.getByRole('status').textContent ?? '';
  // Both causes, because the Station says only that the sign-in is refused.
  expect(notice).toContain(
    `It was removed from ${window.location.host}, or its sign-in ended.`,
  );
  expect(notice).toContain('ask whoever runs that Station');
  expect(notice).not.toContain('Default');

  fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));
  expect(
    await screen.findByRole('dialog', { name: 'Station details' }),
  ).toBeTruthy();
});
