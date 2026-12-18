/**
 * Route-hit visibility for VoltAgent's framework route groups (#6642).
 *
 * Station mounts VoltAgent's landing page and ten route groups after its own
 * routes. A static search found almost no callers for them
 * (docs/design/ai-sdk-engine-consolidation.md §2.3), but it cannot see URLs
 * built at runtime or external clients. Before any group is removed, this
 * records which ones actually answer requests.
 *
 * A request is attributed to a group by the handler that answered it: each
 * handler a group registers is remembered while that group mounts, so the
 * classification is exact even where Station and VoltAgent share a path
 * (`GET /agents` is Station's and answers first) or where a group's paths are
 * dynamic (`triggers` registers whatever paths its triggers declare). A
 * request Station answers, refuses (the auth boundary runs first) or leaves
 * unmatched is not a framework hit.
 *
 * Each hit adds to the local `station.framework_routes.hits` OTel counter,
 * which `telemetry.ts` exports only to an operator-configured collector and
 * never under `limits.telemetry: false`. It also writes one structured info
 * line per group on that group's first hit, then at most one line per group
 * per {@link FRAMEWORK_ROUTE_HIT_LOG_INTERVAL_MS}, carrying the hits since
 * the previous line. Neither record carries the request URL, a parameter
 * value or a caller identity: only the group, the method and the route
 * pattern the group registered.
 */
import type { Context, Next } from 'hono';
import { matchedRoutes } from 'hono/route';
import { frameworkRouteHits } from '../../telemetry/metrics.js';
import type { Logger } from '../../utils/logger.js';
import type { StationHttpApp } from './station-http-app.js';

/** VoltAgent route groups, in the order `configureFullApp` mounts them. */
export const VOLTAGENT_ROUTE_GROUPS = [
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
] as const;

export type VoltAgentRouteGroup = (typeof VOLTAGENT_ROUTE_GROUPS)[number];

/** A route group, or `landing` for VoltAgent's `GET /` landing page. */
export type FrameworkRouteGroup = VoltAgentRouteGroup | 'landing';

/**
 * What VoltAgent's full-app composition hands Station, in Station's terms.
 * VoltAgent's own parameter must stay assignable to this; the compiler checks
 * it where `runtime-initialize.ts` passes its `configureFullApp`.
 */
export interface FrameworkAppComposition {
  readonly app: StationHttpApp;
  readonly routes: Readonly<Record<VoltAgentRouteGroup, () => void>>;
  readonly middlewares: { readonly landingPage: () => void };
}

export const FRAMEWORK_ROUTE_HIT_LOG_INTERVAL_MS = 15 * 60_000;

export interface FrameworkRouteHitOptions {
  readonly logger: Pick<Logger, 'info'>;
  /** Defaults to the `station.framework_routes.hits` instrument. */
  readonly counter?: {
    add(value: number, attributes: Record<string, string>): void;
  };
  readonly now?: () => number;
  readonly logIntervalMs?: number;
}

/**
 * Mounts VoltAgent's landing page and every route group, in the order Station
 * has always mounted them, and records which group answers each request.
 * Call it after Station's own routes: the recording middleware is registered
 * here, so a request a Station handler answers never reaches it.
 */
export function mountFrameworkRouteGroups(
  { app, routes, middlewares }: FrameworkAppComposition,
  options: FrameworkRouteHitOptions,
): void {
  const groupOf = new Map<unknown, FrameworkRouteGroup>();
  app.use('*', frameworkRouteHitMiddleware(groupOf, options));
  const mount = (group: FrameworkRouteGroup, register: () => void) => {
    const before = app.routes.length;
    register();
    for (const route of app.routes.slice(before)) {
      groupOf.set(route.handler, group);
    }
  };
  mount('landing', () => middlewares.landingPage());
  for (const group of VOLTAGENT_ROUTE_GROUPS) {
    mount(group, () => routes[group]());
  }
}

function frameworkRouteHitMiddleware(
  groupOf: ReadonlyMap<unknown, FrameworkRouteGroup>,
  {
    logger,
    counter = frameworkRouteHits,
    now = Date.now,
    logIntervalMs = FRAMEWORK_ROUTE_HIT_LOG_INTERVAL_MS,
  }: FrameworkRouteHitOptions,
) {
  const windows = new Map<
    FrameworkRouteGroup,
    { loggedAt: number; unlogged: number }
  >();
  const record = (
    group: FrameworkRouteGroup,
    method: string,
    route: string,
  ) => {
    counter.add(1, { group, method, route });
    const at = now();
    const window = windows.get(group);
    if (window && at - window.loggedAt < logIntervalMs) {
      window.unlogged += 1;
      return;
    }
    const hits = (window?.unlogged ?? 0) + 1;
    windows.set(group, { loggedAt: at, unlogged: 0 });
    logger.info('VoltAgent framework route hit', {
      group,
      method,
      route,
      hits,
      ...(window ? { sinceMs: at - window.loggedAt } : { first: true }),
    });
  };
  return async (c: Context, next: Next): Promise<void> => {
    await next();
    try {
      // The handler that answered: compose leaves `routeIndex` on the last
      // handler it dispatched, which is this middleware when nothing after
      // it matched.
      const answered = matchedRoutes(c)[c.req.routeIndex];
      const group = answered && groupOf.get(answered.handler);
      if (group) record(group, answered.method, answered.path);
    } catch {
      // Observability must never change the response.
    }
  };
}
