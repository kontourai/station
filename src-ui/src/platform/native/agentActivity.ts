import {
  isNotificationStationId,
  notificationSessionHref,
  OPENED_NOTIFICATION_QUERY_PARAM,
} from '@kontourai/station-contracts/notification';
import { describeStationFailure } from '../../utils/stationFailure';
/**
 * Agent activity on this phone: registering the Android or iOS app with the
 * active Station so it pushes Live Update cards (Android) or Live Activities
 * (iOS) (docs/design/notification-delivery.md, "Station contract" and "iOS:
 * Live Activities over broadcast channels").
 *
 * The flow is plugin identity → Station registration → plugin configuration,
 * and every step's input is the previous step's output, never a guess:
 *
 * - enable: `status` (package name or bundle id) → `push_token` (FCM token,
 *   or the ActivityKit push-to-start token and its APNs environment, while
 *   Live Activities are on) → on iOS `alert_token` (asks for permission; the
 *   app's own APNs token) → `registerNativePush` → `configure` with exactly what the Station
 *   returned (on iOS the plugin keeps it in the keychain group it shares
 *   with the widget extension).
 * - disable: `unregisterNativePush` → `clear` of that one registration.
 * - refresh (app start, return to foreground): tokens rotate while the app
 *   is closed (FCM with no `onNewToken` hook; push-to-start tokens are only
 *   read when the app asks), so a stored registration re-registers when a
 *   token (or, on iOS, the APNs environment) changed or the last
 *   registration is more than a day old. Otherwise it asks the Station
 *   (`nativePushRegistrationStatus`) and re-registers when the Station no
 *   longer holds this registration (it dropped it after the gateway said the
 *   token was gone, or the phone was paired again as a new device). A
 *   Station without that route, or one that cannot answer, keeps the rule
 *   above. Nothing is registered that the person has not turned on.
 *
 * Registrations are kept per Station (environment id), so a phone paired with
 * several Stations keeps one each.
 */

import {
  isNativePushSessionReference,
  NATIVE_PUSH_ANDROID_PACKAGES,
  NATIVE_PUSH_IOS_BUNDLES,
  type NativePushAndroidPackage,
  type NativePushIosBundle,
  type NativePushRegistrationRequest,
  type NativePushRegistrationResponse,
  type NativePushRegistrationStatus,
} from '@kontourai/station-contracts/native-push';
import type {
  NativeAgentActivityPhoneStatus,
  NativeApnsEnvironment,
  NativeCommandResult,
  NativeIosAgentActivityStatus,
  NativePlatformAdapter,
} from './types';

export const AGENT_ACTIVITY_REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
const STORAGE_KEY = 'station-agent-activity-registrations-v1';

interface AgentActivityRegistrationFields {
  registrationId: string;
  stationId: string;
  stationKey: string;
  /** Epoch ms of the last successful registration with the Station. */
  registeredAt: number;
}

/** An Android registration; records from before iOS support carry no `platform`. */
export interface AgentActivityAndroidRegistrationRecord
  extends AgentActivityRegistrationFields {
  platform?: undefined;
  /** The push token the Station last accepted for this registration. */
  token: string;
  packageName: NativePushAndroidPackage;
}

export interface AgentActivityIosRegistrationRecord
  extends AgentActivityRegistrationFields {
  platform: 'ios';
  /** For the lock-screen card; absent while Live Activities are off. */
  token?: string;
  /** For alerts; absent while Station's notifications are not allowed. */
  alertToken?: string;
  /**
   * The bundle id registered. Not narrowed to NATIVE_PUSH_IOS_BUNDLES: a
   * record whose bundle the gateway no longer lists stays readable so it can
   * still be turned off; only registering it again is refused.
   */
  packageName: string;
  /** The APNs environment the Station last accepted the tokens for. */
  apnsEnvironment: NativeApnsEnvironment;
}

export type AgentActivityRegistrationRecord =
  | AgentActivityAndroidRegistrationRecord
  | AgentActivityIosRegistrationRecord;

/**
 * What the phone registers as, from the plugin's own answers. The Station
 * request is built from this and a token in one place,
 * {@link registrationRequest}.
 */
