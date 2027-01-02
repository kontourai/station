import {
  PUBLIC_STATION_HANDSHAKE_PATH,
  PUBLIC_STATION_PROOF_PATH,
  STATION_PROOF_PROTOCOL_VERSION,
  type StationCompatibilityResult,
} from '@kontourai/station-contracts';
import {
  createDialogSurface,
  dialogBackdropClass,
  dialogPanelClass,
} from '@kontourai/station-shared/dialog-surface';
import '@kontourai/station-shared/dialog-surface.css';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { ConnectionHealthCheckResult } from '../core/ConnectionHealthCoordinator';
import { hasCameraApi } from '../core/cameraSupport';
import { connectionProbeFailureReason } from '../core/connectionFailureClassification';
import {
  loadPendingExchange,
  type PendingPairingExchange,
  savePendingExchange,
  stopWaitingForPendingExchange,
} from '../core/devicePairing';
import {
  createStationProofNonce,
  verifyStationEnvironmentProof,
} from '../core/environmentProof';
import { normalizeHostInput } from '../core/hostInput';
import type { SavedConnection } from '../core/types';
import { ConnectionManagerDiscoverPanel } from './ConnectionManagerDiscoverPanel';
import type { ConnectionManagerModalProps } from './ConnectionManagerModal';
import { useConnections } from './ConnectionsContext';
import { ConnectionListPanel } from './connection-manager-modal/ConnectionListPanel';
import { ManualAddPanel } from './connection-manager-modal/ManualAddPanel';
import {
  type OpenStationChoices,
  OpenStationForm,
} from './connection-manager-modal/OpenStationForm';
import { PairedDevicesPanel } from './connection-manager-modal/PairedDevicesPanel';
import {
  type ConnectionManagerPanel,
  getConnectionManagerTitle,
  getConnectionStatus,
} from './connection-manager-modal-utils';
import {
  HostDevicePairingPanel,
  JoinDevicePairingPanel,
  type PairingResult,
} from './DevicePairingPanel';
import { completeVerifiedPairing } from './pairingCompletion';
import { useConnectionCandidates } from './useConnectionCandidates';
import { usePairedDeviceCompletion } from './usePairedDeviceCompletion';
import './ConnectionManagerModal.css';

// Version drift is rare and this notice carries its own copy; it is split out
// so the first-paint bundle does not carry a screen most users never see.
const CompatibilityNotice = lazy(() =>
  import('./connection-manager-modal/CompatibilityNotice').then((m) => ({
    default: m.CompatibilityNotice,
  })),
);

type ConnectionManagerModalContentProps = Omit<
  ConnectionManagerModalProps,
  'isOpen'
> & {
  /**
   * `dialog` (the default) is the overlay first run and the unpaired screen
   * use. `page` renders the same panels in the page's own container: no
   * overlay, no focus trap, no Escape handler and no title bar (the page owns
   * its heading), and the list is followed by the inline add form.
   */
  presentation?: 'dialog' | 'page';
  /**
   * On a page, the focused steps that need the dialog's approval hand-off
   * (a scanned or typed code, an access request, nearby discovery, pairing a
   * device) open there instead of replacing the page.
   */
  onOpenStep?: (panel: ConnectionManagerPanel) => void;
  /**
   * On a page, the second consent the inline form offers (let the Station this
   * page belongs to send work to the new one) is the host's to set up: it is
   * handed the address and both choices, and owns the approval steps. Absent,
   * the form offers only "use it from this device".
   */
  peerSetup?: {
    controllerName: string;
    onSetUp: (choices: OpenStationChoices) => void;
  };
  /** See `ConnectionListPanel`'s `connectionLabel`. */
  connectionLabel?: (connection: SavedConnection) => string | undefined;
};

