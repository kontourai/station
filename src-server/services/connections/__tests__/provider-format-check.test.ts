import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { engineProxyLaunch } from '../engine-proxy-routing.js';
import { detectProviderFormats } from '../provider-format-check.js';

const KEY = 'sk-format-probe-key';

interface Seen {
  method: string;
  path: string;
  body: string;
}

type Handler = (method: string, path: string, response: ServerResponse) => void;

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
      handler(request.method ?? '', path, response);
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

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** What an OpenAI-style server says to an empty body. */
const openAiError = {
  error: {
    message: 'you must provide a model parameter',
    type: 'invalid_request_error',
    param: null,
    code: null,
  },
};
/** What an Anthropic-style server says to an empty body. */
const anthropicError = {
  type: 'error',
  error: { type: 'invalid_request_error', message: 'model: field required' },
};

const detect = (address: string) =>
  detectProviderFormats(
    { address, apiKey: KEY, fetch },
    AbortSignal.timeout(10_000),
  );

describe('asking an address which formats it answers', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  test('an address that answers every POST with one generic 400 settles nothing, for every format', async () => {
    // A gateway or a content validator that refuses an empty body before it
    // looks at the route: the same answer to a route that cannot exist.
    server = await startServer((_method, _path, response) =>
      json(response, 400, openAiError),
    );

    expect(await detect(`${server.origin}/v1`)).toEqual({
      'openai-chat': 'unknown',
      'openai-responses': 'unknown',
      'anthropic-messages': 'unknown',
    });
  });

  test('a generic 400 whose body is not a protocol error also settles nothing', async () => {
    server = await startServer((_method, _path, response) =>
      json(response, 400, { message: 'bad request' }),
    );

    expect(await detect(`${server.origin}/v1`)).toEqual({
      'openai-chat': 'unknown',
      'openai-responses': 'unknown',
      'anthropic-messages': 'unknown',
    });
  });

  test('a real protocol error on the right route only answers for that route only', async () => {
    server = await startServer((_method, path, response) => {
      if (path === '/v1/messages') return json(response, 400, anthropicError);
      if (path === '/v1/chat/completions')
        return json(response, 400, openAiError);
      return json(response, 404, { detail: 'Not Found' });
    });

    expect(await detect(`${server.origin}/v1`)).toEqual({
      'openai-chat': 'answers',
      'openai-responses': 'does-not-answer',
      'anthropic-messages': 'answers',
    });
  });

  test('an Anthropic route that answers in OpenAI’s error shape is not Anthropic’s', async () => {
    server = await startServer((_method, path, response) => {
      if (path === '/v1/chat/completions')
        return json(response, 400, openAiError);
      if (path === '/v1/messages') return json(response, 400, openAiError);
      return json(response, 404, { detail: 'Not Found' });
    });

    const answers = await detect(`${server.origin}/v1`);
    expect(answers['anthropic-messages']).toBe('unknown');
    expect(answers['openai-chat']).toBe('answers');
  });

  test('Sol 3: a gateway that validates the target and refuses the control path settles nothing, for every format', async () => {
    // A gateway-shaped policy: an OpenAI-shaped 400 from request validation on
    // the real routes, and a 403 for any path it does not serve to this caller.
    // The difference between the two can come from its policy, not from routes.
    server = await startServer((_method, path, response) =>
      /station-probe/.test(path)
        ? json(response, 403, { error: { message: 'forbidden' } })
        : path === '/v1/messages'
          ? json(response, 400, anthropicError)
          : json(response, 400, openAiError),
    );

    expect(await detect(`${server.origin}/v1`)).toEqual({
      'openai-chat': 'unknown',
      'openai-responses': 'unknown',
      'anthropic-messages': 'unknown',
    });
  });

  test.each([401, 403, 429, 500, 200])(
    'Sol 3: a control answered with %i is not a clear missing route',
    async (status) => {
      server = await startServer((_method, path, response) =>
        /station-probe/.test(path)
          ? json(response, status, { error: { message: 'x' } })
          : json(response, 400, openAiError),
      );

      const answers = await detect(`${server.origin}/v1`);

      expect(answers['openai-chat']).toBe('unknown');
    },
  );

  test.each([404, 405, 501])(
    'Sol 3: a control answered with %i, a clear missing route, still lets the protocol error answer',
    async (status) => {
      server = await startServer((_method, path, response) =>
        /station-probe/.test(path)
          ? json(response, status, { detail: 'Not Found' })
          : json(response, 400, openAiError),
      );

      const answers = await detect(`${server.origin}/v1`);

      expect(answers['openai-chat']).toBe('answers');
    },
  );

  test('a 404 behind a policy that hides every route is unknown, not "does not answer"', async () => {
    // Every path, served or not, is a 404 until a request is allowed through.
    server = await startServer((_method, _path, response) =>
      json(response, 404, { error: 'not found' }),
    );

    expect(await detect(`${server.origin}/v1`)).toEqual({
      'openai-chat': 'unknown',
      'openai-responses': 'unknown',
      'anthropic-messages': 'unknown',
    });
  });

  test('a LiteLLM-shaped proxy answers on the paths it publishes, with or without /v1', async () => {
    const litellm: Handler = (_method, path, response) => {
      const route = path.replace(/^\/v1(?=\/)/, '');
      if (route === '/chat/completions' || route === '/responses')
        return json(response, 400, openAiError);
      if (path === '/v1/messages') return json(response, 400, anthropicError);
      return json(response, 404, { detail: 'Not Found' });
    };
    server = await startServer(litellm);

    const expected = {
      'openai-chat': 'answers',
      'openai-responses': 'answers',
      'anthropic-messages': 'answers',
    };
    expect(await detect(server.origin)).toEqual(expected);
    expect(await detect(`${server.origin}/v1`)).toEqual(expected);
  });

  test('an LM Studio-shaped server answers chat and responses under /v1, and says plainly that it has no messages route', async () => {
    server = await startServer((_method, path, response) => {
      if (path === '/v1/chat/completions' || path === '/v1/responses')
        return json(response, 400, openAiError);
      return json(response, 404, {
        error: `Unexpected endpoint or method. (POST ${path})`,
      });
    });

    expect(await detect(`${server.origin}/v1`)).toEqual({
      'openai-chat': 'answers',
      'openai-responses': 'answers',
      'anthropic-messages': 'does-not-answer',
    });
  });

  test('an empty body is sent to each route, with no model and no more than the probe', async () => {
    server = await startServer((_method, _path, response) =>
      json(response, 404, {}),
    );
    await detect(`${server.origin}/v1`);

    expect(server.seen.every((entry) => entry.method === 'POST')).toBe(true);
    expect(server.seen.every((entry) => entry.body === '{}')).toBe(true);
  });

  test('an answer is never longer than three enumerated values', async () => {
    server = await startServer((_method, _path, response) => {
      response.writeHead(400, { 'content-type': 'application/json' });
      // A body far past what Station reads: the check is not held open by it.
      response.end(JSON.stringify({ error: { message: 'x'.repeat(200_000) } }));
    });

    const answers = await detect(`${server.origin}/v1`);
    expect(Object.values(answers).every((a) => a === 'unknown')).toBe(true);
  });
});

