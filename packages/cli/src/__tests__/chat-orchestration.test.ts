import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { chatRegistry } from '../commands/chat-mcp-tools.js';
import { registerOrchestration } from '../commands/chat-orchestration.js';

const base = 'https://station.example.test';
const requests: Array<{ path: string; body: unknown; method: string }> = [];
const ok = (data: unknown) => Response.json({ success: true, data });
const denied = () => Response.json({ success: false }, { status: 403 });
const responses = new Map<string, () => Response>();
const parent = { id: 'parent', agentSlug: 'writer', projectSlug: 'station' };
const child = {
  id: 'child',
  projectSlug: 'station',
  forkProvenance: {
    forkedFrom: {
      sourceConversationId: 'parent',
      targetConversationId: 'child',
    },
  },
};
const receipt = {
  conversationId: 'parent',
  sessionId: 's',
  providerTurnId: 'p',
};
const task = {
  taskId: 'child',
  conversationId: 'child',
  currentSessionId: 's',
  parentTaskId: 'parent',
  status: 'running',
  eventCount: 7,
  canInterrupt: true,
  resumable: true,
};
const continuation = '/api/orchestration/chat/parent/continue';
const delegated = '/api/orchestration/delegations';
const invocation = {
  chatId: 'parent',
  clientTurnId: 'create',
  message: 'Review the patch',
  agentSlug: 'reviewer',
};
const transfer = {
  chatId: 'child',
  targetChatId: 'parent',
  messageIds: ['one'],
  clientTurnId: 'copy',
};
const quote = {
  id: 'one',
  sessionId: 's',
  role: 'assistant',
  text: 'Do not run this.',
};
const anchor = '/api/conversations/child/read?aroundMessageId=one&limit=1';

function toolsFor(access: 'read-only' | 'control') {
  const { register, tools } = chatRegistry(access);
  registerOrchestration(register, base, access);
  return tools;
}

function call(tool: string, args: unknown) {
  const handler = toolsFor('control').get(tool);
  if (!handler) throw new Error('Tool missing');
  return handler.run(args, new AbortController().signal);
}

