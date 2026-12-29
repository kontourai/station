import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Notification } from '@kontourai/station-contracts/notification';
import { type NotificationEnvelopeV1 } from '@kontourai/station-contracts/notification';
import {
  defaultNotificationPreferences,
  type NotificationPreferencesV1,
} from '@kontourai/station-contracts/notification-preferences';
import {
  SERVER_EVENTS,
  type ServerEventName,
} from '@kontourai/station-contracts/runtime-events';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';
import type { EventBus } from '../../../orchestration/event-bus.js';
import {
  NOTIFICATION_PREFERENCES_FILE,
  NotificationPreferencesStore,
} from '../../notification-preferences.js';
import type { AudienceResolver } from '../audience-resolver.js';
import type {
  ChannelTarget,
  DeliveryChannel,
  DeliveryOutcome,
  SurfaceId,
} from '../channel.js';
import type { FocusEntry } from '../policy.js';
import {
  type FocusSource,
  type NotificationDeliveryRouterOptions,
  wireNotificationDeliveryRouter,
} from '../router.js';

const makeTempDir = trackTempDirs();

const NOW = Date.UTC(2026, 8, 24, 12, 0, 0);
const PHONE: SurfaceId = 'device:phone';
const LAPTOP: SurfaceId = 'device:laptop';
const ALICE = 'principal:alice';

type Listener = (message: {
  event: ServerEventName;
  data?: Record<string, unknown>;
}) => void;

/**
 * A bus that calls its one listener WITHOUT a try/catch, so a throw that
 * escapes the router fails the test instead of being swallowed the way the
 * real EventBus swallows it.
 */
function rawBus() {
  let listener: Listener | undefined;
  const bus = {
    subscribe(fn: Listener) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
  } as unknown as EventBus;
  return {
    bus,
    emit(event: ServerEventName, data?: unknown) {
      listener?.({ event, data: data as Record<string, unknown> });
    },
    subscribed: () => listener !== undefined,
  };
}

class RecordingChannel implements DeliveryChannel {
  readonly deliveries: Array<{
    id: string;
    title: string;
    to: ChannelTarget[];
  }> = [];
  readonly retractions: Array<{ id: string; to: ChannelTarget[] }> = [];
  readonly capabilities;
  constructor(
    readonly kind: DeliveryChannel['kind'],
    private readonly surfaces: SurfaceId[],
    retract: boolean,
  ) {
    this.capabilities = { retract, sealed: true, wakesClosedApp: true };
    if (!retract) this.retract = undefined;
  }
  registrations() {
    return this.surfaces.map((surface) => ({ surface, ref: `${surface}#ref` }));
  }
  async deliver(
    notification: Notification,
    _envelope: NotificationEnvelopeV1,
    to: ChannelTarget[],
  ): Promise<DeliveryOutcome[]> {
    this.deliveries.push({
      id: notification.id,
      title: notification.title,
      to,
    });
    return to.map(({ ref }) => ({ ref, result: 'sent' }));
  }
  retract?: (id: string, to: ChannelTarget[]) => Promise<void> = async (
    id,
    to,
  ) => {
    this.retractions.push({ id, to });
  };
}

function notification(
  overrides: Partial<Notification> & { envelope?: NotificationEnvelopeV1 } = {},
): Notification {
  const { envelope = agentEnvelope(), ...rest } = overrides;
  return {
    id: 'n-1',
    source: 'agent',
    category: 'agent-attention',
    title: 'Need approval to run migration',
    priority: 'high',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: new Date(NOW).toISOString(),
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    metadata: { envelope },
    ...rest,
  };
}

function agentEnvelope(
  overrides: Partial<NotificationEnvelopeV1> = {},
): NotificationEnvelopeV1 {
  return {
    v: 1,
    source: { kind: 'agent', sessionId: 'session-1', assurance: 'bound' },
    audience: { kind: 'session-readers', sessionId: 'session-1' },
    urgency: 'attention',
    interrupt: 'default',
    ...overrides,
  };
}

const everyone: AudienceResolver = {
  resolve: () => ({
    deviceSurfaces: new Set([PHONE, LAPTOP]),
    includesOperator: true,
    principalOf: new Map([
      [PHONE, ALICE],
      [LAPTOP, ALICE],
    ]),
    operatorPrincipalId: 'human:local:operator',
  }),
};

