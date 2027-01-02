/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../../../app-shell/after-home-paint';

const file = vi.hoisted(() => ({ missing: true }));
// The real boundary, with a network in front of the part's own loader.
vi.mock('../../LazyBoundary', async (original) => {
  const real = await original<typeof import('../../LazyBoundary')>();
  const latePart: typeof real.latePart = (load, options) =>
    real.latePart(async () => {
      if (file.missing)
        throw Object.assign(new TypeError('Failed to fetch'), { lost: true });
      return load();
    }, options);
  return { ...real, latePart };
});
vi.mock('../LiveConversationWorkState', () => ({
  default: () => <p>Settled chats are here</p>,
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'a',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ namespace: 'n' }),
}));

import { failedLazyBoundaries, RECOVERY_WAITS_MS } from '../../LazyBoundary';
import { ConversationWorkStateProvider } from '../useConversationWorkState';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('the app around it stays while the file for settled chats is lost, and it comes back by itself', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  markHomeStartPainted();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(
    <ConversationWorkStateProvider>
      <p>All chats</p>
    </ConversationWorkStateProvider>,
  );
  // Only once it has really failed can its coming back prove anything.
  await vi.waitFor(() => expect(failedLazyBoundaries.size).toBe(1), 20_000);
  expect(screen.queryByText('Settled chats are here')).toBeNull();
  expect(screen.getByText('All chats')).toBeTruthy();
  file.missing = false;
  await act(() => vi.advanceTimersByTimeAsync(RECOVERY_WAITS_MS[0] + 100));
  expect(await screen.findByText('Settled chats are here')).toBeTruthy();
  expect(screen.getByText('All chats')).toBeTruthy();
  expect(failedLazyBoundaries.size).toBe(0);
});
