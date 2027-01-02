import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  engineConnectionId,
  engineId,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import { READ_FOR_START_HEADER } from '@kontourai/station-contracts/execution-target';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type AgentRegistry,
  loadOrCreateAgentRegistry,
  registerEngineConnection,
  unregisterEngineConnection,
} from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createChildDelegationContext } from '../../../runtime/agents/delegation.js';
import { createStationEngineAvailabilityDiagnosisReader } from '../../../runtime/plugins/runtime-provider-resolution.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { deriveConnectionReadinessEvidence } from '../../../services/connections/connection-readiness-evidence.js';
import type { StoredConnectionSmokeResult } from '../../../services/connections/connection-smoke-evidence-store.js';
import { START_REMAINING_HEADER } from '../../../services/execution-target/start-deadline.js';
import {
  CATALOG_REFRESHING_REASON,
  createEnrichedAgentRoutes,
  externalEngineUnavailable,
  isHonestlyAvailableConnectedAgent,
  runtimeConnectionSummary,
} from '../enriched-agents.js';

const homes: string[] = [];
const makeTempDir = trackTempDirs();

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

function setup(overrides: Record<string, unknown> = {}) {
  const metadata = [
    {
      slug: 'station',
      name: 'Station',
    },
    {
      slug: 'codex',
      name: 'codex',
      execution: { agentConnectionId: engineConnectionId('codex') },
    },
    { slug: 'writer', name: 'Writer' },
  ];
  const deps = {
    agentMetadataMap: new Map(metadata.map((agent) => [agent.slug, agent])),
    activeAgents: new Map([['default', {}]]),
    loadAgent: vi.fn(async (slug: string) => {
      if (slug === 'writer') return { name: 'Writer', prompt: 'Write.' };
      throw new Error('registry defaults are not stored as authored Agents');
    }),
    listAgents: vi.fn().mockResolvedValue(metadata),
    getDefaultAgentIds: vi
      .fn()
      .mockResolvedValue(new Set(['station', 'codex'])),
    defaultModel: 'managed-default',
    defaultTools: { mcpServers: ['station-control'], autoApprove: [] },
    getRuntimeConnections: vi.fn().mockResolvedValue([
      {
        id: 'codex',
        type: 'codex',
        name: 'Codex',
        status: 'disconnected',
        enabled: true,
        engineId: 'codex',
      },
    ]),
    reloadAgents: vi.fn().mockResolvedValue(undefined),
    logger: { warn: vi.fn(), error: vi.fn() },
    ...overrides,
  };
  return { app: createEnrichedAgentRoutes(deps as any), deps };
}

describe('an engine that has not answered yet', () => {
  const codexAgent = async (
    connection: Record<string, unknown>,
    overrides: Record<string, unknown> = {},
  ) => {
    const { app } = setup({
      loadAgent: vi.fn(async (slug: string) => ({
        name: slug,
        prompt: 'Work.',
        ...(slug === 'codex'
          ? { execution: { agentConnectionId: engineConnectionId('codex') } }
          : {}),
      })),
      getRuntimeConnections: vi.fn().mockResolvedValue([
        {
          id: 'codex',
          type: 'codex',
          name: 'Codex',
          status: 'degraded',
          enabled: true,
          engineId: 'codex',
          ...connection,
        },
      ]),
      ...overrides,
    });
    const { data } = await json(await app.request('/'));
    return Object.fromEntries(
      (data as EnrichedAgentProjection[]).map((agent) => [agent.slug, agent]),
    );
  };

  test.each(['checking', 'no-answer'] as const)(
    'its Agent says %s, never that it is unavailable',
    async (readiness) => {
      const { codex, station } = await codexAgent({ readiness });
      expect(codex).toMatchObject({ readiness, engineDisplayName: 'Codex' });
      for (const field of ['available', 'unavailableReason', 'unavailableFix'])
        expect(codex).not.toHaveProperty(field);
      // The others stay as they are.
      expect(station).not.toHaveProperty('readiness');
    },
  );

  test('one that is turned off is unavailable at once', async () => {
    const { codex } = await codexAgent({
      enabled: false,
      readiness: 'checking',
    });
    expect(codex).toMatchObject({
      available: false,
      unavailableFix: { kind: 'engine-disabled' },
    });
    expect(codex).not.toHaveProperty('readiness');
  });

  test('the Assistant is being checked while no engine is chosen for it', async () => {
    let undecided = true;
    const read = () =>
      codexAgent(
        { status: 'ready' },
        { assistantEngineUndecided: () => undecided },
      );
    expect((await read()).station).toMatchObject({ readiness: 'checking' });
    undecided = false;
    expect((await read()).station).not.toHaveProperty('readiness');
  });

  test('only a start on the Assistant waits until its engine is found', async () => {
    let undecided = true;
    const settleAssistantEngine = vi.fn(async () => {
      undecided = false;
    });
    const { app } = setup({
      loadAgent: vi.fn(async (slug: string) => ({ name: slug, prompt: 'Go.' })),
      assistantEngineUndecided: () => undecided,
      settleAssistantEngine,
    });
    const read = async (path: string, headers?: Record<string, string>) =>
      (await json(await app.request(path, { headers }))).data;
    const forStart = { [READ_FOR_START_HEADER]: '1' };

    expect(await read('/station')).toMatchObject({ readiness: 'checking' });
    await read('/writer', forStart);
    expect(
      await read('/station', { ...forStart, [START_REMAINING_HEADER]: '0' }),
    ).toMatchObject({ readiness: 'checking' });
    expect(settleAssistantEngine).not.toHaveBeenCalled();

    expect(await read('/station', forStart)).not.toHaveProperty('readiness');
    expect(settleAssistantEngine).toHaveBeenCalledOnce();
    // Found: nothing to wait for any more.
    await read('/station', forStart);
    expect(settleAssistantEngine).toHaveBeenCalledOnce();
  });
});

const OPENCODE_NOT_READY =
  'OpenCode isn\u2019t ready. Customize \u203a Engines says why, and can check it again.';

/** An ACP agent connection with a live capability catalog. */
function acpAgentConnection(
  overrides: Partial<AgentConnectionView> = {},
): AgentConnectionView {
  return {
    id: engineConnectionId('opencode'),
    kind: 'agent',
    type: 'acp',
    name: 'OpenCode',
    enabled: true,
    capabilities: ['agent-runtime'],
    config: { engineId: 'acp' },
    status: 'ready',
    prerequisites: [],
    runtimeCatalog: {
      source: 'live',
      fetchedAt: '2026-09-20T11:00:00.000Z',
      models: [],
      builtInModels: [],
    },
    ...overrides,
    setup: overrides.setup ?? {
      state: 'ready',
      detected: true,
      configured: false,
    },
  };
}

