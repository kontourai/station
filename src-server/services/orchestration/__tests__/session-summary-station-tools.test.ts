/**
 * #6067: a chat's own record of its Station tools, as its Session summary
 * carries it. The parity table in `station-tools-server.test.ts` proves the
 * record matches the resolver and the Agent row for every engine family and
 * Agent state; this file covers what only a chat has: who started it, how
 * the engine answered, a restart, and the bounded projection a list reads.
 */
import { join } from 'node:path';
import {
  type AgentSpec,
  STATION_DEFAULT_ORCHESTRATION_TOOLS,
} from '@kontourai/station-contracts/agent';
import {
  type EngineId,
  type ProviderSession,
  type ProviderSessionStartInput,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
  STATION_SESSION_TOOLS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { mergeCapabilityDeliveryMetadata } from '../../../providers/adapters/capability-delivery-metadata.js';
import { stationDefaultToolsAbsent } from '../../../providers/adapters/station-default-tools-mcp.js';
import { builtinStationControlServerPath } from '../../../runtime/bootstrap/station-control-runtime-env.js';
import { restrictedNetworkStationControlTools } from '../../../tools/station-control-policy.js';
import { EventStore } from '../event-store.js';
import { buildOrchestrationSessionSummary } from '../orchestration-session-state.js';
import { createSessionAgentResolver } from '../session-agent-resolution.js';
import { SESSION_OWNER_ATTRIBUTION_METADATA_KEY } from '../session-owner-attribution.js';

const SET = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];
const THREAD = 'thread-station-tools';
const AT = '2026-12-18T10:00:00.000Z';
const makeTempDir = trackTempDirs();

const resolverFor = (
  options: { enabled?: boolean; coordinator?: boolean } = {},
) =>
  createSessionAgentResolver({
    stationDefaultToolsEnabled: () => options.enabled !== false,
    isCoordinatorSession: () => options.coordinator === true,
    loadAgentSpec: async () =>
      ({ name: 'Engine Agent', prompt: '' }) as AgentSpec,
    resolveToolServer: async (id): Promise<ToolDef | null> =>
      id === 'station-control'
        ? ({
            id,
            kind: 'mcp',
            transport: 'stdio',
            command: 'node',
            args: [builtinStationControlServerPath()],
          } as ToolDef)
        : null,
    resolveSkillDir: async () => null,
  });

const chatStart = (
  metadata: Record<string, unknown> = {},
  rest: Partial<ProviderSessionStartInput> = {},
  provider: EngineId = 'acp',
): ProviderSessionStartInput => ({
  threadId: THREAD,
  provider,
  ...rest,
  metadata: {
    agentSlug: 'engine-agent',
    userId: 'human:test:owner',
    [STATION_SESSION_TOOLS_METADATA_KEY]: {
      version: 1,
      tools: 'orchestration',
    },
    ...metadata,
  },
});

function started(
  metadata: Record<string, unknown> | undefined,
  id = 'started',
): CanonicalRuntimeEvent {
  return {
    eventId: id,
    provider: 'acp',
    threadId: THREAD,
    createdAt: AT,
    method: 'session.started',
    sessionId: THREAD,
    ...(metadata ? { metadata } : {}),
  };
}

function configured(
  metadata: Record<string, unknown> | undefined,
  id: string,
): CanonicalRuntimeEvent {
  return {
    eventId: id,
    provider: 'acp',
    threadId: THREAD,
    createdAt: AT,
    method: 'session.configured',
    sessionId: THREAD,
    ...(metadata ? { metadata } : {}),
  };
}

const persisted: ProviderSession = {
  provider: 'acp',
  threadId: THREAD,
  status: 'ready',
  createdAt: AT,
  updatedAt: AT,
};

function summarize(events: CanonicalRuntimeEvent[]) {
  return buildOrchestrationSessionSummary({
    persisted,
    answerability: {
      threadAttachment: 'detached',
      providerRegistered: true,
      observedBy: 'test',
      observedAt: AT,
    },
    events,
  }).stationTools;
}

/** What the ACP adapter writes when the engine's handshake had no HTTP MCP. */
function engineRefused(
  metadata: Record<string, unknown> | undefined,
  detail = 'this engine did not advertise HTTP MCP',
) {
  return mergeCapabilityDeliveryMetadata(metadata, 'toolServers', {
    source: 'agent',
    requested: ['station-control'],
    delivered: [],
    undelivered: [stationDefaultToolsAbsent(detail)],
  });
}

