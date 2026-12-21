/** @vitest-environment jsdom */
import {
  ConnectionStore,
  ConnectionsProvider,
} from '@kontourai/station-connect';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import type { ServerUpdateState } from '@kontourai/station-contracts/system-status';
import type { CoreUpdateStatus } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  entryState,
  flushHistoryTraversals,
} from '../../../__tests__/fixtures/history-traversals';
import type { ConnectedServerUpdateContext } from '../../../hooks/useConnectedServerUpdateContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { PlatformProfile } from '../../../platform/PlatformProfileContext';
import {
  desktopUpdateFixture,
  installFakeNativeUpdater,
} from '../../desktop-update/__tests__/fakeNativeUpdater';
import { UpdatesControl } from '../UpdatesControl';
import {
  clearUpdateNotice,
  openUpdates,
  publishUpdateNotice,
} from '../updatesEvents';

const clients: QueryClient[] = [];
function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  clients.push(client);
  return renderUi(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
let nativeOwnerId: string | undefined;
vi.mock('../../../build-info', async (importActual) => ({
  ...(await importActual<typeof import('../../../build-info')>()),
  readClientReleaseVersion: () => '0.1.11-nightly.20261105.1',
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => profile,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: context.apiBase }),
}));
vi.mock('../../../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => ({
    ownership: context.kind === 'embedded-sidecar' ? 'sidecar' : 'service',
    apiBase: context.apiBase,
    instanceId: nativeOwnerId,
  }),
}));
vi.mock(
  '../../../hooks/useConnectedServerUpdateContext',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../hooks/useConnectedServerUpdateContext')
    >()),
    useConnectedServerUpdateContext: () => context,
  }),
);

const profile: PlatformProfile = {
  isDesktop: true,
  isMobile: false,
  isTauri: true,
  target: 'macos',
  supervisesBundledServer: true,
  isDevBuild: false,
  channel: 'nightly',
};
const identity = {
  instanceId: 'updates-test',
  bootId: '11111111-1111-4111-8111-111111111111',
  sha: 'a'.repeat(40),
};
const context: ConnectedServerUpdateContext = {
  apiBase: 'http://127.0.0.1:4311',
  scopeKey: 'updates-test',
  connectionName: 'Test Station',
  kind: 'installed-local-service',
  reachability: 'connected',
  identity,
  identityReady: true,
  identitySettled: true,
  nativeObservationPending: false,
  claimedOwnerUnresolved: false,
  isCurrent: () => true,
};
const status: CoreUpdateStatus = {
  installKind: 'archive-service',
  applyMethod: 'service-update',
  currentVersion: '0.8.0-nightly.1',
  latestVersion: '0.8.0-nightly.2',
  channel: 'nightly',
  releaseCheck: 'verified',
  updateAvailable: true,
  serverIdentity: { ...identity, shaSource: 'build-stamp' },
  stagedUpdates: true,
};
const serverState: ServerUpdateState = {
  supported: true,
  currentVersion: '0.8.0-nightly.1',
  availability: null,
  progress: { state: 'idle' },
  downloadPolicy: 'never',
  autoDownloadAt: null,
  applyWhenIdle: null,
};
const serverAction = vi.fn();
const coreApply = vi.fn();
const refetch = vi.fn();
const reset = vi.fn();
const serviceProgress: {
  data: ServerUpdateState['progress'] | undefined;
  isError: boolean;
} = { data: undefined, isError: false };
let following = false;
vi.mock('@kontourai/station-sdk', () => ({
  useCoreUpdateStatusQuery: () => ({
    data: status,
    isFetching: false,
    error: null,
    refetch,
    dataUpdatedAt: 1,
  }),
  useServerUpdateStateQuery: () => ({ data: serverState, refetch }),
  useServiceUpdateProgressQuery: (
    _apiBase: string,
    options: { enabled: boolean },
  ) => {
    following = options.enabled;
    return serviceProgress;
  },
  useServerUpdateActionMutation: () => ({
    mutate: serverAction,
    isPending: false,
    error: null,
  }),
  useApplyCoreUpdateMutation: () => ({
    mutate: coreApply,
    reset,
    isPending: false,
    error: null,
  }),
  useOrchestrationSessionsQuery: () => ({
    data: [],
    isError: false,
    isFetching: false,
    refetch,
  }),
  useServerUpdateRunningTurnsQuery: () => ({
    data: { turns: [], hiddenCount: 0 },
    isPending: false,
    isError: false,
    isSuccess: true,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  deviceSettingsStore.reset('showReleaseNotesAfterUpdate');
  deviceSettingsStore.resetMany([
    'developerToolsEnabled',
    'experimentalStationUpdatesEnabled',
  ]);
  nativeOwnerId = undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 404 })),
  );
  profile.isDesktop = true;
  profile.isMobile = false;
  profile.isDevBuild = false;
  profile.channel = 'nightly';
  context.kind = 'installed-local-service';
  context.managedHost = false;
  serverState.progress = { state: 'idle' };
  status.stagedUpdates = true;
  serviceProgress.data = undefined;
  following = false;
  serverAction.mockImplementation((_request, options) =>
    options?.onSuccess?.({ requestId: 'update-request' }),
  );
});
afterEach(async () => {
  act(() => clearUpdateNotice('mobile-release'));
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  await flushHistoryTraversals();
});

async function closeUpdates(
  historyBeforeOpen: unknown,
  via: 'Close Updates' | 'browser Back' = 'Close Updates',
) {
  // The lazy loading dialog can leave an entry that Back skips automatically.
  // One popstate is not necessarily the completed traversal to the base entry.
  if (via === 'browser Back') act(() => window.history.back());
  else {
    fireEvent.click(
      screen.getByRole('button', { name: 'Close Updates', hidden: true }),
    );
  }
  await waitFor(() => {
    expect(entryState(window.history.state)).toEqual(
      entryState(historyBeforeOpen),
    );
    expect(screen.queryByRole('dialog', { name: 'Updates' })).toBeNull();
  });
}

