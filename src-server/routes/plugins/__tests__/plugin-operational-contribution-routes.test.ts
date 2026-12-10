import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatChannelBinding } from '@kontourai/station-contracts/chat-app';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { PluginBrowserRecovery } from '../../../services/plugins/plugin-browser-recovery.js';
import { computePluginContentDigest } from '../../../services/plugins/plugin-content-integrity.js';
import { createLocalPluginInstallationService } from '../../../services/plugins/plugin-installation-local.js';
import { PluginOperationalContributions } from '../../../services/plugins/plugin-operational-contributions.js';
import {
  grantPermissions,
  pluginGrantsPath,
  revokeGrants,
} from '../../../services/plugins/plugin-permissions.js';
import { PluginVisibilityService } from '../../../services/plugins/plugin-visibility-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createPluginRoutes } from '../plugins.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
const name = 'ops-cockpit';
const trigger = { id: 'review-requested', version: 1 };
const template = {
  id: 'review-kit',
  version: 1,
  title: 'Review kit',
  agentId: 'reviewer',
};
const triggerGrant = 'automations.triggers.register';
const templateGrant = 'standing-agents.templates.register';
const channelGrant = 'chat.channels.register';
const previewId = 'plugin-operational-contributions';
const path = '/operational-contributions';
const emptyCatalog = {
  success: true,
  automationTriggers: [],
  standingAgentTemplates: [],
};
const admittedCatalog = {
  success: true,
  automationTriggers: [{ pluginId: name, ...trigger }],
  standingAgentTemplates: [{ pluginId: name, ...template }],
};

function fixture() {
  const home = makeTempDir('station-plugin-operational-contributions-');
  const plugins = join(home, 'plugins');
  const logger = createLogger({
    name: 'plugin-operational-contributions-test',
  });
  const store = new EventStore(join(home, 'events.sqlite'));
  stores.push(store);
  const journal = store.createPackageMcpAdmissionJournal();
  const recovery = new PluginBrowserRecovery(home, false);
  const previews = new FeaturePreviewRegistry(home, logger);
  const service = new PluginOperationalContributions({
    homeDir: home,
    journal,
    recovery,
    preview: previews.bind({
      id: previewId,
      label: 'Plugin operational contributions',
      description: 'Test catalog and adapters',
    }),
  });
  let caller: PrincipalRef = {
    id: LOCAL_OPERATOR_PRINCIPAL_ID,
    kind: 'human',
    display: 'Operator',
  };
  const app = createPluginRoutes(home, logger, undefined, {
    browserRecovery: recovery,
    operationalContributions: service,
    packageMcpJournal: journal,
    applyConfigurationMutation: () => {
      throw new Error('Unexpected configuration mutation');
    },
    settleProviderAdapterRetirements: async () => {
      throw new Error('Unexpected provider retirement');
    },
    visibility: {
      service: new PluginVisibilityService(home),
      resolvePrincipal: () => caller,
      listKnownPrincipals: () => [],
    },
  });
  return {
    home,
    plugins,
    journal,
    app,
    service,
    asMember: () => {
      caller = { id: 'member', display: 'Member', kind: 'human' };
    },
    setPreview: (enabled: boolean) => previews.setEnabled(previewId, enabled),
    setPluginEnabled: (enabled: boolean) =>
      app.request('/safe-mode', {
        method: 'PUT',
        body: JSON.stringify({ name, enabled }),
        headers: { 'Content-Type': 'application/json' },
      }),
  };
}

function writeManifest(root: string) {
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, 'plugin.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      chatChannels: [{ id: 'matrix', version: 1 }],
      automationTriggers: [trigger],
      standingAgentTemplates: [template],
      agents: [{ slug: 'reviewer', source: './reviewer.json' }],
      serverModule: './server.mjs',
    }),
  );
  writeFileSync(
    join(root, 'server.mjs'),
    `
    import { writeFileSync } from 'node:fs';
    writeFileSync(new URL('./executed', import.meta.url), '');
  `,
  );
}

test('the catalog requires a person acting as operator and current, digest-bound grants', async () => {
  const f = fixture();
  const root = join(f.plugins, name);
  writeManifest(root);
  const get = () => f.app.request(path);
  const read = async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(existsSync(join(root, 'executed'))).toBe(false);
    return response.json();
  };
  const disabled = await get();
  expect(disabled.status).toBe(404);
  expect(await disabled.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId,
  });
  await f.setPreview(true);
  writeFileSync(
    pluginGrantsPath(f.home),
    JSON.stringify({ [name]: [triggerGrant, templateGrant] }),
  );
  expect(await read()).toEqual(emptyCatalog);
  await grantPermissions(f.home, name, [triggerGrant, templateGrant]);
  expect(await read()).toEqual(admittedCatalog);

  expect((await f.setPluginEnabled(false)).status).toBe(200);
  expect(await read()).toEqual(emptyCatalog);
  expect((await f.setPluginEnabled(true)).status).toBe(200);
  expect(await read()).toEqual(admittedCatalog);

  await revokeGrants(f.home, name, [triggerGrant]);
  expect(await read()).toEqual({ ...admittedCatalog, automationTriggers: [] });
  writeFileSync(join(root, 'server.mjs'), 'export const changed = true;');
  expect(await read()).toEqual(emptyCatalog);
  await grantPermissions(f.home, name, [triggerGrant, templateGrant]);
  expect(await read()).toEqual(admittedCatalog);

  const internal = new Request(`http://localhost${path}`);
  setRuntimeAuthenticatedRequestPrincipal(internal, {
    kind: 'internal',
    credential: 'fixture',
    authority: 'operator-credential',
    source: 'bearer',
  });
  expect((await f.app.request(internal)).status).toBe(403);
  f.asMember();
  expect((await get()).status).toBe(403);
});

