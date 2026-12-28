// @vitest-environment jsdom
import type { DataFolderDisclosure } from '@kontourai/station-contracts/system-status';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { DataFolderBannerSource } from '../components/notifications/DataFolderBannerSource';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { bannerStore } from '../contexts/banner-store';

const state = vi.hoisted(() => ({
  folder: undefined as DataFolderDisclosure | undefined,
  isError: false,
  apiBase: 'https://source.example.test',
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ apiBase: state.apiBase }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useSystemStatusForApiBaseQuery: () => ({
    isFetchedAfterMount: true,
    isError: state.isError,
    data: state.isError ? undefined : { dataFolder: state.folder },
  }),
}));
afterEach(() => {
  cleanup();
  act(() => bannerStore.reset());
  state.folder = undefined;
  state.isError = false;
  state.apiBase = 'https://source.example.test';
});
const shown = () => bannerStore.getSnapshot()[0];
// The sentences come later the first time; from then on, at once.
beforeAll(async () => {
  state.folder = { reason: 'unsure', path: 'C:\\Station' };
  render(<DataFolderBannerSource />);
  expect(shown()).toBeUndefined();
  await waitFor(() => expect(shown()).toBeDefined());
  cleanup();
  state.folder = undefined;
});

test('says what helps when the folder belongs to somebody else, and is gone once it is private', () => {
  state.folder = { reason: 'owner', path: 'C:\\Station' };
  const view = render(<DataFolderBannerSource />);
  expect(shown()?.message).toBe(
    'Other accounts on Station’s computer can open its data folder.',
  );
  expect(shown()?.detail).toContain('it belongs to another account');
  expect(shown()?.more).toBe('C:\\Station');
  state.folder = undefined;
  view.rerender(<DataFolderBannerSource />);
  expect(shown()).toBeUndefined();
});

test('claims no reason that Station does not know', () => {
  state.folder = { reason: 'refused', path: 'C:\\Station\\config' };
  render(<DataFolderBannerSource />);
  expect(shown()?.detail).toContain('at its next start');
  expect(shown()?.detail).not.toContain('another account');
});

const inside = { others: { name: 'PC\\Sam', files: 3 } };

test('counts what belongs to somebody else inside', () => {
  state.folder = { reason: 'others', path: 'C:\\Station\\data\\x', ...inside };
  const view = render(<DataFolderBannerSource />);
  expect(shown()?.message).toBe(
    '3 files or folders in Station’s data folder belong to PC\\Sam.',
  );
  // They can change those, not sign in with them.
  expect(shown()?.detail).not.toContain('sign in');
  expect(shown()?.more).toBe('C:\\Station\\data\\x');
  // Several accounts, and no number that may be wrong by now.
  state.folder = { reason: 'others', path: 'C:\\Station', others: {} };
  view.rerender(<DataFolderBannerSource />);
  expect(shown()?.message).toBe(
    'Some files or folders in Station’s data folder belong to other accounts.',
  );
});

test.each([
  ['keys', 'Your saved keys are in a folder that belongs to PC\\Sam.'],
  ['someone', 'Station’s data folder belongs to PC\\Sam.'],
  ['network', 'Station’s data folder is on a network drive.'],
  ['drive', 'Station’s data folder is on a drive that can’t keep others out.'],
  ['owner', 'Other accounts on Station’s computer can open its data folder.'],
  ['refused', 'Other accounts on Station’s computer can open its data folder.'],
  ['unsure', 'Station couldn’t verify who can open its data folder.'],
] as const)(
  'says %s, and somebody else’s files beside it',
  (reason, message) => {
    state.folder = { reason, path: 'C:\\Station', name: 'PC\\Sam', ...inside };
    render(<DataFolderBannerSource />);
    expect(shown()?.message).toBe(message);
    expect(shown()?.detail).toMatch(
      / 3 files or folders in Station’s data folder belong to PC\\Sam\.$/,
    );
    expect(/sign in to this Station as you/.test(shown()?.detail ?? '')).toBe(
      reason === 'keys' || reason === 'someone',
    );
  },
);

test('says so when it only could not see who can open the folder', () => {
  state.folder = { reason: 'unsure', path: 'C:\\Station' };
  render(<DataFolderBannerSource />);
  expect(shown()?.message).toBe(
    'Station couldn’t verify who can open its data folder.',
  );
});

test('a question without an answer takes nothing back; another Station does', () => {
  state.folder = { reason: 'refused', path: 'C:\\Station' };
  const view = render(<DataFolderBannerSource />);
  state.isError = true;
  view.rerender(<DataFolderBannerSource />);
  expect(shown()?.more).toBe('C:\\Station');
  state.apiBase = 'https://other.example.test';
  view.rerender(<DataFolderBannerSource />);
  expect(shown()).toBeUndefined();
});

test('comes back after it was hidden when closing the folder changed a right', () => {
  localStorage.clear();
  const source = () => (
    <HiddenWarningsPreviewContext.Provider value>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'data-folder-test',
          observation: null,
        }}
      >
        <DataFolderBannerSource />
      </AuthorityPersistenceContext.Provider>
    </HiddenWarningsPreviewContext.Provider>
  );
  state.folder = { reason: 'others', path: 'C:\\Station', ...inside };
  const view = render(source());
  const hide = shown()?.actions?.[0];
  expect(hide?.label).toBe('Hide until it changes');
  act(() => hide?.onClick?.());
  expect(shown()).toBeUndefined();
  state.folder = {
    reason: 'others',
    path: 'C:\\Station',
    others: { ...inside.others, changed: 'C:\\Station\\data\\x' },
  };
  view.rerender(source());
  expect(shown()?.message).toContain('changed who may open one of them');
  localStorage.clear();
});
