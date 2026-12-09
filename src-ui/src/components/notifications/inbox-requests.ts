import type { AttentionItem } from '@kontourai/station-contracts/attention';
import {
  BLOCKING_NOTIFICATION_CATEGORIES,
  type Notification,
} from '@kontourai/station-contracts/notification';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';
import { suppressMirroredNotifications } from '../../utils/attention';
import type { InboxRequestEvidence } from './inbox-request-evidence';
import {
  attentionRequestIdentity,
  canonicalRequestKey,
  inboxRequestAliases,
  notificationRequestIdentity,
  visibleInboxAttention,
} from './inbox-request-identity';

type InboxRequest =
  | { state: 'live' | 'snoozed'; item: AttentionItem }
  | { state: 'stored'; notification: Notification }
  | { state: 'unavailable' | 'settled' };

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
  evidence: InboxRequestEvidence,
) {
  const aliases = inboxRequestAliases(attention, stored, evidence.aliases);
  const keyOf = (key: string) => canonicalRequestKey(key, aliases);
  const notices = stored.map((notification) => {
    const identity = notificationRequestIdentity(notification);
    return { notification, key: identity && keyOf(identity.key) };
  });
  const settled = new Set([...evidence.settled].map(keyOf));
  const seen = new Set([...evidence.seen].map(keyOf));
  const terminal = { settled, aliases };
  const requests = new Map<string, InboxRequest>();
  for (const { notification, key } of notices) {
    if (key && !LIVE_NOTIFICATION_STATUSES.includes(notification.status))
      settled.add(key);
  }
  for (const key of settled) requests.set(key, { state: 'settled' });

  for (const { notification, key } of notices) {
    if (!key || settled.has(key)) continue;
    requests.set(
      key,
      seen.has(key) || requiresProjection(notification)
        ? { state: 'unavailable' }
        : { state: 'stored', notification },
    );
  }

  const items = visibleInboxAttention(attention, terminal);
  for (const item of items) {
    const identity = attentionRequestIdentity(item);
    if (!identity) continue;
    requests.set(keyOf(identity.key), {
      state: item.snoozedUntil ? 'snoozed' : 'live',
      item,
    });
  }
  const notifications = notices.flatMap(({ notification, key }) => {
    if (!key) return [notification];
    const request = requests.get(key);
    return request?.state === 'stored' && request.notification === notification
      ? [notification]
      : [];
  });

  return {
    request: (key: string) => requests.get(keyOf(key)),
    items,
    terminal,
    notifications: suppressMirroredNotifications(
      notifications,
      items.filter((item) => item.kind === 'pull-request-feedback'),
    ),
  };
}
