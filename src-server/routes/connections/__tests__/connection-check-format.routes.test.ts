import { createHash } from 'node:crypto';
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

/**
 * Every outbound request a provider check opens, as the host and port its
 * `node:http`/`node:https` request was made for. The check's transport is
 * the real one; this only records what it asks for, so "nothing was sent"
 * is observed where a request would leave.
 */
const { outbound, recordingRequest } = vi.hoisted(() => {
  const outbound = { requests: [] as string[] };
  const recordingRequest = <T extends (...args: never[]) => unknown>(
    request: T,
  ): T =>
    ((...args: Parameters<T>) => {
      const options = args[0] as unknown as {
        hostname?: string;
        port?: string | number;
      };
      outbound.requests.push(`${options.hostname}:${options.port ?? ''}`);
      return request(...args);
    }) as T;
  return { outbound, recordingRequest };
});
vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>();
  const request = recordingRequest(actual.request);
  return { ...actual, request, default: { ...actual, request } };
});
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  const request = recordingRequest(actual.request);
  return { ...actual, request, default: { ...actual, request } };
});
afterEach(() => {
  outbound.requests.length = 0;
});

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

/** What each protocol answers to an empty body on a route it serves. */
function validation(
  response: import('node:http').ServerResponse,
  protocol: 'openai' | 'anthropic' = 'openai',
) {
  reply(
    response,
    400,
    protocol === 'anthropic'
      ? {
          type: 'error',
          error: { type: 'invalid_request_error', message: SERVER_WORDS },
        }
      : { error: { message: SERVER_WORDS, type: 'invalid_request_error' } },
  );
}

/** The models route every OpenAI-compatible server here serves. */
function modelsReply(response: import('node:http').ServerResponse) {
  reply(response, 200, {
    object: 'list',
    data: [{ id: 'one', object: 'model' }],
  });
}

/** A device that holds `orchestration:operate` without being the operator in person. */
const OPERATE_ONLY_DEVICE: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'device',
  authority: 'device-credential',
  deviceId: 'paired-device',
  deviceKind: 'device',
  source: 'bearer',
};

