import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { describe, expect, test } from 'vitest';
import { execFileSync } from '../../../../scripts/__tests__/helpers/test-process.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  hostedRepositoryFromRemote,
  resolveTaskBenchmarkStartingPoint,
} from '../task-benchmark-source.js';

const makeTempDir = trackTempDirs();

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      cwd,
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    },
  ).trim();
}

function repository(remote = 'https://github.com/acme/widgets.git') {
  const repo = join(
    realpathSync(makeTempDir('task-benchmark-source-')),
    'repo',
  );
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(join(repo, 'README.md'), 'start\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '--quiet', '-m', 'start');
  const base = git(repo, 'rev-parse', 'HEAD');
  if (remote) git(repo, 'remote', 'add', 'origin', remote);
  return { repo, base };
}

function commitMore(repo: string, name: string): string {
  writeFileSync(join(repo, name), `${name}\n`);
  git(repo, 'add', name);
  git(repo, 'commit', '--quiet', '-m', name);
  return git(repo, 'rev-parse', 'HEAD');
}

function taskWorktree(
  repo: string,
  overrides: Partial<WorktreeSessionMetadata> = {},
): WorktreeSessionMetadata {
  return {
    mode: 'worktree',
    repoPath: repo,
    path: join(repo, '..', 'task-worktree'),
    branch: 'station/task-1',
    baseRef: 'origin/main',
    cleanupPolicy: 'preserve',
    preserveOnFailure: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    owner: { kind: 'task', taskId: 'task-1' },
    ...overrides,
  };
}

describe('Task benchmark starting point', () => {
  test('pins the recorded base commit, not the current HEAD', async () => {
    const { repo, base } = repository();
    git(repo, 'update-ref', 'refs/remotes/origin/main', base);
    const head = commitMore(repo, 'finished.txt');
    expect(head).not.toBe(base);
    const point = await resolveTaskBenchmarkStartingPoint({
      worktree: taskWorktree(repo, { baseCommit: base.toUpperCase() }),
    });
    expect(point).toEqual({
      state: 'pinned',
      ref: {
        ref: `github.com:acme/widgets@${base}`,
        host: 'github.com',
        owner: 'acme',
        repo: 'widgets',
        commit: base,
        source: 'task-worktree-record',
        seenOnRemote: 'yes',
      },
    });
  });

  test('says when no remote-tracking ref contains the commit', async () => {
    const { repo, base } = repository('git@gitlab.com:group/sub/app.git');
    const later = commitMore(repo, 'later.txt');
    git(repo, 'update-ref', 'refs/remotes/origin/main', base);
    const point = await resolveTaskBenchmarkStartingPoint({
      worktree: taskWorktree(repo, { baseCommit: later }),
    });
    expect(point).toMatchObject({
      state: 'pinned',
      ref: {
        ref: `gitlab.com:group/sub/app@${later}`,
        seenOnRemote: 'no',
      },
    });
  });

  test('never infers a commit when the record has none', async () => {
    const { repo } = repository();
    await expect(
      resolveTaskBenchmarkStartingPoint({ worktree: taskWorktree(repo) }),
    ).resolves.toEqual({
      state: 'unpinned',
      reason: 'base-commit-not-recorded',
    });
    await expect(
      resolveTaskBenchmarkStartingPoint({ worktree: undefined }),
    ).resolves.toEqual({ state: 'unpinned', reason: 'no-task-worktree' });
    await expect(
      resolveTaskBenchmarkStartingPoint({
        worktree: taskWorktree(repo, { owner: undefined }),
      }),
    ).resolves.toEqual({ state: 'unpinned', reason: 'no-task-worktree' });
    await expect(
      resolveTaskBenchmarkStartingPoint({
        worktree: taskWorktree(repo),
        recordUnreadable: true,
      }),
    ).resolves.toEqual({
      state: 'unpinned',
      reason: 'worktree-record-unreadable',
    });
  });

  test('refuses a commit the repository does not have', async () => {
    const { repo } = repository();
    await expect(
      resolveTaskBenchmarkStartingPoint({
        worktree: taskWorktree(repo, {
          baseCommit: '0123456789abcdef0123456789abcdef01234567',
        }),
      }),
    ).resolves.toEqual({ state: 'unpinned', reason: 'commit-not-found' });
  });

  test('refuses a repository without a hosted remote', async () => {
    const local = repository('');
    await expect(
      resolveTaskBenchmarkStartingPoint({
        worktree: taskWorktree(local.repo, { baseCommit: local.base }),
      }),
    ).resolves.toEqual({ state: 'unpinned', reason: 'remote-not-recognized' });
    const file = repository('file:///srv/git/app.git');
    await expect(
      resolveTaskBenchmarkStartingPoint({
        worktree: taskWorktree(file.repo, { baseCommit: file.base }),
      }),
    ).resolves.toEqual({ state: 'unpinned', reason: 'remote-not-recognized' });
  });

  test('reads only host, owner and repository from a remote address', () => {
    expect(
      hostedRepositoryFromRemote(
        'https://user:ghp_secret@GitHub.com:8443/acme/widgets.git?token=x#y',
      ),
    ).toEqual({ host: 'github.com', owner: 'acme', repo: 'widgets' });
    expect(
      hostedRepositoryFromRemote('ssh://git@example.org:2222/team/sub/app'),
    ).toEqual({ host: 'example.org', owner: 'team/sub', repo: 'app' });
    expect(
      hostedRepositoryFromRemote('git@github.com:acme/widgets.git'),
    ).toEqual({ host: 'github.com', owner: 'acme', repo: 'widgets' });
    for (const remote of [
      '/srv/git/app.git',
      'file:///srv/git/app.git',
      'https://github.com/acme',
      'https://github.com/../widgets',
      'C:\\repos\\app',
      '',
    ])
      expect(hostedRepositoryFromRemote(remote)).toBeUndefined();
  });
});
