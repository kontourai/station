/**
 * #5868: reading the milestone feed (`milestone-feed.ts` in the
 * orchestration services). One leaf, for a person's own credential (the
 * `station` CLI, the SDK): a poll, which may hold open. No agent reads it
 * and there is no stream.
 *
 * **Who.** Every internal request is refused (`person_credential_required`).
 * What the request's authority rests on is captured when the request arrives
 * (`captureAuthority`): the credential and its scope, the paired device's
 * person binding, and, for a deployment account, its signed-in session.
 *
 * **What.** A reader reads only the feed partitions of the owners its own
 * authority admits (`readableSessionOwnerIds`). Inside those, every row is
 * decided when the response is assembled, never when it was published:
 *
 * - the Session rule: the owner read, and the person's Project `view` rule
 *   (`personSessionScope`);
 * - the conversation rule: the person may read every Session of the
 *   conversation (`canUserReadConversation`) and may view the Project the
 *   conversation is in now. Without it a Session's milestone is delivered
 *   without its conversation id, and a milestone that belongs to the
 *   conversation (pull request feedback, a scheduled run) is not delivered;
 * - for a scheduled run, the rule `/api/runs` applies, against the job as it
 *   stands now: a run whose job is gone or is no longer that job is not
 *   delivered.
 *
 * **When.** A response is assembled in one synchronous step, immediately
 * before its body is serialized, for a poll that answers at once and one that
 * held open alike. That step asks again everything the request rested on
 * (the credential, the scope, the binding, the account session), asks the
 * preview again, and decides every row. If any of the first changed, the
 * answer is the refusal a request arriving now would get, never a page. The
 * two things that cannot be read synchronously (the account provider's fresh
 * verdict and the scheduler's job list) are read just before it.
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
} from '@kontourai/station-contracts/milestone-feed';
import {
  type HostedTenantRegistry,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import { getTenantRequestContext } from '../../runtime/bootstrap/runtime-tenant-context.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import {
  type MilestoneFeed,
  type MilestoneReaderRules,
  type MilestoneRow,
  type MilestoneRunRecord,
  milestoneOfRow,
} from '../../services/orchestration/milestone-feed.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { StationControlScope } from '../../tools/station-control-policy.js';
import { refuseNonPersonRequest } from './session-project-activity.js';

/** The Feature Preview that gates reading the feed. */
const MILESTONE_FEED_PREVIEW = {
  id: 'milestone-feed',
  label: 'Milestone feed',
} as const;

/** Why a request may no longer read: the boundary's own status and code. */
export interface MilestoneAuthorityRefusal {
  readonly status: 401 | 403 | 503;
  readonly code: string;
}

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
    'canUserReadSession' | 'canUserReadConversation' | 'readableSessionOwnerIds'
  >;
  hostedTenantRegistry?: HostedTenantRegistry;
  /** Capture, as the request arrives, everything its authority rests on. */
  captureAuthority(
    c: Context,
  ): Promise<MilestoneReaderAuthority | MilestoneAuthorityRefusal>;
  /**
   * The rule `/api/runs` applies to a scheduled run, for this request and
   * the scheduler's jobs as they stand now. Absent, no run milestone is
   * delivered to anyone.
   */
  runReadRule?(c: Context): Promise<(run: MilestoneRunRecord) => boolean>;
  /** The person's Project rule (`personSessionScope`). */
  personScope: {
    admits(userId: string, scope: StationControlScope | undefined): boolean;
    ofThread(threadId: string): StationControlScope | undefined;
    ofConversation(conversationId: string): StationControlScope | undefined;
  };
  /** `ProjectConfig.id` for a slug; `undefined` when there is none. */
  projectIdForSlug(slug: string): string | undefined;
  /** Whether `userId` holds the Project `view` action in `localProjectId`. */
  personMayView(userId: string, localProjectId: string): boolean;
  /** Milliseconds; injected so a test owns the poll's deadline. */
  now?(): number;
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

/**
 * The person leaf, for `station milestones` and the SDK.
 */
