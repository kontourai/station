import type { ProjectPullRequestFeedbackDefaults } from '@kontourai/station-contracts/pull-request-feedback';
import { usePullRequestContextQuery } from '@kontourai/station-sdk';
import { getProjectPullRequestFeedbackDefaults } from '@kontourai/station-sdk/pull-request-feedback';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export type AgentFeedbackSwitches = Pick<
  ProjectPullRequestFeedbackDefaults['settings'],
  'fixFailingChecks' | 'addressReviewComments'
> &
  Partial<
    Pick<ProjectPullRequestFeedbackDefaults['settings'], 'reviewEachHead'>
  >;

export function useAgentFeedbackDefaults(slug: string, enabled: boolean) {
  const scope = useHostRequestAuthorityScope();
  return useQuery({
    queryKey: [
      'pull-request-feedback-defaults',
      scope?.apiBase,
      scope?.authorityKey,
      slug,
    ],
    queryFn: ({ signal }) =>
      getProjectPullRequestFeedbackDefaults(scope!.apiBase, slug, {
        signal,
        requestScope: scope!,
      }),
    enabled: enabled && !!scope?.isCurrent() && !!slug,
    retry: false,
  });
}

export function useProjectPullRequestContext(
  slug: string,
  folder?: string,
  enabled = true,
) {
  return usePullRequestContextQuery(
    { project: slug, workingDirectory: folder },
    {
      enabled,
      retry: false,
      keepPreviousData: false,
      staleTime: 0,
      refetchOnMount: 'always',
    },
  );
}
