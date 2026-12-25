/**
 * While an update is trialled, its own server must be the one process that may
 * open the home. Who started a process is read from the operating system, so
 * this runs the real tree: a stand-in for it once hid that every packaged
 * update was refused, because archives put the process supervisor in between.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ensureStationHomeSchemaSync } from '../../packages/shared/src/station-home-schema.js';
import { HOME_LOCK_FILE } from '../../packages/supervisor/src/home-lock.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { localLabEnvironment } from '../lib/local-collaboration-process.mjs';
import { waitFor } from './fixtures/service-launcher-harness.js';
import type { AdmissionTreeSpec } from './fixtures/update-admission-tree.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const serverUrl = new URL('../../src-server/index.ts', import.meta.url);
const supervisorUrl = new URL(
  '../../packages/supervisor/src/main.ts',
  import.meta.url,
);
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
// The supervisor's control socket sits beside the home, and a socket path is
// short, so not below vitest's own temp directory.
const makeTempDir = trackTempDirs({
  base: process.env.STATION_VITEST_HOST_TMPDIR ?? tmpdir(),
});
let bundle = '';
let running: ChildProcess[] = [];

beforeAll(async () => {
  const result = await build({
    entryPoints: [
      join(import.meta.dirname, 'fixtures', 'update-admission-tree.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    write: false,
    logLevel: 'silent',
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });
  bundle = result.outputFiles[0].text;
}, 60_000);

afterEach(async () => {
  await Promise.all(
    running.map(
      (child) =>
        new Promise<void>((done) => {
          if (child.exitCode !== null || child.signalCode !== null)
            return done();
          child.once('exit', () => done());
          child.kill('SIGTERM');
        }),
    ),
  );
  running = [];
});

/** src-server/index.ts as its own process, away from this machine's Station. */
function serverEnvironment(root: string, home: string): NodeJS.ProcessEnv {
  const osHome = join(root, 'os');
  mkdirSync(osHome);
  return {
    ...localLabEnvironment(),
    NODE_OPTIONS: `--import ${import.meta.resolve('tsx')}`,
    TSX_TSCONFIG_PATH: join(repoRoot, 'tsconfig.json'),
    DOTENV_CONFIG_PATH: join(root, 'missing.env'),
    HOME: osHome,
    USERPROFILE: osHome,
    STATION_HOME: home,
    STATION_ROOT: join(root, 'station-root'),
    STATION_HOST: '127.0.0.1',
    PORT: '0',
    STATION_INSTANCE: 'svc',
    STATION_INSTANCE_ID: 'svc',
    STATION_STDOUT_HANDSHAKE: '1',
    OTEL_SDK_DISABLED: 'true',
    AWS_EC2_METADATA_DISABLED: 'true',
  };
}

function run(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env,
  });
  running.push(child);
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      output += chunk;
    });
  return { child, output: () => output };
}

