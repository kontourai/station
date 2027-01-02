/** @vitest-environment jsdom */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ activeConnection: { id: 'this-station' } }),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ apiBase: 'https://station.test' }),
}));
vi.mock('../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ namespace: 'viewer' }),
}));
// The file with the check never arrives.
vi.mock('../AccessDoubtCheck', () => new Promise(() => {}));

import { accessDoubt, settleAccessDoubt } from '../../lib/accessDoubt';
import {
  announceAccountChange,
  onAccountChange,
} from '../../lib/accountChange';
import { AccessDoubtGate } from '../AccessDoubtGate';

const covered = () =>
  document.documentElement.hasAttribute('data-access-doubt');

beforeEach(() => {
  // The news itself arrives over a real channel.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  settleAccessDoubt('this-station');
});

/** Opens the page and lets the news reach it. */
async function hear() {
  const page = render(<AccessDoubtGate>{null}</AccessDoubtGate>);
  await new Promise<void>((resolve) => {
    const stop = onAccountChange(() => {
      stop();
      resolve();
    });
    announceAccountChange();
  });
  await new Promise((resolve) => setImmediate(resolve));
  return page;
}

test('covers the page after three seconds when the check never loads', async () => {
  await hear();
  await act(() => vi.advanceTimersByTimeAsync(2_900));
  expect(covered()).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(covered()).toBe(true);
});

test('a page closed meanwhile leaves no doubt behind for the next one', async () => {
  const page = await hear();
  page.unmount();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(accessDoubt('this-station')).toBeUndefined();
});
