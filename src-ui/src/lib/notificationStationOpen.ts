/**
 * Opening a notification on the Station that sent it.
 *
 * Every OS channel's tap ends here: a desktop alert click
 * (`notificationOpen.ts`), a Web Push tap (the service worker messages the
 * open tab, or a cold load carries the link in the URL), and an Android
 * card or alert tap (`AgentActivityLaunchRoutes`). Each names its Station:
 * the link's `NOTIFICATION_STATION_QUERY_PARAM` (the sender's environment
 * id), the tap route's verified Station id, and on the desktop the origin
 * the native host read the alert from. When that Station is not the active
 * one, the app switches to the saved connection first ("Opening
 * conversation on <Station>") and only then navigates, so a session id is
 * never looked up on the wrong Station. A Station that is not saved here,
 * one this device cannot confirm, or a switch that fails or is overtaken
 * says so instead of silently dropping the tap or opening it here.
 *
 * The link itself stays a relative path: the Station identity only selects
 * among connections already saved on this device, never a new origin.
 */
import {
  isNotificationStationId,
  NOTIFICATION_STATION_QUERY_PARAM,
  OPENED_NOTIFICATION_QUERY_PARAM,
} from '@kontourai/station-contracts/notification';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';

export interface NotificationOpenRequest {
  pathname: string;
  params: Record<string, string>;
  /** The sending Station's environment id, when the channel carries one. */
  stationId?: string;
  /**
   * Desktop only: the Station origin the native host read the alert from.
   * Its own record, never a feed field, so it outranks `stationId`.
   */
  origin?: string;
}

/* ── Notice ─────────────────────────────────────────────────────────── */

export type NotificationOpenNotice =
  | { kind: 'switching'; stationName: string }
  | { kind: 'not-saved' }
  | { kind: 'unconfirmed'; retry: () => void }
  | { kind: 'switch-failed'; stationName: string; retry: () => void }
  | { kind: 'not-found' }
  | { kind: 'forbidden' }
  /**
   * `apiBase` is the Station the lookup failed on: the notice (and its
   * retry) belongs to that Station and is retired when another is active.
   */
  | { kind: 'unreachable'; apiBase: string; retry: () => void };

let notice: NotificationOpenNotice | null = null;
const noticeListeners = new Set<() => void>();

export function getNotificationOpenNotice(): NotificationOpenNotice | null {
  return notice;
}

export function setNotificationOpenNotice(
  next: NotificationOpenNotice | null,
): void {
  if (notice === next) return;
  notice = next;
  for (const listener of noticeListeners) listener();
}

export function subscribeToNotificationOpenNotice(
  listener: () => void,
): () => void {
  noticeListeners.add(listener);
  return () => noticeListeners.delete(listener);
}

/* ── One entry point for every channel ──────────────────────────────── */

type Opener = (request: NotificationOpenRequest) => void;
let opener: Opener | null = null;
const queued: { request: NotificationOpenRequest; position: unknown }[] = [];
/** Where the person is in the app's history (`installNavigationPosition`). */
let navigationPosition: (() => unknown) | null = null;

/**
 * Installed at boot with the navigation store's history position, which
 * every navigation (and Back) moves. A request that waited for the opener
 * is dropped when the person navigated meanwhile: their own navigation
 * supersedes a tap that had not opened yet.
 */
export function installNavigationPosition(read: () => unknown): () => void {
  navigationPosition = read;
  return () => {
    if (navigationPosition === read) navigationPosition = null;
  };
}

/**
 * Open a notification's target. Before the app's opener has mounted (a
 * tap that launched the app), the request waits for it; only the newest
 * waiting request is kept, as only the last tap matters.
 */
export function requestNotificationOpen(
  request: NotificationOpenRequest,
): void {
  if (opener) opener(request);
  else
    queued.splice(0, queued.length, {
      request,
      position: navigationPosition?.(),
    });
}

/** Installed by the app shell once connections are known. */
export function installNotificationOpener(next: Opener): () => void {
  opener = next;
  const position = navigationPosition?.();
  for (const entry of queued.splice(0))
    if (entry.position === position) next(entry.request);
  return () => {
    if (opener === next) opener = null;
  };
}

