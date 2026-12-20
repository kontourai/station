/** @vitest-environment jsdom */

import type { ConnectionStatusResult } from '@kontourai/station-connect';
import type { StationProfileStore } from '@kontourai/station-contracts';
/**
 * The connected-server updates card is covered as one composition, mirroring
 * the real boot paths: a hydrated host-owned profile store, the native
 * request-binding capture/check, the shared health coordinator and the real
 * CoreUpdateCheck — with the two process/host boundaries (native transport,
 * renderer fetch) as the only mocks. Ownership evidence is never hand-set:
 * it arrives through ApiBaseContext's injected loopback or the persisted
 * profile projection, exactly as production composes it.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedServerUpdateContext } from '../hooks/useConnectedServerUpdateContext';
import { NativeStationProfileStorage } from '../platform/native/stationProfileStorage';
import type { BundledServerStatus } from '../platform/native/types';

const nativeTransport = vi.hoisted(() => vi.fn<typeof fetch>());
const native = vi.hoisted(() => ({
  repository: null as InstanceType<typeof NativeStationProfileStorage> | null,
  bundledStatus: null as BundledServerStatus | null,
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  nativeProfileRepository: () => {
    if (!native.repository) throw new Error('native fixture is not ready');
    return native.repository;
  },
  useNativeProfileSelection: () => async () => {},
  useNativeProfileStoreEpoch: () => 0,
  usePlatformProfile: () => profile,
}));

vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: (enabled: boolean) =>
    enabled ? native.bundledStatus : null,
}));

vi.mock('../platform/native/authenticatedTransport', () => ({
  nativeAuthenticatedTransport: nativeTransport,
}));

const SHA = '71e0381f78e903cd81fc9d2d21266986103f6f39';
const PORT = 4311;
const LOOPBACK = `http://127.0.0.1:${PORT}`;
const PAIRED_ORIGIN = 'https://station.example.test:8444';

const DESKTOP_PROFILE = {
  isTauri: true,
  target: 'macos' as string,
  isMobile: false,
  isDesktop: true,
  supervisesBundledServer: true,
  isDevBuild: false,
};

const profile = { ...DESKTOP_PROFILE };

const EMPTY_STORE: StationProfileStore = {
  schemaVersion: 1,
  revision: 0,
  defaultProfile: null,
  projectProfiles: {},
  profiles: [],
};

function localProfile(
  name: string,
  endpoint: string,
  instanceId: string,
): StationProfileStore['profiles'][number] {
  return {
    schemaVersion: 1,
    name,
    endpoint,
    credentialRef: { kind: 'station-bearer', id: `ref-${name}` },
    setupSource: 'local',
    configurationState: 'configured',
    localService: {
      instanceId,
      baseDir: `/home/station-${name}`,
      serverPort: PORT,
      uiPort: PORT + 1,
    },
    createdAt: 1,
    updatedAt: 2,
  };
}

function pairedProfile(
  name: string,
  endpoint: string,
): StationProfileStore['profiles'][number] {
  return {
    schemaVersion: 1,
    name,
    endpoint,
    credentialRef: { kind: 'station-bearer', id: `ref-${name}` },
    setupSource: 'paired',
    configurationState: 'configured',
    createdAt: 1,
    updatedAt: 2,
  };
}

const SERVICE_STORE: StationProfileStore = {
  schemaVersion: 1,
  revision: 0,
  defaultProfile: 'local-service',
  projectProfiles: {},
  profiles: [localProfile('local-service', LOOPBACK, 'svc-instance-1')],
};

const PAIRED_STORE: StationProfileStore = {
  schemaVersion: 1,
  revision: 0,
  defaultProfile: 'paired-owner',
  projectProfiles: {},
  profiles: [pairedProfile('paired-owner', PAIRED_ORIGIN)],
};

const SAME_ORIGIN_STORE: StationProfileStore = {
  schemaVersion: 1,
  revision: 0,
  defaultProfile: 'profile-a',
  projectProfiles: {},
  profiles: [
    pairedProfile('profile-a', PAIRED_ORIGIN),
    pairedProfile('profile-b', PAIRED_ORIGIN),
  ],
};

/** A saved local owner that records the desktop sidecar's stable instance id. */
const SERVICE_STORE_WITH_SIDECAR_OWNER: StationProfileStore = {
  schemaVersion: 1,
  revision: 0,
  defaultProfile: 'local-service',
  projectProfiles: {},
  profiles: [localProfile('local-service', LOOPBACK, 'desktop-sidecar-stable')],
};

const HANDSHAKE = {
  schemaVersion: 1,
  environmentId: 'environment-1',
  authentication: { scheme: 'bearer', protocolVersion: 1 },
  transports: { http: 1, sse: 1, websocket: 1 },
  compatibility: {
    serverVersion: '0.4.1',
    protocolVersion: 1,
    minClientProtocol: 1,
  },
};

const FALLBACK_BINDING_ID = '99999999-9999-4999-8999-999999999999';
const BINDING_IDS: Record<string, string> = {
  'local-service': '11111111-1111-4111-8111-111111111111',
  'paired-owner': '22222222-2222-4222-8222-222222222222',
  'profile-a': '33333333-3333-4333-8333-333333333333',
  'profile-b': '44444444-4444-4444-8444-444444444444',
};

function sidecarStatus(
  over: Partial<BundledServerStatus> = {},
): BundledServerStatus {
  return {
    phase: 'running',
    attempt: 1,
    maxAttempts: 3,
    apiBase: LOOPBACK,
    port: PORT,
    generation: 3,
    instanceId: 'desktop-sidecar-stable',
    bootId: 'boot-1',
    lastExitCode: null,
    nextRetryInMs: null,
    logPath: null,
    ownership: 'sidecar',
    canRunInBackground: true,
    failClosed: false,
    message: '',
    ...over,
  };
}

let identityBody: () => unknown;
let identityMode: 'auto' | 'queue';
let identityFailure: number | undefined;
let probeIdentityBody: (() => unknown) | undefined;
let identityCalls: Array<{ url: string; signal: AbortSignal | null }>;
let transportCalls: string[];
let identityQueue: Array<{
  resolve: (response: Response) => void;
  signal: AbortSignal | null;
}>;
let rendererCalls: string[];
let coreUpdateBody: () => unknown = () => ({ updateAvailable: false });
/** A launcher-run archive's apply and progress routes (#2675 D3). */
let applyBody: () => unknown = () => {
  throw new Error('unexpected core-update POST');
};
let serviceProgressBody: () => unknown = () => {
  throw new Error('unexpected service-update progress read');
};
let transportMethods: string[] = [];
/** #3851: the server's own update state and running turns, and POST bodies. */
let serverStateBody: () => unknown = () => ({ supported: false });
let runningTurnsBody: () => unknown = () => ({ turns: [], hiddenCount: 0 });
let postBodies: unknown[] = [];

/** A GET or POST of the check/apply route itself, whatever its query. */
function isCoreUpdateCall(call: string): boolean {
  const url = call.slice(call.indexOf(' ') + 1);
  return new URL(url).pathname.endsWith('/api/system/core-update');
}

function identityResponseFor(over: Record<string, unknown> = {}) {
  return {
    instanceId: 'desktop-sidecar-stable',
    bootId: 'boot-1',
    sha: SHA,
    devicePresentation: { deviceClass: 'host', hostName: 'Kontour' },
    ...over,
  };
}

