/**
 * Stable facts about this Station's computer, for a paired Station or an
 * agent choosing where work can run. Read tier, like the resource-posture
 * read that already reports the same memory and CPU count. It is not on the
 * public handshake, so an unauthenticated caller never learns them. No load,
 * address, path or name is reported (#930).
 */

import { cpus, totalmem } from 'node:os';
import { parseStationMachineFacts } from '@kontourai/station-contracts/system-status';
import { Hono } from 'hono';
import { systemOps } from '../../telemetry/metrics.js';

export function createMachineRoutes() {
  const app = new Hono();
  app.get('/machine', (c) => {
    systemOps.add(1, { op: 'get_machine' });
    c.header('Cache-Control', 'no-store');
    return c.json({
      success: true,
      data:
        parseStationMachineFacts({
          platform: process.platform,
          arch: process.arch,
          totalMemoryBytes: totalmem(),
          logicalCpuCount: cpus().length,
        }) ?? {},
    });
  });
  return app;
}
