import {
  fetchAgentCatalog,
  listProjectViews,
} from '@kontourai/station-sdk/client';
import { ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { id, type RegisterChatTool } from './chat-mcp-tools.js';

const identity = { slug: z.string(), name: z.string() };
const agent = z.looseObject({
  ...identity,
  engineId: z.string().optional(),
  model: z.string().optional(),
  available: z.boolean().optional(),
  readiness: z.string().optional(),
});
const project = z.looseObject({
  ...identity,
  repositoryDisplay: z.string().optional(),
  workingDirectory: z.string().optional(),
  defaultAgent: z.string().optional(),
});
const catalogState = {
  catalogState: z.string().optional(),
  catalogAsOf: z.string().optional(),
};

function agentSummary(
  row: Awaited<ReturnType<typeof fetchAgentCatalog>>['agents'][number],
) {
  const {
    slug,
    name,
    engineId,
    model,
    available,
    readiness,
    engineDisplayName,
  } = row;
  return {
    slug,
    name,
    engineId,
    engineDisplayName,
    model,
    available,
    readiness,
  };
}
function projectSummary(
  row: Awaited<ReturnType<typeof listProjectViews>>[number],
) {
  const { slug, name } = row;
  if ('kind' in row) return { slug, name };
  const {
    workingDirectory,
    repositoryDisplay,
    defaultAgent,
    defaultProviderId,
  } = row;
  return {
    slug,
    name,
    workingDirectory,
    repositoryDisplay,
    defaultAgent,
    defaultProviderId,
  };
}

/** Keep catalog summaries additive. Never pass raw Agent definitions or Project manifests. */
export function registerDiscoveryCatalog(
  register: RegisterChatTool,
  base: string,
) {
  register(
    'list_projects',
    'List visible Projects, workspace roots, repositories and chat defaults where available.',
    {},
    async (_, opts) => (await listProjectViews(base, opts)).map(projectSummary),
    false,
    { items: z.array(project) },
  );
  register(
    'list_agents',
    'List visible Agents with engine, model and reported readiness. Check catalogState before relying on availability.',
    {},
    async (_, opts) => {
      const { agents, ...state } = await fetchAgentCatalog(base, opts);
      return { ...state, agents: agents.map(agentSummary) };
    },
    false,
    { agents: z.array(agent), ...catalogState },
  );
  register(
    'read_project',
    'Inspect a visible Project by slug, including chat defaults and allowed Agents where available.',
    { projectSlug: id },
    async ({ projectSlug }, opts) => {
      const row = (await listProjectViews(base, opts)).find(
        (p) => p.slug === projectSlug,
      );
      if (!row) throw new ProtocolError(-32602, 'Project unavailable.');
      return {
        project: {
          ...projectSummary(row),
          description: row.description,
          ...('kind' in row
            ? { actions: row.actions }
            : {
                agents: row.agents,
                defaultApprovalMode: row.defaultApprovalMode,
                hasKnowledge: row.hasKnowledge,
                layoutCount: row.layoutCount,
              }),
        },
      };
    },
    false,
    { project },
  );
  register(
    'read_agent',
    'Inspect a visible Agent by slug, including reported capabilities, skills and availability.',
    { agentSlug: id },
    async ({ agentSlug }, opts) => {
      const { agents, ...state } = await fetchAgentCatalog(base, opts);
      const row = agents.find((a) => a.slug === agentSlug);
      if (!row) throw new ProtocolError(-32602, 'Agent unavailable.');
      return {
        ...state,
        agent: {
          ...agentSummary(row),
          description: row.description,
          skills: row.skills,
          profileCapabilities: row.profileCapabilities,
          unsupportedProfileCapabilities: row.unsupportedProfileCapabilities,
          unavailableReason: row.unavailableReason,
          updatedAt: row.updatedAt,
        },
      };
    },
    false,
    { agent, ...catalogState },
  );
}
