/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../../../../packages/sdk/src/client/http';
import { RoomFollow } from './RoomFollow';
import { RoomStandbySetup, roomStandbySetupKey } from './RoomStandbySetup';

const ui = vi.hoisted(() => ({
  switch: vi.fn(),
  navigate: vi.fn(),
  resolve: vi.fn(),
  release: vi.fn(),
  evidence: vi.fn(),
  current: vi.fn(),
  flags: new Set(['station-fleet-dashboard']),
  profiles: [] as {
    environmentId: string;
    credentialState: string;
    name: string;
    id: string;
  }[],
  guard: vi.fn(),
  open: vi.fn(),
}));
vi.mock('../../lib/connectionModalEvents', () => ({
  openConnectionsModal: ui.open,
}));
vi.mock('../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => ui.flags,
}));
vi.mock('../../contexts/navigation-store', () => ({
  navigationStore: {
    runNavigationGuards: ui.guard,
    navigate: ui.navigate,
  },
}));
vi.mock('../../connections/StationConnectionsContext', () => {
  const resolver = { ready: true, remoteEnabled: true, resolve: ui.resolve };
  return { useStationConnectionsOptional: () => resolver };
});
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'first-device', name: 'Laptop' },
    connections: ui.profiles,
    setActiveConnection: ui.switch,
    captureCredentialEvidence: ui.evidence,
  }),
}));

const roomId = '11111111-1111-4111-8111-111111111111';
const source = { apiBase: 'https://first.example', authorityKey: 'first-key' };
const target = {
  apiBase: 'https://second.example',
  authorityKey: 'second-key',
};
const continuity = {
  operationId: '22222222-2222-4222-8222-222222222222',
  sourceStationId: 'first',
  targetStationId: 'second',
  targetLocalProjectId: 'b',
  targetSlug: 'new-project',
  version: 4,
};
const view = {
  roomId,
  checkpoint: { roomId, lastSeq: 5 },
  scope: {
    stationId: 'first',
    localProjectId: 'a',
    localProjectSlug: 'old-project',
    portableProjectId: 'portable',
  },
  capabilities: { view: true, discuss: true, edit: true, execute: false },
  note: null,
  actor: { id: 'person', kind: 'person' as const, displayName: 'Sam' },
  presence: [],
};
const profile = {
  environmentId: 'second',
  credentialState: 'saved',
  id: 'second-device',
  name: 'Studio',
};