type AgentActivityIdentity =
  | { platform: 'android'; packageName: NativePushAndroidPackage }
  | {
      platform: 'ios';
      packageName: NativePushIosBundle;
      apnsEnvironment: NativeApnsEnvironment;
    };

/** What an iPhone can be reached by now; at least one of the two. */
interface IosTokens {
  token?: string;
  alertToken?: string;
  apnsEnvironment: NativeApnsEnvironment;
}

export interface AgentActivityRegistrationStore {
  get(environmentId: string): AgentActivityRegistrationRecord | null;
  set(environmentId: string, record: AgentActivityRegistrationRecord): void;
  remove(environmentId: string): void;
}

export interface AgentActivityTarget {
  /** The active Station's environment id; the registration is kept under it. */
  environmentId: string;
  apiBase: string;
}

export type AgentActivityAdapter = Pick<
  NativePlatformAdapter,
  | 'agentActivityStatus'
  | 'agentActivityPushToken'
  | 'agentActivityAlertToken'
  | 'configureAgentActivity'
  | 'clearAgentActivity'
  | 'openLiveUpdateSettings'
>;

export interface AgentActivityDependencies {
  adapter: AgentActivityAdapter;
  register(
    request: NativePushRegistrationRequest,
    apiBase: string,
  ): Promise<NativePushRegistrationResponse>;
  unregister(apiBase: string): Promise<void>;
  /**
   * The Station's view of this device's registration, or `null` from a
   * Station that predates the status route. Optional: without it, refresh
   * relies on token changes and age alone.
   */
  registrationStatus?(
    apiBase: string,
  ): Promise<NativePushRegistrationStatus | null>;
  store: AgentActivityRegistrationStore;
  /** Ask the OS for notification permission; resolves whether it is granted. */
  requestNotificationPermission(): Promise<boolean>;
  now(): number;
}

export type AgentActivityEnableOutcome =
  | { status: 'enabled'; record: AgentActivityRegistrationRecord }
  /** This build carries no push configuration; nothing was registered. */
  | { status: 'unconfigured' }
  /** This OS is below the feature floor (iOS 18); nothing was registered. */
  | { status: 'unsupported' }
  /** The OS will not show Station's notifications; nothing was registered. */
  | { status: 'notifications-disabled' };

export type AgentActivityRefreshOutcome =
  | 'off'
  | 'current'
  | 'refreshed'
  | 'unconfigured'
  | 'unsupported';

/** A step failed; `message` is safe to show. */
class AgentActivityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentActivityError';
  }
}

/** A short, plain sentence for any failure from the steps above. */
export function describeAgentActivityError(error: unknown): string {
  if (error instanceof Error && error.name === 'DevicePairingRequiredError') {
    return 'Connect this phone to the Station first.';
  }
  const message = describeStationFailure(error).body;
  return message || 'Something went wrong.';
}

function unwrap<T>(result: NativeCommandResult<T>): T {
  if (result.status === 'ok') return result.value;
  throw new AgentActivityError(
    result.status === 'unsupported' ? result.reason : result.message,
  );
}

const PAYLOAD_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The Station's per-registration payload key, checked again here (a Station
 * that answers without a usable one must not turn anything on: a phone
 * configured without the key could not read its cards). The value never
 * appears in an error.
 */
function payloadKeyOf(response: NativePushRegistrationResponse): string {
  const value: unknown = response.payloadKey;
  if (typeof value !== 'string' || !PAYLOAD_KEY_PATTERN.test(value)) {
    throw new AgentActivityError(
      'The Station did not return a usable encryption key for this phone. Update the Station, then try again.',
    );
  }
  return value;
}

function deliverable<T extends string>(
  allowed: readonly T[],
  packageName: string,
): T {
  const match = allowed.find((candidate) => candidate === packageName);
  if (!match) {
    throw new AgentActivityError(
      `This app (${packageName}) is not one the push gateway delivers to.`,
    );
  }
  return match;
}

/** The one place a registration request is built. */
function registrationRequest(
  identity: AgentActivityIdentity,
  tokens: { token?: string; alertToken?: string },
): NativePushRegistrationRequest {
  if (identity.platform === 'ios')
    return {
      ...(tokens.token ? { token: tokens.token } : {}),
      packageName: identity.packageName,
      platform: 'ios',
      apnsEnvironment: identity.apnsEnvironment,
      ...(tokens.alertToken ? { alertToken: tokens.alertToken } : {}),
    };
  return {
    token: tokens.token ?? '',
    packageName: identity.packageName,
    platform: 'android',
  };
}

