import {
  WRITTEN_FOR_HEADER,
  WRITTEN_FOR_SOMEBODY_ELSE_CODE,
} from '@kontourai/station-contracts/application-session';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { registerOperatorOwnerSource } from '../../../services/identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { installWrittenForGuard } from '../written-for-guard.js';

const alice = humanPrincipal('fixture', 'älice', 'Alice');
const bob = humanPrincipal('fixture', 'bob', 'Bob');

function station(here: typeof alice | 'conflict' | 'nobody' | 'passkey') {
  const app = new Hono();
  const done = vi.fn();
  app.use('*', async (c, next) => {
    if (here !== 'nobody')
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        authority:
          here === 'passkey' ? 'operator-session' : 'device-credential',
        credential: 'device',
      } as Parameters<typeof setRuntimeAuthenticatedRequestPrincipal>[1]);
    await next();
  });
  installWrittenForGuard(app, {
    resolveRequestPrincipal: () => {
      if (typeof here === 'string') throw new Error('unresolved');
      return here;
    },
  });
  app.all('*', (c) => {
    done();
    return here === 'nobody' ? c.body(null, 401) : c.body(null, 204);
  });
  const send = (
    writtenFor?: string,
    method = 'POST',
    path = '/api/words',
    raw = writtenFor && encodeURIComponent(writtenFor),
  ) =>
    app.request(path, {
      method,
      headers: raw === undefined ? {} : { [WRITTEN_FOR_HEADER]: raw },
    });
  return { done, send };
}

test('a write for somebody else is refused before its route', async () => {
  for (const here of [bob, 'conflict'] as const) {
    const { done, send } = station(here);
    const refused = await send(alice.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      success: false,
      code: WRITTEN_FOR_SOMEBODY_ELSE_CODE,
    });
    expect(done).not.toHaveBeenCalled();
  }
});

test('the same person, a read, a sign-in and a write without a name go on', async () => {
  const same = station(alice);
  expect((await same.send(alice.id)).status).toBe(204);
  const other = station(bob);
  expect((await other.send(alice.id, 'GET')).status).toBe(204);
  expect(
    (await other.send(alice.id, 'POST', '/api/account-auth/sign-in')).status,
  ).toBe(204);
  expect((await other.send()).status).toBe(204);
  expect(
    (await other.send(alice.id, 'POST', '/api/account-authority')).status,
  ).toBe(409);
});

test('the owner’s own login that became the owner is still the same person', async () => {
  const login = 'human:tailscale-serve:owner@example.test';
  const owner = { ...alice, id: LOCAL_OPERATOR_PRINCIPAL_ID };
  const answered = new Set<string>();
  registerOperatorOwnerSource({
    isOperatorOwned: (id) => answered.has(id),
    operatorOwnedIds: () => [...answered],
  });
  try {
    const { done, send } = station(owner);
    // Not answered yet: a login of somebody else, as far as Station knows.
    expect((await send(login)).status).toBe(409);
    // "It's me."
    answered.add(login);
    expect((await send(login)).status).toBe(204);
    expect(done).toHaveBeenCalledOnce();
    // The page's next look names the owner, and that holds too.
    expect((await send(LOCAL_OPERATOR_PRINCIPAL_ID)).status).toBe(204);
    // An account stays a person of its own, the owner's too.
    expect((await send(bob.id)).status).toBe(409);
    expect((await station(bob).send(login)).status).toBe(409);
  } finally {
    registerOperatorOwnerSource(undefined);
  }
});

test('a name that cannot be read is nobody’s', async () => {
  const { done, send } = station(alice);
  const broken = await send(undefined, 'POST', '/api/words', '%E0%A4%A');
  expect(broken.status).toBe(409);
  expect(done).not.toHaveBeenCalled();
});

test('the operator’s passkey session goes on, though it names no person', async () => {
  const { done, send } = station('passkey');
  expect((await send(alice.id)).status).toBe(204);
  expect(done).toHaveBeenCalledOnce();
});

test('a name alone gives no access', async () => {
  const { send } = station('nobody');
  expect((await send(alice.id)).status).toBe(401);
});
