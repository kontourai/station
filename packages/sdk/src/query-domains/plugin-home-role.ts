import {
  parseWorkspaceHomeRoleStatus,
  type WorkspaceHomeRoleStatus,
} from '@kontourai/station-contracts/workspace-home-role';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { apiErrorMessage } from '../api-core';
import { authenticatedFetch } from '../client/http';
import { unlessDeadline } from '../client/request-deadline';
import { type QueryConfig, useApiQuery } from '../query-core';

// Home needs status and revocation on first paint. Keep grant requests and
// plugin management in the views that open them.
export const WORKSPACE_HOME_ROLE_QUERY_KEY = ['workspace-home-role'] as const;

/** Malformed grant data must leave the built-in Home in place. */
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

/**
 * Switch to the built-in Home immediately so a slow revoke cannot keep a
 * plugin mounted. Refetch on either outcome to restore the server's decision.
 */
export function useRevokeWorkspaceHomeRoleMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: revokeWorkspaceHomeRoleGrant,
    onMutate: async () => {
      await queryClient.cancelQueries({
        queryKey: [...WORKSPACE_HOME_ROLE_QUERY_KEY],
      });
      queryClient.setQueryData([...WORKSPACE_HOME_ROLE_QUERY_KEY], {
        state: 'none',
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: [...WORKSPACE_HOME_ROLE_QUERY_KEY],
      });
    },
  });
}
