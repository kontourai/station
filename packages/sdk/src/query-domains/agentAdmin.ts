import type {
  AppConfig,
  FirstRunState,
  FirstRunTransitionRequest,
  LanListenerStatus,
  NewChatDefault,
} from '@kontourai/station-contracts/config';
import type { AgentMcpPromptListing } from '@kontourai/station-contracts/mcp-prompts';
import type { ConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import type { SettingProvenanceEntry } from '@kontourai/station-contracts/settings-registry';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { hasCapability } from '../capability';
import {
  type ApiRequestScope,
  StationRequestAuthorityError,
} from '../client/http';
import { readPublicStationCapabilities } from '../client/publicStationCapabilities';
import {
  captureConnectionReadTarget,
  captureConnectionWriteScope,
  connectionQueryKey,
} from '../connection-read-target';

export {
  type UpdateAppLogLevelResult,
  updateAppLogLevel,
} from '../app-config';

import {
  type AgentCatalogProjection,
  type AgentCreateResult,
  createAgentDetailed as createAgentDetailedRaw,
  createAgentRaw,
  deleteAgentRaw,
  fetchAgentCatalog,
  materializeEngineAgent as materializeEngineAgentRaw,
  updateAgentRaw,
} from '../client/agents';

import {
  type MutationOptions,
  type QueryConfig,
  useApiMutation,
  useApiQuery,
  useApiQueryRefetchingInvalidatedOnMount,
} from '../query-core';
import { agentQueries, isAgentToolsActivatingError } from '../queryFactories';
import {
  connectAndMaterializeACPRegistryEngine,
  useTemplatesQuery as useWorkspaceTemplatesQuery,
} from './acpWorkspace';

export type { AgentCreateResult } from '../client/agents';

export interface AgentTemplate {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  source?: string;
  form?: Record<string, unknown>;
}

export async function createAgent(
  agent: Record<string, unknown>,
): Promise<unknown> {
  const apiBase = await _getApiBase();
  return createAgentRaw(apiBase, agent);
}

/**
 * `createAgent` preserving the create envelope's non-blocking `warnings`
 * (station#3027 Enable). A separate function — not a change to
 * `createAgent`'s resolved shape — because `createAgent` is published SDK
 * surface and plugins reading the created spec off its result must keep
 * working.
 */
export async function createAgentDetailed(
  agent: Record<string, unknown>,
  requestScope?: ApiRequestScope,
): Promise<AgentCreateResult> {
  const apiBase = requestScope?.apiBase ?? (await _getApiBase());
  return createAgentDetailedRaw(apiBase, agent, { requestScope });
}

/**
 * Find-or-create the Agent for a detected engine connection. The ONE
 * "turn this engine on" write — see the route's docblock for why every
 * caller shares it instead of POSTing its own draft definition.
 */
export async function materializeEngineAgent(
  engineId: string,
  options?: { explicitAdd?: true; requestScope?: ApiRequestScope },
): Promise<{ data: unknown; created: boolean; warnings?: string[] }> {
  const apiBase = options?.requestScope?.apiBase ?? (await _getApiBase());
  return materializeEngineAgentRaw(apiBase, engineId, options);
}

export async function updateAgent(
  slug: string,
  agent: Record<string, unknown>,
  requestScope?: ApiRequestScope,
): Promise<unknown> {
  const apiBase = requestScope?.apiBase ?? (await _getApiBase());
  return updateAgentRaw(apiBase, slug, agent, { requestScope });
}

export async function deleteAgent(
  slug: string,
  requestScope?: ApiRequestScope,
): Promise<unknown> {
  const apiBase = requestScope?.apiBase ?? (await _getApiBase());
  return deleteAgentRaw(apiBase, slug, { requestScope });
}

export async function submitToolApproval(
  approvalId: string,
  approved: boolean,
): Promise<{ success: boolean; error?: string }> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/tool-approval/${encodeURIComponent(approvalId)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved }),
    },
  );
  return (await response.json()) as { success: boolean; error?: string };
}

