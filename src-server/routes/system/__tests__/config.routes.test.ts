import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import { join } from 'node:path';
import { DOCKER_REPAIRS_ON_WINDOWS } from '@kontourai/station-contracts/isolated-repair';
import { pluginTelemetryPublisherId } from '@kontourai/station-shared/plugin-telemetry';
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { AppConfigConflictError } from '../../../domain/config-loader-app.js';
import { replaceRuntimeTemplateVariables } from '../../../runtime/agents/runtime-template-variables.js';
import { listenDirect } from '../../../runtime/bootstrap/supervisor-link.js';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import {
  bindRuntimeLocalOperator,
  isBoundRuntimeOwner,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { lanListenersFor } from '../../../services/connections/lan-listener.js';
import type { LanNetworkObservation } from '../../../services/connections/lan-network.js';
import { RoutePublications } from '../../../services/connections/route-publications.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  configOps: { add: vi.fn() },
}));

const { createConfigProjectReader, createConfigRoutes } = await import(
  '../config.js'
);
const { FileStorageNotFoundError, FileStorageUnavailableError } = await import(
  '../../../domain/project-file-transactions.js'
);
const { InvalidPathSegmentError } = await import(
  '../../../knowledge-index/path-safety.js'
);
const { ConfigLoader } = await import('../../../domain/config-loader.js');
const { validator } = await import('../../../domain/validator.js');
const { defaultTerminalShell } = await import(
  '../../../services/terminal/terminal-shells.js'
);

const makeTempDir = trackTempDirs();

function createMockConfigLoader(
  initial: Record<string, any> = {
    defaultModel: 'claude-3',
    region: 'us-east-1',
  },
) {
  let config = initial;
  const projectHome = makeTempDir('station-config-route-');
  const loader = {
    getProjectHomeDir: vi.fn(() => projectHome),
    loadAppConfig: vi.fn().mockImplementation(async () => ({ ...config })),
    // With no managed policy installed the stored config IS the effective
    // one, which is what the real loader returns from both (#4517).
    loadStoredAppConfig: vi
      .fn()
      .mockImplementation(async () => loader.loadAppConfig()),
    updateAppConfig: vi.fn().mockImplementation(async (updates: any) => {
      config = { ...config, ...updates };
      return config;
    }),
  };
  return {
    ...loader,
    mutateAppConfig: vi
      .fn()
      .mockImplementation(async (mutate: any) =>
        loader.updateAppConfig(await mutate({ ...config })),
      ),
  };
}

const mockLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn().mockReturnThis(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};

