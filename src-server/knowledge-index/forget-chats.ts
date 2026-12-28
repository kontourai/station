import type { KnowledgeIndexProvider } from '@kontourai/station-contracts/knowledge-index';
import { CONVERSATION_ROOT_ID } from '../knowledge-store/adapters/conversation-store.js';

/**
 * Removes what the Knowledge index holds of chats: their words and titles.
 * `ids` are chats and their Sessions, since either can name a record. Every
 * place that deletes a chat for good calls this, after the chat's own rows are
 * gone; also with "Past conversations in Knowledge" switched off, because an
 * earlier index stays on disk.
 *
 * Throws while the words can still be in the file, because something else is
 * using it. Ask again then: it is safe to repeat.
 */
export async function forgetChatsInIndex(
  index: Pick<KnowledgeIndexProvider, 'removeByRecord'>,
  ids: readonly string[],
): Promise<void> {
  if (!ids.length) return;
  if (!(await index.removeByRecord(CONVERSATION_ROOT_ID, [...ids])))
    throw new Error('The Knowledge index is in use; try again later.');
}
