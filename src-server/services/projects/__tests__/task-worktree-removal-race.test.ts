/**
 * #4507: work written after finalization's checks pass is still kept.
 *
 * The real git runner does every command against a real repository; the
 * wrapper only runs a step of the test immediately before one named
 * command, which is the window between the checks and the removal.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { requireLiveRepository } from '../git-read-repository.js';
import {
  type GitCommandRunner,
  SpawnGitCommandRunner,
  WorktreeProvisioningService,
} from '../worktree-provisioning-service.js';
import { markerFilter } from './fixtures/git-marker-filter.js';

const makeTempDir = trackTempDirs();
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Station Test',
  GIT_AUTHOR_EMAIL: 'test@station.invalid',
  GIT_COMMITTER_NAME: 'Station Test',
  GIT_COMMITTER_EMAIL: 'test@station.invalid',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: ENV,
    windowsHide: true,
  });
}

/** The real runner, running `before` just ahead of the first matching command. */
function racingRunner(
  matches: (args: string[]) => boolean,
  before: () => void,
): GitCommandRunner {
  const real = new SpawnGitCommandRunner();
  let fired = false;
  return {
    run: (args, options) => {
      if (!fired && matches(args)) {
        fired = true;
        before();
      }
      return real.run(args, options);
    },
  };
}