describe('Config Routes', () => {
  test.each(['win32', 'linux'] as const)(
    'isolated repair changes follow the Station platform (%s), including mixed saves',
    async (platform) => {
      const connect = (initial: Record<string, unknown>) => {
        const loader = createMockConfigLoader(initial);
        const host = vi.spyOn(os, 'platform').mockReturnValue(platform);
        try {
          const routes = createConfigRoutes(loader as never, mockLogger);
          const app = withOperatorPrincipal(routes);
          const agent = new Hono();
          agent.use('*', async (c, next) => {
            setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
              kind: 'internal',
              credential: 'internal-test',
              authority: 'operator-credential',
              source: 'bearer',
            });
            await next();
          });
          agent.route('/', routes);
          return {
            loader,
            read: async () => (await json(await app.request('/app'))).data,
            write: (enabled: boolean, asAgent = false) =>
              (asAgent ? agent : app).request('/app', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  isolatedGitHubRepairs: enabled,
                  isolatedGitHubRepairsUnavailable: 'client supplied',
                  terminalHistoryMaxAgeDays: 11,
                }),
              }),
          };
        } finally {
          host.mockRestore();
        }
      };
      const fresh = connect({});
      const before = await fresh.read();
      expect(before.isolatedGitHubRepairsUnavailable).toBe(
        platform === 'win32' ? DOCKER_REPAIRS_ON_WINDOWS : undefined,
      );
      const denied = await fresh.write(true, true);
      expect(denied.status).toBe(403);
      expect(await json(denied)).toMatchObject({
        code: 'command-not-granted',
        persisted: false,
      });
      expect(fresh.loader.updateAppConfig).not.toHaveBeenCalled();
      const result = await fresh.write(true);
      if (platform === 'win32') {
        expect(result.status).toBe(409);
        expect(await json(result)).toMatchObject({
          code: 'docker_repairs_on_windows',
          error: DOCKER_REPAIRS_ON_WINDOWS,
          persisted: false,
        });
        expect(fresh.loader.updateAppConfig).not.toHaveBeenCalled();
        expect(await fresh.loader.loadAppConfig()).toEqual({});
      } else {
        expect(result.status).toBe(200);
        expect(await fresh.loader.loadAppConfig()).toMatchObject({
          isolatedGitHubRepairs: true,
          terminalHistoryMaxAgeDays: 11,
        });
      }
      const saved = connect({ isolatedGitHubRepairs: true });
      const echo = await saved.write(true);
      expect(echo.status).toBe(200);
      expect((await json(echo)).data.isolatedGitHubRepairsUnavailable).toBe(
        before.isolatedGitHubRepairsUnavailable,
      );
      expect((await saved.write(false)).status).toBe(200);
      expect((await saved.read()).isolatedGitHubRepairs).toBe(false);
      expect(await saved.loader.loadAppConfig()).not.toHaveProperty(
        'isolatedGitHubRepairsUnavailable',
      );
    },
  );
  test('provider failover config requires a human operator, a Station that serves it, and Model Connections', async () => {
    const saved = { primary: ['fallback'] };
    const loader = createMockConfigLoader({ modelConnectionFallbacks: saved });
    let enabled = false;
    const args: Parameters<typeof createConfigRoutes> = [
      loader as never,
      mockLogger,
    ];
    args[17] = {
      enabled: () => enabled,
      listConnections: () => [
        { id: 'primary', capabilities: ['llm'] },
        { id: 'fallback', capabilities: ['llm'] },
        { id: 'alternate', capabilities: ['llm'] },
        { id: 'speech-only', capabilities: [] },
      ],
    };
    const routes = createConfigRoutes(...args);
    const agent = new Hono();
    agent.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'internal-test',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    agent.route('/', routes);
    const operator = withOperatorPrincipal(routes);
    const write = (app: Hono, fallbacks: Record<string, string[]>) =>
      app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelConnectionFallbacks: fallbacks }),
      });
    const reordered = { primary: ['alternate', 'fallback'] };
    expect((await write(agent, reordered)).status).toBe(403);
    const disabled = await write(operator, reordered);
    expect(disabled.status).toBe(404);
    expect(await json(disabled)).toMatchObject({
      success: false,
      error: 'Provider failover is not available on this Station.',
    });
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    expect((await write(operator, saved)).status).toBe(200);
    expect((await loader.loadAppConfig()).modelConnectionFallbacks).toEqual(
      saved,
    );

    enabled = true;
    for (const invalid of ['missing', 'speech-only']) {
      const rejected = await write(operator, { primary: [invalid] });
      expect(rejected.status).toBe(400);
      expect((await json(rejected)).error).toContain(
        'existing Model Connections',
      );
    }
    expect((await loader.loadAppConfig()).modelConnectionFallbacks).toEqual(
      saved,
    );
    expect((await write(operator, reordered)).status).toBe(200);
    expect((await loader.loadAppConfig()).modelConnectionFallbacks).toEqual(
      reordered,
    );
  });

  test('approval origin changes require the bound operator and reject noncanonical origins', async () => {
    const loader = createMockConfigLoader();
    const activateConfiguration = vi.fn(async () => {
      throw new Error('agent provider is unavailable');
    });
    const request = (origin: unknown) => ({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trustedConsentOrigin: origin }),
    });
    const refused = createConfigRoutes(loader as any, mockLogger);
    expect(
      (await refused.request('/app', request('https://approvals.example.test')))
        .status,
    ).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    const disabled = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => true,
    );
    expect(
      (
        await disabled.request(
          '/app',
          request('https://approvals.example.test'),
        )
      ).status,
    ).toBe(404);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    const operator = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      activateConfiguration,
      undefined,
      undefined,
      undefined,
      undefined,
      () => true,
      undefined,
      undefined,
      undefined,
      undefined,
      () => true,
    );
    for (const origin of [
      'http://example.test',
      'https://127.0.0.1',
      'https://example.test/path',
      'https://EXAMPLE.test',
      7,
    ]) {
      expect((await operator.request('/app', request(origin))).status).toBe(
        400,
      );
    }
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    expect(
      (
        await operator.request(
          '/app',
          request('https://approvals.example.test'),
        )
      ).status,
    ).toBe(200);
    expect(
      (await json(await operator.request('/app'))).data.trustedConsentOrigin,
    ).toBe('https://approvals.example.test');
    expect(activateConfiguration).not.toHaveBeenCalled();
    expect((await operator.request('/app', request(''))).status).toBe(200);
    expect(
      (await json(await operator.request('/app'))).data.trustedConsentOrigin,
    ).toBe('');
  });
  test('renaming the Station is the bound operator’s, and a second reader sees the new name', async () => {
    const loader = createMockConfigLoader();
    const request = (stationName: unknown) => ({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stationName }),
    });
    // A paired device that is not the operator cannot rename the Station.
    const visitor = createConfigRoutes(loader as any, mockLogger);
    const refusal = await visitor.request('/app', request('Studio Mac'));
    expect(refusal.status).toBe(403);
    expect((await json(refusal)).error).toContain('rename the Station');
    expect(loader.updateAppConfig).not.toHaveBeenCalled();

    const operator = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => true,
    );
    const saved = await operator.request('/app', request('Studio Mac'));
    expect(saved.status).toBe(200);
    // A second browser, built from the same stored config, reads the name.
    const secondReader = createConfigRoutes(loader as any, mockLogger);
    expect(
      (await json(await secondReader.request('/app'))).data.stationName,
    ).toBe('Studio Mac');

    // The name is one printable line: empty, padded, over-long and
    // bidirectional or zero-width names are refused and change nothing.
    for (const bad of [
      '',
      ' padded',
      'x'.repeat(65),
      'Studio' + String.fromCharCode(0x202e) + 'Mac',
      'Studio' + String.fromCharCode(0x200b) + 'Mac',
      'Studio' + String.fromCharCode(10) + 'Mac',
      42,
    ]) {
      const response = await operator.request('/app', request(bad));
      expect(response.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await json(await operator.request('/app'))).data.stationName).toBe(
      'Studio Mac',
    );
  });
  test('nearby discovery requires the bound local operator, persists opt-in, and reports listener reality separately', async () => {
    const loader = createMockConfigLoader();
    const refused = createConfigRoutes(loader as any, mockLogger);
    const request = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lanDiscoveryEnabled: true }),
    };
    const denial = await refused.request('/app', request);
    expect(denial.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    const operator = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => true,
    );
    const saved = await operator.request('/app', request);
    expect(saved.status).toBe(200);
    expect((await json(saved)).data.lanDiscoveryEnabled).toBe(true);
    const read = await json(await operator.request('/app'));
    expect(read.data.lanDiscoveryStatus.state).toBe('unavailable');
    const disabled = await operator.request('/app', {
      ...request,
      body: JSON.stringify({ lanDiscoveryEnabled: false }),
    });
    expect(disabled.status).toBe(200);
    expect(
      (await json(await operator.request('/app'))).data.lanDiscoveryStatus
        .state,
    ).toBe('disabled');
    const invalid = await operator.request('/app', {
      ...request,
      body: JSON.stringify({ lanDiscoveryEnabled: 'true' }),
    });
    expect(invalid.status).toBe(400);
  });

  test('#6048: only the local operator turns the Wi-Fi listener on or confirms its network; any owner turns it off; the managed policy decides first', async () => {
    const loader = createMockConfigLoader();
    const wifi = (gatewayMac: string) => ({
      kind: 'usable' as const,
      network: {
        interface: 'en0',
        address: '192.168.50.124',
        subnet: '192.168.50.0/24',
        gateway: '192.168.50.1',
        gatewayMac,
      },
    });
    let network: LanNetworkObservation = wifi('04:42:1a:91:79:90');
    const listeners = lanListenersFor(loader, {
      network: async () => network,
      intervalMs: 25,
    });
    // A loopback API listener; each Wi-Fi listener binds an ephemeral
    // loopback port in its place, since this test cannot own the address.
    const primary = createServer();
    await listenDirect(primary, { port: 0, host: '127.0.0.1' });
    await listeners.attach({
      primary,
      createServer,
      listen: (server) => listenDirect(server, { port: 0, host: '127.0.0.1' }),
    });

    // The principals the auth boundary stamps, bound by its one write point.
    const principals = {
      // The desktop app's local grant: home possession.
      operator: {
        kind: 'credential',
        credential: 'desktop',
        authority: 'device-credential',
        source: 'bearer',
        deviceId: 'desktop',
        locality: 'home-possession',
        mintKind: 'local-grant',
      },
      // The owner's own phone, over a tailnet, the relay or this Wi-Fi.
      ownerDevice: {
        kind: 'credential',
        credential: 'phone',
        authority: 'device-credential',
        source: 'bearer',
        deviceId: 'phone',
        standing: 'owner-device',
      },
      // Station's internal token carries home possession, and is an agent.
      agent: {
        kind: 'internal',
        credential: 'internal',
        authority: undefined,
        source: 'bearer',
        locality: 'home-possession',
      },
      // A paired device that is not the owner's.
      visitor: {
        kind: 'credential',
        credential: 'guest',
        authority: 'device-credential',
        source: 'bearer',
        deviceId: 'guest',
      },
    } as const;
    const as = (who: keyof typeof principals) => {
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principals[who]);
        bindRuntimeLocalOperator(c.req.raw);
        await next();
      });
      app.route(
        '/',
        createConfigRoutes(
          loader as any,
          mockLogger,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          // Production's contribution gate: the owner, at the host or
          // through one of their own devices.
          (request) => isBoundRuntimeOwner(request),
        ),
      );
      return app;
    };
    const put = (who: keyof typeof principals, enabled: unknown) =>
      as(who).request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lanListenerEnabled: enabled }),
      });
    const confirmNetwork = (who: keyof typeof principals) =>
      as(who).request('/lan-listener/network', { method: 'POST' });
    const status = async () =>
      (await json(await as('operator').request('/app'))).data.lanListenerStatus;
    const recorded = join(
      loader.getProjectHomeDir(),
      'config',
      'lan-listener-network.json',
    );
    const recordedNetwork = () => {
      try {
        return JSON.parse(readFileSync(recorded, 'utf8'));
      } catch {
        return undefined;
      }
    };

    try {
      // The owner's own device and an agent with home possession are
      // refused; nothing is saved and no network is recorded.
      for (const who of ['ownerDevice', 'agent', 'visitor'] as const) {
        const refused = await put(who, true);
        expect(refused.status, who).toBe(403);
        expect((await json(refused)).error, who).toBe(
          'Only this Station’s local operator can let devices on this Wi-Fi connect.',
        );
      }
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
      expect(recordedNetwork()).toBeUndefined();
      expect((await put('operator', 'true')).status).toBe(400);
      // Nothing to confirm while it is off.
      expect((await confirmNetwork('operator')).status).toBe(409);

      const saved = await put('operator', true);
      expect(saved.status).toBe(200);
      expect((await json(saved)).data.lanListenerEnabled).toBe(true);
      // Turning it on recorded this network, and the listener opened there.
      expect(recordedNetwork()).toEqual({
        interface: 'en0',
        subnet: '192.168.50.0/24',
        gatewayMac: '04:42:1a:91:79:90',
      });
      expect(await status()).toMatchObject({
        state: 'listening',
        addresses: ['192.168.50.124'],
      });

      // The same subnet behind another router: paused, and only the local
      // operator may confirm it.
      network = wifi('aa:bb:cc:00:00:01');
      await vi.waitFor(async () =>
        expect(await status()).toEqual({
          state: 'paused',
          message: 'Paused: this computer is on a different network.',
        }),
      );
      for (const who of ['ownerDevice', 'agent'] as const) {
        const refused = await confirmNetwork(who);
        expect(refused.status, who).toBe(403);
        expect((await json(refused)).error).toBe(
          'Only this Station’s local operator can let devices on this Wi-Fi connect.',
        );
      }
      expect(recordedNetwork().gatewayMac).toBe('04:42:1a:91:79:90');
      expect((await status()).state).toBe('paused');
      const confirmed = await confirmNetwork('operator');
      expect(confirmed.status).toBe(200);
      expect((await json(confirmed)).data).toMatchObject({
        state: 'listening',
        addresses: ['192.168.50.124'],
      });
      expect(recordedNetwork().gatewayMac).toBe('aa:bb:cc:00:00:01');

      // A device that is not the owner's cannot turn it off; the owner's
      // own device can, and the network is forgotten.
      const visitorOff = await put('visitor', false);
      expect(visitorOff.status).toBe(403);
      expect((await json(visitorOff)).error).toBe(
        'Only this Station’s operator can change Wi-Fi connections.',
      );
      expect((await put('ownerDevice', false)).status).toBe(200);
      expect((await status()).state).toBe('disabled');
      expect(listeners.servers().size).toBe(0);
      expect(recordedNetwork()).toBeUndefined();

      listeners.refuseByManagedPolicy("Acme's policy manages remote access.");
      for (const response of [
        await put('operator', true),
        await confirmNetwork('operator'),
      ]) {
        expect(response.status).toBe(403);
        expect(await json(response)).toMatchObject({
          success: false,
          code: 'managed-policy-remote-clients',
          error: "Acme's policy manages remote access.",
        });
      }
      expect(await status()).toMatchObject({
        state: 'disabled',
        managedPolicy: true,
      });
    } finally {
      await listeners.detach();
      await new Promise<void>((resolve) => primary.close(() => resolve()));
    }
  });

  test('log-level edit requires revision and idempotency, deduplicates replay, and conflicts on stale revision', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const initial = await json(await app.request('/app/log-level'));

    const headers = {
      'Content-Type': 'application/json',
      'If-Match': initial.revision,
      'Idempotency-Key': 'config-edit-00000001',
    };
    const first = await app.request('/app/log-level', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ value: 'debug' }),
    });
    expect(first.status).toBe(200);
    const firstBody = await json(first);

    // Re-create the route/service to prove the receipt survives a process restart.
    const restartedApp = createConfigRoutes(loader as any, mockLogger);
    const replay = await restartedApp.request('/app/log-level', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ value: 'debug' }),
    });
    expect(replay.status).toBe(200);
    expect(await json(replay)).toEqual(firstBody);
    expect(loader.updateAppConfig).toHaveBeenCalledTimes(1);

    const reusedWithDifferentPayload = await restartedApp.request(
      '/app/log-level',
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({ value: 'warn' }),
      },
    );
    expect(reusedWithDifferentPayload.status).toBe(409);
    expect(await json(reusedWithDifferentPayload)).toMatchObject({
      error: 'idempotency_key_conflict',
    });

    const stale = await app.request('/app/log-level', {
      method: 'PUT',
      headers: { ...headers, 'Idempotency-Key': 'config-edit-00000002' },
      body: JSON.stringify({ value: 'trace' }),
    });
    expect(stale.status).toBe(409);
    expect(await json(stale)).toMatchObject({
      error: 'config_conflict',
      currentValue: 'debug',
      currentRevision: firstBody.revision,
    });
  });

  test('GET /app returns config', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const body = await json(await app.request('/app'));
    expect(body.success).toBe(true);
    expect(body.data.defaultModel).toBe('claude-3');
  });

  test('GET /app omits legacy credential application authority', async () => {
    const loader = createMockConfigLoader();
    loader.loadAppConfig.mockResolvedValueOnce({
      defaultModel: 'claude-3',
      agentConnections: {
        codex: {
          credentialRecovery: {
            pendingApplication: {
              candidateProfileRef: 'candidate',
              attemptId: 'opaque-attempt',
            },
            applicationReceipts: [
              {
                attemptId: 'opaque-receipt',
                candidateProfileRef: 'candidate',
                outcome: 'adopted',
                recordedAt: '2026-08-13T00:00:00.000Z',
              },
            ],
          },
        },
      },
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const body = await json(await app.request('/app'));
    expect(JSON.stringify(body)).not.toContain('opaque-attempt');
    expect(JSON.stringify(body)).not.toContain('opaque-receipt');
    expect(
      body.data.agentConnections.codex.credentialRecovery,
    ).not.toHaveProperty('pendingApplication');
  });

  test('GET followed by an unrelated PUT cannot preserve legacy application authority', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      region: 'us-east-1',
      agentConnections: {
        codex: {
          credentialRecovery: {
            pendingApplication: {
              candidateProfileRef: 'candidate',
              attemptId: 'private-pending',
            },
            applicationReceipts: [
              {
                attemptId: 'private-receipt',
                candidateProfileRef: 'candidate',
                outcome: 'adopted',
                recordedAt: '2026-08-13T00:00:00.000Z',
              },
            ],
          },
        },
      },
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const get = await json(await app.request('/app'));
    const put = await json(
      await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...get.data, region: 'us-west-2' }),
      }),
    );
    const persisted = await loader.loadAppConfig();
    expect(
      persisted.agentConnections.codex.credentialRecovery,
    ).not.toHaveProperty('pendingApplication');
    expect(
      persisted.agentConnections.codex.credentialRecovery,
    ).not.toHaveProperty('applicationReceipts');
    for (const value of [
      JSON.stringify(get),
      JSON.stringify(put),
      JSON.stringify(mockLogger.info.mock.calls),
    ]) {
      expect(value).not.toContain('private-pending');
      expect(value).not.toContain('private-receipt');
    }
  });

  describe('#2966: credential profile env overlays', () => {
    const canary = 'sk-live-canary';
    const routed = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318' };
    // A hand-edited app.json: the raw invalid overlay has not been through a
    // registry write yet.
    const handEdited = () => ({
      defaultModel: 'claude-3',
      region: 'us-east-1',
      agentConnections: {
        claude: {
          credentialRecovery: {
            profiles: [
              { ref: 'proxy', label: 'Proxy', env: routed },
              {
                ref: 'pasted',
                env: { ...routed, ANTHROPIC_API_KEY: canary },
              },
            ],
            group: {
              profileRefs: ['proxy', 'pasted'],
              enrolledProfileRefs: [],
            },
          },
        },
      },
    });

    test('GET /app returns an invalid overlay only as its value-free marker and a valid overlay as-is', async () => {
      const loader = createMockConfigLoader(handEdited());
      const app = createConfigRoutes(loader as any, mockLogger);
      const res = await app.request('/app');
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(canary);
      const body = JSON.parse(text);
      expect(
        body.data.agentConnections.claude.credentialRecovery.profiles,
      ).toEqual([
        { ref: 'proxy', label: 'Proxy', env: routed },
        { ref: 'pasted', envInvalid: { names: ['ANTHROPIC_API_KEY'] } },
      ]);
      expect(
        body.data.agentConnections.claude.credentialRecovery.group,
      ).toEqual({ profileRefs: ['proxy', 'pasted'], enrolledProfileRefs: [] });
    });

    test('an unrelated PUT /app response and its log never carry the invalid values, and a GET-then-PUT round trip persists only the marker', async () => {
      mockLogger.info.mockClear();
      const loader = createMockConfigLoader(handEdited());
      const app = createConfigRoutes(loader as any, mockLogger);
      const unrelated = await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ region: 'us-west-2' }),
      });
      expect(unrelated.status).toBe(200);
      expect(await unrelated.text()).not.toContain(canary);
      expect(JSON.stringify(mockLogger.info.mock.calls)).not.toContain(canary);

      const get = await json(await app.request('/app'));
      const roundTrip = await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...get.data, region: 'eu-west-1' }),
      });
      expect(roundTrip.status).toBe(200);
      const persisted = await loader.loadAppConfig();
      expect(JSON.stringify(persisted)).not.toContain(canary);
      expect(
        persisted.agentConnections.claude.credentialRecovery.profiles[1],
      ).toEqual({
        ref: 'pasted',
        envInvalid: { names: ['ANTHROPIC_API_KEY'] },
      });
    });

    test('PUT /app with a raw invalid overlay (a settings import) persists only the marker', async () => {
      const loader = createMockConfigLoader({ region: 'us-east-1' });
      const app = createConfigRoutes(loader as any, mockLogger);
      const res = await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          agentConnections: handEdited().agentConnections,
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain(canary);
      const persisted = await loader.loadAppConfig();
      expect(JSON.stringify(persisted)).not.toContain(canary);
      expect(
        persisted.agentConnections.claude.credentialRecovery.profiles,
      ).toEqual([
        { ref: 'proxy', label: 'Proxy', env: routed },
        { ref: 'pasted', envInvalid: { names: ['ANTHROPIC_API_KEY'] } },
      ]);
      expect(
        persisted.agentConnections.claude.credentialRecovery.group,
      ).toEqual({ profileRefs: ['proxy', 'pasted'], enrolledProfileRefs: [] });
    });
  });

  test('GET /app injects mcpUiFrameOrigin when the frame server is running', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      () => 'http://127.0.0.1:4555',
    );
    const body = await json(await app.request('/app'));
    expect(body.data.mcpUiFrameOrigin).toBe('http://127.0.0.1:4555');
  });

  test('GET /app omits mcpUiFrameOrigin when no frame server is running', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      () => undefined,
    );
    const body = await json(await app.request('/app'));
    expect('mcpUiFrameOrigin' in body.data).toBe(false);
  });

  // #1582 D9: the Settings "Terminal shell" input had no hint at all, and a
  // hard-coded one would be wrong on any host whose SHELL differs. The value
  // is derived from the same resolver a terminal spawn walks, and it is the
  // DEFAULT (what happens if the field is left empty) — never the configured
  // value, which the input renders itself.
  test('GET /app reports the shell this host would try when terminalShell is unset', async () => {
    const loader = createMockConfigLoader({ terminalShell: '/usr/bin/nu' });
    const app = createConfigRoutes(loader as any, mockLogger);
    const body = await json(await app.request('/app'));
    // Pinned independently of the derivation, or the assertion moves with it:
    // on a host that sets SHELL that is the answer, and on one that does not
    // it is the platform's own first fallback.
    const expected =
      process.env.SHELL ??
      (process.platform === 'win32'
        ? (process.env.COMSPEC ?? 'C:\\Program Files\\Git\\bin\\bash.exe')
        : '/bin/zsh');
    expect(body.data.defaultTerminalShell).toBe(expected);
    // ...and it agrees with the resolver a spawn walks, which is the point.
    expect(body.data.defaultTerminalShell).toBe(
      defaultTerminalShell({ platform: process.platform, env: process.env })
        ?.shell,
    );
    // The configured value is reported separately and must not become the
    // default it is an override of.
    expect(body.data.terminalShell).toBe('/usr/bin/nu');
    expect(body.data.defaultTerminalShell).not.toBe('/usr/bin/nu');
  });

  test('GET /app injects the runtime-only pluginFrameOrigin', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      undefined,
      () => 'http://127.0.0.1:4555',
    );
    const body = await json(await app.request('/app'));
    expect(body.data.pluginFrameOrigin).toBe('http://127.0.0.1:4555');
  });

  test('PUT /app updates config', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const res = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultModel: 'gpt-4' }),
    });
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data.defaultModel).toBe('gpt-4');
  });

  test('#4769: PUT /app refuses a confinedNetwork with an allowed host the broker cannot read, and saves a valid one', async () => {
    for (const confinedNetwork of [
      { mode: 'restricted', allowedHosts: ['bad host!'] },
      { mode: 'restricted', allowedHosts: ['https://x.com'] },
      { mode: 'restricted' },
      { mode: 'loopback' },
    ]) {
      const loader = createMockConfigLoader();
      const app = createConfigRoutes(loader as any, mockLogger);
      const response = await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confinedNetwork }),
      });
      expect(response.status, JSON.stringify(confinedNetwork)).toBe(400);
      await expect(json(response)).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('confinedNetwork'),
      });
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
    }
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const saved = await withOperatorPrincipal(app).request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confinedNetwork: {
          mode: 'restricted',
          allowedHosts: ['registry.npmjs.org', '*.github.com'],
        },
      }),
    });
    expect(saved.status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        confinedNetwork: {
          mode: 'restricted',
          allowedHosts: ['registry.npmjs.org', '*.github.com'],
        },
      }),
    );
  });

  test('#4769: an agent cannot change the confined network policy, not even to widen its own; the operator can', async () => {
    const loader = createMockConfigLoader();
    const app = new Hono();
    let agent = true;
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(
        c.req.raw,
        agent
          ? {
              kind: 'internal',
              credential: 'internal-test',
              authority: 'operator-credential',
              source: 'bearer',
            }
          : {
              kind: 'credential',
              credential: 'operator-test',
              authority: 'operator-credential',
              source: 'bearer',
            },
      );
      await next();
    });
    app.route('/', createConfigRoutes(loader as any, mockLogger));
    const put = (confinedNetwork: unknown) =>
      app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confinedNetwork }),
      });
    for (const value of [
      { mode: 'full' },
      { mode: 'restricted', allowedHosts: ['exfil.example'] },
      null,
    ]) {
      const refused = await put(value);
      expect(refused.status, JSON.stringify(value)).toBe(403);
      expect((await json(refused)).error).toContain(
        'cannot change the confined network policy',
      );
    }
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    agent = false;
    expect((await put({ mode: 'full' })).status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalledWith(
      expect.objectContaining({ confinedNetwork: { mode: 'full' } }),
    );
  });

  test('parallel writer policies are operator-owned and readable through app config', async () => {
    const loader = createMockConfigLoader();
    const app = new Hono();
    let kind: 'internal' | 'credential' = 'internal';
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind,
        credential: 'test',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route('/', createConfigRoutes(loader as any, mockLogger));
    const put = (policy: string) =>
      app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectParallelWriterPolicies: { workspace: policy },
        }),
      });

    expect(await json(await app.request('/app'))).toMatchObject({
      data: { projectParallelWriterPolicies: {} },
    });
    expect((await put('share-with-warning')).status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    kind = 'credential';
    expect((await put('typo')).status).toBe(400);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    expect((await put('refuse')).status).toBe(200);
    expect(await json(await app.request('/app'))).toMatchObject({
      data: { projectParallelWriterPolicies: { workspace: 'refuse' } },
    });

    kind = 'internal';
    const echoed = await json(await app.request('/app'));
    const roundTrip = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...echoed.data, region: 'eu-west-1' }),
    });
    expect(roundTrip.status).toBe(200);
    expect(await loader.loadAppConfig()).toMatchObject({
      region: 'eu-west-1',
      projectParallelWriterPolicies: { workspace: 'refuse' },
    });
  });

  test('PUT /app rejects injected legacy credential application authority', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const response = await app.request('/app', {
      method: 'PUT',
      body: JSON.stringify({
        agentConnections: {
          codex: {
            credentialRecovery: {
              pendingApplication: {
                attemptId: 'forged',
                candidateProfileRef: 'candidate',
              },
            },
          },
        },
      }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(response.status).toBe(400);
    await expect(json(response)).resolves.toMatchObject({ success: false });
  });

  // Operator-only (2026-12-24): one opens local-network discovery, the other
  // moves people's data.
  test.each([['desktopNearbyDiscovery'], ['conversationRetention']] as const)(
    'an agent cannot turn on %s; the operator can',
    async (key) => {
      const loader = createMockConfigLoader();
      const app = new Hono();
      let agent = true;
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(
          c.req.raw,
          agent
            ? {
                kind: 'internal',
                credential: 'internal-test',
                authority: 'operator-credential',
                source: 'bearer',
              }
            : {
                kind: 'credential',
                credential: 'operator-test',
                authority: 'operator-credential',
                source: 'bearer',
              },
        );
        await next();
      });
      app.route('/', createConfigRoutes(loader as any, mockLogger));
      const turnOn = () =>
        app.request('/app', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [key]: true }),
        });
      expect((await turnOn()).status).toBe(403);
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
      agent = false;
      expect((await turnOn()).status).toBe(200);
      expect(loader.updateAppConfig).toHaveBeenCalled();
    },
  );

  describe('#3994: terminal history retention', () => {
    const put = async (body: object, initial?: Record<string, unknown>) => {
      const loader = createMockConfigLoader(
        initial ?? { defaultModel: 'claude-3', region: 'us-east-1' },
      );
      const app = createConfigRoutes(loader as any, mockLogger);
      const response = await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { response, body: await json(response), loader };
    };

    test('in-range values save', async () => {
      const { response, loader } = await put({
        terminalHistoryEnabled: false,
        terminalHistoryDirectory: '/var/station/terminals',
        terminalHistoryMaxAgeDays: 7,
        terminalHistoryMaxTerminalMiB: 32,
        terminalHistoryMaxTotalMiB: 64,
      });
      expect(response.status).toBe(200);
      expect(loader.updateAppConfig).toHaveBeenCalled();
    });

    test.each([
      [{ terminalHistoryMaxAgeDays: 0 }, 'expected at least 1'],
      [{ terminalHistoryMaxAgeDays: 3651 }, 'expected at most 3650'],
      [{ terminalHistoryMaxAgeDays: 1.5 }, 'expected an integer'],
      [{ terminalHistoryMaxTerminalMiB: 1025 }, 'expected at most 1024'],
      [{ terminalHistoryMaxTotalMiB: 15 }, 'expected at least 16'],
      [{ terminalHistoryEnabled: 'yes' }, 'expected a boolean'],
      [
        { terminalHistoryDirectory: 'relative/journals' },
        'expected an absolute path',
      ],
      [
        { terminalHistoryMaxTerminalMiB: 64, terminalHistoryMaxTotalMiB: 32 },
        'at least the per-terminal size',
      ],
    ])('%o is refused, not clamped', async (update, message) => {
      const { response, body, loader } = await put(update);
      expect(response.status).toBe(400);
      expect(JSON.stringify(body)).toContain(message);
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
    });

    test('an agent cannot move terminal history; the operator can', async () => {
      const loader = createMockConfigLoader();
      const app = new Hono();
      let agent = true;
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(
          c.req.raw,
          agent
            ? {
                kind: 'internal',
                credential: 'internal-test',
                authority: 'operator-credential',
                source: 'bearer',
              }
            : {
                kind: 'credential',
                credential: 'operator-test',
                authority: 'operator-credential',
                source: 'bearer',
              },
        );
        await next();
      });
      app.route('/', createConfigRoutes(loader as any, mockLogger));
      const move = () =>
        app.request('/app', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ terminalHistoryDirectory: '/tmp/elsewhere' }),
        });
      const refused = await move();
      expect(refused.status).toBe(403);
      expect((await json(refused)).error).toContain(
        'cannot move terminal history',
      );
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
      agent = false;
      expect((await move()).status).toBe(200);
    });

    test('a history location that cannot be kept private is refused before it is saved', async () => {
      const loader = createMockConfigLoader();
      const probed: string[] = [];
      const app = createConfigRoutes(
        loader as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (directory: string) => {
          probed.push(directory);
          return directory.includes('fat')
            ? "Terminal history can't be kept private in this folder."
            : null;
        },
      );
      const move = (terminalHistoryDirectory: string) =>
        app.request('/app', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ terminalHistoryDirectory }),
        });
      const refused = await move('/mnt/fat-usb/journals');
      expect(refused.status).toBe(400);
      expect((await json(refused)).error).toContain("can't be kept private");
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
      expect((await move('/var/station/journals')).status).toBe(200);
      expect(probed).toHaveLength(2);
    });

    test('Reset Station settings clears each one back to its default', async () => {
      const home = makeTempDir('station-retention-reset-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      await loader.loadAppConfig();
      const app = createConfigRoutes(loader, mockLogger);
      const put = (body: object) =>
        app.request('/app', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      const keys = [
        'terminalHistoryEnabled',
        'terminalHistoryDirectory',
        'terminalHistoryMaxAgeDays',
        'terminalHistoryMaxTerminalMiB',
        'terminalHistoryMaxTotalMiB',
      ];
      expect(
        (
          await put({
            terminalHistoryEnabled: false,
            terminalHistoryDirectory: join(home, 'journals'),
            terminalHistoryMaxAgeDays: 7,
            terminalHistoryMaxTerminalMiB: 32,
            terminalHistoryMaxTotalMiB: 64,
          })
        ).status,
      ).toBe(200);
      const stored = () =>
        JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf8'));
      for (const key of keys) expect(stored()).toHaveProperty(key);
      // What the Station reset sends: `null` for every stored key.
      const reset = await put(Object.fromEntries(keys.map((k) => [k, null])));
      expect(reset.status).toBe(200);
      for (const key of keys) expect(stored()).not.toHaveProperty(key);
    });

    test('the per-terminal size is checked against the saved total', async () => {
      const { response, body, loader } = await put(
        { terminalHistoryMaxTerminalMiB: 512 },
        { defaultModel: 'claude-3', terminalHistoryMaxTotalMiB: 256 },
      );
      expect(response.status).toBe(400);
      expect(body.error).toContain('at least the per-terminal size (512 MiB)');
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
    });
  });

  test('PUT /app refuses logLevel without mutating any settings', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const response = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logLevel: 'debug', region: 'eu-west-1' }),
    });
    expect(response.status).toBe(400);
    expect(await json(response)).toMatchObject({
      error: expect.stringContaining('/api/config/app/log-level'),
    });
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('PUT /app keeps persistence inside the configuration mutation', async () => {
    const loader = createMockConfigLoader();
    const mutationObserved = vi.fn();
    const applyConfigurationMutation = async <T>(
      operation: (beginMutation: () => void) => Promise<T>,
    ): Promise<T> => {
      mutationObserved();
      return operation(() => undefined);
    };
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      applyConfigurationMutation,
    );
    await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'eu-west-1' }),
    });
    expect(mutationObserved).toHaveBeenCalledOnce();
    expect(loader.updateAppConfig).toHaveBeenCalledOnce();
  });

  test('usage sharing can be turned off while Agent configuration is unavailable', async () => {
    const loader = createMockConfigLoader({
      telemetryTier: { operator: 'lite' },
    });
    const applyConfigurationMutation = vi.fn(async () => {
      throw new Error('Agent configuration is unavailable');
    });
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      applyConfigurationMutation,
    );
    const response = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetryTier: { operator: 'off' } }),
    });
    expect(response.status).toBe(200);
    expect(applyConfigurationMutation).not.toHaveBeenCalled();
    expect(loader.updateAppConfig).toHaveBeenCalledWith({
      telemetryTier: { operator: 'off' },
    });
  });

  test('GET /app includes provenance, with source "env" for injected runtime-derived keys', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      () => 'http://127.0.0.1:4555',
    );
    const body = await json(await app.request('/app'));
    expect(body.provenance.defaultModel).toEqual({ source: 'file' });
    expect(body.provenance.mcpUiFrameOrigin).toEqual({
      source: 'env',
      envVar: 'MCP_UI_FRAME_PORT',
    });
  });

  /**
   * #2144 slice 2. Two shapes, and the first one is the compatibility
   * claim: a read that names no project must be byte-identical to what it
   * was before the field existed. Asserted on the WHOLE entry (`toEqual`,
   * not `toMatchObject`) — a stray `scope` on an unscoped read is exactly
   * the regression this pins.
   */
  test('GET /app reports no scope when no project is named', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      defaultLLMProvider: 'station-local',
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const body = await json(await app.request('/app'));
    expect(body.provenance.defaultModel).toEqual({ source: 'file' });
    expect(body.provenance.defaultLLMProvider).toEqual({ source: 'file' });
  });

  test('GET /app?project= attributes overridden keys to the project and the rest to the Station', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      defaultLLMProvider: 'station-local',
      terminalShell: '/bin/zsh',
    });
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (slug) =>
        slug === 'atlas'
          ? ({
              id: 'p',
              slug: 'atlas',
              name: 'Atlas',
              createdAt: 'now',
              updatedAt: 'now',
              defaultProviderId: 'atlas-engine',
              defaultModel: 'atlas-model',
              defaultWorkspaceIsolation: 'worktree',
            } as never)
          : undefined,
    );
    const body = await json(await app.request('/app?project=atlas'));
    // The alias is applied: the project's `defaultProviderId` is what makes
    // the SETTING `defaultLLMProvider` project-scoped. The project carries
    // the WHOLE model pair here, which is what makes it an override at all —
    // see the half-pair case below.
    expect(body.provenance.defaultLLMProvider).toEqual({
      source: 'file',
      scope: 'project',
    });
    expect(body.provenance.defaultModel).toEqual({
      source: 'file',
      scope: 'project',
    });
    // Stored on the project but absent from the Station file — still a
    // project-scoped `file`, not the registry default it would otherwise be.
    expect(body.provenance.defaultWorkspaceIsolation).toEqual({
      source: 'file',
      scope: 'project',
    });
    // A key the project does not override stays the Station's.
    expect(body.provenance.terminalShell).toEqual({
      source: 'file',
      scope: 'station',
    });
    // Values are untouched: naming a project asks for provenance, not for a
    // different config document.
    expect(body.data.defaultLLMProvider).toBe('station-local');
  });

  /**
   * `ProviderService.resolveProviderAndModel` takes the project branch only
   * when the project has BOTH `defaultProviderId` and `defaultModel`
   * (provider-service.ts:283). A project carrying one of them resolves to the
   * Station pair entire, so naming the project as the source of either half
   * would describe a resolution that never happens.
   */
  test('GET /app?project= does not attribute a half model pair to the project', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      defaultLLMProvider: 'station-local',
    });
    const halfPair = (field: 'defaultProviderId' | 'defaultModel') =>
      createConfigRoutes(
        loader as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () =>
          ({
            id: 'p',
            slug: 'atlas',
            name: 'Atlas',
            createdAt: 'now',
            updatedAt: 'now',
            [field]: 'only-half',
            defaultWorkspaceIsolation: 'worktree',
          }) as never,
      );

    for (const field of ['defaultProviderId', 'defaultModel'] as const) {
      const body = await json(
        await halfPair(field).request('/app?project=atlas'),
      );
      expect(body.provenance.defaultLLMProvider, field).toEqual({
        source: 'file',
        scope: 'station',
      });
      expect(body.provenance.defaultModel, field).toEqual({
        source: 'file',
        scope: 'station',
      });
      // The isolation override is independent and survives — the pair rule
      // must not take unrelated keys down with it.
      expect(body.provenance.defaultWorkspaceIsolation, field).toEqual({
        source: 'file',
        scope: 'project',
      });
    }
  });

  /**
   * The REAL wrapper (`createConfigProjectReader`) over a stub adapter, so
   * the three outcomes are proved through the production join rather than a
   * test-local lambda that happens to behave the same way. The distinction
   * matters: before this round the wrapper matched the adapter's not-found
   * MESSAGE, which reported "no such project" for any error whose text
   * happened to contain those words.
   */
  describe('the project reader tells absence from failure', () => {
    const routesFor = (getProject: (slug: string) => never | any) =>
      createConfigRoutes(
        createMockConfigLoader() as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        createConfigProjectReader({ getProject } as never),
      );

    test('a slug with no record is absent — 404', async () => {
      const app = routesFor(() => {
        throw new FileStorageNotFoundError("Project 'ghost' not found");
      });
      const res = await app.request('/app?project=ghost');
      expect(res.status).toBe(404);
    });

    test('a slug that is not a path segment is a bad request — 400, and the slug is not echoed', async () => {
      const app = routesFor((slug) => {
        throw new InvalidPathSegmentError('project slug', slug);
      });
      const res = await app.request(
        `/app?project=${encodeURIComponent('../../etc/passwd')}`,
      );
      expect(res.status).toBe(400);
      const body = await json(res);
      expect(body.success).toBe(false);
      // The error class's own message quotes the value back; this one reaches
      // a caller who chose it, so it must not.
      expect(body.error).not.toContain('passwd');
      expect(body.error).not.toContain('..');
      expect(body.error).toBe(
        'The project query parameter must be a single project slug; no provenance was reported.',
      );
    });

    test('an unreadable store is a server fault — 500, not a missing project', async () => {
      const app = routesFor(() => {
        throw new FileStorageUnavailableError('Project storage is unavailable');
      });
      const res = await app.request('/app?project=atlas');
      expect(res.status).toBe(500);
      expect((await json(res)).success).toBe(false);
    });

    /**
     * The message-matching join this replaced: a storage FAILURE whose text
     * contains "not found" was reported as an absent project. Pinned so the
     * typed join cannot quietly regress to a substring test.
     */
    test('a read failure that merely mentions "not found" is still a failure', async () => {
      const app = routesFor(() => {
        throw new FileStorageUnavailableError(
          'Project storage is unavailable: mount point not found',
        );
      });
      expect((await app.request('/app?project=atlas')).status).toBe(500);
    });
  });

  test('GET /app?project= answers 404 for a slug this Station does not have', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => undefined,
    );
    const res = await app.request('/app?project=missing');
    expect(res.status).toBe(404);
    expect((await json(res)).success).toBe(false);
  });

  test('PUT /app strips runtime-derived keys (mcpUiFrameOrigin) and retired keys, and reports them as ignoredKeys, so a GET-then-PUT round trip cannot persist them', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const res = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultModel: 'gpt-4',
        mcpUiFrameOrigin: 'http://127.0.0.1:4555',
        managedChatOrchestration: true,
      }),
    });
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(loader.updateAppConfig).toHaveBeenCalledWith({
      defaultModel: 'gpt-4',
    });
    expect('mcpUiFrameOrigin' in body.data).toBe(false);
    expect('managedChatOrchestration' in body.data).toBe(false);
    expect(body.ignoredKeys).toEqual([
      { key: 'mcpUiFrameOrigin', reason: 'runtime-derived' },
      { key: 'managedChatOrchestration', reason: 'unknown' },
    ]);
  });

  test('PUT /app with an invalid enum value returns 400 with violations, and does not call updateAppConfig', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const res = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logLevel: 'nope' }),
    });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.success).toBe(false);
    expect(body.error).toContain('/api/config/app/log-level');
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('PUT /app rejects an invalid engine connection identity before persistence', async () => {
    const loader = createMockConfigLoader();
    const app = createConfigRoutes(loader as any, mockLogger);
    const res = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ builtinAgentEngineConnectionId: 'bad_id' }),
    });

    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.success).toBe(false);
    expect(body.error).toContain('builtinAgentEngineConnectionId');
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  describe('station#1194: rebindBuiltinAgents wiring', () => {
    test('PUT /app calls rebindBuiltinAgents when the update touches builtinAgentEngineConnectionId', async () => {
      const loader = createMockConfigLoader();
      const rebindBuiltinAgents = vi.fn().mockResolvedValue(undefined);
      const app = createConfigRoutes(
        loader as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        rebindBuiltinAgents,
      );
      const res = await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          builtinAgentEngineConnectionId: 'codex',
        }),
      });
      expect(res.status).toBe(200);
      expect(rebindBuiltinAgents).toHaveBeenCalledOnce();
    });

    test('PUT /app does NOT call rebindBuiltinAgents for an unrelated field', async () => {
      const loader = createMockConfigLoader();
      const rebindBuiltinAgents = vi.fn().mockResolvedValue(undefined);
      const app = createConfigRoutes(
        loader as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        rebindBuiltinAgents,
      );
      await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultModel: 'gpt-4' }),
      });
      expect(rebindBuiltinAgents).not.toHaveBeenCalled();
    });

    test('PUT /app setting builtinAgentEngineConnectionId to null (explicit Station) still triggers the rebind', async () => {
      const loader = createMockConfigLoader();
      const rebindBuiltinAgents = vi.fn().mockResolvedValue(undefined);
      const app = createConfigRoutes(
        loader as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        rebindBuiltinAgents,
      );
      const res = await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ builtinAgentEngineConnectionId: null }),
      });
      expect(res.status).toBe(200);
      expect(rebindBuiltinAgents).toHaveBeenCalledOnce();
    });

    test('a full-config round trip with an UNCHANGED builtinAgentEngineConnectionId does not rebind (SettingsView saves every registered key)', async () => {
      const loader = createMockConfigLoader();
      const rebindBuiltinAgents = vi.fn().mockResolvedValue(undefined);
      const app = createConfigRoutes(
        loader as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        rebindBuiltinAgents,
      );
      await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          builtinAgentEngineConnectionId: 'codex',
        }),
      });
      expect(rebindBuiltinAgents).toHaveBeenCalledOnce();

      // A settings-page save round-trips the whole config, including the
      // unchanged binding — presence alone must not rebind again (it made
      // every save serialize behind an engine rebind; caught live by
      // tests/settings.spec.ts 'save persists changes').
      await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultModel: 'claude-4',
          builtinAgentEngineConnectionId: 'codex',
        }),
      });
      expect(rebindBuiltinAgents).toHaveBeenCalledOnce();
    });
  });

  describe('station#1194 review round 2 (HIGH): cache invalidation on rebind', () => {
    test('PUT /app emits CONFIG_CHANGED (invalidates client agents cache) when builtinAgentEngineConnectionId changes', async () => {
      const loader = createMockConfigLoader();
      const eventBus = { emit: vi.fn() };
      const app = createConfigRoutes(
        loader as any,
        mockLogger,
        eventBus as any,
      );
      await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          builtinAgentEngineConnectionId: 'codex',
        }),
      });
      expect(eventBus.emit).toHaveBeenCalledWith('system:status-changed', {
        source: 'config',
      });
      expect(eventBus.emit).toHaveBeenCalledWith('config:changed', {
        source: 'config',
      });
    });

    test('PUT /app does NOT emit CONFIG_CHANGED for an unrelated field (SYSTEM_STATUS_CHANGED alone still fires)', async () => {
      const loader = createMockConfigLoader();
      const eventBus = { emit: vi.fn() };
      const app = createConfigRoutes(
        loader as any,
        mockLogger,
        eventBus as any,
      );
      await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultModel: 'gpt-4' }),
      });
      expect(eventBus.emit).toHaveBeenCalledWith('system:status-changed', {
        source: 'config',
      });
      expect(eventBus.emit).not.toHaveBeenCalledWith(
        'config:changed',
        expect.anything(),
      );
    });
  });
});

