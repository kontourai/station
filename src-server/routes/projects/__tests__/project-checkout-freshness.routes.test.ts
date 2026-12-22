import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageNotFoundError } from '../../../domain/project-file-transactions.js';
import { createProjectCheckoutFreshnessReader } from '../../../services/projects/project-checkout-freshness.js';
import { execGitSync } from '../../../utils/git-exec.js';
import { createProjectRoutes } from '../projects.js';

const temp = trackTempDirs();

function git(cwd: string, args: string[]) {
  execGitSync(
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd, hardening: { allowFileProtocol: true } },
  );
}

/** A Project checkout four commits behind its fetched upstream. */
function checkoutBehind(): string {
  const root = temp('station-freshness-route-');
  const upstream = join(root, 'upstream.git');
  const other = join(root, 'other');
  const checkout = join(root, 'checkout');
  git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  git(root, ['clone', '-q', upstream, other]);
  git(other, ['checkout', '-q', '-b', 'main']);
  git(other, ['commit', '-q', '--allow-empty', '-m', 'first']);
  git(other, ['push', '-q', 'origin', 'main']);
  git(root, ['clone', '-q', upstream, checkout]);
  for (let i = 0; i < 4; i += 1)
    git(other, ['commit', '-q', '--allow-empty', '-m', `next ${i}`]);
  git(other, ['push', '-q', 'origin', 'main']);
  git(checkout, ['fetch', '-q']);
  return checkout;
}

async function routes(options: {
  member?: boolean;
  workingDirectory: string;
}) {
  const home = temp('station-freshness-home-');
  const reader = createProjectCheckoutFreshnessReader();
  const reads = { count: 0 };
  const project = {
    id: 'id-1',
    slug: 'atlas',
    name: 'Atlas',
    workingDirectory: options.workingDirectory,
  };
  const service = {
    getProject: (slug: string) => {
      if (slug !== 'atlas')
        throw new FileStorageNotFoundError(`Project ${slug} not found`);
      return project;
    },
  };
  const app = createProjectRoutes(service as never, {} as never, home, {
    checkoutFreshness: {
      read: (p) => {
        reads.count += 1;
        return reader.read(p.workingDirectory, { commits: 3, days: 30 });
      },
    },
    ...(options.member
      ? {
          memberProjectAdmission: async () => ({
            scope: { localProjectId: 'id-1' } as never,
            actions: ['view'] as never,
          }),
        }
      : {}),
  });
  return { app, reads };
}

describe('GET /api/projects/:slug/checkout-freshness', () => {
  test('answers the checkout’s freshness from its real git refs', async () => {
    const checkout = checkoutBehind();
    const { app } = await routes({ workingDirectory: checkout });
    const res = await app.request('/atlas/checkout-freshness');
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({
      version: 'station.project-checkout-freshness/v1',
      status: 'stale',
      staleBecause: ['commits'],
      branch: 'main',
      upstream: 'origin/main',
      behind: 4,
      updateCommand: `git -C ${process.platform === 'win32' ? `'${checkout}'` : checkout} pull --ff-only`,
    });
  });

  test('a shared member is answered not found, before any git read', async () => {
    const checkout = checkoutBehind();
    const member = await routes({
      member: true,
      workingDirectory: checkout,
    });
    const refused = await member.app.request('/atlas/checkout-freshness');
    expect(refused.status).toBe(404);
    // A member learns nothing about the Project.
    expect(await json(refused)).toEqual({
      success: false,
      error: 'Project not found',
    });
    expect(member.reads.count).toBe(0);
  });

  test('a shared member and an unknown Project are both answered not found', async () => {
    const checkout = checkoutBehind();
    const member = await routes({
      member: true,
      workingDirectory: checkout,
    });
    const refused = await member.app.request('/atlas/checkout-freshness');
    expect(refused.status).toBe(404);
    expect(await json(refused)).toEqual({
      success: false,
      error: 'Project not found',
    });
    const owner = await routes({ workingDirectory: checkout });
    expect(
      (await owner.app.request('/missing/checkout-freshness')).status,
    ).toBe(404);
  });

  test('a working directory outside any repository is unknown, not an error', async () => {
    const plain = temp('station-freshness-plain-');
    const { app } = await routes({ workingDirectory: plain });
    const res = await app.request('/atlas/checkout-freshness');
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({
      status: 'unknown',
      reason: 'not-a-repository',
    });
  });
});
