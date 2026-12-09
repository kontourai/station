import { isCanonicalPluginId } from '@kontourai/station-contracts/plugin';
import { assertRequiredSlotDefaultMutable } from '@kontourai/station-contracts/required-slots';
import type { Hono } from 'hono';
import { PrincipalUnresolvedError } from '../../services/identity/principal-resolver.js';
import type { PluginBrowserRecovery } from '../../services/plugins/plugin-browser-recovery.js';
import { isInstanceOperator } from '../../services/plugins/plugin-visibility-service.js';
import { errorMessage } from '../schemas/schemas.js';
import { operatorOnly } from './plugin-identity-enumeration.js';
import { personOnly } from './plugin-person-approval.js';
import type { PluginVisibilityRouteDeps } from './plugin-visibility-routes.js';

export function registerPluginSafeModeRoutes(
  app: Hono,
  deps: {
    recovery: PluginBrowserRecovery;
    resolvePrincipal: PluginVisibilityRouteDeps['resolvePrincipal'];
  },
): void {
  app.get('/safe-mode', (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const caller = deps.resolvePrincipal(c);
      return c.json({
        bootRequested: deps.recovery.isBootRequested(),
        canManage: isInstanceOperator(caller),
      });
    } catch (error) {
      if (!(error instanceof PrincipalUnresolvedError)) throw error;
      return c.json({ error: errorMessage(error), code: error.code }, 400);
    }
  });

  app.put(
    '/safe-mode',
    personOnly('change plugin recovery settings'),
    operatorOnly(
      deps,
      'change plugin recovery settings',
    )(async (c) => {
      const body = await c.req.json().catch(() => null);
      if (body?.action === 'leave') {
        deps.recovery.leaveBootSafeMode();
        return c.json({ success: true });
      }
      if (typeof body?.name !== 'string' || typeof body.enabled !== 'boolean')
        return c.json(
          { error: 'A plugin name and enabled flag are required' },
          400,
        );
      try {
        if (!body.enabled)
          assertRequiredSlotDefaultMutable(body.name, 'disable');
        if (!isCanonicalPluginId(body.name))
          throw new Error('Invalid plugin identity');
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 400);
      }
      deps.recovery.setEnabled(body.name, body.enabled);
      return c.json({ success: true });
    }),
  );
}
