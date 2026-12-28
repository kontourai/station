import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type { ProjectWorktreesRead } from '@kontourai/station-contracts/workspace-isolation';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { createProjectWorktreeRoutes } from '../project-worktree-routes.js';

const inventory: ProjectWorktreesRead = {
  kept: [
    {
      conversationId: 'chat',
      title: 'Paint the pier',
      path: '/Users/mara/.station/worktrees/pier/quick-heron',
      branch: 'station/quick-heron',
      lastActivityAt: '2026-12-24T00:00:00.000Z',
      turnRunning: false,
      folderState: 'present',
      discardPending: false,
      canDiscard: false,
    },
  ],
  unrecorded: [],
  repositories: [
    { path: '/Users/mara/work/pier', truncated: false, unread: false },
  ],
  inventoryLimited: false,
};

function listAs(userId: string) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'credential',
      credential: 'device',
      authority: 'device-credential',
      deviceKind: 'device',
      source: 'bearer',
    });
    await next();
  });
  app.route(
    '/',
    createProjectWorktreeRoutes({
      project: () => ({ id: 'pier', slug: 'pier' }) as never,
      authority: () =>
        sessionReadAuthorityFromRequest(userId, undefined, undefined),
      current: () => true,
      canReadUnrecorded: () => false,
      canReachDiscard: () => false,
      readWorktrees: (async () => ({ inventory, present: [] })) as never,
      sizesPreview: { select: ({ disabled }) => disabled() },
      worktreeSizes: {} as never,
    }),
  );
  return app.request('/pier/worktrees');
}

test('a member sees which worktree it is, but not where the owner keeps it', async () => {
  const response = await listAs('human:tailscale-serve:member@example.test');
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toContain('/Users/');
  expect(text).not.toContain('mara');
  const { data } = JSON.parse(text) as { data: ProjectWorktreesRead };
  expect(data.kept[0]!.path).toBe('quick-heron');
  expect(data.kept[0]!.branch).toBe('station/quick-heron');
  expect(data.repositories[0]!.path).toBe('pier');
});

test('the owner still sees the whole path', async () => {
  const response = await listAs(LOCAL_OPERATOR_PRINCIPAL_ID);
  expect(await response.json()).toEqual({ success: true, data: inventory });
});