export function useUserQuery(alias: string, config?: QueryConfig<any>) {
  return useApiQuery(
    ['user', alias],
    async () => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/users/${encodeURIComponent(alias)}`,
      );
      const result = await response.json();
      if (result.error && !result.name) {
        throw new Error(result.error);
      }
      return result;
    },
    config,
  );
}

/** An engine is asked for twelve seconds at most, so this ends by itself. */
const CHECKING_AGENTS_RECHECK_MS = 5_000;

/**
 * The agent catalog, WITH the envelope's own account of itself (station#3751).
 *
 * `['agents']` caches the projection rather than the bare array so
 * `catalogState` survives the trip to a component. `data` still projects the
 * array — every existing consumer reads it unchanged — and the two staleness
 * fields ride alongside it, so a surface can tell "these are this Station's
 * agents as they are" from "these are the last snapshot we had".
 */
export function useAgentsQuery(config?: QueryConfig<AgentCatalogProjection>) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  // Agents change outside this client (plugins, the CLI, other devices), so
  // an invalidation that lands while no view observes `['agents']` must
  // refetch on the next mount (#2345).
  const query = useApiQueryRefetchingInvalidatedOnMount(
    connectionQueryKey('agents', readTarget),
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      return fetchAgentCatalog(
        apiBase,
        readTarget ? { requestScope: readTarget.requestScope } : undefined,
      );
    },
    {
      ...config,
      // `agents:changed` says when an engine has answered. One that answers
      // before this page listens is found by looking again.
      refetchIntervalForData: (catalog) =>
        catalog?.agents.some(({ readiness }) => readiness === 'checking')
          ? CHECKING_AGENTS_RECHECK_MS
          : false,
    },
  );
  return {
    ...query,
    data: query.data?.agents,
    catalogState: query.data?.catalogState,
    catalogAsOf: query.data?.catalogAsOf,
  };
}

export function useCreateAgentMutation(
  options?: MutationOptions<unknown, Record<string, unknown>>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (agent: Record<string, unknown>) => createAgent(agent),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

type AgentWriteOptions<Data, Input> = MutationOptions<Data, Input> & {
  requestScope?: ApiRequestScope;
};

/** `useCreateAgentMutation` resolving `AgentCreateResult` (see `createAgentDetailed`). */
export function useCreateAgentDetailedMutation(
  options?: AgentWriteOptions<AgentCreateResult, Record<string, unknown>>,
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['agent-create', requestScope],
    mutationFn: async (agent: Record<string, unknown>) =>
      createAgentDetailed(agent, requestScope),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/**
 * `materializeEngineAgent` as a mutation, invalidating the agent catalog so
 * the newly-materialized row appears without a reload.
 */
export function useMaterializeEngineAgentMutation(
  options?: AgentWriteOptions<
    { data: unknown; created: boolean; warnings?: string[] },
    string | { engineId: string; explicitAdd: true }
  >,
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['agent-enable', requestScope],
    mutationFn: async (
      input: string | { engineId: string; explicitAdd: true },
    ) =>
      typeof input === 'string'
        ? materializeEngineAgent(input, { requestScope })
        : materializeEngineAgent(input.engineId, {
            explicitAdd: input.explicitAdd,
            requestScope,
          }),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/**
 * Connect a detected local Engine registry entry, then return its Agent
 * receipt. The route saves the connection before it probes the engine, so a
 * failed probe still leaves a saved record without an Agent: the same reads a
 * success refreshes are refreshed on failure too, or the catalogue would not
 * know the saved record is there.
 */
export function useConnectAndMaterializeEngineMutation(
  options?: AgentWriteOptions<
    { data: unknown; created: boolean; warnings?: string[] },
    string
  >,
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  const refreshInventory = () => {
    for (const key of [
      'agents',
      'acp-connections',
      'acp-unregistered-connections',
      'acp-connection-registry',
      'system-status',
    ])
      void queryClient.invalidateQueries({ queryKey: [key] });
  };
  return useMutation({
    mutationKey: ['agent-connect', requestScope],
    mutationFn: (id: string) =>
      connectAndMaterializeACPRegistryEngine(id, requestScope),
    onSuccess: (data, variables) => {
      refreshInventory();
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      if (!requestScope || !(error instanceof StationRequestAuthorityError))
        refreshInventory();
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useUpdateAgentMutation(
  options?: MutationOptions<
    unknown,
    {
      slug: string;
      agent: Record<string, unknown>;
      requestScope?: ApiRequestScope;
    }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      slug,
      agent,
      requestScope,
    }: {
      slug: string;
      agent: Record<string, unknown>;
      requestScope?: ApiRequestScope;
    }) => updateAgent(slug, agent, requestScope),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey: ['agent', variables.slug] });
      queryClient.invalidateQueries({
        queryKey: ['agent-tools', variables.slug],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useDeleteAgentMutation(
  options?: AgentWriteOptions<unknown, string>,
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['agent-delete', requestScope],
    mutationFn: async (slug: string) => deleteAgent(slug, requestScope),
    onSuccess: (data, slug) => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey: ['agent', slug] });
      queryClient.invalidateQueries({ queryKey: ['agent-tools', slug] });
      options?.onSuccess?.(data, slug);
    },
    onError: (error, slug) => {
      options?.onError?.(error as Error, slug);
    },
  });
}

export function useAgentQuery(
  agentSlug: string | undefined,
  config?: QueryConfig<any>,
) {
  return useQuery({
    ...agentQueries.agent(agentSlug!, config?.readTarget),
    ...config,
    enabled: !!agentSlug && (config?.enabled ?? true),
  });
}

export function useAgentTemplatesQuery(config?: QueryConfig<AgentTemplate[]>) {
  return useWorkspaceTemplatesQuery<AgentTemplate>('agent', config);
}

/**
 * How often an open page asks again while Bedrock's models are unknown. A
 * sign-in with the AWS tools happens outside Station, and nothing reports it.
 */
const UNKNOWN_MODELS_RECHECK_MS = 5 * 60 * 1000;

export function useModelsQuery(config?: QueryConfig<any>) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  // Dedicated safe catalog key: the broader `models` prefix also owns AWS
  // profile and pricing queries and therefore must not be persisted wholesale.
  const queryKey = connectionQueryKey('model-catalog', readTarget);
  const known = useQueryClient().getQueryData<unknown[]>(queryKey);
  return useApiQuery(
    queryKey,
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/models`,
        ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error);
      }
      return result.data;
    },
    {
      // The list is kept between two openings, so an old one is read again.
      refetchOnMount: true,
      ...(known?.length === 0
        ? { refetchInterval: UNKNOWN_MODELS_RECHECK_MS }
        : {}),
      ...config,
    },
  );
}

