/**
 * ApiBaseContext — thin backward-compat wrapper over @kontourai/station-connect.
 * Consumers continue to call useApiBase / <ApiBaseProvider> with the same API shape.
 */

import {
  ConnectionsProvider,
  DEFAULT_CONNECTION_CREDENTIAL_KEY,
  defaultCredentialStorage,
  type InjectedConnection,
  RejectingCredentialStorage,
  type RequestCredentialEvidence,
  requestAuthorityScopeFromCredentialEvidence,
  setNativePairingExchangeTransport,
  useConnections,
} from '@kontourai/station-connect';
import {
  _setApiBase,
  notifyCredentialChanged,
  setClientCredentialResolver,
  setClientRawEgressPolicyResolver,
} from '@kontourai/station-sdk';
import {
  type ClientCredential,
  type ClientCredentialResolver,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  type ReactNode,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { installStationConnectionAuthorityCapture } from '../connections/station-connection-authority';
import { enterStationScope, useStationScope } from '../hooks/useStationScope';
import { confirmedPerson, raiseAccessDoubt } from '../lib/accessDoubt';
import {
  browserRelayAccountScopeKey,
  getBrowserRelayAccountScope,
  subscribeBrowserRelayAccountScope,
} from '../lib/browserRelayAccountScope';
import {
  captureBrowserRelayRoute,
  retireBrowserRelayRoute,
} from '../lib/browserRelayRouteBinding';
import { setStationHealthRouteResolver } from '../lib/serverHealth';
import {
  getNativeRelayAccountScope,
  nativeRelayAccountScopeKey,
  subscribeNativeRelayAccountScope,
} from '../platform/native/nativeRelayAccountScope';
import {
  captureNativeRelayConnectionOwner,
  retireNativeRelayConnectionOwners,
} from '../platform/native/nativeRelayConnectionOwnerRegistry';
import { isPinnedConnection } from '../platform/native/pinnedConnection';
import {
  nativeProfileRepository,
  useNativeProfileSelection,
  useNativeProfileStoreEpoch,
  usePlatformProfile,
} from '../platform/PlatformProfileContext';
import { useBundledServerStatus } from '../platform/useBundledServerStatus';

const rejectingDesktopCredentialStorage = new RejectingCredentialStorage();

/**
 * #6116: a person's switch carries this tab's chats and place with it. What
 * the tab shows is the previous connection's, so it is entered first: a tab
 * that never settled has no owner yet, and the entering Station must not
 * adopt what it holds.
 */
function enterSelectedStation({
  previousId,
  id,
}: {
  previousId: string | null;
  id: string;
}) {
  if (previousId) enterStationScope(previousId);
  enterStationScope(id);
}

/**
 * #6116: follows a change of the active connection nobody chose only once it
 * has settled (`useStationScope`).
 */
function StationScope({ settled }: { settled: boolean }) {
  useStationScope(settled);
  return null;
}
type ClientRequestSelector = Parameters<ClientCredentialResolver>[0];

function selectorIsWithinBase(
  selector: ClientRequestSelector,
  apiBase: string,
): boolean {
  if (!selector) return true;
  try {
    const base = new URL(apiBase);
    const target = new URL(selector.url);
    const path = base.pathname.replace(/\/+$/, '');
    return (
      target.origin === base.origin &&
      (target.pathname === path || target.pathname.startsWith(`${path}/`))
    );
  } catch {
    return false;
  }
}

// Keep Tauri's Channel/invoke implementation out of the browser's eager
// bundle. These platform adapters are loaded only when the native shell
// actually makes an authenticated request or exchanges a pairing code.
const lazyNativeAuthenticatedTransport: typeof fetch = async (input, init) => {
  const authorityGuard = (
    init as (RequestInit & { authorityGuard?: () => void }) | undefined
  )?.authorityGuard;
  authorityGuard?.();
  const { nativeAuthenticatedTransport } = await import(
    '../platform/native/authenticatedTransport'
  );
  // Importing the native bridge is asynchronous. Do not let a connection
  // switch while it loads turn this request into the newly active authority.
  authorityGuard?.();
  return nativeAuthenticatedTransport(input, init);
};

function nativeTransportForBinding(bindingId: string): typeof fetch {
  return (input, init) =>
    (init as (RequestInit & { authorityGuard?: () => void }) | undefined)
      ?.authorityGuard
      ? lazyNativeAuthenticatedTransport(input, {
          ...(init ?? {}),
          expectedBindingId: bindingId,
        } as RequestInit)
      : lazyNativeAuthenticatedTransport(input, init);
}

const lazyNativePairingExchangeTransport = async (
  ...args: Parameters<
    NonNullable<Parameters<typeof setNativePairingExchangeTransport>[0]>
  >
) => {
  const { nativePairingExchangeTransport } = await import(
    '../platform/native/pairingTransport'
  );
  const input = args[0] as (typeof args)[0] & { operationId?: string };
  return nativePairingExchangeTransport({
    ...input,
    operationId: input.operationId ?? randomCorrelationId(),
  });
};

const CLI_INJECTED_BASE =
  (window as Window & { __API_BASE__?: string }).__API_BASE__ || null;

const DEFAULT_API_BASE =
  CLI_INJECTED_BASE || import.meta.env.VITE_API_BASE || window.location.origin;
const NATIVE_DEFAULT_API_BASE =
  CLI_INJECTED_BASE || import.meta.env.VITE_API_BASE || '';

export function ApiBaseProvider({ children }: { children: ReactNode }) {
  const profile = usePlatformProfile();
  if (profile.isTauri) {
    // Purge credentials written by older desktop builds before constructing a
    // ConnectionStore snapshot. Native bearers now remain host-owned only.
    defaultCredentialStorage.remove(DEFAULT_CONNECTION_CREDENTIAL_KEY);
  }
  const profileStoreEpoch = useNativeProfileStoreEpoch();
  const prepareNativeActiveConnection = useNativeProfileSelection();
  const bundledStatus = useBundledServerStatus(profile.supervisesBundledServer);

  useEffect(() => {
    if (!profile.isTauri) return;
    let disposed = false;
    let supervisor: { start(): void; stop(): void } | undefined;
    void import('../platform/native/nativeRelayGrantRenewalAdapter')
      .then(({ createNativeRelayRenewalSupervisor }) => {
        if (disposed) return;
        supervisor = createNativeRelayRenewalSupervisor(
          nativeProfileRepository(),
        );
        supervisor.start();
      })
      .catch((error: unknown) => {
        if (!disposed)
          console.error('Native relay grant renewal could not start.', error);
      });
    return () => {
      disposed = true;
      supervisor?.stop();
    };
  }, [profile.isTauri]);

  // Resolve one host-supplied, never-persisted connection. An explicit CLI
  // base is deliberate user intent and therefore always wins over desktop
  // ownership. Otherwise unified native status supplies the local owner.
  const injectedConnection = useMemo<InjectedConnection | null>(() => {
    if (CLI_INJECTED_BASE) {
      return {
        id: 'cli-base',
        name: 'Station',
        url: CLI_INJECTED_BASE,
        source: 'cli-base',
      };
    }
    if (!bundledStatus) return null;
    const status =
      bundledStatus.phase === 'running'
        ? 'running'
        : bundledStatus.phase === 'failed'
          ? 'failed'
          : bundledStatus.phase === 'stopped' ||
              bundledStatus.phase === 'stopping'
            ? 'stopped'
            : 'starting';
    return {
      id: 'managed-loopback',
      name: 'Station on this device',
      ...(bundledStatus.apiBase ? { url: bundledStatus.apiBase } : {}),
      source: 'managed-loopback',
      status,
      ...(bundledStatus.instanceId
        ? { ownerId: bundledStatus.instanceId }
        : {}),
    };
  }, [bundledStatus]);

  // #6116: desktop's own Station known, and neither starting nor stopping.
  // Until then the store's fallback to another saved connection is the
  // connection settling, not a switch.
  const activeConnectionSettled =
    Boolean(CLI_INJECTED_BASE) ||
    !profile.supervisesBundledServer ||
    (bundledStatus !== null &&
      bundledStatus.phase !== 'starting' &&
      bundledStatus.phase !== 'restarting' &&
      bundledStatus.phase !== 'stopping');

  return (
    <ConnectionsProvider
      defaultUrl={profile.isTauri ? NATIVE_DEFAULT_API_BASE : DEFAULT_API_BASE}
      // #6116: a person's switch carries this tab's chats and place.
      onActiveConnectionSelected={enterSelectedStation}
      seedDefault={!profile.isTauri}
      injectedConnection={injectedConnection}
      credentialStorage={
        profile.isTauri ? rejectingDesktopCredentialStorage : undefined
      }
      connectionStorage={
        profile.isTauri ? nativeProfileRepository() : undefined
      }
      connectionStorageRevision={
        profile.isTauri ? profileStoreEpoch : undefined
      }
      commitVerifiedPairing={
        profile.isTauri
          ? async (pairing) => {
              const connectionId =
                await nativeProfileRepository().commitVerifiedPairing(pairing);
              notifyCredentialChanged(new URL(pairing.endpoint).origin);
              return connectionId;
            }
          : undefined
      }
      updateSharedProfile={
        profile.isTauri
          ? (input) => nativeProfileRepository().updateProfile(input)
          : undefined
      }
      sharedProfilesVisibleToCli={profile.isTauri && !profile.isMobile}
      removeSharedProfile={
        profile.isTauri
          ? async (input) => {
              try {
                await nativeProfileRepository().removeProfile(input);
              } finally {
                // Also after a partial failure: the profile may already be
                // gone, and streams to its origin must not keep its binding.
                notifyCredentialChanged(new URL(input.expected.url).origin);
              }
            }
          : undefined
      }
      canRemoveSharedProfile={
        profile.isTauri
          ? (connectionId) =>
              nativeProfileRepository().canRemoveProfile(connectionId)
          : undefined
      }
      makeDefaultProfile={
        profile.isTauri
          ? async (connectionId) => {
              await nativeProfileRepository().makeDefault(connectionId);
            }
          : undefined
      }
      prepareActiveConnection={
        profile.isTauri
          ? prepareNativeActiveConnection
          : async (_id, connection, selectionEpoch, isSelectionCurrent) => {
              if (!connection) throw new Error('Saved Station not found.');
              if (!connection.brokerRoute) return;
              const { prepareBrowserRelayRoute } = await import(
                '../lib/browserRelayRouteRuntime'
              );
              await prepareBrowserRelayRoute(
                connection,
                selectionEpoch,
                isSelectionCurrent,
              );
            }
      }
      retirePreparedConnection={
        profile.isTauri
          ? undefined
          : (id, selectionEpoch) => retireBrowserRelayRoute(id, selectionEpoch)
      }
      // archive#1286: `packages/connect` is platform-blind, so the already-
      // resolved platform profile (awaited past any capability-report race)
      // is the source of truth for whether the page is a native shell —
      // not an inline `window` check re-derived downstream.
      nativeShell={profile.isTauri}
    >
      <StationCredentialBridge>
        <StationScope settled={activeConnectionSettled} />
        {children}
      </StationCredentialBridge>
    </ConnectionsProvider>
  );
}

type HostAuthority = Omit<
  RequestCredentialEvidence,
  'generation' | 'credential'
>;

function bindingFor(evidence: HostAuthority, origin = evidence.origin) {
  return nativeProfileRepository().captureNativeRequestBinding(
    evidence.connectionId,
    origin,
  );
}

// Render, request selection and dispatch must partition the same connection
// identically. A native relay is scoped by both its binding and its account.
function hostRequestScope(
  evidence: HostAuthority,
  binding: { bindingId: string } | null | undefined,
  accountKey?: string,
) {
  return requestAuthorityScopeFromCredentialEvidence(evidence, {
    authorityQualifier: binding
      ? evidence.nativeBrokerRoute
        ? JSON.stringify([binding.bindingId, accountKey])
        : binding.bindingId
      : accountKey,
  });
}

function StationCredentialBridge({ children }: { children: ReactNode }) {
  const {
    apiBase,
    activeConnection,
    markCredentialRequired,
    captureCredentialEvidence,
    isCredentialEvidenceCurrent,
    captureCredentialEvidenceForConnection,
    isConnectionCredentialEvidenceCurrent,
    recordAuthenticatedSuccess,
    credentialAuthorityGeneration,
  } = useConnections();
  const profile = usePlatformProfile();
  // Read by the health route resolver without re-registering it.
  const pinnedActive = useRef(false);
  pinnedActive.current = isPinnedConnection(activeConnection);
  const authorities = useRef(
    new Map<
      string,
      { connectionId: string; authorityKey: string; isCurrent: () => boolean }
    >(),
  ).current;

  useInsertionEffect(() => () => authorities.clear(), [authorities]);

  useEffect(() => {
    if (!profile.isTauri) return;
    return retireNativeRelayConnectionOwners;
  }, [profile.isTauri]);

  // Keep the shared SDK transport aligned above OnboardingGate. SDKAdapter
  // cannot do this while the gate is showing a blocking connection error.
  _setApiBase(apiBase);

  // Install the process-wide SDK boundary before any descendant layout effect
  // can start a connection-health probe. A parent layout effect runs after its
  // children's layout effects, which let the first native request escape to
  // raw fetch and terminal-stop on 401 even though the keyring was healthy.
  useInsertionEffect(() => {
    const evidenceIsCurrent = (evidence: RequestCredentialEvidence) =>
      evidence.leaseEpoch === undefined
        ? isCredentialEvidenceCurrent(evidence)
        : isConnectionCredentialEvidenceCurrent(evidence);
    const selectEvidence = (selector?: ClientRequestSelector) => {
      const scope = selector?.requestScope;
      const registered = scope && authorities.get(scope.authorityKey);
      if (registered) {
        if (!registered.isCurrent()) throw new StationRequestAuthorityError();
        const evidence = captureCredentialEvidenceForConnection(
          registered.connectionId,
        );
        if (
          !evidence ||
          evidence.origin !== scope.apiBase ||
          !selectorIsWithinBase(selector, evidence.origin)
        )
          throw new StationRequestAuthorityError();
        return evidence;
      }
      const evidence = captureCredentialEvidence();
      if (!scope) return evidence;
      if (!evidence) throw new StationRequestAuthorityError();
      const nativeBinding = profile.isTauri ? bindingFor(evidence) : null;
      const accountKey =
        evidence.brokerRoute && !profile.isTauri
          ? getBrowserRelayAccountScope(
              browserRelayAccountScopeKey({
                connectionId: evidence.connectionId,
                applicationOrigin: evidence.origin,
                route: evidence.brokerRoute,
                clientOrigin: window.location.origin,
              }),
            )?.scopeKey
          : evidence.nativeBrokerRoute && nativeBinding
            ? getNativeRelayAccountScope(
                nativeRelayAccountScopeKey({
                  connectionId: evidence.connectionId,
                  origin: evidence.origin,
                  route: evidence.nativeBrokerRoute,
                  bindingId: nativeBinding.bindingId,
                }),
              )?.scopeKey
            : undefined;
      const activeScope = hostRequestScope(evidence, nativeBinding, accountKey);
      if (
        (profile.isTauri && !nativeBinding) ||
        !selectorIsWithinBase(selector, evidence.origin) ||
        scope.apiBase !== activeScope.apiBase ||
        scope.authorityKey !== activeScope.authorityKey
      )
        throw new StationRequestAuthorityError();
      return evidence;
    };
    setClientRawEgressPolicyResolver((selector) => {
      const evidence = selectEvidence(selector);
      if (!evidence) return undefined;
      const registered =
        selector?.requestScope &&
        authorities.get(selector.requestScope.authorityKey);
      return {
        kind:
          evidence.nativeBrokerRoute ||
          (!profile.isTauri && evidence.brokerRoute)
            ? 'broker'
            : 'direct',
        apiBase: evidence.origin,
        connectionId: evidence.connectionId,
        activationEpoch: evidence.activationEpoch,
        ...(registered || !profile.isTauri
          ? {
              authorityKey: registered
                ? selector?.requestScope?.authorityKey
                : requestAuthorityScopeFromCredentialEvidence(evidence)
                    .authorityKey,
            }
          : {}),
        isCurrent: () =>
          evidenceIsCurrent(evidence) &&
          (!registered ||
            (registered.isCurrent() &&
              authorities.get(selector!.requestScope!.authorityKey) ===
                registered)),
      };
    });
    const resolveCredential = async (
      evidence: RequestCredentialEvidence | null,
      sourceIsCurrent: () => boolean = () => true,
    ): Promise<ClientCredential> => {
      const requestIsCurrent = () =>
        Boolean(evidence && evidenceIsCurrent(evidence) && sourceIsCurrent());
      // The resolver body runs when a request is ABOUT TO BE ISSUED, so this
      // ONE live read is the connection, address, credential and generation
      // that request is actually authenticated against. `activeConnection` and
      // `apiBase` are render captures and are the wrong subject for a result
      // that arrives later — and mixing a live credential with a rendered
      // address would leave a window, between a synchronous connection switch
      // and React committing it, where one connection's credential is sent to
      // another's origin.
      const credential = profile.isTauri ? undefined : evidence?.credential;
      const browserRoute =
        !profile.isTauri && evidence?.brokerRoute
          ? captureBrowserRelayRoute(
              evidence.connectionId,
              evidence.origin,
              evidence.brokerRoute,
            )
          : null;
      const nativeBinding =
        profile.isTauri && evidence ? bindingFor(evidence) : null;
      const nativeBindingIsCurrent = () =>
        Boolean(
          evidence &&
            nativeBinding &&
            bindingFor(evidence)?.bindingId === nativeBinding.bindingId,
        );
      let relayCredential: ClientCredential | undefined;
      if (profile.isTauri && evidence?.nativeBrokerRoute) {
        if (!nativeBinding || !requestIsCurrent())
          throw new Error('native_relay_binding_required');
        const { prepareNativeRelayConnectionOwner } = await import(
          '../platform/native/nativeRelayConnectionOwner'
        );
        const owner = await prepareNativeRelayConnectionOwner({
          connectionId: evidence.connectionId,
          origin: evidence.origin,
          route: evidence.nativeBrokerRoute,
          bindingId: nativeBinding.bindingId,
          selectionIsCurrent: () =>
            requestIsCurrent() && nativeBindingIsCurrent(),
        });
        relayCredential = owner.credential();
      }
      if (!profile.isTauri && evidence?.brokerRoute && browserRoute) {
        const { createBrowserRelayApplicationCredential } = await import(
          '../lib/browserRelayApplicationAuthority'
        );
        relayCredential = await createBrowserRelayApplicationCredential({
          connectionId: evidence.connectionId,
          applicationOrigin: evidence.origin,
          route: evidence.brokerRoute,
          transport: browserRoute.transport,
          routeIsCurrent: () =>
            requestIsCurrent() && Boolean(browserRoute.isCurrent()),
        });
      }
      const requestAuthority = evidence
        ? !profile.isTauri || nativeBinding
          ? {
              ...hostRequestScope(
                evidence,
                nativeBinding,
                relayCredential?.requestAuthority?.authorityKey,
              ),
              isCurrent: () =>
                requestIsCurrent() &&
                (!profile.isTauri || nativeBindingIsCurrent()) &&
                (relayCredential?.requestAuthority?.isCurrent() ?? true),
            }
          : undefined
        : undefined;
      if (
        evidence?.leaseEpoch !== undefined &&
        (!requestAuthority?.isCurrent() ||
          (evidence.brokerRoute &&
            (!browserRoute || !relayCredential?.requestAuthority)))
      )
        throw new StationRequestAuthorityError();
      return {
        credential,
        origin: evidence?.origin ?? apiBase,
        // The host-supplied `managed-loopback` connection and every saved
        // desktop connection use native authenticated transport so bearer
        // credentials remain host-owned.
        ...(profile.isTauri
          ? {
              transport: evidence?.nativeBrokerRoute
                ? (relayCredential?.transport ??
                  (async () => {
                    throw new Error('native_relay_binding_required');
                  }))
                : nativeBinding
                  ? nativeTransportForBinding(nativeBinding.bindingId)
                  : lazyNativeAuthenticatedTransport,
              ...(evidence?.nativeBrokerRoute
                ? {
                    mutationAllowed: () => false,
                    onAccountUnauthorized:
                      relayCredential?.onAccountUnauthorized,
                  }
                : {}),
            }
          : {}),
        ...(!profile.isTauri && evidence?.brokerRoute
          ? {
              // A missing or retired route must refuse at the SDK boundary.
              // Omitting transport here would silently use direct HTTP.
              ...(relayCredential ? relayCredential : {}),
              ...(evidence.leaseEpoch !== undefined
                ? { mutationAllowed: () => false }
                : {}),
              transport:
                relayCredential?.transport ??
                (async () => {
                  throw new Error(
                    'Approved Device and account continuation authority is required for this Station route.',
                  );
                }),
              transportBindingIsCurrent: () =>
                requestIsCurrent() &&
                Boolean(browserRoute?.isCurrent()) &&
                (relayCredential?.transportBindingIsCurrent?.() ?? true),
            }
          : {}),
        ...(requestAuthority ? { requestAuthority } : {}),
        ...(profile.isTauri && nativeBinding
          ? { transportBindingIsCurrent: nativeBindingIsCurrent }
          : {}),
        // Reported against the evidence captured ABOVE, at request issue —
        // the SDK no longer re-resolves at response time. Without that, a 401
        // from a request that left before a pairing completed came back bound
        // to the NEW credential and deleted it; for a device session both
        // values are `undefined`, so only the generation can tell them apart.
        // Returns the transition so the SDK can resolve the response after it
        // (archive#3601/archive#3602). On a page with Web Locks the store
        // applies this inside a lock callback; without the hand-back, code
        // that awaited the request could read the state the 401 replaced.
        onUnauthorized: () =>
          evidence
            ? evidence.brokerRoute || evidence.nativeBrokerRoute
              ? relayCredential?.onUnauthorized?.()
              : markCredentialRequired(
                  evidence.connectionId,
                  evidence.credential,
                  evidence.generation,
                )
            : undefined,
        onAccessUnsettled: () => {
          if (evidence) raiseAccessDoubt(evidence.connectionId);
        },
        // A browser's own account session ended. Its approval still stands, so
        // the cover asks the Station and leads to sign-in. Relay routes bring
        // their own handler above.
        ...(!profile.isTauri && evidence && !evidence.brokerRoute
          ? {
              onAccountUnauthorized: () =>
                raiseAccessDoubt(evidence.connectionId, 'account'),
              // Only here does the browser add the account by itself, whoever
              // it is by then.
              ...(new URL(evidence.origin).origin === window.location.origin
                ? { writtenFor: confirmedPerson(evidence.connectionId) }
                : {}),
            }
          : {}),
        // A previous request's failure is evidence, not a local authority to
        // reject a new write. Let the Station answer the attempt; an accepted
        // authenticated response then retires that stale evidence — BOTH
        // halves of it: `lastError`, and the `credentialState: 'required'`
        // that `onUnauthorized` above set and that actually renders the
        // "Request access to reconnect" banner.
        //
        // The acceptance is reported with the generation captured above and
        // the URL the Station actually accepted, and the store drops it if
        // either has been overtaken — a slow 2xx cannot erase a 401 recorded
        // after it left, and a 2xx from an address the connection no longer
        // points at cannot recover the new one. The staleness question itself
        // is answered inside the store from CURRENT state, so reading a
        // render-captured `activeConnection.lastError` here (which would skip
        // the recovery whenever the failure was recorded after this closure
        // was installed — the normal cold-boot ordering) is not needed either.
        onAuthenticated: (url) =>
          evidence && !evidence.brokerRoute && !evidence.nativeBrokerRoute
            ? recordAuthenticatedSuccess(
                evidence.connectionId,
                url,
                evidence.generation,
              )
            : undefined,
      };
    };
    setClientCredentialResolver(async (selector) => {
      const evidence = selectEvidence(selector);
      const registered =
        selector?.requestScope &&
        authorities.get(selector.requestScope.authorityKey);
      const credential = await resolveCredential(
        evidence,
        registered?.isCurrent,
      );
      if (!registered) return credential;
      const authority = credential.requestAuthority;
      const registrationIsCurrent = () =>
        authorities.get(selector!.requestScope!.authorityKey) === registered &&
        registered.isCurrent();
      if (
        !authority ||
        authority.authorityKey !== registered.authorityKey ||
        !registrationIsCurrent()
      )
        throw new StationRequestAuthorityError();
      return {
        ...credential,
        requestAuthority: {
          ...authority,
          authorityKey: selector!.requestScope!.authorityKey,
          isCurrent: () => registrationIsCurrent() && authority.isCurrent(),
        },
      };
    });
    const uninstallCapture = installStationConnectionAuthorityCapture(
      async (connectionId, sourceIsCurrent) => {
        if (!sourceIsCurrent()) throw new StationRequestAuthorityError();
        const credential = await resolveCredential(
          captureCredentialEvidenceForConnection(connectionId),
          sourceIsCurrent,
        );
        const authority = credential.requestAuthority;
        if (!authority?.isCurrent() || !sourceIsCurrent())
          throw new StationRequestAuthorityError();
        // A new source registry must not revive an old reader of the same
        // profile by retaining its credential authority under the same key.
        const authorityKey = JSON.stringify([
          authority.authorityKey,
          randomCorrelationId(),
        ]);
        const registered = {
          connectionId,
          authorityKey: authority.authorityKey,
          isCurrent: () => sourceIsCurrent() && authority.isCurrent(),
        };
        authorities.set(authorityKey, registered);
        return {
          requestScope: {
            apiBase: authority.apiBase,
            authorityKey,
          },
          mutationAllowed: credential.mutationAllowed?.() ?? true,
          isCurrent: () =>
            authorities.get(authorityKey) === registered &&
            registered.isCurrent(),
          release: () => {
            if (authorities.get(authorityKey) === registered)
              authorities.delete(authorityKey);
          },
        };
      },
    );
    setNativePairingExchangeTransport(
      profile.isTauri ? lazyNativePairingExchangeTransport : undefined,
    );
    return () => {
      uninstallCapture();
      setClientCredentialResolver(undefined);
      setClientRawEgressPolicyResolver(undefined);
      setNativePairingExchangeTransport(undefined);
    };
  }, [
    apiBase,
    captureCredentialEvidence,
    isCredentialEvidenceCurrent,
    captureCredentialEvidenceForConnection,
    isConnectionCredentialEvidenceCurrent,
    authorities,
    markCredentialRequired,
    profile.isTauri,
    recordAuthenticatedSuccess,
  ]);

  useInsertionEffect(() => {
    setStationHealthRouteResolver(
      async (origin, brokerRoute, authenticated) => {
        const evidence = captureCredentialEvidence();
        if (profile.isTauri) {
          if (!evidence) return { kind: 'reject' };
          if (!evidence.nativeBrokerRoute) {
            if (brokerRoute) return { kind: 'reject' };
            const binding = bindingFor(evidence, origin);
            if (!binding) return { kind: 'reject' };
            if (origin === evidence.origin) {
              // #6019: the webview cannot trust the pinned local listener,
              // so its public handshake is read by the native shell.
              if (!pinnedActive.current) return null;
              const { nativePublicHandshakeTransport } = await import(
                '../platform/native/publicHandshakeTransport'
              );
              const isCurrent = () =>
                isCredentialEvidenceCurrent(evidence) &&
                bindingFor(evidence)?.bindingId === binding.bindingId;
              return {
                kind: 'native-direct',
                isCurrent,
                handshakeTransport: nativePublicHandshakeTransport,
                identityTransport: (
                  input: Parameters<typeof fetch>[0],
                  init?: RequestInit,
                ) =>
                  nativeTransportForBinding(binding.bindingId)(input, {
                    ...init,
                    authorityGuard: () => {
                      if (!isCurrent())
                        throw new StationRequestAuthorityError();
                    },
                  } as RequestInit),
              };
            }
            const isCurrent = () =>
              isCredentialEvidenceCurrent(evidence) &&
              bindingFor(evidence, origin)?.bindingId === binding.bindingId;
            return {
              kind: 'native-direct',
              isCurrent,
              identityTransport: (
                input: Parameters<typeof fetch>[0],
                init?: RequestInit,
              ) =>
                nativeTransportForBinding(binding.bindingId)(input, {
                  ...init,
                  authorityGuard: () => {
                    if (!isCurrent()) throw new StationRequestAuthorityError();
                  },
                } as RequestInit),
            };
          }
          if (brokerRoute || origin !== evidence.origin)
            return { kind: 'reject' };
          const binding = bindingFor(evidence);
          if (!binding) return { kind: 'reject' };
          const { prepareNativeRelayConnectionOwner } = await import(
            '../platform/native/nativeRelayConnectionOwner'
          );
          const owner = await prepareNativeRelayConnectionOwner({
            connectionId: evidence.connectionId,
            origin: evidence.origin,
            route: evidence.nativeBrokerRoute,
            bindingId: binding.bindingId,
            selectionIsCurrent: () =>
              isCredentialEvidenceCurrent(evidence) &&
              bindingFor(evidence)?.bindingId === binding.bindingId,
          });
          return {
            kind: 'native-relay',
            transport: owner.application.fetch,
            identityTransport: owner.credential().transport,
            isCurrent: owner.application.isCurrent,
          };
        }
        if (
          brokerRoute &&
          (!evidence?.brokerRoute ||
            JSON.stringify(evidence.brokerRoute) !==
              JSON.stringify(brokerRoute))
        )
          return { kind: 'reject' };
        if (!evidence?.brokerRoute) return null;
        if (origin !== evidence.origin) return { kind: 'reject' };
        const binding = captureBrowserRelayRoute(
          evidence.connectionId,
          evidence.origin,
          evidence.brokerRoute,
        );
        if (!binding) return { kind: 'reject' };
        if (!authenticated)
          return {
            kind: 'relay',
            ...binding,
            clientOrigin: evidence.brokerRoute.scope.browserOrigin,
          };
        const { createBrowserRelayApplicationCredential } = await import(
          '../lib/browserRelayApplicationAuthority'
        );
        const authority = await createBrowserRelayApplicationCredential({
          connectionId: evidence.connectionId,
          applicationOrigin: evidence.origin,
          route: evidence.brokerRoute,
          transport: binding.transport,
          routeIsCurrent: () =>
            isCredentialEvidenceCurrent(evidence) &&
            Boolean(binding.isCurrent()),
        });
        return {
          kind: 'relay',
          ...binding,
          clientOrigin: evidence.brokerRoute.scope.browserOrigin,
          identityTransport: authority.transport,
        };
      },
    );
    return () => setStationHealthRouteResolver(undefined);
  }, [captureCredentialEvidence, isCredentialEvidenceCurrent, profile.isTauri]);

  // archive#1094 (closing the SSE-stream half of the hot-loop-on-401 fix):
  // wake every `fetchSSE` stream currently blocked on a terminal auth
  // failure once the SAME connection's credential regains authority —
  // mirrors `@kontourai/station-connect`'s `useConnectionStatus` equivalent
  // wake for the health-poll path (already shipped).
  // Keyed on the connection id too, so switching to a different connection (a
  // legitimately different credential) does not spuriously fire this.
  //
  // archive#3602: this used to compare the saved credential VALUE, which a
  // browser device session never changes — `undefined` before pairing and
  // `undefined` after — so a terminally parked stream stayed parked through
  // the re-pairing that was supposed to release it. The authority generation
  // counts the connection GAINING a credential able to authenticate it, which
  // is the fact a parked stream is waiting for; it is also why this no longer
  // excludes native shells, where the value is host-owned and never readable
  // here at all (`commitVerifiedPairing` already notifies for its own path,
  // and a duplicate wake only re-runs a stream that is genuinely blocked).
  const connectionId = activeConnection?.id;
  const authority = connectionId
    ? credentialAuthorityGeneration(connectionId)
    : 0;
  const previousAuthorityRef = useRef<{
    connectionId: string | undefined;
    authority: number;
  }>({ connectionId, authority });
  useEffect(() => {
    const previous = previousAuthorityRef.current;
    previousAuthorityRef.current = { connectionId, authority };
    if (
      previous.connectionId === connectionId &&
      previous.authority !== authority
    ) {
      notifyCredentialChanged(apiBase);
    }
  }, [connectionId, authority, apiBase]);

  return children;
}

export function useApiBase() {
  const {
    apiBase,
    setApiBase,
    resetToDefault,
    isCustom,
    activeConnection,
    credentialProvider,
    markCredentialRequired,
  } = useConnections();
  return {
    apiBase,
    connectionId: activeConnection?.id,
    /**
     * The selected Station is reached through the pinned local listener
     * (#6019), which the webview can neither trust nor reach itself.
     */
    pinnedConnection: isPinnedConnection(activeConnection),
    setApiBase,
    resetToDefault,
    isCustom,
    credentialState: activeConnection?.credentialState,
    credentialProvider,
    markCredentialRequired: (rejectedCredential?: string) => {
      if (activeConnection) {
        markCredentialRequired(activeConnection.id, rejectedCredential);
      }
    },
  };
}

/**
 * Captures the authority that owns a host request at render time. Consumers
 * must retain this capture for the lifetime of the work they start: resolving
 * a fresh connection in a late callback could otherwise let an old stream
 * mutate the new connection's cache.
 */
export function useHostRequestAuthorityScope() {
  const {
    captureCredentialEvidence,
    captureRequestAuthority = captureCredentialEvidence,
    isCredentialEvidenceCurrent,
  } = useConnections();
  const profile = usePlatformProfile();
  const evidence = captureRequestAuthority();
  const relayScopeKey =
    !profile.isTauri && evidence?.brokerRoute
      ? browserRelayAccountScopeKey({
          connectionId: evidence.connectionId,
          applicationOrigin: evidence.origin,
          route: evidence.brokerRoute,
          clientOrigin: window.location.origin,
        })
      : null;
  const relayAccountScope = useSyncExternalStore(
    subscribeBrowserRelayAccountScope,
    () => getBrowserRelayAccountScope(relayScopeKey),
    () => null,
  );
  const nativeBinding =
    profile.isTauri && evidence ? bindingFor(evidence) : null;

  const nativeRelayScopeKey =
    evidence?.nativeBrokerRoute && nativeBinding
      ? nativeRelayAccountScopeKey({
          connectionId: evidence.connectionId,
          origin: evidence.origin,
          route: evidence.nativeBrokerRoute,
          bindingId: nativeBinding.bindingId,
        })
      : null;
  const nativeRelayAccountScope = useSyncExternalStore(
    subscribeNativeRelayAccountScope,
    () => getNativeRelayAccountScope(nativeRelayScopeKey),
    () => null,
  );
  const nativeRelayAccountReady = !!nativeRelayAccountScope?.account;
  const nativeRelayAccountAuthority = nativeRelayAccountScope?.scopeKey;

  // `captureRequestAuthority` and the native repository intentionally
  // return snapshots.  Their object identities are therefore not an authority
  // change: using them as memo dependencies would replace every subscriber on
  // each ordinary render.  Retain the lexical snapshot until one of its
  // public authority facts changes, so late work remains bound to the
  // authority it captured rather than adopting a newer one.
  const authorityApiBase = evidence?.origin;
  const connectionId = evidence?.connectionId;
  const activationEpoch = evidence?.activationEpoch;
  const authorityGeneration = evidence?.authorityGeneration;
  const credentialState = evidence?.credentialState;
  const nativeBindingId = nativeBinding?.bindingId;
  const relayAccountScopeKey = relayAccountScope?.scopeKey;
  const relayAccountScopeVersion = relayAccountScope?.version;
  const relayAccountScopeReady = relayAccountScope?.state === 'ready';

  // biome-ignore lint/correctness/useExhaustiveDependencies: snapshot allocation is intentionally excluded; this hook's authority identity is the primitive tuple below.
  return useMemo(() => {
    if (
      !evidence ||
      (profile.isTauri && !nativeBinding) ||
      (evidence.brokerRoute && !relayAccountScopeReady) ||
      (evidence.nativeBrokerRoute && !nativeRelayAccountReady)
    )
      return undefined;
    const scope: ReturnType<
      typeof requestAuthorityScopeFromCredentialEvidence
    > & {
      isCurrent: () => boolean;
      /**
       * Whether requests in this scope must carry the SDK-owned credential:
       * a native shell's host transport, or a browser's encrypted relay
       * route. A browser talking to its own Station directly is authenticated
       * by that Station's session cookie instead, which the server enforces
       * (#2598). Absent means required.
       */
      requiresEnrolledCredential?: boolean;
      /** Non-secret reload partition; restored drafts still require live admission. */
      draftRecoveryKey?: string;
    } = {
      requiresEnrolledCredential:
        profile.isTauri || Boolean(evidence.brokerRoute),
      ...hostRequestScope(
        evidence,
        nativeBinding,
        nativeBinding ? nativeRelayAccountAuthority : relayAccountScopeKey,
      ),
      draftRecoveryKey: JSON.stringify([
        evidence.connectionId,
        evidence.origin,
        evidence.authorityGeneration,
        evidence.credentialState,
        nativeBinding?.bindingId ?? null,
        relayAccountScopeKey ?? nativeRelayAccountAuthority ?? null,
      ]),
      isCurrent: () =>
        isCredentialEvidenceCurrent(evidence) &&
        (!evidence.brokerRoute ||
          (relayAccountScopeReady &&
            getBrowserRelayAccountScope(relayScopeKey) ===
              relayAccountScope)) &&
        (!evidence.nativeBrokerRoute ||
          (getNativeRelayAccountScope(nativeRelayScopeKey) ===
            nativeRelayAccountScope &&
            captureNativeRelayConnectionOwner(
              nativeRelayScopeKey,
            )?.account() === nativeRelayAccountScope?.account)) &&
        (!profile.isTauri ||
          bindingFor(evidence)?.bindingId === nativeBinding?.bindingId),
    };
    return scope;
  }, [
    activationEpoch,
    authorityApiBase,
    authorityGeneration,
    connectionId,
    credentialState,
    nativeBindingId,
    nativeRelayAccountReady,
    nativeRelayAccountAuthority,
    nativeRelayScopeKey,
    relayAccountScopeKey,
    relayAccountScopeReady,
    relayAccountScopeVersion,
    profile.isTauri,
    relayScopeKey,
  ]);
}

/** Sign-in UI uses the same selected host owner as SDK requests; no endpoint or bearer is accepted here. */
export function useNativeRelayAccountSession() {
  const { captureCredentialEvidence, isCredentialEvidenceCurrent } =
    useConnections();
  const selectedOwner = async () => {
    const evidence = captureCredentialEvidence();
    if (!evidence?.nativeBrokerRoute)
      throw new Error('native_relay_selection_required');
    const binding = bindingFor(evidence);
    if (!binding) throw new Error('native_relay_binding_required');
    const { prepareNativeRelayConnectionOwner } = await import(
      '../platform/native/nativeRelayConnectionOwner'
    );
    return prepareNativeRelayConnectionOwner({
      connectionId: evidence.connectionId,
      origin: evidence.origin,
      route: evidence.nativeBrokerRoute,
      bindingId: binding.bindingId,
      selectionIsCurrent: () =>
        isCredentialEvidenceCurrent(evidence) &&
        bindingFor(evidence)?.bindingId === binding.bindingId,
    });
  };
  return {
    login: async (credentials: { username: string; password: string }) =>
      (await selectedOwner()).login(credentials),
    acceptInvitation: async (token: string) =>
      (await selectedOwner()).acceptInvitation(token),
    logout: async () => (await selectedOwner()).logout(),
    retireAccount: async () => (await selectedOwner()).retireAccount(),
  };
}
