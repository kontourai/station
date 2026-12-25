import { trace } from '@opentelemetry/api';
import type { Context, Hono } from 'hono';
import { matchedRoutes } from 'hono/route';

/** The route a request matched, with its pattern such as `/api/projects/:slug`. */
export function matchedRoute(c: Context) {
  return matchedRoutes(c)
    .filter(({ method, path }) => method === c.req.method && path !== '*')
    .at(-1);
}

/**
 * Names a request record by the route's own pattern. The path as called holds
 * Project names and ids, and is not exported. Written before the handler runs,
 * so a request that is cut off keeps it, and again afterwards, because a
 * request Station answers within another one shares its record.
 */
export function installRequestRecordRoute(app: Pick<Hono, 'use'>): void {
  app.use('*', async (c, next) => {
    const record = trace.getActiveSpan();
    const route = record && matchedRoute(c)?.path;
    if (!route) return next();
    record.setAttribute('http.route', route);
    await next();
    record.setAttribute('http.route', route);
  });
}
