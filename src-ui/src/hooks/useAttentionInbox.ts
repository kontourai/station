import {
  type AttentionItem,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { useNotificationsQuery, useQueryClient } from '@kontourai/station-sdk';
import { useEffect, useSyncExternalStore } from 'react';
import {
  clearInboxReceipts,
  emptyReceipts,
  noReceiptSubscription,
  scopedInboxReceipts,
} from '../components/notifications/inbox-receipts';
import {
  inboxNotices,
  inboxRequestRows,
} from '../components/notifications/inbox-requests';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { suppressMirroredNotifications } from '../utils/attention';
import { sortNotifications } from '../utils/notifications';
import { useScopedAttention } from './useScopedAttention';

const emptySnapshot = () => emptyReceipts;

export function useAttentionInbox() {
  const authority = useHostRequestAuthorityScope();
  const current = authority?.isCurrent() ? authority : undefined;
  const notificationsQuery = useNotificationsQuery(
    { inbox: true },
    { enabled: !!current },
    authority,
  );
  const { attention, query } = useScopedAttention(authority);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!current) clearInboxReceipts(queryClient);
  }, [current, queryClient]);
  const overlay =
    current &&
    scopedInboxReceipts(queryClient, current.apiBase, current.authorityKey);
  const receipts = useSyncExternalStore(
    overlay?.subscribe ?? noReceiptSubscription,
    overlay?.snapshot ?? emptySnapshot,
    emptySnapshot,
  );
  useEffect(() => {
    if (!overlay || !attention || query.error || query.dataUpdatedAt === 0)
      return;
    const retired = overlay.retireAbsent(
      attention.items,
      attention.unavailableSources ?? [],
      query.dataUpdatedAt,
    );
    if (!retired.length) return;
    const cache = queryClient.getMutationCache();
    for (const attempt of cache.findAll({
      mutationKey: ['attention-request-response'],
    })) {
      const key = attempt.meta?.inboxRequestInstanceKey;
      if (
        attempt.state.status === 'success' &&
        typeof key === 'string' &&
        retired.includes(key) &&
        attempt.meta?.inboxAuthorityKey === current?.authorityKey &&
        attempt.meta?.inboxApiBase === current?.apiBase
      )
        cache.remove(attempt);
    }
  }, [
    overlay,
    attention,
    attention?.items,
    attention?.unavailableSources,
    query.dataUpdatedAt,
    query.error,
    queryClient,
    current?.apiBase,
    current?.authorityKey,
  ]);

  const projected = attention?.items ?? [];
  const items = inboxRequestRows(projected);
  const stored = current ? notificationsQuery.data : undefined;
  const notifications = suppressMirroredNotifications(
    sortNotifications(inboxNotices(stored ?? [])),
    items.filter((item) => item.kind === 'pull-request-feedback'),
  );

  return {
    items,
    receipts,
    receiptFor: (item: AttentionItem) =>
      receipts.get(requestInstanceKey(item))?.label,
    error: query.error ?? notificationsQuery.error,
    notificationsLoading: notificationsQuery.isLoading,
    attentionComplete: !!attention && !query.error,
    notificationsComplete: !!stored && !notificationsQuery.error,
    loading: query.isLoading || notificationsQuery.isLoading,
    authority,
    needsYouCount:
      attention?.needsYouCount ??
      projected.filter(isNeedsYouAttentionItem).length,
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
