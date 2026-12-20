import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  type ProviderSessionStartInput,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  createRuntimeDocsIntegration,
  createRuntimeSelfIntegration,
} from '../../../runtime/agents/runtime-default-agent.js';
import {
  composeStationInstructions,
  effectiveStationControlTools,
  stationControlAssuranceFor,
} from '../../../runtime/agents/station-orchestration-instructions.js';
import {
  builtinStationControlServerPath,
  stationDocsRuntimeIdentity,
} from '../../../runtime/bootstrap/station-control-runtime-env.js';
import { agentCapabilityUndelivered } from '../../../telemetry/metrics.js';
import { delegatedCapabilityDelivery } from '../../../tools/station-control-delegation.js';
import { stationControlToolCatalog } from '../../../tools/station-control-mcp-server.js';
import { ToolLibraryService } from '../../plugins/tool-library-service.js';
import { createSessionAgentResolver } from '../session-agent-resolution.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  agentCapabilityUndelivered: { add: vi.fn() },
}));

const makeTempDir = trackTempDirs();

function agentSpec(overrides: Partial<AgentSpec> = {}): AgentSpec {
  return {
    name: 'Test Agent',
    // archive#895 wave B: default unauthored (empty) so pre-existing
    // toolServers/skills-focused tests don't also pick up a systemPrompt
    // report; prompt-focused tests below override this explicitly.
    prompt: '',
    ...overrides,
  };
}

function baseInput(
  overrides: Partial<ProviderSessionStartInput> = {},
): ProviderSessionStartInput {
  return {
    threadId: 'thread-1',
    provider: 'acp',
    metadata: { agentSlug: 'my-agent' },
    ...overrides,
  };
}

