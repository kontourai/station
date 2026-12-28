import { beforeEach, describe, expect, test } from 'vitest';
import { selectSessionInventoryLiveNow } from '../../components/chat-dock/sessionInventoryLiveProjection';
import { recordEventPosition } from '../../hooks/orchestration/streamPosition';
import type {
  OrchestrationEvent,
  OrchestrationSnapshotPayload,
} from '../../hooks/orchestration/types';
import {
  BackgroundTasksStore,
  createEmptyBackgroundTasksState,
  ingestBackgroundTaskEvent,
  reconcileBackgroundTasksSnapshot,
  selectChatBackgroundTasks,
} from '../background-tasks-store';

function event(
  method: string,
  overrides: Record<string, unknown> = {},
): OrchestrationEvent {
  return {
    provider: 'claude',
    threadId: 'chat-1',
    createdAt: '2026-07-29T00:00:00.000Z',
    method,
    ...overrides,
  } as unknown as OrchestrationEvent;
}

describe('ingestBackgroundTaskEvent — tool cards', () => {
  test('tool.started opens a running tool card', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', {
        toolCallId: 'call-1',
        toolName: 'bash',
        arguments: { description: 'Run tests' },
      }),
    );
    expect(state.entries['call-1']).toMatchObject({
      id: 'call-1',
      kind: 'tool',
      source: 'tool-event',
      chatThreadId: 'chat-1',
      title: 'Run tests',
      state: 'running',
    });
  });

  test('tool.started falls back to toolName when no description arg is present', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    expect(state.entries['call-1'].title).toBe('bash');
  });

  /**
   * The expanded row says what ran: the tool's name survives a description
   * taking the title, and its arguments survive as one bounded line. Dropping
   * either field from the fold fails the first case; an unbounded or
   * multi-line summary fails the second.
   */
  test('tool.started keeps the tool name and a one-line input summary', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', {
        toolCallId: 'call-1',
        toolName: 'local_bash',
        arguments: {
          description: 'Run tests',
          command: 'pnpm vitest run\n  --reporter dot',
        },
      }),
    );
    expect(state.entries['call-1']).toMatchObject({
      title: 'Run tests',
      toolName: 'local_bash',
      toolInput: 'pnpm vitest run --reporter dot',
    });

    const long = 'x'.repeat(500);
    const unnamed = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', {
        toolCallId: 'call-2',
        toolName: 'mcp_lookup',
        arguments: { description: 'Look up', ids: [long] },
      }),
    ).entries['call-2'];
    // 240 is TOOL_INPUT_LIMIT, pinned here independently of the constant.
    expect(unnamed.toolInput).toHaveLength(240);
    expect(unnamed.toolInput?.startsWith('{"ids":["xxx')).toBe(true);
    expect(unnamed.toolInput?.endsWith('…')).toBe(true);
    expect(unnamed.toolInput).not.toContain('description');
  });

  test('tool.progress refreshes detail on the running card', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.progress', {
        toolCallId: 'call-1',
        message: 'Running vitest…',
      }),
    );
    expect(state.entries['call-1'].detail).toBe('Running vitest…');
  });

  test('tool.progress for an unknown toolCallId is a no-op (identical reference)', () => {
    const initial = createEmptyBackgroundTasksState();
    const state = ingestBackgroundTaskEvent(
      initial,
      event('tool.progress', { toolCallId: 'missing', message: 'x' }),
    );
    expect(state).toBe(initial);
  });

  test('tool.completed(success) closes the card as completed', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'success',
        createdAt: '2026-07-29T00:00:05.000Z',
      }),
    );
    expect(state.entries['call-1']).toMatchObject({
      state: 'completed',
      endedAt: Date.parse('2026-07-29T00:00:05.000Z'),
    });
  });

  test('tool.completed(cancelled) closes the card as stopped', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'cancelled',
      }),
    );
    expect(state.entries['call-1'].state).toBe('stopped');
  });

  // station#1558: the session ended with this call still open. Not 'stopped'
  // (nobody asked it to stop) and not 'failed' (nothing observed a failure).
  // station#1569: `unresolved` is the one settled state that is not final —
  // the engine can still report the real result after the session-end
  // settle, and the card must follow the transcript's correction.
  test('a real result after an unresolved settle corrects the card; other settled states stay put', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'unresolved',
      }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'success',
        createdAt: '2026-07-29T00:00:12.000Z',
      }),
    );
    expect(state.entries['call-1']).toMatchObject({
      state: 'completed',
      endedAt: Date.parse('2026-07-29T00:00:12.000Z'),
    });
    // A completed card is final: a later unresolved does not reopen it.
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'unresolved',
      }),
    );
    expect(state.entries['call-1'].state).toBe('completed');
  });

  test('tool.completed(unresolved) closes the card as unresolved', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'unresolved',
        createdAt: '2026-07-29T00:00:09.000Z',
      }),
    );
    expect(state.entries['call-1']).toMatchObject({
      state: 'unresolved',
      endedAt: Date.parse('2026-07-29T00:00:09.000Z'),
    });
  });

  test('tool.completed(error) closes the card as failed', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'error',
      }),
    );
    expect(state.entries['call-1'].state).toBe('failed');
  });

  test('turn-terminal safety net closes an orphaned running tool card as stopped', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    // No tool.completed ever arrives — the turn just ends.
    state = ingestBackgroundTaskEvent(
      state,
      event('turn.completed', { turnId: 't1' }),
    );
    expect(state.entries['call-1'].state).toBe('stopped');
  });

  test.each(['turn.completed', 'turn.aborted', 'session.exited'])(
    '%s closes orphaned tool cards on that thread',
    (method) => {
      let state = ingestBackgroundTaskEvent(
        createEmptyBackgroundTasksState(),
        event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
      );
      state = ingestBackgroundTaskEvent(state, event(method));
      expect(state.entries['call-1'].state).toBe('stopped');
    },
  );

  test('the safety net never reopens an already-finished card (no-op)', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        toolCallId: 'call-1',
        toolName: 'bash',
        status: 'success',
      }),
    );
    const afterCompletion = state;
    state = ingestBackgroundTaskEvent(
      state,
      event('turn.completed', { turnId: 't1' }),
    );
    expect(state).toBe(afterCompletion);
    expect(state.entries['call-1'].state).toBe('completed');
  });

  test('content.text-delta and content.reasoning-delta are no-ops (identical reference)', () => {
    const initial = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    const afterText = ingestBackgroundTaskEvent(
      initial,
      event('content.text-delta', { itemId: 'i1', delta: 'hi' }),
    );
    expect(afterText).toBe(initial);
    const afterReasoning = ingestBackgroundTaskEvent(
      initial,
      event('content.reasoning-delta', { itemId: 'i1', delta: 'hi' }),
    );
    expect(afterReasoning).toBe(initial);
  });
});

describe('ingestBackgroundTaskEvent — delegate/agent cards', () => {
  function bindEvent(overrides: Record<string, unknown> = {}) {
    return event('session.started', {
      threadId: 'task:delegate-1',
      sessionId: 'task:delegate-1',
      metadata: { taskId: 'task:delegate-1', parentTaskId: 'chat-1' },
      ...overrides,
    });
  }

  test('session.started with taskId===threadId + parentTaskId binds and opens the card', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      bindEvent(),
    );
    expect(state.delegateParents['task:delegate-1']).toBe('chat-1');
    expect(state.entries['task:delegate-1']).toMatchObject({
      kind: 'agent',
      source: 'delegate-session',
      chatThreadId: 'chat-1',
      delegateThreadId: 'task:delegate-1',
      stop: { kind: 'delegate-interrupt' },
      state: 'running',
    });
  });

  test('a bind event missing parentTaskId is a no-op (identical reference)', () => {
    const initial = createEmptyBackgroundTasksState();
    const state = ingestBackgroundTaskEvent(
      initial,
      event('session.started', {
        threadId: 'task:delegate-1',
        sessionId: 'task:delegate-1',
        metadata: { taskId: 'task:delegate-1' },
      }),
    );
    expect(state).toBe(initial);
  });

  test('turn.started on the delegate thread refines the title from the prompt', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      bindEvent(),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('turn.started', {
        threadId: 'task:delegate-1',
        turnId: 'turn-1',
        prompt: 'Fix the failing test\nmore context here',
      }),
    );
    expect(state.entries['task:delegate-1'].title).toBe('Fix the failing test');
  });

  test('a named delegation keeps its title when a follow-up turn starts', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('session.started', {
        threadId: 'task:delegate-1',
        metadata: {
          taskId: 'task:delegate-1',
          parentTaskId: 'chat-1',
          delegationTitle: 'Review the migration',
        },
      }),
    );
    for (const prompt of ['First question', 'Follow-up question']) {
      state = ingestBackgroundTaskEvent(
        state,
        event('turn.started', { threadId: 'task:delegate-1', prompt }),
      );
      expect(state.entries['task:delegate-1'].title).toBe(
        'Review the migration',
      );
    }
  });

  test.each([
    ['turn.completed', 'completed'],
    ['turn.aborted', 'stopped'],
    ['session.exited', 'stopped'],
    ['runtime.error', 'failed'],
  ] as const)('%s closes the delegate card as %s', (method, outcome) => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      bindEvent(),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event(method, { threadId: 'task:delegate-1' }),
    );
    expect(state.entries['task:delegate-1'].state).toBe(outcome);
  });

  test('a new turn reopens a finished resumable delegate card', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      bindEvent(),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('turn.completed', { threadId: 'task:delegate-1' }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('turn.started', {
        threadId: 'task:delegate-1',
        prompt: 'Continue the investigation',
        createdAt: '2026-07-29T00:02:00.000Z',
      }),
    );

    expect(state.entries['task:delegate-1']).toMatchObject({
      state: 'running',
      title: 'Continue the investigation',
      startedAt: Date.parse('2026-07-29T00:02:00.000Z'),
      stop: { kind: 'delegate-interrupt' },
    });
    expect(state.entries['task:delegate-1'].endedAt).toBeUndefined();
  });

  test('closing an unbound thread is a no-op (identical reference)', () => {
    const initial = createEmptyBackgroundTasksState();
    const state = ingestBackgroundTaskEvent(
      initial,
      event('turn.completed', { threadId: 'some-other-thread' }),
    );
    expect(state).toBe(initial);
  });

  test('a delegate card never binds to its own thread as chat (taskId must equal threadId)', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('session.started', {
        threadId: 'task:delegate-1',
        sessionId: 'task:delegate-1',
        // taskId points elsewhere — this is not this session's own bind.
        metadata: { taskId: 'task:other', parentTaskId: 'chat-1' },
      }),
    );
    expect(state.entries['task:delegate-1']).toBeUndefined();
    expect(state.delegateParents['task:delegate-1']).toBeUndefined();
  });
});

describe('bounded Finished list (drop-oldest per chat)', () => {
  test('a chat is capped at 50 finished entries, dropping the oldest first', () => {
    let state = createEmptyBackgroundTasksState();
    for (let i = 0; i < 55; i++) {
      state = ingestBackgroundTaskEvent(
        state,
        event('tool.started', { toolCallId: `call-${i}`, toolName: 'bash' }),
      );
      state = ingestBackgroundTaskEvent(
        state,
        event('tool.completed', {
          toolCallId: `call-${i}`,
          toolName: 'bash',
          status: 'success',
          createdAt: new Date(2026, 0, 1, 0, 0, i).toISOString(),
        }),
      );
    }
    const finishedIds = Object.values(state.entries)
      .filter((entry) => entry.chatThreadId === 'chat-1')
      .map((entry) => entry.id);
    expect(finishedIds).toHaveLength(50);
    expect(finishedIds).not.toContain('call-0');
    expect(finishedIds).not.toContain('call-4');
    expect(finishedIds).toContain('call-5');
    expect(finishedIds).toContain('call-54');
  });

  test('finished lists are scoped per chat — one chat filling up does not evict another', () => {
    let state = createEmptyBackgroundTasksState();
    for (let i = 0; i < 55; i++) {
      state = ingestBackgroundTaskEvent(
        state,
        event('tool.started', {
          threadId: 'chat-1',
          toolCallId: `call-${i}`,
          toolName: 'bash',
        }),
      );
      state = ingestBackgroundTaskEvent(
        state,
        event('tool.completed', {
          threadId: 'chat-1',
          toolCallId: `call-${i}`,
          toolName: 'bash',
          status: 'success',
        }),
      );
    }
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.started', {
        threadId: 'chat-2',
        toolCallId: 'other-call',
        toolName: 'bash',
      }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.completed', {
        threadId: 'chat-2',
        toolCallId: 'other-call',
        toolName: 'bash',
        status: 'success',
      }),
    );
    expect(state.entries['other-call']).toBeDefined();
  });
});

