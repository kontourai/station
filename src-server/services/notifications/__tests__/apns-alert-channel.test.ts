/**
 * iOS alerts (#2589) end to end on the Station side: a notification on the
 * EventBus → the REAL delivery wiring (audience, policy, preferences) →
 * ApnsAlertChannel → the REAL push gateway (`handleRequest`: signature,
 * `parseAlertRequest`, payload) → a fake Apple. So a body the gateway would
 * refuse, visible text that is not the fixed vocabulary, or a hideContent
 * surface whose sealed payload still carries the title, fails here.
 */
import { createDecipheriv } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NATIVE_PUSH_ALERT_SEALED_AAD_PREFIX,
  NATIVE_PUSH_IOS_BUNDLES,
  NATIVE_PUSH_SEALED_AAD_PREFIX,
} from '@kontourai/station-contracts/native-push';
import type { Notification } from '@kontourai/station-contracts/notification';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { wireNotificationDelivery } from '../../../runtime/routes/notification-delivery-wiring.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { DevicePairingService } from '../../ssh/device-pairing-service.js';
import {
  resolvePushGatewayConfig,
  wireAgentActivityPublisher,
} from '../agent-activity-publisher.js';
import {
  ApnsAlertChannel,
  apnsAlertCollapseId,
  composeApnsAlertPlaintext,
} from '../delivery/apns-alert-channel.js';
import {
  getsNotificationPushes,
  NativePushIosRegistrationStore,
} from '../native-push-registration-store.js';
import { PushSigningKeyStore } from '../push-signing-key-store.js';

// Loaded by path at run time, as push-gateway-apns-contract.test.ts does:
// the gateway's `.ts` specifiers are outside Station's test tsconfig, so
// the paths are variables tsc does not follow.
type GatewayConfig = Record<string, unknown>;
const GATEWAY_MODULE = '../../../../deploy/push-gateway/src/gateway.js';
const GATEWAY_REQUEST = '../../../../deploy/push-gateway/src/apns-request.js';
const GATEWAY_HELPERS = '../../../../deploy/push-gateway/test/helpers.js';
const { handleRequest } = (await import(GATEWAY_MODULE)) as {
  handleRequest(request: Request, config: GatewayConfig): Promise<Response>;
};
const { APNS_ALERT_TEXT } = (await import(GATEWAY_REQUEST)) as {
  APNS_ALERT_TEXT: Record<string, { title: string; body: string }>;
};
const { allow, fakeApnsKey, fakeLedger } = (await import(GATEWAY_HELPERS)) as {
  allow: unknown;
  fakeApnsKey(): Promise<{ credentials: unknown }>;
  fakeLedger(): unknown;
};

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const GATEWAY = resolvePushGatewayConfig({})!;
const NOW = Date.parse('2026-09-25T10:00:00.000Z');
const PUSH_TO_START = 'ab'.repeat(40);
const ALERT_TOKEN = 'cd'.repeat(32);
const SECRET_TITLE = 'Approve running `rm -rf /secret-project`';
const SECRET_BODY = 'The agent wants to delete secret-project';
const tempDir = trackTempDirs();

