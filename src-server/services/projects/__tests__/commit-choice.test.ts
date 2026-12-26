import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { commitRepository, readCommitFiles } from '../coding-git-actions.js';

const temp = trackTempDirs();
const posix = process.platform !== 'win32';

function repository({ author = true, commit = true } = {}) {
  const root = realpathSync(temp('station-commit-choice-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, 'no-global-config'),
        GIT_CONFIG_NOSYSTEM: '1',
      },
    });
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  if (author) {
    git('config', 'user.name', 'Sam');
    git('config', 'user.email', 'sam@example.test');
  }
  const write = (path: string, text: string) =>
    writeFileSync(join(root, path), text);
  if (commit) {
    for (const path of ['staged.ts', 'edited.ts', 'deleted.ts', 'both.ts'])
      write(path, 'one\n');
    git('add', '-A');
    git('commit', '-qm', 'start');
  }
  const list = () => readCommitFiles(root, async (args) => git(...args));
  const save = async (
    paths: string[],
    revision?: string,
    message = 'Chosen files',
  ) =>
    commitRepository(
      root,
      message,
      { paths, revision: revision ?? (await list()).revision },
      { projectRoot: root },
    );
  const recorded = () =>
    git('show', '--name-status', '--format=', 'HEAD')
      .trim()
      .split('\n')
      .map((line) => line.replace('\t', ' '));
  return { root, git, write, list, save, recorded };
}

/** A staged edit and deletion, an edit, a half-staged file and a new one. */
function mixed() {
  const repo = repository();
  repo.write('staged.ts', 'staged earlier\n');
  repo.git('add', 'staged.ts');
  repo.git('rm', '-q', 'deleted.ts');
  repo.write('edited.ts', 'edited\n');
  repo.write('both.ts', 'staged part\n');
  repo.git('add', 'both.ts');
  repo.write('both.ts', 'later part\n');
  repo.write('new.md', 'new\n');
  return repo;
}

