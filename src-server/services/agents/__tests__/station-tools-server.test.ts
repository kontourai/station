/**
 * #6067: the Station tools server on an Agent.
 *
 * Two things are proved here against the real session resolver, never a
 * copy of its rules:
 * - the resolver takes on/off and the tool list from the Agent's own
 *   Station tools server (removed gives nothing, a selection gives exactly
 *   that selection and guidance naming only it), and still refuses a
 *   delegated child whose Agent has the server;
 * - the editor's read model says what the resolver does, for every engine
 *   family and every state of the Agent and the Station.
 */
import {
  type AgentSpec,
  STATION_DEFAULT_ORCHESTRATION_TOOLS,
  STATION_ORCHESTRATION_SERVER_ID,
} from '@kontourai/station-contracts/agent';
import {
  type EngineId,
  type ProviderSessionStartInput,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
  STATION_SESSION_TOOLS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { stationOrchestrationAttachment } from '@kontourai/station-shared/mcp-tool-selection';
import { describe, expect, test } from 'vitest';
import {
  agentStationToolsRouteDeps,
  readAgentStationTools,
} from '../../../routes/agents/agent-station-tools.js';
import { builtinStationControlServerPath } from '../../../runtime/bootstrap/station-control-runtime-env.js';
import { stationControlToolCatalog } from '../../../tools/station-control-mcp-server.js';
import { buildOrchestrationSessionSummary } from '../../orchestration/orchestration-session-state.js';
import { createSessionAgentResolver } from '../../orchestration/session-agent-resolution.js';
import { ToolLibraryRefusal } from '../../plugins/tool-library-service.js';
import {
  acceptSubmittedStationTools,
  assertStationToolsSelection,
  attachStationTools,
  detachStationTools,
  stationToolsDeliverable,
  stationToolsForAgent,
} from '../station-tools-server.js';

const SET = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];
const ID = STATION_ORCHESTRATION_SERVER_ID;
const THREE = ['read_conversation', 'delegate_task', 'get_task'];
const RECORD = { version: 1, tools: 'orchestration' } as const;

const stationControl = async (id: string): Promise<ToolDef | null> =>
  id === 'station-control'
    ? ({
        id,
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
      } as ToolDef)
    : null;

/** The resolver a running Station builds, over one Agent. */
const resolverFor = (spec: Partial<AgentSpec>, enabled = true) =>
  createSessionAgentResolver({
    stationDefaultToolsEnabled: () => enabled,
    loadAgentSpec: async () =>
      ({ name: 'Engine Agent', prompt: '', ...spec }) as AgentSpec,
    resolveToolServer: stationControl,
    resolveSkillDir: async () => null,
  });

/** A person's own chat start, as the start records it. */
const personChat = (
  provider: EngineId = 'claude',
  more: Record<string, unknown> = {},
  rest: Partial<ProviderSessionStartInput> = {},
): ProviderSessionStartInput => ({
  threadId: 'thread-1',
  provider,
  ...rest,
  metadata: {
    agentSlug: 'engine-agent',
    userId: 'human:test:owner',
    [STATION_SESSION_TOOLS_METADATA_KEY]: RECORD,
    ...more,
  },
});

/** The chat's Station tools as its Session summary carries them. */
const chatFactOf = (start: ProviderSessionStartInput) =>
  buildOrchestrationSessionSummary({
    persisted: {
      provider: start.provider,
      threadId: start.threadId,
      status: 'ready',
      createdAt: '2026-12-18T10:00:00.000Z',
      updatedAt: '2026-12-18T10:00:00.000Z',
    },
    answerability: {
      threadAttachment: 'detached',
      providerRegistered: true,
      observedBy: 'test',
      observedAt: '2026-12-18T10:00:00.000Z',
    },
    events: [
      {
        eventId: 'started',
        provider: start.provider,
        threadId: start.threadId,
        createdAt: '2026-12-18T10:00:00.000Z',
        method: 'session.started',
        sessionId: start.threadId,
        ...(start.metadata ? { metadata: start.metadata } : {}),
      },
    ],
  }).stationTools;

