import {
  BUILTIN_TASKS_LAYOUT,
  type LayoutMetadataReadView,
} from '@kontourai/station-contracts/layout';
import type { ProjectConfig } from '@kontourai/station-contracts/project';

export function projectViewPreferences(project: Pick<ProjectConfig, 'views'>) {
  return project.views;
}

export function sessionBoardPosition(firstView: string | undefined) {
  return firstView === BUILTIN_TASKS_LAYOUT.slug ? 2 : 1;
}

export function visibleProjectViews(
  layouts: readonly LayoutMetadataReadView[],
  preferences?: ProjectConfig['views'],
): LayoutMetadataReadView[] {
  const visible = layouts.filter(
    (layout) =>
      (layout.plugin ||
        !['coding', 'review', 'session-board'].includes(layout.type)) &&
      !preferences?.hidden?.includes(layout.slug),
  );
  const bySlug = new Map(visible.map((view) => [view.slug, view]));
  const order = preferences?.order ?? [BUILTIN_TASKS_LAYOUT.slug];
  const ordered = order.flatMap((slug) => {
    const view = bySlug.get(slug);
    bySlug.delete(slug);
    return view ? [view] : [];
  });
  return [...ordered, ...bySlug.values()];
}
