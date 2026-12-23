/**
 * #6655: every Station API family answers under `/api`.
 *
 * These families were mounted at the server root before `/api` became the
 * API namespace. Each now also answers at its `/api` path. The request is
 * routed exactly as its root path: {@link installApiRouteAliases} maps the
 * `/api` form to the root form before Hono matches a route, so every guard,
 * the pairing-scope table, every middleware and the route labeler see one
 * path. A family therefore cannot answer differently, or be refused
 * differently, under its two paths.
 *
 * The root paths stay as deprecated aliases until clients that still call
 * them have moved (#6709). The root mounts are retired in a later change.
 *
 * Leaf module: no runtime imports, so the security layer and the telemetry
 * labeler can use it without loading the route graph.
 */

/** One root family and the `/api` path it answers under. */
export interface ApiRouteAliasFamily {
  /** The deprecated root mount, e.g. `/scheduler`. */
  readonly root: string;
  /** Where the family answers under `/api`. */
  readonly api: string;
}

/**
 * Every root family and its `/api` path. Most keep their name. The root
 * `/agents` family (agent records, tools, workflows, conversations and the
 * invoke routes) answers at `/api/agent-runtime`, because `/api/agents` is
 * already the enriched Agent catalog, chat and unattended-grant routes, a
 * different set of handlers with different answers.
 */
export const API_ROUTE_ALIAS_FAMILIES: readonly ApiRouteAliasFamily[] = [
  { root: '/acp', api: '/api/acp' },
  { root: '/agents', api: '/api/agent-runtime' },
  { root: '/automations', api: '/api/automations' },
  { root: '/bedrock', api: '/api/bedrock' },
  { root: '/config', api: '/api/config' },
  { root: '/events', api: '/api/events' },
  { root: '/integrations', api: '/api/integrations' },
  // The invoke router mounts at `/` with absolute leaves. Its
  // `/agents/:slug/invoke*` and `/agents/:slug/tools/:toolName` leaves fall
  // under the `/agents` family above; these are its other two.
  { root: '/invoke', api: '/api/invoke' },
  { root: '/tool-approval', api: '/api/tool-approval' },
  { root: '/monitoring', api: '/api/monitoring' },
  { root: '/notifications', api: '/api/notifications' },
  { root: '/remote-task-engines', api: '/api/remote-task-engines' },
  { root: '/scheduler', api: '/api/scheduler' },
];

/**
 * Static `/api` mounts that sit under a family's `/api` path but are their
 * own routes. A request for one of these paths, or any path under it, keeps
 * its own handler and scope whatever its method, as before #6655.
 *
 * Each one stands in for a family route at that path: `/api/integrations/status`
 * for a tool server named `status` (a new one may not take that id), and the
 * notification mounts for a notification named `agent`, `preferences` or
 * `deliveries` (notification ids are always generated UUIDs). The
 * route-namespace guard (`api-route-namespace.test.ts`) fails when a new
 * static `/api` route appears under a family path without being listed here,
 * and when one would stand in for a family route at an id the family does not
 * reserve.
 */
export const API_ROUTE_ALIAS_PASSTHROUGH: readonly string[] = [
  '/api/integrations/status',
  '/api/notifications/agent',
  '/api/notifications/preferences',
  '/api/notifications/deliveries',
];

function under(path: string, base: string): boolean {
  return path === base || path.startsWith(`${base}/`);
}

/**
 * The root path a request for `path` is routed as. A path outside every
 * family's `/api` path, or at or under one of
 * {@link API_ROUTE_ALIAS_PASSTHROUGH}, is returned unchanged, as is any root
 * path. Exact segment match only: `/api/scheduler-x` is not the
 * `/api/scheduler` family.
 */
export function rootRoutePathForApiAlias(path: string): string {
  if (!path.startsWith('/api/')) return path;
  if (API_ROUTE_ALIAS_PASSTHROUGH.some((base) => under(path, base)))
    return path;
  const family = API_ROUTE_ALIAS_FAMILIES.find((entry) =>
    under(path, entry.api),
  );
  return family ? family.root + path.slice(family.api.length) : path;
}

/** The pathname of `url`, routed as {@link rootRoutePathForApiAlias} does. */
export function routedPathnameForRequest(request: {
  readonly url: string;
}): string {
  return rootRoutePathForApiAlias(new URL(request.url).pathname);
}

/**
 * Hono's `getPath`. Its options carry the app's own bindings type, so they
 * are passed through untouched and never read here.
 */
type RoutePathReader = (request: Request, options?: never) => string;

const INSTALLED = Symbol.for('station.apiRouteAliases');

/**
 * Routes each family's `/api` path as its root path on `app`. Installed
 * by `configureRuntimeHttp` (which `configureRuntimeRoutes` runs), before
 * any request is served. The
 * request object is not replaced, so request-keyed state (credentials,
 * relay and native-device marks) is unchanged. `c.req.path` reports the
 * routed root path; `c.req.url` keeps the address the client used.
 */
export function installApiRouteAliases(app: {
  readonly getPath: RoutePathReader;
}): void {
  const marked = app as { readonly getPath: RoutePathReader } & {
    [INSTALLED]?: true;
  };
  if (marked[INSTALLED]) return;
  const readPath = app.getPath;
  Object.defineProperty(app, 'getPath', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: ((request, options) =>
      rootRoutePathForApiAlias(
        readPath(request, options),
      )) satisfies RoutePathReader,
  });
  Object.defineProperty(app, INSTALLED, { value: true });
}
