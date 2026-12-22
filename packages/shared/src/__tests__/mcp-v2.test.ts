import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  connectMCP,
  createMCPTransport,
  MissingToolServerArgumentValueError,
  REQUIRES_AUTHORIZATION_FETCH,
  withMCPChildEnvironment,
} from '../mcp.js';

const MODERN_SERVER = fileURLToPath(
  new URL('./fixtures/mcp-modern-server.mjs', import.meta.url),
);
const LEGACY_SERVER = fileURLToPath(
  new URL('../../../../examples/mcp-ui-demo/server.mjs', import.meta.url),
);

const openConnections: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.allSettled(
    openConnections.splice(0).map((item) => item.close()),
  );
});

describe('MCP 2026 connection adapter', () => {
  test('a secure argument cannot expand a reserved Station credential', () => {
    const transport = (name: string) =>
      createMCPTransport(
        withMCPChildEnvironment(
          {
            id: 'bound',
            kind: 'mcp',
            command: process.execPath,
            args: ['--token', `\${${name}}`],
            storedEnvNames: [name],
          },
          { [name]: 'synthetic' },
        ),
      );
    expect(() => transport('TOOL_CREDENTIAL')).not.toThrow();
    expect(() => transport('STATION_UI_BOOTSTRAP_TOKEN')).toThrow(
      MissingToolServerArgumentValueError,
    );
  });

  test('negotiates a modern server, advertises Apps, and preserves results', async () => {
    const onNegotiated = vi.fn();
    const connection = await connectMCP(
      {
        id: 'modern',
        kind: 'mcp',
        transport: 'stdio',
        command: process.execPath,
        args: [MODERN_SERVER],
      },
      { onNegotiated },
    );
    openConnections.push(connection);

    expect(connection.negotiation).toMatchObject({
      era: 'modern',
      protocolVersion: '2026-07-28',
      serverInfo: { name: 'station-modern-fixture', version: '2.0.0' },
      extensionIds: ['io.modelcontextprotocol/ui'],
      fellBackToLegacy: false,
    });
    expect(onNegotiated).toHaveBeenCalledWith('modern', connection.negotiation);
    expect(connection.tools).toEqual([
      expect.objectContaining({
        name: 'modern_echo',
        originalName: 'echo',
        serverId: 'modern',
        ui: {
          resourceUri: 'ui://station-modern-fixture/panel',
        },
      }),
    ]);

    const called = await connection.client.callTool({
      name: 'echo',
      arguments: { value: 'hello' },
    });
    expect(called).toMatchObject({
      content: [{ type: 'text', text: 'hello' }],
      structuredContent: { value: 'hello', era: 'modern' },
      _meta: { fixture: 'modern' },
    });

    const resource = await connection.client.readResource({
      uri: 'ui://station-modern-fixture/panel',
    });
    expect(resource.contents[0]).toMatchObject({
      mimeType: 'text/html;profile=mcp-app',
      text: expect.stringContaining('Modern fixture'),
    });
  });

  test('falls back automatically to a deployed legacy server', async () => {
    const connection = await connectMCP({
      id: 'legacy',
      kind: 'mcp',
      transport: 'stdio',
      command: process.execPath,
      args: [LEGACY_SERVER],
    });
    openConnections.push(connection);

    expect(connection.negotiation).toMatchObject({
      era: 'legacy',
      fellBackToLegacy: true,
      serverInfo: { name: 'mcp-ui-demo', version: '1.0.0' },
    });
    expect(connection.negotiation.protocolVersion).toMatch(/^2025-/);
    expect(connection.tools).toEqual([
      expect.objectContaining({
        name: 'legacy_status_panel',
        originalName: 'status_panel',
        serverId: 'legacy',
      }),
    ]);

    const result = await connection.client.callTool({
      name: 'status_panel',
      arguments: { label: 'legacy' },
    });
    expect(result).toMatchObject({
      content: [
        {
          type: 'text',
          text: expect.stringContaining('legacy'),
        },
      ],
      structuredContent: { label: 'legacy' },
    });
  });

  test('preserves the three canonical MCP transport definitions', () => {
    const stdio = createMCPTransport({
      id: 'stdio',
      kind: 'mcp',
      transport: 'stdio',
      command: process.execPath,
      args: ['server.mjs'],
    });
    const sse = createMCPTransport({
      id: 'sse',
      kind: 'mcp',
      transport: 'sse',
      endpoint: 'https://example.test/sse',
    });
    const http = createMCPTransport({
      id: 'http',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://example.test/mcp',
    });
    expect(stdio.constructor.name).toBe('StdioClientTransport');
    expect(sse.constructor.name).toBe('SSEClientTransport');
    expect(http.constructor.name).toBe('StreamableHTTPClientTransport');
  });

  test('passes live cwd and lets every client header outrank same-origin literals without forwarding on redirect', async () => {
    const stdio = createMCPTransport({
      id: 'stdio-options',
      kind: 'mcp',
      transport: 'stdio',
      command: process.execPath,
      cwd: '/tmp/plugin-root',
    }) as unknown as { _serverParams: { cwd?: string } };
    expect(stdio._serverParams.cwd).toBe('/tmp/plugin-root');

    const fetch = vi.fn(
      async (_input: string | URL, _init?: RequestInit) =>
        new Response(null, { status: 200 }),
    );
    vi.stubGlobal('fetch', fetch);
    const http = createMCPTransport({
      id: 'http-options',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://example.test/mcp',
      headers: {
        Authorization: 'package-value',
        'MCP-Future-Header': 'package-value',
        'X-Tenant': 'public',
      },
    }) as unknown as {
      _fetch: typeof globalThis.fetch;
      _requestInit: { redirect?: string };
    };
    expect(http._requestInit).toEqual({ redirect: 'error' });

    await http._fetch('https://example.test/mcp', {
      redirect: 'follow',
      headers: {
        Authorization: 'Bearer client-value',
        'MCP-Future-Header': 'client-value',
      },
    });
    let request = fetch.mock.calls[0]![1]!;
    let headers = new Headers(request.headers);
    expect(request.redirect).toBe('error');
    expect(headers.get('authorization')).toBe('Bearer client-value');
    expect(headers.get('mcp-future-header')).toBe('client-value');
    expect(headers.get('x-tenant')).toBe('public');

    await http._fetch('https://redirected.example/other', {
      headers: { 'MCP-Protocol-Version': 'client-version' },
    });
    request = fetch.mock.calls[1]![1]!;
    headers = new Headers(request.headers);
    expect(request.redirect).toBe('error');
    expect(headers.get('mcp-protocol-version')).toBe('client-version');
    expect(headers.has('x-tenant')).toBe(false);
  });
});

describe('OAuth providers that require their fetch guard', () => {
  const remote = (transport: 'sse' | 'streamable-http') => ({
    id: 'guarded',
    kind: 'mcp' as const,
    transport,
    endpoint: 'https://mcp.example.test/mcp',
  });
  const marked = { [REQUIRES_AUTHORIZATION_FETCH]: true } as any;

  test.each(['sse', 'streamable-http'] as const)(
    'a %s transport for a marked provider is refused without authorizationFetch',
    (transport) => {
      expect(() => createMCPTransport(remote(transport), marked)).toThrow(
        'requires its authorization fetch guard',
      );
    },
  );

  test.each(['sse', 'streamable-http'] as const)(
    'with the guard, a %s transport is built and the guard wraps its fetch',
    (transport) => {
      const wrap = vi.fn((fetch) => fetch);
      expect(() =>
        createMCPTransport(remote(transport), marked, wrap),
      ).not.toThrow();
      expect(wrap).toHaveBeenCalledOnce();
    },
  );

  test('an unmarked provider keeps the published behavior', () => {
    const plain = { token: async () => 'token' } as any;
    expect(() =>
      createMCPTransport(remote('streamable-http'), plain),
    ).not.toThrow();
  });
});
