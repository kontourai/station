import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { ToolLibrarySource } from '@kontourai/station-contracts/tool-library';
import { describe, expect, test, vi } from 'vitest';
import { readJson } from '../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../domain/config-loader.js';
import { createAgentHooks } from '../../runtime/agents/agent-hooks.js';
import { createStagedPreToolPolicyEvaluator } from '../../runtime/agents/pre-tool-policy.js';
import { createElicitationCallback } from '../../runtime/conversation/stream-orchestrator.js';
import { runtimeToolLibraryDependencies } from '../../runtime/routes/tool-library-runtime.js';
import { InjectableStream } from '../../runtime/streaming/InjectableStream.js';
import { isAutoApprovedExternalTool } from '../../runtime/tools/tool-approval.js';
import { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { createMCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';
import { createSessionAgentResolver } from '../../services/orchestration/session-agent-resolution.js';
import {
  ToolLibraryRefusal,
  ToolLibraryService,
} from '../../services/plugins/tool-library-service.js';
import {
  createToolLibraryRoutes,
  type ToolLibraryActor,
  type ToolLibraryRouteDeps,
} from '../tool-library.js';

const temp = trackTempDirs();
function setup(attachSource?: ToolLibraryRouteDeps['attachSource']) {
  const home = temp('shared-tools-');
  const service = new ToolLibraryService(home);
  let role: 'operator' | 'admin' | 'viewer' = 'admin';
  let projectId = 'project-original';
  const source: ToolLibrarySource = {
    id: 'reports',
    kind: 'integration',
    name: 'Reports',
    from: 'Team catalog',
    origin: { kind: 'registry', registryId: 'team' },
    installed: false,
    enabled: false,
    permitted: true,
    operatorOnly: false,
    tools: [],
  };
  const stored = new Map<string, AgentSpec>();
  const actor = async (
    _c: unknown,
    slug?: string,
  ): Promise<ToolLibraryActor> => ({
    access: {
      principalId: role === 'operator' ? 'operator' : 'alice',
      name: role === 'operator' ? 'Operator' : 'Alice',
      station: {
        name: 'Test Station',
        operator: role === 'operator',
        canInstallTools: role === 'operator',
      },
      projects: [],
    },
    project: slug ? { id: projectId, slug, name: 'Design' } : undefined,
    canManageAgents: role !== 'viewer',
    canManagePolicy: role === 'operator',
  });
  const install = vi.fn(async () => {
    source.installed = true;
    source.enabled = true;
  });
  const saveAgent = vi.fn(
    async (
      slug: string | undefined,
      draft: {
        name: string;
        prompt: string;
        tools: NonNullable<AgentSpec['tools']>;
      },
      project: { id: string; slug: string },
      authorize: () => Promise<void>,
    ) => {
      await authorize();
      const saved = slug ?? 'new-agent';
      stored.set(saved, { ...draft, project: project.slug });
      return saved;
    },
  );
  const app = createToolLibraryRoutes({
    service,
    actor,
    attachSource,
    withinProject: async (_c, _actor, fn) => fn(),
    sources: async () => [structuredClone(source)],
    install,
    listAgents: async () =>
      [...stored].map(([slug, spec]) => ({ slug, project: spec.project })),
    getAgent: async (slug) => stored.get(slug)!,
    saveAgent,
    changed: async () => {},
  });
  const request = (path: string, body?: unknown, method = 'POST') =>
    app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const propose = () =>
    request('/requests', {
      sourceId: 'reports',
      kind: 'integration',
      project: 'design',
      projectId,
      expectedActor: 'alice',
    });
  return {
    home,
    service,
    actor,
    source,
    stored,
    install,
    saveAgent,
    app,
    request,
    propose,
    setRole: (next: typeof role) => {
      role = next;
    },
    replaceProject: () => {
      projectId = 'replacement';
    },
  };
}
async function data(response: Response) {
  return (await readJson(response)).data;
}
describe('what people read of the tool library', () => {
  // Somebody other than the operator reads where a source comes from by its
  // kind and the names shown, never an id, a version, a folder or an address
  // on the owner's computer; and somebody with no role in any Project reads
  // no sources at all.
  test('people read no registry id, folder or address; somebody without a role reads no sources', async () => {
    const h = setup();
    h.source.origin = {
      kind: 'manual',
      registryId: 'team',
      registryName: 'Team catalog',
      itemId: 'reports-1',
      version: '1.2.3',
      location: '/Users/owner/tools/reports',
    };
    const catalog = async (query = '') =>
      data(await h.request(`/catalog${query}`, undefined, 'GET')) as Promise<{
        sources: Array<{ id: string; origin?: Record<string, unknown> }>;
      }>;

    h.setRole('operator');
    expect((await catalog()).sources[0]?.origin).toMatchObject({
      registryId: 'team',
      location: '/Users/owner/tools/reports',
    });

    h.setRole('admin');
    const member = await catalog('?project=design');
    expect(member.sources[0]?.origin).toEqual({
      kind: 'manual',
      registryName: 'Team catalog',
    });
    expect(JSON.stringify(member)).not.toContain('/Users/owner');

    // The request rows a member reads carry no registry id either.
    const proposed = await h.propose();
    expect(proposed.status, await proposed.clone().text()).toBeLessThan(300);
    const rows = (await data(
      await h.request('/requests?project=design', undefined, 'GET'),
    )) as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).not.toHaveProperty('registryId');

    // No role in any Project, no Project chosen: nothing.
    expect((await catalog()).sources).toEqual([]);
  });
});

describe('Project tool acquisition and authoring', () => {
  test('rejects a stale caller before attaching any tools', async () => {
    const attachSource = vi.fn();
    const { app } = setup(attachSource);
    const result = await app.request('/attachments', {
      method: 'POST',
      body: JSON.stringify({
        expectedActor: 'former',
        source: {
          id: 'reports',
          instanceId: 'd13fec3c-ab04-467f-b558-2c3adb0bc299',
        },
        agents: [{ slug: 'helper' }],
      }),
    });
    expect(result.status).toBe(409);
    expect(await readJson(result)).toMatchObject({
      code: 'tool_library_conflict',
      persisted: false,
    });
    expect(attachSource).not.toHaveBeenCalled();
  });

  test('admin requests are durable, scoped and deduplicated; they never install code', async () => {
    const h = setup();
    const first = await data(await h.propose());
    const second = await data(await h.propose());
    expect(first).toMatchObject({
      requesterId: 'alice',
      projectId: 'project-original',
      status: 'pending',
      registryId: 'team',
    });
    expect(second.id).toBe(first.id);
    expect(h.install).not.toHaveBeenCalled();
    expect(new ToolLibraryService(h.home).requests()).toHaveLength(1);
    h.setRole('viewer');
    expect((await h.propose()).status).toBe(403);
    expect(h.service.requests()).toHaveLength(1);
  });
  test('operator approval installs and admits the source, and a retry cannot undo a decline', async () => {
    const h = setup();
    const request = await data(await h.propose());
    expect(
      (
        await h.request(`/requests/${request.id}/approve`, {
          expectedActor: 'alice',
        })
      ).status,
    ).toBe(403);
    h.setRole('operator');
    expect(
      await data(
        await h.request(`/requests/${request.id}/approve`, {
          expectedActor: 'operator',
        }),
      ),
    ).toMatchObject({ status: 'available' });
    expect(h.install).toHaveBeenCalledOnce();
    expect(h.service.allows('project-original', 'reports')).toBe(true);
    expect(
      (
        await h.request(`/requests/${request.id}/decline`, {
          expectedActor: 'operator',
        })
      ).status,
    ).toBe(409);
  });
  test('an install failure stays failed after restart and does not grant Project use', async () => {
    const h = setup();
    const request = await data(await h.propose());
    h.setRole('operator');
    await h.service.setPolicy(
      'project-original',
      { mode: 'selected', sources: ['reports'] },
      1,
      async () => {},
    );
    h.install.mockImplementationOnce(async () => {
      throw new ToolLibraryRefusal('unavailable', 'Installation failed.');
    });
    expect(
      (
        await h.request(`/requests/${request.id}/approve`, {
          expectedActor: 'operator',
        })
      ).status,
    ).toBe(503);
    expect(new ToolLibraryService(h.home).requests()[0]?.status).toBe('failed');
    expect(h.source.installed).toBe(false);
  });
  test('setup completion requires the installed and enabled exact source', async () => {
    const h = setup();
    const request = await data(await h.propose());
    h.setRole('operator');
    expect(
      (
        await data(
          await h.request(`/requests/${request.id}/complete`, {
            expectedActor: 'operator',
          }),
        )
      ).status,
    ).toBe('pending');
    h.source.installed = true;
    h.source.enabled = true;
    h.source.origin = { kind: 'registry', registryId: 'other' };
    expect(
      (
        await h.request(`/requests/${request.id}/complete`, {
          expectedActor: 'operator',
        })
      ).status,
    ).toBe(409);
    expect(h.service.requests()[0]?.status).toBe('pending');
  });
  test('same-slug Project replacement and caller swaps cannot approve old requests', async () => {
    const h = setup();
    const request = await data(await h.propose());
    h.setRole('operator');
    h.replaceProject();
    expect(
      (
        await h.request(`/requests/${request.id}/approve`, {
          expectedActor: 'operator',
        })
      ).status,
    ).toBe(409);
    expect(h.install).not.toHaveBeenCalled();
    expect(
      (
        await h.request('/add', {
          id: 'reports',
          kind: 'integration',
          expectedActor: 'alice',
        })
      ).status,
    ).toBe(409);
  });
  test('installation approval cannot widen an Owner policy, and obsolete requests can be declined', async () => {
    const h = setup();
    const request = await data(await h.propose());
    await h.service.setPolicy(
      'project-original',
      { mode: 'selected', sources: [] },
      1,
      async () => {},
    );
    expect((await h.propose()).status).toBe(403);
    h.setRole('operator');
    expect(
      (
        await h.request(`/requests/${request.id}/approve`, {
          expectedActor: 'operator',
        })
      ).status,
    ).toBe(403);
    expect(h.service.policy('project-original').sources).toEqual([]);
    h.replaceProject();
    expect(
      (
        await h.request(`/requests/${request.id}/decline`, {
          expectedActor: 'operator',
        })
      ).status,
    ).toBe(200);
    expect(h.service.requests()[0]?.status).toBe('declined');
  });
  test('sources needing setup stay pending until setup completes after restart', async () => {
    const h = setup();
    const request = await data(await h.propose());
    h.setRole('operator');
    h.install.mockImplementationOnce(async () => {
      h.source.installed = true;
    });
    expect(
      await data(
        await h.request(`/requests/${request.id}/approve`, {
          expectedActor: 'operator',
        }),
      ),
    ).toMatchObject({ status: 'setting-up' });
    expect(new ToolLibraryService(h.home).requests()[0]?.status).toBe(
      'setting-up',
    );
    h.source.enabled = true;
    expect(
      await data(
        await h.request(`/requests/${request.id}/complete`, {
          expectedActor: 'operator',
        }),
      ),
    ).toMatchObject({ status: 'available' });
  });
  test('Project policy caps agent selections and caller input cannot create Station configuration', async () => {
    const h = setup();
    h.source.installed = true;
    h.source.enabled = true;
    await h.service.setPolicy(
      'project-original',
      { mode: 'selected', sources: [] },
      1,
      async () => {},
    );
    const body = {
      expectedActor: 'alice',
      projectId: 'project-original',
      draft: {
        name: 'Analyst',
        prompt: 'Read reports',
        engineId: 'claude',
        tools: { mcpServers: ['reports'], available: ['reports_read'] },
      },
    };
    expect((await h.request('/projects/design/agents', body)).status).toBe(403);
    await h.service.setPolicy(
      'project-original',
      { mode: 'all', sources: [] },
      2,
      async () => {},
    );
    const created = await data(
      await h.request('/projects/design/agents', body),
    );
    expect(h.service.agentBinding(created.slug)).toEqual({
      projectId: 'project-original',
      projectSlug: 'design',
    });
    expect(h.stored.get(created.slug)?.project).toBe('design');
    expect(
      (
        await h.request('/projects/design/agents', {
          ...body,
          draft: { ...body.draft, command: 'sh' },
        })
      ).status,
    ).toBe(400);
    expect(
      (await h.request('/projects/design/agents/station', body, 'PUT')).status,
    ).toBe(403);
    h.replaceProject();
    expect(
      (
        await h.request(
          `/projects/design/agents/${created.slug}`,
          { ...body, projectId: 'replacement' },
          'PUT',
        )
      ).status,
    ).toBe(403);
  });
  test('Project policy revocation blocks a granted tool on the actual pre-tool decision path', async () => {
    const h = setup();
    const spec: AgentSpec = {
      name: 'Global analyst',
      prompt: '',
      tools: { mcpServers: ['reports'] },
    };
    const evaluate = createStagedPreToolPolicyEvaluator({
      spec,
      toolNameMapping: new Map(),
      isGranted: () => true,
      projectToolPolicy: () =>
        h.service.assertAgent('global', spec, 'project-original'),
      logger: { info() {}, warn() {} },
    });
    const tool = {
      toolName: 'reports_read',
      toolCallId: 'read-one',
      toolArgs: {},
    };
    expect(
      await evaluate(tool, { agentSlug: 'global' }, { interaction: 'managed' }),
    ).toEqual({ behavior: 'allow', toolGrant: true });
    await h.service.setPolicy(
      'project-original',
      { mode: 'selected', sources: [] },
      1,
      async () => {},
    );
    expect(
      await evaluate(tool, { agentSlug: 'global' }, { interaction: 'managed' }),
    ).toMatchObject({ behavior: 'deny' });
    expect(() =>
      h.service.assertAgent(
        'station',
        {
          name: 'Station',
          prompt: '',
          tools: { mcpServers: ['station-control'] },
        },
        'project-original',
      ),
    ).not.toThrow();
  });
  test('a permitted plugin admits its actual servers without changing Owner policy and respects later withdrawal', async () => {
    const h = setup();
    const request = await h.service.request(
      {
        projectId: 'project-original',
        projectSlug: 'design',
        projectName: 'Design',
        requesterId: 'alice',
        requesterName: 'Alice',
        sourceId: 'reports-plugin',
        sourceKind: 'plugin',
        sourceName: 'Reports plugin',
        registryId: 'team',
      },
      async () => {},
    );
    await h.service.setPolicy(
      'project-original',
      { mode: 'selected', sources: ['reports-plugin'] },
      1,
      async () => {},
    );
    const source: ToolLibrarySource = {
      ...h.source,
      id: 'reports-plugin',
      kind: 'plugin',
      installed: true,
      enabled: true,
      serverIds: ['reports'],
    };
    await h.service.admitRequest(request.id, source, async () => {});
    expect(h.service.allows('project-original', 'reports')).toBe(true);
    expect(h.service.policy('project-original').sources).toEqual([
      'reports-plugin',
    ]);
    await h.service.setShared('reports-plugin', false, async () => {});
    expect(h.service.allows('project-original', 'reports')).toBe(false);
    await expect(
      h.service.admitRequest(request.id, source, async () => {}),
    ).rejects.toThrow('no longer shared');
  });
  test('revoked policy rejects both explicit and inherited tools on the execution path', async () => {
    const h = setup();
    await h.service.bindAgent(
      'analyst',
      'project-original',
      'design',
      async () => {},
    );
    const spec: AgentSpec = {
      name: 'Analyst',
      prompt: '',
      project: 'design',
      tools: { mcpServers: ['reports'] },
    };
    expect(() =>
      h.service.assertAgent('analyst', spec, 'project-original'),
    ).not.toThrow();
    await h.service.setPolicy(
      'project-original',
      { mode: 'selected', sources: [] },
      1,
      async () => {},
    );
    for (const slug of ['analyst', 'existing-agent']) {
      expect(() =>
        h.service.assertAgent(slug, spec, 'project-original'),
      ).toThrow("doesn't allow");
    }
    expect(() =>
      h.service.assertAgent(
        'analyst',
        { ...spec, tools: { mcpServers: [] } },
        'project-original',
        ['reports'],
      ),
    ).toThrow("doesn't allow");
    expect(() => h.service.assertAgent('analyst', spec, 'replacement')).toThrow(
      "This agent's project changed. Open the agent again.",
    );
  });
  test('a listed built-in station-browser does not refuse a Project Agent; a catalog integration reusing the id is still checked (#6087)', async () => {
    const h = setup();
    await h.service.bindAgent(
      'drops',
      'project-original',
      'design',
      async () => {},
    );
    await h.service.setPolicy(
      'project-original',
      { mode: 'selected', sources: ['reports'] },
      1,
      async () => {},
    );
    const spec: AgentSpec = {
      name: 'Drops',
      prompt: '',
      project: 'design',
      tools: { mcpServers: ['reports', 'station-browser'] },
    };
    // Bound and unbound Agents alike: the entry names the built-in.
    for (const slug of ['drops', 'global'])
      expect(() =>
        h.service.assertAgent(
          slug,
          slug === 'global' ? { ...spec, project: undefined } : spec,
          'project-original',
        ),
      ).not.toThrow();
    // A source the Project does not allow is still refused beside it.
    expect(() =>
      h.service.assertAgent(
        'drops',
        { ...spec, tools: { mcpServers: ['station-browser', 'notes'] } },
        'project-original',
      ),
    ).toThrow("doesn't allow notes");

    // A stored catalog integration under the id (written before the id was
    // reserved) is a tool server like any other, so the policy applies.
    mkdirSync(join(h.home, 'integrations', 'station-browser'), {
      recursive: true,
    });
    writeFileSync(
      join(h.home, 'integrations', 'station-browser', 'integration.json'),
      JSON.stringify({ id: 'station-browser', kind: 'mcp', command: 'x' }),
    );
    expect(() =>
      h.service.assertAgent('drops', spec, 'project-original'),
    ).toThrow("doesn't allow station-browser");
    expect(() =>
      h.service.assertAgent(
        'drops',
        { ...spec, tools: { mcpServers: ['reports'] } },
        'project-original',
        ['station-browser'],
      ),
    ).toThrow("doesn't allow station-browser");
  });
});

test.each([
  ['claude', 'streamable-http'],
  ['codex', 'streamable-http'],
  ['claude', 'stdio'],
  ['codex', 'stdio'],
  ['acp', 'streamable-http'],
])(
  'Project Agent save applies the runtime personal-account guard for %s with %s',
  async (engine, transport) => {
    const h = setup();
    h.source.installed = true;
    h.source.enabled = true;
    h.source.personalAccount = true;
    const configLoader = new ConfigLoader({ projectHomeDir: h.home });
    const definition = {
      id: 'reports',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://oauth.example/mcp',
    } as const;
    await configLoader.saveIntegration('reports', definition);
    let current = await configLoader.integrationInstanceId('reports');
    const runtime = runtimeToolLibraryDependencies(
      {
        configLoader,
        projectService: { getProject: () => ({ id: 'project-original' }) },
        mcpService: {
          listIntegrations: async () => [
            {
              id: 'reports',
              kind: 'mcp',
              transport,
              endpoint: 'https://oauth.example/mcp',
              credentialOwnership: { owner: 'principal' },
            },
          ],
          getIntegration: async (id: string) => ({
            id,
            kind: 'mcp',
            transport,
          }),
          getMCPToolCatalog: () => [],
        },
        connectionService: {
          listRuntimeConnections: async (options?: {
            includePrerequisites?: boolean;
          }) => {
            // Which engines there are needs no check of any of them: this
            // list is read every few seconds.
            expect(options?.includePrerequisites).toBe(false);
            return [{ id: engine, type: engine, enabled: true }];
          },
        },
        agentService: {
          listAgents: async () =>
            [...h.stored].map(([slug, spec]) => ({ slug, ...spec })),
          createAgent: async (spec: AgentSpec & { slug: string }) => {
            h.stored.set(spec.slug, spec);
          },
        },
      } as never,
      () => {
        throw new Error('This fixture must use its declared route actor');
      },
    );
    const app = createToolLibraryRoutes({
      service: h.service,
      actor: h.actor,
      withinProject: async (_c, _actor, fn) => fn(),
      sources: async () => [h.source],
      install: async () => {
        throw new Error('The source is already installed');
      },
      listAgents: async () => [],
      getAgent: async () => {
        throw new Error('No existing agent is read');
      },
      saveAgent: runtime.saveAgent,
      changed: async () => {},
    });
    const save = (toolIntent = {}) =>
      app.request('/projects/design/agents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedActor: 'alice',
          projectId: 'project-original',
          draft: {
            name: 'OAuth reader',
            prompt: 'Read reports',
            engineId: engine,
            tools: { mcpServers: ['reports'] },
            ...toolIntent,
          },
        }),
      });
    expect((await runtime.engines?.())?.map((row) => row.id)).toEqual([
      'station',
      engine,
    ]);
    const response = await save();
    expect(response.status, await response.clone().text()).toBe(
      engine === 'acp' || transport === 'stdio' ? 409 : 200,
    );
    if (engine === 'acp' || transport === 'stdio')
      expect(h.stored.size).toBe(0);
    else
      expect([...h.stored.values()][0]).toMatchObject({
        project: 'design',
        execution: { agentConnectionId: engine },
        tools: { mcpServers: ['reports'] },
      });
    if (engine !== 'claude' || transport !== 'streamable-http') return;
    const tools = { mcpServers: ['reports'], autoApprove: ['mcp/reports/*'] };
    expect((await save({ tools })).status).toBe(409);
    expect(h.stored.size).toBe(1);
    const confirmed = await save({
      tools,
      sourceConsent: { reports: current },
    });
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    const slug = (await data(confirmed)).slug;
    const spec = h.stored.get(slug)!;
    expect(spec.tools?.mcpServerInstances).toEqual({ reports: current });
    const resolve = createSessionAgentResolver({
      loadAgentSpec: async () => spec,
      resolveToolServer: async () => definition,
      resolveSkillDir: async () => null,
      toolServerInstanceId: () => current,
    });
    const input = {
      provider: 'claude' as const,
      threadId: slug,
      metadata: { agentSlug: slug },
    };
    const { agent } = await resolve(input);
    const evaluate = createStagedPreToolPolicyEvaluator({
      spec,
      toolNameMapping: new Map(),
      isGranted: ({ toolName }) =>
        isAutoApprovedExternalTool(
          toolName,
          agent?.autoApprove,
          agent?.toolServers,
          'authentic',
        ),
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    await expect(
      evaluate(
        { toolName: 'mcp__reports__future', toolCallId: 'tool', toolArgs: {} },
        { agentSlug: slug, conversationId: slug },
        { interaction: 'external' },
      ),
    ).resolves.toMatchObject({ behavior: 'allow', toolGrant: true });
    await configLoader.deleteIntegration('reports');
    await configLoader.saveIntegration('reports', definition);
    current = await configLoader.integrationInstanceId('reports');
    await expect(resolve(input)).rejects.toThrow('The tool server changed.');
  },
);

