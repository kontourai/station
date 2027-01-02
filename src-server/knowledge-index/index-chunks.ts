import { CONVERSATION_ROOT_ID } from '../knowledge-store/adapters/conversation-store.js';
import { chunkKnowledgeText } from '../services/knowledge/knowledge-storage.js';

// Rebuild, automatic updates and the final excerpt check must agree. Split
// pasted chat lines without fragmenting single-line records like memory claims.
export function chunkIndexRecord(rootId: string, body: string): string[] {
  return chunkKnowledgeText(
    body,
    undefined,
    rootId === CONVERSATION_ROOT_ID ? 'conversation' : 'document',
  );
}
