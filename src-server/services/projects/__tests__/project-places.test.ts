import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { shortenHome } from '../../../utils/paths.js';
import {
  copiesFolderOf,
  makeCopiesFolder,
  ProjectPlaces,
  projectFolderName,
  stationProjectsFolder,
} from '../project-places.js';

const temp = trackTempDirs();
afterEach(() => vi.unstubAllEnvs());

test.each([
  ['Harbor map', 'harbor-map'],
  ['  Q3: Launch / Review ', 'q3-launch-review'],
  ['Karte für Häfen', 'karte-für-häfen'],
  ['港の地図', '港の地図'],
  ['../../etc', 'etc'],
  ['!!!', 'project'],
  ['CON', 'con-project'],
  ['x'.repeat(200), 'x'.repeat(60)],
])('%s goes to %s', (name, folder) => {
  expect(projectFolderName(name)).toBe(folder);
});

describe('Station’s own folder', () => {
  const at = (user: string, home: string, env = {}) =>
    stationProjectsFolder(join(user, home), env, user);

  test('is ~/Station for the Station of this computer, and not for another one', () => {
    const user = temp('station-user-');
    expect(at(user, '.station/instances/stable')).toBe(join(user, 'Station'));
    expect(at(user, '.station/instances/nightly')).toBe(join(user, 'Station'));
    expect(at(user, '.station/instances/review')).toBe(
      join(user, 'Station-review'),
    );
    // A data folder elsewhere: beside it, and so on the same volume.
    expect(at(user, 'data/station')).toBe(join(user, 'data/station-projects'));
    // Also when the first Station's root is named: this data isn't in it.
    expect(
      at(user, 'data/station', { STATION_ROOT: join(user, '.station') }),
    ).toBe(join(user, 'data/station-projects'));
    // Station's own image keeps nothing but its data folder.
    expect(at(user, 'data/station', { STATION_IMAGE_SHA: 'abc' })).toBe(
      join(user, 'data/station/workspaces'),
    );
  });

  test.each([
    [
      'a repository of somebody’s own',
      (path: string) => mkdirSync(join(path, '.git'), { recursive: true }),
    ],
    ['a file', (path: string) => writeFileSync(path, '')],
  ])('makes way for %s', (_what, make) => {
    const user = temp('station-user-');
    make(join(user, 'Station'));
    expect(at(user, '.station/instances/stable')).toBe(
      join(user, 'station-projects'),
    );
  });

  test('keeps the separate copies of all its repositories in one folder', () => {
    const home = join(temp('station-user-'), 'station');
    vi.stubEnv('STATION_HOME', home);
    expect(copiesFolderOf(join(`${home}-projects`, 'harbor-map'))).toBe(
      join(`${home}-projects`, 'copies', 'harbor-map'),
    );
    expect(copiesFolderOf(join('/work', 'harbor-map'))).toBe(
      join('/work', 'harbor-map-worktrees'),
    );
    // Copies it already has are found again where they are.
    const beside = join(`${home}-projects`, 'harbor-map-worktrees');
    mkdirSync(beside, { recursive: true });
    expect(copiesFolderOf(join(`${home}-projects`, 'harbor-map'))).toBe(beside);
  });
});

