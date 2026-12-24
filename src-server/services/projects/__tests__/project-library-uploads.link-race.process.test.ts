import { spawn } from 'node:child_process';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ProjectLibraryNotFoundError,
  ProjectLibraryPathError,
  ProjectLibraryUploads,
} from '../project-library-uploads.js';

/**
 * A second process repeatedly hard-links a file outside the Library into it
 * and unlinks the Library name again, while this process reads and lists that
 * name through the real Library service. Unlinking drops the open file's link
 * count to one, so only a fresh lookup of the name can tell the bytes are not
 * the Library's. No read may return the outside bytes, no listing may report
 * the name, and every refusal must be typed.
 */

const makeTempDir = trackTempDirs();
const RACE_MS = 5_000;
const SENTINEL = Buffer.from('SENTINEL-BYTES-OUTSIDE-THE-LIBRARY');

const LINKER = `
const { link, unlink } = require('node:fs/promises');
const [outside, name, ms] = process.argv.slice(1);
(async () => {
  const stop = Date.now() + Number(ms);
  let cycles = 0;
  while (Date.now() < stop) {
    try { await link(outside, name); } catch {}
    try { await unlink(name); } catch {}
    cycles += 1;
  }
  process.stdout.write(String(cycles));
})();
`;

test.skipIf(process.platform === 'win32')(
  'another process linking an outside file in and out of the Library never leaks its bytes',
  async () => {
    const home = makeTempDir('library-link-race-');
    const library = new ProjectLibraryUploads({ homeDir: home });
    await library.write('project', 'notes/keep.txt', Buffer.from('Keep'));
    const outside = join(home, 'outside.txt');
    await writeFile(outside, SENTINEL);
    const before = await lstat(outside);
    const name = join(library.folderFor('project'), 'notes', 'linked.txt');

    const linker = spawn(
      process.execPath,
      ['-e', LINKER, outside, name, String(RACE_MS)],
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
    );
    let output = '';
    linker.stdout.on('data', (chunk) => {
      output += chunk;
    });
    const exited = new Promise<number | null>((resolve) =>
      linker.on('exit', resolve),
    );
    let finished = false;
    void exited.then(() => {
      finished = true;
    });

    const result = { reads: 0, lists: 0, leaks: 0, refusals: 0 };
    const untyped: string[] = [];
    while (!finished) {
      try {
        if (result.reads <= result.lists) {
          result.reads += 1;
          const { bytes } = await library.read('project', 'notes/linked.txt');
          if (bytes.equals(SENTINEL)) result.leaks += 1;
        } else {
          result.lists += 1;
          const { uploads } = await library.list('project');
          if (
            uploads.some((upload) => upload.relativePath === 'notes/linked.txt')
          )
            result.leaks += 1;
        }
      } catch (error) {
        if (
          error instanceof ProjectLibraryPathError ||
          error instanceof ProjectLibraryNotFoundError
        )
          result.refusals += 1;
        else
          untyped.push(
            (error as NodeJS.ErrnoException).code ??
              (error as Error).constructor.name,
          );
      }
      await yieldToLoop();
    }

    expect(await exited).toBe(0);
    expect(Number(output)).toBeGreaterThan(0);
    expect(result.reads).toBeGreaterThan(0);
    expect(untyped).toEqual([]);
    expect(result.leaks).toBe(0);
    const after = await lstat(outside);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    expect(await readFile(outside)).toEqual(SENTINEL);
  },
);
