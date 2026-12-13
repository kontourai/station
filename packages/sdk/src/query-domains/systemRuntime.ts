import type {
  AuthStatus,
  UserIdentity,
} from '@kontourai/station-contracts/auth';
import type {
  FleetRoutingReceiptPage,
  FleetServeReceiptPage,
} from '@kontourai/station-contracts/fleet-routing-receipt';
import { isTerminalConnectionStatus } from '@kontourai/station-contracts/http';
import type {
  CliPresenceEvidence,
  DevicePresentation,
  ExternalEngineReadinessProjection,
  HomeRecoveryDisclosure,
  SelfUpdateUnavailableCode,
  ServiceUpdateProgress,
  SystemRuntimeIdentity,
  UpdateProvenanceIssue,
} from '@kontourai/station-contracts/system-status';
import type { TroubleshootPrepareRequest } from '@kontourai/station-contracts/troubleshoot';
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback } from 'react';
import { _getApiBase } from '../api';
import { StationHttpError, StationRequestAuthorityError } from '../client/http';
import { prepareTroubleshoot } from '../client/troubleshoot';
import {
  type MutationOptions,
  PERSISTED_QUERY_GC_TIME_MS,
  type QueryConfig,
  useApiQuery,
} from '../query-core';
import { parseServerUpdateState } from '../system-update-status-parser';
import {
  applyCoreUpdate,
  fetchAuthStatus,
  fetchBranding,
  fetchFleetRoutingReceiptsForStation,
  fetchFleetServeReceiptsForStation,
  fetchMonitoringMetrics,
  fetchMonitoringStats,
  fetchServerCapabilities,
  renewAuth,
  requestCoreUpdateStatus,
  requestServerUpdateAction,
  requestServerUpdateRunningTurns,
  requestServerUpdateState,
  requestServiceUpdateProgress,
  requestSystemStatus,
  type ServerUpdateAction,
  verifyBedrockConnection,
  verifyManagedRuntimeConnection,
} from './systemRuntimeRequests';

export {
  applyCoreUpdate,
  fetchAuthStatus,
  fetchBranding,
  fetchFleetRoutingReceiptsForStation,
  fetchFleetServeReceiptsForStation,
  fetchMonitoringEvents,
  fetchMonitoringEventWindow,
  fetchMonitoringMetrics,
  fetchMonitoringStats,
  fetchServerCapabilities,
  renewAuth,
  requestCoreUpdateStatus,
  requestServerUpdateAction,
  requestServerUpdateRunningTurns,
  requestServerUpdateState,
  requestServiceUpdateProgress,
  requestSystemIdentity,
  requestSystemStatus,
  type ServerUpdateAction,
  verifyBedrockConnection,
  verifyManagedRuntimeConnection,
} from './systemRuntimeRequests';

export interface SystemPrerequisite {
  id: string;
  name: string;
  description: string;
  status: 'installed' | 'error' | 'missing';
  category: 'required' | 'optional';
  source?: string;
  reason?: 'timed_out';
  installGuide?: { steps: string[]; commands?: string[] };
}

/**
 * Build provenance for the answering instance, as far as it could establish
 * it. Every field is independently optional (station#1085) — the packaged
 * desktop shell and a CLI instance started without a build manifest supply
 * different subsets, and a partial answer is more useful than none.
 */
export interface SystemBuildProvenance {
  fullSha?: string;
  shortSha?: string;
  shaSource?: 'build-stamp' | 'checkout';
  branch?: string;
  builtAt?: string;
  ageSeconds?: number;
  instanceId?: string;
  bootId?: string;
  channel?: string;
  dirty?: boolean;
}

