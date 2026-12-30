import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { beforeAll, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

/**
 * A process can be ended at any moment: an update, a shutdown, a crash. This
 * ends the real first use of the saved Stations hard after each single file
 * change it makes, and expects the next start to work every time.
 *
 * Not on Windows: each run there starts PowerShell many times over.
 */
const STORE = fileURLToPath(
  new URL('../commands/profile-store.ts', import.meta.url),
);
// Written out where they are read, so that a change to either file selects this
// test (`scripts/__tests__/path-read-pin-boundary.test.ts`).
const storeSource = () =>
  readFileSync(
    new URL('../commands/profile-store.ts', import.meta.url),
    'utf8',
  );
const desktopSource = () =>
  readFileSync(
    new URL('../../../../src-desktop/src/lib.rs', import.meta.url),
    'utf8',
  );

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

/** The names a function's source calls harmless: files first, then folders. */
function harmlessNames(source: string, start: string): string[][] {
  const from = source.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  const body = source.slice(from, source.indexOf('\n}\n', from));
  // The files' branch ends where the folders are asked for.
  const branches = body.split(/isDirectory\(\)|is_dir\(\)/);
  expect(branches).toHaveLength(2);
  return branches.map((branch) =>
    [...branch.matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]).sort(),
  );
}

test('the command and the desktop app call the same entries harmless', () => {
  const command = harmlessNames(storeSource(), 'function isBookkeeping(');
  expect(command).toEqual([
    ['.DS_Store', 'Thumbs.db', 'desktop.ini'],
    ['installs', 'state'],
  ]);
  expect(harmlessNames(desktopSource(), 'fn is_root_bookkeeping(')).toEqual(
    command,
  );
});

