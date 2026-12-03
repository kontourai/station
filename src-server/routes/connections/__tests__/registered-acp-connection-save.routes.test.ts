import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import {
  loadOrCreateAgentRegistry,
  registerEngineConnection,
  unregisterEngineConnection,
} from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';

vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '1');
vi.mock('../../../telemetry/metrics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../telemetry/metrics.js')>()),
  acpOps: { add: vi.fn() },
}));

const { createACPRoutes } = await import('../acp.js');
const { createConnectionRoutes } = await import('../connections.js');

const ID = 'registered-acp-fixture';
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

/**
 * A real Station home with one user ACP connection that is saved AND
 * registered, behind the real connection service and both real routes. Only
 * the engine process is replaced: the bridge reports a handshake that
 * advertised two models.
 */
async function registeredAcpFixture() {
  const home = mkdtempSync(join(tmpdir(), 'station-registered-acp-'));
  homes.push(home);
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  await loadOrCreateAgentRegistry(configLoader);
  await configLoader.saveACPConfig({
    connections: [
      {
        id: ID,
        name: 'Fixture engine',
        command: 'fixture-acp',
        args: [],
        icon: '🔌',
        enabled: true,
      },
    ],
  } as never);
  await registerEngineConnection(configLoader, ID, { kind: 'user-acp' });

  const bridge = {
    getStatus: () => ({
      connected: true,
      connections: [
        {
          id: ID,
          status: 'available',
          handshakeObservedAt: 1_800_000_000_000,
          modes: [],
          configOptions: [],
        },
      ],
    }),
    addConnection: vi.fn().mockResolvedValue(true),
    removeConnection: vi.fn().mockResolvedValue(undefined),
    reconnect: vi.fn().mockResolvedValue(true),
  };
  const service = createConnectionServiceForTest(
    {
      listProviderConnections: () => [],
      saveProviderConnection: vi.fn(),
      deleteProviderConnection: vi.fn(),
      checkHealth: vi.fn().mockResolvedValue(true),
    },
    () => [],
    async () => (await configLoader.loadACPConfig()).connections,
    () => bridge.getStatus(),
    () => configLoader.loadAppConfig(),
    (updates: never) => configLoader.updateAppConfig(updates),
    undefined,
    undefined,
    [],
    (mutate: never) => configLoader.mutateAppConfig(mutate),
    {
      load: () => loadOrCreateAgentRegistry(configLoader),
      register: (id: string) => registerEngineConnection(configLoader, id),
      unregister: (id: string) => unregisterEngineConnection(configLoader, id),
    },
  );
  const ctx = {
    acpBridge: bridge,
    configLoader,
    applyAgentConfigurationMutation: async <T>(
      operation: (begin: () => void) => Promise<T>,
    ) => operation(() => undefined),
  };
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      credential: 'operator-credential',
      authority: 'operator-credential',
      source: 'bearer',
    });
    await next();
  });
  app.route('/acp', createACPRoutes(ctx as never));
  app.route('/connections', createConnectionRoutes(service));

  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const read = async () =>
    (await json(await send('GET', `/connections/${ID}`))).data;
  /** The body the engine page sends: the connection as read, edited. */
  const editBody = (
    read: Record<string, any>,
    edits: Record<string, unknown>,
  ) => ({
    kind: read.kind,
    type: read.type,
    name: read.name,
    enabled: read.enabled,
    description: read.description,
    capabilities: read.capabilities,
    ...edits,
    config: { ...read.config, ...(edits.config as object | undefined) },
  });
  const appJson = () =>
    JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf8'));
  const registryEntries = async () =>
    (await loadOrCreateAgentRegistry(configLoader)).engineConnections.filter(
      (entry) => String(entry.id) === ID,
    );
  return { send, read, editBody, appJson, registryEntries, configLoader };
}

describe('saving a registered user ACP engine connection', () => {
  test('a default-model-only save lands, round-trips on a fresh read, and registers nothing twice', async () => {
    const f = await registeredAcpFixture();
    const before = await f.read();
    expect(before.config.defaultModel).toBeUndefined();

    const response = await f.send(
      'PUT',
      `/connections/${ID}`,
      f.editBody(before, { config: { defaultModel: 'review-model-b' } }),
    );

    expect(response.status).toBe(200);
    expect((await json(response)).data.config.defaultModel).toBe(
      'review-model-b',
    );
    expect((await f.read()).config.defaultModel).toBe('review-model-b');
    // The default model is the only setting written for the connection: its
    // name and switch stay with the ACP route, so no second copy exists.
    expect(f.appJson().agentConnections[ID]).toEqual({
      config: { defaultModel: 'review-model-b' },
    });
    expect(await f.registryEntries()).toEqual([
      expect.objectContaining({ source: { kind: 'user-acp' } }),
    ]);
  });

  test('a mixed name, off and default model save lands every field and the response reflects all of them', async () => {
    const f = await registeredAcpFixture();
    const before = await f.read();

    // What the engine page does: the ACP route first, then the rest.
    const acp = await f.send('PUT', `/acp/connections/${ID}`, {
      name: 'Renamed engine',
      enabled: false,
    });
    expect(acp.status).toBe(200);
    const response = await f.send(
      'PUT',
      `/connections/${ID}`,
      f.editBody(before, {
        name: 'Renamed engine',
        enabled: false,
        config: { defaultModel: 'review-model-b' },
      }),
    );

    expect(response.status).toBe(200);
    const saved = (await json(response)).data;
    expect(saved).toMatchObject({
      name: 'Renamed engine',
      enabled: false,
      config: { defaultModel: 'review-model-b' },
    });
    expect(await f.read()).toMatchObject({
      name: 'Renamed engine',
      enabled: false,
      config: { defaultModel: 'review-model-b' },
    });
    expect((await f.configLoader.loadACPConfig()).connections[0]).toMatchObject(
      { name: 'Renamed engine', enabled: false },
    );
    expect(f.appJson().agentConnections[ID]).toEqual({
      config: { defaultModel: 'review-model-b' },
    });
  });

  test('a save that changes the name or switch here is refused whole, writing nothing', async () => {
    const f = await registeredAcpFixture();
    const before = await f.read();
    const appJsonBefore = f.appJson();

    for (const edits of [
      { name: 'Renamed here' },
      { enabled: false },
    ] as const) {
      const response = await f.send(
        'PUT',
        `/connections/${ID}`,
        f.editBody(before, {
          ...edits,
          config: { defaultModel: 'review-model-b' },
        }),
      );
      expect(response.status).toBe(400);
      expect((await json(response)).error).toMatch(/Nothing was saved/);
    }

    expect(f.appJson()).toEqual(appJsonBefore);
    expect((await f.read()).config.defaultModel).toBeUndefined();
    expect(await f.registryEntries()).toHaveLength(1);
  });
});
