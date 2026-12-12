import type {
  ACPConnectionRegistryEntry,
  ACPPublicRegistrySourceStatus,
} from '@kontourai/station-contracts/acp';
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { _getApiBase } from '../api';
import {
  type MutationOptions,
  type QueryConfig,
  useApiQuery,
} from '../query-core';

export type { ACPConnectionRegistryEntry, ACPPublicRegistrySourceStatus };

export interface FileSystemBrowseEntry {
  name: string;
  isDirectory: boolean;
  /**
   * Full path of this entry as the server canonicalizes it (`/tmp/src`,
   * `C:\Projects`). Windows drive entries carry their drive root (`C:\`).
   * Absent on older servers; clients fall back to joining `name` onto the
   * listing's `path`.
   */
  path?: string;
  /**
   * Whether this folder is a Git repository, by structure (a real `.git`
   * directory with a `HEAD`, or a worktree's `gitdir:` file naming an existing
   * git directory). Only the
   * operator in person, for New Project's own form, is told. Absent for every
   * other caller, for older servers, and for a folder past the first few
   * hundred of a very wide listing: absent means unknown, never "not a
   * repository".
   */
  isGitRepository?: boolean;
}

export interface FileSystemBrowseResult {
  path: string;
  entries: FileSystemBrowseEntry[];
  /**
   * Navigation parent of this listing — where `..` goes — or `null` at the
   * top of the hierarchy (POSIX `/`; the Windows drive-listing level).
   * Absent on older servers; clients fall back to deriving it locally.
   */
  parent?: string | null;
  /**
   * Human-readable label for the current location. Defaults to `path` when
   * absent; the Windows drive-listing level reports "This PC".
   */
  label?: string;
  /**
   * `false` when this listing is a navigation-only level (the Windows drive
   * listing) and must not be selected as a folder. Absent means selectable.
   */
  selectable?: boolean;
}

export interface ACPConnectionInfo {
  id: string;
  registryId?: string;
  installerId?: string;
  installerDetected?: boolean;
  name: string;
  icon?: string;
  command?: string;
  /** The host supports applying approval modes to this engine's ACP asks. */
  stationApprovalRequests?: true;
  /** Older hosts may return the original arguments. */
  args?: string[];
  /** The host has saved arguments that it omits from this response. */
  argsConfigured?: true;
  interactiveArgsConfigured?: true;
  cwd?: string;
  enabled: boolean;
  status: string;
  modes: string[];
  sessionId: string | null;
  mcpServers: string[];
  slashCommands?: AcpSlashCommandDescriptor[];
  currentModel: string | null;
  source?: 'user' | 'plugin';
  interactive?: {
    args: string[];
  };
  configOptions?: Array<{
    category: string;
    currentValue?: string;
    /**
     * ACP select options arrive as { value, name } objects (OpenCode, Kiro);
     * plain strings are tolerated for engines that send the bare form.
     */
    options?: Array<string | { value: string; name?: string }>;
  }>;
  /**
   * The model catalog Station offers for this connection: its model config
   * option when it has one, else `sessionModels` (#352).
   */
  advertisedModels?: Array<{ id: string; name: string }>;
  /**
   * #352: the session's `models` list, for an engine that offers no model
   * config option and switches with `session/set_model`.
   */
  sessionModels?: {
    currentModelId?: string;
    availableModels: Array<{
      modelId: string;
      name?: string;
      description?: string;
    }>;
  };
  /**
   * Explicit opt-in (docs/design/connections-onboarding.md §5): ids of
   * Station tool servers passed through to this connection's ACP sessions
   * as MCP servers. Absent/empty ⇒ passthrough is off (the default).
   */
  provideToolServers?: string[];
  /** Consecutive checks that reached their deadline with the engine still running. */
  deadlineMissStreak?: number;
  /** Elapsed time for the last check, before process cleanup. */
  lastProbeDurationMs?: number;
  /**
   * Why the check failed, from the probe's most recent failure
   * (`acp-manager-view.ts`). Absent whenever the connection is available or
   * no probe has failed. `GET /api/acp/connections` has always carried it;
   * this type finally admits it so a setup surface can say what happened
   * instead of "this provider needs more setup" (CI-R8).
   */
  lastError?: {
    message: string;
    phase: string;
    /**
     * A failure Station can name (`managed-runtime-not-installed`,
     * `engine-update-required`). A surface says it in its own words rather
     * than showing the probe's text; for `engine-update-required` the
     * message is Station's own, from the engine's built-in entry.
     */
    code?: string;
  };
}

