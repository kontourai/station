import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectDeletionCleanup } from '../project-deletion-cleanup.js';

const temp = trackTempDirs();
const pier = { id: 'id-pier', slug: 'pier' };

function setup(run: () => unknown = () => true) {
  const home = temp('project-deletion-');
  const step = vi.fn(run);
  const reported = vi.fn();
  const file = join(home, 'config', 'project-deletions.json');
  const put = (slug: string, id: string) => {
    mkdirSync(join(home, 'projects', slug), { recursive: true });
    writeFileSync(
      join(home, 'projects', slug, 'project.json'),
      JSON.stringify({ id, slug }),
    );
  };
  const remove = () =>
    rmSync(join(home, 'projects', 'pier'), { recursive: true });
  /** A Station process of its own. */
  const start = () =>
    new ProjectDeletionCleanup(home, {
      steps: [{ name: 'channels', run: step }],
      report: reported,
    });
  put('pier', pier.id);
  return {
    home,
    step,
    reported,
    start,
    put,
    remove,
    /** Station stopped after removing the Project, before cleaning up. */
    stopped: async () => {
      const station = start();
      await station.begin(pier);
      remove();
      await station.removed(pier.id);
    },
    notes: () =>
      existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [],
  };
}

test('what Delete began is finished at the next start, once', async () => {
  const f = setup();
  await f.stopped();
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledOnce();
  expect(f.step.mock.calls[0]).toMatchObject([pier]);
  expect(f.notes()).toEqual([]);
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledOnce();
});

test.each([
  ['answers that something is left', () => false],
  [
    'fails',
    () => {
      throw new Error('File is busy');
    },
  ],
])('a step that %s runs again later', async (_name, first) => {
  const f = setup(first);
  await f.stopped();
  await f.start().finishAll();
  expect(f.notes()).toMatchObject([pier]);
  f.step.mockImplementation(() => true);
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledTimes(2);
  expect(f.notes()).toEqual([]);
});

test('a Project that is still there keeps everything', async () => {
  const f = setup();
  await f.start().begin(pier);
  await f.start().finishAll();
  expect(f.step).not.toHaveBeenCalled();
  expect(f.notes()).toEqual([]);
});

test('a Project that was restored under another folder name keeps everything', async () => {
  const f = setup();
  await f.stopped();
  f.put('pier-restored', pier.id);
  await f.start().finishAll();
  expect(f.step).not.toHaveBeenCalled();
  expect(f.notes()).toEqual([]);

  // The same when Delete itself never got to remove it.
  const g = setup();
  await g.start().begin(pier);
  renameSync(
    join(g.home, 'projects', 'pier'),
    join(g.home, 'projects', 'moved'),
  );
  await g.start().finishAll();
  expect(g.step).not.toHaveBeenCalled();
});

test('a new Project with the same name is not touched by the old order', async () => {
  const f = setup();
  await f.stopped();
  // Created again with the same name before Station finished the deletion.
  f.put('pier', 'id-new');
  await f.start().finishAll();
  // Only the old Project's ID reaches what removes things.
  expect(f.step).toHaveBeenCalledOnce();
  expect(f.step.mock.calls[0]).toMatchObject([{ id: 'id-pier' }]);
  expect(
    JSON.parse(
      readFileSync(join(f.home, 'projects', 'pier', 'project.json'), 'utf8'),
    ).id,
  ).toBe('id-new');
  expect(f.notes()).toEqual([]);
});

test('nothing goes while any Project record cannot be read', async () => {
  const f = setup();
  await f.stopped();
  f.put('atlas', 'id-atlas');
  writeFileSync(join(f.home, 'projects', 'atlas', 'project.json'), '{broken');
  await f.start().finishAll();
  // The whole folder of Projects is missing, for example an unmounted disk.
  renameSync(join(f.home, 'projects'), join(f.home, 'elsewhere'));
  await f.start().finishAll();
  expect(f.step).not.toHaveBeenCalled();
  expect(f.reported).toHaveBeenCalledTimes(2);
  expect(f.notes()).toMatchObject([pier]);
});

