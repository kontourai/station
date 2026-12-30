/**
 * Native agent-activity push registration (FCM on Android, Live Activities
 * over APNs on iOS): the wire shapes a paired phone uses to ask its Station for agent-activity cards, the values the
 * Station answers with (checked or used on every push), and the sealed card
 * format that keeps the card end-to-end encrypted to the phone.
 *
 * See docs/design/notification-delivery.md ("Station contract").
 */

import type { NotificationUrgency } from './notification.js';

/** Registers (or re-registers after token rotation) the calling device. */
export const NATIVE_PUSH_REGISTER_PATH = '/api/system/native-push/register';

/**
 * The calling device's own registration: `GET` answers
 * {@link NativePushRegistrationStatus}, `DELETE` clears it.
 */
export const NATIVE_PUSH_REGISTRATION_PATH = '/api/system/native-push';

/**
 * Android application ids the Kontour push gateway delivers to. The gateway
 * enforces the same list (`deploy/push-gateway/wrangler.jsonc`); a token
 * for any other app could never be delivered, so it is refused at
 * registration.
 */
export const NATIVE_PUSH_ANDROID_PACKAGES = [
  'io.kontourai.station',
  'io.kontourai.station.nightly',
  'io.kontourai.station.debug',
] as const;

export type NativePushAndroidPackage =
  (typeof NATIVE_PUSH_ANDROID_PACKAGES)[number];

/**
 * iOS bundle ids the gateway delivers Live Activity pushes to (the gateway's
 * `ALLOWED_IOS_BUNDLES`). The APNs topic is
 * `<bundle>.push-type.liveactivity`; the widget extension is
 * `<bundle>.AgentActivity`.
 */
export const NATIVE_PUSH_IOS_BUNDLES = [
  'io.kontourai.station',
  'io.kontourai.station.nightly',
  'io.kontourai.station.dev.instance',
] as const;

export type NativePushIosBundle = (typeof NATIVE_PUSH_IOS_BUNDLES)[number];

/** The ActivityKit attributes type name the gateway names in a start push. */
export const NATIVE_PUSH_IOS_ATTRIBUTES_TYPE = 'StationAgentActivityAttributes';

/** `v` of {@link NativePushLiveActivityState}; the widget refuses others. */
export const NATIVE_PUSH_LIVE_ACTIVITY_STATE_VERSION = 1;

export interface NativePushAndroidRegistrationRequest {
  /** FCM registration token: 20..4096 characters, no whitespace. */
  token: string;
  packageName: NativePushAndroidPackage;
  platform: 'android';
}

export interface NativePushIosRegistrationRequest {
  /**
   * ActivityKit push-to-start token, lowercase hex, 64..200 characters. The
   * Station never asks for a per-activity token: every update and end goes
   * to the registration's broadcast channel. Absent where the phone shows no
   * Live Activities (switched off, or below iOS 18); then `alertToken` must be
   * there, and the phone gets alerts without a card.
   */
  token?: string;
  packageName: NativePushIosBundle;
  platform: 'ios';
  /** Which APNs the token belongs to (a debug build is `sandbox`). */
  apnsEnvironment: 'production' | 'sandbox';
  /**
   * The app's regular APNs device token (lowercase hex, 64..200
   * characters), for notification alerts (#2589). Without it a phone gets
   * Live Activities only, which then alert themselves; a registration without one is
   * stored exactly as before. It is replaced (or dropped) by every
   * registration, like `token`.
   */
  alertToken?: string;
}

export type NativePushRegistrationRequest =
  | NativePushAndroidRegistrationRequest
  | NativePushIosRegistrationRequest;

export interface NativePushRegistrationResponse {
  /**
   * 128+ random bits, base64url. Kept across token rotation; the phone drops
   * any push whose `device_id` differs.
   */
  registrationId: string;
  /** The Station's environment id; the phone checks it as `user_id`. */
  stationId: string;
  /**
   * RFC 7638 thumbprint of the Station's push signing key. The gateway stamps
   * the verified key's thumbprint as `station_key`, so a phone that pins this
   * value drops pushes signed by any other key.
   */
  stationKey: string;
  /**
   * AES-256-GCM key (32 bytes, base64url without padding) the Station seals
   * every card to this phone with. Kept across token rotation like
   * `registrationId`; new after the registration is deleted.
   */
  payloadKey: string;
}

