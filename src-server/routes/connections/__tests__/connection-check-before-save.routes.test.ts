import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { createConnectionRoutes } from '../connections.js';
import { createProviderRoutes } from '../providers.js';

const OPERATOR: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'operator',
  authority: 'operator-credential',
  source: 'bearer',
};
const OWN_DEVICE = {
  kind: 'credential',
  credential: 'own-phone',
  authority: 'device-credential',
  standing: 'owner-device',
  deviceId: 'phone-1',
  deviceKind: 'device',
  source: 'bearer',
} as RuntimeAuthenticatedRequestPrincipal;
const OTHER_DEVICE = {
  kind: 'credential',
  credential: 'someone-else',
  authority: 'device-credential',
  deviceId: 'phone-2',
  deviceKind: 'device',
  source: 'bearer',
} as RuntimeAuthenticatedRequestPrincipal;
const INTERNAL: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'internal',
  credential: 'internal-token',
  authority: 'operator-credential',
  source: 'bearer',
};

type Who =
  | 'operator'
  | 'own-device'
  | 'other-device'
  | 'internal'
  | 'agent'
  | 'nobody';
const PRINCIPALS: Record<
  Exclude<Who, 'nobody'>,
  RuntimeAuthenticatedRequestPrincipal
> = {
  operator: OPERATOR,
  'own-device': OWN_DEVICE,
  'other-device': OTHER_DEVICE,
  internal: INTERNAL,
  agent: OPERATOR,
};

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

function buildApp(initial: any[] = [], who: Who = 'operator') {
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
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (who !== 'nobody') {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, PRINCIPALS[who]);
      // The auth boundary binds who the request is, once.
      bindRuntimeLocalOperator(c.req.raw, PRINCIPALS[who]);
    }
    if (who === 'agent')
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        boundOperator: true,
        caller: { sessionId: 'fixture', assurance: 'bound' },
      });
    await next();
  });
  app.route('/', createConnectionRoutes(service));
  app.route('/legacy', createProviderRoutes(providerService as any));
  return { app, service, stored, providerService };
}

