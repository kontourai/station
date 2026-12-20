// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';

const state = vi.hoisted(() => ({
  desktop: false,
  operator: true,
  stale: false,
  connected: true,
  row: {} as Record<string, unknown>,
  peers: [] as { environmentId: string; apiBase: string }[],
  peersReady: true,
  eligible: vi.fn(),
  peerSetup: undefined as
    | {
        controllerName: string;
        onSetUp: (choices: {
          address: string;
          name: string;
          deviceSelected: boolean;
          peerSelected: boolean;
        }) => void;
      }
    | undefined,
  requestScope: { apiBase: 'https://studio.example.test:3141' } as unknown,
  thisStation: 'Studio Mac' as string | undefined,
}));

vi.mock('@kontourai/station-connect', () => ({
  ConnectionManagerPage: (props: {
    peerSetup: typeof state.peerSetup;
    renderConnectionDetails: (row: typeof state.row) => React.ReactNode;
  }) => {
    state.peerSetup = props.peerSetup;
    return props.renderConnectionDetails(state.row);
  },
  useConnectionStatus: () => ({
    status: state.connected ? 'connected' : 'disconnected',
    reason: undefined,
  }),
  useConnections: () => ({
    activeConnection: { id: 'local', environmentId: 'local-env' },
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  authenticatedFetch: vi.fn(),
  StationHttpError: class extends Error {},
  usePeerCredentialsQuery: () => ({
    isSuccess: state.peersReady,
    data: state.peers,
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../components/managed/ManagedRemoteClientsNote', () => ({
  ManagedRemoteClientsNote: () => null,
}));
vi.mock('../../../components/registry/StationExtensionsAccess', () => ({
  StationExtensionsAccess: () => null,
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    observation: {
      grant: state.operator
        ? { kind: 'operator' }
        : { kind: 'device', grantedScopes: ['access:manage'] },
    },
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => state.requestScope,
}));
vi.mock('../../../contexts/navigation-store', () => ({
  navigationStore: { runNavigationGuards: (proceed: () => void) => proceed() },
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useConnectionLabel: () => (name: string) => name,
  useThisStationName: () => state.thisStation,
}));
vi.mock('../../../hooks/useManagedRemoteClientsRefusal', () => ({
  useManagedRemoteClientsLimit: () => undefined,
}));
vi.mock('../../../lib/compatibilityLoader', () => ({
  checkHostCompatibility: vi.fn(),
}));
vi.mock('../../../lib/serverHealth', () => ({
  checkServerHealth: vi.fn(),
  checkServerHealthDetailed: vi.fn(),
  probeServerConnection: vi.fn(),
}));
vi.mock('../../../platform/client-origin-surface', () => ({
  hasLocalStationForProfile: () => false,
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isTauri: state.desktop,
    isDesktop: state.desktop,
  }),
}));

vi.mock('@kontourai/station-sdk/client', () => ({
  canReviewPeerEnrollment: state.eligible,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS: 10_000,
}));

import * as tauri from '../../../platform/native/tauriInvoke';
import { StationSaved } from '../StationSaved';

function renderSaved() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StationSaved />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.eligible.mockReset().mockResolvedValue(false);
  state.peerSetup = undefined;
  state.desktop = false;
  state.operator = true;
  state.connected = true;
  state.stale = false;
  state.peersReady = true;
  state.peers = [];
  state.row = {
    id: 'notes',
    name: 'Notes box',
    url: 'https://notes.example.test',
    environmentId: 'notes-env',
    credentialState: 'saved',
    accessMethods: [{ id: 'web', kind: 'direct-http' }],
    selectedAccessMethodId: 'web',
  };
  state.requestScope = {
    isCurrent: () => !state.stale,
    authorityKey: 'studio-session',
    apiBase: 'https://studio.example.test:3141',
  };
  state.thisStation = 'Studio Mac';
  consumePendingConnectionsModal();
});

it('opens local setup from saved Stations after skipping welcome without an operator grant', async () => {
  state.desktop = true;
  state.operator = false;
  const invoke = vi.spyOn(tauri, 'invokeTauri').mockResolvedValue('skipped');
  try {
    renderSaved();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Set up on this computer' }),
    );
    expect(consumePendingConnectionsModal()).toEqual({ mode: 'desktop-setup' });
    expect(state.peerSetup).toBeUndefined();
    expect(
      screen.queryByRole('button', { name: /Connect for tasks/ }),
    ).toBeNull();
    expect(invoke).toHaveBeenCalledExactlyOnceWith('desktop_setup', {
      action: 'status',
    });
  } finally {
    invoke.mockRestore();
  }
});