export interface AcpSlashCommandDescriptor {
  name: string;
  description?: string;
  hint?: string;
}

async function requestTemplates<T = any>(type?: string): Promise<T[]> {
  const apiBase = await _getApiBase();
  const suffix = type ? `?type=${encodeURIComponent(type)}` : '';
  const response = await authenticatedFetch(
    `${apiBase}/api/templates${suffix}`,
  );
  const result = await response.json();
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch templates'));
  }
  return (result.data || []) as T[];
}

async function requestFileSystemBrowse(
  path?: string,
  requestScope?: ApiRequestScope,
  signal?: AbortSignal,
): Promise<FileSystemBrowseResult> {
  const apiBase = requestScope?.apiBase ?? (await _getApiBase());
  const suffix = path ? `?path=${encodeURIComponent(path)}` : '';
  const response = await authenticatedFetch(
    `${apiBase}/api/fs/browse${suffix}`,
    requestScope ? { requestScope, signal } : undefined,
  );
  const result = await response.json();
  if (!result.success) {
    // station#765 (F7-class): the New Project directory pre-check must tell
    // the server's VERDICT about a path (a 4xx from `pathAccessFailure` —
    // not found / not permitted / not a folder) apart from a check that
    // failed to HAPPEN (5xx, dead backend). The message alone cannot carry
    // that, so the HTTP status rides on the thrown error. A transport-level
    // failure (network refusal, non-JSON proxy response) throws before this
    // line and carries no `status`, which consumers must read as "no
    // verdict".
    throw Object.assign(
      new Error(apiErrorMessage(result, 'Failed to browse filesystem')),
      { status: response.status },
    );
  }
  return result.data as FileSystemBrowseResult;
}

export async function fetchACPConnections(): Promise<ACPConnectionInfo[]> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/acp/connections`);
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPConnectionInfo[];
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch ACP connections'));
  }
  return result.data ?? [];
}

/**
 * Live probe status for every connection the server is probing, including a
 * saved connection whose engine is not registered yet (which
 * `fetchACPConnections` does not list). `probing` while a first contact is
 * still running.
 */
export interface ACPConnectionProbeStatus {
  id: string;
  name: string;
  status: string;
  /** Consecutive checks that reached their deadline with the engine still running. */
  deadlineMissStreak?: number;
  /** Elapsed time for the last check, before process cleanup. */
  lastProbeDurationMs?: number;
  lastError?: {
    message: string;
    phase: string;
    /**
     * A failure Station can name (`managed-runtime-not-installed`,
     * `engine-update-required`). A surface says it in its own words rather
     * than showing the probe's text; for `engine-update-required` the
     * message is Station's own, from the engine's built-in entry.
     */
    code?: string;
  };
}

export async function fetchACPConnectionProbeStatuses(): Promise<
  ACPConnectionProbeStatus[]
> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/acp/status`);
  const result = (await response.json()) as {
    success: boolean;
    data?: { connections?: ACPConnectionProbeStatus[] };
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch engine status'));
  }
  return result.data?.connections ?? [];
}

export async function fetchACPConnectionRegistry(): Promise<
  ACPConnectionRegistryEntry[]
> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/acp/registry`);
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPConnectionRegistryEntry[];
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch ACP registry'));
  }
  return result.data ?? [];
}

/**
 * Arguments from the setup form's one-line field; blank means none. Words
 * split on whitespace; "double" or 'single' quotes keep spaces inside one
 * argument, and inside double quotes a backslash escapes `"` or `\`.
 * `joinACPArgs` writes the line this reads back unchanged.
 */
export function splitACPArgs(line: string): string[] {
  const args: string[] = [];
  let current = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i] as string;
    if (
      quote === '"' &&
      char === '\\' &&
      (line[i + 1] === '"' || line[i + 1] === '\\')
    ) {
      current += line[i + 1];
      i += 1;
    } else if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

