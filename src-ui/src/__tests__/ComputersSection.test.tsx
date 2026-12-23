/**
 * @vitest-environment jsdom
 *
 * Computers — the one list (lane design §4). Replaces the separate
 * KnownEnvironmentsSection/SshEnvironmentsSection suites: those covered two
 * lists that each folded the same SSH profiles, so an SSH computer appeared
 * twice with two different status grammars.
 *
 * The claims worth pinning are the honest ones: a paired connection never
 * reads as evidenced-live, an unauthorized one never claims control, a
 * loopback SSH forward is not offered to a phone, a failed read is an error
 * and not an empty list, and a computer's kind is always stated.
 */

import type { SavedConnection } from '@kontourai/station-connect';
import type { SshEnvironmentView } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

interface PeerCredentialSummaryFixture {
  environmentId: string;
  apiBase: string;
  scope: string;
  label: string | null;
  createdAt: number;
  updatedAt: number;
}

const connectionsState: { data: SavedConnection[] } = { data: [] };
const sshState: {
  data: SshEnvironmentView[];
  isLoading: boolean;
  isError: boolean;
} = { data: [], isLoading: false, isError: false };
const peerCredentialsState: {
  isSuccess: boolean;
  data: PeerCredentialSummaryFixture[] | undefined;
} = { isSuccess: false, data: undefined };
let isMobile = false;

const launcherStatus = vi.hoisted(() =>
  vi.fn(async (_launchId: string) => ({ phase: 'running' as const })),
);

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  remove: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => isMobile,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../components/page-frame', () => ({
  PageEyebrowTrail: ({
    segments,
  }: {
    segments: ReadonlyArray<{ label: string }>;
  }) => <span>{segments.map((s) => s.label).join(' / ')}</span>,
  PageFrameActions: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PageHeaderScope: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  usePageHeader: vi.fn(),
}));
vi.mock('../views/connections-hub/AddMachineModal', () => ({
  AddMachineModal: () => null,
}));

vi.mock('@kontourai/station-sdk', () => ({
  // The section rail's own reads. They are here because two of these tests
  // render the FRAME around this section, which is the only way to compare
  // the rail's count against the rows the body actually drew.
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useConnectionsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: [] }),
  useEngineConnectionsQuery: () => ({ data: [] }),
  useIntegrationsQuery: () => ({ data: [] }),
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
  // The rail applies managed policy to engines, which reads the ACP lists.
  useACPConnectionsQuery: () => ({ data: [] }),
  useACPConnectionRegistryQuery: () => ({ data: [] }),
  useACPConnectionProbeStatusesQuery: () => ({ data: [] }),
  useACPPublicRegistrySourceQuery: () => ({ data: undefined }),
  useUnregisteredACPConnectionsQuery: () => ({ data: [] }),
  recheckACPConnectionRegistry: vi.fn(),
  refreshACPPublicRegistrySource: vi.fn(),
  useSshEnvironmentsQuery: () => ({
    data: sshState.data,
    isLoading: sshState.isLoading,
    isError: sshState.isError,
    refetch: mocks.refetch,
  }),
  usePeerCredentialsQuery: () => ({
    isSuccess: peerCredentialsState.isSuccess,
    data: peerCredentialsState.data,
  }),
  useConnectSshEnvironmentMutation: () => ({
    isPending: false,
    mutateAsync: mocks.connect,
  }),
  useDisconnectSshEnvironmentMutation: () => ({
    isPending: false,
    mutateAsync: mocks.disconnect,
  }),
  useRemoveSshEnvironmentMutation: () => ({
    isPending: false,
    mutateAsync: mocks.remove,
  }),
  sshEnvironmentsToKnownEnvironments: (views: SshEnvironmentView[]) =>
    views.map((view) => ({
      schemaVersion: 1,
      id: `ssh-environment:${view.profile.id}`,
      ...(view.profile.environmentId
        ? { environmentId: view.profile.environmentId }
        : {}),
      label: view.profile.name,
      source: 'ssh',
      endpoints:
        view.state.phase === 'connected'
          ? [
              {
                id: `endpoint:ssh-forward:${view.profile.id}`,
                httpBaseUrl: view.state.localUrl,
                kind: 'ssh-forward',
                preferred: true,
                addedAt: 0,
              },
            ]
          : [],
      createdAt: 0,
      updatedAt: 0,
    })),
}));

