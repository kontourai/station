import {
  type AttentionItem,
  acknowledgeAttentionItem,
  dismissNotification,
} from '@kontourai/station-sdk';
import { offerUndoableAction } from '../undo/undoable-actions';

/**
 * The key a row marked done holds while its write waits behind Undo. Surfaces
 * read it (`usePendingUndoKeys`) to show the row as already gone.
 */
export const attentionDoneKey = (id: string) => `inbox-attention:${id}`;

/**
 * Mark done, on every surface that lists an attention row (the Notifications
 * page and the bell): the write is held behind the notice's Undo (and ⌘Z),
 * because the server cannot take back an acknowledgement or a notification
 * dismissal, so Undo cancels the write before it happens instead. A failed
 * run's notification (`pairedIds`) is marked done with its row, so it does not
 * come back as a second row.
 */
export function offerAttentionMarkedDone({
  item,
  pairedIds,
  apiBase,
  isCurrent,
  refresh,
}: {
  item: AttentionItem;
  /** The notifications this row stands for (`failedTurnPairs`). */
  pairedIds: readonly string[];
  apiBase: string;
  /** Whether the Station the write was captured for is still the one in use. */
  isCurrent: () => boolean;
  refresh: () => Promise<unknown>;
}): void {
  offerUndoableAction({
    key: attentionDoneKey(item.id),
    message: 'Marked done',
    restoredMessage: 'Reopened',
    failureMessage: "Couldn't mark it done.",
    isCurrent,
    commit: async () => {
      await Promise.all([
        item.kind === 'approval'
          ? dismissNotification(item.source.notificationId)
          : acknowledgeAttentionItem(item.id, apiBase),
        ...pairedIds.map((id) => dismissNotification(id)),
      ]);
      await refresh();
    },
  });
}
