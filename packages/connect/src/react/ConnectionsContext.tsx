import type { StationProfileCredentialRef } from '@kontourai/station-contracts';
import type { StationRoute } from '@kontourai/station-contracts/station-routes';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { ConnectionStore } from '../core/ConnectionStore';
import { defaultCredentialStorage, defaultStorage } from '../core/storage';
import type {
  ConnectionCredentialProvider,
  InjectedConnection,
  SavedConnection,
  SavedStationEdit,
  SavedStationRemoval,
  StationHandshakeIdentity,
  StorageAdapter,
} from '../core/types';

const FALLBACK_URL =
  typeof window !== 'undefined'
    ? window.location.origin
    : 'http://localhost:3141';
const LEGACY_KEY = 'project-station-api-base';
const DEFAULT_STORAGE_KEY = 'station-connect-connections';
export const DEFAULT_CONNECTION_CREDENTIAL_KEY = `${DEFAULT_STORAGE_KEY}-credentials`;

/**
 * Inline fallback native-shell detector (station#1286). `packages/connect` is
 * platform-blind by design, so hosts are expected to pass `nativeShell`
 * explicitly (e.g. `src-ui`'s `ApiBaseProvider` passes `PlatformProfile.isTauri`,
 * which already awaits a capability report). This mirrors
 * `src-ui/src/platform/native/index.ts`'s `hasTauriRuntime()` so a caller that
 * omits the prop (tests, out-of-tree hosts) still gets the correct answer from
 * Tauri's official runtime marker rather than silently defaulting to `false`.
 */
function detectNativeShell(): boolean {
  return (
    typeof window !== 'undefined' &&
    // ES2020-safe (this package targets ES2020; `Object.hasOwn` is ES2022 and
    // breaks `build:connect` -> the desktop/Android bundles). This also avoids
    // invoking a potentially replaced prototype builtin on the host object.
    Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__') !== undefined
  );
}