/**
 * #3284: `GET /agents/:slug/mcp-prompts` — the MCP server prompts this agent
 * is offered as slash commands, plus the servers whose prompts could not be
 * read (so a missing command has a stated reason, not silence).
 */
export function useAgentMcpPromptsQuery(
  agentSlug: string | null | undefined,
  config?: QueryConfig<AgentMcpPromptListing>,
) {
  return useApiQuery(
    agentMcpPromptsQueryKey(agentSlug ?? ''),
    async (signal) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/agents/${encodeURIComponent(agentSlug!)}/mcp-prompts`,
        { signal, timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS },
      );
      return (await readEnvelopeOrThrow<AgentMcpPromptListing>(
        response,
      )) as AgentMcpPromptListing;
    },
    {
      retry: false,
      ...config,
      enabled: !!agentSlug && (config?.enabled ?? true),
    },
  );
}

export const agentMcpPromptsQueryKey = (agentSlug: string): string[] => [
  'agent-mcp-prompts',
  agentSlug,
];

export interface AwsProfilesResult {
  profiles: string[];
  available: boolean;
}

/**
 * Named AWS profile *names* parsed from `~/.aws/config`/`~/.aws/credentials`
 * (never secrets — see `src-server/providers/llm/aws-profiles.ts`), for the
 * Bedrock connection's "named profile" auth mode
 * (docs/design/connections-onboarding.md §3.1).
 */
export function useAwsProfilesQuery(config?: QueryConfig<AwsProfilesResult>) {
  return useApiQuery(
    ['models', 'aws-profiles'],
    async () => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/models/aws-profiles`,
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(apiErrorMessage(result, 'Failed to list AWS profiles'));
      }
      return result.data as AwsProfilesResult;
    },
    config,
  );
}

