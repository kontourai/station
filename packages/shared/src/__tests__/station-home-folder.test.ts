/**
 * Station's data folder: private from the moment it is made, by whichever
 * way; one that is there already is closed. Windows' own cases are in
 * station-home-folder.windows.test.ts.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  createLockedFoldersSync,
  createPrivateDirectorySync,
  inspectStationHomeFolder,
  modesAdmitOthers,
  refuseDriveWithoutRights,
} from '../station-home-folder.js';
import { writeStationHomeRestoreMarker } from '../station-home-restore-record.js';
import {
  closeMarkedStationHomeSync,
  ensureStationHomeSchemaAsync,
  ensureStationHomeSchemaSync,
  STATION_HOME_SCHEMA_FILE,
} from '../station-home-schema.js';

const makeTempDir = trackTempDirs();
const mode = (path: string) => statSync(path).mode & 0o777;
const windows = process.platform === 'win32';
const ICACLS = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'icacls.exe',
);

const creators: Record<string, (home: string) => void | Promise<void>> = {
  'the helper': createPrivateDirectorySync,
  'the check of its format': (home) => ensureStationHomeSchemaSync(home),
  'the check that waits': (home) => ensureStationHomeSchemaAsync(home),
  'a note about a restore': (home) =>
    void writeStationHomeRestoreMarker(home, {
      fromRelease: { version: '1.0.0', root: join(dirname(home), 'one') },
      targetRelease: { version: '1.1.0', root: join(dirname(home), 'two') },
      backupDir: join(dirname(home), 'backup'),
    }),
};

// Ubuntu gives people 002, macOS and most others 022.
describe.each([0o002, 0o022])('a new data folder, umask %o', (umask) => {
  let before = 0;
  beforeAll(() => {
    if (!windows) before = process.umask(umask);
  });
  afterAll(() => {
    if (!windows) process.umask(before);
  });

  it.each(Object.entries(creators))(
    'is private, made by %s',
    async (_, make) => {
      const parent = join(makeTempDir('station-home-folder-'), 'instances');
      const home = join(parent, 'stable');
      await make(home);
      expect(inspectStationHomeFolder(home)).toBe('private');
      expect(inspectStationHomeFolder(parent)).toBe('private');
      if (!windows) expect([mode(parent), mode(home)]).toEqual([0o700, 0o700]);
      writeFileSync(join(home, 'written'), 'usable');
      expect(readFileSync(join(home, 'written'), 'utf8')).toBe('usable');
    },
  );

  it('stays private when its format is brought up to date', () => {
    const home = join(makeTempDir('station-home-folder-'), 'home');
    ensureStationHomeSchemaSync(home);
    writeFileSync(join(home, 'kept'), 'data');
    ensureStationHomeSchemaSync(home, {
      targetVersion: 3,
      migrations: [{ fromVersion: 2, migrate: () => {} }],
    });
    expect(
      JSON.parse(readFileSync(join(home, STATION_HOME_SCHEMA_FILE), 'utf8')),
    ).toEqual({ version: 3 });
    expect(readFileSync(join(home, 'kept'), 'utf8')).toBe('data');
    expect(inspectStationHomeFolder(home)).toBe('private');
  });
});

describe.skipIf(windows)('a data folder that is there already', () => {
  /** Everything above a temporary folder may be closed, so open its own. */
  const facts = (...modes: number[]) =>
    modes.map((value, index) => ({
      uid: index === modes.length - 1 ? 501 : 0,
      gid: 20,
      mode: value,
    }));

  it.each([
    ['open to everybody', facts(0o755, 0o755, 0o755), true],
    ['open to a shared group', facts(0o755, 0o750, 0o750), true],
    ['closed', facts(0o755, 0o755, 0o700), false],
    ['open inside a closed folder', facts(0o755, 0o700, 0o755), false],
  ])('%s', (_, chain, expected) => {
    expect(modesAdmitOthers(chain, 501)).toBe(expected);
  });

  it('is private when only its person’s own group has rights', () => {
    const chain = facts(0o755, 0o755, 0o770);
    chain[2].gid = chain[2].uid;
    expect(modesAdmitOthers(chain, 501, 'linux')).toBe(false);
    // A Mac has no groups like that, so there it can be anybody's.
    expect(modesAdmitOthers(chain, 501, 'darwin')).toBe(true);
  });

  it('is open to whoever else it belongs to', () => {
    const chain = facts(0o755, 0o755, 0o700);
    expect(modesAdmitOthers(chain, 501)).toBe(false);
    expect(modesAdmitOthers(chain, 502)).toBe(true);
  });

  it('is closed at the next start, with nothing else changed', () => {
    const home = join(makeTempDir('station-home-folder-'), "it's home");
    mkdirSync(home);
    ensureStationHomeSchemaSync(home);
    chmodSync(home, 0o755);
    writeFileSync(join(home, 'kept'), 'data');
    expect(closeMarkedStationHomeSync(home)).toEqual({ state: 'private' });
    expect(mode(home)).toBe(0o700);
    expect(readFileSync(join(home, 'kept'), 'utf8')).toBe('data');
    expect(closeMarkedStationHomeSync(home)).toEqual({ state: 'private' });
  });

  it('is closed while it is set up', () => {
    const home = join(makeTempDir('station-home-folder-'), 'home');
    mkdirSync(home);
    chmodSync(home, 0o755);
    ensureStationHomeSchemaSync(home);
    expect(mode(home)).toBe(0o700);
  });

  it("is left alone without Station's mark: it may be somebody's own", () => {
    const documents = join(makeTempDir('station-home-folder-'), 'Documents');
    mkdirSync(documents);
    chmodSync(documents, 0o755);
    writeFileSync(join(documents, 'letter'), 'mine');
    expect(closeMarkedStationHomeSync(documents)).toEqual({ state: 'unknown' });
    expect(mode(documents)).toBe(0o755);
  });

  it('is not judged inside a container', () => {
    const home = join(makeTempDir('station-home-folder-'), 'home');
    mkdirSync(home);
    vi.stubEnv('STATION_IMAGE_SHA', 'a'.repeat(40));
    try {
      expect(inspectStationHomeFolder(home)).toBe('unknown');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('is not judged when it cannot be read', () => {
    expect(
      inspectStationHomeFolder(join(makeTempDir('station-home-folder-'), 'no')),
    ).toBe('unknown');
  });
});

describe.runIf(windows)(
  'a data folder that is there already, on Windows',
  () => {
    it('is private when only an app of Windows has an entry of its own', () => {
      const home = join(makeTempDir('station-home-folder-'), 'home');
      createPrivateDirectorySync(home);
      execFileSync(ICACLS, [home, '/grant', '*S-1-15-2-1:(OI)(CI)RX'], {
        windowsHide: true,
      });
      expect(inspectStationHomeFolder(home)).toBe('private');
      execFileSync(ICACLS, [home, '/grant', '*S-1-5-11:(OI)(CI)RX'], {
        windowsHide: true,
      });
      expect(inspectStationHomeFolder(home)).toBe('shared');
    });

    it('is private below a link too', () => {
      const root = makeTempDir('station-home-folder-');
      mkdirSync(join(root, 'real'));
      symlinkSync(join(root, 'real'), join(root, 'link'), 'junction');
      createPrivateDirectorySync(join(root, 'link', 'deep', 'home'));
      expect(inspectStationHomeFolder(join(root, 'real', 'deep', 'home'))).toBe(
        'private',
      );
    });
  },
);

describe('a drive that keeps no rights', () => {
  const home = () => join(makeTempDir('station-home-folder-'), 'new', 'home');

  it('is refused before anything is made, with what helps', () => {
    const path = home();
    const asked: string[] = [];
    expect(() =>
      refuseDriveWithoutRights(
        path,
        (there) => {
          asked.push(there);
          return false;
        },
        'win32',
      ),
    ).toThrow(
      "STATION_DRIVE_NOT_PRIVATE: Station can't keep its data private on this drive. Choose a folder on another drive.",
    );
    // Asked of what is there already, not of the drive's letter.
    expect(asked).toEqual([dirname(dirname(path))]);
    expect(existsSync(dirname(path))).toBe(false);
  });

  it('is not one that gives no answer', () => {
    const away = () => {
      throw new Error('The device is not ready');
    };
    expect(() => refuseDriveWithoutRights(home(), away, 'win32')).not.toThrow();
  });
});

describe('a folder is only closed when it is a Station’s', () => {
  const marked = (mark: (path: string) => void) => {
    const root = join(makeTempDir('station-home-folder-'), 'home');
    mkdirSync(root);
    if (!windows) chmodSync(root, 0o755);
    mark(join(root, STATION_HOME_SCHEMA_FILE));
    return root;
  };

  it.each<[string, (path: string) => void]>([
    ['no mark', () => undefined],
    ['a mark that says nothing', (path) => writeFileSync(path, 'hello')],
    ['a folder of that name', (path) => void mkdirSync(path)],
  ])('is left alone with %s', (_, mark) => {
    const root = marked(mark);
    expect(closeMarkedStationHomeSync(root)).toEqual({ state: 'unknown' });
    if (!windows) expect(mode(root)).toBe(0o755);
  });

  it('is closed with a mark that can be read', () => {
    const root = marked((path) => writeFileSync(path, '{"version":1}'));
    expect(closeMarkedStationHomeSync(root)).toEqual({ state: 'private' });
    if (!windows) expect(mode(root)).toBe(0o700);
  });
});

it('a file in the place of the Library keeps nobody from starting', () => {
  const root = join(makeTempDir('station-home-folder-'), 'home');
  mkdirSync(root);
  writeFileSync(join(root, 'project-library'), 'mine');
  expect(() => createLockedFoldersSync(root)).not.toThrow();
  expect(readFileSync(join(root, 'project-library'), 'utf8')).toBe('mine');
  if (!windows) return;
  // The others are there; only before a copy is the Library needed.
  expect(existsSync(join(root, 'security'))).toBe(true);
  expect(() => createLockedFoldersSync(root, ['project-library'])).toThrow(
    "Station couldn't make a private folder",
  );
});