vi.mock('@kontourai/station-sdk/developer-runtime', () => ({
  useSystemInstanceQuery: () => ({ data: undefined }),
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    connections: connectionsState.data,
    captureCredentialEvidence: () => null,
    isCredentialEvidenceCurrent: () => false,
  }),
}));

vi.mock('../platform/native/sshLauncher', () => ({
  sshLauncher: {
    status: (launchId: string) => launcherStatus(launchId),
    cancel: () => Promise.resolve(),
  },
}));

function makeConnection(
  overrides: Partial<SavedConnection> = {},
): SavedConnection {
  return {
    profileVersion: 4,
    id: 'conn-1',
    name: 'Box B',
    url: 'https://box-b.tailnet.ts.net',
    endpoints: [
      {
        endpointVersion: 1,
        id: 'endpoint-1',
        url: 'https://box-b.tailnet.ts.net',
        kind: 'tailnet-https',
        priority: 100,
      },
    ],
    selectedEndpointId: 'endpoint-1',
    accessMethods: [
      {
        accessVersion: 1,
        id: 'access-1',
        kind: 'direct-http',
        endpointId: 'endpoint-1',
      },
    ],
    selectedAccessMethodId: 'access-1',
    environmentId: null,
    authProtocolVersion: null,
    credentialRef: { credentialVersion: 1, kind: 'connection', id: 'conn-1' },
    capabilities: null,
    credentialState: 'not-required',
    ...overrides,
  } as SavedConnection;
}

function sshView(
  overrides: Partial<SshEnvironmentView['profile']> = {},
  state: SshEnvironmentView['state'] = { phase: 'idle' },
): SshEnvironmentView {
  return {
    profile: {
      schemaVersion: 1,
      id: 'ssh-env-1',
      name: 'Media Server',
      hostAlias: 'media-server',
      remoteProjectPath: '/home/dev/project',
      remotePort: 3141,
      launchMode: 'attach',
      environmentId: null,
      hostIdentity: null,
      remoteHome: null,
      verifiedProjectPath: null,
      workerProtocolVersion: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      lastConnectedAt: null,
      ...overrides,
    },
    state,
  } as SshEnvironmentView;
}

import { ComputersSection } from '../views/connections-hub/ComputersSection';
import {
  knownEnvironmentRegistry,
  resetKnownEnvironmentRegistry,
} from '../views/connections-hub/known-environment-registry';

