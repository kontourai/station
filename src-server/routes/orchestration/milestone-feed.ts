/**
 * #5868: reading the milestone feed (`milestone-feed.ts` in the
 * orchestration services). Two leaves over the one feed, because who is
 * reading decides the rule each milestone is held to:
 *
 * - a person's own credential (the `station` CLI, the SDK) reads the person
 *   leaf: the owner read on the Session, and the person's Project `view`
 *   rule (`personSessionScope`). It can poll, hold a poll open, or stream;
 * - an in-Station agent reads the agent leaf through Station Control: the
 *   one scope rule (`stationControlScopeRefusal`, the owner's `view`
 *   action), and never a Session that runs `host`, whoever the caller is.
 *
 * Every milestone is decided when it is read, never when it was published,
 * and one the reader may not see is left out without a trace: no error, no
 * count, no gap (the feed's positions are times, not a count).
 *
 * Gated by the `milestone-feed` Feature Preview, selected first on every
 * request and again on every pass of a stream. Off, both leaves answer the
 * typed 404 before reading the caller, the cursor or the feed.
 */
import {
  MILESTONE_PAGE_DEFAULT_LIMIT,
  MILESTONE_PAGE_MAX_LIMIT,
  MILESTONE_WAIT_MAX_MS,
  type Milestone,
  type MilestonePage,
} from '@kontourai/station-contracts/milestone-feed';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import {
  type HostedTenantRegistry,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import { getTenantRequestContext } from '../../runtime/bootstrap/runtime-tenant-context.js';
import type { StationControlDispatchScope } from '../../runtime/mcp/station-control-dispatch-scope.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import {
  decodeMilestoneCursor,
  encodeMilestoneCursor,
  type MilestoneCursor,
  type MilestoneFeed,
} from '../../services/orchestration/milestone-feed.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import {
  type StationControlScope,
  stationControlRefusal,
  stationControlRefusalBody,
  stationControlScopeRefusal,
} from '../../tools/station-control-policy.js';
import { sseKeepalive, streamSSE } from '../sse-response.js';
import {
  type PrincipalResolutionContext,
  resolveActorPrincipal,
} from './orchestration.js';

/** The Feature Preview that gates every way of reading the feed. */
const MILESTONE_FEED_PREVIEW = {
  id: 'milestone-feed',
  label: 'Milestone feed',
} as const;

/** How many milestones one pass of a stream writes before it looks again. */
const STREAM_BATCH = 100;

interface MilestoneFeedRouteDeps {
  feed: MilestoneFeed;
  preview: {
    select<T>(branches: { enabled: () => T; disabled: () => T }): T;
  };
  orchestrationService: Pick<OrchestrationService, 'canUserReadSession'>;
  resolvePrincipal?: (c: PrincipalResolutionContext) => PrincipalRef;
  hostedTenantRegistry?: HostedTenantRegistry;
}

interface MilestoneFeedPersonDeps extends MilestoneFeedRouteDeps {
  /** The person's Project rule (`personSessionScope`). */
  personScope: {
    admits(userId: string, scope: StationControlScope | undefined): boolean;
    ofThread(threadId: string): StationControlScope | undefined;
  };
  /** `ProjectConfig.id` for a slug; `undefined` when there is none. */
  projectIdForSlug(slug: string): string | undefined;
  /** Whether `userId` holds the Project `view` action in `localProjectId`. */
  personMayView(userId: string, localProjectId: string): boolean;
}

interface MilestoneFeedAgentDeps extends MilestoneFeedRouteDeps {
  stationControlDispatchScope?: StationControlDispatchScope;
}

const disabled = (c: Context) =>
  c.json(
    new FeaturePreviewDisabledError(
      MILESTONE_FEED_PREVIEW.id,
      MILESTONE_FEED_PREVIEW.label,
    ).refusal,
    404,
  );

const invalid = (c: Context, code: string, error: string) =>
  c.json({ success: false, code, error }, 400);

const capacity = (c: Context, scope: 'reader' | 'station') =>
  c.json(
    {
      success: false,
      code: 'milestone_readers_capacity',
      error:
        scope === 'reader'
          ? 'You already have the most milestone reads Station allows at once. Let one finish, then read again.'
          : 'Station is serving the most milestone reads it allows at once. Read again shortly.',
    },
    429,
  );

/** A whole number from `min` to `max`; absent means `fallback`. */
function bounded(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return fallback;
  if (!/^\d{1,6}$/u.test(value)) return undefined;
  const parsed = Number(value);
  return parsed >= min && parsed <= max ? parsed : undefined;
}

