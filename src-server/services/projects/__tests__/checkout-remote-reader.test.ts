import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { execGitSync } from '../../../utils/git-exec.js';
import { readCheckoutRemotes } from '../checkout-remote-reader.js';

const tmpRoots: string[] = [];

afterEach(() => {
  while (tmpRoots.length > 0) {
    const dir = tmpRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** A PATH whose `git` is this script, or that has no git at all. */
function pathWithGit(script?: string): { PATH: string } {
  const bin = tempDir();
  if (script)
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { PATH: bin };
}

/** Only the read itself: a settings read comes first, with its own limit. */
const HANGS = 'case "$*" in *"remote -v") exec /bin/sleep 5;; esac; exit 1';
const APPLE_STAND_IN =
  'echo "xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools)" >&2; exit 1';

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'station-ppi-remotes-'));
  tmpRoots.push(dir);
  return dir;
}

describe('readCheckoutRemotes', () => {
  test('reads every remote of a real checkout once, verbatim', async () => {
    const dir = tempDir();
    execGitSync(['init', '-q'], { cwd: dir });
    execGitSync(
      ['remote', 'add', 'origin', 'git@github.com:kontourai/station.git'],
      { cwd: dir },
    );
    execGitSync(
      ['remote', 'add', 'upstream', 'https://github.com/casey/station.git'],
      { cwd: dir },
    );

    const result = await readCheckoutRemotes(dir);
    expect(result).toEqual({
      ok: true,
      remotes: [
        { name: 'origin', url: 'git@github.com:kontourai/station.git' },
        { name: 'upstream', url: 'https://github.com/casey/station.git' },
      ],
    });
  });

  test('a real directory that is not a repository truthfully advertises no remotes', async () => {
    const result = await readCheckoutRemotes(tempDir());
    expect(result).toEqual({ ok: true, remotes: [] });
  });

  /**
   * Exit 128 is "git refused", not "not a repository". Measured on git 2.50.1,
   * ALL of these exit 128: a plain non-repo directory; a repo with an
   * unreadable `.git/config`; a repo with an unreadable `.git`; a repo with
   * `.git/HEAD` removed; a repo with a malformed `.git/config`. Accepting the
   * code alone turns four failures into a successful observation of zero
   * remotes — which the backfill then persists as `local-only` forever and the
   * resolver reports as `drifted` ("advertises no remotes"), a confident claim
   * that a repository's identity changed about a repository that never
   * changed.
   */
  const canDropPermissions =
    process.platform !== 'win32' && process.getuid?.() !== 0;

  test.runIf(canDropPermissions)(
    'a real repo whose .git/config cannot be READ is unverifiable, never an empty remote set',
    async () => {
      const dir = tempDir();
      execGitSync(['init', '-q'], { cwd: dir });
      execGitSync(
        ['remote', 'add', 'origin', 'git@github.com:kontourai/station.git'],
        { cwd: dir },
      );
      // Same directory, same repo, one permission bit apart.
      expect(await readCheckoutRemotes(dir)).toEqual({
        ok: true,
        remotes: [
          { name: 'origin', url: 'git@github.com:kontourai/station.git' },
        ],
      });

      const config = join(dir, '.git', 'config');
      chmodSync(config, 0o000);
      try {
        const result = await readCheckoutRemotes(dir);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.reason).toContain('.git');
      } finally {
        chmodSync(config, 0o644);
      }
    },
  );

  test('a repo missing .git/HEAD is unverifiable, not a directory with no remotes', async () => {
    const dir = tempDir();
    execGitSync(['init', '-q'], { cwd: dir });
    execGitSync(
      ['remote', 'add', 'origin', 'git@github.com:kontourai/station.git'],
      { cwd: dir },
    );
    unlinkSync(join(dir, '.git', 'HEAD'));

    const result = await readCheckoutRemotes(dir);
    expect(result.ok).toBe(false);
  });

  test('a directory that cannot be read reports UNVERIFIABLE, never an empty remote set', async () => {
    // The difference is load-bearing: an empty set means "drifted" to the
    // resolver, so a failure to run git must never be reported as one.
    const dir = tempDir();
    rmSync(dir, { recursive: true, force: true });
    const result = await readCheckoutRemotes(dir);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain(dir);
  });

  describe.runIf(process.platform !== 'win32')(
    'when git gives no answer',
    () => {
      const git = {
        'there is no git': [pathWithGit, undefined, 'git_missing'],
        "only Apple's stand-in for git": [
          pathWithGit,
          APPLE_STAND_IN,
          process.platform === 'darwin' ? 'git_missing' : undefined,
        ],
        'git fails': [pathWithGit, 'exit 3', undefined],
      } as const;
      for (const [name, [path, script, cause]] of Object.entries(git)) {
        const read = (dir: string) =>
          readCheckoutRemotes(dir, {
            env: path(script),
            timeoutMs: name === 'git takes too long' ? 150 : 5_000,
            checkFolderAfterTimeout: true,
          });

        test(`${name}: a plain folder still has no remotes`, async () => {
          expect(await read(tempDir())).toEqual({ ok: true, remotes: [] });
        });

        test(`${name}: a folder inside a repository, or one that is gone, stays unverifiable`, async () => {
          const inside = join(tempDir(), 'docs');
          mkdirSync(join(inside, '..', '.git'));
          mkdirSync(inside);
          const result = await read(inside);
          expect(result.ok).toBe(false);
          expect(result.ok === false && result.cause).toBe(cause);
          // An unplugged disk must not read as a repository without remotes.
          const gone = await read(join(tempDir(), 'gone'));
          expect(gone.ok).toBe(false);
          expect(gone.ok === false && gone.cause).toBeUndefined();
        });
      }

      test('a read that was cut off stays unverifiable, even for a plain folder', async () => {
        // The drive may hang, so nothing looks at the folder again.
        const result = await readCheckoutRemotes(tempDir(), {
          env: pathWithGit(HANGS),
          timeoutMs: 150,
        });
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.reason).toContain('150ms');
      });

      test('a caller that names the repository never hears that there is none', async () => {
        const dir = tempDir();
        const result = await readCheckoutRemotes(dir, {
          env: pathWithGit(),
          gitArgs: [`--git-dir=${join(tempDir(), 'elsewhere')}`],
        });
        expect(result.ok).toBe(false);
      });
    },
  );
});
