import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { useNotificationsQuery, useQueryClient } from '@kontourai/station-sdk';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useSyncExternalStore } from 'react';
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
import { isStationReadAccessRefusal } from '../lib/queryDefaults';
import {
  needsYouAttentionTotal,
  suppressMirroredNotifications,
} from '../utils/attention';
import { sortNotifications } from '../utils/notifications';
import {
  getStreamConnectionState,
  subscribeStreamConnectionState,
} from './orchestration/streamConnectionState';
import { useScopedAttention } from './useScopedAttention';
import { useIsStationMember } from './useStationPolicyReadOnly';

const emptySnapshot = () => emptyReceipts;

/** As often as the requests are read, so both halves come back together. */
const FAILED_READ_RETRY_MS = 10_000;

/** Both halves of the Inbox, asked again. */
export function readInboxAgain(
  queryClient: QueryClient,
  authority: ReturnType<typeof useHostRequestAuthorityScope>,
) {
  if (!authority?.isCurrent()) return;
  const scope = [authority.apiBase, authority.authorityKey];
  return Promise.all(
    ['attention', 'notifications'].map((part) =>
      queryClient.invalidateQueries({ queryKey: [part, ...scope] }),
    ),
  );
}

export function useAttentionInbox() {
  const authority = useHostRequestAuthorityScope();
  const current = authority?.isCurrent() ? authority : undefined;
  // RD-7: the Station's activity feed is the owner's; a member's Inbox is
  // their own mentions.
  const member = useIsStationMember();
  const notificationsQuery = useNotificationsQuery(
    { inbox: true },
    {
      enabled: !!current && !member,
      // Live events keep a good read fresh, but nothing repeats a failed one.
      refetchIntervalForError: (error) =>
        error && !isStationReadAccessRefusal(error)
          ? FAILED_READ_RETRY_MS
          : undefined,
    },
    authority,
  );
  // General events aren't replayed. If the first read started before the
  // stream connected, reconcile it once after both settle. Reconnects have
  // their own invalidation. Never replay a toast or carry a read across Stations.
  const phase = useSyncExternalStore(
    subscribeStreamConnectionState,
    () => current && getStreamConnectionState(current.apiBase).phase,
  );
  const earlyRead = useRef<typeof current>(undefined);
  const { isFetching, isSuccess, refetch } = notificationsQuery;
  useEffect(() => {
    if (phase === 'unknown' && isFetching) earlyRead.current = current;
    if (phase !== 'caught-up' || isFetching || !earlyRead.current) return;
    const scope = earlyRead.current;
    earlyRead.current = undefined;
    if (scope === current && scope.isCurrent() && isSuccess)
      void refetch({ cancelRefetch: false });
  }, [current, phase, isFetching, isSuccess, refetch]);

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
  const projected = attention?.items ?? [];
  const items = inboxRequestRows(projected);
  const stored = current ? notificationsQuery.data : undefined;
  const notifications = suppressMirroredNotifications(
    sortNotifications(inboxNotices(stored ?? [])),
    items.filter((item) => item.kind === 'pull-request-feedback'),
  );

  return {
    items,
    attentionQuery: {
      dataUpdatedAt: query.dataUpdatedAt,
      isError: query.isError,
      error: query.error,
      isLoading: query.isLoading,
      isFetching: query.isFetching,
      refetch: query.refetch,
    },
    notificationsQuery: {
      error: notificationsQuery.error,
      isLoading: notificationsQuery.isLoading,
      isFetching: notificationsQuery.isFetching,
      refetch: notificationsQuery.refetch,
    },
    receipts,
    receiptFor: (item: AttentionItem) =>
      receipts.get(requestInstanceKey(item))?.label,
    error: query.error ?? notificationsQuery.error,
    notificationsLoading: notificationsQuery.isLoading,
    attentionComplete: !!attention && !query.error,
    notificationsComplete: !!stored && !notificationsQuery.error,
    loading: query.isLoading || notificationsQuery.isLoading,
    authority,
    /** A Project member: the Station's queue and activity are not theirs. */
    member,
    needsYouCount: needsYouAttentionTotal(attention),
    unavailableSources: attention?.unavailableSources ?? [],
    notifications,
    retry: () => readInboxAgain(queryClient, authority),
  };
}

export type AttentionInboxController = ReturnType<typeof useAttentionInbox>;
