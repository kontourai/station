import type { EngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { FleetContributionManifest } from '@kontourai/station-contracts/fleet-contribution';
import type { ConnectionInventoryFailure } from '@kontourai/station-contracts/model-inventory';
import {
  type CanonicalModelIdentityReference,
  describeConnectionInventoryFailures,
} from '@kontourai/station-contracts/model-inventory';
import {
  type AgentConnectionView,
  type ConnectionConfig,
  type ConnectionPreSaveCheck,
  type ConnectionReadinessEvidence,
  engineAsksForSignIn,
  type ModelConnectionConfig,
  type ModelOption,
  type ProviderApiFormat,
  type ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { envelopeError, StationHttpError } from '../client/api-error-message';
import {
  captureConnectionReadTarget,
  captureConnectionWriteScope,
  connectionQueryKey,
  connectionReadTargetKey,
} from '../connection-read-target';
import {
  type MutationOptions,
  type QueryConfig,
  useApiQuery,
  useApiQueryRefetchingInvalidatedOnMount,
} from '../query-core';

export interface GlobalKnowledgeStatus {
  automaticSearch?: {
    destination?: string;
    notice?: string;
    added?: number;
    paused?: boolean;
    canChange: boolean;
    enabled: boolean;
  };
  vectorDb: { id: string; name: string; type: string; enabled: boolean } | null;
  embedding: {
    id: string;
    name: string;
    type: string;
    enabled: boolean;
    /** Text given to it stays on Station's computer. Absent: not known. */
    runsHere?: boolean;
    destinationLabel?: string;
  } | null;
  stats: {
    totalDocuments: number;
    totalChunks: number;
    projectCount: number;
    /**
     * Projects that hold at least one indexed file, the most recent change to
     * any indexed file and the project it was in. Absent from a Station that
     * predates them.
     */
    indexedProjectCount?: number;
    lastIndexedAt?: string | null;
    lastIndexedProjectName?: string | null;
  };
}

export interface ModelConnectionMutationInput {
  connection: ModelConnectionConfig;
  isNew?: boolean;
}

export interface AgentConnectionMutationInput {
  connection: AgentConnectionView;
  /**
   * An engine connection is adapter-owned, so it is never created from here:
   * the save is always a PUT of the existing registration. `POST
   * /api/connections` is create-only and refuses an engine connection with
   * 409, so this input no longer offers it.
   */
  isNew?: false;
}

export class ConnectionModelSelectionError extends Error {
  readonly modelOptions: ModelOption[];

  constructor(message: string, modelOptions: ModelOption[]) {
    super(message);
    this.name = 'ConnectionModelSelectionError';
    this.modelOptions = modelOptions;
  }
}

export interface ConnectionTestResult {
  healthy: boolean;
  status?: ConnectionConfig['status'];
  /**
   * The provider's own refusal when the check failed, redacted of anything it
   * echoed back from this connection's config. Absent on success and on
   * runtime connections, which have no provider to ask.
   */
  reason?: string;
  /** When the check ran; the connection view carries the same instant. */
  checkedAt?: string;
}

/**
 * The inventory reader every connection query shares (station#3748).
 *
 * The server now returns the rows it could read plus the ones it could not.
 * An empty list beside a non-empty `failures` is not "you have no
 * connections" — it is a read that failed — and it used to render as the
 * former everywhere: an empty picker, a disabled Create, a status panel
 * saying nothing is configured. Throwing here is what puts those surfaces
 * into the `ErrorState` they already have, with the failing connections named
 * in the sentence rather than a generic one.
 *
 * Surviving rows are NOT withheld when some rows failed: a partial inventory
 * is more useful than none, and the alternative — refusing to show four
 * working connections because a fifth is malformed — is the all-or-nothing
 * behaviour this replaced.
 */
function readInventoryEnvelope<TRow>(
  result: {
    success?: boolean;
    error?: string;
    data?: unknown;
    failures?: ConnectionInventoryFailure[];
  },
  kind: string,
): TRow[] {
  if (!result.success) {
    throw new Error(result.error);
  }
  const rows = (result.data ?? []) as TRow[];
  const failures = result.failures ?? [];
  if (rows.length === 0 && failures.length > 0) {
    throw new Error(describeConnectionInventoryFailures(kind, failures));
  }
  return rows;
}

export function useConnectionsQuery(config?: QueryConfig<ConnectionConfig[]>) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    connectionQueryKey('connections', readTarget),
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections`,
        ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error);
      }
      return result.data as ConnectionConfig[];
    },
    config,
  );
}

/**
 * `agents:changed` says when an engine or provider has answered. One that
 * answers before this page listens is found by looking again; each is asked for
 * twelve seconds at most, so this ends by itself.
 */
const recheckWhileAsked = (
  rows: readonly Pick<ConnectionConfig, 'readiness'>[] | undefined,
): number | false =>
  rows?.some(({ readiness }) => readiness === 'checking') ? 5_000 : false;

export function useModelConnectionsQuery(
  config?: QueryConfig<ModelConnectionConfig[]>,
) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    connectionQueryKey('connections', readTarget, 'models'),
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/models`,
        ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
      );
      return readInventoryEnvelope<ModelConnectionConfig>(
        await response.json(),
        'model',
      );
    },
    {
      ...config,
      refetchIntervalForData: recheckWhileAsked,
    },
  );
}

/**
 * How many records of each kind this projection could not read. A count, not a
 * boolean: "some connections were dropped" and "one connection was dropped"
 * are different facts, and a consumer that wants to say so needs the number.
 */
export interface ModelPickerCatalogExclusions {
  agents: number;
  models: number;
}

