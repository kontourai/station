import type { ChatMessage, ChatSession } from '../../types';
import { isSessionExecutionActive } from '../../utils/execution';
import {
  appendComposerSessionReference,
  sessionReferenceBlockReason,
} from '../chat/composer-mentions';
import { type ForkTurnSource, forkTurnSource } from '../chat/fork-turn-source';
import type { ForkFollowUp } from './useConversationBoundaryDialogs';

/** Shown where a side chat is offered while the chat has nothing to fork. */
export const SIDE_CHAT_NEEDS_REPLY = 'No finished reply yet';
/** Shown on Add to chat while nothing was asked in the side chat. */
export const SIDE_CHAT_ASK_FIRST = 'Ask something first';

/**
 * The completed turn a side chat starts from: the newest answer the chat
 * holds that a fork may keep. A turn still running is not one, so a side chat
 * never sees it; `null` when no reply has finished yet.
 */
export function latestSideChatSource(
  chat: Pick<ChatSession, 'id' | 'agentSlug' | 'conversationId'> & {
    messages: readonly ChatMessage[];
  },
): ForkTurnSource | null {
  for (let index = chat.messages.length - 1; index >= 0; index -= 1) {
    const message = chat.messages[index];
    if (message?.role !== 'assistant') continue;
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
 * What the opened side chat does with the question, on the path Regenerate
 * and Edit and resend use: a question is sent, and none leaves the composer
 * empty for the person to type one.
 */
export function sideChatFollowUp(question: string): ForkFollowUp {
  const text = question.trim();
  return { mode: text ? 'regenerate' : 'edit', text, attachments: [] };
}

/**
 * A side chat nobody sent a message in: it holds only the copied history,
 * and no Session or waiting message of its own. Closing one discards it.
 * Station decides for itself whether the discard is allowed; this only
 * decides whether to ask.
 */
export function isUnsentSideChat(chat: ChatSession): boolean {
  if (chat.orchestrationSessionStarted || isSessionExecutionActive(chat))
    return false;
  if (chat.queuedMessages?.length || chat.unsentMessages?.length) return false;
  const open = chat.conversationOpenState;
  return open === undefined || open.status === 'fork-ready';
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
  return {
    draft: appendComposerSessionReference(parentDraft, {
      label: sideChat.title || 'Side chat',
      conversationId: sideChat.conversationId,
      projectSlug: sideChat.projectSlug,
      authority: input.authority as string,
    }),
  };
}
