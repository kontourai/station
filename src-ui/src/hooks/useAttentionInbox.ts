import { isNeedsYouAttentionItem } from '@kontourai/station-contracts/attention';
import { useNotificationsQuery, useQueryClient } from '@kontourai/station-sdk';
import { useEffect, useRef } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  mirroredNotificationIds,
  suppressMirroredNotifications,
} from '../utils/attention';
import { sortNotifications } from '../utils/notifications';
import { useScopedAttention } from './useScopedAttention';

export function useAttentionInbox(
  options?: Parameters<typeof useNotificationsQuery>[0],
) {
  const authority = useHostRequestAuthorityScope();
  const { attention, query: attentionQuery } = useScopedAttention(authority);
  const currentAuthority = authority?.isCurrent() ? authority : undefined;
  const notificationsQuery = useNotificationsQuery(
    { ...options, inbox: true },
    { enabled: !!currentAuthority },
    authority,
  );
  const queryClient = useQueryClient();
  const items = attention?.items ?? [];
  const stored = currentAuthority ? notificationsQuery.data : undefined;
  const scope = currentAuthority
    ? JSON.stringify([currentAuthority.apiBase, currentAuthority.authorityKey])
    : undefined;
  const represented = useRef<{ scope: string; ids: ReadonlySet<string> }>(
    undefined,
  );
  const previouslyRepresented =
    represented.current?.scope === scope ? represented.current?.ids : undefined;

  // Attention can drop a request before the stored notification is settled.
  // Keep its mirror hidden while the notification read still holds a copy.
  useEffect(() => {
    if (!scope) {
      represented.current = undefined;
      return;
    }
    const ids = mirroredNotificationIds(
      (attention?.items ?? []).filter(
        (item) => item.kind !== 'pull-request-feedback',
      ),
    );
    const previous = represented.current;
    if (previous?.scope === scope) {
      const storedIds = stored && new Set(stored.map((item) => item.id));
      for (const id of previous.ids) {
        if (!storedIds || storedIds.has(id)) ids.add(id);
      }
    }
    represented.current = { scope, ids };
  }, [attention?.items, scope, stored]);

  const notifications = suppressMirroredNotifications(
    sortNotifications(
      (stored ?? []).filter((item) => !previouslyRepresented?.has(item.id)),
    ),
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
