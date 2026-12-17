import type { ChatAttachmentInput } from '../query-domains/chatRuntimeTypes';

/**
 * The request body of `POST /api/agents/:slug/chat`. Kept out of the
 * streaming domain so the ambient-base `streamMessage` helper can build the
 * same body without importing the query layer.
 */
export function buildConversationTurnInput(
  content: string,
  attachments?: ChatAttachmentInput[],
  clientTurnId?: string,
) {
  if (
    clientTurnId === undefined &&
    (!attachments || attachments.length === 0)
  ) {
    return content;
  }

  const parts: Array<{
    type: string;
    text?: string;
    url?: string;
    mediaType?: string;
  }> = [];

  if (content) {
    parts.push({ type: 'text', text: content });
  }

  for (const attachment of attachments ?? []) {
    parts.push({
      type: 'file',
      url: attachment.data,
      mediaType: attachment.type,
    });
  }

  return [
    {
      id: `msg-${clientTurnId ?? Date.now()}`,
      role: 'user',
      parts,
    },
  ];
}

export function buildConversationTurnPayload(input: {
  conversationId?: string;
  content: string;
  title?: string;
  model?: string;
  attachments?: ChatAttachmentInput[];
  projectSlug?: string;
  chatOptions?: Record<string, unknown>;
  clientTurnId?: string;
  /**
   * Ambient, model-facing context (timezone, geolocation, …) delivered
   * out-of-band (#685). The server composes it into the model input only;
   * the persisted user turn stays `content`.
   */
  ambientContext?: string;
}) {
  return {
    input: buildConversationTurnInput(
      input.content,
      input.attachments,
      input.clientTurnId,
    ),
    ...(input.ambientContext ? { ambientContext: input.ambientContext } : {}),
    options: {
      ...(input.chatOptions ?? {}),
      ...(input.clientTurnId === undefined
        ? {}
        : { clientTurnId: input.clientTurnId }),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(input.model ? { model: input.model } : {}),
    },
    ...(input.projectSlug ? { projectSlug: input.projectSlug } : {}),
  };
}
