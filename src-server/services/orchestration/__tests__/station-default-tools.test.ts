/**
 * #6067: Station's default orchestration tools are a parameter of the
 * session, written by the server at a person's own chat start and read by
 * the Agent resolver. These tests drive a real `OrchestrationService` with
 * the real resolver and a recording adapter, so what they assert is the
 * start input an engine adapter is handed.
 *
 * Two layers refuse the same sessions and each has its own tests, so that
 * removing either guard fails a test here:
 * - the start (`stationSessionToolsForStart`) never writes the record for a
 *   delegated child, an agent-started or unowned session, or a hosted tenant;
 * - the resolver (`stationDefaultToolsForStart`) gives nothing to such a
 *   start even when a record is present on it.
 */
import { join } from 'node:path';
import {
  type AgentSpec,
  STATION_DEFAULT_ORCHESTRATION_TOOLS,
} from '@kontourai/station-contracts/agent';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import {
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
  STATION_SESSION_TOOLS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterShape,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { builtinStationControlServerPath } from '../../../runtime/bootstrap/station-control-runtime-env.js';
import { STATION_CONTROL_DISCOVERY_TOOL_NAMES } from '../../../tools/station-control-disclosure.js';
import {
  StationControlToolRegistry,
  stationControlToolCatalog,
} from '../../../tools/station-control-mcp-server.js';
import {
  restrictedNetworkStationControlTools,
  stationControlToolPolicy,
} from '../../../tools/station-control-policy.js';
import { registerOperatorOwnerSource } from '../../identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { ENGINE_OWNER_ONLY_CODE } from '../coding-engine-for-others.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { createSessionAgentResolver } from '../session-agent-resolution.js';
import {
  SESSION_OWNER_ATTRIBUTION_METADATA_KEY,
  UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
} from '../session-owner-attribution.js';

const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;
const CORE = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];
const OPERATOR: ClientOrigin = {
  version: 1,
  actor: { kind: 'operator' },
  reported: { version: 1, surface: 'web', build: null },
};
const AGENT: ClientOrigin = { ...OPERATOR, actor: { kind: 'internal' } };
const RECORD = { version: 1, tools: 'orchestration' } as const;

const stationControl = (id: string): ToolDef | null =>
  id === 'station-control'
    ? ({
        id,
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
      } as ToolDef)
    : null;

const controlOf = (start: ProviderSessionStartInput | undefined) =>
  start?.agent?.toolServers?.find((server) => server.id === 'station-control');
const recordOf = (start: ProviderSessionStartInput | undefined) =>
  start?.metadata?.[STATION_SESSION_TOOLS_METADATA_KEY];
const instructionsOf = (start: ProviderSessionStartInput | undefined) =>
  (
    start?.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
      | SessionCapabilityDeliveryMetadata
      | undefined
  )?.stationInstructions;

const makeTempDir = trackTempDirs();
const worlds: Array<{ service: OrchestrationService; store: EventStore }> = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) {
    await world.service.shutdown();
    world.store.close();
  }
});

/**
 * A real service and resolver. `wired: false` leaves the Station-wide switch
 * unwired on both, which is the tree as it was before the record existed.
 */
function world(options: { wired?: boolean; hosted?: boolean } = {}) {
  const starts: ProviderSessionStartInput[] = [];
  const events = new AsyncEventQueue<any>();
  const adapter: ProviderAdapterShape = {
    provider: 'claude',
    metadata: {
      displayName: 'fake Claude',
      description: 'Station default tools fixture',
      capabilities: ['agent-runtime'],
    },
    async startSession(input) {
      starts.push(input);
      const now = new Date().toISOString();
      events.push({
        eventId: `start-${input.threadId}-${starts.length}`,
        provider: 'claude',
        threadId: input.threadId,
        sessionId: input.threadId,
        method: 'session.started',
        createdAt: now,
        metadata: input.metadata,
      });
      return {
        provider: 'claude',
        threadId: input.threadId,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      };
    },
    async sendTurn(input) {
      return { threadId: input.threadId, turnId: 'turn-1' };
    },
    async interruptTurn() {
      return { outcome: 'no-active-turn' };
    },
    async respondToRequest() {},
    async stopSession() {},
    async listSessions() {
      return [];
    },
    async hasSession() {
      return false;
    },
    async stopAll() {},
    streamEvents: (streamOptions) => events.iterable(streamOptions),
  };
  const store = new EventStore(
    join(makeTempDir('station-default-tools-'), 'events.sqlite'),
  );
  const state = {
    on: true,
    spec: { name: 'Claude Code', prompt: '' } as AgentSpec,
  };
  const wired = options.wired !== false;
  const enabled = wired ? () => state.on : undefined;
  const service = new OrchestrationService({
    ...(enabled ? { stationDefaultToolsEnabled: enabled } : {}),
    ...(options.hosted ? { requireTenantExecutionContext: () => true } : {}),
    eventStore: store,
    eventBus: new EventBus(),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    adapterRegistry: {
      register() {},
      get: (provider: string) => (provider === 'claude' ? adapter : undefined),
      list: () => [adapter],
    },
    resolveSessionAgent: createSessionAgentResolver({
      ...(enabled ? { stationDefaultToolsEnabled: enabled } : {}),
      loadAgentSpec: async () => structuredClone(state.spec),
      resolveToolServer: async (id) => stationControl(id),
      resolveSkillDir: async () => null,
    }),
  } as never);
  worlds.push({ service, store });

  /** A start through the internal seam, as the `/chat` route's is. */
  const attempt = (
    threadId: string,
    how: {
      context?: Record<string, unknown>;
      internal?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    } = {},
  ) => {
    const context = { userId: OWNER, clientOrigin: OPERATOR, ...how.context };
    return service.startSessionInternal(
      {
        type: 'start-session',
        input: {
          threadId,
          provider: 'claude',
          metadata: {
            agentSlug: 'claude',
            conversationId: threadId,
            environmentId: 'station',
            userId: context.userId,
            ...how.metadata,
          },
        },
      },
      context,
      {
        personChatStart: true as const,
        conversationIdentity: {
          conversationId: threadId,
          environmentId: 'station',
        },
        ...how.internal,
      } as never,
    );
  };
  const start = async (
    threadId: string,
    how?: Parameters<typeof attempt>[1],
  ) => {
    const outcome = await attempt(threadId, how);
    expect(outcome.status).toBe('accepted');
    // The adapter's own record of THIS start: a start that never reached
    // the engine must fail the test, not read as "no tools".
    const started = starts.filter((entry) => entry.threadId === threadId);
    if (started.length !== 1)
      throw new Error(
        `Expected one engine start for ${threadId}, saw ${started.length}`,
      );
    return started[0];
  };
  return { service, state, starts, start, attempt };
}

