/** @vitest-environment jsdom */
import type { StationProfileStore } from '@kontourai/station-contracts';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkServerHealth } from '../../lib/serverHealth';
import { NativeRelayEntryBoundary } from '../../platform/native/NativeRelayEntryBoundary';
import { NativeStationProfileStorage } from '../../platform/native/stationProfileStorage';

const host = vi.hoisted(() => ({
  repository: null as NativeStationProfileStorage | null,
  invoke:
    vi.fn<
      (command: string, args?: Record<string, unknown>) => Promise<unknown>
    >(),
}));
vi.mock('../../platform/PlatformProfileContext', () => ({
  nativeProfileRepository: () => host.repository,
  useNativeProfileSelection: () => async (id: string) => {
    await host.repository!.authorizeActiveConnection(id, true);
  },
  useNativeProfileStoreEpoch: () => 0,
  usePlatformProfile: () => ({
    isTauri: true,
    isDesktop: false,
    isMobile: true,
    supervisesBundledServer: false,
    target: 'ios',
    channel: 'nightly',
  }),
}));
vi.mock('../../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
}));
vi.mock('../../platform/native/tauriInvoke', () => ({
  invokeTauri: (command: string, args?: Record<string, unknown>) =>
    host.invoke(command, args),
}));

// The production ApiBase mount imports the real supervisor and closed RPC adapter.
import { ApiBaseProvider } from '../ApiBaseContext';

