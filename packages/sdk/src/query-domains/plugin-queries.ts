import type { PluginLifecycleProposal } from '@kontourai/station-contracts/plugin';
import { _getApiBase } from '../api';
import { hasCapability } from '../capability';
import {
  checkPluginUpdates,
  type InstalledPluginRecord,
  listPlugins,
  type PluginRecoveryPreview,
  type PluginUpdateCheckResult,
  previewPluginRecovery,
} from '../client/plugins';
import { readPublicStationCapabilities } from '../client/publicStationCapabilities';
import type { QueryConfig } from '../query-core';
import { useApiQuery } from '../query-core';
import type {
  AgentHealthStatus,
  PluginChangelogData,
  PluginProviderDetail,
  PluginSettingsData,
} from './plugin-types';

async function requestPluginSettings(
  name: string,
): Promise<PluginSettingsData> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/${encodeURIComponent(name)}/settings`,
  );
  const result = (await response.json()) as PluginSettingsData & {
    error?: string;
  };
  if (!response.ok) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch plugin settings'));
  }
  return result;
}

async function requestPluginChangelog(
  name: string,
): Promise<PluginChangelogData> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/${encodeURIComponent(name)}/changelog`,
  );
  const result = (await response.json()) as PluginChangelogData & {
    error?: string;
  };
  if (!response.ok) {
    throw new Error(
      apiErrorMessage(result, 'Failed to fetch plugin changelog'),
    );
  }
  return result;
}

async function requestPluginProviders(
  name: string,
): Promise<PluginProviderDetail[]> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/${encodeURIComponent(name)}/providers`,
  );
  const result = (await response.json()) as {
    providers?: PluginProviderDetail[];
    error?: string;
  };
  if (!response.ok) {
    throw new Error(
      apiErrorMessage(result, 'Failed to fetch plugin providers'),
    );
  }
  return result.providers || [];
}

export async function requestAgentHealth(
  slug: string,
): Promise<AgentHealthStatus> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/agents/${encodeURIComponent(slug)}/health`,
  );
  const result = (await response.json()) as AgentHealthStatus;
  if (!response.ok || result.success === false) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch agent health'));
  }
  return result;
}

export async function waitForAgentHealth(
  slug: string,
  options?: { attempts?: number; intervalMs?: number },
): Promise<AgentHealthStatus | null> {
  const attempts = options?.attempts ?? 15;
  const intervalMs = options?.intervalMs ?? 2_000;

  for (let index = 0; index < attempts; index += 1) {
    if (index > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    try {
      const health = await requestAgentHealth(slug);
      if (health.healthy) {
        return health;
      }
    } catch {
      // Ignore transient agent boot errors while polling for readiness.
    }
  }

  return null;
}

/**
 * #2323 S5: one plugin lifecycle proposal, for the Plugins view's deep link
 * from Needs attention. A proposal is an ask, never a decision; the view
 * still previews the source and takes the person's consent as it always does.
 */
export async function fetchPluginLifecycleProposal(
  id: string,
): Promise<PluginLifecycleProposal> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugin-proposals/${encodeURIComponent(id)}`,
  );
  const result = (await response.json()) as {
    proposal?: PluginLifecycleProposal;
    error?: string;
  };
  if (!response.ok || !result.proposal) {
    throw new Error(apiErrorMessage(result, 'Plugin proposal not found'));
  }
  return result.proposal;
}

export function usePluginLifecycleProposalQuery(
  id: string | null | undefined,
  config?: QueryConfig<PluginLifecycleProposal>,
) {
  return useApiQuery(
    ['plugin-proposals', id ?? null],
    () => fetchPluginLifecycleProposal(id!),
    { ...config, enabled: !!id && (config?.enabled ?? true) },
  );
}

export function usePluginsQuery(config?: QueryConfig<InstalledPluginRecord[]>) {
  return useApiQuery(
    ['plugins'],
    async () => listPlugins(await _getApiBase()),
    config,
  );
}

export function usePluginUpdatesQuery(
  config?: QueryConfig<PluginUpdateCheckResult['updates']>,
) {
  return useApiQuery(
    ['plugin-updates'],
    async (signal) =>
      (await checkPluginUpdates(await _getApiBase(), { signal })).updates,
    config,
  );
}

export function usePluginUpdateCheckQuery(
  config?: QueryConfig<PluginUpdateCheckResult>,
) {
  return useApiQuery(
    ['plugin-updates', 'check'],
    async (signal) => checkPluginUpdates(await _getApiBase(), { signal }),
    config,
  );
}

export function usePluginSettingsQuery(
  name: string | undefined,
  config?: QueryConfig<PluginSettingsData>,
) {
  return useApiQuery(
    ['plugin-settings', name ?? 'unknown'],
    () => requestPluginSettings(name!),
    { ...config, enabled: !!name && (config?.enabled ?? true) },
  );
}

export function usePluginChangelogQuery(
  name: string | undefined,
  config?: QueryConfig<PluginChangelogData>,
) {
  return useApiQuery(
    ['plugin-changelog', name ?? 'unknown'],
    () => requestPluginChangelog(name!),
    { ...config, enabled: !!name && (config?.enabled ?? true) },
  );
}

export function usePluginProvidersQuery(
  name: string | undefined,
  config?: QueryConfig<PluginProviderDetail[]>,
) {
  return useApiQuery(
    ['plugin-providers', name ?? 'unknown'],
    () => requestPluginProviders(name!),
    { ...config, enabled: !!name && (config?.enabled ?? true) },
  );
}

export function useRegistryPluginsQuery(config?: QueryConfig<any>) {
  return useApiQuery(
    ['registry-plugins'],
    async () => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/registry/plugins`,
      );
      const result = await response.json();
      return result.success ? result.data || [] : [];
    },
    config,
  );
}