test('Give it to agents keeps independent Project outcomes and prompts on the first ordinary call', async () => {
  const h = setup();
  const loader = new ConfigLoader({ projectHomeDir: h.home });
  const source = {
    id: 'reports',
    kind: 'mcp',
    transport: 'streamable-http',
    endpoint: 'https://reports-fixture.example/mcp',
    enabled: true,
  } as const;
  await loader.saveIntegration(source.id, source);
  const instanceId = await loader.integrationInstanceId(source.id);
  const candidates = [
    { slug: 'allowed', project: 'design' },
    { slug: 'outside', project: 'finance' },
    { slug: 'unshared', project: 'restricted' },
    {
      slug: 'engine-controlled',
      project: 'design',
      engine: engineConnectionId('fixture-engine'),
    },
  ];
  for (const slug of ['design', 'finance', 'restricted']) {
    const directory = join(h.home, 'projects', slug);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'project.json'),
      JSON.stringify({
        id: `project-${slug}`,
        slug,
        name: slug,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
    );
  }
  for (const candidate of candidates) {
    await loader.saveAgent(candidate.slug, {
      name: candidate.slug,
      prompt: 'Fixture instructions',
      project: candidate.project,
      ...(candidate.engine && {
        execution: { agentConnectionId: candidate.engine },
      }),
      tools: {
        mcpServers: [],
        autoApprove: ['mcp/reports/read', 'other_write', 'reports_*'],
        unattendedAutoApprove: ['mcp/reports/*'],
      },
    });
    await h.service.bindAgent(
      candidate.slug,
      `project-${candidate.project}`,
      candidate.project,
      async () => {},
    );
  }
  await h.service.setPolicy(
    'project-restricted',
    { mode: 'selected', sources: [] },
    1,
    async () => {},
  );

  const runtime = runtimeToolLibraryDependencies(
    {
      configLoader: loader,
      agentService: {
        getAgent: async (slug: string) => {
          const observed = await loader.loadAgent(slug);
          if (slug === 'allowed')
            await loader.updateAgent(slug, {
              description: 'Concurrent detail',
            });
          return observed;
        },
      },
      mcpService: {
        getIntegration: (id: string) => loader.loadIntegration(id),
      },
      connectionService: {
        listRuntimeConnections: async () => [
          { id: 'fixture-engine', type: 'codex', enabled: true },
        ],
      },
    } as never,
    () => {
      throw new Error('This fixture uses the route actor');
    },
  );
  let allowedFailure: unknown;
  const attach = runtime.attachSource;
  if (!attach) throw new Error('Expected the runtime attachment handler');
  const app = createToolLibraryRoutes({
    ...runtime,
    attachSource: async (...args) => {
      try {
        return await attach(...args);
      } catch (error) {
        if (args[0] === 'allowed') allowedFailure = error;
        throw error;
      }
    },
    revalidate: undefined,
    actor: async (c, slug) => {
      const actor = await h.actor(c, slug);
      return {
        ...actor,
        project: slug ? { slug, id: `project-${slug}`, name: slug } : undefined,
        canManageAgents: slug !== 'finance',
      };
    },
    withinProject: async (_c, _actor, operation) => operation(),
  });
  const response = await app.request('/attachments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      expectedActor: 'alice',
      source: { id: source.id, instanceId },
      agents: candidates.map(({ slug, project }) => ({
        slug,
        project: { slug: project, id: `project-${project}` },
      })),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(allowedFailure).toBeUndefined();
  expect(await data(response)).toMatchObject([
    { agent: 'allowed', outcome: 'attached' },
    {
      agent: 'outside',
      outcome: 'refused',
      reason: 'This agent is outside your writable projects.',
    },
    {
      agent: 'unshared',
      outcome: 'refused',
      reason: "This project doesn't allow reports.",
    },
    {
      agent: 'engine-controlled',
      outcome: 'refused',
      reason: 'This engine cannot deliver this tool server with Ask me first.',
    },
  ]);
  for (const denied of ['outside', 'unshared', 'engine-controlled']) {
    expect((await loader.loadAgent(denied)).tools).toMatchObject({
      mcpServers: [],
      autoApprove: ['mcp/reports/read', 'other_write', 'reports_*'],
    });
  }
  const spec = await loader.loadAgent('allowed');
  expect(spec.description).toBe('Concurrent detail');
  expect(spec.tools).toMatchObject({
    mcpServers: ['reports'],
    mcpServerInstances: { reports: instanceId },
    autoApprove: ['other_write'],
    askBeforeUse: ['mcp/reports/*'],
    unattendedAutoApprove: [],
  });
  const evaluate = createStagedPreToolPolicyEvaluator({
    spec,
    toolNameMapping: new Map(),
    isGranted: () => true,
    logger: { info() {}, warn() {} },
  });
  await expect(
    evaluate(
      { toolName: 'mcp__reports__read', toolCallId: 'first', toolArgs: {} },
      { agentSlug: 'allowed' },
      { interaction: 'external' },
    ),
  ).resolves.toEqual({ behavior: 'ask', required: true });

  const toolName = 'reports_read';
  const toolNameMapping = new Map([
    [
      toolName,
      {
        original: toolName,
        normalized: toolName,
        server: 'reports',
        tool: 'read',
        provenance: createMCPToolProvenanceGeneration().mint({
          serverId: 'reports',
          originalToolName: 'read',
          runtimeName: toolName,
          integrationId: 'reports',
        }),
      },
    ],
  ]);
  const logger = { info: vi.fn(), warn: vi.fn() };
  const session = 'fixture-conversation';
  const bus = new EventBus();
  const capture = vi.fn();
  const unsubscribe = bus.subscribe(capture);
  const registry = new ApprovalRegistry(logger, { eventBus: bus });
  const stream = new InjectableStream();
  const inject = vi.spyOn(stream, 'inject');
  const hooks = createAgentHooks({
    spec,
    appConfig: await loader.loadAppConfig(),
    configLoader: loader,
    agentFixedTokens: new Map(),
    memoryAdapters: new Map(),
    toolNameMapping,
    logger,
  });
  const ask = createElicitationCallback(
    spec,
    toolNameMapping,
    registry,
    stream,
    logger,
    () => session,
  );
  hooks.registerApprovalRequester(
    session,
    async (tool) => (await ask({ type: 'tool-approval', ...tool })) === true,
  );
  try {
    const pending = hooks.beforeToolCall!(
      { toolName, toolCallId: 'first', toolArgs: {} },
      { agentSlug: 'allowed', conversationId: session },
    );
    await vi.waitFor(() =>
      expect(capture).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'approval:opened',
          data: expect.objectContaining({ conversationId: session, toolName }),
        }),
      ),
    );
    const opened = capture.mock.calls.find(
      ([event]) => event.event === 'approval:opened',
    )?.[0];
    expect(opened?.data.approvalId).toEqual(expect.any(String));
    expect(inject).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tool-approval-request',
        approvalId: opened.data.approvalId,
      }),
    );
    expect(registry.isPendingForSession(opened.data.approvalId, session)).toBe(
      true,
    );
    expect(registry.resolveAuthorized(opened.data.approvalId, false)).toBe(
      true,
    );
    await expect(pending).resolves.toMatchObject({ allowed: false });
  } finally {
    registry.cancelAll();
    unsubscribe();
  }
});
