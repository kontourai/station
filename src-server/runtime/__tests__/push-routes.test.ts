import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HttpBindings } from '@hono/node-server';
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts';
import type { Notification } from '@kontourai/station-contracts/notification';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createPushRoutes } from '../../routes/operations/push-routes.js';
import { deliveryEnvelopeFor } from '../../services/notifications/delivery/channel.js';
import { WebPushChannel } from '../../services/notifications/web-push-channel.js';
import type { WebPushSendResult } from '../../services/notifications/web-push-service.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
import type { Logger } from '../../utils/logger.js';
import { configureRuntimeHttp } from '../bootstrap/runtime-http.js';

const MASTER_CREDENTIAL = 'master-credential';
const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const LOOPBACK_PEER = '127.0.0.1';
const REMOTE_PEER = '203.0.113.10';
const REVOKED_CREDENTIAL_REJECTION = {
  status: 401,
  body: { error: { code: 'authentication_required' } },
};
const homes: string[] = [];

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

function createHarness() {
  const homeDir = mkdtempSync(join(tmpdir(), 'station-push-routes-'));
  homes.push(homeDir);
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  const pairing = new DevicePairingService({
    homeDir,
    environmentId: ENVIRONMENT_ID,
  });
  const logger: Logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
    setLevel: vi.fn(),
    getLevel: vi.fn(() => 'info' as const),
  };
  const app = new Hono<{ Bindings: TestBindings }>();
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus: { emit: vi.fn() } as unknown as EventBus,
    security: {
      verifyCredential: (credential) =>
        credential === MASTER_CREDENTIAL ||
        pairing.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        credential === MASTER_CREDENTIAL
          ? DEFAULT_GRANT_PAIRING_SCOPE
          : pairing.identifyDevice(credential)?.scope,
      allowedOrigins: [],
    },
  });
  app.route(
    '/api/system',
    createPushRoutes({
      getVapidPublicKey: () => 'fake-vapid-public-key',
      identifyDevice: (credential) => pairing.identifyDevice(credential),
      credentialAliasId: (credential) => pairing.credentialAliasId(credential),
      setPushSubscription: (deviceId, subscription) =>
        pairing.setPushSubscription(deviceId, subscription),
      clearPushSubscription: (deviceId, endpoint) =>
        pairing.clearPushSubscription(deviceId, { endpoint }),
      readPushSubscriptionFingerprint: (deviceId) =>
        pairing.readPushSubscriptionFingerprint(deviceId),
    }),
  );

  const request = (
    path: string,
    init: RequestInit = {},
    peer = LOOPBACK_PEER,
  ) =>
    app.request(path, init, {
      incoming: { socket: { remoteAddress: peer } },
    } as TestBindings);
  const authed = (
    credential: string | undefined,
    body?: unknown,
  ): RequestInit => ({
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { pairing, request, authed, homeDir };
}

async function pairDevice(
  harness: ReturnType<typeof createHarness>,
  name = 'Casey phone',
) {
  const offer = harness.pairing.createOffer({
    endpoint: 'https://station.example.test',
  });
  const req = harness.pairing.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
  });
  harness.pairing.confirmRequest(
    req.requestId,
    {
      kind: 'presented-credential',
    },
    undefined,
    { matchNumber: req.matchNumber, mayDeny: true },
  );
  return harness.pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: req.requestId,
  });
}

function fakeSubscription(id: string) {
  return {
    endpoint: `https://push.example.test/subscription/${id}`,
    keys: { p256dh: `p256dh-value-${id}`, auth: `auth-value-${id}` },
  };
}

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

