import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import {
  AgentRegistryConflictError,
  assertEngineConnectionRegistrable,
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

const DEFAULT_ID = 'registered-acp-fixture';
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
async function registeredAcpFixture(
  options: {
    /** The connection's id; the default is an ordinary one. */
    id?: string;
    /** Saved but not registered: what the engine page can reach before Add. */
    registered?: boolean;
    /** Replaces the service's registration step (a write-time failure). */
    register?: (id: string) => Promise<never>;
    /** An ordinary Agent that already owns this id. */
    ownedByAgent?: boolean;
  } = {},
) {
  const ID = options.id ?? DEFAULT_ID;
  const registered = options.registered ?? true;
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
  if (registered) {
    await registerEngineConnection(configLoader, ID, { kind: 'user-acp' });
  }
  if (options.ownedByAgent) {
    await configLoader.saveAgent(ID, {
      name: 'Owner of the id',
      prompt: 'Help the person.',
    } as never);
  }

  /** Every write the service makes to the settings. */
  const settingsWrites = { count: 0 };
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
    (mutate: never) => {
      settingsWrites.count += 1;
      return configLoader.mutateAppConfig(mutate);
    },
    {
      load: () => loadOrCreateAgentRegistry(configLoader),
      register:
        options.register ??
        ((id: string) => registerEngineConnection(configLoader, id)),
      unregister: (id: string) => unregisterEngineConnection(configLoader, id),
      assertRegistrable: (id: string) =>
        assertEngineConnectionRegistrable(configLoader, id as never),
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
  const appJsonPath = join(home, 'config', 'app.json');
  const appJson = () => JSON.parse(readFileSync(appJsonPath, 'utf8'));
  /** The file's exact bytes, or null while nothing has written it. */
  const appJsonBytes = () =>
    existsSync(appJsonPath) ? readFileSync(appJsonPath) : null;
  const registryEntries = async () =>
    (await loadOrCreateAgentRegistry(configLoader)).engineConnections.filter(
      (entry) => String(entry.id) === ID,
    );
  return {
    send,
    read,
    editBody,
    appJson,
    appJsonBytes,
    settingsWrites,
    /** Lets the home create the files a first request creates, nothing more. */
    settle: () => send('GET', '/connections'),
    id: ID,
    registryEntries,
    configLoader,
  };
}

describe('saving a registered user ACP engine connection', () => {
  test('a default-model-only save lands, round-trips on a fresh read, and registers nothing twice', async () => {
    const f = await registeredAcpFixture();
    const before = await f.read();
    expect(before.config.defaultModel).toBeUndefined();

    const response = await f.send(
      'PUT',
      `/connections/${f.id}`,
      f.editBody(before, { config: { defaultModel: 'review-model-b' } }),
    );

    expect(response.status).toBe(200);
    expect((await json(response)).data.config.defaultModel).toBe(
      'review-model-b',
    );
    expect((await f.read()).config.defaultModel).toBe('review-model-b');
    // The default model is the only setting written for the connection: its
    // name and switch stay with the ACP route, so no second copy exists.
    expect(f.appJson().agentConnections[f.id]).toEqual({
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
    const acp = await f.send('PUT', `/acp/connections/${f.id}`, {
      name: 'Renamed engine',
      enabled: false,
    });
    expect(acp.status).toBe(200);
    const response = await f.send(
      'PUT',
      `/connections/${f.id}`,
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
    expect(f.appJson().agentConnections[f.id]).toEqual({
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
        `/connections/${f.id}`,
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

describe('a saved but unregistered ACP engine connection', () => {
  /** The engine page's save for a connection that is not registered yet. */
  async function modelSave(
    f: Awaited<ReturnType<typeof registeredAcpFixture>>,
  ) {
    // Not registered yet, so it has no canonical read to edit from: the
    // body is the connection as the engine page holds it from the saved row.
    return f.send('PUT', `/connections/${f.id}`, {
      kind: 'agent',
      type: 'acp',
      name: 'Fixture engine',
      enabled: true,
      capabilities: [],
      config: { engineId: 'acp', defaultModel: 'review-model-b' },
    });
  }

  test('saving registers it, and the saved model reads back', async () => {
    const f = await registeredAcpFixture({ registered: false });

    const response = await modelSave(f);

    expect(response.status).toBe(200);
    expect((await f.read()).config.defaultModel).toBe('review-model-b');
    expect(await f.registryEntries()).toHaveLength(1);
  });

  test('the retired id "default" is refused and app.json is byte-identical', async () => {
    const f = await registeredAcpFixture({ id: 'default', registered: false });
    await f.settle();
    const before = f.appJsonBytes();
    expect(before).not.toBeNull();

    const response = await modelSave(f);

    expect(response.status).toBe(400);
    expect((await json(response)).error).toMatch(/retired Station identity/);
    // Refused before anything was written, not written and put back.
    expect(f.settingsWrites.count).toBe(0);
    expect(f.appJsonBytes()).toEqual(before);
    expect(await f.registryEntries()).toHaveLength(0);
  });

  test('an id an Agent already owns is refused and app.json is byte-identical', async () => {
    const f = await registeredAcpFixture({
      id: 'agent-owned-id',
      registered: false,
      ownedByAgent: true,
    });
    await f.settle();
    const before = f.appJsonBytes();
    expect(before).not.toBeNull();

    const response = await modelSave(f);

    expect(response.status).toBe(400);
    expect((await json(response)).error).toMatch(
      /owned by its engine connection/,
    );
    expect(f.settingsWrites.count).toBe(0);
    expect(f.appJsonBytes()).toEqual(before);
    expect(await f.registryEntries()).toHaveLength(0);
  });

  test('a registry conflict at write time is refused and leaves both stores as they were', async () => {
    let settingsWrittenBeforeRefusal: unknown;
    let app: { appJson: () => any } | undefined;
    const f = await registeredAcpFixture({
      registered: false,
      register: async () => {
        // The refusal arrives after the settings write: that is the window.
        settingsWrittenBeforeRefusal = app?.appJson().agentConnections;
        throw new AgentRegistryConflictError();
      },
    });
    app = f;
    await f.settle();
    const before = f.appJsonBytes();
    expect(before).not.toBeNull();

    const response = await modelSave(f);

    expect(response.status).toBe(400);
    expect((await json(response)).error).toMatch(/registry changed/);
    // The save really had written the settings when the refusal came...
    expect(settingsWrittenBeforeRefusal).toEqual({
      [f.id]: {
        name: 'Fixture engine',
        enabled: true,
        config: { defaultModel: 'review-model-b' },
      },
    });
    // ...and both stores read as they did before it.
    // One write for the save, one to put it back.
    expect(f.settingsWrites.count).toBe(2);
    expect(f.appJsonBytes()).toEqual(before);
    expect(await f.registryEntries()).toHaveLength(0);
    expect((await f.configLoader.loadACPConfig()).connections).toHaveLength(1);
  });
});

describe('an engine connection whose id is "acp"', () => {
  test('keeps its default model across a save and a fresh read', async () => {
    const f = await registeredAcpFixture({ id: 'acp' });
    const before = await f.read();

    const response = await f.send(
      'PUT',
      '/connections/acp',
      f.editBody(before, { config: { defaultModel: 'review-model-b' } }),
    );

    expect(response.status).toBe(200);
    expect((await f.read()).config.defaultModel).toBe('review-model-b');
    expect(f.appJson().agentConnections.acp).toEqual({
      config: { defaultModel: 'review-model-b' },
    });
  });
});
