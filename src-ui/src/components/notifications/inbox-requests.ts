import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';

export function inboxRequestRows(items: readonly AttentionItem[]) {
  const rows = new Map<string, AttentionItem>();
  for (const item of items) {
    const key = requestInstanceKey(item);
    const current = rows.get(key);
    if (
      !current ||
      (item.kind === 'approval' && current.kind === 'review_pending')
    )
      rows.set(key, item);
  }
  return [...rows.values()];
}

export function inboxNotices(notifications: readonly Notification[]) {
  return notifications.flatMap((notice) => {
    const { category, source } = notice;
    if (
      // The engine's own row stands for it, and goes once the sign-in works.
      (category === 'turn-failed' &&
        notice.metadata?.failureCode === ENGINE_SIGN_IN_REQUIRED_CODE) ||
      category === 'approval-request' ||
      (category === 'pairing-request' && source === 'device-pairing')
    )
      return [];
    if (
      category === 'approval' ||
      category === 'device-pairing' ||
      category === 'pairing-request' ||
      category === 'tool-request' ||
      category === 'needs_input'
    ) {
      return LIVE_NOTIFICATION_STATUSES.includes(notice.status)
        ? [{ ...notice, actions: undefined }]
        : [];
    }
    return notice.status === 'dismissed' ? [] : [notice];
  });
}