test('an informational server notice does not advertise an available update on the sidebar', async () => {
  installFakeNativeUpdater(native, desktopUpdateFixture('upToDate'));
  render(<UpdatesControl collapsed onNavigate={vi.fn()} />);
  act(() =>
    publishUpdateNotice({
      id: 'mobile-release',
      target: 'server',
      message: 'App and server use separate release channels.',
    }),
  );
  await waitFor(() => expect(native.invoke).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'Updates' })).toBeTruthy();
  act(() =>
    publishUpdateNotice({
      id: 'mobile-release',
      target: 'server',
      message: 'Server update available.',
      updateAvailable: true,
    }),
  );
  expect(
    screen.getByRole('button', { name: 'Updates: Update available' }),
  ).toBeTruthy();
});

test('the preview shows the local service while another Station is selected and switching never applies an update', async () => {
  const values = new Map<string, string>();
  const store = new ConnectionStore({
    storage: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => values.set(key, value),
      remove: (key) => values.delete(key),
    },
  });
  const remote = store.add('bmedia', 'https://bmedia.example.test');
  store.setActive(remote.id);
  nativeOwnerId = 'desktop-win';
  context.kind = 'remote-server';
  const reported = '0.2.0-nightly.2026112701';
  const handshake = new URL(
    PUBLIC_STATION_HANDSHAKE_PATH,
    'http://127.0.0.1:4378',
  );
  const fetcher = vi.fn(async (url: URL | string) =>
    String(url) === handshake.href
      ? Response.json({
          schemaVersion: 1,
          environmentId: 'desktop-win',
          compatibility: {
            serverVersion: reported,
            protocolVersion: 1,
            minClientProtocol: 1,
          },
        })
      : new Response(null, { status: 404 }),
  );
  vi.stubGlobal('fetch', fetcher);
  installFakeNativeUpdater(native, desktopUpdateFixture('idle'));
  render(
    <ConnectionsProvider
      store={store}
      injectedConnection={{
        id: 'desktop-win',
        name: 'desktop-win',
        source: 'managed-loopback',
        status: 'running',
        url: 'http://127.0.0.1:4378',
        ownerId: 'desktop-win',
      }}
    >
      <UpdatesControl onNavigate={vi.fn()} />
    </ConnectionsProvider>,
  );
  act(() => openUpdates());
  await screen.findByRole('heading', { name: 'Station Nightly' });
  expect(screen.queryByText('desktop-win')).toBeNull();
  expect(fetcher).not.toHaveBeenCalledWith(handshake, expect.anything());
  act(() => {
    deviceSettingsStore.set('developerToolsEnabled', true);
    deviceSettingsStore.set('experimentalStationUpdatesEnabled', true);
  });
  const panel = screen.getByRole('dialog', { name: 'Updates' });
  const others = await within(panel).findByRole('region', {
    name: 'Other Stations',
  });
  // A compact row: the reported version as a date, the exact one on hover.
  expect((await within(others).findByTitle(reported)).textContent).toMatch(
    /^Nov 27 · Runs on this computer/,
  );
  expect(fetcher).toHaveBeenCalledWith(
    handshake,
    expect.objectContaining({ credentials: 'omit' }),
  );
  fireEvent.click(
    within(others).getByRole('button', { name: 'Switch to desktop-win' }),
  );
  await waitFor(() => expect(store.getActive()?.id).toBe('desktop-win'));
  expect(serverAction).not.toHaveBeenCalled();
  act(() => deviceSettingsStore.set('developerToolsEnabled', false));
  expect(
    within(panel).queryByRole('heading', { name: 'Other Stations' }),
  ).toBeNull();
});

async function openManagedUpdates(
  initial: 'available' | 'disabled' | 'ready' = 'available',
) {
  context.kind = 'embedded-sidecar';
  context.managedHost = true;
  const held = {
    sequence: 12,
    canUpdateAll: true,
    policy: 'ask',
    supported: true,
    current: '0.8.0',
    version: '0.9.0',
    state: 'app-first',
    error: null,
    turns: null,
  };
  const subscribers = new Set<(event: { payload: unknown }) => void>();
  const fake = installFakeNativeUpdater(
    native,
    desktopUpdateFixture(initial),
    {
      managed_host_update: async () => held,
    },
    {
      subscribe(handler) {
        subscribers.add(handler);
        return () => {
          subscribers.delete(handler);
        };
      },
    },
  );
  const publish = (payload: unknown) =>
    act(() => {
      expect(subscribers.size).toBe(1);
      for (const handler of subscribers) handler({ payload });
    });
  const store = new ConnectionStore({
    storage: { get: () => null, set: () => {}, remove: () => {} },
  });
  render(
    <ConnectionsProvider store={store}>
      <UpdatesControl onNavigate={vi.fn()} />
    </ConnectionsProvider>,
  );
  act(() => openUpdates());
  expect(await screen.findByText(/Update the Station app first/)).toBeTruthy();
  expect(fake.listenerCount()).toBe(1);
  expect(
    native.invoke.mock.calls.filter(
      ([command]) => command === 'desktop_update_state',
    ),
  ).toHaveLength(1);
  expect(native.invoke).toHaveBeenCalledWith('managed_host_update', {
    action: 'status',
  });
  expect(screen.queryByRole('button', { name: 'Update all' })).toBeNull();
  act(() => {
    deviceSettingsStore.set('developerToolsEnabled', true);
    deviceSettingsStore.set('experimentalStationUpdatesEnabled', true);
  });
  expect(await screen.findByText('Station app')).toBeTruthy();
  return { fake, held, publish };
}

