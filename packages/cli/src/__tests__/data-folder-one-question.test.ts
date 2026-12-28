/**
 * Each command, called as people type it, asks about exactly the one data
 * folder that it then works in: once, and before it does anything. What the
 * question does is held by `data-folder-door.test.ts`.
 */
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

const seen = vi.hoisted(() => ({
  log: [] as string[],
  works: [] as unknown[],
  upgrade: [] as { askAbout: (home: string) => void; namedHome?: string }[],
}));
vi.mock('../data-folder-door.js', () => ({
  passDataFolderDoor: (
    command: string,
    _: unknown,
    __: unknown,
    home: string,
  ) => seen.log.push(`asks ${command} ${home}`),
}));
/** What a command hands on, wherever it carries the folder. */
const works = vi.hoisted(() => (name: string) => (...args: unknown[]) => {
  seen.log.push(`does ${name}`);
  const { baseDir, projectHome, stateHome } = Object.assign(
    {},
    ...args.filter((arg) => typeof arg === 'object' && !Array.isArray(arg)),
  );
  seen.works.push(projectHome ?? baseDir ?? stateHome);
  // `home backup` says where it is, and which Projects lie outside of it.
  return { backupDir: 'made-up', projectsOutside: [] };
});
vi.mock('../commands/lifecycle.js', async (original) => ({
  ...(await original<typeof import('../commands/lifecycle.js')>()),
  ...Object.fromEntries(
    [
      'start',
      'stop',
      'restart',
      'clean',
      'buildApplication',
      'supervisorStatus',
      'homeBackup',
    ].map((name) => [name, works(name)]),
  ),
  upgrade: (options: (typeof seen.upgrade)[number]) => {
    seen.log.push('does upgrade');
    seen.upgrade.push(options);
  },
}));
vi.mock('../commands/service.js', async (original) => ({
  ...(await original<typeof import('../commands/service.js')>()),
  // Gives no receipt back, unlike the real one.
  runServiceCommand: async (...args: unknown[]) => {
    works('service')(...args);
  },
}));
vi.mock('../commands/profile-store.js', async (original) => ({
  ...(await original<typeof import('../commands/profile-store.js')>()),
  readProfileStore: () => seen.log.push('does read the saved Stations'),
  ensureProfileStoreGenesis: () => seen.log.push('does make their list'),
}));
vi.mock('../commands/core-api.js', async (original) => ({
  ...(await original<typeof import('../commands/core-api.js')>()),
  configureApiCredential: vi.fn(),
}));

import { runCli } from '../cli.js';
import { PROJECT_HOME } from '../commands/helpers.js';

const makeTempDir = trackTempDirs();
beforeEach(() => {
  seen.log = [];
  seen.works = [];
  seen.upgrade = [];
});
// Its real name: a Mac's folder for such things is reached through a link.
const folder = (name = 'home') =>
  join(realpathSync(makeTempDir('station-one-')), name);
const run = (...args: string[]) => runCli(args, { isInteractive: false });
const asks = () => seen.log.filter((line) => line.startsWith('asks '));

const TAKES: [string, string[], string?][] = [
  ['start', ['start']],
  ['start --clean', ['start', '--clean', '--force']],
  ['stop', ['stop']],
  ['stop by name', ['stop', '--instance=made-up']],
  ['restart', ['restart']],
  ['supervisor status', ['supervisor', 'status']],
  ['fresh', ['fresh', '--force']],
  ['build', ['build']],
  ['service status', ['service', 'status']],
  ['home backup', ['home', 'backup']],
];
test.each(
  TAKES.flatMap(([name, args]) =>
    ['--home', '--base'].map((option) => [name, option, args] as const),
  ),
)('`station %s` with %s', async (_name, option, args) => {
  const home = folder();
  await run(...args, `${option}=${home}`);
  expect(asks()).toEqual([`asks ${args[0]} ${home}`]);
  expect(seen.log[0]).toMatch(/^asks /);
  expect(seen.works.length).toBeGreaterThan(0);
  expect(new Set(seen.works)).toEqual(new Set([home]));
});

test('without a name it is the usual folder', async () => {
  await run('stop');
  expect(asks()).toEqual([`asks stop ${PROJECT_HOME}`]);
});

test('`station setup local` asks before it makes anything', async () => {
  const home = folder();
  // The stand-in for the service gives no receipt back.
  await expect(run('setup', 'local', `--base=${home}`)).rejects.toThrow(
    'without a compensation receipt',
  );
  expect(asks()).toEqual([`asks setup ${home}`]);
  expect(seen.log[0]).toMatch(/^asks /);
  expect(seen.works).toEqual([home]);
});

test('`station open`', async () => {
  const home = folder();
  await expect(run('open', `--home=${home}`)).rejects.toThrow(
    'No running Station was found in this home',
  );
  expect(asks()).toEqual([`asks open ${home}`]);
});

test('`station upgrade` asks about the folder that it finds out itself', async () => {
  const home = folder();
  await run('upgrade', `--home=${home}`);
  // The stand-in for the upgrade is handed the question and the name.
  expect(seen.log).toEqual(['does upgrade']);
  const { askAbout, namedHome } = seen.upgrade[0];
  expect(namedHome).toBe(home);
  askAbout('/the/installed/one');
  expect(asks()).toEqual(['asks upgrade /the/installed/one']);
});

test.each([
  ['open', '--home', 'A'],
  ['service', '--home=A'],
  ['service', 'made-up'],
])(
  'wrong arguments get the usage text and no question: %s %s',
  async (...args) => {
    await expect(run(...args)).rejects.toThrow(`Usage: station ${args[0]} `);
    expect(seen.log).toEqual([]);
  },
);

test('`cloud preview` only looks: it asks and makes nothing', async () => {
  const home = folder();
  await expect(
    run(
      'cloud',
      'preview',
      `--home=${home}`,
      '--provider=aws-ec2',
      '--region=eu-west-1',
      '--instance-type=t3.small',
    ),
  ).rejects.toThrow(
    'Cloud preview cannot inspect a selected configuration directory',
  );
  expect(seen.log).toEqual([]);
  expect(existsSync(home)).toBe(false);
});

test('two folders are refused, and neither is asked about', async () => {
  const [one, two] = [folder('one'), folder('two')];
  await expect(run('stop', `--home=${one}`, `--base=${two}`)).rejects.toThrow(
    'Pass only one of them',
  );
  expect(seen.log).toEqual([]);
  expect([one, two].filter(existsSync)).toEqual([]);
});

test('a temporary folder of its own needs no question', async () => {
  await run('start', '--temp-home');
  expect(asks()).toEqual([]);
  expect(seen.works[0]).not.toBe(PROJECT_HOME);
});
