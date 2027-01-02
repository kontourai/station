/** @vitest-environment jsdom */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  TURN_INTERRUPTED_CONTINUE_PROMPT,
  TURN_INTERRUPTED_MESSAGE,
} from '@kontourai/station-shared/runtime-event-projection';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';
import {
  hydrateActiveChats,
  serializeActiveChats,
} from '../contexts/active-chats-state';
import type { ChatSession } from '../types';

const fetchCapability = vi.fn();
const fetchWindow = vi.fn();
const fetchConversationWindow = vi.fn();
const invalidateCapability = vi.fn();
// Models the SDK budget contract the production module owns: three automatic
// recoveries per host/session, replenished only by an explicit reset. An
// always-true mock here silently disables the cap the recovery tests assert.
const recoveryBudget = new Map<string, number>();
const claimRecovery = vi.fn((apiBase: string, sessionId: string) => {
  const key = `${apiBase}\u0000${sessionId}`;
  const used = recoveryBudget.get(key) ?? 0;
  if (used >= 3) return false;
  recoveryBudget.set(key, used + 1);
  return true;
});
const resetRecovery = vi.fn((apiBase: string, sessionId: string) => {
  recoveryBudget.delete(`${apiBase}\u0000${sessionId}`);
});

vi.mock('@kontourai/station-sdk', async () => ({
  extractUIBlocks: (
    await import('../../../packages/sdk/src/query-domains/uiBlocks')
  ).extractUIBlocks,
  // station#2236: the checkpoints fetch rides the SDK authenticated
  // transport. The mock delegates to the test's stubbed global fetch with
  // the SDK's call shape so these tests keep asserting behavior, not the
  // transport's internals. Async like the real getJson: a stub fetch that
  // returns undefined must reject (caught -> empty), not throw
  // synchronously out of the effect.
  getJson: async (url: string, opts?: { signal?: AbortSignal }) =>
    (globalThis.fetch as typeof fetch)(
      url,
      opts?.signal ? { method: 'GET', signal: opts.signal } : { method: 'GET' },
    ),
  readEnvelopeOrThrow: (await import('../../../packages/sdk/src/client/http'))
    .readEnvelopeOrThrow,
  fetchSessionEventWindowCapability: (...args: unknown[]) =>
    fetchCapability(...args),
  claimSessionEventWindowCapabilityRecovery: (...args: unknown[]) =>
    claimRecovery(...(args as [string, string])),
  fetchOrchestrationSessionEventWindow: (...args: unknown[]) =>
    fetchWindow(...args),
  fetchOrchestrationConversationEventWindow: (...args: unknown[]) =>
    fetchConversationWindow(...args),
  resetSessionEventWindowCapabilityRecovery: (...args: unknown[]) =>
    resetRecovery(...(args as [string, string])),
  resetSessionEventWindowCapabilityCache: vi.fn(),
  invalidateSessionEventWindowCapabilityCache: (...args: unknown[]) =>
    invalidateCapability(...args),
  SESSION_EVENT_WINDOW_CAPABILITY_RETRY_MS: 30_000,
  SESSION_EVENT_WINDOW_UNSUPPORTED_RETRY_MS: 60_000,
}));

import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import {
  handleOrchestrationEvent,
  settleSemanticDeliveryBuffer,
} from '../hooks/orchestration/eventHandlers';
import {
  clearSequencedLiveEvents,
  raiseSequencedLiveFloor,
  recordSequencedLiveEvent,
  resetSequencedLiveEventsForTests,
} from '../hooks/orchestration/sequencedLiveEvents';
import { setStreamConnectionState } from '../hooks/orchestration/streamConnectionState';
import {
  clearTranscriptWindowCache,
  readTranscriptWindow,
  transcriptWindowCacheKey,
} from '../hooks/orchestration/transcriptWindowCache';
import { handleTurnStartedEvent } from '../hooks/orchestration/turnHandlers';
import {
  HISTORY_TRANSPORT_RETRY_DELAYS_MS,
  useActiveChatTranscript,
} from '../hooks/orchestration/useActiveChatTranscript';
import { buildOutgoingUserMessage } from '../hooks/useActiveChatSessions.helpers';
import { deviceSettingsStore } from '../lib/device-settings-store';

const baseSession = {
  id: 'thread-1',
  messages: [],
  orchestrationSessionStarted: true,
  orchestrationHistoryRevision: 0,
} as unknown as ChatSession;

const event = (eventId: string, method: string, fields = {}) => ({
  sequence: Number(eventId.replace(/\D/gu, '')) || 1,
  event: {
    eventId,
    method,
    provider: 'codex',
    threadId: 'thread-1',
    createdAt: `2026-08-09T00:00:${eventId.replace(/\D/gu, '').padStart(2, '0')}.000Z`,
    ...fields,
  },
});

