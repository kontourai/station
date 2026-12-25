/**
 * Applying a choice about a failed update, stopped at every single change it
 * makes to the disk. Whatever is left, nothing of either copy may be lost, no
 * launcher may act on it, and what Station says to run has to lead out.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runServiceRecover } from '../../packages/cli/src/commands/service-recover.js';
import { createStationHomeUpdateBackup } from '../../packages/shared/src/station-home-archive.js';
import { keptHomeDataRoot } from '../../packages/shared/src/station-home-kept-data.js';
import {
  readStationHomeUpdateHold,
  type StationHomeUpdateHold,
} from '../../packages/shared/src/station-home-update-hold.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  addVersion,
  bundleLauncherFixtureCli,
  fixtureLog,
  INSTANCE,
  type LauncherInstall,
  makeLauncherInstall,
  pointCurrent,
  startLauncher,
  waitFor,
} from './fixtures/service-launcher-harness.js';

// Removed at the end: the cases run side by side.
const makeTempDir = trackTempDirs({ lifetime: 'file' });
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
let cli = '';
let settleScript = '';
/** The check install.sh makes of the launcher's record, as it ships. */
const installerCheck = (() => {
  const script = readFileSync(
    new URL('../../install.sh', import.meta.url),
    'utf8',
  );
  const [, check] =
    /update-backups" \]; \}; then\n {2}node -e '\n([\s\S]+?)\n {2}' "\$launcher_state"/.exec(
      script,
    ) ?? [];
  if (!check) throw new Error("install.sh's check was not found");
  return check;
})();

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  cli = await bundleLauncherFixtureCli();
  const { outputFiles } = await build({
    entryPoints: [
      join(import.meta.dirname, 'fixtures', 'interrupted-settle.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });
  settleScript = join(makeTempDir('station-settle-script-'), 'settle.mjs');
  writeFileSync(settleScript, outputFiles[0].text);
}, 60_000);

afterAll(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const run = promisify(execFile);
const RUNTIME = join('installs', 'stable', 'runtime');

type Record = 'readable' | 'damaged' | 'gone';

/** A service that gave up on an update, on a home someone used since. */
function gaveUp(record: Record): {
  install: LauncherInstall;
  hold: StationHomeUpdateHold;
  save: (as: string) => Promise<unknown>;
  restore: (saved: string) => Promise<unknown>;
} {
  const root = realpathSync(makeTempDir('station-interrupted-'));
  const install = makeLauncherInstall(join(root, 'live'));
  addVersion(install, cli, '1.0.0');
  pointCurrent(install, '1.0.0');
  mkdirSync(join(install.home, 'service'), { recursive: true });
  writeFileSync(
    join(install.home, 'service', `${INSTANCE}.json`),
    JSON.stringify({
      platform: process.platform,
      instanceId: INSTANCE,
      kind: 'archive',
      baseDir: install.home,
      installRoot: install.installRoot,
    }),
  );
  mkdirSync(join(install.home, 'projects', 'p1'), { recursive: true });
  writeFileSync(join(install.home, 'projects', 'p1', 'project.json'), '"p1"');
  const runtime = join(install.installRoot, 'runtime');
  mkdirSync(join(runtime, 'update-backups'), { recursive: true });
  createStationHomeUpdateBackup({
    homeDir: install.home,
    backupDir: join(runtime, 'update-backups', ID),
  });
  writeFileSync(join(install.home, 'config', 'app.json'), '{"model":"after"}');
  writeFileSync(join(install.home, 'config', 'mine.json'), '"my afternoon"');
  const state = join(runtime, 'service-state.json');
  if (record !== 'gone')
    writeFileSync(
      state,
      record === 'damaged'
        ? '{"protocol":1,"activeVer'
        : JSON.stringify({
            protocol: 1,
            activeVersion: '1.0.0',
            update: {
              id: ID,
              fromVersion: '1.0.0',
              targetVersion: '1.1.0',
              status: 'needs-operator',
              reason: 'candidate-exited:3',
              attempts: 1,
              restoreAttempts: 3,
              finishedAt: '2026-12-23T04:44:59.275Z',
            },
          }),
    );
  const hold = readStationHomeUpdateHold(install.home);
  if (!hold) throw new Error('the home is not held');
  // Outside the home (station-home-lifecycle.ts). A stopped run leaves its lock
  // there, and clearing it takes the next run extra changes, and up to 5 s: how
  // many changes come before a step would differ from run to run.
  const locks = join(
    tmpdir(),
    'kontourai-station-home-lifecycle',
    createHash('sha256').update(realpathSync(install.home)).digest('hex'),
  );
  // cp keeps the times a home is recognised by; Node's copy rounds them.
  const put = async (from: string, to: string) => {
    rmSync(to, { recursive: true, force: true });
    mkdirSync(dirname(to), { recursive: true });
    if (existsSync(from))
      await run('cp', ['-Rp', from, to], { windowsHide: true });
  };
  // The versions never change.
  const live = [
    [install.home, relative(install.root, install.home)],
    [join(install.root, RUNTIME), RUNTIME],
    [locks, 'locks'],
  ];
  return {
    install,
    hold,
    save: (as) =>
      Promise.all(live.map(([path, name]) => put(path, join(root, as, name)))),
    restore: (saved) =>
      Promise.all(
        live.map(([path, name]) => put(join(root, saved, name), path)),
      ),
  };
}

function settleUntil(
  hold: StationHomeUpdateHold,
  choice: string,
  how: string,
  at: number,
): Promise<boolean> {
  return new Promise((done) =>
    execFile(
      process.execPath,
      [settleScript, JSON.stringify(hold), choice, how, String(at)],
      { windowsHide: true },
      (error, stdout) => done(!error && Number(stdout) < at),
    ),
  );
}

/** What every file called `name` holds, in the home and the kept copies. */
function everywhere(install: LauncherInstall, name: string): string[] {
  const found: string[] = [];
  for (const root of [
    install.home,
    join(install.installRoot, 'runtime', 'update-backups'),
  ]) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, {
      recursive: true,
      withFileTypes: true,
    }))
      if (entry.isFile() && entry.name === name)
        found.push(readFileSync(join(entry.parentPath, name), 'utf8'));
  }
  return found;
}

