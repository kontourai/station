import { ChildChatContext } from '../components/chat-dock/ChildChatNavigationContext';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';
/**
 * @vitest-environment jsdom
 *
 * A subagent spawned by a tool call gets one card, inline in the transcript
 * where that call sits, and the card follows the child from running to its
 * outcome.
 *
 * Real seam on the client: canonical runtime events (the `child-work.updated`
 * deltas in the exact shapes `claude-adapter-child-work.ts` publishes) → the
 * shared transcript projection (`useActiveChatTranscript`) → `ChatMessageList`
 * → `MessageBubble` → `MessageContent` → the card. Only the event window's
 * transport and unrelated app contexts are stubbed.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  ChildWorkDelta,
  ChildWorkItem,
} from '@kontourai/station-contracts/child-work';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));
vi.mock('../components/chat/AttachAnswerToTaskButton', () => ({
  ConnectedAttachUserInputToTaskButton: () => null,
}));
vi.mock('../components/chat/SessionSummaryCard', () => ({
  SessionSummaryCard: () => null,
}));
vi.mock('../components/chat/message-bubble/MessageRating', () => ({
  MessageRating: () => null,
}));
vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => <span aria-hidden="true">U</span>,
}));

const { windowEvents } = vi.hoisted(() => ({
  windowEvents: {
    current: [] as Array<{ sequence: number; event: unknown }>,
  },
}));
vi.mock('../hooks/orchestration/useSessionEventWindow', () => ({
  useSessionEventWindow: () => ({
    events: windowEvents.current,
    handoffs: [],
    contextBoundaries: [],
    hasMore: false,
    loadOlder: () => undefined,
    reload: () => undefined,
    upgradeRequired: false,
    loading: false,
    settled: true,
    error: undefined,
  }),
}));

import { ChatMessageList } from '../components/chat/ChatMessageList';
import { createTranscriptChildProjector } from '../components/chat/transcriptChildProjection';
import { CheckGlyph, InfoGlyph } from '../components/icons/Glyph';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { backgroundTasksStore } from '../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../contexts/child-work-global-store';
import { applyChildWorkToChat } from '../hooks/orchestration/childWorkHandlers';
import { useActiveChatTranscript } from '../hooks/orchestration/useActiveChatTranscript';
import type { ChatSession } from '../types';
import terminalCaptures from './fixtures/codex-child-only-terminal-events.json';
import childOnlySteerEvents from './fixtures/codex-steer-child-only-events.json';
import capturedCodexEvents from './fixtures/codex-subagent-transcript-events.json';
import museWorkflowEvents from './fixtures/muse-workflow-transcript-events.json';

const API_BASE = 'http://localhost:3242';
const THREAD = 'claude-session-1';
const TOOL_CALL = 'toolu_agent_1';
const SESSION_ID = '3f1c9b2e-8d4a-4c11-9e2f-5b7a6c0d1e2f';

function chatSession(): ChatSession {
  return {
    id: 'chat-tab',
    conversationId: 'conversation-1',
    currentSessionId: THREAD,
    agentSlug: agentId('station'),
    agentName: 'Station',
    title: 'Review the ADR freeze',
    source: 'manual',
    messages: [],
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle',
    error: null,
    createdAt: 0,
    updatedAt: 0,
    orchestrationSessionStarted: true,
    orchestrationHistoryRevision: 0,
  };
}

let sequence = 0;
function runtimeEvent<const T extends Record<string, unknown>>(
  createdAt: string,
  fields: T,
) {
  sequence += 1;
  return {
    sequence,
    event: {
      eventId: `evt-${sequence}`,
      provider: 'claude',
      threadId: THREAD,
      createdAt,
      ...fields,
    },
  };
}

function childWork(createdAt: string, delta: ChildWorkDelta) {
  return runtimeEvent(createdAt, { method: 'child-work.updated', delta });
}

const STARTED_AT = '2026-10-14T14:25:00.000Z';
const ENDED_AT = '2026-10-14T14:42:04.000Z';

/** The child as `observeClaudeTaskStarted` lists it (`local_agent`). */
const runningChild: ChildWorkItem = {
  producer: 'engine-subagent',
  reporterThreadId: THREAD,
  childId: 'a1b2c3',
  status: 'running',
  parent: { toolCallId: TOOL_CALL, turnId: 'turn-1' },
  title: '[opus] review station#3657 ADR freeze',
  kindLabel: 'general-purpose',
  transcript: {
    kind: 'claude-subagent',
    sessionId: SESSION_ID,
    agentId: 'a1b2c3',
  },
  backgrounded: true,
  depth: 1,
  startedAt: STARTED_AT,
  controls: { stop: 'provider-task-stop' },
};

/** Intent, the Agent tool call that spawned the child, and the reply. */
function spawningTurn() {
  return [
    runtimeEvent('2026-10-14T14:24:58.000Z', {
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: 'Review station#3657',
    }),
    runtimeEvent('2026-10-14T14:24:59.000Z', {
      method: 'content.text-delta',
      turnId: 'turn-1',
      itemId: 'turn-1:text:1',
      delta: 'Starting an independent review.',
    }),
    runtimeEvent(STARTED_AT, {
      method: 'tool.started',
      turnId: 'turn-1',
      itemId: TOOL_CALL,
      toolCallId: TOOL_CALL,
      toolName: 'Agent',
      arguments: {
        description: '[opus] review station#3657 ADR freeze',
        prompt: 'Review the ADR freeze PR.',
        subagent_type: 'general-purpose',
        run_in_background: true,
      },
    }),
    // `task_started` → the reporter's authoritative running set.
    childWork(STARTED_AT, {
      kind: 'snapshot',
      producer: 'engine-subagent',
      reporterThreadId: THREAD,
      running: [runningChild],
    }),
    runtimeEvent('2026-10-14T14:25:01.000Z', {
      method: 'tool.completed',
      turnId: 'turn-1',
      itemId: TOOL_CALL,
      toolCallId: TOOL_CALL,
      toolName: 'Agent',
      status: 'success',
      output: 'Async agent launched successfully.',
    }),
    runtimeEvent('2026-10-14T14:25:02.000Z', {
      method: 'content.text-delta',
      turnId: 'turn-1',
      itemId: 'turn-1:text:2',
      delta: 'The reviewer is running in the background.',
    }),
    runtimeEvent('2026-10-14T14:25:03.000Z', {
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'stop',
    }),
  ];
}

/** `task_progress`: the live status line. */
function progress() {
  return childWork('2026-10-14T14:30:00.000Z', {
    kind: 'upsert',
    item: {
      ...runningChild,
      latestTool: 'Read',
      progress: 'Reading the decision records',
    },
  });
}