test('a live delegate reopens in its parent chat after 50 finished Bash cards evict its finished card', () => {
  const store = new BackgroundTasksStore();
  const at = (seconds: number) =>
    new Date(
      Date.parse('2026-07-29T00:00:00.000Z') + seconds * 1000,
    ).toISOString();
  store.ingest({
    provider: 'claude',
    eventId: 'delegate-bound',
    method: 'session.started',
    threadId: 'delegate',
    sessionId: 'delegate',
    createdAt: at(0),
    metadata: { taskId: 'delegate', parentTaskId: 'chat-1' },
  });
  store.ingest({
    provider: 'claude',
    eventId: 'delegate-finished',
    method: 'turn.completed',
    threadId: 'delegate',
    turnId: 'first',
    createdAt: at(1),
  });
  for (let i = 0; i < 50; i += 1) {
    const toolCallId = `bash-${i}`;
    const itemId = `item-${i}`;
    store.ingest({
      provider: 'claude',
      eventId: `started-${i}`,
      method: 'tool.started',
      threadId: 'chat-1',
      turnId: 'parent-turn',
      itemId,
      toolCallId,
      toolName: 'Bash',
      arguments: { command: 'true' },
      createdAt: at(2 + i * 2),
    });
    store.ingest({
      provider: 'claude',
      eventId: `finished-${i}`,
      method: 'tool.completed',
      threadId: 'chat-1',
      turnId: 'parent-turn',
      itemId,
      toolCallId,
      toolName: 'Bash',
      status: 'success',
      createdAt: at(3 + i * 2),
    });
  }
  expect(Object.keys(store.getSnapshot().entries)).toHaveLength(50);
  expect(store.getSnapshot().entries.delegate).toBeUndefined();
  store.ingest({
    provider: 'claude',
    eventId: 'delegate-follow-up',
    method: 'turn.started',
    threadId: 'delegate',
    turnId: 'follow-up',
    prompt: 'Continue the review',
    createdAt: at(200),
  });
  expect(
    selectChatBackgroundTasks(store.getSnapshot(), 'chat-1', []).running,
  ).toEqual([
    expect.objectContaining({
      id: 'delegate',
      chatThreadId: 'chat-1',
      delegateThreadId: 'delegate',
      state: 'running',
      title: 'Continue the review',
      stop: { kind: 'delegate-interrupt' },
    }),
  ]);
  expect(
    selectChatBackgroundTasks(store.getSnapshot(), 'chat-2', []).running,
  ).toEqual([]);
});

test('an idle legacy delegate remains addressable for a later turn without another binding snapshot', () => {
  const store = new BackgroundTasksStore();
  store.reconcileSnapshot({
    sessions: [
      {
        provider: 'claude',
        threadId: 'old-delegate',
        status: 'idle',
        hasActiveTurn: false,
        createdAt: '2026-07-29T00:00:00.000Z',
        delegation: { taskId: 'old-delegate', parentTaskId: 'chat-1' },
      },
    ],
  });
  expect(store.getSnapshot()).toEqual({
    entries: {},
    delegateParents: { 'old-delegate': 'chat-1' },
  });
  store.reconcileSnapshot({ sessions: [] });
  store.ingest({
    provider: 'claude',
    eventId: 'idle-follow-up',
    method: 'turn.started',
    threadId: 'old-delegate',
    turnId: 'follow-up',
    prompt: 'Late turn',
    createdAt: '2026-07-29T00:00:05.000Z',
  });
  expect(
    selectChatBackgroundTasks(store.getSnapshot(), 'chat-1', []).running,
  ).toEqual([
    expect.objectContaining({
      id: 'old-delegate',
      state: 'running',
      stop: { kind: 'delegate-interrupt' },
    }),
  ]);
});

