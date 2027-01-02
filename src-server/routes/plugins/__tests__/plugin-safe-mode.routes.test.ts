import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_SLOT_DEFAULTS } from '@kontourai/station-contracts/required-slots';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  LOCAL_OPERATOR_PRINCIPAL_ID,
  PrincipalUnresolvedError,
} from '../../../services/identity/principal-resolver.js';
import { PluginBrowserRecovery } from '../../../services/plugins/plugin-browser-recovery.js';
import { createLogger } from '../../../utils/logger.js';
import { registerPluginPublicRoutes } from '../plugin-public-routes.js';
import { registerPluginSafeModeRoutes } from '../plugin-safe-mode-routes.js';

const temp = trackTempDirs();
const logger = createLogger({ name: 'plugin-safe-mode-test', level: 'error' });

test('only an operator can resume bundle delivery or change a plugin’s browser admission', async () => {
  const home = temp('station-shell-recovery-');
  const pluginsDir = join(home, 'plugins');
  const plugin = join(pluginsDir, 'broken-plugin');
  mkdirSync(join(plugin, 'dist'), { recursive: true });
  writeFileSync(
    join(plugin, 'plugin.json'),
    JSON.stringify({
      name: 'broken-plugin',
      version: '1.0.0',
    }),
  );
  writeFileSync(join(plugin, 'dist', 'bundle.js'), 'void 0;');

  function boot(bootRequested: boolean) {
    const app = new Hono();
    // What the auth boundary binds: the operator's own credential, or another
    // person's paired device. The plugin lifecycle check reads this.
    app.use('*', async (c, next) => {
      const id = c.req.header('x-test-principal');
      if (id)
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          credential: `credential-${id}`,
          source: 'bearer',
          ...(id === LOCAL_OPERATOR_PRINCIPAL_ID
            ? { authority: 'operator-credential' as const }
            : {
                authority: 'device-credential' as const,
                deviceId: id,
                deviceKind: 'device' as const,
              }),
        });
      await next();
    });
    const recovery = new PluginBrowserRecovery(home, bootRequested);
    registerPluginSafeModeRoutes(app, {
      recovery,
      resolvePrincipal(c) {
        const id = c.req.header('x-test-principal');
        if (!id)
          throw new PrincipalUnresolvedError('No authenticated principal');
        return { id, kind: 'human', display: id };
      },
    });
    registerPluginPublicRoutes(app, {
      // The operator sees every plugin; visibility is not under test here.
      canSeePlugin: () => true,
      browserRecovery: recovery,
      projectHomeDir: home,
      pluginsDir,
      logger,
    });
    return app;
  }

  const app = boot(true);
  const change = (id: string, data: unknown) =>
    app.request('/safe-mode', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-principal': id },
      body: JSON.stringify(data),
    });
  const bundle = '/broken-plugin/bundle.js';
  expect((await app.request('/safe-mode')).ok).toBe(false);
  const operator = LOCAL_OPERATOR_PRINCIPAL_ID;
  expect(
    await (
      await app.request('/safe-mode', {
        headers: { 'x-test-principal': operator },
      })
    ).json(),
  ).toEqual({ bootRequested: true, canManage: true });
  expect((await app.request(bundle)).status).toBe(404);
  expect((await change('collaborator', { action: 'leave' })).status).toBe(403);
  expect(
    (await change('collaborator', { name: 'broken-plugin', enabled: false }))
      .status,
  ).toBe(403);
  expect((await app.request(bundle)).status).toBe(404);

  expect((await change(operator, { action: 'leave' })).status).toBe(200);
  expect(await (await app.request(bundle)).text()).toBe('void 0;');
  const requiredChat = await change(operator, {
    name: REQUIRED_SLOT_DEFAULTS.chat,
    enabled: false,
  });
  expect(requiredChat.status).toBe(400);
  expect(await requiredChat.json()).toEqual({
    error: `Cannot disable required-slot default filler '${REQUIRED_SLOT_DEFAULTS.chat}'`,
  });
  const invalidName = await change(operator, { name: '', enabled: false });
  expect(invalidName.status).toBe(400);
  expect(await invalidName.json()).toEqual({
    error: 'Invalid plugin identity',
  });
  expect(
    (await change(operator, { name: 'broken-plugin', enabled: false })).status,
  ).toBe(200);
  expect((await boot(false).request(bundle)).status).toBe(404);
  expect(
    (await change(operator, { name: 'broken-plugin', enabled: true })).status,
  ).toBe(200);
  expect(await (await app.request(bundle)).text()).toBe('void 0;');
});
