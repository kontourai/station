/**
 * #5868: reading the milestone feed (`milestone-feed.ts` in the
 * orchestration services). One leaf, a poll that may hold open, for one
 * reader: the Station's operator.
 *
 * **Who.** Every internal request is refused (`person_credential_required`).
 * The request must have the Station owner's standing as the records stand
 * now (`operatorStanding`: the operator in person, or one of their own
 * devices), and the person it resolves to must be the operator. Any other
 * credential (a device with a narrower grant, a deployment account, a device
 * tied to another person) is refused exactly as a credential without the
 * scope is: `403` `insufficient_scope`. The operator reads every row the
 * feed holds, so no row is ever hidden from a reader it admits.
 *
 * **What.** A row holds a Session id, a kind, a request id or a pull request
 * number, and a time. The conversation and the Project a milestone names are
 * resolved when the response is assembled, by the same records that
 * authorize the row; where they give none, the field is left out.
 *
 * Each row is still checked when it is assembled (the owner read on its
 * Session, and for a conversation's own moment the read on the whole
 * conversation). An admitted reader passes that check for every row, so a
 * row that fails it is a defect: it is left out and counted on the server,
 * and it is to the client as if it had never been published.
 *
 * **When.** A request takes its poll slot the moment it arrives, before
 * anything it waits for, and one deadline covers everything it waits for.
 * The response is assembled in one synchronous step, immediately before its
 * body is serialized, for a poll that answers at once and one that held open
 * alike. That step asks again everything the request rested on, asks the
 * preview again, and decides every row. If any of the first changed, the
 * answer is the refusal a request arriving now would get, never a page.
 *
 * Gated by the `milestone-feed` Feature Preview, and not offered on a hosted
 * Station: there, and with the preview off, the leaf answers the typed 404
 * before reading the caller, the cursor or the feed.
 */
import {
  MILESTONE_PAGE_DEFAULT_LIMIT,
  MILESTONE_PAGE_MAX_LIMIT,
  MILESTONE_WAIT_MAX_MS,
  type Milestone,
  type MilestonePage,
  milestoneId,
} from '@kontourai/station-contracts/milestone-feed';
import {
  type HostedTenantRegistry,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import { getTenantRequestContext } from '../../runtime/bootstrap/runtime-tenant-context.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type {
  MilestoneFeed,
  MilestoneRow,
} from '../../services/orchestration/milestone-feed.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { StationControlScope } from '../../tools/station-control-policy.js';
import { refuseNonPersonRequest } from './session-project-activity.js';

/** The Feature Preview that gates reading the feed. */
const MILESTONE_FEED_PREVIEW = {
  id: 'milestone-feed',
  label: 'Milestone feed',
} as const;

/**
 * How long a request may spend on what it waits for besides milestones: the
 * authority capture and each fresh authority check. Its one deadline is the
 * wait it asked for plus this.
 */
const MILESTONE_ASSEMBLY_BUDGET_MS = 10_000;

/** Why a request may no longer read: the boundary's own status and code. */
export interface MilestoneAuthorityRefusal {
  readonly status: 401 | 403 | 503;
  readonly code: string;
}

/** What a credential that is not the operator's is answered. */
const NOT_THE_OPERATOR: MilestoneAuthorityRefusal = {
  status: 403,
  code: 'insufficient_scope',
};

/** Everything one request's authority rested on when it arrived. */
export interface MilestoneReaderAuthority {
  /** The person the request acts as. */
  readonly userId: string;
  /**
   * Ask the sources of truth again, the account provider included. Resolves
   * to the refusal a request arriving now would get, or `undefined`.
   */
  revalidate(): Promise<MilestoneAuthorityRefusal | undefined>;
  /**
   * The same for what can be read without waiting: the credential, its
   * scope, the device's binding and the account session. Called immediately
   * before the body is serialized.
   */
  refusalNow(): MilestoneAuthorityRefusal | undefined;
}

