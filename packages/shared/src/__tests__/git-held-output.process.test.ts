/**
 * On Windows a process that another thread starts at the same moment can
 * inherit git's output and keep it open after git has ended. A git that
 * leaves such a process behind does the same here, so a script stands in for
 * it. Windows starts no script by its name.
 */
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { resolveGitInfo } from '../git.js';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const HELD_MS = 12_000;
const makeTempDir = trackTempDirs();
const holders: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const file of holders.splice(0)) {
    try {
      process.kill(Number(readFileSync(file, 'utf8')), 'SIGKILL');
    } catch {
      // None was started, or it ended by itself.
    }
  }
});

/**
 * A `git` on the PATH that knows one checkout. Its first answer is `first`,
 * with its output held open; `ending` runs after it.
 */
function gitThatIsHeld(first?: string, ending = '') {
  const folder = makeTempDir('station-held-git-');
  const holder = join(folder, 'holder');
  holders.push(holder);
  const path = join(folder, 'git');
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require('node:fs');
const asked = process.argv.slice(2).join(' ');
const answers = {
  'rev-parse --show-toplevel': ${JSON.stringify(`${folder}\n`)},
  'rev-parse --abbrev-ref HEAD': 'main\\n',
  'rev-parse HEAD': '${SHA}\\n',
  'remote get-url origin': 'https://example.test/station.git\\n',
};
if (fs.existsSync(${JSON.stringify(holder)})) {
  process.stdout.write(answers[asked]);
} else {
  const other = require('node:child_process').spawn(process.execPath,
    ['-e', 'setTimeout(() => {}, ${HELD_MS})'], { stdio: 'inherit', detached: true });
  other.unref();
  fs.writeFileSync(${JSON.stringify(holder)}, String(other.pid));
  process.stdout.write(${first === undefined ? 'answers[asked]' : JSON.stringify(first)});
  ${ending}
}
`,
  );
  chmodSync(path, 0o700);
  vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH}`);
  return folder;
}
const timed = <T>(run: () => T) => {
  const began = performance.now();
  let result: T | Error;
  try {
    result = run();
  } catch (error) {
    result = error as Error;
  }
  return { result, ms: performance.now() - began };
};

const onPosix = test.skipIf(process.platform === 'win32');

onPosix(
  'takes the whole answer of a git that has ended, although its output is still held',
  { timeout: 60_000 },
  () => {
    const folder = gitThatIsHeld();
    const { result, ms } = timed(() => resolveGitInfo(folder));
    expect(result).toEqual({
      gitRoot: folder,
      branch: 'main',
      hash: SHA.slice(0, 7),
      remote: 'https://example.test/station.git',
    });
    expect(ms).toBeLessThan(HELD_MS - 2_000);
  },
);

onPosix.each([
  ['did not finish its line', '/half/of/a/pa', ''],
  ['never ends', undefined, 'setTimeout(() => {}, 60_000);'],
])(
  'a held git that %s is asked no further, and the caller goes on',
  { timeout: 60_000 },
  (_name, first, ending) => {
    const folder = gitThatIsHeld(first, ending);
    const { result, ms } = timed(() => resolveGitInfo(folder));
    expect(result).toBeInstanceOf(Error);
    expect(ms).toBeLessThan(HELD_MS - 2_000);
  },
);

onPosix(
  'a held git that refused a folder is still asked about the next one',
  { timeout: 60_000 },
  () => {
    const folder = gitThatIsHeld('', 'process.exitCode = 128;');
    const { result, ms } = timed(() => resolveGitInfo(folder));
    expect(result).toMatchObject({ gitRoot: folder, branch: 'main' });
    expect(ms).toBeLessThan(HELD_MS - 2_000);
  },
);
