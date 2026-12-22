import {
  isComputerPid,
  isComputerWindowId,
} from '@kontourai/station-contracts/computer-access';
import { Hono } from 'hono';
import { readBoundedRequestBody } from '../security/bounded-request-body.js';
import type { ComputerAccessService } from '../services/computer/computer-access-service.js';
import { ComputerAccessError } from '../services/computer/computer-window-driver.js';
import { isNonPersonCaller } from './plugins/plugin-person-approval.js';

export interface ComputerAccessRoutesDeps {
  service: ComputerAccessService;
  /** The Station operator's credential (not a Project admin, not a guest). */
  authorizeOperator(request: Request): Promise<boolean>;
  isRequestPrincipalCurrent(request: Request): boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * `/api/computer-access/*`: the operator's own controls. Every route,
 * reads included, admits only the operator in person: window titles and
 * pending requests describe the operator's desktop, and an Agent must never
 * approve its own access (Station's agent callers resolve as the operator,
 * so they are refused by caller class).
 */
export function createComputerAccessRoutes(deps: ComputerAccessRoutesDeps) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const request = c.req.raw;
    if (isNonPersonCaller(request))
      return c.json({ ok: false, code: 'person-approval-required' }, 403);
    if (
      !deps.isRequestPrincipalCurrent(request) ||
      !(await deps.authorizeOperator(request))
    )
      return c.json({ ok: false, code: 'operator-only' }, 403);
    await next();
  });
  app.onError((error, c) =>
    error instanceof ComputerAccessError
      ? c.json(
          {
            ok: false,
            code: error.code,
            ...(error.detail ? { message: error.detail } : {}),
          },
          409,
        )
      : c.json({ ok: false, code: 'driver-failed' }, 500),
  );

  const readJson = async (request: Request) => {
    const read = await readBoundedRequestBody(request, 4096);
    if (read.status !== 'ok') return null;
    try {
      const value: unknown = JSON.parse(read.body || '{}');
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const invalid = { ok: false, code: 'invalid-request' } as const;

  app.get('/status', async (c) =>
    c.json({
      ok: true,
      status: await deps.service.status(c.req.query('recheck') === '1'),
    }),
  );
  app.post('/settings', async (c) => {
    const body = await readJson(c.req.raw);
    if (
      !body ||
      Object.keys(body).some((key) => key !== 'enabled') ||
      typeof body.enabled !== 'boolean'
    )
      return c.json(invalid, 400);
    await deps.service.setEnabled(body.enabled);
    return c.json({ ok: true, status: await deps.service.status(true) });
  });
  app.get('/windows', async (c) =>
    c.json({ ok: true, windows: await deps.service.listWindows() }),
  );
  app.post('/requests/:id/approve', async (c) => {
    const id = c.req.param('id');
    const body = await readJson(c.req.raw);
    if (
      !UUID.test(id) ||
      !body ||
      Object.keys(body).some(
        (key) => !['pid', 'windowId', 'control'].includes(key),
      ) ||
      !isComputerPid(body.pid) ||
      !isComputerWindowId(body.windowId) ||
      typeof body.control !== 'boolean'
    )
      return c.json(invalid, 400);
    const binding = await deps.service.approve(id, {
      pid: body.pid,
      windowId: body.windowId,
      control: body.control,
    });
    return c.json({ ok: true, binding });
  });
  app.post('/requests/:id/decline', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return c.json(invalid, 400);
    return c.json({ ok: deps.service.decline(id) });
  });
  app.post('/bindings/:id/revoke', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return c.json(invalid, 400);
    return c.json({ ok: await deps.service.revoke(id) });
  });
  return app;
}
