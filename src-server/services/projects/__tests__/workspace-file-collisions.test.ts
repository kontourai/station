import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createStationTempDir,
  removeStationTempDir,
} from '@kontourai/station-shared/temp-dir';
import { expect, test } from 'vitest';
import { execGit } from '../../../utils/git-exec.js';
import { readWorkspaceFileCollisions } from '../workspace-file-collisions.js';

test('finds overlapping committed and uncommitted paths in linked worktrees', async () => {
  const root = await createStationTempDir('workspace-file-overlaps-');
  const primary = join(root, 'primary');
  const sibling = join(root, 'sibling');
  const unrelated = join(root, 'unrelated');
  const git = (cwd: string, ...args: string[]) =>
    execGit(args, { cwd, encoding: 'utf8' });
  const commit = (cwd: string) =>
    git(
      cwd,
      '-c',
      'user.name=Station Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-am',
      'Track test files',
    );
  try {
    for (const cwd of [primary, unrelated]) {
      await mkdir(cwd);
      await git(cwd, 'init', '-b', 'main');
      await writeFile(join(cwd, 'shared.txt'), 'base');
      await git(cwd, 'add', 'shared.txt');
      await commit(cwd);
    }
    const baseCommit = (await git(primary, 'rev-parse', 'HEAD')).stdout.trim();
    await git(primary, 'worktree', 'add', '-b', 'parallel', sibling);
    const alias = join(root, 'primary-alias');
    await symlink(primary, alias, 'junction');
    await git(primary, 'mv', 'shared.txt', 'renamed.txt');
    await writeFile(join(sibling, 'shared.txt'), 'committed sibling edit');
    await commit(sibling);
    await writeFile(join(sibling, 'renamed.txt'), 'untracked sibling edit');
    await writeFile(join(unrelated, 'shared.txt'), 'unrelated edit');
    await expect(
      readWorkspaceFileCollisions({ sessionId: 'primary', cwd: alias }, [
        { sessionId: 'same-worktree', cwd: primary },
        { sessionId: 'unrelated', cwd: unrelated },
        { sessionId: 'sibling', cwd: sibling, baseCommit },
      ]),
    ).resolves.toEqual([
      { otherSessionId: 'sibling', paths: ['renamed.txt', 'shared.txt'] },
    ]);
  } finally {
    await removeStationTempDir(root);
  }
});