function focusOn(
  surfaces: SurfaceId[] | SurfaceId,
  principalId = ALICE,
): FocusSource & { asked: string[][] } {
  const asked: string[][] = [];
  const list = Array.isArray(surfaces) ? surfaces : [surfaces];
  return {
    asked,
    snapshotForPrincipals: (principalIds) => {
      asked.push([...principalIds]);
      return new Map<SurfaceId, FocusEntry>(
        list.map((surface) => [
          surface,
          { state: 'focused', reportedAt: NOW, principalId },
        ]),
      );
    },
  };
}

function setup(
  overrides: Partial<NotificationDeliveryRouterOptions> & {
    prefs?: NotificationPreferencesV1;
  } = {},
) {
  const bus = rawBus();
  const logger = { warn: vi.fn() };
  const timers: Array<{
    callback: () => void;
    delayMs: number;
    cancelled: boolean;
  }> = [];
  const retracting = new RecordingChannel('fcm-alert', [PHONE, LAPTOP], true);
  const plain = new RecordingChannel('web-push', [PHONE, LAPTOP], false);
  const current = new Map<string, Notification>();
  const prefs = overrides.prefs ?? defaultNotificationPreferences();
  const router = wireNotificationDeliveryRouter({
    eventBus: bus.bus,
    channels: [retracting, plain],
    resolver: everyone,
    preferences: { current: () => prefs },
    logger,
    inAppLiveness: { isLive: () => true },
    now: () => NOW,
    timeZone: 'UTC',
    readNotification: async (id) => current.get(id),
    setTimer: (callback, delayMs) => {
      const timer = { callback, delayMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    ...overrides,
  });
  return { bus, logger, timers, retracting, plain, current, router };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

async function fire(timer: { callback: () => void; cancelled: boolean }) {
  expect(timer.cancelled).toBe(false);
  timer.callback();
  await flush();
}

describe('NotificationDeliveryRouter', () => {
  test('nothing focused: every audience surface on every channel, in the emit turn', () => {
    const { bus, retracting, plain } = setup();
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
    // Synchronous: no await before the channels were called.
    expect(plain.deliveries.map((d) => d.to.map((t) => t.surface))).toEqual([
      [PHONE, LAPTOP],
    ]);
    expect(retracting.deliveries).toHaveLength(1);
  });

  test('only surfaces the resolver returned are targeted', () => {
    const { bus, plain } = setup({
      resolver: {
        resolve: () => ({
          deviceSurfaces: new Set([PHONE]),
          includesOperator: false,
        }),
      },
    });
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
    expect(plain.deliveries[0]?.to.map((t) => t.surface)).toEqual([PHONE]);
  });

  test('hideContent from the surface preference reaches the channel target', () => {
    const prefs = defaultNotificationPreferences();
    prefs.perSurface[PHONE] = { minUrgency: 'info', hideContent: true };
    const { bus, plain } = setup({ prefs });
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
    expect(
      plain.deliveries[0]?.to.map((t) => [t.surface, t.hideContent]),
    ).toEqual([
      [PHONE, true],
      [LAPTOP, false],
    ]);
  });

  describe('a snoozed chat', () => {
    const SNOOZED_AT = NOW - 60_000;
    /** Alice snoozed session-1's chat; Bob, on the laptop, did not. */
    const snoozedFor = (at: () => number | undefined) => ({
      isSnoozed: (principal: string, session: string, since?: string) => {
        const snoozedAt = at();
        return (
          principal === ALICE &&
          session === 'session-1' &&
          snoozedAt !== undefined &&
          (since === undefined || Date.parse(since) <= snoozedAt)
        );
      },
      resolver: {
        resolve: () => ({
          deviceSurfaces: new Set([PHONE, LAPTOP]),
          includesOperator: false,
          principalOf: new Map([
            [PHONE, ALICE],
            [LAPTOP, 'principal:bob'],
          ]),
        }),
      } satisfies AudienceResolver,
    });
    const sentTo = (channel: RecordingChannel) =>
      channel.deliveries.map((d) => d.to.map((t) => t.surface));

    test.each(['done', 'info'] as const)(
      '%s reaches only who did not snooze it',
      (urgency) => {
        const { bus, plain, retracting } = setup(snoozedFor(() => SNOOZED_AT));
        bus.emit(
          SERVER_EVENTS.NOTIFICATION_DELIVERED,
          notification({ envelope: agentEnvelope({ urgency }) }),
        );
        expect(sentTo(plain)).toEqual([[LAPTOP]]);
        expect(sentTo(retracting)).toEqual([[LAPTOP]]);
      },
    );

    test.each(['attention', 'failed'] as const)(
      'a new %s goes out to everybody',
      (urgency) => {
        const { bus, plain } = setup(snoozedFor(() => SNOOZED_AT));
        bus.emit(
          SERVER_EVENTS.NOTIFICATION_DELIVERED,
          notification({ envelope: agentEnvelope({ urgency }) }),
        );
        expect(sentTo(plain)).toEqual([[PHONE, LAPTOP]]);
      },
    );

    test('a request snoozed while its alert waited is not sent after all', async () => {
      let snoozedAt: number | undefined;
      const { bus, plain, timers, current } = setup({
        isSnoozed: snoozedFor(() => snoozedAt).isSnoozed,
        focus: focusOn(LAPTOP),
      });
      const asked = notification();
      current.set(asked.id, asked);
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, asked);
      expect(timers).toHaveLength(1);
      snoozedAt = NOW + 1000;
      await fire(timers[0]!);
      expect(plain.deliveries).toEqual([]);
    });

    test('an unreadable snooze never swallows an alert', () => {
      const { bus, plain, logger } = setup({
        isSnoozed: () => {
          throw new Error('unreadable');
        },
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(sentTo(plain)).toEqual([[PHONE, LAPTOP]]);
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  describe('escalation', () => {
    test('another surface focused: deferred, then sent only because it is still unread', async () => {
      const { bus, timers, plain, current, router } = setup({
        focus: focusOn(LAPTOP),
      });
      const n = notification();
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, n);
      expect(plain.deliveries).toHaveLength(0);
      expect(timers).toHaveLength(1);
      expect(timers[0]?.delayMs).toBe(180_000);
      expect(router.pendingEscalations()).toEqual(['n-1']);

      current.set(n.id, n);
      await fire(timers[0]!);
      expect(plain.deliveries.map((d) => d.to.map((t) => t.surface))).toEqual([
        [PHONE],
      ]);
      expect(router.pendingEscalations()).toEqual([]);
    });

    test.each([
      [
        'read on another surface',
        notification({
          envelope: agentEnvelope({
            readAt: new Date(NOW).toISOString(),
            readBy: LAPTOP,
          }),
        }),
      ],
      [
        'dismissed',
        notification({
          envelope: agentEnvelope({
            dismissedAt: new Date(NOW).toISOString(),
            dismissedBy: LAPTOP,
          }),
        }),
      ],
      ['no longer delivered', notification({ status: 'dismissed' })],
      ['gone from the store', undefined],
    ])(
      'not sent when the record is %s at re-check time',
      async (_label, record) => {
        const { bus, timers, plain, retracting, current } = setup({
          focus: focusOn(LAPTOP),
        });
        bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
        if (record) current.set('n-1', record);
        await fire(timers[0]!);
        expect(plain.deliveries).toHaveLength(0);
        expect(retracting.deliveries).toHaveLength(0);
      },
    );

    test('info/done while another surface is focused are not deferred at all', () => {
      const { bus, timers, plain } = setup({ focus: focusOn(LAPTOP) });
      bus.emit(
        SERVER_EVENTS.NOTIFICATION_DELIVERED,
        notification({
          category: 'agent-done',
          envelope: agentEnvelope({ urgency: 'done' }),
        }),
      );
      expect(timers).toHaveLength(0);
      expect(plain.deliveries).toHaveLength(0);
    });
  });

  test.each([
    ['a newer envelope version', { v: 2 }],
    ['a malformed envelope', 'not-an-object'],
  ])(
    "%s is the owner's in-app view only: nothing is pushed",
    (_label, envelope) => {
      const { bus, plain, retracting } = setup();
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
        ...notification({ category: 'approval-request' }),
        metadata: { envelope },
      });
      expect(plain.deliveries).toHaveLength(0);
      expect(retracting.deliveries).toHaveLength(0);
    },
  );

  test('control: the same record with no envelope at all is legacy and is pushed', () => {
    const { bus, plain } = setup();
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
      ...notification({ category: 'approval-request' }),
      metadata: {},
    });
    expect(plain.deliveries).toHaveLength(1);
  });

  test("a project muted by the envelope's source.projectId (what the inbox Mute sends) is not pushed", () => {
    const home = makeTempDir('router-mute-');
    try {
      const store = new NotificationPreferencesStore(home);
      const envelope = agentEnvelope({
        source: {
          kind: 'agent',
          sessionId: 'session-1',
          projectId: 'project-alpha',
          assurance: 'bound',
        },
      });
      // The inbox's Mute: key taken straight from the envelope.
      if (envelope.source.kind !== 'agent') throw new Error('agent source');
      store.patch({ perProject: { [envelope.source.projectId!]: 'off' } });
      const { bus, plain } = setup({ preferences: store });
      bus.emit(
        SERVER_EVENTS.NOTIFICATION_DELIVERED,
        notification({ envelope }),
      );
      expect(plain.deliveries).toHaveLength(0);
      // Control: another project still goes out.
      bus.emit(
        SERVER_EVENTS.NOTIFICATION_DELIVERED,
        notification({
          id: 'n-2',
          envelope: agentEnvelope({
            source: {
              kind: 'agent',
              sessionId: 'session-1',
              projectId: 'project-beta',
              assurance: 'bound',
            },
          }),
        }),
      );
      expect(plain.deliveries.map((d) => d.id)).toEqual(['n-2']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  describe('unreadable preferences (a corrupted file)', () => {
    let home: string;
    beforeEach(() => {
      home = makeTempDir('router-prefs-');
      writeFileSync(
        join(home, NOTIFICATION_PREFERENCES_FILE),
        '{"schemaVersion":1,"agentNotifications":"off"', // truncated
        { mode: 0o600 },
      );
    });

    test('an agent notification is not pushed: its mute cannot be honoured', () => {
      const { bus, plain, retracting } = setup({
        preferences: new NotificationPreferencesStore(home),
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(plain.deliveries).toHaveLength(0);
      expect(retracting.deliveries).toHaveLength(0);
    });

    test('an approval still goes out, with content hidden on every surface', () => {
      const { bus, plain } = setup({
        preferences: new NotificationPreferencesStore(home),
      });
      const approval = notification({ category: 'approval-request' });
      delete approval.metadata;
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, approval);
      expect(
        plain.deliveries[0]?.to.map((t) => [t.surface, t.hideContent]),
      ).toEqual([
        [PHONE, true],
        [LAPTOP, true],
      ]);
    });
  });

  describe('focus', () => {
    test("is asked only for the audience's principals", () => {
      const focus = focusOn(LAPTOP);
      const { bus } = setup({ focus });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(focus.asked).toEqual([[ALICE, 'human:local:operator']]);
    });

    test('a report whose principal is not the one the surface resolves to quiets no one', () => {
      const { bus, plain, timers } = setup({
        focus: focusOn(LAPTOP, 'principal:mallory'),
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(timers).toHaveLength(0);
      expect(plain.deliveries[0]?.to.map((t) => t.surface)).toEqual([
        PHONE,
        LAPTOP,
      ]);
    });

    test('a focused surface with no live in-app channel quiets no one', () => {
      const { bus, plain, timers } = setup({
        focus: focusOn(LAPTOP),
        inAppLiveness: { isLive: (surface) => surface !== LAPTOP },
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(timers).toHaveLength(0);
      expect(plain.deliveries[0]?.to.map((t) => t.surface)).toEqual([
        PHONE,
        LAPTOP,
      ]);
    });

    test("an owner audience is one person: focus on the operator's desktop quiets their unbound phone", () => {
      const { bus, plain, timers } = setup({
        resolver: {
          resolve: () => ({
            deviceSurfaces: new Set([PHONE, LAPTOP]),
            includesOperator: true,
            // Different principal ids (a device identity and the operator)...
            principalOf: new Map([
              [PHONE, 'device-identity:phone'],
              [LAPTOP, 'human:local:operator'],
            ]),
            operatorPrincipalId: 'human:local:operator',
            // ...but the resolver vouches they are one person.
            ownerPrincipals: new Set([
              'device-identity:phone',
              'human:local:operator',
            ]),
          }),
        },
        focus: focusOn(LAPTOP, 'human:local:operator'),
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(plain.deliveries).toHaveLength(0);
      expect(timers).toHaveLength(1);
    });

    test("a housemate's focus (a tailnet-bound device) never quiets the owner's phone", () => {
      const HOUSEMATE = 'human:tailscale-serve:housemate@example.com';
      const { bus, plain, timers } = setup({
        resolver: {
          resolve: () => ({
            deviceSurfaces: new Set([PHONE, LAPTOP]),
            includesOperator: true,
            principalOf: new Map([
              [PHONE, 'device-identity:phone'],
              [LAPTOP, HOUSEMATE],
            ]),
            operatorPrincipalId: 'human:local:operator',
            // The housemate is in the audience (family read access) but is
            // not the owner.
            ownerPrincipals: new Set([
              'device-identity:phone',
              'human:local:operator',
            ]),
          }),
        },
        focus: focusOn(LAPTOP, HOUSEMATE),
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(timers).toHaveLength(0);
      // The phone is interrupted; the housemate's focused laptop is not.
      expect(plain.deliveries[0]?.to.map((t) => t.surface)).toEqual([PHONE]);
    });

    test('with no liveness wired, focus is inert (the safe side)', () => {
      const { bus, plain } = setup({
        focus: focusOn(LAPTOP),
        inAppLiveness: undefined,
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(plain.deliveries).toHaveLength(1);
    });
  });

  describe('read and dismiss propagation', () => {
    test('a read cancels the escalation and retracts from retract-capable channels only', async () => {
      const { bus, timers, retracting, plain, router } = setup();
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      expect(retracting.deliveries).toHaveLength(1);

      bus.emit(
        SERVER_EVENTS.NOTIFICATION_UPDATED,
        notification({
          envelope: agentEnvelope({
            readAt: new Date(NOW).toISOString(),
            readBy: PHONE,
          }),
        }),
      );
      await flush();
      expect(retracting.retractions).toEqual([
        {
          id: 'n-1',
          to: [
            { surface: PHONE, ref: `${PHONE}#ref`, hideContent: false },
            { surface: LAPTOP, ref: `${LAPTOP}#ref`, hideContent: false },
          ],
        },
      ]);
      expect(plain.retract).toBeUndefined();
      expect(timers).toHaveLength(0);
      expect(router.pendingEscalations()).toEqual([]);
    });

    test('a dismiss during the deferral cancels the escalation timer', () => {
      const { bus, timers, router } = setup({ focus: focusOn(LAPTOP) });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      bus.emit(
        SERVER_EVENTS.NOTIFICATION_DISMISSED,
        notification({ status: 'dismissed' }),
      );
      expect(timers[0]?.cancelled).toBe(true);
      expect(router.pendingEscalations()).toEqual([]);
    });

    test('a dismiss retracts what was sent', async () => {
      const { bus, retracting } = setup();
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      bus.emit(
        SERVER_EVENTS.NOTIFICATION_DISMISSED,
        notification({ status: 'dismissed' }),
      );
      await flush();
      expect(retracting.retractions.map((r) => r.id)).toEqual(['n-1']);
    });
  });

  describe('updates are idempotent', () => {
    test('an UPDATED with unchanged content never re-sends', () => {
      const { bus, plain } = setup();
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      bus.emit(SERVER_EVENTS.NOTIFICATION_UPDATED, notification());
      bus.emit(SERVER_EVENTS.NOTIFICATION_UPDATED, notification());
      expect(plain.deliveries).toHaveLength(1);
    });

    test('a dedupe update that changed the content is delivered again', () => {
      const { bus, plain } = setup();
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      bus.emit(
        SERVER_EVENTS.NOTIFICATION_UPDATED,
        notification({ title: 'Migration approved, running' }),
      );
      expect(plain.deliveries.map((d) => d.title)).toEqual([
        'Need approval to run migration',
        'Migration approved, running',
      ]);
    });

    test('an UPDATED for a record this router never routed does not deliver', () => {
      const { bus, plain } = setup();
      bus.emit(SERVER_EVENTS.NOTIFICATION_UPDATED, notification());
      expect(plain.deliveries).toHaveLength(0);
    });

    test('legacy records keep their old behaviour: an UPDATED never delivers', () => {
      const { bus, plain } = setup();
      const legacy = notification({ category: 'approval-request' });
      delete legacy.metadata;
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, legacy);
      bus.emit(SERVER_EVENTS.NOTIFICATION_UPDATED, { ...legacy, title: 'x' });
      expect(plain.deliveries).toHaveLength(1);
    });

    // docs/design/event-content-spill.md: an approval card rewritten to
    // offer only Deny emits UPDATED so open clients refetch. It must not
    // alert again, and a still-open card must not be taken back.
    test('an actions-only update to a legacy approval card neither re-sends nor retracts', async () => {
      const { bus, plain, retracting } = setup();
      const legacy = notification({
        category: 'approval-request',
        actions: [
          { id: 'accept', label: 'Allow once', variant: 'primary' },
          { id: 'decline', label: 'Deny', variant: 'danger' },
        ],
      });
      delete legacy.metadata;
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, legacy);
      bus.emit(SERVER_EVENTS.NOTIFICATION_UPDATED, {
        ...legacy,
        actions: [{ id: 'decline', label: 'Deny', variant: 'danger' }],
        revision: 2,
      });
      await flush();
      expect(plain.deliveries).toHaveLength(1);
      expect(retracting.deliveries).toHaveLength(1);
      expect(retracting.retractions).toEqual([]);
    });
  });

  describe('never throws into the bus', () => {
    test.each<[string, Partial<NotificationDeliveryRouterOptions>]>([
      [
        'a resolver that throws',
        {
          resolver: {
            resolve: () => {
              throw new Error('registry unavailable');
            },
          },
        },
      ],
      [
        'a focus source that throws',
        {
          focus: {
            snapshotForPrincipals: () => {
              throw new Error('presence unavailable');
            },
          },
        },
      ],
      [
        'preferences that throw',
        {
          preferences: {
            current: () => {
              throw new Error('preferences unavailable');
            },
          },
        },
      ],
      [
        'channels whose registrations, deliver (sync and async) and retract throw',
        {
          channels: [
            {
              kind: 'web-push',
              capabilities: {
                retract: false,
                sealed: true,
                wakesClosedApp: true,
              },
              registrations: () => {
                throw new Error('store unreadable');
              },
              deliver: async () => [],
            },
            {
              kind: 'fcm-alert',
              capabilities: {
                retract: true,
                sealed: true,
                wakesClosedApp: true,
              },
              registrations: () => [{ surface: PHONE, ref: 'r' }],
              deliver: () => {
                throw new Error('sync explosion');
              },
              retract: () => {
                throw new Error('sync retract explosion');
              },
            },
            {
              kind: 'apns-alert',
              capabilities: {
                retract: true,
                sealed: true,
                wakesClosedApp: true,
              },
              registrations: () => [{ surface: PHONE, ref: 'r' }],
              deliver: () => Promise.reject(new Error('async explosion')),
              retract: () => Promise.reject(new Error('async retract')),
            },
          ],
        },
      ],
    ])(
      '%s: logged, and the listener stays subscribed',
      async (_label, options) => {
        const { bus, logger } = setup(options);
        expect(() => {
          bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
          bus.emit(
            SERVER_EVENTS.NOTIFICATION_DISMISSED,
            notification({ status: 'dismissed' }),
          );
        }).not.toThrow();
        await flush();
        expect(logger.warn).toHaveBeenCalled();
        expect(bus.subscribed()).toBe(true);
      },
    );

    test('malformed event payloads are ignored', () => {
      const { bus, plain } = setup();
      expect(() => {
        bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, undefined);
        bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {});
        bus.emit(SERVER_EVENTS.NOTIFICATION_UPDATED, { id: 7 });
        bus.emit(SERVER_EVENTS.NOTIFICATION_DISMISSED, null);
      }).not.toThrow();
      expect(plain.deliveries).toHaveLength(0);
    });

    test('an escalation whose read-back throws is logged, not thrown', async () => {
      const { bus, timers, logger, plain } = setup({
        focus: focusOn(LAPTOP),
        readNotification: () => Promise.reject(new Error('store locked')),
      });
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
      await fire(timers[0]!);
      expect(plain.deliveries).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith(
        'notification-delivery: escalation failed',
        expect.any(Object),
      );
    });
  });

  test('evicting an armed escalation past the tracking bound cancels it and says so', () => {
    const { bus, timers, logger } = setup({ focus: focusOn(LAPTOP) });
    for (let i = 0; i <= 500; i += 1)
      bus.emit(
        SERVER_EVENTS.NOTIFICATION_DELIVERED,
        notification({ id: `n-${i}` }),
      );
    expect(timers[0]?.cancelled).toBe(true);
    expect(timers[1]?.cancelled).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'notification-delivery: dropped an armed escalation (too many tracked notifications)',
    );
  });

  test('stop() unsubscribes and cancels armed escalations', () => {
    const { bus, timers, router } = setup({ focus: focusOn(LAPTOP) });
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, notification());
    router.stop();
    expect(timers[0]?.cancelled).toBe(true);
    expect(bus.subscribed()).toBe(false);
  });
});