describe('useActiveChatTranscript', () => {
  test('a later terminal settles the recovered partial reply in the open chat', async () => {
    const apiBase = 'http://unknown-outcome.test';
    const identity = { turnId: 'accepted', invocationId: 'sent' };
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 3,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { ...identity, prompt: 'Review' }),
        event('e2', 'content.text-delta', { ...identity, delta: 'Partial' }),
        event('e3', 'session.state-changed', {
          ...identity,
          sessionId: baseSession.id,
          sessionState: 'blocked',
          from: 'running',
          to: 'review_pending',
          turnObservationLost: {
            boundaryId: 'boundary',
            providerTurnId: identity.turnId,
            invocationId: identity.invocationId,
          },
        }),
      ],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript(apiBase, baseSession),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.openTurnProjected).toBe(false);
    expect(result.current.messages).toMatchObject([
      { role: 'user', content: 'Review' },
      { role: 'assistant', content: 'Partial' },
      { role: 'system', turnObservationLost: true },
    ]);
    const terminal = event('e4', 'turn.completed', {
      ...identity,
      outputText: 'Partial answer',
      finishReason: 'stop',
    });
    act(() =>
      recordSequencedLiveEvent(
        apiBase,
        terminal.event as Parameters<typeof recordSequencedLiveEvent>[1],
        terminal.sequence,
      ),
    );
    await waitFor(() =>
      expect(result.current.messages).toMatchObject([
        { role: 'user', content: 'Review' },
        {
          role: 'assistant',
          content: 'Partial answer',
          turnEnded: 'completed',
        },
      ]),
    );
    expect(result.current.openTurnProjected).toBe(false);
  });

  test('loaded pages are history, while arrivals in the open chat keep entry motion', async () => {
    const apiBase = 'http://entry-motion.test';
    const first = event('e3', 'turn.started', {
      turnId: 'existing',
      prompt: 'Existing question',
    });
    const completed = event('e4', 'turn.completed', {
      turnId: 'existing',
      outputText: 'Existing answer',
    });
    const incoming = event('e5', 'turn.started', {
      turnId: 'arriving',
      prompt: 'New question',
    });
    const answer = event('e6', 'turn.completed', {
      turnId: 'arriving',
      outputText: 'New answer',
    });
    const publish = (frame: ReturnType<typeof event>) =>
      recordSequencedLiveEvent(
        apiBase,
        frame.event as Parameters<typeof recordSequencedLiveEvent>[1],
        frame.sequence,
      );
    publish(first);
    publish(completed);
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 4,
      hasMore: true,
      nextCursor: 'older',
      events: [first, completed],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript(apiBase, baseSession),
    );
    const isHistory = (text: string) =>
      result.current.messages.find((message) => message.content === text)
        ?.historyEntry === true;
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(isHistory('Existing question')).toBe(true);
    expect(isHistory('Existing answer')).toBe(true);

    act(() => {
      publish(incoming);
      publish(answer);
    });
    expect(result.current.messages.map((message) => message.content)).toEqual([
      'Existing question',
      'Existing answer',
      'New question',
      'New answer',
    ]);
    expect(isHistory('New question')).toBe(false);
    expect(isHistory('New answer')).toBe(false);

    const earlier = [
      event('e1', 'turn.started', {
        turnId: 'older',
        prompt: 'Earlier question',
      }),
      event('e2', 'turn.completed', {
        turnId: 'older',
        outputText: 'Earlier answer',
      }),
    ];
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 4,
      hasMore: false,
      events: earlier,
    });
    await act(async () => result.current.loadOlder());
    expect(isHistory('Earlier question')).toBe(true);
    expect(isHistory('Earlier answer')).toBe(true);
    expect(isHistory('New question')).toBe(false);
    expect(isHistory('New answer')).toBe(false);

    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 6,
      hasMore: false,
      events: [first, completed, incoming, answer],
    });
    await act(async () => result.current.reload());
    expect(isHistory('New question')).toBe(false);
    expect(isHistory('New answer')).toBe(false);
  });

  test('a newly discovered predecessor contributes buffered history and later live frames', async () => {
    const apiBase = 'http://lineage.test';
    const publish = (threadId: string, sequence: number, prompt: string) =>
      recordSequencedLiveEvent(
        apiBase,
        {
          method: 'turn.started',
          eventId: `start-${sequence}`,
          turnId: `turn-${sequence}`,
          provider: 'codex',
          threadId,
          createdAt: '2026-09-24T00:00:00.000Z',
          prompt,
        },
        sequence,
      );
    publish('unrelated', 3, 'Other');
    const page = {
      protocolVersion: 1,
      watermark: 0,
      hasMore: false,
      events: [],
    };
    fetchWindow.mockResolvedValueOnce(page);
    const { result } = renderHook(() =>
      useActiveChatTranscript(apiBase, baseSession),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    act(() => publish('predecessor', 2, 'Earlier'));
    expect(result.current.messages).toEqual([]);
    fetchWindow.mockResolvedValueOnce({
      ...page,
      sessionLineage: [{ sessionId: 'predecessor' }],
    });
    await act(async () => result.current.reload());
    expect(result.current.messages).toMatchObject([
      { content: 'Earlier', historyEntry: true },
    ]);
    act(() => publish('predecessor', 4, 'Later'));
    expect(result.current.messages.map((row) => row.content)).toEqual([
      'Earlier',
      'Later',
    ]);
    expect(result.current.messages.at(-1)?.historyEntry).not.toBe(true);
  });

  test('an open that moves the chat forward is not undone by its settled transcript', async () => {
    const id = 'adoption-conversation';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Child adoption',
      conversationId: id,
      orchestrationSessionStarted: true,
    });
    activeChatsStore.updateChat(id, {
      currentSessionId: 'first-child',
      conversationOpenPending: false,
    });
    const session = () =>
      ({
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      }) as ChatSession;
    let readable = 'first-child';
    let tail = readable;
    fetchConversationWindow.mockImplementation(async () => ({
      protocolVersion: 1,
      conversationId: id,
      currentSessionId: tail,
      session: { threadId: readable },
      events: [],
      hasMore: false,
      watermark: 2,
    }));
    const view = renderHook(
      ({ chat }) => useActiveChatTranscript('http://station.test', chat),
      { initialProps: { chat: session() } },
    );
    try {
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      activeChatsStore.updateChat(id, {
        currentSessionId: 'second-child',
        conversationOpenPending: false,
      });
      view.rerender({ chat: session() });
      expect(activeChatsStore.getSnapshot()[id]).toMatchObject({
        currentSessionId: 'second-child',
        conversationOpenPending: false,
      });

      readable = 'second-child';
      tail = 'third-child';
      await act(async () => view.result.current.reload());
      expect(activeChatsStore.getSnapshot()[id]).toMatchObject({
        currentSessionId: 'second-child',
        conversationOpenPending: false,
      });

      readable = 'third-child';
      await act(async () => view.result.current.reload());
      expect(activeChatsStore.getSnapshot()[id]).toMatchObject({
        currentSessionId: 'third-child',
        conversationOpenPending: true,
      });
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });

  test('a settled receiver window retains readable text across reload without feeding it into live messages', async () => {
    const station = conversationConnection('relay');
    activeChatsStore.initChat('thread-1', {
      agentSlug: 'agent',
      agentName: 'Agent',
      title: 'Remote',
      conversationId: 'thread-1',
      stationBinding: station.binding,
      orchestrationSessionStarted: true,
    });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 3,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Question' }),
        event('e2', 'content.text-delta', {
          turnId: 'turn-1',
          itemId: 'answer',
          delta: 'Retained receiver answer.',
        }),
        event('e3', 'turn.completed', { turnId: 'turn-1' }),
      ],
    });
    const session = {
      ...baseSession,
      ...activeChatsStore.getSnapshot()['thread-1'],
    } as ChatSession;
    const view = renderHook(
      () => useActiveChatTranscript(station.targetApiBase, session),
      {
        wrapper: ({ children }) =>
          createElement(ConversationConnectionProvider, {
            value: {
              apiBase: station.targetApiBase,
              requestScope: {
                ...station.requestScope,
                isCurrent: station.isCurrent,
              },
              station,
            },
            children,
          }),
      },
    );
    try {
      await waitFor(() =>
        expect(
          activeChatsStore.getSnapshot()['thread-1'].retainedTranscript
            ?.messages,
        ).toContainEqual({
          role: 'assistant',
          content: 'Retained receiver answer.',
        }),
      );
      const restored = hydrateActiveChats(
        serializeActiveChats(activeChatsStore.getSnapshot()),
      )['thread-1'];
      expect(restored.retainedTranscript?.messages).toContainEqual({
        role: 'assistant',
        content: 'Retained receiver answer.',
      });
      expect(restored.messages ?? []).toEqual([]);
    } finally {
      view.unmount();
      activeChatsStore.removeChat('thread-1');
    }
  });
  test('a fresh mid-turn mount stitches the window with a later live delta', async () => {
    const id = 'fresh-mid-turn';
    const apiBase = 'http://fresh-mid-turn.test';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Fresh mount',
      conversationId: id,
      orchestrationSessionStarted: true,
    });
    activeChatsStore.updateChat(id, {
      conversationActivity: {
        conversationId: id,
        asOfSequence: 2,
        openTurn: {
          turnId: 'turn-fresh',
          threadId: id,
          startedAt: '2026-09-24T00:00:00.000Z',
        },
      },
      orchestrationTurnOpen: true,
    });
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        {
          ...event('e1', 'turn.started', {
            threadId: id,
            turnId: 'turn-fresh',
            prompt: 'Question',
          }),
          sequence: 1,
        },
        {
          ...event('e2', 'content.text-delta', {
            threadId: id,
            turnId: 'turn-fresh',
            itemId: 'answer',
            delta: 'A',
          }),
          sequence: 2,
        },
      ],
    });
    recordSequencedLiveEvent(
      apiBase,
      {
        ...event('e3', 'content.text-delta', {
          threadId: id,
          turnId: 'turn-fresh',
          itemId: 'answer',
          delta: 'B',
        }).event,
      } as Parameters<typeof recordSequencedLiveEvent>[1],
      3,
    );
    const session = {
      ...baseSession,
      ...activeChatsStore.getSnapshot()[id],
      id,
    } as ChatSession;
    let renders = 0;
    const view = renderHook(() => {
      renders++;
      return useActiveChatTranscript(apiBase, session);
    });
    try {
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      expect(view.result.current.openTurnProjected).toBe(true);
      expect(
        view.result.current.messages
          .filter((row) => row.role === 'assistant')
          .map((row) => row.content)
          .join(''),
      ).toBe('AB');
      const beforeUnrelated = renders;
      const messages = view.result.current.messages;
      const events = view.result.current.events;
      act(() =>
        recordSequencedLiveEvent(
          apiBase,
          {
            ...event('e4', 'content.text-delta', {
              threadId: 'another-thread',
              delta: 'unrelated',
            }).event,
          } as Parameters<typeof recordSequencedLiveEvent>[1],
          4,
        ),
      );
      expect(renders).toBe(beforeUnrelated);
      expect(view.result.current.messages).toBe(messages);
      expect(view.result.current.events).toBe(events);
      // A sequenced frame is available for recovery immediately, even while
      // this device withholds it from the projected transcript.
      const settings = deviceSettingsStore.get('featureSettings');
      const deliver = (position: number, delta: string) =>
        handleOrchestrationEvent(
          apiBase,
          {
            eventId: `e${position}`,
            provider: 'codex',
            createdAt: '2026-09-24T00:00:01.000Z',
            method: 'content.text-delta',
            threadId: id,
            turnId: 'turn-fresh',
            itemId: 'answer',
            delta,
          },
          undefined,
          undefined,
          position,
        );
      try {
        act(() => {
          deviceSettingsStore.set('featureSettings', {
            ...settings,
            bufferedDelivery: true,
          });
          deliver(5, 'C');
          deliver(6, 'D');
        });
        expect(
          view.result.current.events
            .slice(-2)
            .map(({ event }) => event.eventId),
        ).toEqual(['e5', 'e6']);
        expect(
          view.result.current.messages.find((row) => row.role === 'assistant')
            ?.content,
        ).toBe('AB');
        act(() => settleSemanticDeliveryBuffer(apiBase, false));
        await waitFor(() =>
          expect(
            view.result.current.messages.find((row) => row.role === 'assistant')
              ?.content,
          ).toBe('ABCD'),
        );
        act(() => {
          deliver(7, 'discard');
          settleSemanticDeliveryBuffer(apiBase, true);
        });
        expect(
          view.result.current.messages.find((row) => row.role === 'assistant')
            ?.content,
        ).toBe('ABCD');
      } finally {
        act(() => deviceSettingsStore.set('featureSettings', settings));
      }
      act(() => clearSequencedLiveEvents(apiBase));
      expect(
        view.result.current.messages.find((row) => row.role === 'assistant')
          ?.content,
      ).toBe('A');
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });
  // Navigating back to a streaming chat re-reads the newest window, which is
  // capped: a long turn comes back as its `turn.started` plus its tail. The
  // live frames this document already holds for the middle of the turn must
  // fill that gap, not be dropped as older than the page's watermark.
  test('a remount mid-stream keeps live frames the capped window left out', async () => {
    const id = 'remount-gap';
    const apiBase = 'http://remount-gap.test';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Remount gap',
      conversationId: id,
      orchestrationSessionStarted: true,
    });
    activeChatsStore.updateChat(id, {
      conversationActivity: {
        conversationId: id,
        asOfSequence: 6,
        openTurn: {
          turnId: 'turn-gap',
          threadId: id,
          startedAt: '2026-09-24T00:00:00.000Z',
        },
      },
      orchestrationTurnOpen: true,
    });
    const delta = (sequence: number, text: string) => ({
      ...event(`e${sequence}`, 'content.text-delta', {
        threadId: id,
        turnId: 'turn-gap',
        itemId: 'answer',
        delta: text,
      }),
      sequence,
    });
    const streamed = [
      delta(2, 'A'),
      delta(3, 'B'),
      delta(4, 'C'),
      delta(5, 'D'),
      delta(6, 'E'),
    ];
    for (const item of streamed)
      recordSequencedLiveEvent(
        apiBase,
        item.event as Parameters<typeof recordSequencedLiveEvent>[1],
        item.sequence,
      );
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 6,
      hasMore: true,
      events: [
        {
          ...event('e1', 'turn.started', {
            threadId: id,
            turnId: 'turn-gap',
            prompt: 'Question',
          }),
          sequence: 1,
        },
        delta(5, 'D'),
        delta(6, 'E'),
      ],
    });
    const session = {
      ...baseSession,
      ...activeChatsStore.getSnapshot()[id],
      id,
    } as ChatSession;
    const view = renderHook(() => useActiveChatTranscript(apiBase, session));
    try {
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      expect(
        view.result.current.messages
          .filter((row) => row.role === 'assistant')
          .map((row) => row.content)
          .join(''),
      ).toBe('ABCDE');
      expect(view.result.current.events.map((item) => item.sequence)).toEqual([
        1, 2, 3, 4, 5, 6,
      ]);
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
      resetSequencedLiveEventsForTests();
    }
  });
  // Page load during a streaming turn. The window read is served at its
  // watermark; the stream's first connect is served later, and its snapshot
  // delivers no events: only what comes after the snapshot's cursor arrives
  // live. Events between the two are in neither source until something
  // re-reads the window.
  test('a window served before the stream snapshot is re-read for the events between them', async () => {
    const id = 'first-attach';
    const apiBase = 'http://first-attach.test';
    const openTurn = {
      turnId: 'turn-attach',
      threadId: id,
      startedAt: '2026-09-24T00:00:00.000Z',
    };
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'First attach',
      conversationId: id,
      orchestrationSessionStarted: true,
    });
    activeChatsStore.updateChat(id, {
      conversationActivity: { conversationId: id, asOfSequence: 3, openTurn },
      orchestrationTurnOpen: true,
    });
    const started = {
      ...event('e1', 'turn.started', {
        threadId: id,
        turnId: 'turn-attach',
        prompt: 'Question',
      }),
      sequence: 1,
    };
    const delta = (sequence: number, text: string) => ({
      ...event(`e${sequence}`, 'content.text-delta', {
        threadId: id,
        turnId: 'turn-attach',
        itemId: 'answer',
        delta: text,
      }),
      sequence,
    });
    const answer = (view: {
      result: { current: ReturnType<typeof useActiveChatTranscript> };
    }) =>
      view.result.current.messages
        .filter((row) => row.role === 'assistant')
        .map((row) => row.content)
        .join('');
    fetchWindow.mockReset();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow.mockImplementation((...args: unknown[]) =>
      fetchWindow(...args),
    );
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 3,
      hasMore: false,
      events: [started, delta(2, 'A'), delta(3, 'B')],
    });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 6,
      hasMore: false,
      events: [
        started,
        delta(2, 'A'),
        delta(3, 'B'),
        delta(4, 'C'),
        delta(5, 'D'),
        delta(6, 'E'),
      ],
    });
    const session = () =>
      ({
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      }) as ChatSession;
    const view = renderHook(
      ({ chat }) => useActiveChatTranscript(apiBase, chat),
      { initialProps: { chat: session() } },
    );
    try {
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      expect(answer(view)).toBe('AB');
      expect(fetchWindow).toHaveBeenCalledTimes(1);

      // The stream's first snapshot is served at cursor 5, where this
      // conversation's newest event also is; frame 6 then arrives live.
      act(() => {
        raiseSequencedLiveFloor(apiBase, 5);
        activeChatsStore.updateChat(id, {
          conversationActivity: {
            conversationId: id,
            asOfSequence: 5,
            openTurn,
          },
        });
        const live = delta(6, 'E');
        recordSequencedLiveEvent(
          apiBase,
          live.event as Parameters<typeof recordSequencedLiveEvent>[1],
          live.sequence,
        );
      });
      view.rerender({ chat: session() });

      await waitFor(() => expect(answer(view)).toBe('ABCDE'));
      expect(fetchWindow).toHaveBeenCalledTimes(2);
      // The transcript on screen is never blanked for this read.
      expect(view.result.current.catchingUp).toBe(false);
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
      resetSequencedLiveEventsForTests();
    }
  });
  // The snapshot's cursor is the Station's head; a window's watermark is its
  // own conversation's newest event. For a conversation at rest the second is
  // lower than the first for good, so comparing them alone would re-read, and
  // hold, every idle conversation.
  test('a conversation at rest below the stream snapshot cursor is neither re-read nor held', async () => {
    const id = 'at-rest-below-snapshot';
    const apiBase = 'http://at-rest-below-snapshot.test';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'At rest',
      conversationId: id,
      orchestrationSessionStarted: true,
    });
    activeChatsStore.updateChat(id, {
      conversationActivity: { conversationId: id, asOfSequence: 2 },
    });
    fetchWindow.mockReset();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow.mockImplementation((...args: unknown[]) =>
      fetchWindow(...args),
    );
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        {
          ...event('e1', 'turn.started', {
            threadId: id,
            turnId: 'done',
            prompt: 'Question',
          }),
          sequence: 1,
        },
        {
          ...event('e2', 'turn.completed', {
            threadId: id,
            turnId: 'done',
            outputText: 'Answer',
          }),
          sequence: 2,
        },
      ],
    });
    const session = {
      ...baseSession,
      ...activeChatsStore.getSnapshot()[id],
      id,
    } as ChatSession;
    const view = renderHook(() => useActiveChatTranscript(apiBase, session));
    try {
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      // Other conversations took the Station's head to 5,000.
      act(() => raiseSequencedLiveFloor(apiBase, 5_000));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(fetchWindow).toHaveBeenCalledTimes(1);
      expect(view.result.current.catchingUp).toBe(false);
      expect(view.result.current.messages.map((row) => row.content)).toContain(
        'Answer',
      );
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
      resetSequencedLiveEventsForTests();
    }
  });
  test.each(['before mount', 'from unrelated traffic while mounted'])(
    'eviction %s holds the transcript until a newer window loads',
    async (when) => {
      const id = 'overflow-window';
      const apiBase = 'http://station-overflow.test';
      const mounted = when !== 'before mount';
      const publish = (sequence: number) =>
        recordSequencedLiveEvent(
          apiBase,
          {
            eventId: `overflow-${sequence}`,
            provider: 'codex',
            threadId: mounted ? 'another-thread' : id,
            createdAt: '2026-09-24T00:00:00.000Z',
            method: 'content.text-delta',
            itemId: 'answer',
            delta: 'x',
          },
          sequence,
        );
      for (let sequence = 1; sequence <= 2048; sequence++) publish(sequence);
      if (!mounted) publish(2049);
      fetchWindow.mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 0,
        hasMore: false,
        events: [],
      });
      let resolveReload: ((value: unknown) => void) | undefined;
      fetchWindow.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );
      const session = {
        ...baseSession,
        id,
        orchestrationSessionStarted: true,
      } as ChatSession;
      const view = renderHook(() => useActiveChatTranscript(apiBase, session));
      try {
        if (mounted) {
          await waitFor(() => expect(view.result.current.settled).toBe(true));
          expect(view.result.current.catchingUp).toBe(false);
          expect(fetchWindow).toHaveBeenCalledTimes(1);
          act(() => publish(2049));
        }
        await waitFor(() => expect(resolveReload).toBeDefined());
        expect(view.result.current.catchingUp).toBe(true);
        expect(view.result.current.messages).toEqual([]);
        await act(async () =>
          resolveReload?.({
            protocolVersion: 1,
            watermark: 2050,
            hasMore: false,
            events: [
              event('e2050', 'turn.completed', {
                createdAt: '2026-09-24T00:00:01.000Z',
                threadId: id,
                turnId: 'overflow-turn',
                outputText: 'Done',
              }),
            ],
          }),
        );
        await waitFor(() => expect(view.result.current.catchingUp).toBe(false));
        expect(view.result.current.messages.at(-1)?.content).toBe('Done');
      } finally {
        view.unmount();
      }
    },
  );
  test('a fallback revision hides stale transcript until its new window settles', async () => {
    const id = 'catching-up-turn';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Catch up',
      orchestrationSessionStarted: true,
    });
    const firstPage = {
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        {
          ...event('e1', 'turn.started', {
            threadId: id,
            turnId: 'old',
            prompt: 'Old question',
          }),
          sequence: 1,
        },
        {
          ...event('e2', 'turn.completed', {
            threadId: id,
            turnId: 'old',
            outputText: 'Old answer',
          }),
          sequence: 2,
        },
      ],
    };
    fetchWindow.mockResolvedValueOnce(firstPage);
    const session = () =>
      ({
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      }) as ChatSession;
    const view = renderHook(
      ({ chat }) => useActiveChatTranscript('http://station.test', chat),
      {
        initialProps: { chat: session() },
      },
    );
    try {
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      expect(
        view.result.current.messages.map((message) => message.content),
      ).toContain('Old answer');
      let resolveReload: ((value: typeof firstPage) => void) | undefined;
      fetchWindow.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );
      act(() =>
        activeChatsStore.updateChat(id, { orchestrationHistoryRevision: 1 }),
      );
      view.rerender({ chat: session() });
      expect(view.result.current.catchingUp).toBe(true);
      expect(view.result.current.messages).toEqual([]);
      await waitFor(() => expect(resolveReload).toBeDefined());
      await act(async () =>
        resolveReload?.({
          ...firstPage,
          watermark: 3,
          events: [
            ...firstPage.events,
            {
              ...event('e3', 'turn.started', {
                threadId: id,
                turnId: 'new',
                prompt: 'New question',
              }),
              sequence: 3,
            },
          ],
        }),
      );
      await waitFor(() => expect(view.result.current.catchingUp).toBe(false));
      expect(
        view.result.current.messages.map((message) => message.content),
      ).toContain('New question');
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });
  describe('a superseded open turn whose start was never read', () => {
    const id = 'thread-1';
    const failed = [
      event('e2', 'content.text-delta', { turnId: 'old', delta: 'Partial' }),
      event('e3', 'runtime.error', { turnId: 'old', message: 'Failed' }),
    ];
    const cutOff = [
      event('e2', 'content.text-delta', { turnId: 'old', delta: 'Partial' }),
      event('e3', 'session.state-changed', {
        from: 'running',
        to: 'errored',
        interruptedTurnBoundary: { boundaryId: 'boundary' },
      }),
    ];
    const steered = [
      event('e1', 'turn.started', { turnId: 'old', prompt: 'Q' }),
      event('e2', 'content.text-delta', { turnId: 'old', delta: 'Partial' }),
      event('e3', 'turn.started', {
        turnId: 'old',
        prompt: 'Steer',
        inputKind: 'steer',
      }),
      event('e4', 'turn.completed', { turnId: 'old' }),
    ];
    const text = event('e6', 'content.text-delta', {
      turnId: 'open',
      itemId: 'msg',
      delta: 'New reply',
    });
    const tool = event('e6', 'tool.started', {
      turnId: 'open',
      toolCallId: 'call',
      toolName: 'Bash',
    });
    const progress = event('e6', 'tool.progress', {
      turnId: 'open',
      toolCallId: 'call',
      message: 'Still going',
    });

    async function shownInRows(
      events: unknown[],
      patch: Record<string, unknown> = {},
    ) {
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 9,
        hasMore: true,
        events,
      });
      const session = {
        ...baseSession,
        id,
        orchestrationTurnOpen: true,
        openTurnShellSuperseded: true,
        openTurnId: 'open',
        ...patch,
      } as unknown as ChatSession;
      const view = renderHook(() =>
        useActiveChatTranscript('http://superseded.test', session),
      );
      try {
        await waitFor(() => expect(view.result.current.settled).toBe(true));
        return {
          shown: view.result.current.openTurnProjected,
          rows: view.result.current.messages.map((row) => row.content),
        };
      } finally {
        view.unmount();
      }
    }

    test.each([
      ['failed', failed],
      ['was cut off by a restart', cutOff],
      ['was steered and said nothing more', steered],
    ])('an earlier turn that %s does not hide the live row', async (_, old) => {
      for (const openTurnId of ['open', undefined]) {
        const quiet = await shownInRows(old, { openTurnId });
        expect(quiet.rows.join()).toContain('Partial');
        expect(quiet.shown).toBe(false);
        // Progress on a tool whose start was missed makes no row either.
        expect(
          (await shownInRows([...old, progress], { openTurnId })).shown,
        ).toBe(false);
      }
    });

    test.each([
      ['text', text],
      ['a tool call', tool],
    ])('%s of the open turn is drawn once, by the rows', async (_, own) => {
      for (const old of [[], failed, cutOff, steered])
        expect((await shownInRows([...old, own])).shown).toBe(true);
    });

    const serverSays = (turnId: string) => ({
      openTurnId: turnId,
      conversationActivity: { openTurn: { turnId, threadId: id } },
    });

    test('a tool that outlives its turn does not hide the next turn’s live row', async () => {
      const old = [
        event('e1', 'turn.started', { turnId: 'old', prompt: 'Q' }),
        event('e2', 'tool.started', {
          turnId: 'old',
          toolCallId: 'late',
          toolName: 'Bash',
        }),
        event('e3', 'turn.completed', { turnId: 'old', outputText: 'A' }),
        event('e4', 'tool.completed', {
          turnId: 'old',
          toolCallId: 'late',
          toolName: 'Bash',
          status: 'success',
        }),
      ];
      for (const openTurnId of ['open', undefined]) {
        expect((await shownInRows(old, { openTurnId })).shown).toBe(false);
        expect((await shownInRows([...old, text], { openTurnId })).shown).toBe(
          true,
        );
      }
    });

    test('text of an ended turn that named no turn does not hide the live row', async () => {
      const old = [
        event('e2', 'content.text-delta', { delta: 'Partial' }),
        event('e3', 'turn.completed', { turnId: 'old' }),
      ];
      for (const patch of [serverSays('open'), { openTurnId: undefined }]) {
        expect((await shownInRows(old, patch)).shown).toBe(false);
        expect((await shownInRows([...old, text], patch)).shown).toBe(true);
      }
    });

    test('a turn that started in the gap is drawn once, whatever this client thought was open', async () => {
      const late = event('e7', 'turn.completed', { turnId: 'old' });
      for (const openTurnId of ['old', undefined]) {
        expect((await shownInRows([text], { openTurnId })).shown).toBe(true);
        expect((await shownInRows([text, late], { openTurnId })).shown).toBe(
          true,
        );
      }
    });
  });

  test('stitches a live delta after the window watermark into one projected open turn', async () => {
    const id = 'stitch-open-turn';
    const apiBase = 'http://station-stitch.test';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Stitch',
      orchestrationSessionStarted: true,
    });
    activeChatsStore.updateChat(id, {
      orchestrationTurnOpen: true,
      openTurnId: 'turn-stitch',
      openTurnShellSuperseded: true,
    });
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        {
          ...event('e1', 'turn.started', {
            threadId: id,
            turnId: 'turn-stitch',
            prompt: 'Question',
          }),
          sequence: 1,
        },
        {
          ...event('e2', 'content.text-delta', {
            threadId: id,
            turnId: 'turn-stitch',
            itemId: 'text',
            delta: 'A',
          }),
          sequence: 2,
        },
      ],
    });
    const session = () =>
      ({
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      }) as ChatSession;
    const view = renderHook(
      ({ chat }) => useActiveChatTranscript(apiBase, chat),
      {
        initialProps: { chat: session() },
      },
    );
    try {
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      act(() => {
        handleOrchestrationEvent(
          apiBase,
          {
            ...event('e3', 'content.text-delta', {
              threadId: id,
              turnId: 'turn-stitch',
              itemId: 'text',
              delta: 'B',
            }).event,
          } as Parameters<typeof handleOrchestrationEvent>[1],
          undefined,
          undefined,
          3,
        );
      });
      view.rerender({ chat: session() });
      await waitFor(() =>
        expect(
          view.result.current.messages
            .filter((row) => row.role === 'assistant')
            .map((row) => row.content)
            .join(''),
        ).toBe('AB'),
      );
      expect(view.result.current.openTurnProjected).toBe(true);
      fetchWindow.mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 3,
        hasMore: false,
        events: [
          {
            ...event('e1', 'turn.started', {
              threadId: id,
              turnId: 'turn-stitch',
              prompt: 'Question',
            }),
            sequence: 1,
          },
          {
            ...event('e2', 'content.text-delta', {
              threadId: id,
              turnId: 'turn-stitch',
              itemId: 'text',
              delta: 'A',
            }),
            sequence: 2,
          },
          {
            ...event('e3', 'content.text-delta', {
              threadId: id,
              turnId: 'turn-stitch',
              itemId: 'text',
              delta: 'B',
            }),
            sequence: 3,
          },
        ],
      });
      act(() =>
        activeChatsStore.updateChat(id, { orchestrationHistoryRevision: 1 }),
      );
      view.rerender({ chat: session() });
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
      expect(
        view.result.current.messages
          .filter((row) => row.role === 'assistant')
          .map((row) => row.content)
          .join(''),
      ).toBe('AB');
      view.unmount();
      fetchWindow.mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 3,
        hasMore: false,
        events: [
          {
            ...event('e1', 'turn.started', {
              threadId: id,
              turnId: 'turn-stitch',
              prompt: 'Question',
            }),
            sequence: 1,
          },
          {
            ...event('e2', 'content.text-delta', {
              threadId: id,
              turnId: 'turn-stitch',
              itemId: 'text',
              delta: 'A',
            }),
            sequence: 2,
          },
          {
            ...event('e3', 'content.text-delta', {
              threadId: id,
              turnId: 'turn-stitch',
              itemId: 'text',
              delta: 'B',
            }),
            sequence: 3,
          },
        ],
      });
      const remounted = renderHook(() =>
        useActiveChatTranscript(apiBase, session()),
      );
      try {
        await waitFor(() =>
          expect(remounted.result.current.settled).toBe(true),
        );
        expect(
          remounted.result.current.messages
            .filter((row) => row.role === 'assistant')
            .map((row) => row.content)
            .join(''),
        ).toBe('AB');
      } finally {
        remounted.unmount();
      }
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });
  test('mounted replay retains settled rows without history or checkpoint requests', async () => {
    const { registerReplayThread, unregisterReplayThread } = await import(
      '../hooks/orchestration/replay/replay-registry'
    );
    const { SessionTapePlayer } = await import(
      '../hooks/orchestration/replay/player'
    );
    const { tapeFromSessionEvents } = await import(
      '../hooks/orchestration/replay/tape'
    );
    const replayId = registerReplayThread();
    activeChatsStore.initChat(replayId, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Replay',
      orchestrationSessionStarted: true,
      replay: { sourceThreadId: 'thread-1', tapeEventCount: 2 },
    });
    const tape = tapeFromSessionEvents(
      { threadId: 'thread-1', agentSlug: 'codex' },
      [
        event('evt1', 'turn.started', { turnId: 'turn-1', prompt: 'Hello' })
          .event,
        event('evt2', 'turn.completed', {
          turnId: 'turn-1',
          outputText: 'Recorded reply',
        }).event,
      ] as Parameters<typeof tapeFromSessionEvents>[1],
    );
    const player = new SessionTapePlayer(tape, replayId);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const session = () =>
      ({
        ...baseSession,
        ...activeChatsStore.getSnapshot()[replayId],
        id: replayId,
      }) as ChatSession;
    const view = renderHook(({ chat }) => useActiveChatTranscript('', chat), {
      initialProps: { chat: session() },
    });
    try {
      act(() => {
        player.step();
        player.step();
      });
      view.rerender({ chat: session() });
      expect(
        view.result.current.messages.some(
          (row) => row.content === 'Recorded reply',
        ),
      ).toBe(true);
      expect(view.result.current.enabled).toBe(false);
      expect(fetchCapability).not.toHaveBeenCalled();
      expect(fetchConversationWindow).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      act(() => {
        player.back();
      });
      view.rerender({ chat: session() });
      expect(
        view.result.current.messages.some(
          (row) => row.content === 'Recorded reply',
        ),
      ).toBe(false);
    } finally {
      view.unmount();
      activeChatsStore.removeChat(replayId);
      unregisterReplayThread(replayId);
      vi.unstubAllGlobals();
    }
  });

  test('an incomplete history prefix cannot erase the completed live answer', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 9314,
      hasMore: true,
      nextCursor: 'within-turn',
      events: [
        event('evt1', 'turn.started', {
          turnId: 'large-turn',
          prompt: 'Question',
        }),
        event('evt2', 'content.text-delta', {
          turnId: 'large-turn',
          itemId: 'commentary',
          delta: 'I will investigate.',
        }),
      ],
    });
    const answer = {
      id: 'live-final',
      role: 'assistant' as const,
      turnId: 'large-turn',
      answerEligible: true,
      content: 'The complete answer is saved.',
      timestamp: 1786233603000,
    };
    const view = renderHook(() =>
      useActiveChatTranscript('', { ...baseSession, messages: [answer] }),
    );
    await waitFor(() => expect(view.result.current.settled).toBe(true));
    expect(
      view.result.current.messages.filter((row) => row.role === 'assistant'),
    ).toEqual([answer]);
    view.unmount();
  });

  test('switching conversations never assigns the previous reader child to the new chat', async () => {
    const parentId = 'reader-parent-tab';
    const childId = 'reader-fork-tab';
    for (const id of [parentId, childId])
      activeChatsStore.initChat(id, {
        agentSlug: 'claude',
        agentName: 'Claude',
        title: id,
      });
    activeChatsStore.updateChat(parentId, {
      conversationId: 'parent-conversation',
      currentSessionId: 'parent-execution',
    });
    activeChatsStore.updateChat(childId, {
      conversationId: 'fork-conversation',
      requestedModel: 'chosen-model',
    });
    let resolveFork!: (value: unknown) => void;
    fetchWindow.mockImplementation((conversationId: string) =>
      conversationId === 'parent-conversation'
        ? Promise.resolve({
            protocolVersion: 1,
            currentSessionId: 'parent-execution',
            session: { threadId: 'parent-execution' },
            watermark: 1,
            hasMore: false,
            events: [],
          })
        : new Promise((resolve) => {
            resolveFork = resolve;
          }),
    );
    const { result, rerender, unmount } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      {
        initialProps: {
          session: {
            ...baseSession,
            id: parentId,
            conversationId: 'parent-conversation',
            currentSessionId: 'parent-execution',
          } as ChatSession,
        },
      },
    );
    try {
      await waitFor(() =>
        expect(result.current.currentSessionId).toBe('parent-execution'),
      );
      rerender({
        session: {
          ...baseSession,
          id: childId,
          conversationId: 'fork-conversation',
          orchestrationSessionStarted: false,
        } as ChatSession,
      });
      expect(
        activeChatsStore.getSnapshot()[childId].currentSessionId,
      ).toBeUndefined();
      expect(activeChatsStore.getSnapshot()[childId].requestedModel).toBe(
        'chosen-model',
      );
      rerender({
        session: {
          ...baseSession,
          id: childId,
          conversationId: 'fork-conversation',
        } as ChatSession,
      });
      await waitFor(() => expect(resolveFork).toBeDefined());
      await act(async () =>
        resolveFork({
          protocolVersion: 1,
          currentSessionId: 'fork-execution',
          session: { threadId: 'fork-execution' },
          watermark: 1,
          hasMore: false,
          events: [],
        }),
      );
      expect(activeChatsStore.getSnapshot()[childId].currentSessionId).toBe(
        'fork-execution',
      );
    } finally {
      unmount();
      activeChatsStore.removeChat(parentId);
      activeChatsStore.removeChat(childId);
    }
  });

  test('observing a new child schedules authoritative open once without clearing the draft', async () => {
    const id = 'live-boundary-conversation';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Boundary',
    });
    activeChatsStore.updateChat(id, {
      conversationId: id,
      currentSessionId: 'old-child',
      input: 'keep my draft',
    });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [],
      currentSessionId: 'new-child',
      session: { threadId: 'new-child' },
    });
    const session: ChatSession = {
      ...baseSession,
      id,
      conversationId: id,
      currentSessionId: 'old-child',
    };
    const { rerender, unmount } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      { initialProps: { session } },
    );
    await waitFor(() =>
      expect(activeChatsStore.getSnapshot()[id]).toMatchObject({
        currentSessionId: 'new-child',
        conversationOpenPending: true,
        input: 'keep my draft',
      }),
    );
    activeChatsStore.updateChat(id, { conversationOpenPending: false });
    rerender({ session: { ...session, currentSessionId: 'new-child' } });
    expect(activeChatsStore.getSnapshot()[id].conversationOpenPending).toBe(
      false,
    );
    unmount();
    activeChatsStore.removeChat(id);
  });

  test('stale hook props cannot clear an already-adopted child stream', async () => {
    const id = 'already-adopted-child';
    activeChatsStore.initChat(id, {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Live',
    });
    activeChatsStore.updateChat(id, {
      conversationId: id,
      currentSessionId: 'new-child',
      orchestrationTurnOpen: true,
      openTurnId: 'new-turn',
      streamingMessage: { role: 'assistant', content: 'new live answer' },
    });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [],
      currentSessionId: 'new-child',
    });
    const { unmount } = renderHook(() =>
      useActiveChatTranscript('http://station.test', {
        ...baseSession,
        id,
        conversationId: id,
        currentSessionId: 'old-child',
      }),
    );
    await waitFor(() => expect(fetchWindow).toHaveBeenCalled());
    expect(activeChatsStore.getSnapshot()[id]).toMatchObject({
      currentSessionId: 'new-child',
      openTurnId: 'new-turn',
      streamingMessage: { content: 'new live answer' },
    });
    unmount();
    activeChatsStore.removeChat(id);
  });

  beforeEach(() => {
    resetSequencedLiveEventsForTests();
    vi.clearAllMocks();
    fetchWindow.mockReset();
    recoveryBudget.clear();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow.mockImplementation((...args: unknown[]) =>
      fetchWindow(...args),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * #1582 E3/B6. The reader's `settled` is what lets a consumer tell "this
   * conversation is empty" from "nobody has looked yet"; `loading` cannot,
   * because it is false on both sides of the request. The chat dock reads it
   * to decide whether "Start a chat" is a claim it is entitled to
   * make, so the PRODUCER needs its own coverage — a consumer test given
   * `settled: false` proves the fold, never that anything ever sets it.
   */
  test('does not settle while the read is in flight', async () => {
    // Never resolves: the reader has asked and has no answer, which is the
    // exact state the empty "Start a chat" placeholder used to render
    // over.
    fetchWindow.mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );

    await waitFor(() => expect(result.current.loading).toBe(true));
    expect(result.current.settled).toBe(false);
    expect(result.current.messages).toEqual([]);
  });

  test('settles on an empty page — "no turns" is then a reading', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [],
    });

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );

    await waitFor(() => expect(result.current.settled).toBe(true));
    // Still empty — but now that is a reading, not an absence of one.
    expect(result.current.messages).toEqual([]);
  });

  test('a failed read is still a reading', async () => {
    fetchWindow.mockRejectedValue(new Error('transport down'));

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );

    await waitFor(() => expect(result.current.error).toBeTruthy());
    // The consumer must stop waiting: an error is an answer, and leaving
    // `settled` false here would hold the loading state forever.
    expect(result.current.settled).toBe(true);
  });

  test('reads bounded REST pages only, keeps stable rows, and filters the global live leaf', async () => {
    fetchWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 9,
        hasMore: true,
        nextCursor: 'older',
        events: [
          event('e3', 'turn.started', {
            turnId: 'open-turn',
            prompt: 'current question',
          }),
          event('e4', 'content.text-delta', {
            turnId: 'open-turn',
            itemId: 'text',
            delta: 'live answer',
          }),
        ],
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 9,
        hasMore: false,
        events: [
          event('e1', 'turn.started', {
            turnId: 'settled-turn',
            prompt: 'older question',
          }),
          event('e2', 'turn.completed', {
            turnId: 'settled-turn',
            outputText: 'older answer',
          }),
        ],
      });

    const session: ChatSession = {
      ...baseSession,
      orchestrationTurnOpen: true,
      openTurnId: 'open-turn',
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() => expect(result.current.hasMore).toBe(true));

    expect(result.current.messages.map((message) => message.content)).toEqual([
      'current question',
      'live answer',
    ]);
    expect(result.current.messages[0]?.id).toBe('e3:user');
    expect(result.current.openTurnProjected).toBe(true);

    await act(async () => result.current.loadOlder());
    expect(result.current.messages.map((message) => message.content)).toEqual([
      'older question',
      'older answer',
      'current question',
      'live answer',
    ]);
    expect(fetchWindow).toHaveBeenNthCalledWith(
      2,
      'thread-1',
      'http://station.test',
      { cursor: 'older', turnLimit: 20, direction: 'newest' },
      { signal: expect.any(AbortSignal) },
    );
  });

  test('keeps each restored handoff answer bound to its producing Session Agent', async () => {
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 4,
      hasMore: false,
      sessionLineage: [
        {
          sessionId: 'codex-session',
          agentSlug: 'codex',
          agentDisplayName: 'Historical Codex',
          agentIcon: 'terminal',
        },
        {
          sessionId: 'claude-session',
          agentSlug: 'claude',
          agentDisplayName: 'Historical Claude',
          agentIcon: 'sparkles',
        },
      ],
      events: [
        event('e1', 'turn.started', {
          threadId: 'codex-session',
          turnId: 'codex-turn',
          prompt: 'First question',
        }),
        event('e2', 'turn.completed', {
          threadId: 'codex-session',
          turnId: 'codex-turn',
          outputText: 'Codex answer',
        }),
        event('e3', 'turn.started', {
          threadId: 'claude-session',
          turnId: 'claude-turn',
          prompt: 'Second question',
        }),
        event('e4', 'turn.completed', {
          threadId: 'claude-session',
          turnId: 'claude-turn',
          outputText: 'Claude answer',
        }),
      ],
    });

    const session: ChatSession = {
      ...baseSession,
      id: 'claude-session',
      conversationId: 'durable-conversation',
      agentSlug: 'claude' as never,
      agentName: 'Claude Agent',
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );

    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(fetchWindow).toHaveBeenCalledTimes(1);
    expect(result.current.events.map((item) => item.event.eventId)).toEqual([
      'e1',
      'e2',
      'e3',
      'e4',
    ]);
    await waitFor(() => expect(result.current.messages).toHaveLength(4));
    expect(
      result.current.messages.map((message) => [
        message.content,
        message.sessionId,
        message.agentSlug,
        message.agentDisplayName,
        message.agentIcon,
      ]),
    ).toEqual([
      [
        'First question',
        'codex-session',
        'codex',
        'Historical Codex',
        'terminal',
      ],
      [
        'Codex answer',
        'codex-session',
        'codex',
        'Historical Codex',
        'terminal',
      ],
      [
        'Second question',
        'claude-session',
        'claude',
        'Historical Claude',
        'sparkles',
      ],
      [
        'Claude answer',
        'claude-session',
        'claude',
        'Historical Claude',
        'sparkles',
      ],
    ]);
  });

  test('open naming the current child mid-read neither restarts nor unsettles the window', async () => {
    const page = {
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      currentSessionId: 'opened-child',
      events: [
        event('e1', 'turn.started', {
          turnId: 'turn-1',
          prompt: 'kept question',
        }),
      ],
    };
    let answerFirst: (value: typeof page) => void = () => {};
    fetchConversationWindow
      .mockImplementationOnce(
        () => new Promise((resolve) => (answerFirst = resolve)),
      )
      .mockResolvedValue(page);
    const session: ChatSession = {
      ...baseSession,
      id: 'open-lands-mid-read',
      conversationId: 'open-lands-mid-read',
    };
    const { result, rerender } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      { initialProps: { session } },
    );
    await waitFor(() =>
      expect(fetchConversationWindow).toHaveBeenCalledTimes(1),
    );
    // `/open` lands while the first window read is still in flight.
    rerender({ session: { ...session, currentSessionId: 'opened-child' } });
    await act(async () => answerFirst(page));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.messages.map((message) => message.content)).toContain(
      'kept question',
    );
    // Settled stays settled across a later child change too.
    rerender({ session: { ...session, currentSessionId: 'later-child' } });
    expect(result.current.settled).toBe(true);
    expect(result.current.currentSessionId).toBeUndefined();
    expect(result.current.messages.map((message) => message.content)).toContain(
      'kept question',
    );
    expect(fetchConversationWindow).toHaveBeenCalledTimes(1);
  });

  describe('reopen cache', () => {
    const NS_A = 'v1|env=a|principal=human:a|grant=operator';
    const NS_B = 'v1|env=a|principal=human:b|grant=operator';
    const page = (prompt: string, watermark = 1) => ({
      protocolVersion: 1,
      watermark,
      hasMore: false,
      events: [
        event(`e${watermark}`, 'turn.started', { turnId: 'turn-1', prompt }),
      ],
    });
    const chat = (id: string): ChatSession => ({
      ...baseSession,
      id,
      conversationId: id,
    });
    function renderReader(initial: ChatSession, namespace: { value: string }) {
      return renderHook(
        ({ session }) =>
          useActiveChatTranscript('http://station.test', session),
        {
          initialProps: { session: initial },
          wrapper: ({ children }) =>
            createElement(
              AuthorityPersistenceContext.Provider,
              {
                value: {
                  status: 'verified',
                  namespace: namespace.value,
                  observation: null,
                } as never,
              },
              children,
            ),
        },
      );
    }
    afterEach(() => clearTranscriptWindowCache());

    test('switching back paints the cached rows settled, then revalidates in place', async () => {
      const namespace = { value: NS_A };
      fetchConversationWindow.mockImplementation(async (id: string) =>
        id === 'reopen-a' ? page('first answer question') : page('other'),
      );
      const view = renderReader(chat('reopen-a'), namespace);
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      view.rerender({ session: chat('reopen-b') });
      await waitFor(() =>
        expect(
          view.result.current.messages.map((message) => message.content),
        ).toContain('other'),
      );
      // The revalidating read is held open: whatever paints is the cache.
      let answer: (value: ReturnType<typeof page>) => void = () => {};
      fetchConversationWindow.mockImplementation(
        () => new Promise((resolve) => (answer = resolve)),
      );
      view.rerender({ session: chat('reopen-a') });
      expect(view.result.current.settled).toBe(true);
      expect(view.result.current.catchingUp).toBe(false);
      expect(view.result.current.revalidating).toBe(true);
      expect(
        view.result.current.messages.map((message) => message.content),
      ).toContain('first answer question');
      expect(view.result.current.messages[0]?.historyEntry).toBe(true);
      // The revalidating read is the normal one, for the same conversation.
      await waitFor(() =>
        expect(
          fetchConversationWindow.mock.calls.map((call) => call[0]),
        ).toEqual(['reopen-a', 'reopen-b', 'reopen-a']),
      );
      await act(async () => answer(page('revalidated question', 2)));
      await waitFor(() => expect(view.result.current.revalidating).toBe(false));
      expect(
        view.result.current.messages.map((message) => message.content),
      ).toContain('revalidated question');
      expect(view.result.current.messages[0]?.historyEntry).toBe(true);
      expect(view.result.current.settled).toBe(true);
    });

    test('a cached paint never names the current child over the one open bound since', async () => {
      const namespace = { value: NS_A };
      activeChatsStore.initChat('adopt-a', {
        agentSlug: 'codex',
        agentName: 'Codex',
        title: 'Adopt',
      });
      activeChatsStore.updateChat('adopt-a', {
        conversationId: 'adopt-a',
        currentSessionId: 'child-1',
        orchestrationSessionStarted: true,
      });
      const fromStore = (): ChatSession =>
        ({
          ...baseSession,
          ...activeChatsStore.getSnapshot()['adopt-a'],
          id: 'adopt-a',
        }) as unknown as ChatSession;
      fetchConversationWindow.mockImplementation(async (id: string) =>
        id === 'adopt-a'
          ? { ...page('adopt question'), currentSessionId: 'child-1' }
          : page('other'),
      );
      const view = renderReader(fromStore(), namespace);
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      view.rerender({ session: chat('adopt-b') });
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      // While away, the conversation moved on and `/open` bound its new child.
      activeChatsStore.updateChat('adopt-a', {
        currentSessionId: 'child-2',
        conversationOpenPending: false,
        orchestrationTurnOpen: true,
        openTurnId: 'live-turn',
      });
      let answer: (value: unknown) => void = () => {};
      fetchConversationWindow.mockImplementation(
        () => new Promise((resolve) => (answer = resolve)),
      );
      view.rerender({ session: fromStore() });
      expect(view.result.current.revalidating).toBe(true);
      await waitFor(() =>
        expect(fetchConversationWindow).toHaveBeenLastCalledWith(
          'adopt-a',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        ),
      );
      expect(activeChatsStore.getSnapshot()['adopt-a']).toMatchObject({
        currentSessionId: 'child-2',
        conversationOpenPending: false,
        orchestrationTurnOpen: true,
        openTurnId: 'live-turn',
      });
      await act(async () =>
        answer({ ...page('adopt question', 2), currentSessionId: 'child-2' }),
      );
      await waitFor(() => expect(view.result.current.revalidating).toBe(false));
      expect(activeChatsStore.getSnapshot()['adopt-a']).toMatchObject({
        currentSessionId: 'child-2',
        conversationOpenPending: false,
        openTurnId: 'live-turn',
      });
      view.unmount();
      activeChatsStore.removeChat('adopt-a');
    });

    test.each([
      { label: 'refused (404)', failure: { status: 404 } },
      { label: 'offline', failure: new Error('Failed to fetch') },
    ])(
      'a $label re-read drops the cached rows so its failure shows, and forgets them',
      async ({ failure }) => {
        const namespace = { value: NS_A };
        fetchConversationWindow.mockImplementation(async (id: string) =>
          id === 'gone-a' ? page('cached only question') : page('other'),
        );
        const view = renderReader(chat('gone-a'), namespace);
        await waitFor(() => expect(view.result.current.settled).toBe(true));
        view.rerender({ session: chat('gone-b') });
        await waitFor(() =>
          expect(
            view.result.current.messages.map((message) => message.content),
          ).toContain('other'),
        );
        const key = transcriptWindowCacheKey({
          namespace: NS_A,
          apiBase: 'http://station.test',
          conversationId: 'gone-a',
        });
        expect(readTranscriptWindow(key)).toBeDefined();
        fetchConversationWindow.mockRejectedValue(failure);
        view.rerender({ session: chat('gone-a') });
        await waitFor(() => expect(view.result.current.error).toBeTruthy());
        expect(view.result.current.messages).toEqual([]);
        expect(view.result.current.events).toEqual([]);
        expect(view.result.current.settled).toBe(true);
        expect(view.result.current.revalidating).toBe(false);
        expect(readTranscriptWindow(key)).toBeUndefined();
      },
    );

    test('the reopen copy carries no current child, and a cached paint names none', async () => {
      const namespace = { value: NS_A };
      fetchConversationWindow.mockImplementation(async (id: string) =>
        id === 'seed-a'
          ? { ...page('seed question'), currentSessionId: 'seed-child' }
          : page('other'),
      );
      const view = renderReader(chat('seed-a'), namespace);
      await waitFor(() =>
        expect(view.result.current.currentSessionId).toBe('seed-child'),
      );
      view.rerender({ session: chat('seed-b') });
      await waitFor(() =>
        expect(
          view.result.current.messages.map((message) => message.content),
        ).toContain('other'),
      );
      const key = transcriptWindowCacheKey({
        namespace: NS_A,
        apiBase: 'http://station.test',
        conversationId: 'seed-a',
      });
      expect(readTranscriptWindow(key)).toBeDefined();
      expect(readTranscriptWindow(key)).not.toHaveProperty('currentSessionId');
      fetchConversationWindow.mockImplementation(() => new Promise(() => {}));
      view.rerender({ session: chat('seed-a') });
      expect(view.result.current.revalidating).toBe(true);
      expect(
        view.result.current.messages.map((message) => message.content),
      ).toContain('seed question');
      expect(view.result.current.currentSessionId).toBeUndefined();
    });

    test('a failed re-read past the live buffer shows its failure, not an endless catch-up', async () => {
      const namespace = { value: NS_A };
      fetchConversationWindow.mockImplementation(async (id: string) =>
        id === 'gap-a' ? page('gap question') : page('other'),
      );
      const view = renderReader(chat('gap-a'), namespace);
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      view.rerender({ session: chat('gap-b') });
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      // More live events than the buffer keeps: everything up to the overflow
      // is truncated, far past the cached window's watermark.
      act(() => {
        for (let sequence = 10; sequence < 10 + 2_100; sequence += 1)
          recordSequencedLiveEvent(
            'http://station.test',
            {
              eventId: `live-${sequence}`,
              method: 'content.text-delta',
              provider: 'codex',
              threadId: 'elsewhere',
              createdAt: '2026-11-01T00:00:00.000Z',
            } as never,
            sequence,
          );
      });
      fetchConversationWindow.mockRejectedValue({ status: 404 });
      view.rerender({ session: chat('gap-a') });
      await waitFor(() => expect(view.result.current.error).toBeTruthy());
      expect(view.result.current.revalidating).toBe(false);
      expect(view.result.current.catchingUp).toBe(false);
      expect(view.result.current.messages).toEqual([]);
    });

    // The chat's OWN live events past the buffer: the stitched tail would
    // start mid-conversation, so a failed, empty window draws none of it.
    test('a failed re-read past the live buffer draws none of its own truncated tail', async () => {
      const namespace = { value: NS_A };
      fetchConversationWindow.mockImplementation(async (id: string) =>
        id === 'gap-a' ? page('gap question') : page('other'),
      );
      const view = renderReader(chat('gap-a'), namespace);
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      view.rerender({ session: chat('gap-b') });
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      act(() => {
        for (let sequence = 10; sequence < 10 + 2_100; sequence += 1)
          recordSequencedLiveEvent(
            'http://station.test',
            {
              eventId: `own-${sequence}`,
              method: 'turn.started',
              provider: 'codex',
              threadId: 'gap-a',
              turnId: `own-turn-${sequence}`,
              prompt: `tail prompt ${sequence}`,
              createdAt: '2026-11-01T00:00:00.000Z',
            } as never,
            sequence,
          );
      });
      fetchConversationWindow.mockRejectedValue({ status: 404 });
      view.rerender({ session: chat('gap-a') });
      await waitFor(() => expect(view.result.current.error).toBeTruthy());
      expect(view.result.current.catchingUp).toBe(false);
      expect(view.result.current.messages).toEqual([]);
      // The live tail's events stay available (e.g. to answer a live
      // approval), as they do while catching up.
      expect(view.result.current.events.length).toBeGreaterThan(0);
    });

    test('another authority never paints a cached window for the same conversation id', async () => {
      const namespace = { value: NS_A };
      fetchConversationWindow.mockResolvedValue(page('authority A only'));
      const view = renderReader(chat('shared-id'), namespace);
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      view.rerender({ session: chat('elsewhere') });
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      fetchConversationWindow.mockImplementation(() => new Promise(() => {}));
      namespace.value = NS_B;
      view.rerender({ session: chat('shared-id') });
      expect(view.result.current.settled).toBe(false);
      expect(view.result.current.revalidating).toBe(false);
      expect(view.result.current.messages).toEqual([]);
    });
  });

  test('a 404 the fallback could not take is read again once the reader names the conversation itself', async () => {
    fetchConversationWindow.mockRejectedValue({ status: 404 });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('legacy-1', 'turn.started', {
          turnId: 'legacy-turn',
          prompt: 'legacy after child cleared',
        }),
      ],
    });
    const session: ChatSession = {
      ...baseSession,
      id: 'legacy-conversation',
      conversationId: 'legacy-conversation',
      currentSessionId: 'legacy-child',
    };
    const { result, rerender } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      { initialProps: { session } },
    );
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(fetchWindow).not.toHaveBeenCalled();
    rerender({ session: { ...session, currentSessionId: undefined } });
    await waitFor(() =>
      expect(
        result.current.messages.map((message) => message.content),
      ).toContain('legacy after child cleared'),
    );
    expect(fetchWindow).toHaveBeenCalledTimes(1);
  });

  test('a 404 for a read sent with the child id falls back even when the child was cleared in flight', async () => {
    let refuse: (reason: unknown) => void = () => {};
    fetchConversationWindow
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => (refuse = reject)),
      )
      .mockRejectedValue({ status: 404 });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('legacy-1', 'turn.started', {
          turnId: 'legacy-turn',
          prompt: 'legacy cleared mid-flight',
        }),
      ],
    });
    const session: ChatSession = {
      ...baseSession,
      id: 'legacy-flight',
      conversationId: 'legacy-flight',
      currentSessionId: 'legacy-flight-child',
    };
    const { result, rerender } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      { initialProps: { session } },
    );
    await waitFor(() =>
      expect(fetchConversationWindow).toHaveBeenCalledTimes(1),
    );
    // `/open` clears the child while the read sent with it is in flight.
    rerender({ session: { ...session, currentSessionId: undefined } });
    await act(async () => refuse({ status: 404 }));
    await waitFor(() =>
      expect(
        result.current.messages.map((message) => message.content),
      ).toContain('legacy cleared mid-flight'),
    );
    expect(fetchWindow).toHaveBeenCalledTimes(1);
  });

  test('falls back once to a legacy single-session endpoint when an older channel lacks conversation reads', async () => {
    fetchConversationWindow.mockRejectedValueOnce({ status: 404 });
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('legacy-1', 'turn.started', {
          turnId: 'legacy-turn',
          prompt: 'legacy question',
        }),
      ],
    });

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );

    await waitFor(() =>
      expect(
        result.current.messages.map((message) => message.content),
      ).toContain('legacy question'),
    );
    expect(fetchConversationWindow).toHaveBeenCalledTimes(1);
    expect(fetchWindow).toHaveBeenCalledTimes(1);
  });

  test('carries an attachment reference through to the rendered part (#3385)', async () => {
    // The exact shape a byte-budgeted window returns after archive#3374: the
    // attachment's identity plus a content reference, and no bytes. If the
    // reference is dropped anywhere along this mapping, the chip can never
    // become a picture again and nothing else in the suite notices.
    const blobRef = `sha256-${'a'.repeat(64)}`;
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'turn-1',
          prompt: 'what is in this screenshot?',
          attachments: [
            {
              kind: 'image',
              name: 'screen.png',
              mimeType: 'image/png',
              size: 79,
              blobRef,
            },
          ],
        }),
      ],
    });

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    const filePart = result.current.messages[0]?.contentParts?.find(
      (part) => part.type === 'file',
    );
    expect(filePart).toMatchObject({
      type: 'file',
      blobRef,
      mediaType: 'image/png',
      name: 'screen.png',
    });
    // No bytes came down this path; the reference is the only way back to them.
    expect(filePart?.url).toBeUndefined();
  });

  test('a turn that ended with nothing to show keeps a row saying how it ended, and why when Station stopped it', async () => {
    const stallText =
      'Stopped after the turn-stall window elapsed with no observed progress, then the cooperative cancel budget expired.';
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 20,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'quiet' }),
        event('e2', 'turn.completed', { turnId: 'turn-1' }),
        // The person's Stop: Station's record says so, whatever the reason.
        event('e3', 'turn.started', { turnId: 'turn-2', prompt: 'stop me' }),
        event('e4', 'session.stop-settled', {
          turnId: 'turn-2',
          outcome: 'forced',
          initiatedBy: 'user',
        }),
        event('e5', 'turn.aborted', {
          turnId: 'turn-2',
          reason: 'Stopped after the cooperative cancel budget expired.',
        }),
        // Stall detection stopped it cooperatively: the engine's abort says
        // only "interrupted", and Station's record lands after it.
        event('e6', 'turn.started', { turnId: 'turn-3', prompt: 'stall' }),
        event('e7', 'turn.aborted', {
          turnId: 'turn-3',
          reason: 'interrupted',
        }),
        event('e8', 'session.stop-settled', {
          turnId: 'turn-3',
          outcome: 'cooperative',
          initiatedBy: 'stall',
        }),
        // Forced after a stall: the long reason is the tooltip.
        event('e9', 'turn.started', { turnId: 'turn-4', prompt: 'stall 2' }),
        event('e10', 'session.stop-settled', {
          turnId: 'turn-4',
          outcome: 'forced',
          initiatedBy: 'stall',
        }),
        event('e11', 'turn.aborted', { turnId: 'turn-4', reason: stallText }),
        // Recovery after Station restarted mid-turn.
        event('e12', 'turn.started', { turnId: 'turn-5', prompt: 'crash' }),
        event('e13', 'turn.aborted', {
          turnId: 'turn-5',
          reason: TURN_INTERRUPTED_MESSAGE,
          recoveryTerminal: true,
        }),
        // Recovery's notice right after it: the row already says it.
        event('e13n', 'session.state-changed', {
          interruptedTurnBoundary: { boundaryId: 'boundary-5' },
          reason: TURN_INTERRUPTED_MESSAGE,
        }),
        // A partial answer stays intact; the separate notice explains the restart.
        event('e13x', 'turn.started', { turnId: 'turn-5c', prompt: 'crash 3' }),
        event('e13y', 'content.text-delta', {
          turnId: 'turn-5c',
          delta: 'partial answer',
        }),
        event('e13z', 'turn.aborted', {
          turnId: 'turn-5c',
          reason: TURN_INTERRUPTED_MESSAGE,
          recoveryTerminal: true,
        }),
        event('e13w', 'session.state-changed', {
          interruptedTurnBoundary: { boundaryId: 'boundary-5c' },
          reason: TURN_INTERRUPTED_MESSAGE,
        }),
        // Recovery's marker decides it, not the reason's wording.
        event('e13a', 'turn.started', { turnId: 'turn-5b', prompt: 'crash 2' }),
        event('e13b', 'turn.aborted', {
          turnId: 'turn-5b',
          reason: 'interrupted',
          recoveryTerminal: true,
        }),
        // An engine's own token.
        event('e14', 'turn.started', { turnId: 'turn-6', prompt: 'early' }),
        event('e15', 'turn.aborted', {
          turnId: 'turn-6',
          reason: 'engine-ended-before-start',
        }),
        // A notice no row above already says stays.
        event('e15n', 'session.state-changed', {
          interruptedTurnBoundary: { boundaryId: 'boundary-6' },
          reason: TURN_INTERRUPTED_MESSAGE,
        }),
        // Still open: no row until it draws something.
        event('e16', 'turn.started', { turnId: 'turn-7', prompt: 'open' }),
      ],
    });

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(19));
    const { endedTurnMarker, endedTurnStopDetail } = await import(
      '../components/chat/message-bubble/visibleContent'
    );
    expect(
      result.current.messages
        .filter((message) => message.role === 'assistant')
        .map((message) => [
          message.turnId,
          message.contentParts?.length ?? 0,
          endedTurnMarker(message),
          endedTurnStopDetail(message),
        ]),
    ).toEqual([
      ['turn-1', 0, 'No reply', undefined],
      // The engine's reason is not drawn as text in its place.
      ['turn-2', 0, 'Canceled', undefined],
      ['turn-3', 0, 'Canceled', { text: 'No progress for too long' }],
      [
        'turn-4',
        0,
        'Canceled',
        { text: 'No progress for too long', title: stallText },
      ],
      [
        'turn-5',
        0,
        'Canceled',
        { text: 'Station restarted while this was running' },
      ],
      ['turn-5c', 1, 'Canceled', undefined],
      [
        'turn-5b',
        0,
        'Canceled',
        { text: 'Station restarted while this was running' },
      ],
      ['turn-6', 0, 'Canceled', { text: 'The agent stopped before starting' }],
    ]);
    expect(
      result.current.messages.filter((message) => message.role === 'user'),
    ).toHaveLength(11);
    expect(
      result.current.messages.find(
        (message) =>
          message.role === 'assistant' && message.turnId === 'turn-5c',
      )?.content,
    ).toBe('partial answer');
    // Empty rows explain their restart; partial answers keep a separate notice.
    const notices = result.current.messages.filter((message) =>
      message.content?.includes('[TURN_INTERRUPTED]'),
    );
    expect(
      notices.map(
        (notice) =>
          result.current.messages[result.current.messages.indexOf(notice) - 1]
            ?.turnId,
      ),
    ).toEqual(['turn-5c', 'turn-6']);
    // Continue keys on the interruption: a kept notice carries its own, and
    // a dropped one hands it to the row that now says it.
    expect(notices.map((notice) => notice.interruptedTurnBoundaryId)).toEqual([
      'boundary-5c',
      'boundary-6',
    ]);
    expect(
      result.current.messages
        .filter((message) => message.interruptedTurnBoundaryId)
        .map((message) => [
          message.role,
          message.turnId,
          message.interruptedTurnBoundaryId,
        ]),
    ).toEqual([
      ['assistant', 'turn-5', 'boundary-5'],
      ['user', undefined, 'boundary-5c'],
      ['user', undefined, 'boundary-6'],
    ]);
  });

  test('a restart notice after a failed turn stays where the restart happened, above the turns that followed', async () => {
    // Recovery publishes no abort for a turn its own `runtime.error` already
    // ended, so the projection still holds that turn open when the notice
    // arrives. The conversation then continues in a successor Session, and
    // is interrupted again there.
    const successor = 'thread-1:session:b';
    const claude = (threadId: string, fields: Record<string, unknown>) => ({
      provider: 'claude-code',
      threadId,
      ...fields,
    });
    const failure = (eventId: string, threadId: string, turnId: string) =>
      event(
        eventId,
        'runtime.error',
        claude(threadId, {
          turnId,
          message: 'Claude Code process exited with code 143',
        }),
      );
    const notice = (
      eventId: string,
      threadId: string,
      boundaryId: string,
      turnId: string,
    ) =>
      event(
        eventId,
        'session.state-changed',
        claude(threadId, {
          sessionId: threadId,
          from: 'running',
          to: 'awaiting-approval',
          reason: TURN_INTERRUPTED_MESSAGE,
          sessionState: 'needs_input',
          transitionReason: 'runtime_exit',
          transitionSource: 'system_recovery',
          interruptedTurnBoundary: {
            boundaryId,
            priorState: 'accepted',
            providerTurnId: turnId,
            ownerId: 'owner-1',
            boundaryCreatedAt: '2026-08-09T00:00:01.000Z',
            boundaryUpdatedAt: '2026-08-09T00:00:01.000Z',
          },
        }),
      );
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 10,
      hasMore: false,
      sessionLineage: [{ sessionId: 'thread-1' }, { sessionId: successor }],
      events: [
        event(
          'e1',
          'turn.started',
          claude('thread-1', { turnId: 'turn-1', prompt: 'Fix the build' }),
        ),
        failure('e2', 'thread-1', 'turn-1'),
        notice('e3', 'thread-1', 'boundary-1', 'turn-1'),
        event(
          'e4',
          'turn.started',
          claude(successor, {
            turnId: 'turn-2',
            prompt: 'Are you still there?',
          }),
        ),
        event(
          'e5',
          'content.text-delta',
          claude(successor, {
            turnId: 'turn-2',
            delta: 'Yes, picking up again.',
          }),
        ),
        event('e6', 'turn.completed', claude(successor, { turnId: 'turn-2' })),
        event(
          'e7',
          'turn.started',
          claude(successor, { turnId: 'turn-3', prompt: 'Run the tests' }),
        ),
        failure('e8', successor, 'turn-3'),
        notice('e9', successor, 'boundary-3', 'turn-3'),
        event(
          'e10',
          'turn.started',
          claude(successor, { turnId: 'turn-4', prompt: 'And now?' }),
        ),
      ],
    });

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    const notices = (text: string | undefined) =>
      text?.includes('[TURN_INTERRUPTED]') ? 'notice' : text;
    expect(
      result.current.messages.map((message) => [
        message.role,
        notices(message.content),
        message.interruptedTurnBoundaryId,
      ]),
    ).toEqual([
      ['user', 'Fix the build', undefined],
      ['assistant', '⚠️ Claude Code process exited with code 143', undefined],
      ['user', 'notice', 'boundary-1'],
      ['user', 'Are you still there?', undefined],
      ['assistant', 'Yes, picking up again.', undefined],
      ['user', 'Run the tests', undefined],
      ['assistant', '⚠️ Claude Code process exited with code 143', undefined],
      ['user', 'notice', 'boundary-3'],
      ['user', 'And now?', undefined],
    ]);
  });

  test.each([
    // Station's own restart reason: the continuation's marker says both.
    [TURN_INTERRUPTED_MESSAGE, false],
    // A reason Station does not write keeps its own row, with its text.
    ['The host lost power.', true],
  ])(
    'an interruption notice folds into the Continue turn recorded right after it (%s)',
    async (reason, noticeKept) => {
      fetchWindow.mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 6,
        hasMore: false,
        events: [
          event('e1', 'turn.started', {
            turnId: 'turn-1',
            prompt: 'Fix the build',
          }),
          event('e2', 'content.text-delta', {
            turnId: 'turn-1',
            delta: 'Half an answer',
          }),
          event('e3', 'session.state-changed', {
            sessionId: 'thread-1',
            from: 'running',
            to: 'awaiting-approval',
            reason,
            sessionState: 'needs_input',
            transitionReason: 'runtime_exit',
            transitionSource: 'system_recovery',
            interruptedTurnBoundary: {
              boundaryId: 'boundary-1',
              priorState: 'accepted',
              providerTurnId: 'turn-1',
              ownerId: 'owner-1',
              boundaryCreatedAt: '2026-08-09T00:00:01.000Z',
              boundaryUpdatedAt: '2026-08-09T00:00:01.000Z',
            },
          }),
          event('e4', 'turn.started', {
            turnId: 'turn-2',
            prompt: TURN_INTERRUPTED_CONTINUE_PROMPT,
            clientTurnId: 'continue-interrupted:boundary-1',
            clientOrigin: {
              version: 1,
              actor: { kind: 'operator' },
              reported: { surface: 'unknown' },
            },
          }),
          event('e5', 'content.text-delta', {
            turnId: 'turn-2',
            delta: 'Nothing was pushed twice.',
          }),
          event('e6', 'turn.completed', { turnId: 'turn-2' }),
        ],
      });

      const { result } = renderHook(() =>
        useActiveChatTranscript(`http://fold-${noticeKept}.test`, baseSession),
      );
      await waitFor(() => expect(result.current.settled).toBe(true));
      expect(
        result.current.messages.map((message) => [
          message.role,
          message.content?.includes('[TURN_INTERRUPTED]')
            ? 'notice'
            : message.turnInterruptedContinuation
              ? 'continue'
              : message.content,
        ]),
      ).toEqual([
        ['user', 'Fix the build'],
        ['assistant', 'Half an answer'],
        ...(noticeKept ? [['user', 'notice']] : []),
        ['user', 'continue'],
        ['assistant', 'Nothing was pushed twice.'],
      ]);
    },
  );

  test('a row without a usable time keeps its place after the row before it', async () => {
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 5,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'First' }),
        event('e2', 'turn.completed', {
          turnId: 'turn-1',
          outputText: 'First answer',
        }),
        // A marker whose date cannot be read projects with no timestamp.
        {
          ...event('e3', 'model.rerouted', {
            fromModel: 'model-a',
            toModel: 'model-b',
            trigger: 'availability',
            scope: 'session',
          }),
          event: {
            ...event('e3', 'model.rerouted', {
              fromModel: 'model-a',
              toModel: 'model-b',
              trigger: 'availability',
              scope: 'session',
            }).event,
            createdAt: 'not a date',
          },
        },
        event('e4', 'turn.started', { turnId: 'turn-2', prompt: 'Second' }),
        event('e5', 'turn.completed', {
          turnId: 'turn-2',
          outputText: 'Second answer',
        }),
      ],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    const rows = result.current.messages.map((message) =>
      message.role === 'system' || message.contentParts?.[0]?.type !== 'text'
        ? 'marker'
        : message.content,
    );
    expect(rows.indexOf('marker')).toBe(rows.indexOf('First answer') + 1);
    expect(rows.indexOf('Second')).toBeGreaterThan(rows.indexOf('marker'));
  });

  test('an untimed row last in its group takes the row before it, not a later group row', async () => {
    const rerouted = event('e3', 'model.rerouted', {
      fromModel: 'model-a',
      toModel: 'model-b',
      trigger: 'availability',
      scope: 'session',
    });
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 3,
      hasMore: false,
      // Another group's row, later than everything the projection holds.
      contextBoundaries: [
        {
          boundaryId: 'boundary-later',
          successorSessionId: 'thread-1',
          policy: 'empty-next-cold-start',
          priorTranscriptInjected: false,
          consumedAt: '2026-08-09T00:00:30.000Z',
        },
      ],
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'First' }),
        event('e2', 'turn.completed', {
          turnId: 'turn-1',
          outputText: 'First answer',
        }),
        // Last in the projection, with a date that cannot be read.
        { ...rerouted, event: { ...rerouted.event, createdAt: 'not a date' } },
      ],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    const rows = result.current.messages.map((message) => {
      const type = message.contentParts?.[0]?.type;
      if (type === 'conversation-context-boundary') return 'boundary';
      return message.role === 'system' || type !== 'text'
        ? 'marker'
        : message.content;
    });
    // The row before it (First answer) lends its time, which is earlier than
    // the boundary's; the next row's time (none in its group) would sink it
    // past the boundary.
    expect(rows).toEqual(['First', 'First answer', 'marker', 'boundary']);
  });

  test('station#3415: a durable mid-turn compaction reaches the dock as a system row after its one-row turn', async () => {
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 5,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'go' }),
        event('e2', 'content.text-delta', { turnId: 'turn-1', delta: 'one' }),
        event('e3', 'extension.notification', {
          turnId: 'turn-1',
          namespace: 'codex-rollout',
          type: 'context-compacted',
          payload: { source: 'provider-event' },
        }),
        event('e4', 'content.text-delta', { turnId: 'turn-1', delta: 'two' }),
        event('e5', 'turn.completed', { turnId: 'turn-1' }),
      ],
    });

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(3));
    expect(
      result.current.messages.map((message) => [
        message.id,
        message.role,
        message.contentParts?.map((part) => `${part.type}:${part.content}`),
      ]),
    ).toEqual([
      ['e1:user', 'user', ['text:go']],
      ['e1:assistant', 'assistant', ['text:onetwo']],
      [
        'e3:transcript-marker',
        'system',
        ['transcript-marker:Context compacted during this turn'],
      ],
    ]);
    // Read with the window, it is history like the rows around it: shown,
    // not entering, when the chat opens.
    expect(
      result.current.messages.map((message) => message.historyEntry),
    ).toEqual([true, true, true]);
  });

  test('station#3415: a marker inside the open turn renders nothing above the streaming turn', async () => {
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 3,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'go' }),
        event('e2', 'content.text-delta', { turnId: 'turn-1', delta: 'one' }),
        event('e3', 'extension.notification', {
          turnId: 'turn-1',
          namespace: 'codex-rollout',
          type: 'context-compacted',
          payload: { source: 'provider-event' },
        }),
      ],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', {
        ...baseSession,
        orchestrationTurnOpen: true,
        openTurnId: 'turn-1',
      } as ChatSession),
    );
    await waitFor(() =>
      expect(result.current.messages[0]?.contentParts?.[0]?.content).toBe('go'),
    );
    expect(
      result.current.messages.filter((message) => message.role === 'system'),
    ).toEqual([]);
  });

  test('preserves durable tool-result event identity through replay mapping', async () => {
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 3,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'run' }),
        event('e2', 'tool.completed', {
          turnId: 'turn-1',
          itemId: 'item',
          toolCallId: 'same-call',
          toolName: 'shell',
          status: 'success',
          output: {
            uiBlock: {
              type: 'card',
              title: 'Replay card',
              body: 'Kept result',
            },
          },
        }),
        event('e3', 'turn.completed', {
          turnId: 'turn-1',
          finishReason: 'stop',
        }),
      ],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(result.current.messages[1]?.contentParts).toContainEqual(
      expect.objectContaining({ type: 'tool-invocation', sourceEventId: 'e2' }),
    );
    expect(result.current.messages[1]?.contentParts).toContainEqual(
      expect.objectContaining({
        type: 'ui-block',
        toolCallId: 'same-call',
        sourceEventId: 'e2',
        uiBlock: expect.objectContaining({
          id: 'e2-block-0',
          title: 'Replay card',
        }),
      }),
    );
  });

  test('reports a capability transport failure without claiming Station needs an upgrade', async () => {
    fetchCapability.mockResolvedValueOnce(undefined);

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );

    await waitFor(() =>
      expect(result.current.error?.message).toBe(
        'Session history transport failed.',
      ),
    );
    expect(result.current.upgradeRequired).toBe(false);
    expect(fetchWindow).not.toHaveBeenCalled();
  });

  test('superseded capability reads cannot consume recovery or leave a retry after unmount', async () => {
    vi.useFakeTimers();
    let finish!: (value: boolean | undefined) => void;
    const capability = new Promise<boolean | undefined>((resolve) => {
      finish = resolve;
    });
    fetchCapability.mockReturnValue(capability);
    const { result, unmount } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    act(() => {
      void result.current.reload();
      void result.current.reload();
    });
    await act(async () => finish(undefined));
    expect(claimRecovery).toHaveBeenCalledTimes(1);
    expect(result.current.error?.message).toBe(
      'Session history transport failed.',
    );
    const requests = fetchCapability.mock.calls.length;
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchCapability).toHaveBeenCalledTimes(requests);
  });

  test('manual history Retry keeps failed observation unavailable until the recovered transcript arrives', async () => {
    let cachedFailure = true;
    fetchCapability.mockImplementation(async () =>
      cachedFailure ? undefined : true,
    );
    invalidateCapability.mockImplementation(() => {
      cachedFailure = false;
    });
    const recoveredWindow = {
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'turn-1',
          prompt: 'Recovered chat',
        }),
      ],
    };
    let resolveRecovery!: (page: typeof recoveredWindow) => void;
    const recovery = new Promise<typeof recoveredWindow>((resolve) => {
      resolveRecovery = resolve;
    });
    fetchWindow.mockReturnValue(recovery);
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(fetchWindow).not.toHaveBeenCalled();
    act(() => {
      result.current.reload();
    });
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledOnce());
    expect(result.current.loading).toBe(true);
    expect(result.current.error?.message).toBe(
      'Session history transport failed.',
    );
    await act(async () => {
      resolveRecovery(recoveredWindow);
      await recovery;
    });
    await waitFor(() =>
      expect(
        result.current.messages.some(
          (message) => message.content === 'Recovered chat',
        ),
      ).toBe(true),
    );
    expect(result.current.error).toBeUndefined();
    invalidateCapability.mockReset();
  });

  test('reports a responding host without the capability as requiring an upgrade', async () => {
    fetchCapability.mockResolvedValueOnce(false);

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );

    await waitFor(() => expect(result.current.upgradeRequired).toBe(true));
    expect(result.current.error?.message).toBe(
      'Session history requires a Station upgrade',
    );
  });

  test('re-probes once after the capability cooldown and recovers a mounted transcript', async () => {
    vi.useFakeTimers();
    fetchCapability
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(true);
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 0,
      hasMore: false,
      events: [],
    });

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.error?.message).toBe(
      'Session history transport failed.',
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchCapability).toHaveBeenCalledTimes(2);
    expect(fetchWindow).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeUndefined();
  });

  test('caps automatic mounted-transcript recovery probes', async () => {
    vi.useFakeTimers();
    fetchCapability.mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(fetchCapability).toHaveBeenCalledTimes(4);
    expect(result.current.upgradeRequired).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(fetchCapability).toHaveBeenCalledTimes(4);
  });

  test('retains only explicit live flow and provider-notice rows beside the bounded projection', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
        event('e2', 'turn.completed', {
          turnId: 'turn-1',
          outputText: 'A1',
        }),
      ],
    });
    const session: ChatSession = {
      ...baseSession,
      messages: [
        { role: 'user', content: 'must not bypass the window' },
        {
          role: 'system',
          content: 'Flow attached',
          contentParts: [
            {
              type: 'flow-run-attached',
              flowRunAttached: {
                runId: 'run-1',
                definitionId: 'delivery',
                cwd: '/tmp/project',
                resumed: false,
              },
            },
          ],
        },
        { role: 'system', content: 'Sign in', ephemeral: true },
      ],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );

    await waitFor(() =>
      expect(result.current.messages.map((message) => message.content)).toEqual(
        ['Q1', 'A1', 'Flow attached', 'Sign in'],
      ),
    );
  });

  test('orders a live flow marker before a later bounded REST turn', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'turn-1',
          prompt: 'Later question',
          createdAt: '2026-08-09T00:00:03.000Z',
        }),
        event('e2', 'turn.completed', {
          turnId: 'turn-1',
          outputText: 'Later answer',
          createdAt: '2026-08-09T00:00:04.000Z',
        }),
      ],
    });
    const session: ChatSession = {
      ...baseSession,
      messages: [
        {
          id: 'flow-1',
          role: 'system',
          content: 'Flow attached',
          timestamp: Date.parse('2026-08-09T00:00:01.000Z'),
          contentParts: [
            {
              type: 'flow-run-attached',
              flowRunAttached: {
                runId: 'run-1',
                definitionId: 'delivery',
                cwd: '/tmp/project',
                resumed: false,
              },
            },
          ],
        },
      ],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );

    await waitFor(() =>
      expect(result.current.messages.map((message) => message.content)).toEqual(
        ['Flow attached', 'Later question', 'Later answer'],
      ),
    );
    expect(result.current.messages.map((message) => message.id)).toEqual([
      'flow-1',
      'e1:user',
      'e1:assistant',
    ]);
  });

  test('keeps one stable optimistic prompt through live canonical arrival, then reconciles on settlement', async () => {
    let resolveWindow: ((page: Record<string, unknown>) => void) | undefined;
    fetchWindow.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWindow = resolve;
        }),
    );
    const session = {
      ...baseSession,
      orchestrationTurnOpen: true,
      openTurnId: 'turn-pending',
      messages: [
        {
          role: 'user' as const,
          content: 'pending prompt',
          clientId: 'client-prompt-1',
        },
      ],
    };
    const { result, rerender } = renderHook(
      ({ current }) => useActiveChatTranscript('http://station.test', current),
      { initialProps: { current: session } },
    );
    await waitFor(() =>
      expect(result.current.messages.map((message) => message.content)).toEqual(
        ['pending prompt'],
      ),
    );
    expect(result.current.messages[0]?.id).toBe('client-prompt-1');

    resolveWindow?.({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'turn-pending',
          prompt: 'pending prompt',
        }),
      ],
    });
    await waitFor(() =>
      expect(result.current.messages[0]?.id).toBe('client-prompt-1'),
    );
    expect(
      result.current.messages.filter(
        (message) => message.content === 'pending prompt',
      ),
    ).toHaveLength(1);

    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'turn-pending',
          prompt: 'pending prompt',
        }),
      ],
    });
    rerender({
      current: {
        ...session,
        orchestrationTurnOpen: false,
        orchestrationHistoryRevision: 1,
      },
    });
    await waitFor(() => expect(result.current.messages[0]?.id).toBe('e1:user'));
    expect(
      result.current.messages.filter(
        (message) => message.content === 'pending prompt',
      ),
    ).toHaveLength(1);
    expect(result.current.messages[0]).toMatchObject({
      sourceEventId: 'e1',
      sessionId: 'thread-1',
      turnId: 'turn-pending',
    });
  });

  test('never copies a canonical input identity onto an optimistic row by matching content', async () => {
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 1,
      hasMore: false,
      events: [
        event('durable-event', 'turn.started', {
          turnId: 'durable-turn',
          prompt: 'same text',
        }),
      ],
    });
    const session: ChatSession = {
      ...baseSession,
      orchestrationTurnOpen: true,
      openTurnId: 'other-open-turn',
      messages: [
        { role: 'user', content: 'same text', clientId: 'optimistic-row' },
      ],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(result.current.messages[0]).toMatchObject({
      id: 'optimistic-row',
      clientId: 'optimistic-row',
    });
    expect(result.current.messages[0]?.sourceEventId).toBeUndefined();
    expect(result.current.messages[0]?.sessionId).toBeUndefined();
    expect(result.current.messages[0]?.turnId).toBeUndefined();
  });

  test('recovers child events that arrive before the handoff HTTP receipt and renders the prompt, answer, and marker once', async () => {
    fetchWindow
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({
        protocolVersion: 1,
        conversationId: 'thread-1',
        currentSessionId: 'thread-1:session:child',
        watermark: 2,
        hasMore: false,
        handoffs: [
          {
            predecessorSessionId: 'thread-1',
            sessionId: 'thread-1:session:child',
            idempotencyKey: 'handoff-fast',
            targetAgentId: 'codex',
            targetConnectionId: 'codex',
            createdAt: '2026-08-09T00:00:01.500Z',
            carried: [
              'authorizedTranscript',
              'ownerTenantWorkspace',
              'targetAgentModel',
            ],
            reset: ['providerNativeCursor', 'toolState'],
          },
        ],
        contextBoundaries: [
          {
            boundaryId: 'boundary-consumed',
            successorSessionId: 'thread-1:session:child',
            policy: 'empty-next-cold-start',
            priorTranscriptInjected: false,
            consumedAt: '2026-08-09T00:00:01.750Z',
          },
        ],
        events: [
          event('e1', 'turn.started', {
            threadId: 'thread-1:session:child',
            turnId: 'handoff-turn',
            prompt: 'fast follow up',
            createdAt: '2026-08-09T00:00:02.000Z',
          }),
          event('e2', 'turn.completed', {
            threadId: 'thread-1:session:child',
            turnId: 'handoff-turn',
            outputText: 'fast answer',
            createdAt: '2026-08-09T00:00:03.000Z',
          }),
        ],
      });
    const pending: ChatSession = {
      ...baseSession,
      status: 'sending',
      messages: [
        {
          role: 'user',
          content: 'fast follow up',
          clientId: 'handoff:fast-key',
        },
      ],
    };
    const { result, rerender } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      { initialProps: { session: pending } },
    );
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(1));
    expect(result.current.messages.map((message) => message.content)).toEqual([
      'fast follow up',
    ]);

    rerender({
      session: {
        ...pending,
        status: 'idle',
        currentSessionId: 'thread-1:session:child',
        orchestrationHistoryRevision: 1,
      },
    });

    await waitFor(() =>
      expect(fetchWindow.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
    await waitFor(() =>
      expect(
        result.current.messages.filter(
          (message) => message.content === 'fast answer',
        ),
      ).toHaveLength(1),
    );
    expect(
      result.current.messages.filter(
        (message) => message.content === 'fast follow up',
      ),
    ).toHaveLength(1);
    expect(
      result.current.messages.filter((message) =>
        message.contentParts?.some(
          (part) => part.type === 'conversation-handoff',
        ),
      ),
    ).toHaveLength(1);
    expect(
      result.current.messages.filter((message) =>
        message.contentParts?.some(
          (part) => part.type === 'conversation-context-boundary',
        ),
      ),
    ).toHaveLength(1);
  });

  /**
   * #2304: while a turn is open, the prompt row restored by `turn.started`
   * (the local `event-input:` row other clients and replay get) owns the
   * prompt. The projection stamps a whole turn with that ONE `turn.started`
   * time, so the same turn's projected activity row carries the identical
   * millisecond — and the merge's tie-break by input order used to put the
   * live prompt, appended after the projection, BELOW its own activity.
   * The local row is built by the real turn handler, and its timestamp is
   * the same `createdAt` the projection stamps, so the tie is the real one.
   */
  test('an open turn renders its prompt above the activity the same turn produced', async () => {
    const id = 'thread-1';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Open turn order',
      orchestrationSessionStarted: true,
    });
    try {
      const started = event('e3', 'turn.started', {
        turnId: 'turn-2',
        prompt: 'why did you stop?',
      });
      handleTurnStartedEvent(
        started.event as Parameters<typeof handleTurnStartedEvent>[0],
      );
      // A reconnect the server could not replay hands the open turn's
      // rendering to the projection (archive#3352) — the path on which the
      // projected activity row and the live prompt row are both admitted.
      activeChatsStore.updateChat(id, { openTurnShellSuperseded: true });
      const chat = activeChatsStore.getSnapshot()[id];
      const localPrompt = chat.messages?.find(
        (message) => message.role === 'user',
      );
      expect(localPrompt).toMatchObject({
        clientId: 'event-input:e3',
        timestamp: Date.parse(started.event.createdAt),
      });
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 4,
        hasMore: false,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
          event('e2', 'turn.completed', { turnId: 'turn-1', outputText: 'A1' }),
          started,
          event('e4', 'content.text-delta', {
            turnId: 'turn-2',
            delta: 'Reading files',
          }),
        ],
      });
      const session = {
        ...baseSession,
        ...chat,
        id,
      } as unknown as ChatSession;
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() =>
        expect(
          result.current.messages.some(
            (message) => message.content === 'Reading files',
          ),
        ).toBe(true),
      );
      const rows = result.current.messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
      }));
      const activity = result.current.messages.find(
        (message) => message.content === 'Reading files',
      );
      // The tie this test exists for: same turn, same millisecond.
      expect(activity?.timestamp).toBe(localPrompt?.timestamp);
      expect(rows).toEqual([
        { id: 'e1:user', role: 'user', content: 'Q1' },
        { id: 'e1:assistant', role: 'assistant', content: 'A1' },
        { id: 'event-input:e3', role: 'user', content: 'why did you stop?' },
        { id: activity?.id, role: 'assistant', content: 'Reading files' },
      ]);
    } finally {
      activeChatsStore.removeChat(id);
    }
  });

  // The live OpenCode shape (cancel + re-prompt steer): the steer used to
  // render ABOVE the whole turn's work — above the very command it stopped —
  // so on a long turn it looked like it had never been sent.
  test('an open turn renders a steer after the work it interrupted, and says it stopped it', async () => {
    const id = 'thread-1';
    activeChatsStore.initChat(id, {
      agentSlug: 'opencode',
      agentName: 'OpenCode',
      title: 'Steer placement',
      orchestrationSessionStarted: true,
    });
    try {
      const acp = { provider: 'acp', turnId: 'turn-1' };
      const started = event('e1', 'turn.started', {
        ...acp,
        prompt: 'run the gates',
      });
      handleTurnStartedEvent(
        started.event as Parameters<typeof handleTurnStartedEvent>[0],
      );
      const steer = event('e3', 'turn.started', {
        ...acp,
        prompt: 'Still going?',
        inputKind: 'steer',
        steerInterruptedRun: true,
      });
      handleTurnStartedEvent(
        steer.event as Parameters<typeof handleTurnStartedEvent>[0],
      );
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 5,
        hasMore: false,
        events: [
          started,
          event('e2', 'tool.started', {
            ...acp,
            toolCallId: 'call-1',
            toolName: 'bash',
          }),
          steer,
          event('e4', 'tool.completed', {
            ...acp,
            toolCallId: 'call-1',
            toolName: 'bash',
            status: 'cancelled',
          }),
          event('e5', 'content.text-delta', { ...acp, delta: 'Stopped it.' }),
        ],
      });
      const session = {
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      } as unknown as ChatSession;
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() =>
        expect(
          result.current.messages.some(
            (message) => message.content === 'Stopped it.',
          ),
        ).toBe(true),
      );
      const rows = result.current.messages.map((message) => ({
        role: message.role,
        content: message.content,
        tool: message.contentParts?.find(
          (part) => part.type === 'tool-invocation',
        )?.state,
      }));
      expect(rows).toEqual([
        { role: 'user', content: 'run the gates', tool: undefined },
        { role: 'assistant', content: '', tool: 'cancelled' },
        { role: 'user', content: 'Still going?', tool: undefined },
        { role: 'assistant', content: 'Stopped it.', tool: undefined },
      ]);
      expect(
        result.current.messages.find(
          (message) => message.content === 'Still going?',
        )?.steerInterruptedRun,
      ).toBe(true);
    } finally {
      activeChatsStore.removeChat(id);
    }
  });

  /**
   * #2304: a client that attached to a turn already running never saw its
   * `turn.started` live, so the bounded window is the only place the turn's
   * server start exists. The window's start is from 2026-08-09, far from this
   * test's clock, so a seed from the local clock cannot pass.
   */
  test("seeds the open turn's server start from the window when no live turn.started stamped it", async () => {
    const id = 'thread-1';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Attached mid-turn',
      orchestrationSessionStarted: true,
    });
    try {
      activeChatsStore.updateChat(id, { orchestrationTurnOpen: true });
      const started = event('e3', 'turn.started', {
        turnId: 'turn-2',
        prompt: 'still running',
      });
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 4,
        hasMore: false,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
          event('e2', 'turn.completed', { turnId: 'turn-1', outputText: 'A1' }),
          started,
          event('e4', 'content.text-delta', { turnId: 'turn-2', delta: 'x' }),
        ],
      });
      const session = {
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      } as unknown as ChatSession;
      const view = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() =>
        expect(activeChatsStore.getSnapshot()[id]?.openTurnStartedAt).toBe(
          Date.parse(started.event.createdAt),
        ),
      );
      view.unmount();
    } finally {
      activeChatsStore.removeChat(id);
    }
  });

  test('does not seed a start from a window whose newest turn already ended', async () => {
    const id = 'thread-1';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Stale fold',
      orchestrationSessionStarted: true,
    });
    try {
      activeChatsStore.updateChat(id, { orchestrationTurnOpen: true });
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 2,
        hasMore: false,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
          event('e2', 'turn.completed', { turnId: 'turn-1', outputText: 'A1' }),
        ],
      });
      const session = {
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      } as unknown as ChatSession;
      const view = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      expect(
        activeChatsStore.getSnapshot()[id]?.openTurnStartedAt,
      ).toBeUndefined();
      view.unmount();
    } finally {
      activeChatsStore.removeChat(id);
    }
  });

  /**
   * #2304 M1: the SENDER's prompt is the composer's optimistic row, stamped by
   * `buildOutgoingUserMessage` from this client's clock. With that clock 5s
   * ahead of the server, keeping its own timestamp sorted the prompt below
   * the activity its own turn produced, even in the canonical row's slot.
   */
  test("the sender's optimistic prompt stays above its activity when this clock runs ahead of the server", async () => {
    const id = 'thread-1';
    const serverStart = '2026-08-09T00:00:03.000Z';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Skewed sender',
      orchestrationSessionStarted: true,
    });
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse(serverStart) + 5_000);
    const outgoing = buildOutgoingUserMessage([], 'why did you stop?');
    now.mockRestore();
    try {
      expect(outgoing.messages[0]?.timestamp).toBe(
        Date.parse(serverStart) + 5_000,
      );
      activeChatsStore.updateChat(id, {
        messages: outgoing.messages,
        pendingClientTurnId: 'client-turn',
        status: 'sending',
      });
      const started = event('e3', 'turn.started', {
        turnId: 'turn-2',
        prompt: 'why did you stop?',
      });
      handleTurnStartedEvent(
        started.event as Parameters<typeof handleTurnStartedEvent>[0],
      );
      activeChatsStore.updateChat(id, { openTurnShellSuperseded: true });
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 4,
        hasMore: false,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
          event('e2', 'turn.completed', { turnId: 'turn-1', outputText: 'A1' }),
          started,
          event('e4', 'content.text-delta', {
            turnId: 'turn-2',
            delta: 'Reading files',
          }),
        ],
      });
      const session = {
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      } as unknown as ChatSession;
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() =>
        expect(
          result.current.messages.some(
            (message) => message.content === 'Reading files',
          ),
        ).toBe(true),
      );
      expect(
        result.current.messages.map((message) => [message.id, message.content]),
      ).toEqual([
        ['e1:user', 'Q1'],
        ['e1:assistant', 'A1'],
        [outgoing.clientId, 'why did you stop?'],
        ['e3:assistant', 'Reading files'],
      ]);
    } finally {
      activeChatsStore.removeChat(id);
    }
  });

  /**
   * #2304 delta MEDIUM. Before `turn.started` the pending prompt is matched
   * to a projected row by CONTENT, which can be an older turn that sent the
   * same text. That row's time is not this prompt's: taking it rendered a
   * fresh "continue" at the top of the transcript.
   */
  test("a pending prompt matched only by content keeps its own time, not an older identical prompt's", async () => {
    const id = 'thread-1';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Repeat prompt',
      orchestrationSessionStarted: true,
    });
    const sendAt = Date.parse('2026-08-09T01:00:00.000Z');
    try {
      activeChatsStore.updateChat(id, {
        messages: [
          {
            role: 'user',
            content: 'continue',
            clientId: 'pending-continue',
            timestamp: sendAt,
          },
        ],
        pendingClientTurnId: 'client-turn-2',
        status: 'sending',
      });
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 5,
        hasMore: false,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'continue' }),
          event('e3', 'turn.completed', {
            turnId: 'turn-1',
            outputText: 'Old answer',
          }),
          event('e4', 'turn.started', { turnId: 'turn-x', prompt: 'other' }),
          event('e5', 'turn.completed', {
            turnId: 'turn-x',
            outputText: 'Other answer',
          }),
        ],
      });
      const session = {
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      } as unknown as ChatSession;
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() =>
        expect(
          result.current.messages.some(
            (message) => message.content === 'Other answer',
          ),
        ).toBe(true),
      );
      const last = result.current.messages.at(-1);
      expect(last).toMatchObject({
        id: 'pending-continue',
        content: 'continue',
        timestamp: sendAt,
      });
    } finally {
      activeChatsStore.removeChat(id);
    }
  });

  /**
   * #2304 round 4, MEDIUM 2. Two local unstamped "continue" sends (both
   * `turn.started` lost in gaps): only the CURRENT one may claim the open
   * turn's prompt row. An older one used to take it, hiding its own older
   * prompt and leaving the current send below its activity.
   */
  test("only the current pending send claims the open turn's prompt row", async () => {
    const id = 'thread-1';
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Two continues',
      orchestrationSessionStarted: true,
    });
    try {
      activeChatsStore.updateChat(id, {
        messages: [
          {
            role: 'user',
            content: 'continue',
            clientId: 'older-continue',
            timestamp: Date.parse('2026-08-09T00:00:03.500Z'),
          },
          {
            role: 'assistant',
            content: 'A2',
            timestamp: Date.parse('2026-08-09T00:00:04.000Z'),
          },
          {
            role: 'user',
            content: 'continue',
            clientId: 'current-continue',
            timestamp: Date.parse('2026-08-09T00:00:09.000Z'),
          },
        ],
        status: 'sending',
        orchestrationTurnOpen: true,
        openTurnShellSuperseded: true,
      });
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 6,
        hasMore: false,
        events: [
          event('e3', 'turn.started', { turnId: 'turn-2', prompt: 'continue' }),
          event('e4', 'turn.completed', { turnId: 'turn-2', outputText: 'A2' }),
          event('e5', 'turn.started', { turnId: 'turn-3', prompt: 'continue' }),
          event('e6', 'content.text-delta', {
            turnId: 'turn-3',
            delta: 'turn3 work',
          }),
        ],
      });
      const session = {
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
      } as unknown as ChatSession;
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() =>
        expect(
          result.current.messages.some(
            (message) => message.content === 'turn3 work',
          ),
        ).toBe(true),
      );
      expect(
        result.current.messages.map((message) => [message.id, message.content]),
      ).toEqual([
        ['e3:user', 'continue'],
        ['e3:assistant', 'A2'],
        ['current-continue', 'continue'],
        ['e5:assistant', 'turn3 work'],
      ]);
    } finally {
      activeChatsStore.removeChat(id);
    }
  });

  describe('#2304 seeding guards', () => {
    const id = 'thread-1';
    const started = (turnId: string, fields = {}) =>
      event('e3', 'turn.started', { turnId, prompt: 'running', ...fields });

    async function seedFrom(
      events: unknown[],
      chatPatch: Record<string, unknown> = {},
      sessionPatch: Record<string, unknown> = {},
    ) {
      activeChatsStore.initChat(id, {
        agentSlug: 'codex',
        agentName: 'Codex',
        title: 'Seed guard',
        orchestrationSessionStarted: true,
      });
      activeChatsStore.updateChat(id, {
        orchestrationTurnOpen: true,
        ...chatPatch,
      });
      fetchWindow.mockResolvedValue({
        protocolVersion: 1,
        watermark: 9,
        hasMore: false,
        events,
      });
      const session = {
        ...baseSession,
        ...activeChatsStore.getSnapshot()[id],
        id,
        ...sessionPatch,
      } as unknown as ChatSession;
      const view = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      await waitFor(() => expect(view.result.current.settled).toBe(true));
      await waitFor(() => expect(fetchWindow).toHaveBeenCalled());
      const value = activeChatsStore.getSnapshot()[id]?.openTurnStartedAt;
      view.unmount();
      activeChatsStore.removeChat(id);
      return value;
    }

    test('baseline: an open turn in the window seeds its start', async () => {
      expect(await seedFrom([started('turn-2')])).toBe(
        Date.parse(started('turn-2').event.createdAt),
      );
    });

    test("a window whose open turn is not the fold's openTurnId does not seed", async () => {
      expect(
        await seedFrom([started('turn-2')], { openTurnId: 'turn-9' }),
      ).toBeUndefined();
    });

    test('a turn.started for another execution session does not seed', async () => {
      expect(
        await seedFrom([started('turn-2', { threadId: 'other-thread' })]),
      ).toBeUndefined();
    });

    test('a steer is more input on the open turn, not its start', async () => {
      const steer = event('e5', 'turn.started', {
        turnId: 'turn-2',
        inputKind: 'steer',
        prompt: 'also this',
      });
      expect(await seedFrom([started('turn-2'), steer])).toBe(
        Date.parse(started('turn-2').event.createdAt),
      );
      expect(await seedFrom([steer])).toBeUndefined();
    });

    test('an interrupted-turn boundary ends the open turn', async () => {
      expect(
        await seedFrom([
          started('turn-2'),
          event('e6', 'session.state-changed', {
            interruptedTurnBoundary: { boundaryId: 'boundary-1' },
          }),
        ]),
      ).toBeUndefined();
    });

    test("a live stamp that landed after this render's props wins over the window", async () => {
      const live = Date.parse('2026-09-22T12:00:00.000Z');
      // The store already holds the live `turn.started` stamp; the props this
      // render was given predate it.
      expect(
        await seedFrom(
          [started('turn-2')],
          { openTurnStartedAt: live },
          { openTurnStartedAt: undefined },
        ),
      ).toBe(live);
    });

    test("a replay never seeds: its clock is the tape's elapsed time", async () => {
      const { registerReplayThread, unregisterReplayThread } = await import(
        '../hooks/orchestration/replay/replay-registry'
      );
      const { EMPTY_REPLAY_HISTORY, setReplayHistory } = await import(
        '../hooks/orchestration/replay/history'
      );
      const replayId = registerReplayThread();
      activeChatsStore.initChat(replayId, {
        agentSlug: 'codex',
        agentName: 'Codex',
        title: 'Replay',
        orchestrationSessionStarted: true,
        replay: { sourceThreadId: 'thread-1', tapeEventCount: 1 },
      });
      activeChatsStore.updateChat(replayId, { orchestrationTurnOpen: true });
      // The replay's history, as the player publishes it: the tape's events
      // re-addressed to the replay thread. It shows an open turn, exactly
      // what a live reader would seed from.
      const replayStart = started('turn-2', { threadId: replayId });
      setReplayHistory(replayId, {
        ...EMPTY_REPLAY_HISTORY,
        settled: true,
        events: [replayStart] as typeof EMPTY_REPLAY_HISTORY.events,
      });
      try {
        const view = renderHook(() =>
          useActiveChatTranscript('', {
            ...baseSession,
            ...activeChatsStore.getSnapshot()[replayId],
            id: replayId,
          } as unknown as ChatSession),
        );
        // The replay reader is live (it projects the replay history) ...
        await waitFor(() =>
          expect(
            view.result.current.messages.some(
              (message) => message.content === 'running',
            ),
          ).toBe(true),
        );
        expect(view.result.current.enabled).toBe(true);
        // ... and still does not seed a start.
        expect(
          activeChatsStore.getSnapshot()[replayId]?.openTurnStartedAt,
        ).toBeUndefined();
        view.unmount();
      } finally {
        setReplayHistory(replayId, null);
        activeChatsStore.removeChat(replayId);
        unregisterReplayThread(replayId);
      }
    });

    test('a turn.started for this turn stamps from the server; a steer does not move it', () => {
      activeChatsStore.initChat(id, {
        agentSlug: 'codex',
        agentName: 'Codex',
        title: 'Steer',
      });
      try {
        handleTurnStartedEvent(
          started('turn-2').event as Parameters<
            typeof handleTurnStartedEvent
          >[0],
        );
        handleTurnStartedEvent(
          event('e5', 'turn.started', {
            turnId: 'turn-2',
            inputKind: 'steer',
            prompt: 'also this',
          }).event as Parameters<typeof handleTurnStartedEvent>[0],
        );
        expect(activeChatsStore.getSnapshot()[id]?.openTurnStartedAt).toBe(
          Date.parse(started('turn-2').event.createdAt),
        );
      } finally {
        activeChatsStore.removeChat(id);
      }
    });
  });

  test('keeps historical canonical users in place while only the current optimistic prompt owns the live row', async () => {
    fetchWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 2,
        hasMore: false,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
          event('e2', 'turn.completed', {
            turnId: 'turn-1',
            outputText: 'A1',
          }),
        ],
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 4,
        hasMore: false,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
          event('e2', 'turn.completed', {
            turnId: 'turn-1',
            outputText: 'A1',
          }),
          event('e3', 'turn.started', { turnId: 'turn-2', prompt: 'Q2' }),
          event('e4', 'turn.completed', {
            turnId: 'turn-2',
            outputText: 'A2',
          }),
        ],
      });
    const activeSession: ChatSession = {
      ...baseSession,
      status: 'sending',
      orchestrationTurnOpen: true,
      openTurnId: 'turn-2',
      messages: [
        { role: 'user', content: 'Q1', clientId: 'client-1' },
        { role: 'assistant', content: 'A1' },
        { role: 'user', content: 'Q2', clientId: 'client-2' },
      ],
    };
    const { result, rerender } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      { initialProps: { session: activeSession } },
    );

    await waitFor(() =>
      expect(result.current.messages.map((message) => message.content)).toEqual(
        ['Q1', 'A1', 'Q2'],
      ),
    );
    expect(result.current.messages.map((message) => message.id)).toEqual([
      'e1:user',
      'e1:assistant',
      'client-2',
    ]);

    rerender({
      session: {
        ...activeSession,
        status: 'idle',
        orchestrationTurnOpen: false,
        orchestrationHistoryRevision: 1,
      },
    });
    await waitFor(() =>
      expect(result.current.messages.map((message) => message.content)).toEqual(
        ['Q1', 'A1', 'Q2', 'A2'],
      ),
    );
    expect(result.current.messages.map((message) => message.id)).toEqual([
      'e1:user',
      'e1:assistant',
      'e3:user',
      'e3:assistant',
    ]);
  });

  test('loads an unloaded selected turn lazily through the history owner and stops at that turn', async () => {
    fetchWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 30,
        hasMore: true,
        nextCursor: 'page-two',
        events: [
          event('e30', 'turn.started', { turnId: 'latest', prompt: 'Latest' }),
        ],
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 30,
        hasMore: true,
        nextCursor: 'page-three',
        events: [
          event('e20', 'turn.started', { turnId: 'middle', prompt: 'Middle' }),
        ],
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 30,
        hasMore: true,
        nextCursor: 'not-requested',
        events: [
          event('e10', 'turn.started', {
            turnId: 'chosen',
            prompt: 'Chosen older turn',
          }),
        ],
      });
    const view = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(view.result.current.settled).toBe(true));
    expect(fetchWindow).toHaveBeenCalledTimes(1);
    expect(
      view.result.current.messages.some((row) => row.turnId === 'chosen'),
    ).toBe(false);
    let found = false;
    await act(async () => {
      found = (await view.result.current.loadTurn('chosen')) === true;
    });
    expect(found).toBe(true);
    expect(fetchWindow).toHaveBeenCalledTimes(3);
    expect(
      fetchWindow.mock.calls.slice(1).map((call) => call[2].cursor),
    ).toEqual(['page-two', 'page-three']);
    expect(
      view.result.current.messages.some(
        (row) => row.content === 'Chosen older turn',
      ),
    ).toBe(true);
    await act(async () => {
      expect(await view.result.current.loadTurn('chosen')).toBe(true);
    });
    expect(fetchWindow).toHaveBeenCalledTimes(3);
  });

  // A jump reads older pages on the same request slot as the newest-window
  // read, so it retires one that is still in flight. That read was the
  // catch-up for a bumped revision: it must be asked again once the jump is
  // done, or the transcript stays held until some later revision.
  test('a turn jump during catch-up re-runs the catch-up read it retired', async () => {
    const newest = {
      protocolVersion: 1,
      watermark: 30,
      hasMore: true,
      nextCursor: 'older',
      events: [
        event('e30', 'turn.started', { turnId: 'latest', prompt: 'Latest' }),
      ],
    };
    fetchWindow
      .mockResolvedValueOnce(newest)
      // The catch-up read: still in flight when the jump starts.
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 30,
        hasMore: false,
        events: [
          event('e10', 'turn.started', {
            turnId: 'chosen',
            prompt: 'Chosen older turn',
          }),
        ],
      })
      .mockResolvedValueOnce({
        ...newest,
        watermark: 31,
        events: [
          ...newest.events,
          event('e31', 'turn.completed', {
            turnId: 'latest',
            outputText: 'Caught up',
          }),
        ],
      });
    const view = renderHook(
      ({ chat }) => useActiveChatTranscript('http://station.test', chat),
      { initialProps: { chat: baseSession } },
    );
    await waitFor(() => expect(view.result.current.settled).toBe(true));

    view.rerender({
      chat: { ...baseSession, orchestrationHistoryRevision: 1 } as ChatSession,
    });
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
    expect(view.result.current.catchingUp).toBe(true);

    let found = false;
    await act(async () => {
      found = (await view.result.current.loadTurn('chosen')) === true;
    });
    expect(found).toBe(true);

    await waitFor(() => expect(view.result.current.catchingUp).toBe(false));
    expect(fetchWindow).toHaveBeenCalledTimes(4);
    // The re-run is a newest-window read, not another older page.
    expect(fetchWindow.mock.calls[2]?.[2]).toMatchObject({ cursor: 'older' });
    expect(fetchWindow.mock.calls[3]?.[2]).toMatchObject({ turnLimit: 10 });
    expect(fetchWindow.mock.calls[3]?.[2]).not.toHaveProperty('cursor');
    const contents = view.result.current.messages.map((row) => row.content);
    expect(contents).toContain('Chosen older turn');
    expect(contents).toContain('Caught up');
    view.unmount();
  });

  test('a cancelled turn jump does not fetch older pages', async () => {
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 30,
      hasMore: true,
      nextCursor: 'older',
      events: [
        event('e30', 'turn.started', { turnId: 'latest', prompt: 'Latest' }),
      ],
    });
    const view = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(view.result.current.settled).toBe(true));
    const abort = new AbortController();
    abort.abort();
    await act(async () => {
      expect(
        await view.result.current.loadTurn('older-turn', abort.signal),
      ).toBe(false);
    });
    expect(fetchWindow).toHaveBeenCalledTimes(1);
  });

  test('retains the event displaced from a sliding newest window after older pages were loaded', async () => {
    const turns = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, offset) => {
        const turn = from + offset;
        return event(`e${turn}`, 'turn.started', {
          turnId: `turn-${turn}`,
          prompt: `Q${turn}`,
        });
      });
    fetchWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 101,
        hasMore: true,
        nextCursor: 'older-90',
        events: turns(91, 100),
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 101,
        hasMore: false,
        events: turns(71, 90),
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 102,
        hasMore: true,
        nextCursor: 'ignored-newest-cursor',
        events: turns(92, 101),
      });
    const { result, rerender } = renderHook(
      ({ revision }) =>
        useActiveChatTranscript('http://station.test', {
          ...baseSession,
          orchestrationHistoryRevision: revision,
        }),
      { initialProps: { revision: 0 } },
    );
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    await act(async () => result.current.loadOlder());
    expect(result.current.messages).toHaveLength(30);

    rerender({ revision: 1 });
    await waitFor(() => expect(result.current.messages).toHaveLength(31));
    expect(result.current.messages.map((message) => message.content)).toEqual(
      Array.from({ length: 31 }, (_, index) => `Q${index + 71}`),
    );
    expect(
      new Set(result.current.messages.map((message) => message.id)).size,
    ).toBe(31);
    expect(result.current.hasMore).toBe(false);
  });

  // A capped newest page can be its turn's `turn.started` plus its tail. The
  // host says so (`turnStartDetached`) and its cursor reads the gap, which
  // the reader fills itself: the middle of the turn must not wait for a
  // scroll to the top, and must not depend on live frames this tab missed.
  describe('a detached turn start', () => {
    const turnEvents = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, offset) => {
        const sequence = from + offset;
        return sequence === 6
          ? event('e6', 'turn.started', { turnId: 'turn-6', prompt: 'Q6' })
          : event(`e${sequence}`, 'content.text-delta', {
              turnId: sequence < 6 ? 'turn-1' : 'turn-6',
              itemId: `answer-${sequence < 6 ? 1 : 6}`,
              delta: `${sequence} `,
            });
      });
    const turn9 = (from: number, to: number) => [
      ...(from === 9
        ? [event('e9', 'turn.started', { turnId: 'turn-9', prompt: 'Q9' })]
        : []),
      ...Array.from({ length: to - Math.max(from, 10) + 1 }, (_, offset) =>
        event(`e${Math.max(from, 10) + offset}`, 'content.text-delta', {
          turnId: 'turn-9',
          itemId: 'answer-9',
          delta: `${Math.max(from, 10) + offset} `,
        }),
      ),
    ];
    const sequences = (events: readonly { sequence: number }[]) =>
      events.map((item) => item.sequence);
    const cursorOf = (call: number) =>
      (fetchWindow.mock.calls[call]?.[2] as { cursor?: string } | undefined)
        ?.cursor;

    // #4266: until the fill reaches the detached start, the window holds the
    // turn's prompt and tail only. Its terminal outputText is the whole
    // reply, so adopting it then would pull the missing middle to the bottom.
    test.each([
      // Before the fill the window shows only the tail; adopting the whole
      // reply then would pull the missing middle below it.
      ['A. B. C.', 'A. B. C.'],
      // Once the fill closes the turn, its terminal text is adopted again,
      // including the last words the stream dropped.
      ['A. B. C. D.', 'A. B. C. D.'],
    ])(
      'a detached turn adopts no terminal text until the fill reaches its start (outputText %j)',
      async (outputText, whole) => {
        const assistantText = (messages: ChatSession['messages']) =>
          messages
            .filter((message) => message.role === 'assistant')
            .map((message) => message.content ?? '')
            .join('|');
        const answer = (id: string, delta: string) =>
          event(id, 'content.text-delta', {
            turnId: 'turn-6',
            itemId: 'answer-6',
            delta,
          });
        const start = event('e6', 'turn.started', {
          turnId: 'turn-6',
          prompt: 'Q6',
        });
        let releaseFill!: (page: unknown) => void;
        fetchWindow
          .mockResolvedValueOnce({
            protocolVersion: 1,
            watermark: 12,
            hasMore: true,
            nextCursor: 'gap',
            turnStartDetached: true,
            events: [
              start,
              answer('e11', 'C.'),
              event('e12', 'turn.completed', {
                turnId: 'turn-6',
                outputText,
              }),
            ],
          })
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                releaseFill = resolve;
              }),
          );
        const { result } = renderHook(() =>
          useActiveChatTranscript('http://detached-partial.test', baseSession),
        );
        await waitFor(() => expect(releaseFill).toBeTypeOf('function'));
        await waitFor(() =>
          expect(assistantText(result.current.messages)).toBe('C.'),
        );
        await act(async () =>
          releaseFill({
            protocolVersion: 1,
            watermark: 12,
            hasMore: false,
            events: [start, answer('e7', 'A. '), answer('e8', 'B. ')],
          }),
        );
        await waitFor(() =>
          expect(assistantText(result.current.messages)).toBe(whole),
        );
      },
    );

    // A fill closed the start and older history was loaded; a later reload
    // of the same long turn lands above what is held again. Until its fill
    // reaches what is held, that gap is a hole in the turn's text.
    test.each([
      // Ends with the streamed tail: the final-answer fallback would replace
      // that tail with it whole, pulling in the hole (D.) and repeating A-C.
      ['A. B. C. D. E.', 'D.'],
      // Ends with words the stream dropped (F.): adopted once whole again.
      ['A. B. C. D. E. F.', 'F.'],
    ])(
      'a reload over held history marks its detached start partial again until the fill reaches what is held (outputText %j)',
      async (outputText, adoptedOnlyWhenWhole) => {
        const assistantText = (messages: ChatSession['messages']) =>
          messages
            .filter((message) => message.role === 'assistant')
            .map((message) => message.content ?? '')
            .join('|');
        const answer = (id: string, delta: string) =>
          event(id, 'content.text-delta', {
            turnId: 'turn-6',
            itemId: 'answer-6',
            delta,
          });
        const start = event('e6', 'turn.started', {
          turnId: 'turn-6',
          prompt: 'Q6',
        });
        let releaseHeldFill!: (page: unknown) => void;
        fetchWindow
          // A fresh read: the start and its tail.
          .mockResolvedValueOnce({
            protocolVersion: 1,
            watermark: 11,
            hasMore: true,
            nextCursor: 'gap',
            turnStartDetached: true,
            events: [start, answer('e11', 'C. ')],
          })
          // Its fill reaches the start: closed.
          .mockResolvedValueOnce({
            protocolVersion: 1,
            watermark: 11,
            hasMore: true,
            nextCursor: 'older',
            events: [start, answer('e7', 'A. '), answer('e8', 'B. ')],
          })
          // Load older.
          .mockResolvedValueOnce({
            protocolVersion: 1,
            watermark: 11,
            hasMore: false,
            events: [
              event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
            ],
          })
          // A later reload: the start again, then only the newest tail.
          .mockResolvedValueOnce({
            protocolVersion: 1,
            watermark: 21,
            hasMore: true,
            nextCursor: 'gap-2',
            turnStartDetached: true,
            events: [
              start,
              // A tool row: the text after it is a suffix of the terminal
              // text, which the final-answer fallback would replace whole.
              event('e18', 'tool.started', {
                turnId: 'turn-6',
                toolCallId: 'call-1',
                toolName: 'exec',
              }),
              event('e19', 'tool.completed', {
                turnId: 'turn-6',
                toolCallId: 'call-1',
                toolName: 'exec',
                status: 'success',
                output: 'ok',
              }),
              answer('e20', 'E.'),
              event('e21', 'turn.completed', {
                turnId: 'turn-6',
                outputText,
              }),
            ],
          })
          // Its fill toward what is held, still outstanding.
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                releaseHeldFill = resolve;
              }),
          );
        const { result, rerender } = renderHook(
          ({ revision }) =>
            useActiveChatTranscript('http://detached-held.test', {
              ...baseSession,
              orchestrationHistoryRevision: revision,
            }),
          { initialProps: { revision: 0 } },
        );
        await waitFor(() =>
          expect(assistantText(result.current.messages)).toBe('A. B. C. '),
        );
        await act(async () => result.current.loadOlder());
        rerender({ revision: 1 });
        await waitFor(() => expect(releaseHeldFill).toBeTypeOf('function'));
        await waitFor(() =>
          expect(assistantText(result.current.messages)).toContain('E.'),
        );
        // The hole (D.) is not pulled in from the terminal text, and what is
        // held is not repeated.
        expect(assistantText(result.current.messages)).not.toContain(
          adoptedOnlyWhenWhole,
        );
        expect(assistantText(result.current.messages).split('A.')).toHaveLength(
          2,
        );
        await act(async () =>
          releaseHeldFill({
            protocolVersion: 1,
            watermark: 21,
            hasMore: true,
            nextCursor: 'older-2',
            events: [answer('e11', 'C. '), answer('e15', 'D. ')],
          }),
        );
        // The fill reached what is held: the turn is whole again, once.
        await waitFor(() =>
          expect(assistantText(result.current.messages)).toContain(
            adoptedOnlyWhenWhole,
          ),
        );
        expect(assistantText(result.current.messages)).toContain('D.');
        expect(assistantText(result.current.messages).split('A.')).toHaveLength(
          2,
        );
      },
    );

    test('a fill through two detached gaps clears both partial starts', async () => {
      const start6 = event('e6', 'turn.started', {
        turnId: 'turn-6',
        prompt: 'Q6',
      });
      const start9 = event('e9', 'turn.started', {
        turnId: 'turn-9',
        prompt: 'Q9',
      });
      const answer = (n: number) =>
        event(`e${n}`, 'content.text-delta', {
          turnId: n < 9 ? 'turn-6' : 'turn-9',
          itemId: 'answer',
          delta: `${n}`,
        });
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 8,
          hasMore: true,
          nextCursor: 'older',
          events: [start6, answer(8)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 8,
          hasMore: true,
          nextCursor: 'history',
          events: [
            event('e1', 'turn.started', { turnId: 'old', prompt: 'old' }),
          ],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 20,
          hasMore: true,
          nextCursor: 'gap6',
          turnStartDetached: true,
          events: [start6, answer(20)],
        })
        .mockRejectedValueOnce(new Error('gap6 failed'))
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 30,
          hasMore: true,
          nextCursor: 'gap9',
          turnStartDetached: true,
          events: [start9, answer(30)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 30,
          hasMore: true,
          nextCursor: 'older',
          events: [answer(8), start9, answer(20)],
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://two-gaps.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      await act(async () => result.current.loadOlder());
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(result.current.error?.message).toBe('gap6 failed'),
      );
      expect(
        'partialTurnStartEventIds' in result.current
          ? result.current.partialTurnStartEventIds.has('e6')
          : undefined,
      ).toBe(true);
      rerender({ revision: 2 });
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(6));
      await waitFor(() =>
        expect(
          'partialTurnStartEventIds' in result.current
            ? result.current.partialTurnStartEventIds.has('e9')
            : undefined,
        ).toBe(false),
      );
      expect(
        'partialTurnStartEventIds' in result.current
          ? result.current.partialTurnStartEventIds.has('e6')
          : undefined,
      ).toBe(false);
    });

    test('Load older resumes a failed contiguous reload gap before older history', async () => {
      const start = (n: number) =>
        event(`e${n}`, 'turn.started', {
          turnId: `turn-${n}`,
          prompt: `Q${n}`,
        });
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 10,
          hasMore: true,
          nextCursor: 'older',
          events: [start(9), start(10)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 10,
          hasMore: true,
          nextCursor: 'history',
          events: [start(5), start(6)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 20,
          hasMore: true,
          nextCursor: 'gap',
          events: [start(19), start(20)],
        })
        .mockRejectedValueOnce(new Error('gap failed'))
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 21,
          hasMore: true,
          nextCursor: 'new-gap',
          events: [start(20), start(21)],
        })
        .mockRejectedValueOnce(new Error('new gap failed'))
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 20,
          hasMore: true,
          nextCursor: 'gap-next',
          events: [start(14), start(15)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 20,
          hasMore: true,
          nextCursor: 'older',
          events: [start(9), start(10)],
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://contiguous-gap.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      await act(async () => result.current.loadOlder());
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(result.current.error?.message).toBe('gap failed'),
      );
      rerender({ revision: 2 });
      await waitFor(() =>
        expect(result.current.error?.message).toBe('new gap failed'),
      );
      await act(async () => result.current.loadOlder());
      expect(cursorOf(6)).toBe('new-gap');
      expect(sequences(result.current.events)).toContain(14);
    });

    test('Load older resumes a failed held gap before older history', async () => {
      const start = event('e6', 'turn.started', {
        turnId: 'turn-6',
        prompt: 'Q6',
      });
      const answer = (id: string, delta: string) =>
        event(id, 'content.text-delta', {
          turnId: 'turn-6',
          itemId: 'answer-6',
          delta,
        });
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 11,
          hasMore: true,
          nextCursor: 'gap',
          turnStartDetached: true,
          events: [start, answer('e11', 'C.')],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 11,
          hasMore: true,
          nextCursor: 'older',
          events: [start, answer('e7', 'A.')],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 11,
          hasMore: true,
          nextCursor: 'older-old',
          events: [
            event('e1', 'turn.started', { turnId: 'old', prompt: 'old' }),
          ],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 21,
          hasMore: true,
          nextCursor: 'gap2',
          turnStartDetached: true,
          events: [
            start,
            answer('e20', 'E.'),
            event('e21', 'turn.completed', {
              turnId: 'turn-6',
              outputText: 'A. C. D. E.',
            }),
          ],
        })
        .mockRejectedValueOnce(new Error('gap failed'))
        .mockRejectedValueOnce(new Error('page unavailable'))
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 21,
          hasMore: true,
          nextCursor: 'gap3',
          events: [answer('e15', 'D.')],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 21,
          hasMore: true,
          nextCursor: 'older',
          events: [answer('e11', 'C.')],
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://failed-held-gap.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
      await act(async () => result.current.loadOlder());
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(result.current.error?.message).toBe('gap failed'),
      );
      expect(
        'partialTurnStartEventIds' in result.current
          ? result.current.partialTurnStartEventIds.has('e6')
          : undefined,
      ).toBe(true);
      await act(async () => {
        await expect(
          result.current.loadOlder({ throwOnError: true }),
        ).rejects.toThrow('page unavailable');
      });
      expect(cursorOf(5)).toBe('gap2');
      expect(result.current.error?.message).toBe('page unavailable');
      await act(async () => result.current.loadOlder());
      expect(cursorOf(6)).toBe('gap2');
      expect(cursorOf(7)).toBe('gap3');
      expect(result.current.error).toBeUndefined();
      expect(sequences(result.current.events)).toContain(15);
      expect(
        'partialTurnStartEventIds' in result.current
          ? result.current.partialTurnStartEventIds.has('e6')
          : undefined,
      ).toBe(false);
    });

    test('a newer reload continues an interrupted held gap using its own cursor', async () => {
      const start = event('e6', 'turn.started', {
        turnId: 'turn-6',
        prompt: 'Q6',
      });
      const answer = (id: string) =>
        event(id, 'content.text-delta', {
          turnId: 'turn-6',
          itemId: 'answer-6',
          delta: id,
        });
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 11,
          hasMore: true,
          nextCursor: 'gap',
          turnStartDetached: true,
          events: [start, answer('e11')],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 11,
          hasMore: true,
          nextCursor: 'older',
          events: [start, answer('e7')],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 11,
          hasMore: true,
          nextCursor: 'older-old',
          events: [
            event('e1', 'turn.started', { turnId: 'old', prompt: 'old' }),
          ],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 21,
          hasMore: true,
          nextCursor: 'gap2',
          turnStartDetached: true,
          events: [start, answer('e20')],
        })
        .mockRejectedValueOnce(new Error('gap failed'))
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 22,
          hasMore: true,
          nextCursor: 'new-gap',
          events: [answer('e18'), answer('e22')],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 22,
          hasMore: true,
          nextCursor: 'older',
          events: [answer('e11'), answer('e15')],
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://reload-held-gap.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
      await act(async () => result.current.loadOlder());
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(result.current.error?.message).toBe('gap failed'),
      );
      rerender({ revision: 2 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toContain(15),
      );
      expect(cursorOf(6)).toBe('new-gap');
      expect(
        'partialTurnStartEventIds' in result.current
          ? result.current.partialTurnStartEventIds.has('e6')
          : undefined,
      ).toBe(false);
    });

    test('a fresh read fills the gap and leaves Load older after it', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'gap',
          turnStartDetached: true,
          events: [...turnEvents(6, 6), ...turnEvents(11, 12)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'older-turns',
          events: turnEvents(6, 10),
        });
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://detached-fresh.test', baseSession),
      );
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([
          6, 7, 8, 9, 10, 11, 12,
        ]),
      );
      expect(cursorOf(1)).toBe('gap');
      expect(result.current.hasMore).toBe(true);
      await act(async () => result.current.loadOlder());
      expect(cursorOf(2)).toBe('older-turns');
    });

    test('a reload with older pages loaded fills the gap this tab never streamed', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 5,
          hasMore: true,
          nextCursor: 'older',
          events: turnEvents(3, 5),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 5,
          hasMore: false,
          events: turnEvents(1, 2),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'gap',
          turnStartDetached: true,
          events: [...turnEvents(6, 6), ...turnEvents(11, 12)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: false,
          events: turnEvents(1, 10),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://detached-reload.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      await act(async () => result.current.loadOlder());
      expect(sequences(result.current.events)).toEqual([1, 2, 3, 4, 5]);

      rerender({ revision: 1 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual(
          Array.from({ length: 12 }, (_, index) => index + 1),
        ),
      );
      expect(cursorOf(3)).toBe('gap');
      expect(result.current.hasMore).toBe(false);
    });

    test('a reload that lands above what is held on a turn boundary reads down to it', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 5,
          hasMore: true,
          nextCursor: 'older',
          events: turnEvents(3, 5),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 5,
          hasMore: false,
          events: turnEvents(1, 2),
        })
        // Contiguous and not detached: it simply starts at turn 9's start,
        // above the newest event this reader holds.
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'below-9',
          events: turn9(9, 12),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: false,
          events: turnEvents(1, 8),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://boundary-reload.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      await act(async () => result.current.loadOlder());
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual(
          Array.from({ length: 12 }, (_, index) => index + 1),
        ),
      );
      expect(cursorOf(3)).toBe('below-9');
    });

    // The fill completes the newest turn; it is not the reader asking for
    // older history. A later reload still replaces the newest page, so a
    // long-mounted chat does not accumulate every event it ever filled.
    test('a fill does not make later reloads keep everything', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'gap',
          turnStartDetached: true,
          events: [...turnEvents(6, 6), ...turnEvents(11, 12)],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'older-turns',
          events: turnEvents(6, 10),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 14,
          hasMore: true,
          nextCursor: 'below-8',
          // Turn 6 is now the older turn the page cuts; turn 13 is whole.
          turnStartDetached: true,
          events: [
            ...turnEvents(6, 6),
            ...turnEvents(8, 12),
            event('e13', 'turn.started', { turnId: 'turn-13', prompt: 'Q13' }),
            event('e14', 'content.text-delta', {
              turnId: 'turn-13',
              itemId: 'answer-13',
              delta: '14',
            }),
          ],
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://fill-then-reload.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([
          6, 7, 8, 9, 10, 11, 12,
        ]),
      );
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([
          6, 8, 9, 10, 11, 12, 13, 14,
        ]),
      );
      expect(fetchWindow).toHaveBeenCalledTimes(3);
    });

    // The counterpart: a reader away from the end keeps what is held across
    // reloads, so the rows they read never leave the window; back at the
    // end, the next reload returns it to the bounded page.
    test('a reader away from the end keeps what is held until they are back at the end', async () => {
      const starts = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, offset) =>
          event(`e${from + offset}`, 'turn.started', {
            turnId: `turn-${from + offset}`,
            prompt: `Q${from + offset}`,
          }),
        );
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 10,
          hasMore: true,
          nextCursor: 'below-6',
          events: starts(6, 10),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'below-8',
          events: starts(8, 12),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 14,
          hasMore: true,
          nextCursor: 'below-10',
          events: starts(10, 14),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://reader-away.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([6, 7, 8, 9, 10]),
      );
      act(() =>
        result.current.setReaderPlace({ away: true, turnId: 'turn-6' }),
      );
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([
          6, 7, 8, 9, 10, 11, 12,
        ]),
      );
      act(() => result.current.setReaderPlace({ away: false }));
      rerender({ revision: 2 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([10, 11, 12, 13, 14]),
      );
      expect(result.current.hasMore).toBe(true);
    });

    // Away for hours, the kept window is bounded by turns, and trimmed only
    // above the turn the reader is reading.
    test('a window kept for a reader away is capped above the turn they read', async () => {
      const starts = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, offset) =>
          event(`e${from + offset}`, 'turn.started', {
            turnId: `turn-${from + offset}`,
            prompt: `Q${from + offset}`,
          }),
        );
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 200,
          hasMore: true,
          nextCursor: 'below-1',
          events: starts(1, 200),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 210,
          hasMore: true,
          nextCursor: 'below-195',
          events: starts(195, 210),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://reader-away-cap.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.events).toHaveLength(200));
      act(() =>
        result.current.setReaderPlace({ away: true, turnId: 'turn-150' }),
      );
      rerender({ revision: 1 });
      // 210 turns held: the oldest 10 go, all far above turn 150.
      await waitFor(() => expect(sequences(result.current.events)[0]).toBe(11));
      expect(result.current.events).toHaveLength(200);
      expect(sequences(result.current.events).at(-1)).toBe(210);
    });

    // The cap never reaches the turn being read, nor the five turns above it.
    test('a trim at the cap keeps the five turns above the turn being read', async () => {
      const starts = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, offset) =>
          event(`e${from + offset}`, 'turn.started', {
            turnId: `turn-${from + offset}`,
            prompt: `Q${from + offset}`,
          }),
        );
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 200,
          hasMore: true,
          nextCursor: 'below-1',
          events: starts(1, 200),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 210,
          hasMore: true,
          nextCursor: 'below-195',
          events: starts(195, 210),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://reader-away-margin.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.events).toHaveLength(200));
      act(() =>
        result.current.setReaderPlace({ away: true, turnId: 'turn-8' }),
      );
      rerender({ revision: 1 });
      // 210 turns held, 10 over the cap, but only turns 1 and 2 lie more than
      // five above turn 8: the window keeps turns 3 to 210.
      await waitFor(() => expect(sequences(result.current.events)[0]).toBe(3));
      expect(sequences(result.current.events)).toEqual(
        Array.from({ length: 208 }, (_, offset) => offset + 3),
      );
    });

    // A Station whose event log was replaced answers with a log the held
    // events are not in: a reader away from the end keeps none of them.
    const storeEvents = (store: string, from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, offset) =>
        event(`${store}-e${from + offset}`, 'turn.started', {
          turnId: `${store}-turn-${from + offset}`,
          prompt: `${store} Q${from + offset}`,
        }),
      );
    const eventIds = (events: readonly { event: { eventId?: string } }[]) =>
      events.map((item) => item.event.eventId);

    test('a replaced event log replaces what a reader away from the end holds', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 50,
          hasMore: true,
          nextCursor: 'below-46',
          events: storeEvents('old', 46, 50),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 3,
          hasMore: false,
          events: storeEvents('new', 1, 3),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://replaced-log-away.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.events).toHaveLength(5));
      act(() =>
        result.current.setReaderPlace({ away: true, turnId: 'old-turn-46' }),
      );
      rerender({ revision: 1 });
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(eventIds(result.current.events)).toEqual([
          'new-e1',
          'new-e2',
          'new-e3',
        ]),
      );
      expect(result.current.hasMore).toBe(false);
    });

    // A replaced log whose head has passed what is held still numbers a
    // shared event differently.
    test('a shared event at another sequence replaces what a reader away holds', async () => {
      const renumbered = storeEvents('old', 49, 50).map((item, offset) => ({
        ...item,
        sequence: 61 + offset,
      }));
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 50,
          hasMore: true,
          nextCursor: 'below-46',
          events: storeEvents('old', 46, 50),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 62,
          hasMore: true,
          nextCursor: 'below-61',
          events: renumbered,
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://replaced-log-renumbered.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.events).toHaveLength(5));
      act(() =>
        result.current.setReaderPlace({ away: true, turnId: 'old-turn-46' }),
      );
      rerender({ revision: 1 });
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([61, 62]),
      );
    });

    test('a replaced event log replaces the older pages a reader loaded', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 50,
          hasMore: true,
          nextCursor: 'below-46',
          events: storeEvents('old', 46, 50),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 50,
          hasMore: false,
          events: storeEvents('old', 41, 45),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 3,
          hasMore: false,
          events: storeEvents('new', 1, 3),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://replaced-log-older.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.events).toHaveLength(5));
      await act(async () => {
        await result.current.loadOlder();
      });
      await waitFor(() => expect(result.current.events).toHaveLength(10));
      rerender({ revision: 1 });
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(3));
      await waitFor(() =>
        expect(eventIds(result.current.events)).toEqual([
          'new-e1',
          'new-e2',
          'new-e3',
        ]),
      );
    });

    // The reader's place is the last conversation's list's; a switch leaves
    // the next conversation's window bounded.
    test('a switch to another conversation forgets that the reader was away', async () => {
      const starts = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, offset) =>
          event(`e${from + offset}`, 'turn.started', {
            turnId: `turn-${from + offset}`,
            prompt: `Q${from + offset}`,
          }),
        );
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 10,
          hasMore: true,
          nextCursor: 'below-6',
          events: starts(6, 10),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 5,
          hasMore: true,
          nextCursor: 'below-1',
          events: starts(1, 5),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 7,
          hasMore: true,
          nextCursor: 'below-3',
          events: starts(3, 7),
        });
      const { result, rerender } = renderHook(
        ({ id, revision }) =>
          useActiveChatTranscript('http://reader-away-switch.test', {
            ...baseSession,
            id,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { id: 'thread-1', revision: 0 } },
      );
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([6, 7, 8, 9, 10]),
      );
      act(() =>
        result.current.setReaderPlace({ away: true, turnId: 'turn-6' }),
      );
      rerender({ id: 'thread-2', revision: 0 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([1, 2, 3, 4, 5]),
      );
      rerender({ id: 'thread-2', revision: 1 });
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(3));
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([3, 4, 5, 6, 7]),
      );
    });

    // A finished turn is followed by a turnless `session.state-changed`, and a
    // steer re-announces the turn mid-way: neither may hide where it started.
    test('a finished, steered turn still reads whole', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 13,
          hasMore: true,
          nextCursor: 'gap',
          turnStartDetached: true,
          events: [
            ...turnEvents(6, 6),
            event('e11', 'turn.started', {
              turnId: 'turn-6',
              inputKind: 'steer',
              prompt: 'Steer',
            }),
            ...turnEvents(12, 12),
            event('e13', 'session.state-changed', {
              from: 'running',
              to: 'idle',
            }),
          ],
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 13,
          hasMore: false,
          events: turnEvents(6, 10),
        });
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://finished-steered.test', baseSession),
      );
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([
          6, 7, 8, 9, 10, 11, 12, 13,
        ]),
      );
      expect(cursorOf(1)).toBe('gap');
    });

    test('a fill a newer reload cut short is still owed', async () => {
      let resolveFirstFill: ((page: unknown) => void) | undefined;
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 5,
          hasMore: true,
          nextCursor: 'older',
          events: turnEvents(3, 5),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 5,
          hasMore: false,
          events: turnEvents(1, 2),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'below-9',
          events: turn9(9, 12),
        })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirstFill = resolve;
            }),
        )
        // The next reload lands on held events (9..12), so on its own it
        // would see nothing missing.
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 14,
          hasMore: true,
          nextCursor: 'below-9-again',
          events: turn9(9, 14),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 14,
          hasMore: false,
          events: turnEvents(1, 8),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://owed-fill.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      await act(async () => result.current.loadOlder());
      rerender({ revision: 1 });
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(4));
      rerender({ revision: 2 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual(
          Array.from({ length: 14 }, (_, index) => index + 1),
        ),
      );
      expect(cursorOf(5)).toBe('below-9-again');
      // The superseded fill's late answer changes nothing.
      await act(async () => {
        resolveFirstFill?.({
          protocolVersion: 1,
          watermark: 12,
          hasMore: false,
          events: turnEvents(6, 6),
        });
      });
      expect(sequences(result.current.events)).toHaveLength(14);
      expect(result.current.hasMore).toBe(false);

      // Paid: the next reload that lands on held events reads nothing more.
      fetchWindow.mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 16,
        hasMore: true,
        nextCursor: 'below-9-third',
        events: turn9(9, 16),
      });
      rerender({ revision: 3 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toHaveLength(16),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(fetchWindow).toHaveBeenCalledTimes(7);
    });

    test('a fill cut short before older pages were loaded owes nothing later', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: true,
          nextCursor: 'gap',
          turnStartDetached: true,
          events: [...turnEvents(6, 6), ...turnEvents(11, 12)],
        })
        // The fill's read: Load older aborts it before it answers.
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 12,
          hasMore: false,
          events: turnEvents(6, 10),
        })
        // Turn 6 is now the older turn cut; turn 13 is whole, and the page
        // overlaps what is held.
        .mockResolvedValueOnce({
          protocolVersion: 1,
          watermark: 14,
          hasMore: true,
          nextCursor: 'below-11',
          turnStartDetached: true,
          events: [
            ...turnEvents(6, 6),
            ...turnEvents(11, 12),
            event('e13', 'turn.started', { turnId: 'turn-13', prompt: 'Q13' }),
            event('e14', 'content.text-delta', {
              turnId: 'turn-13',
              itemId: 'answer-13',
              delta: '14',
            }),
          ],
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://cut-short-unloaded.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
      await act(async () => result.current.loadOlder());
      expect(sequences(result.current.events)).toEqual([
        6, 7, 8, 9, 10, 11, 12,
      ]);
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toHaveLength(9),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(fetchWindow).toHaveBeenCalledTimes(4);
    });

    test('a page that cuts only an older turn reads nothing more', async () => {
      // Turn 1 is cut (its start re-added), turn 6 is whole: nothing the
      // reader is looking at is missing, so the gap waits for Load older.
      fetchWindow.mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 8,
        hasMore: true,
        nextCursor: 'gap-in-turn-1',
        turnStartDetached: true,
        events: [
          event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'Q1' }),
          ...turnEvents(5, 8),
        ],
      });
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://older-cut.test', baseSession),
      );
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([1, 5, 6, 7, 8]),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(fetchWindow).toHaveBeenCalledTimes(1);
      expect(result.current.hasMore).toBe(true);
    });

    test('Load older still pages after a reload moved the head', async () => {
      fetchWindow
        .mockResolvedValueOnce({
          protocolVersion: 1,
          currentSessionId: 'predecessor',
          watermark: 5,
          hasMore: true,
          nextCursor: 'older-a',
          events: turnEvents(4, 5),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          currentSessionId: 'predecessor',
          watermark: 5,
          hasMore: true,
          nextCursor: 'older-b',
          events: turnEvents(3, 3),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          currentSessionId: 'accepted-child',
          watermark: 7,
          hasMore: true,
          nextCursor: 'newest-only',
          // A real newest page overlaps what was already newest.
          events: turnEvents(4, 7),
        })
        .mockResolvedValueOnce({
          protocolVersion: 1,
          currentSessionId: 'predecessor',
          watermark: 5,
          hasMore: false,
          events: turnEvents(1, 2),
        });
      const { result, rerender } = renderHook(
        ({ revision }) =>
          useActiveChatTranscript('http://older-after-reload.test', {
            ...baseSession,
            orchestrationHistoryRevision: revision,
          }),
        { initialProps: { revision: 0 } },
      );
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      await act(async () => result.current.loadOlder());
      rerender({ revision: 1 });
      await waitFor(() =>
        expect(sequences(result.current.events)).toEqual([3, 4, 5, 6, 7]),
      );
      await act(async () => result.current.loadOlder());
      expect(cursorOf(3)).toBe('older-b');
      expect(sequences(result.current.events)).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(fetchWindow).toHaveBeenCalledTimes(4);
      expect(result.current.hasMore).toBe(false);
      expect(result.current.currentSessionId).toBe('accepted-child');
    });
  });

  test('retains loaded older pages and ignores a stale terminal refresh', async () => {
    let resolveStale: ((page: Record<string, unknown>) => void) | undefined;
    let resolveLatest: ((page: Record<string, unknown>) => void) | undefined;
    fetchWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 6,
        hasMore: true,
        nextCursor: 'older',
        events: [event('e5', 'turn.started', { turnId: 'new', prompt: 'new' })],
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 6,
        hasMore: false,
        events: [event('e1', 'turn.started', { turnId: 'old', prompt: 'old' })],
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLatest = resolve;
          }),
      )
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 8,
        hasMore: false,
        events: [event('e5', 'turn.started', { turnId: 'new', prompt: 'new' })],
      });
    const { result, rerender } = renderHook(
      ({ revision }) =>
        useActiveChatTranscript('http://station.test', {
          ...baseSession,
          orchestrationHistoryRevision: revision,
        }),
      { initialProps: { revision: 0 } },
    );
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    await act(async () => result.current.loadOlder());
    expect(result.current.messages.map((message) => message.content)).toEqual([
      'old',
      'new',
    ]);

    rerender({ revision: 1 });
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(3));
    rerender({ revision: 2 });
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(4));
    resolveLatest?.({
      protocolVersion: 1,
      watermark: 8,
      hasMore: true,
      nextCursor: 'ignored-newest-cursor',
      events: [
        event('e7', 'turn.started', { turnId: 'latest', prompt: 'latest' }),
      ],
    });
    await waitFor(() =>
      expect(result.current.messages.map((message) => message.content)).toEqual(
        ['old', 'new', 'latest'],
      ),
    );
    resolveStale?.({
      protocolVersion: 1,
      watermark: 7,
      hasMore: false,
      events: [
        event('e6', 'turn.started', { turnId: 'stale', prompt: 'stale' }),
      ],
    });
    await act(async () => Promise.resolve());
    expect(result.current.messages.map((message) => message.content)).toEqual([
      'old',
      'new',
      'latest',
    ]);
    await waitFor(() => expect(result.current.hasMore).toBe(false));
  });

  test('projects same-timestamp high-fanout events in authoritative sequence order', async () => {
    const createdAt = '2026-08-09T00:00:00.000Z';
    const sequenced = [
      event('anchor', 'turn.started', {
        turnId: 'fanout',
        prompt: 'fanout prompt',
        createdAt,
      }),
      ...Array.from({ length: 150 }, (_, index) => ({
        sequence: index + 2,
        event: {
          eventId: `delta-${index}`,
          method: 'content.text-delta',
          provider: 'codex',
          threadId: 'thread-1',
          turnId: 'fanout',
          itemId: 'text',
          createdAt,
          delta: String.fromCharCode(65 + (index % 26)),
        },
      })),
      {
        sequence: 152,
        event: {
          eventId: 'terminal',
          method: 'turn.completed',
          provider: 'codex',
          threadId: 'thread-1',
          turnId: 'fanout',
          createdAt,
        },
      },
    ];
    sequenced[0]!.sequence = 1;
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 152,
      hasMore: false,
      events: [...sequenced].reverse(),
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    expect(result.current.messages[0]?.id).toBe('anchor:user');
    expect(result.current.messages[1]?.id).toBe('anchor:assistant');
    expect(result.current.messages[1]?.content).toBe(
      Array.from({ length: 150 }, (_, index) =>
        String.fromCharCode(65 + (index % 26)),
      ).join(''),
    );
  });

  test('reconciles the newest page once when an authoritative revision changes', async () => {
    fetchWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 1,
        hasMore: false,
        events: [],
      })
      .mockResolvedValueOnce({
        protocolVersion: 1,
        watermark: 2,
        hasMore: false,
        events: [],
      });
    const { rerender } = renderHook(
      ({ revision }) =>
        useActiveChatTranscript('http://station.test', {
          ...baseSession,
          orchestrationHistoryRevision: revision,
        }),
      { initialProps: { revision: 0 } },
    );
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(1));

    rerender({ revision: 1 });
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
    rerender({ revision: 1 });
    await act(async () => Promise.resolve());
    expect(fetchWindow).toHaveBeenCalledTimes(2);
  });

  test('does not expose the prior session checkpoint summary during a session switch', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'shared-turn', prompt: 'Q' }),
        event('e2', 'turn.completed', {
          turnId: 'shared-turn',
          outputText: 'A',
        }),
      ],
    });
    let resolveSecond: ((value: Response) => void) | undefined;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                turnId: 'shared-turn',
                changedFiles: {
                  status: 'available',
                  files: [{ status: 'modified', path: 'from-a.ts' }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    vi.stubGlobal('fetch', fetch);
    const { result, rerender } = renderHook(
      ({ session }) => useActiveChatTranscript('http://station.test', session),
      { initialProps: { session: baseSession } },
    );
    await waitFor(() =>
      expect(result.current.messages.at(-1)?.changedFiles).toMatchObject({
        status: 'available',
      }),
    );

    rerender({ session: { ...baseSession, id: 'thread-2' } });
    expect(result.current.messages.at(-1)?.changedFiles).toBeUndefined();
    await act(async () => {
      resolveSecond?.(
        new Response(JSON.stringify({ success: true, data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      await Promise.resolve();
    });
    vi.unstubAllGlobals();
  });

  // An ACP `session/load` history replay was once persisted as turn-less
  // content between the resumed `session.started` and the next turn. Shapes
  // follow the stored events (content scrubbed); the replayed row must not
  // sink below the newer turns.
  test('a stored resume replay stays above the turns that follow it', async () => {
    const acp = (
      sequence: number,
      createdAt: string,
      fields: Record<string, unknown>,
    ) => ({
      sequence,
      event: {
        eventId: `acp-${sequence}`,
        provider: 'acp',
        threadId: 'thread-1',
        createdAt,
        ...fields,
      },
    });
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 12,
      hasMore: false,
      events: [
        acp(1, '2026-10-13T20:30:00.000Z', {
          method: 'turn.started',
          turnId: 'turn-a',
          prompt: 'first question',
          attachments: [],
        }),
        acp(2, '2026-10-13T20:30:05.000Z', {
          method: 'content.text-delta',
          turnId: 'turn-a',
          itemId: 'msg_a',
          delta: 'first answer',
        }),
        acp(3, '2026-10-13T20:30:06.000Z', {
          method: 'turn.completed',
          turnId: 'turn-a',
          finishReason: 'stop',
        }),
        acp(4, '2026-10-13T23:35:07.000Z', {
          method: 'session.started',
          sessionId: 'thread-1',
          initialState: 'created',
        }),
        acp(5, '2026-10-13T23:35:08.901Z', {
          method: 'content.reasoning-delta',
          itemId: 'msg_a',
          delta: 'replayed thinking',
        }),
        acp(6, '2026-10-13T23:35:08.913Z', {
          method: 'content.text-delta',
          itemId: 'msg_a',
          delta: 'replayed first answer',
        }),
        acp(7, '2026-10-13T23:35:08.914Z', {
          method: 'tool.started',
          itemId: 'call_replay',
          toolCallId: 'call_replay',
          toolName: 'list_projects',
          toolKind: 'other',
          arguments: {},
        }),
        acp(8, '2026-10-13T23:35:08.915Z', {
          method: 'tool.completed',
          itemId: 'call_replay',
          toolCallId: 'call_replay',
          toolName: 'list_projects',
          toolKind: 'other',
          status: 'success',
          output: '[]',
        }),
        acp(9, '2026-10-13T23:35:10.456Z', {
          method: 'session.configured',
          sessionId: 'thread-1',
        }),
        acp(10, '2026-10-13T23:35:10.666Z', {
          method: 'turn.started',
          turnId: 'turn-b',
          prompt: 'second question',
          attachments: [],
        }),
        acp(11, '2026-10-13T23:35:22.000Z', {
          method: 'content.text-delta',
          turnId: 'turn-b',
          itemId: 'msg_b',
          delta: 'second answer',
        }),
        acp(12, '2026-10-13T23:35:59.934Z', {
          method: 'turn.completed',
          turnId: 'turn-b',
          finishReason: 'stop',
        }),
      ],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(5));

    const rows = result.current.messages.map((row) => ({
      role: row.role,
      turnId: row.turnId,
      content: row.content,
    }));
    expect(rows.map((row) => row.content)).toEqual([
      'first question',
      'first answer',
      'replayed first answer',
      'second question',
      'second answer',
    ]);
    expect(rows.at(-1)).toEqual({
      role: 'assistant',
      turnId: 'turn-b',
      content: 'second answer',
    });
  });

  test('decorates a retained live answer after transcript merging', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'retained-turn', prompt: 'Q' }),
        event('e2', 'turn.completed', {
          turnId: 'retained-turn',
          outputText: 'A',
        }),
      ],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                turnId: 'retained-turn',
                changedFiles: {
                  status: 'available',
                  files: [{ status: 'modified', path: 'src/app.ts' }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', {
        ...baseSession,
        messages: [
          {
            id: 'retained-answer',
            role: 'assistant',
            content: 'A',
            turnId: 'retained-turn',
          },
        ],
      } as ChatSession),
    );

    await waitFor(() =>
      expect(result.current.messages.at(-1)?.changedFiles).toMatchObject({
        files: [{ path: 'src/app.ts' }],
      }),
    );
  });
});

