import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { useEffect, useMemo, useState } from 'react';
import { linkedRequest } from '../../components/notifications/inbox-lists';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';

type Inbox = Pick<
  AttentionInboxController,
  'items' | 'attentionComplete' | 'attentionQuery'
>;

/**
 * The request the address names. Its alert may have been dismissed: asked for
 * by name it shows all the same, because it still waits. `missing` is one
 * sentence for a request that is over. It comes only after a second read, as
 * the list may be older than the request, and never once the request was
 * there: whoever answers it on this page sees what became of it on its row.
 */
export function useLinkedRequest(inbox: Inbox, params: URLSearchParams) {
  const { attentionComplete: complete } = inbox;
  const { refetch } = inbox.attentionQuery;
  const link = linkedRequest(inbox.items, params);
  const { key } = link;
  const [seen, setSeen] = useState<{
    key: string;
    is: 'asked' | 'found' | 'dismissed' | 'gone';
  }>();
  const now = seen?.key === key ? seen?.is : undefined;
  const item = link.item;
  const dismissed = Boolean(item?.acknowledgedAt && !item.snoozedUntil);
  const shown = now === 'found' || now === 'dismissed';
  useEffect(() => {
    if (!key || !complete || shown) return;
    if (item) {
      setSeen({ key, is: dismissed ? 'dismissed' : 'found' });
      return;
    }
    if (now) return;
    setSeen({ key, is: 'asked' });
    void refetch().finally(() =>
      setSeen((last) =>
        last?.key === key && last.is === 'asked' ? { key, is: 'gone' } : last,
      ),
    );
  }, [key, complete, shown, item, dismissed, now, refetch]);

  // Dismissed here, it leaves like any other row.
  const revive = dismissed && now !== 'found' ? item : undefined;
  const items = useMemo(
    () =>
      revive
        ? inbox.items.map((other) =>
            other === revive ? { ...other, acknowledgedAt: undefined } : other,
          )
        : inbox.items,
    [inbox.items, revive],
  );
  return {
    items,
    /** The key of its row in "Needs you". */
    row:
      item && !item.snoozedUntil && (!dismissed || revive)
        ? `request:${requestInstanceKey(item)}`
        : undefined,
    snoozed: item?.snoozedUntil ? requestInstanceKey(item) : undefined,
    revived: Boolean(revive),
    missing: complete && !item && now === 'gone' ? link.missing : undefined,
  };
}
