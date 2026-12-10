/**
 * #6048: a desktop sidecar publishes its own `runtime/active-local.json` and
 * removes it when it stops, so `station environment offer` finds a Station
 * the desktop app launched.
 *
 * Boots the real `src-server/index.ts` the way the desktop shell launches its
 * sidecar (loopback host, stdout handshake, `STATION_PUBLISH_ACTIVE_LOCAL=1`),
 * reads the record through the same reader the CLI uses, then sends SIGTERM
 * and checks the record is gone.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  constants as fsConstants,
  mkdirSync,
  openSync,
  readFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  activeLocalStationPath,
  readActiveLocalStation,
} from '@kontourai/station-shared/active-local-station';
import { afterEach, describe, expect, test } from 'vitest';
import { localLabEnvironment } from '../../scripts/lib/local-collaboration-process.mjs';
import {
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../scripts/lib/owned-process.mjs';
import { trackTempDirs } from '../__test-utils__/temp-dirs.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const readyPrefix = '{"event":"listening",';
const makeTempDir = trackTempDirs();
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function waitFor(check: () => boolean, label: string, ms: number) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`${label} exceeded ${ms}ms`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
}

describe('desktop sidecar discovery record', () => {
  test('the sidecar publishes its loopback API base and pid, and removes them on SIGTERM', async () => {
    const root = makeTempDir('station-active-local-sidecar-');
    chmodSync(root, 0o700);
    const osHome = join(root, 'os-home');
    const temp = join(root, 'tmp');
    const logs = join(root, 'logs');
    const stationHome = join(root, 'home');
    for (const dir of [osHome, temp, logs]) mkdirSync(dir, { recursive: true });
    const logFile = join(logs, 'default.log');
    const fd = openSync(
      logFile,
      fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_WRONLY,
      0o600,
    );

    const owned = executeOwnedCommand(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(repoRoot, 'src-server/index.ts'),
      ],
      spawn,
      'sidecar-discovery Station',
      {
        cwd: repoRoot,
        windowsHide: true,
        stdio: ['ignore', fd, fd],
        env: {
          ...localLabEnvironment(),
          TSX_TSCONFIG_PATH: join(repoRoot, 'tsconfig.json'),
          DOTENV_CONFIG_PATH: join(root, 'missing.env'),
          HOME: osHome,
          USERPROFILE: osHome,
          TMPDIR: temp,
          TMP: temp,
          TEMP: temp,
          XDG_CONFIG_HOME: join(osHome, 'config'),
          XDG_CACHE_HOME: join(osHome, 'cache'),
          STATION_HOME: stationHome,
          STATION_ROOT: join(root, 'station-root'),
          STATION_HOST: '127.0.0.1',
          PORT: '0',
          STATION_PORT_MODE: 'auto',
          STATION_INSTANCE: 'sidecar-discovery-fixture',
          STATION_INSTANCE_ID: 'sidecar-discovery-fixture',
          STATION_STDOUT_HANDSHAKE: '1',
          STATION_PUBLISH_ACTIVE_LOCAL: '1',
          STATION_LOG_LEVEL: 'warn',
          OTEL_SDK_DISABLED: 'true',
          AWS_EC2_METADATA_DISABLED: 'true',
          STATION_LOG_FILE: logFile,
        },
      },
    );
    closeSync(fd);
    cleanups.push(async () => {
      const result = await terminateSuiteExecution(owned, {
        waitForSuiteSettlement,
        terminationGraceMs: 15_000,
        terminationForceMs: 5_000,
        processLabel: 'sidecar-discovery Station',
      });
      expect(result.errors).toEqual([]);
    });
    let exited = false;
    let exitStatus: unknown;
    void owned.completion.then((result: { status?: unknown }) => {
      exited = true;
      exitStatus = result.status;
    });
    const stdoutLog = () =>
      existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';

    await waitFor(
      () => exited || stdoutLog().includes(readyPrefix),
      'readiness',
      150_000,
    );
    expect(exited, stdoutLog().slice(-3000)).toBe(false);
    const readyLine = stdoutLog()
      .split('\n')
      .find((line) => line.startsWith(readyPrefix));
    const { port } = JSON.parse(readyLine ?? '{}') as { port: number };
    const child = owned.child;
    if (!('kill' in child)) throw new Error('Station server never spawned');

    const path = activeLocalStationPath(stationHome);
    // Published before the handshake line, so it is already there.
    expect(readActiveLocalStation({ path })).toBe(`http://127.0.0.1:${port}`);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      schemaVersion: 1,
      apiBase: `http://127.0.0.1:${port}`,
      ownerPid: child.pid,
    });
    // The CLI's reader reaches a live Station through it.
    const handshake = await fetch(
      `${readActiveLocalStation({ path })}/.well-known/station/v1`,
    );
    expect(handshake.ok).toBe(true);
    await handshake.body?.cancel();

    expect(child.kill('SIGTERM')).toBe(true);
    await waitFor(() => exited, 'graceful exit', 60_000);
    expect(exitStatus).toBe(0);
    expect(existsSync(path)).toBe(false);
  });
});