/* ── Links ──────────────────────────────────────────────────────────── */

const LINK_BASE = 'https://station.invalid';
const MAX_LINK_LENGTH = 2048;

/**
 * A notification link as an open request: an in-app path only (`/…` with
 * an optional query; never a scheme, `//host`, backslash, fragment,
 * whitespace or control character, and the normalized path must not be
 * `//host` either). The Station parameter becomes `stationId` and leaves
 * the params; anything else is null.
 */
export function notificationLinkRequest(
  link: unknown,
): NotificationOpenRequest | null {
  if (
    typeof link !== 'string' ||
    link.length === 0 ||
    link.length > MAX_LINK_LENGTH ||
    !link.startsWith('/') ||
    link.startsWith('//') ||
    link.includes('\\') ||
    link.includes('#') ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
    /[\s\u0000-\u001f\u007f-\u009f]/.test(link)
  )
    return null;
  let url: URL;
  try {
    url = new URL(link, LINK_BASE);
  } catch {
    return null;
  }
  if (url.origin !== LINK_BASE || url.pathname.startsWith('//')) return null;
  const params = Object.fromEntries(url.searchParams);
  const stationId = params[NOTIFICATION_STATION_QUERY_PARAM];
  delete params[NOTIFICATION_STATION_QUERY_PARAM];
  return {
    pathname: url.pathname,
    params,
    ...(isNotificationStationId(stationId) ? { stationId } : {}),
  };
}

/** Parameters held back from a cold load until its Station is known. */
export const NOTIFICATION_LINK_HELD_PARAMS = [
  'chat',
  'dock',
  OPENED_NOTIFICATION_QUERY_PARAM,
  NOTIFICATION_STATION_QUERY_PARAM,
] as const;

/**
 * A notification link loaded cold (a Web Push tap that opened a tab or
 * navigated one) waits until connections are known. The caller takes
 * `NOTIFICATION_LINK_HELD_PARAMS`
 * off the URL before anything reads them, so the dock does not look the
 * conversation up on whichever Station happens to be active, and the read
 * marker is not sent there. Ordinary URLs without notification parameters
 * are left alone.
 */
export function captureNotificationLink(location: {
  pathname: string;
  search: string;
}): NotificationOpenRequest | null {
  const search = new URLSearchParams(location.search);
  if (
    !search.has(NOTIFICATION_STATION_QUERY_PARAM) &&
    !(search.has(OPENED_NOTIFICATION_QUERY_PARAM) && search.has('chat'))
  )
    return null;
  const stationId = search.get(NOTIFICATION_STATION_QUERY_PARAM);
  const params = Object.fromEntries(search);
  delete params[NOTIFICATION_STATION_QUERY_PARAM];
  return {
    pathname: location.pathname,
    params,
    ...(isNotificationStationId(stationId) ? { stationId } : {}),
  };
}

/**
 * Runs once at startup, before the first render: holds a cold-loaded
 * notification link back from the URL and queues it for the opener. (A
 * navigation before the opener mounts drops it: `installNavigationPosition`.)
 */
export function holdColdNotificationLink(
  location: { pathname: string; search: string },
  clearParams: (params: Record<string, null>) => void,
): void {
  const request = captureNotificationLink(location);
  if (!request) return;
  const heldParams =
    request.pathname === INBOX_PATH
      ? [...NOTIFICATION_LINK_HELD_PARAMS, 'approval', 'pairing', 'toolRequest']
      : NOTIFICATION_LINK_HELD_PARAMS;
  const malformedStation =
    request.pathname === INBOX_PATH &&
    !request.stationId &&
    new URLSearchParams(location.search).has(NOTIFICATION_STATION_QUERY_PARAM);
  clearParams(Object.fromEntries(heldParams.map((key) => [key, null])));
  if (malformedStation) {
    setNotificationOpenNotice({ kind: 'not-saved' });
    return;
  }
  requestNotificationOpen(request);
}