export interface ModelPickerCatalog {
  agentConnections: AgentConnectionView[];
  modelConnections: ModelConnectionConfig[];
  excluded: ModelPickerCatalogExclusions;
}

/**
 * Project every record, and let one bad record cost exactly itself
 * (station#3390). The projection below reads several fields without a type
 * guard — `connection.setup.state`, `connection.capabilities.filter`,
 * `connection.config.engineId` — and a throw from any of them used to abandon
 * the whole map, so ONE malformed connection returned BOTH lists empty for the
 * entire app: the composer degraded to raw model ids and the picker rendered
 * disabled, with nothing anywhere saying why.
 *
 * Isolation rather than a wider set of typeof guards, deliberately: a guard
 * has to be written once per field and only defends the field someone thought
 * of, while this defends every read in the projection including the ones added
 * later. A record that cannot be read contributes nothing — the alternative,
 * projecting it partially, would put a half-built connection into a picker
 * that cannot tell it from a whole one.
 */
function projectEach<TRecord, TProjected>(
  records: unknown,
  project: (record: TRecord) => TProjected,
  kind: string,
): { kept: TProjected[]; excluded: number } {
  // A payload that is not a list is a malformed RESPONSE, not a malformed
  // record, and isolation has nothing to isolate. Returning `{kept: [],
  // excluded: 0}` here would report "nothing was dropped" about a response
  // that dropped everything — a count nothing derives, which is the exact
  // defect this function exists to fix one level down — and it would do it
  // silently, where the unguarded code this replaced at least threw and put
  // the query into a visible error state. So it still throws (station#3390
  // review B-1).
  if (!Array.isArray(records)) {
    throw new Error(
      `[model-picker-catalog] ${kind} connections came back as ${records === null ? 'null' : typeof records}, not a list`,
    );
  }
  const kept: TProjected[] = [];
  let excluded = 0;
  for (const record of records) {
    try {
      kept.push(project(record as TRecord));
    } catch {
      excluded += 1;
    }
  }
  return { kept, excluded };
}

/**
 * Credential-free projection used by offline-capable model pickers. The raw
 * connection queries intentionally remain outside query persistence because
 * their `config` bags can contain authentication material.
 */
