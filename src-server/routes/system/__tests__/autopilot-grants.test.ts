import { AUTOPILOT_PREVIEW_ID } from '@kontourai/station-contracts/autopilot';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { Hono } from 'hono';
import { afterEach, expect, test } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { AutopilotGrantStore } from '../../../security/autopilot-grants.js';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createLogger } from '../../../utils/logger.js';
import { createAutopilotGrantRoutes } from '../autopilot-grants.js';

const makeTempDir = trackTempDirs();
const logger = createLogger({ name: 'autopilot-grant-test', level: 'error' });

function setCeiling(maxApprovalMode: 'ask' | 'auto' | null): void {
  if (!maxApprovalMode) {
    installManagedApprovalCeiling(null);
    return;
  }
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { maxApprovalMode },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedApprovalCeiling({
    summary: summarizeManagedPolicy(parsed.document),
  });
}

afterEach(() => {
  setCeiling(null);
});

function mount() {
  const home = makeTempDir('station-autopilot-routes-');
  const previews = new FeaturePreviewRegistry(home, logger);
  const preview = previews.bind({
    id: AUTOPILOT_PREVIEW_ID,
    label: 'Autopilot mode',
    description:
      'Allow bounded prompt-free execution for a chat tree or all your chats across engines.',
  });
  const store = new AutopilotGrantStore(home, logger, { bootId: 'boot-1' });
  const routes = createAutopilotGrantRoutes(
    store,
    preview,
    () => true,
    (sessionId) => {
      const grant = store.activeGrantFor({ conversationId: sessionId });
      return grant
        ? {
            active: true,
            grantId: grant.id,
            scope: grant.scope,
            createdAt: grant.createdAt,
            expiresAt: grant.expiresAt,
          }
        : { active: false };
    },
  );

  const internal = new Hono();
  internal.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'internal',
      credential: 'station-internal',
      authority: 'operator-credential',
      source: 'bearer',
    });
    await next();
  });
  internal.route('/', routes);

  return {
    home,
    store,
    operator: withOperatorPrincipal(routes),
    internal,
    enable: () => previews.setEnabled(AUTOPILOT_PREVIEW_ID, true),
    disable: () => previews.setEnabled(AUTOPILOT_PREVIEW_ID, false),
  };
}

function createGrant(
  app: Hono,
  input: object = {
    scope: { kind: 'user' },
    expiry: { kind: 'duration', seconds: 3600 },
  },
) {
  return app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

test('requires preview to create, but retains operator inspect and revoke when preview is turned off', async () => {
  const { operator, enable, disable } = mount();

  // Disabled preview refuses POST with typed 404
  const refused = await createGrant(operator);
  expect(refused.status).toBe(404);
  expect(await refused.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: AUTOPILOT_PREVIEW_ID,
  });

  // Enable and create a conversation-tree grant
  await enable();
  const created = await createGrant(operator, {
    scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
    expiry: { kind: 'duration', seconds: 1800 },
  });
  expect(created.status).toBe(201);
  const { data } = await readJson<{ data: { id: string } }>(created);

  // Posture reflects active grant
  const postureRes = await operator.request('/sessions/conv-root');
  expect(postureRes.status).toBe(200);
  expect(await postureRes.json()).toMatchObject({
    success: true,
    data: { active: true, grantId: data.id },
  });

  // Turning preview off still lets operator inspect and revoke retained grants
  await disable();
  const listed = await operator.request('/');
  expect(listed.status).toBe(200);
  expect(await listed.json()).toMatchObject({ data: [data] });

  const revoked = await operator.request(`/${data.id}`, { method: 'DELETE' });
  expect(revoked.status).toBe(200);
  const after = await operator.request('/');
  expect(await after.json()).toMatchObject({ data: [] });
});

test('refuses internal agent credentials on every autopilot route', async () => {
  const { internal, enable } = mount();
  await enable();
  expect((await internal.request('/')).status).toBe(403);
  expect((await createGrant(internal)).status).toBe(403);
  expect((await internal.request('/', { method: 'DELETE' })).status).toBe(403);
});

test('refuses grant creation with 403 when managed policy ceiling forbids full access', async () => {
  const { operator, enable } = mount();
  await enable();
  setCeiling('auto');

  const res = await createGrant(operator);
  expect(res.status).toBe(403);
  expect(await res.json()).toMatchObject({
    code: 'managed-policy-approval-ceiling',
  });
});

test('supports panic revoke-all via DELETE /', async () => {
  const { operator, enable } = mount();
  await enable();
  expect((await createGrant(operator)).status).toBe(201);
  expect(
    (
      await createGrant(operator, {
        scope: { kind: 'conversation-tree', rootConversationId: 'conv-a' },
        expiry: { kind: 'until-restart' },
      })
    ).status,
  ).toBe(201);

  const cleared = await operator.request('/', { method: 'DELETE' });
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).toMatchObject({
    success: true,
    data: { revokedCount: 2 },
  });
});
