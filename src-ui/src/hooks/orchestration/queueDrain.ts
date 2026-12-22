import { CONTINUATION_WORKSPACE_REFUSAL_CODES } from '@kontourai/station-contracts/execution-target';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  type StationStateScope,
  stationStateKey,
} from '../../connections/station-state';
import { isTurnInFlight } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { conversationCanMutate } from '../../contexts/conversation-open-policy';
import { serverTurnLive } from '../../utils/conversation-activity';
import { describeStationFailure } from '../../utils/stationFailure';
import { isReplayThread } from './replay/replay-registry';

/**
 * Pending-queue drain for orchestration-driven sessions (Claude/Codex
 * runtime, ACP) — archive#613.
 *
 * useActiveChatSessionMessaging.ts's queue drain (archive#704) only runs on the
 * server-managed (Bedrock) send path: its orchestration branch returns as
 * soon as the `sendTurn` command is acked, well before the turn actually
 * finishes, so it never reaches that drain check. For an orchestration
 * thread, turn completion instead arrives later as a `turn.completed` SSE
 * event — so this hooks the same pop-the-head/isEditingQueue-guard/~100ms
 * settle-delay contract into that event instead of a manual setTimeout
 * recursion: dispatching the drained message starts a new turn, and that
 * turn's own future `turn.completed` naturally re-invokes this and
 * continues the chain (see handleTurnCompletedEvent in turnHandlers.ts).
 */
/**
 * Why an explicit user request to send the queue head cannot go now, or
 * undefined when it can. An explicit action is never a silent no-op: the
 * reason is said in the chat (#2309 review).
 */
export function userSendBlockedReason(
  chat: ReturnType<typeof activeChatsStore.getSnapshot>[string] | undefined,
  selectedMessage = false,
): string | undefined {
  if (!chat?.queuedMessages?.length) return undefined;
  if (!selectedMessage && chat.queuedMessageMetadata?.[0]?.delivery)
    return 'Steering delivery is not confirmed. Use Retry steering before sending it as a new turn.';
  if (chat.queueDrainSettling) return 'A queued message is already being sent.';
  // Any send of this chat's that the server has not started yet: a queued
  // follow-up the drain dispatched, or a message sent from the composer.
  if (chat.sendAwaitingTurnStart)
    return 'A message is already on its way; the queue waits until it has started.';
  if (chat.isEditingQueue)
    return 'Finish editing the queued message first, then send it.';
  if (!conversationCanMutate(chat))
    return 'This conversation cannot take a new message right now.';
  return undefined;
}

/**
 * #2309: send the queue head a turn end left held while the chat's binding
 * was being re-proved (see the hold in `drainQueuedMessageOnTurnCompleted`).
 * Called by the revalidation once it has settled; a no-op when nothing is
 * held or the chat is still not writable.
 */