const DEFAULT_IDENTITY = () => identityResponseFor();

let connections:
  | ReturnType<typeof import('@kontourai/station-connect').useConnections>
  | undefined;
let health: ConnectionStatusResult | undefined;
let context: ConnectedServerUpdateContext | undefined;

async function renderHarness({
  store = EMPTY_STORE,
  bundledStatus = null,
  authorize = true,
  identity = DEFAULT_IDENTITY,
  identityFailure: failureStatus = undefined,
  probeIdentity = undefined,
  queueIdentity = false,
  profileOverrides = {},
  coreUpdate = () => ({ updateAvailable: false }),
  developerTools = false,
}: {
  store?: StationProfileStore;
  bundledStatus?: BundledServerStatus | null;
  authorize?: boolean;
  identity?: () => unknown;
  identityFailure?: number;
  /**
   * Answers the health probe's liveness identity read separately, so a
   * connection can reach `connected` while the correlation's own identity
   * read fails or is incomplete.
   */
  probeIdentity?: () => unknown;
  queueIdentity?: boolean;
  profileOverrides?: Partial<typeof DESKTOP_PROFILE>;
  coreUpdate?: () => unknown;
  /** Developer tools on this device: the source disclosure's gate. */
  developerTools?: boolean;
} = {}) {
  // Written before the fresh module graph below reads device settings.
  localStorage.setItem(
    'station-device-settings-v1',
    JSON.stringify({
      version: 3,
      values: { developerToolsEnabled: developerTools },
    }),
  );
  identityBody = identity;
  identityMode = queueIdentity ? 'queue' : 'auto';
  identityFailure = failureStatus;
  probeIdentityBody = probeIdentity;
  identityCalls = [];
  transportCalls = [];
  identityQueue = [];
  rendererCalls = [];
  coreUpdateBody = coreUpdate;
  Object.assign(profile, DESKTOP_PROFILE, profileOverrides);
  native.bundledStatus = bundledStatus;
  native.repository = new NativeStationProfileStorage({
    async invoke<T>(
      command: string,
      args?: Record<string, unknown>,
    ): Promise<T> {
      if (command === 'station_profile_store_read') return store as T;
      if (command === 'station_profile_authorize_active') {
        const matched = store.profiles.find(
          (candidate) => candidate.name === args?.profileName,
        );
        if (!matched) return null as T;
        // The receipt parser enforces a UUID-shaped opaque binding id.
        return {
          bindingId: BINDING_IDS[matched.name] ?? FALLBACK_BINDING_ID,
          exactOrigin: matched.endpoint,
        } as T;
      }
      throw new Error(`unexpected native command: ${command}`);
    },
  });
  await native.repository.hydrate();
  if (authorize && store.defaultProfile) {
    await native.repository.authorizeDefaultProfile();
  }
  // `@kontourai/station-connect` keeps a module-level shared ConnectionStore;
  // a fresh module graph per test isolates each fixture's hydrated store.
  vi.resetModules();
  const [
    { ApiBaseProvider },
    { ConnectedServerUpdates },
    { useConnectedServerUpdateContext },
    connect,
    { checkServerHealth, probeServerConnection },
  ] = await Promise.all([
    import('../contexts/ApiBaseContext'),
    import('../views/settings/ConnectedServerUpdates'),
    import('../hooks/useConnectedServerUpdateContext'),
    import('@kontourai/station-connect'),
    import('../lib/serverHealth'),
  ]);
  const { useConnections, useConnectionStatus } = connect;

  function CorrelationProbe() {
    connections = useConnections();
    health = useConnectionStatus({
      checkHealth: checkServerHealth,
      probeEndpoint: probeServerConnection,
      pollInterval: 60_000,
    });
    context = useConnectedServerUpdateContext();
    return null;
  }

  const queryClient = new QueryClient();
  const buildTree = () => (
    <QueryClientProvider client={queryClient}>
      <ApiBaseProvider>
        <CorrelationProbe />
        <ConnectedServerUpdates
          downloadPolicy={<span>Server policy fixture</span>}
        />
      </ApiBaseProvider>
    </QueryClientProvider>
  );
  const view = render(buildTree());
  return { view, queryClient, rerender: () => view.rerender(buildTree()) };
}

/**
 * The server card once its connection answered: its header names the
 * selected profile, and its folded Details name the address (only a
 * connected server has one there).
 */
async function findConnectedServer(name: string) {
  await waitFor(() => {
    expect(screen.getByText(`Server · ${name}`)).toBeTruthy();
    expect(screen.getByText(`Address: ${PAIRED_ORIGIN}`)).toBeTruthy();
  });
  return screen.getByText(`Server · ${name}`);
}

/** Whether a node sits inside the card's folded Details. */
function inDetails(node: Element): boolean {
  return node.closest('details.server-update__details') !== null;
}

/** The header's status badge text. */
function badgeText(): string {
  return document.querySelector('header [role="status"]')?.textContent ?? '';
}

async function waitConnected() {
  await waitFor(() => expect(health?.status).toBe('connected'));
}

async function waitIdentitySettled() {
  await waitFor(() => expect(context?.identitySettled).toBe(true));
}

/**
 * Automatic source-check attempts, counted at the query rather than the
 * transport: on a managed-loopback sidecar with no saved profile the request
 * leaves through a native path this harness does not record, so an empty
 * `transportCalls` there cannot tell a held check from a fired one.
 */
function coreUpdateAttempts(queryClient: QueryClient): number {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: ['core-update-check'] })
    .reduce(
      (attempts, query) =>
        attempts +
        query.state.dataUpdateCount +
        query.state.errorUpdateCount +
        (query.state.fetchStatus === 'fetching' ? 1 : 0),
      0,
    );
}

/** Release queued identity responses one at a time until health connects. */
async function drainProbeUntilConnected(body: () => unknown) {
  identityBody = body;
  for (let i = 0; i < 10 && health?.status !== 'connected'; i += 1) {
    await waitFor(() => expect(identityQueue.length).toBeGreaterThan(0));
    await act(async () => {
      identityQueue.shift()?.resolve(Response.json(identityBody()));
    });
  }
  await waitConnected();
}

