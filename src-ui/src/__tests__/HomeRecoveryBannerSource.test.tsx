// @vitest-environment jsdom
import type { HomeRecoveryDisclosure } from '@kontourai/station-contracts/system-status';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { HomeRecoveryBannerSource } from '../components/notifications/HomeRecoveryBannerSource';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import {
  StationDetailsHost,
  WorkspaceStationState,
} from '../components/notifications/StationConditions';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { bannerStore } from '../contexts/banner-store';
import { HiddenWarnings } from '../views/settings/HiddenWarnings';

const state = vi.hoisted(() => ({
  apiBase: 'https://source.example.test',
  fetched: true,
  preview: false,
  recovery: undefined as HomeRecoveryDisclosure | undefined,
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ apiBase: state.apiBase }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useSystemStatusForApiBaseQuery: () => ({
    isFetchedAfterMount: state.fetched,
    isError: false,
    data: { homeRecovery: state.recovery },
  }),
}));
afterEach(() => {
  cleanup();
  act(() => bannerStore.reset());
  state.apiBase = 'https://source.example.test';
  state.fetched = true;
  state.preview = false;
  state.recovery = undefined;
  window.localStorage.clear();
});
const view = () => (
  <HiddenWarningsPreviewContext.Provider value={state.preview}>
    <AuthorityPersistenceContext.Provider
      value={{
        status: 'verified',
        namespace: 'home-recovery-warning-test',
        observation: null,
      }}
    >
      <HomeRecoveryBannerSource />
      <WorkspaceStationState />
      <StationDetailsHost />
      <HiddenWarnings />
    </AuthorityPersistenceContext.Provider>
  </HiddenWarningsPreviewContext.Provider>
);
const recovered: HomeRecoveryDisclosure = {
  kind: 'recovered-from-copy',
  recoveryId: 'copy-1',
  snapshotCreatedAt: '2026-09-05T00:00:00.000Z',
  authorityTransferred: false,
};

test('shows the recovered snapshot in the workspace and keeps the missing-work warning in Station details', () => {
  state.recovery = recovered;
  render(view());
  const workspace = screen.getByRole('status');
  expect(workspace.textContent).toContain(
    new Date('2026-09-05T00:00:00.000Z').toLocaleString(),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(
    within(workspace).getByRole('button', { name: 'Review Station' }),
  );
  const details = screen.getByRole('dialog', { name: 'Station details' });
  expect(
    within(details).getByText(/Work after this copy was saved may be missing/)
      .textContent,
  ).toContain('Check recent work before you continue.');
  expect(
    within(details).queryByRole('button', { name: /dismiss/i }),
  ).toBeNull();
  fireEvent.click(
    within(details).getByRole('button', { name: 'Close Station details' }),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(workspace.textContent).toContain('Recovered from a copy saved');
  fireEvent.click(
    within(workspace).getByRole('button', { name: 'Review Station' }),
  );
  expect(
    within(screen.getByRole('dialog')).getByText(
      /Work after this copy was saved may be missing/,
    ),
  ).toBeTruthy();
});

test('withdraws prior-host recovery on selection change and explains unavailable recovery evidence', () => {
  state.recovery = recovered;
  const mounted = render(view());
  fireEvent.click(screen.getByRole('button', { name: 'Review Station' }));
  state.apiBase = 'https://other.example.test';
  state.fetched = false;
  mounted.rerender(view());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText(/Recovered from a copy saved/)).toBeNull();
  state.fetched = true;
  state.recovery = { kind: 'unavailable' };
  mounted.rerender(view());
  expect(screen.getByRole('status').textContent).toMatch(
    /Couldn’t verify how this Station was restored/,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review Station' }));
  expect(
    within(screen.getByRole('dialog')).getByText(
      /Check recent work before you continue/,
    ),
  ).toBeTruthy();
  state.recovery = { kind: 'not-restored' };
  mounted.rerender(view());
  expect(
    screen.queryByText(/Couldn’t verify how this Station was restored/),
  ).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
});

test('a different recovered copy brings the warning back', () => {
  state.preview = true;
  state.recovery = recovered;
  const mounted = render(view());
  fireEvent.click(screen.getByRole('button', { name: 'Review Station' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Hide until it changes' }),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Close Station details' }),
  );
  expect(screen.queryByRole('button', { name: 'Review Station' })).toBeNull();
  const listed = { name: 'Show again: Station recovered from a copy' };
  expect(screen.getByRole('button', listed)).toBeTruthy();

  state.recovery = { ...recovered, recoveryId: 'copy-2' };
  mounted.rerender(view());
  expect(screen.getByRole('button', { name: 'Review Station' })).toBeTruthy();
  expect(screen.queryByRole('button', listed)).toBeNull();
});

test('a different recovery-read reason brings the warning back', () => {
  state.preview = true;
  state.recovery = { kind: 'unavailable', reason: 'invalid-record' };
  const mounted = render(view());
  fireEvent.click(screen.getByRole('button', { name: 'Review Station' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Hide until it changes' }),
  );
  const again = { name: 'Show again: Station recovery status unavailable' };
  expect(screen.getByRole('button', again)).toBeTruthy();

  state.recovery = { kind: 'unavailable', reason: 'read-failed' };
  mounted.rerender(view());
  expect(
    screen.getByRole('button', { name: 'Hide until it changes' }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', again)).toBeNull();
});
