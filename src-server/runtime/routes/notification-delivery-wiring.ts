/**
 * The production composition of notification delivery (#2586): the
 * preferences store, the audience resolver over the pairing registry and
 * the orchestration read check, the Web Push, desktop-host, (when the push
 * gateway is configured) iOS alert (#2589) and FCM alert (#2588) channels,
 * and the router. Extracted from `configureRuntimeSupportServices` so a test can
 * drive the REAL wiring (which read authority a device resolves to, which
 * store the escalation re-check reads) rather than only its parts.
 */
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import type { Notification } from '@kontourai/station-contracts/notification';
import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  ApnsAlertChannel,
  type ApnsAlertChannelOptions,
} from '../../services/notifications/delivery/apns-alert-channel.js';
import {
  createPairingAudienceResolver,
  isPersonalFamilyDevice,
} from '../../services/notifications/delivery/audience-resolver.js';
import { DesktopHostChannel } from '../../services/notifications/delivery/desktop-host-channel.js';
import {
  FcmAlertChannel,
  type FcmAlertChannelOptions,
} from '../../services/notifications/delivery/fcm-alert-channel.js';
import {
  type FocusSource,
  type InAppLiveness,
  type NotificationDeliveryRouter,
  wireNotificationDeliveryRouter,
} from '../../services/notifications/delivery/router.js';
import { NotificationPreferencesStore } from '../../services/notifications/notification-preferences.js';
import {
  WebPushChannel,
  type WebPushDeliveryDevicePairing,
} from '../../services/notifications/web-push-channel.js';
import type { WebPushService } from '../../services/notifications/web-push-service.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { pairedDevicePrincipal } from '../bootstrap/orchestration-request-principal.js';

export interface NotificationDeliveryWiringDeps {
  /** Off exactly where Web Push is: hosted pairing records are unbound. */
  enabled: boolean;
  homeDir: string;
  eventBus: EventBus;
  logger: { warn(message: string, meta?: Record<string, unknown>): void };
  devicePairing: WebPushDeliveryDevicePairing & {
    listDevices(): PairedDevice[];
    /** Mint-time home-possession, so a device reads as its own requests do. */
    deviceLocality(deviceId: string): 'home-possession' | undefined;
    /** Owner standing, so an owner device reads as its own requests do. */
    deviceHasOwnerStanding?(deviceId: string): boolean;
    /** RD-10: its calls named it another Station, so it reads as one. */
    isNamedAsStation?(deviceId: string): boolean;
    /** RD-2: a recorded principal that is the operator's. */
    isOperatorOwnedPrincipalId?(principalId: string): boolean;
    /**
     * This Station's environment id, which every OS alert link carries so a
     * client connected elsewhere opens it here. Read per delivery: an
     * environment reset replaces it.
     */
    environmentId?(): string;
  };
  webPushService: Pick<WebPushService, 'send'>;
  canUserReadSession(
    sessionId: string,
    authority: SessionReadAuthority,
  ): boolean;
  /** Whether this reader has put off the chat `sessionId` belongs to. */
  isSnoozed?(
    authority: SessionReadAuthority,
    sessionId: string,
    since: string | undefined,
  ): boolean;
  /** Reads the current record for an escalation re-check. */
  getNotification(id: string): Promise<Notification | undefined>;
  /**
   * #2589 iOS alerts through the push gateway: absent when the gateway URL
   * is invalid. The channel lists only registrations with an alert token,
   * so it is inert until a phone sends one.
   */
  apnsAlert?: Omit<ApnsAlertChannelOptions, 'logger'>;
  /**
   * Android native push (#2588): the push key, gateway and the send floor
   * shared with the agent-activity publisher. Absent when native push is off
   * (an invalid gateway URL), and then no `fcm-alert` channel exists.
   */
  fcmAlert?: Omit<FcmAlertChannelOptions, 'logger'>;
  /**
   * #2585 focus presence and #2620 event-stream liveness. Absent: nothing
   * reads as focused, so every surface is interrupted.
   */
  focus?: FocusSource;
  inAppLiveness?: InAppLiveness;
}