describe('what a chat records about its Station tools', () => {
  test.each([
    [
      'a delegated child',
      chatStart({ delegation: { parentSessionId: 'parent', depth: 1 } }),
      'agent-started',
    ],
    [
      'a chat an agent started for its owner',
      chatStart({
        [SESSION_OWNER_ATTRIBUTION_METADATA_KEY]: { kind: 'agent' },
      }),
      'agent-started',
    ],
    [
      'a chat started before the switch was on',
      chatStart({ [STATION_SESSION_TOOLS_METADATA_KEY]: undefined }),
      'not-started-with',
    ],
    [
      'a chat started with stationTools: none',
      chatStart({
        [STATION_SESSION_TOOLS_METADATA_KEY]: { version: 1, tools: 'none' },
      }),
      'declined',
    ],
    ['the Station Agent', chatStart({ agentSlug: 'station' }), 'station-agent'],
  ])('%s has none, and says why', async (_name, input, reason) => {
    const start = await resolverFor()(input);
    expect(
      start.agent?.toolServers?.find((server) => server.stationDefault),
    ).toBeUndefined();
    expect(summarize([started(start.metadata)])).toEqual({
      tools: [],
      reason,
    });
  });

  test('a coordinator holds Station Control itself, and says so', async () => {
    const start = await resolverFor({ coordinator: true })(chatStart());
    const control = start.agent?.toolServers?.find(
      (server) => server.id === 'station-control',
    );
    expect(control?.coordinatorDerived).toBe(true);
    expect(summarize([started(start.metadata)])).toEqual({
      tools: [],
      reason: 'station-control',
    });
  });

  test('a restricted network records the narrower list the start was served', async () => {
    const start = await resolverFor()(
      chatStart({}, { confinementPlan: { network: {} } as never }),
    );
    const narrowed = restrictedNetworkStationControlTools(SET);
    expect(narrowed.length).toBeGreaterThan(0);
    expect(narrowed).not.toEqual(SET);
    expect(summarize([started(start.metadata)])?.tools).toEqual(narrowed);
  });

  test('with the switch off, a chat that never had them records nothing', async () => {
    const start = await resolverFor({ enabled: false })(
      chatStart({ [STATION_SESSION_TOOLS_METADATA_KEY]: undefined }),
    );
    expect(
      (
        start.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
          | SessionCapabilityDeliveryMetadata
          | undefined
      )?.stationTools,
    ).toBeUndefined();
    expect(summarize([started(start.metadata)])).toBeUndefined();
  });
});

describe('the engine’s answer and later starts', () => {
  test('an engine that refused the server reads as none, with the reason', async () => {
    const start = await resolverFor()(chatStart());
    expect(summarize([started(start.metadata)])?.tools).toEqual(SET);
    expect(
      summarize([
        started(start.metadata),
        configured(engineRefused(start.metadata), 'refused'),
      ]),
    ).toEqual({ tools: [], reason: 'engine-outdated' });
    const failed = mergeCapabilityDeliveryMetadata(
      start.metadata,
      'toolServers',
      {
        source: 'agent',
        requested: ['station-control'],
        undelivered: [
          {
            capability: 'toolServers',
            id: 'station-control',
            reason: 'delivery-failed',
          },
        ],
      },
    );
    expect(
      summarize([started(start.metadata), configured(failed, 'failed')]),
    ).toEqual({ tools: [], reason: 'delivery-failed' });
  });

  test('a restart re-resolves, and its own record replaces the earlier one', async () => {
    const first = await resolverFor()(chatStart());
    const offNow = await resolverFor({ enabled: false })(chatStart());
    expect(
      summarize([started(first.metadata), started(offNow.metadata, 'again')]),
    ).toEqual({ tools: [], reason: 'switch-off' });
    // A restart that recorded nothing claims nothing.
    expect(
      summarize([started(first.metadata), started(undefined, 'bare')]),
    ).toBeUndefined();
  });

  test('a list read keeps the engine’s answer after later configuration events', async () => {
    const start = await resolverFor()(chatStart());
    const store = new EventStore(
      join(makeTempDir('station-tools-'), 'events.sqlite'),
    );
    try {
      store.appendEvent(started(start.metadata));
      store.appendEvent(configured({ approvalMode: 'auto' }, 'mode-0'));
      store.appendEvent(configured(engineRefused(start.metadata), 'refused'));
      // A first and a latest configuration slot exist; the answer sits
      // between them and would fall out without its own fact.
      for (const id of ['mode-1', 'mode-2', 'mode-3'])
        store.appendEvent(configured({ approvalMode: 'ask' }, id));
      // One session's read, and the batched read a session list makes.
      for (const events of [
        store.listSessionProjectionEvents(THREAD),
        store.listSessionProjectionEventsForThreads([THREAD]).get(THREAD) ??
          [],
      ])
        expect(summarize(events.map((event) => event.payload))).toEqual({
          tools: [],
          reason: 'engine-outdated',
        });
    } finally {
      store.close();
    }
  });
});
