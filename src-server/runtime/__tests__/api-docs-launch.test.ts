import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HttpBindings } from '@hono/node-server';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
} from '@kontourai/station-contracts';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { registerApiDocs } from '../../openapi/runtime.js';
import { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
import { configureRuntimeHttp } from '../bootstrap/runtime-http.js';
import { configureDevicePairingPublicRoutes } from '../routes/runtime-routes.js';

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

const makeTempDir = trackTempDirs();

let peerCounter = 1;
const loopback = () => `127.0.0.${(peerCounter++ % 250) + 2}`;
const remote = () => `100.96.${(peerCounter++ % 250) + 1}.7`;

function createHarness() {
  const homeDir = makeTempDir('station-api-docs-launch-');
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  const app = new Hono<{ Bindings: TestBindings }>();
  configureDevicePairingPublicRoutes(
    app as never,
    new DevicePairingService({
      homeDir,
      environmentId: '11111111-1111-4111-8111-111111111111',
    }),
    {
      localGrant: {
        secretPath: join(homeDir, 'runtime', 'local-grant.secret'),
      },
      allowedOrigins: ['https://station.example.test'],
    },
  );
  return (path: string, peer: string) =>
    app.request(path, { method: 'GET' }, {
      incoming: { socket: { remoteAddress: peer } },
    } as TestBindings);
}

describe('API docs launcher (#934)', () => {
  test('serves the launcher page to a direct loopback caller', async () => {
    const response = await createHarness()(
      PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
      loopback(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    await expect(response.text()).resolves.toContain(
      'Opening the Station API docs',
    );
  });

  test('carries no credential and no capability of its own', async () => {
    // The whole reason this page may be unauthenticated: it is inert HTML.
    // The single-use capability arrives in the URL fragment, which a browser
    // never transmits, so nothing secret is in this response.
    const response = await createHarness()(
      PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
      loopback(),
    );
    const body = await response.text();
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(body).not.toMatch(/[A-Za-z0-9_-]{43}/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('the only script that can run is the one served, pinned by hash', async () => {
    // `unsafe-inline` would let any injected script run on an origin that
    // holds a Station session cookie. The policy names the exact bytes.
    const response = await createHarness()(
      PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
      loopback(),
    );
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).not.toContain("script-src 'unsafe-inline'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");

    const script = /<script>([\s\S]*?)<\/script>/.exec(await response.text());
    expect(script).not.toBeNull();
    const digest = createHash('sha256')
      .update(script?.[1] ?? '', 'utf8')
      .digest('base64');
    // The served bytes must satisfy the policy that gates them; a drift here
    // means the page ships a script the browser will refuse to execute.
    expect(csp).toContain(`script-src 'sha256-${digest}'`);
  });

  test('redeems through the existing bootstrap path and to a fixed destination', async () => {
    const body = await (
      await createHarness()(
        PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
        loopback(),
      )
    ).text();
    expect(body).toContain(PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH);
    // A destination read from the request would make Station's own origin a
    // redirector for any link a user can be sent.
    expect(body).toContain('window.location.replace("/ui")');
    expect(body).not.toMatch(/location\.search|searchParams|[?&]next=/);
  });

  test('refuses a non-loopback caller', async () => {
    const response = await createHarness()(
      PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
      remote(),
    );
    expect(response.status).toBe(403);
  });

  test('refuses a query string', async () => {
    const response = await createHarness()(
      `${PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH}?token=abc`,
      loopback(),
    );
    expect(response.status).toBe(400);
  });
});

describe('the tray mirrors these paths as Rust literals', () => {
  // The desktop cannot import a TypeScript constant, so `src-desktop/src/tray.rs`
  // repeats both paths. A silent drift would send the tray to a 404 and leave
  // the menu item looking broken for a reason nothing points at, so bind them.
  const tray = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      '..',
      'src-desktop',
      'src',
      'tray.rs',
    ),
    'utf8',
  );

  test.each([
    ['launcher', PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH],
    ['capability mint', PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH],
  ])('%s path matches the server contract', (_label, path) => {
    expect(tray).toContain(`"${path}"`);
  });
});

describe('the docs stay credentialed at the runtime seam (#934 acceptance)', () => {
  // #934 reproduced `GET /ui -> 401` live and asked for a test of that
  // rejection. The classification-table assertion in pairing-route-scopes
  // stops someone marking `/ui` public in the table; it does not show the
  // runtime enforces the table for this path. This test does: the same
  // request that a credential lets through is refused without one.
  async function createRuntimeHarness() {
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
    };
    const { createVoltAgentApp } = await import('@voltagent/server-hono');
    const { app } = await createVoltAgentApp({ agentRegistry: {} } as never, {
      configureFullApp: ({ app, routes }) => {
        configureRuntimeHttp({
          app: app as never,
          logger,
          eventBus: { emit: vi.fn() } as never,
          security: {
            verifyCredential: (candidate: string) => candidate === CREDENTIAL,
            resolveGrantedScope: (candidate: string) =>
              candidate === CREDENTIAL
                ? DEFAULT_GRANT_PAIRING_SCOPE
                : undefined,
            audit: () => {},
            allowedOrigins: ['https://station.example.test'],
          },
        } as Parameters<typeof configureRuntimeHttp>[0]);
        app.get('/agents', (c) => c.json({ success: true, data: [] }));
        app.get('/api/system/identity', (c) => c.json({}));
        app.get('/api/system/core-update/state', (c) => c.json({}));
        app.post('/api/system/core-update', (c) => c.json({}));
        app.get('/api/tasks', (c) => c.json({}));
        app.post('/api/tasks', (c) => c.json({}));
        app.get('/api/tasks/internal', (c) => c.json({}));
        app.post('/api/plugins/command-effects/settlements', (c) => c.json({}));
        app.get('/api/tasks/:taskId/review', (c) => c.json({}));
        app.get('/api/orchestration/delegations', (c) => c.json({}));
        app.get('/api/inference/manifest', (c) => c.json({}));
        app.get('/api/projects/:slug/room', (c) => c.json({}));
        app.get('/api/skills/:name', (c) => c.json({}));
        app.put('/api/skills/:name', (c) => c.json({}));
        app.use('/api/tasks/*', async (_, next) => next());
        routes.agents();
        registerApiDocs(app);
      },
    });
    return (path: string, headers: Record<string, string> = {}) =>
      app.request(path, { headers }, {
        incoming: { socket: { remoteAddress: loopback() } },
      } as TestBindings);
  }
  const CREDENTIAL = 'test-only-credential-that-must-never-be-logged';

  test.each(['/ui', '/doc'])(
    'GET %s from a bare loopback socket is refused without a credential',
    async (path) => {
      const request = await createRuntimeHarness();
      const refused = await request(path);
      expect(refused.status).toBe(401);
      await expect(refused.json()).resolves.toMatchObject({
        error: { code: 'authentication_required' },
      });
    },
  );

  test('Swagger loads the same-origin reference with groups collapsed, filtering and no external validation', async () => {
    const request = await createRuntimeHarness();
    const response = await request('/ui', {
      authorization: `Bearer ${CREDENTIAL}`,
    });
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<title>Station API reference</title>');
    expect(html).toContain("url:'/doc'");
    expect(html).toContain("docExpansion:'none'");
    expect(html).toContain('filter:true');
    expect(html).toContain('validatorUrl:null');
    expect(html).not.toContain(CREDENTIAL);
    const script = html.match(/<script>([^<]+)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    const hash = createHash('sha256').update(script!).digest('base64');
    expect(response.headers.get('content-security-policy')).toContain(
      `'sha256-${hash}'`,
    );
  });

  test('live docs publish only reviewed, mounted method and path pairs', async () => {
    const request = await createRuntimeHarness();
    const response = await request('/doc', {
      authorization: `Bearer ${CREDENTIAL}`,
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain(CREDENTIAL);
    expect(body).not.toContain('Custom Endpoints');
    const { info, servers, paths, components, tags } = JSON.parse(body);
    expect(info.title).toBe('Station API');
    expect(servers[0].url).toBe('/');
    expect(tags[0].name).toBe('server');
    expect(paths['/agents'].get.operationId).toBe('listAgents');
    expect(paths['/agents'].post).toBeUndefined();
    expect(paths['/agents/{id}/text']).toBeUndefined();
    expect(paths['/api/system/core-update/state'].get.operationId).toBe(
      'getServerUpdateState',
    );
    expect(paths['/api/system/core-update']).toBeUndefined();
    expect(paths['/api/tasks'].get).toBeDefined();
    expect(paths['/api/tasks'].post).toBeUndefined();
    expect(paths['/api/tasks/internal']).toBeUndefined();
    expect(paths['/api/plugins/command-effects/settlements']).toBeUndefined();
    expect(paths['/doc']).toBeUndefined();
    expect(paths['/ui']).toBeUndefined();
    expect(tags.some((tag: { name: string }) => tag.name === 'registry')).toBe(
      false,
    );
    expect(
      paths['/api/system/identity'].get.responses[200].content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/ServerIdentity');
    expect(components.schemas.ServerIdentity.required).toContain('bootId');
    expect(paths['/api/tasks/{taskId}/review']).toMatchObject({
      parameters: [{ name: 'taskId', in: 'path', required: true }],
      get: {
        tags: ['projects'],
        description: expect.stringContaining('orchestration:read'),
      },
    });
    expect(paths['/api/tasks/{taskId}/review'].get.operationId).toBe(
      'getTaskReview',
    );
    expect(paths['/api/orchestration/delegations'].get.tags).toEqual([
      'fleet and remote work',
    ]);
    expect(paths['/api/inference/manifest']).toBeUndefined();
    expect(paths['/api/projects/{slug}/room'].get.tags).toEqual([
      'people and sharing',
    ]);
    expect(
      paths['/api/skills/{name}'].put.requestBody.content['application/json']
        .schema.$ref,
    ).toBe('#/components/schemas/SkillUpdate');
    expect(paths['/api/skills/{name}'].delete).toBeUndefined();
    expect(paths['/api/tasks/*']).toBeUndefined();
    expect(paths['/api/plugins']).toBeUndefined();
    expect((await request('/doc')).status).toBe(401);
  });

  test.each(['/ui', '/doc'])(
    'GET %s with a credential reaches the docs, so the refusal above is the floor and not a missing route',
    async (path) => {
      const request = await createRuntimeHarness();
      const allowed = await request(path, {
        authorization: `Bearer ${CREDENTIAL}`,
      });
      expect(allowed.status).toBe(200);
    },
  );
});
