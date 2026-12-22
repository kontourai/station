import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { RESERVED_BUILTIN_SERVER_IDS } from '@kontourai/station-contracts/tool-rule-support';
import type { IntegrationViewModel } from '@kontourai/station-sdk';
import type { AgentData } from '../../contexts/AgentsContext';
import { toolProblem } from '../connections-hub/connection-section-signals';

/** Something that would stop an automation's next run working, and its fix. */
export interface AutomationWarning {
  key: string;
  /** One clause, no full stop: "GitHub is turned off". */
  words: string;
  step: { label: string; path: string };
}

export const CHECK_SCRIPTS_PREVIEW_ID = 'scheduled-check-scripts';

/** Station registers these itself; no one can remove or repair them. */
const STATION_SERVERS = new Set([
  ...RESERVED_BUILTIN_SERVER_IDS,
  'station-docs',
]);

/**
 * The tool servers an automation uses that its next run could not reach: one
 * that was removed, was turned off, or failed Station's last check of it.
 * `servers` is the list Station answered; without one nothing is known and
 * nothing is said. A server never checked is not known to be unreachable, and
 * `connected` only says whether a session holds it open now, so neither is a
 * warning.
 */
export function toolServerWarnings(
  agent: Pick<AgentData, 'slug' | 'toolsConfig'> | undefined,
  servers: readonly IntegrationViewModel[] | undefined,
  /** Servers its Project adds, each fixed in that Project's settings. */
  project?: { slug: string; serverIds: readonly string[] },
): AutomationWarning[] {
  if (!servers) return [];
  const own = agent?.toolsConfig?.mcpServers ?? [];
  const ids = new Set([...own, ...(project?.serverIds ?? [])]);
  return [...ids].flatMap((id): AutomationWarning[] => {
    if (STATION_SERVERS.has(id)) return [];
    const key = `tool:${id}`;
    const server = servers.find((candidate) => candidate.id === id);
    if (!server)
      return [
        {
          key,
          words: `Tool server ${id} was removed`,
          step:
            agent && own.includes(id)
              ? {
                  label: 'Edit agent',
                  path: `/agents/${encodeURIComponent(agent.slug)}`,
                }
              : {
                  label: 'Project settings',
                  path: `/projects/${encodeURIComponent(project!.slug)}/settings`,
                },
        },
      ];
    if (server.enabled === false)
      return [
        {
          key,
          words: `${server.displayName ?? id} is turned off`,
          step: {
            label: 'Turn on',
            path: `/customize/tools/${encodeURIComponent(id)}`,
          },
        },
      ];
    const problem = toolProblem(server);
    return problem
      ? [
          {
            key,
            words: problem.words,
            step: { label: problem.fix.label, path: problem.fix.route },
          },
        ]
      : [];
  });
}

/** A job with a check script is held while that preview is off. */
export function checkScriptWarnings(
  job: Pick<SchedulerJob, 'check'>,
  previewEnabled: boolean | undefined,
): AutomationWarning[] {
  return job.check && previewEnabled === false
    ? [
        {
          key: 'check-scripts-off',
          words: "Check scripts are turned off, so it won't run",
          step: {
            label: 'Turn on',
            path: '/settings?view=feature-previews&highlight=feature-previews',
          },
        },
      ]
    : [];
}
