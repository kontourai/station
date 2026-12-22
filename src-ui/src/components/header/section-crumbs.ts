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
  /** A page under the item that has a name of its own ("Add engine"). */
  leaf?: string;
}

/** The root view a section crumb links "up" to (sub-views climb to their family). */
function sectionRootView(view: NavigationView): NavigationView {
  const t = view.type;
  if (t.startsWith('agent')) return { type: 'agents' };
  if (t === 'connections-computers') return view;
  if (t === 'station') return { type: 'station', section: 'overview' };
  if (t === 'automation') return { type: 'schedule' };
  if (t.startsWith('connections')) return { type: 'customize' };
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
): Pick<SectionCrumbs, 'item' | 'leaf'> {
  switch (view.type) {
    case 'connections-engines':
      return { item: { label: 'Engines' } };
    case 'connections-engine-edit':
      return view.id === 'new'
        ? {
            item: {
              label: 'Engines',
              view: { type: 'connections-engines' },
            },
            leaf: 'Add an engine',
          }
        : {
            item: {
              label: 'Engines',
              view: { type: 'connections-engines' },
            },
          };
    case 'connections-engine-new':
      return {
        item: { label: 'Engines', view: { type: 'connections-engines' } },
        leaf: 'Add an engine',
      };
    case 'connections-models':
      return { item: { label: 'Providers' } };
    case 'connections-model-edit':
    case 'connections-subscription':
      return {
        item: { label: 'Providers', view: { type: 'connections-models' } },
      };
    case 'connections-tools':
      return { item: { label: 'Tools' } };
    case 'connections-tool-edit':
      return {
        item: { label: 'Tools', view: { type: 'connections-tools' } },
      };
    case 'connections-knowledge':
      return { item: { label: 'Knowledge' } };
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
