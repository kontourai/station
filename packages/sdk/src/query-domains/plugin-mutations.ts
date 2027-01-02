import {
  type PluginInstallationRevision,
  type PluginInstallResult,
  readPluginLifecycleResponse,
} from '@kontourai/station-contracts/plugin';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { _getApiBase, addProjectLayoutFromPlugin } from '../api';
import { apiErrorMessage } from '../api-core';
import { envelopeError } from '../client/api-error-message';
import { authenticatedFetch, readJsonBody } from '../client/http';
import type { MutationOptions } from '../query-core';

function invalidatePluginQueries(
  queryClient: ReturnType<typeof useQueryClient>,
) {
  queryClient.invalidateQueries({ queryKey: ['plugins'] });
  queryClient.invalidateQueries({ queryKey: ['plugin-updates'] });
  // #2323 S4: an install, update or removal changes which source digest a
  // Project folder is compared with.
  queryClient.invalidateQueries({ queryKey: ['plugin-sources'] });
}

/**
 * #2323 S5: completing or dismissing a proposal removes an attention row, so
 * a lifecycle change that named one refreshes the inbox as well as Plugins.
 */
function invalidatePluginProposalQueries(
  queryClient: ReturnType<typeof useQueryClient>,
) {
  queryClient.invalidateQueries({ queryKey: ['plugin-proposals'] });
  queryClient.invalidateQueries({ queryKey: ['attention'] });
}

function invalidatePluginGraphQueries(
  queryClient: ReturnType<typeof useQueryClient>,
) {
  queryClient.invalidateQueries({ queryKey: ['layouts'] });
  queryClient.invalidateQueries({ queryKey: ['agents'] });
  queryClient.invalidateQueries({ queryKey: ['projects'] });
}

export async function reloadPlugins(): Promise<{
  success: boolean;
  loaded?: number;
  /** Apps whose providers did not load; what they had before stays. */
  notLoaded?: string[];
}> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/api/plugins/reload`, {
    method: 'POST',
  });
  const result = (await response.json()) as {
    success: boolean;
    loaded?: number;
    notLoaded?: string[];
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to reload plugins'));
  }
  return result;
}

export type { PluginInstallConsent } from '../client/plugins';

import {
  confirmInterruptedPluginChange,
  deletePluginFilesPutAside,
  type PluginInstallConsent,
  type PluginRecoveryInput,
  recoverPlugin,
} from '../client/plugins';

export function usePluginInstallMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      source,
      skip,
      consent,
      dataPolicy,
      expectedInstallation,
      proposalId,
      agentEngines,
    }: {
      source: string;
      skip?: string[];
      consent: PluginInstallConsent;
      dataPolicy?: 'preserve' | 'retain-and-reset';
      expectedInstallation?: PluginInstallationRevision | null;
      /** #2323 S5: the proposal this install completes, if any. */
      proposalId?: string;
      /**
       * #5995: the engine connection each contributed Agent runs on, by slug
       * (`null`: Station's own engine). Send only when the host has
       * `pluginAgentEngines` (`usePluginAgentEnginesCapability`).
       */
      agentEngines?: Record<string, string | null>;
    }): Promise<PluginInstallResult> => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugins/install`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source,
            skip,
            consent,
            dataPolicy,
            expectedInstallation,
            ...(proposalId ? { proposalId } : {}),
            ...(agentEngines && Object.keys(agentEngines).length > 0
              ? { agentEngines }
              : {}),
          }),
        },
      );
      const result = (await response.json()) as PluginInstallResult;
      // A saved install whose activation did not complete resolves: the
      // plugin is installed and not active until recovered. Callers read it
      // with `pluginLifecycleUnapplied(result)`; it is not a failure.
      if (
        readPluginLifecycleResponse(response.status, result).state === 'refused'
      )
        throw new Error(apiErrorMessage(result, 'Install failed'));
      return result;
    },
    // Invalidated for a saved-but-inactive install too: its row now exists.
    onSuccess: (_result, variables) => {
      invalidatePluginQueries(queryClient);
      invalidatePluginGraphQueries(queryClient);
      if (variables.proposalId) invalidatePluginProposalQueries(queryClient);
    },
  });
}