export function ConnectionManagerModalContent({
  onClose,
  checkHealth,
  activeHealth,
  guardConnectionChange,
  checkCompatibility,
  initialPanel = 'list',
  focusRequestId,
  listFooterContent,
  renderConnectionDetails,
  onConnectStation,
  initialPairingPayload,
  pairingLinkError,
  onPairingReviewDismissed,
  originIsStation = true,
  hasLocalStation = true,
  hostAppName,
  pairingClientChannel,
  allowManualCredentials = true,
  authenticatedRequest,
  onRestartInjectedConnection,
  localStationOwnerId,
  onReconnectLocalService,
  developerTools = false,
  returnFocusTarget,
  onPairingSucceeded,
  onApprovalPending,
  onApprovalCancelled,
  mismatchedRequestId,
  pairingRefusal,
  presentation = 'dialog',
  onOpenStep,
  peerSetup,
  connectionLabel,
}: ConnectionManagerModalContentProps) {
  const isPage = presentation === 'page';
  // Keep the title and available methods in sync when capture finds no camera.
  const [noCameraFound, setNoCameraFound] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [{ mount, isolateBackground }] = useState(createDialogSurface);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const {
    connections,
    activeConnection,
    addConnection,
    updateConnection,
    setActiveConnection,
    setCredential,
    markDeviceSession,
    removeCredential,
    reconcileHandshake,
    commitVerifiedPairing,
    makeDefaultProfile,
    updateSharedProfile,
    removeSharedProfile,
    forgetConnection,
    sharedProfilesVisibleToCli,
    getConnectionCredential,
    credentialAuthorityGeneration,
    commitEndpointCandidate,
    failEndpointCandidate,
    recordEndpointSuccess,
    recordEndpointFailure,
  } = useConnections();

  /**
   * station#3297 — the target for a caller that opened straight onto
   * `request-access` (the connection indicator's one-tap re-pair).
   *
   * Host-injected connections are excluded for the reason
   * `connectionNeedsAccessRequest` already gives: they sit outside the
   * persisted list, so the store's pairing mutations no-op on them and the
   * exchange would false-succeed.
   */
  const seededRequestAccessTarget =
    initialPanel === 'request-access' &&
    activeConnection &&
    !activeConnection.injected
      ? {
          id: activeConnection.id,
          url: activeConnection.url,
          name: activeConnection.name,
        }
      : null;
  const [hostPairingReturnPanel, setHostPairingReturnPanel] = useState<
    'list' | 'devices' | null
  >(null);
  const [panel, setPanel] = useState<ConnectionManagerPanel>(
    // An untargeted request-access panel is the FIRST-RUN shape: it asks for a
    // host address. Showing that to someone re-pairing a saved connection
    // would be worse than the list they were trying to skip, so fall back
    // rather than open a screen that cannot do the job asked of it.
    // station#2205: the same applies to `pair-host` on a client-only device —
    // its device credential cannot mint offers on the remote host, so the
    // list is the honest landing instead of a pairing screen that can only
    // report failure.
    initialPanel === 'request-access' && !seededRequestAccessTarget
      ? 'list'
      : initialPanel === 'pair-host' && !hasLocalStation && !focusRequestId
        ? 'list'
        : initialPanel,
  );
  const titleRef = useRef<HTMLHeadingElement>(null);
  const discoveryBackRef = useRef<HTMLButtonElement>(null);
  const discoverTriggerRef = useRef<HTMLButtonElement>(null);
  const restoreDiscoveryFocusRef = useRef(false);
  const pairingCodeTriggerRef = useRef<HTMLButtonElement>(null);
  const restorePairingCodeFocusRef = useRef(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [openDeviceSelected, setOpenDeviceSelected] = useState(true);
  const [openPeerSelected, setOpenPeerSelected] = useState(false);
  const [editOriginal, setEditOriginal] = useState<SavedConnection | null>(
    null,
  );
  const [editError, setEditError] = useState<string>();
  const [editPending, setEditPending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [credentialEntry, setCredentialEntry] = useState('');
  const [healthMap, setHealthMap] = useState<Record<string, boolean | null>>(
    {},
  );
  const [compatBlock, setCompatBlock] =
    useState<StationCompatibilityResult | null>(null);
  const [compatChecking, setCompatChecking] = useState(false);
  const [defaultMutationError, setDefaultMutationError] = useState<
    string | null
  >(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // The saved Station the shared request-access flow targets. First-run and
  // saved-but-unpaired rows use the same exchange and differ only in whether
  // a profile already exists.
  // Seeded at mount only (the initializer, not an effect): once the panel is
  // open, a connection switching underneath a live pairing exchange must not
  // retarget it.
  const [candidateTarget, setCandidateTarget] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [requestAccessTarget, setRequestAccessTarget] = useState<{
    id: string;
    url: string;
    name: string;
  } | null>(seededRequestAccessTarget);

  useEffect(() => {
    if (!initialPairingPayload) return;
    // `initialPanel` seeds local state only at mount. A native deep link can
    // arrive while this modal is already open on another panel, so the payload
    // itself is the event that moves the existing instance into Join.
    setRequestAccessTarget(null);
    setPanel('pair-device');
  }, [initialPairingPayload]);
  useEffect(() => {
    if (panel !== 'list' || !restorePairingCodeFocusRef.current) return;
    restorePairingCodeFocusRef.current = false;
    pairingCodeTriggerRef.current?.focus();
  }, [panel]);
  // The dialog mounts its content only while open, so each open asks again.
  // The Stations page stays mounted, so it also asks again whenever the
  // window regains focus or becomes visible (a preview turned on or off
  // elsewhere). Both ask again when the selected Station changes.
  const [pageVisibilityEpoch, setPageVisibilityEpoch] = useState(0);
  useEffect(() => {
    if (!isPage) return;
    const reask = () => {
      if (document.visibilityState !== 'hidden')
        setPageVisibilityEpoch((epoch) => epoch + 1);
    };
    window.addEventListener('focus', reask);
    document.addEventListener('visibilitychange', reask);
    return () => {
      window.removeEventListener('focus', reask);
      document.removeEventListener('visibilitychange', reask);
    };
  }, [isPage]);
  const {
    discovering,
    candidates,
    providers: candidateProviders,
    providerCount,
    refresh: refreshCandidates,
    cancel: cancelCandidates,
  } = useConnectionCandidates({
    availabilityKey: `${activeConnection?.id ?? ''}${isPage ? `#${pageVisibilityEpoch}` : ''}`,
  });
  useEffect(() => {
    if (panel !== 'discover') return;
    refreshCandidates();
    return cancelCandidates;
  }, [panel, refreshCandidates, cancelCandidates]);

  useLayoutEffect(() => {
    if (isPage || !overlayRef.current || !dialogRef.current) return;
    return mount({
      backdrop: overlayRef.current,
      panel: dialogRef.current,
      onClose: () => onCloseRef.current(),
      returnFocusTarget,
    });
  }, [isPage, mount, returnFocusTarget]);
  useEffect(() => {
    if (!isPage) isolateBackground();
  });

  // Move panel focus after the dialog captures its opener.
  useLayoutEffect(() => {
    if (panel === 'discover') {
      discoveryBackRef.current?.focus();
    } else if (panel === 'list' && restoreDiscoveryFocusRef.current) {
      restoreDiscoveryFocusRef.current = false;
      (discoverTriggerRef.current ?? dialogRef.current)?.focus();
    } else if (panel === 'request-access' && candidateTarget) {
      titleRef.current?.focus();
    }
  }, [candidateTarget, panel]);

  // `checkOne` outlives this component by design: the pairing paths close the
  // manager (`onCloseRef.current()`) and only then start the health check, so
  // its store writes (handshake reconciliation, success/failure evidence) must
  // still land after unmount — do not turn this into an abort of the whole
  // flow. Only the local state updates below are unmount-sensitive. React
  // drops an update on an unmounted fiber, but resolving its lane first reads
  // `window.event`, and once a jsdom test environment has been torn down that
  // is a ReferenceError inside a promise nothing awaits: the Nightly shard
  // failed on exactly that with every test green.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const checkOne = useCallback(
    async (conn: SavedConnection, options?: { quiet?: boolean }) => {
      const setHealthIfMounted = (
        update: (
          m: Record<string, boolean | null>,
        ) => Record<string, boolean | null>,
      ) => {
        if (mountedRef.current) setHealthMap(update);
      };
      setHealthIfMounted((m) => ({ ...m, [conn.id]: null }));
      let publicHandshakeVerified = false;
      try {
        const targetUrl = conn.endpointCandidate?.url ?? conn.url;
        const handshakeUrl = new URL(PUBLIC_STATION_HANDSHAKE_PATH, targetUrl);
        const response = await fetch(handshakeUrl, {
          headers: { Accept: 'application/json' },
          redirect: 'error',
          credentials: 'omit',
        });
        if (response.ok) {
          const handshake = (await response.json()) as {
            schemaVersion?: unknown;
            environmentId?: unknown;
            authentication?: {
              scheme?: unknown;
              protocolVersion?: unknown;
            };
            transports?: {
              http?: unknown;
              sse?: unknown;
              websocket?: unknown;
            };
          };
          if (
            typeof handshake.environmentId === 'string' &&
            handshake.authentication?.scheme === 'bearer' &&
            typeof handshake.authentication.protocolVersion === 'number'
          ) {
            const reconciled = reconcileHandshake(conn.id, {
              ...(typeof handshake.schemaVersion === 'number'
                ? { schemaVersion: handshake.schemaVersion }
                : {}),
              environmentId: handshake.environmentId,
              authentication: {
                scheme: 'bearer',
                protocolVersion: handshake.authentication.protocolVersion,
              },
              ...(typeof handshake.transports?.http === 'number' &&
              typeof handshake.transports.sse === 'number' &&
              typeof handshake.transports.websocket === 'number'
                ? {
                    transports: {
                      http: handshake.transports.http,
                      sse: handshake.transports.sse,
                      websocket: handshake.transports.websocket,
                    },
                  }
                : {}),
            });
            if (reconciled) {
              // Reconciliation is the successful identity proof. Health must
              // use the resulting endpoint/credential shape below.
              conn = reconciled;
            }
            publicHandshakeVerified = true;
          } else {
            throw new Error('invalid_public_handshake');
          }
        } else {
          throw new Error('public_handshake_rejected');
        }
      } catch {
        // An automatic check of every saved Station does not raise an alert
        // for each one that is down: its row says so.
        if (mountedRef.current && !options?.quiet) {
          setSelectionError(
            `Could not verify ${conn.name || conn.url} as a Station. Check its address and Station version, then try again.`,
          );
        }
      }
      if (conn.endpointCandidate) {
        setHealthIfMounted((m) => ({ ...m, [conn.id]: false }));
        return;
      }
      const result = await checkHealth(
        conn.url,
        getConnectionCredential(conn.id),
      ).catch((): ConnectionHealthCheckResult => false);
      // A failure result is an object, and every object is truthy — so `ok`
      // has to be derived explicitly rather than by testing `result`.
      const ok = result === true || (typeof result === 'object' && result.ok);
      if (!publicHandshakeVerified) {
        // The health probe is classification-only after a public handshake
        // failure. It can name a real credential or identity problem, but a
        // green probe cannot make an unverified host compatible or healthy.
        recordEndpointFailure(
          conn.id,
          typeof result === 'object' && !result.ok
            ? connectionProbeFailureReason(result)
            : 'unreachable',
        );
        setHealthIfMounted((m) => ({ ...m, [conn.id]: false }));
        return;
      }
      if (ok) {
        recordEndpointSuccess(conn.id, conn.url);
      } else {
        // Reporting every failure as 'unreachable' told users to check the
        // host when the host was fine and had simply rejected the credential,
        // which sent them round the re-pair loop instead of re-authenticating.
        recordEndpointFailure(
          conn.id,
          typeof result === 'object' && !result.ok
            ? connectionProbeFailureReason(result)
            : 'unreachable',
        );
      }
      setHealthIfMounted((m) => ({ ...m, [conn.id]: ok }));
    },
    [
      checkHealth,
      getConnectionCredential,
      reconcileHandshake,
      recordEndpointFailure,
      recordEndpointSuccess,
    ],
  );

  // The page answers "can I use it?" for every saved Station the moment it
  // opens, with the same check the Station menu runs, so a row never says
  // "Not checked" for a Station the menu already knows is unreachable. The
  // current Station is then kept current by the host's own poll.
  const checkedOnOpen = useRef(false);
  useEffect(() => {
    if (!isPage || checkedOnOpen.current || connections.length === 0) return;
    checkedOnOpen.current = true;
    for (const connection of connections) {
      if (!connection.injected) void checkOne(connection, { quiet: true });
    }
  }, [isPage, connections, checkOne]);

  const confirmEndpoint = useCallback(
    async (conn: SavedConnection) => {
      const candidate = conn.endpointCandidate;
      if (candidate?.state !== 'confirmation-required') return;
      const credential = getConnectionCredential(conn.id);
      if (!credential) {
        failEndpointCandidate(conn.id);
        return;
      }
      let endpoint: URL;
      try {
        endpoint = new URL(candidate.url);
      } catch {
        failEndpointCandidate(conn.id);
        return;
      }
      const loopback =
        endpoint.hostname === 'localhost' ||
        endpoint.hostname === '127.0.0.1' ||
        endpoint.hostname === '[::1]';
      if (
        endpoint.protocol !== 'https:' &&
        !(loopback && endpoint.protocol === 'http:')
      ) {
        failEndpointCandidate(conn.id);
        return;
      }
      const nonce = createStationProofNonce();
      const proved = await fetch(new URL(PUBLIC_STATION_PROOF_PATH, endpoint), {
        redirect: 'error',
        credentials: 'omit',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
          nonce,
        }),
      })
        .then(async (response) =>
          response.ok
            ? verifyStationEnvironmentProof({
                credential,
                environmentId: conn.environmentId ?? '',
                nonce,
                response: await response.json(),
              })
            : false,
        )
        .catch(() => false);
      if (proved) commitEndpointCandidate(conn.id);
      else failEndpointCandidate(conn.id);
    },
    [commitEndpointCandidate, failEndpointCandidate, getConnectionCredential],
  );

  /** Resolves to false whenever compatibility cannot be affirmatively proved. */
  const passesCompatibility = useCallback(
    async (url: string, credential?: string): Promise<boolean> => {
      if (!checkCompatibility) {
        setCompatBlock(null);
        setSelectionError(
          'Station compatibility checking is unavailable. This Station cannot be added until the app can verify its compatibility declaration.',
        );
        return false;
      }
      setCompatChecking(true);
      try {
        const result = credential
          ? await checkCompatibility(url, undefined, credential)
          : await checkCompatibility(url);
        if (result.blocking || result.verdict !== 'compatible') {
          if (result.verdict === 'unknown') {
            setCompatBlock(null);
            setSelectionError(result.reason);
          } else {
            setSelectionError(null);
            setCompatBlock(result);
          }
          return false;
        }
        setCompatBlock(null);
        return true;
      } catch {
        setSelectionError(
          'Station compatibility could not be verified. Check reachability to this Station and try again.',
        );
        return false;
      } finally {
        setCompatChecking(false);
      }
    },
    [checkCompatibility],
  );

  const handleAdd = async () => {
    if (!newUrl.trim()) return;
    setSelectionError(null);
    // Default a bare address to HTTPS (the identity-bearing path) before saving;
    // an explicitly typed http:// is kept for raw LAN/direct hosts.
    const url = normalizeHostInput(newUrl);
    // Before the connection exists, not after: a saved-then-broken host is the
    // exact experience this replaces.
    if (!(await passesCompatibility(url))) return;
    const conn = addConnection(newName.trim(), url);
    await setActiveConnection(conn.id);
    setNewName('');
    setNewUrl('');
    void checkOne(conn);
    // Adding a Station should mean getting connected to it: continue straight
    // into the same pairing/access-request exchange as a saved Station that
    // affordance uses, instead of leaving a saved-but-unauthorised connection
    // behind a separate screen the user has to know to find.
    setRequestAccessTarget({ id: conn.id, url: conn.url, name: conn.name });
    setPanel('request-access');
  };

  const resolvePendingTarget = useCallback(
    (endpoint: string, label?: string) => {
      const origin = new URL(endpoint).origin;
      const existing = connections.find((connection) => {
        try {
          return new URL(connection.url).origin === origin;
        } catch {
          return false;
        }
      });
      const target = existing ?? addConnection(label || 'Station', endpoint);
      return {
        targetConnectionId: target.id,
        targetConnectionLabel: target.name || target.url,
      };
    },
    [addConnection, connections],
  );

  const pendingForConnections = connections
    .flatMap((connection) =>
      (['direct', 'code'] as const).map((requestKind) =>
        loadPendingExchange(connection.url, requestKind),
      ),
    )
    .filter(
      (pending): pending is PendingPairingExchange =>
        pending !== null &&
        // A held attempt is past approval; its row shows the access remedy.
        !pending.exchangeAttempt &&
        typeof pending.targetConnectionId === 'string' &&
        typeof pending.targetConnectionLabel === 'string',
    )
    .find((pending) =>
      connections.some(
        (connection) => connection.id === pending.targetConnectionId,
      ),
    );

  const startEdit = (conn: SavedConnection) => {
    setEditOriginal(conn);
    setEditError(undefined);
    setEditingId(conn.id);
    setEditName(conn.name);
    setEditUrl(conn.url);
    setCredentialEntry('');
  };

  const saveEdit = async () => {
    if (!editingId || !editOriginal || editPending) return;
    setEditPending(true);
    setEditError(undefined);
    try {
      if (editingId.startsWith('station-profile:')) {
        if (!updateSharedProfile)
          throw new Error('This Station is read-only in this client.');
        await updateSharedProfile({
          connectionId: editingId,
          expected: { name: editOriginal.name, url: editOriginal.url },
          name: editName,
          url: editUrl,
        });
      } else {
        updateConnection(editingId, { name: editName, url: editUrl });
        if (allowManualCredentials && credentialEntry.trim())
          setCredential(editingId, credentialEntry);
      }
      setCredentialEntry('');
      setEditingId(null);
      setEditOriginal(null);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    } finally {
      setEditPending(false);
    }
  };

  const statusForConn = (conn: SavedConnection) =>
    getConnectionStatus({
      connectionId: conn.id,
      activeConnectionId: activeConnection?.id,
      healthValue: healthMap[conn.id],
      activeStatus:
        activeHealth?.connectionId === conn.id
          ? activeHealth.status
          : undefined,
    });

  const completePairedDevice = usePairedDeviceCompletion({
    passesCompatibility,
    onPairingSucceeded,
  });
  const handlePaired = useCallback(
    async (result: PairingResult) => {
      // A blocked verdict leaves the user on the manager with the reason on
      // screen instead of dropping them into a workspace that will misbehave;
      // re-pairing after the update is the recovery, and it costs one screen.
      const connection = await completePairedDevice(result);
      setPanel('list');
      if (!connection) return;
      // The join panel already detected the confirmed credential (it only
      // calls onPaired once the exchange succeeds) — close the manager so
      // the app lands in the connected workspace instead of idling on the
      // pairing panel underneath a still-open modal.
      onCloseRef.current();
      void checkOne(connection);
    },
    [checkOne, completePairedDevice],
  );

  const handleRequestedAccess = useCallback(
    async (
      target: { id: string; url: string; name: string },
      result: PairingResult,
    ) => {
      // Same defensive check handlePaired runs, but at a later point in the
      // lifecycle: on this path the connection was already saved+activated by
      // handleAdd, so a failure here only withholds the credential commit (the
      // CompatibilityNotice banner explains the still-saved connection).
      if (!(await passesCompatibility(target.url, result.credential))) {
        setRequestAccessTarget(null);
        setPanel('list');
        return;
      }
      const connectionId = await completeVerifiedPairing(
        {
          commitVerifiedPairing,
          setActiveConnection,
          setCredential,
          markDeviceSession,
          onPairingSucceeded,
        },
        { connectionId: target.id, name: target.name, endpoint: target.url },
        result,
      );
      const connection =
        reconcileHandshake(connectionId, {
          environmentId: result.environmentId,
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        }) ??
        connections.find((item) => item.id === connectionId) ??
        null;
      setRequestAccessTarget(null);
      setPanel('list');
      // Same reasoning as handlePaired: the exchange already confirmed the
      // credential, so close the manager into the connected workspace instead
      // of leaving the pairing panel idling underneath a still-open modal.
      onCloseRef.current();
      if (connection) void checkOne(connection);
    },
    [
      checkOne,
      commitVerifiedPairing,
      connections,
      markDeviceSession,
      onPairingSucceeded,
      passesCompatibility,
      reconcileHandshake,
      setActiveConnection,
      setCredential,
    ],
  );

  // On a page only the list and the inline add form stay in place; every other
  // step is the dialog's, which owns the approval hand-off.
  const go = (next: ConnectionManagerPanel) => {
    if (isPage && onOpenStep && next !== 'list' && next !== 'add')
      onOpenStep(next);
    else setPanel(next);
  };

  const panels = (
    <>
      {pairingLinkError && <div role="alert">{pairingLinkError}</div>}

      {compatBlock && (
        <Suspense fallback={null}>
          <CompatibilityNotice
            result={compatBlock}
            onDismiss={() => setCompatBlock(null)}
          />
        </Suspense>
      )}
      {defaultMutationError && (
        <div
          role="status"
          className="station-connect-row__meta station-connect-row__meta--warning"
        >
          {defaultMutationError}
        </div>
      )}
      {removeError && (
        <div
          role="status"
          className="station-connect-row__meta station-connect-row__meta--warning"
        >
          {removeError}
        </div>
      )}
      {selectionError && panel !== 'request-access' && (
        <div
          role="status"
          className="station-connect-row__meta station-connect-row__meta--warning"
        >
          {selectionError}
        </div>
      )}

      {panel === 'list' && (
        <ConnectionListPanel
          connections={connections}
          activeConnectionId={activeConnection?.id}
          editingId={editingId}
          editName={editName}
          editUrl={editUrl}
          credentialEntry={credentialEntry}
          allowManualCredentials={allowManualCredentials}
          getStatus={statusForConn}
          activeHealth={activeHealth}
          pendingConnectionId={pendingForConnections?.targetConnectionId}
          onCancelPendingApproval={
            pendingForConnections
              ? () => {
                  onApprovalCancelled?.(pendingForConnections);
                  stopWaitingForPendingExchange(pendingForConnections);
                }
              : undefined
          }
          onSelect={(connection) => {
            const proceed = () => {
              void setActiveConnection(connection.id)
                .then(() => {
                  setSelectionError(null);
                  void checkOne(connection);
                })
                .catch((error) => {
                  setSelectionError(
                    `Could not switch Stations: ${error instanceof Error ? error.message : String(error)}`,
                  );
                });
            };
            if (guardConnectionChange) guardConnectionChange(proceed);
            else proceed();
          }}
          onCheck={checkOne}
          onStartEdit={startEdit}
          onRemove={(id) => {
            setRemoveError(null);
            const name =
              connections.find((candidate) => candidate.id === id)?.name ?? id;
            void forgetConnection(id).catch((error) => {
              // A failure after the Station was forgotten starts "Station
              // forgotten, but"; any other message means nothing changed.
              setRemoveError(
                `${name}: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
          }}
          onEditNameChange={setEditName}
          onEditUrlChange={setEditUrl}
          onCredentialEntryChange={setCredentialEntry}
          onRemoveCredential={(id) => {
            removeCredential(id);
            setCredentialEntry('');
          }}
          onConfirmEndpoint={confirmEndpoint}
          onSaveEdit={() => {
            void saveEdit();
          }}
          canEditSharedProfiles={Boolean(updateSharedProfile)}
          canRemoveSharedProfiles={Boolean(removeSharedProfile)}
          sharedProfilesVisibleToCli={sharedProfilesVisibleToCli}
          editError={editError}
          editPending={editPending}
          onCancelEdit={() => {
            setEditingId(null);
            setCredentialEntry('');
          }}
          onAddManual={onConnectStation ?? (() => go('add'))}
          addStationLabel={onConnectStation ? 'Connect a Station' : undefined}
          onRestartInjectedConnection={onRestartInjectedConnection}
          localStationOwnerId={localStationOwnerId}
          onRequestAccess={(connection) => {
            setCandidateTarget(null);
            if (!connection) {
              setRequestAccessTarget(null);
              go('request-access');
              return;
            }
            setRequestAccessTarget({
              id: connection.id,
              url: connection.url,
              name: connection.name,
            });
            go('request-access');
          }}
          onMakeDefaultProfile={
            makeDefaultProfile
              ? (connection) => {
                  void makeDefaultProfile(connection.id).catch((error) => {
                    setDefaultMutationError(
                      `Could not set the CLI default: ${
                        error instanceof Error ? error.message : String(error)
                      }`,
                    );
                  });
                }
              : undefined
          }
          onScanQr={() => go('pair-device')}
          cameraFound={!noCameraFound}
          enterPairingCodeRef={pairingCodeTriggerRef}
          onEnterPairingCode={() => {
            restorePairingCodeFocusRef.current = true;
            go('pair-code');
          }}
          listFooterContent={listFooterContent}
          renderConnectionDetails={renderConnectionDetails}
          onPairPhone={() => {
            setHostPairingReturnPanel('list');
            go('pair-host');
          }}
          pairingRefusal={pairingRefusal}
          onViewDevices={() => go('devices')}
          discoveryAvailable={providerCount > 0}
          hasLocalStation={hasLocalStation}
          discoverTriggerRef={discoverTriggerRef}
          onDiscover={() => go('discover')}
          presentation={presentation}
          connectionLabel={connectionLabel}
        />
      )}

      {isPage && panel === 'list' && (
        <section
          className="station-connect-open"
          aria-labelledby="station-connect-open-title"
        >
          <h3 id="station-connect-open-title">Open another Station</h3>
          <OpenStationForm
            packagedApp={Boolean(hostAppName)}
            name={newName}
            url={newUrl}
            onNameChange={setNewName}
            onUrlChange={setNewUrl}
            checking={compatChecking}
            deviceSelected={openDeviceSelected}
            peerSelected={openPeerSelected}
            onDeviceSelectedChange={setOpenDeviceSelected}
            onPeerSelectedChange={setOpenPeerSelected}
            peerSetup={
              peerSetup
                ? { controllerName: peerSetup.controllerName }
                : undefined
            }
            onRequestAccess={() => {
              void handleAdd().catch((error) => {
                setSelectionError(
                  `Could not switch Stations: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                );
              });
            }}
            onSetUp={(choices) => peerSetup?.onSetUp(choices)}
            onEnterCode={() => go('pair-code')}
            onScanCode={
              hasCameraApi() && !noCameraFound
                ? () => go('pair-device')
                : undefined
            }
          />
        </section>
      )}

      {panel === 'add' && (
        <ManualAddPanel
          name={newName}
          url={newUrl}
          onNameChange={setNewName}
          onUrlChange={setNewUrl}
          onAdd={() => {
            void handleAdd().catch((error) => {
              setSelectionError(
                `Could not switch Stations: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
            });
          }}
          checking={compatChecking}
          onCancel={() => go('list')}
        />
      )}

      {panel === 'request-access' && (
        <JoinDevicePairingPanel
          initialMode="direct"
          directEndpoint={requestAccessTarget?.url ?? candidateTarget?.url}
          directConnectionId={requestAccessTarget?.id}
          directLabel={
            requestAccessTarget?.name ||
            candidateTarget?.name ||
            requestAccessTarget?.url
          }
          originIsStation={originIsStation}
          hostAppName={hostAppName}
          onCancel={() => {
            setRequestAccessTarget(null);
            setCandidateTarget(null);
            go('list');
          }}
          onPaired={(result) =>
            requestAccessTarget
              ? handleRequestedAccess(requestAccessTarget, result)
              : handlePaired(result)
          }
          onApprovalPending={(pending) => {
            if (!onApprovalPending) return;
            const target = requestAccessTarget
              ? {
                  targetConnectionId: requestAccessTarget.id,
                  targetConnectionLabel:
                    requestAccessTarget.name || requestAccessTarget.url,
                }
              : resolvePendingTarget(pending.endpoint, candidateTarget?.name);
            const persisted = { ...pending, ...target };
            savePendingExchange(persisted);
            onApprovalPending(persisted);
            return persisted;
          }}
          onApprovalCancelled={onApprovalCancelled}
          mismatchedRequestId={mismatchedRequestId}
        />
      )}

      {panel === 'pair-device' && (
        <JoinDevicePairingPanel
          onCameraUnavailable={() => setNoCameraFound(true)}
          initialPairingPayload={initialPairingPayload}
          onReviewDismissed={onPairingReviewDismissed}
          hostAppName={hostAppName}
          onCancel={() => go('list')}
          onPaired={handlePaired}
          onApprovalPending={(pending) => {
            if (!onApprovalPending) return;
            const persisted = {
              ...pending,
              ...resolvePendingTarget(pending.endpoint),
            };
            savePendingExchange(persisted);
            onApprovalPending(persisted);
            // Stay on the panel's waiting view: the shell owns completion
            // and closes this manager once the request settles.
            return persisted;
          }}
          onApprovalCancelled={onApprovalCancelled}
          mismatchedRequestId={mismatchedRequestId}
        />
      )}

      {panel === 'pair-code' && (
        <JoinDevicePairingPanel
          initialMode="manual"
          hostAppName={hostAppName}
          onCancel={() => go('list')}
          onPaired={handlePaired}
          onApprovalPending={(pending) => {
            if (!onApprovalPending) return;
            const persisted = {
              ...pending,
              ...resolvePendingTarget(pending.endpoint),
            };
            savePendingExchange(persisted);
            onApprovalPending(persisted);
            // Stay on the panel's waiting view: the shell owns completion
            // and closes this manager once the request settles.
            return persisted;
          }}
          onApprovalCancelled={onApprovalCancelled}
          mismatchedRequestId={mismatchedRequestId}
        />
      )}

      {panel === 'devices' && (
        <PairedDevicesPanel
          apiBase={activeConnection?.url ?? window.location.origin}
          getCredential={() =>
            activeConnection
              ? getConnectionCredential(activeConnection.id)
              : undefined
          }
          request={authenticatedRequest}
          allowManualCredentials={allowManualCredentials}
          hostAppName={hostAppName}
          onPairDevice={() => {
            setHostPairingReturnPanel('devices');
            go('pair-host');
          }}
          pairingRefusal={pairingRefusal}
          onBack={() => go('list')}
        />
      )}

      {/* #4519: a Station that cannot pair other devices says why here,
            instead of a pairing code its server would refuse. */}
      {panel === 'pair-host' && pairingRefusal != null && !focusRequestId && (
        <div className="station-connect-panel" data-testid="pairing-refusal">
          <div className="station-connect-panel__intro">{pairingRefusal}</div>
          <div className="station-connect-footer">
            <button
              type="button"
              onClick={() => go('devices')}
              className="station-connect-btn station-connect-btn--primary"
            >
              Devices with access
            </button>
            <button
              type="button"
              onClick={() =>
                hostPairingReturnPanel ? go(hostPairingReturnPanel) : onClose()
              }
              className="station-connect-btn station-connect-btn--secondary"
            >
              Back
            </button>
          </div>
        </div>
      )}

      {panel === 'pair-host' && (pairingRefusal == null || focusRequestId) && (
        <HostDevicePairingPanel
          key={JSON.stringify([
            activeConnection?.id,
            activeConnection?.url,
            activeConnection &&
              credentialAuthorityGeneration?.(activeConnection.id),
          ])}
          quickPair={!focusRequestId}
          focusRequestId={focusRequestId}
          initialClientChannel={pairingClientChannel}
          apiBase={activeConnection?.url ?? window.location.origin}
          publicEndpoint={activeConnection?.url ?? window.location.origin}
          getCredential={() =>
            activeConnection
              ? getConnectionCredential(activeConnection.id)
              : undefined
          }
          request={authenticatedRequest}
          onReconnect={onReconnectLocalService}
          developerTools={developerTools}
          onCancel={
            focusRequestId || !hostPairingReturnPanel
              ? onClose
              : () => go(hostPairingReturnPanel)
          }
        />
      )}

      {panel === 'discover' && (
        <ConnectionManagerDiscoverPanel
          discovering={discovering}
          candidates={candidates}
          providers={candidateProviders}
          providerCount={providerCount}
          existingUrls={new Set(connections.map((c) => c.url))}
          onRefresh={refreshCandidates}
          onSelect={(candidate) => {
            cancelCandidates();
            setRequestAccessTarget(null);
            setCandidateTarget({ url: candidate.url, name: candidate.name });
            go('request-access');
          }}
          onScanQr={
            hasCameraApi() && !noCameraFound
              ? () => go('pair-device')
              : undefined
          }
          onEnterPairingCode={() => go('pair-code')}
        />
      )}
    </>
  );

  if (isPage)
    return (
      <div className="station-connect-page" data-station-connect-page="">
        {panels}
      </div>
    );

  return (
    <div
      ref={overlayRef}
      className={`${dialogBackdropClass} station-connect-modal-overlay`}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={dialogRef}
        className={`${dialogPanelClass} station-connect-modal-panel${panel === 'pair-host' ? ' station-dialog-panel--sheet' : ''}`}
      >
        <div className="station-connect-modal-header">
          {panel === 'discover' && (
            <button
              ref={discoveryBackRef}
              type="button"
              className="station-connect-modal-back"
              aria-label="Back to Stations"
              onClick={() => {
                restoreDiscoveryFocusRef.current = true;
                go('list');
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" focusable="false">
                <path d="M12 5l-5 5 5 5" />
              </svg>
            </button>
          )}
          <div className="station-connect-modal-heading">
            <h2
              ref={titleRef}
              tabIndex={
                panel === 'request-access' && candidateTarget ? -1 : undefined
              }
              id={titleId}
              className="station-connect-modal-title"
            >
              {panel === 'pair-host' && focusRequestId
                ? 'Review access request'
                : getConnectionManagerTitle(panel, !noCameraFound)}
            </h2>
            {/*
             * station#4513: this subtitle and the footer's
             * `station-connect-footer__intro` below were the Stations
             * sheet's two intro sentences — deleted, since the row actions
             * (Select, Check reachability, Edit, Forget) and the footer's
             * own labeled buttons (Request access, Add a Station address,
             * Scan a QR code, Enter a pairing code) already say what they
             * do without a preamble above them.
             */}
          </div>
          <button
            type="button"
            className="station-connect-modal-close"
            onClick={onClose}
            aria-label="Close Station manager"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" focusable="false">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>
        {panels}
      </div>
    </div>
  );
}