describe('the start decides who has the default tools', () => {
  test("a person's own chat start gets the eleven tools, held to that list, and the matching instructions", async () => {
    const { start } = world();
    const started = await start('person');
    expect(recordOf(started)).toEqual(RECORD);
    const control = controlOf(started);
    expect(control).toMatchObject({
      id: 'station-control',
      stationDefault: true,
    });
    expect(control?.allowedTools).toEqual(CORE);
    expect(control?.coordinatorDerived).toBeUndefined();
    // An Agent that authored no servers keeps its engine's own.
    expect(started?.agent?.toolServerMode).toBe('add');
    expect(instructionsOf(started)?.sections).toContain('orchestration');
  });

  test('a delegated child never gets them', async () => {
    const { start } = world();
    // Even carried by the `/chat` seam's own person-chat flag: a start with a
    // delegation context is a child, whoever asked for it.
    const child = await start('child', {
      metadata: { delegation: { parentSessionId: 'person', depth: 1 } },
    });
    expect(child).toBeDefined();
    expect(recordOf(child)).toBeUndefined();
    expect(controlOf(child)).toBeUndefined();
    expect(instructionsOf(child)).toBeUndefined();
  });

  test('a session an agent started never gets them, attributed to its owner or not', async () => {
    const { start } = world();
    // A bound Station Control caller acting for the owner: owned by the
    // person, and its stored start looks like a person's.
    const bound = await start('agent-bound', {
      context: { clientOrigin: AGENT, ownerAttribution: 'verified-bound' },
      internal: { personChatStart: undefined },
    });
    expect(bound).toBeDefined();
    expect(recordOf(bound)).toBeUndefined();
    expect(controlOf(bound)).toBeUndefined();
    // The same start if the seam had still called it a person's chat: the
    // actor and the attribution decide, not the flag alone.
    const flagged = await start('agent-flagged', {
      context: { clientOrigin: AGENT, ownerAttribution: 'verified-bound' },
    });
    expect(recordOf(flagged)).toBeUndefined();
    expect(controlOf(flagged)).toBeUndefined();
    const unattributed = await start('agent-unattributed', {
      context: { clientOrigin: AGENT },
      internal: { personChatStart: undefined },
    });
    expect(unattributed).toBeDefined();
    expect(recordOf(unattributed)).toBeUndefined();
    expect(controlOf(unattributed)).toBeUndefined();
  });

  test('an unowned session is refused before the engine starts', async () => {
    const { attempt, starts } = world();
    const refused = await attempt('unowned', {
      context: { userId: undefined },
    });
    expect(refused).toMatchObject({
      status: 'rejected',
      code: ENGINE_OWNER_ONLY_CODE,
    });
    expect(starts).toEqual([]);
  });

  test('a start without a caller gets no tools even with a recorded owner', async () => {
    const { start } = world();
    const internal = await start('no-caller', {
      context: { userId: undefined },
      metadata: { userId: OWNER },
    });
    expect(internal).toBeDefined();
    expect(recordOf(internal)).toBeUndefined();
    expect(controlOf(internal)).toBeUndefined();
  });

  test('a start that is not the chat route never gets them', async () => {
    const { start, service, starts } = world();
    // The same operator, without the `/chat` seam's person-chat flag.
    const plain = await start('no-flag', {
      internal: { personChatStart: undefined },
    });
    expect(recordOf(plain)).toBeUndefined();
    expect(controlOf(plain)).toBeUndefined();
    // A public `startSession` command that forges the record: stripped.
    await service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId: 'forged',
          provider: 'claude',
          metadata: {
            agentSlug: 'claude',
            conversationId: 'forged',
            userId: OWNER,
            [STATION_SESSION_TOOLS_METADATA_KEY]: RECORD,
          },
        },
      },
      { userId: OWNER, clientOrigin: OPERATOR } as never,
    );
    await vi.waitFor(() =>
      expect(starts.some((entry) => entry.threadId === 'forged')).toBe(true),
    );
    const forged = starts.find((entry) => entry.threadId === 'forged');
    expect(recordOf(forged)).toBeUndefined();
    expect(controlOf(forged)).toBeUndefined();
  });

  test('a hosted tenant never gets them', async () => {
    const tenant = {
      tenantId: 'tenant-a',
      source: 'request',
    } as unknown as TenantExecutionContext;
    // A personal Station handed a tenant context for one start.
    const personal = world();
    const one = await personal.start('tenant-start', {
      context: { tenantExecutionContext: tenant },
    });
    expect(one).toBeDefined();
    expect(recordOf(one)).toBeUndefined();
    expect(controlOf(one)).toBeUndefined();
    // A hosted Station: every start carries one.
    const hosted = world({ hosted: true });
    const two = await hosted.start('hosted-start', {
      context: { tenantExecutionContext: tenant },
    });
    expect(two).toBeDefined();
    expect(recordOf(two)).toBeUndefined();
    expect(controlOf(two)).toBeUndefined();
  });
});