export function usePluginPreviewMutation() {
  return useMutation({
    mutationFn: async (source: string) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugins/preview`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source }),
        },
      );
      return response.json();
    },
  });
}

/**
 * Preview a REGISTRY entry by catalog id. Registry listings carry provider
 * labels rather than source paths, so the server resolves the id through its
 * registry providers and stages the same source an install of that id would
 * use. An id the plugin registry cannot resolve answers
 * `{ valid: false, code: 'registry-plugin-not-found' }`, which is how a
 * caller learns the entry is not a plugin at all.
 */
export function usePluginRegistryPreviewMutation() {
  return useMutation({
    mutationFn: async (registryId: string) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugins/preview`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ registryId }),
        },
      );
      return response.json();
    },
  });
}

/**
 * A plugin name, or (#2323 S5) a name with the proposal the change
 * completes. The plain string form is unchanged for every existing caller.
 */
export type PluginLifecycleTarget =
  | string
  | {
      name: string;
      proposalId?: string;
      /** Removal only: the row's `removalRevision`, as the person saw it. */
      revision?: string;
    };

export function pluginLifecycleTargetName(
  target: PluginLifecycleTarget,
): string {
  return typeof target === 'string' ? target : target.name;
}

/**
 * The request body naming the proposal a change completes, the same
 * `proposalId` field `POST /install` takes. Absent for the plain name form,
 * which sends exactly what it sent before.
 */
function proposalBody(
  target: PluginLifecycleTarget,
): Pick<RequestInit, 'headers' | 'body'> {
  return typeof target === 'string' || !target.proposalId
    ? {}
    : {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proposalId: target.proposalId }),
      };
}

export function usePluginUpdateMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (target: PluginLifecycleTarget) => {
      const name = pluginLifecycleTargetName(target);
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugins/${encodeURIComponent(name)}/update`,
        { method: 'POST', ...proposalBody(target) },
      );
      const result = await response.json();
      // A saved update whose activation did not complete resolves: the new
      // version is installed and not active (`pluginLifecycleUnapplied`).
      if (
        readPluginLifecycleResponse(response.status, result).state === 'refused'
      )
        throw new Error(apiErrorMessage(result, 'Update failed'));
      return result;
    },
    onSuccess: (_result, target) => {
      invalidatePluginQueries(queryClient);
      if (typeof target !== 'string' && target.proposalId)
        invalidatePluginProposalQueries(queryClient);
    },
  });
}

export function usePluginRemoveMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (target: PluginLifecycleTarget) => {
      const name = pluginLifecycleTargetName(target);
      const revision = typeof target === 'string' ? '' : target.revision;
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugins/${encodeURIComponent(name)}${revision ? `?revision=${revision}` : ''}`,
        { method: 'DELETE', ...proposalBody(target) },
      );
      const result = await response.json();
      // A saved removal whose runtime reload did not finish resolves: the
      // plugin is removed and the runtime finishes unloading it on its next
      // reconciliation (`pluginLifecycleUnapplied`).
      if (
        readPluginLifecycleResponse(response.status, result).state === 'refused'
      )
        throw new Error(apiErrorMessage(result, 'Remove failed'));
      return result;
    },
    onSuccess: (_result, target) => {
      queryClient.invalidateQueries({ queryKey: ['plugins'] });
      queryClient.invalidateQueries({ queryKey: ['layouts'] });
      if (typeof target !== 'string' && target.proposalId)
        invalidatePluginProposalQueries(queryClient);
    },
    // A refused removal often means that this window shows an old row.
    onError: () => queryClient.invalidateQueries({ queryKey: ['plugins'] }),
  });
}