export function useModelPickerCatalogQuery(
  config?: QueryConfig<ModelPickerCatalog>,
) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  return useApiQueryRefetchingInvalidatedOnMount(
    connectionQueryKey('model-picker-catalog', readTarget),
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      const [agentResponse, modelResponse] = await Promise.all([
        authenticatedFetch(
          `${apiBase}/api/connections/agents`,
          ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
        ),
        authenticatedFetch(
          `${apiBase}/api/connections/models`,
          ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
        ),
      ]);
      const [agentResult, modelResult] = await Promise.all([
        agentResponse.json(),
        modelResponse.json(),
      ]);
      // station#3748: the same error-is-not-empty rule the raw queries apply.
      // A picker fed by a read that failed must not render as "no engines".
      readInventoryEnvelope<AgentConnectionView>(agentResult, 'engine');
      readInventoryEnvelope<ModelConnectionConfig>(modelResult, 'model');

      const safeModelOptions = (value: unknown): ModelOption[] =>
        Array.isArray(value)
          ? value.flatMap((candidate) => {
              if (
                !candidate ||
                typeof candidate !== 'object' ||
                typeof candidate.id !== 'string' ||
                typeof candidate.name !== 'string'
              ) {
                return [];
              }
              const model = candidate as Partial<ModelOption>;
              return [
                {
                  id: candidate.id,
                  name: candidate.name,
                  originalId:
                    typeof model.originalId === 'string'
                      ? model.originalId
                      : candidate.id,
                  ...(typeof model.resolvedModel === 'string'
                    ? { resolvedModel: model.resolvedModel }
                    : {}),
                  // Identity is decided server-side from the route's own
                  // family (#1208 review); the client only carries a
                  // well-formed reference through, never derives one.
                  ...(isCanonicalModelIdentity(model.canonicalModelIdentity)
                    ? { canonicalModelIdentity: model.canonicalModelIdentity }
                    : {}),
                  ...(model.capabilities
                    ? {
                        capabilities: {
                          ...(typeof model.capabilities.supportsEffort ===
                          'boolean'
                            ? {
                                supportsEffort:
                                  model.capabilities.supportsEffort,
                              }
                            : {}),
                          ...(Array.isArray(
                            model.capabilities.supportedEffortLevels,
                          )
                            ? {
                                supportedEffortLevels:
                                  model.capabilities.supportedEffortLevels.filter(
                                    (level): level is string =>
                                      typeof level === 'string',
                                  ),
                              }
                            : {}),
                          ...(model.capabilities.effortLabels &&
                          typeof model.capabilities.effortLabels === 'object'
                            ? {
                                effortLabels: Object.fromEntries(
                                  Object.entries(
                                    model.capabilities.effortLabels,
                                  ).filter(
                                    (entry): entry is [string, string] =>
                                      typeof entry[1] === 'string',
                                  ),
                                ),
                              }
                            : {}),
                          ...(typeof model.capabilities
                            .supportsAdaptiveThinking === 'boolean'
                            ? {
                                supportsAdaptiveThinking:
                                  model.capabilities.supportsAdaptiveThinking,
                              }
                            : {}),
                          ...(typeof model.capabilities.supportsFastMode ===
                          'boolean'
                            ? {
                                supportsFastMode:
                                  model.capabilities.supportsFastMode,
                              }
                            : {}),
                          ...(typeof model.capabilities.fastModeLabel ===
                          'string'
                            ? {
                                fastModeLabel: model.capabilities.fastModeLabel,
                              }
                            : {}),
                          ...(typeof model.capabilities.supportsAutoMode ===
                          'boolean'
                            ? {
                                supportsAutoMode:
                                  model.capabilities.supportsAutoMode,
                              }
                            : {}),
                          ...(typeof model.capabilities.contextWindow ===
                          'number'
                            ? {
                                contextWindow: model.capabilities.contextWindow,
                              }
                            : {}),
                        },
                      }
                    : {}),
                },
              ];
            })
          : [];
      const safeConfig = (connection: ConnectionConfig) => ({
        ...(typeof connection.config.engineId === 'string'
          ? { engineId: connection.config.engineId }
          : {}),
        ...(typeof connection.config.defaultModel === 'string'
          ? { defaultModel: connection.config.defaultModel }
          : {}),
        ...(typeof connection.config.approvalMode === 'string'
          ? { approvalMode: connection.config.approvalMode }
          : {}),
        ...(Array.isArray(connection.config.modelOptions)
          ? { modelOptions: safeModelOptions(connection.config.modelOptions) }
          : {}),
        // What `connectionMayTryAgain` reads, so a picker offers it.
        ...(connection.config.signInRefused === true
          ? { signInRefused: true }
          : {}),
      });
      const baseProjection = (connection: ConnectionConfig) => ({
        id: connection.id,
        kind: connection.kind,
        type: connection.type,
        name: connection.name,
        enabled: connection.enabled,
        capabilities: connection.capabilities.filter(
          (capability) => typeof capability === 'string',
        ),
        status: connection.status,
        ...(connection.readiness ? { readiness: connection.readiness } : {}),
        prerequisites: [],
        config: safeConfig(connection),
      });

      const agents = projectEach<AgentConnectionView, AgentConnectionView>(
        agentResult.data,
        (connection) =>
          ({
            ...baseProjection(connection),
            id: connection.id,
            kind: 'agent' as const,
            config: {
              ...safeConfig(connection),
              ...(engineAsksForSignIn(connection) &&
              connection.config.signInRefused !== true
                ? { signInNeeded: true }
                : {}),
            },
            setup: {
              state: connection.setup.state,
              detected: connection.setup.detected,
              configured: connection.setup.configured,
            },
            ...(connection.runtimeCatalog
              ? {
                  runtimeCatalog: {
                    source: connection.runtimeCatalog.source,
                    ...(typeof connection.runtimeCatalog.fetchedAt === 'string'
                      ? { fetchedAt: connection.runtimeCatalog.fetchedAt }
                      : connection.runtimeCatalog.fetchedAt === null
                        ? { fetchedAt: null }
                        : {}),
                    ...(typeof connection.runtimeCatalog.reason === 'string'
                      ? { reason: connection.runtimeCatalog.reason }
                      : connection.runtimeCatalog.reason === null
                        ? { reason: null }
                        : {}),
                    models: safeModelOptions(connection.runtimeCatalog.models),
                    builtInModels: safeModelOptions(
                      connection.runtimeCatalog.builtInModels,
                    ),
                    ...(typeof connection.runtimeCatalog.truncated === 'boolean'
                      ? { truncated: connection.runtimeCatalog.truncated }
                      : {}),
                  },
                }
              : {}),
          }) as AgentConnectionView,
        'engine',
      );
      const models = projectEach<ModelConnectionConfig, ModelConnectionConfig>(
        modelResult.data,
        (connection) =>
          ({
            ...baseProjection(connection),
            kind: 'model' as const,
          }) as ModelConnectionConfig,
        'model',
      );
      const excluded = { agents: agents.excluded, models: models.excluded };
      if (excluded.agents || excluded.models) {
        // One line per fetch, not per record: a malformed list would otherwise
        // print once per entry. The count is on the returned value too, so a
        // surface can report this without reading the console.
        console.warn(
          `[model-picker-catalog] excluded ${excluded.agents} engine and ${excluded.models} model connection(s) this Station returned in a shape this client could not read`,
        );
      }
      return {
        agentConnections: agents.kept,
        modelConnections: models.kept,
        excluded,
      };
    },
    {
      ...config,
      refetchIntervalForData: (catalog) =>
        recheckWhileAsked([
          ...(catalog?.agentConnections ?? []),
          ...(catalog?.modelConnections ?? []),
        ]),
    },
  );
}

export function useEngineConnectionsQuery(
  config?: QueryConfig<AgentConnectionView[]>,
) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    connectionQueryKey('connections', readTarget, 'engines'),
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agents`,
        ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
      );
      return readInventoryEnvelope<AgentConnectionView>(
        await response.json(),
        'engine',
      );
    },
    {
      ...config,
      refetchIntervalForData: recheckWhileAsked,
    },
  );
}

/** Engines exposed by the Connections / Engines surface. */

export function useAgentConnectionCatalogQuery(
  config?: QueryConfig<AgentConnectionView[]>,
) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    connectionQueryKey('connections', readTarget, 'engines', 'catalog'),
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agents/catalog`,
        ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
      );
      const result = await response.json();
      if (!result.success) throw new Error(result.error);
      return result.data as AgentConnectionView[];
    },
    config,
  );
}

/**
 * `GET /api/connections/model-inventory` — the models this Station
 * CONTRIBUTES to its owner's fleet, as `station.fleet-contribution/v1`.
 *
 * Renamed and re-typed in station#1398 slice 2, deliberately rather than
 * silently: that endpoint used to return `station.model-inventory/v2` — every
 * model the Station could launch — and now requires the `inference:invoke`
 * pairing scope and returns only the contributed subset (§5.3, §10 OQ-2). A
 * type change under the old name would have compiled at every call site while
 * meaning something else; a rename makes the break visible where it happens.
 * The old names are not kept as aliases — this repo ships no compat shims.
 *
 * A caller holding a `read-only`, `standard`, or `delegation` credential now
 * receives 403; re-pair with the `inference` preset to read this.
 */
