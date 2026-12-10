import { randomBytes } from 'node:crypto';
import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import { isObjectRecord } from '@kontourai/station-contracts/record-guard';
import {
  AgentRegistry,
  TriggerRegistry,
  WorkflowRegistry,
} from '@voltagent/core';
import { createVoltAgentApp } from '@voltagent/server-hono';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  OUTSIDE_TEST_APP,
  OUTSIDE_TEST_CONSENT,
  outsideConsentFixture,
} from '../../../__test-utils__/outside-agent-consent-fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import {
  createConsentApp,
  registerConsentRoutes,
} from '../../../runtime/consent/consent-listener.js';
import {
  isLeafScopeDeclared,
  requiredPairingScope,
} from '../../../security/pairing-route-scopes.js';
import type { ConsentDecisionAuthority } from '../../../services/consent/consent-transactions.js';
import { ConsentTransactionStore } from '../../../services/consent/consent-transactions.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import type { OutsideManagementAction } from '../../../services/outside-agent/management-service.js';
import { DAY } from '../../../services/outside-agent/oauth-records.js';
import { consentDecisionOps } from '../../../telemetry/metrics.js';
import { createLogger } from '../../../utils/logger.js';
import { createConsentNativeRoutes } from '../../consent/consent-native-routes.js';

vi.mock('node:crypto', async (importOriginal) => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return { ...crypto, randomBytes: vi.fn(crypto.randomBytes) };
});

const temp = trackTempDirs();
type Harness = Awaited<ReturnType<typeof outsideConsentFixture>>;
const open: Harness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const h of open.splice(0)) h.close();
});
async function fixture() {
  const h = await outsideConsentFixture(temp('outside-r2b-'));
  open.push(h);
  return h;
}
const kinds = [
  'approve',
  'deny',
  'revoke',
  'change',
  'redirect-add',
  'redirect-remove',
  'cors-add',
  'cors-remove',
] as const;
type Kind = (typeof kinds)[number];
function actionFor(h: Harness, kind: Kind): OutsideManagementAction {
  if (kind === 'approve' || kind === 'deny') {
    const action = h.approval(h.start());
    if (action.operation !== 'approve') throw new Error('approval fixture');
    return kind === 'approve'
      ? action
      : {
          operation: 'deny',
          requestId: action.requestId,
          clientId: action.clientId,
          expectedRequestFingerprint: action.expectedRequestFingerprint,
        };
  }
  if (kind === 'change' || kind === 'revoke') {
    const { grant } = h.activate();
    const base = {
      grantId: grant.grantId,
      expectedVersion: grant.version,
      expectedDigest: grant.digest,
    };
    return kind === 'revoke'
      ? { operation: 'revoke', ...base }
      : {
          operation: 'change',
          ...base,
          project: { kind: 'project', slug: 'beta' },
          accessLevel: 'read-only',
          expiresAt: h.clock.now + 2 * DAY,
        };
  }
  const policy = kind.startsWith('redirect') ? 'redirect' : 'cors';
  if (kind.endsWith('remove'))
    h.hostCommit({
      operation: 'origin',
      policy,
      action: 'add',
      origin: 'https://client.example.test',
      expectedRevision: h.management.store.policy(policy).revision,
    });
  return {
    operation: 'origin',
    policy,
    action: kind.endsWith('remove') ? 'remove' : 'add',
    origin: 'https://client.example.test',
    expectedRevision: h.management.store.policy(policy).revision,
  };
}
async function create(h: Harness, action: OutsideManagementAction) {
  const response = await h.request(action);
  expect(response.status).toBe(202);
  const body = (await response.json()) as {
    status: string;
    transaction: { id: string; reviewUrl: string };
  };
  expect(body.status).toBe('step_up_required');
  expect(body.transaction.reviewUrl).toBe(
    `${OUTSIDE_TEST_CONSENT}/consent/${body.transaction.id}`,
  );
  return { id: body.transaction.id, ...(await h.review(body.transaction.id)) };
}
function snapshot(h: Harness) {
  return {
    requests: h.management.store.pending().map((r) => r.request),
    grants: h.management.store.grants(),
    redirect: h.management.store.policy('redirect'),
    cors: h.management.store.policy('cors'),
  };
}
function assertEffect(h: Harness, action: OutsideManagementAction) {
  if (action.operation === 'approve') {
    expect(h.management.store.request(action.requestId)?.state).toBe(
      'approved',
    );
    expect(h.management.store.grants()).toHaveLength(0);
  } else if (action.operation === 'deny')
    expect(h.management.store.request(action.requestId)?.state).toBe('denied');
  else if (action.operation === 'revoke')
    expect(
      h.management.store.grants().find((g) => g.id === action.grantId)?.state,
    ).toBe('revoked');
  else if (action.operation === 'change')
    expect(
      h.management.store.grants().find((g) => g.id === action.grantId),
    ).toMatchObject({
      version: action.expectedVersion + 1,
      selection: {
        projectScope: { kind: 'project', projectId: 'project-beta' },
        expiresAt: action.expiresAt,
      },
    });
  else if (action.operation === 'origin')
    expect(h.management.store.policy(action.policy)).toMatchObject({
      revision: action.expectedRevision + 1,
      origins: action.action === 'add' ? ['https://client.example.test'] : [],
    });
}
function alterState(h: Harness, action: OutsideManagementAction) {
  if (action.operation === 'approve' || action.operation === 'deny')
    h.management.store.deny(
      action.requestId,
      h.management.store.request(action.requestId)!.version,
    );
  else if (action.operation === 'revoke' || action.operation === 'change')
    h.management.store.revoke(action.grantId, action.expectedVersion);
  else if (action.operation === 'origin')
    h.hostCommit({
      ...action,
      action: 'add',
      origin: 'https://other.example.test',
    });
}
const sign = (h: Harness, page: Awaited<ReturnType<typeof create>>) =>
  h.enrolled.authenticator.authenticate(page.options, {
    origin: OUTSIDE_TEST_CONSENT,
    counter: 2,
  });