/** The setup form's one-line field for saved arguments (see `splitACPArgs`). */
export function joinACPArgs(args: readonly string[]): string {
  return args
    .map((arg) =>
      /[\s"']/.test(arg) ? `"${arg.replace(/(["\\])/g, '\\$1')}"` : arg,
    )
    .join(' ');
}

/**
 * Saved connections whose engine never registered (a failed first add).
 * Not part of `fetchACPConnections`: they are not installed engines.
 */
export async function fetchUnregisteredACPConnections(): Promise<
  ACPConnectionInfo[]
> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/connections/unregistered`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPConnectionInfo[];
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch engines'));
  }
  return result.data ?? [];
}

/**
 * Retry check: re-probe a saved connection from its saved config and
 * register it when it connects. Answers its status (`probing` while a first
 * start continues on the server).
 */
export async function checkACPConnection(
  id: string,
): Promise<ACPConnectionInfo | undefined> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/connections/${encodeURIComponent(id)}/check`,
    { method: 'POST' },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPConnectionInfo;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to check the engine'));
  }
  return result.data;
}

export async function createACPConnection(data: {
  id: string;
  name?: string;
  command: string;
  args?: string[] | string;
  icon?: string;
  cwd?: string;
  enabled?: boolean;
}) {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/acp/connections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...data,
      args: typeof data.args === 'string' ? splitACPArgs(data.args) : data.args,
    }),
  });
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPConnectionInfo;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to create ACP connection'));
  }
  return result.data;
}

type ACPConnectionUpdates = Record<string, unknown> & {
  /** Explicitly clears saved launch arguments. Omitted or empty args keep them. */
  argsClearRequested?: boolean;
};

export async function updateACPConnection(
  id: string,
  updates: ACPConnectionUpdates,
) {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/connections/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPConnectionInfo;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to update ACP connection'));
  }
  return result.data;
}

export async function deleteACPConnection(id: string): Promise<void> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/connections/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to delete ACP connection'));
  }
}

export async function reconnectACPConnection(id: string): Promise<boolean> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/connections/${encodeURIComponent(id)}/reconnect`,
    {
      method: 'POST',
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
    detail?: string;
  };
  if (!result.success) {
    // The route attaches a sanitized, bounded `detail` (acp.ts) beside its
    // generic `error`; the shared helper does not read that field, so the
    // actionable sentence would be dropped and the reader would only ever
    // see "Could not check <engine>".
    const base = apiErrorMessage(result, 'Could not check the engine.');
    throw new Error(result.detail ? `${base} ${result.detail}` : base);
  }
  return true;
}

export async function fetchACPPublicRegistrySource(): Promise<ACPPublicRegistrySourceStatus> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/acp/registry/source`);
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPPublicRegistrySourceStatus;
    error?: string;
  };
  if (!result.success || !result.data) {
    throw new Error(
      apiErrorMessage(result, 'Failed to read the public registry status'),
    );
  }
  return result.data;
}

export type ACPPublicRegistryRefresh =
  | { status: 'refreshed'; source: ACPPublicRegistrySourceStatus }
  /** This credential lacks the operate scope a refresh requires. */
  | { status: 'not-permitted' };

/**
 * Asks the host to download the public agent registry now. The host joins a
 * download already running and reuses a very recent result; a scope refusal
 * is returned as `not-permitted`, any other failure throws.
 */
export async function refreshACPPublicRegistrySource(): Promise<ACPPublicRegistryRefresh> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/registry/source/refresh`,
    { method: 'POST' },
  );
  const result = (await response.json().catch(unlessDeadline(() => ({})))) as {
    success?: boolean;
    data?: ACPPublicRegistrySourceStatus;
    error?: string | { code?: string };
  };
  const code =
    typeof result.error === 'object' ? result.error?.code : undefined;
  if (response.status === 403 && code === 'insufficient_scope') {
    return { status: 'not-permitted' };
  }
  if (!result.success || !result.data) {
    throw new Error(
      code
        ? `Failed to check the public registry (${code})`
        : apiErrorMessage(
            result as { error?: string },
            'Failed to check the public registry',
          ),
    );
  }
  return { status: 'refreshed', source: result.data };
}

/**
 * What the host's one look for engines saw during a re-check. `observed` lists
 * only the engines whose lookup completed in that look, with the time it was
 * made; one it could not verify is absent. `unobserved` says the look could not
 * be made (it ran out of time, failed, or was already running before the
 * re-check began). Neither reports an engine from an earlier look.
 */
export type ACPEngineDetection =
  | {
      status: 'observed';
      observedAt: string;
      engines: ExternalEngineReadinessProjection[];
    }
  | {
      status: 'unobserved';
      reason: 'timed_out' | 'failed' | 'earlier_scan';
      /**
       * Why a `failed` look will not mend by asking again right away: the
       * host's saved settings could not be read and two earlier reads are
       * still stuck (one settling makes room again). A
       * reader that does not know it treats the reply as an ordinary `failed`.
       */
      cause?: 'settings_unreadable';
    };

export type ACPConnectionRegistryRecheck =
  | {
      status: 'rechecked';
      entries: ACPConnectionRegistryEntry[];
      /** Absent from a host that does not report what its look saw. */
      detection?: ACPEngineDetection;
    }
  /** This credential lacks the operate scope the host's re-check requires. */
  | { status: 'not-permitted' };

/**
 * Asks the host to re-read its login-shell PATH and detect engines again, so
 * one installed since it started can be found, and reports what that one look
 * saw (`detection`). The host rate-limits the re-read and requires the operate
 * scope; a refusal for scope is returned as `not-permitted`, any other failure
 * throws.
 */
export async function recheckACPConnectionRegistry(): Promise<ACPConnectionRegistryRecheck> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/acp/registry/recheck`, {
    method: 'POST',
  });
  const result = (await response.json().catch(unlessDeadline(() => ({})))) as {
    success?: boolean;
    data?: ACPConnectionRegistryEntry[];
    detection?: ACPEngineDetection;
    error?: string | { code?: string };
  };
  const code =
    typeof result.error === 'object' ? result.error?.code : undefined;
  // Only the runtime's scope gate answers "this credential may not"; an
  // origin refusal or any other 403 is a failure the caller should see.
  if (response.status === 403 && code === 'insufficient_scope') {
    return { status: 'not-permitted' };
  }
  if (!result.success) {
    throw new Error(
      code
        ? `Failed to re-check engines (${code})`
        : apiErrorMessage(
            result as { error?: string },
            'Failed to re-check engines',
          ),
    );
  }
  return {
    status: 'rechecked',
    entries: result.data ?? [],
    ...(result.detection ? { detection: result.detection } : {}),
  };
}

/**
 * The command a person confirmed for a public registry listing. The host
 * refuses the install when it no longer lists exactly this command.
 */
export interface ACPRegistryConfirmedCommand {
  command: string;
  args: string[];
}

export async function installACPConnectionRegistryEntry(
  id: string,
  confirmCommand?: ACPRegistryConfirmedCommand,
): Promise<ACPConnectionInfo | undefined> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/registry/${encodeURIComponent(id)}/install`,
    {
      method: 'POST',
      ...(confirmCommand
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmCommand }),
          }
        : {}),
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: ACPConnectionInfo;
    error?: string;
  };
  if (!result.success) {
    throw new Error(
      apiErrorMessage(result, 'Failed to install ACP registry entry'),
    );
  }
  return result.data;
}