/** `task_updated` completed, then `task_notification` with the result. */
function settles(
  summary: string,
  item = runningChild,
  source?: NonNullable<ChildWorkItem['result']>['source'],
) {
  const identity = {
    parent: item.parent,
    title: item.title,
    kindLabel: item.kindLabel,
    transcript: item.transcript,
    backgrounded: true,
    depth: 1,
    startedAt: STARTED_AT,
  };
  return [
    childWork(ENDED_AT, {
      kind: 'settle',
      producer: 'engine-subagent',
      reporterThreadId: THREAD,
      childId: item.childId,
      status: 'completed',
      identity: { ...identity, endedAt: ENDED_AT },
    }),
    childWork('2026-10-14T14:42:05.000Z', {
      kind: 'settle',
      producer: 'engine-subagent',
      reporterThreadId: THREAD,
      childId: item.childId,
      status: 'completed',
      result: {
        summary,
        ...(source ? { source } : {}),
        handle: {
          kind: 'transcript-file',
          path: `/tmp/claude/tasks/${item.childId}.output`,
        },
      },
      usage: { totalTokens: 48_210, toolUses: 37, durationMs: 1_024_000 },
      identity: { ...identity, endedAt: '2026-10-14T14:42:05.000Z' },
    }),
  ];
}

/**
 * The same settle with the child's latest reply stopped at the engine's
 * output limit: `cutOff` rides the settle's identity, as
 * `childWorkSettleFromItem` restates a settled item.
 */
function settlesCutOff(item = runningChild) {
  const [first] = settles('The review stops mid-sentence and', item);
  if (first?.event.method !== 'child-work.updated')
    throw new Error('the settle fixture changed shape');
  const delta = first.event.delta;
  if (delta.kind !== 'settle') throw new Error('expected a settle');
  return childWork(ENDED_AT, {
    ...delta,
    identity: { ...delta.identity, cutOff: true },
  });
}

function history65() {
  const entries: Array<{ sequence: number; event: CanonicalRuntimeEvent }> =
    Array.from({ length: 65 }, (_, index) => {
      const call = `toolu_agent_${index}`;
      const childId = `child-${index}`;
      const turnId = 'turn-1';
      const item: ChildWorkItem = {
        ...runningChild,
        childId,
        parent: { toolCallId: call, turnId },
        title: `Review ${index}`,
        transcript: {
          kind: 'claude-subagent',
          sessionId: SESSION_ID,
          agentId: childId,
        },
      };
      return [
        runtimeEvent(STARTED_AT, {
          method: 'tool.started',
          turnId,
          itemId: call,
          toolCallId: call,
          toolName: 'Agent',
          arguments: {},
        }),
        childWork(STARTED_AT, {
          kind: 'snapshot',
          producer: 'engine-subagent',
          reporterThreadId: THREAD,
          running: [item],
        }),
        runtimeEvent(STARTED_AT, {
          method: 'tool.completed',
          turnId,
          itemId: call,
          toolCallId: call,
          toolName: 'Agent',
          status: 'success',
          output: 'Async agent launched successfully.',
        }),
        ...settles(`Result ${index}`, item),
      ];
    }).flat();
  entries.unshift(
    runtimeEvent(STARTED_AT, {
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: 'Review all 65 children',
    }),
  );
  entries.push(
    runtimeEvent(ENDED_AT, {
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'stop',
    }),
  );
  return entries.map((entry, index) => ({
    ...entry,
    sequence: index + 1,
  }));
}

function TranscriptHarness({ session }: { session: ChatSession }) {
  const transcript = useActiveChatTranscript(API_BASE, session);
  return (
    <ChatMessageList
      activeSession={{ ...session, messages: transcript.messages }}
      approvalEvents={transcript.enabled ? transcript.events : undefined}
      approvalEventsSettled={transcript.settled}
      suppressStreamingRow={transcript.openTurnProjected}
      fontSize={13}
      showReasoning={false}
    />
  );
}

const unexpectedRequests: string[] = [];

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      // The user-row task picker can load after its lazy boundary settles.
      // This transcript fixture has no Tasks to attach an input to.
      if (url === `${API_BASE}/api/tasks`)
        return Response.json({ success: true, data: [] });
      if (url.includes('/checkpoints'))
        return Response.json({ success: true, data: [] });
      if (url.includes(`/child-work/a1b2c3/transcript`))
        return Response.json({
          success: true,
          data: {
            entries: [
              {
                message: 0,
                kind: 'text',
                role: 'user',
                text: 'Review the ADR freeze PR.',
              },
            ],
          },
        });
      unexpectedRequests.push(url);
      return Response.json(
        { success: false, error: 'unexpected fixture request' },
        { status: 500 },
      );
    }),
  );
}

const openChild = vi.fn();
function renderTranscript(session = chatSession(), streamingShell = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <ConversationConnectionProvider value={{ apiBase: API_BASE }}>
        <ChildChatContext.Provider value={openChild}>
          <ActiveChatsProvider>
            {streamingShell ? (
              <ChatMessageList
                activeSession={session}
                approvalEvents={
                  windowEvents.current as Parameters<
                    typeof ChatMessageList
                  >[0]['approvalEvents']
                }
                fontSize={13}
                showReasoning={false}
              />
            ) : (
              <TranscriptHarness session={session} />
            )}
          </ActiveChatsProvider>
        </ChildChatContext.Provider>
      </ConversationConnectionProvider>
    </QueryClientProvider>
  );
  const rendered = render(tree());
  return {
    rerender: (nextSession = session) => {
      session = nextSession;
      rendered.rerender(tree());
    },
  };
}

async function findCard(): Promise<HTMLElement> {
  return screen.findByTestId('subagent-card');
}

