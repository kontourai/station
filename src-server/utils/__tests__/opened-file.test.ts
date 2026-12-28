import {
  copyFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { prepareHtmlReply } from '../../services/html-replies.js';
import { FileTreeService } from '../../services/projects/file-tree-service.js';
import { isOpenedFileAt } from '../opened-file.js';

let beforeOpen: (() => void) | undefined;
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fsPromises>();
  return {
    ...actual,
    open: (...args: Parameters<typeof actual.open>) => {
      const change = beforeOpen;
      beforeOpen = undefined;
      change?.();
      return actual.open(...args);
    },
  };
});
afterEach(() => {
  beforeOpen = undefined;
});

const makeTempDir = trackTempDirs();
const PICTURE = join(
  import.meta.dirname,
  '../../services/orchestration/__tests__/fixtures/host-images/chromium.png',
);

/** A folder with a file in it, and another folder with one of the same name. */
function folders(name = 'file.txt') {
  const base = realpathSync(makeTempDir('opened-file-'));
  const root = join(base, 'root');
  const inside = join(root, 'folder');
  const outside = join(base, 'outside');
  mkdirSync(inside, { recursive: true });
  mkdirSync(outside);
  for (const folder of [inside, outside]) {
    if (name.endsWith('.png')) copyFileSync(PICTURE, join(folder, name));
    else writeFileSync(join(folder, name), folder);
  }
  /** The folder on the way becomes a link to the other one. */
  const swap = () => {
    renameSync(inside, `${inside}-away`);
    symlinkSync(outside, inside, 'junction');
  };
  return { root, path: join(inside, name), swap };
}

test('tells the file at a path from one reached another way', async () => {
  const at = folders();
  const handle = await fsPromises.open(at.path, 'r');
  try {
    expect(await isOpenedFileAt(handle, at.path)).toBe(true);
    // Windows moves no folder with an open file in it.
    if (process.platform !== 'win32') {
      at.swap();
      expect(await isOpenedFileAt(handle, at.path)).toBe(false);
    }
  } finally {
    await handle.close();
  }
  if (process.platform === 'win32') at.swap();
  const through = await fsPromises.open(at.path, 'r');
  try {
    expect(await isOpenedFileAt(through, at.path)).toBe(false);
  } finally {
    await through.close();
  }
});

test('tells a file from another one that took its name', async () => {
  const { path } = folders();
  const handle = await fsPromises.open(path, 'r');
  try {
    renameSync(path, `${path}-away`);
    writeFileSync(path, 'another');
    expect(await isOpenedFileAt(handle, path)).toBe(false);
  } finally {
    await handle.close();
  }
});

test.runIf(process.platform === 'linux')(
  'takes no deleted file for one whose name ends in " (deleted)"',
  async () => {
    const { path } = folders();
    writeFileSync(`${path} (deleted)`, 'another');
    const handle = await fsPromises.open(path, 'r');
    try {
      rmSync(path);
      expect(await isOpenedFileAt(handle, `${path} (deleted)`)).toBe(false);
    } finally {
      await handle.close();
    }
  },
);

test('a file preview gives nothing from a folder exchanged while it was opened', async () => {
  const at = folders();
  const files = new FileTreeService();
  expect(
    await files.readFilePreviewWithin(at.root, 'folder/file.txt'),
  ).toContain('folder');
  beforeOpen = at.swap;
  await expect(
    files.readFilePreviewWithin(at.root, 'folder/file.txt'),
  ).rejects.toThrow('changed while it was opened');
});

test('an HTML reply takes no picture from a folder exchanged while it was opened', async () => {
  const at = folders('picture.png');
  const input = { html: `<img src="${at.path}">`, height: 200 };
  expect((await prepareHtmlReply(input, at.root)).html).toContain('data:image');
  beforeOpen = at.swap;
  await expect(prepareHtmlReply(input, at.root)).rejects.toThrow(
    'changed while it was opened',
  );
});
