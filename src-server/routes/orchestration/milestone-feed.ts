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
 * A reader reads only the feed partitions its own authority admits (its
 * owner, and tenant on a hosted Station). Inside those, every milestone is
 * decided when it is delivered, never when it was published:
 *
 * - the Session rule above;
 * - the conversation rule (`canUserReadConversation`): without it a
 *   Session's milestone is delivered without its conversation id, and a
 *   milestone that belongs to the conversation (pull request feedback, a
 *   scheduled run) is not delivered;
 * - for a scheduled run, the scheduler's own run-read rule as well.
 *
 * Authority is the request's as it stands at delivery. A poll that held open
 * answers `authorization_expired` when its credential or scope went while it
 * waited. A stream checks before every frame and once a second while idle,
 * re-decides each row as it writes it, and ends when the credential goes.
 *
 * Gated by the `milestone-feed` Feature Preview. Every request first brings
 * the feed in line with the preview (`sync`), then selects it. Off, both
 * leaves answer the typed 404 before reading the caller, the cursor or the
 * feed, and every open poll and stream ends.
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
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import { getTenantRequestContext } from '../../runtime/bootstrap/runtime-tenant-context.js';
import type { StationControlDispatchScope } from '../../runtime/mcp/station-control-dispatch-scope.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import {
  type MilestoneFeed,
  type MilestoneReaderRules,
  type MilestoneRow,
  type MilestoneRunRecord,
  milestoneOfRow,
} from '../../services/orchestration/milestone-feed.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import {
  type OrchestrationStreamPresenceSubject,
  orchestrationStreamPresenceSubjectForSession,
  orchestrationStreamPresenceSubjectFromAuthority,
  sameOrchestrationStreamPresenceSubject,
} from '../../services/orchestration/orchestration-stream-presence.js';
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
import { refuseNonPersonRequest } from './session-project-activity.js';

/** The Feature Preview that gates every way of reading the feed. */
const MILESTONE_FEED_PREVIEW = {
  id: 'milestone-feed',
  label: 'Milestone feed',
} as const;

/**
 * The most rows one stream connection holds at a time: it reads this many,
 * writes them one by one, then reads again. Everything else waits in the feed.
 */
const STREAM_ROWS_HELD = 8;
/** How often an idle stream asks whether its credential is still good. */
const STREAM_CURRENCY_CHECK_MS = 1_000;

interface MilestoneFeedRouteDeps {
  feed: MilestoneFeed;
  /** Bring the feed in line with the preview's choice as it stands now. */
  sync(): void;
  preview: {
    select<T>(branches: { enabled: () => T; disabled: () => T }): T;
  };
  orchestrationService: Pick<
    OrchestrationService,
    'canUserReadSession' | 'canUserReadConversation'
  >;
  resolvePrincipal?: (c: PrincipalResolutionContext) => PrincipalRef;
  hostedTenantRegistry?: HostedTenantRegistry;
  /**
   * Whether this request's credential and scope would pass ingress for this
   * route now (`isRuntimeRequestPrincipalCurrent`, and for an agent its
   * station-control token). Asked at every delivery.
   */
  isRequestCurrent(request: Request): boolean;
  /**
   * On a self-hosted Station, the owners whose chats one person reads as
   * their own (the operator and the approved devices of one account);
   * `undefined` for a person who reads only their own.
   */
  personalOwnerIds?(userId: string): readonly string[] | undefined;
  /**
   * The scheduler's own read rule for a run. Absent, no run milestone is
   * delivered to anyone.
   */
  mayReadRun?(c: Context, run: MilestoneRunRecord): boolean;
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
  feed: MilestoneFeed,
  cursorValue: string | undefined,
): { after?: string; limit: number; waitMs: number } | { refusal: Response } {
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
  if (cursorValue !== undefined && !feed.acceptsCursor(cursorValue))
    return {
      refusal: invalid(
        c,
        'milestone_cursor_invalid',
        'after is not a cursor this feed returned. Omit it to read what the feed holds.',
      ),
    };
  return {
    ...(cursorValue !== undefined ? { after: cursorValue } : {}),
    limit,
    waitMs,
  };
}

/**
 * One reader: the slot key its polls and streams share, and its rules. The
 * rules are made afresh for every read and every frame, so a change of access
 * is seen by the next delivery; within one read each Session and each
 * conversation is decided once.
 */
interface Reader {
  key: string;
  rules(): MilestoneReaderRules;
}

const once = <T>(decide: (id: string) => T) => {
  const decided = new Map<string, T>();
  return (id: string): T => {
    if (!decided.has(id)) decided.set(id, decide(id));
    return decided.get(id)!;
  };
};

/**
 * The partitions an authority reads: its own owner subject, and on a
 * self-hosted Station those of the one account it shares chats with.
 */