describe('opting out', () => {
  test('the start parameter records none, and the session has no Station tools', async () => {
    const { start } = world();
    const started = await start('param', {
      metadata: { stationTools: 'none' },
    });
    expect(recordOf(started)).toEqual({ version: 1, tools: 'none' });
    expect(controlOf(started)).toBeUndefined();
    expect(instructionsOf(started)).toBeUndefined();
    // Any other value is not an opt-out.
    const other = await start('param-other', {
      metadata: { stationTools: 'all' },
    });
    expect(controlOf(other)?.allowedTools).toEqual(CORE);
  });

  test('an Agent that opts out gets none, and nothing else of it changes', async () => {
    const { start, state } = world();
    state.spec = { ...state.spec, tools: { stationDefaults: false } as never };
    const started = await start('agent-off');
    expect(controlOf(started)).toBeUndefined();
    expect(started?.agent?.toolServers).toBeUndefined();
    expect(started?.agent?.toolServerMode).toBeUndefined();
    expect(instructionsOf(started)).toBeUndefined();
  });

  test('the Station switch is read at each start', async () => {
    const { start, state } = world();
    state.on = false;
    const off = await start('switch-off');
    expect(recordOf(off)).toBeUndefined();
    expect(controlOf(off)).toBeUndefined();
    state.on = true;
    expect(controlOf(await start('switch-on'))?.allowedTools).toEqual(CORE);
  });

  // Review finding 6: with the switch off a start carries nothing #6067
  // added. The expectations are recorded from the base commit
  // (`54be624b39`), not read back from an unwired service of this tree: at
  // that commit no code wrote any of these fields for an Agent that authored
  // no tool servers (`git show 54be624b39:` the service's `prepareStart` and
  // the resolver; neither names `stationSessionTools`, `stationTools`,
  // `stationDefault` or a station-control server for such an Agent), so its
  // start input had none of them. The three places review finding 6 named
  // have their own base expectations: the OpenCode receipt
  // (`session-agent-resolution.test.ts`, the base commit's test restored),
  // the instruction text (`station-orchestration-instructions.test.ts`,
  // digests of the base module's output), and the `/chat` body field
  // (`runtime-routes-station-control-dispatch-spawn.test.ts`).
  test.each([
    ['nothing else opted out', {}, undefined],
    ['the start asking for none', { stationTools: 'none' }, undefined],
    [
      'the Agent opted out and the start asking for none',
      { stationTools: 'none' },
      { stationDefaults: false },
    ],
  ] as const)(
    'with the switch off (%s) the engine is handed nothing the default tools added',
    async (_label, metadata, tools) => {
      const { start, state } = world();
      state.on = false;
      if (tools) state.spec = { ...state.spec, tools: tools as never };
      const started = await start('off', { metadata });
      expect(started?.agent).toBeDefined();
      // The record and the start parameter.
      expect(started?.metadata).not.toHaveProperty(
        STATION_SESSION_TOOLS_METADATA_KEY,
      );
      expect(started?.metadata).not.toHaveProperty('stationTools');
      // The server, the mode it would have set, and its instructions.
      expect(started?.agent?.toolServers).toBeUndefined();
      expect(started?.agent?.toolServerMode).toBeUndefined();
      expect(started?.agent?.stationInstructions).toBeUndefined();
      expect(instructionsOf(started)).toBeUndefined();
      const delivery = started?.metadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as SessionCapabilityDeliveryMetadata | undefined;
      expect(delivery?.toolServers).toBeUndefined();
    },
  );
});