for (const kind of kinds)
  describe(`${kind} passkey target (#4115 R2b)`, () => {
    test('assertion for A cannot commit B; own assertion commits once and replay has no effect', async () => {
      const h = await fixture();
      const action = actionFor(h, kind);
      const a = await create(h, action);
      const b = await create(h, action);
      const before = snapshot(h);
      const wrong = await h.decide(b.id, b.nonce, sign(h, a));
      expect(wrong.status).toBe(409);
      expect(await wrong.json()).toEqual({ error: 'authority_required' });
      expect(snapshot(h)).toEqual(before);
      const renewed = { id: b.id, ...(await h.review(b.id)) };
      const assertion = sign(h, renewed);
      const success = await h.decide(b.id, renewed.nonce, assertion);
      expect(success.status).toBe(200);
      expect(await success.json()).toEqual({ status: 'approved' });
      assertEffect(h, action);
      const committed = snapshot(h);
      expect((await h.decide(b.id, renewed.nonce, assertion)).status).toBe(409);
      expect(snapshot(h)).toEqual(committed);
      const transaction = h.channel.store.get('local', b.id)!;
      expect(transaction.effect).not.toHaveProperty('secret');
      expect(JSON.stringify(transaction)).not.toMatch(
        /oac_|oat_|ort_|private-oauth-state/,
      );
      expect(h.channel.store.auditTrail('local', b.id).at(-1)?.event).toBe(
        'decision-refused',
      );
    });
    test('expired review refuses without a domain effect', async () => {
      const h = await fixture();
      const action = actionFor(h, kind);
      const page = await create(h, action);
      const assertion = sign(h, page);
      const before = snapshot(h);
      h.clock.now += 5 * 60_000;
      const response = await h.decide(page.id, page.nonce, assertion);
      expect(response.status).toBe(409);
      expect(h.channel.store.get('local', page.id)?.status).toBe('expired');
      expect(snapshot(h)).toEqual(before);
    });
    test('expected-state mismatch closes permanently with target_changed and a closed audit event', async () => {
      const h = await fixture();
      const action = actionFor(h, kind);
      const page = await create(h, action);
      alterState(h, action);
      const before = snapshot(h);
      const response = await h.decide(page.id, page.nonce, sign(h, page));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'target_changed' });
      expect(snapshot(h)).toEqual(before);
      expect(h.channel.store.get('local', page.id)?.status).toBe(
        'target_changed',
      );
      expect(h.channel.store.auditTrail('local', page.id)).toContainEqual(
        expect.objectContaining({ event: 'closed', detail: 'target_changed' }),
      );
      expect(h.channel.store.renderReview('local', page.id)).toMatchObject({
        ok: false,
        reason: 'not_pending',
      });
    });
    test('server-side cancellation ends the review without applying its action', async () => {
      const h = await fixture();
      const action = actionFor(h, kind);
      const page = await create(h, action);
      const before = snapshot(h);
      const response = await h.decide(page.id, page.nonce, undefined, 'deny');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'denied' });
      expect(h.channel.store.get('local', page.id)?.status).toBe('denied');
      expect(snapshot(h)).toEqual(before);
      expect((await h.decide(page.id, page.nonce, sign(h, page))).status).toBe(
        409,
      );
    });
    test('session ended after revalidation cannot commit and closes terminally', async () => {
      const h = await fixture();
      const action = actionFor(h, kind);
      const page = await create(h, action);
      const before = snapshot(h);
      const original = h.management.review.bind(h.management);
      vi.spyOn(h.management, 'review').mockImplementationOnce(
        (input, actor) => {
          const result = original(input, actor);
          h.sessions.signOut(h.signed.secret, h.device.credential);
          return result;
        },
      );
      const response = await h.decide(page.id, page.nonce, sign(h, page));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'session_ended' });
      expect(snapshot(h)).toEqual(before);
      expect(h.channel.store.get('local', page.id)?.status).toBe(
        'session_ended',
      );
      expect(h.channel.store.auditTrail('local', page.id)).toContainEqual(
        expect.objectContaining({ event: 'closed', detail: 'session_ended' }),
      );
    });
    test('host proof, Device, raw operator and every generic consent authority cannot decide', async () => {
      const h = await fixture();
      const action = actionFor(h, kind);
      const page = await create(h, action);
      const before = snapshot(h);
      for (const authority of [
        'operator-credential',
        'device-consent-scope',
        'consent-session',
        'native-host',
        'operator-session',
      ] satisfies ConsentDecisionAuthority[]) {
        expect(
          await h.channel.store.decide(
            'local',
            page.id,
            'approved',
            page.nonce,
            authority,
            {
              sessionId: h.signed.session.sessionId,
              verify: async () => h.enrolled.passkey.id,
            },
          ),
        ).toMatchObject({ ok: false, reason: 'authority_required' });
      }
      for (const credential of [
        h.local.credential,
        h.other.credential,
        h.operator.credential,
      ]) {
        const response = await h.consent.request(`/consent/${page.id}/decide`, {
          method: 'POST',
          headers: {
            host: new URL(OUTSIDE_TEST_CONSENT).host,
            origin: OUTSIDE_TEST_CONSENT,
            cookie: `__Host-station-device=${credential}`,
            'x-station-host-proof': 'private-test-host-proof',
            'sec-fetch-site': 'same-origin',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            nonce: page.nonce,
            decision: 'approve',
            response: sign(h, page),
          }),
        });
        expect(response.status).toBe(404);
      }
      const secret = h.channel.store.decisionSessionSecretFor(
        'local',
        page.id,
      )!;
      const response = await h.consent.request(`/consent/${page.id}/decide`, {
        method: 'POST',
        headers: {
          host: new URL(OUTSIDE_TEST_CONSENT).host,
          origin: OUTSIDE_TEST_CONSENT,
          cookie: `station-consent=${secret}`,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          nonce: page.nonce,
          decision: 'approve',
          response: sign(h, page),
        }),
      });
      expect(response.status).toBe(404);
      expect(snapshot(h)).toEqual(before);
      expect(() =>
        new ConsentTransactionStore().create({
          tenantId: 'local',
          target: h.channel.store.get('local', page.id)!.target,
          description: h.channel.store.get('local', page.id)!.description,
          requester: { kind: 'host', id: 'host' },
          rateKey: 'host',
          revalidateTarget: async () => null,
          commitApproval: async () => {},
        }),
      ).toThrow('operator_action_requires_passkey_ceremony');
    });
  });