import { authenticatedFetch } from '../client/http';

// ── Workspace Home role (station#3122 stage 3) ─────────
// The grant record is server-side; this build ships the read and revoke
// legs only. The status DOES ride the shared TanStack Query cache (5-minute
// staleTime through `useApiQuery`) — the honest authority rule is not "no
// cache" but "a cached `granted` never survives the server being unable to
// affirm it": `useWorkspaceHomeRoleStatus` (src-ui) consults `isError` and
// renders the floor whenever the last read failed, and every payload is
// reparsed fail-closed through the contract, so a value no server derived
// can never mount anything. There is NO client-side write path: granting
// awaits the distinct-origin consent surface, scoped separately.

import {
  parseWorkspaceHomeRoleStatus,
  type WorkspaceHomeRoleStatus,
} from '@kontourai/station-contracts/workspace-home-role';

import { apiErrorMessage } from '../api-core';
import { unlessDeadline } from '../client/request-deadline';
export const WORKSPACE_HOME_ROLE_QUERY_KEY = ['workspace-home-role'] as const;

export interface WorkspaceHomeRoleCandidateRecord {
  pluginName: string;
  paneId: string;
  name: string;
  version: string | null;
}

export interface WorkspaceHomeRoleRequestRecord {
  id: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  /**
   * The distinct-origin consent page, or `null` when there is no browser way
   * in to this request — the consent listener is down and the caller decides
   * natively instead (station#3731). Optional AND nullable on purpose: a
   * status response omits the field, a creation response can carry null, and
   * a caller narrowing on `!== undefined` alone would be handed a null at
   * runtime (review LOW).
   */
  reviewUrl?: string | null;
}

/**
 * The server's derived Home role standing, reparsed fail-closed by the
 * contract on the client — a malformed payload reads as `none` (the
 * built-in floor), never as a grant.
 */
export async function fetchWorkspaceHomeRoleStatus(): Promise<WorkspaceHomeRoleStatus> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/api/plugins/home-role`);
  const result = (await response.json()) as {
    status?: unknown;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(
      apiErrorMessage(result, 'Failed to fetch the Home role status'),
    );
  }
  return parseWorkspaceHomeRoleStatus(result.status);
}

export function useWorkspaceHomeRoleQuery(
  config?: QueryConfig<WorkspaceHomeRoleStatus>,
) {
  return useApiQuery(
    [...WORKSPACE_HOME_ROLE_QUERY_KEY],
    fetchWorkspaceHomeRoleStatus,
    config,
  );
}

export async function fetchWorkspaceHomeRoleCandidates(): Promise<
  WorkspaceHomeRoleCandidateRecord[]
> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/home-role/candidates`,
  );
  const result = (await response.json()) as {
    candidates?: WorkspaceHomeRoleCandidateRecord[];
    error?: string;
  };
  if (!response.ok) {
    throw new Error(
      apiErrorMessage(result, 'Failed to fetch Home role candidates'),
    );
  }
  return result.candidates ?? [];
}