function buildApp(
  options: {
    /** The providers file: pass the same array to a second app to restart. */
    stored?: Array<{ id: string; config?: Record<string, unknown> }>;
    operator?: boolean;
    agentConnections?: Record<string, unknown>;
  } = {},
) {
  const stored = options.stored ?? [];
  const providerService = {
    listProviderConnections: vi.fn(() => stored),
    saveProviderConnection: vi.fn(
      (connection: { id: string; config?: Record<string, unknown> }) => {
        const index = stored.findIndex((entry) => entry.id === connection.id);
        if (index >= 0) stored[index] = connection;
        else stored.push(connection);
      },
    ),
    // The store's own compare-and-write: `update` sees the stored record.
    updateProviderConnection: vi.fn(
      async (
        id: string,
        update: (
          current: { id: string; config?: Record<string, unknown> } | undefined,
        ) => { id: string; config?: Record<string, unknown> } | undefined,
      ) => {
        const index = stored.findIndex((entry) => entry.id === id);
        const next = update(
          index >= 0 ? structuredClone(stored[index]) : undefined,
        );
        if (!next) return false;
        if (index >= 0) stored[index] = next;
        else stored.push(next);
        return true;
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
    async () => ({ agentConnections: options.agentConnections }) as never,
    vi.fn(async (updates: unknown) => updates),
  );
  const app = new Hono();
  app.use('*', async (c, next) => {
    const principal =
      options.operator === false ? OPERATE_ONLY_DEVICE : OPERATOR;
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
    if (options.operator !== false)
      bindRuntimeLocalOperator(c.req.raw, principal);
    await next();
  });
  app.route('/', createConnectionRoutes(service));
  return { app, providerService, stored, service };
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
    if (path === '/v1/chat/completions') return validation(response);
    if (path === '/v1/messages') return validation(response, 'anthropic');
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
    // Each format is also asked of a path that cannot exist, to tell a route
    // that is served from an address that answers everything the same way.
    expect(probes.map((entry) => entry.path).sort()).toEqual([
      '/v1/chat/completions',
      '/v1/chat/station-probe-7f3c9a1e',
      '/v1/messages',
      '/v1/responses',
      '/v1/station-probe-7f3c9a1e',
      '/v1/station-probe-7f3c9a1e',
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
      if (path === '/v1/messages') return validation(response, 'anthropic');
      // Codex adds /v1 to an address that lacks it, then /responses.
      if (path === '/v1/responses') return validation(response);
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
    ['OpenAI format the person named', { apiFormat: 'openai' }],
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
      expect(outbound.requests).toEqual([]);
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
    // The recorder is live: the check's requests to the server are seen, and
    // none to the redirect's target.
    const serverPort = new URL(server.origin).port;
    expect(outbound.requests).toContain(`127.0.0.1:${serverPort}`);
    expect(
      outbound.requests.some((entry) =>
        entry.endsWith(`:${new URL(target?.origin ?? '').port}`),
      ),
    ).toBe(false);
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
      if (path === '/v1/messages') return validation(response, 'anthropic');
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
    const { app } = buildApp();

    const response = await app.request('/nope/formats', { method: 'POST' });

    expect(response.status).toBe(404);
    expect(outbound.requests).toEqual([]);
  });

  test.each([
    'http://169.254.169.254/v1',
    'http://metadata.google.internal/v1',
  ])(
    'a saved address at %s is refused with the fixed sentence',
    async (address) => {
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
      expect(outbound.requests).toEqual([]);
    },
  );
});

describe('POST /:id/formats: who may ask, and of what', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const proxy = (baseUrl: string, extra: Record<string, unknown> = {}) => ({
    id: 'proxy-1',
    type: 'openai-compat',
    name: 'Proxy',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl, apiKey: KEY, ...extra },
  });

  test('a device that holds orchestration:operate without being the operator is refused, and nothing is asked', async () => {
    server = await startServer((_request, response) => validation(response));
    const { app, stored } = buildApp({ operator: false });
    stored.push(proxy(`${server.origin}/v1`, { isProxy: true }));

    const response = await app.request('/proxy-1/formats', { method: 'POST' });

    expect(response.status).toBe(403);
    expect((await json(response)).code).toBe('operator_only');
    expect(server.seen).toEqual([]);
  });

  test('a service preset is not asked: its key is never sent to routes it does not use', async () => {
    server = await startServer((_request, response) => validation(response));
    const { app, stored } = buildApp();
    // A saved preset has an address and a key, and no proxy marker or format.
    stored.push(proxy(`${server.origin}/v1`));

    const response = await app.request('/proxy-1/formats', { method: 'POST' });

    expect(response.status).toBe(400);
    expect(server.seen).toEqual([]);
  });

  test('a custom endpoint the person named is asked', async () => {
    server = await startServer((_request, response, path) =>
      path === '/v1/messages'
        ? validation(response, 'anthropic')
        : reply(response, 404),
    );
    const { app, stored } = buildApp();
    stored.push(proxy(`${server.origin}/v1`, { apiFormat: 'detect' }));

    const response = await app.request('/proxy-1/formats', { method: 'POST' });

    expect(response.status).toBe(200);
    expect((await json(response)).data.formats['anthropic-messages']).toBe(
      'answers',
    );
  });

  test('a provider that does not exist answers with its own code, so a host with no such route can be told apart', async () => {
    const { app } = buildApp();

    const response = await app.request('/nope/formats', { method: 'POST' });

    expect(response.status).toBe(404);
    expect((await json(response)).code).toBe('connection_not_found');
  });
});