describe.skipIf(process.platform === 'win32')(
  'the saved Stations after a process was ended at any moment',
  () => {
    const makeTempDir = trackTempDirs({ lifetime: 'file' });
    let directory: string;
    let place: string;
    let root: string;
    beforeAll(() => {
      directory = realpathSync(makeTempDir('station-profile-cut-off-'));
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

    const reset = () => {
      rmSync(place, { recursive: true, force: true });
      mkdirSync(root, { recursive: true, mode: 0o700 });
    };
    const list = () =>
      (readdirSync(root, { recursive: true }) as string[]).sort();
    /** All that a finished first use has made. */
    const FIRST_START = [
      '.station-profile-store-v1',
      'config',
      'config/profiles.json',
    ];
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
          windowsHide: true,
          env: {
            PATH: process.env.PATH,
            HOME: place,
            STATION_ROOT: root,
            WATCH: place,
            ...(cut ? { CUT: String(cut) } : {}),
          },
        },
      );

    // Beside a home nothing is repaired, so there the order alone has to
    // hold: a marker is never there before its list.
    test.each([
      ['in an empty root', []],
      [
        'beside a home in which no Station ran',
        ['instances/nightly/security/environment.json'],
      ],
    ])(
      'the next start works, wherever the first one was cut off %s',
      (_name, homes) => {
        const begin = () => {
          reset();
          for (const file of homes) {
            mkdirSync(dirname(join(root, file)), { recursive: true });
            writeFileSync(join(root, file), '{}');
          }
        };
        begin();
        const whole = use();
        expect(whole.stdout, whole.stderr).toBe('stations:0');
        const changes = Number(/changes:(\d+)/.exec(whole.stderr)?.[1]);
        expect(changes).toBeGreaterThan(20);
        const refused: string[] = [];
        for (let cut = 1; cut <= changes; cut += 1) {
          begin();
          expect(use(cut).signal).toBe('SIGKILL');
          const next = use();
          if (next.stdout !== 'stations:0')
            refused.push(`${cut}: ${next.stderr.slice(0, 400)}`);
          // Also no second name for the list or the marker: `station home
          // recovery-plan` refuses a file with two links.
          const extra = list().filter(
            (name) =>
              !FIRST_START.includes(name) &&
              !name.startsWith('instances') &&
              !/\.lock\./.test(name),
          );
          if (extra.length > 0) refused.push(`${cut} left ${extra}`);
        }
        expect(refused).toEqual([]);
      },
      60_000,
    );

    const MARKER = 'station-profile-store-v1\n';
    /** Certainly a first start that did not finish. */
    const CUT_OFF_START = {
      '.station-profile-store-v1': MARKER,
      'config/profiles.json': '',
    };
    /** What a version before this one left, where that is certain. */
    const stuck: Array<[string, Record<string, string>]> = [
      ['an empty marker', { '.station-profile-store-v1': '' }],
      ['half a marker', { '.station-profile-store-v1': MARKER.slice(0, 9) }],
      [
        'a marker and an empty list',
        { '.station-profile-store-v1': MARKER, 'config/profiles.json': '' },
      ],
      [
        'a marker and half a list',
        {
          '.station-profile-store-v1': MARKER,
          'config/profiles.json': '{"schemaVersion"',
        },
      ],
      [
        'the unfinished list of the desktop app',
        {
          '.station-profile-store-v1': MARKER,
          'config/.profiles-genesis-6f1c427c-0c1d-4a1b-9c2d-0123456789ab.tmp':
            '',
        },
      ],
    ];
    const lay = (files: Record<string, string>) => {
      reset();
      mkdirSync(join(root, 'config'), { mode: 0o700 });
      for (const [name, contents] of Object.entries(files)) {
        mkdirSync(dirname(join(root, name)), { recursive: true, mode: 0o700 });
        writeFileSync(join(root, name), contents, { mode: 0o600 });
      }
    };

    test.each(stuck)('%s heals once, and says so', (_name, files) => {
      lay(files);
      const healed = use();
      expect(healed.stdout, healed.stderr).toBe('stations:0');
      expect(healed.stderr).toContain('had been cut off');
      const again = use();
      expect(again.stdout).toBe('stations:0');
      expect(again.stderr).not.toContain('had been cut off');
    });

    test('a first start the desktop app left before its marker is no obstacle', () => {
      lay({
        'config/.profiles-genesis-6f1c427c-0c1d-4a1b-9c2d-0123456789ab.tmp':
          '{"schemaVersion"',
      });
      expect(use().stdout).toBe('stations:0');
      expect(list()).toEqual(FIRST_START);
    });

    test.each(['installs/1.0.0/station', 'state/lock.json', '.DS_Store'])(
      '%s, which was there before, neither prevents healing nor goes away',
      (name) => {
        lay({ ...CUT_OFF_START, [name]: 'mine' });
        const healed = use();
        expect(healed.stdout, healed.stderr).toBe('stations:0');
        expect(healed.stderr).toContain('had been cut off');
        expect(readFileSync(join(root, name), 'utf8')).toBe('mine');
      },
    );

    const INSTALLED = {
      ...CUT_OFF_START,
      'installs/1.0.0/station': 'mine',
      'state/lock.json': 'mine',
    };

    test('an installation heals without its folders being opened', () => {
      lay(INSTALLED);
      const folders = ['installs', 'state'].map((name) => join(root, name));
      for (const folder of folders) chmodSync(folder, 0o000);
      const healed = use();
      for (const folder of folders) chmodSync(folder, 0o700);
      expect(healed.stdout, healed.stderr).toBe('stations:0');
      expect(healed.stderr).toContain('had been cut off');
      expect(list()).toEqual(
        [
          ...FIRST_START,
          'installs',
          'installs/1.0.0',
          'installs/1.0.0/station',
          'state',
          'state/lock.json',
        ].sort(),
      );
    });

    test('an installation with one thing of the person keeps the refusal', () => {
      lay({ ...INSTALLED, 'config/app.json': '{}' });
      const before = list();
      const refused = use();
      expect(refused.status).toBe(1);
      expect(refused.stderr).not.toContain('had been cut off');
      expect(list()).toEqual(before);
    });

    // The desktop app takes the lock in the background during a first start,
    // and one that ended may have left an empty temporary.
    test.each([
      ['a first start', {}],
      ['a repair', CUT_OFF_START],
    ])('a lock in config/ is no history: %s works', (_name, files) => {
      const id = '6f1c427c-0c1d-4a1b-9c2d-0123456789ab';
      const left = `config/profiles.json.lock.${id}.tmp`;
      const guard = `config/profiles.json.lock.reclaim.${id}.tmp`;
      lay({ ...files, [left]: '', [guard]: '' });
      const next = use();
      expect(next.stdout, next.stderr).toBe('stations:0');
      expect(list()).toEqual([...FIRST_START, left, guard].sort());
    });

    test.each([
      ['a chat database', 'instances/nightly/state/station.db'],
      ['a key', 'instances/nightly/security/signing.key'],
      ['almost its name', 'config/profiles.json.lock.old'],
      ['an unknown file', 'config/unknown'],
    ])('a lock beside %s still means that the list was lost', (_name, file) => {
      lay({ 'config/profiles.json.lock': '{}', [file]: 'x' });
      const before = list();
      const refused = use();
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('saved Station metadata is missing');
      expect(list()).toEqual(before);
    });

    test('a link under such a name keeps the refusal', () => {
      lay(CUT_OFF_START);
      mkdirSync(join(place, 'elsewhere'));
      symlinkSync(join(place, 'elsewhere'), join(root, 'installs'));
      expect(use().status).toBe(1);
      expect(list()).toContain('installs');
    });

    // Whole, as the desktop app leaves it when it could not remove it after a
    // first start that did finish.
    const DESKTOP_EMPTY_LIST =
      /EMPTY_STATION_PROFILE_STORE: &str =\s+r#"(.+?)"#/.exec(
        desktopSource(),
      )?.[1] as string;
    const WHOLE_TEMPORARY = {
      'config/.profiles-genesis-6f1c427c-0c1d-4a1b-9c2d-0123456789ab.tmp':
        DESKTOP_EMPTY_LIST,
    };

    test.each([
      ['alone', {}],
      ['beside a whole temporary', WHOLE_TEMPORARY],
      ['beside a lock', { 'config/profiles.json.lock': '{}' }],
    ])(
      'a whole marker %s is refused, because a lost list leaves the same',
      (_name, files) => {
        lay({ '.station-profile-store-v1': MARKER, ...files });
        const before = list();
        const refused = use();
        expect(refused.status).toBe(1);
        expect(refused.stderr).not.toContain('had been cut off');
        expect(list()).toEqual(before);
      },
    );

    test('a refusal keeps the evidence for the start after it', () => {
      lay({
        '.station-profile-store-v1': MARKER,
        [Object.keys(WHOLE_TEMPORARY)[0]]: '',
        'notes.txt': '',
      });
      const before = list();
      expect(use().status).toBe(1);
      expect(list()).toEqual(before);
      rmSync(join(root, 'notes.txt'));
      expect(use().stderr).toContain('had been cut off');
      expect(list()).toEqual(FIRST_START);
    });

    test('beside its list, a whole temporary is only removed', () => {
      lay({
        '.station-profile-store-v1': MARKER,
        ...WHOLE_TEMPORARY,
        'config/profiles.json': DESKTOP_EMPTY_LIST,
      });
      const next = use();
      expect(next.stdout, next.stderr).toBe('stations:0');
      expect(next.stderr).not.toContain('had been cut off');
      expect(list()).toEqual(FIRST_START);
    });

    // Each of these may mean a list was lost, so nothing is touched.
    test.each([
      [
        'a Station home',
        { 'instances/nightly/security/environment.json': '{}' },
      ],
      ['a database', { 'instances/nightly/state/station.db': 'x' }],
      ['a Project', { 'instances/nightly/projects/one/project.json': '{}' }],
      ['a device', { 'instances/nightly/security/devices.json': '{}' }],
      ['settings', { 'config/app.json': '{}' }],
      ['a copy of a list', { 'config/profiles.json.bak': '{}' }],
      ['an interrupted save', { 'config/profiles.json.4711.tmp': '{}' }],
      ['an unknown file', { 'notes.txt': '' }],
      ['an unknown folder', { 'mine/notes.txt': '' }],
      ['a list with something in it', { 'config/profiles.json': '{"mine":1' }],
      ['another marker', { '.station-profile-store-v1': 'v2' }],
    ] as Array<[string, Record<string, string>]>)(
      '%s keeps the refusal, and everything in place',
      (_name, extra) => {
        lay({ ...CUT_OFF_START, ...extra });
        const before = list();
        const refused = use();
        expect(refused.stdout).toBe('');
        expect(refused.status).toBe(1);
        expect(refused.stderr).not.toContain('had been cut off');
        expect(list()).toEqual(before);
      },
    );

    test.each(stuck.filter(([name]) => /an empty list|desktop app/.test(name)))(
      'a repair of %s that is cut off itself is finished by the next start',
      (_name, files) => {
        lay(files);
        const changes = Number(/changes:(\d+)/.exec(use().stderr)?.[1]);
        for (let cut = 1; cut <= changes; cut += 1) {
          lay(files);
          expect(use(cut).signal).toBe('SIGKILL');
          expect(use().stdout, `cut ${cut}`).toBe('stations:0');
        }
      },
      60_000,
    );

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