export async function fetchContributedModelManifest(): Promise<FleetContributionManifest> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/connections/model-inventory`,
  );
  const result = await response.json();
  if (!result.success) {
    throw new Error(
      apiErrorMessage(result, 'Failed to load contributed models'),
    );
  }
  return result.data as FleetContributionManifest;
}

/**
 * NOTE (recorded, not fixed): the query key is still
 * `['connections', 'model-inventory']` — the endpoint path, unchanged — even
 * though the cached VALUE changed shape from `station.model-inventory/v2` to
 * `station.fleet-contribution/v1`. Keeping it means the four connection
 * mutations that already invalidate this key (save/delete/test/smoke,
 * below) keep working with no edit, which is why it was left alone.
 *
 * The cost is one upgrade-time hazard: a persisted react-query cache
 * (`persistQueryClient`, which this repo does not use today) would rehydrate
 * a v2 inventory under this key and hand it to a consumer expecting a
 * manifest. Station's own UI never called this and holds no persisted cache,
 * so nothing in-repo is exposed. Rename the key to `['connections',
 * 'contributed-models']` — and update the four invalidations with it — if
 * cache persistence is ever adopted.
 */
export function useContributedModelManifestQuery(
  config?: QueryConfig<FleetContributionManifest>,
) {
  return useApiQuery(
    ['connections', 'model-inventory'],
    fetchContributedModelManifest,
    config,
  );
}

export function useConnectionQuery(
  id: string | undefined,
  config?: QueryConfig<ConnectionConfig | null>,
) {
  return useApiQuery(
    ['connections', id ?? ''],
    async () => {
      if (!id) {
        return null;
      }
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(id)}`,
      );
      const result = await response.json();
      if (!result.success) {
        // Keeps the status: a 404 says this id is not held, which no other
        // failure does, and a caller reading by id to settle a delete needs it.
        // The message stays what this hook always threw; only the class is new.
        throw envelopeError(response, result, 'Failed to load connection', {
          message: apiErrorMessage(result, 'Failed to load connection'),
        });
      }
      return result.data as ConnectionConfig;
    },
    { ...config, enabled: !!id && (config?.enabled ?? true) },
  );
}

export function useAgentConnectionQuery(
  id: EngineConnectionId | undefined,
  config?: QueryConfig<AgentConnectionView | null>,
) {
  return useApiQuery(
    ['connections', id ?? ''],
    async () => {
      if (!id) return null;
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(id)}`,
      );
      // A failed read keeps the status it came back with: a caller shows an
      // engine as absent only on a 404, and any other failure (a timeout, a
      // 5xx, a page that is not JSON) is a read that failed, not an absence.
      const result = (await readJsonBody(response)) as
        | { success?: boolean; data?: unknown }
        | undefined;
      if (!response.ok || !result?.success) {
        throw envelopeError(
          response,
          result,
          'Failed to load agent connection',
        );
      }
      return result.data as AgentConnectionView;
    },
    { ...config, enabled: !!id && (config?.enabled ?? true) },
  );
}

export function useSaveModelConnectionMutation(
  options?: MutationOptions<
    ModelConnectionConfig,
    ModelConnectionMutationInput
  >,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ connection, isNew }: ModelConnectionMutationInput) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        isNew
          ? `${apiBase}/api/connections`
          : `${apiBase}/api/connections/${encodeURIComponent(connection.id)}`,
        {
          method: isNew ? 'POST' : 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(connection),
        },
      );
      const result = await response.json();
      if (!result.success) {
        if (Array.isArray(result.modelOptions)) {
          throw new ConnectionModelSelectionError(
            apiErrorMessage(
              result,
              'Choose a model before saving this connection',
            ),
            result.modelOptions,
          );
        }
        // An answer arrived, so the error says so: it keeps the observed status
        // and the envelope's code, which a caller needs to tell a refusal
        // (nothing was written) from a gateway failure (the write may have
        // landed). It is still an `Error` carrying the same sentence as before.
        throw envelopeError(response, result, 'Failed to save connection', {
          message: apiErrorMessage(result, 'Failed to save connection'),
        });
      }
      return result.data as ModelConnectionConfig;
    },
    onSuccess: (data, variables) => {
      invalidateModelLists(queryClient);
      queryClient.invalidateQueries({ queryKey: ['connections', data.id] });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
    // The variables carry the provider's API key. Zero retention evicts a
    // settled mutation from the cache at once, so the key does not outlive the
    // request (the same pattern as the token mint in `stationPeople.ts`).
    gcTime: 0,
  });
}

export function useSaveAgentConnectionMutation(
  options?: MutationOptions<
    AgentConnectionView,
    AgentConnectionMutationInput
  > & { requestScope?: ApiRequestScope },
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['engine-save', requestScope],
    mutationFn: async ({ connection }: AgentConnectionMutationInput) => {
      const apiBase = requestScope?.apiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(connection.id)}`,
        {
          method: 'PUT',
          requestScope,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(connection),
        },
      );
      // A refusal keeps its status and machine `code` (`use_engine_route`
      // names a user ACP connection saved through the wrong route), so a
      // caller can send it to the right one instead of reading a sentence.
      const result = (await readJsonBody(response)) as
        | { success?: boolean; data?: unknown }
        | undefined;
      if (!response.ok || !result?.success) {
        throw envelopeError(
          response,
          result,
          'Failed to save agent connection',
        );
      }
      return result.data as AgentConnectionView;
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      queryClient.invalidateQueries({ queryKey: ['connections', 'runtimes'] });
      queryClient.invalidateQueries({
        queryKey: ['connections', 'model-inventory'],
      });
      queryClient.invalidateQueries({ queryKey: ['connections', data.id] });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) =>
      options?.onError?.(error as Error, variables),
  });
}

