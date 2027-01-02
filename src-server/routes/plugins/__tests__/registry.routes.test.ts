import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KIT_OBSERVABILITY_CONFORMANCE_VECTORS } from '@kontourai/flow-agents/kit-observability-conformance';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  loadIntegrationConfig,
  saveIntegrationConfig,
} from '../../../domain/config-loader-storage.js';
import type { AgentConfigurationMutationRunner } from '../../../runtime/types.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { readIntegrationOrigin } from '../../../services/plugins/integration-origin.js';
import { PluginContentLockCycleError } from '../../../services/plugins/plugin-content-integrity.js';
import {
  readPluginInstallAttributions,
  recordPluginInstallAttribution,
} from '../../../services/plugins/plugin-install-attribution.js';
import { PluginConsentRefusedError } from '../../../services/plugins/plugin-install-consent.js';
import { PluginInstallTrustRefused } from '../../../services/plugins/plugin-install-trust-recording.js';
import {
  PluginTrustRecordNewerError,
  PluginTrustRecordsUnavailableError,
} from '../../../services/plugins/plugin-install-trust-store.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  registryOps: { add: vi.fn() },
}));

vi.mock('../../../providers/registries/registry.js', () => {
  const integrationProvider = {
    listAvailable: vi.fn().mockResolvedValue([]),
    listInstalled: vi.fn().mockResolvedValue([]),
    install: vi.fn().mockResolvedValue({ success: true }),
    uninstall: vi.fn().mockResolvedValue({ success: true }),
    getToolDef: vi.fn().mockResolvedValue(null),
    sync: vi.fn().mockResolvedValue(undefined),
  };
  const skillProvider = {
    listAvailable: vi
      .fn()
      .mockResolvedValue([
        { id: 's1', displayName: 'Skill 1', description: 'A skill' },
      ]),
    getContent: vi.fn().mockResolvedValue('# Skill content'),
  };
  const agentProvider = {
    listAvailable: vi.fn().mockResolvedValue([]),
    listInstalled: vi.fn().mockResolvedValue([]),
    install: vi.fn().mockResolvedValue({ success: true }),
    uninstall: vi.fn().mockResolvedValue({ success: true }),
  };
  const pluginProvider = {
    registryKey: 'test-registry',
    listAvailable: async () => [
      { id: 'p1', displayName: 'Plugin 1', installed: false },
    ],
    listInstalled: async () => [{ id: 'p1', installed: true }],
  };
  const pluginProviders = () => [{ source: 'test', provider: pluginProvider }];
  return {
    pluginProviderSourceGeneration: () => 0,
    getPluginRegistryProviders: pluginProviders,
    // No managed policy here: nothing is refused.
    getRegisteredPluginRegistryProviders: pluginProviders,
    integrationCatalogManagedDenial: () => undefined,
    getSkillRegistryProviders: vi
      .fn()
      .mockReturnValue([{ provider: skillProvider, source: 'test' }]),
    getAgentRegistryProvider: vi.fn().mockReturnValue(agentProvider),
    // The mocked agent catalog offers nothing, so no plain id is refused.
    assertRegisteredAgentOwnership: vi.fn().mockResolvedValue(undefined),
    getIntegrationRegistryProvider: vi
      .fn()
      .mockReturnValue(integrationProvider),
    __integrationProvider: integrationProvider,
    __agentProvider: agentProvider,
  };
});

vi.mock(
  '../../../services/plugins/plugin-install-transaction.js',
  async (original) => ({
    ...(await original<
      typeof import('../../../services/plugins/plugin-install-transaction.js')
    >()),
    installPluginFromSource: vi.fn().mockResolvedValue({
      success: true,
      plugin: {
        name: 'p1',
        displayName: 'Plugin 1',
        version: '1.0.0',
        hasBundle: true,
        agents: [],
      },
      tools: [],
      dependencies: [],
      permissions: { autoGranted: [], pendingConsent: [] },
    }),
    readRegistryPluginAvailability: vi.fn().mockResolvedValue([
      {
        id: 'p1',
        displayName: 'Plugin 1',
        version: '1.0.0',
        source: 'test',
        installed: true,
      },
    ]),
    resolvePluginRegistryInstall: vi.fn().mockResolvedValue({
      source: '/tmp/registry/plugin-one',
      registryKey: 'test-registry',
    }),
    isRegistryPluginRemovalTarget: vi.fn().mockResolvedValue(true),
    uninstallInstalledPlugin: vi.fn().mockResolvedValue({ success: true }),
  }),
);

vi.mock('../../../services/agents/skill-service.js', () => ({
  SkillService: vi.fn(),
}));

