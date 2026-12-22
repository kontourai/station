// @vitest-environment node
/**
 * #6645/#6654: Station's API server mounts only Station's routes. The
 * production composition (`composeStationHttpApp`) runs on the real server
 * (`stationHttpServer`) and is reached over a real socket, behind the real
 * runtime security boundary.
 */
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import type { Logger } from '../../../utils/logger.js';
import { configureRuntimeHttp } from '../runtime-http.js';
import type { StationHttpApp } from '../station-http-app.js';
import { composeStationHttpApp } from '../station-http-composition.js';
import { stationHttpServer } from '../station-http-server.js';
import { DIRECT_LISTENER_LINK } from '../supervisor-link.js';

const CREDENTIAL = 'station-http-composition-test-credential';

/**
 * Paths the agent framework's route groups served before #6654. Those under
 * Station's `/agents` family reach Station's router and find nothing there.
 */
const REMOVED_AGENT_ROUTES = [
  ['POST', '/agents/assistant/text'],
  ['POST', '/agents/assistant/stream'],
  ['POST', '/agents/assistant/chat'],
  ['GET', '/agents/assistant/chat/conversation-1/stream'],
  ['POST', '/agents/assistant/object'],
  ['POST', '/agents/assistant/stream-object'],
  ['GET', '/agents/assistant/history'],
  ['GET', '/agents/assistant/workspace'],
  ['GET', '/agents/assistant/workspace/ls'],
  ['GET', '/agents/assistant/workspace/skills/skill-1'],
] as const;

/** The removed groups outside any Station family: unmapped, so refused. */
const REMOVED_FRAMEWORK_FAMILIES = [
  ['GET', '/workflows'],
  ['POST', '/workflows/flow-1/execute'],
  ['GET', '/tools'],
  ['POST', '/tools/tool-1/execute'],
  ['GET', '/api/logs'],
  ['GET', '/updates'],
  ['POST', '/updates/package-1'],
  ['POST', '/setup-observability'],
  ['GET', '/observability/status'],
  ['GET', '/observability/traces'],
  ['GET', '/observability/memory/conversations'],
  ['GET', '/api/memory/conversations'],
  ['POST', '/api/memory/save-messages'],
  ['POST', '/triggers/trigger-1'],
  ['GET', '/mcp/servers'],
  ['GET', '/a2a/server-1'],
] as const;

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

function testLogger(): Logger {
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
  } as Logger;
}

async function startStation() {
  let mounted: StationHttpApp | undefined;
  const server = stationHttpServer(
    {
      port: 0,
      hostname: '127.0.0.1',
      configure: (app) => {
        mounted = app;
        composeStationHttpApp(app, (routes) => {
          configureRuntimeHttp({
            app: routes,
            logger: testLogger(),
            eventBus: { emit: vi.fn() } as unknown as EventBus,
            security: {
              verifyCredential: (candidate) => candidate === CREDENTIAL,
              resolveGrantedScope: (candidate) =>
                candidate === CREDENTIAL
                  ? DEFAULT_GRANT_PAIRING_SCOPE
                  : undefined,
            },
          });
          // Station's own `/agents` router, as runtime-routes.ts mounts it.
          routes.get('/agents', (c) => c.json({ station: 'agents' }));
          routes.get('/agents/:slug', (c) =>
            c.json({ station: c.req.param('slug') }),
          );
        });
      },
    },
    () => DIRECT_LISTENER_LINK,
  );
  const { port } = await server.start();
  stops.push(() => server.stop());
  const request = (
    method: string,
    path: string,
    authorization: string | null = `Bearer ${CREDENTIAL}`,
  ) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        ...(authorization ? { Authorization: authorization } : {}),
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(method === 'GET' ? {} : { body: '{}' }),
    });
  return { server, request, routes: () => mounted!.routes };
}

describe('Station-owned HTTP composition (#6654)', () => {
  it('serves GET / from Station behind the read scope', async () => {
    const { request } = await startStation();
    expect((await request('GET', '/', null)).status).toBe(401);
    const landing = await request('GET', '/');
    expect(landing.status).toBe(200);
    expect(landing.headers.get('content-type')).toMatch(/^text\/html/);
    expect(landing.headers.get('content-security-policy')).toContain(
      "default-src 'none'",
    );
    const html = await landing.text();
    expect(html).toContain('Station is running');
    expect(html).not.toMatch(/voltagent/i);
  });

  it.each(REMOVED_AGENT_ROUTES)(
    'answers removed %s %s with 404 to an authorized caller',
    async (method, path) => {
      const { request } = await startStation();
      const response = await request(method, path);
      expect(response.status, await response.clone().text()).toBe(404);
    },
  );

  it.each(REMOVED_FRAMEWORK_FAMILIES)(
    'refuses removed %s %s as an unmapped route, reaching no handler',
    async (method, path) => {
      const { request } = await startStation();
      const response = await request(method, path);
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: { code: 'insufficient_scope' },
      });
    },
  );

  it('mounts no framework route and keeps Station routes and the API reference', async () => {
    const { request, routes } = await startStation();
    const frameworkPath =
      /^\/agents\/:id(\/|$)|^\/(workflows|tools|updates|observability|setup-observability|triggers|a2a)(\/|$)|^\/api\/(logs|memory)(\/|$)|^\/mcp\/(servers|:serverId)(\/|$)/;
    expect(
      routes()
        .map(({ method, path }) => `${method} ${path}`)
        .filter((route) => frameworkPath.test(route.split(' ')[1]!)),
    ).toEqual([]);
    expect(await (await request('GET', '/agents/assistant')).json()).toEqual({
      station: 'assistant',
    });
    const doc = await request('GET', '/doc');
    expect(doc.status).toBe(200);
    const { paths } = (await doc.json()) as { paths: Record<string, unknown> };
    expect(
      Object.keys(paths).filter((path) => /\/(text|stream)$/.test(path)),
    ).toEqual([]);
  });
});
