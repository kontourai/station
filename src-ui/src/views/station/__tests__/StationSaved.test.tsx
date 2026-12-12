// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';

const state = vi.hoisted(() => ({
  operator: true,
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
  ConnectionManagerPage: (props: { peerSetup: typeof state.peerSetup }) => {
    state.peerSetup = props.peerSetup;
    return null;
  },
  useConnectionStatus: () => ({ status: 'connected', reason: undefined }),
  useConnections: () => ({ activeConnection: undefined }),
}));
vi.mock('@kontourai/station-sdk', () => ({ authenticatedFetch: vi.fn() }));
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
  usePlatformProfile: () => ({ isTauri: false, isDesktop: false }),
}));

vi.mock('@kontourai/station-sdk/client', () => ({
  canReviewPeerEnrollment: state.eligible,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS: 10_000,
}));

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
  state.operator = true;
  state.requestScope = {
    isCurrent: () => true,
    apiBase: 'https://studio.example.test:3141',
  };
  state.thisStation = 'Studio Mac';
  consumePendingConnectionsModal();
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
