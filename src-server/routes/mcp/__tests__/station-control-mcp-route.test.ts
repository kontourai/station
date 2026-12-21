import type { HttpBindings } from '@hono/node-server';
import {
  parseHostedTenantRegistry,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
  revokeStationControlMcpToken,
} from '../../../runtime/mcp/station-control-mcp-token.js';
import {
  createStationControlMcpRoutes,
  STATION_CONTROL_MCP_PATH,
} from '../station-control-mcp-route.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  stationControlMcpHttpAuth: { add: vi.fn() },
  stationControlMcpTokenMinted: { add: vi.fn() },
  tenantExecutionContextAttributes: vi.fn((value) => value),
  tenantExecutionContextOutcomes: { add: vi.fn() },
}));

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

const hostedRegistry = parseHostedTenantRegistry({
  schemaVersion: 1,
  tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
});
const twoTenantRegistry = parseHostedTenantRegistry({
  schemaVersion: 1,
  tenants: [
    { id: 'alpha', authority: 'alpha.example.test' },
    { id: 'bravo', authority: 'bravo.example.test' },
  ],
});

const basisProjection = {
  version: 'surface.basis-projection/v1',
  answer: {
    owner: { authority: '@kontourai/thread' },
    state: 'available',
    observedAt: '2026-08-25T00:00:00.000Z',
    value: {
      ref: {
        authority: '@kontourai/thread',
        schemaVersion: '1.2.0',
        kind: 'assistant-message',
        standing: 'observed',
        threadId: 'session-a',
        messageId: 'message-a',
      },
      fact: 'answer-observed',
      observedAt: '2026-08-25T00:00:00.000Z',
    },
  },
  standing: 'execution-only',
  unresolvedReason: null,
  assessment: {
    owner: { authority: '@kontourai/surface' },
    state: 'not-captured',
    observedAt: '2026-08-25T00:00:00.000Z',
  },
  regions: {
    inputs: [],
    execution: [],
    process: [],
    outcomes: [],
    support: [],
    sources: [],
    live: [],
  },
  relationships: [],
  gaps: [],
};

function envFor(remoteAddress: string | undefined): TestBindings {
  return { incoming: { socket: { remoteAddress } } } as TestBindings;
}

/** Every JSON-RPC message a response carries, in stream order. */
async function readJsonRpcMessages(response: Response): Promise<any[]> {
  const text = await response.text();
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) return [JSON.parse(text)];
  const messages = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)));
  if (messages.length === 0)
    throw new Error(`No SSE data line in response body: ${text}`);
  return messages;
}

/** The response message; a stream may carry related notifications first. */
async function readJsonRpcResult(response: Response): Promise<any> {
  const messages = await readJsonRpcMessages(response);
  return messages.find((message) => 'id' in message) ?? messages[0];
}

async function initializeMcpSession(
  app: ReturnType<typeof createStationControlMcpRoutes>,
  url: string,
  env: TestBindings,
): Promise<{ result: any; response: Response }> {
  const response = await app.request(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '0' },
        },
      }),
    },
    env,
  );
  const result = await readJsonRpcResult(response);
  return { result, response };
}

async function callMcp(
  app: ReturnType<typeof createStationControlMcpRoutes>,
  url: string,
  env: TestBindings,
  id: number,
  method: string,
  params: Record<string, unknown> = {},
) {
  const response = await app.request(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    },
    env,
  );
  return readJsonRpcResult(response);
}

async function discoverModernMcpServer(
  app: ReturnType<typeof createStationControlMcpRoutes>,
  url: string,
  env: TestBindings,
): Promise<{ result: any; response: Response }> {
  const response = await app.request(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'server/discover',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': {
              name: 'station-control-route-test',
              version: '1.0.0',
            },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    },
    env,
  );
  const result = await readJsonRpcResult(response);
  return { result, response };
}

