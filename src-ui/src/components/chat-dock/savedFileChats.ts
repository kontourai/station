import type { ConversationListItem } from '@kontourai/station-sdk';
import type { HomeWorkItem } from '../../views/home/home-view-model';

/**
 * Chats Station keeps as files (agents reached over the API, and chats from
 * before the event store). They have no Session, so the lists built from
 * Sessions never held them. Here each is a finished row with its own date:
 * never unread, never waiting for anyone, and opened in a reader. A fork
 * nobody has written in yet is a file as well; that one opens as a chat and
 * goes on, and once it does its Session's row takes over.
 *
 * The namespaced id is the whole record of what the row is, as for a remote
 * row, so no field is added to what other surfaces see of a work item. It
 * carries no `conversationId`: settling is a Session's, so Mark done here is
 * this device's own.
 */
const PREFIX = 'file-chat:';

export function savedFileChatId(
  chat: Pick<ConversationListItem, 'agentSlug' | 'id' | 'forkProvenance'>,
): string {
  return `${PREFIX}${JSON.stringify([
    chat.agentSlug,
    chat.id,
    chat.forkProvenance?.forkedFrom ? 'fork' : 'file',
  ])}`;
}

/** The agent and chat behind a saved file chat's row; undefined for others. */
export function savedFileChatOf(
  item: Pick<HomeWorkItem, 'id'>,
): { agentSlug: string; conversationId: string; isFork: boolean } | undefined {
  if (!item.id.startsWith(PREFIX)) return undefined;
  const [agentSlug, conversationId, kind] = JSON.parse(
    item.id.slice(PREFIX.length),
  ) as [string, string, 'fork' | 'file'];
  return { agentSlug, conversationId, isFork: kind === 'fork' };
}
