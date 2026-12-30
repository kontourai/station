import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type GitFault,
  standInGitPath,
} from '../../../__test-utils__/stand-in-git.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { execGit } from '../../../utils/git-exec.js';
import {
  resolveFolders,
  resolveWorkspaceIdentity,
} from '../workspace-identity.js';

const roots: string[] = [];
const makeFaultDir = trackTempDirs();

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

test('shares one git identity across root and subdirectory without blocking the event loop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-identity-'));
  roots.push(root);
  await execGit(['init'], { cwd: root, timeout: 15_000 });
  const child = join(root, 'nested');
  await mkdir(child);
  let ticked = false;
  const resolving = resolveWorkspaceIdentity(child);
  setTimeout(() => (ticked = true), 0);
  const identity = await resolving;
  expect(ticked).toBe(true);
  expect(identity).toEqual({
    kind: 'git',
    key: `git:${await realpath(root)}`,
    root: await realpath(root),
  });
});

test('keeps existing non-git and foreign Windows workspaces usable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-directory-'));
  roots.push(root);
  await expect(resolveWorkspaceIdentity(root)).resolves.toMatchObject({
    kind: 'directory',
  });
  await expect(
    resolveWorkspaceIdentity('/peer/windows/repo', 'remote'),
  ).resolves.toEqual({ kind: 'remote' });
  await expect(
    resolveWorkspaceIdentity(join(root, 'missing')),
  ).rejects.toThrow();
});

test('a folder that never answers, or is gone, is unknown and holds nobody up', async () => {
  expect(
    await resolveFolders(
      ['/work/here', '/net/hangs', '/work/gone'],
      (folder) =>
        folder === '/net/hangs'
          ? new Promise(() => {})
          : folder === '/work/gone'
            ? Promise.reject(new Error('ENOENT'))
            : Promise.resolve(folder),
      20,
    ),
  ).toEqual(['/work/here', undefined, undefined]);
});

describe
  .skipIf(process.platform === 'win32')
  .each<GitFault>(['missing', 'no developer tools', 'slow', 'other owner'])(
  'with a git that is %s',
  (fault) => {
    async function folders() {
      const root = await realpath(makeFaultDir('workspace-git-fault-'));
      const [plain, repo, path] = ['plain', 'repo', 'path'].map((name) =>
        join(root, name),
      ) as [string, string, string];
      await Promise.all([plain, repo, path].map((dir) => mkdir(dir)));
      await execGit(['init'], { cwd: repo, timeout: 15_000 });
      vi.stubEnv('PATH', standInGitPath(path, fault));
      return { plain, repo };
    }

    test('a plain folder is known unless git hangs, a repository never', async () => {
      const { plain, repo } = await folders();
      const nested = join(repo, 'nested');
      await mkdir(nested);
      const [folder, inRepository] = await Promise.all([
        resolveWorkspaceIdentity(plain),
        resolveWorkspaceIdentity(nested),
      ]);
      expect(folder).toEqual(
        fault === 'slow'
          ? { kind: 'unknown', key: 'unknown', root: plain }
          : { kind: 'directory', key: `directory:${plain}`, root: plain },
      );
      expect(inRepository).toEqual({
        kind: 'unknown',
        key: 'unknown',
        root: nested,
      });
    }, 20_000);
  },
);