// Review missing tests 1 and 2: a restart, a recovery or a credential restart
// of one thread starts that thread again from stored metadata with the
// reserved keys removed. Its Station tools are its own stored first start's,
// never decided again.
//
// What is driven here is the composition those paths wire (the service puts
// the thread's own record back, then the real resolver runs:
// `resolveSessionAgentForStart` and the recovery module's
// `resolveSessionAgent`), over a real stored first start. This fixture's
// engine double cannot be stopped and started again, so no whole recovery
// runs here.
describe('a restart of the same thread reads its own stored start', () => {
  const restarted = async (
    built: ReturnType<typeof world>,
    threadId: string,
  ): Promise<ProviderSessionStartInput> => {
    const { store } = worlds.at(-1)!;
    await vi.waitFor(() =>
      expect(
        store.firstEventByMethod(threadId, 'session.started'),
      ).toBeDefined(),
    );
    // A start input rebuilt from stored metadata: no reserved key survives.
    const rebuilt: ProviderSessionStartInput = {
      threadId,
      provider: 'claude',
      metadata: {
        agentSlug: 'claude',
        conversationId: threadId,
        environmentId: 'station',
        userId: OWNER,
      },
    };
    const restored = (
      built.service as unknown as {
        withRecordedStationSessionTools(
          input: ProviderSessionStartInput,
        ): ProviderSessionStartInput;
      }
    ).withRecordedStationSessionTools(rebuilt);
    return createSessionAgentResolver({
      stationDefaultToolsEnabled: () => built.state.on,
      loadAgentSpec: async () => structuredClone(built.state.spec),
      resolveToolServer: async (id) => stationControl(id),
      resolveSkillDir: async () => null,
    })(restored);
  };

  test('a tooled thread restarts with the same eleven tools and record; with the switch turned off first it restarts with none', async () => {
    const built = world();
    built.service.initialize();
    const first = await built.start('thread');
    expect(controlOf(first)?.allowedTools).toEqual(CORE);
    const again = await restarted(built, 'thread');
    expect(recordOf(again)).toEqual(RECORD);
    expect(controlOf(again)?.allowedTools).toEqual(CORE);
    expect(instructionsOf(again)?.sections).toContain('orchestration');
    built.state.on = false;
    const off = await restarted(built, 'thread');
    expect(controlOf(off)).toBeUndefined();
    expect(instructionsOf(off)).toBeUndefined();
  });

  test('a thread first started without a record restarts with none, though the switch is now on and the rebuilt input claims one', async () => {
    const built = world();
    built.service.initialize();
    built.state.on = false;
    const first = await built.start('thread');
    expect(recordOf(first)).toBeUndefined();
    built.state.on = true;
    const again = await restarted(built, 'thread');
    expect(recordOf(again)).toBeUndefined();
    expect(controlOf(again)).toBeUndefined();
    // A record on the rebuilt input is removed: the stored start has none.
    const { store } = worlds.at(-1)!;
    expect(store.firstEventByMethod('thread', 'session.started')).toBeDefined();
    const claimed = (
      built.service as unknown as {
        withRecordedStationSessionTools(input: {
          threadId: string;
          metadata: Record<string, unknown>;
        }): { metadata?: Record<string, unknown> };
      }
    ).withRecordedStationSessionTools({
      threadId: 'thread',
      metadata: { [STATION_SESSION_TOOLS_METADATA_KEY]: RECORD },
    });
    expect(claimed.metadata).not.toHaveProperty(
      STATION_SESSION_TOOLS_METADATA_KEY,
    );
    // The control: a new thread started now does get them.
    expect(controlOf(await built.start('new-thread'))?.allowedTools).toEqual(
      CORE,
    );
  });
});

// Review missing test 8: each condition of "a person's own interactive chat
// start", failed alone. The control is the first test of this file: the same
// start with none of them failing gets the eleven tools.
describe('each start guard refuses on its own', () => {
  test.each([
    [
      'an internal (agent) actor, with the chat flag and no attribution',
      { context: { clientOrigin: AGENT } },
    ],
    [
      'an operator actor whose start is attributed to an agent',
      {
        context: { ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION },
      },
    ],
    [
      'an ephemeral session',
      { internal: { ephemeralSessionVisibility: 'hidden' } },
    ],
  ] as const)('%s', async (_label, how) => {
    const { start } = world();
    const started = await start('guarded', how as never);
    expect(started).toBeDefined();
    expect(recordOf(started)).toBeUndefined();
    expect(controlOf(started)).toBeUndefined();
  });

  test('a resumed session', async () => {
    const { service, starts } = world();
    await service.startSessionInternal(
      {
        type: 'start-session',
        input: {
          threadId: 'resumed',
          provider: 'claude',
          resumeCursor: { nativeSession: 'x' },
          metadata: {
            agentSlug: 'claude',
            conversationId: 'resumed',
            userId: OWNER,
            environmentId: 'station',
          },
        },
      },
      { userId: OWNER, clientOrigin: OPERATOR } as never,
      {
        personChatStart: true as const,
        conversationIdentity: {
          conversationId: 'resumed',
          environmentId: 'station',
        },
      } as never,
    );
    const started = starts.find((entry) => entry.threadId === 'resumed');
    expect(started).toBeDefined();
    expect(recordOf(started)).toBeUndefined();
    expect(controlOf(started)).toBeUndefined();
  });
});

/** The resolver alone, handed a start that already carries a record. */
function resolverFor(
  spec: Partial<AgentSpec> = {},
  options: { enabled?: boolean; coordinator?: boolean } = {},
) {
  return createSessionAgentResolver({
    stationDefaultToolsEnabled: () => options.enabled !== false,
    isCoordinatorSession: () => options.coordinator === true,
    loadAgentSpec: async () =>
      ({ name: 'Engine Agent', prompt: '', ...spec }) as AgentSpec,
    resolveToolServer: async (id) => stationControl(id),
    resolveSkillDir: async () => null,
  });
}
const recorded = (
  overrides: Partial<ProviderSessionStartInput> & {
    more?: Record<string, unknown>;
  } = {},
): ProviderSessionStartInput => {
  const { more, ...rest } = overrides;
  return {
    threadId: 'thread-1',
    provider: 'claude',
    ...rest,
    metadata: {
      agentSlug: 'engine-agent',
      userId: OWNER,
      [STATION_SESSION_TOOLS_METADATA_KEY]: RECORD,
      ...more,
    },
  };
};

