/**
 * Closing a folder can change who may open what is another account's in there,
 * and Windows can refuse to put that back. Real Windows doesn't do that when
 * asked, so its answers are made up here, and the files are real.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

const world = vi.hoisted(() => ({
  /** Others get in here. Nothing is passed down to anything. */
  open: new Set<string>(),
  /** Belong to Sam. */
  sams: new Set<string>(),
  /** Doesn't answer. */
  silent: new Set<string>(),
  /** Closing the first changes the second for good. */
  changes: new Map<string, string>(),
  /** Asked about, since it was cleared. */
  looked: new Set<string>(),
  /** The note can't be written. */
  full: new Set<'full'>(),
}));
vi.mock('../windows-file-security.js', async (original) => {
  const { WindowsOthersChangedError, ...rest } =
    await original<typeof import('../windows-file-security.js')>();
  const access = (path: string) => {
    world.looked.add(path);
    if (world.silent.has(path)) throw new Error('no answer');
    const sams = world.sams.has(path);
    const open = sams || world.open.has(path);
    return {
      others: open,
      ownList: true,
      foreignOwner: sams,
      owner: sams ? { kind: 'someone', name: 'PC\\Sam' } : { kind: 'mine' },
    };
  };
  return {
    ...rest,
    WindowsOthersChangedError,
    windowsPathAccess: access,
    windowsOwner: (path: string) => access(path).owner,
    windowsVolumeKeepsRights: () => true,
    closeWindowsPath: (path: string) => {
      if (world.sams.has(path)) throw new Error('belongs to Sam');
      world.open.delete(path);
      const changed = world.changes.get(path);
      if (changed) throw new WindowsOthersChangedError(changed);
    },
    openWindowsPrivateFile: (path: string) => ({
      write: (bytes: Buffer) => {
        writeFileSync(path, bytes.subarray(0, 5));
        if (world.full.size > 0) throw new Error('no room');
        writeFileSync(path, bytes);
      },
      close: () => {},
    }),
  };
});

const makeTempDir = trackTempDirs();
const platform = process.platform;
beforeEach(() => {
  for (const facts of Object.values(world)) facts.clear();
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', { value: platform });
});

/** As in a Station that has just been started: only what is on disk is known. */
async function started() {
  vi.resetModules();
  return import('../station-home-folder.js');
}

/** Closed, but for one folder in the Library with a file of Sam's in it. */
function home() {
  const root = join(
    realpathSync.native(makeTempDir('station-others-changed-')),
    'home',
  );
  const project = join(root, 'project-library', 'project');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(root, '.station-home-schema.json'), '{"version":1}');
  const sams = join(project, 'sams.txt');
  writeFileSync(sams, 'Sam');
  world.sams.add(sams);
  world.open.add(project);
  world.changes.set(project, sams);
  return { root, project, sams };
}

test('below a locked folder that is closed itself, while a Station runs', async () => {
  const { root, project, sams } = home();
  world.open.add(dirname(project));
  const told = { state: 'open', others: { changed: sams } };
  const one = await started();
  expect(one.closeStationHomeSync(root, { running: true })).toMatchObject(told);
  expect(world.open).toEqual(new Set());
  expect(one.lookAtStationHomeSync(root)).toMatchObject(told);
  // The next one finds everything closed, and still knows.
  const next = await started();
  expect(next.lookAtStationHomeSync(root)).toMatchObject(told);
  expect(next.closeStationHomeSync(root, { running: true })).toMatchObject(
    told,
  );
});

test('met by the look at everything, which goes on and counts it', async () => {
  const { root, sams } = home();
  const told = {
    state: 'open',
    reason: 'others',
    path: sams,
    others: { files: 1, name: 'PC\\Sam', changed: sams },
  };
  expect((await started()).closeStationHomeSync(root)).toEqual(told);
  expect(world.open).toEqual(new Set());
  expect((await started()).closeStationHomeSync(root)).toEqual(told);
});

