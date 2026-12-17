import type { ChatMessage, ChatSession } from '../../types';
import { type ForkTurnSource, forkTurnSource } from '../chat/fork-turn-source';

/** Shown where a side chat is offered while the chat has nothing to fork. */
export const SIDE_CHAT_NEEDS_REPLY = 'No finished reply yet';
/** Said when a side chat is asked of a side chat: one is not asked of another. */
export const SIDE_CHAT_NESTED = 'Already a side chat';
/** Said when a side chat cannot be made from the chat on screen. */
export const SIDE_CHAT_NOT_HERE = 'Not available in this chat';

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
 * Whether the composer menu offers **Open a side chat**, and if it does,
 * whether it can run now. This is the one place that decides, and the menu row
 * is the only thing that offers a side chat.
 *
 * It is offered when the preview is on, the chat is one a person can fork
 * (`canFork`: a chat of this Station that the person may change, the rule the
 * menu's other conversation actions use) and the Station has answered that the
 * chat is not itself a side chat (`relation`: its own point read's answer; while
 * that is `unknown`, nothing is offered). It is shown but disabled, saying why,
 * while the chat has nothing to fork from.
 */
export function sideChatMenuRow(input: {
  previewOn: boolean;
  canFork: boolean;
  /** What the chat's own point read says it is: see `useSideChatRelation`. */
  relation: 'none' | 'unknown' | 'side-chat';
  conversationId: string | undefined;
  hasFinishedReply: boolean;
  /** #5869: why this chat's Station refuses a side chat (an automation chat). */
  heldReason?: string;
}): { offered: false } | { offered: true; disabledReason?: string } {
  if (!input.previewOn || !input.canFork || input.relation !== 'none')
    return { offered: false };
  if (input.heldReason)
    return { offered: true, disabledReason: input.heldReason };
  return !input.conversationId || !input.hasFinishedReply
    ? { offered: true, disabledReason: SIDE_CHAT_NEEDS_REPLY }
    : { offered: true };
}