/**
 * How long the tools read keeps retrying an Agent that is still activating,
 * and how often. A create returns as soon as its write is durable, so the
 * first read after one lands mid-activation by design; retrying is the
 * difference between "the editor fills in a moment" and "the editor shows an
 * error for a state that is about to resolve itself". Bounded, because an
 * activation that never finishes must surface, not spin forever.
 */
export const AGENT_TOOLS_ACTIVATION_RETRY_MS = 15_000;
const AGENT_TOOLS_ACTIVATION_RETRY_INTERVAL_MS = 1_000;

export function useAgentToolsQuery(
  agentSlug: string | undefined,
  config?: QueryConfig<any>,
) {
  return useQuery({
    ...agentQueries.tools(agentSlug!, config?.readTarget),
    // Retry ONLY the activating case, and only within the window. Any other
    // failure keeps react-query's configured behaviour: a 409 is a real
    // answer, and retrying it would just delay saying so.
    retry: (failureCount: number, error: unknown) =>
      isAgentToolsActivatingError(error) &&
      failureCount <
        AGENT_TOOLS_ACTIVATION_RETRY_MS /
          AGENT_TOOLS_ACTIVATION_RETRY_INTERVAL_MS,
    retryDelay: AGENT_TOOLS_ACTIVATION_RETRY_INTERVAL_MS,
    ...config,
    enabled: !!agentSlug && (config?.enabled ?? true),
  });
}

/**
 * `GET /api/models/capabilities` with its provenance kept (station#3373).
 *
 * The endpoint projects one catalogue — Bedrock's `ListFoundationModels` — and
 * answers 200 with an empty list when AWS refuses the call. Reading only the
 * list therefore cannot tell "Bedrock reported no such model" from "Bedrock
 * was never asked", which is how an unconfigured Bedrock came to be rendered
 * as "no model supports images".
 */
export interface ModelCapabilitiesEnvelope {
  capabilities: any[];
  /**
   * The catalogue `capabilities` came from. A model absent from a
   * `source: 'bedrock'` envelope is simply not in Bedrock's catalogue — it
   * says nothing about a Claude Code, Codex, ACP, or Ollama model.
   */
  source: 'bedrock';
  /**
   * Whether that catalogue was actually enumerated. `false` means
   * `capabilities` is UNKNOWN, not empty — do not read an absent row as
   * "unsupported".
   */
  complete: boolean;
}

async function fetchModelCapabilitiesEnvelope(): Promise<ModelCapabilitiesEnvelope> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/models/capabilities`,
  );
  if (!response.ok) {
    if (response.status === 401) {
      // Transport auth, not AWS credentials: the route answers 200 for
      // those. Either way the catalogue was not read, so report it as
      // unknown rather than as an empty catalogue.
      return { capabilities: [], source: 'bedrock', complete: false };
    }
    throw new Error(
      `Failed to fetch model capabilities: ${response.statusText}`,
    );
  }
  const result = await response.json();
  return {
    capabilities: Array.isArray(result.data) ? result.data : [],
    source: 'bedrock',
    // Absent field (a server predating the envelope) reads as unknown, which
    // is the honest answer when nothing said otherwise.
    complete: result.complete === true,
  };
}

export function useModelCapabilitiesEnvelopeQuery(config?: QueryConfig<any>) {
  const known = useQueryClient().getQueryData<ModelCapabilitiesEnvelope>([
    'modelCapabilities',
  ]);
  return useApiQuery(['modelCapabilities'], fetchModelCapabilitiesEnvelope, {
    ...(known?.complete === false
      ? { refetchInterval: UNKNOWN_MODELS_RECHECK_MS }
      : {}),
    ...config,
  });
}

/**
 * List-only view over {@link useModelCapabilitiesEnvelopeQuery}, sharing its
 * cache entry. A consumer deciding whether a model supports something must use
 * the envelope query instead: this shape cannot express "not queryable".
 */
export function useModelCapabilitiesQuery(config?: QueryConfig<any>) {
  const query = useModelCapabilitiesEnvelopeQuery(config);
  return { ...query, data: query.data?.capabilities };
}

export function useConfigQuery(config?: QueryConfig<any>) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    connectionQueryKey('config', readTarget),
    async () => {
      const apiBase = readTarget?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/config/app`,
        ...(readTarget ? [{ requestScope: readTarget.requestScope }] : []),
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error);
      }
      return result.data;
    },
    config,
  );
}

