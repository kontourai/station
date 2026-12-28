import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACCOUNT_AUTHENTICATION_FAILURE_HEADER,
  APPLICATION_SESSION_HEADER,
  APPLICATION_SESSION_NATIVE_HEADER,
  APPLICATION_SESSION_NATIVE_PROOF_HEADER,
} from '@kontourai/station-contracts/application-session';
import { DEPLOYMENT_AUTHENTICATION_BASE_PATH } from '@kontourai/station-contracts/deployment-authentication';
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, describe, expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { createDeploymentAuthenticationRoutes } from '../../../routes/system/deployment-authentication-routes.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { isOperatorOwnProof } from '../../../security/operator-own-proof.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_PEER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { EventBus } from '../../orchestration/event-bus.js';
import {
  loadDeploymentAuthentication,
  readDeploymentAuthenticationConfiguration,
} from '../deployment-authentication-loader.js';
import { deploymentAccountPrincipal } from '../deployment-authentication-service.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const origin = 'https://station.example.test';
const REVOKED_BROWSER = 'r'.repeat(43);
const APPROVED_BROWSER = 'a'.repeat(43);
const MEMBER_BROWSER = 'm'.repeat(43);

// Match resolveCredentialAuthority in runtime-routes.ts for the verified operator and devices.
function credentialAuthority(value: string) {
  if (value === 'fixture-operator') return 'operator-credential';
  if (value === APPROVED_BROWSER || value === MEMBER_BROWSER)
    return 'device-credential';
  return undefined;
}

const from = (address: string) => ({
  incoming: { socket: { remoteAddress: address } },
});

async function harness(enabled = true, ownerProof = false) {
  const homeDirectory = await mkdtemp(join(tmpdir(), 'station-auth-contract-'));
  roots.push(homeDirectory);
  const modulePath = join(homeDirectory, 'fixture-provider.mjs');
  // Test-only external implementer: only the public factory/Fetch contract,
  // loaded by the same operator-module loader the real Station uses.
  await writeFile(
    modulePath,
    `
export async function createStationAuthenticationProvider(host) {
  let revoked = false;
  return {
    version: 'station.authentication/v1',
    issuer: 'urn:station:' + host.stationId,
    displayName: 'Disposable test account provider',
    sessionCookies: ['fixture_account'],
    endpoints: [
      {path:'/login',methods:['POST'],operation:'begin-login'},
      {path:'/logout',methods:['POST'],operation:'logout'},
      {path:'/callback',methods:['GET'],operation:'callback'}
    ],
    async authenticate(request) {
      if ('body' in request || 'json' in request) throw new Error('Verifier received a destination body');
      const cookie = request.headers.get('cookie')?.split(';')
        .map(entry => entry.trim())
        .find(entry => entry.startsWith('fixture_account='));
      if (!cookie) return {kind:'absent'};
      if (cookie.startsWith('fixture_account=pending')) return new Promise(() => {});
      if (cookie === 'fixture_account=outage') throw new Error('PRIVATE_PROVIDER_FAILURE');
      if (!['fixture_account=valid', 'fixture_account=second'].includes(cookie) || revoked) return {kind:'invalid',reason:'revoked'};
      return {kind:'authenticated',session:{
        subject:cookie === 'fixture_account=second' ? 'teammate' : 'person-opaque',displayName:'Fixture Person',sessionId:cookie === 'fixture_account=second' ? 'second-record' : 'non-secret-record',
        authenticatedAt:new Date(Date.now()-1000).toISOString(),
        expiresAt:new Date(Date.now()+60000).toISOString(),contacts:[]
      }};
    },
    async handle(request) {
      globalThis.__fixtureProviderCalls = (globalThis.__fixtureProviderCalls ?? 0) + 1;
      if (new URL(request.url).pathname.endsWith('/logout')) revoked = true;
      return Response.json({accepted:true},{headers:{'Set-Cookie':'fixture_account=valid; Secure; HttpOnly; SameSite=Lax; Path=/'}});
    }
  };
}
`,
  );
  const authentication = await loadDeploymentAuthentication(
    enabled ? { modulePath, publicOrigin: origin } : undefined,
    { stationId: 'fixture-station', homeDirectory },
  );
  // As the runtime installs it on a personal Station.
  if (ownerProof)
    authentication?.service.installOperatorProof((request) =>
      isOperatorOwnProof(request, { hosted: false }),
    );
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({
      name: 'deployment-authentication-test',
      level: 'error',
    }),
    eventBus: new EventBus(),
    security: {
      deploymentAuthentication: authentication?.service,
      allowedOrigins: [origin],
      verifyCredential: (value) => credentialAuthority(value) !== undefined,
      resolveCredentialAuthority: credentialAuthority,
      resolveGrantedScope: () => DEFAULT_GRANT_PAIRING_SCOPE,
      recognizeRevokedCredential: (value) => value === REVOKED_BROWSER,
    },
  });
  app.route(
    DEPLOYMENT_AUTHENTICATION_BASE_PATH,
    createDeploymentAuthenticationRoutes(
      authentication && { ...authentication, stationName: () => 'Studio' },
    ),
  );
  app.get('/api/projects', (c) => c.json({ privateProjects: true }));
  app.post('/api/projects', async (c) =>
    c.json({ received: await c.req.json() }),
  );
  return { app, authentication, modulePath, homeDirectory };
}

