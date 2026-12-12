import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type HttpBindings } from '@hono/node-server';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
} from '@kontourai/station-contracts';
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../utils/internal-api-token.js';
import { configureDevicePairingPublicRoutes } from '../routes/runtime-routes.js';

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

const makeTempDir = trackTempDirs();

let peerCounter = 1;
const loopback = () => `127.0.0.${(peerCounter++ % 250) + 2}`;
const remote = () => `100.96.${(peerCounter++ % 250) + 1}.7`;

function createHarness(options: { uiBootstrapToken?: string } = {}) {
  const homeDir = makeTempDir('station-ui-bootstrap-mint-');
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  const secretPath = join(homeDir, 'runtime', 'local-grant.secret');
  const app = new Hono<{ Bindings: TestBindings }>();
  const pairing = new DevicePairingService({
    homeDir,
    environmentId: '11111111-1111-4111-8111-111111111111',
  });
  configureDevicePairingPublicRoutes(app as never, pairing, {
    localGrant: { secretPath },
    allowedOrigins: ['https://station.example.test'],
    ...options,
  });
  const request = (path: string, body: unknown, peer: string, headers = {}) =>
    app.request(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      },
      { incoming: { socket: { remoteAddress: peer } } } as TestBindings,
    );
  return { request, pairing, secret: () => readFileSync(secretPath, 'utf8') };
}

async function mint(
  harness: ReturnType<typeof createHarness>,
  secret: string,
  peer = loopback(),
  headers: Record<string, string> = {},
  purpose?: string,
) {
  return harness.request(
    PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
    purpose === undefined ? { secret } : { secret, purpose },
    peer,
    headers,
  );
}

async function mintedToken(
  harness: ReturnType<typeof createHarness>,
  purpose?: string,
) {
  const response = await mint(
    harness,
    harness.secret(),
    loopback(),
    {},
    purpose,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { token: string }).token;
}

function redeem(
  harness: ReturnType<typeof createHarness>,
  token: string,
  headers: Record<string, string> = {},
) {
  return harness.request(
    PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
    { token },
    remote(),
    { Origin: 'https://station.example.test', ...headers },
  );
}

/** Redeem once and hand back the HttpOnly session cookie the browser would keep. */
async function sessionCookie(
  harness: ReturnType<typeof createHarness>,
): Promise<{ cookie: string; deviceId: string }> {
  const response = await redeem(harness, await mintedToken(harness));
  expect(response.status).toBe(200);
  const setCookie = response.headers.get('set-cookie');
  expect(setCookie).toContain('HttpOnly');
  const { device } = (await response.json()) as { device: { id: string } };
  return {
    cookie: (setCookie as string).split(';', 1)[0],
    deviceId: device.id,
  };
}

