import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { ChatChannelBinding } from '@kontourai/station-contracts/chat-app';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { afterEach, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { PluginBrowserRecovery } from '../../../services/plugins/plugin-browser-recovery.js';
import { computePluginContentDigest } from '../../../services/plugins/plugin-content-integrity.js';
import { synchronizePluginAgentDefinitions } from '../../../services/plugins/plugin-install-transaction.js';
import { createLocalPluginInstallationService } from '../../../services/plugins/plugin-installation-local.js';
import { readPluginManifestFile } from '../../../services/plugins/plugin-manifest-loader.js';
import { PluginOperationalContributions } from '../../../services/plugins/plugin-operational-contributions.js';
import {
  grantPermissions,
  pluginGrantsPath,
  readPluginGrantRecord,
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
const fixtureServerModule = `
    import { writeFileSync } from 'node:fs';
    writeFileSync(new URL('./executed', import.meta.url), '');
  `;

function fixture(bootRequested = false) {
  const home = makeTempDir('station-plugin-operational-contributions-');
  const plugins = join(home, 'plugins');
  const logger = createLogger({
    name: 'plugin-operational-contributions-test',
  });
  const store = new EventStore(join(home, 'events.sqlite'));
  stores.push(store);
  const journal = store.createPackageMcpAdmissionJournal();
  const recovery = new PluginBrowserRecovery(home, bootRequested);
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
    recovery,
    app,
    service,
    asMember: () => {
      caller = { id: 'member', display: 'Member', kind: 'human' };
    },
    setPreview: (enabled: boolean) => previews.setEnabled(previewId, enabled),
    // Turn off is the operator's: this call carries the operator credential.
    setPluginEnabled: (enabled: boolean) =>
      withOperatorPrincipal(app).request('/safe-mode', {
        method: 'PUT',
        body: JSON.stringify({ name, enabled }),
        headers: { 'Content-Type': 'application/json' },
      }),
  };
}

function writeManifest(root: string, channelVersion = 1) {
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, 'plugin.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      chatChannels: [{ id: 'matrix', version: channelVersion }],
      automationTriggers: [trigger],
      standingAgentTemplates: [template],
      agents: [{ slug: 'reviewer', source: './agents/reviewer/agent.json' }],
      serverModule: './server.mjs',
    }),
  );
  const agents = join(root, 'agents', 'reviewer');
  mkdirSync(agents, { recursive: true });
  writeFileSync(
    join(agents, 'agent.json'),
    JSON.stringify({
      name: 'Reviewer',
      prompt: 'Review the proposed changes.',
    }),
  );
  writeFileSync(join(root, 'server.mjs'), fixtureServerModule);
}

async function installReviewer(
  home: string,
  source: string,
  generation?: string,
) {
  await synchronizePluginAgentDefinitions({
    agentsDir: join(home, 'agents'),
    projectHomeDir: home,
    pluginName: name,
    pluginDir: source,
    manifest: await readPluginManifestFile(join(source, 'plugin.json')),
    installationGeneration: generation,
  });
}

test('the catalog requires a person acting as operator and current, digest-bound grants', async () => {
  const f = fixture();
  const root = join(f.plugins, name);
  writeManifest(root);
  await installReviewer(f.home, root);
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
  const observed = f.journal.currentInstallation(name);
  if (observed.state !== 'observed')
    throw new Error('Fixture installation missing');
  await installReviewer(f.home, source, observed.installation.incarnation);
  await grantPermissions(f.home, name, [triggerGrant, templateGrant]);
  await f.setPreview(true);
  expect(await (await f.app.request(path)).json()).toEqual(admittedCatalog);

  const retirement = f.journal.requestRetirement(observed.installation);
  if (retirement.state !== 'fenced') throw new Error('Fixture did not retire');
  expect(existsSync(join(f.plugins, name, 'plugin.json'))).toBe(true);
  expect(await (await f.app.request(path)).json()).toEqual(emptyCatalog);
  expect(retirement.retirement.withdraw().state).toBe('applied');
  expect(await (await f.app.request(path)).json()).toEqual(emptyCatalog);
});

test('catalog templates require a loadable installed Agent owned by the plugin', async () => {
  const f = fixture();
  const root = join(f.plugins, name);
  writeManifest(root);
  await f.setPreview(true);
  await grantPermissions(f.home, name, [triggerGrant, templateGrant]);
  const read = async () => {
    const response = await f.app.request(path);
    expect(response.status).toBe(200);
    return response.json();
  };
  const triggersOnly = { ...admittedCatalog, standingAgentTemplates: [] };
  expect(await read()).toEqual(triggersOnly);
  await installReviewer(f.home, root);
  expect(await read()).toEqual(admittedCatalog);
  writeFileSync(
    join(f.home, 'agents', 'reviewer', 'agent.json'),
    '{"prompt":42}',
  );
  expect(await read()).toEqual(triggersOnly);
});

