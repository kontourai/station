import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  isInsideScanRoot,
  readScanFile,
  scanFileIdentity,
} from '../knowledge-scan-reader.js';

const tmpRoots: string[] = [];

afterEach(() => {
  while (tmpRoots.length > 0) {
    const dir = tmpRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tmpRoots.push(dir);
  return dir;
}

describe('readScanFile', () => {
  test('reads a regular file inside the folder the scan began in', async () => {
    const root = tempDir('scan-reader-root-');
    writeFileSync(join(root, 'a.md'), '# a');
    const identity = (await scanFileIdentity(join(root, 'a.md')))!;

    const read = await readScanFile(join(root, 'a.md'), identity, root, 1_000);

    expect(read.status).toBe('read');
    if (read.status === 'read') expect(read.bytes.toString()).toBe('# a');
  });

  test('refuses a path that now leads outside the folder, even when it is the very file the walk saw', async () => {
    const root = tempDir('scan-reader-root-');
    const outside = tempDir('scan-reader-outside-');
    writeFileSync(join(outside, 'secret.md'), '# the outside secret');
    // The walk saw this file in a folder that was later replaced by a link to
    // the outside folder: the file's own identity checks out, so only where
    // the path really lies can refuse it.
    const identity = (await scanFileIdentity(join(outside, 'secret.md')))!;
    symlinkSync(outside, join(root, 'docs'), 'junction');

    const read = await readScanFile(
      join(root, 'docs', 'secret.md'),
      identity,
      root,
      1_000,
    );

    expect(read.status).toBe('refused');
  });

  test('cuts a file that grew since its size was checked off at the bound', async () => {
    const root = tempDir('scan-reader-root-');
    writeFileSync(join(root, 'a.md'), 'x'.repeat(50));
    const identity = (await scanFileIdentity(join(root, 'a.md')))!;

    const read = await readScanFile(join(root, 'a.md'), identity, root, 100, {
      beforeRead: (path) => appendFileSync(path, 'y'.repeat(500)),
    });

    expect(read.status).toBe('too-large');
  });

  test('refuses a file whose size is already above the bound without reading it', async () => {
    const root = tempDir('scan-reader-root-');
    writeFileSync(join(root, 'a.md'), 'x'.repeat(500));
    const identity = (await scanFileIdentity(join(root, 'a.md')))!;

    const read = await readScanFile(join(root, 'a.md'), identity, root, 100);

    expect(read.status).toBe('too-large');
  });

  test('is not the file the walk saw once another file is in its place', async () => {
    const root = tempDir('scan-reader-root-');
    mkdirSync(join(root, 'x'));
    writeFileSync(join(root, 'a.md'), '# a');
    writeFileSync(join(root, 'x', 'b.md'), '# b');
    const identity = (await scanFileIdentity(join(root, 'x', 'b.md')))!;

    const read = await readScanFile(join(root, 'a.md'), identity, root, 1_000);

    expect(read.status).toBe('refused');
  });
});

describe('isInsideScanRoot', () => {
  test('counts the folder itself and what is below it, and nothing beside or above', () => {
    const root = tempDir('scan-reader-root-');
    expect(isInsideScanRoot(root, root)).toBe(true);
    expect(isInsideScanRoot(root, join(root, 'a', 'b.md'))).toBe(true);
    expect(isInsideScanRoot(root, join(root, '..'))).toBe(false);
    expect(isInsideScanRoot(root, `${root}-sibling`)).toBe(false);
    // A name that merely starts with two dots is below the folder, not above.
    expect(isInsideScanRoot(root, join(root, '..hidden', 'a.md'))).toBe(true);
  });
});
