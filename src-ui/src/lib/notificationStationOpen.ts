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

/**
 * Chat ids a notification tap opened, so the dock reports a failed open of
 * one (not found, no access, unreachable) instead of clearing it silently.
 * Other `?chat=` opens — a reload of a draft that was never saved — keep
 * their quiet behavior. Bounded; an id is forgotten once its open settles.
 * `stationName` is the Station the tap switched to, for the opening label.
 */
const notificationChats: { chatId: string; stationName?: string }[] = [];

export function markNotificationChat(
  chatId: string,
  stationName?: string,
): void {
  const index = notificationChats.findIndex((entry) => entry.chatId === chatId);
  if (index >= 0) notificationChats.splice(index, 1);
  notificationChats.push(stationName ? { chatId, stationName } : { chatId });
  if (notificationChats.length > 8) notificationChats.shift();
}

/** Whether `chatId` was opened by a notification, without forgetting it. */
export function isNotificationChat(chatId: string): boolean {
  return notificationChats.some((entry) => entry.chatId === chatId);
}

/** Whether `chatId` was opened by a notification; forgets it. */
export function takeNotificationChat(chatId: string): boolean {
  const index = notificationChats.findIndex((entry) => entry.chatId === chatId);
  if (index < 0) return false;
  notificationChats.splice(index, 1);
  return true;
}

/**
 * What the dock says while `chatId` opens: the Station's name when a
 * notification tap switched to it first.
 */
export function openingConversationLabel(chatId: string | null): string {
  const stationName = notificationChats.find(
    (entry) => entry.chatId === chatId,
  )?.stationName;
  return stationName
    ? `Opening conversation on ${stationName}`
    : 'Opening conversation';
}

/**
 * Opens an in-app notification target on the active Station (an in-app
 * toast or an attention row: both list the active Station's records),
 * marked like a tap so a missing or refused conversation is reported.
 */
export function openNotificationTargetHere(
  pathname: string,
  params: Record<string, string>,
  navigate: (pathname: string, params: Record<string, string>) => void,
): void {
  if (params.chat) markNotificationChat(params.chat);
  navigate(pathname, params);
}

export interface NotificationOpenTarget {
  pathname: string;
  params: Record<string, string>;
}

/** An in-app link as a navigation target (`notificationLinkRequest`). */
export function notificationOpenTarget(
  link: unknown,
): NotificationOpenTarget | null {
  const request = notificationLinkRequest(link);
  return request
    ? { pathname: request.pathname, params: request.params }
    : null;
}

/** The subset of a saved connection this module reads. */
export interface NotificationStationConnection {
  id: string;
  name: string;
  url: string;
  endpoints?: ReadonlyArray<{ url: string }>;
  environmentId: string | null;
}

export type NotificationStationResolution<
  C extends NotificationStationConnection,
> =
  | { kind: 'active' }
  | { kind: 'switch'; connection: C }
  | { kind: 'not-saved' }
  /** The link names a Station, but the active Station's own id is unknown. */
  | { kind: 'unconfirmed' };

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function servesOrigin(
  connection: NotificationStationConnection,
  origin: string,
): boolean {
  const urls = [
    connection.url,
    ...(connection.endpoints ?? []).map((e) => e.url),
  ];
  return urls.some((url) => originOf(url) === origin);
}

/**
 * Which saved connection a notification belongs to. With an origin (the
 * desktop host's record), the connection serving that origin, provided its
 * environment id does not contradict the link's; an origin no saved
 * connection serves is not saved here, whatever the link's id says. Without
 * one, the connection with the link's environment id. The active Station's
 * id is `activeEnvironmentId` (the verified authority observation) when
 * given, else its saved one: a same-origin browser connection may never have
 * saved one. A link id that matches nothing while the active Station's own
 * id is unknown is `unconfirmed`: it is never opened here on a guess. Only a
 * request naming no Station (an older Station that sends none) opens on the
 * active one without a match.
 */
export function resolveNotificationStation<
  C extends NotificationStationConnection,
>(
  request: Pick<NotificationOpenRequest, 'stationId' | 'origin'>,
  connections: readonly C[],
  active: C | null,
  activeEnvironmentId?: string | null,
): NotificationStationResolution<C> {
  const activeId = activeEnvironmentId || active?.environmentId || null;
  const stationId = isNotificationStationId(request.stationId)
    ? request.stationId
    : undefined;
  const normalizedOrigin = request.origin ? originOf(request.origin) : null;
  const pick = (connection: C | undefined): NotificationStationResolution<C> =>
    !connection
      ? { kind: 'not-saved' }
      : connection.id === active?.id
        ? { kind: 'active' }
        : { kind: 'switch', connection };
  if (normalizedOrigin) {
    const byOrigin = [...(active ? [active] : []), ...connections].find(
      (connection) => servesOrigin(connection, normalizedOrigin),
    );
    if (byOrigin) {
      const byOriginId =
        byOrigin.environmentId ||
        (byOrigin.id === active?.id ? activeId : null);
      if (stationId && byOriginId && byOriginId !== stationId)
        return { kind: 'not-saved' };
      return pick(byOrigin);
    }
    // The host's own record of where the alert came from outranks the
    // link: no saved connection serves that origin, so none may open it.
    return { kind: 'not-saved' };
  }
  if (stationId) {
    if (activeId === stationId) return { kind: 'active' };
    const saved = connections.find(
      (connection) => connection.environmentId === stationId,
    );
    if (saved) return pick(saved);
    // The active Station's own id is unknown: it may or may not be the
    // sender, and a guess would look the id up (and mark it read) here.
    if (!activeId) return { kind: 'unconfirmed' };
    return { kind: 'not-saved' };
  }
  return { kind: 'active' };
}
