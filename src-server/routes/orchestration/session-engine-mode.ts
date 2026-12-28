import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { isNarrowedDeviceRequest } from '../../security/narrowed-operator-device.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { isNonPersonCaller } from '../plugins/plugin-person-approval.js';
import { refuseUngrantedFullAccess } from './approval-authority.js';

const input = z.object({ modeId: z.string().min(1).max(512) }).strict();

export function createSessionEngineModeRoutes(deps: {
  orchestration: Pick<
    OrchestrationService,
    'canUserMutateSession' | 'setLiveEngineMode'
  >;
  authority(request: Request): SessionReadAuthority;
  current(request: Request): boolean;
}) {
  const app = new Hono();
  const unavailable = (c: Context) =>
    c.json(
      {
        success: false,
        error: 'Engine mode unavailable',
        code: 'session-unavailable',
      },
      404,
    );

  app.post('/sessions/:threadId/engine-mode', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const request = c.req.raw;
    const id = c.req.param('threadId');
    if (
      !id ||
      id.length > 512 ||
      !deps.current(request) ||
      stationControlRequestAuthority(request) !== undefined ||
      getRuntimeAuthenticatedRequestPrincipal(request)?.kind !== 'credential' ||
      isNonPersonCaller(request)
    )
      return unavailable(c);
    const authority = deps.authority(request);
    const current = () =>
      deps.current(request) &&
      deps.orchestration.canUserMutateSession(
        id,
        authority.userId,
        authority.tenantExecutionContext,
        isNarrowedDeviceRequest(request),
      );
    if (!current()) return unavailable(c);

    const read = await readBoundedRequestBody(request, 4096);
    if (read.status === 'too-large')
      return c.json(
        { success: false, error: 'Engine mode request too large' },
        413,
      );
    let parsed: ReturnType<typeof input.safeParse> | undefined;
    if (read.status === 'ok') {
      try {
        parsed = input.safeParse(JSON.parse(read.body));
      } catch {
        return c.json({ success: false, error: 'Invalid engine mode' }, 400);
      }
    }
    if (!parsed?.success)
      return c.json({ success: false, error: 'Invalid engine mode' }, 400);
    if (!current()) return unavailable(c);
    const data = await deps.orchestration.setLiveEngineMode(
      id,
      parsed.data.modeId,
      {
        current,
        mayGrantFullAccess: () => !refuseUngrantedFullAccess(c, ['never']),
      },
    );
    return c.json({
      success: true,
      data: current() ? data : { state: 'indeterminate' },
    });
  });
  return app;
}