describe('choosing what to commit', () => {
  it('lists staged and unstaged files as they would be committed', async () => {
    const { files } = await mixed().list();
    expect(files).toEqual([
      { path: 'both.ts', change: 'changed', staged: true },
      { path: 'deleted.ts', change: 'deleted', staged: true },
      { path: 'edited.ts', change: 'changed', staged: false },
      { path: 'new.md', change: 'new', staged: false },
      { path: 'staged.ts', change: 'changed', staged: true },
    ]);
  });

  it('refuses in another copy that holds the very same change', async () => {
    const shown = repository();
    const other = join(realpathSync(temp('station-commit-copy-')), 'copy');
    shown.git('worktree', 'add', '-q', '-b', 'copy', other);
    // A deleted file leaves nothing on the disk that could tell them apart.
    unlinkSync(join(shown.root, 'deleted.ts'));
    unlinkSync(join(other, 'deleted.ts'));
    const { revision, files } = await shown.list();
    expect(files).toEqual([
      { path: 'deleted.ts', change: 'deleted', staged: false },
    ]);
    expect(
      await commitRepository(
        other,
        'Meant for the other folder',
        { paths: ['deleted.ts'], revision },
        { projectRoot: other },
      ),
    ).toMatchObject({ ok: false, refusal: { code: 'changes-moved' } });
    expect(await shown.save(['deleted.ts'], revision)).toMatchObject({
      ok: true,
    });
  });

  it('commits everything that was listed when everything is chosen', async () => {
    const repo = mixed();
    const { files } = await repo.list();
    expect(await repo.save(files.map(({ path }) => path))).toMatchObject({
      ok: true,
      value: { changedByHook: [] },
    });
    expect(repo.recorded()).toEqual([
      'M both.ts',
      'D deleted.ts',
      'M edited.ts',
      'A new.md',
      'M staged.ts',
    ]);
    expect(repo.git('show', 'HEAD:both.ts')).toBe('later part\n');
    expect(repo.git('status', '--short')).toBe('');
  });

  it('commits only the chosen files and leaves the others exactly as they were', async () => {
    const repo = mixed();
    expect((await repo.save(['edited.ts', 'new.md'])).ok).toBe(true);
    expect(repo.recorded()).toEqual(['M edited.ts', 'A new.md']);
    // Still staged, still half staged, still deleted.
    expect(repo.git('status', '--short')).toBe(
      'MM both.ts\nD  deleted.ts\nM  staged.ts\n',
    );
    expect(repo.git('show', ':both.ts')).toBe('staged part\n');
  });

  it('commits a chosen staged file with what the folder holds now', async () => {
    const repo = mixed();
    expect((await repo.save(['both.ts', 'deleted.ts'])).ok).toBe(true);
    expect(repo.recorded()).toEqual(['M both.ts', 'D deleted.ts']);
    expect(repo.git('show', 'HEAD:both.ts')).toBe('later part\n');
    expect(repo.git('status', '--short')).toBe(
      ' M edited.ts\nM  staged.ts\n?? new.md\n',
    );
  });

  it.each([
    [
      'an edit that keeps the same status',
      (r: ReturnType<typeof mixed>) => r.write('edited.ts', 'edited after\n'),
    ],
    [
      'a new file',
      (r: ReturnType<typeof mixed>) => r.write('late.ts', 'late\n'),
    ],
    [
      'a file put back',
      (r: ReturnType<typeof mixed>) => r.write('edited.ts', 'one\n'),
    ],
    [
      'another commit',
      (r: ReturnType<typeof mixed>) =>
        r.git('commit', '-qm', 'from a terminal'),
    ],
  ])('refuses after %s, and commits nothing', async (_, change) => {
    const repo = mixed();
    const { revision } = await repo.list();
    change(repo);
    const before = [
      repo.git('rev-parse', 'HEAD'),
      repo.git('status', '--short'),
    ];
    expect(await repo.save(['edited.ts'], revision)).toEqual({
      ok: false,
      refusal: { code: 'changes-moved' },
    });
    expect([
      repo.git('rev-parse', 'HEAD'),
      repo.git('status', '--short'),
    ]).toEqual(before);
  });

  it('refuses a file that was never in the list', async () => {
    const repo = mixed();
    expect(await repo.save(['edited.ts', '../outside.ts'])).toEqual({
      ok: false,
      refusal: { code: 'changes-moved' },
    });
  });

  it.runIf(posix)(
    'refuses an edit made while git was reading the files',
    async () => {
      const repo = mixed();
      const { revision } = await repo.list();
      const root = repo.root;
      // Git runs this once it has read the files and written the index.
      mkdirSync(join(root, '.git/hooks'), { recursive: true });
      writeFileSync(
        join(root, '.git/hooks/post-index-change'),
        `#!/bin/sh\necho swapped > "${root}/edited.ts"\n`,
      );
      chmodSync(join(root, '.git/hooks/post-index-change'), 0o755);
      const head = repo.git('rev-parse', 'HEAD');
      const outcome = await repo.save(['edited.ts'], revision);
      expect(outcome).toEqual({
        ok: false,
        refusal: { code: 'changes-moved' },
      });
      expect(repo.git('rev-parse', 'HEAD')).toBe(head);
    },
  );

  it.runIf(posix)(
    'runs the hooks, reports what they changed, and leaves a clean tree',
    async () => {
      const repo = mixed();
      writeFileSync(
        join(repo.root, '.git/hooks/pre-commit'),
        '#!/bin/sh\necho formatted > edited.ts\ngit add edited.ts\n',
      );
      chmodSync(join(repo.root, '.git/hooks/pre-commit'), 0o755);
      const outcome = await repo.save(['edited.ts', 'new.md']);
      expect(outcome).toMatchObject({
        ok: true,
        value: { changedByHook: ['edited.ts'] },
      });
      expect(repo.git('show', 'HEAD:edited.ts')).toBe('formatted\n');
      expect(repo.git('status', '--short')).toBe(
        'MM both.ts\nD  deleted.ts\nM  staged.ts\n',
      );
    },
  );

  it.runIf(posix)(
    'a hook that refuses leaves the staging area untouched',
    async () => {
      const repo = mixed();
      writeFileSync(
        join(repo.root, '.git/hooks/pre-commit'),
        '#!/bin/sh\necho no tests >&2\nexit 1\n',
      );
      chmodSync(join(repo.root, '.git/hooks/pre-commit'), 0o755);
      const before = repo.git('status', '--short');
      await expect(repo.save(['new.md'])).rejects.toThrow('no tests');
      expect(repo.git('status', '--short')).toBe(before);
    },
  );

  it('makes the first commit of a repository', async () => {
    const repo = repository({ commit: false });
    repo.write('a.ts', 'a\n');
    repo.write('b.ts', 'b\n');
    expect((await repo.save(['a.ts'])).ok).toBe(true);
    expect(repo.recorded()).toEqual(['A a.ts']);
    expect(repo.git('status', '--short')).toBe('?? b.ts\n');
  });

  it('names a move, a mode change, a line-ending change and a binary file as changes', async () => {
    const repo = repository();
    renameSync(join(repo.root, 'both.ts'), join(repo.root, 'moved.ts'));
    repo.write('edited.ts', 'one\r\n');
    writeFileSync(join(repo.root, 'photo.png'), Buffer.from([0, 1, 2, 255]));
    if (posix) chmodSync(join(repo.root, 'staged.ts'), 0o755);
    const { files } = await repo.list();
    expect(files.map(({ path, change }) => `${change} ${path}`)).toEqual([
      'deleted both.ts',
      'changed edited.ts',
      'new moved.ts',
      'new photo.png',
      ...(posix ? ['changed staged.ts'] : []),
    ]);
    expect((await repo.save(files.map(({ path }) => path))).ok).toBe(true);
    expect(repo.git('status', '--short')).toBe('');
  });

  it('leaves out a file that was added and removed again, and joins a staged deletion written back', async () => {
    const repo = repository();
    repo.write('gone.ts', 'x\n');
    repo.git('add', 'gone.ts');
    rmSync(join(repo.root, 'gone.ts'));
    repo.git('rm', '-q', '--cached', 'deleted.ts');
    repo.write('deleted.ts', 'back again\n');
    const { files } = await repo.list();
    expect(files).toEqual([
      { path: 'deleted.ts', change: 'changed', staged: true },
    ]);
    expect((await repo.save(['deleted.ts'])).ok).toBe(true);
    expect(repo.recorded()).toEqual(['M deleted.ts']);
  });

  it('says why a new file deserves a look, and still refuses to commit a secret', async () => {
    const repo = repository();
    repo.write('.env', 'TOKEN=not-real\n');
    repo.write('notes.md', 'fine\n');
    const { files } = await repo.list();
    expect(files.find(({ path }) => path === '.env')?.concern).toBeTruthy();
    expect(files.find(({ path }) => path === 'notes.md')).not.toHaveProperty(
      'concern',
    );
    expect(await repo.save(['.env'])).toMatchObject({
      ok: false,
      refusal: { code: 'secrets' },
    });
    // Left out, it does not stand in the way of the rest.
    expect((await repo.save(['notes.md'])).ok).toBe(true);
    expect(readFileSync(join(repo.root, '.env'), 'utf8')).toContain('TOKEN');
  });

  it('records a merge as a whole or not at all', async () => {
    const repo = repository();
    repo.git('switch', '-qc', 'side');
    repo.write('edited.ts', 'side\n');
    repo.write('side.ts', 'side\n');
    repo.git('add', '-A');
    repo.git('commit', '-qm', 'side');
    repo.git('switch', '-q', 'main');
    repo.write('staged.ts', 'main\n');
    repo.git('commit', '-qam', 'main');
    repo.git('merge', '-q', '--no-commit', '--no-ff', 'side');
    expect(await repo.save(['side.ts'])).toEqual({
      ok: false,
      refusal: { code: 'partial-merge' },
    });
    const { files } = await repo.list();
    expect((await repo.save(files.map(({ path }) => path))).ok).toBe(true);
    expect(
      repo.git('rev-list', '--parents', '-n1', 'HEAD').trim().split(' '),
    ).toHaveLength(3);
    expect(repo.git('status', '--short')).toBe('');
  });

  it.each([
    [
      'detached-head',
      (git: (...args: string[]) => string) => git('switch', '-q', '--detach'),
    ],
    // Set and empty, so this computer's own git settings do not answer.
    [
      'no-author',
      (git: (...args: string[]) => string) => git('config', 'user.name', ''),
    ],
  ])(
    'refuses with %s instead of git\u2019s own words',
    async (code, prepare) => {
      const repo = repository();
      prepare(repo.git);
      repo.write('edited.ts', 'x\n');
      expect(await repo.save(['edited.ts'])).toEqual({
        ok: false,
        refusal: { code },
      });
    },
  );
});
