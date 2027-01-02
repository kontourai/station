import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
} from '@kontourai/station-contracts/environment-security';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PAIRING_SCOPE_ROUTE_TABLE } from '../../../security/pairing-route-scopes.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import type { Logger } from '../../../utils/logger.js';
import { RouteError } from '../../../utils/route-error.js';
import {
  configureRuntimeHttp,
  resolveRuntimeCorsOrigin,
} from '../runtime-http.js';

test.each([
  // A newly declared read-tier POST must obey the same HTTP side-effect rule.
  ...PAIRING_SCOPE_ROUTE_TABLE.filter(
    (route) =>
      route.method === 'POST' &&
      route.scope === PAIRING_SCOPE_ORCHESTRATION_READ,
  ).map(
    (route) =>
      ['POST', route.prefix.replace(/:[^/]+/g, 'fixture'), 200, []] as const,
  ),
  ['POST', '/api/projects/demo/file-preview', 200, []],
  ['POST', '/api/projects/demo/file-preview/download', 200, []],
  ['POST', '/api/projects/demo/file-preview/exists', 200, []],
  ['POST', '/api/projects/demo/file-preview/changes', 200, []],
  ['POST', '/api/projects/demo/file-preview/changes/', 200, []],
  ['POST', '/api/projects/demo/file-preview/visual/', 200, []],
  ['POST', '/api/projects/demo/file-preview/visual/extra', 200, ['projects']],
  ['PUT', '/api/projects/demo/file-preview/visual', 200, ['projects']],
  ['POST', '/api/projects/demo/plugin-draft/lease', 200, []],
  ['POST', '/api/projects/demo/plugin-draft/lease/', 200, []],
  ['GET', '/api/registry/layouts/installed', 200, []],
  [
    'POST',
    '/api/registry/layouts/plugin%3Aexample%3Areview/disable',
    200,
    ['projects', 'registry'],
  ],
  [
    'POST',
    '/api/registry/layouts/builtin%3Acoding/enable',
    200,
    ['projects', 'registry'],
  ],
  [
    'POST',
    '/api/registry/layouts/builtin%3Areview/install',
    200,
    ['projects', 'registry'],
  ],
  [
    'DELETE',
    '/api/registry/layouts/plugin%3Aexample%3Areview',
    200,
    ['projects', 'registry', 'skills', 'integrations', 'agents'],
  ],
  [
    'POST',
    '/api/registry/skills/install',
    201,
    ['skills', 'integrations', 'agents'],
  ],
  ['POST', '/api/projects/demo/room/messages', 200, []],
  ['POST', '/api/projects/demo/channels/c/messages/', 200, []],
  ['POST', '/api/projects/demo/room/messages/m/edit', 200, []],
  ['POST', '/api/projects/demo/channels/c/messages/m/delete', 200, []],
  ['POST', '/api/projects/demo/room/messages/m/reactions', 200, []],
  ['POST', '/api/projects/demo/channels/c/typing', 200, []],
  ['POST', '/api/projects/skills/room/presence', 200, []],
  ['POST', '/api/projects/demo/room/messages/m/other', 200, ['projects']],
  ['PUT', '/api/projects/demo/room/messages', 200, ['projects']],
  ['POST', '/api/projects/demo/channels', 200, ['projects']],
  ['POST', '/api/projects/demo/room/init', 200, ['projects']],
  ['POST', '/agents/demo/chat', 200, []],
  ['POST', '/agents/demo/chat/', 200, []],
  ['POST', '/api/projects/demo/file-preview', 400, []],
  ['POST', '/api/projects/demo/knowledge/search', 200, []],
  ['POST', '/api/projects/demo/knowledge/ns/notes/search', 200, []],
  ['POST', '/api/knowledge/search', 200, []],
  ['POST', '/api/knowledge/index/search', 200, []],
  ['POST', '/api/knowledge/roots/validate', 200, []],
  // The receiver contribution query is a POST-carried read: no invalidation,
  // or the query refetches itself. The offer PUT is a real config mutation.
  ['POST', '/api/project-contributions/query', 200, []],
  ['POST', '/api/analytics/recipient-candidates/demo/outcomes', 200, []],
  ['POST', '/api/analytics/recipient-candidates/demo/query', 200, []],
  ['PUT', '/api/project-contributions/offer', 200, ['config']],
  ['PUT', '/api/feature-previews/pane-apps', 200, ['feature-previews']],
  ['PUT', '/api/feature-previews/pane-apps', 403, []],
  ['GET', '/api/projects/demo', 200, []],
  ['PATCH', '/api/projects/demo', 200, ['projects']],
  ['POST', '/api/projects', 201, ['projects']],
  ['POST', '/api/orchestration/delegations', 200, ['tasks']],
  ['POST', '/api/tasks/task-1/work-chats', 200, ['tasks']],
  ['DELETE', '/api/tasks/task-1/work-chats', 200, ['tasks']],
  ['GET', '/api/tasks', 200, []],
  ['POST', '/api/tasks/task-1/room/live', 200, []],
  ['POST', '/api/tasks/task-1/room/edit-plan', 200, []],
  ['POST', '/api/tasks/task-1/room/batches', 200, []],
  ['DELETE', '/api/tasks/task-1/work-chats', 409, ['tasks']],
  ['POST', '/api/projects/demo/plugin-draft/lease/extra', 200, ['projects']],
  ['PUT', '/api/projects/demo/plugin-draft/lease', 200, ['projects']],
  ['PUT', '/api/projects/demo/file-preview/changes', 200, ['projects']],
  ['POST', '/api/projects/demo/file-preview/changes/extra', 200, ['projects']],
  ['POST', '/agents', 201, ['agents']],
  ['PATCH', '/agents/demo', 200, ['agents']],
  ['DELETE', '/agents/demo', 200, ['agents']],
  ['DELETE', '/agents/demo', 401, []],
  ['DELETE', '/agents/demo', 403, []],
  ['DELETE', '/agents/demo', 500, ['agents']],
  ['POST', '/agents/demo/chat/extra', 200, ['agents']],
  ['PUT', '/agents/demo/chat', 200, ['agents']],
  ['PUT', '/api/projects/demo/file-preview', 200, ['projects']],
  ['POST', '/api/projects/demo/file-preview/rebuild', 200, ['projects']],
  ['POST', '/api/knowledge/index/rebuild', 200, ['knowledge']],
  [
    'POST',
    '/api/projects/demo/knowledge/upload',
    200,
    ['projects', 'knowledge'],
  ],
] as const)(
  'HTTP data-change effects: %s %s (%s)',
  async (method, path, status, keys) => {
    const emit = vi.fn();
    const logger: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      fatal: vi.fn(),
      child: vi.fn().mockReturnThis(),
      setLevel: vi.fn(),
      getLevel: vi.fn(() => 'info' as const),
    };
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit } as unknown as EventBus,
    });
    app.on(method, path, (c) =>
      c.json({ success: status < 400, data: {} }, status),
    );
    const response = await app.request(`http://station.test${path}`, {
      method,
    });
    expect(response.status).toBe(status);
    if (keys.length)
      expect(emit).toHaveBeenCalledExactlyOnceWith(SERVER_EVENTS.DATA_CHANGED, {
        keys,
      });
    else expect(emit).not.toHaveBeenCalled();
  },
);
function createCapturingLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
    setLevel: vi.fn(),
    getLevel: vi.fn(() => 'info' as const),
  } as unknown as Logger;
}