describe('the resolver refuses a record on a session that must not have the tools', () => {
  test('warm starts reuse tool definitions and apply the current Agent selection', async () => {
    const tools = { mcpServers: [], available: ['station-control_get_task'] };
    const resolve = resolverFor({ tools });
    expect(controlOf(await resolve(recorded()))?.allowedTools).toEqual([
      'get_task',
    ]);
    const register = vi.spyOn(StationControlToolRegistry.prototype, 'tool');
    try {
      tools.available = ['station-control_delegate_task'];
      const next = await resolve(recorded({ threadId: 'thread-2' }));
      expect(controlOf(next)?.allowedTools).toEqual(['delegate_task']);
      expect(register).not.toHaveBeenCalled();
    } finally {
      register.mockRestore();
    }
  });

  test('a record alone is what turns the tools on', async () => {
    const resolve = resolverFor();
    expect(controlOf(await resolve(recorded()))?.allowedTools).toEqual(CORE);
    for (const value of [undefined, { version: 1, tools: 'none' }, 'yes', {}])
      expect(
        controlOf(
          await resolve(
            recorded({ more: { [STATION_SESSION_TOOLS_METADATA_KEY]: value } }),
          ),
        ),
      ).toBeUndefined();
  });

  test('a delegated child with a record gets nothing', async () => {
    const result = await resolverFor()(
      recorded({ more: { delegation: { parentSessionId: 'p', depth: 1 } } }),
    );
    expect(result.agent).toBeDefined();
    expect(controlOf(result)).toBeUndefined();
  });

  test('a session an agent started unattributed, with a record, gets nothing', async () => {
    const result = await resolverFor()(
      recorded({
        more: {
          [SESSION_OWNER_ATTRIBUTION_METADATA_KEY]:
            UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
        },
      }),
    );
    expect(result.agent).toBeDefined();
    expect(controlOf(result)).toBeUndefined();
  });

  test('a hosted tenant session with a record gets nothing', async () => {
    const result = await resolverFor()(
      recorded({
        tenantExecutionContext: {
          tenantId: 'tenant-a',
          source: 'session',
        } as unknown as TenantExecutionContext,
      }),
    );
    expect(result.agent).toBeDefined();
    expect(controlOf(result)).toBeUndefined();
  });

  test('the switch, the Agent opt-out and an engine override each give nothing', async () => {
    expect(
      controlOf(await resolverFor({}, { enabled: false })(recorded())),
    ).toBeUndefined();
    expect(
      controlOf(
        await resolverFor({ tools: { stationDefaults: false } as never })(
          recorded(),
        ),
      ),
    ).toBeUndefined();
    // An execution override refuses a start it cannot deliver in full, so
    // nothing Station adds on its own account may ride it.
    expect(
      controlOf(
        await resolverFor()(recorded({ more: { executionAgentId: 'other' } })),
      ),
    ).toBeUndefined();
  });

  test('an Agent-authored Station Control is still removed, and never becomes the default', async () => {
    const resolve = resolverFor({ tools: { mcpServers: ['station-control'] } });
    // #6104: no record, so the authored attachment gives nothing.
    const without = await resolve(
      recorded({ more: { [STATION_SESSION_TOOLS_METADATA_KEY]: undefined } }),
    );
    expect(without.agent?.toolServers).toEqual([]);
    // With a record the session gets the bounded set, not the whole server.
    const withRecord = controlOf(await resolve(recorded()));
    expect(withRecord?.stationDefault).toBe(true);
    expect(withRecord?.allowedTools).toEqual(CORE);
  });

  test("the Agent's own tool list wins", async () => {
    const one = controlOf(
      await resolverFor({
        tools: {
          mcpServers: [],
          available: ['station-control_delegate_task'],
        },
      })(recorded()),
    );
    expect(one?.allowedTools).toEqual(['delegate_task']);
    // A list that names no Station tool leaves none of them.
    const none = await resolverFor({
      tools: { mcpServers: [], available: ['reports_read'] },
    })(recorded());
    expect(controlOf(none)).toBeUndefined();
    // A list that asks for tools outside the set does not widen it.
    const wide = controlOf(
      await resolverFor({
        tools: {
          mcpServers: [],
          available: [
            'station-control_create_agent',
            'station-control_get_task',
          ],
        },
      })(recorded()),
    );
    expect(wide?.allowedTools).toEqual(['get_task']);
  });

  test('the reserved Station Agent and a coordinator keep their own Station Control', async () => {
    const station = controlOf(
      await resolverFor()(recorded({ more: { agentSlug: 'station' } })),
    );
    expect(station).toBeDefined();
    expect(station?.stationDefault).toBeUndefined();
    expect(station?.allowedTools).toBeUndefined();
    const coordinator = controlOf(
      await resolverFor({}, { coordinator: true })(recorded()),
    );
    expect(coordinator?.coordinatorDerived).toBe(true);
    expect(coordinator?.stationDefault).toBeUndefined();
  });
});

