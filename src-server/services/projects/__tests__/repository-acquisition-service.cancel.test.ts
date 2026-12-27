import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { RepositoryAcquisitionService } from '../repository-acquisition-service.js';

const temp = trackTempDirs();

test.skipIf(process.platform === 'win32')(
  'cancel ends only its own Git process and removes its partial checkout',
  async () => {
    const home = temp('acquisition-cancel-');
    const bin = join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'git'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
if (!process.argv.includes('clone')) process.exit(1);
const destination = process.argv.at(-1);
// Git clones into an empty folder that is there, as Station's is, and no other.
fs.mkdirSync(destination, { recursive: true });
if (fs.readdirSync(destination).length > 0) process.exit(128);
fs.writeFileSync(path.join(destination, 'clone.pid'), String(process.pid));
setTimeout(() => process.exit(1), 15000);
`,
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const service = new RepositoryAcquisitionService(home);
    const start = () => {
      const requestId = randomUUID();
      const promise = service.acquire({
        requestId,
        sourceUrl: join(home, 'mirror'),
      });
      const checkout = join(
        `${home}-projects`,
        `.station-clone-${requestId}-1`,
      );
      return {
        requestId,
        promise,
        checkout,
        pidFile: join(checkout, 'clone.pid'),
      };
    };
    const a = start();
    const b = start();
    try {
      await expect
        .poll(() => [a, b].every(({ pidFile }) => existsSync(pidFile)))
        .toBe(true);
      const pidA = Number(readFileSync(a.pidFile, 'utf8'));
      const pidB = Number(readFileSync(b.pidFile, 'utf8'));
      expect(() => process.kill(pidA, 0)).not.toThrow();
      expect(() => process.kill(pidB, 0)).not.toThrow();

      await expect(
        service.cancel(a.requestId, () => {
          throw new Error('Authority ended');
        }),
      ).rejects.toThrow('Authority ended');
      expect(() => process.kill(pidA, 0)).not.toThrow();
      expect(existsSync(a.checkout)).toBe(true);

      expect(await service.cancel(a.requestId)).toMatchObject({
        phase: 'cancelled',
      });
      expect(() => process.kill(pidA, 0)).toThrow(/ESRCH/);
      expect((await a.promise).phase).toBe('cancelled');
      expect(existsSync(a.checkout)).toBe(false);
      expect(() => process.kill(pidB, 0)).not.toThrow();
      expect(existsSync(b.checkout)).toBe(true);
    } finally {
      await Promise.allSettled([
        service.cancel(a.requestId),
        service.cancel(b.requestId),
      ]);
      await Promise.allSettled([a.promise, b.promise]);
      vi.unstubAllEnvs();
    }
  },
  24000,
);