test('also when that look could not see everything, and the next start looks again', async () => {
  const { root, sams } = home();
  const silent = join(root, 'silent');
  writeFileSync(silent, '');
  world.silent.add(silent);
  // Without a number: there may be more.
  const told = { state: 'open', others: { name: 'PC\\Sam', changed: sams } };
  const first = (await started()).closeStationHomeSync(root);
  expect(first).toMatchObject(told);
  expect(first).not.toHaveProperty('others.files');
  expect((await started()).lookAtStationHomeSync(root)).toMatchObject(told);
  world.silent.clear();
  expect((await started()).closeStationHomeSync(root)).toMatchObject({
    others: { files: 1, changed: sams },
  });
});

test('met before a key is saved: the folder is closed, so that goes on', async () => {
  const { root, project, sams } = home();
  const one = await started();
  expect(() => one.requireClosedToOthers(project)).not.toThrow();
  expect((await started()).lookAtStationHomeSync(root)).toMatchObject({
    others: { changed: sams },
  });
});

test('told for as long as it is another account’s, and only for its own folder', async () => {
  const { root, sams } = home();
  const beside = `${root}-2${sep}`;
  mkdirSync(beside);
  const one = await started();
  expect(one.closeStationHomeSync(root)).toMatchObject({
    others: { changed: sams },
  });
  expect(one.lookAtStationHomeSync(beside)).toEqual({ state: 'private' });
  world.sams.clear();
  expect(one.closeStationHomeSync(root)).toEqual({ state: 'private' });
  expect((await started()).lookAtStationHomeSync(root)).toEqual({
    state: 'private',
  });
});

test('what could not be written down is told by this process, and the note from before stays', async () => {
  const { root, project, sams } = home();
  const note = join(root, 'data-folder-look.tmp');
  const beside = join(root, 'data-folder-look-new.tmp');
  writeFileSync(beside, 'Sam');
  world.open.clear();
  (await started()).closeStationHomeSync(root);
  const before = readFileSync(note, 'utf8');
  expect(JSON.parse(before)).toMatchObject({ others: 1 });
  world.open.add(project).add(dirname(project));
  world.full.add('full');
  const one = await started();
  expect(one.changedOthersNotWrittenDown(root)).toBeUndefined();
  const told = { state: 'open', others: { changed: sams } };
  expect(one.closeStationHomeSync(root, { running: true })).toMatchObject(told);
  expect(one.changedOthersNotWrittenDown(root)).toBe(sams);
  expect(readFileSync(note, 'utf8')).toBe(before);
  // The next start finds it closed: nothing new to say, though still no room.
  const next = await started();
  next.closeStationHomeSync(root);
  expect(next.changedOthersNotWrittenDown(root)).toBeUndefined();
  // Tried again, and then the next one knows it as well.
  world.full.clear();
  one.closeStationHomeSync(root, { running: true });
  expect(one.changedOthersNotWrittenDown(root)).toBeUndefined();
  expect((await started()).lookAtStationHomeSync(root)).toMatchObject(told);
  // Nothing half written stays, and what others put there isn't touched.
  expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([
    'data-folder-look-new.tmp',
    'data-folder-look.tmp',
  ]);
  expect(readFileSync(beside, 'utf8')).toBe('Sam');
});

test('an earlier "nobody else" is over with the first one that is found', async () => {
  const { root, project, sams } = home();
  world.open.clear();
  world.sams.clear();
  expect((await started()).closeStationHomeSync(root)).toEqual({
    state: 'private',
  });
  world.sams.add(sams);
  world.open.add(project).add(dirname(project));
  (await started()).closeStationHomeSync(root, { running: true });
  expect((await started()).closeStationHomeSync(root)).toMatchObject({
    others: { files: 1, changed: sams },
  });
});

test('directly in the data folder, also when its name starts with two dots', async () => {
  const { root } = home();
  const notes = join(root, '..notes');
  writeFileSync(notes, 'Sam');
  world.sams.add(notes);
  world.open.clear();
  world.open.add(root);
  world.changes.set(root, notes);
  expect((await started()).closeStationHomeSync(root)).toMatchObject({
    others: { changed: notes },
  });
  expect((await started()).lookAtStationHomeSync(root)).toMatchObject({
    others: { changed: notes },
  });
});