interface ConnectionsContextType {
  connections: SavedConnection[];
  activeConnection: SavedConnection | null;
  /** Active URL — backward-compat alias for activeConnection.url */
  apiBase: string;
  /**
   * True when the page itself is served by a native shell (e.g. Tauri's
   * `tauri://localhost`) rather than a real web origin — station#1286. Used
   * by `useConnectionStatus` to classify `clientProtocol` as `'native:'`
   * instead of asserting `'https:'` from a non-`http:` window protocol.
   */
  nativeShell: boolean;
  addConnection: (name: string, url: string) => SavedConnection;
  addBrokerRoute: (input: {
    name: string;
    applicationOrigin: string;
    brokerRoute: NonNullable<SavedConnection['brokerRoute']>;
  }) => SavedConnection;
  removeConnection: (id: string) => void;
  updateConnection: (
    id: string,
    changes: Partial<Pick<SavedConnection, 'name' | 'url' | 'sshForward'>>,
  ) => void;
  reconcileHandshake: (
    id: string,
    handshake: StationHandshakeIdentity,
  ) => SavedConnection | null;
  commitVerifiedPairing?: (input: {
    connectionId: string;
    name: string;
    endpoint: string;
    handshake: StationHandshakeIdentity;
    clientInstanceId: string;
    credential?: string;
    credentialHandle?: string;
    nextCredentialRef?: StationProfileCredentialRef;
  }) => Promise<string | undefined>;
  /** Explicit host action that promotes one shared Station to the CLI default. */
  makeDefaultProfile?: (connectionId: string) => Promise<void>;
  updateSharedProfile?: (input: SavedStationEdit) => Promise<void>;
  /** Host-owned removal of a shared saved Station from this device. */
  removeSharedProfile?: (input: SavedStationRemoval) => Promise<void>;
  /** Whether the station CLI on this device reads the same saved Stations. */
  sharedProfilesVisibleToCli?: boolean;
  /**
   * Forgets a saved Station on this device, through the host for a shared
   * profile. Rejects when the host cannot forget it here.
   */
  forgetConnection: (id: string) => Promise<void>;
  /**
   * Whether `forgetConnection` can succeed here: not the host-supplied
   * Station, not a native relay route, and a shared profile only with a host
   * that can forget it.
   */
  canForgetConnection: (id: string) => boolean;
  restoreTabCredential: ConnectionStore['restoreTabCredential'];
  setCredential: (id: string, credential: string) => void;
  markDeviceSession: (id: string) => void;
  removeCredential: (id: string) => void;
  /**
   * Records that a credential was rejected. Returns the transition when the
   * page serializes store writes across documents (Web Locks), so a caller
   * that must not resolve before the state it reports — the SDK's response
   * boundary — can await it. Synchronous hosts return nothing, because the
   * transition has already happened by the time this returns.
   */
  markCredentialRequired: (
    id: string,
    rejectedCredential?: string,
    generation?: number,
  ) => void | Promise<void>;
  getConnectionCredential: (id: string) => string | undefined;
  /**
   * How many times this connection has GAINED a credential able to
   * authenticate it (see `ConnectionStore.credentialAuthorityGeneration`).
   * Consumers that park a probe on a terminal auth failure watch THIS rather
   * than the credential value: a browser device session is `undefined` before
   * and after pairing, so a value comparison never sees re-pairing happen.
   */
  credentialAuthorityGeneration: (id: string) => number;
  commitEndpointCandidate: (id: string) => SavedConnection | null;
  failEndpointCandidate: (id: string) => void;
  /**
   * An address answered. It changes which one is in use only for a search that
   * began at `searchedFrom`, while that is still the one in use.
   */
  recordEndpointSuccess: (
    id: string,
    url: string,
    at?: number,
    bootId?: string,
    searchedFrom?: string,
  ) => void;
  recordBrokerRouteSuccess: (id: string, at?: number, bootId?: string) => void;
  /**
   * Everything a request must be judged against, read from the LIVE store in
   * ONE call at the moment the request is about to be issued: which connection
   * it belongs to, which credential generation it is authenticated against,
   * the credential itself, and the address it is going to.
   *
   * Atomic on purpose. Combining a live connection with a render-captured
   * `apiBase` leaves a window — between a synchronous connection switch and
   * React committing the new context — in which the NEW connection's
   * credential is attached to a request for the OLD connection's origin. The
   * store's origin check stops that from causing a false recovery, but it
   * cannot un-send the credential.
   */
  captureCredentialEvidence: () => RequestCredentialEvidence | null;
  /** Public scope for render-time keys. Only dispatch needs the credential. */
  captureRequestAuthority: () => RequestAuthorityEvidence | null;
  captureCredentialEvidenceForConnection: (
    id: string,
  ) => RequestCredentialEvidence | null;
  isConnectionCredentialEvidenceCurrent: (
    evidence: RequestCredentialEvidence,
  ) => boolean;
  /** Checks a prior evidence record against the live store, never React state. */
  isCredentialEvidenceCurrent: (evidence: RequestAuthorityEvidence) => boolean;
  /**
   * Retires the stale evidence a rejected credential left behind, from an
   * accepted AUTHENTICATED response. `generation` and `url` must be the ones
   * captured when the request STARTED (see `captureCredentialEvidence`); the
   * store drops the acceptance if either has been overtaken. It is a no-op
   * when there is nothing stale, so a caller may fire it per accepted request.
   */
  recordAuthenticatedSuccess: (
    id: string,
    url: string,
    generation: number,
    at?: number,
  ) => void | Promise<void>;
  recordEndpointFailure: (
    id: string,
    reason: NonNullable<SavedConnection['lastError']>['reason'],
    at?: number,
    detail?: string,
  ) => void;
  selectEndpoint: (id: string, endpointId: string) => SavedConnection | null;
  /**
   * Station routes (docs/design/station-routes.md). Optional so hosts and
   * fixtures that predate routes keep compiling; absent means "not offered".
   */
  applyAdvertisedRoutes?: (
    id: string,
    environmentId: string,
    routes: readonly StationRoute[],
  ) => boolean;
  addRoute?: (id: string, address: string) => boolean;
  removeRoute?: (id: string, endpointId: string) => boolean;
  credentialProvider: ConnectionCredentialProvider;
  /**
   * Selects a connection after any host-owned credential projection has
   * completed. Native hosts use this to make a transient profile choice
   * available to the credential provider before callers start a health probe.
   */
  setActiveConnection: (id: string) => Promise<void>;
  /** Capture the current selection intent before an unrelated async operation. */
  captureSelectionIntent: () => number;
  /** Reconnect only if no newer selection has started in the meantime. */
  reconnectActiveIfSelectionCurrent: (
    id: string,
    selectionIntent: number,
  ) => Promise<boolean>;
  /** Convenience: upsert a connection by URL and activate it */
  setApiBase: (url: string) => void;
  resetToDefault: () => void;
  isCustom: boolean;
}

