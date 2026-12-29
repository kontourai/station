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

// Run the real packaged spec and its owned process cleanup in a disposable
// checkout. Only the app and WebDriver replies are stand-ins.
test
  .runIf(process.platform === 'darwin')
  .each(['passed', 'failed', 'blocked'] as const)(
  'independent current startup is %s and the older failure stays red',
  (outcome) => {
    const root = createStationTempDirSync(
      'packaged-start',
      resolve('.kontourai'),
    );
    roots.push(root);
    const dir = join(root, 'tests/tauri-shell');
    const output = join(root, '.kontourai/tauri-shell-e2e');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'scripts'));
    symlinkSync(resolve('scripts/lib'), join(root, 'scripts/lib'), 'dir');
    for (const file of [
      'packaged-start.e2e.ts',
      'packaged-start-diagnostic.ts',
      'packaged-start-page.ts',
      'report-visible.ts',
      'direct-webdriver.ts',
    ]) {
      copyFileSync(resolve('tests/tauri-shell', file), join(dir, file));
    }
    const older = join(root, 'older');
    const current = join(root, 'current');
    for (const app of [older, current]) {
      writeFileSync(app, '#!/bin/sh\nexec /bin/sleep 15\n', { mode: 0o700 });
    }
    const entry = join(dir, 'control.ts');
    writeFileSync(
      entry,
      `
    import { DirectWebDriver } from './direct-webdriver.js';
    import { existsSync, readFileSync } from 'node:fs';
    import { runInNewContext } from 'node:vm';
    DirectWebDriver.prototype.connect = async function () {
      const older = process.env.STATION_TAURI_E2E_BINARY === process.env.STATION_TAURI_E2E_OLDER_BINARY;
      if (!older) {
        const first = JSON.parse(readFileSync('.kontourai/tauri-shell-e2e/context.json', 'utf8'));
        const saved = JSON.parse(readFileSync('.kontourai/tauri-shell-e2e/packaged-start/result.json', 'utf8'));
        if (existsSync(first.stationRoot) || !saved.launches[0].cleanupConfirmed ||
            saved.failure.errorKind !== 'no such window') throw new Error('Unconfirmed first shutdown or missing evidence');
      }
      this.sessionId = 'PRIVATE';
      globalThis.fetch = async (url, init) => {
        const ok = value => Response.json({ value });
        if (init.method === 'DELETE') return ok(null);
        if (url.endsWith('/execute/async')) return ok(null);
        if (url.endsWith('/element')) return ok({ ELEMENT: 'composer' });
        if (url.endsWith('/screenshot')) return ok('YWJj');
        if (!url.endsWith('/execute/sync')) throw new Error('Unexpected WebDriver request');
        const { script } = JSON.parse(init.body);
        if (older || process.env.OUTCOME === 'failed') {
          return Response.json({ value: {
            error: older ? 'no such window' : 'invalid session id', message: 'PRIVATE',
          } }, { status: 500 });
        }
        const document = {
          readyState: 'complete', visibilityState: 'visible',
          querySelector: () => ({ innerText: 'PRIVATE', querySelectorAll: () => [],
            getAttribute: () => 'bbbbbbb' }),
        };
        return ok(runInNewContext('(function(){' + script + '})()', { document }));
      };
    };
    if (process.env.OUTCOME === 'blocked') {
      DirectWebDriver.prototype.close = async () => { throw new Error('PRIVATE'); };
    }
    await import('./packaged-start.e2e.js');
  `,
    );
    const child = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      cwd: root,
      timeout: 20000,
      encoding: 'utf8',
      windowsHide: true,
      env: {
        HOME: root,
        TMPDIR: root,
        PATH: process.env.PATH,
        OUTCOME: outcome,
        STATION_TAURI_E2E_OLDER_BINARY: older,
        STATION_TAURI_E2E_BINARY: current,
        STATION_TAURI_E2E_OLDER_SHA: 'a'.repeat(40),
        STATION_TAURI_E2E_SOURCE_SHA: 'b'.repeat(40),
      },
    });
    assert.equal(child.status, 1);
    const raw = readFileSync(
      join(output, 'packaged-start/result.json'),
      'utf8',
    );
    assert.ok(
      ![root, 'PRIVATE'].some((value) =>
        (child.stdout + child.stderr + raw).includes(value),
      ),
    );
    const report = JSON.parse(raw);
    assert.deepEqual(report, JSON.parse(child.stdout));
    assert.equal(report.failure.errorKind, 'no such window');
    assert.equal(report.failure.homeStep, 'ready-state');
    assert.deepEqual(
      report.launches.map((launch: { role: string }) => launch.role),
      ['older'],
    );
    assert.deepEqual(report.starts, []);
    assert.deepEqual(report.pages, []);
    assert.equal(report.cut, undefined);
    const second = report.currentStartup;
    assert.equal(second.outcome, outcome);
    assert.equal(second.webViewDataMayPersist, true);
    const next = join(output, 'current-startup/context.json');
    if (outcome === 'blocked') {
      assert.equal(report.launches[0].cleanupConfirmed, false);
      assert.equal(existsSync(next), false);
      assert.deepEqual(second.launches, []);
      return;
    }
    assert.equal(second.launches.length, 1);
    assert.equal(second.launches[0].cleanupConfirmed, true);
    const a = JSON.parse(readFileSync(join(output, 'context.json'), 'utf8'));
    const b = JSON.parse(readFileSync(next, 'utf8'));
    assert.equal(a.binary, older);
    assert.equal(b.binary, current);
    assert.notEqual(a.stationHome, b.stationHome);
    assert.notEqual(a.instance, b.instance);
    assert.ok(!existsSync(b.stationRoot));
    const ports = (context: typeof a) => [
      ...Array.from({ length: 8 }, (_, i) => context.serverPort + i),
      context.uiPort,
      context.driverPort,
    ];
    assert.equal(new Set([...ports(a), ...ports(b)]).size, 20);
    if (outcome === 'passed') {
      assert.equal(second.starts.length, 1);
      assert.equal(second.starts[0].version, 'bbbbbbb');
      assert.equal(second.failure, undefined);
    } else {
      assert.deepEqual(second.starts, []);
      assert.equal(second.failure.errorKind, 'invalid session id');
    }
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
