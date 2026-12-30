import { ACCOUNT_AUTHENTICATION_FAILURE_HEADER } from '@kontourai/station-contracts/application-session';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { installAccountBoundDeviceGate } from '../account-bound-device-gate.js';

type Account =
  | { kind: 'absent' }
  | { kind: 'invalid'; reason: string }
  | undefined;

/** A browser approved without an account, whose request reached the gate. */
async function read(account: Account) {
  const app = new Hono();
  installAccountBoundDeviceGate(app as never, {
    identifyDevice: () => undefined,
    identifyIngress: () => null as never,
    deploymentAuthentication: {
      service: {
        hasCredential: () => account?.kind === 'invalid',
        current: () => account,
        resolvePrincipal: () => undefined,
      },
    },
  });
  app.get('/api/projects', (c) => c.json({ reached: true }));
  return app.request('/api/projects');
}

test('an account that ended after admission is refused as the account’s, so the browser keeps what it saved', async () => {
  const ended = await read({ kind: 'invalid', reason: 'revoked' });
  expect(ended.status).toBe(401);
  expect(ended.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
    'account',
  );
  expect(await ended.json()).toEqual({
    error: { code: 'account_authentication_invalid' },
  });
});

test.each([undefined, { kind: 'absent' } as const])(
  'a request without an account passes unmarked (%o)',
  async (account) => {
    const admitted = await read(account);
    expect(admitted.status).toBe(200);
    expect(admitted.headers.has(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
      false,
    );
  },
);
