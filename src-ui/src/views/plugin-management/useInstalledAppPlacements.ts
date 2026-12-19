import type { LayoutMetadata } from '@kontourai/station-contracts/layout';
import {
  usePersonalLayoutsQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { useNavigation } from '../../contexts/NavigationContext';
import type { ReadyPlugin } from './types';

export function useInstalledAppPlacements(
  selectedReady: ReadyPlugin | undefined,
  soleProject: { slug: string } | null,
  hasPlugins: boolean,
) {
  const { setLayout } = useNavigation();
  const target = selectedReady?.layout ? soleProject : null;
  const layouts = useProjectLayoutsQuery(target?.slug ?? '', {
    refetchOnMount: 'always',
  });
  const projectViews =
    target && !layouts.isError && Array.isArray(layouts.data)
      ? (layouts.data as LayoutMetadata[])
          .filter((view) => view.plugin === selectedReady?.name)
          .map((view) => ({
            slug: view.slug,
            name: view.name,
            open: () => setLayout(target.slug, view.slug),
          }))
      : [];
  const personal = usePersonalLayoutsQuery({
    enabled: hasPlugins,
    refetchInterval: 0,
  });
  const personalApps = personal.isError ? [] : (personal.data ?? []);
  const apps = personalApps.filter(
    (app) => app.plugin === selectedReady?.name && !!app.plugin,
  );
  return { apps, projectViews, personalApps };
}