interface MilestoneFeedRouteDeps {
  feed: MilestoneFeed;
  /** Bring the feed in line with the preview's choice as it stands now. */
  sync(): void;
  preview: {
    select<T>(branches: { enabled: () => T; disabled: () => T }): T;
  };
  /** A hosted Station: the feed does not run there. */
  hosted?: boolean;
  orchestrationService: Pick<
    OrchestrationService,
    'canUserReadSession' | 'canUserReadConversation'
  >;
  hostedTenantRegistry?: HostedTenantRegistry;
  /** The Station operator's principal id: the only person the feed admits. */
  operatorId: string;
  /**
   * Whether the request has the Station owner's standing as the records
   * stand now. Synchronous, and re-read on every call.
   */
  operatorStanding(request: Request): boolean;
  /** A stable name for the request's credential, never the credential. */
  credentialKey(request: Request): string | undefined;
  /** Capture, as the request arrives, everything its authority rests on. */
  captureAuthority(
    c: Context,
  ): Promise<MilestoneReaderAuthority | MilestoneAuthorityRefusal>;
  /** The person's Project rule (`personSessionScope`). */
  personScope: {
    admits(userId: string, scope: StationControlScope | undefined): boolean;
    ofThread(threadId: string): StationControlScope | undefined;
  };
  /** The conversation a Session belongs to now, from Station's own records. */
  conversationOf(sessionId: string): string | undefined;
  /** `ProjectConfig.id` for a slug; `undefined` when there is none. */
  projectIdForSlug(slug: string): string | undefined;
  /** Told each time a row is left out by its read check, with the count. */
  onGuardedRow?(count: number): void;
  /** Milliseconds; injected so a test owns the poll's clock. */
  now?(): number;
  /** Overrides `MILESTONE_ASSEMBLY_BUDGET_MS`, for tests. */
  assemblyBudgetMs?: number;
}

const disabled = (c: Context) =>
  c.json(
    new FeaturePreviewDisabledError(
      MILESTONE_FEED_PREVIEW.id,
      MILESTONE_FEED_PREVIEW.label,
    ).refusal,
    404,
  );

/** The boundary's own refusal shape, so it reads as a fresh request's would. */
const refusal = (c: Context, refused: MilestoneAuthorityRefusal) =>
  c.json({ error: { code: refused.code } }, refused.status, {
    'Cache-Control': 'no-store',
  });

const invalid = (c: Context, code: string, error: string) =>
  c.json({ success: false, code, error }, 400);

const capacity = (c: Context, scope: 'credential' | 'station') =>
  c.json(
    {
      success: false,
      code: 'milestone_readers_capacity',
      error:
        scope === 'credential'
          ? 'This credential already has the most milestone reads Station allows at once. Let one finish, then read again.'
          : 'Station is serving the most milestone reads it allows at once. Read again shortly.',
    },
    429,
  );