describe('resolveRuntimeCorsOrigin', () => {
  const originalAllowedOrigins = process.env.ALLOWED_ORIGINS;

  afterEach(() => {
    if (originalAllowedOrigins === undefined) {
      delete process.env.ALLOWED_ORIGINS;
    } else {
      process.env.ALLOWED_ORIGINS = originalAllowedOrigins;
    }
    vi.restoreAllMocks();
  });

  test('allows localhost, tauri, and private-network origins', () => {
    expect(resolveRuntimeCorsOrigin('http://localhost:5173')).toBe(
      'http://localhost:5173',
    );
    expect(resolveRuntimeCorsOrigin('http://tauri.localhost')).toBe(
      'http://tauri.localhost',
    );
    expect(resolveRuntimeCorsOrigin('https://tauri.localhost')).toBe(
      'https://tauri.localhost',
    );
    expect(resolveRuntimeCorsOrigin('http://192.168.1.14:3000')).toBe(
      'http://192.168.1.14:3000',
    );
    expect(resolveRuntimeCorsOrigin('http://10.0.0.8:3000')).toBe(
      'http://10.0.0.8:3000',
    );
    expect(resolveRuntimeCorsOrigin('http://172.20.1.20:3000')).toBe(
      'http://172.20.1.20:3000',
    );
  });

  test('allows configured origins and rejects everything else', () => {
    process.env.ALLOWED_ORIGINS =
      'https://app.example.com,https://ops.example.com';

    expect(resolveRuntimeCorsOrigin('https://app.example.com')).toBe(
      'https://app.example.com',
    );
    expect(resolveRuntimeCorsOrigin('https://unknown.example.com')).toBeNull();
  });

  test.each([
    [
      'GET',
      '/api/orchestration/events',
      // x-station-stream-epoch: sent with the resume cursor once the client
      // knows the store epoch, so a refusal blocks that reconnect.
      'last-event-id, x-station-client-session, x-station-background-refresh, x-station-stream-epoch',
    ],
    ['PATCH', '/api/me/preferences', 'content-type, if-match'],
    ['POST', '/api/orchestration/chat', 'content-type, x-station-written-for'],
  ])(
    'admits cross-origin %s %s request headers',
    async (method, path, requestedHeaders) => {
      const logger: Logger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: vi.fn().mockReturnThis(),
        setLevel: vi.fn(),
        getLevel: vi.fn(() => 'info' as const),
      };
      const app = new Hono();
      // The SECURITY path is the one with the static allowlist; the no-security
      // fallback uses hono/cors, which reflects whatever the request asks for
      // and can never block a header. This regression is only expressible here.
      configureRuntimeHttp({
        app: app as never,
        logger,
        eventBus: { emit: vi.fn() } as unknown as EventBus,
        security: {
          allowedOrigins: ['http://localhost:5173'],
          verifyCredential: () => true,
          resolveGrantedScope: () => DEFAULT_GRANT_PAIRING_SCOPE,
        },
      });

      const response = await app.request(
        `http://station.test${path}`,
        {
          method: 'OPTIONS',
          headers: {
            Origin: 'http://localhost:5173',
            'Access-Control-Request-Method': method,
            'Access-Control-Request-Headers': requestedHeaders,
          },
        },
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
      );

      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
        'http://localhost:5173',
      );
      expect(
        response.headers.get('Access-Control-Allow-Methods')?.split(', '),
      ).toContain(method);
      const allowed = (
        response.headers.get('Access-Control-Allow-Headers') ?? ''
      )
        .split(',')
        .map((header) => header.trim().toLowerCase());
      // Browsers match preflight headers case-insensitively; membership in the
      // normalized list is required before the browser sends the request.
      for (const header of requestedHeaders.split(', '))
        expect(allowed).toContain(header);
      expect(allowed).toContain('authorization');
      expect(allowed).toContain('x-station-client-session');
      expect(allowed).toContain('x-station-background-refresh');
    },
  );

  test('station#1848: the access log never reports a stream-open time as a request duration', async () => {
    const logger: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      fatal: vi.fn(),
      child: vi.fn().mockReturnThis(),
      setLevel: vi.fn(),
      getLevel: vi.fn(() => 'info' as const),
    };
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    // A handler that returns immediately while its body keeps writing — the
    // exact shape of `streamSSE`, and the reason a 15-minute connection used
    // to log an indistinguishable `200 1ms`.
    app.get('/stream', (c) => {
      c.header('Content-Type', 'text/event-stream');
      return c.body(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': open\n\n'));
          },
        }),
      );
    });
    app.get('/plain', (c) => c.json({ ok: true }));

    await app.request('http://station.test/stream');
    await app.request('http://station.test/plain');

    // `/stream` opens a long-lived connection, so it stays at `info`;
    // `/plain` is a completed successful read and is now `debug`. Both lines
    // keep the identical shape, which is what this test is about.
    const lines = [
      ...vi.mocked(logger.info).mock.calls,
      ...vi.mocked(logger.debug).mock.calls,
    ].map(([message]) => String(message));
    const streamLine = lines.find((line) => line.includes('/stream')) ?? '';
    const plainLine = lines.find((line) => line.includes('/plain')) ?? '';

    expect(streamLine).toContain('stream-open-after=');
    // The failure this pins: a bare `<n>ms` in the duration position on a
    // streaming response is read as the request having completed in that time.
    expect(streamLine).not.toMatch(/ 200 \d+ms /);
    expect(plainLine).toMatch(/ 200 \d+ms /);
    expect(plainLine).not.toContain('stream-open-after=');
  });

  test('a completed successful read logs at debug; everything else stays at info', async () => {
    const logger: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      fatal: vi.fn(),
      child: vi.fn().mockReturnThis(),
      setLevel: vi.fn(),
      getLevel: vi.fn(() => 'info' as const),
    };
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    app.get('/read', (c) => c.json({ ok: true }));
    app.get('/cached', (c) => c.body(null, 304));
    app.get('/gone', (c) => c.json({ ok: false }, 404));
    app.post('/write', (c) => c.json({ ok: true }));
    app.delete('/remove', (c) => c.body(null, 204));
    app.get('/events', (c) => {
      c.header('Content-Type', 'text/event-stream');
      return c.body(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': open\n\n'));
          },
        }),
      );
    });

    await app.request('http://station.test/read');
    await app.request('http://station.test/cached');
    await app.request('http://station.test/gone');
    await app.request('http://station.test/write', { method: 'POST' });
    await app.request('http://station.test/remove', { method: 'DELETE' });
    await app.request('http://station.test/events');

    // Only the access-log lines; `configureRuntimeHttp` is free to say other
    // things at either level without this test caring.
    const requestLines = (level: 'info' | 'debug') =>
      vi
        .mocked(level === 'info' ? logger.info : logger.debug)
        .mock.calls.map(([message]) => String(message))
        .filter((line) => /^[A-Z]+ \/\S* \d{3} /.test(line))
        // The elapsed figure is real wall time; the shape around it is what
        // this test pins.
        .map((line) => line.replace(/\d+ms/, '<ms>'));

    // The ~70k/day an idle desktop wrote, and nothing else.
    expect(requestLines('debug').sort()).toEqual([
      'GET /cached 304 <ms> origin=none',
      'GET /read 200 <ms> origin=none',
    ]);
    // A failed read, both mutations (a 204 is still a write), and an SSE
    // connection opening — which is the START of something long-lived, not a
    // completed read.
    expect(requestLines('info').sort()).toEqual([
      'DELETE /remove 204 <ms> origin=none',
      'GET /events 200 stream-open-after=<ms> origin=none',
      'GET /gone 404 <ms> origin=none',
      'POST /write 200 <ms> origin=none',
    ]);
  });

  test('answers a RouteError with its own status, code, details, and a correlation id', async () => {
    const logger = createCapturingLogger();
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    app.get('/missing', () => {
      throw new RouteError(404, 'Workflow not found', {
        code: 'workflow_not_found',
        details: { workflowId: 'build.ts' },
      });
    });
    app.get('/bare', () => {
      throw new RouteError(409, 'Workflow already exists');
    });

    const response = await app.request('http://station.test/missing');
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      success: false,
      // A string, at the top level, exactly where every existing client
      // reader looks for it today.
      error: 'Workflow not found',
      code: 'workflow_not_found',
      details: { workflowId: 'build.ts' },
      correlationId: expect.any(String),
    });

    // Absent, not present-and-undefined: a client reading `'code' in body`
    // must not see a key the route never set.
    const bare = await app.request('http://station.test/bare');
    expect(bare.status).toBe(409);
    const bareBody = (await bare.json()) as Record<string, unknown>;
    expect(Object.keys(bareBody).sort()).toEqual([
      'correlationId',
      'error',
      'success',
    ]);
  });

  test("a RouteError's message is still sanitized on its way out", async () => {
    const logger = createCapturingLogger();
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    // A reviewed literal with an interpolated half — the shape a route
    // actually writes. The route vouched for the sentence; nobody vouched
    // for the path the service put inside it.
    const secretPath = `/Users/${'someone'}/station/agents/private/workflows/build.ts`;
    app.get('/leaky', () => {
      throw new RouteError(400, `Could not read ${secretPath}`);
    });

    const response = await app.request('http://station.test/leaky');
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(400);
    expect(body.error).not.toContain('someone');
    expect(body.error).not.toContain('/station/agents/private');
    expect(body.error).toContain('Could not read');
    // The sanitizer's own marker, not merely "the string changed".
    expect(body.error).toBe('Could not read [REDACTED_PATH]');
    // The log line carries the same redacted text, not the original.
    const warned = vi.mocked(logger.warn).mock.calls.at(-1)?.[1] as {
      clientMessage: string;
    };
    expect(warned.clientMessage).toBe(body.error);
  });

  test("a RouteError's details are redacted, not copied through", async () => {
    const logger = createCapturingLogger();
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    // `details` is structure, so the boundary's free-text sanitizer cannot
    // reach into it. Nested on purpose: a shallow pass would leave the
    // second row untouched.
    app.get('/detailed', () => {
      throw new RouteError(400, 'Validation failed', {
        details: {
          fieldErrors: { token: [`ghp_${'A'.repeat(36)}`] },
          context: {
            source: `/Users/${'someone'}/station/agents/planner/build.ts`,
          },
          attempts: 3,
        },
      });
    });

    const response = await app.request('http://station.test/detailed');
    const body = (await response.json()) as {
      details: {
        fieldErrors: { token: string[] };
        context: { source: string };
        attempts: number;
      };
    };
    const rendered = JSON.stringify(body);

    expect(response.status).toBe(400);
    expect(rendered).not.toContain('ghp_');
    expect(rendered).not.toContain('someone');
    expect(body.details.context.source).toBe('[REDACTED_PATH]');
    // Structure and non-string values survive: this redacts, it does not
    // flatten the object a client is meant to read.
    expect(body.details.attempts).toBe(3);
    expect(Object.keys(body.details).sort()).toEqual([
      'attempts',
      'context',
      'fieldErrors',
    ]);
  });

  test('a 4xx RouteError logs at warn; a 5xx logs at error with the sanitized cause', async () => {
    const logger = createCapturingLogger();
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    app.get('/refused', () => {
      throw new RouteError(400, 'Missing param: slug', {
        code: 'missing_param',
      });
    });
    const unsafeUrl = `https://${'provider'}.example.test/private/path?${'token'}=secret-value`;
    app.get('/broken', () => {
      throw new RouteError(503, 'Layout storage is unavailable', {
        cause: new Error(`engine stderr: ${unsafeUrl}`),
      });
    });

    const refused = await app.request('http://station.test/refused');
    expect(refused.status).toBe(400);
    // The caller's fault is not an operator incident. This is the assertion
    // that fails if the branch is inverted or dropped.
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('Route error', {
      correlationId: expect.any(String),
      status: 400,
      code: 'missing_param',
      clientMessage: 'Missing param: slug',
    });

    const broken = await app.request('http://station.test/broken');
    const brokenBody = (await broken.json()) as {
      error: string;
      correlationId: string;
    };
    expect(broken.status).toBe(503);
    expect(brokenBody.error).toBe('Layout storage is unavailable');
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [message, context] = vi.mocked(logger.error).mock.calls[0] as [
      string,
      { correlationId: string; error: { message: string } },
    ];
    expect(message).toBe('Route error');
    expect(context.correlationId).toBe(brokenBody.correlationId);
    // The operator keeps the underlying failure...
    expect(context.error.message).toContain('engine stderr');
    // ...and the caller never sees it, in either direction.
    expect(JSON.stringify(context)).not.toContain('secret-value');
    expect(JSON.stringify(brokenBody)).not.toContain('engine stderr');
  });

  test('a RouteError outranks the auth allow-list even when its message matches one', async () => {
    const logger = createCapturingLogger();
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    // `isAuthError` substring-matches this text, and it is a key of the
    // allow-list's own map, so mapping RouteError after the allow-list
    // rewrites this 403 into a 401 that drops the code. The route named its
    // answer; a text match on ours does not get to overrule it.
    app.get('/scope', () => {
      throw new RouteError(403, 'unauthorized', {
        code: 'insufficient_project_scope',
      });
    });

    const response = await app.request('http://station.test/scope');
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: 'unauthorized',
      code: 'insufficient_project_scope',
      correlationId: expect.any(String),
    });
  });

  test('a RouteError whose cause the sanitizer rejects still answers its own status', async () => {
    const logger = createCapturingLogger();
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    const malformed = new Error('placeholder');
    // `sanitizeError` rejects a non-string message with a TypeError. Thrown
    // out of `onError`, that would lose the response entirely.
    Object.defineProperty(malformed, 'message', { value: 42 });
    app.get('/unsanitizable', () => {
      throw new RouteError(502, 'Upstream engine failed', {
        cause: malformed,
      });
    });

    const response = await app.request('http://station.test/unsanitizable');
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: 'Upstream engine failed',
    });
    expect(logger.fatal).toHaveBeenCalledWith(
      'Route error sanitizer rejected an error shape',
      expect.objectContaining({ status: 502 }),
    );
  });

  test('contains an unexpected external error behind a generic correlated envelope', async () => {
    const logger: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      fatal: vi.fn(),
      child: vi.fn().mockReturnThis(),
      setLevel: vi.fn(),
      getLevel: vi.fn(() => 'info' as const),
    };
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    const unsafeUrl = `https://${'provider'}.example.test/private/path?${'token'}=secret-value#fragment`;
    app.get('/boom', () => {
      throw new Error(`engine stderr: ${unsafeUrl}`);
    });
    app.get('/auth', () => {
      throw new Error('authentication failed');
    });

    const response = await app.request('http://station.test/boom');
    const body = (await response.json()) as {
      success: boolean;
      error: { code: string; correlationId: string };
    };
    const rendered = JSON.stringify(body);

    expect(response.status).toBe(500);
    expect(body).toMatchObject({
      success: false,
      error: { code: 'internal_error', correlationId: expect.any(String) },
    });
    for (const fragment of [
      'provider',
      'private/path',
      'token',
      'secret-value',
      'fragment',
    ]) {
      expect(rendered).not.toContain(fragment);
    }
    const context = vi.mocked(logger.error).mock.calls[0]?.[1];
    expect(JSON.stringify(context)).not.toContain('provider');
    expect(context).toMatchObject({ correlationId: body.error.correlationId });

    const authResponse = await app.request('http://station.test/auth');
    expect(authResponse.status).toBe(401);
    await expect(authResponse.json()).resolves.toEqual({
      success: false,
      error: 'Authentication failed',
    });
  });

  test.each(['ENOSPC', 'EDQUOT'])(
    'says the storage is full when that is why a request failed (%s)',
    async (code) => {
      const logger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: vi.fn().mockReturnThis(),
        setLevel: vi.fn(),
        getLevel: vi.fn(() => 'info' as const),
      } as Logger;
      const app = new Hono();
      configureRuntimeHttp({
        app: app as never,
        logger,
        eventBus: { emit: vi.fn() } as unknown as EventBus,
      } as Parameters<typeof configureRuntimeHttp>[0]);
      app.get('/save', () => {
        throw new Error('Project storage is unavailable', {
          cause: Object.assign(new Error('write /private/path'), { code }),
        });
      });

      const response = await app.request('http://station.test/save');

      expect(response.status).toBe(507);
      expect(await response.json()).toEqual({
        success: false,
        error: { code: 'storage_full', correlationId: expect.any(String) },
      });
      const context = vi.mocked(logger.error).mock.calls[0]?.[1];
      expect(context).toMatchObject({ error: { code } });
      expect(JSON.stringify(context)).not.toContain('private');
    },
  );

  test('contains a foreign thrown value before Hono can coerce it', async () => {
    const logger: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      fatal: vi.fn(),
      child: vi.fn().mockReturnThis(),
      setLevel: vi.fn(),
      getLevel: vi.fn(() => 'info' as const),
    };
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
    } as Parameters<typeof configureRuntimeHttp>[0]);
    const foreignThrow = {
      provider: 'provider.example.test',
      token: 'secret-value',
      [Symbol.toPrimitive]: () => {
        throw new Error('must not coerce foreign throw');
      },
    };
    app.get('/foreign-throw', () => {
      throw foreignThrow;
    });
    app.get('/foreign-string', () => {
      throw 'unauthorized';
    });

    const response = await app.request('http://station.test/foreign-throw');
    const body = (await response.json()) as {
      success: boolean;
      error: { code: string; correlationId: string };
    };

    expect(response.status).toBe(500);
    expect(body).toMatchObject({
      success: false,
      error: { code: 'internal_error', correlationId: expect.any(String) },
    });
    expect(JSON.stringify(body)).not.toContain('provider');
    expect(JSON.stringify(body)).not.toContain('secret-value');
    expect(logger.error).toHaveBeenCalledWith(
      'Unhandled runtime HTTP non-Error throw',
      { correlationId: body.error.correlationId },
    );

    // A string thrown by a provider must not acquire the meaning of an
    // authentication error when the router wraps it in an Error.
    const stringResponse = await app.request('/foreign-string');
    expect(stringResponse.status).toBe(500);
    expect(await stringResponse.json()).toMatchObject({
      error: { code: 'internal_error' },
    });
    const logs = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(logs).not.toContain('secret-value');
    expect(logs).not.toContain('unauthorized');
  });
});