function chatFixture({
  channel = 'matrix',
  channelVersion = 1,
  bootRequested = false,
} = {}) {
  const f = fixture(bootRequested);
  const root = join(f.plugins, name);
  writeManifest(root, channelVersion);
  const digest = computePluginContentDigest(f.plugins, name);
  if (!digest) throw new Error('Fixture digest unavailable');
  const app = `${name}:${channel}`;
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
  return {
    ...f,
    routes: f.app,
    app,
    root,
    send,
    core,
    binding,
    link,
    context,
    digest,
  };
}

test('the composed chat core rechecks adapter registration, permission, kill switch, and target', async () => {
  const f = chatFixture();
  const { app, root, send, core, binding, link, context, digest } = f;
  const currentOperator = () => true;
  async function refused(reason: 'not-connected' | 'app-disabled') {
    const priorSends = send.mock.calls.length;
    expect(await core.isDisabled(app)).toBe(true);
    await expect(core.bind(binding, currentOperator)).rejects.toThrow();
    await expect(core.links.link(link, currentOperator)).rejects.toThrow();
    await expect(core.deliver(context, 'Update')).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(priorSends);
    expect(core.deliveryLog()[0].outcome).toEqual({ state: 'refused', reason });
  }
  await f.setPreview(true);
  await refused('not-connected');
  await grantPermissions(f.home, name, [channelGrant, triggerGrant]);
  expect(await core.isDisabled(app)).toBe(false);
  await core.bind(binding, currentOperator);
  await core.links.link(link, currentOperator);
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

  expect((await f.setPluginEnabled(false)).status).toBe(200);
  await refused('not-connected');
  expect((await f.setPluginEnabled(true)).status).toBe(200);
  expect(await core.isDisabled(app)).toBe(false);

  const modulePath = join(root, 'server.mjs');
  writeFileSync(modulePath, 'export const changed = true;');
  await refused('not-connected');
  expect(await core.resolveBinding(context)).toBeUndefined();
  expect(await core.links.lookup(app, link.externalUserId)).toEqual({
    state: 'unlinked',
  });
  writeFileSync(modulePath, fixtureServerModule);
  expect(await core.isDisabled(app)).toBe(false);

  await revokeGrants(f.home, name, [channelGrant]);
  expect(readPluginGrantRecord(f.home, name)).toMatchObject({
    permissions: [triggerGrant],
    contentDigest: digest,
  });
  await refused('not-connected');

  const grantsPath = pluginGrantsPath(f.home);
  const grantsBackup = `${grantsPath}.original`;
  renameSync(grantsPath, grantsBackup);
  writeFileSync(grantsPath, 'corrupt grants');
  await refused('not-connected');
  expect((await f.routes.request(path)).status).toBe(503);

  renameSync(grantsBackup, grantsPath);
  await grantPermissions(f.home, name, [channelGrant]);
  await expect(core.deliver(context, 'Restored')).resolves.toBe(true);
  rmSync(root, { recursive: true });
  await refused('not-connected');
  expect(
    core.deliveryLog().filter((entry) => entry.outcome.state === 'delivered'),
  ).toHaveLength(2);
});

test.each([
  { channel: 'undeclared', version: 1 },
  { channel: 'matrix', version: 2 },
])(
  'refuses a host adapter for channel $channel with declaration version $version',
  async ({ channel, version }) => {
    const f = chatFixture({ channel, channelVersion: version });
    await f.setPreview(true);
    await grantPermissions(f.home, name, [channelGrant]);
    expect(await f.core.isDisabled(f.app)).toBe(true);
    await expect(f.core.bind(f.binding, () => true)).rejects.toThrow(
      'Invalid channel binding',
    );
    await expect(f.core.links.link(f.link, () => true)).rejects.toThrow(
      'Chat app is unavailable',
    );
    await expect(f.core.deliver(f.context, 'Update')).resolves.toBe(false);
    expect(f.core.deliveryLog()[0].outcome).toEqual({
      state: 'refused',
      reason: 'not-connected',
    });
    expect(f.send).not.toHaveBeenCalled();
  },
);

test('global safe mode blocks chat adapter admission and delivery', async () => {
  const f = chatFixture({ bootRequested: true });
  await f.setPreview(true);
  await grantPermissions(f.home, name, [channelGrant]);
  await expect(f.core.bind(f.binding, () => true)).rejects.toThrow(
    'Invalid channel binding',
  );
  await expect(f.core.deliver(f.context, 'Update')).resolves.toBe(false);
  expect(f.core.deliveryLog()[0].outcome).toEqual({
    state: 'refused',
    reason: 'not-connected',
  });
  expect(f.send).not.toHaveBeenCalled();

  f.recovery.leaveBootSafeMode();
  await f.core.bind(f.binding, () => true);
  await expect(f.core.deliver(f.context, 'Update')).resolves.toBe(true);
  expect(f.send).toHaveBeenCalledOnce();
});

