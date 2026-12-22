import type { LayoutCatalogItem } from '@kontourai/station-contracts/distribution';
import {
  type LayoutMetadataReadView,
  projectViewLabel,
} from '@kontourai/station-contracts/layout';
import type { ProjectViewPreferences } from '@kontourai/station-contracts/project';
import { visibleProjectViews } from '../../lib/project-views';

export interface InstalledApp {
  name: string;
  displayName?: string;
  icon?: string;
}

export interface AppViewOffer {
  appId: string;
  name: string;
  icon?: string;
  state: 'add' | 'added' | 'not-for-projects';
  catalogItemId?: string;
}

export function projectViewRows(
  layouts: readonly LayoutMetadataReadView[],
  prefs?: ProjectViewPreferences,
) {
  return visibleProjectViews(layouts, { order: prefs?.order }).map(
    (layout) => ({
      slug: layout.slug,
      label: projectViewLabel(layout),
      appId: layout.plugin,
      hidden: prefs?.hidden?.includes(layout.slug) ?? false,
    }),
  );
}

export function appViewOffers(
  apps: readonly InstalledApp[],
  catalog: readonly LayoutCatalogItem[],
  layouts: readonly LayoutMetadataReadView[],
): AppViewOffer[] {
  return apps.map((app) => {
    const item = catalog.find(
      (entry) => entry.plugin === app.name && entry.enabled,
    );
    return {
      appId: app.name,
      name: app.displayName ?? item?.name ?? app.name,
      icon: app.icon ?? item?.icon,
      catalogItemId: item?.id,
      state: layouts.some((layout) => layout.plugin === app.name)
        ? 'added'
        : item
          ? 'add'
          : 'not-for-projects',
    };
  });
}
