import type { ApiRequestScope } from '@kontourai/station-sdk';
import {
  type ToolLibraryClient,
  useAgentStewardshipSupport,
  useOwnToolAccess,
  useProjectAgentStewardship,
} from '@kontourai/station-sdk/tool-library';
import { useMemo } from 'react';

/**
 * One Project's Agent maintainers, read for the connection `scope` names.
 * `supported` is false when the Station is too old to keep maintainers. It is
 * undefined while asking, and stays undefined with `unread` when the Station
 * could not say: that is a failed read, not an old Station.
 */
export function useAgentStewardship(
  scope: ApiRequestScope,
  projectSlug: string,
) {
  const { apiBase, authorityKey } = scope;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the authority key identifies the scope; its object changes on every host render.
  const client = useMemo<ToolLibraryClient>(
    () => ({ apiBase, options: { requestScope: scope } }),
    [apiBase, authorityKey],
  );
  const support = useAgentStewardshipSupport(client);
  const supported = support.data;
  const query = useProjectAgentStewardship(
    client,
    projectSlug,
    supported === true,
  );
  const access = useOwnToolAccess(client, supported === true);
  const project = access.data?.projects.find((row) => row.slug === projectSlug);
  return {
    client,
    supported,
    unread: supported === undefined && support.isError,
    /** Still waiting for a first answer. */
    pending: supported ? query.isPending : support.isPending,
    query,
    /** Reads again from the first step that has no answer. */
    refresh: async () => {
      if (supported === undefined) await support.refetch();
      else if (supported) return query.refetch();
    },
    /** Who commands are made as. The Station refuses them if this changed. */
    identity:
      access.data && project
        ? { principalId: access.data.principalId, projectId: project.id }
        : undefined,
  };
}