test('without the mark that this deletion removed it, an empty folder proves nothing', async () => {
  const f = setup();
  await f.start().begin(pier);
  f.remove();
  await f.start().finishAll();
  expect(f.step).not.toHaveBeenCalled();
  expect(f.notes()).toMatchObject([pier]);
  // Another Project can be read, so the folder is really there.
  f.put('atlas', 'id-atlas');
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledOnce();
  expect(f.notes()).toEqual([]);
});

test('a folder without a Project record does not hold the clean-up up', async () => {
  const f = setup();
  await f.stopped();
  // Something wrote into the folder after the Project was gone.
  mkdirSync(join(f.home, 'projects', 'pier', 'plugin-data'), {
    recursive: true,
  });
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledOnce();
  expect(f.notes()).toEqual([]);
});

test('without a note, a missing Project is nobody’s business', async () => {
  const f = setup();
  f.remove();
  await f.start().finishAll();
  expect(f.step).not.toHaveBeenCalled();
});

test('a deletion under way is left to itself, also by a second Station', async () => {
  const f = setup();
  const station = f.start();
  await station.begin(pier);
  await expect(station.finish('id-other')).rejects.toThrow('no note');
  await station.finishAll();
  expect(f.notes()).toMatchObject([pier]);
  // Another process on the same home starts, sees the Project and drops the
  // note. The deletion goes on from what it knows itself.
  await f.start().finishAll();
  expect(f.notes()).toEqual([]);
  f.remove();
  await station.removed(pier.id);
  expect(f.notes()).toMatchObject([{ ...pier, removed: true }]);
  await station.finish(pier.id);
  expect(f.step).toHaveBeenCalledOnce();
  expect(f.notes()).toEqual([]);
});

