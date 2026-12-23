/**
 * Read-only developer diagnostics for the product-owned CPU sampler. Nothing
 * in product admission may branch on this route or its probe.
 *
 * `deps.resourcePosture` absent (older/partial route composition) degrades
 * to a 503, never a fabricated healthy reading.
 */

import { freemem, totalmem } from 'node:os';
import type { HostResourceSnapshot } from '@kontourai/station-contracts/system-status';
import { Hono } from 'hono';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import { inspectWorkloadResources } from '../../services/infra/workload-resources.js';
import { systemOps } from '../../telemetry/metrics.js';
import { errorMessage } from '../schemas/schemas.js';

import type { SystemStatusDeps } from './system-route-types.js';

type ResourcePostureRouteDeps = Pick<
  SystemStatusDeps,
  'resourcePosture' | 'stationStorage' | 'machineLoad' | 'connectedStation'
>;

export function createResourcePostureRoutes(deps: ResourcePostureRouteDeps) {
  const app = new Hono();

  /** One connected Station asks how this machine is coping. */
  app.get('/machine-load', async (c) => {
    c.header('Cache-Control', 'no-store');
    const shared = () =>
      deps.connectedStation?.(c.req.raw)?.sharesMachineLoad === true;
    const refuse = () =>
      c.json(
        {
          success: false,
          code: 'machine_load_not_shared',
          error: 'This Station does not share its load with this connection.',
        },
        403,
      );
    if (!deps.machineLoad || !shared()) return refuse();
    const data = await deps.machineLoad.observe();
    // The owner may have turned sharing off, or revoked it, meanwhile.
    if (!shared()) return refuse();
    systemOps.add(1, { op: 'get_machine_load' });
    return c.json({ success: true, data });
  });

  app.get('/resource-posture', async (c) => {
    // A connected Station reads the shared reading above, under its owner's
    // choice, not this Station's own diagnostics.
    if (deps.connectedStation?.(c.req.raw))
      return c.json({ success: false, error: 'Forbidden' }, 403);
    if (!deps.resourcePosture) {
      return c.json(
        { success: false, error: 'Resource posture probe unavailable' },
        503,
      );
    }
    try {
      // Disk space is the owner's to see, on any of their own devices.
      const owner = isOperatorInPersonNotAgent(c.req.raw);
      const [posture, storage, observed] = await Promise.all([
        deps.resourcePosture.observe(),
        owner ? deps.stationStorage?.() : undefined,
        deps.machineLoad?.observe(),
      ]);
      const load = observed && {
        ...observed,
        ...(owner ? {} : { storage: undefined }),
      };
      c.header('Cache-Control', 'no-store');
      const memory = process.memoryUsage();
      const resources: HostResourceSnapshot = {
        sampledAt: Date.now(),
        ...(load && { load }),
        ...(storage && { storage }),
        memory: { totalBytes: totalmem(), freeBytes: freemem() },
        process: {
          pid: process.pid,
          uptimeSeconds: process.uptime(),
          rssBytes: memory.rss,
          heapUsedBytes: memory.heapUsed,
          heapTotalBytes: memory.heapTotal,
        },
      };
      systemOps.add(1, { op: 'get_resource_posture' });
      return c.json({
        success: true,
        data: {
          ...posture,
          resources,
          workloads: await inspectWorkloadResources(),
        },
      });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