test('Update all needs both a native app offer and support for combined updates', async () => {
  const { fake, held, publish } = await openManagedUpdates('disabled');
  expect(screen.queryByRole('button', { name: 'Update all' })).toBeNull();
  publish({ ...held, sequence: 13, canUpdateAll: undefined });
  act(() => fake.emit(desktopUpdateFixture('ready')));
  expect(
    screen.getByRole('button', { name: /Restart to update/ }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Update all' })).toBeNull();
});

test('dismissing the confirmation or changing the server snapshot cancels Update all', async () => {
  const { fake, held, publish } = await openManagedUpdates('ready');
  fireEvent.click(await screen.findByRole('button', { name: 'Update all' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Update all' }));
  expect(
    await screen.findByRole('button', { name: 'Restart now' }),
  ).toBeTruthy();
  publish({ ...held, sequence: 13, version: '1.0.0' });
  expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull();
  expect(fake.commands()).not.toContain('desktop_update_install');
});

test('a failed download drops the combined choice even if the app later becomes ready', async () => {
  const { fake } = await openManagedUpdates();
  fireEvent.click(await screen.findByRole('button', { name: 'Update all' }));
  act(() => fake.emit(desktopUpdateFixture('downloadFailed')));
  expect(
    await screen.findByRole('button', { name: 'Retry download' }),
  ).toBeTruthy();
  act(() => fake.emit(desktopUpdateFixture('ready')));
  expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull();
  expect(fake.commands()).not.toContain('desktop_update_install');
});

test('Update all waits for app confirmation and resumes only from the new native server report', async () => {
  const { fake, held, publish } = await openManagedUpdates();
  fireEvent.click(await screen.findByRole('button', { name: 'Update all' }));
  await waitFor(() =>
    expect(native.invoke).toHaveBeenCalledWith(
      'desktop_update_download',
      undefined,
    ),
  );
  act(() => fake.emit(desktopUpdateFixture('downloading')));
  expect(await screen.findByText(/Downloading the app first/)).toBeTruthy();
  expect(
    native.invoke.mock.calls.some(([cmd]) => cmd === 'desktop_update_install'),
  ).toBe(false);
  act(() => fake.emit(desktopUpdateFixture('ready')));
  const restart = await screen.findByRole('button', { name: 'Restart now' });
  expect(screen.getByText(/verify the same server update/)).toBeTruthy();
  fireEvent.click(restart);
  await waitFor(() =>
    expect(native.invoke).toHaveBeenCalledWith('desktop_update_install', {
      updateAll: [
        desktopUpdateFixture('available').sequence + 2,
        held.sequence,
      ],
    }),
  );
  expect(serverAction).not.toHaveBeenCalled();
  act(() =>
    fake.emit({
      ...desktopUpdateFixture('upToDate'),
      currentVersion: '0.1.12',
    }),
  );
  publish({ ...held, state: 'checking', sequence: 13, continuing: true });
  expect(await screen.findByText(/App updated/)).toBeTruthy();
  publish({ ...held, state: 'waiting', turns: 1, sequence: 14 });
  expect(
    screen.getByText('Waiting for 1 running turn to finish.'),
  ).toBeTruthy();
  publish({
    ...held,
    state: 'updated',
    current: held.version,
    version: null,
    sequence: 15,
  });
  expect(screen.getByText('Updated')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Update all' })).toBeNull();
});

function managedRows() {
  return {
    app: screen.getByRole('region', { name: 'Station app' }),
    server: screen.getByRole('region', { name: 'Station server' }),
  };
}

function badgeOf(region: HTMLElement) {
  return region.querySelector('.status-summary__badge')?.textContent;
}

test('each row shows only the state its own owner reported', async () => {
  const { fake, held, publish } = await openManagedUpdates('available');
  const { app, server } = managedRows();
  expect(within(app).getByText('Update available')).toBeTruthy();
  expect(within(server).getByText('App update needed')).toBeTruthy();
  expect(within(app).queryByText('App update needed')).toBeNull();
  // A server download is not an app download, and the reverse.
  publish({ ...held, state: 'downloading', sequence: 13 });
  expect(within(server).getByText('Downloading')).toBeTruthy();
  expect(within(app).queryByText('Downloading')).toBeNull();
  expect(within(app).getByText('Update available')).toBeTruthy();
  act(() => fake.emit(desktopUpdateFixture('downloading')));
  expect(
    within(app).getByRole('progressbar', { name: /Downloading Station/ }),
  ).toBeTruthy();
  expect(within(server).queryByRole('progressbar')).toBeNull();
  // Each owner's failure stays on its own row.
  publish({
    ...held,
    state: 'failed',
    error: 'Station could not verify the local update.',
    sequence: 14,
  });
  expect(within(server).getByText('Check failed')).toBeTruthy();
  expect(within(app).queryByText('Check failed')).toBeNull();
  act(() => fake.emit(desktopUpdateFixture('downloadFailed')));
  expect(within(app).getByText('Download failed')).toBeTruthy();
  expect(within(server).queryByText('Download failed')).toBeNull();
  // An older server report cannot replace the newer one.
  publish({ ...held, state: 'ready', sequence: 13 });
  expect(within(server).getByText('Check failed')).toBeTruthy();
  expect(within(server).queryByText('Ready to restart')).toBeNull();
  act(() => fake.emit(desktopUpdateFixture('ready')));
  expect(within(app).getByText('Ready to restart')).toBeTruthy();
  expect(within(server).queryByText('Ready to restart')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Update all' })).toBeNull();
});

test('Update all ending in a failed server trial shows the rollback and nothing to retry', async () => {
  const { fake, held, publish } = await openManagedUpdates('ready');
  fireEvent.click(await screen.findByRole('button', { name: 'Update all' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }));
  await waitFor(() =>
    expect(native.invoke).toHaveBeenCalledWith('desktop_update_install', {
      updateAll: [desktopUpdateFixture('ready').sequence, held.sequence],
    }),
  );
  act(() =>
    fake.emit({
      ...desktopUpdateFixture('upToDate'),
      currentVersion: '0.1.12',
    }),
  );
  publish({ ...held, state: 'checking', sequence: 13, continuing: true });
  publish({ ...held, state: 'waiting', turns: null, sequence: 14 });
  publish({ ...held, state: 'restarting', sequence: 15 });
  const { app, server } = managedRows();
  expect(within(server).getByText('Restarting')).toBeTruthy();
  publish({
    ...held,
    state: 'rolled-back',
    error: 'Station could not verify the local update.',
    sequence: 16,
  });
  expect(within(server).getByText('Rolled back')).toBeTruthy();
  expect(
    within(server).getByText(/restored your previous server and data/),
  ).toBeTruthy();
  // The rolled-back release is not offered as the target version.
  expect(within(server).queryByText(/0\.9\.0/)).toBeNull();
  expect(within(app).getByText('Up to date')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Update all' })).toBeNull();
  expect(within(server).queryByRole('button', { name: /Restart/ })).toBeNull();
  expect(
    native.invoke.mock.calls.filter(
      ([command, request]) =>
        command === 'managed_host_update' && request?.action !== 'status',
    ),
  ).toEqual([]);
  expect(badgeOf(server)).toBe('Rolled back');
});

test('one panel offers independently labelled app and server downloads, and opening it starts neither', async () => {
  const fake = installFakeNativeUpdater(
    native,
    desktopUpdateFixture('available'),
  );
  render(<UpdatesControl onNavigate={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Updates: App update available',
    }),
  );
  await screen.findByRole('heading', { name: 'Station Nightly' });
  const panel = screen.getByRole('dialog', { name: 'Updates' });
  expect(fake.commands()).toEqual([]);
  expect(serverAction).not.toHaveBeenCalled();
  // An installed service updates on its own, so it keeps its own card.
  expect(
    within(panel).getByRole('heading', { name: 'Test Station' }),
  ).toBeTruthy();
  expect(
    within(panel).getByText(
      'Runs on this computer · Updates separately from this app',
    ),
  ).toBeTruthy();
  fireEvent.click(
    within(panel).getByRole('button', { name: 'Download server update' }),
  );
  expect(serverAction.mock.calls[0]?.[0]).toEqual({ action: 'stage' });
  expect(fake.commands()).toEqual([]);
  fireEvent.click(
    await within(panel).findByRole('button', { name: 'Download' }),
  );
  await waitFor(() =>
    expect(fake.commands()).toEqual(['desktop_update_download']),
  );
  act(() => fake.emit(desktopUpdateFixture('downloading')));
  expect(
    await screen.findByRole('progressbar', {
      name: 'Downloading Station 0.1.12',
    }),
  ).toBeTruthy();
  act(() => fake.emit(desktopUpdateFixture('ready')));
  expect(
    await screen.findByRole('button', { name: 'Restart to update…' }),
  ).toBeTruthy();
  expect(fake.commands()).toEqual(['desktop_update_download']);
});

test('a built-in server is one line under the app, with no server card or source details', async () => {
  context.kind = 'embedded-sidecar';
  installFakeNativeUpdater(native, desktopUpdateFixture('available'));
  render(<UpdatesControl collapsed onNavigate={vi.fn()} />);
  act(() => openUpdates('server'));
  const app = await screen.findByRole('region', { name: 'Station Nightly' });
  const panel = screen.getByRole('dialog', { name: 'Updates' });
  expect(
    within(app).getByText('Built-in server updates with the app.'),
  ).toBeTruthy();
  // A server request lands on the app, which owns the built-in server.
  await waitFor(() => expect(document.activeElement).toBe(app));
  expect(
    within(panel).queryByRole('heading', { name: 'Test Station' }),
  ).toBeNull();
  expect(
    within(panel).queryByRole('button', { name: 'Check for server updates' }),
  ).toBeNull();
  expect(
    within(panel).queryByRole('button', { name: 'Download server update' }),
  ).toBeNull();
  expect(within(panel).queryByText('Source installation details')).toBeNull();
  expect(within(panel).queryByText(/no install record/)).toBeNull();
  // Release notes offer the app only: its server ships inside it.
  fireEvent.click(within(panel).getByRole('button', { name: 'Release notes' }));
  expect(within(panel).queryByRole('tab', { name: 'Server' })).toBeNull();
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  expect(
    within(app).getByRole('button', { name: 'Source installation details' }),
  ).toBeTruthy();
});

test('the app row offers one action that follows the update phase', async () => {
  const fake = installFakeNativeUpdater(
    native,
    desktopUpdateFixture('upToDate'),
  );
  render(<UpdatesControl onNavigate={vi.fn()} />);
  act(() => openUpdates('desktop'));
  const app = await screen.findByRole('region', { name: 'Station Nightly' });
  const action = () => {
    const buttons = app.querySelectorAll('.status-summary__action button');
    expect(buttons).toHaveLength(1);
    return buttons[0] as HTMLButtonElement;
  };
  await waitFor(() => expect(action().textContent).toBe('Check now'));
  expect(within(app).getByText('Up to date')).toBeTruthy();
  expect(within(app).getByText(/^Checked /)).toBeTruthy();
  fireEvent.click(action());
  await waitFor(() =>
    expect(fake.commands()).toEqual(['desktop_update_check']),
  );
  act(() => fake.emit(desktopUpdateFixture('available')));
  await waitFor(() => expect(action().textContent).toBe('Download'));
  fireEvent.click(action());
  await waitFor(() =>
    expect(fake.commands()).toEqual([
      'desktop_update_check',
      'desktop_update_download',
    ]),
  );
  act(() => fake.emit(desktopUpdateFixture('downloading')));
  await waitFor(() => expect(action().disabled).toBe(true));
  expect(action().textContent).toBe('Download');
  act(() => fake.emit(desktopUpdateFixture('ready')));
  await waitFor(() => expect(action().textContent).toBe('Restart to update…'));
  expect(action().getAttribute('aria-haspopup')).toBe('dialog');
  // The download policy is inline, under its own plain label.
  const policy = within(app).getByRole('combobox', {
    name: 'Download updates',
  }) as HTMLSelectElement;
  expect([...policy.options].map((option) => option.text)).toEqual([
    'Never',
    'After 24 hours',
    'Automatically',
  ]);
  fireEvent.change(policy, { target: { value: 'never' } });
  await waitFor(() =>
    expect(fake.commands()).toContain('desktop_update_set_policy'),
  );
  expect(fake.commands()).not.toContain('desktop_update_install');
});

test('identity and install facts are copied as diagnostics rather than shown', async () => {
  installFakeNativeUpdater(native, desktopUpdateFixture('upToDate'));
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  render(<UpdatesControl onNavigate={vi.fn()} />);
  act(() => openUpdates());
  await screen.findByRole('heading', { name: 'Test Station' });
  const panel = screen.getByRole('dialog', { name: 'Updates' });
  expect(
    within(panel).queryByText(context.apiBase, { exact: false }),
  ).toBeNull();
  const app = within(panel).getByRole('region', { name: 'Station Nightly' });
  expect(within(app).queryByText(/build \d+/)).toBeNull();
  await within(app).findByRole('button', { name: 'Check now' });
  expect(within(panel).queryByText('Details')).toBeNull();
  fireEvent.click(
    within(panel).getByRole('button', { name: 'Copy diagnostics' }),
  );
  expect(await within(panel).findByText('Copied')).toBeTruthy();
  const copied = String(writeText.mock.calls[0]?.[0]);
  expect(copied).toContain(`Server address: ${context.apiBase}`);
  expect(copied).toContain(`Server instance: ${identity.instanceId}`);
  expect(copied).toContain('Server version: 0.8.0-nightly.1');
  expect(copied).toMatch(/App version: \S+ \(/);
  expect(copied).toContain('App update: up-to-date');
});

test.each([false, true])(
  'the collapsed browser/mobile control opens server updates without native updater access (mobile=%s)',
  async (isMobile) => {
    profile.isDesktop = false;
    profile.isMobile = isMobile;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          tag_name: 'desktop-v0.9.0-nightly.2500',
          name: 'Station app release',
          body: '- Mobile release features',
          draft: false,
        }),
      ),
    );
    render(<UpdatesControl collapsed onNavigate={vi.fn()} />);
    act(() =>
      publishUpdateNotice({
        id: 'mobile-release',
        target: 'desktop',
        message: 'Station 0.9.0-nightly.2500 is available.',
        releaseVersion: '0.9.0-nightly.2500',
        detail: 'Install from the release page.',
        href: 'https://example.test/releases/0.9.0',
        actionLabel: 'View app release',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Updates/ }));
    await screen.findByRole('button', { name: 'Check for server updates' });
    const panel = screen.getByRole('dialog', { name: 'Updates' });
    expect(
      within(panel).getByRole('button', { name: 'Check for server updates' }),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole('button', { name: 'Check now' }),
    ).toBeNull();
    expect(
      within(panel)
        .getByRole('link', { name: 'View app release' })
        .getAttribute('href'),
    ).toBe('https://example.test/releases/0.9.0');
    // Release notes have one entry point; the app's offered version leads.
    expect(within(panel).queryByText('Mobile release features')).toBeNull();
    fireEvent.click(
      within(panel).getByRole('button', { name: 'Release notes' }),
    );
    expect(
      within(panel).getByRole('tab', { name: 'App', selected: true }),
    ).toBeTruthy();
    expect(
      await within(panel).findByText('Mobile release features'),
    ).toBeTruthy();
    expect(native.invoke).not.toHaveBeenCalled();
    expect(native.listen).not.toHaveBeenCalled();
  },
);

test('a consumed open request does not reopen Updates after the sidebar remounts', async () => {
  profile.isDesktop = false;
  const first = render(<UpdatesControl onNavigate={vi.fn()} />);
  act(() => openUpdates('server'));
  await screen.findByRole('button', { name: 'Check for server updates' });
  fireEvent.click(screen.getByRole('button', { name: 'Close Updates' }));
  first.unmount();
  render(<UpdatesControl onNavigate={vi.fn()} />);
  expect(screen.queryByRole('dialog', { name: 'Updates' })).toBeNull();
});

test('closing Updates retains the server request follower and rechecks its outcome while hidden', async () => {
  profile.isDesktop = false;
  serverState.progress = {
    state: 'staged',
    requestId: 'download-request',
    version: '0.8.0-nightly.2',
    stagedAt: '2026-10-22T20:00:00Z',
  };
  render(<UpdatesControl onNavigate={vi.fn()} />);
  const historyBeforeOpen = window.history.state;
  fireEvent.click(screen.getByRole('button', { name: 'Updates' }));
  await screen.findByRole('button', {
    name: 'Restart server',
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Restart server',
    }),
  );
  expect(serverAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
  expect(serverAction.mock.calls[0]?.[0]).toEqual({
    action: 'apply',
    version: '0.8.0-nightly.2',
  });
  expect(following).toBe(true);
  await closeUpdates(historyBeforeOpen);
  expect(screen.queryByRole('dialog', { name: 'Updates' })).toBeNull();
  expect(following).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Updates' }));
  await screen.findByRole('dialog', { name: 'Updates' });
  expect(following).toBe(true);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await closeUpdates(historyBeforeOpen);
  refetch.mockClear();
  serviceProgress.data = {
    state: 'committed',
    requestId: 'update-request',
    fromVersion: '0.8.0-nightly.1',
    targetVersion: '0.8.0-nightly.2',
    finishedAt: '2026-10-22T20:05:00Z',
  };
  act(() =>
    publishUpdateNotice({
      id: 'mobile-release',
      target: 'server',
      message: 'Server update outcome available.',
    }),
  );
  await waitFor(() => expect(refetch).toHaveBeenCalled());
  expect(following).toBe(false);
});

test.each(
  ['desktop', 'staged-server', 'direct-server'].flatMap((target) =>
    (['Close Updates', 'browser Back'] as const).map((close) => ({
      target,
      close,
    })),
  ),
)(
  '$close abandons an unsubmitted $target confirmation until explicitly reopened',
  async ({ target, close }) => {
    const desktop = target === 'desktop';
    profile.isDesktop = desktop;
    status.stagedUpdates = target === 'direct-server' ? undefined : true;
    if (target === 'staged-server') {
      serverState.progress = {
        state: 'staged',
        requestId: 'download-request',
        version: '0.8.0-nightly.2',
        stagedAt: '2026-10-22T20:00:00Z',
      };
    }
    const fake = desktop
      ? installFakeNativeUpdater(native, desktopUpdateFixture('ready'))
      : null;
    const offer = desktop
      ? 'Restart to update…'
      : target === 'staged-server'
        ? 'Restart server'
        : 'Update server';
    const confirmationTitle = desktop
      ? 'Restart Station to update?'
      : target === 'staged-server'
        ? 'Restart the server into 0.8.0-nightly.2?'
        : 'Update and restart the server?';
    const confirmationRole = desktop ? 'dialog' : 'alertdialog';
    const confirmLabel =
      target === 'direct-server' ? 'Update and restart' : 'Restart now';
    render(<UpdatesControl onNavigate={vi.fn()} />);
    const historyBeforeOpen = window.history.state;
    fireEvent.click(screen.getByRole('button', { name: /^Updates/ }));
    fireEvent.click(await screen.findByRole('button', { name: offer }));
    await screen.findByRole(confirmationRole, { name: confirmationTitle });

    await closeUpdates(historyBeforeOpen, close);
    expect(screen.queryByRole('dialog', { name: 'Updates' })).toBeNull();
    expect(
      screen.queryByRole(confirmationRole, { name: confirmationTitle }),
    ).toBeNull();
    expect(serverAction).not.toHaveBeenCalled();
    expect(coreApply).not.toHaveBeenCalled();
    if (fake) expect(fake.commands()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: /^Updates/ }));
    await screen.findByRole('button', { name: offer });
    expect(
      screen.queryByRole(confirmationRole, { name: confirmationTitle }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: confirmLabel })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: offer }));
    const confirmation = await screen.findByRole(confirmationRole, {
      name: confirmationTitle,
    });
    fireEvent.click(
      within(confirmation).getByRole('button', { name: confirmLabel }),
    );
    if (fake) {
      await waitFor(() =>
        expect(fake.commands()).toEqual(['desktop_update_install']),
      );
    } else if (target === 'staged-server') {
      expect(serverAction).toHaveBeenCalledExactlyOnceWith(
        { action: 'apply', version: '0.8.0-nightly.2' },
        expect.any(Object),
      );
    } else {
      expect(coreApply).toHaveBeenCalledExactlyOnceWith();
    }
    await closeUpdates(historyBeforeOpen);
  },
);

