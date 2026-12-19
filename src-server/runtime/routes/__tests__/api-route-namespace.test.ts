/**
 * #6655: every Station API route lives under `/api`.
 *
 * Walks every leaf `configureRuntimeRoutes` registers (the same source scan
 * the pairing-scope coverage guard uses) and refuses:
 * - a new mount outside `/api`, other than the protocol prefixes and the
 *   deprecated root families in `API_ROUTE_ALIAS_FAMILIES`;
 * - a static `/api` route under a family's `/api` path that is not listed as
 *   its own route (it would be routed to the root family and never reached);
 * - a static `/api` route that answers instead of a family's parameterized
 *   route for an id the family does not reserve;
 * - a mapping or passthrough entry with no route behind it.
 *
 * The scan covers `configureRuntimeRoutes` only. The landing page `/` and
 * the API reference (`/doc`, `/ui`) are pages registered afterwards by
 * `composeStationHttpApp`, not API routes, and are out of its scope.
 */
import { join } from 'node:path';
import {
  isReservedNewToolServerId,
  RESERVED_NEW_TOOL_SERVER_IDS,
} from '@kontourai/station-contracts/tool-server-arguments';
import { describe, expect, test } from 'vitest';
import { scanRegisteredLeafRoutes } from '../../../security/__tests__/pairing-route-leaf-scan.js';
import {
  API_ROUTE_ALIAS_FAMILIES,
  API_ROUTE_ALIAS_PASSTHROUGH,
  rootRoutePathForApiAlias,
} from '../api-route-aliases.js';
import {
  findApiRouteNamespaceViolations,
  type NamespaceConfig,
  type NamespaceLeaf,
} from './api-route-namespace-guard.js';

const RUNTIME_ROUTES_PATH = join(__dirname, '../runtime-routes.ts');

const PROTOCOL_PREFIXES = ['/v1', '/mcp', '/oauth', '/.well-known'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CONFIG: NamespaceConfig = {
  families: API_ROUTE_ALIAS_FAMILIES,
  passthrough: API_ROUTE_ALIAS_PASSTHROUGH,
  protocolPrefixes: PROTOCOL_PREFIXES,
  reservedIds: {
    // A new tool server may not take these ids (config-loader-storage.ts and
    // the create routes refuse them), so `/api/integrations/status` never
    // stands in for a tool server's own route.
    '/integrations': isReservedNewToolServerId,
    // Notification ids are always generated UUIDs (notification-service.ts,
    // pinned in notification-service-envelope.test.ts), so no notification is named
    // `agent`, `preferences` or `deliveries`.
    '/notifications': (literal) => !UUID.test(literal),
  },
};

let scanned: NamespaceLeaf[] | undefined;
function leaves(): NamespaceLeaf[] {
  scanned ??= scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH).map(
    ({ method, path }) => ({ method, path }),
  );
  return scanned;
}

describe('api route namespace guard: the routes configureRuntimeRoutes mounts', () => {
  test('every route is under /api, a protocol prefix or a deprecated root family', () => {
    expect(leaves().length).toBeGreaterThan(500);
    expect(findApiRouteNamespaceViolations(leaves(), CONFIG)).toEqual([]);
  });

  test('the root /agents family answers at /api/agent-runtime, never /api/agents', () => {
    expect(
      API_ROUTE_ALIAS_FAMILIES.filter((family) => family.root === '/agents'),
    ).toEqual([{ root: '/agents', api: '/api/agent-runtime' }]);
    // `/api/agents` is the enriched catalog, chat and unattended grants: a
    // different set of handlers that must keep answering for itself.
    for (const leaf of leaves().filter((entry) =>
      entry.path.startsWith('/api/agents'),
    ))
      expect(rootRoutePathForApiAlias(leaf.path)).toBe(leaf.path);
    expect(rootRoutePathForApiAlias('/api/agent-runtime/station/invoke')).toBe(
      '/agents/station/invoke',
    );
  });

  test('mapping /agents to /api/agents is refused: its own routes would be lost', () => {
    const families = API_ROUTE_ALIAS_FAMILIES.map((family) =>
      family.root === '/agents' ? { ...family, api: '/api/agents' } : family,
    );
    const violations = findApiRouteNamespaceViolations(leaves(), {
      ...CONFIG,
      families,
    });
    expect(violations).toContainEqual(
      expect.objectContaining({
        kind: 'unrouted-api-route',
        detail: expect.stringContaining('GET /api/agents '),
      }),
    );
  });

  test('the status reservation is what keeps /api/integrations/status from shadowing a tool server', () => {
    expect(RESERVED_NEW_TOOL_SERVER_IDS).toContain('status');
    const violations = findApiRouteNamespaceViolations(leaves(), {
      ...CONFIG,
      reservedIds: { '/notifications': CONFIG.reservedIds['/notifications']! },
    });
    expect(violations.length).toBeGreaterThan(0);
    expect(violations).toContainEqual(
      expect.objectContaining({
        detail: expect.stringContaining(
          '/api/integrations/status answers instead of GET /api/integrations/:id ',
        ),
      }),
    );
    for (const violation of violations)
      expect(violation).toEqual({
        kind: 'shadowed-parameter',
        detail: expect.stringMatching(
          /^\/api\/integrations\/status answers instead of .* for status\./,
        ),
      });
  });

  test('generated notification ids are what keep the notification mounts from shadowing a notification', () => {
    const violations = findApiRouteNamespaceViolations(leaves(), {
      ...CONFIG,
      reservedIds: { '/integrations': isReservedNewToolServerId },
    });
    expect(
      new Set(
        violations.map(({ detail }) => detail.split(' answers instead of')[0]),
      ),
    ).toEqual(
      new Set([
        '/api/notifications/agent',
        '/api/notifications/preferences',
        '/api/notifications/deliveries',
      ]),
    );
    expect(violations).toContainEqual(
      expect.objectContaining({
        detail: expect.stringContaining(
          '/api/notifications/agent answers instead of DELETE /api/notifications/:id ',
        ),
      }),
    );
  });
});