export interface SystemStatus {
  homeRecovery?: HomeRecoveryDisclosure;
  build?: SystemBuildProvenance;
  /**
   * The answering instance's own endpoint identity (#2551): bound listen
   * host/port and configured public origins, as far as the route host
   * supplies them. Absent entirely when the host supplies no endpoint facts.
   */
  server?: {
    host?: string;
    port?: number;
    publicOrigins?: string[];
  };
  prerequisites?: SystemPrerequisite[];
  /**
   * Discovery is intentionally off the status hot path. `pending` means no
   * verified snapshot exists yet; `stale` means the prior snapshot is being
   * served while a background refresh runs.
   */
  prerequisitesState?: 'pending' | 'ready' | 'stale';
  acp: {
    connected: boolean;
    connections: Array<{ id: string; status: string }>;
  };
  providers?: {
    configuredChatReady?: boolean;
    configured: Array<{
      id: string;
      type: string;
      enabled: boolean;
      capabilities?: string[];
    }>;
    detected: {
      ollama: boolean;
      bedrock: boolean;
    };
  };
  clis: Record<string, boolean>;
  cliPresence?: Record<string, CliPresenceEvidence>;
  /**
   * Which machine is reading this status (station#3843 §1). Optional only
   * because an older route host does not serve it; a consumer that gets
   * `undefined` makes NO device claim rather than assuming either class.
   */
  devicePresentation?: DevicePresentation;
  externalEngines?: ExternalEngineReadinessProjection[];
  developerServices?: Array<{
    id: 'git' | 'github' | 'gitlab';
    name: string;
    state: 'ready' | 'not_installed' | 'sign_in_required' | 'error';
    detail: string;
    command?: string;
  }>;
  capabilities?: Record<
    string,
    {
      ready: boolean;
      source: string | null;
      /**
       * Specific, actionable cause recorded by the producer when `ready` is
       * false — e.g. the `terminal` capability's node-pty load failure
       * (station#1244). Absent when nothing specific was observed.
       */
      reason?: string;
    }
  >;
  recommendation?: {
    code?:
      | 'configured-chat-ready'
      | 'configured-no-chat'
      | 'detected-provider'
      | 'runtime-only'
      | 'unconfigured';
    type: 'providers' | 'runtimes' | 'connections';
    actionLabel: string;
    title: string;
    detail: string;
    detectedProviderType?: string;
    detectedProviderLabel?: string;
  };
  ready: boolean;
}

export interface AuthStatusData extends AuthStatus {
  user: UserIdentity | null;
}

export interface MonitoringAgentStat {
  slug: string;
  name: string;
  status: 'idle' | 'active' | 'running';
  model: string;
  conversationCount: number;
  messageCount: number;
  // No `cost` (#463): nothing prices an agent's usage on this route. Older
  // Stations sent an unmeasured `cost: 0`.
  healthy?: boolean;
}

export interface MonitoringStatsData {
  agents: MonitoringAgentStat[];
  summary: {
    totalAgents: number;
    activeAgents: number;
    runningAgents: number;
    totalMessages: number;
    // No `totalCost` (#463): it summed the unmeasured per-agent `cost: 0`.
  };
}

export interface MonitoringMetric {
  agentSlug: string;
  messageCount: number;
  conversationCount: number;
  /**
   * Sum of the priced completions' cost. Absent when none was priced: an
   * unpriced completion is unknown spend, not free (#463).
   */
  totalCost?: number;
  /** Completions with no price, which `totalCost` therefore leaves out. */
  unpricedCount?: number;
}

export interface BrandingData {
  appName: string;
  logo: { src: string; alt?: string } | null;
  /**
   * White-label overrides exactly as the branding provider returned them:
   * by convention flat `--k-*` keys for both modes and per-mode `dark` /
   * `light` objects. `unknown` because nothing on the way validates it —
   * a consumer must parse it before use (Station's UI does, in
   * `src-ui/src/lib/branding-theme.ts`).
   */
  theme: unknown;
  welcomeMessage: string | null;
}

export interface ServerCapabilities {
  runtime?: string;
  voice?: {
    stt?: import('../voice/types').ProviderCapability[];
    tts?: import('../voice/types').ProviderCapability[];
  };
  context?: {
    providers?: Array<{
      id: string;
      name: string;
      visibleOn?: string[];
    }>;
  };
  scheduler?: boolean;
  /**
   * Facts supplied by the answering deployment, rather than Station's static
   * build/handshake capability registry. This namespace is optional because
   * clients can connect to servers released before deployment capabilities.
   */
  deployment?: {
    features?: Partial<
      Record<DeploymentCapabilityId, { state: DeploymentCapabilityState }>
    >;
  };
}