describe('every engine that can be held to the list gets the tools and matching instructions', () => {
  const backticked = (text: string) =>
    [...text.matchAll(/`([a-z][a-z0-9_]*)`/g)].map((match) => match[1]!);
  const known = new Set(stationControlToolCatalog().map((tool) => tool.name));

  test.each([
    ['claude', 'first-turn'],
    ['codex', 'first-turn'],
    ['acp', 'first-turn'],
    ['opencode', 'first-turn'],
    ['muse', 'first-turn'],
    ['copilot-sdk', 'first-turn'],
  ] as const)(
    '%s: bounded tools, and text that names only tools it was given',
    async (provider, channel) => {
      const result = await resolverFor()(recorded({ provider }));
      const control = controlOf(result);
      expect(control?.stationDefault).toBe(true);
      expect(control?.allowedTools).toEqual(CORE);
      const receipt = instructionsOf(result);
      expect(receipt?.channel).toBe(channel);
      expect(receipt?.sections).toContain('orchestration');
      expect(receipt?.sections).not.toContain('delegated-child');
      const text = receipt?.firstTurnText ?? '';
      const named = backticked(text).filter(
        (name) =>
          known.has(name) ||
          Object.values(STATION_CONTROL_DISCOVERY_TOOL_NAMES).includes(
            name as never,
          ),
      );
      expect(named).toContain('delegate_task');
      expect(named).toContain('list_delegation_targets');
      expect(named.filter((name) => !CORE.includes(name as never))).toEqual([]);
    },
  );

  test('Claude with an authored prompt takes the text as a system-prompt append, and on-demand loading names only the set', async () => {
    const result = await resolverFor({
      prompt: 'Authored.',
      tools: { mcpServers: [], mcpLoading: 'on-demand' },
    })(recorded());
    expect(controlOf(result)?.allowedTools).toEqual(CORE);
    const receipt = instructionsOf(result);
    expect(receipt?.channel).toBe('system-prompt-append');
    expect(result.agent?.stationInstructions).toBe(receipt?.appendText);
    const selects = [
      ...(receipt?.appendText ?? '').matchAll(
        /mcp__station-control__([a-z_]+)/g,
      ),
    ].map((match) => match[1]!);
    expect(selects.length).toBeGreaterThan(0);
    expect(selects.filter((name) => !CORE.includes(name as never))).toEqual([]);
  });

  test.each(['remote-task', 'bedrock', 'station-agent'] as const)(
    '%s has no delivery for the list, so it gets nothing and no receipt',
    async (provider) => {
      const result = await resolverFor()(recorded({ provider }));
      expect(controlOf(result)).toBeUndefined();
      expect(instructionsOf(result)).toBeUndefined();
    },
  );

  // Muse and the Copilot SDK take the default set and nothing else, so the
  // sessions that must never have it are checked on them by name.
  describe.each(['muse', 'copilot-sdk'] as const)(
    '%s: the sessions that never get the tools get none here either',
    (provider) => {
      const tenant = {
        tenantId: 'tenant-a',
        source: 'session',
      } as unknown as TenantExecutionContext;
      test.each([
        [
          'a delegated child',
          { more: { delegation: { parentSessionId: 'p', depth: 1 } } },
        ],
        [
          'a session an agent started unattributed',
          {
            more: {
              [SESSION_OWNER_ATTRIBUTION_METADATA_KEY]:
                UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
            },
          },
        ],
        ["a hosted tenant's session", { tenantExecutionContext: tenant }],
        [
          'a session with no record',
          { more: { [STATION_SESSION_TOOLS_METADATA_KEY]: undefined } },
        ],
        [
          'a session whose start asked for none',
          {
            more: {
              [STATION_SESSION_TOOLS_METADATA_KEY]: {
                version: 1,
                tools: 'none',
              },
            },
          },
        ],
        ['an execution override', { more: { executionAgentId: 'other' } }],
      ])('%s gets no tools and no instructions', async (_label, start) => {
        const result = await resolverFor()(recorded({ provider, ...start }));
        expect(result.agent).toBeDefined();
        expect(controlOf(result)).toBeUndefined();
        expect(instructionsOf(result)).toBeUndefined();
      });

      test('the switch off and an Agent that opted out give nothing', async () => {
        for (const resolve of [
          resolverFor({}, { enabled: false }),
          resolverFor({ tools: { stationDefaults: false } as never }),
        ]) {
          const result = await resolve(recorded({ provider }));
          expect(controlOf(result)).toBeUndefined();
          expect(instructionsOf(result)).toBeUndefined();
        }
      });

      // Second review, finding 7: for an Agent's own server this engine is
      // what it was before the default set existed, one with no tool server
      // channel. The server is receipted, never resolved or handed on.
      test("an Agent's own tool server is receipted as one this engine cannot take, and only the default set is handed on", async () => {
        const result = await createSessionAgentResolver({
          stationDefaultToolsEnabled: () => true,
          loadAgentSpec: async () =>
            ({
              name: 'Engine Agent',
              prompt: '',
              tools: { mcpServers: ['reports'] },
            }) as AgentSpec,
          resolveToolServer: async (id) =>
            id === 'reports'
              ? ({
                  id,
                  kind: 'mcp',
                  transport: 'stdio',
                  command: 'reports-mcp',
                } as ToolDef)
              : stationControl(id),
          resolveSkillDir: async () => null,
        })(recorded({ provider }));
        expect(
          result.agent?.toolServers?.map((server) => [
            server.id,
            server.stationDefault === true,
          ]),
        ).toEqual([['station-control', true]]);
        expect(
          (
            result.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
              | SessionCapabilityDeliveryMetadata
              | undefined
          )?.toolServers,
        ).toMatchObject({
          requested: ['reports', 'station-control'],
          undelivered: [
            {
              capability: 'toolServers',
              id: 'reports',
              reason: 'engine-unsupported',
            },
          ],
        });
      });
    },
  );
});

