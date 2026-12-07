import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { AutopilotGrantStore } from '../../../security/autopilot-grants.js';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { requiredPairingScope } from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createLogger } from '../../../utils/logger.js';
import { createAutopilotGrantRoutes } from '../autopilot-grants.js';

const makeTempDir = trackTempDirs();
const logger = createLogger({
  name: 'autopilot-grants-route-test',
  level: 'silent',
});
const OWNER = 'local-operator';

function setManagedMaxApprovalMode(mode: 'ask' | 'auto' | 'never' | null) {
  if (!mode) {
    installManagedApprovalCeiling(null);
    return;
  }
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { maxApprovalMode: mode },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedApprovalCeiling({
    summary: summarizeManagedPolicy(parsed.document),
  });
}

function makeHarness(options: { asAgent?: boolean } = {}) {
  const home = makeTempDir('station-autopilot-routes-');
  const previews = new FeaturePreviewRegistry(home, logger);
  const preview = previews.bind({
    id: 'autopilot-mode',
    label: 'Autopilot mode',
    description: 'Bounded prompt-free execution.',
  });
  const store = new AutopilotGrantStore(home, logger, { bootId: 'boot-1' });
  const routes = createAutopilotGrantRoutes(
    store,
    preview,
    () => true,
    OWNER,
    (id) => ({
      active: Boolean(
        store.activeGrantFor({ ownerPrincipalId: OWNER, conversationId: id }),
      ),
    }),
  );
  const app = new Hono();
  if (options.asAgent) {
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'test-cred',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route('/config/autopilot-grants', routes);
  } else {
    app.route('/config/autopilot-grants', withOperatorPrincipal(routes));
  }
  return {
    app,
    store,
    enable: () => previews.setEnabled('autopilot-mode', true),
    disable: () => previews.setEnabled('autopilot-mode', false),
  };
}

afterEach(() => {
  setManagedMaxApprovalMode(null);
});

describe('autopilot-grants routes', () => {
  it('refuses agents on all endpoints', async () => {
    const { app, enable } = makeHarness({ asAgent: true });
    await enable();
    const res = await app.request('/config/autopilot-grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 600 },
      }),
    });
    expect(res.status).toBe(403);
    expect((await app.request('/config/autopilot-grants')).status).toBe(403);
    expect(
      (await app.request('/config/autopilot-grants', { method: 'DELETE' }))
        .status,
    ).toBe(403);
  });

  it('gates POST behind autopilot-mode preview while retaining GET and DELETE for operator revocation', async () => {
    const { app, enable, disable } = makeHarness();

    const blocked = await app.request('/config/autopilot-grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 600 },
      }),
    });
    expect(blocked.status).toBe(404);

    await enable();
    const createdRes = await app.request('/config/autopilot-grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: { kind: 'conversation-tree', rootConversationId: 'conv-1' },
        expiry: { kind: 'duration', seconds: 600 },
      }),
    });
    expect(createdRes.status).toBe(201);
    const createdBody = (await createdRes.json()) as {
      data: { id: string; ownerPrincipalId: string };
    };
    expect(createdBody.data.ownerPrincipalId).toBe(OWNER);

    // Turning the preview off blocks new POSTs, but retains inspect + revoke.
    await disable();
    const listRes = await app.request('/config/autopilot-grants');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data: Array<{ id: string }> };
    expect(listBody.data.map((g) => g.id)).toEqual([createdBody.data.id]);

    const postureRes = await app.request(
      '/config/autopilot-grants/sessions/conv-1',
    );
    expect(postureRes.status).toBe(200);
    expect(await postureRes.json()).toEqual({
      success: true,
      managedBlocked: false,
      data: { active: true },
    });

    const badDeleteRes = await app.request(
      '/config/autopilot-grants/not-a-uuid',
      { method: 'DELETE' },
    );
    expect(badDeleteRes.status).toBe(404);

    const deleteRes = await app.request(
      `/config/autopilot-grants/${createdBody.data.id}`,
      { method: 'DELETE' },
    );
    expect(deleteRes.status).toBe(200);

    const afterRes = await app.request('/config/autopilot-grants');
    expect(((await afterRes.json()) as { data: unknown[] }).data).toEqual([]);
  });

  it('refuses POST with 403 and reports managedBlocked on GET when managed approval ceiling forbids never', async () => {
    const { app, enable } = makeHarness();
    await enable();
    setManagedMaxApprovalMode('auto');

    const res = await app.request('/config/autopilot-grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 600 },
      }),
    });
    expect(res.status).toBe(403);

    const listRes = await app.request('/config/autopilot-grants');
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toMatchObject({
      success: true,
      managedBlocked: true,
      data: [],
    });

    const postureRes = await app.request(
      '/config/autopilot-grants/sessions/conv-1',
    );
    expect(postureRes.status).toBe(200);
    expect(await postureRes.json()).toMatchObject({
      success: true,
      managedBlocked: true,
    });
  });

  it('rejects out-of-range duration seconds with 400 and registers all 5 routes in pairing scope policy', async () => {
    const { app, enable } = makeHarness();
    await enable();
    const tooShort = await app.request('/config/autopilot-grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 10 },
      }),
    });
    expect(tooShort.status).toBe(400);

    for (const [method, path, expectedScope] of [
      ['GET', '/config/autopilot-grants', 'orchestration:read'],
      ['POST', '/config/autopilot-grants', 'orchestration:operate'],
      ['DELETE', '/config/autopilot-grants', 'orchestration:operate'],
      ['DELETE', '/config/autopilot-grants/grant-1', 'orchestration:operate'],
      [
        'GET',
        '/config/autopilot-grants/sessions/session-1',
        'orchestration:read',
      ],
    ] as const) {
      expect(requiredPairingScope(method, path)).toBe(expectedScope);
    }
  });
});
