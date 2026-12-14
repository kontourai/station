/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../../../../packages/sdk/src/client/http';
import { RoomFollow } from './RoomFollow';

const ui = vi.hoisted(() => ({
  switch: vi.fn(),
  navigate: vi.fn(),
  resolve: vi.fn(),
  release: vi.fn(),
  evidence: vi.fn(),
  current: vi.fn(),
  flags: new Set(['station-fleet-dashboard']),
}));
vi.mock('../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => ui.flags,
}));
vi.mock('../../contexts/navigation-store', () => ({
  navigationStore: {
    runNavigationGuards: (commit: () => void) => commit(),
    navigate: ui.navigate,
  },
}));
vi.mock('../../connections/StationConnectionsContext', () => {
  const resolver = { ready: true, remoteEnabled: true, resolve: ui.resolve };
  return { useStationConnectionsOptional: () => resolver };
});
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    connections: [
      {
        environmentId: 'second',
        credentialState: 'saved',
        id: 'second-device',
        name: 'Studio',
      },
    ],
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
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  setClientCredentialResolver(undefined);
});
test.each([
  'promoted',
  'different operation',
  'stale copy',
  'behind stream',
  'behind source probe',
  'other account',
  'overtaken',
] as const)(
  'only follows the authorized destination when idle — %s',
  async (scenario) => {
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
    const requests: string[] = [];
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
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      requests.push(url.href);
      const destination = url.origin === target.apiBase;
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
              continuity: {
                ...continuity,
                role: 'active',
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
              continuity: { ...continuity, role: 'source' },
            },
      });
    });
    const client = new QueryClient();
    const control = (busy: boolean) => (
      <QueryClientProvider client={client}>
        <RoomFollow
          requestScope={source}
          view={view}
          lastSeq={scenario === 'behind stream' ? 6 : 5}
          busy={busy}
          channelId={roomId}
          threadId={roomId}
        />
      </QueryClientProvider>
    );
    const mounted = render(control(true));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Follow takeover' }),
    );
    expect(screen.getByText('Paused while you edit')).toBeTruthy();
    expect(ui.resolve).not.toHaveBeenCalled();
    mounted.rerender(control(false));
    await waitFor(() => expect(ui.release).toHaveBeenCalled());
    expect(requests).toEqual([
      `${source.apiBase}/api/projects/old-project/channels/${roomId}?continuity=1`,
      `${target.apiBase}/api/projects/new-project/channels/${roomId}?continuity=1`,
    ]);
    if (scenario === 'promoted') {
      expect(ui.switch).toHaveBeenCalledWith('second-device');
      expect(ui.navigate).toHaveBeenCalledWith('/projects/new-project', {
        section: 'room',
        channel: roomId,
        thread: roomId,
      });
    } else {
      expect(ui.switch).toHaveBeenCalledTimes(scenario === 'overtaken' ? 1 : 0);
      expect(ui.navigate).not.toHaveBeenCalled();
    }
  },
);