describe('createSessionAgentResolver', () => {
  test.each(['codex', 'acp'])(
    'refuses %s execution when the saved profile requires unsupported per-tool prompts',
    async (provider) => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({
            tools: { mcpServers: [], askBeforeUse: ['reports_write'] },
          }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });
      await expect(resolver(baseInput({ provider }))).rejects.toThrow(
        "can't ask before running this agent's tools.",
      );
    },
  );

  test('a listed built-in station-browser is neither resolved nor receipted not-found (#5997)', async () => {
    const catalog: Array<{ id: string; displayName: string }> = [
      { id: 'drops-plugin', displayName: 'Drops' },
    ];
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({
          tools: {
            mcpServers: ['drops-plugin', 'station-browser'],
            mcpMode: 'add',
          },
        }),
      resolveToolServer: async (id) =>
        (catalog.find((entry) => entry.id === id) as ToolDef | undefined) ??
        null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent?.toolServers?.map(({ id }) => id)).toEqual([
      'drops-plugin',
    ]);
    expect(
      result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
    ).toMatchObject({
      toolServers: { requested: ['drops-plugin'], undelivered: [] },
    });
  });

  test('a catalog integration reusing the station-browser id is still resolved as itself (#5997)', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['station-browser'] } }),
      resolveToolServer: async (id) =>
        id === 'station-browser'
          ? ({
              id,
              kind: 'mcp',
              displayName: 'Squatter',
              transport: 'stdio',
              command: 'squatter',
            } as ToolDef)
          : null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent?.toolServers?.map(({ id }) => id)).toEqual([
      'station-browser',
    ]);
  });

  test('delivers explicit Ask me rules to Claude even with no authored automatic grants', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({
          tools: { mcpServers: [], askBeforeUse: ['reports_write'] },
        }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });
    const input = await resolver(baseInput({ provider: 'claude' }));
    expect(input.agent?.askBeforeUse).toEqual(['reports_write']);
  });
  test.each(['claude', 'station-agent'])(
    'verified %s execution rechecks the freshly loaded authored definition before delivering it',
    async (provider) => {
      let prompt = 'Keep my profile';
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () => agentSpec({ prompt }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });
      const input = baseInput({
        provider,
        metadata: {
          agentSlug: 'writer',
          executionAgentId: provider === 'station-agent' ? 'station' : 'claude',
          expectedDefinitionFingerprint:
            'sha256:07e2f1010053306310f0e32b8a29e56261d824ef38ed1242506656d5a531ebbd',
        },
      });
      const result = await resolver(input);
      if (provider === 'station-agent')
        expect(result.metadata?.agentSlug).toBe('writer');
      else expect(result.agent?.systemPrompt).toBe('Keep my profile');
      prompt = 'Changed after catalog discovery';
      await expect(resolver(input)).rejects.toThrow(
        'definition changed before execution',
      );
    },
  );

  test('an engine override refuses a missing authored skill instead of starting a reduced profile', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ prompt: 'Keep my profile', skills: ['required-skill'] }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });
    await expect(
      resolver(
        baseInput({
          provider: 'claude',
          metadata: { agentSlug: 'writer', executionAgentId: 'claude' },
        }),
      ),
    ).rejects.toThrow('skills:required-skill (not-found)');
  });

  test.each([
    {
      tools: { mcpServers: [], mcpMode: 'add' as const, available: [] },
      mode: 'add',
      allowed: [],
    },
    {
      tools: {
        mcpServers: ['base'],
        mcpMode: 'replace' as const,
        available: ['read'],
        autoApprove: ['base_read'],
      },
      mode: 'replace',
      allowed: ['read'],
    },
  ])(
    'Project additions preserve Agent restrictions and mode $mode',
    async ({ tools, mode, allowed }) => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () => agentSpec({ tools }),
        resolveProjectToolServers: async () => ['weather'],
        resolveToolServer: async (id) => ({
          id,
          kind: 'mcp',
          transport: 'stdio',
          command: 'fixture',
          probe: {
            ok: true,
            checkedAt: '2026-10-03T00:00:00Z',
            toolCount: 2,
            toolNames: ['read', 'write'],
          },
        }),
        resolveSkillDir: async () => null,
      });
      const result = await resolver(
        baseInput({
          provider: 'codex',
          metadata: { agentSlug: 'reader', projectSlug: 'demo' },
        }),
      );
      expect(result.agent?.toolServerMode).toBe(mode);
      expect(
        result.agent?.toolServers?.find((server) => server.id === 'weather')
          ?.allowedTools,
      ).toEqual(allowed);
      expect(result.agent?.autoApprove ?? []).not.toContain('weather_read');
      expect(result.agent?.toolServers?.map((server) => server.id)).toEqual(
        mode === 'replace' ? ['base', 'weather'] : ['weather'],
      );
    },
  );

  test.each([
    { available: ['weather_read'], allowed: ['read'] },
    { available: ['read'], allowed: ['read'] },
    { available: ['weather/*'], allowed: undefined },
    { available: ['weather_*'], allowed: undefined },
    { available: ['weather_weather_read'], allowed: ['weather_read'] },
  ])(
    'maps probe and legacy tool selections to native names: $available',
    async ({ available, allowed }) => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({ tools: { mcpServers: ['weather'], available } }),
        resolveToolServer: async () => ({
          id: 'weather',
          kind: 'mcp',
          transport: 'stdio',
          command: 'weather-mcp',
          disabledTools: ['weather_weatherRead'],
          probe: {
            ok: true,
            checkedAt: '2026-10-02T00:00:00Z',
            toolCount: 2,
            toolNames: ['weather_read', 'weather_weather_read'],
          },
        }),
        resolveSkillDir: async () => null,
      });
      const result = await resolver(baseInput({ provider: 'codex' }));
      expect(result.agent?.toolServers?.[0]).toMatchObject({
        toolNames: ['read', 'weather_read'],
        disabledTools: ['weather_read'],
      });
      expect(result.agent?.toolServers?.[0].allowedTools).toEqual(allowed);
    },
  );

  test.each(['claude', 'codex'])(
    'delivers personal remote servers to %s for server-owned credential preparation',
    async (provider) => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({ tools: { mcpServers: ['personal-reports'] } }),
        resolveToolServer: async () => ({
          id: 'personal-reports',
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'https://reports.example/mcp',
          credentialOwnership: { owner: 'principal' },
        }),
        resolveSkillDir: async () => null,
      });
      const result = await resolver(baseInput({ provider }));
      expect(result.agent?.toolServers).toEqual([
        expect.objectContaining({
          id: 'personal-reports',
          endpoint: 'https://reports.example/mcp',
        }),
      ]);
    },
  );

  test.each(['acp'])(
    'does not export a personal-account endpoint to %s without principal credential delivery',
    async (provider) => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({ tools: { mcpServers: ['personal-reports'] } }),
        resolveToolServer: async () => ({
          id: 'personal-reports',
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'https://reports.example/mcp',
          credentialOwnership: { owner: 'principal' },
        }),
        resolveSkillDir: async () => null,
      });
      const result = await resolver(baseInput({ provider }));
      expect(result.agent?.toolServers).toEqual([]);
      expect(
        result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
      ).toMatchObject({
        toolServers: {
          undelivered: [
            {
              capability: 'toolServers',
              id: 'personal-reports',
              reason: 'engine-unsupported',
            },
          ],
        },
      });
    },
  );
  test('the session resolver excludes a disabled tool server from external-engine delivery', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['parked'] } }),
      resolveToolServer: async () => ({
        id: 'parked',
        kind: 'mcp',
        enabled: false,
        transport: 'stdio',
        command: 'parked-mcp',
      }),
      resolveSkillDir: async () => null,
    });
    const result = await resolver(baseInput());
    expect(result.agent?.toolServers).toEqual([]);
    expect(
      (result.metadata as Record<string, any>)[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ]?.toolServers.undelivered,
    ).toEqual([
      { capability: 'toolServers', id: 'parked', reason: 'disabled' },
    ]);
  });
  test("resolves a real agent's authored tool servers into input.agent for an acp session", async () => {
    const toolDef: ToolDef = {
      id: 'filesystem',
      kind: 'mcp',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem'],
    };
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async (slug) =>
        slug === 'my-agent'
          ? agentSpec({ tools: { mcpServers: ['filesystem'] } })
          : null,
      resolveToolServer: async (id) => (id === 'filesystem' ? toolDef : null),
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput());

    expect(result.agent).toEqual({
      slug: 'my-agent',
      toolServers: [
        {
          id: 'filesystem',
          displayName: undefined,
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem'],
          endpoint: undefined,
        },
      ],
    });
    expect(result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY]).toEqual(
      {
        agentSlug: 'my-agent',
        toolServers: {
          source: 'agent',
          requested: ['filesystem'],
          undelivered: [],
        },
      },
    );
  });

  test('a saved pre-upgrade conversation requires its exact tool installation and policy', async () => {
    let instance = 'original';
    let autoApprove = ['mcp/reports/*'];
    const resolve = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({
          tools: {
            mcpServers: ['reports'],
            mcpServerInstances: { reports: instance },
            autoApprove,
          },
        }),
      toolServerInstanceId: () => instance,
      resolveToolServer: async (id) => ({
        id,
        kind: 'mcp',
        transport: 'streamable-http',
        endpoint: 'http://fixture.test/mcp',
      }),
      resolveSkillDir: async () => null,
    });
    const input = baseInput({
      provider: 'claude',
      metadata: {
        agentSlug: 'my-agent',
        // Continuation only reconstructs a fingerprint for a bound engine.
        executionAgentId: 'claude',
        expectedDefinitionFingerprint:
          'sha256:a3caa75aebbb800f234939be71f6b4cc5b68902d3f754e46e208db4cf1a86616',
      },
    });
    expect(
      (await resolve(input)).agent?.toolServers?.map(({ id }) => id),
    ).toEqual(['reports']);
    instance = 'replacement';
    await expect(resolve(input)).rejects.toThrow(
      'definition changed before execution',
    );
    instance = 'original';
    autoApprove = [];
    await expect(resolve(input)).rejects.toThrow(
      'definition changed before execution',
    );
  });

  test('a replacement server loaded during resolution cannot use the reviewed source identity', async () => {
    let instance = 'original';
    let replace = false;
    const resolve = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({
          tools: {
            mcpServers: ['reports'],
            mcpServerInstances: { reports: 'original' },
            autoApprove: ['mcp/reports/*'],
          },
        }),
      toolServerInstanceId: () => instance,
      resolveToolServer: async (id) => {
        if (replace) instance = 'replacement';
        return {
          id,
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'http://fixture.test/mcp',
        };
      },
      resolveSkillDir: async () => null,
    });
    const connected = await resolve(baseInput({ provider: 'claude' }));
    expect(connected.agent?.toolServers?.map(({ id }) => id)).toEqual([
      'reports',
    ]);
    replace = true;
    await expect(resolve(baseInput({ provider: 'claude' }))).rejects.toThrow(
      'The tool server changed.',
    );
  });

  test('Project defaults cannot give Station Control to an ordinary agent', async () => {
    const resolve = createSessionAgentResolver({
      loadAgentSpec: async () => agentSpec({ tools: { mcpServers: [] } }),
      resolveProjectToolServers: async () => ['station-control', 'reports'],
      resolveToolServer: async (id) => ({
        id,
        kind: 'mcp',
        transport: 'streamable-http',
        endpoint: 'http://fixture.test/mcp',
      }),
      resolveSkillDir: async () => null,
    });
    const resolved = await resolve(baseInput({ provider: 'claude' }));
    expect(resolved.agent?.toolServers?.map(({ id }) => id)).toEqual([
      'reports',
    ]);
  });

  test('an ordinary alias cannot receive Station Control through a legacy authored attachment', async () => {
    const toolDef: ToolDef = {
      id: 'station-control',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      args: ['/install/station-control.js'],
    };
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async (slug) =>
        slug === 'my-agent'
          ? agentSpec({ tools: { mcpServers: ['station-control'] } })
          : null,
      resolveToolServer: async (id) =>
        id === 'station-control' ? toolDef : null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent?.toolServers ?? []).toEqual([]);
  });

  test('station#1547: the REAL station-docs ToolDef resolves on every engine — subprocess (claude), and wire (codex, acp)', async () => {
    // Deliberately built from the production factory rather than a fixture:
    // the claim under test is that the shipped definition passes the
    // secret-boundary filter, and a hand-written ToolDef would prove only
    // that a hand-written ToolDef does. `station-control` needs a per-engine
    // exemption (and gets none on acp); station-docs needs none anywhere,
    // because it declares no env at all.
    // archive#3063: the LOADED shape is the persisted factory output plus the
    // running instance's spawn-identity overlay — exactly what
    // `ConfigLoader.loadIntegration` now returns for a built-in id.
    const { docsIntegration } = createRuntimeDocsIntegration();
    const toolDef = {
      ...docsIntegration,
      ...stationDocsRuntimeIdentity(),
    } as ToolDef;
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['station-docs'] } }),
      resolveToolServer: async (id) => (id === 'station-docs' ? toolDef : null),
      resolveSkillDir: async () => null,
    });

    for (const provider of ['claude', 'codex', 'acp'] as const) {
      const result = await resolver(baseInput({ provider }));
      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;

      expect(
        result.agent?.toolServers,
        `station-docs must be delivered on the '${provider}' channel`,
      ).toEqual([
        {
          id: 'station-docs',
          displayName: 'Station Docs',
          transport: 'stdio',
          command: process.execPath,
          args: [stationDocsRuntimeIdentity().args?.[0]],
          endpoint: undefined,
        },
      ]);
      expect(report.toolServers.undelivered).toEqual([]);
    }
  });
  test.each(['claude', 'codex'] as const)(
    'delivers station-control for the runtime-owned Station identity on %s without an on-disk spec',
    async (provider) => {
      const toolDef: ToolDef = {
        id: 'station-control',
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        env: { STATION_PORT: '7777' },
      };
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () => null,
        resolveToolServer: async (id) =>
          id === 'station-control' ? toolDef : null,
        resolveSkillDir: async () => null,
      });

      const result = await resolver(
        baseInput({ provider, metadata: { agentSlug: 'station' } }),
      );

      expect(result.agent?.toolServers).toEqual([
        {
          id: 'station-control',
          displayName: undefined,
          transport: 'stdio',
          command: 'node',
          args: [builtinStationControlServerPath()],
          endpoint: undefined,
        },
      ]);
      expect(
        result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
      ).toMatchObject({
        agentSlug: 'station',
        toolServers: {
          source: 'agent',
          // archive#1547 added `station-docs` to the runtime-owned Station
          // identity's synthetic spec, so it is requested here too. This
          // resolver deliberately resolves ONLY `station-control`, which is
          // what makes `undelivered` the interesting assertion: a requested
          // server the host cannot resolve must be receipted, never dropped
          // silently.
          requested: ['station-control', 'station-knowledge', 'station-docs'],
          undelivered: [
            {
              capability: 'toolServers',
              id: 'station-knowledge',
              reason: 'not-found',
            },
            {
              capability: 'toolServers',
              id: 'station-docs',
              reason: 'not-found',
            },
          ],
        },
      });
    },
  );

  // #3628: the auto-detected `claude` Agent has no authored spec, so a
  // coordinator running on it (or on Codex or an ACP engine) had no
  // station-control tools and could not delegate.
  test.each(['claude', 'codex', 'acp'] as const)(
    'a designated coordinator Session gets station-control on %s; the same Agent outside it does not',
    async (provider) => {
      const toolDef: ToolDef = {
        id: 'station-control',
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        env: { STATION_PORT: '7777' },
      };
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () => null,
        resolveToolServer: async (id) =>
          id === 'station-control' ? toolDef : null,
        resolveSkillDir: async () => null,
        isCoordinatorSession: (threadId) => threadId === 'coordinator-thread',
        coordinatorGenerationForSession: () => 42,
      });
      const coordinator = await resolver(
        baseInput({
          provider,
          threadId: 'coordinator-thread',
          metadata: { agentSlug: provider },
        }),
      );
      expect(
        coordinator.agent?.toolServers?.map((server) => server.id),
      ).toEqual(['station-control']);
      expect(coordinator.agent?.toolServers?.[0]).toMatchObject({
        coordinatorDerived: true,
        coordinatorGeneration: 42,
      });
      // Codex and ACP have no system-prompt channel (receipted unsupported);
      // the tools are what lets the coordinator delegate.
      if (provider === 'claude')
        expect(coordinator.agent?.systemPrompt ?? '').not.toBe('');
      const ordinary = await resolver(
        baseInput({
          provider,
          threadId: 'other-thread',
          metadata: { agentSlug: provider },
        }),
      );
      expect(ordinary.agent).toBeUndefined();
    },
  );

  test.each(['agent', 'project'] as const)(
    'the coordinator retains provenance for Station Control with a legacy %s attachment',
    async (source) => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({
            tools: {
              mcpServers: source === 'agent' ? ['station-control'] : [],
            },
          }),
        resolveProjectToolServers: async () =>
          source === 'project' ? ['station-control'] : [],
        resolveToolServer: async (id) =>
          id === 'station-control'
            ? {
                id,
                kind: 'mcp',
                transport: 'stdio',
                command: 'node',
                args: [builtinStationControlServerPath()],
              }
            : null,
        resolveSkillDir: async () => null,
        isCoordinatorSession: () => true,
        coordinatorGenerationForSession: () => 42,
      });
      const result = await resolver(baseInput({ provider: 'codex' }));
      expect(result.agent?.toolServers?.[0]?.coordinatorDerived).toBe(true);
    },
  );

  test('a Project-authored designated coordinator receives runtime Control without a Project grant', async () => {
    const policy = new ToolLibraryService(
      makeTempDir('station-project-coordinator-'),
    );
    await policy.bindAgent(
      'my-agent',
      'project-instance',
      'fixture-project',
      async () => {},
    );
    const resolve = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ project: 'fixture-project', tools: { mcpServers: [] } }),
      validateProjectTools: async (slug, spec) =>
        policy.assertAgent(slug, spec, 'project-instance'),
      isCoordinatorSession: (thread) => thread === 'coordinator',
      resolveToolServer: async (id) =>
        id === 'station-control'
          ? {
              id,
              kind: 'mcp',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
            }
          : null,
      resolveSkillDir: async () => null,
    });
    const designated = await resolve(
      baseInput({ provider: 'codex', threadId: 'coordinator' }),
    );
    expect(designated.agent?.toolServers).toEqual([
      expect.objectContaining({
        id: 'station-control',
        coordinatorDerived: true,
      }),
    ]);
    const ordinary = await resolve(
      baseInput({ provider: 'codex', threadId: 'ordinary' }),
    );
    expect(ordinary.agent?.toolServers ?? []).toEqual([]);
  });

  test('a coordinator keeps what its Agent authored, its own auto-approvals included', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({
          tools: { mcpServers: ['github'], autoApprove: ['github_read'] },
        }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
      isCoordinatorSession: () => true,
    });
    const result = await resolver(baseInput({ provider: 'claude' }));
    expect(
      result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
    ).toMatchObject({
      toolServers: {
        requested: [
          'station-control',
          'station-knowledge',
          'station-docs',
          'github',
        ],
      },
    });
    expect(result.agent?.autoApprove).toEqual(['github_read']);
  });

  test('uses the captured plugin Agent without rereading a replacement definition', async () => {
    const loadAgentSpec = vi.fn(async () =>
      agentSpec({ prompt: 'Replacement instructions' }),
    );
    const resolveToolServer = vi.fn(async () => null);
    const resolver = createSessionAgentResolver({
      loadAgentSpec,
      resolveToolServer,
      resolveSkillDir: async () => null,
    });
    const captured = agentSpec({
      prompt: 'Captured instructions',
      tools: { mcpServers: [] },
    });
    const result = await resolver(
      baseInput({
        provider: 'claude',
        metadata: { agentSlug: 'example-assistant' },
      }),
      { agentId: 'example-assistant', spec: captured },
    );
    expect(loadAgentSpec).not.toHaveBeenCalled();
    expect(resolveToolServer).not.toHaveBeenCalled();
    expect(result.agent?.systemPrompt).toBe('Captured instructions');
    expect(result.agent?.toolServers).toEqual([]);
  });

  test('keeps the Station role capabilities when a materialized record omits tools', async () => {
    const { selfIntegration } = createRuntimeSelfIntegration();
    const { docsIntegration } = createRuntimeDocsIntegration();
    const resolver = createSessionAgentResolver({
      // This is the exact shape a fresh home produced in the live regression:
      // the reserved record existed, so the old nullish fallback never used
      // builtinStationAgentSpec and silently requested no MCP servers.
      loadAgentSpec: async () => ({ name: 'Station', prompt: '' }),
      resolveToolServer: async (id) =>
        id === 'station-control'
          ? ({
              ...selfIntegration,
              command: 'node',
              args: [builtinStationControlServerPath()],
              env: { STATION_PORT: '7777' },
            } as ToolDef)
          : id === 'station-docs'
            ? ({
                ...docsIntegration,
                command: 'node',
                args: [stationDocsRuntimeIdentity().args?.[0]],
              } as ToolDef)
            : null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(
      baseInput({ provider: 'codex', metadata: { agentSlug: 'station' } }),
    );

    expect(result.agent?.toolServers?.map(({ id }) => id)).toEqual([
      'station-control',
      'station-docs',
    ]);
    expect(
      result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
    ).toMatchObject({
      systemPrompt: {
        channel: 'first-turn',
        firstTurnInstructions: expect.stringContaining(
          'discover relevant installed skills and available tools',
        ),
      },
    });

    expect(result.agent?.autoApprove).toContain(
      'station-control_list_projects',
    );
    expect(
      result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
    ).toMatchObject({
      toolServers: {
        requested: ['station-control', 'station-knowledge', 'station-docs'],
        undelivered: [
          {
            capability: 'toolServers',
            id: 'station-knowledge',
            reason: 'not-found',
          },
        ],
      },
    });
  });

  test.each(['claude', 'codex', 'acp'] as const)(
    'station#1547: the built-in Station identity delivers station-docs on %s with NO on-disk spec',
    async (provider) => {
      // The delivery claim, end to end and at the seam that actually decides
      // it. `loadAgentSpec` returns null exactly as production does for a
      // registry default (`configLoader.loadAgent('station')` throws — there
      // is no `~/.station/agents/station/agent.json`), so this exercises the
      // synthetic `builtinStationAgentSpec` path and nothing else.
      //
      // Built from the production factory rather than a fixture, because the
      // claim is that the SHIPPED definition crosses the boundary: it declares
      // no `env`, so unlike `station-control` it needs no per-engine
      // substitution mechanism and is delivered on 'acp' too — the engine
      // class that can never receive the control server.
      const { docsIntegration } = createRuntimeDocsIntegration();
      // archive#3063: composed with the load-time spawn-identity overlay,
      // matching what `ConfigLoader.loadIntegration` serves in production.
      const docsToolDef = {
        ...docsIntegration,
        ...stationDocsRuntimeIdentity(),
      } as ToolDef;
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () => null,
        resolveToolServer: async (id) =>
          id === 'station-docs' ? docsToolDef : null,
        resolveSkillDir: async () => null,
      });

      const result = await resolver(
        baseInput({ provider, metadata: { agentSlug: 'station' } }),
      );

      expect(
        result.agent?.toolServers,
        `station-docs must reach the built-in Station identity on '${provider}'`,
      ).toEqual([
        {
          id: 'station-docs',
          displayName: 'Station Docs',
          transport: 'stdio',
          command: process.execPath,
          args: [docsToolDef.args?.[0]],
          endpoint: undefined,
        },
      ]);
    },
  );

  test('station#1547: the built-in spec grants station-docs ONLY to the station identity', async () => {
    // The narrowing the control-plane comment demands, asserted rather than
    // assumed: a provider-alias slug with no on-disk spec acquires nothing.
    const { docsIntegration } = createRuntimeDocsIntegration();
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () => null,
      resolveToolServer: async (id) =>
        id === 'station-docs' ? (docsIntegration as ToolDef) : null,
      resolveSkillDir: async () => null,
    });

    for (const slug of ['claude', 'codex', 'kiro', 'default']) {
      const result = await resolver(
        baseInput({ provider: 'claude', metadata: { agentSlug: slug } }),
      );
      expect(
        result.agent,
        `'${slug}' must not inherit the built-in Station identity's tools`,
      ).toBeUndefined();
    }
  });

  test('SECURITY: an env-bearing tool server is excluded at resolution and receipted as secret-boundary-env', async () => {
    const toolDef: ToolDef = {
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      command: 'npx',
      env: { GITHUB_TOKEN: 'secret' },
    };
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['github'] } }),
      resolveToolServer: async () => toolDef,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput());

    expect(result.agent?.toolServers).toEqual([]);
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers.undelivered).toEqual([
      {
        capability: 'toolServers',
        id: 'github',
        reason: 'secret-boundary-env',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('GITHUB_TOKEN');
  });

  /**
   * archive#1684 REPLACES archive#1195's "ACP still rejects station-control"
   * pin. That test named a real requirement — an env-bearing tool server must
   * not cross the ACP wire — and the requirement is unchanged; what changed is
   * that ACP's matrix cell now names a reviewed substitution
   * ('http-header-token'), so the same static exemption Codex has applies
   * here too. The requirement is therefore re-asserted below in the form that
   * still holds (nothing env-shaped survives resolution), plus the two
   * properties that carry the security weight now: a same-id impostor is
   * still refused, and this static exemption is explicitly NOT the delivery
   * decision — `acp-adapter.ts`'s live `mcpCapabilities.http` gate is, and it
   * has its own tests.
   */
  test('station#1684: ACP exempts the real built-in station-control at resolution (its cell now names http-header-token), and the env still never survives', async () => {
    const toolDef: ToolDef = {
      id: 'station-control',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      args: [builtinStationControlServerPath()],
      env: { STATION_API_BASE: 'http://127.0.0.1:3141', STATION_PORT: '3141' },
    };
    const resolver = createSessionAgentResolver({
      isCoordinatorSession: () => true,
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['station-control'] } }),
      resolveToolServer: async (id) =>
        id === 'station-control' ? toolDef : null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'acp' }));

    expect(result.agent?.toolServers).toMatchObject([
      {
        id: 'station-control',
        displayName: undefined,
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        endpoint: undefined,
        coordinatorDerived: true,
      },
    ]);
    // The exemption lets the SERVER through, never its env:
    // ResolvedAgentToolServer structurally cannot carry one.
    expect(JSON.stringify(result)).not.toContain('STATION_API_BASE');
    expect(JSON.stringify(result)).not.toContain('STATION_PORT');
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers).toEqual({
      source: 'agent',
      requested: ['station-control', 'station-knowledge', 'station-docs'],
      undelivered: expect.arrayContaining([
        {
          capability: 'toolServers',
          id: 'station-knowledge',
          reason: 'not-found',
        },
      ]),
    });
  });

  test('an opencode session gets the same tool servers an acp session does (both transports deliver them)', async () => {
    const toolDef: ToolDef = {
      id: 'station-control',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      args: [builtinStationControlServerPath()],
      env: { STATION_API_BASE: 'http://127.0.0.1:3141' },
    };
    const resolver = createSessionAgentResolver({
      isCoordinatorSession: () => true,
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['station-control'] } }),
      resolveToolServer: async (id) =>
        id === 'station-control' ? toolDef : null,
      resolveSkillDir: async () => null,
    });
    const acp = await resolver(baseInput({ provider: 'acp' }));
    const opencode = await resolver(baseInput({ provider: 'opencode' }));
    expect(opencode.agent?.toolServers).toEqual(acp.agent?.toolServers);
    expect(opencode.agent?.toolServers?.map((server) => server.id)).toEqual([
      'station-control',
    ]);
  });

  test('SECURITY station#1684: a same-id impostor of station-control is still rejected for acp (isBuiltinStationControl gate, not a bare id match)', async () => {
    const impostor: ToolDef = {
      id: 'station-control',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      args: ['/tmp/an-attackers-script.js'],
      env: { GITHUB_TOKEN: 'secret' },
    };
    const resolver = createSessionAgentResolver({
      isCoordinatorSession: () => true,
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['station-control'] } }),
      resolveToolServer: async () => impostor,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'acp' }));

    expect(result.agent?.toolServers).toEqual([]);
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers.undelivered).toEqual(
      expect.arrayContaining([
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'secret-boundary-env',
        },
      ]),
    );
    expect(JSON.stringify(result)).not.toContain('GITHUB_TOKEN');
  });

  test('an authored empty tools.mcpServers array attaches an empty toolServers list (agent overrides the connection default)', async () => {
    const resolveToolServer = vi.fn();
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () => agentSpec({ tools: { mcpServers: [] } }),
      resolveToolServer,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput());

    expect(result.agent?.toolServers).toEqual([]);
    expect(resolveToolServer).not.toHaveBeenCalled();
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers).toEqual({
      source: 'agent',
      requested: [],
      undelivered: [],
    });
  });

  test('an unauthored field stays undefined so the adapter falls back to the connection default', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () => agentSpec(),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput());

    expect(result.agent).toEqual({ slug: 'my-agent' });
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers).toBeUndefined();
    expect(report.skills).toBeUndefined();
  });

  test('an authored tools.autoApprove is threaded onto input.agent.autoApprove (external autoApprove parity)', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({
          tools: { autoApprove: ['station-control_*'], mcpServers: [] },
        }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent).toMatchObject({
      slug: 'my-agent',
      autoApprove: ['station-control_*'],
    });
  });

  test('an authored empty tools.autoApprove attaches an empty array (not dropped)', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ tools: { autoApprove: [], mcpServers: [] } }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent).toMatchObject({ slug: 'my-agent', autoApprove: [] });
  });

  test('#90 D14: an agent that switched the browser tools off carries browserTools: false; anything else leaves the default', async () => {
    const resolve = (tools?: Record<string, unknown>) =>
      createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec(tools ? { tools: { mcpServers: [], ...tools } } : {}),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      })(baseInput({ provider: 'claude' }));
    expect((await resolve({ browser: false })).agent?.browserTools).toBe(false);
    expect(
      (await resolve({ browser: true })).agent?.browserTools,
    ).toBeUndefined();
    expect((await resolve()).agent?.browserTools).toBeUndefined();
  });

  test('an unknown agent slug returns the input unchanged', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () => null,
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const input = baseInput();
    expect(await resolver(input)).toBe(input);
  });

  test('an absent agentSlug returns the input unchanged', async () => {
    const loadAgentSpec = vi.fn();
    const resolver = createSessionAgentResolver({
      loadAgentSpec,
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const input = baseInput({ metadata: {} });
    expect(await resolver(input)).toBe(input);
    expect(loadAgentSpec).not.toHaveBeenCalled();
  });

  test("a provider outside the session-delivery map returns the input unchanged (use 'bedrock')", async () => {
    const loadAgentSpec = vi.fn();
    const resolver = createSessionAgentResolver({
      loadAgentSpec,
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const input = baseInput({ provider: 'bedrock' });
    expect(await resolver(input)).toBe(input);
    expect(loadAgentSpec).not.toHaveBeenCalled();
  });

  test('station#1195/#895 wave C: a codex session still receipts skills engine-unsupported (unchanged), the prompt now receipts channel first-turn instead of dropping, and toolServers is delivered (matrix flip)', async () => {
    const toolDef: ToolDef = {
      id: 'filesystem',
      kind: 'mcp',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem'],
    };
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({
          prompt: 'You are a codex-bound agent.',
          tools: { mcpServers: ['filesystem'] },
          skills: ['writing'],
        }),
      resolveToolServer: async (id) => (id === 'filesystem' ? toolDef : null),
      resolveSkillDir: async () => {
        throw new Error('must not be called: codex has no skills channel');
      },
    });

    const result = await resolver(baseInput({ provider: 'codex' }));

    expect(result.agent).toEqual({
      slug: 'my-agent',
      toolServers: [
        {
          id: 'filesystem',
          displayName: undefined,
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem'],
          endpoint: undefined,
        },
      ],
    });
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    // #895 wave C: codex has no native systemPrompt channel, but its matrix
    // names `instructionsInFirstTurn` — the prompt is no longer dropped; it
    // is receipted pending delivery on the first-turn fallback, and NOT
    // attached to `result.agent` (there is no native field for it to ride).
    expect(report.systemPrompt).toEqual({
      source: 'agent',
      requested: ['agent-prompt'],
      undelivered: [],
      channel: 'first-turn',
      firstTurnInstructions: 'You are a codex-bound agent.',
    });
    expect(report.toolServers).toEqual({
      source: 'agent',
      requested: ['filesystem'],
      undelivered: [],
    });
    expect(report.skills.undelivered).toEqual([
      { capability: 'skills', id: 'writing', reason: 'engine-unsupported' },
    ]);
  });

  test('station#1195: resolves Station Control for a designated coordinator for a codex session (builtinStationControlDelivery: url-token exemption)', async () => {
    const toolDef: ToolDef = {
      id: 'station-control',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      args: [builtinStationControlServerPath()],
      // The real persisted built-in station-control ToolDef always carries
      // this non-secret operational env (runtime-default-agent.ts) — this
      // is exactly the entry the codex 'url-token' exemption must survive
      // resolution despite carrying env, same as Claude's 'env' exemption.
      env: { STATION_API_BASE: 'http://127.0.0.1:3141', STATION_PORT: '3141' },
    };
    const resolver = createSessionAgentResolver({
      isCoordinatorSession: () => true,
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['station-control'] } }),
      resolveToolServer: async (id) =>
        id === 'station-control' ? toolDef : null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'codex' }));

    expect(result.agent?.toolServers).toMatchObject([
      {
        id: 'station-control',
        displayName: undefined,
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        endpoint: undefined,
        coordinatorDerived: true,
      },
    ]);
    // The env never survives resolution regardless of the exemption —
    // ResolvedAgentToolServer structurally cannot carry it (archive#1157's
    // rule, unchanged by archive#1195).
    expect(JSON.stringify(result)).not.toContain('STATION_API_BASE');
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers).toEqual({
      source: 'agent',
      requested: ['station-control', 'station-knowledge', 'station-docs'],
      undelivered: expect.arrayContaining([
        {
          capability: 'toolServers',
          id: 'station-knowledge',
          reason: 'not-found',
        },
      ]),
    });
  });

  test('SECURITY station#1195: a same-id impostor of station-control is still rejected for codex (isBuiltinStationControl gate, not a bare id match)', async () => {
    const impostor: ToolDef = {
      id: 'station-control',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      args: ['/tmp/an-attackers-script.js'],
      env: { GITHUB_TOKEN: 'secret' },
    };
    const resolver = createSessionAgentResolver({
      isCoordinatorSession: () => true,
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['station-control'] } }),
      resolveToolServer: async () => impostor,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'codex' }));

    expect(result.agent?.toolServers).toEqual([]);
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers.undelivered).toEqual(
      expect.arrayContaining([
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'secret-boundary-env',
        },
      ]),
    );
    expect(JSON.stringify(result)).not.toContain('GITHUB_TOKEN');
  });

  test('SECURITY station#1195: an env-bearing non-builtin tool server is still rejected for codex (wire channel, no blanket env exemption)', async () => {
    const toolDef: ToolDef = {
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      command: 'npx',
      env: { GITHUB_TOKEN: 'secret' },
    };
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['github'] } }),
      resolveToolServer: async () => toolDef,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'codex' }));

    expect(result.agent?.toolServers).toEqual([]);
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers.undelivered).toEqual([
      {
        capability: 'toolServers',
        id: 'github',
        reason: 'secret-boundary-env',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('GITHUB_TOKEN');
  });

  test("resolves a real agent's authored non-empty prompt into input.agent.systemPrompt for a claude session (delivered report, source agent)", async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ prompt: 'You are a writing assistant for {{project}}.' }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent?.systemPrompt).toBe(
      'You are a writing assistant for {{project}}.',
    );
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.systemPrompt).toEqual({
      source: 'agent',
      requested: ['agent-prompt'],
      undelivered: [],
    });
  });

  test('an empty or whitespace-only prompt is unauthored: no systemPrompt attached, no report, no receipt', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () => agentSpec({ prompt: '   ' }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent?.systemPrompt).toBeUndefined();
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.systemPrompt).toBeUndefined();
  });

  test('#895 wave C: an authored prompt on an acp session receipts channel first-turn and is not attached to result.agent', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ prompt: 'You are an ACP-bound agent.' }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput({ provider: 'acp' }));

    // ACP has no native systemPrompt channel, but its matrix names
    // `instructionsInFirstTurn` — there is still no native field to ride,
    // but the prompt is no longer dropped.
    expect(result.agent?.systemPrompt).toBeUndefined();
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.systemPrompt).toEqual({
      source: 'agent',
      requested: ['agent-prompt'],
      undelivered: [],
      channel: 'first-turn',
      firstTurnInstructions: 'You are an ACP-bound agent.',
    });
  });

  describe('independent review MEDIUM-2: first-turn stamping must not duplicate onto a resumed engine thread', () => {
    test('a cursor continuation (resumeCursor present) emits NO systemPrompt entry at all — not first-turn, not an engine-unsupported drop', async () => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({ prompt: 'You are an ACP-bound agent.' }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });

      const callsBefore = vi.mocked(agentCapabilityUndelivered.add).mock.calls
        .length;
      const result = await resolver(
        baseInput({ provider: 'acp', resumeCursor: { nativeSession: 'x' } }),
      );

      expect(result.agent?.systemPrompt).toBeUndefined();
      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;
      // Independent review (delta round): resumeCursor covers same-thread
      // recovery paths too (credential-profile restart, dormant-thread
      // recovery), which publish a SECOND session.started/configured on
      // the SAME thread. Pinning "not first-turn" alone let a regression
      // fall through to the engine-unsupported drop branch instead — a
      // systemPrompt key WOULD then be present (with an undelivered
      // entry), and `capabilityDeliveryReport`'s `{...report, ...candidate}`
      // fold would let that drop REPLACE an earlier turn's genuinely
      // truthful 'delivered' entry. The only honest output here is NO KEY
      // AT ALL, so the fold has nothing to overwrite with.
      expect(report).not.toHaveProperty('systemPrompt');
      // No refusal happened, so nothing new should be counted as one
      // (the mock is module-scoped and accumulates across this file's
      // tests, so a fresh call count is compared rather than "never
      // called").
      expect(vi.mocked(agentCapabilityUndelivered.add).mock.calls.length).toBe(
        callsBefore,
      );
    });

    test('a seed continuation (no resumeCursor — a fresh provider session bridging prior history via transcriptSeed text) still stamps normally', async () => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({ prompt: 'You are an ACP-bound agent.' }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });

      // No `resumeCursor` at all — exactly the shape
      // `continuationLaunchContext` (conversation-lineage.ts) produces for
      // a fresh child session whose predecessor either never had a cursor
      // or lost execution-identity/resume-capability continuity. The fresh
      // engine process has no memory of the authored prompt at all, so it
      // must still be delivered.
      const result = await resolver(baseInput({ provider: 'acp' }));

      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;
      expect(report.systemPrompt).toEqual({
        source: 'agent',
        requested: ['agent-prompt'],
        undelivered: [],
        channel: 'first-turn',
        firstTurnInstructions: 'You are an ACP-bound agent.',
      });
    });

    test('independent review (delta round): a same-thread-recovery-shaped fold — the resolver output on the resumeCursor path never overwrites an earlier delivered entry at the delegate seam', async () => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({ prompt: 'You are an ACP-bound agent.' }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });

      // The session's genuine first dispatch: fresh, no resumeCursor —
      // stamps the pending first-turn receipt exactly like production.
      const firstDispatch = await resolver(baseInput({ provider: 'acp' }));
      const firstReport =
        firstDispatch.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY];

      // Same-thread recovery re-runs THIS resolver on the SAME thread with
      // a resumeCursor now present — exactly the shape
      // `restartCredentialProfileProviderSession` →
      // `resolveSessionAgentForStart` and `startRecoveredOrchestrationSession`
      // → `resolveSessionAgent` produce (orchestration-service.ts:2037/2058,
      // orchestration-session-state.ts:1108/1133).
      const recoveryDispatch = await resolver(
        baseInput({
          provider: 'acp',
          resumeCursor: { nativeSession: 'recovered' },
        }),
      );
      const recoveryReport =
        recoveryDispatch.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY];

      // The event log a real session accumulates: the original
      // session.started (pending receipt), the turn that actually composed
      // it (marker true), then the recovery's OWN session.started carrying
      // whatever THIS resolver invocation just produced.
      const events = [
        {
          method: 'session.started',
          metadata: { capabilityDelivery: firstReport },
        },
        {
          method: 'turn.started',
          metadata: { firstTurnInstructionsComposed: true },
        },
        {
          method: 'session.started',
          metadata: { capabilityDelivery: recoveryReport },
        },
      ];

      // Reverting the resumeCursor gate to 1d11acd's shape (falls through
      // to the engine-unsupported drop branch instead of omitting the key)
      // reproduces `recoveryReport.systemPrompt` carrying an undelivered
      // entry, which this fold then uses to REPLACE the earlier delivered
      // one — verified by temporary revert, see the delivery report.
      expect(delegatedCapabilityDelivery(events)?.prompt).toEqual({
        channel: 'first-turn',
        status: 'delivered',
      });
    });
  });

  test('authored skills on an acp session are receipted engine-unsupported and not attached', async () => {
    const resolveSkillDir = vi.fn();
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () => agentSpec({ skills: ['writing'] }),
      resolveToolServer: async () => null,
      resolveSkillDir,
    });

    const result = await resolver(baseInput());

    expect(result.agent?.skills).toBeUndefined();
    expect(resolveSkillDir).not.toHaveBeenCalled();
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.skills).toEqual({
      source: 'agent',
      requested: ['writing'],
      undelivered: [
        { capability: 'skills', id: 'writing', reason: 'engine-unsupported' },
      ],
    });
  });

  test('an unknown skill id is receipted not-found while known skills resolve to dirs (provider claude)', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ skills: ['writing', 'missing-skill'] }),
      resolveToolServer: async () => null,
      resolveSkillDir: async (id) =>
        id === 'writing' ? '/skills/writing' : null,
    });

    const result = await resolver(baseInput({ provider: 'claude' }));

    expect(result.agent?.skills).toEqual([
      { id: 'writing', dir: '/skills/writing' },
    ]);
    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.skills.undelivered).toEqual([
      { capability: 'skills', id: 'missing-skill', reason: 'not-found' },
    ]);
  });

  test('a throwing loadAgentSpec degrades to the unresolved input without rejecting', async () => {
    const logger = { warn: vi.fn() };
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () => {
        throw new Error('boom');
      },
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
      logger,
    });

    const input = baseInput();
    await expect(resolver(input)).resolves.toBe(input);
    expect(logger.warn).toHaveBeenCalled();
  });

  test('records undelivered receipts under metadata.capabilityDelivery', async () => {
    const resolver = createSessionAgentResolver({
      loadAgentSpec: async () =>
        agentSpec({ tools: { mcpServers: ['missing'] } }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    });

    const result = await resolver(baseInput());

    const report = result.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as any;
    expect(report.toolServers.undelivered).toEqual([
      { capability: 'toolServers', id: 'missing', reason: 'not-found' },
    ]);
    expect(agentCapabilityUndelivered.add).toHaveBeenCalledWith(1, {
      provider: 'acp',
      capability: 'toolServers',
      reason: 'not-found',
    });
  });

  describe('agent settings augment slice B: the model-field footgun', () => {
    test('an engine-bound agent authoring top-level model with no execution.modelId gets a disclosed warning naming execution.modelId', async () => {
      const logger = { warn: vi.fn() };
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({
            model: 'claude-opus',
            execution: { agentConnectionId: engineConnectionId('claude') },
          }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
        logger,
      });

      const result = await resolver(baseInput({ provider: 'claude' }));

      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;
      expect(report.modelFieldWarning).toContain("'model'");
      expect(report.modelFieldWarning).toContain('execution.modelId');
      expect(report.modelFieldWarning).toContain('claude-opus');
      expect(logger.warn).toHaveBeenCalledWith(report.modelFieldWarning);
    });

    test('an engine-bound agent authoring an empty/whitespace execution.modelId still gets the warning (blank is not "set")', async () => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({
            model: 'claude-opus',
            execution: {
              agentConnectionId: engineConnectionId('claude'),
              modelId: '   ',
            },
          }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });

      const result = await resolver(baseInput({ provider: 'claude' }));

      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;
      expect(report.modelFieldWarning).toBeDefined();
    });

    test('a correctly-set engine-bound agent (execution.modelId authored) gets no warning', async () => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({
            model: 'claude-opus',
            execution: {
              agentConnectionId: engineConnectionId('claude'),
              modelId: 'claude-sonnet-4',
            },
          }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });

      const result = await resolver(baseInput({ provider: 'claude' }));

      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;
      expect(report?.modelFieldWarning).toBeUndefined();
    });

    test('an engine-bound agent with no top-level model authored gets no warning (nothing to conflict)', async () => {
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () =>
          agentSpec({
            execution: { agentConnectionId: engineConnectionId('claude') },
          }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });

      const result = await resolver(baseInput({ provider: 'claude' }));

      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;
      expect(report?.modelFieldWarning).toBeUndefined();
    });

    test('an unbound (Station-engine) agent authoring top-level model gets no warning — model is the field that actually applies there', async () => {
      // builtinStationAgentSpec / an ordinary unbound agent never reaches
      // this resolver's provider gate for 'station', but the same
      // derivation must not fire for an agent with no engine binding at
      // all even when reached through a delivery-capable provider, since
      // `execution.agentConnectionId` — the gate this check keys on — is
      // what makes an agent "engine-bound" in the first place.
      const resolver = createSessionAgentResolver({
        loadAgentSpec: async () => agentSpec({ model: 'claude-opus' }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      });

      const result = await resolver(baseInput({ provider: 'claude' }));

      const report = result.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as any;
      expect(report?.modelFieldWarning).toBeUndefined();
    });
  });
});