/** Whether the Station said, in its own answer, that it deleted nothing. */
function deleteWasRefused(error: unknown): boolean {
  return error instanceof StationHttpError && error.persisted === false;
}

/** The lists that depend on which model connections there are, and work. */
function invalidateModelLists(queryClient: ReturnType<typeof useQueryClient>) {
  for (const queryKey of [
    ['connections'],
    ['connections', 'models'],
    ['connections', 'runtimes'],
    ['connections', 'model-inventory'],
    // Bedrock's own two lists.
    ['model-catalog'],
    ['modelCapabilities'],
  ])
    queryClient.invalidateQueries({ queryKey });
}

function invalidateAfterModelDelete(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
) {
  invalidateModelLists(queryClient);
  queryClient.removeQueries({ queryKey: ['connections', id] });
}

export function useDeleteModelConnectionMutation(
  options?: MutationOptions<void, string>,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      const result = await response.json();
      if (!result.success) {
        // Keeps the status and the envelope's `code` and `persisted` marker: a
        // refusal that says nothing was deleted is a different answer from a
        // failure after the delete began, which may have removed it.
        throw envelopeError(response, result, 'Failed to delete connection', {
          message: apiErrorMessage(result, 'Failed to delete connection'),
        });
      }
    },
    onSuccess: (_, id) => {
      invalidateAfterModelDelete(queryClient, id);
      options?.onSuccess?.(undefined, id);
    },
    onError: (error, id) => {
      // A failure that is not an acknowledged refusal may have followed the
      // delete, so the lists are refreshed: a row that is gone must not stay
      // on screen because the answer was an error.
      if (!deleteWasRefused(error)) invalidateAfterModelDelete(queryClient, id);
      options?.onError?.(error as Error, id);
    },
  });
}

export function useDeleteAgentConnectionMutation(
  options?: MutationOptions<void, EngineConnectionId> & {
    requestScope?: ApiRequestScope;
  },
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['engine-remove', requestScope],
    mutationFn: async (id: EngineConnectionId) => {
      const apiBase = requestScope?.apiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(id)}`,
        { method: 'DELETE', requestScope },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to delete agent connection'),
        );
      }
    },
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      queryClient.invalidateQueries({ queryKey: ['connections', 'runtimes'] });
      queryClient.invalidateQueries({
        queryKey: ['connections', 'model-inventory'],
      });
      queryClient.removeQueries({ queryKey: ['connections', id] });
      options?.onSuccess?.(undefined, id);
    },
    onError: (error, id) => options?.onError?.(error as Error, id),
  });
}

export function useTestModelConnectionMutation(
  options?: MutationOptions<ConnectionTestResult, string>,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(id)}/test`,
        { method: 'POST' },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(apiErrorMessage(result, 'Connection test failed'));
      }
      return result.data as ConnectionTestResult;
    },
    onSuccess: (data, id) => {
      invalidateModelLists(queryClient);
      queryClient.invalidateQueries({ queryKey: ['connections', id] });
      options?.onSuccess?.(data, id);
    },
    onError: (error, id) => {
      options?.onError?.(error as Error, id);
    },
  });
}

/**
 * The host this Station is talking to does not have the check-before-save
 * route (an older Station answers 404, or with a page that is not JSON). The
 * caller says the Station needs updating; it does not fall back to a save that
 * would store the provider unchecked.
 */
export class ConnectionCheckUnsupportedError extends Error {
  constructor() {
    super('This Station needs updating before it can check a provider.');
    this.name = 'ConnectionCheckUnsupportedError';
  }
}

export interface ModelConnectionCheckInput {
  connection: ModelConnectionConfig;
  /** Abort the check, for example when the person leaves the page it is on. */
  signal?: AbortSignal;
}

/**
 * Check a provider before keeping it. Nothing is saved or recorded: the caller
 * keeps the settings with the save mutation after a `passed` answer, so a
 * refused key never replaces a saved one and a refused provider is never
 * created. Only the key in `connection` is checked; a saved provider's stored
 * key is never used (a saved provider is re-checked with its test mutation).
 * `signal` aborts the request, and the host stops the check with it.
 */
