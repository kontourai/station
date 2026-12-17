/**
 * Workload memory budgets (`/api/system/workload`).
 *
 * - `GET /workload`: the operator view — enforcement state, effective
 *   budgets and where each came from, saved settings, host memory.
 * - `PUT /workload/settings`: save per-engine and total memory budgets.
 * - `GET /workload/session`: the calling agent Session's own scope, for the
 *   `workload_status` station-control tool. The session comes only from the
 *   verified station-control credential the tool forwarded.
 *
 * None of these is mounted with a fabricated answer: absent dependencies
 * answer 404, which older clients already read as "not supported".
 */
import { Hono } from 'hono';
import { z } from 'zod';
import {
  applyWorkloadBudgetSettings,
  inspectSessionWorkload,
  WorkloadSettingsRejectedError,
  workloadBudgetStatus,
} from '../../services/infra/workload-resources.js';
import { errorMessage } from '../schemas/schemas.js';

export interface WorkloadRouteDeps {
  /** Hosted tenants cannot inspect or configure their shared host. */
  hostSettings?: boolean;
  /** The verified station-control caller's session, or null. */
  resolveCallerSession(request: Request): string | null;
}

const settingsSchema = z
  .object({
    memoryMiB: z.number().int().positive().nullable().optional(),
    totalMemoryMiB: z.number().int().positive().nullable().optional(),
  })
  .strict();

export function createWorkloadRoutes(deps: WorkloadRouteDeps) {
  const app = new Hono();

  app.get('/workload/session', async (c) => {
    const sessionId = deps.resolveCallerSession(c.req.raw);
    if (!sessionId)
      return c.json(
        {
          success: false,
          code: 'station_control_caller_required',
          error:
            'This read needs a verified calling session. The station-control connection for this engine does not carry one.',
        },
        403,
      );
    return c.json({
      success: true,
      data: await inspectSessionWorkload(sessionId),
    });
  });

  if (!deps.hostSettings) return app;

  app.get('/workload', (c) =>
    c.json({ success: true, data: workloadBudgetStatus() }),
  );

  app.put('/workload/settings', async (c) => {
    const parsed = settingsSchema.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return c.json(
        {
          success: false,
          error:
            'Send memoryMiB and totalMemoryMiB as whole numbers of MiB, or null for the default.',
        },
        400,
      );
    const settings = {
      ...(parsed.data.memoryMiB != null
        ? { memoryMiB: parsed.data.memoryMiB }
        : {}),
      ...(parsed.data.totalMemoryMiB != null
        ? { totalMemoryMiB: parsed.data.totalMemoryMiB }
        : {}),
    };
    try {
      return c.json({
        success: true,
        data: await applyWorkloadBudgetSettings(settings),
      });
    } catch (error) {
      if (error instanceof WorkloadSettingsRejectedError)
        return c.json(
          { success: false, code: error.code, error: errorMessage(error) },
          400,
        );
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
