/**
 * Whose folder and which drive, times what is about to happen. One function
 * judges it (`notClearlyOurs`), so this table is the whole rule. "No answer" is
 * a case like the others: data goes on, a new folder and a removal don't.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

type Owner = { kind: 'mine' | 'system' | 'gone' | 'someone'; name?: string };
const world = vi.hoisted(() => ({
  owner: undefined as unknown,
  keepsRights: true as boolean | undefined,
  real: undefined as string | undefined,
}));
vi.mock('../windows-file-security.js', async (original) => {
  const owner = () => {
    // Read once: a case can let it answer only the first few times.
    const answer = world.owner;
    if (!answer) throw new Error('Windows does not answer');
    return answer as Owner;
  };
  return {
    ...(await original<typeof import('../windows-file-security.js')>()),
    windowsOwner: owner,
    windowsPathAccess: () => {
      const whose = owner();
      const foreign = whose.kind === 'someone' || whose.kind === 'gone';
      return {
        others: foreign,
        ownList: true,
        foreignOwner: foreign,
        owner: whose,
      };
    },
    windowsVolumeKeepsRights: () => {
      if (world.keepsRights === undefined) throw new Error('no answer');
      return world.keepsRights;
    },
  };
});
vi.mock('../station-home-place.js', async (original) => ({
  ...(await original<typeof import('../station-home-place.js')>()),
  realPath: () => world.real,
}));

import {
  admitRemoval,
  askWhoseDataFolder,
  lookAtStationHomeSync,
  refuseDriveWithoutRights,
} from '../station-home-folder.js';
import { isLeftAlone, STATION_HOME_MARK } from '../station-home-place.js';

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
const SAM = { kind: 'someone', name: 'PC\\Sam' } as const;
const WHO = { kind: 'someone' } as const;

/** Case, owner, real place, whether the drive keeps rights. */
const CASES: [
  string,
  Owner | undefined,
  string | undefined,
  boolean | undefined,
][] = [
  ['mine', { kind: 'mine' }, HERE, true],
  ['the administrators', { kind: 'system' }, HERE, true],
  ['an account nobody knows here', { kind: 'gone' }, HERE, true],
  ['a real other person', SAM, HERE, true],
  ['another, without a name', WHO, HERE, true],
  ['the owner does not answer', undefined, HERE, true],
  ['network, mine', { kind: 'mine' }, SERVER, true],
  ['network, a real other person', SAM, SERVER, true],
  ['network, an account of the server', WHO, SERVER, true],
  ['network, the owner does not answer', undefined, SERVER, true],
  ['a drive without rights, mine', { kind: 'mine' }, HERE, false],
  ['a drive without rights, no owner', undefined, HERE, false],
  ['a drive without rights, everyone', WHO, HERE, false],
  ['the drive does not answer', { kind: 'mine' }, HERE, undefined],
  ['where it lies does not answer', { kind: 'mine' }, undefined, true],
];

/** What each case comes to: with data, new, removed. */
const RULE: Record<string, [string, 'made' | 'refused', string]> = {
  mine: ['closed', 'made', 'removed'],
  'the administrators': ['closed', 'made', 'removed'],
  'an account nobody knows here': ['closed', 'made', 'removed'],
  'a real other person': ['someone', 'refused', 'refused'],
  'another, without a name': ['someone', 'refused', 'refused'],
  'the owner does not answer': ['unsure', 'refused', 'refused'],
  'network, mine': ['network', 'refused', 'removed'],
  'network, a real other person': ['someone', 'refused', 'refused'],
  'network, an account of the server': ['network', 'refused', 'refused'],
  'network, the owner does not answer': ['network', 'refused', 'refused'],
  'a drive without rights, mine': ['drive', 'refused', 'removed'],
  'a drive without rights, no owner': ['drive', 'refused', 'refused'],
  'a drive without rights, everyone': ['drive', 'refused', 'refused'],
  'the drive does not answer': ['unsure', 'refused', 'removed'],
  'where it lies does not answer': ['unsure', 'refused', 'refused'],
};

function folder(data: boolean): string {
  // Its real name: a Mac's folder for such things is reached through a link.
  const home = join(realpathSync(makeTempDir('station-judgement-')), 'home');
  mkdirSync(home);
  if (data) writeFileSync(join(home, STATION_HOME_MARK), '{"version":1}');
  return home;
}
const refused = (ask: () => unknown): boolean => {
  try {
    ask();
    return false;
  } catch (error) {
    expect((error as Error).message).toMatch(
      /^STATION_(HOME_NOT_YOURS|DRIVE_NOT_PRIVATE): /,
    );
    return true;
  }
};

test('every case has its line, and no line is without a case', () => {
  expect(CASES.map(([name]) => name)).toEqual(Object.keys(RULE));
});

test.each(CASES)('%s', (name, owner, real, keepsRights) => {
  Object.assign(world, { owner, real, keepsRights });
  const [withData, whenNew, removal] = RULE[name] ?? [];

  const home = folder(true);
  expect(refused(() => askWhoseDataFolder(home))).toBe(false);
  expect(refused(() => refuseDriveWithoutRights(home))).toBe(false);
  expect(isLeftAlone(home)).toBe(withData !== 'closed');
  if (withData !== 'closed')
    expect(lookAtStationHomeSync(home)).toEqual({
      state: 'open',
      reason: withData,
      path: expect.stringMatching(/home$/),
      ...(owner?.name ? { name: owner.name } : {}),
    });

  const fresh = folder(false);
  expect(
    refused(() => {
      askWhoseDataFolder(fresh);
      refuseDriveWithoutRights(fresh);
    }),
  ).toBe(whenNew === 'refused');

  const again = { ask: () => {} };
  expect(
    refused(() => {
      again.ask = admitRemoval(home);
    }),
  ).toBe(removal === 'refused');
  // Asked once more right before: the answer can have changed meanwhile.
  if (removal === 'removed') {
    again.ask();
    world.owner = undefined;
    expect(refused(() => again.ask())).toBe(true);
  }
});

test('a folder for keys that does not answer stops nothing and is left alone', () => {
  Object.assign(world, {
    owner: { kind: 'mine' },
    real: HERE,
    keepsRights: true,
  });
  const home = folder(true);
  mkdirSync(join(home, 'config'));
  // The home answers, for the judgement and for itself; `config` doesn't.
  let asked = 0;
  Object.defineProperty(world, 'owner', {
    configurable: true,
    get: () => {
      asked += 1;
      return asked <= 2 ? { kind: 'mine' } : undefined;
    },
  });
  try {
    expect(() => askWhoseDataFolder(home)).not.toThrow();
  } finally {
    Object.defineProperty(world, 'owner', {
      configurable: true,
      writable: true,
      value: undefined,
    });
  }
  expect(isLeftAlone(home)).toBe(false);
  expect(isLeftAlone(join(home, 'config'))).toBe(true);
});
