import {
  type Notification,
  turnFilesChanged,
} from '@kontourai/station-contracts/notification';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import {
  notificationBody,
  notificationDetail,
} from '../../utils/notifications';

/**
 * What came of finished work, in a few words, or `undefined` when nothing
 * recorded it. A finished turn says how many files it changed; "answered"
 * needs an engine that reports file changes and reported none. Other writers
 * say it in their own text.
 */
export function finishedResult(notification: Notification): string | undefined {
  switch (notification.category) {
    case 'turn-completed': {
      const files = turnFilesChanged(notification);
      if (files === undefined) return undefined;
      return files === 0
        ? 'answered'
        : `${files.toLocaleString()} ${files === 1 ? 'file' : 'files'} changed`;
    }
    case 'turn-stopped':
      return 'stopped';
    default:
      return (
        notificationBody(notification) ??
        notificationDetail(notification) ??
        undefined
      );
  }
}

/** The chat a finished turn belongs to, by the id its notice carries. */
export function finishedThread(notification: Notification): string | undefined {
  const thread =
    notification.metadata?.threadId ?? notification.metadata?.sessionId;
  return typeof thread === 'string' && thread ? thread : undefined;
}

/**
 * Whether the person has yet to see it. A chat keeps its own read state, on
 * every device and for as long as it exists, so that answers first. A notice
 * alone can only be marked read until it expires (a finished turn's after
 * fifteen minutes); past that nothing could take its mark away again, so it
 * no longer counts as new.
 */
export function isUnreadUpdate(
  notification: Notification,
  unreadChats?: ReadonlyMap<string, boolean>,
): boolean {
  // A person stopped it, or saw it stop: there is no result to look at.
  if (notification.category === 'turn-stopped') return false;
  const thread = finishedThread(notification);
  const chat = thread === undefined ? undefined : unreadChats?.get(thread);
  if (chat !== undefined) return chat;
  const envelope = readNotificationEnvelope(notification);
  return (
    notification.status === 'delivered' &&
    envelope !== undefined &&
    !envelope.readAt &&
    !envelope.dismissedAt
  );
}

/**
 * When the work finished. Not `updatedAt`: reading a notice changes that, and
 * a row would move to the top, dated now, because somebody opened it.
 */
export const finishedAt = (notification: Notification): string =>
  notification.createdAt || notification.updatedAt;
