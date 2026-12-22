import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { RESERVED_BUILTIN_SERVER_IDS } from '@kontourai/station-contracts/tool-rule-support';
import type { IntegrationInventory } from '@kontourai/station-sdk';
import type { AgentData } from '../../contexts/AgentsContext';
import { toolProblem } from '../connections-hub/connection-section-signals';

/** Something that would stop an automation's next run working, and its fix. */
export interface AutomationWarning {
  key: string;
  /** One clause, no full stop: "GitHub is turned off". */
  words: string;
  /** A page that fixes it, or the automation's own editor. */
  step: { label: string; path: string } | { label: string; edit: true };
}

export const CHECK_SCRIPTS_PREVIEW_ID = 'scheduled-check-scripts';

/** Station supplies these itself, so one missing from the list was not removed. */
const STATION_SERVERS = new Set([
  ...RESERVED_BUILTIN_SERVER_IDS,
  'station-docs',
]);

/**
 * The tool servers an automation uses that its next run could not reach, from
 * what Station knows: one it does not have, cannot read, or was turned off;
 * one that failed Station's last check; and one replaced since the agent's
 * use of it was reviewed, which a run refuses. Nothing is said of a server
 * never checked, and `connected` only says whether a session holds it open
 * now. A server missing from a list that has gaps, or that does not report
 * its gaps, is not known to be gone.
 */
export function toolServerWarnings(
  agent: Pick<AgentData, 'slug' | 'toolsConfig'> | undefined,
  inventory: IntegrationInventory | undefined,
  /** Servers its Project adds, each fixed in that Project's settings. */
  project?: { slug: string; serverIds: readonly string[] },
): AutomationWarning[] {
  if (!inventory) return [];
  const { servers, gaps } = inventory;
  const own = agent?.toolsConfig?.mcpServers ?? [];
  const reviewed = agent?.toolsConfig?.mcpServerInstances;
  const ids = new Set([...own, ...(project?.serverIds ?? [])]);
  return [...ids].flatMap((id): AutomationWarning[] => {
    const warn = (words: string, step: AutomationWarning['step']) => [
      { key: `tool:${id}`, words, step },
    ];
    const agentPath = agent && `/agents/${encodeURIComponent(agent.slug)}`;
    const server = servers.find((candidate) => candidate.id === id);
    if (!server) {
      if (gaps?.unreadable.includes(id))
        return warn(`Station can't read the settings of ${id}`, {
          label: 'Open tools',
          path: '/customize/tools',
        });
      if (STATION_SERVERS.has(id) || !gaps?.complete) return [];
      return warn(
        `Tool server ${id} isn't on this Station`,
        agentPath && own.includes(id)
          ? { label: 'Edit agent', path: agentPath }
          : {
              label: 'Project settings',
              path: `/projects/${encodeURIComponent(project!.slug)}/settings`,
            },
      );
    }
    const name = server.displayName ?? id;
    const path = `/customize/tools/${encodeURIComponent(id)}`;
    if (server.trustReview)
      return warn(`${name} is waiting for your review`, {
        label: 'Review',
        path,
      });
    if (server.enabled === false)
      return warn(`${name} is turned off`, { label: 'Turn on', path });
    if (
      agentPath &&
      reviewed?.[id] &&
      server.instanceId &&
      reviewed[id] !== server.instanceId
    )
      return warn(`${name} was replaced since this agent was given it`, {
        label: 'Review agent',
        path: agentPath,
      });
    const problem = toolProblem(server);
    return problem
      ? warn(problem.words, {
          label: problem.fix.label,
          path: problem.fix.route,
        })
      : [];
  });
}

/**
 * Why a job with a check script is held. `previewEnabled` and `supported` are
 * undefined until Station has answered, and then nothing is said.
 */
export function checkScriptWarnings(
  job: Pick<SchedulerJob, 'check' | 'checkNeedsReview'>,
  previewEnabled: boolean | undefined,
  supported: boolean | undefined,
): AutomationWarning[] {
  if (!job.check) return [];
  if (supported === false)
    return [
      {
        key: 'check-scripts-unsupported',
        words: "This Station can't run check scripts, so it won't run",
        step: { label: 'Edit', edit: true },
      },
    ];
  if (previewEnabled === false)
    return [
      {
        key: 'check-scripts-off',
        words: "Check scripts are turned off, so it won't run",
        step: {
          label: 'Turn on',
          path: '/settings?view=feature-previews&highlight=feature-previews',
        },
      },
    ];
  return job.checkNeedsReview
    ? [
        {
          key: 'check-script-review',
          words:
            "Its check script was imported and needs review, so it won't run",
          step: { label: 'Review', edit: true },
        },
      ]
    : [];
}