describe('Detect keeps its result', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const detecting = {
    kind: 'model',
    type: 'openai-compat',
    name: 'Proxy',
    enabled: true,
    capabilities: ['llm'],
  };
  const post = (
    app: ReturnType<typeof buildApp>['app'],
    path: string,
    method: 'POST' | 'PUT',
    config: Record<string, unknown>,
  ) =>
    app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...detecting, id: 'proxy-1', config }),
    });

  const messagesAndChat: Handler = (request, response, path) => {
    if (request.headers.authorization !== `Bearer ${KEY}`)
      return reply(response, 401);
    if (path === '/v1/models') return modelsReply(response);
    if (path === '/v1/chat/completions') return validation(response);
    if (path === '/v1/messages') return validation(response, 'anthropic');
    return reply(response, 404);
  };

  test('check, then save, then a read after the service is rebuilt over the same files', async () => {
    server = await startServer(messagesAndChat);
    const first = buildApp();
    const config = {
      baseUrl: `${server.origin}/v1`,
      apiKey: KEY,
      apiFormat: 'detect',
    };

    const checked = await json(await post(first.app, '/check', 'POST', config));
    const saved = await post(first.app, '/', 'POST', config);
    expect(saved.status).toBe(201);

    // A new service object over the same providers file: a restart.
    const second = buildApp({ stored: first.stored });
    const read = await json(await second.app.request('/proxy-1'));

    expect(read.data.readinessEvidence.check.formats).toEqual(
      checked.data.formats,
    );
    expect(read.data.readinessEvidence.check.formats).toEqual({
      'openai-chat': 'answers',
      'openai-responses': 'does-not-answer',
      'anthropic-messages': 'answers',
    });
    expect(read.data.readinessEvidence.check.formatsCheckedAt).toBe(
      checked.data.checkedAt,
    );
    // The key is never part of what is stored beside the answers, and the
    // stored record never reaches a reader.
    const onDisk = JSON.stringify(first.stored);
    expect(onDisk).toContain('formatEvidence');
    expect(onDisk.split(KEY).length - 1).toBe(1);
    expect(JSON.stringify(read)).not.toContain('formatEvidence');
    expect(JSON.stringify(read)).not.toContain(KEY);
  });

  test('a save with no check of its own keeps no answers, whatever the request claims', async () => {
    server = await startServer(messagesAndChat);
    const { app, stored } = buildApp();

    const saved = await post(app, '/', 'POST', {
      baseUrl: `${server.origin}/v1`,
      apiKey: KEY,
      apiFormat: 'detect',
      // Forged answers a client might try to store.
      formatEvidence: {
        formats: {
          'openai-chat': 'answers',
          'openai-responses': 'answers',
          'anthropic-messages': 'answers',
        },
        checkedAt: '2026-12-05T00:00:00.000Z',
        address: `${server.origin}/v1`,
        apiFormat: 'detect',
        credentialRevision: 'forged',
      },
      credentialRevision: 'forged',
    });

    expect(saved.status).toBe(201);
    expect(JSON.stringify(stored)).not.toContain('formatEvidence');
    const read = await json(await app.request('/proxy-1'));
    expect(read.data.readinessEvidence.check.formats).toBeUndefined();
  });

  test('a change of address retires the stored answers', async () => {
    server = await startServer(messagesAndChat);
    const { app, stored } = buildApp();
    const config = {
      baseUrl: `${server.origin}/v1`,
      apiKey: KEY,
      apiFormat: 'detect',
    };
    await post(app, '/check', 'POST', config);
    await post(app, '/', 'POST', config);
    expect(
      (await json(await app.request('/proxy-1'))).data.readinessEvidence.check
        .formats,
    ).toBeDefined();

    // The same key, entered again for another address.
    const moved = await post(app, '/proxy-1', 'PUT', {
      ...config,
      baseUrl: `${server.origin}/other/v1`,
    });

    expect(moved.status).toBe(200);
    expect(JSON.stringify(stored)).not.toContain('formatEvidence');
    const read = await json(await app.request('/proxy-1'));
    expect(read.data.readinessEvidence.check.formats).toBeUndefined();
  });

  test('a change of key retires the stored answers, and the same key keeps them', async () => {
    server = await startServer(messagesAndChat);
    const { app, stored } = buildApp();
    const config = {
      baseUrl: `${server.origin}/v1`,
      apiKey: KEY,
      apiFormat: 'detect',
    };
    await post(app, '/check', 'POST', config);
    await post(app, '/', 'POST', config);

    // A rename that sends the saved key by its marker keeps the answers.
    const { apiKey: _key, ...withoutKey } = config;
    await app.request('/proxy-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...detecting,
        id: 'proxy-1',
        name: 'Renamed',
        config: { ...withoutKey, apiKeyConfigured: true },
      }),
    });
    expect(JSON.stringify(stored)).toContain('formatEvidence');
    const revisionBefore = stored[0]?.config?.credentialRevision;
    expect(typeof revisionBefore).toBe('string');

    await post(app, '/proxy-1', 'PUT', { ...config, apiKey: 'sk-another-key' });

    // The key changed, so the credential revision moved and the answers went.
    expect(JSON.stringify(stored)).not.toContain('formatEvidence');
    expect(stored[0]?.config?.credentialRevision).not.toBe(revisionBefore);
    const read = await json(await app.request('/proxy-1'));
    expect(read.data.readinessEvidence.check.formats).toBeUndefined();
  });

  test('no key material or derivative is stored beside the answers, and a client cannot supply a revision', async () => {
    server = await startServer(messagesAndChat);
    const { app, stored } = buildApp();
    const config = {
      baseUrl: `${server.origin}/v1`,
      apiKey: KEY,
      apiFormat: 'detect',
    };
    await post(app, '/check', 'POST', config);
    await post(app, '/', 'POST', config);

    const evidence = stored[0]?.config?.formatEvidence as Record<
      string,
      unknown
    >;
    expect(Object.keys(evidence).sort()).toEqual([
      'address',
      'apiFormat',
      'checkedAt',
      'credentialRevision',
      'formats',
    ]);
    // Nothing in the record is the key, a hash of it, or part of either.
    const record = JSON.stringify(evidence);
    for (const derived of [
      KEY,
      createHash('sha256').update(KEY).digest('hex'),
      createHash('sha256').update(KEY).digest('hex').slice(0, 16),
      createHash('sha1').update(KEY).digest('hex'),
      createHash('md5').update(KEY).digest('hex'),
      Buffer.from(KEY).toString('base64'),
      Buffer.from(KEY).toString('hex'),
    ])
      expect(record).not.toContain(derived);
    expect(record).not.toMatch(/salt|marker|hmac|digest/i);

    // The same key saved for another provider carries another revision: the
    // revision is not a function of the key.
    const other = buildApp();
    await post(other.app, '/check', 'POST', config);
    await post(other.app, '/', 'POST', config);
    expect(other.stored[0]?.config?.credentialRevision).not.toBe(
      stored[0]?.config?.credentialRevision,
    );

    // A client that sends the old revision with a new key does not keep it: the
    // revision is Station's own and moves with the key.
    const old = stored[0]?.config?.credentialRevision;
    await post(app, '/proxy-1', 'PUT', {
      ...config,
      apiKey: 'sk-forged-revision-key',
      credentialRevision: old,
    });
    expect(stored[0]?.config?.credentialRevision).not.toBe(old);
    expect(JSON.stringify(stored)).not.toContain('formatEvidence');
  });
});

