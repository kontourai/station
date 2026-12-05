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
 * Where a side chat starts: the chat's newest finished reply. `turnId` is the
 * empty string when the chat's engine records no turn identities (a stored
 * conversation, as on the built-in engine): Station then picks the latest
 * completed turn itself, which is what the fork route does when no branch
 * point is named.
 */
export type SideChatSource = ForkTurnSource;

/**
 * The newest reply a side chat may start from, or `null` when the chat has
 * no finished reply yet. A reply still being written is not one, so a side
 * chat never sees it. This mirrors the fork route's own choice: a reply with
 * a turn identity must be marked complete, and one without (a stored
 * conversation) counts unless it is marked incomplete.
 */
export function latestSideChatSource(
  chat: Pick<ChatSession, 'id' | 'agentSlug' | 'conversationId'> & {
    messages: readonly ChatMessage[];
  },
): SideChatSource | null {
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
