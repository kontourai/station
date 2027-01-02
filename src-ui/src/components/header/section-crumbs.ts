import type { NavigationView } from '../../types';

interface SectionCrumbs {
  /** The view a section crumb navigates "up" to when clicked. */
  sectionRoot?: NavigationView;
  /**
   * The Customize item the page belongs to ("Engines"), after the section. It
   * links to the item's list from a page under it, and is plain text on the
   * list itself.
   */
  item?: { label: string; view?: NavigationView };
  /**
   * The page stands under the last crumb and has a name of its own ("Add an
   * engine", an agent's name): the bar ends with what its heading says.
   */
  under?: boolean;
  /**
   * What the heading says while the page loads, or behind a dialog, where
   * that is not the last crumb's own label.
   */
  heading?: string;
}

/** The root view a section crumb links "up" to (sub-views climb to their family). */
function sectionRootView(view: NavigationView): NavigationView {
  const t = view.type;
  if (t === 'connections-computers') return view;
  if (t === 'station') return { type: 'station', section: 'overview' };
  if (t === 'automation') return { type: 'schedule' };
  if (t === 'guidance' || t.startsWith('agent') || t.startsWith('connections'))
    return { type: 'customize' };
  if (t === 'registry')
    return view.tab === 'skills' || view.tab === 'integrations'
      ? { type: 'customize' }
      : { type: 'apps', tab: 'discover' };
  return view;
}

/**
 * The Customize item a view belongs to, and the view of its list when the page
 * is under it. The list itself has no view: it is where the person is.
 */
function customizeItem(
  view: NavigationView,
): Omit<SectionCrumbs, 'sectionRoot'> {
  switch (view.type) {
    case 'agents':
      return { item: { label: 'Agents' } };
    case 'agent-new':
    case 'agent-edit':
      return {
        item: { label: 'Agents', view: { type: 'agents' } },
        under: true,
      };
    case 'guidance':
      return view.selectedId
        ? { item: { label: 'Skills', view: { type: 'guidance' } }, under: true }
        : { item: { label: 'Skills' } };
    case 'registry':
      return view.tab === 'skills'
        ? { item: { label: 'Skills', view: { type: 'guidance' } }, under: true }
        : view.tab === 'integrations'
          ? {
              item: { label: 'Tools', view: { type: 'connections-tools' } },
              under: true,
            }
          : {};
    case 'connections-engines':
      return { item: { label: 'Engines' } };
    case 'connections-engine-edit':
    case 'connections-engine-new':
      return {
        item: { label: 'Engines', view: { type: 'connections-engines' } },
        under: true,
      };
    case 'connections-models':
      return { item: { label: 'Providers' } };
    case 'connections-model-edit':
    case 'connections-subscription':
      return {
        item: { label: 'Providers', view: { type: 'connections-models' } },
        under: true,
      };
    case 'connections-tools':
      return { item: { label: 'Tools' } };
    case 'connections-tool-edit':
      return {
        item: { label: 'Tools', view: { type: 'connections-tools' } },
        under: true,
        heading: 'Tool servers',
      };
    case 'connections-knowledge':
      return { item: { label: 'Knowledge' } };
    case 'station':
      return view.section === 'overview'
        ? {}
        : { under: true, heading: 'Station' };
    case 'automation':
    case 'developer':
      return { under: true };
    default:
      return {};
  }
}

/**
 * Where a section's crumbs lead. Only the lazy `HeaderBreadcrumb` needs this;
 * the header paints the section name before it loads.
 */
export function sectionCrumbs(view?: NavigationView): SectionCrumbs {
  return view
    ? { sectionRoot: sectionRootView(view), ...customizeItem(view) }
    : {};
}