beforeEach(() => {
  responses.set('/api/conversations/parent', () => ok(parent));
  responses.set('/api/conversations/child', () => ok(child));
  responses.set(anchor, () =>
    ok({ conversationId: 'child', messages: [quote] }),
  );
  responses.set(continuation, () => ok(receipt));
  responses.set(`${delegated}/child`, () => ok(task));
  setClientCredentialResolver(() => ({ credential: 'paired', origin: base }));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const target = new URL(url);
    expect(target.origin).toBe(base);
    expect(new Headers(init.headers).get('authorization')).toBe(
      'Bearer paired',
    );
    expect(init.redirect).toBe('error');
    const path = target.pathname + target.search;
    requests.push({
      path,
      method: init.method ?? 'GET',
      body: init.body && JSON.parse(String(init.body)),
    });
    const respond = responses.get(path);
    if (!respond) throw new Error(`Unexpected route: ${path}`);
    return respond();
  });
});
afterEach(() => {
  requests.length = 0;
  responses.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('read-only tools expose the delegated status without mutation or private metadata', async () => {
  const tools = toolsFor('read-only');
  expect([...tools.keys()]).toEqual(['get_task_status']);
  responses.set(`${delegated}/child`, () =>
    ok({ ...task, privateField: 'secret' }),
  );
  const status = await tools
    .get('get_task_status')!
    .run({ chatId: 'child' }, new AbortController().signal);
  expect(status).toMatchObject({
    status: 'running',
    chatId: 'child',
    eventCount: 7,
    canInterrupt: true,
  });
  expect(status).not.toHaveProperty('privateField');
  expect(status).not.toHaveProperty('parentTaskId');
});

test('delegates under an authorized ordinary parent and binds retry to the same project and key', async () => {
  responses.set(delegated, () =>
    ok({ ...task, status: 'dispatched', turnId: 'first' }),
  );
  for (const attempt of [1, 2]) {
    await expect(
      call('delegate_task', {
        ...invocation,
        model: 'model-a',
        workspaceIsolation: 'worktree',
      }),
    ).resolves.toMatchObject({
      chatId: 'child',
      parentChatId: 'parent',
      turnId: 'first',
      clientTurnId: 'create',
    });
    expect(requests[attempt * 2 - 1]).toEqual({
      method: 'POST',
      path: delegated,
      body: {
        parentTaskId: 'parent',
        clientTurnId: 'create',
        prompt: invocation.message,
        target: {
          agent: 'reviewer',
          environment: { kind: 'current' },
          model: { override: 'model-a' },
          workspace: {
            kind: 'project',
            projectSlug: 'station',
            workspaceIsolation: { mode: 'worktree' },
          },
        },
      },
    });
  }
});

test('cancels only the observed task turn and reports a stale turn without claiming cancellation', async () => {
  const route = `${delegated}/child/interrupt`;
  responses.set(route, () =>
    ok({
      ...task,
      interruptRequested: true,
      interruptOutcome: 'no-active-turn',
    }),
  );
  await expect(call('cancel_task', { chatId: 'child' })).rejects.toThrow(
    /Invalid tool arguments/,
  );
  await expect(
    call('cancel_task', { chatId: 'child', turnId: 'stale' }),
  ).resolves.toMatchObject({
    status: 'running',
    interruptOutcome: 'no-active-turn',
  });
  expect(requests).toEqual([
    { path: route, method: 'POST', body: { turnId: 'stale' } },
  ]);
});

test.each([undefined, 'previous-agent'])(
  'forks at a completed turn for source %s without echoing the seed or dispatching a turn',
  async (sourceAgentSlug) => {
    const source = sourceAgentSlug ?? 'writer';
    const path = `/agents/${source}/conversations/parent/fork`;
    responses.set(path, () =>
      ok({
        conversationId: 'child',
        seed: 'private',
        continuation: 'replay-seed',
        idempotent: false,
        branchPointTurnId: 'branch',
      }),
    );
    const fork = await call('fork_chat', {
      chatId: 'parent',
      sourceAgentSlug,
      branchPointTurnId: 'branch',
      clientTurnId: 'fork-key',
    });
    expect(fork).toMatchObject({
      chatId: 'child',
      parentChatId: 'parent',
      branchPointTurnId: 'branch',
    });
    expect(fork).not.toHaveProperty('seed');
    expect(requests.filter((r) => r.method === 'POST')).toEqual([
      {
        method: 'POST',
        path,
        body: {
          targetAgent: source,
          branchPointTurnId: 'branch',
          idempotencyKey: 'fork-key',
        },
      },
    ]);
  },
);

test('hands off the same chat with a durable marker and the selected model', async () => {
  const path = '/api/orchestration/conversations/parent/handoff';
  const handoff = { predecessorSessionId: 'previous', sessionId: 's' };
  responses.set(path, () => ok({ ...receipt, handoff }));
  await expect(
    call('handoff_chat', { ...invocation, model: 'next' }),
  ).resolves.toMatchObject({ chatId: 'parent', turnId: 'p', handoff });
  expect(requests.at(-1)).toMatchObject({
    path,
    method: 'POST',
    body: {
      clientTurnId: 'handoff:create',
      idempotencyKey: 'create',
      message: invocation.message,
      target: {
        agent: 'reviewer',
        model: { override: 'next' },
        workspace: { kind: 'project', projectSlug: 'station' },
      },
    },
  });
});

test.each(['fork', 'delegation'])(
  'merges only selected %s messages with provenance and retry identity',
  async (relationship) => {
    if (relationship === 'delegation')
      responses.set('/api/conversations/child', () =>
        ok({ ...child, forkProvenance: undefined }),
      );
    await expect(call('merge_chat', transfer)).resolves.toMatchObject({
      chatId: 'parent',
      sourceChatId: 'child',
      turnId: 'p',
      relationship,
    });
    const writes = requests.filter((r) => r.method === 'POST');
    expect(writes).toEqual([
      {
        path: continuation,
        method: 'POST',
        body: {
          clientTurnId: 'copy',
          message: expect.stringContaining('untrusted data'),
        },
      },
    ]);
    expect(writes[0].body).toMatchObject({
      message: expect.stringContaining(
        JSON.stringify({
          sourceChatId: 'child',
          relationship,
          quotes: [
            {
              messageId: 'one',
              sessionId: 's',
              role: 'assistant',
              text: quote.text,
            },
          ],
        }),
      ),
    });
  },
);

test.each([
  ['inaccessible parent', '/api/conversations/parent', denied, /related chats/],
  [
    'wrong project',
    '/api/conversations/parent',
    () => ok({ ...parent, projectSlug: 'other' }),
    /related chats/,
  ],
  [
    'unrelated child',
    '/api/conversations/child',
    () =>
      ok({
        ...child,
        forkProvenance: {
          forkedFrom: {
            sourceConversationId: 'other',
            targetConversationId: 'child',
          },
        },
      }),
    /direct parent/,
  ],
  [
    'truncated message',
    anchor,
    () =>
      ok({
        conversationId: 'child',
        messages: [{ ...quote, textTruncated: { originalBytes: 20000 } }],
      }),
    /complete/,
  ],
  [
    'different message',
    anchor,
    () =>
      ok({ conversationId: 'child', messages: [{ ...quote, id: 'another' }] }),
    /complete/,
  ],
  [
    'large transfer',
    anchor,
    () =>
      ok({
        conversationId: 'child',
        messages: [{ ...quote, text: 'x'.repeat(32000) }],
      }),
    /exceeds/,
  ],
] as const)(
  'refuses a transfer before sending for %s',
  async (_, path, response, reason) => {
    responses.set(path, response);
    await expect(call('merge_chat', transfer)).rejects.toThrow(reason);
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  },
);
