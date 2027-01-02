// @vitest-environment jsdom

import { resolve } from 'node:path';
import {
  availableRunnerSlots,
  type RunnerCapacitySnapshot,
} from '@kontourai/station-contracts/contribution';
import {
  _setApiBase,
  peerCredentialQueries,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { APP_DESTINATION_REGISTRY } from '../../../app-shell/destination-registry';
import { resolveViewFromPath } from '../../../app-shell/routing';
import { openUpdates } from '../../../components/updates/updatesEvents';
import { setStreamConnectionState } from '../../../hooks/orchestration/streamConnectionState';
import { setEvidenceSource } from '../../../lib/confirmed-writes/station-evidence';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';
import { StationNav } from '../StationNav';
import { StationPage } from '../StationPage';

const checkedAt = Date.now();
const remoteVps = {
  environmentId: 'off',
  apiBase: 'http://127.0.0.1:17661',
  updatedAt: 12,
};

const state = vi.hoisted(() => ({
  extraProfiles: 0,
  duplicateName: false,
  enabled: false,
  catalogPending: false,
  operator: true,
  reobserve: vi.fn(),
  unverified: false,
  scopes: [] as string[],
  phone: false,
  health: 'connected',
  offlinePeer: 'unreachable',
  tunnelPhase: 'connected',
  navigate: vi.fn(),
  peerFetch: vi.fn(),
  canReview: false,
  capacity: vi.fn(),
  offer: vi.fn(),
  models: vi.fn(),
  posture: vi.fn(),
  status: vi.fn(),
  mobile: vi.fn(),
  checkPeer: vi.fn(),
  peerLoad: vi.fn(),
  openDevice: vi.fn(),
  openBrowser: vi.fn(),
  scope: {
    apiBase: 'http://localhost:4567',
    authorityKey: 'owner',
    isCurrent: () => true,
  },
}));

vi.mock('@kontourai/station-connect', async (original) => ({
  ...(await original<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    connections: [
      { id: 'current', name: 'Current alias' },
      ...Array.from({ length: state.extraProfiles }, (_, i) => ({
        id: `extra-${i}`,
        name: `Spare ${i}`,
        url: `https://spare-${i}.example.test`,
        credentialState: 'required',
        endpoints: [],
      })),
      {
        id: 'other',
        name: 'Saved notebook',
        environmentId: 'saved-id',
        lastSuccessAt: checkedAt - 120_000,
        url: 'https://lab.example.test',
        credentialState: 'saved',
        endpoints: [],
        accessMethods: [{ id: 'http', kind: 'direct-http' }],
        selectedAccessMethodId: 'http',
      },
      {
        id: 'also-peer',
        name: state.duplicateName ? 'Saved notebook' : 'Studio alias',
        environmentId: state.duplicateName ? 'station-b904cd56' : 'peer',
        url: 'http://192.168.0.10',
        credentialState: 'saved',
        selectedEndpointId: 'lan',
        endpoints: [
          { id: 'lan', url: 'http://192.168.0.10', kind: 'manual' },
          { id: 'vpn', url: 'https://studio.example.ts.net', kind: 'manual' },
        ],
        accessMethods: [{ id: 'http', kind: 'direct-http' }],
        selectedAccessMethodId: 'http',
      },
      {
        id: 'removed',
        name: 'Old office',
        credentialState: 'required',
        url: 'https://old.example.test',
        endpoints: [],
      },
    ],
    activeConnection: { id: 'current', endpoints: [] },
  }),
  useConnectionStatus: () => ({ status: state.health }),
}));
vi.mock('@kontourai/station-sdk', async (original) => {
  const sdk = await original<typeof import('@kontourai/station-sdk')>();
  const sessions = [{ hasActiveTurn: true, status: 'running' }];
  return {
    ...sdk,
    useFeaturePreviewsQuery: () => ({
      data: state.catalogPending
        ? undefined
        : [{ id: 'station-fleet-dashboard', enabled: state.enabled }],
    }),
    useSystemStatusForApiBaseQuery: state.status,
    usePairedDevicesQuery: () =>
      result([
        { id: 'phone', kind: 'device', name: 'Phone', revokedAt: null },
        {
          id: 'remote',
          kind: 'delegation',
          name: 'Office notebook',
          revokedAt: null,
          scope: 'orchestration:operate',
          effectiveScope: 'orchestration:read',
        },
        {
          id: 'approved',
          kind: 'delegation',
          name: 'Workshop',
          revokedAt: null,
          scope: 'orchestration:operate',
        },
        {
          id: 'revoked',
          kind: 'delegation',
          name: 'Retired sender',
          revokedAt: 42,
        },
        {
          id: 'suspended',
          kind: 'delegation',
          name: 'Suspended sender',
          revokedAt: null,
          suspended: {},
        },
      ]),
    useStationPeopleQuery: () => result([]),
    useOrchestrationSessionsQuery: () =>
      result([
        ...sessions,
        { hasActiveTurn: false, status: 'running' },
        {
          hasActiveTurn: true,
          status: 'running',
          delegation: { environmentKind: 'peer' },
        },
      ]),
    useTasksQuery: () =>
      result([{ status: 'in_progress' }, { status: 'review' }]),
    useRunsQuery: () =>
      result([
        { source: 'schedule', status: 'running' },
        { source: 'schedule', status: 'completed' },
        { source: 'invoke', status: 'running' },
      ]),
    useWorkloadBudgetsQuery: () =>
      result({ enforcement: { platform: 'darwin' } }),
    useSshEnvironmentsQuery: () =>
      result([
        {
          profile: {
            id: 'ssh-profile',
            name: 'SSH runner',
            environmentId: 'tunnel',
          },
          state: { phase: state.tunnelPhase },
        },
      ]),
    useRemoteSessionsQuery: () =>
      result({
        environments: [
          {
            environmentId: 'ssh-profile',
            sessions: [...sessions, { hasActiveTurn: true, status: 'running' }],
          },
        ],
      }),
  };
});
vi.mock('@kontourai/station-sdk/resource-posture', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-sdk/resource-posture')
  >()),
  useResourcePostureForApiBaseQuery: state.posture,
}));
vi.mock('@kontourai/station-sdk/mobile-devices-query', () => ({
  useMobileDeviceInventoryQuery: state.mobile,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: state.scope.apiBase }),
  useHostRequestAuthorityScope: () => state.scope,
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    reobserve: state.reobserve,
    observation: state.unverified
      ? null
      : {
          environmentId: 'this',
          grant: state.operator
            ? { kind: 'operator' }
            : { kind: 'device', grantedScopes: state.scopes },
        },
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock('../../../contexts/useOpenInRegion', () => ({
  useOpenBrowserSessionInRegion: () => state.openBrowser,
}));
vi.mock('../../../contexts/useOpenDeviceInRegion', () => ({
  useOpenDeviceInRegion: () => state.openDevice,
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => 'Studio Mac',
}));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => state.phone,
}));
vi.mock('../../../components/page-frame', () => ({
  PageFrameActions: () => null,
  PageHeaderScope: ({ children }: { children: React.ReactNode }) => children,
  PageEyebrowTrail: () => null,
  usePageHeader: () => undefined,
}));
vi.mock('../StationDetails', () => ({ StationDetails: () => null }));
vi.mock('../StationIdentityLine', () => ({ StationIdentityLine: () => null }));
vi.mock('../StationSaved', () => ({ StationSaved: () => null }));
vi.mock('../StationDevices', () => ({
  StationDevices: () => (
    <section aria-label="Devices with access">Paired phone</section>
  ),
}));

function result<T>(data: T, dataUpdatedAt = Date.now()) {
  return { data, isSuccess: true, dataUpdatedAt };
}

function renderRoute(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const route = (path: string) => {
    const view = resolveViewFromPath(path);
    if (view.type !== 'station') throw new Error('Expected Station route');
    return (
      <QueryClientProvider client={client}>
        {!state.phone && <StationNav section={view.section} />}
        <StationPage section={view.section} onOpenUpdates={openUpdates} />
      </QueryClientProvider>
    );
  };
  const view = render(route(path));
  return { ...view, client, go: (path: string) => view.rerender(route(path)) };
}