// the live failure card is an ordinary
// `role: 'user'` row with no clientId, so the bounded projection dropped it —
// and the streaming shell it was written beside is suppressed by the same
// `status: 'error'` update. A session killed mid-turn therefore rendered its
// prompt and nothing else.
describe('useActiveChatTranscript live failure marker (UX audit V3)', () => {
  beforeEach(() => {
    resetSequencedLiveEventsForTests();
    vi.clearAllMocks();
    fetchWindow.mockReset();
    recoveryBudget.clear();
    fetchCapability.mockResolvedValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const marker = {
    role: 'user' as const,
    content:
      '[SYSTEM_EVENT] [CHAT_ERROR] Claude Code process terminated by signal SIGKILL',
    timestamp: 5,
  };

  test('retains the live [CHAT_ERROR] marker the bounded projection cannot recreate', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 9,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'killed-turn',
          prompt: 'print every integer',
        }),
      ],
    });

    const session: ChatSession = {
      ...baseSession,
      messages: [marker] as ChatSession['messages'],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() => expect(result.current.messages.length).toBe(2));

    expect(
      result.current.messages.some((message) =>
        (message.content ?? '').includes('SIGKILL'),
      ),
    ).toBe(true);
  });

  // dedupe was global text matching, so a
  // second turn failing the same way had its card suppressed by the FIRST
  // turn's projected row. Turn identity is what decides.
  test('keeps a second turn failure the projection renders only for the first turn', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 9,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'turn-1', prompt: 'first' }),
        event('e2', 'runtime.error', {
          turnId: 'turn-1',
          severity: 'error',
          message: 'Claude Code process terminated by signal SIGKILL',
        }),
        event('e3', 'turn.started', { turnId: 'turn-2', prompt: 'second' }),
      ],
    });

    const session: ChatSession = {
      ...baseSession,
      messages: [
        {
          role: 'user' as const,
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR] Claude Code process terminated by signal SIGKILL',
          timestamp: 9,
          turnId: 'turn-2',
        },
      ] as ChatSession['messages'],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() =>
      expect(result.current.messages.length).toBeGreaterThan(1),
    );

    expect(
      result.current.messages.some(
        (message) =>
          (message.content ?? '').startsWith('[SYSTEM_EVENT] [CHAT_ERROR') &&
          message.turnId === 'turn-2',
      ),
    ).toBe(true);
  });

  test('does not double a failure the projection already renders', async () => {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 9,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'killed-turn',
          prompt: 'print every integer',
        }),
        event('e2', 'runtime.error', {
          turnId: 'killed-turn',
          severity: 'error',
          message: 'Claude Code process terminated by signal SIGKILL',
        }),
      ],
    });

    const session: ChatSession = {
      ...baseSession,
      messages: [marker] as ChatSession['messages'],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() =>
      expect(result.current.messages.length).toBeGreaterThan(0),
    );

    const carriers = result.current.messages.filter((message) =>
      [
        message.content ?? '',
        ...(message.contentParts ?? []).map((part) => part.content ?? ''),
      ]
        .join('\n')
        .includes('SIGKILL'),
    );
    expect(carriers).toHaveLength(1);
  });

  // #765 A1: when BOTH copies of the same turn's failure exist, the element
  // with the affordance wins. The local `[CHAT_ERROR:code]` marker renders
  // as the translated card with a Send again/New chat action
  // (`ChatDockBody.renderOverride`); the projected `runtimeError` part is
  // untranslatable prose. The pre-#765 arbitration kept the projected part
  // and hid the marker — the audit's raw
  // "No conversation found with session ID: <uuid>" with no retry.
  test('the actionable marker wins over the projected failure part for the same turn', async () => {
    const rawError =
      'No conversation found with session ID: d434e194-cc2e-4edc-8733-d8645c512fab';
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 9,
      hasMore: false,
      events: [
        event('e1', 'turn.started', {
          turnId: 'dead-turn',
          prompt: 'second turn please',
        }),
        event('e2', 'content.text-delta', {
          turnId: 'dead-turn',
          delta: 'partial words before dying',
        }),
        event('e3', 'runtime.error', {
          turnId: 'dead-turn',
          severity: 'error',
          code: 'engine-session-binding-dead',
          message: rawError,
        }),
      ],
    });

    const session: ChatSession = {
      ...baseSession,
      messages: [
        {
          role: 'user' as const,
          content: `[SYSTEM_EVENT] [CHAT_ERROR:engine-session-binding-dead] ${rawError}`,
          timestamp: 9,
          turnId: 'dead-turn',
        },
      ] as ChatSession['messages'],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() =>
      expect(result.current.messages.length).toBeGreaterThan(1),
    );

    // Exactly one element carries the failure, and it is the marker card.
    const carriers = result.current.messages.filter((message) =>
      [
        message.content ?? '',
        ...(message.contentParts ?? []).map((part) => part.content ?? ''),
      ]
        .join('\n')
        .includes('No conversation found'),
    );
    expect(carriers).toHaveLength(1);
    expect(carriers[0]?.content ?? '').toContain(
      '[CHAT_ERROR:engine-session-binding-dead]',
    );
    // The projected assistant row keeps its REAL streamed content — only the
    // failure part was stripped, not the turn's words.
    expect(
      result.current.messages.some((message) =>
        (message.contentParts ?? []).some(
          (part) => part.content === 'partial words before dying',
        ),
      ),
    ).toBe(true);
  });

  // #2985: a cold open reads the failed turn twice — the `runtime.error`
  // event, and the `[SYSTEM_EVENT] [CHAT_ERROR] …` user message the agent's
  // conversation store kept. The stored copy arrives through
  // `mapConversationMessages`, so it has no turn identity and holds its text
  // in `content` AND in a text part: the exact shape below.
  const storedMarker = (text: string, at: string) => ({
    role: 'user' as const,
    content: `[SYSTEM_EVENT] [CHAT_ERROR] ${text}`,
    contentParts: [
      { type: 'text' as const, content: `[SYSTEM_EVENT] [CHAT_ERROR] ${text}` },
    ],
    timestamp: Date.parse(at),
  });
  const failureCarriers = (messages: ChatSession['messages']) =>
    messages.filter(
      (message) =>
        (message.content ?? '').startsWith('[SYSTEM_EVENT] [CHAT_ERROR') ||
        (message.contentParts ?? []).some((part) => part.runtimeError === true),
    );
  const failedTurnWindow = (message: string) => ({
    protocolVersion: 1,
    watermark: 9,
    hasMore: false,
    events: [
      event('e1', 'turn.started', { turnId: 'failed', prompt: 'FAIL please' }),
      event('e2', 'runtime.error', {
        turnId: 'failed',
        severity: 'error',
        code: 'station_agent_turn_failed',
        message,
      }),
    ],
  });

  test.each([
    [
      'a failure with a status, where both copies say the same sentence',
      'The model provider returned an error (HTTP 500).',
      'The model provider returned an error (HTTP 500).',
    ],
    [
      'a failure with no status, where the stored sentence is not the event’s',
      'The response stream failed.',
      'The Station agent could not finish this turn.',
    ],
  ])(
    'a cold open shows one failure for %s',
    async (_label, stored, emitted) => {
      fetchWindow.mockResolvedValue(failedTurnWindow(emitted));
      const session: ChatSession = {
        ...baseSession,
        messages: [
          storedMarker(stored, '2026-08-09T00:00:02.400Z'),
        ] as ChatSession['messages'],
      };
      const { result } = renderHook(() =>
        useActiveChatTranscript('http://station.test', session),
      );
      // The window has arrived once the prompt it projects is on screen.
      await waitFor(() =>
        expect(
          result.current.messages.some(
            (message) => message.content === 'FAIL please',
          ),
        ).toBe(true),
      );
      // The one card is the marker — the element `ChatDockBody` renders with
      // Send again — now reading exactly as the live path wrote it: the turn's
      // identity, the event's code and the event's sentence.
      const carriers = failureCarriers(result.current.messages);
      expect(carriers).toHaveLength(1);
      expect(carriers[0]).toMatchObject({
        role: 'user',
        turnId: 'failed',
        content: `[SYSTEM_EVENT] [CHAT_ERROR:station_agent_turn_failed] ${emitted}`,
      });
      expect(carriers[0]?.contentParts).toBeUndefined();
    },
  );

  test('a stored marker does not double a turn the live marker already owns', async () => {
    const emitted = 'The Station agent could not finish this turn.';
    fetchWindow.mockResolvedValue(failedTurnWindow(emitted));
    const live = {
      role: 'user' as const,
      content: `[SYSTEM_EVENT] [CHAT_ERROR:station_agent_turn_failed] ${emitted}`,
      timestamp: Date.parse('2026-08-09T00:00:02.100Z'),
      turnId: 'failed',
    };
    const session: ChatSession = {
      ...baseSession,
      messages: [
        live,
        storedMarker('The response stream failed.', '2026-08-09T00:00:02.400Z'),
      ] as ChatSession['messages'],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() =>
      expect(
        result.current.messages.some(
          (message) => message.content === 'FAIL please',
        ),
      ).toBe(true),
    );
    const carriers = failureCarriers(result.current.messages);
    expect(carriers).toHaveLength(1);
    expect(carriers[0]?.timestamp).toBe(live.timestamp);
  });

  test('a stored marker is adopted only by the turn it falls in', async () => {
    // Two turns. The first failed and only its stored marker says so (its
    // `runtime.error` is not in this window); the second failed in the
    // window. A failure elsewhere must not claim the first turn's marker.
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 9,
      hasMore: false,
      events: [
        event('e1', 'turn.started', { turnId: 'first', prompt: 'one' }),
        event('e4', 'turn.started', { turnId: 'second', prompt: 'two' }),
        event('e5', 'runtime.error', {
          turnId: 'second',
          severity: 'error',
          code: 'station_agent_turn_failed',
          message: 'The Station agent could not finish this turn.',
        }),
      ],
    });
    const session: ChatSession = {
      ...baseSession,
      messages: [
        storedMarker('The response stream failed.', '2026-08-09T00:00:02.000Z'),
        storedMarker('The response stream failed.', '2026-08-09T00:00:05.500Z'),
      ] as ChatSession['messages'],
    };
    const { result } = renderHook(() =>
      useActiveChatTranscript('http://station.test', session),
    );
    await waitFor(() =>
      expect(
        result.current.messages.some((message) => message.content === 'two'),
      ).toBe(true),
    );
    // One card per failed turn, each the marker. The first keeps its stored
    // words and no turn identity; only the second was adopted.
    const carriers = failureCarriers(result.current.messages);
    expect(
      carriers.map((message) => [
        message.role,
        message.timestamp,
        message.turnId,
      ]),
    ).toEqual([
      ['user', Date.parse('2026-08-09T00:00:02.000Z'), undefined],
      ['user', Date.parse('2026-08-09T00:00:05.500Z'), 'second'],
    ]);
    expect(carriers[0]?.content).toBe(
      '[SYSTEM_EVENT] [CHAT_ERROR] The response stream failed.',
    );
  });
});