/** One atomic live read of what a request is being issued against. */
export interface RequestCredentialEvidence {
  connectionId: string;
  /** Present only for a profile lease, which survives active selection changes. */
  leaseEpoch?: string;
  /** Runtime-local selection epoch; distinct from credential authority gains. */
  activationEpoch: string;
  generation: number;
  authorityGeneration: number;
  credentialState: SavedConnection['credentialState'];
  credential: string | undefined;
  origin: string;
  /** Secret-free route identity. The grant itself is held by host custody. */
  brokerRoute?: NonNullable<SavedConnection['brokerRoute']>;
  nativeBrokerRoute?: NonNullable<SavedConnection['nativeBrokerRoute']>;
}

type RequestAuthorityEvidence = Omit<
  RequestCredentialEvidence,
  'generation' | 'credential'
>;

const ConnectionsContext = createContext<ConnectionsContextType | undefined>(
  undefined,
);

function makeDefaultStore(
  defaultUrl: string,
  seedDefault: boolean,
  credentialStorage: StorageAdapter = defaultCredentialStorage,
  storage: StorageAdapter = defaultStorage,
): ConnectionStore {
  const legacyCredentials = defaultStorage.get(
    DEFAULT_CONNECTION_CREDENTIAL_KEY,
  );
  if (storage === defaultStorage && legacyCredentials) {
    if (!credentialStorage.get(DEFAULT_CONNECTION_CREDENTIAL_KEY)) {
      credentialStorage.set(
        DEFAULT_CONNECTION_CREDENTIAL_KEY,
        legacyCredentials,
      );
    }
    defaultStorage.remove(DEFAULT_CONNECTION_CREDENTIAL_KEY);
  }
  const store = new ConnectionStore({
    storage,
    credentialStorage,
    storageKey: DEFAULT_STORAGE_KEY,
  });

  // Migrate legacy single-URL key (kept even when default seeding is off).
  store.migrate(LEGACY_KEY);

  // Origin default seeding is suppressed on hosts that inject their own base
  // (e.g. the desktop bundled server), but legacy migration above still runs.
  if (!seedDefault) return store;

  // A stored list this build cannot parse reads as empty. Seeding it would
  // replace the stored value; `apiBase` falls back to `defaultUrl` without it.
  if (store.hasUnreadableStoredList()) return store;

  // Ensure there is always at least one (default) connection
  if (store.getAll().length === 0) {
    const connection = store.add('Default', defaultUrl);
    store.setSelectedEndpointKind(connection.id, 'same-origin');
  } else {
    // Sync the "Default" connection URL when the server port changes at runtime
    const def = store.getAll().find((c) => c.name === 'Default');
    if (def && def.url !== defaultUrl) {
      store.update(def.id, { url: defaultUrl });
    }
    const sameOrigin = store
      .getAll()
      .find((connection) =>
        connection.endpoints.some((endpoint) => endpoint.url === defaultUrl),
      );
    if (sameOrigin) store.setSelectedEndpointKind(sameOrigin.id, 'same-origin');
  }

  return store;
}

// Module-level singleton; created lazily so that the consuming app can pass
// defaultUrl via the provider before any store reads happen.
let _sharedStore: ConnectionStore | null = null;