describe('ui-bootstrap mint', () => {
  test('a direct-loopback caller holding the local grant mints a main exchange token', async () => {
    const harness = createHarness();
    const response = await mint(harness, harness.secret());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      token: expect.any(String),
      path: PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
    });
  });

  test('refuses proxied and non-loopback callers, even with the local grant', async () => {
    const harness = createHarness();
    const secret = harness.secret();
    const proxied = await mint(harness, secret, loopback(), {
      [INTERNAL_PROXY_CALLER_HEADER]: 'loopback',
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
    });
    const offBox = await mint(harness, secret, remote());
    expect(proxied.status).toBe(403);
    expect(offBox.status).toBe(403);
    await expect(proxied.json()).resolves.toEqual({
      error: 'local_grant_forbidden',
    });
    await expect(offBox.json()).resolves.toEqual({
      error: 'local_grant_forbidden',
    });
  });

  test('refuses a wrong local-grant secret with the same code as bad position', async () => {
    const harness = createHarness();
    const response = await mint(harness, 'zzz-not-the-minted-value');
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: 'local_grant_forbidden',
    });
  });

  test('uses a rate-limit bucket distinct from local-grant', async () => {
    const harness = createHarness();
    const peer = loopback();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(
        (
          await harness.request(
            PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
            { secret: 'bad', deviceName: 'test' },
            peer,
          )
        ).status,
      ).toBe(403);
    }
    expect((await mint(harness, harness.secret(), peer)).status).toBe(200);
  });

  test('the main UI-bootstrap exchange accepts a minted token once and spends it', async () => {
    const harness = createHarness();
    const minted = await mint(harness, harness.secret());
    const { token } = (await minted.json()) as { token: string };
    const exchange = () =>
      harness.request(
        PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
        { token },
        remote(),
        { Origin: 'https://station.example.test' },
      );
    expect((await exchange()).status).toBe(200);
    expect((await exchange()).status).toBe(403);
  });

  test('a redeemed bootstrap lands in the default grant, and that breadth is pinned', async () => {
    // The seam is the redeem handler's `pairing.createOffer({ endpoint })`,
    // which passes no scope: `createOffer` then applies
    // DEFAULT_GRANT_PAIRING_SCOPE, and the stored device takes `offer.scope`.
    // So the browser lands in the default grant — `terminal:operate` and
    // `access:manage` included. That is deliberate and longstanding (the same
    // session `station start`'s own fragment produces), but nothing asserted
    // it: the CONSTANT is pinned in the contracts test, this caller's landing
    // place was not. #1118 routes the tray's "Open API docs" through this path.
    //
    // Fault injection located the seam precisely, and two earlier attempts are
    // worth recording so the next reader does not repeat them: a `scope` added
    // to `pairing.exchange(...)` is ignored (scope comes from the offer), and
    // one added inside the `isSameMachineBrowserCaller` branch is unreachable
    // for an off-box redemption. Only `createOffer` moves this assertion.
    const harness = createHarness();
    const { token } = (await (
      await mint(harness, harness.secret())
    ).json()) as { token: string };
    const redeemed = await harness.request(
      PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
      { token },
      remote(),
      { Origin: 'https://station.example.test' },
    );
    expect(redeemed.status).toBe(200);
    const body = (await redeemed.json()) as { device: { scope: string } };
    expect(body.device.scope).toBe(DEFAULT_GRANT_PAIRING_SCOPE);
  });

  test('a redeemed bootstrap names its browser and system, so two sign-ins can be told apart (#5774)', async () => {
    const harness = createHarness();
    const redeemAs = async (userAgent?: string) => {
      const response = await redeem(
        harness,
        await mintedToken(harness),
        userAgent === undefined ? {} : { 'User-Agent': userAgent },
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { device: { name: string } }).device
        .name;
    };

    expect(
      await redeemAs(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      ),
    ).toBe('Windows · Chrome');
    expect(
      await redeemAs(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('iPhone · Safari');
    // A client that names nothing is a browser, never the old fixed label.
    const unnamed = await redeemAs('');
    expect(unnamed).toBe('Browser');
    expect(unnamed).not.toContain('Station local UI');
    expect(harness.pairing.listDevices().map((device) => device.name)).toEqual([
      'Windows · Chrome',
      'iPhone · Safari',
      'Browser',
    ]);
  });

  test('minting for the API docs leaves a pending start link usable (#1259)', async () => {
    // The regression #1118 shipped. There was ONE server-held capability, so
    // the tray minting for the docs replaced an unspent `station start` link,
    // and the user's terminal URL then failed with nothing on screen
    // connecting it to the menu item they had clicked.
    const harness = createHarness();
    const launcher = await mintedToken(harness);
    await mintedToken(harness, 'api-docs');

    expect((await redeem(harness, launcher)).status).toBe(200);
  });

  test('minting a start link leaves a pending API-docs capability usable', async () => {
    // The same collision in the other direction: opening the UI must not kill
    // a docs capability already in flight.
    const harness = createHarness();
    const docs = await mintedToken(harness, 'api-docs');
    await mintedToken(harness);

    expect((await redeem(harness, docs)).status).toBe(200);
  });

  test('replace-on-mint still holds WITHIN a purpose', async () => {
    // The rule the single slot was there to enforce is intact; it just applies
    // per purpose now rather than across unrelated ones.
    const harness = createHarness();
    const first = await mintedToken(harness, 'api-docs');
    const second = await mintedToken(harness, 'api-docs');
    expect(first).not.toBe(second);

    expect((await redeem(harness, first)).status).toBe(403);
    expect((await redeem(harness, second)).status).toBe(200);
  });

  test('spending one purpose does not spend the other', async () => {
    const harness = createHarness();
    const launcher = await mintedToken(harness);
    const docs = await mintedToken(harness, 'api-docs');

    expect((await redeem(harness, docs)).status).toBe(200);
    // The launcher capability was never presented, so it is still live.
    expect((await redeem(harness, launcher)).status).toBe(200);
  });

  test('the token station start inherits from the environment survives a docs mint (#1259, real shape)', async () => {
    // Production does not mint the launcher over HTTP: `station start` passes
    // STATION_UI_BOOTSTRAP_TOKEN into the server as `options.uiBootstrapToken`
    // and prints it in the start link. The tests above mint their launcher
    // through the route, so this is the fixture that matches what the CLI
    // actually does — the #1259 report was this token dying.
    const inherited = 'inherited-launcher-token-from-station-start-0123456789';
    const harness = createHarness({ uiBootstrapToken: inherited });
    await mintedToken(harness, 'api-docs');

    expect((await redeem(harness, inherited)).status).toBe(200);
  });

  test('the purpose literal the tray sends is one the server accepts', async () => {
    // src-desktop/src/tray.rs cannot import the TypeScript vocabulary, so it
    // repeats the literal. Bind it behaviourally: mint with exactly what the
    // Rust source says, so a drift on either side is a 400 here rather than
    // a tray item that silently stops working.
    const tray = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        '..',
        'src-desktop',
        'src',
        'tray.rs',
      ),
      'utf8',
    );
    const literal = /const API_DOCS_CAPABILITY_PURPOSE: &str = "([^"]+)";/.exec(
      tray,
    )?.[1];
    expect(literal).toBeDefined();
    const harness = createHarness();
    expect(
      (await mint(harness, harness.secret(), loopback(), {}, literal)).status,
    ).toBe(200);
  });

  test('a capability presented by a browser that already holds a session is spent (#1283)', async () => {
    // The common docs flow: the default browser already has a session from an
    // earlier start link, the tray mints for the docs, the launcher page
    // presents that capability. The browser gets its existing device back —
    // and the capability must not stay live in its slot afterwards.
    const harness = createHarness();
    const { cookie, deviceId } = await sessionCookie(harness);
    const docs = await mintedToken(harness, 'api-docs');

    const presented = await redeem(harness, docs, { Cookie: cookie });
    expect(presented.status).toBe(200);
    const body = (await presented.json()) as { device: { id: string } };
    expect(body.device.id).toBe(deviceId);

    // Spent: a cookieless presentation of the same capability is refused.
    expect((await redeem(harness, docs)).status).toBe(403);
  });

  test('re-presenting a spent capability with the session is still idempotent', async () => {
    // The property the old ordering existed for: a user re-pasting a start
    // link never sees a refusal while their session is valid.
    const harness = createHarness();
    const { cookie } = await sessionCookie(harness);
    const docs = await mintedToken(harness, 'api-docs');
    expect((await redeem(harness, docs, { Cookie: cookie })).status).toBe(200);
    expect((await redeem(harness, docs, { Cookie: cookie })).status).toBe(200);
  });

  test('a wrong capability presented with a session touches no slot', async () => {
    const harness = createHarness();
    const { cookie } = await sessionCookie(harness);
    const docs = await mintedToken(harness, 'api-docs');

    const wrong = await redeem(harness, 'not-the-capability-0123456789abcdef', {
      Cookie: cookie,
    });
    expect(wrong.status).toBe(200);
    // The real capability is still live for a browser without a session.
    expect((await redeem(harness, docs)).status).toBe(200);
  });

  test('an unknown purpose is refused rather than given a slot', async () => {
    // An open vocabulary would let a caller allocate unbounded slots and make
    // "which capabilities are live" unanswerable.
    const harness = createHarness();
    const response = await mint(
      harness,
      harness.secret(),
      loopback(),
      {},
      'anything-i-like',
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
    });
  });

  test('a later mint invalidates the prior unspent token', async () => {
    const harness = createHarness();
    const first = (await (await mint(harness, harness.secret())).json()) as {
      token: string;
    };
    const second = (await (await mint(harness, harness.secret())).json()) as {
      token: string;
    };
    expect(first.token).not.toBe(second.token);
    const oldExchange = await harness.request(
      PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
      { token: first.token },
      remote(),
      { Origin: 'https://station.example.test' },
    );
    expect(oldExchange.status).toBe(403);
  });
});

