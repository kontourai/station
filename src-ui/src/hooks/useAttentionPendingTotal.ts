import type { AttentionItem } from '@kontourai/station-sdk';
import { attentionDoneKey } from '../components/attention/markAttentionDone';
import { usePendingUndoKeys } from '../components/undo/undoable-actions';
import { pendingAttentionTotal } from '../utils/attention';

/**
 * The one count of what needs the person, for the bell badge, the bell list
 * and the Inbox page: the projection's pending count less the rows marked done
 * whose write still waits behind its Undo. See `pendingAttentionTotal`.
 */
export function useAttentionPendingTotal(
  attention: { items: AttentionItem[]; pendingCount: number } | undefined,
): number {
  const markedDone = usePendingUndoKeys();
  return pendingAttentionTotal(
    attention?.items ?? [],
    attention?.pendingCount ?? 0,
    (item) => markedDone.has(attentionDoneKey(item.id)),
  );
}