describe('reconcileBackgroundTasksSnapshot', () => {
  function payload(
    sessions: OrchestrationSnapshotPayload['sessions'],
  ): OrchestrationSnapshotPayload {
    return { sessions };
  }

  test('seeds a running delegate card the client never saw live', () => {
    const state = reconcileBackgroundTasksSnapshot(
      createEmptyBackgroundTasksState(),
      payload([
        {
          provider: 'claude',
          threadId: 'task:delegate-1',
          status: 'running',
          hasActiveTurn: true,
          createdAt: '2026-07-29T00:00:00.000Z',
          delegation: { taskId: 'task:delegate-1', parentTaskId: 'chat-1' },
        },
      ]),
    );
    expect(state.entries['task:delegate-1']).toMatchObject({
      kind: 'agent',
      source: 'delegate-session',
      stop: { kind: 'delegate-interrupt' },
      chatThreadId: 'chat-1',
      state: 'running',
    });
    expect(state.delegateParents['task:delegate-1']).toBe('chat-1');
  });

  test('does not seed a finished card for a delegate never seen live (nothing to backfill)', () => {
    const state = reconcileBackgroundTasksSnapshot(
      createEmptyBackgroundTasksState(),
      payload([
        {
          provider: 'claude',
          threadId: 'task:delegate-1',
          status: 'idle',
          hasActiveTurn: false,
          delegation: { taskId: 'task:delegate-1', parentTaskId: 'chat-1' },
        },
      ]),
    );
    expect(state.entries['task:delegate-1']).toBeUndefined();
  });

  test('seeds a finished delegate from a current server child-work outcome', () => {
    const state = reconcileBackgroundTasksSnapshot(
      createEmptyBackgroundTasksState(),
      payload([
        {
          provider: 'claude',
          threadId: 'task:delegate-finished',
          status: 'ready',
          hasActiveTurn: false,
          createdAt: '2026-09-24T00:00:00.000Z',
          lastEventAt: '2026-09-24T00:00:03.000Z',
          displayTitle: 'Explore files',
          delegation: {
            taskId: 'task:delegate-finished',
            parentTaskId: 'chat-1',
          },
          childWork: {
            asChild: {
              producer: 'station-delegate',
              reporterThreadId: 'task:delegate-finished',
              childId: 'task:delegate-finished',
              status: 'completed',
              parent: { taskId: 'chat-1' },
              startedAt: '2026-09-24T00:00:00.000Z',
              endedAt: '2026-09-24T00:00:03.000Z',
              controls: { stop: 'delegate-interrupt' },
            },
          },
        },
      ]),
    );
    expect(state.entries['task:delegate-finished']).toMatchObject({
      title: 'Explore files',
      state: 'completed',
      startedAt: Date.parse('2026-09-24T00:00:00.000Z'),
      endedAt: Date.parse('2026-09-24T00:00:03.000Z'),
      chatThreadId: 'chat-1',
    });
  });

  // #2530 review 2 round 2: an older server's bare `delegation` row (no
  // `childWork.asChild`) carries no terminal lifecycle fact either — nothing
  // says a stop was requested, only that the turn is no longer open. That is
  // 'unresolved', not 'stopped'; 'stopped' would claim a stop nothing
  // derived. See the matching current-server case below, which must land on
  // the same honest state for the same "no terminal fact" situation.
  test('hasActiveTurn === false demotes a client-tracked running delegate to unresolved (legacy fallback, no childWork)', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('session.started', {
        threadId: 'task:delegate-1',
        sessionId: 'task:delegate-1',
        metadata: { taskId: 'task:delegate-1', parentTaskId: 'chat-1' },
      }),
    );
    state = reconcileBackgroundTasksSnapshot(
      state,
      payload([
        {
          provider: 'claude',
          threadId: 'task:delegate-1',
          status: 'idle',
          hasActiveTurn: false,
          lastEventAt: '2026-07-29T00:05:00.000Z',
          delegation: { taskId: 'task:delegate-1', parentTaskId: 'chat-1' },
        },
      ]),
    );
    expect(state.entries['task:delegate-1']).toMatchObject({
      state: 'unresolved',
      endedAt: Date.parse('2026-07-29T00:05:00.000Z'),
    });
  });

  test('a current server childWork.asChild demoting to its own unresolved status also reads unresolved, not stopped', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('session.started', {
        threadId: 'task:delegate-2',
        sessionId: 'task:delegate-2',
        metadata: { taskId: 'task:delegate-2', parentTaskId: 'chat-1' },
      }),
    );
    state = reconcileBackgroundTasksSnapshot(
      state,
      payload([
        {
          provider: 'claude',
          threadId: 'task:delegate-2',
          status: 'idle',
          hasActiveTurn: false,
          lastEventAt: '2026-07-29T00:05:00.000Z',
          delegation: { taskId: 'task:delegate-2', parentTaskId: 'chat-1' },
          childWork: {
            asChild: {
              producer: 'station-delegate',
              reporterThreadId: 'task:delegate-2',
              childId: 'task:delegate-2',
              status: 'unresolved',
              parent: { taskId: 'chat-1' },
              controls: { stop: 'delegate-interrupt' },
            },
          },
        },
      ]),
    );
    expect(state.entries['task:delegate-2']).toMatchObject({
      state: 'unresolved',
      endedAt: Date.parse('2026-07-29T00:05:00.000Z'),
    });
  });

  test('a current server childWork.asChild still reports a genuine richer terminal status (cancelled)', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('session.started', {
        threadId: 'task:delegate-3',
        sessionId: 'task:delegate-3',
        metadata: { taskId: 'task:delegate-3', parentTaskId: 'chat-1' },
      }),
    );
    state = reconcileBackgroundTasksSnapshot(
      state,
      payload([
        {
          provider: 'claude',
          threadId: 'task:delegate-3',
          status: 'idle',
          hasActiveTurn: false,
          lastEventAt: '2026-07-29T00:05:00.000Z',
          delegation: { taskId: 'task:delegate-3', parentTaskId: 'chat-1' },
          childWork: {
            asChild: {
              producer: 'station-delegate',
              reporterThreadId: 'task:delegate-3',
              childId: 'task:delegate-3',
              status: 'cancelled',
              parent: { taskId: 'chat-1' },
              controls: { stop: 'delegate-interrupt' },
            },
          },
        },
      ]),
    );
    expect(state.entries['task:delegate-3']).toMatchObject({
      state: 'stopped',
      endedAt: Date.parse('2026-07-29T00:05:00.000Z'),
    });
  });

  // The dock's chip reads this entry: a delegate whose latest reply stopped at
  // the output limit keeps the fact, on a card seeded finished and on one the
  // client saw running and the snapshot then settles.
  test('a delegate whose latest reply was cut off carries cutOff on its card, seeded or settled by a snapshot', () => {
    const session = (threadId: string, cutOff: boolean) => ({
      provider: 'claude',
      threadId,
      status: 'ready',
      hasActiveTurn: false,
      createdAt: '2026-09-24T00:00:00.000Z',
      lastEventAt: '2026-09-24T00:00:03.000Z',
      displayTitle: 'Explore files',
      delegation: { taskId: threadId, parentTaskId: 'chat-1' },
      childWork: {
        asChild: {
          producer: 'station-delegate' as const,
          reporterThreadId: threadId,
          childId: threadId,
          status: 'completed' as const,
          ...(cutOff ? { cutOff: true as const } : {}),
          parent: { taskId: 'chat-1' },
          startedAt: '2026-09-24T00:00:00.000Z',
          endedAt: '2026-09-24T00:00:03.000Z',
          controls: { stop: 'delegate-interrupt' as const },
        },
      },
    });
    const seeded = reconcileBackgroundTasksSnapshot(
      createEmptyBackgroundTasksState(),
      payload([session('task:cut', true), session('task:whole', false)]),
    );
    expect(seeded.entries['task:cut']).toMatchObject({
      state: 'completed',
      cutOff: true,
    });
    expect(seeded.entries['task:whole']).not.toHaveProperty('cutOff');

    let live = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('session.started', {
        threadId: 'task:live',
        sessionId: 'task:live',
        metadata: { taskId: 'task:live', parentTaskId: 'chat-1' },
      }),
    );
    live = reconcileBackgroundTasksSnapshot(
      live,
      payload([session('task:live', true)]),
    );
    expect(live.entries['task:live']).toMatchObject({
      state: 'completed',
      cutOff: true,
    });
  });

  // The live order the UI sees: the delegate's own terminal event reaches the
  // store first and closes its card, and the summary arrives after. The card
  // must read the cut-off from the terminal event (or the summary), and a
  // later whole reply must not inherit it.
  describe('a delegate card across its live terminal event, summary and reopen', () => {
    const THREAD = 'task:live-delegate';
    const opened = () =>
      ingestBackgroundTaskEvent(
        createEmptyBackgroundTasksState(),
        event('session.started', {
          threadId: THREAD,
          sessionId: THREAD,
          metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
        }),
      );
    const summary = (cutOff: boolean) =>
      payload([
        {
          provider: 'claude',
          threadId: THREAD,
          status: 'ready',
          hasActiveTurn: false,
          lastEventAt: '2026-07-29T00:05:00.000Z',
          delegation: { taskId: THREAD, parentTaskId: 'chat-1' },
          childWork: {
            asChild: {
              producer: 'station-delegate' as const,
              reporterThreadId: THREAD,
              childId: THREAD,
              status: 'completed' as const,
              ...(cutOff ? { cutOff: true as const } : {}),
              parent: { taskId: 'chat-1' },
              controls: { stop: 'delegate-interrupt' as const },
            },
          },
        },
      ]);

    test('the terminal event that stopped at the output limit closes the card as cut off, and the summary keeps it', () => {
      let state = ingestBackgroundTaskEvent(
        opened(),
        event('turn.completed', {
          threadId: THREAD,
          turnId: 't1',
          finishReason: 'max-tokens',
        }),
      );
      expect(state.entries[THREAD]).toMatchObject({
        state: 'completed',
        cutOff: true,
      });
      state = reconcileBackgroundTasksSnapshot(state, summary(true));
      expect(state.entries[THREAD]).toMatchObject({
        state: 'completed',
        cutOff: true,
      });
    });

    test('a terminal event with an ordinary finish leaves the card whole, and an authoritative summary corrects it either way', () => {
      let state = ingestBackgroundTaskEvent(
        opened(),
        event('turn.completed', {
          threadId: THREAD,
          turnId: 't1',
          finishReason: 'stop',
        }),
      );
      expect(state.entries[THREAD]).not.toHaveProperty('cutOff');
      // The summary says the reply was cut off after all: it wins.
      state = reconcileBackgroundTasksSnapshot(state, summary(true));
      expect(state.entries[THREAD]).toMatchObject({ cutOff: true });
      // And the reverse: a later summary that says whole clears it.
      state = reconcileBackgroundTasksSnapshot(state, summary(false));
      expect(state.entries[THREAD]).not.toHaveProperty('cutOff');
    });

    test('a later turn that finishes whole does not inherit the earlier cut-off, by event or by snapshot reopen', () => {
      let state = ingestBackgroundTaskEvent(
        opened(),
        event('turn.completed', {
          threadId: THREAD,
          turnId: 't1',
          finishReason: 'max-tokens',
        }),
      );
      state = ingestBackgroundTaskEvent(
        state,
        event('turn.started', { threadId: THREAD, turnId: 't2', prompt: 'go' }),
      );
      expect(state.entries[THREAD]).toMatchObject({ state: 'running' });
      expect(state.entries[THREAD]).not.toHaveProperty('cutOff');
      state = ingestBackgroundTaskEvent(
        state,
        event('turn.completed', {
          threadId: THREAD,
          turnId: 't2',
          finishReason: 'stop',
        }),
      );
      expect(state.entries[THREAD]).toMatchObject({ state: 'completed' });
      expect(state.entries[THREAD]).not.toHaveProperty('cutOff');

      // The snapshot reopen path: a settled cut-off card the summary says is
      // running again.
      let reopened = ingestBackgroundTaskEvent(
        opened(),
        event('turn.completed', {
          threadId: THREAD,
          turnId: 't1',
          finishReason: 'max-tokens',
        }),
      );
      reopened = reconcileBackgroundTasksSnapshot(
        reopened,
        payload([
          {
            provider: 'claude',
            threadId: THREAD,
            status: 'running',
            hasActiveTurn: true,
            createdAt: '2026-07-29T00:06:00.000Z',
            delegation: { taskId: THREAD, parentTaskId: 'chat-1' },
          },
        ]),
      );
      expect(reopened.entries[THREAD]).toMatchObject({ state: 'running' });
      expect(reopened.entries[THREAD]).not.toHaveProperty('cutOff');
    });

    test.each([
      ['a stop (turn.aborted)', 'turn.aborted', 'stopped'],
      ['a failure (runtime.error)', 'runtime.error', 'failed'],
    ])(
      '%s after a cut-off reply never reads as cut off',
      (_name, method, state) => {
        const cut = ingestBackgroundTaskEvent(
          opened(),
          event('turn.completed', {
            threadId: THREAD,
            turnId: 't1',
            finishReason: 'max-tokens',
          }),
        );
        expect(cut.entries[THREAD]).toMatchObject({ cutOff: true });
        // A cut-off card the engine then fails or is stopped on: it reopens as a
        // new turn first, as the live order goes.
        const reopened = ingestBackgroundTaskEvent(
          cut,
          event('turn.started', {
            threadId: THREAD,
            turnId: 't2',
            prompt: 'go',
          }),
        );
        const ended = ingestBackgroundTaskEvent(
          reopened,
          event(method, { threadId: THREAD, turnId: 't2' }),
        );
        expect(ended.entries[THREAD]).toMatchObject({ state });
        expect(ended.entries[THREAD]).not.toHaveProperty('cutOff');
        // And a terminal event straight onto a fresh running card, with no
        // earlier cut-off reply to clear.
        const direct = ingestBackgroundTaskEvent(
          opened(),
          event(method, { threadId: THREAD, turnId: 't1' }),
        );
        expect(direct.entries[THREAD]).toMatchObject({ state });
        expect(direct.entries[THREAD]).not.toHaveProperty('cutOff');
      },
    );

    // A host from before the nested flag reports the cut-off only as the
    // summary's own `lastTurnCutOff`; its `asChild` carries none.
    describe('a host from before the nested cut-off flag', () => {
      const olderSummary = (lastTurnCutOff: boolean) => {
        const [row] = summary(false).sessions;
        return payload([
          {
            ...row!,
            ...(lastTurnCutOff
              ? { lastTurnCutOff: 'max-tokens' as const }
              : {}),
          },
        ]);
      };

      test('its summary keeps a live cut-off, seeds one, and settles a running card with it', () => {
        const live = ingestBackgroundTaskEvent(
          opened(),
          event('turn.completed', {
            threadId: THREAD,
            turnId: 't1',
            finishReason: 'max-tokens',
          }),
        );
        const kept = reconcileBackgroundTasksSnapshot(live, olderSummary(true));
        expect(kept.entries[THREAD]).toMatchObject({
          state: 'completed',
          cutOff: true,
        });
        const seeded = reconcileBackgroundTasksSnapshot(
          createEmptyBackgroundTasksState(),
          olderSummary(true),
        );
        expect(seeded.entries[THREAD]).toMatchObject({
          state: 'completed',
          cutOff: true,
        });
        const settled = reconcileBackgroundTasksSnapshot(
          opened(),
          olderSummary(true),
        );
        expect(settled.entries[THREAD]).toMatchObject({
          state: 'completed',
          cutOff: true,
        });
      });

      test('its ordinary completed summary still clears a prior flag', () => {
        const live = ingestBackgroundTaskEvent(
          opened(),
          event('turn.completed', {
            threadId: THREAD,
            turnId: 't1',
            finishReason: 'max-tokens',
          }),
        );
        const cleared = reconcileBackgroundTasksSnapshot(
          live,
          olderSummary(false),
        );
        expect(cleared.entries[THREAD]).toMatchObject({ state: 'completed' });
        expect(cleared.entries[THREAD]).not.toHaveProperty('cutOff');
      });
    });

    // A stop or failure that happened while the stream was down: the
    // replacement snapshot is the first thing that says so.
    describe('a later terminal outcome missed during a disconnect', () => {
      const endedSummary = (
        status: 'cancelled' | 'failed' | 'unresolved',
        endedAt: string | undefined,
      ) =>
        payload([
          {
            provider: 'claude',
            threadId: THREAD,
            status: 'ready',
            hasActiveTurn: false,
            lastEventAt: '2026-07-29T00:09:00.000Z',
            delegation: { taskId: THREAD, parentTaskId: 'chat-1' },
            childWork: {
              asChild: {
                producer: 'station-delegate' as const,
                reporterThreadId: THREAD,
                childId: THREAD,
                status,
                ...(endedAt ? { endedAt } : {}),
                parent: { taskId: 'chat-1' },
                controls: { stop: 'delegate-interrupt' as const },
              },
            },
          },
        ]);
      const cutOffCard = () =>
        ingestBackgroundTaskEvent(
          opened(),
          event('turn.completed', {
            threadId: THREAD,
            turnId: 't1',
            finishReason: 'max-tokens',
            createdAt: '2026-07-29T00:05:00.000Z',
          }),
        );

      test.each([
        ['cancelled', 'stopped'],
        ['failed', 'failed'],
      ] as const)(
        'a newer %s snapshot replaces the completed cut-off card, at its recorded time',
        (status, state) => {
          const next = reconcileBackgroundTasksSnapshot(
            cutOffCard(),
            endedSummary(status, '2026-07-29T00:08:00.000Z'),
          );
          expect(next.entries[THREAD]).toMatchObject({
            state,
            endedAt: Date.parse('2026-07-29T00:08:00.000Z'),
          });
          expect(next.entries[THREAD]).not.toHaveProperty('cutOff');
        },
      );

      test('an older, undated or unresolved snapshot leaves the card as it was', () => {
        for (const summaryPayload of [
          endedSummary('cancelled', '2026-07-29T00:01:00.000Z'),
          endedSummary('cancelled', undefined),
          endedSummary('unresolved', '2026-07-29T00:08:00.000Z'),
        ]) {
          const next = reconcileBackgroundTasksSnapshot(
            cutOffCard(),
            summaryPayload,
          );
          expect(next.entries[THREAD]).toMatchObject({
            state: 'completed',
            cutOff: true,
          });
        }
      });
    });
  });

  // One rule for a delegate card and a terminal fact (see
  // `reconcileDelegateTerminal`). The table is prior card state x incoming
  // fact x time order; the expected label is read off the rule, not the code:
  //   running card              -> takes any definitive fact, whatever its time
  //   terminal card (end T)     -> a snapshot fact strictly newer than T
  //                                replaces status, end and flag; an older one
  //                                is rejected; an equal one confirms the card
  //                                (the live mapping already agrees) and may
  //                                add a cut-off but never clear one
  //   undated completed fact    -> may only correct a completed card's flag
  //   deferred retriable error  -> never settles a card
  //   cancelled completion      -> a live stop: settles a running card only
  describe('delegate card x terminal fact x time order', () => {
    const THREAD = 'task:table-delegate';
    const END = '2026-07-29T00:05:00.000Z';
    const TIMES = {
      older: '2026-07-29T00:01:00.000Z',
      equal: END,
      newer: '2026-07-29T00:08:00.000Z',
      undated: undefined,
    } as const;
    type Order = keyof typeof TIMES;
    const ORDERS: Order[] = ['older', 'equal', 'newer', 'undated'];

    const label = (card: { state: string; cutOff?: true }) =>
      card.state === 'completed'
        ? card.cutOff
          ? 'Cut off'
          : 'Run finished'
        : card.state === 'failed'
          ? 'Failed'
          : card.state === 'stopped'
            ? 'Stopped'
            : card.state === 'running'
              ? 'Running'
              : // An unexpected state must show as itself, never as Running.
                `unexpected state: ${card.state}`;

    const opened = () =>
      ingestBackgroundTaskEvent(
        createEmptyBackgroundTasksState(),
        event('session.started', {
          threadId: THREAD,
          sessionId: THREAD,
          metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
        }),
      );
    const live = (
      state: ReturnType<typeof opened>,
      method: string,
      fields: Record<string, unknown> = {},
      createdAt = END,
    ) =>
      ingestBackgroundTaskEvent(
        state,
        event(method, { threadId: THREAD, turnId: 't1', createdAt, ...fields }),
      );
    // Every prior card waits on turn t1 (what `live` stamps by default), so
    // each table row runs under the identity rule: the event is for the turn
    // the card waits on.
    const started = () => live(opened(), 'turn.started', { prompt: 'go' });
    const PRIORS: Record<string, () => ReturnType<typeof opened>> = {
      running: started,
      completed: () =>
        live(started(), 'turn.completed', { finishReason: 'stop' }),
      'completed cut off': () =>
        live(started(), 'turn.completed', { finishReason: 'max-tokens' }),
      failed: () => live(started(), 'runtime.error', { message: 'boom' }),
      stopped: () => live(started(), 'turn.aborted'),
    };
    const summaryFor = (
      status: 'completed' | 'cancelled' | 'failed',
      cutOff: boolean,
      endedAt: string | undefined,
    ) =>
      payload([
        {
          provider: 'claude',
          threadId: THREAD,
          status: 'ready',
          hasActiveTurn: false,
          lastEventAt: '2026-07-29T00:09:00.000Z',
          delegation: { taskId: THREAD, parentTaskId: 'chat-1' },
          childWork: {
            asChild: {
              producer: 'station-delegate' as const,
              reporterThreadId: THREAD,
              childId: THREAD,
              status,
              ...(cutOff ? { cutOff: true as const } : {}),
              ...(endedAt ? { endedAt } : {}),
              parent: { taskId: 'chat-1' },
              controls: { stop: 'delegate-interrupt' as const },
            },
          },
        },
      ]);
    const FACTS = {
      'completed whole': ['completed', false, 'Run finished'],
      'completed cut off': ['completed', true, 'Cut off'],
      stopped: ['cancelled', false, 'Stopped'],
      failed: ['failed', false, 'Failed'],
    } as const;

    const snapshotCases = Object.keys(PRIORS).flatMap((prior) =>
      Object.keys(FACTS).flatMap((fact) =>
        ORDERS.map((order) => [prior, fact, order] as const),
      ),
    );
    test.each(snapshotCases)(
      '%s card + %s snapshot, %s',
      (prior, fact, order) => {
        const [status, cutOff, factLabel] = FACTS[fact as keyof typeof FACTS];
        const before = PRIORS[prior]!();
        const priorLabel = label(before.entries[THREAD]!);
        const after = reconcileBackgroundTasksSnapshot(
          before,
          summaryFor(status, cutOff, TIMES[order]),
        );
        const card = after.entries[THREAD]!;
        let expected: string;
        if (prior === 'running') expected = factLabel;
        else if (order === 'newer') expected = factLabel;
        else if (
          order === 'undated' &&
          status === 'completed' &&
          (priorLabel === 'Run finished' || priorLabel === 'Cut off')
        )
          expected = factLabel; // the compatible flag correction
        else if (
          order === 'equal' &&
          factLabel === 'Cut off' &&
          priorLabel === 'Run finished'
        )
          expected = factLabel; // an equal-time fact may add a cut-off
        else expected = priorLabel; // ... but never clear one
        expect(label(card)).toBe(expected);
        // The recorded end follows an accepted newer fact and never moves back.
        if (prior !== 'running' && order === 'newer')
          expect(card.endedAt).toBe(Date.parse(TIMES.newer));
        if (prior !== 'running' && (order === 'older' || order === 'equal'))
          expect(card.endedAt).toBe(Date.parse(END));
      },
    );

    const liveCases = Object.keys(PRIORS).flatMap((prior) =>
      (['older', 'equal', 'newer'] as const).flatMap((order) =>
        (
          [
            'deferred retriable error',
            'cancelled completion',
            'completion of another turn',
            'process-level error',
          ] as const
        ).map((fact) => [prior, fact, order] as const),
      ),
    );
    test.each(liveCases)('%s card + live %s, %s', (prior, fact, order) => {
      const before = PRIORS[prior]!();
      const priorLabel = label(before.entries[THREAD]!);
      const after =
        fact === 'deferred retriable error'
          ? live(
              before,
              'runtime.error',
              { provider: 'codex', retriable: true, message: 'retrying' },
              TIMES[order],
            )
          : fact === 'cancelled completion'
            ? live(
                before,
                'turn.completed',
                { finishReason: 'cancelled' },
                TIMES[order],
              )
            : fact === 'completion of another turn'
              ? live(
                  before,
                  'turn.completed',
                  { turnId: 't0', finishReason: 'max-tokens' },
                  TIMES[order],
                )
              : live(
                  before,
                  'runtime.error',
                  { turnId: undefined, message: 'the engine process died' },
                  TIMES[order],
                );
      // The card settles only for its own turn: a cancelled completion stops
      // a running card, a process-level error fails a running one (the
      // process died under it); nothing else changes anything.
      const expected =
        prior === 'running' && fact === 'cancelled completion'
          ? 'Stopped'
          : prior === 'running' && fact === 'process-level error'
            ? 'Failed'
            : priorLabel;
      expect(label(after.entries[THREAD]!)).toBe(expected);
      // The facts that change nothing leave the very same card.
      if (
        fact === 'deferred retriable error' ||
        fact === 'completion of another turn' ||
        (fact === 'process-level error' && prior !== 'running')
      )
        expect(after.entries[THREAD]).toBe(before.entries[THREAD]);
    });

    // A terminal runtime.error still settles a running card as failed; only a
    // deferred retriable one (Codex, will retry) does not.
    test('a terminal runtime.error settles a running card as failed', () => {
      for (const fields of [
        { provider: 'codex', retriable: false },
        { provider: 'claude', retriable: true },
      ])
        expect(
          label(live(opened(), 'runtime.error', fields).entries[THREAD]!),
        ).toBe('Failed');
    });

    // A live terminal event settles a card only for the turn and invocation
    // it waits on (the card opened by turn t2, invocation inv-2).
    describe('live terminal event x identity, on a card waiting on t2/inv-2', () => {
      const waiting = () =>
        live(opened(), 'turn.started', {
          turnId: 't2',
          invocationId: 'inv-2',
          prompt: 'go',
        });
      const EVENTS = {
        'completed whole': [
          'turn.completed',
          { finishReason: 'stop' },
          'completed',
          false,
        ],
        'completed cut off': [
          'turn.completed',
          { finishReason: 'max-tokens' },
          'completed',
          true,
        ],
        aborted: ['turn.aborted', {}, 'stopped', false],
        'attributed error': [
          'runtime.error',
          { message: 'boom' },
          'failed',
          false,
        ],
      } as const;
      const IDENTITIES = {
        'same turn and invocation': [
          { turnId: 't2', invocationId: 'inv-2' },
          true,
        ],
        'another turn': [{ turnId: 't1', invocationId: 'inv-2' }, false],
        'another invocation of the same turn id': [
          { turnId: 't2', invocationId: 'inv-1' },
          false,
        ],
        'no invocation on the event': [{ turnId: 't2' }, false],
      } as const;
      const cases = Object.keys(EVENTS).flatMap((kind) =>
        Object.keys(IDENTITIES).map((who) => [kind, who] as const),
      );
      test.each(cases)('%s from %s', (kind, who) => {
        const [method, fields, state, cutOff] =
          EVENTS[kind as keyof typeof EVENTS];
        const [identity, settles] = IDENTITIES[who as keyof typeof IDENTITIES];
        const before = waiting();
        const after = live(before, method, { ...fields, ...identity });
        if (settles) {
          expect(after.entries[THREAD]).toMatchObject({ state });
          expect(after.entries[THREAD]?.cutOff === true).toBe(cutOff);
        } else {
          // Not this turn's: the very same card, still running.
          expect(after.entries[THREAD]).toBe(before.entries[THREAD]);
          expect(after.entries[THREAD]?.state).toBe('running');
        }
      });

      test('a steer with no invocation keeps the invocation the card waits on, and a process exit still stops it', () => {
        let state = live(waiting(), 'turn.started', {
          turnId: 't2',
          inputKind: 'steer',
          prompt: 'steer',
        });
        expect(state.entries[THREAD]).toMatchObject({
          turnId: 't2',
          invocationId: 'inv-2',
        });
        const late = live(state, 'turn.completed', {
          turnId: 't2',
          invocationId: 'inv-1',
          finishReason: 'max-tokens',
        });
        expect(late.entries[THREAD]?.state).toBe('running');
        state = ingestBackgroundTaskEvent(
          state,
          event('session.exited', { threadId: THREAD, createdAt: END }),
        );
        expect(state.entries[THREAD]?.state).toBe('stopped');
      });
    });

    // The summary now names the terminal fact's turn and the running turn
    // (`lastTurnTerminalTurnId`, `activeTurnId`). With identity present it
    // orders, never a timestamp; without it (an older host) time is the
    // fallback, as the table above covers.
    describe('a summary that carries turn identity', () => {
      const identified = (
        status: 'completed' | 'cancelled' | 'failed',
        cutOff: boolean,
        endedAt: string | undefined,
        turnId: string,
        invocationId?: string,
      ) => {
        const base = summaryFor(status, cutOff, endedAt);
        return payload([
          {
            ...base.sessions[0]!,
            lastTurnTerminalTurnId: turnId,
            ...(invocationId
              ? { lastTurnTerminalInvocationId: invocationId }
              : {}),
          },
        ]);
      };
      const runningWith = (turnId: string, invocationId?: string) =>
        payload([
          {
            provider: 'claude',
            threadId: THREAD,
            status: 'running',
            hasActiveTurn: true,
            createdAt: '2026-07-29T00:06:00.000Z',
            delegation: { taskId: THREAD, parentTaskId: 'chat-1' },
            activeTurnId: turnId,
            ...(invocationId ? { activeInvocationId: invocationId } : {}),
          },
        ]);
      const cutOffA = () =>
        live(
          live(opened(), 'turn.started', {
            turnId: 'a',
            invocationId: 'inv-a',
            prompt: 'go',
          }),
          'turn.completed',
          {
            turnId: 'a',
            invocationId: 'inv-a',
            finishReason: 'max-tokens',
          },
          '2026-07-29T00:10:00.000Z',
        );

      // Re-check 6, counterexample 1: a host clock that stepped backward
      // stamps B's whole reply no later than A's cut-off. Identity says B is
      // the later turn.
      test.each([
        ['earlier', '2026-07-29T00:08:00.000Z'],
        ['equal', '2026-07-29T00:10:00.000Z'],
      ])(
        'a later turn’s whole reply at an %s end time replaces the previous turn’s Cut off',
        (_name, endedAt) => {
          const before = cutOffA();
          expect(label(before.entries[THREAD]!)).toBe('Cut off');
          const after = reconcileBackgroundTasksSnapshot(
            before,
            identified('completed', false, endedAt, 'b', 'inv-b'),
          );
          expect(label(after.entries[THREAD]!)).toBe('Run finished');
          expect(after.entries[THREAD]).toMatchObject({
            turnId: 'b',
            invocationId: 'inv-b',
            endedAt: Date.parse(endedAt),
          });
        },
      );

      // Re-check 6, counterexample 2: the snapshot is taken while B runs. The
      // card reopens waiting on B, so B's live completion settles it.
      test('a snapshot taken during the next turn reopens the card waiting on that turn, so its live completion settles it', () => {
        let state = reconcileBackgroundTasksSnapshot(
          cutOffA(),
          runningWith('b', 'inv-b'),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'running',
          turnId: 'b',
          invocationId: 'inv-b',
        });
        expect(state.entries[THREAD]).not.toHaveProperty('cutOff');
        // A's delayed completion is still not the card's.
        const stale = live(state, 'turn.completed', {
          turnId: 'a',
          invocationId: 'inv-a',
          finishReason: 'stop',
        });
        expect(stale.entries[THREAD]).toBe(state.entries[THREAD]);
        state = live(
          state,
          'turn.completed',
          { turnId: 'b', invocationId: 'inv-b', finishReason: 'max-tokens' },
          '2026-07-29T00:12:00.000Z',
        );
        expect(label(state.entries[THREAD]!)).toBe('Cut off');
      });

      test('a snapshot without an active identity (an older host) reopens the card with none, so a live completion still settles it', () => {
        const [row] = runningWith('b').sessions;
        const { activeTurnId: _named, ...older } = row!;
        let state = reconcileBackgroundTasksSnapshot(
          cutOffA(),
          payload([older]),
        );
        expect(state.entries[THREAD]).toMatchObject({ state: 'running' });
        expect(state.entries[THREAD]?.turnId).toBeUndefined();
        state = live(
          state,
          'turn.completed',
          { turnId: 'b', finishReason: 'stop' },
          '2026-07-29T00:12:00.000Z',
        );
        expect(label(state.entries[THREAD]!)).toBe('Run finished');
      });

      test('a running card learns the turn the host says is running', () => {
        const waitingOnA = live(opened(), 'turn.started', {
          turnId: 'a',
          prompt: 'go',
        });
        const state = reconcileBackgroundTasksSnapshot(
          waitingOnA,
          runningWith('b'),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'running',
          turnId: 'b',
        });
      });

      test('a same-turn whole summary corrects the card’s cut-off, and a same-turn cut-off summary sets it', () => {
        const cut = cutOffA();
        const whole = reconcileBackgroundTasksSnapshot(
          cut,
          identified('completed', false, undefined, 'a', 'inv-a'),
        );
        expect(label(whole.entries[THREAD]!)).toBe('Run finished');
        const wholeCard = live(
          live(opened(), 'turn.started', { turnId: 'a', prompt: 'go' }),
          'turn.completed',
          { turnId: 'a', finishReason: 'stop' },
        );
        const set = reconcileBackgroundTasksSnapshot(
          wholeCard,
          identified('completed', true, undefined, 'a'),
        );
        expect(label(set.entries[THREAD]!)).toBe('Cut off');
      });

      // Prior card state x incoming fact x identity. The card waits on t1;
      // `t1` is the same turn, `t2` a later one. Time plays no part: the
      // fact is dated EARLIER than the card's end in every row.
      const PRIORS_ID = ['completed', 'completed cut off', 'failed', 'stopped'];
      const FACTS_ID = {
        'completed whole': ['completed', false, 'Run finished'],
        'completed cut off': ['completed', true, 'Cut off'],
        stopped: ['cancelled', false, 'Stopped'],
        failed: ['failed', false, 'Failed'],
      } as const;
      const idCases = PRIORS_ID.flatMap((prior) =>
        Object.keys(FACTS_ID).flatMap((fact) =>
          (['t1', 't2'] as const).map((turn) => [prior, fact, turn] as const),
        ),
      );
      test.each(idCases)(
        '%s card + %s summary for %s, dated before the card’s end',
        (prior, fact, turn) => {
          const [status, cutOff, factLabel] =
            FACTS_ID[fact as keyof typeof FACTS_ID];
          const before = PRIORS[prior]!();
          const after = reconcileBackgroundTasksSnapshot(
            before,
            identified(status, cutOff, '2026-07-29T00:01:00.000Z', turn),
          );
          // The host's account of the same turn corrects the card; a different
          // (later) turn replaces it. Either way the fact's label wins.
          expect(label(after.entries[THREAD]!)).toBe(factLabel);
          expect(after.entries[THREAD]?.turnId).toBe(turn);
        },
      );

      test('a running prior card + a summary naming the terminal turn settles with that identity', () => {
        const after = reconcileBackgroundTasksSnapshot(
          PRIORS.running!(),
          identified('completed', true, '2026-07-29T00:01:00.000Z', 't1'),
        );
        expect(label(after.entries[THREAD]!)).toBe('Cut off');
        expect(after.entries[THREAD]?.turnId).toBe('t1');
      });
    });

    // Identity says "same" or "different", never "earlier" or "later". The
    // host's own order does: a card records the global sequence of the fact it
    // last took (the live frame id, or a summary's sequence), and a fact with
    // a lower one never changes it.
    describe('a summary that carries the host sequence', () => {
      const liveAt = (
        state: ReturnType<typeof opened>,
        method: string,
        sequence: number,
        fields: Record<string, unknown> = {},
        createdAt = END,
      ) => {
        const frame = event(method, {
          threadId: THREAD,
          turnId: 't1',
          createdAt,
          ...fields,
        });
        recordEventPosition(frame, sequence);
        return ingestBackgroundTaskEvent(state, frame);
      };
      const sequenced = (
        status: 'completed' | 'cancelled' | 'failed',
        cutOff: boolean,
        turnId: string,
        sequence: number | undefined,
        endedAt = '2026-07-29T00:01:00.000Z',
      ) => {
        const base = summaryFor(status, cutOff, endedAt);
        return payload([
          {
            ...base.sessions[0]!,
            lastTurnTerminalTurnId: turnId,
            ...(sequence !== undefined
              ? { lastTurnTerminalSequence: sequence }
              : {}),
          },
        ]);
      };
      const runningAt = (turnId: string, sequence: number | undefined) =>
        payload([
          {
            provider: 'claude',
            threadId: THREAD,
            status: 'running',
            hasActiveTurn: true,
            createdAt: '2026-07-29T00:06:00.000Z',
            delegation: { taskId: THREAD, parentTaskId: 'chat-1' },
            activeTurnId: turnId,
            ...(sequence !== undefined ? { activeTurnSequence: sequence } : {}),
          },
        ]);
      // Turn t1 starts at sequence 100 and the card settles at 110.
      const startedAt100 = () =>
        liveAt(opened(), 'turn.started', 100, { prompt: 'go' });
      const settledAt110 = (method: string, fields = {}) =>
        liveAt(startedAt100(), method, 110, fields);
      const SEQ_PRIORS: Record<string, () => ReturnType<typeof opened>> = {
        completed: () =>
          settledAt110('turn.completed', { finishReason: 'stop' }),
        'completed cut off': () =>
          settledAt110('turn.completed', { finishReason: 'max-tokens' }),
        failed: () => settledAt110('runtime.error', { message: 'boom' }),
        stopped: () => settledAt110('turn.aborted'),
      };

      // Re-check 7, counterexample 1: turn B finished whole; an older summary
      // (taken when A had finished at the output limit) arrives afterwards.
      // Identity alone sees "different turn" and would restore the Cut off.
      test('an older summary of the previous turn’s Cut off does not restore it after a later turn finished', () => {
        let state = liveAt(opened(), 'turn.started', 10, {
          turnId: 'a',
          prompt: 'go',
        });
        state = liveAt(state, 'turn.completed', 11, {
          turnId: 'a',
          finishReason: 'max-tokens',
        });
        state = liveAt(state, 'turn.started', 20, {
          turnId: 'b',
          prompt: 'again',
        });
        state = liveAt(state, 'turn.completed', 21, {
          turnId: 'b',
          finishReason: 'stop',
        });
        expect(label(state.entries[THREAD]!)).toBe('Run finished');
        const after = reconcileBackgroundTasksSnapshot(
          state,
          sequenced('completed', true, 'a', 11),
        );
        expect(after.entries[THREAD]).toBe(state.entries[THREAD]);
        expect(label(after.entries[THREAD]!)).toBe('Run finished');
      });

      // Re-check 7, counterexample 2: an older running snapshot (taken during
      // turn B) arrives after B finished. It must not reopen the card.
      test('an older running summary does not reopen a card after the turn it names finished', () => {
        let state = liveAt(opened(), 'turn.started', 20, {
          turnId: 'b',
          prompt: 'go',
        });
        state = liveAt(state, 'turn.completed', 21, {
          turnId: 'b',
          finishReason: 'max-tokens',
        });
        const after = reconcileBackgroundTasksSnapshot(
          state,
          runningAt('b', 20),
        );
        expect(after.entries[THREAD]).toBe(state.entries[THREAD]);
        expect(label(after.entries[THREAD]!)).toBe('Cut off');
        // A newer running summary (a later turn started) does reopen it.
        const reopened = reconcileBackgroundTasksSnapshot(
          state,
          runningAt('c', 30),
        );
        expect(reopened.entries[THREAD]).toMatchObject({
          state: 'running',
          turnId: 'c',
          sequence: 30,
        });
      });

      // Re-check 8, finding 1: global sequences restart in a replacement event
      // store. The event stream names its epoch; a card compares sequences only
      // within the epoch they were recorded in.
      test('a replacement store’s lower sequences apply after the stream epoch changes', () => {
        const SRC = 'http://epoch.test';
        const store = new BackgroundTasksStore();
        store.setStreamEpoch(SRC, 'epoch-1');
        const feed = (method: string, seq: number, fields = {}) => {
          const frame = event(method, {
            threadId: THREAD,
            createdAt: END,
            ...fields,
          });
          recordEventPosition(frame, seq);
          store.ingest(frame, SRC);
        };
        feed('session.started', 8, {
          sessionId: THREAD,
          metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
        });
        feed('turn.started', 9, { turnId: 'b', prompt: 'go' });
        feed('turn.completed', 10, { turnId: 'b', finishReason: 'stop' });
        expect(label(store.getSnapshot(SRC).entries[THREAD]!)).toBe(
          'Run finished',
        );
        // Same epoch: an older summary is rejected.
        store.reconcileSnapshot(sequenced('completed', true, 'a', 6), SRC);
        expect(label(store.getSnapshot(SRC).entries[THREAD]!)).toBe(
          'Run finished',
        );
        // A replacement store: its numbering restarted, and the same Session's
        // authoritative summary sits at 6.
        store.setStreamEpoch(SRC, 'epoch-2');
        store.reconcileSnapshot(sequenced('completed', true, 'a', 6), SRC);
        expect(store.getSnapshot(SRC).entries[THREAD]).toMatchObject({
          turnId: 'a',
          cutOff: true,
          sequence: 6,
          sequenceEpoch: 'epoch-2',
        });
        // A live start above the new store's 6 but below the old store's 10
        // applies too, rather than being rejected against the old number.
        feed('turn.started', 7, { turnId: 'c', prompt: 'again' });
        expect(store.getSnapshot(SRC).entries[THREAD]).toMatchObject({
          state: 'running',
          turnId: 'c',
        });
      });

      test('a sequence recorded in another epoch counts as absent', () => {
        const SRC = 'http://epoch-absent.test';
        const store = new BackgroundTasksStore();
        store.setStreamEpoch(SRC, 'epoch-1');
        const frame = event('session.started', {
          threadId: THREAD,
          sessionId: THREAD,
          metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
        });
        recordEventPosition(frame, 500);
        store.ingest(frame, SRC);
        const started = event('turn.started', {
          threadId: THREAD,
          turnId: 'b',
        });
        recordEventPosition(started, 501);
        store.ingest(started, SRC);
        expect(store.getSnapshot(SRC).entries[THREAD]?.sequence).toBe(501);
        store.setStreamEpoch(SRC, 'epoch-2');
        expect(store.getSnapshot(SRC).entries[THREAD]).toMatchObject({
          state: 'running',
          turnId: 'b',
        });
        expect(store.getSnapshot(SRC).entries[THREAD]).not.toHaveProperty(
          'sequence',
        );
      });

      // Re-check 9, follow-up: a first snapshot from a peer Station names its
      // epoch before it is applied. The new partition must start from that
      // peer's open chats, not the host's, or the finished row of an open peer
      // parent is dropped as if its chat were closed.
      test('naming a peer partition’s epoch first keeps that peer’s open chats', () => {
        const store = new BackgroundTasksStore();
        const binding = {
          version: 1,
          environmentId: 'peer-env',
          stationName: 'Peer',
          affinity: {
            kind: 'peer',
            sourceEnvironmentId: 'host-env',
            sourceConnectionId: 'device',
            principalNamespace: 'delegation',
          },
        } as never;
        const peer = {
          binding,
          runtimeKey: 'peer-runtime',
          targetApiBase: 'https://peer.example.test',
          isCurrent: () => true,
        } as never;
        store.retainChat('host-chat');
        store.retainChat('peer-parent', binding);
        store.setStreamEpoch(peer, 'peer-epoch-1');
        store.reconcileSnapshot(sequenced('completed', true, 'a', 6), peer);
        expect(store.getSnapshot(peer).entries[THREAD]).toBeUndefined();
        // The snapshot's own parent ('chat-1') is not open here; the point is
        // the partition's open chats are the peer's.
        expect(
          Object.keys(store.getSnapshot(peer).openChatThreads ?? {}),
        ).toEqual(['peer-parent']);
      });

      // Re-check 8, finding 2: the parent chat closed; the stale terminal fact
      // must not delete the running card or its binding.
      test('an older terminal summary does not delete a running card or its binding after its chat closed', () => {
        const open = liveAt(startedAt100(), 'turn.started', 120, {
          turnId: 'b',
          prompt: 'next',
        });
        const closed = {
          ...open,
          openChatThreads: {} as Record<string, true>,
        };
        const stale = reconcileBackgroundTasksSnapshot(
          closed,
          sequenced('completed', true, 'a', 110),
        );
        expect(stale.entries[THREAD]).toBe(closed.entries[THREAD]);
        expect(stale.delegateParents[THREAD]).toBe('chat-1');
        // A current terminal fact still cleans up the closed chat's card.
        const current = reconcileBackgroundTasksSnapshot(
          closed,
          sequenced('completed', false, 'b', 130),
        );
        expect(current.entries[THREAD]).toBeUndefined();
      });

      // Re-check 8, finding 3: a start that arrived without a frame id leaves
      // the card running with no sequence; a confirming summary teaches it.
      test('a confirming running summary teaches an identified card its sequence, and a repeat without one keeps it', () => {
        let state = live(opened(), 'turn.started', {
          turnId: 'b',
          prompt: 'go',
        });
        expect(state.entries[THREAD]?.sequence).toBeUndefined();
        state = reconcileBackgroundTasksSnapshot(state, runningAt('b', 8));
        expect(state.entries[THREAD]).toMatchObject({
          state: 'running',
          turnId: 'b',
          sequence: 8,
        });
        // The same identity again, with no sequence, keeps the recorded one.
        state = reconcileBackgroundTasksSnapshot(
          state,
          runningAt('b', undefined),
        );
        expect(state.entries[THREAD]?.sequence).toBe(8);
        // So an older turn's terminal summary cannot replace the running card.
        const stale = reconcileBackgroundTasksSnapshot(
          state,
          sequenced('completed', true, 'a', 6),
        );
        expect(stale.entries[THREAD]).toBe(state.entries[THREAD]);
        // A higher sequence for the same running turn advances it.
        state = reconcileBackgroundTasksSnapshot(state, runningAt('b', 12));
        expect(state.entries[THREAD]?.sequence).toBe(12);
      });

      // #5784: a process-level error names no turn. The summary carries its
      // own terminal sequence and no terminal turn id; the card orders it by
      // that sequence, not by a timestamp a host clock can step backward.
      const processError = (
        sequence: number | undefined,
        endedAt = '2026-07-29T00:01:00.000Z',
      ) => {
        const base = summaryFor('failed', false, endedAt);
        return payload([
          {
            ...base.sessions[0]!,
            ...(sequence !== undefined
              ? { lastTurnTerminalSequence: sequence }
              : {}),
          },
        ]);
      };

      test('a later process-level error fails a finished card by its own sequence, whatever its clock', () => {
        // t1 finished whole at 110 (END); the process died at 130 with a
        // clock stepped back before END.
        const before = SEQ_PRIORS.completed!();
        expect(label(before.entries[THREAD]!)).toBe('Run finished');
        const after = reconcileBackgroundTasksSnapshot(
          before,
          processError(130),
        );
        expect(label(after.entries[THREAD]!)).toBe('Failed');
        expect(after.entries[THREAD]).toMatchObject({
          sequence: 130,
          // Not assigned to a turn: the card keeps the turn it last named.
          turnId: 't1',
        });
        // The same summary again is the same fact: nothing changes.
        const again = reconcileBackgroundTasksSnapshot(
          after,
          processError(130),
        );
        expect(again.entries[THREAD]).toBe(after.entries[THREAD]);
      });

      test('an earlier process-level error never changes a card that took a later fact', () => {
        const before = SEQ_PRIORS['completed cut off']!();
        const after = reconcileBackgroundTasksSnapshot(
          before,
          processError(50, '2026-07-29T00:08:00.000Z'),
        );
        expect(after.entries[THREAD]).toBe(before.entries[THREAD]);
        expect(label(after.entries[THREAD]!)).toBe('Cut off');
      });

      test('a card first seen through a process-level error records its sequence, so an older summary cannot replace it', () => {
        const seeded = reconcileBackgroundTasksSnapshot(
          createEmptyBackgroundTasksState(),
          processError(130),
        );
        expect(seeded.entries[THREAD]).toMatchObject({
          state: 'failed',
          sequence: 130,
        });
        expect(seeded.entries[THREAD]).not.toHaveProperty('turnId');
        const stale = reconcileBackgroundTasksSnapshot(
          seeded,
          sequenced('completed', true, 'a', 120, '2026-07-29T00:08:00.000Z'),
        );
        expect(stale.entries[THREAD]).toBe(seeded.entries[THREAD]);
      });

      const SEQ = { lower: 50, higher: 200, absent: undefined } as const;
      const FACTS_SEQ = {
        'completed whole': ['completed', false, 'Run finished'],
        'completed cut off': ['completed', true, 'Cut off'],
        stopped: ['cancelled', false, 'Stopped'],
        failed: ['failed', false, 'Failed'],
      } as const;
      const seqCases = Object.keys(SEQ_PRIORS).flatMap((prior) =>
        Object.keys(FACTS_SEQ).flatMap((fact) =>
          (['t1', 't2'] as const).flatMap((turn) =>
            (['lower', 'higher', 'absent'] as const).map(
              (order) => [prior, fact, turn, order] as const,
            ),
          ),
        ),
      );
      // Prior card (turn t1, settled at 110) x summary fact x which turn it
      // names x where the host ordered it. A lower sequence never changes the
      // card; a higher one applies by identity (a different turn replaces, the
      // same turn corrects); no sequence keeps identity's own rule.
      test.each(seqCases)(
        '%s card + %s summary for %s, sequence %s',
        (prior, fact, turn, order) => {
          const [status, cutOff, factLabel] =
            FACTS_SEQ[fact as keyof typeof FACTS_SEQ];
          const before = SEQ_PRIORS[prior]!();
          const priorLabel = label(before.entries[THREAD]!);
          const after = reconcileBackgroundTasksSnapshot(
            before,
            sequenced(status, cutOff, turn, SEQ[order]),
          );
          if (order === 'lower') {
            expect(after.entries[THREAD]).toBe(before.entries[THREAD]);
            expect(label(after.entries[THREAD]!)).toBe(priorLabel);
          } else {
            expect(label(after.entries[THREAD]!)).toBe(factLabel);
            expect(after.entries[THREAD]?.turnId).toBe(turn);
            if (order === 'higher')
              expect(after.entries[THREAD]?.sequence).toBe(SEQ.higher);
          }
        },
      );

      test.each([
        ['lower', 50, false],
        ['higher', 200, true],
        ['absent', undefined, true],
      ] as const)(
        'a running summary with %s active sequence on a card settled at 110: reopens = %s',
        (_order, active, reopens) => {
          const before = SEQ_PRIORS['completed cut off']!();
          const after = reconcileBackgroundTasksSnapshot(
            before,
            runningAt('t2', active),
          );
          if (reopens) {
            expect(after.entries[THREAD]).toMatchObject({
              state: 'running',
              turnId: 't2',
            });
            expect(after.entries[THREAD]).not.toHaveProperty('cutOff');
            expect(after.entries[THREAD]?.sequence).toBe(active);
          } else {
            expect(after.entries[THREAD]).toBe(before.entries[THREAD]);
          }
        },
      );

      test('a card reopened by a summary records the active turn’s sequence, so an older terminal summary is rejected after it', () => {
        let state = reconcileBackgroundTasksSnapshot(
          SEQ_PRIORS['completed cut off']!(),
          runningAt('t2', 200),
        );
        expect(state.entries[THREAD]?.sequence).toBe(200);
        const stale = reconcileBackgroundTasksSnapshot(
          state,
          sequenced('completed', true, 't1', 110),
        );
        expect(stale.entries[THREAD]).toBe(state.entries[THREAD]);
        state = reconcileBackgroundTasksSnapshot(
          state,
          sequenced('completed', false, 't2', 210),
        );
        expect(label(state.entries[THREAD]!)).toBe('Run finished');
      });
    });

    describe('the re-check 3 probe sequences', () => {
      test('a cut-off completion after a failure seen on an earlier reconnect replaces the failed card', () => {
        let state = live(
          opened(),
          'turn.completed',
          { finishReason: 'stop' },
          '2026-07-29T00:00:03.000Z',
        );
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('failed', false, '2026-07-29T00:01:00.000Z'),
        );
        expect(label(state.entries[THREAD]!)).toBe('Failed');
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('completed', true, '2026-07-29T00:02:00.000Z'),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'completed',
          cutOff: true,
          endedAt: Date.parse('2026-07-29T00:02:00.000Z'),
        });
      });

      test('a newer whole completion moves the recorded end, so a stale failure cannot replace it', () => {
        let state = live(
          opened(),
          'turn.completed',
          { finishReason: 'max-tokens' },
          '2026-07-29T00:00:03.000Z',
        );
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('completed', false, '2026-07-29T00:02:00.000Z'),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'completed',
          endedAt: Date.parse('2026-07-29T00:02:00.000Z'),
        });
        expect(state.entries[THREAD]).not.toHaveProperty('cutOff');
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('failed', false, '2026-07-29T00:01:00.000Z'),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'completed',
          endedAt: Date.parse('2026-07-29T00:02:00.000Z'),
        });
      });

      test('a deferred Codex retry does not fail the card, and the same turn then completes', () => {
        let state = live(opened(), 'runtime.error', {
          provider: 'codex',
          retriable: true,
          message: 'will retry',
        });
        expect(label(state.entries[THREAD]!)).toBe('Running');
        state = live(state, 'turn.completed', { finishReason: 'stop' });
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('completed', false, END),
        );
        expect(label(state.entries[THREAD]!)).toBe('Run finished');
      });

      // The UI half of the delayed earlier-turn completion: the summary (here
      // as an older host sends it, its flag not tied to the current turn's
      // terminal fact) says completed whole at the very time the live
      // cut-off completion was recorded. Missing flag evidence must not clear
      // the confirmed cut-off. The server half is
      // `session-summary-cut-off-turn-scope.test.ts`, through SQLite.
      test('an equal-time whole summary leaves a confirmed cut-off, as when an earlier turn completes late', () => {
        let state = live(opened(), 'turn.completed', {
          finishReason: 'max-tokens',
        });
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('completed', false, END),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'completed',
          cutOff: true,
          endedAt: Date.parse(END),
        });
      });

      // A fallback time (the session's last event, the browser clock) shows
      // and prunes a card but never orders it: only a host-recorded terminal
      // time does.
      test('an undated completed summary settles a running card at a fallback time that does not reject a dated failure', () => {
        let state = reconcileBackgroundTasksSnapshot(
          opened(),
          summaryFor('completed', true, undefined),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'completed',
          cutOff: true,
          // Shown at the summary's last event time, 00:09:00 ...
          endedAt: Date.parse('2026-07-29T00:09:00.000Z'),
        });
        expect(state.entries[THREAD]?.terminalAt).toBeUndefined();
        // ... yet a failure the host recorded earlier than that still applies:
        // the card has no recorded terminal time to be newer than.
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('failed', false, '2026-07-29T00:08:59.000Z'),
        );
        expect(state.entries[THREAD]).toMatchObject({
          state: 'failed',
          endedAt: Date.parse('2026-07-29T00:08:59.000Z'),
          terminalAt: Date.parse('2026-07-29T00:08:59.000Z'),
        });
        expect(state.entries[THREAD]).not.toHaveProperty('cutOff');
      });

      // Re-check 5, counterexample 1: the earlier turn's output-limit
      // completion is delayed past the current turn's start, and both are
      // recorded at the same millisecond. Identity, not time, says which one
      // the card is waiting on.
      test('a delayed completion of an earlier turn does not settle a card waiting on the current turn, even at the same millisecond', () => {
        let state = live(opened(), 'turn.started', {
          turnId: 't1',
          prompt: 'a',
        });
        state = live(state, 'turn.started', { turnId: 't2', prompt: 'b' });
        const stale = live(state, 'turn.completed', {
          turnId: 't1',
          finishReason: 'max-tokens',
        });
        expect(stale.entries[THREAD]).toBe(state.entries[THREAD]);
        state = live(stale, 'turn.completed', {
          turnId: 't2',
          finishReason: 'stop',
        });
        expect(state.entries[THREAD]).toMatchObject({
          state: 'completed',
          endedAt: Date.parse(END),
        });
        expect(state.entries[THREAD]).not.toHaveProperty('cutOff');
        // Its summary (current whole result at the same time), applied twice.
        for (let i = 0; i < 2; i += 1)
          state = reconcileBackgroundTasksSnapshot(
            state,
            summaryFor('completed', false, END),
          );
        expect(label(state.entries[THREAD]!)).toBe('Run finished');
        // And a store that never saw the turns reads the same result.
        expect(
          label(
            reconcileBackgroundTasksSnapshot(
              createEmptyBackgroundTasksState(),
              summaryFor('completed', false, END),
            ).entries[THREAD]!,
          ),
        ).toBe('Run finished');
      });

      // Re-check 5, counterexample 3 (the dock half; the summary half is in
      // session-summary-cut-off-turn-scope.test.ts through SQLite).
      test('a process-level error after a completed cut-off turn leaves its label and end', () => {
        const done = live(
          live(opened(), 'turn.started', { turnId: 't1', prompt: 'go' }),
          'turn.completed',
          { turnId: 't1', finishReason: 'max-tokens' },
        );
        const after = ingestBackgroundTaskEvent(
          done,
          event('runtime.error', {
            threadId: THREAD,
            message: 'the engine process died',
            createdAt: '2026-07-29T00:06:00.000Z',
          }),
        );
        expect(after.entries[THREAD]).toBe(done.entries[THREAD]);
        expect(after.entries[THREAD]).toMatchObject({
          state: 'completed',
          cutOff: true,
          endedAt: Date.parse(END),
        });
      });

      test('an engine cancellation completion reads stopped, and its equal-time cancelled snapshot confirms it', () => {
        let state = live(opened(), 'turn.completed', {
          finishReason: 'cancelled',
        });
        expect(label(state.entries[THREAD]!)).toBe('Stopped');
        state = reconcileBackgroundTasksSnapshot(
          state,
          summaryFor('cancelled', false, END),
        );
        expect(label(state.entries[THREAD]!)).toBe('Stopped');
        expect(state.entries[THREAD]).toMatchObject({
          endedAt: Date.parse(END),
        });
      });
    });
  });

  test('a session with no delegation context is ignored (identical reference)', () => {
    const initial = createEmptyBackgroundTasksState();
    const state = reconcileBackgroundTasksSnapshot(
      initial,
      payload([{ provider: 'claude', threadId: 'chat-1', status: 'idle' }]),
    );
    expect(state).toBe(initial);
  });
});

