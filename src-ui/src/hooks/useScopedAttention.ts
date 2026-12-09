import type { Notification } from '@kontourai/station-contracts/notification';
import { useAttentionQuery } from '@kontourai/station-sdk';
import { type QueryClient, QueryClientContext } from '@tanstack/react-query';
import { useContext, useEffect } from 'react';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

const knownMirrors = new WeakMap<
  QueryClient,
  { scope: string; ids: Set<string> }
>();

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
  const scope = verified
    ? JSON.stringify([verified.apiBase, verified.authorityKey])
    : undefined;
  const known = client && knownMirrors.get(client);
  const mirrors = known?.scope === scope ? known?.ids : undefined;

  // The header observes attention before the bell mounts. Keep its request
  // mirrors scoped to the current viewer while the stored read catches up.
  useEffect(() => {
    if (!client) return;
    if (!scope) {
      knownMirrors.delete(client);
      return;
    }
    const previous = knownMirrors.get(client);
    const ids = previous?.scope === scope ? previous.ids : new Set<string>();
    if (stored) {
      const storedIds = new Set(stored.map((item) => item.id));
      for (const id of ids) if (!storedIds.has(id)) ids.delete(id);
    }
    for (const item of attention?.items ?? []) {
      if (
        (item.kind === 'approval' || item.kind === 'device-pairing') &&
        item.source.notificationId
      )
        ids.add(item.source.notificationId);
    }
    knownMirrors.set(client, { scope, ids });
  }, [attention?.items, client, scope, stored]);

  return { query, attention, mirrors };
}
