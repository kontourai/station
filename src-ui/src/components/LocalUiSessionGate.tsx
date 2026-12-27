import { useConnections } from '@kontourai/station-connect';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { BrowserSessionRemoved } from '../contexts/BrowserSessionContext';
import { developerFeatures } from '../hooks/developer-features';
import { useDegradedQueryState } from '../hooks/useDegradedQueryState';
import {
  browserRelayAccountScopeKey,
  getBrowserRelayAccountScope,
  subscribeBrowserRelayAccountScope,
} from '../lib/browserRelayAccountScope';
import { captureBrowserRelayRoute } from '../lib/browserRelayRouteBinding';
import { clearAfterRefusal, keepSavedData } from '../lib/clearAfterRefusal';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { localManagementDestination } from '../lib/local-management-destination';
import {
  endLocalUiSession,
  getLocalUiSessionAttempt,
  recheckLocalUiSession,
  resolveLocalUiSession,
  subscribeLocalUiSessionAttempt,
} from '../lib/local-ui-bootstrap';
import { LOCAL_UI_SESSION_ATTEMPT_LIMIT } from '../lib/local-ui-session-retry';
import { probeServerConnection } from '../lib/serverHealth';
import { primeNativeNotifications } from '../platform/native/notify';
import { Button } from './Button';
import { ElapsedWait } from './ElapsedWait';
import { LazyBoundary } from './LazyBoundary';
import {
  StationDetailsHost,
  WorkspaceStationState,
} from './notifications/StationConditions';
import { StartupHandoff } from './StartupHandoff';
import { StartupScreen } from './StartupScreen';
import { StationStarting } from './StationStarting';
import { StatusChipFrame } from './StatusChipFrame';
import { SkeletonBlock } from './state';
import './LocalUiSessionGate.css';

const loadManagement = () => import('./LocalManagementLaunch');

const loadGuidedConnect = () => import('./GuidedConnect');

/** Whether an identity read's address is other than this page's own. */
function readsAnotherOrigin(apiBase: string): boolean {
  try {
    return new URL(apiBase).origin !== window.location.origin;
  } catch {
    return false;
  }
}

type SessionCheckReason = 'launcher' | 'pairing' | 'recovery';

interface LocalUiSessionGateProps {
  apiBase: string;
  children: ReactNode;
}

/**
 * What the wait chip says: "Waiting · 10s", and after the host answered
 * `unavailable` and is being asked again (#1639), "Try 2 of 3 · 10s". The
 * attempt rides on the chip, so the screen keeps one line of words.
 */
function waitLabel(attempt: number): string {
  return attempt <= 1
    ? 'Waiting'
    : `Try ${attempt} of ${LOCAL_UI_SESSION_ATTEMPT_LIMIT}`;
}

/**
 * Keeps the protected application tree unmounted until this browser has a
 * device session. The access screen mounts pairing actions without starting
 * query providers, polling, or protected-data retries.
 */
export function LocalUiSessionGate(props: LocalUiSessionGateProps) {
  const [management, setManagement] = useState(localManagementDestination);
  const ready = useCallback(() => setManagement(undefined), []);
  if (management) {
    return (
      <main className="local-management-launch">
        <LazyBoundary
          load={loadManagement}
          componentProps={{
            apiBase: props.apiBase,
            destination: management,
            onReady: ready,
          }}
          pending={<SkeletonBlock label="Opening local Station" />}
        />
      </main>
    );
  }
  return <BrowserSession {...props} />;
}

/** Replaces the workspace while a rejected browser credential needs repair. */
export function BrowserAccessRecovery() {
  return (
    <main id="station-main" className="local-ui-session-recovery">
      <h1>Station access required</h1>
      <WorkspaceStationState fallback="Review this Station to reconnect." />
      <StationDetailsHost />
    </main>
  );
}

