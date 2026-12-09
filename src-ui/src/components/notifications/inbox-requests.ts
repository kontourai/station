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
  notificationRequestIdentity,
  requestIsSettled,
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
  const mirrors = new Map(evidence.mirrors);
  for (const item of attention) {
    const identity = attentionRequestIdentity(item);
    if (identity?.notificationId)
      mirrors.set(identity.notificationId, identity);
  }
  const notices = stored.map((notification) => ({
    notification,
    identity: notificationRequestIdentity(notification, mirrors),
  }));
  const settled = new Set(evidence.settled);
  const links = new Set(evidence.links);
  const terminal = { settled, links };
  const requests = new Map<string, InboxRequest>();
  const linksByRequest = new Map<string, string[]>();
  for (const link of evidence.links) requests.set(link, { state: 'settled' });
  for (const { notification, identity } of notices) {
    if (!identity) continue;
    if (identity.link) {
      const links = linksByRequest.get(identity.key) ?? [];
      links.push(identity.link);
      linksByRequest.set(identity.key, links);
    }
    if (LIVE_NOTIFICATION_STATUSES.includes(notification.status)) continue;
    settled.add(identity.key);
    if (identity.link) links.add(identity.link);
    requests.set(identity.link ?? identity.key, { state: 'settled' });
  }

  for (const { notification, identity } of notices) {
    if (!identity) continue;
    if (requestIsSettled(identity, terminal)) {
      if (identity.link) requests.set(identity.link, { state: 'settled' });
      continue;
    }
    const request: InboxRequest =
      mirrors.has(notification.id) ||
      evidence.seen.has(identity.key) ||
      requiresProjection(notification)
        ? { state: 'unavailable' }
        : { state: 'stored', notification };
    requests.set(identity.key, request);
    if (identity.link) requests.set(identity.link, request);
  }

  const items = visibleInboxAttention(attention, terminal);
  for (const item of items) {
    const identity = attentionRequestIdentity(item);
    if (!identity) continue;
    const request: InboxRequest = {
      state: item.snoozedUntil ? 'snoozed' : 'live',
      item,
    };
    requests.set(identity.key, request);
    if (identity.link) requests.set(identity.link, request);
    for (const link of linksByRequest.get(identity.key) ?? [])
      requests.set(link, request);
  }
  const notifications = notices.flatMap(({ notification, identity }) => {
    if (!identity) return [notification];
    const request = requests.get(identity.key);
    return request?.state === 'stored' && request.notification === notification
      ? [notification]
      : [];
  });

  return {
    requests,
    items,
    terminal,
    notifications: suppressMirroredNotifications(
      notifications,
      items.filter((item) => item.kind === 'pull-request-feedback'),
    ),
  };
}
