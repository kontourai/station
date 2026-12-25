import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentSpec, AgentTools } from '@kontourai/station-contracts/agent';
import type {
  ProjectToolPolicy,
  ToolAccessRequest,
  ToolLibrarySource,
} from '@kontourai/station-contracts/tool-library';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import {
  mcpToolApprovalKey,
  mcpToolApprovalPrefixes,
  mcpWildcardMayMatchSource,
  resolveAuthoredToolApproval,
} from '@kontourai/station-shared/mcp-tool-selection';
import { z } from 'zod/v3';
import { integrationConfigExists } from '../../domain/config-loader-storage.js';
import {
  namesBuiltinBrowser,
  STATION_BROWSER_MCP_SERVER_ID,
} from '../../tools/station-browser-policy.js';
import { JsonFileStore } from '../infra/json-store.js';
import { ProjectMembershipRefusal } from '../projects/project-membership-store.js';

const policySchema = z
  .object({
    mode: z.enum(['all', 'selected']),
    sources: z.array(z.string().min(1).max(512)).max(200),
    revision: z.number().int().positive(),
  })
  .strict();
const requestSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    projectSlug: z.string(),
    projectName: z.string(),
    requesterId: z.string(),
    requesterName: z.string(),
    sourceId: z.string(),
    sourceKind: z.enum(['integration', 'plugin']),
    sourceName: z.string(),
    registryId: z.string().optional(),
    status: z.enum([
      'pending',
      'setting-up',
      'available',
      'declined',
      'failed',
    ]),
    createdAt: z.string(),
    updatedAt: z.string(),
    error: z.string().optional(),
  })
  .strict();
const stateSchema = z
  .object({
    version: z.literal(1),
    shared: z.record(z.boolean()),
    pluginServers: z.record(z.array(z.string())).default({}),
    policies: z.record(policySchema),
    requests: z.array(requestSchema).max(1000),
    agents: z.record(
      z.object({ projectId: z.string(), projectSlug: z.string() }).strict(),
    ),
  })
  .strict();
type State = z.infer<typeof stateSchema>;

export function attachAskFirstToolSource(
  agent: AgentSpec,
  source: { id: string; instanceId: string },
): AgentSpec | null {
  const tools = agent.tools;
  const attached = tools?.mcpServers.includes(source.id) === true;
  const bound = tools?.mcpServerInstances?.[source.id];
  if (attached && (bound === undefined || bound === source.instanceId))
    return null;

  const sourceRule = mcpToolApprovalKey(source.id);
  const outsideSource = (rule: string) => !ruleForSource(rule, source.id);
  return {
    ...agent,
    tools: {
      ...tools,
      mcpServers: [...new Set([...(tools?.mcpServers ?? []), source.id])],
      mcpServerInstances: {
        ...tools?.mcpServerInstances,
        [source.id]: source.instanceId,
      },
      autoApprove: tools?.autoApprove?.filter(outsideSource),
      unattendedAutoApprove:
        tools?.unattendedAutoApprove?.filter(outsideSource),
      askBeforeUse: [
        ...(tools?.askBeforeUse ?? []).filter(outsideSource),
        sourceRule,
      ],
    },
  };
}

export interface AgentToolSourceIntent {
  sourceReview?: Record<string, string>;
  sourceConsent?: Record<string, string>;
}

export function assertToolSourceAvailable(
  source: ToolLibrarySource | undefined,
  allowed: boolean,
): asserts source is ToolLibrarySource {
  if (
    !source?.installed ||
    !source.enabled ||
    !allowed ||
    source.id === 'station-control'
  )
    throw new ToolLibraryRefusal(
      'forbidden',
      'This tool server is unavailable to the agent.',
    );
}

function ruleForSource(rule: string, id: string): boolean {
  return mcpToolApprovalPrefixes(id).some((prefix) => rule.startsWith(prefix));
}