describe('the Anthropic choice checks Anthropic’s format', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /** A server that speaks Anthropic's Messages and nothing of OpenAI's. */
  const messagesOnly: Handler = (request, response, path) => {
    if (request.headers['x-api-key'] !== KEY) return reply(response, 401);
    if (path === '/v1/messages') return validation(response, 'anthropic');
    return reply(response, 404, {
      type: 'error',
      error: { type: 'not_found_error' },
    });
  };

  test('a Messages-only endpoint can be added: the check passes and the answers are kept', async () => {
    server = await startServer(messagesOnly);
    const { app, stored } = buildApp();
    const config = {
      baseUrl: server.origin,
      apiKey: KEY,
      apiFormat: 'anthropic',
    };

    const checked = await json(await check(app, config));

    expect(checked.data.status).toBe('passed');
    expect(checked.data.formats['anthropic-messages']).toBe('answers');
    // No OpenAI route was asked: the model list asked is Anthropic's.
    expect(server.seen.some((entry) => entry.path === '/models')).toBe(false);
    expect(server.seen.some((entry) => entry.path === '/v1/models')).toBe(true);

    const saved = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'proxy-1',
        kind: 'model',
        type: 'openai-compat',
        name: 'Messages only',
        enabled: true,
        capabilities: ['llm'],
        config,
      }),
    });
    expect(saved.status).toBe(201);
    expect(JSON.stringify(stored)).toContain('formatEvidence');
  });

  test('an endpoint that does not answer Anthropic’s format is not added under that choice', async () => {
    server = await startServer((request, response, path) => {
      if (request.headers.authorization !== `Bearer ${KEY}`)
        return reply(response, 401);
      if (path === '/v1/models') return modelsReply(response);
      if (path === '/v1/chat/completions') return validation(response);
      return reply(response, 404);
    });
    const { app } = buildApp();

    const checked = await json(
      await check(app, {
        baseUrl: `${server.origin}/v1`,
        apiKey: KEY,
        apiFormat: 'anthropic',
      }),
    );

    expect(checked.data.status).not.toBe('passed');
  });
});

