/**
 * @vitest-environment jsdom
 */

import {
  ConnectionStore,
  ConnectionsProvider,
  type PendingPairingExchange,
  type SavedConnection,
} from '@kontourai/station-connect';
import { PAIRING_LINK_REMEDY } from '@kontourai/station-connect/pairing-deep-link';
import type { TelemetryPublisherStatus } from '@kontourai/station-contracts/product-telemetry';
import {
  authenticatedFetch,
  getJson,
  mutateJson,
  type SystemStatus,
} from '@kontourai/station-sdk';
import {
  QueryClient,
  QueryClientProvider,
  useIsFetching,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { type ReactNode, useEffect } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NotificationContainer } from '../components/notifications/NotificationContainer';
import { StationDetailsHost } from '../components/notifications/StationConditions';
import { openStationDetails } from '../components/notifications/stationDetailsEvents';
import { SHARING_LABELS } from '../components/UsageSharingChoices';
import { BrowserSessionRemoved } from '../contexts/BrowserSessionContext';
import { BANNER_IDS, bannerStore } from '../contexts/banner-store';
import type { ToastOptions } from '../contexts/ToastContext';
import type { BundledServerStatus } from '../platform/native';
import type { LocalServiceOffer } from '../platform/native/localServiceOffer';
import { invokeTauri } from '../platform/native/tauriInvoke';

function StationDetailsSurface() {
  useEffect(() => openStationDetails());
  return <StationDetailsHost />;
}

let currentStatus: SystemStatus | null = null;
let isLoading = false;
let isPending: boolean | undefined;
let isError = false;
let queryFailureReason: unknown = null;
let credentialState: 'saved' | 'required' = 'saved';
let lastSuccessAt: number | undefined;
let lastError:
  | {
      reason: 'authentication-failed' | 'unreachable' | 'awaiting-approval';
      at: number;
    }
  | undefined;
let activeConnectionUrl = 'http://localhost:3242';
let activeConnectionId = 'tailnet-station';
let activeCredentialRef: { kind: string; id: string } | undefined;
let connections: unknown[] = [];
let reconnectLocal: (() => Promise<boolean>) | undefined;
let renderHostConnectionDetails:
  | ((connection: SavedConnection) => ReactNode)
  | undefined;
let renderRealConnectionManager = false;
let configData: any;
let bundledStatus: BundledServerStatus | null = null;
let platformProfile = {
  isTauri: false,
  target: 'web' as string,
  isMobile: false,
  isDesktop: false,
  supervisesBundledServer: false,
};
const navigate = vi.fn();
let currentPathname = '/';
const refetch = vi.fn();
const forceRefetch = vi.fn();
const restartBundledServerMock = vi.fn(() => Promise.resolve(true));
const toastMocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  upsertToast: vi.fn(),
  dismissToast: vi.fn(),
}));
const primeNativeNotificationsMock = vi.hoisted(() => vi.fn());
const pairingDeepLinkHookMock = vi.hoisted(() => ({
  options: undefined as
    | {
        onPairingPayload: (payload: string) => void;
        onError: (message: string) => void;
      }
    | undefined,
}));
let bootstrapRecoveryError: string | undefined;
const noSavedRelayProfiles: never[] = [];

vi.mock('../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({
    data: currentStatus,
    isLoading,
    isPending,
    isError,
    // archive#1818: while `isConnectPending` is true
    // (still retrying), the real `@tanstack/query-core` reducer only ever
    // populates `failureReason` — `error` is set exclusively by the
    // `'error'` action, which simultaneously flips `status` to `'error'`
    // (making `isPending`/`isConnectPending` false). This mock therefore
    // exposes ONLY `failureReason` while pending, matching the real hook's
    // actual reachable state space — not the impossible
    // `isLoading: true` + `error` set combination the pre-fix test used.
    failureReason: queryFailureReason,
    refetch,
  }),
}));

// archive#1290: exercised in its own dedicated unit test
// (useInvalidateCachesOnConnectionSwitch.test.tsx) against a real
// QueryClient. This suite mocks every other dependency at the module
// boundary rather than wrapping in a QueryClientProvider, so mock this one
// away too instead of pulling react-query into every test here.
vi.mock('../hooks/useInvalidateCachesOnConnectionSwitch', () => ({
  useInvalidateCachesOnConnectionSwitch: () => {},
}));

let realTelemetryDisclosure = false;
vi.mock('../components/UsageTelemetryDisclosure', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/UsageTelemetryDisclosure')
    >();
  return {
    ...actual,
    UsageTelemetryDisclosure: (props: { firstRun?: boolean }) =>
      realTelemetryDisclosure ? (
        <actual.UsageTelemetryDisclosure {...props} />
      ) : null,
  };
});

// NativeRelayEntryBoundary.test.tsx exercises provider placement through
// the real application entrypoint. This suite isolates onboarding
// behavior from the toast implementation while retaining the hook contract.
vi.mock('../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ToastContext')>()),
  useToast: () => toastMocks,
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));

// The gate reads config through the identity-scoped recovery hook (never
// the shared bare-key query under the stable boundary). Mock at this seam
// with the same mutable `configData` the SDK mock above serves, so the
// firstRun-driven tests below keep their meaning; scoping itself is covered
// against the real boundary in authorityRecoveryComposition.
vi.mock('../hooks/useRecoveryConfig', () => ({
  useRecoveryConfig: () => ({ data: configData }),
  recoveryConfigKey: (...parts: unknown[]) => parts,
}));

vi.mock('../platform/native/notify', () => ({
  primeNativeNotifications: (...args: unknown[]) =>
    primeNativeNotificationsMock(...args),
}));

// The success paths under test call this beside the prime; the adapter seam
// is covered elsewhere, so keep it a no-op here like every other native call.
// Passthrough: DeviceSettingsContext in this tree imports its sibling
// `setHapticsUserEnabled` from the same module.
vi.mock('../platform/native/haptics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../platform/native/haptics')>()),
  triggerHaptic: vi.fn(),
}));

// The native adapter is covered at its own seam. This captures the shell's
// callbacks so this component test can deliver an accepted link followed by a
// rejected one without making a browser test impersonate a native association.
vi.mock('../hooks/usePairingDeepLink', () => ({
  usePairingDeepLink: (options: {
    onPairingPayload: (payload: string) => void;
    onError: (message: string) => void;
  }) => {
    pairingDeepLinkHookMock.options = options;
  },
}));

// archive#1715: the local self-authorization effect calls
// `nativeProfileRepository` whenever `platformProfile.isDesktop` is true —
// every desktop-supervision case in this file. Returning `undefined` from
// `pendingLocalSelfProvisionProfileName` keeps the effect a no-op for every
// test here that isn't specifically about it.
const pendingLocalSelfProvisionProfileNameMock = vi.fn(
  (): string | undefined => undefined,
);
const nativeProfileRefreshMock = vi.fn(() => Promise.resolve(false));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => platformProfile,
  nativeProfileBootstrapRecoveryError: () => bootstrapRecoveryError,
  nativeProfileRepository: () => ({
    pendingLocalSelfProvisionProfileName:
      pendingLocalSelfProvisionProfileNameMock,
    refresh: nativeProfileRefreshMock,
    getRelayRouteProfiles: () => noSavedRelayProfiles,
    subscribeRelayRouteProfiles: () => () => {},
  }),
}));

const attemptLocalSelfProvisionOnceMock = vi.fn(
  (): Promise<boolean> => Promise.resolve(false),
);
vi.mock('../platform/native/tauriInvoke', () => ({
  invokeTauri: vi.fn(),
}));

// The shell's offer of a Station already running on this computer. Its IPC
// adapter has its own suite; here the gate's routing is under test.
let localServiceOffer: LocalServiceOffer | null = null;
const connectLocalServiceMock = vi.fn(
  (): Promise<string> => Promise.resolve('this-computer'),
);
vi.mock('../platform/native/localServiceOffer', () => ({
  useLocalServiceOffer: () => [
    localServiceOffer,
    async () => localServiceOffer,
  ],
  connectLocalService: () => connectLocalServiceMock(),
}));
const setActiveConnectionMock = vi.fn(
  (_id: string): Promise<void> => Promise.resolve(),
);

vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => bundledStatus,
  restartBundledServer: () => restartBundledServerMock(),
}));

vi.mock('../lib/serverHealth', () => ({
  checkServerHealth: vi.fn(),
  checkServerHealthDetailed: vi.fn(),
  probeServerConnection: vi.fn(),
}));

// archive#1776 — this used to mock `connectionFailureCopy`
// itself with a canned `(reason: string) =>...` shape that ignores every
// argument beyond `reason`. `OnboardingGate` threads real `host`/`address`
// arguments through it (`activeConnection.name || apiBase`,
// `activeConnection.url`) and excludes the `awaiting-approval` reason before
// ever calling it — none of which a mock that never looks at its arguments
// can observe. Using the REAL `connectionFailureCopy` (via
// `importOriginal`, keeping every other export mocked) means the tests below
// assert on the actual rendered host/address text, the same pattern
// `ConnectionListPanel.test.tsx` already uses for this function.
vi.mock('@kontourai/station-connect', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-connect')>();
  return {
    ...actual,
    useConnectionStatus: () => ({ status: 'connected', reason: null }),
    useConnections: () => ({
      apiBase: activeConnectionUrl,
      activeConnection: {
        id: activeConnectionId,
        name: 'Tailnet Station',
        credentialState,
        credentialRef: activeCredentialRef,
        lastSuccessAt,
        lastError,
        url: activeConnectionUrl,
      },
      connections,
      // Only the real reconciler reaches these (opt-in tests below).
      setCredential: () => {},
      markDeviceSession: () => {},
      reconcileHandshake: () => null,
      commitEndpointCandidate: () => null,
      captureSelectionIntent: () => 0,
      credentialAuthorityGeneration: () => 0,
      captureCredentialEvidence: () => null,
      isCredentialEvidenceCurrent: () => false,
      setActiveConnection: (id: string) => setActiveConnectionMock(id),
    }),
    attemptLocalSelfProvisionOnce: (
      ...args: Parameters<typeof attemptLocalSelfProvisionOnceMock>
    ) => attemptLocalSelfProvisionOnceMock(...args),
    // The phone welcome's inline code card saves through the real connection
    // store, which this suite does not mount; its own suite covers it.
    usePairedDeviceCompletion: () => async () => null,
    ConnectionManagerModal: (
      props: React.ComponentProps<typeof actual.ConnectionManagerModal>,
    ) => {
      if (renderRealConnectionManager)
        return <actual.ConnectionManagerModal {...props} />;
      const {
        isOpen,
        initialPanel,
        initialPairingPayload,
        pairingLinkError,
        listFooterContent,
        onRestartInjectedConnection,
        onPairingSucceeded,
        renderConnectionDetails,
        onApprovalPending,
        pairingClientChannel,
      } = props;
      reconnectLocal = props.onReconnectLocalService;
      renderHostConnectionDetails = renderConnectionDetails;
      return isOpen ? (
        <div data-testid="connection-manager">
          Connection manager: {initialPanel ?? 'list'}
          <output data-testid="connection-manager-pairing-payload">
            {initialPairingPayload ?? ''}
          </output>
          <output data-testid="connection-manager-pairing-channel">
            {pairingClientChannel ?? ''}
          </output>
          {pairingLinkError && <div role="alert">{pairingLinkError}</div>}
          {props.onConnectStation && (
            <button type="button" onClick={props.onConnectStation}>
              Connect a Station
            </button>
          )}
          {listFooterContent}
          {onRestartInjectedConnection && (
            <button
              type="button"
              data-testid="cm-restart-injected"
              onClick={onRestartInjectedConnection as () => void}
            >
              restart
            </button>
          )}
          {onApprovalPending && approvalHandoff.pending && (
            <button
              type="button"
              data-testid="cm-approval-pending"
              onClick={() => onApprovalPending(approvalHandoff.pending!)}
            >
              approval pending
            </button>
          )}
          {onPairingSucceeded && (
            <button
              type="button"
              data-testid="cm-pairing-succeeded"
              onClick={onPairingSucceeded as () => void}
            >
              pairing succeeded
            </button>
          )}
        </div>
      ) : null;
    },
  };
});

vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate }),
  useNavigation: () => ({
    navigate,
    pathname: currentPathname,
  }),
}));

