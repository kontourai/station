import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import { envelopeError } from './api-error-message';
import { readConversationEnvelope } from './conversation-envelope';
import { parseConversationOpenResolution } from './conversation-open-parser';
import { type ClientRequestOptions, getJson } from './http';

/** Resolve the current execution without hydrating the transcript. A refusal is never a writable chat. */
export async function resolveChatOpen(
  apiBase: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<ConversationOpenResolution | null> {
  const response = await getJson(
    `${apiBase}/api/conversations/${encodeURIComponent(conversationId)}/open`,
    opts,
  );
  const result =
    await readConversationEnvelope<ConversationOpenResolution>(response);
  if (response.status === 404 && result.success === false) return null;
  if (
    !response.ok ||
    !result.success ||
    !parseConversationOpenResolution(result.data) ||
    result.data.conversation.id !== conversationId
  )
    throw envelopeError(response, result, 'Could not resolve chat');
  return result.data;
}
