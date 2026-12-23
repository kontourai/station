/**
 * #6655: the route-namespace guard, as a pure check over discovered leaves so
 * its fixtures can prove each refusal. `api-route-namespace.test.ts` runs it
 * over every leaf `configureRuntimeRoutes` registers.
 */
import type { ApiRouteAliasFamily } from '../api-route-aliases.js';

export interface NamespaceLeaf {
  readonly method: string;
  readonly path: string;
}

export interface NamespaceConfig {
  readonly families: readonly ApiRouteAliasFamily[];
  /** Static `/api` mounts that keep every path under them, any method. */
  readonly passthrough: readonly string[];
  /** Mounts that keep their external conventions outside `/api`. */
  readonly protocolPrefixes: readonly string[];
  /**
   * Per family root: whether a literal can never be one of its ids, so a
   * passthrough mount standing at that literal hides nothing.
   */
  readonly reservedIds: Readonly<Record<string, (literal: string) => boolean>>;
}

export interface NamespaceViolation {
  readonly kind:
    | 'root-mount'
    | 'stale-alias'
    | 'unrouted-api-route'
    | 'stale-passthrough'
    | 'shadowed-parameter';
  readonly detail: string;
}

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function segments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function isParameter(segment: string): boolean {
  return segment.startsWith(':') || segment === '*';
}

/**
 * The literals `base` puts in parameters of `pattern` when some path at or
 * under `base` matches `pattern`, or `undefined` when none can.
 */
function literalsUnder(pattern: string, base: string): string[] | undefined {
  const route = segments(pattern);
  const mount = segments(base);
  const literals: string[] = [];
  for (let index = 0; index < mount.length; index += 1) {
    const segment = route[index];
    if (segment === undefined) return undefined;
    if (segment === '*') return literals;
    if (isParameter(segment)) literals.push(mount[index] as string);
    else if (segment !== mount[index]) return undefined;
  }
  return literals;
}

/** Every way `leaves` break the `/api` namespace under `config`. */
export function findApiRouteNamespaceViolations(
  leaves: readonly NamespaceLeaf[],
  config: NamespaceConfig,
): NamespaceViolation[] {
  const violations: NamespaceViolation[] = [];
  const familyOfRoot = (path: string) =>
    config.families.find((family) => under(path, family.root));
  const familyOfApi = (path: string) =>
    config.families.find((family) => under(path, family.api));
  const passedThrough = (path: string) =>
    config.passthrough.some((base) => under(path, base));

  for (const leaf of leaves) {
    if (leaf.path.startsWith('/api/')) {
      if (familyOfApi(leaf.path) && !passedThrough(leaf.path))
        violations.push({
          kind: 'unrouted-api-route',
          detail: `${leaf.method} ${leaf.path} sits under a family's /api path, so it is routed to the root family and never reached. List its mount in API_ROUTE_ALIAS_PASSTHROUGH or mount it elsewhere.`,
        });
      continue;
    }
    if (config.protocolPrefixes.some((prefix) => under(leaf.path, prefix)))
      continue;
    if (familyOfRoot(leaf.path)) continue;
    violations.push({
      kind: 'root-mount',
      detail: `${leaf.method} ${leaf.path} is mounted outside /api. Mount it under /api; only ${config.protocolPrefixes.join(', ')} and the deprecated root families may live at the root.`,
    });
  }

  for (const family of config.families) {
    if (!leaves.some((leaf) => under(leaf.path, family.root)))
      violations.push({
        kind: 'stale-alias',
        detail: `${family.root} -> ${family.api} maps a root family no route is mounted under.`,
      });
  }

  for (const base of config.passthrough) {
    if (!leaves.some((leaf) => under(leaf.path, base)))
      violations.push({
        kind: 'stale-passthrough',
        detail: `${base} is listed as its own /api mount, but no route is mounted at or under it.`,
      });
  }

  // A passthrough mount answers, for every method, instead of a family route
  // at its `/api` path. Allowed only where every literal it puts in that
  // route's parameters is one the family never uses as an id.
  for (const leaf of leaves) {
    const family = familyOfRoot(leaf.path);
    if (!family || leaf.path.startsWith('/api/')) continue;
    const aliased = family.api + leaf.path.slice(family.root.length);
    for (const base of config.passthrough) {
      const literals = literalsUnder(aliased, base);
      if (!literals) continue;
      const reserved = config.reservedIds[family.root];
      // No literal in a parameter: the mount covers a static family route,
      // which no reservation can make room for.
      if (literals.length > 0 && reserved && literals.every(reserved)) continue;
      violations.push({
        kind: 'shadowed-parameter',
        detail: `${base} answers instead of ${leaf.method} ${aliased} (root ${leaf.path})${literals.length ? ` for ${literals.join(', ')}` : ''}. Reserve that id for the family, or mount the route elsewhere.`,
      });
    }
  }
  return violations;
}
