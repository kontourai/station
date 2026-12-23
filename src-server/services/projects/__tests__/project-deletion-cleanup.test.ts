import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ProjectDeletionCleanup } from '../project-deletion-cleanup.js';

const temp = trackTempDirs();
const pier = { id: 'id-pier', slug: 'pier' };

function setup(run: () => unknown = () => true) {
  const home = temp('project-deletion-');
  const step = vi.fn(run);
  const reported = vi.fn();
  const start = () =>
    new ProjectDeletionCleanup(home, {
      steps: [{ name: 'channels', run: step }],
      report: reported,
    });
  const put = (slug: string, id: string) => {
    mkdirSync(join(home, 'projects', slug), { recursive: true });
    writeFileSync(
      join(home, 'projects', slug, 'project.json'),
      JSON.stringify({ id, slug }),
    );
  };
  put('pier', pier.id);
  const file = join(home, 'config', 'project-deletions.json');
  return {
    home,
    step,
    reported,
    start,
    put,
    remove: () => rmSync(join(home, 'projects', 'pier'), { recursive: true }),
    notes: () =>
      existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [],
  };
}

test('what Delete began is finished at the next start, once', async () => {
  const f = setup();
  await f.start().begin(pier);
  f.remove();
  // Station stopped here.
  await f.start().finish();
  expect(f.step).toHaveBeenCalledExactlyOnceWith(pier);
  expect(f.notes()).toEqual([]);
  await f.start().finish();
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
  await f.start().begin(pier);
  f.remove();
  await f.start().finish();
  expect(f.notes()).toEqual([pier]);
  f.step.mockImplementation(() => true);
  await f.start().finish();
  expect(f.step).toHaveBeenCalledTimes(2);
  expect(f.notes()).toEqual([]);
});

test('a Project that is still there keeps everything', async () => {
  const f = setup();
  await f.start().begin(pier);
  await f.start().finish();
  expect(f.step).not.toHaveBeenCalled();
  expect(f.notes()).toEqual([]);
});

test('a new Project with the same name is not touched by the old order', async () => {
  const f = setup();
  await f.start().begin(pier);
  f.remove();
  // Created again with the same name before Station finished the deletion.
  f.put('pier', 'id-new');
  await f.start().finish();
  // Only the old Project's ID reaches what removes things.
  expect(f.step).toHaveBeenCalledExactlyOnceWith(pier);
  expect(
    JSON.parse(
      readFileSync(join(f.home, 'projects', 'pier', 'project.json'), 'utf8'),
    ).id,
  ).toBe('id-new');
  expect(f.notes()).toEqual([]);
  await f.start().finish();
  expect(f.step).toHaveBeenCalledOnce();
});

test('nothing goes when it cannot be told whether the Project is gone', async () => {
  const f = setup();
  await f.start().begin(pier);
  const record = join(f.home, 'projects', 'pier', 'project.json');
  writeFileSync(record, '{broken');
  await f.start().finish();
  // The whole folder of Projects is missing, for example an unmounted disk.
  rmSync(join(f.home, 'projects'), { recursive: true });
  await f.start().finish();
  expect(f.step).not.toHaveBeenCalled();
  expect(f.reported).toHaveBeenCalledTimes(2);
  expect(f.notes()).toEqual([pier]);
});

test('without a note, a missing Project is nobody’s business', async () => {
  const f = setup();
  f.remove();
  await f.start().finish();
  expect(f.step).not.toHaveBeenCalled();
});

test('a deletion under way is left to itself', async () => {
  const f = setup();
  const cleanup = f.start();
  await cleanup.begin(pier);
  // Another Project's deletion, or the one at start, ends meanwhile.
  await cleanup.finish('id-other');
  await cleanup.finish();
  expect(f.notes()).toEqual([pier]);
  f.remove();
  await cleanup.finish(pier.id);
  expect(f.step).toHaveBeenCalledExactlyOnceWith(pier);
  expect(f.notes()).toEqual([]);
});

test('people are forgotten last, and slow work waits for the next start', async () => {
  const f = setup();
  const ran: string[] = [];
  let filesFree = false;
  let fileFree = false;
  const start = () =>
    new ProjectDeletionCleanup(f.home, {
      steps: [
        {
          name: 'channels',
          run: () => {
            ran.push('channels');
            return filesFree;
          },
        },
        {
          name: 'members',
          afterAll: true,
          run: () => {
            ran.push('members');
          },
        },
      ],
      atNextStart: [
        {
          name: 'rebuild',
          run: () => {
            ran.push('rebuild');
            return fileFree;
          },
        },
      ],
      report: f.reported,
    });
  const deleting = start();
  await deleting.begin(pier);
  f.remove();
  await deleting.finish(pier.id);
  expect(ran).toEqual(['channels']);
  filesFree = true;
  await deleting.finish(pier.id);
  // Nobody waits for the rebuild while Delete is answered.
  expect(ran).toEqual(['channels', 'channels', 'members']);
  expect(f.notes()).toEqual([{ ...pier, erase: true }]);
  await start().finish();
  expect(ran.slice(3)).toEqual(['rebuild']);
  expect(f.notes()).toEqual([{ ...pier, erase: true }]);
  fileFree = true;
  await start().finish();
  expect(ran.slice(4)).toEqual(['rebuild']);
  expect(f.notes()).toEqual([]);
});