export function guardUnreviewedToolGrants(
  tools: AgentTools,
  sourceIds: readonly string[],
): AgentTools {
  const unreviewed = sourceIds.filter(
    (id) => !Object.hasOwn(tools.mcpServerInstances ?? {}, id),
  );
  const foreground = tools.autoApprove ?? [];
  const unattended = tools.unattendedAutoApprove ?? [];
  const guarded = unreviewed.filter((id) =>
    [...foreground, ...unattended].some((rule) =>
      mcpWildcardMayMatchSource(rule, id),
    ),
  );
  if (!guarded.length) return tools;
  const outside = (rule: string) =>
    !guarded.some((id) => mcpWildcardMayMatchSource(rule, id));
  return {
    ...tools,
    autoApprove: tools.autoApprove?.filter(outside),
    unattendedAutoApprove: tools.unattendedAutoApprove?.filter(outside),
    askBeforeUse: [
      ...new Set([
        ...(tools.askBeforeUse ?? []),
        ...guarded.map((id) => mcpToolApprovalKey(id)),
      ]),
    ],
  };
}

export function detachAgentToolSource(
  tools: AgentTools,
  id: string,
): AgentTools {
  const instances = { ...tools.mcpServerInstances };
  delete instances[id];
  const outside = (rule: string) => !ruleForSource(rule, id);
  return {
    ...tools,
    mcpServers: tools.mcpServers.filter((server) => server !== id),
    mcpServerInstances: instances,
    available: tools.available?.filter(
      (rule) => outside(rule) && rule !== `${id}/*`,
    ),
    autoApprove: tools.autoApprove?.filter(outside),
    askBeforeUse: tools.askBeforeUse?.filter(outside),
    unattendedAutoApprove: tools.unattendedAutoApprove?.filter(outside),
  };
}

export async function reviewAgentToolSources(
  previous: AgentTools | undefined,
  draft: AgentTools,
  intent: AgentToolSourceIntent | undefined,
  reviewSource: (id: string) => Promise<{ instance: string; name: string }>,
  options: {
    revalidate?: boolean;
    requireConsent?: boolean;
    defaultAsk?: boolean;
  } = {},
): Promise<AgentTools> {
  const { mcpServerInstances: _untrusted, ...tools } = draft;
  const instances = new Map<string, string>();
  let next = { ...tools };
  for (const id of previous?.mcpServers ?? []) {
    if (!tools.mcpServers.includes(id)) {
      const { mcpServerInstances: _ignored, ...remaining } =
        detachAgentToolSource(next, id);
      next = remaining;
    }
  }
  for (const id of tools.mcpServers) {
    if (id === 'station-control') {
      if (!previous?.mcpServers?.includes(id))
        throw new ToolLibraryRefusal(
          'forbidden',
          'Station Control is provided by Station.',
        );
      continue;
    }
    const bound = previous?.mcpServerInstances?.[id];
    const key = mcpToolApprovalKey(id);
    const sourceIdentities = mcpToolApprovalPrefixes(id)
      .filter((prefix) => !prefix.startsWith('mcp/'))
      .map((prefix) => `${prefix}*`);
    const sourceApproval = (config: AgentTools | undefined) =>
      resolveAuthoredToolApproval(
        sourceIdentities,
        config?.autoApprove,
        config?.askBeforeUse,
        key,
      );
    const scopedWildcards = (config: AgentTools | undefined) =>
      (config?.autoApprove ?? []).filter((rule) =>
        mcpWildcardMayMatchSource(rule, id),
      );
    const incoming = scopedWildcards(next);
    const previousWildcards = scopedWildcards(previous);
    const addsWildcard = incoming.some(
      (rule) => !previousWildcards.includes(rule),
    );
    const always = sourceApproval(next) === 'always' || incoming.length > 0;
    const hasUnattendedWildcard = (config: AgentTools | undefined) =>
      config?.unattendedAutoApprove?.some((rule) =>
        mcpWildcardMayMatchSource(rule, id),
      ) ?? false;
    const unboundUnattended = !bound && hasUnattendedWildcard(next);
    const fresh =
      !previous?.mcpServers?.includes(id) || !!intent?.sourceReview?.[id];
    const granting =
      (always && (!bound || addsWildcard || fresh)) || unboundUnattended;
    const explicitGrant = granting && !!intent?.sourceConsent?.[id];
    if (!fresh && !granting && !options.revalidate) {
      if (bound) instances.set(id, bound);
      continue;
    }
    const legacyUnreviewed =
      granting &&
      !fresh &&
      !explicitGrant &&
      (previousWildcards.length > 0 ||
        (unboundUnattended && hasUnattendedWildcard(previous))) &&
      !addsWildcard;
    if (legacyUnreviewed && !options.revalidate && !options.requireConsent)
      continue;
    const { instance, name } = await reviewSource(id);
    if (bound && bound !== instance && !intent?.sourceReview?.[id])
      throw new ToolLibraryRefusal(
        'conflict',
        'The tool server changed. Add it again to review access.',
      );
    if (intent?.sourceReview?.[id] && intent.sourceReview[id] !== instance)
      throw new ToolLibraryRefusal(
        'conflict',
        'The tool server changed. Review it again.',
      );
    if (
      granting &&
      (!fresh || explicitGrant || options.requireConsent) &&
      !legacyUnreviewed &&
      intent?.sourceConsent?.[id] !== instance
    )
      throw new ToolLibraryRefusal(
        'conflict',
        `Confirm Run without asking for ${name} again.`,
      );
    if (legacyUnreviewed) {
      if (options.requireConsent)
        throw new ToolLibraryRefusal(
          'conflict',
          `Confirm Run without asking for ${name} again.`,
        );
      continue;
    }
    instances.set(id, instance);
    if (!fresh) {
      if (unboundUnattended)
        next.unattendedAutoApprove = next.unattendedAutoApprove?.filter(
          (rule) => !mcpWildcardMayMatchSource(rule, id),
        );
      continue;
    }
    const outside = (rule: string) =>
      !ruleForSource(rule, id) && !mcpWildcardMayMatchSource(rule, id);
    next.autoApprove = [
      ...(next.autoApprove ?? []).filter(outside),
      ...(explicitGrant && always
        ? sourceApproval(next) === 'always'
          ? [key]
          : incoming.filter((rule) => ruleForSource(rule, id))
        : []),
    ];
    next.askBeforeUse = [
      ...(next.askBeforeUse ?? []).filter(
        (rule) => outside(rule) || !rule.includes('*'),
      ),
      ...((explicitGrant && always) || options.defaultAsk === false
        ? []
        : [key]),
    ];
    next.unattendedAutoApprove = next.unattendedAutoApprove?.filter(outside);
  }
  return {
    ...next,
    ...(instances.size > 0
      ? { mcpServerInstances: Object.fromEntries(instances) }
      : {}),
  };
}

