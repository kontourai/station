import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { runCoreCommand } from '../commands/core.js';
import { pairSavedStation } from '../commands/environment.js';
import { runStationsCommand } from '../commands/profile-command.js';

const fixture = vi.hoisted(() => ({
  base: 'http://127.0.0.1:48211',
  name: 'mcp-test-48211',
  transport: vi.fn(),
  credential: vi.fn(),
  enabled: true,
}));
vi.mock('@modelcontextprotocol/server/stdio', () => ({
  StdioServerTransport: function StdioServerTransport() {
    return fixture.transport();
  },
}));
vi.mock('../commands/profile-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/profile-store.js')>()),
  readProfileStore: () => ({ profiles: [] }),
  findProfile: (name: string) =>
    name === fixture.name
      ? {
          name,
          endpoint: fixture.base,
          credentialRef: { kind: 'station-bearer', id: 'pairing:fixture' },
        }
      : undefined,
}));
vi.mock('../commands/profile-credentials.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../commands/profile-credentials.js')
  >()),
  getProfileCredentialStore: () => ({ get: fixture.credential }),
}));

const calls: Array<{ path: string; body: unknown }> = [];
let client: Client;
const run = (...args: string[]) =>
  runCoreCommand('mcp-clients', [
    'serve',
    `--station=${fixture.name}`,
    ...args,
  ]);
