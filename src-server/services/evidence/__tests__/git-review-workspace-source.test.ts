import { execFileSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execGit } from '../../../utils/git-exec.js';
import {
  GitReviewWorkspaceSource,
  inspectGitReviewRange,
} from '../git-review-workspace-source.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function repository() {
  const root = await mkdtemp(join(tmpdir(), 'station-review-git-'));
  roots.push(root);
  await execGit(['-C', root, 'init', '--initial-branch=main']);
  await execGit(['-C', root, 'config', 'user.name', 'Station Test']);
  await execGit([
    '-C',
    root,
    'config',
    'user.email',
    'station@example.invalid',
  ]);
  await writeFile(join(root, 'module.ts'), 'export const value = 1;\n', 'utf8');
  await execGit(['-C', root, 'add', 'module.ts']);
  await execGit(['-C', root, 'commit', '-m', 'base']);
  const base = (await execGit(['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
  await writeFile(join(root, 'module.ts'), 'export const value = 2;\n', 'utf8');
  await execGit(['-C', root, 'commit', '-am', 'head']);
  const head = (await execGit(['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
  return { root, base, head };
}

describe('GitReviewWorkspaceSource', () => {
  it('materializes the exact detached head outside the live project and removes it', async () => {
    const repo = await repository();
    const coordination = join(
      repo.root,
      '..',
      `review-coordination-${Date.now()}`,
    );
    roots.push(coordination);
    const source = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      coordination,
    );
    const workspace = await source.open({
      kind: 'git-range',
      projectSlug: 'station',
      baseRevision: repo.base,
      headRevision: repo.head,
    });

    expect(workspace.root).not.toBe(repo.root);
    expect(await readFile(join(workspace.root, 'module.ts'), 'utf8')).toContain(
      'value = 2',
    );
    expect(workspace.target).toMatchObject({
      baseSha: repo.base,
      headSha: repo.head,
    });
    expect(workspace.target.diffSha256).toMatch(/^[0-9a-f]{64}$/);
    await expect(
      workspace.validateLocation({ file: 'module.ts', line: 1 }),
    ).resolves.toBeUndefined();
    await expect(
      workspace.validateLocation({ file: 'module.ts', line: 3 }),
    ).rejects.toThrow('line is absent');

    const path = workspace.root;
    await workspace.close();
    await expect(
      readFile(join(path, 'module.ts'), 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    });
  }, 15_000);

  it.each(['locked', 'uncommitted'] as const)(
    'keeps the review folder and Git record when close is refused (%s)',
    async (state) => {
      const repo = await repository();
      const coordination = join(repo.root, '..', `review-close-${Date.now()}`);
      roots.push(coordination);
      const source = new GitReviewWorkspaceSource(
        { workspace: () => repo.root },
        coordination,
      );
      const workspace = await source.open({
        kind: 'git-range',
        projectSlug: 'station',
        baseRevision: repo.base,
        headRevision: repo.head,
      });
      const uncommitted = join(workspace.root, 'local-notes.txt');
      if (state === 'locked')
        await execGit([
          '-C',
          repo.root,
          'worktree',
          'lock',
          '--reason',
          'In use',
          workspace.root,
        ]);
      else await writeFile(uncommitted, 'notes to keep\n');
      const before = (
        await execGit([
          '-C',
          repo.root,
          'worktree',
          'list',
          '--porcelain',
          '-z',
        ])
      ).stdout;
      await expect(workspace.close()).rejects.toThrow(
        /locked|modified or untracked/,
      );
      await expect(
        readFile(join(workspace.root, 'module.ts'), 'utf8'),
      ).resolves.toContain('value = 2');
      if (state === 'uncommitted')
        await expect(readFile(uncommitted, 'utf8')).resolves.toBe(
          'notes to keep\n',
        );
      expect(
        (
          await execGit([
            '-C',
            repo.root,
            'worktree',
            'list',
            '--porcelain',
            '-z',
          ])
        ).stdout,
      ).toBe(before);
    },
    15_000,
  );

  it('preserves a submodule branch when the review folder is already missing', async () => {
    const repo = await repository();
    const submodule = await repository();
    const coordination = join(
      repo.root,
      '..',
      `review-submodule-${Date.now()}`,
    );
    roots.push(coordination);
    const git = (path: string, ...args: string[]) =>
      execFileSync('git', ['-C', path, ...args], {
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
    git(
      repo.root,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      submodule.root,
      'dependency',
    );
    git(repo.root, 'commit', '-m', 'add dependency');
    const source = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      coordination,
    );
    const workspace = await source.open({
      kind: 'git-range',
      projectSlug: 'station',
      baseRevision: repo.base,
      headRevision: git(repo.root, 'rev-parse', 'HEAD'),
    });
    git(
      workspace.root,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'update',
      '--init',
    );
    const path = join(workspace.root, 'dependency');
    git(path, 'branch', 'keepme');
    const head = git(path, 'rev-parse', 'keepme');
    const gitDir = git(path, 'rev-parse', '--absolute-git-dir');
    await rm(workspace.root, { recursive: true });
    await expect(workspace.close()).rejects.toThrow(
      'Git keeps submodule repositories',
    );
    expect(
      git(
        repo.root,
        '--git-dir',
        gitDir,
        '--work-tree',
        repo.root,
        'rev-parse',
        'refs/heads/keepme',
      ),
    ).toBe(head);
  }, 15_000);

  it.skipIf(process.platform === 'win32')(
    'leaves an independently occupied path when Git refuses the review checkout',
    async () => {
      const repo = await repository();
      const coordination = join(
        repo.root,
        '..',
        `review-collision-${Date.now()}`,
      );
      const bin = join(repo.root, '..', `review-git-bin-${Date.now()}`);
      roots.push(coordination, bin);
      await mkdir(bin);
      const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], {
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
      await writeFile(
        join(bin, 'git'),
        `#!/bin/sh
case " $* " in
  *" worktree add --detach "*)
    (
      while [ "$1" != "--detach" ]; do shift; done
      case "$2" in
        "$STATION_TEST_REVIEW_BASE"/review-*)
          mkdir "$2" && printf 'keep this folder' > "$2/sentinel.txt" &&
            printf '%s' "$2" > "$STATION_TEST_REVIEW_PATH" ;;
        *) exit 70 ;;
      esac
    ) || exit "$?"
    ;;
esac
exec "$STATION_TEST_REVIEW_GIT" "$@"
`,
        { mode: 0o755 },
      );
      const marker = join(bin, 'created-path');
      vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
      vi.stubEnv('STATION_TEST_REVIEW_GIT', realGit);
      vi.stubEnv(
        'STATION_TEST_REVIEW_BASE',
        await realpath(join(repo.root, '..')).then((path) =>
          join(path, basename(coordination)),
        ),
      );
      vi.stubEnv('STATION_TEST_REVIEW_PATH', marker);
      const source = new GitReviewWorkspaceSource(
        { workspace: () => repo.root },
        coordination,
        { maxWorkspaces: 1 },
      );
      try {
        const target = {
          kind: 'git-range' as const,
          projectSlug: 'station',
          baseRevision: repo.base,
          headRevision: repo.head,
        };
        await expect(source.open(target)).rejects.toThrow(
          /already exists|not an empty directory/,
        );
        const path = await readFile(marker, 'utf8');
        const capacity = source.open(target);
        await expect(capacity).rejects.toThrow(path);
        await expect(capacity).rejects.toThrow(
          'Git did not finish creating the review worktree.',
        );
        await expect(
          readFile(join(path, 'sentinel.txt'), 'utf8'),
        ).resolves.toBe('keep this folder');
      } finally {
        vi.unstubAllEnvs();
      }
    },
    15_000,
  );

  it('refuses an empty range before provisioning a reviewer workspace', async () => {
    const repo = await repository();
    const source = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      join(repo.root, '..', `review-empty-${Date.now()}`),
    );
    await expect(
      source.open({
        kind: 'git-range',
        projectSlug: 'station',
        baseRevision: repo.head,
        headRevision: repo.head,
      }),
    ).rejects.toThrow('no revision change');
  }, 15_000);

  it('counts an open review toward capacity and ignores its stale closed record', async () => {
    const repo = await repository();
    const coordination = join(repo.root, '..', `review-capacity-${Date.now()}`);
    roots.push(coordination);
    const source = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      coordination,
      { maxWorkspaces: 1 },
    );
    const target = {
      kind: 'git-range' as const,
      projectSlug: 'station',
      baseRevision: repo.base,
      headRevision: repo.head,
    };
    const active = await source.open(target);
    const sibling = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      coordination,
      { maxWorkspaces: 1 },
    );
    try {
      const ledger = join(coordination, '.closed-review-worktrees.json');
      const repoRoot = await realpath(repo.root);
      const gitDir = (
        await execGit(['-C', active.root, 'rev-parse', '--absolute-git-dir'])
      ).stdout.trim();
      const info = await lstat(gitDir, { bigint: true });
      await writeFile(
        ledger,
        JSON.stringify({
          [basename(active.root)]: {
            configuredWorkspace: repo.root,
            repoRoot,
            commonDir: join(repoRoot, '.git'),
            gitDir,
            recordStamp: `${info.dev}:${info.ino}:${info.birthtimeNs}`,
            head: repo.head,
            reason: 'Stale closed record.',
          },
        }),
      );

      const capacity = sibling.open(target);
      await expect(capacity).rejects.toThrow(
        'A review is running in this worktree.',
      );
      await expect(capacity).rejects.toThrow(active.root);
      await expect(capacity).rejects.not.toThrow('Stale closed record.');
      await expect(
        readFile(join(active.root, 'module.ts'), 'utf8'),
      ).resolves.toBe('export const value = 2;\n');
    } finally {
      await active.close();
    }
    const next = await sibling.open(target);
    try {
      expect(next.target.headSha).toBe(repo.head);
      expect(next.root).not.toBe(active.root);
    } finally {
      await next.close();
    }
  }, 20_000);

  it.each([
    'replaced checkout',
    'edited head',
    'corrupt ledger',
    'oversized ledger',
  ] as const)(
    'keeps a closed review on capacity retry after a %s',
    async (change) => {
      const repo = await repository();
      const coordination = join(
        repo.root,
        '..',
        `review-retry-check-${Date.now()}`,
      );
      roots.push(coordination);
      const source = new GitReviewWorkspaceSource(
        { workspace: () => repo.root },
        coordination,
        { maxWorkspaces: 1 },
      );
      const target = {
        kind: 'git-range' as const,
        projectSlug: 'station',
        baseRevision: repo.base,
        headRevision: repo.head,
      };
      const review = await source.open(target);
      const note = join(review.root, 'local-notes.txt');
      await writeFile(note, 'my notes');
      await expect(review.close()).rejects.toThrow(
        'Git kept the review worktree.',
      );
      await rm(note);
      const ledger = join(coordination, '.closed-review-worktrees.json');
      const original = await readFile(ledger, 'utf8');
      const records = JSON.parse(original) as Record<string, { head: string }>;
      let unreadable: string | undefined;
      if (change === 'replaced checkout') {
        await execGit(['-C', repo.root, 'worktree', 'remove', review.root]);
        await execGit([
          '-C',
          repo.root,
          'worktree',
          'add',
          '--detach',
          review.root,
          repo.head,
        ]);
      } else if (change === 'edited head') {
        records[basename(review.root)].head = repo.base;
        await writeFile(ledger, JSON.stringify(records));
      } else {
        unreadable =
          change === 'corrupt ledger'
            ? '{ malformed'
            : ' '.repeat(2 * 1024 * 1024 + 1);
        await writeFile(ledger, unreadable);
        await writeFile(`${ledger}.previous`, original);
      }

      const failure = await source.open(target).then(
        async (opened) => {
          await opened.close();
          return undefined;
        },
        (error: unknown) => error,
      );
      await expect(
        readFile(join(review.root, 'module.ts'), 'utf8'),
      ).resolves.toContain('value = 2');
      expect(failure).toMatchObject({
        name: 'ReviewWorkspaceCapacityError',
        message: expect.stringContaining(review.root),
      });
      if (unreadable !== undefined) {
        expect(failure).toMatchObject({
          message: expect.stringContaining(
            'saved unreadable review worktree records under timestamped names',
          ),
        });
        const archives = (await readdir(coordination)).filter((name) =>
          name.startsWith('.closed-review-worktrees.json.unreadable-'),
        );
        const archived = await Promise.all(
          archives.map((name) => readFile(join(coordination, name), 'utf8')),
        );
        expect(archived).toEqual(
          expect.arrayContaining([original, unreadable]),
        );
      } else {
        expect(failure).toMatchObject({
          message: expect.stringContaining('The review worktree changed.'),
        });
      }
    },
    20_000,
  );

  it('retries eight closed review worktrees after their local edits are removed', async () => {
    const repo = await repository();
    const coordination = join(repo.root, '..', `review-retry-${Date.now()}`);
    roots.push(coordination);
    const source = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      coordination,
    );
    const target = {
      kind: 'git-range' as const,
      projectSlug: 'station',
      baseRevision: repo.base,
      headRevision: repo.head,
    };
    const leftovers: string[] = [];
    for (let index = 0; index < 8; index++) {
      const workspace = await source.open(target);
      leftovers.push(workspace.root);
      await writeFile(
        join(workspace.root, 'local-notes.txt'),
        'Keep these edits',
      );
      const failure = workspace.close();
      await expect(failure).rejects.toThrow(workspace.root);
      await expect(failure).rejects.toThrow(/modified or untracked/i);
    }
    const capacity = source.open(target);
    await expect(capacity).rejects.toThrow(leftovers[0]);
    await expect(capacity).rejects.toThrow(leftovers[7]);
    await expect(capacity).rejects.toThrow(/modified or untracked/i);
    for (const path of leftovers) {
      expect(await readFile(join(path, 'local-notes.txt'), 'utf8')).toBe(
        'Keep these edits',
      );
      await rm(join(path, 'local-notes.txt'));
    }
    const restarted = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      coordination,
    );
    const ninth = await restarted.open(target);
    const listed = (
      await execGit(['-C', repo.root, 'worktree', 'list', '--porcelain'])
    ).stdout;
    for (const path of leftovers) {
      expect(listed).not.toContain(path);
      await expect(readFile(join(path, 'module.ts'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    }
    expect(listed).toContain(ninth.root);
    await ninth.close();
  }, 60_000);

  it('refuses a committed symlink finding instead of reading outside the Git head', async () => {
    const repo = await repository();
    const outside = join(repo.root, '..', `review-outside-${Date.now()}.ts`);
    roots.push(outside);
    await writeFile(outside, 'outside\nsecret\n', 'utf8');
    await symlink(outside, join(repo.root, 'linked.ts'));
    await execGit(['-C', repo.root, 'add', 'linked.ts']);
    await execGit(['-C', repo.root, 'commit', '-m', 'add symlink']);
    const head = (
      await execGit(['-C', repo.root, 'rev-parse', 'HEAD'])
    ).stdout.trim();
    const coordination = join(repo.root, '..', `review-link-${Date.now()}`);
    roots.push(coordination);
    const source = new GitReviewWorkspaceSource(
      { workspace: () => repo.root },
      coordination,
    );
    const workspace = await source.open({
      kind: 'git-range',
      projectSlug: 'station',
      baseRevision: repo.head,
      headRevision: head,
    });

    await expect(
      workspace.validateLocation({ file: 'linked.ts', line: 1 }),
    ).rejects.toThrow('absent from the reviewed head');
    await workspace.close();
  }, 15_000);

  it('preserves NUL name-status rename sides under the same frozen range', async () => {
    const repo = await repository();
    await mkdir(join(repo.root, 'src'));
    await writeFile(join(repo.root, 'src', 'old name.ts'), 'export {}\n');
    await execGit(['-C', repo.root, 'add', 'src/old name.ts']);
    await execGit(['-C', repo.root, 'commit', '-m', 'add old path']);
    const base = (
      await execGit(['-C', repo.root, 'rev-parse', 'HEAD'])
    ).stdout.trim();
    await execGit([
      '-C',
      repo.root,
      'mv',
      'src/old name.ts',
      'src/new\tname.ts',
    ]);
    await execGit(['-C', repo.root, 'commit', '-m', 'rename path']);
    const head = (
      await execGit(['-C', repo.root, 'rev-parse', 'HEAD'])
    ).stdout.trim();

    const inspection = await inspectGitReviewRange(repo.root, {
      kind: 'git-range',
      projectSlug: 'station',
      baseRevision: base,
      headRevision: head,
    });
    expect(inspection.target).toMatchObject({ baseSha: base, headSha: head });
    expect(inspection.changes).toEqual([
      {
        status: expect.stringMatching(/^R/),
        oldPath: 'src/old name.ts',
        newPath: 'src/new\tname.ts',
      },
    ]);
  }, 15_000);
});
