import type { OrchestrationEngineStartWaitFrame } from '@kontourai/station-contracts/orchestration';
import {
  ATTACHED_SESSION_CONTINUATION_REFRESH,
  normalizePromptSuggestion,
  ORCHESTRATION_STREAM_ACTIVITY_EVENT,
  ORCHESTRATION_STREAM_CAUGHT_UP_EVENT,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import {
  type FetchSseConnection,
  fetchSSE,
  orchestrationQueries,
} from '@kontourai/station-sdk';
import type { QueryClient } from '@tanstack/react-query';
import type { StationConnection } from '../../connections/station-connection';
import { onStationConnectionRetired } from '../../connections/station-connection-registry';
import { stationPartitionKey } from '../../connections/station-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { backgroundTasksStore } from '../../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';
import { workObservation } from '../../contexts/work-observation';
import { CLIENT_DOCUMENT_SESSION_ID } from '../clientDocumentSession';
import {
  applyEngineStartWaitFrame,
  clearEngineStartWaits,
} from './engineStartWaits';
import {
  handleOrchestrationEvent,
  settleSemanticDeliveryBuffer,
} from './eventHandlers';
import { promptSuggestionKey } from './promptSuggestionKey';
import type { RelayedChatMessage } from './relayedChatFeed';
import {
  recordReplayConnection,
  recordReplaySnapshot,
} from './replay/capture-tap';
import {
  createStreamCursorTracker,
  GENERAL_EVENTS_RESUMED_EVENT,
  parseStreamSequence,
} from './resumeCursor';
import {
  clearSequencedLiveEvents,
  raiseSequencedLiveFloor,
} from './sequencedLiveEvents';
import {
  sharedOrchestrationStreamFailed,
  sharedOrchestrationStreamMessage,
  sharedOrchestrationStreamOpened,
  sharedOrchestrationStreamRetrying,
} from './sharedStreamListeners';
import { applyOrchestrationSnapshot } from './snapshotHandlers';
import {
  getStreamConnectionState,
  setStreamConnectionState,
} from './streamConnectionState';
import {
  currentStreamAuthorityKey,
  currentStreamQueryClient,
  registerOrchestrationStreamQueryClient,
  resetStreamQueryClientRegistryForTests,
  sessionReadModelRefreshState,
} from './streamQueryClientRegistry';
import type { OrchestrationEvent, OrchestrationSnapshotPayload } from './types';

/**
 * #3075: the inventory and read-marker queries this stream's Station and
 * authority own. Unscoped keys belong to the current connection; scoped ones
 * must name this API base and, when known, this authority.
 */
function isReadStateQuery(
  queryKey: readonly unknown[],
  apiBase: string,
  authority: string | undefined,
): boolean {
  const [root, base, scope] = queryKey;
  if (root === 'read-markers') return true;
  if (root !== 'conversation-inventory') return false;
  if (queryKey.length === 1) return true;
  return base === apiBase && (authority === undefined || scope === authority);
}

/**
 * #3075 review: this person read something on another client. Every cached
 * read-state query is marked stale at once, which fetches nothing, so a
 * surface mounted later reads fresh; the active ones are re-read through the
 * inventory's own refresh ({@link requestConversationInventoryRefresh}): at
 * most one now and one at the end of its window however many marks arrive,
 * after any read in flight settles, never cancelling it.
 */
function requestReadStateRefresh(
  client: QueryClient,
  apiBase: string,
  authority: string | undefined,
): void {
  void client.invalidateQueries({
    predicate: (query) => isReadStateQuery(query.queryKey, apiBase, authority),
    refetchType: 'none',
  });
  sessionReadModelRefreshState(apiBase).readMarkersOwed = true;
  requestConversationInventoryRefresh(apiBase);
}

interface OwnedStream {
  connection: FetchSseConnection;
  legacyGeneral?: FetchSseConnection;
  /**
   * #6099: the connection whose request scope this transport was opened
   * with. The SDK refuses every request made under a scope that is no longer
   * current before it reaches the network, so once this connection retires
   * the transport can never reconnect and must be replaced.
   */
  source?: StationConnection;
  /** Waiting out a terminal (401/403) stop — see `onTerminal` below. */
  parked: boolean;
  /**
   * Monotonic time (`monotonicNow`) of the last refusal or retry of a parked
   * stream.
   */
  lastParkedRetryAt: number;
  /** The one deferred retry a throttled recovery signal left behind. */
  deferredParkedRetry: ReturnType<typeof setTimeout> | undefined;
  /** The connection's loop has returned, whether or not it was aborted. */
  ended: boolean;
}

/**
 * station#2301 review (M1): a parked stream is one whose credential the server
 * REFUSED, so every retry it makes is a failed authentication — and the
 * runtime rate-limits those per peer (10 a minute by default). Focus and
 * visibility fire as often as a user switches windows, so without a floor a
 * user with a revoked credential could trip that limiter on their own peer
 * and have the request that fixes the credential refused too.
 *
 * A signal inside the floor is DEFERRED, not dropped: it leaves one retry
 * scheduled for the end of the floor. A parked stream has no timer of its
 * own, so a dropped signal could strand it — a user who repaired the
 * authorization on the host and came back 20s after the refusal would then
 * sit on "Connection needs attention" until they happened to switch windows
 * again. The credential-change wake is not throttled, because it means the
 * saved credential actually changed.
 */
const PARKED_RETRY_MIN_INTERVAL_MS = 30_000;

/**
 * The floor is an interval, so it reads a monotonic clock: a wall clock
 * stepped backwards (NTP, a manual change, sleep fix-up) would otherwise hold
 * every parked retry off until the clock caught up.
 */
function monotonicNow(): number {
  return globalThis.performance?.now() ?? Date.now();
}

function clearDeferredParkedRetry(owned: OwnedStream): void {
  if (owned.deferredParkedRetry === undefined) return;
  clearTimeout(owned.deferredParkedRetry);
  owned.deferredParkedRetry = undefined;
}

/** #6099: the transport's request scope belongs to a retired connection. */
function boundToRetiredConnection(owned: OwnedStream): boolean {
  return owned.source !== undefined && !owned.source.isCurrent();
}

/**
 * #6099: the connection a new transport for `apiBase` should be opened with.
 * Prefers the newest owner connection that is still current. A host stream
 * with no current owner connection falls back to the ambient host credential,
 * which the app-wide owners ensure under the same authority. `null` means a
 * remote Station whose every connection has retired, which cannot be reached.
 */
function currentStreamSource(
  apiBase: string,
): StationConnection | undefined | null {
  const bound = streamConnections.get(apiBase);
  if (!bound || bound.isCurrent()) return bound;
  const current = streamConnectionOwners
    .get(apiBase)
    ?.filter((connection) => connection.isCurrent())
    .at(-1);
  if (current) {
    streamConnections.set(apiBase, current);
    return current;
  }
  if (bound.routeKind !== 'host') return null;
  streamConnections.delete(apiBase);
  return undefined;
}

function retryParkedStream(owned: OwnedStream): void {
  clearDeferredParkedRetry(owned);
  if (!owned.parked || owned.ended || owned.connection.signal.aborted) return;
  owned.lastParkedRetryAt = monotonicNow();
  owned.connection.retry();
}

/**
 * station#2301: the single-flight registry. An entry counts only while its
 * connection is LIVE: the guard below checks the connection's own abort
 * signal, so an abort from ANY path — a non-persisted `pagehide`, a caller
 * signal, a future one nobody has written yet — frees the slot for the next
 * ensure, including one in the same tick as the abort. Before this, the guard
 * checked presence and only the 401/403 path ever deleted an entry, so every
 * other abort left a dead connection registered forever and every later
 * ensure returned early against it. A loop that ends WITHOUT an abort (a
 * callback throwing inside the SDK's retry loop) is caught by `ended`.
 */
const activeSources = new Map<string, OwnedStream>();

/**
 * station#2301: silence longer than this on a connected stream means the
 * socket is dead, not idle. The server writes a keepalive frame every
 * `SSE_KEEPALIVE_INTERVAL_MS` (30s, `src-server/constants.ts`), so 75s is two
 * and a half missed heartbeats — enough slack for a slow proxy flush, short
 * enough that a frozen transcript recovers without an app restart.
 */
const ORCHESTRATION_STREAM_STALL_TIMEOUT_MS = 75_000;

/**
 * station#2301: every apiBase a caller has asked for, so a recovery signal can
 * re-ensure a stream whose connection ended without anyone remounting the
 * dock. A mounted detail also ensures its shared feed; neither effect re-runs
 * when the page merely comes back to the foreground.
 */
const requestedBases = new Set<string>();
const owners = new Map<string, number>();
/**
 * #6099: bumped when an authority switch drops every owner registration for
 * an apiBase. A release from before the switch no longer owns anything, and
 * must not count down (and close) the new owners' stream.
 */
const ownerGenerations = new Map<string, number>();
const generalOwners = new Map<string, number>();
const streamAuthorities = new Map<string, string | undefined>();
const streamModes = new Map<string, boolean>();
const streamConnections = new Map<string, StationConnection>();
const streamConnectionOwners = new Map<string, StationConnection[]>();
function streamQueryPrefix(root: string, apiBase: string): string[] {
  const station = streamConnections.get(apiBase);
  if (station)
    return [
      root,
      apiBase,
      station.requestScope.authorityKey,
      station.runtimeKey,
    ];
  const client = currentStreamQueryClient(
    apiBase,
    streamConnections.get(apiBase)?.requestScope.authorityKey,
  );
  const authorityKey = client && currentStreamAuthorityKey(apiBase, client);
  return authorityKey ? [root, apiBase, authorityKey] : [root];
}
let recoveryListenersInstalled = false;
let hiddenSince: number | undefined;
/** apiBases whose chats this document has already seeded from a snapshot. */
const basesWithSnapshot = new Set<string>();
/** Last sequence this document applied, retained when a transport is replaced. */
const appliedCursors = new Map<string, string>();
const streamEpochs = new Map<string, string>();
/**
 * Connections (by apiBase, legacy `/events` ones prefixed) this document has
 * opened before. Any later open, whether after a failure, a `restart()` (a
 * long sleep, an authority change) or a rebuilt stream, may have missed
 * general events, so it owes listeners a resumed notice.
 */
const generalOpened = new Set<string>();

/** Re-read present-tense state when a previously viewed authority returns. */
function notifyOrchestrationAuthorityChanged(apiBase: string): void {
  const owned = activeSources.get(apiBase);
  if (
    owned &&
    !owned.ended &&
    !owned.connection.signal.aborted &&
    !boundToRetiredConnection(owned)
  ) {
    owned.connection.restart();
  } else if (requestedBases.has(apiBase)) {
    connectOrchestrationEventStream(apiBase);
  }
}

/** Explicit resync restarts a live stream; auth-refused streams keep the
 * same retry floor and single deferred retry as focus/online recovery.
 */
export { registerOrchestrationStreamQueryClient };

export function resyncOrchestrationEventStream(apiBase: string): void {
  const owned = activeSources.get(apiBase);
  if (owned?.parked) connectOrchestrationEventStream(apiBase);
  else notifyOrchestrationAuthorityChanged(apiBase);
}

/**
 * Tells general-event listeners that the connection carrying those events
 * re-opened after a failure (see `GENERAL_EVENTS_RESUMED_EVENT`). The
 * transport knows which connection that is (the shared stream, or the legacy
 * `/events` one), and a listener sees the same frame from both.
 */
function announceGeneralEventsResumed(apiBase: string): void {
  sharedOrchestrationStreamMessage(apiBase, {
    event: 'station:general',
    data: JSON.stringify({ event: GENERAL_EVENTS_RESUMED_EVENT, data: '{}' }),
  });
}

/**
 * Reopens ended streams and cuts short transient backoff. For the
 * health poll's transition into `connected`: after a server restart the poll
 * recovers within its own interval while a stream can be up to thirty seconds
 * into a wait, and neither focus nor `online` fires to end it.
 *
 * `retry()` only ends a wait, so a healthy stream is untouched, and the
 * ladder keeps its place: an attempt that fails again waits the next, longer
 * step. A parked (401/403) stream is left to its floor (see
 * `PARKED_RETRY_MIN_INTERVAL_MS`): the server answering again does not repair
 * a refused credential.
 */
export function wakeOrchestrationEventStreams(): void {
  for (const [apiBase, owned] of [...activeSources]) {
    if (owned.parked) continue;
    // A route-only outage may never fire online or focus. An ended SDK
    // loop has no backoff to wake, so replace it for the remaining readers.
    if (owned.ended || owned.connection.signal.aborted) {
      if (requestedBases.has(apiBase) && !globalThis.document?.hidden)
        connectOrchestrationEventStream(apiBase);
      continue;
    }
    // #6099: retrying a retired connection's scope cannot reach the server.
    if (boundToRetiredConnection(owned)) {
      connectOrchestrationEventStream(apiBase);
      continue;
    }
    owned.connection.retry();
    owned.legacyGeneral?.retry();
  }
}

function reensureRequestedStreams(event?: Event): void {
  if (
    (globalThis as { document?: { hidden?: boolean } }).document?.hidden ===
    true
  )
    return;
  // The first `pageshow` belongs to loading the page: nothing was missed yet,
  // and the start stays free of the part that would look.
  const loading =
    event?.type === 'pageshow' && !(event as PageTransitionEvent).persisted;
  for (const apiBase of requestedBases) {
    connectOrchestrationEventStream(apiBase);
    const client = loading ? undefined : folderClient(apiBase);
    if (client) noteFolders(client);
  }
}

let folderChanges: typeof import('./folderChanges') | undefined;
/** Clients that something happened for while the part was not there yet. */
const folderChangesDue = new Set<QueryClient>();
let folderChangesLoading = false;
const FOLDER_CHANGES_AGAIN_MS = 10_000;

/**
 * Keeps the folders on screen true, for one event or, without one, after a time
 * nobody watched. The part loads with the first call, because the start page
 * shows no folder. Nothing from before it was there is lost: once it is, each
 * client that waited reads its folders.
 */
function noteFolders(client: QueryClient, event?: OrchestrationEvent): void {
  if (folderChanges) {
    if (event) folderChanges.noteFolderChange(client, event);
    else folderChanges.noteUnseenChanges(client);
    return;
  }
  folderChangesDue.add(client);
  if (folderChangesLoading) return;
  folderChangesLoading = true;
  void import('./folderChanges').then(
    (part) => {
      folderChanges = part;
      for (const waiting of folderChangesDue) part.noteUnseenChanges(waiting);
      folderChangesDue.clear();
    },
    // A Station that is away, or a page from before an update.
    () =>
      setTimeout(() => {
        folderChangesLoading = false;
        const [waiting] = folderChangesDue;
        if (waiting) noteFolders(waiting);
      }, FOLDER_CHANGES_AGAIN_MS),
  );
}

/** The client whose views read folders of the Station behind `apiBase`. */
function folderClient(apiBase: string): QueryClient | undefined {
  return currentStreamQueryClient(
    apiBase,
    streamConnections.get(apiBase)?.requestScope.authorityKey,
  );
}

function recoverAfterVisibilityChange(): void {
  if ((globalThis as { document?: { hidden?: boolean } }).document?.hidden) {
    hiddenSince = Date.now();
    return;
  }
  const hiddenFor = hiddenSince === undefined ? 0 : Date.now() - hiddenSince;
  hiddenSince = undefined;
  if (hiddenFor > 30_000) {
    for (const owned of activeSources.values()) {
      if (!owned.ended && !owned.connection.signal.aborted)
        owned.connection.restart();
    }
  }
  reensureRequestedStreams();
}

function authorityChanged(event: Event): void {
  notifyOrchestrationAuthorityChanged((event as CustomEvent<string>).detail);
}

function removeRecoveryListeners(): void {
  if (!recoveryListenersInstalled) return;
  recoveryListenersInstalled = false;
  hiddenSince = undefined;
  globalThis.document?.removeEventListener(
    'visibilitychange',
    recoverAfterVisibilityChange,
  );
  globalThis.window?.removeEventListener('focus', reensureRequestedStreams);
  globalThis.window?.removeEventListener('online', reensureRequestedStreams);
  globalThis.window?.removeEventListener('pageshow', reensureRequestedStreams);
  globalThis.window?.removeEventListener(
    'station:orchestration-authority-change',
    authorityChanged,
  );
}

function installRecoveryListeners(): void {
  if (recoveryListenersInstalled) return;
  recoveryListenersInstalled = true;
  const scope = globalThis as {
    document?: EventTarget;
    window?: EventTarget;
  };
  scope.document?.addEventListener(
    'visibilitychange',
    recoverAfterVisibilityChange,
  );
  scope.window?.addEventListener('focus', reensureRequestedStreams);
  scope.window?.addEventListener('online', reensureRequestedStreams);
  scope.window?.addEventListener('pageshow', reensureRequestedStreams);
  scope.window?.addEventListener(
    'station:orchestration-authority-change',
    authorityChanged,
  );
}

/**
 * V3 the chat dock's failure banner reads the
 * SHARED orchestration session read-model (`utils/sessionFailure`, the one
 * fold every session surface reads), and nothing invalidated that query when a
 * session failed live. So a turn killed mid-flight showed a red `Failed` chip —
 * fed by the live event stream — beside a transcript that simply stopped, and
 * where the reason belongs the dock said nothing at all: its copy of the
 * session record still read `lifecycleState: 'running'`, minted before the
 * failure. The chip and the reason were reading two different sources.
 *
 * The fix is to keep the one derivation current, not to add a second local
 * fold. Only an event in the list below triggers it, at most once a second,
 * so a chatty stream cannot turn this into a refetch loop.
 *
 * #2310: `turn.started` is a boundary too. A session nothing has been sent to
 * reads as a Draft (the server's lineage fold), outside the live lanes, and its
 * first turn is the moment that changes. A refresh that lands inside the
 * throttle window is deferred to the window's end rather than dropped.
 *
 * #2307: the refresh targets the `QueryClient` REGISTERED for the stream's
 * apiBase (see `streamQueryClientRegistry.ts`) at the moment it fires. `ChatDock`
 * and the authority query subtree register their client on mount, so list
 * refresh remains available without a mounted dock. #2309 Phase B, a server-pushed conversation
 * activity record, supersedes this.
 *
 * A blocking request opening or resolving moves the session in and out of
 * `review_pending` (the server folds `pendingReview` from these two events),
 * and nothing else may follow: a resolved approval resumes the same turn with
 * tool and content frames only. Without them here the inbox kept a resolved
 * approval in "Needs you" until some later boundary or the 60s poll.
 */
const SESSION_READ_MODEL_FACT_METHODS: ReadonlySet<string> = new Set([
  'session.started',
  'session.configured',
  'session.state-changed',
  'child-work.updated',
  'turn.started',
  'request.opened',
  'request.resolved',
  'runtime.error',
  'session.exited',
  'turn.completed',
  'turn.aborted',
]);
const SESSION_READ_MODEL_REFRESH_WINDOW_MS = 1000;

/**
 * #4266: events after which a conversation can be at rest. The inventory
 * carries the finish time Home and the inbox sort finished work by; a copy
 * read while the work ran holds its start time instead, so it is re-read,
 * at most once per {@link CONVERSATION_INVENTORY_REFRESH_WINDOW_MS}: the read
 * refetches every loaded inventory page, and a busy Station ends turns
 * often. The live row's own finish time covers the wait.
 */
const CONVERSATION_INVENTORY_REST_METHODS: ReadonlySet<string> = new Set([
  'runtime.error',
  'session.exited',
  'turn.completed',
  'turn.aborted',
]);
const CONVERSATION_INVENTORY_REFRESH_WINDOW_MS = 5000;

/**
 * Re-reads the active conversation inventory for `apiBase`: now when the
 * window has passed, else once at its end, however many turns end inside
 * it. The client is resolved when it fires, as the session refresh does.
 */
function requestConversationInventoryRefresh(apiBase: string): void {
  const state = sessionReadModelRefreshState(apiBase);
  if (state.inventoryDeferred !== undefined) return;
  if (state.inventoryAwaitingSettle !== undefined) return;
  const run = () => {
    state.inventoryDeferred = undefined;
    const client = currentStreamQueryClient(
      apiBase,
      streamConnections.get(apiBase)?.requestScope.authorityKey,
    );
    if (!client) return;
    const queryKey = streamQueryPrefix('conversation-inventory', apiBase);
    // #3075: owed read state is re-read in this same pass: every inventory
    // this stream's Station and authority own, scoped or not (the dock's
    // own query names no read target), and the read-marker summaries. They
    // wait for their own reads in flight too.
    const authority =
      streamConnections.get(apiBase)?.requestScope.authorityKey ??
      currentStreamAuthorityKey(apiBase, client);
    const readState = {
      type: 'active' as const,
      predicate: (query: { queryKey: readonly unknown[] }) =>
        isReadStateQuery(query.queryKey, apiBase, authority),
    };
    const busy = () =>
      client.isFetching({ queryKey, type: 'active' }) > 0 ||
      (state.readMarkersOwed && client.isFetching(readState) > 0);
    if (busy()) {
      const stop = client.getQueryCache().subscribe(() => {
        if (busy()) return;
        stop();
        state.inventoryAwaitingSettle = undefined;
        requestConversationInventoryRefresh(apiBase);
      });
      state.inventoryAwaitingSettle = stop;
      return;
    }
    state.inventoryLastAt = Date.now();
    void client.invalidateQueries(
      {
        queryKey,
        type: 'active',
        predicate: (query) =>
          queryKey.length > 1 ||
          query.queryKey.length === 1 ||
          query.queryKey[1] === apiBase,
      },
      { cancelRefetch: false },
    );
    if (state.readMarkersOwed) {
      state.readMarkersOwed = false;
      void client.invalidateQueries(readState, { cancelRefetch: false });
    }
  };
  const elapsed = Date.now() - state.inventoryLastAt;
  if (elapsed >= CONVERSATION_INVENTORY_REFRESH_WINDOW_MS) run();
  else
    state.inventoryDeferred = setTimeout(
      run,
      CONVERSATION_INVENTORY_REFRESH_WINDOW_MS - elapsed,
    );
}

function refreshSessionReadModelOnFact(
  apiBase: string,
  event: OrchestrationEvent,
): void {
  if (!SESSION_READ_MODEL_FACT_METHODS.has(event.method)) return;
  const client = currentStreamQueryClient(
    apiBase,
    streamConnections.get(apiBase)?.requestScope.authorityKey,
  );
  void client?.invalidateQueries(
    {
      queryKey: streamConnections.has(apiBase)
        ? streamQueryPrefix('conversation-inbox', apiBase)
        : ['conversation-inbox', apiBase],
      type: 'active',
    },
    { cancelRefetch: false },
  );
  if (CONVERSATION_INVENTORY_REST_METHODS.has(event.method))
    requestConversationInventoryRefresh(apiBase);
  requestSessionReadModelRefresh(apiBase);
}

/**
 * The one way the stream asks for a fresh session read-model, whether a fact
 * or a server projection-update frame prompted it.
 *
 * Throttled to one refresh per window AND single-flight. The read-model is the
 * whole session list (about a megabyte on a busy Station), and a projection
 * update arrives on every turn-progress tick. An invalidation that lands while
 * the previous read is still in flight makes TanStack cancel that read and
 * start another — but the cancelled HTTP request keeps running, because the
 * fetcher has no abort path, and its answer is discarded. Over a slow remote
 * link that is a loop in which no read ever lands: the inbox never shows a
 * conversation started on another device, and the abandoned reads pile up in
 * the native request queue until session history and status are refused. So
 * while a read is in flight this only remembers that another is owed, and
 * asks again once that read settles. `fetchOrchestrationSessions` explicitly
 * bounds headers and body inactivity by `DEFAULT_CLIENT_REQUEST_TIMEOUT_MS`,
 * so a stalled read settles while a progressing slow read can finish.
 */
function requestSessionReadModelRefresh(apiBase: string): void {
  const state = sessionReadModelRefreshState(apiBase);
  if (state.deferred !== undefined) return;
  if (state.awaitingSettle !== undefined) {
    state.owed = true;
    return;
  }
  const elapsed = Date.now() - state.lastAt;
  if (elapsed < SESSION_READ_MODEL_REFRESH_WINDOW_MS) {
    // One deferred refresh covers every request that arrives in the window.
    // It re-resolves the client when it fires: an authority switch inside the
    // window must not send the refresh to the client it retired.
    state.deferred = setTimeout(() => {
      state.deferred = undefined;
      refreshSessionReadModelNow(apiBase);
    }, SESSION_READ_MODEL_REFRESH_WINDOW_MS - elapsed);
    return;
  }
  refreshSessionReadModelNow(apiBase);
}

function refreshSessionReadModelNow(apiBase: string): void {
  const client = currentStreamQueryClient(
    apiBase,
    streamConnections.get(apiBase)?.requestScope.authorityKey,
  );
  if (!client) return;
  const state = sessionReadModelRefreshState(apiBase);
  const queryKey = streamQueryPrefix('orchestration-sessions', apiBase);
  if (client.isFetching({ queryKey }) > 0) {
    state.owed = true;
    const stop = client.getQueryCache().subscribe(() => {
      if (client.isFetching({ queryKey }) > 0) return;
      stop();
      state.awaitingSettle = undefined;
      if (!state.owed) return;
      state.owed = false;
      requestSessionReadModelRefresh(apiBase);
    });
    state.awaitingSettle = stop;
    return;
  }
  state.owed = false;
  state.lastAt = Date.now();
  void client.invalidateQueries({
    queryKey,
    predicate: (query) =>
      queryKey.length > 1 ||
      query.queryKey.length === 1 ||
      query.queryKey[1] === apiBase,
  });
}

/**
 * Test-only: clears the module-global refresh throttle and client registrations,
 * so each test starts from a quiet window instead of inheriting the last
 * test's (#2310 review L3).
 */
export function resetSessionReadModelRefreshForTests(): void {
  resetStreamQueryClientRegistryForTests();
}

/**
 * Ensures the one orchestration event stream for `apiBase`.
 *
 * #2307: a supplied `queryClient` is REGISTERED for `apiBase` (see
 * `streamQueryClientRegistry.ts`) and the returned function releases that registration;
 * `ChatDock` passes its `useQueryClient()` and returns the release as its
 * effect cleanup. The stream itself is created by the first call for an
 * apiBase and deduplicated after that, so the client is never read from this
 * call's closure: the session read-model refresh, the projection-update
 * invalidation, and `applyOrchestrationSnapshot`'s reconnect-fallback
 * refetch (archive#1225 — the `toolMappings` cache lookup, see
 * `rehydrateChatSession.ts`) all resolve the apiBase's current registration
 * when they run. Every call owns a subscription and must release it; the
 * last release closes the transport and removes its recovery registration.
 */
export function ensureOrchestrationEventStream(
  apiBase: string,
  queryClient?: QueryClient,
  authorityKey?: string,
  general = false,
  sharedRealtime = false,
  station?: StationConnection,
): () => void {
  if (station) {
    if (!station.isCurrent() || station.targetApiBase !== apiBase)
      return () => {};
    // A host station names the host's own authority, which the app-wide
    // transport and the dock ensure under the caller's plain key. Keying it by
    // its runtime key made every alternating ensure of the same apiBase read
    // as an authority change: the live stream closed, its cursor was dropped,
    // and the reconnect's snapshot was taken for a first one, so the events
    // in each gap never arrived. Only a remote station is its own authority.
    if (station.routeKind !== 'host') {
      authorityKey = station.runtimeKey;
      general = false;
      sharedRealtime = false;
    }
  }
  const replacedAuthority =
    authorityKey !== undefined &&
    streamAuthorities.has(apiBase) &&
    streamAuthorities.get(apiBase) !== authorityKey;
  if (replacedAuthority) {
    owners.delete(apiBase);
    generalOwners.delete(apiBase);
    streamConnectionOwners.delete(apiBase);
    // #6099: the previous authority's connection has no owner left here. Kept,
    // it became the request scope of the replacement transport.
    streamConnections.delete(apiBase);
    ownerGenerations.set(apiBase, (ownerGenerations.get(apiBase) ?? 0) + 1);
  }
  const ownerGeneration = ownerGenerations.get(apiBase) ?? 0;
  if (station && queryClient) workObservation(queryClient, station);
  const releaseClient = queryClient
    ? registerOrchestrationStreamQueryClient(
        apiBase,
        queryClient,
        station?.requestScope.authorityKey ?? authorityKey,
      )
    : () => {};
  if (station) {
    const connections = streamConnectionOwners.get(apiBase) ?? [];
    connections.push(station);
    streamConnectionOwners.set(apiBase, connections);
    streamConnections.set(apiBase, station);
  }
  const releaseTasks = backgroundTasksStore.retainPartition(station ?? apiBase);
  const releaseChildren = childWorkGlobalStore.retainPartition(
    stationPartitionKey(station ?? apiBase),
  );
  owners.set(apiBase, (owners.get(apiBase) ?? 0) + 1);
  if (general)
    generalOwners.set(apiBase, (generalOwners.get(apiBase) ?? 0) + 1);
  requestedBases.add(apiBase);
  installRecoveryListeners();
  if (
    !streamModes.has(apiBase) ||
    (authorityKey !== undefined &&
      streamAuthorities.get(apiBase) !== authorityKey)
  )
    streamModes.set(apiBase, sharedRealtime);
  connectOrchestrationEventStream(apiBase, authorityKey);
  if (general && !streamModes.get(apiBase)) startLegacyGeneral(apiBase);
  let released = false;
  let releaseRetirement = () => {};
  const release = () => {
    if (released) return;
    released = true;
    releaseRetirement();
    releaseClient();
    releaseTasks();
    releaseChildren();
    // An authority switch already dropped this registration with the rest.
    const superseded = (ownerGenerations.get(apiBase) ?? 0) !== ownerGeneration;
    if (station && !superseded) {
      const connections = streamConnectionOwners.get(apiBase);
      const index = connections?.indexOf(station) ?? -1;
      if (index !== -1) connections?.splice(index, 1);
      const current = connections
        ?.filter((connection) => connection.isCurrent())
        .at(-1);
      if (current) streamConnections.set(apiBase, current);
      else streamConnections.delete(apiBase);
      if (!connections?.length) streamConnectionOwners.delete(apiBase);
    }
    if (
      superseded ||
      (authorityKey !== undefined &&
        streamAuthorities.get(apiBase) !== authorityKey)
    )
      return;
    if (general) {
      const count = (generalOwners.get(apiBase) ?? 1) - 1;
      if (count > 0) generalOwners.set(apiBase, count);
      else {
        generalOwners.delete(apiBase);
        const owned = activeSources.get(apiBase);
        owned?.legacyGeneral?.close();
        if (owned) owned.legacyGeneral = undefined;
      }
    }
    const remaining = (owners.get(apiBase) ?? 1) - 1;
    if (remaining > 0) {
      owners.set(apiBase, remaining);
      // #6099: the remaining owners still want the stream. If it was opened
      // with this owner's connection, move it to one that is still current
      // now, rather than waiting for its next retry to be refused.
      const owned = activeSources.get(apiBase);
      if (owned && boundToRetiredConnection(owned))
        connectOrchestrationEventStream(apiBase);
      return;
    }
    owners.delete(apiBase);
    clearEngineStartWaits(apiBase);
    settleSemanticDeliveryBuffer(apiBase, true);
    requestedBases.delete(apiBase);
    streamConnections.delete(apiBase);
    streamConnectionOwners.delete(apiBase);
    streamModes.delete(apiBase);
    const owned = activeSources.get(apiBase);
    if (owned) {
      activeSources.delete(apiBase);
      clearDeferredParkedRetry(owned);
      owned.legacyGeneral?.close();
      owned.connection.close();
    }
    if (owners.size === 0) removeRecoveryListeners();
  };
  if (station) {
    releaseRetirement = onStationConnectionRetired(station, release);
    if (!station.isCurrent()) release();
  }
  return release;
}

let pairedFeed: typeof import('./relayedChatFeed') | undefined;
let pairedFeedLoads = false;
const PAIRED_FEED_AGAIN_MS = 10_000;

/**
 * A paired Station answers for one chat at a time; this feed has each chat's
 * stream behind it. It loads with the first paired Station, because the start
 * has none, and then the streams still wanted are opened. Nothing is missed
 * meanwhile: the feed begins by asking where each chat stands.
 */
function loadPairedFeed(): void {
  if (pairedFeedLoads) return;
  pairedFeedLoads = true;
  void import('./relayedChatFeed')
    .then(
      (part) => {
        pairedFeed = part;
      },
      // A Station that is away, or a page from before an update.
      () =>
        new Promise<void>((again) => setTimeout(again, PAIRED_FEED_AGAIN_MS)),
    )
    .then(() => {
      pairedFeedLoads = false;
      reensureRequestedStreams();
    });
}

function connectOrchestrationEventStream(
  apiBase: string,
  authorityKey?: string,
): void {
  const live = activeSources.get(apiBase);
  if (
    live &&
    !live.ended &&
    !live.connection.signal.aborted &&
    boundToRetiredConnection(live)
  ) {
    // #6099: a transport opened with a retired connection keeps "retrying"
    // forever without a request ever leaving the SDK. Replace it; the applied
    // cursor survives in `appliedCursors`, so the new one resumes.
    activeSources.delete(apiBase);
    clearDeferredParkedRetry(live);
    live.legacyGeneral?.close();
    live.legacyGeneral = undefined;
    live.connection.close();
  }
  const source = currentStreamSource(apiBase);
  if (source === null) return;
  const station = source
    ? {
        ...source,
        isCurrent: () => {
          const owner = streamConnections.get(apiBase);
          return owner?.runtimeKey === source.runtimeKey && owner.isCurrent();
        },
      }
    : undefined;
  if (station && !station.isCurrent()) return;
  let existing = activeSources.get(apiBase);
  if (
    authorityKey !== undefined &&
    streamAuthorities.has(apiBase) &&
    streamAuthorities.get(apiBase) !== authorityKey
  ) {
    clearEngineStartWaits(apiBase);
    settleSemanticDeliveryBuffer(apiBase, true);
    if (existing) {
      clearDeferredParkedRetry(existing);
      existing.legacyGeneral?.close();
      existing.connection.close();
    }
    activeSources.delete(apiBase);
    setStreamConnectionState(apiBase, 'interrupted');
    appliedCursors.delete(apiBase);
    streamEpochs.delete(apiBase);
    basesWithSnapshot.delete(apiBase);
    clearSequencedLiveEvents(apiBase);
    existing = undefined;
  }
  if (authorityKey !== undefined || !streamAuthorities.has(apiBase))
    streamAuthorities.set(apiBase, authorityKey);
  if (existing && !existing.ended && !existing.connection.signal.aborted) {
    // A parked stream is alive but waiting for a credential change that may
    // have arrived by a path that never announced it. Ask again at most once
    // per floor interval, deferring rather than dropping a signal that lands
    // inside it — see `PARKED_RETRY_MIN_INTERVAL_MS`.
    if (existing.parked) {
      const wait =
        existing.lastParkedRetryAt +
        PARKED_RETRY_MIN_INTERVAL_MS -
        monotonicNow();
      if (wait <= 0) retryParkedStream(existing);
      else if (existing.deferredParkedRetry === undefined)
        existing.deferredParkedRetry = setTimeout(
          () => retryParkedStream(existing),
          wait,
        );
    }
    return;
  }
  if (existing) activeSources.delete(apiBase);
  const relay = station?.routeKind === 'relay' ? station : undefined;
  if (relay && !pairedFeed) {
    loadPairedFeed();
    return;
  }
  // archive#1092: dedup guard against duplicate/overlapping frames on a
  // sequence-cursor resume. Applying a stale duplicate here would
  // reapply deltas (e.g. `content.text-delta`) into already-updated chat
  // state, not just re-render an already-correct list — unlike
  // `useSessionEventStream`'s eventId-keyed merge, this handler has no
  // independent dedup of its own. Safe unconditionally: a pre-archive#1092 host
  // never sets a frame `id:`, so the guard never drops anything against it.
  const cursor = createStreamCursorTracker();
  const suggestionAuthority =
    station?.requestScope.authorityKey ?? streamAuthorities.get(apiBase);
  const initialLastEventId = appliedCursors.get(apiBase);
  cursor.adopt(initialLastEventId);
  // archive#1225: the FIRST snapshot this stream instance ever receives is
  // always the ordinary connect-time snapshot (a brand-new stream has no
  // `Last-Event-ID` yet, so `resolveStreamResumePlan` always picks the
  // snapshot branch on that very first request) — nothing is stale yet, so
  // no refetch is warranted. Any LATER snapshot on this same stream means
  // the server fell back on a genuine RECONNECT (bounded-gap-exceeded or a
  // stale/evicted cursor); see `applyOrchestrationSnapshot`'s
  // `isReconnectFallback` option for what that triggers.
  //
  // station#2301: "first" is per DOCUMENT, not per stream. A stream that
  // replaces a dead predecessor starts without a cursor, so its first frame
  // is a snapshot — but this document has been showing state since the
  // predecessor's last event, and whatever it missed in between needs exactly
  // the catch-up a reconnect fallback triggers.
  let hasReceivedSnapshot = basesWithSnapshot.has(apiBase);
  let receiving = false;
  // The last frame was a snapshot that restarted this authority's session
  // list read. That read began after the snapshot, so a caught-up marker right
  // behind it has nothing newer to fetch: without this it saw the read in
  // flight, owed another, and every fresh connect read the whole list twice.
  let snapshotRestartedListRead = false;
  // HTTP requests can stay healthy while the event endpoint sends only
  // keepalives. Those bytes satisfy the SDK's silence watchdog, but cannot
  // finish a reconnect. Give replay its own progress deadline.
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  function cancelRecovery() {
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
  }
  function watchRecovery() {
    cancelRecovery();
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined;
      if (
        activeSources.get(apiBase) !== owned ||
        owned.parked ||
        owned.connection.signal.aborted
      )
        return;
      notifyOrchestrationAuthorityChanged(apiBase);
    }, ORCHESTRATION_STREAM_STALL_TIMEOUT_MS);
  }
  sharedOrchestrationStreamRetrying(apiBase);
  const openStream = relay
    ? pairedFeed!.openPairedStationFeed.bind(null, relay)
    : fetchSSE;
  const authenticatedStream = openStream(
    `${apiBase}/api/orchestration/events${streamModes.get(apiBase) ? '?includeGeneral=1' : ''}`,
    {
      authentication: 'required',
      primary: true,
      ...(station ? { requestScope: station.requestScope } : {}),
      initialLastEventId,
      // station#2301: lets the server's stream open/close lines say WHICH
      // document connected — see `clientDocumentSession.ts`.
      headers: {
        'X-Station-Client-Session': CLIENT_DOCUMENT_SESSION_ID,
        ...(streamEpochs.has(apiBase)
          ? { 'X-Station-Stream-Epoch': streamEpochs.get(apiBase)! }
          : {}),
      },
      // archive#1848: a ceiling equal to the initial delay is not a backoff
      // ladder — it is a fixed 2s poll that never decays, so a server that is
      // down, restarting, or refusing keeps receiving ~30 requests/minute from
      // every open client for as long as the app is open. The ceiling is safe
      // to raise only because `fetchSSE` now restarts the ladder after an
      // attempt that actually delivered frames, so an ordinary blip on a
      // healthy stream still reconnects in 2s rather than inheriting a
      // ratcheted-up delay.
      retryDelayMs: 2000,
      maxRetryDelayMs: 30_000,
      stallTimeoutMs: ORCHESTRATION_STREAM_STALL_TIMEOUT_MS,
      onOpen: (response) => {
        if (
          activeSources.get(apiBase) !== owned ||
          owned.connection.signal.aborted ||
          (station && !station.isCurrent())
        )
          return;
        // A snapshot from before the break says nothing about what was missed.
        snapshotRestartedListRead = false;
        if (getStreamConnectionState(apiBase).disruptedSince !== undefined)
          watchRecovery();
        if (
          streamModes.get(apiBase) &&
          response.headers.get('X-Station-General-Stream') !== '1'
        ) {
          streamModes.set(apiBase, false);
          if (generalOwners.has(apiBase)) startLegacyGeneral(apiBase);
        }
        // #4568: Station re-sends every wait still queued after it opens.
        clearEngineStartWaits(apiBase);
        sharedOrchestrationStreamOpened(apiBase, response);
        // In legacy mode the `/events` connection announces its own.
        if (generalOpened.has(apiBase) && streamModes.get(apiBase))
          announceGeneralEventsResumed(apiBase);
        generalOpened.add(apiBase);
      },
      onMessage: (raw: RelayedChatMessage) => {
        if (
          activeSources.get(apiBase) !== owned ||
          owned.connection.signal.aborted
        )
          return;
        if (raw.event !== 'station:general' || streamModes.get(apiBase))
          sharedOrchestrationStreamMessage(apiBase, raw);
        if (raw.event === 'station:general') return;
        const listReadCurrent = snapshotRestartedListRead;
        snapshotRestartedListRead = false;
        if (!receiving) {
          recordReplayConnection(apiBase, 'receiving');
          setStreamConnectionState(apiBase, 'receiving');
          receiving = true;
        }
        if (
          recoveryTimer !== undefined &&
          (raw.event === SERVER_EVENTS.ORCHESTRATION_EVENT ||
            raw.event === 'orchestration:snapshot')
        )
          watchRecovery();
        if (raw.event === ORCHESTRATION_STREAM_CAUGHT_UP_EVENT) {
          // station#2530 review D6: an empty or malformed body is a legitimate
          // wire shape (an older server, a rolling deploy mid-response) — it
          // means no reconcile payload, never a reason to throw inside the SSE
          // handler and drop the connection's whole message loop.
          let caughtUp: Partial<OrchestrationSnapshotPayload> = {};
          if (raw.data) {
            try {
              caughtUp = JSON.parse(
                raw.data,
              ) as Partial<OrchestrationSnapshotPayload>;
            } catch {
              caughtUp = {};
            }
          }
          const knownEpoch = streamEpochs.get(apiBase);
          if (
            caughtUp.epoch &&
            knownEpoch !== undefined &&
            caughtUp.epoch !== knownEpoch
          ) {
            // A retry in place sends the cursor without the epoch (the
            // transport fixes its headers when it is created), so a different
            // store whose head has reached that cursor answers with a replay
            // of its own events. This marker is the first frame to name the
            // store. Discard what the replay applied, as an epoch change on a
            // snapshot does, and replace the transport: without a cursor the
            // server sends a snapshot, which this document handles as a
            // reconnect fallback.
            activeChatsStore.clearConversationActivity(station);
            clearSequencedLiveEvents(apiBase);
            const client = currentStreamQueryClient(
              apiBase,
              station?.requestScope.authorityKey,
            );
            if (client) workObservation(client, station).resetStreamEpoch();
            // Sequences recorded on delegate cards belong to the old store.
            backgroundTasksStore.setStreamEpoch(
              station ?? apiBase,
              caughtUp.epoch,
            );
            settleSemanticDeliveryBuffer(apiBase, true);
            streamEpochs.set(apiBase, caughtUp.epoch);
            appliedCursors.delete(apiBase);
            activeSources.delete(apiBase);
            clearDeferredParkedRetry(owned);
            owned.legacyGeneral?.close();
            owned.connection.close();
            if (setStreamConnectionState(apiBase, 'interrupted'))
              recordReplayConnection(apiBase, 'interrupted');
            connectOrchestrationEventStream(apiBase);
            return;
          }
          if (caughtUp.sessions) {
            applyOrchestrationSnapshot(
              caughtUp as OrchestrationSnapshotPayload,
              {
                apiBase,
                station,
                about: raw.about,
                isReconnectFallback: hasReceivedSnapshot,
                queryClient: currentStreamQueryClient(
                  apiBase,
                  station?.requestScope.authorityKey,
                ),
              },
            );
            const client = currentStreamQueryClient(
              apiBase,
              station?.requestScope.authorityKey,
            );
            if (client)
              for (const session of caughtUp.sessions) {
                if (session.conversationActivity)
                  workObservation(client, station).streamObserved(
                    session.conversationActivity,
                  );
              }
            hasReceivedSnapshot = true;
            basesWithSnapshot.add(apiBase);
          }
          if (parseStreamSequence(raw.id) !== undefined) {
            cursor.adopt(raw.id);
            appliedCursors.set(apiBase, raw.id!);
          }
          if (!listReadCurrent) requestSessionReadModelRefresh(apiBase);
          cancelRecovery();
          setStreamConnectionState(apiBase, 'caught-up');
          recordReplayConnection(apiBase, 'caught-up');
        } else if (raw.event === 'orchestration:snapshot') {
          clearEngineStartWaits(apiBase);
          // A replacement snapshot already contains every durable delta. Reveal
          // locally held text first, then let the snapshot become authoritative.
          settleSemanticDeliveryBuffer(apiBase);
          // A snapshot always replaces local state — adopt its cursor
          // unconditionally rather than gating it through `admit`.
          const payload = JSON.parse(raw.data) as OrchestrationSnapshotPayload;
          const previousEpoch = streamEpochs.get(apiBase);
          if (
            payload.epoch &&
            previousEpoch &&
            payload.epoch !== previousEpoch
          ) {
            activeChatsStore.clearConversationActivity(station);
            clearSequencedLiveEvents(apiBase);
            const client = currentStreamQueryClient(
              apiBase,
              station?.requestScope.authorityKey,
            );
            if (client) workObservation(client, station).resetStreamEpoch();
          }
          // Cards compare host sequences only within one epoch: name it before
          // the snapshot (or any live event after it) is applied.
          if (payload.epoch)
            backgroundTasksStore.setStreamEpoch(
              station ?? apiBase,
              payload.epoch,
            );
          if (payload.epoch) streamEpochs.set(apiBase, payload.epoch);
          cursor.adopt(raw.id);
          if (parseStreamSequence(raw.id) !== undefined)
            appliedCursors.set(apiBase, raw.id!);
          // Nothing at or below this cursor is delivered live: a transcript
          // window served before it may be missing what lies between.
          raiseSequencedLiveFloor(apiBase, parseStreamSequence(raw.id));
          if (!station || station.routeKind === 'host')
            recordReplaySnapshot(apiBase, payload, hasReceivedSnapshot);
          applyOrchestrationSnapshot(payload, {
            apiBase,
            station,
            about: raw.about,
            isReconnectFallback: hasReceivedSnapshot,
            queryClient: currentStreamQueryClient(
              apiBase,
              station?.requestScope.authorityKey,
            ),
          });
          const client = currentStreamQueryClient(
            apiBase,
            station?.requestScope.authorityKey,
          );
          if (client)
            for (const session of payload.sessions) {
              if (session.conversationActivity)
                workObservation(client, station).streamObserved(
                  session.conversationActivity,
                );
            }
          // Overflow compaction replaces non-durable list and inbox hints too.
          if (client) {
            const currentAuthority =
              station?.requestScope.authorityKey ??
              currentStreamAuthorityKey(apiBase, client);
            const scope =
              currentAuthority === undefined
                ? [apiBase]
                : [apiBase, currentAuthority];
            void client.invalidateQueries({
              queryKey: ['orchestration-sessions', ...scope],
            });
            snapshotRestartedListRead = currentAuthority !== undefined;
            void client.invalidateQueries({
              queryKey: ['conversation-inbox', ...scope],
            });
          }
          // What agents did in the gap is not replayed.
          if (client && basesWithSnapshot.has(apiBase)) noteFolders(client);
          hasReceivedSnapshot = true;
          basesWithSnapshot.add(apiBase);
        } else if (
          raw.event === SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED
        ) {
          const frame = JSON.parse(
            raw.data,
          ) as OrchestrationEngineStartWaitFrame;
          if (typeof frame?.threadId === 'string')
            applyEngineStartWaitFrame(apiBase, frame);
        } else if (raw.event === ORCHESTRATION_STREAM_ACTIVITY_EVENT) {
          const payload = JSON.parse(raw.data) as {
            conversation?: import('@kontourai/station-contracts/orchestration').OrchestrationConversationStreamBinding;
          };
          activeChatsStore.applyConversationActivity(
            payload.conversation?.activity,
            ...(station ? [station] : []),
          );
          const client = currentStreamQueryClient(
            apiBase,
            station?.requestScope.authorityKey,
          );
          if (client && payload.conversation?.activity)
            workObservation(client, station).streamObserved(
              payload.conversation.activity,
            );
        } else if (
          raw.event === SERVER_EVENTS.ORCHESTRATION_PROMPT_SUGGESTION
        ) {
          if (!suggestionAuthority || station?.isCurrent() === false) return;
          const client = currentStreamQueryClient(apiBase, suggestionAuthority);
          if (!client) return;
          let frame: { threadId?: unknown; turnId?: unknown; text?: unknown };
          try {
            frame = JSON.parse(raw.data);
          } catch {
            return;
          }
          const text = normalizePromptSuggestion(frame?.text);
          if (
            text &&
            typeof frame.threadId === 'string' &&
            typeof frame.turnId === 'string'
          ) {
            client.setQueryData<string | null>(
              promptSuggestionKey(
                apiBase,
                suggestionAuthority,
                frame.threadId,
                frame.turnId,
              ),
              (previous) => (previous === undefined ? text : previous),
            );
          }
        } else if (raw.event === SERVER_EVENTS.ORCHESTRATION_EVENT) {
          // The feed of a paired Station has done this for each chat: their
          // sequences arrive interleaved.
          if (!relay && !cursor.admit(raw.id)) return;
          if (parseStreamSequence(raw.id) !== undefined)
            appliedCursors.set(apiBase, raw.id!);
          // archive#1410: the frame is a wrapper, not a bare event — the
          // server attaches a completed turn's provenance envelope as a
          // SIBLING of `event` so the canonical event itself stays untouched.
          // Typed `unknown` all the way to the render boundary, which is the
          // only place that decides whether this build can read it.
          const payload = JSON.parse(raw.data) as {
            event: OrchestrationEvent;
            provenance?: unknown;
            conversation?: import('@kontourai/station-contracts/orchestration').OrchestrationConversationStreamBinding;
          };
          handleOrchestrationEvent(
            apiBase,
            payload.event,
            payload.provenance,
            payload.conversation,
            parseStreamSequence(raw.id),
            station,
          );
          const client = currentStreamQueryClient(
            apiBase,
            station?.requestScope.authorityKey,
          );
          if (client && payload.conversation?.activity)
            workObservation(client, station).streamObserved(
              payload.conversation.activity,
            );
          refreshSessionReadModelOnFact(apiBase, payload.event);
          if (client) noteFolders(client, payload.event);
        } else if (
          raw.event ===
            SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED ||
          raw.event === SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED
        ) {
          // archive#4054: this frame carries no claim beyond "re-read the
          // server projection". In particular, the client must not turn
          // `lastEventAt` into a second silence detector; the watchdog's
          // narrower progress derivation is serialized on that projection.
          requestSessionReadModelRefresh(apiBase);
          if (
            raw.event === SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED
          ) {
            const projection = JSON.parse(raw.data) as {
              threadId?: unknown;
              reason?: unknown;
            } | null;
            if (
              projection?.reason === ATTACHED_SESSION_CONTINUATION_REFRESH &&
              typeof projection.threadId === 'string'
            ) {
              const authority = station?.requestScope.authorityKey;
              const client = currentStreamQueryClient(apiBase, authority);
              if (client) {
                const exact = {
                  queryKey: orchestrationQueries.session(projection.threadId)
                    .queryKey,
                  exact: true,
                };
                // A read already in flight may have started before commit.
                // Only a new read can observe the published boundary.
                void client.cancelQueries(exact).then(() => {
                  if (currentStreamQueryClient(apiBase, authority) === client)
                    void client.invalidateQueries(exact);
                });
              }
            }
          }
        } else if (raw.event === SERVER_EVENTS.READ_MARKERS_CHANGED) {
          // #3075: this person read something on another client. Re-read the
          // server's answer; the frame itself says nothing more.
          const client = currentStreamQueryClient(
            apiBase,
            station?.requestScope.authorityKey,
          );
          if (client)
            requestReadStateRefresh(
              client,
              apiBase,
              station?.requestScope.authorityKey ??
                currentStreamAuthorityKey(apiBase, client),
            );
        }
      },
      // `fetchSSE` owns transient retry. Keep its single-flight entry until it
      // reaches a terminal stop: deleting it here makes a remount during the
      // backoff window create a second stream while this one is still live and
      // scheduled to reconnect. Both streams then replay and apply the same
      // orchestration events.
      onError: (error) => {
        if (
          activeSources.get(apiBase) !== owned ||
          owned.connection.signal.aborted
        )
          return;
        clearEngineStartWaits(apiBase);
        cancelRecovery();
        receiving = false;
        if (setStreamConnectionState(apiBase, 'interrupted'))
          recordReplayConnection(apiBase, 'interrupted');
        try {
          // Reveal partial text before the transport waits out its backoff.
          settleSemanticDeliveryBuffer(apiBase, false);
          sharedOrchestrationStreamFailed(apiBase, error);
        } catch (notificationError) {
          // This callback runs inside the SDK's catch. Let its retry or
          // credential-park logic finish even if a reader fails to update.
          console.error(
            '[orchestration] could not notify readers about the interrupted stream',
            notificationError,
          );
        }
        // #6099: the connection this transport was opened with retired (its
        // scope is refused before fetch), so no retry of it can succeed.
        // Replace it once the SDK's catch has unwound.
        if (boundToRetiredConnection(owned))
          queueMicrotask(() => {
            if (activeSources.get(apiBase) === owned)
              connectOrchestrationEventStream(apiBase);
          });
      },
      // station#2301: a TERMINAL (401/403) failure parks this stream IN PLACE,
      // still registered, until the SDK's origin-scoped credential wake
      // (`notifyCredentialChanged`, fired by `ApiBaseContext` when the saved
      // credential changes) or an explicit `retry()` resumes it. It used to
      // `close()` and drop the entry instead, which aborted before the SDK
      // could register that wake — so fixing the credential recovered nothing,
      // and the dock sat on "Connection needs attention" until an app restart.
      //
      // archive#1094's concern still holds and is why the entry is KEPT: a
      // parked stream that had been dropped from `activeSources` would be an
      // orphan — unreachable to close, yet woken by a credential change to
      // replay against its stale cursor beside whatever stream a later ensure
      // created. Keeping it registered makes it the one owner, so no second
      // stream is ever created while it waits.
      //
      // Resuming in place keeps this stream's cursor. That assumes the new
      // credential is the same principal's; if it is not, the server still
      // gates every replayed event by the NEW request's authority.
      onTerminal: (error) => {
        if (
          activeSources.get(apiBase) !== owned ||
          owned.connection.signal.aborted
        )
          return;
        sharedOrchestrationStreamFailed(apiBase, error, true);
        // fetchSSE invokes onError first. Cancel its deferred transient flush:
        // a terminal 401/403 means authority was lost, so hidden content is
        // discarded rather than projected into a later replacement owner.
        settleSemanticDeliveryBuffer(apiBase, true);
        recordReplayConnection(apiBase, 'closed');
        setStreamConnectionState(apiBase, 'closed');
        owned.parked = true;
        // The floor counts from the rejection, so the first recovery signal
        // after a 401 does not immediately repeat it.
        owned.lastParkedRetryAt = monotonicNow();
      },
      onRetry: () => {
        if (
          activeSources.get(apiBase) !== owned ||
          owned.connection.signal.aborted
        )
          return;
        sharedOrchestrationStreamRetrying(apiBase);
        // A tab opened in the background read its lists long before this,
        // its first open: it owes them the same notice.
        generalOpened.add(apiBase);
        // #6937: a tab shown again is behind until the server says otherwise.
        if (getStreamConnectionState(apiBase).phase === 'interrupted')
          setStreamConnectionState(apiBase, 'receiving');
        // A deferred retry still pending re-checks `parked` before it fires.
        owned.parked = false;
      },
    },
  );

  const owned: OwnedStream = {
    connection: authenticatedStream,
    ...(source ? { source } : {}),
    parked: false,
    lastParkedRetryAt: 0,
    deferredParkedRetry: undefined,
    ended: false,
  };
  activeSources.set(apiBase, owned);
  if (generalOwners.has(apiBase) && !streamModes.get(apiBase))
    startLegacyGeneral(apiBase);
  // station#2301 review (L1): the abort signal covers every abort, but the
  // loop can also end by REJECTING — a callback above throwing inside the
  // SDK's catch — without aborting. Either way the connection is gone.
  void authenticatedStream.completed.then(
    () => {
      cancelRecovery();
      owned.ended = true;
      owned.legacyGeneral?.close();
      owned.legacyGeneral = undefined;
      if (activeSources.get(apiBase) === owned)
        sharedOrchestrationStreamFailed(
          apiBase,
          new Error('Orchestration stream ended'),
        );

      clearDeferredParkedRetry(owned);
    },
    (error: unknown) => {
      cancelRecovery();
      owned.ended = true;
      owned.legacyGeneral?.close();
      owned.legacyGeneral = undefined;
      clearDeferredParkedRetry(owned);
      // A retired transport can finish unwinding after its replacement has
      // caught up. Its late failure must not strand that live feed's status.
      if (activeSources.get(apiBase) !== owned) return;
      if (!owned.parked) watchRecovery();
      sharedOrchestrationStreamFailed(apiBase, error);
      // Not silent: the dock must stop claiming a live feed, and whatever
      // threw is a defect worth seeing. The next recovery signal replaces it.
      if (setStreamConnectionState(apiBase, 'interrupted'))
        recordReplayConnection(apiBase, 'interrupted');
      console.error(
        '[orchestration] event stream ended unexpectedly; waiting to reconnect',
        error,
      );
    },
  );
}

