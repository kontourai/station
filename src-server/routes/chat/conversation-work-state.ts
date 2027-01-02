import { taskWorkKey } from '@kontourai/station-contracts/attention';
import type {
  ConversationOpenResolution,
  OrchestrationSessionDetail,
} from '@kontourai/station-contracts/orchestration';
import { orchestrationLifecycleLabel } from '@kontourai/station-contracts/session-attention';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod/v3';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  conversationAcknowledgementKey,
  type IsOwnerDevice,
  PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
} from '../../services/orchestration/conversation-acknowledgement-store.js';
import {
  type ConversationWorkStateStore,
  INBOX_ENTRY_SNOOZE_PREFIX,
} from '../../services/orchestration/conversation-work-state-store.js';
import { chatOrTaskSnoozeKey } from '../../services/projects/personal-snoozes.js';
import {
  stationControlOutOfScopeRefusal,
  stationControlRefusalBody,
} from '../../tools/station-control-policy.js';

const checks = z
  .object({
    currentChat: z.string().min(1).max(512).nullable(),
    requireWorktree: z.boolean(),
    requirePullRequest: z.boolean(),
  })
  .strict();
const change = z.union([
  z
    .object({
      settled: z.literal(true),
      review: checks,
      revision: z.string().length(64),
    })
    .strict(),
  z
    .object({ settled: z.literal(false), undoAt: z.string().datetime() })
    .strict(),
  z.object({ settled: z.boolean() }).strict(),
  z
    .object({
      snoozeUntil: z
        .number()
        .int()
        .refine((until) => {
          const now = Date.now();
          return until > now && until <= now + 30 * 86_400_000;
        })
        .nullable(),
      expectedRevision: z.number().int().nonnegative().safe(),
      snapshot: z.number().int().nonnegative().safe(),
    })
    .strict(),
  z
    .object({ pinned: z.boolean(), ago: z.number().int().nonnegative().safe() })
    .strict(),
]);
const hiding = z.object({ hidden: z.boolean() }).strict();

type SettlementScope = Pick<
  Parameters<typeof createConversationWorkStateRoutes>[0],
  'defaultToolsCaller' | 'delegatedBy'
>;

export function inSettlementScope(
  scope: SettlementScope,
  request: Request,
  id: string,
) {
  const caller = scope.defaultToolsCaller?.(request);
  return (
    !caller ||
    id === caller.conversationId ||
    id === caller.sessionId ||
    scope.delegatedBy?.(id, caller) === true
  );
}

interface WorkTask {
  id: string;
  conversationId?: string;
  updatedAt: string;
}

/** The refusal code for a settle of a conversation that waits on the person. */
const CONVERSATION_NEEDS_YOU_CODE = 'conversation_needs_you';

/**
 * #6677: the two questions a settle asks of the orchestration service, kept
 * beside the route that asks them so runtime composition cannot answer one
 * with a different read.
 *
 * `canRead` is the conversation read rule, not the open resolution alone. A
 * settle writes the person's own inbox record and reads nothing back, so it
 * needs to know only that this person may read the conversation. Opening
 * needs more (a current child bound to an Agent, a transcript that projects),
 * and a conversation the inbox lists can lack that: a Session that recorded
 * no Agent is listed (under Station) but does not open, so it answered
 * "Conversation not found" here and could never be settled. The open
 * resolution still admits what the read rule alone refuses (a ready fork with
 * no Session yet, a reserved child that has not started).
 *
 * `awaitsPerson` is the inbox's own rule that a conversation waiting on the
 * person is not done: the status ladder's "Needs you" word for the
 * conversation's current Session, read from the one shared derivation. A
 * request nothing here can answer is not that word, so it never blocks.
 */
