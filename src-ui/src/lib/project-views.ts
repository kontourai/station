import type { LayoutMetadataReadView } from '@kontourai/station-contracts/layout';

type ProjectViewPreferences = {
  order?: readonly string[];
  hidden?: readonly string[];
};

export function visibleProjectViews(
  layouts: readonly LayoutMetadataReadView[],
  preferences?: ProjectViewPreferences,
): LayoutMetadataReadView[] {
  const visible = layouts.filter(
    (layout) =>
      (layout.plugin ||
        !['coding', 'stack', 'review', 'session-board'].includes(
          layout.type,
        )) &&
      !preferences?.hidden?.includes(layout.slug),
  );
  const bySlug = new Map(visible.map((view) => [view.slug, view]));
  const tasks = bySlug.get('tasks');
  const ordered = [...new Set(preferences?.order)].flatMap((slug) => {
    const view = bySlug.get(slug);
    bySlug.delete(slug);
    return view && slug !== 'tasks' ? [view] : [];
  });
  bySlug.delete('tasks');
  return [...(tasks ? [tasks] : []), ...ordered, ...bySlug.values()];
}
