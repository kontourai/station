import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import type { Hono } from 'hono';
import { PrincipalUnresolvedError } from '../../services/identity/principal-resolver.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import {
  type PluginBrowserRecovery,
  PluginBrowserRecoveryValidationError,
} from '../../services/plugins/plugin-browser-recovery.js';
import { isInstanceOperator } from '../../services/plugins/plugin-visibility-service.js';
import { errorMessage } from '../schemas/schemas.js';
import { operatorOnly } from './plugin-identity-enumeration.js';
import {
  isStationPluginOperator,
  stationPluginOperatorOnly,
} from './plugin-operator-authority.js';
import type { PluginVisibilityRouteDeps } from './plugin-visibility-routes.js';

export function registerPluginSafeModeRoutes(
  app: Hono,
  deps: {
    recovery: PluginBrowserRecovery;
    resolvePrincipal: PluginVisibilityRouteDeps['resolvePrincipal'];
    eventBus?: Pick<EventBus, 'emit'>;
  },
): void {
  app.get('/safe-mode', (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const caller = deps.resolvePrincipal(c);
      return c.json({
        bootRequested: deps.recovery.isBootRequested(),
        // The same check every plugin lifecycle write applies, so the shell
        // offers those controls exactly when Station would accept them.
        canManage:
          isInstanceOperator(caller) && isStationPluginOperator(c.req.raw),
      });
    } catch (error) {
      if (!(error instanceof PrincipalUnresolvedError)) throw error;
      return c.json({ error: errorMessage(error), code: error.code }, 400);
    }
  });

  app.put(
    '/safe-mode',
    // Turn off and Turn on: the operator in person or their own device, never
    // an agent (authority model E-1 to E-5 share this one check), and the
    // resolved principal must be the operator too.
    stationPluginOperatorOnly('change plugin recovery settings'),
    operatorOnly(
      deps,
      'change plugin recovery settings',
    )(async (c) => {
      const body = await c.req
        .json<Record<string, unknown> | null>()
        .catch(() => null);
      if (body?.action === 'leave') {
        deps.recovery.leaveBootSafeMode();
        return c.json({ success: true });
      }
      if (typeof body?.name !== 'string' || typeof body.enabled !== 'boolean')
        return c.json(
          { error: 'A plugin name and enabled flag are required' },
          400,
        );
      const wasDisabled = deps.recovery.isDisabled(body.name);
      try {
        deps.recovery.setEnabled(body.name, body.enabled);
      } catch (error) {
        if (!(error instanceof PluginBrowserRecoveryValidationError))
          throw error;
        return c.json({ error: errorMessage(error) }, 400);
      }
      // E-7, S3 SQ-6: the marker only stops new fetches. Tell every open
      // shell that may see this plugin to rebuild its registry, which unloads
      // code that is now off (and loads it again when it is turned on).
      if (wasDisabled === body.enabled)
        deps.eventBus?.emit(SERVER_EVENTS.PLUGINS_BROWSER_ADMISSION_CHANGED, {
          name: body.name,
        });
      return c.json({ success: true });
    }),
  );
}
