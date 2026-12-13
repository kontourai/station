/**
 * OnboardingGate keeps the shell available when a Station endpoint is
 * unavailable. ConnectionBannerSource owns reachability disclosure while this
 * component retains only true pre-shell onboarding and local-service gates.
 */

import {
  attemptLocalSelfProvisionOnce,
  ConnectionManagerModal,
  clearPendingExchange,
  connectionFailureCopy,
  loadPendingExchange,
  PENDING_EXCHANGE_CHANGE_EVENT,
  type PendingPairingExchange,
  restoreHeldPairingExchanges,
  retryLocalSelfProvisionAfterRejection,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { pairingStateCopy } from '@kontourai/station-contracts/pairing-copy';
import {
  authenticatedFetch,
  useForceRefetchSystemStatus,
} from '@kontourai/station-sdk';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../contexts/banner-store';
import { navigationStore } from '../contexts/navigation-store';
import { useToast } from '../contexts/ToastContext';
import { useConnectionLabel } from '../hooks/useActiveStationName';
import { useManagedRemoteClientsLimit } from '../hooks/useManagedRemoteClientsRefusal';
import { usePairingDeepLink } from '../hooks/usePairingDeepLink';
import { useSystemStatus } from '../hooks/useSystemStatus';
import { checkHostCompatibility } from '../lib/compatibilityLoader';
import {
  CONNECTION_SETUP_RETURN_EVENT,
  consumePendingConnectionsModal,
  type DeviceRequestOutcome,
  OPEN_CONNECTIONS_MODAL_EVENT,
  type OpenConnectionsModalDetail,
} from '../lib/connectionModalEvents';
import {
  checkServerHealth,
  checkServerHealthDetailed,
  probeServerConnection,
} from '../lib/serverHealth';
import { hasLocalStationForProfile } from '../platform/client-origin-surface';
import { triggerHaptic } from '../platform/native/haptics';
import { reconnectLocalService } from '../platform/native/localServiceReconnect';
import { primeNativeNotifications } from '../platform/native/notify';
import { invokeTauri } from '../platform/native/tauriInvoke';
import {
  nativeProfileBootstrapRecoveryError,
  nativeProfileRepository,
  usePlatformProfile,
} from '../platform/PlatformProfileContext';
import {
  restartBundledServer,
  useBundledServerStatus,
} from '../platform/useBundledServerStatus';
import { Button } from './Button';
import { LazyBoundary } from './LazyBoundary';
import { ManagedRemoteClientsNote } from './managed/ManagedRemoteClientsNote';
import { StationExtensionsAccess } from './registry/StationExtensionsAccess';

type ConnectionModalMode =
  | 'list'
  | 'pair-device'
  | 'pair-code'
  | 'discover'
  | 'request-access'
  | 'devices'
  | 'pair-host';

const loadNativeRelayRouteProfiles = () =>
  import('../views/connections-hub/RelayRouteProfiles').then((module) => ({
    default: module.RelayRouteProfiles,
  }));

function NativeRelayRouteSetupFooter() {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <h3>Connect through a broker route</h3>
      <p>
        Save a Station and broker route when a direct address or pairing code is
        not available.
      </p>
      <Button
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        {expanded ? 'Hide broker route setup' : 'Set up a broker route'}
      </Button>
      {expanded ? (
        <LazyBoundary
          load={loadNativeRelayRouteProfiles}
          componentProps={{}}
          pending={null}
        />
      ) : null}
    </>
  );
}

const loadConnectStationDialog = () =>
  import('../views/connections-hub/ConnectStationDialog').then((module) => ({
    default: module.ConnectStationDialog,
  }));

const PAIRING_APPROVAL_BANNER_ID = 'chrome:onboarding:pairing-approval';

/**
 * Which phone app a pairing QR code opens (#6048). The desktop app knows its
 * own channel. A browser page has none, so it asks the Station it is
 * connected to: a Nightly Station's own pages make Nightly links, which is the
 * app a person running Nightly on the computer most likely has on the phone.
 * Anything else, including an older Station that reports no channel, makes
 * links for the released app. The person can still change it under the code.
 */
export function pairingAppChannel(
  profile: { isTauri: boolean; channel?: 'stable' | 'dev' | 'nightly' },
  stationBuildChannel: string | undefined,
): 'stable' | 'nightly' {
  const channel = profile.isTauri ? profile.channel : stationBuildChannel;
  return channel === 'nightly' ? 'nightly' : 'stable';
}
/**
 * Module-scope loaders (archive#2605 keeps these out of render), handed to
 * `LazyBoundary` rather than `lazy` directly: a rejected import is cached
 * by React forever, so an unguarded chunk 404 — which every `station upgrade`
 * can produce by rebuilding `dist-ui` under an open tab — blanks the whole
 * app shell from here (archive#2773).
 */
