import type { NavigationView } from '../../types';

export const ACCOUNT_TITLE = 'My account';

interface HeaderBreadcrumb {
  /** Set for project/layout views — the project the user is inside. */
  projectSlug?: string;
  /** Set for a direct pane route — the descriptor whose name follows the project. */
  paneDescriptorId?: string;
  /** Set for a Project's own pages: what the Project's tabs call this one. */
  projectPage?: string;
  /** Set for standalone section views (Agents, Settings, …) — the section name. */
  section?: string;
  /**
   * The section's own view. The lazy `HeaderBreadcrumb` derives the links and
   * the item after the section from it (`sectionCrumbs`).
   */
  view?: NavigationView;
  /**
   * The page has no heading of its own (`PageFrameSpec.titleInBar`), so a
   * phone's bar names it where the product name stands otherwise.
   */
  namesPage?: boolean;
}

const SECTION_LABELS: Partial<Record<NavigationView['type'], string>> = {
  apps: 'Apps',
  registry: 'Apps',
  developer: 'Developer',
  schedule: 'Automations',
  automation: 'Automations',
  settings: 'Settings',
  appearance: 'Appearance',
  profile: 'Profile',
  notifications: 'Inbox',
  'all-work': 'All Tasks',
};

/** Display label for a standalone section view, or null if it has none. */
function sectionLabel(
  view: NavigationView,
  accountPreview: boolean,
): string | null {
  const t = view.type;
  if (t === 'connections-computers') return 'Computers';
  if (t === 'station') return 'This Station';
  if (
    t === 'customize' ||
    t === 'guidance' ||
    t.startsWith('agent') ||
    t.startsWith('connections')
  )
    return 'Customize';
  // A catalogue page's section is the place it is entered from.
  if (
    view.type === 'registry' &&
    (view.tab === 'skills' || view.tab === 'integrations')
  )
    return 'Customize';
  if (t === 'profile' && accountPreview) return ACCOUNT_TITLE;
  return SECTION_LABELS[t] ?? null;
}

export function getHeaderBreadcrumb(
  view?: NavigationView,
  accountPreview = false,
): HeaderBreadcrumb | null {
  if (!view) return null;

  switch (view.type) {
    case 'layout':
      return { projectSlug: view.projectSlug };
    case 'workspace-pane':
      return {
        projectSlug: view.projectSlug,
        paneDescriptorId: view.descriptorId,
      };
    case 'project':
    case 'project-flow-console':
      return { projectSlug: view.slug };
    case 'project-files':
      return { projectSlug: view.slug, projectPage: 'Files' };
    case 'project-edit':
      return { projectSlug: view.slug, projectPage: 'Settings' };
    case 'project-session-board':
      return { projectSlug: view.slug, projectPage: 'Session board' };
    default: {
      const section = sectionLabel(view, accountPreview);
      if (!section) return null;
      return view.type === 'notifications'
        ? { section, view, namesPage: true }
        : { section, view };
    }
  }
}