test('approval refuses to review a replacement Project at the selected slug', async () => {
  const h = await fixture();
  const flow = h.start();
  const approval = h.approval(flow);
  if (approval.operation !== 'approve') throw new Error('fixture');
  const action = {
    ...approval,
    project: {
      kind: 'project' as const,
      slug: 'alpha',
      expectedId: 'project-alpha',
    },
  };
  expect((await h.request(action)).status).toBe(202);
  h.projects.set('alpha', 'project-replacement');
  expect((await h.request(action)).status).toBe(409);
});

test('approval review binds selected Project/expiry/supersession and client metadata to the same host canonical target', async () => {
  const h = await fixture();
  const old = h.activate();
  const flow = h.start();
  const action = h.approval(flow);
  if (action.operation !== 'approve') throw new Error('fixture');
  const page = await create(h, action);
  expect(page.html).toContain('&lt;Client&gt;');
  expect(page.html).not.toContain('\u202e');
  expect(page.html).toContain('not proof of identity');
  expect(page.html).toContain(`<strong>${flow.comparisonCode}</strong>`);
  expect(page.html).toContain(
    'Check this matches the code shown where you started sign-in.',
  );
  expect(page.html.indexOf('Comparison code')).toBeLessThan(
    page.html.indexOf('Station resource'),
  );
  expect(page.html).toContain('<span>Alpha workspace</span>');
  expect(page.html).toContain('<span>alpha</span>');
  expect(page.html).not.toContain('project-alpha');
  expect(page.html).toContain('Unselected matching grant');
  expect(page.html).toContain('This installation will keep its access.');
  expect(page.html).toContain('completes sign-in');
  expect(page.html).not.toContain('code exchange');
  const base = h.channel.store.get('local', page.id)!.target.fingerprint;
  for (const variant of [
    { ...action, project: { kind: 'global' } },
    { ...action, expiresAt: h.clock.now + 2 * DAY },
    {
      ...action,
      supersessions: [
        {
          grantId: old.grant.grantId,
          expectedVersion: old.grant.version,
          expectedDigest: old.grant.digest,
        },
      ],
    },
  ]) {
    const changed = await create(h, variant as OutsideManagementAction);
    expect(
      h.channel.store.get('local', changed.id)!.target.fingerprint,
    ).not.toBe(base);
  }
  h.projectNames.set('project-alpha', 'Renamed Project');
  const renamed = await create(h, action);
  expect(renamed.html).toContain('<span>Renamed Project</span>');
  expect(h.channel.store.get('local', renamed.id)!.target.fingerprint).toBe(
    base,
  );
  const global = await create(h, { ...action, project: { kind: 'global' } });
  expect(global.html).toContain('Work outside Projects');
  const target = JSON.parse(base);
  expect(target).toMatchObject({
    clientId: h.client.id,
    redirectUri: flow.request.redirectUri,
    requestedScopes: ['station-control:full', 'station-control:read'],
    selectedScopes: ['station-control:read'],
    selectedAccessLevel: 'read-only',
    resource: `${OUTSIDE_TEST_APP}/mcp`,
    projectScope: { kind: 'project', projectId: 'project-alpha' },
    supersededGrants: [],
  });
  expect(
    h.management.review(action, {
      ...h.hostActor,
      kind: 'operator-passkey',
      id: h.enrolled.passkey.id,
    }).fingerprint,
  ).toBe(base);
});

test('grant change describes both Projects by their current display names', async () => {
  const h = await fixture();
  h.projectNames.set('project-alpha', 'Alpha workspace (alpha)');
  h.projectNames.set('project-beta', 'Alpha workspace (alpha)');
  const page = await create(h, actionFor(h, 'change'));
  expect(page.html).toContain('<span>Alpha workspace (alpha)</span>');
  const items = h.channel.store.get('local', page.id)!.description.items;
  expect(items).toEqual(
    expect.arrayContaining([
      { label: 'Before Project', detail: 'Alpha workspace (alpha)' },
      { label: 'Before Project slug', detail: 'alpha' },
      { label: 'Project', detail: 'Alpha workspace (alpha)' },
      { label: 'Project slug', detail: 'beta' },
    ]),
  );
  expect(page.html).not.toMatch(/project-alpha|project-beta|&quot;kind&quot;/);
});

test('approval keeps a Project lookalike separate from its real slug', async () => {
  const h = await fixture();
  h.projectNames.set('project-beta', 'Alpha workspace (alpha)');
  const action = h.approval(h.start());
  if (action.operation !== 'approve') throw new Error('fixture');
  const page = await create(h, {
    ...action,
    project: { kind: 'project', slug: 'beta' },
  });
  expect(h.channel.store.get('local', page.id)!.description.items).toEqual(
    expect.arrayContaining([
      { label: 'Project', detail: 'Alpha workspace (alpha)' },
      { label: 'Project slug', detail: 'beta' },
    ]),
  );
  expect(page.html).toContain('<span>Alpha workspace (alpha)</span>');
  expect(page.html).not.toContain('Alpha workspace (alpha) (beta)');
});