describe('useActiveChatTranscript — calls of the open turn', () => {
  beforeEach(() => {
    resetSequencedLiveEventsForTests();
    vi.clearAllMocks();
    fetchWindow.mockReset();
    recoveryBudget.clear();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow.mockImplementation((...args: unknown[]) =>
      fetchWindow(...args),
    );
  });

  const mountWithOpenCall = async (
    id: string,
    turnOpen: boolean,
    serverTurnId = 'turn-open',
    runningCallId?: string,
    hasActivityRecord = true,
  ) => {
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Open call',
      conversationId: id,
      orchestrationSessionStarted: true,
    });
    if (turnOpen) {
      activeChatsStore.updateChat(id, {
        conversationActivity: hasActivityRecord
          ? {
              conversationId: id,
              asOfSequence: 2,
              ...(runningCallId
                ? {
                    runningTools: [
                      {
                        name: 'Bash',
                        callId: runningCallId,
                        startedAt: '2026-08-09T00:00:02.000Z',
                      },
                    ],
                  }
                : {}),
              openTurn: {
                turnId: serverTurnId,
                threadId: id,
                startedAt: '2026-09-24T00:00:00.000Z',
              },
            }
          : undefined,
        orchestrationTurnOpen: true,
        openTurnId: hasActivityRecord ? serverTurnId : undefined,
      });
    }
    fetchWindow.mockResolvedValueOnce({
      protocolVersion: 1,
      watermark: 2,
      hasMore: false,
      events: [
        {
          ...event('e1', 'turn.started', {
            threadId: id,
            turnId: 'turn-open',
            prompt: 'Run the tests',
          }),
          sequence: 1,
        },
        {
          ...event('e2', 'tool.started', {
            threadId: id,
            turnId: 'turn-open',
            toolCallId: 'cmd-1',
            toolName: 'Bash',
            arguments: { command: 'npm test' },
          }),
          sequence: 2,
        },
      ],
    });
    const state = activeChatsStore.getSnapshot()[id];
    const session: ChatSession = {
      id,
      conversationId: id,
      agentSlug: agentId('codex'),
      agentName: 'Codex',
      title: 'Open call',
      source: 'manual',
      status: turnOpen ? 'sending' : 'idle',
      input: '',
      attachments: [],
      queuedMessages: [],
      inputHistory: [],
      messages: [],
      createdAt: 1,
      updatedAt: 1,
      orchestrationSessionStarted: true,
      conversationActivity: state.conversationActivity,
      orchestrationTurnOpen: state.orchestrationTurnOpen,
      openTurnId: state.openTurnId,
    };
    const view = renderHook(() =>
      useActiveChatTranscript(`http://${id}.test`, session),
    );
    await waitFor(() => expect(view.result.current.settled).toBe(true));
    const part = view.result.current.messages
      .flatMap((message) => message.contentParts ?? [])
      .find((candidate) => candidate.toolCallId === 'cmd-1');
    return { view, part };
  };

  test('a fresh reader shows the call Station reports running before a new event arrives', async () => {
    const id = 'open-call-live';
    const { view, part } = await mountWithOpenCall(
      id,
      true,
      'turn-open',
      'cmd-1',
    );
    try {
      expect(view.result.current.openTurnProjected).toBe(true);
      expect(part?.state).toBe('running');
      expect(part?.startedAt).toBe('2026-08-09T00:00:02.000Z');
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });

  test.each([undefined, 'another-call'])(
    'a fresh reader with running call %s reports an unknown outcome for the unmatched call',
    async (runningCallId) => {
      const id = 'open-call-unconfirmed';
      const { view, part } = await mountWithOpenCall(
        id,
        true,
        'turn-open',
        runningCallId,
      );
      try {
        expect(view.result.current.openTurnProjected).toBe(true);
        expect(part?.state).toBe('outcome-unknown');
      } finally {
        view.unmount();
        activeChatsStore.removeChat(id);
      }
    },
  );

  test('a reconnect without an activity record keeps the projected outcome unknown', async () => {
    const id = 'open-call-no-activity';
    const { view, part } = await mountWithOpenCall(
      id,
      true,
      'turn-open',
      undefined,
      false,
    );
    try {
      expect(view.result.current.openTurnProjected).toBe(true);
      expect(part?.state).toBe('outcome-unknown');
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });

  test('the same call reads as unproven when the server reports no open turn', async () => {
    const id = 'open-call-dead';
    const { view, part } = await mountWithOpenCall(id, false);
    try {
      expect(view.result.current.openTurnProjected).toBe(false);
      expect(part?.state).toBe('call');
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });

  test('the window’s unterminated turn is not the server’s open one: its calls are not claimed running', async () => {
    // The window ends inside turn A ('turn-open', no terminal in this read)
    // while the server says turn B is the one executing.
    const id = 'open-call-other-turn';
    const { view, part } = await mountWithOpenCall(id, true, 'turn-b', 'cmd-1');
    try {
      expect(part?.state).toBe('call');
    } finally {
      view.unmount();
      activeChatsStore.removeChat(id);
    }
  });
});

// #4266: a reopened chat holds only the stored `runtime.error` of a memory
// kill; the marker that carries Continue is recreated for the kill Continue
// still applies to.
describe('useActiveChatTranscript stored memory kill', () => {
  beforeEach(() => {
    resetSequencedLiveEventsForTests();
    vi.clearAllMocks();
    fetchWindow.mockReset();
    fetchConversationWindow.mockImplementation((...args: unknown[]) =>
      fetchWindow(...args),
    );
    recoveryBudget.clear();
    fetchCapability.mockResolvedValue(true);
  });

  const CURRENT =
    'Codex ran out of memory and was stopped, along with the commands it was running. Its workload budget is 3072 MiB.';
  const LEGACY =
    'Codex was killed because memory was exhausted. Its workload budget was 3072 MiB. Commands and delegated work were interrupted. Run memory-heavy checks sequentially before continuing.';
  const killed = (turnId: string, code: string, message: string, at = 2) => [
    event(`e${at}`, 'turn.started', { turnId, prompt: `run ${turnId}` }),
    event(`e${at + 1}`, 'runtime.error', {
      turnId,
      severity: 'error',
      code,
      message,
    }),
  ];
  const carriers = (messages: ChatSession['messages']) =>
    messages.filter(
      (message) =>
        (message.content ?? '').startsWith('[SYSTEM_EVENT] [CHAT_ERROR') ||
        (message.contentParts ?? []).some((part) => part.runtimeError === true),
    );
  async function read(
    events: ReturnType<typeof event>[],
    memoryContinuation?: { eligible: boolean; turnId?: string },
  ) {
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 20,
      hasMore: false,
      events,
      memoryContinuation,
    });
    const view = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(view.result.current.settled).toBe(true));
    await waitFor(() =>
      expect(carriers(view.result.current.messages).length).toBeGreaterThan(0),
    );
    const result = carriers(view.result.current.messages);
    view.unmount();
    return result;
  }

  test.each([
    ['today’s code', 'engine-memory-exhausted', CURRENT],
    ['the code stored before #4257', 'codex-turn-orphaned', LEGACY],
  ])(
    'the newest turn’s kill (%s) becomes the one marker card',
    async (_label, code, message) => {
      const found = await read(killed('turn-1', code, message), {
        eligible: true,
        turnId: 'turn-1',
      });
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        role: 'user',
        turnId: 'turn-1',
        content: `[SYSTEM_EVENT] [CHAT_ERROR:${code}] ${message}`,
      });
    },
  );

  test('a kill a person has moved on from keeps its projected part, with no card', async () => {
    const found = await read(
      [
        ...killed('turn-1', 'engine-memory-exhausted', CURRENT, 2),
        event('e10', 'turn.started', { turnId: 'turn-2', prompt: 'next' }),
        event('e11', 'turn.completed', { turnId: 'turn-2' }),
      ],
      { eligible: false, turnId: 'turn-1' },
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.contentParts?.some((part) => part.runtimeError)).toBe(
      true,
    );
    expect(found[0]?.content ?? '').not.toContain('[CHAT_ERROR');
  });

  test('a continuation killed in turn gets the card, not the kill it continued', async () => {
    const found = await read(
      [
        ...killed('turn-1', 'engine-memory-exhausted', CURRENT, 2),
        event('e10', 'turn.started', {
          turnId: 'turn-2',
          prompt: 'Continue the task from where it stopped.',
          clientTurnId: `memory-continue-${'a'.repeat(40)}`,
          clientOrigin: {
            version: 1,
            actor: { kind: 'internal' },
            reported: { surface: 'unknown' },
          },
        }),
        event('e11', 'runtime.error', {
          turnId: 'turn-2',
          severity: 'error',
          code: 'engine-memory-exhausted',
          message: CURRENT,
        }),
      ],
      { eligible: true, turnId: 'turn-2' },
    );
    const markers = found.filter((message) =>
      (message.content ?? '').startsWith('[SYSTEM_EVENT] [CHAT_ERROR'),
    );
    expect(markers.map((message) => message.turnId)).toEqual(['turn-2']);
  });

  // The server service tests cover how the last failure derives eligibility.
  test.each([
    ['a memory kill after another failure', ['other', 'memory'], true],
    ['another failure after a memory kill', ['memory', 'other'], false],
  ] as const)(
    "the turn's last failure decides, as the server reads it (%s)",
    async (_label, failures, card) => {
      const found = await read(
        [
          event('e2', 'turn.started', { turnId: 'turn-1', prompt: 'run' }),
          ...failures.map((failure, index) =>
            event(`e${3 + index}`, 'runtime.error', {
              turnId: 'turn-1',
              severity: 'error',
              ...(failure === 'memory'
                ? { code: 'engine-memory-exhausted', message: CURRENT }
                : {
                    code: 'codex-turn-orphaned',
                    message: 'The Codex turn was orphaned.',
                  }),
            }),
          ),
        ],
        { eligible: card, turnId: 'turn-1' },
      );
      expect(
        found.some((message) =>
          (message.content ?? '').startsWith(
            '[SYSTEM_EVENT] [CHAT_ERROR:engine-memory-exhausted]',
          ),
        ),
      ).toBe(card);
    },
  );

  // Another failure in the newest turn gets its ordinary card back (Send
  // again, Troubleshoot this), never the memory card and its Continue.
  test('another failure in the newest turn gets its ordinary card, not the memory card', async () => {
    const found = await read(
      killed('turn-1', 'codex-turn-orphaned', 'The Codex turn was orphaned.'),
    );
    expect(found.map((message) => message.content)).toEqual([
      '[SYSTEM_EVENT] [CHAT_ERROR:codex-turn-orphaned] The Codex turn was orphaned.',
    ]);
    expect(found[0]?.turnId).toBe('turn-1');
  });

  test('a live failure replaces the retry without rereading the error for every turn', async () => {
    const apiBase = 'http://failure-window.test';
    const history = Array.from({ length: 25 }, (_, i) => {
      const turnId = `old-${i}`;
      return [
        event(`e${2 * i + 1}`, 'turn.started', { turnId, prompt: turnId }),
        event(`e${2 * i + 2}`, 'turn.completed', { turnId }),
      ];
    });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 52,
      hasMore: false,
      events: [
        ...history.flat(),
        event('e51', 'turn.started', { turnId: 'latest', prompt: 'run' }),
        event('e52', 'runtime.error', {
          turnId: 'latest',
          severity: 'error',
          message: 'will retry',
          retriable: true,
        }),
      ],
    });
    const { result } = renderHook(() =>
      useActiveChatTranscript(apiBase, baseSession),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(
      result.current.messages.filter((m) => m.content?.startsWith('old-')),
    ).toHaveLength(history.length);
    expect(carriers(result.current.messages)).toMatchObject([
      { turnId: 'latest', content: '[SYSTEM_EVENT] [CHAT_ERROR] will retry' },
    ]);

    // A scan per projected turn reads even this one event at least 26 times.
    let reads = 0;
    act(() =>
      recordSequencedLiveEvent(
        apiBase,
        {
          ...event('e53', 'runtime.error').event,
          method: 'runtime.error',
          severity: 'error',
          message: 'Retry failed',
          get turnId() {
            reads++;
            return 'latest';
          },
        },
        53,
      ),
    );
    expect(carriers(result.current.messages)).toMatchObject([
      { turnId: 'latest', content: '[SYSTEM_EVENT] [CHAT_ERROR] Retry failed' },
    ]);
    expect(reads).toBeLessThan(history.length);
  });

  test('a later retriable Codex error prevents the memory Continue card', async () => {
    const found = await read([
      ...killed('turn-1', 'engine-memory-exhausted', CURRENT),
      event('e4', 'runtime.error', {
        turnId: 'turn-1',
        severity: 'error',
        code: 'stream-disconnected',
        message: 'will retry',
        retriable: true,
      }),
    ]);
    expect(
      found.some((message) =>
        (message.content ?? '').includes(
          '[CHAT_ERROR:engine-memory-exhausted]',
        ),
      ),
    ).toBe(false);
  });

  test('a turnless later error does not offer Continue without server authority', async () => {
    const found = await read([
      ...killed('turn-1', 'engine-memory-exhausted', CURRENT),
      event('e4', 'runtime.error', {
        severity: 'error',
        code: 'stream-disconnected',
        message: 'later error',
      }),
    ]);
    expect(
      found.some((message) =>
        (message.content ?? '').includes(
          '[CHAT_ERROR:engine-memory-exhausted]',
        ),
      ),
    ).toBe(false);
  });

  test.each([undefined, { eligible: false, turnId: 'turn-1' }])(
    'withholds Continue without an eligible fact (%o)',
    async (fact) => {
      const found = await read(
        killed('turn-1', 'engine-memory-exhausted', CURRENT),
        fact,
      );
      expect(
        found.some((message) =>
          (message.content ?? '').includes('[CHAT_ERROR'),
        ),
      ).toBe(false);
      expect(
        found.some((message) =>
          message.contentParts?.some((part) => part.runtimeError),
        ),
      ).toBe(true);
    },
  );
});

