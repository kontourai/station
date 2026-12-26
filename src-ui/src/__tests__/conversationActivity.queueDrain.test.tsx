/**
 * @vitest-environment jsdom
 *
 * #2309: when a queued follow-up is sent.
 *
 * Only a turn's terminal EVENT drains the queue (as on main), so a Stop
 * (`turn.aborted`) never auto-sends (archive#3451), and a replayed frame's
 * as-of-delivery record can never fire a send ahead of the turn it replays.
 * The activity record routes explicit Send now to the exact active turn;
 * silence alone never interrupts or submits a pending message.
 *
 * These cases drive the real app-wide stream (`ensureOrchestrationEventStream`,
 * with only the SSE transport and the dispatch network call mocked).
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  ConversationOpenResolution,
  ConversationTurnActivity,
  OrchestrationConversationStreamBinding,
} from '@kontourai/station-contracts/orchestration';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  OrchestrationEvent,
  OrchestrationSnapshotPayload,
} from '../hooks/orchestration/types';

const mocks = vi.hoisted(() => ({
  onMessage: new Map<
    string,
    (raw: { event: string; data: string; id?: string }) => void
  >(),
  dispatchForeground: vi.fn(async (_input: Record<string, unknown>) => ({})),
  interruptOrchestrationTurn: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  interruptOrchestrationTurn: mocks.interruptOrchestrationTurn,
  fetchSSE: (
    url: string,
    options: {
      onMessage: (raw: { event: string; data: string; id?: string }) => void;
    },
  ) => {
    mocks.onMessage.set(url, options.onMessage);
    return {
      close: vi.fn(),
      signal: new AbortController().signal,
      completed: Promise.resolve(),
      retry: vi.fn(),
    };
  },
}));
const resolveConversationOpen = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<ConversationOpenResolution>>(),
);
vi.mock('@kontourai/station-sdk/conversation-open', () => ({
  resolveConversationOpen,
}));
vi.mock('../lib/foregroundMessageDispatch', () => ({
  dispatchForeground: mocks.dispatchForeground,
}));
vi.mock('../contexts/ActiveChatsContext', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../contexts/ActiveChatsContext')>();
  const { activeChatsStore } = await import('../contexts/active-chats-store');
  return {
    ...actual,
    useActiveChatActions: () => ({
      updateChat: activeChatsStore.updateChat.bind(activeChatsStore),
      removeQueuedMessage:
        activeChatsStore.removeQueuedMessage.bind(activeChatsStore),
      editQueuedMessage:
        activeChatsStore.editQueuedMessage.bind(activeChatsStore),
      reorderQueuedMessage:
        activeChatsStore.reorderQueuedMessage.bind(activeChatsStore),
    }),
  };
});

import { QueuedMessages } from '../components/chat/QueuedMessages';
import { ConversationOpenRevalidator } from '../components/chat-dock/ConversationOpenRevalidator';
import {
  hydrateActiveChats,
  serializeActiveChats,
} from '../contexts/active-chats-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { ensureOrchestrationEventStream } from '../hooks/orchestration/ensureOrchestrationEventStream';
import { drainQueuedMessageOnTurnCompleted } from '../hooks/orchestration/queueDrain';
import { sendPendingMessageNow } from '../hooks/orchestration/sendPendingMessageNow';

let index = 0;
let API = '';
let CONVERSATION = '';
let CHILD = '';
let TURN = '';
let sequence = 0;

function open(
  asOfSequence: number,
  extra: Partial<ConversationTurnActivity> = {},
): ConversationTurnActivity {
  return {
    conversationId: CONVERSATION,
    asOfSequence,
    openTurn: {
      turnId: TURN,
      threadId: CHILD,
      startedAt: '2026-09-22T18:55:25.000Z',
    },
    ...extra,
  };
}

function closed(asOfSequence: number): ConversationTurnActivity {
  return {
    conversationId: CONVERSATION,
    asOfSequence,
    lastActivityAt: '2026-09-22T18:57:44.000Z',
  };
}

function deliver(apiBase: string, raw: { event: string; data: string }) {
  const onMessage = mocks.onMessage.get(`${apiBase}/api/orchestration/events`);
  if (!onMessage) throw new Error(`stream not started for ${apiBase}`);
  sequence += 1;
  onMessage({ ...raw, id: String(sequence) });
}

function deliverSnapshot(
  apiBase: string,
  payload: OrchestrationSnapshotPayload,
) {
  deliver(apiBase, {
    event: 'orchestration:snapshot',
    data: JSON.stringify(payload),
  });
}

function deliverEvent(
  apiBase: string,
  event: OrchestrationEvent,
  activity: ConversationTurnActivity,
) {
  const conversation: OrchestrationConversationStreamBinding = {
    conversationId: CONVERSATION,
    currentSessionId: CHILD,
    activity,
  };
  deliver(apiBase, {
    event: SERVER_EVENTS.ORCHESTRATION_EVENT,
    data: JSON.stringify({ event, conversation }),
  });
}

function turnCompleted(): OrchestrationEvent {
  return {
    eventId: `evt-done-${index}`,
    provider: 'claude',
    threadId: CHILD,
    createdAt: '2026-09-22T18:57:44.000Z',
    method: 'turn.completed',
    turnId: TURN,
    outputText: 'Answer to the running turn.',
  };
}

function turnAborted(): OrchestrationEvent {
  return {
    eventId: `evt-aborted-${index}`,
    provider: 'claude',
    threadId: CHILD,
    createdAt: '2026-09-22T18:57:44.000Z',
    method: 'turn.aborted',
    turnId: TURN,
    reason: 'Stopped by the user',
  };
}

/** A chat on the conversation with follow-ups queued behind the open turn. */
function chatWithQueue(
  queued: string[],
  currentSessionId: string = CONVERSATION,
) {
  activeChatsStore.initChat(CONVERSATION, {
    agentSlug: 'dev-agent',
    agentName: 'Dev Agent',
    title: 'Queue behind a turn',
    conversationId: CONVERSATION,
  });
  activeChatsStore.updateChat(CONVERSATION, {
    currentSessionId,
    orchestrationSessionStarted: true,
    conversationOpenPending: false,
    queuedMessages: queued,
  });
}