/** What one request asks for, or the refusal that answers it. */
function readQuery(
  c: Context,
  cursorValue: string | undefined,
):
  | { after?: MilestoneCursor; limit: number; waitMs: number }
  | { refusal: Response } {
  const limit = bounded(
    c.req.query('limit'),
    MILESTONE_PAGE_DEFAULT_LIMIT,
    1,
    MILESTONE_PAGE_MAX_LIMIT,
  );
  if (limit === undefined)
    return {
      refusal: invalid(
        c,
        'milestone_limit_out_of_range',
        `limit must be a whole number from 1 to ${MILESTONE_PAGE_MAX_LIMIT}.`,
      ),
    };
  const waitMs = bounded(c.req.query('waitMs'), 0, 0, MILESTONE_WAIT_MAX_MS);
  if (waitMs === undefined)
    return {
      refusal: invalid(
        c,
        'milestone_wait_out_of_range',
        `waitMs must be a whole number from 0 to ${MILESTONE_WAIT_MAX_MS}.`,
      ),
    };
  const after =
    cursorValue === undefined ? undefined : decodeMilestoneCursor(cursorValue);
  if (cursorValue !== undefined && !after)
    return {
      refusal: invalid(
        c,
        'milestone_cursor_invalid',
        'after is not a cursor this feed returned. Omit it to read what the feed holds.',
      ),
    };
  return { ...(after ? { after } : {}), limit, waitMs };
}

/**
 * One reader: the slot key its polls and streams share, and its rule. The
 * rule remembers each Session's answer for one read only, so a Session with
 * many milestones is decided once per read and a change of access is seen by
 * the next read.
 */
interface Reader {
  key: string;
  admitter(): (milestone: Milestone) => boolean;
}

const perRead =
  (decide: (sessionId: string) => boolean) =>
  (): ((milestone: Milestone) => boolean) => {
    const decided = new Map<string, boolean>();
    return (milestone) => {
      let answer = decided.get(milestone.sessionId);
      if (answer === undefined) {
        try {
          answer = decide(milestone.sessionId);
        } catch {
          // A Session Station cannot decide is one the reader does not see.
          answer = false;
        }
        decided.set(milestone.sessionId, answer);
      }
      return answer;
    };
  };

async function answerPoll(
  c: Context,
  deps: MilestoneFeedRouteDeps,
  reader: Reader,
): Promise<Response> {
  const query = readQuery(c, c.req.query('after'));
  if ('refusal' in query) return query.refusal;
  const outcome = await deps.feed.wait({
    reader: reader.key,
    admitter: reader.admitter,
    limit: query.limit,
    timeoutMs: query.waitMs,
    signal: c.req.raw.signal,
    ...(query.after ? { after: query.after } : {}),
  });
  if (outcome.kind === 'capacity') return capacity(c, outcome.scope);
  if (outcome.kind === 'aborted')
    return c.json(
      {
        success: false,
        code: 'milestone_read_aborted',
        error: 'The read was cancelled.',
      },
      408,
    );
  const { kind: _kind, ...page } = outcome;
  return c.json({ success: true, data: page satisfies MilestonePage });
}

/**
 * The stream. Each connection holds a cursor and nothing else: what it has
 * not written yet waits in the feed itself, so a slow connection costs no
 * memory of its own. One that falls further behind than the feed holds is
 * written `missed` and closed; the frame's id is where to resume.
 */
function answerStream(
  c: Context,
  deps: MilestoneFeedRouteDeps,
  reader: Reader,
): Response {
  const query = readQuery(
    c,
    c.req.header('Last-Event-ID') ?? c.req.query('after'),
  );
  if ('refusal' in query) return query.refusal;
  const slot = deps.feed.acquire(reader.key);
  if (slot.kind === 'capacity') return capacity(c, slot.scope);
  const { feed } = deps;
  return streamSSE(c, async (stream) => {
    let cursor = query.after;
    let closed = false;
    let dirty = true;
    let wake: (() => void) | undefined;
    const stop = () => {
      closed = true;
      wake?.();
    };
    stream.onAbort(stop);
    const signal = c.req.raw.signal;
    signal.addEventListener('abort', stop, { once: true });
    const unsubscribe = feed.subscribe(() => {
      dirty = true;
      wake?.();
    });
    const stopPings = sseKeepalive(stream);
    try {
      while (!closed && !signal.aborted && !stream.aborted) {
        if (!dirty) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        dirty = false;
        // Turned off while this stream was open: it ends here.
        if (
          !deps.preview.select({ enabled: () => true, disabled: () => false })
        )
          break;
        const page = feed.read({
          admitter: reader.admitter,
          limit: STREAM_BATCH,
          ...(cursor ? { after: cursor } : {}),
        });
        if (page.missed) {
          // Resume just before the earliest milestone this reader may read
          // (it will be shown that one anyway), else from now.
          const earliest = page.milestones[0];
          await stream.writeSSE({
            event: 'missed',
            id: earliest
              ? encodeMilestoneCursor({
                  epoch: feed.epoch,
                  seq: earliest.seq - 1,
                })
              : page.cursor,
            data: JSON.stringify(page.missed),
          });
          break;
        }
        for (const milestone of page.milestones)
          await stream.writeSSE({
            event: 'milestone',
            id: encodeMilestoneCursor({
              epoch: feed.epoch,
              seq: milestone.seq,
            }),
            data: JSON.stringify(milestone),
          });
        cursor = decodeMilestoneCursor(page.cursor);
        // A full batch may have more behind it.
        if (page.milestones.length === STREAM_BATCH) dirty = true;
      }
    } finally {
      stopPings();
      unsubscribe();
      signal.removeEventListener('abort', stop);
      slot.release();
    }
  });
}

