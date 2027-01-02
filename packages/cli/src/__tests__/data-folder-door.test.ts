import {
  dataFolderEntrySeen,
  whileClosingDataFolder,
} from '@kontourai/station-shared/data-folder-wait';
import { StationDriveNotPrivateError } from '@kontourai/station-shared/station-home-folder';
import { leaveAlone } from '@kontourai/station-shared/station-home-place';
import { expect, test, vi } from 'vitest';
import {
  dataFolderRule,
  describeOpenDataFolder,
  KEY_WRITERS,
  passDataFolderDoor,
} from '../data-folder-door.js';
import { commandHelpText, knownCommands } from '../help.js';

const LOCAL = new Set([
  'config',
  'registry',
  'import',
  'setup',
  'environment',
  'start',
  'stop',
  'home',
  'doctor',
]);
const open = () => ({ state: 'open', reason: 'owner', path: '/data' }) as const;

test.each([
  ['config', ['set', 'model', 'x']],
  ['config', ['--offline', 'set', 'model', 'x']],
  ['config', ['--home', 'D:\\x', 'set', 'model', 'x']],
  ['environment', ['--instance', 'dev', 'credential', 'rotate']],
  ['registry', ['https://registry.example.test']],
  ['import', ['file.json']],
  ['import', ['file.json', '--resume=1']],
  ['setup', ['import', 'file.json']],
  ['environment', ['credential', 'rotate']],
  ['environment', ['reset']],
  ['environment', ['reset', '--force']],
  ['environment', ['peers', 'add', 'x']],
  ['environment', ['peers', 'remove', 'x']],
])('%s %j writes a key, so it stops before writing', (command, args) => {
  const warn = vi.fn();
  expect(() =>
    passDataFolderDoor(command, args, LOCAL, '/data', { close: open, warn }),
  ).toThrow(
    "Other accounts on this computer can open Station's data folder, and Station couldn't close it: it belongs to another account. Make /data yours. This command did nothing else. Then run it again.",
  );
  expect(warn).not.toHaveBeenCalled();
});

test.each([
  ['config', ['get', 'model']],
  ['environment', ['rotate', 'credential']],
  ['registry', []],
  ['import', ['--status']],
  ['setup', ['local']],
  ['environment', ['peers', 'list']],
  ['start', []],
  ['stop', []],
  ['home', ['backup']],
])('%s %j goes on, with one line', (command, args) => {
  const warn = vi.fn();
  passDataFolderDoor(command, args, LOCAL, '/data', { close: open, warn });
  expect(warn.mock.calls).toEqual([
    [
      "Warning: Other accounts on this computer can open Station's data folder, and Station couldn't close it: it belongs to another account. Make /data yours.",
    ],
  ]);
});

test.each(
  Object.entries(KEY_WRITERS).flatMap(([command, writers]) =>
    writers.map((words) => [command, words] as const),
  ),
)('`station %s %s` is a command that exists', (command, words) => {
  // `credential show|rotate [--force]` offers both.
  const offered = (commandHelpText(command) ?? '')
    .split('\n')
    .filter((line) => line.includes(`station ${command} `))
    .map((line) => line.split(/[\s|[\]]+/));
  expect(
    offered.some((line) =>
      words.split(' ').every((word) => line.includes(word)),
    ),
  ).toBe(true);
});

test('looking and stopping go on when nothing can be told about the folder', () => {
  const warn = vi.fn();
  const close = () => {
    throw new Error('The lock could not be read');
  };
  passDataFolderDoor('stop', [], LOCAL, '/data', { close, warn });
  expect(warn).toHaveBeenCalledWith('Warning: The lock could not be read');
  expect(() =>
    passDataFolderDoor('environment', ['reset'], LOCAL, '/data', { close }),
  ).toThrow('The lock could not be read');
});