describe('letting this Station send work to one being opened', () => {
  it('hands the name typed with the address to the Connect a Station dialog, with both choices', () => {
    renderSaved();
    state.peerSetup!.onSetUp({
      address: 'https://notes.example.test',
      name: 'Notes box',
      deviceSelected: true,
      peerSelected: true,
    });
    expect(consumePendingConnectionsModal()).toEqual({
      mode: 'connect-station',
      address: 'https://notes.example.test',
      name: 'Notes box',
      deviceSelected: true,
      peerSelected: true,
    });
  });

  it('hands over no name when none was typed, so the dialog keeps the address', () => {
    renderSaved();
    state.peerSetup!.onSetUp({
      address: 'https://notes.example.test',
      name: '',
      deviceSelected: false,
      peerSelected: true,
    });
    expect(consumePendingConnectionsModal()?.name).toBeUndefined();
  });

  it('keeps the saved address form free of task setup for a Device that can list peers', () => {
    state.operator = false;
    renderSaved();
    expect(state.peerSetup).toBeUndefined();
  });

  it('offers task setup when this local sign-in can request review', async () => {
    state.operator = false;
    state.eligible.mockResolvedValue(true);
    renderSaved();
    await waitFor(() =>
      expect(state.peerSetup?.controllerName).toBe('Studio Mac'),
    );
  });

  it('is offered only where this Station is known and reachable for it', () => {
    state.thisStation = undefined;
    renderSaved();
    expect(state.peerSetup).toBeUndefined();
  });
});

describe('task setup from an already saved Station', () => {
  it('offers a separate request from the current sender without switching or pairing again', async () => {
    state.operator = false;
    state.eligible.mockResolvedValue(true);
    renderSaved();
    const action = await screen.findByRole('button', {
      name: 'Connect for tasks from Studio Mac to Notes box',
    });
    expect(consumePendingConnectionsModal()).toBeNull();
    fireEvent.click(action);
    expect(consumePendingConnectionsModal()).toEqual({
      mode: 'connect-station',
      peerOnly: true,
      address: 'https://notes.example.test',
      name: 'Notes box',
      savedTaskRoute: {
        environmentId: 'notes-env',
        senderAuthorityKey: 'studio-session',
      },
    });
    state.stale = true;
    fireEvent.click(action);
    expect(consumePendingConnectionsModal()).toBeNull();
  });

  it.each([
    { id: 'local' },
    { environmentId: 'local-env' },
    { environmentId: null },
    { credentialState: 'required' },
    { injected: true },
    { sshForward: {} },
    { brokerRoute: {} },
    { nativeBrokerRoute: {} },
    { endpointCandidate: {} },
    { accessMethods: [{ id: 'web', kind: 'host-tunnel' }] },
  ])(
    'does not submit a local, unverified or indirect profile %j',
    (changes) => {
      Object.assign(state.row, changes);
      renderSaved();
      expect(screen.queryByRole('button')).toBeNull();
    },
  );
  it.each(['offline', 'loading', 'unauthorized'])(
    'waits for permission and the sender inventory (%s)',
    async (reason) => {
      state.connected = reason !== 'offline';
      state.peersReady = reason !== 'loading';
      state.operator = reason !== 'unauthorized';
      renderSaved();
      if (!state.operator)
        await waitFor(() => expect(state.eligible).toHaveBeenCalledOnce());
      expect(screen.queryByRole('button')).toBeNull();
    },
  );
  it.each([
    { environmentId: 'notes-env', apiBase: 'https://other.test' },
    { environmentId: 'another', apiBase: 'https://notes.example.test' },
  ])(
    'offers review for an existing connection at the same identity or address (%j)',
    (peer) => {
      state.peers = [peer];
      renderSaved();
      expect(
        screen
          .getByRole('link', { name: 'Review task access' })
          .getAttribute('href'),
      ).toBe('/station/other-stations');
      expect(screen.queryByRole('button')).toBeNull();
    },
  );
});
