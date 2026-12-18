/**
 * Conversation references: the link the chat composer writes for a
 * referenced conversation, and the server's reader for it. Kept apart from
 * `surface-deep-link` so the UI entry, which loads that module at startup,
 * does not carry the server-side parser. The URL matches
 * `surfaceDeepLink({ surfaceId: 'chat', sessionId })` (its test pins that).
 */

/**
 * The URL a message carries for a conversation a person referenced
 * (`[label](<url>)`, written by the chat composer): the Chat deep link,
 * `/?surface=chat&session=<encodeURIComponent(id)>`. The server's
 * `read_conversation` reference rule recognises exactly the links
 * {@link parseConversationReferenceIds} reads, so the composer and that rule
 * share this one spelling.
 */
export function conversationReferenceUrl(conversationId: string): string {
  return `/?surface=chat&session=${encodeURIComponent(conversationId)}`;
}

/** Before chats moved to the Chat surface, references were written as `/activity?session=<id>`. */
const LEGACY_CONVERSATION_REFERENCE_URL_PREFIX = '/activity?session=';

/**
 * The Markdown link targets (`](<url>)`) that reference `conversationId`:
 * the current form first, then the legacy `/activity` form messages sent
 * before the move still carry. A substring prefilter for stored prompts;
 * {@link parseConversationReferenceIds} is the exact match.
 */
export function conversationReferenceLinkTargets(
  conversationId: string,
): string[] {
  return [
    `](${conversationReferenceUrl(conversationId)})`,
    `](${LEGACY_CONVERSATION_REFERENCE_URL_PREFIX}${encodeURIComponent(conversationId)})`,
  ];
}

const CONVERSATION_REFERENCE_LINK =
  /\]\((?:\/\?surface=chat&session=|\/activity\?session=)([^)\s]+)\)/gu;

/**
 * The conversation ids a message references, decoded, in the current
 * ({@link conversationReferenceUrl}) or legacy `/activity?session=` form. An
 * undecodable target is skipped; a bare URL or a longer id sharing a prefix
 * is not a reference.
 */
export function parseConversationReferenceIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(CONVERSATION_REFERENCE_LINK)) {
    try {
      ids.push(decodeURIComponent(match[1] ?? ''));
    } catch {
      // Not a link the composer wrote.
    }
  }
  return ids.filter((id) => id.length > 0);
}