function expectNothingLost(install: LauncherInstall, when: string): void {
  expect(everywhere(install, 'mine.json'), when).toContain('"my afternoon"');
  expect(
    everywhere(install, 'app.json').map((text) => text.trim()),
    when,
  ).toEqual(
    expect.arrayContaining(['{"model":"before"}', '{"model":"after"}']),
  );
}

/** What launchers and installers go by; the rest of the disk they ignore. */
function launcherView(install: LauncherInstall): string {
  const runtime = join(install.installRoot, 'runtime');
  const state = join(runtime, 'service-state.json');
  return JSON.stringify([
    existsSync(state) &&
      readFileSync(state, 'utf8').replace(/20\d\d-[^"]+/, ''),
    readdirSync(join(runtime, 'update-backups')),
  ]);
}

/** Everything on the disk but times and the names of temporary files. */
function wholeState(install: LauncherInstall): string {
  const parts: string[] = [launcherView(install)];
  for (const root of [install.home, join(install.installRoot, 'runtime')])
    for (const entry of readdirSync(root, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.name.endsWith('.tmp')) continue;
      const path = join(entry.parentPath, entry.name);
      parts.push(
        path,
        // Two locks are the same whoever held them.
        entry.isFile() && !path.includes('lock')
          ? readFileSync(path, 'utf8').replace(/20\d\d-[^"]+/g, '')
          : '',
      );
    }
  return parts.join('\n');
}

const recover = (install: LauncherInstall, ...args: string[]) =>
  runServiceRecover(args, install.home, {
    stopService: async () => undefined,
    startService: async () => undefined,
  });

/** Starts the installed launcher; null when it serves, else what it says. */
async function launch(install: LauncherInstall): Promise<string | null> {
  const before = fixtureLog(install).length;
  const launcher = startLauncher(install);
  let ended = '';
  void launcher.exited.then(({ code, signal }) => {
    ended = `the launcher said nothing: exit code ${code}, signal ${signal}`;
  });
  await waitFor(
    'the launcher',
    () => ended || fixtureLog(install).slice(before).includes('1.0.0 ready'),
  );
  if (ended) return launcher.output() || ended;
  launcher.process.kill('SIGTERM');
  await launcher.exited;
  return null;
}

/** What the launcher and the installer say about this state is true. */
async function expectWaysOut(
  install: LauncherInstall,
  when: string,
): Promise<void> {
  const state = join(install.installRoot, 'runtime', 'service-state.json');
  const decided = readStationHomeUpdateHold(install.home) === null;
  const installerSays = () =>
    spawnSync(process.execPath, ['-e', installerCheck, state], {
      windowsHide: true,
    }).status;
  const status = installerSays();
  // 0: go on. 3: unpack this version and name its `service recover`. 4: the
  // copy was moved, but the record not closed: start the service once.
  expect(decided ? [0, 4] : [3], when).toContain(status);
  const text = existsSync(state) ? readFileSync(state, 'utf8') : '';
  // Not begun: a launcher that gave up retries when it is started, as ever.
  if (!decided && /"protocol":\s*1,.*needs-operator/s.test(text)) return;
  const said = await launch(install);
  if (decided) {
    expect(said, when).toBeNull();
    expect(installerSays(), when).toBe(0);
  } else
    expect(said, when).toContain(`service recover --base='${install.home}'`);
}

// Damaged records take the way of `gone`; every combination passes, and takes
// minutes.
const cases = [
  ['readable', 'current', 'kill'],
  ['readable', 'current', 'fail'],
  ['readable', 'earlier', 'kill'],
  ['gone', 'current', 'kill'],
] as const;

// Every state that a stop leaves is also settled the other way.
describe
  .skipIf(process.platform === 'win32')
  .concurrent('a choice stopped at every change to the disk', () => {
    it.each(cases)(
      'loses nothing and leads out (record %s, %s data, %s)',
      { timeout: 300_000 },
      async (record, choice, how) => {
        const { install, hold, save, restore } = gaveUp(record);
        await save('before');
        const seen = new Set<string>();
        const isNew = (state: string) => !seen.has(state) && seen.add(state);
        let settling = 0;
        for (let at = 1, finished = false; !finished; at += 1) {
          const when = `${choice} ${how} at change ${at}`;
          if (at > 400) throw new Error('it never finished');
          await restore('before');
          finished = await settleUntil(hold, choice, how, at);
          expectNothingLost(install, when);
          const held = readStationHomeUpdateHold(install.home)?.state;
          // Each stop is one change further than the last, so what was decided
          // stays decided. Otherwise the stops do not cover every change.
          if (how === 'kill' && settling > 0 && held)
            expect(held, when).toBe('settling');
          if (held === 'settling') settling += 1;
          // Most stops leave what an earlier one did.
          if (!isNew(wholeState(install))) continue;
          await save('stopped');
          if (isNew(launcherView(install))) {
            await expectWaysOut(install, when);
            expectNothingLost(install, `${when}, then a launcher start`);
          }
          for (const next of ['earlier', 'current']) {
            await restore('stopped');
            // As told: first without a choice, then with one if it asks.
            await recover(install);
            const asked = readStationHomeUpdateHold(install.home) !== null;
            if (asked) await recover(install, `--use=${next}`);
            expect(asked && held === 'settling', when).toBe(false);
            expect(readStationHomeUpdateHold(install.home), when).toBeNull();
            expectNothingLost(install, `${when}, then ${next}`);
            if (isNew(launcherView(install))) {
              await expectWaysOut(install, `${when}, then ${next}`);
              expectNothingLost(install, `${when}, ${next}, then a start`);
            }
            if (!asked) break;
          }
        }
        // The step that once was a dead end was among them.
        if (choice === 'current') expect(settling).toBeGreaterThan(0);
        expect(existsSync(keptHomeDataRoot(install.home))).toBe(true);
      },
    );
  });
