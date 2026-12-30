/**
 * The installer's two questions about the data folder, with Windows' answers
 * given; that its program gives them is held by
 * `station-home-folder.windows.test.ts`. What follows is as in
 * `station-home-judgement.test.ts` for a new folder and for a removal.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

const world = vi.hoisted(() => ({
  says: { status: 1 } as { status: number; stdout?: string },
  real: undefined as string | undefined,
}));
vi.mock('../windows-path-trust.js', async (original) => ({
  ...(await original<typeof import('../windows-path-trust.js')>()),
  runWindowsTrustCommand: () => world.says,
}));
vi.mock('../station-home-place.js', async (original) => ({
  ...(await original<typeof import('../station-home-place.js')>()),
  realPath: () => world.real,
}));

import {
  admitDataRemoval,
  askWindowsFolder,
  assertPlaceForNewHome,
} from '../installer/whose-folder.js';
import { STATION_HOME_MARK } from '../station-home-place.js';

const makeTempDir = trackTempDirs();
const platform = process.platform;
beforeEach(() =>
  Object.defineProperty(process, 'platform', { value: 'win32' }),
);
afterEach(() =>
  Object.defineProperty(process, 'platform', { value: platform }),
);

const HERE = 'C:\\Users\\me\\Station';
const SERVER = '\\\\server\\people\\me';
/** As the program answers: the exit code, and a name beside it. */
const says = (
  owner: 'mine' | 'nobody' | 'someone' | 'unsure',
  { keeps = true, name = '' } = {},
) => ({
  status:
    (keeps ? 50 : 40) + ['mine', 'nobody', 'someone', 'unsure'].indexOf(owner),
  stdout: name,
});
const MINE = says('mine');
const SAM = says('someone', { name: 'PC\\Sam' });
const NO_DRIVE = { keeps: false };

const OK = 'goes on';
const SAMS = /^the data folder .+ belongs to PC\\Sam/;
const WHOSE = /^Station can't tell whose folder /;
const DRIVE = /^Station can't keep its data private on this drive: /;
const NETWORK = /^Station's data folder can't be on a network drive: /;
const WHERE = /^Station can't tell where .+ lies/;
type Then = typeof OK | RegExp;
/** What Windows says, real place; then new, not made yet, and deleted. */
const CASES: [string, typeof MINE, string | undefined, Then, Then, Then][] = [
  ['mine', MINE, HERE, OK, OK, OK],
  ['nobody here', says('nobody'), HERE, OK, OK, OK],
  // Not made yet: whose the folder around it is doesn't matter.
  ['a real other person', SAM, HERE, SAMS, OK, SAMS],
  ['without a name', says('someone'), HERE, WHOSE, OK, WHOSE],
  ['no owner', says('unsure'), HERE, WHOSE, OK, WHOSE],
  ['no answer at all', { status: 1, stdout: '' }, HERE, DRIVE, DRIVE, WHOSE],
  ['no such drive', says('mine', NO_DRIVE), HERE, DRIVE, DRIVE, OK],
  ['network, mine', says('mine', NO_DRIVE), SERVER, NETWORK, NETWORK, OK],
  [
    'network, nobody',
    says('nobody', NO_DRIVE),
    SERVER,
    NETWORK,
    NETWORK,
    WHOSE,
  ],
  ['network, another', SAM, SERVER, NETWORK, NETWORK, SAMS],
  ['where it lies', MINE, undefined, WHERE, WHERE, WHOSE],
];

function expectThen(ask: () => unknown, then: Then, says: string) {
  if (then === OK) return expect(ask).not.toThrow();
  expect(ask).toThrow(then);
  expect(ask).toThrow(says);
}

test.each(CASES)('%s', (_name, answer, real, whenNew, notMade, removal) => {
  Object.assign(world, { says: answer, real });
  const home = join(makeTempDir('station-installer-place-'), 'home');
  const make = () => assertPlaceForNewHome(home);
  expectThen(make, notMade, 'Nothing was changed.');
  mkdirSync(home);
  expectThen(make, whenNew, 'Nothing was changed.');
  // Station's data is used as before, wherever it is.
  writeFileSync(join(home, STATION_HOME_MARK), '{"version":1}');
  expectThen(make, OK, '');
  expectThen(() => admitDataRemoval(home), removal, 'was not deleted');
});

test('asks again right before the data is deleted', () => {
  Object.assign(world, { says: MINE, real: HERE });
  const home = join(makeTempDir('station-installer-place-'), 'home');
  mkdirSync(home);
  const stillAdmitted = admitDataRemoval(home);
  stillAdmitted();
  world.says = SAM;
  expect(stillAdmitted).toThrow(SAMS);
  world.says = MINE;
  renameSync(home, `${home}-away`);
  mkdirSync(home);
  expect(stillAdmitted).toThrow('was replaced by another folder meanwhile');
});

test.each([
  { status: 0 },
  { status: 1 },
  { status: 39 },
  { status: 44 },
  { status: 54 },
  { status: 60 },
  { status: null },
  { ...MINE, error: new Error('timed out') },
])('takes nothing else for an answer: %j', (result) => {
  expect(askWindowsFolder(HERE, HERE, () => result)).toEqual({
    owner: 'unsure',
  });
});

test.each(['{"owner":"mine","keepsRights":true}', 'mine', '50', ''])(
  "never deletes somebody else's folder for what is written: %j",
  (stdout) => {
    Object.assign(world, { says: { ...SAM, stdout }, real: HERE });
    const home = join(makeTempDir('station-installer-place-'), 'home');
    mkdirSync(home);
    expect(() => admitDataRemoval(home)).toThrow('was not deleted');
    expect(() => assertPlaceForNewHome(home)).toThrow('Nothing was changed.');
  },
);

test('shows a name in any alphabet, and nothing that steers a terminal', () => {
  const name = 'PC\\Jürgen "Ω" 田中';
  const ask = (stdout: string) =>
    askWindowsFolder(HERE, HERE, () => ({ ...SAM, stdout })).name;
  expect(ask(name)).toBe(name);
  expect(ask('PC\\\u001b[2JSam\r\n')).toBe('PC\\[2JSam');
  expect(ask('x'.repeat(5_000))).toHaveLength(200);
});
