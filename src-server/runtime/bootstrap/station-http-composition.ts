import { registerApiDocs } from '../../openapi/runtime.js';
import { assertRuntimeHttpRouteCoverage } from '../../security/pairing-route-scopes.js';
import { registerStationLanding } from '../routes/station-landing-route.js';
import type { StationHttpApp } from './station-http-app.js';

/**
 * Every route Station's API server mounts, in order (#6654). `configureRoutes`
 * installs the centralized fail-closed security boundary and Station's
 * routes; the landing page and the API reference follow. No agent framework
 * route group is mounted: VoltAgent runs agent turns only.
 *
 * archive#2000: the live registration list is inspected only after every
 * route has mounted. A route without a capability entry is a startup error,
 * never an implicit public route.
 */
export function composeStationHttpApp(
  app: StationHttpApp,
  configureRoutes: (app: StationHttpApp) => void,
): void {
  configureRoutes(app);
  registerStationLanding(app);
  registerApiDocs(app);
  assertRuntimeHttpRouteCoverage(app.routes);
}