const route = {
  brokerOrigin: 'https://broker.example.test',
  stationId: '11111111-1111-4111-8111-111111111111',
  enrollmentId: '22222222-2222-4222-8222-222222222222',
};
let currentStore: StationProfileStore;
let visibility: DocumentVisibilityState;
let expiry: number;
let redeemed: boolean;
function metadata() {
  return {
    route: { ...route, routingGeneration: 1, grantId: 'grant-current' },
    stationSigningKeyId: 'approved-signing-key',
    stationSigningGeneration: 1,
    expiresAt: expiry,
  };
}
function status() {
  return {
    profileName: 'relay',
    profileRevision: currentStore.revision,
    stationId: route.stationId,
    enrollmentId: route.enrollmentId,
    grants: redeemed ? [{ metadata: metadata(), expired: false }] : [],
    cleanups: [],
  };
}
function commands(name: string) {
  return host.invoke.mock.calls.filter(([command]) => command === name);
}
function foreground(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}
const clientSelection = new Map<string, string>();
async function openProfiles() {
  const repository = new NativeStationProfileStorage(
    {
      async invoke<T>(command: string, args?: Record<string, unknown>) {
        if (command === 'station_profile_store_read')
          return structuredClone(currentStore) as T;
        if (
          command === 'station_profile_store_write' &&
          typeof args?.contents === 'string'
        ) {
          currentStore = JSON.parse(args.contents);
          return undefined as T;
        }
        if (command === 'station_profile_authorize_active')
          return {
            bindingId: '44444444-4444-4444-8444-444444444444',
            exactOrigin: currentStore.profiles[0].endpoint,
          } as T;
        throw new Error(command);
      },
    },
    {
      get: (key) => clientSelection.get(key) ?? null,
      set: (key, value) => clientSelection.set(key, value),
      remove: (key) => clientSelection.delete(key),
    },
    true,
  );
  await repository.hydrate();
  host.repository = repository;
  return repository;
}
function openPage() {
  return render(
    <ApiBaseProvider>
      <NativeRelayEntryBoundary>
        <div>Station workspace</div>
      </NativeRelayEntryBoundary>
    </ApiBaseProvider>,
  );
}
beforeEach(async () => {
  redeemed = true;
  visibility = 'visible';
  expiry = Date.now() + 10_000;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
    () => visibility,
  );
  currentStore = {
    schemaVersion: 1,
    revision: 7,
    defaultProfile: null,
    projectProfiles: {},
    profiles: [
      {
        schemaVersion: 1,
        name: 'relay',
        endpoint: 'https://station.example.test',
        relayRoute: route,
        setupSource: 'manual',
        configurationState: 'configured',
        credentialRef: { kind: 'station-bearer', id: 'opaque-device-ref' },
        environmentId: route.stationId,
        clientInstanceId: '33333333-3333-4333-8333-333333333333',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
  await openProfiles();
  host.invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === 'station_native_relay_key_approval_pending') return null;
    if (command === 'station_native_relay_key_approval_status')
      return {
        ...route,
        profileName: 'relay',
        status: 'untrusted',
        generation: null,
        keyId: null,
        trustRevision: 0,
      };
    if (command === 'station_native_relay_grant_status') return status();
    if (command === 'station_native_relay_grant_renew') {
      if (args?.expectedProfileRevision !== currentStore.revision)
        throw new Error('StaleProfile');
      expiry = Date.now() + 24 * 60 * 60 * 1000;
      return metadata();
    }
    throw new Error(`unexpected fixed host command: ${command}`);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clientSelection.clear();
  host.repository = null;
});
it('mounts renewal on iOS only while visible and rechecks host custody on foreground wake', async () => {
  foreground('hidden');
  render(
    <ApiBaseProvider>
      <div>native route</div>
    </ApiBaseProvider>,
  );
  // Flush mounted imports without starting a supervisor RPC while hidden.
  await act(async () => {
    await import('../../platform/native/nativeRelayGrantRenewalSupervisor');
    await import('../../platform/native/nativeRelayGrantRenewalAdapter');
  });
  expect(host.invoke).not.toHaveBeenCalled();
  act(() => foreground('visible'));
  await waitFor(() =>
    expect(commands('station_native_relay_grant_renew')).toHaveLength(1),
  );
  expect(commands('station_native_relay_grant_renew')[0][1]).toEqual({
    profileName: 'relay',
    expectedProfileRevision: 7,
  });
  expect(commands('station_native_relay_grant_status')).toHaveLength(2);
  act(() => foreground('hidden'));
  const count = host.invoke.mock.calls.length;
  act(() => window.dispatchEvent(new Event('focus')));
  expect(host.invoke).toHaveBeenCalledTimes(count);
  act(() => foreground('visible'));
  await waitFor(() =>
    expect(commands('station_native_relay_grant_status')).toHaveLength(3),
  );
  expect(commands('station_native_relay_grant_renew')).toHaveLength(1);
  cleanup();
  const stopped = host.invoke.mock.calls.length;
  act(() => window.dispatchEvent(new Event('focus')));
  expect(host.invoke).toHaveBeenCalledTimes(stopped);
});
it('drops retired profile status and renews only from the replacement host revision', async () => {
  let resolve!: (value: unknown) => void;
  const oldStatus = status();
  host.invoke.mockImplementationOnce(
    () =>
      new Promise<unknown>((done) => {
        resolve = done;
      }),
  );
  render(
    <ApiBaseProvider>
      <div>native route</div>
    </ApiBaseProvider>,
  );
  await waitFor(() =>
    expect(commands('station_native_relay_grant_status')).toHaveLength(1),
  );
  currentStore = {
    ...currentStore,
    revision: 8,
    profiles: currentStore.profiles.map((profile) => ({
      ...profile,
      updatedAt: 2,
    })),
  };
  await act(async () => {
    if (!host.repository) throw new Error('native profile fixture missing');
    await host.repository.refresh();
    resolve(oldStatus);
  });
  await waitFor(() =>
    expect(commands('station_native_relay_grant_renew')).toHaveLength(1),
  );
  expect(commands('station_native_relay_grant_renew')[0][1]).toEqual({
    profileName: 'relay',
    expectedProfileRevision: 8,
  });
  expect(
    commands('station_native_relay_grant_renew').some(
      ([, args]) => args?.expectedProfileRevision === 7,
    ),
  ).toBe(false);
});

it('offers a saved Station without contacting it and restores the choice on launch', async () => {
  redeemed = false;
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new Error('unexpected HTTP')),
  );
  const profile = currentStore.profiles[0];
  const page = openPage();
  await screen.findByText(
    'Connection invitation needed.',
    {},
    { timeout: 10000 },
  );
  expect(await checkServerHealth(profile.endpoint)).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(
    host.invoke.mock.calls
      .map(([command]) => command)
      .filter(
        (command) =>
          ![
            'station_native_relay_grant_status',
            'station_native_relay_key_approval_status',
            'station_native_relay_key_approval_pending',
          ].includes(command),
      ),
  ).toEqual([]);
  expect(screen.queryByText(/While this app is open/)).toBeNull();
  expect(screen.getByText('Not in use')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Use this Station' }));
  await screen.findByText('In use · sign in needed');
  page.unmount();
  currentStore.revision++;
  const reopened = await openProfiles();
  expect(await reopened.authorizeRememberedProfile()).toBe(true);
  openPage();
  await screen.findByText('In use · sign in needed');
});

it('names the relay maintaining access and stops renewal after removal', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new Error('unexpected HTTP')),
  );
  openPage();
  fireEvent.click(
    await screen.findByText('Access', {}, { timeout: 10000 }),
  );
  await waitFor(() =>
    expect(commands('station_native_relay_grant_renew')).toHaveLength(1),
  );
  const statusPanel = within(
    screen.getByRole('region', { name: 'Saved connection status' }),
  );
  expect(
    statusPanel.getByText(
      'While this app is open, it keeps its access at broker.example.test valid.',
    ),
  ).toBeTruthy();
  fireEvent.click(statusPanel.getByRole('button', { name: 'Remove' }));
  const confirm = within(
    screen.getByRole('alertdialog', { name: 'Remove relay?' }),
  );
  fireEvent.click(confirm.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(currentStore.profiles).toHaveLength(0));
  const calls = host.invoke.mock.calls.length;
  expiry = Date.now() + 1000;
  await act(async () => {
    foreground('hidden');
    foreground('visible');
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
  });
  expect(host.invoke).toHaveBeenCalledTimes(calls);
  expect(fetch).not.toHaveBeenCalled();
});