test('what was in use is tried again without waiting for a start', async () => {
  // Only the waiting: the note is a real file.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let inUse = true;
  const f = setup(() => !inUse);
  const tried = (times: number, waiting: number) =>
    vi.waitFor(() => {
      expect(f.step).toHaveBeenCalledTimes(times);
      expect(vi.getTimerCount()).toBe(waiting);
    });
  try {
    const station = f.start();
    await station.begin(pier);
    f.remove();
    f.put('birch', 'id-birch');
    await station.removed(pier.id);
    await station.finish(pier.id);
    await vi.advanceTimersByTimeAsync(60_000);
    await tried(2, 1);
    expect(f.notes()).toMatchObject([pier]);
    // In use for hours: it doesn't give up.
    for (const [times, minutes] of [
      [3, 10],
      [4, 60],
      [5, 60],
    ] as const) {
      await vi.advanceTimersByTimeAsync(minutes * 60_000);
      await tried(times, 1);
    }
    inUse = false;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await tried(6, 0);
    await vi.waitFor(() => expect(f.notes()).toEqual([]));
    // Done means done.
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(f.step).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});

test('a refused Delete removes nothing, now or later', async () => {
  const f = setup();
  const station = f.start();
  await station.begin(pier);
  // Somebody replaced the Project meanwhile, so its id is gone too.
  f.remove();
  f.put('pier', 'id-new');
  await station.abandon(pier.id);
  expect(f.notes()).toEqual([]);
  await f.start().finishAll();
  expect(f.step).not.toHaveBeenCalled();
});

test('a refused Delete leaves the note of the Station that did remove the Project', async () => {
  const f = setup();
  const [refused, other] = [f.start(), f.start()];
  await other.begin(pier);
  await refused.begin(pier);
  f.remove();
  f.put('birch', 'id-birch');
  await other.removed(pier.id);
  await refused.abandon(pier.id);
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledOnce();
});

test('without a stored note, Delete does not begin', async () => {
  const f = setup();
  mkdirSync(join(f.home, 'config', 'project-deletions.json'), {
    recursive: true,
  });
  const station = f.start();
  await expect(station.begin(pier)).rejects.toThrow();
  await expect(station.finish(pier.id)).rejects.toThrow('no note');
  expect(f.step).not.toHaveBeenCalled();
});

test('people are forgotten only after their channels, whatever else waits', async () => {
  const f = setup();
  const ran: string[] = [];
  let filesFree = false;
  const start = () =>
    new ProjectDeletionCleanup(f.home, {
      steps: [
        { name: 'terminals', run: () => false },
        {
          name: 'channels',
          run: () => {
            ran.push('channels');
            return filesFree;
          },
        },
        {
          name: 'members',
          after: ['channels'],
          run: () => {
            ran.push('members');
          },
        },
      ],
      report: f.reported,
    });
  const deleting = start();
  await deleting.begin(pier);
  f.remove();
  await deleting.removed(pier.id);
  expect(await deleting.finish(pier.id)).toBe(false);
  expect(ran).toEqual(['channels']);
  filesFree = true;
  await start().finishAll();
  // The terminals are still not done.
  expect(ran.slice(1)).toEqual(['channels', 'members']);
  expect(f.notes()).toHaveLength(1);
});

test('a step that is complete doesn’t run again', async () => {
  const f = setup();
  const once = vi.fn();
  let free = false;
  const start = () =>
    new ProjectDeletionCleanup(f.home, {
      steps: [
        { name: 'sign-ins', run: once },
        { name: 'browser', run: () => free },
      ],
      report: f.reported,
    });
  const deleting = start();
  await deleting.begin(pier);
  f.remove();
  await deleting.removed(pier.id);
  expect(await deleting.finish(pier.id)).toBe(false);
  free = true;
  await start().finishAll();
  expect(once).toHaveBeenCalledOnce();
  expect(f.notes()).toEqual([]);
});

test('of two Deletes at once, the second begins nothing and undoes nothing', async () => {
  const f = setup();
  const station = f.start();
  const release = station.claim(pier.id);
  expect(release).toBeTruthy();
  expect(station.claim(pier.id)).toBeUndefined();
  // Another Project isn't held up.
  expect(station.claim('id-other')).toBeTruthy();
  await station.begin(pier);
  await expect(station.begin(pier)).rejects.toThrow('already');
  f.remove();
  await station.removed(pier.id);
  expect(await station.finish(pier.id)).toBe(true);
  expect(f.step).toHaveBeenCalledOnce();
  release!();
  expect(station.claim(pier.id)).toBeTruthy();
});

test('a Delete that lost its note says so instead of doing nothing', async () => {
  const f = setup();
  const station = f.start();
  await expect(station.removed(pier.id)).rejects.toThrow('no note');
  await expect(station.finish(pier.id)).rejects.toThrow('no note');
});

test('a refused Delete leaves the note another Station has just written', async () => {
  const f = setup();
  const [refused, other] = [f.start(), f.start()];
  await refused.begin(pier);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await other.begin(pier);
  await refused.abandon(pier.id);
  expect(f.notes()).toMatchObject([pier]);
});

test('waits for another Project’s damaged record without needing a start', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const f = setup();
    f.put('atlas', 'id-atlas');
    const record = join(f.home, 'projects', 'atlas', 'project.json');
    writeFileSync(record, '{broken');
    const station = f.start();
    await station.begin(pier);
    f.remove();
    await station.removed(pier.id);
    expect(await station.finish(pier.id)).toBe(false);
    expect(f.step).not.toHaveBeenCalled();
    f.put('atlas', 'id-atlas');
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(f.step).toHaveBeenCalledOnce());
  } finally {
    vi.useRealTimers();
  }
});

