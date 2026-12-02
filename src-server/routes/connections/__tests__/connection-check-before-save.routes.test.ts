import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { createConnectionRoutes } from '../connections.js';

const GOOD_KEY = 'sk-good-key-for-the-stub';
const BAD_KEY = 'sk-bad-key-for-the-stub';

/** An OpenAI-shaped endpoint that accepts exactly one key. */
async function startStubProvider(options?: { models?: string[] }) {
  const seenKeys: string[] = [];
  const server: Server = createServer((request, response) => {
    const authorization = request.headers.authorization ?? '';
    seenKeys.push(authorization.replace(/^Bearer\s+/i, ''));
    if (authorization !== `Bearer ${GOOD_KEY}`) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ error: { message: `invalid key ${BAD_KEY}` } }),
      );
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        object: 'list',
        data: (options?.models ?? ['glm-5.3', 'glm-5.3-air']).map((id) => ({
          id,
          object: 'model',
        })),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seenKeys,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function buildApp(initial: any[] = []) {
  const stored: any[] = [...initial];
  const providerService = {
    listProviderConnections: vi.fn(() => stored),
    saveProviderConnection: vi.fn((connection: any) => {
      const index = stored.findIndex((entry) => entry.id === connection.id);
      if (index >= 0) stored[index] = connection;
      else stored.push(connection);
    }),
    deleteProviderConnection: vi.fn(),
    checkHealth: vi.fn().mockResolvedValue(true),
  };
  const service = createConnectionServiceForTest(
    providerService as any,
    () => [],
    async () => [],
    () => ({ connections: [] }),
    async () => ({}) as any,
    vi.fn(async (updates: any) => updates),
  );
  return {
    app: createConnectionRoutes(service),
    stored,
    providerService,
  };
}

function check(
  app: ReturnType<typeof buildApp>['app'],
  body: Record<string, unknown>,
) {
  return app.request('/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'model',
      type: 'openai-compat',
      name: 'Z.AI Coding Plan',
      enabled: true,
      capabilities: ['llm'],
      ...body,
    }),
  });
}

describe('POST /check: check a provider before it is kept', () => {
  let stub: Awaited<ReturnType<typeof startStubProvider>> | undefined;
  afterEach(async () => {
    await stub?.close();
    stub = undefined;
  });

  test('a refused key is reported with the provider words and nothing is stored', async () => {
    stub = await startStubProvider();
    const { app, stored, providerService } = buildApp();

    const response = await check(app, {
      config: { baseUrl: stub.baseUrl, apiKey: BAD_KEY },
    });
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('failed');
    expect(body.data.models).toEqual([]);
    // The provider quoted the key back; the answer must not carry it.
    expect(JSON.stringify(body)).not.toContain(BAD_KEY);
    expect(stored).toHaveLength(0);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
  });

  test('a key the provider accepts lists its models and still stores nothing', async () => {
    stub = await startStubProvider();
    const { app, stored, providerService } = buildApp();

    const body = await json(
      await check(app, {
        config: { baseUrl: stub.baseUrl, apiKey: GOOD_KEY },
      }),
    );

    expect(body.data.status).toBe('passed');
    expect(body.data.models.map((model: { id: string }) => model.id)).toEqual([
      'glm-5.3',
      'glm-5.3-air',
    ]);
    expect(body.data.testMessage).toBe('not-sent');
    expect(stored).toHaveLength(0);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
  });

  test('a replacement key is the one sent, and the saved key is left alone', async () => {
    stub = await startStubProvider();
    const { app, stored } = buildApp([
      {
        id: 'zai',
        type: 'openai-compat',
        name: 'Z.AI Coding Plan',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: BAD_KEY },
      },
    ]);

    // What the page sends after reading the redacted record: the address it
    // shows, the replacement key it was given.
    const body = await json(
      await check(app, {
        id: 'zai',
        config: { baseUrl: stub.baseUrl, apiKey: GOOD_KEY },
      }),
    );

    expect(body.data.status).toBe('passed');
    expect(stub.seenKeys).toContain(GOOD_KEY);
    expect(stored[0].config.apiKey).toBe(BAD_KEY);
    expect(stored[0].config.baseUrl).toBe('http://127.0.0.1:9/v1');
  });

  test('a saved key fills in when the page sends only the marker', async () => {
    stub = await startStubProvider();
    const { app } = buildApp([
      {
        id: 'zai',
        type: 'openai-compat',
        name: 'Z.AI Coding Plan',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: GOOD_KEY },
      },
    ]);

    const body = await json(
      await check(app, {
        id: 'zai',
        config: { baseUrl: stub.baseUrl, apiKeyConfigured: true },
      }),
    );

    expect(body.data.status).toBe('passed');
    expect(stub.seenKeys).toContain(GOOD_KEY);
  });

  test('an empty address is refused by the same rules as a save, and nothing is checked', async () => {
    const { app, stored } = buildApp();

    const response = await check(app, { config: { apiKey: GOOD_KEY } });

    expect(response.status).toBe(400);
    expect((await json(response)).success).toBe(false);
    expect(stored).toHaveLength(0);
  });

  test('a test message goes only to a model the person named, and a refusal there fails the check', async () => {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      const url = request.url ?? '';
      seen.push(`${request.method} ${url}`);
      // No catalogue here, so the check falls to the one-token message.
      if (url.endsWith('/models')) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'plan expired' } }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    try {
      const { app } = buildApp();
      const body = await json(
        await check(app, {
          config: {
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKey: GOOD_KEY,
            defaultModel: 'glm-5.3',
          },
        }),
      );
      expect(body.data.status).toBe('failed');
      expect(body.data.testMessage).toBe('failed');
      expect(seen.some((line) => line.startsWith('POST'))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