describe('editing a provider an engine routes through', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let elsewhere: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    await elsewhere?.close();
    server = undefined;
    elsewhere = undefined;
  });

  const routed = {
    claude: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
  };
  const edit = (
    app: ReturnType<typeof buildApp>['app'],
    config: Record<string, unknown>,
  ) =>
    app.request('/proxy-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'model',
        type: 'openai-compat',
        name: 'Proxy',
        enabled: true,
        capabilities: ['llm'],
        id: 'proxy-1',
        config,
      }),
    });

  test('a new address that does not answer the engine’s format refuses the edit, with a fixed sentence, and nothing is saved', async () => {
    server = await startServer((_request, response, path) =>
      path === '/v1/messages'
        ? validation(response, 'anthropic')
        : reply(response, 404),
    );
    elsewhere = await startServer((_request, response, path) =>
      path === '/v1/chat/completions'
        ? validation(response)
        : reply(response, 404),
    );
    const { app, stored, providerService } = buildApp({
      agentConnections: routed,
    });
    stored.push({
      id: 'proxy-1',
      type: 'openai-compat',
      name: 'Proxy',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: `${server.origin}/v1`, apiKey: KEY, isProxy: true },
    } as never);

    const response = await edit(app, {
      baseUrl: `${elsewhere.origin}/v1`,
      apiKey: KEY,
      isProxy: true,
    });

    expect(response.status).toBe(400);
    expect(await json(response)).toEqual({
      success: false,
      persisted: false,
      code: 'engine_proxy_format_unanswered',
      error:
        "Claude Code runs through this proxy, and it doesn't answer Claude Code's format at the new address. Change Claude Code's provider first.",
    });
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
  });

  const KEY_REFUSAL =
    'Add a key to the selected proxy connection under Providers.';
  const storeProxy = (
    stored: ReturnType<typeof buildApp>['stored'],
    origin: string,
  ) =>
    stored.push({
      id: 'proxy-1',
      type: 'openai-compat',
      name: 'Proxy',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: `${origin}/v1`, apiKey: KEY, isProxy: true },
    } as never);

  test('Sol 1: clearing the key of a provider an engine routes through is refused in the route’s own words, before any request', async () => {
    server = await startServer((_request, response, path) =>
      path === '/v1/messages'
        ? validation(response, 'anthropic')
        : reply(response, 404),
    );
    const { app, stored, providerService } = buildApp({
      agentConnections: routed,
    });
    storeProxy(stored, server.origin);

    const response = await edit(app, {
      baseUrl: `${server.origin}/v1`,
      isProxy: true,
      apiKeyClearRequested: true,
    });

    expect(response.status).toBe(400);
    expect(await json(response)).toMatchObject({
      success: false,
      persisted: false,
      error: KEY_REFUSAL,
    });
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
    expect(stored[0]?.config?.apiKey).toBe(KEY);
    // No format was asked of the address: the refusal needs no network.
    expect(server.seen.filter((entry) => entry.method === 'POST')).toEqual([]);
  });

  test('Sol 1: disabling the provider an engine routes through is refused the same way', async () => {
    server = await startServer((_request, response) => reply(response, 404));
    const { app, stored, providerService } = buildApp({
      agentConnections: routed,
    });
    storeProxy(stored, server.origin);

    const response = await app.request('/proxy-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'model',
        type: 'openai-compat',
        name: 'Proxy',
        enabled: false,
        capabilities: ['llm'],
        id: 'proxy-1',
        config: {
          baseUrl: `${server.origin}/v1`,
          apiKeyConfigured: true,
          isProxy: true,
        },
      }),
    });

    expect(response.status).toBe(400);
    expect((await json(response)).error).toBe(
      'Choose an available proxy connection under Providers.',
    );
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
  });

  test('Sol 1: a keyless provider no engine routes through still saves, for ordinary model use', async () => {
    server = await startServer((_request, response) => reply(response, 404));
    // No engine is routed to this provider.
    const { app, stored, providerService } = buildApp({ agentConnections: {} });
    storeProxy(stored, server.origin);

    const response = await edit(app, {
      baseUrl: `${server.origin}/v1`,
      isProxy: true,
      apiKeyClearRequested: true,
    });

    expect(response.status).toBe(200);
    expect(providerService.saveProviderConnection).toHaveBeenCalled();
    expect(stored[0]?.config?.apiKey).toBeUndefined();
  });

  test('an edit that leaves the address and key as they are never asks the network', async () => {
    server = await startServer((_request, response) => reply(response, 404));
    const { app, stored } = buildApp({ agentConnections: routed });
    stored.push({
      id: 'proxy-1',
      type: 'openai-compat',
      name: 'Proxy',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: `${server.origin}/v1`, apiKey: KEY, isProxy: true },
    } as never);

    const response = await edit(app, {
      baseUrl: `${server.origin}/v1`,
      apiKeyConfigured: true,
      isProxy: true,
    });

    expect(response.status).toBe(200);
    expect(server.seen.filter((entry) => entry.method === 'POST')).toEqual([]);
  });
});
