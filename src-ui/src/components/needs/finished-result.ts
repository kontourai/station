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

/**
 * Nobody has opened it yet. Only an enveloped record keeps a read state, so
 * an older one is not called new.
 */
export function isUnreadUpdate(notification: Notification): boolean {
  const envelope = readNotificationEnvelope(notification);
  return envelope !== undefined && !envelope.readAt && !envelope.dismissedAt;
}
