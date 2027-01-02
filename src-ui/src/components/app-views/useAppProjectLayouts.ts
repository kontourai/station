import type { LayoutMetadataReadView } from '@kontourai/station-contracts/layout';
import { listProjectLayouts } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useScopedProjectsQuery } from '../../contexts/ProjectsContext';

export function useAppProjects(enabled: boolean) {
  const list = useScopedProjectsQuery({ enabled });
  const projects =
    enabled && list.isSuccess && !list.isPlaceholderData
      ? (list.data ?? [])
      : [];
  return {
    list,
    projects: projects.filter(
      (project) => !('kind' in project && project.kind === 'member-project'),
    ),
  };
}

// A Project slug can be reused on another Station or by a replacement Project.
// Keep the layouts invalidation prefix, but never borrow either one's views.
export function useAppProjectLayouts(project?: { slug: string; id: string }) {
  const scope = useHostRequestAuthorityScope();
  return useQuery({
    queryKey: [
      'projects',
      project?.slug,
      'layouts',
      scope?.apiBase,
      scope?.authorityKey,
      project?.id,
    ],
    enabled: !!project && !!scope?.isCurrent(),
    refetchOnMount: 'always',
    queryFn: async (): Promise<LayoutMetadataReadView[]> => {
      if (!project || !scope?.isCurrent())
        throw new Error('Project unavailable');
      const layouts = await listProjectLayouts(scope.apiBase, project.slug, {
        requestScope: scope,
      });
      if (!Array.isArray(layouts)) throw new Error('Invalid Project views');
      return layouts;
    },
  });
}
