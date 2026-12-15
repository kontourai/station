import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';

/**
 * Match stored failed-turn notifications to the row for the current Session
 * and any earlier failures it represents. Both inbox surfaces use the same
 * ids to suppress duplicate rows and dismiss them together on Mark done.
 */
export function failedTurnPairs(
  items: readonly AttentionItem[],
  notifications: readonly Notification[],
): ReadonlyMap<string, readonly string[]> {
  const byThread = new Map<string, string>();
  for (const item of items) {
    if (item.kind !== 'session-failed') continue;
    byThread.set(item.source.threadId, item.id);
    for (const id of item.earlierFailureThreadIds ?? [])
      byThread.set(id, item.id);
  }
  const pairs = new Map<string, string[]>();
  if (byThread.size === 0) return pairs;
  for (const notification of notifications) {
    if (notification.category !== 'turn-failed') continue;
    const threadId = notification.metadata?.threadId;
    const itemId =
      typeof threadId === 'string' ? byThread.get(threadId) : undefined;
    if (!itemId) continue;
    const ids = pairs.get(itemId) ?? [];
    ids.push(notification.id);
    pairs.set(itemId, ids);
  }
  return pairs;
}