beforeEach(() => {
  vi.clearAllMocks();
  consumePendingConnectionsModal();
  state.extraProfiles = 0;
  state.duplicateName = false;
  state.enabled = false;
  state.catalogPending = false;
  state.operator = true;
  state.canReview = false;
  state.unverified = false;
  state.scopes = [];
  state.phone = false;
  state.health = 'connected';
  state.offlinePeer = 'unreachable';
  state.tunnelPhase = 'connected';
  _setApiBase(state.scope.apiBase);
  state.scope.authorityKey = 'owner';
  setClientCredentialResolver(() => ({
    origin: state.scope.apiBase,
    requestAuthority: { ...state.scope },
  }));
  state.openDevice.mockReturnValue({ ok: true });
  state.openBrowser.mockReturnValue({ ok: true });
  state.status.mockReturnValue(
    result({
      externalEngines: [{ engineId: 'codex', ready: true }],
      providers: { configuredChatReady: false },
    }),
  );
  state.mobile.mockReturnValue(
    result({
      state: 'partial',
      devices: [
        {
          hostId: 'local',
          name: 'iPhone simulator',
          booted: true,
          platform: 'ios',
          deviceId: 'ios',
        },
        {
          hostId: 'local',
          name: 'Stopped simulator',
          booted: false,
          platform: 'android',
          deviceId: 'android',
        },
      ],
    }),
  );
  state.peerFetch.mockImplementation(async () => {
    if (!state.operator && !state.scopes.includes('access:manage'))
      return peerForbidden();
    return Response.json({
      success: true,
      data: [
        {
          environmentId: 'peer',
          updatedAt: 7,
          label: 'Linux Studio',
          apiBase: 'https://studio.example.ts.net',
          scope: 'orchestration:read orchestration:operate inference:invoke',
          readiness: {
            status: 'online',
            checkedAt: Date.now(),
            software: {
              version: '1.2.3',
              portableExecutionOffers: true,
              delegationAttemptClaims: true,
            },
          },
        },
        {
          ...remoteVps,
          label: 'Remote VPS',
          scope: 'orchestration:read',
          readiness: {
            status: state.offlinePeer,
            checkedAt:
              state.offlinePeer === 'online' ? checkedAt : checkedAt - 60_000,
          },
        },
        {
          environmentId: 'tunnel',
          label: 'Duplicate SSH peer',
          apiBase: 'http://10.0.0.4:3141',
          scope: 'orchestration:read',
          readiness: { status: 'online' },
        },
      ],
    });
  });
  state.peerLoad.mockImplementation(async () =>
    Response.json({ success: true, data: { state: 'not-shared' } }),
  );
  let current = capacity();
  state.capacity.mockImplementation(async (init: RequestInit) => {
    if (init.method === 'PUT') {
      const { maxConcurrent, draining } = JSON.parse(String(init.body));
      current = {
        ...current,
        maxConcurrent,
        draining,
        available: availableRunnerSlots(
          { maxConcurrent, draining },
          current.active,
        ),
        revision: current.revision + 1,
      };
    }
    return Response.json({ success: true, data: current });
  });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === `${state.scope.apiBase}/api/project-contributions/offer`) {
      state.offer();
      return Response.json({ success: true, data: { canManage: true } });
    }
    if (url === `${state.scope.apiBase}/api/connections/model-inventory`) {
      state.models();
      return Response.json({
        success: true,
        data: { participation: 'disabled' },
      });
    }
    if (url === `${state.scope.apiBase}/api/project-contributions/capacity`)
      return state.capacity(init);
    if (url === `${state.scope.apiBase}/api/attention`) {
      return Response.json({
        success: true,
        data: { items: [], pendingCount: 0 },
      });
    }
    if (url === `${state.scope.apiBase}/api/environments/peers/enrollments`) {
      return Response.json({
        success: true,
        data: { canEnroll: state.canReview },
      });
    }
    if (url === `${state.scope.apiBase}/api/environments/peers`) {
      return state.peerFetch();
    }
    if (
      url.startsWith(`${state.scope.apiBase}/api/environments/peers/readiness?`)
    )
      return state.checkPeer(url);
    if (
      url.startsWith(
        `${state.scope.apiBase}/api/environments/peers/machine-load?`,
      )
    )
      return state.peerLoad(url);
    if (url === `${state.scope.apiBase}/api/browser/sessions`)
      return Response.json({
        success: true,
        data: [
          {
            browserSessionId: 'live',
            projectId: 'p1',
            projectSlug: 'demo',
            title: 'Project preview',
            state: 'live',
            surfaceId: 'live-surface',
          },
          {
            browserSessionId: 'closed',
            title: 'Previous preview',
            state: 'ended',
          },
        ],
      });
    throw new Error(`Unexpected request: ${url}`);
  });
  state.posture.mockReturnValue(
    result({
      kind: 'healthy',
      busyPercent: 0,
      resources: {
        memory: { totalBytes: 100, freeBytes: 25 },
        storage: { totalBytes: 1024 ** 4, availableBytes: 128 * 1024 ** 3 },
      },
    }),
  );
});

afterEach(() => {
  setEvidenceSource(undefined);
  setStreamConnectionState(state.scope.apiBase, 'unknown');
  setClientCredentialResolver(undefined);
  _setApiBase('');
  vi.unstubAllGlobals();
});

function capacity(): RunnerCapacitySnapshot {
  return {
    active: 1,
    unresolved: 1,
    observedAt: Date.now(),
    available: 2,
    draining: false,
    maxConcurrent: 3,
    revision: 4,
  };
}

function savedCapacity() {
  const writes = state.capacity.mock.calls.filter(
    ([init]) => init.method === 'PUT',
  );
  expect(writes).toHaveLength(1);
  return JSON.parse(writes[0][0].body);
}

function activateHostDevice() {
  state.operator = false;
  state.scopes = [
    'access:manage',
    'orchestration:read',
    'orchestration:operate',
  ];
  state.canReview = true;
}

test('Station and Fleet skip ineligible reads and recover when the credential changes', async () => {
  state.enabled = true;
  const view = renderRoute('/station');
  await screen.findByText('Check connections, task access and activity.');
  expect(state.offer).not.toHaveBeenCalled();
  view.go('/station/fleet');
  const local = await findThisStation();
  await local.findByRole('button', { name: 'Project preview' });
  expect(state.capacity).not.toHaveBeenCalled();
  expect(state.models).not.toHaveBeenCalled();
  expectHiddenReadings(local, ['Model sharing']);

  activateHostDevice();
  view.go('/station');
  await screen.findByText('Attach a project');
  expect(state.offer).toHaveBeenCalledOnce();
  view.go('/station/fleet');
  const host = await findThisStation();
  await host.findByText('Manage capacity');
  expect(state.models).not.toHaveBeenCalled();
  expectHiddenReadings(host, ['Live browser sessions', 'Model sharing']);
  state.scopes.push('inference:invoke');
  view.go('/station/fleet');
  await host.findByText('Off');
  expect(state.models).toHaveBeenCalledOnce();
  state.scopes.pop();
  view.go('/station/fleet');
  expectHiddenReadings(host, ['Model sharing']);
});

test('Fleet displays busy slots and saves a reversible pause with the reviewed revision', async () => {
  activateHostDevice();
  state.enabled = true;
  renderRoute('/station/fleet');
  fireEvent.click(await screen.findByText('Manage capacity'));
  expect(screen.getByText('1 of 3 active')).toBeTruthy();
  expect(screen.getByText(/1 awaiting confirmation/)).toBeTruthy();
  const accept = screen.getByRole('switch', {
    name: /Accept new tasks and replies/,
  });
  expect(accept.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(accept);
  expect(accept.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByText('Save capacity'));
  await screen.findByText(/Paused. Current work can finish/);
  expect(savedCapacity()).toEqual({
    maxConcurrent: 3,
    draining: true,
    expectedRevision: 4,
  });
});

test('only clearing a capacity limit can remove it, even after an incomplete number', async () => {
  activateHostDevice();
  state.enabled = true;
  renderRoute('/station/fleet');
  fireEvent.click(await screen.findByText('Manage capacity'));
  const input = screen.getByLabelText('Simultaneous tasks');
  const save = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Save capacity',
  });
  for (const value of ['2e', '-', ' ', '3.5', '1e2', '0', '257']) {
    fireEvent.change(input, { target: { value } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(save.disabled).toBe(true);
  }
  fireEvent.change(input, { target: { value: '' } });
  expect(input.getAttribute('aria-invalid')).toBe('false');
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await screen.findByText('No task limit set.');
  expect(savedCapacity()).toEqual({
    maxConcurrent: null,
    draining: false,
    expectedRevision: 4,
  });
});

test('a quick capacity save keeps the hint visible without flashing Saving', async () => {
  activateHostDevice();
  state.enabled = true;
  let finish = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  state.capacity.mockImplementation(async (init: RequestInit) => {
    if (init.method === 'PUT') await pending;
    return Response.json({
      success: true,
      data:
        init.method === 'PUT'
          ? { ...capacity(), revision: 5, maxConcurrent: 8, available: 7 }
          : capacity(),
    });
  });
  renderRoute('/station/fleet');
  fireEvent.click(await screen.findByText('Manage capacity'));
  fireEvent.change(screen.getByLabelText('Simultaneous tasks'), {
    target: { value: '8' },
  });
  fireEvent.click(screen.getByText('Save capacity'));
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(savedCapacity().expectedRevision).toBe(4);
    expect(screen.queryByText('Saving…')).toBeNull();
    expect(
      screen.getByText(/Leave blank for no task limit/).closest('[inert]'),
    ).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Save capacity' })
        .disabled,
    ).toBe(true);
  } finally {
    finish();
  }
  await screen.findByText('Capacity saved.');
});

