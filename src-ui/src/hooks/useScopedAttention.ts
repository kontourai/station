import type { Notification } from '@kontourai/station-contracts/notification';
import { useAttentionQuery } from '@kontourai/station-sdk';
import { QueryClientContext } from '@tanstack/react-query';
import { useContext, useEffect, useSyncExternalStore } from 'react';
import {
  emptyInboxEvidence,
  scopedInboxEvidence,
  subscribeToEmptyInbox,
} from '../components/notifications/inbox-request-evidence';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

export function useScopedAttention(
  authority: ReturnType<typeof useHostRequestAuthorityScope>,
  enabled = true,
  stored?: readonly Notification[],
) {
  const verified = authority?.isCurrent() ? authority : undefined;
  const query = useAttentionQuery(authority, {
    enabled: !!verified && enabled,
  });
  const attention = verified ? query.data : undefined;
  const client = useContext(QueryClientContext);
  const store =
    client && verified
      ? scopedInboxEvidence(client, verified.apiBase, verified.authorityKey)
      : undefined;
  const evidence = useSyncExternalStore(
    store?.subscribe ?? subscribeToEmptyInbox,
    store?.snapshot ?? emptyInboxEvidence,
    emptyInboxEvidence,
  );

  useEffect(() => {
    // The cache observer sees every real response, including ones batched
    // out of React's renders. A supplied read may not own a cache entry.
    if (
      !client ||
      !verified ||
      !client.getQueryData([
        'attention',
        verified.apiBase,
        verified.authorityKey,
      ])
    )
      store?.observeProjection(attention);
    store?.observeStored(stored);
  }, [
    attention,
    attention?.items,
    attention?.unavailableSources,
    client,
    store,
    stored,
    verified,
  ]);

  return { query, attention, evidence, store };
}
