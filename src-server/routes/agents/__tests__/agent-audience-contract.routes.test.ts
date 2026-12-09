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
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { createStagedPreToolPolicyEvaluator } from '../../../runtime/agents/pre-tool-policy.js';
import { isAutoApprovedExternalTool } from '../../../runtime/tools/tool-approval.js';
import { effectiveAgentAudience } from '../../../services/agents/agent-audience.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import {
  reviewAgentToolSources,
  ToolLibraryRefusal,
} from '../../../services/plugins/tool-library-service.js';
import { createAgentRoutes } from '../agents.js';

const makeTempDir = trackTempDirs();

function fixture(
  reviewSource?: (
    id: string,
    candidate: Pick<AgentSpec, 'execution' | 'project'>,
  ) => Promise<string>,
) {
  const home = makeTempDir('station-agent-audience-');
  // An Agent may only be owned by a Project that exists (`owningProjectExists`).
  mkdirSync(join(home, 'projects', 'clients'), { recursive: true });
  writeFileSync(
    join(home, 'projects', 'clients', 'project.json'),
    JSON.stringify({ name: 'Clients', slug: 'clients' }),
  );
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  const agentService = new AgentService(
    configLoader,
    { findLayoutsUsingAgent: () => [] } as never,
    new Map(),
    new Map(),
    new Map(),
    { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  );
  const app = new Hono();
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
      reviewSource
        ? (_c, previous, candidate, intent, revalidate) =>
            reviewAgentToolSources(
              previous?.tools,
              candidate.tools,
              intent,
              (id) => reviewSource(id, candidate),
              { revalidate },
            )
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
  return { home, configLoader, create, update };
}

describe('Agent audience at the server boundary (#3276 R1)', () => {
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
  ).rejects.toThrow('cannot enforce');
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

test('a legacy unbound source-wide grant is inactive until explicitly reviewed', async () => {
  const instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
  const { home, configLoader, update } = fixture(async () => instance);
  const slug = 'legacy-reports';
  const tools = { mcpServers: ['reports'], autoApprove: ['reports_*'] };
  const path = join(home, 'agents', slug);
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, 'agent.json'),
    JSON.stringify({ name: 'Legacy reports', prompt: 'Help.', tools }),
  );
  const legacy = await openFixtureApprovalPolicy(configLoader, slug, instance);
  expect(legacy.offered).toEqual(['reports']);
  await expect(legacy.evaluate('mcp__reports__future')).resolves.toMatchObject({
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
});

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