describe("useActiveChatTranscript: Station's continuation after a restart (#4512)", () => {
  beforeEach(() => {
    resetSequencedLiveEventsForTests();
    vi.clearAllMocks();
    fetchWindow.mockReset();
    recoveryBudget.clear();
    fetchCapability.mockResolvedValue(true);
  });

  test("a stored continuation Station sent reads as Station's; the person's own Continue does not", async () => {
    const started = (turnId: string, kind: string) =>
      event(`e-${turnId}`, 'turn.started', {
        turnId,
        prompt: 'Station restarted while you were working.',
        clientTurnId: `continue-interrupted:turn-boundary:${turnId}`,
        clientOrigin: {
          version: 1,
          actor: { kind },
          reported: { surface: 'unknown' },
        },
      });
    fetchWindow.mockResolvedValue({
      protocolVersion: 1,
      watermark: 20,
      hasMore: false,
      events: [
        started('turn-1', 'internal'),
        event('e-c1', 'turn.completed', { turnId: 'turn-1' }),
        started('turn-2', 'operator'),
        event('e-c2', 'turn.completed', { turnId: 'turn-2' }),
      ],
    });
    const view = renderHook(() =>
      useActiveChatTranscript('http://station.test', baseSession),
    );
    await waitFor(() => expect(view.result.current.settled).toBe(true));
    await waitFor(() =>
      expect(
        view.result.current.messages.filter((m) => m.role === 'user'),
      ).toHaveLength(2),
    );
    const users = view.result.current.messages.filter(
      (message) => message.role === 'user',
    );
    expect(users.map((message) => message.stationRestartContinuation)).toEqual([
      true,
      undefined,
    ]);
    view.unmount();
  });
});