export function conversationSettleAdmission(sessions: {
  resolveConversationOpen(
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<ConversationOpenResolution | null>;
  canUserReadConversation(
    conversationId: string,
    authority: SessionReadAuthority,
  ): boolean;
  readCurrentConversationSession(
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<OrchestrationSessionDetail | null>;
}) {
  return {
    canRead: async (id: string, authority: SessionReadAuthority) =>
      Boolean(await sessions.resolveConversationOpen(id, authority)) ||
      sessions.canUserReadConversation(id, authority),
    awaitsPerson: async (id: string, authority: SessionReadAuthority) => {
      const current = await sessions.readCurrentConversationSession(
        id,
        authority,
      );
      return (
        current !== null &&
        orchestrationLifecycleLabel(current.session) === 'Needs attention'
      );
    },
  };
}
/**
 * Preview-only personal inbox resolution; every write rechecks conversation
 * admission. A third-party Session is not settled but hidden, by its thread
 * id, behind the same person key and Session read check.
 *
 * #6677: a settle of a conversation that waits on the person (an open
 * approval or question this Station can still answer, or a block) is refused
 * with 409 `conversation_needs_you` and records nothing, so a settled
 * conversation never carries a request the person still owes. Nothing is
 * answered, resolved or cancelled here. Reopening is never refused.
 *
 * One optional addition behind its own preview: `autoSettled` (#5105),
 * absent unless `deps.autoSettled` is given and says so at the moment of the
 * request. Without it every route here answers as it does on a Station that
 * does not have it.
 */
export function createConversationWorkStateRoutes(deps: {
  store: Pick<
    ConversationWorkStateStore,
    | 'read'
    | 'set'
    | 'readSnoozes'
    | 'snoozeSnapshot'
    | 'setSnooze'
    | 'readPins'
    | 'setPin'
    | 'readHidden'
    | 'setHidden'
    | 'readAutoSettled'
  >;
  preview: FeaturePreviewSelector;
  authorityFor(request: Request): SessionReadAuthority;
  isOwnerDevice: IsOwnerDevice;
  canRead(
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<boolean>;
  canReadSession(sessionId: string, authority: SessionReadAuthority): boolean;
  /**
   * #6677: whether the conversation waits on the person right now. Absent,
   * no settle is refused on that account.
   */
  awaitsPerson?(
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<boolean>;
  /**
   * #6067: the calling chat, when the request is a call by a chat's default
   * Station tools. Such a call settles or reopens only that chat and the
   * tasks it delegated ({@link delegatedBy}); every other caller keeps the
   * admission above. Absent, nothing is limited here.
   */
  defaultToolsCaller?(
    request: Request,
  ): { sessionId: string; conversationId?: string } | undefined;
  /** #6067: whether `conversationId` is a task that chat delegated. */
  delegatedBy?(
    conversationId: string,
    caller: { sessionId: string; conversationId?: string },
  ): boolean;
  current(request: Request): boolean;
  canReview?(request: Request): boolean;
  canReviewChat?(id: string, authority: SessionReadAuthority): boolean;
  review?(
    id: string,
    options: z.infer<typeof checks>,
    authority: SessionReadAuthority,
  ): { reason: string } | { revision: string; merged: number; removed: number };
  /**
   * The Tasks this request may read, so a Task can be snoozed and pinned like
   * a chat. A Task with a chat of its own shares that chat's snooze, not its
   * pin: the list shows both. Absent, no Task can be.
   */
  tasks?: {
    live(request: Request): readonly WorkTask[];
    read(request: Request, taskId: string): WorkTask | undefined;
  };
  /**
   * #5105: whether the read names the chats settled because their pull
   * requests merged: both of its previews on, on a self-hosted Station.
   */
  autoSettled?(): boolean;
}) {
  const app = new Hono();
  const enabled = () =>
    deps.preview.select({
      enabled: () => true,
      disabled: () => false,
    });
  const disabled = (c: Context) =>
    c.json(
      {
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'conversation-resolution',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
        error:
          'Enable Open and Settled inbox in Settings → Advanced → Feature previews.',
      },
      404,
    );
  const guard: MiddlewareHandler = async (c, next) => {
    if (!enabled()) return disabled(c);
    if (!deps.current(c.req.raw))
      return c.json(
        { success: false, error: 'Request authority expired' },
        403,
      );
    return next();
  };
  app.use('/work-state', guard);
  app.use('/:id/work-state', guard);
  app.use('/:id/inbox-hidden', guard);
  const person = (request: Request) =>
    conversationAcknowledgementKey(
      deps.authorityFor(request),
      deps.isOwnerDevice,
    );
  const reviewEnabled = (request: Request, key: string) =>
    key === PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY &&
    deps.canReview?.(request) === true &&
    !!deps.review &&
    deps.current(request) &&
    !request.signal.aborted;
  function checkedReview(
    id: string,
    options: z.infer<typeof checks>,
    authority: SessionReadAuthority,
  ) {
    try {
      if (deps.review && deps.canReviewChat?.(id, authority))
        return deps.review(id, options, authority);
    } catch {
      // Missing proof for one chat must not admit it or discard the other results.
    }
    return { reason: 'Station could not verify this chat.' };
  }
  app.get('/work-state', (c) => {
    const key = person(c.req.raw);
    if (!key)
      return c.json(
        { success: false, error: 'A person credential is required' },
        403,
      );
    c.header('Cache-Control', 'private, no-store');
    const canReview = reviewEnabled(c.req.raw, key);
    const share = c.req.queries('share');
    if (share) {
      const target = c.req.query('destination');
      if (
        !canReview ||
        !target ||
        target.length > 512 ||
        share.length > 10 ||
        share.some((id) => !id || id.length > 512 || id === target)
      )
        return c.json({ success: false, error: 'Sharing unavailable' }, 403);
      const authority = deps.authorityFor(c.req.raw);
      const allowed = [target, ...share].every((id) =>
        deps.canReviewChat?.(id, authority),
      );
      return c.json({ success: true, data: { allowed } });
    }
    const selection = c.req.queries('review');
    if (selection) {
      if (!canReview || !deps.review)
        return c.json({ success: false, error: 'Review unavailable' }, 403);
      const query = z
        .object({
          ids: z.array(z.string().min(1).max(512)).min(1).max(10),
          currentChat: z.string().min(1).max(512).optional(),
          requireWorktree: z.literal('1').optional(),
          requirePullRequest: z.literal('1').optional(),
        })
        .safeParse({ ...c.req.query(), ids: selection });
      if (!query.success)
        return c.json({ success: false, error: 'Invalid chat selection' }, 400);
      const options = {
        currentChat: query.data.currentChat ?? null,
        requireWorktree: !!query.data.requireWorktree,
        requirePullRequest: !!query.data.requirePullRequest,
      };
      const settled = deps.store.read(key);
      const authority = deps.authorityFor(c.req.raw);
      const review = [];
      for (const id of new Set(query.data.ids)) {
        const status = Object.hasOwn(settled, id)
          ? { reason: 'Already marked done.' }
          : checkedReview(id, options, authority);
        review.push({ id, ...status });
      }
      return c.json({ success: true, data: { review } });
    }
    const kept = deps.store.readSnoozes(key);
    const snoozes: Record<string, { until: number | null; revision: number }> =
      {};
    for (const [id, { until, revision }] of Object.entries(kept))
      if (!id.startsWith(INBOX_ENTRY_SNOOZE_PREFIX))
        snoozes[id] = { until, revision };
    for (const task of deps.tasks?.live(c.req.raw) ?? []) {
      const shared = kept[chatOrTaskSnoozeKey(task.id, task.conversationId)];
      const own = taskWorkKey(task.id);
      if (shared)
        snoozes[own] = { until: shared.until, revision: shared.revision };
      // From before the Task had a chat.
      else delete snoozes[own];
    }
    return c.json({
      success: true,
      data: {
        settled: deps.store.read(key),
        ...(canReview ? { canReview: true as const } : {}),
        hidden: deps.store.readHidden(key),
        snoozes,
        snoozeSnapshot: deps.store.snoozeSnapshot(),
        pins: deps.store.readPins(key),
        ...(deps.tasks ? { keepsTasks: true as const } : {}),
        ...(deps.autoSettled?.()
          ? { autoSettled: deps.store.readAutoSettled(key) }
          : {}),
      },
    });
  });
  app.put('/:id/work-state', async (c) => {
    const key = person(c.req.raw);
    if (!key)
      return c.json(
        { success: false, error: 'A person credential is required' },
        403,
      );
    const id = c.req.param('id');
    if (!id || id.length > 512)
      return c.json(
        { success: false, error: 'Invalid conversation identity' },
        400,
      );
    const parsed = change.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Invalid settlement, snooze or pin change' },
        400,
      );
    const task =
      !('settled' in parsed.data) && id.startsWith(taskWorkKey(''))
        ? deps.tasks?.read(c.req.raw, id.slice(taskWorkKey('').length))
        : undefined;
    if (!task && !(await deps.canRead(id, deps.authorityFor(c.req.raw))))
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    if (!inSettlementScope(deps, c.req.raw, id))
      return c.json(
        stationControlRefusalBody(
          stationControlOutOfScopeRefusal('default-tools-conversation'),
        ),
        403,
      );
    if (
      'settled' in parsed.data &&
      parsed.data.settled &&
      (await deps.awaitsPerson?.(id, deps.authorityFor(c.req.raw)))
    )
      return c.json(
        {
          success: false,
          code: CONVERSATION_NEEDS_YOU_CODE,
          error:
            'This conversation is waiting on you. Answer or decline its open request, or stop it, then mark it done.',
        },
        409,
      );
    // The preview may have been turned off while the body and access read.
    if (!enabled()) return disabled(c);
    if (!deps.current(c.req.raw) || c.req.raw.signal.aborted)
      return c.json(
        { success: false, error: 'Request authority expired' },
        403,
      );
    if ('review' in parsed.data || 'undoAt' in parsed.data) {
      if (!reviewEnabled(c.req.raw, key) || !deps.review)
        return c.json({ success: false, error: 'Review unavailable' }, 403);
      const previous = deps.store.read(key);
      if ('undoAt' in parsed.data) {
        if (
          !deps.canReviewChat?.(id, deps.authorityFor(c.req.raw)) ||
          previous[id] !== parsed.data.undoAt
        )
          return c.json(
            { success: false, error: 'This chat has changed.' },
            409,
          );
      } else {
        const result = checkedReview(
          id,
          parsed.data.review,
          deps.authorityFor(c.req.raw),
        );
        if (
          Object.hasOwn(previous, id) ||
          !('revision' in result) ||
          result.revision !== parsed.data.revision
        )
          return c.json(
            {
              success: false,
              error: 'This chat has changed. Review it again.',
            },
            409,
          );
      }
      const at = new Date().toISOString();
      deps.store.set(key, id, parsed.data.settled, at);
      return c.json({ success: true, data: { at } });
    }
    if ('snoozeUntil' in parsed.data) {
      if (
        !deps.store.setSnooze(
          key,
          task ? chatOrTaskSnoozeKey(task.id, task.conversationId) : id,
          parsed.data.snoozeUntil,
          parsed.data.expectedRevision,
          parsed.data.snapshot,
        )
      )
        return c.json(
          { success: false, error: 'Snooze changed on Station' },
          409,
        );
    } else if ('pinned' in parsed.data)
      deps.store.setPin(
        key,
        id,
        parsed.data.pinned,
        Math.max(0, Date.now() - parsed.data.ago),
      );
    else deps.store.set(key, id, parsed.data.settled, new Date().toISOString());
    return c.json({ success: true });
  });
  app.put('/:id/inbox-hidden', async (c) => {
    const key = person(c.req.raw);
    if (!key)
      return c.json(
        { success: false, error: 'A person credential is required' },
        403,
      );
    const id = c.req.param('id');
    if (!id || id.length > 512)
      return c.json({ success: false, error: 'Invalid session identity' }, 400);
    const parsed = hiding.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ success: false, error: 'hidden must be a boolean' }, 400);
    if (!deps.canReadSession(id, deps.authorityFor(c.req.raw)))
      return c.json({ success: false, error: 'Session not found' }, 404);
    if (!enabled()) return disabled(c);
    if (!deps.current(c.req.raw) || c.req.raw.signal.aborted)
      return c.json(
        { success: false, error: 'Request authority expired' },
        403,
      );
    deps.store.setHidden(key, id, parsed.data.hidden, new Date().toISOString());
    return c.json({ success: true });
  });
  return app;
}