/**
 * station#settings-revamp slice 3: per-field provenance for `GET
 * /config/app` (`SettingProvenanceEntry`, `@kontourai/station-contracts/
 * settings-registry`) — a separate cache key (`['config', 'provenance']`)
 * from `useConfigQuery`'s `['config']` so existing 15 flat-config consumers
 * of that hook never see a shape change. Both hooks hit the same route; the
 * provenance map is a sibling top-level field on the same response
 * (`{ success, data, provenance }`), not a separate endpoint.
 *
 * #2144 slice 3: an optional project slug asks the SAME route for MORE
 * provenance — `GET /config/app?project=<slug>` stamps a `scope` on each
 * file-sourced entry and reports the project as the source of whatever it
 * overrides. The slug is part of the cache key (`null` when absent) because
 * two projects genuinely have different answers, and sharing one entry would
 * let a project's attribution be served for another one — or for the
 * Station-only read, whose response has no `scope` field at all.
 *
 * The no-argument call is unchanged in every respect a caller can observe:
 * same URL, and `['config', 'provenance', null]` still invalidates under the
 * `['config']` prefix the save path already uses.
 *
 * This read is restored after a reload and does not refetch on mount by
 * default. A page that must show what is stored now passes
 * `{ refetchOnMount: true }`, which rereads out-of-date data.
 */
export function useConfigProvenanceQuery(
  slug?: string,
  config?: QueryConfig<any>,
) {
  return useApiQuery(
    ['config', 'provenance', slug ?? null],
    async () => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        slug
          ? `${apiBase}/config/app?project=${encodeURIComponent(slug)}`
          : `${apiBase}/config/app`,
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error);
      }
      return (result.provenance ?? {}) as Record<
        string,
        SettingProvenanceEntry
      >;
    },
    config,
  );
}

/**
 * The full `PUT /config/app` payload — station#settings-revamp slice-1
 * finding 4: `data` stays the flat updated config (unchanged shape, so
 * `useConfig`-style flat-config consumers don't need touching) with
 * `ignoredKeys` attached as a sibling field, mirroring the route's own
 * `{ success, data, ignoredKeys? }` response shape rather than discarding it.
 */
export interface UpdateAppConfigResult {
  data: Record<string, unknown>;
  ignoredKeys?: Array<{ key: string; reason: 'unknown' | 'runtime-derived' }>;
}

/**
 * Plain, hook-free version of the PUT so it's testable without a React
 * render (mirrors `createAgent`/`updateAgent`/`deleteAgent` above). Typed
 * input `Partial<AppConfig>` rejects a typo'd key at compile time for SDK
 * consumers, instead of silently round-tripping it to the server to be
 * dropped as `ignored: 'unknown'`.
 */
export async function updateAppConfig(
  config: Partial<AppConfig>,
  requestScope?: ApiRequestScope,
): Promise<UpdateAppConfigResult> {
  const apiBase = requestScope?.apiBase ?? (await _getApiBase());
  const response = await authenticatedFetch(`${apiBase}/config/app`, {
    requestScope,
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
  const result = await response.json();
  if (!result.success) {
    // The route's stable refusal code (e.g. #2436's
    // `approval-full-access-not-granted`) travels with the message, so a
    // caller can explain a refusal rather than offer a retry that cannot
    // succeed.
    throw Object.assign(new Error(result.error), { code: result.code });
  }
  return {
    data: result.data as Record<string, unknown>,
    ignoredKeys: result.ignoredKeys,
  };
}

export function useUpdateConfigMutation(
  options?: AgentWriteOptions<UpdateAppConfigResult, Partial<AppConfig>>,
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['config-update', requestScope],
    mutationFn: (config: Partial<AppConfig>) =>
      updateAppConfig(config, requestScope),
    onSuccess: (data, variables) => {
      try {
        options?.onSuccess?.(data, variables);
      } finally {
        void queryClient.invalidateQueries({ queryKey: ['config'] });
      }
    },
    onError: (error, variables) => options?.onError?.(error, variables),
  });
}

