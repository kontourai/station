// @vitest-environment node

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  findCliBinary,
  setPersistedPathReaderForTest,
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
  },
);
