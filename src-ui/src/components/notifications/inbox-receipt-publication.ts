import type {
  AttentionItem,
  AttentionProjection,
} from '@kontourai/station-contracts/attention';
import type { QueryClient } from '@tanstack/react-query';
import { scopedInboxReceipts } from './inbox-receipts';

const observing = new WeakSet<ReturnType<typeof scopedInboxReceipts>>();

export function recordInboxReceipt(
  client: QueryClient,
  scope: { apiBase: string; authorityKey: string; isCurrent: () => boolean },
  key: string,
  label: string,
  item?: AttentionItem,
) {
  if (!scope.isCurrent()) return;
  const overlay = scopedInboxReceipts(
    client,
    scope.apiBase,
    scope.authorityKey,
  );
  overlay.record(key, label, item);
  if (observing.has(overlay)) return;
  observing.add(overlay);

  // Successful reads can complete while the Inbox and bell are both closed.
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (!scope.isCurrent()) {
      unsubscribe();
      observing.delete(overlay);
      return;
    }
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    const [domain, base, authority] = event.query.queryKey;
    if (
      event.query.queryKey.length !== 3 ||
      domain !== 'attention' ||
      base !== scope.apiBase ||
      authority !== scope.authorityKey
    )
      return;
    const projection = client.getQueryData<AttentionProjection>(
      event.query.queryKey,
    );
    if (!projection) return;
    const retired = overlay.retireAbsent(
      projection.items,
      projection.unavailableSources ?? [],
    );
    if (!overlay.snapshot().size) {
      unsubscribe();
      observing.delete(overlay);
    }
    if (!retired.length) return;
    const cache = client.getMutationCache();
    for (const attempt of cache.findAll({
      mutationKey: ['attention-request-response'],
    })) {
      const key = attempt.meta?.inboxRequestInstanceKey;
      if (
        attempt.state.status === 'success' &&
        typeof key === 'string' &&
        retired.includes(key) &&
        attempt.meta?.inboxAuthorityKey === authority &&
        attempt.meta?.inboxApiBase === base
      )
        cache.remove(attempt);
    }
  });
}