export function useWorkspaceHomeRoleCandidatesQuery(
  config?: QueryConfig<WorkspaceHomeRoleCandidateRecord[]>,
) {
  return useApiQuery(
    ['workspace-home-role-candidates'],
    fetchWorkspaceHomeRoleCandidates,
    config,
  );
}

/**
 * Opens a Home role request. This mints no authority: the returned
 * `reviewUrl` is the distinct-origin consent page (station#3677), and only
 * an authenticated, user-activated decision on that page can grant. A 503
 * here is the consent surface failing CLOSED — approvals are unavailable
 * while the rest of Station stays usable.
 *
 * `reviewUrl` is ABSENT when the consent listener is down and the caller can
 * decide in native OS chrome instead (station#3731). That is not a degraded
 * response to paper over: it says "there is no browser way in to this
 * request", and a caller without the native path must treat it as a refusal
 * rather than opening a popup at nothing.
 */
export async function createWorkspaceHomeRoleRequest(input: {
  pluginName: string;
  paneId: string;
}): Promise<WorkspaceHomeRoleRequestRecord> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/home-role/requests`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  const result = (await response.json()) as {
    request?: WorkspaceHomeRoleRequestRecord;
    error?: string;
  };
  if (!response.ok || !result.request?.id) {
    throw new Error(
      apiErrorMessage(result, 'Could not open a Home role request'),
    );
  }
  return result.request;
}

export async function fetchWorkspaceHomeRoleRequest(
  id: string,
): Promise<WorkspaceHomeRoleRequestRecord> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/home-role/requests/${encodeURIComponent(id)}`,
  );
  const result = (await response.json()) as {
    request?: WorkspaceHomeRoleRequestRecord;
    error?: string;
  };
  if (!response.ok || !result.request?.id) {
    throw new Error(apiErrorMessage(result, 'Home role request not found'));
  }
  return result.request;
}

/** Revocation: the built-in Home is what remains — the fail-closed direction. */
export async function revokeWorkspaceHomeRoleGrant(): Promise<void> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/home-role`,
    { method: 'DELETE' },
  );
  if (!response.ok) {
    const result = (await response
      .json()
      .catch(unlessDeadline(() => null))) as {
      error?: string;
    } | null;
    throw new Error(
      apiErrorMessage(result ?? {}, 'Failed to revoke the Home role'),
    );
  }
}

export async function requestPluginRecoveryPreview(name: string) {
  return previewPluginRecovery(await _getApiBase(), name);
}

export function usePluginRecoveryPreviewQuery(
  name: string | undefined,
  config?: QueryConfig<PluginRecoveryPreview>,
) {
  return useApiQuery(
    ['plugin-recovery-preview', name ?? 'unknown'],
    () => requestPluginRecoveryPreview(name!),
    {
      ...config,
      enabled: !!name && (config?.enabled ?? true),
    },
  );
}

/**
 * #5995: whether the host installs a plugin's Agents on the engine chosen in
 * the install preview (`pluginAgentEngines`). `null`: its handshake could not
 * be read. An older host ignores the choice, so a client offers it only here.
 */
export function usePluginAgentEnginesCapability(enabled = true) {
  return useApiQuery(
    ['plugins', 'agent-engines', 'capability'],
    async () => {
      const handshake = await readPublicStationCapabilities(
        await _getApiBase(),
      );
      return handshake ? hasCapability(handshake, 'pluginAgentEngines') : null;
    },
    { staleTime: 5 * 60_000, retry: false, enabled },
  );
}

/**
 * #6085: whether a registry install (`POST /api/registry/plugins/install`)
 * applies the engine chosen in the preview (`pluginRegistryAgentEngines`).
 * `null`: its handshake could not be read.
 */
export function usePluginRegistryAgentEnginesCapability(enabled = true) {
  return useApiQuery(
    ['plugins', 'registry-agent-engines', 'capability'],
    async () => {
      const handshake = await readPublicStationCapabilities(
        await _getApiBase(),
      );
      return handshake
        ? hasCapability(handshake, 'pluginRegistryAgentEngines')
        : null;
    },
    { staleTime: 5 * 60_000, retry: false, enabled },
  );
}
