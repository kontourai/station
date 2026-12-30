/**
 * #3276 R1: the Agent audience declaration at the server boundary.
 *
 * Real pieces: `createAgentRoutes` over a real `AgentService` and
 * `ConfigLoader` writing a real Station home, so the refusal is the one every
 * Agent write and read applies (`validator.validateAgentSpec`), not a helper.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { AGENT_AUDIENCE_VERSION } from '@kontourai/station-contracts/agent';
import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createStagedPreToolPolicyEvaluator } from '../../../runtime/agents/pre-tool-policy.js';
import { runtimeToolLibraryDependencies } from '../../../runtime/routes/tool-library-runtime.js';
import { isAutoApprovedExternalTool } from '../../../runtime/tools/tool-approval.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { effectiveAgentAudience } from '../../../services/agents/agent-audience.js';
import { agentDefinitionFingerprint } from '../../../services/agents/agent-definition-fingerprint.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import {
  reviewAgentToolSources,
  ToolLibraryRefusal,
  ToolLibraryService,
} from '../../../services/plugins/tool-library-service.js';
import { projectMcpServers } from '../../../services/projects/project-tools.js';
import { createAgentRoutes } from '../agents.js';
import {
  agentCatalogReadSeam,
  createEnrichedAgentRoutes,
} from '../enriched-agents.js';

const makeTempDir = trackTempDirs();
const openStores: EventStore[] = [];
// Registered after the folders, so it runs before they go.
afterEach(() => {
  for (const store of openStores.splice(0)) store.close();
});

function fixture(
  reviewSource?: (
    id: string,
    candidate: Pick<AgentSpec, 'execution' | 'project'>,
  ) => Promise<string>,
  inherited?: string[],
  sharing?: { epoch?: number; operator: boolean; writable: boolean },
) {
  const home = makeTempDir('station-agent-audience-');
  // An Agent may only be owned by a Project that exists (`owningProjectExists`).
  mkdirSync(join(home, 'projects', 'clients'), { recursive: true });
  writeFileSync(
    join(home, 'projects', 'clients', 'project.json'),
    JSON.stringify({ name: 'Clients', slug: 'clients' }),
  );
  const events = sharing
    ? new EventStore(join(home, 'orchestration.sqlite'))
    : undefined;
  if (events) openStores.push(events);
  const generations = events?.sharedComputeGenerations();
  const providers = new FileStorageAdapter(home, undefined, generations);
  const configLoader = new ConfigLoader({
    projectHomeDir: home,
    sharedComputePublication: generations,
  });
  const metadata = new Map();
  const agentService = new AgentService(
    configLoader,
    { findLayoutsUsingAgent: () => [] } as never,
    new Map(),
    metadata,
    new Map(),
    { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  );
  const app = new Hono();
  const project = {
    id: 'project-fixture',
    slug: 'clients',
    name: 'Clients',
    toolDefaults: { mcpServers: inherited ?? [] },
  };
  const runtime = inherited
    ? runtimeToolLibraryDependencies(
        {
          configLoader,
          projectService: {
            listProjects: () => [project],
            getProject: () => project,
          },
          environmentSecurityService: {
            authorizeCredential: () => sharing?.writable ?? true,
            resolveGrantedScope: () =>
              sharing && !sharing.writable
                ? 'orchestration:read'
                : PAIRING_SCOPE_ORCHESTRATION_OPERATE,
            verifyOperatorCredential: () => true,
          },
          knowledgeStoreProvider: { listRoots: async () => [] },
          connectionService: {
            listRuntimeConnections: async () => [
              {
                id: 'codex',
                name: 'Codex',
                type: 'codex',
                config: { engineId: 'codex' },
              },
            ],
          },
        } as never,
        () =>
          ({
            current: async () => ({
              principal: {
                id: LOCAL_OPERATOR_PRINCIPAL_ID,
                display: 'Fixture operator',
              },
            }),
            operator: async () => {
              if (sharing && !sharing.operator)
                throw new Error('Not an operator');
            },
          }) as never,
      )
    : undefined;
  if (runtime) {
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: 'fixture',
        authority: 'device-credential',
        deviceKind: 'device',
        source: 'bearer',
        locality: 'home-possession',
      });
      await next();
    });
  }
  app.route(
    '/api/agents',
    createAgentRoutes(
      agentService,
      { listSkills: () => [] } as never,
      (async (operation: (begin: () => void) => Promise<unknown>) =>
        operation(() => undefined)) as never,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      runtime?.reviewAgentTools ??
        (reviewSource
          ? (_c, previous, candidate, intent, revalidate) =>
              reviewAgentToolSources(
                previous?.tools,
                candidate.tools,
                intent,
                async (id) => ({
                  instance: await reviewSource(id, candidate),
                  name: 'Reports',
                }),
                { revalidate },
              )
          : undefined),
      sharing && runtime
        ? {
            actor: runtime.actor,
            providers,
            generations: () => generations,
            generation: () => sharing.epoch,
          }
        : undefined,
    ),
  );
  const create = async (body: Record<string, unknown>) => {
    const res = await app.request('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Concierge', prompt: 'Help.', ...body }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const update = (slug: string, patch: Record<string, unknown>) =>
    app.request(`/api/agents/${slug}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  return {
    home,
    configLoader,
    providers,
    create,
    update,
    project,
    agentService,
    metadata,
  };
}

describe('Agent audience at the server boundary (#3276 R1)', () => {
  test('an editor opened without a policy cannot erase a grant added between review and persistence', async () => {
    const { create, update, configLoader } = fixture();
    expect((await create({ slug: 'writer' })).status).toBe(201);
    const execution = {
      sharedTurns: {
        version: 'station.agent-shared-turns/v1',
        mode: 'model-only',
        allowedModelIds: ['writer:latest'],
      },
    } as const;
    const persist = configLoader.updateAgent.bind(configLoader);
    vi.spyOn(configLoader, 'updateAgent').mockImplementationOnce(
      async (...args) => {
        await persist('writer', { execution });
        return persist(...args);
      },
    );
    const stale = await update('writer', {
      editorSave: {},
      execution: { approvalMode: 'ask' },
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ persisted: false });
    expect((await configLoader.loadAgent('writer')).execution).toEqual(
      execution,
    );
    expect(
      (await update('writer', { editorSave: {}, execution: null })).status,
    ).toBe(409);
  });

  test('the built-in Agent exposes its stored policy beside the Settings engine without persisting the projection', async () => {
    const { configLoader, update, agentService, metadata } = fixture();
    const sharedTurns = {
      version: 'station.agent-shared-turns/v1',
      mode: 'model-only',
      allowedModelIds: ['writer:latest'],
    } as const;
    const execution = {
      sharedTurns,
      modelId: 'local',
      modelConnectionId: 'ollama',
      credentialProfileRef: 'personal',
    };
    await configLoader.saveAgent('station', {
      name: 'Station',
      prompt: 'Help.',
      execution,
    });
    metadata.set('default', { execution: { agentConnectionId: 'codex' } });
    expect((await agentService.getAgent('station')).execution).toEqual({
      sharedTurns,
      agentConnectionId: 'codex',
    });
    const edited = { sharedTurns, approvalMode: 'ask' };
    expect(
      (
        await update('station', {
          execution: edited,
          editorSave: { expectedSharedTurns: sharedTurns },
        })
      ).status,
    ).toBe(200);
    expect((await configLoader.loadAgent('station')).execution).toEqual({
      ...execution,
      approvalMode: 'ask',
    });
    expect((await agentService.getAgent('station')).execution).toEqual({
      sharedTurns,
      agentConnectionId: 'codex',
    });
  });

  test('preserves a reviewed shared model policy and refuses a stale save after withdrawal', async () => {
    const { create, update, configLoader } = fixture();
    const sharedTurns = {
      version: 'station.agent-shared-turns/v1',
      mode: 'model-only',
      allowedModelIds: ['model-a', 'model-b'],
    };
    const execution = { modelConnectionId: 'local-models', sharedTurns };
    expect((await create({ slug: 'writer', execution })).status).toBe(201);
    const approvalEdit = {
      execution: { ...execution, approvalMode: 'ask' },
      editorSave: { expectedSharedTurns: sharedTurns },
    };
    expect((await update('writer', approvalEdit)).status).toBe(200);
    expect((await configLoader.loadAgent('writer')).execution).toEqual(
      approvalEdit.execution,
    );
    for (const change of [
      { modelConnectionId: 'different' },
      { agentConnectionId: 'codex' },
      { modelId: 'different' },
      { sharedTurns: { ...sharedTurns, allowedModelIds: ['model-c'] } },
    ]) {
      const refused = await update('writer', {
        ...approvalEdit,
        execution: { ...approvalEdit.execution, ...change },
      });
      expect(refused.status).toBe(409);
      expect((await configLoader.loadAgent('writer')).execution).toEqual(
        approvalEdit.execution,
      );
    }
    const withdrawn = {
      modelConnectionId: execution.modelConnectionId,
      approvalMode: 'ask',
    };
    expect((await update('writer', { execution: withdrawn })).status).toBe(200);
    const stale = await update('writer', approvalEdit);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ persisted: false });
    expect((await configLoader.loadAgent('writer')).execution).toEqual(
      withdrawn,
    );
  });

  test('a member audience on a Project-owned Agent is persisted as declared', async () => {
    const { configLoader, create } = fixture();
    const audience = {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'discuss',
    };
    const created = await create({
      slug: 'concierge',
      project: 'clients',
      audience,
    });
    expect(created.status).toBe(201);
    expect((await configLoader.loadAgent('concierge')).audience).toEqual(
      audience,
    );
    const roles = await create({
      slug: 'triage',
      project: 'clients',
      audience: {
        version: AGENT_AUDIENCE_VERSION,
        kind: 'project-roles',
        roles: ['viewer', 'contributor'],
      },
    });
    expect(roles.status).toBe(201);
  });

  test.each([
    { kind: 'project-permission', permission: 'discuss' },
    { kind: 'project-roles', roles: ['viewer', 'contributor'] },
  ])(
    'an unrelated save keeps the member audience and owning project ($kind)',
    async (fields) => {
      const { configLoader, create, update } = fixture();
      const audience = { version: AGENT_AUDIENCE_VERSION, ...fields };
      expect(
        (await create({ slug: 'concierge', project: 'clients', audience }))
          .status,
      ).toBe(201);
      expect(
        (await update('concierge', { description: 'Updated description' }))
          .status,
      ).toBe(200);
      expect(await configLoader.loadAgent('concierge')).toMatchObject({
        audience,
        project: 'clients',
        description: 'Updated description',
      });
    },
  );

  test('a normal save cannot move an agent that project members can use', async () => {
    const { home, configLoader, create, update } = fixture();
    mkdirSync(join(home, 'projects', 'receiving'), { recursive: true });
    writeFileSync(
      join(home, 'projects', 'receiving', 'project.json'),
      JSON.stringify({ name: 'Receiving', slug: 'receiving' }),
    );
    expect(
      (
        await create({
          slug: 'concierge',
          project: 'clients',
          audience: {
            version: AGENT_AUDIENCE_VERSION,
            kind: 'project-permission',
            permission: 'discuss',
          },
        })
      ).status,
    ).toBe(201);
    const refusal = await update('concierge', { project: 'receiving' });
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({
      error: expect.stringContaining('owning project'),
    });
    expect((await configLoader.loadAgent('concierge')).project).toBe('clients');
  });

  test('an unrelated patch preserves a fresh tool change and stale tool saves cannot overwrite it', async () => {
    const { configLoader, create, update } = fixture();
    expect(
      (await create({ slug: 'concierge', tools: { browser: true } })).status,
    ).toBe(201);
    expect(
      (await update('concierge', { tools: { browser: false } })).status,
    ).toBe(200);
    expect(
      (await update('concierge', { description: 'Kept the newer policy' }))
        .status,
    ).toBe(200);
    const stale = await update('concierge', {
      tools: { browser: true, stationInstructions: true },
      editorSave: { expectedTools: { browser: true } },
    });
    expect(stale.status).toBe(409);
    expect(await configLoader.loadAgent('concierge')).toMatchObject({
      description: 'Kept the newer policy',
      tools: { browser: false },
    });
  });

  test.each([
    [
      'an unknown version',
      { version: 'station.agent-audience/v2', kind: 'operator' },
      "audience.version must be 'station.agent-audience/v1'",
    ],
    [
      'an unknown kind',
      { version: AGENT_AUDIENCE_VERSION, kind: 'everyone' },
      'audience.kind must be one of',
    ],
    [
      'an unknown permission',
      {
        version: AGENT_AUDIENCE_VERSION,
        kind: 'project-permission',
        permission: 'chat',
      },
      'audience.permission must be one of',
    ],
    [
      'an empty role set',
      { version: AGENT_AUDIENCE_VERSION, kind: 'project-roles', roles: [] },
      'audience.roles must be a non-empty list',
    ],
    [
      'an unknown role',
      {
        version: AGENT_AUDIENCE_VERSION,
        kind: 'project-roles',
        roles: ['guest'],
      },
      'audience.roles must contain only',
    ],
    [
      'an extra key',
      {
        version: AGENT_AUDIENCE_VERSION,
        kind: 'operator',
        permission: 'view',
      },
      "audience.permission is not allowed for kind 'operator'",
    ],
  ])(
    'refuses %s with its reason and writes nothing',
    async (_label, audience, reason) => {
      const { configLoader, create } = fixture();
      const refused = await create({
        slug: 'concierge',
        project: 'clients',
        audience,
      });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toContain(reason);
      await expect(configLoader.loadAgent('concierge')).rejects.toThrow();
    },
  );

  test('refuses a member audience on a global Agent: membership is per Project', async () => {
    const { configLoader, create } = fixture();
    const refused = await create({
      slug: 'concierge',
      audience: {
        version: AGENT_AUDIENCE_VERSION,
        kind: 'project-permission',
        permission: 'view',
      },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain(
      'the Agent must name its owning project',
    );
    await expect(configLoader.loadAgent('concierge')).rejects.toThrow();
  });

  test('an existing agent.json with no audience still loads and reads as operator-only', async () => {
    const { home, configLoader } = fixture();
    // The exact shape an Agent written before #3276 has on disk.
    const dir = join(home, 'agents', 'legacy');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'agent.json'),
      JSON.stringify({ name: 'Legacy', prompt: 'Old.', project: 'clients' }),
    );
    const spec = await configLoader.loadAgent('legacy');
    expect(spec.audience).toBeUndefined();
    expect(effectiveAgentAudience(spec.audience)).toEqual({
      version: AGENT_AUDIENCE_VERSION,
      kind: 'operator',
    });
    const listed = (await configLoader.listAgents()).find(
      (agent) => agent.slug === 'legacy',
    );
    expect(listed).toBeDefined();
    expect(listed?.audience).toBeUndefined();
  });
});

test('ordinary create and update refuse a reserved Station Control attachment', async () => {
  const { configLoader, create, update } = fixture();
  const rejected = await create({ tools: { mcpServers: ['station-control'] } });
  expect(rejected.status).toBe(403);
  expect(rejected.body.persisted).toBe(false);
  const created = await create({});
  expect(created.status).toBe(201);
  const slug = created.body.data.slug;
  const response = await update(slug, {
    tools: { mcpServers: ['station-control'] },
  });
  expect(response.status).toBe(403);
  expect((await configLoader.loadAgent(slug)).tools?.mcpServers ?? []).toEqual(
    [],
  );
});

test('attachment admission clears unreviewed grants and refuses a source outside the project catalogue', async () => {
  const instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
  const { create, configLoader } = fixture(async (id) => {
    if (id !== 'reports')
      throw new ToolLibraryRefusal(
        'forbidden',
        'Source outside the catalogue.',
      );
    return instance;
  });
  const rejected = await create({ tools: { mcpServers: ['disallowed'] } });
  expect(rejected.status).toBe(403);
  const created = await create({
    tools: {
      mcpServers: ['reports'],
      autoApprove: ['mcp/reports/create'],
      unattendedAutoApprove: ['reports_write'],
    },
  });
  expect(created.status).toBe(201);
  const tools = (await configLoader.loadAgent(created.body.data.slug)).tools;
  expect(tools?.mcpServerInstances).toEqual({ reports: instance });
  expect(tools?.autoApprove).toEqual([]);
  expect(tools?.unattendedAutoApprove).toEqual([]);
  expect(tools?.askBeforeUse).toEqual(['mcp/reports/*']);
});

async function openFixtureApprovalPolicy(
  configLoader: ConfigLoader,
  slug: string,
  currentInstance: string,
  provider: 'claude' | 'codex' = 'claude',
) {
  const spec = await configLoader.loadAgent(slug);
  const resolve = createSessionAgentResolver({
    loadAgentSpec: async () => spec,
    resolveToolServer: async (id) => ({
      id,
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'http://fixture.test/mcp',
    }),
    toolServerInstanceId: () => currentInstance,
    resolveSkillDir: async () => null,
  });
  const { agent } = await resolve({
    provider,
    threadId: slug,
    metadata: { agentSlug: slug },
  });
  expect(agent).toBeDefined();
  const evaluate = createStagedPreToolPolicyEvaluator({
    spec: {
      ...spec,
      tools: spec.tools && { ...spec.tools, askBeforeUse: agent?.askBeforeUse },
    },
    toolNameMapping: new Map(),
    isGranted: (tool) =>
      isAutoApprovedExternalTool(
        tool.toolName,
        agent?.autoApprove,
        agent?.toolServers,
        'authentic',
      ),
    logger: { info: vi.fn(), warn: vi.fn() },
  });
  return {
    offered: agent?.toolServers?.map(({ id }) => id),
    evaluate: (toolName: string) =>
      evaluate(
        { toolName, toolCallId: toolName, toolArgs: {} },
        { agentSlug: slug, conversationId: slug },
        { interaction: 'external' },
      ),
  };
}

test('only a consent naming the current source instance grants the foreground wildcard', async () => {
  let instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
  const { create, update, configLoader } = fixture(async () => instance);
  const created = await create({ tools: { mcpServers: ['reports'] } });
  const slug = created.body.data.slug;
  const previous = (await configLoader.loadAgent(slug)).tools;
  const tools = {
    mcpServers: ['reports'],
    askBeforeUse: ['mcp/reports/remove'],
    autoApprove: ['mcp/reports/*'],
  };
  const without = await update(slug, { tools });
  expect(without.status).toBe(409);
  const stale = instance;
  instance = '894dbac2-d71d-4e53-a053-c1b60e89111a';
  const replaced = await update(slug, {
    tools,
    editorSave: { expectedTools: previous, sourceConsent: { reports: stale } },
  });
  expect(replaced.status).toBe(409);
  const allowed = await update(slug, {
    tools,
    editorSave: {
      expectedTools: previous,
      sourceReview: { reports: instance },
      sourceConsent: { reports: instance },
    },
  });
  expect(allowed.status).toBe(200);
  const saved = (await configLoader.loadAgent(slug)).tools;
  expect(saved?.mcpServerInstances).toEqual({ reports: instance });
  expect(saved?.autoApprove).toEqual(['mcp/reports/*']);
  expect(saved?.askBeforeUse).toEqual(['mcp/reports/remove']);
  const admitted = await openFixtureApprovalPolicy(
    configLoader,
    slug,
    instance,
  );
  expect(admitted.offered).toEqual(['reports']);
  await expect(admitted.evaluate('mcp__reports__future')).resolves.toEqual({
    behavior: 'allow',
    toolGrant: true,
  });
  await expect(admitted.evaluate('mcp__reports__remove')).resolves.toEqual({
    behavior: 'ask',
    required: true,
  });
  await expect(
    admitted.evaluate('mcp__reports_extra__future'),
  ).resolves.toEqual({
    behavior: 'defer',
  });
  await expect(
    openFixtureApprovalPolicy(configLoader, slug, stale),
  ).rejects.toThrow('The tool server changed.');
  await expect(
    openFixtureApprovalPolicy(configLoader, slug, instance, 'codex'),
  ).rejects.toThrow("Codex can't ask before running this agent's tools.");
});

test('a saved member Agent copy reaches foreground approval without its source grants', async () => {
  const instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
  const { home, configLoader, create } = fixture(async () => instance);
  const sourceSlug = 'member-source';
  const directory = join(home, 'agents', sourceSlug);
  mkdirSync(directory, { recursive: true });
  const sourceConfig = {
    name: 'Member source',
    prompt: 'Review reports.',
    project: 'clients',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-roles',
      roles: ['viewer'],
    },
    tools: {
      mcpServers: ['reports'],
      available: ['*'],
      autoApprove: ['mcp/reports/*', 'mcp/reports/read'],
      unattendedAutoApprove: ['mcp/reports/list'],
      askBeforeUse: ['mcp/reports/remove'],
    },
    execution: { approvalMode: 'never' },
  };
  const sourcePath = join(directory, 'agent.json');
  writeFileSync(sourcePath, JSON.stringify(sourceConfig));
  const source = await configLoader.loadAgent(sourceSlug);
  expect(source.execution?.approvalMode).toBe('never');
  const clone = await create({
    slug: 'member-source-copy',
    name: 'Member source copy',
    prompt: source.prompt,
    tools: {
      mcpServers: source.tools?.mcpServers,
      available: source.tools?.available,
      askBeforeUse: ['mcp/reports/remove', 'mcp/reports/*'],
    },
    execution: { agentConnectionId: 'claude', approvalMode: 'ask' },
  });
  expect(clone.status).toBe(201);
  const saved = await configLoader.loadAgent('member-source-copy');
  expect(saved.audience).toBeUndefined();
  expect(saved.project).toBeUndefined();
  expect(saved.execution).toMatchObject({
    agentConnectionId: 'claude',
    approvalMode: 'ask',
  });
  expect(saved.tools?.autoApprove ?? []).toEqual([]);
  expect(saved.tools?.unattendedAutoApprove ?? []).toEqual([]);
  expect(saved.tools?.askBeforeUse).toContain('mcp/reports/*');
  expect(saved.tools?.askBeforeUse).toContain('mcp/reports/remove');
  const original = await configLoader.loadAgent(sourceSlug);
  expect(original.tools).toMatchObject(sourceConfig.tools);
  expect(original.execution?.approvalMode).toBe('never');
  const copyPolicy = await openFixtureApprovalPolicy(
    configLoader,
    'member-source-copy',
    instance,
  );
  expect(copyPolicy.offered).toEqual(['reports']);
  await expect(copyPolicy.evaluate('mcp__reports__read')).resolves.toEqual({
    behavior: 'ask',
    required: true,
  });
});

test('creates an agent with empty instructions', async () => {
  const { create, configLoader } = fixture();
  const result = await create({
    name: 'Native helper',
    prompt: '',
    execution: { agentConnectionId: 'codex' },
  });
  expect(result.status).toBe(201);
  expect((await configLoader.loadAgent(result.body.data.slug)).prompt).toBe('');
});

test('creates a Station-engine agent with empty instructions', async () => {
  const { create, configLoader } = fixture();
  const result = await create({ name: 'Local helper', prompt: '' });
  expect(result.status).toBe(201);
  const saved = await configLoader.loadAgent(result.body.data.slug);
  expect(saved.prompt).toBe('');
  expect(saved.execution?.agentConnectionId).toBeUndefined();
});

test('engine and Project changes review unchanged tool settings before persistence', async () => {
  const instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
  const { create, update, configLoader } = fixture(async (_id, candidate) => {
    if (candidate.execution?.agentConnectionId === 'codex-fixture') {
      throw new ToolLibraryRefusal(
        'conflict',
        'This engine cannot enforce Ask rules.',
      );
    }
    if (candidate.project === 'clients') {
      throw new ToolLibraryRefusal(
        'forbidden',
        'The Project does not allow this source.',
      );
    }
    return instance;
  });
  const created = await create({ tools: { mcpServers: ['reports'] } });
  expect(created.status).toBe(201);
  const slug = created.body.data.slug;
  const codex = await update(slug, {
    execution: { agentConnectionId: 'codex-fixture' },
  });
  expect(codex.status).toBe(409);
  expect(await codex.json()).toMatchObject({ persisted: false });
  const project = await update(slug, { project: 'clients' });
  expect(project.status).toBe(403);
  const original = await configLoader.loadAgent(slug);
  expect(original.project).toBeUndefined();
  expect(original.execution?.agentConnectionId).toBeUndefined();
  const claude = await update(slug, {
    execution: { agentConnectionId: 'claude-fixture' },
  });
  expect(claude.status).toBe(200);
  const policy = await openFixtureApprovalPolicy(configLoader, slug, instance);
  expect(policy.offered).toEqual(['reports']);
  await expect(policy.evaluate('mcp__reports__future')).resolves.toMatchObject({
    behavior: 'ask',
    required: true,
  });
});

test.each([
  'reports_*',
  'mcp/reports/*',
  'mcp__reports__*',
  'mcp__reports__fut*',
])(
  'legacy source wildcard %s needs current consent to allow an external tool',
  async (wildcard) => {
    const instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
    const { home, configLoader, update } = fixture(async () => instance);
    const slug = 'legacy-reports';
    const tools = { mcpServers: ['reports'], autoApprove: [wildcard] };
    const path = join(home, 'agents', slug);
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, 'agent.json'),
      JSON.stringify({ name: 'Legacy reports', prompt: 'Help.', tools }),
    );
    const legacy = await openFixtureApprovalPolicy(
      configLoader,
      slug,
      instance,
    );
    expect(legacy.offered).toEqual(['reports']);
    await expect(
      legacy.evaluate('mcp__reports__future'),
    ).resolves.toMatchObject({
      behavior: 'ask',
      required: true,
    });
    const saved = await update(slug, {
      tools,
      editorSave: {
        sourceReview: { reports: instance },
        sourceConsent: { reports: instance },
      },
    });
    expect(saved.status).toBe(200);
    const reviewed = await openFixtureApprovalPolicy(
      configLoader,
      slug,
      instance,
    );
    await expect(
      reviewed.evaluate('mcp__reports__future'),
    ).resolves.toMatchObject({ behavior: 'allow' });
    await expect(
      openFixtureApprovalPolicy(configLoader, slug, 'replacement'),
    ).rejects.toThrow('The tool server changed.');
  },
);

test('a compatible engine-only save preserves legacy tools with implicit connection defaults', async () => {
  const { home, configLoader, update } = fixture(async () => 'unused-instance');
  const slug = 'implicit-tools';
  const path = join(home, 'agents', slug);
  const tools = { autoApprove: ['internal_read'] };
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, 'agent.json'),
    JSON.stringify({ name: 'Implicit tools', prompt: 'Help.', tools }),
  );
  const response = await update(slug, {
    execution: { agentConnectionId: 'claude-fixture' },
  });
  expect(response.status).toBe(200);
  expect((await configLoader.loadAgent(slug)).tools).toEqual(tools);
});

test('a wildcard spanning external server names remains inactive for an unreviewed source', async () => {
  const { home, configLoader } = fixture();
  const slug = 'legacy-server-glob';
  const path = join(home, 'agents', slug);
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, 'agent.json'),
    JSON.stringify({
      name: 'Legacy server glob',
      prompt: 'Help.',
      tools: { mcpServers: ['reports'], autoApprove: ['mcp__rep*__fut*'] },
    }),
  );
  const policy = await openFixtureApprovalPolicy(
    configLoader,
    slug,
    'unreviewed',
  );
  await expect(policy.evaluate('mcp__reports__future')).resolves.toMatchObject({
    behavior: 'ask',
    required: true,
  });
});

test('an engine-only Save names the engine and the tool approval choice in its refusal', async () => {
  const { home, configLoader, update } = fixture(undefined, []);
  const slug = 'asking-agent';
  const directory = join(home, 'agents', slug);
  const tools = { mcpServers: ['reports'], askBeforeUse: ['mcp/reports/*'] };
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'agent.json'),
    JSON.stringify({ name: 'Asking agent', prompt: 'Help.', tools }),
  );

  const result = await update(slug, {
    execution: { agentConnectionId: 'codex' },
  });
  expect(result.status).toBe(409);
  expect(await result.json()).toMatchObject({
    persisted: false,
    error:
      "Codex can't ask before running a tool. Change the tool servers set to Ask me first, or keep the current engine.",
  });
  const saved = await configLoader.loadAgent(slug);
  expect(saved.execution?.agentConnectionId).toBeUndefined();
  expect(saved.tools).toEqual(tools);
});

test('ownership Save checks denied inherited tools even when the Agent has no tools field', async () => {
  const { home, configLoader, create, update, project } = fixture(undefined, [
    'reports',
  ]);
  const policy = new ToolLibraryService(home);
  const authorize = async () => {};
  await policy.setPolicy(
    project.id,
    { mode: 'selected', sources: [] },
    1,
    authorize,
  );
  await configLoader.saveIntegration('reports', {
    id: 'reports',
    displayName: 'Release reports',
    description: 'Fixture reports.',
    kind: 'mcp',
    transport: 'streamable-http',
    endpoint: 'http://fixture.test/mcp',
  });
  expect((await create({ slug: 'moving-agent' })).status).toBe(201);
  expect((await configLoader.loadAgent('moving-agent')).tools).toBeUndefined();
  const rejected = await update('moving-agent', { project: project.slug });
  expect(rejected.status).toBe(403);
  expect(await rejected.json()).toMatchObject({
    persisted: false,
    error: "Clients doesn't allow Release reports.",
  });
  expect(
    (await configLoader.loadAgent('moving-agent')).project,
  ).toBeUndefined();

  await policy.setPolicy(
    project.id,
    { mode: 'selected', sources: ['reports'] },
    2,
    authorize,
  );
  const accepted = await update('moving-agent', { project: project.slug });
  expect(accepted.status, await accepted.clone().text()).toBe(200);
  const saved = await configLoader.loadAgent('moving-agent');
  expect(saved.project).toBe(project.slug);
  expect(saved.tools).toBeUndefined();
  const resolve = createSessionAgentResolver({
    loadAgentSpec: async () => saved,
    resolveProjectToolServers: async () => projectMcpServers(project, false),
    validateProjectTools: async (slug, spec) =>
      policy.assertAgent(slug, spec, project.id),
    resolveToolServer: async (id) => ({
      id,
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'http://fixture.test/mcp',
    }),
    resolveSkillDir: async () => null,
  });
  const launch = await resolve({
    provider: 'claude',
    threadId: 'fixture',
    metadata: { agentSlug: 'moving-agent', projectSlug: project.slug },
  });
  expect(launch.agent?.toolServers?.map(({ id }) => id)).toEqual(['reports']);
});

async function sharedModelFixture() {
  const sharing = {
    epoch: 1 as number | undefined,
    operator: true,
    writable: true,
  };
  const f = fixture(undefined, [], sharing);
  const provider = {
    id: 'local',
    name: 'Local',
    type: 'ollama',
    enabled: true,
    capabilities: ['llm' as const],
    config: {},
  };
  await f.providers.saveProviderConnection(provider);
  const execution = {
    approvalMode: 'ask',
    modelConnectionId: 'local',
    modelId: 'original',
    sharedTurns: {
      version: 'station.agent-shared-turns/v1',
      mode: 'model-only',
      allowedModelIds: ['original'],
    },
  };
  expect(
    (
      await f.create({
        slug: 'helper',
        project: f.project.slug,
        audience: {
          version: AGENT_AUDIENCE_VERSION,
          kind: 'project-permission',
          permission: 'execute',
        },
        execution,
      })
    ).status,
  ).toBe(201);
  const read = () => f.configLoader.loadAgent('helper');
  const initial = await read();
  const change = (allowedModelIds: string[] | null, previous = initial) => ({
    editorSave: {
      sharedTaskModels: {
        principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
        project: f.project.slug,
        projectId: f.project.id,
        expectedExecution: previous.execution,
        definitionFingerprint: agentDefinitionFingerprint(previous, 'helper'),
        allowedModelIds,
      },
    },
  });
  const query = vi.fn(async () =>
    Response.json({ models: [{ name: 'writer', model: 'writer', size: 42 }] }),
  );
  vi.stubGlobal('fetch', query);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return { ...f, change, initial, read, query, sharing, provider };
}

test('a reviewed model change and offline turn-off preserve personal defaults and cannot revive consent', async () => {
  const { change, initial, read, update, query, providers } =
    await sharedModelFixture();
  const save = await update('helper', change(['writer']));
  expect(save.status, await save.clone().text()).toBe(200);
  const saved = await read();
  const { sharedTurns, ...personal } = initial.execution!;
  expect(saved).toEqual({
    ...initial,
    execution: {
      ...personal,
      sharedTurns: { ...sharedTurns, allowedModelIds: ['writer'] },
    },
  });
  expect(query).toHaveBeenCalledExactlyOnceWith(
    'http://localhost:11434/api/tags',
    expect.objectContaining({ method: 'GET' }),
  );
  expect((await update('helper', change(null))).status).toBe(409);
  await providers.deleteProviderConnection('local');
  expect((await update('helper', change(null, saved))).status).toBe(200);
  expect(query).toHaveBeenCalledOnce();
  expect(await read()).toEqual({ ...initial, execution: personal });
  expect((await update('helper', change(['writer'], saved))).status).toBe(409);
  expect((await read()).execution).toEqual(personal);
});

test('an Agent whose shared requests can’t run can still be turned off from what the operator was shown', async () => {
  const f = await sharedModelFixture();
  await f.providers.deleteProviderConnection('local');
  const catalog = createEnrichedAgentRoutes({
    ...agentCatalogReadSeam(f.agentService),
    agentMetadataMap: f.metadata,
    activeAgents: new Map(),
    defaultModel: '',
    defaultTools: { mcpServers: [], autoApprove: [] },
    getRuntimeConnections: async () => [],
    listProviderConnections: () => f.providers.listProviderConnections(),
    logger: { warn: vi.fn(), error: vi.fn() } as never,
  });
  const { data } = (await (await catalog.request('/helper')).json()) as any;
  expect(data.sharedRequestsIssue).toBe('provider-missing');
  const off = f.change(null);
  Object.assign(off.editorSave.sharedTaskModels, {
    expectedExecution: data.execution,
    definitionFingerprint: data.definitionFingerprint,
  });
  expect((await f.update('helper', off)).status).toBe(200);
  expect((await f.read()).execution?.sharedTurns).toBeUndefined();
});

test('shared model management requires a current operator, writable Device, personal preview and exact Project', async () => {
  const { change, initial, read, update, query, sharing } =
    await sharedModelFixture();
  const patch = change(['writer']);
  const edit = patch.editorSave.sharedTaskModels;
  for (const wrong of [{ projectId: 'other' }, { principalId: 'other' }]) {
    expect(
      (
        await update('helper', {
          editorSave: { sharedTaskModels: { ...edit, ...wrong } },
        })
      ).status,
    ).toBe(403);
  }
  for (const denied of [
    { operator: false },
    { writable: false },
    { epoch: undefined },
  ]) {
    Object.assign(
      sharing,
      { operator: true, writable: true, epoch: 1 },
      denied,
    );
    expect((await update('helper', patch)).status).toBe(403);
    expect((await update('helper', change(null))).status).toBe(403);
  }
  expect(query).not.toHaveBeenCalled();
  expect(await read()).toEqual(initial);
});

test('model management rejects mixed edits, duplicates, unavailable models and a changed connection during inspection', async () => {
  const { change, initial, read, update, query, providers, provider } =
    await sharedModelFixture();
  for (const patch of [
    { ...change(null), execution: null },
    { ...change(['writer']), prompt: 'Other instructions' },
    change([]),
    change(['writer', 'writer']),
  ])
    expect((await update('helper', patch)).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
  expect((await update('helper', change(['missing']))).status).toBe(409);
  query.mockImplementationOnce(async () => {
    await providers.saveProviderConnection({ ...provider, enabled: false });
    await providers.saveProviderConnection(provider);
    return Response.json({
      models: [{ name: 'writer', model: 'writer', size: 42 }],
    });
  });
  expect((await update('helper', change(['writer']))).status).toBe(409);
  expect(await read()).toEqual(initial);
});

test.each(['agent', 'policy', 'restore', 'preview', 'operator'] as const)(
  'a concurrent %s change wins over shared model management at the file lock',
  async (changed) => {
    const { change, initial, read, update, sharing, configLoader } =
      await sharedModelFixture();
    const persist = configLoader.updateAgent.bind(configLoader);
    let actual = initial;
    vi.spyOn(configLoader, 'updateAgent').mockImplementationOnce(
      async (...args) => {
        if (changed === 'operator') sharing.operator = false;
        if (changed === 'preview') sharing.epoch = 2;
        if (changed === 'agent')
          actual = await persist('helper', { prompt: 'New instructions' });
        if (changed === 'restore') {
          await persist('helper', {
            execution: { modelConnectionId: 'local' },
          });
          actual = await persist('helper', { execution: initial.execution });
          expect(actual).toEqual(initial);
        }
        if (changed === 'policy')
          actual = await persist('helper', {
            execution: { modelConnectionId: 'local' },
          });
        return persist(...args);
      },
    );
    const response = await update('helper', change(['writer']));
    expect(response.status).toBe(
      changed === 'operator' || changed === 'preview' ? 403 : 409,
    );
    expect(await response.json()).toMatchObject({
      persisted: false,
      code: 'AGENT_SHARED_MODELS_REFUSED',
    });
    expect(await read()).toEqual(actual);
  },
);