export type DeploymentCapabilityId = 'web-push' | 'scheduler';
export type DeploymentCapabilityState = 'supported' | 'unsupported' | 'unknown';

/**
 * An absent, future, or malformed deployment fact must not authorize work.
 * This gives newer clients a safe answer from older servers while preserving
 * forward compatibility for capability IDs added later.
 */
export function getDeploymentCapabilityState(
  capabilities: ServerCapabilities | undefined,
  id: DeploymentCapabilityId,
): DeploymentCapabilityState {
  const state = capabilities?.deployment?.features?.[id]?.state;
  return state === 'supported' || state === 'unsupported' || state === 'unknown'
    ? state
    : 'unknown';
}

export interface CoreUpdateStatus {
  currentHash?: string;
  remoteHash?: string;
  branch?: string;
  behind?: number;
  ahead?: number;
  updateAvailable: boolean;
  noUpstream?: boolean;
  /**
   * How this install was made — absent on servers older than station#1624.
   * `archive` is a prebuilt release archive; `archive-service` is one the
   * Station service's fixed launcher runs, which can update itself (#2675).
   */
  installKind?:
    | 'source-checkout'
    | 'desktop-bundle'
    | 'archive'
    | 'archive-service'
    | 'unknown';
  /**
   * Release channel the install tracks: a stamped bundle's channel (e.g.
   * "nightly"), or a release archive's ring (stable, preview, nightly).
   */
  channel?: string;
  /**
   * What applying an update means here. `service-update` queues an update for
   * the service's launcher (`archive-service`); `station-upgrade` means the
   * host updates the install with `station upgrade`.
   */
  applyMethod?:
    | 'git-pull'
    | 'reinstall'
    | 'self-update'
    | 'service-update'
    | 'station-upgrade';
  /** A release archive's running version (e.g. "0.7.0-nightly.12"). */
  currentVersion?: string;
  /** The newest version the archive's verified release manifest names. */
  latestVersion?: string;
  /**
   * What a release archive's check established: `verified` (the signed
   * manifest verified against the pinned keys), `unreachable`, `unverified`
   * (it arrived but did not verify), or `not-recorded` (the install records
   * no public manifest). Absent for other install kinds and older servers.
   */
  releaseCheck?: 'verified' | 'unreachable' | 'unverified' | 'not-recorded';
  /**
   * The service launcher's update progress for an `archive-service` install:
   * an update under way, or the last one's outcome. Absent otherwise.
   */
  serviceUpdate?: ServiceUpdateProgress;
  /**
   * #3851: the server takes separate download and restart requests (and
   * apply-when-idle), so a client offers Download, then Restart. Absent on
   * older servers, which keep the one-click update.
   */
  stagedUpdates?: true;
  /**
   * The channel remote could not be queried. A disclosed warning state, not
   * an `error`: `error` makes the request throw and would hide the install
   * provenance the server just reported.
   */
  remoteUnreachable?: boolean;
  message?: string;
  error?: string;
  /**
   * The answering server's identity, when the server could state a complete
   * one. Null on older servers and on a server that cannot prove its own
   * triple — never inferred.
   */
  serverIdentity?: SystemRuntimeIdentity | null;
  /** Why this install cannot state its update provenance; null otherwise. */
  provenanceIssue?: UpdateProvenanceIssue | null;
  /**
   * The provenance detail or caught comparison diagnostic a message may have
   * summarized. Filesystem paths live here, deliberately not in `message`.
   */
  technicalDetail?: string | null;
  /**
   * Why this server refuses to apply an update to itself, as human text: for
   * a desktop bundle, straight from the server's eligibility resolver; for a
   * source checkout under the installed service, the stop/upgrade/start
   * remedy. Null when applying is not refused (or on older servers). Any
   * non-null value closes the apply offer.
   */
  selfUpdateUnavailableReason?: string | null;
  /**
   * The same refusal as a code a client can branch on. Null when there is no
   * refusal, on older servers, and for a code this SDK does not know.
   */
  selfUpdateUnavailableCode?: SelfUpdateUnavailableCode | null;
}

