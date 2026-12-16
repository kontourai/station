import type { NavigationView } from '../../types';
import { getHeaderBreadcrumb } from './utils';

export interface HeaderHelpPrompt {
  label: string;
  prompt: string;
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