describe('ComputersSection', () => {
  beforeEach(() => {
    localStorage.clear();
    resetKnownEnvironmentRegistry();
    isMobile = false;
    connectionsState.data = [];
    sshState.data = [];
    sshState.isLoading = false;
    sshState.isError = false;
    peerCredentialsState.isSuccess = false;
    peerCredentialsState.data = undefined;
    mocks.connect.mockReset().mockResolvedValue(undefined);
    mocks.disconnect.mockReset().mockResolvedValue(undefined);
    mocks.remove.mockReset().mockResolvedValue(undefined);
    mocks.refetch.mockReset();
    launcherStatus.mockClear();
  });

  test('renders the shared skeleton while the list is loading, not a text placeholder (CI-R21)', () => {
    sshState.isLoading = true;
    const { container } = render(<ComputersSection />);
    expect(container.querySelector('.skeleton')).toBeTruthy();
    expect(screen.queryByText(/Loading environments/)).toBeNull();
  });

  test('a failed read is an error with Retry, never an empty list', () => {
    sshState.isError = true;
    render(<ComputersSection />);
    expect(screen.getByText('Computers could not be loaded')).toBeTruthy();
    expect(screen.queryByText('No other computers yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mocks.refetch).toHaveBeenCalled();
  });

  test('shows the shared empty state when nothing is known', () => {
    render(<ComputersSection />);
    expect(screen.getByText('No other computers yet')).toBeTruthy();
  });

  test('a paired device names its kind and never reads as evidenced-live', () => {
    connectionsState.data = [makeConnection()];
    render(<ComputersSection />);
    expect(screen.getByText('Box B')).toBeTruthy();
    expect(screen.getByText('Paired device')).toBeTruthy();
    const state = screen.getByText('Authorized');
    expect(state.className).toContain('connections-computers__state--disabled');
    expect(state.className).not.toContain(
      'connections-computers__state--ready',
    );
    expect(
      screen.getByText(
        'You reach it from this device — you can control it directly.',
      ),
    ).toBeTruthy();
  });

  test('a saved-but-unauthorized paired connection is not claimed as controllable', () => {
    connectionsState.data = [makeConnection({ credentialState: 'required' })];
    render(<ComputersSection />);
    expect(screen.getByText('Not authorized')).toBeTruthy();
    expect(
      screen.getByText(
        'Saved on this device — authorize it to control it directly.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        'You reach it from this device — you can control it directly.',
      ),
    ).toBeNull();
  });

  test('an SSH computer states the server phase, its host and folder, and offers one action', async () => {
    sshState.data = [sshView()];
    render(<ComputersSection />);
    expect(screen.getByText('Media Server')).toBeTruthy();
    expect(screen.getByText('SSH')).toBeTruthy();
    expect(screen.getByText('media-server · /home/dev/project')).toBeTruthy();
    expect(screen.getByText('Not connected')).toBeTruthy();
    expect(screen.queryByText(/reconnects automatically/)).toBeNull();
    const action = screen.getByRole('button', { name: 'Connect' });
    fireEvent.click(action);
    expect(action).toHaveProperty('disabled', true);
    await waitFor(() => expect(action).toHaveProperty('disabled', false));
    expect(mocks.connect).toHaveBeenCalledWith('ssh-env-1');
  });

  test('finishing a second computer does not unlock a pending connection', async () => {
    sshState.data = [
      sshView(),
      sshView({ id: 'ssh-env-2', name: 'Build box', hostAlias: 'build-box' }),
    ];
    let finish!: () => void;
    mocks.connect.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    render(<ComputersSection />);
    const [first, second] = screen.getAllByRole('button', { name: 'Connect' });
    fireEvent.click(first!);
    fireEvent.click(second!);
    await waitFor(() => expect(second).toHaveProperty('disabled', false));
    expect(first).toHaveProperty('disabled', true);
    fireEvent.click(first!);
    expect(mocks.connect.mock.calls).toEqual([['ssh-env-1'], ['ssh-env-2']]);
    await act(async () => finish());
    expect(first).toHaveProperty('disabled', false);
  });

  test('only retrying the failed computer clears its connection error', async () => {
    sshState.data = [
      sshView(),
      sshView({ id: 'ssh-env-2', name: 'Build box', hostAlias: 'build-box' }),
    ];
    mocks.connect.mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<ComputersSection />);
    const [first, second] = screen.getAllByRole('button', { name: 'Connect' });
    fireEvent.click(first!);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not reach Station');
    expect(alert.closest('.connections-computers__row')).toBe(
      first!.closest('.connections-computers__row'),
    );
    fireEvent.click(second!);
    await waitFor(() => expect(second).toHaveProperty('disabled', false));
    expect(screen.getByRole('alert')).toBe(alert);
    fireEvent.click(first!);
    await waitFor(() => expect(first).toHaveProperty('disabled', false));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.connect.mock.calls).toEqual([
      ['ssh-env-1'],
      ['ssh-env-2'],
      ['ssh-env-1'],
    ]);
  });

  test('a verified folder still explains automatic reconnect after restart', () => {
    sshState.data = [
      sshView({
        environmentId: 'station-1',
        verifiedProjectPath: '/home/dev/project',
      }),
    ];
    render(<ComputersSection />);
    expect(screen.getByText('Not connected')).toBeTruthy();
    expect(
      screen.getByText(/Starting a Task here reconnects automatically/),
    ).toBeTruthy();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  test('a connected SSH computer offers Stop and says what it unlocks', async () => {
    sshState.data = [
      sshView(
        { lastConnectedAt: '2026-01-01T00:05:00.000Z' },
        {
          phase: 'connected',
          localUrl: 'http://127.0.0.1:41200',
          instanceId: 'i',
          sha: 's',
          bootId: 'b',
          connectedAt: '2026-01-01T00:05:00.000Z',
        },
      ),
    ];
    render(<ComputersSection />);
    expect(screen.getByText('Ready')).toBeTruthy();
    expect(
      screen.getByText(
        'This Station can run delegated tasks here — work runs on Media Server, with its own agents and workspace.',
      ),
    ).toBeTruthy();
    const action = screen.getByRole('button', { name: 'Stop' });
    fireEvent.click(action);
    expect(action).toHaveProperty('disabled', true);
    await waitFor(() => expect(action).toHaveProperty('disabled', false));
    expect(mocks.disconnect).toHaveBeenCalledWith('ssh-env-1');
  });

  test('an SSH failure phase renders the server action string, not a bare state word (CI-R14)', () => {
    sshState.data = [
      sshView(
        {},
        {
          phase: 'error',
          reason: 'station-unavailable',
          action:
            'Connection refused on port 22 — is sshd running on media-server?',
        },
      ),
    ];
    render(<ComputersSection />);
    expect(screen.getByText('Action needed')).toBeTruthy();
    expect(
      screen.getByText(
        'Connection refused on port 22 — is sshd running on media-server?',
      ),
    ).toBeTruthy();
  });

  test('an SSH computer can be removed — a creator without a remover is a dead end', async () => {
    sshState.data = [sshView()];
    render(<ComputersSection />);
    fireEvent.click(screen.getByText('Manage computer'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove this computer' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('ssh-env-1'));
  });

  test('a failed removal stays in the confirmation and can be retried there', async () => {
    sshState.data = [sshView()];
    mocks.remove.mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<ComputersSection />);
    fireEvent.click(screen.getByText('Manage computer'));
    const open = screen.getByRole('button', { name: 'Remove this computer' });
    fireEvent.click(open);
    const dialog = within(screen.getByRole('alertdialog'));
    const confirm = dialog.getByRole('button', { name: 'Remove' });
    fireEvent.click(confirm);
    expect((await dialog.findByRole('alert')).textContent).toContain(
      'Could not reach Station',
    );
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(mocks.remove.mock.calls).toEqual([['ssh-env-1'], ['ssh-env-1']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('does not expose this Station loopback SSH tunnel as a mobile endpoint', () => {
    isMobile = true;
    sshState.data = [
      sshView(
        { id: 'ssh-env-mobile' },
        {
          phase: 'connected',
          localUrl: 'http://127.0.0.1:41200',
          instanceId: 'i',
          sha: 's',
          bootId: 'b',
          connectedAt: '2026-01-01T00:05:00.000Z',
        },
      ),
    ];
    connectionsState.data = [];
    render(<ComputersSection />);
    expect(screen.getByText('Media Server')).toBeTruthy();
    expect(screen.queryByText(/127\.0\.0\.1:41200/)).toBeNull();
  });

  test('folds a paired connection and an SSH profile sharing an environmentId into one row', () => {
    connectionsState.data = [
      makeConnection({ environmentId: 'environment-box-b' }),
    ];
    sshState.data = [
      sshView({ id: 'ssh-env-1', environmentId: 'environment-box-b' }),
    ];
    render(<ComputersSection />);
    const rows = document.querySelectorAll('.connections-computers__row');
    expect(rows).toHaveLength(1);
  });

  test('conflicting SSH folders remain individually removable even with a paired route', async () => {
    const environmentId = 'environment-box-b';
    connectionsState.data = [makeConnection({ environmentId })];
    sshState.data = [
      sshView({ environmentId, remoteProjectPath: '/srv/keep' }),
      sshView({ environmentId, id: 'extra', remoteProjectPath: '/srv/extra' }),
    ];
    render(<ComputersSection />);
    expect(screen.getByText(/srv\/keep/)).toBeTruthy();
    const row = screen
      .getByText(/srv\/extra/)
      .closest('.connections-computers__row')!;
    expect(row.textContent).toContain('Multiple SSH');
    expect(row.textContent).not.toContain('Ready');
    fireEvent.click(within(row as HTMLElement).getByText('Manage computer'));
    fireEvent.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Remove this computer',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('extra'));
    expect(mocks.remove).toHaveBeenCalledOnce();
  });

  test('a manual Station entry states its kind and can be removed', () => {
    localStorage.setItem(
      'station-known-environments',
      JSON.stringify([
        {
          schemaVersion: 1,
          id: 'manual-1',
          label: 'Manual host',
          source: 'manual',
          endpoints: [],
          createdAt: 0,
          updatedAt: 0,
        },
      ]),
    );
    resetKnownEnvironmentRegistry();
    render(<ComputersSection />);
    expect(screen.getByText('Manual host')).toBeTruthy();
    expect(screen.getByText('Station')).toBeTruthy();
    expect(screen.getByText('Not verified')).toBeTruthy();
    expect(
      screen.getByText('Not yet verified — no confirmed way to reach it yet.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });

  //This section constructed its OWN
  // `KnownEnvironmentRegistry`, so it subscribed to listeners nobody else
  // notified: the add dialog wrote to the same localStorage through a
  // different instance and this list did not hear about it. The code comment
  // in `known-environment-registry.ts` described the failure exactly; the
  // section was the one place that had not adopted the singleton.
  test('a Station added through the shared registry appears without a remount', async () => {
    render(<ComputersSection />);
    expect(screen.getByText('No other computers yet')).toBeTruthy();

    // The dialog's own write path — the same singleton, not a second instance.
    act(() => {
      knownEnvironmentRegistry().add({
        label: 'Box B',
        source: 'manual',
        httpBaseUrl: 'http://box-b.local:3141',
        kind: 'direct',
      });
    });

    // No re-render, no remount: the subscription is what has to deliver this.
    await waitFor(() => expect(screen.getByText('Box B')).toBeTruthy());
    expect(
      document.querySelectorAll('.connections-computers__row'),
    ).toHaveLength(1);
  });

  test('unconfigured peer credentials keep the CLI command behind an advanced disclosure, not a row (CI-R13)', () => {
    peerCredentialsState.isSuccess = true;
    peerCredentialsState.data = [];
    render(<ComputersSection />);
    expect(
      document.querySelectorAll('.connections-computers__row'),
    ).toHaveLength(0);
    const summary = screen.getByText('Advanced: delegate to another Station');
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(
      within(details).getByText(/station environment peers add/),
    ).toBeTruthy();
    expect(
      within(details).getByRole('button', { name: 'Copy command' }),
    ).toBeTruthy();
  });

  test('configured peer credentials render in the same row shape as everything else', () => {
    peerCredentialsState.isSuccess = true;
    peerCredentialsState.data = [
      {
        environmentId: 'unlabeled-env',
        apiBase: 'https://unlabeled.tailnet.ts.net',
        scope: 'orchestration:read',
        label: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    render(<ComputersSection />);
    expect(screen.getByText('unlabeled-env')).toBeTruthy();
    expect(
      screen.getByText('https://unlabeled.tailnet.ts.net · orchestration:read'),
    ).toBeTruthy();
    // #790: a provisioned peer is a first-class delegation surface — kind
    // chip, credential-present state, and the pointer to the Delegate dialog.
    expect(screen.getByText('Peer Station')).toBeTruthy();
    expect(screen.getByText('Credential saved')).toBeTruthy();
    expect(
      screen.getByText(/This Station can delegate tasks here/),
    ).toBeTruthy();
    // Never a liveness claim: a saved credential proves nothing about
    // reachability.
    expect(screen.queryByText('Ready')).toBeNull();
  });

  test('renders nothing for peer credentials while the fetch has not succeeded', () => {
    render(<ComputersSection />);
    expect(
      screen.queryByText('Advanced: delegate to another Station'),
    ).toBeNull();
  });

  /**
   * The forwarded row's launcher phase is a remote read, so React Query owns
   * its poll rather than a raw five-second `setInterval` writing two pieces of
   * local state. A five-second timer alone proves nothing here — React Query
   * registers one of its own for `refetchInterval` — so what is asserted is
   * that the read went through the query cache under a key, with the interval
   * on the query's own options.
   */
  test('polls the SSH launcher through a query, not a bespoke interval', async () => {
    connectionsState.data = [
      makeConnection({
        sshForward: {
          transport: 'ssh-forward',
          launchId: 'launch-1',
          provenance: {
            status: 'observed',
            sha: 'abcdef0123456789',
            capturedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      }),
    ];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <ComputersSection />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(launcherStatus).toHaveBeenCalledWith('launch-1'),
    );

    const launcherQueries = client
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey[0] === 'ssh-launcher-status');
    expect(launcherQueries.map((query) => query.queryKey)).toEqual([
      ['ssh-launcher-status', 'launch-1'],
    ]);
    expect(launcherQueries[0]?.observers[0]?.options.refetchInterval).toBe(
      5_000,
    );
  });
});