/** Correlates an accepted git-pull restart with its detached watchdog. */
export interface CoreUpdateRestartExpectation {
  expectedHash: string;
  expectedInstanceId: string;
  deadlineAt: string;
}

/**
 * Durable outcome written by the self-update watchdog. `unavailable` is an
 * explicit failure-to-verify state, never a substitute for `verified`.
 */
export type CoreUpdateRestartStatus =
  | { status: 'unavailable' }
  | ({ status: 'pending'; resolvedAt?: never } & CoreUpdateRestartExpectation)
  | ({
      status: 'verified' | 'failed';
      resolvedAt: string;
    } & CoreUpdateRestartExpectation);

/**
 * Poll cadence (ms) used while system prerequisite discovery is still
 * `pending`. The status route serves an all-false placeholder snapshot
 * while async probes (CLI availability, Ollama reachability, external-engine
 * readiness) are in flight; without polling, a query that resolves with that
 * placeholder never refetches until something else invalidates the cache.
 * Polling continues until the server publishes a settled (`ready`/`stale`)
 * snapshot, after which the caller's `pollInterval` (or `false`) applies.
 */
const SYSTEM_STATUS_PENDING_POLL_MS = 1_500;

/**
 * archive#3444: the terminal/transient split of `pollUnlessTerminal` below.
 * A credential failure (401/403) rejects every retry identically, so
 * polling it every 5s is a request the server will refuse forever. Anything
 * else (network failure, a transient 5xx) keeps the flat 5s cadence.
 */
export function resolveSystemStatusRefetchInterval(
  query: { state: { status: string; data?: SystemStatus; error?: unknown } },
  pollInterval?: number,
): number | false {
  if (query.state.status === 'error') return pollUnlessTerminal(query, 5_000);
  if (query.state.data?.prerequisitesState === 'pending') {
    return SYSTEM_STATUS_PENDING_POLL_MS;
  }
  return pollInterval ?? false;
}

/**
 * archive#3444: the per-attempt sibling of the refetch-interval split above —
 * without it, a 401/403 still burned `retry: 2`'s two extra attempts (three
 * requests) before the interval resolver even got a say, on a status that
 * rejects every one of them identically. Same pattern as
 * `shouldRetryLayoutCatalog` (`workspaceProjects.ts`).
 */
export function shouldRetrySystemStatus(
  failureCount: number,
  error: Error,
): boolean {
  if (
    error instanceof StationHttpError &&
    isTerminalConnectionStatus(error.status)
  ) {
    return false;
  }
  return failureCount < 2;
}

export function useSystemStatusQuery(
  pollInterval?: number,
  config?: QueryConfig<SystemStatus>,
) {
  return useQuery({
    queryKey: ['system-status'],
    queryFn: ({ signal }) => requestSystemStatus(undefined, signal),
    refetchInterval: (query) =>
      resolveSystemStatusRefetchInterval(query, pollInterval),
    staleTime: config?.staleTime ?? 10_000,
    // System status is persisted for an offline shell, but it is also the
    // source of truth for first-run readiness. Always revalidate it when the
    // app mounts so a connection completed outside the current page lifetime
    // cannot leave a restored "setup needed" snapshot covering a ready app.
    refetchOnMount: 'always',
    // station#1223: see PERSISTED_QUERY_GC_TIME_MS.
    gcTime: config?.gcTime ?? PERSISTED_QUERY_GC_TIME_MS,
    enabled: config?.enabled ?? true,
    retry: shouldRetrySystemStatus,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
  });
}

export function useAuthStatusQuery(config?: QueryConfig<AuthStatusData>) {
  return useApiQuery(['auth-status'], (signal) => fetchAuthStatus(signal), {
    staleTime: config?.staleTime ?? 30_000,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

export function useRenewAuthMutation(
  options?: MutationOptions<{ success: boolean; error?: string }, void>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => renewAuth(),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['auth-status'] });
      options?.onSuccess?.(data, undefined);
    },
    onError: (error) => {
      options?.onError?.(error as Error, undefined);
    },
  });
}