for (const [name, expected] of [
  [' \t\n ', '(unnamed)'],
  ['\u3164\uffa0\u115f\u1160', '(unnamed)'],
  ['\u200b\u200d\ufeff\u034f\u2800', '(unnamed)'],
  ['\u2028\u2029', '(unnamed)'],
  ['\u0300\u0301', '(unnamed)'],
  ['\u{1d159}', '(unnamed)'],
  ['\ue000\uf8ff', '(unnamed)'],
  ['\u0378', '(unnamed)'],
  ['\uffff', '(unnamed)'],
  ['Équipe 東京 ٣', 'Équipe 東京 ٣'],
  [
    'Station\u2028Station resource\u2029https://spoof.example.test',
    'StationStation resourcehttps://spoof.example.test',
  ],
] as const)
  test(`crafted client and Project name ${JSON.stringify(name)} is safely rendered`, async () => {
    const h = await fixture();
    const client = h.management.store.register({
      application_type: 'native',
      client_name: name,
      redirect_uris: ['http://127.0.0.1:43498/callback'],
    });
    h.projectNames.set('project-alpha', name);
    const page = await create(h, h.approval(h.start(client.id)));
    const description = h.channel.store.get('local', page.id)!.description;
    expect(
      description.items.find(
        (item) => item.label === 'Client name (unverified)',
      )?.detail,
    ).toBe(expected);
    expect(description.items).toContainEqual({
      label: 'Project',
      detail: expected,
    });
    expect(page.html).toContain(`<span>${expected}</span>`);
    expect(page.html).not.toMatch(
      /\u3164|\uffa0|\u115f|\u1160|\u200b|\u200d|\ufeff|\u034f|\u2800|\u2028|\u2029/u,
    );
  });

for (const operation of ['approve', 'deny'] as const)
  test(`${operation} refuses a redirect-policy ABA through the request fingerprint`, async () => {
    const h = await fixture();
    const action = actionFor(h, operation);
    const page = await create(h, action);
    for (const [index, change] of (['add', 'remove'] as const).entries())
      h.hostCommit({
        operation: 'origin',
        policy: 'redirect',
        action: change,
        origin: 'https://other.example.test',
        expectedRevision: index,
      });
    const response = await h.decide(page.id, page.nonce, sign(h, page));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'target_changed' });
    if (action.operation !== 'approve' && action.operation !== 'deny')
      throw new Error('fixture');
    expect(h.management.store.request(action.requestId)?.state).toBe('pending');
    expect(h.management.store.grants()).toHaveLength(0);
  });

test('Project slug reuse after review refuses at the actual passkey commit', async () => {
  const h = await fixture();
  const action = h.approval(h.start());
  const page = await create(h, action);
  h.projects.set('alpha', 'replacement-project');
  const response = await h.decide(page.id, page.nonce, sign(h, page));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'target_changed' });
  expect(h.management.store.grants()).toHaveLength(0);
});