describe('the set itself', () => {
  test('every tool is registered, needs no operator role or bound credential, and no person-only step', () => {
    const catalog = new Set(
      stationControlToolCatalog().map((tool) => tool.name),
    );
    for (const name of CORE) {
      expect(catalog.has(name), name).toBe(true);
      const policy = stationControlToolPolicy(name);
      expect(policy, name).toBeDefined();
      expect(policy?.role, name).not.toBe('operator');
      expect(policy?.assurance, name).toBe('any');
      expect(policy?.personOnly, name).toBe('never');
    }
  });

  test('nothing in it changes Agents, Connections, Projects, plugins, schedules or credentials', () => {
    const admin =
      /(^|_)(agent|agents|connection|integration|plugin|skill|project|job|schedule|secret|credential|device|environment|appearance|layout|webhook)(s)?(_|$)/;
    expect(CORE.filter((name) => admin.test(name))).toEqual([]);
  });
});

// #6067 review finding 5: a later session of the same conversation carries
// its predecessor's record only for the same owner, under the conversation's
// own identity, and never when an agent caused the start. Each test changes
// one of those three and nothing else. `personChatStart` is withheld so that
// only inheritance can produce a record.
//
// This fixture's adapter events are not persisted, so the three stored facts
// the service reads back are supplied here from the predecessor's real start:
// the lineage, its owner, and the metadata its engine was started with.
describe('a later session of the same conversation', () => {
  const asSuccessorOf = (predecessor: ProviderSessionStartInput) => {
    const { store, service } = worlds.at(-1)!;
    const lineage = store.conversationForSession.bind(store);
    vi.spyOn(store, 'conversationForSession').mockImplementation(
      (threadId: string) =>
        threadId === 'next'
          ? ({
              conversationId: 'first',
              predecessorSessionId: predecessor.threadId,
            } as never)
          : lineage(threadId),
    );
    const authz = (
      service as unknown as {
        sessionAuthz: { sessionOwnerUserId(threadId: string): unknown };
      }
    ).sessionAuthz;
    const owner = authz.sessionOwnerUserId.bind(authz);
    vi.spyOn(authz, 'sessionOwnerUserId').mockImplementation((threadId) =>
      threadId === predecessor.threadId ? OWNER : owner(threadId),
    );
    const started = service.firstStartedMetadataOfThread.bind(service);
    vi.spyOn(service, 'firstStartedMetadataOfThread').mockImplementation(
      (threadId: string) =>
        threadId === predecessor.threadId
          ? (predecessor.metadata as Record<string, unknown>)
          : started(threadId),
    );
  };
  const successor = {
    personChatStart: undefined,
    conversationIdentity: { conversationId: 'first', environmentId: 'station' },
  };

  test("the owner's successor carries the eleven tools and their instructions", async () => {
    const { start } = world();
    const first = await start('first');
    expect(recordOf(first)).toEqual(RECORD);
    asSuccessorOf(first);
    const next = await start('next', { internal: successor });
    expect(recordOf(next)).toEqual(RECORD);
    expect(controlOf(next)?.allowedTools).toEqual(CORE);
    expect(instructionsOf(next)?.sections).toContain('orchestration');
  });

  test('with no predecessor the same start has no record: inheritance is what gave it one', async () => {
    const { start } = world();
    await start('first');
    const next = await start('next', { internal: successor });
    expect(recordOf(next)).toBeUndefined();
    expect(controlOf(next)).toBeUndefined();
  });

  test("another person's successor cannot start the engine", async () => {
    const { start, attempt, starts } = world();
    const first = await start('first');
    asSuccessorOf(first);
    const refused = await attempt('next', {
      internal: successor,
      context: { userId: 'human:test:someone-else' },
    });
    expect(refused).toMatchObject({
      status: 'rejected',
      code: ENGINE_OWNER_ONLY_CODE,
    });
    expect(starts).toEqual([first]);
  });

  test('the owner’s device can start but cannot inherit the operator’s tools', async ({
    onTestFinished,
  }) => {
    const device = 'human:device:paired';
    registerOperatorOwnerSource({
      isOperatorOwned: (id) => id === device,
      operatorOwnedIds: () => [OWNER, device],
    });
    onTestFinished(() => registerOperatorOwnerSource(undefined));
    const { start } = world();
    asSuccessorOf(await start('first'));
    const next = await start('next', {
      internal: successor,
      context: { userId: device },
    });
    expect(recordOf(next)).toBeUndefined();
    expect(controlOf(next)).toBeUndefined();
  });

  test("a successor started under another conversation's identity has none", async () => {
    const { start } = world();
    asSuccessorOf(await start('first'));
    const next = await start('next', {
      internal: {
        ...successor,
        conversationIdentity: {
          conversationId: 'another',
          environmentId: 'station',
        },
      },
    });
    expect(recordOf(next)).toBeUndefined();
    expect(controlOf(next)).toBeUndefined();
  });

  test('a successor an agent caused has no record and no tools', async () => {
    const { start } = world();
    asSuccessorOf(await start('first'));
    const next = await start('next', {
      internal: successor,
      context: { clientOrigin: AGENT },
    });
    expect(recordOf(next)).toBeUndefined();
    expect(controlOf(next)).toBeUndefined();
  });

  // Review missing test 5. A caller that holds the whole Station Control
  // server on the in-process channel and acts for the owner continues a
  // conversation as that person (`verified-bound`), so its successor keeps
  // the record: the one deliberate exception to "a start an agent caused
  // carries none". A chat's default tools are never such a caller
  // (`station-control-default-set-caller.test.ts`).
  test('a successor caused by a bound Station Control caller acting for the owner keeps the record and the tools', async () => {
    const { start } = world();
    asSuccessorOf(await start('first'));
    const next = await start('next', {
      internal: successor,
      context: { clientOrigin: AGENT, ownerAttribution: 'verified-bound' },
    });
    expect(recordOf(next)).toEqual(RECORD);
    expect(controlOf(next)?.allowedTools).toEqual(CORE);
  });

  test('a conversation that started with none stays at none', async () => {
    const { start } = world();
    const first = await start('first', {
      metadata: { stationTools: 'none' },
    });
    expect(recordOf(first)).toEqual({ version: 1, tools: 'none' });
    asSuccessorOf(first);
    const next = await start('next', { internal: successor });
    expect(recordOf(next)).toEqual({ version: 1, tools: 'none' });
    expect(controlOf(next)).toBeUndefined();
  });
});