/**
 * The person leaf, for `station milestones` and the SDK. It refuses every
 * internal request (an agent reads through its own leaf), so the person rule
 * is never applied to an agent.
 */
export function createMilestoneFeedPersonRoutes(deps: MilestoneFeedPersonDeps) {
  const app = new Hono();

  const reader = (c: Context): Reader | Response => {
    if (stationControlRequestAuthority(c.req.raw) !== undefined)
      return c.json(
        {
          success: false,
          code: 'person_credential_required',
          error:
            "This read answers a person's own credential. Agents use their Station Control tools.",
        },
        403,
      );
    const userId = resolveActorPrincipal(deps, c).userId;
    const slug = c.req.query('projectSlug');
    let only: string | undefined;
    if (slug !== undefined) {
      try {
        if (slug.length > 0 && slug.length <= 256)
          only = deps.projectIdForSlug(slug);
      } catch {
        // A slug Station cannot read names no Project it may list.
      }
      // A Project the person may not view reads like one that does not exist.
      if (!only || !deps.personMayView(userId, only))
        return c.json(
          {
            success: false,
            code: 'project_not_found',
            error: 'Project not found',
          },
          404,
        );
    }
    const authority = sessionReadAuthorityFromRequest(
      userId,
      getTenantRequestContext(c.req.raw),
      deps.hostedTenantRegistry,
    );
    return {
      key: `person:${userId}`,
      admitter: perRead((sessionId) => {
        if (!deps.orchestrationService.canUserReadSession(sessionId, authority))
          return false;
        const scope = deps.personScope.ofThread(sessionId);
        if (
          only !== undefined &&
          !(scope?.kind === 'project' && scope.id === only)
        )
          return false;
        return deps.personScope.admits(userId, scope);
      }),
    };
  };

  const answer =
    (
      respond: (
        c: Context,
        deps: MilestoneFeedRouteDeps,
        reader: Reader,
      ) => Response | Promise<Response>,
    ) =>
    (c: Context) =>
      deps.preview.select<Response | Promise<Response>>({
        disabled: () => disabled(c),
        enabled: () => {
          const who = reader(c);
          return who instanceof Response ? who : respond(c, deps, who);
        },
      });

  app.get('/', answer(answerPoll));
  app.get('/stream', answer(answerStream));
  return app;
}

/**
 * The agent leaf, for Station Control's `list_milestones`. It answers the
 * verified station-control caller only, and holds each milestone's Session
 * to the scope rule every agent read applies, with the owner's `view`
 * action. A Session that runs `host` is never returned to an agent, a bound
 * operator's included.
 */
export function createMilestoneFeedAgentRoutes(deps: MilestoneFeedAgentDeps) {
  const app = new Hono();
  app.get('/milestones', (c) =>
    deps.preview.select<Response | Promise<Response>>({
      disabled: () => disabled(c),
      enabled: () => {
        const authorityOfRequest = stationControlRequestAuthority(c.req.raw);
        if (authorityOfRequest?.kind !== 'caller')
          return c.json(
            stationControlRefusalBody(
              stationControlRefusal('station_control_caller_required'),
            ),
            403,
          );
        const caller = authorityOfRequest.caller;
        const authority = sessionReadAuthorityFromRequest(
          resolveActorPrincipal(deps, c).userId,
          getTenantRequestContext(c.req.raw),
          deps.hostedTenantRegistry,
        );
        return answerPoll(c, deps, {
          key: `agent:${caller.sessionId}`,
          admitter: perRead((sessionId) => {
            const target = deps.stationControlDispatchScope?.target(
              { kind: 'thread', threadId: sessionId, remote: false },
              'view',
            );
            return (
              target !== undefined &&
              !target.host &&
              !stationControlScopeRefusal(caller, target) &&
              deps.orchestrationService.canUserReadSession(sessionId, authority)
            );
          }),
        });
      },
    }),
  );
  return app;
}
