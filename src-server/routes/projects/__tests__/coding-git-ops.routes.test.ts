import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { envelopeReasons } from '@kontourai/station-sdk/client';
import { execFileChildWorkload } from '@kontourai/station-shared/child-workload';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import type { FileTreeService } from '../../../services/projects/file-tree-service.js';
import { readProjectChatWorktreeBase } from '../../../services/projects/project-chat-defaults.js';
import { execGitSync } from '../../../utils/git-exec.js';
import { createCodingRoutes } from '../coding.js';
import { withShownFiles } from './fixtures/shown-commit.js';

/**
 * Full integration test for the coding git-ops endpoints. NOTHING is mocked:
 * each test drives the real Hono route against a real on-disk git repo (with a
 * real bare remote) and asserts the actual git state via `git` itself.
 */

// The git endpoints never touch FileTreeService, so a bare stub is sufficient.
// Commit and push are operator-only and act on the Project's own folder
// (#2363); `coding-git-security.routes.test.ts` covers those refusals.
const makeTempDir = trackTempDirs();
let repo: string;
const app = createCodingRoutes({} as unknown as FileTreeService, {
  memberCaller: async () => undefined,
  resolveProjectFolder: (slug) => (slug === 'acme' ? repo : undefined),
  visibility: {
    resolvePrincipal: () => ({
      id: LOCAL_OPERATOR_PRINCIPAL_ID,
      kind: 'human',
      display: 'Operator',
    }),
  },
});

function git(cwd: string, ...args: string[]): string {
  return (execGitSync(args, { cwd, encoding: 'utf-8' }) as string).trim();
}

async function post(path: string, body: Record<string, unknown>) {
  const sent =
    path === '/git/commit'
      ? await withShownFiles((read) => app.request(read), body)
      : body;
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(sent),
  });
  return { status: res.status, json: (await res.json()) as any };
}