describe('push routes', () => {
  test('disabled hosted routes reveal neither VAPID configuration nor pairing controls', async () => {
    const callbacks = {
      getVapidPublicKey: vi.fn(() => 'hosted-vapid-key'),
      identifyDevice: vi.fn(),
      credentialAliasId: vi.fn(),
      setPushSubscription: vi.fn(),
      clearPushSubscription: vi.fn(),
    };
    const app = new Hono();
    app.route(
      '/api/system',
      createPushRoutes({ ...callbacks, enabled: false }),
    );

    const [key, subscribe, unsubscribe] = await Promise.all([
      app.request('/api/system/vapid-public-key'),
      app.request('/api/system/push-subscribe', {
        method: 'POST',
        body: JSON.stringify(fakeSubscription('a')),
      }),
      app.request('/api/system/push-unsubscribe', {
        method: 'POST',
        body: JSON.stringify({ endpoint: fakeSubscription('a').endpoint }),
      }),
    ]);

    expect(key.status).toBe(404);
    expect(subscribe.status).toBe(404);
    expect(unsubscribe.status).toBe(404);
    expect(callbacks.getVapidPublicKey).not.toHaveBeenCalled();
    expect(callbacks.identifyDevice).not.toHaveBeenCalled();
    expect(callbacks.setPushSubscription).not.toHaveBeenCalled();
    expect(callbacks.clearPushSubscription).not.toHaveBeenCalled();
  });

  test('serves the VAPID public key to a verified operator credential', async () => {
    const harness = createHarness();
    const response = await harness.request('/api/system/vapid-public-key', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      publicKey: 'fake-vapid-public-key',
      registration: { status: 'pairing-required' },
    });
  });

  test('protects VAPID public-key discovery with the runtime credential floor', async () => {
    const harness = createHarness();
    const response = await harness.request('/api/system/vapid-public-key');
    expect(response.status).toBe(REVOKED_CREDENTIAL_REJECTION.status);
    expect(await response.json()).toEqual(REVOKED_CREDENTIAL_REJECTION.body);
  });

  test('#3557: a personal access token is not a device a notification reaches', async () => {
    const harness = createHarness();
    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: 'orchestration:read orchestration:operate',
    });
    const request = harness.pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey phone',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'casey' },
    });
    harness.pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      { principalId: 'human:tailscale-serve:casey', kind: 'verified-ingress' },
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const casey = harness.pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    const { secret } = await harness.pairing.mintPersonalToken({
      name: 'script',
      binding: casey.device.principalBinding!,
      ownerPrincipalId: 'human:tailscale-serve:casey',
      scope: 'orchestration:read orchestration:operate',
      expiresAt: null,
    });
    const refused = await harness.request(
      '/api/system/push-subscribe',
      harness.authed(secret, fakeSubscription('token')),
    );
    expect(refused.status).toBe(403);
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);
  });

  test('a paired device can subscribe and its subscription is retrievable for fan-out', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness);

    const response = await harness.request(
      '/api/system/push-subscribe',
      harness.authed(paired.credential, fakeSubscription('a')),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(harness.pairing.listPushSubscriptions()).toMatchObject([
      { deviceId: paired.device.id, subscription: fakeSubscription('a') },
    ]);
  });

  // A relay alias reads as its device, never as the operator, while the
  // device's own credential may (home-possession): a subscription made with
  // it would be filed under that device and delivered by the operator's
  // focus rules. Refused like a personal access token.
  test('a relay alias of a paired device cannot subscribe', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness);
    const alias = harness.pairing.issueRelayCredentialAlias(
      paired.credential,
      paired.device.id,
    );
    expect(harness.pairing.identifyDevice(alias.credential)?.id).toBe(
      paired.device.id,
    );
    // Through the real credential floor: the alias's read scope is refused.
    const response = await harness.request(
      '/api/system/push-subscribe',
      harness.authed(alias.credential, fakeSubscription('alias')),
    );
    expect(response.status).toBe(403);
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);

    // And by the handler itself, should a floor ever admit it (a family-tier
    // mapping, a relay path that widens scope).
    const bare = new Hono();
    bare.route(
      '/api/system',
      createPushRoutes({
        getVapidPublicKey: () => 'fake-vapid-public-key',
        identifyDevice: (credential) =>
          harness.pairing.identifyDevice(credential),
        credentialAliasId: (credential) =>
          harness.pairing.credentialAliasId(credential),
        setPushSubscription: (deviceId, subscription) =>
          harness.pairing.setPushSubscription(deviceId, subscription),
        clearPushSubscription: (deviceId) =>
          harness.pairing.clearPushSubscription(deviceId),
      }),
    );
    const direct = await bare.request(
      '/api/system/push-subscribe',
      harness.authed(alias.credential, fakeSubscription('alias')),
    );
    expect(direct.status).toBe(403);
    expect(await direct.json()).toEqual({ error: 'device_pairing_required' });
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);
    // The device's own credential still subscribes through the same handler.
    const own = await bare.request(
      '/api/system/push-subscribe',
      harness.authed(paired.credential, fakeSubscription('own')),
    );
    expect(own.status).toBe(200);
  });

  test('an operator-only credential is not enough to subscribe (403 device_pairing_required)', async () => {
    const harness = createHarness();
    const response = await harness.request(
      '/api/system/push-subscribe',
      harness.authed(MASTER_CREDENTIAL, fakeSubscription('a')),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'device_pairing_required',
    });
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);
  });

  test('no credential is rejected at the runtime credential floor', async () => {
    const harness = createHarness();
    const response = await harness.request(
      '/api/system/push-subscribe',
      harness.authed(undefined, fakeSubscription('a')),
    );
    expect(response.status).toBe(REVOKED_CREDENTIAL_REJECTION.status);
    expect(await response.json()).toEqual(REVOKED_CREDENTIAL_REJECTION.body);
  });

  // A revoked credential is now stopped one layer earlier than the other two
  // rejections above. archive#1189 (archive#1123) narrowed the loopback
  // bypass so that a *presented, well-formed* credential always runs the
  // verify path regardless of peer class; a revoked one fails that verify and
  // the gate answers 401 authentication_required, so the request never reaches
  // this route's own device-identity check. The master credential still
  // reaches the route and answers 403 because it verifies but identifies no
  // paired device. Since archive#2051, a caller presenting nothing is rejected by the
  // same credential floor with the same 401 response as a revoked credential.
  //
  // The guarantee this test exists for is unchanged: a revoked device cannot
  // keep or re-establish a push subscription. To assert that with real power,
  // this pairs and *successfully subscribes* first, so there is a live
  // subscription to lose — asserting an empty list against a device that never
  // subscribed would pass no matter which layer denied the request, or even if
  // the auth change were reverted wholesale.
  //
  // What did change is the contract a client reads: 401 tells it to
  // re-authenticate where 403 device_pairing_required told it to re-pair, and
  // re-pairing is the only recovery a revoked device has. The SDK maps both to
  // DevicePairingRequiredError for exactly that reason — see
  // `throwIfDevicePairingRequired` in packages/sdk and its tests. Whether the
  // gate should let clients tell a revoked device apart from one that was
  // never paired is open in archive#1212.
  test('a revoked device credential is rejected identically for loopback and remote peers and cannot resurrect its subscription', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness);

    const subscribed = await harness.request(
      '/api/system/push-subscribe',
      harness.authed(paired.credential, fakeSubscription('a')),
    );
    expect(subscribed.status).toBe(200);
    expect(harness.pairing.listPushSubscriptions()).toMatchObject([
      { deviceId: paired.device.id, subscription: fakeSubscription('a') },
    ]);

    harness.pairing.revokeDevice(paired.device.id, 'operator-credential');
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);

    const outcomes = await Promise.all(
      [LOOPBACK_PEER, REMOTE_PEER].map(async (peer) => {
        const response = await harness.request(
          '/api/system/push-subscribe',
          harness.authed(paired.credential, fakeSubscription('b')),
          peer,
        );
        return { status: response.status, body: await response.json() };
      }),
    );
    for (const outcome of outcomes)
      expect(outcome).toEqual(REVOKED_CREDENTIAL_REJECTION);
    // Negative control for transport-neutral credential rejection: this fails
    // if either peer class starts returning a different status or body.
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);
  });

  test('rejects a malformed subscription body', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness);

    const response = await harness.request(
      '/api/system/push-subscribe',
      harness.authed(paired.credential, { endpoint: 'not-https', keys: {} }),
    );
    expect(response.status).toBe(400);
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);
  });

  test('unsubscribe is scoped to the caller device only, never another device by endpoint', async () => {
    const harness = createHarness();
    const first = await pairDevice(harness, 'First phone');
    const second = await pairDevice(harness, 'Second phone');
    await harness.request(
      '/api/system/push-subscribe',
      harness.authed(first.credential, fakeSubscription('first')),
    );
    await harness.request(
      '/api/system/push-subscribe',
      harness.authed(second.credential, fakeSubscription('second')),
    );
    expect(harness.pairing.listPushSubscriptions()).toHaveLength(2);

    const response = await harness.request(
      '/api/system/push-unsubscribe',
      harness.authed(first.credential, {
        endpoint: fakeSubscription('first').endpoint,
      }),
    );
    expect(response.status).toBe(200);

    const remaining = harness.pairing.listPushSubscriptions();
    expect(remaining).toMatchObject([
      { deviceId: second.device.id, subscription: fakeSubscription('second') },
    ]);
  });

  test('the VAPID read identifies only the caller’s current registration, and old endpoint cleanup leaves a replacement', async () => {
    const harness = createHarness();
    const first = await pairDevice(harness);
    const second = await pairDevice(harness, 'Other browser');
    const original = fakeSubscription('original');
    const replacement = fakeSubscription('replacement');
    for (const subscription of [original, replacement])
      expect(
        (
          await harness.request(
            '/api/system/push-subscribe',
            harness.authed(first.credential, subscription),
          )
        ).status,
      ).toBe(200);
    expect(
      (
        await harness.request(
          '/api/system/push-unsubscribe',
          harness.authed(first.credential, { endpoint: original.endpoint }),
        )
      ).status,
    ).toBe(200);
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          replacement.endpoint,
          replacement.keys.p256dh,
          replacement.keys.auth,
        ]),
      )
      .digest('hex');
    const read = (credential: string) =>
      harness.request('/api/system/vapid-public-key', {
        headers: { Authorization: `Bearer ${credential}` },
      });
    const own = await read(first.credential);
    expect(own.headers.get('Cache-Control')).toBe('no-store');
    expect(await own.json()).toEqual({
      publicKey: 'fake-vapid-public-key',
      registration: { status: 'paired', fingerprint },
    });
    expect(await (await read(second.credential)).json()).toMatchObject({
      registration: { status: 'paired', fingerprint: null },
    });
  });

  test.each([
    'replacement',
    'same-endpoint renewal',
    'gone',
    'revoked',
    'sent',
  ] as const)(
    'the real delivery and device stores settle a delayed %s result',
    async (scenario) => {
      const harness = createHarness();
      const paired = await pairDevice(harness);
      function register(subscription: ReturnType<typeof fakeSubscription>) {
        return harness.request(
          '/api/system/push-subscribe',
          harness.authed(paired.credential, subscription),
        );
      }
      const original = fakeSubscription('old');
      expect((await register(original)).status).toBe(200);
      let finish!: (result: WebPushSendResult) => void;
      const send = vi.fn(
        () =>
          new Promise<WebPushSendResult>((resolve) => {
            finish = resolve;
          }),
      );
      const channel = new WebPushChannel(
        harness.pairing,
        { send },
        { warn: vi.fn() },
      );
      const notification = {
        id: 'approval',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval',
        body: 'Approval needed',
        priority: 'high',
        status: 'delivered',
        scheduledAt: null,
        deliveredAt: '2026-10-01T00:00:00.000Z',
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      } satisfies Notification;
      const targets = channel
        .registrations()
        .map((target) => ({ ...target, hideContent: false }));
      const delivery = channel.deliver(
        notification,
        deliveryEnvelopeFor(notification).envelope,
        targets,
      );
      expect(send).toHaveBeenCalledExactlyOnceWith(
        original,
        expect.anything(),
        expect.any(Number),
      );

      let expected = [original];
      if (scenario === 'replacement' || scenario === 'same-endpoint renewal') {
        const replacement =
          scenario === 'replacement' ? fakeSubscription('new') : original;
        expect((await register(replacement)).status).toBe(200);
        expected = [replacement];
      } else if (scenario === 'revoked') {
        harness.pairing.revokeDevice(paired.device.id, 'operator-credential');
        expected = [];
      } else if (scenario === 'gone') expected = [];
      finish(scenario === 'sent' ? 'sent' : 'gone');
      await delivery;

      const persisted = new DevicePairingService({
        homeDir: harness.homeDir,
        environmentId: ENVIRONMENT_ID,
      });
      expect(
        harness.pairing.listPushSubscriptions().map((row) => row.subscription),
      ).toEqual(expected);
      expect(
        persisted.listPushSubscriptions().map((row) => row.subscription),
      ).toEqual(expected);
    },
  );

  test('unsubscribe without a device credential 403s and clears nothing', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness);
    await harness.request(
      '/api/system/push-subscribe',
      harness.authed(paired.credential, fakeSubscription('a')),
    );

    const response = await harness.request(
      '/api/system/push-unsubscribe',
      harness.authed(MASTER_CREDENTIAL, {
        endpoint: fakeSubscription('a').endpoint,
      }),
    );
    expect(response.status).toBe(403);
    expect(harness.pairing.listPushSubscriptions()).toHaveLength(1);
  });
});