function check(
  app: ReturnType<typeof buildApp>['app'],
  body: Record<string, unknown>,
  init: { signal?: AbortSignal } = {},
) {
  return app.request('/check', {
    ...init,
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

  test('a saved key is never used: a marker with no key checks with no key', async () => {
    stub = await startStubProvider();
    const { app } = buildApp([
      {
        id: 'zai',
        type: 'openai-compat',
        name: 'Z.AI Coding Plan',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: stub.baseUrl, apiKey: GOOD_KEY },
      },
    ]);

    // The saved record holds a key the stub accepts, at the very address the
    // page names. The route still must not read it.
    const body = await json(
      await check(app, {
        id: 'zai',
        config: { baseUrl: stub.baseUrl, apiKeyConfigured: true },
      }),
    );

    expect(body.data.status).toBe('failed');
    expect(stub.seenKeys).not.toContain(GOOD_KEY);
    expect(JSON.stringify(body)).not.toContain(GOOD_KEY);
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

  test('a replacement key for a saved provider never reaches the saved address with the saved key', async () => {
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

    // Re-sending the page's marker with a changed address and no new key: the
    // route has no way to fill the key in, so the stub never sees a saved one.
    await check(app, {
      id: 'zai',
      config: { baseUrl: stub.baseUrl, apiKeyConfigured: true },
    });

    expect(stub.seenKeys).not.toContain(BAD_KEY);
    expect(stored[0].config.apiKey).toBe(BAD_KEY);
  });
});

describe('POST /check: who may run it', () => {
  let stub: Awaited<ReturnType<typeof startStubProvider>> | undefined;
  afterEach(async () => {
    await stub?.close();
    stub = undefined;
  });

  test('the Station operator in person may check a key', async () => {
    stub = await startStubProvider();
    const { app } = buildApp([], 'operator');

    const response = await check(app, {
      config: { baseUrl: stub.baseUrl, apiKey: GOOD_KEY },
    });

    expect(response.status).toBe(200);
    expect((await json(response)).data.status).toBe('passed');
    expect(stub.seenKeys).toContain(GOOD_KEY);
  });

  test.each([
    ['an agent acting for the operator', 'agent'],
    ['Station’s own internal caller', 'internal'],
    ['a paired device that is not the operator’s own', 'other-device'],
    ['a request no auth boundary saw', 'nobody'],
  ] as const)(
    '%s is refused, and the address is never contacted',
    async (_label, who) => {
      stub = await startStubProvider();
      const { app, stored } = buildApp([], who);

      const response = await check(app, {
        config: { baseUrl: stub.baseUrl, apiKey: GOOD_KEY },
      });
      const body = await json(response);

      expect(response.status).toBe(403);
      expect(body.success).toBe(false);
      expect(body.code).toBe('operator_only');
      expect(stub.seenKeys).toEqual([]);
      expect(stored).toHaveLength(0);
    },
  );
});

describe('POST /check: where it may send a key', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    ['a cloud metadata address', 'http://169.254.169.254/latest/meta-data'],
    ['a link-local address', 'http://169.254.10.20/v1'],
    ['an IPv6 link-local address', 'http://[fe80::1]/v1'],
    ['a link-local address written as one number', 'http://2852039166/v1'],
    [
      'a link-local address behind an IPv4-mapped IPv6 form',
      'http://[::ffff:169.254.169.254]/v1',
    ],
    [
      'a metadata host name',
      'http://metadata.google.internal/computeMetadata/v1',
    ],
    [
      'a metadata host name with a trailing dot',
      'http://metadata.google.internal./v1',
    ],
  ])('%s is refused before any request is made', async (_label, baseUrl) => {
    const outbound = vi.spyOn(globalThis, 'fetch');
    const { app, stored } = buildApp();

    const response = await check(app, {
      config: { baseUrl, apiKey: GOOD_KEY },
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/link-local or cloud metadata/);
    expect(JSON.stringify(body)).not.toContain(GOOD_KEY);
    expect(outbound).not.toHaveBeenCalled();
    expect(stored).toHaveLength(0);
  });

  test('a host name that resolves to a link-local address is refused', async () => {
    const { assertProviderCheckDestination } = await import(
      '../../../services/connections/provider-check-destination.js'
    );
    await expect(
      assertProviderCheckDestination(
        'https://innocent.example/v1',
        async () => ['93.184.216.34', '169.254.169.254'],
      ),
    ).rejects.toThrow(/link-local or cloud metadata/);
    await expect(
      assertProviderCheckDestination(
        'https://innocent.example/v1',
        async () => ['93.184.216.34'],
      ),
    ).resolves.toBeUndefined();
  });

  test('a private LAN address is still checked, because LAN servers are real providers', async () => {
    // Nothing listens there, so the request fails; what matters is that the
    // policy let it be made (an unreachable answer, not a refusal).
    const outbound = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('fetch failed'));
    const { app } = buildApp();

    const response = await check(app, {
      config: { baseUrl: 'http://192.168.1.50:8080/v1', apiKey: GOOD_KEY },
    });

    expect(response.status).toBe(200);
    expect(outbound).toHaveBeenCalled();
    expect((await json(response)).data.status).not.toBe('passed');
  });

  test('a redirect to another host is not followed and the key never reaches it', async () => {
    const target = await startStubProvider();
    const redirector = createServer((_request, response) => {
      response.writeHead(307, { location: `${target.baseUrl}/models` });
      response.end();
    });
    await new Promise<void>((resolve) =>
      redirector.listen(0, '127.0.0.1', resolve),
    );
    const { port } = redirector.address() as AddressInfo;
    try {
      const { app, stored } = buildApp();

      const response = await check(app, {
        config: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: GOOD_KEY },
      });
      const body = await json(response);

      expect(JSON.stringify(body)).toMatch(/redirected somewhere else/);
      expect(body.data?.status).not.toBe('passed');
      expect(target.seenKeys).toEqual([]);
      expect(stored).toHaveLength(0);
    } finally {
      await target.close();
      await new Promise<void>((resolve) => redirector.close(() => resolve()));
    }
  });
});

describe('POST /check: what the answer carries', () => {
  test('a catalogue that echoes the key is projected without it, and is bounded', async () => {
    const listed = [
      { id: `model-${GOOD_KEY}` },
      { id: 'x'.repeat(500) },
      ...Array.from({ length: 120 }, (_, index) => ({ id: `bulk-${index}` })),
    ];
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          object: 'list',
          data: listed.map((model) => ({ id: model.id, object: 'model' })),
        }),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    try {
      const { app } = buildApp();
      const response = await check(app, {
        config: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: GOOD_KEY },
      });
      const body = await json(response);

      expect(body.data.status).toBe('passed');
      expect(JSON.stringify(body)).not.toContain(GOOD_KEY);
      expect(body.data.models).toHaveLength(50);
      // 122 entries listed; the one carrying the key is dropped, not counted.
      expect(body.data.modelCount).toBe(121);
      for (const model of body.data.models) {
        expect(model.id.length).toBeLessThanOrEqual(120);
        expect(model.name.length).toBeLessThanOrEqual(120);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('an unexpected failure says nothing of its cause', async () => {
    const { app, service } = buildApp();
    vi.spyOn(service, 'checkBeforeSave').mockRejectedValue(
      new Error(`upstream echoed the request: Bearer ${GOOD_KEY}`),
    );

    const response = await check(app, {
      config: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: GOOD_KEY },
    });
    const text = JSON.stringify(await json(response));

    expect(response.status).toBe(500);
    expect(text).not.toContain(GOOD_KEY);
    expect(text).not.toContain('upstream');
    expect(text).toContain('Station could not run this check.');
  });
});