function startLegacyGeneral(apiBase: string): void {
  const station = streamConnections.get(apiBase);
  if (station && station.routeKind !== 'host') return;
  const owned = activeSources.get(apiBase);
  if (!owned || owned.legacyGeneral) return;
  const current = () =>
    activeSources.get(apiBase) === owned &&
    owned.legacyGeneral === legacy &&
    !legacy.signal.aborted;
  // General events have no replay cursor, so do not wait for orchestration.
  const legacy = fetchSSE(`${apiBase}/events`, {
    authentication: 'required',
    primary: true,
    ...(station ? { requestScope: station.requestScope } : {}),
    headers: { 'X-Station-Client-Session': CLIENT_DOCUMENT_SESSION_ID },
    retryDelayMs: 3000,
    maxRetryDelayMs: 30_000,
    onOpen: () => {
      if (!current()) return;
      if (generalOpened.has(`legacy:${apiBase}`))
        announceGeneralEventsResumed(apiBase);
      generalOpened.add(`legacy:${apiBase}`);
    },
    // Held back until now, as for the main stream above.
    onRetry: () => {
      if (current()) generalOpened.add(`legacy:${apiBase}`);
    },
    onMessage: (message) => {
      if (!current()) return;
      sharedOrchestrationStreamMessage(apiBase, {
        event: 'station:general',
        data: JSON.stringify({ event: message.event, data: message.data }),
      });
    },
  });
  owned.legacyGeneral = legacy;
}