test('the only Project: its folder in the trash proves that it was deleted', async () => {
  const f = setup();
  await f.start().begin(pier);
  writeFileSync(
    join(f.home, 'projects', 'pier', 'project.json'),
    JSON.stringify({
      ...pier,
      name: 'Pier',
      createdAt: '2026-12-24T10:00:00.000Z',
      updatedAt: '2026-12-24T10:00:00.000Z',
    }),
  );
  writeFileSync(join(f.home, 'projects', 'pier', 'words.txt'), 'zimtlaterne');
  await new FileStorageAdapter(f.home).projectRevision('pier').remove();
  // Station stopped here, before it wrote down that the folder is gone.
  const trash = join(f.home, '.storage-transactions', 'trash');
  expect(readdirSync(trash)).toHaveLength(1);
  expect(readdirSync(trash, { recursive: true })).toHaveLength(1);
  // The removal had stopped halfway as well.
  writeFileSync(join(trash, readdirSync(trash)[0]!, 'words.txt'), 'zimt');
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledOnce();
  expect(readdirSync(trash)).toEqual([]);
  expect(f.notes()).toEqual([]);
});

test.each([
  ['cut off', '[{"id":"id-p'],
  ['no list', '{"id":"id-pier"}'],
])(
  'a damaged list (%s) is set aside, and the one before it goes on',
  async (_name, text) => {
    const f = setup();
    await f.stopped();
    const file = join(f.home, 'config', 'project-deletions.json');
    writeFileSync(`${file}.previous`, readFileSync(file));
    writeFileSync(file, text);
    const station = f.start();
    // Another Project can still be deleted.
    await station.ready();
    await station.finishAll();
    expect(f.step).toHaveBeenCalledOnce();
    expect(readFileSync(`${file}.damaged`, 'utf8')).toBe(text);
    expect(f.reported).toHaveBeenCalled();
  },
);

test('a list that can’t be read now is not taken for a damaged or an empty one', async () => {
  const f = setup();
  await f.stopped();
  const file = join(f.home, 'config', 'project-deletions.json');
  const text = readFileSync(file, 'utf8');
  rmSync(file);
  mkdirSync(file);
  await expect(f.start().ready()).rejects.toThrow();
  rmSync(file, { recursive: true });
  writeFileSync(file, text);
  await f.start().finishAll();
  expect(f.step).toHaveBeenCalledOnce();
});

test.each([[{ slug: 'pier' }], [{ id: '', slug: 'pier' }], [null], ['pier']])(
  'an entry that names no Project (%j) reaches no step',
  async (entry) => {
    const f = setup();
    f.put('birch', 'id-birch');
    mkdirSync(join(f.home, 'config'), { recursive: true });
    writeFileSync(
      join(f.home, 'config', 'project-deletions.json'),
      JSON.stringify([entry]),
    );
    await f.start().finishAll();
    expect(f.step).not.toHaveBeenCalled();
    expect(f.reported).toHaveBeenCalled();
  },
);

test.each([
  [
    'is a link to a disk that is not there',
    (path: string) => symlinkSync('/nowhere/atlas', path),
  ],
  ['has no record yet, as in a half-restored backup', mkdirSync],
  [
    'differs only in upper and lower case',
    (path: string) => mkdirSync(join(dirname(path), 'Pier')),
  ],
])(
  'without the mark it waits while something with its name %s',
  async (_name, make) => {
    const f = setup();
    f.put('atlas', 'id-atlas');
    await f.start().begin(pier);
    f.remove();
    make(join(f.home, 'projects', 'pier'));
    await f.start().finishAll();
    expect(f.step).not.toHaveBeenCalled();
    expect(f.notes()).toMatchObject([pier]);
  },
);

test('an incomplete clean-up writes its note again when another Station dropped it', async () => {
  const f = setup(() => false);
  const station = f.start();
  await station.begin(pier);
  f.remove();
  await station.removed(pier.id);
  writeFileSync(join(f.home, 'config', 'project-deletions.json'), '[]');
  await station.finish(pier.id);
  expect(f.notes()).toMatchObject([{ ...pier, removed: true }]);
});
