import type {
  ApprovalAttentionItem,
  ReviewPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import {
  ExactRequestConfirmation,
  ExactRequestInline,
} from './ExactRequestInline';
import { InboxOpenChat } from './InboxOpenChat';
import type { ExactRequestDecision } from './RequestInspectionDialog';

export function InboxApprovalDecision({
  item,
  onOpen,
  confirmedDecision,
  onDecisionConfirmed,
}: {
  item: ApprovalAttentionItem | ReviewPendingAttentionItem;
  onOpen?: () => void;
  confirmedDecision?: ExactRequestDecision;
  onDecisionConfirmed?: (decision: ExactRequestDecision) => void;
}) {
  if (confirmedDecision) {
    return (
      <div className="exact-request">
        <ExactRequestConfirmation
          decision={confirmedDecision}
          openLink={<InboxOpenChat href={item.openHref} onOpen={onOpen} />}
        />
      </div>
    );
  }
  if (
    item.requestReference &&
    (item.kind === 'approval' || item.environmentKind !== 'peer')
  ) {
    return (
      <ExactRequestInline
        reference={item.requestReference}
        openHref={item.openHref}
        onOpen={onOpen}
        onConfirmed={onDecisionConfirmed}
      />
    );
  }
  return <InboxOpenChat href={item.openHref} onOpen={onOpen} />;
}
