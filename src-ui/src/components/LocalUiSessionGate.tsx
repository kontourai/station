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
import { useDegradedQueryState } from '../hooks/useDegradedQueryState';
import {
  browserRelayAccountScopeKey,
  getBrowserRelayAccountScope,
  subscribeBrowserRelayAccountScope,
} from '../lib/browserRelayAccountScope';
import { captureBrowserRelayRoute } from '../lib/browserRelayRouteBinding';
import { deviceSettingsStore } from '../lib/device-settings-store';
import {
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
import { StartupHandoff } from './StartupHandoff';
import { StartupScreen } from './StartupScreen';
import { SkeletonBlock } from './state';
import './LocalUiSessionGate.css';

const loadGuidedConnect = () =>
  import('./GuidedConnect').then((module) => ({
    default: module.GuidedConnect,
  }));

const loadUnpairedSampleWorkspace = async () => {
  const module = await import('./first-run/UnpairedSampleWorkspace');
  return { default: module.UnpairedSampleWorkspace };
};

/** Whether an identity read's address is other than this page's own. */
function readsAnotherOrigin(apiBase: string): boolean {
  try {
    return new URL(apiBase).origin !== window.location.origin;
  } catch {
    return false;
  }
}

interface LocalUiSessionGateProps {
  apiBase: string;
  children: ReactNode;
}

/**
 * The retry the resolution is currently making, in both of the gate's pending
 * treatments (#1639). Not a new surface: the wait already had a sentence and a
 * degraded alert, and this says which attempt they are waiting on.
 *
 * Renders nothing on the first attempt, so an ordinary resolution reads exactly
 * as it did. Only a real retry — a host that answered `unavailable` and is being
 * asked again — puts a sentence on screen.
 */
function RetryAttempt({ attempt }: { attempt: number }) {
  if (attempt <= 1) return null;
  return (
    <p>
      Station&rsquo;s host was not ready. Asking again — attempt {attempt} of{' '}
      {LOCAL_UI_SESSION_ATTEMPT_LIMIT}.
    </p>
  );
}

/**
 * Keeps the protected application tree unmounted until this browser has a
 * device session. The access screen mounts pairing actions and the unpaired
 * sample workspace (#2652 / #1772). Neither path starts query providers,
 * polling, or protected-data retries.
 */
export function LocalUiSessionGate({
  apiBase,
  children,
}: LocalUiSessionGateProps) {
  const [resolution, setResolution] = useState<
    Awaited<ReturnType<typeof resolveLocalUiSession>> | undefined
  >();
  const { activeConnection, captureCredentialEvidence } = useConnections();
  // A device connected by a bearer of its own is known to its Station by that
  // bearer alone (an address the operator only added never answers a cookie),
  // so the gate asks the selected Station who it is with that bearer. It reads
  // the connection store at each identity attempt, not this render's copy, so
  // the bearer saved a moment before Open Station is the one the check sends.
  const captureEvidence = useRef(captureCredentialEvidence);
  captureEvidence.current = captureCredentialEvidence;
  // The address the latest identity read went to, which is the saved Station's
  // when the device has a bearer of its own and the page's bootstrap address
  // otherwise. Recovery is judged against it: the read that failed is the one
  // the person needs a way past.
  const identityReadBase = useRef<string | undefined>(undefined);
  const identityTarget = useCallback(() => {
    const evidence = captureEvidence.current();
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
  } | null>(null);
  const [relayOnboardingOpen, setRelayOnboardingOpen] = useState(false);
  const sessionCheck = useRef<{
    promise: Promise<Awaited<ReturnType<typeof resolveLocalUiSession>>>;
    reason: 'launcher' | 'pairing' | 'recovery';
  } | null>(null);
  const [sampleOpen, setSampleOpen] = useState(false);
  // Whether the sample opens with the coachmark tour, or just to look around.
  const [sampleTour, setSampleTour] = useState(true);
  const [checkingRecovery, setCheckingRecovery] = useState(false);
  // The person chose to connect with a code from the host-recovery screen.
  const [pairingRequested, setPairingRequested] = useState(false);
  const resolutionRequest = useRef(0);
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

  useEffect(() => {
    let active = true;
    const resolve = () => {
      const current = ++resolutionRequest.current;
      const pending = resolveLocalUiSession(apiBase, identityTarget);
      sessionCheck.current = { promise: pending, reason: 'launcher' };
      setCheckingRecovery(true);
      void pending
        .then((next) => {
          if (active && current === resolutionRequest.current)
            setResolution(next);
        })
        .finally(() => {
          if (active && sessionCheck.current?.promise === pending) {
            sessionCheck.current = null;
            setCheckingRecovery(false);
          }
        });
    };
    const acceptLauncherLink = () => {
      if (
        !new URLSearchParams(window.location.hash.slice(1)).has(
          'station-ui-bootstrap',
        )
      )
        return;
      resolve();
    };
    resolve();
    window.addEventListener('hashchange', acceptLauncherLink);
    return () => {
      active = false;
      resolutionRequest.current += 1;
      sessionCheck.current = null;
      window.removeEventListener('hashchange', acceptLauncherLink);
    };
  }, [apiBase, identityTarget]);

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
        refused =
          typeof result === 'object' &&
          result !== null &&
          !result.ok &&
          result.evidence?.kind === 'http' &&
          result.evidence.phase === 'authenticated' &&
          result.evidence.status === 401;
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

  const recheckSession = useCallback(
    (reason: 'pairing' | 'recovery' = 'recovery') => {
      if (
        !sessionCheck.current ||
        (reason === 'pairing' && sessionCheck.current.reason !== 'pairing')
      ) {
        const current = ++resolutionRequest.current;
        const pending = recheckLocalUiSession(apiBase, identityTarget);
        sessionCheck.current = { promise: pending, reason };
        setCheckingRecovery(true);
        void pending
          .then((next) => {
            if (current === resolutionRequest.current) setResolution(next);
          })
          .finally(() => {
            if (sessionCheck.current?.promise === pending) {
              sessionCheck.current = null;
              setCheckingRecovery(false);
            }
          });
      }
    },
    [apiBase, identityTarget],
  );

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
    if (accessCheck === 'degraded') {
      return (
        <main aria-live="polite">
          <StartupHandoff recovery />
          <p role="alert">
            Station is taking longer than expected to answer this
            browser&rsquo;s access check.
          </p>
          <RetryAttempt attempt={identityAttempt} />
          <ElapsedWait startedAt={accessStartedAt} />
          <button type="button" onClick={() => window.location.reload()}>
            Retry
          </button>
        </main>
      );
    }
    return (
      <main aria-live="polite">
        <StartupScreen message="Checking this browser's Station access…" />
        <RetryAttempt attempt={identityAttempt} />
        <ElapsedWait startedAt={accessStartedAt} />
      </main>
    );
  }
  if (
    effectiveResolution.kind === 'access-required' ||
    (effectiveResolution.kind === 'host-unavailable' && pairingRequested)
  ) {
    if (sampleOpen) {
      return (
        <section aria-label="Station sample workspace">
          <LazyBoundary
            load={loadUnpairedSampleWorkspace}
            componentProps={{
              onConnect: () => setSampleOpen(false),
              tour: sampleTour,
            }}
            pending={
              <SkeletonBlock count={2} label="Opening the sample workspace" />
            }
          />
        </section>
      );
    }
    return (
      <section aria-label="Station access required">
        <LazyBoundary
          load={loadGuidedConnect}
          componentProps={{
            // Inside the connect screen: it covers the viewport, so a message
            // rendered beside it was never visible (#2612).
            notice:
              'message' in effectiveResolution
                ? effectiveResolution.message
                : undefined,
            onSessionEstablished: handleSessionEstablished,
            onExploreSample: (options?: { tour: boolean }) => {
              setSampleTour(options?.tour ?? true);
              setSampleOpen(true);
            },
            onRelayOnboardingChange: setRelayOnboardingOpen,
          }}
          pending={
            <SkeletonBlock count={1} label="Opening connection options" />
          }
        />
      </section>
    );
  }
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
  return <>{children}</>;
}
