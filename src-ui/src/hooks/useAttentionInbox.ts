import { isNeedsYouAttentionItem } from '@kontourai/station-contracts/attention';
import { useNotificationsQuery, useQueryClient } from '@kontourai/station-sdk';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { suppressMirroredNotifications } from '../utils/attention';
import { sortNotifications } from '../utils/notifications';
import { useScopedAttention } from './useScopedAttention';

export function useAttentionInbox(
  options?: Parameters<typeof useNotificationsQuery>[0],
) {
  const authority = useHostRequestAuthorityScope();
  const { attention, query: attentionQuery } = useScopedAttention(authority);
  const current = !!authority?.isCurrent();
  const notificationsQuery = useNotificationsQuery(
    { ...options, inbox: true },
    { enabled: current },
    authority,
  );
  const queryClient = useQueryClient();
  const items = attention?.items ?? [];
  // #765 D5 / archive#1780: an approval or a pending pairing request projects
  // as an attention item and keeps its stored notification; the activity list
  // shows the decided fact once, not twice. Shared with the bell popover.
  const notifications = suppressMirroredNotifications(
    sortNotifications(current ? (notificationsQuery.data ?? []) : []),
    items,
  );

  return {
    attentionQuery,
    items,
    authority,
    pendingCount: attention?.pendingCount ?? 0,
    needsYouCount:
      attention?.needsYouCount ?? items.filter(isNeedsYouAttentionItem).length,
    unavailableSources: attention?.unavailableSources ?? [],
    notifications,
    notificationsQuery,
    retry: () => {
      if (!authority?.isCurrent()) return;
      const scope = [authority.apiBase, authority.authorityKey];
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['attention', ...scope] }),
        queryClient.invalidateQueries({
          queryKey: ['notifications', ...scope],
        }),
      ]);
    },
  };
}

export type AttentionInboxController = ReturnType<typeof useAttentionInbox>;
