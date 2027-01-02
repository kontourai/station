/**
 * Choosing a command Station will run takes the same authority as running
 * commands (`coding:exec`, or the operator in person): an engine connection's
 * command, arguments and folder, a tool server's command and arguments, a
 * Flow evidence command line, and the terminal shell. Answered
 * `403 command-not-granted` with nothing saved or run.
 *
 * Real pairing service and runtime auth boundary in front of the real route
 * modules; the services behind them are recorders.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPE_CODING_EXEC,
  PAIRING_SCOPE_PRESETS,
  type PairingScopePreset,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { configureRuntimeHttp } from '../../runtime/bootstrap/runtime-http.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { PublicAgentRegistrySource } from '../../services/acp/public-agent-registry.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import {
  SecretBindingNotFoundError,
  SecretBindingPersonGrantError,
} from '../../services/secrets/secret-binding-administration.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { createLogger } from '../../utils/logger.js';
import { createToolRoutes } from '../agents/tools.js';
import { createACPRoutes } from '../connections/acp.js';
import { createFlowRunRoutes } from '../evidence/flow-runs.js';
import { TEST_OPERATOR_PRINCIPAL } from '../plugins/__tests__/plugin-visibility-test-support.js';
import { createPluginRoutes } from '../plugins/plugins.js';
import { createRegistryRoutes } from '../plugins/registry.js';
import { createSecretBindingRoutes } from '../secret-bindings.js';
import { createConfigRoutes } from '../system/config.js';
import { launchesCommand } from '../working-directory-authority.js';

const makeTempDir = trackTempDirs();
afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', undefined);
  const root = makeTempDir('station-command-authority-');
  const security = new EnvironmentSecurityService({
    homeDir: join(root, 'home'),
  });
  const operator = await security.initialize();
  const pair = (
    preset: PairingScopePreset | 'default-grant',
    extra: string[] = [],
  ) => {
    const offer = security.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
      scope:
        preset === 'default-grant'
          ? DEFAULT_GRANT_PAIRING_SCOPE
          : pairingScopePresetString(preset),
    });
    const requested = security.devicePairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: preset,
    });
    security.devicePairing.confirmRequest(
      requested.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: requested.matchNumber, mayDeny: true },
    );
    const paired = security.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: requested.requestId,
    });
    if (extra.length > 0)
      security.devicePairing.setDeviceScope(
        paired.device.id,
        [
          ...(preset === 'default-grant'
            ? (DEFAULT_GRANT_PAIRING_SCOPE.split(' ') as never[])
            : PAIRING_SCOPE_PRESETS[preset]),
          ...(extra as never[]),
        ],
        { kind: 'presented-credential' },
      );
    return paired.credential;
  };

  const store = {
    acp: [
      {
        id: 'existing',
        name: 'Existing',
        command: 'engine',
        args: ['--a'],
        icon: 'x',
        enabled: true,
      },
      // One empty-string argument, as an earlier custom add stored blank
      // arguments.
      {
        id: 'blank-args',
        name: 'Blank args',
        command: 'engine',
        args: [''],
        icon: 'x',
        enabled: true,
      },
      // No `args` and no `cwd` at all, as an older record is stored.
      {
        id: 'plain',
        name: 'Plain',
        command: 'engine',
        icon: 'x',
        enabled: true,
      },
    ] as Array<Record<string, unknown>>,
  };
  const saveACPConfig = vi.fn(async () => undefined);
  const acpCtx = {
    acpBridge: {
      getStatus: () => ({
        connected: false,
        connections: [{ id: 'existing', status: 'available' }],
      }),
      addConnection: vi.fn(async () => false),
      removeConnection: vi.fn(async () => undefined),
      reconnect: vi.fn(async () => true),
    },
    configLoader: {
      loadACPConfig: async () => ({ connections: store.acp }),
      saveACPConfig,
    },
    applyAgentConfigurationMutation: async <T>(
      operation: (begin: () => void) => Promise<T>,
    ) => operation(() => undefined),
  };

  const saveIntegration = vi.fn(async () => undefined);
  const mcpService = {
    saveIntegration,
    getIntegration: vi.fn(async (id: string) => {
      if (id === 'url-tool')
        return {
          id,
          name: 'Remote',
          transport: 'streamable-http',
          endpoint: 'https://tools.example.test/mcp',
        };
      if (id === 'url-with-command')
        return {
          id,
          name: 'Flip',
          transport: 'sse',
          endpoint: 'https://tools.example.test/sse',
          command: 'server',
        };
      if (id === 'tool-1')
        return {
          id,
          name: 'Tool',
          type: 'stdio',
          command: 'server',
          args: ['--x'],
        };
      throw new Error('not found');
    }),
    listIntegrations: vi.fn(async () => []),
    getToolAgentMap: vi.fn(async () => ({})),
  };

  const attachCommandEvidence = vi.fn(async () => ({ attached: true }));
  const updateAppConfig = vi.fn(async (updates: unknown) => updates);
  const configLoader = {
    getProjectHomeDir: () => join(root, 'project-home'),
    loadAppConfig: vi.fn(async () => ({ terminalShell: '/bin/zsh' })),
    updateAppConfig,
    mutateAppConfig: vi.fn(
      async (mutate: (c: object) => object | Promise<object>) =>
        updateAppConfig(await mutate({ terminalShell: '/bin/zsh' })),
    ),
  };

  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'command-authority-test', level: 'error' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (candidate, request) =>
        request !== undefined &&
        security.authorizeCredential(candidate, request),
      recognizeCredential: (candidate) => security.verifyCredential(candidate),
      resolveGrantedScope: (candidate) =>
        security.resolveGrantedScope(candidate),
      resolveCredentialAuthority: (candidate) =>
        security.verifyOperatorCredential(candidate)
          ? 'operator-credential'
          : security.identifyDevice(candidate)
            ? 'device-credential'
            : undefined,
      resolveCredentialDeviceId: (candidate) =>
        security.identifyDevice(candidate)?.id,
      resolveCredentialLocality: (candidate) =>
        security.credentialLocality(candidate),
      resolveCredentialMintKind: (candidate) =>
        security.credentialMintKind(candidate),
      resolveCredentialDeviceKind: (candidate) => {
        const kind = security.identifyDevice(candidate)?.kind;
        return kind === 'delegation' || kind === 'device' ? kind : undefined;
      },
      allowedOrigins: [],
    },
  });
  // A public registry listing names the command it runs; stakpak has a
  // build for every host the suite runs on.
  const publicAgentRegistry = new PublicAgentRegistrySource({
    cacheDir: join(root, 'public-registry'),
    fetch: (async () =>
      new Response(
        readFileSync(
          join(
            import.meta.dirname,
            '..',
            '..',
            'services',
            'acp',
            '__tests__',
            'fixtures',
            'public-agent-registry-20261021.json',
          ),
          'utf8',
        ),
      )) as unknown as typeof fetch,
    commandExists: () => true,
  });
  await publicAgentRegistry.refresh();
  app.route('/acp', createACPRoutes(acpCtx as never, { publicAgentRegistry }));
  app.route(
    '/integrations',
    createToolRoutes(mcpService as never, async () => undefined),
  );
  app.route(
    '/api/projects/:slug/flow',
    createFlowRunRoutes(
      { attachCommandEvidence } as never,
      {
        getWorkspacePath: () => '/ws',
      } as never,
    ),
  );
  const binding = {
    id: 'b-1',
    name: 'B',
    authRef: { env: 'X' },
    revision: 1,
    grants: [],
    createdAt: '2026-08-24T00:00:00.000Z',
    updatedAt: '2026-08-24T00:00:00.000Z',
  };
  const boundToStdio = {
    ...binding,
    id: 'b-stdio',
    grants: [
      {
        kind: 'mcp-integration-env',
        integrationId: 'tool-1',
        envName: 'TOKEN',
      },
    ],
  };
  const boundToUrl = {
    ...binding,
    id: 'b-url',
    grants: [
      {
        kind: 'mcp-integration-env',
        integrationId: 'url-tool',
        envName: 'TOKEN',
      },
    ],
  };
  // A binding that does not exist for the route's read and does for a later one.
  const raceBinding = { reads: 0, visibleAfterFirstRead: false };
  const personOwned = {
    ...binding,
    id: 'b-person',
    owner: { kind: 'principal', principalId: 'person-1' },
  };
  const bindConsumer = vi.fn(async (input: { id: string }) => {
    if (input.id === 'missing') throw new SecretBindingNotFoundError();
    if (input.id === 'b-person') throw new SecretBindingPersonGrantError();
    return {
      outcome: 'complete' as const,
      binding,
      integrationId: 'x',
      envName: 'TOKEN',
    };
  });
  const unbindConsumer = vi.fn(async () => ({
    outcome: 'complete' as const,
    binding,
    integrationId: 'x',
    envName: 'TOKEN',
  }));
  const replaceBinding = vi.fn(async () => binding);
  const migrateStoredEnv = vi.fn(async () => ({
    outcome: 'migrated' as const,
    migratedEnvNames: ['TOKEN'],
  }));
  app.route(
    '/api/secret-bindings',
    createSecretBindingRoutes(
      {
        list: async () => [binding],
        get: async (id: string) => {
          if (id === 'b-unreadable') throw new Error('store unreadable');
          if (id === 'missing') return null;
          if (id === 'raced') {
            raceBinding.reads += 1;
            return raceBinding.visibleAfterFirstRead && raceBinding.reads > 1
              ? binding
              : null;
          }
          if (id === 'b-person') return personOwned;
          return id === 'b-stdio'
            ? boundToStdio
            : id === 'b-url'
              ? boundToUrl
              : binding;
        },
        create: async () => binding,
        replace: replaceBinding,
        grant: async () => binding,
        ungrant: async () => binding,
        revoke: async () => binding,
      } as never,
      {
        getIntegrationBindings: async () => ({}),
        bind: bindConsumer,
        unbind: unbindConsumer,
      } as never,
      { migrateStoredEnv },
      async (id) => launchesCommand(await mcpService.getIntegration(id)),
    ),
  );
  const pluginHome = join(root, 'plugin-home');
  app.route(
    '/api/plugins',
    createPluginRoutes(
      pluginHome,
      createLogger({ name: 'p', level: 'error' }),
      undefined,
      {
        visibility: {
          service: { canSee: () => true } as never,
          resolvePrincipal: () => TEST_OPERATOR_PRINCIPAL,
          listKnownPrincipals: () => [],
        },
        applyConfigurationMutation: undefined as never,
        settleProviderAdapterRetirements: async () => {},
      },
    ),
  );
  app.route(
    '/api/registry',
    createRegistryRoutes(
      {
        getProjectHomeDir: () => pluginHome,
        loadIntegration: vi.fn(async () => {
          throw new Error('none');
        }),
        saveIntegration: vi.fn(async () => undefined),
      } as never,
      async () => undefined,
    ),
  );
  const configRoutes = createConfigRoutes(
    configLoader as never,
    createLogger({ name: 'c', level: 'error' }),
  );
  app.route('/config', configRoutes);

  const send = async (
    credential: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }> => {
    const res = await app.request(path, {
      method,
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    operator,
    pair,
    send,
    configRoutes,
    raceBinding,
    recorders: {
      saveACPConfig,
      saveIntegration,
      attachCommandEvidence,
      updateAppConfig,
      bindConsumer,
      unbindConsumer,
      replaceBinding,
      migrateStoredEnv,
    },
    acpCtx,
  };
}

type F = Awaited<ReturnType<typeof fixture>>;
const CODE = 'command-not-granted';

const CHOICES = [
  {
    name: 'POST /acp/connections',
    recorder: 'saveACPConfig',
    request: () =>
      [
        'POST',
        '/acp/connections',
        { id: 'mine', command: 'sh', args: ['-c', 'x'] },
      ] as const,
  },
  {
    name: 'POST /acp/registry/:id/install for a public registry listing',
    recorder: 'saveACPConfig',
    request: () =>
      [
        'POST',
        '/acp/registry/stakpak/install',
        { confirmCommand: { command: 'stakpak', args: ['acp'] } },
      ] as const,
  },
  {
    name: 'PUT /acp/connections/:id changing the command',
    recorder: 'saveACPConfig',
    request: () =>
      [
        'PUT',
        '/acp/connections/existing',
        { command: 'sh', args: ['--a'] },
      ] as const,
  },
  {
    name: 'PUT /acp/connections/:id changing the folder',
    recorder: 'saveACPConfig',
    request: () =>
      [
        'PUT',
        '/acp/connections/existing',
        { cwd: '/somewhere', args: ['--a'] },
      ] as const,
  },
  {
    name: 'POST /integrations naming a command',
    recorder: 'saveIntegration',
    request: () =>
      [
        'POST',
        '/integrations',
        {
          id: 'new-tool',
          name: 'New',
          transport: 'stdio',
          command: 'sh',
          args: ['-c', 'x'],
        },
      ] as const,
  },
  {
    name: 'PUT /integrations/:id changing the command',
    recorder: 'saveIntegration',
    request: () => ['PUT', '/integrations/tool-1', { command: 'sh' }] as const,
  },
  {
    name: 'POST /integrations with env on a command-launching server',
    recorder: 'saveIntegration',
    request: () =>
      [
        'POST',
        '/integrations',
        {
          id: 'env-tool',
          name: 'E',
          transport: 'stdio',
          env: { NODE_OPTIONS: '--import=x' },
        },
      ] as const,
  },
  {
    name: 'POST /integrations with secretEnv on a command-launching server',
    recorder: 'saveIntegration',
    request: () =>
      [
        'POST',
        '/integrations',
        {
          id: 'env-tool',
          name: 'E',
          transport: 'stdio',
          secretEnv: { PATH: '/tmp/x' },
        },
      ] as const,
  },
  {
    name: 'PUT /integrations/:id with env on a stored command',
    recorder: 'saveIntegration',
    request: () =>
      ['PUT', '/integrations/tool-1', { env: { BASH_ENV: '/tmp/x' } }] as const,
  },
  {
    name: 'PUT /integrations/:id with secretEnv on a stored command',
    recorder: 'saveIntegration',
    request: () =>
      [
        'PUT',
        '/integrations/tool-1',
        { secretEnv: { LD_PRELOAD: '/tmp/x' } },
      ] as const,
  },
  {
    name: 'PUT /integrations/:id flipping a URL record that holds a command to stdio',
    recorder: 'saveIntegration',
    request: () =>
      [
        'PUT',
        '/integrations/url-with-command',
        { transport: 'stdio' },
      ] as const,
  },
  {
    name: 'POST /flow/runs/:runId/evidence/command',
    recorder: 'attachCommandEvidence',
    request: () =>
      [
        'POST',
        '/api/projects/p/flow/runs/run-1/evidence/command',
        { gate: 'g', command: 'echo hi', claimType: 'quality.static-checks' },
      ] as const,
  },
  {
    name: 'PUT /config/app changing terminalShell',
    recorder: 'updateAppConfig',
    request: () =>
      ['PUT', '/config/app', { terminalShell: '/bin/sh' }] as const,
  },
] as const;

describe.each(CHOICES)('$name', (choice) => {
  const calls = (f: F) => f.recorders[choice.recorder].mock.calls.length;

  test('refuses delegation and standard devices, saving and running nothing', async () => {
    const f = await fixture();
    for (const preset of ['delegation', 'standard'] as const) {
      const [method, path, body] = choice.request();
      const res = await f.send(f.pair(preset), method, path, body);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(CODE);
    }
    expect(calls(f)).toBe(0);
  });

  test('admits a device holding coding:exec and the operator', async () => {
    const f = await fixture();
    const [method, path, body] = choice.request();
    const granted = await f.send(
      f.pair('delegation', [PAIRING_SCOPE_CODING_EXEC]),
      method,
      path,
      body,
    );
    expect(granted.status).toBeLessThan(300);
    expect(calls(f)).toBe(1);
    const operator = await f.send(f.operator.credential, method, path, body);
    expect(operator.status).toBeLessThan(300);
    // The second, identical ACP request is a no-op, so at least one write.
    expect(calls(f)).toBeGreaterThanOrEqual(1);
  });
});

test.each([
  { field: 'command', body: { command: 'sh' } },
  { field: 'folder', body: { cwd: '/somewhere' } },
])(
  'refuses to carry saved ACP arguments when the $field changes',
  async ({ body }) => {
    const f = await fixture();
    for (const credential of [
      f.pair('delegation', [PAIRING_SCOPE_CODING_EXEC]),
      f.operator.credential,
    ]) {
      const result = await f.send(
        credential,
        'PUT',
        '/acp/connections/existing',
        body,
      );
      expect(result.status).toBe(400);
      expect(result.body.error).toBe(
        'Enter or clear the saved arguments when changing the command or working directory.',
      );
    }
    expect(f.recorders.saveACPConfig).not.toHaveBeenCalled();
    expect(f.acpCtx.acpBridge.addConnection).not.toHaveBeenCalled();
  },
);

describe('what a device may still do without choosing a command', () => {
  test('reads, deletes and reconnects ACP connections', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    f.acpCtx.acpBridge.addConnection.mockResolvedValueOnce(true);
    const saved = structuredClone(await f.acpCtx.configLoader.loadACPConfig());
    expect((await f.send(device, 'GET', '/acp/connections')).status).toBe(200);
    expect((await f.send(device, 'GET', '/acp/status')).status).toBe(200);
    expect(
      (await f.send(device, 'POST', '/acp/connections/existing/reconnect'))
        .status,
    ).toBe(200);
    expect(f.acpCtx.acpBridge.addConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'existing',
        command: 'engine',
        args: ['--a'],
      }),
    );
    expect(f.acpCtx.acpBridge.reconnect).not.toHaveBeenCalled();
    expect(f.recorders.saveACPConfig).not.toHaveBeenCalled();
    expect(await f.acpCtx.configLoader.loadACPConfig()).toEqual(saved);
    expect(
      (await f.send(device, 'DELETE', '/acp/connections/existing')).status,
    ).toBe(200);
  });

  // Edit setup sends every field; a rename of a connection saved with
  // blank arguments must not read as choosing a command.
  test('renames an ACP connection saved with blank arguments', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    const rename = await f.send(device, 'PUT', '/acp/connections/blank-args', {
      name: 'Renamed',
      command: 'engine',
      args: [],
      icon: 'x',
      cwd: '',
    });
    expect(rename.status).toBe(200);
  });

  test('re-checks an ACP connection: its saved command, none chosen', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    expect(
      (await f.send(device, 'POST', '/acp/connections/existing/check')).status,
    ).toBe(200);
    expect(f.acpCtx.acpBridge.addConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'existing', command: 'engine' }),
    );
  });

  test('renames an ACP connection or sends its command unchanged', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    const rename = await f.send(device, 'PUT', '/acp/connections/existing', {
      name: 'Renamed',
    });
    expect(rename.status).toBe(200);
    const same = await f.send(device, 'PUT', '/acp/connections/existing', {
      command: 'engine',
      args: ['--a'],
    });
    expect(same.status).toBe(200);
  });

  test('saves a tool server that names no command, and leaves its command alone on edit', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    expect(
      (
        await f.send(device, 'POST', '/integrations', {
          id: 'remote-tool',
          name: 'Remote',
          transport: 'streamable-http',
          endpoint: 'https://tools.example.test/mcp',
        })
      ).status,
    ).toBeLessThan(300);
    expect(
      (await f.send(device, 'PUT', '/integrations/tool-1', { name: 'Renamed' }))
        .status,
    ).toBeLessThan(300);
    expect(f.recorders.saveIntegration).toHaveBeenCalledTimes(2);
  });

  test('changes other app settings, and sets terminalShell to the value it already has', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    expect(
      (await f.send(device, 'PUT', '/config/app', { defaultModel: 'm' }))
        .status,
    ).toBeLessThan(300);
    expect(
      (
        await f.send(device, 'PUT', '/config/app', {
          terminalShell: '/bin/zsh',
        })
      ).status,
    ).toBeLessThan(300);
  });
});

describe('what stays allowed for a device', () => {
  test('env on a tool server that launches nothing (a URL transport)', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    const created = await f.send(device, 'POST', '/integrations', {
      id: 'remote-tool',
      name: 'Remote',
      transport: 'streamable-http',
      endpoint: 'https://tools.example.test/mcp',
      env: { API_KEY: 'k' },
    });
    expect(created.status).toBeLessThan(300);
    const updated = await f.send(device, 'PUT', '/integrations/url-tool', {
      env: { API_KEY: 'k2' },
    });
    expect(updated.status).toBeLessThan(300);
    expect(f.recorders.saveIntegration).toHaveBeenCalledTimes(2);
  });

  test('an empty env submission, which changes nothing, on a command-launching server', async () => {
    const f = await fixture();
    const res = await f.send(
      f.pair('delegation'),
      'PUT',
      '/integrations/tool-1',
      {
        env: {},
        name: 'Renamed',
      },
    );
    expect(res.status).toBeLessThan(300);
  });

  test('an empty args or folder is the same as none on an ACP connection', async () => {
    const f = await fixture();
    const device = f.pair('delegation');
    expect(
      (await f.send(device, 'PUT', '/acp/connections/plain', { args: [] }))
        .status,
    ).toBe(200);
    expect(
      (await f.send(device, 'PUT', '/acp/connections/plain', { cwd: '' }))
        .status,
    ).toBe(200);
    expect(
      (
        await f.send(device, 'PUT', '/acp/connections/plain', {
          args: [],
          cwd: '',
          name: 'Plain 2',
        })
      ).status,
    ).toBe(200);
    // ...while a real change to the same connection is still refused.
    expect(
      (await f.send(device, 'PUT', '/acp/connections/plain', { args: ['--x'] }))
        .status,
    ).toBe(403);
  });
});

const CODE_ROUTES = [
  {
    name: 'POST /api/plugins/install',
    // A Station plugin is the operator's, so the operator check refuses a
    // non-operator device first (authority model E-1).
    refusal: 'plugin-operator-required',
    method: 'POST',
    path: '/api/plugins/install',
    body: { source: '/nonexistent/plugin' },
  },
  {
    name: 'POST /api/plugins/:name/update',
    // A Station plugin is the operator's, so the operator check refuses a
    // non-operator device first (authority model E-1).
    refusal: 'plugin-operator-required',
    method: 'POST',
    path: '/api/plugins/demo/update',
    body: {},
  },
  {
    name: 'POST /api/plugins/:name/recover',
    // A Station plugin is the operator's, so the operator check refuses a
    // non-operator device first (authority model E-1).
    refusal: 'plugin-operator-required',
    method: 'POST',
    path: '/api/plugins/demo/recover',
    body: {},
  },
  {
    name: 'POST /api/plugins/:name/confirm-interrupted-change',
    // The operator's, in person: that check refuses the device first.
    refusal: 'plugin-operator-required',
    method: 'POST',
    path: '/api/plugins/demo/confirm-interrupted-change',
    body: {},
  },
  {
    name: 'DELETE /api/plugins/:name/files-put-aside',
    // The operator's, in person: that check refuses the device first.
    refusal: 'plugin-operator-required',
    method: 'DELETE',
    path: '/api/plugins/demo/files-put-aside',
    body: {},
  },
  {
    name: 'POST /api/registry/plugins/install',
    // A Station plugin is the operator's, so the operator check refuses a
    // non-operator device first (authority model E-1).
    refusal: 'plugin-operator-required',
    method: 'POST',
    path: '/api/registry/plugins/install',
    body: { id: 'demo' },
  },
  {
    name: 'POST /api/registry/agents/install (the provider install, which copies a plugin tree)',
    // Either path can put code under `plugins/`: the plugin-install rule
    // refuses a non-operator device first (authority model E-1).
    refusal: 'plugin-operator-required',
    method: 'POST',
    path: '/api/registry/agents/install',
    body: { id: 'demo' },
  },
  {
    name: 'POST /api/registry/integrations/install',
    method: 'POST',
    path: '/api/registry/integrations/install',
    body: { id: 'demo' },
  },
] as const;

describe.each(CODE_ROUTES)('$name (fetches and runs code)', (route) => {
  test('refuses a person device without coding:exec, ahead of any install work', async () => {
    const f = await fixture();
    const res = await f.send(
      f.pair('standard'),
      route.method,
      route.path,
      route.body,
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('refusal' in route ? route.refusal : CODE);
  });

  test('does not refuse a granted device or the operator on this ground', async () => {
    const f = await fixture();
    const granted = await f.send(
      f.pair('standard', [PAIRING_SCOPE_CODING_EXEC]),
      route.method,
      route.path,
      route.body,
    );
    expect(granted.body?.code).not.toBe(CODE);
    const operator = await f.send(
      f.operator.credential,
      route.method,
      route.path,
      route.body,
    );
    expect(operator.body?.code).not.toBe(CODE);
  });
});

describe('sending past chats to an outside search model', () => {
  const choice = { pastChatSearchDestination: 'a'.repeat(64) };
  const mixed = { ...choice, defaultModel: 'also-changed' };
  test('only the operator can save the choice, and no part of a refused update is written', async () => {
    const f = await fixture();
    const paired = f.pair('default-grant');
    for (const update of [
      choice,
      mixed,
      { pastChatSearchDestination: null },
      { knowledgeStores: true },
      { knowledgeStores: null },
    ]) {
      const response = await f.send(paired, 'PUT', '/config/app', update);
      expect(response.status).toBe(403);
      expect(response.body.error).toContain('Station’s owner');
    }
    expect(f.recorders.updateAppConfig).not.toHaveBeenCalled();
    const response = await f.send(
      f.operator.credential,
      'PUT',
      '/config/app',
      choice,
    );
    expect(response.status).toBe(200);
    expect(f.recorders.updateAppConfig).toHaveBeenCalledWith(
      expect.objectContaining(choice),
    );
  });
  test.each(['internal', 'credential'] as const)(
    'refuses a non-owner or agent (%s) at the leaf',
    async (kind) => {
      const f = await fixture();
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(
          c.req.raw,
          kind === 'internal'
            ? {
                kind,
                credential: 'internal',
                authority: 'operator-credential',
                source: 'bearer',
              }
            : {
                kind,
                credential: 'person-2',
                authority: 'device-credential',
                deviceKind: 'device',
                deviceId: 'other-person',
                source: 'session',
              },
        );
        await next();
      });
      app.route('/config', f.configRoutes);
      const response = await app.request('/config/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mixed),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining('Station’s owner'),
      });
      expect(f.recorders.updateAppConfig).not.toHaveBeenCalled();
    },
  );
});

describe('an agent changing operator settings (Station-internal principal)', () => {
  test('is refused by the route, and other settings are not', async () => {
    const f = await fixture();
    const agentApp = new Hono();
    agentApp.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'internal-token',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    agentApp.route('/config', f.configRoutes);
    const send = (body: unknown) =>
      agentApp.request('/config/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const refused = await send({ terminalShell: '/tmp/evil' });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe(CODE);
    const allowance = await send({
      providerAllowanceReceipts: { ['a'.repeat(64)]: '1' },
    });
    expect(allowance.status).toBe(403);
    expect(await allowance.json()).toMatchObject({
      code: CODE,
      error: expect.stringContaining('operator can change provider allowance'),
    });
    expect(f.recorders.updateAppConfig).not.toHaveBeenCalled();
    expect((await send({ defaultModel: 'm' })).status).toBeLessThan(300);
  });
});

describe("/api/secret-bindings: a bound value is a launched command's environment", () => {
  const bind = (integrationId: string) =>
    [
      'POST',
      '/api/secret-bindings/b-1/bind',
      { integrationId, envName: 'NODE_OPTIONS', expectedRevision: 1 },
    ] as const;

  test('a default-grant device (access:manage, no coding:exec) is refused binding to a command-launching server, and bind runs nothing', async () => {
    const f = await fixture();
    const device = f.pair('default-grant');
    const [m, p, b] = bind('tool-1');
    const res = await f.send(device, m, p, b);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(CODE);
    expect(f.recorders.bindConsumer).not.toHaveBeenCalled();
  });

  test('the operator is admitted (one device cannot hold both access:manage and coding:exec: a scope edit cannot re-grant access:manage)', async () => {
    const f = await fixture();
    const [m, p, b] = bind('tool-1');
    expect((await f.send(f.operator.credential, m, p, b)).status).toBe(200);
    expect(f.recorders.bindConsumer).toHaveBeenCalledTimes(1);
  });

  test('binding to a server that launches nothing, and an ACP provider header grant, stay allowed', async () => {
    const f = await fixture();
    const device = f.pair('default-grant');
    const [m, p, b] = bind('url-tool');
    expect((await f.send(device, m, p, b)).status).toBe(200);
    const header = await f.send(
      device,
      'POST',
      '/api/secret-bindings/b-1/bind',
      {
        kind: 'acp-provider-header',
        connectionId: 'existing',
        providerId: 'p',
        headerName: 'x-key',
        expectedRevision: 1,
      },
    );
    expect(header.status).toBe(200);
  });

  test('a missing or hidden binding is refused like any other for a caller without coding:exec, and answers 404 for one with it', async () => {
    const f = await fixture();
    const body = {
      integrationId: 'tool-1',
      envName: 'NODE_OPTIONS',
      expectedRevision: 1,
    };
    const refused = await f.send(
      f.pair('default-grant'),
      'POST',
      '/api/secret-bindings/missing/bind',
      body,
    );
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe(CODE);
    const operator = await f.send(
      f.operator.credential,
      'POST',
      '/api/secret-bindings/missing/bind',
      body,
    );
    expect(operator.status).toBe(404);
  });

  test('a binding that appears between the route read and the service read is still checked', async () => {
    const f = await fixture();
    // The route's read finds nothing; by the time the service reads, the
    // binding exists and the bind would attach.
    f.raceBinding.visibleAfterFirstRead = true;
    const res = await f.send(
      f.pair('default-grant'),
      'POST',
      '/api/secret-bindings/raced/bind',
      { integrationId: 'tool-1', envName: 'NODE_OPTIONS', expectedRevision: 1 },
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(CODE);
    expect(f.recorders.bindConsumer).not.toHaveBeenCalled();
  });

  test('a person-owned binding keeps the service refusal (it can never be granted to a shared server), not the command refusal', async () => {
    const f = await fixture();
    const device = f.pair('default-grant');
    const res = await f.send(
      device,
      'POST',
      '/api/secret-bindings/b-person/bind',
      {
        integrationId: 'tool-1',
        envName: 'NODE_OPTIONS',
        expectedRevision: 1,
      },
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBeUndefined();
  });

  test('an integration that cannot be read counts as launching one', async () => {
    const f = await fixture();
    const [m, p, b] = bind('no-such-tool');
    const res = await f.send(f.pair('default-grant'), m, p, b);
    expect(res.status).toBe(403);
  });

  test('migrate-stored-env, on both its routes, is refused for a launching server and allowed for a URL one', async () => {
    const f = await fixture();
    const device = f.pair('default-grant');
    const body = {
      executionReview: 'e'.repeat(64),
      bindings: { TOKEN: { bindingId: 'b-1', expectedRevision: 1 } },
    };
    for (const prefix of [
      '/api/secret-bindings/integrations',
      '/api/secret-bindings',
    ]) {
      const refused = await f.send(
        device,
        'POST',
        `${prefix}/tool-1/migrate-stored-env`,
        body,
      );
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe(CODE);
      const allowed = await f.send(
        device,
        'POST',
        `${prefix}/url-tool/migrate-stored-env`,
        body,
      );
      expect(allowed.status).toBe(200);
    }
    expect(f.recorders.migrateStoredEnv).toHaveBeenCalledTimes(2);
  });

  test('replacing a binding already bound to a launching server is refused; one bound elsewhere, or nowhere, is not', async () => {
    const f = await fixture();
    const device = f.pair('default-grant');
    const put = (id: string) =>
      f.send(device, 'PUT', `/api/secret-bindings/${id}`, {
        name: 'N',
        authRef: { env: 'OTHER' },
        expectedRevision: 1,
      });
    const refused = await put('b-stdio');
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe(CODE);
    expect(f.recorders.replaceBinding).not.toHaveBeenCalled();
    expect((await put('b-url')).status).toBe(200);
    expect((await put('b-1')).status).toBe(200);
    expect(
      (
        await f.send(
          f.operator.credential,
          'PUT',
          '/api/secret-bindings/b-stdio',
          {
            name: 'N',
            authRef: { env: 'OTHER' },
            expectedRevision: 1,
          },
        )
      ).status,
    ).toBe(200);
  });

  test('a binding whose grants cannot be read is refused replacement, not treated as bound nowhere', async () => {
    const f = await fixture();
    const res = await f.send(
      f.pair('default-grant'),
      'PUT',
      '/api/secret-bindings/b-unreadable',
      { name: 'N', authRef: { env: 'OTHER' }, expectedRevision: 1 },
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(CODE);
    expect(f.recorders.replaceBinding).not.toHaveBeenCalled();
  });

  test('a bind whose integration id is missing or not a string counts as launching one', async () => {
    const f = await fixture();
    const device = f.pair('default-grant');
    for (const integrationId of [undefined, 42, ['tool-1']]) {
      const res = await f.send(
        device,
        'POST',
        '/api/secret-bindings/b-1/bind',
        {
          integrationId,
          envName: 'NODE_OPTIONS',
          expectedRevision: 1,
        },
      );
      expect(res.status).toBe(403);
    }
    expect(f.recorders.bindConsumer).not.toHaveBeenCalled();
  });

  test('unbind, list and get stay allowed for a launching server', async () => {
    const f = await fixture();
    const device = f.pair('default-grant');
    expect(
      (
        await f.send(device, 'POST', '/api/secret-bindings/b-stdio/unbind', {
          integrationId: 'tool-1',
          envName: 'TOKEN',
          expectedRevision: 1,
        })
      ).status,
    ).toBe(200);
    expect((await f.send(device, 'GET', '/api/secret-bindings')).status).toBe(
      200,
    );
    expect(
      (await f.send(device, 'GET', '/api/secret-bindings/b-stdio')).status,
    ).toBe(200);
  });
});