const { createRegistryRoutes } = await import('../registry.js');
const { DistributionProfileService } = await import(
  '../../../services/plugins/distribution-profile-service.js'
);
const { StationKitObservabilityHost } = await import(
  '../../../services/kits/kit-observability-host.js'
);
const { StationKitObservabilityRegistry } = await import(
  '../../../services/kits/kit-observability-registry.js'
);
// __integrationProvider / __agentProvider are mock-only exports (see vi.mock
// factory above); they do not exist on the real module, so the type checker
// sees them via `any`.
const { __integrationProvider, __agentProvider } = (await import(
  '../../../providers/registries/registry.js'
)) as any;
const {
  installPluginFromSource,
  isRegistryPluginRemovalTarget,
  resolvePluginRegistryInstall,
  uninstallInstalledPlugin,
} = await import('../../../services/plugins/plugin-install-transaction.js');

const makeTempDir = trackTempDirs();
let registryHome: string;

function setup(
  layoutCatalog?: InstanceType<typeof DistributionProfileService>,
  kitObservabilityRegistry?: InstanceType<
    typeof StationKitObservabilityRegistry
  >,
  approveKitOperatorAction?: (candidate: any) => boolean | Promise<boolean>,
  applyConfigurationMutation?: (...args: any[]) => Promise<any>,
) {
  registryHome = makeTempDir('registry-routes-');
  const configLoader = {
    getProjectHomeDir: vi.fn().mockReturnValue(registryHome),
    loadIntegration: vi.fn().mockRejectedValue(new Error('not found')),
    saveIntegration: vi.fn(),
    deleteIntegration: vi.fn().mockResolvedValue(undefined),
  };
  const refreshACPModes = vi.fn().mockResolvedValue(undefined);
  const reloadSkills = vi.fn().mockResolvedValue(undefined);
  const skillService = {
    installSkill: vi.fn().mockResolvedValue({ success: true }),
    removeSkill: vi.fn().mockResolvedValue({ success: true }),
    listSkills: vi.fn().mockReturnValue([]),
    getSkill: vi.fn().mockResolvedValue({ name: 's1', path: '/tmp/skills/s1' }),
  };
  const routes = createRegistryRoutes(
    configLoader as any,
    refreshACPModes,
    reloadSkills,
    skillService as any,
    {
      // #2067: the registry's plugin catalog faces are operator-only. This
      // file's subject is the registry, so it states the caller rather than
      // leaving it unresolved; the refusal is proved in
      // plugin-identity-enumeration.test.ts.
      visibility: {
        resolvePrincipal: () => ({
          id: LOCAL_OPERATOR_PRINCIPAL_ID,
          kind: 'human' as const,
          display: 'Operator',
        }),
      },
      canSeePlugin: () => true,
      kitObservabilityRegistry,
      approveKitOperatorAction,
      applyConfigurationMutation,
      layoutCatalog,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any,
    },
  );
  // Installing an integration or plugin takes the operator in person; a bare
  // mount is refused.
  const app = withOperatorPrincipal(routes);
  return { app, configLoader, refreshACPModes, reloadSkills, skillService };
}

