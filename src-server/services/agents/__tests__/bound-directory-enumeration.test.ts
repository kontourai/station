import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  boundDirectoryIdentity,
  enumerateBoundDirectory,
  publishBoundDirectoryFileExclusive,
} from '../bound-directory-enumeration.js';
import {
  expectedLocalSkillRevision,
  localSkillRevisionFromDirectory,
} from '../skill-revision.js';

const makeTempDir = trackTempDirs();
const limits = { entries: 16, fileBytes: 1024, totalBytes: 4096 };
const folder = () => {
  const root = makeTempDir('station-bound-directory-');
  return { root, bound: () => boundDirectoryIdentity(lstatSync(root)) };
};

test('reads the files of an ordinary folder', async () => {
  const { root, bound } = folder();
  writeFileSync(join(root, 'SKILL.md'), '# Harbour');
  mkdirSync(join(root, 'notes'));
  writeFileSync(join(root, 'notes', 'tides.md'), 'High at noon.');
  const listed = await enumerateBoundDirectory({
    directory: root,
    expected: bound(),
    limits,
  });
  expect(listed).toMatchObject([
    { name: 'SKILL.md', kind: 'file', bytes: Buffer.from('# Harbour') },
    { name: 'notes', kind: 'directory' },
  ]);
  await expect(localSkillRevisionFromDirectory(root)).resolves.toBe(
    expectedLocalSkillRevision([
      { type: 'file', path: 'SKILL.md', content: Buffer.from('# Harbour') },
      { type: 'directory', path: 'notes' },
      {
        type: 'file',
        path: 'notes/tides.md',
        content: Buffer.from('High at noon.'),
      },
    ]),
  );
});

test('creates a file once, and never through a link', async () => {
  const { root, bound } = folder();
  const outside = join(makeTempDir('station-bound-outside-'), 'planted.md');
  symlinkSync(outside, join(root, 'link.md'), 'file');
  const publish = (name: string) =>
    publishBoundDirectoryFileExclusive({
      directory: root,
      expected: bound(),
      name,
      bytes: Buffer.from('body'),
      maxBytes: 64,
    });
  await expect(publish('SKILL.md')).resolves.toMatchObject({
    result: 'created',
  });
  expect(readFileSync(join(root, 'SKILL.md'), 'utf8')).toBe('body');
  await expect(publish('SKILL.md')).resolves.toMatchObject({
    result: 'exists',
  });
  await expect(publish('link.md')).resolves.toMatchObject({ result: 'exists' });
  expect(existsSync(outside)).toBe(false);
});