export function useCheckModelConnectionMutation(
  options?: MutationOptions<ConnectionPreSaveCheck, ModelConnectionCheckInput>,
) {
  return useMutation({
    mutationFn: async ({ connection, signal }: ModelConnectionCheckInput) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/check`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(connection),
          ...(signal ? { signal } : {}),
        },
      );
      if (response.status === 404) throw new ConnectionCheckUnsupportedError();
      let result: { success?: boolean; data?: unknown; error?: unknown };
      try {
        result = await response.json();
      } catch (error) {
        // A request deadline that fired mid-body is a timeout, not a host that
        // lacks the route; only an unreadable body means "unsupported".
        rethrowDeadline(error);
        if (signal?.aborted)
          throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        throw new ConnectionCheckUnsupportedError();
      }
      if (!result.success) {
        throw new Error(apiErrorMessage(result, 'Provider check failed'));
      }
      return result.data as ConnectionPreSaveCheck;
    },
    onSuccess: (data, variables) => options?.onSuccess?.(data, variables),
    onError: (error, variables) =>
      options?.onError?.(error as Error, variables),
    // The variables carry the key being checked: evict them once settled.
    gcTime: 0,
  });
}

/**
 * This Station does not have the format check. An older host answers the route
 * with a 404 of its own, which is not a failed check: the person is told to
 * update Station, and anything that can be read without the check still is.
 */
export class ProviderFormatsUnsupportedError extends Error {
  constructor() {
    super("This Station can't check formats. Update Station to check them.");
    this.name = 'ProviderFormatsUnsupportedError';
  }
}

const PROVIDER_FORMAT_ANSWERS: readonly string[] = [
  'answers',
  'does-not-answer',
  'unknown',
];

/**
 * What a format check answers with: three enumerated values per format, and a
 * time. Anything else is not an answer, and none of it is passed on.
 */
function providerFormatsAnswer(value: unknown):
  | {
      formats: Record<ProviderApiFormat, ProviderFormatAnswer>;
      checkedAt: string;
    }
  | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { formats, checkedAt } = value as Record<string, unknown>;
  if (typeof checkedAt !== 'string' || checkedAt.length > 64) return undefined;
  if (!formats || typeof formats !== 'object') return undefined;
  const answers = formats as Record<string, unknown>;
  const read = (format: ProviderApiFormat) => {
    const answer = answers[format];
    return typeof answer === 'string' &&
      PROVIDER_FORMAT_ANSWERS.includes(answer)
      ? (answer as ProviderFormatAnswer)
      : undefined;
  };
  const chat = read('openai-chat');
  const responses = read('openai-responses');
  const messages = read('anthropic-messages');
  if (!chat || !responses || !messages) return undefined;
  return {
    formats: {
      'openai-chat': chat,
      'openai-responses': responses,
      'anthropic-messages': messages,
    },
    checkedAt,
  };
}

/** A format answer is a few hundred bytes; anything near this is not one. */
const PROVIDER_FORMATS_RESPONSE_BYTES = 16 * 1024;

/**
 * Ask a saved OpenAI-compatible provider which request formats its address
 * answers (`POST /api/connections/:id/formats`), with the key it was saved
 * with. Station keeps the answer with the provider, so the provider's check
 * evidence (`formats`) carries it afterwards; this refetches the lists that
 * read it. The answer is an enumerated value per format, never text the server
 * sent.
 *
 * Three outcomes are told apart: a host that has no such route (an older
 * Station, `ProviderFormatsUnsupportedError`), a refusal (the host's own
 * sentence, for example when the caller is not the operator), and an answer.
 * The body is read through the bounded envelope reader and validated before
 * anything of it reaches a consumer.
 */
export function useCheckProviderFormatsMutation(
  options?: MutationOptions<
    {
      formats: Record<ProviderApiFormat, ProviderFormatAnswer>;
      checkedAt: string;
    },
    string
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const apiBase = await _getApiBase();
      const response = await mutateJson(
        `${apiBase}/api/connections/${encodeURIComponent(id)}/formats`,
        'POST',
        { maxResponseBytes: PROVIDER_FORMATS_RESPONSE_BYTES },
      );
      const result = await readJsonBody(response);
      // The route answers a provider it does not know with its own code. A 404
      // without it is a host that has no such route at all.
      if (
        response.status === 404 &&
        (result as { code?: unknown } | undefined)?.code !==
          'connection_not_found'
      ) {
        throw new ProviderFormatsUnsupportedError();
      }
      if (!response.ok || !(result as { success?: unknown })?.success) {
        throw new Error(
          apiErrorMessage(
            result as { error?: unknown } | undefined,
            'Format check failed',
          ),
        );
      }
      const answer = providerFormatsAnswer((result as { data?: unknown }).data);
      if (!answer) throw new Error('Format check failed');
      return answer;
    },
    onSuccess: (data, id) => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      queryClient.invalidateQueries({ queryKey: ['connections', 'models'] });
      queryClient.invalidateQueries({
        queryKey: ['connections', 'model-inventory'],
      });
      queryClient.invalidateQueries({ queryKey: ['connections', id] });
      options?.onSuccess?.(data, id);
    },
    onError: (error, id) => {
      options?.onError?.(error as Error, id);
    },
  });
}

export function useTestAgentConnectionMutation(
  options?: MutationOptions<ConnectionTestResult, EngineConnectionId> & {
    requestScope?: ApiRequestScope;
  },
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['engine-check', requestScope],
    mutationFn: async (id: EngineConnectionId) => {
      const apiBase = requestScope?.apiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(id)}/test`,
        { method: 'POST', requestScope },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Agent connection test failed'),
        );
      }
      return result.data as ConnectionTestResult;
    },
    onSuccess: (data, id) => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      queryClient.invalidateQueries({ queryKey: ['connections', 'runtimes'] });
      queryClient.invalidateQueries({ queryKey: ['connections', id] });
      options?.onSuccess?.(data, id);
    },
    onError: (error, id) => options?.onError?.(error as Error, id),
  });
}

export interface ModelConnectionSmokeInput {
  id: string;
  confirmed: true;
  timeoutMs?: number;
}

export interface AgentConnectionSmokeInput {
  id: EngineConnectionId;
  confirmed: true;
  timeoutMs?: number;
}

function useSmokeConnectionMutation<
  TInput extends ModelConnectionSmokeInput | AgentConnectionSmokeInput,