function partitionRule(
  deps: MilestoneFeedRouteDeps,
  authority: SessionReadAuthority,
): (partition: OrchestrationStreamPresenceSubject) => boolean {
  let own: OrchestrationStreamPresenceSubject[] | undefined;
  return (partition) => {
    if (!own) {
      const hosted = orchestrationStreamPresenceSubjectFromAuthority(authority);
      own =
        authority.mode === 'hosted'
          ? hosted
            ? [hosted]
            : []
          : [
              ...new Set([
                authority.userId,
                ...(deps.personalOwnerIds?.(authority.userId) ?? []),
              ]),
            ].map((ownerId) =>
              orchestrationStreamPresenceSubjectForSession(ownerId),
            );
    }
    return own.some((subject) =>
      sameOrchestrationStreamPresenceSubject(subject, partition),
    );
  };
}

/**
 * The part of the rule both readers share, after the Session itself was
 * admitted: the scheduler's rule for a run, and the conversation rule.
 */
function deliver(
  c: Context,
  deps: MilestoneFeedRouteDeps,
  row: MilestoneRow,
  readsConversation: (conversationId: string) => boolean,
): Milestone | undefined {
  if (row.run && deps.mayReadRun?.(c, row.run) !== true) return undefined;
  const conversation =
    row.conversationId !== undefined && readsConversation(row.conversationId);
  if (row.scope === 'conversation' && !conversation) return undefined;
  return milestoneOfRow(row, conversation);
}

const expired = (c: Context) =>
  c.json(
    {
      success: false,
      code: 'authorization_expired',
      error: 'This credential can no longer read milestones.',
    },
    403,
  );

async function answerPoll(
  c: Context,
  deps: MilestoneFeedRouteDeps,
  reader: Reader,
): Promise<Response> {
  const query = readQuery(c, deps.feed, c.req.query('after'));
  if ('refusal' in query) return query.refusal;
  const outcome = await deps.feed.wait({
    reader: reader.key,
    rules: reader.rules,
    limit: query.limit,
    timeoutMs: query.waitMs,
    signal: c.req.raw.signal,
    current: () => deps.isRequestCurrent(c.req.raw),
    ...(query.after ? { after: query.after } : {}),
  });
  if (outcome.kind === 'capacity') return capacity(c, outcome.scope);
  // The same answer a request arriving now would get.
  if (outcome.kind === 'stopped') return disabled(c);
  if (outcome.kind === 'revoked') return expired(c);
  if (outcome.kind === 'aborted')
    return c.json(
      {
        success: false,
        code: 'milestone_read_aborted',
        error: 'The read was cancelled.',
      },
      408,
    );
  const page: MilestonePage = {
    milestones: outcome.entries.map((entry) => entry.milestone),
    cursor: outcome.cursor,
    ...(outcome.missed ? { missed: outcome.missed } : {}),
  };
  return c.json({ success: true, data: page });
}

/**
 * The stream. A connection holds its cursor and at most `STREAM_ROWS_HELD`
 * rows; everything else waits in the feed, so a slow connection costs no
 * memory of its own.
 *
 * Each frame is authorized as it is written: the credential is checked, and
 * the row is decided again, so nothing queued carries an earlier authority
 * into a later write. A reader that fell further behind than the feed holds
 * is written `missed`, whose id is where to resume, and closed.
 *
 * A write blocked on a client that is not reading never delays an ending.
 * When the feed is turned off, the credential goes, or the reader falls
 * behind while a write is blocked, the connection is given up at once; such
 * a reader learns it fell behind when it reconnects.
 */
