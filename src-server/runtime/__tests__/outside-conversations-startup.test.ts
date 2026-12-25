/**
 * The real `StationRuntime` starting on a home that never recorded whether to
 * follow conversations outside projects. Only the network listeners, host
 * probes and file watcher are replaced, as in
 * `silent-tool-server-startup.test.ts`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../domain/config-loader.js';
import { ensureStationHomeSchema } from '../../domain/home-schema-gate.js';
import { attachedSessionsOutsideProjectsEnabled } from '../../services/orchestration/attached-session-follow-service.js';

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
let runtime: InstanceType<typeof StationRuntime> | undefined;

afterEach(async () => {
  await runtime?.shutdown();
  runtime = undefined;
  vi.unstubAllEnvs();
});

/** One start and one orderly stop. */
async function startOnce(home: string) {
  runtime = new StationRuntime({
    projectHomeDir: home,
    port: 31_144,
    host: '127.0.0.1',
  });
  await runtime.initialize();
  await runtime.shutdown();
  runtime = undefined;
}

test('starting keeps an older home following, and a Reset stays off through the next start', {
  timeout: 60_000,
}, async () => {
  // No engine's real history may be read, whatever this start follows.
  const engines = makeTempDir('station-outside-engines-');
  vi.stubEnv('HOME', engines);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(engines, 'claude'));
  vi.stubEnv('CODEX_HOME', join(engines, 'codex'));
  const home = makeTempDir('station-outside-startup-');
  await ensureStationHomeSchema(home);
  mkdirSync(join(home, 'config'), { recursive: true });
  const configPath = join(home, 'config', 'app.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      defaultModel: 'fixture:latest',
      builtinAgentEngineConnectionId: null,
    }),
  );
  const stored = () =>
    JSON.parse(readFileSync(configPath, 'utf-8'))
      .attachedSessionsOutsideProjects;

  await startOnce(home);
  expect(stored()).toBe(true);

  // What "Reset Station settings" sends for a stored key.
  const loader = new ConfigLoader({ projectHomeDir: home });
  await loader.updateAppConfig({
    attachedSessionsOutsideProjects: null,
  } as never);
  loader.dispose();

  await startOnce(home);
  expect(stored()).toBeUndefined();
  const reader = new ConfigLoader({ projectHomeDir: home });
  await expect(
    attachedSessionsOutsideProjectsEnabled(() => reader.loadAppConfig()),
  ).resolves.toBe(false);
  reader.dispose();
});
