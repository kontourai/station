import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { createConnectionRoutes } from '../connections.js';

const OPERATOR: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'operator',
  authority: 'operator-credential',
  source: 'bearer',
};
const KEY = 'sk-format-key-for-the-stub';
/** Text a server might put in an answer: it must never reach the browser. */
const SERVER_WORDS = 'internal-hostname-db7.corp.example';

interface Seen {
  method: string;
  path: string;
  body: string;
}

type Handler = (
  request: IncomingMessage,
  response: import('node:http').ServerResponse,
  path: string,
) => void;

/** A server whose routes are chosen by the test, recording every request. */
async function startServer(handler: Handler) {
  const seen: Seen[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = (request.url ?? '').split('?')[0] ?? '';
      seen.push({
        method: request.method ?? '',
        path,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      handler(request, response, path);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function reply(
  response: import('node:http').ServerResponse,
  status: number,
  body: unknown = { error: { message: SERVER_WORDS } },
) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** The models route every OpenAI-compatible server here serves. */
function modelsReply(response: import('node:http').ServerResponse) {
  reply(response, 200, {
    object: 'list',
    data: [{ id: 'one', object: 'model' }],
  });
}

function buildApp() {
  const stored: Array<{ id: string; config?: Record<string, unknown> }> = [];
  const providerService = {
    listProviderConnections: vi.fn(() => stored),
    saveProviderConnection: vi.fn(
      (connection: { id: string; config?: Record<string, unknown> }) => {
        const index = stored.findIndex((entry) => entry.id === connection.id);
        if (index >= 0) stored[index] = connection;
        else stored.push(connection);
      },
    ),
    findDuplicateConnection: vi.fn(() => undefined),
    deleteProviderConnection: vi.fn(),
    checkHealth: vi.fn().mockResolvedValue(true),
  };
  const service = createConnectionServiceForTest(
    providerService as never,
    () => [],
    async () => [],
    () => ({ connections: [] }),
    async () => ({}) as never,
    vi.fn(async (updates: unknown) => updates),
  );
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, OPERATOR);
    bindRuntimeLocalOperator(c.req.raw, OPERATOR);
    await next();
  });
  app.route('/', createConnectionRoutes(service));
  return { app, providerService, stored };
}

function check(
  app: ReturnType<typeof buildApp>['app'],
  config: Record<string, unknown>,
) {
  return app.request('/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'model',
      type: 'openai-compat',
      name: 'Proxy',
      enabled: true,
      capabilities: ['llm'],
      config,
    }),
  });
}