function answerStream(
  c: Context,
  deps: MilestoneFeedRouteDeps,
  reader: Reader,
): Response {
  const query = readQuery(
    c,
    deps.feed,
    c.req.header('Last-Event-ID') ?? c.req.query('after'),
  );
  if ('refusal' in query) return query.refusal;
  const slot = deps.feed.acquire(reader.key);
  if (slot.kind === 'capacity') return capacity(c, slot.scope);
  const { feed } = deps;
  const request = c.req.raw;
  return streamSSE(c, async (stream) => {
    let after = query.after;
    let closed = false;
    let dirty = true;
    let writing = false;
    let wake: (() => void) | undefined;
    let settleEnded!: () => void;
    const ended = new Promise<void>((resolve) => {
      settleEnded = resolve;
    });
    const stop = () => {
      closed = true;
      settleEnded();
      wake?.();
    };
    /** Whether this connection has no right to another frame. */
    const mustEnd = () => {
      try {
        return !feed.active || !deps.isRequestCurrent(request);
      } catch {
        return true;
      }
    };
    stream.onAbort(stop);
    request.signal.addEventListener('abort', stop, { once: true });
    const unsubscribe = feed.subscribe(() => {
      dirty = true;
      if (writing && (mustEnd() || feed.isBehind(after, reader.rules().reads)))
        stop();
      wake?.();
    });
    const currency = setInterval(() => {
      if (mustEnd()) stop();
    }, STREAM_CURRENCY_CHECK_MS);
    currency.unref?.();
    const stopPings = sseKeepalive(stream);
    /** Writes one frame if the connection may still have it; false ends it. */
    const writeAuthorized = async (frame: {
      event: string;
      id: string;
      data: string;
    }) => {
      if (closed || stream.aborted || mustEnd()) return false;
      writing = true;
      try {
        await Promise.race([stream.writeSSE(frame), ended]);
      } catch {
        // The connection is gone.
        stop();
      } finally {
        writing = false;
      }
      return !closed;
    };
    try {
      reading: while (!closed && !request.signal.aborted && !stream.aborted) {
        if (!dirty) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        dirty = false;
        deps.sync();
        if (
          mustEnd() ||
          !deps.preview.select({ enabled: () => true, disabled: () => false })
        )
          break;
        const page = feed.read({
          rules: reader.rules,
          limit: STREAM_ROWS_HELD,
          entryCursors: true,
          ...(after ? { after } : {}),
        });
        if (page.missed) {
          await writeAuthorized({
            event: 'missed',
            id: page.start,
            data: JSON.stringify(page.missed),
          });
          break;
        }
        for (const entry of page.entries) {
          // Decided again now: the batch was formed before this write.
          const milestone = reader.rules().project(entry.row);
          if (
            milestone &&
            !(await writeAuthorized({
              event: 'milestone',
              id: entry.cursor,
              data: JSON.stringify(milestone),
            }))
          )
            break reading;
          after = entry.cursor;
        }
        after = page.cursor;
        // A full batch may have more behind it.
        if (page.entries.length === STREAM_ROWS_HELD) dirty = true;
      }
    } finally {
      clearInterval(currency);
      stopPings();
      unsubscribe();
      request.signal.removeEventListener('abort', stop);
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
    const refused = refuseNonPersonRequest(c);
    if (refused) return refused;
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
      rules: () => {
        const readsSession = once((sessionId) => {
          if (
            !deps.orchestrationService.canUserReadSession(sessionId, authority)
          )
            return false;
          const scope = deps.personScope.ofThread(sessionId);
          if (
            only !== undefined &&
            !(scope?.kind === 'project' && scope.id === only)
          )
            return false;
          return deps.personScope.admits(userId, scope);
        });
        const readsConversation = once((conversationId) =>
          deps.orchestrationService.canUserReadConversation(
            conversationId,
            authority,
          ),
        );
        return {
          reads: partitionRule(deps, authority),
          project: (row) =>
            readsSession(row.sessionId)
              ? deliver(c, deps, row, readsConversation)
              : undefined,
        };
      },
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
    (c: Context) => {
      deps.sync();
      return deps.preview.select<Response | Promise<Response>>({
        disabled: () => disabled(c),
        enabled: () => {
          const who = reader(c);
          return who instanceof Response ? who : respond(c, deps, who);
        },
      });
    };

  app.get('/', answer(answerPoll));
  app.get('/stream', answer(answerStream));
  return app;
}

/**
 * The agent leaf, for Station Control's `list_milestones`. It answers the
 * verified station-control caller only, and holds each milestone's Session
 * to the scope rule every agent read applies, with the owner's `view`
 * action. A Session that runs `host` is never returned to an agent, a bound
 * operator's included. A conversation is held to the same rule, as a whole,
 * before its id or anything that belongs to it is delivered.
 */
export function createMilestoneFeedAgentRoutes(deps: MilestoneFeedAgentDeps) {
  const app = new Hono();
  app.get('/milestones', (c) => {
    deps.sync();
    return deps.preview.select<Response | Promise<Response>>({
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
        const inScope = (
          ref:
            | { kind: 'thread'; threadId: string; remote: false }
            | { kind: 'conversation'; conversationId: string; remote: false },
        ) => {
          const target = deps.stationControlDispatchScope?.target(ref, 'view');
          return (
            target !== undefined &&
            !target.host &&
            !stationControlScopeRefusal(caller, target)
          );
        };
        return answerPoll(c, deps, {
          key: `agent:${caller.sessionId}`,
          rules: () => {
            const readsSession = once(
              (sessionId) =>
                inScope({
                  kind: 'thread',
                  threadId: sessionId,
                  remote: false,
                }) &&
                deps.orchestrationService.canUserReadSession(
                  sessionId,
                  authority,
                ),
            );
            const readsConversation = once(
              (conversationId) =>
                inScope({
                  kind: 'conversation',
                  conversationId,
                  remote: false,
                }) &&
                deps.orchestrationService.canUserReadConversation(
                  conversationId,
                  authority,
                ),
            );
            return {
              reads: partitionRule(deps, authority),
              project: (row) =>
                readsSession(row.sessionId)
                  ? deliver(c, deps, row, readsConversation)
                  : undefined,
            };
          },
        });
      },
    });
  });
  return app;
}