export function ConnectionsProvider({
  children,
  store,
  defaultUrl = FALLBACK_URL,
  seedDefault = true,
  injectedConnection = null,
  credentialStorage,
  connectionStorage,
  connectionStorageRevision,
  commitVerifiedPairing,
  makeDefaultProfile,
  updateSharedProfile,
  removeSharedProfile,
  canRemoveSharedProfile,
  sharedProfilesVisibleToCli,
  prepareActiveConnection,
  retirePreparedConnection,
  nativeShell,
  onActiveConnectionSelected,
}: {
  children: React.ReactNode;
  store?: ConnectionStore;
  /**
   * Where pairing credentials are kept. Defaults to the web vault
   * (sessionStorage); native shells pass a persistent one, or the credential
   * is discarded on every app launch and the user re-pairs each time.
   */
  credentialStorage?: StorageAdapter;
  /**
   * Native-host-owned saved Station metadata. Desktop injects a hydrated
   * adapter for the shared file; web keeps device-local browser storage.
   */
  connectionStorage?: StorageAdapter;
  /**
   * Monotonically changes when a host-owned storage adapter has accepted an
   * external update. This republishes the existing ConnectionStore without
   * remounting its children.
   */
  connectionStorageRevision?: number;
  /** Host-owned atomic persistence for a verified native pairing. */
  commitVerifiedPairing?: ConnectionsContextType['commitVerifiedPairing'];
  /** Host-owned explicit shared-default mutation. Never called by selection. */
  makeDefaultProfile?: ConnectionsContextType['makeDefaultProfile'];
  updateSharedProfile?: ConnectionsContextType['updateSharedProfile'];
  removeSharedProfile?: ConnectionsContextType['removeSharedProfile'];
  /** Whether the host would accept removing this shared saved Station. */
  canRemoveSharedProfile?: (connectionId: string) => boolean;
  sharedProfilesVisibleToCli?: boolean;
  /**
   * Called synchronously when a selection made through this provider
   * (`setActiveConnection`, `setApiBase`, `resetToDefault`) commits a
   * different active connection, before the selecting caller resumes. Not
   * called for changes the store derives on its own (an injected host
   * connection appearing or going, a removal, another tab's selection), so a
   * host can tell a person's switch from the connection settling.
   */
  onActiveConnectionSelected?: (selection: {
    previousId: string | null;
    id: string;
  }) => void;
  /**
   * Optional host-owned preparation for a transient active-connection choice.
   * It must not persist a CLI/shared default. The provider awaits it before
   * publishing the active connection to callers that may immediately probe.
   */
  prepareActiveConnection?: (
    connectionId: string,
    connection: SavedConnection | undefined,
    selectionEpoch: number,
    isSelectionCurrent: () => boolean,
  ) => Promise<void>;
  retirePreparedConnection?: (
    connectionId: string,
    selectionEpoch?: number,
  ) => void;
  /** Default URL for the initial connection when no persisted data exists */
  defaultUrl?: string;
  /**
   * When false, origin default seeding is skipped (legacy migration still
   * runs). Hosts that inject their own base pass false. Default true.
   */
  seedDefault?: boolean;
  /**
   * Host-supplied, never-persisted connection (bundled-server loopback or CLI
   * base). Composed into the connection list and resolved as active when no
   * saved connection is explicitly active.
   */
  injectedConnection?: InjectedConnection | null;
  /**
   * Explicit native-shell signal (station#1286) — e.g. `src-ui` passes
   * `PlatformProfile.isTauri`. Optional so this platform-blind package still
   * works for a caller that doesn't have a resolved platform profile handy
   * (tests, out-of-tree hosts); falls back to an inline Tauri-runtime-marker
   * check in that case, mirroring `src-ui/src/platform/native/index.ts`.
   */
  nativeShell?: boolean;
}) {
  if (!store) {
    if (!_sharedStore) {
      _sharedStore = makeDefaultStore(
        defaultUrl,
        seedDefault,
        credentialStorage,
        connectionStorage,
      );
    }
    store = _sharedStore;
  }

  const resolvedStore = store;
  const selectionEpoch = useRef(0);
  const onSelectedRef = useRef(onActiveConnectionSelected);
  onSelectedRef.current = onActiveConnectionSelected;
  /** Runs `select`, then reports a changed active connection it committed. */
  const reportSelection = useCallback(
    (select: () => void) => {
      const previousId = resolvedStore.getActive()?.id ?? null;
      select();
      const id = resolvedStore.getActive()?.id;
      if (id && id !== previousId) onSelectedRef.current?.({ previousId, id });
    },
    [resolvedStore],
  );
  const activation = useRef({
    activeConnectionId: resolvedStore.getActive()?.id ?? null,
    instanceId: randomCorrelationId(),
    sequence: 0,
  });
  const advanceActivation = useCallback(() => {
    const activeConnectionId = resolvedStore.getActive()?.id ?? null;
    if (activation.current.activeConnectionId !== activeConnectionId) {
      activation.current.activeConnectionId = activeConnectionId;
      activation.current.sequence += 1;
    }
    return `${activation.current.instanceId}:${activation.current.sequence}`;
  }, [resolvedStore]);

  // Keep the injected slot in sync with the host-supplied value. A new URL for
  // the same source updates it in place (server restart → no reload).
  // setInjectedConnection is idempotent (it only notifies on a real change), so
  // depending on the whole prop is safe even for non-memoized callers.
  useEffect(() => {
    resolvedStore.setInjectedConnection(injectedConnection ?? null);
  }, [resolvedStore, injectedConnection]);

  useEffect(() => {
    if (connectionStorageRevision !== undefined) resolvedStore.reload();
  }, [resolvedStore, connectionStorageRevision]);

  // Connection profiles are shared by every tab on this origin, so another
  // tab's rejection or pairing is a change to THIS tab's subject (#3600).
  useEffect(() => resolvedStore.observeStorageEvents(), [resolvedStore]);

  const getAll = useCallback(() => resolvedStore.getAll(), [resolvedStore]);
  const getActive = useCallback(
    () => resolvedStore.getActive(),
    [resolvedStore],
  );
  const subscribe = useCallback(
    (cb: () => void) =>
      resolvedStore.subscribe(() => {
        advanceActivation();
        cb();
      }),
    [advanceActivation, resolvedStore],
  );

  const connections = useSyncExternalStore(subscribe, getAll);
  const activeConnection = useSyncExternalStore(subscribe, getActive);

  const value = useMemo<ConnectionsContextType>(() => {
    // Capture from the live row even between a switch and React committing.
    // Key construction and dispatch must agree on every public authority fact.
    const authority = (
      connection: SavedConnection,
      activationEpoch: string,
    ) => ({
      connectionId: connection.id,
      activationEpoch,
      authorityGeneration: resolvedStore.credentialAuthorityGeneration(
        connection.id,
      ),
      credentialState: connection.credentialState,
      origin: connection.url ?? defaultUrl,
      ...(connection.nativeBrokerRoute
        ? { nativeBrokerRoute: structuredClone(connection.nativeBrokerRoute) }
        : {}),
      ...(connection.brokerRoute
        ? { brokerRoute: structuredClone(connection.brokerRoute) }
        : {}),
    });
    const captureRequestAuthority = () => {
      const active = resolvedStore.getActive();
      return active ? authority(active, advanceActivation()) : null;
    };
    const credentials = (id: string) => ({
      generation: resolvedStore.credentialGeneration(id),
      credential: resolvedStore.getCredential(id) ?? undefined,
    });
    const selectActiveConnection = async (
      id: string,
      expectedSelectionIntent?: number,
    ): Promise<boolean> => {
      // This check and the epoch advance are synchronous. A pending newer
      // selection cannot be cancelled by an older async settings write.
      if (
        expectedSelectionIntent !== undefined &&
        (selectionEpoch.current !== expectedSelectionIntent ||
          resolvedStore.getActive()?.id !== id)
      )
        return false;
      const epoch = ++selectionEpoch.current;
      const beforeConnection = resolvedStore.getActive();
      const before = beforeConnection?.id ?? null;
      const target = resolvedStore
        .getAll()
        .find((connection) => connection.id === id);
      const isSelectionCurrent = () =>
        epoch === selectionEpoch.current &&
        (resolvedStore.getActive()?.id ?? null) === before;
      if (target?.brokerRoute && !prepareActiveConnection)
        throw new Error(
          'A broker route cannot be selected until its encrypted transport is prepared.',
        );
      await prepareActiveConnection?.(id, target, epoch, isSelectionCurrent);
      if (!isSelectionCurrent()) {
        retirePreparedConnection?.(id, epoch);
        return false;
      }
      if (beforeConnection?.brokerRoute && beforeConnection.id !== id)
        retirePreparedConnection?.(beforeConnection.id);
      reportSelection(() => {
        if (target?.brokerRoute) resolvedStore.setPreparedBrokerRouteActive(id);
        else resolvedStore.setActive(id);
      });
      return true;
    };
    const removeConnection = (id: string) => {
      selectionEpoch.current += 1;
      retirePreparedConnection?.(id);
      resolvedStore.remove(id);
    };
    const removeShared =
      removeSharedProfile &&
      (async (input: SavedStationRemoval) => {
        selectionEpoch.current += 1;
        try {
          await removeSharedProfile(input);
        } finally {
          resolvedStore.reload();
        }
      });
    return {
      connections,
      activeConnection,
      apiBase: activeConnection?.url ?? defaultUrl,
      nativeShell: nativeShell ?? detectNativeShell(),
      addConnection: (name, url) => resolvedStore.add(name, url),
      addBrokerRoute: (input) => resolvedStore.addBrokerRoute(input),
      removeConnection,
      updateConnection: (id, changes) => {
        selectionEpoch.current += 1;
        resolvedStore.update(id, changes);
      },
      reconcileHandshake: (id, handshake) =>
        resolvedStore.reconcileHandshake(id, handshake),
      ...(commitVerifiedPairing
        ? {
            commitVerifiedPairing: async (input) => {
              const id = await commitVerifiedPairing(input);
              if (id) resolvedStore.nativeCredentialCommitted(id);
              return id;
            },
          }
        : {}),
      ...(makeDefaultProfile ? { makeDefaultProfile } : {}),
      ...(updateSharedProfile
        ? {
            updateSharedProfile: async (input: SavedStationEdit) => {
              try {
                await updateSharedProfile(input);
              } finally {
                resolvedStore.reload();
              }
            },
          }
        : {}),
      ...(sharedProfilesVisibleToCli ? { sharedProfilesVisibleToCli } : {}),
      ...(removeShared ? { removeSharedProfile: removeShared } : {}),
      canForgetConnection: (id) => {
        const connection = connections.find((candidate) => candidate.id === id);
        if (!connection || connection.injected || connection.nativeBrokerRoute)
          return false;
        if (!isSharedProfileId(id)) return true;
        return Boolean(removeShared) && (canRemoveSharedProfile?.(id) ?? true);
      },
      forgetConnection: async (id) => {
        if (!isSharedProfileId(id)) {
          removeConnection(id);
          return;
        }
        const connection = connections.find((candidate) => candidate.id === id);
        if (!connection) return;
        if (!removeShared) throw new Error('Forget this Station in the CLI.');
        await removeShared({
          connectionId: id,
          expected: { name: connection.name, url: connection.url },
        });
      },
      restoreTabCredential: (...args) =>
        resolvedStore.restoreTabCredential(...args),
      setCredential: (id, credential) =>
        resolvedStore.setCredential(id, credential),
      markDeviceSession: (id) => resolvedStore.markDeviceSession(id),
      removeCredential: (id) => resolvedStore.removeCredential(id),
      markCredentialRequired: (id, rejectedCredential, generation) =>
        resolvedStore.markCredentialRequired(
          id,
          rejectedCredential,
          generation,
        ),
      getConnectionCredential: (id) =>
        resolvedStore.getCredential(id) ?? undefined,
      credentialAuthorityGeneration: (id) =>
        resolvedStore.credentialAuthorityGeneration(id),
      commitEndpointCandidate: (id) =>
        resolvedStore.commitEndpointCandidate(id),
      failEndpointCandidate: (id) => resolvedStore.failEndpointCandidate(id),
      recordEndpointSuccess: (id, url, at, bootId, searchedFrom) =>
        resolvedStore.recordEndpointSuccess(
          id,
          url,
          at,
          bootId,
          undefined,
          searchedFrom,
        ),
      recordBrokerRouteSuccess: (id, at, bootId) =>
        resolvedStore.recordBrokerRouteSuccess(id, at, bootId),
      captureRequestAuthority,
      captureCredentialEvidence: () => {
        const active = captureRequestAuthority();
        return active && { ...active, ...credentials(active.connectionId) };
      },
      isCredentialEvidenceCurrent: (evidence) => {
        const active = resolvedStore.getActive();
        return Boolean(
          active &&
            active.id === evidence.connectionId &&
            advanceActivation() === evidence.activationEpoch &&
            (active.url ?? defaultUrl) === evidence.origin &&
            resolvedStore.credentialAuthorityGeneration(active.id) ===
              evidence.authorityGeneration &&
            active.credentialState === evidence.credentialState &&
            JSON.stringify(active.nativeBrokerRoute) ===
              JSON.stringify(evidence.nativeBrokerRoute),
        );
      },
      captureCredentialEvidenceForConnection: (id) => {
        const connection = resolvedStore
          .getAll()
          .find((item) => item.id === id);
        const leaseEpoch = resolvedStore.connectionLeaseEpoch(id);
        if (!connection || !leaseEpoch) return null;
        return {
          ...authority(connection, `profile:${leaseEpoch}`),
          ...credentials(id),
          leaseEpoch,
        };
      },
      isConnectionCredentialEvidenceCurrent: (evidence) =>
        evidence.leaseEpoch !== undefined &&
        resolvedStore.connectionLeaseEpoch(evidence.connectionId) ===
          evidence.leaseEpoch,
      recordAuthenticatedSuccess: (id, url, generation, at) =>
        resolvedStore.recordAuthenticatedSuccess(id, url, generation, at),
      recordEndpointFailure: (id, reason, at, detail) =>
        resolvedStore.recordEndpointFailure(id, reason, at, detail),
      selectEndpoint: (id, endpointId) => {
        selectionEpoch.current += 1;
        return resolvedStore.selectEndpoint(id, endpointId);
      },
      applyAdvertisedRoutes: (id, environmentId, routes) =>
        resolvedStore.applyAdvertisedRoutes(id, environmentId, routes, {
          clientProtocol:
            (nativeShell ?? detectNativeShell())
              ? 'native:'
              : typeof window !== 'undefined' &&
                  window.location.protocol === 'http:'
                ? 'http:'
                : 'https:',
        }),
      addRoute: (id, address) => resolvedStore.addRoute(id, address),
      removeRoute: (id, endpointId) => {
        selectionEpoch.current += 1;
        return resolvedStore.removeRoute(id, endpointId);
      },
      credentialProvider: {
        getCredential: () => {
          const active = resolvedStore.getActive();
          return active
            ? (resolvedStore.getCredential(active.id) ?? undefined)
            : undefined;
        },
        getProtocolVersion: () =>
          resolvedStore.getActive()?.authProtocolVersion ?? undefined,
      },
      setActiveConnection: async (id) => {
        await selectActiveConnection(id);
      },
      captureSelectionIntent: () => selectionEpoch.current,
      reconnectActiveIfSelectionCurrent: (id, selectionIntent) =>
        selectActiveConnection(id, selectionIntent),
      setApiBase: (url) => {
        selectionEpoch.current += 1;
        const connections = resolvedStore.getAll();
        const direct = connections.find(
          (connection) => connection.url === url && !connection.brokerRoute,
        );
        if (
          connections.some(
            (connection) => connection.url === url && connection.brokerRoute,
          ) &&
          !direct
        )
          throw new Error(
            'Select a broker route through Connections so its encrypted transport can be prepared.',
          );
        const active = resolvedStore.getActive();
        if (active?.brokerRoute) retirePreparedConnection?.(active.id);
        const existing = direct;
        reportSelection(() => {
          if (existing) {
            resolvedStore.setActive(existing.id);
            return;
          }
          // #198: `ConnectionStore.add()` only auto-activates a *brand new*
          // connection when no connection was previously active — since
          // `makeDefaultStore` always seeds an active "Default" connection,
          // typing a first custom URL in Settings would silently add it
          // without switching to it. Explicitly activate so an explicit
          // override always wins, matching this hook's documented contract.
          const conn = resolvedStore.add('', url);
          resolvedStore.setActive(conn.id);
        });
      },
      resetToDefault: () => {
        selectionEpoch.current += 1;
        const active = resolvedStore.getActive();
        if (active?.brokerRoute) retirePreparedConnection?.(active.id);
        const existing = resolvedStore
          .getAll()
          .find((c) => c.url === defaultUrl && !c.brokerRoute);
        reportSelection(() => {
          if (existing) {
            resolvedStore.setActive(existing.id);
            return;
          }
          const conn = resolvedStore.add('Default', defaultUrl);
          resolvedStore.setActive(conn.id);
        });
      },
      isCustom: (activeConnection?.url ?? defaultUrl) !== defaultUrl,
    };
  }, [
    connections,
    activeConnection,
    resolvedStore,
    defaultUrl,
    nativeShell,
    commitVerifiedPairing,
    makeDefaultProfile,
    updateSharedProfile,
    removeSharedProfile,
    canRemoveSharedProfile,
    sharedProfilesVisibleToCli,
    prepareActiveConnection,
    retirePreparedConnection,
    advanceActivation,
    reportSelection,
  ]);

  return (
    <ConnectionsContext.Provider value={value}>
      {children}
    </ConnectionsContext.Provider>
  );
}

/** A saved Station from the profile file the station CLI also reads. */
function isSharedProfileId(id: string): boolean {
  return id.startsWith('station-profile:');
}

export function useConnections(): ConnectionsContextType {
  const ctx = useContext(ConnectionsContext);
  if (!ctx) {
    throw new Error('useConnections must be used within a ConnectionsProvider');
  }
  return ctx;
}