test.each([
  ['downloadFailed', 'App download failed'],
  ['downloading', 'App downloading 42%'],
  ['installing', 'Installing app update…'],
] as const)(
  'the sidebar describes native %s while the panel is closed',
  async (fixture, label) => {
    installFakeNativeUpdater(native, desktopUpdateFixture(fixture));
    render(<UpdatesControl collapsed onNavigate={vi.fn()} />);
    const button = await screen.findByRole('button', {
      name: `Updates: ${label}`,
    });
    expect(button.title).toBe(`Updates: ${label}`);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  },
);

test('leaving desktop during subscription releases the listener without pulling a snapshot', async () => {
  let finish!: () => void;
  const stop = vi.fn();
  native.listen.mockImplementationOnce(
    () =>
      new Promise<() => void>((resolve) => {
        finish = () => resolve(stop);
      }),
  );
  const view = render(<UpdatesControl onNavigate={vi.fn()} />);
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  view.unmount();
  await act(async () => finish());
  expect(stop).toHaveBeenCalledOnce();
  expect(native.invoke.mock.calls.map(([command]) => command)).not.toContain(
    'desktop_update_state',
  );
});

test('native events that arrive before the pulled snapshot keep their newer progress', async () => {
  let releasePull!: () => void;
  const fake = installFakeNativeUpdater(native, desktopUpdateFixture('idle'));
  const answer = native.invoke.getMockImplementation()!;
  native.invoke.mockImplementation(async (command: string) => {
    if (command !== 'desktop_update_state') return answer(command);
    const stale = desktopUpdateFixture('idle');
    await new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    return stale;
  });
  render(<UpdatesControl onNavigate={vi.fn()} />);
  await waitFor(() => expect(fake.listenerCount()).toBe(1));
  await waitFor(() => expect(releasePull).toBeTypeOf('function'));
  act(() => fake.emit(desktopUpdateFixture('ready')));
  await act(async () => releasePull());
  expect(
    screen.getByRole('button', { name: 'Updates: App ready to restart' }),
  ).toBeTruthy();
  act(() =>
    fake.emitAsIs({ ...desktopUpdateFixture('downloading'), sequence: 1 }),
  );
  expect(
    screen.getByRole('button', { name: 'Updates: App ready to restart' }),
  ).toBeTruthy();
});