test.each([true, false])(
  'a lost capacity answer across restart changes the limit once (saved before restart: %s)',
  async (landed) => {
    activateHostDevice();
    state.enabled = true;
    const { apiBase } = state.scope;
    setStreamConnectionState(apiBase, 'caught-up');
    const readBootId = vi.fn(async () => 'after');
    setEvidenceSource({
      apiBase,
      lastBoot: () => ({ id: 'before', at: Date.now() }),
      readBootId,
    });
    let current = capacity();
    const requests: unknown[] = [];
    let effects = 0;
    let restarted = false;
    state.capacity.mockImplementation(async (init: RequestInit) => {
      if (init.method === 'PUT') {
        const change = JSON.parse(String(init.body));
        requests.push(change);
        if (change.expectedRevision !== current.revision)
          return Response.json({ success: false }, { status: 409 });
        if (landed || restarted) {
          effects++;
          current = {
            ...current,
            revision: current.revision + 1,
            maxConcurrent: change.maxConcurrent,
            available: change.maxConcurrent - current.active,
          };
        }
        if (!restarted) {
          restarted = true;
          throw new TypeError('Connection lost');
        }
      }
      return Response.json({ success: true, data: current });
    });
    renderRoute('/station/fleet');
    fireEvent.click(await screen.findByText('Manage capacity'));
    fireEvent.change(screen.getByLabelText('Simultaneous tasks'), {
      target: { value: '8' },
    });
    fireEvent.click(screen.getByText('Save capacity'));
    await screen.findByText('Capacity saved.');
    await screen.findByText('1 of 8 active');
    const edit = { maxConcurrent: 8, draining: false, expectedRevision: 4 };
    expect(requests).toEqual(landed ? [edit] : [edit, edit]);
    expect(effects).toBe(1);
    if (!landed) expect(readBootId).toHaveBeenCalled();
  },
);

test('a stale read after restart resends the original revision and changes capacity only once', async () => {
  activateHostDevice();
  state.enabled = true;
  const { apiBase } = state.scope;
  setStreamConnectionState(apiBase, 'caught-up');
  const readBootId = vi.fn(async () => 'after');
  setEvidenceSource({
    apiBase,
    lastBoot: () => ({ id: 'before', at: Date.now() }),
    readBootId,
  });
  const old = capacity();
  let current = old;
  let effects = 0;
  const requests: unknown[] = [];
  state.capacity.mockImplementation(async (init: RequestInit) => {
    if (init.method === 'PUT') {
      const edit = JSON.parse(String(init.body));
      requests.push(edit);
      if (edit.expectedRevision !== current.revision)
        return Response.json({ success: false }, { status: 409 });
      effects++;
      current = {
        ...current,
        revision: current.revision + 1,
        maxConcurrent: edit.maxConcurrent,
        available: edit.maxConcurrent - current.active,
      };
      throw new TypeError('Lost reply');
    }
    // The first reads after restart lag the durable revision.
    return Response.json({
      success: true,
      data: requests.length < 2 ? old : current,
    });
  });
  renderRoute('/station/fleet');
  fireEvent.click(await screen.findByText('Manage capacity'));
  fireEvent.change(screen.getByLabelText('Simultaneous tasks'), {
    target: { value: '8' },
  });
  fireEvent.click(screen.getByText('Save capacity'));
  await screen.findByText('Capacity saved.');
  await screen.findByText('1 of 8 active');
  const edit = { maxConcurrent: 8, draining: false, expectedRevision: 4 };
  expect(readBootId).toHaveBeenCalled();
  expect(requests).toEqual([edit, edit]);
  expect(effects).toBe(1);
  expect(current.revision).toBe(5);
});

test('a concurrent capacity edit keeps the draft and requires reloading before another write', async () => {
  activateHostDevice();
  state.enabled = true;
  let current = capacity();
  state.capacity.mockImplementation(async (init: RequestInit) => {
    if (init.method === 'PUT') {
      current = { ...current, revision: 5, draining: true, available: 0 };
      return Response.json({ success: false }, { status: 409 });
    }
    return Response.json({ success: true, data: current });
  });
  renderRoute('/station/fleet');
  fireEvent.click(await screen.findByText('Manage capacity'));
  fireEvent.change(screen.getByLabelText('Simultaneous tasks'), {
    target: { value: '8' },
  });
  fireEvent.click(screen.getByText('Save capacity'));
  await screen.findByText('Load current settings');
  expect(
    screen.getByText('Settings changed elsewhere.').closest('[role="status"]'),
  ).toBeTruthy();
  expect(savedCapacity().expectedRevision).toBe(4);
  expect(screen.getByDisplayValue('8')).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: 'Save capacity' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByText('Load current settings'));
  expect(screen.getByDisplayValue('3')).toBeTruthy();
});

function peerForbidden() {
  return Response.json(
    { success: false, error: 'Insufficient scope' },
    { status: 403 },
  );
}

async function findThisStation() {
  return within(await screen.findByRole('article', { name: 'Studio Mac' }));
}

function expectHiddenReadings(
  card: ReturnType<typeof within>,
  terms: readonly string[],
) {
  for (const term of terms) expect(card.queryByText(term)).toBeNull();
}