// Review finding 7 (missing test 14): a start that resolves to a restricted
// network is served fewer Station tools (#4769). Its instructions are
// composed from the tools it keeps, on every engine. The start decides its
// confinement before it resolves the Agent (`prepareStart`: `withConfinement`,
// then `resolveSessionAgentForStart`), so the resolver is handed the plan.
describe('a restricted network narrows the instructions with the tools', () => {
  const KEPT = restrictedNetworkStationControlTools(CORE);
  const WITHHELD = CORE.filter((name) => !KEPT.includes(name));
  const NETWORK = { network: { allowedHosts: [] } } as never;
  const textOf = (start: ProviderSessionStartInput) => {
    const receipt = instructionsOf(start);
    return receipt?.appendText ?? receipt?.firstTurnText ?? '';
  };

  test('the restriction withholds some of the eleven, including delegate_task', () => {
    expect(KEPT.length).toBeGreaterThan(0);
    expect(KEPT.length).toBeLessThan(CORE.length);
    expect(WITHHELD).toContain('delegate_task');
  });

  test.each(['claude', 'codex', 'acp', 'opencode'] as const)(
    '%s: on a restricted network the text names none of the withheld tools; on an open one it names them',
    async (provider) => {
      const open = await resolverFor()(recorded({ provider }));
      expect(textOf(open)).toContain('`delegate_task`');
      const restricted = await resolverFor()(
        recorded({ provider, confinementPlan: NETWORK }),
      );
      // The tool list itself is not this resolver's to narrow: the adapters
      // and the route do that. Only the text is.
      expect(controlOf(restricted)?.allowedTools).toEqual(CORE);
      const text = textOf(restricted);
      for (const name of WITHHELD) expect(text).not.toContain(`\`${name}\``);
    },
  );

  test('Claude with an authored prompt: the system-prompt append is the narrowed text, or none when nothing is left to say', async () => {
    const open = await resolverFor({ prompt: 'Authored.' })(recorded());
    expect(open.agent?.stationInstructions).toContain('`delegate_task`');
    const restricted = await resolverFor({ prompt: 'Authored.' })(
      recorded({ confinementPlan: NETWORK }),
    );
    const append = restricted.agent?.stationInstructions ?? '';
    for (const name of WITHHELD) expect(append).not.toContain(`\`${name}\``);
    expect(append).toBe(instructionsOf(restricted)?.appendText ?? '');
    // The Agent's own prompt is untouched.
    expect(restricted.agent?.systemPrompt).toBe(open.agent?.systemPrompt);
  });

  test('a session that holds Station Control without the default set is told what it was told before, restricted or not', async () => {
    const station = (confinementPlan?: never) =>
      createSessionAgentResolver({
        stationDefaultToolsEnabled: () => true,
        loadAgentSpec: async () =>
          ({ name: 'Station', prompt: '' }) as AgentSpec,
        resolveToolServer: async (id) => stationControl(id),
        resolveSkillDir: async () => null,
      })(
        recorded({
          more: { agentSlug: 'station' },
          ...(confinementPlan ? { confinementPlan } : {}),
        }),
      );
    const open = await station();
    expect(controlOf(open)?.stationDefault).toBeUndefined();
    expect(textOf(open)).not.toBe('');
    expect(textOf(await station(NETWORK))).toBe(textOf(open));
  });
});