describe('station-control-mcp-route', () => {
  const LOOPBACK = '127.0.0.1';
  const TEST_PORT = 4321;
  let originalStationApiBase: string | undefined;
  let originalStationPort: string | undefined;
  let originalPort: string | undefined;

  beforeEach(() => {
    __resetStationControlMcpTokensForTests();
    originalStationApiBase = process.env.STATION_API_BASE;
    originalStationPort = process.env.STATION_PORT;
    originalPort = process.env.PORT;
  });
  afterEach(() => {
    __resetStationControlMcpTokensForTests();
    vi.unstubAllGlobals();
    // The route deliberately sets these two on every request (review fix,
    // archive#1195 round 1, MEDIUM) — restore whatever this suite's OTHER
    // tests (or a sibling test file sharing this worker) expect.
    if (originalStationApiBase === undefined) {
      delete process.env.STATION_API_BASE;
    } else {
      process.env.STATION_API_BASE = originalStationApiBase;
    }
    if (originalStationPort === undefined) {
      delete process.env.STATION_PORT;
    } else {
      process.env.STATION_PORT = originalStationPort;
    }
    if (originalPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalPort;
    }
  });

  test('Knowledge exposes only data tools and rejects Control credentials', async () => {
    const app = createStationControlMcpRoutes({
      port: TEST_PORT,
      serverId: 'station-knowledge',
    });
    const control = mintStationControlMcpToken('both', 'url-token').token;
    const knowledge = mintStationControlMcpToken(
      'both',
      'url-token',
      undefined,
      undefined,
      undefined,
      'station-knowledge',
    ).token;
    const wrong = await app.request(
      `/mcp/station-knowledge?token=${control}`,
      {},
      envFor(LOOPBACK),
    );
    expect(wrong.status).toBe(401);
    const listed = await callMcp(
      app,
      `/mcp/station-knowledge?token=${knowledge}`,
      envFor(LOOPBACK),
      1,
      'tools/list',
    );
    expect(
      listed.result.tools.map((tool: { name: string }) => tool.name).sort(),
    ).toEqual([
      'add_knowledge_record',
      'get_knowledge_record',
      'list_knowledge_records',
      'list_knowledge_roots',
      'search_knowledge',
    ]);
    expect(
      listed.result.tools.find(
        (tool: { name: string }) => tool.name === 'add_knowledge_record',
      ).annotations.readOnlyHint,
    ).toBe(false);
    const denied = await callMcp(
      app,
      `/mcp/station-knowledge?token=${knowledge}`,
      envFor(LOOPBACK),
      2,
      'tools/call',
      { name: 'reindex_knowledge', arguments: {} },
    );
    expect(denied.error).toBeDefined();
    const empty = mintStationControlMcpToken(
      'empty',
      'url-token',
      undefined,
      undefined,
      [],
      'station-knowledge',
    ).token;
    const emptyList = await callMcp(
      app,
      `/mcp/station-knowledge?token=${empty}`,
      envFor(LOOPBACK),
      3,
      'tools/list',
    );
    expect(emptyList.result.tools).toEqual([]);
  });

  test('rejects a request with no token', async () => {
    const app = createStationControlMcpRoutes({ port: TEST_PORT });
    const response = await app.request(
      STATION_CONTROL_MCP_PATH,
      { method: 'POST' },
      envFor(LOOPBACK),
    );
    expect(response.status).toBe(401);
  });

  test('rejects a request with an invalid token', async () => {
    mintStationControlMcpToken('thread-1', 'url-token');
    const app = createStationControlMcpRoutes({ port: TEST_PORT });
    const response = await app.request(
      `${STATION_CONTROL_MCP_PATH}?token=wrong-token`,
      { method: 'POST' },
      envFor(LOOPBACK),
    );
    expect(response.status).toBe(401);
  });

  test('rejects a request from a non-loopback peer even with a valid token', async () => {
    const { token } = mintStationControlMcpToken('thread-1', 'url-token');
    const app = createStationControlMcpRoutes({ port: TEST_PORT });
    const response = await app.request(
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      { method: 'POST' },
      envFor('203.0.113.5'),
    );
    expect(response.status).toBe(404);
  });

  test('accepts a valid token from loopback and completes MCP initialize', async () => {
    const { token } = mintStationControlMcpToken('thread-1', 'url-token');
    const app = createStationControlMcpRoutes({ port: TEST_PORT });
    const { result, response } = await initializeMcpSession(
      app,
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      envFor(LOOPBACK),
    );
    expect(response.status).toBe(200);
    expect(result.result.serverInfo.name).toBe('station-control');
  });

  test('natively discovers as a 2026-07-28 server while retaining legacy initialize', async () => {
    const { token } = mintStationControlMcpToken('thread-modern', 'url-token');
    const app = createStationControlMcpRoutes({ port: TEST_PORT });
    const { result, response } = await discoverModernMcpServer(
      app,
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      envFor(LOOPBACK),
    );

    expect(response.status).toBe(200);
    expect(result.result).toMatchObject({
      supportedVersions: ['2026-07-28'],
      capabilities: { tools: { listChanged: true } },
      _meta: {
        'io.modelcontextprotocol/serverInfo': {
          name: 'station-control',
          version: '2.0.0',
        },
      },
    });
  });

  test('accepts a valid token presented as an Authorization bearer header', async () => {
    const { token } = mintStationControlMcpToken('thread-1', 'url-token');
    const app = createStationControlMcpRoutes({ port: TEST_PORT });
    const response = await app.request(
      STATION_CONTROL_MCP_PATH,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'test', version: '0' },
          },
        }),
      },
      envFor(LOOPBACK),
    );
    expect(response.status).toBe(200);
  });

  test.each([{ selection: ['list_agents'] }, { selection: [] }])(
    'pins tool discovery and calls to the minted selection $selection',
    async ({ selection }) => {
      const downstream = vi.fn(
        async () =>
          new Response(JSON.stringify([{ slug: 'writer' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      );
      vi.stubGlobal('fetch', downstream);
      const { token } = mintStationControlMcpToken(
        'selected-agent',
        'url-token',
        undefined,
        undefined,
        selection,
      );
      const app = createStationControlMcpRoutes({ port: TEST_PORT });
      const url = `${STATION_CONTROL_MCP_PATH}?token=${token}`;
      const catalog = await callMcp(
        app,
        url,
        envFor(LOOPBACK),
        1,
        'tools/list',
      );
      expect(
        catalog.result.tools.map((tool: { name: string }) => tool.name),
      ).toEqual(selection);
      const refused = await callMcp(
        app,
        url,
        envFor(LOOPBACK),
        2,
        'tools/call',
        { name: 'list_integrations', arguments: {} },
      );
      expect(refused.error).toBeDefined();
      expect(downstream).not.toHaveBeenCalled();
      if (selection.length) {
        const allowed = await callMcp(
          app,
          url,
          envFor(LOOPBACK),
          3,
          'tools/call',
          { name: 'list_agents', arguments: {} },
        );
        expect(allowed.error).toBeUndefined();
        expect(allowed.result.content[0].text).toContain('writer');
        expect(downstream).toHaveBeenCalledOnce();
      }
    },
  );

  test('a real station-control tool (list_agents) is reachable and reflects Station API data through the HTTP MCP endpoint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/agent-runtime')) {
          return new Response(
            JSON.stringify([{ slug: 'writer', name: 'Writer' }]),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const { token } = mintStationControlMcpToken('thread-1', 'url-token');
    const app = createStationControlMcpRoutes({ port: TEST_PORT });

    await initializeMcpSession(
      app,
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      envFor(LOOPBACK),
    );

    const callResponse = await app.request(
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_agents', arguments: {} },
        }),
      },
      envFor(LOOPBACK),
    );
    const result = await readJsonRpcResult(callResponse);
    const text = result.result.content[0].text;
    expect(JSON.parse(text)).toEqual([{ slug: 'writer', name: 'Writer' }]);
  });

  test('SECURITY/review fix (station#1195 MEDIUM): resolves the in-process tool call against the ACTUAL bound port, never DEFAULT_SERVER_PORT (3141), even when process.env.PORT/STATION_PORT are absent or wrong (desktop-spawner PORT=0/STATION_PORT_MODE=auto path)', async () => {
    // Simulate index.ts's auto-allocate path exactly: PORT/STATION_PORT are
    // never written back to process.env once the real port is resolved
    // (index.ts keeps it in a local variable) — and, for good measure,
    // simulate a stale/wrong PORT value too, proving STATION_API_BASE
    // (highest priority in resolveControlApiBase's fallback chain) wins
    // regardless.
    delete process.env.STATION_API_BASE;
    delete process.env.STATION_PORT;
    process.env.PORT = '3141'; // DEFAULT_SERVER_PORT — deliberately wrong.

    const ACTUAL_BOUND_PORT = 58231;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/agent-runtime')) {
        return new Response('[]', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { token } = mintStationControlMcpToken('thread-1', 'url-token');
    const app = createStationControlMcpRoutes({ port: ACTUAL_BOUND_PORT });

    await initializeMcpSession(
      app,
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      envFor(LOOPBACK),
    );
    const callResponse = await app.request(
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_agents', arguments: {} },
        }),
      },
      envFor(LOOPBACK),
    );
    await readJsonRpcResult(callResponse);

    expect(fetchMock).toHaveBeenCalled();
    const calledUrl = fetchMock.mock.calls[0][0].toString();
    expect(calledUrl).toContain(`127.0.0.1:${ACTUAL_BOUND_PORT}`);
    expect(calledUrl).not.toContain(':3141');
  });

  test('a same-id impostor is never reachable via this route: it only ever serves the real registered station-control tools, regardless of the caller', async () => {
    const { token } = mintStationControlMcpToken('thread-1', 'url-token');
    const app = createStationControlMcpRoutes({ port: TEST_PORT });
    const { result } = await initializeMcpSession(
      app,
      `${STATION_CONTROL_MCP_PATH}?token=${token}`,
      envFor(LOOPBACK),
    );
    // The endpoint always connects the SAME McpServer built from Station's
    // own registerAgentTools/etc — there is no way for a caller to make it
    // serve a different tool set, so an "impostor" tool identity is
    // structurally impossible at this layer (the impostor-rejection gate
    // this ticket's AC5 names lives at resolution, session-agent-resolution
    // .test.ts covers it; this route has no server identity input at all).
    expect(result.result.serverInfo.name).toBe('station-control');
  });

  test('requires a registry-valid token-bound tenant in hosted mode but retains personal token-only behavior', async () => {
    const { token: unboundToken } = mintStationControlMcpToken(
      'thread-1',
      'url-token',
    );
    const hosted = createStationControlMcpRoutes({
      port: TEST_PORT,
      hostedTenantRegistry: hostedRegistry,
    });
    const denied = await hosted.request(
      `${STATION_CONTROL_MCP_PATH}?token=${unboundToken}`,
      {},
      envFor(LOOPBACK),
    );
    expect(denied.status).toBe(421);

    const { token: boundToken } = mintStationControlMcpToken(
      'thread-2',
      'url-token',
      undefined,
      { tenantId: 'alpha' as any, source: 'request' },
    );
    const allowed = await hosted.request(
      `${STATION_CONTROL_MCP_PATH}?token=${boundToken}`,
      {},
      envFor(LOOPBACK),
    );
    expect(allowed.status).not.toBe(421);

    const personal = createStationControlMcpRoutes({ port: TEST_PORT });
    const allowedPersonal = await personal.request(
      `${STATION_CONTROL_MCP_PATH}?token=${unboundToken}`,
      {},
      envFor(LOOPBACK),
    );
    expect(allowedPersonal.status).not.toBe(421);
  });

  test('publishes the official Basis App resource and keeps concurrent tenant tool calls isolated', async () => {
    const tenantHeaders: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        tenantHeaders.push(headers.get('x-station-internal-tenant') ?? 'none');
        return new Response(
          JSON.stringify({ success: true, data: basisProjection }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const app = createStationControlMcpRoutes({
      port: TEST_PORT,
      hostedTenantRegistry: twoTenantRegistry,
      // #2377 slice B: get_basis reads as the calling session's owner, so a
      // session with no recorded owner is refused before any REST hop. Each
      // tenant's session has one here, so the hop this test observes runs.
      resolveCallerRecord: (sessionId) => ({
        principal: {
          id: `human:tailscale-serve:${sessionId}`,
          source: 'session-owner',
        },
      }),
    });
    const tokenFor = (tenant: 'alpha' | 'bravo') =>
      mintStationControlMcpToken(`thread-${tenant}`, 'url-token', undefined, {
        tenantId: tenantId(tenant),
        source: 'request',
      }).token;
    const alphaUrl = `${STATION_CONTROL_MCP_PATH}?token=${tokenFor('alpha')}`;
    const tools = await callMcp(
      app,
      alphaUrl,
      envFor(LOOPBACK),
      40,
      'tools/list',
    );
    expect(tools.result.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'get_basis',
          title: 'Get basis',
          annotations: expect.objectContaining({ readOnlyHint: true }),
          _meta: expect.objectContaining({
            ui: expect.objectContaining({
              resourceUri: 'ui://station/basis/v1',
              visibility: ['model'],
            }),
            'ai.kontour/tool-group': 'Evidence',
            'ui/resourceUri': 'ui://station/basis/v1',
          }),
        }),
      ]),
    );
    const resources = await callMcp(
      app,
      alphaUrl,
      envFor(LOOPBACK),
      41,
      'resources/list',
    );
    expect(resources.result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: 'ui://station/basis/v1',
          mimeType: 'text/html;profile=mcp-app',
          _meta: expect.objectContaining({ ui: expect.any(Object) }),
        }),
      ]),
    );
    const read = await callMcp(
      app,
      alphaUrl,
      envFor(LOOPBACK),
      42,
      'resources/read',
      { uri: 'ui://station/basis/v1' },
    );
    expect(read.result.contents[0]).toMatchObject({
      uri: 'ui://station/basis/v1',
      mimeType: 'text/html;profile=mcp-app',
    });
    expect(
      Buffer.byteLength(read.result.contents[0].text, 'utf8'),
    ).toBeLessThanOrEqual(500 * 1024);

    await Promise.all(
      (['alpha', 'bravo'] as const).map((tenant, index) =>
        callMcp(
          app,
          `${STATION_CONTROL_MCP_PATH}?token=${tokenFor(tenant)}`,
          envFor(LOOPBACK),
          50 + index,
          'tools/call',
          {
            name: 'get_basis',
            arguments: {
              scope: 'answer',
              sessionId: `session-${tenant}`,
              turnId: `turn-${tenant}`,
            },
          },
        ),
      ),
    );
    expect(tenantHeaders.sort()).toEqual(['alpha', 'bravo']);
  });

  test("stateless HTTP family loading is credential-local, kept for the credential's life and reset by rotation", async () => {
    let issuerCurrent = true;
    const mint = (session: string, toolFamilies = true) =>
      mintStationControlMcpToken(
        session,
        'http-header-token',
        undefined,
        undefined,
        ['list_agents', 'get_agent'],
        'station-control',
        undefined,
        () => issuerCurrent,
        toolFamilies,
      ).token;
    const first = mint('dynamic-one');
    const other = mint('dynamic-two');
    const app = createStationControlMcpRoutes({
      port: TEST_PORT,
      resolveCallerRecord: () => ({
        principal: { id: 'person:reader', source: 'session-owner' },
        localProjectId: 'project-one',
        projectSlug: 'project-one',
        projectIdSource: 'session-record',
      }),
    });
    const rpc = async (
      token: string,
      method: string,
      params: Record<string, unknown> = {},
    ) => {
      const response = await app.request(
        STATION_CONTROL_MCP_PATH,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        },
        envFor(LOOPBACK),
      );
      expect(response.status).toBe(200);
      return readJsonRpcResult(response);
    };
    const list = async (token: string) =>
      (await rpc(token, 'tools/list')).result.tools.map(
        (tool: { name: string }) => tool.name,
      );
    expect(await list(first)).toEqual([
      'list_tool_families',
      'load_tool_family',
    ]);
    const families = JSON.parse(
      (
        await rpc(first, 'tools/call', {
          name: 'list_tool_families',
          arguments: {},
        })
      ).result.content[0].text,
    ).families;
    expect(families).toHaveLength(1);
    expect(families[0].toolCount).toBe(2);
    await rpc(first, 'tools/call', {
      name: 'load_tool_family',
      arguments: { family: families[0].name },
    });
    expect(await list(first)).toContain('list_agents');
    expect(await list(other)).not.toContain('list_agents');
    // A credential minted without families lists the whole selection; no
    // route-level switch changes either kind afterwards.
    const plain = mint('plain-one', false);
    expect(await list(plain)).toEqual(
      expect.arrayContaining(['list_agents', 'get_agent']),
    );
    expect(await list(plain)).not.toContain('load_tool_family');
    revokeStationControlMcpToken('plain-one');
    revokeStationControlMcpToken('dynamic-one');
    const rotated = mint('dynamic-one');
    expect(await list(rotated)).not.toContain('list_agents');
    const denied = async (token: string) =>
      app.request(
        STATION_CONTROL_MCP_PATH,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        },
        envFor(LOOPBACK),
      );
    expect((await denied(first)).status).toBe(401);
    issuerCurrent = false;
    expect((await denied(rotated)).status).toBe(401);
  });

  test('stateless HTTP load_tool_family announces the changed listing on its own response stream', async () => {
    // A stateless route keeps no standalone stream, so a client learns of
    // the newly enabled family only from the load call's own response.
    const token = mintStationControlMcpToken(
      'dynamic-announce',
      'http-header-token',
      undefined,
      undefined,
      ['list_agents', 'get_agent'],
      'station-control',
      undefined,
      () => true,
      true,
    ).token;
    const app = createStationControlMcpRoutes({
      port: TEST_PORT,
      resolveCallerRecord: () => ({
        principal: { id: 'person:reader', source: 'session-owner' },
        localProjectId: 'project-one',
        projectSlug: 'project-one',
        projectIdSource: 'session-record',
      }),
    });
    const load = async (family: string) => {
      const response = await app.request(
        STATION_CONTROL_MCP_PATH,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 7,
            method: 'tools/call',
            params: { name: 'load_tool_family', arguments: { family } },
          }),
        },
        envFor(LOOPBACK),
      );
      expect(response.status).toBe(200);
      return readJsonRpcMessages(response);
    };
    const unknown = await load('No such family');
    expect(unknown.map((message) => message.method ?? message.id)).toEqual([7]);
    const loaded = await load('Agents');
    expect(loaded.map((message) => message.method ?? message.id)).toEqual([
      'notifications/tools/list_changed',
      7,
    ]);
    expect(JSON.parse(loaded[1].result.content[0].text)).toMatchObject({
      family: 'Agents',
      loaded: true,
    });
  });
});
