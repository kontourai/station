import type { AttentionItem } from '@kontourai/station-contracts/attention';
import {
  BLOCKING_NOTIFICATION_CATEGORIES,
  type Notification,
} from '@kontourai/station-contracts/notification';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';
import { suppressMirroredNotifications } from '../../utils/attention';

type InboxRequest =
  | { state: 'live' | 'snoozed'; item: AttentionItem }
  | { state: 'stored'; notification: Notification }
  | { state: 'unavailable' | 'settled' };

function attentionRequestKey(item: AttentionItem) {
  switch (item.kind) {
    case 'approval':
      return `approval:${item.source.notificationId}`;
    case 'device-pairing':
    case 'tool-request':
      return `${item.kind}:${item.source.requestId}`;
  }
}

function notificationRequestKey(
  notification: Notification,
  projectedKeys: ReadonlyMap<string, string>,
) {
  const { id, source, category, metadata } = notification;
  switch (category) {
    case 'approval':
    case BLOCKING_NOTIFICATION_CATEGORIES.approvalRequest:
      return `approval:${id}`;
    case 'device-pairing':
    case BLOCKING_NOTIFICATION_CATEGORIES.devicePairing:
      return (
        projectedKeys.get(id) ??
        (source === 'device-pairing' && typeof metadata?.requestId === 'string'
          ? `device-pairing:${metadata.requestId}`
          : `notice:${id}`)
      );
    case 'tool-request':
    case 'needs_input':
      return `notice:${id}`;
  }
}

function requiresProjection(notification: Notification) {
  const { source, category, metadata } = notification;
  return (
    (source === 'approval-inbox' &&
      category === BLOCKING_NOTIFICATION_CATEGORIES.approvalRequest &&
      (metadata?.requestKind === 'registry' ||
        metadata?.requestKind === 'orchestration') &&
      typeof metadata.requestKey === 'string') ||
    (source === 'device-pairing' && typeof metadata?.requestId === 'string')
  );
}

export function reconcileInboxRequests(
  attention: AttentionItem[],
  stored: Notification[],
  previouslyProjected: ReadonlySet<string> | undefined,
) {
  const projectedKeys = new Map<string, string>();
  for (const item of attention) {
    if (item.kind === 'device-pairing' && item.source.notificationId)
      projectedKeys.set(
        item.source.notificationId,
        `device-pairing:${item.source.requestId}`,
      );
  }

  const requests = new Map<string, InboxRequest>();
  for (const notification of stored) {
    const key = notificationRequestKey(notification, projectedKeys);
    if (!key || requests.get(key)?.state === 'settled') continue;
    if (!LIVE_NOTIFICATION_STATUSES.includes(notification.status)) {
      requests.set(key, { state: 'settled' });
    } else if (
      previouslyProjected?.has(notification.id) ||
      requiresProjection(notification)
    ) {
      requests.set(key, { state: 'unavailable' });
    } else {
      requests.set(key, { state: 'stored', notification });
    }
  }

  const items = attention.filter((item) => {
    const key = attentionRequestKey(item);
    if (!key) return true;
    if (requests.get(key)?.state === 'settled') return false;
    if (item.acknowledgedAt) {
      requests.set(key, { state: 'unavailable' });
      return false;
    }
    requests.set(key, { state: item.snoozedUntil ? 'snoozed' : 'live', item });
    return true;
  });
  const notifications = stored.filter((notification) => {
    const key = notificationRequestKey(notification, projectedKeys);
    const request = key && requests.get(key);
    return (
      !key ||
      (request &&
        request.state === 'stored' &&
        request.notification === notification)
    );
  });

  return {
    requests,
    items,
    notifications: suppressMirroredNotifications(
      notifications,
      items.filter((item) => item.kind === 'pull-request-feedback'),
    ),
  };
}
