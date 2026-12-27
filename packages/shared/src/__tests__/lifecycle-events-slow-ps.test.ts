/**
 * A very busy Mac answers `ps` late, and Station asks it once at its start
 * for the start time of its own process. Late is no reason to refuse; never
 * is, and then a person reads one plain sentence. Linux and Windows don't ask
 * `ps`.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  acquireFileMutationLock,
  acquireFileMutationLockAsync,
  OwnStartTimeUnknownError,
} from '../lifecycle-events.js';
import {
  clearProcessBirthFingerprintCache,
  lookupProcessBirthFingerprint,
  lookupProcessBirthFingerprintAsync,
  resolveOwnProcessIdentity,
} from '../process-identity.mjs';

const makeTempDir = trackTempDirs();
const birth = lookupProcessBirthFingerprint(process.pid);
beforeEach(clearProcessBirthFingerprintCache);
afterEach(() => {
  vi.unstubAllEnvs();
  clearProcessBirthFingerprintCache();
});

/** The only `ps` this process finds, and how often it was asked. */
function ps(script: string) {
  const bin = makeTempDir('station-ps-');
  const asked = join(bin, 'asked');
  writeFileSync(
    join(bin, 'ps'),
    `#!/bin/sh\necho x >> "${asked}"\n${script}\n`,
  );
  chmodSync(join(bin, 'ps'), 0o755);
  vi.stubEnv('PATH', bin);
  return () =>
    existsSync(asked)
      ? readFileSync(asked, 'utf8').trim().split('\n').length
      : 0;
}
const SLOW = '/bin/sleep 2.5\nexec /bin/ps "$@"';
const drivers = {
  sync: async (lock: string) => acquireFileMutationLock(lock),
  async: (lock: string) => acquireFileMutationLockAsync(lock),
};

describe.skipIf(process.platform !== 'darwin')('a slow computer', () => {
  test.each(Object.entries(drivers))(
    'answers late, and the lock is taken all the same: %s',
    async (_name, acquire) => {
      const asked = ps(SLOW);
      const lock = join(makeTempDir('station-slow-'), 'store');
      const release = await acquire(lock);
      expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({
        pid: process.pid,
        birth,
      });
      await release();
      // Given up once, then waited for; and never asked again.
      expect(asked()).toBe(2);
      await (await acquire(lock))();
      expect(resolveOwnProcessIdentity(process.pid)).toMatchObject({
        identity: { start: birth },
      });
      expect(asked()).toBe(2);
    },
    30_000,
  );

  test('that asks for somebody else’s process still waits only briefly', async () => {
    ps(SLOW);
    expect(lookupProcessBirthFingerprint(process.ppid)).toBeNull();
    expect(await lookupProcessBirthFingerprintAsync(process.ppid)).toBeNull();
  }, 30_000);

  test.each(Object.entries(drivers))(
    'without an answer takes no lock and says so to a person: %s',
    async (_name, acquire) => {
      vi.stubEnv('PATH', makeTempDir('station-no-ps-'));
      const lock = join(makeTempDir('station-slow-'), 'store');
      const refused: unknown = await (async () => acquire(lock))().catch(
        (error: unknown) => error,
      );
      if (!(refused instanceof OwnStartTimeUnknownError)) throw refused;
      expect(refused.message).toMatch(
        /^Station can’t safely use its data right now: .+ Try again in a moment\.$/,
      );
      expect(refused.message).not.toMatch(/birth|fingerprint|pid|`/);
      expect(String(refused.cause)).toContain(
        'process birth fingerprint is required for lock ownership: `ps -o lstart=` probe',
      );
      expect(existsSync(lock)).toBe(false);
    },
    30_000,
  );
});
