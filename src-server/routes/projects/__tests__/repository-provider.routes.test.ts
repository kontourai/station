import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  GitHubSignInManager,
  GitHubSignOutResult,
} from '../../../services/projects/github-sign-in.js';
import { RepositoryAcquisitionService } from '../../../services/projects/repository-acquisition-service.js';
import { RepositoryProviderCatalog } from '../../../services/projects/repository-provider-catalog.js';
import { createRepositoryAcquisitionRoutes } from '../repository-acquisition-routes.js';

const temp = trackTempDirs();
const repository = {
  id: 1,
  full_name: 'team/private',
  html_url: 'https://github.com/team/private',
  clone_url: 'https://github.com/team/private.git',
  ssh_url: 'git@github.com:team/private.git',
  default_branch: 'main',
  private: true,
};
test('host repository discovery refuses non-operator admission before any provider call', async () => {
  const transport = vi.fn();
  const app = new Hono().route(
    '/',
    createRepositoryAcquisitionRoutes(
      new RepositoryAcquisitionService(temp('catalog-route-')),
      () => false,
      new RepositoryProviderCatalog(transport),
    ),
  );
  expect((await app.request('/repository-providers/github')).status).toBe(403);
  expect(transport).not.toHaveBeenCalled();
});
test('private repository bytes are withheld if authority ends before response consumption', async () => {
  let allowed = true;
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ stdout: '{"id":42,"login":"alice"}' })
    .mockResolvedValueOnce({ stdout: JSON.stringify([repository]) })
    .mockResolvedValueOnce({ stdout: '{"id":42,"login":"alice"}' });
  const app = new Hono().route(
    '/',
    createRepositoryAcquisitionRoutes(
      new RepositoryAcquisitionService(temp('catalog-release-')),
      () => allowed,
      new RepositoryProviderCatalog(transport),
    ),
  );
  const response = await app.request('/repository-providers/github');
  expect(response.status).toBe(200);
  allowed = false;
  await expect(response.text()).rejects.toThrow('authorization ended');
});
test('unsupported providers and pages refuse while command failures give a fixed recovery action', async () => {
  const transport = vi
    .fn()
    .mockRejectedValue(new Error('private command error'));
  const app = new Hono().route(
    '/',
    createRepositoryAcquisitionRoutes(
      new RepositoryAcquisitionService(temp('catalog-errors-')),
      () => true,
      new RepositoryProviderCatalog(transport),
    ),
  );
  expect((await app.request('/repository-providers/other')).status).toBe(400);
  expect(
    (await app.request('/repository-providers/github?page=0')).status,
  ).toBe(400);
  expect(transport).not.toHaveBeenCalled();
  const response = await app.request('/repository-providers/gitlab');
  expect(response.status).toBe(503);
  const text = await response.text();
  expect(text).toContain('repository_catalog_unavailable');
  expect(text).not.toContain('private command error');
});

test.each([
  [{ code: 'ENOENT' }, 'repository_cli_missing'],
  [{ stderr: 'gh: Bad credentials (HTTP 401)' }, 'repository_sign_in_required'],
  [
    {
      stderr:
        'gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable.',
    },
    'repository_sign_in_required',
  ],
])('publishes provider recovery code %j', async (failure, code) => {
  const transport = vi
    .fn()
    .mockRejectedValue(
      Object.assign(new Error('private command error'), failure),
    );
  const app = createRepositoryAcquisitionRoutes(
    new RepositoryAcquisitionService(temp('catalog-recovery-')),
    () => true,
    new RepositoryProviderCatalog(transport),
  );
  const response = await app.request('/repository-providers/github');
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ success: false, code });
});

