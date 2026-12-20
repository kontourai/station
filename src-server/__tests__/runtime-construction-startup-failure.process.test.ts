/**
 * #4820: constructing the runtime opens the event store, and that can fail,
 * for example when another writer holds the store's SQLite lock past the busy
 * timeout. The real server entrypoint must report that failure through its
 * ordinary startup-failure boundary ("Failed to start Station", exit 1), not
 * as a raw unhandled rejection.
 *
 * Boots `src-server/index.ts` as a child process against an isolated home
 * whose orchestration store this test holds under an exclusive lock.
 */
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { orchestrationStorePath } from '@kontourai/station-shared/sqlite-store-integrity';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterEach, describe, expect, test } from 'vitest';
import { localLabEnvironment } from '../../scripts/lib/local-collaboration-process.mjs';
import {
  captureOwnedProcessOutput,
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

async function bounded<T>(promise: Promise<T>, label: string, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} exceeded ${ms}ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe('runtime construction at real server startup (#4820)', () => {
  test('a store locked past the busy timeout is reported as the standard startup failure', async () => {
    const root = makeTempDir('station-construction-failure-');
    chmodSync(root, 0o700);
    const osHome = join(root, 'os-home');
    const temp = join(root, 'tmp');
    const stationHome = join(root, 'home');
    for (const dir of [osHome, temp]) mkdirSync(dir, { recursive: true });

    // A valid home (so the pre-boot schema gate passes) whose orchestration
    // store another writer holds exclusively for the whole boot.
    ensureStationHomeSchemaSync(stationHome);
    const storePath = orchestrationStorePath(stationHome);
    mkdirSync(dirname(storePath), { recursive: true, mode: 0o700 });
    const holder = new DatabaseSync(storePath);
    holder.exec('CREATE TABLE IF NOT EXISTS lock_holder (id INTEGER)');
    holder.exec('BEGIN EXCLUSIVE');
    cleanups.push(() => {
      if (holder.isTransaction) holder.exec('ROLLBACK');
      holder.close();
    });

    const owned = executeOwnedCommand(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(repoRoot, 'src-server/index.ts'),
      ],
      spawn,
      'construction-failure Station',
      {
        cwd: repoRoot,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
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
          STATION_INSTANCE: 'construction-failure-fixture',
          STATION_INSTANCE_ID: 'construction-failure-fixture',
          STATION_STDOUT_HANDSHAKE: '1',
          OTEL_SDK_DISABLED: 'true',
          AWS_EC2_METADATA_DISABLED: 'true',
        },
      },
    );
    const capture = captureOwnedProcessOutput(owned, { maxBytes: 512 * 1024 });
    let settled = false;
    cleanups.push(async () => {
      if (settled) return;
      const result = await terminateSuiteExecution(owned, {
        waitForSuiteSettlement,
        terminationGraceMs: 15_000,
        terminationForceMs: 5_000,
        processLabel: 'construction-failure Station',
      });
      capture.finish();
      expect(result.errors).toEqual([]);
    });

    const result = await bounded(owned.completion, 'failed boot', 120_000);
    settled = true;
    const { stdout, stderr } = capture.finish();
    const tail = stderr.text.slice(-6000);
    expect(result.status, tail).toBe(1);
    expect(stdout.text).not.toContain(readyPrefix);
    // The entrypoint's own startup-failure report, carrying the reason.
    expect(
      stderr.text
        .split('\n')
        .some((line) => line.startsWith('Failed to start Station:')),
      tail,
    ).toBe(true);
    expect(tail).toMatch(/database is locked|SQLITE_BUSY/u);
  }, 180_000);
});
