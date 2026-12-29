import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  createStationTempDirSync,
  removeStationTempDirSync,
} from '@kontourai/station-shared/temp-dir';
import { afterEach, beforeEach, test, vi } from 'vitest';
import {
  createMemoizedTauriShellFixtureStop,
  type TauriShellFixtureCleanupReceipt,
} from '../../tests/tauri-shell/direct-webdriver.js';
import { executeOwnedCommand } from '../lib/owned-process.mjs';
import { tauriShellBinaryCandidates } from '../run-tauri-shell-e2e.mjs';

const roots: string[] = [];
let previousStationTempRoot: string | undefined;

beforeEach(() => {
  previousStationTempRoot = process.env.STATION_TEMP_ROOT;
  process.env.STATION_TEMP_ROOT = tmpdir();
});

afterEach(() => {
  for (const root of roots.splice(0)) removeStationTempDirSync(root);
  if (previousStationTempRoot === undefined)
    delete process.env.STATION_TEMP_ROOT;
  else process.env.STATION_TEMP_ROOT = previousStationTempRoot;
});

// Exercise main() and its filtered environment without launching an app.
// Stay under this checkout so git and the real tsx loader resolve as usual.
test.runIf(process.platform === 'darwin')(
  'the packaged child receives both requested paths and excludes an unrelated variable',
  () => {
    const root = createStationTempDirSync(
      'packaged-runner',
      resolve('.kontourai'),
    );
    roots.push(root);
    const runner = join(root, 'scripts/run-tauri-shell-e2e.mjs');
    const spec = join(root, 'tests/tauri-shell/packaged-start.e2e.ts');
    const current = tauriShellBinaryCandidates(root, 'darwin', true)[0];
    const older = join(root, 'older app');
    for (const file of [runner, spec, current])
      mkdirSync(dirname(file), { recursive: true });
    copyFileSync(resolve('scripts/run-tauri-shell-e2e.mjs'), runner);
    symlinkSync(resolve('scripts/lib'), join(root, 'scripts/lib'), 'dir');
    for (const file of [current, older])
      writeFileSync(file, '', { mode: 0o600 });
    writeFileSync(
      spec,
      `
    const env = process.env;
    console.log(JSON.stringify([
      env.STATION_TAURI_E2E_BINARY, env.STATION_TAURI_E2E_OLDER_BINARY,
      env.STATION_TAURI_E2E_OLDER_SHA, Boolean(env.UNRELATED_FIXTURE_VALUE),
    ]));
  `,
    );
    const sha = 'a'.repeat(40);
    const run = (binary?: string) =>
      spawnSync(process.execPath, [runner, '--lane=packaged-start'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
        env: {
          HOME: root,
          TMPDIR: root,
          PATH: process.env.PATH,
          STATION_TAURI_E2E_OLDER_BINARY: binary,
          STATION_TAURI_E2E_OLDER_SHA: sha,
          UNRELATED_FIXTURE_VALUE: 'private',
        },
      });
    const child = run(older);
    assert.equal(child.status, 0);
    assert.deepEqual(JSON.parse(child.stdout), [current, older, sha, false]);
    const omitted = run();
    assert.equal(omitted.status, 1);
    assert.match(omitted.stderr, /older binary/);
  },
);