describe('coding git-ops routes (real git, no mocks)', () => {
  let bare: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'station-gitops-repo-'));
    bare = mkdtempSync(join(tmpdir(), 'station-gitops-bare-'));
    execGitSync(['init', '--bare'], { cwd: bare });

    git(repo, 'init');
    git(repo, 'config', 'user.email', 'test@station.dev');
    git(repo, 'config', 'user.name', 'Station Test');
    git(repo, 'config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'README.md'), '# test\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'initial');
    git(repo, 'branch', '-M', 'main');
    git(repo, 'remote', 'add', 'origin', bare);
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  });

  test('checkout creates and switches a branch — HEAD really moves', async () => {
    const created = await post('/git/checkout', {
      projectSlug: 'acme',
      path: repo,
      branch: 'feature',
      create: true,
    });
    expect(created.status).toBe(200);
    expect(created.json.success).toBe(true);
    expect(created.json.data.branch).toBe('feature');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature');

    const back = await post('/git/checkout', {
      projectSlug: 'acme',
      path: repo,
      branch: 'main',
    });
    expect(back.json.success).toBe(true);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  test('commit stages and commits — a real commit lands', async () => {
    const before = Number(git(repo, 'rev-list', '--count', 'HEAD'));
    writeFileSync(join(repo, 'file.txt'), 'change\n');

    const res = await post('/git/commit', {
      projectSlug: 'acme',
      message: 'add file.txt',
    });
    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(res.json.data.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(Number(git(repo, 'rev-list', '--count', 'HEAD'))).toBe(before + 1);
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('add file.txt');
  });

  test('an older app that names no files commits nothing, and is told once to update', async () => {
    const before = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'file.txt'), 'change\n');
    const res = await app.request('/git/commit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectSlug: 'acme', message: 'add file.txt' }),
    });
    expect(res.status).toBe(400);
    const { details } = (await res.json()) as { details: unknown };
    // The sentences an app shows for a refused form.
    expect(envelopeReasons(details)).toEqual([
      'Update this app to commit: it did not say which files',
    ]);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  });

  test('commits a staged rename with later edits, then a staged deletion alone', async () => {
    const commit = (message: string) =>
      post('/git/commit', { projectSlug: 'acme', message });
    git(repo, 'mv', 'README.md', 'new name.md');
    writeFileSync(join(repo, 'new name.md'), 'edited after staging\n');
    const renamed = await commit('rename');
    expect(renamed.status, JSON.stringify(renamed.json)).toBe(200);
    expect(git(repo, 'ls-tree', '--name-only', 'HEAD')).toBe('new name.md');
    expect(git(repo, 'show', 'HEAD:new name.md')).toBe('edited after staging');

    git(repo, 'rm', 'new name.md');
    const removed = await commit('remove');
    expect(removed.status, JSON.stringify(removed.json)).toBe(200);
    expect(git(repo, 'ls-tree', '--name-only', 'HEAD')).toBe('');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  test('leaves a merge conflict and unrelated work untouched until explicit resolution', async () => {
    git(repo, 'checkout', '-b', 'other');
    writeFileSync(join(repo, 'README.md'), 'other\n');
    git(repo, 'commit', '-am', 'other');
    git(repo, 'checkout', 'main');
    writeFileSync(join(repo, 'README.md'), 'main\n');
    git(repo, 'commit', '-am', 'main');
    expect(() => git(repo, 'merge', 'other')).toThrow();
    writeFileSync(join(repo, 'draft.txt'), 'draft\n');
    const snapshot = () => ({
      head: git(repo, 'rev-parse', 'HEAD'),
      index: execGitSync(['ls-files', '--stage'], { cwd: repo }),
      readme: readFileSync(join(repo, 'README.md')),
      draft: readFileSync(join(repo, 'draft.txt')),
    });
    expect(git(repo, 'status', '--porcelain')).toBe(
      'UU README.md\n?? draft.txt',
    );
    const before = snapshot();

    const body = { projectSlug: 'acme', message: 'merge' };
    const refused = await post('/git/commit', body);
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('unresolved-conflicts');
    expect(snapshot()).toEqual(before);

    writeFileSync(join(repo, 'README.md'), 'resolved\n');
    git(repo, 'add', 'README.md');
    expect((await post('/git/commit', body)).status).toBe(200);
    expect(git(repo, 'show', 'HEAD:README.md')).toBe('resolved');
    expect(git(repo, 'show', 'HEAD:draft.txt')).toBe('draft');
    expect(git(repo, 'rev-parse', 'HEAD^1')).toBe(before.head);
    expect(git(repo, 'rev-parse', 'HEAD^2')).toBe(
      git(repo, 'rev-parse', 'other'),
    );
  });

  test('a repository that uses jj is named so, and git commits, switches and pushes nothing in it', async () => {
    // As jj leaves it: its own records beside git's, git on no branch.
    mkdirSync(join(repo, '.jj'));
    writeFileSync(join(repo, '.jj', '.gitignore'), '/*\n');
    mkdirSync(join(repo, 'src'));
    git(repo, 'checkout', '--detach');
    writeFileSync(join(repo, 'README.md'), '# changed\n');
    const read = async (path: string) =>
      ((await (await app.request(path)).json()) as any).data;
    // Asked of a folder inside it: the record is where the repository begins.
    const folder = encodeURIComponent(join(repo, 'src'));
    expect(
      await read(`/git/status?projectSlug=acme&path=${folder}`),
    ).toMatchObject({ versionControl: 'jj', changes: [' M README.md'] });
    expect(
      (await read(`/repos?projectSlug=acme&path=${encodeURIComponent(repo)}`))
        .repos,
    ).toMatchObject([{ versionControl: 'jj' }]);

    const before = git(repo, 'rev-parse', 'HEAD');
    const refused = {
      status: 409,
      json: {
        code: 'uses-jj',
        error:
          'This repository uses jj. Commit, switch and push with jj, or ask an agent',
      },
    };
    const at = { projectSlug: 'acme', path: repo };
    for (const [route, body] of [
      ['/git/commit', { projectSlug: 'acme', message: 'with git' }],
      ['/git/checkout', { ...at, branch: 'main' }],
      ['/git/checkout', { ...at, branch: 'new', create: true }],
      ['/git/push', { projectSlug: 'acme' }],
    ] as const)
      expect(await post(route, body), route).toMatchObject(refused);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(repo, 'branch', '--list', 'new')).toBe('');
  });

  test('a standalone jj workspace never reads or switches an enclosing Git branch', async () => {
    const jj = join(repo, 'separate');
    const src = join(jj, 'src');
    mkdirSync(join(jj, '.jj'), { recursive: true });
    mkdirSync(src);
    const at = { projectSlug: 'acme', path: src };
    const query = new URLSearchParams(at);
    const list = await app.request(`/repos?${query}`);
    expect(await list.json()).toMatchObject({
      success: true,
      data: {
        repos: [{ root: realpathSync(jj), versionControl: 'jj', branch: '' }],
      },
    });
    const status = await app.request(`/git/status?${query}`);
    expect(await status.json()).toEqual({
      success: true,
      data: { isRepo: false },
    });
    const diff = await app.request(`/git/diff?${query}`);
    expect(diff.status).toBe(409);
    expect(await diff.json()).toMatchObject({ code: 'uses-jj' });
    const nested = join(jj, 'library');
    mkdirSync(nested);
    git(nested, 'init', '-b', 'main');
    const mixed = await app.request(
      `/repos?projectSlug=acme&path=${encodeURIComponent(jj)}`,
    );
    expect(await mixed.json()).toMatchObject({
      data: {
        repos: [
          { root: realpathSync(jj), versionControl: 'jj' },
          { root: realpathSync(nested), relativePath: 'library' },
        ],
      },
    });
    const before = git(repo, 'show-ref');
    for (const [route, body] of [
      ['/git/checkout', { ...at, branch: 'wrong', create: true }],
      ['/git/commit', { ...at, message: 'wrong' }],
      ['/git/push', at],
    ] as const)
      expect(await post(route, body)).toMatchObject({
        status: 409,
        json: { code: 'uses-jj' },
      });
    expect(git(repo, 'show-ref')).toBe(before);
    expect(git(repo, 'branch', '--show-current')).toBe('main');
  });

  test('an installed jj creates a standalone workspace that Station leaves unchanged', async ({
    skip,
  }) => {
    const home = makeTempDir('station-jj-home-');
    const cwd = join(home, 'workspace');
    mkdirSync(cwd);
    const jj = (...args: string[]) =>
      execFileChildWorkload('jj', args, {
        cwd,
        timeout: 5000,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          LOCALAPPDATA: home,
          APPDATA: home,
          TMP: home,
          TEMP: home,
          TMPDIR: home,
          XDG_CONFIG_HOME: home,
          GIT_CONFIG_NOSYSTEM: '1',
        },
      });
    try {
      await jj('--version');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return skip(
          'jj is not installed. Native workspace checks did not run.',
        );
      throw error;
    }
    await jj('git', 'init', '--no-colocate');
    const operation = async () =>
      (
        await jj(
          '--ignore-working-copy',
          'op',
          'log',
          '--no-graph',
          '-n',
          '1',
          '-T',
          'id',
        )
      ).stdout.trim();
    const before = await operation();
    expect(before).toMatch(/^[0-9a-f]+$/);
    const fixture = repo;
    try {
      repo = cwd;
      expect(await readProjectChatWorktreeBase({ workingDirectory: cwd })).toBe(
        'jj',
      );
      const list = await app.request('/repos?projectSlug=acme');
      expect(await list.json()).toEqual({
        success: true,
        data: {
          workspace: realpathSync(cwd),
          workspaceIsRepo: false,
          repos: [
            {
              root: realpathSync(cwd),
              relativePath: '.',
              name: 'workspace',
              branch: '',
              versionControl: 'jj',
            },
          ],
        },
      });
      expect(
        await post('/git/checkout', {
          projectSlug: 'acme',
          path: cwd,
          branch: 'wrong',
          create: true,
        }),
      ).toMatchObject({ status: 409, json: { code: 'uses-jj' } });
      expect(await operation()).toBe(before);
    } finally {
      repo = fixture;
    }
  });

  test('a git repository inside a jj one stays git’s own', async () => {
    mkdirSync(join(repo, '.jj'));
    const inner = join(repo, 'inner');
    mkdirSync(inner);
    git(inner, 'init', '-b', 'main');
    git(inner, 'config', 'user.email', 'test@station.dev');
    git(inner, 'config', 'user.name', 'Station Test');
    git(inner, 'commit', '--allow-empty', '-m', 'initial');
    const { data } = (await (
      await app.request(
        `/git/status?projectSlug=acme&path=${encodeURIComponent(inner)}`,
      )
    ).json()) as any;
    expect(data).toMatchObject({ isRepo: true, branch: 'main' });
    expect(data).not.toHaveProperty('versionControl');
  });

  test('push to a local-path remote is refused before git runs (#2363)', async () => {
    // A push to a local path runs the TARGET repository's hooks. The bare
    // remote here is a local path, so the route refuses it by address.
    const res = await post('/git/push', {
      projectSlug: 'acme',
      remote: 'origin',
      branch: 'main',
      setUpstream: true,
    });
    expect(res.status).toBe(409);
    expect(res.json.success).toBe(false);
    expect(res.json.code).toBe('remote-unsupported-transport');

    expect(() =>
      execGitSync(
        ['--git-dir', bare, 'rev-parse', '--verify', 'refs/heads/main'],
        { encoding: 'utf-8', stdio: 'pipe' },
      ),
    ).toThrow();
  });

  test('checkout of a non-existent branch fails with 400 (no state change)', async () => {
    const head = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
    const res = await post('/git/checkout', {
      projectSlug: 'acme',
      path: repo,
      branch: 'does-not-exist',
    });
    expect(res.status).toBe(400);
    expect(res.json.success).toBe(false);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(head);
  });

  describe('a branch that another folder has open', () => {
    const switchTo = (branch: string) =>
      post('/git/checkout', { projectSlug: 'acme', path: repo, branch });
    const listed = async () => {
      const read = await app.request(
        `/git/branches?projectSlug=acme&path=${encodeURIComponent(repo)}`,
      );
      return ((await read.json()) as any).data as Array<
        Record<string, unknown>
      >;
    };

    test('a branch open in another folder says which, and is not opened twice', async () => {
      const elsewhere = join(makeTempDir('station-gitops-berths-'), 'berths');
      git(repo, 'worktree', 'add', '-q', '-b', 'berths', elsewhere);
      const refused = async (name: string) => {
        const res = await switchTo(name);
        expect(res.status).toBe(409);
        expect(res.json).toMatchObject({
          code: 'branch-open-elsewhere',
          error: `berths is already open in another folder: ${basename(dirname(elsewhere))}/berths`,
        });
        expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
      };
      await refused('berths');
      expect(
        (await listed())
          .filter(({ openIn }) => openIn)
          .map(({ name, openIn }) => [name, openIn]),
      ).toEqual([['berths', `${basename(dirname(elsewhere))}/berths`]]);
      // The other way round, the first folder has `main`.
      const first = repo;
      repo = elsewhere;
      try {
        expect((await switchTo('main')).json).toMatchObject({
          code: 'branch-open-elsewhere',
          error: `main is already open in another folder: ${basename(dirname(first))}/${basename(first)}`,
        });
      } finally {
        repo = first;
      }
      // While that folder rebases the branch it is on none, and still has it.
      const entry = join(repo, '.git', 'worktrees', 'berths');
      git(elsewhere, 'checkout', '-q', '--detach');
      mkdirSync(join(entry, 'rebase-merge'));
      writeFileSync(
        join(entry, 'rebase-merge', 'head-name'),
        'refs/heads/berths\n',
      );
      await refused('berths');
      rmSync(join(entry, 'rebase-merge'), { recursive: true });
      git(elsewhere, 'checkout', '-q', 'berths');
      // A folder deleted without telling git holds nothing any more.
      rmSync(elsewhere, { recursive: true });
      expect((await switchTo('berths')).status).toBe(200);
      expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('berths');
    });

    test('two folders that already share a branch are told, and stay as they are', async () => {
      const elsewhere = join(makeTempDir('station-gitops-shared-'), 'berths');
      git(repo, 'worktree', 'add', '-q', '--detach', elsewhere);
      // How it happened before Station looked: git was not told of the other.
      git(elsewhere, 'checkout', '-q', '--ignore-other-worktrees', 'main');
      expect(
        (await listed()).find(({ name }) => name === 'main'),
      ).toMatchObject({
        current: true,
        openIn: `${basename(dirname(elsewhere))}/berths`,
      });
      for (const folder of [repo, elsewhere])
        expect(git(folder, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    });
  });
});
