// @vitest-environment node

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  findCliBinary,
  setPersistedPathReaderForTest,
  setRegistryQueryForTest,
} from '../../../providers/auth/cli-auth.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createACPRoutes } from '../acp.js';

/**
 * "Check again" after an install, through the real route and the real PATH
 * capture: the only thing replaced is where the Windows registry Path comes
 * from. The engine discovery is a stand-in that looks for one program on the
 * PATH Station holds when it is asked, so a miss here is exactly a miss the
 * route would certify.
 */
const temp = trackTempDirs();
const windows = process.platform === 'win32';

function recheckApp(command: string) {
  const engineDiscovery = {
    scansBegun: () => 0,
    observeAfter: async () => ({
      status: 'observed' as const,
      observedAt: new Date().toISOString(),
      engines: [
        { engineId: 'fixture', detected: findCliBinary(command) !== null },
      ],
    }),
  };
  const routes = createACPRoutes(
    {
      acpBridge: {},
      configLoader: { loadACPConfig: async () => ({ connections: [] }) },
    } as never,
    { engineDiscovery: engineDiscovery as never },
  );
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      credential: 'operator-credential',
      authority: 'operator-credential',
      source: 'bearer',
    });
    await next();
  });
  app.route('/', routes);
  return async () =>
    json(await app.request('/registry/recheck', { method: 'POST' }));
}

// Test runs keep Station's search to the PATH; here the rest of it is the point.
vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');

