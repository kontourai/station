import type { NavigationView } from '../../types';

export const ACCOUNT_TITLE = 'My account';

interface HeaderBreadcrumb {
  /** Set for project/layout views — the project the user is inside. */
  projectSlug?: string;
  layoutSlug?: string;
  /** Set for a direct pane route — the descriptor whose name follows the project. */
  paneDescriptorId?: string;
  /** Set for standalone section views (Agents, Settings, …) — the section name. */
  section?: string;
  /**
   * The section's own view. The lazy `HeaderBreadcrumb` derives the links and
   * the item after the section from it (`sectionCrumbs`).
   */
  view?: NavigationView;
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
      return accountPreview ? ACCOUNT_TITLE : 'Profile';
    case 'notifications':
      return 'Inbox';
    default:
      return null;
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
      return section ? { section, view } : null;
    }
  }
}
