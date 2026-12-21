import { interruptOrchestrationTurn } from '@kontourai/station-sdk';
import type { StationStateScope } from '../../connections/station-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import {
  liveTurnTarget,
  serverTurnLive,
} from '../../utils/conversation-activity';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  drainQueuedMessageOnTurnCompleted,
  resumePendingSendNowOnTurnTerminal,
  userSendBlockedReason,
} from './queueDrain';

// Only a mounted composer can initiate this action. Keep it out of the
// shared event stream that drains queued messages even on Home.
/** Explicit override: interrupt immediately, then dispatch only after a settled receipt. */
export async function sendPendingMessageNow(
  apiBase: string,
  threadId: string,
  messageId: string,
  station?: StationStateScope,
): Promise<void> {
  if (station && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getSnapshot()[threadId];
  if (!chat || chat.queueSendNowPending) return;
  const blocked = userSendBlockedReason(chat, true);
  if (blocked) {
    chatStore.addEphemeralMessage(threadId, {
      role: 'system',
      endsWhen: 'next-send',
      content: blocked,
    });
    return;
  }
  const index =
    chat.queuedMessageMetadata?.findIndex(
      (message) => message.id === messageId,
    ) ?? -1;
  if (index < 0) return;
  if (chat.queuedMessageMetadata?.[index]?.originUnverified) {
    chatStore.addEphemeralMessage(threadId, {
      role: 'system',
      endsWhen: 'next-send',
      content: 'Review the saved message’s destination before resending it.',
    });
    return;
  }
  if (chat.queuedMessageMetadata?.[index]?.delivery) {
    chatStore.addEphemeralMessage(threadId, {
      role: 'system',
      endsWhen: 'next-send',
      content:
        'Steering delivery is not confirmed. Retry steering with this same message before sending it as a new turn.',
    });
    return;
  }
  chatStore.updateChat(threadId, { queueSendNowPending: true });
  const binding = [chat.conversationId, chat.currentSessionId];
  const target = {
    ...liveTurnTarget(chat, threadId),
    turnId: chat.conversationActivity?.openTurn?.turnId ?? chat.openTurnId,
  };
  try {
    if (serverTurnLive(chat) === true || chat.status === 'sending') {
      if (!target.turnId) {
        chatStore.addEphemeralMessage(threadId, {
          role: 'system',
          endsWhen: 'turn-started',
          content:
            'Wait for the turn to start before using Send now. Your message is still pending.',
        });
        return;
      }
      chatStore.updateChat(threadId, {
        pendingSendNow: {
          messageId,
          threadId: target.threadId,
          turnId: target.turnId,
        },
      });
      const result = await interruptOrchestrationTurn({
        ...target,
        apiBase: station?.targetApiBase ?? apiBase,
        requestScope: station?.requestScope,
        ...(chat.pendingClientTurnId
          ? { clientTurnId: chat.pendingClientTurnId }
          : {}),
      });
      const latest = chatStore.getSnapshot()[threadId];
      const latestTarget = latest
        ? {
            ...liveTurnTarget(latest, threadId),
            turnId:
              latest.conversationActivity?.openTurn?.turnId ??
              latest.openTurnId,
          }
        : undefined;
      if (
        !latest ||
        latest.conversationId !== binding[0] ||
        latest.currentSessionId !== binding[1] ||
        (serverTurnLive(latest) === true &&
          latestTarget?.turnId !== target.turnId)
      )
        return;
      if (result.outcome === 'pending-turn-start') {
        chatStore.addEphemeralMessage(threadId, {
          role: 'system',
          endsWhen: 'turn-idle',
          content:
            'Stop requested. Your message waits until the current turn has stopped.',
        });
        return;
      }
      chatStore.updateChat(threadId, {
        orchestrationTurnOpen: false,
        status: 'idle',
        ...(target.turnId ? { stopSettledTurnId: target.turnId } : {}),
      });
    }
    const current = chatStore.getSnapshot()[threadId];
    if (
      !current ||
      current.conversationId !== binding[0] ||
      current.currentSessionId !== binding[1]
    )
      return;
    const currentIndex =
      current.queuedMessageMetadata?.findIndex(
        (message) => message.id === messageId,
      ) ?? -1;
    if (currentIndex < 0) return;
    const messages = [...current.queuedMessages];
    const metadata = [...(current.queuedMessageMetadata ?? [])];
    messages.unshift(...messages.splice(currentIndex, 1));
    metadata.unshift(...metadata.splice(currentIndex, 1));
    chatStore.updateChat(threadId, {
      queuedMessages: messages,
      queuedMessageMetadata: metadata,
      queueSendNowPending: false,
      pendingSendNow: undefined,
    });
    drainQueuedMessageOnTurnCompleted(apiBase, threadId, true, true, station);
  } catch (error) {
    const latest = chatStore.getSnapshot()[threadId];
    if (
      !latest ||
      latest.conversationId !== binding[0] ||
      latest.currentSessionId !== binding[1] ||
      liveTurnTarget(latest, threadId).threadId !== target.threadId ||
      (latest.conversationActivity?.openTurn?.turnId ?? latest.openTurnId) !==
        target.turnId
    )
      return;
    chatStore.addEphemeralMessage(threadId, {
      role: 'system',
      endsWhen: 'dismissed',
      content: `Stop was not confirmed. Your message is still pending: ${describeStationFailure(error).body}`,
    });
  } finally {
    chatStore.updateChat(threadId, { queueSendNowPending: false });
    const intent = chatStore.getSnapshot()[threadId]?.pendingSendNow;
    if (intent?.terminalConfirmed)
      resumePendingSendNowOnTurnTerminal(
        apiBase,
        intent.threadId,
        intent.turnId,
        station,
      );
  }
}
