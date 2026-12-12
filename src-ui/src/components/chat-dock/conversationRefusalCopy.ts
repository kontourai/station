import {
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_MESSAGE,
} from '@kontourai/station-contracts/automation';
import {
  CONVERSATION_FORK_REFUSAL_CODES,
  CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE,
  CONVERSATION_HANDOFF_REFUSAL_CODES,
} from '@kontourai/station-contracts/orchestration';
import { userFacingErrorMessage } from '../../utils/errorText';

/**
 * What to tell the person when Station refuses to carry a conversation to an
 * Agent: Fork from here and Continue with another agent share these words.
 * Keyed by the refusal's machine code, never its server text; any other
 * failure reads as `userFacingErrorMessage` says.
 */
const REFUSAL_COPY: Readonly<Record<string, string>> = {
  [CONVERSATION_FORK_REFUSAL_CODES.historyUnavailable]:
    'Station couldn’t read this chat’s history. Try again.',
  [CONVERSATION_FORK_REFUSAL_CODES.historyTooLarge]:
    'This chat is too long to fork. Start a new chat and reference this one instead.',
  [CONVERSATION_FORK_REFUSAL_CODES.turnIncomplete]:
    'This answer didn’t finish, so it can’t be forked. Fork from a completed answer.',
  [CONVERSATION_FORK_REFUSAL_CODES.sourceAgentMismatch]:
    'Station couldn’t match this answer to the agent that wrote it. Reopen the chat and try again.',
  [CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable]:
    'That agent isn’t available for this chat’s project. Choose another.',
  [CONVERSATION_FORK_REFUSAL_CODES.sourceNotFound]:
    'This chat is no longer available.',
  [CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict]:
    'This fork request is out of date. Close this and fork again.',
  [CONVERSATION_FORK_REFUSAL_CODES.callerUnresolved]:
    'Station couldn’t confirm who is asking. Reconnect, then try again.',
  [CONVERSATION_FORK_REFUSAL_CODES.sideChatOfSideChat]:
    'A side chat can’t have a side chat of its own. Go back to the chat it came from.',
  [CONVERSATION_FORK_REFUSAL_CODES.sideChatLimit]:
    'This chat has as many side chats as it can hold. Start a new chat instead.',
  [CONVERSATION_FORK_REFUSAL_CODES.sideChatOtherProject]:
    'A side chat stays in its chat’s Project. Fork the chat to take it elsewhere.',
  [CONVERSATION_FORK_REFUSAL_CODES.automationHeld]:
    AUTOMATION_CHAT_HELD_MESSAGE,
  // #5869: the code every other refusal of a held chat carries (handoff,
  // share, Add to Task), in the same words.
  [AUTOMATION_CHAT_HELD_CODE]: AUTOMATION_CHAT_HELD_MESSAGE,
  [CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE]:
    'The current agent is still working. Wait for it to finish, then try again.',
  [CONVERSATION_HANDOFF_REFUSAL_CODES.idempotencyConflict]:
    'This switch request is out of date. Close this and switch again.',
  [CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget]:
    'An earlier agent switch hasn’t started yet. Wait for it, or check the chat, then try again.',
  [CONVERSATION_HANDOFF_REFUSAL_CODES.sessionChanged]:
    'This chat moved on since you chose. Review the agent change, then send again.',
  [CONVERSATION_HANDOFF_REFUSAL_CODES.contextChangePending]:
    'Finish the pending context reset before switching agents.',
};

export function conversationRefusalMessage(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  const copy = typeof code === 'string' ? REFUSAL_COPY[code] : undefined;
  if (copy) return copy;
  return error instanceof Error ? userFacingErrorMessage(error) : String(error);
}
