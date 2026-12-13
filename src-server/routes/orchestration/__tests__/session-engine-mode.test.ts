import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createSessionEngineModeRoutes } from '../session-engine-mode.js';

function fixture({ owner = true, person = true } = {}) {
  const apply = vi.fn(async (_id: string, modeId: string) => ({
    state: 'applied' as const,
    modeId,
  }));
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
      current: () => true,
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
    expect((await f.post({ modeId: 'plan' })).status).toBe(404);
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
