import type {
  ApprovalAttentionItem,
  ReviewPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { ExactRequestInline } from './ExactRequestInline';
import { InboxOpenChat } from './InboxOpenChat';
import type { ExactRequestDecision } from './RequestInspectionDialog';

export function InboxApprovalDecision({
  item,
  onOpen,
  onDecisionConfirmed,
}: {
  item: ApprovalAttentionItem | ReviewPendingAttentionItem;
  onOpen?: () => void;
  onDecisionConfirmed?: (decision: ExactRequestDecision) => void;
}) {
  if (
    item.requestReference &&
    (item.kind === 'approval' || item.environmentKind !== 'peer')
  ) {
    return (
      <ExactRequestInline
        reference={item.requestReference}
        instanceKey={requestInstanceKey(item)}
        openHref={item.openHref}
        onOpen={onOpen}
        onConfirmed={onDecisionConfirmed}
      />
    );
  }
  return <InboxOpenChat href={item.openHref} onOpen={onOpen} />;
}