function connect(apiBase: string, activity: ConversationTurnActivity) {
  ensureOrchestrationEventStream(apiBase);
  deliverSnapshot(apiBase, {
    sessions: [
      {
        provider: 'claude',
        threadId: CONVERSATION,
        status: 'running',
        hasActiveTurn: false,
        conversationActivity: activity,
      },
      {
        provider: 'claude',
        threadId: CHILD,
        status: 'running',
        hasActiveTurn: activity.openTurn !== undefined,
        conversationActivity: activity,
      },
    ],
  });
}

/**
 * A reload that resumes the stream by cursor: no snapshot, so nothing adopts
 * the running child; the chat keeps naming the root, and the record arrives
 * through another carrier (the event window read).
 */
function resumeWithoutSnapshot(
  apiBase: string,
  activity: ConversationTurnActivity,
) {
  ensureOrchestrationEventStream(apiBase);
  activeChatsStore.applyConversationActivity(activity);
}

function chat() {
  const current = activeChatsStore.getSnapshot()[CONVERSATION];
  if (!current) throw new Error('chat missing');
  return current;
}

/** The dock's queue, with the dock's own "Send now" wiring. */
function Queue({ apiBase }: { apiBase: string }) {
  const current = useSyncExternalStore(
    activeChatsStore.subscribe,
    () => activeChatsStore.getSnapshot()[CONVERSATION],
  );
  if (!current) return null;
  return (
    <QueuedMessages
      sessionId={CONVERSATION}
      messages={current.queuedMessages}
      metadata={current.queuedMessageMetadata}
      sendNowPending={current.queueSendNowPending || current.queueDrainSettling}
      onSendMessageNow={(messageId) =>
        sendPendingMessageNow(apiBase, CONVERSATION, messageId)
      }
    />
  );
}