describe('POST /check: a custom endpoint says which formats it answers', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.restoreAllMocks();
  });

  /** A proxy that serves Chat Completions and Messages, and not Responses. */
  const proxy: Handler = (request, response, path) => {
    if (request.headers.authorization !== `Bearer ${KEY}`) {
      reply(response, 401);
      return;
    }
    if (path === '/v1/models') return modelsReply(response);
    if (path === '/v1/chat/completions' || path === '/v1/messages') {
      reply(response, 400);
      return;
    }
    reply(response, 404);
  };

  test('detect: each format is answered from the route, and nothing is asked of a model', async () => {
    server = await startServer(proxy);
    const { app, providerService } = buildApp();

    const response = await check(app, {
      baseUrl: `${server.origin}/v1`,
      apiKey: KEY,
      apiFormat: 'detect',
    });
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body.data.status).toBe('passed');
    expect(body.data.formats).toEqual({
      'openai-chat': 'answers',
      'openai-responses': 'does-not-answer',
      'anthropic-messages': 'answers',
    });
    // Each route got one empty body: no model was named, so none could be run.
    const probes = server.seen.filter((entry) => entry.method === 'POST');
    expect(probes.map((entry) => entry.path).sort()).toEqual([
      '/v1/chat/completions',
      '/v1/messages',
      '/v1/responses',
    ]);
    expect(probes.every((entry) => entry.body === '{}')).toBe(true);
    // The server's own words stay on the server, and nothing was stored.
    expect(JSON.stringify(body)).not.toContain(SERVER_WORDS);
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
  });

  test('the messages route follows an address written without /v1 the way an engine would use it', async () => {
    server = await startServer((request, response, path) => {
      if (request.headers.authorization !== `Bearer ${KEY}`) {
        reply(response, 401);
        return;
      }
      if (path === '/models') return modelsReply(response);
      if (path === '/v1/messages' || path === '/responses') {
        reply(response, 422);
        return;
      }
      reply(response, 404);
    });
    const { app } = buildApp();

    const body = await json(
      await check(app, {
        baseUrl: server.origin,
        apiKey: KEY,
        apiFormat: 'detect',
      }),
    );

    expect(body.data.formats).toEqual({
      'openai-chat': 'does-not-answer',
      'openai-responses': 'answers',
      'anthropic-messages': 'answers',
    });
  });

  test('a status that settles nothing is unknown, not an answer either way', async () => {
    server = await startServer((_request, response, path) => {
      if (path === '/v1/models') return modelsReply(response);
      if (path === '/v1/chat/completions') return reply(response, 401);
      if (path === '/v1/responses') return reply(response, 429);
      return reply(response, 503, { error: SERVER_WORDS });
    });
    const { app } = buildApp();

    const body = await json(
      await check(app, { baseUrl: `${server.origin}/v1`, apiFormat: 'detect' }),
    );

    expect(body.data.status).toBe('passed');
    expect(body.data.formats).toEqual({
      'openai-chat': 'unknown',
      'openai-responses': 'unknown',
      'anthropic-messages': 'unknown',
    });
    expect(JSON.stringify(body)).not.toContain(SERVER_WORDS);
  });

  test.each([
    ['a format the person named', { apiFormat: 'anthropic' }],
    ['no choice at all (a service preset)', {}],
  ])('%s is not probed, and no format is reported', async (_label, extra) => {
    server = await startServer(proxy);
    const { app } = buildApp();

    const body = await json(
      await check(app, {
        baseUrl: `${server.origin}/v1`,
        apiKey: KEY,
        ...extra,
      }),
    );

    expect(body.data.status).toBe('passed');
    expect(body.data.formats).toBeUndefined();
    expect(server.seen.some((entry) => entry.method === 'POST')).toBe(false);
  });

  test('a key the server refuses is the answer: no format is probed', async () => {
    server = await startServer(proxy);
    const { app } = buildApp();

    const body = await json(
      await check(app, {
        baseUrl: `${server.origin}/v1`,
        apiKey: 'sk-wrong',
        apiFormat: 'detect',
      }),
    );

    expect(body.data.status).toBe('failed');
    expect(body.data.formats).toBeUndefined();
    expect(server.seen.some((entry) => entry.method === 'POST')).toBe(false);
  });

  test('a format the person names that Station does not know is refused like any save', async () => {
    const { app } = buildApp();

    const response = await check(app, {
      baseUrl: 'http://127.0.0.1:9/v1',
      apiFormat: 'gemini',
    });

    expect(response.status).toBe(400);
  });
});

describe('POST /check: a custom endpoint is held to the destination policy', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let target: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    await target?.close();
    server = undefined;
    target = undefined;
    vi.restoreAllMocks();
  });

  test.each([
    ['a cloud metadata address', 'http://169.254.169.254/v1'],
    ['a link-local address', 'http://169.254.10.20/v1'],
    ['a metadata host name', 'http://metadata.google.internal/v1'],
  ])(
    '%s is refused with the fixed sentence, and nothing is sent',
    async (_label, baseUrl) => {
      const outbound = vi.spyOn(globalThis, 'fetch');
      const { app } = buildApp();

      const response = await check(app, {
        baseUrl,
        apiKey: KEY,
        apiFormat: 'detect',
      });

      expect(response.status).toBe(400);
      expect(await json(response)).toEqual({
        success: false,
        error:
          'Station does not check a provider at a link-local or cloud metadata address.',
      });
      expect(outbound).not.toHaveBeenCalled();
    },
  );

  test('a format route that redirects is not followed: that format is unknown and the key goes nowhere else', async () => {
    target = await startServer((_request, response) => reply(response, 400));
    server = await startServer((_request, response, path) => {
      if (path === '/v1/models') return modelsReply(response);
      if (path === '/v1/messages') {
        response.writeHead(307, { location: `${target?.origin}/v1/messages` });
        response.end();
        return;
      }
      reply(response, 404);
    });
    const { app } = buildApp();

    const body = await json(
      await check(app, {
        baseUrl: `${server.origin}/v1`,
        apiKey: KEY,
        apiFormat: 'detect',
      }),
    );

    expect(body.data.formats['anthropic-messages']).toBe('unknown');
    expect(target.seen).toEqual([]);
  });

  test('a format route that sends the key to a metadata address is never followed to it', async () => {
    server = await startServer((_request, response, path) => {
      if (path === '/v1/models') return modelsReply(response);
      if (path === '/v1/responses') {
        response.writeHead(302, {
          location: 'http://169.254.169.254/latest/meta-data',
        });
        response.end();
        return;
      }
      reply(response, 404);
    });
    const real = globalThis.fetch;
    const reached: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const target =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      reached.push(target);
      return real(input, init);
    });
    const { app } = buildApp();

    const body = await json(
      await check(app, {
        baseUrl: `${server.origin}/v1`,
        apiKey: KEY,
        apiFormat: 'detect',
      }),
    );

    expect(body.data.formats['openai-responses']).toBe('unknown');
    expect(reached.some((url) => url.includes('169.254'))).toBe(false);
  });
});