test('a direct Fleet URL waits for the preview catalog and replaces the route when disabled', () => {
  state.catalogPending = true;
  const view = renderRoute('/station/fleet');
  expect(
    screen.getByRole('status', { name: 'Loading Station Fleet' }),
  ).toBeTruthy();
  expect(screen.queryByText('Connect a device')).toBeNull();
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.posture).not.toHaveBeenCalled();
  expect(
    screen.getByRole('link', { name: 'Overview' }).hasAttribute('aria-current'),
  ).toBe(false);

  state.catalogPending = false;
  view.go('/station/fleet');
  expect(state.navigate).toHaveBeenCalledWith('/station', undefined, {
    replace: true,
  });
  view.go('/station');
  expect(
    screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current'),
  ).toBe('page');
  expect(screen.queryByRole('link', { name: 'Fleet' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Execution hosts' })).toBeNull();
  expect(
    within(screen.getByRole('navigation', { name: 'Station' })).getByRole(
      'link',
      { name: /Devices with access/ },
    ),
  ).toBeTruthy();
  expect(state.posture).not.toHaveBeenCalled();
  expect(
    APP_DESTINATION_REGISTRY.getPalette().some(
      ({ id }) => id === 'station-fleet',
    ),
  ).toBe(false);

  state.phone = true;
  view.go('/station');
  expect(screen.queryByRole('link', { name: 'Fleet' })).toBeNull();
  expect(
    screen.getByRole('link', { name: /Devices with access/ }),
  ).toBeTruthy();
});

test.each(['/station/other-stations', '/station/fleet'])(
  '%s opens task setup for the current Station without asking for device access',
  async (path) => {
    state.enabled = path === '/station/fleet';
    state.phone = true;
    state.peerFetch.mockImplementation(async () =>
      Response.json({ success: true, data: [] }),
    );
    renderRoute(path);
    const connect = await screen.findByRole('button', {
      name: 'Connect for tasks',
      description: 'Studio Mac to Another Station',
    });
    const setup = within(screen.getByRole('region', { name: 'Add Station' }));
    expect(setup.getByText('This device')).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Open another Station' })
        .getAttribute('href'),
    ).toBe('/station/saved');
    expect(consumePendingConnectionsModal()).toBeNull();
    fireEvent.click(connect);
    expect(consumePendingConnectionsModal()).toEqual({
      mode: 'connect-station',
      peerOnly: true,
    });
    expect(state.navigate).not.toHaveBeenCalled();
  },
);

test('Other Stations shows task permission independently of a responding address', async () => {
  state.phone = true;
  state.offlinePeer = 'online';
  renderRoute('/station/other-stations');
  await screen.findByText('Linux Studio');
  expect(screen.getAllByText(/Online/)).toHaveLength(3);
  expect(screen.getAllByText('Read-only')).toHaveLength(2);
  expect(screen.getAllByText('Task access saved')).toHaveLength(1);
  expect(screen.queryByText('Task access granted')).toBeNull();
  expect(screen.queryByText('Can send work')).toBeNull();
});

test('Other Stations retires a cached Online badge while a refresh is pending', async () => {
  const view = renderRoute('/station/other-stations');
  await screen.findByText('Linux Studio');
  expect(screen.getAllByText('Online').length).toBeGreaterThan(0);
  const key = peerCredentialQueries.list(state.scope).queryKey;
  state.peerFetch.mockImplementation(() => new Promise(() => {}));
  view.client.setQueryData(key, view.client.getQueryData(key), {
    updatedAt: Date.now() - 60_000,
  });
  void view.client.invalidateQueries({ queryKey: key });
  await screen.findAllByText('Not checked');
  expect(screen.queryByText('Online')).toBeNull();
  expect(screen.getByText('Unreachable')).toBeTruthy();
  await view.client.cancelQueries({ queryKey: key });
});

test('Other Stations explains a changed identity and never assumes an older host is online', async () => {
  state.peerFetch.mockImplementation(async () =>
    Response.json({
      success: true,
      data: [
        {
          environmentId: 'one',
          label: 'Studio',
          apiBase: 'https://studio.test',
          scope: 'inference:invoke',
          readiness: { status: 'unconfirmed', reason: 'identity-mismatch' },
        },
        {
          environmentId: 'two',
          label: 'Older',
          apiBase: 'https://older.test',
          scope: 'orchestration:operate',
        },
      ],
    }),
  );
  state.enabled = true;
  const view = renderRoute('/station/other-stations');
  await screen.findByText(/a different Station answers/);
  expect(screen.getByText('Not checked')).toBeTruthy();
  expect(screen.getByText('No task access')).toBeTruthy();
  expect(screen.queryByText(/Online/)).toBeNull();
  view.go('/station/fleet');
  const card = within(await screen.findByRole('article', { name: 'Studio' }));
  expect(card.getByText('Identity changed')).toBeTruthy();
  fireEvent.click(card.getByRole('button', { name: 'Connection details' }));
  expect(card.getByText(/Check the address with its owner/)).toBeTruthy();
  expect(card.queryByText(/Choose this Station when you delegate/)).toBeNull();
});

test('a fresh direct check updates the shared inventory while task access stays independent', async () => {
  state.enabled = true;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.checkPeer.mockImplementationOnce(async () => {
    await hold;
    state.offlinePeer = 'online';
    return Response.json({
      success: true,
      data: {
        ...remoteVps,
        readiness: { status: 'online', checkedAt },
      },
    });
  });
  renderRoute('/station/fleet');
  const card = within(
    await screen.findByRole('article', { name: 'Remote VPS' }),
  );
  const graph = within(
    await screen.findByRole('region', { name: 'Station connections' }),
  );
  expect(
    graph.getByRole('button', { name: /Remote VPS.*Unreachable/ }),
  ).toBeTruthy();
  expect(card.getByText('Unreachable')).toBeTruthy();
  fireEvent.click(card.getByRole('button', { name: 'Connection details' }));
  expect(state.checkPeer).not.toHaveBeenCalled();
  fireEvent.click(card.getByRole('button', { name: 'Check connection' }));
  expect(
    (await card.findByRole('button', { name: 'Checking…' })).hasAttribute(
      'disabled',
    ),
  ).toBe(true);
  release();
  await card.findByText('Online');
  await card.findByText('Connection checked');
  expect(
    graph.getByRole('button', {
      name: /Remote VPS.*Online.*Local address/,
    }),
  ).toBeTruthy();
  expect(card.getByText('Read-only')).toBeTruthy();
  expect(
    graph.getByRole('button', {
      name: 'Read-only from Studio Mac to Remote VPS',
    }),
  ).toBeTruthy();
  expect(state.checkPeer).toHaveBeenCalledExactlyOnceWith(
    `${state.scope.apiBase}/api/environments/peers/readiness?environmentId=off&updatedAt=12`,
  );
  const ssh = within(screen.getByRole('article', { name: 'SSH runner' }));
  fireEvent.click(ssh.getByRole('button', { name: 'Connection details' }));
  expect(ssh.queryByRole('button', { name: 'Check connection' })).toBeNull();
});

test.each([
  [404, /Update this Station to check connections/, undefined],
  [404, /Turn on the fleet preview in settings/, 'feature_preview_disabled'],
  [429, /Try again when the other checks finish/, undefined],
] as const)(
  'Fleet keeps the saved status on a %s check refusal with %s',
  async (status, message, code) => {
    state.enabled = true;
    state.checkPeer.mockResolvedValueOnce(
      code
        ? Response.json({ success: false, code, error: 'disabled' }, { status })
        : new Response('Unavailable', { status }),
    );
    renderRoute('/station/fleet');
    const card = within(
      await screen.findByRole('article', { name: 'Remote VPS' }),
    );
    fireEvent.click(card.getByRole('button', { name: 'Connection details' }));
    fireEvent.click(card.getByRole('button', { name: 'Check connection' }));
    await card.findByText(message);
    expect(card.getByText('Unreachable')).toBeTruthy();
    expect(
      card
        .getByRole('button', { name: 'Check connection' })
        .hasAttribute('disabled'),
    ).toBe(false);
  },
);

test('Other Stations retries an unverified identity without showing task setup or reading peers', async () => {
  state.unverified = true;
  state.phone = true;
  const view = renderRoute('/station/other-stations');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(state.reobserve).toHaveBeenCalledOnce();
  expect(state.peerFetch).not.toHaveBeenCalled();
  expect(
    screen.queryByRole('button', { name: 'Connect for tasks' }),
  ).toBeNull();
  state.unverified = false;
  view.go('/station/other-stations');
  await screen.findByRole('button', { name: 'Connect for tasks' });
});

test('Other Stations retries a failed inventory read and stops offering setup when the server refuses', async () => {
  state.phone = true;
  state.peerFetch
    .mockImplementationOnce(async () => new Response('', { status: 503 }))
    .mockImplementationOnce(async () => peerForbidden());
  renderRoute('/station/other-stations');
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByText(/as its owner/);
  expect(
    screen.queryByRole('button', { name: 'Connect for tasks' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('a local sign-in can request review from Fleet and Other Stations without gaining the terminal controls', async () => {
  state.enabled = true;
  state.operator = false;
  state.scopes = ['access:manage'];
  state.canReview = true;
  const view = renderRoute('/station/other-stations');
  await screen.findByRole('button', { name: 'Connect for tasks' });
  expect(screen.queryByText('Set up from a terminal')).toBeNull();
  view.go('/station/fleet');
  const fleet = await screen.findByRole('region', { name: 'Execution hosts' });
  await within(fleet).findByRole('button', { name: 'Connect for tasks' });
});

test('a device with inventory access can read Other Stations without being offered enrollment', async () => {
  state.operator = false;
  state.scopes = ['access:manage'];
  renderRoute('/station/other-stations');
  await screen.findByText('Linux Studio');
  expect(
    screen.queryByRole('button', { name: 'Connect for tasks' }),
  ).toBeNull();
  expect(screen.queryByText('Set up from a terminal')).toBeNull();
});

test('Other Stations hides cached setup and peers after losing owner access', async () => {
  const view = renderRoute('/station/other-stations');
  await screen.findByText('Linux Studio');
  state.operator = false;
  view.go('/station/other-stations');
  expect(screen.getByText(/as its owner/)).toBeTruthy();
  expect(screen.queryByText('Linux Studio')).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Connect for tasks' }),
  ).toBeNull();
});

test('Fleet separates model access from reported activity and drops stale readings for offline hosts', async () => {
  state.enabled = true;
  const view = renderRoute('/station');
  const fleetLink = within(
    screen.getByRole('navigation', { name: 'Station' }),
  ).getByRole('link', { name: 'Fleet' });
  fireEvent.click(fleetLink);
  expect(state.navigate).toHaveBeenCalledWith('/station/fleet');
  view.go(fleetLink.getAttribute('href')!);

  const fleet = await screen.findByRole('region', { name: 'Execution hosts' });
  const local = within(fleet).getByRole('article', { name: 'Studio Mac' });
  expect(within(local).getByText('This computer')).toBeTruthy();
  expect(within(local).getByText('Operator token')).toBeTruthy();
  expect(within(local).getByText('macOS')).toBeTruthy();
  expect(
    within(local).getByRole('meter', { name: 'CPU' }).getAttribute('value'),
  ).toBe('0');
  expect(within(local).queryByRole('meter', { name: 'Memory' })).toBeNull();
  expect(within(local).getByText('128.0 GB')).toBeTruthy();
  expect(
    within(local).getByText('of 1.0 TB on the Station drive'),
  ).toBeTruthy();
  expect(
    within(local).getByRole('link', { name: '1 active session. Open Work' }),
  ).toBeTruthy();
  expect(
    within(local).getByRole('link', { name: '1 task in progress. Open Work' }),
  ).toBeTruthy();
  expect(
    within(local)
      .getByRole('link', {
        name: '1 scheduled automation running. Open Automations',
      })
      .getAttribute('href'),
  ).toBe('/automations');
  expectHiddenReadings(within(local), ['Model sharing']);
  expect(within(local).getByRole('heading', { name: 'Engines' })).toBeTruthy();
  expect(within(local).getByText('Ready')).toBeTruthy();
  fireEvent.click(
    await within(local).findByRole('button', { name: 'Project preview' }),
  );
  expect(state.openBrowser).toHaveBeenCalledWith(
    expect.objectContaining({ browserSessionId: 'live' }),
  );
  fireEvent.click(
    within(local).getByRole('button', { name: 'iPhone simulator' }),
  );
  expect(state.openDevice).toHaveBeenCalledWith(state.scope, {
    hostId: 'local',
    platform: 'ios',
    deviceId: 'ios',
  });
  expect(within(local).queryByText('Stopped simulator')).toBeNull();
  expect(within(local).queryByText('Previous preview')).toBeNull();

  const peer = await within(fleet).findByRole('article', {
    name: 'Linux Studio',
  });
  expect(within(peer).getByText('Online')).toBeTruthy();
  expect(within(peer).getByText('Task access saved')).toBeTruthy();
  expect(within(peer).getByText('Tailscale HTTPS')).toBeTruthy();
  const toggle = within(fleet).getByRole('button', { name: 'Graph' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const graph = within(fleet).getByRole('region', {
    name: 'Station connections',
  });
  expect(within(graph).getByText('This device')).toBeTruthy();
  fireEvent.click(
    within(graph).getByRole('button', {
      name: /Linux Studio.*Online.*Tailscale HTTPS/,
    }),
  );
  expect(document.activeElement).toBe(peer);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(
    within(fleet).queryByRole('region', { name: 'Station connections' }),
  ).toBeNull();
  fireEvent.click(toggle);
  expect(
    within(fleet).getByRole('region', { name: 'Station connections' }),
  ).toBeTruthy();
  expectHiddenReadings(within(peer), ['Active sessions', 'Model sharing']);
  expect(within(peer).getByText('Permission to use models')).toBeTruthy();
  expect(within(peer).queryByRole('meter')).toBeNull();
  expect(within(peer).queryByText('CPU')).toBeNull();
  expect(within(peer).queryByText('Disk space available')).toBeNull();
  expect(within(peer).queryByText('Engines')).toBeNull();
  const details = within(peer).getByRole('button', {
    name: 'Connection details',
  });
  expect(within(peer).queryByText('https://studio.example.ts.net')).toBeNull();
  fireEvent.click(details);
  expect(within(peer).getByText('https://studio.example.ts.net')).toBeTruthy();
  expect(within(peer).getByText('1.2.3')).toBeTruthy();
  expect(within(peer).getByText('Duplicate protection')).toBeTruthy();
  expect(
    within(peer).getByText(/Choose this Station when you delegate/),
  ).toBeTruthy();
  fireEvent.click(details);
  expect(within(peer).queryByText('https://studio.example.ts.net')).toBeNull();
  expect(within(peer).queryByText('0')).toBeNull();

  const offline = within(fleet).getByRole('article', { name: 'Remote VPS' });
  expect(within(offline).getByText('Unreachable')).toBeTruthy();
  expect(within(offline).getByText('Local address')).toBeTruthy();
  expect(within(offline).queryByText('This computer')).toBeNull();
  fireEvent.click(
    within(offline).getByRole('button', { name: 'Connection details' }),
  );
  expect(
    within(offline).getByText(/Check that Station is running/),
  ).toBeTruthy();
  expect(within(offline).getByText('Read-only')).toBeTruthy();
  expect(within(offline).queryByRole('meter')).toBeNull();
  expect(
    within(offline).queryByRole('link', { name: /active sessions/ }),
  ).toBeNull();
  expectHiddenReadings(within(offline), ['Active sessions', 'Model sharing']);
  expect(within(offline).queryByText('Permission to use models')).toBeNull();

  const runner = within(fleet).getByRole('article', { name: 'SSH runner' });
  expect(within(runner).getByText('SSH')).toBeTruthy();
  fireEvent.click(
    within(runner).getByRole('button', { name: 'Connection details' }),
  );
  expect(within(runner).getByText(/Connected over SSH/)).toBeTruthy();
  // Operator bearer and read-only Devices must not display cached owner counts.
  expectHiddenReadings(within(runner), ['Active sessions']);
  state.operator = false;
  state.scopes = ['access:manage', 'orchestration:read'];
  view.go('/station/fleet');
  expectHiddenReadings(within(runner), ['Active sessions']);
  state.scopes.push('orchestration:operate');
  view.go('/station/fleet');
  expect(
    within(runner).getByRole('link', { name: '2 active sessions. Open Work' }),
  ).toBeTruthy();
  expect(within(fleet).getAllByRole('article')).toHaveLength(4);
  expect(within(fleet).queryByText('Paired phone')).toBeNull();
  state.tunnelPhase = 'disconnected';
  view.go('/station/fleet');
  expect(within(runner).queryByText('Active sessions')).toBeNull();
  view.go('/station/devices');
  expect(
    screen.getByRole('region', { name: 'Devices with access' }).textContent,
  ).toContain('Paired phone');
  expect(screen.queryByRole('article', { name: 'Linux Studio' })).toBeNull();
});

const GIB = 1024 ** 3;
const machineLoad = {
  sampledAt: 1,
  cpu: { level: 'severe', busyPercent: 99, cpuCount: 8 },
  memory: { level: 'fine', totalBytes: 48 * GIB, availableBytes: 13 * GIB },
  storage: { level: 'fine', totalBytes: 900 * GIB, availableBytes: 128 * GIB },
};

test('This Station leads with how it is coping, in place of the older readings', async () => {
  state.enabled = true;
  state.posture.mockReturnValue(
    result({
      kind: 'critical',
      busyPercent: 99,
      resources: {
        load: machineLoad,
        memory: { totalBytes: 100, freeBytes: 25 },
        storage: { totalBytes: 1024 ** 4, availableBytes: 128 * GIB },
      },
    }),
  );
  renderRoute('/station/fleet');
  const card = within(
    await screen.findByRole('article', { name: 'Studio Mac' }),
  );
  const load = within(card.getByRole('region', { name: 'Machine load' }));
  expect(load.getByText('Overloaded')).toBeTruthy();
  // Shown on a Mac too, now that it counts what the system can hand out.
  expect(load.getByText('13.0 GB free of 48.0 GB')).toBeTruthy();
  expect(load.getAllByRole('meter')).toHaveLength(3);
  expect(card.getAllByRole('meter')).toHaveLength(3);
  expect(card.queryByText('Disk space available')).toBeNull();
});

test('a paired machine shows the load its owner shares, asked only of a reachable peer', async () => {
  state.enabled = true;
  state.peerLoad.mockImplementation(async () =>
    Response.json({
      success: true,
      data: { state: 'shared', load: machineLoad },
    }),
  );
  renderRoute('/station/fleet');
  const card = within(
    await screen.findByRole('article', { name: 'Linux Studio' }),
  );
  const load = within(
    await card.findByRole('region', { name: 'Machine load' }),
  );
  expect(load.getByText('Overloaded')).toBeTruthy();
  expect(load.getByText('128.0 GB free of 900.0 GB')).toBeTruthy();
  // The unreachable peer and the SSH runner are never asked.
  const asked = state.peerLoad.mock.calls.map(([url]) =>
    new URL(url).searchParams.get('environmentId'),
  );
  expect(new Set(asked)).toEqual(new Set(['peer']));
  expect(
    new URL(state.peerLoad.mock.calls[0]![0]).searchParams.get('updatedAt'),
  ).toBe('7');
});

test('a paired machine that shares nothing says how to change that, only in its details', async () => {
  state.enabled = true;
  renderRoute('/station/fleet');
  const card = within(
    await screen.findByRole('article', { name: 'Linux Studio' }),
  );
  fireEvent.click(card.getByRole('button', { name: 'Connection details' }));
  expect(await card.findByText(/turn on Share machine load/)).toBeTruthy();
  expect(card.queryByRole('region', { name: 'Machine load' })).toBeNull();
  fireEvent.click(card.getByRole('button', { name: 'Connection details' }));
  expect(card.queryByText(/Share machine load/)).toBeNull();
});

test('an older Station answers the load read with 404, and the card stays as it was', async () => {
  state.enabled = true;
  state.peerLoad.mockImplementation(
    async () => new Response('', { status: 404 }),
  );
  renderRoute('/station/fleet');
  const card = within(
    await screen.findByRole('article', { name: 'Linux Studio' }),
  );
  await vi.waitFor(() => expect(state.peerLoad).toHaveBeenCalled());
  fireEvent.click(card.getByRole('button', { name: 'Connection details' }));
  expect(card.queryByRole('region', { name: 'Machine load' })).toBeNull();
  expect(card.queryByText(/Share machine load/)).toBeNull();
});

test('the receiver distinguishes incoming grants from return routes, with effective permissions only', async () => {
  state.enabled = true;
  const view = renderRoute('/station/fleet');
  const incoming = within(
    await screen.findByRole('region', { name: 'Incoming connections' }),
  );
  expect(incoming.getByText('Office notebook')).toBeTruthy();
  expect(incoming.getByText('Read-only')).toBeTruthy();
  expect(incoming.getByText('Task access granted')).toBeTruthy();
  expect(incoming.queryByText('Task access saved')).toBeNull();
  expect(incoming.getAllByRole('listitem')).toHaveLength(2);
  expect(
    incoming
      .getByRole('link', { name: 'Review incoming access' })
      .getAttribute('href'),
  ).toBe('/station/devices');
  expect(screen.queryByRole('article', { name: 'Office notebook' })).toBeNull();
  state.health = 'disconnected';
  view.go('/station/fleet');
  expect(
    screen.queryByRole('region', { name: 'Incoming connections' }),
  ).toBeNull();
});

test('graph actions follow the selected direction without granting access or changing Stations', async () => {
  state.enabled = true;
  state.checkPeer.mockImplementationOnce(async () => {
    state.offlinePeer = 'online';
    return Response.json({
      success: true,
      data: { ...remoteVps, readiness: { status: 'online', checkedAt } },
    });
  });
  renderRoute('/station/fleet');
  const graph = within(
    await screen.findByRole('region', { name: 'Station connections' }),
  );
  const device = graph.getByRole('button', {
    name: 'Device access from this device to Studio Mac',
  });
  fireEvent.click(device);
  expect(device.getAttribute('aria-expanded')).toBe('true');
  expect(graph.getByText('Saved notebook')).toBeTruthy();
  expect(graph.getByText('Needs access')).toBeTruthy();
  expect(graph.queryByText('Current alias')).toBeNull();
  expect(
    graph.getByRole('button', { name: /Saved notebook Saved on device/ }),
  ).toBeTruthy();
  expect(
    graph
      .getByRole('link', { name: 'Stations you can open' })
      .getAttribute('href'),
  ).toBe('/station/saved');
  expect(graph.queryByRole('button', { name: 'Check connection' })).toBeNull();

  fireEvent.click(
    await graph.findByRole('button', {
      name: 'SSH tunnel from Studio Mac to SSH runner',
    }),
  );
  expect(device.getAttribute('aria-expanded')).toBe('false');
  expect(
    graph.getByRole('link', { name: 'Manage computers' }).getAttribute('href'),
  ).toBe('/connections/computers');
  expect(graph.getByText('Saved connection · Read-only')).toBeTruthy();
  expect(graph.queryByRole('button', { name: 'Check connection' })).toBeNull();

  const route = await graph.findByRole('button', {
    name: 'Read-only from Studio Mac to Remote VPS',
  });
  fireEvent.click(route);
  expect(graph.getByText(/doesn’t allow sending tasks/)).toBeTruthy();
  expect(state.checkPeer).not.toHaveBeenCalled();
  expect(
    graph
      .getByRole('link', { name: 'Review task access' })
      .getAttribute('href'),
  ).toBe('/station/other-stations');
  fireEvent.click(graph.getByRole('button', { name: 'Check connection' }));
  await graph.findByRole('button', { name: /Remote VPS.*Online/ });
  expect(state.checkPeer).toHaveBeenCalledExactlyOnceWith(
    `${state.scope.apiBase}/api/environments/peers/readiness?environmentId=off&updatedAt=12`,
  );
  expect(
    within(screen.getByRole('article', { name: 'Remote VPS' })).getByText(
      'Online',
    ),
  ).toBeTruthy();
  expect(route.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(route);
  expect(graph.queryByRole('button', { name: 'Check connection' })).toBeNull();
  fireEvent.click(
    graph.getByRole('button', {
      name: 'Task access saved from Studio Mac to Linux Studio',
    }),
  );
  expect(graph.getByText(/receiver decides whether to accept/)).toBeTruthy();
  expect(graph.getByText('1.2.3')).toBeTruthy();
  expect(graph.getByText(/^Checked /)).toBeTruthy();
  fireEvent.click(
    graph.getByRole('button', {
      name: 'Device access from this device to Saved notebook',
    }),
  );
  expect(graph.getByText(/^Last connected /)).toBeTruthy();
  expect(graph.queryByText('1.2.3')).toBeNull();
  expect(consumePendingConnectionsModal()).toBeNull();
  expect(state.navigate).not.toHaveBeenCalled();
});

test('the map folds verified device routes into one host and starts separate task approval on the sender', async () => {
  state.enabled = true;
  renderRoute('/station/fleet');
  const graph = within(
    await screen.findByRole('region', { name: 'Station connections' }),
  );
  const device = await graph.findByRole('button', {
    name: 'Device access from this device to Linux Studio',
  });
  expect(within(device).getByText('Local network')).toBeTruthy();
  expect(within(device).getByText('Tailscale HTTPS')).toBeTruthy();
  expect(graph.queryByText('Studio alias')).toBeNull();
  expect(
    graph.queryByRole('button', {
      name: /Connect for tasks .* to Linux Studio/,
    }),
  ).toBeNull();
  expect(
    graph.queryByRole('button', { name: /Connect for tasks .* to Old office/ }),
  ).toBeNull();
  fireEvent.click(
    graph.getByRole('button', { name: 'Connect for tasks from Studio Mac' }),
  );
  expect(graph.getByRole('button', { name: 'Saved notebook' })).toBeTruthy();
  expect(graph.queryByRole('button', { name: 'Linux Studio' })).toBeNull();
  fireEvent.click(graph.getByRole('button', { name: 'Cancel' }));
  const search = graph.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'no results' } });
  fireEvent.click(graph.getByRole('button', { name: 'Clear filter' }));
  expect(graph.getByText('Linux Studio')).toBeTruthy();
  fireEvent.change(search, { target: { value: 'notebook' } });
  expect(graph.queryByText('Linux Studio')).toBeNull();
  expect(
    graph.getByRole('button', { name: /Studio Mac Connected/ }),
  ).toBeTruthy();
  expect(consumePendingConnectionsModal()).toBeNull();
  fireEvent.click(
    graph.getByRole('button', {
      name: 'Connect for tasks from Studio Mac to Saved notebook',
    }),
  );
  expect(consumePendingConnectionsModal()).toMatchObject({
    mode: 'connect-station',
    peerOnly: true,
    address: 'https://lab.example.test',
    name: 'Saved notebook',
    savedTaskRoute: { environmentId: 'saved-id', senderAuthorityKey: 'owner' },
  });
  expect(state.navigate).not.toHaveBeenCalled();
});

test('the sender offers verified destinations beyond the visible machines even while searching', async () => {
  state.enabled = true;
  state.extraProfiles = 9;
  renderRoute('/station/fleet');
  const graph = within(
    await screen.findByRole('region', { name: 'Station connections' }),
  );
  const sender = await graph.findByRole('button', {
    name: 'Connect for tasks from Studio Mac',
  });
  expect(graph.queryByText('Saved notebook')).toBeNull();
  fireEvent.click(sender);
  expect(graph.getByRole('button', { name: 'Saved notebook' })).toBeTruthy();
  fireEvent.change(graph.getByRole('searchbox'), {
    target: { value: 'Spare 1' },
  });
  expect(graph.queryByText('Saved notebook')).toBeNull();
  fireEvent.click(sender);
  fireEvent.click(graph.getByRole('button', { name: 'Saved notebook' }));
  expect(consumePendingConnectionsModal()).toMatchObject({
    peerOnly: true,
    savedTaskRoute: { environmentId: 'saved-id', senderAuthorityKey: 'owner' },
  });
});

test('same-name Stations stay distinct in the chooser and in task setup', async () => {
  state.enabled = true;
  state.duplicateName = true;
  renderRoute('/station/fleet');
  const graph = within(
    await screen.findByRole('region', { name: 'Station connections' }),
  );
  fireEvent.click(
    await graph.findByRole('button', {
      name: 'Connect for tasks from Studio Mac',
    }),
  );
  expect(
    graph.getByRole('button', { name: 'Saved notebook · saved-id' }),
  ).toBeTruthy();
  expect(
    graph.getByRole('button', {
      name: 'Connect for tasks from Studio Mac to Saved notebook · b904cd56',
    }),
  ).toBeTruthy();
  fireEvent.click(
    graph.getByRole('button', { name: 'Saved notebook · b904cd56' }),
  );
  expect(consumePendingConnectionsModal()).toMatchObject({
    address: 'http://192.168.0.10',
    savedTaskRoute: { environmentId: 'station-b904cd56' },
  });
});

test('an offline sender cannot start setup through a saved device route', async () => {
  state.enabled = true;
  state.health = 'disconnected';
  renderRoute('/station/fleet');
  const graph = within(
    await screen.findByRole('region', { name: 'Station connections' }),
  );
  fireEvent.click(
    graph.getByRole('button', { name: /Saved notebook Saved on device/ }),
  );
  expect(
    graph.getByRole('link', { name: 'Stations you can open' }),
  ).toBeTruthy();
  expect(graph.queryByRole('button', { name: /Connect for tasks/ })).toBeNull();
  expect(consumePendingConnectionsModal()).toBeNull();
});

test('the connection map moves focus to a host without switching Stations or treating SSH as a peer grant', async () => {
  state.enabled = true;
  renderRoute('/station/fleet');
  const map = within(
    await screen.findByRole('region', { name: 'Station connections' }),
  );
  const link = await map.findByRole('button', {
    name: /Linux Studio.*Online.*Tailscale HTTPS/,
  });
  expect(
    map.getByRole('button', {
      name: /Remote VPS.*Unreachable.*Local address/,
    }),
  ).toBeTruthy();
  expect(
    map.getByRole('button', { name: /SSH runner.*Connected/ }).textContent,
  ).not.toMatch(/Read-only/);
  expect(
    map.getByRole('button', {
      name: 'Task access saved from Studio Mac to Linux Studio',
    }),
  ).toBeTruthy();
  expect(
    map.getByRole('button', {
      name: 'Read-only from Studio Mac to Remote VPS',
    }),
  ).toBeTruthy();
  expect(
    map.queryByRole('button', { name: /Read-only.*SSH runner/ }),
  ).toBeNull();
  expect(map.queryByText('Office notebook')).toBeNull();
  fireEvent.click(map.getByRole('button', { name: /Studio Mac.*Connected/ }));
  expect(document.activeElement).toBe(
    screen.getByRole('article', { name: 'Studio Mac' }),
  );
  fireEvent.click(link);
  expect(document.activeElement).toBe(
    screen.getByRole('article', { name: 'Linux Studio' }),
  );
  expect(state.navigate).not.toHaveBeenCalled();
});

test('This Station stops showing cached activity when the connection drops', async () => {
  state.enabled = true;
  const view = renderRoute('/station/fleet');
  const card = await findThisStation();
  await card.findByRole('button', { name: 'Project preview' });
  expect(card.getByRole('button', { name: 'iPhone simulator' })).toBeTruthy();
  expect(card.getByText('Ready')).toBeTruthy();

  state.health = 'disconnected';
  view.go('/station/fleet');
  expect(card.getByText('Offline')).toBeTruthy();
  expectHiddenReadings(card, [
    'CPU',
    'Memory',
    'Active sessions',
    'Tasks in progress',
    'Scheduled runs',
    'Live browser sessions',
    'Mobile devices',
    'Codex',
    'Model sharing',
  ]);
});

test.each([0, -1, 2048, 0.5])(
  'Fleet distinguishes a full drive from invalid free space (%s)',
  async (availableBytes) => {
    state.enabled = true;
    state.posture.mockReturnValue(
      result({
        kind: 'unavailable',
        resources: { storage: { totalBytes: 1024, availableBytes } },
      }),
    );
    renderRoute('/station/fleet');
    const card = await findThisStation();
    if (availableBytes === 0) expect(card.getByText('0 B')).toBeTruthy();
    else expectHiddenReadings(card, ['Disk space available']);
  },
);

test('This Station hides unavailable readings and empty engine sections, keeping activity and device refresh', async () => {
  state.enabled = true;
  state.posture.mockReturnValue(result({ kind: 'unavailable' }));
  const refetch = vi.fn();
  state.mobile.mockReturnValue({
    ...result({ state: 'unavailable', devices: [] }),
    refetch,
  });
  state.status.mockReturnValue(
    result({
      externalEngines: [
        { engineId: 'codex', ready: false, reason: 'cannot_verify' },
      ],
    }),
  );
  renderRoute('/station/fleet');
  const card = await findThisStation();

  expect(card.getByText('Connected')).toBeTruthy();
  expect(
    card.getByRole('link', { name: '1 active session. Open Work' }),
  ).toBeTruthy();
  fireEvent.click(card.getByRole('button', { name: 'Refresh mobile devices' }));
  expect(refetch).toHaveBeenCalledOnce();
  expect(card.queryByText('None booted')).toBeNull();
  expect(card.queryByRole('heading', { name: 'Engines' })).toBeNull();
  expect(card.queryAllByText('Not reported')).toHaveLength(0);
  // An operator sign-in never reads model sharing, so its row is hidden too.
  expect(state.models).not.toHaveBeenCalled();
  expectHiddenReadings(card, [
    'CPU',
    'Memory',
    'Disk space available',
    'Codex',
    'Model sharing',
  ]);
});

test.each(['query timestamp', 'server sample age'] as const)(
  'This Station stops showing readings past the freshness limit by %s',
  async (source) => {
    state.enabled = true;
    const view = renderRoute('/station/fleet');
    const card = await findThisStation();
    expect(card.getByRole('meter', { name: 'CPU' })).toBeTruthy();
    const old = Date.now() - 46_000;
    const posture = state.posture.mock.results.at(-1)?.value.data;
    if (source === 'query timestamp') {
      for (const query of [state.posture, state.status, state.mobile]) {
        query.mockReturnValue({
          ...query.mock.results.at(-1)?.value,
          dataUpdatedAt: old,
        });
      }
    } else {
      state.posture.mockReturnValue(result({ ...posture, ageMs: 46_000 }));
    }
    view.go('/station/fleet');

    expectHiddenReadings(card, ['CPU', 'Disk space available']);
    if (source === 'query timestamp') {
      expectHiddenReadings(card, ['Codex']);
      expect(
        card.queryByRole('button', { name: 'iPhone simulator' }),
      ).toBeNull();
    }
  },
);

test('switching people on one Station hides the previous inventory before the next read completes', async () => {
  const view = renderRoute('/station/other-stations');
  await screen.findByText('Linux Studio');
  state.operator = false;
  state.scopes = ['access:manage'];
  state.scope.authorityKey = 'other-person';
  state.peerFetch.mockImplementationOnce(async () => peerForbidden());
  view.go('/station/other-stations');
  expect(screen.queryByText('Linux Studio')).toBeNull();
  await screen.findByText(/as its owner/);
  expect(screen.queryByText('Linux Studio')).toBeNull();
});

test('a phone with inventory access can reach device setup without gaining task enrollment rights', async () => {
  state.enabled = true;
  state.phone = true;
  state.operator = false;
  state.scopes = ['access:manage'];
  state.offlinePeer = 'online';
  renderRoute('/station/fleet');
  const card = await findThisStation();
  expect(state.posture).toHaveBeenCalledWith(
    state.scope.apiBase,
    expect.objectContaining({ requestScope: state.scope }),
  );
  expect(card.getByText('128.0 GB')).toBeTruthy();
  await screen.findByRole('article', { name: 'Linux Studio' });
  const restricted = within(
    screen.getByRole('article', { name: 'Remote VPS' }),
  );
  fireEvent.click(
    restricted.getByRole('button', { name: 'Connection details' }),
  );
  expect(restricted.getByText(/Ask the Station operator/)).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Connect for tasks' }),
  ).toBeNull();
  const setup = within(screen.getByRole('region', { name: 'Add Station' }));
  await setup.findByText(/Ask the owner to set this up on/);
  fireEvent.click(setup.getByRole('link', { name: 'Open another Station' }));
  expect(state.navigate).toHaveBeenCalledWith('/station/saved');
  expect(consumePendingConnectionsModal()).toBeNull();
});

test('a non-owner sees the owner-only note without making a peer credentials request', async () => {
  state.enabled = true;
  state.operator = false;
  state.posture.mockReturnValue(result({ kind: 'healthy', resources: {} }));
  renderRoute('/station/fleet');
  const card = await findThisStation();

  expect(card.getByText('Scoped device grant')).toBeTruthy();
  expectHiddenReadings(card, ['Disk space available']);
  expect(screen.getByText(/can’t list saved task connections/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(state.peerFetch).not.toHaveBeenCalled();
});

test('a forbidden peer inventory shows the owner-only note without a retry', async () => {
  state.enabled = true;
  state.peerFetch.mockImplementation(async () => peerForbidden());
  renderRoute('/station/fleet');

  await screen.findByText(/can’t list saved task connections/);
  expect(state.peerFetch).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('browser and device launch failures update the mounted status messages', async () => {
  state.enabled = true;
  state.openBrowser.mockReturnValue({ ok: false });
  state.openDevice.mockReturnValue({ ok: false });
  renderRoute('/station/fleet');
  const card = await findThisStation();

  for (const [buttonName, message] of [
    ['Project preview', 'Browser session could not be opened.'],
    ['iPhone simulator', 'Mobile device could not be opened.'],
  ]) {
    const button = await card.findByRole('button', { name: buttonName });
    const reading = within(button.closest('dd')!);
    const status = reading.getByRole('status');
    expect(status.textContent).toBe('');
    fireEvent.click(button);
    expect(status.textContent).toBe(message);
  }
});

const root = resolve(import.meta.dirname, '../../../../../');
const browserAvailable = chromiumIsInstalled(root);
if (chromiumRequired() && !browserAvailable)
  throw new Error('Chromium is required for the Fleet layout check');

test.skipIf(!browserAvailable)(
  'Fleet stacks cards on a phone and lays them out side by side on a wide screen',
  async () => {
    state.enabled = true;
    state.phone = true;
    activateHostDevice();
    const view = renderRoute('/station');
    const fleetLink = screen.getByRole('link', {
      name: 'Fleet',
    });
    expect(
      screen.getByRole('link', { name: /Devices with access/ }),
    ).toBeTruthy();
    view.go(fleetLink.getAttribute('href')!);
    const fleet = await screen.findByRole('region', {
      name: 'Execution hosts',
    });
    await within(fleet).findByRole('button', { name: 'Connect for tasks' });
    await within(fleet).findByRole('article', { name: 'Linux Studio' });
    fireEvent.click(
      within(
        await within(fleet).findByRole('article', { name: 'Linux Studio' }),
      ).getByRole('button', { name: 'Connection details' }),
    );
    fireEvent.click(await within(fleet).findByText('Manage capacity'));
    fireEvent.click(
      within(fleet).getByRole('button', {
        name: 'Read-only from Studio Mac to Remote VPS',
      }),
    );
    const fleetMarkup = fleet.outerHTML;
    state.operator = true;
    view.go('/station/other-stations');
    await screen.findByText('Linux Studio');
    await screen.findByRole('button', { name: 'Connect for tasks' });
    const otherMarkup = view.container.innerHTML;
    view.unmount();
    const css = [
      '../../../index.css',
      '../station.css',
      '../../../components/PageGroup.css',
      '../../../components/ActionRow.css',
      '../../../components/Toggle.css',
      '../../../components/ConnectionGraph.css',
      '../../../components/DisclosureToggle.css',
      '../../../components/StatusSummary.css',
      '../../../components/StatusChip.css',
      '../../../components/InlineLink.css',
      '../../../components/Tag.css',
    ]
      .map((file) => resolveCssImports(resolve(import.meta.dirname, file)))
      .join('\n');
    assertNoImportsSurvive(css);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      for (const theme of ['light', 'dark']) {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          const evidence = process.env.STATION_UI_EVIDENCE_DIR;
          for (const [name, markup] of [
            ['other-stations', otherMarkup],
            ['station-fleet', fleetMarkup],
          ]) {
            await page.setContent(
              `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body>${markup}</body></html>`,
            );
            const setup = page.getByRole('region', { name: 'Add Station' });
            for (const choice of [
              setup.getByRole('link', { name: 'Open another Station' }),
              setup.getByRole('button', { name: 'Connect for tasks' }),
            ]) {
              await choice.focus();
              expect(
                await choice.evaluate((node) => {
                  const { left, right, top, height, width } =
                    node.getBoundingClientRect();
                  return (
                    node === document.activeElement &&
                    left >= 0 &&
                    right <= window.innerWidth &&
                    height >= 44 &&
                    document.elementFromPoint(
                      left + width / 2,
                      top + height / 2,
                    ) === node
                  );
                }),
              ).toBe(true);
            }
            if (name === 'station-fleet') {
              const destination = page.getByRole('button', {
                name: /Linux Studio.*Online/,
              });
              await destination.focus();
              expect(
                (await destination.boundingBox())?.height,
              ).toBeGreaterThanOrEqual(44);
              const limit = page.getByLabel('Simultaneous tasks');
              await limit.clear();
              await limit.pressSequentially('2e');
              expect(await limit.inputValue()).toBe('2e');
              await limit.fill('7');
              expect(await limit.inputValue()).toBe('7');
              const accept = page.getByRole('switch', {
                name: /Accept new tasks and replies/,
              });
              await accept.focus();
              expect(
                await accept.evaluate(
                  (node) =>
                    node === document.activeElement &&
                    node.getBoundingClientRect().height >= 44,
                ),
              ).toBe(true);
              const save = page.getByRole('button', { name: 'Save capacity' });
              expect(
                await save.evaluate((node) =>
                  Math.abs(
                    node.getBoundingClientRect().right -
                      node.parentElement!.getBoundingClientRect().right,
                  ),
                ),
              ).toBeLessThanOrEqual(1);
              if (width === 390)
                expect(
                  (
                    await page
                      .getByRole('button', { name: 'Manage capacity' })
                      .boundingBox()
                  )?.height,
                ).toBeGreaterThanOrEqual(44);
            }
            if (width === 390) {
              const disclosure = page
                .getByRole('button', {
                  name:
                    name === 'station-fleet'
                      ? 'Connection details'
                      : 'Set up from a terminal',
                })
                .first();
              expect(
                (await disclosure.boundingBox())?.height,
              ).toBeGreaterThanOrEqual(44);
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= window.innerWidth,
              ),
            ).toBe(true);
            if (name === 'station-fleet') {
              const check = page
                .getByRole('article', { name: 'Linux Studio' })
                .getByRole('button', {
                  name: 'Check connection',
                });
              await check.focus();
              expect(
                await check.evaluate((node) =>
                  Math.abs(
                    node.getBoundingClientRect().right -
                      node.parentElement!.getBoundingClientRect().right,
                  ),
                ),
              ).toBeLessThanOrEqual(1);
              expect(
                await check.evaluate((node) => node === document.activeElement),
              ).toBe(true);
              if (width === 390)
                expect(
                  (await check.boundingBox())?.height,
                ).toBeGreaterThanOrEqual(44);
            }
            if (evidence)
              await page.screenshot({
                path: resolve(evidence, `${name}-${theme}-${width}.png`),
                fullPage: true,
              });
          }
          const graphButtons = await page
            .getByRole('region', { name: 'Station connections' })
            .getByRole('button')
            .evaluateAll((nodes) =>
              nodes.map((node) => ({
                height: node.getBoundingClientRect().height,
                overflow: node.scrollWidth > node.clientWidth,
              })),
            );
          expect(graphButtons).toHaveLength(16);
          expect(
            graphButtons.every(
              ({ height, overflow }) => height >= 44 && !overflow,
            ),
          ).toBe(true);
          const cards = await page.getByRole('article').evaluateAll((items) =>
            items.map((item) => {
              const { x, y, right } = item.getBoundingClientRect();
              return {
                x,
                y,
                right,
                overflow: item.scrollWidth > item.clientWidth,
              };
            }),
          );
          expect(cards).toHaveLength(4);
          expect(
            cards.every(({ right, overflow }) => right <= width && !overflow),
          ).toBe(true);
          if (width === 390) {
            expect(cards[1].x).toBe(cards[0].x);
            expect(cards[1].y).toBeGreaterThan(cards[0].y);
            const workLink = page.getByRole('link', {
              name: '1 task in progress. Open Work',
            });
            await workLink.focus();
            const target = await workLink.boundingBox();
            expect(target?.width).toBeGreaterThanOrEqual(44);
            expect(target?.height).toBeGreaterThanOrEqual(44);
          } else {
            expect(cards[1].x).toBeGreaterThan(cards[0].x);
            expect(cards[1].y).toBe(cards[0].y);
          }
        }
      }
    } finally {
      await browser.close();
    }
  },
);