/*
 * One failed read used to be reported at once and then stand: the window
 * re-reads only on a history revision, so nothing asked again while the
 * event stream reconnected, and the failure stayed over rows the stream was
 * keeping current. `recovering` says a re-read is still coming, and callers
 * report the failure only once it is false.
 */
describe('useActiveChatTranscript: a failed read is re-read before it is reported', () => {
  const held = {
    protocolVersion: 1,
    watermark: 2,
    hasMore: false,
    events: [
      event('e1', 'turn.started', { turnId: 't1', prompt: 'Held question' }),
      event('e2', 'turn.completed', {
        turnId: 't1',
        outputText: 'Held answer',
      }),
    ],
  };
  const unreachable = () => new TypeError('Failed to fetch');
  const refused = () =>
    Object.assign(new Error('Service unavailable'), { status: 503 });
  const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
  const rows = (result: { current: { messages: { content: string }[] } }) =>
    result.current.messages.map((message) => message.content);

  beforeEach(() => {
    resetSequencedLiveEventsForTests();
    vi.clearAllMocks();
    fetchWindow.mockReset();
    recoveryBudget.clear();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow.mockImplementation((...args: unknown[]) =>
      fetchWindow(...args),
    );
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('a read that could not reach Station is read again, and nothing is reported while it is', async () => {
    fetchWindow.mockRejectedValueOnce(unreachable()).mockResolvedValue(held);
    const { result, unmount } = renderHook(() =>
      useActiveChatTranscript('http://reread-once.test', baseSession),
    );
    await settle();
    expect(result.current.error).toBeTruthy();
    expect(result.current.recovering).toBe(true);
    expect(fetchWindow).toHaveBeenCalledTimes(1);

    await act(async () =>
      vi.advanceTimersByTimeAsync(HISTORY_TRANSPORT_RETRY_DELAYS_MS[0]!),
    );
    expect(fetchWindow).toHaveBeenCalledTimes(2);
    // The read that landed leaves no failure behind.
    expect(result.current.error).toBeUndefined();
    expect(result.current.recovering).toBe(false);
    expect(rows(result)).toEqual(['Held question', 'Held answer']);
    unmount();
  });

  test('re-reads stop after the ladder, and only then is the failure to be reported', async () => {
    fetchWindow.mockImplementation(async () => {
      throw unreachable();
    });
    const { result, unmount } = renderHook(() =>
      useActiveChatTranscript('http://reread-spent.test', baseSession),
    );
    await settle();
    for (const [index, delay] of HISTORY_TRANSPORT_RETRY_DELAYS_MS.entries()) {
      expect(result.current.recovering).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(delay));
      expect(fetchWindow).toHaveBeenCalledTimes(index + 2);
    }
    expect(result.current.error).toBeTruthy();
    expect(result.current.recovering).toBe(false);

    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(fetchWindow).toHaveBeenCalledTimes(
      HISTORY_TRANSPORT_RETRY_DELAYS_MS.length + 1,
    );
    unmount();
  });

  test('a failure Station answered with is reported at once while the stream is live: no re-read is coming', async () => {
    const apiBase = 'http://reread-none.test';
    setStreamConnectionState(apiBase, 'caught-up');
    fetchWindow.mockImplementation(async () => {
      throw refused();
    });
    const { result, unmount } = renderHook(() =>
      useActiveChatTranscript(apiBase, baseSession),
    );
    await settle();
    expect(result.current.error).toBeTruthy();
    expect(result.current.recovering).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(fetchWindow).toHaveBeenCalledTimes(1);
    unmount();
  });

  test('a refresh that failed while the stream reconnects keeps its rows, and is read again when the stream delivers', async () => {
    const apiBase = 'http://reread-stream.test';
    setStreamConnectionState(apiBase, 'caught-up');
    fetchWindow.mockResolvedValueOnce(held);
    const { result, unmount } = renderHook(() =>
      useActiveChatTranscript(apiBase, baseSession),
    );
    await settle();
    expect(rows(result)).toEqual(['Held question', 'Held answer']);

    act(() => {
      recordSequencedLiveEvent(
        apiBase,
        {
          method: 'turn.started',
          eventId: 'e3',
          turnId: 't2',
          provider: 'codex',
          threadId: baseSession.id,
          createdAt: '2026-08-09T00:00:03.000Z',
          prompt: 'Live question',
        },
        3,
      );
    });
    expect(rows(result).at(-1)).toBe('Live question');
    act(() => {
      setStreamConnectionState(apiBase, 'interrupted');
      clearSequencedLiveEvents(apiBase);
    });
    fetchWindow.mockRejectedValueOnce(refused());
    await act(async () => result.current.reload());
    expect(result.current.error).toBeTruthy();
    expect(result.current.recovering).toBe(true);
    expect(rows(result)).toEqual(['Held question', 'Held answer']);
    // Nothing is read while the stream is down: the reconnect is the retry.
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(fetchWindow).toHaveBeenCalledTimes(2);
    expect(result.current.recovering).toBe(true);

    fetchWindow.mockResolvedValueOnce(held);
    await act(async () => {
      setStreamConnectionState(apiBase, 'receiving');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchWindow).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeUndefined();
    expect(result.current.recovering).toBe(false);
    expect(rows(result)).toEqual(['Held question', 'Held answer']);
    unmount();
  });

  test('a reconnect whose re-reads are refused too gives up once the stream has caught up', async () => {
    const apiBase = 'http://reread-refused.test';
    setStreamConnectionState(apiBase, 'interrupted');
    fetchWindow.mockImplementation(async () => {
      throw refused();
    });
    const { result, unmount } = renderHook(() =>
      useActiveChatTranscript(apiBase, baseSession),
    );
    await settle();
    expect(result.current.recovering).toBe(true);

    await act(async () => {
      setStreamConnectionState(apiBase, 'receiving');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchWindow).toHaveBeenCalledTimes(2);
    // Still catching up: the read at caught-up is still to come.
    expect(result.current.recovering).toBe(true);

    await act(async () => {
      setStreamConnectionState(apiBase, 'caught-up');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchWindow).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeTruthy();
    expect(result.current.recovering).toBe(false);
    unmount();
  });
});