test('remote callback warning and explicit supersession remain intent-only until code exchange', async () => {
  const h = await fixture();
  const old = h.activate();
  h.hostCommit({
    operation: 'origin',
    policy: 'redirect',
    action: 'add',
    origin: 'https://client.example.test',
    expectedRevision: 0,
  });
  const client = h.management.store.register({
    application_type: 'web',
    client_name: '<Client>',
    software_id: 'test-client',
    redirect_uris: ['https://client.example.test/callback'],
  });
  const flow = h.start(client.id, 'https://client.example.test/callback');
  const action = h.approval(flow);
  if (action.operation !== 'approve') throw new Error('fixture');
  action.supersessions = [
    {
      grantId: old.grant.grantId,
      expectedVersion: old.grant.version,
      expectedDigest: old.grant.digest,
    },
  ];
  const page = await create(h, action);
  expect(page.html).toContain(
    'Sends access to https://client.example.test, a remote site.',
  );
  expect(page.html).toContain(
    'This will disconnect this installation when the new login completes.',
  );
  expect(page.html).not.toContain('Full access permits');
  expect(page.html).toContain('Exact redirect URI (remote site)');
  expect(page.html).toContain(
    'a remote site.</div><div class="warning">Approval records intent only.',
  );
  expect(page.html.match(/Sends access to/g)).toHaveLength(1);
  expect((await h.decide(page.id, page.nonce, sign(h, page))).status).toBe(200);
  const decided = await h.consent.request(
    `${OUTSIDE_TEST_CONSENT}/consent/${page.id}`,
    {
      headers: {
        host: new URL(OUTSIDE_TEST_CONSENT).host,
        cookie: h.cookie,
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    },
  );
  expect(decided.status).toBe(409);
  expect(await decided.text()).toContain(
    'Access activates only when the requesting client completes sign-in.',
  );
  expect(h.channel.store.get('local', page.id)?.effect?.status).toBe(
    'approved-awaiting-exchange',
  );
  expect(
    h.management.store.access(old.tokens.accessToken, `${OUTSIDE_TEST_APP}/mcp`)
      ?.id,
  ).toBe(old.grant.grantId);
  const code = h.management.store.complete(
    flow.request.id,
    flow.ticket,
    flow.nonce,
  );
  const tokens = h.management.store.exchange({
    code: code.code,
    clientId: client.id,
    redirectUri: flow.request.redirectUri,
    resource: flow.request.resource,
    verifier: flow.verifier,
  });
  expect(
    h.management.store.access(
      old.tokens.accessToken,
      `${OUTSIDE_TEST_APP}/mcp`,
    ),
  ).toBeUndefined();
  expect(
    h.management.store.access(tokens.accessToken, `${OUTSIDE_TEST_APP}/mcp`)
      ?.selection.actor,
  ).toMatchObject({ kind: 'operator-passkey', id: h.enrolled.passkey.id });
  const grant = h.management
    .list(h.hostActor)
    .grants.find((g) => g.clientId === client.id)!;
  for (const operation of ['revoke', 'change'] as const) {
    const base = {
      grantId: grant.grantId,
      expectedVersion: grant.version,
      expectedDigest: grant.digest,
    };
    const next: OutsideManagementAction =
      operation === 'revoke'
        ? { operation, ...base }
        : {
            operation,
            ...base,
            project: { kind: 'global' },
            expiresAt: h.clock.now + DAY,
            accessLevel: 'read-only',
          };
    expect((await create(h, next)).html).toContain(
      'Sends access to https://client.example.test, a remote site.',
    );
  }
});

test('explicitly selected grants are disclosed even when software metadata does not match', async () => {
  const h = await fixture();
  const old = h.activate();
  const client = h.management.store.register({
    application_type: 'native',
    client_name: 'Different software',
    redirect_uris: ['http://127.0.0.1:43498/callback'],
  });
  const action = h.approval(h.start(client.id));
  if (action.operation !== 'approve') throw new Error('fixture');
  action.supersessions = [
    {
      grantId: old.grant.grantId,
      expectedVersion: old.grant.version,
      expectedDigest: old.grant.digest,
    },
  ];
  const page = await create(h, action);
  expect(page.html).toContain(old.grant.clientId);
  expect(page.html).toContain('Selected supersession');
  expect(page.html).toContain(
    'This will disconnect this installation when the new login completes.',
  );
});

test('strict route inputs, 32 KiB cap, origin and initiating-session isolation precede any consent mutation', async () => {
  const h = await fixture();
  const action = h.approval(h.start());
  for (const extra of [
    { origin: 'https://evil.example.test', 'sec-fetch-site': 'same-origin' },
    { origin: OUTSIDE_TEST_APP, 'sec-fetch-site': 'cross-site' },
  ])
    expect((await h.request(action, extra)).status).toBe(403);
  const path = h.pathFor(action);
  for (const body of [
    JSON.stringify({ action, extra: true }),
    JSON.stringify({ action: { ...action, accessLevel: 'full' } }),
    `{"action":${JSON.stringify(action)},"action":${JSON.stringify(action)}}`,
  ]) {
    expect(
      (
        await h.api.request(path, {
          method: 'POST',
          headers: {
            cookie: h.cookie,
            origin: OUTSIDE_TEST_APP,
            'sec-fetch-site': 'same-origin',
            'content-type': 'application/json',
          },
          body,
        })
      ).status,
    ).toBe(400);
  }
  expect(
    (
      await h.request(action, {
        cookie: `__Host-station-device=${h.other.credential}`,
      })
    ).status,
  ).toBe(403);
  const oversized = await h.api.request(path, {
    method: 'POST',
    headers: {
      cookie: h.cookie,
      origin: OUTSIDE_TEST_APP,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ action, padding: 'x'.repeat(32768) }),
  });
  expect(oversized.status).toBe(413);
  const page = await create(h, action);
  const deniedOrigin = await h.consent.request(`/consent/${page.id}/decide`, {
    method: 'POST',
    headers: {
      host: new URL(OUTSIDE_TEST_CONSENT).host,
      cookie: h.cookie,
      origin: OUTSIDE_TEST_APP,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      nonce: page.nonce,
      decision: 'approve',
      response: sign(h, page),
    }),
  });
  expect(deniedOrigin.status).toBe(403);
  const largeDecision = await h.consent.request(`/consent/${page.id}/decide`, {
    method: 'POST',
    headers: {
      host: new URL(OUTSIDE_TEST_CONSENT).host,
      cookie: h.cookie,
      origin: OUTSIDE_TEST_CONSENT,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ padding: 'x'.repeat(32768) }),
  });
  expect(largeDecision.status).toBe(413);
  expect(h.channel.store.get('local', page.id)?.status).toBe('pending');
  const inventory = await h.api.request('/api/outside-agent/clients', {
    headers: { cookie: h.cookie },
  });
  expect(JSON.stringify(await inventory.json())).not.toContain(
    h.management.store.pending()[0]!.comparisonCode,
  );
  expect(
    (
      await h.api.request(`/api/outside-agent/transactions/${page.id}`, {
        headers: { cookie: `__Host-station-device=${h.other.credential}` },
      })
    ).status,
  ).toBe(403);
});

test('a paired Device receives an operator sign-in route without outside client data', async () => {
  const h = await fixture();
  const pending = h.start();
  const response = await h.api.request('/api/outside-agent/clients', {
    headers: { authorization: `Bearer ${h.other.credential}` },
  });
  expect(response.status).toBe(403);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({
    error: 'operator_session_required',
    signInUrl: `${OUTSIDE_TEST_CONSENT}/operator/sign-in`,
  });
  const signed = await h.api.request('/api/outside-agent/clients', {
    headers: { cookie: h.cookie },
  });
  expect(signed.status).toBe(200);
  expect(await signed.json()).toMatchObject({
    pending: [expect.objectContaining({ requestId: pending.request.id })],
  });
});

