import {
  AttentionSnoozeUntilError,
  automationsNeedingPerson,
} from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import type { NotSentMessages } from '../../services/orchestration/thread-inbox.js';
import {
  type AttentionProjectionService,
  AttentionSnoozeUnavailableError,
  type OpenTaskQuestion,
  type StoppedAutomation,
} from '../../services/projects/attention-projection.js';
import type { DueFollowUp } from '../../services/projects/work-follow-up.js';
import { param } from '../schemas/schemas.js';

/**
 * Mostly read-only; source-specific mutations deliberately remain at their
 * sources (approve/deny goes through notifications, gate outcomes through
 * Flow's own run routes). Per-user ack and snooze state belong here.
 * `POST /:id/ack`
 * (archive#1914): a `session-failed` item is DERIVED, never stored, so
 * there is no source route to dismiss it at — the acknowledgement belongs
 * to the item itself, not to the session it was derived from.
 */
export function createAttentionRoutes(
  attention: AttentionProjectionService,
  options: {
    /** Runtime composition supplies branded request authority in hosted mode. */
    readAuthorityForRequest?: (request: Request) => SessionReadAuthority;
    /**
     * #765 D5: whether THIS request's authenticated principal could act on
     * the pairing approve/deny routes — the runtime wires the boundary's own
     * predicate (`credentialMayDecidePairingRequests`) over the request
     * principal here, so the projection's `viewerCanDecide` is a derivation
     * of the same decision the HTTP boundary would make, never a fresh
     * guess. Absent (non-runtime compositions) fails closed to `false`.
     */
    viewerMayDecidePairingRequests?: (request: Request) => boolean;
    /**
     * Which of Approve and Deny THIS request's caller could do for one pending
     * request, with the approve and deny routes' own caller and kind rules.
     * Absent reads as the whole-list answer above for both actions.
     */
    viewerPairingDecisionFor?: (
      request: Request,
      pending: {
        kind: 'device' | 'delegation';
        scope: string;
        requireAccountBinding?: boolean;
      },
    ) => {
      approve: boolean;
      deny: boolean;
      numberEntry?: 'here' | 'passkey-page';
      mayShareLoad?: true;
    };
    /**
     * The slugs of the Projects THIS request's caller may read. Absent fails
     * closed: no item found by its Project alone.
     */
    viewerReadableProjectSlugs?: (c: Context) => Promise<ReadonlySet<string>>;
    /**
     * Whether THIS request's caller is a person whom the exception route of
     * this Flow run admits. Absent: no item claims the caller can.
     */
    viewerMayAcceptFlowException?: (
      c: Context,
      projectSlug: string,
      runId: string,
    ) => Promise<boolean>;
    /**
     * #2323 S5: whether THIS request's caller is the Station operator, the
     * one person plugin lifecycle proposals are addressed to. Absent fails
     * closed: no proposal items.
     */
    viewerIsOperator?: (c: Context) => boolean;
    /**
     * Whether THIS request may answer "This is my device" as Devices with
     * access would let it. Absent fails closed: no waiting device is named.
     */
    viewerMayAnswerOwner?: (c: Context) => boolean;
    /**
     * Whether THIS request may keep a waiting access token, as
     * `POST /api/pairing/people/:principalId/tokens/:tokenId/keep` would.
     * Absent fails closed.
     */
    viewerMayKeepWaitingTokens?: (c: Context) => boolean;
    /**
     * Whether THIS request's caller passes the HTTP boundary and the
     * station-control dispatch scope (`approve`) for
     * `POST /api/orchestration/delegations/:taskId/respond` on a
     * paired-Station task. A model of those two gates only: the handler can
     * still refuse. Absent fails closed: no item claims the caller can
     * respond.
     */
    viewerMayRespondToPeerTask?: (
      c: Context,
      taskId: string,
      requestType: string | undefined,
    ) => boolean;
    /**
     * Whether THIS request could Send again or turn off a chat's pull
     * request feedback: the feedback routes' own writer rule. Absent fails
     * closed: no item claims the caller can change it.
     */
    viewerMayChangePullRequestFeedback?: (
      request: Request,
      conversationId: string,
    ) => boolean;
    /** The stopped automations THIS request's person may open. */
    viewerStoppedAutomations?: (
      c: Context,
    ) => Promise<readonly StoppedAutomation[]>;
    /** The open Task questions THIS request's person may answer. */
    viewerTaskQuestions?: (c: Context) => Promise<readonly OpenTaskQuestion[]>;
    /** When automations last ran, while they don't and this person can help. */
    viewerAutomationsStandStillSince?: (c: Context) => string | undefined;
    /**
     * Whether THIS request may answer, allow or continue in this chat
     * (`mayCommandChat`). Absent claims nothing.
     */
    viewerMayCommandChat?: (c: Context, threadId: string) => boolean;
    /** Whether THIS request is admitted to a POST route at all. */
    viewerMayPost?: (c: Context, path: string) => boolean;
    /** The follow-ups due for this request's person. Absent projects none. */
    dueFollowUps?: (request: Request) => readonly DueFollowUp[];
    /** The automations this request may read, as the Automations page lists them. */
    visibleAutomations?: (c: Context) => Promise<SchedulerJob[]>;
    /** The messages THIS request's person wrote that were not sent. */
    viewerNotSentMessages?: (c: Context) => readonly NotSentMessages[];
  } = {},
) {
  const app = new Hono();
  const viewerFor = (c: Context) => ({
    mayDecidePairingRequests:
      options.viewerMayDecidePairingRequests?.(c.req.raw) ?? false,
    ...(options.viewerPairingDecisionFor
      ? {
          pairingDecisionFor: (pending: {
            kind: 'device' | 'delegation';
            scope: string;
            requireAccountBinding?: boolean;
          }) => options.viewerPairingDecisionFor!(c.req.raw, pending),
        }
      : {}),
    ...(options.viewerReadableProjectSlugs
      ? {
          readableProjectSlugs: () => options.viewerReadableProjectSlugs!(c),
        }
      : {}),
    ...(options.viewerMayAcceptFlowException
      ? {
          mayAcceptFlowException: (projectSlug: string, runId: string) =>
            options.viewerMayAcceptFlowException!(c, projectSlug, runId),
        }
      : {}),
    ...(options.viewerMayCommandChat
      ? {
          mayCommandChat: (threadId: string) =>
            options.viewerMayCommandChat!(c, threadId),
        }
      : {}),
    ...(options.viewerMayPost
      ? { mayPost: (path: string) => options.viewerMayPost!(c, path) }
      : {}),
    isOperator: options.viewerIsOperator?.(c) ?? false,
    ...(options.dueFollowUps
      ? { dueFollowUps: () => options.dueFollowUps?.(c.req.raw) ?? [] }
      : {}),
    mayAnswerOwner: options.viewerMayAnswerOwner?.(c) ?? false,
    mayKeepWaitingTokens: options.viewerMayKeepWaitingTokens?.(c) ?? false,
    ...(options.viewerMayRespondToPeerTask
      ? {
          mayRespondToPeerTask: (
            taskId: string,
            requestType: string | undefined,
          ) =>
            options.viewerMayRespondToPeerTask?.(c, taskId, requestType) ??
            false,
        }
      : {}),
    ...(options.viewerMayChangePullRequestFeedback
      ? {
          mayChangePullRequestFeedback: (conversationId: string) =>
            options.viewerMayChangePullRequestFeedback?.(
              c.req.raw,
              conversationId,
            ) ?? false,
        }
      : {}),
    ...(options.viewerStoppedAutomations
      ? {
          stoppedAutomations: () => options.viewerStoppedAutomations!(c),
        }
      : {}),
    ...(options.viewerTaskQuestions
      ? { taskQuestions: () => options.viewerTaskQuestions!(c) }
      : {}),
    automationsStandStillSince: () =>
      options.viewerAutomationsStandStillSince?.(c),
    ...(options.viewerNotSentMessages
      ? { notSentMessages: () => options.viewerNotSentMessages!(c) }
      : {}),
  });
  app.get('/', async (c) => {
    const [projection, automations] = await Promise.all([
      attention.list(
        options.readAuthorityForRequest?.(c.req.raw),
        viewerFor(c),
      ),
      // The requests must list even when the schedule can't be read.
      options.visibleAutomations?.(c).catch(() => undefined),
    ]);
    return c.json({
      success: true,
      data: {
        ...projection,
        ...(automations
          ? {
              automationsNeedingYou: automationsNeedingPerson(
                automations,
                projection.items,
              ).length,
            }
          : {}),
      },
    });
  });
  app.post('/:id/ack', async (c) => {
    const id = param(c, 'id');
    const acknowledged = await attention.acknowledge(
      id,
      options.readAuthorityForRequest?.(c.req.raw),
      undefined,
      viewerFor(c),
    );
    if (!acknowledged) {
      return c.json(
        { success: false, error: 'Attention item is not acknowledgeable' },
        404,
      );
    }
    return c.json({ success: true });
  });
  app.post('/:id/ack-version', async (c) => {
    const version = c.req.query('version');
    if (!version || !Number.isFinite(Date.parse(version)))
      return c.json(
        { success: false, error: 'An Inbox revision is required' },
        400,
      );
    const saved = await attention.acknowledge(
      param(c, 'id'),
      options.readAuthorityForRequest?.(c.req.raw),
      version,
      viewerFor(c),
    );
    return c.json({ success: true, data: { saved } });
  });
  app.post('/:id/snooze', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { success: false, error: 'Expected JSON body with until' },
        400,
      );
    }
    const until =
      body && typeof body === 'object' && 'until' in body
        ? body.until
        : undefined;
    try {
      const snoozedUntil = await attention.snooze(
        param(c, 'id'),
        until,
        options.readAuthorityForRequest?.(c.req.raw),
        viewerFor(c),
      );
      if (!snoozedUntil)
        return c.json(
          { success: false, error: 'Attention item not found' },
          404,
        );
      return c.json({ success: true, data: { snoozedUntil } });
    } catch (error) {
      if (error instanceof AttentionSnoozeUntilError)
        return c.json({ success: false, error: error.publicMessage }, 400);
      if (error instanceof AttentionSnoozeUnavailableError)
        return c.json(
          { success: false, error: 'Snooze is not available on this Station.' },
          404,
        );
      throw error;
    }
  });
  app.delete('/:id/snooze', async (c) => {
    try {
      await attention.unsnooze(
        param(c, 'id'),
        options.readAuthorityForRequest?.(c.req.raw),
        viewerFor(c),
      );
      return c.json({ success: true });
    } catch (error) {
      if (error instanceof AttentionSnoozeUnavailableError)
        return c.json(
          { success: false, error: 'Snooze is not available on this Station.' },
          404,
        );
      throw error;
    }
  });
  return app;
}
