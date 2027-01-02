import {
  type AttentionItem,
  canMarkAttentionItemDone,
} from '@kontourai/station-contracts/attention';
import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { readInboxAgain } from '../../hooks/useAttentionInbox';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import { dismissInboxItem } from '../../utils/inbox-dismissal-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workRequestIds } from '../../views/home/work-needs-you';
import {
  type InboxUpdate,
  useInboxUpdateCompletion,
} from '../notifications/inbox-updates';

const NO_NOTIFICATIONS: [] = [];

/**
 * Mark done for work a restart cut off. The bell lists such work until the
 * person deals with it, so its entry is what is marked done, as it is in the
 * Inbox: with the same notice, and saved once Undo is gone. The row leaves this
 * list with it.
 */
export function useCutOffDone(
  authority: ReturnType<typeof useHostRequestAuthorityScope>,
  facts?: WorkFactsById,
) {
  const queryClient = useQueryClient();
  const { namespace } = useAuthorityPersistence();
  const { attention } = useScopedAttention(authority);
  const entries = attention?.items ?? [];
  const entryOf = (item: HomeWorkItem): AttentionItem | undefined => {
    if (item.environmentId || item.kind === 'remote-session') return undefined;
    const ids = new Set(workRequestIds(item, facts?.get(item.id)));
    return entries.find(
      (entry) =>
        entry.kind === 'needs_input' &&
        entry.interrupted &&
        // Done or snoozed already: the row is put away like any other.
        canMarkAttentionItemDone(entry) &&
        (ids.has(entry.interrupted.conversationId) ||
          ids.has(entry.source.threadId)),
    );
  };
  // A Task and its chat can name the same entry: the pressed row leaves.
  const chosen = useRef<readonly HomeWorkItem[]>([]);
  const { eligible, offer } = useInboxUpdateCompletion(
    {
      authority,
      items: entries,
      notifications: NO_NOTIFICATIONS,
      retry: () => readInboxAgain(queryClient, authority),
    },
    (row) => {
      const item = chosen.current.find((one) => entryOf(one)?.id === row.id);
      return (
        item &&
        (async () => dismissInboxItem(item, facts?.get(item.id), namespace))
      );
    },
  );
  const rowOf = (item: HomeWorkItem): InboxUpdate | undefined => {
    const entry = entryOf(item);
    return entry && { kind: 'attention', id: entry.id, item: entry };
  };
  return {
    /** Whether Mark done on this row is about cut-off work. */
    is: (item: HomeWorkItem) => Boolean(entryOf(item)),
    done: (items: readonly HomeWorkItem[]) => {
      chosen.current = items;
      const rows = items.flatMap((item) => rowOf(item) ?? []);
      offer(rows.filter(eligible), rows.length > 1);
    },
  };
}
