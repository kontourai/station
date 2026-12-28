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
  chatLinked,
  gone,
  onOpen,
  onDecisionConfirmed,
}: {
  item: ApprovalAttentionItem | ReviewPendingAttentionItem;
  /** The chat's name above it leads there already. */
  chatLinked?: boolean;
  gone?: boolean;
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
        chatLinked={chatLinked}
        asksQuestion={item.asksQuestion}
        gone={gone}
        onOpen={onOpen}
        onConfirmed={onDecisionConfirmed}
      />
    );
  }
  return <InboxOpenChat href={item.openHref} onOpen={onOpen} />;
}
