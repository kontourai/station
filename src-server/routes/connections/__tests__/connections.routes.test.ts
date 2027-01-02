import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { settledRows } from '../../../__test-utils__/settled-rows.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  adoptNativeEngineConnection,
  loadOrCreateAgentRegistry,
  materializeEngineAgent,
  registerEngineConnection,
  saveNativeEngineConnection,
  unregisterEngineConnection,
} from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { CodexAdapter } from '../../../providers/adapters/codex-adapter.js';
import { OllamaLLMProvider } from '../../../providers/llm/ollama-provider.js';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { browserCodeLoginManager } from '../../../services/connections/browser-code-login.js';
import { ModelSelectionRequiredError } from '../../../services/connections/connection-service.js';
import { deviceCodeLoginManager } from '../../../services/connections/device-code-login.js';
import { ProviderService } from '../../../services/connections/provider-service.js';
import type { FeaturePreviewSelector } from '../../../services/feature-previews/feature-preview-registry.js';
import { createLogger } from '../../../utils/logger.js';
import { createConfigRoutes } from '../../system/config.js';
import { createConnectionRoutes } from '../connections.js';

const makeTempDir = trackTempDirs();

function createMockConnectionService() {
  const connections = [
    {
      id: 'bedrock-model',
      kind: 'model' as const,
      type: 'bedrock',
      name: 'Bedrock',
      enabled: true,
      description: 'AWS Bedrock models',
      capabilities: ['llm'],
      config: {},
      status: 'ready' as const,
      prerequisites: [],
      lastCheckedAt: null,
    },
    {
      id: engineConnectionId('claude'),
      kind: 'agent',
      type: 'claude',
      name: 'Claude Runtime',
      enabled: true,
      description: 'Claude Agent SDK',
      capabilities: ['agent-runtime'],
      config: {},
      status: 'ready' as const,
      prerequisites: [],
      lastCheckedAt: null,
      setup: { state: 'ready', detected: true, configured: true },
    } satisfies AgentConnectionView,
  ];

  return {
    listConnections: vi.fn().mockResolvedValue(connections),
    listModelConnections: vi.fn().mockResolvedValue([connections[0]]),
    savedModelProviders: vi.fn(() => [
      { id: connections[0]!.id, settings: 'saved' },
    ]),
    askModelProvider: vi.fn().mockResolvedValue({}),
    describeModelProvider: vi.fn(() => connections[0]),
    accountsInUse: vi.fn().mockResolvedValue(new Map()),
    listRuntimeConnections: vi.fn().mockResolvedValue([connections[1]]),
    listRuntimeConnectionCatalog: vi.fn().mockResolvedValue([connections[1]]),
    listLaunchableModelInventory: vi.fn().mockResolvedValue({
      schemaVersion: 'station.model-inventory/v2',
      observedAt: '2026-07-19T13:00:00.000Z',
      models: [],
      diagnostics: [],
    }),
    getFleetContributionManifest: vi.fn().mockResolvedValue({
      schemaVersion: 'station.fleet-contribution/v1',
      projectedAt: '2026-08-01T10:00:01.000Z',
      sourceObservedAt: '2026-08-01T10:00:00.000Z',
      participation: 'disabled',
      models: [],
      diagnostics: [],
    }),
    getConnection: vi.fn(
      async (id: string) =>
        connections.find((connection) => connection.id === id) ?? null,
    ),
    readConnection: vi.fn(async (id: string) => {
      const connection = connections.find((candidate) => candidate.id === id);
      return connection
        ? { status: 'found' as const, connection }
        : { status: 'absent' as const };
    }),
    saveConnection: vi.fn(async (connection: any) => connection),
    deleteConnection: vi.fn().mockResolvedValue(undefined),
    testConnection: vi
      .fn()
      .mockResolvedValue({ healthy: true, status: 'ready', prerequisites: [] }),
    smokeConnection: vi.fn().mockResolvedValue({
      evidenceVersion: 1,
      level: 'smoke-passed',
      observedAt: '2026-07-13T20:00:00.000Z',
      freshness: 'fresh',
      summary: 'A bounded chat smoke completed successfully.',
      smoke: { status: 'passed', freshness: 'fresh', turnLimit: 1 },
    }),
    readQuotaSnapshot: vi.fn().mockResolvedValue({
      kind: 'unavailable',
      reason: 'unsupported-provider',
    }),
  };
}

