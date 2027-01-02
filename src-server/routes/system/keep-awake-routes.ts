/**
 * Whether Station keeps this computer awake now, and for how many chats,
 * automations and jobs, for the machine's owner. Counts only, no names.
 */

import { Hono } from 'hono';
import type { SystemStatusDeps } from './system-route-types.js';

export function createKeepAwakeRoutes({
  keepAwake,
  connectedStation,
}: Pick<SystemStatusDeps, 'keepAwake' | 'connectedStation'>) {
  const app = new Hono();
  if (!keepAwake) return app;
  app.get('/keep-awake', (c) => {
    c.header('Cache-Control', 'no-store');
    if (connectedStation?.(c.req.raw))
      return c.json({ success: false, error: 'Forbidden' }, 403);
    return c.json({ success: true, data: keepAwake.status() });
  });
  return app;
}