/** An endpoint with no catalogue whose chat route answers as `chat` says. */
async function startCataloguelessEndpoint(
  chat: (response: import('node:http').ServerResponse) => void,
) {
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/models')) {
      response.writeHead(404);
      response.end();
      return;
    }
    request.resume();
    chat(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('POST /check: a required test message must be answered', () => {
  test.each([
    [
      'a stream that finishes with usage and no text',
      (response: import('node:http').ServerResponse) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          `data: ${JSON.stringify({
            id: 'probe',
            object: 'chat.completion.chunk',
            created: 0,
            model: 'glm-5.3',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 },
          })}\n\ndata: [DONE]\n\n`,
        );
      },
    ],
    [
      'a stream that sends only an empty piece of text',
      (response: import('node:http').ServerResponse) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          `data: ${JSON.stringify({
            id: 'probe',
            object: 'chat.completion.chunk',
            created: 0,
            model: 'glm-5.3',
            choices: [
              { index: 0, delta: { content: '' }, finish_reason: 'stop' },
            ],
          })}\n\ndata: [DONE]\n\n`,
        );
      },
    ],
  ])(
    '%s is not a pass, and does not ask for a model the person gave',
    async (_label, chat) => {
      const endpoint = await startCataloguelessEndpoint(chat);
      try {
        const { app, stored } = buildApp();
        const body = await json(
          await check(app, {
            config: {
              baseUrl: endpoint.baseUrl,
              apiKey: GOOD_KEY,
              defaultModel: 'glm-5.3',
            },
          }),
        );

        expect(body.data.status).toBe('unreachable');
        expect(body.data.testMessage).not.toBe('sent');
        expect(body.data.reason).not.toMatch(/default model/i);
        expect(stored).toHaveLength(0);
      } finally {
        await endpoint.close();
      }
    },
  );

  test('a stream with real text is a pass', async () => {
    const endpoint = await startCataloguelessEndpoint((response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        `data: ${JSON.stringify({
          id: 'probe',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'glm-5.3',
          choices: [
            { index: 0, delta: { content: 'pong' }, finish_reason: null },
          ],
        })}\n\ndata: [DONE]\n\n`,
      );
    });
    try {
      const { app } = buildApp();
      const body = await json(
        await check(app, {
          config: {
            baseUrl: endpoint.baseUrl,
            apiKey: GOOD_KEY,
            defaultModel: 'glm-5.3',
          },
        }),
      );

      expect(body.data.status).toBe('passed');
      expect(body.data.testMessage).toBe('sent');
    } finally {
      await endpoint.close();
    }
  });

  test('with no model named, the person is still asked for one', async () => {
    const endpoint = await startCataloguelessEndpoint((response) => {
      response.writeHead(200);
      response.end();
    });
    try {
      const { app } = buildApp();
      const body = await json(
        await check(app, {
          config: { baseUrl: endpoint.baseUrl, apiKey: GOOD_KEY },
        }),
      );

      expect(body.data.status).toBe('catalog-unavailable');
      expect(body.data.reason).toMatch(/default model/i);
    } finally {
      await endpoint.close();
    }
  });

  test('a test message that times out by itself, with a model named, is unfinished and not a missing model', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let chatArrived: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      chatArrived = resolve;
    });
    const endpoint = await startCataloguelessEndpoint(() => {
      // Hold the test message open and never answer. Nothing aborts it from
      // outside: only the probe's own deadline can end it.
      chatArrived();
    });
    try {
      const { app } = buildApp();
      const pending = check(app, {
        config: {
          baseUrl: endpoint.baseUrl,
          apiKey: GOOD_KEY,
          defaultModel: 'glm-5.3',
        },
      });
      await arrived;
      await vi.advanceTimersByTimeAsync(16_000);
      const body = await json(await pending);

      expect(body.data.status).toBe('unreachable');
      expect(body.data.testMessage).toBe('not-sent');
      expect(body.data.reason).toMatch(/timed out/i);
      expect(body.data.reason).not.toMatch(/default model/i);
    } finally {
      vi.useRealTimers();
      await endpoint.close();
    }
  });
});

