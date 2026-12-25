import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';

/** Every program started, in order; the real start still happens. */
const started = vi.hoisted(() => [] as string[]);
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: Object.assign((file: string, ...rest: unknown[]) => {
      started.push(file);
      return (actual.execFile as (...args: unknown[]) => unknown)(
        file,
        ...rest,
      );
    }, actual.execFile),
  };
});

import { readGitPresence } from '../git-exec.js';

const makeTempDir = trackTempDirs();
afterEach(() => {
  started.length = 0;
  vi.unstubAllEnvs();
});

test('a git that answers is there', async () => {
  expect(await readGitPresence()).toBe('ready');
});

test('no git on the PATH is not installed', async () => {
  vi.stubEnv('PATH', makeTempDir('station-no-git-'));
  expect(await readGitPresence()).toBe('not_installed');
});

// `DEVELOPER_DIR` naming a folder without tools is what a Mac without them is
// to `/usr/bin/git`, on a Mac that has them.
describe.runIf(process.platform === 'darwin')(
  "a Mac whose only git is Apple's stand-in",
  () => {
    test('is never asked by starting it, however often the question comes', async () => {
      vi.stubEnv('PATH', '/usr/bin:/bin');
      vi.stubEnv('DEVELOPER_DIR', makeTempDir('station-no-tools-'));
      for (let round = 0; round < 5; round += 1)
        expect(await readGitPresence()).toBe('not_installed');
      // Starting `/usr/bin/git` there opens Apple's install window.
      expect(started).toEqual(Array(5).fill('/var/empty/git'));
    });

    test('is noticed as installed on the next question', async () => {
      vi.stubEnv('PATH', '/usr/bin:/bin');
      vi.stubEnv('DEVELOPER_DIR', makeTempDir('station-no-tools-'));
      expect(await readGitPresence()).toBe('not_installed');
      vi.stubEnv('DEVELOPER_DIR', '');
      expect(await readGitPresence()).toBe('ready');
    });
  },
);
