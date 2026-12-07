import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

let activeChatsStore: import('../../../contexts/active-chats-store').ActiveChatsStore;
let handleExtensionNotificationEvent: typeof import('../extensionHandlers').handleExtensionNotificationEvent;

const threadId = 'thread-ext-1';

describe('handleExtensionNotificationEvent', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
    });
    vi.resetModules();

    vi.doMock('../../../contexts/active-chats-store', async () => {
      const actual = await vi.importActual<
        typeof import('../../../contexts/active-chats-store')
      >('../../../contexts/active-chats-store');
      const store = new actual.ActiveChatsStore({
        storage: { getItem: () => null, setItem: () => {} },
      });
      return { ...actual, activeChatsStore: store };
    });

    ({ activeChatsStore } = await import(
      '../../../contexts/active-chats-store'
    ));
    ({ handleExtensionNotificationEvent } = await import(
      '../extensionHandlers'
    ));

    activeChatsStore.initChat(threadId, {
      agentSlug: 'kiro-agent',
      agentName: 'Kiro',
      title: 'Kiro Chat',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock('../../../contexts/active-chats-store');
    vi.resetModules();
  });

  test('reported retry stays transient and clears when tools resume', async () => {
    activeChatsStore.updateChat(threadId, {
      orchestrationTurnOpen: true,
      openTurnId: 't1',
    });
    handleExtensionNotificationEvent({
      eventId: 'retry-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-10-02T17:00:00.000Z',
      turnId: 't1',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'api/retry',
      payload: { attempt: 2, delayMs: 1500, reason: 'Rate limited' },
    });
    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat.activityHint).toEqual({
      kind: 'retrying',
      attempt: 2,
      delayMs: 1500,
      detail: 'Rate limited',
    });
    expect(chat.messages ?? []).toHaveLength(0);
    const { handleToolStartedEvent } = await import('../streamHandlers');
    handleToolStartedEvent({
      eventId: 'tool-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-10-02T17:00:02.000Z',
      turnId: 't1',
      method: 'tool.started',
      itemId: 'call-1',
      toolCallId: 'call-1',
      toolName: 'bash',
      arguments: {},
    });
    expect(
      activeChatsStore.getSnapshot()[threadId].activityHint,
    ).toBeUndefined();
  });

  test('_kiro.dev/mcp/oauth_request renders an ephemeral message with a clickable auth link', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_kiro.dev',
      type: 'mcp/oauth_request',
      payload: { url: 'https://example.com/oauth/authorize' },
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages).toHaveLength(1);
    expect(chat?.ephemeralMessages?.[0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining(
        '[Open authentication page](https://example.com/oauth/authorize)',
      ),
    });
  });

  test('unbound extension notifications log once and stay out of the transcript', async () => {
    const { log } = await import('../../../utils/logger');
    const spy = vi.spyOn(log, 'chat').mockImplementation(() => {});
    handleExtensionNotificationEvent({
      eventId: 'evt-unbound',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_x.ai',
      type: 'never/seen',
      payload: { secret: 'do-not-log' },
    });
    handleExtensionNotificationEvent({
      eventId: 'evt-unbound-2',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:01.000Z',
      method: 'extension.notification',
      namespace: '_x.ai',
      type: 'never/seen',
      payload: { secret: 'do-not-log' },
    });
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0]?.join(' ')).not.toContain('do-not-log');
    expect(
      activeChatsStore.getSnapshot()[threadId].ephemeralMessages ?? [],
    ).toEqual([]);
    spy.mockRestore();
  });

  test('bound Grok host-chrome notifications do not create transcript rows', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_x.ai',
      type: 'models/update',
      payload: { currentModelId: 'grok-4' },
    });
    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages ?? []).toEqual([]);
    expect(chat?.messages ?? []).toEqual([]);
  });

  test('station#3415: a transcript-marker tuple is bound, adds no ephemeral row, and logs nothing', async () => {
    const { log } = await import('../../../utils/logger');
    const spy = vi.spyOn(log, 'chat').mockImplementation(() => {});
    // An unrelated activity hint must survive: the marker is not chat state.
    const hint = { kind: 'requesting' as const, detail: 'MCP 1/2' };
    activeChatsStore.updateChat(threadId, { activityHint: hint });
    handleExtensionNotificationEvent({
      eventId: 'evt-compacted',
      provider: 'codex',
      threadId,
      createdAt: '2026-10-05T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'codex-rollout',
      type: 'context-compacted',
      payload: { source: 'provider-event' },
    });
    // The projection renders the marker from the durable event; a second,
    // ephemeral copy here would show it twice.
    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages ?? []).toEqual([]);
    expect(chat?.messages ?? []).toEqual([]);
    expect(chat?.activityHint).toEqual(hint);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test('_x.ai/mcp/init_progress sets a requesting activity hint', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_x.ai',
      type: 'mcp/init_progress',
      payload: { total: 3, connected: 1, sessionId: 's' },
    });
    expect(activeChatsStore.getSnapshot()[threadId].activityHint).toEqual({
      kind: 'requesting',
      detail: 'MCP 1/3',
    });
  });

  test('_kiro.dev/compaction/status renders a plain-text status line', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_kiro.dev',
      type: 'compaction/status',
      payload: {},
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages).toHaveLength(1);
    expect(chat?.ephemeralMessages?.[0]).toMatchObject({
      role: 'system',
      content: 'Context compacted.',
    });
  });

  test('_kiro.dev/clear/status renders a plain-text status line', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_kiro.dev',
      type: 'clear/status',
      payload: {},
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages).toHaveLength(1);
    expect(chat?.ephemeralMessages?.[0]).toMatchObject({
      role: 'system',
      content: 'History cleared.',
    });
  });

  test('status events prefer an explicit payload.message over the fallback text', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_kiro.dev',
      type: 'compaction/status',
      payload: { message: 'Compacted 42 messages.' },
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages?.[0]).toMatchObject({
      content: 'Compacted 42 messages.',
    });
  });

  test('a compaction in progress never reads as done, and each report replaces the one line', () => {
    const report = (eventId: string, payload: Record<string, unknown>) =>
      handleExtensionNotificationEvent({
        eventId,
        provider: 'acp',
        threadId,
        createdAt: '2026-07-03T00:00:00.000Z',
        method: 'extension.notification',
        namespace: '_kiro.dev',
        type: 'compaction/status',
        payload,
      });
    const lines = () =>
      activeChatsStore
        .getSnapshot()
        [threadId]?.ephemeralMessages?.map((message) => message.content);

    report('evt-1', { status: 'in_progress' });
    expect(lines()).toEqual(['Compacting context…']);
    report('evt-2', { status: 'in_progress' });
    expect(lines()).toEqual(['Compacting context…']);
    report('evt-3', {});
    expect(lines()).toEqual(['Context compacted.']);
  });

  test('a clear in progress never reads as done', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_kiro.dev',
      type: 'clear/status',
      payload: { status: 'in_progress' },
    });
    expect(
      activeChatsStore.getSnapshot()[threadId]?.ephemeralMessages,
    ).toMatchObject([{ content: 'Clearing history…' }]);
  });

  test('an unrelated namespace/type is a no-op', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_kiro.dev',
      type: 'mcp/server_initialized',
      payload: { serverName: 'context7' },
    });

    handleExtensionNotificationEvent({
      eventId: 'evt-2',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:01.000Z',
      method: 'extension.notification',
      namespace: 'other.namespace',
      type: 'mcp/oauth_request',
      payload: { url: 'https://example.com' },
    });

    handleExtensionNotificationEvent({
      eventId: 'evt-3',
      provider: 'acp',
      threadId,
      createdAt: '2026-07-03T00:00:02.000Z',
      method: 'extension.notification',
      namespace: '_kiro',
      type: 'mcp/oauth_request',
      payload: { url: 'https://example.com/speculative' },
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages ?? []).toHaveLength(0);
  });

  test('claude-code thinking/tokens sets a thinking activity hint with an approximate token detail', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'thinking/tokens',
      payload: { estimatedTokens: 1234, estimatedTokensDelta: 56 },
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.activityHint).toEqual({
      kind: 'thinking',
      detail: '~1.2k tokens',
    });
  });

  test('identical consecutive thinking/tokens hints (rounding to the same detail bucket) trigger exactly one store update', () => {
    const updateChatSpy = vi.spyOn(activeChatsStore, 'updateChat');

    // 1234 and 1240 both round to the same '~1.2k tokens' formatted detail
    // (formatApproxTokens buckets in 0.1k increments at/above 1000 tokens),
    // matching the raw per-delta token counts claude-adapter-events emits.
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'thinking/tokens',
      payload: { estimatedTokens: 1234 },
    });
    handleExtensionNotificationEvent({
      eventId: 'evt-2',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:01.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'thinking/tokens',
      payload: { estimatedTokens: 1240 },
    });

    expect(updateChatSpy).toHaveBeenCalledTimes(1);
    expect(activeChatsStore.getSnapshot()[threadId]?.activityHint).toEqual({
      kind: 'thinking',
      detail: '~1.2k tokens',
    });
  });

  test('a thinking/tokens hint that crosses a formatted-detail bucket still updates the store', () => {
    const updateChatSpy = vi.spyOn(activeChatsStore, 'updateChat');

    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'thinking/tokens',
      payload: { estimatedTokens: 1234 },
    });
    handleExtensionNotificationEvent({
      eventId: 'evt-2',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:01.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'thinking/tokens',
      payload: { estimatedTokens: 1500 },
    });

    expect(updateChatSpy).toHaveBeenCalledTimes(2);
    expect(activeChatsStore.getSnapshot()[threadId]?.activityHint).toEqual({
      kind: 'thinking',
      detail: '~1.5k tokens',
    });
  });

  test('claude-code session/status sets compacting and clears on null', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'session/status',
      payload: { status: 'compacting' },
    });
    expect(activeChatsStore.getSnapshot()[threadId]?.activityHint).toEqual({
      kind: 'compacting',
    });

    handleExtensionNotificationEvent({
      eventId: 'evt-2',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:01.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'session/status',
      payload: { status: null },
    });
    expect(
      activeChatsStore.getSnapshot()[threadId]?.activityHint,
    ).toBeUndefined();
  });

  test('claude-code task/registry stores background tasks; task/settled clears and announces', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'task/registry',
      payload: {
        active: [
          {
            taskId: 'task-1',
            toolCallId: 'toolu-1',
            description: 'Deep research',
            subagentType: 'researcher',
            backgrounded: true,
          },
        ],
      },
    });

    let chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.backgroundTasks).toEqual([
      {
        taskId: 'task-1',
        toolCallId: 'toolu-1',
        description: 'Deep research',
        subagentType: 'researcher',
        workKind: 'agent',
        backgrounded: true,
        // station#1877: the execution-session thread that reported the task,
        // which is what a task-scoped stop has to address.
        sessionThreadId: threadId,
        // #2459: the stop seam the child itself carries (Claude's legacy
        // translator offers the per-task stop), not one inferred from the
        // session thread alone.
        stop: 'provider-task-stop',
      },
    ]);

    handleExtensionNotificationEvent({
      eventId: 'evt-2',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:01.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'task/settled',
      payload: {
        taskId: 'task-1',
        description: 'Deep research',
        status: 'success',
        summary: 'Report written.',
      },
    });

    chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.backgroundTasks).toEqual([]);
    expect(chat?.ephemeralMessages).toHaveLength(1);
    expect(chat?.ephemeralMessages?.[0]?.content).toContain(
      'Background task finished — Deep research',
    );
    expect(chat?.ephemeralMessages?.[0]?.content).toContain('Report written.');
  });

  test('station#1892: the two-terminal sequence announces once, on the settle with the result', () => {
    const settle = (payload: Record<string, unknown>, eventId: string) =>
      handleExtensionNotificationEvent({
        eventId,
        provider: 'claude',
        threadId,
        createdAt: '2026-09-10T00:00:00.000Z',
        method: 'extension.notification',
        namespace: 'claude-code',
        type: 'task/settled',
        payload,
      });

    // Terminal ONE: identity, no result. Announcing this is what produced the
    // empty "Background task finished" the user saw.
    settle(
      {
        taskId: 'task-1',
        toolCallId: 'toolu-1',
        description: 'Investigate the failure',
        backgrounded: true,
        status: 'success',
      },
      'evt-1',
    );
    expect(
      activeChatsStore.getSnapshot()[threadId]?.ephemeralMessages ?? [],
    ).toHaveLength(0);

    // Terminal TWO: the enriched settle the adapter republishes.
    settle(
      {
        taskId: 'task-1',
        toolCallId: 'toolu-1',
        description: 'Investigate the failure',
        backgrounded: true,
        status: 'success',
        summary: 'Traced it to conversationOpenController.',
        outputFile: '/tmp/agent-1.jsonl',
      },
      'evt-2',
    );

    const messages =
      activeChatsStore.getSnapshot()[threadId]?.ephemeralMessages ?? [];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toContain(
      'Background task finished — Investigate the failure',
    );
    expect(messages[0]?.content).toContain(
      'Traced it to conversationOpenController.',
    );
  });

  test('station#1877: a same-turn (non-backgrounded) subagent clears without announcing', () => {
    // The registry now carries every live subagent, so a same-turn Task is
    // present here where it previously was not. Its inline tool part already
    // reports the completion — announcing again would double-report it.
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'task/registry',
      payload: {
        active: [
          {
            taskId: 'task-inline',
            toolCallId: 'toolu-inline',
            description: 'List station state dirs',
            backgrounded: false,
          },
        ],
      },
    });

    expect(
      activeChatsStore.getSnapshot()[threadId]?.backgroundTasks,
    ).toHaveLength(1);

    handleExtensionNotificationEvent({
      eventId: 'evt-2',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:01.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'task/settled',
      payload: {
        taskId: 'task-inline',
        description: 'List station state dirs',
        status: 'success',
        summary: 'List station state dirs',
      },
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.backgroundTasks).toEqual([]);
    expect(chat?.ephemeralMessages ?? []).toHaveLength(0);
  });

  test('claude-code task/settled for an untracked task is silent', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'claude',
      threadId,
      createdAt: '2026-07-23T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'task/settled',
      payload: { taskId: 'task-inline', status: 'success' },
    });

    const chat = activeChatsStore.getSnapshot()[threadId];
    expect(chat?.ephemeralMessages ?? []).toHaveLength(0);
  });

  test('ignores an event for a thread with no active chat', () => {
    handleExtensionNotificationEvent({
      eventId: 'evt-1',
      provider: 'acp',
      threadId: 'thread-does-not-exist',
      createdAt: '2026-07-03T00:00:00.000Z',
      method: 'extension.notification',
      namespace: '_kiro.dev',
      type: 'mcp/oauth_request',
      payload: { url: 'https://example.com' },
    });

    expect(
      activeChatsStore.getSnapshot()['thread-does-not-exist'],
    ).toBeUndefined();
  });
});