export function resumeHeldQueueDrain(
  apiBase: string,
  chatKey: string,
  station?: StationStateScope,
): void {
  if (station && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getSnapshot()[chatKey];
  if (!chat?.queueDrainHeldForOpen || !conversationCanMutate(chat)) return;
  chatStore.updateChat(chatKey, { queueDrainHeldForOpen: undefined });
  drainQueuedMessageOnTurnCompleted(
    apiBase,
    chatKey,
    undefined,
    undefined,
    station,
  );
}

export function resumePendingSendNowOnTurnTerminal(
  apiBase: string,
  executionSessionId: string,
  turnId: string,
  station?: StationStateScope,
): void {
  if (station && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(station);
  const chatKey =
    chatStore.getChatKeyForExecutionSession(executionSessionId) ??
    executionSessionId;
  const chat = chatStore.getSnapshot()[chatKey];
  const intent = chat?.pendingSendNow;
  if (
    !chat ||
    !intent ||
    intent.threadId !== executionSessionId ||
    intent.turnId !== turnId
  )
    return;
  const index =
    chat.queuedMessageMetadata?.findIndex(
      (message) => message.id === intent.messageId,
    ) ?? -1;
  if (index < 0) {
    chatStore.updateChat(chatKey, { pendingSendNow: undefined });
    return;
  }
  if (chat.queueSendNowPending || chat.queueDrainSettling) {
    chatStore.updateChat(chatKey, {
      pendingSendNow: { ...intent, terminalConfirmed: true },
    });
    return;
  }
  const messages = [...chat.queuedMessages];
  const metadata = [...(chat.queuedMessageMetadata ?? [])];
  messages.unshift(...messages.splice(index, 1));
  metadata.unshift(...metadata.splice(index, 1));
  chatStore.updateChat(chatKey, {
    queuedMessages: messages,
    queuedMessageMetadata: metadata,
    pendingSendNow: undefined,
  });
  drainQueuedMessageOnTurnCompleted(apiBase, chatKey, true, true, station);
}

export function drainQueuedMessageOnTurnCompleted(
  apiBase: string,
  threadId: string,
  reviewed = false,
  /**
   * #2309: the user asked for this send (Retry, Send now). It is not held
   * back by the server showing a turn open: the user is looking at that
   * record (a stuck turn, a Stop elsewhere) and chose to send anyway. Any
   * other reason it cannot send is said in the chat, never swallowed.
   */
  userInitiated = false,
  station?: StationStateScope,
) {
  if (station && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(station);
  if (isReplayThread(threadId)) return;
  const chat = chatStore.getSnapshot()[threadId];
  // #3157: after a usage-limit stop, only the user (Send now) or the resumed
  // turn's own end sends the queue. Live and snapshot paths set the flag.
  if (!userInitiated && chat?.usageLimitStopped) return;
  if (userInitiated) {
    const blocked = userSendBlockedReason(chat);
    if (blocked) {
      chatStore.addEphemeralMessage(threadId, {
        role: 'system',
        endsWhen: 'dismissed',
        sendFailure: true,
        content: blocked,
      });
      return;
    }
  }
  // #2309: a turn end that arrives while the chat's binding is being
  // re-proved (a snapshot adopted the running child and set
  // `conversationOpenPending`) cannot send yet, and nothing else would fire
  // for that turn end. Hold it, so the revalidation that makes the chat
  // writable again sends it (`resumeHeldQueueDrain`), exactly once.
  if (
    !userInitiated &&
    chat?.queuedMessages?.length &&
    !chat.queueDrainSettling &&
    serverTurnLive(chat) !== true &&
    !conversationCanMutate(chat)
  ) {
    if (!chat.queueDrainHeldForOpen)
      chatStore.updateChat(threadId, { queueDrainHeldForOpen: true });
    return;
  }
  if (
    // A popped head that has not been dispatched yet: a second request in
    // that window must not pop the next message too. This is a per-tab guard;
    // two tabs holding copies of the same local queue can still dispatch
    // twice. A shared durable send claim is needed before calling that case
    // exactly once across devices (#2530).
    chat?.queuedMessageMetadata?.[0]?.originUnverified ||
    chat?.queuedMessageMetadata?.[0]?.delivery ||
    chat?.queueDrainSettling ||
    chat?.queueSendNowPending ||
    (!userInitiated && chat?.sendAwaitingTurnStart) ||
    (!userInitiated && chat?.pendingSendNow) ||
    // #2309: an AUTOMATIC drain does not send while the server shows a turn
    // live (a turn started elsewhere, or this chat's own send awaiting its
    // turn); a later turn end drains it.
    (!userInitiated && isTurnInFlight(chat)) ||
    !chat?.queuedMessages?.length ||
    chat.isEditingQueue ||
    (chat.queuedMessageFailure?.reviewReason === 'execution-binding-changed' &&
      !reviewed) ||
    !conversationCanMutate(chat)
  ) {
    return;
  }

  // The popped head is still owned by this execution during the settle
  // delay, even though it is no longer visible in queuedMessages.
  const bindingKeys = [
    'conversationId',
    'currentSessionId',
    'agentSlug',
    'executionMode',
    'orchestrationProvider',
    'agentConnectionId',
  ] as const;
  const scheduledBinding = bindingKeys.map((key) => chat[key]);
  const [nextMessage, ...remainingQueue] = chat.queuedMessages;
  const nextMetadata = chat.queuedMessageMetadata?.[0] ?? {
    id: randomCorrelationId(),
    mode: 'queue' as const,
  };
  const remainingMetadata = chat.queuedMessageMetadata?.slice(1);
  /**
   * The Retry on a `continuation_workspace_unbound`
   * refusal resubmitted through the same drain with the chat's unchanged
   * `projectSlug`, which supplies the same project workspace — so it reproduced
   * the identical refusal, deterministically, every time. The server's own
   * message names the recovery ("Continue it as it is, or start a new chat in
   * this workspace"), and this is the first half of it: a retry after that
   * specific refusal sends the follow-up to the conversation WITHOUT a
   * workspace, which is the only shape an unbound conversation can accept.
   *
   * Deliberately keyed on the refusal the server recorded, not on a UI flag: no
   * other refusal changes what is sent, and a button that repeats a
   * deterministic failure is worse than no button.
   */
  const continueUnbound =
    chat.queuedMessageFailure?.code === CONTINUATION_WORKSPACE_REFUSAL_CODES[6];
  // A fresh attempt clears the previous refusal: the reason on screen must
  // describe THIS attempt, never a stale one.
  chatStore.updateChat(threadId, {
    queuedMessages: remainingQueue,
    queuedMessageMetadata: remainingMetadata,
    pendingQueueDispatch: { content: nextMessage, metadata: nextMetadata },
    queuedMessageFailure: undefined,
    queueDrainSettling: true,
    queueDrainHeldForOpen: undefined,
  });

  // The settlement handler also runs after retirement or an interrupted send.
  const progress = { attempted: false, accepted: false };
  const retry = () =>
    drainQueuedMessageOnTurnCompleted(
      apiBase,
      threadId,
      undefined,
      undefined,
      station,
    );
  setTimeout(async () => {
    try {
      await dispatchDrainedHead();
    } finally {
      if (station && !station.isCurrent()) {
        const retained = activeChatsStore.getSnapshot()[threadId];
        if (
          retained?.pendingQueueDispatch?.metadata.id === nextMetadata.id &&
          stationStateKey(retained.stationBinding) ===
            stationStateKey(station.binding)
        ) {
          activeChatsStore.updateChat(threadId, {
            pendingQueueDispatch: undefined,
            queueDrainSettling: undefined,
            ...(!progress.attempted
              ? {
                  queuedMessages: [nextMessage, ...retained.queuedMessages],
                  queuedMessageMetadata: [
                    nextMetadata,
                    ...(retained.queuedMessageMetadata ?? []),
                  ],
                }
              : {}),
          });
        }
      } else {
        if (chatStore.getSnapshot()[threadId]?.queueDrainSettling) {
          chatStore.updateChat(threadId, {
            queueDrainSettling: undefined,
            pendingQueueDispatch: undefined,
          });
        }
        const settled = chatStore.getSnapshot()[threadId];
        if (
          progress.accepted &&
          settled?.queuedMessages.length &&
          settled.orchestrationStatus !== 'aborted' &&
          !isTurnInFlight(settled)
        ) {
          retry();
        }
      }
    }
  }, 100);

  async function dispatchDrainedHead() {
    if (station && !station.isCurrent()) return;
    // Home observes the stream even with an empty queue. Load the send and
    // retry code only once a message has actually left the queue.
    let dispatchQueuedMessage: typeof import('./dispatchQueuedMessage').dispatchQueuedMessage;
    try {
      ({ dispatchQueuedMessage } = await import('./dispatchQueuedMessage'));
    } catch (error) {
      if (station && !station.isCurrent()) return;
      const failed = chatStore.getSnapshot()[threadId];
      if (failed) {
        chatStore.updateChat(threadId, {
          queuedMessages: [nextMessage, ...(failed.queuedMessages ?? [])],
          queuedMessageMetadata: [
            nextMetadata,
            ...(failed.queuedMessageMetadata ?? []),
          ],
          queuedMessageFailure: {
            message: describeStationFailure(error).body,
            at: Date.now(),
          },
        });
      }
      return;
    }
    // Loading the send chunk can yield; re-read authority before mutating.
    if (station && !station.isCurrent()) return;
    const current = chatStore.getSnapshot()[threadId];
    if (!current) {
      return;
    }
    const changedBinding = bindingKeys.some(
      (key, index) => current[key] !== scheduledBinding[index],
    );
    // The terminal event and the resolver can race across the settle delay.
    // Requeue the exact head before any optimistic row or provider effect if
    // the current authoritative state ceased to admit continuation.
    if (
      changedBinding ||
      !conversationCanMutate(current) ||
      current.queuedMessageFailure?.reviewReason === 'execution-binding-changed'
    ) {
      chatStore.updateChat(threadId, {
        queuedMessages: [nextMessage, ...(current.queuedMessages ?? [])],
        queuedMessageMetadata: [
          nextMetadata,
          ...(current.queuedMessageMetadata ?? []),
        ],
        ...(changedBinding
          ? {
              queuedMessageFailure: {
                reviewReason: 'execution-binding-changed' as const,
                message:
                  'This conversation changed Agent or Session. Review queued messages before retrying.',
                at: Date.now(),
              },
            }
          : {}),
      });
      return;
    }

    await dispatchQueuedMessage({
      apiBase,
      threadId,
      station,
      current,
      nextMessage,
      nextMetadata,
      continueUnbound,
      progress,
      retry,
    });
  }
}
