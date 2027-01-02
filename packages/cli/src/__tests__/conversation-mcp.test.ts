import {
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  PUBLIC_STATION_HANDSHAKE_PATH,
  REMOTE_AUTH_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-sdk/authority-observation';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { runCoreCommand } from '../commands/core.js';
import { pairSavedStation } from '../commands/environment.js';
import { runStationsCommand } from '../commands/profile-command.js';

const fixture = vi.hoisted(() => ({
  remote: 'https://remote.example.test',
  base: 'http://127.0.0.1:48211',
  name: 'mcp-test-48211',
  transport: vi.fn(),
  credential: vi.fn(),
  catalog: {} as Record<string, boolean> | null,
  operate: true,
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
    name === 'remote'
      ? {
          name,
          endpoint: fixture.remote,
          credentialRef: { kind: 'station-bearer', id: 'pairing:remote' },
        }
      : name === fixture.name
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

function deviceAuthority() {
  return Response.json({
    schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
    environmentId: 'station',
    principal: { kind: 'human', id: 'human:test:user' },
    grant: {
      kind: 'device',
      deviceId: 'device',
      grantedScopes: fixture.operate
        ? ['orchestration:read', 'orchestration:operate']
        : ['orchestration:read'],
    },
  });
}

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
function catalogResponse() {
  if (!fixture.catalog) return null;
  return Object.entries(fixture.catalog).map(([id, enabled]) => ({
    id,
    enabled,
  }));
}

beforeEach(() => {
  fixture.remote = 'https://remote.example.test';
  fixture.catalog = {};
  fixture.operate = true;
  fixture.credential.mockReset().mockReturnValue('paired-only');
  calls.length = 0;
  vi.stubEnv('STATION_API_CREDENTIAL', 'ambient');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const target = new URL(url);
      expect(target.origin).toBe(fixture.base);
      if (target.pathname === PUBLIC_STATION_HANDSHAKE_PATH)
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

      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer paired-only',
      );
      const path = target.pathname + target.search;
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      const ok = (data: unknown) => Response.json({ success: true, data });
      if (path === '/api/feature-previews') return ok(catalogResponse());
      if (path === '/api/auth/authority') return deviceAuthority();
      calls.push({ path, body });
      if (target.pathname === '/agents/helper/conversations')
        return ok({
          items: [{ id: 'earlier', privateField: 'omit' }],
          hasMore: true,
          nextCursor: 'next',
        });
      if (path === '/api/conversations/one/open')
        return ok({
          status: 'resolved',
          conversation: { id: 'one', agentSlug: 'helper', title: 'Sample' },
          canContinue: false,
          answerability: { answerable: true },
          recoveryActions: [],
          transcript: { available: true, owner: 'runtime', messageCount: 1 },
          currentSessionId: 'ses',
          activity: { openTurn: { threadId: 'ses', turnId: 'turn' } },
        });
      if (target.pathname === '/api/conversations/legacy')
        return ok({ id: 'legacy', agentSlug: 'helper', titleSource: 'user' });
      if (target.pathname === '/api/conversations/one')
        return ok({
          id: 'one',
          agentSlug: 'helper',
          titleSource: 'user',
          canRename: target.searchParams.get('includeWorkspace') === 'true',
        });
      if (
        path === '/agents/helper/conversations/one' &&
        init.method === 'PATCH'
      )
        return ok({ title: body.title, privateField: 'omit' });
      if (path === '/api/conversations/one/work-state' && init.method === 'PUT')
        return ok({});
      if (path === '/api/conversations/work-state')
        return ok({
          snoozeSnapshot: 7,
          snoozes: { one: { until: null, revision: 4 } },
        });
      if (path === '/api/orchestration/sessions/ses/engine-mode')
        return ok({ state: 'applied', modeId: 'plan' });
      if (path.startsWith('/api/orchestration/session-reads/ses/wait?'))
        return ok({
          sessionId: 'ses',
          state: 'running',
          timedOut: true,
          settled: false,
          eventCursor: 4,
          openTurnId: 'turn',
        });
      if (path.startsWith('/api/conversations/one/read'))
        return ok({
          conversationId: 'one',
          messages: [{ text: 'hello' }],
          prevCursor: 'older',
        });
      if (path === '/api/orchestration/chat' && body.whenBusy === 'queue')
        return Response.json(
          {
            success: true,
            data: {
              outcome: 'queued',
              clientTurnId: body.clientTurnId,
              entry: { state: 'queued' },
            },
          },
          { status: 202 },
        );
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
  const requestAccess = vi.fn().mockResolvedValue({
    offerId: 'offer',
    proof: 'proof',
    requestId: 'request',
    matchNumber: '123456',
    expiresAt: Date.now() + 60000,
  });
  const exchangePairing = vi.fn().mockResolvedValue({
    credential: 'example',
    device: { scope: 'orchestration:read orchestration:operate' },
  });
  const set = vi.fn();
  const onMatchNumber = vi.fn();
  for (const name of ['first', 'second']) {
    await expect(
      pairSavedStation(
        { name, endpoint: fixture.base, readOnly: true },
        {
          stdout: vi.fn(),
          onMatchNumber,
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
  expect(onMatchNumber.mock.calls).toEqual([['123456'], ['123456']]);
  const ids = requestAccess.mock.calls.map(([req]) => req.clientInstanceId);
  expect(ids).toEqual([expect.any(String), expect.any(String)]);
  expect(ids[0]).not.toBe(ids[1]);
  expect(
    exchangePairing.mock.calls.map(([req]) => req.clientInstanceId),
  ).toEqual(ids);
  expect(set).not.toHaveBeenCalled();
});
test('requires a paired profile and a Station that answers before opening stdio', async () => {
  await expect(run('--credential=override')).rejects.toThrow(
    /Pair a separate device/,
  );
  expect(fixture.credential).not.toHaveBeenCalled();
  fixture.catalog = null;
  await expect(run()).rejects.toThrow(/station_unavailable/);
  expect(fixture.transport).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
});
test('list, search, read and lineage advertise the same chat summary', async () => {
  await connect();
  const { tools } = await client.listTools();
  const fields = (name: string) =>
    z
      .record(z.string(), z.unknown())
      .parse(
        tools.find((tool) => tool.name === name)?.outputSchema?.properties,
      );
  const chat = fields('read_chat').chat;
  expect(chat).toMatchObject({
    properties: {
      chatId: { type: 'string' },
      source: { type: 'string' },
      archived: { type: 'boolean' },
      delegated: { type: 'boolean' },
    },
  });
  expect(fields('list_chats').chats).toMatchObject({ items: chat });
  expect(fields('search_chats').matches).toMatchObject({ items: chat });
  expect(fields('get_chat_lineage')).toMatchObject({
    chat,
    nodes: { items: chat },
  });
});

test('read-only excludes direct writes, reads a page, and honors live withdrawal', async () => {
  await connect();
  const tools = (await client.listTools()).tools;
  expect(tools.map((t) => t.name).sort()).toEqual(
    [
      'list_agents',
      'list_projects',
      'read_agent',
      'read_project',
      'list_sessions',
      'list_conversations',
      'read_conversation',
      'search_conversations',
      'get_session_digest',
      'wait_for_session',
      'list_chats',
      'search_chats',
      'get_chat_lineage',
      'read_chat',
      'get_chat_digest',
      'wait_for_chat',
      'get_task_status',
    ].sort(),
  );
  expect(tools.every((t) => t.outputSchema?.type === 'object')).toBe(true);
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
  // The same CLI also connects to hosts that still offer the switch.
  fixture.catalog = { 'conversation-mcp': false };
  expect((await client.listTools()).tools).toEqual([]);
  expect(
    await call('read_conversation', { conversationId: 'one' }),
  ).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('station_unavailable') }],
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
test('an unavailable device observation leaves history readable and blocks cached writes', async () => {
  const fetchWithGrant = globalThis.fetch;
  let available = true;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    !available && new URL(url).pathname === '/api/auth/authority'
      ? Response.json({ error: 'unavailable' }, { status: 503 })
      : fetchWithGrant(url, init),
  );
  await connect('--access=control');
  expect(
    (await client.listTools()).tools.some((t) => t.name === 'send_message'),
  ).toBe(true);
  available = false;
  expect(
    (
      await call('send_message', {
        chatId: 'one',
        message: 'do not send',
        clientTurnId: 'blocked',
      })
    ).isError,
  ).toBe(true);
  expect(calls).toEqual([]);
  const tools = (await client.listTools()).tools;
  expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
  expect(tools.some((tool) => tool.name === 'read_conversation')).toBe(true);
  expect(
    (await call('read_conversation', { conversationId: 'one', limit: 2 }))
      .isError,
  ).not.toBe(true);
});

test('control sends only typed chat commands and targets an observed turn', async () => {
  await connect('--access=control');
  const tools = (await client.listTools()).tools;
  expect(
    tools
      .filter((t) => !t.annotations?.readOnlyHint)
      .map((t) => t.name)
      .sort(),
  ).toEqual(
    [
      'start_conversation',
      'steer_turn',
      'interrupt_turn',
      'start_chat',
      'send_message',
      'steer_chat',
      'interrupt_chat',
      'update_chat',
      'configure_chat',
      'delegate_task',
      'cancel_task',
      'fork_chat',
      'merge_chat',
      'handoff_chat',
    ].sort(),
  );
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
  fixture.catalog = null;
  expect(
    (await call('send_message', { ...input, conversationId: 'one' })).isError,
  ).toBe(true);
  expect(calls).toHaveLength(5);
});

test('rejects ambiguous, insecure and duplicate selections before keyring lookup', async () => {
  for (const value of [
    'remote',
    'remote:admin',
    'remote:control:extra',
    fixture.name + ':control',
    'absent:read-only',
  ])
    await expect(run('--include=' + value)).rejects.toThrow(
      /Pair a separate device/,
    );
  for (const base of [
    'http://remote.example.test',
    'https://other.test/path',
    fixture.base,
  ]) {
    fixture.remote = base;
    await expect(run('--include=remote:control')).rejects.toThrow(
      /Pair a separate device/,
    );
  }
  expect(fixture.credential).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test('scopes searches, writes and withdrawal independently across local and HTTPS Stations', async () => {
  fixture.credential.mockImplementation(({ id }) =>
    id === 'pairing:remote' ? 'remote-only' : 'local-only',
  );
  const traffic: Array<[string, string, string | null]> = [];
  let online = true;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { origin, pathname } = new URL(url);
    const remote = origin === fixture.remote;
    traffic.push([
      origin,
      pathname,
      new Headers(init.headers).get('authorization'),
    ]);
    if (remote && !online) throw new Error('sensitive network failure');
    const ok = (data: unknown) => Response.json({ success: true, data });
    if (pathname === '/api/feature-previews')
      return ok(remote ? catalogResponse() : []);
    if (pathname === '/api/auth/authority') return deviceAuthority();
    if (pathname === '/api/search')
      return ok({
        version: UNIFIED_SEARCH_V1,
        state: 'complete',
        results: [],
        sources: [
          {
            providerId: 'station.messages',
            owner: { kind: 'station', stationId: remote ? 'win' : 'mac' },
            state: 'available',
          },
        ],
      });
    if (pathname === '/api/orchestration/chat/one/continue')
      return ok({
        conversationId: 'one',
        sessionId: 'ses',
        providerTurnId: 'turn',
      });
    throw new Error('unexpected route');
  });
  await connect('--include=remote:control');
  const tools = (await client.listTools()).tools;
  const schema = tools.find((t) => t.name === 'send_message')?.inputSchema;
  expect(schema?.required).toContain('stationId');
  expect(schema?.properties?.stationId).toMatchObject({ enum: ['remote'] });
  const search = () => call('search_stations', { query: 'release' });
  const [listing, page] = await Promise.all([call('list_stations'), search()]);
  const content = (result: typeof listing) => {
    const first = result.content[0];
    if (first.type !== 'text') throw new Error('Expected a text result');
    return JSON.parse(first.text);
  };
  expect(listing.structuredContent).toEqual({ items: content(listing) });
  expect(content(listing)).toEqual([
    {
      stationId: fixture.name,
      access: 'read-only',
      effectiveAccess: 'read-only',
      available: true,
    },
    {
      stationId: 'remote',
      access: 'control',
      effectiveAccess: 'control',
      available: true,
    },
  ]);
  expect(content(page)).toMatchObject([
    {
      stationId: fixture.name,
      result: { sources: [{ owner: { stationId: 'mac' } }] },
    },
    {
      stationId: 'remote',
      result: { sources: [{ owner: { stationId: 'win' } }] },
    },
  ]);
  const send = (stationId?: string) =>
    call('send_message', {
      stationId,
      conversationId: 'one',
      message: 'hello',
      clientTurnId: 'once',
    });
  for (const target of [undefined, 'unknown', fixture.name])
    await expect(send(target)).rejects.toThrow(/stationId|Unknown tool/);
  expect((await send('remote')).isError).not.toBe(true);
  fixture.operate = false;
  expect(content(await call('list_stations'))[1]).toMatchObject({
    access: 'control',
    effectiveAccess: 'read-only',
    available: true,
  });
  expect(
    (await client.listTools()).tools.some((t) => t.name === 'send_message'),
  ).toBe(false);
  expect((await send('remote')).isError).toBe(true);
  fixture.operate = true;
  fixture.catalog = null;
  expect((await send('remote')).isError).toBe(true);
  expect(
    (await client.listTools()).tools.some((t) => t.name === 'send_message'),
  ).toBe(false);
  online = false;
  expect(content(await search())).toMatchObject([
    { stationId: fixture.name, result: { state: 'complete' } },
    { stationId: 'remote', error: 'Station unavailable or access denied.' },
  ]);
  expect(traffic.filter(([, path]) => path.includes('/continue'))).toEqual([
    [
      fixture.remote,
      '/api/orchestration/chat/one/continue',
      'Bearer remote-only',
    ],
  ]);
  for (const [origin, , auth] of traffic)
    expect(auth).toBe(
      origin === fixture.base ? 'Bearer local-only' : 'Bearer remote-only',
    );
});

test('chat controls follow the current execution, preserve retry keys and reject a superseded observation', async () => {
  await connect('--access=control');
  await client.listTools();
  const input = { message: 'Investigate', clientTurnId: 'first' };
  const started = await call('start_chat', {
    agentSlug: 'helper',
    model: 'sample',
    ...input,
  });
  expect(started.structuredContent).toMatchObject({
    chatId: 'one',
    clientTurnId: 'first',
    turnId: 'turn',
  });
  expect(calls[0].body).toMatchObject({
    target: { agent: 'helper', model: { override: 'sample' } },
    ...input,
  });
  const seen = await call('wait_for_chat', { chatId: 'one', timeoutMs: 10 });
  expect(seen.structuredContent).toMatchObject({
    sessionId: 'ses',
    eventCursor: 4,
    openTurnId: 'turn',
    timedOut: true,
    settled: false,
  });
  expect(
    (
      await call('wait_for_chat', {
        chatId: 'one',
        sessionId: 'stale',
        afterEventCursor: 4,
      })
    ).structuredContent,
  ).toEqual({ chatId: 'one', sessionId: 'ses', sessionChanged: true });
  const active = { chatId: 'one', sessionId: 'ses', turnId: 'turn' };
  await expect(
    call('interrupt_chat', { ...active, turnId: 'old' }),
  ).rejects.toThrow(/no longer current/);
  await expect(
    call('steer_chat', {
      ...active,
      sessionId: 'old',
      clientInputId: 'second',
      message: 'guide',
    }),
  ).rejects.toThrow(/no longer current/);
  expect(calls.filter((c) => c.path.endsWith('/commands'))).toEqual([]);
  expect(
    (
      await call('steer_chat', {
        ...active,
        clientInputId: 'second',
        message: 'guide',
      })
    ).structuredContent,
  ).toMatchObject({ chatId: 'one', clientInputId: 'second' });
  expect(
    (await call('interrupt_chat', active)).structuredContent,
  ).toMatchObject({ ...active, result: { outcome: 'accepted' } });
  expect(
    calls.filter((c) => c.path.endsWith('/commands')).map((c) => c.body),
  ).toEqual([
    {
      type: 'steerTurnOnce',
      threadId: 'ses',
      turnId: 'turn',
      clientInputId: 'second',
      input: 'guide',
    },
    { type: 'interruptTurn', threadId: 'ses', turnId: 'turn' },
  ]);
});

test('send_message selects one chat and reports an accepted busy queue without retrying', async () => {
  await connect('--access=control');
  const args = { chatId: 'one', clientTurnId: 'unique', message: 'Next step' };
  await expect(
    call('send_message', { ...args, conversationId: 'different' }),
  ).rejects.toThrow(/exactly one/);
  expect(calls).toEqual([]);
  expect(
    (await call('send_message', { ...args, whenBusy: 'queue' }))
      .structuredContent,
  ).toMatchObject({ chatId: 'one', outcome: 'queued', clientTurnId: 'unique' });
  expect(calls.filter((c) => c.body)).toEqual([
    {
      path: '/api/orchestration/chat',
      body: {
        conversationId: 'one',
        target: { agent: 'helper' },
        message: args.message,
        clientTurnId: args.clientTurnId,
        whenBusy: 'queue',
      },
    },
  ]);
});

test('chat settings change one property at a time and retain snooze concurrency and manual title protection', async () => {
  await connect('--access=control');
  await client.listTools();
  const update = (change: unknown) =>
    call('update_chat', { chatId: 'one', change });
  await expect(
    call('update_chat', {
      chatId: 'legacy',
      change: { title: 'New', replaceManualTitle: true },
    }),
  ).rejects.toThrow(/rename access/);
  await expect(update({ title: 'New' })).rejects.toThrow(/replaceManualTitle/);
  await expect(update({ settled: true, pinned: true })).rejects.toThrow(
    /Invalid tool/,
  );
  expect(
    (await update({ title: 'New', replaceManualTitle: true }))
      .structuredContent,
  ).toEqual({ chatId: 'one', updated: 'title', title: 'New' });
  for (const change of [
    { pinned: false },
    { settled: true },
    { snoozeUntil: null },
  ]) {
    expect((await update(change)).isError).not.toBe(true);
  }
  expect(calls.filter((c) => c.body).map((c) => c.body)).toEqual([
    { title: 'New' },
    { pinned: false, ago: 0 },
    { settled: true },
    { snoozeUntil: null, expectedRevision: 4, snapshot: 7 },
  ]);
  const configure = (configuration: unknown) =>
    call('configure_chat', { chatId: 'one', configuration });
  expect((await configure({ modeId: 'plan' })).structuredContent).toMatchObject(
    { state: 'applied', modeId: 'plan' },
  );
  expect(
    (
      await configure({
        model: 'sample',
        message: 'Review',
        clientTurnId: 'op',
      })
    ).structuredContent,
  ).toMatchObject({ chatId: 'one', turnId: 'turn' });
  expect(calls.at(-1)).toEqual({
    path: '/api/orchestration/chat/one/continue',
    body: {
      message: 'Review',
      clientTurnId: 'op',
      model: { override: 'sample' },
    },
  });
});