// station#settings-revamp slice-1 review findings 1 & 2: these run against a
// REAL ConfigLoader + real filesystem instead of the mock loader above,
// because both findings are about behavior that only exists at that layer
// (the on-load purge in `loadAppConfigFile`, the null-clearing merge in
// `mergeAppConfigUpdate`) — a mock loader can't exercise either.
describe('Config Routes (real ConfigLoader + filesystem)', () => {
  test('the operator can clear a saved approval origin with Dynamic HTTPS routes off, so it does not come back with the setting', async () => {
    const home = makeTempDir('station-config-approval-origin-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    const SAVED = 'https://approvals.example.test';
    const LEGACY = 'https://legacy.example.test';
    let settingOn = true;
    let operator = true;
    const args: Parameters<typeof createConfigRoutes> = [loader, mockLogger];
    args[8] = () => operator;
    args[13] = () => settingOn;
    const app = withOperatorPrincipal(createConfigRoutes(...args));
    const put = (body: object) =>
      app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const stored = () =>
      JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf8'))
        .trustedConsentOrigin;
    // The runtime's owner reads the saved value the same way, per request.
    const publications = new RoutePublications({
      appPorts: [5284],
      consentPort: 3285,
      enabled: () => settingOn,
      configuredOrigin: async () =>
        (await loader.loadAppConfig()).trustedConsentOrigin,
      legacyOrigin: LEGACY,
      cli: async (args) => ({
        exitCode: 0,
        stdout: JSON.stringify(
          args[0] === 'status'
            ? { Self: { DNSName: 'station.example.ts.net.', Online: true } }
            : { TCP: {}, Web: {} },
        ),
      }),
    });
    try {
      expect((await put({ trustedConsentOrigin: SAVED })).status).toBe(200);
      expect((await publications.resolve()).consentOrigin).toBe(SAVED);

      settingOn = false;
      // Saving a different origin still needs the setting.
      const changed = await put({
        trustedConsentOrigin: 'https://other.example.test',
      });
      expect(changed.status).toBe(404);
      expect(await json(changed)).toMatchObject({
        code: 'setting_disabled',
        setting: 'dynamicRoutePublications',
      });
      // Clearing it is still the operator's alone.
      operator = false;
      expect((await put({ trustedConsentOrigin: null })).status).toBe(403);
      expect(stored()).toBe(SAVED);
      operator = true;
      // Reset Station settings clears it with its other keys, setting off.
      const reset = await put({
        trustedConsentOrigin: null,
        lanDiscoveryEnabled: null,
      });
      expect(reset.status).toBe(200);
      expect(stored()).toBeUndefined();
      // Turning the setting back on uses the legacy startup origin, not the
      // origin that was cleared.
      settingOn = true;
      expect(await publications.resolve()).toMatchObject({
        consentOrigin: LEGACY,
        source: 'configured',
        status: 'ready',
      });

      // With the setting on, clearing works the same way.
      expect((await put({ trustedConsentOrigin: SAVED })).status).toBe(200);
      expect((await publications.resolve()).consentOrigin).toBe(SAVED);
      expect((await put({ trustedConsentOrigin: null })).status).toBe(200);
      expect(stored()).toBeUndefined();
      expect((await publications.resolve()).consentOrigin).toBe(LEGACY);
      // Any other value that is not a string is still refused.
      expect((await put({ trustedConsentOrigin: 7 })).status).toBe(400);
    } finally {
      loader.dispose();
    }
  });
  test('the settings round trip keeps engine environment values off responses and logs', async () => {
    const home = makeTempDir('station-config-engine-env-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    const app = withOperatorPrincipal(createConfigRoutes(loader, mockLogger));
    const value = 'fixture-engine-env-value';
    mockLogger.info.mockClear();
    try {
      await loader.updateAppConfig({
        agentConnections: {
          codex: { config: { env: { ENGINE_TOKEN: value } } },
        },
      });
      const read = await app.request('/app');
      expect(read.status).toBe(200);
      const { data } = await json(read);
      expect(data.agentConnections.codex.config).toEqual({
        envConfigured: ['ENGINE_TOKEN'],
      });
      const save = await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentConnections: data.agentConnections }),
      });
      expect(save.status).toBe(200);
      expect((await json(save)).data.agentConnections.codex.config).toEqual({
        envConfigured: ['ENGINE_TOKEN'],
      });
      expect(JSON.stringify(mockLogger.info.mock.calls)).not.toContain(value);
      const stored = JSON.parse(
        readFileSync(join(home, 'config', 'app.json'), 'utf8'),
      );
      expect(stored.agentConnections.codex.config).toEqual({
        env: { ENGINE_TOKEN: value },
      });
    } finally {
      loader.dispose();
    }
  });
  test('settings refuses edits that would reuse saved engine values under a changed launch configuration', async () => {
    const home = makeTempDir('station-config-engine-env-refusal-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    const beginMutation = vi.fn();
    const app = withOperatorPrincipal(
      createConfigRoutes(loader, mockLogger, undefined, (operation) =>
        operation(beginMutation),
      ),
    );
    try {
      await loader.updateAppConfig({
        agentConnections: {
          codex: {
            config: { env: { ENGINE_TOKEN: 'fixture-value', RETIRED: '' } },
          },
        },
      });
      const path = join(home, 'config', 'app.json');
      const before = readFileSync(path, 'utf8');
      const { data } = await json(await app.request('/app'));
      const observed = data.agentConnections.codex.config;
      const put = (config: Record<string, unknown>) =>
        app.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agentConnections: { codex: { config } } }),
        });
      for (const edit of [
        { env: { NODE_OPTIONS: '--no-warnings' } },
        { env: { ANTHROPIC_VERTEX_BASE_URL: 'https://example.invalid' } },
        { env: { HOME: '/fixture-home' } },
        { env: { RETIRED: 'different-value' } },
        { configHome: '/fixture-config' },
        { useAppHome: true },
        { proxyConnectionId: 'fixture-proxy' },
      ]) {
        const response = await put({ ...observed, ...edit });
        expect(response.status, JSON.stringify(edit)).toBe(400);
        expect((await json(response)).error).toMatch(
          /Enter the environment values again/,
        );
      }
      const missing = await put({ envConfigured: ['MISSING_TOKEN'] });
      expect(missing.status).toBe(400);
      expect((await json(missing)).error).toMatch(
        /Saved environment values could not be restored/,
      );
      expect(beginMutation).not.toHaveBeenCalled();
      expect(readFileSync(path, 'utf8')).toBe(before);

      const remove = await put({ envConfigured: ['ENGINE_TOKEN'] });
      expect(remove.status).toBe(200);
      expect(
        JSON.parse(readFileSync(path, 'utf8')).agentConnections.codex.config,
      ).toEqual({ env: { ENGINE_TOKEN: 'fixture-value' } });
      expect(beginMutation).toHaveBeenCalledOnce();
    } finally {
      loader.dispose();
    }
  });

  test('settings requires engine sign-in authority to change the sign-in namespace', async () => {
    const home = makeTempDir('station-config-engine-login-authority-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    const beginMutation = vi.fn();
    const routes = createConfigRoutes(
      loader,
      mockLogger,
      undefined,
      (operation) => operation(beginMutation),
    );
    const paired = new Hono<{ Variables: Record<string, unknown> }>();
    paired.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: 'paired',
        authority: undefined,
        deviceId: 'paired',
        deviceKind: 'device',
        source: 'bearer',
      });
      setGrantedPairingScope(c, 'orchestration:read orchestration:operate');
      await next();
    });
    paired.route('/', routes);
    const operator = withOperatorPrincipal(routes);
    const update = (
      app: Pick<Hono, 'request'>,
      config: Record<string, unknown>,
    ) =>
      app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentConnections: { codex: { config } } }),
      });
    try {
      await loader.updateAppConfig({ agentConnections: { codex: {} } });
      const path = join(home, 'config', 'app.json');
      const before = readFileSync(path, 'utf8');
      for (const config of [
        { configHome: '/fixture-config' },
        { useAppHome: true },
      ]) {
        const response = await update(paired, config);
        expect(response.status).toBe(403);
        expect(await json(response)).toMatchObject({
          persisted: false,
          error: expect.stringMatching(/permission to sign engines in/),
        });
      }
      expect(beginMutation).not.toHaveBeenCalled();
      expect(readFileSync(path, 'utf8')).toBe(before);
      const allowed = await update(operator, { configHome: '/fixture-config' });
      expect(allowed.status).toBe(200);
      expect(
        JSON.parse(readFileSync(path, 'utf8')).agentConnections.codex.config,
      ).toEqual({ configHome: '/fixture-config' });
      expect(beginMutation).toHaveBeenCalledOnce();
    } finally {
      loader.dispose();
    }
  });

  test('a kontour-only PUT preserves stored operator Off', async () => {
    const home = makeTempDir('station-tier-publisher-merge-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    const app = withOperatorPrincipal(createConfigRoutes(loader, mockLogger));
    try {
      await loader.loadAppConfig();
      await loader.updateAppConfig({
        telemetryTier: { kontour: 'lite', operator: 'off' },
      });
      const response = await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ telemetryTier: { kontour: 'off' } }),
      });
      expect(response.status).toBe(200);
      expect(
        JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf8'))
          .telemetryTier,
      ).toEqual({
        kontour: 'off',
        operator: 'off',
      });
      expect(await response.json()).toMatchObject({
        success: true,
        data: { telemetryTier: { kontour: 'off', operator: 'off' } },
      });
    } finally {
      loader.dispose();
    }
  });

  test.each([
    'publisher:writer',
    pluginTelemetryPublisherId(`sha256:${'a'.repeat(64)}`, 'writer'),
    pluginTelemetryPublisherId(
      `sha256:${'b'.repeat(64)}`,
      `a${'b'.repeat(127)}`,
    ),
    pluginTelemetryPublisherId(`sha256:${'c'.repeat(64)}`, 'writer_1.2:beta-3'),
  ] as const)(
    'publisher %s choices and policy persist through the app schema and restart',
    async (publisher) => {
      const home = makeTempDir('station-plugin-tier-persistence-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      const app = withOperatorPrincipal(createConfigRoutes(loader, mockLogger));
      try {
        await loader.loadAppConfig();
        const response = await app.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ telemetryTier: { [publisher]: 'off' } }),
        });
        expect(response.status, await response.clone().text()).toBe(200);
        const policy = await app.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            publicTelemetryRegistries: [
              'https://registry.example.test/catalog.json',
            ],
            telemetryPublisherPolicy: { [publisher]: 'off' },
          }),
        });
        expect(policy.status, await policy.clone().text()).toBe(200);
        const restarted = new ConfigLoader({
          projectHomeDir: home,
          watchFiles: false,
        });
        try {
          expect(await restarted.loadAppConfig()).toMatchObject({
            telemetryTier: { [publisher]: 'off' },
            publicTelemetryRegistries: [
              'https://registry.example.test/catalog.json',
            ],
            telemetryPublisherPolicy: { [publisher]: 'off' },
          });
        } finally {
          restarted.dispose();
        }
      } finally {
        loader.dispose();
      }
    },
  );

  test('paired devices cannot raise a plugin publisher above its policy default, while the operator can choose and peers can lower', async () => {
    const home = makeTempDir('station-plugin-policy-authority-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    await loader.loadAppConfig();
    await loader.updateAppConfig({
      telemetryPublisherPolicy: { 'publisher:writer': 'off' },
    });
    const paired = new Hono<{ Variables: Record<string, unknown> }>();
    paired.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: 'paired',
        authority: undefined,
        deviceId: 'paired',
        deviceKind: 'device',
        source: 'bearer',
      });
      setGrantedPairingScope(c, 'orchestration:read orchestration:operate');
      await next();
    });
    paired.route('/', createConfigRoutes(loader, mockLogger));
    const operator = withOperatorPrincipal(
      createConfigRoutes(loader, mockLogger),
    );
    const put = (app: Pick<Hono, 'request'>, tier: 'off' | 'lite') =>
      app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ telemetryTier: { 'publisher:writer': tier } }),
      });
    try {
      expect((await put(paired, 'lite')).status).toBe(403);
      expect(
        (await loader.loadAppConfig()).telemetryTier?.['publisher:writer'],
      ).toBeUndefined();
      for (const context of [
        { 'x-station-plugin-capability': 'forged' },
        { 'x-station-plugin': 'writer' },
        { 'sec-fetch-dest': 'iframe' },
      ]) {
        const response = await operator.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json', ...context },
          body: JSON.stringify({
            telemetryTier: { 'publisher:writer': 'lite' },
          }),
        });
        expect(response.status, JSON.stringify(context)).toBe(403);
      }
      expect((await put(operator, 'lite')).status).toBe(200);
      expect((await put(paired, 'off')).status).toBe(200);
      expect(
        (await loader.loadAppConfig()).telemetryTier?.['publisher:writer'],
      ).toBe('off');
    } finally {
      loader.dispose();
    }
  });

  test.each([
    { foo: 'full' },
    'full',
    null,
    ['full'],
    { operator: 'invalid' },
    { kontour: 'lite', foo: 'full' },
    ...[
      'publisher:constructor',
      'publisher:prototype',
      'publisher:__proto__',
      `publisher:constructor/writer`,
      `publisher:prototype/writer`,
      `publisher:${'a'.repeat(24)}/constructor`,
      `publisher:${'a'.repeat(24)}/prototype`,
      `publisher:${'a'.repeat(24)}/__proto__`,
      `publisher:${'A'.repeat(24)}/writer`,
      `publisher:${'a'.repeat(24)}/Writer`,
      `publisher:${'g'.repeat(24)}/writer`,
      `publisher:${'a'.repeat(23)}/writer`,
      `publisher:${'a'.repeat(25)}/writer`,
      `publisher:${'a'.repeat(24)}/${'w'.repeat(129)}`,
      `publisher:${'w'.repeat(129)}`,
      `publisher:${'a'.repeat(24)}/writer/extra`,
      `publisher:${'a'.repeat(24)}/writer name`,
      `publisher:${'a'.repeat(24)}/writer@name`,
      `publisher:${'a'.repeat(24)}/`,
    ].map((publisher) => ({ [publisher]: 'lite' })),
  ])(
    'malformed telemetryTier %j is rejected without persisting or exposing internals',
    async (telemetryTier) => {
      const home = makeTempDir('station-tier-validation-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      const app = new Hono();
      app.route('/', createConfigRoutes(loader, mockLogger));
      try {
        await loader.loadAppConfig();
        const before = readFileSync(join(home, 'config', 'app.json'), 'utf8');
        // The route and on-disk schema independently reject malformed IDs.
        expect(() =>
          validator.validateAppConfig({
            ...JSON.parse(before),
            telemetryTier,
          }),
        ).toThrow('Invalid app configuration');
        const response = await app.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ telemetryTier }),
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          success: false,
          error:
            'telemetryTier must be an object with valid publisher IDs and off/lite/full values.',
        });
        expect(readFileSync(join(home, 'config', 'app.json'), 'utf8')).toBe(
          before,
        );
      } finally {
        loader.dispose();
      }
    },
  );

  test.each(['agent', 'standard', 'manager'] as const)(
    'tier-only raises require consent authority (%s)',
    async (principal) => {
      const home = makeTempDir('station-tier-only-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      await loader.loadAppConfig();
      await loader.updateAppConfig({
        telemetryTier: { kontour: 'off', operator: 'off' },
      });
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(
          c.req.raw,
          principal === 'agent'
            ? {
                kind: 'internal',
                credential: 'internal-test',
                authority: 'operator-credential',
                source: 'bearer',
              }
            : {
                kind: 'credential',
                credential: 'paired-test',
                authority: undefined,
                deviceId: 'paired-test',
                deviceKind: 'device',
                source: 'bearer',
              },
        );
        setGrantedPairingScope(
          c as never,
          principal === 'standard'
            ? 'orchestration:read orchestration:operate'
            : 'orchestration:read orchestration:operate access:manage',
        );
        await next();
      });
      app.route('/', createConfigRoutes(loader, mockLogger));
      try {
        for (const payload of [
          ...(principal === 'agent'
            ? [{ telemetryTier: { operator: 'off' } }]
            : []),
          { telemetryTier: { operator: 'full' } },
          { telemetryEnabled: true },
        ]) {
          const before = readFileSync(join(home, 'config', 'app.json'), 'utf8');
          const response = await app.request('/app', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          expect(response.status).toBe(principal === 'manager' ? 200 : 403);
          if (principal !== 'manager')
            expect(readFileSync(join(home, 'config', 'app.json'), 'utf8')).toBe(
              before,
            );
          else {
            const persisted = JSON.parse(
              readFileSync(join(home, 'config', 'app.json'), 'utf8'),
            );
            expect(persisted.telemetryTier.operator).toBe('full');
            expect(persisted).not.toHaveProperty('telemetryEnabled');
          }
        }
      } finally {
        loader.dispose();
      }
    },
  );

  test.each([
    { tier: 'off', legacy: undefined, dnt: '', status: 403 },
    { tier: 'off', legacy: undefined, dnt: '1', status: 403 },
    { tier: '', legacy: 'false', dnt: '', status: 403 },
    { tier: 'lite', legacy: undefined, dnt: '1', status: 200 },
  ])(
    'tier-only raises respect the environment default ($tier/$legacy) independently of DNT=$dnt',
    async ({ tier, legacy, dnt, status }) => {
      vi.stubEnv('STATION_TELEMETRY_TIER', tier);
      vi.stubEnv('STATION_PRODUCT_TELEMETRY_ENABLED', legacy);
      vi.stubEnv('DO_NOT_TRACK', dnt);
      const home = makeTempDir('station-tier-default-authority-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          kind: 'credential',
          credential: 'standard-device',
          authority: undefined,
          deviceId: 'standard-device',
          deviceKind: 'device',
          source: 'bearer',
        });
        setGrantedPairingScope(
          c as never,
          'orchestration:read orchestration:operate',
        );
        await next();
      });
      app.route('/', createConfigRoutes(loader, mockLogger));
      const put = (value: string) =>
        app.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ telemetryTier: { operator: value } }),
        });
      try {
        await loader.loadAppConfig();
        const before = readFileSync(join(home, 'config', 'app.json'), 'utf8');
        expect((await put('lite')).status).toBe(status);
        if (status === 403)
          expect(readFileSync(join(home, 'config', 'app.json'), 'utf8')).toBe(
            before,
          );
        expect((await put('off')).status).toBe(200);
        expect((await loader.loadAppConfig()).telemetryTier?.operator).toBe(
          'off',
        );
      } finally {
        loader.dispose();
        vi.unstubAllEnvs();
      }
    },
  );

  test.each(['lite', 'off'] as const)(
    'a standard paired device can lower Full to %s but cannot raise it again',
    async (tier) => {
      const home = makeTempDir('station-tier-withdrawal-');
      const loader = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      await loader.loadAppConfig();
      await loader.updateAppConfig({
        telemetryTier: { operator: 'full', kontour: 'off' },
      });
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          kind: 'credential',
          credential: 'standard-device',
          authority: undefined,
          deviceId: 'standard-device',
          deviceKind: 'device',
          source: 'bearer',
        });
        setGrantedPairingScope(
          c as never,
          'orchestration:read orchestration:operate',
        );
        await next();
      });
      app.route('/', createConfigRoutes(loader, mockLogger));
      const put = (payload: unknown) =>
        app.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
      try {
        expect((await put({ telemetryTier: { operator: tier } })).status).toBe(
          200,
        );
        expect((await loader.loadAppConfig()).telemetryTier).toEqual({
          operator: tier,
          kontour: 'off',
        });
        expect(
          (await put({ telemetryTier: { operator: 'full' } })).status,
        ).toBe(403);
        expect((await put({ telemetryEnabled: true })).status).toBe(403);
        expect((await put({ telemetryEnabled: false })).status).toBe(200);
        const restarted = new ConfigLoader({
          projectHomeDir: home,
          watchFiles: false,
        });
        try {
          expect((await restarted.loadAppConfig()).telemetryTier).toEqual({
            operator: 'off',
            kontour: 'off',
          });
        } finally {
          restarted.dispose();
        }
      } finally {
        loader.dispose();
      }
    },
  );

  test('the internal Station principal cannot set delegation grants on app config', async () => {
    const loader = createMockConfigLoader();
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'internal-test',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route('/', createConfigRoutes(loader as never, mockLogger));
    const response = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delegationGrants: [], region: 'us-west-2' }),
    });
    expect(response.status).toBe(403);
    expect(loader.mutateAppConfig).not.toHaveBeenCalled();
  });

  test('the internal Station principal cannot change telemetry destinations even with manage scope', async () => {
    const loader = createMockConfigLoader();
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'internal-test',
        authority: 'operator-credential',
        source: 'bearer',
      });
      setGrantedPairingScope(
        c as never,
        'orchestration:read orchestration:operate access:manage',
      );
      await next();
    });
    app.route('/', createConfigRoutes(loader as never, mockLogger));
    const response = await app.request('/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        otelTelemetryEndpoint: 'https://collector.test',
        region: 'eu-west-1',
      }),
    });
    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('operator saves distinct product and collector destinations/references and a fresh loader reads only metadata', async () => {
    const home = makeTempDir('station-telemetry-config-route-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    await loader.loadAppConfig();
    const app = withOperatorPrincipal(createConfigRoutes(loader, mockLogger));
    const saved = {
      productTelemetryEndpoint: 'https://receiver.test/v1/product/events',
      productTelemetryKeyRef: 'product-source',
      otelTelemetryEndpoint: 'https://collector.test',
      otelTelemetryKeyRef: 'otel-source',
    };
    const request = (payload: unknown) =>
      app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    try {
      const response = await request(saved);
      expect(response.status).toBe(200);
      expect(await json(response)).toMatchObject({
        success: true,
        data: saved,
      });
      const persisted = readFileSync(join(home, 'config', 'app.json'), 'utf8');
      expect(JSON.parse(persisted)).toMatchObject(saved);
      const restarted = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      try {
        expect(await restarted.loadAppConfig()).toMatchObject(saved);
      } finally {
        restarted.dispose();
      }
      for (const address of [
        'https://user:private-key@receiver.test/events',
        'https://receiver.test/events?key=private-key',
        'https://receiver.test/events#private-key',
        'file:///private/key',
      ]) {
        const rejected = await request({
          productTelemetryEndpoint: address,
          terminalHistoryMaxAgeDays: 7,
        });
        expect(rejected.status).toBe(400);
        expect(await rejected.text()).not.toContain('private-key');
        expect(readFileSync(join(home, 'config', 'app.json'), 'utf8')).toBe(
          persisted,
        );
      }
      const cleared = await request({
        productTelemetryEndpoint: null,
        productTelemetryKeyRef: null,
        otelTelemetryEndpoint: null,
        otelTelemetryKeyRef: null,
      });
      expect(cleared.status).toBe(200);
      const after = JSON.parse(
        readFileSync(join(home, 'config', 'app.json'), 'utf8'),
      );
      for (const key of Object.keys(saved))
        expect(after).not.toHaveProperty(key);
    } finally {
      loader.dispose();
    }
  });

  test.each([
    undefined,
    'orchestration:read orchestration:operate',
    'orchestration:read orchestration:operate access:manage',
  ])(
    'telemetry settings require authenticated operator or explicit manage authority (%s)',
    async (scope) => {
      const loader = createMockConfigLoader();
      const outer = new Hono();
      outer.use('*', async (c, next) => {
        if (scope !== undefined) setGrantedPairingScope(c as never, scope);
        await next();
      });
      outer.route('/', createConfigRoutes(loader as never, mockLogger));
      const response = await outer.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          telemetryTier: { operator: 'off' },
          productTelemetryEndpoint: 'https://receiver.test/v1/product/events',
          productTelemetryKeyRef: 'product-source',
          region: 'eu-west-1',
        }),
      });
      if (scope?.includes('access:manage')) {
        expect(response.status).toBe(200);
        expect(loader.updateAppConfig).toHaveBeenCalledWith(
          expect.objectContaining({ productTelemetryKeyRef: 'product-source' }),
        );
      } else {
        expect(response.status).toBe(403);
        expect(loader.updateAppConfig).not.toHaveBeenCalled();
        const unrelated = await outer.request('/app', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ region: 'eu-west-1' }),
        });
        expect(unrelated.status).toBe(200);
      }
    },
  );

  test('date formats are rejected before persistence, while valid JSON options reach runtime instructions', async () => {
    const home = makeTempDir('station-template-format-route-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    await loader.loadAppConfig();
    const app = createConfigRoutes(loader, mockLogger);
    const path = join(home, 'config', 'app.json');
    const baseline = readFileSync(path, 'utf8');
    try {
      for (const format of [
        'YYYY-MM-DD',
        '[]',
        'null',
        '{"year":"banana"}',
        '{"timeStyle":"short"}',
        '{"mont":"2-digit"}',
        '{"hour12":"false"}',
        '{"fractionalSecondDigits":1.5}',
      ]) {
        const response = await app.request('/app', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            templateVariables: [{ key: 'YEAR', type: 'date', format }],
          }),
        });
        expect(response.status, format).toBe(400);
        expect((await json(response)).error).toContain('Format for "YEAR"');
        expect(readFileSync(path, 'utf8')).toBe(baseline);
      }
      const response = await app.request('/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateVariables: [
            { key: 'YEAR', type: 'date', format: '{"year":"numeric"}' },
          ],
        }),
      });
      expect(response.status).toBe(200);
      expect(
        replaceRuntimeTemplateVariables(
          'year={{YEAR}}',
          await loader.loadAppConfig(),
        ),
      ).toBe(`year=${new Date().getFullYear()}`);
    } finally {
      await loader.dispose();
    }
  });
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir('station-config-routes-');
  });

  test('GET /app never leaks a persisted runtime-derived or retired field back, even from a home polluted by the pre-sanitizer round trip', async () => {
    const configDir = join(tempDir, 'config');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(
      join(configDir, 'app.json'),
      JSON.stringify({
        defaultModel: 'x',
        invokeModel: 'y',
        structureModel: 'z',
        managedChatOrchestration: true,
        mcpUiFrameOrigin: 'http://stale-frame-origin',
      }),
      'utf8',
    );
    const loader = new ConfigLoader({ projectHomeDir: tempDir });
    const app = createConfigRoutes(loader as any, mockLogger);

    const body = await json(await app.request('/app'));
    expect('managedChatOrchestration' in body.data).toBe(false);
    expect('mcpUiFrameOrigin' in body.data).toBe(false);

    const persisted = JSON.parse(
      readFileSync(join(configDir, 'app.json'), 'utf8'),
    );
    expect('managedChatOrchestration' in persisted).toBe(false);
    expect('mcpUiFrameOrigin' in persisted).toBe(false);
  });

  test('finding 2: PUT { region: null } through the real route+loader clears the field from both the response and the persisted file (200, not a 400 from AJV)', async () => {
    const loader = new ConfigLoader({ projectHomeDir: tempDir });
    const app = createConfigRoutes(loader as any, mockLogger);

    await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'eu-west-1' }),
    });

    const res = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: null }),
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.success).toBe(true);
    expect('region' in body.data).toBe(false);

    const persisted = JSON.parse(
      readFileSync(join(tempDir, 'config', 'app.json'), 'utf8'),
    );
    expect('region' in persisted).toBe(false);
  });

  test('finding 2: PUT { defaultModel: null } is rejected as a required-key violation, naming the key', async () => {
    const loader = new ConfigLoader({ projectHomeDir: tempDir });
    const app = createConfigRoutes(loader as any, mockLogger);
    // Seed the file so there's something to assert stayed untouched below —
    // a fresh tempDir has no app.json until something actually persists.
    await loader.loadAppConfig();

    const res = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultModel: null }),
    });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.success).toBe(false);
    expect(body.violations).toEqual([
      {
        key: 'defaultModel',
        message: 'defaultModel: required — cannot be cleared',
      },
    ]);

    const persisted = JSON.parse(
      readFileSync(join(tempDir, 'config', 'app.json'), 'utf8'),
    );
    expect(typeof persisted.defaultModel).toBe('string');
  });

  test('merge resolution (#1194 × slice 1): PUT { builtinAgentEngineConnectionId: null } persists a literal null (sticky explicit-Station) and still triggers the rebind', async () => {
    const loader = new ConfigLoader({ projectHomeDir: tempDir });
    const rebindBuiltinAgents = vi.fn().mockResolvedValue(undefined);
    const app = createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      rebindBuiltinAgents,
    );

    const res = await app.request('/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ builtinAgentEngineConnectionId: null }),
    });
    expect(res.status).toBe(200);
    expect(rebindBuiltinAgents).toHaveBeenCalledOnce();

    const persisted = JSON.parse(
      readFileSync(join(tempDir, 'config', 'app.json'), 'utf8'),
    );
    expect('builtinAgentEngineConnectionId' in persisted).toBe(true);
    expect(persisted.builtinAgentEngineConnectionId).toBeNull();
  });
});