export class ToolLibraryRefusal extends ProjectMembershipRefusal {
  constructor(
    readonly code: 'forbidden' | 'conflict' | 'unavailable',
    message: string,
  ) {
    super(code);
    this.message = message;
  }
}

export class ToolLibrarySourceRefusal extends ToolLibraryRefusal {
  constructor(
    projectName: string | undefined,
    readonly sourceId: string,
    sourceName = sourceId,
  ) {
    super(
      'forbidden',
      `${projectName?.trim() || 'This project'} doesn't allow ${sourceName}.`,
    );
  }
}

export class ToolLibraryService {
  private readonly file: string;
  private readonly store: JsonFileStore<State>;
  constructor(private readonly home: string) {
    this.file = join(home, 'security', 'tool-library.json');
    this.store = new JsonFileStore<State>(
      this.file,
      {
        version: 1,
        shared: {},
        pluginServers: {},
        policies: {},
        requests: [],
        agents: {},
      },
      {
        onCorruption: 'throw',
        durableAtomicWrite: true,
        maxReadBytes: 2 * 1024 * 1024,
      },
    );
  }
  private read(): State {
    return stateSchema.parse(this.store.read());
  }
  private async change<T>(
    authorize: () => Promise<void>,
    apply: (state: State) => T,
  ): Promise<T> {
    await authorize();
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const release = await acquireFileMutationLockAsync(`${this.file}.lock`);
    try {
      await authorize();
      const state = this.read();
      const result = apply(state);
      this.store.write(stateSchema.parse(state));
      return result;
    } finally {
      release();
    }
  }
  view(projectId?: string) {
    const state = this.read();
    const policy = projectId
      ? (state.policies[projectId] ?? {
          mode: 'all' as const,
          sources: [],
          revision: 1,
        })
      : { mode: 'all' as const, sources: [], revision: 1 };
    return {
      policy,
      shared: state.shared,
      requests: state.requests,
      agents: state.agents,
      pluginServers: state.pluginServers,
    };
  }
  policy(projectId: string): ProjectToolPolicy {
    return (
      this.read().policies[projectId] ?? {
        mode: 'all',
        sources: [],
        revision: 1,
      }
    );
  }
  allows(projectId: string, sourceId: string): boolean {
    const state = this.read();
    const policy = state.policies[projectId];
    return (
      sourceId !== 'station-control' &&
      state.shared[sourceId] !== false &&
      (!policy ||
        policy.mode === 'all' ||
        policy.sources.includes(sourceId) ||
        policy.sources.some((id) =>
          state.pluginServers[id]?.includes(sourceId),
        ))
    );
  }
  assertSources(
    projectId: string,
    sources: readonly string[],
    projectName?: string,
  ): void {
    const state = this.view(projectId);
    for (const source of sources)
      if (
        source === 'station-control' ||
        state.shared[source] === false ||
        (state.policy.mode === 'selected' &&
          !state.policy.sources.includes(source) &&
          !state.policy.sources.some((id) =>
            state.pluginServers[id]?.includes(source),
          ))
      )
        throw new ToolLibrarySourceRefusal(projectName, source);
  }
  async setShared(
    sourceId: string,
    shared: boolean,
    authorize: () => Promise<void>,
    pluginServers: Record<string, string[]> = {},
  ) {
    return this.change(authorize, (state) => {
      Object.assign(state.pluginServers, pluginServers);
      state.shared[sourceId] = shared;
      for (const server of state.pluginServers[sourceId] ?? [])
        state.shared[server] = shared;
    });
  }
  async setPolicy(
    projectId: string,
    policy: Pick<ProjectToolPolicy, 'mode' | 'sources'>,
    expectedRevision: number,
    authorize: () => Promise<void>,
    pluginServers: Record<string, string[]> = {},
  ) {
    return this.change(authorize, (state) => {
      const current = state.policies[projectId] ?? { revision: 1 };
      if (current.revision !== expectedRevision)
        throw new ToolLibraryRefusal(
          'conflict',
          'Tool permissions changed. Refresh and try again.',
        );
      const next = {
        ...policy,
        sources: [...new Set(policy.sources)],
        revision: current.revision + 1,
      };
      state.policies[projectId] = next;
      Object.assign(state.pluginServers, pluginServers);
      return next;
    });
  }
  /**
   * The Project is gone, with the tools chosen for it and who asked for more.
   * Its Agents stay, and still say where they come from.
   */
  async forgetProject(projectId: string): Promise<void> {
    if (!this.store.holds(JSON.stringify(projectId))) return;
    const release = await acquireFileMutationLockAsync(`${this.file}.lock`);
    try {
      const state = this.read();
      delete state.policies[projectId];
      state.requests = state.requests.filter(
        (request) => request.projectId !== projectId,
      );
      this.store.writeForGood(stateSchema.parse(state));
    } finally {
      release();
    }
  }
  requests(): ToolAccessRequest[] {
    return this.read().requests;
  }
  async request(
    input: Omit<ToolAccessRequest, 'id' | 'status' | 'createdAt' | 'updatedAt'>,
    authorize: () => Promise<void>,
  ) {
    return this.change(authorize, (state) => {
      const existing = state.requests.find(
        (row) =>
          row.projectId === input.projectId &&
          row.sourceId === input.sourceId &&
          row.sourceKind === input.sourceKind &&
          ['pending', 'setting-up'].includes(row.status),
      );
      if (existing) return existing;
      if (
        state.requests.filter((row) =>
          ['pending', 'setting-up'].includes(row.status),
        ).length >= 100 ||
        state.requests.filter(
          (row) =>
            row.requesterId === input.requesterId &&
            ['pending', 'setting-up'].includes(row.status),
        ).length >= 10
      )
        throw new ToolLibraryRefusal(
          'conflict',
          'Resolve an existing tool request first.',
        );
      const now = new Date().toISOString();
      const request: ToolAccessRequest = {
        ...input,
        id: randomUUID(),
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      state.requests = [
        ...state.requests
          .filter((row) => ['pending', 'setting-up'].includes(row.status))
          .slice(-100),
        ...state.requests
          .filter((row) => !['pending', 'setting-up'].includes(row.status))
          .slice(-800),
        request,
      ];
      return request;
    });
  }
  async transition(
    id: string,
    status: ToolAccessRequest['status'],
    authorize: () => Promise<void>,
    error?: string,
  ) {
    return this.change(authorize, (state) => {
      const row = state.requests.find((request) => request.id === id);
      if (!row)
        throw new ToolLibraryRefusal(
          'conflict',
          'Tool request is unavailable.',
        );
      if (row.status === 'available' || row.status === 'declined') {
        if (row.status === status) return row;
        throw new ToolLibraryRefusal(
          'conflict',
          'This request is already resolved.',
        );
      }
      if (status === 'setting-up' && row.status === 'setting-up')
        throw new ToolLibraryRefusal(
          'conflict',
          'Setup is already in progress.',
        );
      row.status = status;
      row.updatedAt = new Date().toISOString();
      row.error = error;
      return row;
    });
  }
  async admitRequest(
    id: string,
    source: ToolLibrarySource,
    authorize: () => Promise<void>,
  ) {
    return this.change(authorize, (state) => {
      const request = state.requests.find((row) => row.id === id);
      if (!request || request.status === 'declined')
        throw new ToolLibraryRefusal(
          'conflict',
          'Tool request is unavailable.',
        );
      if (
        request.sourceId !== source.id ||
        request.sourceKind !== source.kind ||
        request.registryId !== source.origin?.registryId ||
        !source.installed ||
        !source.enabled
      )
        throw new ToolLibraryRefusal(
          'conflict',
          'Finish setting up the requested source first.',
        );
      if (source.operatorOnly)
        throw new ToolLibraryRefusal(
          'forbidden',
          'This source is reserved for the Station operator.',
        );
      const policy = state.policies[request.projectId];
      const required = [source.id];
      if (
        policy?.mode === 'selected' &&
        required.some((id) => !policy.sources.includes(id))
      )
        throw new ToolLibraryRefusal(
          'forbidden',
          'The Project owner must allow this source first.',
        );
      if (
        [source.id, ...(source.serverIds ?? [])].some(
          (id) => state.shared[id] === false,
        )
      )
        throw new ToolLibraryRefusal(
          'forbidden',
          'This source is no longer shared with Projects.',
        );
      if (source.kind === 'plugin')
        state.pluginServers[source.id] = source.serverIds ?? [];
      request.status = 'available';
      request.error = undefined;
      request.updatedAt = new Date().toISOString();
      return request;
    });
  }
  assertAgent(
    slug: string,
    spec: AgentSpec,
    projectId: string | undefined,
    additions: readonly string[] = [],
    projectName?: string,
  ): void {
    const binding = this.agentBinding(slug);
    if (
      binding &&
      (!projectId ||
        projectId !== binding.projectId ||
        spec.project !== binding.projectSlug)
    )
      throw new ToolLibraryRefusal(
        'forbidden',
        "This agent's project changed. Open the agent again.",
      );
    if (!projectId) return;
    this.assertSources(
      projectId,
      [...(spec.tools?.mcpServers ?? []), ...additions].filter(
        (id) =>
          (binding || id !== 'station-control') &&
          // #6087: a listed built-in station-browser is not a catalog
          // source. Read the store `ConfigLoader.hasIntegration` reads.
          !namesBuiltinBrowser(
            id,
            id === STATION_BROWSER_MCP_SERVER_ID &&
              integrationConfigExists(this.home, id),
          ),
      ),
      projectName,
    );
  }
  agentBinding(slug: string) {
    return this.read().agents[slug];
  }
  async bindAgent(
    slug: string,
    projectId: string,
    projectSlug: string,
    authorize: () => Promise<void>,
  ) {
    return this.change(authorize, (state) => {
      const binding = state.agents[slug];
      if (binding && binding.projectId !== projectId)
        throw new ToolLibraryRefusal('conflict', 'Agent ownership changed.');
      state.agents[slug] = { projectId, projectSlug };
    });
  }
}