describe('same-user native access decisions', () => {
  test('requires both direct loopback and the exact boot secret', async () => {
    const h = createHarness();
    for (const [peer, secret, headers] of [
      [remote(), h.secret(), {}],
      [loopback(), 'wrong-secret', {}],
      [loopback(), h.secret(), { 'x-forwarded-for': '127.0.0.1' }],
    ] as const) {
      expect(
        (
          await h.request(
            PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
            { action: 'list', secret },
            peer,
            headers,
          )
        ).status,
      ).toBe(403);
    }
  });
  test('lists the exact request, requires review for approval, and still accepts denial', async () => {
    const h = createHarness();
    const offer = h.pairing.createOffer({ endpoint: 'http://localhost' });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Test browser',
      source: 'same-origin',
      requesterPosition: 'unproven',
    });
    const listed = await h.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
      { action: 'list', secret: h.secret() },
      loopback(),
    );
    expect(listed.status).toBe(200);
    const listedBody = await listed.json();
    expect(listedBody).toEqual({
      requests: [
        expect.objectContaining({
          requestId: pending.requestId,
          status: 'pending',
        }),
      ],
    });
    expect(listedBody).not.toHaveProperty('requests.0.matchNumber');
    const approve = await h.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
      { action: 'approve', requestId: pending.requestId, secret: h.secret() },
      loopback(),
    );
    expect(approve.status).toBe(400);
    const refusal = await approve.json();
    expect(refusal).toMatchObject({ error: 'review_in_station' });
    expect(refusal).not.toHaveProperty('credential');
    expect(refusal).not.toHaveProperty('proof');
    expect(h.pairing.listRequests()[0]).toMatchObject({
      requestId: pending.requestId,
      status: 'pending',
    });
    const deny = await h.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
      { action: 'deny', requestId: pending.requestId, secret: h.secret() },
      loopback(),
    );
    expect(deny.status).toBe(200);
    const body = await deny.json();
    expect(body).toMatchObject({
      requestId: pending.requestId,
      status: 'denied',
    });
    expect(body).not.toHaveProperty('credential');
    expect(body).not.toHaveProperty('proof');
  });
});