test('only the operator may start, read or end a GitHub sign-in', async () => {
  let phase: string | undefined;
  const start = vi.fn(() => {
    phase = 'starting';
  });
  const manager = {
    start,
    view: vi.fn(async () => ({
      signIn: phase ? { phase, expiresAt: 'soon' } : null,
      gitKeepsOwnSignIn: false,
    })),
    cancel: vi.fn(() => {
      phase = 'cancelled';
    }),
  };
  const app = (mayOperate: () => boolean) =>
    new Hono().route(
      '/',
      createRepositoryAcquisitionRoutes(
        new RepositoryAcquisitionService(temp('github-sign-in-')),
        mayOperate,
        new RepositoryProviderCatalog(vi.fn()),
        () => manager as unknown as GitHubSignInManager,
      ),
    );
  const path = '/repository-providers/github/sign-in';
  for (const method of ['GET', 'POST', 'DELETE'])
    expect((await app(() => false).request(path, { method })).status).toBe(403);
  expect(start).not.toHaveBeenCalled();
  expect(manager.view).not.toHaveBeenCalled();
  expect(manager.cancel).not.toHaveBeenCalled();

  let allowed = true;
  const mine = app(() => allowed);
  expect(await (await mine.request(path)).json()).toEqual({
    success: true,
    data: { signIn: null, gitKeepsOwnSignIn: false },
  });
  const started = await mine.request(path, { method: 'POST' });
  expect(await started.json()).toMatchObject({
    data: { signIn: { phase: 'starting' } },
  });
  expect(
    await (await mine.request(path, { method: 'DELETE' })).json(),
  ).toMatchObject({ data: { signIn: { phase: 'cancelled' } } });

  // The sign-in keeps asking the same question after its request is over.
  const [stillAllowed] = start.mock.calls[0] as unknown as [() => boolean];
  expect(stillAllowed()).toBe(true);
  const answer = await mine.request(path);
  allowed = false;
  expect(stillAllowed()).toBe(false);
  await expect(answer.text()).rejects.toThrow('authorization ended');
});

test('signing out of GitHub is for the operator, names one account, and says why it did not happen', async () => {
  let result: GitHubSignOutResult = 'signed-out';
  const signOut = vi.fn(async () => result);
  const manager = {
    signOut,
    view: async () => ({ signIn: null, gitKeepsOwnSignIn: false }),
  };
  const app = (mayOperate: () => boolean) =>
    new Hono().route(
      '/',
      createRepositoryAcquisitionRoutes(
        new RepositoryAcquisitionService(temp('github-sign-out-')),
        mayOperate,
        new RepositoryProviderCatalog(vi.fn()),
        () => manager as unknown as GitHubSignInManager,
      ),
    );
  const press = (target: Hono, body: unknown) =>
    target.request('/repository-providers/github/sign-out', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect(
    (
      await press(
        app(() => false),
        { account: 'maya' },
      )
    ).status,
  ).toBe(403);
  for (const account of ['', '--help', 'a b', 'maya\n', undefined])
    expect(
      (
        await press(
          app(() => true),
          { account },
        )
      ).status,
    ).toBe(400);
  expect(signOut).not.toHaveBeenCalled();

  expect(
    await (
      await press(
        app(() => true),
        { account: 'maya' },
      )
    ).json(),
  ).toEqual({
    success: true,
    data: { signIn: null, gitKeepsOwnSignIn: false },
  });
  expect(signOut).toHaveBeenCalledWith('maya', expect.any(Function));
  for (const [outcome, status, code] of [
    ['account-changed', 409, 'github_account_changed'],
    ['failed', 503, 'github_sign_out_failed'],
    ['not-allowed', 403, 'repository_operator_required'],
  ] as const) {
    result = outcome;
    const answer = await press(
      app(() => true),
      { account: 'maya' },
    );
    expect(answer.status).toBe(status);
    expect(await answer.json()).toMatchObject({ success: false, code });
  }
});

test.each([
  ['{"id":42,"login":"maya"}', 200, { success: true, data: { login: 'maya' } }],
  [
    { stderr: 'gh: Bad credentials (HTTP 401)' },
    200,
    { success: true, data: { login: null } },
  ],
  [
    {
      stderr:
        'gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable.',
    },
    200,
    { success: true, data: { login: null } },
  ],
  [{ code: 'ENOENT' }, 200, { success: true, data: { login: null } }],
  [
    { stderr: 'error connecting to github.com' },
    503,
    { code: 'github_account_unavailable' },
  ],
])('who is signed in to GitHub: %j', async (answer, status, body) => {
  const transport = vi.fn(async () => {
    if (typeof answer !== 'string') throw answer;
    return { stdout: answer };
  });
  const app = (mayOperate: boolean) =>
    new Hono().route(
      '/',
      createRepositoryAcquisitionRoutes(
        new RepositoryAcquisitionService(temp('github-account-')),
        () => mayOperate,
        new RepositoryProviderCatalog(transport),
      ),
    );
  const path = '/repository-providers/github/account';
  expect((await app(false).request(path)).status).toBe(403);
  expect(transport).not.toHaveBeenCalled();
  const response = await app(true).request(path);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject(body);
});