describe('live transcript child projection', () => {
  test('reuses cards through streamed prose and reasoning, counting only prose for the next spawn', () => {
    const project = createTranscriptChildProjector();
    const [start, , tool, spawn] = spawningTurn();
    const initial = [start, tool, spawn];
    const cards = project(THREAD, initial);
    expect(cards.size).toBe(1);
    const streamed = [
      ...initial.map(({ event }) => ({ event })),
      runtimeEvent(STARTED_AT, {
        method: 'content.reasoning-delta',
        turnId: 'turn-1',
        itemId: 'reasoning',
        delta: 'Thinking',
      }),
      runtimeEvent(STARTED_AT, {
        method: 'content.text-delta',
        turnId: 'turn-1',
        itemId: 'reply',
        delta: 'Ready.',
      }),
    ];
    expect(project(THREAD, streamed)).toBe(cards);
    const next = childWork(STARTED_AT, {
      kind: 'upsert',
      item: { ...runningChild, childId: 'next', parent: { turnId: 'turn-1' } },
    });
    const updated = project(THREAD, [...streamed, next]);
    expect([...updated.values()].map((child) => child.spawn)).toMatchObject([
      { textOffset: 0, turnTextOffset: 0 },
      { textOffset: 6, turnTextOffset: 6 },
    ]);
  });

  test('replays a corrected prefix, older pages and replacements even with the same event IDs', () => {
    const project = createTranscriptChildProjector();
    const [start, text, tool, spawn, completed, tail] = spawningTurn();
    const original = [start, text, tool, spawn, completed];
    if (text.event.method !== 'content.text-delta')
      throw new Error('Missing prose');
    const cards = project(THREAD, original);
    expect([...cards.values()][0].spawn?.textOffset).toBe(
      text.event.delta.length,
    );
    const corrected = { ...text, event: { ...text.event, delta: 'New' } };
    const revised = [start, corrected, tool, spawn, completed, tail];
    const result = project(THREAD, revised);
    expect([...result.values()][0].spawn?.textOffset).toBe(3);
    expect(
      [...project(THREAD, [...original, tail]).values()][0].spawn?.textOffset,
    ).toBe(text.event.delta.length);
    expect(
      [...project(THREAD, [spawn, completed]).values()][0].toolAnchor,
    ).toBe(false);
    expect([...project(THREAD, original).values()][0].toolAnchor).toBe(true);
    expect(project(THREAD, [start, text, tool, completed]).size).toBe(0);
    expect(project(THREAD, original)).not.toBe(cards);
  });

  test('retains only the current reader window and drops it on a session switch or clear', () => {
    const project = createTranscriptChildProjector();
    const events = spawningTurn();
    const first = project(THREAD, events);
    expect(first.size).toBe(1);
    expect(createTranscriptChildProjector()(THREAD, events)).not.toBe(first);
    expect(project('another-session', events)).not.toBe(first);
    const reopened = project(THREAD, events);
    expect(reopened).not.toBe(first);
    expect(project(THREAD, undefined).size).toBe(0);
    expect(project(THREAD, events)).not.toBe(reopened);
  });

  test('a later tool anchors a terminal child and an exit ends outstanding work', () => {
    const project = createTranscriptChildProjector();
    const [start, , tool] = spawningTurn();
    const running = childWork(STARTED_AT, {
      kind: 'upsert',
      item: { ...runningChild, childId: 'other', parent: { turnId: 'turn-1' } },
    });
    const events = [start, running, ...settles('Done')];
    expect(project(THREAD, events).size).toBe(1);
    const anchored = project(THREAD, [...events, tool]);
    expect([...anchored.values()]).toMatchObject([
      { item: { status: 'running' } },
      { item: { status: 'completed' }, toolAnchor: true },
    ]);
    const exit = runtimeEvent(ENDED_AT, {
      method: 'session.exited',
      sessionId: THREAD,
    });
    const ended = project(THREAD, [...events, tool, exit]);
    expect([...ended.values()].map(({ item }) => item.status)).toEqual([
      'unresolved',
      'completed',
    ]);
  });
});