describe('a stored settings field cannot stand in for the internal fetch', () => {
  let stub: Awaited<ReturnType<typeof startStubProvider>> | undefined;
  afterEach(async () => {
    await stub?.close();
    stub = undefined;
  });

  test('a provider saved with a string `fetch` field is created, re-read and rechecked normally', async () => {
    stub = await startStubProvider();
    const { app, providerService } = buildApp();
    // The provider's own health contract, as the real service asks it, so the
    // recheck reaches the adapter's `fetch` instead of a canned "healthy".
    providerService.checkHealth.mockImplementation(
      async (provider: any) => (await provider.healthCheck?.()) ?? false,
    );
    const connection = {
      id: 'zai-fetch',
      kind: 'model',
      type: 'openai-compat',
      name: 'Z.AI Coding Plan',
      enabled: true,
      capabilities: ['llm'],
      config: {
        baseUrl: stub.baseUrl,
        apiKey: GOOD_KEY,
        fetch: 'not a function',
      },
    };

    // Ordinary creation: the check, and the save's own reload.
    const checked = await json(await check(app, connection));
    expect(checked.data.status).toBe('passed');
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(connection),
    });
    expect(created.status).toBe(201);

    // A re-read reaches the provider through the trusted fetch and lists its
    // models, then a recheck of the saved record passes the same way.
    const reread = await json(await app.request('/zai-fetch'));
    expect(reread.success).toBe(true);
    expect(
      reread.data.config.modelOptions.map((model: { id: string }) => model.id),
    ).toEqual(['glm-5.3', 'glm-5.3-air']);
    expect(reread.data.readinessEvidence.check.status).toBe('passed');
    const recheck = await json(
      await app.request('/zai-fetch/test', { method: 'POST' }),
    );
    expect(recheck.data.healthy).toBe(true);
    expect(recheck.data.reason ?? '').not.toMatch(/not a function/);
  });
});