test.each([false, true])(
  'the sidebar progress ring follows native bytes and clears when ready (collapsed=%s)',
  async (collapsed) => {
    const downloading = desktopUpdateFixture('downloading');
    const fake = installFakeNativeUpdater(native, downloading);
    render(<UpdatesControl collapsed={collapsed} onNavigate={vi.fn()} />);
    const ring = await screen.findByRole('progressbar', {
      name: 'Downloading app update',
    });
    expect(ring.getAttribute('aria-valuenow')).toBe('42');
    expect(
      ring
        .querySelector('circle[pathLength]')
        ?.getAttribute('stroke-dashoffset'),
    ).toBe('58');
    const phase = downloading.phase;
    if (phase.status !== 'downloading') throw new Error('wrong fixture');
    act(() =>
      fake.emit({
        ...downloading,
        phase: { ...phase, totalBytes: null },
      }),
    );
    expect(ring.hasAttribute('aria-valuenow')).toBe(false);
    act(() => fake.emit(desktopUpdateFixture('ready')));
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(
      await screen.findByRole('button', {
        name: 'Updates: App ready to restart',
      }),
    ).toBeTruthy();
  },
);

test.each([false, true])(
  'an upgrade shows its installed changelog once and remembers the preference (optOut=%s)',
  async (optOut) => {
    localStorage.setItem('station.release-notes.last-version', '0.1.10');
    const current = desktopUpdateFixture('idle');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          tag_name: `v${current.currentVersion}`,
          name: 'Station release',
          body: '- New workspace features',
          draft: false,
        }),
      ),
    );
    installFakeNativeUpdater(native, current);
    const first = render(<UpdatesControl onNavigate={vi.fn()} />);
    expect(await screen.findByText('New workspace features')).toBeTruthy();
    const dialog = screen.getByRole('dialog', {
      name: `Station app updated to ${current.currentVersion}`,
    });
    const preference = within(dialog).getByRole('switch', {
      name: 'Show changelog after updates',
    });
    expect(preference.getAttribute('aria-checked')).toBe('true');
    if (optOut) fireEvent.click(preference);
    expect(deviceSettingsStore.get('showReleaseNotesAfterUpdate')).toBe(
      !optOut,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    first.unmount();
    const second = render(<UpdatesControl onNavigate={vi.fn()} />);
    await waitFor(() =>
      expect(localStorage.getItem('station.release-notes.last-version')).toBe(
        current.currentVersion,
      ),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    second.unmount();
    const next = { ...current, currentVersion: '0.1.13' };
    installFakeNativeUpdater(native, next);
    render(<UpdatesControl onNavigate={vi.fn()} />);
    await waitFor(() =>
      expect(localStorage.getItem('station.release-notes.last-version')).toBe(
        '0.1.13',
      ),
    );
    if (optOut) expect(screen.queryByRole('dialog')).toBeNull();
    else
      expect(
        await screen.findByRole('dialog', {
          name: 'Station app updated to 0.1.13',
        }),
      ).toBeTruthy();
  },
);

