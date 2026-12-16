import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileTreeService } from '../../../services/projects/file-tree-service.js';
import { execGitSync } from '../../../utils/git-exec.js';
import { createCodingRoutes, DISCOVER_MAX_ROOTS } from '../coding.js';

/**
 * Integration test for multi-repo / nested-repo discovery + per-path repo
 * resolution. Nothing is mocked: real git repos on disk, driven through the
 * real Hono routes. Covers the case where the opened folder is NOT itself a
 * repo but contains several.
 */

// #2412: every read names its Project; the workspace below is Project `w`.
// `lifetime: 'file'` — the beforeAll-created workspaces are shared by every
// test in the file, and the tracker removes them at the file's afterAll even
// when an assertion fails first (#2421).
const makeTempDir = trackTempDirs({ lifetime: 'file' });
let workspace: string;
// A deliberately over-broad workspace (more repos than discovery may report).
let swarm: string;
const app = createCodingRoutes(new FileTreeService(), {
  memberCaller: async () => undefined,
  resolveProjectFolder: (slug) =>
    slug === 'w' ? workspace : slug === 'swarm' ? swarm : undefined,
});

async function get(path: string) {
  const res = await app.request(path);
  return { status: res.status, json: (await res.json()) as any };
}

function initRepo(dir: string, branch: string) {
  mkdirSync(dir, { recursive: true });
  const g = (...args: string[]) => execGitSync(args, { cwd: dir });
  g('init');
  g('config', 'user.email', 't@t.dev');
  g('config', 'user.name', 't');
  g('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'README.md'), `# ${branch}\n`);
  g('add', '-A');
  g('commit', '-m', 'init');
  g('branch', '-M', branch);
}

describe('coding multi-repo discovery (real git, no mocks)', () => {
  beforeAll(() => {
    // A workspace that is NOT itself a repo but contains several.
    workspace = makeTempDir('station-multirepo-');
    initRepo(join(workspace, 'repo-a'), 'main');
    initRepo(join(workspace, 'repo-b'), 'develop');
    initRepo(join(workspace, 'group', 'repo-c'), 'feature'); // one level deeper
    mkdirSync(join(workspace, 'just-files'));
    writeFileSync(join(workspace, 'just-files', 'x.txt'), 'x\n');
    // node_modules must be skipped by the scan even though it has subdirs.
    mkdirSync(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    // More repositories than discovery is allowed to report, so a regression
    // back to an unbounded walk (and its unbounded git fan-out) fails here.
    // A `.git` directory is enough for discovery; the enrichment read refuses
    // these quickly and they still list, which is the behavior under test.
    swarm = makeTempDir('station-repo-swarm-');
    for (let index = 0; index < DISCOVER_MAX_ROOTS + 6; index += 1) {
      mkdirSync(join(swarm, `repo-${index}`, '.git'), { recursive: true });
    }
  });

  test('discovers every nested repo under a non-repo workspace', async () => {
    const res = await get(
      `/repos?projectSlug=w&path=${encodeURIComponent(workspace)}`,
    );
    expect(res.status).toBe(200);
    expect(res.json.data.workspaceIsRepo).toBe(false);
    const byName = Object.fromEntries(
      res.json.data.repos.map((r: any) => [r.name, r]),
    );
    expect(Object.keys(byName).sort()).toEqual(['repo-a', 'repo-b', 'repo-c']);
    expect(byName['repo-a'].branch).toBe('main');
    expect(byName['repo-b'].branch).toBe('develop');
    expect(byName['repo-c'].branch).toBe('feature');
    expect(byName['repo-c'].relativePath).toBe(join('group', 'repo-c'));
  });

  test('discovery stops at its root bound on an over-broad workspace', async () => {
    const res = await get(
      `/repos?projectSlug=swarm&path=${encodeURIComponent(swarm)}`,
    );
    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    // Fewer roots than the walk found, and never more than the bound: the
    // bound is what keeps one git process per checkout from fanning out.
    expect(res.json.data.repos).toHaveLength(DISCOVER_MAX_ROOTS);
    for (const repo of res.json.data.repos) {
      expect(repo.root).toContain('repo-');
      expect(repo.name).toMatch(/^repo-\d+$/);
    }
  });

  test('a workspace that IS a repo reports itself as the single repo', async () => {
    const res = await get(
      `/repos?projectSlug=w&path=${encodeURIComponent(join(workspace, 'repo-a'))}`,
    );
    expect(res.json.data.workspaceIsRepo).toBe(true);
    expect(res.json.data.repos).toHaveLength(1);
    expect(res.json.data.repos[0].name).toBe('repo-a');
    expect(res.json.data.repos[0].branch).toBe('main');
  });

  test('git status resolves the CONTAINING repo for a nested path', async () => {
    const repoB = join(workspace, 'repo-b');
    mkdirSync(join(repoB, 'src'));
    writeFileSync(join(repoB, 'src', 'a.ts'), 'export const a = 1;\n');

    const res = await get(
      `/git/status?projectSlug=w&path=${encodeURIComponent(join(repoB, 'src'))}`,
    );
    expect(res.status).toBe(200);
    expect(res.json.data.isRepo).toBe(true);
    // repoRoot is the nested repo, not the workspace (--show-toplevel realpath).
    expect(res.json.data.repoRoot).toBe(realpathSync(repoB));
    expect(res.json.data.branch).toBe('develop');
  });

  test('the non-repo workspace root reports isRepo=false', async () => {
    const res = await get(
      `/git/status?projectSlug=w&path=${encodeURIComponent(workspace)}`,
    );
    expect(res.json.data.isRepo).toBe(false);
  });

  test('git diff on a non-repo workspace returns empty (not an error)', async () => {
    const res = await get(
      `/git/diff?projectSlug=w&path=${encodeURIComponent(workspace)}`,
    );
    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(res.json.data.diff).toBe('');
  });

  test.each(['abc', '-5'])(
    'git log with count=%s reads the default number of commits',
    async (count) => {
      // The count used to reach git verbatim, as `-NaN` or `--5`, which git
      // refuses as an unrecognized argument.
      const res = await get(
        `/git/log?projectSlug=w&path=${encodeURIComponent(join(workspace, 'repo-a'))}&count=${encodeURIComponent(count)}`,
      );
      expect(res.status).toBe(200);
      expect(res.json.success).toBe(true);
      expect(res.json.data).toHaveLength(1);
      expect(res.json.data[0].message).toBe('init');
    },
  );

  test('git branches on a non-repo workspace returns [] (not an error)', async () => {
    const res = await get(
      `/git/branches?projectSlug=w&path=${encodeURIComponent(workspace)}`,
    );
    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(res.json.data).toEqual([]);
  });
});
