import { MAX_DRAFT_LENGTH } from '../../contexts/chat-drafts-store';
import type { ChatMessage, ChatSession } from '../../types';
import {
  appendComposerSessionReference,
  sessionReferenceBlockReason,
} from '../chat/composer-mentions';
import { type ForkTurnSource, forkTurnSource } from '../chat/fork-turn-source';
import type { ForkFollowUp } from './useConversationBoundaryDialogs';

/** Shown where a side chat is offered while the chat has nothing to fork. */
export const SIDE_CHAT_NEEDS_REPLY = 'No finished reply yet';
/** Shown on Add to chat while the side chat's parent has no open tab. */
export const SIDE_CHAT_OPEN_PARENT = 'Open the parent chat first';
/** Said when the parent's draft has no room for the reference. */
export const SIDE_CHAT_DRAFT_FULL = 'No room in the draft';
/** Shown in the composer a side chat is opening from. */
export const SIDE_CHAT_OPENING = 'Opening the side chat…';
/**
 * Shown where a side chat is offered while the composer holds files or quotes.
 * The side chat's first message is the question alone, so nothing attached
 * would travel with it; the person removes them or sends them in this chat.
 */
export const SIDE_CHAT_REMOVE_ATTACHMENTS = 'Remove attachments first';
/** Said when the chat a side chat was asked from is no longer on screen. */
export const SIDE_CHAT_SWITCHED = 'You switched chats';

/** Whether the composer holds files (staged or not) or quotes. */
export function composerHoldsAttachments(
  chat: Pick<ChatSession, 'attachments'> & {
    attachmentStages?: readonly unknown[];
  },
  quoteCount: number,
): boolean {
  return Boolean(
    chat.attachments?.length || chat.attachmentStages?.length || quoteCount > 0,
  );
}

/**
 * The newest reply a side chat may start from, or `null` when the chat has
 * no finished reply yet. A reply still being written is not one, so a side
 * chat never sees it. This mirrors the fork route's own choice: a reply with
 * a turn identity must be marked complete, and one without (a stored
 * conversation) counts unless it is marked incomplete.
 *
 * `turnId` is the empty string when the chat's engine records no turn
 * identities (a stored conversation, as on the built-in engine): Station then
 * picks the latest completed turn itself, which is what the fork route does
 * when no branch point is named.
 */
export function latestSideChatSource(
  chat: Pick<ChatSession, 'id' | 'agentSlug' | 'conversationId'> & {
    messages: readonly ChatMessage[];
  },
): ForkTurnSource | null {
  for (let index = chat.messages.length - 1; index >= 0; index -= 1) {
    const message = chat.messages[index];
    if (message?.role !== 'assistant' || message.ephemeral) continue;
    if (message.turnId === undefined) {
      if (message.answerEligible === false) continue;
      return {
        turnId: '',
        agentSlug: message.agentSlug ?? chat.agentSlug,
        sessionId: message.sessionId,
        model: message.model,
      };
    }
    // The same row rule the answer's own Fork action applies.
    const source = forkTurnSource(
      message,
      (message.sessionId && message.sessionId === chat.id) ||
        chat.conversationId === undefined
        ? { agentSlug: chat.agentSlug }
        : undefined,
    );
    if (source) return source;
  }
  return null;
}

/**
 * What the opened side chat does with its question, on the path Regenerate
 * and Edit and resend use: the question is sent. `from` is the chat and line
 * it was typed in, which leaves that chat's draft once the side chat holds it.
 */
export function sideChatFollowUp(
  question: string,
  from?: { chatId: string; line: string },
): ForkFollowUp {
  return {
    mode: 'regenerate',
    text: question.trim(),
    attachments: [],
    ...(from ? { releaseDraftOf: from } : {}),
  };
}

/**
 * The parent chat's draft with a reference to its side chat appended: the
 * same reference the picker and a dragged row write, under the same limits.
 */
export function parentDraftWithSideChat(input: {
  parentDraft: string;
  parentConversationId: string;
  sideChat: { conversationId: string; title: string; projectSlug?: string };
  authority: string | null | undefined;
  isCurrent: (() => boolean) | undefined;
}): { draft: string } | { refused: string } {
  const { parentDraft, sideChat } = input;
  const refused = sessionReferenceBlockReason({
    value: parentDraft,
    conversationId: sideChat.conversationId,
    activeConversationId: input.parentConversationId,
    authority: input.authority,
    isCurrent: input.isCurrent,
  });
  if (refused) return { refused };
  const draft = appendComposerSessionReference(parentDraft, {
    label: sideChat.title || 'Side chat',
    conversationId: sideChat.conversationId,
    projectSlug: sideChat.projectSlug,
    authority: input.authority as string,
  });
  // A saved draft cuts what is past its limit, which would cut the reference
  // and show it only until a reload: so a draft that cannot hold it keeps
  // what it has.
  if (draft.length > MAX_DRAFT_LENGTH) return { refused: SIDE_CHAT_DRAFT_FULL };
  return { draft };
}
