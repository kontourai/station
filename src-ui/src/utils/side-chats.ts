import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';

/**
 * Side chats (#5865, the `side-chats` Feature Preview): a fork recorded with
 * `relation: 'side-chat'` is a side chat of its source conversation. Every
 * list reads the same recorded fact, the inventory row's fork provenance, so
 * the relation is the same on every device.
 */
/** The conversation `row` is a side chat of, when the server recorded one. */
export function sideChatParentId(
  row: Pick<ConversationListItem, 'forkProvenance'> | undefined,
): string | undefined {
  const forkedFrom = row?.forkProvenance?.forkedFrom;
  return forkedFrom?.relation === 'side-chat'
    ? forkedFrom.sourceConversationId
    : undefined;
}