/**
 * Record what the person did with the guided first run (UX audit RT-02,
 * review M1).
 *
 * A separate endpoint from `updateAppConfig` because it is a TRANSITION, not a
 * setting: `POST /config/first-run` accepts only `{ status }`, refuses
 * `pending` and backward moves, and stamps the timestamp itself. The generic
 * config route refuses `firstRun` outright, so this is the only way in.
 */
export async function recordFirstRunDecision(
  next: FirstRunTransitionRequest,
): Promise<FirstRunState> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/config/first-run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(next),
  });
  const result = await response.json();
  if (!result.success) {
    throw new Error(result.error);
  }
  return result.data as FirstRunState;
}

/**
 * "Use this network" for the Wi-Fi listener (#6048): `POST
 * /config/lan-listener/network` records the network this Station's computer
 * is on now, so a `paused` listener opens there. Only the local operator may;
 * any other caller is refused (403, as is a managed policy without remote
 * clients); 404 is the preview being off and 409 a listener that is off or a
 * network that cannot be used. Resolves the listener's status.
 */
export async function confirmLanListenerNetwork(): Promise<LanListenerStatus> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/config/lan-listener/network`,
    { method: 'POST' },
  );
  const result = await response.json();
  // The route's refusals are sentences for the person; `status` tells a
  // caller it may show them.
  if (!result.success)
    throw Object.assign(new Error(result.error), {
      code: result.code,
      status: response.status,
    });
  return result.data as LanListenerStatus;
}

export function useConfirmLanListenerNetworkMutation(
  options?: MutationOptions<LanListenerStatus, void>,
) {
  return useApiMutation<LanListenerStatus, void>(
    () => confirmLanListenerNetwork(),
    {
      invalidateKeys: [['config']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useRecordFirstRunDecisionMutation(
  options?: MutationOptions<FirstRunState, FirstRunTransitionRequest>,
) {
  return useApiMutation<FirstRunState, FirstRunTransitionRequest>(
    (next) => recordFirstRunDecision(next),
    {
      invalidateKeys: [['config']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

/**
 * Whether the host records a default for new chats (`newChatDefault`).
 * `null`: its handshake could not be read. An older host has no such record,
 * so a client keeps its own fixed-order pick for the session instead.
 */
export function useNewChatDefaultCapability(enabled = true) {
  return useApiQuery(
    ['config', 'new-chat-default', 'capability'],
    async () => {
      const handshake = await readPublicStationCapabilities(
        await _getApiBase(),
      );
      return handshake ? hasCapability(handshake, 'newChatDefault') : null;
    },
    { staleTime: 5 * 60_000, retry: false, enabled },
  );
}

/** What `POST /config/new-chat-default` left standing. */
export interface RecordNewChatDefaultResult {
  /** `false`: a default already stood and a first-signed-in pick never replaces it. */
  recorded: boolean;
  newChatDefault: NewChatDefault;
}

/**
 * Record the Station's default for new chats. A `first-signed-in` pick is
 * written only while none exists; the server's 409 for a later pick is an
 * answer, not a failure, and carries the default that stands.
 */
async function recordNewChatDefault(
  next: NewChatDefault,
): Promise<RecordNewChatDefaultResult> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/config/new-chat-default`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    },
  );
  const result = await response.json();
  if (result.success) {
    return { recorded: true, newChatDefault: result.data as NewChatDefault };
  }
  if (response.status === 409 && result.data) {
    return { recorded: false, newChatDefault: result.data as NewChatDefault };
  }
  throw new Error(result.error);
}

export function useRecordNewChatDefaultMutation(
  options?: MutationOptions<RecordNewChatDefaultResult, NewChatDefault>,
) {
  return useApiMutation<RecordNewChatDefaultResult, NewChatDefault>(
    (next) => recordNewChatDefault(next),
    {
      invalidateKeys: [['config']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useStatsQuery(
  agentSlug: string | undefined,
  conversationId: string | undefined,
  config?: QueryConfig<ConversationStatsResponse>,
) {
  return useQuery({
    ...agentQueries.stats(
      agentSlug || '',
      conversationId || '',
      config?.readTarget,
    ),
    ...config,
    enabled: !!agentSlug && !!conversationId && (config?.enabled ?? true),
  });
}

import { apiErrorMessage } from '../api-core';
import {
  authenticatedFetch,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  readEnvelopeOrThrow,
} from '../client/http';
