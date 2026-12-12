import {
  declaredContributionIds,
  isContributionConfig,
  isContributionEnabled,
  type ProjectExecutionOfferMutation,
  type ProjectOfferKey,
} from '@kontourai/station-contracts/contribution';
import type { ProjectAttachRequest } from '@kontourai/station-contracts/project-identity';
import { type ApiRequestScope, getJson, mutateJson } from '../client/http';
import {
  attachProject,
  prepareProjectIdentity,
} from '../client/project-identity';
import { unwrapProjectResponse } from '../client/project-response';
import { useApiMutation, useApiQuery } from '../query-core';

const path = '/api/project-contributions/offer';
const keys = (scope: ApiRequestScope) => [
  'project-task-connections',
  scope.apiBase,
  scope.authorityKey,
];
const fresh = {
  gcTime: 0,
  staleTime: 0,
  refetchOnMount: 'always',
  retry: false,
  cancelWhenInactive: true,
} as const;

async function requireOwner(scope: ApiRequestScope, signal?: AbortSignal) {
  const response = await getJson(scope.apiBase + path, {
    requestScope: scope,
    signal,
  });
  const data = await unwrapProjectResponse<{ canManage?: unknown }>(response);
  if (data?.canManage !== true)
    throw new Error('Could not verify the Station owner.');
  return true;
}

export function useTaskConnectionOwner(scope: ApiRequestScope) {
  return useApiQuery(
    [...keys(scope), 'owner'],
    (signal) => requireOwner(scope, signal),
    fresh,
  );
}

export function usePrepareTaskProject(
  scope: ApiRequestScope,
  slug: string,
  localProjectId: string,
) {
  return useApiMutation(
    async () => {
      await requireOwner(scope);
      const result = await prepareProjectIdentity(scope.apiBase, slug, {
        requestScope: scope,
      });
      if (result.association.localProjectId !== localProjectId)
        throw new Error('The Project changed.');
      return result;
    },
    {
      invalidateKeys: [
        ['projects', slug, 'identity'],
        ['projects', slug, 'resolution'],
      ],
    },
  );
}

export function useAttachTaskProject(scope: ApiRequestScope) {
  return useApiMutation(
    async (request: ProjectAttachRequest) => {
      const copy = structuredClone(request);
      await requireOwner(scope);
      return attachProject(scope.apiBase, copy, { requestScope: scope });
    },
    { invalidateKeys: [['projects']], evictSettledVariables: true },
  );
}

export function useTaskProjectOffers(
  scope: ApiRequestScope,
  key: ProjectOfferKey,
) {
  const queryKey = [...keys(scope), key.portableProjectId, key.localProjectId];
  const review = useApiQuery(
    queryKey,
    async (signal) => {
      const params = new URLSearchParams({
        portableProjectId: key.portableProjectId,
        localProjectId: key.localProjectId,
      });
      const response = await getJson(`${scope.apiBase}${path}?${params}`, {
        requestScope: scope,
        signal,
      });
      const data = await unwrapProjectResponse<
        ProjectOfferKey & { expected: unknown }
      >(response);
      if (
        data?.portableProjectId !== key.portableProjectId ||
        data?.localProjectId !== key.localProjectId ||
        (data.expected !== null && !isContributionConfig(data.expected))
      )
        throw new Error('Invalid Project offer.');
      return {
        portableProjectId: key.portableProjectId,
        localProjectId: key.localProjectId,
        expected: data.expected,
      };
    },
    fresh,
  );
  const change = useApiMutation(
    async (input: ProjectExecutionOfferMutation) => {
      if (
        input.portableProjectId !== key.portableProjectId ||
        input.localProjectId !== key.localProjectId
      )
        throw new Error('The Project changed.');
      const response = await mutateJson(
        `${scope.apiBase}${path}?reviewed=1`,
        'PUT',
        { requestScope: scope },
        input,
      );
      const config = await unwrapProjectResponse<unknown>(response);
      if (
        !isContributionConfig(config) ||
        declaredContributionIds(config, 'execution').includes(
          input.resourceId,
        ) !== input.enabled ||
        (input.enabled && !isContributionEnabled(config))
      )
        throw new Error('Could not verify the folder offer.');
      return config;
    },
    { invalidateKeys: [queryKey], evictSettledVariables: true },
  );
  return { review, change };
}