test('a legacy grant without a digest blocks chat adapter admission and delivery', async () => {
  const f = chatFixture();
  await f.setPreview(true);
  await grantPermissions(f.home, name, [channelGrant]);
  await f.core.bind(f.binding, () => true);
  writeFileSync(
    pluginGrantsPath(f.home),
    JSON.stringify({ [name]: [channelGrant] }),
  );
  await expect(f.core.bind(f.binding, () => true)).rejects.toThrow(
    'Invalid channel binding',
  );
  await expect(f.core.deliver(f.context, 'Update')).resolves.toBe(false);
  expect(f.core.deliveryLog()[0].outcome).toEqual({
    state: 'refused',
    reason: 'not-connected',
  });
  expect(f.send).not.toHaveBeenCalled();

  await grantPermissions(f.home, name, [channelGrant]);
  await expect(f.core.deliver(f.context, 'Update')).resolves.toBe(true);
  expect(f.send).toHaveBeenCalledOnce();
});

test.each([
  {
    state: 'plugin is disabled',
    setAvailable: async (
      f: ReturnType<typeof chatFixture>,
      enabled: boolean,
    ) => {
      expect((await f.setPluginEnabled(enabled)).status).toBe(200);
    },
  },
  {
    state: 'preview is off',
    setAvailable: (f: ReturnType<typeof chatFixture>, enabled: boolean) =>
      f.setPreview(enabled),
  },
])(
  'an identity link revoked while the $state stays revoked',
  async ({ setAvailable }) => {
    const f = chatFixture();
    const { app, core, link } = f;
    const isOperator = () => true;
    const revokedAt = '2026-12-10T01:00:00.000Z';
    await f.setPreview(true);
    await grantPermissions(f.home, name, [channelGrant]);
    await core.links.link(link, isOperator);
    expect(await core.links.lookup(app, link.externalUserId)).toEqual({
      state: 'linked',
      link,
    });

    await setAvailable(f, false);
    expect(await core.isDisabled(app)).toBe(true);
    await expect(
      core.links.revoke(app, link.externalUserId, revokedAt, isOperator),
    ).resolves.toBe(true);

    await setAvailable(f, true);
    expect(await core.isDisabled(app)).toBe(false);
    expect(await core.links.lookup(app, link.externalUserId)).toEqual({
      state: 'revoked',
      link: { ...link, revokedAt },
    });
  },
);

test('a configured adapter can be disabled before preview or consent', async () => {
  const f = chatFixture();
  const killSwitch = {
    app: f.app,
    disabled: true,
    updatedAt: f.binding.boundAt,
    updatedByPrincipalId: f.binding.boundByPrincipalId,
  };
  f.core.setKillSwitch(killSwitch, () => true);

  await f.setPreview(true);
  await grantPermissions(f.home, name, [channelGrant]);
  await expect(f.core.deliver(f.context, 'Update')).resolves.toBe(false);
  expect(f.core.deliveryLog()[0].outcome).toEqual({
    state: 'refused',
    reason: 'app-disabled',
  });
  expect(f.send).not.toHaveBeenCalled();

  f.core.setKillSwitch({ ...killSwitch, disabled: false }, () => true);
  await f.core.bind(f.binding, () => true);
  await expect(f.core.deliver(f.context, 'Update')).resolves.toBe(true);
  expect(f.send).toHaveBeenCalledOnce();
});

test('binding and linking roll back when consent changes before commit', async () => {
  const f = chatFixture();
  await f.setPreview(true);
  const path = pluginGrantsPath(f.home);
  const revokeBeforeCommit = () => {
    let checks = 0;
    return () => {
      if (++checks === 2) {
        writeFileSync(
          path,
          JSON.stringify({
            [name]: { permissions: [triggerGrant], contentDigest: f.digest },
          }),
        );
      }
      return true;
    };
  };

  await grantPermissions(f.home, name, [channelGrant, triggerGrant]);
  await expect(f.core.bind(f.binding, revokeBeforeCommit())).rejects.toThrow(
    'Chat app authority changed',
  );
  await grantPermissions(f.home, name, [channelGrant, triggerGrant]);
  expect(await f.core.resolveBinding(f.context)).toBeUndefined();

  await expect(f.core.links.link(f.link, revokeBeforeCommit())).rejects.toThrow(
    'Chat app authority changed',
  );
  await grantPermissions(f.home, name, [channelGrant, triggerGrant]);
  expect(await f.core.links.lookup(f.app, f.link.externalUserId)).toEqual({
    state: 'unlinked',
  });
});
