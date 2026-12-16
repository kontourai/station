import {
  chmodSync,
  linkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  assertContinuityFiles,
  assertContinuityPath,
  prepareContinuityDirectory,
  readContinuityFile,
} from '../continuity-storage.js';

const temp = trackTempDirs();

test('continuity storage bounds reads and refuses aliases to another private file', () => {
  const parent = temp('continuity-storage-');
  const path = join(parent, 'private');
  prepareContinuityDirectory(path);
  prepareContinuityDirectory(path);
  const file = join(path, 'configuration');
  writeFileSync(file, 'héllo', { mode: 0o600 });
  expect(readContinuityFile(file, 6)).toBe('héllo');
  expect(() => readContinuityFile(file, 5)).toThrow();
  linkSync(file, join(path, 'second'));
  expect(() => assertContinuityFiles([file])).toThrow();
  expect(() => readContinuityFile(file, 6)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('héllo');
  expect(() => assertContinuityPath('relative')).toThrow();
});

test('a pre-existing shared directory or a redirected leaf cannot receive private state', () => {
  const parent = temp('continuity-directory-');
  const privatePath = join(parent, 'private');
  prepareContinuityDirectory(privatePath);
  const alias = join(parent, 'alias');
  symlinkSync(
    privatePath,
    alias,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  expect(() => prepareContinuityDirectory(alias)).toThrow();
  const ordinary = join(parent, 'ordinary');
  mkdirSync(ordinary);
  if (process.platform !== 'win32') chmodSync(ordinary, 0o755);
  expect(() => prepareContinuityDirectory(ordinary)).toThrow();
});

test.runIf(process.platform === 'win32')(
  'rejects superscript device numbers even when followed by a file extension',
  () => {
    const root = temp('continuity-devices-');
    for (const name of ['COM¹.db', 'lpt²', 'Com³.json']) {
      expect(() => assertContinuityPath(join(root, name))).toThrow();
    }
    expect(() => assertContinuityPath(join(root, 'com10.db'))).not.toThrow();
  },
);
