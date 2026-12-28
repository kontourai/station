import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import type {
  Notification,
  NotificationEnvelopeV1,
} from '@kontourai/station-contracts/notification';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import type { WebPushService } from '../../../services/notifications/web-push-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { pairedDevicePrincipal } from '../../bootstrap/orchestration-request-principal.js';
import { wireNotificationDelivery } from '../notification-delivery-wiring.js';

const makeTempDir = trackTempDirs();

const device = (overrides: Partial<PairedDevice>): PairedDevice =>
  ({
    name: 'Device',
    scope: 'orchestration:read orchestration:operate',
    kind: 'device',
    createdAt: 1,
    revokedAt: null,
    ...overrides,
  }) as PairedDevice;

const DEVICES = [
  // RD-2: the operator's own devices, approved without naming a person.
  device({ id: 'phone' }),
  device({ id: 'tablet' }),
  // A delegated Station that push-subscribed.
  device({ id: 'delegate', kind: 'delegation' }),
  // A housemate's phone, bound to them: never the operator's audience.
  device({
    id: 'housemate',
    principalBinding: {
      provider: 'tailscale-serve',
      subject: 'housemate@example.test',
      approvedAt: 1,
      approvalId: 'housemate-approval',
      approvedBy: LOCAL_OPERATOR_PRINCIPAL_ID,
    },
  }),
];

const NOW = new Date('2026-09-24T12:00:00Z');

