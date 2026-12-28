import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { PluginLifecycleProposalAttentionItem } from '@kontourai/station-sdk';
import { useDismissPluginLifecycleProposalMutation } from '@kontourai/station-sdk';
import {
  publishInboxDecision,
  useRecordInboxDecision,
} from '../../hooks/useRecordInboxDecision';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';
import { describeStationFailure } from '../../utils/stationFailure';
import { NoticeAction } from '../notifications/NoticeAction';
import { PluginProposalSummary } from '../plugins/PluginProposalSummary';

/**
 * #2323 S5: an agent proposed installing, updating or removing a plugin.
 *
 * Nothing on this row decides the change. "Review and add…" (an install,
 * #5462) or "Open in Apps" (an update or removal) lands on the
 * ordinary flow — the install preview with its consent, or the update or
 * remove confirmation — and that is where the person decides. Dismiss closes
 * the proposal through `POST /api/plugin-proposals/:id/dismiss`, the one
 * resolution besides completing it.
 *
 * Loaded on demand from `AttentionCard`, so the proposal summary and its
 * formatting helpers stay off the first paint.
 */
export function PluginProposalAttentionActions({
  item,
  onOpen,
}: {
  item: PluginLifecycleProposalAttentionItem;
  onOpen?: () => void;
}) {
  const recordDecision = useRecordInboxDecision();
  const dismiss = useDismissPluginLifecycleProposalMutation();
  return (
    <>
      <div className="attention-item__detail">
        <PluginProposalSummary
          author={item.author}
          source={item.pluginSource}
          pluginName={item.pluginName}
          rationale={item.rationale}
          testId="attention-plugin-proposal"
        />
      </div>
      <div className="notice-actions">
        <a
          className="button notice-action notice-action--primary"
          href={item.openHref}
          onClick={(event) => {
            if (!isPlainLeftClick(event)) return;
            event.preventDefault();
            navigateToAttentionTarget(item.openHref);
            onOpen?.();
          }}
        >
          {item.proposalKind === 'install' ? 'Review and add…' : 'Open in Apps'}
        </a>
        <NoticeAction
          type="button"
          className="notice-action--ghost"
          disabled={dismiss.isPending}
          onClick={() => {
            const record = recordDecision(
              requestInstanceKey(item),
              'Dismissed.',
            );
            publishInboxDecision(
              dismiss.mutateAsync(item.source.proposalId),
              record,
            );
          }}
        >
          Dismiss
        </NoticeAction>
      </div>
      {dismiss.error != null ? (
        <p className="attention-error" role="alert">
          {describeStationFailure(dismiss.error).body}
        </p>
      ) : null}
    </>
  );
}