beforeEach(() => {
  index += 1;
  API = `http://station-queue-${index}.test`;
  CONVERSATION = `claude:conv-queue-${index}`;
  CHILD = `${CONVERSATION}:session:child`;
  TURN = `turn-queue-${index}`;
  sequence = 0;
  mocks.dispatchForeground.mockClear();
  mocks.interruptOrchestrationTurn.mockReset();
  mocks.interruptOrchestrationTurn.mockResolvedValue({
    outcome: 'cooperative',
    threadId: CHILD,
    turnId: TURN,
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  activeChatsStore.removeChat(CONVERSATION);
});

test('a restored unscoped message cannot drain after revalidation or explicit Send now', async () => {
  chatWithQueue(['saved without origin'], CHILD);
  const restored = hydrateActiveChats(
    serializeActiveChats(activeChatsStore.getSnapshot()),
  )[CONVERSATION];
  activeChatsStore.updateChat(CONVERSATION, {
    ...restored,
    conversationOpenPending: false,
    conversationOpenFailed: false,
    orchestrationStatus: 'running',
    conversationActivity: closed(99),
  });
  const id =
    activeChatsStore.getSnapshot()[CONVERSATION].queuedMessageMetadata?.[0]?.id;
  if (!id) throw new Error('restored identity missing');
  try {
    drainQueuedMessageOnTurnCompleted(API, CONVERSATION, true, true);
    expect(activeChatsStore.getSnapshot()[CONVERSATION].queuedMessages).toEqual(
      ['saved without origin'],
    );
    await sendPendingMessageNow(API, CONVERSATION, id);
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.interruptOrchestrationTurn).not.toHaveBeenCalled();
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
  } finally {
    vi.clearAllTimers();
  }
});

describe('#2309 the queue drains on the turn END event, routed by the frame binding', () => {
  test('a fallback snapshot drains a follow-up when completion was missed', async () => {
    chatWithQueue(['after the gap']);
    resumeWithoutSnapshot(API, open(100));
    deliverSnapshot(API, {
      sessions: [
        {
          provider: 'claude',
          threadId: CONVERSATION,
          status: 'ready',
          hasActiveTurn: false,
          conversationActivity: closed(101),
        },
        {
          provider: 'claude',
          threadId: CHILD,
          status: 'ready',
          hasActiveTurn: false,
          conversationId: CONVERSATION,
          lastEventMethod: 'turn.completed',
          conversationActivity: closed(101),
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(200);
    // The drain makes the message durable (an async outbox step) before it
    // dispatches.
    await vi.waitFor(() =>
      expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1),
    );
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      apiBase: API,
      message: 'after the gap',
    });
  });

  test('a fallback snapshot after Stop keeps the queued follow-up held', async () => {
    chatWithQueue(['held after stop']);
    resumeWithoutSnapshot(API, open(102));
    deliverSnapshot(API, {
      sessions: [
        {
          provider: 'claude',
          threadId: CONVERSATION,
          status: 'ready',
          hasActiveTurn: false,
          conversationActivity: closed(103),
        },
        {
          provider: 'claude',
          threadId: CHILD,
          status: 'ready',
          hasActiveTurn: false,
          conversationId: CONVERSATION,
          lastEventMethod: 'turn.aborted',
          conversationActivity: closed(103),
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['held after stop']);
  });
  // #3157: a usage-limit stop holds the queue on a reload or reconnect
  // exactly as it does live; the snapshot carries the server's verdict.
  test('a fallback snapshot after a usage-limit stop keeps the queued follow-up held', async () => {
    chatWithQueue(['held after the limit']);
    resumeWithoutSnapshot(API, open(104));
    deliverSnapshot(API, {
      sessions: [
        {
          provider: 'claude',
          threadId: CONVERSATION,
          status: 'ready',
          hasActiveTurn: false,
          conversationActivity: closed(105),
        },
        {
          provider: 'claude',
          threadId: CHILD,
          status: 'error',
          hasActiveTurn: false,
          conversationId: CONVERSATION,
          lastEventMethod: 'runtime.error',
          lastRuntimeErrorMessage: "You've hit your session limit",
          lastRuntimeErrorUsageLimit: true,
          conversationActivity: closed(105),
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['held after the limit']);
  });

  test('a fallback snapshot after an ordinary failure still drains', async () => {
    chatWithQueue(['after a failure']);
    resumeWithoutSnapshot(API, open(106));
    deliverSnapshot(API, {
      sessions: [
        {
          provider: 'claude',
          threadId: CONVERSATION,
          status: 'ready',
          hasActiveTurn: false,
          conversationActivity: closed(107),
        },
        {
          provider: 'claude',
          threadId: CHILD,
          status: 'error',
          hasActiveTurn: false,
          conversationId: CONVERSATION,
          lastEventMethod: 'runtime.error',
          lastRuntimeErrorMessage: 'engine crashed',
          conversationActivity: closed(107),
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(200);
    // The drain makes the message durable (an async outbox step) before it
    // dispatches.
    await vi.waitFor(() =>
      expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1),
    );
  });

  test("a lineage child's turn.completed drains the conversation's chat, though the chat names the root", async () => {
    chatWithQueue(['and then summarize it']);
    resumeWithoutSnapshot(API, open(10));
    // Premise: the child's events route to no chat.
    expect(
      activeChatsStore.getChatKeyForExecutionSession(CHILD),
    ).toBeUndefined();

    deliverEvent(API, turnCompleted(), closed(11));
    await vi.advanceTimersByTimeAsync(200);

    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      apiBase: API,
      message: 'and then summarize it',
      conversationId: CONVERSATION,
    });
  });

  test("a lineage child's turn.aborted (a Stop elsewhere) does not drain through the binding either", async () => {
    chatWithQueue(['held after the stop']);
    resumeWithoutSnapshot(API, open(12));
    deliverEvent(API, turnAborted(), closed(13));
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['held after the stop']);
  });

  test('Station A, then B, then A: the drain goes through the Station that delivered the turn end', async () => {
    const stationA = API;
    const stationB = `${API}-b`;
    // The chat names the root, so it is the binding-routed path that drains.
    chatWithQueue(['for station A']);
    resumeWithoutSnapshot(stationA, open(20));
    ensureOrchestrationEventStream(stationB);
    ensureOrchestrationEventStream(stationA);

    deliverEvent(stationA, turnCompleted(), closed(21));
    await vi.advanceTimersByTimeAsync(200);

    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      apiBase: stationA,
    });
  });

  test('a reconnect replay: frames carrying the already-closed record send nothing; the replayed turn.completed sends exactly one, after the answer', async () => {
    chatWithQueue(['B1', 'B2'], CHILD);
    connect(API, open(30));
    act(() =>
      activeChatsStore.updateChat(CONVERSATION, {
        orchestrationTurnOpen: true,
        openTurnId: TURN,
      }),
    );

    // The server attaches its CURRENT record (the turn already ended) to
    // every replayed frame, starting with the turn's own content.
    deliverEvent(
      API,
      {
        eventId: `evt-delta-${index}`,
        provider: 'claude',
        threadId: CHILD,
        createdAt: '2026-09-22T18:56:00.000Z',
        method: 'content.text-delta',
        turnId: TURN,
        itemId: 'item-answer',
        delta: 'Answer to the running turn.',
      },
      closed(40),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['B1', 'B2']);

    deliverEvent(API, turnCompleted(), closed(40));
    await vi.advanceTimersByTimeAsync(500);

    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      message: 'B1',
    });
    expect(chat().queuedMessages).toEqual(['B2']);
    const messages = chat().messages ?? [];
    const answerAt = messages.findIndex(
      (message) =>
        message.role === 'assistant' &&
        message.content.includes('Answer to the running turn.'),
    );
    const b1At = messages.findIndex(
      (message) => message.role === 'user' && message.content === 'B1',
    );
    expect(answerAt).toBeGreaterThanOrEqual(0);
    expect(b1At).toBeGreaterThan(answerAt);
  });
});

describe('#2309 a reload that adopts the running child: the turn end waits for the re-proved binding, then sends once', () => {
  test('the snapshot adopts the child; its turn.completed holds the follow-up; the revalidation sends it exactly once', async () => {
    chatWithQueue(['after the reload']);
    // The snapshot names the running child through the record; the chat
    // adopts it and re-proves the binding (conversationOpenPending).
    connect(API, open(120));
    expect(chat().currentSessionId).toBe(CHILD);
    expect(chat().conversationOpenPending).toBe(true);

    // The child's turn ends: it routes to the chat now, and cannot send yet.
    deliverEvent(API, turnCompleted(), closed(121));
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['after the reload']);
    expect(chat().queueDrainHeldForOpen).toBe(true);

    const resolution: ConversationOpenResolution = {
      status: 'resolved',
      conversation: {
        id: CONVERSATION,
        source: 'runtime',
        agentSlug: agentId('dev-agent'),
        title: 'Queue behind a turn',
        createdAt: '2026-09-22T18:00:00.000Z',
        updatedAt: '2026-09-22T18:57:44.000Z',
        messageCount: 3,
        mutable: true,
        answerability: { answerable: true },
      },
      currentSessionId: CHILD,
      execution: {
        sessionId: CHILD,
        agentId: agentId('dev-agent'),
        provider: 'claude',
      },
      transcript: { available: true, owner: 'runtime', messageCount: 3 },
      canContinue: true,
      answerability: { answerable: true },
      recoveryActions: [],
    };
    resolveConversationOpen.mockResolvedValue(resolution);
    render(
      <ConversationOpenRevalidator
        sessionId={CONVERSATION}
        conversationId={CONVERSATION}
        apiBase={API}
        updateChat={(id, patch) => activeChatsStore.updateChat(id, patch)}
      />,
    );
    // The revalidation's own module load and read are real async work.
    vi.useRealTimers();
    await waitFor(() => expect(chat().conversationOpenPending).toBe(false));
    await waitFor(() =>
      expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      message: 'after the reload',
      apiBase: API,
    });
    expect(chat().queueDrainHeldForOpen).toBeUndefined();
  });
});

describe('#2309 the binding-routed drain acts only for an unrouted current child', () => {
  function runtimeError(provider: 'claude' | 'codex', retriable: boolean) {
    const failed: OrchestrationEvent = {
      eventId: `evt-error-${index}-${provider}-${retriable}`,
      provider,
      threadId: CHILD,
      createdAt: '2026-09-22T18:57:44.000Z',
      method: 'runtime.error',
      turnId: TURN,
      severity: 'error',
      message: 'engine failed',
      retriable,
    };
    return failed;
  }

  test('a terminal of a child that is no longer current drains nothing', async () => {
    chatWithQueue(['not for a retired child']);
    resumeWithoutSnapshot(API, open(90));
    const conversation: OrchestrationConversationStreamBinding = {
      conversationId: CONVERSATION,
      // A newer child is current; this frame's child is retired.
      currentSessionId: `${CONVERSATION}:session:newer`,
      activity: closed(91),
    };
    deliver(API, {
      event: SERVER_EVENTS.ORCHESTRATION_EVENT,
      data: JSON.stringify({ event: turnCompleted(), conversation }),
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['not for a retired child']);
  });

  test('a definitive runtime.error on the unrouted current child drains once; a deferred-retriable one does not', async () => {
    chatWithQueue(['after the failure']);
    resumeWithoutSnapshot(API, open(100));
    deliverEvent(API, runtimeError('codex', true), closed(101));
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();

    deliverEvent(API, runtimeError('claude', false), closed(102));
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      message: 'after the failure',
      apiBase: API,
    });
  });

  // #3157: the successor-Session path (`drainUnroutedConversationTurnEnd`)
  // holds the queue on a usage-limit stop exactly like the routed one.
  test('a usage-limit runtime.error on the unrouted current child holds the queue', async () => {
    chatWithQueue(['held behind the limit']);
    resumeWithoutSnapshot(API, open(100));
    deliverEvent(
      API,
      {
        ...runtimeError('claude', false),
        code: 'engine-turn-failed',
        details: {
          usageLimit: true,
          scope: 'account',
          resetAt: '2026-09-23T01:00:00.000Z',
        },
      } as OrchestrationEvent,
      closed(101),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['held behind the limit']);
  });

  test('an earlier turn’s late usage-limit stop does not hold the queue behind the open turn', () => {
    chatWithQueue(['waiting for the open turn']);
    resumeWithoutSnapshot(API, open(100));
    deliverEvent(
      API,
      {
        ...runtimeError('claude', false),
        turnId: 'earlier-turn',
        details: { usageLimit: true },
      } as OrchestrationEvent,
      open(101),
    );
    expect(chat().usageLimitStopped).toBeUndefined();
    expect(chat().queuedMessages).toEqual(['waiting for the open turn']);
  });

  test.each([
    [{ method: 'turn.completed', finishReason: 'cancelled' }, true],
    [{ method: 'turn.aborted', reason: 'stopped' }, undefined],
    [
      {
        method: 'runtime.error',
        severity: 'error',
        message: 'limit reached',
        details: { usageLimit: true },
      },
      true,
    ],
  ] as const)(
    'after a reconnect, a predecessor Session’s %o cannot end a child turn that reuses its id',
    (terminal, earlierEligible) => {
      chatWithQueue(['waiting for the child'], CHILD);
      connect(API, open(120));
      activeChatsStore.updateChat(CONVERSATION, {
        pendingApprovals: ['child-request'],
        pendingApprovalTurnIds: { 'child-request': TURN },
        messages: [
          {
            role: 'assistant',
            content: 'Earlier answer.',
            turnId: TURN,
            sessionId: CONVERSATION,
            answerEligible: true,
          },
        ],
      });

      deliverEvent(
        API,
        {
          eventId: `evt-predecessor-${index}`,
          provider: 'claude',
          threadId: CONVERSATION,
          createdAt: '2026-09-22T18:57:00.000Z',
          turnId: TURN,
          ...terminal,
        } as OrchestrationEvent,
        open(121),
      );

      expect(chat()).toMatchObject({
        openTurnId: TURN,
        orchestrationTurnOpen: true,
        status: 'sending',
        pendingApprovals: ['child-request'],
        queuedMessages: ['waiting for the child'],
      });
      expect(chat().usageLimitStopped).toBeUndefined();
      expect(chat().messages).toHaveLength(1);
      expect(chat().messages?.[0]?.answerEligible).toBe(earlierEligible);
    },
  );

  test('a chat the terminal routes to is left to its own handler: the head is taken only after the answer is committed', async () => {
    chatWithQueue(['B1', 'B2'], CHILD);
    connect(API, open(110));
    act(() =>
      activeChatsStore.updateChat(CONVERSATION, {
        orchestrationTurnOpen: true,
        openTurnId: TURN,
      }),
    );
    // The order the store sees, write by write: when the answer lands in the
    // transcript and when the queue head leaves the queue.
    const order: string[] = [];
    const unsubscribe = activeChatsStore.subscribe(() => {
      const current = activeChatsStore.getSnapshot()[CONVERSATION];
      if (
        !order.includes('answer') &&
        (current?.messages ?? []).some(
          (message) =>
            message.role === 'assistant' &&
            message.content.includes('Answer to the running turn.'),
        )
      )
        order.push('answer');
      if (!order.includes('head-taken') && current?.queuedMessages[0] !== 'B1')
        order.push('head-taken');
    });
    try {
      deliverEvent(API, turnCompleted(), closed(111));
    } finally {
      unsubscribe();
    }
    expect(order).toEqual(['answer', 'head-taken']);
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
  });
});

describe('#2309 "Send now" when the automatic drain will not come', () => {
  test('a delayed Stop denial cannot change the replacement execution or report its queue as refused', async () => {
    let denyStop!: (error: Error) => void;
    mocks.interruptOrchestrationTurn.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          denyStop = reject;
        }),
    );
    chatWithQueue(['keep this follow-up', 'and its successor'], CHILD);
    connect(API, open(140));
    const mounted = render(<Queue apiBase={API} />);
    fireEvent.click(screen.getByRole('button', { name: /pending messages?/ }));
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send pending message 1 now' }),
      );
      await vi.dynamicImportSettled();
    });
    expect(mocks.interruptOrchestrationTurn).toHaveBeenCalledExactlyOnceWith({
      threadId: CHILD,
      turnId: TURN,
      apiBase: API,
    });
    expect(chat().queueSendNowPending).toBe(true);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    const queuedIdentity = chat().queuedMessageMetadata;

    const replacementSession = `${CONVERSATION}:session:replacement`;
    const replacementTurn = `${TURN}-replacement`;
    const replacementActivity: ConversationTurnActivity = {
      ...open(141),
      openTurn: {
        threadId: replacementSession,
        turnId: replacementTurn,
        startedAt: '2026-09-22T19:00:00.000Z',
      },
    };
    act(() =>
      deliverSnapshot(API, {
        sessions: [
          {
            provider: 'claude',
            threadId: CONVERSATION,
            currentSessionId: replacementSession,
            status: 'running',
            hasActiveTurn: true,
            conversationActivity: replacementActivity,
          },
          {
            provider: 'claude',
            threadId: replacementSession,
            status: 'running',
            hasActiveTurn: true,
            conversationActivity: replacementActivity,
          },
        ],
      }),
    );
    expect(chat().currentSessionId).toBe(replacementSession);
    expect(chat().conversationActivity?.openTurn?.turnId).toBe(replacementTurn);
    await act(async () => {
      denyStop(new Error('Old execution no longer permits interruption'));
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().currentSessionId).toBe(replacementSession);
    expect(chat().conversationActivity?.openTurn?.turnId).toBe(replacementTurn);
    expect(chat().queuedMessages).toEqual([
      'keep this follow-up',
      'and its successor',
    ]);
    expect(chat().queuedMessageMetadata).toEqual(queuedIdentity);
    expect(chat().queueSendNowPending).toBe(false);
    expect(
      screen
        .getByRole('button', { name: 'Send pending message 1 now' })
        .hasAttribute('disabled'),
    ).toBe(false);
    const feedback = (chat().ephemeralMessages ?? []).map(
      (message) => message.content,
    );
    mounted.unmount();
    expect(
      feedback.some((message) =>
        message.includes('Old execution no longer permits interruption'),
      ),
    ).toBe(false);
  });

  test('a Stop on another device, seen after a reconnect: nothing is sent, "Send now" is offered, and one click sends exactly one', async () => {
    chatWithQueue(['after the stop', 'and this later'], CHILD);
    connect(API, open(50));
    render(<Queue apiBase={API} />);
    fireEvent.click(screen.getByRole('button', { name: /pending messages?/ }));
    expect(
      screen.queryByRole('button', { name: /Send pending message 1 now/ }),
    ).not.toBeNull();

    act(() => deliverEvent(API, turnAborted(), closed(51)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(chat().queuedMessages).toEqual(['after the stop', 'and this later']);

    const sendNow = screen.getByRole('button', {
      name: 'Send pending message 1 now',
    });
    expect(sendNow.textContent).toBe('Send now');
    await act(async () => {
      fireEvent.click(sendNow);
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      message: 'after the stop',
      apiBase: API,
    });
    expect(chat().queuedMessages).toEqual(['and this later']);
  });

  test('silence never interrupts by itself; an explicit Send now stops the exact active turn before sending', async () => {
    chatWithQueue(['waiting'], CHILD);
    connect(API, open(60));
    render(<Queue apiBase={API} />);
    fireEvent.click(screen.getByRole('button', { name: /pending messages?/ }));
    act(() =>
      activeChatsStore.applyConversationActivity(
        open(60, {
          progressSilence: {
            detectedAt: '2026-09-22T19:10:00.000Z',
            windowMs: 600_000,
            silentSinceEventAt: '2026-09-22T19:00:00.000Z',
            provider: 'claude',
          },
        }),
      ),
    );
    expect(mocks.interruptOrchestrationTurn).not.toHaveBeenCalled();
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send pending message 1 now' }),
      );
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.interruptOrchestrationTurn).toHaveBeenCalledExactlyOnceWith({
      threadId: CHILD,
      turnId: TURN,
      apiBase: API,
    });
    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      message: 'waiting',
    });
  });

  test('a silent turn, then Stop: once the turn has ended "Send now" is offered, and one click sends exactly one', async () => {
    chatWithQueue(['after the silent turn', 'later'], CHILD);
    connect(
      API,
      open(64, {
        progressSilence: {
          detectedAt: '2026-09-22T19:10:00.000Z',
          windowMs: 600_000,
          silentSinceEventAt: '2026-09-22T19:00:00.000Z',
          provider: 'claude',
        },
      }),
    );
    render(<Queue apiBase={API} />);
    fireEvent.click(screen.getByRole('button', { name: /pending messages?/ }));
    expect(
      screen.queryByRole('button', { name: /Send pending message 1 now/ }),
    ).not.toBeNull();

    // The stall notice's Stop ends the turn; its turn.aborted closes the record.
    act(() => deliverEvent(API, turnAborted(), closed(65)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Send pending message 1 now',
        }),
      );
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchForeground.mock.calls[0]?.[0]).toMatchObject({
      message: 'after the silent turn',
      apiBase: API,
    });
    expect(chat().queuedMessages).toEqual(['later']);
  });
});