describe('selectChatBackgroundTasks — provider-task dedup by toolCallId', () => {
  test('a provider task without a kind names its model in the task list and live inspector', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'Task' }),
    );
    const tasks = [
      {
        taskId: 'child',
        toolCallId: 'call-1',
        model: { id: 'claude-opus-4-1', source: 'spawn-result' as const },
      },
    ];
    expect(
      selectChatBackgroundTasks(state, 'chat-1', tasks).running[0]?.detail,
    ).toBe('Claude Opus 4.1');
    expect(
      selectSessionInventoryLiveNow(state, 'chat-1', tasks)[0]?.detail,
    ).toBe('Claude Opus 4.1');
  });

  test('a provider task suppresses the raw tool card sharing its toolCallId', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', {
        toolCallId: 'call-1',
        toolName: 'Task',
        createdAt: '2026-07-29T00:00:00.000Z',
      }),
    );
    const view = selectChatBackgroundTasks(state, 'chat-1', [
      {
        taskId: 'provider-task-1',
        toolCallId: 'call-1',
        description: 'Investigate flaky test',
        subagentType: 'general-purpose',
      },
    ]);
    expect(view.running).toHaveLength(1);
    expect(view.running[0]).toMatchObject({
      id: 'provider-task-1',
      kind: 'agent',
      source: 'provider-task',
      title: 'Investigate flaky test',
      // Inherits the suppressed tool card's startedAt via the toolCallId link.
      startedAt: Date.parse('2026-07-29T00:00:00.000Z'),
    });
  });

  test('station#1877: a provider task with a reporting session and its own stop seam offers a task-scoped stop', () => {
    const view = selectChatBackgroundTasks(
      createEmptyBackgroundTasksState(),
      'chat-1',
      [
        {
          taskId: 'provider-task-1',
          description: 'Long investigation',
          sessionThreadId: 'session-9',
          stop: 'provider-task-stop',
        },
      ],
    );
    expect(view.running[0]).toMatchObject({
      id: 'provider-task-1',
      sessionThreadId: 'session-9',
      // Task-scoped, never 'turn-interrupt' — that would stop every sibling.
      stop: { kind: 'provider-task-stop' },
    });
  });

  test('#2459: a session thread alone is not a stop seam — a child that carried none (Codex) offers no stop', () => {
    const view = selectChatBackgroundTasks(
      createEmptyBackgroundTasksState(),
      'chat-1',
      [
        {
          taskId: 'codex-child-1',
          description: 'Survey the repo',
          sessionThreadId: 'session-9',
        },
      ],
    );
    expect(view.running[0]?.stop).toBeUndefined();
  });

  test('station#1877: a provider task with no reporting session offers no stop at all', () => {
    const view = selectChatBackgroundTasks(
      createEmptyBackgroundTasksState(),
      'chat-1',
      [{ taskId: 'provider-task-1', description: 'Long investigation' }],
    );
    // Nothing to address, so no control: a dead Stop button is worse than
    // none, and falling back to the turn interrupt would stop the siblings.
    expect(view.running[0]?.stop).toBeUndefined();
  });

  test('a tool card with no matching provider task is not suppressed', () => {
    const state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    const view = selectChatBackgroundTasks(state, 'chat-1', []);
    expect(view.running.map((entry) => entry.id)).toEqual(['call-1']);
  });

  test('running and finished entries are scoped to the requested chat only', () => {
    let state = ingestBackgroundTaskEvent(
      createEmptyBackgroundTasksState(),
      event('tool.started', {
        threadId: 'chat-1',
        toolCallId: 'call-1',
        toolName: 'bash',
      }),
    );
    state = ingestBackgroundTaskEvent(
      state,
      event('tool.started', {
        threadId: 'chat-2',
        toolCallId: 'call-2',
        toolName: 'bash',
      }),
    );
    const view = selectChatBackgroundTasks(state, 'chat-1', undefined);
    expect(view.running.map((entry) => entry.id)).toEqual(['call-1']);
  });
});

