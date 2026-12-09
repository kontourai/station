import type { ApprovalAttentionItem } from '@kontourai/station-contracts/attention';
import { ExactRequestInline } from './ExactRequestInline';
import { InboxOpenChat } from './InboxOpenChat';

export function InboxApprovalDecision({
  item,
  onOpen,
}: {
  item: ApprovalAttentionItem;
  onOpen?: () => void;
}) {
  if (item.requestReference) {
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