test('operator inventory keeps current grants when retained history exceeds the page', async () => {
  const h = await fixture();
  const store = h.management.store;
  const resource = `${OUTSIDE_TEST_APP}/mcp`;
  const activate = () => {
    const { tokens } = h.activate();
    const grant = store.access(tokens.accessToken, resource);
    if (!grant) throw new Error('fixture did not activate a grant');
    return grant;
  };
  const active = activate();
  const ended: string[] = [];
  for (let index = 0; index < 51; index += 1) {
    h.clock.now += 1;
    const grant = activate();
    store.revoke(grant.id, grant.version);
    ended.push(grant.id);
  }
  const inventory = await h.api.request('/api/outside-agent/clients', {
    headers: { cookie: h.cookie },
  });
  expect(inventory.status).toBe(200);
  expect(await inventory.json()).toMatchObject({
    olderGrantsOmitted: true,
    grants: [
      { grantId: active.id },
      ...ended
        .slice(1)
        .reverse()
        .map((grantId) => ({ grantId })),
    ],
  });
});

async function expectSameResponse(actual: Response, expected: Response) {
  expect(actual.status).toBe(expected.status);
  expect(Buffer.from(await actual.arrayBuffer())).toEqual(
    Buffer.from(await expected.arrayBuffer()),
  );
  expect(JSON.stringify([...actual.headers])).toBe(
    JSON.stringify([...expected.headers]),
  );
}

test.each(kinds)(
  'native routes hide guarded %s transactions without audit or domain writes (#4164)',
  async (kind) => {
    const h = await fixture();
    h.api.route(
      '/api/consent',
      createConsentNativeRoutes({ consentChannel: h.channel }),
    );
    const page = await create(h, actionFor(h, kind));
    const before = snapshot(h);
    const transaction = h.channel.store.get('local', page.id);
    const audit = structuredClone(h.channel.store.auditTrail('local', page.id));
    for (const credential of [
      h.local.credential,
      h.device.credential,
      undefined,
    ]) {
      for (const route of ['native-review', 'native-decide']) {
        for (const decision of route === 'native-decide'
          ? ['approve', 'deny']
          : ['approve']) {
          const init = {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(credential ? { authorization: `Bearer ${credential}` } : {}),
            },
            body: JSON.stringify({ decision, nonce: page.nonce }),
          };
          const unknown = await h.api.request(
            `/api/consent/requests/unknown-id/${route}`,
            init,
          );
          expect(unknown.status).toBe(
            credential === h.local.credential ? 404 : 403,
          );
          const guarded = await h.api.request(
            `/api/consent/requests/${page.id}/${route}`,
            init,
          );
          await expectSameResponse(guarded, unknown);
          expect(h.channel.store.auditTrail('local', page.id)).toEqual(audit);
          expect(h.channel.store.get('local', page.id)).toEqual(transaction);
          expect(snapshot(h)).toEqual(before);
        }
      }
    }
  },
);

