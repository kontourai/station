import {
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  PUBLIC_STATION_HANDSHAKE_PATH,
  REMOTE_AUTH_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { registerControls } from '../commands/chat-controls.js';
import { registerInspection } from '../commands/chat-inspection.js';
import { lookupChat } from '../commands/chat-inspection-summary.js';
import { chatRegistry } from '../commands/chat-mcp-tools.js';

const base = 'http://127.0.0.1:47181';
const visited: string[] = [];
const fork = {
  sourceConversationId: 'a',
  targetConversationId: 'b',
  branchPointTurnId: 't0',
};
const chat = {
  id: 'a',
  source: 'runtime',
  title: 'Investigate',
  privateMetadata: 'omit-this',
  canRename: true,
  forkProvenance: {
    forkedTo: [{ ...fork, targetConversationId: 'hidden' }, fork],
  },
};
const rows: Record<string, object> = {
  a: chat,
  b: {
    id: 'b',
    source: 'store',
    title: 'Fork',
    forkProvenance: { forkedFrom: fork, forkedTo: [] },
  },
  c: {
    id: 'c',
    source: 'runtime',
    title: 'Delegate',
    lifecycleState: 'completed',
  },
};
const turn = {
  turnId: 't1',
  outcome: 'completed',
  toolCalls: [{ tool: 'edit', calls: 1 }],
};
const handoff = {
  predecessorSessionId: 's0',
  sessionId: 's1',
  targetAgentId: 'engineer',
  idempotencyKey: 'omit-this',
};
const ok = (data: unknown) => Response.json({ success: true, data });
let truncated = false;
let hidden = false;
let canContinue = true;
let active = false;
let windowActivity: object | undefined;
let placement: object | undefined;

function fetchChat(url: string) {
  const target = new URL(url);
  const path = target.pathname;
  visited.push(path + target.search);
  if (path === PUBLIC_STATION_HANDSHAKE_PATH)
    return Response.json({
      schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
      environmentId: 'station',
      authentication: {
        scheme: 'bearer',
        protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
      },
      transports: {
        http: REMOTE_AUTH_PROTOCOL_VERSION,
        sse: REMOTE_AUTH_PROTOCOL_VERSION,
        websocket: REMOTE_AUTH_PROTOCOL_VERSION,
      },
      compatibility: {
        serverVersion: '1.0.0',
        protocolVersion: 1,
        minClientProtocol: 1,
      },
      capabilities: { sessionPersonReads: true },
    });
  if (path === '/api/orchestration/delegations')
    return ok({
      tasks: [
        {
          conversationId: 'c',
          parentTaskId: 'b',
          environment: { kind: 'current' },
        },
        {
          conversationId: 'remote',
          parentTaskId: 'a',
          environment: { kind: 'peer' },
        },
      ],
      truncated,
    });
  if (path === '/api/orchestration/session-reads/a/digest')
    return ok({
      session: { conversationId: 'a', sessionId: 's1', turnCount: 11 },
      turns: [turn],
      nextCursor: 'older-runs',
    });
  if (path === '/api/orchestration/conversations/a/event-window')
    return ok({
      conversationId: 'a',
      currentSessionId: 's1',
      watermark: 89,
      nextCursor: 'older-activity',
      session: {
        threadId: 's1',
        provider: 'codex',
        controlMode: 'station-owned',
        conversationActivity: windowActivity,
        durability: placement && { steerPlacement: placement },
        cwd: '/project',
        workspaceIsolation: {
          mode: 'worktree',
          path: '/work',
          branch: 'review',
        },
        resumeCursor: 'omit-this',
      },
      events: [
        {
          sequence: 79,
          event: {
            eventId: 'tool',
            threadId: 's0',
            turnId: 't1',
            method: 'tool.started',
            toolName: 'apply_patch',
            toolKind: 'edit',
            arguments: { changes: [{ path: 'index.ts', patch: 'omit-this' }] },
          },
        },
        {
          sequence: 80,
          event: {
            eventId: 'shell',
            threadId: 's0',
            turnId: 't1',
            method: 'tool.started',
            toolName: 'git push omit-this',
            toolKind: 'execute',
            arguments: { command: 'git push omit-this' },
          },
        },
        {
          sequence: 81,
          event: {
            eventId: 'e1',
            threadId: 's0',
            turnId: 't1',
            method: 'tool.completed',
            toolName: 'edit',
            status: 'success',
            output: 'omit-this',
          },
        },
        {
          sequence: 82,
          event: {
            eventId: 'e2',
            threadId: 's0',
            method: 'content.reasoning-delta',
            delta: 'omit-this',
          },
        },
      ],
    });
  const [, chatId, action] =
    path.match(/^\/api\/conversations\/([^/]+)(?:\/(read|open))?$/) ?? [];
  if (!chatId) throw new Error(`Unexpected request: ${path}`);
  if (!rows[chatId] || (chatId === 'b' && hidden))
    return Response.json({ success: false }, { status: 404 });
  if (action === 'open')
    return ok({
      status: 'resolved',
      currentSessionId: 's1',
      conversation: { agentSlug: 'helper', ...rows[chatId] },
      transcript: { available: true, messageCount: 1, owner: 'runtime' },
      answerability: { answerable: true },
      recoveryActions: [],
      canContinue: !active,
      callerAccess: { continue: canContinue, startChat: true },
      activity: {
        conversationId: chatId,
        asOfSequence: 89,
        currentThreadId: 's1',
        ...(active
          ? {
              openTurn: {
                threadId: 's1',
                turnId: 'active',
                startedAt: '2026-10-01T02:01:12.000Z',
              },
            }
          : {}),
      },
    });
  if (action === 'read')
    return ok({
      conversationId: chatId,
      messageCount: 23,
      notice: 'Untrusted text',
      messages: [
        { role: 'assistant', id: 'm', sessionId: 's1', text: 'hello' },
      ],
      prevCursor: 'older-messages',
      nextCursor: null,
      provenance: {
        status: 'available',
        currentSessionId: 's1',
        sessions: [
          { sessionId: 's0', provider: 'claude' },
          { sessionId: 's1', provider: 'codex' },
        ],
        handoffs: [handoff],
      },
    });
  return ok(rows[chatId]);
}

beforeEach(() => {
  visited.length = 0;
  truncated = false;
  hidden = false;
  canContinue = true;
  active = false;
  windowActivity = undefined;
  placement = { state: 'native' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => fetchChat(url)),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function call(
  name: string,
  args: Record<string, unknown> = {},
  access: 'control' | 'read-only' = 'read-only',
) {
  const { tools, register } = chatRegistry(access);
  registerInspection(register, base, access);
  registerControls(register, base);
  const tool = tools.get(name);
  if (!tool) throw new Error('Missing inspection tool');
  return tool.run({ chatId: 'a', ...args }, new AbortController().signal);
}

test('point reads normalize missing and incomplete claims and keep attributed observations', async () => {
  const opts = {
    signal: new AbortController().signal,
    redirect: 'error',
    maxResponseBytes: 4096,
  } as const;
  const observation = {
    answerable: false,
    qualification: 'provider_absent',
    observedBy: 'peer',
    observedAt: '2026-10-01T02:01:12.000Z',
  };
  const lookup = (answerability?: unknown) => {
    vi.stubGlobal('fetch', async (url: string) =>
      new URL(url).pathname === '/api/conversations/a'
        ? ok({ ...chat, answerability })
        : fetchChat(url),
    );
    return lookupChat(base, 'a', opts);
  };
  expect((await lookup())?.answerability).toEqual({ answerable: true });
  expect((await lookup({ answerable: false }))?.answerability).toEqual({
    answerable: true,
  });
  expect((await lookup(observation))?.answerability).toEqual(observation);
});

test('read_chat defaults to recent messages with bounded text and current workspace', async () => {
  const result = await call('read_chat', { maxCharsPerItem: 3 });
  expect(result).toMatchObject({
    chat: {
      chatId: 'a',
      link: '/?chat=a&dock=open',
      messageCount: 23,
      turnCount: 11,
    },
    workspace: {
      workingDirectory: '/project',
      worktreePath: '/work',
      branch: 'review',
    },
    recentRuns: [{ turnId: 't1', outcome: 'completed' }],
    execution: { currentSessionId: 's1', sessionCount: 2, handoffCount: 1 },
    items: [{ text: 'hel', textTruncated: { originalBytes: 5 } }],
    pagination: { prevCursor: 'older-messages' },
    capabilities: { canRename: false },
  });
  expect(visited).toContain('/api/conversations/a/read?from=end');
  expect(JSON.stringify(result)).not.toContain('omit-this');
});
test('activity preserves the originating execution, event order, outcomes and cursor without raw tool output', async () => {
  const result = await call('read_chat', {
    view: 'activity',
    limit: 2,
    cursor: 'old',
  });
  expect(result).toMatchObject({
    items: [
      { sequence: 79, toolKind: 'edit', files: ['index.ts'] },
      { sequence: 80, tool: 'execute', executable: 'git' },
      { sequence: 81, sessionId: 's0', tool: 'edit', status: 'success' },
      { sequence: 82 },
    ],
    watermark: 89,
    pagination: { nextCursor: 'older-activity' },
  });
  expect(visited).toContain(
    '/api/orchestration/conversations/a/event-window?cursor=old&turnLimit=2',
  );
  expect(JSON.stringify(result)).not.toContain('omit-this');
});
test('runs and digest both use the durable chat and the digest cursor', async () => {
  expect(
    await call('read_chat', { view: 'runs', limit: 2, cursor: 'old' }),
  ).toMatchObject({ items: [turn], pagination: { nextCursor: 'older-runs' } });
  expect(
    await call('get_chat_digest', { turnLimit: 2, cursor: 'old' }),
  ).toMatchObject({ chatId: 'a', turns: [turn] });
  expect(
    visited.filter(
      (p) =>
        p ===
        '/api/orchestration/session-reads/a/digest?turnLimit=2&cursor=old',
    ),
  ).toHaveLength(2);
});
test('session history shows handoffs but does not expose retry keys', async () => {
  const result = await call('read_chat', { view: 'sessions' });
  expect(result).toMatchObject({
    history: { handoffs: [{ predecessorSessionId: 's0', sessionId: 's1' }] },
    items: [{ provider: 'claude' }, { provider: 'codex' }],
  });
  expect(JSON.stringify(result)).not.toContain('omit-this');
});
test('traverse a fork and a delegation in both directions, excluding invisible and remote nodes', async () => {
  const result = await call('get_chat_lineage');
  expect(result).toMatchObject({
    rootChatId: 'a',
    nodes: [
      { chatId: 'b', distance: 1 },
      { chatId: 'c', distance: 2 },
    ],
    edges: [
      { relationship: 'fork', branchPointTurnId: 't0' },
      { relationship: 'subagent', parentChatId: 'b' },
    ],
    nextCursor: null,
  });
  expect(JSON.stringify(result)).not.toMatch(/hidden|remote|omit-this/);
  expect(visited).toContain('/api/conversations/hidden');
  expect(
    await call('get_chat_lineage', { chatId: 'c', direction: 'ancestors' }),
  ).toMatchObject({
    nodes: [{ chatId: 'b' }, { chatId: 'a' }],
    rootChatId: 'a',
  });
});
test('paging rechecks visibility and rejects a continuation when its path becomes unavailable', async () => {
  const page = (await call('get_chat_lineage', { limit: 1 })) as {
    nextCursor: string;
  };
  expect(page.nextCursor).toBeTruthy();
  expect(
    await call('get_chat_lineage', { cursor: page.nextCursor }),
  ).toMatchObject({ nodes: [{ chatId: 'c' }] });
  hidden = true;
  await expect(
    call('get_chat_lineage', { cursor: page.nextCursor }),
  ).rejects.toThrow('Lineage changed');
  expect(await call('get_chat_lineage')).toMatchObject({
    nodes: [],
    edges: [],
  });
});
test('a truncated task inventory never claims a complete graph or a known root', async () => {
  truncated = true;
  const graph = await call('get_chat_lineage', { depth: 1 });
  expect(graph).toMatchObject({
    coverage: 'partial',
    nodes: [{ chatId: 'b' }],
  });
  expect(JSON.stringify(graph)).not.toContain('rootChatId');
});
test('saved chats read messages without a provider and reject runtime-only views', async () => {
  expect(await call('read_chat', { chatId: 'b' })).toMatchObject({
    chat: { source: 'store' },
    lineage: { parentChatId: 'a' },
    items: [{ text: 'hello' }],
  });
  await expect(
    call('read_chat', { chatId: 'b', view: 'activity' }),
  ).rejects.toThrow('Saved chats');
  await expect(call('read_chat', { chatId: 'hidden' })).rejects.toThrow(
    'visible chat',
  );
  expect(visited.some((path) => path.startsWith('/api/orchestration/'))).toBe(
    false,
  );
});

test('control requires the paired caller grant and the current open turn for guidance', async () => {
  expect(await call('read_chat', { view: 'summary' })).toMatchObject({
    capabilities: { canSend: false, canInterrupt: false, canSteer: false },
  });
  expect(await call('read_chat', { view: 'summary' }, 'control')).toMatchObject(
    { capabilities: { canSend: true, canInterrupt: false, canSteer: false } },
  );
  active = true;
  expect(await call('read_chat', { view: 'summary' }, 'control')).toMatchObject(
    {
      chat: { activeTurnId: 'active' },
      capabilities: { canSend: false, canInterrupt: true, canSteer: true },
    },
  );
  canContinue = false;
  expect(await call('read_chat', { view: 'summary' }, 'control')).toMatchObject(
    { capabilities: { canSend: false, canInterrupt: false, canSteer: false } },
  );
});

test('newer activity closes a stale open turn while equal or unrelated snapshots leave the resolved turn in place', async () => {
  active = true;
  const closed = {
    conversationId: 'a',
    currentThreadId: 's1',
    asOfSequence: 90,
  };
  windowActivity = closed;
  expect(await call('read_chat', {}, 'control')).toMatchObject({
    chat: { hasActiveTurn: false },
    capabilities: { canSteer: false, canInterrupt: false },
  });
  for (const override of [{ asOfSequence: 89 }, { conversationId: 'other' }]) {
    windowActivity = { ...closed, ...override };
    expect(await call('read_chat', {}, 'control')).toMatchObject({
      chat: { activeTurnId: 'active' },
      capabilities: { canSteer: true, canInterrupt: true },
    });
  }
  windowActivity = { ...closed, currentThreadId: 's2' };
  expect(await call('read_chat', {}, 'control')).toMatchObject({
    execution: { sessionChanged: true },
    capabilities: { canSend: false, canSteer: false, canInterrupt: false },
  });
});

test('read-only activity follows the window and steering requires a user turn with supported placement', async () => {
  const openTurn = {
    threadId: 's1',
    turnId: 'latest',
    startedAt: '2026-10-01T02:02:12.000Z',
  };
  const latest = {
    conversationId: 'a',
    currentThreadId: 's1',
    asOfSequence: 90,
    openTurn,
  };
  windowActivity = latest;
  expect(await call('read_chat')).toMatchObject({
    chat: { activeTurnId: 'latest', hasActiveTurn: true },
    capabilities: { canSteer: false, canInterrupt: false },
  });
  for (placement of [undefined, { state: 'none' }, { state: 'emulated' }]) {
    expect(await call('read_chat', {}, 'control')).toMatchObject({
      capabilities: { canSend: false, canSteer: false, canInterrupt: true },
    });
  }
  placement = { state: 'emulated', boundary: 'station-observed' };
  expect(await call('read_chat', {}, 'control')).toMatchObject({
    capabilities: { canSend: false, canSteer: true, canInterrupt: true },
  });
  windowActivity = {
    ...latest,
    openTurn: { ...openTurn, trigger: 'provider' },
  };
  expect(await call('read_chat', {}, 'control')).toMatchObject({
    capabilities: { canSend: false, canSteer: false, canInterrupt: true },
  });
});

function attachedHistory(
  status: number,
  mode: string,
  mismatch?: 'conversation' | 'current' | 'thread',
) {
  const chatId = 'external:codex:fixture';
  const point = `/api/conversations/${encodeURIComponent(chatId)}`;
  const windowPath = `/api/orchestration/conversations/${encodeURIComponent(chatId)}/event-window`;
  const fetch = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path === point || path === `${point}/open`)
      return Response.json({ success: false }, { status });
    if (
      path ===
      `/api/orchestration/session-reads/${encodeURIComponent(chatId)}/wait`
    )
      return ok({
        sessionId: chatId,
        state: 'idle',
        eventCursor: 7,
        settled: true,
      });
    if (path === windowPath)
      return ok({
        conversationId: mismatch === 'conversation' ? 'other' : chatId,
        currentSessionId: mismatch === 'current' ? 'other' : chatId,
        events: [],
        session: {
          threadId: mismatch === 'thread' ? 'other' : chatId,
          provider: 'codex',
          controlMode: mode,
          displayTitle: 'Read externally',
          attachedSource: { private: 'omit-this' },
        },
      });
    if (path === `${point}/read`)
      return ok({
        conversationId: chatId,
        access: 'person',
        messageCount: 1,
        messages: [
          { role: 'assistant', id: 'm', sessionId: chatId, text: 'hello' },
        ],
        prevCursor: null,
        nextCursor: null,
        provenance: {
          status: 'available',
          currentSessionId: chatId,
          sessions: [{ sessionId: chatId, provider: 'codex' }],
          handoffs: [],
        },
      });
    if (path.startsWith('/api/orchestration/session-reads/'))
      return Response.json({ success: false }, { status: 404 });
    return fetchChat(url);
  });
  vi.stubGlobal('fetch', fetch);
  return { chatId, fetch, windowPath };
}