interface AppleCall {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function approval(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'n-approval',
    source: 'device-pairing',
    category: 'pairing-request',
    title: SECRET_TITLE,
    body: SECRET_BODY,
    priority: 'high',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: new Date(NOW).toISOString(),
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

function open(sealed: string, payloadKey: string, aad: string): unknown {
  const bytes = Buffer.from(sealed, 'base64url');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(payloadKey, 'base64url'),
    bytes.subarray(0, 12),
    { authTagLength: 16 },
  );
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return JSON.parse(
    Buffer.concat([
      decipher.update(bytes.subarray(12, bytes.length - 16)),
      decipher.final(),
    ]).toString('utf8'),
  );
}

async function harness(
  options: {
    alertToken?: string | null;
    alertsOnly?: boolean;
    appleReply?: (nth: number) => Response;
    /** What Station holds of the record when an alert is tried again. */
    current?: () => Notification | undefined;
  } = {},
) {
  const homeDir = tempDir('station-apns-alert-');
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  const pairing = new DevicePairingService({
    homeDir,
    environmentId: ENVIRONMENT_ID,
  });
  const keys = new PushSigningKeyStore(homeDir, () => pairing.environmentId());
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
  });
  const pairingRequest = pairing.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'iPhone',
  });
  pairing.confirmRequest(
    pairingRequest.requestId,
    {
      kind: 'presented-credential',
    },
    undefined,
    { matchNumber: pairingRequest.matchNumber, mayDeny: true },
  );
  const deviceId = pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pairingRequest.requestId,
  }).device.id;
  const key = await keys.loadOrCreate();
  const alertToken =
    options.alertToken === undefined ? ALERT_TOKEN : options.alertToken;
  const registration = pairing.setNativePush(
    deviceId,
    {
      ...(options.alertsOnly ? {} : { token: PUSH_TO_START }),
      packageName: 'io.kontourai.station',
      platform: 'ios',
      apnsEnvironment: 'production',
      ...(alertToken ? { alertToken } : {}),
    },
    key.thumbprint,
  );

  const appleCalls: AppleCall[] = [];
  const appleFetch = (async (input: string | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    appleCalls.push({
      url: String(input),
      headers,
      body:
        init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : String(init?.body ?? ''),
    });
    if (String(input).includes('api-manage-broadcast')) {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return new Response(null, {
        status: 201,
        headers: {
          'apns-channel-id': Buffer.from('test-channel').toString('base64'),
        },
      });
    }
    return (
      options.appleReply?.(appleCalls.length) ??
      new Response(null, { status: 200 })
    );
  }) as typeof fetch;
  const apnsKey = await fakeApnsKey();
  const gatewayConfig: GatewayConfig = {
    audiences: [GATEWAY.audience],
    allowedPackages: [],
    serviceAccount: null,
    perIpLimiter: allow,
    globalLimiter: allow,
    perKeyLimiter: allow,
    perTokenLimiter: allow,
    apns: {
      credentials: apnsKey.credentials,
      allowedBundles: [...NATIVE_PUSH_IOS_BUNDLES],
      channelAuth: { current: 'channel-auth-secret-0123456789abcdef0123' },
      channelPerIpLimiter: allow,
      channelPerDeviceLimiter: allow,
      channelPerKeyLimiter: allow,
      channelGlobalLimiter: allow,
      channelDeleteLimiter: allow,
      ledger: fakeLedger(),
      alertPerTokenLimiter: allow,
    },
    fetchImpl: appleFetch,
    nowSeconds: () => Math.floor(NOW / 1000),
  };
  const exchanges: Array<{ status: number; answer: unknown }> = [];
  const stationFetch = vi.fn(async (url: string, init: RequestInit) => {
    const response = await handleRequest(new Request(url, init), gatewayConfig);
    exchanges.push({
      status: response.status,
      answer: await response.clone().json(),
    });
    return response;
  });
  const slept: number[] = [];
  const webPushSend = vi.fn().mockResolvedValue('sent');
  const eventBus = new EventBus();
  const warn = vi.fn();
  const wiring = wireNotificationDelivery({
    enabled: true,
    homeDir,
    eventBus,
    logger: { warn },
    devicePairing: pairing,
    webPushService: { send: webPushSend },
    canUserReadSession: () => true,
    getNotification: async () => options.current?.(),
    apnsAlert: {
      sleep: async (ms) => {
        slept.push(ms);
      },
      devicePairing: pairing,
      signingKey: keys,
      gateway: GATEWAY,
      fetchImpl: stationFetch as unknown as typeof fetch,
      now: () => NOW,
    },
  });
  const iosRecord = () =>
    (
      JSON.parse(
        readFileSync(
          join(homeDir, 'security', 'native-push-ios-registrations.json'),
          'utf8',
        ),
      ) as { registrations: Record<string, Record<string, unknown>> }
    ).registrations[deviceId];
  return {
    pairing,
    keys,
    deviceId,
    registration,
    eventBus,
    wiring,
    appleCalls,
    slept,
    exchanges,
    stationFetch,
    webPushSend,
    warn,
    iosRecord,
    reopen: () =>
      new NativePushIosRegistrationStore(homeDir).list().get(deviceId),
    async startCard() {
      const publisher = wireAgentActivityPublisher({
        eventBus,
        devicePairing: new DevicePairingService({
          homeDir,
          environmentId: ENVIRONMENT_ID,
        }),
        signingKey: keys,
        sessionReaderFor: () => ({
          principalId: 'reader',
          listSessions: async () => [
            {
              sessionId: 's1',
              lifecycleState: 'running',
              status: 'running',
              isLoaded: true,
              entry: { key: 'started', at: NOW - 1000 },
            },
          ],
        }),
        gateway: GATEWAY,
        getsNotificationPushes,
        logger: { warn },
        fetchImpl: stationFetch as unknown as typeof fetch,
        now: () => NOW,
        windowMs: 1,
      });
      try {
        publisher.requestFlush();
        await publisher.drain();
      } finally {
        await publisher.stop();
      }
    },
    /** Emits, then waits until the gateway has answered `exchanges` sends. */
    async emit(notification: Notification, exchangesAfter: number) {
      eventBus.emit(
        SERVER_EVENTS.NOTIFICATION_DELIVERED,
        notification as never,
      );
      await vi.waitFor(() => expect(exchanges).toHaveLength(exchangesAfter));
      await settle();
    },
  };
}

