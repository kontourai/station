/** Whether Git is there, over HTTP: who may ask, and what they learn. */
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GitInstallPlan } from '@kontourai/station-contracts/acp';
import { beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import type { FileTreeService } from '../../../services/projects/file-tree-service.js';
import { createCodingRoutes } from '../coding.js';

const INSTALL: GitInstallPlan = { how: 'run', command: 'install-git' };
const git = vi.hoisted(() => ({ ready: false }));
vi.mock('../../../services/setup/git-install.js', () => ({
  gitIsReady: async () => git.ready,
  readGitReadiness: async () =>
    git.ready ? { ready: true } : { ready: false, install: INSTALL },
}));

const temp = trackTempDirs();
let folder: string;
beforeEach(() => {
  git.ready = false;
  folder = realpathSync(temp('coding-git-ready-'));
});

const routes = (principal = LOCAL_OPERATOR_PRINCIPAL_ID) =>
  createCodingRoutes({} as unknown as FileTreeService, {
    memberCaller: async () => undefined,
    resolveProjectFolder: (slug) => (slug === 'acme' ? folder : undefined),
    visibility: {
      resolvePrincipal: () => ({
        id: principal,
        kind: 'human',
        display: 'Fixture',
      }),
    },
  });
const data = async (response: Response) =>
  ((await response.json()) as { data: unknown }).data;

test('the operator reads whether Git is there, and only when asked how to get it', async () => {
  expect(await data(await routes().request('/git/ready'))).toEqual({
    ready: false,
  });
  expect(await data(await routes().request('/git/ready?install'))).toEqual({
    ready: false,
    install: INSTALL,
  });
  git.ready = true;
  expect(await data(await routes().request('/git/ready?install'))).toEqual({
    ready: true,
  });
});

test('nobody else learns what is installed here', async () => {
  for (const path of ['/git/ready', '/git/ready?install'])
    expect((await routes('someone-else').request(path)).status).toBe(403);
});

test.each([
  ['the Project’s own repository', ['.git']],
  ['repositories inside the Project', ['api/.git', 'web/.git']],
])('%s, no Git: the view can say so', async (_case, markers) => {
  for (const marker of markers)
    mkdirSync(join(folder, marker), { recursive: true });
  const read = () =>
    routes().request(
      `/repos?${new URLSearchParams({ projectSlug: 'acme', path: folder })}`,
    );
  expect(await data(await read())).toMatchObject({ gitMissing: true });
  // Git is there, the repositories are just broken: that is something else.
  git.ready = true;
  expect(await data(await read())).not.toHaveProperty('gitMissing');
});

test('a Project inside a repository, no Git: it is offered, and the folder above stays unnamed', async () => {
  const outer = folder;
  // Nothing above the temporary folder may answer for it.
  for (let at = outer; at !== dirname(at); at = dirname(at))
    expect(existsSync(join(at, '.git'))).toBe(false);
  folder = join(outer, 'packages/app');
  mkdirSync(folder, { recursive: true });
  const read = async () =>
    data(
      await routes().request(
        `/repos?${new URLSearchParams({ projectSlug: 'acme', path: folder })}`,
      ),
    );
  expect(await read()).not.toHaveProperty('gitMissing');
  mkdirSync(join(outer, '.git'));
  const found = await read();
  expect(found).toMatchObject({ gitMissing: true, repos: [] });
  expect(JSON.stringify(found)).not.toContain(JSON.stringify(outer));
  git.ready = true;
  expect(await read()).not.toHaveProperty('gitMissing');
});