// The reconciler owns the network exchange, which this suite has no business
// running. Substituting it lets a test drive the one thing OnboardingGate
// actually decides: what the shell shows once a request reaches a terminal
// outcome. `null` (the default) keeps every other test's reconciler inert.
let pairingReconcilerOutcome: {
  title: string;
  message: string;
  reason?: 'match_mismatch';
} | null = null;
let pairingReconcilerSucceeded = false;
// Opt-in: mount the REAL reconciler (and so the real pairing completion loop)
// for the tests that prove the gate keeps an approval request polling.
// The real module is imported by that test itself, so every other test keeps
// the cheap fixture without paying for the real module's import graph.
// The record a mocked manager hands to the shell, as the pairing panel does.
const approvalHandoff = vi.hoisted(() => ({
  pending: undefined as undefined | PendingPairingExchange,
}));
const realPairingReconciler = vi.hoisted(() => ({
  component: undefined as
    | undefined
    | typeof import('../components/PendingPairingReconciler').default,
}));
const compatibilityOverride = vi.hoisted(() => ({
  check: undefined as undefined | (() => Promise<unknown>),
}));
vi.mock('../lib/compatibilityLoader', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/compatibilityLoader')>();
  return {
    ...actual,
    checkHostCompatibility: (
      ...args: Parameters<typeof actual.checkHostCompatibility>
    ) =>
      compatibilityOverride.check
        ? compatibilityOverride.check()
        : actual.checkHostCompatibility(...args),
  };
});
vi.mock('../views/connections-hub/ConnectStationDialog', () => ({
  ConnectStationDialog: ({
    isOpen,
    onApprovalPending,
    deviceRequestOutcome,
  }: import('../views/connections-hub/ConnectStationDialog').ConnectStationDialogProps) =>
    isOpen ? (
      <>
        <button
          type="button"
          onClick={() => onApprovalPending(approvalHandoff.pending!)}
        >
          Submit Station request
        </button>
        <output data-testid="station-setup-completed">
          {JSON.stringify(deviceRequestOutcome)}
        </output>
      </>
    ) : null,
}));
vi.mock('../components/PendingPairingReconciler', async () => {
  const { createElement, useEffect } = await import('react');
  const FixtureReconciler = ({
    onTerminalFailure,
    onCompleted,
  }: {
    onTerminalFailure: (
      title: string,
      message: string,
      reason?: 'match_mismatch',
    ) => void;
    onCompleted: () => void;
  }) => {
    useEffect(() => {
      if (pairingReconcilerSucceeded) {
        onCompleted();
        return;
      }
      if (!pairingReconcilerOutcome) return;
      onTerminalFailure(
        pairingReconcilerOutcome.title,
        pairingReconcilerOutcome.message,
        pairingReconcilerOutcome.reason,
      );
      // Mount-only: one outcome per mounted request, like the real owner.
    }, []);
    return null;
  };
  return {
    default: (
      props: Parameters<
        typeof import('../components/PendingPairingReconciler').default
      >[0],
    ) =>
      realPairingReconciler.component
        ? createElement(realPairingReconciler.component, props)
        : createElement(FixtureReconciler, props),
  };
});

vi.mock('@kontourai/station-sdk', () => ({
  // #4519: the connected Station has no managed policy.
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  authenticatedFetch: vi.fn(),
  getJson: vi.fn(),
  mutateJson: vi.fn(),
  useForceRefetchSystemStatus: () => forceRefetch,
  // archive#1194: EnginePicker (rendered when the engine-picker variant
  // applies) reads these — empty/no-op defaults keep every other test in
  // this file (none of which exercise the picker's own behavior) unaffected.
  useEngineConnectionsQuery: () => ({ data: [] }),
  useConfigQuery: () => ({ data: configData }),
  useUpdateConfigMutation: () => ({
    mutate: () => {},
    isPending: false,
  }),
  FullScreenLoader: ({
    label,
    message,
    action,
  }: {
    label?: string;
    message?: string;
    action?: ReactNode;
  }) => (
    <div>
      {message ?? label}
      {action}
    </div>
  ),
  FullScreenError: ({
    title,
    description,
    detail,
    onRetry,
    retryLabel,
    secondaryAction,
    actions,
  }: {
    title: string;
    description?: string;
    detail?: string;
    onRetry?: () => void;
    retryLabel?: string;
    secondaryAction?: { label: string; onClick: () => void };
    actions?: {
      label: string;
      onClick: () => void;
      variant?: 'primary' | 'secondary';
    }[];
  }) => (
    <div>
      <div>{title}</div>
      {description && <div>{description}</div>}
      {detail && <pre>{detail}</pre>}
      {actions ? (
        actions.map((action) => (
          <button type="button" key={action.label} onClick={action.onClick}>
            {action.label}
          </button>
        ))
      ) : (
        <>
          {onRetry && (
            <button type="button" onClick={onRetry}>
              {retryLabel}
            </button>
          )}
          {secondaryAction && (
            <button type="button" onClick={secondaryAction.onClick}>
              {secondaryAction.label}
            </button>
          )}
        </>
      )}
    </div>
  ),
}));

import { MobileWelcomeBoundary } from '../components/MobileWelcomeBoundary';
import { OnboardingGate } from '../components/OnboardingGate';
import {
  resetUsageTelemetryDisclosureDismissal,
  UsageTelemetryDisclosure,
} from '../components/UsageTelemetryDisclosure';
import { RecoveryQueryBoundary } from '../contexts/RecoveryQueryBoundary';
import {
  OPEN_CONNECTIONS_MODAL_EVENT,
  openConnectionsModal,
} from '../lib/connectionModalEvents';

function createStatus(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    prerequisites: [],
    acp: {
      connected: false,
      connections: [],
    },
    providers: {
      configuredChatReady: false,
      configured: [],
      detected: {
        ollama: false,
        bedrock: false,
      },
    },
    clis: {},
    recommendation: {
      code: 'unconfigured',
      type: 'connections',
      actionLabel: 'Open Customize',
      title: 'No usable AI path is configured yet',
      detail:
        'Start Ollama locally or add a provider/runtime connection to make Station ready for first-run chat.',
    },
    ready: false,
    ...overrides,
  };
}