const controlOf = (start: ProviderSessionStartInput) =>
  start.agent?.toolServers?.find((server) => server.id === 'station-control');
const guidanceOf = (start: ProviderSessionStartInput) => {
  const receipt = (
    start.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
      | SessionCapabilityDeliveryMetadata
      | undefined
  )?.stationInstructions;
  return receipt?.appendText ?? receipt?.firstTurnText;
};
const namedTools = (text: string) => {
  const catalog = new Set(stationControlToolCatalog().map((tool) => tool.name));
  return [
    ...new Set(
      [...text.matchAll(/`([a-z][a-z0-9_]*)`/g)]
        .map((match) => match[1]!)
        .filter((name) => catalog.has(name)),
    ),
  ];
};

describe('what an Agent’s stored tools mean', () => {
  test('absent is Station’s default: attached, with every tool', () => {
    for (const tools of [undefined, {}, { mcpServers: ['reports'] }])
      expect(stationOrchestrationAttachment(tools)).toEqual({
        serverId: ID,
        attachment: 'default',
        tools: SET,
        everyTool: true,
      });
  });

  test('removed gives none, and added back gives the set again', () => {
    expect(stationOrchestrationAttachment({ stationDefaults: false })).toEqual({
      serverId: ID,
      attachment: 'removed',
      tools: [],
      everyTool: false,
    });
    expect(
      stationOrchestrationAttachment({ stationDefaults: true }),
    ).toMatchObject({ attachment: 'attached', tools: SET });
  });

  test('a selection is stored as any server’s is, in the set’s order', () => {
    expect(
      stationOrchestrationAttachment({
        available: THREE.map((name) => `${ID}_${name}`),
      }),
    ).toMatchObject({
      attachment: 'default',
      tools: ['read_conversation', 'delegate_task', 'get_task'],
      everyTool: false,
    });
    expect(
      stationOrchestrationAttachment({ available: [`${ID}_*`] }),
    ).toMatchObject({ tools: SET, everyTool: true });
  });

  test('a list that names none of the tools leaves none', () => {
    expect(
      stationOrchestrationAttachment({
        mcpServers: ['reports'],
        available: ['reports_*'],
      }).tools,
    ).toEqual([]);
  });

  test('nothing names a tool outside the set', () => {
    expect(
      stationOrchestrationAttachment({
        available: [
          `${ID}_create_agent`,
          'station-control_create_agent',
          'create_agent',
          `${ID}_get_task`,
        ],
      }).tools,
    ).toEqual(['get_task']);
  });

  test('an Agent’s own server entries are not read as tool names', () => {
    expect(
      stationOrchestrationAttachment({
        mcpServers: ['get'],
        available: ['get_task'],
      }).tools,
    ).toEqual([]);
  });
});