describe('selectSessionInventoryLiveNow', () => {
  test('admits only running raw entries from the exact captured Session', () => {
    const state = {
      entries: {
        exact: {
          id: 'exact',
          kind: 'tool' as const,
          source: 'tool-event' as const,
          chatThreadId: 'session-a',
          title: 'Exact',
          startedAt: 1,
          state: 'running' as const,
        },
        other: {
          id: 'other',
          kind: 'tool' as const,
          source: 'tool-event' as const,
          chatThreadId: 'conversation-a',
          title: 'Wrong identity',
          startedAt: 2,
          state: 'running' as const,
        },
        settled: {
          id: 'settled',
          kind: 'tool' as const,
          source: 'tool-event' as const,
          chatThreadId: 'session-a',
          title: 'Settled',
          startedAt: 3,
          state: 'completed' as const,
        },
      },
      delegateParents: {},
    };
    expect(
      selectSessionInventoryLiveNow(state, 'session-a', undefined).map(
        (row) => row.id,
      ),
    ).toEqual(['exact']);
    expect(selectSessionInventoryLiveNow(state, null, undefined)).toEqual([]);
  });

  test('requires a same-Session toolCallId join before admitting a provider task', () => {
    const state = {
      entries: {
        'call-a': {
          id: 'call-a',
          kind: 'tool' as const,
          source: 'tool-event' as const,
          chatThreadId: 'session-a',
          title: 'Raw',
          startedAt: 1,
          state: 'running' as const,
        },
      },
      delegateParents: {},
    };
    expect(
      selectSessionInventoryLiveNow(state, 'session-a', [
        { taskId: 'provider-a', toolCallId: 'call-a', description: 'Joined' },
        {
          taskId: 'provider-b',
          toolCallId: 'unknown',
          description: 'Unjoined',
        },
      ]).map((row) => row.id),
    ).toEqual(['provider-a']);
  });
});