describe('OnboardingGate', () => {
  beforeEach(() => {
    vi.mocked(invokeTauri).mockReset();
    reconnectLocal = undefined;
    renderHostConnectionDetails = undefined;
    localServiceOffer = null;
    connectLocalServiceMock.mockReset();
    connectLocalServiceMock.mockResolvedValue('this-computer');
    setActiveConnectionMock.mockClear();
    renderRealConnectionManager = false;
    realTelemetryDisclosure = false;
    resetUsageTelemetryDisclosureDismissal();
    bannerStore.reset();
    globalThis.localStorage.clear();
    currentStatus = createStatus();
    isLoading = false;
    isPending = undefined;
    isError = false;
    queryFailureReason = null;
    credentialState = 'saved';
    lastSuccessAt = undefined;
    lastError = undefined;
    activeConnectionUrl = 'http://localhost:3242';
    activeConnectionId = 'tailnet-station';
    activeCredentialRef = undefined;
    connections = [];
    // archive#1194: resolved, no explicit choice yet — the
    // representative "config has loaded" default for every existing test
    // in this file (none of which exercise the picker's own gating).
    configData = {};
    bundledStatus = null;
    platformProfile = {
      isTauri: false,
      target: 'web',
      isMobile: false,
      isDesktop: false,
      supervisesBundledServer: false,
    };
    navigate.mockReset();
    refetch.mockReset();
    // The real refetch (react-query) always returns a promise; a bare mockReset
    // leaves it undefined, which is not a state the component can ever see.
    refetch.mockResolvedValue(undefined);
    forceRefetch.mockReset();
    forceRefetch.mockResolvedValue(undefined);
    restartBundledServerMock.mockReset();
    restartBundledServerMock.mockResolvedValue(true);
    toastMocks.showToast.mockReset();
    toastMocks.upsertToast.mockReset().mockReturnValue('restart-notice');
    toastMocks.dismissToast.mockReset();
    pairingDeepLinkHookMock.options = undefined;
    currentPathname = '/';
    pendingLocalSelfProvisionProfileNameMock.mockReset();
    pendingLocalSelfProvisionProfileNameMock.mockReturnValue(undefined);
    nativeProfileRefreshMock.mockReset();
    nativeProfileRefreshMock.mockResolvedValue(false);
    attemptLocalSelfProvisionOnceMock.mockReset();
    attemptLocalSelfProvisionOnceMock.mockResolvedValue(false);
    pairingReconcilerOutcome = null;
    pairingReconcilerSucceeded = false;
    realPairingReconciler.component = undefined;
    approvalHandoff.pending = undefined;
    compatibilityOverride.check = undefined;
    primeNativeNotificationsMock.mockReset();
    bootstrapRecoveryError = undefined;
    toastMocks.showToast.mockReset();
  });

  function chatReadyStatus(): SystemStatus {
    return createStatus({
      providers: {
        configuredChatReady: true,
        configured: [],
        detected: { ollama: false, bedrock: false },
      },
      ready: true,
    });
  }

  test.each(['off', 'lite', 'full'] as const)(
    'the optional Home DNT choice returns only for pending Full or a new revision: %s',
    async (tier) => {
      realTelemetryDisclosure = true;
      currentStatus = chatReadyStatus();
      configData = {
        firstRun: { status: 'completed' },
        telemetryTier: { operator: 'full' },
      };
      let dnt = true;
      let inventoryRevision = 'dnt-gate-revision';
      const reads = vi.mocked(getJson);
      const writes = vi.mocked(mutateJson);
      reads.mockReset();
      writes.mockReset();
      reads.mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                acknowledged: false,
                inventoryRevision,
                events: {
                  station_started: { description: 'Startup', properties: {} },
                },
                publishers: {
                  operator: {
                    tier: dnt ? 'off' : tier === 'full' ? 'lite' : tier,
                    reason: dnt
                      ? 'DNT'
                      : tier === 'full'
                        ? 'disclosure'
                        : 'user',
                    userChoice: configData.telemetryTier.operator,
                    // A saved choice is the server's confirmation basis.
                    confirmationTier: configData.telemetryTier.operator,
                  },
                  kontour: {
                    tier: dnt
                      ? 'off'
                      : configData.telemetryTier.kontour === 'off'
                        ? 'off'
                        : 'lite',
                    reason: dnt
                      ? 'DNT'
                      : configData.telemetryTier.kontour
                        ? 'user'
                        : 'default',
                    ...(configData.telemetryTier.kontour
                      ? {
                          userChoice: configData.telemetryTier.kontour,
                          confirmationTier: configData.telemetryTier.kontour,
                        }
                      : {}),
                  },
                } satisfies Record<
                  'operator' | 'kontour',
                  TelemetryPublisherStatus
                >,
              },
            }),
            { status: 200 },
          ),
      );
      writes.mockImplementation(async (_url, method, _options, body) => {
        expect(method).toBe('PUT');
        if (!body || typeof body !== 'object')
          throw new Error('Expected config update');
        configData = { ...configData, ...body };
        return new Response(
          JSON.stringify({ success: true, data: configData }),
          { status: 200 },
        );
      });
      function PendingReads() {
        return (
          <output aria-label="Pending disclosure reads">
            {useIsFetching()}
          </output>
        );
      }
      const mount = () =>
        render(
          <RecoveryQueryBoundary>
            <OnboardingGate>
              <div>App</div>
              <UsageTelemetryDisclosure firstRun />
            </OnboardingGate>
            <PendingReads />
          </RecoveryQueryBoundary>,
        );
      const label = SHARING_LABELS[tier];
      const confirmLabel = {
        off: 'Turn off',
        lite: 'Share anonymous counts',
        full: 'Share detailed usage',
      }[tier];
      const disclosureReads = () =>
        reads.mock.calls.filter(([url]) => String(url).includes('/disclosure'))
          .length;
      let view = mount();
      fireEvent.click(await screen.findByRole('radio', { name: label }));
      fireEvent.click(
        screen.getByRole('button', {
          name: confirmLabel,
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(configData.telemetryTier.operator).toBe(tier);
      expect(writes.mock.calls.map(([url, method]) => [url, method])).toEqual([
        [
          'http://localhost:3242/config/app?telemetryConfirmation=onboarding',
          'PUT',
        ],
      ]);
      view.unmount();
      // Reload from the bytes the real Save wrote, with all page state reset.
      const persisted = Object.entries(localStorage);
      resetUsageTelemetryDisclosureDismissal();
      localStorage.clear();
      for (const [key, value] of persisted) localStorage.setItem(key, value);
      let priorDisclosureReads = disclosureReads();
      view = mount();
      await waitFor(() =>
        expect(disclosureReads()).toBeGreaterThan(priorDisclosureReads),
      );
      await waitFor(() =>
        expect(
          screen.getByLabelText('Pending disclosure reads').textContent,
        ).toBe('0'),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      view.unmount();
      dnt = false;
      priorDisclosureReads = disclosureReads();
      view = mount();
      await waitFor(() =>
        expect(disclosureReads()).toBeGreaterThan(priorDisclosureReads),
      );
      await waitFor(() =>
        expect(
          screen.getByLabelText('Pending disclosure reads').textContent,
        ).toBe('0'),
      );
      // A Detailed choice saved under Do Not Track still needs its
      // acknowledgement once tracking is allowed, so only it is asked again.
      if (tier === 'full') expect(screen.getByRole('dialog')).toBeTruthy();
      else expect(screen.queryByRole('dialog')).toBeNull();
      expect(writes).toHaveBeenCalledTimes(1);
      view.unmount();
      dnt = true;
      inventoryRevision = 'next-dnt-gate-revision';
      view = mount();
      expect(await screen.findByRole('radio', { name: label })).toBeTruthy();
      view.unmount();
    },
  );

  test('reports each desktop bootstrap recovery error once per component lifetime', async () => {
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      isDesktop: true,
      target: 'macos',
    };
    bootstrapRecoveryError = 'The local credential could not be stored.';
    const { rerender } = render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith(
        'The local credential could not be stored.',
      ),
    );
    platformProfile = { ...platformProfile, isDesktop: false };
    rerender(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    expect(toastMocks.showToast).toHaveBeenCalledTimes(1);

    // This makes the effect run again with the SAME terminal error. Without
    // the ref guard it would report a duplicate when desktop returns.
    platformProfile = { ...platformProfile, isDesktop: true };
    rerender(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    expect(toastMocks.showToast).toHaveBeenCalledTimes(1);

    bootstrapRecoveryError = 'The replacement credential could not be stored.';
    rerender(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledTimes(2));
    expect(toastMocks.showToast).toHaveBeenLastCalledWith(
      'The replacement credential could not be stored.',
    );
  });

  test('reports a mobile launch recovery error once the shell is available', async () => {
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      isMobile: true,
      isDesktop: false,
      target: 'ios',
    };
    bootstrapRecoveryError =
      'Station couldn’t reconnect to your saved Station. Open the Station menu to connect this device again.';
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith(bootstrapRecoveryError),
    );
    expect(toastMocks.showToast).toHaveBeenCalledTimes(1);
  });

  test('does not report a bootstrap recovery error outside a native shell', async () => {
    bootstrapRecoveryError = 'The local credential could not be stored.';
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  test('refetches status when the active connection records new success evidence', () => {
    currentStatus = null;
    const { rerender } = render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(refetch).not.toHaveBeenCalled();
    lastSuccessAt = Date.now();
    rerender(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  test('a local refusal pauses status refresh until the browser reconnects', () => {
    const gate = () => (
      <BrowserSessionRemoved.Provider value={vi.fn()}>
        <OnboardingGate>{null}</OnboardingGate>
      </BrowserSessionRemoved.Provider>
    );
    const { rerender } = render(gate());
    credentialState = 'required';
    rerender(gate());
    expect(refetch).not.toHaveBeenCalled();
    credentialState = 'saved';
    rerender(gate());
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  test('refetches status when rejected credentials are replaced', () => {
    currentStatus = null;
    credentialState = 'required';
    const { rerender } = render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(refetch).not.toHaveBeenCalled();
    credentialState = 'saved';
    rerender(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  // The setup launcher is gone: a Station that needs setup says so on Home,
  // in what it found, and nothing here covers the page or follows the person.
  test('a Station that needs setup mounts no launcher, reminder or dialog over the app', () => {
    configData = { firstRun: { status: 'pending' } };
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(screen.getByText('App')).toBeTruthy();
    expect(screen.queryByTestId('setup-launcher')).toBeNull();
    expect(screen.queryByLabelText('Dismiss setup reminder')).toBeNull();
    expect(screen.queryByText('Open Providers')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  test('desktop setup can be skipped, retried and restarted later without blocking remote pairing', async () => {
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      target: 'macos',
      isDesktop: true,
    };
    const setup = vi.mocked(invokeTauri);
    setup
      .mockResolvedValueOnce('welcome')
      .mockResolvedValueOnce('skipped')
      .mockRejectedValueOnce('Connect to the internet and try again.')
      .mockResolvedValueOnce('ready');
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    expect(
      await screen.findByRole('button', { name: 'Set up on this computer' }),
    ).toBeTruthy();
    expect(setup).toHaveBeenCalledExactlyOnceWith('desktop_setup', {
      action: 'status',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(setup).toHaveBeenLastCalledWith('desktop_setup', { action: 'skip' });
    act(() => openConnectionsModal({ mode: 'list' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect a Station' }),
    );
    const install = await screen.findByRole('button', {
      name: 'Set up on this computer',
    });
    fireEvent.click(install);
    expect(
      await screen.findByText('Connect to the internet and try again.'),
    ).toBeTruthy();
    expect(setup).toHaveBeenLastCalledWith('desktop_setup', {
      action: 'install',
    });
    fireEvent.click(install);
    expect(
      await screen.findByRole('button', { name: 'Restart Station' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    act(() => openConnectionsModal({ mode: 'list' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect a Station' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Submit Station request' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Restart Station' }),
    ).toBeNull();
    expect(setup).toHaveBeenCalledTimes(4);
  });

  test('an app without local setup offers the Station already running and selects it after one click', async () => {
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      target: 'macos',
      isDesktop: true,
    };
    vi.mocked(invokeTauri).mockResolvedValue('unavailable');
    localServiceOffer = { state: 'available' };
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    const use = await screen.findByRole('button', {
      name: 'Use the Station already running on this computer',
    });
    // A second local host would contend for the same home.
    expect(
      screen.queryByRole('button', { name: 'Set up on this computer' }),
    ).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(use);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(connectLocalServiceMock).toHaveBeenCalledOnce();
    expect(nativeProfileRefreshMock).toHaveBeenCalled();
    expect(setActiveConnectionMock).toHaveBeenCalledExactlyOnceWith(
      'station-profile:this-computer',
    );
    // Closing records no setup choice: this app has none to record.
    expect(invokeTauri).not.toHaveBeenCalledWith('desktop_setup', {
      action: 'skip',
    });
  });

  test('skip, then Add Station, reaches the same running-Station choice and shows a refusal as a state', async () => {
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      target: 'macos',
      isDesktop: true,
    };
    vi.mocked(invokeTauri).mockImplementation(async (_command, args) =>
      (args as { action?: string } | undefined)?.action === 'skip'
        ? 'skipped'
        : 'welcome',
    );
    localServiceOffer = { state: 'available' };
    connectLocalServiceMock.mockRejectedValueOnce(
      'Station couldn’t confirm the Station on this computer. Run “station service stop”, then “station service start”.',
    );
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    await screen.findByRole('button', {
      name: 'Use the Station already running on this computer',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(connectLocalServiceMock).not.toHaveBeenCalled();

    act(() => openConnectionsModal({ mode: 'list' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect a Station' }),
    );
    const use = await screen.findByRole('button', {
      name: 'Use the Station already running on this computer',
    });
    expect(screen.getByRole('dialog', { name: 'Add a Station' })).toBeTruthy();
    fireEvent.click(use);
    expect(
      await screen.findByText(
        'Station couldn’t confirm the Station on this computer. Run “station service stop”, then “station service start”.',
      ),
    ).toBeTruthy();
    expect(setActiveConnectionMock).not.toHaveBeenCalled();
    fireEvent.click(use);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(setActiveConnectionMock).toHaveBeenCalledExactlyOnceWith(
      'station-profile:this-computer',
    );
  });

  test('a pending approval keeps its status while Connect a Station opens remote setup', async () => {
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      target: 'macos',
      isDesktop: true,
    };
    vi.mocked(invokeTauri).mockResolvedValueOnce('welcome');
    approvalHandoff.pending = {
      endpoint: 'https://notes.test',
      requestId: 'pending-device',
      requestKind: 'direct',
      offerId: 'offer',
      proof: 'one-time',
      expiresAt: Date.now() + 60_000,
      browserSession: false,
      targetConnectionId: 'notes',
      targetConnectionLabel: 'Notes',
    };
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    await screen.findByRole('button', { name: 'Set up on this computer' });
    act(() => openConnectionsModal({ mode: 'list' }));
    fireEvent.click(await screen.findByTestId('cm-approval-pending'));
    const pending = expect.objectContaining({
      message: expect.stringContaining('Waiting for approval on Notes'),
    });
    expect(bannerStore.getSnapshot()).toContainEqual(pending);
    fireEvent.click(screen.getByRole('button', { name: 'Connect a Station' }));
    expect(
      await screen.findByRole('button', { name: 'Submit Station request' }),
    ).toBeTruthy();
    expect(bannerStore.getSnapshot()).toContainEqual(pending);
    expect(invokeTauri).toHaveBeenCalledExactlyOnceWith('desktop_setup', {
      action: 'status',
    });
  });

  test('a saved desktop Station bypasses first run and remains intact when adding a local Station', async () => {
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      target: 'windows',
      isDesktop: true,
    };
    const remote = Object.freeze({
      id: 'studio',
      name: 'Studio',
      environmentId: 'saved',
      credentialState: 'saved',
    });
    connections = [remote];
    vi.mocked(invokeTauri)
      .mockResolvedValueOnce('welcome')
      .mockResolvedValueOnce('ready');
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    await act(async () => {});
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => openConnectionsModal({ mode: 'desktop-setup' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Set up on this computer' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Restart Station' }),
    ).toBeTruthy();
    expect(connections).toEqual([remote]);
    expect(invokeTauri).toHaveBeenCalledTimes(2);
    expect(invokeTauri).toHaveBeenLastCalledWith('desktop_setup', {
      action: 'install',
    });
  });

  test('keeps one connection modal owner above the app shell', async () => {
    currentStatus = chatReadyStatus();
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    fireEvent(window, new CustomEvent(OPEN_CONNECTIONS_MODAL_EVENT));

    expect(await screen.findByText('Connection manager: list')).toBeTruthy();
  });

  test('extension management belongs only to the current saved Station row', async () => {
    currentStatus = chatReadyStatus();
    platformProfile = {
      ...platformProfile,
      isTauri: true,
      isMobile: true,
      target: 'ios',
    };
    const values = new Map<string, string>();
    const store = new ConnectionStore({
      storage: {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          values.set(key, value);
        },
        remove: (key) => {
          values.delete(key);
        },
      },
    });
    const current = store.add('Current', 'https://current.example.test');
    const other = store.add('Other', 'https://other.example.test');
    activeConnectionId = current.id;
    activeConnectionUrl = current.url;
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));
    await screen.findByTestId('connection-manager');
    if (!renderHostConnectionDetails)
      throw new Error('Station details callback missing');
    expect(renderHostConnectionDetails(other)).toBeNull();
    render(renderHostConnectionDetails(current));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review and enable' }),
    );
    expect(
      screen.getByRole('dialog', {
        name: 'Allow extensions from Tailnet Station?',
      }),
    ).toBeTruthy();
  });

  test.each([
    [
      'a browser page on a Nightly Station',
      false,
      undefined,
      'nightly',
      'nightly',
    ],
    [
      'a browser page on a released Station',
      false,
      undefined,
      'stable',
      'stable',
    ],
    [
      'a browser page on an older Station that names no channel',
      false,
      undefined,
      undefined,
      'stable',
    ],
    [
      'a browser page on a source checkout',
      false,
      undefined,
      'source-checkout',
      'stable',
    ],
    [
      'the Nightly desktop app, whatever the Station says',
      true,
      'nightly',
      'stable',
      'nightly',
    ],
    [
      'the released desktop app on a Nightly Station',
      true,
      'stable',
      'nightly',
      'stable',
    ],
    ['a development desktop build', true, 'dev', 'nightly', 'stable'],
  ] as const)(
    'Connect a device makes links for the app that matches %s (#6048)',
    async (_name, isTauri, channel, buildChannel, expected) => {
      currentStatus = {
        ...chatReadyStatus(),
        build: buildChannel ? { channel: buildChannel } : undefined,
      } as SystemStatus;
      platformProfile = {
        ...platformProfile,
        isTauri,
        ...(channel ? { channel } : {}),
      } as typeof platformProfile;
      openConnectionsModal({ mode: 'pair-host' });
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      expect(
        (await screen.findByTestId('connection-manager-pairing-channel'))
          .textContent,
      ).toBe(expected);
    },
  );

  test('consumes a connection request emitted before the deferred owner mounts', async () => {
    currentStatus = chatReadyStatus();
    openConnectionsModal({ mode: 'pair-device' });

    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(
      await screen.findByText('Connection manager: pair-device'),
    ).toBeTruthy();
  });

  test.each([true, false])(
    'reports only a completed Device request to the open Station dialog (approved %s)',
    async (approved) => {
      currentStatus = chatReadyStatus();
      pairingReconcilerSucceeded = approved;
      if (!approved)
        pairingReconcilerOutcome = {
          title: 'Request declined',
          message: 'The Station declined the request.',
        };
      const endpoint = 'https://destination.test';
      const requestId = 'second-device-request';
      approvalHandoff.pending = {
        endpoint,
        requestId,
        requestKind: 'direct',
        offerId: 'offer',
        proof: 'one-time',
        expiresAt: Date.now() + 60_000,
        browserSession: false,
        targetConnectionId: 'notes',
        targetConnectionLabel: 'Notes',
      };
      openConnectionsModal({ mode: 'connect-station' });
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Submit Station request' }),
      );
      await waitFor(() =>
        expect(
          JSON.parse(
            screen.getByTestId('station-setup-completed').textContent || 'null',
          ),
        ).toEqual(
          approved
            ? { endpoint, requestId, status: 'saved' }
            : {
                endpoint,
                requestId,
                status: 'failed',
                message: 'The Station declined the request.',
              },
        ),
      );
    },
  );

  test('opens only the named account request and closes it on Station change', async () => {
    currentStatus = chatReadyStatus();
    renderRealConnectionManager = true;
    const target = {
      requestId: 'target-request',
      offerId: 'target-offer',
      deviceName: 'Selected browser',
      status: 'pending',
      source: 'same-origin',
      requireAccountBinding: true,
      expiresAt: Date.now() + 60_000,
    };
    const fetchFixture = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/requests')
          return Response.json({
            requests: [
              {
                ...target,
                requestId: 'other-request',
                deviceName: 'Other browser',
              },
              target,
            ],
          });
        if (path === '/api/pairing/devices')
          return Response.json({ devices: [] });
        return Response.json(
          { error: 'unexpected fixture request' },
          { status: 500 },
        );
      });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const app = () => (
      <QueryClientProvider client={client}>
        <ConnectionsProvider defaultUrl={activeConnectionUrl}>
          <OnboardingGate>
            <div>App</div>
          </OnboardingGate>
        </ConnectionsProvider>
      </QueryClientProvider>
    );
    const view = render(app());
    try {
      act(() =>
        openConnectionsModal({
          mode: 'pair-host',
          focusRequestId: target.requestId,
        }),
      );
      const dialog = await screen.findByRole('dialog');
      const requests = await within(dialog).findByRole('region', {
        name: 'Device access requests',
      });
      expect(await within(requests).findByText(target.deviceName)).toBeTruthy();
      expect(within(requests).queryByText('Other browser')).toBeNull();
      const original = activeConnectionUrl;
      activeConnectionUrl = 'https://other.example.test';
      view.rerender(app());
      expect(screen.queryByRole('dialog')).toBeNull();
      activeConnectionUrl = original;
      view.rerender(app());
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      view.unmount();
      fetchFixture.mockRestore();
    }
  });

  test('keeps a reviewed pairing offer open with a rejected link remedy', async () => {
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    const pairingHook = pairingDeepLinkHookMock.options;
    expect(pairingHook).toBeTruthy();
    const acceptedPayload = 'station-pairing:v1:accepted-offer';

    const rejectedMessage = `This Station pairing link is malformed. ${PAIRING_LINK_REMEDY}`;
    act(() => {
      pairingHook?.onPairingPayload(acceptedPayload);
      pairingHook?.onError(rejectedMessage);
    });

    expect(
      await screen.findByText('Connection manager: pair-device'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('connection-manager-pairing-payload').textContent,
    ).toBe(acceptedPayload);

    expect(screen.getByRole('alert').textContent).toContain(
      PAIRING_LINK_REMEDY,
    );
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  test('shows a standalone rejected link through the normal toast', () => {
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    const rejectedMessage = `This Station pairing link is malformed. ${PAIRING_LINK_REMEDY}`;
    act(() => pairingDeepLinkHookMock.options?.onError(rejectedMessage));

    expect(screen.queryByTestId('connection-manager')).toBeNull();
    expect(toastMocks.showToast).toHaveBeenCalledWith(rejectedMessage);
  });

  test('keeps a base-scan modal rejection inside the dialog', async () => {
    currentStatus = chatReadyStatus();
    openConnectionsModal({ mode: 'pair-device' });
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    const rejectedMessage = `This Station pairing link is malformed. ${PAIRING_LINK_REMEDY}`;
    act(() => pairingDeepLinkHookMock.options?.onError(rejectedMessage));

    expect(
      await screen.findByText('Connection manager: pair-device'),
    ).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(
      PAIRING_LINK_REMEDY,
    );
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  test('warns about unavailable pairing history when no current link error needs attention', async () => {
    vi.stubGlobal('indexedDB', undefined);
    try {
      currentStatus = chatReadyStatus();
      render(<OnboardingGate>Workspace</OnboardingGate>);
      act(() => openConnectionsModal({ mode: 'pair-device' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Previous pairing attempts could not be fully recovered',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('routes a rejected link to the surface opening in the same turn', async () => {
    currentStatus = chatReadyStatus();
    render(<OnboardingGate>Workspace</OnboardingGate>);
    const reject = () =>
      pairingDeepLinkHookMock.options?.onError(PAIRING_LINK_REMEDY);
    act(() => {
      openConnectionsModal({ mode: 'pair-device' });
      reject();
    });
    expect((await screen.findByRole('alert')).textContent).toContain(
      PAIRING_LINK_REMEDY,
    );
    expect(toastMocks.showToast).not.toHaveBeenCalled();
    act(() => {
      openConnectionsModal({ mode: 'desktop-setup' });
      reject();
    });
    expect(screen.queryByTestId('connection-manager')).toBeNull();
    expect(toastMocks.showToast).toHaveBeenCalledWith(PAIRING_LINK_REMEDY);
  });

  test('keeps the app usable without a setup overlay when a runtime is available', () => {
    currentStatus = createStatus({
      recommendation: {
        code: 'runtime-only',
        type: 'runtimes',
        actionLabel: 'Review runtimes',
        title: 'An engine is available before chat is configured',
        detail:
          'Connected runtimes are detectable, but there is still no explicit chat-capable provider configured.',
      },
      clis: {
        codex: true,
      },
    });

    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(screen.getByText('App')).toBeTruthy();
    expect(screen.queryByTestId('setup-launcher')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  describe('station#1194 review round 2 (MEDIUM): engine picker re-prompt gate', () => {
    function readyStatus(): SystemStatus {
      return createStatus({
        providers: {
          configuredChatReady: true,
          configured: [
            {
              id: 'bedrock-default',
              type: 'bedrock',
              enabled: true,
              capabilities: ['llm'],
            },
          ],
          detected: { ollama: false, bedrock: true },
        },
        recommendation: {
          code: 'configured-chat-ready',
          type: 'providers',
          actionLabel: 'Review providers',
          title: 'A chat-capable provider is already configured',
          detail: 'Station can already route chat through bedrock.',
        },
        ready: true,
      });
    }

    test('does not block a truly-unchosen ready system with another picker', () => {
      currentStatus = readyStatus();
      configData = {}; // resolved, no explicit choice yet

      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );

      expect(screen.queryByTestId('engine-picker')).toBeNull();
      expect(screen.getByText('App')).toBeTruthy();
    });

    test('does not block the mobile chat surface with the engine picker', () => {
      currentStatus = readyStatus();
      configData = {};
      platformProfile = {
        isTauri: true,
        target: 'ios',
        isMobile: true,
        isDesktop: false,
        supervisesBundledServer: false,
      };
      connections = [
        {
          id: 'saved-lan',
          endpoints: [{ id: 'endpoint-1', kind: 'lan-http' }],
          selectedEndpointId: 'endpoint-1',
          environmentId: null,
        },
      ];

      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );

      expect(screen.queryByTestId('engine-picker')).toBeNull();
      expect(screen.getByText('App')).toBeTruthy();
    });

    test.each([
      '/registry/plugins',
      '/plugins',
      '/skills',
      '/agents',
      '/settings',
      '/profile',
      '/projects/example',
      '/projects/example/edit',
    ])(
      'does not interrupt the %s workflow with the default-engine picker',
      (pathname) => {
        currentStatus = readyStatus();
        configData = {}; // resolved, no explicit choice yet
        currentPathname = pathname;
        const onUnderlyingAction = vi.fn();

        render(
          <OnboardingGate>
            <button type="button" onClick={onUnderlyingAction}>
              Continue workflow
            </button>
          </OnboardingGate>,
        );

        expect(screen.queryByTestId('engine-picker')).toBeNull();
        fireEvent.click(
          screen.getByRole('button', { name: 'Continue workflow' }),
        );
        expect(onUnderlyingAction).toHaveBeenCalledOnce();
      },
    );

    test('does NOT re-show the picker once builtinAgentEngineConnectionId is already set — even with no local dismiss recorded', () => {
      currentStatus = readyStatus();
      configData = { builtinAgentEngineConnectionId: 'codex' };

      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );

      expect(screen.queryByTestId('engine-picker')).toBeNull();
      expect(screen.getByText('App')).toBeTruthy();
    });

    test('does NOT re-show the picker when the explicit choice is Station itself (persisted null)', () => {
      currentStatus = readyStatus();
      configData = { builtinAgentEngineConnectionId: null };

      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );

      expect(screen.queryByTestId('engine-picker')).toBeNull();
    });

    test('does NOT show the picker while config is still resolving (avoids a flash-then-hide)', () => {
      currentStatus = readyStatus();
      configData = undefined;

      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );

      expect(screen.queryByTestId('engine-picker')).toBeNull();
      expect(screen.getByText('App')).toBeTruthy();
    });

    test('keeps the first-run picker on Home so it cannot block Settings', () => {
      currentStatus = readyStatus();
      configData = {};
      currentPathname = '/settings';

      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );

      expect(screen.queryByTestId('engine-picker')).toBeNull();
      expect(screen.getByText('App')).toBeTruthy();
    });
  });

  test('does not interrupt work with a global coding-engine sign-in reminder', () => {
    currentStatus = createStatus({
      externalEngines: [
        {
          engineId: engineId('codex'),
          name: 'Codex',
          engineConnectionId: engineConnectionId('codex'),
          detected: true,
          ready: false,
          source: null,
          reason: 'sign_in_required',
        },
      ],
    });
    render(
      <OnboardingGate>
        <div>App</div>
      </OnboardingGate>,
    );

    expect(screen.queryByTestId('setup-launcher')).toBeNull();
    expect(screen.getByText('App')).toBeTruthy();
  });

  test('a chat-ready status renders the app shell without a setup launcher', () => {
    currentStatus = chatReadyStatus();

    render(
      <OnboardingGate>
        <button type="button">Underlying app action</button>
      </OnboardingGate>,
    );

    expect(screen.queryByTestId('setup-launcher')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Underlying app action' }),
    ).toBeTruthy();
  });

  test('surfaces one credential reconnect action after a protected request is rejected', async () => {
    currentStatus = chatReadyStatus();
    credentialState = 'required';

    render(
      <OnboardingGate>
        <div>App</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );

    expect(
      (await screen.findByRole('dialog', { name: 'Station details' }))
        .textContent,
    ).toMatch(/Request access to reconnect to Tailnet Station/i);
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    expect(
      await screen.findByText('Connection manager: request-access'),
    ).toBeTruthy();
  });

  describe('a Station on this computer reached over the pinned listener (#6019)', () => {
    const pinnedDesktop = () => {
      platformProfile = {
        ...platformProfile,
        isTauri: true,
        target: 'macos',
        isDesktop: true,
      };
      currentStatus = chatReadyStatus();
      credentialState = 'required';
      activeConnectionId = 'station-profile:this-computer';
      activeCredentialRef = {
        kind: 'station-bearer',
        id: 'host-enrolled:4b1c',
      };
      nativeProfileRefreshMock.mockClear();
      toastMocks.showToast.mockClear();
    };
    const reconnectCalls = () =>
      vi
        .mocked(invokeTauri)
        .mock.calls.filter(
          ([command]) => command === 'station_local_service_reconnect',
        );
    const renderGate = () =>
      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

    test('offers Reconnect instead of re-pairing, and reconnects only on the click', async () => {
      pinnedDesktop();
      vi.mocked(invokeTauri).mockImplementation(async (command: string) =>
        command === 'station_local_service_reconnect'
          ? 'this-computer'
          : undefined,
      );
      renderGate();
      const details = await screen.findByRole('dialog', {
        name: 'Station details',
      });
      expect(details.textContent).toMatch(
        /This app’s access to Tailnet Station was removed/,
      );
      expect(
        screen.queryByRole('button', { name: 'Request access' }),
      ).toBeNull();
      // Nothing reconnects on its own.
      expect(reconnectCalls()).toHaveLength(0);

      fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
      await waitFor(() => expect(reconnectCalls()).toHaveLength(1));
      // The renderer names only the saved Station; the shell confirms any
      // identity change itself.
      expect(reconnectCalls()[0]).toEqual([
        'station_local_service_reconnect',
        { profileName: 'this-computer' },
      ]);
      await waitFor(() => expect(nativeProfileRefreshMock).toHaveBeenCalled());
      expect(toastMocks.showToast).not.toHaveBeenCalled();
    });

    test('a cancelled native confirmation changes nothing and says nothing', async () => {
      pinnedDesktop();
      vi.mocked(invokeTauri).mockImplementation(async (command: string) => {
        if (command === 'station_local_service_reconnect')
          throw {
            code: 'local_service_reconnect_refused',
            message: 'reconnect:declined',
          };
        return undefined;
      });
      renderGate();
      await screen.findByRole('dialog', { name: 'Station details' });
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
      await waitFor(() => expect(reconnectCalls()).toHaveLength(1));
      // Let the refused call settle before checking what followed it.
      await act(async () => {
        await Promise.resolve();
      });
      expect(nativeProfileRefreshMock).not.toHaveBeenCalled();
      expect(toastMocks.showToast).not.toHaveBeenCalled();
    });

    test('a refusal names its remedy, including a connection Station could not remove', async () => {
      pinnedDesktop();
      vi.mocked(invokeTauri).mockImplementation(async (command: string) => {
        if (command === 'station_local_service_reconnect')
          throw {
            code: 'local_service_reconnect_unrevoked',
            message: 'reconnect:unrevoked',
          };
        return undefined;
      });
      renderGate();
      await screen.findByRole('dialog', { name: 'Station details' });
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
      await waitFor(() =>
        expect(toastMocks.showToast).toHaveBeenCalledWith(
          expect.stringMatching(
            /Remove the newest Station app entry from Devices/,
          ),
        ),
      );
      expect(nativeProfileRefreshMock).not.toHaveBeenCalled();
    });

    test('the connections dialog reconnects through the shell, not by self-provisioning', async () => {
      pinnedDesktop();
      pendingLocalSelfProvisionProfileNameMock.mockReturnValue('local');
      vi.mocked(invokeTauri).mockImplementation(async (command: string) =>
        command === 'station_local_service_reconnect'
          ? 'this-computer'
          : undefined,
      );
      renderGate();
      act(() => openConnectionsModal({ mode: 'pair-host' }));
      expect(await screen.findByTestId('connection-manager')).toBeTruthy();
      expect(reconnectCalls()).toHaveLength(0);

      await act(async () => {
        expect(await reconnectLocal?.()).toBe(true);
      });
      expect(reconnectCalls()).toEqual([
        ['station_local_service_reconnect', { profileName: 'this-computer' }],
      ]);
      expect(
        vi
          .mocked(invokeTauri)
          .mock.calls.some(
            ([command]) => command === 'station_local_self_provision',
          ),
      ).toBe(false);
      expect(nativeProfileRefreshMock).toHaveBeenCalledOnce();
    });

    test('an ordinary saved Station keeps the request-access path', async () => {
      pinnedDesktop();
      activeCredentialRef = { kind: 'station-bearer', id: 'paired:4b1c' };
      renderGate();
      expect(
        (await screen.findByRole('dialog', { name: 'Station details' }))
          .textContent,
      ).toMatch(/Request access to reconnect to Tailnet Station/);
      expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    });
  });

  test('keeps the connected shell mounted while a newly selected connection needs credentials', async () => {
    currentStatus = chatReadyStatus();
    const { rerender } = render(
      <OnboardingGate>
        <div>App shell</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );

    currentStatus = null;
    credentialState = 'required';
    rerender(
      <OnboardingGate>
        <div>App shell</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );

    expect(screen.getByText('App shell')).toBeTruthy();
    expect(
      (await screen.findByRole('dialog', { name: 'Station details' }))
        .textContent,
    ).toMatch(/Request access to reconnect to Tailnet Station/i);
    expect(screen.queryByText('Pair this device to a Station')).toBeNull();
  });

  test('keeps the connected shell mounted while a new connection status loads', () => {
    currentStatus = chatReadyStatus();
    const { rerender } = render(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );

    currentStatus = null;
    isLoading = true;
    rerender(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );

    expect(screen.getByText('App shell')).toBeTruthy();
    expect(screen.queryByText('Station')).toBeNull();
  });

  test('preserves shell and modal identity across loading and credential repair states', async () => {
    currentStatus = chatReadyStatus();
    const { rerender } = render(
      <OnboardingGate>
        <div data-testid="app-shell-node">App shell</div>
      </OnboardingGate>,
    );
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));
    const shellNode = screen.getByTestId('app-shell-node');
    const modalNode = await screen.findByTestId('connection-manager');

    currentStatus = null;
    isLoading = true;
    rerender(
      <OnboardingGate>
        <div data-testid="app-shell-node">App shell</div>
      </OnboardingGate>,
    );
    expect(screen.getByTestId('app-shell-node')).toBe(shellNode);
    expect(screen.getByTestId('connection-manager')).toBe(modalNode);

    isLoading = false;
    credentialState = 'required';
    rerender(
      <OnboardingGate>
        <div data-testid="app-shell-node">App shell</div>
      </OnboardingGate>,
    );
    expect(screen.getByTestId('app-shell-node')).toBe(shellNode);
    expect(screen.getByTestId('connection-manager')).toBe(modalNode);
  });

  test('wires the local-server Restart handler into the steady-state modal on a supervising desktop', async () => {
    // The catch-all modal (reached once connected / after a remote pairs) is
    // exactly the PR's headline scenario: paired remote → local server later
    // fails. It must carry the restart affordance too.
    platformProfile = {
      isTauri: true,
      target: 'macos',
      isMobile: false,
      isDesktop: true,
      supervisesBundledServer: true,
    };
    // A real saved remote is present (the headline scenario: paired remote →
    // local server later fails), so the gate skips the supervisor-phase screen
    // and reaches the steady-state catch-all modal.
    connections = [
      {
        id: 'remote',
        name: 'Paired Station',
        environmentId: 'env-1',
        endpoints: [],
        selectedEndpointId: '',
      },
    ];
    currentStatus = chatReadyStatus();
    // The status the real scenario carries. This fixture used to be omitted
    // entirely, leaving it null — which happened to pass while the handler
    // was gated on `supervisesBundledServer` alone. It is now also gated on
    // sidecar ownership (the command refuses for any other owner), so the
    // test has to say who owns the home, the same as the app does.
    bundledStatus = {
      phase: 'failed',
      attempt: 5,
      maxAttempts: 5,
      apiBase: null,
      port: null,
      lastExitCode: 1,
      nextRetryInMs: null,
      logPath: '/tmp/station-server.log',
      ownership: 'sidecar',
      canRunInBackground: true,
      failClosed: false,
      message: '',
    };

    render(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));

    const restart = await screen.findByTestId('cm-restart-injected');
    fireEvent.click(restart);
    expect(restartBundledServerMock).toHaveBeenCalledTimes(1);
    // A restart that genuinely reached the host and succeeded has nothing to
    // report — the toast stays quiet.
    expect(toastMocks.upsertToast).not.toHaveBeenCalled();
  });

  /**
   * archive#4475 — `restartBundledServer`'s own doc comment says the boolean
   * exists "so the recovery screen can tell the user when it didn't [reach
   * the host]", but both callers of it discarded that boolean with a bare
   * `void restartBundledServer;` — a dangling proxy (tailscale serve → a
   * port nothing owns) makes the restart POST fail, and the button read as
   * dead: no error, no re-enable, nothing. This is the mechanism check: a
   * failed restart must surface visibly and the control must remain
   * re-tappable (never disabled, so nothing to assert there beyond the
   * click firing again below).
   */
  test('surfaces a visible failure when the restart request does not reach the host', async () => {
    platformProfile = {
      isTauri: true,
      target: 'macos',
      isMobile: false,
      isDesktop: true,
      supervisesBundledServer: true,
    };
    connections = [
      {
        id: 'remote',
        name: 'Paired Station',
        environmentId: 'env-1',
        endpoints: [],
        selectedEndpointId: '',
      },
    ];
    currentStatus = chatReadyStatus();
    bundledStatus = {
      phase: 'failed',
      attempt: 5,
      maxAttempts: 5,
      apiBase: null,
      port: null,
      lastExitCode: 1,
      nextRetryInMs: null,
      logPath: '/tmp/station-server.log',
      ownership: 'sidecar',
      canRunInBackground: true,
      failClosed: false,
      message: '',
    };
    restartBundledServerMock.mockResolvedValue(false);

    render(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));

    const restart = await screen.findByTestId('cm-restart-injected');
    fireEvent.click(restart);

    await waitFor(() =>
      expect(toastMocks.upsertToast).toHaveBeenCalledTimes(1),
    );
    expect(toastMocks.upsertToast.mock.calls[0]?.[0]).toMatchObject({
      message: expect.stringMatching(/couldn.t restart/i),
      dedupeKey: 'local-station-restart',
      tone: 'error',
      duration: 0,
      recallText: 'The local Station could not restart.',
    });
    // archive#4512: sticky until dismissed — a 5s default would
    // vanish this toast, "Retry" and all, while the reader was still
    // reading the first sentence of a restart failure.
    // Re-tappable: nothing about the control (never disabled to begin with)
    // stops a second attempt from reaching the same request again.
    fireEvent.click(restart);
    expect(restartBundledServerMock).toHaveBeenCalledTimes(2);
  });

  /**
   * archive#4512 — a prior round claimed "re-tappable" evidence
   * by re-clicking the ORIGINAL restart control, which never exercises the
   * toast's own retry action at all. A reviewer's that
   * deleted the whole `actions` argument from the `showToast` call stayed
   * green against all 79 tests in this file, because nothing invoked it.
   * This drives the action's `onClick` directly, the way a reader clicking
   * "Retry" IN THE TOAST (not back on the original control) would.
   */
  test.each([
    'sequential retry',
    'older overlapping success',
    'older overlapping failure',
  ] as const)(
    'restart failures retain the current actionable notice: %s',
    async (scenario) => {
      const { toastStore: realToastStore } = await vi.importActual<
        typeof import('../contexts/ToastContext')
      >('../contexts/ToastContext');
      toastMocks.upsertToast.mockImplementation((options: ToastOptions) =>
        realToastStore.upsert(options),
      );
      toastMocks.dismissToast.mockImplementation((id: string) =>
        realToastStore.dismiss(id),
      );
      realToastStore.dismissAll();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      platformProfile = {
        isTauri: true,
        target: 'macos',
        isMobile: false,
        isDesktop: true,
        supervisesBundledServer: true,
      };
      connections = [
        {
          id: 'remote',
          name: 'Paired Station',
          environmentId: 'env-1',
          endpoints: [],
          selectedEndpointId: '',
        },
      ];
      currentStatus = chatReadyStatus();
      bundledStatus = {
        phase: 'failed',
        attempt: 5,
        maxAttempts: 5,
        apiBase: null,
        port: null,
        lastExitCode: 1,
        nextRetryInMs: null,
        logPath: '/tmp/station-server.log',
        ownership: 'sidecar',
        canRunInBackground: true,
        failClosed: false,
        message: '',
      };
      restartBundledServerMock.mockResolvedValue(false);

      try {
        render(
          <OnboardingGate>
            <div>App shell</div>
          </OnboardingGate>,
        );
        fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));
        fireEvent.click(await screen.findByTestId('cm-restart-injected'));

        await waitFor(() =>
          expect(toastMocks.upsertToast).toHaveBeenCalledTimes(1),
        );
        expect(restartBundledServerMock).toHaveBeenCalledTimes(1);

        // The EFFECT, from the real store — not the mocked call's arguments.
        const toastBefore = realToastStore
          .getSnapshot()
          .find((t) => t.message.match(/couldn.t restart/i));
        expect(
          toastBefore,
          'restart-failure toast never reached the real store',
        ).toBeTruthy();

        // Run every timer the store scheduled. A `duration: 0` toast must
        // still be present after this — the exact case broke.
        act(() => {
          vi.runAllTimers();
        });
        const toastAfter = realToastStore
          .getSnapshot()
          .find((t) => t.message.match(/couldn.t restart/i));
        expect(
          toastAfter,
          'the restart-failure toast auto-dismissed despite duration: 0',
        ).toBeTruthy();

        expect(toastAfter?.actions).toHaveLength(1);
        expect(toastAfter?.actions?.[0]?.label).toBe('Retry');
        if (scenario !== 'sequential retry') {
          const latestSucceeds = scenario === 'older overlapping failure';
          restartBundledServerMock.mockResolvedValue(latestSucceeds);
          let finishOlder!: (ok: boolean) => void;
          restartBundledServerMock.mockImplementationOnce(
            () =>
              new Promise<boolean>((resolve) => {
                finishOlder = resolve;
              }),
          );
          act(() => {
            toastAfter?.actions?.[0]?.onClick();
          });
          expect(restartBundledServerMock).toHaveBeenCalledTimes(2);
          act(() => {
            toastAfter?.actions?.[0]?.onClick();
          });
          if (latestSucceeds) {
            await waitFor(() =>
              expect(realToastStore.getSnapshot()).toHaveLength(0),
            );
          } else {
            await waitFor(() =>
              expect(toastMocks.upsertToast).toHaveBeenCalledTimes(2),
            );
          }
          await act(async () => {
            finishOlder(!latestSucceeds);
          });
          expect(realToastStore.getSnapshot()).toEqual(
            latestSucceeds
              ? []
              : [
                  expect.objectContaining({
                    id: toastBefore?.id,
                    occurrences: 2,
                    actions: [expect.objectContaining({ label: 'Retry' })],
                  }),
                ],
          );
          return;
        }
        act(() => {
          toastAfter?.actions?.[0]?.onClick();
        });
        await waitFor(() =>
          expect(toastMocks.upsertToast).toHaveBeenCalledTimes(2),
        );
        expect(restartBundledServerMock).toHaveBeenCalledTimes(2);
        expect(realToastStore.getSnapshot()).toHaveLength(1);
        const repeated = realToastStore.getSnapshot()[0];
        expect(repeated.id).toBe(toastBefore?.id);
        expect(repeated.occurrences).toBe(2);
        restartBundledServerMock.mockResolvedValue(true);
        act(() => {
          repeated.actions?.[0]?.onClick();
        });
        await waitFor(() =>
          expect(toastMocks.dismissToast).toHaveBeenCalledWith(repeated.id),
        );
        expect(restartBundledServerMock).toHaveBeenCalledTimes(3);
        expect(realToastStore.getSnapshot()).toHaveLength(0);
      } finally {
        vi.useRealTimers();
        realToastStore.dismissAll();
      }
    },
  );

  test('withholds the modal Restart handler when the sidecar does not own the home', async () => {
    // The negative the gate exists for, and the one nothing asserted: a
    // service-owned (or unowned) home refuses restart_bundled_server, so
    // offering the control routes the user to a button that does nothing.
    platformProfile = {
      isTauri: true,
      target: 'macos',
      isMobile: false,
      isDesktop: true,
      supervisesBundledServer: true,
    };
    connections = [
      {
        id: 'remote',
        name: 'Paired Station',
        environmentId: 'env-1',
        endpoints: [],
        selectedEndpointId: '',
      },
    ];
    currentStatus = chatReadyStatus();
    // The positive case's status with ONLY ownership changed, so the absence
    // below can only come from the ownership gate.
    bundledStatus = {
      phase: 'failed',
      attempt: 5,
      maxAttempts: 5,
      apiBase: null,
      port: null,
      lastExitCode: 1,
      nextRetryInMs: null,
      logPath: '/tmp/station-server.log',
      ownership: 'service',
      canRunInBackground: true,
      failClosed: false,
      message: '',
    };

    render(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));

    expect(await screen.findByTestId('connection-manager')).toBeTruthy();
    expect(screen.queryByTestId('cm-restart-injected')).toBeNull();
  });

  test('does not pass a restart handler to the steady-state modal when the desktop does not supervise', async () => {
    // Web/mobile parity: no bundled server, so nothing to restart from here.
    currentStatus = chatReadyStatus();

    render(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));

    expect(await screen.findByTestId('connection-manager')).toBeTruthy();
    expect(screen.queryByTestId('cm-restart-injected')).toBeNull();
  });

  test('closing Station details preserves the credential repair action until the condition clears', async () => {
    currentStatus = null;
    credentialState = 'required';
    render(
      <OnboardingGate>
        <div>App</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );
    expect(
      screen.queryByRole('button', { name: /dismiss pairing reminder/i }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Close Station details' }),
    );
    expect(
      screen.queryByRole('dialog', { name: 'Station details' }),
    ).toBeNull();
    act(openStationDetails);
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    expect(
      await screen.findByText('Connection manager: request-access'),
    ).toBeTruthy();
  });

  test('keeps initial credential repair in Station details while the shell stays mounted', async () => {
    currentStatus = null;
    credentialState = 'required';

    render(
      <OnboardingGate>
        <div>App</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );

    expect(screen.getByText('App')).toBeTruthy();
    expect(
      (await screen.findByRole('dialog', { name: 'Station details' }))
        .textContent,
    ).toMatch(/Request access to reconnect to Tailnet Station/);
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    expect(
      await screen.findByText('Connection manager: request-access'),
    ).toBeTruthy();
  });

  test('withholds the fresh mobile shell and launches QR pairing through the welcome boundary', async () => {
    platformProfile = {
      isTauri: true,
      target: 'ios',
      isMobile: true,
      isDesktop: false,
      supervisesBundledServer: false,
    };
    currentStatus = null;

    render(
      <OnboardingGate>
        <MobileWelcomeBoundary>
          <div>App</div>
          <StationDetailsSurface />
        </MobileWelcomeBoundary>
      </OnboardingGate>,
    );

    expect(screen.queryByText('App')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Connect to your Station',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }));
    expect(
      await screen.findByText('Connection manager: pair-device'),
    ).toBeTruthy();
  });

  test('keeps the fresh mobile QR action stable across shell rerenders', async () => {
    platformProfile = {
      isTauri: true,
      target: 'ios',
      isMobile: true,
      isDesktop: false,
      supervisesBundledServer: false,
    };
    currentStatus = null;

    const view = render(
      <OnboardingGate>
        <MobileWelcomeBoundary>
          <div>App</div>
          <StationDetailsSurface />
        </MobileWelcomeBoundary>
      </OnboardingGate>,
    );
    const connect = await screen.findByRole('button', {
      name: 'Scan a QR code',
    });
    const presentSpy = vi.spyOn(bannerStore, 'present');
    const dismissSpy = vi.spyOn(bannerStore, 'dismiss');
    presentSpy.mockClear();
    dismissSpy.mockClear();

    view.rerender(
      <OnboardingGate>
        <MobileWelcomeBoundary>
          <div>App rerendered</div>
          <StationDetailsSurface />
        </MobileWelcomeBoundary>
      </OnboardingGate>,
    );

    expect(screen.getByRole('button', { name: 'Scan a QR code' })).toBe(
      connect,
    );
    expect(dismissSpy).not.toHaveBeenCalledWith(BANNER_IDS.deviceConnection);
    expect(presentSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: BANNER_IDS.deviceConnection }),
    );
    fireEvent.click(connect);
    expect(
      await screen.findByText('Connection manager: pair-device'),
    ).toBeTruthy();
  });

  test('keeps the mobile shell available for a saved host that is offline before first success', () => {
    platformProfile = {
      isTauri: true,
      target: 'android',
      isMobile: true,
      isDesktop: false,
      supervisesBundledServer: false,
    };
    connections = [
      {
        id: 'saved-lan',
        name: 'Tailnet Station',
        url: 'http://localhost:3242',
        endpoints: [{ id: 'endpoint-1', kind: 'lan-http' }],
        selectedEndpointId: 'endpoint-1',
        environmentId: null,
      },
    ];
    currentStatus = null;

    render(
      <OnboardingGate>
        <MobileWelcomeBoundary>
          <div>App</div>
          <StationDetailsSurface />
        </MobileWelcomeBoundary>
      </OnboardingGate>,
    );

    expect(screen.getByText('App')).toBeTruthy();
    expect(screen.queryByText('Connect to Station')).toBeNull();
    expect(screen.queryByText("Can't reach server")).toBeNull();
  });

  test('keeps the shell available and discloses a live pairing approval wait', async () => {
    platformProfile = {
      isTauri: false,
      target: 'web',
      isMobile: true,
      isDesktop: false,
      supervisesBundledServer: false,
    };
    activeConnectionUrl = 'http://localhost:3242';
    connections = [
      {
        id: 'saved-lan',
        name: 'Tailnet Station',
        url: 'http://localhost:3242',
        endpoints: [{ id: 'endpoint-1', kind: 'lan-http' }],
        selectedEndpointId: 'endpoint-1',
        environmentId: null,
      },
    ];
    currentStatus = null;
    const now = Date.now();
    globalThis.localStorage.setItem(
      'station-pairing-pending-exchange:v1:http://localhost:3242:direct',
      JSON.stringify({
        endpoint: 'http://localhost:3242',
        offerId: 'offer-1',
        proof: 'proof-1',
        requestId: 'request-1',
        requestedAt: now - 60_000,
        expiresAt: now + 240_000,
        browserSession: false,
        requestKind: 'direct',
        targetConnectionId: 'saved-lan',
        targetConnectionLabel: 'Tailnet Station',
      }),
    );

    render(
      <OnboardingGate>
        <div>App</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );

    expect(screen.getByText('App')).toBeTruthy();
    expect(
      await screen.findByText(/Waiting for approval on Tailnet Station/),
    ).toBeTruthy();
  });

  describe('a declined request is read as declined (#3387)', () => {
    function seedPhoneAwaitingApproval() {
      platformProfile = {
        isTauri: false,
        target: 'web',
        isMobile: true,
        isDesktop: false,
        supervisesBundledServer: false,
      };
      activeConnectionUrl = 'http://localhost:3242';
      // The phone's one saved Station is BOTH the active connection and the
      // exchange's target, which is what the E2E journey actually looks like.
      // The fixture used to leave these different and still expect the banner,
      // which is exactly how an attribution defect stayed invisible.
      activeConnectionId = 'saved-lan';
      // The phone in the pairing journey has no credential yet — the state
      // that also arms the credential banner once the wait is over.
      credentialState = 'required';
      connections = [
        {
          id: 'saved-lan',
          name: 'Tailnet Station',
          url: 'http://localhost:3242',
          endpoints: [{ id: 'endpoint-1', kind: 'lan-http' }],
          selectedEndpointId: 'endpoint-1',
          environmentId: null,
          credentialState: 'required',
        },
      ];
      currentStatus = null;
      const now = Date.now();
      globalThis.localStorage.setItem(
        'station-pairing-pending-exchange:v1:http://localhost:3242:direct',
        JSON.stringify({
          endpoint: 'http://localhost:3242',
          offerId: 'offer-1',
          proof: 'proof-1',
          requestId: 'request-1',
          requestedAt: now - 60_000,
          expiresAt: now + 240_000,
          browserSession: false,
          requestKind: 'direct',
          targetConnectionId: 'saved-lan',
          targetConnectionLabel: 'Tailnet Station',
        }),
      );
      pairingReconcilerOutcome = {
        title: 'Access request declined',
        message:
          // The reconciler's real output since archive#3849: the shared map
          // names the Station by its browser-local label, so a banner about a
          // Station the reader is not looking at says which one.
          'Tailnet Station declined this device. Request access again if that was unexpected.',
      };
    }

    test('keeps the declined request actionable in Station details', async () => {
      seedPhoneAwaitingApproval();

      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      expect(
        await screen.findByText(/Tailnet Station declined this device/),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Request access again' }),
      ).toBeTruthy();
    });

    test('withdraws the superseded waiting claim', async () => {
      seedPhoneAwaitingApproval();

      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      await screen.findByText(/Tailnet Station declined this device/);
      expect(
        screen.queryByText(/Waiting for approval on Tailnet Station/),
      ).toBeNull();
    });

    test('does not publish a second request-access instruction after a decline', async () => {
      seedPhoneAwaitingApproval();

      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      await screen.findByText(/Tailnet Station declined this device/);
      expect(
        screen.queryByText(/Request access to reconnect to Tailnet Station/),
      ).toBeNull();
    });

    /**
     * Requesting access never activates its target: the list row's handler
     * stops propagation so the row is not selected, and the deep-link path
     * find-or-ADDS a connection without activating it. So the Station that
     * declined is routinely NOT the one in front of the user.
     */
    function seedTwoStationsWithBRequesting() {
      seedPhoneAwaitingApproval();
      // A is active and healthy; B is saved, needs access, and is the target
      // of the pending exchange.
      activeConnectionId = 'station-a';
      credentialState = 'required';
      connections = [
        {
          id: 'station-a',
          name: 'Station A',
          url: 'http://localhost:3242',
          endpoints: [{ id: 'endpoint-a', kind: 'lan-http' }],
          selectedEndpointId: 'endpoint-a',
          environmentId: null,
          credentialState: 'required',
        },
        {
          id: 'saved-lan',
          name: 'Station B',
          url: 'http://localhost:9100',
          endpoints: [{ id: 'endpoint-b', kind: 'lan-http' }],
          selectedEndpointId: 'endpoint-b',
          environmentId: null,
          credentialState: 'required',
        },
      ];
    }

    test('attributes a decline to the Station that declined, not the active one', async () => {
      seedTwoStationsWithBRequesting();

      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      // Withholding it would be the original archive#3387 defect: the user just asked
      // B for access and got refused. It renders — naming B.
      const banner = await screen.findByText(
        /Tailnet Station declined this device/,
      );
      expect(banner.textContent).toContain('Station B');
    });

    test('names the other Station once in a matching-number refusal', async () => {
      seedTwoStationsWithBRequesting();
      const message =
        'Station B turned this device down because the number typed there didn’t match. Ask for access again if that was you.';
      pairingReconcilerOutcome = {
        title: 'Number didn’t match',
        message,
        reason: 'match_mismatch',
      };

      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      expect(
        (await screen.findByText(/Station B turned this device down/))
          .textContent,
      ).toBe(message);
    });

    test('does not let B’s decline pass as the active Station’s state', async () => {
      seedTwoStationsWithBRequesting();

      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );
      const banner = await screen.findByText(
        /Tailnet Station declined this device/,
      );

      // It must not read as A's answer. The decline takes the band's one
      // visible slot (see the disclosed tradeoff in OnboardingGate), so naming
      // its subject is what keeps it honest.
      expect(banner.textContent).toContain('Station B');
      expect(banner.textContent).not.toContain('Station A');
    });

    test('shows a decline for a target the deep-link path added but never activated', async () => {
      seedTwoStationsWithBRequesting();
      // `resolvePendingTarget` find-or-adds by origin and does not activate,
      // so the target is a connection the user has never selected. Keyed on
      // the target alone with no render for a non-active subject, this decline
      // would be invisible — archive#3387 reintroduced.
      activeConnectionId = 'station-a';

      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      expect(
        await screen.findByText(/Tailnet Station declined this device/),
      ).toBeTruthy();
    });

    test('starts naming its subject once a different Station is selected', async () => {
      seedPhoneAwaitingApproval();

      const { rerender } = render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );
      // One Station, and it is the subject: the copy stands unqualified.
      const banner = await screen.findByText(
        /Tailnet Station declined this device/,
      );
      expect(banner.textContent).not.toContain('Tailnet Station:');

      // Select a different Station. The decline is still true, and still about
      // the first one — so it must now say which.
      activeConnectionId = 'other-station';
      activeConnectionUrl = 'http://localhost:9999';
      pairingReconcilerOutcome = null;
      rerender(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      await waitFor(() => {
        expect(
          screen.getByText(/Tailnet Station declined this device/).textContent,
        ).toContain('Tailnet Station:');
      });
    });

    test('retires the decline once the same Station starts working', async () => {
      seedPhoneAwaitingApproval();

      const { rerender } = render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );
      await screen.findByText(/Tailnet Station declined this device/);

      // The Station the decline names now holds a credential. A decline that
      // outlived the condition it described would keep a working Station
      // looking refused.
      credentialState = 'saved';
      connections = [
        { ...(connections[0] as object), credentialState: 'device-session' },
      ];
      lastSuccessAt = Date.now();
      pairingReconcilerOutcome = null;
      rerender(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      await waitFor(() => {
        expect(
          screen.queryByText(/Tailnet Station declined this device/),
        ).toBeNull();
      });
    });
  });

  describe('notification priming on first connection', () => {
    // The boot-time prime skips fresh devices (see PlatformProfileContext),
    // so the first usable connection has to prime instead — otherwise the
    // permission dialog never appears before the first notification,
    // or it appears as a side effect of an incoming pairing approval, which
    // `notifier.ts` forbids.
    test('primes native notifications when pairing succeeds through the modal', async () => {
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));
      fireEvent.click(await screen.findByTestId('cm-pairing-succeeded'));
      await waitFor(() =>
        expect(primeNativeNotificationsMock).toHaveBeenCalledOnce(),
      );
    });

    test('primes native notifications when a pending exchange completes', async () => {
      platformProfile = {
        isTauri: false,
        target: 'web',
        isMobile: true,
        isDesktop: false,
        supervisesBundledServer: false,
      };
      activeConnectionUrl = 'http://localhost:3242';
      activeConnectionId = 'saved-lan';
      credentialState = 'required';
      connections = [
        {
          id: 'saved-lan',
          name: 'Tailnet Station',
          url: 'http://localhost:3242',
          endpoints: [{ id: 'endpoint-1', kind: 'lan-http' }],
          selectedEndpointId: 'endpoint-1',
          environmentId: null,
          credentialState: 'required',
        },
      ];
      currentStatus = null;
      const now = Date.now();
      globalThis.localStorage.setItem(
        'station-pairing-pending-exchange:v1:http://localhost:3242:direct',
        JSON.stringify({
          endpoint: 'http://localhost:3242',
          offerId: 'offer-1',
          proof: 'proof-1',
          requestId: 'request-1',
          requestedAt: now - 60_000,
          expiresAt: now + 240_000,
          browserSession: false,
          requestKind: 'direct',
          targetConnectionId: 'saved-lan',
          targetConnectionLabel: 'Tailnet Station',
        }),
      );
      pairingReconcilerSucceeded = true;

      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      await waitFor(() =>
        expect(primeNativeNotificationsMock).toHaveBeenCalledOnce(),
      );
    });
  });

  test('uses persisted authentication failure copy in the credential banner', async () => {
    currentStatus = null;
    credentialState = 'required';
    lastError = { reason: 'authentication-failed', at: Date.now() };

    render(
      <OnboardingGate>
        <div>App</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );

    const alert = await screen.findByRole('dialog', {
      name: 'Station details',
    });
    expect(alert.textContent).toMatch(
      /Tailnet Station isn't accepting this device/,
    );
    const card = alert;
    expect(card?.textContent).toMatch(
      /isn't authorised there\. Request access to Tailnet Station again/i,
    );
    // The copy must not send the reader at the network. This banner is the
    // surface that told a phone its answering host "may be off, asleep, or on
    // another network" while it returned 401.
    expect(card?.textContent).not.toMatch(/off, asleep|another network/i);
  });

  test('does not ask the real connectionFailureCopy to explain awaiting approval', async () => {
    currentStatus = null;
    credentialState = 'required';
    lastError = { reason: 'awaiting-approval', at: Date.now() };

    render(
      <OnboardingGate>
        <div>App</div>
        <StationDetailsSurface />
      </OnboardingGate>,
    );

    expect(screen.getByText('App')).toBeTruthy();
    expect(
      (await screen.findByRole('dialog', { name: 'Station details' }))
        .textContent,
    ).toMatch(/Request access to reconnect to Tailnet Station/);
  });

  test('keeps the web shell and connection manager reachable when the initial endpoint is unavailable', async () => {
    currentStatus = null;
    isLoading = true;
    const onSettingsAction = vi.fn();

    const view = render(
      <OnboardingGate>
        <button type="button" onClick={onSettingsAction}>
          Open Settings
        </button>
      </OnboardingGate>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(onSettingsAction).toHaveBeenCalledOnce();
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));
    expect(await screen.findByTestId('connection-manager')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Set up a broker route' }),
    ).toBeNull();
    expect(screen.queryByText("Can't reach server")).toBeNull();

    isLoading = false;
    isError = true;
    view.rerender(
      <OnboardingGate>
        <button type="button" onClick={onSettingsAction}>
          Open Settings
        </button>
      </OnboardingGate>,
    );

    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeTruthy();
    expect(screen.getByTestId('connection-manager')).toBeTruthy();
  });

  test('opens the existing native broker route editor from the first-run Stations manager', async () => {
    platformProfile = {
      isTauri: true,
      target: 'ios',
      isMobile: true,
      isDesktop: false,
      supervisesBundledServer: false,
    };
    connections = [];
    currentStatus = null;

    render(
      <QueryClientProvider client={new QueryClient()}>
        <OnboardingGate>
          <div>Home</div>
        </OnboardingGate>
      </QueryClientProvider>,
    );
    fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));

    fireEvent.click(
      await screen.findByRole('button', { name: 'Set up a broker route' }),
    );
    expect(
      await screen.findByRole('region', { name: 'Saved broker routes' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a Station' }));
    expect(
      await screen.findByLabelText(/Station application address/),
    ).toBeTruthy();
  });

  test('does not treat an injected host connection as a real saved host', async () => {
    platformProfile = {
      isTauri: true,
      target: 'ios',
      isMobile: true,
      isDesktop: false,
      supervisesBundledServer: false,
    };
    connections = [
      {
        id: 'cli-base',
        endpoints: [{ id: 'endpoint-cli', kind: 'manual' }],
        selectedEndpointId: 'endpoint-cli',
        environmentId: null,
      },
    ];
    currentStatus = null;

    render(
      <OnboardingGate>
        <MobileWelcomeBoundary>
          <div>App</div>
          <StationDetailsSurface />
        </MobileWelcomeBoundary>
      </OnboardingGate>,
    );

    expect(screen.queryByText('App')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }));
    expect(
      await screen.findByText('Connection manager: pair-device'),
    ).toBeTruthy();
  });

  describe('an approval request keeps polling while Stations is open', () => {
    // Field report: a phone submitted a pairing code (approval required),
    // reopened Stations to rename the saved Station, and the exchange stopped
    // after three 409s. Approval landed, but nothing claimed it until the
    // person happened to close the manager. This drives the REAL reconciler
    // and completion loop through a fake clock and a fake exchange endpoint.
    test('approval lands while the manager is open and connects without user action', async () => {
      vi.useFakeTimers({
        toFake: [
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'Date',
        ],
      });
      vi.stubGlobal('indexedDB', new IDBFactory());
      try {
        realPairingReconciler.component = (
          await vi.importActual<
            typeof import('../components/PendingPairingReconciler')
          >('../components/PendingPairingReconciler')
        ).default;
        compatibilityOverride.check = async () => ({ blocking: false });
        platformProfile = {
          isTauri: false,
          target: 'android',
          isMobile: true,
          isDesktop: false,
          supervisesBundledServer: false,
        };
        activeConnectionUrl = 'http://localhost:3242';
        activeConnectionId = 'saved-lan';
        credentialState = 'required';
        connections = [
          {
            id: 'saved-lan',
            name: 'Tailnet Station',
            url: 'http://localhost:3242',
            endpoints: [{ id: 'endpoint-1', kind: 'lan-http' }],
            selectedEndpointId: 'endpoint-1',
            environmentId: null,
            credentialState: 'required',
          },
        ];
        currentStatus = null;
        const requestedAt = Date.now();
        // The record the manager persists and hands off after the code submit.
        const submitted: PendingPairingExchange = {
          endpoint: 'http://localhost:3242',
          offerId: 'offer-1',
          proof: 'ABCDE12345',
          requestId: 'request-1',
          requestedAt,
          expiresAt: requestedAt + 5 * 60_000,
          browserSession: false,
          requestKind: 'code',
          targetConnectionId: 'saved-lan',
          targetConnectionLabel: 'Tailnet Station',
        };
        approvalHandoff.pending = submitted;
        let approved = false;
        let exchangeAttempts = 0;
        vi.stubGlobal(
          'fetch',
          vi.fn(async (input: RequestInfo | URL) => {
            const path = new URL(String(input)).pathname;
            if (path !== '/.well-known/station/v1/pairing/exchange')
              throw new Error(`Unexpected fetch: ${path}`);
            exchangeAttempts += 1;
            if (!approved)
              return Response.json(
                { error: 'request_not_confirmed' },
                { status: 409 },
              );
            return Response.json({
              environmentId: 'env-approved',
              credential: 'approved-credential',
              device: {
                id: 'device-1',
                name: 'Pixel',
                scope: 'station:interactive',
                createdAt: requestedAt,
                revokedAt: null,
              },
            });
          }),
        );

        render(
          <OnboardingGate>
            <div>App</div>
          </OnboardingGate>,
        );
        // Code dialog: submit persists the record and hands it to the shell,
        // and the manager stays open on its waiting view.
        fireEvent(window, new Event(OPEN_CONNECTIONS_MODAL_EVENT));
        await vi.waitFor(() => screen.getByTestId('cm-approval-pending'));
        globalThis.localStorage.setItem(
          'station-pairing-pending-exchange:v1:http://localhost:3242:code',
          JSON.stringify(submitted),
        );
        fireEvent.click(screen.getByTestId('cm-approval-pending'));
        await vi.waitFor(() => expect(exchangeAttempts).toBeGreaterThan(0), {
          timeout: 10_000,
        });

        // The person stays in Stations (renaming the Station) the whole time.
        expect(screen.getByTestId('connection-manager')).toBeTruthy();
        const attemptsWhenOpened = exchangeAttempts;
        // The claim journal (fake IndexedDB) settles on real I/O turns, so
        // advance the fake clock in steps and let real I/O run between them.
        for (let second = 0; second < 60; second += 1) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
            for (let turn = 0; turn < 5; turn += 1)
              await new Promise((resolve) => setImmediate(resolve));
          });
        }
        expect(screen.getByTestId('connection-manager')).toBeTruthy();
        // Capped 5s backoff over a minute: well over a handful more attempts.
        expect(exchangeAttempts - attemptsWhenOpened).toBeGreaterThanOrEqual(8);
        approved = true;
        await vi.waitFor(
          () => expect(primeNativeNotificationsMock).toHaveBeenCalledOnce(),
          { timeout: 10_000 },
        );
        expect(
          globalThis.localStorage.getItem(
            'station-pairing-pending-exchange:v1:http://localhost:3242:code',
          ),
        ).toBeNull();
        // Connected: the manager that showed the wait closes into the app.
        await vi.waitFor(() =>
          expect(screen.queryByTestId('connection-manager')).toBeNull(),
        );
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });
  });

  describe('desktop bundled-server supervision', () => {
    const desktopProfile = {
      isTauri: true,
      target: 'macos',
      isMobile: false,
      isDesktop: true,
      supervisesBundledServer: true,
    };

    function bundled(
      overrides: Partial<BundledServerStatus> = {},
    ): BundledServerStatus {
      return {
        phase: 'starting',
        attempt: 0,
        maxAttempts: 5,
        apiBase: null,
        port: null,
        lastExitCode: null,
        nextRetryInMs: null,
        logPath: '/tmp/station-server.log',
        ownership: 'sidecar',
        canRunInBackground: true,
        failClosed: false,
        message: '',
        ...overrides,
      };
    }

    beforeEach(() => {
      platformProfile = { ...desktopProfile };
      currentStatus = null;
    });

    test.each([
      ['before the supervisor reports', null, null],
      ['while starting', bundled({ phase: 'starting' }), /Starting Station/],
      [
        'while restarting',
        bundled({ phase: 'restarting' }),
        /Restarting Station/,
      ],
      ['while stopping', bundled({ phase: 'stopping' }), /Restarting Station/],
      [
        'while stopped',
        bundled({ phase: 'stopped' }),
        'Local Station stopped. Restart it to use local server actions.',
      ],
      [
        'after a service error',
        bundled({
          phase: 'failed',
          message: "Station's local Station stopped.",
        }),
        /local Station stopped/,
      ],
    ] as const)(
      'mounts the usable shell immediately %s',
      async (_label, status, bannerCopy) => {
        bundledStatus = status;
        render(
          <OnboardingGate>
            <button type="button">Open Settings</button>
            <StationDetailsSurface />
          </OnboardingGate>,
        );

        expect(
          screen.getByRole('button', { name: 'Open Settings' }),
        ).toBeTruthy();
        expect(screen.queryByText('Starting Station…')).toBeNull();
        if (bannerCopy) {
          const details = screen.getByRole('dialog', {
            name: 'Station details',
          });
          expect(await within(details).findByText(bannerCopy)).toBeTruthy();
          expect(
            screen.getByRole('button', { name: 'Restart Station' }),
          ).toBeTruthy();
          fireEvent.click(
            screen.getByRole('button', { name: 'Manage Stations' }),
          );
          expect(await screen.findByTestId('connection-manager')).toBeTruthy();
        } else {
          expect(
            screen.getByText('No additional Station notices.'),
          ).toBeTruthy();
        }
      },
    );

    test('keeps local-service failure actionable in Station details', async () => {
      bundledStatus = bundled({
        phase: 'failed',
        message:
          "Station's local Station stopped. Check its log and restart it.",
      });
      render(
        <OnboardingGate>
          <div>App</div>
          <StationDetailsSurface />
        </OnboardingGate>,
      );

      expect(screen.getByText('App')).toBeTruthy();
      const details = screen.getByRole('dialog', { name: 'Station details' });
      expect(
        await within(details).findByText(/local Station stopped/i),
      ).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Restart Station' }));
      expect(restartBundledServerMock).toHaveBeenCalledTimes(1);

      act(openStationDetails);
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Manage Stations',
        }),
      );
      expect(await screen.findByText('Connection manager: list')).toBeTruthy();
    });

    /**
     * archive#4475 — the banner's own "Restart Station" action used to
     * discard `restartBundledServer`'s result (`void restartBundledServer;`
     * in OnboardingGate.tsx), so a request that never reached the host (the
     * owner's dangling-tailscale-proxy scenario) left the banner reading
     * exactly as it did before the tap — a dead button, silently.
     */
    test('transfers Restart failure from Station details to a visible, retryable toast', async () => {
      const { toastStore } = await vi.importActual<
        typeof import('../contexts/ToastContext')
      >('../contexts/ToastContext');
      toastStore.dismissAll();
      toastMocks.upsertToast.mockImplementation((options: ToastOptions) =>
        toastStore.upsert(options),
      );
      toastMocks.dismissToast.mockImplementation((id: string) =>
        toastStore.dismiss(id),
      );
      bundledStatus = bundled({
        phase: 'failed',
        message:
          "Station's local Station stopped. Check its log and restart it.",
      });
      restartBundledServerMock
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      try {
        render(
          <OnboardingGate>
            <div>App</div>
            <StationDetailsSurface />
            <NotificationContainer />
          </OnboardingGate>,
        );
        const details = screen.getByRole('dialog', { name: 'Station details' });
        await within(details).findByText(/local Station stopped/i);
        fireEvent.click(
          screen.getByRole('button', { name: 'Restart Station' }),
        );
        expect(
          screen.queryByRole('dialog', { name: 'Station details' }),
        ).toBeNull();
        expect(
          await screen.findByText(/couldn.t restart the local Station/i),
        ).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await waitFor(() =>
          expect(restartBundledServerMock).toHaveBeenCalledTimes(2),
        );
        await waitFor(() =>
          expect(
            screen.queryByText(/couldn.t restart the local Station/i),
          ).toBeNull(),
        );
      } finally {
        toastStore.dismissAll();
      }
    });

    test('allows a first launch with a healthy desktop-owned sidecar and no service install', () => {
      bundledStatus = bundled({
        phase: 'running',
        apiBase: 'http://127.0.0.1:3200',
        port: 3200,
      });
      currentStatus = chatReadyStatus();
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      expect(screen.getByText('App')).toBeTruthy();
      expect(screen.queryByText('Starting Station…')).toBeNull();
    });

    test.each([
      'starting',
      'restarting',
      'stopping',
      'stopped',
      'failed',
    ] as const)(
      'keeps the booted shell and connection access mounted while the service is %s',
      async (phase) => {
        bundledStatus = bundled({ phase: 'running' });
        currentStatus = chatReadyStatus();
        const view = render(
          <OnboardingGate>
            <button type="button">Open Settings</button>
            <StationDetailsSurface />
          </OnboardingGate>,
        );

        bundledStatus = bundled({ phase, message: 'service detail' });
        currentStatus = null;
        view.rerender(
          <OnboardingGate>
            <button type="button">Open Settings</button>
            <StationDetailsSurface />
          </OnboardingGate>,
        );

        expect(
          screen.getByRole('button', { name: 'Open Settings' }),
        ).toBeTruthy();
        expect(screen.queryByText('Starting Station…')).toBeNull();
        expect(
          await screen.findByRole('button', { name: 'Restart Station' }),
        ).toBeTruthy();
        fireEvent.click(
          screen.getByRole('button', { name: 'Manage Stations' }),
        );
        expect(await screen.findByTestId('connection-manager')).toBeTruthy();
      },
    );

    test('a real saved remote host takes precedence over the supervisor screen', () => {
      bundledStatus = bundled({ phase: 'failed', attempt: 5 });
      connections = [
        {
          id: 'saved-lan',
          endpoints: [{ id: 'endpoint-1', kind: 'lan-http' }],
          selectedEndpointId: 'endpoint-1',
          environmentId: null,
        },
      ];
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      expect(screen.queryByText("Station's local service stopped")).toBeNull();
      expect(screen.getByText('App')).toBeTruthy();
    });

    test('a report-error host that does not supervise degrades to the web flow', () => {
      // TAURI_UNKNOWN_PROFILE: native, but supervisesBundledServer stays false.
      platformProfile = {
        isTauri: true,
        target: 'unknown',
        isMobile: false,
        isDesktop: false,
        supervisesBundledServer: false,
      };
      bundledStatus = null;
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      expect(screen.queryByText('Starting Station…')).toBeNull();
      expect(screen.getByText('App')).toBeTruthy();
    });
  });

  describe('local self-authorization (station#1715)', () => {
    test('web pairing has no native reconnect action', async () => {
      render(<OnboardingGate>Workspace</OnboardingGate>);
      act(() => openConnectionsModal({ mode: 'pair-host' }));
      expect(await screen.findByTestId('connection-manager')).toBeTruthy();
      expect(reconnectLocal).toBeUndefined();
    });

    test.each(['refused provisioning', 'missing module'])(
      'keeps desktop reconnect available after %s without spending more protected requests',
      async (failure) => {
        platformProfile = {
          ...platformProfile,
          isDesktop: true,
          isTauri: true,
        };
        currentStatus = chatReadyStatus();
        renderRealConnectionManager = true;
        vi.stubGlobal('indexedDB', new IDBFactory());
        const missing = vi.fn(() => {
          throw new Error('Reconnect module unavailable');
        });
        if (failure === 'missing module')
          vi.doMock('../platform/native/localServiceReconnect', missing);
        const attempts: unknown[] = [];
        vi.mocked(invokeTauri).mockImplementation(async (command, args) => {
          if (command !== 'station_local_self_provision') return 'unavailable';
          attempts.push(args);
          if (attempts.length === 1) throw new Error('refused');
          return undefined;
        });
        const reads = vi.mocked(authenticatedFetch);
        reads.mockReset().mockImplementation(async (input) => {
          const path = new URL(String(input)).pathname;
          if (
            path !== '/api/pairing/requests' &&
            path !== '/api/pairing/devices'
          )
            return Response.json(
              { error: 'Unexpected pairing request' },
              { status: 500 },
            );
          return attempts.length < 2
            ? Response.json(
                { error: { code: 'authentication_required' } },
                { status: 401 },
              )
            : Response.json(
                path.endsWith('requests') ? { requests: [] } : { devices: [] },
              );
        });
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        const view = render(
          <QueryClientProvider client={client}>
            <ConnectionsProvider defaultUrl={activeConnectionUrl}>
              <OnboardingGate>Workspace</OnboardingGate>
            </ConnectionsProvider>
          </QueryClientProvider>,
        );
        try {
          act(() =>
            openConnectionsModal({
              mode: 'pair-host',
              focusRequestId: 'review',
            }),
          );
          const dialog = within(await screen.findByRole('dialog'));
          const reconnect = await dialog.findByRole('button', {
            name: 'Reconnect this Station',
          });
          expect(attempts).toEqual([]);
          expect(missing).not.toHaveBeenCalled();
          pendingLocalSelfProvisionProfileNameMock.mockReturnValue('local');
          const before = reads.mock.calls.length;
          expect(before).toBeGreaterThanOrEqual(2);
          fireEvent.click(reconnect);
          await dialog.findByText(/reopen Station/i);
          expect(nativeProfileRefreshMock).not.toHaveBeenCalled();
          expect(reads).toHaveBeenCalledTimes(before);
          const retry = dialog.getByRole('button', {
            name: 'Reconnect this Station',
          });
          expect(retry.hasAttribute('disabled')).toBe(false);
          if (failure === 'missing module') {
            expect(missing).toHaveBeenCalledOnce();
            expect(attempts).toEqual([]);
            return;
          }
          expect(attempts).toEqual([{ profileName: 'local' }]);
          fireEvent.click(retry);
          await waitFor(() =>
            expect(nativeProfileRefreshMock).toHaveBeenCalledOnce(),
          );
          expect(attempts).toEqual([
            { profileName: 'local' },
            { profileName: 'local' },
          ]);
          await waitFor(() => expect(reads).toHaveBeenCalledTimes(before + 2));
          expect(dialog.queryByRole('alert')).toBeNull();
        } finally {
          view.unmount();
          reads.mockReset();
          vi.unstubAllGlobals();
          if (failure === 'missing module')
            vi.doUnmock('../platform/native/localServiceReconnect');
        }
      },
    );

    test('does nothing on a non-desktop platform, even with a pending profile', async () => {
      platformProfile = { ...platformProfile, isDesktop: false };
      pendingLocalSelfProvisionProfileNameMock.mockReturnValue('local');
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(pendingLocalSelfProvisionProfileNameMock).not.toHaveBeenCalled();
      expect(attemptLocalSelfProvisionOnceMock).not.toHaveBeenCalled();
    });

    test('is a no-op on desktop when no Station is pending provisioning', async () => {
      platformProfile = {
        ...platformProfile,
        isDesktop: true,
        isTauri: true,
      };
      pendingLocalSelfProvisionProfileNameMock.mockReturnValue(undefined);
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      await waitFor(() =>
        expect(pendingLocalSelfProvisionProfileNameMock).toHaveBeenCalled(),
      );
      expect(attemptLocalSelfProvisionOnceMock).not.toHaveBeenCalled();
    });

    test('attempts provisioning once on desktop when a Station is pending, and refetches status on success', async () => {
      platformProfile = {
        ...platformProfile,
        isDesktop: true,
        isTauri: true,
      };
      pendingLocalSelfProvisionProfileNameMock.mockReturnValue('local');
      attemptLocalSelfProvisionOnceMock.mockResolvedValue(true);
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      await waitFor(() =>
        expect(attemptLocalSelfProvisionOnceMock).toHaveBeenCalledTimes(1),
      );
      expect(attemptLocalSelfProvisionOnceMock).toHaveBeenCalledWith(
        expect.objectContaining({ profileName: 'local' }),
      );
      expect(nativeProfileRefreshMock).toHaveBeenCalledTimes(1);
      expect(forceRefetch).toHaveBeenCalledTimes(1);
    });

    test('does not refresh or refetch when the attempt does not provision', async () => {
      platformProfile = {
        ...platformProfile,
        isDesktop: true,
        isTauri: true,
      };
      pendingLocalSelfProvisionProfileNameMock.mockReturnValue('local');
      attemptLocalSelfProvisionOnceMock.mockResolvedValue(false);
      render(
        <OnboardingGate>
          <div>App</div>
        </OnboardingGate>,
      );
      await waitFor(() =>
        expect(attemptLocalSelfProvisionOnceMock).toHaveBeenCalledTimes(1),
      );
      expect(nativeProfileRefreshMock).not.toHaveBeenCalled();
      expect(forceRefetch).not.toHaveBeenCalled();
    });
  });
});

import {
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
