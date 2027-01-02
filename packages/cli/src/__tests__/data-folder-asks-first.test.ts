import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

/**
 * Whose folder it is has to be asked before the very first change, in each
 * place that makes one. Here the answer is always "somebody else's". A place
 * that asks too late has left something behind by then.
 */
const answer = vi.hoisted(() => ({ onlyTheDrive: false }));
vi.mock('@kontourai/station-shared/station-home-folder', async (original) => {
  const no = () => {
    if (!answer.onlyTheDrive)
      throw new Error('STATION_HOME_NOT_YOURS: made up');
  };
  return {
    ...(await original<
      typeof import('@kontourai/station-shared/station-home-folder')
    >()),
    askWhoseDataFolder: no,
    admitRemoval: no,
    refuseDriveWithoutRights: () => {
      if (answer.onlyTheDrive)
        throw new Error('STATION_DRIVE_NOT_PRIVATE: made up');
    },
  };
});

/**
 * Should a place ever stop asking, its command would go on for real: build,
 * start, install a service on this very computer. Here nothing can be started.
 */
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const never = () => {
    throw new Error('It went on without asking');
  };
  return {
    ...real,
    exec: never,
    execFile: never,
    execFileSync: never,
    execSync: never,
    fork: never,
    spawn: never,
    spawnSync: never,
  };
});

const makeTempDir = trackTempDirs();
beforeEach(() => {
  answer.onlyTheDrive = false;
});
const NOT_YOURS = 'STATION_HOME_NOT_YOURS';

function theirs() {
  const home = join(makeTempDir('station-asks-first-'), 'home');
  return home;
}
const untouched = (home: string) => {
  expect(existsSync(home)).toBe(false);
  // Nothing beside it either, such as a lock.
  expect(readdirSync(join(home, '..'))).toEqual([]);
};

describe('asks whose data folder it is before the first change', () => {
  test('`station start`', async () => {
    const home = theirs();
    const { start } = await import('../commands/lifecycle.js');
    await expect(
      start({
        baseDir: home,
        homeSource: '--base',
        projectHome: home,
      } as never),
    ).rejects.toThrow(NOT_YOURS);
    untouched(home);
  });

  test.each(['install', 'start', 'stop', 'uninstall', 'run'])(
    '`station service %s`',
    async (action) => {
      const home = theirs();
      const run = vi.fn();
      const { runServiceCommand } = await import('../commands/service.js');
      await expect(
        runServiceCommand(
          [action],
          { baseDir: home, instanceName: 'made-up' } as never,
          { run, runtimeRun: run } as never,
        ),
      ).rejects.toThrow(NOT_YOURS);
      expect(run).not.toHaveBeenCalled();
      untouched(home);
    },
  );

  test('a new one on a drive that Station refuses: `start`, `dev`, `service install`', async () => {
    answer.onlyTheDrive = true;
    const home = theirs();
    const refused = 'STATION_DRIVE_NOT_PRIVATE';
    const { start } = await import('../commands/lifecycle.js');
    await expect(
      start({
        baseDir: home,
        homeSource: '--base',
        projectHome: home,
      } as never),
    ).rejects.toThrow(refused);
    const { runDevCommand } = await import('../commands/dev-command.js');
    const never = vi.fn();
    await expect(
      runDevCommand([], {
        ensureDir: never,
        startImpl: never,
        isPortFree: async () => true,
        log: () => {},
      } as never),
    ).rejects.toThrow(refused);
    expect(never).not.toHaveBeenCalled();
    const { runServiceCommand } = await import('../commands/service.js');
    await expect(
      runServiceCommand(
        ['install'],
        { baseDir: home, instanceName: 'made-up' } as never,
        { run: never, runtimeRun: never } as never,
      ),
    ).rejects.toThrow(refused);
    untouched(home);
  });

  test('deleting: `station fresh`, `start --clean` and `dev`', async () => {
    const home = theirs();
    mkdirSync(home);
    const chats = join(home, 'chats.txt');
    writeFileSync(chats, 'theirs');
    const { clean } = await import('../commands/lifecycle.js');
    for (const actionLabel of ['fresh', 'start --clean'])
      await expect(
        clean({
          actionLabel,
          allowDefaultHomeClean: true,
          force: true,
          homeSource: '--base',
          projectHome: home,
        } as never),
      ).rejects.toThrow(NOT_YOURS);
    const { runDevCommand } = await import('../commands/dev-command.js');
    const never = vi.fn();
    await expect(
      runDevCommand(['--clean', '--force'], {
        ensureDir: never,
        cleanImpl: never,
        startImpl: never,
        isPortFree: async () => true,
        log: () => {},
      } as never),
    ).rejects.toThrow(NOT_YOURS);
    expect(never).not.toHaveBeenCalled();
    expect(readFileSync(chats, 'utf8')).toBe('theirs');
    expect(readdirSync(join(home, '..'))).toEqual(['home']);
  });

  test('`station home backup`, `restore` and `reset`', async () => {
    const home = theirs();
    const target = { homeSource: '--base', projectHome: home } as const;
    const { homeBackup, homeRestore, homeReset } = await import(
      '../commands/lifecycle.js'
    );
    expect(() => homeBackup(target)).toThrow(NOT_YOURS);
    expect(() =>
      homeRestore({
        ...target,
        backupDir: join(home, '..', 'b'),
        confirm: true,
      }),
    ).toThrow(NOT_YOURS);
    expect(() => homeReset({ ...target, confirm: true })).toThrow(NOT_YOURS);
    untouched(home);
  });
});
