import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  parseChannelAuthSecrets,
  signChannelAuth,
} from '../src/apns-channel-auth.ts';
import { ChannelLedger, type LedgerNamespace } from '../src/channel-ledger.ts';
import { jwkThumbprint } from '../src/station-auth.ts';
import worker, { type Env } from '../src/worker.ts';
import {
  AUDIENCE,
  alertBody,
  allow,
  CHANNEL_AUTH_SECRET,
  CHANNEL_ID,
  DEVICE_TOKEN,
  encodeBody,
  fakeApnsKey,
  fakeLedger,
  fakeServiceAccount,
  IOS_BUNDLE,
  KEY_ID,
  liveActivityBody,
  PACKAGE,
  PUSH_TO_START_TOKEN,
  REGISTRATION_ID,
  SEALED,
  sendBody,
  signRequest,
  stationKey,
  TEAM_ID,
} from './helpers.ts';

/**
 * Cloudflare keeps the error log for days, so nothing that belongs to a phone
 * may reach it: not through a provider's answer, a runtime error's own text,
 * or a crash nobody caught.
 */
const FCM_TOKEN = 'f'.repeat(142);
const SECRETS = {
  'device token': DEVICE_TOKEN,
  'push-to-start token': PUSH_TO_START_TOKEN,
  'FCM token': FCM_TOKEN,
  'registration id': REGISTRATION_ID,
  'sealed content': SEALED,
};
const everything = Object.values(SECRETS).join(' ');
const leak = () => new Error(everything);

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(
        args
          .map((arg) => (typeof arg === 'string' ? arg : inspect(arg)))
          .join(' '),
      );
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Something was logged, and none of it is a secret (or a part of one). */
function expectSafeLog(label: string, containing: string) {
  const text = logged.join('\n');
  for (const [name, secret] of Object.entries(SECRETS))
    expect(text, `${label}: the log carries the ${name}`).not.toContain(
      secret.slice(0, 16),
    );
  expect(text, `${label}: expected log line`).toContain(containing);
}

const now = () => Math.floor(Date.now() / 1000);

async function environment(overrides: Partial<Env> = {}): Promise<Env> {
  const { account } = await fakeServiceAccount();
  return {
    FCM_SERVICE_ACCOUNT: JSON.stringify({
      project_id: account.projectId,
      client_email: account.clientEmail,
      private_key: account.privateKeyPem,
    }),
    AUDIENCES: AUDIENCE,
    ALLOWED_PACKAGES: PACKAGE,
    PER_IP_LIMITER: allow,
    GLOBAL_LIMITER: allow,
    PER_KEY_LIMITER: allow,
    PER_TOKEN_LIMITER: allow,
    APNS_AUTH_KEY: (await fakeApnsKey()).credentials.privateKeyPem,
    APNS_TEAM_ID: TEAM_ID,
    APNS_KEY_ID: KEY_ID,
    ALLOWED_IOS_BUNDLES: IOS_BUNDLE,
    SWEEP_SCOPES: `sandbox:${IOS_BUNDLE}`,
    APNS_CHANNEL_AUTH_SECRET: CHANNEL_AUTH_SECRET,
    CHANNEL_PER_IP_LIMITER: allow,
    CHANNEL_PER_DEVICE_LIMITER: allow,
    CHANNEL_PER_KEY_LIMITER: allow,
    CHANNEL_GLOBAL_LIMITER: allow,
    CHANNEL_DELETE_LIMITER: allow,
    CHANNEL_LEDGER: fakeLedger().namespace,
    ALERT_PER_TOKEN_LIMITER: allow,
    ...overrides,
  };
}

/** Collects what the Worker defers, as Cloudflare does, and waits for it. */
function context() {
  const work: Promise<unknown>[] = [];
  return {
    waitUntil: (promise: Promise<unknown>) => void work.push(promise),
    settled: () => Promise.all(work),
  };
}

const ROUTES = {
  alert: '/v1/apns/alert',
  start: '/v1/apns/live-activity',
  update: '/v1/apns/live-activity',
  delete: '/v1/apns/channels',
  fcm: '/v1/fcm/send',
} as const;

async function signed(kind: keyof typeof ROUTES) {
  const signer = await stationKey();
  const channelAuth = await signChannelAuth(
    parseChannelAuthSecrets(CHANNEL_AUTH_SECRET, undefined)!,
    {
      bundleId: IOS_BUNDLE,
      environment: 'sandbox',
      channelId: CHANNEL_ID,
      stationKey: await jwkThumbprint(signer.publicJwk),
    },
  );
  const times = { timestamp: now(), staleAt: now() + 7200 };
  const body = {
    alert: () => encodeBody(alertBody()),
    start: () => encodeBody(liveActivityBody(times)),
    update: () =>
      encodeBody(liveActivityBody({ ...times, channelAuth }, 'update')),
    delete: () =>
      encodeBody({
        op: 'delete',
        bundleId: IOS_BUNDLE,
        environment: 'sandbox',
        channelId: CHANNEL_ID,
        channelAuth,
      }),
    fcm: () => sendBody(),
  }[kind]();
  return new Request(`${AUDIENCE}${ROUTES[kind]}`, {
    method: 'POST',
    headers: {
      authorization: await signRequest(body, signer, {
        claims: { iat: now(), exp: now() + 60 },
      }),
    },
    body,
  });
}