const loadPendingPairingReconciler = () =>
  import('./PendingPairingReconciler').then((module) => ({
    default: module.PendingPairingReconciler,
  }));
const loadBundledServiceBanner = () =>
  import('./BundledServiceBanner').then((module) => ({
    default: module.BundledServiceBanner,
  }));

export function OnboardingGate({ children }: { children: ReactNode }) {
  const { data: systemStatus, refetch } = useSystemStatus();
  const { apiBase, activeConnection, connections } = useConnections();
  const activeHealth = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  // COMPOSITION BOUNDARY (hosted connect-modal regression): this gate mounts
  // ABOVE `AuthorityQueryProvider` inside `RecoveryQueryBoundary`, so the
  // open access-request flow survives activation transitions that replace
  // the entire protected subtree. Its queries are recovery-scoped
  // (keyed by apiBase, or dropped on switch by the boundary) — and the
  // archive#1290 protected-cache invalidation this gate used to host moved
  // with the client it targets (`AuthoritySwitchInvalidator`, inside the
  // authority tree): invalidating from here would mark the recovery cache
  // stale while the protected one kept serving the previous server.
  const forceRefetch = useForceRefetchSystemStatus(apiBase);
  const profile = usePlatformProfile();
  const bundledStatus = useBundledServerStatus(profile.supervisesBundledServer);
  const { showToast, upsertToast, dismissToast } = useToast();
  const bootstrapRecoveryError = nativeProfileBootstrapRecoveryError();
  const [showModal, setShowModal] = useState(false);
  const [focusedPairing, setFocusedPairing] = useState<{
    requestId: string;
    apiBase: string;
  }>();
  const focusedPairingChangedStation =
    focusedPairing !== undefined && focusedPairing.apiBase !== apiBase;
  useEffect(() => {
    if (!focusedPairingChangedStation) return;
    setFocusedPairing(undefined);
    setShowModal(false);
  }, [focusedPairingChangedStation]);
  const [stationSetup, setStationSetup] =
    useState<OpenConnectionsModalDetail | null>(null);
  const [stationSetupOpen, setStationSetupOpen] = useState(false);
  const [stationSetupSession, setStationSetupSession] = useState(0);
  const showModalRef = useRef(false);
  useEffect(() => {
    showModalRef.current = showModal;
  }, [showModal]);
  // The request the open manager is showing a waiting view for. The shell's
  // reconciler owns its completion; the manager closes once it settles.
  const modalAwaitingRequestIdRef = useRef<string | null>(null);
  const [mismatchedRequestId, setMismatchedRequestId] = useState<string>();
  const closeConnectionModal = () => {
    modalAwaitingRequestIdRef.current = null;
    setMismatchedRequestId(undefined);
    setFocusedPairing(undefined);
    showModalRef.current = false;
    setShowModal(false);
    pairingPayloadRef.current = undefined;
    setPairingPayload(undefined);
    setPairingLinkError(undefined);
  };
  const closeModalAwaiting = (requestId: string) => {
    if (modalAwaitingRequestIdRef.current === requestId) closeConnectionModal();
  };
  // #4519: the connected Station's policy allows no remote clients, so its
  // pairing panel explains that instead of offering a code.
  const remoteClientsLimit = useManagedRemoteClientsLimit();
  const connectionLabel = useConnectionLabel();
  const [connectionModalMode, setConnectionModalMode] =
    useState<ConnectionModalMode>('list');
  const [pairingPayload, setPairingPayload] = useState<string | undefined>();
  const [pairingLinkError, setPairingLinkError] = useState<
    string | undefined
  >();
  const pairingPayloadRef = useRef<string | undefined>(undefined);
  const [pendingExchange, setPendingExchange] =
    useState<PendingPairingExchange | null>(null);
  const [deviceRequestOutcome, setDeviceRequestOutcome] =
    useState<DeviceRequestOutcome>();
  const [waitingForTransport, setWaitingForTransport] = useState(false);
  useEffect(() => {
    let disposed = false;
    void restoreHeldPairingExchanges().then(({ status, held }) => {
      if (!disposed && status !== 'available')
        setPairingLinkError(
          'Previous pairing attempts could not be fully recovered. Check Devices with access on the computer before creating another invitation.',
        );
      if (!disposed && held[0])
        setPendingExchange((current) => current ?? held[0]);
    });
    return () => {
      disposed = true;
    };
  }, []);

  const [ignoredPendingRequestId, setIgnoredPendingRequestId] = useState<
    string | null
  >(null);
  // archive#3387: the terminal outcome of a pairing attempt, held as state so
  // exactly one thing decides both whether its banner is presented and whether
  // the two banners it supersedes stay suppressed.
  //
  // It carries the Station the REQUEST was for, taken from the exchange's own
  // `targetConnectionId` — not whichever Station happened to be active when the
  // answer arrived. Requesting access never activates its target: the list row's
  // handler stops propagation precisely so the row is not selected
  // (`ConnectionListPanel`), and the deep-link path find-or-ADDS a connection
  // without activating it (`resolvePendingTarget`). So "the active one" is
  // routinely the wrong subject, and a decline attributed to the wrong Station
  // is the defect archive#3387 exists to close, one route over.
  const [pairingFailure, setPairingFailure] = useState<{
    connectionId: string;
    connectionLabel: string;
    title: string;
    message: string;
    reason?: 'match_mismatch';
  } | null>(null);
  const credentialRequired = activeConnection?.credentialState === 'required';
  const connectionEvidence = `${activeConnection?.id ?? ''}:${activeConnection?.lastSuccessAt ?? ''}:${activeConnection?.credentialState ?? ''}`;
  const previousConnectionEvidence = useRef(connectionEvidence);
  // DISCLOSED TRADEOFF: while a decline stands for ANY Station, the active
  // Station's own "request access to reconnect" reminder is suppressed even
  // when they are different Stations. The reminder is a standing prompt; the
  // decline is a terminal answer to something the user just did, and its
  // "Request access again" action opens the connection list, from which the
  // active Station is one tap away. It clears as soon as the declined Station
  // is re-paired or forgotten.
  //
  // What this flag decides is only whether the copy has to say WHOSE answer it
  // is: an unattributed decline reads as being about the Station in front of
  // the reader, which is a lie whenever that is a different one. The shared
  // map's `declined-device` entry names it (archive#3849) — this flag decides
  // whether the banner ALSO carries the subject prefix.
  const pairingFailureIsForActiveConnection =
    pairingFailure != null &&
    pairingFailure.connectionId === activeConnection?.id;

  // Retire it from its SUBJECT's state, not from whatever is active. A decline
  // stops describing anything once that Station no longer needs access — it
  // was re-paired, or it was forgotten. Reading the active connection instead
  // would both miss that (when the subject is not active) and wrongly discard
  // a decline the moment the user selects the Station it is about.
  const pairingFailureSubjectResolved = pairingFailure
    ? (connections ?? []).find(
        (connection) => connection.id === pairingFailure.connectionId,
      )
    : undefined;
  // Prefer what the Station is called NOW. The recorded label is what it was
  // called when the request was made, which a rename since would make stale.
  const pairingFailureSubjectName =
    pairingFailureSubjectResolved?.name ||
    pairingFailure?.connectionLabel ||
    '';
  const pairingFailureIsStale =
    pairingFailure != null &&
    pairingFailureSubjectResolved?.credentialState !== 'required';
  useEffect(() => {
    if (pairingFailureIsStale) setPairingFailure(null);
  }, [pairingFailureIsStale]);

  // The native bootstrap has completed its one credential recovery attempt
  // (a window already shown to the user releases it early when the owned
  // sidecar has stopped or failed). If its replacement credential could not
  // be written, this is not a network failure and retrying the generic
  // connection UI cannot repair it; surface the keychain action exactly once
  // when the shell becomes available.
  const reportedBootstrapRecoveryError = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A mobile launch records one too, when the host would not authorize its
    // saved Station; the shell mounts without it and this is the only notice.
    if (
      !(profile.isDesktop || profile.isMobile) ||
      !bootstrapRecoveryError ||
      reportedBootstrapRecoveryError.current === bootstrapRecoveryError
    ) {
      return;
    }
    reportedBootstrapRecoveryError.current = bootstrapRecoveryError;
    showToast(bootstrapRecoveryError);
  }, [bootstrapRecoveryError, profile.isDesktop, profile.isMobile, showToast]);

  const restartNoticeId = useRef<string | null>(null);
  const restartRequestSequence = useRef(0);
  const handleRestartBundledServer = useCallback((): Promise<void> => {
    const requestSequence = ++restartRequestSequence.current;
    const priorNoticeId = restartNoticeId.current;
    return restartBundledServer().then((ok) => {
      if (requestSequence !== restartRequestSequence.current) return;
      if (ok) {
        if (priorNoticeId) dismissToast(priorNoticeId);
        if (restartNoticeId.current === priorNoticeId)
          restartNoticeId.current = null;
        return;
      }
      const noticeId = upsertToast({
        dedupeKey: 'local-station-restart',
        message:
          "Couldn't restart the local Station. Check the connection, then try again.",
        tone: 'error',
        duration: 0,
        recallText: 'The local Station could not restart.',
        actions: [
          {
            label: 'Retry',
            touchTarget: true,
            onClick: () => handleRestartBundledServer(),
          },
        ],
      });
      if (noticeId) restartNoticeId.current = noticeId;
    });
  }, [upsertToast, dismissToast]);

  // Service probes must not replace an actionable connection-management callback
  // while a tap is in flight.
  const openConnectionList = useCallback(() => {
    setConnectionModalMode('list');
    setShowModal(true);
  }, []);

  const openPairingPayload = useCallback((payload: string) => {
    showModalRef.current = true;
    pairingPayloadRef.current = payload;
    setPairingLinkError(undefined);
    setPairingPayload(payload);
    setConnectionModalMode('pair-device');
    setShowModal(true);
  }, []);
  const reportPairingLinkError = useCallback(
    (message: string) => {
      // A linked review owns its rejection where it stays above the dialog;
      // without one, retain the normal visible toast for malformed launch,
      // listener, and initialization failures.
      if (showModalRef.current) setPairingLinkError(message);
      else showToast(message);
    },
    [showToast],
  );
  usePairingDeepLink({
    enabled: profile.isTauri,
    clientChannel: profile.channel,
    devScheme: profile.pairingDeepLinkScheme,
    onPairingPayload: openPairingPayload,
    onError: reportPairingLinkError,
  });

  useEffect(() => {
    const showConnections = (detail?: OpenConnectionsModalDetail) => {
      if (detail?.mode === 'connect-station') {
        setShowModal(false);
        setStationSetup(detail);
        setStationSetupSession((session) => session + 1);
        setStationSetupOpen(true);
        return;
      }
      setStationSetupOpen(false);
      setFocusedPairing(
        detail?.mode === 'pair-host' && detail.focusRequestId
          ? { requestId: detail.focusRequestId, apiBase }
          : undefined,
      );
      // Anything unrecognized falls back to the list, which is the only
      // panel that is correct for every connection state.
      setConnectionModalMode(
        detail?.mode === 'pair-device' ||
          detail?.mode === 'pair-code' ||
          detail?.mode === 'discover' ||
          detail?.mode === 'request-access' ||
          detail?.mode === 'devices' ||
          detail?.mode === 'pair-host'
          ? detail.mode
          : 'list',
      );
      setShowModal(true);
    };
    const openConnections = (event: Event) => {
      consumePendingConnectionsModal();
      showConnections(
        event instanceof CustomEvent
          ? (event.detail as OpenConnectionsModalDetail | undefined)
          : undefined,
      );
    };
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, openConnections);
    const pending = consumePendingConnectionsModal();
    if (pending) showConnections(pending);
    return () =>
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, openConnections);
  }, [apiBase]);

  // The durable service can only request this one reviewed destination. Consume
  // it once and strip it immediately so refreshes do not repeatedly reopen UI.
  useEffect(() => {
    if (
      new URLSearchParams(window.location.search).get('station-connect') !==
      'devices'
    )
      return;
    const url = new URL(window.location.href);
    url.searchParams.delete('station-connect');
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
    setConnectionModalMode('devices');
    setShowModal(true);
  }, []);

  useEffect(() => {
    if (previousConnectionEvidence.current === connectionEvidence) return;
    previousConnectionEvidence.current = connectionEvidence;
    if (activeConnection) {
      void refetch();
    }
  }, [activeConnection, connectionEvidence, refetch]);

  // archive#1876: a browser or Android pairing request has no native
  // transport state, so every health probe looks like a dead host until a
  // human approves it. Read the request persisted by the pairing flow and
  // disclose that real, bounded state above the generic offline strip.
  const [pendingJournalRevision, setPendingJournalRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setPendingJournalRevision((revision) => revision + 1);
    window.addEventListener(PENDING_EXCHANGE_CHANGE_EVENT, refresh);
    return () =>
      window.removeEventListener(PENDING_EXCHANGE_CHANGE_EVENT, refresh);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: journal writes invalidate the restored record.
  const restoredPendingExchange = useMemo(() => {
    const candidates = (connections ?? []).flatMap((connection) =>
      (['direct', 'code'] as const).map((requestKind) =>
        loadPendingExchange(connection.url, requestKind),
      ),
    );
    return (
      candidates.find(
        (candidate): candidate is PendingPairingExchange =>
          candidate !== null &&
          typeof candidate.targetConnectionId === 'string' &&
          typeof candidate.targetConnectionLabel === 'string' &&
          (connections ?? []).some(
            (connection) => connection.id === candidate.targetConnectionId,
          ),
      ) ?? null
    );
  }, [connections, pendingJournalRevision]);
  const effectivePendingExchange =
    pendingExchange ??
    (restoredPendingExchange?.requestId === ignoredPendingRequestId
      ? null
      : restoredPendingExchange);
  useEffect(() => {
    if (
      !pendingExchange &&
      restoredPendingExchange &&
      restoredPendingExchange.requestId !== ignoredPendingRequestId
    ) {
      setPendingExchange(restoredPendingExchange);
    }
  }, [ignoredPendingRequestId, pendingExchange, restoredPendingExchange]);
  const pendingApproval = useMemo(
    () =>
      effectivePendingExchange &&
      (effectivePendingExchange.exchangeAttempt ||
        effectivePendingExchange.expiresAt > Date.now())
        ? {
            requestKind: effectivePendingExchange.requestKind,
            matchNumber: effectivePendingExchange.matchNumber,
            expiresAt: effectivePendingExchange.expiresAt,
            remainingMs: effectivePendingExchange.expiresAt - Date.now(),
          }
        : null,
    [effectivePendingExchange],
  );
  const serverLabel =
    effectivePendingExchange?.targetConnectionLabel ||
    activeConnection?.name ||
    apiBase;
  const pendingApprovalMessage = useMemo(() => {
    if (!pendingApproval) return null;
    // The shared pairing-state map (archive#3849). The waiting sentences said
    // "the host" — a noun docs/glossary.md forbids introducing, and the wrong
    // one twice over here, since the sentence before it had just named the
    // Station. Naming it again is what the map does.
    if (effectivePendingExchange?.exchangeAttempt)
      return `Access to ${serverLabel} wasn’t saved here. Connect again to replace it.`;
    const waitMessage = waitingForTransport
      ? `Waiting to reach ${serverLabel} again. The request stays open.`
      : pairingStateCopy(
          pendingApproval.requestKind === 'code'
            ? 'waiting-for-code-approval'
            : 'waiting-for-approval',
          serverLabel,
          { matchNumber: pendingApproval.matchNumber },
        ).message;
    return waitMessage;
  }, [
    pendingApproval,
    serverLabel,
    waitingForTransport,
    effectivePendingExchange?.exchangeAttempt,
  ]);

  useEffect(() => {
    if (!pendingApprovalMessage) {
      bannerStore.dismiss(PAIRING_APPROVAL_BANNER_ID);
      return;
    }
    bannerStore.present({
      id: PAIRING_APPROVAL_BANNER_ID,
      priority: BANNER_PRIORITY.connectionBlocking,
      tone: 'info',
      ariaLive: 'polite',
      message: pendingApprovalMessage,
      actions: [
        {
          label: effectivePendingExchange?.exchangeAttempt
            ? 'Connect again'
            : 'Cancel request',
          variant: 'secondary',
          onClick: () => {
            if (effectivePendingExchange?.exchangeAttempt) {
              setConnectionModalMode('request-access');
              setShowModal(true);
              return;
            }
            clearPendingExchange(
              effectivePendingExchange?.endpoint ??
                activeConnection?.url ??
                apiBase,
              pendingApproval?.requestKind ??
                effectivePendingExchange?.requestKind ??
                'direct',
            );
            setPendingExchange(null);
            setIgnoredPendingRequestId(
              effectivePendingExchange?.requestId ?? null,
            );
            setWaitingForTransport(false);
          },
        },
      ],
    });
    return () => {
      bannerStore.dismiss(PAIRING_APPROVAL_BANNER_ID);
    };
  }, [
    activeConnection?.url,
    apiBase,
    pendingApproval?.requestKind,
    pendingApprovalMessage,
    effectivePendingExchange?.endpoint,
    effectivePendingExchange?.requestId,
    effectivePendingExchange?.requestKind,
    effectivePendingExchange?.exchangeAttempt,
  ]);

  // Credential repair remains available in Station details.
  // Plain reachability while the shell is up is ConnectionBannerSource
  // (same slot) — do not dual-mount a second reconnect strip.
  const credentialFailure =
    activeConnection?.lastError &&
    activeConnection.lastError.reason !== 'awaiting-approval'
      ? connectionFailureCopy(
          activeConnection.lastError.reason,
          serverLabel,
          activeConnection.url,
        )
      : null;
  // archive#3297: one line, with the remedy behind the banner's disclosure —
  // the same policy ConnectionBannerSource follows. This is the banner a phone
  // actually meets for a stale credential, and it was three lines of prose.
  const credentialMessage = credentialFailure
    ? credentialFailure.summary
    : `Request access to reconnect to ${serverLabel}.`;
  const credentialDetail = credentialFailure?.action;
  // A live approval request is the current credential recovery, so do not
  // stack an instruction to begin pairing again underneath it. A terminal
  // pairing failure is the same thing one step later — it carries its own
  // "Request access again" action — and it is not just redundant underneath:
  const showCredentialChrome =
    credentialRequired && !pendingApproval && !pairingFailure;

  useEffect(() => {
    if (showCredentialChrome) {
      bannerStore.present({
        id: BANNER_IDS.credential,
        priority: BANNER_PRIORITY.connectionBlocking,
        tone: 'blocked',
        occurrence: connectionEvidence,
        message: credentialMessage,
        detail: credentialDetail,
        dismissible: false,
        actions: [
          {
            label: 'Request access',
            closesDetails: true,
            onClick: () => {
              setConnectionModalMode('request-access');
              setShowModal(true);
            },
            variant: 'secondary',
          },
        ],
      });
    } else {
      bannerStore.dismiss(BANNER_IDS.credential);
    }

    return () => {
      bannerStore.dismiss(BANNER_IDS.credential);
    };
  }, [
    showCredentialChrome,
    credentialMessage,
    credentialDetail,
    connectionEvidence,
  ]);

  useEffect(() => {
    if (!pairingFailure) {
      bannerStore.dismiss(BANNER_IDS.pairingFailure);
      return;
    }
    bannerStore.present({
      id: BANNER_IDS.pairingFailure,
      priority: BANNER_PRIORITY.connectionBlocking,
      tone: 'warning',
      badge: pairingFailure.title,
      message:
        pairingFailure.reason === 'match_mismatch'
          ? pairingStateCopy('mismatch-device', pairingFailureSubjectName)
              .message
          : pairingFailureIsForActiveConnection
            ? pairingFailure.message
            : `${pairingFailureSubjectName}: ${pairingFailure.message}`,
      actions: [
        {
          label: 'Request access again',
          closesDetails: true,
          onClick: () => {
            setPairingFailure(null);
            setConnectionModalMode('list');
            setShowModal(true);
          },
        },
      ],
    });
    return () => {
      bannerStore.dismiss(BANNER_IDS.pairingFailure);
    };
  }, [
    pairingFailure,
    pairingFailureIsForActiveConnection,
    pairingFailureSubjectName,
  ]);

  // Native code resolves local ownership and grant eligibility; the renderer
  // cannot infer either from saved credential metadata (archive#1715/#1818).
  // The module latch bounds boot attempts. After native success, refresh the
  // saved profile and status so onboarding observes the new authorization.
  useEffect(() => {
    if (!profile.isDesktop) return;
    let cancelled = false;
    const pendingProfileName =
      nativeProfileRepository().pendingLocalSelfProvisionProfileName();
    if (!pendingProfileName) return;
    void attemptLocalSelfProvisionOnce({
      invoke: invokeTauri,
      profileName: pendingProfileName,
    }).then(async (provisioned) => {
      if (!provisioned || cancelled) return;
      await nativeProfileRepository().refresh();
      if (!cancelled) void forceRefetch();
    });
    return () => {
      cancelled = true;
    };
  }, [profile.isDesktop, forceRefetch]);

  // A readable credential may be rejected after a server restart. Auth
  // failure gets one additional native check, independent of the boot latch
  // (archive#1866). Native eligibility still decides whether to replace it;
  // the transport failure alone is not mint authority.
  const observedAuthFailure =
    activeConnection?.lastError?.reason === 'authentication-failed';
  useEffect(() => {
    if (!profile.isDesktop || !observedAuthFailure) return;
    let cancelled = false;
    const pendingProfileName =
      nativeProfileRepository().pendingLocalSelfProvisionProfileName();
    if (!pendingProfileName) return;
    void retryLocalSelfProvisionAfterRejection({
      invoke: invokeTauri,
      profileName: pendingProfileName,
    }).then(async (reprovisioned) => {
      if (!reprovisioned || cancelled) return;
      await nativeProfileRepository().refresh();
      if (!cancelled) void forceRefetch();
    });
    return () => {
      cancelled = true;
    };
  }, [profile.isDesktop, observedAuthFailure, forceRefetch]);

  // The shell is invariant across ready, loading, and local-service repair
  // states. Service lifecycle is disclosed in chrome, never by withholding
  // local, cached, settings, or connection-management affordances.
  return (
    <>
      {profile.supervisesBundledServer && (
        <LazyBoundary
          load={loadBundledServiceBanner}
          pending={null}
          componentProps={{
            status: bundledStatus,
            onRestart: handleRestartBundledServer,
            onOpenConnections: openConnectionList,
          }}
        />
      )}
      {effectivePendingExchange && (
        <LazyBoundary
          load={loadPendingPairingReconciler}
          pending={null}
          componentProps={{
            pending: effectivePendingExchange,
            onCompleted: () => {
              const { endpoint, requestId } = effectivePendingExchange;
              setDeviceRequestOutcome({ endpoint, requestId, status: 'saved' });
              closeModalAwaiting(effectivePendingExchange.requestId);
              setPairingFailure(null);
              setPendingExchange(null);
              setIgnoredPendingRequestId(effectivePendingExchange.requestId);
              setWaitingForTransport(false);
              void refetch();
              triggerHaptic('success');
              // First usable connection in this session: the moment the
              // boot-time prime skips on a fresh device. Idempotent
              // (`ready ??=`), so a boot prime on a non-fresh device makes
              // this a no-op.
              void primeNativeNotifications();
            },
            // archive#3387: the request is over, so retire the
            // waiting-for-approval claim as well as reporting the outcome.
            // Leaving the pending record live kept that banner presented, and
            // it wins the connectionBlocking band's id tie-break — a declined
            // phone went on reading that it was still waiting, with the
            // decline and its only remedy collapsed behind the stack cap.
            onTerminalFailure: (
              title: string,
              message: string,
              reason?: 'match_mismatch',
            ) => {
              const { endpoint, requestId } = effectivePendingExchange;
              setDeviceRequestOutcome({
                endpoint,
                requestId,
                status: 'failed',
                message,
              });
              if (
                reason === 'match_mismatch' &&
                modalAwaitingRequestIdRef.current === requestId
              ) {
                setMismatchedRequestId(requestId);
                setPendingExchange(null);
                setIgnoredPendingRequestId(requestId);
                setWaitingForTransport(false);
                return;
              }
              closeModalAwaiting(requestId);
              // The target is optional on the record's type. Every producer
              // sets it (`resolvePendingTarget`), and `restoredPendingExchange`
              // will not surface a record missing it — so the fallback is for a
              // shape neither path can currently produce, and it degrades to
              // the pre-review behaviour rather than dropping the decline.
              setPairingFailure({
                connectionId:
                  effectivePendingExchange.targetConnectionId ??
                  activeConnection?.id ??
                  '',
                connectionLabel:
                  effectivePendingExchange.targetConnectionLabel ||
                  activeConnection?.name ||
                  'That Station',
                title,
                message,
                reason,
              });
              setPendingExchange(null);
              setIgnoredPendingRequestId(effectivePendingExchange.requestId);
              setWaitingForTransport(false);
            },
            onConnectionWaiting: () => setWaitingForTransport(true),
            onApprovalWaiting: () => setWaitingForTransport(false),
            onIndeterminate: (held: PendingPairingExchange) => {
              closeModalAwaiting(held.requestId);
              setWaitingForTransport(false);
              setPendingExchange((current) =>
                current?.exchangeAttempt ? current : held,
              );
            },
          }}
        />
      )}
      {children}
      {stationSetup ? (
        <LazyBoundary
          key={stationSetupSession}
          load={loadConnectStationDialog}
          componentProps={{
            isOpen: stationSetupOpen,
            intent: stationSetup,
            deviceRequestOutcome,
            onClose: () => {
              setStationSetupOpen(false);
              if (stationSetup.setupRequestId) {
                window.dispatchEvent(
                  new CustomEvent(CONNECTION_SETUP_RETURN_EVENT, {
                    detail: { setupRequestId: stationSetup.setupRequestId },
                  }),
                );
              }
            },
            onReopen: () => setStationSetupOpen(true),
            onApprovalPending: (pending: PendingPairingExchange) => {
              setDeviceRequestOutcome(undefined);
              setPairingFailure(null);
              setPendingExchange(pending);
              setIgnoredPendingRequestId(null);
              setWaitingForTransport(false);
            },
          }}
          pending={null}
        />
      ) : null}
      <ConnectionManagerModal
        key={
          connectionModalMode === 'pair-host'
            ? focusedPairing?.requestId
            : undefined
        }
        connectionLabel={connectionLabel}
        isOpen={showModal && !focusedPairingChangedStation}
        focusRequestId={
          connectionModalMode === 'pair-host'
            ? focusedPairing?.requestId
            : undefined
        }
        onClose={closeConnectionModal}
        checkHealth={checkServerHealthDetailed}
        activeHealth={
          activeConnection
            ? {
                connectionId: activeConnection.id,
                status: activeHealth.status,
                reason: activeHealth.reason,
              }
            : undefined
        }
        guardConnectionChange={(proceed) =>
          navigationStore.runNavigationGuards(proceed)
        }
        checkCompatibility={checkHostCompatibility}
        pairingClientChannel={pairingAppChannel(
          profile,
          systemStatus?.build?.channel,
        )}
        onConnectStation={() => {
          setShowModal(false);
          setStationSetup({ mode: 'connect-station' });
          setStationSetupSession((session) => session + 1);
          setStationSetupOpen(true);
        }}
        initialPanel={connectionModalMode}
        pairingRefusal={
          remoteClientsLimit ? (
            <ManagedRemoteClientsNote summary={remoteClientsLimit} />
          ) : undefined
        }
        renderConnectionDetails={(connection) =>
          connection.id === activeConnection?.id ? (
            <StationExtensionsAccess />
          ) : null
        }
        listFooterContent={
          profile.isTauri ? <NativeRelayRouteSetupFooter /> : undefined
        }
        initialPairingPayload={pairingPayload}
        pairingLinkError={pairingLinkError}
        onPairingReviewDismissed={() => {
          pairingPayloadRef.current = undefined;
          setPairingPayload(undefined);
          setPairingLinkError(undefined);
        }}
        originIsStation={!profile.isTauri}
        hasLocalStation={hasLocalStationForProfile(profile)}
        hostAppName={
          profile.isTauri ? profile.productName || 'Station' : undefined
        }
        allowManualCredentials={!profile.isDesktop}
        authenticatedRequest={
          profile.isDesktop ? authenticatedFetch : undefined
        }
        onReconnectLocalService={
          profile.isDesktop ? reconnectLocalService : undefined
        }
        onRestartInjectedConnection={
          // Ownership, not just "this build supervises a bundled server".
          // The banner stopped offering a Restart it cannot honour; without
          // this the banner's ONLY remaining action routes the user to the
          // connection list, which renders the same dead Restart on a row
          // labelled "Not running" — the exact framing archive#3079 objected to.
          // Same predicate HeaderActions already uses.
          profile.supervisesBundledServer &&
          bundledStatus?.ownership === 'sidecar'
            ? handleRestartBundledServer
            : undefined
        }
        localStationOwnerId={
          bundledStatus?.ownership === 'sidecar'
            ? (bundledStatus.instanceId ?? undefined)
            : undefined
        }
        onPairingSucceeded={() => {
          triggerHaptic('success');
          // Same first-connection prime as the reconciler path above: the
          // modal's own success never passes through it.
          void primeNativeNotifications();
        }}
        mismatchedRequestId={mismatchedRequestId}
        onApprovalPending={(pending) => {
          setMismatchedRequestId(undefined);
          setPairingFailure(null);
          setPendingExchange(pending);
          setIgnoredPendingRequestId(null);
          setWaitingForTransport(false);
          setPairingPayload(undefined);
          // The manager stays open on its waiting view as the reconciler polls.
          modalAwaitingRequestIdRef.current = pending.requestId;
        }}
        onApprovalCancelled={(pending) => {
          if (modalAwaitingRequestIdRef.current === pending.requestId)
            modalAwaitingRequestIdRef.current = null;
          // Retiring the shell's copy unmounts the reconciler, aborting its
          // flight; without this it would keep claiming a request the person
          // abandoned. An exchange already in flight stays held, as on any abort.
          setPendingExchange(null);
          setIgnoredPendingRequestId(pending.requestId);
          setWaitingForTransport(false);
        }}
      />
    </>
  );
}