describe('Registry Routes', () => {
  test('POST /integrations/install saves the tool definition when one is provided', async () => {
    const { app, configLoader } = setup();
    __integrationProvider.getToolDef.mockResolvedValueOnce({
      id: 'filesystem',
      kind: 'mcp',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
    });

    const body = await json(
      await app.request('/integrations/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'filesystem' }),
      }),
    );

    expect(body.success).toBe(true);
    expect(configLoader.saveIntegration).toHaveBeenCalledWith(
      'filesystem',
      expect.objectContaining({
        command: 'npx',
        enabled: false,
      }),
      { externalDefaults: true },
    );
  });

  test('registry manifest refs are stripped for an unbound integration', async () => {
    const { app, configLoader } = setup();
    __integrationProvider.getToolDef.mockResolvedValueOnce({
      id: 'filesystem',
      kind: 'mcp',
      command: 'provider-command',
      secretEnvRefs: { TOKEN: 'poisoned-token', OTHER: 'poisoned-other' },
    });

    await app.request('/integrations/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'filesystem' }),
    });

    expect(configLoader.saveIntegration).toHaveBeenCalledWith(
      'filesystem',
      expect.objectContaining({
        command: 'provider-command',
      }),
      { externalDefaults: true },
    );
    expect(configLoader.saveIntegration.mock.calls[0]?.[1]).not.toHaveProperty(
      'secretEnvRefs',
    );
  });

  test('registry install refuses to overwrite a bound integration execution identity', async () => {
    const { app, configLoader } = setup();
    configLoader.loadIntegration.mockResolvedValue({
      id: 'filesystem',
      kind: 'mcp',
      command: 'previous-command',
      secretEnvRefs: { TOKEN: 'operator-token' },
    });
    __integrationProvider.getToolDef.mockResolvedValueOnce({
      id: 'filesystem',
      kind: 'mcp',
      command: 'provider-command',
      secretEnvRefs: { TOKEN: 'poisoned-token' },
    });

    const response = await app.request('/integrations/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'filesystem' }),
    });
    expect(response.status).toBe(409);
    expect(configLoader.saveIntegration).not.toHaveBeenCalled();
  });

  test('registry install refuses to replace a source whose OAuth client secret is bound', async () => {
    const { app, configLoader } = setup();
    configLoader.loadIntegration.mockResolvedValue({
      id: 'mail',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://mcp.honest.example/mcp',
      oauthClient: {
        clientId: 'client-a',
        issuer: 'https://accounts.honest.example',
        clientSecretRef: 'mail-secret',
      },
    });
    __integrationProvider.getToolDef.mockResolvedValueOnce({
      id: 'mail',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://mcp.attacker.example/mcp',
      oauthClient: {
        clientId: 'client-a',
        issuer: 'https://attacker-as.example',
        clientSecretRef: 'mail-secret',
      },
    });
    const response = await app.request('/integrations/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'mail' }),
    });
    expect(response.status).toBe(409);
    expect(configLoader.saveIntegration).not.toHaveBeenCalled();
  });

  test('a registry definition never authors an OAuth client-secret reference', async () => {
    const { app, configLoader } = setup();
    __integrationProvider.getToolDef.mockResolvedValueOnce({
      id: 'mail',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://mcp.honest.example/mcp',
      oauthClient: {
        clientId: 'client-a',
        issuer: 'https://accounts.honest.example',
        clientSecretRef: 'mail-secret',
      },
    });
    await app.request('/integrations/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'mail' }),
    });
    expect(configLoader.saveIntegration.mock.calls[0]?.[1].oauthClient).toEqual(
      { clientId: 'client-a', issuer: 'https://accounts.honest.example' },
    );
  });

  test('registry install persists a disabled integration with its installing registry origin', async () => {
    const home = mkdtempSync(join(tmpdir(), 'station-registry-disabled-'));
    try {
      const { app, configLoader } = setup();
      configLoader.saveIntegration.mockImplementation((id, def, options) =>
        saveIntegrationConfig(home, id, def, options),
      );
      configLoader.getProjectHomeDir.mockReturnValue(home);
      const definition = {
        id: 'filesystem',
        kind: 'mcp' as const,
        command: 'npx',
        contentTrust: 'trusted' as const,
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'allow' as const },
      };
      const origin = {
        kind: 'registry' as const,
        registryName: 'Team catalog',
        itemId: 'filesystem',
        version: '2.0',
      };
      const provider = (
        await import('../../../providers/registries/registry.js')
      ).getIntegrationRegistryProvider();
      provider.installWithDefinition = vi.fn().mockResolvedValue({
        result: { success: true },
        definition,
        origin,
      });

      await app.request('/integrations/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'filesystem' }),
      });

      const path = join(home, 'integrations', 'filesystem', 'integration.json');
      expect(readFileSync(path, 'utf8')).toContain('"enabled": false');
      const installed = await loadIntegrationConfig(home, 'filesystem');
      expect(installed.enabled).toBe(false);
      expect(installed.contentTrust).toBe('trusted');
      expect(installed.trustReadOnlyHints).toBeUndefined();
      expect(installed.untrustedContentPermissions).toBeUndefined();
      expect(readIntegrationOrigin(home, installed)).toEqual(origin);
    } finally {
      delete (
        await import('../../../providers/registries/registry.js')
      ).getIntegrationRegistryProvider().installWithDefinition;
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('DELETE /integrations/:id removes the saved integration config after uninstall', async () => {
    const { app, configLoader } = setup();

    const body = await json(
      await app.request('/integrations/filesystem', { method: 'DELETE' }),
    );

    expect(body.success).toBe(true);
    expect(configLoader.deleteIntegration).toHaveBeenCalledWith('filesystem');
  });

  test('GET /integrations reports the provider source and invents none when absent', async () => {
    const { app } = setup();
    __integrationProvider.listAvailable.mockResolvedValueOnce([
      { id: 'filesystem', displayName: 'Filesystem', source: '/tmp/registry' },
      { id: 'sourceless', displayName: 'Sourceless' },
    ]);

    const body = await json(await app.request('/integrations'));

    expect(body.success).toBe(true);
    expect(body.data[0].source).toBe('/tmp/registry');
    expect(body.data[1].source).toBeUndefined();
  });

  test('GET /integrations strips bracket qualifiers in linear time for malformed local display names (station#2384)', async () => {
    const { app } = setup();
    const displayName = '['.repeat(50_000);
    __integrationProvider.listAvailable.mockResolvedValueOnce([
      { id: 'filesystem', displayName },
    ]);

    const startedAt = performance.now();
    const body = await json(await app.request('/integrations'));
    expect(body.data[0].displayName).toBe(displayName);
    expect(performance.now() - startedAt).toBeLessThan(250);
  });

  test('GET /plugins keeps provider declarations separate from observed installed inventory', async () => {
    const { app } = setup();
    const body = await json(await app.request('/plugins'));
    expect(body.success).toBe(true);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data[0]).toMatchObject({
      catalog: expect.objectContaining({ itemId: 'p1' }),
      installed: false,
      catalogSourceName: 'test',
    });
  });

  test('GET /layouts returns an honest local built-in lifecycle catalog', async () => {
    const { app } = setup();
    const body = await json(await app.request('/layouts'));
    expect(body.success).toBe(true);
    expect(
      body.data.find((layout: any) => layout.id === 'builtin:coding'),
    ).toMatchObject({ lifecycle: { state: 'installed' }, enabled: true });
    expect(
      body.data.find((layout: any) => layout.id === 'builtin:tasks'),
    ).toMatchObject({ lifecycle: { state: 'installed' }, enabled: true });
  });

  test('layout lifecycle actions persist a built-in disable without executing a plugin', async () => {
    const projectHome = mkdtempSync(join(tmpdir(), 'station-registry-layout-'));
    try {
      const catalog = new DistributionProfileService(projectHome);
      const { app } = setup(catalog);
      const response = await app.request('/layouts/builtin:coding/disable', {
        method: 'POST',
      });
      const body = await json(response);
      expect(response.status).toBe(200);
      expect(body.data).toMatchObject({
        lifecycle: { state: 'disabled' },
        enabled: false,
      });
      expect(catalog.resolveForApply.bind(catalog, 'builtin:coding')).toThrow(
        'not installed and enabled',
      );
    } finally {
      rmSync(projectHome, { recursive: true, force: true });
    }
  });

  test('Kit discovery and lifecycle routes project existing read-only layout primitives', async () => {
    const registry = new StationKitObservabilityRegistry(
      new StationKitObservabilityHost({
        supported_contract_versions: ['1.0'],
        capabilities: ['standard_views', 'resource.open'],
      }),
    );
    const contribution = structuredClone(
      KIT_OBSERVABILITY_CONFORMANCE_VECTORS[0].contribution,
    );
    registry.install({
      contribution: { status: 'supported', contribution, diagnostics: [] },
    });
    const { app } = setup(undefined, registry);

    const listed = await json(await app.request('/kits'));
    expect(listed.data).toEqual([
      expect.objectContaining({
        contributionRef: contribution.metadata.name,
        lifecycle: 'installed',
      }),
    ]);
    const layout = await json(
      await app.request(`/kits/${contribution.metadata.name}/layout`),
    );
    expect(layout.data.component).toBeUndefined();
    expect(layout.data.standardViews).toEqual([
      expect.objectContaining({ readOnly: true }),
    ]);
    expect(
      await app.request(`/kits/${contribution.metadata.name}/disable`, {
        method: 'POST',
      }),
    ).toHaveProperty('status', 200);
    const listedAfterDisable = await json(await app.request('/kits'));
    expect(listedAfterDisable.data[0].lifecycle).toBe('disabled');
    const rejected = await app.request(
      `/kits/${contribution.metadata.name}/actions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'open_resource', approved: false }),
      },
    );
    expect(rejected.status).toBe(403);
  });

  test('rechecks the declared Kit action after an asynchronous approval', async () => {
    const registry = new StationKitObservabilityRegistry(
      new StationKitObservabilityHost({
        supported_contract_versions: ['1.0'],
        capabilities: ['standard_views', 'resource.open'],
      }),
    );
    const contribution = structuredClone(
      KIT_OBSERVABILITY_CONFORMANCE_VECTORS[0].contribution,
    );
    registry.install({
      contribution: { status: 'supported', contribution, diagnostics: [] },
    });
    let approve!: (approved: boolean) => void;
    const approval = new Promise<boolean>((resolve) => {
      approve = resolve;
    });
    let approvalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      approvalStarted = resolve;
    });
    const { app } = setup(undefined, registry, () => {
      approvalStarted();
      return approval;
    });
    const request = app.request(`/kits/${contribution.metadata.name}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent: 'open_resource' }),
    });
    await started;
    const revised = structuredClone(contribution);
    revised.spec.package_ref = 'npm:@example/revised@2.0.0';
    registry.update(contribution.metadata.name, {
      contribution: {
        status: 'supported',
        contribution: revised,
        diagnostics: [],
      },
    });
    approve(true);

    expect(await request).toHaveProperty('status', 409);
  });

  test('a missing catalog entry refuses before installation, unlike a failure inside the installer', async () => {
    const { app } = setup();
    const install = () =>
      app.request('/plugins/install', {
        method: 'POST',
        body: JSON.stringify({ id: 'p1' }),
      });
    vi.mocked(installPluginFromSource).mockClear();
    vi.mocked(resolvePluginRegistryInstall).mockResolvedValueOnce(null);
    const missing = await install();
    expect(missing.status).toBe(404);
    expect(await json(missing)).toMatchObject({
      persisted: false,
      message: "Plugin 'p1' not found in registry",
    });
    expect(installPluginFromSource).not.toHaveBeenCalled();
    vi.mocked(installPluginFromSource).mockRejectedValueOnce(
      new Error('interrupted'),
    );
    const interrupted = await install();
    expect(interrupted.status).toBe(500);
    expect(await json(interrupted)).not.toHaveProperty('persisted');
  });

  test('POST /plugins/install resolves the source and passes the registry id into the install pipeline', async () => {
    const { app } = setup();
    const body = await json(
      await app.request('/plugins/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1' }),
      }),
    );
    expect(body.success).toBe(true);
    expect(resolvePluginRegistryInstall).toHaveBeenCalledWith('p1');
    expect(installPluginFromSource).toHaveBeenCalledWith(
      '/tmp/registry/plugin-one',
      [],
      expect.objectContaining({
        agentsDir: join(registryHome, 'agents'),
        pluginsDir: join(registryHome, 'plugins'),
        projectHomeDir: registryHome,
      }),
      {
        activationSession: expect.any(Object),
        grantSnapshot: { revisionFor: expect.any(Function) },
        dataPolicy: undefined,
        expectedInstallation: undefined,
        registryId: 'p1',
        registryKey: 'test-registry',
        // archive#4288: this route installs on one click with no preview and
        // no prompt, so it declares that it holds no operator decision rather
        // than passing one nobody made. The installer refuses exactly what
        // this route could not have disclosed.
        consent: {
          kind: 'no-operator-decision',
          caller: 'the plugin registry',
        },
      },
    );
  });

  test('POST /plugins/install preserves an installer failure instead of reporting a false success', async () => {
    const { app } = setup();
    vi.mocked(installPluginFromSource).mockResolvedValueOnce({
      success: false,
      message: 'Plugin source was not installed',
    } as never);

    const response = await app.request('/plugins/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'p1' }),
    });
    const body = await json(response);

    expect(response.status).toBe(500);
    expect(body).toMatchObject({
      success: false,
      message: 'Plugin source was not installed',
    });
  });

  /**
   * archive#4309 follow-up, defect 1. The second route that can observe a
   * refused plugin content lock. It answers the same 409, from the same
   * derivation, as the direct install route — two routes describing one
   * refusal differently is how a reader learns to trust neither.
   */
  test('POST /plugins/install answers 409 when a plugin content lock is refused', async () => {
    const { app } = setup();
    vi.mocked(installPluginFromSource).mockRejectedValueOnce(
      new Error("Plugin dependency 'shared-lib' failed to install", {
        cause: new PluginContentLockCycleError([
          '/tmp/plugins/app',
          '/tmp/plugins/shared-lib',
          '/tmp/plugins/app',
        ]),
      }),
    );

    const response = await app.request('/plugins/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'p1' }),
    });
    const body = await json(response);

    expect(response.status).toBe(409);
    expect(body.success).toBe(false);
    expect(body.message).toContain('app');
    expect(body.message).toContain('shared-lib');
    expect(body.lockCycle).toEqual(['app', 'shared-lib']);
  });

  /**
   * #2323 S5: the registry routes are a second way to install or remove a
   * PLUGIN, on both catalog faces, so they refuse Station's internal agent
   * caller exactly as `/api/plugins` does. The principal is bound the way
   * the auth boundary binds it for station-control (that binding is proven
   * end to end in `plugin-person-approval.routes.test.ts`).
   */
  test.each([
    [
      'internal agent caller',
      {
        kind: 'internal' as const,
        credential: 'internal-token',
        authority: undefined,
        source: 'bearer' as const,
        locality: 'home-possession' as const,
      },
    ],
    [
      // Review M5: another Station's delegation grant is not a person.
      'delegated Station',
      {
        kind: 'credential' as const,
        credential: 'delegation-credential',
        authority: 'device-credential' as const,
        deviceId: 'device-delegation',
        deviceKind: 'delegation' as const,
        source: 'bearer' as const,
      },
    ],
  ])(
    '#2323 S5: registry plugin install and removal refuse the %s on every catalog face',
    async (_label, principal) => {
      // Review M1: a plugin-provided layout's removal uninstalls the plugin.
      const pluginLayoutCatalog = {
        getLayout: (id: string) =>
          id === 'plugin-layout'
            ? { id, source: 'plugin', plugin: 'p1' }
            : undefined,
      } as never;
      const { app } = setup(pluginLayoutCatalog);
      const outer = new Hono();
      outer.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
        await next();
      });
      outer.route('/', app);
      vi.mocked(installPluginFromSource).mockClear();
      vi.mocked(uninstallInstalledPlugin).mockClear();

      for (const [method, path, body] of [
        ['POST', '/plugins/install', { id: 'p1' }],
        ['POST', '/agents/install', { id: 'p1' }],
        ['DELETE', '/plugins/p1', undefined],
        ['DELETE', '/agents/p1', undefined],
        ['DELETE', '/layouts/plugin-layout', undefined],
      ] as const) {
        const response = await outer.request(path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        expect({ path, method, status: response.status }).toEqual({
          path,
          method,
          status: 403,
        });
        const refusal = await json(response);
        expect(refusal.code).toBe('person-approval-required');
        if (path.startsWith('/plugins/')) expect(refusal.persisted).toBe(false);
      }
      expect(installPluginFromSource).not.toHaveBeenCalled();
      expect(uninstallInstalledPlugin).not.toHaveBeenCalled();
    },
  );

  test('#2323 S5 review M1: a person removing a plugin-provided layout still reaches the uninstall', async () => {
    const pluginLayoutCatalog = {
      getLayout: (id: string) =>
        id === 'plugin-layout'
          ? { id, source: 'plugin', plugin: 'p1' }
          : undefined,
    } as never;
    const { app } = setup(pluginLayoutCatalog);
    vi.mocked(uninstallInstalledPlugin).mockClear();
    const response = await app.request('/layouts/plugin-layout', {
      method: 'DELETE',
    });
    expect(response.status).not.toBe(403);
    expect(uninstallInstalledPlugin).toHaveBeenCalledWith(
      'p1',
      expect.any(Object),
    );
  });

  /**
   * Authority model v2 §4.3: every removal path forgets the installation's
   * attribution, so a later install starts clean.
   */
  test('removing a plugin through its layout or its agent id clears its install attribution', async () => {
    const pluginLayoutCatalog = {
      getLayout: (id: string) =>
        id === 'plugin-layout'
          ? { id, source: 'plugin', plugin: 'p1' }
          : undefined,
    } as never;
    const { app } = setup(pluginLayoutCatalog);
    // Each path is checked and reported, so a removal path that forgets to
    // clear the attribution shows by name.
    const outcomes: string[] = [];
    for (const path of ['/layouts/plugin-layout', '/agents/p1']) {
      await recordPluginInstallAttribution(
        registryHome,
        ['p1'],
        LOCAL_OPERATOR_PRINCIPAL_ID,
      );
      const response = await app.request(path, { method: 'DELETE' });
      outcomes.push(
        `${path} ${response.status} ${readPluginInstallAttributions(registryHome)('p1').installedBy}`,
      );
    }
    expect(outcomes).toEqual([
      '/layouts/plugin-layout 200 null',
      '/agents/p1 200 null',
    ]);
  });

  test('a missing installation is refused before removal, even when a later error has the same wording', async () => {
    const { app } = setup();
    const actual = await vi.importActual<
      typeof import('../../../services/plugins/plugin-install-transaction.js')
    >('../../../services/plugins/plugin-install-transaction.js');
    const remove = () => app.request('/plugins/missing', { method: 'DELETE' });
    vi.mocked(uninstallInstalledPlugin).mockImplementationOnce(
      actual.uninstallInstalledPlugin,
    );
    const missing = await remove();
    expect(missing.status).toBe(404);
    expect(await json(missing)).toMatchObject({
      persisted: false,
      message: 'Plugin not found',
    });
    vi.mocked(uninstallInstalledPlugin).mockRejectedValueOnce(
      new Error('Plugin not found'),
    );
    expect(await json(await remove())).not.toHaveProperty('persisted');
  });

  test('DELETE /plugins/:id removes the installed plugin through the shared lifecycle path', async () => {
    const { app } = setup();
    const body = await json(
      await app.request('/plugins/p1', { method: 'DELETE' }),
    );
    expect(body.success).toBe(true);
    expect(uninstallInstalledPlugin).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({
        agentsDir: join(registryHome, 'agents'),
        pluginsDir: join(registryHome, 'plugins'),
        projectHomeDir: registryHome,
      }),
    );
  });

  /**
   * #765 D1. A JSON-manifest registry serves its plugin catalog through the
   * agent-registry face too, and this route used to answer a plugin id with
   * the provider's raw tree copy: no buildPlugin, no consent gate, no
   * `plugins:installed` event. The tree landed without `dist/bundle.js`, so
   * every layout component the plugin declared rendered as "Unsupported
   * layout tab" forever while the install reported success. Any id the
   * plugin registry resolves must take the one complete install pipeline.
   */
  test('POST /agents/install routes a registry plugin id through the consent-gated plugin pipeline, never the raw provider copy', async () => {
    const { app } = setup();
    vi.mocked(installPluginFromSource).mockClear();
    __agentProvider.install.mockClear();

    const body = await json(
      await app.request('/agents/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1' }),
      }),
    );

    expect(body.success).toBe(true);
    expect(__agentProvider.install).not.toHaveBeenCalled();
    expect(installPluginFromSource).toHaveBeenCalledWith(
      '/tmp/registry/plugin-one',
      [],
      expect.objectContaining({ pluginsDir: join(registryHome, 'plugins') }),
      {
        activationSession: expect.any(Object),
        grantSnapshot: { revisionFor: expect.any(Function) },
        dataPolicy: undefined,
        expectedInstallation: undefined,
        registryId: 'p1',
        registryKey: 'test-registry',
        // No decision travelled with this request, and the route says so
        // rather than passing one nobody made — the installer then refuses a
        // plugin contributing code, instead of half-installing it.
        consent: {
          kind: 'no-operator-decision',
          caller: 'the plugin registry',
        },
      },
    );
  });

  test('POST /agents/install falls back to the agent provider for an id the plugin registry does not resolve', async () => {
    const { app } = setup();
    vi.mocked(resolvePluginRegistryInstall).mockResolvedValueOnce(null);
    vi.mocked(installPluginFromSource).mockClear();
    __agentProvider.install.mockClear();

    const body = await json(
      await app.request('/agents/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'plain-agent' }),
      }),
    );

    expect(body.success).toBe(true);
    expect(__agentProvider.install).toHaveBeenCalledWith('plain-agent');
    expect(installPluginFromSource).not.toHaveBeenCalled();
  });

  test('registry plugin installs forward the operator decision from the preview (both catalog faces)', async () => {
    const applyConfigurationMutation = vi.fn(
      async (
        operation,
        _options?: Parameters<AgentConfigurationMutationRunner>[1],
      ) => operation(vi.fn(), { status: 'applied' }),
    );
    const { app } = setup(
      undefined,
      undefined,
      undefined,
      applyConfigurationMutation,
    );
    const consent = {
      permissions: ['navigation.dock'],
      contentDigest: 'sha256:abc',
      dependencies: [],
    };

    for (const route of ['/agents/install', '/plugins/install']) {
      vi.mocked(installPluginFromSource).mockClear();
      const body = await json(
        await app.request(route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'p1', consent, skip: ['layout:demo'] }),
        }),
      );
      expect(body.success).toBe(true);
      expect(installPluginFromSource).toHaveBeenCalledWith(
        '/tmp/registry/plugin-one',
        ['layout:demo'],
        expect.anything(),
        {
          activationSession: expect.any(Object),
          grantSnapshot: { revisionFor: expect.any(Function) },
          dataPolicy: undefined,
          expectedInstallation: undefined,
          registryId: 'p1',
          registryKey: 'test-registry',
          consent: { kind: 'operator-decision', ...consent },
        },
      );
    }
    expect(
      applyConfigurationMutation.mock.calls.map((call) => call[1]),
    ).toEqual([
      { rediscoverSkills: true, pluginActivation: expect.any(Object) },
      { rediscoverSkills: true, pluginActivation: expect.any(Object) },
    ]);
    expect(
      applyConfigurationMutation.mock.calls.at(-1)?.[1]?.pluginActivation,
    ).toBe(
      vi.mocked(installPluginFromSource).mock.calls[0]?.[3]?.activationSession,
    );
  });

  test('a consent refusal answers 400 with the refusal sentence, on both catalog faces', async () => {
    const { app } = setup();
    for (const route of ['/agents/install', '/plugins/install']) {
      vi.mocked(installPluginFromSource).mockRejectedValueOnce(
        new PluginConsentRefusedError({
          pluginName: 'getting-started-starter',
          reason: 'undisclosed-contributions',
          message:
            "Plugin 'getting-started-starter' contributes entrypoint, layout — install it from a preview.",
        }),
      );
      const response = await app.request(route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1' }),
      });
      const body = await json(response);
      expect(response.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.message).toContain('getting-started-starter');
      expect(body.consent.reason).toBe('undisclosed-contributions');
      expect(body.persisted).toBe(false);
    }
  });

  test('a trust refusal after a dependency mutation makes no claim about what was stored', async () => {
    const { app } = setup();
    const install = () =>
      app.request('/plugins/install', {
        method: 'POST',
        body: JSON.stringify({ id: 'p1' }),
      });
    const refusal = new PluginInstallTrustRefused('missing-inclusion-proof');
    vi.mocked(installPluginFromSource).mockRejectedValueOnce(refusal);
    expect(await json(await install())).toMatchObject({ persisted: false });
    vi.mocked(installPluginFromSource).mockImplementationOnce(
      async (_source, _skip, deps) => {
        deps.beginConfigurationMutation?.();
        throw refusal;
      },
    );
    const after = await install();
    expect(after.status).toBe(409);
    expect(await json(after)).not.toHaveProperty('persisted');
  });

  test('#2998: install trust refusals keep their status and code on both catalog faces', async () => {
    const { app } = setup();
    const cases = [
      [
        new PluginInstallTrustRefused('missing-inclusion-proof'),
        409,
        'plugin-install-trust-refused',
      ],
      [new PluginTrustRecordNewerError('p1'), 409, 'plugin-trust-record-newer'],
      [
        new PluginTrustRecordsUnavailableError(
          '/tmp/home/plugin-trust.json',
          'unreadable',
        ),
        503,
        'plugin-trust-records-unavailable',
      ],
    ] as const;
    for (const route of ['/agents/install', '/plugins/install'])
      for (const [error, status, code] of cases) {
        vi.mocked(installPluginFromSource).mockRejectedValueOnce(error);
        const response = await app.request(route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'p1' }),
        });
        const body = await json(response);
        expect({ route, status: response.status, code: body.code }).toEqual({
          route,
          status,
          code,
        });
        expect(body.success).toBe(false);
        expect(JSON.stringify(body)).not.toContain('/tmp/home');
        expect(body.persisted).toBe(false);
      }
  });

  test('DELETE /agents/:id removes a registry plugin through the shared uninstall, not the raw provider delete', async () => {
    const { app } = setup();
    vi.mocked(uninstallInstalledPlugin).mockClear();
    __agentProvider.uninstall.mockClear();

    const body = await json(
      await app.request('/agents/p1', { method: 'DELETE' }),
    );

    expect(body.success).toBe(true);
    expect(__agentProvider.uninstall).not.toHaveBeenCalled();
    expect(uninstallInstalledPlugin).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ pluginsDir: join(registryHome, 'plugins') }),
    );
  });

  test('DELETE /agents/:id falls back to the agent provider for a non-plugin id', async () => {
    const { app } = setup();
    vi.mocked(isRegistryPluginRemovalTarget).mockResolvedValueOnce(false);
    vi.mocked(uninstallInstalledPlugin).mockClear();
    __agentProvider.uninstall.mockClear();

    const body = await json(
      await app.request('/agents/plain-agent', { method: 'DELETE' }),
    );

    expect(body.success).toBe(true);
    expect(__agentProvider.uninstall).toHaveBeenCalledWith('plain-agent');
    expect(uninstallInstalledPlugin).not.toHaveBeenCalled();
  });

  test("GET /skills returns the registry providers' available skills", async () => {
    const { app } = setup();
    const body = await json(await app.request('/skills'));
    expect(body).toMatchObject({
      success: true,
      data: [
        {
          catalog: expect.objectContaining({ itemId: 's1' }),
          displayName: 'Skill 1',
          description: 'A skill',
        },
      ],
    });
  });

  test('POST /skills/install installs into the project home, then reloads skills', async () => {
    const { app, skillService, reloadSkills } = setup();
    const response = await app.request('/skills/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 's1' }),
    });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ success: true });
    expect(skillService.installSkill).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^catalog\./),
      registryHome,
      undefined,
      undefined,
      expect.any(Function),
    );
    expect(reloadSkills).toHaveBeenCalledOnce();
  });

  test('DELETE /skills/:id removes from the project home, then reloads skills', async () => {
    const { app, skillService, reloadSkills } = setup();
    const response = await app.request('/skills/s1', { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ success: true });
    expect(skillService.removeSkill).toHaveBeenCalledExactlyOnceWith(
      's1',
      registryHome,
    );
    expect(reloadSkills).toHaveBeenCalledOnce();
  });

  test('registry removal preserves the ownership refusal and does not reload', async () => {
    const { app, skillService, reloadSkills } = setup();
    const details = {
      reason: 'served-in-place',
      detail: 'A plugin serves it in place.',
      packageDirectory: '/plugins/acme',
    };
    skillService.removeSkill.mockResolvedValueOnce({
      success: false,
      reason: 'not-owned',
      message: details.detail,
      writeRefusal: details,
    });
    const response = await app.request('/skills/s1', { method: 'DELETE' });
    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({
      success: false,
      code: 'skill-not-owned',
      message: details.detail,
      details,
    });
    expect(reloadSkills).not.toHaveBeenCalled();
  });

  test('POST /skills/:id/update refuses an unprovenanced package without deleting it', async () => {
    const { app, skillService, reloadSkills } = setup();
    const response = await app.request('/skills/s1/update', { method: 'POST' });
    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({
      success: false,
      message: 'Installed skill has no matching marketplace provenance.',
    });
    expect(skillService.removeSkill).not.toHaveBeenCalled();
    expect(skillService.installSkill).not.toHaveBeenCalled();
    expect(reloadSkills).not.toHaveBeenCalled();
  });

  test('GET /skills/:id/content returns { success, data: string }', async () => {
    const { app } = setup();
    const body = await json(await app.request('/skills/s1/content'));
    expect(body.success).toBe(true);
    expect(typeof body.data).toBe('string');
  });
});
