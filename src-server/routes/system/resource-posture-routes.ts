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
  'resourcePosture' | 'stationStorage'
>;

export function createResourcePostureRoutes(deps: ResourcePostureRouteDeps) {
  const app = new Hono();

  app.get('/resource-posture', async (c) => {
    if (!deps.resourcePosture) {
      return c.json(
        { success: false, error: 'Resource posture probe unavailable' },
        503,
      );
    }
    try {
      const [posture, storage] = await Promise.all([
        deps.resourcePosture.observe(),
        isOperatorInPersonNotAgent(c.req.raw)
          ? deps.stationStorage?.()
          : undefined,
      ]);
      c.header('Cache-Control', 'no-store');
      const memory = process.memoryUsage();
      const resources: HostResourceSnapshot = {
        sampledAt: Date.now(),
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
