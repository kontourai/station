import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';

/**
 * Side chats (#5865, the `side-chats` Feature Preview): a fork recorded with
 * `relation: 'side-chat'` is a question asked beside its source conversation.
 * Every list reads the same recorded fact, the inventory row's fork
 * provenance, so the relation is the same on every device.
 */
type ForkedRow = Pick<ConversationListItem, 'id' | 'forkProvenance'>;

/** The conversation `row` is a side chat of, when the server recorded one. */
export function sideChatParentId(
  row: Pick<ConversationListItem, 'forkProvenance'> | undefined,
): string | undefined {
  const forkedFrom = row?.forkProvenance?.forkedFrom;
  return forkedFrom?.relation === 'side-chat'
    ? forkedFrom.sourceConversationId
    : undefined;
}

/**
 * `rows` without the side chats whose parent is also in `rows`: those are
 * listed under that parent. A side chat whose parent is not in the list (not
 * loaded yet, or gone) keeps its own row, so it is never unreachable.
 */
export function withoutListedSideChats<T extends ForkedRow>(
  rows: readonly T[],
): T[] {
  const ids = new Set(rows.map((row) => row.id));
  return rows.filter((row) => {
    const parentId = sideChatParentId(row);
    return parentId === undefined || !ids.has(parentId);
  });
}

/**
 * The chat and authority a side chat was asked from, taken at submission. The
 * action checks it again when it runs: if that chat is no longer the one on
 * screen, nothing is created and both drafts stay as they were.
 */
export interface SideChatOrigin {
  /** The chat the line was submitted in. */
  chatId: string;
  /** The Station the chat belonged to when the line was submitted. */
  apiBase: string;
  /** The line as submitted; the chat's draft is released only if it still is. */
  line?: string;
  /** The request authority of that chat's Station, read at submission. */
  authority?: ApiRequestScope & { isCurrent(): boolean };
}