async function send(kind: keyof typeof ROUTES, env: Env): Promise<Response> {
  const ctx = context();
  const response = await worker.fetch(await signed(kind), env, ctx);
  await ctx.settled();
  return response;
}

describe("a provider's own words", () => {
  // A 64-character token fits the reason's length limit whole.
  const texts = [DEVICE_TOKEN, REGISTRATION_ID, everything];
  for (const kind of ['alert', 'start', 'update', 'delete'] as const)
    test(`Apple's reason on ${kind}`, async () => {
      const env = await environment();
      for (const reason of texts)
        for (const status of [403, 404, 429]) {
          logged = [];
          vi.stubGlobal('fetch', async () =>
            Response.json({ reason }, { status }),
          );
          const response = await send(kind, env);
          assert.notEqual(response.status, 200);
          assert.notEqual(response.status, 401);
          expectSafeLog(`${kind} ${status}`, 'unrecognised reason');
        }
    });

  test("Google's error while signing in", async () => {
    for (const error of texts) {
      logged = [];
      vi.stubGlobal('fetch', async () =>
        Response.json({ error }, { status: 400 }),
      );
      const response = await send('fcm', await environment());
      assert.equal(response.status, 503);
      expectSafeLog('token exchange', 'unrecognised error');
    }
  });

  test('a known reason is still named', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ reason: 'InvalidProviderToken' }, { status: 403 }),
    );
    await send('alert', await environment());
    expectSafeLog('known reason', 'InvalidProviderToken');
  });
});

describe('an error whose text carries secrets', () => {
  test('from the network, on every route that logs it', async () => {
    vi.stubGlobal('fetch', async () => {
      throw leak();
    });
    await send('fcm', await environment());
    expectSafeLog(
      'fcm',
      'fcm access token unavailable: unexpected error (other)',
    );
  });

  test('from the ledger, on a start and in the cleanup', async () => {
    const namespace: LedgerNamespace = {
      idFromName: (name) => name,
      get: () => ({
        fetch: async () => {
          throw leak();
        },
      }),
    };
    const env = await environment({ CHANNEL_LEDGER: namespace });
    vi.stubGlobal('fetch', async () => Response.json({ channels: [] }));
    await send('start', env);
    expectSafeLog('start', 'apns channel ledger unavailable');
    logged = [];
    const ctx = context();
    await worker.scheduled(undefined, env, ctx);
    await ctx.settled();
    expectSafeLog('cleanup', 'purge failed: unexpected error (other)');
  });

  test('inside the ledger itself', async () => {
    let created = 0;
    const ledger = new ChannelLedger({
      storage: {
        sql: {
          exec: () => {
            // The constructor creates the tables; every later call fails.
            created += 1;
            if (created > 5) throw leak();
            return { toArray: () => [] };
          },
        },
      },
    });
    const response = await ledger.fetch(
      new Request('https://channel-ledger/', {
        method: 'POST',
        body: JSON.stringify({ op: 'purge', nowSeconds: now() }),
      }),
    );
    assert.equal(response.status, 500);
    expectSafeLog('ledger', 'gateway ledger failed unexpectedly (other)');
  });
});

describe('a crash nobody caught', () => {
  const crash = {
    limit: async () => {
      throw leak();
    },
  };

  test('while answering a request', async () => {
    for (const kind of ['alert', 'start', 'update', 'delete', 'fcm'] as const) {
      logged = [];
      const response = await send(
        kind,
        await environment({ PER_IP_LIMITER: crash }),
      );
      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), { error: 'internal error' });
      expectSafeLog(kind, 'gateway request failed unexpectedly (other)');
    }
  });

  test('in the scheduled cleanup', async () => {
    const env = await environment();
    Object.defineProperty(env, 'SWEEP_SCOPES', {
      get: () => {
        throw leak();
      },
    });
    const ctx = context();
    await worker.scheduled(undefined, env, ctx);
    await ctx.settled();
    expectSafeLog('cleanup', 'gateway sweep failed unexpectedly (other)');
  });

  test('in work that outlives the answer', async () => {
    // A refused start hands its channel back after answering. The deleting
    // call reaches a response whose status can't be read: nobody expects that.
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls += 1;
      if (calls === 1)
        return new Response(null, {
          status: 201,
          headers: { 'apns-channel-id': CHANNEL_ID },
        });
      if (calls === 2)
        return Response.json({ reason: 'BadPriority' }, { status: 400 });
      return {
        get ok() {
          throw leak();
        },
      };
    });
    await send('start', await environment());
    expectSafeLog('follow-up', 'gateway follow-up failed unexpectedly (other)');
  });

  test('names the kind of error from our own list only', async () => {
    const named = Object.assign(new Error(everything), { name: everything });
    const cases: Array<[unknown, string]> = [
      [new TypeError(everything), 'TypeError'],
      [new DOMException(everything, 'TimeoutError'), 'TimeoutError'],
      [named, 'other'],
      [everything, 'other'],
      [null, 'other'],
    ];
    for (const [error, kind] of cases) {
      logged = [];
      await send(
        'alert',
        await environment({
          PER_IP_LIMITER: {
            limit: async () => {
              throw error;
            },
          },
        }),
      );
      expectSafeLog(kind, `gateway request failed unexpectedly (${kind})`);
    }
  });
});