describe('operator authentication module through production HTTP composition', () => {
  test('routes native continuation to its own resolver and rejects mixed or unsupported proof headers', async () => {
    const unsupported = await harness();
    const native = {
      [APPLICATION_SESSION_NATIVE_HEADER]: 'native-credential',
      [APPLICATION_SESSION_NATIVE_PROOF_HEADER]: 'native-proof',
      Authorization: 'Bearer fixture-operator',
    };
    expect(
      (
        await unsupported.app.request(`${origin}/api/projects`, {
          headers: native,
        })
      ).status,
    ).toBe(401);
    const { app, authentication } = await harness();
    const principal = deploymentAccountPrincipal(
      'urn:station:fixture-station',
      'person-opaque',
      'Fixture Person',
    );
    let nativeCalls = 0;
    authentication!.service.installContinuationResolver({
      authenticate: async () => ({
        kind: 'invalid',
        reason: 'invalid-credential',
      }),
      authenticateNative: async () => {
        nativeCalls++;
        return {
          kind: 'authenticated',
          issuer: 'urn:station:fixture-station',
          principal,
          session: {
            subject: 'person-opaque',
            displayName: 'Fixture Person',
            sessionId: 'server-owned-session-record',
            authenticatedAt: new Date(Date.now() - 1000).toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            contacts: [],
          },
        };
      },
      transferRequest: () => {},
      revoke: async () => {},
    });
    expect(
      (await app.request(`${origin}/api/projects`, { headers: native })).status,
    ).toBe(200);
    expect(nativeCalls).toBe(2);
    expect(
      (
        await app.request(`${origin}/api/projects`, {
          headers: {
            ...native,
            [APPLICATION_SESSION_HEADER]: 'browser-credential',
          },
        })
      ).status,
    ).toBe(401);
    expect(nativeCalls).toBe(2);
    const solo = await harness(false);
    expect(
      (await solo.app.request(`${origin}/api/projects`, { headers: native }))
        .status,
    ).toBe(401);
  });
  test('two guests behind one peer have separate session read budgets and retain the sign-in path', async () => {
    const { app } = await harness();
    const session = (id: string) =>
      app.request(`${origin}/api/account-auth/session`, {
        headers: { cookie: `fixture_account=${id}` },
      });
    for (let i = 0; i < 240; i++) {
      expect((await session('valid')).status).toBe(200);
      expect((await session('second')).status).toBe(200);
    }
    expect((await session('valid')).status).toBe(429);
    expect((await session('second')).status).toBe(429);
    expect((await app.request(`${origin}/api/account-auth`)).status).toBe(200);
  });

  test('repeated excess session reads still consume the shared peer allowance', async () => {
    const { app } = await harness();
    const session = (id: string) =>
      app.request(`${origin}/api/account-auth/session`, {
        headers: { cookie: `fixture_account=${id}` },
      });
    for (let i = 0; i < 240; i++)
      expect((await session('valid')).status).toBe(200);
    for (let i = 0; i < 119; i++)
      expect((await session('valid')).status).toBe(429);
    expect((await session('second')).status).toBe(200);
    expect((await session('valid')).status).toBe(429);
    // The shared allowance is spent, which still refuses a failed check but
    // not someone else whose session verifies.
    expect((await session('second')).status).toBe(200);
    const blocked = await session('expired');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  test('a verified session read refunds only itself, preserving failed and concurrent attempt limits', async () => {
    const { app } = await harness();
    const session = (id: string) =>
      app.request(`${origin}/api/account-auth/session`, {
        headers: { cookie: `fixture_account=${id}` },
      });
    for (let i = 0; i < 119; i++)
      expect((await session('expired')).status).toBe(401);
    expect((await session('valid')).status).toBe(200);
    const checks = await Promise.all([session('expired'), session('expired')]);
    expect(checks.map((r) => r.status).sort()).toEqual([401, 429]);
    expect((await session('valid')).status).toBe(200);
    const denied = await session('expired');
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get('Retry-After'))).toBeGreaterThan(0);
    // Signing in from the address stays limited.
    expect(
      (
        await app.request(`${origin}/api/account-auth/login`, {
          method: 'POST',
          headers: { Origin: origin },
        })
      ).status,
    ).toBe(429);
    // ...but a plain read of the descriptor is never charged, so it answers.
    expect((await app.request(`${origin}/api/account-auth`)).status).toBe(200);
  });

  test('a plain descriptor read is not charged to the sign-in allowance', async () => {
    const { app } = await harness();
    const login = () =>
      app.request(`${origin}/api/account-auth/login`, {
        method: 'POST',
        headers: { Origin: origin },
      });
    const read = () => app.request(`${origin}/api/account-auth`);
    // Exhaust the address with failed sign-ins.
    for (let i = 0; i < 130; i++) await login();
    expect((await login()).status).toBe(429);
    // Reads were never charged and keep answering, however many we do.
    for (let i = 0; i < 5; i++) expect((await read()).status).toBe(200);
  });

  test('only the exact description read is free; every other read spends the allowance', async () => {
    const { app } = await harness();
    const calls = globalThis as { __fixtureProviderCalls?: number };
    calls.__fixtureProviderCalls = 0;
    const callbacks = await Promise.all(
      Array.from({ length: 300 }, (_, index) =>
        app.request(`${origin}/api/account-auth/callback?state=${index}`),
      ),
    );
    expect(callbacks.filter((r) => r.status !== 429)).toHaveLength(120);
    expect(calls.__fixtureProviderCalls).toBe(120);
    for (const path of ['/unknown', '/callback/x', '/login'])
      expect(
        (await app.request(`${origin}/api/account-auth${path}`)).status,
      ).toBe(429);
    // The page itself still loads for everyone at the address.
    expect((await app.request(`${origin}/api/account-auth`)).status).toBe(200);
  });

  test('changing address inside one IPv6 network buys no more attempts', async () => {
    const { app } = await harness();
    const login = async (address: string) =>
      (
        await app.request(
          `${origin}/api/account-auth/login`,
          { method: 'POST', headers: { Origin: origin } },
          from(address),
        )
      ).status;
    const network = [];
    for (let i = 1; i <= 130; i++)
      network.push(await login(`2001:db8:1:2::${i.toString(16)}`));
    expect(network.filter((status) => status === 429)).toHaveLength(10);
    expect(await login('2001:db8:1:3::1')).not.toBe(429);

    const session = async (address: string) =>
      (
        await app.request(
          `${origin}/api/projects`,
          {
            headers: {
              Cookie: 'fixture_account=ended',
              Authorization: 'Bearer fixture-operator',
            },
          },
          from(address),
        )
      ).status;
    const sessions = [];
    for (let i = 1; i <= 14; i++)
      sessions.push(await session(`2001:db8:9:9::${i.toString(16)}`));
    expect(sessions).toEqual([...Array(10).fill(401), ...Array(4).fill(429)]);
    expect(await session('2001:db8:9:a::1')).toBe(401);
  });

  test('checks in progress are counted per IPv6 network, not per address', async () => {
    const { app } = await harness();
    const gone = new AbortController();
    const read = (address: string, cookie: string, signal?: AbortSignal) =>
      app.request(
        `${origin}/api/projects`,
        {
          headers: {
            Cookie: `fixture_account=${cookie}`,
            Authorization: 'Bearer fixture-operator',
          },
          ...(signal ? { signal } : {}),
        },
        from(address),
      );
    // More than one address may have running and waiting together.
    const held = Array.from({ length: 80 }, (_, index) =>
      read(
        `2001:db8:5:5::${(index + 1).toString(16)}`,
        `pending-${index}`,
        gone.signal,
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    const neighbour = await read('2001:db8:5:5::ffff', 'valid');
    expect(neighbour.status).toBe(503);
    expect((await read('2001:db8:5:6::1', 'valid')).status).toBe(200);
    gone.abort();
    await Promise.all(held);
  });

  test('a revoked browser whose account has also ended is told it was revoked', async () => {
    const { app } = await harness();
    const read = (cookie: string) =>
      app.request(`${origin}/api/projects`, { headers: { Cookie: cookie } });
    const revoked = await read(
      `station-device=${REVOKED_BROWSER}; fixture_account=ended`,
    );
    expect(revoked.status).toBe(401);
    expect(revoked.headers.has(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
      false,
    );
    expect(await readJson(revoked)).toEqual({
      error: { code: 'authentication_required' },
    });
    // An approved browser is still led to sign in.
    const approved = await read(
      `station-device=${APPROVED_BROWSER}; fixture_account=ended`,
    );
    expect(approved.status).toBe(401);
    expect(approved.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
      'account',
    );
    // Someone else's bad sessions at the address do not hide the revocation.
    for (let i = 0; i < 12; i++) await read('fixture_account=ended');
    expect(
      (await read(`station-device=${REVOKED_BROWSER}; fixture_account=ended`))
        .status,
    ).toBe(401);
  });

  test('over the limit, an unavailable provider answers 503 so the page keeps retrying', async () => {
    const { app } = await harness();
    const session = (id: string) =>
      app.request(`${origin}/api/account-auth/session`, {
        headers: { cookie: `fixture_account=${id}` },
      });
    // Spend the shared allowance with failed checks.
    for (let i = 0; i < 130; i++) await session('expired');
    expect((await session('expired')).status).toBe(429);
    // The provider is down for this session: 503, not the limit's 429.
    expect((await session('outage')).status).toBe(503);
  });

  describe('accounts that share an address', () => {
    type App = Awaited<ReturnType<typeof harness>>['app'];
    const read = async (app: App, headers: Record<string, string>) =>
      (await app.request(`${origin}/api/projects`, { headers })).status;
    const member = {
      Cookie: 'fixture_account=valid',
      Authorization: 'Bearer fixture-operator',
    };
    const unknown = { Authorization: 'Bearer unknown' };
    const badSession = {
      Cookie: 'fixture_account=ended',
      Authorization: 'Bearer fixture-operator',
    };

    test('a valid session is admitted whatever else the address sends', async () => {
      const { app } = await harness();
      expect(await read(app, member)).toBe(200);
      for (let round = 0; round < 3; round++) {
        const answers = [];
        for (let i = 0; i < 12; i++) answers.push(await read(app, unknown));
        expect(answers.slice(-2)).toEqual([429, 429]);
        expect(await read(app, member)).toBe(200);
      }
      for (let i = 0; i < 12; i++) await read(app, unknown);
      expect(
        await Promise.all(Array.from({ length: 30 }, () => read(app, member))),
      ).toEqual(Array(30).fill(200));
    });

    test('a valid session is admitted while ended ones are slowed', async () => {
      const { app } = await harness();
      const bad = [];
      for (let i = 0; i < 14; i++) bad.push(await read(app, badSession));
      expect(bad).toEqual([...Array(10).fill(401), ...Array(4).fill(429)]);
      // The limited person can still be told that signing in is what helps.
      const limited = await app.request(`${origin}/api/projects`, {
        headers: badSession,
      });
      expect(limited.status).toBe(429);
      expect(limited.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
        'account',
      );
      expect(await read(app, member)).toBe(200);
      // A valid session is no help to the bad ones.
      expect(await read(app, badSession)).toBe(429);
    });

    test('a valid session is admitted while another address holds unanswered checks', async () => {
      const { app } = await harness();
      const gone = new AbortController();
      const pending = Array.from({ length: 40 }, (_, index) =>
        app.request(
          `${origin}/api/projects`,
          {
            headers: { Cookie: `fixture_account=pending-${index}` },
            signal: gone.signal,
          },
          from('192.0.2.66'),
        ),
      );
      await new Promise((resolve) => setImmediate(resolve));
      const started = performance.now();
      const answer = await app.request(
        `${origin}/api/projects`,
        { headers: member },
        from('192.0.2.7'),
      );
      expect(answer.status).toBe(200);
      expect(performance.now() - started).toBeLessThan(2_000);
      gone.abort();
      expect((await Promise.all(pending)).map((r) => r.status)).toEqual(
        Array(40).fill(503),
      );
    });

    test('the page proxy tells people apart, and nobody else can claim an address', async () => {
      const { app } = await harness();
      const bad = async (headers: Record<string, string>) =>
        (
          await app.request(
            `${origin}/api/projects`,
            { headers: { ...badSession, ...headers } },
            from('127.0.0.1'),
          )
        ).status;
      const proxied = (peer: string) => ({
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_PEER_HEADER]: peer,
      });
      for (let i = 0; i < 10; i++)
        expect(await bad(proxied('192.0.2.66'))).toBe(401);
      expect(await bad(proxied('192.0.2.66'))).toBe(429);
      expect(await bad(proxied('192.0.2.7'))).toBe(401);
      // Without the page's own token the header changes nothing.
      for (let i = 0; i < 10; i++)
        await bad({ [INTERNAL_PROXY_PEER_HEADER]: `198.51.100.${i}` });
      expect(await bad({ [INTERNAL_PROXY_PEER_HEADER]: '198.51.100.99' })).toBe(
        429,
      );
    });

    test("a valid session does not reset the address's limit", async () => {
      const { app } = await harness();
      const account = { Cookie: 'fixture_account=valid' };
      for (let i = 0; i < 10; i++) expect(await read(app, unknown)).toBe(401);
      for (let i = 0; i < 5; i++) {
        // The session verifies; without an approved browser it goes no further.
        await read(app, account);
        expect(await read(app, unknown)).toBe(429);
      }
    });

    test('an outage is never counted as a bad session', async () => {
      const { app } = await harness();
      const outage = { ...member, Cookie: 'fixture_account=outage' };
      for (let i = 0; i < 15; i++) expect(await read(app, outage)).toBe(503);
      expect(await read(app, badSession)).toBe(401);
      expect(await read(app, unknown)).toBe(401);
    });
  });

  describe('the owner beside an account that has ended', () => {
    type App = Awaited<ReturnType<typeof harness>>['app'];
    const ask = (app: App, headers: Record<string, string>) =>
      app.request(`${origin}/api/projects`, { headers });
    const owner = {
      Cookie: 'fixture_account=ended',
      Authorization: 'Bearer fixture-operator',
    };
    const member = (account: string) => ({
      Cookie: `station-device=${MEMBER_BROWSER}; fixture_account=${account}`,
    });

    test('the owner’s own requests neither count nor carry the account header', async () => {
      const { app } = await harness(true, true);
      for (let i = 0; i < 14; i++) {
        const answer = await ask(app, owner);
        expect(answer.status).toBe(200);
        expect(answer.headers.has(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
          false,
        );
      }
      // So the next person at that address still has every try.
      const tries = [];
      for (let i = 0; i < 11; i++)
        tries.push((await ask(app, member('ended'))).status);
      expect(tries).toEqual([...Array(10).fill(401), 429]);
    });

    test('people at one address lock out neither each other nor the owner', async () => {
      const { app } = await harness(true, true);
      for (let i = 0; i < 14; i++) await ask(app, member('ended'));
      const limited = await ask(app, member('ended'));
      expect(limited.status).toBe(429);
      expect(limited.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
        'account',
      );
      expect((await ask(app, member('valid'))).status).toBe(200);
      expect((await ask(app, owner)).status).toBe(200);
    });

    test('a revoked browser is recognised before its account is judged', async () => {
      const { app } = await harness(true, true);
      // Even where an ended account would only be answered with the limit.
      for (let i = 0; i < 14; i++) await ask(app, member('ended'));
      const revoked = await ask(app, {
        Cookie: `station-device=${REVOKED_BROWSER}; fixture_account=ended`,
      });
      expect(revoked.status).toBe(401);
      expect(revoked.headers.has(ACCOUNT_AUTHENTICATION_FAILURE_HEADER)).toBe(
        false,
      );
      expect(await readJson(revoked)).toEqual({
        error: { code: 'authentication_required' },
      });
    });
  });

  test('slows repeated invalid account sessions on protected routes', async () => {
    const { app, authentication } = await harness();
    const responses = await Promise.all(
      Array.from({ length: 11 }, () =>
        app.request(`${origin}/api/projects`, {
          headers: { Cookie: 'fixture_account=invalid' },
        }),
      ),
    );
    expect(
      responses.filter((response) => response.status === 401),
    ).toHaveLength(10);
    const limited = responses.filter((response) => response.status === 429);
    expect(limited).toHaveLength(1);
    expect(limited[0]!.headers.get('Retry-After')).toBeTruthy();
    expect(
      authentication?.service.hasCredential(
        new Request(origin, { headers: { Cookie: 'station-device=personal' } }),
      ),
    ).toBe(false);
  });

  test('logs in and resolves its own principal without issuing personal/operator access', async () => {
    const { app } = await harness();
    const login = await app.request(`${origin}/api/account-auth/login`, {
      method: 'POST',
      headers: { Origin: origin },
    });
    expect(login.status).toBe(200);
    expect(login.headers.get('set-cookie')).toContain('HttpOnly');
    const headers = { Cookie: 'fixture_account=valid' };
    const self = await app.request(`${origin}/api/account-auth/session`, {
      headers,
    });
    expect(self.status).toBe(200);
    const body = await readJson<{
      data: { principal: { id: string; kind: string }; stationName?: string };
    }>(self);
    expect(body.data.principal.kind).toBe('human');
    // The Station's name is told to a signed-in person, and to nobody else.
    expect(body.data.stationName).toBe('Studio');
    for (const path of ['', '/session'])
      expect(
        await (await app.request(`${origin}/api/account-auth${path}`)).text(),
      ).not.toContain('Studio');
    expect(body.data.principal.id).toMatch(/^human:deployment:/);
    expect(body.data).not.toHaveProperty('credential');
    expect(body.data).not.toHaveProperty('sessionId');
    expect(self.headers.get('cache-control')).toBe('no-store');
    const privateProjects = await app.request(`${origin}/api/projects`, {
      headers,
    });
    expect(privateProjects.status).toBe(401);
  });

  test('invalid, revoked and unavailable accounts never fall through to an operator credential', async () => {
    const { app } = await harness();
    for (const [cookie, status, code] of [
      ['fixture_account=invalid', 401, 'account_authentication_invalid'],
      ['fixture_account=outage', 503, 'authentication_unavailable'],
    ] as const) {
      const response = await app.request(`${origin}/api/projects`, {
        headers: { Cookie: cookie, Authorization: 'Bearer fixture-operator' },
      });
      expect(response.status).toBe(status);
      expect(
        (await readJson<{ error: { code: string } }>(response)).error.code,
      ).toBe(code);
    }
    await app.request(`${origin}/api/account-auth/logout`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: 'fixture_account=valid' },
    });
    const after = await app.request(`${origin}/api/account-auth/session`, {
      headers: { Cookie: 'fixture_account=valid' },
    });
    expect(after.status).toBe(401);
  });

  test('requires origin and declared operation while preserving ordinary local/no-provider use', async () => {
    const { app } = await harness();
    expect(
      (
        await app.request(`${origin}/api/account-auth/login`, {
          method: 'POST',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`${origin}/api/account-auth/login`, {
          method: 'POST',
          headers: { Origin: 'https://untrusted.example.test' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`${origin}/api/account-auth/undeclared`, {
          method: 'POST',
          headers: { Origin: origin },
        })
      ).status,
    ).toBe(404);
    const solo = await harness(false);
    expect(
      (await solo.app.request(`${origin}/api/account-auth/session`)).status,
    ).toBe(501);
    expect(
      (
        await solo.app.request(`${origin}/api/projects`, {
          headers: { Authorization: 'Bearer fixture-operator' },
        })
      ).status,
    ).toBe(200);
    expect(readDeploymentAuthenticationConfiguration({})).toBeUndefined();
    expect(() =>
      readDeploymentAuthenticationConfiguration({
        STATION_AUTHENTICATION_MODULE: '/fixture.mjs',
      }),
    ).toThrow('both');
  });

  test('does not consume a destination request body during session verification', async () => {
    const { app } = await harness();
    const response = await app.request(`${origin}/api/projects`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture-operator',
        Cookie: 'fixture_account=valid',
        Origin: origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Preserved' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: { name: 'Preserved' } });
  });
});