/**
 * archive#1398, §5.4 — the beneficiary-cannot-flip guard.
 *
 * §5.4's disposition (contribution keeps riding `orchestration:operate`)
 * holds only while a credential that can ENABLE contribution cannot also
 * INVOKE it. A single grant carrying `orchestration:operate inference:invoke`
 * breaks that precondition: it could enable contribution, name a billable
 * hosted connection, and then spend the owner's money through
 * `/api/inference/**` with no operator involved at any step. These tests pin
 * the guard in both directions, because a guard that also blocked the
 * operate-only peer would be a different (and unrecorded) decision.
 */
describe('PUT /config/app: fleet-contribution beneficiary guard (station#1398 §5.4)', () => {
  const OPERATE_ONLY = 'orchestration:read orchestration:operate';
  const OPERATE_AND_INVOKE =
    'orchestration:read orchestration:operate inference:invoke';

  function appWithPresentedScope(
    loader: ReturnType<typeof createMockConfigLoader>,
    scope?: string,
  ) {
    const routes = createConfigRoutes(loader as any, mockLogger);
    const outer = new Hono();
    // Mirrors what `runtime-http.ts`'s auth middleware publishes once a
    // presented credential has been verified and cleared the route's tier.
    outer.use('*', async (c, next) => {
      if (scope !== undefined) {
        setGrantedPairingScope(c as never, scope);
      }
      await next();
    });
    outer.route('/', routes);
    return outer;
  }

  const put = (app: Hono, payload: unknown) =>
    app.request('/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

  test('an operate-only credential CAN still enable contribution (the §5.4 case, unchanged)', async () => {
    const loader = createMockConfigLoader();
    const response = await put(appWithPresentedScope(loader, OPERATE_ONLY), {
      fleetContribution: { enabled: true, connectionIds: ['ollama-local'] },
    });

    expect(response.status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        fleetContribution: { enabled: true, connectionIds: ['ollama-local'] },
      }),
    );
  });

  test('a credential holding inference:invoke CANNOT enable contribution', async () => {
    const loader = createMockConfigLoader();
    const response = await put(
      appWithPresentedScope(loader, OPERATE_AND_INVOKE),
      { fleetContribution: { enabled: true } },
    );

    expect(response.status).toBe(403);
    const body = await json(response);
    expect(body.success).toBe(false);
    expect(body.error).toContain('fleet inference');
    // Refused before any persistence — a guard that returned 403 after
    // writing would be theatre.
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('the guard covers connectionIds too, not just enabled', async () => {
    // Naming a new (possibly billable, possibly hosted) connection on an
    // already-enabled Station is the same act as switching it on.
    const loader = createMockConfigLoader();
    const response = await put(
      appWithPresentedScope(loader, OPERATE_AND_INVOKE),
      { fleetContribution: { connectionIds: ['bedrock-expensive'] } },
    );

    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('the guard is scoped to that one field — the same credential writes other settings normally', async () => {
    const loader = createMockConfigLoader();
    const response = await put(
      appWithPresentedScope(loader, OPERATE_AND_INVOKE),
      { defaultModel: 'claude-4' },
    );

    expect(response.status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModel: 'claude-4' }),
    );
  });

  // ── archive#1500 / archive#1503 review M6 + L7 ────────────────

  test('the invoke guard also covers the SCOPED contribution map', async () => {
    // Its `inference` axis names billable connections exactly as
    // `fleetContribution` does; the key was added to the guard when the key was
    // added, before any consumer of it exists.
    const loader = createMockConfigLoader();
    const response = await put(
      appWithPresentedScope(loader, OPERATE_AND_INVOKE),
      {
        contribution: {
          'project:prj_1': { inference: { connectionIds: ['bedrock-pricey'] } },
        },
      },
    );

    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('an operate-only remote cannot author an execution offer', async () => {
    const loader = createMockConfigLoader();
    const response = await put(appWithPresentedScope(loader, OPERATE_ONLY), {
      contribution: {
        'project:prj_1': {
          enabled: true,
          execution: { repoIds: ['github.com/acme/api'] },
        },
      },
    });
    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('an unchanged contribution round-trip does not block another setting save', async () => {
    const contribution = {
      'project:prj_1': {
        enabled: true,
        execution: { repoIds: ['github.com/acme/api'] },
      },
    };
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      region: 'us-east-1',
      contribution,
    });
    const response = await put(appWithPresentedScope(loader, OPERATE_ONLY), {
      defaultModel: 'claude-4',
      contribution,
    });
    expect(response.status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModel: 'claude-4', contribution }),
    );
  });

  test('a queued remote round-trip cannot overwrite an intervening local offer', async () => {
    const stale = {
      'project:prj_1': {
        enabled: true,
        execution: { repoIds: ['github.com/acme/api'] },
      },
    };
    const winner = {
      'project:prj_1': {
        enabled: true,
        execution: { repoIds: ['github.com/acme/web'] },
      },
    };
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      region: 'us-east-1',
      contribution: stale,
    });
    loader.mutateAppConfig.mockImplementation(async (mutate: any) => {
      await mutate({
        defaultModel: 'claude-3',
        region: 'us-east-1',
        contribution: winner,
      });
      throw new Error('PROJECT_CONTRIBUTION_OPERATOR_REQUIRED');
    });
    const response = await put(appWithPresentedScope(loader, OPERATE_ONLY), {
      defaultModel: 'claude-4',
      contribution: stale,
    });
    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('a save refused for an outside edit says nothing was saved and to try again', async () => {
    const loader = createMockConfigLoader();
    loader.mutateAppConfig.mockRejectedValue(new AppConfigConflictError());
    const response = await put(appWithPresentedScope(loader, OPERATE_ONLY), {
      defaultModel: 'claude-4',
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      success: false,
      error:
        'The settings file changed while Station was saving, so this change was not saved. Try again.',
      code: 'settings_file_changed',
      persisted: false,
    });
  });

  // ── review correction: the bound-operator requirement is scope-independent ──

  function appWithOperator(
    loader: ReturnType<typeof createMockConfigLoader>,
    authorizeContributionMutation?: (request: Request) => boolean,
  ) {
    return createConfigRoutes(
      loader as any,
      mockLogger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      authorizeContributionMutation,
    );
  }

  const OFFER_BODY = {
    contribution: {
      'project:prj_1': {
        enabled: true,
        execution: { repoIds: ['github.com/acme/api'] },
      },
    },
  };

  test('a semantic contribution change with NO presented scope refuses without a bound-operator callback (undefined is NOT operator)', async () => {
    const loader = createMockConfigLoader();
    const response = await put(appWithOperator(loader), OFFER_BODY);
    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('a bound-operator callback authorizes the same semantic change from an unscoped caller', async () => {
    const loader = createMockConfigLoader();
    const authorize = vi.fn(() => true);
    const response = await put(appWithOperator(loader, authorize), OFFER_BODY);
    expect(response.status).toBe(200);
    expect(authorize).toHaveBeenCalledTimes(1);
  });

  test('a bound-operator callback that refuses still refuses', async () => {
    const loader = createMockConfigLoader();
    const response = await put(
      appWithOperator(loader, () => false),
      OFFER_BODY,
    );
    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('an unscoped unchanged full-settings round-trip still succeeds without any callback', async () => {
    const contribution = OFFER_BODY.contribution;
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      region: 'us-east-1',
      contribution,
    });
    const response = await put(appWithOperator(loader), {
      defaultModel: 'claude-4',
      contribution,
    });
    expect(response.status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModel: 'claude-4', contribution }),
    );
  });

  test('a `contribution.fleet` entry is REFUSED, and told where the value belongs', async () => {
    // The refusal existed on the read (`resolveScopedContribution`) and was
    // undiscoverable: no consumer, no UI, and the schema permitted any key — so
    // an operator writing consent under the wrong key got a 200, offered
    // nothing, and was told nothing.
    const loader = createMockConfigLoader();
    const response = await put(appWithPresentedScope(loader, undefined), {
      contribution: { fleet: { enabled: true } },
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.error).toContain('fleetContribution');
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test.each([
    ['a future channel key', 'channel:chn_1'],
    ['a bare project id', 'prj_7f3a'],
    ['an empty project suffix', 'project:'],
  ])('a key this Station cannot name is REFUSED (%s)', async (_label, key) => {
    // Fail-closed by construction was already true — an unparseable key is
    // never merged. What was missing is the REPORT: the docblock claimed such a
    // key "is reported as an ignored key" while nothing enumerated the map.
    const loader = createMockConfigLoader();
    const response = await put(appWithPresentedScope(loader, undefined), {
      contribution: { [key]: { enabled: true } },
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.error).toContain(key);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('a well-formed project scope key is accepted from a bound operator', async () => {
    const loader = createMockConfigLoader();
    const response = await put(
      createConfigRoutes(
        loader as any,
        mockLogger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => true,
      ),
      {
        contribution: {
          'project:prj_7f3a': {
            enabled: true,
            execution: { repoIds: ['github.com/acme/api'] },
          },
        },
      },
    );

    expect(response.status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalled();
  });

  test('an exact internal caller with no pairing scope is unaffected', async () => {
    // This handler-level harness represents the exact internal-token path.
    // Production runtime authentication rejects an ordinary loopback caller
    // before it can reach this branch.
    const loader = createMockConfigLoader();
    const response = await put(appWithPresentedScope(loader, undefined), {
      fleetContribution: { enabled: true },
    });

    expect(response.status).toBe(200);
    expect(loader.updateAppConfig).toHaveBeenCalled();
  });
});

/**
 * The first-run record is a TRANSITION, not a setting (review M1).
 *
 * Every case here was reachable through `PUT /config/app` before this: it
 * accepted `firstRun` as an ordinary composite, so an `orchestration:operate`
 * peer could re-arm a home as `pending` and re-run the guided chapter on it,
 * or write `completed` with a timestamp of its own choosing for a run that
 * never happened.
 */
describe('first-run decisions', () => {
  const firstRunPost = (app: Hono, payload: unknown) =>
    app.request('/first-run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

  test('the generic config route refuses firstRun outright', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      firstRun: { status: 'pending' },
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const response = await app.request('/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        region: 'us-west-2',
        firstRun: { status: 'completed', completedAt: '1999-01-01T00:00:00Z' },
      }),
    });

    expect(response.status).toBe(400);
    expect((await json(response)).error).toContain('POST /config/first-run');
    // And nothing else in that body was saved either: a refusal is not a
    // partial write.
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('a forward decision is recorded with Station’s own timestamp', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      firstRun: { status: 'pending' },
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const before = Date.now();
    const response = await firstRunPost(app, { status: 'skipped' });

    expect(response.status).toBe(200);
    const written = loader.updateAppConfig.mock.calls[0][0].firstRun;
    expect(written.status).toBe('skipped');
    expect(Date.parse(written.skippedAt)).toBeGreaterThanOrEqual(before);
    expect(written).not.toHaveProperty('completedAt');
  });

  test('a deferred home can still complete later', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      firstRun: { status: 'skipped', skippedAt: '2026-01-01T00:00:00.000Z' },
    });
    const app = createConfigRoutes(loader as any, mockLogger);

    expect((await firstRunPost(app, { status: 'completed' })).status).toBe(200);
    expect(loader.updateAppConfig.mock.calls[0][0].firstRun.status).toBe(
      'completed',
    );
  });

  test('an existing home cannot be re-armed as pending', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      firstRun: { status: 'completed', completedAt: '2026-01-01T00:00:00Z' },
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const response = await firstRunPost(app, { status: 'pending' });

    expect(response.status).toBe(400);
    expect((await json(response)).error).toContain('cannot be re-armed');
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('completed cannot be walked backwards', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      firstRun: { status: 'completed', completedAt: '2026-01-01T00:00:00Z' },
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const response = await firstRunPost(app, { status: 'skipped' });

    expect(response.status).toBe(400);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('a home that was never offered the run cannot record one', async () => {
    const loader = createMockConfigLoader({ defaultModel: 'claude-3' });
    const app = createConfigRoutes(loader as any, mockLogger);
    const response = await firstRunPost(app, { status: 'completed' });

    expect(response.status).toBe(400);
    expect((await json(response)).error).toContain('never offered');
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });

  test('a forged timestamp is refused, not quietly dropped', async () => {
    const loader = createMockConfigLoader({
      defaultModel: 'claude-3',
      firstRun: { status: 'pending' },
    });
    const app = createConfigRoutes(loader as any, mockLogger);
    const response = await firstRunPost(app, {
      status: 'completed',
      completedAt: '1999-01-01T00:00:00.000Z',
    });

    expect(response.status).toBe(400);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
  });
});

describe('PUT /config/app refusal diagnostics', () => {
  test.each([
    { telemetryTier: { operator: 'off' }, telemetryFeedbackReason: 'privacy' },
    {
      telemetryTier: { operator: 'off' },
      telemetryFeedbackReason: 'private text',
    },
    { telemetryFeedbackReason: 'privacy' },
  ])(
    'refuses and logs agent feedback before reason validation ($telemetryFeedbackReason)',
    async (body) => {
      mockLogger.warn.mockClear();
      const loader = createMockConfigLoader({
        telemetryTier: { operator: 'full' },
      });
      const feedback = vi.fn();
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          kind: 'internal',
          credential: 'internal-test',
          authority: 'operator-credential',
          source: 'bearer',
        });
        await next();
      });
      app.route(
        '/',
        createConfigRoutes(
          loader as never,
          mockLogger,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          feedback,
        ),
      );
      const response = await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(403);
      expect(mockLogger.warn.mock.calls).toEqual([
        [
          'App config update refused',
          {
            reason: 'telemetry_choice_not_granted',
            principalKind: 'internal',
            deviceKind: 'none',
          },
        ],
      ]);
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
      expect(feedback).not.toHaveBeenCalled();
    },
  );

  test.each([
    {
      reason: 'telemetry_choice_not_granted',
      body: { telemetryTier: { operator: 'full' } },
      initial: { telemetryTier: { kontour: 'off', operator: 'off' } },
      telemetryChanges: {
        kontour: { before: 'off', after: 'off' },
        operator: { before: 'off', after: 'full' },
      },
    },
    {
      reason: 'telemetry_choice_not_granted',
      body: { telemetryTier: { operator: 'off' } },
      initial: { telemetryTier: { operator: 'full' } },
      agentMarker: true,
      telemetryChanges: { operator: { before: 'full', after: 'off' } },
    },
    {
      reason: 'full_access_default_not_granted',
      body: { defaultApprovalMode: 'never' },
    },
    {
      reason: 'project_contribution_operator_required',
      body: { contribution: { 'project:prj_1': { enabled: true } } },
    },
    {
      reason: 'scope_command_not_granted',
      body: { terminalShell: '/private/command' },
    },
    {
      reason: 'scope_agent_command_not_granted',
      body: { terminalShell: '/private/command' },
      internal: true,
    },
    {
      reason: 'scope_telemetry_destination_not_granted',
      body: { productTelemetryKeyRef: 'private-key-reference' },
    },
    {
      reason: 'scope_agent_telemetry_destination_not_granted',
      body: { productTelemetryEndpoint: 'https://private.example.test' },
      internal: true,
    },
    {
      reason: 'scope_inference_contribution_not_granted',
      body: { fleetContribution: { enabled: true } },
      invoke: true,
    },
    {
      reason: 'scope_inference_contribution_not_granted',
      body: { contribution: { 'project:prj_1': { enabled: true } } },
      invoke: true,
    },
  ])('logs one value-free $reason refusal ($body)', async (scenario) => {
    mockLogger.warn.mockClear();
    const loader = createMockConfigLoader({
      defaultModel: 'private-model',
      defaultApprovalMode: 'safer',
      ...scenario.initial,
    });
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: scenario.internal ? 'internal' : 'credential',
        credential: 'private-credential',
        authority: scenario.internal
          ? 'operator-credential'
          : 'device-credential',
        ...(scenario.internal
          ? {}
          : { deviceKind: 'device', deviceId: 'private-device-id' }),
        source: 'bearer',
      });
      setGrantedPairingScope(
        c as never,
        `orchestration:read orchestration:operate${scenario.invoke ? ' inference:invoke' : ''}`,
      );
      await next();
    });
    app.route('/', createConfigRoutes(loader as never, mockLogger));
    const response = await app.request('/app', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        ...(scenario.agentMarker
          ? { 'x-station-control-origin': 'agent-tool' }
          : {}),
      },
      body: JSON.stringify(scenario.body),
    });
    expect(response.status).toBe(403);
    expect(loader.updateAppConfig).not.toHaveBeenCalled();
    expect(mockLogger.warn.mock.calls).toEqual([
      [
        'App config update refused',
        {
          reason: scenario.reason,
          principalKind: scenario.internal ? 'internal' : 'credential',
          deviceKind: scenario.internal ? 'none' : 'device',
          ...(scenario.telemetryChanges
            ? { telemetryChanges: scenario.telemetryChanges }
            : {}),
        },
      ],
    ]);
  });
});

