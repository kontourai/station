/**
 * #5868: reading the milestone feed (`milestone-feed.ts` in the
 * orchestration services). One ordinary GET that answers at once from the
 * durable event record, for one reader: the Station's operator. Nothing is
 * held between requests: no long poll, no buffer, no slot, no timer. A
 * follower is a client that asks again after a pause.
 *
 * `GET /api/orchestration/milestones/:projectSlug?after=&limit=`
 *
 * **Admission** is first and synchronous, before the query is read and before
 * the Project is looked up: the Feature Preview is on, the request is a
 * person's own (no Station Control caller), the person it resolves to is the
 * Station's operator, and the request has the owner's standing as the pairing
 * records stand now. Anyone else is `403` `insufficient_scope`, the same body
 * whatever the Project or cursor asked for, so the refusal says nothing about
 * either.
 *
 * Every response this handler produces, refusals included, is
 * `Cache-Control: no-store`. A refusal made before the handler (the
 * Station's own sign-in answer, the Station Control guard) is the Station's.
 *
 * With the preview off the handler passes the request on without reading the
 * caller, the Project or the query, so Station answers it as it answers any
 * unknown path under the prefix: same status, body and headers, no
 * `no-store`. A hosted Station does not mount the route at all.
 */
import {
  MILESTONE_PAGE_DEFAULT_LIMIT,
  MILESTONE_PAGE_MAX_LIMIT,
} from '@kontourai/station-contracts/milestone-feed';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { type Context, Hono } from 'hono';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  type MilestoneFeedReads,
  readMilestonePage,
} from '../../services/orchestration/milestone-feed.js';

interface MilestoneFeedRouteDeps {
  preview: {
    select<T>(branches: { enabled: () => T; disabled: () => T }): T;
  };
  /** The Station operator's principal id: the only person the feed admits. */
  operatorId: string;
  /** The person the request resolves to, resolved once, as every route does. */
  resolvePrincipal(c: Context): PrincipalRef;
  /**
   * Whether the request has the Station owner's standing as the pairing
   * records stand now. Synchronous, and read on every call.
   */
  operatorStanding(request: Request): boolean;
  /**
   * `ProjectConfig.id` for a slug, by a plain lookup of the Project's own
   * record (no host scope, no lineage); `undefined` when there is none.
   */
  projectIdForSlug(slug: string): string | undefined;
  /** What the read looks at; see `MilestoneFeedReads`. */
  reads: Pick<
    MilestoneFeedReads,
    | 'eventStore'
    | 'sessionOwnerId'
    | 'projectIdOf'
    | 'examineMax'
    | 'lookbackMax'
  >;
}

/**
 * Whether this Station mounts the feed at all: only a personal host does. The
 * one decision, called by the runtime composition and by the tests; what the
 * composition knows of its host is passed in. A host with a hosted tenant
 * registry, or one that requires hosted tenant execution (the environment
 * form, with or without a registry loaded), is hosted.
 */
export function servesMilestoneFeed(host: {
  hostedTenantRegistry: unknown;
  hostedTenantExecutionRequired: boolean;
}): boolean {
  return !host.hostedTenantRegistry && !host.hostedTenantExecutionRequired;
}

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** Everyone who is not the operator, in one body, whatever they asked for. */
const refused = (c: Context) =>
  c.json({ error: { code: 'insufficient_scope' } }, 403, NO_STORE);

const invalid = (c: Context, code: string, error: string) =>
  c.json({ success: false, code, error }, 400, NO_STORE);

/** A whole number from 1 to the page maximum; absent means the default. */
function limitOf(value: string | undefined): number | undefined {
  if (value === undefined) return MILESTONE_PAGE_DEFAULT_LIMIT;
  if (!/^\d{1,3}$/u.test(value)) return undefined;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= MILESTONE_PAGE_MAX_LIMIT ? parsed : undefined;
}

/** The leaf, for `station milestones` and the SDK. */
export function createMilestoneFeedPersonRoutes(deps: MilestoneFeedRouteDeps) {
  const app = new Hono();

  /** Everything that decides, with nothing yet read from the request. */
  const admitted = (c: Context): PrincipalRef | undefined => {
    if (stationControlRequestAuthority(c.req.raw) !== undefined)
      return undefined;
    try {
      // Resolved once: the standing and the person are of the same request.
      const principal = deps.resolvePrincipal(c);
      return principal.id === deps.operatorId &&
        deps.operatorStanding(c.req.raw)
        ? principal
        : undefined;
    } catch {
      // A request that cannot be resolved is not the operator's.
      return undefined;
    }
  };

  app.get('/:projectSlug', (c, next) =>
    deps.preview.select<Response | Promise<void>>({
      // Off: not this handler's. Station answers as for an unknown path.
      disabled: () => next(),
      enabled: () => {
        if (!admitted(c)) return refused(c);

        const slug = c.req.param('projectSlug');
        let projectId: string | undefined;
        try {
          if (slug.length > 0 && slug.length <= 256)
            projectId = deps.projectIdForSlug(slug);
        } catch {
          // A slug Station cannot read names no Project.
        }
        if (!projectId)
          return c.json(
            {
              success: false,
              code: 'project_not_found',
              error: 'Project not found',
            },
            404,
            NO_STORE,
          );

        const known = new Set(['after', 'limit']);
        for (const key of new URL(c.req.url).searchParams.keys())
          if (!known.has(key))
            return invalid(
              c,
              'milestone_query_unknown',
              'The milestone feed takes only after and limit. It answers at once and holds nothing open.',
            );
        const limit = limitOf(c.req.query('limit'));
        if (limit === undefined)
          return invalid(
            c,
            'milestone_limit_out_of_range',
            `limit must be a whole number from 1 to ${MILESTONE_PAGE_MAX_LIMIT}.`,
          );
        const afters = c.req.queries('after') ?? [];
        const page =
          afters.length > 1
            ? undefined
            : readMilestonePage(
                { ...deps.reads, operatorId: deps.operatorId },
                {
                  projectId,
                  limit,
                  ...(afters.length === 1 ? { after: afters[0]! } : {}),
                },
              );
        if (!page)
          return invalid(
            c,
            'invalid_cursor',
            'after is not a cursor this Station gave. Read without after to start from now.',
          );
        return c.json({ success: true, data: page }, 200, NO_STORE);
      },
    }),
  );
  return app;
}