test('retiring a managed installation withdraws a still-present package from discovery', async () => {
  const f = fixture();
  mkdirSync(f.plugins);
  const source = join(f.home, 'staged');
  writeManifest(source);
  const digest = computePluginContentDigest(f.home, 'staged');
  if (!digest) throw new Error('Fixture digest unavailable');
  const installation = createLocalPluginInstallationService(
    f.plugins,
    f.journal,
    source,
  );
  await installation.install({
    installation: name,
    expected: null,
    artifact: { digest },
    origin: 'a'.repeat(64),
  });
  await grantPermissions(f.home, name, [triggerGrant, templateGrant]);
  await f.setPreview(true);
  expect(await (await f.app.request(path)).json()).toEqual(admittedCatalog);

  const observed = f.journal.currentInstallation(name);
  if (observed.state !== 'observed')
    throw new Error('Fixture installation missing');
  const retirement = f.journal.requestRetirement(observed.installation);
  if (retirement.state !== 'fenced') throw new Error('Fixture did not retire');
  expect(existsSync(join(f.plugins, name, 'plugin.json'))).toBe(true);
  expect(await (await f.app.request(path)).json()).toEqual(emptyCatalog);
  expect(retirement.retirement.withdraw().state).toBe('applied');
  expect(await (await f.app.request(path)).json()).toEqual(emptyCatalog);
});

test('the composed chat core rechecks adapter registration, permission, kill switch, and target', async () => {
  const f = fixture();
  const root = join(f.plugins, name);
  writeManifest(root);
  const digest = computePluginContentDigest(f.plugins, name);
  if (!digest) throw new Error('Fixture digest unavailable');
  const app = `${name}:matrix`;
  const send = vi.fn(async () => ({ externalMessageId: 'delivery-1' }));
  const core = f.service.createChatAppCore([
    { id: app, version: 1, contentDigest: digest, send },
  ]);
  const destination = {
    app,
    externalWorkspaceId: 'workspace',
    externalChannelId: 'channel',
  };
  const binding: ChatChannelBinding = {
    ...destination,
    id: 'binding-1',
    target: { kind: 'project', projectId: 'project-1' },
    boundByPrincipalId: 'operator',
    boundAt: '2026-12-10T00:00:00.000Z',
  };
  const link = {
    app,
    externalUserId: 'matrix-user',
    principalId: 'operator',
    linkedAt: '2026-12-10T00:00:00.000Z',
  };
  const context = {
    ...destination,
    direction: 'outbound' as const,
    action: 'notify' as const,
    projectId: 'project-1',
  };
  const currentOperator = () => true;
  async function refused(reason: 'not-connected' | 'app-disabled') {
    const priorSends = send.mock.calls.length;
    expect(core.isDisabled(app)).toBe(true);
    expect(() => core.bind(binding, currentOperator)).toThrow();
    expect(() => core.links.link(link, currentOperator)).toThrow();
    await expect(core.deliver(context, 'Update')).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(priorSends);
    expect(core.deliveryLog()[0].outcome).toEqual({ state: 'refused', reason });
  }
  await f.setPreview(true);
  await refused('not-connected');
  await grantPermissions(f.home, name, [channelGrant]);
  expect(core.isDisabled(app)).toBe(false);
  core.bind(binding, currentOperator);
  core.links.link(link, currentOperator);
  await expect(
    core.deliver({ ...context, projectId: 'another-project' }, 'Wrong target'),
  ).resolves.toBe(false);
  expect(core.deliveryLog()[0].outcome).toEqual({
    state: 'refused',
    reason: 'channel-unbound',
  });
  expect(send).not.toHaveBeenCalled();
  await expect(core.deliver(context, 'Update')).resolves.toBe(true);
  expect(send).toHaveBeenCalledOnce();

  const killSwitch = {
    app,
    disabled: true,
    updatedAt: '2026-12-10T00:00:00.000Z',
    updatedByPrincipalId: 'operator',
  };
  core.setKillSwitch(killSwitch, currentOperator);
  await refused('app-disabled');
  core.setKillSwitch({ ...killSwitch, disabled: false }, currentOperator);
  await f.setPreview(false);
  await refused('not-connected');
  await f.setPreview(true);
  writeFileSync(pluginGrantsPath(f.home), 'corrupt grants');
  await refused('not-connected');
  expect((await f.app.request(path)).status).toBe(503);

  rmSync(pluginGrantsPath(f.home));
  await grantPermissions(f.home, name, [channelGrant]);
  await expect(core.deliver(context, 'Restored')).resolves.toBe(true);
  rmSync(root, { recursive: true });
  await refused('not-connected');
  expect(
    core.deliveryLog().filter((entry) => entry.outcome.state === 'delivered'),
  ).toHaveLength(2);
});