describe('ConnectedServerUpdates', () => {
  beforeEach(() => {
    connections = undefined;
    health = undefined;
    context = undefined;
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        rendererCalls.push(url);
        if (url.includes('/.well-known/station/v1')) {
          return Response.json(HANDSHAKE);
        }
        if (url.includes('/api/system/identity')) {
          return Response.json(identityBody());
        }
        throw new Error(`unexpected renderer fetch: ${url}`);
      }),
    );
    nativeTransport.mockReset();
    nativeTransport.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        transportCalls.push(url);
        transportMethods.push(`${init?.method ?? 'GET'} ${url}`);
        if (url.includes('/api/system/core-update/service-update')) {
          return Response.json(serviceProgressBody());
        }
        if (url.includes('/api/system/core-update/state')) {
          return Response.json(serverStateBody());
        }
        if (url.includes('/api/system/core-update/running-turns')) {
          return Response.json(runningTurnsBody());
        }
        if (
          url.includes('/api/system/core-update') &&
          init?.method === 'POST'
        ) {
          postBodies.push(
            typeof init.body === 'string' ? JSON.parse(init.body) : null,
          );
          return Response.json(applyBody(), { status: 202 });
        }
        if (url.includes('/api/system/core-update')) {
          // The mounted CoreUpdateCheck's own source query; the fixture body
          // is writer-shaped per test.
          return Response.json(coreUpdateBody());
        }
        if (!url.includes('/api/system/identity')) {
          throw new Error(`unexpected native transport call: ${url}`);
        }
        const signal = init?.signal ?? null;
        identityCalls.push({ url, signal });
        const authorityGuard = (
          init as { authorityGuard?: () => void } | undefined
        )?.authorityGuard;
        authorityGuard?.();
        const livenessProbe = (init as { livenessProbe?: boolean } | undefined)
          ?.livenessProbe;
        if (livenessProbe && probeIdentityBody) {
          return Response.json(probeIdentityBody());
        }
        if (identityFailure !== undefined) {
          return new Response('identity unavailable', {
            status: identityFailure,
          });
        }
        if (identityMode === 'queue') {
          return new Promise<Response>((resolve) => {
            identityQueue.push({ resolve, signal });
          });
        }
        return Response.json(identityBody());
      },
    );
  });

  afterEach(() => {
    native.repository = null;
    native.bundledStatus = null;
    vi.unstubAllGlobals();
    transportMethods = [];
    postBodies = [];
    serverStateBody = () => ({ supported: false });
    runningTurnsBody = () => ({ turns: [], hiddenCount: 0 });
    applyBody = () => {
      throw new Error('unexpected core-update POST');
    };
    serviceProgressBody = () => {
      throw new Error('unexpected service-update progress read');
    };
  });

  describe('a launcher-run release archive on a paired server (#2675 D3)', () => {
    const REQUEST_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const REMOTE_IDENTITY = () =>
      identityResponseFor({
        instanceId: 'remote-instance',
        bootId: 'remote-boot',
        devicePresentation: { deviceClass: 'paired', hostName: 'Office host' },
      });
    /** The shape the server's archive route writes. */
    const archiveServiceBody =
      (over: Record<string, unknown> = {}) =>
      () => ({
        installKind: 'archive-service',
        applyMethod: 'service-update',
        channel: 'preview',
        currentVersion: '0.8.0-preview.1',
        latestVersion: '0.8.0-preview.2',
        releaseCheck: 'verified',
        updateAvailable: true,
        serverIdentity: {
          instanceId: 'remote-instance',
          bootId: 'remote-boot',
          sha: SHA,
        },
        provenanceIssue: null,
        technicalDetail: null,
        selfUpdateUnavailableReason: null,
        selfUpdateUnavailableCode: null,
        serviceUpdate: { state: 'idle' },
        ...over,
      });

    async function renderArchive(coreUpdate: () => unknown) {
      const rendered = await renderHarness({
        developerTools: true,
        store: PAIRED_STORE,
        profileOverrides: { supervisesBundledServer: false },
        identity: REMOTE_IDENTITY,
        coreUpdate,
      });
      await waitConnected();
      await waitIdentitySettled();
      return rendered;
    }

    it('withholds the check when the install records no release manifest', async () => {
      await renderArchive(
        archiveServiceBody({
          releaseCheck: 'not-recorded',
          updateAvailable: false,
          latestVersion: undefined,
          selfUpdateUnavailableReason: 'No public release manifest.',
        }),
      );
      expect(
        await screen.findByText(/this server cannot check for a newer release/),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Check for server updates' }),
      ).toBeNull();
    });

    it('keeps the check available when the manifest did not verify', async () => {
      await renderArchive(
        archiveServiceBody({
          releaseCheck: 'unverified',
          updateAvailable: false,
          latestVersion: undefined,
        }),
      );
      await screen.findByText(/manifest did not verify/);
      const recheck = screen.getByRole('button', {
        name: 'Check for server updates',
      });
      const before = transportMethods.filter(isCoreUpdateCall).length;
      fireEvent.click(recheck);
      await waitFor(() =>
        expect(
          transportMethods.filter(isCoreUpdateCall).length,
        ).toBeGreaterThan(before),
      );
    });

    it('on a server older than #3851 (no stagedUpdates), confirms the update and follows the request to its rollback outcome', async () => {
      await renderArchive(archiveServiceBody());
      expect(
        await screen.findByRole('button', { name: 'Update server' }),
      ).toBeTruthy();
      expect(badgeText()).toBe('Update available');
      expect(screen.queryByText(/[Ss]ource update cannot/)).toBeNull();
      // The server said it can update itself from here, and it has no
      // source installation: neither connection-only line stands.
      expect(screen.queryByText('Manage updates on that host.')).toBeNull();
      expect(screen.queryByText('Source installation details')).toBeNull();
      // Paired-server facts that stay true are kept.
      expect(
        inDetails(
          screen.getByText(/Updates apply to the server at this address/),
        ),
      ).toBe(true);

      applyBody = () => ({
        success: true,
        serviceUpdate: { requestId: REQUEST_ID },
        message: 'Update requested.',
      });
      serviceProgressBody = () => ({ state: 'staging', requestId: REQUEST_ID });
      fireEvent.click(screen.getByRole('button', { name: 'Update server' }));
      const confirm = await screen.findByRole('button', {
        name: 'Update and restart',
      });
      await waitFor(() =>
        expect((confirm as HTMLButtonElement).disabled).toBe(false),
      );
      fireEvent.click(confirm);
      expect(
        await screen.findByText('Downloading and verifying the release…'),
      ).toBeTruthy();
      expect(
        transportMethods.some(
          (call) =>
            call.startsWith('POST ') &&
            call.endsWith('/api/system/core-update'),
        ),
      ).toBe(true);

      serviceProgressBody = () => ({
        state: 'rolled-back',
        requestId: REQUEST_ID,
        fromVersion: '0.8.0-preview.1',
        targetVersion: '0.8.0-preview.2',
        reason: 'candidate-exited:1',
        finishedAt: '2026-09-27T12:10:00.000Z',
      });
      coreUpdateBody = archiveServiceBody({
        serviceUpdate: serviceProgressBody(),
      });
      const rolledBack = await screen.findByText(
        /The update to 0\.8\.0-preview\.2 was rolled back: the new version exited \(1\)\. The server runs 0\.8\.0-preview\.1/,
        {},
        { timeout: 5_000 },
      );
      expect(rolledBack.className).toContain('settings__update-msg--warning');
      // The outcome re-checked the server rather than trusting the POST:
      // the first check, the POST, and the re-check (the check now asks
      // with `?staged=1`, so it is matched by path).
      await waitFor(() =>
        expect(
          transportMethods.filter(isCoreUpdateCall).length,
        ).toBeGreaterThanOrEqual(3),
      );
      expect(
        transportMethods.filter(
          (call) => call.startsWith('GET ') && isCoreUpdateCall(call),
        ).length,
      ).toBeGreaterThanOrEqual(2);
    });

    it('on a server with stagedUpdates, downloads, restarts only once confirmed, and follows the restart to its rollback outcome (#3851)', async () => {
      const state = (progress: Record<string, unknown>) => () => ({
        supported: true,
        currentVersion: '0.8.0-preview.1',
        availability: {
          checkedAt: '2026-09-27T12:00:00.000Z',
          releaseCheck: 'verified',
          latestVersion: '0.8.0-preview.2',
          updateAvailable: true,
          availableSince: '2026-09-27T12:00:00.000Z',
        },
        progress,
        downloadPolicy: 'never',
        autoDownloadAt: null,
        applyWhenIdle: null,
      });
      serverStateBody = state({ state: 'idle' });
      const { queryClient } = await renderArchive(
        archiveServiceBody({ stagedUpdates: true }),
      );
      expect(await screen.findByText('Server policy fixture')).toBeTruthy();
      // Download, never the one-click update.
      const download = await screen.findByRole('button', {
        name: 'Download server update',
      });
      expect(
        screen.queryByRole('button', { name: /^Update server$/ }),
      ).toBeNull();
      applyBody = () => ({
        success: true,
        serviceUpdate: { requestId: 'stage-request', intent: 'stage' },
      });
      serverStateBody = state({
        state: 'staging',
        requestId: 'stage-request',
        intent: 'stage',
        stagePhase: 'downloading',
        downloadedBytes: 25 * 1024 * 1024,
        totalBytes: 100 * 1024 * 1024,
      });
      fireEvent.click(download);
      const bar = await screen.findByRole('progressbar', {
        name: 'Downloading the update',
      });
      expect(bar.getAttribute('aria-valuenow')).toBe('25');
      expect(screen.getByText('25.0 MB / 100.0 MB')).toBeTruthy();
      expect(postBodies).toEqual([{ action: 'stage' }]);

      // The server now reports `staged` (it pushes it as
      // server-update:changed; the push itself is useServerEvents' test):
      // the card's state query reads it.
      serverStateBody = state({
        state: 'staged',
        requestId: 'stage-request',
        version: '0.8.0-preview.2',
        stagedAt: '2026-09-27T12:05:00.000Z',
      });
      await act(async () => {
        await queryClient.refetchQueries({
          queryKey: ['server-update-state'],
        });
      });
      runningTurnsBody = () => ({
        turns: [
          {
            sessionId: 's-1',
            conversationId: 'c-1',
            title: 'Fix the build',
            engine: 'codex',
            startedAt: null,
          },
        ],
        hiddenCount: 0,
      });
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Restart server',
        }),
      );
      // Opening the confirmation restarts nothing; it names the turn.
      expect(await screen.findByText('Fix the build (codex)')).toBeTruthy();
      expect(postBodies).toHaveLength(1);

      applyBody = () => ({
        success: true,
        serviceUpdate: { requestId: REQUEST_ID, intent: 'apply' },
      });
      serviceProgressBody = () => ({
        state: 'updating',
        requestId: REQUEST_ID,
        phase: 'trial',
        fromVersion: '0.8.0-preview.1',
        targetVersion: '0.8.0-preview.2',
        attempts: 1,
      });
      const checksBeforeRestart = coreUpdateAttempts(queryClient);
      fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
      await waitFor(() =>
        expect(postBodies.at(-1)).toEqual({
          action: 'apply',
          version: '0.8.0-preview.2',
        }),
      );
      expect(
        await screen.findByText(/Trying Station 0\.8\.0-preview\.2/),
      ).toBeTruthy();

      serviceProgressBody = () => ({
        state: 'rolled-back',
        requestId: REQUEST_ID,
        fromVersion: '0.8.0-preview.1',
        targetVersion: '0.8.0-preview.2',
        reason: 'candidate-exited:1',
        finishedAt: '2026-09-27T12:10:00.000Z',
      });
      coreUpdateBody = archiveServiceBody({
        stagedUpdates: true,
        serviceUpdate: serviceProgressBody(),
      });
      serverStateBody = state(serviceProgressBody() as Record<string, unknown>);
      const rolledBack = await screen.findByText(
        /The update to 0\.8\.0-preview\.2 was rolled back: the new version exited \(1\)\. The server runs 0\.8\.0-preview\.1/,
        {},
        { timeout: 5_000 },
      );
      expect(rolledBack.className).toContain('settings__update-msg--warning');
      // It stays the rollback once the card stops following the restart:
      // the server's state is read again, not the cached pre-restart one.
      await waitFor(() =>
        expect(
          transportMethods.filter((call) =>
            call.includes('/api/system/core-update/state'),
          ).length,
        ).toBeGreaterThanOrEqual(3),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(
        screen.getByText(/was rolled back: the new version exited \(1\)/)
          .className,
      ).toContain('settings__update-msg--warning');
      expect(screen.queryByText(/is downloaded and verified/)).toBeNull();
      // The outcome re-checked the server rather than trusting the POST:
      // counted at the query (see coreUpdateAttempts), since this harness
      // does not record every native request path.
      await waitFor(() =>
        expect(coreUpdateAttempts(queryClient)).toBeGreaterThan(
          checksBeforeRestart,
        ),
      );
    });

    it('states the address and each version at most once outside a collapsed Details', async () => {
      serverStateBody = () => ({
        supported: true,
        currentVersion: '0.8.0-preview.1',
        availability: null,
        progress: { state: 'idle' },
        downloadPolicy: 'after-24h',
        autoDownloadAt: null,
        applyWhenIdle: null,
      });
      await renderArchive(archiveServiceBody({ stagedUpdates: true }));
      await screen.findByRole('button', { name: 'Download server update' });
      const card = screen
        .getByText('Server · paired-owner')
        .closest('.server-update') as HTMLElement;
      const details = card.querySelector(
        'details.server-update__details',
      ) as HTMLDetailsElement;
      expect(details.open).toBe(false);
      expect(details.querySelector('summary')?.textContent).toBe('Details');
      // Identity, channel and the method explanation are folded away.
      for (const folded of [
        `Address: ${PAIRED_ORIGIN}`,
        /Update channel: preview/,
        /signed release manifest/,
      ]) {
        expect(inDetails(screen.getByText(folded))).toBe(true);
      }
      const visible = card.cloneNode(true) as HTMLElement;
      for (const node of visible.querySelectorAll('details')) node.remove();
      const count = (needle: string) =>
        visible.textContent?.split(needle).length ?? 1;
      const host = new URL(PAIRED_ORIGIN).hostname;
      expect(count(host) - 1).toBeLessThanOrEqual(1);
      expect(count('0.8.0-preview.1') - 1).toBe(1);
      expect(count('0.8.0-preview.2') - 1).toBe(1);
      expect(badgeText()).toBe('Update available');
      // One primary action.
      expect(card.querySelectorAll('.button--primary')).toHaveLength(1);
    });

    it('an archive no launcher runs keeps "Manage updates on that host." and shows no source disclosure', async () => {
      await renderArchive(
        archiveServiceBody({
          installKind: 'archive',
          applyMethod: 'station-upgrade',
          serviceUpdate: undefined,
          selfUpdateUnavailableReason:
            'this server is not run by the Station service\'s launcher, so it cannot update itself; update it on the host with "station upgrade"',
        }),
      );
      expect(
        await screen.findByText(
          /Server update cannot be applied from here: this server is not run by/,
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /Update server/ }),
      ).toBeNull();
      expect(screen.getByText('Manage updates on that host.')).toBeTruthy();
      expect(screen.queryByText('Source installation details')).toBeNull();
      expect(
        screen.queryByText(/Source update cannot be applied here/),
      ).toBeNull();
    });
  });

  it('routes a verified managed sidecar to desktop updates without a source probe', async () => {
    const invoke = vi.fn().mockResolvedValue({
      sequence: 1,
      state: 'idle',
      policy: 'disabled',
      supported: true,
      current: null,
      version: null,
      turns: null,
      error: null,
    });
    vi.doMock('../platform/native/tauriInvoke', () => ({
      invokeTauri: invoke,
      listenTauri: async () => () => {},
    }));
    try {
      await renderHarness({
        bundledStatus: sidecarStatus({ managedHost: true }),
        identity: DEFAULT_IDENTITY,
      });
      await waitConnected();
      expect(
        await screen.findByRole('combobox', { name: /Local server updates/ }),
      ).toBeTruthy();
      expect(invoke).toHaveBeenCalledWith('managed_host_update', {
        action: 'status',
      });
      expect(screen.queryByText(/Built-in server/)).toBeNull();
      expect(transportCalls.filter(isCoreUpdateCall)).toHaveLength(0);
    } finally {
      vi.doUnmock('../platform/native/tauriInvoke');
    }
  });

  it('renders the built-in copy for an established embedded sidecar and never requests the source check', async () => {
    await renderHarness({
      bundledStatus: sidecarStatus(),
      identity: () =>
        identityResponseFor({ instanceId: 'desktop-sidecar-stable' }),
    });
    await waitConnected();
    expect(
      await screen.findByText(
        'Built-in server — updated with this desktop app.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Use Desktop app updates/)).toBeNull();
    expect(screen.queryByText(/provenance/i)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      transportCalls.filter((url) => url.includes('/api/system/core-update')),
    ).toHaveLength(0);
    expect(screen.queryByText('Server policy fixture')).toBeNull();
    expect(rendererCalls.some((url) => url.includes('core-update'))).toBe(
      false,
    );
    expect(
      identityCalls.some(({ url }) => url.includes('/api/system/identity')),
    ).toBe(true);
  });

  it('renders the established installed service even while the native phase reads stopped', async () => {
    await renderHarness({
      store: SERVICE_STORE,
      bundledStatus: sidecarStatus({
        ownership: 'service',
        phase: 'stopped',
        instanceId: 'svc-instance-1',
        generation: null,
        bootId: null,
      }),
      identity: () =>
        identityResponseFor({ instanceId: 'svc-instance-1', bootId: 'b2' }),
    });
    await waitConnected();
    await waitIdentitySettled();
    const installed = await screen.findByText(
      'Installed service on this Mac. It is updated separately from the desktop app.',
    );
    expect(inDetails(installed)).toBe(true);
    expect(screen.queryByText('Stopped')).toBeNull();
    // The ordinary source check is mounted and auto-checks once settled.
    await waitFor(() =>
      expect(
        transportCalls.some((url) => url.includes('/api/system/core-update')),
      ).toBe(true),
    );
  });

  it('renders the paired-server presentation for an authenticated server outside a local-owner match', async () => {
    await renderHarness({
      store: PAIRED_STORE,
      profileOverrides: { supervisesBundledServer: false },
      identity: () =>
        identityResponseFor({
          instanceId: 'remote-instance',
          bootId: 'remote-boot',
          devicePresentation: {
            deviceClass: 'paired',
            hostName: 'Office host',
          },
        }),
    });
    await waitConnected();
    await waitIdentitySettled();
    const scope = await screen.findByText(
      'Updates apply to the server at this address and affect its connected clients.',
    );
    // The action line stays visible; where the server is folds into Details.
    expect(inDetails(screen.getByText('Manage updates on that host.'))).toBe(
      false,
    );
    expect(inDetails(scope)).toBe(true);
    expect(screen.getByText('Server · paired-owner')).toBeTruthy();
    expect(inDetails(screen.getByText(`Address: ${PAIRED_ORIGIN}`))).toBe(true);
    await waitFor(() =>
      expect(
        transportCalls.some((url) => url.includes('/api/system/core-update')),
      ).toBe(true),
    );
  });

  it('a status naming its install kind replaces the unresolved "method unknown" line (#2675 D3)', async () => {
    await renderHarness({
      developerTools: true,
      store: PAIRED_STORE,
      bundledStatus: null,
      profileOverrides: { supervisesBundledServer: true },
      identity: () =>
        identityResponseFor({
          instanceId: 'remote-instance',
          bootId: 'remote-boot',
        }),
      coreUpdate: () => ({
        installKind: 'archive-service',
        applyMethod: 'service-update',
        channel: 'preview',
        currentVersion: '0.8.0-preview.1',
        latestVersion: '0.8.0-preview.2',
        releaseCheck: 'verified',
        updateAvailable: true,
        serverIdentity: {
          instanceId: 'remote-instance',
          bootId: 'remote-boot',
          sha: SHA,
        },
        provenanceIssue: null,
        technicalDetail: null,
        selfUpdateUnavailableReason: null,
        serviceUpdate: { state: 'idle' },
      }),
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(
      await screen.findByText('Server update method unknown.'),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Check for server updates' }),
    );
    await waitFor(() => expect(badgeText()).toBe('Update available'));
    expect(screen.queryByText('Server update method unknown.')).toBeNull();
    expect(screen.queryByText('Source installation details')).toBeNull();
  });

  it('resolves unresolved when the desktop supervises nothing though identity answers', async () => {
    await renderHarness({
      store: PAIRED_STORE,
      bundledStatus: null,
      profileOverrides: { supervisesBundledServer: true },
      identity: () =>
        identityResponseFor({
          instanceId: 'remote-instance',
          bootId: 'remote-boot',
        }),
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(
      await screen.findByText('Server update method unknown.'),
    ).toBeTruthy();
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
  });

  it.each([
    {
      name: 'omitted native boot id',
      status: sidecarStatus({ bootId: null }),
      identity: identityResponseFor(),
    },
    {
      name: 'wrong native boot id',
      status: sidecarStatus({ bootId: 'boot-2' }),
      identity: identityResponseFor(),
    },
    {
      name: 'answering instance is not the native owner',
      status: sidecarStatus(),
      identity: identityResponseFor({ instanceId: 'other-instance' }),
    },
    {
      name: 'same port with a different instance',
      status: sidecarStatus({ instanceId: 'desktop-sidecar-other' }),
      identity: identityResponseFor(),
    },
  ])('resolves unresolved for $name', async ({ status, identity }) => {
    await renderHarness({
      bundledStatus: status,
      identity: () => identity,
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(
      await screen.findByText('Server update method unknown.'),
    ).toBeTruthy();
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
    expect(screen.queryByText(/Installed service on this Mac\./)).toBeNull();
  });

  it('keeps an unbound persisted connection unresolved without authenticated transport', async () => {
    const { queryClient } = await renderHarness({
      store: SERVICE_STORE,
      authorize: false,
      bundledStatus: sidecarStatus({
        ownership: 'service',
        phase: 'stopped',
        instanceId: 'svc-instance-1',
        generation: null,
        bootId: null,
      }),
      identity: () =>
        identityResponseFor({ instanceId: 'svc-instance-1', bootId: 'b2' }),
    });
    await waitFor(() => expect(health?.status).toBe('error'));
    expect(context?.kind).toBe('unresolved');
    expect(context?.identityReady).toBe(false);
    expect(
      await screen.findByText(
        'Connected server unavailable. Reconnect to check its update status.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Installed service on this Mac\./)).toBeNull();
    expect(identityCalls).toHaveLength(0);
    expect(coreUpdateAttempts(queryClient)).toBe(0);
  });

  it('resolves unresolved and keeps the card silent about method when identity is incomplete', async () => {
    const { queryClient } = await renderHarness({
      bundledStatus: sidecarStatus(),
      identity: () => ({ instanceId: 'desktop-sidecar-stable' }),
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(
      await screen.findByText('Server update method unknown.'),
    ).toBeTruthy();
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
    // Incomplete identity is not ready: wait out a late automatic check.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(coreUpdateAttempts(queryClient)).toBe(0);
  });

  it('keeps the source check off when the identity request fails for an established-shaped sidecar', async () => {
    const { queryClient } = await renderHarness({
      bundledStatus: sidecarStatus(),
      identityFailure: 503,
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(
      await screen.findByText('Server update method unknown.'),
    ).toBeTruthy();
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
    // An identity error is settled but not ready: the automatic source check
    // must stay off against a server the correlation could not name.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(coreUpdateAttempts(queryClient)).toBe(0);
  });

  it.each([
    { name: 'fails', identityFailure: 503, identity: undefined },
    {
      name: 'is incomplete',
      identityFailure: undefined,
      identity: () => ({ instanceId: 'remote-instance' }),
    },
  ])(
    'keeps the source check off for a resolved paired server when identity $name',
    async ({ identityFailure: failure, identity }) => {
      // A paired connection claims no native owner and has no pending native
      // observation, so identity success is the only conjunct holding the
      // automatic check here.
      const { queryClient } = await renderHarness({
        store: PAIRED_STORE,
        profileOverrides: { supervisesBundledServer: false },
        identityFailure: failure,
        identity,
        probeIdentity: () =>
          identityResponseFor({
            instanceId: 'remote-instance',
            bootId: 'remote-boot',
          }),
      });
      await waitConnected();
      await waitIdentitySettled();
      expect(context?.identityReady).toBe(false);
      expect(context?.claimedOwnerUnresolved).toBe(false);
      expect(context?.nativeObservationPending).toBe(false);
      expect(context?.reachability).toBe('connected');
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(coreUpdateAttempts(queryClient)).toBe(0);
      expect(
        transportCalls.filter((url) => url.includes('/api/system/core-update')),
      ).toHaveLength(0);
    },
  );

  it('holds the source check until the native observation arrives, then renders the built-in copy', async () => {
    // Mount with a saved local owner already answering (identity settles)
    // while the supervising desktop's native snapshot is still pending: the
    // real snapshot arrives through an async subscription after mount.
    const { rerender } = await renderHarness({
      store: SERVICE_STORE_WITH_SIDECAR_OWNER,
      identity: () =>
        identityResponseFor({ instanceId: 'desktop-sidecar-stable' }),
      bundledStatus: null,
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(context?.identityReady).toBe(true);
    expect(context?.nativeObservationPending).toBe(true);
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
    expect(
      transportCalls.filter((url) => url.includes('/api/system/core-update')),
    ).toHaveLength(0);

    // The subscription delivers after identity has settled.
    native.bundledStatus = sidecarStatus();
    rerender();
    expect(
      await screen.findByText(
        'Built-in server — updated with this desktop app.',
      ),
    ).toBeTruthy();
    expect(
      transportCalls.filter((url) => url.includes('/api/system/core-update')),
    ).toHaveLength(0);
  });

  it('does not render the built-in copy while the observed sidecar is only starting, and holds the source check', async () => {
    await renderHarness({
      bundledStatus: sidecarStatus({ phase: 'starting' }),
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(
      await screen.findByText('Server update method unknown.'),
    ).toBeTruthy();
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
    // The selection claims the observed owner and correlation has not
    // established it: the automatic source check stays off.
    expect(context?.claimedOwnerUnresolved).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      transportCalls.filter((url) => url.includes('/api/system/core-update')),
    ).toHaveLength(0);
  });

  it('holds the check for a claimed-but-unestablished owner and keeps it on for a resolved paired server', async () => {
    // Truth table, claimed side: matching owner ids but a wrong boot leaves
    // kind unresolved — the check must not fire at the unnamed server.
    const first = await renderHarness({
      bundledStatus: sidecarStatus({ bootId: 'boot-2' }),
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(context?.claimedOwnerUnresolved).toBe(true);
    expect(
      await screen.findByText('Server update method unknown.'),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      transportCalls.filter((url) => url.includes('/api/system/core-update')),
    ).toHaveLength(0);
    first.view.unmount();

    // Truth table, unclaimed side: a paired connection claims NO native
    // owner, so the hold must not apply — the resolved server keeps its
    // automatic check.
    await renderHarness({
      store: PAIRED_STORE,
      profileOverrides: { supervisesBundledServer: false },
      identity: () =>
        identityResponseFor({
          instanceId: 'remote-instance',
          bootId: 'remote-boot',
          devicePresentation: {
            deviceClass: 'paired',
            hostName: 'Office host',
          },
        }),
    });
    await waitConnected();
    await waitIdentitySettled();
    expect(context?.claimedOwnerUnresolved).toBe(false);
    expect(
      await screen.findByText(/Updates apply to the server at this address/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        transportCalls.some((url) => url.includes('/api/system/core-update')),
      ).toBe(true),
    );
  });

  it('renders a neutral checking line, not the unavailable copy, while the connection is being checked', async () => {
    await renderHarness({
      store: SAME_ORIGIN_STORE,
      queueIdentity: true,
      profileOverrides: { supervisesBundledServer: false },
    });
    // The held probe identity keeps the coordinator in its connecting state.
    expect(await screen.findByText('Checking the connection')).toBeTruthy();
    expect(
      screen.queryByText(
        'Connected server unavailable. Reconnect to check its update status.',
      ),
    ).toBeNull();
    await drainProbeUntilConnected(() =>
      identityResponseFor({
        instanceId: 'instance-a',
        bootId: 'boot-a',
        devicePresentation: { deviceClass: 'paired', hostName: 'Host A' },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText('Checking the connection…')).toBeNull(),
    );
  });

  it('never renders the built-in copy in a browser shell even when identity strings would match', async () => {
    await renderHarness({
      identity: () =>
        identityResponseFor({
          instanceId: 'desktop-sidecar-stable',
          devicePresentation: {
            deviceClass: 'paired',
            hostName: 'Elsewhere',
          },
        }),
      profileOverrides: {
        isTauri: false,
        target: 'web',
        isDesktop: false,
        supervisesBundledServer: false,
      },
    });
    await waitConnected();
    // A browser shell selects connections through browser storage, not the
    // native profile store; point the selected connection at the paired origin.
    await act(async () => {
      connections?.setApiBase(PAIRED_ORIGIN);
    });
    await waitConnected();
    await waitIdentitySettled();
    // Settle on the presentation first so the absence is not read mid-probe.
    expect(
      await screen.findByText(/Updates apply to the server at this address/),
    ).toBeTruthy();
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
  });

  it('never renders the built-in copy on a mobile shell', async () => {
    await renderHarness({
      store: PAIRED_STORE,
      bundledStatus: sidecarStatus(),
      identity: () =>
        identityResponseFor({
          instanceId: 'desktop-sidecar-stable',
          devicePresentation: {
            deviceClass: 'paired',
            hostName: 'Elsewhere',
          },
        }),
      profileOverrides: {
        target: 'android',
        isMobile: true,
        isDesktop: false,
        supervisesBundledServer: false,
      },
    });
    await waitConnected();
    await waitIdentitySettled();
    // Settle on the presentation first so the absence is not read mid-probe.
    expect(
      await screen.findByText(/Updates apply to the server at this address/),
    ).toBeTruthy();
    expect(
      screen.queryByText('Built-in server — updated with this desktop app.'),
    ).toBeNull();
  });

  it('isolates selection A→B→A: a late A response cannot label B nor repopulate any cache', async () => {
    const { queryClient } = await renderHarness({
      store: SAME_ORIGIN_STORE,
      queueIdentity: true,
      profileOverrides: { supervisesBundledServer: false },
    });
    await drainProbeUntilConnected(() =>
      identityResponseFor({
        instanceId: 'instance-a',
        bootId: 'boot-a',
        devicePresentation: { deviceClass: 'paired', hostName: 'Host A' },
      }),
    );
    await waitFor(() => expect(identityQueue.length).toBeGreaterThan(0));
    const heldA = identityQueue.shift();
    expect(heldA?.signal).toBeTruthy();
    const scopeA1 = context?.scopeKey;
    expect(scopeA1).toBeTruthy();
    expect(await findConnectedServer('profile-a')).toBeTruthy();

    await native.repository?.authorizeActiveConnection(
      'station-profile:profile-b',
    );
    await act(async () => {
      await connections?.setActiveConnection('station-profile:profile-b');
    });
    // The superseded request is cancelled and its cache entry removed.
    await waitFor(() => expect(heldA?.signal?.aborted).toBe(true));
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .some((entry) => entry.queryKey[1] === scopeA1),
    ).toBe(false);

    await drainProbeUntilConnected(() =>
      identityResponseFor({
        instanceId: 'instance-b',
        bootId: 'boot-b',
        devicePresentation: { deviceClass: 'paired', hostName: 'Host B' },
      }),
    );
    await waitFor(() => expect(identityQueue.length).toBeGreaterThan(0));
    const heldB = identityQueue.shift();
    await act(async () => {
      heldB?.resolve(
        Response.json(
          identityResponseFor({
            instanceId: 'instance-b',
            bootId: 'boot-b',
            devicePresentation: { deviceClass: 'paired', hostName: 'Host B' },
          }),
        ),
      );
    });
    await waitIdentitySettled();
    expect(await findConnectedServer('profile-b')).toBeTruthy();
    const scopeB = context?.scopeKey;
    expect(scopeB).toBeTruthy();
    expect(scopeB).not.toEqual(scopeA1);
    const bEntry = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey[1] === scopeB);
    expect(
      (bEntry?.state.data as { instanceId?: string } | undefined)?.instanceId,
    ).toBe('instance-b');

    // Releasing the held A response now must not repopulate A's scope.
    await act(async () => {
      heldA?.resolve(
        Response.json(
          identityResponseFor({
            instanceId: 'instance-a',
            bootId: 'boot-a',
            devicePresentation: { deviceClass: 'paired', hostName: 'Host A' },
          }),
        ),
      );
    });
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .some((entry) => entry.queryKey[1] === scopeA1),
    ).toBe(false);

    // A→B→A: a fresh A observation refetches under a new scope.
    await native.repository?.authorizeActiveConnection(
      'station-profile:profile-a',
    );
    await act(async () => {
      await connections?.setActiveConnection('station-profile:profile-a');
    });
    await drainProbeUntilConnected(() =>
      identityResponseFor({
        instanceId: 'instance-a2',
        bootId: 'boot-a2',
        devicePresentation: { deviceClass: 'paired', hostName: 'Host A' },
      }),
    );
    await waitFor(() => expect(identityQueue.length).toBeGreaterThan(0));
    await act(async () => {
      identityQueue.shift()?.resolve(
        Response.json(
          identityResponseFor({
            instanceId: 'instance-a2',
            bootId: 'boot-a2',
            devicePresentation: { deviceClass: 'paired', hostName: 'Host A' },
          }),
        ),
      );
    });
    await waitIdentitySettled();
    const scopeA2 = context?.scopeKey;
    expect(scopeA2).toBeTruthy();
    expect(scopeA2).not.toEqual(scopeA1);
    expect(await findConnectedServer('profile-a')).toBeTruthy();
    const a2Entry = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey[1] === scopeA2);
    expect(
      (a2Entry?.state.data as { instanceId?: string } | undefined)?.instanceId,
    ).toBe('instance-a2');
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .some((entry) => entry.queryKey[1] === scopeA1),
    ).toBe(false);
  });

  describe('source-check facts and the advanced source disclosure (update-ux PR4)', () => {
    /** The exact shape a PR2-era server writes for a missing stamp. */
    const MISSING_STAMP_BODY = () => ({
      installKind: 'unknown',
      updateAvailable: false,
      message:
        'This install carries no update provenance, so updates cannot be checked from here.',
      technicalDetail:
        'no git checkout and no station-nightly-source.json build stamp near /bundle/dist-server',
      provenanceIssue: 'missing',
      serverIdentity: null,
      selfUpdateUnavailableReason: null,
    });

    /** A production writer's stamp, then corrupted — the invalid-stamp shape. */
    const INVALID_STAMP_BODY = () => ({
      installKind: 'unknown',
      updateAvailable: false,
      message: 'This server’s update provenance is invalid.',
      technicalDetail: 'a build stamp exists at /b/x but is malformed',
      provenanceIssue: 'invalid-stamp',
      serverIdentity: null,
      selfUpdateUnavailableReason: null,
    });

    it('a missing stamp and an invalid stamp render distinct refusal copy on the mounted card', async () => {
      await renderHarness({
        store: PAIRED_STORE,
        profileOverrides: { supervisesBundledServer: false },
        identity: () =>
          identityResponseFor({
            instanceId: 'remote-instance',
            bootId: 'remote-boot',
            devicePresentation: {
              deviceClass: 'paired',
              hostName: 'Office host',
            },
          }),
        coreUpdate: MISSING_STAMP_BODY,
      });
      await waitConnected();
      await waitIdentitySettled();
      expect(
        await screen.findByText(
          'This server has no install record, so Station can’t check for updates. Update it with the method that installed it.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          'This server’s install record is invalid, so Station can’t check for updates. Update it with the method that installed it.',
        ),
      ).toBeNull();
    });

    it('the built-in default suppresses even a corrupted-stamp source result', async () => {
      await renderHarness({
        bundledStatus: sidecarStatus(),
        coreUpdate: INVALID_STAMP_BODY,
      });
      await waitConnected();
      expect(
        await screen.findByText(
          'Built-in server — updated with this desktop app.',
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/provenance/i)).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(
        transportCalls.filter((url) => url.includes('/api/system/core-update')),
      ).toHaveLength(0);
    });

    it('opening the advanced disclosure requests source details only then, and shows the invalid-stamp copy with its technical detail', async () => {
      await renderHarness({
        developerTools: true,
        bundledStatus: sidecarStatus(),
        coreUpdate: INVALID_STAMP_BODY,
      });
      await waitConnected();
      expect(
        await screen.findByText(
          'Built-in server — updated with this desktop app.',
        ),
      ).toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 25));
      // Closed disclosure: no source request has been made at all.
      expect(
        transportCalls.filter((url) => url.includes('/api/system/core-update')),
      ).toHaveLength(0);

      fireEvent.click(screen.getByText('Source installation details'));

      await waitFor(() =>
        expect(
          transportCalls.some((url) => url.includes('/api/system/core-update')),
        ).toBe(true),
      );
      // P4/P5, rendered inside the disclosure from the poisoned result.
      expect(
        await screen.findByText(
          'This server’s install record is invalid, so Station can’t check for updates. Update it with the method that installed it.',
        ),
      ).toBeTruthy();
      // The affected host is named from the correlated identity response.
      expect(
        screen.getByText(/Affected server: desktop-sidecar-stable/),
      ).toBeTruthy();
      fireEvent.click(screen.getByText('Technical details'));
      expect(
        screen.getByText('a build stamp exists at /b/x but is malformed'),
      ).toBeTruthy();
    });

    it.each([false, true])(
      'offers source installation details only with developer tools on (developerTools=%s)',
      async (developerTools) => {
        await renderHarness({
          developerTools,
          store: PAIRED_STORE,
          profileOverrides: { supervisesBundledServer: false },
          identity: () =>
            identityResponseFor({
              instanceId: 'remote-instance',
              bootId: 'remote-boot',
              devicePresentation: {
                deviceClass: 'paired',
                hostName: 'Office host',
              },
            }),
          coreUpdate: MISSING_STAMP_BODY,
        });
        await waitConnected();
        await waitIdentitySettled();
        // The card answered (its own refusal line) before the gate is read.
        expect(
          await screen.findByText(
            'This server has no install record, so Station can’t check for updates. Update it with the method that installed it.',
          ),
        ).toBeTruthy();
        expect(!!screen.queryByText('Source installation details')).toBe(
          developerTools,
        );
      },
    );

    it.each([false, true])(
      'the built-in server offers source installation details only with developer tools on (developerTools=%s)',
      async (developerTools) => {
        await renderHarness({
          developerTools,
          bundledStatus: sidecarStatus(),
          coreUpdate: MISSING_STAMP_BODY,
        });
        await waitConnected();
        expect(
          await screen.findByText(
            'Built-in server — updated with this desktop app.',
          ),
        ).toBeTruthy();
        expect(!!screen.queryByText('Source installation details')).toBe(
          developerTools,
        );
      },
    );

    it('a built-in server with no source record shows no install-record warning in its disclosure', async () => {
      await renderHarness({
        developerTools: true,
        bundledStatus: sidecarStatus(),
        coreUpdate: MISSING_STAMP_BODY,
      });
      await waitConnected();
      expect(
        await screen.findByText(
          'Built-in server — updated with this desktop app.',
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByText('Source installation details'));
      // Shown only once the source answer arrived (the facts render from it).
      expect(
        await screen.findByText(
          'No source checkout is recorded. This server updates with the app.',
        ),
      ).toBeTruthy();
      expect(
        transportCalls.some((url) => url.includes('/api/system/core-update')),
      ).toBe(true);
      expect(screen.queryByText(/no install record/)).toBeNull();
      expect(
        document.querySelector('.settings__update-msg--warning'),
      ).toBeNull();
    });

    /** A nightly bundle whose verified checkout makes the rebuild eligible. */
    const REBUILD_ELIGIBLE_BODY = () => ({
      installKind: 'desktop-bundle',
      applyMethod: 'self-update',
      channel: 'nightly',
      currentHash: 'aaaaaaa',
      remoteHash: 'bbbbbbb',
      updateAvailable: true,
      serverIdentity: {
        instanceId: 'desktop-sidecar-stable',
        bootId: 'boot-1',
        sha: SHA,
      },
      provenanceIssue: null,
      technicalDetail: null,
      selfUpdateUnavailableReason: null,
    });
    it('the disclosure offers the bundle-source rebuild only to an eligible, identity-matching install', async () => {
      await renderHarness({
        developerTools: true,
        bundledStatus: sidecarStatus(),
        coreUpdate: REBUILD_ELIGIBLE_BODY,
      });
      await waitConnected();
      expect(
        await screen.findByText(
          'Built-in server — updated with this desktop app.',
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByText('Source installation details'));
      expect(
        await screen.findByText(
          'Rebuild and reinstall desktop app from source…',
        ),
      ).toBeTruthy();
      const differsLine = screen.getByText(
        'This build differs from the configured source ref. This check does not establish whether an installable release is available.',
      );
      // Same voice pin as the card: a stamp difference is warning-toned and
      // glyph-less, never the success voice.
      expect(differsLine.className).toContain('settings__update-msg--warning');
      expect(differsLine.className).not.toContain(
        'settings__update-msg--success',
      );
      expect(differsLine.querySelector('svg')).toBeNull();
    });

    it('an ineligible install shows the verified refusal reason instead of the rebuild action', async () => {
      await renderHarness({
        developerTools: true,
        bundledStatus: sidecarStatus(),
        coreUpdate: () => ({
          installKind: 'desktop-bundle',
          applyMethod: 'self-update',
          channel: 'nightly',
          currentHash: 'aaaaaaa',
          remoteHash: 'bbbbbbb',
          updateAvailable: true,
          serverIdentity: {
            instanceId: 'desktop-sidecar-stable',
            bootId: 'boot-1',
            sha: SHA,
          },
          provenanceIssue: null,
          technicalDetail: null,
          selfUpdateUnavailableReason: 'source checkout is not verified',
        }),
      });
      await waitConnected();
      expect(
        await screen.findByText(
          'Built-in server — updated with this desktop app.',
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByText('Source installation details'));
      expect(
        await screen.findByText(
          'Source update cannot be applied here: source checkout is not verified.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText('Rebuild and reinstall desktop app from source…'),
      ).toBeNull();
    });

    it('a failed refetch disables the rebuild offer and marks the disclosure facts historical', async () => {
      const { queryClient } = await renderHarness({
        developerTools: true,
        bundledStatus: sidecarStatus(),
        coreUpdate: REBUILD_ELIGIBLE_BODY,
      });
      await waitConnected();
      expect(
        await screen.findByText(
          'Built-in server — updated with this desktop app.',
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByText('Source installation details'));
      expect(
        await screen.findByText(
          'Rebuild and reinstall desktop app from source…',
        ),
      ).toBeTruthy();

      // The SHARED source query refetches (any invalidation does — the
      // disclosure and the ordinary check share one key) and FAILS. The
      // built-in card mounts no re-check button of its own, so the harness
      // drives the same refetch the check button would.
      coreUpdateBody = () => {
        throw new Error('remote gone');
      };
      await act(async () => {
        await queryClient.refetchQueries({
          queryKey: ['core-update-check'],
        });
        // React Query batches the observer notification onto its own
        // scheduler; the macrotask lets the error state reach the component
        // before the assertions read the screen.
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      // The rebuild offer must not stand on facts a failed refetch no longer
      // backs, and the cached result reads as history.
      expect(
        screen.queryByText('Rebuild and reinstall desktop app from source…'),
      ).toBeNull();
      expect(
        screen.getByText(/Last checked .*\. This result may be outdated\./),
      ).toBeTruthy();
      // The failure's real diagnostic stays disclosed inside the card.
      fireEvent.click(screen.getByText('Technical details'));
      expect(screen.getByText('remote gone')).toBeTruthy();
    });
  });
});
