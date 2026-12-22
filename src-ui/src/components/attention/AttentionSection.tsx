import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type {
  AttentionItem,
  AttentionSourceUnavailable,
} from '@kontourai/station-sdk';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { attentionCountLabel } from '../../utils/attention';
import { useInboxContext } from '../notifications/inboxContext';
import { snoozeMenuItems, useInboxSnooze } from '../notifications/snooze';
import { PageSection } from '../PageSection';
import { Empty } from '../state';
import { AttentionCard } from './AttentionCard';

export function unavailableSourcesNotice(
  sources: readonly AttentionSourceUnavailable[],
): string {
  const detail = sources
    .map((entry) =>
      entry.projectSlug
        ? `${entry.projectSlug} (${entry.reason})`
        : entry.reason,
    )
    .join(', ');
  return `Some work needing you could not be read, so this list may be incomplete: ${detail}.`;
}

export function UnavailableAttentionSources({
  sources,
}: {
  sources: readonly AttentionSourceUnavailable[];
}) {
  return sources.length ? (
    <p className="inbox-source-notice" role="alert">
      {unavailableSourcesNotice(sources)}
    </p>
  ) : null;
}

export function AttentionSection({
  items,
  pendingTotal,
  pendingVisible,
  pendingPairingCount,
  filtered = false,
  focusedInstanceKey,
  onMarkDone,
  receiptFor,
}: {
  items: AttentionItem[];
  pendingTotal: number;
  pendingVisible: number;
  pendingPairingCount?: number;
  filtered?: boolean;
  focusedInstanceKey?: string;
  receiptFor?: (item: AttentionItem) => string | undefined;
  /** The page's Mark done, held behind an Undo (see `AttentionCard`). */
  onMarkDone?: (item: AttentionItem) => void;
}) {
  const contextFor = useInboxContext();
  const authority = useHostRequestAuthorityScope();
  const snooze = useInboxSnooze();
  const countLabel = attentionCountLabel({
    // This page narrows by its history filters; the tray narrows by
    // truncation. `attentionCountLabel` names the fact, not the mechanism.
    narrowed: filtered,
    pendingTotal,
    pendingVisible,
  });
  return (
    <PageSection
      region
      title={`Needs you${countLabel ? ` · ${countLabel}` : ''}`}
    >
      {items.length === 0 ? (
        <Empty
          variant="compact"
          label={filtered ? 'Nothing matches this filter' : 'Nothing needs you'}
          description={
            filtered ? undefined : 'Approvals and questions land here.'
          }
        />
      ) : (
        <div className="notifications-page__list">
          {items.map((item) => {
            const key = requestInstanceKey(item);
            const receipt = receiptFor?.(item);
            return (
              <AttentionCard
                key={JSON.stringify([authority?.authorityKey, key])}
                item={item}
                pendingPairingCount={pendingPairingCount}
                context={contextFor.forAttention(item)}
                onMarkDone={onMarkDone}
                menuItems={
                  snooze.enabled && !receipt
                    ? snoozeMenuItems(
                        (until) => snooze.attention(item, until),
                        snooze.pending,
                      )
                    : []
                }
                focused={key === focusedInstanceKey}
                confirmedDecision={receipt}
              />
            );
          })}
        </div>
      )}
    </PageSection>
  );
}