export function useVerifyBedrockMutation(
  options?: MutationOptions<
    { verified: boolean; error?: string },
    string | undefined
  >,
) {
  return useMutation({
    mutationFn: async (region?: string) => verifyBedrockConnection(region),
    onSuccess: (data, region) => {
      options?.onSuccess?.(data, region);
    },
    onError: (error, region) => {
      options?.onError?.(error as Error, region);
    },
  });
}

export function useVerifyManagedRuntimeMutation(
  options?: MutationOptions<
    { verified: boolean; error?: string },
    string | undefined
  >,
) {
  return useMutation({
    mutationFn: async (region?: string) =>
      verifyManagedRuntimeConnection(region),
    onSuccess: (data, region) => {
      options?.onSuccess?.(data, region);
    },
    onError: (error, region) => {
      options?.onError?.(error as Error, region);
    },
  });
}

/**
 * The engines a registry re-check observed, in the order they were observed.
 * A status reply answers the look the host had when it began; if a re-check
 * observed an engine after that request started, the reply is older than the
 * observation for that engine and must not take its row back (a delayed reply
 * would otherwise offer Install over an engine the re-check just found).
 * Kept per client and host, so only the readers of that host's status see it.
 */
interface EngineObservationBook {
  sequence: number;
  rows: Map<
    string,
    { sequence: number; engine: ExternalEngineReadinessProjection }
  >;
}
const engineObservationBooks = new WeakMap<
  QueryClient,
  EngineObservationBook
>();

function engineObservationBook(client: QueryClient): EngineObservationBook {
  let book = engineObservationBooks.get(client);
  if (!book) {
    book = { sequence: 0, rows: new Map() };
    engineObservationBooks.set(client, book);
  }
  return book;
}

function observationRowKey(apiBase: string, engineId: string): string {
  return `${apiBase}\u0000${engineId}`;
}

function replaceObservedEngines(
  status: SystemStatus,
  engines: readonly ExternalEngineReadinessProjection[],
): SystemStatus {
  const observed = new Set(engines.map((engine) => engine.engineId));
  return {
    ...status,
    externalEngines: [
      ...(status.externalEngines ?? []).filter(
        (engine) => !observed.has(engine.engineId),
      ),
      ...engines,
    ],
  };
}

/** `status`, with every engine a re-check observed after `startedAt` kept. */
function keepNewerObservations(
  client: QueryClient,
  apiBase: string,
  startedAt: number,
  status: SystemStatus,
): SystemStatus {
  const newer: ExternalEngineReadinessProjection[] = [];
  for (const [key, row] of engineObservationBook(client).rows) {
    if (key.startsWith(`${apiBase}\u0000`) && row.sequence > startedAt) {
      newer.push(row.engine);
    }
  }
  return newer.length > 0 ? replaceObservedEngines(status, newer) : status;
}

export function useSystemStatusForApiBaseQuery(
  apiBase: string,
  pollInterval?: number,
  config?: QueryConfig<SystemStatus>,
) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['system-status', apiBase],
    queryFn: async ({ signal }) => {
      const startedAt = engineObservationBook(queryClient).sequence;
      return keepNewerObservations(
        queryClient,
        apiBase,
        startedAt,
        await requestSystemStatus(apiBase, signal),
      );
    },
    refetchInterval: (query) =>
      resolveSystemStatusRefetchInterval(query, pollInterval),
    staleTime: config?.staleTime ?? 10_000,
    // The active-host query is persisted for offline shell rendering, but its
    // readiness fields must be revalidated whenever the app mounts. Otherwise
    // a fresh cached "setup needed" snapshot can cover a host that became
    // chat-ready between page lifetimes.
    refetchOnMount: 'always',
    // station#1223: see PERSISTED_QUERY_GC_TIME_MS.
    gcTime: config?.gcTime ?? PERSISTED_QUERY_GC_TIME_MS,
    enabled: !!apiBase && (config?.enabled ?? true),
    // fix-round M-3: this is the query behind the connect/pairing screen —
    // where a stale or rejected credential is the single most common error —
    // so it gets the same terminal-stop treatment as `useSystemStatusQuery`
    // above, not a plain fixed count that burns two more requests against a
    // 401/403 that will reject every one of them identically.
    retry: shouldRetrySystemStatus,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
  });
}

