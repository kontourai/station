import { PAIRING_SCOPES } from '@kontourai/station-contracts';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { assertRuntimeHttpRouteCoverage } from '../../../security/pairing-route-scopes.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import type { Logger } from '../../../utils/logger.js';
import {
  FRAMEWORK_ROUTE_HIT_LOG_INTERVAL_MS,
  type FrameworkAppComposition,
  type FrameworkRouteGroup,
  mountFrameworkRouteGroups,
  VOLTAGENT_ROUTE_GROUPS,
} from '../framework-route-hits.js';
import { configureRuntimeHttp } from '../runtime-http.js';
import type { StationHttpApp } from '../station-http-app.js';

const CREDENTIAL = 'framework-route-hits-test-credential';
const REMOTE = { incoming: { socket: { remoteAddress: '100.96.12.7' } } };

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

/**
 * The production composition order against VoltAgent's real route groups:
 * Station's auth boundary and one Station route that shares a VoltAgent path,
 * then `mountFrameworkRouteGroups`, then the startup route-coverage guard.
 */
async function realFrameworkApp() {
  const counter = { add: vi.fn() };
  const hitLogger = { info: vi.fn() };
  const { createVoltAgentApp } = await import('@voltagent/server-hono');
  const { app } = await createVoltAgentApp(
    {
      agentRegistry: {
        getAgent: () => undefined,
        getAllAgents: () => [],
      },
      triggerRegistry: {
        list: () => [
          { name: 'probe', path: '/triggers/probe', method: 'post' },
        ],
      },
      mcp: { registry: { list: () => [{ id: 'probe' }] } },
    } as never,
    {
      cors: false,
      configureFullApp: (composition: FrameworkAppComposition) => {
        const { app } = composition;
        configureRuntimeHttp({
          app,
          logger: testLogger(),
          eventBus: { emit: vi.fn() } as unknown as EventBus,
          security: {
            verifyCredential: (candidate) => candidate === CREDENTIAL,
            resolveGrantedScope: (candidate) =>
              candidate === CREDENTIAL ? PAIRING_SCOPES.join(' ') : undefined,
          },
        });
        // Station answers `GET /agents` before VoltAgent's route of the same
        // path, as runtime-routes.ts does.
        app.get('/agents', (c) => c.json({ station: true }));
        mountFrameworkRouteGroups(composition, { logger: hitLogger, counter });
        assertRuntimeHttpRouteCoverage(app.routes);
      },
    },
  );
  const request = (
    method: string,
    path: string,
    authorization: string | null = `Bearer ${CREDENTIAL}`,
  ) =>
    app.request(
      path,
      {
        method,
        headers: {
          ...(authorization ? { Authorization: authorization } : {}),
          ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(method === 'GET' ? {} : { body: '{}' }),
      },
      REMOTE as never,
    );
  const groupsHit = () =>
    counter.add.mock.calls.map(
      ([, attributes]) => (attributes as { group: string }).group,
    );
  return { app, counter, hitLogger, request, groupsHit };
}

describe('VoltAgent framework route hits (#6642)', () => {
  it.each<[FrameworkRouteGroup, string, string, string]>([
    ['landing', 'GET', '/', '/'],
    ['agents', 'GET', '/agents/missing', '/agents/:id'],
    ['agents', 'POST', '/agents/missing/text', '/agents/:id/text'],
    ['workflows', 'GET', '/workflows', '/workflows'],
    ['tools', 'GET', '/tools', '/tools'],
    ['logs', 'GET', '/api/logs', '/api/logs'],
    ['observability', 'GET', '/observability/status', '/observability/status'],
    ['memory', 'GET', '/api/memory/conversations', '/api/memory/conversations'],
    ['triggers', 'POST', '/triggers/probe', '/triggers/probe'],
    ['mcp', 'GET', '/mcp/servers', '/mcp/servers'],
  ])('attributes %s %s %s to its group', async (group, method, path, route) => {
    const harness = await realFrameworkApp();
    await harness.request(method, path);
    expect(harness.counter.add.mock.calls).toEqual([
      [1, { group, method, route }],
    ]);
  });

  it('does not count requests Station answers, refuses or leaves unmatched', async () => {
    const harness = await realFrameworkApp();
    const stationAnswer = await harness.request('GET', '/agents');
    expect(await stationAnswer.json()).toEqual({ station: true });
    const refused = await harness.request('GET', '/tools', null);
    expect(refused.status).toBe(401);
    await harness.request('GET', '/no-such-route');
    expect(harness.counter.add).not.toHaveBeenCalled();
    expect(harness.hitLogger.info).not.toHaveBeenCalled();

    await harness.request('GET', '/tools');
    expect(harness.groupsHit()).toEqual(['tools']);
  });

  it('logs a group on its first hit, then once per interval with the hits since', async () => {
    let now = 1_000;
    const info = vi.fn();
    const app: StationHttpApp = new Hono();
    const composition: FrameworkAppComposition = {
      app,
      middlewares: {
        landingPage: () => app.get('/', (c) => c.text('landing')),
      },
      routes: Object.fromEntries(
        VOLTAGENT_ROUTE_GROUPS.map((group) => [
          group,
          () => {
            app.get(`/${group}`, (c) => c.text(group));
          },
        ]),
      ) as FrameworkAppComposition['routes'],
    };
    mountFrameworkRouteGroups(composition, {
      logger: { info },
      counter: { add: vi.fn() },
      now: () => now,
    });

    await app.request('/tools');
    await app.request('/tools');
    await app.request('/tools');
    await app.request('/memory');
    expect(info.mock.calls).toEqual([
      [
        'VoltAgent framework route hit',
        {
          group: 'tools',
          method: 'GET',
          route: '/tools',
          hits: 1,
          first: true,
        },
      ],
      [
        'VoltAgent framework route hit',
        {
          group: 'memory',
          method: 'GET',
          route: '/memory',
          hits: 1,
          first: true,
        },
      ],
    ]);

    now += FRAMEWORK_ROUTE_HIT_LOG_INTERVAL_MS;
    await app.request('/tools');
    expect(info).toHaveBeenLastCalledWith('VoltAgent framework route hit', {
      group: 'tools',
      method: 'GET',
      route: '/tools',
      hits: 3,
      sinceMs: FRAMEWORK_ROUTE_HIT_LOG_INTERVAL_MS,
    });
  });

  it('mounts the landing page and every group once, in the established order', async () => {
    const order: string[] = [];
    const app: StationHttpApp = new Hono();
    const counter = { add: vi.fn() };
    mountFrameworkRouteGroups(
      {
        app,
        middlewares: {
          landingPage: () => {
            order.push('landing');
            app.get('/', (c) => c.text('landing'));
          },
        },
        routes: Object.fromEntries(
          VOLTAGENT_ROUTE_GROUPS.map((group) => [
            group,
            () => {
              order.push(group);
              app.post(`/${group}/:id`, (c) => c.text(group));
            },
          ]),
        ) as FrameworkAppComposition['routes'],
      },
      { logger: { info: vi.fn() }, counter },
    );
    expect(order).toEqual([
      'landing',
      'agents',
      'workflows',
      'tools',
      'logs',
      'updates',
      'observability',
      'memory',
      'triggers',
      'mcp',
      'a2a',
    ]);
    await app.request('/');
    for (const group of VOLTAGENT_ROUTE_GROUPS) {
      await app.request(`/${group}/x`, { method: 'POST' });
    }
    expect(counter.add.mock.calls.map(([, { group }]) => group)).toEqual(order);
  });
});