describe('POST /: the format a person names is stored with the provider', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const save = (
    app: ReturnType<typeof buildApp>['app'],
    config: Record<string, unknown>,
  ) =>
    app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'proxy-1',
        kind: 'model',
        type: 'openai-compat',
        name: 'Proxy',
        enabled: true,
        capabilities: ['llm'],
        config,
      }),
    });

  test.each(['detect', 'openai', 'anthropic'])(
    'the choice %s is kept on the saved record',
    async (apiFormat) => {
      server = await startServer((_request, response, path) =>
        path === '/v1/models' ? modelsReply(response) : reply(response, 404),
      );
      const { app, providerService } = buildApp();

      const response = await save(app, {
        baseUrl: `${server.origin}/v1`,
        apiKey: KEY,
        defaultModel: 'one',
        apiFormat,
      });

      expect(response.status).toBeLessThan(300);
      const kept = providerService.saveProviderConnection.mock.calls[0]?.[0];
      expect(kept?.config?.apiFormat).toBe(apiFormat);
    },
  );

  test('a format Station does not know is refused and nothing is saved', async () => {
    const { app, providerService } = buildApp();

    const response = await save(app, {
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: KEY,
      apiFormat: 'gemini',
    });

    expect(response.status).toBe(400);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
  });
});

describe('POST /:id/formats: a saved provider is asked which formats it answers', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const saved = (baseUrl: string) => ({
    id: 'proxy-1',
    type: 'openai-compat',
    name: 'Proxy',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl, apiKey: KEY, isProxy: true },
  });

  test('it asks with the saved key, answers only enumerated values, and the provider then carries them', async () => {
    const keys: string[] = [];
    server = await startServer((request, response, path) => {
      keys.push(String(request.headers.authorization));
      if (path === '/v1/models') return modelsReply(response);
      if (path === '/v1/messages') return reply(response, 400);
      reply(response, 404);
    });
    const { app, stored } = buildApp();
    stored.push(saved(`${server.origin}/v1`));

    const response = await app.request('/proxy-1/formats', { method: 'POST' });
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body.data.formats).toEqual({
      'openai-chat': 'does-not-answer',
      'openai-responses': 'does-not-answer',
      'anthropic-messages': 'answers',
    });
    expect(Object.keys(body.data).sort()).toEqual(['checkedAt', 'formats']);
    expect(JSON.stringify(body)).not.toContain(SERVER_WORDS);
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(keys.every((sent) => sent === `Bearer ${KEY}`)).toBe(true);

    const read = await json(await app.request('/proxy-1'));
    expect(read.data.readinessEvidence.check.formats).toEqual(
      body.data.formats,
    );
  });

  test('a provider that is not saved is 404 and nothing is asked', async () => {
    const outbound = vi.spyOn(globalThis, 'fetch');
    const { app } = buildApp();

    const response = await app.request('/nope/formats', { method: 'POST' });

    expect(response.status).toBe(404);
    expect(outbound).not.toHaveBeenCalled();
    outbound.mockRestore();
  });

  test.each([
    'http://169.254.169.254/v1',
    'http://metadata.google.internal/v1',
  ])(
    'a saved address at %s is refused with the fixed sentence',
    async (address) => {
      const outbound = vi.spyOn(globalThis, 'fetch');
      const { app, stored } = buildApp();
      stored.push(saved(address));

      const response = await app.request('/proxy-1/formats', {
        method: 'POST',
      });

      expect(response.status).toBe(400);
      expect(await json(response)).toEqual({
        success: false,
        error:
          'Station does not check a provider at a link-local or cloud metadata address.',
      });
      expect(outbound).not.toHaveBeenCalled();
      outbound.mockRestore();
    },
  );
});