describe('registry-backed enriched Agent routes', () => {
  test.each([
    {
      savedFields: { enabled: true },
      reason: "Provider 'Local Ollama' has not reported its capabilities.",
    },
    {
      savedFields: { enabled: true, capabilities: [] },
      reason: "Provider 'Local Ollama' has no language model capability.",
    },
    {
      savedFields: { enabled: false },
      reason: "Provider 'Local Ollama' is disabled.",
    },
    {
      savedFields: { enabled: false, capabilities: [] },
      reason: "Provider 'Local Ollama' is disabled.",
    },
  ])(
    'lists an Agent with the Ollama reason: $reason',
    async ({ savedFields, reason }) => {
      const home = makeTempDir('station-ollama-agents-');
      mkdirSync(join(home, 'config'));
      writeFileSync(
        join(home, 'config', 'providers.json'),
        JSON.stringify([
          {
            id: 'local-ollama',
            type: 'ollama',
            name: 'Local Ollama',
            ...savedFields,
            config: { defaultModel: 'llama3.2' },
          },
        ]),
      );
      const providerService = new FileStorageAdapter(home);
      const connectionService = createConnectionServiceForTest(providerService);
      const { app } = setup({
        loadAgent: async () => ({
          name: 'Writer',
          prompt: 'Write.',
          execution: { modelConnectionId: 'local-ollama' },
        }),
        resolveAvailability: createStationEngineAvailabilityDiagnosisReader({
          providerService,
          connectionService,
          getLiveAppConfig: () => ({ defaultModel: 'llama3.2' }),
        }),
      });

      const response = await app.request('/');
      expect(response.status).toBe(200);
      expect(await json(response)).toMatchObject({
        success: true,
        data: expect.arrayContaining([
          expect.objectContaining({
            slug: 'writer',
            available: false,
            unavailableReason: reason,
          }),
        ]),
      });
    },
  );

  test('keeps Station fallback prompt distinct from description and supports legacy metadata', async () => {
    const metadata = [
      {
        slug: 'station',
        name: 'Station',
        description: 'Visible description',
        prompt: 'Persisted system prompt',
      },
    ];
    const { app } = setup({
      agentMetadataMap: new Map(metadata.map((agent) => [agent.slug, agent])),
      listAgents: async () => metadata,
    });
    const current = await json(await app.request('/station'));
    expect(current.data).toMatchObject({
      description: 'Visible description',
      prompt: 'Persisted system prompt',
    });

    const legacy = [
      { slug: 'station', name: 'Station', description: 'Legacy prompt' },
    ];
    const legacyRoute = setup({
      agentMetadataMap: new Map(legacy.map((agent) => [agent.slug, agent])),
      listAgents: async () => legacy,
    });
    expect(
      (await json(await legacyRoute.app.request('/station'))).data.prompt,
    ).toBe('Legacy prompt');
  });

  test('projects the enforced built-in denial catalog separately from Agent-configured denials', async () => {
    const writerSpec = {
      name: 'Writer',
      prompt: 'Write.',
      delegation: { blockedTools: ['filesystem_delete_*'] },
    };
    const { app } = setup({
      loadAgent: vi.fn(async (slug: string) => {
        if (slug === 'writer') return writerSpec;
        throw new Error('registry defaults are not stored as authored Agents');
      }),
    });

    const body = await json(await app.request('/writer'));

    expect(body).toMatchObject({
      success: true,
      data: {
        delegation: writerSpec.delegation,
        deniedCommandCatalog: {
          operatorConfigured: [
            {
              pattern: 'filesystem_delete_*',
              refusal:
                "Refuses a delegated child from using tools matching 'filesystem_delete_*' because this Agent is configured to deny them.",
            },
          ],
        },
      },
    });
    expect(body.data.deniedCommandCatalog.builtIn).toEqual([
      {
        pattern: 'station-control_send_message',
        refusal:
          'Refuses a delegated child from sending messages through Station control.',
      },
      {
        pattern: 'station-control_add_*',
        refusal:
          'Refuses a delegated child from adding Station-managed resources.',
      },
      {
        pattern: 'station-control_create_*',
        refusal:
          'Refuses a delegated child from creating Station-managed resources.',
      },
      {
        pattern: 'station-control_delete_*',
        refusal:
          'Refuses a delegated child from deleting Station-managed resources.',
      },
      {
        pattern: 'station-control_run_job',
        refusal: 'Refuses a delegated child from starting scheduled jobs.',
      },
      {
        pattern: 'station-control_update_*',
        refusal:
          'Refuses a delegated child from changing Station-managed resources.',
      },
      {
        pattern: 'station-control_remove_*',
        refusal:
          'Refuses a delegated child from removing Station-managed resources.',
      },
      {
        pattern: 'station-control_connect_*',
        refusal:
          'Refuses a delegated child from connecting managed environments.',
      },
      {
        pattern: 'station-control_disconnect_*',
        refusal:
          'Refuses a delegated child from disconnecting managed environments.',
      },
    ]);

    const enforcedContext = createChildDelegationContext({
      agentSlug: 'writer',
      spec: writerSpec,
    });
    expect(enforcedContext.blockedTools).toEqual([
      ...body.data.deniedCommandCatalog.builtIn.map(
        (denial: { pattern: string }) => denial.pattern,
      ),
      'filesystem_delete_*',
    ]);
  });

  test('keeps delegated-child denial details on Agent detail, not every catalog row', async () => {
    const { app } = setup();

    const list = await json(await app.request('/'));
    expect(list.success).toBe(true);
    expect(list.data.length).toBeGreaterThan(0);
    for (const agent of list.data) {
      expect(agent).not.toHaveProperty('deniedCommandCatalog');
    }

    const detail = await json(await app.request('/writer'));
    expect(detail.data.deniedCommandCatalog.builtIn.length).toBeGreaterThan(0);
  });

  describe('why a saved shared Task list can’t be served', () => {
    const sharedTurns = {
      version: 'station.agent-shared-turns/v1',
      mode: 'model-only',
      allowedModelIds: ['writer:7b', 'editor:7b'],
    };
    const shared = {
      name: 'Shared',
      prompt: 'Answer briefly.',
      execution: { modelConnectionId: 'local', sharedTurns },
    };
    const local = {
      id: 'local',
      name: 'Local',
      type: 'ollama',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    };
    const metadata = ['first', 'second', 'personal'].map((slug) => ({
      slug,
      name: slug,
    }));
    function sharedSetup(listProviderConnections: () => unknown) {
      const read = vi.fn(listProviderConnections);
      const { app, deps } = setup({
        listAgents: vi.fn().mockResolvedValue(metadata),
        getDefaultAgentIds: vi.fn().mockResolvedValue(new Set()),
        loadAgent: vi.fn(async (slug: string) =>
          slug === 'personal' ? { name: slug, prompt: 'Write.' } : shared,
        ),
        listProviderConnections: read,
      });
      return { app, deps, read };
    }

    test('list and detail say so beside the stored settings, from one read each', async () => {
      const { app, read } = sharedSetup(() => [{ ...local, enabled: false }]);
      const list = await json(await app.request('/'));
      expect(
        list.data.map((agent: any) => [agent.slug, agent.sharedRequestsIssue]),
      ).toEqual([
        ['first', 'provider-off'],
        ['second', 'provider-off'],
        ['personal', undefined],
      ]);
      // An editor sends `execution` back to prove what it reviewed.
      expect(list.data[0].execution).toEqual(shared.execution);
      expect(read).toHaveBeenCalledTimes(1);

      const detail = await json(await app.request('/first'));
      expect(detail.data.sharedRequestsIssue).toBe('provider-off');
      expect(detail.data.execution).toEqual(shared.execution);
      expect(read).toHaveBeenCalledTimes(2);

      await app.request('/personal');
      expect(read).toHaveBeenCalledTimes(2);
    });

    test('follows the connections on the next read', async () => {
      const connection = { ...local, enabled: false };
      const { app } = sharedSetup(() => [connection]);
      const issue = async () =>
        (await json(await app.request('/first'))).data.sharedRequestsIssue;
      expect(await issue()).toBe('provider-off');
      connection.enabled = true;
      expect(await issue()).toBeUndefined();
    });

    test('an unreadable connections file is unknown and never hides the catalog', async () => {
      const { app, deps } = sharedSetup(() => {
        throw new Error('Unreadable connections');
      });
      const response = await app.request('/');
      expect(response.status).toBe(200);
      const list = await json(response);
      expect(
        list.data.map((agent: any) => [agent.slug, agent.sharedRequestsIssue]),
      ).toEqual([
        ['first', 'provider-unreadable'],
        ['second', 'provider-unreadable'],
        ['personal', undefined],
      ]);
      expect(deps.logger.warn).toHaveBeenCalledWith(
        'Failed to read connections for shared Task models',
        { error: 'Unreadable connections' },
      );
    });
  });

  test('retries past a transient runtime-generation change and serves a stable catalog', async () => {
    // Attempt 1 straddles a revision bump (7 → 8); attempt 2 reads under a
    // stable 8. The route must resolve this itself instead of telling the
    // caller to retry (archive#1574).
    const getAgentConfigurationRevision = vi
      .fn()
      .mockReturnValueOnce(7)
      .mockReturnValue(8);
    const { app } = setup({ getAgentConfigurationRevision });

    const body = await json(await app.request('/'));
    expect(body.success).toBe(true);
    expect(body.catalogState).toBeUndefined();
    expect(body.data).not.toHaveLength(0);
    for (const agent of body.data) {
      expect(agent.unavailableReason ?? '').not.toMatch(/catalog/i);
    }
  });

  test('degrades honestly when the runtime never stabilizes and no stable catalog exists', async () => {
    let revision = 0;
    const getAgentConfigurationRevision = vi.fn(() => {
      revision += 1;
      return revision;
    });
    const { app } = setup({ getAgentConfigurationRevision });

    const body = await json(await app.request('/'));
    expect(body.success).toBe(true);
    expect(body.catalogState).toBe('reconciling');
    expect(body.data).not.toHaveLength(0);
    expect(body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          available: false,
          unavailableReason: CATALOG_REFRESHING_REASON,
        }),
      ]),
    );
  });

  test('an active reload serves a nonempty refresh view then keeps the last stable list', async () => {
    let revision: number | null = null;
    const { app } = setup({ getAgentConfigurationRevision: () => revision });
    const read = async () => {
      const response = await app.request('/');
      expect(response.status).toBe(200);
      return json(response);
    };
    const cold = await read();
    expect(cold.catalogState).toBe('reconciling');
    expect(cold.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          unavailableReason: CATALOG_REFRESHING_REASON,
        }),
      ]),
    );
    revision = 2;
    const ready = await read();
    expect(ready.data.length).toBeGreaterThan(0);
    expect(ready.catalogState).toBeUndefined();
    revision = null;
    expect(await read()).toMatchObject({
      catalogState: 'reconciling',
      catalogAsOf: expect.any(String),
      data: ready.data,
    });
  });

  test('serves the last stable catalog while the runtime is reconciling', async () => {
    let unstable = false;
    let revision = 0;
    const getAgentConfigurationRevision = vi.fn(() => {
      if (unstable) {
        revision += 1;
        return revision;
      }
      return 5;
    });
    const { app } = setup({ getAgentConfigurationRevision });

    const stableBody = await json(await app.request('/'));
    expect(stableBody.success).toBe(true);
    expect(stableBody.catalogState).toBeUndefined();

    unstable = true;
    const reconcilingBody = await json(await app.request('/'));
    expect(reconcilingBody.success).toBe(true);
    expect(reconcilingBody.catalogState).toBe('reconciling');
    expect(typeof reconcilingBody.catalogAsOf).toBe('string');
    // The cached catalog keeps its real availability — agents must not
    // collapse to unavailable just because the runtime is mid-refresh.
    expect(reconcilingBody.data).toEqual(stableBody.data);
  });

  test('detail reads current persisted authoring fields while the runtime is reconciling', async () => {
    let unstable = false;
    let revision = 5;
    let writer = {
      name: 'Writer',
      description: 'Before',
      prompt: 'Before prompt',
    };
    const getAgentConfigurationRevision = vi.fn(() => {
      if (unstable) revision += 1;
      return revision;
    });
    const loadAgent = vi.fn(async (slug: string) =>
      slug === 'writer' ? writer : { name: 'Station', prompt: 'Help.' },
    );
    const { app } = setup({ getAgentConfigurationRevision, loadAgent });

    const stable = await json(await app.request('/'));
    expect(stable.catalogState).toBeUndefined();

    writer = {
      name: 'Writer',
      description: 'Persisted description',
      prompt: 'Persisted prompt',
    };
    loadAgent.mockClear();
    unstable = true;

    const detail = await json(await app.request('/writer'));
    expect(detail.catalogState).toBe('reconciling');
    expect(detail.catalogAsOf).toBeUndefined();
    expect(detail.data).toMatchObject({
      slug: 'writer',
      description: 'Persisted description',
      prompt: 'Persisted prompt',
    });
    expect(loadAgent).toHaveBeenCalledTimes(1);
  });

  describe('two Agents bound to one engine are told apart', () => {
    // Station never deletes a user's file to resolve a duplicate binding, so
    // the catalog can legitimately contain two. Rendering them as two
    // identical rows made one engine read as two Agents and hid which one the
    // seeding path actually adopted.
    function duplicateBindingSetup() {
      const metadata = [
        {
          slug: 'codex',
          name: 'Codex',
          execution: { agentConnectionId: engineConnectionId('codex') },
        },
        {
          slug: 'codex-agent',
          name: 'Codex Agent',
          execution: { agentConnectionId: engineConnectionId('codex') },
        },
        {
          slug: 'writer',
          name: 'Writer',
        },
      ];
      return setup({
        agentMetadataMap: new Map(metadata.map((agent) => [agent.slug, agent])),
        listAgents: vi.fn().mockResolvedValue(metadata),
        getDefaultAgentIds: vi.fn().mockResolvedValue(new Set()),
        loadAgent: vi.fn(async (slug: string) => {
          const agent = metadata.find((entry) => entry.slug === slug);
          if (!agent) throw new Error('not found');
          return { name: agent.name, execution: agent.execution };
        }),
      });
    }

    test('the canonical row is unmarked and the other says what it is also bound to', async () => {
      const { app } = duplicateBindingSetup();
      const body = await json(await app.request('/'));
      const bySlug = Object.fromEntries(
        body.data.map((agent: any) => [agent.slug, agent]),
      );
      // `codex` occupies the engine's canonical slug, so it is the engine's
      // Agent — the same rule `materializeEngineAgent` adopts by.
      expect(bySlug.codex.secondaryEngineBinding).toBeUndefined();
      expect(bySlug['codex-agent'].secondaryEngineBinding).toEqual({
        engineDisplayName: 'Codex',
      });
      // An Agent bound to nothing is never marked.
      expect(bySlug.writer.secondaryEngineBinding).toBeUndefined();
    });

    test('a single bound Agent is never marked', async () => {
      const { app } = setup();
      const body = await json(await app.request('/'));
      expect(
        body.data.every(
          (agent: any) => agent.secondaryEngineBinding === undefined,
        ),
      ).toBe(true);
    });

    test('a slug-filtered read makes no claim about a set it cannot see', async () => {
      // The marker is a statement ABOUT a set. A detail read has one row, so
      // asserting anything there would be a guess.
      const { app } = duplicateBindingSetup();
      const body = await json(await app.request('/codex-agent'));
      expect(body.data.slug).toBe('codex-agent');
      expect(body.data.secondaryEngineBinding).toBeUndefined();
    });
  });

  test('an abandoned activation is carried on the projection, with its reason', async () => {
    // The catalog is where the editor reads this from, so the record has to
    // travel with the row rather than being inferred from a failed request.
    const { app } = setup({
      getActivationFailure: (slug: string) =>
        slug === 'writer'
          ? {
              reason: 'prompt template references a missing variable',
              at: '2026-08-20T00:00:00.000Z',
            }
          : undefined,
    });
    const body = await json(await app.request('/'));
    const bySlug = Object.fromEntries(
      body.data.map((agent: any) => [agent.slug, agent]),
    );
    expect(bySlug.writer.activationFailure).toEqual({
      reason: 'prompt template references a missing variable',
      at: '2026-08-20T00:00:00.000Z',
    });
    expect(bySlug.codex.activationFailure).toBeUndefined();
  });

  test('detail reads resolve only the requested agent, never the whole catalog', async () => {
    const { app, deps } = setup();

    const body = await json(await app.request('/codex'));
    expect(body.success).toBe(true);
    expect(body.data.slug).toBe('codex');
    // archive#1574 review HIGH: the detail route briefly paid O(catalog) spec loads
    // per request. The bound is what matters — AT MOST the requested slug,
    // never an unrelated authored agent like 'writer'.
    //
    // It is exactly one load rather than zero because a registry identity may
    // now be MATERIALIZED: the file, when there is one, is the real Agent and
    // outranks the projection, and asking the loader is the only way to find
    // out. Registry-default rows are the fallback for a MISSING file, not a
    // reason to skip the read.
    expect(deps.loadAgent.mock.calls).toEqual([['codex']]);
  });

  test('a slug missing from metadata 404s without burning catalog retries', async () => {
    let revision = 0;
    const getAgentConfigurationRevision = vi.fn(() => {
      revision += 1;
      return revision;
    });
    const { app, deps } = setup({ getAgentConfigurationRevision });

    const response = await app.request('/no-such-agent');
    expect(response.status).toBe(404);
    expect(deps.loadAgent).not.toHaveBeenCalled();
  });

  test('a listed slug whose spec load fails transiently keeps its retries', async () => {
    // Attempt 1: unstable AND the authored agent's file is mid-write
    // (loadAgent throws). Attempt 2: stable and readable. The early-exit
    // for unknown slugs must not swallow this retry (archive#1574).
    const getAgentConfigurationRevision = vi
      .fn()
      .mockReturnValueOnce(7)
      .mockReturnValue(8);
    const loadAgent = vi
      .fn()
      .mockRejectedValueOnce(new Error('mid-write'))
      .mockResolvedValue({ name: 'Writer', prompt: 'Write.' });
    const { app } = setup({ getAgentConfigurationRevision, loadAgent });

    const body = await json(await app.request('/writer'));
    expect(body.success).toBe(true);
    expect(body.data.slug).toBe('writer');
    expect(body.catalogState).toBeUndefined();
    expect(loadAgent).toHaveBeenCalledTimes(2);
  });

  test('a delayed older stable read cannot clobber a fresher cached catalog', async () => {
    const metadataFull = [
      { slug: 'station', name: 'Station' },
      { slug: 'writer', name: 'Writer' },
    ];
    const metadataShrunk = [{ slug: 'station', name: 'Station' }];
    let revisionValue = 10;
    let metadataValue = metadataFull;
    const listAgents = vi.fn(async () => metadataValue);
    const getAgentConfigurationRevision = vi.fn(() => revisionValue);
    const { app } = setup({
      listAgents,
      getAgentConfigurationRevision,
      getDefaultAgentIds: vi.fn().mockResolvedValue(new Set(['station'])),
    });

    // Fresh snapshot at revision 10 with both agents.
    const fresh = await json(await app.request('/'));
    expect(fresh.data).toHaveLength(2);

    // A straggler that captured revision 9 (pre-change) finishes later with
    // different content: its stable read must NOT replace the rev-10 cache.
    revisionValue = 9;
    metadataValue = metadataShrunk;
    await json(await app.request('/'));

    // Runtime goes unstable: the served cache must still be the rev-10 one.
    let drift = 100;
    getAgentConfigurationRevision.mockImplementation(() => {
      drift += 1;
      return drift;
    });
    const reconciling = await json(await app.request('/'));
    expect(reconciling.catalogState).toBe('reconciling');
    expect(reconciling.data).toHaveLength(2);
  });

  test('an expired cache degrades honestly instead of serving ancient data', async () => {
    let unstable = false;
    let revision = 0;
    const getAgentConfigurationRevision = vi.fn(() => {
      if (unstable) {
        revision += 1;
        return revision;
      }
      return 5;
    });
    const { app } = setup({ getAgentConfigurationRevision });

    await json(await app.request('/'));
    unstable = true;

    const realNow = Date.now();
    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => realNow + 6 * 60_000);
    try {
      const body = await json(await app.request('/'));
      expect(body.catalogState).toBe('reconciling');
      expect(body.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            available: false,
            unavailableReason: CATALOG_REFRESHING_REASON,
          }),
        ]),
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('authored definition fingerprints survive binding and icon changes but distinguish changed capabilities', async () => {
    let spec: AgentSpec = {
      name: 'Writer',
      prompt: 'Write.',
      skills: ['review'],
      tools: { mcpServers: ['editor'] },
      commands: {
        revise: {
          name: 'revise',
          description: 'Review',
          prompt: 'Revise carefully.',
        },
      },
    };
    const { app } = setup({
      loadAgent: async (slug: string) => {
        if (slug === 'writer') return spec;
        throw new Error('No authored Agent');
      },
    });
    const read = async () =>
      (
        await json<{ data: EnrichedAgentProjection }>(
          await app.request('/writer'),
        )
      ).data;
    const initial = await read();
    const original = initial.definitionFingerprint;
    expect(initial.profileCapabilities).toEqual([
      'instructions',
      'skills',
      'toolServers',
    ]);
    expect(initial.unsupportedProfileCapabilities).toEqual([]);
    expect(original).toMatch(/^sha256:[0-9a-f]{64}$/);
    spec = {
      ...spec,
      execution: { agentConnectionId: engineConnectionId('codex') },
      icon: 'different-icon',
      provenance: {
        origin: 'engine-detection',
        engineId: 'codex',
        detectedAt: '2026-10-09T00:00:00Z',
      },
    };
    const codex = await read();
    expect(codex.definitionFingerprint).toBe(original);
    expect(codex.unsupportedProfileCapabilities).toEqual(['skills']);
    spec = {
      ...spec,
      commands: {
        revise: {
          name: 'revise',
          description: 'Review',
          prompt: 'Rewrite the meaning.',
        },
      },
    };
    expect((await read()).definitionFingerprint).not.toBe(original);
    spec = {
      ...spec,
      execution: { agentConnectionId: engineConnectionId('unknown-engine') },
    };
    expect((await read()).unsupportedProfileCapabilities).toBeUndefined();
    const catalog = await json<{ data: EnrichedAgentProjection[] }>(
      await app.request('/'),
    );
    expect(
      catalog.data.find((agent) => agent.slug === 'codex')
        ?.definitionFingerprint,
    ).toBeUndefined();
    expect(
      catalog.data.find((agent) => agent.slug === 'codex')?.executionDefault,
    ).toBe(true);
  });

  test('lists exact registry defaults even when their engine is unavailable', async () => {
    const { app } = setup();
    const body = await json(await app.request('/'));

    expect(body.success).toBe(true);
    expect(body.data.map((agent: any) => agent.slug)).toEqual([
      'station',
      'codex',
      'writer',
    ]);
    expect(
      body.data.find((agent: any) => agent.slug === 'station'),
    ).toMatchObject({
      engineDefault: true,
      engineId: 'station',
      engineDisplayName: 'Station',
    });
    expect(
      body.data.find((agent: any) => agent.slug === 'codex'),
    ).toMatchObject({
      engineDefault: true,
      engineId: 'codex',
      engineDisplayName: 'Codex',
      execution: { agentConnectionId: 'codex' },
      available: false,
      // archive#3027: the authored-spec gate outranks connection status —
      // an engine default without an authored Agent is unavailable whether
      // or not its engine connection is up.
      unavailableReason: expect.stringMatching(
        /no authored Agent definition.*creating an Agent/i,
      ),
      unavailableFix: { kind: 'connection-broken', target: 'codex' },
    });
    // The enable remedy requires a USABLE connection: this fixture's codex
    // connection is 'disconnected', so offering one-click Enable would
    // overclaim — the created Agent would be equally unstartable.
    expect(
      body.data.find((agent: any) => agent.slug === 'codex').enable,
    ).toBeUndefined();
    expect(
      body.data.find((agent: any) => agent.slug === 'station').enable,
    ).toBeUndefined();
  });

  test('keeps the Station default Agent unavailable for its existing concrete readiness reason', async () => {
    const reason = 'No enabled LLM provider connection is configured.';
    const { app } = setup({
      activeAgents: new Map(),
      getDefaultAgentIds: vi.fn().mockResolvedValue(new Set(['station'])),
      listAgents: vi
        .fn()
        .mockResolvedValue([{ slug: 'station', name: 'Station' }]),
      getRuntimeConnections: vi.fn().mockResolvedValue([]),
      resolveAvailability: vi.fn(() => ({ reason })),
    });

    const body = await json(await app.request('/'));
    expect(body.data).toEqual([
      expect.objectContaining({
        slug: 'station',
        available: false,
        unavailableReason: reason,
        unavailableFix: { kind: 'model-connection' },
      }),
    ]);
    // Station's own default is never an engine-default alias awaiting an
    // authored spec — even unavailable, it must not carry the enable signal.
    expect(body.data[0].enable).toBeUndefined();
  });

  test('the Agent catalog and detail expose the same closed ambiguity diagnosis from live saved configuration', async () => {
    const resolveAvailability = createStationEngineAvailabilityDiagnosisReader({
      getLiveAppConfig: () => ({ defaultModel: 'scripted-selector' }),
      providerService: {
        listProviderConnections: () =>
          ['first', 'second'].map((id) => ({
            id,
            type: 'ollama',
            name: id,
            enabled: true,
            capabilities: ['llm'],
            config: { defaultModel: 'scripted-selector' },
          })),
      },
      connectionService: { checkGatedModelConnectionIds: () => new Map() },
    });
    const { app } = setup({
      activeAgents: new Map(),
      getDefaultAgentIds: vi.fn().mockResolvedValue(new Set(['station'])),
      listAgents: vi
        .fn()
        .mockResolvedValue([{ slug: 'station', name: 'Station' }]),
      getRuntimeConnections: vi.fn().mockResolvedValue([]),
      resolveAvailability,
    });

    const list = await app.request('/');
    const detail = await app.request('/station');
    expect(list.status).toBe(200);
    expect(detail.status).toBe(200);
    const expected = {
      slug: 'station',
      available: false,
      unavailableReason:
        'More than one provider is turned on and Station can’t tell which one to use.',
      unavailableFix: {
        kind: 'model-connection',
        code: 'model_provider_ambiguous',
      },
    };
    expect((await json(list)).data).toEqual([
      expect.objectContaining(expected),
    ]);
    expect((await json(detail)).data).toMatchObject(expected);
  });

  test('does not manufacture an Agent from an unregistered runtime connection', async () => {
    const { app } = setup({
      getRuntimeConnections: vi.fn().mockResolvedValue([
        {
          id: 'orphan-runtime',
          type: 'acp',
          name: 'Orphan',
          status: 'ready',
          enabled: true,
          engineId: 'orphan',
        },
      ]),
    });
    const body = await json(await app.request('/'));
    expect(
      body.data.some((agent: any) => agent.slug === 'orphan-runtime'),
    ).toBe(false);
  });

  test('marks a registry default unavailable with the enable remedy even when its engine is ready (#3027)', async () => {
    // A ready engine connection is not an authored Agent: the symmetric
    // authored-spec gate refuses every non-station engine default until the
    // user enables the engine by creating an Agent for it.
    const { app } = setup({
      getRuntimeConnections: vi.fn().mockResolvedValue([
        {
          id: 'codex',
          type: 'codex',
          name: 'Codex',
          status: 'ready',
          enabled: true,
          engineId: 'codex',
        },
      ]),
    });
    const body = await json(await app.request('/'));
    const codex = body.data.find((agent: any) => agent.slug === 'codex');
    expect(codex.available).toBe(false);
    expect(codex.unavailableReason).toMatch(
      /no authored Agent definition.*creating an Agent/i,
    );
    expect(codex.engineDefault).toBe(true);
    expect(codex.enable).toEqual({ engineConnectionId: 'codex' });
    // The promoted engine agent stays a plain engine identity. The selected
    // built-in Station agent (not this record) owns station-control.
    expect(codex.toolsConfig).toBeUndefined();
  });

  test('an engine the managed policy disallows, with no Agent of its own, is refused with the policy sentence, not the enable hint (#6095)', async () => {
    const { installManagedEngineLimits } = await import(
      '../../../security/managed-engine-limits.js'
    );
    const { parseManagedPolicyDocument, summarizeManagedPolicy } = await import(
      '@kontourai/station-contracts/managed-policy'
    );
    const parsed = parseManagedPolicyDocument({
      schemaVersion: 1,
      organization: 'Acme',
      limits: { engines: { allowed: ['claude', 'station-agent'] } },
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    installManagedEngineLimits({
      document: parsed.document,
      summary: summarizeManagedPolicy(parsed.document),
    });
    try {
      // The connection inspector reads a disallowed engine as turned off.
      const { app } = setup({
        getRuntimeConnections: vi.fn().mockResolvedValue([
          {
            id: 'codex',
            type: 'codex',
            name: 'Codex',
            status: 'ready',
            enabled: false,
            engineId: 'codex',
          },
        ]),
      });
      const body = await json(await app.request('/'));
      const codex = body.data.find((agent: any) => agent.slug === 'codex');
      expect(codex).toMatchObject({
        available: false,
        unavailableFix: { kind: 'policy', target: 'codex' },
      });
      expect(codex.unavailableReason).toContain(
        "Acme's policy manages which engines run on this computer: codex is not allowed",
      );
      expect(codex.unavailableReason).not.toMatch(/Enable this engine/);
      expect(codex.enable).toBeUndefined();
    } finally {
      installManagedEngineLimits(null);
    }
  });

  test('control: an engine the person turned off, with no Agent of its own, keeps the authored-Agent reason', async () => {
    const { app } = setup({
      getRuntimeConnections: vi.fn().mockResolvedValue([
        {
          id: 'codex',
          type: 'codex',
          name: 'Codex',
          status: 'ready',
          enabled: false,
          engineId: 'codex',
        },
      ]),
    });
    const body = await json(await app.request('/'));
    const codex = body.data.find((agent: any) => agent.slug === 'codex');
    expect(codex).toMatchObject({
      available: false,
      unavailableFix: { kind: 'engine-disabled', target: 'codex' },
    });
    expect(codex.unavailableReason).toMatch(
      /no authored Agent definition.*creating an Agent/i,
    );
  });

  test('withholds the enable signal when the alias has no bound engine connection (#3027)', async () => {
    // `enable` promises a concrete connection to bind the created Agent to;
    // with the connection gone from the runtime inventory there is nothing
    // honest to offer, so the row keeps only its reason.
    const { app } = setup({
      getRuntimeConnections: vi.fn().mockResolvedValue([]),
    });
    const body = await json(await app.request('/'));
    const codex = body.data.find((agent: any) => agent.slug === 'codex');
    expect(codex.available).toBe(false);
    expect(codex.enable).toBeUndefined();
  });

  test('gets defaults only by their exact public id', async () => {
    const { app } = setup();
    const exactPublicPath = '/codex';
    // This retired pre-unification alias is intentionally negative. Keep the
    // explicit inequality guard so a bulk identity replacement cannot silently
    // turn both requests into the same public route again.
    const retiredInternalPath = '/codex-runtime';
    expect(retiredInternalPath).not.toBe(exactPublicPath);

    const exact = await app.request(exactPublicPath);
    const internal = await app.request(retiredInternalPath);
    expect(exact.status).toBe(200);
    expect((await json(exact)).data.slug).toBe('codex');
    expect(internal.status).toBe(404);
  });

  test('returns authored Agent data when optional detail attribution stalls', async () => {
    vi.useFakeTimers();
    try {
      let reportAttributionStarted: () => void = () => {};
      const attributionStarted = new Promise<void>((resolve) => {
        reportAttributionStarted = resolve;
      });
      const { app, deps } = setup({
        getRuntimeConnections: vi.fn(() => {
          reportAttributionStarted();
          return new Promise<never>(() => {});
        }),
      });

      const responsePromise = app.request('/writer');
      await attributionStarted;
      await vi.advanceTimersByTimeAsync(1_000);
      const response = await responsePromise;
      const body = await json(response);

      expect(response.status).toBe(200);
      expect(body.data).toMatchObject({
        slug: 'writer',
        name: 'Writer',
        prompt: 'Write.',
      });
      expect(deps.logger.warn).toHaveBeenCalledWith(
        'Runtime connection attribution timed out; continuing without it',
        { timeoutMs: 1_000 },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test('does not mark a bound external Agent unavailable when detail attribution stalls', async () => {
    vi.useFakeTimers();
    try {
      let reportAttributionStarted: () => void = () => {};
      const attributionStarted = new Promise<void>((resolve) => {
        reportAttributionStarted = resolve;
      });
      const { app } = setup({
        getRuntimeConnections: vi.fn(() => {
          reportAttributionStarted();
          return new Promise<never>(() => {});
        }),
      });

      const responsePromise = app.request('/codex');
      await attributionStarted;
      await vi.advanceTimersByTimeAsync(1_000);
      const body = await json(await responsePromise);

      expect(body.success).toBe(true);
      expect(body.data).toMatchObject({
        slug: 'codex',
        execution: { agentConnectionId: 'codex' },
      });
      expect(body.data.available).toBeUndefined();
      expect(body.data.unavailableReason).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test('projects an exact default binding without loading an authored spec', async () => {
    const { app, deps } = setup();
    const response = await app.request('/codex/binding');
    expect(response.status).toBe(200);
    expect((await json(response)).data).toEqual({
      agentConnectionId: 'codex',
      engineId: 'codex',
    });
    expect(deps.loadAgent).not.toHaveBeenCalledWith('codex');
  });

  describe('external readiness requires an enabled ready external engine', () => {
    const readyCodex = {
      id: engineConnectionId('codex'),
      name: 'Codex',
      enabled: true,
      status: 'ready',
      engineId: engineId('codex'),
    };
    const boundSpec = {
      name: 'Codex',
      prompt: '',
      execution: { agentConnectionId: engineConnectionId('codex') },
    };
    test.each([
      {
        row: 'an enabled ready external engine',
        spec: boundSpec,
        connection: readyCodex,
        expected: true,
      },
      {
        row: 'a disabled engine',
        spec: boundSpec,
        connection: { ...readyCodex, enabled: false },
        expected: false,
      },
      {
        row: 'a degraded engine',
        spec: boundSpec,
        connection: { ...readyCodex, status: 'degraded' },
        expected: false,
      },
      {
        row: "Station's own engine",
        spec: boundSpec,
        connection: { ...readyCodex, engineId: engineId('station') },
        expected: false,
      },
      {
        row: 'an unbound spec',
        spec: { name: 'Codex', prompt: '' },
        connection: readyCodex,
        expected: false,
      },
    ])('$row -> $expected', ({ spec, connection, expected }) => {
      expect(
        isHonestlyAvailableConnectedAgent(
          spec,
          new Map([['codex', connection]]),
        ),
      ).toBe(expected);
    });
  });

  test('surfaces adapter readiness evidence for an authored bound Agent; the authored-spec gate outranks it for an engine default (#3027)', async () => {
    const { app } = setup({
      loadAgent: vi.fn(async (slug: string) => {
        if (slug === 'writer')
          return {
            name: 'Writer',
            prompt: 'Write.',
            execution: { agentConnectionId: engineConnectionId('codex') },
          };
        throw new Error('registry defaults are not stored as authored Agents');
      }),
      getRuntimeConnections: vi.fn().mockResolvedValue([
        {
          id: 'codex',
          type: 'codex',
          name: 'Codex',
          status: 'missing_prerequisites',
          enabled: true,
          engineId: 'codex',
          readinessReason: 'Codex CLI was not found on PATH.',
        },
      ]),
    });

    const body = await json(await app.request('/'));
    // An authored Agent bound to the broken engine keeps the concrete
    // adapter readiness evidence, never a generic default-Agent reason.
    const writer = body.data.find((agent: any) => agent.slug === 'writer');
    expect(writer).toMatchObject({
      available: false,
      unavailableReason: 'Codex CLI was not found on PATH.',
    });
    // An authored Agent unavailable for a connection reason is not
    // enableable — enabling creates an Agent, which this row already is.
    expect(writer.enable).toBeUndefined();
    // The spec-less engine default is unavailable for the authored-spec
    // reason regardless of adapter state (archive#3027).
    const codexAlias = body.data.find((agent: any) => agent.slug === 'codex');
    expect(codexAlias).toMatchObject({
      available: false,
      unavailableReason: expect.stringMatching(
        /no authored Agent definition.*creating an Agent/i,
      ),
    });
    // A connection with missing prerequisites is not usable, so the alias
    // must not offer one-click Enable over it (fix the connection first).
    expect(codexAlias.enable).toBeUndefined();
  });

  test('a provider warning on the bound connection leaves the agent available', async () => {
    const id = engineConnectionId('work');
    const routeFailures = [
      { model: 'codex/example', reason: 'limit' as const },
    ];
    const { app } = setup({
      loadAgent: async () => ({
        name: 'Writer',
        prompt: 'Write.',
        execution: { agentConnectionId: id, modelId: 'codex/example' },
      }),
      getRuntimeConnections: async () => [
        runtimeConnectionSummary({
          id,
          name: 'OpenCode',
          type: 'acp',
          enabled: true,
          status: 'ready',
          config: { engineId: 'opencode', provider: 'opencode' },
          routeFailures,
          parseEngineId,
        }),
      ],
    });
    const { data } = await json(await app.request('/'));
    const writer = data.find(
      (agent: EnrichedAgentProjection) => agent.slug === 'writer',
    );
    expect(writer.routeFailures).toEqual(routeFailures);
    expect(writer.available).not.toBe(false);
    expect(writer.signInExpired).toBeUndefined();
  });

  test('an expired sign-in is said, and the Agent may still be tried', async () => {
    const { app } = setup({
      loadAgent: vi.fn(async () => ({
        name: 'Writer',
        prompt: 'Write.',
        execution: { agentConnectionId: engineConnectionId('codex') },
      })),
      getRuntimeConnections: vi.fn().mockResolvedValue([
        {
          id: 'codex',
          type: 'codex',
          name: 'Codex',
          status: 'missing_prerequisites',
          enabled: true,
          engineId: 'codex',
          signInRefused: true,
        },
      ]),
    });
    const { data } = await json(await app.request('/'));
    const writer = data.find((agent: any) => agent.slug === 'writer');
    expect(writer.available).not.toBe(false);
    expect(writer.signInExpired).toEqual({
      engineConnectionId: 'codex',
      reason: 'Codex\u2019s sign-in has expired.',
    });
  });

  // The opencode-delegate-readiness live defect: an ACP connection whose
  // initialize handshake had failed still reached `catalog-ready` evidence
  // (its capability inventory freshness was live), so the catalog refused the
  // bound Agent — and `station delegate` printed the evidence summary's
  // POSITIVE sentence, "A live model or capability catalog is available.", as
  // the rejection. The refusal must say that the engine is not ready, and
  // where the reason is: what the check recorded can hold a path or a program's
  // own output, which is for the engine's page.
  test.each([
    "OpenCode didn't answer within a minute.",
    'Station could not start /private/tmp/station-home/bin/opencode: it is not installed, or not runnable, on the computer Station runs on. Install it there, then check the engine again.',
    'OpenCode stopped before it finished starting. It said: Error: EACCES open C:\\Users\\someone\\config.json',
  ])(
    'refuses a proven-nothing engine in one plain sentence (%s)',
    async (initializeFailure) => {
      // The REAL evidence derivation and projection feed the route, so the
      // positive summary really is what the connection carries.
      const connection = acpAgentConnection({
        status: 'degraded',
        config: { engineId: 'acp', readinessReason: initializeFailure },
      });
      const evidence = deriveConnectionReadinessEvidence(
        connection,
        null,
        new Date('2026-09-20T12:00:00.000Z'),
      );
      // Discriminating precondition: the live catalog earns `catalog-ready`,
      // whose summary is the affirmative sentence that shipped as the refusal.
      expect(evidence.level).toBe('catalog-ready');
      expect(evidence.summary).toBe(
        'A live model or capability catalog is available.',
      );
      const { app } = setup({
        loadAgent: vi.fn(async (slug: string) => {
          if (slug === 'writer')
            return {
              name: 'Writer',
              prompt: 'Write.',
              execution: { agentConnectionId: engineConnectionId('opencode') },
            };
          throw new Error(
            'registry defaults are not stored as authored Agents',
          );
        }),
        getRuntimeConnections: vi.fn().mockResolvedValue([
          runtimeConnectionSummary({
            ...connection,
            readinessEvidence: evidence,
            parseEngineId: (value) => value as never,
          }),
        ]),
      });

      const body = await json(await app.request('/'));
      const writer = body.data.find((agent: any) => agent.slug === 'writer');
      expect(writer.available).toBe(false);
      expect(writer.unavailableReason).toBe(OPENCODE_NOT_READY);
      // The contradiction that shipped is gone.
      expect(writer.unavailableReason).not.toContain(
        'A live model or capability catalog is available',
      );
      expect(writer.unavailableFix).toEqual({
        kind: 'connection-broken',
        target: 'opencode',
      });
    },
  );

  test('a readiness summary that names a failure still travels verbatim', () => {
    const refusal = externalEngineUnavailable(
      'codex',
      new Map([
        [
          'codex',
          {
            id: 'codex',
            name: 'Codex',
            type: 'codex',
            enabled: true,
            status: 'missing_prerequisites',
            readinessReason: 'Codex CLI was not found on PATH.',
            readinessLevel: 'discovered',
          },
        ],
      ]) as never,
    );
    expect(refusal.reason).toBe('Codex CLI was not found on PATH.');
  });

  test('the projection carries the evidence level and the connection state reason separately', () => {
    const summary = runtimeConnectionSummary({
      id: 'opencode' as never,
      type: 'acp',
      name: 'OpenCode',
      enabled: true,
      status: 'degraded',
      config: {
        engineId: 'acp',
        readinessReason: "OpenCode didn't answer within a minute.",
      },
      readinessEvidence: {
        level: 'catalog-ready',
        summary: 'A live model or capability catalog is available.',
      },
      parseEngineId: (value) => value as never,
    });
    expect(summary.readinessLevel).toBe('catalog-ready');
    expect(summary.readinessReason).toBe(
      'A live model or capability catalog is available.',
    );
    expect(summary.stateReason).toBe("OpenCode didn't answer within a minute.");
  });

  // The level alone cannot tell a failure summary from an observation
  // summary: a fresh failed smoke keeps `catalog-ready` (capability freshness
  // is live), so the refusal must carry the smoke's own reason, not the
  // generic proof sentence. Runs the REAL evidence derivation.
  test('a fresh failed smoke at catalog-ready keeps its failure summary verbatim', () => {
    const connection = acpAgentConnection();
    const smoke: StoredConnectionSmokeResult = {
      evidenceVersion: 2,
      connectionId: connection.id,
      configurationFingerprint: 'a'.repeat(64),
      status: 'failed',
      testedAt: '2026-09-20T11:59:00.000Z',
      freshUntil: '2026-09-21T11:59:00.000Z',
      provider: 'opencode',
      durationMs: 1200,
      reasonCode: 'turn-failed',
      reason: 'The engine exited before producing a turn.',
      action: 'Check the engine logs, then smoke it again.',
      turnLimit: 1,
    };
    const evidence = deriveConnectionReadinessEvidence(
      connection,
      smoke,
      new Date('2026-09-20T12:00:00.000Z'),
    );
    expect(evidence.level).toBe('catalog-ready');
    expect(evidence.summary).toBe('The engine exited before producing a turn.');
    const summary = runtimeConnectionSummary({
      ...connection,
      readinessEvidence: evidence,
      parseEngineId: (value) => value as never,
    });
    expect(summary.summaryNamesFailure).toBe(true);
    const refusal = externalEngineUnavailable(
      summary.id,
      new Map([[summary.id, summary]]),
    );
    expect(refusal.reason).toBe('The engine exited before producing a turn.');
    expect(refusal.fix).toEqual({
      kind: 'connection-broken',
      target: connection.id,
    });
    // It answered, if not as asked: nobody is refused a chat for that.
    expect(
      runtimeConnectionSummary({
        ...connection,
        readinessEvidence: deriveConnectionReadinessEvidence(
          connection,
          { ...smoke, reasonCode: 'unexpected-response' },
          new Date('2026-09-20T12:00:00.000Z'),
        ),
        parseEngineId: (value) => value as never,
      }).summaryNamesFailure,
    ).toBe(false);
  });

  // Same class, check receipts: `unreachable` inside its grace window and
  // `catalog-unavailable` both keep `prerequisite-ready`, and both summaries
  // name a failure — they must not be replaced by the proof sentence.
  test('unreachable and catalog-unavailable receipts keep their summaries verbatim', () => {
    const connection = acpAgentConnection({
      runtimeCatalog: { source: 'none', models: [], builtInModels: [] },
    });
    const unreachable = deriveConnectionReadinessEvidence(
      connection,
      null,
      new Date('2026-09-20T12:00:00.000Z'),
      {
        status: 'unreachable',
        checkedAt: '2026-09-20T11:59:00.000Z',
        retrying: true,
        reason: 'getaddrinfo EAI_AGAIN catalog.example.invalid',
      },
    );
    expect(unreachable.level).toBe('prerequisite-ready');
    const summary = runtimeConnectionSummary({
      ...connection,
      readinessEvidence: unreachable,
      parseEngineId: (value) => value as never,
    });
    expect(summary.summaryNamesFailure).toBe(true);
    const refusal = externalEngineUnavailable(
      summary.id,
      new Map([[summary.id, summary]]),
    );
    expect(refusal.reason).toBe(
      'getaddrinfo EAI_AGAIN catalog.example.invalid',
    );

    const catalogMissing = deriveConnectionReadinessEvidence(
      connection,
      null,
      new Date('2026-09-20T12:00:00.000Z'),
      {
        status: 'catalog-unavailable',
        checkedAt: '2026-09-20T11:59:00.000Z',
        reason: 'Model catalog request failed with HTTP 404.',
        source: 'catalog-discovery',
      },
    );
    expect(catalogMissing.level).toBe('prerequisite-ready');
    const missingSummary = runtimeConnectionSummary({
      ...connection,
      readinessEvidence: catalogMissing,
      parseEngineId: (value) => value as never,
    });
    const missingRefusal = externalEngineUnavailable(
      missingSummary.id,
      new Map([[missingSummary.id, missingSummary]]),
    );
    expect(missingRefusal.reason).toBe(
      'Model catalog request failed with HTTP 404.',
    );
  });

  test('an engine nobody has checked yet gets the same sentence', () => {
    const summary = {
      id: 'opencode',
      name: 'OpenCode',
      type: 'acp',
      enabled: true,
      status: 'error',
      readinessReason: 'A live model or capability catalog is available.',
      readinessLevel: 'catalog-ready',
    } as never;
    expect(
      externalEngineUnavailable('opencode', new Map([['opencode', summary]]))
        .reason,
    ).toBe(OPENCODE_NOT_READY);
  });

  // The remaining observation-only level: a fresh PASSED smoke outranks an
  // older failed check, so `deriveConnectionReadinessEvidence` returns
  // `smoke-passed` — whose canned summary is affirmative — while the
  // connection's CURRENT status can be bad (typed `error`; stringly
  // `disconnected` producers take the same path). Neither the passing
  // summary nor the "has not completed a chat yet"
  // sentence is truthful there: the engine DID prove a chat turn, and its
  // current state is what failed. Runs the REAL evidence derivation; the
  // route request is the exact projection `station delegate` reads.
  test.each([undefined, 'OpenCode initialization timed out after 10000ms.'])(
    'a connection whose current state turned bad after a fresh passed smoke retains its current failure (%s)',
    async (currentReason) => {
      // `error` is the typed-valid current state (e.g. an auth failure observed
      // after the smoke); stringly `disconnected` producers take the same
      // fall-through via the status switch below.
      const connection = acpAgentConnection({ status: 'error' });
      if (currentReason) connection.config.readinessReason = currentReason;
      const smoke: StoredConnectionSmokeResult = {
        evidenceVersion: 2,
        connectionId: connection.id,
        configurationFingerprint: 'b'.repeat(64),
        status: 'passed',
        testedAt: '2026-09-20T11:50:00.000Z',
        freshUntil: '2026-09-21T11:50:00.000Z',
        provider: 'opencode',
        durationMs: 900,
        turnLimit: 1,
      };
      const evidence = deriveConnectionReadinessEvidence(
        connection,
        smoke,
        new Date('2026-09-20T12:00:00.000Z'),
        {
          status: 'failed',
          checkedAt: '2026-09-20T11:00:00.000Z',
          reason: 'The provider refused these settings.',
        },
      );
      // The derivation itself is correct: fresh proof outranks the older
      // refusal, and the summary is affirmative.
      expect(evidence.level).toBe('smoke-passed');
      expect(evidence.summary).toBe(
        'A bounded chat smoke completed successfully.',
      );

      const { app } = setup({
        loadAgent: vi.fn(async (slug: string) => {
          if (slug === 'writer')
            return {
              name: 'Writer',
              prompt: 'Write.',
              execution: { agentConnectionId: connection.id },
            };
          throw new Error(
            'registry defaults are not stored as authored Agents',
          );
        }),
        getRuntimeConnections: vi.fn().mockResolvedValue([
          runtimeConnectionSummary({
            ...connection,
            readinessEvidence: evidence,
            parseEngineId: (value) => value as never,
          }),
        ]),
      });

      const body = await json(await app.request('/'));
      const writer = body.data.find((agent: any) => agent.slug === 'writer');
      expect(writer.available).toBe(false);
      // The current state is the refusal — never the passing summary, and
      // never a false claim that the engine never proved a chat turn.
      expect(writer.unavailableReason).toBe(
        currentReason
          ? OPENCODE_NOT_READY
          : 'OpenCode failed its readiness check.',
      );
      expect(writer.unavailableFix).toEqual({
        kind: 'connection-broken',
        target: connection.id,
      });
      expect(writer.unavailableReason).not.toContain('completed successfully');
      expect(writer.unavailableReason).not.toContain(
        'has not completed a chat',
      );
    },
  );

  test('keeps a custom dependent visible and invalid after its engine default is deleted', async () => {
    const home = mkdtempSync(join(tmpdir(), 'station-agent-dependent-'));
    homes.push(home);
    const configLoader = new ConfigLoader({ projectHomeDir: home });
    await registerEngineConnection(configLoader, 'codex');
    await configLoader.createAgent({
      name: 'Writer',
      prompt: 'Write.',
      execution: { agentConnectionId: engineConnectionId('codex') },
    });

    await unregisterEngineConnection(configLoader, 'codex');

    const registry = await loadOrCreateAgentRegistry(configLoader);
    const authoredAgents = await configLoader.listAgents();
    const metadata = [
      ...registry.defaultAgents.map((entry) => ({
        slug: entry.id,
        name: entry.id === 'station' ? 'Station' : entry.id,
        ...(entry.kind === 'engine-connection'
          ? {
              execution: {
                agentConnectionId: entry.engineConnectionId,
              },
            }
          : {}),
      })),
      ...authoredAgents,
    ];
    const app = createEnrichedAgentRoutes({
      agentMetadataMap: new Map(metadata.map((agent) => [agent.slug, agent])),
      activeAgents: new Map(),
      loadAgent: (slug: string) => configLoader.loadAgent(slug),
      listAgents: async () => metadata,
      getDefaultAgentIds: async () =>
        new Set(registry.defaultAgents.map((entry) => entry.id)),
      defaultModel: 'managed-default',
      defaultTools: { mcpServers: ['station-control'], autoApprove: [] },
      getRuntimeConnections: async () => [],
      reloadAgents: async () => undefined,
      logger: { warn: vi.fn(), error: vi.fn() },
    } as any);

    const body = await json(await app.request('/'));

    expect(body.data.map((agent: any) => agent.slug)).toEqual([
      'station',
      'writer',
    ]);
    expect(
      body.data.find((agent: any) => agent.slug === 'writer'),
    ).toMatchObject({
      execution: { agentConnectionId: 'codex' },
      available: false,
      // archive#3742: a connection id is not a user noun. This branch fires
      // BECAUSE there is no connection record, so there is no name to use
      // either — the sentence says what is true without naming the thing that
      // is not there.
      unavailableReason:
        'The engine this agent runs on is no longer connected.',
    });
  });

  /**
   * archive#3742: every other branch DOES hold the connection record, and the
   * record carries the name its owner gave it. None of them may print the id.
   */
  test('an unavailable engine is named, never identified by its id', () => {
    const cases = [
      { enabled: false, status: 'ready', expected: 'Codex CLI is turned off.' },
      {
        enabled: true,
        status: 'missing_prerequisites',
        expected: 'Codex CLI is missing something it needs before it can run.',
      },
      {
        enabled: true,
        status: 'degraded',
        expected: 'Codex CLI is only partly working.',
      },
      {
        enabled: true,
        status: 'error',
        expected: 'Codex CLI failed its readiness check.',
      },
      {
        enabled: true,
        status: 'disconnected',
        expected: 'Codex CLI is disconnected.',
      },
      {
        enabled: true,
        status: 'unavailable',
        expected: 'Codex CLI is unavailable.',
      },
      {
        enabled: true,
        status: 'unprobed',
        expected: 'Codex CLI has not been checked yet.',
      },
      {
        enabled: true,
        status: 'something-new',
        expected: 'Codex CLI is not ready.',
      },
    ];
    for (const testCase of cases) {
      const reason = externalEngineUnavailable(
        'codex',
        new Map([
          [
            'codex',
            {
              id: 'codex',
              name: 'Codex CLI',
              type: 'codex',
              enabled: testCase.enabled,
              status: testCase.status,
              capabilities: ['agent-runtime'],
            },
          ],
        ]) as never,
      ).reason;
      expect(reason).toBe(testCase.expected);
      expect(reason).not.toContain("'codex'");
    }
  });
  // archive#2845: the readiness derivation asks for the adapter
  // `provider`, and the agreement test supplies it by hand. That leaves the
  // one thing production actually depends on untested — the projection from a
  // live runtime connection to the summary this route consumes. The first fix
  // added `provider` to a DIFFERENT projection of the same shape, so
  // production still read `undefined` and advertised the alias startable
  // while every hand-supplied test stayed green. This drives the real
  // projection instead.
  test('the runtime-connection projection carries the adapter provider, not just the runtime type', () => {
    // `type` and `config.provider` differ so reading the type as the
    // provider cannot pass.
    const summary = runtimeConnectionSummary({
      id: 'opencode' as never,
      type: 'acp-runtime',
      name: 'OpenCode',
      enabled: true,
      status: 'ready',
      config: { provider: 'opencode', engineId: 'opencode' },
      parseEngineId: (value) => value as never,
    });

    // `type` is a runtime selector and is NOT the provider — reading it as
    // one is the mistake this pins.
    expect(summary.type).toBe('acp-runtime');
    expect(summary.provider).toBe('opencode');
  });

  test('the runtime-connection projection leaves provider undefined when the config carries none', () => {
    const summary = runtimeConnectionSummary({
      id: 'opencode' as never,
      type: 'acp-runtime',
      name: 'OpenCode',
      enabled: true,
      status: 'ready',
      config: {},
      parseEngineId: (value) => value as never,
    });

    expect(summary.provider).toBeUndefined();
  });
});

describe('the built-in engine selection is the RUNTIME projection (#3662 review HIGH-3)', () => {
  /**
   * The route's `loadAgent`/`listAgents` deps are `AgentService.getAgent` /
   * `AgentService.listAgents`, exactly as `runtime-routes.ts` wires them.
   *
   * That composition IS the fix: an earlier version applied the
   * Station-identity overlay inside this route, so these tests passed while
   * two other readers of the same records (`/:slug/binding` and the
   * save-response validation) saw the raw file. Injecting a hand-projected
   * `loadAgent` here would test the fixture, not the seam.
   */
  function serviceBackedDeps(options: {
    agentMetadataMap: Map<string, unknown>;
    storedMetadata: Array<Record<string, unknown>>;
    loadAgent: (slug: string) => Promise<Record<string, unknown>>;
  }) {
    const configLoader = {
      listAgents: async () => options.storedMetadata,
      loadAgent: options.loadAgent,
      loadACPConfig: async () => ({ connections: [] }),
    };
    const service = new AgentService(
      configLoader as never,
      { findLayoutsUsingAgent: () => [] } as never,
      new Map(),
      options.agentMetadataMap as never,
      new Map(),
      { warn: vi.fn(), error: vi.fn() },
    );
    return {
      agentMetadataMap: options.agentMetadataMap,
      loadAgent: (slug: string) => service.getAgent(slug),
      listAgents: () => service.listAgents(),
    };
  }

  /**
   * A home whose `builtinAgentEngineConnectionId` names Codex. The runtime
   * resolves that per boot, builds NO Station instance, and records the
   * binding under its internal `default` key — the persisted
   * `agents/station/agent.json` is (correctly) unbound, because the binding
   * is derived from live readiness and must not be frozen into the record.
   */
  function codexBuiltinHome(overrides: Record<string, unknown> = {}) {
    const runtimeDefault = {
      slug: 'default',
      name: 'Station',
      execution: { agentConnectionId: engineConnectionId('codex') },
    };
    const metadata = [
      { slug: 'station', name: 'Station' },
      { slug: 'codex', name: 'Codex' },
    ];
    return setup({
      // The Station instance was deliberately NOT built.
      activeAgents: new Map(),
      ...serviceBackedDeps({
        agentMetadataMap: new Map<string, unknown>([
          ...metadata.map((agent) => [agent.slug, agent] as const),
          ['default', runtimeDefault],
        ]),
        storedMetadata: metadata,
        // The persisted record: healed, unbound, exactly as archive#3662 leaves it.
        loadAgent: async (slug: string) => {
          if (slug === 'station') return { name: 'Station', prompt: '' };
          throw new Error(`no authored Agent for ${slug}`);
        },
      }),
      getDefaultAgentIds: vi.fn().mockResolvedValue(new Set(['station'])),
      getRuntimeConnections: vi.fn().mockResolvedValue([
        {
          id: 'codex',
          type: 'codex',
          provider: 'codex',
          name: 'Codex',
          status: 'ready',
          enabled: true,
          engineId: engineId('codex'),
        },
      ]),
      ...overrides,
    });
  }

  test('the catalog reports Codex, not Station, for the Station Agent', async () => {
    // Before this fix the catalog preferred the unbound persisted record, so
    // it advertised Station-engine execution on a home deliberately
    // configured for Codex — and `resolveExecutionTarget`, which resolves
    // through this very projection, would have dispatched into a Station
    // runtime that was never built.
    const { app } = codexBuiltinHome();
    const body = await json(await app.request('/station'));

    expect(body.data.execution).toEqual({
      agentConnectionId: 'codex',
    });
    expect(body.data.engineId).toBe('codex');
    expect(body.data.engineDisplayName).toBe('Codex');
    // And it is launchable through that engine rather than unavailable.
    expect(body.data.available).not.toBe(false);
  });

  test('never chips itself "Station" when the runtime bound it elsewhere', async () => {
    // Found live: the detail read bounds connection attribution, and when it
    // is unavailable the payload used to assert Station from the SLUG alone —
    // so a home configured for Codex showed `execution.agentConnectionId:
    // 'codex'` beside an engine chip reading "Station".
    // Attribution really is unavailable here, so the payload takes the
    // connection-less fallback while the runtime binding is still Codex.
    const { app } = codexBuiltinHome({
      getRuntimeConnections: vi
        .fn()
        .mockRejectedValue(new Error('connection attribution unavailable')),
    });
    const response = await app.request('/station');
    expect(response.status).toBe(200);
    const body = await json(response);
    expect(body.data.execution).toEqual({ agentConnectionId: 'codex' });
    // Attribution is unavailable, so the payload names no engine at all:
    // neither the slug-derived Station nor any other guessed value.
    expect(body.data).not.toHaveProperty('engineId');
    expect(body.data).not.toHaveProperty('engineDisplayName');
  });

  test('the list projection agrees with the detail read', async () => {
    const { app } = codexBuiltinHome();
    const body = await json(await app.request('/'));
    const station = (body.data as Array<Record<string, any>>).find(
      (agent) => agent.slug === 'station',
    );
    expect(station?.execution).toEqual({ agentConnectionId: 'codex' });
  });

  test('an UNHEALED record is never honoured by the catalog (review MEDIUM-2)', async () => {
    // The heal is a startup write that a read-only home does not get to make.
    // Correctness must not depend on it: the catalog refuses a binding the
    // registry could never have created, so `resolveExecutionTarget` — which
    // resolves through this projection — still dispatches to Station's own
    // engine instead of failing on a connection that cannot exist.
    const metadata = [{ slug: 'station', name: 'Station' }];
    const { app } = setup({
      activeAgents: new Map([['default', {}]]),
      ...serviceBackedDeps({
        agentMetadataMap: new Map<string, unknown>([['station', metadata[0]]]),
        storedMetadata: metadata,
        // Exactly what an unhealed home still has on disk.
        loadAgent: async (slug: string) => {
          if (slug === 'station') {
            return {
              name: 'Station',
              prompt: '',
              execution: {
                agentConnectionId: 'station',
                modelId: 'pinned-model',
              },
            };
          }
          throw new Error(`no authored Agent for ${slug}`);
        },
      }),
      getDefaultAgentIds: vi.fn().mockResolvedValue(new Set(['station'])),
      getRuntimeConnections: vi.fn().mockResolvedValue([]),
    });

    const body = await json(await app.request('/station'));
    expect(body.data.execution).toEqual({ modelId: 'pinned-model' });
    expect(body.data.engineId).toBe('station');
    expect(body.data.available).not.toBe(false);
  });

  test('GET /:slug/binding answers from the same projection (delta M2)', async () => {
    // The endpoint `station chat` reads to choose its managed-vs-external
    // session read model. An earlier version rebuilt it from the raw record, so
    // it answered "unbound" — Station's own engine — on the very home the
    // catalog was correctly reporting as Codex, and the CLI picked the wrong
    // read model for every session on that home.
    const { app } = codexBuiltinHome();
    const response = await app.request('/station/binding');

    expect(response.status).toBe(200);
    expect((await json(response)).data).toEqual({
      agentConnectionId: 'codex',
      engineId: 'codex',
    });
  });

  test('GET /:slug/binding never returns the impossible station binding', async () => {
    // The unwritable-home case: the record still says `station`, an engine
    // connection that structurally cannot exist, and the CLI would have been
    // handed it verbatim.
    const metadata = [{ slug: 'station', name: 'Station' }];
    const { app } = setup({
      activeAgents: new Map([['default', {}]]),
      ...serviceBackedDeps({
        agentMetadataMap: new Map<string, unknown>([['station', metadata[0]]]),
        storedMetadata: [
          {
            slug: 'station',
            name: 'Station',
            execution: { agentConnectionId: 'station' },
          },
        ],
        loadAgent: async () => ({
          name: 'Station',
          prompt: '',
          execution: { agentConnectionId: 'station' },
        }),
      }),
      getDefaultAgentIds: vi.fn().mockResolvedValue(new Set(['station'])),
      getRuntimeConnections: vi.fn().mockResolvedValue([]),
    });

    const response = await app.request('/station/binding');
    expect(response.status).toBe(200);
    expect((await json(response)).data).toEqual({});
  });
});

/**
 * #3355: engine attribution through a REAL `ConnectionService`, wired the way
 * `runtime-routes.ts` wires it. A total live inspection used to be the only
 * source of every Agent's `engineId`, so one Adapter failing (or one slow
 * probe on the time-bounded detail read) erased every Agent's engine mark.
 */
describe('engine attribution survives a failed or slow live inspection (#3355)', () => {
  function runtimeAdapter(
    provider: string,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      provider,
      metadata: {
        displayName: provider,
        description: 'runtime',
        capabilities: ['agent-runtime'],
        engineId: provider,
        builtin: true,
      },
      getPrerequisites: vi.fn(async () => []),
      ...overrides,
    };
  }

  /** A plugin Adapter whose projection throws synchronously (no capabilities). */
  function brokenPluginAdapter() {
    return {
      provider: 'muse',
      metadata: {
        displayName: 'Muse',
        description: 'plugin runtime',
        capabilities: undefined,
        engineId: 'muse',
      },
    };
  }

  function wiredRoutes(adapters: unknown[], timeoutMs?: number) {
    const registry: AgentRegistry = {
      version: 2,
      revision: 0,
      // `pi` has an Adapter but is NOT registered: an Agent bound to it must
      // not be attributed an engine the registry does not publish.
      engineConnections: ['codex', 'claude', 'muse', 'kiro'].map((id) => ({
        id: engineConnectionId(id),
      })),
      defaultAgents: [],
    };
    const service = createConnectionServiceForTest(
      {
        listProviderConnections: vi.fn(() => []),
        saveProviderConnection: vi.fn(),
        deleteProviderConnection: vi.fn(),
        checkHealth: vi.fn(),
      },
      () => adapters,
      async () => [
        { id: 'kiro', name: 'Kiro', command: 'kiro', enabled: true },
      ],
      () => ({ connections: [{ id: 'kiro', status: 'available' }] }),
      async () => ({}),
      vi.fn(async (updates: unknown) => updates),
      undefined,
      undefined,
      [],
      undefined,
      { load: async () => registry, register: vi.fn(), unregister: vi.fn() },
    );
    const bindings: Record<string, string> = {
      'codex-dev': 'codex',
      'claude-dev': 'claude',
      'kiro-dev': 'kiro',
      'pi-dev': 'pi',
    };
    const metadata = Object.entries(bindings).map(([slug, connection]) => ({
      slug,
      name: slug,
      execution: { agentConnectionId: engineConnectionId(connection) },
    }));
    const logger = { warn: vi.fn(), error: vi.fn() };
    const app = createEnrichedAgentRoutes({
      agentMetadataMap: new Map(metadata.map((agent) => [agent.slug, agent])),
      activeAgents: new Map(),
      loadAgent: async (slug: string) => ({
        name: slug,
        prompt: 'Work.',
        execution: {
          agentConnectionId: engineConnectionId(bindings[slug]),
        },
      }),
      listAgents: async () => metadata,
      getDefaultAgentIds: async () => new Set<string>(),
      defaultModel: 'managed-default',
      defaultTools: { mcpServers: [], autoApprove: [] },
      // Exactly the production composition in `runtime-routes.ts`.
      getRuntimeConnections: async () =>
        (await service.listRuntimeConnections()).map((connection) =>
          runtimeConnectionSummary({ ...connection, parseEngineId }),
        ),
      getEngineConnectionIdentities: () =>
        service.listEngineConnectionIdentities(),
      ...(timeoutMs !== undefined
        ? { detailAttributionTimeoutMs: timeoutMs }
        : {}),
      logger: logger as any,
    } as any);
    return { app, service, logger };
  }

  function engineIds(rows: Array<{ slug: string; engineId?: string }>) {
    return Object.fromEntries(rows.map((row) => [row.slug, row.engineId]));
  }

  test('one Adapter throwing leaves every other Agent its engine, and ACP keeps acp', async () => {
    const { app, service } = wiredRoutes([
      runtimeAdapter('codex'),
      runtimeAdapter('claude'),
      runtimeAdapter('pi'),
      brokenPluginAdapter(),
    ]);
    // The seam is real: the live inspection itself is unavailable.
    await expect(service.listRuntimeConnections()).rejects.toThrow(
      'Runtime capability inspection unavailable',
    );

    const body = await json(await app.request('/'));

    expect(body.success).toBe(true);
    expect(engineIds(body.data)).toEqual({
      'codex-dev': 'codex',
      'claude-dev': 'claude',
      'kiro-dev': 'acp',
      // Unregistered connection: no engine is invented for it.
      'pi-dev': undefined,
    });
    expect(
      body.data.find((row: { slug: string }) => row.slug === 'kiro-dev'),
    ).toMatchObject({ engineConnectionType: 'acp' });
  });

  test('the binding read answers with the engine while the live inspection fails', async () => {
    const { app } = wiredRoutes([
      runtimeAdapter('codex'),
      brokenPluginAdapter(),
    ]);

    expect((await json(await app.request('/codex-dev/binding'))).data).toEqual({
      agentConnectionId: 'codex',
      engineId: 'codex',
    });
  });

  test('a detail read whose live inspection times out keeps the engine', async () => {
    const { app, logger } = wiredRoutes(
      [
        runtimeAdapter('codex'),
        // A sibling whose probe never settles holds the whole inspection.
        runtimeAdapter('claude', {
          getPrerequisites: () => new Promise(() => undefined),
        }),
      ],
      25,
    );

    const body = await json(await app.request('/codex-dev'));

    expect(logger.warn).toHaveBeenCalledWith(
      'Runtime connection attribution timed out; continuing without it',
      { timeoutMs: 25 },
    );
    expect(body.data).toMatchObject({
      slug: 'codex-dev',
      engineId: 'codex',
      engineConnectionType: 'codex',
    });
  });

  test('a healthy inspection still projects the live display name and readiness', async () => {
    const { app } = wiredRoutes([
      runtimeAdapter('codex'),
      runtimeAdapter('claude'),
    ]);

    const body = await json(await app.request('/'));
    expect(
      body.data.find((row: { slug: string }) => row.slug === 'codex-dev'),
    ).toMatchObject({ engineId: 'codex', engineDisplayName: 'codex' });
  });
});
