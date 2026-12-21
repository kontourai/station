import type { RuntimeHttpRouteRegistration } from '../../security/pairing-route-scopes.js';

const UNKNOWN_ROUTE_SEGMENT = '*';

function routeSegments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function isStaticRouteSegment(segment: string): boolean {
  return !segment.startsWith(':') && !segment.includes('*');
}

/**
 * Builds the only literals an audit route label may disclose. Pattern
 * parameters and wildcards are caller-controlled positions, never labels.
 */
export function buildRuntimeRouteVocabulary(
  routes: readonly RuntimeHttpRouteRegistration[],
): ReadonlySet<string> {
  const vocabulary = new Set<string>();
  for (const route of routes) {
    for (const segment of routeSegments(route.path)) {
      if (isStaticRouteSegment(segment)) vocabulary.add(segment);
    }
  }
  return vocabulary;
}

/**
 * Produces a leading-slash-free route label that survives the shared absolute
 * path redactor. Every visible segment is either server-declared vocabulary
 * or the fixed unknown placeholder.
 */
export function labelRuntimeRoutePath(
  path: string,
  vocabulary: ReadonlySet<string>,
): string {
  return routeSegments(path)
    .map((segment) =>
      vocabulary.has(segment) ? segment : UNKNOWN_ROUTE_SEGMENT,
    )
    .join('/');
}

function routePatternMatches(pattern: string, path: string): boolean {
  const expected = routeSegments(pattern);
  const actual = routeSegments(path);
  for (let index = 0; index < expected.length; index += 1) {
    const segment = expected[index] as string;
    const last = index === expected.length - 1;
    if (segment === '*' && last) return true;
    if (segment.startsWith(':') && segment.endsWith('?') && last)
      return actual.length === index || actual.length === index + 1;
    if (index >= actual.length) return false;
    if (segment === '*' || segment.startsWith(':')) continue;
    if (segment !== actual[index]) return false;
  }
  return expected.length === actual.length;
}

/**
 * #2396: whether any route handler is mounted for `method` and `path`, so an
 * unmapped-route audit can tell a real pairing-scope gap (a mounted route
 * the table does not name) from a request for a path nothing serves (a
 * probe, a typo, a stale client). A wildcard registered for every method is
 * middleware (`app.use`), not a handler, and does not count; a wildcard
 * handler registered through `app.all` is therefore read as absent, which
 * only lowers that request's log level and never changes its refusal.
 */
export function isRuntimeRouteMounted(
  routes: readonly RuntimeHttpRouteRegistration[],
  method: string,
  path: string,
): boolean {
  const requested = method.toUpperCase();
  return routes.some((route) => {
    const routeMethod = route.method.toUpperCase();
    if (routeMethod === 'ALL') {
      if (route.path.endsWith('*')) return false;
    } else if (
      routeMethod !== requested &&
      !(requested === 'HEAD' && routeMethod === 'GET')
    ) {
      return false;
    }
    return routePatternMatches(route.path, path);
  });
}