/** #2323 S5: close a plugin lifecycle proposal without acting on it. */
export function useDismissPluginLifecycleProposalMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugin-proposals/${encodeURIComponent(id)}/dismiss`,
        { method: 'POST' },
      );
      const result = await response.json();
      if (!result.success)
        throw new Error(apiErrorMessage(result, 'Dismiss failed'));
      return result as { success: true };
    },
    onSuccess: () => invalidatePluginProposalQueries(queryClient),
    retry: false,
  });
}

export function usePluginProviderToggleMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async ({
      pluginName,
      disabled,
    }: {
      pluginName: string;
      disabled: string[];
    }) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugins/${encodeURIComponent(pluginName)}/overrides`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ disabled }),
        },
      );
      const result = (await response.json()) as {
        success?: boolean;
        error?: string;
      };
      if (!response.ok || !result.success)
        throw new Error(
          apiErrorMessage(
            result,
            'Plugin provider settings may have changed. Refresh before retrying.',
          ),
        );
      return result;
    },
    onError: (_error, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['plugin-providers', variables.pluginName],
      });
      queryClient.invalidateQueries({ queryKey: ['plugins'] });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plugins'] });
    },
  });
}

/**
 * Withdraws permissions a plugin currently holds (station#3815).
 *
 * Enforcement reads the grants store on every check, so the list this
 * invalidates is not a convenience — a stale `plugins` query would keep
 * showing a permission the plugin no longer has, which is the one kind of
 * staleness a permission review must never have.
 */
export function useRevokePluginPermissionMutation(
  options?: MutationOptions<
    PluginPermissionRevocationResult,
    { name: string; permissions: string[] }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation<
    PluginPermissionRevocationResult,
    Error,
    { name: string; permissions: string[] }
  >({
    mutationFn: revokePluginPermissions,
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['plugins'] });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error, variables);
    },
  });
}

export interface PluginPermissionRevocationResult {
  granted: string[];
  reconciliation:
    | {
        status: 'completed';
        operationId?: string;
        generation?: number;
        effects: readonly string[];
      }
    | {
        status: 'winding-down' | 'superseded';
        operationId: string;
        generation: number;
      }
    | {
        status: 'incomplete';
        operationId?: string;
        generation?: number;
        failures: readonly string[];
      };
}

export async function revokePluginPermissions(input: {
  name: string;
  permissions: string[];
}): Promise<PluginPermissionRevocationResult> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/plugins/${encodeURIComponent(input.name)}/grant`,
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissions: input.permissions }),
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    granted?: string[];
    reconciliation?: PluginPermissionRevocationResult['reconciliation'];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, 'Could not remove the permission'));
  }
  return {
    granted: result.granted ?? [],
    reconciliation: result.reconciliation ?? {
      status: 'incomplete',
      failures: ['runtime-unavailable'],
    },
  };
}

export function usePluginSettingsMutation(
  options?: MutationOptions<
    { success: boolean },
    { name: string; settings: Record<string, unknown> }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation<
    { success: boolean },
    Error,
    { name: string; settings: Record<string, unknown> }
  >({
    retry: false,
    mutationFn: async ({ name, settings }) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugins/${encodeURIComponent(name)}/settings`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ settings }),
        },
      );
      const result = (await response.json()) as {
        success: boolean;
        error?: string;
      };
      if (!response.ok || !result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to save plugin settings'),
        );
      }
      return result;
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['plugin-settings', variables.name],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['plugin-settings', variables.name],
      });
      options?.onError?.(error, variables);
    },
  });
}

export function useReloadPluginsMutation(
  options?: MutationOptions<{ success: boolean; loaded?: number }, void>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => reloadPlugins(),
    onSuccess: (data) => {
      invalidatePluginQueries(queryClient);
      invalidatePluginGraphQueries(queryClient);
      options?.onSuccess?.(data, undefined);
    },
    onError: (error) => {
      options?.onError?.(error as Error, undefined);
    },
  });
}