const call = (name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args });
beforeEach(() => {
  fixture.enabled = true;
  fixture.credential.mockReset().mockReturnValue('paired-only');
  calls.length = 0;
  vi.stubEnv('STATION_API_CREDENTIAL', 'ambient');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const target = new URL(url);
      expect(target.origin).toBe(fixture.base);
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer paired-only',
      );
      const path = target.pathname + target.search;
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      const ok = (data: unknown) => Response.json({ success: true, data });
      if (path === '/api/feature-previews')
        return ok([{ id: 'conversation-mcp', enabled: fixture.enabled }]);
      calls.push({ path, body });
      if (target.pathname === '/agents/helper/conversations')
        return ok({
          items: [{ id: 'earlier', privateField: 'omit' }],
          hasMore: true,
          nextCursor: 'next',
        });
      if (path.startsWith('/api/conversations/one/read'))
        return ok({
          conversationId: 'one',
          messages: [{ text: 'hello' }],
          prevCursor: 'older',
        });
      if (path.startsWith('/api/orchestration/chat'))
        return ok({
          conversationId: 'one',
          sessionId: 'ses',
          providerTurnId: 'turn',
        });
      if (path === '/api/orchestration/commands')
        return ok({ outcome: 'accepted' });
      return Response.json(
        { success: false, error: 'private server error' },
        { status: 403 },
      );
    }),
  );
});
afterEach(async () => {
  await client?.close();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
async function connect(...args: string[]) {
  const [c, s] = InMemoryTransport.createLinkedPair();
  fixture.transport.mockReturnValue(s);
  await run(...args);
  client = new Client({ name: 'station-test', version: '1' });
  await client.connect(c);
}
test('a new read-only profile asks Station for just orchestration read', async () => {
  const requestAccess = vi.fn().mockRejectedValue(new Error('end of request'));
  await expect(
    runStationsCommand(
      ['add', 'dedicated', fixture.base, '--pair', '--read-only'],
      {
        pair: (input) => pairSavedStation(input, { requestAccess }),
      },
    ),
  ).rejects.toThrow(/Could not request device access/);
  expect(requestAccess).toHaveBeenCalledWith(
    expect.objectContaining({ scope: 'orchestration:read' }),
  );
  await expect(
    runStationsCommand([
      'add',
      fixture.name,
      fixture.base,
      '--pair',
      '--read-only',
    ]),
  ).rejects.toThrow(/new Station name/);
});
test('each read-only request gets its own identity and refuses an expanded grant before saving', async () => {
  const requestAccess = vi
    .fn()
    .mockResolvedValue({
      offerId: 'offer',
      proof: 'proof',
      requestId: 'request',
      matchNumber: '123456',
      expiresAt: Date.now() + 60000,
    });
  const exchangePairing = vi
    .fn()
    .mockResolvedValue({
      credential: 'example',
      device: { scope: 'orchestration:read orchestration:operate' },
    });
  const set = vi.fn();
  for (const name of ['first', 'second']) {
    await expect(
      pairSavedStation(
        { name, endpoint: fixture.base, readOnly: true },
        {
          stdout: vi.fn(),
          requestAccess,
          exchangePairing,
          credentialStore: {
            get: vi.fn(),
            status: vi.fn(),
            delete: vi.fn(),
            set,
          },
        },
      ),
    ).rejects.toThrow(/did not confirm read-only/);
  }
  const ids = requestAccess.mock.calls.map(([req]) => req.clientInstanceId);
  expect(ids).toEqual([expect.any(String), expect.any(String)]);
  expect(ids[0]).not.toBe(ids[1]);
  expect(
    exchangePairing.mock.calls.map(([req]) => req.clientInstanceId),
  ).toEqual(ids);
  expect(set).not.toHaveBeenCalled();
});
test('requires a paired profile and live preview before opening stdio', async () => {
  await expect(run('--credential=override')).rejects.toThrow(
    /Pair a separate device/,
  );
  expect(fixture.credential).not.toHaveBeenCalled();
  fixture.enabled = false;
  await expect(run()).rejects.toThrow(/feature_preview_disabled/);
  expect(fixture.transport).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
});
test('read-only excludes direct writes, reads a page, and honors live withdrawal', async () => {
  await connect();
  const tools = (await client.listTools()).tools;
  expect(tools).toHaveLength(8);
  expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  await expect(
    call('send_message', {
      conversationId: 'one',
      message: 'change',
      clientTurnId: 'key',
    }),
  ).rejects.toThrow(/Unknown tool/);
  const result = await call('read_conversation', {
    conversationId: 'one',
    limit: 2,
  });
  expect(result.content[0]).toMatchObject({
    text: expect.stringContaining('older'),
  });
  expect(calls).toEqual([
    { path: '/api/conversations/one/read?from=end&limit=2', body: undefined },
  ]);
  fixture.enabled = false;
  expect((await client.listTools()).tools).toEqual([]);
  expect(
    await call('read_conversation', { conversationId: 'one' }),
  ).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('feature_preview_disabled') }],
  });
  expect(calls).toHaveLength(1);
});
test('older chats page independently by agent and source', async () => {
  await connect();
  await expect(call('list_conversations', { source: 'store' })).rejects.toThrow(
    /source requires agentSlug/,
  );
  for (const source of ['store', 'runtime']) {
    const result = await call('list_conversations', {
      agentSlug: 'helper',
      source,
      cursor: 'older+',
      limit: 2,
    });
    expect(result.content[0]).toEqual({
      type: 'text',
      text: JSON.stringify({
        hasMore: true,
        nextCursor: 'next',
        items: [{ id: 'earlier', agentSlug: 'helper' }],
      }),
    });
  }
  expect(calls.map((c) => c.path)).toEqual([
    '/agents/helper/conversations?source=store&cursor=older%2B&limit=2',
    '/agents/helper/conversations?source=runtime&cursor=older%2B&limit=2',
  ]);
});
test('control sends only typed chat commands and targets an observed turn', async () => {
  await connect('--access=control');
  expect((await client.listTools()).tools).toHaveLength(12);
  const input = { message: 'go', clientTurnId: 'unique' };
  await expect(
    call('start_conversation', {
      ...input,
      agentSlug: 'helper',
      setApprovalMode: 'never',
    }),
  ).rejects.toThrow(/Invalid tool arguments/);
  for (const [name, args] of [
    [
      'start_conversation',
      { ...input, agentSlug: 'helper', projectSlug: 'sample' },
    ],
    ['send_message', { ...input, conversationId: 'one' }],
    [
      'steer_turn',
      {
        message: 'wait',
        sessionId: 'ses',
        turnId: 'turn',
        clientInputId: 'once',
      },
    ],
    ['interrupt_turn', { sessionId: 'ses', turnId: 'turn' }],
  ] as const)
    expect((await call(name, args)).isError).not.toBe(true);
  expect(calls).toEqual([
    {
      path: '/api/orchestration/chat',
      body: {
        ...input,
        target: {
          agent: 'helper',
          workspace: { kind: 'project', projectSlug: 'sample' },
        },
      },
    },
    { path: '/api/orchestration/chat/one/continue', body: input },
    {
      path: '/api/orchestration/commands',
      body: {
        type: 'steerTurnOnce',
        threadId: 'ses',
        turnId: 'turn',
        input: 'wait',
        clientInputId: 'once',
      },
    },
    {
      path: '/api/orchestration/commands',
      body: { type: 'interruptTurn', threadId: 'ses', turnId: 'turn' },
    },
  ]);
  const refused = await call('list_projects');
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused)).not.toContain('private server error');
  fixture.enabled = false;
  expect(
    (await call('send_message', { ...input, conversationId: 'one' })).isError,
  ).toBe(true);
  expect(calls).toHaveLength(5);
});
