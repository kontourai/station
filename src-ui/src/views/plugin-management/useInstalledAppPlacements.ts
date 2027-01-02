import { usePersonalLayoutsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import {
  useAppProjectLayouts,
  useAppProjects,
} from '../../components/app-views/useAppProjectLayouts';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import type { ReadyPlugin } from './types';

export function useInstalledAppPlacements(
  selectedReady: ReadyPlugin | undefined,
  hasPlugins: boolean,
) {
  const { setLayout } = useNavigation();
  const scope = useHostRequestAuthorityScope();
  const current = !!scope?.isCurrent();
  const personal = usePersonalLayoutsQuery({
    enabled: hasPlugins && current,
    refetchInterval: 0,
  });
  const personalApps = current && personal.isSuccess ? personal.data : [];
  const apps = personalApps.filter(
    (app) => app.plugin === selectedReady?.name && !!app.plugin,
  );

  const hasLayout = !!selectedReady?.layout;
  const { list, projects } = useAppProjects(hasLayout && current);
  const owner = JSON.stringify([
    scope?.apiBase,
    scope?.authorityKey,
    selectedReady?.name,
  ]);
  const [choice, setChoice] = useState<{ owner: string; id: string }>();
  const target =
    projects.length === 1
      ? projects[0]
      : projects.find(
          (project) => choice?.owner === owner && project.id === choice.id,
        );
  const layouts = useAppProjectLayouts(target);
  const projectViews =
    target && layouts.isSuccess
      ? layouts.data
          .filter((view) => view.plugin === selectedReady?.name)
          .map((view) => ({
            slug: view.slug,
            name: view.name,
            projectName: target.name,
            open: () => {
              if (scope?.isCurrent()) setLayout(target.slug, view.slug);
            },
          }))
      : [];
  return {
    apps,
    personalApps,
    projectViews,
    placement: {
      current,
      personal,
      list: hasLayout ? list : undefined,
      projects,
      target,
      choose: (id: string) => setChoice({ owner, id }),
      isCurrent: () => !!scope?.isCurrent(),
      layouts: target ? layouts : undefined,
    },
  };
}