/**
 * `GET` {@link NATIVE_PUSH_REGISTRATION_PATH}: whether the Station still holds
 * a registration for the calling device. The phone compares it with what it
 * stored, so a registration the Station dropped (the gateway answered that
 * the token is gone, or the device was paired again) is noticed and
 * re-registered. Carries no token or key.
 */
export interface NativePushRegistrationStatus {
  registered: boolean;
  /** The registration's id, or `null` when there is none. */
  registrationId: string | null;
}

/**
 * Additional authenticated data for a sealed card is the UTF-8 of this
 * prefix followed by the registrationId, so a card sealed for one phone does
 * not open as another's even under the same key.
 */
export const NATIVE_PUSH_SEALED_AAD_PREFIX = 'station-agent-activity:v1:';

/**
 * The additional authenticated data prefix of a sealed iOS notification
 * alert (#2589), followed by the registrationId. Distinct from the card's
 * ({@link NATIVE_PUSH_SEALED_AAD_PREFIX}), so an alert never opens as a card
 * or a card as an alert under the same payload key.
 */
export const NATIVE_PUSH_ALERT_SEALED_AAD_PREFIX = 'station-alert:v1:';

/**
 * Known-answer vector for a sealed iOS alert (#2590): the card vector's key
 * and registrationId, its own nonce, AAD
 * {@link NATIVE_PUSH_ALERT_SEALED_AAD_PREFIX} + registrationId, and a
 * plaintext in the exact shape the Station's alert composer writes. The
 * Station's sealer is tested against it, and the Notification Service
 * Extension's opener (StationNotificationServiceCoreTests/SealedAlertTests.swift)
 * carries a copy that a Station test pins to this one.
 */
export const NATIVE_PUSH_ALERT_SEALED_TEST_VECTOR = {
  payloadKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  registrationId: 'AAECAwQFBgcICQoLDA0ODw',
  nonce: 'AQIDBAUGBwgJCgsM',
  plaintext:
    '{"user_id":"11111111-1111-4111-8111-111111111111","notification_id":"notif-0001","urgency":"attention","issued_at":"1800000000000","title":"Approval needed","body":"Fix the flaky login test · Login App"}',
  sealed:
    'AQIDBAUGBwgJCgsMfsgvponmr-8ogFllISLbGXNy0M-6XGH0kHLNFa-HW_211aryX4TdroGdi9T06slsvNptjrvtXxdfHm25Bm5aUx4ZKRmdnzKUInSdSssIMoXxEkVahUyQowO0rClBilRG-bIFEtFmIkecpeJQzpJHreymHfrgQaFeQx3B9oyhHQQwRS6HnrAAXI-KeN60rsAzq41d_f6obgf3VAm_Qlo4eJYTF7Mxc0w6tLzn_58A00ZJqz7T67c-sPl6qVy7cHotQU-0-etVBpvrCQG0DjUQtxApwbPd_tZwAPO_Uw',
} as const;

/**
 * A card as the gateway and FCM carry it: only routing data in clear. The
 * card itself (a JSON object of strings: `user_id`, `updated_at`, `active`,
 * `activity_*`, `alert_*`) is in `sealed` =
 * base64url(nonce[12] || AES-256-GCM ciphertext || tag[16]).
 *
 * Session references travel only inside the seal: see
 * {@link NATIVE_PUSH_SESSION_REFERENCE_FIELDS}.
 */
export interface NativePushSealedData {
  station_kind: 'agent_activity';
  device_id: string;
  sealed: string;
}

/**
 * Known-answer vector for the sealing format. The Station's sealer is tested
 * against it and the phone's opener must be: fixed key, nonce and
 * registrationId, and the exact `sealed` string they produce.
 */
