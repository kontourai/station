import {
  type AttentionItem,
  isAcknowledgeableAttentionKind,
  isNeedsYouAttentionItem,
  isPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { completeInboxUpdate } from '@kontourai/station-sdk';
import { toastStore } from '../../contexts/ToastContext';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { countPhrase } from '../../utils/phrases';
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

type InboxCompletion = Parameters<typeof completeInboxUpdate>[0];

/** Let the browser finish requests even if the page closes. */
const OUTLIVES_PAGE = { keepalive: true };

function completion(row: InboxUpdate): InboxCompletion | undefined {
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
    /** The notification rows that show the same failed turn as `target`. */
    const mirrors = (target: InboxCompletion) =>
      target.kind === 'attention'
        ? (pairs.get(target.id) ?? []).flatMap((id) => {
            const revision = revisions.get(id);
            return revision === undefined
              ? []
              : [{ kind: 'notification' as const, id, revision }];
          })
        : [];
    // Try again sends only what is not saved yet.
    let remaining = captured;
    offerUndoableAction({
      key: captured[0].key,
      relatedKeys: captured.slice(1).map((row) => row.key),
      pendingMessage: bulk
        ? countPhrase(n, {
            one: 'Marking {count} update done…',
            other: 'Marking {count} updates done…',
          })
        : 'Marking done…',
      message: bulk
        ? countPhrase(n, {
            one: '{count} update marked done',
            other: '{count} updates marked done',
          })
        : 'Marked done',
      restoredMessage: bulk ? 'Updates reopened' : 'Reopened',
      failureMessage: bulk
        ? "Couldn't mark all updates done."
        : "Couldn't mark it done.",
      isCurrent: authority.isCurrent,
      commit: async ({ leaving }) => {
        if (leaving) {
          // Everything goes out now: nothing after an answer would run.
          const results = await Promise.all(
            remaining.flatMap(({ target }) => [
              completeInboxUpdate(target, authority, OUTLIVES_PAGE),
              ...mirrors(target).map((mirror) =>
                completeInboxUpdate(mirror, authority, OUTLIVES_PAGE),
              ),
            ]),
          );
          if (!results.every(Boolean))
            throw new Error(
              'An update changed before it could be marked done.',
            );
          return;
        }
        const attempted = remaining;
        const results = await Promise.allSettled(
          attempted.map(async ({ target }) => {
            if (!authority.isCurrent()) return { saved: false };
            const saved = await completeInboxUpdate(
              target,
              authority,
              OUTLIVES_PAGE,
            );
            if (!saved || target.kind !== 'attention') return { saved };
            const paired = await Promise.allSettled(
              authority.isCurrent()
                ? mirrors(target).map((mirror) =>
                    completeInboxUpdate(mirror, authority, OUTLIVES_PAGE),
                  )
                : [],
            );
            return {
              saved,
              mirrorFailed: paired.some(
                (result) => result.status === 'rejected' || !result.value,
              ),
            };
          }),
        );
        if (!authority.isCurrent()) return;
        await inbox.retry();
        if (!authority.isCurrent()) return;
        const saved =
          n -
          attempted.length +
          results.filter(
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
        remaining = attempted.filter((_, index) => {
          const result = results[index];
          return result?.status !== 'fulfilled' || !result.value.saved;
        });
        if (remaining.length > 0) throw new Error(summary);
      },
    });
  };
  return { key, phase, eligible, offer };
}