describe('the destination preflight observes the caller’s deadline', () => {
  test('a resolver that never answers ends the request when the signal aborts, as an abort and not a pass', async () => {
    const { createProviderCheckFetch } = await import(
      '../provider-check-destination.js'
    );
    const reached = vi.fn();
    const guarded = createProviderCheckFetch(
      () => new Promise<string[]>(() => undefined),
      reached,
    );
    const started = Date.now();

    const outcome = await guarded('http://stalled.example.test/v1', {
      signal: AbortSignal.timeout(150),
    }).then(
      () => 'resolved',
      (error: Error) => error.name,
    );

    expect(outcome).toBe('TimeoutError');
    expect(Date.now() - started).toBeLessThan(5_000);
    // The request was never sent: the destination was never cleared.
    expect(reached).not.toHaveBeenCalled();
  });
});

describe('the format check asks where each engine will', () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /** The route an engine's launch hands its base to, plus the path the engine appends. */
  function launchRoute(engine: 'claude' | 'codex', address: string): string {
    const launch = engineProxyLaunch(engine, { proxyConnectionId: 'p' }, [
      {
        id: 'p',
        type: 'openai-compat',
        name: 'P',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: address, apiKey: KEY },
      },
    ]);
    if (engine === 'claude')
      return `${launch.env?.ANTHROPIC_BASE_URL}/v1/messages`;
    const arg = launch.args.find((entry) => entry.includes('base_url='));
    const base = /base_url="([^"]+)"/.exec(arg ?? '')?.[1];
    return `${base}/responses`;
  }

  test.each([
    ['without /v1', ''],
    ['with /v1', '/v1'],
    ['under a prefix', '/prefix'],
    ['under a prefix with /v1', '/prefix/v1'],
  ])(
    'an address %s is asked on the route launch gives the engine, for both engines',
    async (_label, suffix) => {
      // The server serves exactly the routes the two engines will send to, and
      // nothing else, so a probe that asks anywhere else cannot find it.
      let origin = '';
      server = await startServer((_method, path, response) => {
        const wanted = [
          new URL(launchRoute('claude', `${origin}${suffix}`)).pathname,
          new URL(launchRoute('codex', `${origin}${suffix}`)).pathname,
        ];
        if (path === wanted[0]) return json(response, 400, anthropicError);
        if (path === wanted[1]) return json(response, 400, openAiError);
        return json(response, 404, { detail: 'Not Found' });
      });
      origin = server.origin;

      const answers = await detect(`${origin}${suffix}`);

      expect(answers['anthropic-messages']).toBe('answers');
      expect(answers['openai-responses']).toBe('answers');
    },
  );

  test('a server that serves only the route Codex does not use is not admitted for Codex', async () => {
    // `/responses` without `/v1` is where the old probe asked, and not where
    // Codex sends: a proxy serving only that is not one Codex can use.
    server = await startServer((_method, path, response) =>
      path === '/responses'
        ? json(response, 400, openAiError)
        : json(response, 404, { detail: 'Not Found' }),
    );

    const answers = await detect(server.origin);

    expect(answers['openai-responses']).not.toBe('answers');
  });
});