test('a server download continues to drive the sidebar ring after Updates closes', async () => {
  profile.isDesktop = false;
  serverState.progress = {
    state: 'staging',
    requestId: 'server-download',
    intent: 'stage',
    stagePhase: 'downloading',
    downloadedBytes: 25_000_000,
    totalBytes: 100_000_000,
  };
  render(<UpdatesControl collapsed onNavigate={vi.fn()} />);
  const historyBeforeOpen = window.history.state;
  fireEvent.click(screen.getByRole('button', { name: 'Updates' }));
  const ring = await screen.findByRole('progressbar', {
    name: 'Downloading server update',
  });
  expect(ring.getAttribute('aria-valuenow')).toBe('25');
  await closeUpdates(historyBeforeOpen);
  expect(
    screen
      .getByRole('progressbar', { name: 'Downloading server update' })
      .getAttribute('aria-valuenow'),
  ).toBe('25');
});

test('development desktop versions never trigger the automatic upgrade dialog', async () => {
  profile.isDevBuild = true;
  localStorage.setItem('station.release-notes.last-version', '0.1.10');
  const fake = installFakeNativeUpdater(
    native,
    desktopUpdateFixture('disabled'),
  );
  render(<UpdatesControl onNavigate={vi.fn()} />);
  await waitFor(() => expect(fake.listenerCount()).toBe(1));
  await act(async () => {});
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(localStorage.getItem('station.release-notes.last-version')).toBe(
    '0.1.10',
  );
});