export function createMilestoneFeedPersonRoutes(deps: MilestoneFeedRouteDeps) {
  const app = new Hono();
  const { feed } = deps;
  const now = deps.now ?? Date.now;

  const answer = async (c: Context): Promise<Response> => {
    const refused = refuseNonPersonRequest(c);
    if (refused) return refused;
    // The run of the feed this request began in: it answers from no other.
    const generation = feed.generation;
    const authority = await deps.captureAuthority(c);
    if ('status' in authority) return refusal(c, authority);
    const { userId } = authority;
    const readAuthority = sessionReadAuthorityFromRequest(
      userId,
      getTenantRequestContext(c.req.raw),
      deps.hostedTenantRegistry,
    );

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

    /** The reader's rules as the records stand at the moment they are made. */
    const rules = (
      owners: readonly string[],
      mayReadRun: ((run: MilestoneRunRecord) => boolean) | undefined,
    ): MilestoneReaderRules => {
      const within = (scope: StationControlScope | undefined) =>
        (only === undefined ||
          (scope?.kind === 'project' && scope.id === only)) &&
        deps.personScope.admits(userId, scope);
      const readsSession = once(
        (sessionId) =>
          deps.orchestrationService.canUserReadSession(
            sessionId,
            readAuthority,
          ) && within(deps.personScope.ofThread(sessionId)),
      );
      // Every Session of the conversation is the person's to read, and the
      // conversation is, now, somewhere the person may view.
      const readsConversation = once(
        (conversationId) =>
          deps.orchestrationService.canUserReadConversation(
            conversationId,
            readAuthority,
          ) && within(deps.personScope.ofConversation(conversationId)),
      );
      const deliver = (row: MilestoneRow): Milestone | undefined => {
        if (!readsSession(row.sessionId)) return undefined;
        if (row.run && mayReadRun?.(row.run) !== true) return undefined;
        const conversation =
          row.conversationId !== undefined &&
          readsConversation(row.conversationId);
        if (row.scope === 'conversation' && !conversation) return undefined;
        return milestoneOfRow(row, conversation);
      };
      return { owners, project: deliver };
    };

    const binding = `${userId}\n${only ?? ''}`;
    const reader = `person:${userId}`;
    const deadline = now() + waitMs;
    let after = c.req.query('after');
    let slot: { release(): void } | undefined;
    try {
      for (;;) {
        // What cannot be read synchronously, read just before the assembly:
        // the account provider's fresh verdict, then the scheduler's jobs.
        const gone = await authority.revalidate();
        if (gone) return refusal(c, gone);
        let owners: readonly string[] = [];
        try {
          owners =
            deps.orchestrationService.readableSessionOwnerIds(readAuthority);
        } catch {
          // An authority Station cannot read admits no owner.
        }
        const mayReadRun =
          deps.runReadRule && feed.holdsRun(owners)
            ? await deps.runReadRule(c).catch(() => undefined)
            : undefined;

        // The assembly. Nothing below waits: the request's authority, the
        // preview and every row are decided here, and the body is
        // serialized by the `c.json` that ends it.
        deps.sync();
        if (
          !feed.active ||
          feed.generation !== generation ||
          !deps.preview.select({ enabled: () => true, disabled: () => false })
        )
          return disabled(c);
        const goneNow = authority.refusalNow();
        if (goneNow) return refusal(c, goneNow);
        const read = feed.read({
          limit,
          binding,
          rules: rules(owners, mayReadRun),
          ...(after !== undefined ? { after } : {}),
        });
        const remaining = deadline - now();
        if (read.milestones.length > 0 || read.missed || remaining <= 0) {
          const page: MilestonePage = {
            milestones: [...read.milestones],
            cursor: read.cursor,
            ...(read.missed ? { missed: read.missed } : {}),
          };
          return c.json({ success: true, data: page });
        }

        // Nothing for this reader yet: hold, then assemble again.
        if (c.req.raw.signal.aborted) return aborted(c);
        if (!slot) {
          const acquired = feed.acquire(reader);
          if (acquired.kind === 'capacity') return capacity(c, acquired.scope);
          slot = acquired;
        }
        after = read.cursor;
        const change = await feed.nextChange({
          owners,
          timeoutMs: remaining,
          signal: c.req.raw.signal,
        });
        if (change === 'aborted') return aborted(c);
      }
    } finally {
      slot?.release();
    }
  };

  app.get('/', (c) => {
    if (deps.hosted) return disabled(c);
    deps.sync();
    return deps.preview.select<Response | Promise<Response>>({
      disabled: () => disabled(c),
      enabled: () => answer(c),
    });
  });
  return app;
}
