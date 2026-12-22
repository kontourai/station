import type { Hono } from 'hono';
import type { PluginOperationalContributions } from '../../services/plugins/plugin-operational-contributions.js';
import { PluginGrantsUnavailableError } from '../../services/plugins/plugin-permissions.js';
import {
  operatorOnly,
  type PluginPrincipalResolution,
} from './plugin-identity-enumeration.js';
import { isNonPersonCaller } from './plugin-person-approval.js';

export function registerPluginOperationalContributionRoutes(
  app: Hono,
  service: PluginOperationalContributions,
  caller: PluginPrincipalResolution,
): void {
  app.get(
    '/operational-contributions',
    operatorOnly(
      caller,
      'read plugin operational contributions',
    )(async (c) => {
      c.header('Cache-Control', 'no-store');
      if (isNonPersonCaller(c.req.raw))
        return c.json(
          {
            success: false,
            error:
              'Only the Station operator can read plugin operational contributions.',
          },
          403,
        );
      try {
        const catalog = await service.list();
        return c.json({ success: true, ...catalog });
      } catch (error) {
        if (!(error instanceof PluginGrantsUnavailableError)) throw error;
        return c.json(
          { success: false, error: 'Plugin consent is unavailable.' },
          503,
        );
      }
    }),
  );
}