>(
  options?: MutationOptions<ConnectionReadinessEvidence, TInput> & {
    requestScope?: ApiRequestScope;
  },
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);

  return useMutation({
    mutationKey: ['connection-smoke', requestScope],
    mutationFn: async ({ id, confirmed, timeoutMs }: TInput) => {
      const apiBase = requestScope?.apiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/${encodeURIComponent(id)}/smoke`,
        {
          method: 'POST',
          requestScope,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed, timeoutMs }),
        },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(apiErrorMessage(result, 'Connection smoke failed'));
      }
      return result.data as ConnectionReadinessEvidence;
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      queryClient.invalidateQueries({ queryKey: ['connections', 'runtimes'] });
      queryClient.invalidateQueries({
        queryKey: ['connections', 'model-inventory'],
      });
      queryClient.invalidateQueries({
        queryKey: ['connections', variables.id],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useSmokeModelConnectionMutation(
  options?: MutationOptions<
    ConnectionReadinessEvidence,
    ModelConnectionSmokeInput
  >,
) {
  return useSmokeConnectionMutation(options);
}

export function useSmokeAgentConnectionMutation(
  options?: MutationOptions<
    ConnectionReadinessEvidence,
    AgentConnectionSmokeInput
  > & { requestScope?: ApiRequestScope },
) {
  return useSmokeConnectionMutation(options);
}

export function useGlobalKnowledgeStatusQuery(
  config?: QueryConfig<GlobalKnowledgeStatus | null>,
) {
  return useApiQuery(
    ['knowledge-status-global'],
    async () => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/knowledge/status`,
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to load knowledge status'),
        );
      }
      return result.data as GlobalKnowledgeStatus;
    },
    config,
  );
}

export function useTestVectorDbConnectionMutation(
  options?: MutationOptions<{ healthy: boolean }, string>,
) {
  return useMutation({
    mutationFn: async (id: string) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/providers/${encodeURIComponent(id)}/test-vectordb`,
        { method: 'POST' },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(apiErrorMessage(result, 'Vector database test failed'));
      }
      return result.data as { healthy: boolean };
    },
    onSuccess: (data, id) => {
      options?.onSuccess?.(data, id);
    },
    onError: (error, id) => {
      options?.onError?.(error as Error, id);
    },
  });
}

export interface AppHomeProfileStatus {
  profileDir: string;
  exists: boolean;
  seededFrom?: 'empty' | 'global-import';
  importedAt?: string;
  authState: 'authenticated' | 'unauthenticated' | 'unknown';
  keychainAuthPossible: boolean;
  /** #896 wave 2: bounded profile-GC usage report — present only when the profile exists. */
  usage?: { sizeBytes: number; entryCount: number; truncated: boolean };
}

/** The engine's verified sign-in state for one enrolled credential profile. */
export type EnrolmentAuthState =
  | 'authenticated'
  | 'unauthenticated'
  | 'unknown';

/** The interactive command the user may run to enrol a credential profile. */
export interface EnrolmentCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
  description: string;
}

/**
 * One login mechanism the installed CLI was OBSERVED to offer, with the argv
 * that produced the observation and the literal substring that carried it.
 * There is no mechanism without evidence: a client that wants to know whether
 * a device-code login is available reads this list, never a boolean.
 */
export interface EngineLoginMechanismEvidence {
  mechanism: 'device-code' | 'api-key-stdin' | 'browser-code';
  observedCommand: string[];
  observedMatch: string;
  argument?: string;
}

/**
 * A device-code login in flight. `verificationUri` and `userCode` are the two
 * strings Station relays; no token passes through Station at any phase.
 * `completed` is derived from asking the engine, never from an exit code.
 */
export interface DeviceCodeLogin {
  engine: 'claude' | 'codex';
  phase:
    | 'starting'
    | 'awaiting-approval'
    | 'verifying'
    | 'completed'
    | 'failed'
    | 'cancelled';
  startedAt: string;
  expiresAt: string;
  verificationUri?: string;
  userCode?: string;
  detail?: string;
  reason?: string;
}

/** What the engine's CLI said about how it can be signed in, and when. */
export interface EngineLoginSurface {
  /** Derived server-side from `evidence`; never an independent claim. */
  mechanisms: Array<'device-code' | 'api-key-stdin' | 'browser-code'>;
  evidence: EngineLoginMechanismEvidence[];
  observedAt: string;
  /** Present when the CLI could not be asked at all — distinct from "offers none". */
  unavailableReason?: string;
  deviceCode?: DeviceCodeLogin;
}

/**
 * The profile enrolment projection. `profileDir` is intentionally omitted:
 * it is an implementation detail and its existence does not prove sign-in.
 */
export interface EnrolmentStatus {
  authState: EnrolmentAuthState;
  detail?: string;
  command: EnrolmentCommand;
  /** Absent from servers that predate device-code login. */
  login?: EngineLoginSurface;
}

/**
 * Asks the engine whether one profile is signed in and returns the command the
 * user can run to enrol it. This is deliberately not polled: login is an
 * explicit user action and only an explicit re-check can confirm its result.
 */
export function useEnrolmentQuery(
  connectionId: string | undefined,
  profileRef: string | undefined,
  config?: QueryConfig<EnrolmentStatus | null>,
) {
  const target = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    [
      'connections',
      'agent',
      connectionId ?? '',
      'enrolment',
      profileRef ?? '',
      ...connectionReadTargetKey(target),
    ],
    async (signal) => {
      if (!connectionId || !profileRef) return null;
      const apiBase = target?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(connectionId)}/enrolment/${encodeURIComponent(profileRef)}`,
        { requestScope: target?.requestScope, signal },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to load profile sign-in state'),
        );
      }
      const { profileDir: _profileDir, ...status } = result.data ?? {};
      return status as EnrolmentStatus;
    },
    {
      ...config,
      enabled: !!connectionId && !!profileRef && (config?.enabled ?? true),
    },
  );
}