beforeEach(() => {
  ui.flags.add('station-fleet-dashboard');
  ui.profiles = [profile];
  ui.guard.mockImplementation((commit: () => void) => commit());
  setClientCredentialResolver((selector) => {
    const profile =
      selector?.requestScope?.authorityKey === target.authorityKey
        ? target
        : source;
    return {
      origin: profile.apiBase,
      requestAuthority: { ...profile, isCurrent: () => true },
    };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  setClientCredentialResolver(undefined);
});
function renderSource() {
  const client = new QueryClient();
  const control = () => (
    <QueryClientProvider client={client}>
      <RoomFollow requestScope={source} view={view} lastSeq={5} busy={false} />
    </QueryClientProvider>
  );
  const mounted = render(control());
  return () => mounted.rerender(control());
}

function enrolled() {
  const fetch = vi.fn(async () =>
    Response.json({
      success: true,
      data: { ...view, continuity: { ...continuity, role: 'source' } },
    }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

test('the fleet preview gates discovery and an idle switch never probes the standby', async () => {
  const fetch = enrolled();
  ui.flags.clear();
  const rerender = renderSource();
  expect(fetch).not.toHaveBeenCalled();
  ui.flags.add('station-fleet-dashboard');
  rerender();
  const toggle = await screen.findByRole('switch', {
    name: 'Follow takeover',
    checked: false,
  });
  expect(screen.getByText('Laptop')).toBeTruthy();
  expect(screen.getByText('Studio')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('Standby');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(ui.resolve).not.toHaveBeenCalled();
  ui.resolve.mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(toggle);
  await screen.findByText('Connection lost');
  fireEvent.click(screen.getByRole('button', { name: 'Manage stations' }));
  expect(ui.open).toHaveBeenCalledWith({ mode: 'list' });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('status').textContent).toBe('Standby');
  expect(ui.switch).not.toHaveBeenCalled();
});

test.each(['missing', 'ambiguous'] as const)(
  'repairs a %s sign-in without choosing a device or silently enabling Follow',
  async (scenario) => {
    const fetch = enrolled();
    ui.profiles =
      scenario === 'missing'
        ? [{ ...profile, credentialState: 'missing' }]
        : [
            profile,
            {
              ...profile,
              id: 'second-other',
              credentialState: 'device-session',
            },
          ];
    const rerender = renderSource();
    const missing = scenario === 'missing';
    const repair = await screen.findByRole('button', {
      name: missing ? 'Connect' : 'Manage stations',
    });
    expect(screen.getByRole('status').textContent).toBe(
      missing ? 'Sign-in needed' : 'Multiple sign-ins',
    );
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(repair);
    expect(ui.open).toHaveBeenCalledWith(
      missing
        ? { mode: 'connect-station', deviceSelected: true, peerSelected: false }
        : { mode: 'list' },
    );
    ui.profiles = [profile];
    rerender();
    expect(screen.getByRole('switch', { checked: false })).toBeTruthy();
    expect(ui.resolve).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

test('starting a copy replaces a pending pre-enrollment read and offers Follow without a reload', async () => {
  const success = (data: unknown) => Response.json({ success: true, data });
  let started = false;
  let pending: AbortSignal | null | undefined;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/setup/old-project/a')) {
      if (init?.method !== 'POST')
        return success({
          phase: 'review',
          ticket: roomId,
          name: 'Studio',
          expiresAt: Date.now() + 60000,
        });
      started = true;
      return success({
        phase: 'ready',
        role: 'source',
        updatedAt: Date.now(),
        version: 4,
        name: 'Studio',
      });
    }
    if (!url.endsWith('/old-project/room?continuity=1')) throw new Error(url);
    if (started)
      return success({
        ...view,
        continuity: { ...continuity, role: 'source', manualMove: true },
      });
    pending = init?.signal;
    return new Promise<Response>((resolve) => {
      init?.signal?.addEventListener('abort', () => resolve(success(view)), {
        once: true,
      });
    });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RoomStandbySetup
        requestScope={source}
        slug="old-project"
        projectId="a"
        empty={false}
      />
      <RoomFollow requestScope={source} view={view} lastSeq={5} busy={false} />
    </QueryClientProvider>,
  );
  const start = await screen.findByRole('button', { name: 'Start copying' });
  await waitFor(() => expect(pending?.aborted).toBe(false));
  expect(screen.queryByRole('switch')).toBeNull();
  fireEvent.click(start);
  await screen.findByRole('switch', {
    name: 'Follow move',
    checked: false,
  });
  expect(pending?.aborted).toBe(true);
  expect(ui.resolve).not.toHaveBeenCalled();
});

test('a different saved sign-in cannot inherit a pending Follow or its destination read', async () => {
  const fetch = enrolled();
  let resolved!: (lease: unknown) => void;
  ui.resolve.mockReturnValueOnce(
    new Promise((resolve) => {
      resolved = resolve;
    }),
  );
  const rerender = renderSource();
  fireEvent.click(await screen.findByRole('switch', { checked: false }));
  expect(ui.resolve).toHaveBeenCalledOnce();
  ui.profiles = [{ ...profile, id: 'replacement-device' }];
  rerender();
  expect(screen.getByRole('switch', { checked: false })).toBeTruthy();
  resolved({
    release: ui.release,
    connection: {
      isCurrent: () => true,
      routeKind: 'direct',
      environmentId: 'second',
      requestScope: target,
      binding: { affinity: { kind: 'device', connectionId: profile.id } },
    },
  });
  await waitFor(() => expect(ui.release).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(ui.resolve).toHaveBeenCalledOnce();
  expect(ui.switch).not.toHaveBeenCalled();
  expect(ui.navigate).not.toHaveBeenCalled();
});

test.each([
  'promoted',
  'moved',
  'waiting for move',
  'confirmed move',
  'behind confirmed version',
  'missing target project',
  'move behind',
  'cancelled',
  'standby',
  'locked',
  'different operation',
  'stale copy',
  'behind stream',
  'behind source probe',
  'other account',
  'overtaken',
] as const)(
  'only follows the authorized destination when idle — %s',
  async (scenario) => {
    const manual =
      scenario === 'moved' ||
      scenario === 'confirmed move' ||
      scenario === 'behind confirmed version' ||
      scenario === 'waiting for move' ||
      scenario === 'missing target project' ||
      scenario === 'move behind';
    if (scenario === 'cancelled')
      ui.guard.mockImplementationOnce(
        (_commit: () => void, cancel: () => void) => cancel(),
      );
    ui.evidence.mockReturnValue({
      connectionId: scenario === 'overtaken' ? 'third-device' : 'second-device',
    });
    ui.current.mockReturnValue(true);
    ui.switch.mockResolvedValue(undefined);
    ui.resolve.mockResolvedValue({
      release: ui.release,
      connection: {
        isCurrent: ui.current,
        routeKind: 'direct',
        environmentId: 'second',
        requestScope: target,
        binding: {
          affinity: { kind: 'device', connectionId: 'second-device' },
        },
      },
    });
    const confirmed =
      scenario === 'confirmed move' || scenario === 'behind confirmed version';
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      requests.push(url.href);
      const destination = url.origin === target.apiBase;
      if (destination && confirmed && requests.length === 2)
        return Response.json(
          { error: { code: 'project_room_not_found' } },
          { status: 404 },
        );
      if (
        destination &&
        (scenario === 'waiting for move' ||
          scenario === 'missing target project')
      )
        return Response.json(
          {
            error: {
              code:
                scenario === 'waiting for move'
                  ? 'project_room_not_found'
                  : 'project_room_project_not_found',
            },
          },
          { status: 404 },
        );
      if (destination && scenario === 'locked')
        return Response.json(
          { error: { code: 'project_room_writer_unavailable' } },
          { status: 503 },
        );
      if (destination && scenario === 'other account')
        ui.current.mockReturnValue(false);
      return Response.json({
        success: true,
        data: destination
          ? {
              ...view,
              scope: {
                ...view.scope,
                stationId: 'second',
                localProjectId: 'b',
                localProjectSlug: 'new-project',
              },
              continuity:
                scenario === 'standby'
                  ? undefined
                  : {
                      ...continuity,
                      role: 'active',
                      manualMove: manual || undefined,
                      version: scenario === 'stale copy' ? 3 : 5,
                      operationId:
                        scenario === 'different operation'
                          ? roomId
                          : continuity.operationId,
                    },
            }
          : {
              ...view,
              checkpoint: {
                roomId,
                lastSeq: scenario === 'behind source probe' ? 6 : 5,
              },
              continuity: {
                ...continuity,
                role: 'source',
                manualMove: manual || undefined,
              },
            },
      });
    });
    const client = new QueryClient();
    const control = (busy: boolean) => (
      <QueryClientProvider client={client}>
        <RoomFollow
          requestScope={source}
          view={view}
          lastSeq={
            scenario === 'behind stream' || scenario === 'move behind' ? 6 : 5
          }
          busy={busy}
          channelId={roomId}
          threadId={roomId}
        />
      </QueryClientProvider>
    );
    const mounted = render(control(true));
    const toggle = await screen.findByRole('switch', {
      name: manual ? 'Follow move' : 'Follow takeover',
      checked: false,
    });
    expect(screen.getByRole('status').textContent).toBe(
      manual ? 'Staying here' : 'Standby',
    );
    fireEvent.click(toggle);
    expect(screen.getByText('Paused while you edit')).toBeTruthy();
    expect(ui.resolve).not.toHaveBeenCalled();
    mounted.rerender(control(false));
    await waitFor(() => expect(ui.release).toHaveBeenCalled());
    expect(requests).toEqual([
      `${source.apiBase}/api/projects/old-project/channels/${roomId}?continuity=1`,
      `${target.apiBase}/api/projects/new-project/channels/${roomId}?continuity=1`,
    ]);
    if (confirmed) {
      expect(screen.getByText('Waiting for move')).toBeTruthy();
      expect(ui.switch).not.toHaveBeenCalled();
      act(() => {
        client.setQueryData(roomStandbySetupKey(source, 'a', 'old-project'), {
          phase: 'moved',
          role: 'source',
          name: 'Studio',
          updatedAt: Date.now(),
          version: scenario === 'confirmed move' ? 5 : 6,
        });
      });
      await waitFor(() => expect(ui.release).toHaveBeenCalledTimes(2));
      expect(requests[2]).toBe(requests[1]);
    }
    if (
      scenario === 'promoted' ||
      scenario === 'moved' ||
      scenario === 'confirmed move'
    ) {
      expect(ui.switch).toHaveBeenCalledWith('second-device');
      expect(ui.navigate).toHaveBeenCalledWith('/projects/new-project', {
        section: 'room',
        channel: roomId,
        thread: roomId,
      });
    } else {
      expect(ui.switch).toHaveBeenCalledTimes(scenario === 'overtaken' ? 1 : 0);
      expect(ui.navigate).not.toHaveBeenCalled();
      const label = {
        'other account': 'Connection lost',
        'different operation': 'Can’t verify copy',
        overtaken: 'Couldn’t switch',
        'stale copy': 'Copy behind',
        'behind stream': 'Copy behind',
        'move behind': 'Copy behind',
        'behind confirmed version': 'Copy behind',
        'waiting for move': 'Waiting for move',
        'missing target project': 'Can’t verify copy',
        'behind source probe': 'Copy behind',
        cancelled: 'Standby',
        standby: 'Waiting for takeover',
        locked: 'Waiting for takeover',
      }[scenario];
      expect(screen.getByRole('status').textContent).toBe(label);
      if (scenario === 'cancelled') {
        expect(ui.guard).toHaveBeenCalledOnce();
        expect(screen.getByRole('switch', { checked: false })).toBeTruthy();
      }
    }
  },
);
