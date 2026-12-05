import type { NavigationView } from '../../types';

export interface HeaderHelpPrompt {
  label: string;
  prompt: string;
}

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

export function getHelpPrompts(view?: NavigationView): HeaderHelpPrompt[] {
  const common = [
    {
      label: 'What needs my attention?',
      prompt:
        'Use list_active_work to summarize work visible to this conversation, what is waiting on me, and recorded blockers. State the scope and any gaps.',
    },
    {
      label: 'Check my Station',
      prompt:
        'Use system_status to check my Station and explain reported problems. Identify unavailable checks.',
    },
  ];
  const projectSlug = getHeaderBreadcrumb(
    view ?? { type: 'home' },
  )?.projectSlug;
  if (projectSlug)
    return [
      {
        label: 'What is happening in this project?',
        prompt: `Use list_active_work and read_conversation to summarize work visible to this conversation. Report whether its scope includes project ${JSON.stringify(projectSlug)}; do not imply a Station-wide inventory.`,
      },
      ...common,
    ];
  switch (view?.type) {
    case 'agents':
      return [
        {
          label: 'Which agents have I configured?',
          prompt:
            'Use list_agents and get_agent to summarize my configured agents, their engines and instructions.',
        },
        ...common,
      ];
    case 'connections-tools':
      return [
        {
          label: 'Which tool connections are configured?',
          prompt:
            'Use list_integrations and get_integration to summarize my tool connections and any reported setup problems.',
        },
        ...common,
      ];
    case 'customize':
    case 'connections-models':
    case 'connections-subscription':
      return [
        {
          label: 'Check my providers',
          prompt:
            'Use list_providers and system_status to check my providers. Which need attention, and why?',
        },
        ...common,
      ];
    case 'guidance':
      return [
        {
          label: 'Which skills are installed?',
          prompt:
            'Use list_skills to summarize my installed skills and what each helps me do.',
        },
        ...common,
      ];
    case 'schedule':
      return [
        {
          label: 'What happened to my automations?',
          prompt:
            'Use list_jobs and get_job_logs to summarize my automations and their latest outcomes, failures and missing receipts.',
        },
        ...common,
      ];
    default:
      return common;
  }
}

/** Display label for a standalone section view, or null if it has none. */
function sectionLabel(view: NavigationView): string | null {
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
      return 'Profile';
    case 'notifications':
      return 'Notifications';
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
    case 'project-session-board':
    case 'project-flow-console':
      return { projectSlug: view.slug };
    default: {
      const section = sectionLabel(view);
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