/**
 * A record from exactly the known fields, in the order an Android record has
 * always been stored in; an iOS record adds its platform and environment.
 */
function knownFields(
  record: AgentActivityRegistrationRecord,
): AgentActivityRegistrationRecord {
  const { registrationId, stationId, stationKey, registeredAt } = record;
  const base = { registrationId, stationId, stationKey };
  if (record.platform !== 'ios')
    return {
      ...base,
      token: record.token,
      packageName: record.packageName,
      registeredAt,
    };
  return {
    ...base,
    ...(record.token ? { token: record.token } : {}),
    ...(record.alertToken ? { alertToken: record.alertToken } : {}),
    packageName: record.packageName,
    registeredAt,
    platform: 'ios',
    apnsEnvironment: record.apnsEnvironment,
  };
}

/** An iOS token is only registrable with the APNs environment it belongs to. */
function tokenApnsEnvironment(token: {
  apnsEnvironment?: NativeApnsEnvironment;
}): NativeApnsEnvironment {
  if (!token.apnsEnvironment) {
    throw new AgentActivityError(
      'This phone did not say which APNs environment its push token belongs to.',
    );
  }
  return token.apnsEnvironment;
}

export interface AgentActivityController {
  registration(environmentId: string): AgentActivityRegistrationRecord | null;
  status(): Promise<NativeAgentActivityPhoneStatus>;
  enable(target: AgentActivityTarget): Promise<AgentActivityEnableOutcome>;
  disable(target: AgentActivityTarget): Promise<void>;
  refresh(target: AgentActivityTarget): Promise<AgentActivityRefreshOutcome>;
  /** Resolves whether the OS settings page opened. */
  openLiveUpdateSettings(): Promise<boolean>;
}