test('says meanwhile that a large folder takes a while', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const warn = vi.fn();
    const close = () =>
      whileClosingDataFolder(() => {
        vi.setSystemTime(Date.now() + 3_000);
        dataFolderEntrySeen();
        expect(warn).toHaveBeenCalledOnce();
        return { state: 'private' } as const;
      });
    passDataFolderDoor('start', [], LOCAL, '/data', { close, warn });
    expect(warn.mock.calls).toEqual([
      [
        'Station is making your data folder private to your account. This is normal and can take a minute.',
      ],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test('claims another account only when that is the reason', () => {
  const warn = vi.fn();
  passDataFolderDoor('start', [], LOCAL, '/data', {
    close: () => ({ state: 'open', reason: 'refused', path: '/data' }),
    warn,
  });
  expect(warn.mock.calls[0][0]).toBe(
    "Warning: Other accounts on this computer can open Station's data folder, and Station couldn't close it. Check who may open /data.",
  );
});

test('a command that only asks a running Station does not look', () => {
  const close = vi.fn(open);
  passDataFolderDoor('chat', ['hello'], LOCAL, '/data', { close });
  expect(close).not.toHaveBeenCalled();
});

test('every command has a rule', () => {
  for (const command of knownCommands())
    expect(['stop', 'warn', 'none']).toContain(
      dataFolderRule(command, [], LOCAL),
    );
});

test('on a drive without rights, looking and backing up go on; saving a key does not', () => {
  const close = () => {
    throw new StationDriveNotPrivateError();
  };
  const warn = vi.fn();
  passDataFolderDoor('home', ['backup'], LOCAL, '/data', { close, warn });
  expect(warn).toHaveBeenCalledOnce();
  expect(() =>
    passDataFolderDoor('config', ['set', 'a', 'b'], LOCAL, '/data', { close }),
  ).toThrow('Choose a folder on another drive.');
});

const inside = { others: { name: 'PC\\Sam', files: 3 } };

test('counts what belongs to somebody else inside', () => {
  // They can change those, not sign in with them.
  const alone = { state: 'open', reason: 'others', path: '/data/x' } as const;
  expect(describeOpenDataFolder({ ...alone, ...inside }, false)).toBe(
    "3 files or folders in Station's data folder belong to PC\\Sam. They stay as they are. Whoever uses such an account can read and change them. One of them: /data/x.",
  );
  // Several accounts, and no number that may be wrong by now.
  expect(
    describeOpenDataFolder({ ...alone, others: { changed: '/data/y' } }, false),
  ).toMatch(
    /^Some files .+ belong to other accounts\..+changed who may open \/data\/y\./,
  );
});

const REASONS = [
  [
    'keys',
    /^Your saved keys are in \/data, which belongs to PC\\Sam\..+sign in to this Station as you\./,
  ],
  [
    'someone',
    /^Station's data folder \/data belongs to PC\\Sam\..+sign in to this Station as you\./,
  ],
  [
    'network',
    /^Station's data folder \/data is on a network drive\..+your chats can be damaged\./,
  ],
  [
    'drive',
    /^Station's data folder \/data is on a drive that can't keep others out\./,
  ],
  [
    'owner',
    /couldn't close it: it belongs to another account\. Make \/data yours\./,
  ],
  ['refused', /couldn't close it\. Check who may open \/data\./],
  ['unsure', /^Station couldn't verify who can open \/data\./],
] as const;

test.each(REASONS)(
  'says %s first, and somebody else’s files beside it',
  (reason, says) => {
    const said = describeOpenDataFolder(
      { state: 'open', reason, path: '/data', name: 'PC\\Sam', ...inside },
      false,
    );
    expect(said).toMatch(says);
    expect(said).toMatch(
      / 3 files or folders in Station's data folder belong to /,
    );
  },
);

test.each(['keys', 'others'] as const)(
  'a key is still saved, with one line: %s',
  (reason) => {
    const warn = vi.fn();
    passDataFolderDoor('config', ['set', 'a', 'b'], LOCAL, '/data', {
      close: () => ({ state: 'open', reason, path: '/data/x', ...inside }),
      warn,
    });
    expect(warn).toHaveBeenCalledOnce();
  },
);

test('goes on as before in a folder that Station leaves as it is', () => {
  leaveAlone('/left');
  const warn = vi.fn();
  passDataFolderDoor('config', ['set', 'a', 'b'], LOCAL, '/left', {
    close: () => ({ state: 'open', reason: 'network', path: '/left' }),
    warn,
  });
  expect(warn).toHaveBeenCalledOnce();
});

test("asks first, and does nothing in a new folder that is somebody else's", () => {
  const close = vi.fn(open);
  expect(() =>
    passDataFolderDoor('config', ['get', 'model'], LOCAL, '/data', {
      ask: () => {
        throw new Error('not yours');
      },
      close,
    }),
  ).toThrow('not yours');
  expect(close).not.toHaveBeenCalled();
});