/**
 * App-home profile status (#896, `docs/design/agent-engine-unification.md`
 * §6.1's overlay model). Supports `claude` and `codex`
 * (#896 wave 2) — any other connection id 404s.
 */
export function useAppHomeProfileQuery(
  id: string | undefined,
  config?: QueryConfig<AppHomeProfileStatus | null>,
) {
  const target = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    [
      'connections',
      'agent',
      id ?? '',
      'app-home',
      ...connectionReadTargetKey(target),
    ],
    async (signal) => {
      if (!id) return null;
      const apiBase = target?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/app-home`,
        { requestScope: target?.requestScope, signal },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to load app-home profile status'),
        );
      }
      return result.data as AppHomeProfileStatus;
    },
    { ...config, enabled: !!id && (config?.enabled ?? true) },
  );
}

/** One quota window as the server normalized it (station#3552). */
export interface CredentialUsageWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt?: string;
}

/**
 * `unknown` is a first-class state, not a zeroed reading: a meter empty
 * because nothing was used and one empty because the request failed must never
 * render the same.
 */
export type CredentialUsage =
  | {
      status: 'ok';
      fetchedAt: string;
      planLabel?: string;
      windows: CredentialUsageWindow[];
      exhausted: boolean;
    }
  | { status: 'unknown'; fetchedAt: string; reason: string };

export interface CredentialUsageEntry {
  /** `null` is the connection's own account rather than an enrolled profile. */
  ref: string | null;
  label: string;
  usage: CredentialUsage;
}

/**
 * Each account's quota, read from the provider that owns it (station#3552).
 * Not polled on a timer: it spends a real credential against a remote endpoint,
 * so it refetches when asked, and the page shows when each reading was taken.
 */
export function useCredentialUsageQuery(
  id: string | undefined,
  config?: QueryConfig<CredentialUsageEntry[] | null>,
) {
  const target = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    [
      'connections',
      'agent',
      id ?? '',
      'credential-usage',
      ...connectionReadTargetKey(target),
    ],
    async (signal) => {
      if (!id) return null;
      const apiBase = target?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-usage`,
        { requestScope: target?.requestScope, signal },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to load credential usage'),
        );
      }
      return (result.data?.credentials ?? []) as CredentialUsageEntry[];
    },
    { ...config, enabled: !!id && (config?.enabled ?? true) },
  );
}

export interface ImportAppHomeSnapshotInput {
  id: string;
  includeCredentials?: boolean;
}

export interface ImportAppHomeSnapshotResult {
  profileDir: string;
  /**
   * Always `'completed'` when this resolves — a `'failed'` import (an
   * unreadable/absent global config dir, or a containment refusal) always
   * comes back as an HTTP `success: false` from the route, which the
   * mutation below turns into a thrown `Error` instead of resolved data.
   * The thrown error IS the failure surface; there is deliberately no
   * `'failed'` member here to check that could never actually appear.
   */
  outcome: 'completed';
  copied: string[];
  skipped: Array<{ path: string; reason: string }>;
  /** `false` when this import copied zero entries — Station does not advance the profile's `seededFrom` provenance to `'global-import'` on an empty or wholly-refused import, even though the import itself still succeeded. */
  provenanceUpdated: boolean;
}

/**
 * Explicit, user-triggered import of a snapshot of the connection's global
 * engine config into its Station-managed app-home profile — never silent,
 * never runs on a save/toggle alone.
 */
export function useImportAppHomeSnapshotMutation(
  options?: MutationOptions<
    ImportAppHomeSnapshotResult,
    ImportAppHomeSnapshotInput
  > & { requestScope?: ApiRequestScope },
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['app-home-import', requestScope],
    mutationFn: async ({
      id,
      includeCredentials,
    }: ImportAppHomeSnapshotInput) => {
      const apiBase = requestScope?.apiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/app-home/import`,
        {
          method: 'POST',
          requestScope,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            includeCredentials: includeCredentials === true,
          }),
        },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to import the app-home snapshot'),
        );
      }
      return result.data as ImportAppHomeSnapshotResult;
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['connections', 'agent', variables.id, 'app-home'],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export interface ClearAppHomeProfileResult {
  cleared: boolean;
}

/**
 * #896 wave 2: explicit, user-triggered clear of a Station-managed app-home
 * profile — never triggered by the toggle or a form save alone (the route
 * itself refuses with a 409 while the connection's saved `useAppHome` is
 * still on; this mutation surfaces that error verbatim, it never retries or
 * silently ignores it).
 */
export function useClearAppHomeProfileMutation(
  options?: MutationOptions<ClearAppHomeProfileResult, string> & {
    requestScope?: ApiRequestScope;
  },
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['app-home-clear', requestScope],
    mutationFn: async (id: string) => {
      const apiBase = requestScope?.apiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/app-home`,
        { method: 'DELETE', requestScope },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to clear the app home'),
        );
      }
      return result.data as ClearAppHomeProfileResult;
    },
    onSuccess: (data, id) => {
      queryClient.invalidateQueries({
        queryKey: ['connections', 'agent', id, 'app-home'],
      });
      options?.onSuccess?.(data, id);
    },
    onError: (error, id) => {
      options?.onError?.(error as Error, id);
    },
  });
}

import { apiErrorMessage } from '../api-core';
import {
  type ApiRequestScope,
  authenticatedFetch,
  mutateJson,
  readJsonBody,
  rethrowDeadline,
} from '../client/http';

function isCanonicalModelIdentity(
  value: unknown,
): value is CanonicalModelIdentityReference {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as CanonicalModelIdentityReference).canonicalId ===
      'string' &&
    typeof (value as CanonicalModelIdentityReference).verifiedAgainst ===
      'string'
  );
}
