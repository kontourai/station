import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { removeDeletedProjectIndexes } from '../deleted-project-indexes.js';

const temp = trackTempDirs();

function home(projects: string[], indexes: string[]) {
  const root = temp('deleted-project-indexes-');
  mkdirSync(join(root, 'projects'));
  mkdirSync(join(root, 'vectordb'));
  for (const slug of projects) {
    mkdirSync(join(root, 'projects', slug));
    writeFileSync(
      join(root, 'projects', slug, 'project.json'),
      JSON.stringify({ id: `id-${slug}`, slug }),
    );
  }
  for (const name of indexes) {
    mkdirSync(join(root, 'vectordb', name));
    writeFileSync(join(root, 'vectordb', name, 'vectors.json'), '[]');
  }
  return root;
}

test('removes every index of a deleted Project and no other', async () => {
  const root = home(
    ['atlas', 'atlas-copy'],
    [
      'project-atlas',
      'project-atlas:rules',
      'project-atlas-copy',
      'project-pier',
      'project-pier:code',
      'library-pier',
    ],
  );
  // A library and a file a person keeps under a similar name.
  mkdirSync(join(root, 'knowledge', 'projects', 'pier'), { recursive: true });
  writeFileSync(join(root, 'vectordb', 'project-notes'), 'mine');

  expect((await removeDeletedProjectIndexes(root)).sort()).toEqual([
    'project-pier',
    'project-pier:code',
  ]);
  expect(readdirSync(join(root, 'vectordb')).sort()).toEqual([
    'library-pier',
    'project-atlas',
    'project-atlas-copy',
    'project-atlas:rules',
    'project-notes',
  ]);
  expect(existsSync(join(root, 'knowledge', 'projects', 'pier'))).toBe(true);
  expect(await removeDeletedProjectIndexes(root)).toEqual([]);
});

test('while a Project record cannot be read, no index goes', async () => {
  const root = home(['atlas', 'birch'], ['project-atlas', 'project-pier']);
  writeFileSync(join(root, 'projects', 'atlas', 'project.json'), '{broken');
  await expect(removeDeletedProjectIndexes(root)).rejects.toThrow();
  expect(readdirSync(join(root, 'vectordb'))).toHaveLength(2);
});

test('an empty folder of Projects proves nothing', async () => {
  const root = home([], ['project-pier']);
  mkdirSync(join(root, 'projects', 'half-restored'));
  expect(await removeDeletedProjectIndexes(root)).toEqual([]);
  expect(readdirSync(join(root, 'vectordb'))).toEqual(['project-pier']);
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'removes nothing when the Projects cannot be read',
  async () => {
    const root = home(['atlas'], ['project-atlas', 'project-pier']);
    chmodSync(join(root, 'projects'), 0);
    try {
      await expect(removeDeletedProjectIndexes(root)).rejects.toThrow();
    } finally {
      chmodSync(join(root, 'projects'), 0o700);
    }
    expect(readdirSync(join(root, 'vectordb'))).toHaveLength(2);
  },
);

test('leaves an index folder that lives elsewhere alone', async () => {
  const shared = home([], ['project-pier']);
  const root = home(['atlas'], []);
  rmdirSync(join(root, 'vectordb'));
  symlinkSync(join(shared, 'vectordb'), join(root, 'vectordb'));
  expect(await removeDeletedProjectIndexes(root)).toEqual([]);
  expect(readdirSync(join(shared, 'vectordb'))).toEqual(['project-pier']);
});
