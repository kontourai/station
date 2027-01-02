// @vitest-environment jsdom
import type {
  CompletePaired,
  PairingResult,
  PendingPairingExchange,
  StorageAdapter,
} from '@kontourai/station-connect';
import {
  ConnectionStore,
  ConnectionsProvider,
  clearPendingExchange,
  completeVerifiedPairing,
  encodeDevicePairingPayload,
  registerConnectionCandidateProvider,
  useConnections,
} from '@kontourai/station-connect';
import type {
  PeerEnrollment,
  PeerEnrollmentInput,
} from '@kontourai/station-contracts/environment-security';
import { getJson, setClientCredentialResolver } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import PendingPairingReconciler from '../components/PendingPairingReconciler';
import { NavigationProvider } from '../contexts/NavigationContext';
import { consumePendingConnectionsModal } from '../lib/connectionModalEvents';
import { StationPeerSetup } from '../views/station/StationPeerSetup';

const wire = vi.hoisted(() => ({
  observation: vi.fn(),
  eligible: vi.fn(),
  broker: vi.fn(),
  start: vi.fn(),
  get: vi.fn(),
  complete: vi.fn(),
  cancel: vi.fn(),
  add: vi.fn(),
  select: vi.fn(),
  credential: vi.fn(),
  commit: vi.fn(),
  reconcile: vi.fn(),
  stale: false,
  authorityKey: 'controller-authority',
  draftRecoveryKey: undefined as string | undefined,
  unbound: false,
  useConnections: vi.fn(),
  actualUseConnections: null as
    | typeof import('@kontourai/station-connect')['useConnections']
    | null,
  completePending: vi.fn(),
  pairingFailure: vi.fn(),
  compatibility: vi.fn(),
  joinPanel: vi.fn(),
  fakeJoinPanel: vi.fn(),
  actualJoinPanel: null as
    | typeof import('@kontourai/station-connect')['JoinDevicePairingPanel']
    | null,
  qrScanner: vi.fn(),
}));
vi.mock('../platform/native/useNativeConsentBroker', () => ({
  useNativeConsentBroker: () => wire.broker,
}));
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: wire.observation,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return { ...actual };
});
vi.mock('../../../packages/sdk/src/client/peer-enrollments', () => ({
  startPeerEnrollment: wire.start,
  canReviewPeerEnrollment: wire.eligible,
  getPeerEnrollment: wire.get,
  completePeerEnrollment: wire.complete,
  cancelPeerEnrollment: wire.cancel,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => {
    if (wire.unbound) return undefined;
    const { authorityKey, draftRecoveryKey } = wire;
    return {
      apiBase: 'https://controller.test',
      authorityKey,
      draftRecoveryKey,
      isCurrent: () => !wire.stale && wire.authorityKey === authorityKey,
    };
  },
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isTauri: false }),
}));
vi.mock('../lib/compatibilityLoader', () => ({
  checkHostCompatibility: wire.compatibility,
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-connect')>();
  wire.actualUseConnections = actual.useConnections;
  wire.actualJoinPanel = actual.JoinDevicePairingPanel;
  wire.qrScanner.mockImplementation(actual.QRScanner);
  wire.fakeJoinPanel.mockImplementation(
    ({
      onPaired,
      onApprovalPending,
    }: {
      onPaired: (result: PairingResult) => Promise<void>;
      onApprovalPending: (pending: PendingPairingExchange) => void;
    }) => (
      <>
        <button
          type="button"
          onClick={() =>
            void onPaired({
              endpoint: 'https://destination.test',
              environmentId: 'remote-station',
              clientInstanceId: '14f53f4b-156e-4c9d-a810-f161d519631d',
              device: {
                id: 'device-grant-id',
                name: 'Browser',
                kind: 'device',
                scope: 'orchestration:read orchestration:operate',
                createdAt: 1,
                activityTracking: 'tracked-since-issued',
                lastSeenFrom: null,
                usageCount: 0,
                lastActiveDay: null,
                revokedAt: null,
                revocation: { state: 'not-revoked' },
              },
              credential: 'device-grant',
              browserSession: false,
            }).catch(wire.pairingFailure)
          }
        >
          Approve device transport
        </button>
        <button
          type="button"
          onClick={() =>
            onApprovalPending({
              endpoint: 'https://destination.test',
              expectedEnvironmentId: 'remote-station',
              offerId: 'offer',
              proof: 'request-proof',
              requestId: 'request-id',
              expiresAt: Date.now() + 60_000,
              browserSession: false,
              requestKind: 'direct',
            })
          }
        >
          Submit device request
        </button>
      </>
    ),
  );
  return {
    ...actual,
    useConnections: wire.useConnections,
    completePendingPairing: wire.completePending,
    JoinDevicePairingPanel: wire.joinPanel,
    QRScanner: wire.qrScanner,
  };
});

import { ConnectStationDialog } from '../views/connections-hub/ConnectStationDialog';

const pending: PeerEnrollment = {
  id: 'request',
  apiBase: 'https://destination.test',
  environmentId: 'remote-station',
  label: 'Remote',
  status: 'pending',
  expiresAt: Date.now() + 60_000,
};

function mockPendingRequest(request: PeerEnrollment = pending) {
  wire.start.mockImplementation(async (_base, input: PeerEnrollmentInput) => ({
    ...request,
    id: input.id,
  }));
  wire.get.mockImplementation(async (_base, id) => ({ ...request, id }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

function mount(
  peerOnly = true,
  store?: ConnectionStore,
  intent: Record<string, unknown> = {},
  seed?: (client: QueryClient) => void,
) {
  if (store) wire.useConnections.mockImplementation(wire.actualUseConnections!);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  seed?.(client);
  const props = {
    isOpen: true,
    intent: { peerOnly, ...intent },
    onClose: vi.fn(),
    onReopen: vi.fn(),
    onApprovalPending: vi.fn(),
  };
  return {
    props,
    ...render(
      <QueryClientProvider client={client}>
        {store ? (
          <ConnectionsProvider store={store}>
            <ConnectStationDialog {...props} />
          </ConnectionsProvider>
        ) : (
          <ConnectStationDialog {...props} />
        )}
      </QueryClientProvider>,
    ),
    client,
  };
}
async function identify(address = 'https://destination.test') {
  fireEvent.change(screen.getByLabelText('Station address'), {
    target: { value: address },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByText('remote-station');
}

describe('Connect Station grant composition', () => {
  beforeEach(() => {
    sessionStorage.clear();
    wire.observation
      .mockReset()
      .mockResolvedValue({ grant: { kind: 'operator' } });
    wire.stale = false;
    wire.authorityKey = 'controller-authority';
    wire.draftRecoveryKey = undefined;
    wire.unbound = false;
    wire.useConnections.mockReset();
    const fixtureValues = new Map<string, string>();
    const fixtureStorage: StorageAdapter = {
      get: (key) => fixtureValues.get(key) ?? null,
      set: (key, value) => {
        fixtureValues.set(key, value);
      },
      remove: (key) => {
        fixtureValues.delete(key);
      },
    };
    const fixtureStore = new ConnectionStore({
      storage: fixtureStorage,
      credentialStorage: fixtureStorage,
    });
    const addedController = fixtureStore.add(
      'Kontour',
      'https://controller.test',
    );
    fixtureStore.reconcileHandshake(addedController.id, {
      environmentId: 'controller-station',
      authentication: { scheme: 'bearer', protocolVersion: 1 },
    });
    const controller = fixtureStore.getActive()!;
    wire.useConnections.mockImplementation(() => ({
      apiBase: 'https://controller.test',
      activeConnection: controller,
      connections: [controller],
      addConnection: wire.add,
      commitVerifiedPairing: wire.commit,
      setActiveConnection: wire.select,
      setCredential: wire.credential,
      markDeviceSession: vi.fn(),
      reconcileHandshake: wire.reconcile,
    }));
    wire.completePending.mockReset();
    wire.pairingFailure.mockReset();
    wire.qrScanner.mockClear();
    wire.joinPanel.mockReset();
    wire.joinPanel.mockImplementation(wire.fakeJoinPanel);
    wire.compatibility.mockReset();
    wire.compatibility.mockResolvedValue({
      blocking: false,
      verdict: 'compatible',
      reason: 'Compatible',
    });
    wire.eligible.mockReset().mockResolvedValue(false);
    wire.broker.mockReset().mockResolvedValue({ status: 'ok' });
    wire.start.mockReset();
    wire.get.mockReset();
    wire.complete.mockReset();
    wire.cancel.mockReset();
    wire.add.mockReset();
    wire.select.mockReset();
    wire.credential.mockReset();
    wire.commit.mockReset();
    wire.reconcile.mockReset();
    mockPendingRequest();
    wire.complete.mockImplementation(async (_base, id) => ({
      ...pending,
      id,
      status: 'connected',
    }));
    wire.add.mockReturnValue(
      fixtureStore.add('Remote', 'https://destination.test'),
    );
    wire.commit.mockResolvedValue('saved-remote');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ environmentId: 'remote-station' }), {
            status: 200,
          }),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setClientCredentialResolver(undefined);
  });

  test('an empty nearby search offers scanning and a pairing code in place', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(() => new Promise(() => {})) },
    });
    const unregister = registerConnectionCandidateProvider({
      id: 'test.nearby-empty',
      discover: async () => [],
    });
    const view = mount();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Nearby Stations' }));
      await screen.findByText('No Stations found.');
      fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }));
      expect(
        screen
          .getByRole('button', { name: 'Scan QR' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(wire.qrScanner).toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Nearby Stations' }));
      await screen.findByText('No Stations found.');
      fireEvent.click(
        screen.getByRole('button', { name: 'Enter a pairing code' }),
      );
      expect(
        screen
          .getByRole('button', { name: 'Pairing code' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(wire.compatibility).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      unregister();
    }
  });

  test('offers desktop Nearby only after the selected Station admits it, asking on each open and Station change', async () => {
    const answers: Array<(admitted: boolean) => void> = [];
    const discover = vi.fn(async () => []);
    const unregister = registerConnectionCandidateProvider({
      id: 'test.desktop-nearby',
      available: () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        }),
      discover,
    });
    const nearby = () =>
      screen.queryByRole('button', { name: 'Nearby Stations' });
    try {
      const view = mount();
      const rerender = (isOpen: boolean) =>
        view.rerender(
          <QueryClientProvider client={view.client}>
            <ConnectStationDialog {...view.props} isOpen={isOpen} />
          </QueryClientProvider>,
        );
      await waitFor(() => expect(answers).toHaveLength(1));
      expect(nearby()).toBeNull();
      await act(async () => answers[0](false));
      expect(nearby()).toBeNull();

      // Closed asks nothing; reopening asks again rather than reusing "no".
      rerender(false);
      rerender(true);
      await waitFor(() => expect(answers).toHaveLength(2));
      expect(nearby()).toBeNull();
      await act(async () => answers[1](true));
      expect(nearby()).not.toBeNull();

      // Another selected Station hides it until that Station answers.
      const seededConnections = wire.useConnections.getMockImplementation()!;
      wire.useConnections.mockImplementation(() => {
        const seeded = seededConnections();
        return {
          ...seeded,
          activeConnection: { ...seeded.activeConnection, id: 'other-station' },
        };
      });
      rerender(true);
      await waitFor(() => expect(answers).toHaveLength(3));
      expect(nearby()).toBeNull();
      await act(async () => answers[2](false));
      expect(nearby()).toBeNull();
      expect(discover).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  test('leaves Nearby and drops the earlier Station results when the selected Station changes', async () => {
    const answers: Array<(admitted: boolean) => void> = [];
    const discover = vi.fn(async () => [
      {
        candidateVersion: 1 as const,
        name: 'Nearby Studio',
        url: 'https://studio.example',
        source: 'tailnet' as const,
        discoveredAt: Date.now(),
      },
    ]);
    const unregister = registerConnectionCandidateProvider({
      id: 'test.desktop-nearby-reset',
      available: () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        }),
      discover,
    });
    try {
      const view = mount();
      await waitFor(() => expect(answers).toHaveLength(1));
      // No scan before the selected Station admits Nearby.
      expect(discover).not.toHaveBeenCalled();
      await act(async () => answers[0](true));
      fireEvent.click(screen.getByRole('button', { name: 'Nearby Stations' }));
      await screen.findByRole('button', {
        name: 'Request access to Nearby Studio',
      });
      expect(discover).toHaveBeenCalledOnce();

      const seededConnections = wire.useConnections.getMockImplementation()!;
      wire.useConnections.mockImplementation(() => {
        const seeded = seededConnections();
        return {
          ...seeded,
          activeConnection: { ...seeded.activeConnection, id: 'other-station' },
        };
      });
      view.rerender(
        <QueryClientProvider client={view.client}>
          <ConnectStationDialog {...view.props} />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(answers).toHaveLength(2));
      expect(
        screen.queryByRole('button', {
          name: 'Request access to Nearby Studio',
        }),
      ).toBeNull();
      expect(
        screen
          .getByRole('button', { name: 'Station address' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      // Admitted again: offered, but nothing scans until it is chosen.
      await act(async () => answers[1](true));
      expect(
        screen.getByRole('button', { name: 'Nearby Stations' }),
      ).toBeTruthy();
      expect(discover).toHaveBeenCalledOnce();
    } finally {
      unregister();
    }
  });

  test('serializes nearby Station identification before requesting access', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(() => new Promise(() => {})) },
    });
    let finishIdentification!: () => void;
    wire.compatibility.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishIdentification = () =>
            resolve({ blocking: false, verdict: 'compatible' });
        }),
    );
    const discover = vi.fn(async () => [
      {
        candidateVersion: 1 as const,
        name: 'Nearby Studio',
        url: 'https://studio.example',
        source: 'tailnet' as const,
        discoveredAt: Date.now(),
      },
      {
        candidateVersion: 1 as const,
        name: 'Other Studio',
        url: 'https://other.example',
        source: 'tailnet' as const,
        discoveredAt: Date.now(),
      },
    ]);
    const unregister = registerConnectionCandidateProvider({
      id: 'test.nearby',
      discover,
    });
    const view = mount();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Nearby Stations' }));
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Request access to Nearby Studio',
        }),
      );
      await waitFor(() => expect(wire.compatibility).toHaveBeenCalledOnce());
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', {
            name: 'Request access to Other Studio',
          }),
        );
      });
      expect(wire.compatibility).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Scan QR' }));
      await act(async () => {
        wire.qrScanner.mock.calls.at(-1)![0].onScan(
          encodeDevicePairingPayload({
            protocolVersion: 1,
            environmentId: 'other-station',
            offerId: 'scan-offer',
            challenge: 'scan-challenge',
            endpoint: 'https://scanned.example',
            scope: 'orchestration:read',
            expiresAt: Date.now() + 60_000,
          }),
        );
      });
      expect(wire.compatibility).toHaveBeenCalledOnce();
      await act(async () => finishIdentification());
      await screen.findByText('remote-station');
      expect(discover).toHaveBeenCalledOnce();
      expect(wire.compatibility).toHaveBeenCalledWith(
        'https://studio.example',
        expect.any(AbortSignal),
      );
      expect(wire.start).not.toHaveBeenCalled();
      expect(wire.commit).not.toHaveBeenCalled();
      expect(wire.select).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      unregister();
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  test('Connect for tasks goes through approval without adding this device or switching Stations', async () => {
    const setup = render(
      <NavigationProvider>
        <StationPeerSetup canEnroll />
      </NavigationProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect for tasks' }));
    const intent = consumePendingConnectionsModal();
    expect(intent?.mode).toBe('connect-station');
    setup.unmount();
    mount(false, undefined, intent ?? {});
    expect(
      screen.getByText(
        'Ask the receiving Station’s operator to approve task access.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Station address', pressed: true }),
    ).toBeTruthy();
    await identify();
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    expect(
      screen.getByRole('checkbox', {
        name: /Let Kontour send work/,
        checked: true,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('checkbox', {
        name: /from this device/,
        checked: false,
      }),
    ).toBeTruthy();
    expect(wire.start).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Check approval' }),
    );
    await screen.findByText(/Task connection saved/);
    expect(
      sessionStorage.getItem(
        'station-peer-enrollment:https://controller.test:controller-authority:https://destination.test:remote-station',
      ),
    ).toBeNull();
    expect(wire.start).toHaveBeenCalledOnce();
    expect(wire.complete).toHaveBeenCalledOnce();
    expect(wire.joinPanel).not.toHaveBeenCalled();
    expect(wire.commit).not.toHaveBeenCalled();
    expect(wire.select).not.toHaveBeenCalled();
  });

  test('a long Station address works without a Fleet name', async () => {
    const address =
      'https://office-mac-on-the-other-side-of-town.example-tailnet.ts.net';
    mount();
    await identify(address);
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledOnce());
    expect(wire.start.mock.calls[0][1].apiBase).toBe(address);
    expect(wire.start.mock.calls[0][1]).not.toHaveProperty('label');
  });

  test('a long suggested name can be corrected before either request starts', async () => {
    mount(true, undefined, {
      mode: 'connect-station',
      address: 'https://destination.test',
      name: 'n'.repeat(65),
    });
    const name = await screen.findByLabelText('Fleet name (optional)');
    const submit = screen.getByRole('button', {
      name: 'Request selected access',
    });
    expect(screen.getByRole('alert').textContent).toContain('64 characters');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(submit).toHaveProperty('disabled', true);
    expect(wire.start).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: 'Office' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(submit);
    await waitFor(() => expect(wire.start).toHaveBeenCalledOnce());
    expect(wire.start.mock.calls[0][1].label).toBe('Office');
  });

  test('after reload only the original sign-in can resume an existing task request', async () => {
    wire.draftRecoveryKey = 'original-sign-in';
    const view = mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await screen.findByRole('button', { name: 'Check approval' });
    const original = wire.start.mock.calls[0][1];
    view.unmount();
    wire.get.mockClear();

    wire.authorityKey = 'second-activation';
    wire.draftRecoveryKey = 'another-sign-in';
    const other = mount();
    await identify();
    expect(
      screen.getByRole('button', { name: 'Request selected access' }),
    ).toBeTruthy();
    expect(wire.get).not.toHaveBeenCalled();
    other.unmount();

    wire.authorityKey = 'third-activation';
    wire.draftRecoveryKey = 'original-sign-in';
    mount();
    await identify();
    await screen.findByRole('button', { name: 'Check approval' });
    expect(wire.get).toHaveBeenCalledWith(
      'https://controller.test',
      original.id,
      expect.objectContaining({
        requestScope: expect.objectContaining({
          authorityKey: 'third-activation',
        }),
      }),
    );
    expect(wire.start).toHaveBeenCalledOnce();
    expect(wire.complete).not.toHaveBeenCalled();
  });

  test('switching back lets the sender recheck a closed request without showing a stale number', async () => {
    wire.draftRecoveryKey = 'original-sign-in';
    mockPendingRequest({ ...pending, matchNumber: '007120' });
    const view = mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await screen.findByText('007 120');
    const original = wire.start.mock.calls[0][1];
    const closeAndSwitch = (authorityKey: string, recoveryKey: string) => {
      wire.authorityKey = authorityKey;
      wire.draftRecoveryKey = recoveryKey;
      view.rerender(
        <QueryClientProvider client={view.client}>
          <ConnectStationDialog {...view.props} isOpen={false} />
        </QueryClientProvider>,
      );
    };
    closeAndSwitch('second-activation', 'another-sign-in');
    expect(screen.queryByText(/destination.test/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Review Station connection' }),
    ).toBeNull();

    closeAndSwitch('third-activation', 'original-sign-in');
    expect(screen.queryByText(/007 120/)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Review Station connection' }),
    );
    expect(view.props.onReopen).not.toHaveBeenCalled();
    const intent = consumePendingConnectionsModal();
    expect(intent).toEqual({
      mode: 'connect-station',
      peerOnly: true,
      address: pending.apiBase,
    });
    view.unmount();

    wire.get.mockImplementation(async (_base, id) => ({
      ...pending,
      id,
      status: 'denied',
    }));
    mount(true, undefined, intent!);
    await screen.findByText('The receiving Station declined this request.');
    expect(wire.get).toHaveBeenCalledWith(
      'https://controller.test',
      original.id,
      expect.objectContaining({
        requestScope: expect.objectContaining({
          authorityKey: 'third-activation',
        }),
      }),
    );
    expect(wire.start).toHaveBeenCalledOnce();
    expect(wire.complete).not.toHaveBeenCalled();
  });

  test('the Fleet name stays with the same request after reopening setup', async () => {
    wire.start.mockRejectedValue(new Error('No response'));
    wire.get.mockRejectedValue(new StationHttpError(404, 'Unknown request'));
    const view = mount();
    await identify();
    fireEvent.change(screen.getByLabelText('Fleet name (optional)'), {
      target: { value: '  Office Mac  ' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await screen.findByRole('button', { name: 'Retry this same request' });
    const original = wire.start.mock.calls[0][1];
    expect(original.label).toBe('Office Mac');
    view.unmount();
    mount();
    await identify();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Retry this same request' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledTimes(2));
    expect(wire.start.mock.calls[1][1]).toEqual(original);
  });

  test('identifies once, requests peer access from the captured controller, and saves Device access independently without activating it', async () => {
    mount();
    await identify();
    fireEvent.click(
      screen.getByLabelText('Use https://destination.test from this device'),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledOnce());
    expect(wire.start).toHaveBeenCalledWith(
      'https://controller.test',
      expect.objectContaining({
        apiBase: 'https://destination.test',
        environmentId: 'remote-station',
      }),
      expect.objectContaining({
        requestScope: expect.objectContaining({
          authorityKey: 'controller-authority',
        }),
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Approve device transport' }),
    );
    await screen.findByText(/Device access saved/);
    expect(wire.commit).toHaveBeenCalledOnce();
    expect(wire.credential).toHaveBeenCalledWith(
      'saved-remote',
      'device-grant',
    );
    expect(wire.select).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check approval' }));
    await screen.findByText(/Task connection saved/);
    expect(wire.start).toHaveBeenCalledOnce();
    expect(wire.select).not.toHaveBeenCalled();
  });

  test('opened with an address from the Station page, identifies it at once and stops at the consent step with both choices as ticked', async () => {
    mount(false, undefined, {
      mode: 'connect-station',
      address: 'https://destination.test',
      deviceSelected: false,
      peerSelected: true,
    });
    await screen.findByText('remote-station');
    // It was not asked for again.
    expect(screen.queryByLabelText('Station address')).toBeNull();
    expect(wire.compatibility).toHaveBeenCalledOnce();
    expect(wire.compatibility).toHaveBeenCalledWith(
      'https://destination.test',
      expect.any(AbortSignal),
    );
    const device = screen.getByLabelText(
      'Use https://destination.test from this device',
    ) as HTMLInputElement;
    const peer = screen.getByLabelText(
      'Let Kontour send work to https://destination.test',
    ) as HTMLInputElement;
    expect(device.checked).toBe(false);
    expect(peer.checked).toBe(true);
    // Nothing was requested on the person's behalf: the dialog's own step, and
    // its own gate, come next.
    expect(wire.start).not.toHaveBeenCalled();
    expect(wire.commit).not.toHaveBeenCalled();
  });

  const savedTaskIntent = {
    address: pending.apiBase,
    name: 'Notes box',
    savedTaskRoute: {
      environmentId: pending.environmentId,
      senderAuthorityKey: 'controller-authority',
    },
  };

  test('a saved Station leads to separate task review without replacing or activating its Device grant', async () => {
    mount(true, undefined, savedTaskIntent);
    await screen.findByText('remote-station');
    const task = screen.getByLabelText(
      'Let Kontour send work to Notes box',
    ) as HTMLInputElement;
    expect(task.checked).toBe(true);
    expect(screen.queryByLabelText(/from this device/)).toBeNull();
    expect(wire.start).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request task access' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledOnce());
    expect(wire.start.mock.calls[0][1]).toMatchObject({
      apiBase: pending.apiBase,
      environmentId: pending.environmentId,
      label: 'Notes box',
    });
    expect(screen.queryByText('Request access for this device')).toBeNull();
    expect(wire.joinPanel).not.toHaveBeenCalled();
    expect(wire.commit).not.toHaveBeenCalled();
    expect(wire.select).not.toHaveBeenCalled();
  });

  test('a saved address that now answers as another Station stops at identification, including on retry', async () => {
    mount(true, undefined, {
      ...savedTaskIntent,
      savedTaskRoute: {
        ...savedTaskIntent.savedTaskRoute,
        environmentId: 'original-station',
      },
    });
    await screen.findByText(
      /A different Station answered at this saved address/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(wire.compatibility).toHaveBeenCalledTimes(2));
    await screen.findByText(
      /A different Station answered at this saved address/,
    );
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(wire.start).not.toHaveBeenCalled();
    expect(wire.joinPanel).not.toHaveBeenCalled();
  });

  test('a new sending sign-in cannot take over a saved task shortcut before it opens', async () => {
    wire.authorityKey = 'another-sign-in';
    mount(true, undefined, savedTaskIntent);
    await screen.findByText(/Station access changed/);
    expect(wire.compatibility).not.toHaveBeenCalled();
    expect(wire.start).not.toHaveBeenCalled();
  });

  test('handed the name typed with the address, labels the Station by it with the address kept under it, and saves its device access under that name', async () => {
    mount(false, undefined, {
      mode: 'connect-station',
      address: 'https://destination.test',
      name: 'Notes box',
      deviceSelected: true,
      peerSelected: true,
    });
    const card = (await screen.findByText('Notes box')).closest(
      '.connect-station-destination',
    ) as HTMLElement;
    // The name leads, and the address stays visible under it.
    expect(within(card).getByText('Notes box').tagName).toBe('STRONG');
    expect(within(card).getByText('https://destination.test')).toBeTruthy();
    expect(within(card).getByText('remote-station')).toBeTruthy();
    // Both choices read with the name, not the address.
    expect(
      screen.getByLabelText('Use Notes box from this device'),
    ).toBeTruthy();
    expect(
      screen.getByLabelText('Let Kontour send work to Notes box'),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledOnce());
    fireEvent.click(
      screen.getByRole('button', { name: 'Approve device transport' }),
    );
    await screen.findByText(/Device access saved/);
    expect(wire.add).toHaveBeenCalledWith(
      'Notes box',
      'https://destination.test',
    );
  });

  test('handed an address, names the Station that sends by the name it reports for itself, never the seeded "Default" label, and the page sentence names the same sender and receiver', async () => {
    // The controlling Station is the seeded entry: its saved label is "Default".
    const seeded = wire.useConnections();
    wire.useConnections.mockImplementation(() => ({
      ...seeded,
      activeConnection: { ...seeded.activeConnection, name: 'Default' },
    }));
    mount(
      false,
      undefined,
      {
        mode: 'connect-station',
        address: 'https://destination.test',
        deviceSelected: false,
        peerSelected: true,
      },
      (client) =>
        client.setQueryData(['system-status', 'https://controller.test'], {
          devicePresentation: { stationName: 'Studio Mac', hostName: 'mac-1' },
        }),
    );
    await screen.findByText('remote-station');
    // The sender is the Station the page says will send, the receiver the
    // Station being opened: the order the page's own sentence uses.
    const peer = screen.getByLabelText(
      'Let Studio Mac send work to https://destination.test',
    ) as HTMLInputElement;
    expect(peer.checked).toBe(true);
    expect(screen.queryByText(/Default/)).toBeNull();
    expect(wire.start).not.toHaveBeenCalled();
  });

  test('without randomUUID, a lost start response retains one request reference across reopening and never issues another start automatically', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    wire.start.mockRejectedValue(
      new Error('Connection lost before reservation was acknowledged'),
    );
    wire.get.mockRejectedValue(new Error('Request reference not found (404)'));
    const first = mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await screen.findByText('Try again in a moment.');
    const reservation = wire.start.mock.calls[0][1].id;
    expect(reservation).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    first.unmount();
    mount();
    await identify();
    await waitFor(() =>
      expect(wire.get).toHaveBeenCalledWith(
        'https://controller.test',
        reservation,
        expect.anything(),
      ),
    );
    expect(wire.start).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('button', { name: 'Request selected access' }),
    ).toBeNull();
    await screen.findByRole('button', { name: 'Retry this same request' });
    const actions = within(
      screen.getByRole('group', { name: 'Peer request actions' }),
    );
    expect(actions.getAllByRole('button')).toHaveLength(2);
    expect(
      actions.queryByRole('button', { name: 'Check approval' }),
    ).toBeNull();
    wire.start.mockImplementation(
      async (
        _base: string,
        input: PeerEnrollmentInput,
      ): Promise<PeerEnrollment> => ({ ...pending, id: input.id }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry this same request' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledTimes(2));
    expect(wire.start.mock.calls[1][1].id).toBe(reservation);
    await screen.findByRole('button', { name: 'Check approval' });
    expect(
      actions.queryByRole('button', { name: 'Retry this same request' }),
    ).toBeNull();
    expect(actions.getAllByRole('button')).toHaveLength(2);
  });

  test('a peer mismatch starts a new reservation and shows its new number', async () => {
    wire.start.mockImplementation(async (_base, input: PeerEnrollmentInput) =>
      wire.start.mock.calls.length === 1
        ? { ...pending, id: input.id, status: 'mismatch' }
        : { ...pending, id: input.id, matchNumber: '007120' },
    );
    wire.get.mockImplementation(async (_base, id) =>
      id === wire.start.mock.calls[0]?.[1].id
        ? { ...pending, id, status: 'mismatch' }
        : { ...pending, id, matchNumber: '007120' },
    );
    mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    const peer = screen.getByRole('region', { name: 'Peer access' });
    expect(await within(peer).findByText('Number didn’t match')).toBeTruthy();
    expect(within(peer).queryByText(/Approval expires/)).toBeNull();
    expect(
      within(peer).queryByRole('group', { name: 'Peer request actions' }),
    ).toBeNull();
    const firstId = wire.start.mock.calls[0]?.[1].id;
    fireEvent.click(within(peer).getByRole('button', { name: 'Ask again' }));
    expect(await within(peer).findByText('007 120')).toBeTruthy();
    expect(wire.start).toHaveBeenCalledTimes(2);
    const secondId = wire.start.mock.calls[1]?.[1].id;
    expect(secondId).not.toBe(firstId);
    expect(wire.start.mock.calls[1]?.[1]).toMatchObject({
      apiBase: 'https://destination.test',
      environmentId: 'remote-station',
    });
    expect(
      sessionStorage.getItem(
        'station-peer-enrollment:https://controller.test:controller-authority:https://destination.test:remote-station',
      ),
    ).toContain(secondId);
    expect(wire.complete).not.toHaveBeenCalled();
    expect(wire.cancel).not.toHaveBeenCalled();
  });

  test.each(['browser', 'desktop'])(
    'keeps receiver approval separate from the %s sender review',
    async (surface) => {
      wire.observation.mockResolvedValue({
        grant: { kind: 'device', grantedScopes: ['access:manage'] },
      });
      wire.eligible.mockResolvedValue(true);
      const reviewUrl =
        surface === 'browser'
          ? 'https://controller.test:48102/consent/review-id'
          : null;
      const review = {
        ...pending,
        matchNumber: undefined,
        status: 'awaiting-owner',
        ownerReview: { id: 'review-id', reviewUrl },
      };
      wire.start.mockImplementation(async (_base, { id }) => ({
        ...review,
        id,
      }));
      wire.get.mockImplementation(async (_base, id) => ({ ...review, id }));
      const popup = vi.spyOn(window, 'open').mockReturnValue(null);
      try {
        const { client } = mount();
        await identify();
        const request = screen.getByRole('button', {
          name: 'Request selected access',
        });
        await waitFor(() => expect(request).toHaveProperty('disabled', false));
        fireEvent.click(request);
        const open = await screen.findByRole('button', {
          name: reviewUrl ? 'Review in a new tab' : 'Review in the desktop app',
        });
        expect(
          screen.queryByRole('button', { name: 'Check approval' }),
        ).toBeNull();
        expect(wire.complete).not.toHaveBeenCalled();
        wire.get.mockImplementation(async (_base, id) => ({ ...pending, id }));
        fireEvent.click(open);
        if (reviewUrl) {
          expect(popup).toHaveBeenCalledWith(
            reviewUrl,
            '_blank',
            'noopener,noreferrer',
          );
          expect(wire.broker).not.toHaveBeenCalled();
          await act(async () => {
            await client.invalidateQueries({ queryKey: ['peer-enrollments'] });
          });
        } else {
          expect(wire.broker).toHaveBeenCalledWith('review-id');
          expect(popup).not.toHaveBeenCalled();
        }
        expect(
          await screen.findByRole('button', { name: 'Check approval' }),
        ).toBeTruthy();
        expect(wire.complete).not.toHaveBeenCalled();
      } finally {
        popup.mockRestore();
      }
    },
  );

  test.each(['untrusted address', 'native failure'])(
    'keeps review recoverable after a %s',
    async (reason) => {
      const reviewUrl =
        reason === 'untrusted address'
          ? 'https://elsewhere.test/consent/review-id'
          : null;
      const review = {
        ...pending,
        status: 'awaiting-owner',
        ownerReview: { id: 'review-id', reviewUrl },
      };
      wire.start.mockImplementation(async (_base, { id }) => ({
        ...review,
        id,
      }));
      wire.get.mockImplementation(async (_base, id) => ({ ...review, id }));
      wire.broker.mockRejectedValue(new Error('Dialog unavailable'));
      mount();
      await identify();
      fireEvent.click(
        screen.getByRole('button', { name: 'Request selected access' }),
      );
      if (reviewUrl) {
        await screen.findByText('Check the review address');
        expect(
          screen.queryByRole('button', { name: 'Review in a new tab' }),
        ).toBeNull();
      } else {
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Review in the desktop app',
          }),
        );
        await screen.findByText('Couldn’t open the review');
      }
      expect(
        screen.getByRole('button', { name: 'Cancel task request' }),
      ).toHaveProperty('disabled', false);
      expect(wire.complete).not.toHaveBeenCalled();
    },
  );

  test('starting a peer request waits for its reservation before reading status', async () => {
    const start = deferred<PeerEnrollment>();
    wire.start.mockReturnValueOnce(start.promise);
    wire.get.mockImplementation(async (_base, id) => ({
      ...pending,
      id,
      status: 'mismatch',
    }));
    mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledOnce());
    expect(wire.get).not.toHaveBeenCalled();
    const id = wire.start.mock.calls[0]?.[1].id;
    await act(async () =>
      start.resolve({ ...pending, id, status: 'mismatch' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Ask again' }),
    ).toBeTruthy();
    expect(screen.queryByText(/Couldn't read the request status/)).toBeNull();
  });

  test.each(['device', 'unavailable'])(
    'keeps Device pairing independent when the sender authority is %s',
    async (kind) => {
      if (kind === 'device')
        wire.observation.mockResolvedValue({
          grant: { kind: 'device', grantedScopes: ['access:manage'] },
        });
      else wire.observation.mockRejectedValue(new Error('offline'));
      mount(false);
      await identify();
      await screen.findByText(
        kind === 'device'
          ? /An operator on Kontour can connect/
          : /Couldn’t check task access/,
      );
      expect(wire.observation).toHaveBeenCalledWith(
        'https://controller.test',
        expect.objectContaining({
          requestScope: expect.objectContaining({
            authorityKey: 'controller-authority',
          }),
        }),
      );
      expect(screen.getByLabelText(/Let Kontour send work/)).toHaveProperty(
        'disabled',
        true,
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Request selected access' }),
      );
      await screen.findByRole('button', { name: 'Approve device transport' });
      expect(wire.start).not.toHaveBeenCalled();
    },
  );

  test('an operator refusal keeps the peer reference while Device pairing remains available', async () => {
    wire.start.mockRejectedValue(
      new StationHttpError(403, 'insufficient_scope'),
    );
    wire.get.mockRejectedValue(new StationHttpError(403, 'Forbidden'));
    mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await screen.findByText(
      'Task setup needs the original sign-in on Kontour.',
    );
    const reservation = wire.start.mock.calls[0][1].id;
    expect(
      sessionStorage.getItem(
        'station-peer-enrollment:https://controller.test:controller-authority:https://destination.test:remote-station',
      ),
    ).toContain(reservation);
    expect(screen.queryByText(/Request outcome unknown/)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request access for this device' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Approve device transport' }),
    );
    await screen.findByText(/Device access saved/);
    expect(wire.commit).toHaveBeenCalledOnce();
    expect(wire.start).toHaveBeenCalledOnce();
    expect(wire.select).not.toHaveBeenCalled();
  });

  test('a saved destination conflict explains recovery without asking for approval again', async () => {
    const result = {
      ...pending,
      status: 'failed',
      error:
        'A connection to this Station is already saved. Review its access in Other Stations.',
    };
    wire.start.mockResolvedValue(result);
    wire.get.mockResolvedValue(result);
    mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await screen.findByText(result.error);
    expect(screen.queryByText(/Approval expires/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check approval' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose another Station' }),
    );
    await identify();
    expect(
      screen.getByRole('button', { name: 'Request selected access' }),
    ).toHaveProperty('disabled', false);
    expect(wire.start).toHaveBeenCalledOnce();
    expect(wire.complete).not.toHaveBeenCalled();
  });

  test('confirmed peer cancellation allows another destination without restarting setup', async () => {
    wire.cancel.mockImplementation(async (_base, id) => ({
      ...pending,
      id,
      status: 'cancelled',
    }));
    mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await screen.findByText('Waiting for https://destination.test to approve.');
    wire.complete.mockRejectedValueOnce(new StationHttpError(403, 'Forbidden'));
    fireEvent.click(screen.getByRole('button', { name: 'Check approval' }));
    await screen.findByText(
      'Task setup needs the original sign-in on Kontour.',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel task request' }),
    );
    await screen.findByText('Task connection request cancelled.');
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose another Station' }),
    );
    expect(screen.getByLabelText('Station address')).toBeTruthy();
    await identify('https://another.test');
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledTimes(2));
    expect(wire.start.mock.calls[1][1].id).not.toBe(
      wire.start.mock.calls[0][1].id,
    );
    expect(wire.start.mock.calls[1][1].apiBase).toBe('https://another.test');
  });

  test('an authority change blocks new grants while keeping the reviewed destination visible', async () => {
    const mounted = mount();
    await identify();
    wire.stale = true;
    mounted.rerender(
      <QueryClientProvider client={mounted.client}>
        <ConnectStationDialog {...mounted.props} />
      </QueryClientProvider>,
    );
    expect(screen.getByText('remote-station')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Request selected access' }),
    ).toHaveProperty('disabled', true);
    expect(wire.start).not.toHaveBeenCalled();
  });
  test('a refused status read withdraws cached approval instead of presenting it as current', async () => {
    mockPendingRequest({ ...pending, matchNumber: '007120' });
    const mounted = mount();
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    await waitFor(() => expect(wire.start).toHaveBeenCalledOnce());
    await screen.findByText('Waiting for https://destination.test to approve.');
    expect(
      screen.getByText('Whoever approves types this number.'),
    ).toBeTruthy();
    expect(screen.getByText('Where to approve it')).toBeTruthy();
    expect(
      screen.getByText('At the top of Manage Station › Devices with access'),
    ).toBeTruthy();
    expect(screen.getByText('007 120')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Close Station setup' }),
    );
    expect(mounted.props.onClose).toHaveBeenCalledOnce();
    mounted.rerender(
      <QueryClientProvider client={mounted.client}>
        <ConnectStationDialog {...mounted.props} isOpen={false} />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Waiting for approval · 007 120')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Review Station connection' }),
    );
    expect(mounted.props.onReopen).toHaveBeenCalledOnce();
    mounted.rerender(
      <QueryClientProvider client={mounted.client}>
        <ConnectStationDialog {...mounted.props} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check approval' }));
    await screen.findByText(/Task connection saved/);
    expect(screen.queryByText(/007 120/)).toBeNull();
    wire.get.mockRejectedValue(new Error('Operator access denied'));
    await act(async () => {
      await mounted.client.invalidateQueries({
        queryKey: ['peer-enrollments'],
      });
    });
    await screen.findByText(/Couldn't read the request status/);
    expect(screen.queryByText(/Task connection saved/)).toBeNull();
    expect(
      screen.queryByText('Waiting for https://destination.test to approve.'),
    ).toBeNull();
    expect(wire.start).toHaveBeenCalledOnce();
  });
  test('a first Device can identify and pair without a controller scope while peer enrollment stays unavailable', async () => {
    wire.unbound = true;
    const values = new Map<string, string>();
    const storage: StorageAdapter = {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => {
        values.set(key, value);
      },
      remove: (key) => {
        values.delete(key);
      },
    };
    const store = new ConnectionStore({ storage, credentialStorage: storage });
    mount(false, store);
    await identify();
    expect(screen.queryByText(/Station access changed/)).toBeNull();
    // No controlling Station: nothing to name, no peer choice to weigh, and
    // so no second confirmation before the one Device request.
    expect(document.body.textContent).not.toContain('No controlling Station');
    expect(screen.queryByText(/Sending Station:/)).toBeNull();
    expect(screen.queryByLabelText(/send work to/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Request selected access' }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Approve device transport' }),
    );
    await screen.findByText(/Device access saved/);
    const paired = store
      .getAll()
      .find((connection) => connection.url === 'https://destination.test');
    expect(paired?.environmentId).toBe('remote-station');
    expect(store.getCredential(paired!.id)).toBe('device-grant');
    expect(wire.start).not.toHaveBeenCalled();
    expect(wire.get).not.toHaveBeenCalled();
  });

  test.each([false, true])(
    'Device status follows this request through waiting and completion even with a previous credential (%s)',
    async (alreadySaved) => {
      wire.unbound = true;
      const values = new Map<string, string>();
      const storage: StorageAdapter = {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          values.set(key, value);
        },
        remove: (key) => {
          values.delete(key);
        },
      };
      const store = new ConnectionStore({
        storage,
        credentialStorage: storage,
      });
      globalThis.localStorage.clear();
      if (alreadySaved) {
        const original = store.add('Notes box', pending.apiBase);
        store.setCredential(original.id, 'old-grant');
        store.add('Controller', 'https://controller.test');
        store.setActive(
          store.getAll().find((row) => row.url === 'https://controller.test')!
            .id,
        );
      }
      const view = mount(false, store);
      const report = (
        requestId: string,
        endpoint = pending.apiBase,
        denied = false,
      ) =>
        view.rerender(
          <QueryClientProvider client={view.client}>
            <ConnectionsProvider store={store}>
              <ConnectStationDialog
                {...view.props}
                deviceRequestOutcome={
                  denied
                    ? {
                        requestId,
                        endpoint,
                        status: 'failed',
                        message: 'Notes box declined this request.',
                      }
                    : { requestId, endpoint, status: 'saved' }
                }
              />
            </ConnectionsProvider>
          </QueryClientProvider>,
        );
      const address = screen.getByLabelText('Station address');
      expect(address.getAttribute('inputmode')).toBe('url');
      expect(address.getAttribute('autocapitalize')).toBe('none');
      fireEvent.change(address, {
        target: { value: 'https://destination.test' },
      });
      // Return in the field submits, like Continue.
      fireEvent.submit(address.closest('form')!);
      await screen.findByText('remote-station');

      fireEvent.click(
        screen.getByRole('button', { name: 'Submit device request' }),
      );
      expect(
        await screen.findByText(
          'Waiting for approval on https://destination.test…',
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/Device access requested/)).toBeNull();

      expect(screen.queryByText(/Device access saved/)).toBeNull();
      report('other-request');
      expect(screen.queryByText(/Device access saved/)).toBeNull();
      report('request-id', 'https://other.test');
      expect(screen.queryByText(/Device access saved/)).toBeNull();
      act(() => clearPendingExchange(pending.apiBase, 'direct'));
      await screen.findByText(/Check Stations for the outcome/);
      expect(screen.queryByText(/Device access saved/)).toBeNull();

      report('request-id', pending.apiBase, true);
      expect(screen.getByText('Notes box declined this request.')).toBeTruthy();
      expect(screen.queryByText(/Device access saved/)).toBeNull();

      // A store change alone cannot prove that the shell completed this request.
      const target = store
        .getAll()
        .find((connection) => connection.url === 'https://destination.test')!;
      act(() => {
        store.setCredential(target.id, 'device-grant');
      });
      expect(screen.queryByText(/Device access saved/)).toBeNull();
      report('request-id');
      expect(
        await screen.findByText(
          'Device access saved. This Station is available in Stations.',
        ),
      ).toBeTruthy();
      globalThis.localStorage.clear();
    },
  );

  test.each(['immediate', 'pending'] as const)(
    'approved same-identity endpoint replacement binds the credential to the approved origin (%s)',
    async (mode) => {
      const values = new Map<string, string>();
      const storage: StorageAdapter = {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          values.set(key, value);
        },
        remove: (key) => {
          values.delete(key);
        },
      };
      const store = new ConnectionStore({
        storage,
        credentialStorage: storage,
      });
      const controller = store.add('Kontour', 'https://controller.test');
      const original = store.add(
        'Original destination',
        'https://old-destination.test',
      );
      store.reconcileHandshake(original.id, {
        environmentId: 'remote-station',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      });
      store.setCredential(original.id, 'old-origin-grant');
      const view = mount(false, store);
      await identify();
      if (mode === 'immediate') {
        fireEvent.click(
          screen.getByRole('button', { name: 'Request selected access' }),
        );
        fireEvent.click(
          screen.getByRole('button', { name: 'Approve device transport' }),
        );
        await screen.findByText(/Device access saved/);
      } else {
        fireEvent.click(
          screen.getByRole('button', { name: 'Request selected access' }),
        );
        fireEvent.click(
          screen.getByRole('button', { name: 'Submit device request' }),
        );
        const pendingExchange: PendingPairingExchange =
          view.props.onApprovalPending.mock.calls[0][0];
        expect(
          store
            .getAll()
            .find(
              (connection) =>
                connection.id === pendingExchange.targetConnectionId,
            )?.url,
        ).toBe('https://destination.test');
        const deviceResult: PairingResult = {
          endpoint: pendingExchange.endpoint,
          environmentId: 'remote-station',
          clientInstanceId: '14f53f4b-156e-4c9d-a810-f161d519631d',
          browserSession: false,
          credential: 'device-grant',
          device: {
            id: 'device',
            name: 'Browser',
            kind: 'device',
            scope: 'orchestration:read',
            createdAt: 1,
            activityTracking: 'tracked-since-issued',
            lastSeenFrom: null,
            usageCount: 0,
            lastActiveDay: null,
            revokedAt: null,
            revocation: { state: 'not-revoked' },
          },
        };
        wire.completePending.mockImplementation(
          async (_pending, options: { completePaired: CompletePaired }) => {
            const committed = await options.completePaired(deviceResult, {
              signal: new AbortController().signal,
            });
            expect(committed).toEqual({ status: 'completed' });
            return { status: 'paired', result: deviceResult };
          },
        );
        const completed = vi.fn();
        render(
          <ConnectionsProvider store={store}>
            <PendingPairingReconciler
              pending={pendingExchange}
              onCompleted={completed}
              onTerminalFailure={vi.fn()}
              onConnectionWaiting={vi.fn()}
              onApprovalWaiting={vi.fn()}
              onIndeterminate={vi.fn()}
            />
          </ConnectionsProvider>,
        );
        await waitFor(() => expect(completed).toHaveBeenCalledOnce());
      }
      const bound = store
        .getAll()
        .find((connection) => connection.environmentId === 'remote-station');
      expect(bound?.url).toBe('https://destination.test');
      expect(store.getCredential(bound!.id)).toBe('device-grant');
      expect(store.getActive()?.id).toBe(controller.id);
      act(() => {
        store.setActive(bound!.id);
      });
      setClientCredentialResolver(() => ({
        origin: store.getActive()!.url,
        credential: store.getCredential(store.getActive()!.id) ?? undefined,
      }));
      const transport = vi.mocked(fetch);
      transport.mockClear();
      transport.mockImplementation(
        async () => new Response('{}', { status: 200 }),
      );
      await getJson('https://destination.test/api/health');
      await getJson('https://old-destination.test/api/health');
      const requests = transport.mock.calls;
      expect(new Headers(requests[0][1]?.headers).get('Authorization')).toBe(
        'Bearer device-grant',
      );
      expect(
        new Headers(requests[1][1]?.headers).get('Authorization'),
      ).toBeNull();
      view.unmount();
    },
  );

  test.each(['https://controller.test', 'https://destination.test'])(
    'selected Station preflight keeps Device access and never starts a replacement at %s',
    async (address) => {
      const values = new Map<string, string>();
      const storage: StorageAdapter = {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          values.set(key, value);
        },
        remove: (key) => {
          values.delete(key);
        },
      };
      const store = new ConnectionStore({
        storage,
        credentialStorage: storage,
      });
      const controlling = store.add('Kontour', 'https://controller.test');
      store.reconcileHandshake(controlling.id, {
        environmentId: 'remote-station',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      });
      store.setCredential(controlling.id, 'controlling-origin-grant');
      mount(true, store);
      await identify(address);
      expect(screen.getByLabelText(/Let Kontour send work/)).toHaveProperty(
        'disabled',
        true,
      );
      expect(screen.getByText(/already using this Station/)).toBeTruthy();
      expect(
        screen.getByLabelText(`Use ${address} from this device`),
      ).toHaveProperty('disabled', true);
      expect(
        screen.getByRole('button', { name: 'Request selected access' }),
      ).toHaveProperty('disabled', true);
      fireEvent.click(
        screen.getByRole('button', { name: 'Request selected access' }),
      );
      expect(
        screen.queryByRole('button', { name: 'Approve device transport' }),
      ).toBeNull();
      expect(wire.start).not.toHaveBeenCalled();
      expect(
        vi
          .mocked(fetch)
          .mock.calls.every(([url]) =>
            String(url).includes('/.well-known/station/v1'),
          ),
      ).toBe(true);
      expect(store.getActive()?.url).toBe('https://controller.test');
      expect(store.getCredential(controlling.id)).toBe(
        'controlling-origin-grant',
      );
    },
  );

  test.each([
    ['immediate', 'https://controller.test'],
    ['pending', 'https://controller.test'],
    ['immediate', 'https://destination.test'],
    ['pending', 'https://destination.test'],
  ] as const)(
    'approved Device access cannot replace the selected controller (%s at %s)',
    async (mode, address) => {
      const values = new Map<string, string>();
      const storage: StorageAdapter = {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          values.set(key, value);
        },
        remove: (key) => {
          values.delete(key);
        },
      };
      const store = new ConnectionStore({
        storage,
        credentialStorage: storage,
      });
      const controlling = store.add('Kontour', 'https://controller.test');
      store.reconcileHandshake(controlling.id, {
        environmentId: 'remote-station',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      });
      store.setCredential(controlling.id, 'controlling-origin-grant');
      const target =
        address === 'https://controller.test'
          ? controlling
          : store.add('Approved address', address);
      wire.useConnections.mockImplementation(wire.actualUseConnections!);
      const result: PairingResult = {
        endpoint: address,
        environmentId: 'remote-station',
        clientInstanceId: '14f53f4b-156e-4c9d-a810-f161d519631d',
        browserSession: false,
        credential: 'replacement-device-grant',
        device: {
          id: 'replacement-device',
          name: 'Browser',
          kind: 'device',
          scope: 'orchestration:read',
          createdAt: 1,
          activityTracking: 'tracked-since-issued',
          lastSeenFrom: null,
          usageCount: 0,
          lastActiveDay: null,
          revokedAt: null,
          revocation: { state: 'not-revoked' },
        },
      };
      if (mode === 'immediate') {
        const { result: owner } = renderHook(() => useConnections(), {
          wrapper: ({ children }) => (
            <ConnectionsProvider store={store}>{children}</ConnectionsProvider>
          ),
        });
        await expect(
          completeVerifiedPairing(
            owner.current,
            {
              connectionId: target.id,
              name: target.name,
              endpoint: address,
              activate: false,
              bindApprovedEndpoint: true,
            },
            result,
          ),
        ).rejects.toMatchObject({ name: 'PairingControllerEndpointConflict' });
      } else {
        const pendingExchange: PendingPairingExchange = {
          endpoint: address,
          expectedEnvironmentId: 'remote-station',
          offerId: 'offer',
          proof: 'request-proof',
          requestId: 'approved-request',
          expiresAt: Date.now() + 60_000,
          browserSession: false,
          requestKind: 'direct',
          targetConnectionId: target.id,
          activateConnection: false,
        };
        wire.completePending.mockImplementation(
          async (_pending, options: { completePaired: CompletePaired }) => {
            const outcome = await options.completePaired(result, {
              signal: new AbortController().signal,
            });
            expect(outcome.status).toBe('failed');
            return {
              status: 'post-exchange-failed',
              failure:
                outcome.status === 'failed' ? outcome.failure : undefined,
            };
          },
        );
        const failure = vi.fn();
        render(
          <ConnectionsProvider store={store}>
            <PendingPairingReconciler
              pending={pendingExchange}
              onCompleted={vi.fn()}
              onTerminalFailure={failure}
              onConnectionWaiting={vi.fn()}
              onApprovalWaiting={vi.fn()}
              onIndeterminate={vi.fn()}
            />
          </ConnectionsProvider>,
        );
        await waitFor(() => expect(failure).toHaveBeenCalledOnce());
        expect(failure.mock.calls[0][1]).toContain(
          'Use Reconnect or Request access',
        );
      }
      expect(store.getActive()?.url).toBe('https://controller.test');
      expect(store.getCredential(controlling.id)).toBe(
        'controlling-origin-grant',
      );
      if (target.id !== controlling.id) {
        expect(
          store.getAll().find((connection) => connection.id === target.id)
            ?.environmentId,
        ).toBeNull();
        expect(store.getCredential(target.id)).toBeNull();
      }
      setClientCredentialResolver(() => ({
        origin: store.getActive()!.url,
        credential: store.getCredential(store.getActive()!.id) ?? undefined,
      }));
      const transport = vi.mocked(fetch);
      transport.mockClear();
      transport.mockImplementation(
        async () => new Response('{}', { status: 200 }),
      );
      await getJson('https://controller.test/api/health');
      await getJson('https://destination.test/api/health');
      expect(
        new Headers(transport.mock.calls[0][1]?.headers).get('Authorization'),
      ).toBe('Bearer controlling-origin-grant');
      expect(
        new Headers(transport.mock.calls[1][1]?.headers).get('Authorization'),
      ).toBeNull();
    },
  );
  test('an unreadable cross-origin browser handshake explains origin configuration without declaring the receiver unreachable or submitting enrollment', async () => {
    wire.compatibility.mockResolvedValue({
      blocking: true,
      verdict: 'unknown',
      reason:
        'Station compatibility could not be verified because the host could not be reached.',
    });
    mount(false);
    fireEvent.change(screen.getByLabelText('Station address'), {
      target: { value: 'https://destination.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('region', { name: 'Browser connection help' });
    expect(screen.getByRole('alert').textContent).toContain(
      'This browser could not verify',
    );
    expect(screen.getByRole('alert').textContent).not.toContain(
      'host could not be reached',
    );
    expect(
      screen.getByText(`--allowed-origin=${window.location.origin}`),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', {
        name: 'open the destination Station directly',
      }),
    ).toHaveProperty('href', 'https://destination.test/');
    expect(
      screen.getByText('Station didn’t send an access request.'),
    ).toBeTruthy();
    expect(wire.start).not.toHaveBeenCalled();
    expect(wire.commit).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Approve device transport' }),
    ).toBeNull();
  });
  test('a browser page never sends a cross-origin Device request: it points to the Station’s own address, saves no grant, and says it is saved there', async () => {
    localStorage.clear();
    wire.joinPanel.mockImplementation(wire.actualJoinPanel!);
    const transport = vi.mocked(fetch);
    transport.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/.well-known/station/v1')
        return Response.json({ environmentId: 'remote-station' });
      throw new Error(`Unexpected request ${url.pathname}`);
    });
    mount(false);
    await identify();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request selected access' }),
    );
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
    expect(
      screen.getByText('No code? Ask from the Station’s own address'),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Open destination.test' }),
    ).toHaveProperty('href', 'https://destination.test/');
    expect(
      screen.getByText(
        'It opens in a new tab and is saved there, not in Stations you can open here. Use a code to add it here.',
      ),
    ).toBeTruthy();
    // Nothing was sent: the device knew before it asked.
    expect(
      transport.mock.calls.some(([url]) =>
        String(url).endsWith('/pairing/access-request'),
      ),
    ).toBe(false);
    expect(wire.start).not.toHaveBeenCalled();
    expect(wire.commit).not.toHaveBeenCalled();
    expect(wire.credential).not.toHaveBeenCalled();
    expect(wire.select).not.toHaveBeenCalled();
    localStorage.clear();
  });

  test('a pasted host app link identifies its Station; an expired one says it expired and asks nothing', async () => {
    const offer = (expiresAt: number) =>
      encodeDevicePairingPayload({
        protocolVersion: 1,
        environmentId: 'remote-station',
        offerId: 'pasted-offer',
        challenge: 'pasted-challenge',
        endpoint: 'https://destination.test',
        scope: 'orchestration:read',
        expiresAt,
      });
    // The link the host's QR shows and **Copy link** copies, for either app.
    const appLink = (payload: string) =>
      `station-nightly://pair?linkVersion=1&clientChannel=nightly&payload=${encodeURIComponent(payload)}`;
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Pairing code' }));

    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: appLink(offer(Date.now() - 1_000)) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText(
        'This pairing code expired. Make a new one on the Station.',
      ),
    ).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: appLink(offer(Date.now() + 60_000)) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('remote-station');
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain(
      'https://destination.test',
    );
  });

  test('without a camera API the dialog offers no Scan QR method and no camera error', () => {
    expect(navigator.mediaDevices).toBeUndefined();
    mount();

    expect(screen.queryByRole('button', { name: 'Scan QR' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Pairing code' })).toBeTruthy();
    expect(screen.queryByText(/Camera error/)).toBeNull();
  });

  test('a scan whose capture finds no camera falls to the pairing code method without an error', async () => {
    const getUserMedia = vi.fn(async () => {
      throw Object.assign(new Error('Requested device not found'), {
        name: 'NotFoundError',
      });
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    try {
      mount();
      fireEvent.click(screen.getByRole('button', { name: 'Scan QR' }));

      const code = await screen.findByLabelText('Pairing code');
      expect(code.tagName).toBe('TEXTAREA');
      expect(getUserMedia).toHaveBeenCalledOnce();
      expect(
        screen
          .getByRole('button', { name: 'Pairing code' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(screen.queryByRole('button', { name: 'Scan QR' })).toBeNull();
      expect(screen.queryByText(/Camera error|not found/)).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });
});
