import type { LayoutMetadataReadView } from '@kontourai/station-contracts/layout';
import { useUpdateProjectMutation } from '@kontourai/station-sdk';
import {
  applyProjectLayout,
  getProject,
  listProjectLayouts,
} from '@kontourai/station-sdk/client';
import { useQueryClient } from '@tanstack/react-query';
import { type RefObject, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSettledWrite } from '../../hooks/useSettledWrite';
import { ADD_WORDS, writeWords } from '../SettledOutcome';
import { useWriteNotice } from '../writeNotice';
import type { AppViewOffer } from './app-view-model';

const SHOW_WORDS = writeWords('Shown', 'Showing', 'Show');

type ViewAction =
  | { kind: 'add'; id: string; app: string; found?: string }
  | { kind: 'show'; slug: string };

export function useAddAppView(
  projectSlug: string,
  /** Shared by the rows of one project; without it this write is alone. */
  shared?: RefObject<Promise<unknown>>,
) {
  const own = useRef<Promise<unknown>>(Promise.resolve());
  const turn = shared ?? own;
  const scope = useHostRequestAuthorityScope();
  const client = useQueryClient();
  const update = useUpdateProjectMutation();
  const [target, setTarget] = useState<ViewAction>();
  const write = useSettledWrite<ViewAction, string>({
    write: async (action) => {
      if (!scope?.isCurrent()) throw new Error('Station connection changed.');
      if (action.kind === 'add') {
        const view = await applyProjectLayout(
          scope.apiBase,
          projectSlug,
          action.id,
          { requestScope: scope },
        );
        return view.slug;
      }
      // It writes the whole list of hidden views, so two of them take turns.
      const showing = turn.current.then(async () => {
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
              project.views?.hidden?.filter((slug) => slug !== action.slug) ??
              [],
          },
        });
      });
      turn.current = showing.catch(() => {});
      await showing;
      return action.slug;
    },
    readBack: async (action) => {
      if (!scope?.isCurrent()) return 'unknown';
      if (action.kind === 'add') {
        const layouts: LayoutMetadataReadView[] = await listProjectLayouts(
          scope.apiBase,
          projectSlug,
          { requestScope: scope },
        );
        if (!Array.isArray(layouts)) return 'unknown';
        const view = layouts.find((row) => row.plugin === action.app);
        if (!view?.slug) return 'absent';
        action.found = view.slug;
        return 'applied';
      }
      const project = await getProject(scope.apiBase, projectSlug, {
        requestScope: scope,
      });
      return project.views?.hidden?.includes(action.slug)
        ? 'absent'
        : 'applied';
    },
    // Adding it again could recreate a view the person has since removed.
    isCurrent: scope?.isCurrent,
    what: ({ kind }) =>
      kind === 'add' ? 'The new project view' : 'The change to the hidden view',
    onSaved: (_, action) => {
      void client.invalidateQueries({
        queryKey:
          action.kind === 'add'
            ? ['projects', projectSlug, 'layouts']
            : ['projects', projectSlug],
      });
    },
  });
  const words = target?.kind === 'show' ? SHOW_WORDS : ADD_WORDS;
  const notice = useWriteNotice(write.state, words);
  async function run(action: ViewAction) {
    setTarget({ ...action });
    const result = await write.run(action);
    if (!result.ok || !scope?.isCurrent()) return;
    return (
      result.result ?? (action.kind === 'add' ? action.found : action.slug)
    );
  }
  return {
    pending: write.pending,
    notice:
      write.state.kind === 'saved'
        ? { tone: 'success' as const, text: words.done }
        : notice,
    add: (offer: AppViewOffer) =>
      offer.catalogItemId
        ? run({ kind: 'add', id: offer.catalogItemId, app: offer.appId })
        : undefined,
    show: (slug: string) => run({ kind: 'show', slug }),
  };
}
