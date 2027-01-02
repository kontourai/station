import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod/v3';
import { createDeploymentAuthenticationRoutes } from '../../../routes/system/deployment-authentication-routes.js';
import { localAccountDirectory } from '../account-directory.js';
import { DeploymentAuthenticationService } from '../deployment-authentication-service.js';
import { createLocalAccountProvider } from '../local-account-provider.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const stationOrigin = 'http://127.0.0.1:48999';
const alternateOrigin = 'https://guests.example.test';
const allowedBrowserOrigins = [stationOrigin, alternateOrigin];
const basePath = '/api/account-auth';
const invitation = 'invitation-valid-fixture-0001';

async function fixture(
  discovery: 'ready' | 'offline' | 'slow-first' = 'ready',
  prior?: { stateDirectory: string; secret: string },
  userEmail = 'person@example.test',
) {
  const key = await generateKeyPair('RS256');
  const rotatedKey = await generateKeyPair('RS256');
  const rotatedJwk = {
    ...(await exportJWK(rotatedKey.publicKey)),
    kid: 'key-two',
    alg: 'RS256',
    use: 'sig',
  };
  const jwk = {
    ...(await exportJWK(key.publicKey)),
    kid: 'key-one',
    alg: 'RS256',
    use: 'sig',
  };
  const codes = new Map<
    string,
    { nonce: string; challenge: string; redirect: string }
  >();
  let issuerOrigin = '';
  let tokenIssuer: string | undefined;
  let badNonce = false;
  let badAudience = false;
  let omitIdToken = false;
  let omitTokenEmail = false;
  let userInfoSubject = 'immutable-person-one';
  let rotated = false;
  let forged = false;
  let expired = false;
  let badPkce = false;
  let allowed = true;
  const eligibility: { invitation: string; email?: string }[] = [];
  const app = new Hono();
  let slowDiscovery: AbortSignal | undefined;
  let healthyDiscoveryStarted = false;
  let healthyStartedBeforeAbort = false;
  app.get('/slow/.well-known/openid-configuration', async (c) => {
    slowDiscovery = c.req.raw.signal;
    slowDiscovery.addEventListener('abort', () => {
      healthyStartedBeforeAbort = healthyDiscoveryStarted;
    });
    // A finite response makes a missing client deadline fail without hanging cleanup.
    await delay(8_000, undefined, { signal: slowDiscovery }).catch((error) => {
      if (error.name !== 'AbortError') throw error;
    });
    return c.json({
      issuer: `${issuerOrigin}/slow`,
      authorization_endpoint: `${issuerOrigin}/authorize`,
      token_endpoint: `${issuerOrigin}/token`,
      jwks_uri: `${issuerOrigin}/jwks`,
    });
  });
  app.get('/.well-known/openid-configuration', (c) => {
    healthyDiscoveryStarted = true;
    return discovery === 'offline'
      ? c.json({ error: 'unavailable' }, 503)
      : c.json({
          issuer: issuerOrigin,
          authorization_endpoint: `${issuerOrigin}/authorize`,
          token_endpoint: `${issuerOrigin}/token`,
          jwks_uri: `${issuerOrigin}/jwks`,
          userinfo_endpoint: `${issuerOrigin}/userinfo`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: [
            'client_secret_post',
            'client_secret_basic',
          ],
        });
  });
  app.get('/jwks', (c) => c.json({ keys: [jwk, rotatedJwk] }));
  app.get('/userinfo', (c) =>
    c.json({
      sub: userInfoSubject,
      id: userInfoSubject,
      email: userEmail,
      email_verified: true,
      name: 'Fixture Person',
    }),
  );
  app.get('/authorize', (c) => {
    const url = new URL(c.req.url);
    const code = randomBytes(16).toString('hex');
    codes.set(code, {
      nonce: url.searchParams.get('nonce') ?? '',
      challenge: url.searchParams.get('code_challenge') ?? '',
      redirect: url.searchParams.get('redirect_uri') ?? '',
    });
    const callback = new URL(url.searchParams.get('redirect_uri')!);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', url.searchParams.get('state')!);
    callback.searchParams.set('iss', issuerOrigin);
    return c.redirect(callback.href);
  });
  app.post('/token', async (c) => {
    const form = new URLSearchParams(await c.req.text());
    const code = form.get('code') ?? '';
    const flow = codes.get(code);
    codes.delete(code);
    const basic = c.req.header('authorization');
    const authorized =
      basic ===
        `Basic ${Buffer.from('station-test:fixture-client-secret').toString('base64')}` ||
      (form.get('client_id') === 'station-test' &&
        form.get('client_secret') === 'fixture-client-secret');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (
      !authorized ||
      !flow?.nonce ||
      !flow.challenge ||
      badPkce ||
      challenge !== flow.challenge ||
      form.get('redirect_uri') !== flow.redirect
    )
      return c.json({ error: 'invalid_grant' }, 400);
    const idToken = await new SignJWT({
      nonce: badNonce ? 'wrong-nonce' : flow.nonce,
      ...(omitTokenEmail ? {} : { email: userEmail, email_verified: true }),
      name: 'Fixture Person',
    })
      .setProtectedHeader({
        alg: 'RS256',
        kid: rotated ? 'key-two' : 'key-one',
      })
      .setIssuer(tokenIssuer ?? issuerOrigin)
      .setAudience(badAudience ? 'different-client' : 'station-test')
      .setSubject('immutable-person-one')
      .setIssuedAt()
      .setExpirationTime(expired ? '-1m' : '5m')
      .sign(rotated || forged ? rotatedKey.privateKey : key.privateKey);
    return c.json({
      access_token: 'fixture-access',
      token_type: 'Bearer',
      expires_in: 300,
      ...(omitIdToken ? {} : { id_token: idToken }),
    });
  });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  cleanup.push(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Issuer did not listen');
  issuerOrigin = `http://127.0.0.1:${address.port}`;
  const stateDirectory =
    prior?.stateDirectory ?? (await mkdtemp(join(tmpdir(), 'station-oidc-')));
  const secret = prior?.secret ?? randomBytes(32).toString('hex');
  if (!prior)
    cleanup.push(() => rm(stateDirectory, { recursive: true, force: true }));
  const provider = await createLocalAccountProvider(
    {
      stationId: 'oidc-test',
      publicOrigin: stationOrigin,
      allowedBrowserOrigins,
      stateDirectory,
      basePath,
    },
    secret,
    {
      mayRegister: async (input) => {
        eligibility.push(input);
        return (
          allowed &&
          input.invitation === invitation &&
          (!input.email || input.email === userEmail)
        );
      },
      deliver: async () => {
        throw new Error('OIDC must not send local mail');
      },
    },
    'username-password',
    [
      ...(discovery === 'slow-first'
        ? [
            {
              id: 'slow',
              displayName: 'Slow identity',
              issuer: `${issuerOrigin}/slow`,
              clientId: 'station-test',
              clientSecret: 'fixture-client-secret',
            },
          ]
        : []),
      {
        id: 'test-idp',
        displayName: 'Test identity',
        issuer: issuerOrigin,
        clientId: 'station-test',
        clientSecret: 'fixture-client-secret',
      },
    ],
  );
  const service = new DeploymentAuthenticationService(provider);
  cleanup.push(() => service.close());
  const jar = new Map<string, string>();
  const call = async (
    path: string,
    options?: { body?: unknown; invitation?: string; url?: string },
  ) => {
    const headers = new Headers({
      Cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
    });
    if (options?.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      headers.set('Origin', stationOrigin);
    }
    if (options?.invitation)
      headers.set('x-station-invitation', options.invitation);
    const response = await service.handle(
      new Request(options?.url ?? `${stationOrigin}${basePath}${path}`, {
        method: options?.body !== undefined ? 'POST' : 'GET',
        headers,
        ...(options?.body !== undefined
          ? { body: JSON.stringify(options.body) }
          : {}),
      }),
      path,
    );
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0];
      const separator = pair.indexOf('=');
      jar.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return response;
  };
  let signInReturn: string | undefined;
  const begin = async (token = invitation) => {
    const response = await call('/oidc/test-idp/begin', {
      body: {},
      invitation: token,
    });
    expect(response.status).toBe(200);
    const value = z
      .object({
        data: z.object({
          url: z.string().url(),
          signInReturn: z.string().uuid().optional(),
        }),
      })
      .parse(await response.json());
    signInReturn = value.data.signInReturn;
    if (signInReturn) expect(value.data.url).not.toContain(signInReturn);
    expect(value.data.url).not.toContain(invitation);
    const authorize = await fetch(value.data.url, { redirect: 'manual' });
    const callback = authorize.headers.get('location');
    if (!callback) throw new Error('Issuer did not return a callback');
    return callback;
  };
  const account = () =>
    service.authenticate(
      new Request(`${stationOrigin}/private`, {
        headers: {
          Cookie: [...jar]
            .map(([name, value]) => `${name}=${value}`)
            .join('; '),
        },
      }),
    );
  return {
    begin,
    signInReturn: () => signInReturn,
    call,
    account,
    eligibility,
    discovery: () => ({
      aborted: slowDiscovery?.aborted,
      healthyStartedBeforeAbort,
    }),
    setTokenIssuer: (value: string) => {
      tokenIssuer = value;
    },
    description: service.describe(),
    accounts: {
      service,
      publicOrigin: stationOrigin,
      allowedBrowserOrigins,
      accountDirectory: localAccountDirectory(
        provider.issuer,
        provider.administration,
      ),
    },
    stateDirectory,
    authority: { stateDirectory, secret },
    clearCookies: () => jar.clear(),
    useUserInfo: (subject: string) => {
      omitTokenEmail = true;
      userInfoSubject = subject;
    },
    rotateKey: () => {
      rotated = true;
    },
    forgeSignature: () => {
      forged = true;
    },
    expireToken: () => {
      expired = true;
    },
    corruptPkce: () => {
      badPkce = true;
    },
    omitIdToken: () => {
      omitIdToken = true;
    },
    corruptAudience: () => {
      badAudience = true;
    },
    corruptNonce: () => {
      badNonce = true;
    },
    withdraw: () => {
      allowed = false;
    },
  };
}