test('inspect an attached transcript with no agent detail without inferring control or a lineage root', async () => {
  const { chatId, fetch, windowPath } = attachedHistory(
    404,
    'read-only-attached',
  );
  const result = await call('read_chat', { chatId }, 'control');
  expect(result).toMatchObject({
    chat: {
      chatId,
      engine: 'codex',
      messageCount: 1,
      messageCountSource: 'transcript',
      title: 'Read externally',
    },
    items: [{ text: 'hello' }],
    capabilities: {
      access: 'read-only',
      canRename: false,
      canSend: false,
      canSteer: false,
      canInterrupt: false,
    },
  });
  expect(JSON.stringify(result)).not.toContain('omit-this');
  expect(
    fetch.mock.calls.filter(([url]) => new URL(url).pathname === windowPath),
  ).toHaveLength(1);
  const graph = await call('get_chat_lineage', { chatId });
  expect(graph).toMatchObject({
    chat: { chatId, messageCount: 1, messageCountSource: 'transcript' },
    coverage: 'partial',
    execution: { currentSessionId: chatId },
  });
  expect(graph).not.toHaveProperty('rootChatId');
  expect(
    await lookupChat(base, chatId, {
      signal: new AbortController().signal,
      redirect: 'error',
      maxResponseBytes: 4096,
    }),
  ).toBeNull();
});

