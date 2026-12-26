/**
 * An update brings its own service launcher (`replaceServiceLauncher`), and
 * the file that the service's unit names picks among them. The picks are real
 * processes, run the way the service manager runs them.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  installServiceLauncher,
  proveServiceLauncher,
  replaceServiceLauncher,
} from '../../packages/cli/src/commands/service-launcher-link.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';

const makeTempDir = trackTempDirs();
const SELECT = resolve(
  import.meta.dirname,
  '../../packaging/portable-server/bin/station-launcher-select.mjs',
);
const HOME_LOCK = pathToFileURL(
  resolve(import.meta.dirname, '../../packages/supervisor/src/home-lock.ts'),
).href;
let root = '';
let runtime = '';

/** A launcher in the shape of ours: it runs only as the program called. */
const launcher = (says: string, code = 0) => `
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export function recordServiceActiveVersion() { return ${JSON.stringify(says)}; }
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(${JSON.stringify(says)}, process.argv.slice(2).join(' '), process.env.STATION_SERVICE_LAUNCHER_FILE ?? 'none');
  process.exitCode = ${code};
}
`;
function version(name: string, text: string): string {
  const dir = join(root, 'versions', name);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  copyFileSync(SELECT, join(dir, 'bin', 'station-launcher-select.mjs'));
  writeFileSync(join(dir, 'bin', 'station-launcher.mjs'), text);
  return dir;
}
/**
 * On Windows nothing starts the service's program again, so the entry behaves
 * differently there. Both ways are tried on every system.
 */