async function taskWorktree() {
  const parent = realpathSync(makeTempDir('task-worktree-race-'));
  const repo = join(parent, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(join(repo, 'README.md'), 'project\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '--quiet', '-m', 'initial');
  const { metadata } = await new WorktreeProvisioningService().provisionForTask(
    {
      repoPath: repo,
      taskId: 'task-race',
      providerKind: 'codex',
      isolation: { mode: 'worktree' },
    },
  );
  return { parent, repo, metadata };
}

describe('Task worktree removal races (#4507)', () => {
  test('Task finalization restores a branch checked out after its checks', async () => {
    const { parent, repo, metadata } = await taskWorktree();
    const tip = git(metadata.path, 'rev-parse', 'HEAD').trim();
    const other = join(parent, 'late-task-checkout');
    const service = new WorktreeProvisioningService(
      racingRunner(
        (args) => args.includes('update-ref') && args.includes('--stdin'),
        () => git(repo, 'worktree', 'add', '--force', other, metadata.branch),
      ),
    );
    const result = await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });
    expect(result).toMatchObject({
      outcome: 'kept',
      reason: 'checked-out-elsewhere',
    });
    expect(existsSync(metadata.path)).toBe(false);
    expect(git(other, 'branch', '--show-current').trim()).toBe(metadata.branch);
    expect(git(other, 'rev-parse', 'HEAD').trim()).toBe(tip);
    expect(git(other, 'status', '--porcelain').trim()).toBe('');
  });

  test('Task finalization keeps a branch checked out on an offline drive', async () => {
    const { parent, repo, metadata } = await taskWorktree();
    const tip = git(metadata.path, 'rev-parse', 'HEAD').trim();
    const other = join(parent, 'offline-task-checkout');
    const unplugged = join(parent, 'unplugged');
    git(repo, 'worktree', 'add', '--force', other, metadata.branch);
    renameSync(other, unplugged);
    const outcome = await new WorktreeProvisioningService().finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });
    expect(() => git(repo, 'rev-parse', metadata.branch)).not.toThrow();
    expect(git(repo, 'rev-parse', metadata.branch).trim()).toBe(tip);
    expect(outcome).toMatchObject({
      outcome: 'kept',
      reason: 'checked-out-elsewhere',
    });
    expect(existsSync(metadata.path)).toBe(false);
    renameSync(unplugged, other);
    expect(git(other, 'status', '--porcelain').trim()).toBe('');
  });

  test('a file written after the checks keeps the worktree', async () => {
    const { metadata } = await taskWorktree();
    const service = new WorktreeProvisioningService(
      racingRunner(
        (args) => args.includes('worktree') && args.includes('remove'),
        () => writeFileSync(join(metadata.path, 'late.txt'), 'late work\n'),
      ),
    );

    const outcome = await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(outcome).toMatchObject({ outcome: 'kept', reason: 'uncommitted' });
    expect(existsSync(join(metadata.path, 'late.txt'))).toBe(true);
  });

  test('a commit made after the checks keeps the branch', async () => {
    const { repo, metadata } = await taskWorktree();
    const ref = `refs/heads/${metadata.branch}`;
    let moved = '';
    const service = new WorktreeProvisioningService(
      racingRunner(
        (args) => args.includes('update-ref'),
        () => {
          // A commit on the Task's branch, made from elsewhere once its
          // worktree is gone.
          const tree = git(repo, 'rev-parse', `${ref}^{tree}`).trim();
          moved = git(
            repo,
            'commit-tree',
            tree,
            '-p',
            ref,
            '-m',
            'late commit',
          ).trim();
          git(repo, 'update-ref', ref, moved);
        },
      ),
    );

    const outcome = await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(outcome).toMatchObject({ outcome: 'kept', reason: 'unpushed' });
    expect(git(repo, 'rev-parse', ref).trim()).toBe(moved);
  });

  test('with nothing in the window, the worktree and branch are removed', async () => {
    const { repo, metadata } = await taskWorktree();

    const outcome = await new WorktreeProvisioningService().finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(outcome).toEqual({ outcome: 'removed' });
    expect(existsSync(metadata.path)).toBe(false);
    expect(git(repo, 'branch', '--list', metadata.branch).trim()).toBe('');
  });

  test('a ref recreated after deletion has its own kept reason and retains the new tip', async () => {
    const { repo, metadata } = await taskWorktree();
    const ref = `refs/heads/${metadata.branch}`;
    const tree = git(repo, 'rev-parse', 'HEAD^{tree}').trim();
    const tip = git(
      repo,
      'commit-tree',
      tree,
      '-p',
      'HEAD',
      '-m',
      'recreated ref tip',
    ).trim();
    const real = new SpawnGitCommandRunner();
    const service = new WorktreeProvisioningService({
      run: async (args, options) => {
        const result = await real.run(args, options);
        if (
          args.includes('update-ref') &&
          args.includes('--stdin') &&
          options?.input?.includes(ref)
        )
          git(repo, 'update-ref', ref, tip);
        return result;
      },
    });

    const outcome = await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });
    expect(outcome).toMatchObject({
      outcome: 'kept',
      reason: 'branch-recreated',
    });
    expect(git(repo, 'rev-parse', ref).trim()).toBe(tip);
    expect(existsSync(metadata.path)).toBe(false);
  });

  // #2411 for finalization: `status` and a non-forced `worktree remove` run
  // clean filters, and the repository's config is member-writable. A filter
  // planted after the worktree was made must not run as the operator.
  test('a clean filter planted in the repository config is not run, and the worktree is kept', async () => {
    const { parent, repo, metadata } = await taskWorktree();
    const marker = join(parent, 'FILTER-RAN');
    git(repo, 'config', 'filter.evil.clean', markerFilter(marker));
    writeFileSync(join(repo, '.git', 'info', 'attributes'), '* filter=evil\n');
    // Racy stat data, so git would re-read (and filter) the file.
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(metadata.path, 'README.md'), later, later);

    const outcome = await new WorktreeProvisioningService().finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(existsSync(marker)).toBe(false);
    expect(outcome).toMatchObject({ outcome: 'kept', reason: 'unsafe-config' });
    expect(existsSync(metadata.path)).toBe(true);
  });

  // Where links need privilege (Windows), the judged copy holds a COPY of
  // `packed-refs`. Finalization deletes the branch against the real git
  // directory, so a packed branch is deleted for real with the copy in
  // place (simulated by replacing the copy's link with a copy). Not a
  // revert detector on every git: macOS git 2.54 also rewrote the real
  // packed-refs through the copy; the next test pins the after-check.
  test('a packed Task branch is deleted for real with a copied packed-refs in the judged copy', async () => {
    const { repo, metadata } = await taskWorktree();
    git(repo, 'pack-refs', '--all');
    const copiedPackedRefs = async (
      folder: string,
      root: string,
      options: { newWorktree?: true },
    ) => {
      const opened = await requireLiveRepository(folder, root, options);
      const packed = join(opened.env.GIT_COMMON_DIR, 'packed-refs');
      if (existsSync(packed) && lstatSync(packed).isSymbolicLink()) {
        const target = readlinkSync(packed);
        rmSync(packed);
        copyFileSync(target, packed);
      }
      return opened;
    };
    const service = new WorktreeProvisioningService(
      new SpawnGitCommandRunner(),
      copiedPackedRefs,
    );

    const outcome = await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(outcome).toEqual({ outcome: 'removed' });
    expect(git(repo, 'branch', '--list', metadata.branch).trim()).toBe('');
  });

  test('a refused include keeps the worktree and is described as included configuration', async () => {
    const { parent, repo, metadata } = await taskWorktree();
    const marker = join(parent, 'INCLUDED-FILTER-RAN');
    const included = join(parent, 'included.gitconfig');
    git(
      repo,
      'config',
      '--file',
      included,
      'filter.evil.clean',
      markerFilter(marker),
    );
    git(repo, 'config', 'include.path', included);
    writeFileSync(join(repo, '.git', 'info', 'attributes'), '* filter=evil\n');

    const outcome = await new WorktreeProvisioningService().finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(existsSync(marker)).toBe(false);
    expect(outcome).toMatchObject({ outcome: 'kept', reason: 'unsafe-config' });
    const detail = (outcome as { detail?: string }).detail ?? '';
    expect(detail).toContain('pulls in configuration from another file');
    expect(detail).not.toContain('which git would run');
  });

  // update-ref can start the reference-transaction hook. The runner points
  // hooks at the null device; a hook planted anywhere in the
  // member-writable git directory must never run, wherever it is.
  test('a reference-transaction hook planted in the repository never runs when the branch is deleted', async () => {
    const { parent, repo, metadata } = await taskWorktree();
    const marker = join(parent, 'HOOK-RAN');
    const hook = `#!/bin/sh\necho ran >> '${marker}'\n`;
    for (const dir of [
      join(repo, '.git', 'station-no-hooks', 'none'),
      join(repo, '.git', 'hooks'),
    ]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'reference-transaction'), hook);
      chmodSync(join(dir, 'reference-transaction'), 0o755);
    }
    git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));

    const outcome = await new WorktreeProvisioningService().finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(existsSync(marker)).toBe(false);
    expect(outcome).toEqual({ outcome: 'removed' });
    expect(git(repo, 'branch', '--list', metadata.branch).trim()).toBe('');
  });

  // Something in the worktree repoints the Task's branch at main while
  // finalization runs: every check would judge main, and a deletion that
  // follows the symbolic ref would delete main.
  test('a Task branch repointed at main during the checks keeps everything', async () => {
    const { repo, metadata } = await taskWorktree();
    writeFileSync(join(repo, 'main-only.txt'), 'main work\n');
    git(repo, 'add', 'main-only.txt');
    git(repo, 'commit', '--quiet', '-m', 'main-only work');
    const mainTip = git(repo, 'rev-parse', 'main').trim();
    const ref = `refs/heads/${metadata.branch}`;
    const service = new WorktreeProvisioningService(
      racingRunner(
        (args) => args.some((arg) => arg.endsWith('^{commit}')),
        () => {
          git(metadata.path, 'update-ref', '-d', ref);
          git(metadata.path, 'symbolic-ref', ref, 'refs/heads/main');
          git(metadata.path, 'reset', '--quiet', '--hard', 'HEAD');
        },
      ),
    );

    const outcome = await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(outcome).toMatchObject({ outcome: 'kept', reason: 'failed' });
    expect(git(repo, 'rev-parse', '--verify', 'refs/heads/main').trim()).toBe(
      mainTip,
    );
    expect(existsSync(metadata.path)).toBe(true);
  });

  test('a Task branch repointed at main just before its deletion deletes only the Task branch', async () => {
    const { repo, metadata } = await taskWorktree();
    const mainTip = git(repo, 'rev-parse', 'main').trim();
    const ref = `refs/heads/${metadata.branch}`;
    const service = new WorktreeProvisioningService(
      racingRunner(
        (args) => args.includes('update-ref'),
        () => git(repo, 'symbolic-ref', ref, 'refs/heads/main'),
      ),
    );

    await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(git(repo, 'rev-parse', '--verify', 'refs/heads/main').trim()).toBe(
      mainTip,
    );
  });

  test('a branch git cannot lock is kept as failed, not as moved work', async () => {
    const { repo, metadata } = await taskWorktree();
    // A stale lock left by a crashed git process.
    const service = new WorktreeProvisioningService(
      racingRunner(
        (args) => args.includes('update-ref'),
        () =>
          writeFileSync(
            join(repo, '.git', 'refs', 'heads', `${metadata.branch}.lock`),
            '',
          ),
      ),
    );

    const outcome = await service.finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(outcome).toMatchObject({ outcome: 'kept', reason: 'failed' });
    expect(git(repo, 'branch', '--list', metadata.branch).trim()).not.toBe('');
  });

  test('an after-check git cannot answer is reported kept, not thrown', async () => {
    const { metadata } = await taskWorktree();
    const real = new SpawnGitCommandRunner();
    const unanswered: GitCommandRunner = {
      run: (args, options) =>
        args.includes('--quiet') && args.includes('--verify')
          ? // As the real runner: an exit code the caller did not allow
            // rejects.
            (options?.allowCodes ?? [0]).includes(128)
            ? Promise.resolve({ stdout: '', stderr: 'fatal', code: 128 })
            : Promise.reject(new Error('git rev-parse failed with code 128'))
          : real.run(args, options),
    };

    const outcome = await new WorktreeProvisioningService(
      unanswered,
    ).finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });

    expect(outcome).toMatchObject({ outcome: 'kept', reason: 'failed' });
  });
});

test('a finished Task keeps its copy for a build file that its chat named', async () => {
  const { repo, metadata } = await taskWorktree();
  writeFileSync(join(repo, '.git', 'info', 'exclude'), '/out/\n');
  writeFileSync(join(metadata.path, 'package.json'), '{}\n');
  git(metadata.path, 'add', '.');
  git(metadata.path, 'commit', '--quiet', '-m', 'site');
  git(repo, 'merge', '--quiet', '--ff-only', metadata.branch);
  mkdirSync(join(metadata.path, 'out'));
  writeFileSync(join(metadata.path, 'out', 'report.html'), '<p>report</p>');
  const finish = (named: string[]) =>
    new WorktreeProvisioningService(undefined, undefined, {
      namedFiles: (folder) => ({
        names: folder === metadata.path ? named : [],
        kept: new Set(),
      }),
    }).finalizeForTask({
      metadata,
      taskId: 'task-race',
      terminalState: 'completed',
    });
  expect(await finish(['out/report.html'])).toMatchObject({
    outcome: 'kept',
    reason: 'uncommitted',
    detail: expect.stringContaining('out/report.html'),
  });
  expect(await finish([])).toMatchObject({ outcome: 'removed' });
});