describe('BackgroundTasksStore — the singleton wiring', () => {
  let store: BackgroundTasksStore;

  beforeEach(() => {
    store = new BackgroundTasksStore();
  });

  test('ingest() notifies subscribers only on an actual state change', () => {
    const listener = () => {
      notifications += 1;
    };
    let notifications = 0;
    const unsubscribe = store.subscribe(listener);

    // A no-op event (unknown toolCallId progress) must not notify.
    store.ingest(
      event('tool.progress', { toolCallId: 'missing', message: 'x' }),
    );
    expect(notifications).toBe(0);

    store.ingest(
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    expect(notifications).toBe(1);

    unsubscribe();
  });

  test('reconcileSnapshot() also skips notifying on a no-op snapshot', () => {
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });
    store.reconcileSnapshot({
      sessions: [{ provider: 'claude', threadId: 'chat-1', status: 'idle' }],
    });
    expect(notifications).toBe(0);
    unsubscribe();
  });

  test('getSnapshot() reflects ingested events', () => {
    store.ingest(
      event('tool.started', { toolCallId: 'call-1', toolName: 'bash' }),
    );
    expect(store.getSnapshot().entries['call-1']).toBeDefined();
  });
});

describe('bounded delegate history and snapshot uncertainty (#88)', () => {
  test('finished cards and recent resume bindings remain bounded independently', () => {
    const store = new BackgroundTasksStore();
    for (let index = 0; index < 160; index++) {
      const threadId = `retained-delegate-${index}`;
      store.ingest({
        provider: 'claude',
        threadId,
        method: 'session.started',
        sessionId: threadId,
        createdAt: new Date(2026, 0, 1, 0, 0, index).toISOString(),
        metadata: { taskId: threadId, parentTaskId: 'bounded-parent' },
      });
      store.ingest({
        provider: 'claude',
        threadId,
        method: 'turn.completed',
        turnId: `turn-${index}`,
        createdAt: new Date(2026, 0, 1, 0, 1, index).toISOString(),
      });
    }
    expect(Object.keys(store.getSnapshot().entries)).toHaveLength(50);
    expect(Object.keys(store.getSnapshot().delegateParents)).toHaveLength(100);
    expect(
      store.getSnapshot().delegateParents['retained-delegate-0'],
    ).toBeUndefined();
    expect(store.getSnapshot().delegateParents['retained-delegate-159']).toBe(
      'bounded-parent',
    );
  });

  test.each(['turn.completed', 'turn.aborted', 'runtime.error'] as const)(
    'an active reconnect snapshot reopens a delegate after %s without a new turn event',
    (terminal) => {
      const store = new BackgroundTasksStore();
      store.retainChat('parent');
      store.ingest(
        event('session.started', {
          threadId: 'delegate',
          sessionId: 'delegate',
          metadata: { taskId: 'delegate', parentTaskId: 'parent' },
        }),
      );
      store.ingest(
        event(terminal, { threadId: 'delegate', turnId: 'previous-turn' }),
      );
      expect(
        selectChatBackgroundTasks(store.getSnapshot(), 'parent', []).finished,
      ).toHaveLength(1);
      store.reconcileSnapshot({
        sessions: [
          {
            provider: 'claude',
            threadId: 'delegate',
            status: 'running',
            hasActiveTurn: true,
            delegation: { taskId: 'delegate', parentTaskId: 'parent' },
            childWork: {
              asChild: {
                producer: 'station-delegate',
                reporterThreadId: 'delegate',
                childId: 'delegate',
                parent: { taskId: 'parent' },
                status: 'running',
                startedAt: '2026-07-29T00:00:00.000Z',
                controls: { stop: 'delegate-interrupt' },
              },
            },
          },
        ],
      });
      const view = selectChatBackgroundTasks(store.getSnapshot(), 'parent', []);
      expect(view.running.map((entry) => entry.id)).toEqual(['delegate']);
      expect(view.finished).toHaveLength(0);
      expect(view.running[0].endedAt).toBeUndefined();
      expect(view.running[0].stop).toEqual({ kind: 'delegate-interrupt' });
    },
  );

  test('snapshot absence is no result, and a later completion corrects that uncertainty', () => {
    const store = new BackgroundTasksStore();
    store.ingest({
      provider: 'claude',
      threadId: 'missing-delegate',
      method: 'session.started',
      sessionId: 'missing-delegate',
      createdAt: '2026-10-21T00:00:00.000Z',
      metadata: { taskId: 'missing-delegate', parentTaskId: 'bounded-parent' },
    });
    store.reconcileSnapshot({ sessions: [] });
    expect(store.getSnapshot().entries['missing-delegate'].state).toBe(
      'unresolved',
    );
    expect(store.getSnapshot().delegateParents['missing-delegate']).toBe(
      'bounded-parent',
    );
    store.reconcileSnapshot({
      sessions: [
        {
          provider: 'claude',
          threadId: 'missing-delegate',
          status: 'running',
          hasActiveTurn: true,
          delegation: {
            taskId: 'missing-delegate',
            parentTaskId: 'bounded-parent',
          },
        },
      ],
    });
    expect(store.getSnapshot().entries['missing-delegate'].state).toBe(
      'running',
    );
    store.reconcileSnapshot({ sessions: [] });
    expect(store.getSnapshot().entries['missing-delegate'].state).toBe(
      'unresolved',
    );

    store.ingest({
      provider: 'claude',
      threadId: 'missing-delegate',
      method: 'turn.completed',
      turnId: 'settled-late',
      createdAt: '2026-10-21T00:00:02.000Z',
    });
    expect(store.getSnapshot().entries['missing-delegate'].state).toBe(
      'completed',
    );
  });

  test('idle snapshot bindings without cards have a bounded recovery horizon', () => {
    const store = new BackgroundTasksStore();
    store.reconcileSnapshot({
      sessions: Array.from({ length: 120 }, (_, index) => ({
        provider: 'claude' as const,
        threadId: `idle-${index}`,
        status: 'idle' as const,
        hasActiveTurn: false,
        delegation: { taskId: `idle-${index}`, parentTaskId: 'bounded-parent' },
      })),
    });
    expect(Object.keys(store.getSnapshot().entries)).toHaveLength(0);
    expect(Object.keys(store.getSnapshot().delegateParents)).toHaveLength(50);
    expect(store.getSnapshot().delegateParents['idle-0']).toBeUndefined();
    store.ingest({
      provider: 'claude',
      threadId: 'idle-119',
      method: 'turn.started',
      turnId: 'late-idle-turn',
      prompt: 'Continue this task',
      createdAt: '2026-10-21T00:00:03.000Z',
    });
    expect(
      selectChatBackgroundTasks(store.getSnapshot(), 'bounded-parent', [])
        .running,
    ).toEqual([
      expect.objectContaining({ id: 'idle-119', title: 'Continue this task' }),
    ]);
  });
});

