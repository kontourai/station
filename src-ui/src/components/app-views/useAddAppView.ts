import { useUpdateProjectMutation } from '@kontourai/station-sdk';
import { applyProjectLayout, getProject } from '@kontourai/station-sdk/client';
import { useQueryClient } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import type { AppViewOffer } from './app-view-model';

type ViewAction = { kind: 'add'; id: string } | { kind: 'show'; slug: string };

export function useAddAppView(projectSlug: string) {
  const scope = useHostRequestAuthorityScope();
  const client = useQueryClient();
  const update = useUpdateProjectMutation();
  const write = useConfirmedWrite<ViewAction, string>({
    write: async (action) => {
      if (!scope?.isCurrent()) throw new Error('Station connection changed.');
      if (action.kind === 'add') {
        const view = await applyProjectLayout(
          scope.apiBase,
          projectSlug,
          action.id,
          { requestScope: scope },
        );
        await client.invalidateQueries({
          queryKey: ['projects', projectSlug, 'layouts'],
        });
        return view.slug;
      }
      const project = await getProject(scope.apiBase, projectSlug, {
        requestScope: scope,
      });
      if (!scope.isCurrent()) throw new Error('Station connection changed.');
      await update.mutateAsync({
        slug: projectSlug,
        requestScope: scope,
        views: {
          ...project.views,
          hidden:
            project.views?.hidden?.filter((slug) => slug !== action.slug) ?? [],
        },
      });
      return action.slug;
    },
    readBack: async (action) => {
      if (!scope?.isCurrent() || action.kind !== 'show') return 'unknown';
      const project = await getProject(scope.apiBase, projectSlug, {
        requestScope: scope,
      });
      return project.views?.hidden?.includes(action.slug)
        ? 'absent'
        : 'applied';
    },
    replayable: (action) => action.kind === 'add',
  });
  return {
    ...write,
    add: (offer: AppViewOffer) =>
      offer.catalogItemId
        ? write.run({ kind: 'add', id: offer.catalogItemId })
        : undefined,
    show: (slug: string) => write.run({ kind: 'show', slug }),
  };
}