export const NATIVE_PUSH_SEALED_TEST_VECTOR = {
  payloadKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  registrationId: 'AAECAwQFBgcICQoLDA0ODw',
  nonce: 'AAECAwQFBgcICQoL',
  plaintext:
    '{"user_id":"11111111-1111-4111-8111-111111111111","updated_at":"1800000000000","active":"true","activity_phase":"waiting_for_approval","activity_line_0":"Approval\\tFix the flaky login test\\tLogin App","activity_active_count":"1","activity_attention_count":"1","activity_expires_at":"1800007200000","alert_id":"0000000000000000000000000000000000000000000000000000000000000000","alert_title":"Approval needed","alert_body":"Fix the flaky login test · Login App"}',
  sealed:
    'AAECAwQFBgcICQoLPCCjaKCXnXLpY62pgNhJXLLntgXdSm5NCUrRtCxYLYowIZ_RnvAjqUWVTty5thkJzHVC-Cqywq5a83V4bMHPzMEE9krj4RZRLGSaXt-tIspZ6b0LAAZxUt-J7Lkd0pWvqpstj9IovGPBbFbTOxADRZgQA8KXrEv9Epk4v92HHn7JPXan2PXncWmCPMhLszi7aZiKW1BOo2i2fakHiqCGmPL7wmGvlrRe0wu42rns59Dk7qZN7MIdnBG6s7MtsfucdCXk2kytpusbdLKFziiv7ZUHpxdedNOHFM75qDQm-9h5AeWNygJiRiYuzmHBaCMw3OfcG-lZ5stICAgG5ehguzbg0Ly_uytKHqkbc85yX3Kq3bio89Tg21MVT2AyxIp7MTTseIr1_iewEBg7ZvDSp8ejP3xztv8nqAEtJqcNddn5pU8au1BI2ZPQSxBt4y1SoyrntKwktTh5k0hWvYF4z2kfyem1ZEL7EJ-UE6eFUhi0zS9J3sEi7b2EWLmuIwZGzPesvKU98Z3RAIwQSCF-p4xuCd_6RHD4H3GyIz-S5DR2Hi5J-fMXG9iYqDqa2NbJPAA9MnDsR4yJmZeI9d8_us1a4rLJPtFdqmqQdYyGxMFWrOh4YsInKEEUM74P',
} as const;

/**
 * The sealed card's session references (#2515): which session a tap on the
 * card or on a single-session alert opens. Each pair is optional and appears
 * only when the Station has a reference that passes
 * {@link isNativePushSessionReference}; without one the tap opens the app
 * where it was. A grouped alert carries none.
 *
 * - `activity_session_id` / `activity_project_slug`: the card's first row.
 * - `alert_session_id` / `alert_project_slug`: the alert's one session.
 *
 * The project slug is optional (a session with no project opens at `/`).
 * The phone validates both again before recording them against a one-time
 * tap nonce (the route itself never rides on an intent), and the web layer
 * validates them a third time and navigates only when the card's Station is
 * the one the app is connected to.
 */
export const NATIVE_PUSH_SESSION_REFERENCE_FIELDS = {
  activity: {
    sessionId: 'activity_session_id',
    projectSlug: 'activity_project_slug',
  },
  alert: {
    sessionId: 'alert_session_id',
    projectSlug: 'alert_project_slug',
  },
} as const;

/**
 * The grammar a session id or project slug must match to travel as a
 * session reference: an ASCII letter or digit, then up to 127 of letters,
 * digits, `.`, `_`, `:` and `-`. Anything else is not sent, and is refused on
 * the phone (AgentActivityModel.kt `SESSION_REFERENCE`) and in the web layer.
 */
export const NATIVE_PUSH_SESSION_REFERENCE_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function isNativePushSessionReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    NATIVE_PUSH_SESSION_REFERENCE_PATTERN.test(value)
  );
}

/**
 * A Live Activity's `content-state` as the widget extension decodes it. The
 * Station supplies `v`, `rid` and `sealed` (the same sealed card an Android
 * phone gets, sealed to the iOS registration); the gateway always stamps
 * `sk` from the verified signing key, as it stamps `station_key` for FCM.
 */
export interface NativePushLiveActivityState {
  v: typeof NATIVE_PUSH_LIVE_ACTIVITY_STATE_VERSION;
  rid: string;
  sk?: string;
  sealed: string;
}

