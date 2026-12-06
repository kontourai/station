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
 * the Project is looked up: the Feature Preview is on, the Station is
 * self-hosted, the request is a person's own (no Station Control caller),
 * the person it resolves to is the Station's operator, and the request has
 * the owner's standing as the pairing records stand now. Anyone else is
 * `403` `insufficient_scope`, the same body whatever the Project or cursor
 * asked for, so the refusal says nothing about either.
 *
 * Every response of this route, refusals included, is `Cache-Control:
 * no-store`.
 *
 * With the preview off, or on a hosted Station, the route answers the typed
 * preview 404 before reading the caller, the Project or the query.
 */
import {
  MILESTONE_PAGE_DEFAULT_LIMIT,
  MILESTONE_PAGE_MAX_LIMIT,
} from '@kontourai/station-contracts/milestone-feed';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { type Context, Hono } from 'hono';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import {
  type MilestoneFeedReads,
  readMilestonePage,
} from '../../services/orchestration/milestone-feed.js';
import type { SessionReadScope } from '../../services/orchestration/orchestration-service.js';

/** The Feature Preview that gates reading the feed. */
const MILESTONE_FEED_PREVIEW = {
  id: 'milestone-feed',
  label: 'Milestone feed',
} as const;

interface MilestoneFeedRouteDeps {
  preview: {
    select<T>(branches: { enabled: () => T; disabled: () => T }): T;
  };
  /** A hosted Station: the feed does not run there. */
  hosted?: boolean;
  /** The Station operator's principal id: the only person the feed admits. */
  operatorId: string;
  /** The person the request resolves to, resolved once, as every route does. */
  resolvePrincipal(c: Context): PrincipalRef;
  /**
   * Whether the request has the Station owner's standing as the pairing
   * records stand now. Synchronous, and read on every call.
   */
  operatorStanding(request: Request): boolean;
  /** What the existing conversation read check is asked with, for a request. */
  readAuthority(principal: PrincipalRef, request: Request): SessionReadScope;
  /** The existing read check on a whole conversation. */
  canReadConversation(
    conversationId: string,
    authority: SessionReadScope,
  ): boolean;
  /** `ProjectConfig.id` for a slug; `undefined` when there is none. */
  projectIdForSlug(slug: string): string | undefined;
  /** What the read looks at; see `MilestoneFeedReads`. */
  reads: Pick<
    MilestoneFeedReads,
    'eventStore' | 'sessionOwnerId' | 'projectIdOf' | 'examineMax'
  >;
}

const disabled = (c: Context) =>
  c.json(
    new FeaturePreviewDisabledError(
      MILESTONE_FEED_PREVIEW.id,
      MILESTONE_FEED_PREVIEW.label,
    ).refusal,
    404,
  );

/** Everyone who is not the operator, in one body, whatever they asked for. */
const refused = (c: Context) =>
  c.json({ error: { code: 'insufficient_scope' } }, 403);

const invalid = (c: Context, code: string, error: string) =>
  c.json({ success: false, code, error }, 400);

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

  app.use('*', async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });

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

  app.get('/:projectSlug', (c) => {
    if (deps.hosted) return disabled(c);
    return deps.preview.select<Response>({
      disabled: () => disabled(c),
      enabled: () => {
        const principal = admitted(c);
        if (!principal) return refused(c);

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
        const authority = deps.readAuthority(principal, c.req.raw);
        const page =
          afters.length > 1
            ? undefined
            : readMilestonePage(
                {
                  ...deps.reads,
                  operatorId: deps.operatorId,
                  readsConversation: (conversationId) =>
                    deps.canReadConversation(conversationId, authority),
                },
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
        return c.json({ success: true, data: page });
      },
    });
  });
  return app;
}
