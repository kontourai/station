import { setOrchestrationApprovalMode } from '@kontourai/station-sdk';
import type { StationConnection } from '../connections/station-connection';
import { activeChatsStore } from '../contexts/active-chats-store';
import type { ChatSession } from '../types';
import {
  type ApprovalMode,
  approvalPickReceived,
  FULL_ACCESS_REFUSAL_SUMMARY,
  fullAccessRefusalNotice,
  isFullAccessRefusal,
  supersededPickNote,
} from '../utils/approvalMode';

/**
 * Sends an approval-mode pick for a chat with a server session and settles
 * the chat with the server's decision (#2436). Loaded on use: the chat input
 * hook that calls it runs at Home's first paint, and a pick is rare.
 */
export function sendApprovalModePick({
  mode,
  sessionId,
  threadId,
  basedOnSequence,
  connection,
  apiBase,
  updateChat,
  addEphemeralMessage,
  notePickSet,
}: {
  mode: ApprovalMode;
  sessionId: string;
  threadId: string;
  basedOnSequence: number | null;
  connection?: StationConnection;
  apiBase: string;
  updateChat: (sessionId: string, update: Partial<ChatSession>) => void;
  addEphemeralMessage: (
    sessionId: string,
    message: {
      role: 'system';
      endsWhen: 'next-send' | 'dismissed';
      content: string;
      fullAccessRefusal?: ReturnType<typeof fullAccessRefusalNotice>;
    },
  ) => void;
  notePickSet: () => void;
}): Promise<void> {
  return setOrchestrationApprovalMode({
    threadId,
    approvalMode: mode,
    // Compare-and-set: the decision this chat had folded when the user
    // picked. A newer one it has not seen stands instead (#2436).
    basedOnSequence,
    requestScope: connection?.requestScope,
    apiBase,
  })
    .then((result) => {
      const latest = activeChatsStore.getSnapshot()[sessionId];
      if (!latest) return;
      updateChat(sessionId, approvalPickReceived(latest, mode, result));
      if (result.recorded) notePickSet();
      else {
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'next-send',
          content: supersededPickNote(result.approvalMode),
        });
      }
    })
    .catch((error: unknown) => {
      if (isFullAccessRefusal(error)) {
        // Refused, not failed: resending it could only be refused again.
        const latest = activeChatsStore.getSnapshot()[sessionId];
        if (latest?.queuedApprovalMode === mode)
          updateChat(sessionId, { queuedApprovalMode: undefined });
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'dismissed',
          content: FULL_ACCESS_REFUSAL_SUMMARY,
          fullAccessRefusal: fullAccessRefusalNotice(error, 'pick-not-applied'),
        });
        return;
      }
      // Otherwise still queued: the next send carries it, and the server
      // records it on receipt.
      notePickSet();
    });
}
