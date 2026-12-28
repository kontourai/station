/**
 * Notification Routes — notification management REST API.
 */

import type {
  Notification,
  SurfaceId,
} from '@kontourai/station-contracts/notification';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import { hasPrincipalNotificationAudience } from '@kontourai/station-shared/notification-envelope';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { resolveClientOriginForRequest } from '../../security/runtime-request-security.js';
import {
  type AutomationRunRef,
  NotificationDedupeSourceConflictError,
  NotificationReservedFieldError,
  type NotificationService,
  REST_NOTIFICATION_SOURCE,
} from '../../services/notifications/notification-service.js';
import { notificationMetadataSessionId } from '../../services/notifications/notification-session.js';
import { SOMEBODY_ELSES_PART_CODE } from '../../services/orchestration/somebody-elses-part.js';
import { CLIENT_SESSION_ID_PATTERN } from '../../services/ssh/client-connection-presence.js';
import { notificationOps } from '../../telemetry/metrics.js';
import { errorMessage } from '../../utils/error-message.js';
import {
  getBody,
  notificationCreateSchema,
  notificationSnoozeSchema,
  param,
  validate,
} from '../schemas/schemas.js';

export function createNotificationRoutes(
  notificationService: NotificationService,
  options: {
    /** Runtime composition mints this from immutable request ingress. */
    readAuthorityForRequest?: (request: Request) => SessionReadAuthority;
    /** Shared orchestration predicate for session-derived notification rows. */
    canReadSession?: (
      sessionId: string,
      authority: SessionReadAuthority,
    ) => boolean;
    /** Which automation runs this request's person may open now. */
    automationRunReader?: (
      c: Context,
    ) => Promise<(run: AutomationRunRef) => boolean>;
    /**
     * #2584: whether the request declares itself a station-control agent
     * tool call (`isAgentOriginatedRequest`). Such a request may not create
     * a notification here; agents use `notify_user`.
     */
    isAgentOriginatedRequest?: (request: Request) => boolean;
    /**
     * #3276: a Project member may read a live approval but cannot answer,
     * dismiss or reschedule it on the operator's behalf.
     */
    approvalAnswerGuard?: (c: Context) => Promise<
      | {
          withholds(notification: Notification): boolean;
          refusal(): Response;
        }
      | undefined
    >;
  } = {},
) {
  const app = new Hono();

  const canReadNotification = (
    notification: Notification,
    request: Request,
  ): boolean => {
    if (hasPrincipalNotificationAudience(notification)) return false;
    const sessionId = notificationMetadataSessionId(notification);
    // Existing personal-only constructors omit both hooks.  A partial hosted
    // composition, on the other hand, cannot make a session row public.
    if (!options.readAuthorityForRequest && !options.canReadSession)
      return true;
    const authority = options.readAuthorityForRequest?.(request);
    if (!authority) return false;
    // Notifications are persisted outside the session store. An unbound row
    // (notably scheduler/API notification sources) is not generic in hosted
    // mode: it is unreadable and mutation-proof until it has durable tenant
    // authority.
    if (!sessionId) return !isHostedSessionReadAuthority(authority);
    if (
      isHostedSessionReadAuthority(authority) &&
      !authority.tenantExecutionContext
    )
      return false;
    return options.canReadSession?.(sessionId, authority) === true;
  };

  const readableNotification = async (id: string, request: Request) => {
    const notification = await notificationService.get(id);
    return notification && canReadNotification(notification, request)
      ? notification
      : undefined;
  };

  // List notifications (with optional status/category filters)
  app.get('/', async (c) => {
    const status = c.req.queries('status');
    const category = c.req.queries('category');
    const filters = {
      status: status?.length ? status : undefined,
      category: category?.length ? category : undefined,
    };
    const rows =
      c.req.query('inbox') === '1'
        ? await notificationService.listInbox(
            filters,
            options.automationRunReader &&
              (() => options.automationRunReader!(c)),
          )
        : await notificationService.list(filters);
    const data = rows.filter((row) => canReadNotification(row, c.req.raw));
    return c.json({ success: true, data });
  });

  // Schedule a new notification
  // #2584: before body validation and the source/reserved-field refusals, so
  // an agent is pointed at the tool whatever it sent. The declaration may
  // only restrict: its absence proves nothing (see `isAgentOriginatedRequest`),
  // so this closes the documented path, not every path an agent with a shell
  // could take.
  const refuseAgentOriginated: MiddlewareHandler = async (c, next) => {
    if (options.isAgentOriginatedRequest?.(c.req.raw)) {
      return c.json(
        {
          success: false,
          error:
            'Agents cannot create notifications here. Use the station-control notify_user tool.',
          code: 'agent_notification_requires_tool',
        },
        403,
      );
    }
    await next();
  };

  app.post(
    '/',
    refuseAgentOriginated,
    validate(notificationCreateSchema),
    async (c) => {
      const body = getBody(c);
      const provisional = {
        ...body,
        id: '',
        source: REST_NOTIFICATION_SOURCE,
      } as Notification;
      if (!canReadNotification(provisional, c.req.raw)) {
        return c.json({ success: false, error: 'Notification not found' }, 404);
      }
      // #2597: a request cannot choose its source — a caller-chosen source
      // relabels (and via a shared tag rewrites) another producer's record.
      // Every REST record is `api`. The shipped SDK labels its requests
      // `sdk`; that label is accepted and recorded as `api`. Anything else is
      // refused rather than silently relabelled.
      if (
        body.source !== undefined &&
        body.source !== REST_NOTIFICATION_SOURCE &&
        body.source !== 'sdk'
      ) {
        return c.json(
          {
            success: false,
            error: 'Notification source is set by the server for API requests',
          },
          400,
        );
      }
      let notification: Notification;
      try {
        // Hosted: namespace REST dedupe tags by the caller's tenant, so one
        // tenant's request can never update another tenant's record.
        const authority = options.readAuthorityForRequest?.(c.req.raw);
        const tenantId =
          authority && isHostedSessionReadAuthority(authority)
            ? authority.tenantExecutionContext?.tenantId
            : undefined;
        notification = await notificationService.scheduleFromRequest(
          body,
          tenantId === undefined ? {} : { tenantId },
        );
      } catch (error) {
        // Envelopes, `agent:` dedupe tags and `agent-*` categories belong to
        // the trusted enveloped path (#2583), and the card mark to its two
        // writers (#2589); a request body cannot claim them.
        if (error instanceof NotificationDedupeSourceConflictError) {
          return c.json(
            {
              success: false,
              error: 'Notification dedupe tag belongs to another source',
            },
            409,
          );
        }
        if (error instanceof NotificationReservedFieldError) {
          return c.json(
            {
              success: false,
              error:
                'Envelopes, metadata.dedupeTag, metadata.onActivityCard, agent: dedupe tags and agent-* categories are reserved',
            },
            400,
          );
        }
        throw error;
      }
      notificationOps.add(1, { op: 'schedule' });
      return c.json({ success: true, data: notification }, 201);
    },
  );

  // Clear ordinary/resolved activity while preserving active approvals.
  app.delete('/activity', async (c) => {
    const result = await notificationService.clearActivityWithOutcome(
      (notification) => canReadNotification(notification, c.req.raw),
    );
    if (result.outcome === 'action-dispatching') {
      return c.json(
        { success: false, error: 'Notification action is in progress' },
        409,
      );
    }
    return c.json({
      success: true,
      data: { clearedCount: result.clearedCount },
    });
  });

  app.delete('/activity/:id', async (c) => {
    const revision = Number(c.req.query('revision'));
    if (!Number.isSafeInteger(revision) || revision < 1)
      return c.json(
        { success: false, error: 'An Inbox revision is required' },
        400,
      );
    const saved = await notificationService.completeInboxUpdate(
      param(c, 'id'),
      revision,
      (row) => canReadNotification(row, c.req.raw),
    );
    return c.json({ success: true, data: { saved } });
  });

  // Dismiss a notification
  app.delete('/:id', async (c) => {
    const notification = await readableNotification(param(c, 'id'), c.req.raw);
    if (!notification) {
      return c.json({ success: false, error: 'Notification not found' }, 404);
    }
    // Dismissing a live approval declines it.
    const guard = await options.approvalAnswerGuard?.(c);
    if (guard?.withholds(notification)) return guard.refusal();
    const result = await notificationService.dismiss(
      param(c, 'id'),
      resolveClientOriginForRequest(c.req.raw),
    );
    if (result === 'not-found') {
      return c.json({ success: false, error: 'Notification not found' }, 404);
    }
    if (result === 'action-dispatching') {
      return c.json(
        { success: false, error: 'Notification action is in progress' },
        409,
      );
    }
    return c.json({ success: true });
  });

  // Execute a notification action
  app.post('/:id/action/:actionId', async (c) => {
    const notification = await readableNotification(param(c, 'id'), c.req.raw);
    if (!notification) {
      return c.json({ success: false, error: 'Notification not found' }, 404);
    }
    const guard = await options.approvalAnswerGuard?.(c);
    if (guard?.withholds(notification)) return guard.refusal();
    let result: Awaited<ReturnType<NotificationService['action']>>;
    try {
      result = await notificationService.action(
        param(c, 'id'),
        param(c, 'actionId'),
        resolveClientOriginForRequest(c.req.raw),
      );
    } catch (error) {
      if ((error as { code?: unknown })?.code !== SOMEBODY_ELSES_PART_CODE)
        throw error;
      // The card stays, and can still be declined.
      return c.json(
        {
          success: false,
          code: SOMEBODY_ELSES_PART_CODE,
          error: errorMessage(error),
        },
        403,
      );
    }
    if (result === 'not-found') {
      return c.json({ success: false, error: 'Notification not found' }, 404);
    }
    if (result !== 'actioned') {
      return c.json(
        { success: false, error: 'Notification action is unavailable' },
        409,
      );
    }
    notificationOps.add(1, { op: 'action' });
    return c.json({ success: true });
  });

  // Record that this surface read an enveloped notification (#2587).
  //
  // The surface id is derived here, never taken from the body: a paired
  // device is `device:<id>` from its verified credential, and any other
  // caller is `local:<client session>` from the per-document
  // `X-Station-Client-Session` header. A caller with neither cannot name a
  // surface, so it is refused rather than recorded under an invented one.
  app.post('/:id/read', async (c) => {
    if (!(await readableNotification(param(c, 'id'), c.req.raw))) {
      return c.json({ success: false, error: 'Notification not found' }, 404);
    }
    const surfaceId = readerSurfaceId(c.req.raw);
    if (!surfaceId) {
      return c.json(
        { success: false, error: 'A client session is required' },
        400,
      );
    }
    const outcome = await notificationService.markRead(
      param(c, 'id'),
      surfaceId,
    );
    if (outcome === 'not-found') {
      return c.json({ success: false, error: 'Notification not found' }, 404);
    }
    return c.json({ success: true, data: { outcome } });
  });

  // Snooze a notification
  app.post('/:id/snooze', validate(notificationSnoozeSchema), async (c) => {
    const guard = await options.approvalAnswerGuard?.(c);
    const { until } = getBody(c);
    const result = await notificationService.snooze(
      param(c, 'id'),
      until,
      (row) => {
        if (!canReadNotification(row, c.req.raw)) return 'not-found';
        return guard?.withholds(row) ? 'withheld' : undefined;
      },
    );
    if (result === 'not-found') {
      return c.json({ success: false, error: 'Notification not found' }, 404);
    }
    if (result === 'withheld' && guard) return guard.refusal();
    if (result === 'invalid-until')
      return c.json(
        {
          success: false,
          error: 'Choose a future UTC time including milliseconds.',
        },
        400,
      );
    if (result !== 'snoozed')
      return c.json(
        {
          success: false,
          error: 'This notification can no longer be snoozed.',
        },
        409,
      );
    return c.json({ success: true });
  });

  // Clear all notifications (legacy/public clear-all contract).
  app.delete('/', async (c) => {
    // A member's bulk clear keeps live approvals: clearing one declines it.
    const guard = await options.approvalAnswerGuard?.(c);
    const result = await notificationService.clearAll(
      (notification) =>
        canReadNotification(notification, c.req.raw) &&
        !guard?.withholds(notification),
    );
    if (result.outcome === 'action-dispatching') {
      return c.json(
        { success: false, error: 'Notification action is in progress' },
        409,
      );
    }
    return c.json({ success: true });
  });

  // List registered notification providers
  app.get('/providers', (c) => {
    return c.json({ success: true, data: notificationService.listProviders() });
  });

  return app;
}

export function readerSurfaceId(request: Request): SurfaceId | undefined {
  const origin = resolveClientOriginForRequest(request);
  if (origin.actor.kind === 'device') return `device:${origin.actor.deviceId}`;
  const clientSession = request.headers.get('x-station-client-session');
  return clientSession && CLIENT_SESSION_ID_PATTERN.test(clientSession)
    ? `local:${clientSession.toLowerCase()}`
    : undefined;
}