/**
 * The device-presentation projection, read from the status query that is
 * already in flight for `apiBase` — never a second request and never a
 * second derivation (station#3843 §1).
 *
 * `undefined` means "the server has not said yet" (still loading, an error,
 * or a route host too old to serve the projection). Every consumer must
 * treat that as NO CLAIM and render the affordance exactly as it renders it
 * for the host, rather than defaulting to a device class: telling someone
 * sitting at the host to "run this on <name>", or handing a phone a shell
 * command as if it were local, are both sentences nobody computed.
 */
export function useDevicePresentation(
  apiBase: string,
): DevicePresentation | undefined {
  return useSystemStatusForApiBaseQuery(apiBase).data?.devicePresentation;
}

/**
 * Forces a genuinely new `/api/system/status` attempt for `apiBase`, even while
 * one is already in flight.
 *
 * `refetch()` alone is not enough in the case that matters most. query-core
 * gates its cancel-and-restart path on `state.data !== undefined`
 * (`query.ts`'s `fetch()`); a query that has never successfully loaded — the
 * never-connected, still-pending case behind Station's connect screen — has no
 * data, so a mid-flight `refetch()` falls through to `continueRetry()` and
 * simply re-attaches to the attempt already running. No new request is made.
 * A "Retry" button wired straight to `refetch()` is therefore a no-op in
 * exactly the state a user is most likely to press it, while the label
 * cheerfully reads "Retrying...".
 *
 * Cancelling first tears down the in-flight retryer so the refetch has to
 * start over. Cancelling an idle query is a no-op, so this is equally safe to
 * call from an error state, where plain `refetch()` would already have worked.
 */
export function useForceRefetchSystemStatus(apiBase: string) {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    const queryKey = ['system-status', apiBase];
    await queryClient.cancelQueries({ queryKey });
    await queryClient.refetchQueries({ queryKey });
  }, [queryClient, apiBase]);
}

/**
 * Puts the engines one registry re-check observed where
 * `useSystemStatusForApiBaseQuery` readers see them: each observed engine
 * replaces its row in the cached status, and every other row stays. The host
 * keeps its last discovery for up to a minute, so a plain status read right after
 * something changed what is installed can answer from before the change; the
 * re-check's own observation is the evidence made after it.
 */
export function useApplyEngineObservation(apiBase: string) {
  const queryClient = useQueryClient();
  return useCallback(
    (engines: readonly ExternalEngineReadinessProjection[]) => {
      // Recorded before the cache is written: a status request that began
      // earlier compares against this when its reply arrives.
      const book = engineObservationBook(queryClient);
      book.sequence += 1;
      for (const engine of engines) {
        book.rows.set(observationRowKey(apiBase, engine.engineId), {
          sequence: book.sequence,
          engine,
        });
      }
      queryClient.setQueryData<SystemStatus>(
        ['system-status', apiBase],
        (status) => (status ? replaceObservedEngines(status, engines) : status),
      );
    },
    [queryClient, apiBase],
  );
}

const MONITORING_STATS_POLL_MS = 5_000;

/**
 * Same terminal/transient vocabulary as `fetchSSE`'s `classifySseFailure`
 * (`client/http.ts`): a credential failure (401/403) cannot clear by polling
 * again, so it stops the poll instead of retrying it forever beside a stream
 * that already stopped (archive#3436). Anything else (network failure, a
 * transient 5xx) keeps the query's cadence rather than going silent. Every
 * REST poll beside a stream shares this one split (archive#3444).
 */
function pollUnlessTerminal(
  query: { state: { status: string; error?: unknown } },
  cadenceMs: number,
): number | false {
  return query.state.status === 'error' &&
    query.state.error instanceof StationHttpError &&
    isTerminalConnectionStatus(query.state.error.status)
    ? false
    : cadenceMs;
}

