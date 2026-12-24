/** @vitest-environment jsdom */

import { fireEvent, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { BrowserAccessRecovery } from '../components/LocalUiSessionGate';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

test('a browser whose access ended says so, names the Station by its address, and offers the way back', async () => {
  // A browser starts with its own address saved under the seeded name.
  renderWithIsolatedConnections(<BrowserAccessRecovery />, {
    connection: { name: 'Default', url: window.location.origin },
  });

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

test('says the browser was removed when the Station said so', () => {
  renderWithIsolatedConnections(
    <AuthorityPersistenceContext.Provider
      value={{
        status: 'unavailable',
        namespace: null,
        observation: null,
        refused: true,
        removed: true,
      }}
    >
      <BrowserAccessRecovery />
    </AuthorityPersistenceContext.Provider>,
  );
  expect(
    screen.getByRole('heading', { name: 'This browser was removed' }),
  ).toBeTruthy();
  const notice = screen.getByRole('status').textContent ?? '';
  expect(notice).toContain('To use it again, add it on your computer');
  // Confirmed, so the other cause is no longer offered as a guess.
  expect(notice).not.toContain('its sign-in ended');
});
