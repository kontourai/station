// @vitest-environment jsdom
import type { DataFolderDisclosure } from '@kontourai/station-contracts/system-status';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DataFolderBannerSource } from '../components/notifications/DataFolderBannerSource';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { bannerStore } from '../contexts/banner-store';

const state = vi.hoisted(() => ({
  folder: undefined as DataFolderDisclosure | undefined,
  loads: 0,
  broken: true,
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ apiBase: 'https://source.example.test' }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useSystemStatusForApiBaseQuery: () => ({
    isFetchedAfterMount: true,
    isError: false,
    data: { dataFolder: state.folder },
  }),
}));
vi.mock(
  '../components/notifications/DataFolderNotice',
  async (importOriginal) => {
    state.loads += 1;
    if (state.broken) throw new Error('chunk is gone');
    return importOriginal();
  },
);

const source = () => (
  <HiddenWarningsPreviewContext.Provider value>
    <AuthorityPersistenceContext.Provider
      value={{ status: 'verified', namespace: 'late-test', observation: null }}
    >
      <DataFolderBannerSource />
    </AuthorityPersistenceContext.Provider>
  </HiddenWarningsPreviewContext.Provider>
);
const shown = () => bannerStore.getSnapshot()[0];
const open: DataFolderDisclosure = { reason: 'refused', path: 'C:\\Station' };
const KEY = 'station.hidden-warning.v1:late-test:';
const stored = () =>
  Object.keys(localStorage).filter((key) => key.startsWith(KEY));

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  act(() => bannerStore.reset());
  localStorage.clear();
  vi.restoreAllMocks();
});

test('loads nothing while all is well, and still forgets that a warning was hidden', async () => {
  state.folder = undefined;
  localStorage.setItem(
    `${KEY}chrome:data-folder`,
    JSON.stringify({
      label: 'Data folder',
      fingerprint: 'refused:C:\\Station:::',
    }),
  );
  render(source());
  await waitFor(() => expect(stored()).toEqual([]));
  expect(state.loads).toBe(0);
  expect(shown()).toBeUndefined();
});

test('warns in plain words when the notice cannot be loaded, and says the rest once it can', async () => {
  state.folder = open;
  const view = render(source());
  await waitFor(() =>
    expect(shown()?.message).toBe(
      'Station’s data folder may be open to others.',
    ),
  );
  expect(shown()?.detail).toBe(
    'Try again to see who can open it and what helps.',
  );
  expect(shown()?.tone).toBe('warning');
  expect(shown()?.dismissible).toBe(false);
  expect(shown()?.more).toBe('C:\\Station');
  state.broken = false;
  const again = shown()?.actions?.[0];
  expect(again?.label).toBe('Try again');
  act(() => again?.onClick?.());
  await waitFor(() =>
    expect(shown()?.message).toBe(
      'Other accounts on Station’s computer can open its data folder.',
    ),
  );
  // Gone with the problem, whichever of the two was shown.
  state.folder = undefined;
  view.rerender(source());
  expect(shown()).toBeUndefined();
});