describe('POST /check: it fails closed', () => {
  test('a required test message that never answers is not a pass', async () => {
    let chatArrived: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      chatArrived = resolve;
    });
    const server = createServer((request, response) => {
      if (request.url?.endsWith('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({ object: 'list', data: [{ id: 'glm-5.3' }] }),
        );
        return;
      }
      // The test message: hold it open and never answer.
      chatArrived();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    try {
      const { app, stored } = buildApp();
      const caller = new AbortController();
      const pending = check(
        app,
        {
          config: {
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKey: GOOD_KEY,
            defaultModel: 'glm-5.3',
          },
        },
        { signal: caller.signal },
      );
      await arrived;
      caller.abort();
      const body = await json(await pending);

      expect(body.data.status).toBe('unreachable');
      expect(body.data.testMessage).toBe('not-sent');
      expect(stored).toHaveLength(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe.each([
  ['an ordinary-length key', GOOD_KEY],
  ['a 3-character key', 'zq7'],
])('a catalogue that echoes %s', (_label, key) => {
  test('never reaches the check, the save response, a re-read, the inventory or the legacy catalogue, and real models stay', async () => {
    const echoed = `echo-${key}`;
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'glm-5.3', object: 'model' },
            { id: echoed, object: 'model' },
            { id: 'glm-5.3-air', object: 'model' },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}/v1`;
    try {
      const { app } = buildApp();
      const connection = {
        id: 'zai-echo',
        kind: 'model',
        type: 'openai-compat',
        name: 'Z.AI Coding Plan',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl, apiKey: key },
      };
      const modelIds = (config: any) =>
        (config?.modelOptions ?? []).map((model: { id: string }) => model.id);

      const checked = await json(await check(app, connection));
      expect(checked.data.status).toBe('passed');
      expect(
        checked.data.models.map((model: { id: string }) => model.id),
      ).toEqual(['glm-5.3', 'glm-5.3-air']);
      expect(checked.data.modelCount).toBe(2);

      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(connection),
      });
      const createdBody = await json(created);
      expect(created.status).toBe(201);
      expect(modelIds(createdBody.data.config)).toEqual([
        'glm-5.3',
        'glm-5.3-air',
      ]);

      const reread = await json(await app.request('/zai-echo'));
      expect(modelIds(reread.data.config)).toEqual(['glm-5.3', 'glm-5.3-air']);

      const inventory = await json(await app.request('/models'));
      expect(
        modelIds(
          inventory.data.find(
            (entry: { id: string }) => entry.id === 'zai-echo',
          )?.config,
        ),
      ).toEqual(['glm-5.3', 'glm-5.3-air']);

      // The legacy catalogue read lists the provider's models afresh and
      // serialises them itself, so it is a fifth boundary.
      const legacyResponse = await app.request('/legacy/zai-echo/models');
      expect(legacyResponse.status).toBe(200);
      const legacy = await json(legacyResponse);
      expect(legacy.data.map((model: { id: string }) => model.id)).toEqual([
        'glm-5.3',
        'glm-5.3-air',
      ]);

      for (const surface of [checked, createdBody, reread, inventory, legacy]) {
        expect(JSON.stringify(surface)).not.toContain(echoed);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('PUT: a saved key stays with the address it was saved for', () => {
  let stub: Awaited<ReturnType<typeof startStubProvider>> | undefined;
  afterEach(async () => {
    await stub?.close();
    stub = undefined;
  });

  const saved = (baseUrl: string) => ({
    id: 'zai',
    type: 'openai-compat',
    name: 'Z.AI Coding Plan',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl, apiKey: GOOD_KEY },
  });
  const put = (
    app: ReturnType<typeof buildApp>['app'],
    config: Record<string, unknown>,
  ) =>
    app.request('/zai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'model',
        type: 'openai-compat',
        name: 'Z.AI Coding Plan',
        enabled: true,
        capabilities: ['llm'],
        config,
      }),
    });

  test('a changed address with no new key is refused and the saved record is untouched', async () => {
    stub = await startStubProvider();
    const { app, stored, providerService } = buildApp([
      saved('https://api.z.ai/api/coding/paas/v4'),
    ]);

    const response = await put(app, {
      baseUrl: stub.baseUrl,
      apiKeyConfigured: true,
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.error).toMatch(/Enter the key again/);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
    expect(stored[0].config.baseUrl).toBe(
      'https://api.z.ai/api/coding/paas/v4',
    );
    expect(stub.seenKeys).toEqual([]);
  });

  test('the same address keeps the saved key, as a name edit does', async () => {
    const { app, stored } = buildApp([
      saved('https://api.z.ai/api/coding/paas/v4/'),
    ]);

    const response = await put(app, {
      baseUrl: 'https://API.z.ai/api/coding/paas/v4',
      apiKeyConfigured: true,
    });

    expect(response.status).toBe(200);
    expect(stored[0].config.apiKey).toBe(GOOD_KEY);
  });

  test('a path that differs only in case is another address, and the saved key stays put', async () => {
    stub = await startStubProvider();
    const { app, stored, providerService } = buildApp([
      saved('https://api.z.ai/api/coding/paas/v4'),
    ]);

    const response = await put(app, {
      baseUrl: 'https://api.z.ai/API/coding/paas/v4',
      apiKeyConfigured: true,
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.error).toMatch(/Enter the key again/);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
    expect(stored[0].config.baseUrl).toBe(
      'https://api.z.ai/api/coding/paas/v4',
    );
    expect(stored[0].config.apiKey).toBe(GOOD_KEY);
  });

  test('a query that differs only in case is another address too', async () => {
    const { app, providerService } = buildApp([
      saved('https://api.z.ai/v4?Region=eu'),
    ]);

    const response = await put(app, {
      baseUrl: 'https://api.z.ai/v4?region=eu',
      apiKeyConfigured: true,
    });

    expect(response.status).toBe(400);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
  });

  test('the scheme, the host and a default port may be written in any case or form', async () => {
    const { app, stored } = buildApp([
      saved('https://api.z.ai/api/coding/paas/v4'),
    ]);

    const response = await put(app, {
      baseUrl: 'HTTPS://Api.Z.AI:443/api/coding/paas/v4/',
      apiKeyConfigured: true,
    });

    expect(response.status).toBe(200);
    expect(stored[0].config.apiKey).toBe(GOOD_KEY);
  });

  test('a changed address with a new key is saved with the new key', async () => {
    stub = await startStubProvider();
    const { app, stored } = buildApp([
      saved('https://api.z.ai/api/coding/paas/v4'),
    ]);

    const response = await put(app, {
      baseUrl: stub.baseUrl,
      apiKey: BAD_KEY,
    });

    expect(response.status).toBe(200);
    expect(stored[0].config.apiKey).toBe(BAD_KEY);
    expect(stored[0].config.baseUrl).toBe(stub.baseUrl);
  });
});
