import { Hono } from 'hono';
import { createMachineRoutes } from './machine-routes.js';
import { createResourcePostureRoutes } from './resource-posture-routes.js';
import type { SystemStatusDeps } from './system-route-types.js';
import { createSystemStatusRoutes } from './system-status-routes.js';
import { createSystemUpdateRoutes } from './system-update-routes.js';
import { createWorkloadRoutes } from './workload-routes.js';

export function createSystemRoutes(deps: SystemStatusDeps, logger: any) {
  const app = new Hono();
  app.route('/', createSystemStatusRoutes(deps));
  app.route('/', createSystemUpdateRoutes(deps, logger));
  app.route('/', createResourcePostureRoutes(deps));
  app.route('/', createMachineRoutes());
  if (deps.workload) app.route('/', createWorkloadRoutes(deps.workload));
  const { keepAwake } = deps;
  if (keepAwake)
    app.get('/keep-awake', (c) =>
      c.json({ success: true, data: keepAwake.status() }),
    );

  return app;
}