/**
 * #4518: the Station default is a choice the operator makes, so raising it
 * above the machine's managed approval ceiling is refused, for the operator
 * in person too. A value saved before the policy was installed may be resent
 * (Settings round-trips the whole config); it is lowered where it applies.
 */
describe('Station default approval mode under a managed ceiling', () => {
  const ceiling = () =>
    installManagedApprovalCeiling({
      summary: {
        organization: 'Acme',
        supportUrl: null,
        lockedSettings: [],
        limits: { maxApprovalMode: 'ask' },
      },
    });
  const put = (app: Hono<any>, body: unknown) =>
    app.request('/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  test('a raise above the ceiling is refused with the managed message and saves nothing', async () => {
    ceiling();
    try {
      const loader = createMockConfigLoader({ defaultApprovalMode: 'ask' });
      const app = withOperatorPrincipal(
        createConfigRoutes(loader as never, mockLogger),
      );
      for (const raised of ['auto', 'never']) {
        const response = await put(app, { defaultApprovalMode: raised });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          success: false,
          code: 'managed-policy-approval-ceiling',
          error:
            "Acme's policy manages approval modes: the broadest allowed is Ask first. Contact your administrator for help.",
        });
      }
      expect(loader.updateAppConfig).not.toHaveBeenCalled();
    } finally {
      installManagedApprovalCeiling(null);
    }
  });

  test('resending a value saved before the policy, and lowering, still save', async () => {
    ceiling();
    try {
      const loader = createMockConfigLoader({ defaultApprovalMode: 'auto' });
      const app = withOperatorPrincipal(
        createConfigRoutes(loader as never, mockLogger),
      );
      const resent = await put(app, { defaultApprovalMode: 'auto' });
      expect(resent.status, await resent.clone().text()).toBe(200);
      const lowered = await put(app, { defaultApprovalMode: 'ask' });
      expect(lowered.status, await lowered.clone().text()).toBe(200);
      expect((await loader.loadAppConfig()).defaultApprovalMode).toBe('ask');
    } finally {
      installManagedApprovalCeiling(null);
    }
  });

  // #4515 fix round 3/4: GET and the PUT response report the values in
  // effect; an explicit write at or below the ceiling is stored.
  test('GET and a PUT response report a default saved above the ceiling lowered to it', async () => {
    ceiling();
    try {
      const loader = createMockConfigLoader({ defaultApprovalMode: 'never' });
      const app = withOperatorPrincipal(
        createConfigRoutes(loader as never, mockLogger),
      );
      const read = (await (await app.request('/app')).json()) as {
        data: Record<string, unknown>;
      };
      expect(read.data.defaultApprovalMode).toBe('ask');
      // Settings sends only the key it changed.
      const saved = await put(app, { terminalHistoryMaxAgeDays: 27 });
      expect(saved.status, await saved.clone().text()).toBe(200);
      const body = (await saved.json()) as { data: Record<string, unknown> };
      expect(body.data.defaultApprovalMode).toBe('ask');
      expect(body.data.terminalHistoryMaxAgeDays).toBe(27);
      // The saved default is not changed by either.
      expect((await loader.loadAppConfig()).defaultApprovalMode).toBe('never');
      // Resending the saved `never` is not a raise: 200, nothing changes.
      const resent = await put(app, { defaultApprovalMode: 'never' });
      expect(resent.status, await resent.clone().text()).toBe(200);
      expect((await loader.loadAppConfig()).defaultApprovalMode).toBe('never');
    } finally {
      installManagedApprovalCeiling(null);
    }
  });

  test('an explicit write at the ceiling is stored, and stays when the policy goes', async () => {
    ceiling();
    const loader = createMockConfigLoader({ defaultApprovalMode: 'never' });
    const app = withOperatorPrincipal(
      createConfigRoutes(loader as never, mockLogger),
    );
    try {
      const lowered = await put(app, { defaultApprovalMode: 'ask' });
      expect(lowered.status, await lowered.clone().text()).toBe(200);
      expect((await loader.loadAppConfig()).defaultApprovalMode).toBe('ask');
    } finally {
      installManagedApprovalCeiling(null);
    }
    // Without the policy the person's own `ask` applies, not the old `never`.
    const read = (await (await app.request('/app')).json()) as {
      data: Record<string, unknown>;
    };
    expect(read.data.defaultApprovalMode).toBe('ask');
  });

  test('control: without a ceiling GET reports the saved default', async () => {
    const loader = createMockConfigLoader({ defaultApprovalMode: 'never' });
    const app = withOperatorPrincipal(
      createConfigRoutes(loader as never, mockLogger),
    );
    const body = (await (await app.request('/app')).json()) as {
      data: Record<string, unknown>;
    };
    expect(body.data.defaultApprovalMode).toBe('never');
  });

  test('control: without a ceiling the operator may raise it to Auto', async () => {
    const loader = createMockConfigLoader({ defaultApprovalMode: 'ask' });
    const app = withOperatorPrincipal(
      createConfigRoutes(loader as never, mockLogger),
    );
    const response = await put(app, { defaultApprovalMode: 'auto' });
    expect(response.status, await response.clone().text()).toBe(200);
  });
});