describe('a new folder', () => {
  function fixture(projects: { workingDirectory?: string }[] = []) {
    const root = temp('station-places-');
    const home = join(root, 'station');
    mkdirSync(home);
    return {
      root,
      home,
      own: `${home}-projects`,
      places: new ProjectPlaces(home, () => projects),
    };
  }

  test('is told before it is made, and telling makes nothing', async () => {
    const f = fixture();
    expect(await f.places.propose({ name: 'Harbor map' })).toEqual({
      parent: shortenHome(f.own),
      folder: shortenHome(join(f.own, 'harbor-map')),
    });
    expect(await f.places.propose({ name: '' })).toEqual({
      parent: shortenHome(f.own),
      folder: shortenHome(f.own),
    });
    expect(existsSync(f.own)).toBe(false);
  });

  test.skipIf(process.platform === 'win32')(
    'Station’s own folder is its owner’s alone; one that is there keeps its rights',
    async () => {
      const mode = (path: string) => statSync(path).mode & 0o777;
      const f = fixture();
      vi.stubEnv('STATION_HOME', f.home);
      await f.places.claim({ name: 'Harbor map' });
      expect(mode(f.own)).toBe(0o700);
      await makeCopiesFolder(join(f.own, 'copies', 'harbor-map'));
      expect(mode(join(f.own, 'copies'))).toBe(0o700);

      // The person's own: before Station came, or chosen.
      const shared = fixture();
      mkdirSync(shared.own);
      chmodSync(shared.own, 0o755);
      await shared.places.claim({ name: 'Harbor map' });
      expect(mode(shared.own)).toBe(0o755);
      const chosen = join(f.root, 'work');
      mkdirSync(chosen);
      chmodSync(chosen, 0o755);
      await f.places.claim({ name: 'Harbor map', parent: chosen });
      expect(mode(chosen)).toBe(0o755);
      const usual = join(f.root, 'elsewhere', 'harbor-map-worktrees');
      await makeCopiesFolder(usual);
      mkdirSync(join(f.root, 'plain'));
      expect(mode(usual)).toBe(mode(join(f.root, 'plain')));
    },
  );

  test('takes the next free name; what has the name is told and not touched', async () => {
    const f = fixture();
    mkdirSync(join(f.own, 'Harbor-Map'), { recursive: true });
    writeFileSync(join(f.own, 'Harbor-Map', 'mine.md'), 'mine');
    expect(await f.places.propose({ name: 'Harbor map' })).toMatchObject({
      folder: shortenHome(join(f.own, 'harbor-map-2')),
    });
    expect(
      await Promise.all([
        f.places.claim({ name: 'Harbor map' }),
        f.places.claim({ name: 'Harbor map' }),
      ]),
    ).toEqual(
      expect.arrayContaining([
        join(f.own, 'harbor-map-2'),
        join(f.own, 'harbor-map-3'),
      ]),
    );
    expect(readdirSync(join(f.own, 'Harbor-Map'))).toEqual(['mine.md']);
  });

  test('leaves the names of copies and of Projects whose folder is away', async () => {
    const f = fixture();
    const away = new ProjectPlaces(f.home, () => [
      { workingDirectory: join(f.own, 'harbor-map') },
    ]);
    expect(await away.claim({ name: 'Harbor map' })).toBe(
      join(f.own, 'harbor-map-2'),
    );
    expect(await away.claim({ name: 'Copies' })).toBe(join(f.own, 'copies-2'));
  });

  test('says why it can’t be made there, also through a link', async () => {
    const f = fixture();
    const linked = join(f.root, 'linked');
    symlinkSync(f.home, linked, 'junction');
    const problem = async (parent: string) =>
      (await f.places.propose({ name: 'Harbor map', parent })).problem;
    expect(await problem(join(f.root, 'gone'))).toBe('missing-parent');
    expect(await problem('notes')).toBe('missing-parent');
    expect(await problem(f.home)).toBe('inside-station');
    expect(await problem(linked)).toBe('inside-station');
    await expect(
      f.places.claim({ name: 'Harbor map', parent: linked }),
    ).rejects.toThrow('where Station keeps its own data');
    expect(readdirSync(f.home)).toEqual([]);
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says that Station can’t write there',
    async () => {
      const f = fixture();
      const parent = join(f.root, 'closed');
      mkdirSync(parent);
      chmodSync(parent, 0o500);
      expect(
        (await f.places.propose({ name: 'Harbor map', parent })).problem,
      ).toBe('not-writable');
    },
  );

  test('the place chosen last is where the next one starts, while it is there', async () => {
    const f = fixture();
    const parent = join(f.root, 'work');
    mkdirSync(parent);
    f.places.remember(parent);
    const later = new ProjectPlaces(f.home, () => []);
    expect((await later.propose({ name: 'Harbor map' })).parent).toBe(
      shortenHome(parent),
    );
    // The page offers the way back, and an emptied field is the same as it.
    expect(await later.propose({ name: 'Harbor map' })).toMatchObject({
      usual: shortenHome(f.own),
    });
    expect(await later.propose({ name: 'Harbor map', parent: '' })).toEqual({
      parent: shortenHome(f.own),
      folder: shortenHome(join(f.own, 'harbor-map')),
    });
    f.places.remember(join(f.root, 'gone'));
    expect((await later.propose({ name: 'Harbor map' })).parent).toBe(
      shortenHome(f.own),
    );
  });

  test('a finished folder replaces nothing, not even an empty one', async () => {
    const f = fixture();
    const finished = join(f.own, '.station-clone');
    mkdirSync(join(f.own, 'harbor-map'), { recursive: true });
    mkdirSync(finished);
    writeFileSync(join(finished, 'README.md'), 'clone');
    expect(await f.places.moveIn(finished, 'Harbor map')).toBe(
      join(f.own, 'harbor-map-2'),
    );
    expect(readdirSync(join(f.own, 'harbor-map'))).toEqual([]);
    expect(readdirSync(join(f.own, 'harbor-map-2'))).toEqual(['README.md']);
  });
});
