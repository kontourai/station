import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { useNotificationsQuery, useQueryClient } from '@kontourai/station-sdk';
import {
  attentionRequestIdentity,
  inboxAttentionCount,
  requestIsSettled,
} from '../components/notifications/inbox-request-identity';
import { reconcileInboxRequests } from '../components/notifications/inbox-requests';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { sortNotifications } from '../utils/notifications';
import { useScopedAttention } from './useScopedAttention';

export function useAttentionInbox() {
  const authority = useHostRequestAuthorityScope();
  const currentAuthority = authority?.isCurrent() ? authority : undefined;
  const notificationsQuery = useNotificationsQuery(
    { inbox: true },
    { enabled: !!currentAuthority },
    authority,
  );
  const queryClient = useQueryClient();
  const stored = currentAuthority ? notificationsQuery.data : undefined;
  const {
    attention,
    evidence,
    store,
    query: attentionQuery,
  } = useScopedAttention(authority, true, stored);
  const projected = attention?.items ?? [];
  const { items, notifications, requests, terminal } = reconcileInboxRequests(
    projected,
    sortNotifications(stored ?? []),
    evidence,
  );

  return {
    items,
    requests,
    error: attentionQuery.error ?? notificationsQuery.error,
    loading: attentionQuery.isLoading || notificationsQuery.isLoading,
    authority,
    pendingCount: attention?.pendingCount ?? 0,
    needsYouCount: inboxAttentionCount(attention, terminal),
    hasProjection: (item: AttentionItem) => {
      const key = attentionRequestIdentity(item)?.key;
      return (
        !!key &&
        projected.some(
          (candidate) => attentionRequestIdentity(candidate)?.key === key,
        )
      );
    },
    isSettled: (item: AttentionItem) => {
      const identity = attentionRequestIdentity(item);
      return (
        !!identity &&
        (requestIsSettled(identity, terminal) ||
          requestIsSettled(identity, store?.snapshot() ?? terminal))
      );
    },
    settle: (item: AttentionItem) => {
      const identity = attentionRequestIdentity(item);
      if (identity && authority?.isCurrent()) store?.settle(identity);
    },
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
