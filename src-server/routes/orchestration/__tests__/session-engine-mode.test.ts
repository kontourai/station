import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createSessionEngineModeRoutes } from '../session-engine-mode.js';

function fixture({
  owner = true,
  person = true,
  current = (): boolean => true,
  fullAccess = false,
}: {
  owner?: boolean;
  person?: boolean;
  current?: () => boolean;
  fullAccess?: boolean;
} = {}) {
  const apply = vi.fn(
    async (
      _id: string,
      modeId: string,
      access: { mayGrantFullAccess(): boolean },
    ) =>
      modeId === 'full-access' && !access.mayGrantFullAccess()
        ? { state: 'refused' as const, reason: 'permission-required' as const }
        : { state: 'applied' as const, modeId },
  );
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: person ? 'credential' : 'internal',
      credential: 'engine-mode-test',
      authority: 'device-credential',
      deviceId: 'engine-mode-test',
      deviceKind: 'device',
      source: 'bearer',
    });
    if (fullAccess) setGrantedPairingScope(c, 'approval:full-access');
    await next();
  });
  app.route(
    '/',
    createSessionEngineModeRoutes({
      orchestration: {
        canUserMutateSession: () => owner,
        setLiveEngineMode: apply,
      },
      authority: () =>
        sessionReadAuthorityFromRequest(
          'human:test:owner',
          undefined,
          undefined,
        ),
      current,
    }),
  );
  return {
    apply,
    post: (body: unknown) =>
      app.request('/sessions/exact/engine-mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}

test('a person can apply an advertised engine mode without a send', async () => {
  const f = fixture();
  const result = await f.post({ modeId: 'plan' });
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({
    success: true,
    data: { state: 'applied', modeId: 'plan' },
  });
  expect(f.apply).toHaveBeenCalledExactlyOnceWith('exact', 'plan', {
    current: expect.any(Function),
    mayGrantFullAccess: expect.any(Function),
  });
});

test.each([{ owner: false }, { person: false }])(
  'refuses without reaching the live adapter: %j',
  async (options) => {
    const f = fixture(options);
    const response = await f.post({ modeId: 'plan' });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'session-unavailable',
    });
    expect(f.apply).not.toHaveBeenCalled();
  },
);

test('malformed picks never reach the live adapter', async () => {
  const f = fixture();
  expect((await f.post({ modeId: 'plan', threadId: 'another' })).status).toBe(
    400,
  );
  expect(f.apply).not.toHaveBeenCalled();
});

test('does not return the applied mode if request authority expires during the mutation', async () => {
  let authorized = true;
  const f = fixture({ current: () => authorized });
  f.apply.mockImplementationOnce(async (_id, modeId) => {
    authorized = false;
    return { state: 'applied', modeId };
  });
  const response = await f.post({ modeId: 'plan' });
  expect(await response.json()).toEqual({
    success: true,
    data: { state: 'indeterminate' },
  });
});

test.each([
  { fullAccess: false, managed: false, state: 'refused' },
  { fullAccess: true, managed: false, state: 'applied' },
  { fullAccess: true, managed: true, state: 'refused' },
])(
  'checks the grant and managed ceiling before applying full access: %j',
  async ({ fullAccess, managed, state }) => {
    if (managed) {
      const parsed = parseManagedPolicyDocument({
        schemaVersion: 1,
        organization: 'Fixture',
        limits: { maxApprovalMode: 'ask' },
      });
      if (!parsed.ok) throw Error(JSON.stringify(parsed.problems));
      installManagedApprovalCeiling({
        summary: summarizeManagedPolicy(parsed.document),
      });
    }
    try {
      const f = fixture({ fullAccess });
      const response = await f.post({ modeId: 'full-access' });
      expect(await response.json()).toEqual({
        success: true,
        data:
          state === 'applied'
            ? { state, modeId: 'full-access' }
            : { state, reason: 'permission-required' },
      });
    } finally {
      installManagedApprovalCeiling(null);
    }
  },
);
