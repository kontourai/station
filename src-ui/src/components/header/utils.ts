import type { NavigationView } from '../../types';

export const ACCOUNT_TITLES = {
  account: 'My account',
  usage: 'Usage & insights',
  access: 'Access & permissions',
};

interface HeaderBreadcrumb {
  /** Set for project/layout views — the project the user is inside. */
  projectSlug?: string;
  layoutSlug?: string;
  /** Set for a direct pane route — the descriptor whose name follows the project. */
  paneDescriptorId?: string;
  /** Set for standalone section views (Agents, Settings, …) — the section name. */
  section?: string;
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

/** Display label for a standalone section view, or null if it has none. */
function sectionLabel(
  view: NavigationView,
  accountPreview: boolean,
): string | null {
  const t = view.type;
  if (t.startsWith('agent')) return 'Agents';
  if (t === 'connections-computers') return 'Computers';
  if (t === 'station') return 'This Station';
  if (t === 'customize' || t.startsWith('connections')) return 'Customize';
  switch (t) {
    case 'apps':
      return 'Apps';
    // A catalogue page's section is the place it is entered from.
    case 'registry':
      return view.tab === 'skills' || view.tab === 'integrations'
        ? 'Customize'
        : 'Apps';
    case 'developer':
      return 'Developer';
    case 'schedule':
    case 'automation':
      return 'Automations';
    case 'settings':
      return 'Settings';
    case 'appearance':
      return 'Appearance';
    case 'profile':
      return accountPreview ? ACCOUNT_TITLES.account : 'Profile';
    case 'notifications':
      return 'Inbox';
    default:
      return null;
  }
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
): Pick<HeaderBreadcrumb, 'item' | 'leaf'> {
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

export function getHeaderBreadcrumb(
  view?: NavigationView,
  accountPreview = false,
): HeaderBreadcrumb | null {
  if (!view) return null;

  switch (view.type) {
    case 'layout':
      return {
        projectSlug: view.projectSlug,
        layoutSlug: view.layoutSlug,
      };
    case 'workspace-pane':
      return {
        projectSlug: view.projectSlug,
        paneDescriptorId: view.descriptorId,
      };
    case 'project':
    case 'project-files':
    case 'project-edit':
    case 'project-session-board':
    case 'project-flow-console':
      return { projectSlug: view.slug };
    default: {
      const section = sectionLabel(view, accountPreview);
      return section
        ? {
            section,
            sectionRoot: sectionRootView(view),
            ...customizeItem(view),
          }
        : null;
    }
  }
}