describe('Connection Routes', () => {
  test('projects a registered missing native engine and remembers its removal', async () => {
    const loader = new ConfigLoader({
      projectHomeDir: makeTempDir('station-engine-origin-'),
      watchFiles: false,
    });
    await adoptNativeEngineConnection(loader, 'muse');
    await registerEngineConnection(loader, 'codex');
    const load = vi.fn(() => loadOrCreateAgentRegistry(loader));
    const adapters = ['codex', 'muse'].map((id) => ({
      provider: id,
      metadata: { displayName: id, capabilities: ['agent-runtime'] },
      getPrerequisites: async () => [
        {
          id: `${id}-cli`,
          name: id,
          description: id,
          category: 'required',
          status: id === 'muse' ? 'missing' : 'installed',
        },
      ],
    }));
    const service = createConnectionServiceForTest(
      { listProviderConnections: () => [] },
      () => adapters,
      async () => [],
      () => ({}),
      () => loader.loadAppConfig(),
      (updates: never) => loader.updateAppConfig(updates),
      undefined,
      undefined,
      [],
      (mutate: never) => loader.mutateAppConfig(mutate),
      {
        load,
        register: (id: string) => registerEngineConnection(loader, id),
        unregister: (id: string) => unregisterEngineConnection(loader, id),
      },
    );
    const app = createConnectionRoutes(service);
    const rows = (await settledRows(app, '/agents')).data;
    expect(rows).toHaveLength(2);
    expect(rows.find((row: { id: string }) => row.id === 'muse')).toMatchObject(
      {
        addedBy: 'station',
        setup: { state: 'configured', detected: false },
      },
    );
    expect(
      rows.find((row: { id: string }) => row.id === 'codex'),
    ).not.toHaveProperty('addedBy');
    load.mockClear();
    await app.request('/agents');
    expect(load).toHaveBeenCalledTimes(1);

    const removed = await app.request('/muse', { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(await loadOrCreateAgentRegistry(loader)).toMatchObject({
      declinedEngineConnections: ['muse'],
    });
    expect(await adoptNativeEngineConnection(loader, 'muse')).toBe('declined');
    loader.dispose();
  });

  // #5832: the native engine save holds the registry from its collision check
  // through the settings write to the registration.
  test('a peer registering a native engine during its save waits, so the settings are written once and never put back', async () => {
    const home = makeTempDir('station-connection-native-lock-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    try {
      await loadOrCreateAgentRegistry(loader);
      const settingsWrites: unknown[] = [];
      let peer: Promise<unknown> | undefined;
      const service = createConnectionServiceForTest(
        {
          listProviderConnections: () => [],
          saveProviderConnection: vi.fn(),
          deleteProviderConnection: vi.fn(),
          checkHealth: vi.fn(async () => true),
        },
        () => [new CodexAdapter()],
        async () => [],
        () => ({ connections: [] }),
        () => loader.loadAppConfig(),
        (updates: Parameters<ConfigLoader['updateAppConfig']>[0]) =>
          loader.updateAppConfig(updates),
        undefined,
        undefined,
        [],
        async (mutate: Parameters<ConfigLoader['mutateAppConfig']>[0]) => {
          // A peer registers the same id under another source once the save
          // has read the registry and begun writing the settings.
          // Settled into a value at once, so its refusal is never unhandled.
          peer ??= registerEngineConnection(loader, 'codex', {
            kind: 'user-acp',
          }).then(
            () => 'registered',
            (error: unknown) => error,
          );
          await new Promise((resolve) => setTimeout(resolve, 150));
          const saved = await loader.mutateAppConfig(mutate);
          settingsWrites.push(saved.agentConnections);
          return saved;
        },
        {
          load: () => loadOrCreateAgentRegistry(loader),
          register: (id: ReturnType<typeof engineConnectionId>) =>
            registerEngineConnection(loader, id),
          unregister: (id: ReturnType<typeof engineConnectionId>) =>
            unregisterEngineConnection(loader, id),
          saveNative: (
            id: ReturnType<typeof engineConnectionId>,
            writeSettings: () => Promise<void>,
          ) => saveNativeEngineConnection(loader, id, writeSettings),
        },
      );
      const app = withOperatorPrincipal(createConnectionRoutes(service));

      const response = await app.request('/codex', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'codex',
          kind: 'agent',
          type: 'codex',
          name: 'Codex',
          enabled: false,
          description: '',
          capabilities: ['agent-runtime'],
          config: { defaultModel: 'fixture-model' },
        }),
      });

      expect(response.status, await response.text()).toBe(200);
      expect(settingsWrites).toEqual([
        {
          codex: expect.objectContaining({
            enabled: false,
            config: expect.objectContaining({ defaultModel: 'fixture-model' }),
          }),
        },
      ]);
      expect(await peer).toMatchObject({
        code: 'ENGINE_CONNECTION_BINDING_COLLISION',
      });
      expect(
        (await loadOrCreateAgentRegistry(loader)).engineConnections,
      ).toEqual([{ id: 'codex', source: { kind: 'native' } }]);
    } finally {
      loader.dispose();
    }
  });

  test('engine inventory hides environment values and changing the default model keeps them', async () => {
    const home = makeTempDir('station-connection-env-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    const originalEnv = {
      DEMO_TOKEN: 'fixture-original-value',
      EMPTY_MASK: '',
    };
    const readDisk = () =>
      JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf8'))
        .agentConnections.codex.config;
    try {
      await loadOrCreateAgentRegistry(loader);
      await loader.updateAppConfig({
        agentConnections: {
          codex: { enabled: false, config: { env: originalEnv } },
        },
      });
      const service = createConnectionServiceForTest(
        {
          listProviderConnections: () => [],
          saveProviderConnection: vi.fn(),
          deleteProviderConnection: vi.fn(),
          checkHealth: vi.fn(async () => true),
        },
        () => [new CodexAdapter()],
        async () => [],
        () => ({ connections: [] }),
        () => loader.loadAppConfig(),
        (updates: Parameters<ConfigLoader['updateAppConfig']>[0]) =>
          loader.updateAppConfig(updates),
        undefined,
        undefined,
        [],
        undefined,
        {
          load: () => loadOrCreateAgentRegistry(loader),
          register: (id: ReturnType<typeof engineConnectionId>) =>
            registerEngineConnection(loader, id),
          unregister: (id: ReturnType<typeof engineConnectionId>) =>
            unregisterEngineConnection(loader, id),
        },
      );
      const app = withOperatorPrincipal(createConnectionRoutes(service));
      const absent = await app.request('/codex');
      expect(absent.status, await absent.text()).toBe(404);
      const unregistered = await app.request('/codex', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'codex',
          kind: 'agent',
          type: 'codex',
          name: 'Codex',
          enabled: false,
          description: '',
          capabilities: ['agent-runtime'],
          config: { envConfigured: ['DEMO_TOKEN'] },
        }),
      });
      expect(unregistered.status).toBe(400);
      expect((await json(unregistered)).error).toMatch(
        /Saved environment values could not be restored/,
      );
      expect(readDisk().env).toEqual(originalEnv);
      expect((await app.request('/codex')).status).toBe(404);
      await registerEngineConnection(loader, engineConnectionId('codex'));
      for (const path of ['/', '/codex', '/agents', '/agents/catalog']) {
        const response = await app.request(path);
        const body = await json(response);
        expect(response.status, path).toBe(200);
        expect(JSON.stringify(body), path).not.toContain(
          originalEnv.DEMO_TOKEN,
        );
        const row = Array.isArray(body.data)
          ? body.data.find((value: { id: string }) => value.id === 'codex')
          : body.data;
        expect(row, path).toMatchObject({
          id: 'codex',
          config: { envConfigured: ['DEMO_TOKEN', 'EMPTY_MASK'] },
        });
        expect(row.config, path).not.toHaveProperty('env');
      }
      let connection = (await json(await app.request('/codex'))).data;
      const save = async (config: Record<string, unknown>, secret: string) => {
        const response = await app.request('/codex', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...connection,
            config,
          }),
        });
        const result = await json(response);
        expect(response.status).toBe(200);
        expect(JSON.stringify(result)).not.toContain(secret);
        connection = result.data;
      };
      await save(
        { ...connection.config, defaultModel: 'fixture-model' },
        originalEnv.DEMO_TOKEN,
      );
      expect(connection.config.defaultModel).toBe('fixture-model');
      expect(readDisk()).toMatchObject({
        defaultModel: 'fixture-model',
        env: originalEnv,
      });
      expect(readDisk()).not.toHaveProperty('envConfigured');
      const refusedEdits = [
        { env: { NODE_OPTIONS: '--no-warnings' } },
        { env: { ANTHROPIC_BEDROCK_BASE_URL: 'https://example.invalid' } },
        { env: { HOME: '/fixture-home' } },
        { env: { EMPTY_MASK: 'different-value' } },
        { configHome: '/fixture-config' },
        { useAppHome: true },
        { proxyConnectionId: 'fixture-proxy' },
      ];
      const refuse = async (
        config: Record<string, unknown>,
        error: RegExp,
        type = connection.type,
      ) => {
        const response = await app.request('/codex', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...connection, type, config }),
        });
        expect(response.status, JSON.stringify(config)).toBe(400);
        expect((await json(response)).error).toMatch(error);
        expect(readDisk().env).toEqual(originalEnv);
      };
      for (const edit of refusedEdits) {
        await refuse(
          { ...connection.config, ...edit },
          /Enter the environment values again/,
        );
      }
      await refuse(
        { envConfigured: ['MISSING_TOKEN'] },
        /Saved environment values could not be restored/,
      );
      await refuse(
        connection.config,
        /Saved environment values could not be restored/,
        'claude',
      );
      // Explicitly resending an identical value while keeping another is safe.
      await save(
        { ...connection.config, env: { EMPTY_MASK: '' } },
        originalEnv.DEMO_TOKEN,
      );
      expect(readDisk().env).toEqual(originalEnv);
      const replacement = 'fixture-replacement-value';
      await save(
        {
          ...connection.config,
          envConfigured: ['DEMO_TOKEN'],
          env: { DEMO_TOKEN: replacement },
        },
        replacement,
      );
      expect(readDisk().env).toEqual({ DEMO_TOKEN: replacement });
      expect(readDisk()).not.toHaveProperty('envConfigured');
      await save({ ...connection.config, envConfigured: [] }, replacement);
      expect(readDisk()).not.toHaveProperty('env');
      expect(readDisk()).not.toHaveProperty('envConfigured');
    } finally {
      loader.dispose();
    }
  });

  test.each(['/api/connections/codex', '/config/app'])(
    '%s protects kept environment values and gates executable settings',
    async (path) => {
      const home = makeTempDir('station-engine-launch-route-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      const readDisk = () =>
        JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf8'))
          .agentConnections.codex.config;
      const program = join(home, 'selected-program.exe');
      const kept = 'fixture-original-key';
      const added = 'fixture-added-key';
      const replaced = 'fixture-replaced-key';
      const edited = 'fixture-routing-value';
      const routing = 'https://example.invalid';
      const originalEnv = {
        ENGINE_TOKEN: kept,
        ANTHROPIC_BASE_URL: routing,
        RETIRED: '',
      };
      const logger = createLogger({ name: 'engine-launch-route-test' });
      const log = [
        vi.spyOn(logger, 'info'),
        vi.spyOn(logger, 'warn'),
        vi.spyOn(logger, 'error'),
      ];
      const service = createConnectionServiceForTest(
        {
          listProviderConnections: () => [],
          saveProviderConnection: vi.fn(),
          deleteProviderConnection: vi.fn(),
          checkHealth: vi.fn(async () => true),
        },
        () => [new CodexAdapter()],
        async () => [],
        () => ({ connections: [] }),
        () => loader.loadAppConfig(),
        (updates: Parameters<ConfigLoader['updateAppConfig']>[0]) =>
          loader.updateAppConfig(updates),
        undefined,
        undefined,
        [],
        undefined,
        {
          load: () => loadOrCreateAgentRegistry(loader),
          register: (id: ReturnType<typeof engineConnectionId>) =>
            registerEngineConnection(loader, id),
          unregister: (id: ReturnType<typeof engineConnectionId>) =>
            unregisterEngineConnection(loader, id),
        },
      );
      const app = new Hono();
      app.use('*', async (c, next) => {
        const grant = c.req.header('x-fixture-grant');
        if (grant === 'device' || grant === 'exec') {
          setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
            kind: 'credential',
            credential: 'paired',
            authority: undefined,
            deviceId: 'paired',
            deviceKind: 'device',
            source: 'bearer',
          });
          setGrantedPairingScope(
            c,
            grant === 'exec'
              ? 'orchestration:read orchestration:operate coding:exec'
              : 'orchestration:read orchestration:operate',
          );
        }
        await next();
      });
      // The `engine-launch-settings` Feature Preview, on unless a step turns it
      // off. Both routes read it at each write.
      const preview = { enabled: true };
      const engineLaunchPreview: FeaturePreviewSelector = {
        select: (branches) =>
          preview.enabled ? branches.enabled() : branches.disabled(),
      };
      app.route(
        '/api/connections',
        createConnectionRoutes(service, { engineLaunchPreview }),
      );
      // Sixteen optional parameters sit between the logger and the preview.
      const configArguments = [
        loader,
        logger,
        ...Array.from({ length: 16 }, () => undefined),
        engineLaunchPreview,
      ] as unknown as Parameters<typeof createConfigRoutes>;
      app.route('/config', createConfigRoutes(...configArguments));
      const routes = withOperatorPrincipal(app);
      const send = async (
        config: Record<string, unknown>,
        grant = 'operator',
        status = 200,
        label = '',
        kind = 'agent',
      ) => {
        const response = await routes.request(path, {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            'x-fixture-grant': grant,
          },
          body: JSON.stringify(
            path === '/config/app'
              ? { agentConnections: { codex: { enabled: false, config } } }
              : {
                  id: 'codex',
                  kind,
                  type: 'codex',
                  name: 'Codex',
                  enabled: false,
                  description: '',
                  capabilities: ['agent-runtime'],
                  config,
                },
          ),
        });
        const result = await json(response);
        expect(response.status, label || JSON.stringify(result)).toBe(status);
        for (const value of [kept, added, replaced, edited, routing])
          expect(JSON.stringify(result)).not.toContain(value);
        if (status !== 200) return result;
        const view =
          path === '/config/app'
            ? result.data.agentConnections.codex.config
            : result.data.config;
        expect(view).not.toHaveProperty('env');
        return view;
      };
      try {
        await loadOrCreateAgentRegistry(loader);
        if (path === '/api/connections/codex') {
          await loader.updateAppConfig({
            agentConnections: {
              codex: { enabled: false, config: { binaryPath: program } },
            },
          });
          const denied = await send(
            {},
            'device',
            403,
            'clear a program on an engine before it is added',
          );
          expect(denied.code).toBe('command-not-granted');
          expect(readDisk().binaryPath).toBe(program);
        }
        await loader.updateAppConfig({
          agentConnections: {
            codex: { enabled: false, config: { env: originalEnv } },
          },
        });
        await registerEngineConnection(loader, engineConnectionId('codex'));
        const envConfigured = Object.keys(originalEnv);
        for (const name of [
          'NODE_OPTIONS',
          'ANTHROPIC_BASE_URL',
          'OPENAI_BASE_URL',
          'HOME',
          'XDG_CONFIG_HOME',
          'APPDATA',
          'HTTPS_PROXY',
          'NODE_EXTRA_CA_CERTS',
          'CURL_CA_BUNDLE',
          'CLAUDE_CODE_USE_BEDROCK',
          'PATH',
          'BASH_ENV',
          'GOOGLE_APPLICATION_CREDENTIALS_FILE',
          'ANTHROPIC_CUSTOM_HEADERS',
          'HTTPS_PROXY_TOKEN',
          'NODE_OPTIONS_KEY',
          'BASE_URL_SECRET',
          'https_proxy_token',
          'Node_Options_Key',
          'NОDE_OPTIONS_KEY',
          'OPENAI_API_KEY ',
          ' OPENAI_API_KEY',
          'OPENAI_API_KEY\n',
        ]) {
          const refused = await send(
            { envConfigured, env: { [name]: edited } },
            'operator',
            400,
            name,
          );
          expect(refused.error).toMatch(/Enter the environment values again/);
          expect(readDisk().env, name).toEqual(originalEnv);
        }

        const denied = await send(
          { binaryPath: program, envConfigured },
          'device',
          403,
        );
        expect(denied.code).toBe('command-not-granted');
        const envDenied = await send(
          { envConfigured, env: { NODE_OPTIONS: edited } },
          'device',
          403,
        );
        expect(envDenied.code).toBe('command-not-granted');
        if (path === '/api/connections/codex') {
          const legacy = await send(
            { binaryPath: program, envConfigured },
            'device',
            403,
            'authorize the legacy runtime kind',
            'runtime',
          );
          expect(legacy.code).toBe('command-not-granted');
        }
        expect(readDisk().env).toEqual(originalEnv);
        expect(readDisk()).not.toHaveProperty('binaryPath');

        const addition = await send(
          {
            envConfigured,
            env: { OPENAI_API_KEY: added },
          },
          'device',
          200,
          'add credential with values kept',
        );
        expect(addition.envConfigured).toEqual(
          expect.arrayContaining([...envConfigured, 'OPENAI_API_KEY']),
        );
        expect(readDisk().env).toEqual({
          ...originalEnv,
          OPENAI_API_KEY: added,
        });
        await send(
          {
            envConfigured: [...envConfigured, 'OPENAI_API_KEY'],
            env: { OPENAI_API_KEY: replaced },
          },
          'device',
          200,
          'replace credential with values kept',
        );
        expect(readDisk().env).toEqual({
          ...originalEnv,
          OPENAI_API_KEY: replaced,
        });
        await send({ envConfigured }, 'device');
        expect(readDisk().env).toEqual(originalEnv);

        const removal = await send(
          { envConfigured: ['ENGINE_TOKEN', 'RETIRED'] },
          'operator',
          400,
          'remove a routing variable while keeping saved values',
        );
        expect(removal.error).toMatch(/Enter the environment values again/);
        expect(readDisk().env).toEqual(originalEnv);
        await send({ env: { ENGINE_TOKEN: kept, RETIRED: '' } }, 'exec');
        expect(readDisk().env).toEqual({ ENGINE_TOKEN: kept, RETIRED: '' });
        await send({ envConfigured: ['ENGINE_TOKEN'] }, 'device');
        expect(readDisk().env).toEqual({ ENGINE_TOKEN: kept });

        const retained = await send(
          { binaryPath: program, envConfigured: ['ENGINE_TOKEN'] },
          'exec',
          400,
          'change program path while keeping saved values',
        );
        expect(retained.error).toMatch(/Enter the environment values again/);
        expect(readDisk().env).toEqual({ ENGINE_TOKEN: kept });
        expect(readDisk()).not.toHaveProperty('binaryPath');
        const invalid = await send({ binaryPath: 'relative' }, 'exec', 400);
        expect(invalid.error).toMatch(/Enter the full path/);

        const pin = (isLocked: boolean) => {
          const managed = parseManagedPolicyDocument({
            schemaVersion: 1,
            organization: 'Acme',
            limits: {
              engines: {
                instances: {
                  codex: { locked: isLocked, binaryPath: program },
                },
              },
            },
          });
          if (!managed.ok) throw new Error(JSON.stringify(managed.problems));
          installManagedEngineLimits({
            document: managed.document,
            summary: summarizeManagedPolicy(managed.document),
          });
        };
        // A locked pin owns the program: the user's own choice is refused.
        pin(true);
        const locked = await send({ binaryPath: program }, 'exec', 403);
        expect(locked.code).toBe('managed_setting_locked');
        expect(readDisk()).not.toHaveProperty('binaryPath');
        installManagedEngineLimits(null);

        // An unlocked pin only fills what the user left unset, so the user's
        // own program still saves, and still needs command authority.
        pin(false);
        const unlockedDenied = await send(
          { binaryPath: program },
          'device',
          403,
        );
        expect(unlockedDenied.code).toBe('command-not-granted');
        expect(readDisk()).not.toHaveProperty('binaryPath');
        const unlocked = await send(
          { binaryPath: program, envConfigured: [] },
          'exec',
        );
        expect(unlocked.binaryPath).toBe(program);
        expect(readDisk().binaryPath).toBe(program);
        installManagedEngineLimits(null);

        const change = await send(
          { binaryPath: program, envConfigured: [] },
          'exec',
        );
        expect(change.binaryPath).toBe(program);
        expect(readDisk()).not.toHaveProperty('env');
        const clearDenied = await send({}, 'device', 403);
        expect(clearDenied.code).toBe('command-not-granted');
        expect(readDisk().binaryPath).toBe(program);
        await send(
          { env: { ENGINE_TOKEN: kept, NODE_OPTIONS: edited } },
          'exec',
        );
        expect(readDisk().env).toEqual({
          ENGINE_TOKEN: kept,
          NODE_OPTIONS: edited,
        });
        expect(readDisk()).not.toHaveProperty('binaryPath');

        // An invalid program saved by hand reads back as '' and is sent back
        // unchanged with the rest of the engine's settings. That is not a new
        // program choice, so it passes without command authority, even though
        // a new empty or invalid path is refused (400 above).
        await loader.updateAppConfig({
          agentConnections: {
            codex: {
              enabled: false,
              config: { binaryPath: 'relative', env: { ENGINE_TOKEN: kept } },
            },
          },
        });
        await send(
          { binaryPath: '', envConfigured: ['ENGINE_TOKEN'] },
          'device',
          200,
          'send an invalid saved program back unchanged',
        );
        expect(readDisk().env).toEqual({ ENGINE_TOKEN: kept });
        // Unchanged means unchanged: the invalid choice that kept the engine
        // from starting is still saved, not quietly replaced by a search.
        expect(readDisk().binaryPath).toBe('relative');
        // A different invalid value is still a change, and still refused.
        await loader.updateAppConfig({
          agentConnections: {
            codex: {
              enabled: false,
              config: { binaryPath: program, env: { ENGINE_TOKEN: kept } },
            },
          },
        });
        const replacedInvalid = await send(
          { binaryPath: '', envConfigured: ['ENGINE_TOKEN'] },
          'device',
          400,
          'blank a valid saved program',
        );
        expect(replacedInvalid.error).toMatch(/Enter the full path/);
        expect(readDisk().binaryPath).toBe(program);

        if (path === '/config/app') {
          // One engine's bad saved program must not block writes to another.
          await loader.updateAppConfig({
            agentConnections: {
              claude: { enabled: false, config: { binaryPath: 'relative' } },
              codex: {
                enabled: false,
                config: { env: { ENGINE_TOKEN: kept } },
              },
            },
          });
          const response = await routes.request(path, {
            method: 'PUT',
            headers: {
              'content-type': 'application/json',
              'x-fixture-grant': 'device',
            },
            body: JSON.stringify({
              agentConnections: {
                claude: { enabled: false, config: { binaryPath: '' } },
                codex: {
                  enabled: false,
                  config: { envConfigured: ['ENGINE_TOKEN'] },
                },
              },
            }),
          });
          const body = await json(response);
          expect(response.status, JSON.stringify(body)).toBe(200);
          // Claude's bad saved program rode through the write untouched: it
          // is not cleared by the other engine's save, and not rewritten.
          const saved = JSON.parse(
            readFileSync(join(home, 'config', 'app.json'), 'utf8'),
          ).agentConnections;
          expect(saved.claude.config.binaryPath).toBe('relative');
        }

        // With the preview off, choosing a program is refused on both routes
        // before anything else; a value sent back unchanged still passes; and
        // the environment keeps its own checks, so a credential still saves.
        await loader.updateAppConfig({
          agentConnections: {
            codex: {
              enabled: false,
              config: { binaryPath: program, env: { ENGINE_TOKEN: kept } },
            },
          },
        });
        preview.enabled = false;
        const other = join(home, 'other-program.exe');
        for (const [config, why] of [
          [{ binaryPath: other, envConfigured: ['ENGINE_TOKEN'] }, 'change'],
          [{ envConfigured: ['ENGINE_TOKEN'] }, 'clear'],
        ] as const) {
          const refused = await send(
            config,
            'exec',
            404,
            `${why} the program with the preview off`,
          );
          expect(refused).toMatchObject({
            success: false,
            code: 'feature_preview_disabled',
            previewId: 'engine-launch-settings',
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
          });
          expect(readDisk().binaryPath).toBe(program);
          expect(readDisk().env).toEqual({ ENGINE_TOKEN: kept });
        }
        await send(
          { binaryPath: program, envConfigured: ['ENGINE_TOKEN'] },
          'device',
          200,
          'send the program back unchanged with the preview off',
        );
        await send(
          {
            binaryPath: program,
            envConfigured: ['ENGINE_TOKEN'],
            env: { OPENAI_API_KEY: added },
          },
          'device',
          200,
          'add a credential with the preview off',
        );
        expect(readDisk().env).toEqual({
          ENGINE_TOKEN: kept,
          OPENAI_API_KEY: added,
        });
        // Turned back on, the same change goes through to the command check.
        preview.enabled = true;
        const deniedOn = await send(
          {
            binaryPath: other,
            envConfigured: ['ENGINE_TOKEN', 'OPENAI_API_KEY'],
          },
          'device',
          403,
          'change the program with the preview on, without command authority',
        );
        expect(deniedOn.code).toBe('command-not-granted');
        for (const value of [kept, added, replaced, edited, routing])
          expect(
            inspect(
              log.flatMap((spy) => spy.mock.calls),
              { depth: 12 },
            ),
          ).not.toContain(value);
      } finally {
        installManagedEngineLimits(null);
        loader.dispose();
      }
    },
  );
  test('GET /:id resolves the public Agent Apps identity used by an unverifiable-engine CTA', async () => {
    const service = createMockConnectionService();
    const publicCodexConnection = {
      id: 'codex',
      kind: 'agent' as const,
      type: 'codex',
      name: 'Codex',
      enabled: true,
      description: 'Codex Agent App',
      capabilities: ['agent-runtime'],
      config: {},
      status: 'ready' as const,
      prerequisites: [],
      lastCheckedAt: null,
    };
    service.readConnection.mockImplementation(async (id: string) =>
      id === 'codex'
        ? { status: 'found' as const, connection: publicCodexConnection as any }
        : { status: 'absent' as const },
    );
    const response = await createConnectionRoutes(service as any).request(
      '/codex',
    );

    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({
      success: true,
      data: { id: 'codex', name: 'Codex' },
    });
    expect(service.readConnection).toHaveBeenCalledWith('codex');
  });

  describe('GET /:id when a saved provider cannot be read', () => {
    function serviceWithSavedRows(saved: unknown[]) {
      return createConnectionServiceForTest(
        {
          listProviderConnections: vi.fn(() => saved),
          saveProviderConnection: vi.fn(),
          deleteProviderConnection: vi.fn(),
          checkHealth: vi.fn(async () => true),
        } as any,
        () => [],
        async () => [],
        () => ({ connections: [] }),
        async () => ({}) as any,
        vi.fn(async (updates: any) => updates),
      );
    }
    const healthy = {
      id: 'anthropic-1',
      type: 'anthropic',
      name: 'Anthropic',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    };
    // `toModelConnection` calls `.filter` on `capabilities` and throws, so the
    // inventory names this row under `failures` and leaves it out of its rows.
    const malformed = {
      id: 'broken-1',
      type: 'openai-compat',
      name: 'Broken Connection',
      enabled: true,
      capabilities: null,
      config: {},
    };

    test('answers 503, never 404, for the id of a saved row that could not be read', async () => {
      const app = createConnectionRoutes(
        serviceWithSavedRows([malformed, healthy]),
      );

      const response = await app.request('/broken-1');

      expect(response.status).toBe(503);
      const body = await json(response);
      expect(body.success).toBe(false);
      expect(body.error).toContain('broken-1');
      expect(body.error).toContain('could not be read');
    });

    test('still reads the healthy row beside it, and answers 404 only for an id nothing saved holds', async () => {
      const app = createConnectionRoutes(
        serviceWithSavedRows([malformed, healthy]),
      );

      const found = await app.request('/anthropic-1');
      expect(found.status).toBe(200);
      expect(await json(found)).toMatchObject({
        success: true,
        data: { id: 'anthropic-1' },
      });

      const absent = await app.request('/never-saved');
      expect(absent.status).toBe(404);
    });
  });

  test('GET / returns projected connections', async () => {
    const app = createConnectionRoutes(createMockConnectionService() as any);
    const body = await json(await app.request('/'));
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(2);
  });

  test('GET /models and /agents return filtered lists', async () => {
    const app = createConnectionRoutes(createMockConnectionService() as any);
    const models = await json(await app.request('/models'));
    const runtimes = await json(await app.request('/agents'));
    expect(models.success).toBe(true);
    expect(models.data).toEqual([
      expect.objectContaining({ id: 'bedrock-model', kind: 'model' }),
    ]);
    expect(runtimes.success).toBe(true);
    expect(runtimes.data).toEqual([
      expect.objectContaining({
        id: 'claude',
        kind: 'agent',
        setup: expect.objectContaining({ configured: true }),
      }),
    ]);
  });

  test('GET /agents/catalog exposes onboarding candidates independently of configured identities', async () => {
    const service = createMockConnectionService();
    service.listRuntimeConnections.mockResolvedValue([]);
    const app = createConnectionRoutes(service as any);

    const configured = await json(await app.request('/agents'));
    const catalog = await json(await app.request('/agents/catalog'));

    expect(configured.data).toEqual([]);
    expect(catalog.data).toEqual([
      expect.objectContaining({ id: 'claude', kind: 'agent' }),
    ]);
    expect(service.listRuntimeConnectionCatalog).toHaveBeenCalledOnce();
  });

  test('GET /models carries the rows it could not read (station#3748)', async () => {
    const service = createMockConnectionService();
    const failures = [
      { connectionId: 'broken-1', name: 'Broken', reason: 'bad capabilities' },
    ];
    service.askModelProvider.mockResolvedValue({ failure: failures[0] });
    const app = createConnectionRoutes(service as any);

    // An empty `data` with a non-empty `failures` is what tells a consumer
    // this is an error and not "you have no connections".
    expect(await settledRows(app, '/models')).toMatchObject({
      success: true,
      data: [],
      failures,
    });
  });

  test('GET /model-inventory returns the CONTRIBUTED-SUBSET manifest, not the full inventory (station#1398 §5.3)', async () => {
    const service = createMockConnectionService();
    const app = createConnectionRoutes(service as any);
    const response = await app.request('/model-inventory');
    const body = await json(response);

    expect(response.status).toBe(200);
    // The schema version IS the contract signal that this endpoint changed
    // what it discloses. Raising the scope tier without changing the payload
    // would have handed the full enumeration to exactly the fleet-peer class
    // the completion route's refusal parity keeps it from.
    expect(body.data.schemaVersion).toBe('station.fleet-contribution/v1');
    expect(service.getFleetContributionManifest).toHaveBeenCalledOnce();
    expect(service.listLaunchableModelInventory).not.toHaveBeenCalled();
  });

  test('GET /model-inventory shows an inference-preset peer only contributed models, never the withheld ones', async () => {
    // The enumeration oracle this endpoint used to be. `withheld-model` is
    // launchable on this Station and deliberately not contributed; it must
    // not appear here, by name or by any other identifier, exactly as
    // `POST /api/inference/completions` refuses it indistinguishably from a
    // model that does not exist.
    const service = createMockConnectionService();
    service.listLaunchableModelInventory.mockResolvedValue({
      schemaVersion: 'station.model-inventory/v2',
      observedAt: '2026-08-01T10:00:00.000Z',
      models: [
        { id: 'contributed-model', connectionId: 'ollama-local' },
        { id: 'withheld-model', connectionId: 'bedrock-private' },
      ],
      diagnostics: [],
    });
    service.getFleetContributionManifest.mockResolvedValue({
      schemaVersion: 'station.fleet-contribution/v1',
      projectedAt: '2026-08-01T10:00:01.000Z',
      sourceObservedAt: '2026-08-01T10:00:00.000Z',
      participation: 'contributing',
      models: [
        {
          id: 'contributed-model',
          connectionId: 'ollama-local',
          providerModel: 'llama3.3:70b',
          model: { id: 'llama3.3', revision: null, quantization: null },
          aliases: [],
          displayName: 'Llama 3.3 70B',
          locality: 'local',
          availability: 'available',
          freshness: 'live',
          observedAt: '2026-08-01T10:00:00.000Z',
          effectiveContextTokens: 131072,
          supportsVision: false,
        },
      ],
      diagnostics: [],
    });

    const app = createConnectionRoutes(service as any);
    const response = await app.request('/model-inventory');
    const body = await json(response);
    const serialized = JSON.stringify(body);

    expect(body.data.models).toHaveLength(1);
    expect(body.data.models[0].id).toBe('contributed-model');
    expect(serialized).toContain('contributed-model');
    expect(serialized).not.toContain('withheld-model');
    expect(serialized).not.toContain('bedrock-private');
  });

  test('GET /model-inventory does not expose projection failure details', async () => {
    const service = createMockConnectionService();
    service.getFleetContributionManifest.mockRejectedValueOnce(
      new Error('api key must-not-escape'),
    );
    const app = createConnectionRoutes(service as any);
    const response = await app.request('/model-inventory');
    const body = await json(response);

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false,
      error: 'Failed to project the contributed model manifest',
    });
    expect(JSON.stringify(body)).not.toContain('must-not-escape');
  });

  test('POST / persists providers', async () => {
    const service = createMockConnectionService();
    const mutationObserved = vi.fn();
    const applyConfigurationMutation = async <T>(
      operation: (beginMutation: () => void) => Promise<T>,
    ): Promise<T> => {
      mutationObserved();
      return operation(() => undefined);
    };
    const app = createConnectionRoutes(service as any, {
      applyConfigurationMutation,
    });
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'model',
        type: 'openai-compat',
        name: 'OpenAI Compat',
        enabled: true,
        config: { baseUrl: 'https://example.com' },
        capabilities: ['llm'],
      }),
    });
    expect(res.status).toBe(201);
    expect(service.saveConnection).toHaveBeenCalled();
    expect(mutationObserved).toHaveBeenCalledOnce();
  });

  test.each([
    { change: 'native adoption', status: 201, reads: 1 },
    { change: 'new engine default', status: 201, reads: 2 },
    { change: 'provider replaced', status: 500, reads: 1 },
    { change: 'default changed twice', status: 500, reads: 2 },
  ])(
    'model POST writes once during $change and returns $status',
    async ({ change, status, reads }) => {
      const home = makeTempDir('station-provider-adoption-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      const load = () => loader.loadAppConfig();
      const providers = new ProviderService(new FileStorageAdapter(home), load);
      const write = vi.spyOn(providers, 'saveProviderConnection');
      const service = createConnectionServiceForTest(
        providers,
        () => [],
        async () => [],
        () => ({}),
        load,
        (updates: Parameters<ConfigLoader['updateAppConfig']>[0]) =>
          loader.updateAppConfig(updates),
        undefined,
        undefined,
        [providers, loader],
      );
      const catalog = vi
        .spyOn(OllamaLLMProvider.prototype, 'listModelCatalog')
        .mockResolvedValue({
          source: 'live',
          models: [{ id: 'local:latest', name: 'Local' }],
        });
      // Health is checked while the saved model row is being read back.
      // Hold that observation until the other configuration writer commits.
      let release!: () => void;
      const pause = new Promise<void>((resolve) => {
        release = resolve;
      });
      const health = vi
        .spyOn(OllamaLLMProvider.prototype, 'healthCheck')
        .mockResolvedValue(true)
        .mockImplementationOnce(async () => {
          await pause;
          return true;
        });
      const activated = vi.fn();
      const app = createConnectionRoutes(service, {
        applyConfigurationMutation: async (operation) => operation(activated),
      });
      const post = () =>
        app.request('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: 'local-model',
            kind: 'model',
            type: 'ollama',
            name: 'Local model',
            enabled: true,
            capabilities: ['llm'],
            config: {
              baseUrl: 'http://127.0.0.1:11434',
              defaultModel: 'local:latest',
            },
          }),
        });
      try {
        await loadOrCreateAgentRegistry(loader);
        const pending = post();
        try {
          await vi.waitFor(() => expect(health).toHaveBeenCalled());
          expect(write).toHaveBeenCalledTimes(1);
          expect(await adoptNativeEngineConnection(loader, 'codex')).toBe(
            'adopted',
          );
          expect(
            await materializeEngineAgent(loader, 'codex', 'Codex'),
          ).toMatchObject({ slug: 'codex' });
          if (change === 'provider replaced') {
            expect(
              await providers.updateProviderConnection(
                'local-model',
                (current) => current && { ...current, name: 'Peer edit' },
              ),
            ).toBe(true);
          }
          if (
            change === 'new engine default' ||
            change === 'default changed twice'
          )
            await loader.updateAppConfig({
              builtinAgentEngineConnectionId: engineConnectionId('codex'),
            });
          if (change === 'default changed twice') {
            health.mockImplementationOnce(async () => {
              await loader.updateAppConfig({
                builtinAgentEngineConnectionId: null,
              });
              return true;
            });
          }
        } finally {
          release();
          await pending;
        }
        const response = await pending;
        expect(
          new FileStorageAdapter(home).listProviderConnections(),
        ).toMatchObject([
          {
            id: 'local-model',
            name: change === 'provider replaced' ? 'Peer edit' : 'Local model',
            config: { defaultModel: 'local:latest' },
          },
        ]);
        expect(await loader.loadAgent('codex')).toMatchObject({
          execution: { agentConnectionId: 'codex' },
        });
        if (change === 'new engine default')
          expect((await load()).builtinAgentEngineConnectionId).toBe('codex');
        if (change === 'default changed twice')
          expect((await load()).builtinAgentEngineConnectionId).toBeNull();
        const body = await json(response);
        expect(response.status, JSON.stringify(body)).toBe(status);
        if (status === 201) {
          expect(body).toMatchObject({
            success: true,
            data: { id: 'local-model', status: 'ready' },
          });
        } else {
          expect(body).toMatchObject({
            success: false,
            code: 'connection_save_outcome_unknown',
          });
          expect(body).not.toHaveProperty('persisted');
        }
        expect(health).toHaveBeenCalledTimes(reads);
        expect((await post()).status).toBe(409);
        expect(write).toHaveBeenCalledTimes(1);
        expect(activated).toHaveBeenCalledTimes(status === 201 ? 1 : 0);
      } finally {
        catalog.mockRestore();
        health.mockRestore();
        service.dispose();
        loader.dispose();
      }
    },
  );

  test('POST / returns installed model choices when Ollama selection is ambiguous', async () => {
    const service = createMockConnectionService();
    service.saveConnection.mockRejectedValueOnce(
      new ModelSelectionRequiredError('Choose an Ollama model.', [
        { id: 'llama3.2', name: 'Llama 3.2', originalId: 'llama3.2' },
        { id: 'qwen3:30b', name: 'Qwen 3 30B', originalId: 'qwen3:30b' },
      ]),
    );
    const app = createConnectionRoutes(service as any);

    const response = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'model',
        type: 'ollama',
        name: 'Local Ollama',
        enabled: true,
        config: { baseUrl: 'http://localhost:11434' },
        capabilities: ['llm'],
      }),
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: 'Choose an Ollama model.',
      persisted: false,
      modelOptions: [
        { id: 'llama3.2', name: 'Llama 3.2', originalId: 'llama3.2' },
        { id: 'qwen3:30b', name: 'Qwen 3 30B', originalId: 'qwen3:30b' },
      ],
    });
  });

  test('PUT reads the saved connection without inspecting any engine, so turning one off starts nothing', async () => {
    const service = createMockConnectionService();
    const app = createConnectionRoutes(service as any, {
      applyConfigurationMutation: async <T>(
        operation: (beginMutation: () => void) => Promise<T>,
      ): Promise<T> => operation(() => undefined),
    });
    const response = await app.request('/codex', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: false,
        config: {},
        capabilities: ['agent-runtime'],
      }),
    });
    expect(response.status).toBe(200);
    // The row as it is now is read only for its saved settings: inspecting it
    // would run the engine this save is turning off.
    expect(service.getConnection).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({
        includePrerequisites: false,
        includeModelCatalog: false,
        includeCommands: false,
      }),
    );
  });

  describe('where an engine keeps its sign-in is the sign-in authority’s to choose', () => {
    const setup = (options: { mayChoose: boolean }) => {
      const live = new Set<string>();
      vi.spyOn(browserCodeLoginManager(), 'hasLive').mockImplementation((id) =>
        live.has(id),
      );
      vi.spyOn(deviceCodeLoginManager(), 'hasLive').mockReturnValue(false);
      const service = createMockConnectionService();
      service.getConnection = vi.fn().mockResolvedValue({
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        config: {},
      });
      const saved = service.saveConnection;
      const app = withOperatorPrincipal(
        createConnectionRoutes(service as any, {
          applyConfigurationMutation: async (operation: any) =>
            operation(() => undefined),
          maySignIn: () => options.mayChoose,
        }),
      );
      const put = (config: Record<string, unknown>) =>
        app.request('/claude', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'agent',
            type: 'claude',
            name: 'Claude Code',
            enabled: true,
            config,
            capabilities: ['agent-runtime'],
          }),
        });
      const post = (config: Record<string, unknown>) =>
        app.request('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: 'claude',
            kind: 'agent',
            type: 'claude',
            name: 'Claude Code',
            enabled: true,
            config,
            capabilities: ['agent-runtime'],
          }),
        });
      return { live, saved, put, post };
    };
    afterEach(() => vi.restoreAllMocks());

    test.each([
      ['the app-home switch', { useAppHome: true }],
      ['a config home', { configHome: '/somewhere/else' }],
      [
        'the config home saved as a variable',
        { env: { CLAUDE_CONFIG_DIR: '/somewhere/else' } },
      ],
      [
        'the secure-store home saved as a variable',
        { env: { claude_securestorage_config_dir: '/somewhere/else' } },
      ],
    ])(
      'an edit of %s needs permission to sign engines in',
      async (_what, config) => {
        const { saved, put } = setup({ mayChoose: false });
        const refused = await put(config);
        expect(refused.status).toBe(403);
        expect(saved).not.toHaveBeenCalled();
      },
    );

    test('POST naming an existing engine registration is the same write: it meets the same authority and the same live-login refusal', async () => {
      const denied = setup({ mayChoose: false });
      expect((await denied.post({ useAppHome: true })).status).toBe(403);
      expect(denied.saved).not.toHaveBeenCalled();

      const allowed = setup({ mayChoose: true });
      allowed.live.add('claude');
      expect((await allowed.post({ useAppHome: true })).status).toBe(409);
      expect(allowed.saved).not.toHaveBeenCalled();
    });

    test('an edit that leaves the namespace alone needs no sign-in authority', async () => {
      const { saved, put } = setup({ mayChoose: false });
      expect(
        (await put({ env: { HTTPS_PROXY: 'http://proxy.test' } })).status,
      ).toBe(200);
      expect(saved).toHaveBeenCalledTimes(1);
    });

    test.each([
      ['the app-home switch', { useAppHome: true }],
      [
        'the config home saved as a variable',
        { env: { CLAUDE_CONFIG_DIR: '/somewhere/else' } },
      ],
    ])(
      'with the authority, an edit of %s waits for a sign-in that is running',
      async (_what, config) => {
        const { live, saved, put } = setup({ mayChoose: true });
        // Nothing running: it goes through.
        expect((await put(config)).status).toBe(200);
        live.add('claude');
        saved.mockClear();
        const refused = await put({ ...config, configHome: '/another' });
        expect(refused.status).toBe(409);
        expect(saved).not.toHaveBeenCalled();
        // An edit that leaves the namespace alone is not held up.
        expect((await put({})).status).toBe(200);
      },
    );
  });

  test('PUT and DELETE keep every connection kind inside configuration mutations', async () => {
    const service = createMockConnectionService();
    const mutationObserved = vi.fn();
    const applyConfigurationMutation = async <T>(
      operation: (beginMutation: () => void) => Promise<T>,
    ): Promise<T> => {
      mutationObserved();
      return operation(() => undefined);
    };
    const app = createConnectionRoutes(service as any, {
      applyConfigurationMutation,
    });

    const update = await app.request('/bedrock-model', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'model',
        type: 'bedrock',
        name: 'Bedrock',
        enabled: true,
        config: {},
        capabilities: ['llm'],
      }),
    });
    const remove = await app.request('/bedrock-model', { method: 'DELETE' });
    const updateAgent = await app.request('/claude', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        enabled: true,
        config: {},
        capabilities: ['agent-runtime'],
      }),
    });
    const removeAgent = await app.request('/claude', {
      method: 'DELETE',
    });

    expect(update.status).toBe(200);
    expect(remove.status).toBe(200);
    expect(updateAgent.status).toBe(200);
    expect(removeAgent.status).toBe(200);
    expect(mutationObserved).toHaveBeenCalledTimes(4);
  });

  test('POST /:id/test returns 404 for missing connection', async () => {
    const service = createMockConnectionService();
    service.testConnection.mockRejectedValueOnce(
      new Error('Connection not found'),
    );
    const app = createConnectionRoutes(service as any);
    const res = await app.request('/missing/test', { method: 'POST' });
    expect(res.status).toBe(404);
  });

  test('GET /:id/quota returns a provider-reported snapshot', async () => {
    const service = createMockConnectionService();
    service.readQuotaSnapshot.mockResolvedValueOnce({
      kind: 'snapshot',
      snapshot: {
        connectionId: 'claude',
        provider: 'codex',
        observedAt: '2026-08-09T19:00:00.000Z',
        source: 'provider-reported',
        windows: [{ id: 'primary', usedPercent: 42 }],
      },
    });
    const response = await createConnectionRoutes(service as any, {
      requestCurrent: () => true,
    }).request('/claude/quota');
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ kind: 'snapshot' });
  });

  test('GET /:id/quota returns typed unsupported-provider unavailability', async () => {
    const service = createMockConnectionService();
    const response = await createConnectionRoutes(service as any, {
      requestCurrent: () => true,
    }).request('/claude/quota');
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      kind: 'unavailable',
      reason: 'unsupported-provider',
    });
  });

  test('POST /:id/smoke requires and forwards explicit billable-turn confirmation', async () => {
    const service = createMockConnectionService();
    const app = createConnectionRoutes(service as any);

    const response = await app.request('/claude/smoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true, timeoutMs: 30_000 }),
    });

    expect(response.status).toBe(200);
    expect(service.smokeConnection).toHaveBeenCalledWith('claude', {
      confirmed: true,
      timeoutMs: 30_000,
    });
  });

  test('POST / refuses to overwrite an existing provider, secrets included', async () => {
    // A stateful provider store behind the real ConnectionService, so the
    // refusal is proven where the record is written, not at a mocked service.
    const stored: any[] = [];
    const providerService = {
      listProviderConnections: vi.fn(() => stored),
      saveProviderConnection: vi.fn((connection: any) => {
        const index = stored.findIndex((entry) => entry.id === connection.id);
        if (index >= 0) stored[index] = connection;
        else stored.push(connection);
      }),
      deleteProviderConnection: vi.fn(),
      checkHealth: vi.fn().mockResolvedValue(true),
    };
    const service = createConnectionServiceForTest(
      providerService as any,
      () => [],
      async () => [],
      () => ({ connections: [] }),
      async () => ({}) as any,
      vi.fn(async (updates: any) => updates),
    );
    const app = createConnectionRoutes(service);
    const create = (name: string, apiKey: string) =>
      app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'proxy',
          kind: 'model',
          type: 'openai-compat',
          name,
          enabled: true,
          config: { baseUrl: 'http://127.0.0.1:9/v1', apiKey },
          capabilities: ['llm'],
        }),
      });

    expect((await create('Original', 'original-key')).status).toBe(201);
    const duplicate = await create('Intruder', 'intruder-key');
    const body = await json(duplicate);

    expect(duplicate.status).toBe(409);
    expect(body).toEqual({
      success: false,
      error:
        "Connection 'proxy' already exists; update it instead of creating it again.",
      persisted: false,
    });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      name: 'Original',
      config: { apiKey: 'original-key' },
    });

    const update = await app.request('/proxy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'model',
        type: 'openai-compat',
        name: 'Renamed',
        enabled: true,
        // What a client echoes back after reading the redacted record.
        config: { baseUrl: 'http://127.0.0.1:9/v1', apiKeyConfigured: true },
        capabilities: ['llm'],
      }),
    });
    expect(update.status).toBe(200);
    expect(stored[0]).toMatchObject({
      name: 'Renamed',
      config: { apiKey: 'original-key' },
    });
  });

  test('POST and PUT refuse an OpenAI-compatible connection with no server URL, storing nothing', async () => {
    // Real ConnectionService over a stateful provider store, so "nothing was
    // stored" is observed where the record would be written.
    const stored: any[] = [];
    const providerService = {
      listProviderConnections: vi.fn(() => stored),
      saveProviderConnection: vi.fn((connection: any) => {
        const index = stored.findIndex((entry) => entry.id === connection.id);
        if (index >= 0) stored[index] = connection;
        else stored.push(connection);
      }),
      deleteProviderConnection: vi.fn(),
      checkHealth: vi.fn().mockResolvedValue(true),
    };
    const service = createConnectionServiceForTest(
      providerService as any,
      () => [],
      async () => [],
      () => ({ connections: [] }),
      async () => ({}) as any,
      vi.fn(async (updates: any) => updates),
    );
    const app = createConnectionRoutes(service);
    const send = (method: 'POST' | 'PUT', path: string, baseUrl?: string) =>
      app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        // The exact body the Add form sends for an untouched
        // OpenAI-compatible choice.
        body: JSON.stringify({
          id: 'compat',
          kind: 'model',
          type: 'openai-compat',
          name: 'OpenAI-Compatible',
          enabled: true,
          config:
            baseUrl === undefined ? { apiKey: '' } : { baseUrl, apiKey: '' },
          capabilities: ['llm', 'embedding'],
        }),
      });
    const refusal = {
      success: false,
      error: 'A server URL is required to save this connection.',
      code: 'connection_address_required',
    };

    for (const baseUrl of ['', '   ', undefined]) {
      const response = await send('POST', '/', baseUrl);
      expect(response.status).toBe(400);
      expect(await json(response)).toMatchObject(refusal);
    }
    expect(stored).toEqual([]);
    expect(providerService.saveProviderConnection).not.toHaveBeenCalled();

    expect((await send('POST', '/', 'http://127.0.0.1:9/v1')).status).toBe(201);
    const update = await send('PUT', '/compat', '');
    expect(update.status).toBe(400);
    expect(await json(update)).toMatchObject(refusal);
    expect(stored).toHaveLength(1);
    expect(stored[0].config.baseUrl).toBe('http://127.0.0.1:9/v1');
  });

  test('PUT turns off an OpenAI-compatible connection saved with no server URL; turning it on or creating one still needs the URL', async () => {
    const stored: any[] = [];
    const providerService = {
      listProviderConnections: vi.fn(() => stored),
      saveProviderConnection: vi.fn((connection: any) => {
        const index = stored.findIndex((entry) => entry.id === connection.id);
        if (index >= 0) stored[index] = connection;
        else stored.push(connection);
      }),
      deleteProviderConnection: vi.fn(),
      checkHealth: vi.fn().mockResolvedValue(true),
    };
    const service = createConnectionServiceForTest(
      providerService as any,
      () => [],
      async () => [],
      () => ({ connections: [] }),
      async () => ({}) as any,
      vi.fn(async (updates: any) => updates),
    );
    const app = createConnectionRoutes(service);
    const send = (
      method: 'POST' | 'PUT',
      path: string,
      enabled: boolean,
      baseUrl?: string,
    ) =>
      app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'legacy',
          kind: 'model',
          type: 'openai-compat',
          name: 'Legacy',
          enabled,
          config:
            baseUrl === undefined ? { apiKey: '' } : { baseUrl, apiKey: '' },
          capabilities: ['llm', 'embedding'],
        }),
      });
    const refusal = {
      success: false,
      code: 'connection_address_required',
      error: 'A server URL is required to save this connection.',
    };

    for (const baseUrl of [undefined, '', '   ']) {
      // A record written before saves required an address, still turned on.
      stored.splice(0, stored.length, {
        id: 'legacy',
        type: 'openai-compat',
        name: 'Legacy',
        config: {},
        enabled: true,
        capabilities: ['llm', 'embedding'],
      });
      const off = await send('PUT', '/legacy', false, baseUrl);
      expect(off.status).toBe(200);
      expect(stored).toEqual([
        expect.objectContaining({ id: 'legacy', enabled: false }),
      ]);

      const on = await send('PUT', '/legacy', true, baseUrl);
      expect(on.status).toBe(400);
      expect(await json(on)).toMatchObject(refusal);
      expect(stored[0].enabled).toBe(false);
    }

    // A connection that cannot be used is not creatable, turned off or not.
    stored.splice(0, stored.length);
    const create = await send('POST', '/', false);
    expect(create.status).toBe(400);
    expect(await json(create)).toMatchObject(refusal);
    expect(stored).toEqual([]);
  });
});