test('waiting observes the attached session without extending mode-change access', async () => {
  const { chatId, fetch, windowPath } = attachedHistory(
    404,
    'read-only-attached',
  );
  expect(await call('wait_for_chat', { chatId })).toMatchObject({
    chatId,
    sessionId: chatId,
    sessionChanged: false,
    eventCursor: 7,
    settled: true,
  });
  expect(
    fetch.mock.calls.filter(([url]) => new URL(url).pathname === windowPath),
  ).toHaveLength(1);
  fetch.mockClear();
  await expect(
    call(
      'configure_chat',
      { chatId, configuration: { modeId: 'plan' } },
      'control',
    ),
  ).rejects.toThrow(/no current execution/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each([
  [403, 'read-only-attached', undefined],
  [404, 'station-owned', undefined],
  [404, 'read-only-attached', 'current'],
  [404, 'read-only-attached', 'thread'],
  [404, 'read-only-attached', 'conversation'],
] as const)(
  'refuses an inaccessible or mismatched attached chat (%i, %s, %s)',
  async (status, mode, mismatch) => {
    const { chatId, fetch } = attachedHistory(status, mode, mismatch);
    await expect(call('read_chat', { chatId })).rejects.toThrow(
      mismatch === 'conversation'
        ? /Unexpected chat event window/
        : /visible chat/,
    );
    expect(fetch).toHaveBeenCalledTimes(status === 403 ? 1 : 2);
    fetch.mockClear();
    await expect(call('wait_for_chat', { chatId })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(status === 403 ? 1 : 2);
    expect(
      fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/wait')),
    ).toBe(false);
  },
);