export function createAgentActivityController(
  deps: AgentActivityDependencies,
): AgentActivityController {
  // One operation at a time: a foreground refresh racing a settings toggle
  // could otherwise re-register a registration the person just turned off.
  let queue: Promise<unknown> = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = queue.then(operation, operation);
    queue = next.catch(() => undefined);
    return next;
  }

  async function registerAndConfigure(
    target: AgentActivityTarget,
    tokens: { token?: string; alertToken?: string },
    identity: AgentActivityIdentity,
    previous: AgentActivityRegistrationRecord | null,
  ): Promise<AgentActivityRegistrationRecord> {
    const response = await deps
      .register(registrationRequest(identity, tokens), target.apiBase)
      .catch((error: unknown) => {
        // A Station from before this refuses a phone without a card token.
        if (
          identity.platform === 'ios' &&
          !tokens.token &&
          error instanceof Error &&
          / 400$/.test(error.message)
        )
          throw new AgentActivityError(
            'This Station can only alert an iPhone that shows the lock-screen card. Update the Station, or turn Live Activities on.',
          );
        throw error;
      });
    let payloadKey: string;
    try {
      if (response.stationId !== target.environmentId) {
        throw new AgentActivityError(
          'The Station answered as a different Station than the one connected.',
        );
      }
      payloadKey = payloadKeyOf(response);
      unwrap(
        await deps.adapter.configureAgentActivity({
          registrationId: response.registrationId,
          stationId: response.stationId,
          stationKey: response.stationKey,
          payloadKey,
          ongoingEnabled: true,
        }),
      );
    } catch (error) {
      // A first registration the phone could not take would leave the Station
      // sending cards nobody reads; withdraw it. A refresh keeps the existing
      // one, which the phone still holds.
      if (!previous) await deps.unregister(target.apiBase).catch(() => {});
      throw error;
    }
    const fields = {
      registrationId: response.registrationId,
      stationId: response.stationId,
      stationKey: response.stationKey,
      registeredAt: deps.now(),
    };
    const record = knownFields(
      identity.platform === 'ios'
        ? { ...fields, ...tokens, ...identity }
        : {
            ...fields,
            token: tokens.token ?? '',
            packageName: identity.packageName,
          },
    );
    deps.store.set(target.environmentId, record);
    // The Station keeps registrationId across token rotation; a new one means
    // it lost the old registration (the device was unpaired and paired
    // again). Drop the stale one from the phone only after the new one is in
    // place, so this clear never deletes the push token in use.
    if (previous && previous.registrationId !== record.registrationId) {
      unwrap(await deps.adapter.clearAgentActivity(previous.registrationId));
    }
    return record;
  }

  /**
   * Whether the Station has lost (or replaced) the registration this phone
   * holds. An old Station (`null`) or one that cannot answer is not evidence
   * of a loss: refresh then keeps its token and age rule.
   */
  async function stationLostRegistration(
    target: AgentActivityTarget,
    record: AgentActivityRegistrationRecord,
  ): Promise<boolean> {
    if (!deps.registrationStatus) return false;
    let status: NativePushRegistrationStatus | null;
    try {
      status = await deps.registrationStatus(target.apiBase);
    } catch {
      return false;
    }
    return (
      status !== null &&
      (!status.registered || status.registrationId !== record.registrationId)
    );
  }

  /**
   * The card's token while Live Activities can show, and the alerts' token
   * while notifications are allowed. Either alone is enough. `ask`: a press,
   * the only thing that may bring the system's permission prompt.
   */
  async function iosTokens(
    status: NativeIosAgentActivityStatus,
    ask: boolean,
    known?: AgentActivityIosRegistrationRecord,
  ): Promise<IosTokens | undefined> {
    let apnsEnvironment: NativeApnsEnvironment | undefined;
    let token: string | undefined;
    const card =
      status.liveActivitiesSupported && status.liveActivitiesEnabled
        ? await deps.adapter.agentActivityPushToken()
        : undefined;
    if (card?.status === 'ok' && card.value.state === 'available') {
      token = card.value.token;
      apnsEnvironment = tokenApnsEnvironment(card.value);
    }
    let alertToken: string | undefined;
    if (ask || known?.alertToken !== undefined) {
      const answer = await deps.adapter.agentActivityAlertToken();
      if (answer.status === 'ok') {
        if (answer.value.state === 'available') {
          // A registration names one APNs environment for both tokens.
          if (
            !apnsEnvironment ||
            apnsEnvironment === answer.value.apnsEnvironment
          ) {
            alertToken = answer.value.token;
            apnsEnvironment = answer.value.apnsEnvironment;
          }
        }
      } else if (token === undefined) unwrap(answer);
      else if (known && known.apnsEnvironment === apnsEnvironment)
        alertToken = known.alertToken;
    }
    // A card timeout must not suppress ordinary alerts. On refresh keep
    // the last working card only for the same push environment.
    if (card && card.status !== 'ok') {
      if (!alertToken) unwrap(card);
      if (known && known.apnsEnvironment === apnsEnvironment)
        token = known.token;
    }
    return apnsEnvironment && (token || alertToken)
      ? {
          ...(token ? { token } : {}),
          ...(alertToken ? { alertToken } : {}),
          apnsEnvironment,
        }
      : undefined;
  }

  return {
    registration: (environmentId) => deps.store.get(environmentId),

    status: async () => unwrap(await deps.adapter.agentActivityStatus()),

    openLiveUpdateSettings: async () =>
      unwrap(await deps.adapter.openLiveUpdateSettings()).opened,

    enable: (target) =>
      serialize(async () => {
        let status = unwrap(await deps.adapter.agentActivityStatus());
        if (!status.pushConfigured) return { status: 'unconfigured' };
        if (status.platform === 'ios') {
          const packageName = deliverable(
            NATIVE_PUSH_IOS_BUNDLES,
            status.packageName,
          );
          const tokens = await iosTokens(status, true);
          // Neither alerts nor the card: nothing could reach this phone.
          if (!tokens) return { status: 'notifications-disabled' };
          const { apnsEnvironment, ...reached } = tokens;
          const record = await registerAndConfigure(
            target,
            reached,
            { platform: 'ios', packageName, apnsEnvironment },
            deps.store.get(target.environmentId),
          );
          return { status: 'enabled', record };
        }
        if (!status.notificationsEnabled) {
          await deps.requestNotificationPermission();
          status = unwrap(await deps.adapter.agentActivityStatus());
          if (status.platform === 'ios' || !status.notificationsEnabled) {
            return { status: 'notifications-disabled' };
          }
        }
        const packageName = deliverable(
          NATIVE_PUSH_ANDROID_PACKAGES,
          status.packageName,
        );
        const token = unwrap(await deps.adapter.agentActivityPushToken());
        if (token.state !== 'available') return { status: token.state };
        const record = await registerAndConfigure(
          target,
          { token: token.token },
          { platform: 'android', packageName },
          deps.store.get(target.environmentId),
        );
        return { status: 'enabled', record };
      }),

    disable: (target) =>
      serialize(async () => {
        const record = deps.store.get(target.environmentId);
        let stationError: unknown = null;
        try {
          await deps.unregister(target.apiBase);
        } catch (error) {
          stationError = error;
        }
        // Clear the phone side even when the Station could not be told: a
        // cleared phone drops that registration's pushes, so turning this off
        // always takes effect here.
        if (record) {
          unwrap(await deps.adapter.clearAgentActivity(record.registrationId));
          deps.store.remove(target.environmentId);
        }
        if (stationError !== null) {
          const detail = describeAgentActivityError(stationError);
          throw new AgentActivityError(
            `Turned off on this phone, but the Station could not be told: ${detail}`,
          );
        }
      }),

    refresh: (target) =>
      serialize(async () => {
        const record = deps.store.get(target.environmentId);
        if (!record) return 'off';
        const fresh =
          deps.now() - record.registeredAt < AGENT_ACTIVITY_REFRESH_AFTER_MS;
        if (record.platform === 'ios') {
          const status = unwrap(await deps.adapter.agentActivityStatus());
          if (status.platform !== 'ios') return 'unsupported';
          if (!status.pushConfigured) return 'unconfigured';
          const tokens = await iosTokens(status, false, record);
          // Both switched off on the phone: there is nothing to send, and the
          // registration stands for when one of them is on again.
          if (!tokens) return 'current';
          const { apnsEnvironment, ...reached } = tokens;
          if (
            fresh &&
            reached.token === record.token &&
            reached.alertToken === record.alertToken &&
            apnsEnvironment === record.apnsEnvironment &&
            !(await stationLostRegistration(target, record))
          )
            return 'current';
          await registerAndConfigure(
            target,
            reached,
            {
              platform: 'ios',
              // Refused, not dropped: the record stays so disable can still
              // withdraw it from the Station and the phone.
              packageName: deliverable(
                NATIVE_PUSH_IOS_BUNDLES,
                record.packageName,
              ),
              apnsEnvironment,
            },
            record,
          );
          return 'refreshed';
        }
        const token = unwrap(await deps.adapter.agentActivityPushToken());
        if (token.state !== 'available') return token.state;
        if (
          token.token === record.token &&
          fresh &&
          !(await stationLostRegistration(target, record))
        )
          return 'current';
        await registerAndConfigure(
          target,
          { token: token.token },
          { platform: 'android', packageName: record.packageName },
          record,
        );
        return 'refreshed';
      }),
  };
}

