/**
 * REST side of `watch_pull_request` and `watch_workflow_run`, mounted under
 * `/api/orchestration`.
 *
 * Strictly bound to Station's internal station-control principal and the
 * VERIFIED calling Session's own conversation (never taken from request
 * arguments). Registers a durable event-driven watch in
 * {@link ReactiveWatchService} so the calling agent sleeps at 0 tokens and
 * wakes on matching Telltale / webhook events without polling.
 */

import { REACTIVE_PR_WATCH_UNTIL } from '@kontourai/station-contracts/pull-request-watch';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import {
  GITHUB_AUTOMATION_TASKS_REFUSAL,
  githubAutomationTasksEnabled,
} from '../../runtime/automation-actions-runtime.js';
import type { StationControlDispatchScope } from '../../runtime/mcp/station-control-dispatch-scope.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  GITHUB_AUTOMATION_OBSERVATIONS_REFUSAL,
  githubAutomationObservationsEnabled,
} from '../../services/automation/github-poll.js';
import type { ReactiveWatchService } from '../../services/automation/reactive-watch-service.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { isOperatorOwner } from '../../services/identity/operator-owner.js';
import {
  operatorRoleRefusal,
  stationControlRefusal,
  stationControlRefusalBody,
} from '../../tools/station-control-policy.js';
import { refuseOutOfScopeDispatch } from './dispatch-scope.js';

const MAX_BODY_BYTES = 4 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' };
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const HEAD_SHA_PATTERN = /^[0-9a-f]{40}$/;

const watchPullRequestSchema = z
  .object({
    repository: z.string().regex(REPOSITORY_PATTERN),
    pullRequestNumber: z.number().int().positive(),
    until: z.enum(REACTIVE_PR_WATCH_UNTIL).optional(),
    headSha: z.string().regex(HEAD_SHA_PATTERN).optional(),
  })
  .strict();

const watchWorkflowRunSchema = z
  .object({
    repository: z.string().regex(REPOSITORY_PATTERN),
    workflowPath: z.string().min(1).max(256).optional(),
    runId: z
      .string()
      .regex(/^[1-9]\d{0,15}$/)
      .optional(),
    headBranch: z.string().min(1).max(256).optional(),
    headSha: z.string().regex(HEAD_SHA_PATTERN).optional(),
    conclusions: z.array(z.string().min(1).max(64)).min(1).max(16).optional(),
    oneShot: z.boolean().optional(),
  })
  .strict();

export interface ReactiveWatchRoutesDeps {
  isInternalRequest(request: Request): boolean;
  scope: StationControlDispatchScope | undefined;
  watches: ReactiveWatchService | undefined;
  /** The default-off `githubAutomationTasks` setting, read live. */
  preview?: FeaturePreviewSelector | undefined;
  /**
   * The default-off `githubAutomationObservations` setting, read live. Wakes
   * arrive only as signed deliveries, which it gates, so a watch set while it
   * is off could never wake.
   */
  observations?: FeaturePreviewSelector | undefined;
}

async function readJsonBody(request: Request): Promise<unknown> {
  const read = await readBoundedRequestBody(request, MAX_BODY_BYTES);
  if (read.status !== 'ok') return undefined;
  try {
    return JSON.parse(read.body);
  } catch {
    return undefined;
  }
}

export function createReactiveWatchRoutes(deps: ReactiveWatchRoutesDeps) {
  const app = new Hono();

  const authorizeCaller = (c: Context) => {
    if (!deps.isInternalRequest(c.req.raw)) {
      return c.json({ error: { code: 'not_found' } }, 404, NO_STORE);
    }
    const authority = stationControlRequestAuthority(c.req.raw);
    if (authority?.kind !== 'caller' || !authority.caller.principal?.id) {
      return c.json(
        stationControlRefusalBody(
          stationControlRefusal('station_control_caller_required'),
        ),
        403,
        NO_STORE,
      );
    }
    // Station asks GitHub with its owner's sign-in, about any repository. So
    // only a chat that acts for the owner may wait, and not for a turn sent
    // from a device with limited access. Decided here and not as the tools'
    // role in the policy table: there the operator role also needs a bound
    // caller, which would take them from the owner's own Codex chats.
    const principal = authority.caller.principal;
    if (!principal.elevationEligible || !isOperatorOwner(principal.id)) {
      return c.json(
        stationControlRefusalBody(
          operatorRoleRefusal(principal, isOperatorOwner),
        ),
        403,
        NO_STORE,
      );
    }
    const sessionId = authority.caller.sessionId;
    const refused = refuseOutOfScopeDispatch(c, deps.scope, () => ({
      kind: 'thread',
      threadId: sessionId,
      remote: false,
    }));
    if (refused) return refused;
    if (deps.preview && !githubAutomationTasksEnabled(deps.preview)) {
      return c.json(GITHUB_AUTOMATION_TASKS_REFUSAL, 404, NO_STORE);
    }
    if (
      deps.observations &&
      !githubAutomationObservationsEnabled(deps.observations)
    ) {
      return c.json(GITHUB_AUTOMATION_OBSERVATIONS_REFUSAL, 404, NO_STORE);
    }
    if (!deps.watches) {
      return c.json(
        {
          success: false,
          code: 'reactive_watches_unavailable',
          error: 'Reactive watches are unavailable on this Station.',
        },
        503,
        NO_STORE,
      );
    }
    return {
      sessionId,
      conversationId: authority.caller.conversationId ?? sessionId,
      ownerUserId: authority.caller.principal.id,
      watches: deps.watches,
    };
  };

  app.post('/station-control/watch-pull-request', async (c) => {
    const caller = authorizeCaller(c);
    if (caller instanceof Response) return caller;
    const parsed = watchPullRequestSchema.safeParse(
      await readJsonBody(c.req.raw),
    );
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error:
            'watch_pull_request requires repository ("owner/repo") and pullRequestNumber (positive integer); until and headSha are optional.',
        },
        400,
        NO_STORE,
      );
    }
    const result = caller.watches.registerPullRequestWatch({
      sessionId: caller.sessionId,
      conversationId: caller.conversationId,
      ownerUserId: caller.ownerUserId,
      ...parsed.data,
    });
    if (result.status === 'capacity') {
      return c.json(
        { success: false, code: 'watch_capacity_reached', error: result.error },
        409,
        NO_STORE,
      );
    }
    return c.json({ success: true, data: result }, 200, NO_STORE);
  });

  app.post('/station-control/watch-workflow-run', async (c) => {
    const caller = authorizeCaller(c);
    if (caller instanceof Response) return caller;
    const parsed = watchWorkflowRunSchema.safeParse(
      await readJsonBody(c.req.raw),
    );
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error:
            'watch_workflow_run requires repository ("owner/repo"); workflowPath, runId, headBranch, headSha, conclusions and oneShot are optional.',
        },
        400,
        NO_STORE,
      );
    }
    const result = caller.watches.registerWorkflowRunWatch({
      sessionId: caller.sessionId,
      conversationId: caller.conversationId,
      ownerUserId: caller.ownerUserId,
      ...parsed.data,
    });
    if (result.status === 'capacity') {
      return c.json(
        { success: false, code: 'watch_capacity_reached', error: result.error },
        409,
        NO_STORE,
      );
    }
    return c.json({ success: true, data: result }, 200, NO_STORE);
  });

  return app;
}
