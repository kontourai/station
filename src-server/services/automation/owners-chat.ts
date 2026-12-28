import type { AutomationRuleChatRefusal } from '@kontourai/station-contracts/automation';
import { readOperatorOwner } from '../identity/operator-owner.js';
import type { EventStore } from '../orchestration/event-store.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';

export type ChatOwnerPorts = Pick<
  OrchestrationService,
  'currentConversationSessionId' | 'sessionRecordedOwnerId'
>;

/**
 * Whether a chat is the Station owner's own: the Session it runs in now, and
 * every earlier one that names an owner, as reading asks each of them
 * (`canUserReadConversation`). What is written here never goes on from words of
 * somebody else. An earlier Session that names nobody is passed over; reading
 * is stricter there.
 *
 * A chat and its Agent answer only their owner, and what a rule or a GitHub
 * watch writes into one acts for the Station's owner. So this asks whose the
 * chat is, not whether the owner may change it: that rule lets them into chats
 * nobody has yet been named the owner of. A missing chat is nobody's. Throws
 * while Station cannot tell (`readOperatorOwner`), which is not a no.
 */
export function isOwnersChat(
  orchestration: ChatOwnerPorts,
  chats: Pick<EventStore, 'conversationSessions'>,
  conversationId: string,
): boolean {
  const current =
    orchestration.currentConversationSessionId(conversationId) ||
    conversationId;
  const owner = orchestration.sessionRecordedOwnerId(current);
  // A Session that is just starting has no owner on record for a moment.
  if (
    owner === undefined &&
    current !== conversationId &&
    orchestration.sessionRecordedOwnerId(conversationId) !== undefined
  )
    throw new Error('The chat’s new Session names no owner yet.');
  if (owner === undefined) return false;
  let unknown: unknown;
  const sessions = new Set([
    current,
    // A chat is named after its first Session.
    conversationId,
    ...chats
      .conversationSessions(conversationId)
      .map(({ sessionId }) => sessionId),
  ]);
  for (const sessionId of sessions) {
    const recorded = orchestration.sessionRecordedOwnerId(sessionId);
    if (recorded === undefined) continue;
    try {
      if (!readOperatorOwner(recorded)) return false;
    } catch (error) {
      // A no in another Session still counts.
      unknown ??= error;
    }
  }
  if (unknown !== undefined) throw unknown;
  return true;
}

/**
 * Why a rule may not write into the chat it names, or undefined when it may.
 * Asked when the rule is made, changed, allowed and listed, and again at each
 * run before anything is written there. `chat-unknown` ends nothing.
 */
export function ruleChatRefusal(
  ports: {
    orchestration: ChatOwnerPorts;
    eventStore: Pick<
      EventStore,
      'conversationForSession' | 'conversationSessions'
    >;
  },
  threadId: string,
): AutomationRuleChatRefusal | undefined {
  try {
    const lineage = ports.eventStore.conversationForSession(threadId);
    if (!lineage) return 'chat-missing';
    return isOwnersChat(
      ports.orchestration,
      ports.eventStore,
      lineage.conversationId,
    )
      ? undefined
      : 'chat-not-owners';
  } catch {
    return 'chat-unknown';
  }
}

/** What a person reads who makes, changes or allows such a rule. */
export const RULE_CHAT_REFUSAL_COPY: Readonly<
  Record<AutomationRuleChatRefusal, string>
> = {
  'chat-missing': 'This chat no longer exists. Choose another one.',
  'chat-not-owners':
    'This chat is not yours. A rule can only write in your own chats.',
  'chat-unknown':
    'Station cannot tell right now whose chat this is, so nothing was changed. Try again.',
};
