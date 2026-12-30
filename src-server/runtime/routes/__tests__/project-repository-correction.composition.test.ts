import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectIdentityView } from '@kontourai/station-contracts/project-identity';
import { expect, test } from 'vitest';
import { execGitSync } from '../../../utils/git-exec.js';
import {
  operatorAuthority,
  projectAuthorityFixture,
} from './helpers/project-authority-fixture.js';

/** The rule through the whole server: its own stores say what hangs on it. */
test('the owner corrects a Project’s repository until somebody else is invited', async () => {
  const f = await projectAuthorityFixture();
  const folder = join(f.checkout, '..', 'harbor-site');
  mkdirSync(folder);
  const git = (...args: string[]) => execGitSync(args, { cwd: folder });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'upstream', 'https://git.example/harbor/site');
  git('remote', 'add', 'origin', 'https://git.example/casey/site');
  const send = async <T>(path: string, body?: unknown, status = 200) => {
    const response = await f.operatorRequest(
      path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
    const text = await response.text();
    expect(response.status, `${path}: ${text}`).toBe(status);
    return JSON.parse(text) as T & { data: T };
  };
  const project = await f.projects.createProject({
    name: 'Harbor site',
    slug: 'harbor-site',
    workingDirectory: folder,
  });
  const route = '/api/projects/harbor-site/identity';
  const choices = async () =>
    (
      await send<ProjectIdentityView & { repositoryChoices: string[] }>(
        `${route}?repositoryChoices=1`,
      )
    ).data;
  const { identity, repositoryChoices } = await choices();
  expect(repositoryChoices).toEqual(['git.example/harbor/site']);
  const intent = {
    expectedLocalProjectId: project.id,
    expectedIdentity: identity,
    replaceWith: repositoryChoices[0],
  };
  await send(
    `${route}/repositories`,
    { ...intent, workingDirectory: folder },
    400,
  );
  const denied = await f.request(
    f.people[0],
    '/api/projects/review-project/identity/repositories',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(intent),
    },
  );
  expect(denied.status).toBe(403);
  const { data: corrected } = await send<ProjectIdentityView>(
    `${route}/repositories`,
    intent,
  );
  expect(corrected.identity).toMatchObject({
    id: identity.id,
    repos: [{ id: 'git.example/harbor/site' }],
  });
  expect(f.projects.getProject('harbor-site').repositoryDisplay).toBe(
    intent.replaceWith,
  );
  await f.restart();
  expect((await send<ProjectIdentityView>(route)).data).toEqual(corrected);
  await send(`${route}/repositories`, intent, 409);
  expect((await choices()).repositoryChoices).toEqual([
    'git.example/casey/site',
  ]);

  const { scope } = await f.membership.service.enable(
    'harbor-site',
    project.id,
    operatorAuthority,
  );
  await f.membership.service.invite(
    scope,
    {
      email: 'casey@example.test',
      role: 'viewer',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    operatorAuthority,
  );
  expect((await choices()).repositoryChoices).toEqual([]);
  await send(
    `${route}/repositories`,
    {
      ...intent,
      expectedIdentity: corrected.identity,
      replaceWith: 'git.example/casey/site',
    },
    409,
  );
  expect((await send<ProjectIdentityView>(route)).data).toEqual(corrected);
});