test('a burst of unfinished tools retains a bounded recent list and discloses omitted history', () => {
  const store = new BackgroundTasksStore();
  for (let index = 0; index < 250; index++) {
    store.ingest({
      provider: 'claude',
      threadId: 'busy-chat',
      method: 'tool.started',
      itemId: `item-${index}`,
      toolCallId: `busy-${index}`,
      toolName: 'Read',
      createdAt: new Date(2026, 0, 1, 0, 0, index).toISOString(),
    });
  }
  const view = selectChatBackgroundTasks(store.getSnapshot(), 'busy-chat', []);
  expect(view.running).toHaveLength(100);
  expect(view.running[0].id).toBe('busy-150');
  expect(view.finished).toHaveLength(0);
  expect(view.toolHistoryLimited).toBe(true);
  expect(Object.keys(store.getSnapshot().entries)).toHaveLength(100);
  store.ingest({
    provider: 'claude',
    threadId: 'busy-chat',
    method: 'turn.completed',
    turnId: 'busy-turn',
    createdAt: '2026-10-21T00:00:00.000Z',
  });
  const settled = selectChatBackgroundTasks(
    store.getSnapshot(),
    'busy-chat',
    [],
  );
  expect(settled.running).toHaveLength(0);
  expect(settled.toolHistoryLimited).toBeUndefined();
});