function hasLauncherLink() {
  return new URLSearchParams(window.location.hash.slice(1)).has(
    'station-ui-bootstrap',
  );
}

function BrowserSession({ apiBase, children }: LocalUiSessionGateProps) {
  const [resolution, setResolution] = useState<
    Awaited<ReturnType<typeof resolveLocalUiSession>> | undefined
  >();
  const connections = useConnections();
  const { activeConnection } = connections;
  const liveConnections = useRef(connections);
  liveConnections.current = connections;
  const restoring = useRef<Promise<'unavailable' | undefined> | null>(null);
  const identityReadBase = useRef<string | undefined>(undefined);
  // A device connected by a bearer of its own is known to its Station by that
  // bearer alone (an address the operator only added never answers a cookie),
  // so the gate asks the selected Station who it is with that bearer. It reads
  // the connection store at each identity attempt, not this render's copy, so
  // the bearer saved a moment before Open Station is the one the check sends.
  const identityTarget = useCallback(() => {
    const evidence = liveConnections.current.captureCredentialEvidence();
    const target =
      evidence?.credential &&
      !evidence.brokerRoute &&
      !evidence.nativeBrokerRoute
        ? { apiBase: evidence.origin, bearer: evidence.credential }
        : undefined;
    identityReadBase.current = target?.apiBase;
    return target;
  }, []);
  const relayRoute = activeConnection?.brokerRoute;
  const relayScopeKey =
    relayRoute && activeConnection
      ? browserRelayAccountScopeKey({
          connectionId: activeConnection.id,
          applicationOrigin: activeConnection.url,
          route: relayRoute,
          clientOrigin: window.location.origin,
        })
      : null;
  const relayScope = useSyncExternalStore(
    subscribeBrowserRelayAccountScope,
    () => getBrowserRelayAccountScope(relayScopeKey),
    () => null,
  );
  const [verifiedRelay, setVerifiedRelay] = useState<{
    connectionId: string;
    scopeKey: string;
    authenticated: boolean;
    /** The Station refused this account (not merely unreachable or unknown). */
    refused: boolean;
    /** It refused this browser itself, whatever the account. */
    revoked: boolean;
  } | null>(null);
  const [relayOnboardingOpen, setRelayOnboardingOpen] = useState(false);
  const sessionCheck = useRef<{ reason: SessionCheckReason } | null>(null);
  const [checkingRecovery, setCheckingRecovery] = useState(false);
  // The person chose to connect with a code from the host-recovery screen.
  const [pairingRequested, setPairingRequested] = useState(false);
  const [accessStartedAt] = useState(Date.now);
  // Deliberately NOT passed as `useDegradedQueryState`'s `resetKey`: the
  // degraded window measures how long this browser has been waiting for ONE
  // answer, and a retry does not restart that wait — it is part of it. Bumping
  // it per attempt would let a resolution spend the whole ladder without ever
  // admitting it was slow.
  const identityAttempt = useSyncExternalStore(
    subscribeLocalUiSessionAttempt,
    getLocalUiSessionAttempt,
    getLocalUiSessionAttempt,
  );
  const accessCheck = useDegradedQueryState({ isPending: !resolution });

  const checkSession = useCallback(
    (reason: SessionCheckReason) => {
      // StrictMode can reuse the launcher promise. Only the latest check may
      // publish its answer or clear a newer pairing or recovery check.
      const check = { reason };
      sessionCheck.current = check;
      setCheckingRecovery(true);
      const resolve =
        reason === 'launcher' ? resolveLocalUiSession : recheckLocalUiSession;
      const launch = async () => {
        const selected = liveConnections.current;
        if (
          reason !== 'pairing' &&
          !hasLauncherLink() &&
          selected.activeConnection?.credentialState === 'saved' &&
          !selected.captureCredentialEvidence()?.credential &&
          developerFeatures(deviceSettingsStore.getSnapshot()).stationRoutes
        ) {
          restoring.current ??= import('../lib/remembered-device')
            .then(({ resumeDevice }) => resumeDevice(selected))
            .catch(() => {
              return undefined;
            });
          const result = await restoring.current;
          if (sessionCheck.current !== check) return;
          restoring.current = null;
          if (result === 'unavailable')
            return { kind: 'host-unavailable' } as const;
        }
        return resolve(apiBase, identityTarget);
      };
      void launch()
        .then((next) => {
          if (sessionCheck.current === check) setResolution(next);
        })
        .finally(() => {
          if (sessionCheck.current === check) {
            sessionCheck.current = null;
            setCheckingRecovery(false);
          }
        });
    },
    [apiBase, identityTarget],
  );

  useEffect(() => {
    const acceptLauncherLink = () => {
      if (hasLauncherLink()) checkSession('launcher');
    };
    checkSession('launcher');
    window.addEventListener('hashchange', acceptLauncherLink);
    return () => {
      sessionCheck.current = null;
      window.removeEventListener('hashchange', acceptLauncherLink);
    };
  }, [checkSession]);

  useEffect(() => {
    if (
      !activeConnection ||
      !relayRoute ||
      !relayScopeKey ||
      relayScope?.state !== 'ready' ||
      !relayScope.authorityKey
    )
      return;
    const connection = activeConnection;
    const scope = relayScope;
    const controller = new AbortController();
    let current = true;
    void (async () => {
      let authenticated = false;
      let refused = false;
      let revoked = false;
      try {
        const result = await probeServerConnection(
          connection.url,
          undefined,
          null,
          controller.signal,
          relayRoute,
        );
        authenticated =
          typeof result === 'object' &&
          result !== null &&
          result.ok &&
          typeof result.bootId === 'string' &&
          result.bootId.length > 0;
        const evidence =
          typeof result === 'object' && result !== null && !result.ok
            ? result.evidence
            : undefined;
        if (
          evidence?.kind === 'http' &&
          evidence.phase === 'authenticated' &&
          evidence.status === 401
        ) {
          refused = true;
          revoked = evidence.code === 'authentication_required';
        }
      } catch {
        // Missing or rejected account/Device authority keeps the access
        // screen visible. It is not evidence that the broker route is offline.
      }
      if (
        current &&
        !controller.signal.aborted &&
        getBrowserRelayAccountScope(relayScopeKey) === scope &&
        captureBrowserRelayRoute(
          connection.id,
          connection.url,
          relayRoute,
        )?.isCurrent()
      )
        setVerifiedRelay({
          connectionId: connection.id,
          scopeKey: scope.scopeKey,
          authenticated,
          refused,
          revoked,
        });
    })();
    return () => {
      current = false;
      controller.abort();
    };
  }, [activeConnection, relayRoute, relayScopeKey, relayScope]);

  const relayAuthenticated = Boolean(
    activeConnection &&
      relayRoute &&
      relayScope?.state === 'ready' &&
      relayScope.authorityKey &&
      verifiedRelay?.connectionId === activeConnection.id &&
      verifiedRelay.scopeKey === relayScope.scopeKey &&
      verifiedRelay.authenticated &&
      !relayOnboardingOpen &&
      captureBrowserRelayRoute(
        activeConnection.id,
        activeConnection.url,
        relayRoute,
      )?.isCurrent(),
  );
  const effectiveResolution = relayRoute
    ? relayAuthenticated
      ? ({ kind: 'authenticated' } as const)
      : ({ kind: 'access-required' } as const)
    : resolution;

  useEffect(() => {
    if (effectiveResolution?.kind !== 'authenticated') return;
    const worker = navigator.serviceWorker;
    if (!worker) return;
    let cancelled = false;
    const warm = () => {
      void worker.ready
        .then(({ active }) => {
          if (!cancelled) active?.postMessage('station:warm-workspace');
        })
        .catch(() => {});
    };
    warm();
    worker.addEventListener('controllerchange', warm);
    return () => {
      cancelled = true;
      worker.removeEventListener('controllerchange', warm);
    };
  }, [effectiveResolution?.kind]);

  const recheckSession = useCallback(
    (reason: 'pairing' | 'recovery' = 'recovery') => {
      if (
        !sessionCheck.current ||
        (reason === 'pairing' && sessionCheck.current.reason !== 'pairing')
      ) {
        checkSession(reason);
      }
    },
    [checkSession],
  );

  const onRemoved = useCallback(() => {
    sessionCheck.current = null;
    setCheckingRecovery(false);
    setResolution(endLocalUiSession());
    const evidence = liveConnections.current.captureCredentialEvidence();
    if (evidence) {
      void liveConnections.current.markCredentialRequired(
        evidence.connectionId,
        evidence.credential,
        evidence.generation,
      );
    }
  }, []);

  const handleSessionEstablished = useCallback(() => {
    recheckSession('pairing');
    // First usable session in this browser: the moment the boot-time prime
    // skips on a fresh device (see PlatformProfileContext). Idempotent, so a
    // boot prime makes this a no-op.
    void primeNativeNotifications();
  }, [recheckSession]);

  useEffect(() => {
    if (effectiveResolution?.kind !== 'host-unavailable') return;
    const resume = () => {
      if (document.visibilityState === 'visible') recheckSession();
    };
    // A host restart is not an authentication refusal. Retry while visible
    // so a dev reload reconnects without another pairing or a manual refresh.
    const retry = checkingRecovery
      ? undefined
      : window.setTimeout(resume, 2000);
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(retry);
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [effectiveResolution?.kind, recheckSession, checkingRecovery]);

  // No session: the connect screen is this device's, not the account's whose
  // appearance the startup path painted from its cache (lib/appearance-cache.ts).
  // The protected tree, and with it the account boundary that otherwise
  // releases that cache, never mounts here. Only a definite answer counts: on
  // a relay route the gate shows the connect screen while the account and its
  // Station identity are still being checked, which is "not checked yet", not
  // "signed out". There the definite answers are a settled account scope with
  // no account (none selected, or signed out), or a completed identity check
  // for the current account that the Station refused. An unreachable or
  // otherwise failed check is not one.
  const relayRefused = Boolean(
    activeConnection &&
      relayRoute &&
      relayScope?.state === 'ready' &&
      (!relayScope.authorityKey ||
        (verifiedRelay !== null &&
          verifiedRelay.connectionId === activeConnection.id &&
          verifiedRelay.scopeKey === relayScope.scopeKey &&
          verifiedRelay.refused)),
  );
  // A refused browser never mounts the app, so this screen is where what it
  // saved from the Station goes.
  const refusedAt = relayRoute
    ? relayRefused && verifiedRelay?.revoked
      ? activeConnection?.url
      : undefined
    : resolution?.kind === 'access-required' && resolution.refused
      ? (identityReadBase.current ?? apiBase)
      : undefined;
  useEffect(() => {
    if (!refusedAt) return;
    return clearAfterRefusal({
      apiBase: refusedAt,
      saved: liveConnections.current.connections,
      brokerRoute: relayRoute,
    });
  }, [refusedAt, relayRoute]);
  const acceptedAt =
    effectiveResolution?.kind === 'authenticated'
      ? relayRoute
        ? activeConnection?.url
        : (identityReadBase.current ?? apiBase)
      : undefined;
  useEffect(() => {
    if (acceptedAt) keepSavedData(acceptedAt);
  }, [acceptedAt]);
  const noSession = relayRoute
    ? relayRefused
    : resolution?.kind === 'access-required';
  useLayoutEffect(() => {
    if (noSession) deviceSettingsStore.releaseBootAppearance();
  }, [noSession]);

  if (!effectiveResolution) {
    // The ONE loading treatment that legitimately replaces the shell: nothing
    // else can render until this browser is known to have a device session
    // (SHELL-13 keeps full-screen loaders pre-shell only, and this is the
    // pre-shell case). What it did not have was a bound — a bootstrap request
    // that never settles left this sentence on screen forever with nothing to
    // press. Past the shared degraded window it says so and offers a reload,
    // the same contract every other bounded wait in the app uses.
    const wait = (
      <StatusChipFrame tone="neutral">
        <ElapsedWait
          startedAt={accessStartedAt}
          label={waitLabel(identityAttempt)}
        />
      </StatusChipFrame>
    );
    return (
      <main aria-live="polite" className="local-ui-session-wait">
        {accessCheck === 'degraded' ? (
          <>
            <StartupHandoff recovery />
            <p role="alert">Station is taking longer than expected.</p>
            <div className="local-ui-session-wait__actions">
              {wait}
              <Button
                variant="secondary"
                onClick={() => window.location.reload()}
              >
                Retry
              </Button>
            </div>
          </>
        ) : (
          <>
            <StartupScreen message="Checking this browser's Station access…" />
            {wait}
          </>
        )}
      </main>
    );
  }
  if (
    effectiveResolution.kind === 'access-required' ||
    (effectiveResolution.kind === 'host-unavailable' && pairingRequested)
  ) {
    return (
      <section aria-label="Station access required">
        <LazyBoundary
          load={loadGuidedConnect}
          componentProps={{
            // Inside the connect screen: it covers the viewport, so a message
            // rendered beside it was never visible (#2612).
            notice:
              'notice' in effectiveResolution
                ? effectiveResolution.notice
                : undefined,
            // Over a relay this screen also shows while it still asks.
            stationAnswered:
              effectiveResolution.kind === 'access-required' &&
              (!relayRoute || relayRefused),
            onSessionEstablished: handleSessionEstablished,
            onRelayOnboardingChange: setRelayOnboardingOpen,
          }}
          pending={
            <SkeletonBlock count={1} label="Opening connection options" />
          }
        />
      </section>
    );
  }
  if (
    effectiveResolution.kind === 'host-unavailable' &&
    'starting' in effectiveResolution
  )
    return <StationStarting failedStarts={effectiveResolution.failedStarts} />;
  if (effectiveResolution.kind === 'host-unavailable') {
    return (
      // `local-ui-session-recovery` carries no styling: it is the hook the
      // first-run readiness wait identifies this screen by
      // (`tests/helpers/local-ui-access-readiness.ts`), and the `:not()` that
      // keeps this screen out of that wait's "still pending" selector. Removing
      // it makes a settled screen read as pending and the wait spin to its
      // deadline. Rename it there in the same change.
      <main className="local-ui-session-recovery" aria-live="polite">
        <StartupHandoff recovery />
        <h1>Reconnecting to this Station</h1>
        <p role="alert">
          Station is temporarily unavailable. Reconnecting automatically.
        </p>
        <Button onClick={() => recheckSession()} disabled={checkingRecovery}>
          Retry
        </Button>
        {/* A read that went to another address (discovery pointing straight at
            one, or the Station this device saved): that Station may refuse a
            page here the read itself (a credentialed cross-origin read it only
            answers to its own pages), and a read the browser refuses looks
            exactly like a Station that is away. The code form needs no
            credential and no read, so it stays one tap from here, for a
            replacement address. */}
        {readsAnotherOrigin(identityReadBase.current ?? apiBase) && (
          <Button variant="ghost" onClick={() => setPairingRequested(true)}>
            Connect with a code
          </Button>
        )}
      </main>
    );
  }
  return (
    <BrowserSessionRemoved.Provider
      value={
        relayRoute || readsAnotherOrigin(activeConnection?.url ?? apiBase)
          ? null
          : onRemoved
      }
    >
      {children}
    </BrowserSessionRemoved.Provider>
  );
}