describe('api route namespace guard: refusals', () => {
  test('a new root mount outside the protocol prefixes', () => {
    expect(
      findApiRouteNamespaceViolations(
        [...leaves(), { method: 'GET', path: '/widgets/:id' }],
        CONFIG,
      ),
    ).toEqual([
      expect.objectContaining({
        kind: 'root-mount',
        detail: expect.stringContaining('GET /widgets/:id'),
      }),
    ]);
  });

  test('a removed family mapping turns its root routes into root mounts', () => {
    const violations = findApiRouteNamespaceViolations(leaves(), {
      ...CONFIG,
      families: API_ROUTE_ALIAS_FAMILIES.filter(
        (family) => family.root !== '/scheduler',
      ),
    });
    expect(violations.length).toBeGreaterThan(0);
    expect(
      violations.every((violation) => violation.kind === 'root-mount'),
    ).toBe(true);
    expect(violations).toContainEqual(
      expect.objectContaining({
        detail: expect.stringContaining('/scheduler/jobs'),
      }),
    );
  });

  test('a static /api route that shadows a parameterized family route', () => {
    const violations = findApiRouteNamespaceViolations(
      [...leaves(), { method: 'GET', path: '/api/integrations/catalog' }],
      {
        ...CONFIG,
        passthrough: [
          ...API_ROUTE_ALIAS_PASSTHROUGH,
          '/api/integrations/catalog',
        ],
      },
    );
    expect(violations.length).toBeGreaterThan(0);
    for (const violation of violations)
      expect(violation).toEqual({
        kind: 'shadowed-parameter',
        detail: expect.stringMatching(
          /^\/api\/integrations\/catalog answers instead of .* for catalog\./,
        ),
      });
  });

  test('a static /api route under a family path that is not listed as its own', () => {
    expect(
      findApiRouteNamespaceViolations(
        [...leaves(), { method: 'GET', path: '/api/scheduler/digest' }],
        CONFIG,
      ),
    ).toEqual([
      expect.objectContaining({
        kind: 'unrouted-api-route',
        detail: expect.stringContaining('GET /api/scheduler/digest'),
      }),
    ]);
  });

  test('the same static path under a family and as its own /api route', () => {
    expect(
      findApiRouteNamespaceViolations(
        [...leaves(), { method: 'GET', path: '/api/scheduler/status' }],
        {
          ...CONFIG,
          passthrough: [
            ...API_ROUTE_ALIAS_PASSTHROUGH,
            '/api/scheduler/status',
          ],
        },
      ),
    ).toEqual([
      expect.objectContaining({
        kind: 'shadowed-parameter',
        detail: expect.stringContaining(
          '/api/scheduler/status answers instead of GET /api/scheduler/status',
        ),
      }),
    ]);
  });

  test('a mapping or passthrough entry with no route behind it', () => {
    expect(
      findApiRouteNamespaceViolations(leaves(), {
        ...CONFIG,
        families: [
          ...API_ROUTE_ALIAS_FAMILIES,
          { root: '/retired', api: '/api/retired' },
        ],
        passthrough: [
          ...API_ROUTE_ALIAS_PASSTHROUGH,
          '/api/notifications/digest',
        ],
      }).map(({ kind }) => kind),
    ).toEqual(['stale-alias', 'stale-passthrough']);
  });
});
