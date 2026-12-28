import { describe, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  authOps: { add: vi.fn() },
}));
const app = vi.hoisted(() => ({
  getStatus: async (): Promise<unknown> => ({
    authenticated: true,
    method: 'sso',
  }),
  renew: async () => ({ success: true, message: 'Renewed' }),
}));
const identity = vi.hoisted(() => ({
  getIdentity: async () => ({ alias: 'testuser', name: 'Test User' }),
}));
vi.mock('../../../providers/registries/registry.js', () => ({
  authProviderSource: () => 'acme-login',
  getAuthProvider: () => app,
  getUserIdentityProvider: () => identity,
  getUserDirectoryProvider: () => ({
    searchPeople: async (q: string) => [{ alias: q, name: q }],
    lookupPerson: async (alias: string) => ({ alias, name: alias }),
  }),
}));

const { createAuthRoutes, createUserRoutes } = await import('../auth.js');

describe('Auth Routes', () => {
  test('GET /status returns auth status', async () => {
    const app = createAuthRoutes();
    const body = await json(await app.request('/status'));
    expect(body.authenticated).toBe(true);
    expect(body.user).toEqual({ alias: 'testuser', name: 'Test User' });
  });

  test('while the App is silent, nobody is named and nobody is signed in', async () => {
    const answers = app.getStatus;
    app.getStatus = () => new Promise(() => undefined);
    try {
      const routes = createAuthRoutes(undefined, (id) =>
        id === 'acme-login' ? 'Acme' : undefined,
      );
      expect(await json(await routes.request('/status'))).toEqual({
        provider: 'Acme',
        status: 'checking',
        expiresAt: null,
        message: '',
        user: null,
      });
      // Only who runs this Station can see to it that the App answers.
      expect(
        await json(await withOperatorPrincipal(routes).request('/status')),
      ).toMatchObject({
        status: 'checking',
        mayAskAgain: true,
        user: null,
      });
    } finally {
      app.getStatus = answers;
    }
  });

  test('the limit is only for the sign-in: who the person is, is still waited for', async () => {
    // The person is remembered for the process, so this needs a fresh copy.
    vi.resetModules();
    const fresh = await import('../auth.js');
    let known!: (user: { alias: string; name: string }) => void;
    const answers = identity.getIdentity;
    identity.getIdentity = () => new Promise((resolve) => (known = resolve));
    try {
      let answered = false;
      const response = Promise.resolve(
        fresh.createAuthRoutes().request('/status'),
      ).then((value) => {
        answered = true;
        return value;
      });
      await new Promise((later) => setTimeout(later, 1_300));
      expect(answered).toBe(false);
      known({ alias: 'later', name: 'Later' });
      expect((await json(await response)).user).toMatchObject({
        alias: 'later',
      });
    } finally {
      identity.getIdentity = answers;
    }
  });

  test('POST /renew returns success', async () => {
    const app = createAuthRoutes();
    const body = await json(await app.request('/renew', { method: 'POST' }));
    expect(body.success).toBe(true);
  });

  test('GET /local-grant-eligibility exposes only the auth-bound owner-secret mint fact', async () => {
    const app = createAuthRoutes();
    const probe = async (
      principal: RuntimeAuthenticatedRequestPrincipal | undefined,
    ) => {
      const request = new Request(
        'http://station.test/local-grant-eligibility',
      );
      if (principal) bindRuntimeLocalOperator(request, principal);
      return json(await app.request(request));
    };

    // The sole accepted shape: both mint-time possession and the owner-only
    // local-grant mint kind. This is a server-bound fact, never a loopback or
    // pairing-source inference.
    await expect(
      probe({
        credential: 'desktop-local-grant',
        authority: 'device-credential',
        source: 'bearer',
        pairingSource: 'same-origin',
        locality: 'home-possession',
        mintKind: 'local-grant',
      }),
    ).resolves.toEqual({ eligible: true });

    // The physically observed legacy desktop record: accepted as a paired
    // bearer, but created before the mint-time fields existed.
    await expect(
      probe({
        credential: 'legacy-desktop',
        authority: 'device-credential',
        source: 'bearer',
        pairingSource: 'same-origin',
      }),
    ).resolves.toEqual({ eligible: false });

    // Same home-possession, but browser-held custody: never eligible for the
    // desktop-only exchange decision.
    await expect(
      probe({
        credential: 'host-browser',
        authority: 'device-credential',
        source: 'session',
        pairingSource: 'same-origin',
        locality: 'home-possession',
        mintKind: 'ui-bootstrap',
      }),
    ).resolves.toEqual({ eligible: false });

    // A remote/mobile pairing never acquires eligibility from sharing an
    // origin or using a bearer credential.
    await expect(
      probe({
        credential: 'paired-pixel',
        authority: 'device-credential',
        source: 'bearer',
        pairingSource: 'tailnet',
      }),
    ).resolves.toEqual({ eligible: false });
  });
});

describe('User Routes', () => {
  test('GET /search forwards q to the people directory', async () => {
    const app = createUserRoutes();
    const body = await json(await app.request('/search?q=test'));
    expect(body).toEqual([{ alias: 'test', name: 'test' }]);
  });

  test('GET /search returns empty for no query', async () => {
    const app = createUserRoutes();
    const body = await json(await app.request('/search'));
    expect(body).toEqual([]);
  });

  test('GET /:alias returns person', async () => {
    const app = createUserRoutes();
    const body = await json(await app.request('/testuser'));
    expect(body.alias).toBe('testuser');
  });
});