/** The registry install's additive Agent receipt, when this is a local home. */
export interface ACPRegistryInstallAgentReceipt {
  data: unknown;
  created: boolean;
  warnings?: string[];
}

function acpRegistryInstallErrorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object') {
    const { code, correlationId } = error as {
      code?: unknown;
      correlationId?: unknown;
    };
    if (typeof code === 'string' && code.trim()) {
      return typeof correlationId === 'string' && correlationId.trim()
        ? `Failed to connect engine (${code}; correlation ID: ${correlationId}).`
        : `Failed to connect engine (${code}).`;
    }
  }
  return 'Failed to connect engine';
}

/**
 * The engine's first start is still running on the server (the add answered
 * `probing`): neither connected nor failed. Station registers the engine and
 * adds its Agent if that start succeeds while Station keeps running.
 */
export class EngineStillStartingError extends Error {
  constructor(readonly engineName: string) {
    super(
      `${engineName} is still starting for the first time. If it connects while Station is running, its Agent is added then; otherwise add it again later.`,
    );
    this.name = 'EngineStillStartingError';
  }
}

/**
 * The engine was saved but its first probe failed. Carries the probe's own
 * reason, so a surface can say which kind of failure it was; the message is
 * the diagnostic the connection recorded, never shown as is.
 */
class EngineDidNotConnectError extends Error {
  constructor(
    readonly engineName: string,
    readonly lastError: { message: string; phase: string; code?: string },
  ) {
    super(
      `${engineName} did not connect. ${lastError.phase}: ${lastError.message}`,
    );
    this.name = 'EngineDidNotConnectError';
  }
}