function isRecord(value: unknown): value is AgentActivityRegistrationRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.registrationId !== 'string' ||
    typeof candidate.stationId !== 'string' ||
    typeof candidate.stationKey !== 'string' ||
    typeof candidate.packageName !== 'string' ||
    typeof candidate.registeredAt !== 'number'
  )
    return false;
  // An iOS bundle is not checked against NATIVE_PUSH_IOS_BUNDLES here:
  // dropping a record the gateway no longer delivers to would orphan its
  // Station registration and keychain item. Refresh refuses to re-register it.
  if (candidate.platform === 'ios')
    return (
      candidate.packageName.length > 0 &&
      [candidate.token, candidate.alertToken].every(
        (token) => token === undefined || typeof token === 'string',
      ) &&
      (candidate.apnsEnvironment === 'production' ||
        candidate.apnsEnvironment === 'sandbox')
    );
  return (
    candidate.platform === undefined &&
    typeof candidate.token === 'string' &&
    (NATIVE_PUSH_ANDROID_PACKAGES as readonly string[]).includes(
      candidate.packageName,
    )
  );
}

/**
 * Device-local registrations, keyed by Station environment id. None of these
 * authenticate the device to its Station, which does that separately. The
 * card-encryption `payloadKey` is deliberately not kept here: WebView storage
 * is readable by any script the WebView runs for this origin, so the key goes
 * from the Station's response straight to the plugin, which keeps it in app
 * storage. Every registration returns it again, so nothing here needs it.
 */
