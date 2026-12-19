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
  const byThread = new Map<
    string,
    Extract<AttentionItem, { kind: 'session-failed' }>
  >();
  for (const item of items) {
    if (item.kind !== 'session-failed') continue;
    byThread.set(item.source.threadId, item);
    for (const id of item.earlierFailureThreadIds ?? []) byThread.set(id, item);
  }
  const pairs = new Map<string, string[]>();
  if (byThread.size === 0) return pairs;
  for (const notification of notifications) {
    if (notification.category !== 'turn-failed') continue;
    const threadId = notification.metadata?.threadId;
    const item =
      typeof threadId === 'string' ? byThread.get(threadId) : undefined;
    if (!item) continue;
    if (
      threadId === item.source.threadId &&
      (item.code || notification.metadata?.failureCode) &&
      (!item.turnId || item.turnId !== notification.metadata?.turnId)
    )
      continue;
    pairs.set(item.id, [...(pairs.get(item.id) ?? []), notification.id]);
  }
  return pairs;
}
