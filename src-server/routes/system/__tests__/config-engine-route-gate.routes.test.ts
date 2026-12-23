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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { McpServer } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { asStationControlCaller } from '../../../__test-utils__/station-control-caller-fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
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
async function startProxy(
  answers: 'responses-only' | 'messages-only' | 'both',
) {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0] ?? '';
    seen.push(`${request.method} ${path}`);
    const serves =
      answers === 'responses-only'
        ? ['/v1/chat/completions', '/v1/responses']
        : answers === 'both'
          ? ['/v1/chat/completions', '/v1/responses', '/v1/messages']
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
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function station(
  baseUrl: string,
  provider: { apiKey?: string | undefined; enabled?: boolean } = {
    apiKey: KEY,
  },
  { realProviderFile = false }: { realProviderFile?: boolean } = {},
) {
  const dir = makeTempDir('station-engine-route-gate-');
  const loader = new ConfigLoader({ projectHomeDir: dir });
  await loader.loadAppConfig();
  const proxy = {
    id: 'proxy-1',
    type: 'openai-compat',
    name: 'Proxy',
    enabled: provider.enabled ?? true,
    capabilities: ['llm'],
    config: {
      baseUrl,
      ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
      isProxy: true,
    } as Record<string, unknown>,
  };
  // The real provider file, so its own mutation lock can be held by a test.
  const providersPath = join(dir, 'config', 'providers.json');
  const adapter = new FileStorageAdapter(dir);
  if (realProviderFile) {
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(providersPath, JSON.stringify([proxy]));
  }
  const providerWrites: Promise<boolean>[] = [];
  const providerService = realProviderFile
    ? {
        listProviderConnections: () => adapter.listProviderConnections(),
        updateProviderConnection: (
          ...args: Parameters<FileStorageAdapter['updateProviderConnection']>
        ) => {
          const write = adapter.updateProviderConnection(...args);
          providerWrites.push(write);
          return write;
        },
        checkHealth: vi.fn().mockResolvedValue(true),
      }
    : {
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
    dir,
    routes,
    service,
    loader,
    providerWrites,
    holdProviderFile: () =>
      acquireFileMutationLockAsync(`${providersPath}.mutation`),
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
        // Station Control calls `/api/config/...` (#6655); this harness mounts
        // the config routes at their root path, as the alias mapping does.
        const path = url.pathname.replace(/^\/api(?=\/config\/)/, '');
        return path.startsWith('/config/')
          ? s.routes.request(path, init)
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

  test('Sol 1: PUT /config/app refuses a route to a keyless proxy in the dedicated route’s words, asks nothing, and stores nothing', async () => {
    // A positive Responses/Messages check is not enough: an engine is never
    // routed through a proxy with no key, whichever writer is asked.
    proxy = await startProxy('messages-only');
    const s = await station(proxy.baseUrl, { apiKey: undefined });

    const response = await s.routes.request(
      '/config/app',
      put(routeClaudeCode),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false,
      error: 'Add a key to the selected proxy connection under Providers.',
      code: 'engine_proxy_unavailable',
      persisted: false,
    });
    expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
    expect(proxy.asked()).toBe(0);
  });

  test.each([
    [
      'a disabled proxy',
      { apiKey: KEY, enabled: false },
      'Choose an available proxy connection under Providers.',
    ],
  ])(
    'Sol 1: %s is refused by the shared writer with the same sentence',
    async (_label, provider, sentence) => {
      proxy = await startProxy('messages-only');
      const s = await station(proxy.baseUrl, provider);

      const response = await s.routes.request(
        '/config/app',
        put(routeClaudeCode),
      );

      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe(
        sentence,
      );
      expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
      expect(proxy.asked()).toBe(0);
    },
  );

  test('Sol 1: a route to a provider that does not exist is refused, not saved', async () => {
    proxy = await startProxy('messages-only');
    const s = await station(proxy.baseUrl);

    const response = await s.routes.request(
      '/config/app',
      put({
        agentConnections: {
          claude: { enabled: true, config: { proxyConnectionId: 'nope' } },
        },
      }),
    );

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe(
      'Choose an available proxy connection under Providers.',
    );
    expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
  });

  test('Sol 7: the whole guard has one deadline, both engines together, so the config queue is never held longer', async () => {
    // A server that accepts and never answers: every probe would wait for its
    // own 8 s deadline, engine after engine. The guard's single 20 s clock
    // (advanced here, not waited for) ends the whole question at once.
    const sockets = new Set<import('node:net').Socket>();
    const stalled = createServer(() => undefined);
    stalled.on('connection', (socket) => sockets.add(socket));
    await new Promise<void>((resolve) =>
      stalled.listen(0, '127.0.0.1', resolve),
    );
    const { port } = stalled.address() as AddressInfo;
    const s = await station(`http://127.0.0.1:${port}/v1`);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const started = Date.now();
      const writing = s.routes.request(
        '/config/app',
        put({
          agentConnections: {
            claude: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
            codex: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
          },
        }),
      );
      // Let the first probes reach the server (the guard's clock is running by
      // then), then advance only that clock.
      // (Real time, since the timer functions are the faked ones.)
      const until = Date.now() + 20_000;
      while (sockets.size === 0 && Date.now() < until)
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(sockets.size).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(20_000);
      const response = await writing;

      expect(response.status).toBe(400);
      expect(((await response.json()) as { code: string }).code).toBe(
        'engine_proxy_format_unconfirmed',
      );
      // Real time: far under the per-probe 8 s the stub would have taken, twice.
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
      expect(s.stored().codex?.config?.proxyConnectionId).toBeUndefined();
    } finally {
      vi.useRealTimers();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => stalled.close(() => resolve()));
    }
  }, 30_000);

  test('the config queue is released within the deadline even when the provider file is locked, so an unrelated write behind it settles', async () => {
    // The first engine's answer is ready at once; keeping it waits on the
    // provider file's own lock, which another writer holds. The second engine's
    // question and the unrelated write queued behind both must not wait on it.
    proxy = await startProxy('both');
    const s = await station(
      proxy.baseUrl,
      { apiKey: KEY },
      { realProviderFile: true },
    );
    const release = await s.holdProviderFile();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const started = Date.now();
      const twoEngines = s.routes.request(
        '/config/app',
        put({
          agentConnections: {
            claude: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
            codex: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
          },
        }),
      );
      const unrelated = s.routes.request(
        '/config/app',
        put({ defaultMaxTurns: 11 }),
      );
      // Real time: let the first engine's checks finish and reach the lock.
      const until = Date.now() + 20_000;
      while (s.providerWrites.length === 0 && Date.now() < until)
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(s.providerWrites).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(20_000);
      const [refused, written] = await Promise.all([twoEngines, unrelated]);

      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({
        code: 'engine_proxy_format_unconfirmed',
      });
      expect(s.stored().claude?.config?.proxyConnectionId).toBeUndefined();
      expect(s.stored().codex?.config?.proxyConnectionId).toBeUndefined();
      expect(written.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(
        JSON.parse(readFileSync(join(s.dir, 'config', 'app.json'), 'utf8'))
          .defaultMaxTurns,
      ).toBe(11);
    } finally {
      vi.useRealTimers();
      await release();
      await Promise.allSettled(s.providerWrites);
    }
  }, 30_000);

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