export function localAgentActivityRegistrationStore(
  storage: Pick<Storage, 'getItem' | 'setItem'> = window.localStorage,
): AgentActivityRegistrationStore {
  function read(): Record<string, AgentActivityRegistrationRecord> {
    try {
      const parsed = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}');
      if (typeof parsed !== 'object' || parsed === null) return {};
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>)
          .filter((entry): entry is [string, AgentActivityRegistrationRecord] =>
            isRecord(entry[1]),
          )
          // Rebuild from known fields so anything else stored by an earlier
          // version (an old payloadKey) is dropped on the next write.
          .map(([id, record]) => [id, knownFields(record)]),
      );
    } catch {
      return {};
    }
  }
  function write(value: Record<string, AgentActivityRegistrationRecord>) {
    storage.setItem(STORAGE_KEY, JSON.stringify(value));
  }
  return {
    get: (environmentId) => read()[environmentId] ?? null,
    set(environmentId, record) {
      write({ ...read(), [environmentId]: record });
    },
    remove(environmentId) {
      const next = read();
      delete next[environmentId];
      write(next);
    },
  };
}

/** Where a card tap lands: a route and query the navigator writes, never a URL. */
export interface AgentActivitySessionTarget {
  pathname: string;
  params: Record<string, string>;
  /** The registration's verified Station id: which Station opens it. */
  stationId: string;
}

/**
 * The navigation a card tap's route asks for (#2515), or null when it must
 * be ignored: no Station id, or an id or slug outside the contract grammar.
 * The plugin validated it already; this is the web layer's own check, since
 * the launcher activity is reachable by other apps. The target is the
 * notification href every channel opens (`notificationSessionHref`): the
 * project route when the session has one, else the home route, with the
 * chat dock open on the session. Which Station it opens on is the route's
 * Station id: the notification opener switches to that saved Station first
 * when another one is connected (`notificationStationOpen.ts`). An alert
 * tap's route also names its record (`notificationId`): it rides as
 * `openedNotification`, so opening the alert reads it, as a Web Push or
 * desktop link does. An id outside the record grammar drops only the read.
 */
export function agentActivitySessionTarget(
  route: unknown,
): AgentActivitySessionTarget | null {
  if (typeof route !== 'object' || route === null) return null;
  const { stationId, sessionId, projectSlug, notificationId } = route as Record<
    string,
    unknown
  >;
  if (!isNotificationStationId(stationId)) return null;
  if (!isNativePushSessionReference(sessionId)) return null;
  if (projectSlug !== undefined && !isNativePushSessionReference(projectSlug))
    return null;
  const href = new URL(
    notificationSessionHref({
      sessionId,
      ...(projectSlug ? { projectSlug } : {}),
    }),
    'https://station.invalid',
  );
  return {
    pathname: href.pathname,
    params: {
      ...Object.fromEntries(href.searchParams),
      ...(typeof notificationId === 'string' &&
      NOTIFICATION_RECORD_ID_PATTERN.test(notificationId)
        ? { [OPENED_NOTIFICATION_QUERY_PARAM]: notificationId }
        : {}),
    },
    stationId,
  };
}

/** A notification record id as the phone accepts it (`NOTIFICATION_ID_PATTERN`). */
const NOTIFICATION_RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Takes the pending card-tap route from the plugin and hands it to `open`
 * when it passes {@link agentActivitySessionTarget}. Resolves whether it
 * did. Taking clears the route either way, so a refused route is not
 * retried.
 */
export async function openAgentActivityLaunchRoute(
  adapter: Pick<NativePlatformAdapter, 'takeAgentActivityLaunchRoute'>,
  open: (target: AgentActivitySessionTarget) => void,
): Promise<boolean> {
  const result = await adapter.takeAgentActivityLaunchRoute();
  if (result.status !== 'ok') return false;
  const target = agentActivitySessionTarget(result.value.route);
  if (!target) return false;
  open(target);
  return true;
}