/** A home whose update is being trialled right now, and the tree doing it. */
function trial(options: {
  supervised: boolean;
  shell?: boolean;
  /** Runs Station's server itself instead of the check alone. */
  realServer?: boolean;
}) {
  const root = realpathSync(makeTempDir('sa-'));
  const home = join(root, 'h');
  const installRoot = join(root, 'i');
  const runtime = join(installRoot, 'runtime');
  mkdirSync(home, { mode: 0o700 });
  ensureStationHomeSchemaSync(home);
  mkdirSync(join(home, 'service'));
  mkdirSync(join(runtime, 'update-backups', ID), { recursive: true });
  writeFileSync(
    join(home, 'service', 'svc.json'),
    JSON.stringify({
      platform: process.platform,
      instanceId: 'svc',
      kind: 'archive',
      baseDir: home,
      installRoot,
    }),
  );
  writeFileSync(
    join(runtime, 'service-state.json'),
    JSON.stringify({
      protocol: 1,
      activeVersion: '1.0.0',
      update: {
        id: ID,
        fromVersion: '1.0.0',
        targetVersion: '1.1.0',
        status: 'pending',
        phase: 'trial',
        attempts: 1,
      },
    }),
  );
  const program = join(root, 'tree.mjs');
  writeFileSync(program, bundle);
  // What a supervised server's entry is: a file it can run without arguments.
  const entry = join(root, 'server.mjs');
  writeFileSync(
    entry,
    options.realServer
      ? `await import(${JSON.stringify(serverUrl.href)});\n`
      : `process.argv[2] = 'server';\nawait import('./tree.mjs');\n`,
  );
  const spec: AdmissionTreeSpec = {
    home,
    lock: join(runtime, 'service-state.lock'),
    results: join(root, 'results'),
    supervisor: options.supervised
      ? [
          fileURLToPath(supervisorUrl),
          '--entry',
          entry,
          '--home',
          home,
          '--instance',
          'svc',
        ]
      : null,
    context: JSON.stringify({
      protocol: 1,
      installRoot,
      version: '1.1.0',
      role: 'trial',
      updateId: ID,
    }),
    shell: options.shell ?? false,
  };
  const specPath = join(root, 'spec.json');
  writeFileSync(specPath, JSON.stringify(spec));
  const env = options.realServer ? serverEnvironment(root, home) : process.env;
  const start = () => run([program, 'launcher', specPath], env);
  return { root, home, spec, start };
}

function resultOf({ root, start }: ReturnType<typeof trial>) {
  const results = join(root, 'results');
  const { output } = start();
  return (label: string) =>
    waitFor(
      label,
      () =>
        existsSync(results) &&
        readFileSync(results, 'utf8')
          .split('\n')
          .find((line) => line.startsWith(`${label}: `)),
      30_000,
      output,
    );
}

describe('the server an update trials', () => {
  it('may open the home through the process supervisor, as archives run it', async () => {
    const result = resultOf(trial({ supervised: true }));
    expect(await result('server')).toBe('server: admitted');
  });

  it('may open the home when `service run` starts it directly', async () => {
    const result = resultOf(trial({ supervised: false }));
    expect(await result('server')).toBe('server: admitted');
  });

  it.skipIf(process.platform === 'win32').each([true, false])(
    'is not every server its shells start (supervised: %s)',
    async (supervised) => {
      const result = resultOf(trial({ supervised, shell: true }));
      expect(await result('server')).toBe('server: admitted');
      expect(await result('from-shell')).toBe(
        'from-shell: STATION_HOME_UPDATE_UNFINISHED',
      );
    },
  );
});

describe("Station's own server, while an update is unfinished", () => {
  it('starts on the home when the launcher trials it', async () => {
    const { start } = trial({ supervised: true, realServer: true });
    const { child, output } = start();
    await waitFor(
      'listening, or an exit',
      () => output().includes('"event":"listening"') || child.exitCode !== null,
      150_000,
      output,
    );
    expect(child.exitCode, output()).toBeNull();
  }, 180_000);

  it('refuses before it writes anything when a person starts it', async () => {
    const { root, home } = trial({ supervised: true });
    const before = readdirSync(home, { recursive: true }).sort();
    const { child, output } = run(
      [fileURLToPath(serverUrl)],
      serverEnvironment(root, home),
    );
    await waitFor(
      'the refusal',
      () => child.exitCode !== null,
      150_000,
      output,
    );
    expect(child.exitCode, output()).toBe(78);
    expect(output()).toMatch(/^STATION_HOME_UPDATE_UNFINISHED: /m);
    // The empty lock file only says who may look at the folder.
    expect(
      readdirSync(home, { recursive: true })
        .filter((file) => file !== HOME_LOCK_FILE)
        .sort(),
    ).toEqual(before);
    expect(statSync(join(home, HOME_LOCK_FILE)).size).toBe(0);
  }, 180_000);
});
