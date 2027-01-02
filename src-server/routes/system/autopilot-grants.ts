import { AUTOPILOT_PREVIEW_ID } from '@kontourai/station-contracts/autopilot';
import { Hono } from 'hono';
import {
  AutopilotAuditWriteError,
  type AutopilotGrantStore,
  autopilotGrantSettingsSchema,
} from '../../security/autopilot-grants.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import {
  COMMAND_NOT_GRANTED_CODE,
  isOperatorInPersonNotAgent,
} from '../../security/coding-authority.js';
import {
  ManagedApprovalCeilingRefusedError,
  managedApprovalCeilingRefusalBody,
  managedCeilingRefuses,
} from '../../security/managed-approval-ceiling.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  type GrantMakerPorts,
  grantMakerView,
  recordGrantMaker,
} from './grant-makers.js';

class AutopilotGrantWriteRefused extends Error {}

const operatorRefusal = {
  success: false as const,
  code: COMMAND_NOT_GRANTED_CODE,
  error: 'Autopilot mode settings require the operator.',
};

/**
 * Operator-only routes for bounded Autopilot grants (`/config/autopilot-grants`).
 *
 * Retained maintenance policy (`docs/guides/feature-previews.md`):
 * - `POST /` (creating a new grant) requires the `autopilot-mode` Feature
 *   Preview to be enabled AND managed policy to permit `never`.
 * - `GET /`, `GET /sessions/:id`, `DELETE /:id`, and `DELETE /` remain
 *   available to the operator even after the preview is turned off so active
 *   grants can always be inspected and revoked.
 */
export function createAutopilotGrantRoutes(
  store: AutopilotGrantStore,
  preview: FeaturePreviewSelector,
  isRequestPrincipalCurrent: (request: Request) => boolean,
  ownerPrincipalId: string,
  postureOf?: (sessionId: string) => unknown,
  makers?: GrantMakerPorts,
) {
  const app = new Hono();

  function assertOperator(request: Request) {
    if (
      !isOperatorInPersonNotAgent(request) ||
      !isRequestPrincipalCurrent(request)
    ) {
      throw new AutopilotGrantWriteRefused();
    }
  }

  function assertCreateAllowed(request: Request) {
    requireFeaturePreview(preview, AUTOPILOT_PREVIEW_ID, 'Autopilot mode');
    assertOperator(request);
  }

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    assertOperator(c.req.raw);
    await next();
  });

  app.onError((error, c) => {
    if (error instanceof FeaturePreviewDisabledError) {
      return c.json(error.refusal, 404);
    }
    if (error instanceof AutopilotGrantWriteRefused) {
      return c.json(operatorRefusal, 403);
    }
    if (error instanceof ManagedApprovalCeilingRefusedError) {
      return c.json(managedApprovalCeilingRefusalBody(), 403);
    }
    if (error instanceof AutopilotAuditWriteError) {
      return c.json(
        {
          success: false,
          error:
            'Autopilot audit log could not be written. Grant change was refused.',
        },
        503,
      );
    }
    throw error;
  });

  app.get('/', (c) => {
    const grants = store.readActive();
    if (!grants) {
      return c.json(
        {
          success: false,
          error:
            'Autopilot grants could not be read. Autopilot mode is disabled.',
        },
        503,
      );
    }
    return c.json({
      success: true,
      managedBlocked: managedCeilingRefuses('never'),
      ignoredEntries: store.ignoredEntries(),
      data: grants.map((grant) => ({
        ...grant,
        ...grantMakerView(makers, grant.id),
      })),
    });
  });

  app.get('/sessions/:id', (c) =>
    c.json({
      success: true,
      managedBlocked: managedCeilingRefuses('never'),
      data: postureOf?.(c.req.param('id')) ?? { active: false },
    }),
  );

  app.post('/', async (c) => {
    assertCreateAllowed(c.req.raw);
    if (managedCeilingRefuses('never')) {
      return c.json(managedApprovalCeilingRefusalBody(), 403);
    }
    const body = await readBoundedRequestBody(c.req.raw, 16 * 1024);
    if (body.status === 'too-large') {
      return c.json(
        { success: false, error: 'Autopilot grant settings are too large.' },
        413,
      );
    }
    let input: unknown;
    if (body.status === 'ok') {
      try {
        input = JSON.parse(body.body);
      } catch {
        return c.json({ success: false, error: 'Invalid JSON.' }, 400);
      }
    }
    const settings = autopilotGrantSettingsSchema.safeParse(input);
    if (!settings.success) {
      return c.json(
        { success: false, error: 'Invalid autopilot grant settings.' },
        400,
      );
    }
    const data = await store.create(settings.data, ownerPrincipalId, () =>
      assertCreateAllowed(c.req.raw),
    );
    recordGrantMaker(makers, c.req.raw, data.id);
    return c.json({ success: true, data }, 201);
  });

  app.delete('/:id', async (c) => {
    const revoked = await store.revoke(c.req.param('id'), () =>
      assertOperator(c.req.raw),
    );
    if (!revoked) {
      return c.json(
        { success: false, error: 'Autopilot grant not found.' },
        404,
      );
    }
    return c.json({ success: true, data: { revoked } });
  });

  app.delete('/', async (c) => {
    const revokedCount = await store.revokeAll(() => assertOperator(c.req.raw));
    return c.json({ success: true, data: { revokedCount } });
  });

  return app;
}