const as = (platform: string) => ({
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(`Object.defineProperty(process,'platform',{value:'${platform}'})`)}`,
});
/** As the unit runs it. */
const start = (...args: string[]) => startWith({}, ...args);
function startWith(env: Record<string, string>, ...args: string[]) {
  const { stdout, stderr, status } = spawnSync(
    process.execPath,
    [
      join(runtime, 'station-launcher.mjs'),
      ...(args.length ? args : ['service', 'run']),
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, ...as('linux'), ...env },
      windowsHide: true,
    },
  );
  return { said: stdout.trim(), stderr, status };
}
/** An update to the version is committed under the launcher named here. */
const commit = (dir: string, under?: string) =>
  replaceServiceLauncher(root, dir, {
    committed: true,
    env: { STATION_SERVICE_LAUNCHER_FILE: under },
  });
/** Its Station comes to serve without a commit it heard of. */
const ready = (dir: string, under?: string) =>
  replaceServiceLauncher(root, dir, {
    committed: false,
    env: { STATION_SERVICE_LAUNCHER_FILE: under },
  });
const files = () =>
  readdirSync(runtime).filter((name) => /-[0-9a-f]{16}\.mjs$/.test(name));
const choice = () =>
  JSON.parse(readFileSync(join(runtime, 'station-launcher.json'), 'utf8'));
/** What `service run` does once Station serves under the launcher that ran. */
const serve = () => {
  const name = start().said.split(' ').at(-1) as string;
  proveServiceLauncher(root, { STATION_SERVICE_LAUNCHER_FILE: name });
  return name;
};

beforeEach(() => {
  root = makeTempDir('service-launcher-select-');
  runtime = join(root, 'runtime');
  mkdirSync(runtime);
  // Any launcher from before: it is the entry itself.
  writeFileSync(join(runtime, 'station-launcher.mjs'), launcher('first'));
});

describe('the launcher an update brings', () => {
  it('runs from the next start, with the arguments and in the place of the one before', () => {
    expect(start().said).toBe('first service run none');
    commit(version('2', launcher('second')));
    expect(start().said).toMatch(
      /^second service run station-launcher-[0-9a-f]{16}\.mjs$/,
    );
  });

  it('stays once a Station has served under it, and the next one follows it', () => {
    commit(version('2', launcher('second')));
    const second = serve();
    for (let i = 0; i < 4; i += 1) expect(start().said).toMatch(/^second /);
    commit(version('3', launcher('third', 1)), second);
    expect(start()).toMatchObject({ status: 1 });
    expect(start()).toMatchObject({ status: 1 });
    // Back to the last one that worked, and only these two are kept.
    expect(start().said).toMatch(/^second /);
    expect(files()).toHaveLength(2);
  });

  it('gives way to the one before at once when it cannot be loaded', () => {
    commit(version('2', 'this is no JavaScript'));
    const { said, stderr, status } = start();
    expect(said).toMatch(/^first service run /);
    expect(stderr).toContain('running the launcher before it');
    expect(status).toBe(0);
  });

  it('is not trusted because of a Station that served under another one', () => {
    commit(version('2', launcher('second', 1)));
    proveServiceLauncher(root, {});
    expect(choice().proven).toBe(false);
  });

  it('skips one that never worked when the next update comes', () => {
    commit(version('2', launcher('second', 1)));
    commit(version('3', launcher('third', 1)));
    start();
    start();
    expect(start().said).toMatch(/^first /);
  });

  it('changes nothing for the same launcher', () => {
    commit(version('2', launcher('first')));
    expect(existsSync(join(runtime, 'station-launcher.json'))).toBe(false);
    expect(start().said).toBe('first service run none');
  });

  it('is complete after a power cut at any step', () => {
    const next = version('2', launcher('second'));
    commit(next);
    // Cut before the entry was switched: the first launcher still is it.
    writeFileSync(join(runtime, 'station-launcher.mjs'), launcher('first'));
    expect(start().said).toBe('first service run none');
    writeFileSync(join(runtime, 'station-launcher.json.77.tmp'), '{"sch');
    commit(next);
    expect(start().said).toMatch(/^second /);
  });

  it('answers the installer, which loads the entry to record a version', () => {
    commit(version('2', launcher('second')));
    const ask = () =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { pathToFileURL } from 'node:url';
           const { recordServiceActiveVersion } = await import(pathToFileURL(process.env.ENTRY).href);
           console.log(recordServiceActiveVersion());`,
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, ENTRY: join(runtime, 'station-launcher.mjs') },
          windowsHide: true,
        },
      ).stdout.trim();
    expect(ask()).toBe('first');
    serve();
    expect(ask()).toBe('second');
  });

  it('leaves the first launcher its own calls while it still runs', () => {
    commit(version('2', launcher('second')));
    expect(start('--wait-for-command', '5').said).toMatch(
      /^first --wait-for-command 5 /,
    );
  });

  it('is put in place anew by service install, without a choice', () => {
    commit(version('2', launcher('second')));
    const fs = { existsSync, mkdirSync, readFileSync, writeFileSync };
    installServiceLauncher(
      {
        ...fs,
        renameSync: (from, to) => copyFileSync(from as string, to as string),
      } as never,
      root,
      version('3', launcher('third')),
      'linux',
    );
    expect(start().said).toBe('third service run none');
  });

  it('goes back to the earlier launcher when the next update brings that one', () => {
    commit(version('2', launcher('second', 1)));
    commit(version('3', launcher('first')));
    expect(start().said).toMatch(/^first service run /);
    expect(choice()).toMatchObject({ proven: true });
  });

  it('gets its starts again with the next update, and only then', () => {
    const second = version('2', launcher('second'));
    commit(second);
    // Two starts that were not its fault.
    start();
    start();
    const first = start().said.split(' ').at(-1);
    expect(start().said).toMatch(/^first /);
    ready(second, first);
    expect(start().said).toMatch(/^first /);
    commit(version('3', launcher('second')), first);
    expect(start().said).toMatch(/^second /);
  });

  it('keeps the file of the launcher that runs, noted as working or not', () => {
    commit(version('2', launcher('second')));
    const second = start().said.split(' ').at(-1) as string;
    commit(version('3', launcher('third', 1)), second);
    expect(files()).toContain(second);
    start();
    start();
    expect(start().said).toMatch(/^second /);
  });

  describe('that hangs', () => {
    /** Runs on for `ms` without a word, then ends by itself with 7. */
    const runsOn = (says: string, ms = 2_500, first = '') => `
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(${JSON.stringify(says)});
  ${first}
  setTimeout(() => process.exit(7), ${ms});
}
`;
    /** An hour is 300 ms, and the five with an update on the way 1.5 s. */
    const quick = { STATION_LAUNCHER_TEST_MINUTE_MS: '5' };
    const state = (status: string) =>
      writeFileSync(
        join(runtime, 'service-state.json'),
        JSON.stringify({ update: { status } }),
      );
    const change = (values: string) => `
  const file = new URL('./station-launcher.json', import.meta.url);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ${values} }));`;

    it('is ended, and the one before runs after two starts', () => {
      commit(version('2', runsOn('hangs')));
      const ended = startWith(quick);
      expect(ended).toMatchObject({ said: 'hangs', status: 1 });
      expect(ended.stderr).toContain('ending it');
      expect(startWith(quick)).toMatchObject({ said: 'hangs', status: 1 });
      expect(startWith(quick).said).toMatch(/^first /);
    });

    it('gives way at once on Windows, as one that fails does', () => {
      const windows = { ...quick, ...as('win32') };
      commit(version('2', runsOn('hangs')));
      const { said, stderr, status } = startWith(windows);
      expect(said).toMatch(/^hangs\s+first service run /);
      expect(stderr).toContain('ending it');
      expect(status).toBe(0);
      commit(version('3', launcher('third', 1)));
      expect(startWith(windows).said).toMatch(/^third .*\s+first /);
    });

    it('is left alone while a person has to decide', () => {
      commit(version('2', runsOn('hangs')));
      state('needs-operator');
      expect(startWith(quick)).toMatchObject({ said: 'hangs', status: 7 });
    });

    it('gets longer while an update is on the way', () => {
      commit(version('2', runsOn('updates', 1_000)));
      state('pending');
      expect(startWith(quick)).toMatchObject({ said: 'updates', status: 7 });
      commit(version('3', runsOn('hangs', 20_000)));
      expect(startWith(quick)).toMatchObject({ said: 'hangs', status: 1 });
    });

    // Each of these is a launcher under which a Station serves.
    it('does not take the one before with it that runs in its place', () => {
      writeFileSync(
        join(runtime, 'station-launcher.mjs'),
        runsOn('serves', 1_500),
      );
      commit(version('2', 'this is no JavaScript'));
      expect(startWith(quick)).toMatchObject({ said: 'serves', status: 7 });
    });

    it.each([
      ['a Station served under it', change('proven: true')],
      [
        'a further update brought another one meanwhile',
        change(
          "current: 'station-launcher-0123456789abcdef.mjs', proven: false",
        ),
      ],
      [
        'nobody can read the choice',
        "writeFileSync(new URL('./station-launcher.json', import.meta.url), '');",
      ],
    ])('is not one when %s', (_what, does) => {
      commit(version('2', runsOn('serves', 1_500, does)));
      expect(startWith(quick)).toMatchObject({ said: 'serves', status: 7 });
    });

    // On Windows the one before runs at once, in the process that waited;
    // elsewhere the service manager starts the service again.
    it.each(['win32', 'linux'])(
      'leaves its Station the time to end before the next one starts (%s)',
      async (platform) => {
        const home = join(root, 'home');
        const says = join(root, 'says.log');
        // The part of `service run` that matters here, with the real lock.
        const station = join(root, 'station.mjs');
        writeFileSync(
          station,
          `
import { appendFileSync } from 'node:fs';
import { homeIsLocked, lockHome } from ${JSON.stringify(HOME_LOCK)};
const say = (what) => appendFileSync(${JSON.stringify(says)}, process.argv[2] + ' ' + what + '\\n');
let gone = false;
process.once('disconnect', () => { gone = true; });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
if (homeIsLocked(${JSON.stringify(home)})) say('waits');
while (homeIsLocked(${JSON.stringify(home)})) await wait(20);
const lock = lockHome(${JSON.stringify(home)}, 0);
if (!lock) { say('was second'); process.exit(1); }
say('serves');
while (!gone) await wait(20);
await wait(1_000);
say('ends');
lock.release();
`,
        );
        const withStation = (name: string, ms: number) =>
          runsOn(
            name,
            ms,
            `const { fork } = await import('node:child_process');
  fork(${JSON.stringify(station)}, [${JSON.stringify(name)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });`,
          );
        writeFileSync(
          join(runtime, 'station-launcher.mjs'),
          withStation('before', 3_000),
        );
        commit(version('2', withStation('hanging', 20_000)));
        const env = {
          // Long enough for its Station to take the home.
          STATION_LAUNCHER_TEST_MINUTE_MS: '25',
          ...as(platform),
        };
        startWith(env);
        if (platform === 'linux') {
          // Its second start, used up.
          const file = join(runtime, 'station-launcher.json');
          writeFileSync(file, JSON.stringify({ ...choice(), tries: 2 }));
          startWith(env);
        }
        const lines = () => readFileSync(says, 'utf8').trim().split('\n');
        await expect.poll(lines, { timeout: 10_000 }).toEqual(
          process.platform === 'win32'
            ? // Windows ends a program's children with it, so nothing says
              // that it ends; the lock is free by then all the same.
              ['hanging serves', 'before serves']
            : [
                'hanging serves',
                'before waits',
                'hanging ends',
                'before serves',
                'before ends',
              ],
        );
      },
      30_000,
    );
  });

  it('comes with a version whose commit it never heard of', () => {
    ready(version('2', launcher('second')));
    expect(start().said).toMatch(/^second /);
  });

  it.each([
    ['is missing', null],
    ['is empty', ''],
    ['is of a later kind', '{"schema":2,"use":"x"}'],
  ])(
    'still starts when the choice %s, and the next update holds',
    (_what, text) => {
      commit(version('2', launcher('second')));
      const second = serve();
      const file = join(runtime, 'station-launcher.json');
      if (text === null) rmSync(file);
      else writeFileSync(file, text);
      expect(start().said).toMatch(/^second service run /);
      if (text !== null) writeFileSync(file, text);
      else rmSync(file, { force: true });
      commit(version('3', launcher('third', 1)), second);
      start();
      start();
      // Never the chooser itself, which would load itself and end.
      expect(start()).toMatchObject({
        said: expect.stringMatching(/^second /),
        status: 0,
      });
    },
  );

  it('does not run a launcher whose file is damaged', () => {
    commit(version('2', launcher('second')));
    const second = serve();
    writeFileSync(join(runtime, second), 'half of it');
    const { said, stderr } = start();
    expect(said).toMatch(/^first service run /);
    expect(stderr).toContain(`${second} is missing or damaged`);
  });

  it('says what to do when no launcher is left', () => {
    commit(version('2', launcher('second')));
    for (const name of files()) rmSync(join(runtime, name));
    const { stderr, status } = start();
    expect(status).toBe(1);
    expect(stderr).toContain('Run `station service install`');
  });
});
