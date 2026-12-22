import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  useFeaturePreviewsQuery,
  useIntegrationsQuery,
} from '@kontourai/station-sdk';
import type { AgentData } from '../../contexts/AgentsContext';
import {
  useProjects,
  useScopedProjectQuery,
} from '../../contexts/ProjectsContext';
import { automationAgentSlug } from './automationRow';
import {
  type AutomationWarning,
  CHECK_SCRIPTS_PREVIEW_ID,
  checkScriptWarnings,
  toolServerWarnings,
} from './automationWarnings';

type ProjectServers = Parameters<typeof toolServerWarnings>[2];

/**
 * What would stop each automation's next run, from Station's own lists. A
 * read that is loading or failed says nothing, whatever it held before.
 */
export function useAutomationWarnings() {
  const integrations = useIntegrationsQuery();
  const previews = useFeaturePreviewsQuery();
  const servers = integrations.isError ? undefined : integrations.data;
  const checkScripts = previews.isError
    ? undefined
    : previews.data?.find(({ id }) => id === CHECK_SCRIPTS_PREVIEW_ID)?.enabled;
  return (
    job: SchedulerJob,
    agents: readonly AgentData[],
    project?: ProjectServers,
  ): AutomationWarning[] => {
    const slug = automationAgentSlug(job);
    return [
      ...checkScriptWarnings(job, checkScripts),
      // A monitor's Task runs its own agent, which this does not read.
      ...(job.monitor
        ? []
        : toolServerWarnings(
            agents.find((agent) => agent.slug === slug),
            servers,
            project,
          )),
    ];
  };
}

/** The tool servers the automation's Project adds to its agent's own. */
export function useAutomationProjectServers(job: SchedulerJob): ProjectServers {
  const { projects } = useProjects();
  const slug = job.projectId
    ? projects.find(({ id }) => id === job.projectId)?.slug
    : job.target?.kind === 'dedicated'
      ? job.target.workspace?.projectSlug
      : undefined;
  const project = useScopedProjectQuery(slug ?? '', { enabled: Boolean(slug) });
  const serverIds = project.isError
    ? undefined
    : project.data?.toolDefaults?.mcpServers;
  return slug && serverIds ? { slug, serverIds } : undefined;
}