test('closed scopes do not resurrect terminal cards from reconnect snapshots', () => {
  const store = new BackgroundTasksStore();
  store.retainChat('parent');
  store.ingest(
    event('session.started', {
      threadId: 'child',
      sessionId: 'child',
      metadata: { taskId: 'child', parentTaskId: 'parent' },
    }),
  );
  store.forgetChat('parent');
  store.ingest(event('turn.completed', { threadId: 'child', turnId: 'done' }));
  store.reconcileSnapshot({
    sessions: [
      {
        provider: 'claude',
        threadId: 'child',
        status: 'idle',
        hasActiveTurn: false,
        childWork: {
          asChild: {
            producer: 'station-delegate',
            reporterThreadId: 'child',
            childId: 'child',
            status: 'completed',
            parent: { taskId: 'parent' },
          },
        },
      },
    ],
  });
  expect(store.getSnapshot().entries).toEqual({});
  expect(store.getSnapshot().delegateParents).toEqual({});
});

test('close and reopen preserves omitted-tool disclosure until authoritative idle evidence', () => {
  const store = new BackgroundTasksStore();
  store.retainChat('chat-1');
  for (let i = 0; i < 101; i++)
    store.ingest(
      event('tool.started', { toolCallId: `tool-${i}`, toolName: 'Read' }),
    );
  store.forgetChat('chat-1');
  store.retainChat('chat-1');
  expect(
    selectChatBackgroundTasks(store.getSnapshot(), 'chat-1', [])
      .toolHistoryLimited,
  ).toBe(true);
});

test('direct own-tool progress corrects snapshot uncertainty', () => {
  const store = new BackgroundTasksStore();
  store.ingest(event('tool.started', { toolCallId: 'tool', toolName: 'Read' }));
  store.reconcileSnapshot({ sessions: [] });
  store.ingest(
    event('tool.progress', { toolCallId: 'tool', message: 'Reading source' }),
  );
  expect(store.getSnapshot().entries.tool).toMatchObject({
    state: 'running',
    detail: 'Reading source',
  });
});

test('a closed scope keeps its retirement policy after unresolved card eviction and resume', () => {
  const store = new BackgroundTasksStore();
  store.retainChat('parent');
  for (let i = 0; i < 51; i++)
    store.ingest(
      event('session.started', {
        threadId: `child-${i}`,
        sessionId: `child-${i}`,
        metadata: { taskId: `child-${i}`, parentTaskId: 'parent' },
      }),
    );
  store.forgetChat('parent');
  store.reconcileSnapshot({ sessions: [] });
  store.ingest(
    event('turn.completed', { threadId: 'child-0', turnId: 'done' }),
  );
  expect(store.getSnapshot().delegateParents['child-0']).toBeUndefined();
  store.ingest(
    event('turn.started', {
      threadId: 'child-1',
      turnId: 'resume',
      prompt: 'Continue',
    }),
  );
  store.ingest(
    event('turn.completed', { threadId: 'child-1', turnId: 'resume' }),
  );
  expect(store.getSnapshot().entries['child-1']).toBeUndefined();
});

test('revived tool progress shares the running-row bound with new tools', () => {
  const store = new BackgroundTasksStore();
  for (let i = 0; i < 50; i++)
    store.ingest(
      event('tool.started', { toolCallId: `old-${i}`, toolName: 'Read' }),
    );
  store.reconcileSnapshot({ sessions: [] });
  for (let i = 0; i < 100; i++)
    store.ingest(
      event('tool.started', { toolCallId: `new-${i}`, toolName: 'Read' }),
    );
  for (let i = 0; i < 50; i++)
    store.ingest(
      event('tool.progress', {
        toolCallId: `old-${i}`,
        message: 'Still reading',
      }),
    );
  const view = selectChatBackgroundTasks(store.getSnapshot(), 'chat-1', []);
  expect(view.running).toHaveLength(100);
  expect(view.toolHistoryLimited).toBe(true);
});

describe('reconnect snapshot — a tool still running after its turn', () => {
  function storeWithPostTurnTool() {
    const state = reconcileBackgroundTasksSnapshot(
      createEmptyBackgroundTasksState(),
      { sessions: [] },
    );
    // The turn ended first, then the background call started: the shape a
    // subagent's own shell call has in the main chat.
    const ended = ingestBackgroundTaskEvent(
      state,
      event('turn.completed', { turnId: 'turn-1' }),
    );
    return ingestBackgroundTaskEvent(
      ended,
      event('tool.started', {
        toolCallId: 'bg-1',
        toolName: 'Bash',
        createdAt: '2026-07-29T00:01:00.000Z',
      }),
    );
  }
  function idleParent(runningChildWork?: number) {
    return {
      sessions: [
        {
          provider: 'claude',
          threadId: 'chat-1',
          status: 'running',
          hasActiveTurn: false,
          ...(runningChildWork === undefined
            ? {}
            : {
                conversationActivity: {
                  conversationId: 'conversation-1',
                  asOfSequence: 4,
                  runningChildWork: {
                    count: runningChildWork,
                    producers: [],
                    oldestStartedAt: '2026-07-29T00:00:30.000Z',
                  },
                },
              }),
        },
      ],
    } as unknown as OrchestrationSnapshotPayload;
  }

  test('stays running while the conversation still reports running child work', () => {
    const state = reconcileBackgroundTasksSnapshot(
      storeWithPostTurnTool(),
      idleParent(9),
    );
    expect(state.entries['bg-1']?.state).toBe('running');
    // ...so its next progress line is not a revival: nothing toggled.
    const progressed = ingestBackgroundTaskEvent(
      state,
      event('tool.progress', { toolCallId: 'bg-1', message: 'still going' }),
    );
    expect(progressed.entries['bg-1']?.state).toBe('running');
  });

  test('settles unresolved once the conversation reports no running child work', () => {
    expect(
      reconcileBackgroundTasksSnapshot(storeWithPostTurnTool(), idleParent(0))
        .entries['bg-1']?.state,
    ).toBe('unresolved');
  });

  test('settles unresolved for a server that reports no activity record', () => {
    expect(
      reconcileBackgroundTasksSnapshot(storeWithPostTurnTool(), idleParent())
        .entries['bg-1']?.state,
    ).toBe('unresolved');
  });
});