test('another entry that has its name later is not blamed', async () => {
  const { root, sams } = home();
  const one = await started();
  one.closeStationHomeSync(root);
  expect(one.othersChangedSoFar()).toBe(1);
  writeFileSync(`${sams}.2`, 'also of Sam');
  rmSync(sams);
  writeFileSync(sams, 'also of Sam');
  for (const each of [one, await started()])
    expect(each.lookAtStationHomeSync(root)).not.toHaveProperty(
      'others.changed',
    );
});

test('the same place changed a second time counts again, and is told again', async () => {
  const { root, project, sams } = home();
  const one = await started();
  const told = { state: 'open', others: { changed: sams } };
  expect(one.closeStationHomeSync(root)).toMatchObject(told);
  expect(one.othersChangedSoFar()).toBe(1);
  // It was made this person's own, and then Sam's again.
  world.sams.clear();
  expect(one.closeStationHomeSync(root)).toEqual({ state: 'private' });
  world.sams.add(sams);
  world.open.add(project).add(dirname(project));
  expect(one.closeStationHomeSync(root, { running: true })).toMatchObject(told);
  expect(one.othersChangedSoFar()).toBe(2);
  expect((await started()).lookAtStationHomeSync(root)).toMatchObject(told);
});

test('after a restore everything is looked at again, and what was changed stays known', async () => {
  const { root, sams } = home();
  const note = join(root, 'data-folder-look.tmp');
  (await started()).closeStationHomeSync(root);
  (await started()).forgetDeepLookSync(root);
  expect(JSON.parse(readFileSync(note, 'utf8'))).toEqual({
    home: expect.any(String),
    changed: { path: sams, entry: expect.any(String) },
  });
  expect((await started()).closeStationHomeSync(root)).toMatchObject({
    others: { files: 1, changed: sams },
  });
  // Nothing to know any more, so no note either.
  rmSync(sams);
  (await started()).forgetDeepLookSync(root);
  expect(readdirSync(root)).not.toContain('data-folder-look.tmp');
});

test('one that can never be looked at costs one look a day, and one more when it can', async () => {
  const { root, sams } = home();
  world.sams.clear();
  world.open.clear();
  const silent = join(root, 'silent');
  const deep = join(root, 'data', 'a', 'b');
  mkdirSync(deep, { recursive: true });
  writeFileSync(silent, '');
  world.silent.add(silent);
  const start = async () => {
    world.looked.clear();
    const told = (await started()).closeStationHomeSync(root);
    return { told, wentDeep: world.looked.has(deep) };
  };
  const quiet = { state: 'open', reason: 'unsure', path: silent };
  expect(await start()).toEqual({ told: quiet, wentDeep: true });
  expect(await start()).toEqual({ told: quiet, wentDeep: false });
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  expect(await start()).toEqual({ told: quiet, wentDeep: true });
  expect(await start()).toEqual({ told: quiet, wentDeep: false });
  world.silent.clear();
  expect(await start()).toEqual({ told: { state: 'private' }, wentDeep: true });
  // From then on for good, whatever time it is.
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  expect((await start()).wentDeep).toBe(false);
  expect(readFileSync(sams, 'utf8')).toBe('Sam');
});

test("somebody else's file costs one look a day, and one more when it is given back", async () => {
  const { root, sams } = home();
  world.open.clear();
  const deep = join(root, 'data', 'a', 'b');
  mkdirSync(deep, { recursive: true });
  const start = async () => {
    world.looked.clear();
    const told = (await started()).closeStationHomeSync(root);
    return { told, wentDeep: world.looked.has(deep) };
  };
  const others = { others: { files: 1, name: 'PC\\Sam' } };
  expect(await start()).toMatchObject({ told: others, wentDeep: true });
  expect(await start()).toMatchObject({ told: others, wentDeep: false });
  world.sams.delete(sams);
  expect(await start()).toEqual({ told: { state: 'private' }, wentDeep: true });
});
