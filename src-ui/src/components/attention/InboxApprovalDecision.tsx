import type {
  ApprovalAttentionItem,
  ReviewPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { ExactRequestInline } from './ExactRequestInline';
import { InboxOpenChat } from './InboxOpenChat';

export function InboxApprovalDecision({
  item,
  onOpen,
}: {
  item: ApprovalAttentionItem | ReviewPendingAttentionItem;
  onOpen?: () => void;
}) {
  if (
    item.requestReference &&
    (item.kind === 'approval' || item.environmentKind !== 'peer')
  ) {
    return (
      <ExactRequestInline
        reference={item.requestReference}
        openHref={item.openHref}
        onOpen={onOpen}
      />
    );
  }
  return <InboxOpenChat href={item.openHref} onOpen={onOpen} />;
}
