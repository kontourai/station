/**
 * #5995: the engine a plugin install offers an Agent that names none is the
 * engine Station's default Agent runs on, resolved the way the built-in
 * binding is (explicit Settings choice, else the single capable engine when
 * no model connection is ready), and offering it records no adoption.
 */
import { expect, test, vi } from 'vitest';
import { StationRuntime } from '../station-runtime.js';

function engine(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: id,
    name: id,
    enabled: true,
    status: 'ready',
    config: { engineId: id },
    capabilities: ['agent-runtime'],
    ...overrides,
  };
}

function runtimeWith(
  connections: unknown[],
  appConfig: Record<string, unknown> = {},
) {
  const updateAppConfig = vi.fn();
  // The runtime's collaborators are private; the test supplies only the three
  // this read touches on a bare prototype instance.
  const runtime: StationRuntime = Object.assign(
    Object.create(StationRuntime.prototype),
    {
      connectionService: { listRuntimeConnections: async () => connections },
      configLoader: { loadAppConfig: async () => appConfig, updateAppConfig },
      providerService: { listProviderConnections: () => [] },
    },
  );
  return { runtime, updateAppConfig };
}

test('with no model connection, the single capable engine is offered and nothing is adopted', async () => {
  const { runtime, updateAppConfig } = runtimeWith([engine('claude')]);
  expect(await runtime.describePluginAgentEngineChoice()).toEqual({
    defaultConnectionId: 'claude',
    connectionIds: ['claude'],
  });
  expect(updateAppConfig).not.toHaveBeenCalled();
});

test("the engine chosen for Station's Agent in Settings is the one offered", async () => {
  const { runtime } = runtimeWith([engine('claude'), engine('codex')], {
    builtinAgentEngineConnectionId: 'codex',
  });
  expect(
    (await runtime.describePluginAgentEngineChoice()).defaultConnectionId,
  ).toBe('codex');
});

test("Station's own engine chosen in Settings offers no engine", async () => {
  const { runtime } = runtimeWith([engine('claude')], {
    builtinAgentEngineConnectionId: null,
  });
  expect(
    (await runtime.describePluginAgentEngineChoice()).defaultConnectionId,
  ).toBeNull();
});

test('with no engine set up, none is offered and only enabled engines can be named', async () => {
  const { runtime } = runtimeWith([
    engine('claude', { enabled: false }),
    engine('codex', { status: 'needs-setup' }),
  ]);
  expect(await runtime.describePluginAgentEngineChoice()).toEqual({
    defaultConnectionId: null,
    connectionIds: ['codex'],
  });
});