function approval(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'n-approval',
    source: 'approval-inbox',
    category: 'approval-request',
    title: 'Approval needed',
    priority: 'high',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: NOW.toISOString(),
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

function agentNotice(): Notification {
  const envelope: NotificationEnvelopeV1 = {
    v: 1,
    source: { kind: 'agent', sessionId: 'session-1', assurance: 'bound' },
    audience: { kind: 'session-readers', sessionId: 'session-1' },
    urgency: 'attention',
    interrupt: 'default',
  };
  return approval({
    id: 'n-agent',
    source: 'agent',
    category: 'agent-attention',
    title: 'Need approval to run migration',
    metadata: { envelope },
  });
}

let home: string;
beforeEach(() => {
  home = makeTempDir('delivery-wiring-');
});
afterEach(() => {
  vi.useRealTimers();
});

function wire(
  overrides: Partial<Parameters<typeof wireNotificationDelivery>[0]> = {},
) {
  const eventBus = new EventBus();
  const send = vi.fn<WebPushService['send']>().mockResolvedValue('sent');
  const canUserReadSession =
    overrides.canUserReadSession ??
    vi.fn((_sessionId: string, _authority: SessionReadAuthority) => true);
  const getNotification =
    overrides.getNotification ??
    vi.fn(async (_id: string): Promise<Notification | undefined> => undefined);
  const logger_ = { warn: vi.fn() };
  const wiring = wireNotificationDelivery({
    enabled: true,
    homeDir: home,
    eventBus,
    logger: logger_,
    devicePairing: {
      listDevices: () => DEVICES,
      deviceLocality: () => undefined,
      listPushSubscriptions: () =>
        DEVICES.map(({ id }) => ({
          deviceId: id,
          subscription: {
            endpoint: `https://push.example.test/${id}`,
            keys: { p256dh: `p-${id}`, auth: `a-${id}` },
          },
        })),
      clearPushSubscription: vi.fn(),
    },
    webPushService: { send },
    ...overrides,
    canUserReadSession,
    getNotification,
  });
  const pushedTo = () =>
    send.mock.calls.map(([subscription]) =>
      subscription.endpoint.split('/').pop(),
    );
  return {
    eventBus,
    send,
    canUserReadSession,
    getNotification,
    wiring,
    pushedTo,
    logger_,
  };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('wireNotificationDelivery (production composition)', () => {
  test("an approval reaches the owner's family devices, never a delegated Station", async () => {
    const { eventBus, pushedTo } = wire();
    eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, approval() as never);
    await flush();
    expect(pushedTo()).toEqual(['phone', 'tablet']);
  });

  test.each([
    ['answered “It’s mine”', true],
    ['not answered as the operator’s', false],
  ] as const)(
    'a pairing request reaches a phone tied to a login %s only when that login is the operator’s; never a housemate',
    async (_label, ownersLogin) => {
      const OWNER_LOGIN = 'owner@example.test';
      const devices = [
        ...DEVICES,
        device({
          id: 'owner-login-phone',
          principalBinding: {
            provider: 'tailscale-serve',
            subject: OWNER_LOGIN,
            approvedAt: 1,
            approvalId: 'owner-login-approval',
            approvedBy: LOCAL_OPERATOR_PRINCIPAL_ID,
          },
        }),
      ];
      const asked: string[] = [];
      const { eventBus, pushedTo } = wire({
        devicePairing: {
          listDevices: () => devices,
          deviceLocality: () => undefined,
          listPushSubscriptions: () =>
            devices.map(({ id }) => ({
              deviceId: id,
              subscription: {
                endpoint: `https://push.example.test/${id}`,
                keys: { p256dh: `p-${id}`, auth: `a-${id}` },
              },
            })),
          clearPushSubscription: vi.fn(),
          isOperatorOwnedPrincipalId: (principalId: string) => {
            asked.push(principalId);
            return (
              ownersLogin &&
              principalId === `human:tailscale-serve:${OWNER_LOGIN}`
            );
          },
        },
      });
      eventBus.emit(
        SERVER_EVENTS.NOTIFICATION_DELIVERED,
        approval({
          id: 'n-pairing',
          source: 'device-pairing',
          category: 'pairing-request',
          title: 'A device asks to pair',
        }) as never,
      );
      await flush();
      expect(asked).toContain(`human:tailscale-serve:${OWNER_LOGIN}`);
      expect(pushedTo()).toEqual(
        ownersLogin
          ? ['phone', 'tablet', 'owner-login-phone']
          : ['phone', 'tablet'],
      );
    },
  );

  test("an agent notification asks the session read model with each device's own authority", async () => {
    // The operator's phone and tablet share the operator's authority, so the
    // distinct reader is the housemate's own phone.
    const housemate = DEVICES[3]!;
    const tabletAuthority = sessionReadAuthorityFromRequest(
      pairedDevicePrincipal(housemate, undefined).id,
      undefined,
      undefined,
    );
    const { eventBus, pushedTo, canUserReadSession } = wire({
      canUserReadSession: vi.fn(
        (sessionId: string, authority: SessionReadAuthority) =>
          sessionId === 'session-1' &&
          JSON.stringify(authority) === JSON.stringify(tabletAuthority),
      ),
    });
    eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, agentNotice() as never);
    await flush();
    expect(pushedTo()).toEqual(['housemate']);
    // The operator's own authority is asked too (for its local surfaces).
    const operatorAuthority = sessionReadAuthorityFromRequest(
      LOCAL_OPERATOR_PRINCIPAL_ID,
      undefined,
      undefined,
    );
    expect(
      vi
        .mocked(canUserReadSession)
        .mock.calls.some(
          ([, authority]) =>
            JSON.stringify(authority) === JSON.stringify(operatorAuthority),
        ),
    ).toBe(true);
  });

  test('an escalation re-reads the store: sent if still unread, not if read', async () => {
    vi.useFakeTimers({ now: NOW });
    const focusOnDesk = {
      snapshotForPrincipals: () =>
        new Map([
          [
            'local:desk-tab' as const,
            {
              state: 'focused' as const,
              // A fresh report whenever it is asked for.
              reportedAt: Date.now(),
              principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
            },
          ],
        ]),
    };
    for (const read of [false, true]) {
      const record = approval({
        id: read ? 'n-read' : 'n-unread',
        ...(read ? { status: 'dismissed' as const } : {}),
      });
      const { eventBus, pushedTo, getNotification } = wire({
        focus: focusOnDesk,
        inAppLiveness: { isLive: () => true },
        getNotification: vi.fn(async (id: string) =>
          id === record.id ? record : undefined,
        ),
      });
      eventBus.emit(
        SERVER_EVENTS.NOTIFICATION_DELIVERED,
        approval({ id: record.id }) as never,
      );
      await flush();
      // The person is at their desk: the phone waits.
      expect(pushedTo()).toEqual([]);
      await vi.advanceTimersByTimeAsync(180_000);
      expect(getNotification).toHaveBeenCalledWith(record.id);
      expect(pushedTo()).toEqual(read ? [] : ['phone', 'tablet']);
    }
  });

  describe('a record that names a session reaches only surfaces that can read it', () => {
    const secretApproval = () =>
      approval({
        id: 'n-secret',
        title: 'Approve running `rm -rf /secret-project`',
        // The legacy approval producer's shape: no envelope, a session.
        metadata: { sessionId: 'secret-session', sessionKind: 'runtime' },
      });
    const enveloped = () =>
      approval({
        id: 'n-secret-enveloped',
        title: 'Approve running `rm -rf /secret-project`',
        metadata: {
          envelope: {
            v: 1,
            source: { kind: 'system', subsystem: 'approvals' },
            audience: { kind: 'owner' },
            urgency: 'attention',
            interrupt: 'default',
            target: { kind: 'session', sessionId: 'secret-session' },
          },
        },
      });

    test.each([
      ['a legacy approval', secretApproval],
      ['an enveloped owner notification with a session target', enveloped],
    ])(
      '%s: no push and no feed entry for a device that cannot read the session',
      async (_label, record) => {
        const { eventBus, pushedTo, wiring } = wire({
          canUserReadSession: vi.fn(() => false),
        });
        const feed = wiring.desktopHostChannel!;
        const desktop =
          'local:desktop-7c9e6679-7425-40de-944b-e07fc1f90ae7' as const;
        feed.read('device:phone', 0);
        feed.read(desktop, 0);
        eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, record() as never);
        await flush();
        expect(pushedTo()).toEqual([]);
        expect(feed.read('device:phone', 0).entries).toEqual([]);
        expect(feed.read(desktop, 0).entries).toEqual([]);
      },
    );

    test.each([
      ['a legacy approval', secretApproval],
      ['an enveloped owner notification with a session target', enveloped],
    ])(
      '%s: the operator’s devices get it when the operator can read it',
      async (_label, record) => {
        // RD-2 (inverted from a per-device reader): the operator's phone and
        // tablet read as the operator; the housemate's phone never gets an
        // owner notice.
        const tabletAuthority = JSON.stringify(
          sessionReadAuthorityFromRequest(
            LOCAL_OPERATOR_PRINCIPAL_ID,
            undefined,
            undefined,
          ),
        );
        const { eventBus, pushedTo, wiring } = wire({
          canUserReadSession: vi.fn(
            (sessionId: string, authority: SessionReadAuthority) =>
              sessionId === 'secret-session' &&
              JSON.stringify(authority) === tabletAuthority,
          ),
        });
        wiring.desktopHostChannel!.read('device:tablet', 0);
        eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, record() as never);
        await flush();
        expect(pushedTo()).toEqual(['phone', 'tablet']);
        expect(
          wiring.desktopHostChannel!.read('device:tablet', 0).entries,
        ).toHaveLength(1);
      },
    );
  });

  test('every OS link names this Station, read per delivery: Web Push and the desktop feed', async () => {
    let environmentId = 'env-first';
    const { eventBus, send, wiring } = wire({
      devicePairing: {
        listDevices: () => DEVICES,
        deviceLocality: () => undefined,
        listPushSubscriptions: () => [
          {
            deviceId: 'phone',
            subscription: {
              endpoint: 'https://push.example.test/phone',
              keys: { p256dh: 'p-phone', auth: 'a-phone' },
            },
          },
        ],
        clearPushSubscription: vi.fn(),
        environmentId: () => environmentId,
      },
    });
    const feed = wiring.desktopHostChannel!;
    feed.read('device:tablet', 0);
    const linkOf = (payload: unknown) =>
      new URL(
        String(
          (payload as { url?: unknown; data?: { url?: unknown } }).url ??
            (payload as { data?: { url?: unknown } }).data?.url,
        ),
        'https://station.invalid',
      );
    const stations = () => ({
      webPush: send.mock.calls.map(([, payload]) =>
        linkOf(payload).searchParams.get('station'),
      ),
      desktop: feed
        .read('device:tablet', 0)
        .entries.map((entry) =>
          entry.kind === 'alert' && entry.link
            ? new URL(entry.link, 'https://station.invalid').searchParams.get(
                'station',
              )
            : null,
        ),
    });
    eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, approval() as never);
    await flush();
    expect(stations()).toEqual({
      webPush: ['env-first'],
      desktop: ['env-first'],
    });
    // An environment reset replaces the id: the next delivery carries it.
    environmentId = 'env-reset';
    eventBus.emit(
      SERVER_EVENTS.NOTIFICATION_DELIVERED,
      approval({ id: 'n-second' }) as never,
    );
    await flush();
    expect(stations()).toEqual({
      webPush: ['env-first', 'env-reset'],
      desktop: ['env-first', 'env-reset'],
    });
  });

  test('a paired device may hold a feed only if it is in the family', () => {
    const { wiring } = wire();
    expect(wiring.isFeedDevice('phone')).toBe(true);
    expect(wiring.isFeedDevice('delegate')).toBe(false);
    expect(wiring.isFeedDevice('unknown')).toBe(false);
  });

  test('disabled (hosted): nothing subscribes and no desktop feed exists', async () => {
    const { eventBus, send, wiring } = wire({ enabled: false });
    eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, approval() as never);
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(wiring.desktopHostChannel).toBeUndefined();
  });
});