export async function requestPluginRegistryInstallAction(
  id: string,
  action: 'install' | 'uninstall',
  options?: {
    /**
     * The operator's pre-install decision, taken from a preview of the
     * registry entry's resolved source (station#4288). Without it the server
     * refuses any registry plugin that contributes code (`entrypoint`,
     * `layout`, `workspacePanes`) — refusal, not a silent bundle-less
     * install, is the no-decision behavior.
     */
    consent?: PluginInstallConsent;
    /** Preview conflict components to skip, as `type:id` keys. */
    skip?: string[];
    /**
     * #6085: the engine connection each contributed Agent runs on, by slug
     * (`null`: Station's own engine). Send only when the host has
     * `pluginRegistryAgentEngines`
     * (`usePluginRegistryAgentEnginesCapability`).
     */
    agentEngines?: Record<string, string | null>;
  },
): Promise<PluginInstallResult> {
  const apiBase = await _getApiBase();
  const response =
    action === 'install'
      ? await authenticatedFetch(`${apiBase}/api/registry/plugins/install`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            ...(options?.consent ? { consent: options.consent } : {}),
            ...(options?.skip ? { skip: options.skip } : {}),
            ...(options?.agentEngines &&
            Object.keys(options.agentEngines).length > 0
              ? { agentEngines: options.agentEngines }
              : {}),
          }),
        })
      : await authenticatedFetch(
          `${apiBase}/api/registry/plugins/${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
          },
        );
  const result = await readJsonBody(response);
  // Install and uninstall both answer the designed saved `202`; a saved
  // uninstall finishes unloading on the next reconciliation.
  const accepted =
    readPluginLifecycleResponse(response.status, result).state !== 'refused';
  if (!accepted) {
    throw envelopeError(response, result, `${action} failed`);
  }
  return result as PluginInstallResult;
}

export function usePluginRegistryInstallMutation() {
  const queryClient = useQueryClient();
  return useMutation<
    PluginInstallResult,
    Error,
    {
      id: string;
      action: 'install' | 'uninstall';
      consent?: PluginInstallConsent;
      skip?: string[];
      /** #6085: see `requestPluginRegistryInstallAction`. */
      agentEngines?: Record<string, string | null>;
    }
  >({
    mutationFn: async ({ id, action, consent, skip, agentEngines }) =>
      requestPluginRegistryInstallAction(id, action, {
        consent,
        skip,
        agentEngines,
      }),
    // Settled, not succeeded: an install whose answer never came may have
    // landed, and the Library must read the installed list either way.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['registry', 'plugins'] });
      queryClient.invalidateQueries({
        queryKey: ['registry', 'plugins', 'installed'],
      });
      queryClient.invalidateQueries({ queryKey: ['registry-plugins'] });
      queryClient.invalidateQueries({ queryKey: ['plugins'] });
    },
  });
}

export function useAddLayoutFromPluginMutation(projectSlug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (plugin: string) =>
      addProjectLayoutFromPlugin(projectSlug, plugin),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['projects', projectSlug, 'layouts'],
      });
    },
  });
}

export function useAddProjectLayoutFromPluginMutation(
  options?: MutationOptions<any, { projectSlug: string; plugin: string }>,
) {
  const queryClient = useQueryClient();
  return useMutation<any, Error, { projectSlug: string; plugin: string }>({
    mutationFn: async ({ projectSlug, plugin }) =>
      addProjectLayoutFromPlugin(projectSlug, plugin),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({
        queryKey: ['projects', variables.projectSlug, 'layouts'],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error, variables);
    },
  });
}

/** A person confirms that no other Station is changing this plugin. */
export function useConfirmInterruptedPluginChangeMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, change }: { name: string; change: string }) =>
      confirmInterruptedPluginChange(await _getApiBase(), name, change),
    // A refusal can mean the row is out of date, so read it again either way.
    onSettled: () => invalidatePluginQueries(queryClient),
    retry: false,
  });
}

/** A person deletes the earlier files Station put aside for a plugin. */
export function useDeletePluginFilesPutAsideMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) =>
      deletePluginFilesPutAside(await _getApiBase(), name),
    onSettled: () => invalidatePluginQueries(queryClient),
    retry: false,
  });
}

export function usePluginRecoveryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      name,
      ...input
    }: PluginRecoveryInput & { name: string }) =>
      recoverPlugin(await _getApiBase(), name, input),
    // Pending activation is an accepted outcome too; refresh all derived views.
    onSuccess: () => {
      invalidatePluginQueries(queryClient);
      invalidatePluginGraphQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ['plugin-recovery-preview'] });
    },
    retry: false,
  });
}
