/**
 * The real `StationRuntime` with its real routes and stores, started once and
 * stopped once. The shared clean-up of test folders closes what a test left
 * open (`temp-dirs.ts`), so this is the one place that proves Station itself
 * leaves no database open when it stops. Only the network listeners and the
 * questions to the computer about installed engines are replaced, as in
 * `silent-tool-server-startup.test.ts`.
 */
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import {
  openDatabasesIn,
  trackTempDirs,
} from '../../__test-utils__/temp-dirs.js';
import { ensureStationHomeSchema } from '../../domain/home-schema-gate.js';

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
vi.mock('../../routes/operations/voice.js', async (original) => ({
  ...(await original<typeof import('../../routes/operations/voice.js')>()),
  attachVoiceWebSocket: vi.fn(),
}));
// From source, Station's worker threads start `esbuild` through `tsx`. On
// Windows that process can inherit the output of a PowerShell started at the
// same moment, and waiting for that one then never ends. A built Station's
// workers start no process. `local-grant-file` has tests of its own.
vi.mock('../../security/local-grant-file.js', async (original) => ({
  ...(await original<typeof import('../../security/local-grant-file.js')>()),
  writeLocalGrantSecretFile: () => 'stop-closes-stores-test',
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

test('a stopped Station leaves no database open, so its folder can be removed', {
  timeout: 120_000,
}, async () => {
  const engines = makeTempDir('station-stop-engines-');
  vi.stubEnv('HOME', engines);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(engines, 'claude'));
  vi.stubEnv('CODEX_HOME', join(engines, 'codex'));
  const home = realpathSync(makeTempDir('station-stop-home-'));
  vi.stubEnv('STATION_HOME', home);
  await ensureStationHomeSchema(home);
  mkdirSync(join(home, 'config'), { recursive: true });
  writeFileSync(
    join(home, 'config', 'app.json'),
    JSON.stringify({
      defaultModel: 'fixture:latest',
      builtinAgentEngineConnectionId: null,
      attachedSessionsOutsideProjects: false,
    }),
  );
  const openStores = () =>
    openDatabasesIn(home).map((database) => basename(database.location()!));

  runtime = new StationRuntime({
    projectHomeDir: home,
    port: 31_244,
    host: '127.0.0.1',
  });
  await runtime.initialize();
  // Without these the check below would prove nothing.
  expect(openStores()).toEqual(
    expect.arrayContaining([
      'orchestration.sqlite',
      'scheduler.sqlite',
      'project-rooms.sqlite',
      'reactive-watches.sqlite',
    ]),
  );

  await runtime.shutdown();
  runtime = undefined;

  expect(openStores()).toEqual([]);
  // Straight from the file system: Windows refuses this while any thread of
  // Station still holds a file.
  rmSync(home, { recursive: true });
});
