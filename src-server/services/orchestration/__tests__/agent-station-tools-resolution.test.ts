import { join } from 'node:path';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterShape,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { builtinStationControlServerPath } from '../../../runtime/bootstrap/station-control-runtime-env.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { createSessionAgentResolver } from '../session-agent-resolution.js';

const makeTempDir = trackTempDirs();
const worlds: Array<{ service: OrchestrationService; store: EventStore }> = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) {
    await world.service.shutdown();
    world.store.close();
  }
});

function world() {
  const starts: ProviderSessionStartInput[] = [];
  const events = new AsyncEventQueue<any>();
  const adapter: ProviderAdapterShape = {
    provider: 'claude',
    metadata: {
      displayName: 'fake Claude',
      description: 'Station tools from chat fixture',
      capabilities: ['agent-runtime'],
    },
    async startSession(input) {
      starts.push(input);
      const now = new Date().toISOString();
      events.push({
        eventId: `start-${input.threadId}`,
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
    streamEvents: (options) => events.iterable(options),
  };
  const store = new EventStore(
    join(makeTempDir('agent-station-tools-'), 'events.sqlite'),
  );
  const state = {
    previewOn: true,
    spec: {
      name: 'Claude Code',
      prompt: '',
      tools: { mcpServers: [] },
    } as AgentSpec,
  };
  const service = new OrchestrationService({
    chatStationToolsEnabled: () => state.previewOn,
    eventStore: store,
    eventBus: new EventBus(),
    logger: { debug: vi.fn(), warn: vi.fn() },
    adapterRegistry: {
      register() {},
      get: (provider: string) => (provider === 'claude' ? adapter : undefined),
      list: () => [adapter],
    },
    resolveSessionAgent: createSessionAgentResolver({
      // The Agent as it is on disk NOW: a test edits it between reads.
      loadAgentSpec: async () => structuredClone(state.spec),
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
    }),
  } as never);
  worlds.push({ service, store });
  const start = async (
    threadId: string,
    owner?: string,
    agentSlug = 'claude',
  ) => {
    await service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'claude',
          metadata: {
            ...(owner ? { userId: owner } : {}),
            agentSlug,
            conversationId: threadId,
          },
        },
      },
      owner ? { userId: owner } : undefined,
    );
    for (
      let i = 0;
      i < 100 &&
      !store.listEventsByMethods(threadId, ['session.started']).length;
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
  };
  return { service, state, starts, start };
}

test('an ordinary owned Session cannot gain Station Control from a legacy attachment', async () => {
  const { service, state, starts, start } = world();
  state.spec = {
    ...state.spec,
    tools: { mcpServers: ['station-control'], mcpLoading: 'on-demand' },
  };
  await start('chat', 'owner');
  expect(starts).toHaveLength(1);
  expect(starts[0]?.agent?.toolServers).toEqual([]);
  expect(await service.resolveAgentStationControl('chat')).toBeUndefined();
});

test('an owned Station Session can resolve its Control attachment while the preview is on', async () => {
  const { service, state, starts, start } = world();
  await start('station-chat', 'owner', 'station');
  expect(starts[0]?.agent?.toolServers).toEqual([
    expect.objectContaining({ id: 'station-control' }),
  ]);
  expect(
    await service.resolveAgentStationControl('station-chat'),
  ).toMatchObject({
    id: 'station-control',
  });
  state.previewOn = false;
  expect(
    await service.resolveAgentStationControl('station-chat'),
  ).toBeUndefined();
});

test('an unowned Station Session cannot resolve Control mid-run', async () => {
  const { service, starts, start } = world();
  await start('unowned', undefined, 'station');
  expect(starts[0]?.agent?.toolServers).toEqual([
    expect.objectContaining({ id: 'station-control' }),
  ]);
  expect(await service.resolveAgentStationControl('unowned')).toBeUndefined();
});