describe('subagent transcript cards', () => {
  beforeEach(() => {
    _setApiBase(API_BASE);
    openChild.mockClear();
    sequence = 0;
    unexpectedRequests.length = 0;
    stubFetch();
  });

  afterEach(() => {
    cleanup();
    activeChatsStore.removeChat('chat-tab');
    vi.unstubAllGlobals();
    _setApiBase('');
  });

  // The transcript renders the producer's terminal cut-off fact at the spawning call.
  test('a child whose settle says its reply was cut off reads Cut off with a neutral mark, at the spawning call', async () => {
    windowEvents.current = [...spawningTurn(), settlesCutOff()];
    renderTranscript();
    const card = await findCard();
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
    expect(card.getAttribute('data-status')).toBe('cut-off');
    expect(within(card).getByText('Cut off')).toBeTruthy();
    expect(within(card).queryByText('Run finished')).toBeNull();
    expect(
      within(card)
        .getByRole('button', { name: 'Open chat' })
        .hasAttribute('disabled'),
    ).toBe(false);
    const status = card.querySelector('.subagent-card__status svg');
    expect(status?.outerHTML).toBe(renderToStaticMarkup(<InfoGlyph />));
    expect(status?.outerHTML).not.toBe(renderToStaticMarkup(<CheckGlyph />));
  });

  test('the same child settled whole keeps Run finished and its check', async () => {
    windowEvents.current = [
      ...spawningTurn(),
      ...settles('The review is complete.'),
    ];
    renderTranscript();
    const card = await findCard();
    expect(card.getAttribute('data-status')).toBe('completed');
    expect(within(card).getByText('Run finished')).toBeTruthy();
    expect(card.querySelector('.subagent-card__status svg')?.outerHTML).toBe(
      renderToStaticMarkup(<CheckGlyph />),
    );
  });

  // Observable invariant at the mounted caller: the independent input child
  // identities must each have exactly one card on both live and cold paths.
  // Removing standalone placement loses the prose-free cases below.
  test.each([
    ...capturedCodexEvents.map((events, index) => ({
      name: `Codex capture ${index}`,
      events,
    })),
    ...childOnlySteerEvents.map((events, index) => ({
      name: `steer capture ${index}`,
      events,
    })),
    ...terminalCaptures.map(({ status, events }) => ({
      name: `real Codex ${status}`,
      events,
    })),
    ...[
      'last-segment',
      'new-turn',
      'queued',
      'two-children',
      'steer-before-prose',
    ].map((name) => {
      const capture = childOnlySteerEvents[0] as CanonicalRuntimeEvent[];
      const start = capture.find((event) => event.method === 'turn.started')!;
      const spawn = capture.find(
        (event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'snapshot',
      )!;
      const steer = capture.find(
        (event) =>
          event.method === 'turn.started' && event.inputKind === 'steer',
      )!;
      const end = {
        ...start,
        eventId: 'end',
        method: 'turn.completed',
        finishReason: 'stop',
      };
      const next = [
        {
          ...start,
          eventId: 'next-start',
          turnId: 'next',
          prompt: 'Next turn',
        },
        {
          ...start,
          eventId: 'next-text',
          method: 'content.text-delta',
          turnId: 'next',
          itemId: 'next-text',
          delta: 'Next answer.',
        },
        { ...end, eventId: 'next-end', turnId: 'next' },
      ];
      const early = {
        ...start,
        eventId: 'early',
        method: 'content.text-delta',
        itemId: 'early',
        delta: 'Earlier answer.',
      };
      const second = {
        ...spawn,
        eventId: 'second-spawn',
        delta: {
          ...(spawn.method === 'child-work.updated' &&
          spawn.delta.kind === 'snapshot'
            ? spawn.delta
            : {}),
          running: (spawn.method === 'child-work.updated' &&
          spawn.delta.kind === 'snapshot'
            ? spawn.delta.running
            : []
          ).map((item) => ({
            ...item,
            childId: 'second',
            title: 'Second child',
          })),
        },
      };
      const events =
        name === 'last-segment'
          ? [start, early, steer, spawn, end]
          : name === 'new-turn' || name === 'queued'
            ? [start, spawn, end, ...next]
            : name === 'two-children'
              ? [start, spawn, second, steer, end]
              : [start, spawn, steer, end];
      return { name, events };
    }),
    {
      name: 'Claude tool-row',
      events: spawningTurn().map((entry) => entry.event),
    },
    {
      name: 'Muse shared-call',
      events: [
        runtimeEvent(STARTED_AT, {
          provider: 'muse',
          threadId: 'muse-session-1',
          method: 'turn.started',
          turnId: 'turn-1',
          prompt: 'Workflow',
        }).event,
        runtimeEvent(STARTED_AT, {
          provider: 'muse',
          threadId: 'muse-session-1',
          method: 'tool.started',
          turnId: 'turn-1',
          itemId: 'call_workflow_1',
          toolCallId: 'call_workflow_1',
          toolName: 'workflow',
          arguments: {},
        }).event,
        ...museWorkflowEvents,
      ],
    },
    {
      name: '65-child history',
      events: history65().map((entry) => entry.event),
    },
  ])(
    'each child renders exactly once live and on replay: $name',
    async ({ name, events: raw }) => {
      const events = raw as CanonicalRuntimeEvent[];
      const expected = new Map<string, string>();
      for (const event of events) {
        if (event.method !== 'child-work.updated') continue;
        const delta = event.delta;
        const items =
          delta.kind === 'snapshot'
            ? delta.running
            : delta.kind === 'upsert'
              ? [delta.item]
              : [];
        for (const item of items)
          expected.set(item.childId, item.title ?? item.childId);
      }
      expect(expected.size).toBeGreaterThan(0);
      const session = {
        ...chatSession(),
        currentSessionId: events[0].threadId,
      };
      const live = {
        ...session,
        orchestrationTurnOpen: true,
        openTurnId: events.find((event) => 'turnId' in event && event.turnId)
          ?.turnId,
        status: 'sending' as const,
        orchestrationStatus: 'running' as const,
      };
      const setEvents = (input: CanonicalRuntimeEvent[]) => {
        windowEvents.current = input.map((event, index) => ({
          sequence: index + 1,
          event,
        }));
      };
      const assertOnce = async () => {
        await act(async () => {});
        const cards = screen.queryAllByTestId('subagent-card');
        expect(cards).toHaveLength(expected.size);
        for (const [id, title] of expected)
          expect(
            cards.filter((card) =>
              within(card).queryByText(title, { exact: true }),
            ),
            id,
          ).toHaveLength(1);
        return cards.map((card) =>
          card
            .closest('.chat-message-anchor')
            ?.getAttribute('data-chat-message-key'),
        );
      };
      setEvents(events.filter((event) => event.method !== 'turn.completed'));
      const view = renderTranscript(live);
      const liveKeys = await assertOnce();
      setEvents(events);
      await act(async () => view.rerender(session));
      const settledKeys = await assertOnce();
      const card = screen.getAllByTestId('subagent-card')[0];
      if (name === 'last-segment')
        expect(
          screen.getByText('Also check this').compareDocumentPosition(card) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      if (name === 'new-turn' || name === 'queued')
        expect(
          card.compareDocumentPosition(screen.getByText('Next turn')) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();

      for (const key of liveKeys.filter((key) => key?.startsWith('subagent:')))
        expect(settledKeys).toContain(key);
      cleanup();
      renderTranscript(session);
      expect(await assertOnce()).toEqual(settledKeys);
      expect(unexpectedRequests).toEqual([]);
    },
  );

  test('a standalone card stays in its own turn and keeps its DOM node when later same-turn prose arrives', async () => {
    const capture = childOnlySteerEvents[0] as CanonicalRuntimeEvent[];
    const start = capture.find((event) => event.method === 'turn.started')!;
    const spawn = capture.find(
      (event) => event.method === 'child-work.updated',
    )!;
    const events: CanonicalRuntimeEvent[] = [start, spawn];
    const setEvents = () => {
      windowEvents.current = events.map((event, index) => ({
        sequence: index + 1,
        event,
      }));
    };
    setEvents();
    const session = { ...chatSession(), currentSessionId: start.threadId };
    const view = renderTranscript(session);
    const card = await findCard();
    const anchor = card.closest('.chat-message-anchor');
    expect(anchor?.getAttribute('data-chat-turn-id')).toBe(start.turnId);
    events.push({
      ...start,
      method: 'content.text-delta',
      eventId: 'later-prose',
      itemId: 'later-prose',
      delta: 'Later same-turn prose.',
    });
    setEvents();
    await act(async () => view.rerender(session));
    expect(await findCard()).toBe(card);
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
    expect(
      card.compareDocumentPosition(screen.getByText('Later same-turn prose.')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    if (
      spawn.method !== 'child-work.updated' ||
      spawn.delta.kind !== 'snapshot'
    )
      throw new Error('Expected captured spawn snapshot');
    events.push({
      ...start,
      method: 'tool.started',
      eventId: 'late-tool',
      toolCallId: spawn.delta.running[0].parent!.toolCallId!,
      itemId: 'late-tool',
      toolName: 'spawn_agent',
      arguments: {},
    });
    setEvents();
    await act(async () => view.rerender(session));
    expect(screen.getAllByTestId('subagent-card')).toEqual([card]);
  });

  test.each(capturedCodexEvents.map((events, index) => ({ events, index })))(
    'captured Codex spawn format $index renders a completed card at its spawn position without a tool row',
    async ({ events, index }) => {
      windowEvents.current = events.map((event, index) => ({
        sequence: index + 1,
        event,
      }));
      renderTranscript({ ...chatSession(), currentSessionId: 'thread-codex' });
      await waitFor(() =>
        expect(document.body.textContent).toContain('The subagent'),
      );
      const card = await findCard();
      expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
      expect(within(card).getByText('Run finished')).toBeTruthy();
      expect(within(card).getByText('done')).toBeTruthy();
      expect(within(card).getByText(index === 0 ? '5s' : '4s')).toBeTruthy();
      const spawnAt = events.findIndex(
        (event) => event.method === 'child-work.updated',
      );
      const before = events
        .slice(0, spawnAt)
        .filter((event) => event.method === 'content.text-delta')
        .map((event) => ('delta' in event ? event.delta : ''))
        .join('');
      const text = document.body.textContent ?? '';
      const cardAt = text.indexOf(card.textContent ?? '');
      if (before) expect(cardAt).toBeGreaterThan(text.indexOf(before));
      expect(text.indexOf('The subagent', cardAt)).toBeGreaterThan(cardAt);
      expect(unexpectedRequests).toEqual([]);
    },
  );

  test.each([false, true])(
    'a same-turn Codex steer keeps one card at the original spawn (queued follow-up: %s)',
    async (queuedFollowUp) => {
      const captured = capturedCodexEvents[0];
      const spawnAt = captured.findIndex(
        (event) => event.method === 'child-work.updated',
      );
      const turnId = '00000000-0000-7000-8000-000000000002';
      const envelope = {
        provider: 'codex',
        threadId: 'thread-codex',
        createdAt: STARTED_AT,
      };
      const events = [
        {
          ...envelope,
          eventId: 'review-start',
          method: 'turn.started',
          turnId,
          prompt: 'Start',
        },
        ...captured.slice(0, spawnAt + 1),
        {
          ...envelope,
          eventId: 'review-steer',
          method: 'turn.started',
          inputKind: 'steer',
          turnId,
          prompt: 'Also check this',
        },
        ...captured.slice(spawnAt + 1),
        ...(queuedFollowUp
          ? [
              {
                ...envelope,
                eventId: 'queued-start',
                method: 'turn.started',
                turnId: 'queued-turn',
                prompt: 'Queued follow-up',
              },
              {
                ...envelope,
                eventId: 'queued-answer',
                method: 'content.text-delta',
                turnId: 'queued-turn',
                itemId: 'queued-text',
                delta: 'Follow-up answered.',
              },
              {
                ...envelope,
                eventId: 'queued-end',
                method: 'turn.completed',
                turnId: 'queued-turn',
                finishReason: 'stop',
              },
            ]
          : []),
      ];
      windowEvents.current = events.map((event, index) => ({
        sequence: index + 1,
        event,
      }));
      renderTranscript({ ...chatSession(), currentSessionId: 'thread-codex' });
      await screen.findAllByTestId('subagent-card');
      const cards = screen.getAllByTestId('subagent-card');
      expect(cards).toHaveLength(1);
      const text = document.body.textContent ?? '';
      expect(text.indexOf(cards[0].textContent ?? '')).toBeLessThan(
        text.indexOf('Also check this'),
      );
      if (queuedFollowUp)
        expect(screen.getByText('Follow-up answered.')).toBeTruthy();
    },
  );

  // Captured through CodexAdapterTransport and the real steerTurn writer in
  // round-2 review: both provider formats spawn before any assistant prose.
  test.each(
    childOnlySteerEvents.flatMap((events, capture) =>
      [false, true].map((queued) => ({ events, capture, queued })),
    ),
  )(
    'child-only Codex segment survives steer, completion and replay (capture $capture, queued $queued)',
    async ({ events, queued }) => {
      const start = events.find((event) => event.method === 'turn.started')!;
      const turnId = start.turnId;
      const completion = events.findIndex(
        (event) => event.method === 'turn.completed',
      );
      windowEvents.current = events
        .slice(0, completion)
        .map((event, index) => ({ sequence: index + 1, event }));
      const prose = events
        .filter((event) => event.method === 'content.text-delta')
        .map((event) => event.delta)
        .join('');
      activeChatsStore.initChat('chat-tab');
      activeChatsStore.updateChat('chat-tab', {
        streamingMessage: {
          role: 'assistant',
          content: prose,
          contentParts: [],
        },
      });
      const liveSession = {
        ...chatSession(),
        currentSessionId: 'thread-codex',
        orchestrationTurnOpen: true,
        openTurnId: turnId,
        status: 'sending' as const,
        orchestrationStatus: 'running' as const,
      };
      const view = renderTranscript(liveSession);
      const assertCard = async () => {
        await waitFor(() =>
          expect(document.body.textContent).toContain(
            prose.replaceAll('`', ''),
          ),
        );
        const card = await findCard();
        expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
        const text = document.body.textContent ?? '';
        expect(text.indexOf(card.textContent ?? '')).toBeLessThan(
          text.indexOf(prose.replaceAll('`', '')),
        );
        return card;
      };
      await assertCard();
      const followUp = queued
        ? [
            {
              ...start,
              eventId: 'follow-start',
              turnId: 'follow',
              prompt: 'Queued follow-up',
            },
            {
              ...start,
              eventId: 'follow-text',
              turnId: 'follow',
              method: 'content.text-delta',
              itemId: 'follow-text',
              delta: 'Follow-up answered.',
            },
            {
              ...start,
              eventId: 'follow-end',
              turnId: 'follow',
              method: 'turn.completed',
              finishReason: 'stop',
            },
          ]
        : [];
      windowEvents.current = [...events, ...followUp].map((event, index) => ({
        sequence: index + 1,
        event,
      }));
      const settledSession = {
        ...chatSession(),
        currentSessionId: 'thread-codex',
      };
      view.rerender(settledSession);
      const settledCard = await assertCard();
      expect(within(settledCard).getByText('Run finished')).toBeTruthy();
      const rowId = settledCard
        .closest('.chat-message-anchor')
        ?.getAttribute('data-chat-message-key');
      if (queued) expect(screen.getByText('Follow-up answered.')).toBeTruthy();
      cleanup();
      renderTranscript(settledSession);
      const replayCard = await assertCard();
      expect(
        replayCard
          .closest('.chat-message-anchor')
          ?.getAttribute('data-chat-message-key'),
      ).toBe(rowId);
      activeChatsStore.removeChat('chat-tab');
    },
  );

  test('the live ChatMessageList caller places a post-steer spawn after both segments of prose', async () => {
    const captured = capturedCodexEvents[0];
    const spawn = captured.find(
      (event) => event.method === 'child-work.updated',
    )!;
    const envelope = {
      provider: 'codex',
      threadId: 'thread-codex',
      createdAt: STARTED_AT,
      turnId: '00000000-0000-7000-8000-000000000002',
    };
    const events = [
      {
        ...envelope,
        eventId: 'start',
        method: 'turn.started',
        prompt: 'Start',
      },
      {
        ...envelope,
        eventId: 'pre',
        method: 'content.text-delta',
        itemId: 'pre',
        delta: 'Original plan.',
      },
      {
        ...envelope,
        eventId: 'steer',
        method: 'turn.started',
        inputKind: 'steer',
        prompt: 'Change direction',
      },
      {
        ...envelope,
        eventId: 'post',
        method: 'content.text-delta',
        itemId: 'post',
        delta: 'New plan.',
      },
      spawn,
      {
        ...envelope,
        eventId: 'after',
        method: 'content.text-delta',
        itemId: 'post',
        delta: 'After spawn.',
      },
    ];
    windowEvents.current = events.map((event, index) => ({
      sequence: index + 1,
      event,
    }));
    activeChatsStore.initChat('chat-tab');
    activeChatsStore.updateChat('chat-tab', {
      streamingMessage: {
        role: 'assistant',
        content: 'Original plan.New plan.After spawn.',
        contentParts: [],
      },
    });
    renderTranscript(
      {
        ...chatSession(),
        currentSessionId: 'thread-codex',
        openTurnId: envelope.turnId,
        orchestrationTurnOpen: true,
        status: 'sending',
        orchestrationStatus: 'running',
      },
      true,
    );
    const card = await findCard();
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Original plan.New plan.');
    expect(text.indexOf(card.textContent ?? '')).toBeGreaterThan(
      text.indexOf('Original plan.New plan.') +
        'Original plan.New plan.'.length -
        1,
    );
    expect(text.indexOf('After spawn.')).toBeGreaterThan(
      text.indexOf(card.textContent ?? ''),
    );
    activeChatsStore.removeChat('chat-tab');
  });

  test('a Codex child spawned after a steer uses the new row and its local text offset', async () => {
    const captured = capturedCodexEvents[0];
    const spawnAt = captured.findIndex(
      (event) => event.method === 'child-work.updated',
    );
    const turnId = '00000000-0000-7000-8000-000000000002';
    const envelope = {
      provider: 'codex',
      threadId: 'thread-codex',
      createdAt: STARTED_AT,
      turnId,
    };
    windowEvents.current = [
      {
        ...envelope,
        eventId: 'start',
        method: 'turn.started',
        prompt: 'Start',
      },
      ...captured.slice(0, spawnAt),
      {
        ...envelope,
        eventId: 'steer',
        method: 'turn.started',
        inputKind: 'steer',
        prompt: 'Change direction',
      },
      {
        ...envelope,
        eventId: 'before-spawn',
        method: 'content.text-delta',
        itemId: 'steered-text',
        delta: 'New plan.',
      },
      ...captured.slice(spawnAt),
    ].map((event, index) => ({ sequence: index + 1, event }));
    renderTranscript({ ...chatSession(), currentSessionId: 'thread-codex' });
    const card = await findCard();
    const row = card.closest('.chat-message-anchor');
    expect(row?.textContent).toContain('New plan.');
    expect(row?.textContent?.indexOf(card.textContent ?? '')).toBe(
      (row?.textContent?.indexOf('New plan.') ?? -1) + 'New plan.'.length,
    );
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
  });

  test('a Codex spawn follows the native tool row before it, even when no text separates them', async () => {
    const captured = capturedCodexEvents[0];
    const spawnAt = captured.findIndex(
      (event) => event.method === 'child-work.updated',
    );
    const tool = {
      provider: 'codex',
      threadId: 'thread-codex',
      turnId: '00000000-0000-7000-8000-000000000002',
      itemId: 'cmd-1',
      toolCallId: 'cmd-1',
      toolName: 'shell_exec',
    };
    windowEvents.current = [
      ...captured.slice(0, spawnAt).map((event) => ({ sequence: 0, event })),
      runtimeEvent(captured[0].createdAt, {
        ...tool,
        method: 'tool.started',
        arguments: { command: 'pwd', cwd: '/tmp/project' },
      }),
      runtimeEvent(captured[0].createdAt, {
        ...tool,
        method: 'tool.completed',
        status: 'success',
        output: { output: '/tmp/project', exitCode: 0, durationMs: 12 },
      }),
      ...captured.slice(spawnAt).map((event) => ({ sequence: 0, event })),
    ].map((entry, index) => ({ ...entry, sequence: index + 1 }));
    renderTranscript({ ...chatSession(), currentSessionId: 'thread-codex' });
    const card = await findCard();
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
    const text = document.body.textContent ?? '';
    expect(text.indexOf('pwd')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(card.textContent ?? '')).toBeGreaterThan(
      text.indexOf('pwd'),
    );
  });

  test('all 65 completed children whose spawns are loaded keep their cards and results', async () => {
    windowEvents.current = history65();
    renderTranscript();
    await screen.findByText('Result 0');
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(65);
    expect(screen.getByText('Result 64')).toBeTruthy();
  });

  test('a Muse workflow call renders each child in writer order once', async () => {
    windowEvents.current = [
      runtimeEvent(STARTED_AT, {
        provider: 'muse',
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'Launch workflow',
      }),
      runtimeEvent(STARTED_AT, {
        provider: 'muse',
        method: 'tool.started',
        turnId: 'turn-1',
        itemId: 'call_workflow_1',
        toolCallId: 'call_workflow_1',
        toolName: 'workflow',
        arguments: {},
      }),
      ...museWorkflowEvents.map((event) => ({
        sequence: ++sequence,
        event: {
          ...event,
          threadId: THREAD,
          delta: {
            ...event.delta,
            reporterThreadId: THREAD,
            running: event.delta.running.map((item) => ({
              ...item,
              reporterThreadId: THREAD,
            })),
          },
        },
      })),
      runtimeEvent(ENDED_AT, {
        provider: 'muse',
        method: 'turn.completed',
        turnId: 'turn-1',
        finishReason: 'stop',
      }),
    ];
    renderTranscript();
    const group = await screen.findByText('2 subagents');
    const disclosure = group.closest('button')!;
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(within(disclosure).getByText('2 running')).toBeTruthy();
    fireEvent.click(disclosure);
    await screen.findByText('second');
    const cards = screen.getAllByTestId('subagent-card');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText('first')).toBeTruthy();
    expect(within(cards[1]).getByText('second')).toBeTruthy();
  });

  test('completion summaries retain child identity when their spawn is outside the loaded window', async () => {
    activeChatsStore.initChat(THREAD, {
      agentSlug: 'station',
      agentName: 'Station',
      title: 'Review',
    });
    applyChildWorkToChat(THREAD, { kind: 'upsert', item: runningChild });
    applyChildWorkToChat(THREAD, {
      kind: 'settle',
      producer: 'engine-subagent',
      reporterThreadId: THREAD,
      childId: runningChild.childId,
      status: 'completed',
      result: { summary: 'Review complete' },
    });
    applyChildWorkToChat(THREAD, {
      kind: 'settle',
      producer: 'engine-subagent',
      reporterThreadId: THREAD,
      childId: 'unanchored',
      status: 'completed',
      identity: { backgrounded: true, title: 'Other child' },
      result: { summary: 'Other result' },
    });
    const notices =
      activeChatsStore.getSnapshot()[THREAD].ephemeralMessages ?? [];
    expect(notices).toHaveLength(2);
    expect(notices[1].backgroundTaskNotice?.child).toMatchObject({
      childId: 'unanchored',
      status: 'completed',
      result: { summary: 'Other result' },
    });
    windowEvents.current = [...spawningTurn(), ...settles('Review complete')];
    renderTranscript({ ...chatSession(), messages: notices });
    await findCard();
    expect(
      screen.queryByText(/Background task finished — \[opus\]/),
    ).toBeNull();
    expect(
      await screen.findByText(/Background task finished — Other child/),
    ).toBeTruthy();
    expect(screen.getAllByText('Review complete')).toHaveLength(1);
    activeChatsStore.removeChat(THREAD);
  });

  test.each([false, true])(
    'a running Claude child renders once at its call (start outside window: %s)',
    async (startOutsideWindow) => {
      windowEvents.current = [...spawningTurn(), progress()].filter(
        (entry) => !startOutsideWindow || entry.event.method !== 'tool.started',
      );
      renderTranscript();
      const card = await findCard();
      expect(
        within(card).getByRole('img', { name: 'Claude Code' }),
      ).toBeTruthy();
      expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
      expect(
        within(card).getByText('[opus] review station#3657 ADR freeze'),
      ).toBeTruthy();
      expect(
        within(card).getByText('Read', {
          selector: '.child-work-activity__name',
        }),
      ).toBeTruthy();
      expect(within(card).getByText('Working')).toBeTruthy();
      expect(
        within(card).getByText('Reading the decision records'),
      ).toBeTruthy();
      // Spawn point: after the intent, before the reply that followed the
      // call, in the same assistant row.
      const text = document.body.textContent ?? '';
      const intentAt = text.indexOf('Starting an independent review.');
      const cardAt = text.indexOf(card.textContent ?? '');
      const replyAt = text.indexOf(
        'The reviewer is running in the background.',
      );
      expect(intentAt).toBeGreaterThanOrEqual(0);
      expect(cardAt).toBeGreaterThan(intentAt);
      expect(replyAt).toBeGreaterThan(
        cardAt + (card.textContent ?? '').length - 1,
      );
      expect(within(card).queryByText('model not reported')).toBeNull();
      fireEvent.click(within(card).getByRole('button', { expanded: false }));
      expect(card.textContent).toContain('general-purpose · Claude Code · ');
      expect(within(card).getByText('model not reported')).toBeTruthy();
      expect(unexpectedRequests).toEqual([]);
    },
  );

  test('the card follows the child to Completed with its elapsed time, result preview, and an inspectable transcript', async () => {
    windowEvents.current = [...spawningTurn(), progress()];
    const view = renderTranscript();
    const runningCard = await findCard();
    fireEvent.click(
      within(runningCard).getByRole('button', { name: 'Open chat' }),
    );
    expect(openChild).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: THREAD,
        childId: runningChild.childId,
        running: true,
      }),
    );
    openChild.mockClear();
    windowEvents.current = [
      ...windowEvents.current,
      ...settles(
        '**Verdict: merge as-is.** I found no blockers.\n\nEvery required check passed.',
        runningChild,
        'provider-summary',
      ),
    ];
    view.rerender();
    const card = await findCard();
    await within(card).findByText('Run finished');
    expect(card.querySelector('.child-work-activity')).toBeNull();
    expect(within(card).queryByText('Running')).toBeNull();
    // The first settle's reported end (17m 04s after the reported start).
    expect(within(card).getByText('17m 4s')).toBeTruthy();
    expect(within(card).getByText('Provider summary:')).toBeTruthy();
    expect(
      within(card).getByText('Verdict: merge as-is. I found no blockers.'),
    ).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { expanded: false }));
    expect(within(card).queryByText('Provider summary:')).toBeNull();
    expect(within(card).getByText('Provider summary')).toBeTruthy();
    expect(
      await within(card).findByText('Every required check passed.'),
    ).toBeTruthy();
    expect(
      within(card).getByText('48,210 tokens · 37 tool uses · ran 17m 4s'),
    ).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Open chat' }));
    expect(openChild).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: THREAD,
        childId: expect.any(String),
      }),
    );
    expect(unexpectedRequests).toEqual([]);
  });

  test('a loaded Claude spawning call reconstructs its completed child from terminal identity without a running snapshot', async () => {
    windowEvents.current = [
      ...spawningTurn().filter(
        (entry) => entry.event.method !== 'child-work.updated',
      ),
      ...settles('Result retained in terminal history'),
    ];
    renderTranscript();
    const card = await findCard();
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
    expect(within(card).getByText('Run finished')).toBeTruthy();
    expect(
      within(card).getByText('Result retained in terminal history'),
    ).toBeTruthy();
  });

  /** A backgrounded Bash call and the `local_bash` child it started. */
  function shellTurn(
    calls: { id: string; title: string; command: string }[],
    workKind: ChildWorkItem['workKind'],
  ) {
    const items = calls.map(
      (call): ChildWorkItem => ({
        producer: 'engine-subagent',
        reporterThreadId: THREAD,
        childId: `bash-${call.id}`,
        status: 'running',
        parent: { toolCallId: call.id, turnId: 'turn-1' },
        title: call.title,
        kindLabel: 'local_bash',
        ...(workKind ? { workKind } : {}),
        backgrounded: true,
        startedAt: STARTED_AT,
        controls: { stop: 'provider-task-stop' },
      }),
    );
    return [
      runtimeEvent('2026-10-14T14:24:58.000Z', {
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'Re-trigger CI',
      }),
      ...calls.flatMap((call, index) => [
        runtimeEvent(STARTED_AT, {
          method: 'tool.started',
          turnId: 'turn-1',
          itemId: call.id,
          toolCallId: call.id,
          toolName: 'Bash',
          arguments: {
            command: call.command,
            description: call.title,
            run_in_background: true,
          },
        }),
        childWork(STARTED_AT, {
          kind: 'snapshot',
          producer: 'engine-subagent',
          reporterThreadId: THREAD,
          running: items.slice(0, index + 1),
        }),
        runtimeEvent(STARTED_AT, {
          method: 'tool.completed',
          turnId: 'turn-1',
          itemId: call.id,
          toolCallId: call.id,
          toolName: 'Bash',
          status: 'success',
          output: `Command running in background with ID: bash-${call.id}`,
        }),
      ]),
      runtimeEvent('2026-10-14T14:25:03.000Z', {
        method: 'turn.completed',
        turnId: 'turn-1',
        finishReason: 'stop',
      }),
      ...items.map((item) =>
        childWork(ENDED_AT, {
          kind: 'settle',
          producer: 'engine-subagent',
          reporterThreadId: THREAD,
          childId: item.childId,
          status: 'completed',
          result: {
            summary: `Background command "${item.title}" completed (exit code 0)`,
            source: 'provider-summary',
          },
          identity: {
            parent: item.parent,
            title: item.title,
            kindLabel: item.kindLabel,
            ...(workKind ? { workKind } : {}),
            startedAt: STARTED_AT,
            endedAt: ENDED_AT,
          },
        }),
      ),
    ];
  }

  // History from before `workKind` (its kindLabel is the raw task type)
  // must read the same as a child that reports it.
  test.each([
    ['reported', 'command' as const],
    ['history', undefined],
  ])(
    'a background shell command (%s) is one command card, never a subagent',
    async (_name, workKind) => {
      windowEvents.current = shellTurn(
        [
          {
            id: 'toolu_bash_1',
            title: 'Push empty commit to re-trigger CI',
            command: 'git commit --allow-empty -m retrigger && git push',
          },
        ],
        workKind,
      );
      renderTranscript();
      const card = await findCard();
      await within(card).findByText('Run finished');
      // The card stands in for the Bash call: the title is drawn once.
      expect(
        screen.getAllByText('Push empty commit to re-trigger CI'),
      ).toHaveLength(1);
      // The engine's summary only restates the title; its exit code is the news.
      expect(within(card).getByText('Exit code 0')).toBeTruthy();
      fireEvent.click(within(card).getByRole('button', { expanded: false }));
      expect(within(card).getByText('Background command')).toBeTruthy();
      expect(
        within(card).getByText(
          'git commit --allow-empty -m retrigger && git push',
        ),
      ).toBeTruthy();
      expect(within(card).queryByText('model not reported')).toBeNull();
      expect(
        within(card).queryByText('local_bash', { exact: false }),
      ).toBeNull();
      expect(
        within(card).queryByText(/Instruction history|Station instructions/),
      ).toBeNull();
      expect(within(card).queryByText('Provider summary')).toBeNull();
      expect(unexpectedRequests).toEqual([]);
    },
  );

  test('two background commands group as commands, counted in plain words', async () => {
    windowEvents.current = shellTurn(
      [
        { id: 'toolu_bash_1', title: 'Push empty commit', command: 'git push' },
        { id: 'toolu_bash_2', title: 'Wait for CI', command: 'gh run watch' },
      ],
      'command',
    );
    renderTranscript();
    await waitFor(() =>
      expect(screen.getByText('2 background commands')).toBeTruthy(),
    );
    expect(screen.getByText('2 finished')).toBeTruthy();
    expect(screen.queryByText(/subagents/)).toBeNull();
  });

  test('a session that ends without settling its child reads No result, never Completed', async () => {
    windowEvents.current = [
      ...spawningTurn(),
      runtimeEvent('2026-10-14T14:50:00.000Z', {
        method: 'session.exited',
        sessionId: THREAD,
      }),
    ];
    renderTranscript();
    const card = await findCard();
    await within(card).findByText('No result');
    expect(within(card).queryByText('Run finished')).toBeNull();
    expect(within(card).queryByText('Running')).toBeNull();
  });
});