test('real runtime admission hides an outside registration without a passkey ceremony from native consent', async () => {
  const { security, channel } = await fixture();
  const { app } = await createVoltAgentApp(
    {
      agentRegistry: AgentRegistry.getInstance(),
      workflowRegistry: WorkflowRegistry.getInstance(),
      triggerRegistry: TriggerRegistry.getInstance(),
    },
    { configureFullApp: () => {} },
  );
  configureRuntimeHttp({
    app,
    logger: createLogger({
      name: 'outside-registration-guard',
      level: 'error',
    }),
    eventBus: new EventBus(),
    security: {
      verifyCredential: (credential, request) =>
        request
          ? security.authorizeCredential(credential, request)
          : security.verifyCredential(credential),
      recognizeCredential: (credential) =>
        security.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        security.resolveGrantedScope(credential),
      resolveCredentialAuthority: (credential) =>
        security.identifyDevice(credential) ? 'device-credential' : undefined,
      resolveCredentialDeviceId: (credential) =>
        security.identifyDevice(credential)?.id,
      resolveCredentialLocality: (credential) =>
        security.credentialLocality(credential),
      resolveCredentialMintKind: (credential) =>
        security.credentialMintKind(credential),
    },
  });
  app.route(
    '/api/consent',
    createConsentNativeRoutes({ consentChannel: channel }),
  );

  const pairing = security.devicePairing;
  const offer = pairing.createOffer({
    endpoint: OUTSIDE_TEST_APP,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  });
  const pending = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Local desktop',
    source: 'pairing-code',
    requesterPosition: 'unproven',
  });
  pairing.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    undefined,
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  const { credential } = pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
    locality: 'home-possession',
    mintKind: 'local-grant',
  });
  const nativeRequest = (id: string, operation: string, body: unknown) =>
    app.request(`${OUTSIDE_TEST_APP}/api/consent/requests/${id}/${operation}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const create = (kind: string) => {
    const target = { kind, subject: 'fixture', fingerprint: 'revision-1' };
    const commitApproval = vi.fn(async () => {});
    const created = channel.store.create({
      tenantId: channel.tenantId,
      target,
      description: {
        title: 'Review',
        summary: 'Review the change',
        items: [],
        approveLabel: 'Approve',
        denyLabel: 'Deny',
      },
      requester: { kind: 'local-operator', id: 'fixture' },
      rateKey: 'local-operator',
      revalidateTarget: async () => target,
      commitApproval,
    });
    if (!created.ok) throw new Error('consent fixture was refused');
    return { id: created.transaction.id, commitApproval };
  };

  const ordinary = create('plugin-trusted-permissions');
  const review = await nativeRequest(ordinary.id, 'native-review', {});
  expect(review.status).toBe(200);
  const body = await review.json();
  if (
    !isObjectRecord(body) ||
    !isObjectRecord(body.review) ||
    typeof body.review.nonce !== 'string'
  )
    throw new Error('Native consent review did not return a nonce');
  const decided = await nativeRequest(ordinary.id, 'native-decide', {
    decision: 'approve',
    nonce: body.review.nonce,
  });
  expect(decided.status).toBe(200);
  expect(ordinary.commitApproval).toHaveBeenCalledOnce();

  const guarded = create('outside-agent-registration');
  const guardedReview = channel.store.renderReview(
    channel.tenantId,
    guarded.id,
    'native-host',
  );
  if (!guardedReview.ok) throw new Error('guarded nonce fixture was refused');
  const before = structuredClone(
    channel.store.auditTrail(channel.tenantId, guarded.id),
  );
  for (const [operation, body] of [
    ['native-review', {}],
    ['native-decide', { decision: 'approve', nonce: guardedReview.nonce }],
  ] as const) {
    const unknown = await nativeRequest('unknown-id', operation, body);
    expect(unknown.status).toBe(404);
    await expectSameResponse(
      await nativeRequest(guarded.id, operation, body),
      unknown,
    );
  }
  expect(guarded.commitApproval).not.toHaveBeenCalled();
  expect(channel.store.get(channel.tenantId, guarded.id)?.status).toBe(
    'pending',
  );
  expect(channel.store.auditTrail(channel.tenantId, guarded.id)).toEqual(
    before,
  );
});

test('ordinary and unknown ids retain base handler ordering, response bytes and refusal telemetry', async () => {
  const h = await fixture();
  const target = {
    kind: 'plugin-trusted-permissions',
    subject: 'demo',
    fingerprint: 'v1',
  };
  const ordinary = h.channel.store.create({
    tenantId: 'local',
    target,
    description: {
      title: 'Ordinary review',
      summary: 'Review',
      items: [],
      approveLabel: 'Approve',
      denyLabel: 'Deny',
    },
    requester: { kind: 'plugin-ui', id: 'demo' },
    rateKey: 'ordinary',
    revalidateTarget: async () => target,
    commitApproval: vi.fn(),
  });
  if (!ordinary.ok) throw new Error('ordinary consent fixture');
  const id = ordinary.transaction.id;
  const pendingHead = createConsentApp({
    channel: h.channel,
    credentials: h.security,
    sessions: h.sessions,
  });
  const pendingHeaders = {
    host: new URL(OUTSIDE_TEST_CONSENT).host,
    cookie: `__Host-station-device=${h.operator.credential}`,
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  };
  // Fix only the two render nonces so successful live reviews compare byte for byte.
  vi.mocked(randomBytes).mockImplementationOnce((size) =>
    Buffer.alloc(size, 90),
  );
  const headReview = await pendingHead.request(
    `${OUTSIDE_TEST_CONSENT}/consent/${id}`,
    { headers: pendingHeaders },
  );
  expect(headReview.status).toBe(200);
  vi.mocked(randomBytes).mockImplementationOnce((size) =>
    Buffer.alloc(size, 90),
  );
  const baseReview = await h.consent.request(
    `${OUTSIDE_TEST_CONSENT}/consent/${id}`,
    { headers: pendingHeaders },
  );
  await expectSameResponse(headReview, baseReview);
  // A closed ordinary review has stable response bytes, without masking a nonce.
  const rendered = h.channel.store.renderReview('local', id);
  if (!rendered.ok) throw new Error('ordinary review fixture');
  expect(
    await h.channel.store.decide(
      'local',
      id,
      'denied',
      rendered.nonce,
      'operator-credential',
    ),
  ).toMatchObject({ ok: true });
  const logger = createLogger({ name: 'consent-parity', level: 'error' });
  const warn = vi.spyOn(logger, 'warn');
  const metric = vi.spyOn(consentDecisionOps, 'add');
  const head = createConsentApp({
    channel: h.channel,
    credentials: h.security,
    sessions: h.sessions,
    logger,
  });
  // registerConsentRoutes is the unchanged base handler composition, without the release view.
  for (const cookie of [
    undefined,
    `__Host-station-device=${h.operator.credential}`,
    `__Host-station-device=${h.other.credential}`,
    '__Host-station-device=malformed; station-consent=bad',
  ]) {
    for (const navigation of [false, true]) {
      for (const method of ['GET', 'POST']) {
        const headers = {
          host: new URL(OUTSIDE_TEST_CONSENT).host,
          origin: OUTSIDE_TEST_CONSENT,
          ...(cookie ? { cookie } : {}),
          ...(navigation
            ? {
                'sec-fetch-mode': 'navigate',
                'sec-fetch-dest': 'document',
                'sec-fetch-site': 'same-origin',
                'sec-fetch-user': '?1',
              }
            : {}),
          'content-type': 'application/x-www-form-urlencoded',
        };
        const init = {
          method,
          headers,
          ...(method === 'POST'
            ? { body: 'decision=approve&nonce=unused' }
            : {}),
        };
        for (const candidate of [id, 'unknown-id']) {
          const url = `${OUTSIDE_TEST_CONSENT}/consent/${candidate}${method === 'POST' ? '/decide' : ''}`;
          await expectSameResponse(
            await head.request(url, init),
            await h.consent.request(url, init),
          );
        }
        if (!cookie || cookie.includes('malformed') || !navigation) {
          const path = (candidate: string) =>
            `${OUTSIDE_TEST_CONSENT}/consent/${candidate}${method === 'POST' ? '/decide' : ''}`;
          await expectSameResponse(
            await head.request(path(id), init),
            await head.request(path('unknown-id'), init),
          );
        }
      }
    }
  }
  // These unknown-id submissions must still reach the ordered refusal owner.
  for (const navigation of [false, true]) {
    warn.mockClear();
    metric.mockClear();
    const reason = navigation ? 'unauthenticated' : 'fetch_metadata';
    const response = await head.request(
      `${OUTSIDE_TEST_CONSENT}/consent/unknown-id/decide`,
      {
        method: 'POST',
        headers: {
          host: new URL(OUTSIDE_TEST_CONSENT).host,
          origin: OUTSIDE_TEST_CONSENT,
          ...(navigation
            ? {
                'sec-fetch-mode': 'navigate',
                'sec-fetch-dest': 'document',
                'sec-fetch-site': 'same-origin',
                'sec-fetch-user': '?1',
              }
            : {}),
        },
      },
    );
    expect(response.status).toBe(403);
    expect(metric).toHaveBeenCalledExactlyOnceWith(1, {
      result: 'refused',
      reason,
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith('Consent decision refused', {
      id: 'unknown-id',
      reason,
    });
  }
});

test('compiled guard refuses new consent review/decision routes with no nonce, audit or domain writes', async () => {
  const h = await fixture();
  for (const kind of kinds) {
    const action = actionFor(h, kind);
    const page = await create(h, action);
    const before = snapshot(h);
    const audit = [...h.channel.store.auditTrail('local', page.id)];
    const assertion = sign(h, page);
    for (const spelling of [`/consent/${page.id}`, `/%63onsent/${page.id}`]) {
      for (const cookie of [
        undefined,
        h.cookie,
        `__Host-station-device=${h.operator.credential}`,
        `station-consent=${h.channel.store.decisionSessionSecretFor('local', page.id)}`,
        `__Host-station-device=${h.other.credential}`,
        '__Host-station-device=malformed; station-consent=bad',
      ]) {
        for (const navigation of [false, true]) {
          for (const method of ['GET', 'POST', 'HEAD']) {
            for (const encoding of method === 'POST'
              ? ['json', 'form']
              : ['none']) {
              const suffix = method === 'POST' ? '/decide' : '';
              const headers = {
                host: new URL(OUTSIDE_TEST_CONSENT).host,
                origin: OUTSIDE_TEST_CONSENT,
                ...(cookie ? { cookie } : {}),
                ...(navigation
                  ? {
                      'sec-fetch-mode': 'navigate',
                      'sec-fetch-dest': 'document',
                      'sec-fetch-site': 'same-origin',
                      'sec-fetch-user': '?1',
                    }
                  : {}),
                'content-type':
                  encoding === 'form'
                    ? 'application/x-www-form-urlencoded'
                    : 'application/json',
              };
              const init = {
                method,
                headers,
                ...(method === 'POST'
                  ? {
                      body:
                        encoding === 'form'
                          ? new URLSearchParams({
                              nonce: page.nonce,
                              decision: 'approve',
                            }).toString()
                          : JSON.stringify({
                              nonce: page.nonce,
                              decision: 'approve',
                              response: assertion,
                            }),
                    }
                  : {}),
              };
              const hidden = await h.releasedConsent.request(
                `${OUTSIDE_TEST_CONSENT}${spelling}${suffix}`,
                init,
              );
              const unknown = await h.releasedConsent.request(
                `${OUTSIDE_TEST_CONSENT}/consent/unknown-id${suffix}`,
                init,
              );
              const baseUnknown = await h.consent.request(
                `${OUTSIDE_TEST_CONSENT}/consent/unknown-id${suffix}`,
                init,
              );
              await expectSameResponse(unknown.clone(), baseUnknown);
              expect([403, 404]).toContain(unknown.status);
              expect(hidden.status).toBe(unknown.status);
              expect(Buffer.from(await hidden.arrayBuffer())).toEqual(
                Buffer.from(await unknown.arrayBuffer()),
              );
              expect(JSON.stringify([...hidden.headers])).toBe(
                JSON.stringify([...unknown.headers]),
              );
              for (const header of [
                'content-security-policy',
                'x-content-type-options',
                'cache-control',
                'referrer-policy',
                'cross-origin-opener-policy',
              ])
                expect(hidden.headers.get(header), header).toBeTruthy();
            }
          }
        }
      }
    }
    expect(h.channel.store.auditTrail('local', page.id)).toEqual(audit);
    expect(snapshot(h)).toEqual(before);
    expect(
      (
        await h.releasedApi.request(h.pathFor(action), {
          method: 'POST',
          headers: {
            cookie: h.cookie,
            origin: OUTSIDE_TEST_APP,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ action }),
        })
      ).status,
    ).toBe(404);
  }
});

test('every literal outside consent route has an explicit declared scope; consent listener keeps its existing leaves', async () => {
  const h = await fixture();
  for (const route of h.api.routes.filter((r) => r.method !== 'ALL')) {
    expect(
      requiredPairingScope(route.method, route.path),
      `${route.method} ${route.path}`,
    ).toBe('access:manage');
    expect(
      isLeafScopeDeclared(route.method, route.path),
      `${route.method} ${route.path}`,
    ).toBe(true);
  }
  const listener = new Hono();
  registerConsentRoutes(listener, {
    channel: h.channel,
    credentials: h.security,
    sessions: h.sessions,
  });
  expect(
    listener.routes.some(
      (r) => r.method === 'POST' && r.path === '/consent/:id/decide',
    ),
  ).toBe(true);
});

for (const policy of ['redirect', 'cors'] as const)
  test(`${policy} policy revision alone invalidates an otherwise identical review`, async () => {
    const h = await fixture();
    const action: OutsideManagementAction = {
      operation: 'origin',
      policy,
      action: 'add',
      origin: 'https://client.example.test',
      expectedRevision: 0,
    };
    const page = await create(h, action);
    h.hostCommit({
      operation: 'origin',
      policy,
      action: 'add',
      origin: 'https://other.example.test',
      expectedRevision: 0,
    });
    h.hostCommit({
      operation: 'origin',
      policy,
      action: 'remove',
      origin: 'https://other.example.test',
      expectedRevision: 1,
    });
    expect(h.management.store.policy(policy)).toMatchObject({
      origins: [],
      revision: 2,
    });
    const response = await h.decide(page.id, page.nonce, sign(h, page));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'target_changed' });
    expect(h.management.store.policy(policy)).toMatchObject({
      origins: [],
      revision: 2,
    });
  });