/**
 * The default for new chats (#5401): recorded once when Station chooses it,
 * replaced only by a person's choice, and kept on disk through the app schema.
 */
describe('default for new chats', () => {
  const post = (app: Hono, payload: unknown) =>
    app.request('/new-chat-default', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

  async function withHome(
    run: (
      app: Hono,
      reload: () => Promise<Record<string, unknown>>,
    ) => Promise<void>,
  ) {
    const home = makeTempDir('station-new-chat-default-');
    const loader = new ConfigLoader({
      projectHomeDir: home,
      watchFiles: false,
    });
    const app = createConfigRoutes(loader, mockLogger);
    try {
      await loader.loadAppConfig();
      await run(app, async () => {
        const restarted = new ConfigLoader({
          projectHomeDir: home,
          watchFiles: false,
        });
        try {
          return (await restarted.loadAppConfig()) as unknown as Record<
            string,
            unknown
          >;
        } finally {
          restarted.dispose();
        }
      });
    } finally {
      loader.dispose();
    }
  }

  test('the first engine signed in is persisted and GET reports it', async () => {
    await withHome(async (app, reload) => {
      const response = await post(app, {
        agent: 'codex',
        reason: 'first-signed-in',
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect((await json(response)).data).toEqual({
        agent: 'codex',
        reason: 'first-signed-in',
      });
      expect((await reload()).newChatDefault).toEqual({
        agent: 'codex',
        reason: 'first-signed-in',
      });
      const read = await json(await app.request('/app'));
      expect(read.data.newChatDefault).toEqual({
        agent: 'codex',
        reason: 'first-signed-in',
      });
    });
  });

  test('an engine that becomes ready later does not replace it', async () => {
    await withHome(async (app, reload) => {
      await post(app, { agent: 'codex', reason: 'first-signed-in' });
      const later = await post(app, {
        agent: 'claude',
        reason: 'first-signed-in',
      });
      expect(later.status).toBe(409);
      expect((await json(later)).data).toEqual({
        agent: 'codex',
        reason: 'first-signed-in',
      });
      expect((await reload()).newChatDefault).toEqual({
        agent: 'codex',
        reason: 'first-signed-in',
      });
    });
  });

  test('a person’s choice replaces it', async () => {
    await withHome(async (app, reload) => {
      await post(app, { agent: 'codex', reason: 'first-signed-in' });
      const chosen = await post(app, { agent: 'claude', reason: 'chosen' });
      expect(chosen.status, await chosen.clone().text()).toBe(200);
      expect((await reload()).newChatDefault).toEqual({
        agent: 'claude',
        reason: 'chosen',
      });
    });
  });

  test.each([
    [{ agent: 'Not An Id', reason: 'chosen' }, 'by its id'],
    [{ agent: 'codex', reason: 'because' }, 'must be'],
    [{ agent: 'codex', reason: 'chosen', model: 'gpt' }, '"model"'],
    [['codex'], 'must be an object'],
  ])(
    'a malformed request %j is refused and nothing is written',
    async (payload, message) => {
      await withHome(async (app, reload) => {
        const response = await post(app, payload);
        expect(response.status).toBe(400);
        expect((await json(response)).error).toContain(message);
        expect((await reload()).newChatDefault).toBeUndefined();
      });
    },
  );

  test('the generic config route refuses newChatDefault outright', async () => {
    await withHome(async (app, reload) => {
      const response = await app.request('/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          region: 'us-west-2',
          newChatDefault: { agent: 'claude', reason: 'first-signed-in' },
        }),
      });
      expect(response.status).toBe(400);
      expect((await json(response)).error).toContain(
        'POST /config/new-chat-default',
      );
      const stored = await reload();
      expect(stored.newChatDefault).toBeUndefined();
      expect(stored.region).not.toBe('us-west-2');
    });
  });
});
