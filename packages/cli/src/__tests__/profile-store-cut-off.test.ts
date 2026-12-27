import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

/**
 * A process can be ended at any moment: an update, a shutdown, a crash. This
 * ends the real first use of the saved Stations hard after each single file
 * change it makes, and expects the next start to work every time.
 *
 * Not on Windows: each run there starts PowerShell many times over.
 */
const STORE = join(import.meta.dirname, '../commands/profile-store.ts');

/** Ends this process like a power cut, right after its CUT-th file change. */
const CUT_OFF = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const at = Number(process.env.CUT ?? 0);
let changes = 0;
for (const name of ['openSync', 'writeFileSync', 'fchmodSync', 'closeSync', 'linkSync', 'renameSync', 'mkdirSync', 'rmSync', 'unlinkSync']) {
  const real = fs[name];
  fs[name] = (...args) => {
    const result = real(...args);
    if (typeof args[0] !== 'string' || args[0].startsWith(process.env.WATCH)) {
      changes += 1;
      if (changes === at) process.kill(process.pid, 'SIGKILL');
    }
    return result;
  };
}
syncBuiltinESMExports();
process.on('exit', () => process.stderr.write('changes:' + changes));
`;

const FIRST_USE = `
import { ensureProfileStoreGenesis, readProfileStore, withProfileStoreLock } from ${JSON.stringify(STORE)};
const root = process.env.STATION_ROOT;
ensureProfileStoreGenesis(root);
withProfileStoreLock(() => {}, root);
process.stdout.write('stations:' + readProfileStore(root).profiles.length);
`;

describe.skipIf(process.platform === 'win32')(
  'the saved Stations after a process was ended at any moment',
  () => {
    let directory: string;
    let place: string;
    let root: string;
    beforeAll(() => {
      directory = realpathSync(
        mkdtempSync(join(tmpdir(), 'station-profile-cut-off-')),
      );
      place = join(directory, 'place');
      root = join(place, 'root');
      writeFileSync(join(directory, 'cut-off.mjs'), CUT_OFF);
      buildSync({
        stdin: {
          contents: FIRST_USE,
          loader: 'ts',
          resolveDir: import.meta.dirname,
        },
        bundle: true,
        platform: 'node',
        format: 'esm',
        external: ['koffi'],
        outfile: join(directory, 'first-use.mjs'),
        banner: {
          js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
        },
        logLevel: 'error',
      });
    });
    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    const reset = () => {
      rmSync(place, { recursive: true, force: true });
      mkdirSync(root, { recursive: true, mode: 0o700 });
    };
    const use = (cut?: number) =>
      spawnSync(
        process.execPath,
        [
          '--import',
          join(directory, 'cut-off.mjs'),
          join(directory, 'first-use.mjs'),
        ],
        {
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            HOME: place,
            STATION_ROOT: root,
            WATCH: place,
            ...(cut ? { CUT: String(cut) } : {}),
          },
        },
      );

    test('the next start works, wherever the first one was cut off', () => {
      reset();
      const whole = use();
      expect(whole.stdout, whole.stderr).toBe('stations:0');
      const changes = Number(/changes:(\d+)/.exec(whole.stderr)?.[1]);
      expect(changes).toBeGreaterThan(20);
      const refused: string[] = [];
      for (let cut = 1; cut <= changes; cut += 1) {
        reset();
        expect(use(cut).signal).toBe('SIGKILL');
        const next = use();
        if (next.stdout !== 'stations:0')
          refused.push(`${cut}: ${next.stderr.slice(0, 400)}`);
      }
      expect(refused).toEqual([]);
    }, 60_000);

    test('old leftovers are removed, and nothing else', () => {
      reset();
      use();
      const config = join(root, 'config');
      const id = '6f1c427c-0c1d-4a1b-9c2d-0123456789ab';
      const left = [
        `profiles.json.lock.${id}.tmp`,
        `profiles.json.lock.reclaim.${id}.tmp`,
      ];
      const kept = [
        `profiles.json.lock.6f1c427c-0c1d-4a1b-9c2d-ba9876543210.tmp`,
        `mine.${id}.tmp`,
      ];
      for (const name of [...left, ...kept])
        writeFileSync(join(config, name), '');
      const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000);
      for (const name of [...left, kept[1]])
        utimesSync(join(config, name), twoDaysAgo, twoDaysAgo);
      expect(use().stdout).toBe('stations:0');
      for (const name of left)
        expect(existsSync(join(config, name))).toBe(false);
      expect(readdirSync(config).sort()).toEqual(
        ['profiles.json', ...kept].sort(),
      );
    });
  },
);