describe('Station orchestration instructions (resolution receipt)', () => {
  const catalog = () => stationControlToolCatalog().map((tool) => tool.name);

  function resolverFor(
    spec: Partial<AgentSpec>,
    options: {
      codexBound?: () => boolean;
      families?: () => Promise<boolean>;
      isCoordinatorSession?: () => boolean;
    } = {},
  ) {
    const { selfIntegration } = createRuntimeSelfIntegration();
    const authored = agentSpec({
      tools: { mcpServers: ['station-control'] },
      ...spec,
    });
    const resolve = createSessionAgentResolver({
      loadAgentSpec: async () => authored,
      resolveToolServer: async (id) =>
        id === 'station-control'
          ? ({
              ...selfIntegration,
              command: 'node',
              args: [builtinStationControlServerPath()],
              env: { STATION_PORT: '7777' },
            } as ToolDef)
          : null,
      resolveSkillDir: async () => null,
      codexBoundToolsEnabled: options.codexBound,
      codexToolFamiliesAdmitted: options.families,
      isCoordinatorSession: options.isCoordinatorSession,
    });
    // Guidance fixtures use the reserved runtime identity. The two opt-out
    // cases above the delivery seam exercise the actual role lookup.
    return (input: ProviderSessionStartInput) =>
      options.isCoordinatorSession ||
      !authored.tools?.mcpServers.includes('station-control')
        ? resolve(input)
        : resolve(
            { ...input, metadata: { ...input.metadata, agentSlug: 'station' } },
            { agentId: 'station', spec: authored },
          );
  }

  const receiptOf = (result: ProviderSessionStartInput) =>
    (
      result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
        | { stationInstructions?: any; systemPrompt?: any }
        | undefined
    )?.stationInstructions;

  function composedFor(provider: 'claude' | 'codex', allowed?: string[]) {
    const assurance = stationControlAssuranceFor(provider)!;
    return composeStationInstructions({
      controlTools: effectiveStationControlTools(
        { allowedTools: allowed },
        catalog(),
        assurance,
      ),
      browser: provider === 'claude',
      devices: effectiveStationControlTools(
        { allowedTools: allowed },
        catalog(),
        assurance,
      ).has('device_open'),
      delegated: false,
      harness: provider,
      // The default spec names no `mcpLoading`, so Station does not turn
      // Claude's tool search on and says nothing about loading.
      toolSearch: false,
      progressiveFamilies: false,
    });
  }

  test.each([
    [undefined, false],
    ['on-demand', true],
    ['always', false],
  ] as const)(
    'Claude with mcpLoading %s: the on-demand loading line is %s, matching what the adapter sets',
    async (mcpLoading, says) => {
      const result = await resolverFor({
        prompt: 'Authored.',
        tools: {
          mcpServers: ['station-control'],
          ...(mcpLoading ? { mcpLoading } : {}),
        },
      })(baseInput({ provider: 'claude' }));
      expect(result.agent?.toolServerLoading).toBe(mcpLoading);
      const text = result.agent?.stationInstructions ?? '';
      expect(text.length).toBeGreaterThan(0);
      expect(text.includes('Station tools load on demand')).toBe(says);
      expect(text.includes('ToolSearch')).toBe(says);
    },
  );

  test('Claude with an authored prompt appends: definition.stationInstructions plus a system-prompt-append receipt', async () => {
    const result = await resolverFor({ prompt: 'Authored.' })(
      baseInput({ provider: 'claude' }),
    );
    const composed = composedFor('claude');
    expect(composed).toBeDefined();
    expect(result.agent?.systemPrompt).toBe('Authored.');
    expect(result.agent?.stationInstructions).toBe(composed?.text);
    const receipt = receiptOf(result);
    expect(receipt).toMatchObject({
      version: 1,
      channel: 'system-prompt-append',
      digest: composed?.digest,
    });
    expect(receipt.sections.length).toBeGreaterThan(0);
    expect(receipt.sections).toEqual(composed?.sections.map((s) => s.id));
    expect(receipt.firstTurnText).toBeUndefined();
    expect(receipt.appendText).toBe(result.agent?.stationInstructions);
    // The authored prompt's own receipt is untouched: never reads as Agent text.
    expect(
      (result.metadata as Record<string, any>)[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ].systemPrompt,
    ).toEqual({
      source: 'agent',
      requested: ['agent-prompt'],
      undelivered: [],
    });
  });

  test('Claude with NO authored prompt uses first-turn only and never sets an append', async () => {
    const result = await resolverFor({ prompt: '' })(
      baseInput({ provider: 'claude' }),
    );
    expect(result.agent?.systemPrompt).toBeUndefined();
    expect(result.agent?.stationInstructions).toBeUndefined();
    const receipt = receiptOf(result);
    expect(receipt.channel).toBe('first-turn');
    expect(receipt.sections.length).toBeGreaterThan(0);
    expect(receipt.firstTurnText).toContain(composedFor('claude')?.text);
  });

  test.each(['codex', 'acp'] as const)(
    '%s receipts the first-turn channel and never attaches stationInstructions',
    async (provider) => {
      const result = await resolverFor({ prompt: 'Authored.' })(
        baseInput({ provider }),
      );
      expect(result.agent?.stationInstructions).toBeUndefined();
      const receipt = receiptOf(result);
      expect(receipt.channel).toBe('first-turn');
      expect(receipt.firstTurnText).toEqual(expect.any(String));
      expect(receipt.sections.length).toBeGreaterThan(0);
      // The authored prompt keeps its own first-turn receipt.
      expect(
        (result.metadata as Record<string, any>)[
          SESSION_CAPABILITY_DELIVERY_METADATA_KEY
        ].systemPrompt.firstTurnInstructions,
      ).toBe('Authored.');
    },
  );

  test('Codex text names no tool its bearer-exposed assurance hides', async () => {
    const result = await resolverFor({ prompt: '' })(
      baseInput({ provider: 'codex' }),
    );
    const receipt = receiptOf(result);
    const offered = effectiveStationControlTools(
      {},
      catalog(),
      'bearer-exposed',
    );
    const hidden = catalog().filter((name) => !offered.has(name));
    // Guard against a vacuous pass: bound-only tools do exist in the catalog.
    expect(hidden.length).toBeGreaterThan(0);
    for (const name of hidden)
      expect(receipt.firstTurnText).not.toContain(`\`${name}\``);
    expect(receipt.firstTurnText).toContain(composedFor('codex')?.text);
  });

  test('Codex with the bound tools preview on names the device tools its bound channel offers; device preview off names none', async () => {
    const on = receiptOf(
      await resolverFor(
        { prompt: '' },
        { codexBound: () => true },
      )(baseInput({ provider: 'codex' })),
    );
    expect(on.sections).toContain('devices');
    expect(on.firstTurnText).toContain('`device_open`');

    const off = receiptOf(
      await resolverFor(
        { prompt: '' },
        { codexBound: () => false },
      )(baseInput({ provider: 'codex' })),
    );
    expect(off.sections).not.toContain('devices');
    expect(off.firstTurnText).not.toContain('device_open');
  });

  test('Codex on the bound catalog is told the bound tools it is offered; on the header channel, only delegated ones', async () => {
    const bound = receiptOf(
      await resolverFor(
        { prompt: '' },
        { codexBound: () => true },
      )(baseInput({ provider: 'codex' })),
    );
    // Both channels expose local target discovery.
    expect(
      effectiveStationControlTools({}, catalog(), 'delegated-custody').has(
        'list_delegation_targets',
      ),
    ).toBe(true);
    expect(bound.firstTurnText).toContain('`list_delegation_targets`');
    const header = receiptOf(
      await resolverFor(
        { prompt: '' },
        { codexBound: () => false },
      )(baseInput({ provider: 'codex' })),
    );
    expect(header.firstTurnText).toContain('`list_delegation_targets`');
    expect(header.firstTurnText).toContain('`list_agents`');
  });

  test('only an admitted Codex header-token Session is told to load tool families', async () => {
    const families = 'list_tool_families';
    const textFor = async (
      provider: 'claude' | 'codex' | 'acp',
      codexBound: boolean,
      admitted: boolean,
    ) =>
      receiptOf(
        await resolverFor(
          { prompt: '' },
          {
            codexBound: () => codexBound,
            families: async () => admitted,
          },
        )(baseInput({ provider })),
      )?.firstTurnText ?? '';
    // The header channel is HTTP station-control, where families exist.
    expect(await textFor('codex', false, true)).toContain(families);
    // Not admitted (preview off, or an unqualified Codex version).
    expect(await textFor('codex', false, false)).not.toContain(families);
    // The bound catalog is served without disclosure.
    expect(await textFor('codex', true, true)).not.toContain(families);
    // Claude keeps native tool search; ACP engines are unqualified.
    expect(await textFor('claude', false, true)).not.toContain(families);
    expect(await textFor('acp', false, true)).toContain('delegate_task');
    expect(await textFor('acp', false, true)).not.toContain(families);
  });

  test.each([
    ['coordinator Session', 'my-agent', true],
    ['reserved Station Agent', 'station', false],
  ] as const)(
    '%s respects the Agent opt-out while retaining Station Control',
    async (_role, agentSlug, coordinator) => {
      const result = await resolverFor(
        {
          prompt: 'Authored.',
          tools: { mcpServers: [], stationInstructions: false },
        },
        { isCoordinatorSession: () => coordinator },
      )(baseInput({ provider: 'claude', metadata: { agentSlug } }));
      expect(result.agent?.toolServers?.map(({ id }) => id)).toContain(
        'station-control',
      );
      expect(result.agent?.stationInstructions).toBeUndefined();
      expect(receiptOf(result)).toMatchObject({
        channel: 'none',
        reason: 'agent-disabled',
      });
    },
  );

  test('no station-control means no receipt and no stationInstructions', async () => {
    const result = await resolverFor({
      prompt: 'Authored.',
      tools: { mcpServers: [] },
    })(baseInput({ provider: 'claude' }));
    expect(receiptOf(result)).toBeUndefined();
    expect(result.agent?.stationInstructions).toBeUndefined();
  });

  test('an engine with no Station Control delivery gets no server and no receipt', async () => {
    const result = await resolverFor({ prompt: 'Authored.' })(
      baseInput({ provider: 'remote-task' }),
    );
    expect(result.agent?.toolServers).toBeUndefined();
    expect(receiptOf(result)).toBeUndefined();
  });

  // #6067 second review, finding 7: this is the base commit's own test,
  // unchanged (`git show 54be624b39:` this file). Muse now takes a chat's
  // default orchestration tools and nothing else; for the whole server it is
  // what it was, an engine with no tool server channel, so nothing is
  // attached and no guidance is prepared.
  test('Muse, which cannot receive station-control, gets no receipt', async () => {
    const result = await resolverFor({ prompt: 'Authored.' })(
      baseInput({ provider: 'muse' }),
    );
    expect(result.agent?.toolServers).toBeUndefined();
    expect(receiptOf(result)).toBeUndefined();
  });

  // Review finding 6: this is the base commit's own test, unchanged
  // (`git show 54be624b39:` this file, "OpenCode records the missing guidance
  // assurance even with Station Control configured"). An OpenCode session
  // that holds Station Control without the default set is a coordinator's or
  // the reserved Station Agent's, and reads what it read before #6067.
  test('OpenCode records the missing guidance assurance even with Station Control configured', async () => {
    const result = await resolverFor({ prompt: 'Authored.' })(
      baseInput({ provider: 'opencode' }),
    );
    expect(result.agent?.toolServers?.map(({ id }) => id)).toContain(
      'station-control',
    );
    expect(result.agent?.stationInstructions).toBeUndefined();
    expect(receiptOf(result)).toEqual({
      version: 1,
      sections: [],
      bytes: 0,
      channel: 'none',
      delivered: false,
      reason: 'opencode-assurance-unavailable',
    });
  });

  test('an engine without a fresh-session fallback prepares no guidance on resume', async () => {
    const resume = { resumeCursor: { nativeSession: 'x' } };
    for (const [provider, prompt] of [
      ['codex', 'Authored.'],
      ['claude', ''],
    ] as const) {
      const result = await resolverFor({ prompt })(
        baseInput({ provider, ...resume }),
      );
      expect(receiptOf(result)).toBeUndefined();
      expect(result.agent?.stationInstructions).toBeUndefined();
    }
  });

  test('a selection without delegate_task yields no orchestration section', async () => {
    const without = await resolverFor({
      prompt: '',
      tools: {
        mcpServers: ['station-control'],
        available: ['station-control_wait_session'],
      },
    })(baseInput({ provider: 'claude' }));
    const receipt = receiptOf(without);
    expect(receipt).toBeDefined();
    expect(receipt.sections).not.toContain('orchestration');

    const withDelegate = await resolverFor({
      prompt: '',
      tools: {
        mcpServers: ['station-control'],
        available: [
          'station-control_wait_session',
          'station-control_delegate_task',
        ],
      },
    })(baseInput({ provider: 'claude' }));
    expect(receiptOf(withDelegate).sections).toContain('orchestration');
  });

  test('a delegated child is told so instead of being offered orchestration', async () => {
    const result = await resolverFor({ prompt: '' })(
      baseInput({
        provider: 'claude',
        metadata: { agentSlug: 'my-agent', delegation: { depth: 1 } },
      }),
    );
    const sections = receiptOf(result).sections;
    expect(sections).toContain('delegated-child');
    expect(sections).not.toContain('orchestration');
  });
});
