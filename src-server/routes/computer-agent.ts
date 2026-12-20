import {
  COMPUTER_ACCESS_SETTINGS_PATH,
  COMPUTER_REASON_MAX_CHARS,
  type ComputerAgentAction,
  parseComputerAgentAction,
} from '@kontourai/station-contracts/computer-access';
import { Hono } from 'hono';
import { readBoundedRequestBody } from '../security/bounded-request-body.js';
import type {
  ComputerAccessService,
  ComputerAgentAuthority,
} from '../services/computer/computer-access-service.js';
import { ComputerAccessError } from '../services/computer/computer-window-driver.js';
import { browserAgentCallerRefusal } from '../tools/station-control-browser-tools.js';
import type { StationControlCaller } from '../tools/station-control-shared.js';

export interface ComputerAgentRoutesDeps {
  service: ComputerAccessService;
  isInternalRequest(request: Request): boolean;
  resolveCaller(request: Request): StationControlCaller | null;
  /** Computer access belongs to the operator; only their own sessions use it. */
  isOperatorPrincipal(principalId: string): boolean;
  /**
   * Whether the session started with a restricted network (#4769). Driving
   * a desktop window acts outside any sandbox, so such a session is refused.
   * A throw refuses.
   */
  networkRestrictedSession?: (sessionId: string) => boolean;
}

const MAX_ACTIONS = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Decision =
  | { ok: true; authority: ComputerAgentAuthority }
  | { ok: false; code: string; message?: string; settingsPath?: string };

/** Re-derive the verified caller; tool arguments never carry identity. */
export function authorizeComputerAgentCaller(
  deps: ComputerAgentRoutesDeps,
  request: Request,
): Decision {
  const caller = deps.resolveCaller(request);
  const refusal = browserAgentCallerRefusal(caller);
  if (refusal || !caller)
    return { ok: false, code: refusal?.code ?? 'caller-required' };
  if (!deps.isOperatorPrincipal(caller.principal!.id))
    return {
      ok: false,
      code: 'operator-only',
      message:
        'Computer access is only for sessions the Station operator started.',
    };
  if (!deps.service.enabled())
    return {
      ok: false,
      code: 'computer-access-disabled',
      message:
        'Ask the Station operator to turn on Computer access in Settings.',
      settingsPath: COMPUTER_ACCESS_SETTINGS_PATH,
    };
  let restricted = !!deps.networkRestrictedSession;
  try {
    restricted = deps.networkRestrictedSession?.(caller.sessionId) ?? false;
  } catch {
    restricted = true;
  }
  if (restricted) return { ok: false, code: 'computer-network-restricted' };
  return {
    ok: true,
    authority: Object.freeze({
      principalId: caller.principal!.id,
      sessionId: caller.sessionId,
      projectId: caller.localProjectId!,
      conversationId: caller.conversationId ?? caller.sessionId,
      ...(caller.projectSlug ? { projectSlug: caller.projectSlug } : {}),
    }),
  };
}

/**
 * `/api/computer-agent/:operation`: the station-control computer tools'
 * REST side. Only Station's own internal requests reach it, carrying a
 * bound, verified caller; every call re-derives that caller and re-checks
 * it again before a screenshot is returned or each action is sent.
 */