describe('the writes the Agent routes accept', () => {
  test('attaching sets the Agent’s own setting and writes no server list', () => {
    expect(attachStationTools(undefined)).toEqual({ stationDefaults: true });
    expect(
      attachStationTools({ mcpServers: ['reports'], stationDefaults: false }),
    ).toEqual({ mcpServers: ['reports'], stationDefaults: true });
  });

  test('removing records the removal and drops only this server’s entries', () => {
    expect(
      detachStationTools({
        mcpServers: ['reports'],
        available: [`${ID}_get_task`, 'reports_read'],
        askBeforeUse: [`mcp/${ID}/*`, 'mcp/reports/*'],
        autoApprove: [`${ID}_get_task`],
      }),
    ).toEqual({
      mcpServers: ['reports'],
      stationDefaults: false,
      available: ['reports_read'],
      askBeforeUse: ['mcp/reports/*'],
      autoApprove: [],
    });
    // An Agent that authored no lists still has none afterwards.
    expect(detachStationTools(undefined)).toEqual({ stationDefaults: false });
  });

  test('the reserved id in a submitted list means attach, and is not stored', () => {
    const tools = { mcpServers: ['reports', ID] };
    acceptSubmittedStationTools(tools);
    expect(tools).toEqual({ mcpServers: ['reports'], stationDefaults: true });
    // A list that omits it says nothing about the server.
    const silent = { mcpServers: ['reports'] };
    acceptSubmittedStationTools(silent);
    expect(silent).toEqual({ mcpServers: ['reports'] });
  });

  test('a tool outside the set is refused, under either separator', () => {
    for (const entry of [`${ID}_create_agent`, `${ID}/delete_project`])
      expect(() => assertStationToolsSelection([entry])).toThrow(
        ToolLibraryRefusal,
      );
    expect(() =>
      assertStationToolsSelection([
        `${ID}_*`,
        `${ID}_delegate_task`,
        'reports_anything',
        '*',
      ]),
    ).not.toThrow();
    expect(() =>
      acceptSubmittedStationTools({ available: [`${ID}_create_agent`] }),
    ).toThrow('Station tools has no tool named create_agent.');
  });
});

describe('the resolver reads the Agent’s Station tools server', () => {
  test('an Agent with the server removed gets nothing', async () => {
    const result = await resolverFor({
      tools: { stationDefaults: false } as never,
    })(personChat());
    expect(result.agent).toBeDefined();
    expect(controlOf(result)).toBeUndefined();
    expect(guidanceOf(result)).toBeUndefined();
  });

  test('an Agent with three tools selected gets exactly those, and guidance naming only those', async () => {
    const result = await resolverFor({
      tools: {
        mcpServers: [],
        available: THREE.map((name) => `${ID}_${name}`),
      },
    })(personChat());
    const control = controlOf(result);
    expect(control?.stationDefault).toBe(true);
    expect([...(control?.allowedTools ?? [])].sort()).toEqual(
      [...THREE].sort(),
    );
    const text = guidanceOf(result) ?? '';
    const named = namedTools(text);
    expect(named).toContain('delegate_task');
    expect(named.filter((name) => !THREE.includes(name))).toEqual([]);
    // The full set's guidance names a tool this selection left out, so the
    // check above can fail.
    expect(
      namedTools(guidanceOf(await resolverFor({})(personChat())) ?? ''),
    ).toContain('list_delegation_targets');
  });

  test('a delegated child gets nothing although its Agent has the server attached', async () => {
    const resolve = resolverFor({
      tools: { stationDefaults: true } as never,
    });
    // The same Agent gives a person's chat the set.
    expect(controlOf(await resolve(personChat()))?.allowedTools).toEqual(SET);
    const child = await resolve(
      personChat('claude', {
        delegation: { parentSessionId: 'parent', depth: 1 },
      }),
    );
    expect(child.agent).toBeDefined();
    expect(controlOf(child)).toBeUndefined();
    expect(guidanceOf(child)).toBeUndefined();
  });

  test('the Agent’s own list and the catalog both bound the answer', () => {
    const catalog = stationControlToolCatalog().map((tool) => tool.name);
    expect(stationToolsForAgent(undefined, catalog)).toEqual(SET);
    expect(
      stationToolsForAgent({ stationDefaults: false } as never, catalog),
    ).toBeUndefined();
    expect(
      stationToolsForAgent(
        { mcpServers: [], available: [`${ID}_get_task`] },
        catalog,
      ),
    ).toEqual(['get_task']);
    // A set member this build does not register is never offered.
    expect(stationToolsForAgent(undefined, ['get_task'])).toEqual(['get_task']);
    expect(stationToolsForAgent(undefined, [])).toBeUndefined();
  });
});

