import { isNeedsYouAttentionItem } from '@kontourai/station-contracts/attention';
import { useNotificationsQuery, useQueryClient } from '@kontourai/station-sdk';
import { reconcileInboxRequests } from '../components/notifications/inbox-requests';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { sortNotifications } from '../utils/notifications';
import { useScopedAttention } from './useScopedAttention';

export function useAttentionInbox(
  options?: Parameters<typeof useNotificationsQuery>[0],
) {
  const authority = useHostRequestAuthorityScope();
  const currentAuthority = authority?.isCurrent() ? authority : undefined;
  const notificationsQuery = useNotificationsQuery(
    { ...options, inbox: true },
    { enabled: !!currentAuthority },
    authority,
  );
  const queryClient = useQueryClient();
  const stored = currentAuthority ? notificationsQuery.data : undefined;
  const {
    attention,
    mirrors,
    query: attentionQuery,
  } = useScopedAttention(authority, true, stored);
  const projected = attention?.items ?? [];
  const { items, notifications, requests } = reconcileInboxRequests(
    projected,
    sortNotifications(stored ?? []),
    mirrors,
  );
  const projectedCount = projected.filter(isNeedsYouAttentionItem).length;
  const removedCount =
    projectedCount - items.filter(isNeedsYouAttentionItem).length;

  return {
    items,
    requests,
    error: attentionQuery.error ?? notificationsQuery.error,
    loading: attentionQuery.isLoading || notificationsQuery.isLoading,
    authority,
    pendingCount: attention?.pendingCount ?? 0,
    needsYouCount: (attention?.needsYouCount ?? projectedCount) - removedCount,
    unavailableSources: attention?.unavailableSources ?? [],
    notifications,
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
