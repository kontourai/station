import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { settledRows } from '../../../__test-utils__/settled-rows.js';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { createConnectionRoutes } from '../connections.js';
import { createProviderRoutes } from '../providers.js';

// The destination policy runs for real. Its transport is the global `fetch`
// here, so a test can stand in for a provider at a LAN or unreachable address
// by stubbing it; the address-bound transport itself is proved against real
// servers in provider-check-destination.test.ts and provider-format-check.test.ts.
vi.mock(
  '../../../services/connections/provider-check-destination.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../services/connections/provider-check-destination.js')
      >();
    return {
      ...actual,
      createProviderCheckFetch: (
        resolve?: Parameters<typeof actual.createProviderCheckFetch>[0],
      ) =>
        actual.createProviderCheckFetch(resolve, (input, init) =>
          globalThis.fetch(input, init),
        ),
    };
  },
);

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
    findDuplicateConnection: vi.fn(() => undefined),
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

  test('a new key is checked at the whole saved address, not only its shown part', async () => {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(`${request.url} ${request.headers.authorization ?? ''}`);
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end('{}');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    try {
      const shown = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      const { app } = buildApp([
        {
          id: 'zai',
          type: 'openai-compat',
          name: 'Z.AI Coding Plan',
          enabled: true,
          capabilities: ['llm'],
          config: { baseUrl: `${shown}?tenant=HIDDEN`, apiKey: BAD_KEY },
        },
      ]);
      const listed = (await settledRows(app, '/models')).data[0];
      expect(JSON.stringify(listed)).not.toContain('HIDDEN');
      // Listing asked the provider with its saved key; the check must not.
      seen.length = 0;

      const response = await check(app, {
        id: 'zai',
        config: { ...listed.config, apiKey: GOOD_KEY },
      });

      expect(JSON.stringify(await json(response))).not.toContain('HIDDEN');
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((line) => line.includes('tenant=HIDDEN'))).toBe(true);
      expect(seen.join()).toContain(GOOD_KEY);
      expect(seen.join()).not.toContain(BAD_KEY);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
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
    // The one fixed sentence, whole: nothing of the exception rides along.
    expect(body).toEqual({
      success: false,
      error:
        'Station does not check a provider at a link-local or cloud metadata address.',
    });
    expect(JSON.stringify(body)).not.toContain(GOOD_KEY);
    expect(outbound).not.toHaveBeenCalled();
    expect(stored).toHaveLength(0);
  });

  test('an address that is not http or https is refused with its own fixed sentence', async () => {
    const outbound = vi.spyOn(globalThis, 'fetch');
    const { app, stored } = buildApp();

    const response = await check(app, {
      config: { baseUrl: 'ftp://models.example/v1', apiKey: GOOD_KEY },
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: 'Station checks only http:// and https:// addresses.',
    });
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

describe('POST /check: a failure is said in fixed sentences, never in its own words', () => {
  // Text a transport error carries and Station does not know: it is not the
  // key and not the address the person typed, so redaction cannot remove it.
  const HOST = 'vault-7.internal.example';
  const FILE = '/srv/station/secrets/app.pem';
  const TOKEN = 'tkn_transport_only_9f31c2';
  const LAN = 'http://192.168.1.50:8080/v1';
  const LEAKS = [HOST, FILE, TOKEN];

  const NO_MODEL =
    'Set a default model on this connection — its "Default model" field — so Station can verify chat directly.';
  const ABSENT = 'This provider offers no model catalog.';
  const KEY_REFUSED = 'The provider did not accept the key.';
  const GENERIC = 'Check the address and the key, then try again.';

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A network failure the way `fetch` raises it: the code sits on the cause. */
  const networkFailure = (code: string | undefined, name = 'Error') => {
    const root = Object.assign(
      new Error(`connect to ${HOST} failed, read ${FILE}, sent ${TOKEN}`),
      { name, ...(code ? { code } : {}) },
    );
    return Object.assign(
      new TypeError(`fetch failed ${HOST} ${FILE} ${TOKEN}`),
      { cause: root },
    );
  };

  const sentinelBody = JSON.stringify({
    error: { message: `denied ${HOST} ${FILE} ${TOKEN}` },
  });

  /** Runs the real route, service and adapter against a stubbed transport. */
  async function checkAgainst(
    transport: (url: string) => Response | Promise<Response>,
    config: Record<string, unknown> = {},
  ) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      transport(
        typeof input === 'string' ? input : (input as Request | URL).toString(),
      ),
    );
    const { app, stored } = buildApp();
    const response = await check(app, {
      config: { baseUrl: LAN, apiKey: GOOD_KEY, ...config },
    });
    const text = await response.text();
    return { response, text, body: JSON.parse(text), stored };
  }

  function expectNoneOfItsOwnWords(text: string) {
    for (const leak of LEAKS) expect(text).not.toContain(leak);
    expect(text).not.toContain(GOOD_KEY);
  }

  test.each([
    [
      'the address is not found',
      'ENOTFOUND',
      'The address could not be found. Check the host name in the address.',
    ],
    [
      'the connection is refused',
      'ECONNREFUSED',
      'Nothing at that address accepted the connection. Check the address and port.',
    ],
    [
      'the connection is cut',
      'ECONNRESET',
      'The connection closed before the provider answered. Try again.',
    ],
    [
      'the connection times out',
      'UND_ERR_CONNECT_TIMEOUT',
      'The provider did not answer in time. Try again.',
    ],
    [
      'the certificate is refused',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'The secure connection could not be set up. Check the address.',
    ],
  ])(
    'when %s, the reason is its fixed sentence and none of the error text is in the answer',
    async (_label, code, sentence) => {
      const { response, text, body, stored } = await checkAgainst(() => {
        throw networkFailure(code);
      });

      expect(response.status).toBe(200);
      expect(body.data.status).toBe('unreachable');
      expect(body.data.reason).toBe(sentence);
      expectNoneOfItsOwnWords(text);
      expect(stored).toHaveLength(0);
    },
  );

  test('a timeout that names itself and carries no code is the timeout sentence', async () => {
    const { body, text } = await checkAgainst(() => {
      throw networkFailure(undefined, 'TimeoutError');
    });

    expect(body.data.status).toBe('unreachable');
    expect(body.data.reason).toBe(
      'The provider did not answer in time. Try again.',
    );
    expectNoneOfItsOwnWords(text);
  });

  test('a failure that names nothing gets the generic sentence, and none of its text', async () => {
    const { body, text } = await checkAgainst(() => {
      throw networkFailure(undefined);
    });

    expect(body.data.status).toBe('unreachable');
    expect(body.data.reason).toBe(GENERIC);
    expectNoneOfItsOwnWords(text);
  });

  test.each([
    [401, KEY_REFUSED],
    [403, KEY_REFUSED],
    [
      429,
      'The provider is limiting requests right now. Wait a minute, then try again.',
    ],
    [503, 'The provider had a problem on its side. Try again later.'],
  ])(
    'a catalogue answered with HTTP %i is its fixed sentence, and the provider’s own body is not said',
    async (status, sentence) => {
      const { body, text } = await checkAgainst(
        () => new Response(sentinelBody, { status }),
      );

      expect(body.data.status).toBe('failed');
      expect(body.data.reason).toBe(sentence);
      expectNoneOfItsOwnWords(text);
    },
  );

  test('a catalogue route that is not there says so, and still asks for a model', async () => {
    const { body, text } = await checkAgainst(
      () => new Response(sentinelBody, { status: 404 }),
    );

    expect(body.data.status).toBe('catalog-unavailable');
    expect(body.data.reason).toBe(`${ABSENT} ${NO_MODEL}`);
    expectNoneOfItsOwnWords(text);
  });

  test('a reply that is not a catalogue is said to be unreadable, without quoting it', async () => {
    const { body, text } = await checkAgainst(
      () =>
        new Response(`<html>${HOST} ${FILE} ${TOKEN}</html>`, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    );

    expect(body.data.status).toBe('catalog-unavailable');
    expect(body.data.reason).toBe(
      `The provider answered, but not in a form Station could read. Check that the address is its API address. ${NO_MODEL}`,
    );
    expectNoneOfItsOwnWords(text);
  });

  test('a test message the provider refuses is its fixed sentence, and the provider’s own body is not said', async () => {
    const { body, text } = await checkAgainst(
      (url) =>
        url.endsWith('/models')
          ? new Response(null, { status: 404 })
          : new Response(sentinelBody, {
              status: 401,
              headers: { 'content-type': 'application/json' },
            }),
      { defaultModel: 'glm-5.3' },
    );

    expect(body.data.status).toBe('failed');
    expect(body.data.testMessage).toBe('failed');
    expect(body.data.reason).toBe(KEY_REFUSED);
    expectNoneOfItsOwnWords(text);
  });

  test('a named model the endpoint does not have is said so, in the fixed sentence', async () => {
    const { body, text } = await checkAgainst(
      (url) =>
        url.endsWith('/models')
          ? new Response(null, { status: 404 })
          : new Response(sentinelBody, {
              status: 404,
              headers: { 'content-type': 'application/json' },
            }),
      { defaultModel: 'glm-5.3' },
    );

    expect(body.data.status).toBe('failed');
    expect(body.data.reason).toBe(
      "The provider has no model by that name. Check the provider's default model, then check again.",
    );
    expectNoneOfItsOwnWords(text);
  });

  test('a test message that fails in transit gets the generic sentence, and none of its text', async () => {
    const { body, text } = await checkAgainst(
      (url) => {
        if (url.endsWith('/models')) return new Response(null, { status: 404 });
        // Not a fetch failure, so the SDK does not retry it.
        throw new Error(
          `socket to ${HOST} broke reading ${FILE} with ${TOKEN}`,
        );
      },
      { defaultModel: 'glm-5.3' },
    );

    expect(body.data.status).toBe('failed');
    expect(body.data.reason).toBe(GENERIC);
    expectNoneOfItsOwnWords(text);
  });

  test('a saved provider keeps transport details out of discovery, test and receipt', async () => {
    const { app, providerService, service } = buildApp([
      {
        id: 'stored',
        name: 'Saved provider',
        type: 'openai-compat',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: LAN, apiKey: GOOD_KEY },
      },
    ]);
    providerService.checkHealth.mockResolvedValue(false);
    const outbound = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(networkFailure('ENOTFOUND'));
    const view = await json(await app.request('/stored'));
    expect(outbound).toHaveBeenCalled();
    expect(view.data.readinessEvidence.check).toMatchObject({
      source: 'catalog-discovery',
      status: 'unreachable',
    });
    expectNoneOfItsOwnWords(JSON.stringify(view));

    const response = await app.request('/stored/test', { method: 'POST' });
    expect(response.status).toBe(200);
    const text = await response.text();
    expectNoneOfItsOwnWords(text);
    const result = JSON.parse(text).data;
    expect(result.healthy).toBe(false);
    expect(result.reason).toBe(
      'The address could not be found. Check the host name in the address.',
    );
    const receipt = service.getModelConnectionCheck('stored');
    expect(receipt).toMatchObject({
      source: 'explicit-test',
      status: 'unreachable',
      reason: result.reason,
    });
    expectNoneOfItsOwnWords(JSON.stringify(receipt));
  });

  test('only the documented fields leave the route on a failure', async () => {
    const { body } = await checkAgainst(() => {
      throw networkFailure('ENOTFOUND');
    });

    expect(Object.keys(body)).toEqual(['success', 'data']);
    expect(Object.keys(body.data).sort()).toEqual([
      'checkedAt',
      'modelCount',
      'models',
      'reason',
      'status',
      'testMessage',
    ]);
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

      const inventory = await settledRows(app, '/models');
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

/** A provider whose catalogue is exactly `listed`; any other request is a chat. */
async function startCatalogueProvider(
  listed: string[],
  options: { chatAnswer?: boolean } = {},
) {
  const server = createServer((request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          object: 'list',
          data: listed.map((id) => ({ id, object: 'model' })),
        }),
      );
      return;
    }
    if (options.chatAnswer) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        `data: ${JSON.stringify({
          id: 'probe',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'any',
          choices: [
            { index: 0, delta: { content: 'pong' }, finish_reason: null },
          ],
        })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    response.writeHead(500);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The five places a catalogue is read, for one provider kept as `zai-echo`. */
async function readFiveRoutes(
  app: ReturnType<typeof buildApp>['app'],
  connection: Record<string, unknown>,
) {
  const checked = await json(await check(app, connection));
  const created = await app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(connection),
  });
  const createdBody = await json(created);
  const reread = await json(await app.request('/zai-echo'));
  const inventory = await settledRows(app, '/models');
  const legacyResponse = await app.request('/legacy/zai-echo/models');
  const legacy = await json(legacyResponse);
  const optionIds = (config: any) =>
    (config?.modelOptions ?? []).map((model: { id: string }) => model.id);
  return {
    checked,
    createdStatus: created.status,
    createdBody,
    reread,
    inventory,
    legacy,
    legacyStatus: legacyResponse.status,
    ids: {
      checked: checked.data.models.map((model: { id: string }) => model.id),
      created: optionIds(createdBody.data?.config),
      reread: optionIds(reread.data?.config),
      inventory: optionIds(
        inventory.data.find((entry: { id: string }) => entry.id === 'zai-echo')
          ?.config,
      ),
      legacy: (legacy.data as Array<{ id: string }>).map((model) => model.id),
    },
    surfaces: [checked, createdBody, reread, inventory, legacy],
  };
}

const keptConnection = (key: string, baseUrl: string) => ({
  id: 'zai-echo',
  kind: 'model',
  type: 'openai-compat',
  name: 'Z.AI Coding Plan',
  enabled: true,
  capabilities: ['llm'],
  config: { baseUrl, apiKey: key },
});

describe('a short credential never hides a working catalogue', () => {
  const ORDINARY = ['mixtral-8x7b', 'flux-dev', 'codex-mini'];

  test('a one-character key keeps three ordinary models that merely contain it, on every route, and drops the echoes of it', async () => {
    // `x` is in all three ordinary ids, as a letter and never as a token.
    const provider = await startCatalogueProvider([
      ORDINARY[0],
      'echo-x',
      ORDINARY[1],
      'x',
      'ns/x',
      'v2.x',
      'run:x',
      ORDINARY[2],
    ]);
    try {
      const { app } = buildApp();
      const read = await readFiveRoutes(
        app,
        keptConnection('x', provider.baseUrl),
      );

      expect(read.checked.data.status).toBe('passed');
      expect(read.checked.data.modelCount).toBe(3);
      expect(read.checked.data.modelListHidden).toBeUndefined();
      expect(read.createdStatus).toBe(201);
      expect(read.legacyStatus).toBe(200);
      for (const [route, ids] of Object.entries(read.ids)) {
        expect(ids, route).toEqual(ORDINARY);
      }
    } finally {
      await provider.close();
    }
  });

  test('a four-character key leaves ordinary ids that merely contain it unchanged on all five surfaces, and drops only the echo of it', async () => {
    // `none` is the placeholder a local server takes. It sits inside both
    // ordinary ids as letters, never as a whole token.
    const expected = ['nonetheless-model', 'model-embednoneend'];
    const provider = await startCatalogueProvider([
      expected[0],
      'echo-none',
      expected[1],
    ]);
    try {
      const { app } = buildApp();
      const read = await readFiveRoutes(
        app,
        keptConnection('none', provider.baseUrl),
      );

      expect(read.checked.data.status).toBe('passed');
      for (const [route, ids] of Object.entries(read.ids)) {
        expect(ids, route).toEqual(expected);
      }
      // The check shows the same names as the ids, not a scrubbed rendering.
      expect(
        read.checked.data.models.map((model: { name: string }) => model.name),
      ).toEqual(expected);
      for (const surface of read.surfaces) {
        expect(JSON.stringify(surface)).not.toContain('[redacted]');
        expect(JSON.stringify(surface)).not.toContain('echo-none');
      }
    } finally {
      await provider.close();
    }
  });

  test.each([
    ['at the boundary: eight characters', 'abcd1234', true],
    ['under the boundary: three characters', 'ab7', false],
  ])(
    'a key %s dropped when only embedded inside an id: %s',
    async (_l, key, dropped) => {
      const embedded = `pre${key}post`;
      const provider = await startCatalogueProvider([
        'glm-5.3',
        embedded,
        'glm-5.3-air',
      ]);
      try {
        const { app } = buildApp();
        const read = await readFiveRoutes(
          app,
          keptConnection(key, provider.baseUrl),
        );

        const expected = dropped
          ? ['glm-5.3', 'glm-5.3-air']
          : ['glm-5.3', embedded, 'glm-5.3-air'];
        for (const [route, ids] of Object.entries(read.ids)) {
          expect(ids, route).toEqual(expected);
        }
        if (dropped) {
          for (const surface of read.surfaces) {
            expect(JSON.stringify(surface)).not.toContain(embedded);
          }
        }
      } finally {
        await provider.close();
      }
    },
  );
});

describe('a catalogue the filter empties is not a pass and not an empty catalogue', () => {
  const HIDDEN =
    "The provider's model list repeated the key, so Station hid it. Enter a default model to finish.";

  test('every listed model repeats the key: the check is not passed, says why, and nothing is shown, on every route', async () => {
    const provider = await startCatalogueProvider(['echo-x', 'x', 'ns/x']);
    try {
      const { app, service, stored } = buildApp();
      const read = await readFiveRoutes(
        app,
        keptConnection('x', provider.baseUrl),
      );

      expect(read.checked.data.status).toBe('catalog-unavailable');
      expect(read.checked.data.reason).toBe(HIDDEN);
      expect(read.checked.data.modelListHidden).toBe(true);
      expect(read.checked.data.models).toEqual([]);
      for (const [route, ids] of Object.entries(read.ids)) {
        expect(ids, route).toEqual([]);
      }
      expect(read.legacyStatus).toBe(200);
      expect(stored).toHaveLength(1);

      // Discovery recorded what happened. It must not call a list that
      // Station hid "the provider's empty catalogue".
      const standing = service.getModelConnectionCheck('zai-echo');
      expect(standing?.status).toBe('catalog-unavailable');
      expect(standing?.reason).toBe(HIDDEN);
      expect(standing?.reason).not.toMatch(/empty model catalog/i);
    } finally {
      await provider.close();
    }
  });

  test('a provider whose catalogue really is empty is still said to be empty', async () => {
    const provider = await startCatalogueProvider([]);
    try {
      const { app, service } = buildApp();
      const read = await readFiveRoutes(
        app,
        keptConnection('x', provider.baseUrl),
      );

      expect(read.checked.data.modelListHidden).toBeUndefined();
      expect(service.getModelConnectionCheck('zai-echo')?.reason).toMatch(
        /empty model catalog/i,
      );
    } finally {
      await provider.close();
    }
  });

  test('a model the person named goes on to the test message, and a pass is real', async () => {
    const provider = await startCatalogueProvider(['echo-x', 'x'], {
      chatAnswer: true,
    });
    try {
      const { app, stored } = buildApp();
      const body = await json(
        await check(app, {
          config: {
            baseUrl: provider.baseUrl,
            apiKey: 'x',
            defaultModel: 'glm-5.3',
          },
        }),
      );

      expect(body.data.status).toBe('passed');
      expect(body.data.testMessage).toBe('sent');
      expect(body.data.models).toEqual([]);
      expect(stored).toHaveLength(0);
    } finally {
      await provider.close();
    }
  });
});

/** Nothing listens here, so a read of a saved provider fails fast and offline. */
const DEAD_ADDRESS = 'http://127.0.0.1:9/v1';

describe('a save that fails says whether it wrote anything', () => {
  const kept = (baseUrl: string) => ({
    id: 'zai-write',
    kind: 'model',
    type: 'openai-compat',
    name: 'Z.AI Coding Plan',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl, apiKey: GOOD_KEY },
  });
  const send = (
    app: ReturnType<typeof buildApp>['app'],
    path: string,
    method: 'POST' | 'PUT',
    body: unknown,
  ) =>
    app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  test.each([
    ['create', 'POST', '/'],
    ['replace', 'PUT', '/zai-write'],
  ] as const)(
    'an error after the %s was written is a 500 that says the outcome is unknown, and the record stays saved',
    async (_l, method, path) => {
      const address = DEAD_ADDRESS;
      const { app, service, stored } = buildApp(
        method === 'PUT' ? [{ ...kept(address) }] : [],
      );
      // The write lands; the step after it fails.
      vi.spyOn(
        service as unknown as {
          invalidateQuotaSnapshot(id: string): Promise<void>;
        },
        'invalidateQuotaSnapshot',
      ).mockRejectedValue(new Error('quota snapshot store unavailable'));

      const response = await send(app, path, method, {
        ...kept(address),
        name: 'Renamed after the write',
      });
      const body = await json(response);

      expect(response.status).toBe(500);
      expect(body.success).toBe(false);
      expect(body.code).toBe('connection_save_outcome_unknown');
      // Not a refusal: a client must not read it as "nothing was saved".
      expect(body.persisted).toBeUndefined();
      expect(body.error).not.toMatch(/quota/i);
      // The record is durable, as the 500 says it may be.
      expect(stored).toHaveLength(1);
      expect(stored[0].name).toBe('Renamed after the write');
      const reread = await app.request('/zai-write');
      expect(reread.status).toBe(200);
    },
  );

  test('an error while reloading the saved row is the same 500, never a 400', async () => {
    const { app, providerService, stored } = buildApp();
    providerService.listProviderConnections.mockImplementation(() => {
      if (stored.length) throw new Error('row store unavailable');
      return stored;
    });

    const response = await send(app, '/', 'POST', kept(DEAD_ADDRESS));
    const body = await json(response);

    expect(response.status).toBe(500);
    expect(body.code).toBe('connection_save_outcome_unknown');
    expect(body.persisted).toBeUndefined();
    expect(providerService.saveProviderConnection).toHaveBeenCalledTimes(1);
    expect(stored).toHaveLength(1);
  });

  test('the legacy create answers the same when the write itself fails part-way', async () => {
    const { app, providerService, stored } = buildApp();
    providerService.saveProviderConnection.mockImplementation(
      async (connection: any) => {
        stored.push(connection);
        throw new Error('index write failed');
      },
    );

    const response = await send(app, '/legacy', 'POST', {
      type: 'openai-compat',
      name: 'Z.AI Coding Plan',
      enabled: true,
      capabilities: ['llm'],
      config: {
        baseUrl: DEAD_ADDRESS,
        apiKey: GOOD_KEY,
      },
    });
    const body = await json(response);

    expect(response.status).toBe(500);
    expect(body.code).toBe('connection_save_outcome_unknown');
    expect(body.persisted).toBeUndefined();
    expect(stored).toHaveLength(1);
  });

  test.each([
    [
      'an address changed without the key',
      () => ({
        path: '/zai-write',
        method: 'PUT' as const,
        initial: true,
        body: {
          ...kept('http://127.0.0.1:8/v1'),
          config: {
            baseUrl: 'http://127.0.0.1:8/v1',
            apiKeyConfigured: true,
          },
        },
        status: 400,
      }),
    ],
    [
      'a body the schema refuses',
      () => ({
        path: '/',
        method: 'POST' as const,
        initial: false,
        body: { kind: 'model', type: 'openai-compat' },
        status: 400,
      }),
    ],
    [
      'a create naming a connection that already exists',
      () => ({
        path: '/',
        method: 'POST' as const,
        initial: true,
        body: kept(DEAD_ADDRESS),
        status: 409,
      }),
    ],
  ])(
    'a refusal before the write carries the marker and leaves storage byte-identical: %s',
    async (_l, scenario) => {
      const { path, method, initial, body: sent, status } = scenario();
      const { app, stored, providerService } = buildApp(
        initial ? [kept(DEAD_ADDRESS)] : [],
      );
      const before = JSON.stringify(stored);

      const response = await send(app, path, method, sent);
      const body = await json(response);

      expect(response.status).toBe(status);
      expect(body.success).toBe(false);
      expect(body.persisted).toBe(false);
      expect(providerService.saveProviderConnection).not.toHaveBeenCalled();
      expect(JSON.stringify(stored)).toBe(before);
    },
  );
});

describe('DELETE: a failure says whether anything was deleted', () => {
  const kept = {
    id: 'zai-delete',
    kind: 'model',
    type: 'openai-compat',
    name: 'Z.AI Coding Plan',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl: DEAD_ADDRESS, apiKey: GOOD_KEY },
  };
  /** The modern route, and the legacy route's mount point. */
  const routes = [
    ['modern', ''],
    ['legacy', '/legacy'],
  ] as const;

  const withProviderService = (
    providerService: ReturnType<typeof buildApp>['providerService'],
    stored: any[],
  ) => {
    // The real storage removes the row, then a later step fails.
    providerService.deleteProviderConnection.mockImplementation(
      async (id: string) => {
        stored.splice(
          stored.findIndex((entry) => entry.id === id),
          1,
        );
      },
    );
  };

  test.each(routes)(
    'a refusal before anything was deleted carries the marker and leaves storage byte-identical: %s',
    async (_route, mount) => {
      const { app, stored, providerService } = buildApp([{ ...kept }]);
      const before = JSON.stringify(stored);

      const response = await app.request(`${mount}/no-such-provider`, {
        method: 'DELETE',
      });
      const body = await json(response);

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(body.success).toBe(false);
      expect(body.persisted).toBe(false);
      expect(providerService.deleteProviderConnection).not.toHaveBeenCalled();
      expect(JSON.stringify(stored)).toBe(before);
    },
  );

  test('a failure after the modern delete reached storage is a 500 that says the outcome is unknown, and the row is gone', async () => {
    const { app, service, stored, providerService } = buildApp([{ ...kept }]);
    withProviderService(providerService, stored);
    vi.spyOn(
      service as unknown as {
        invalidateQuotaSnapshot(id: string): Promise<void>;
      },
      'invalidateQuotaSnapshot',
    ).mockRejectedValue(new Error('quota snapshot store unavailable'));

    const response = await app.request('/zai-delete', { method: 'DELETE' });
    const body = await json(response);

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.code).toBe('connection_delete_outcome_unknown');
    // Not a refusal: a client must not read it as "it still exists".
    expect(body.persisted).toBeUndefined();
    expect(body.error).not.toMatch(/quota/i);
    expect(stored).toHaveLength(0);
  });

  test('a failure after the legacy delete reached storage is the same 500, and the row is gone', async () => {
    const { app, stored, providerService } = buildApp([{ ...kept }]);
    providerService.deleteProviderConnection.mockImplementation(
      async (id: string) => {
        stored.splice(
          stored.findIndex((entry) => entry.id === id),
          1,
        );
        throw new Error('post-delete fingerprint read failed');
      },
    );

    const response = await app.request('/legacy/zai-delete', {
      method: 'DELETE',
    });
    const body = await json(response);

    expect(response.status).toBe(500);
    expect(body.code).toBe('connection_delete_outcome_unknown');
    expect(body.persisted).toBeUndefined();
    expect(body.error).not.toMatch(/fingerprint/i);
    expect(stored).toHaveLength(0);
  });

  test('a delete that succeeds still answers 200', async () => {
    const { app, stored, providerService } = buildApp([{ ...kept }]);
    withProviderService(providerService, stored);

    const response = await app.request('/zai-delete', { method: 'DELETE' });

    expect(response.status).toBe(200);
    expect((await json(response)).success).toBe(true);
    expect(stored).toHaveLength(0);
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