/**
 * Every state an Agent and a Station can be in, as the Agent's stored tools
 * plus the Station's switch and hosting. `reason` is what the read model
 * must say when the resolver gives nothing.
 */
const STATES = [
  { name: 'default', tools: undefined },
  { name: 'added back', tools: { stationDefaults: true } },
  {
    name: 'three tools chosen',
    tools: { mcpServers: [], available: THREE.map((name) => `${ID}_${name}`) },
  },
  {
    name: 'one read tool chosen',
    tools: { mcpServers: [], available: [`${ID}_list_conversations`] },
  },
  {
    name: 'Station’s instructions off',
    tools: { mcpServers: [], stationInstructions: false },
  },
  {
    name: 'on-demand loading with a prompt',
    tools: { mcpServers: [], mcpLoading: 'on-demand' },
    prompt: 'Authored.',
  },
  { name: 'removed', tools: { stationDefaults: false }, reason: 'removed' },
  {
    name: 'a list naming none',
    tools: { mcpServers: ['reports'], available: ['reports_*'] },
    reason: 'no-tools',
  },
  { name: 'the switch off', tools: undefined, off: true, reason: 'switch-off' },
  {
    name: 'a hosted Station',
    tools: undefined,
    hosted: true,
    reason: 'hosted',
  },
] as const;

const FAMILIES: Array<[EngineId, boolean]> = [
  ['claude', true],
  ['codex', true],
  ['acp', true],
  ['opencode', true],
  ['muse', true],
  ['copilot-sdk', true],
  ['remote-task', false],
  ['station-agent', false],
];

describe.each(FAMILIES)(
  'the read model agrees with the resolver on %s',
  (provider, deliverable) => {
    test('the engine’s deliverability is the one predicate both ask', () => {
      expect(stationToolsDeliverable(provider)).toBe(deliverable);
    });

    test.each(STATES)('$name', async (state) => {
      const spec = {
        name: 'Engine Agent',
        prompt: 'prompt' in state ? state.prompt : '',
        ...(state.tools ? { tools: state.tools } : {}),
        execution:
          provider === 'station-agent' ? {} : { agentConnectionId: provider },
      } as unknown as AgentSpec;
      const enabled = !('off' in state);
      const hosted = 'hosted' in state;

      // What a start would be handed, from the resolver a Station runs.
      const started = await resolverFor(
        spec,
        enabled,
      )(
        personChat(
          provider,
          {},
          hosted
            ? {
                tenantExecutionContext: {
                  tenantId: 'tenant-a',
                  source: 'session',
                } as unknown as TenantExecutionContext,
              }
            : {},
        ),
      );
      const startTools = controlOf(started)?.stationDefault
        ? (controlOf(started)?.allowedTools ?? [])
        : [];
      const startGuidance = startTools.length ? guidanceOf(started) : undefined;

      // What the editor is told, through the route's own read.
      const view = await readAgentStationTools(
        agentStationToolsRouteDeps({
          enabled: () => enabled,
          hosted: () => hosted,
          loadAgent: async () => structuredClone(spec),
          engineIdentities: async () => [
            { id: provider, engineId: provider, type: provider },
          ],
          resolveToolServer: stationControl,
        }),
        'engine-agent',
        new URLSearchParams(),
      );
      if (!view) throw new Error('The read found no Agent.');

      // What the chat itself records and shows: the tools this start was
      // handed, or the row's own reason.
      expect(chatFactOf(started)).toEqual(
        view.applies
          ? {
              tools: startTools,
              route: provider === 'claude' ? 'in-process' : 'session-key',
            }
          : { tools: [], reason: view.unavailable?.reason },
      );
      expect(view.applies).toBe(startTools.length > 0);
      expect(view.applies ? view.tools : []).toEqual(startTools);
      expect(view.guidance?.text).toBe(startGuidance);
      if (view.guidance)
        expect(view.guidance.bytes).toBe(Buffer.byteLength(view.guidance.text));
      // The catalog is always the whole set; `selected` is the Agent's choice.
      expect(view.catalog.map((tool) => tool.name)).toEqual(SET);
      expect(
        view.catalog.filter((tool) => tool.selected).map((tool) => tool.name),
      ).toEqual(view.tools);

      if (!deliverable) {
        // An engine with no delivery says so, unless a nearer reason applies.
        expect(view.unavailable?.reason).toBe(
          'reason' in state && state.reason !== 'no-tools'
            ? state.reason
            : 'engine-unsupported',
        );
        return;
      }
      expect(view.unavailable?.reason).toBe(
        'reason' in state ? state.reason : undefined,
      );
      if (view.applies) {
        expect(view.delivery).toBeTruthy();
        // Guidance is present, or the read says why there is none.
        expect(Boolean(view.guidance) !== Boolean(view.guidanceOff)).toBe(true);
      } else {
        expect(view.delivery).toBeUndefined();
        expect(view.guidance).toBeUndefined();
      }
    });
  },
);