test('mobile keeps its installed version and channel when no app update is available', async () => {
  profile.isDesktop = false;
  profile.isMobile = true;
  profile.channel = 'nightly';
  render(<UpdatesControl onNavigate={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Updates' }));
  expect(
    await screen.findByRole('heading', { name: 'Station Nightly' }),
  ).toBeTruthy();
  const panel = screen.getByRole('dialog', { name: 'Updates' });
  // The date reads as prose; the exact version stays on hover.
  expect(
    within(panel).getByTitle('0.1.11-nightly.20261105.1').textContent,
  ).toBe('Nov 5');
  expect(within(panel).queryByText(/build 250001/)).toBeNull();
  expect(within(panel).queryByRole('button', { name: 'Check now' })).toBeNull();
});

test('server upgrades open the installed server changelog and another server never inherits it', async () => {
  const key = `station.release-notes.last-version.server:${context.apiBase}:${identity.instanceId}`;
  localStorage.setItem(key, '0.7.0-nightly.1');
  installFakeNativeUpdater(native, desktopUpdateFixture('idle'));
  const fetcher = vi.fn(async () =>
    Response.json({
      tag_name: 'v0.8.0-nightly.1',
      name: 'Server release',
      body: '- Installed server changes',
      draft: false,
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const view = render(<UpdatesControl onNavigate={vi.fn()} />);
  expect(
    await screen.findByRole('dialog', {
      name: 'Test Station updated to 0.8.0-nightly.1',
    }),
  ).toBeTruthy();
  expect(await screen.findByText('Installed server changes')).toBeTruthy();
  expect(fetcher).toHaveBeenCalledWith(
    'https://api.github.com/repos/kontourai/station/releases/tags/v0.8.0-nightly.1',
    expect.objectContaining({ credentials: 'omit' }),
  );
  const original = context.apiBase;
  context.apiBase = 'https://other.example.test';
  view.rerender(
    <QueryClientProvider client={clients[clients.length - 1]}>
      <UpdatesControl onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
  expect(
    screen.queryByRole('dialog', {
      name: 'Test Station updated to 0.8.0-nightly.1',
    }),
  ).toBeNull();
  context.apiBase = original;
});

test("Release notes offer the server's available and installed versions in one place", async () => {
  installFakeNativeUpdater(native, desktopUpdateFixture('idle'));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const installed = url.endsWith('v0.8.0-nightly.1');
      return Response.json({
        tag_name: installed ? 'v0.8.0-nightly.1' : 'v0.8.0-nightly.2',
        body: installed
          ? '- Installed server fixes'
          : '- Available server fixes',
        draft: false,
      });
    }),
  );
  render(<UpdatesControl onNavigate={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /^Updates$/ }));
  await screen.findByRole('heading', { name: 'Test Station' });
  const panel = screen.getByRole('dialog', { name: 'Updates' });
  // Nothing loads until the one Release notes entry opens.
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(within(panel).getByRole('button', { name: 'Release notes' }));
  fireEvent.click(within(panel).getByRole('tab', { name: 'Server' }));
  expect(await within(panel).findByText('Available server fixes')).toBeTruthy();
  const version = within(panel).getByRole('combobox', { name: 'Version' });
  fireEvent.change(version, { target: { value: 'version:0.8.0-nightly.1' } });
  expect(await within(panel).findByText('Installed server fixes')).toBeTruthy();
  expect(within(panel).queryByText('Available server fixes')).toBeNull();
});

test('simultaneous app and server upgrades mount one changelog dialog at a time', async () => {
  const app = desktopUpdateFixture('idle');
  installFakeNativeUpdater(native, app);
  localStorage.setItem('station.release-notes.last-version', '0.1.10');
  localStorage.setItem(
    `station.release-notes.last-version.server:${context.apiBase}:${identity.instanceId}`,
    '0.7.0-nightly.1',
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const tag = decodeURIComponent(new URL(url).pathname.split('/').at(-1)!);
      return Response.json({
        tag_name: tag,
        draft: false,
        body:
          tag === 'v0.8.0-nightly.1'
            ? '- Queued server changes'
            : '- App changes',
      });
    }),
  );
  render(<UpdatesControl onNavigate={vi.fn()} />);
  await screen.findByText('App changes');
  const appDialog = screen.getByRole('dialog', {
    name: `Station app updated to ${app.currentVersion}`,
  });
  expect(
    screen.queryByRole('dialog', {
      name: 'Test Station updated to 0.8.0-nightly.1',
    }),
  ).toBeNull();
  fireEvent.click(
    await within(appDialog).findByRole('button', { name: /^Done$/ }),
  );
  await screen.findByText('Queued server changes');
  const serverDialog = screen.getByRole('dialog', {
    name: 'Test Station updated to 0.8.0-nightly.1',
  });
  expect(within(serverDialog).getByText('Queued server changes')).toBeTruthy();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

test.each(['version', 'origin'])(
  'browser upgrades show one popup when sharing server %s',
  async (seam) => {
    profile.isDesktop = false;
    profile.isTauri = false;
    const oldVersion = status.currentVersion,
      oldApi = context.apiBase;
    status.currentVersion =
      seam === 'version' ? '0.1.11-nightly.20261105.1' : '0.8.0-nightly.1';
    if (seam === 'origin') context.apiBase = window.location.origin;
    try {
      localStorage.setItem('station.release-notes.last-version', '0.1.10');
      localStorage.setItem(
        `station.release-notes.last-version.server:${context.apiBase}:${identity.instanceId}`,
        '0.0.1',
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) =>
          Response.json({
            tag_name: decodeURIComponent(
              new URL(url).pathname.split('/').at(-1)!,
            ),
            draft: false,
            body: '- Browser upgrade changes',
          }),
        ),
      );
      render(<UpdatesControl onNavigate={vi.fn()} />);
      await screen.findByRole('dialog', {
        name: 'Station web app updated to 0.1.11-nightly.20261105.1',
      });
      await screen.findByText('Browser upgrade changes');
      fireEvent.click(
        within(
          screen.getByRole('dialog', {
            name: 'Station web app updated to 0.1.11-nightly.20261105.1',
          }),
        ).getByRole('button', { name: /^Done$/ }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    } finally {
      status.currentVersion = oldVersion;
      context.apiBase = oldApi;
      profile.isTauri = true;
    }
  },
);