export function resolveMonitoringStatsRefetchInterval(query: {
  state: { status: string; error?: unknown };
}): number | false {
  return pollUnlessTerminal(query, MONITORING_STATS_POLL_MS);
}

export function useMonitoringStatsQuery(
  config?: QueryConfig<MonitoringStatsData | null>,
) {
  return useQuery({
    queryKey: ['monitoring-stats'],
    queryFn: ({ signal }) => fetchMonitoringStats(signal),
    refetchInterval: (query) => resolveMonitoringStatsRefetchInterval(query),
    // The interval above already re-polls transient failures on its own
    // cadence; per-attempt retry would pile extra requests on top of that
    // during exactly the window this fix bounds.
    retry: false,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

export function useMonitoringMetricsQuery(
  range: 'today' | 'week' | 'month' | 'all',
  config?: QueryConfig<MonitoringMetric[]>,
) {
  return useQuery({
    queryKey: ['monitoring-metrics', range],
    queryFn: ({ signal }) => fetchMonitoringMetrics(range, signal),
    refetchInterval: 30_000,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

const FLEET_RECEIPTS_POLL_MS = 30_000;

/**
 * Shared by both fleet receipt queries below. Both fetchers preserve the
 * response status as a `StationHttpError` (`fetchFleetReceipts`,
 * `systemRuntimeRequests.ts`) so a 401/403 can be told apart from any other
 * failure.
 */
export function resolveFleetReceiptsRefetchInterval(query: {
  state: { status: string; error?: unknown };
}): number | false {
  return pollUnlessTerminal(query, FLEET_RECEIPTS_POLL_MS);
}

/**
 * #98: the web half of the receipt surface. Same fetcher contract as
 * `station operate`'s pane: a failed read surfaces as an error, never as an
 * empty list.
 */
export function useFleetRoutingReceiptsQuery(
  limit?: number,
  config?: QueryConfig<FleetRoutingReceiptPage>,
) {
  return useQuery({
    queryKey: ['fleet-routing-receipts', limit ?? null],
    queryFn: ({ signal }) => fetchFleetRoutingReceiptsForStation(limit, signal),
    refetchInterval: (query) => resolveFleetReceiptsRefetchInterval(query),
    retry: false,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

/** The serving half of the receipt surface; same failure contract. */
export function useFleetServeReceiptsQuery(
  limit?: number,
  config?: QueryConfig<FleetServeReceiptPage>,
) {
  return useQuery({
    queryKey: ['fleet-serve-receipts', limit ?? null],
    queryFn: ({ signal }) => fetchFleetServeReceiptsForStation(limit, signal),
    refetchInterval: (query) => resolveFleetReceiptsRefetchInterval(query),
    retry: false,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

export function useBrandingQuery(config?: QueryConfig<BrandingData>) {
  return useApiQuery(['branding'], (signal) => fetchBranding(signal), {
    staleTime: config?.staleTime ?? 5 * 60 * 1000,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

/**
 * Optional correlation scope for the source-update check (update-ux PR4).
 * Both fields are secret-free: no credential or credential-evidence object
 * may enter the query key or these callbacks.
 */
export interface CoreUpdateStatusScope {
  /**
   * Joins the query key when present, so a cached comparison captured for
   * one connection (or one answering boot) can never be served to another.
   */
  scopeKey?: string;
  /**
   * Checked immediately before dispatch and again after the response.
   * Return false or throw to reject an obsolete scope.
   */
  assertCurrent?: () => boolean | void;
}

export function useCoreUpdateStatusQuery(
  apiBase: string,
  config?: QueryConfig<CoreUpdateStatus>,
  scope?: CoreUpdateStatusScope,
) {
  const assertCurrent = () => {
    if (scope?.assertCurrent?.() === false)
      throw new StationRequestAuthorityError();
  };
  return useQuery({
    queryKey: ['core-update-check', apiBase, scope?.scopeKey ?? null],
    queryFn: async ({ signal }) => {
      assertCurrent();
      // PR2 added the signal parameter: an aborted/superseded fetch rejects
      // here instead of settling a result nobody current asked for.
      const result = await requestCoreUpdateStatus(apiBase, signal);
      assertCurrent();
      return result;
    },
    enabled: !!apiBase && (config?.enabled ?? true),
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    retry: false,
  });
}

/**
 * Polls a launcher-run archive's update progress while `refetchInterval`
 * says so. The server is expected to be unreachable for part of an update
 * (it restarts), so a failed read keeps the last progress rather than
 * clearing it, and the poll continues.
 */
export function useServiceUpdateProgressQuery(
  apiBase: string,
  options: {
    enabled: boolean;
    scopeKey?: string;
    refetchInterval: (
      progress: ServiceUpdateProgress | undefined,
    ) => number | false;
  },
) {
  return useQuery({
    queryKey: [
      'core-update-service-progress',
      apiBase,
      options.scopeKey ?? null,
    ],
    queryFn: ({ signal }) => requestServiceUpdateProgress(apiBase, signal),
    enabled: !!apiBase && options.enabled,
    refetchInterval: (query) => options.refetchInterval(query.state.data),
    retry: false,
    staleTime: 0,
  });
}

export function useApplyCoreUpdateMutation(
  apiBase: string,
  options?: MutationOptions<any, void>,
) {
  return useMutation({
    mutationFn: async () => applyCoreUpdate(apiBase),
    onSuccess: (data) => {
      options?.onSuccess?.(data, undefined);
    },
    onError: (error) => {
      options?.onError?.(error as Error, undefined);
    },
  });
}

export function useServerCapabilitiesQuery(
  config?: QueryConfig<ServerCapabilities>,
) {
  return useApiQuery(
    ['system-capabilities'],
    (signal) => fetchServerCapabilities(signal),
    config,
  );
}

/** The query key the `server-update:changed` event writes (#3851). */
export function serverUpdateStateQueryKey(apiBase: string) {
  return ['server-update-state', apiBase] as const;
}

/**
 * The server's own update state (#3851). Read once; after that the server
 * pushes every change as `server-update:changed`, which `useServerEvents`
 * writes into this key, so there is no polling.
 */
export function useServerUpdateStateQuery(
  apiBase: string,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: serverUpdateStateQueryKey(apiBase),
    queryFn: ({ signal }) => requestServerUpdateState(apiBase, signal),
    enabled: !!apiBase && (options.enabled ?? true),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** The running turns a restart would interrupt, read when a dialog opens. */
export function useServerUpdateRunningTurnsQuery(
  apiBase: string,
  options: { enabled: boolean },
) {
  return useQuery({
    queryKey: ['server-update-running-turns', apiBase],
    queryFn: ({ signal }) => requestServerUpdateRunningTurns(apiBase, signal),
    enabled: !!apiBase && options.enabled,
    staleTime: 0,
    retry: false,
  });
}

export function useServerUpdateActionMutation(apiBase: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: ServerUpdateAction) =>
      requestServerUpdateAction(apiBase, request),
    // The pushed state normally arrives first; a refetch covers a client
    // whose event stream is down.
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: serverUpdateStateQueryKey(apiBase),
      }),
  });
}

/**
 * Writes a `server-update:changed` payload into `apiBase`'s state query: the
 * push is the state, so no request follows it. An unreadable payload reads
 * as unsupported, which offers nothing.
 */
export function applyServerUpdateStateEvent(
  queryClient: QueryClient,
  apiBase: string,
  payload: unknown,
): void {
  const state = parseServerUpdateState(payload);
  // The broadcast withholds a failed download's detail (the installer's
  // error line): the state route, authenticated per caller, has it.
  if (
    (state.progress.state === 'staging-failed' ||
      state.progress.state === 'rejected') &&
    state.progress.reason === 'withheld'
  ) {
    void queryClient.invalidateQueries({
      queryKey: serverUpdateStateQueryKey(apiBase),
    });
    return;
  }
  queryClient.setQueryData(serverUpdateStateQueryKey(apiBase), state);
}

/** #4470: prepare a troubleshooting run on the active Station. */
export function usePrepareTroubleshootMutation() {
  return useMutation({
    mutationFn: async (request: TroubleshootPrepareRequest = {}) =>
      prepareTroubleshoot(await _getApiBase(), request),
  });
}