describe('what the read model says beyond the tool list', () => {
  const read = (
    spec: Partial<AgentSpec>,
    options: {
      slug?: string;
      draft?: Record<string, unknown>;
      live?: Record<string, unknown>;
      type?: string;
    } = {},
  ) =>
    readAgentStationTools(
      agentStationToolsRouteDeps({
        enabled: () => true,
        hosted: () => false,
        loadAgent: async () =>
          ({
            name: 'Engine Agent',
            prompt: '',
            execution: { agentConnectionId: 'claude' },
            ...spec,
          }) as AgentSpec,
        engineIdentities: async () => [
          { id: 'claude', engineId: 'claude', type: 'claude' },
          { id: 'codex', engineId: 'codex', type: 'codex' },
          { id: 'kiro', engineId: 'acp', type: 'acp' },
        ],
        ...(options.live
          ? {
              runtimeConnections: async () => [
                { id: 'kiro', name: 'Kiro', ...options.live },
              ],
            }
          : {}),
        resolveToolServer: stationControl,
      }),
      options.slug ?? 'engine-agent',
      new URLSearchParams(
        options.draft ? { draft: JSON.stringify(options.draft) } : {},
      ),
    );

  test('the Station Agent is told it already has every tool', async () => {
    const view = await read({}, { slug: 'station' });
    expect(view?.applies).toBe(false);
    expect(view?.unavailable?.reason).toBe('station-agent');
    expect(view?.status).toEqual({
      label: 'Already included',
      tone: 'positive',
    });
  });

  test('each reason carries its next step, when there is one', async () => {
    const removed = await read({ tools: { stationDefaults: false } as never });
    expect(removed?.unavailable).toMatchObject({
      reason: 'removed',
      action: { kind: 'add' },
    });
    const none = await read({
      tools: { mcpServers: ['reports'], available: ['reports_*'] },
    });
    expect(none?.unavailable).toMatchObject({
      reason: 'no-tools',
      action: { kind: 'choose-tools' },
    });
  });

  test('an engine whose last handshake took no tool servers is named as the reason', async () => {
    const spec = { execution: { agentConnectionId: 'kiro' } } as never;
    const old = await read(spec, {
      live: { controlPlaneObservation: { mcpHttp: false } },
    });
    expect(old?.unavailable?.reason).toBe('engine-outdated');
    expect(old?.unavailable?.message).toContain('Kiro');
    // One that did, or one Station has not met, still applies.
    for (const live of [
      { controlPlaneObservation: { mcpHttp: true } },
      {},
    ] as const) {
      const view = await read(spec, { live });
      expect(view?.applies).toBe(true);
      expect(view?.delivery).toContain('Kiro');
    }
  });

  test('the tools that start work elsewhere are the ones that ask first', async () => {
    const view = await read({});
    expect(
      view?.catalog
        .filter((tool) => tool.asksFirst === 'outside-project')
        .map((tool) => tool.name),
    ).toEqual(['fork_conversation', 'delegate_task']);
    for (const tool of view?.catalog ?? []) {
      expect(tool.description.length).toBeLessThanOrEqual(100);
      expect(tool.approval.length).toBeLessThanOrEqual(100);
    }
  });

  // What the row says about those two tools is what the route does on that
  // engine (`decideDefaultSetStart`): Claude Code's chats are asked; a chat
  // on an engine that holds a header credential is refused outside its own
  // Project, approved or not, so the row does not promise it a question.
  test('the sentence for a tool that starts work elsewhere follows the engine', async () => {
    const sentence = async (spec: Partial<AgentSpec>) => {
      const view = await read(spec);
      return Object.fromEntries(
        (view?.catalog ?? []).map((tool) => [tool.name, tool.approval]),
      );
    };
    const claude = await sentence({});
    expect(claude.delegate_task).toBe(
      'Asks first outside this chat’s Project.',
    );
    expect(claude.fork_conversation).toBe(
      'Asks first outside this chat’s Project.',
    );
    for (const connection of ['codex', 'kiro']) {
      const header = await sentence({
        execution: { agentConnectionId: connection },
      } as never);
      for (const name of ['delegate_task', 'fork_conversation']) {
        expect([connection, name, header[name]]).toEqual([
          connection,
          name,
          expect.stringMatching(
            /^On .+, works only in this chat’s Project or folder\.$/,
          ),
        ]);
        expect(header[name]).not.toContain('Asks first');
      }
      // Every other tool reads the same on every engine.
      expect(header.get_task).toBe('Follows the chat’s approval setting.');
      expect(header.get_task).toBe(claude.get_task);
    }
  });

  test('the editor’s unsaved choices change the answer before a save', async () => {
    const saved = await read({});
    expect(saved?.tools).toEqual(SET);

    const narrowed = await read(
      {},
      { draft: { available: [`${ID}_get_task`, `${ID}_delegate_task`] } },
    );
    expect(narrowed?.tools).toEqual(['delegate_task', 'get_task']);
    expect(namedTools(narrowed?.guidance?.text ?? '')).not.toContain(
      'list_delegation_targets',
    );
    expect(narrowed?.guidance?.text).not.toBe(saved?.guidance?.text);

    const removed = await read({}, { draft: { stationDefaults: false } });
    expect(removed?.unavailable?.reason).toBe('removed');

    const restored = await read(
      { tools: { stationDefaults: false } as never },
      { draft: { stationDefaults: null } },
    );
    expect(restored?.attachment).toBe('default');
    expect(restored?.applies).toBe(true);

    // Another engine, before the Agent is saved onto it.
    const codex = await read({}, { draft: { connection: 'codex' } });
    expect(codex?.delivery).toContain('Codex');
    expect(codex?.guidance?.text).not.toBe(saved?.guidance?.text);
    const own = await read({}, { draft: { connection: null } });
    expect(own?.unavailable?.reason).toBe('engine-unsupported');
  });

  test('a draft cannot ask for a tool outside the set, or for an unknown field', async () => {
    await expect(
      read({}, { draft: { available: [`${ID}_create_agent`] } }),
    ).rejects.toThrow('Station tools has no tool named create_agent.');
    await expect(
      read({}, { draft: { mcpServers: ['station-control'], extra: 1 } }),
    ).rejects.toThrow(ToolLibraryRefusal);
  });

  test('an Agent this Station does not have has no answer', async () => {
    expect(
      await readAgentStationTools(
        agentStationToolsRouteDeps({
          enabled: () => true,
          hosted: () => false,
          loadAgent: async () => {
            throw new Error('missing');
          },
          engineIdentities: async () => [],
          resolveToolServer: stationControl,
        }),
        'ghost',
        new URLSearchParams(),
      ),
    ).toBeUndefined();
  });
});