describe('#2309 explicit sends are never held back silently', () => {
  test('Retry sends while the record still shows a turn open', async () => {
    chatWithQueue(['retry me'], CHILD);
    connect(API, open(70));
    act(() =>
      activeChatsStore.updateChat(CONVERSATION, {
        queuedMessageFailure: { message: 'engine paused', at: 1 },
      }),
    );
    drainQueuedMessageOnTurnCompleted(API, CONVERSATION, true, true);
    await vi.advanceTimersByTimeAsync(200);
    // The drain makes the message durable (an async outbox step) before it
    // dispatches.
    await vi.waitFor(() =>
      expect(mocks.dispatchForeground).toHaveBeenCalledTimes(1),
    );
  });

  test('an explicit send that cannot go says why in the chat', () => {
    chatWithQueue(['being edited'], CHILD);
    act(() =>
      activeChatsStore.updateChat(CONVERSATION, { isEditingQueue: true }),
    );
    connect(API, closed(80));
    drainQueuedMessageOnTurnCompleted(API, CONVERSATION, true, true);
    expect(mocks.dispatchForeground).not.toHaveBeenCalled();
    expect(
      (chat().ephemeralMessages ?? []).map((message) => message.content),
    ).toContain('Finish editing the queued message first, then send it.');
  });
});