describe('local accounts with a real HTTP OIDC issuer', () => {
  test('an alternate password address refuses a direct provider login', async () => {
    const { accounts } = await fixture();
    const app = new Hono();
    let pickerEnabled = false;
    app.route(
      basePath,
      createDeploymentAuthenticationRoutes(
        accounts,
        undefined,
        undefined,
        [],
        undefined,
        () => pickerEnabled,
      ),
    );
    const begin = (origin: string, invited: boolean) =>
      app.request(`${origin}${basePath}/oidc/test-idp/begin`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...(invited ? { 'x-station-invitation': invitation } : {}),
        },
        body: '{}',
      });
    for (const enabled of [false, true]) {
      pickerEnabled = enabled;
      const home = await app.request(`${stationOrigin}${basePath}`);
      expect(await home.json()).toMatchObject({
        data: { externalLogins: [{ id: 'test-idp' }] },
      });
      for (const menu of [
        await app.request(`${alternateOrigin}${basePath}`),
        await app.request(`${stationOrigin}${basePath}`, {
          headers: { Origin: alternateOrigin },
        }),
      ]) {
        expect(menu.status).toBe(200);
        expect(await menu.json()).toMatchObject({
          data: {
            login: { kind: 'username-password' },
            externalLogins: [],
            endpoints: expect.not.arrayContaining([
              expect.objectContaining({
                path: expect.stringMatching(/^\/(oidc|callback)\//),
              }),
            ]),
          },
        });
      }
    }
    for (const invited of [true, false]) {
      const refused = await begin(alternateOrigin, invited);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({
        error: { code: 'origin_forbidden' },
      });
      expect(refused.headers.has('set-cookie')).toBe(false);
    }
    const allowed = await begin(stationOrigin, true);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({
      data: { url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/) },
    });
  });

  test('only Station chooses the return address and ties each login or retry to a fresh marker', async () => {
    const f = await fixture();
    const refused = await f.call('/oidc/test-idp/begin', {
      body: { callbackURL: 'https://other.example.test/' },
    });
    expect(refused.status).toBe(400);
    const joined = await f.call('/callback/test-idp', { url: await f.begin() });
    expect(joined.status).toBe(302);
    expect(f.signInReturn()).toBeUndefined();
    const url = await f.begin('');
    const first = f.signInReturn();
    expect(first).toBeDefined();
    const success = await f.call('/callback/test-idp', { url });
    expect(success.headers.get('location')).toBe(
      `${stationOrigin}/account?signInReturn=${first}`,
    );
    const cancelled = new URL(await f.begin(''));
    expect(f.signInReturn()).toBeDefined();
    expect(f.signInReturn()).not.toBe(first);
    cancelled.searchParams.delete('code');
    cancelled.searchParams.set('error', 'access_denied');
    const failure = await f.call('/callback/test-idp', { url: cancelled.href });
    const retry = new URL(failure.headers.get('location')!);
    expect(retry.origin + retry.pathname).toBe(`${stationOrigin}/account`);
    expect(retry.searchParams.get('signInReturn')).toBe(f.signInReturn());
    expect(retry.searchParams.get('error')).toBe('access_denied');
  });
  test('verifies a code/PKCE/nonce flow and rechecks the invitation using verified email', async () => {
    const f = await fixture();
    const callback = await f.begin();
    const response = await f.call('/callback/test-idp', { url: callback });
    expect(response.status).toBe(302);
    expect(await f.account()).toMatchObject({
      kind: 'authenticated',
      session: { contacts: [{ kind: 'email', value: 'person@example.test' }] },
    });
    const database = new DatabaseSync(
      join(f.stateDirectory, 'local-accounts.sqlite'),
      { readOnly: true },
    );
    try {
      const row = database.prepare('SELECT accessToken FROM account').get();
      expect(row?.accessToken).toBeTruthy();
      expect(row?.accessToken).not.toBe('fixture-access');
    } finally {
      database.close();
    }
    expect(f.eligibility).toContainEqual({
      invitation,
      email: 'person@example.test',
    });
  });
  test.each([
    'issuer',
    'nonce',
    'audience',
    'state',
    'missing-id-token',
    'signature',
    'expiry',
    'pkce',
    'invitation',
  ] as const)('refuses %s changes during the redirect', async (fault) => {
    const f = await fixture();
    let callback = await f.begin();
    if (fault === 'issuer') f.setTokenIssuer('https://other.example.test');
    if (fault === 'nonce') f.corruptNonce();
    if (fault === 'audience') f.corruptAudience();
    if (fault === 'missing-id-token') f.omitIdToken();
    if (fault === 'signature') f.forgeSignature();
    if (fault === 'expiry') f.expireToken();
    if (fault === 'pkce') f.corruptPkce();
    if (fault === 'state') {
      const url = new URL(callback);
      url.searchParams.set('state', 'wrong-state');
      callback = url.href;
    }
    if (fault === 'invitation') f.withdraw();
    await f.call('/callback/test-idp', { url: callback });
    expect((await f.account()).kind).not.toBe('authenticated');
  });
  test('publishes only configured login choices and refuses a replayed callback without its browser state', async () => {
    const f = await fixture();
    expect(f.description.externalLogins).toEqual([
      {
        id: 'test-idp',
        displayName: 'Test identity',
        startPath: '/oidc/test-idp/begin',
        available: true,
      },
    ]);
    expect(JSON.stringify(f.description)).not.toContain(
      'fixture-client-secret',
    );
    const callback = await f.begin();
    await f.call('/callback/test-idp', { url: callback });
    expect((await f.account()).kind).toBe('authenticated');
    f.clearCookies();
    await f.call('/callback/test-idp', { url: callback });
    expect((await f.account()).kind).not.toBe('authenticated');
  });
  test.each(['offline', 'slow-first'] as const)(
    'local username signup and login survive issuer failure (%s)',
    async (availability) => {
      const f = await fixture(availability);
      const id = availability === 'slow-first' ? 'slow' : 'test-idp';
      expect(f.description.externalLogins?.[0]).toMatchObject({
        id,
        available: false,
      });
      expect(
        (await f.call(`/oidc/${id}/begin`, { body: {}, invitation })).status,
      ).toBe(503);
      expect((await f.call(`/callback/${id}`)).status).toBe(503);
      const credentials = {
        username: 'local.person',
        password: 'Local fallback password 12345',
      };
      expect(
        (await f.call('/sign-up/username', { body: credentials, invitation }))
          .status,
      ).toBe(200);
      expect(
        (await f.call('/sign-in/username', { body: credentials })).status,
      ).toBe(200);
      expect((await f.account()).kind).toBe('authenticated');
      if (availability === 'slow-first') {
        expect(f.discovery()).toEqual({
          aborted: true,
          healthyStartedBeforeAbort: true,
        });
        f.clearCookies();
        await f.call('/callback/test-idp', { url: await f.begin() });
        expect(await f.account()).toMatchObject({
          kind: 'authenticated',
          session: {
            contacts: [{ kind: 'email', value: 'person@example.test' }],
          },
        });
      }
    },
  );
  test('a prepublished signing-key rotation preserves the same account on later login', async () => {
    const f = await fixture();
    await f.call('/callback/test-idp', { url: await f.begin() });
    const first = await f.account();
    expect(first.kind).toBe('authenticated');
    f.clearCookies();
    f.rotateKey();
    await f.call('/callback/test-idp', { url: await f.begin('') });
    const second = await f.account();
    expect(second.kind).toBe('authenticated');
    if (first.kind !== 'authenticated' || second.kind !== 'authenticated')
      throw new Error('Fixture accounts were not authenticated');
    expect(second.session.subject).toBe(first.session.subject);
  });
  test.each([true, false])(
    'requires UserInfo to identify the ID-token subject (match=%s)',
    async (matches) => {
      const f = await fixture();
      f.useUserInfo(matches ? 'immutable-person-one' : 'different-person');
      await f.call('/callback/test-idp', { url: await f.begin() });
      expect((await f.account()).kind === 'authenticated').toBe(matches);
    },
  );
  test('reusing a provider label with a different issuer cannot take over an equal subject', async () => {
    const firstIssuer = await fixture();
    await firstIssuer.call('/callback/test-idp', {
      url: await firstIssuer.begin(),
    });
    const first = await firstIssuer.account();
    expect(first.kind).toBe('authenticated');
    const secondIssuer = await fixture(
      'ready',
      firstIssuer.authority,
      'second-person@example.test',
    );
    await secondIssuer.call('/callback/test-idp', {
      url: await secondIssuer.begin(),
    });
    const second = await secondIssuer.account();
    expect(second.kind).toBe('authenticated');
    if (first.kind !== 'authenticated' || second.kind !== 'authenticated')
      throw new Error('Fixture accounts were not authenticated');
    expect(second.session.subject).not.toBe(first.session.subject);
  });
  test('equal emails from different issuers do not link accounts', async () => {
    const firstIssuer = await fixture();
    await firstIssuer.call('/callback/test-idp', {
      url: await firstIssuer.begin(),
    });
    expect((await firstIssuer.account()).kind).toBe('authenticated');
    const secondIssuer = await fixture('ready', firstIssuer.authority);
    await secondIssuer.call('/callback/test-idp', {
      url: await secondIssuer.begin(),
    });
    expect((await secondIssuer.account()).kind).not.toBe('authenticated');
  });
});