test('a waiting access token is told why, and locks nobody out', async () => {
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createCapturingLogger(),
    eventBus: new EventBus(),
    security: {
      verifyCredential: (candidate: string) => candidate === 'works',
      resolveGrantedScope: () => DEFAULT_GRANT_PAIRING_SCOPE,
      waitingTokenReason: (candidate: string) =>
        candidate === 'waits' ? 'maker-not-recorded' : undefined,
    },
  });
  app.get('/api/projects', (c) => c.json({ success: true }));
  const call = (token: string) =>
    app.request('http://station.test/api/projects', {
      headers: { authorization: `Bearer ${token}` },
    });
  // More often than a guess may be made from one address.
  for (let i = 0; i < 25; i++) {
    const refused = await call('waits');
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({
      error: {
        code: 'authentication_required',
        reason: 'access_token_waiting',
        message:
          'Token stopped: Station can’t tell which device made it. Make a new one in Settings on your phone, or the Station’s owner can keep this one under People.',
      },
    });
  }
  expect((await call('works')).status).toBe(200);
  // A guess learns nothing.
  expect(await (await call('guess')).json()).toEqual({
    error: { code: 'authentication_required' },
  });
});

test.each(['oat_', 'ort_', 'oac_'])(
  'live audience middleware permits a 43-character Station token starting with %s',
  async (prefix) => {
    const token = prefix + 'a'.repeat(39);
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger: createCapturingLogger(),
      eventBus: new EventBus(),
      security: {
        verifyCredential: (candidate) => candidate === token,
        resolveGrantedScope: () => DEFAULT_GRANT_PAIRING_SCOPE,
      },
    });
    app.get('/api/projects', (c) => c.json({ success: true }));
    const response = await app.request('http://station.test/api/projects', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
  },
);