export async function connectAndMaterializeACPRegistryEngine(
  id: string,
): Promise<ACPRegistryInstallAgentReceipt> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/acp/registry/${encodeURIComponent(id)}/install`,
    { method: 'POST' },
  );
  const result = (await response.json()) as {
    success?: boolean;
    error?: unknown;
    data?: Partial<ACPConnectionInfo>;
    agent?: {
      data?: unknown;
      created?: boolean;
      warnings?: string[];
    };
  };
  if (!response.ok || !result.success) {
    throw new Error(acpRegistryInstallErrorMessage(result.error));
  }
  if (!result.agent) {
    if (result.data?.status === 'probing') {
      throw new EngineStillStartingError(result.data.name ?? id);
    }
    // The engine's first probe failed: the route saved the connection but
    // registered no Agent, and its `data` carries the probe's reason.
    const failure = result.data?.lastError;
    if (failure) {
      throw new EngineDidNotConnectError(result.data?.name ?? id, failure);
    }
    throw new Error(
      'Engine connection was saved, but no Agent receipt was returned.',
    );
  }
  return {
    data: result.agent.data,
    created: result.agent.created === true,
    ...(result.agent.warnings ? { warnings: result.agent.warnings } : {}),
  };
}

export function useTemplatesQuery<T = any>(
  type?: string,
  config?: QueryConfig<T[]>,
) {
  return useApiQuery(
    ['templates', type ?? 'all'],
    () => requestTemplates<T>(type),
    config,
  );
}

export function useFileSystemBrowseQuery(
  path?: string,
  config?: QueryConfig<FileSystemBrowseResult> & {
    requestScope?: ApiRequestScope;
  },
) {
  const scope = config?.requestScope;
  return useApiQuery(
    [
      'fs',
      'browse',
      path ?? '~',
      ...(scope ? [scope.apiBase, scope.authorityKey] : []),
    ],
    (signal) => requestFileSystemBrowse(path, scope, signal),
    scope ? { ...config, cancelWhenInactive: true, gcTime: 0 } : config,
  );
}

export function useACPConnectionsQuery(
  config?: QueryConfig<ACPConnectionInfo[]>,
) {
  return useApiQuery(['acp-connections'], () => fetchACPConnections(), {
    staleTime: config?.staleTime ?? 5_000,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

export function useACPConnectionProbeStatusesQuery(
  config?: QueryConfig<ACPConnectionProbeStatus[]>,
) {
  return useApiQuery(
    ['acp-connection-probe-status'],
    () => fetchACPConnectionProbeStatuses(),
    {
      staleTime: config?.staleTime ?? 0,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? true,
      refetchInterval: config?.refetchInterval,
    },
  );
}

export function useUnregisteredACPConnectionsQuery(
  config?: QueryConfig<ACPConnectionInfo[]>,
) {
  return useApiQuery(
    ['acp-unregistered-connections'],
    () => fetchUnregisteredACPConnections(),
    {
      staleTime: config?.staleTime ?? 5_000,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? true,
    },
  );
}

function invalidateACPInventory(queryClient: QueryClient) {
  for (const key of [
    'acp-connections',
    'engine-setup',
    'connections',
    'agents',
    'acp-unregistered-connections',
    'acp-connection-registry',
  ])
    void queryClient.invalidateQueries({ queryKey: [key] });
}

export function useCheckACPConnectionMutation(
  options?: MutationOptions<ACPConnectionInfo | undefined, string>,
) {
  const queryClient = useQueryClient();
  return useMutation<ACPConnectionInfo | undefined, Error, string>({
    mutationFn: async (id) => checkACPConnection(id),
    onSettled: () => {
      invalidateACPInventory(queryClient);
    },
    onSuccess: (data, variables) => options?.onSuccess?.(data, variables),
    onError: (error, variables) =>
      options?.onError?.(error as Error, variables),
  });
}

export function useACPConnectionRegistryQuery(
  config?: QueryConfig<ACPConnectionRegistryEntry[]>,
) {
  return useApiQuery(
    ['acp-connection-registry'],
    () => fetchACPConnectionRegistry(),
    {
      staleTime: config?.staleTime ?? 30_000,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? true,
    },
  );
}

export function useACPPublicRegistrySourceQuery(
  config?: QueryConfig<ACPPublicRegistrySourceStatus>,
) {
  return useApiQuery(
    ['acp-public-registry-source'],
    () => fetchACPPublicRegistrySource(),
    {
      staleTime: config?.staleTime ?? 30_000,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? true,
    },
  );
}

export function useCreateACPConnectionMutation(
  options?: MutationOptions<
    ACPConnectionInfo | undefined,
    {
      id: string;
      name?: string;
      command: string;
      args?: string[] | string;
      icon?: string;
      cwd?: string;
      enabled?: boolean;
    }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation<
    ACPConnectionInfo | undefined,
    Error,
    {
      id: string;
      name?: string;
      command: string;
      args?: string[] | string;
      icon?: string;
      cwd?: string;
      enabled?: boolean;
    }
  >({
    mutationFn: async (data) => createACPConnection(data),
    onSuccess: (data, variables) => {
      invalidateACPInventory(queryClient);
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/** An entry id, or an id with the command confirmed for a public listing. */
export type ACPRegistryInstallRequest =
  | string
  | { id: string; confirmCommand?: ACPRegistryConfirmedCommand };

export function useInstallACPConnectionRegistryEntryMutation(
  options?: MutationOptions<
    ACPConnectionInfo | undefined,
    ACPRegistryInstallRequest
  >,
) {
  const queryClient = useQueryClient();
  return useMutation<
    ACPConnectionInfo | undefined,
    Error,
    ACPRegistryInstallRequest
  >({
    mutationFn: async (request) =>
      typeof request === 'string'
        ? installACPConnectionRegistryEntry(request)
        : installACPConnectionRegistryEntry(request.id, request.confirmCommand),
    onSuccess: (data, variables) => {
      invalidateACPInventory(queryClient);
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useUpdateACPConnectionMutation(
  options?: MutationOptions<
    ACPConnectionInfo | undefined,
    { id: string; updates: ACPConnectionUpdates }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation<
    ACPConnectionInfo | undefined,
    Error,
    { id: string; updates: ACPConnectionUpdates }
  >({
    mutationFn: async ({ id, updates }) => updateACPConnection(id, updates),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['acp-connections'] });
      queryClient.invalidateQueries({ queryKey: ['engine-setup'] });
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({
        queryKey: ['acp-unregistered-connections'],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useDeleteACPConnectionMutation(
  options?: MutationOptions<void, string>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => deleteACPConnection(id),
    onSuccess: (data, variables) => {
      invalidateACPInventory(queryClient);
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useReconnectACPConnectionMutation(
  options?: MutationOptions<boolean, string>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => reconnectACPConnection(id),
    // Success or failure, the check changed the engine's readiness: the
    // engine list and its detail read it, not only the ACP list.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['acp-connections'] });
      queryClient.invalidateQueries({ queryKey: ['engine-setup'] });
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({
        queryKey: ['acp-unregistered-connections'],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

import { apiErrorMessage } from '../api-core';
import { type ApiRequestScope, authenticatedFetch } from '../client/http';
import { unlessDeadline } from '../client/request-deadline';
