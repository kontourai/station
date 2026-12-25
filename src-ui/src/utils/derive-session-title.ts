import {
  isLowContentPrompt,
  stationPromptName,
} from '@kontourai/station-contracts/conversation-title';
import type { ChatUIState } from '../contexts/active-chats-state';
import { displayTitleFromPrompt } from './display-title';

/**
 * A chat's title (#4266): the server's durable title or a rename, when it
 * names something; otherwise the first user message that does, but only from
 * a transcript known to start at the conversation's beginning. An
 * orchestration session's local messages are the bounded event window or
 * this connection's streaming shell, which can start mid-conversation (a
 * reopened chat's first loaded message was "Continue"), so they never title
 * it: the dock header and Home fall back to the server's `displayTitle` for
 * a chat still called "New chat". A low-content prompt keeps the previous
 * title, and for an orchestration chat a low-content title reads as untitled
 * so the server's title can take its place.
 *
 * A chat with no conversation yet is the exception: its first send has not
 * been answered, so every local message is this client's own and the first
 * one is the conversation's beginning. The engine's `session.started` reaches
 * the chat before that answer does, and the title read "New chat" under the
 * sent message until the answer (or the server's title) arrived.
 */
export function deriveSessionTitle(
  chatState: Pick<
    ChatUIState,
    'title' | 'orchestrationSessionStarted' | 'conversationId'
  >,
  conversationMeta: { title?: string } | undefined,
  messages: readonly { role?: string; content?: unknown }[],
): string {
  const storedTitle = conversationMeta?.title || chatState.title;
  // A legacy Automation chat's stored title is Station's run preamble; it
  // reads as the automation it names.
  const savedTitle = stationPromptName(storedTitle) ?? storedTitle;
  if (
    savedTitle &&
    savedTitle !== 'New chat' &&
    !isLowContentPrompt(savedTitle)
  )
    return savedTitle;
  if (!chatState.orchestrationSessionStarted || !chatState.conversationId) {
    for (const message of messages) {
      if (message.role !== 'user' || typeof message.content !== 'string')
        continue;
      const title = displayTitleFromPrompt(message.content);
      if (title && !isLowContentPrompt(title)) return title;
    }
    return savedTitle || 'New chat';
  }
  // An orchestration chat holding only a low-content title (one persisted
  // before #4266, or the server's for a conversation that has said nothing
  // else yet) reads as untitled, so the dock header substitutes the server's
  // `displayTitle` for it (ChatDock's "New chat" fallback) and Home merges
  // in the execution's title. The live issue: the header read "Continue"
  // while the conversation's root prompt named it.
  return 'New chat';
}