const aborted = (c: Context) =>
  c.json(
    {
      success: false,
      code: 'milestone_read_aborted',
      error: 'The read was cancelled.',
    },
    408,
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

const once = <T>(decide: (id: string) => T) => {
  const decided = new Map<string, T>();
  return (id: string): T => {
    if (!decided.has(id)) decided.set(id, decide(id));
    return decided.get(id)!;
  };
};

/** What one request asks for, or the refusal that answers it. */
function readQuery(
  c: Context,
  deps: MilestoneFeedRouteDeps,
): { only?: string; limit: number; waitMs: number } | Response {
  const slug = c.req.query('projectSlug');
  let only: string | undefined;
  if (slug !== undefined) {
    try {
      if (slug.length > 0 && slug.length <= 256)
        only = deps.projectIdForSlug(slug);
    } catch {
      // A slug Station cannot read names no Project.
    }
    if (!only)
      return c.json(
        {
          success: false,
          code: 'project_not_found',
          error: 'Project not found',
        },
        404,
      );
  }
  const limit = bounded(
    c.req.query('limit'),
    MILESTONE_PAGE_DEFAULT_LIMIT,
    1,
    MILESTONE_PAGE_MAX_LIMIT,
  );
  if (limit === undefined)
    return invalid(
      c,
      'milestone_limit_out_of_range',
      `limit must be a whole number from 1 to ${MILESTONE_PAGE_MAX_LIMIT}.`,
    );
  const waitMs = bounded(c.req.query('waitMs'), 0, 0, MILESTONE_WAIT_MAX_MS);
  if (waitMs === undefined)
    return invalid(
      c,
      'milestone_wait_out_of_range',
      `waitMs must be a whole number from 0 to ${MILESTONE_WAIT_MAX_MS}.`,
    );
  return { ...(only !== undefined ? { only } : {}), limit, waitMs };
}

/** The leaf, for `station milestones` and the SDK. */
export function createMilestoneFeedPersonRoutes(deps: MilestoneFeedRouteDeps) {
  const app = new Hono();
  const { feed } = deps;
  const now = deps.now ?? Date.now;
  const budgetMs = deps.assemblyBudgetMs ?? MILESTONE_ASSEMBLY_BUDGET_MS;

  /**
   * Everything that needs no waiting: who is asking, what they ask for, and
   * a poll slot. Only a request that holds a slot goes on to wait.
   */
  const admit = (c: Context): Response | Promise<Response> => {
    const refused = refuseNonPersonRequest(c);
    if (refused) return refused;
    if (!deps.operatorStanding(c.req.raw)) return refusal(c, NOT_THE_OPERATOR);
    const query = readQuery(c, deps);
    if (query instanceof Response) return query;
    const slot = feed.acquire(deps.credentialKey(c.req.raw) ?? '');
    if (slot.kind === 'capacity') return capacity(c, slot.scope);
    return answer(c, query).finally(() => slot.release());
  };

  const answer = async (
    c: Context,
    query: { only?: string; limit: number; waitMs: number },
  ): Promise<Response> => {
    const request = c.req.raw;
    const { only, limit } = query;
    // The run of the feed this request began in: it answers from no other.
    const generation = feed.generation;
    const binding = `${deps.operatorId}\n${only ?? ''}`;
    const waitUntil = now() + query.waitMs;
    /** Where this poll stands: what it is answered with if it must end. */
    let cursor = c.req.query('after');
    let authority: MilestoneReaderAuthority | undefined;

    // The one deadline. It, or the client going away, ends whatever the
    // request is waiting for.
    const ending = new AbortController();
    const timer = setTimeout(
      () => ending.abort('deadline'),
      query.waitMs + budgetMs,
    );
    const onGone = () => ending.abort('gone');
    request.signal.addEventListener('abort', onGone, { once: true });
    if (request.signal.aborted) onGone();
    const ENDED = Symbol('ended');
    const ended = new Promise<typeof ENDED>((resolve) => {
      if (ending.signal.aborted) return resolve(ENDED);
      ending.signal.addEventListener('abort', () => resolve(ENDED), {
        once: true,
      });
    });
    const within = <T>(work: Promise<T>): Promise<T | typeof ENDED> => {
      // Its result is dropped if the request ends first.
      work.catch(() => undefined);
      return Promise.race([work, ended]);
    };

    /** What the preview and the request's authority say at this instant. */
    const refusedNow = (): Response | undefined => {
      deps.sync();
      if (
        !feed.active ||
        feed.generation !== generation ||
        !deps.preview.select({ enabled: () => true, disabled: () => false })
      )
        return disabled(c);
      if (!deps.operatorStanding(request)) return refusal(c, NOT_THE_OPERATOR);
      const goneNow = authority?.refusalNow();
      return goneNow ? refusal(c, goneNow) : undefined;
    };

    /** The request ended: the client left, or its deadline passed. */
    const atEnd = (): Response => {
      if (ending.signal.reason === 'gone') return aborted(c);
      // Nothing more is waited for. The answer is an empty page from where
      // this poll stands, unless the request may no longer read at all.
      return (
        refusedNow() ??
        c.json({
          success: true,
          data: {
            milestones: [],
            cursor: cursor ?? feed.startCursor(binding),
          } satisfies MilestonePage,
        })
      );
    };

    try {
      const captured = await within(deps.captureAuthority(c));
      if (captured === ENDED) return atEnd();
      if ('status' in captured) return refusal(c, captured);
      if (captured.userId !== deps.operatorId)
        return refusal(c, NOT_THE_OPERATOR);
      authority = captured;
      const readAuthority = sessionReadAuthorityFromRequest(
        captured.userId,
        getTenantRequestContext(request),
        deps.hostedTenantRegistry,
      );

      /**
       * The milestone a row is, as the records stand at the moment this is
       * made: its Project and conversation come from the same reads that
       * authorize it, never from the row.
       */
      const projection = () => {
        const readsSession = once((sessionId) =>
          deps.orchestrationService.canUserReadSession(
            sessionId,
            readAuthority,
          ),
        );
        const readsConversation = once((conversationId) =>
          deps.orchestrationService.canUserReadConversation(
            conversationId,
            readAuthority,
          ),
        );
        /** Left out by its own read check: counted, and never seen. */
        const guarded = () => {
          deps.onGuardedRow?.(feed.noteGuardedRow());
          return undefined;
        };
        return (row: MilestoneRow): Milestone | undefined => {
          if (!readsSession(row.sessionId)) return guarded();
          const scope = deps.personScope.ofThread(row.sessionId);
          if (!deps.personScope.admits(captured.userId, scope))
            return guarded();
          const conversationId = milestoneId(
            deps.conversationOf(row.sessionId),
          );
          const conversation =
            conversationId !== undefined && readsConversation(conversationId);
          if (row.scope === 'conversation' && !conversation) return guarded();
          const projectId =
            scope?.kind === 'project' ? milestoneId(scope.id) : undefined;
          // The filter the reader asked for: not this Project, not this page.
          if (only !== undefined && projectId !== only) return undefined;
          return {
            kind: row.kind,
            sessionId: row.sessionId,
            ...(conversation ? { conversationId } : {}),
            ...(projectId ? { projectId } : {}),
            ...(row.requestId ? { requestId: row.requestId } : {}),
            ...(row.pullRequestRef
              ? { pullRequest: { ref: row.pullRequestRef } }
              : {}),
            occurredAt: row.occurredAt,
          };
        };
      };

      for (;;) {
        // What cannot be read synchronously, read just before the assembly:
        // the account provider's fresh verdict.
        const gone = await within(captured.revalidate());
        if (gone === ENDED) return atEnd();
        if (gone) return refusal(c, gone);

        // The assembly. Nothing below waits: the request's authority, the
        // preview and every row are decided here, and the body is
        // serialized by the `c.json` that ends it.
        const refusedAtAssembly = refusedNow();
        if (refusedAtAssembly) return refusedAtAssembly;
        const read = feed.read({
          limit,
          binding,
          project: projection(),
          ...(cursor !== undefined ? { after: cursor } : {}),
        });
        const remaining = waitUntil - now();
        if (read.milestones.length > 0 || read.missed || remaining <= 0) {
          const page: MilestonePage = {
            milestones: [...read.milestones],
            cursor: read.cursor,
            ...(read.missed ? { missed: read.missed } : {}),
          };
          return c.json({ success: true, data: page });
        }

        // Nothing for this reader yet: hold, then assemble again.
        cursor = read.cursor;
        const change = await feed.nextChange({
          timeoutMs: remaining,
          signal: ending.signal,
        });
        if (change === 'aborted') return atEnd();
      }
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', onGone);
    }
  };

  app.get('/', (c) => {
    if (deps.hosted) return disabled(c);
    deps.sync();
    return deps.preview.select<Response | Promise<Response>>({
      disabled: () => disabled(c),
      enabled: () => admit(c),
    });
  });
  return app;
}