test.skipIf(process.platform === 'win32').each([
  {
    name: 'kills a delayed sidecar descendant before removing the shell fixture root',
    cleanupFails: false,
  },
  {
    name: 'retains final fixture inventory when settled-process cleanup fails',
    cleanupFails: true,
  },
])('$name', async ({ cleanupFails }) => {
  const stationRoot = createStationTempDirSync('station-tauri-shell-e2e');
  roots.push(stationRoot);
  const instance = basename(stationRoot);
  const configDirectory = join(stationRoot, 'instances', instance, 'config');
  const appConfig = join(configDirectory, 'app.json');
  const descendantReady = join(stationRoot, 'sidecar-ready');
  mkdirSync(configDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(appConfig, '{}\n', { mode: 0o600 });
  const appLog = createWriteStream(join(stationRoot, 'app.log'));

  // The owned leader exits immediately, leaving a same-group sidecar-like
  // descendant that would recreate app.json after the old 250ms quiet check.
  const descendantProgram = [
    'const fs = require("node:fs");',
    `fs.writeFileSync(${JSON.stringify(descendantReady)}, 'ready');`,
    `setTimeout(() => { fs.mkdirSync(${JSON.stringify(configDirectory)}, { recursive: true }); fs.writeFileSync(${JSON.stringify(appConfig)}, '{"firstRun":{"pending":true}}\\n'); }, 1100);`,
    'setInterval(() => {}, 1000);',
  ].join('\n');
  const leaderProgram = [
    'const { spawn } = require("node:child_process");',
    `spawn(${JSON.stringify(process.execPath)}, ["-e", ${JSON.stringify(descendantProgram)}], { stdio: "inherit" });`,
    'process.exit(0);',
  ].join('\n');
  const execution = executeOwnedCommand(
    process.execPath,
    ['-e', leaderProgram],
    spawn,
    'Tauri shell delayed sidecar regression',
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  const child = execution.child;
  if (!('once' in child))
    throw new Error('Tauri shell delayed sidecar fixture failed to launch');
  child.stdout?.pipe(appLog, { end: false });
  child.stderr?.pipe(appLog, { end: false });

  let receipt: TauriShellFixtureCleanupReceipt | undefined;
  let settledCleanupCalls = 0;
  const driver = {
    close: vi.fn(async () => {
      throw new Error('injected WebDriver close failure');
    }),
  };
  const stop = createMemoizedTauriShellFixtureStop({
    driver,
    execution,
    appLog,
    stationRoot,
    onProcessGroupSettled: async (settledRoot) => {
      assert.equal(settledRoot, stationRoot);
      assert.equal(execution.isAlive(), false);
      assert.equal(readFileSync(appConfig, 'utf8'), '{}\n');
      settledCleanupCalls += 1;
      if (cleanupFails) throw new Error('injected credential cleanup failure');
    },
    onReceipt: (value) => {
      receipt = value;
    },
  });

  try {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('owned fixture leader did not exit')),
          5_000,
        );
        child.once('exit', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
    assert.equal(child.exitCode, 0);
    const readyDeadline = Date.now() + 5_000;
    while (!existsSync(descendantReady) && Date.now() < readyDeadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(
      existsSync(descendantReady),
      true,
      'the sidecar-like descendant must confirm it is running before parent exit cleanup',
    );
    assert.equal(
      execution.isAlive(),
      true,
      'the delayed descendant should remain in the owned group after its leader exits',
    );
    await new Promise((resolve) => setTimeout(resolve, 350));

    const expectedError = cleanupFails
      ? /Tauri shell fixture cleanup failed/
      : /injected WebDriver close failure/;
    await assert.rejects(stop(), expectedError);
    await assert.rejects(stop(), expectedError);
    assert.equal(driver.close.mock.calls.length, 1);
    assert.equal(settledCleanupCalls, 1);
    assert.equal(appLog.closed, true);
    assert.equal(receipt?.processGroupId, child.pid);
    assert.equal(receipt?.processGroupSettled, true);
    assert.equal(receipt?.childExitCodeBeforeTermination, 0);
    assert.equal(receipt?.appConfigRemoved, !cleanupFails);
    assert.equal(
      receipt?.fixtureRootExistsImmediatelyAfterRemoval,
      cleanupFails ? undefined : false,
    );
    assert.equal(
      receipt?.fixtureRootExistsAfterQuietPeriod,
      cleanupFails ? undefined : false,
    );
    assert.equal(receipt?.fixtureRootRemoved, !cleanupFails);
    if (cleanupFails) {
      assert.equal(readFileSync(appConfig, 'utf8'), '{}\n');
      await assert.rejects(
        stop(),
        (error: unknown) =>
          error instanceof AggregateError &&
          error.errors.some(
            (entry) =>
              entry instanceof Error &&
              entry.message ===
                `Settled-process cleanup failed; fixture root was retained at ${stationRoot}.`,
          ),
      );
    }

    // Let the descendant's delayed write deadline pass. A parent-PID-only stop
    // would have returned while it was alive and this would find a recreated
    // root/config; process-group settlement prevents the write entirely.
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(existsSync(appConfig), cleanupFails);
    assert.equal(existsSync(stationRoot), cleanupFails);
  } finally {
    await stop().catch(() => {});
  }
});
