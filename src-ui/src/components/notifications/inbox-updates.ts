import {
  type AttentionItem,
  canMarkAttentionItemDone,
  isNeedsYouAttentionItem,
  isPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { completeInboxUpdate } from '@kontourai/station-sdk';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { toastStore } from '../../contexts/ToastContext';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import {
  offerUndoableAction,
  pendingUndoKeys,
  usePendingUndoPhases,
} from '../undo/undoable-actions';
import { failedTurnPairs } from './failed-turn-pairs';
import { inboxNotices } from './inbox-requests';

export const INBOX_EMPTY_DESCRIPTION =
  'Approvals, questions, and finished or failed work land here.';

export type InboxUpdate =
  | { kind: 'attention'; id: string; item: AttentionItem }
  | { kind: 'notification'; id: string; item: Notification };

export function inboxUpdates(
  pending: readonly AttentionItem[],
  notifications: readonly Notification[],
  pairedIds: ReadonlySet<string>,
): InboxUpdate[] {
  const updates: InboxUpdate[] = [
    ...pending
      .filter(
        (item) =>
          isPendingAttentionItem(item) && !isNeedsYouAttentionItem(item),
      )
      .map((item) => ({ kind: 'attention' as const, id: item.id, item })),
    ...inboxNotices(notifications)
      .filter((item) => !pairedIds.has(item.id))
      .map((item) => ({ kind: 'notification' as const, id: item.id, item })),
  ];
  return updates.sort((a, b) => {
    // Automation notices that name nothing come last. One that names its run
    // for this reader is news like any other, newest first.
    const rank = (row: InboxUpdate) =>
      row.kind === 'notification' &&
      row.item.source === 'scheduler' &&
      row.item.metadata?.link === '/automations'
        ? 1
        : 0;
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
    return canMarkAttentionItemDone(row.item)
      ? { kind: 'attention', id: row.id, version: row.item.updatedAt }
      : undefined;
  }
  const revision = row.item.completionRevision;
  return revision !== undefined
    ? { kind: 'notification', id: row.id, revision }
    : undefined;
}

/**
 * What was marked done here and is saved. A list that holds its rows still
 * keeps such a row as done; without this it would come back as if it waited.
 */
const savedRows = new WeakMap<QueryClient, Set<string>>();

export type CompletionPhase = 'pending' | 'committing' | 'done';

export function useInboxUpdateCompletion(
  inbox: AttentionInboxController,
  /**
   * What else marking a row done does, noted when it is pressed and run only
   * once Undo is gone. `undefined` for a row with nothing more to do.
   */
  alongside?: (row: InboxUpdate) => (() => Promise<unknown>) | undefined,
) {
  const phases = usePendingUndoPhases();
  const queryClient = useQueryClient();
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
  const phase = (row: InboxUpdate): CompletionPhase | undefined =>
    phases.get(key(row)) ??
    (savedRows.get(queryClient)?.has(key(row)) ? 'done' : undefined);
  const eligible = (row: InboxUpdate) =>
    !!authority?.isCurrent() && !phase(row) && !!completion(row);
  const offer = (rows: readonly InboxUpdate[], bulk = false) => {
    if (!authority?.isCurrent()) return;
    const pending = pendingUndoKeys();
    const captured = rows.flatMap((row) => {
      const target = completion(row);
      const rowKey = key(row);
      return target && !pending.has(rowKey)
        ? [{ key: rowKey, target, also: alongside?.(row) }]
        : [];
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
          captured.map(async ({ key: rowKey, target, also }) => {
            if (!authority.isCurrent()) return { saved: false };
            const saved = await completeInboxUpdate(target, authority);
            if (saved) {
              const done = savedRows.get(queryClient) ?? new Set();
              savedRows.set(queryClient, done.add(rowKey));
            }
            if (saved && also && authority.isCurrent())
              try {
                await also();
              } catch {
                return { saved, mirrorFailed: true };
              }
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
            message: "Marked done here, but not everywhere it's listed.",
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