describe.skipIf(!windows)(
  'POST /registry/recheck and the Path it reads',
  () => {
    test('a Path that cannot be read again is unobserved, never a miss; the next check with a Path finds the program', async () => {
      const unrelated = temp('recheck-path-unrelated-');
      const installed = temp('recheck-path-installed-');
      writeFileSync(
        join(installed, 'recheck-empty-fixture.cmd'),
        '@echo off\r\n',
      );
      let persisted = unrelated;
      const restore = setPersistedPathReaderForTest(async () => persisted);
      try {
        const check = recheckApp('recheck-empty-fixture');
        const first = await check();
        expect(first.detection.status).toBe('observed');
        expect(first.detection.engines).toEqual([
          { engineId: 'fixture', detected: false },
        ]);

        // The install landed, but the registry read comes back empty.
        persisted = '';
        const unreadable = await check();
        expect(unreadable.success).toBe(true);
        expect(unreadable.detection).toEqual({
          status: 'unobserved',
          reason: 'failed',
        });

        persisted = `${unrelated};${installed}`;
        const readable = await check();
        expect(readable.detection.status).toBe('observed');
        expect(readable.detection.engines).toEqual([
          { engineId: 'fixture', detected: true },
        ]);
      } finally {
        restore();
      }
    });

    test('a check made while an earlier one is still reading the Path is not answered from that earlier sample: it finds a program installed after it', async () => {
      const unrelated = temp('recheck-overlap-unrelated-');
      const installed = temp('recheck-overlap-installed-');
      writeFileSync(
        join(installed, 'recheck-overlap-fixture.cmd'),
        '@echo off\r\n',
      );
      let persisted = unrelated;
      let reads = 0;
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let sampledOnce: () => void = () => {};
      const firstSampled = new Promise<void>((resolve) => {
        sampledOnce = resolve;
      });
      const restore = setPersistedPathReaderForTest(async () => {
        reads += 1;
        const sample = persisted;
        if (reads === 1) {
          sampledOnce();
          await held;
        }
        return sample;
      });
      try {
        const check = recheckApp('recheck-overlap-fixture');
        const earlier = check();
        await firstSampled;
        persisted = `${unrelated};${installed}`;
        const later = check();
        await new Promise((resolve) => setImmediate(resolve));
        release();
        const [earlierReply, laterReply] = await Promise.all([earlier, later]);
        expect(reads).toBe(2);
        // The earlier one sampled before the install and may say so; the later
        // one began after it and finds the program.
        expect(earlierReply.detection.status).toBe('observed');
        expect(laterReply.detection.status).toBe('observed');
        expect(laterReply.detection.engines).toEqual([
          { engineId: 'fixture', detected: true },
        ]);
      } finally {
        restore();
      }
    });

    test('a serial check after the install finds the program', async () => {
      const unrelated = temp('recheck-serial-unrelated-');
      const installed = temp('recheck-serial-installed-');
      writeFileSync(
        join(installed, 'recheck-serial-fixture.cmd'),
        '@echo off\r\n',
      );
      let persisted = unrelated;
      const restore = setPersistedPathReaderForTest(async () => persisted);
      try {
        const check = recheckApp('recheck-serial-fixture');
        expect((await check()).detection.engines[0].detected).toBe(false);
        persisted = `${unrelated};${installed}`;
        expect((await check()).detection.engines[0].detected).toBe(true);
      } finally {
        restore();
      }
    });

    test('a Path read in part is unobserved, never a miss: a denied machine or user Path is not a certified absence, an absent user Path is', async () => {
      const machineDir = temp('recheck-partial-machine-');
      writeFileSync(
        join(machineDir, 'recheck-partial-fixture.cmd'),
        '@echo off\r\n',
      );
      const denied = Object.assign(new Error('Command failed'), {
        stderr: 'ERROR: Access is denied.',
      });
      const absent = Object.assign(new Error('Command failed'), {
        stderr:
          'ERROR: The system was unable to find the specified registry key or value.',
      });
      const printed = (dir: string) =>
        `\r\nHKEY\r\n    Path    REG_EXPAND_SZ    ${dir}\r\n`;
      let machine: () => string = () => printed(machineDir);
      let user: () => string = () => printed(machineDir);
      const queried: string[] = [];
      const restore = setRegistryQueryForTest(async (key) => {
        queried.push(key);
        return key.startsWith('HKLM') ? machine() : user();
      });
      try {
        const check = recheckApp('recheck-partial-fixture');

        // The machine Path reads; the user Path is denied.
        user = () => {
          throw denied;
        };
        expect((await check()).detection).toEqual({
          status: 'unobserved',
          reason: 'failed',
        });
        expect(queried).toHaveLength(2);

        // The user Path simply is not set: that is an empty Path, a real read.
        user = () => {
          throw absent;
        };
        const missing = await check();
        expect(missing.detection.status).toBe('observed');
        expect(missing.detection.engines).toEqual([
          { engineId: 'fixture', detected: true },
        ]);

        // The machine Path is denied while the user Path reads.
        machine = () => {
          throw denied;
        };
        user = () => printed(machineDir);
        expect((await check()).detection).toEqual({
          status: 'unobserved',
          reason: 'failed',
        });

        // A key that answers with nothing a Path can be read from.
        machine = () => 'nothing here';
        expect((await check()).detection).toEqual({
          status: 'unobserved',
          reason: 'failed',
        });

        // Both read.
        machine = () => printed(machineDir);
        const whole = await check();
        expect(whole.detection.status).toBe('observed');
        expect(whole.detection.engines).toEqual([
          { engineId: 'fixture', detected: true },
        ]);
      } finally {
        restore();
      }
    });

    test('a Path that reads but names no directory is unobserved/failed, never a miss: blank values on both keys, or a blank machine Path, fail; a blank user Path beside a populated machine Path is a real read', async () => {
      const machineDir = temp('recheck-blank-machine-');
      const userDir = temp('recheck-blank-user-');
      writeFileSync(
        join(machineDir, 'recheck-blank-fixture.cmd'),
        '@echo off\r\n',
      );
      writeFileSync(
        join(userDir, 'recheck-blank-fixture.cmd'),
        '@echo off\r\n',
      );
      const printed = (dir: string) =>
        `\r\nHKEY\r\n    Path    REG_EXPAND_SZ    ${dir}\r\n`;
      let machine = '';
      let user = '';
      const restore = setRegistryQueryForTest(async (key) =>
        key.startsWith('HKLM') ? machine : user,
      );
      try {
        const check = recheckApp('recheck-blank-fixture');
        const failed = { status: 'unobserved', reason: 'failed' };

        for (const blank of ['', ' ', ';', ' ; ;']) {
          machine = printed(blank);
          user = printed(blank);
          expect((await check()).detection).toEqual(failed);
        }

        // A blank machine Path is a failed read even when the user Path reads.
        machine = printed('');
        user = printed(userDir);
        expect((await check()).detection).toEqual(failed);

        // A blank user Path beside a populated machine Path is a real read.
        machine = printed(machineDir);
        user = printed('');
        const reply = await check();
        expect(reply.detection.status).toBe('observed');
        expect(reply.detection.engines).toEqual([
          { engineId: 'fixture', detected: true },
        ]);
      } finally {
        restore();
      }
    });
  },
);
