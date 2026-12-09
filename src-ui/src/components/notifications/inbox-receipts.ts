import type {
  AttentionItem,
  AttentionSourceUnavailable,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';

type Receipt = {
  label: string;
  reviewProject?: string;
  attentionReadAt?: number;
};
const scopes = new WeakMap<
  object,
  { key: string; overlay: ReturnType<typeof createOverlay> }
>();
export const emptyReceipts: ReadonlyMap<string, Receipt> = new Map();
export const noReceiptSubscription = () => () => {};

function createOverlay() {
  let receipts = emptyReceipts;
  const listeners = new Set<() => void>();
  function publish(next: ReadonlyMap<string, Receipt>) {
    receipts = next;
    for (const listener of listeners) listener();
  }
  return {
    snapshot: () => receipts,
    receiptFor: (key: string) => receipts.get(key)?.label,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    record(
      key: string,
      label: string,
      item?: AttentionItem,
      attentionReadAt?: number,
    ) {
      publish(
        new Map(receipts).set(key, {
          label,
          attentionReadAt,
          ...(item?.kind === 'gate-review'
            ? { reviewProject: item.source.projectSlug }
            : {}),
        }),
      );
    },
    retireAbsent(
      items: readonly AttentionItem[],
      gaps: readonly AttentionSourceUnavailable[],
      readAt?: number,
    ) {
      if (!receipts.size) return [];
      const present = new Set(items.map(requestInstanceKey));
      const next = new Map(receipts);
      const retired: string[] = [];
      for (const [key, receipt] of receipts) {
        if (
          present.has(key) ||
          (readAt !== undefined && receipt.attentionReadAt === readAt)
        )
          continue;
        if (
          receipt.reviewProject &&
          gaps.some(
            (gap) =>
              gap.source === 'gate-reviews' &&
              (!gap.projectSlug || gap.projectSlug === receipt.reviewProject),
          )
        )
          continue;
        next.delete(key);
        retired.push(key);
      }
      if (retired.length) publish(next);
      return retired;
    },
  };
}

export function scopedInboxReceipts(
  client: object,
  apiBase: string,
  authorityKey: string,
) {
  const key = JSON.stringify([apiBase, authorityKey]);
  const current = scopes.get(client);
  if (current?.key === key) return current.overlay;
  const overlay = createOverlay();
  scopes.set(client, { key, overlay });
  return overlay;
}

export function clearInboxReceipts(client: object) {
  scopes.delete(client);
}
