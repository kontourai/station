import {
  type AttentionItem,
  isAcknowledgeableAttentionKind,
  isNeedsYouAttentionItem,
  isPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import {
  BLOCKING_NOTIFICATION_CATEGORIES,
  type Notification,
} from '@kontourai/station-contracts/notification';
import {
  completeInboxUpdate,
  LIVE_NOTIFICATION_STATUSES,
} from '@kontourai/station-sdk';
import { toastStore } from '../../contexts/ToastContext';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import {
  offerUndoableAction,
  pendingUndoKeys,
  usePendingUndoPhases,
} from '../undo/undoable-actions';
import { failedTurnPairs } from './failed-turn-pairs';

export const INBOX_EMPTY_DESCRIPTION =
  'Approvals, questions, and finished or failed work land here.';

const REQUEST_NOTIFICATION_CATEGORIES = new Set([
  'approval',
  BLOCKING_NOTIFICATION_CATEGORIES.approvalRequest,
  'device-pairing',
  BLOCKING_NOTIFICATION_CATEGORIES.devicePairing,
  'tool-request',
  'needs_input',
]);

export function isSettledInboxRequest(notification: Notification): boolean {
  return (
    REQUEST_NOTIFICATION_CATEGORIES.has(notification.category) &&
    !LIVE_NOTIFICATION_STATUSES.includes(notification.status)
  );
}

export type InboxUpdate =
  | { kind: 'attention'; id: string; item: AttentionItem }
  | { kind: 'notification'; id: string; item: Notification };

export function inboxUpdates(
  pending: readonly AttentionItem[],
  notifications: readonly Notification[],
  pairedIds: ReadonlySet<string>,
  focusedNotificationId?: string,
): InboxUpdate[] {
  const updates: InboxUpdate[] = [
    ...pending
      .filter(
        (item) =>
          isPendingAttentionItem(item) && !isNeedsYouAttentionItem(item),
      )
      .map((item) => ({ kind: 'attention' as const, id: item.id, item })),
    ...notifications
      .filter(
        (item) =>
          !pairedIds.has(item.id) &&
          !isSettledInboxRequest(item) &&
          (item.status !== 'dismissed' || item.id === focusedNotificationId),
      )
      .map((item) => ({ kind: 'notification' as const, id: item.id, item })),
  ];
  return updates.sort((a, b) => {
    const rank = (row: InboxUpdate) =>
      row.kind === 'notification' && row.item.source === 'scheduler' ? 1 : 0;
    return (
      rank(a) - rank(b) ||
      Date.parse(b.item.updatedAt) - Date.parse(a.item.updatedAt)
    );
  });
}

function completion(
  row: InboxUpdate,
): Parameters<typeof completeInboxUpdate>[0] | undefined {
  if (row.kind === 'attention') {
    return isPendingAttentionItem(row.item) &&
      !isNeedsYouAttentionItem(row.item) &&
      isAcknowledgeableAttentionKind(row.item.kind)
      ? { kind: 'attention', id: row.id, version: row.item.updatedAt }
      : undefined;
  }
  const revision = row.item.completionRevision;
  return revision !== undefined
    ? { kind: 'notification', id: row.id, revision }
    : undefined;
}

export function useInboxUpdateCompletion(inbox: AttentionInboxController) {
  const phases = usePendingUndoPhases();
  const { authority } = inbox;
  const key = (row: InboxUpdate) =>
    JSON.stringify([
      'inbox-update',
      authority?.apiBase,
      authority?.authorityKey,
      row.kind,
      row.id,
      row.kind === 'attention'
        ? row.item.updatedAt
        : row.item.completionRevision,
    ]);
  const phase = (row: InboxUpdate) => phases.get(key(row));
  const eligible = (row: InboxUpdate) =>
    !!authority?.isCurrent() && !phase(row) && !!completion(row);
  const offer = (rows: readonly InboxUpdate[], bulk = false) => {
    if (!authority?.isCurrent()) return;
    const pending = pendingUndoKeys();
    const captured = rows.flatMap((row) => {
      const target = completion(row);
      const rowKey = key(row);
      return target && !pending.has(rowKey) ? [{ key: rowKey, target }] : [];
    });
    if (!captured.length) return;
    const pairs = failedTurnPairs(inbox.items, inbox.notifications);
    const revisions = new Map(
      inbox.notifications.map((row) => [row.id, row.completionRevision]),
    );
    const n = captured.length;
    offerUndoableAction({
      key: captured[0].key,
      relatedKeys: captured.slice(1).map((row) => row.key),
      message: bulk
        ? `${n} update${n === 1 ? '' : 's'} marked done`
        : 'Marked done',
      restoredMessage: bulk ? 'Updates reopened' : 'Reopened',
      failureMessage: bulk
        ? "Couldn't mark all updates done."
        : "Couldn't mark it done.",
      isCurrent: authority.isCurrent,
      commit: async () => {
        const results = await Promise.allSettled(
          captured.map(async ({ target }) => {
            if (!authority.isCurrent()) return { saved: false };
            const saved = await completeInboxUpdate(target, authority);
            if (!saved || target.kind !== 'attention') return { saved };
            const paired = await Promise.allSettled(
              (pairs.get(target.id) ?? []).flatMap((id) => {
                const revision = revisions.get(id);
                return revision !== undefined && authority.isCurrent()
                  ? [
                      completeInboxUpdate(
                        { kind: 'notification', id, revision },
                        authority,
                      ),
                    ]
                  : [];
              }),
            );
            return {
              saved,
              mirrorFailed: paired.some(
                (result) => result.status === 'rejected' || !result.value,
              ),
            };
          }),
        );
        await inbox.retry();
        if (!authority.isCurrent()) return;
        const saved = results.filter(
          (result) => result.status === 'fulfilled' && result.value.saved,
        ).length;
        const mirrorFailed = results.some(
          (result) =>
            result.status === 'fulfilled' && result.value.mirrorFailed,
        );
        const summary = `${saved} of ${n} updates saved.`;
        if (mirrorFailed)
          toastStore.upsert({
            message: "Couldn't mark a related notification done.",
            detail: summary,
            tone: 'error',
            duration: 0,
          });
        if (saved !== n) throw new Error(summary);
      },
    });
  };
  return { key, phase, eligible, offer };
}
