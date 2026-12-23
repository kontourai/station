/**
 * The real `StationRuntime` starting and reloading while a tool server says
 * nothing. Only the network listeners, host probes and file watcher around it
 * are replaced, as in `runtime-cold-start-custom-agent.test.ts`; the Agents,
 * the loader, the connections and the tool servers are real.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { toolServerFixtures } from '../../__test-utils__/tool-server-fixture.js';
import { ensureStationHomeSchema } from '../../domain/home-schema-gate.js';

vi.mock('../routes/runtime-routes.js', () => ({
  configureRuntimeRoutes: () => ({
    schedulerService: { stop: async () => {} },
    notificationService: { shutdown: () => {} },
    kitLifecycleReady: Promise.resolve(),
  }),
}));
vi.mock('chokidar', () => ({
  watch: () => ({
    on: vi.fn().mockReturnThis(),
    close: async () => {},
  }),
}));
vi.mock('../bootstrap/station-http-server.js', () => ({
  stationHttpServer: (config: { configure(app: Hono): unknown }) => ({
    start: async () => {
      await config.configure(new Hono());
      return { port: 0 };
    },
    stop: async () => {},
    isRunning: () => true,
  }),
}));
vi.mock('../../routes/operations/voice.js', () => ({
  attachVoiceWebSocket: vi.fn(),
  pinnedVoiceUpgrade: vi.fn(() => () => undefined),
}));
vi.mock('../../providers/llm/bedrock.js', async (original) => ({
  ...(await original<typeof import('../../providers/llm/bedrock.js')>()),
  checkBedrockCredentials: async () => false,
}));
vi.mock('../bootstrap/runtime-startup.js', async (original) => ({
  ...(await original<typeof import('../bootstrap/runtime-startup.js')>()),
  checkOllamaAvailability: async () => false,
}));
vi.mock('../bootstrap/store-integrity-verification.js', () => ({
  startStoreIntegrityVerification: () => () => {},
}));
vi.mock('../bootstrap/engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites: async () => {},
}));
vi.mock('../bootstrap/native-engine-adoption.js', async (original) => ({
  ...(await original<
    typeof import('../bootstrap/native-engine-adoption.js')
  >()),
  adoptDetectedNativeEngines: async () => ({ outcomes: {} }),
}));

const { StationRuntime } = await import('../bootstrap/station-runtime.js');

const makeTempDir = trackTempDirs();
const toolServer = toolServerFixtures();
let runtime: InstanceType<typeof StationRuntime> | undefined;

afterEach(async () => {
  await runtime?.shutdown();
  runtime = undefined;
});

async function homeWith(
  servers: Record<string, string>,
  agents: Record<string, string[]>,
): Promise<string> {
  const home = makeTempDir('station-silent-tool-server-');
  await ensureStationHomeSchema(home);
  const write = (path: string[], value: unknown) => {
    mkdirSync(join(home, ...path.slice(0, -1)), { recursive: true });
    writeFileSync(join(home, ...path), JSON.stringify(value));
  };
  write(['config', 'app.json'], {
    defaultModel: 'fixture:latest',
    builtinAgentEngineConnectionId: null,
  });
  write(
    ['config', 'providers.json'],
    [
      {
        id: 'models',
        type: 'ollama',
        name: 'Models',
        enabled: true,
        capabilities: ['llm'],
        config: {
          baseUrl: 'http://127.0.0.1:1',
          defaultModel: 'fixture:latest',
        },
      },
    ],
  );
  for (const [id, endpoint] of Object.entries(servers))
    write(['integrations', id, 'integration.json'], {
      id,
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint,
      enabled: true,
    });
  for (const [slug, mcpServers] of Object.entries(agents))
    write(['agents', slug, 'agent.json'], {
      name: slug,
      prompt: 'Fixture.',
      execution: {
        agentConnectionId: 'station',
        modelConnectionId: 'models',
        modelId: 'fixture:latest',
      },
      tools: { mcpServers },
    });
  return home;
}

describe('a silent tool server and the running Station', {
  timeout: 60_000,
}, () => {
  test('Station starts, applies a saved setting, and gives the Agent its tools when the server answers', async () => {
    const slow = await toolServer({ silent: true, tools: ['late'] });
    const dead = await toolServer({ silent: true });
    const healthy = await toolServer();
    const home = await homeWith(
      {
        slow: slow.endpoint,
        dead: dead.endpoint,
        healthy: healthy.endpoint,
      },
      { helper: ['healthy', 'slow'], other: ['dead'] },
    );
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: 31_142,
      host: '127.0.0.1',
    });
    const inside = runtime as any;
    const names = (slug: string) =>
      (inside.agentTools.get(slug) ?? [])
        .map(({ name }: { name: string }) => name)
        .filter((name: string) => /^(slow|dead|healthy)_/.test(name));

    // A server that is silent holds an unfixed start up for a minute each.
    await runtime.initialize();
    expect(names('helper')).toEqual(['healthy_echo']);
    expect(inside.activeAgents.has('other')).toBe(true);
    expect(inside.mcpConnectionStatus.get('slow')).toEqual({
      connected: false,
      connecting: true,
    });

    const reloadedAt = performance.now();
    await inside.reloadAgents();
    // Inside the 10 s a save waits for its change to take effect.
    expect(performance.now() - reloadedAt).toBeLessThan(8_000);
    expect([slow.starts(), dead.starts(), healthy.starts()]).toEqual([1, 1, 1]);

    const context = inside.buildRuntimeContext();
    const revision = context.getAgentConfigurationRevision();
    const agent = context.activeAgents.get('helper');
    const running = inside.agentTools
      .get('helper')
      .find(({ name }: { name: string }) => name === 'healthy_echo');
    slow.answer();
    await vi.waitFor(
      () =>
        expect(names('helper').sort()).toEqual(['healthy_echo', 'slow_late']),
      { timeout: 10_000 },
    );

    // Nobody allowed either tool in advance, so with nobody there to ask, the
    // late one is refused exactly as the other is.
    const decide = (toolName: string) =>
      inside.agentHooksMap.get('helper').beforeToolCall(
        { toolName, toolCallId: toolName, toolArgs: {} },
        {
          agentSlug: 'helper',
          conversationId: 'approval-check',
          userId: 'fixture',
          traceId: 'fixture',
        },
      );
    const refused = await decide('healthy_echo');
    expect(refused).toMatchObject({ reason: expect.any(String) });
    expect(await decide('slow_late')).toEqual({
      ...refused,
      reason: refused.reason.replaceAll('healthy_echo', 'slow_late'),
    });

    // The turn already running on the earlier Agent carries on.
    expect(context.getAgentConfigurationRevision()).toBe(revision);
    expect(context.activeAgents.get('helper')).not.toBe(agent);
    expect(context.isRuntimeAgentCurrent('helper', agent)).toBe(true);
    await expect(running.execute({})).resolves.toBeDefined();
    expect(healthy.calls()).toBe(1);

    // A person's own change still refuses it, as it always has.
    await inside.reloadAgents();
    await expect(running.execute({})).rejects.toThrow(
      'configuration changed during the request',
    );
    expect(healthy.starts()).toBe(1);

    const stoppedAt = performance.now();
    await runtime.shutdown();
    runtime = undefined;
    expect(performance.now() - stoppedAt).toBeLessThan(15_000);
  });
});
