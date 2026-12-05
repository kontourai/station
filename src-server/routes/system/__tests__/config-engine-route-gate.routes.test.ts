/**
 * An engine's proxy route is written by four things: the connection route, the
 * generic app config route (`PUT /config/app`, the `agentConnections`
 * composite), `station config set`, and Station Control's `update_config`. The
 * last three all end at the app config route, and every one of the four ends at
 * the config writer, which asks the proxy for the engine's format before the
 * route is saved.
 *
 * Real pieces: a real `ConfigLoader` on a temp home, the real config routes,
 * the real connection service asking a real local server, and (for the agent
 * path) the real station-control `update_config` tool forwarding into those
 * routes. The server answers as the test says and records what it was asked.
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { asStationControlCaller } from '../../../__test-utils__/station-control-caller-fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { createConfigRoutes } from '../config.js';

const makeTempDir = trackTempDirs();
const KEY = 'sk-writer-gate-key';

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as never;

/** A proxy that answers Chat Completions and Responses, and not Messages. */
async function startProxy(answers: 'responses-only' | 'messages-only') {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0] ?? '';
    seen.push(`${request.method} ${path}`);
    const serves =
      answers === 'responses-only'
        ? ['/v1/chat/completions', '/v1/responses']
        : ['/v1/chat/completions', '/v1/messages'];
    response.writeHead(serves.includes(path) ? 400 : 404, {
      'content-type': 'application/json',
    });
    response.end(
      JSON.stringify(
        path === '/v1/messages'
          ? { type: 'error', error: { type: 'invalid_request_error' } }
          : { error: { message: 'x', type: 'invalid_request_error' } },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    asked: () => seen.filter((entry) => entry.startsWith('POST')).length,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function station(baseUrl: string) {
  const dir = makeTempDir('station-engine-route-gate-');
  const loader = new ConfigLoader({ projectHomeDir: dir });
  await loader.loadAppConfig();
  const proxy = {
    id: 'proxy-1',
    type: 'openai-compat',
    name: 'Proxy',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl, apiKey: KEY, isProxy: true } as Record<string, unknown>,
  };
  const providerService = {
    listProviderConnections: vi.fn(() => [proxy]),
    saveProviderConnection: vi.fn(async (saved: typeof proxy) => {
      proxy.config = saved.config;
    }),
    checkHealth: vi.fn().mockResolvedValue(true),
  };
  const service = createConnectionServiceForTest(
    providerService as never,
    () => [],
    async () => [],
    () => ({ connections: [] }),
    () => loader.loadAppConfig(),
    (updates: never) => loader.updateAppConfig(updates),
  );
  // The runtime installs this at start; this is the same line it runs.
  loader.setAppConfigWriteGuard((before, after) =>
    service.assertEngineRoutesAnswer(
      before.agentConnections,
      after.agentConnections,
    ),
  );
  const routes = new Hono();
  routes.route('/config', createConfigRoutes(loader, logger));
  const path = join(dir, 'config', 'app.json');
  return {
    routes,
    stored: () =>
      (JSON.parse(readFileSync(path, 'utf8')).agentConnections ?? {}) as Record<
        string,
        { config?: { proxyConnectionId?: string } }
      >,
  };
}

const put = (body: unknown) => ({
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const routeClaudeCode = {
  agentConnections: {
    claude: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
  },
};

const REFUSAL =
  "This proxy does not answer Anthropic's format, which Claude Code needs. Station does not translate between formats.";

describe('every writer of an engine’s proxy route asks the proxy first', () => {
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
    vi.unstubAllGlobals();
  });

  test('PUT /config/app refuses a route to a proxy that does not answer, and stores nothing', async () => {
    proxy = await startProxy('responses-only');
    const s = await station(proxy.baseUrl);

    const response = await s.routes.request(
      '/config/app',
      put(routeClaudeCode),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false,
      error: REFUSAL,
      code: 'engine_proxy_format_unanswered',
      persisted: false,
    });
    expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
  });

  test('PUT /config/app saves a route to a proxy that answers', async () => {
    proxy = await startProxy('messages-only');
    const s = await station(proxy.baseUrl);

    const response = await s.routes.request(
      '/config/app',
      put(routeClaudeCode),
    );

    expect(response.status).toBe(200);
    expect(s.stored().claude?.config?.proxyConnectionId).toBe('proxy-1');
  });

  test('station config set sends the composite the same way and meets the same refusal', async () => {
    // `station config set agentConnections '<json>'` is `PUT /config/app` with
    // `{ agentConnections: <parsed json> }` (packages/cli/src/commands/config.ts).
    proxy = await startProxy('responses-only');
    const s = await station(proxy.baseUrl);
    const value =
      '{"claude":{"enabled":true,"config":{"proxyConnectionId":"proxy-1"}}}';

    const response = await s.routes.request(
      '/config/app',
      put({ agentConnections: JSON.parse(value) }),
    );

    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe(
      'engine_proxy_format_unanswered',
    );
    expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
  });

  test('Station Control update_config meets the same refusal where an agent meets it', async () => {
    proxy = await startProxy('responses-only');
    const s = await station(proxy.baseUrl);
    // The tool's own call goes to the routes; the proxy check is a real
    // request to the real local server.
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        return url.pathname.startsWith('/config/')
          ? s.routes.request(url.pathname, init)
          : realFetch(input, init);
      },
    );
    const { registerOperationsTools } = await import(
      '../../../tools/station-control-operations-tools.js'
    );
    const { StationControlToolRegistry } = await import(
      '../../../tools/station-control-mcp-server.js'
    );
    const server = new McpServer({
      name: 'engine-route-gate',
      version: '0.0.0',
    });
    registerOperationsTools(new StationControlToolRegistry(server));
    const registered = (
      server as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (
              input: unknown,
            ) => Promise<{ content: { text: string }[] }>;
          }
        >;
      }
    )._registeredTools;
    const tools = asStationControlCaller({
      update_config: registered.update_config!.handler,
    });

    const result = await tools.update_config!({ updates: routeClaudeCode });

    expect(result.content[0]!.text).toContain(REFUSAL);
    expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
  });

  test('a write that leaves the route as it is does not ask the proxy again', async () => {
    proxy = await startProxy('messages-only');
    const s = await station(proxy.baseUrl);
    await s.routes.request('/config/app', put(routeClaudeCode));
    const askedBefore = proxy.asked();
    expect(askedBefore).toBeGreaterThan(0);

    // The same route, written again with another setting beside it.
    const again = await s.routes.request(
      '/config/app',
      put({
        ...routeClaudeCode,
        defaultMaxTurns: 11,
      }),
    );

    expect(again.status).toBe(200);
    expect(proxy.asked()).toBe(askedBefore);
  });
});