/**
 * The banner under a finished turn lists running background work, but a task
 * the transcript already draws as its card is not drawn again: the card is
 * the task's one appearance, with its own activity and elapsed time.
 */
describe('running background tasks under the banner', () => {
  const chatId = 'chat-tab';
  /** Spawned in a turn the loaded transcript does not hold: no card. */
  const offscreenChild: ChildWorkItem = {
    ...runningChild,
    childId: 'off-screen-1',
    parent: { toolCallId: 'toolu_earlier', turnId: 'turn-0' },
    title: 'Lane 7: gallery baselines',
    transcript: undefined,
    latestTool: 'Bash',
    progress: 'Waiting on dependencies:ci',
  };

  function bannerSession(): ChatSession {
    return {
      ...chatSession(),
      conversationActivity: {
        conversationId: 'conversation-1',
        currentThreadId: THREAD,
        asOfSequence: 99,
        runningChildWork: { count: 2, producers: ['engine-subagent'] },
      },
    };
  }

  /** What the live stream feeds the background-task stores for the chat. */
  function seedLiveStores(running: ChildWorkItem[]) {
    for (const item of running)
      backgroundTasksStore.ingest(
        {
          provider: 'claude',
          createdAt: STARTED_AT,
          threadId: chatId,
          method: 'tool.started',
          itemId: item.parent!.toolCallId,
          toolCallId: item.parent!.toolCallId,
          toolName: 'Agent',
        } as never,
        API_BASE,
      );
    backgroundTasksStore.bindProviderReporter(API_BASE, THREAD, chatId);
    childWorkGlobalStore.ingest(API_BASE, {
      eventId: 'live-snapshot',
      provider: 'claude',
      createdAt: STARTED_AT,
      threadId: THREAD,
      method: 'child-work.updated',
      delta: {
        kind: 'snapshot',
        producer: 'engine-subagent',
        reporterThreadId: THREAD,
        running,
      },
    } as never);
  }

  beforeEach(() => {
    _setApiBase(API_BASE);
    sequence = 0;
    unexpectedRequests.length = 0;
    stubFetch();
    backgroundTasksStore.reset();
    childWorkGlobalStore.reset();
  });

  afterEach(() => {
    cleanup();
    backgroundTasksStore.reset();
    childWorkGlobalStore.reset();
    activeChatsStore.removeChat(chatId);
    vi.unstubAllGlobals();
    _setApiBase('');
  });

  test('a carded running task is drawn once, by its card; an uncarded one gets a banner line', async () => {
    windowEvents.current = [...spawningTurn(), progress()];
    seedLiveStores([
      {
        ...runningChild,
        latestTool: 'Read',
        progress: 'Reading the decision records',
      },
      offscreenChild,
    ]);
    renderTranscript(bannerSession());
    const card = await findCard();
    // The card carries the carded task's activity and elapsed time itself.
    expect(within(card).getByText('Reading the decision records')).toBeTruthy();
    expect(card.querySelector('.subagent-card__elapsed')).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('.background-tasks-banner')).toBeTruthy(),
    );
    expect(
      screen.getAllByText(runningChild.title!, { exact: true }),
    ).toHaveLength(1);
    const lines = document.querySelector(
      '.background-tasks-banner__tasks',
    ) as HTMLElement;
    expect(lines).toBeTruthy();
    expect(within(lines).getByText('Lane 7: gallery baselines')).toBeTruthy();
    expect(lines.textContent).toContain('Waiting on dependencies:ci');
    expect(lines.textContent).not.toContain(runningChild.title!);
  });

  test('with every running task carded, no task list renders', async () => {
    windowEvents.current = [...spawningTurn(), progress()];
    seedLiveStores([
      {
        ...runningChild,
        latestTool: 'Read',
        progress: 'Reading the decision records',
      },
    ]);
    renderTranscript(bannerSession());
    await findCard();
    await waitFor(() =>
      expect(document.querySelector('.background-tasks-banner')).toBeTruthy(),
    );
    expect(
      document.querySelector('.background-tasks-banner__tasks'),
    ).toBeNull();
    expect(
      screen.getAllByText(runningChild.title!, { exact: true }),
    ).toHaveLength(1);
  });
});