/** A Live Activity's static attributes: only the registration id. */
export interface NativePushLiveActivityAttributes {
  rid: string;
}

/**
 * A Station notification (#2588) as the gateway and FCM carry it to an
 * Android phone: like the card, only routing data in clear, and the
 * notification itself in `sealed` (same format and registration key as the
 * card, under {@link NATIVE_PUSH_NOTIFICATION_AAD_PREFIX}, so a card never
 * opens as a notification or the reverse).
 */
export interface NativePushNotificationData {
  station_kind: 'station_notification';
  device_id: string;
  sealed: string;
}

/**
 * Additional authenticated data for a sealed notification: this prefix
 * followed by the registrationId.
 */
export const NATIVE_PUSH_NOTIFICATION_AAD_PREFIX = 'station-notification:v1:';

/**
 * A sealed notification's plaintext: one JSON object of strings, as the
 * phone's opener reads it.
 *
 * - `v`: `"1"`; the phone drops any other version.
 * - `user_id`: the Station id, checked like the card's.
 * - `id`: the Station notification id. The phone keeps one Android
 *   notification per id; `kind: 'retract'` cancels it.
 * - `created_at`, `expires_at`: epoch milliseconds. `created_at` is when this
 *   delivery was composed and orders deliveries of one id (an alert older
 *   than one already seen, or than its retraction, is dropped); an alert
 *   past `expires_at` is not shown.
 * - An alert also carries `title`, `urgency`, and optionally `body`. When the
 *   phone asked to hide content they are generic ("Station"), never the
 *   notification's own text.
 * - `session_id` / `project_slug`: optional, only on an alert, only in the
 *   {@link NATIVE_PUSH_SESSION_REFERENCE_PATTERN} grammar: the session a tap
 *   opens (through the phone's one-time tap nonce, as for the card). There
 *   is no link or path: neither the Station nor the phone supplies a URL.
 */
export interface NativePushNotificationPlaintext {
  v: '1';
  user_id: string;
  id: string;
  kind: 'alert' | 'retract';
  /** Comma-separated approval decisions from the serving Station. */
  allowedDecisions?: string;
  title?: string;
  body?: string;
  urgency?: NotificationUrgency;
  created_at: string;
  expires_at: string;
  session_id?: string;
  project_slug?: string;
}

/**
 * Known-answer vector for a sealed notification: the Station's sealer is
 * tested against it, and the phone's opener (StationNotificationsTest.kt)
 * against its own copy, which a server test pins to this one.
 */
export const NATIVE_PUSH_NOTIFICATION_TEST_VECTOR = {
  payloadKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  registrationId: 'AAECAwQFBgcICQoLDA0ODw',
  nonce: 'DA0ODxAREhMUFRYX',
  plaintext:
    '{"v":"1","user_id":"11111111-1111-4111-8111-111111111111","id":"notification-0001","kind":"alert","title":"Approval needed","body":"Fix the flaky login test · Login App","urgency":"attention","created_at":"1800000000000","expires_at":"1800003600000","session_id":"thread-1","project_slug":"login-app"}',
  sealed:
    'DA0ODxAREhMUFRYX49wf-kVUzXEbCD2m9Pl5jjEh18zHTAqbqpPL0cmR8csd2l4U0PQLWS7CP3_fnSvrvWeK4JjFJYJs01g13s9wmnVFNKKX278wgRHYFW08OrgLCuBlOr9uUrQX7apywVfvl4_8nFRCNsFLtwnkme5WnxdOEBybGkgQAITmtkGfi0pGxdFfMSn0EWW9coEptTZP-q9-Z_e4oGlNwX_reD16cy4LPIm8HHztnP__FO2bi78BGsjrQ51YuzZETY-qsIUKnJEh3xt1dgueHC-vAXJ-dq9-u2E4Ydx8HMKN9uLGkQxyvT9KVw-We2VSvf_D1boEwL-8GUoYB6EinIib_WbSBtR9Mg6zhXQ76mlxocHnBmdHYe4MSijiK_jHxyIao_bZ5HD5gmGWv3GPpFkv5SUPNvWcqfZYQnkkLRxhRvnn',
} as const;