export function createComputerAgentRoutes(deps: ComputerAgentRoutesDeps) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!deps.isInternalRequest(c.req.raw))
      return c.json({ error: { code: 'not_found' } }, 404);
    await next();
  });
  app.onError((error, c) => {
    const completed =
      error instanceof ComputerAccessError ? error.completed : undefined;
    return c.json({
      ok: false,
      code: error instanceof ComputerAccessError ? error.code : 'driver-failed',
      ...(error instanceof ComputerAccessError && error.message !== error.code
        ? { message: error.message }
        : {}),
      ...(typeof completed === 'number' ? { completed } : {}),
    });
  });
  app.post('/:operation', async (c) => {
    const decided = authorizeComputerAgentCaller(deps, c.req.raw);
    if (!decided.ok) return c.json(decided);
    const authority = decided.authority;
    const read = await readBoundedRequestBody(c.req.raw, 32 * 1024);
    let body: Record<string, unknown>;
    try {
      const value: unknown =
        read.status === 'ok' ? JSON.parse(read.body || '{}') : null;
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error();
      body = value as Record<string, unknown>;
    } catch {
      return c.json({ ok: false, code: 'invalid-request' });
    }
    const recheck = async () => {
      const fresh = authorizeComputerAgentCaller(deps, c.req.raw);
      return (
        fresh.ok &&
        fresh.authority.principalId === authority.principalId &&
        fresh.authority.sessionId === authority.sessionId &&
        fresh.authority.projectId === authority.projectId &&
        fresh.authority.conversationId === authority.conversationId
      );
    };
    const operation = c.req.param('operation');
    if (operation === 'status')
      return c.json({ ok: true, ...deps.service.agentStatus(authority) });
    if (operation === 'request') {
      if (
        Object.keys(body).some(
          (key) => key !== 'control' && key !== 'reason',
        ) ||
        (body.control !== undefined && typeof body.control !== 'boolean') ||
        (body.reason !== undefined &&
          (typeof body.reason !== 'string' ||
            body.reason.length > COMPUTER_REASON_MAX_CHARS))
      )
        return c.json({ ok: false, code: 'invalid-request' });
      const result = await deps.service.request(authority, {
        wantsControl: body.control === true,
        ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
      });
      return c.json({
        ok: true,
        ...result,
        ...(result.state === 'pending'
          ? {
              message:
                'Waiting for the operator to choose a window and approve in Settings › Advanced › Computer access. Check again with computer_status.',
              settingsPath: COMPUTER_ACCESS_SETTINGS_PATH,
            }
          : {}),
      });
    }
    const bindingId = body.bindingId;
    if (typeof bindingId !== 'string' || !UUID.test(bindingId))
      return c.json({ ok: false, code: 'invalid-request' });
    if (operation === 'screenshot') {
      if (
        Object.keys(body).some(
          (key) => key !== 'bindingId' && key !== 'includeTree',
        ) ||
        (body.includeTree !== undefined &&
          typeof body.includeTree !== 'boolean')
      )
        return c.json({ ok: false, code: 'invalid-request' });
      const { binding, capture } = await deps.service.screenshot(
        authority,
        bindingId,
        recheck,
      );
      return c.json({
        ok: true,
        bindingId: binding.bindingId,
        window: { title: binding.window.title, app: binding.window.app },
        rights: binding.rights,
        width: capture.width,
        height: capture.height,
        ...(body.includeTree === true ? { tree: capture.tree } : {}),
        screenshot: {
          data: capture.image.toString('base64'),
          mimeType: capture.mimeType,
        },
      });
    }
    if (operation === 'act') {
      if (
        Object.keys(body).some(
          (key) => key !== 'bindingId' && key !== 'actions',
        ) ||
        !Array.isArray(body.actions) ||
        body.actions.length === 0 ||
        body.actions.length > MAX_ACTIONS
      )
        return c.json({ ok: false, code: 'invalid-request' });
      const actions: ComputerAgentAction[] = [];
      for (const raw of body.actions) {
        const action = parseComputerAgentAction(raw);
        // One bad action refuses the whole batch before anything is sent.
        if (!action) return c.json({ ok: false, code: 'invalid-request' });
        actions.push(action);
      }
      const result = await deps.service.act(
        authority,
        bindingId,
        actions,
        recheck,
      );
      // Only a driver-confirmed effect is reported as success. Anything else
      // was sent but is unproven: the Agent must look, never resend blindly.
      const confirmed = result.outcomes.every(
        (outcome) => outcome.effect === 'confirmed',
      );
      return c.json(
        confirmed
          ? { ok: true, ...result }
          : {
              ok: false,
              code: 'outcome-unverified',
              ...result,
              message:
                'Sent, but the effect is not confirmed. Do not repeat it; take a screenshot to check.',
            },
      );
    }
    return c.json({ ok: false, code: 'invalid-request' }, 404);
  });
  return app;
}
