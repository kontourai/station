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

function unavailableSourcesNotice(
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
  filtered = false,
  focusedApprovalId,
  focusedPairingRequestId,
  focusedToolRequestId,
  unavailableSources = [],
  onMarkDone,
}: {
  items: AttentionItem[];
  pendingTotal: number;
  pendingVisible: number;
  filtered?: boolean;
  focusedApprovalId?: string;
  focusedPairingRequestId?: string;
  focusedToolRequestId?: string;
  /**
   * #2064 review (c): sources this read could not fully cover. Rendered
   * whether or not there are items — a partial read under a populated list is
   * the same absence-as-success failure, one level down, and the empty state
   * below would otherwise say "Nothing needs you" on evidence it
   * does not have.
   */
  unavailableSources?: readonly AttentionSourceUnavailable[];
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
      <UnavailableAttentionSources sources={unavailableSources} />
      {items.length === 0 ? (
        <Empty
          variant="compact"
          label={filtered ? 'No matching attention' : 'Nothing needs you'}
          description={
            filtered
              ? 'Try changing or clearing the history filters.'
              : 'Approvals and questions land here.'
          }
        />
      ) : (
        <div className="notifications-page__list">
          {items.map((item) => (
            <AttentionCard
              key={JSON.stringify([authority?.authorityKey, item.id])}
              item={item}
              context={contextFor.forAttention(item)}
              onMarkDone={onMarkDone}
              menuItems={
                snooze.enabled
                  ? snoozeMenuItems(
                      (until) => snooze.attention(item, until),
                      snooze.pending,
                    )
                  : []
              }
              focused={
                (item.kind === 'approval' &&
                  item.source.notificationId === focusedApprovalId) ||
                (item.kind === 'device-pairing' &&
                  item.source.requestId === focusedPairingRequestId) ||
                (item.kind === 'tool-request' &&
                  item.source.requestId === focusedToolRequestId)
              }
            />
          ))}
        </div>
      )}
    </PageSection>
  );
}
