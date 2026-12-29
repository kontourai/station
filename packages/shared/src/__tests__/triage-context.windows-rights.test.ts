/**
 * On Windows a new folder has only its parent's rights, and Station's check asks
 * for rights of its own. So every folder a run checks must have been given them
 * first. Recorded here, so that every platform notices a folder that wasn't.
 */
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

const calls = vi.hoisted(() => [] as { gave: boolean; path: string }[]);
vi.mock('../windows-path-trust.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../windows-path-trust.js')>()),
  ensureWindowsDirectoriesTrusted: (_run: unknown, paths: readonly string[]) =>
    calls.push(...paths.map((path) => ({ gave: true, path }))),
  assertWindowsPathsTrusted: (
    _run: unknown,
    targets: readonly { path: string }[],
  ) => calls.push(...targets.map(({ path }) => ({ gave: false, path }))),
}));

import { createTriageRunDirectory } from '../triage-context.js';

const makeTempDir = trackTempDirs();
beforeEach(() => {
  calls.length = 0;
});

test('every folder of a run gets its Windows rights before they are checked', () => {
  // One name for the folder: macOS has two for its temporary one.
  const root = realpathSync(makeTempDir('station-triage-rights-'));
  const runDir = createTriageRunDirectory(
    '8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e8e',
    root,
  );
  const checked = calls.flatMap(({ gave, path }, index) =>
    gave
      ? []
      : [
          {
            path,
            gaveFirst: calls
              .slice(0, index)
              .some((earlier) => earlier.gave && earlier.path === path),
          },
        ],
  );
  const cache = join(runDir, '..', '..');
  expect(checked).toEqual([
    { path: join(cache, '..'), gaveFirst: true },
    { path: cache, gaveFirst: true },
    { path: join(cache, 'triage'), gaveFirst: true },
    { path: runDir, gaveFirst: true },
  ]);
});