export interface NotificationDeliveryWiring {
  preferences: NotificationPreferencesStore;
  router: NotificationDeliveryRouter;
  /** Absent when delivery is off. */
  desktopHostChannel?: DesktopHostChannel;
  /** Whether a paired device may hold a delivery feed (personal family). */
  isFeedDevice(deviceId: string): boolean;
}

export function wireNotificationDelivery(
  deps: NotificationDeliveryWiringDeps,
): NotificationDeliveryWiring {
  const preferences = new NotificationPreferencesStore(
    deps.homeDir,
    deps.logger,
  );
  const isFeedDevice = (deviceId: string) => {
    const device = deps.devicePairing
      .listDevices()
      .find((candidate) => candidate.id === deviceId);
    return device !== undefined && isPersonalFamilyDevice(device);
  };
  if (!deps.enabled)
    return {
      preferences,
      router: { stop: () => {}, pendingEscalations: () => [] },
      isFeedDevice,
    };
  // The desktop app's native host reads its decided alerts from a feed;
  // inert until a host polls it.
  const stationId = () => {
    try {
      return deps.devicePairing.environmentId?.();
    } catch {
      return undefined;
    }
  };
  const desktopHostChannel = new DesktopHostChannel({ stationId });
  const router = wireNotificationDeliveryRouter({
    eventBus: deps.eventBus,
    channels: [
      new WebPushChannel(
        deps.devicePairing,
        deps.webPushService,
        deps.logger,
        stationId,
      ),
      desktopHostChannel,
      ...(deps.apnsAlert
        ? [
            new ApnsAlertChannel({
              readNotification: deps.getNotification,
              ...deps.apnsAlert,
              logger: deps.logger,
            }),
          ]
        : []),
      ...(deps.fcmAlert
        ? [new FcmAlertChannel({ ...deps.fcmAlert, logger: deps.logger })]
        : []),
    ],
    resolver: createPairingAudienceResolver({
      listDevices: () => deps.devicePairing.listDevices(),
      // The principal the device's own requests resolve to, which is also
      // the principal its focus reports are recorded under: a home-possession
      // credential (the desktop app, the local browser UI) reads as the
      // operator in both, so its focus quiets the operator's other surfaces.
      devicePrincipalId: (device) =>
        pairedDevicePrincipal(
          device,
          deps.devicePairing.deviceLocality(device.id),
          deps.devicePairing.deviceHasOwnerStanding?.(device.id) === true,
          deps.devicePairing.isNamedAsStation?.(device.id) === true,
        ).id,
      operatorPrincipalId: LOCAL_OPERATOR_PRINCIPAL_ID,
      isOperatorOwnedPrincipal: (principalId) =>
        deps.devicePairing.isOperatorOwnedPrincipalId?.(principalId) === true,
      // Personal mode only (delivery is off in hosted mode), minted the way
      // the session-list route mints a device's authority.
      canPrincipalReadSession: (sessionId, principalId) =>
        deps.canUserReadSession(
          sessionId,
          sessionReadAuthorityFromRequest(principalId, undefined, undefined),
        ),
      logger: deps.logger,
    }),
    preferences,
    logger: deps.logger,
    ...(deps.focus ? { focus: deps.focus } : {}),
    ...(deps.inAppLiveness ? { inAppLiveness: deps.inAppLiveness } : {}),
    readNotification: (id) => deps.getNotification(id),
    isSnoozed: (principalId, sessionId, since) =>
      deps.isSnoozed?.(
        sessionReadAuthorityFromRequest(principalId, undefined, undefined),
        sessionId,
        since,
      ) === true,
  });
  return { preferences, router, desktopHostChannel, isFeedDevice };
}
