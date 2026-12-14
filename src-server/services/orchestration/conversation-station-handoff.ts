import { CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE } from '@kontourai/station-contracts/orchestration';
import {
  foldedSessionLifecycleState,
  isSessionLifecycleStateAtRest,
} from '@kontourai/station-contracts/session-lifecycle';
import type { ConversationLineage } from './conversation-lineage.js';
import type { EventStore } from './event-store.js';
import type { SessionReadScope } from './orchestration-service.js';

function busy(): never {
  throw Object.assign(new Error('Wait for this chat to finish, then retry.'), {
    code: CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE,
  });
}

/**
 * A paired Station receives an independent text copy. Recheck its source
 * after all awaited reads and immediately before sending the import. A turn
 * that starts and finishes during the handshake changes the checkpoint too.
 */
export async function readStationHandoffSource(
  conversationId: string,
  authority: SessionReadScope,
  deps: {
    store?: EventStore;
    lineage: ConversationLineage;
    canRead: (sessionId: string) => boolean;
    busy: (sessionId: string) => boolean;
    assertPortableConsent: (sessionId: string) => void;
  },
) {
  const { store, lineage } = deps;
  const sessions = store?.conversationSessions(conversationId);
  const tail = sessions?.at(-1)?.sessionId;
  if (!store || !sessions || !tail || !deps.canRead(tail)) return undefined;
  deps.assertPortableConsent(tail);
  const checkpoint = sessions.map(({ sessionId }) => ({
    sessionId,
    sequence: store.readSessionInventoryHighWater(sessionId),
  }));
  const isCurrent = () => {
    const now = store.conversationSessions(conversationId);
    return (
      now.length === checkpoint.length &&
      !store.threadInboxStore().hasWaitingFollowUp(conversationId) &&
      checkpoint.every(
        ({ sessionId, sequence }, index) =>
          now[index]?.sessionId === sessionId &&
          deps.canRead(sessionId) &&
          !deps.busy(sessionId) &&
          store.readSessionInventoryHighWater(sessionId) === sequence,
      )
    );
  };
  const detail = await lineage.readCurrentConversationSession(
    conversationId,
    authority,
  );
  if (!detail) return undefined;
  if (
    detail.session.threadId !== tail ||
    !isSessionLifecycleStateAtRest(
      foldedSessionLifecycleState(detail.session.lifecycleState),
    ) ||
    detail.session.hasActiveTurn ||
    !isCurrent() ||
    (await lineage.nextTurnStartsSession(conversationId, detail, authority)) ===
      undefined
  )
    busy();
  const conversation = await lineage.readSessionConversation(tail, authority);
  if (!conversation) return undefined;
  const messages = await lineage.readConversationCarriedMessages(
    conversationId,
    authority,
  );
  if (!isCurrent()) busy();
  const last = [...detail.events]
    .reverse()
    .find(
      (event) =>
        event.method === 'turn.started' ||
        event.method === 'turn.completed' ||
        event.method === 'turn.aborted' ||
        event.method === 'runtime.error',
    );
  return {
    ...(last?.method === 'turn.completed' &&
    last.finishReason !== 'cancelled' &&
    last.turnId === detail.session.lastTurnTerminalTurnId &&
    last.invocationId === detail.session.lastTurnTerminalInvocationId &&
    !detail.session.pendingReview
      ? { completedTurn: { threadId: tail, turnId: last.turnId, checkpoint } }
      : {}),
    agentSlug: conversation.agentSlug,
    title: conversation.title,
    ...(conversation.projectSlug
      ? { projectSlug: conversation.projectSlug }
      : {}),
    messages,
    isCurrent,
  };
}