/** Long enough for any send the router started to reach the fake Apple. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe('ApnsAlertChannel through the delivery router and the real gateway', () => {
  test('an approval reaches the phone as a fixed-text alert on the app topic; its words travel only sealed', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      const h = await harness();
      await h.emit(approval(), 1);
      expect(h.exchanges).toEqual([
        { status: 200, answer: { result: 'sent' } },
      ]);
      expect(h.appleCalls).toHaveLength(1);
      const [call] = h.appleCalls;
      expect(call?.url).toBe(
        `https://api.push.apple.com/3/device/${ALERT_TOKEN}`,
      );
      expect(call?.headers['apns-push-type']).toBe('alert');
      expect(call?.headers['apns-topic']).toBe('io.kontourai.station');
      expect(call?.headers['apns-collapse-id']).toBe(
        apnsAlertCollapseId(ENVIRONMENT_ID, 'n-approval'),
      );
      // Nothing the notification (or an agent) wrote is readable by Apple.
      expect(call?.body).not.toContain('secret-project');
      expect(call?.body).not.toContain('Approve');
      const payload = JSON.parse(call?.body ?? '{}');
      expect(payload.aps).toEqual({
        alert: APNS_ALERT_TEXT.attention,
        sound: 'default',
        'mutable-content': 1,
      });
      const key = h.keys.read();
      expect(payload.station).toMatchObject({
        v: 1,
        rid: h.registration.registrationId,
        sk: key?.thumbprint,
      });
      expect(
        open(
          payload.station.sealed,
          h.registration.payloadKey,
          `${NATIVE_PUSH_ALERT_SEALED_AAD_PREFIX}${h.registration.registrationId}`,
        ),
      ).toEqual({
        user_id: ENVIRONMENT_ID,
        notification_id: 'n-approval',
        urgency: 'attention',
        issued_at: String(NOW),
        title: SECRET_TITLE,
        body: SECRET_BODY,
      });
      // Domain-separated from the card: it does not open as one.
      expect(() =>
        open(
          payload.station.sealed,
          h.registration.payloadKey,
          `${NATIVE_PUSH_SEALED_AAD_PREFIX}${h.registration.registrationId}`,
        ),
      ).toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a tap can open the session: the sealed alert names it, with or without content', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      const h = await harness();
      const record = approval({
        metadata: { sessionId: 'thread-7', projectSlug: 'alpha' },
      });
      await h.emit(record, 1);
      h.wiring.preferences.patch({
        perSurface: {
          [`device:${h.deviceId}`]: { minUrgency: 'info', hideContent: true },
        },
      });
      await h.emit({ ...record, id: 'n-hidden' }, 2);
      expect(h.appleCalls).toHaveLength(2);
      const opened = h.appleCalls.map((call) => {
        const payload = JSON.parse(call.body ?? '{}');
        return open(
          payload.station.sealed,
          h.registration.payloadKey,
          `${NATIVE_PUSH_ALERT_SEALED_AAD_PREFIX}${h.registration.registrationId}`,
        );
      });
      for (const fields of opened)
        expect(fields).toMatchObject({
          session_id: 'thread-7',
          project_slug: 'alpha',
        });
      // Only inside the seal: Apple never reads the session.
      for (const call of h.appleCalls)
        expect(call.body).not.toContain('thread-7');
    } finally {
      vi.useRealTimers();
    }
  });

  test('hideContent: generic fixed text, and the sealed payload carries neither title nor body', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      const h = await harness();
      h.wiring.preferences.patch({
        perSurface: {
          [`device:${h.deviceId}`]: { minUrgency: 'info', hideContent: true },
        },
      });
      await h.emit(approval(), 1);
      expect(h.appleCalls).toHaveLength(1);
      const payload = JSON.parse(h.appleCalls[0]?.body ?? '{}');
      // Hidden, but still urgent: the privacy setting never quiets it.
      expect(payload.aps.alert).toEqual(APNS_ALERT_TEXT['hidden-urgent']);
      expect(payload.aps.sound).toBe('default');
      expect(h.appleCalls[0]?.headers['apns-priority']).toBe('10');
      expect(
        open(
          payload.station.sealed,
          h.registration.payloadKey,
          `${NATIVE_PUSH_ALERT_SEALED_AAD_PREFIX}${h.registration.registrationId}`,
        ),
      ).toEqual({
        user_id: ENVIRONMENT_ID,
        notification_id: 'n-approval',
        urgency: 'attention',
        issued_at: String(NOW),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('a registration without an alert token gets no alert; Web Push is unaffected', async () => {
    const h = await harness({ alertToken: null });
    h.eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, approval() as never);
    await settle();
    expect(h.webPushSend).not.toHaveBeenCalled();
    expect(h.stationFetch).not.toHaveBeenCalled();
    expect(h.appleCalls).toEqual([]);
  });

  test('hideContent keeps each urgency: failed stays loud, done stays quiet', async () => {
    const h = await harness();
    h.wiring.preferences.patch({
      perSurface: {
        [`device:${h.deviceId}`]: { minUrgency: 'info', hideContent: true },
      },
    });
    const withUrgency = (id: string, urgency: 'failed' | 'done') =>
      approval({
        id,
        category: 'agent-notice',
        metadata: {
          envelope: {
            v: 1,
            source: { kind: 'system', subsystem: 'test' },
            audience: { kind: 'owner' },
            urgency,
            interrupt: 'default',
          },
        },
      });
    await h.emit(withUrgency('n-failed', 'failed'), 1);
    await h.emit(withUrgency('n-done', 'done'), 2);
    const sent = h.appleCalls.map((call) => ({
      aps: JSON.parse(call.body).aps,
      priority: call.headers['apns-priority'],
    }));
    expect(sent).toEqual([
      {
        aps: {
          alert: APNS_ALERT_TEXT['hidden-urgent'],
          sound: 'default',
          'mutable-content': 1,
        },
        priority: '10',
      },
      {
        aps: { alert: APNS_ALERT_TEXT.hidden, 'mutable-content': 1 },
        priority: '5',
      },
    ]);
  });

  // The metadata each producer really stamps (approval-inbox.ts,
  // turn-completion-notifications.ts).
  const orchestration = (category: string) =>
    approval({
      id: `n-${category}`,
      category,
      source:
        category === 'approval-request' ? 'approval-inbox' : 'turn-completion',
      metadata:
        category === 'approval-request'
          ? {
              onActivityCard: true,
              requestKind: 'orchestration',
              requestKey: 'orchestration:s1:r1',
              sessionId: 's1',
              sessionKind: 'runtime',
              threadId: 's1',
            }
          : {
              onActivityCard: true,
              sessionId: 's1',
              sessionKind: 'runtime',
              threadId: 's1',
              turnId: 't1',
            },
    });

  test.each([
    'approval-request',
    'turn-completed',
    'turn-stopped',
    'turn-failed',
  ])(
    'an orchestration %s goes out as an alert push, whatever its Live Activity shows',
    async (category) => {
      const h = await harness();
      await h.emit(orchestration(category), 1);
      expect(h.appleCalls).toHaveLength(1);
    },
  );

  const registryApproval = (metadata: Record<string, unknown> = {}) =>
    approval({
      id: 'n-registry',
      source: 'approval-inbox',
      category: 'approval-request',
      metadata: {
        approvalId: 'a1',
        conversationId: 'c1',
        sessionId: 'c1',
        sessionKind: 'managed',
        requestKind: 'registry',
        requestKey: 'approval:a1',
        ...metadata,
      },
    });

  test.each([
    ['a plain registry approval (not on the card)', registryApproval()],
    [
      'a registry approval stamped runtime (requestKind registry needs the thread stamp)',
      registryApproval({ sessionKind: 'runtime', onActivityCard: true }),
    ],
    [
      'a registry approval naming another thread (the stamp must match the session)',
      registryApproval({ orchestrationThreadId: 'c2', onActivityCard: true }),
    ],
    [
      'an orchestration-kind approval of a non-runtime session (the sessionKind clause)',
      approval({
        id: 'n-managed',
        source: 'approval-inbox',
        category: 'approval-request',
        metadata: {
          onActivityCard: true,
          requestKind: 'orchestration',
          sessionId: 's1',
          sessionKind: 'managed',
        },
      }),
    ],
    // #2589: what approval-inbox.ts writes for an ephemeral (webhook)
    // session, which is not on the card: everything but the mark.
    [
      'the registry twin of an ephemeral Station-agent approval (the mark)',
      registryApproval({
        conversationId: 's1',
        sessionId: 's1',
        orchestrationThreadId: 's1',
      }),
    ],
    [
      'the orchestration approval of an ephemeral session (the mark)',
      approval({
        id: 'n-ephemeral',
        source: 'approval-inbox',
        category: 'approval-request',
        metadata: {
          requestKind: 'orchestration',
          requestKey: 'orchestration:s1:r1',
          sessionId: 's1',
          sessionKind: 'runtime',
          threadId: 's1',
        },
      }),
    ],
  ])('%s still alerts', async (_label, notification) => {
    const h = await harness();
    await h.emit(notification, 1);
    expect(h.appleCalls).toHaveLength(1);
    expect(JSON.parse(h.appleCalls[0]?.body ?? '{}').aps.alert).toEqual(
      APNS_ALERT_TEXT.attention,
    );
  });

  test('a failure notification uses the failed text; a done one is quiet; info is not carried', async () => {
    const h = await harness();
    const withUrgency = (id: string, urgency: 'failed' | 'done' | 'info') =>
      approval({
        id,
        category: 'agent-notice',
        metadata: {
          envelope: {
            v: 1,
            source: { kind: 'system', subsystem: 'test' },
            audience: { kind: 'owner' },
            urgency,
            interrupt: 'default',
          },
        },
      });
    await h.emit(withUrgency('n-failed', 'failed'), 1);
    await h.emit(withUrgency('n-done', 'done'), 2);
    h.eventBus.emit(
      SERVER_EVENTS.NOTIFICATION_DELIVERED,
      withUrgency('n-info', 'info') as never,
    );
    await settle();
    const texts = h.appleCalls.map((call) => JSON.parse(call.body).aps.alert);
    expect(texts).toEqual([APNS_ALERT_TEXT.failed, APNS_ALERT_TEXT.done]);
    expect(h.appleCalls.map((call) => call.headers['apns-priority'])).toEqual([
      '10',
      '5',
    ]);
  });

  test('an urgent alert the gateway could not take is tried again until it was taken', async () => {
    const h = await harness({
      appleReply: (nth) => new Response(null, { status: nth < 3 ? 503 : 200 }),
      current: () => approval(),
    });
    await h.emit(approval(), 3);
    await settle();
    expect(h.appleCalls).toHaveLength(3);
    expect(h.slept).toEqual([5_000, 15_000]);
    // Every attempt for this notification uses the same collapse ID.
    expect(
      new Set(h.appleCalls.map((call) => call.headers['apns-collapse-id']))
        .size,
    ).toBe(1);
  });

  test.each([
    ['was answered meanwhile', { status: 'actioned' as const }],
    ['is gone', undefined],
  ])('it is not tried again when the request %s', async (_label, change) => {
    const h = await harness({
      appleReply: () => new Response(null, { status: 503 }),
      current: () => change && approval(change),
    });
    await h.emit(approval(), 1);
    await settle();
    expect(h.appleCalls).toHaveLength(1);
  });

  test('a dead alert token (410 unregistered) is dropped; the registration and its ids stay', async () => {
    const h = await harness({
      appleReply: () =>
        Response.json({ reason: 'Unregistered' }, { status: 410 }),
    });
    await h.emit(approval(), 1);
    expect(h.exchanges).toEqual([
      { status: 410, answer: { result: 'unregistered' } },
    ]);
    const record = h.iosRecord();
    expect(record).not.toHaveProperty('alertToken');
    expect(record).toMatchObject({
      token: PUSH_TO_START,
      registrationId: h.registration.registrationId,
    });
    // Nothing more is sent to it.
    h.eventBus.emit(
      SERVER_EVENTS.NOTIFICATION_DELIVERED,
      approval({ id: 'n-second' }) as never,
    );
    await settle();
    expect(h.appleCalls).toHaveLength(1);
  });

  test('a 410 for an alerts-only phone removes its registration on disk', async () => {
    const h = await harness({
      alertsOnly: true,
      appleReply: () =>
        Response.json({ reason: 'Unregistered' }, { status: 410 }),
    });
    expect(h.reopen()?.alertToken).toBe(ALERT_TOKEN);
    await h.emit(approval(), 1);
    expect(h.exchanges).toEqual([
      { status: 410, answer: { result: 'unregistered' } },
    ]);
    expect(h.reopen()).toBeUndefined();
    expect(h.pairing.nativePushRegistrationId(h.deviceId)).toBeNull();
  });

  test('after a failed alert the surviving token still starts a card', async () => {
    const h = await harness({
      appleReply: (nth) =>
        nth === 1
          ? Response.json({ reason: 'Unregistered' }, { status: 410 })
          : new Response(null, { status: 200 }),
    });
    await h.emit(approval(), 1);
    expect(h.reopen()).not.toHaveProperty('alertToken');
    await h.startCard();
    expect(h.exchanges.map((x) => x.status)).toEqual([410, 200]);
    expect(h.reopen()).toMatchObject({
      registrationId: h.registration.registrationId,
      token: PUSH_TO_START,
      activity: { channelId: expect.any(String) },
    });
  });

  test('after a failed card start the surviving token still delivers an alert', async () => {
    const h = await harness({
      appleReply: (nth) =>
        nth === 2
          ? Response.json({ reason: 'Unregistered' }, { status: 410 })
          : new Response(null, { status: 200 }),
    });
    await h.startCard();
    expect(h.exchanges).toEqual([
      { status: 410, answer: { result: 'unregistered' } },
    ]);
    expect(h.reopen()).not.toHaveProperty('token');
    expect(h.reopen()).toMatchObject({
      registrationId: h.registration.registrationId,
      payloadKey: h.registration.payloadKey,
      alertToken: ALERT_TOKEN,
    });
    await h.emit(approval(), 2);
    expect(h.exchanges[1]).toEqual({ status: 200, answer: { result: 'sent' } });
    expect(h.appleCalls.at(-1)?.url).toContain(`/3/device/${ALERT_TOKEN}`);
  });

  test.each(['alert', 'card'])(
    'a delayed %s 410 cannot remove a new registration reusing the same token',
    async (kind) => {
      let replace: () => void;
      const h = await harness({
        appleReply: () => {
          replace();
          return Response.json({ reason: 'Unregistered' }, { status: 410 });
        },
      });
      let replacementId: string | undefined;
      replace = () => {
        h.pairing.clearNativePush(h.deviceId);
        replacementId = h.pairing.setNativePush(
          h.deviceId,
          {
            platform: 'ios',
            packageName: 'io.kontourai.station',
            apnsEnvironment: 'production',
            token: PUSH_TO_START,
            alertToken: ALERT_TOKEN,
          },
          h.registration.stationKey,
        ).registrationId;
      };
      if (kind === 'card') await h.startCard();
      else await h.emit(approval(), 1);
      expect(h.exchanges).toEqual([
        { status: 410, answer: { result: 'unregistered' } },
      ]);
      expect(replacementId).toBeDefined();
      expect(replacementId).not.toBe(h.registration.registrationId);
      expect(h.reopen()).toMatchObject({
        registrationId: replacementId,
        token: PUSH_TO_START,
        alertToken: ALERT_TOKEN,
      });
    },
  );

  test('a phone re-registered with a new alert token keeps it after a 410 for the old one', async () => {
    const h = await harness();
    const channel = new ApnsAlertChannel({
      devicePairing: h.pairing,
      signingKey: h.keys,
      gateway: GATEWAY,
      logger: { warn: vi.fn() },
      fetchImpl: (async () =>
        Response.json({ result: 'unregistered' }, { status: 410 })) as never,
    });
    const refs = channel.registrations();
    expect(refs).toEqual([
      { surface: `device:${h.deviceId}`, ref: h.deviceId },
    ]);
    // The phone refreshes its token while the old one is in flight.
    h.pairing.setNativePush(
      h.deviceId,
      {
        token: PUSH_TO_START,
        packageName: 'io.kontourai.station',
        platform: 'ios',
        apnsEnvironment: 'production',
        alertToken: 'ef'.repeat(32),
      },
      h.registration.stationKey,
    );
    const outcomes = await channel.deliver(
      approval(),
      {
        v: 1,
        source: { kind: 'system', subsystem: 'approvals' },
        audience: { kind: 'owner' },
        urgency: 'attention',
        interrupt: 'default',
      },
      [
        {
          surface: `device:${h.deviceId}`,
          ref: h.deviceId,
          hideContent: false,
        },
      ],
    );
    expect(outcomes).toEqual([{ ref: h.deviceId, result: 'gone' }]);
    expect(h.iosRecord()?.alertToken).toBe('ef'.repeat(32));
  });

  test('a registration pinned to another push key is not sent to', async () => {
    const h = await harness();
    const other = new ApnsAlertChannel({
      devicePairing: {
        ...h.pairing,
        listNativePushRegistrationsByPlatform: () => ({
          registrations: [
            {
              deviceId: h.deviceId,
              registration: { ...h.registration, stationKey: 'z'.repeat(43) },
            },
          ],
          unreadable: [],
        }),
        clearNativePushIosToken: vi.fn(),
        environmentId: () => ENVIRONMENT_ID,
      },
      signingKey: h.keys,
      gateway: GATEWAY,
      logger: { warn: vi.fn() },
      fetchImpl: h.stationFetch as never,
    });
    other.registrations();
    const outcomes = await other.deliver(
      approval(),
      {
        v: 1,
        source: { kind: 'system', subsystem: 'approvals' },
        audience: { kind: 'owner' },
        urgency: 'attention',
        interrupt: 'default',
      },
      [
        {
          surface: `device:${h.deviceId}`,
          ref: h.deviceId,
          hideContent: false,
        },
      ],
    );
    expect(outcomes).toEqual([{ ref: h.deviceId, result: 'rejected' }]);
    expect(h.stationFetch).not.toHaveBeenCalled();
  });

  test('dismissing the notification sends nothing more: APNs alerts cannot be retracted', async () => {
    const h = await harness();
    await h.emit(approval(), 1);
    expect(h.appleCalls).toHaveLength(1);
    h.eventBus.emit(
      SERVER_EVENTS.NOTIFICATION_DISMISSED,
      approval({ status: 'dismissed' }) as never,
    );
    await settle();
    expect(h.appleCalls).toHaveLength(1);
  });
});

describe('composeApnsAlertPlaintext', () => {
  test.each([true, false])(
    'APNs seals the published approval IDs (known: %s)',
    (known) => {
      const payload = JSON.parse(
        composeApnsAlertPlaintext({
          stationId: ENVIRONMENT_ID,
          notification: {
            source: 'approval-inbox',
            id: 'approval-fixture',
            title: 'Approval fixture',
            metadata: known
              ? { allowedDecisions: approvalDecisions({ canAllow: false }) }
              : {},
          },
          urgency: 'attention',
          hideContent: true,
          now: NOW,
        }),
      );
      expect(payload.allowedDecisions).toBe(known ? 'decline' : undefined);
    },
  );

  test('the session reference is never cut, however long the text', () => {
    const session = {
      session_id: `t${'x'.repeat(127)}`,
      project_slug: `p${'y'.repeat(127)}`,
    };
    const plaintext = composeApnsAlertPlaintext({
      stationId: 'station-1',
      notification: {
        id: 'n-1',
        title: 'T'.repeat(5000),
        body: 'B'.repeat(5000),
      },
      urgency: 'attention',
      hideContent: false,
      now: 1,
      session,
    });
    expect(JSON.parse(plaintext)).toMatchObject(session);
    expect(Buffer.byteLength(plaintext, 'utf8')).toBeLessThanOrEqual(2_000);
  });

  test('#3382: the sealed title and body are in display form', () => {
    const RLO = String.fromCodePoint(0x202e);
    const plaintext = composeApnsAlertPlaintext({
      stationId: ENVIRONMENT_ID,
      notification: {
        id: 'n',
        title: `Approve ${RLO}echo a\nrm -rf /`,
        body: `run${RLO} it`,
      },
      urgency: 'attention',
      hideContent: false,
      now: NOW,
    });
    const fields = JSON.parse(plaintext) as Record<string, string>;
    expect(fields.title).toBe(
      `Approve echo a ${String.fromCodePoint(0x23ce)} rm -rf /`,
    );
    expect(fields.body).toBe('run it');
  });

  test('long text is shortened (body first) to fit the gateway limit once sealed', () => {
    const plaintext = composeApnsAlertPlaintext({
      stationId: ENVIRONMENT_ID,
      notification: {
        id: 'n',
        title: 'T'.repeat(5000),
        body: 'é'.repeat(5000),
      },
      urgency: 'attention',
      hideContent: false,
      now: NOW,
    });
    expect(Buffer.byteLength(plaintext, 'utf8')).toBeLessThanOrEqual(2000);
    const fields = JSON.parse(plaintext) as Record<string, string>;
    expect([...fields.title!].length).toBe(200);
    expect(fields.title!.endsWith('…')).toBe(true);
  });
});
