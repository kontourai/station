import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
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
const { createConfigRoutes } = await import('../../system/config.js');
const { createLogger } = await import('../../../utils/logger.js');

const DEFAULT_ID = 'registered-acp-fixture';
const OTHER_ID = 'other-acp-engine';
const makeTempHome = trackTempDirs();

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A real Station home with one user ACP connection, saved and (by default)
 * registered, and a second registered one, behind the real connection service
 * and both real routes. Only the engine process is replaced: the bridge
 * reports every connection available.
 */
async function acpFixture(
  options: {
    /** The connection's id; the default is an ordinary one. */
    id?: string;
    /** Saved but not registered: what the engine page can reach before Add. */
    registered?: boolean;
    /** An ordinary Agent that already owns this id. */
    ownedByAgent?: boolean;
  } = {},
) {
  const ID = options.id ?? DEFAULT_ID;
  const registered = options.registered ?? true;
  const home = makeTempHome('station-registered-acp-');
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  await loadOrCreateAgentRegistry(configLoader);
  const acpRecord = (id: string, name: string) => ({
    id,
    name,
    command: 'fixture-acp',
    args: [],
    icon: '🔌',
    enabled: true,
  });
  await configLoader.saveACPConfig({
    connections: [
      acpRecord(ID, 'Fixture engine'),
      acpRecord(OTHER_ID, 'Other engine'),
    ],
  } as never);
  if (registered) {
    await registerEngineConnection(configLoader, ID, { kind: 'user-acp' });
  }
  await registerEngineConnection(configLoader, OTHER_ID, {
    kind: 'user-acp',
  });
  if (options.ownedByAgent) {
    await configLoader.saveAgent(ID, {
      name: 'Owner of the id',
      prompt: 'Help the person.',
    } as never);
  }

  /** Every write the connection service makes to the settings. */
  const settingsWrites = { count: 0 };
  const bridge = {
    getStatus: () => ({
      connected: true,
      connections: [ID, OTHER_ID].map((id) => ({
        id,
        status: 'available',
        handshakeObservedAt: 1_800_000_000_000,
        modes: [],
        configOptions: [],
      })),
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
      register: (id: string) => registerEngineConnection(configLoader, id),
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
  app.route(
    '/config',
    createConfigRoutes(
      configLoader,
      createLogger({ name: 'registered-acp-save', level: 'error' }),
    ),
  );

  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const readConnection = async (id: string) =>
    (await json(await send('GET', `/connections/${id}`))).data;
  /** What the engine page sends to the ACP route for one connection. */
  const saveThroughAcp = (id: string, body: Record<string, unknown>) =>
    send('PUT', `/acp/connections/${id}`, body);
  /** The body a client sends to the generic connection save. */
  const genericBody = () => ({
    kind: 'agent',
    type: 'acp',
    name: 'Fixture engine',
    enabled: true,
    capabilities: [],
    config: { engineId: 'acp', defaultModel: 'review-model-b' },
  });
  /** The settings map as `GET /config/app` serves it. */
  const configAgentConnections = async () =>
    (await json(await send('GET', '/config/app'))).data.agentConnections ?? {};
  const appJsonPath = join(home, 'config', 'app.json');
  const appJson = () => JSON.parse(readFileSync(appJsonPath, 'utf8'));
  /** The file's exact bytes, or null while nothing has written it. */
  const appJsonBytes = () =>
    existsSync(appJsonPath) ? readFileSync(appJsonPath) : null;
  const registryEntries = async (id = ID) =>
    (await loadOrCreateAgentRegistry(configLoader)).engineConnections.filter(
      (entry) => String(entry.id) === id,
    );
  return {
    send,
    readConnection,
    read: () => readConnection(ID),
    saveThroughAcp,
    genericBody,
    appJson,
    appJsonBytes,
    configAgentConnections,
    settingsWrites,
    /** Lets the home create the files a first request creates, nothing more. */
    settle: () => send('GET', '/connections'),
    id: ID,
    registryEntries,
    configLoader,
    appJsonPath,
    bridge,
  };
}

const sha256 = (bytes: Buffer | null) =>
  createHash('sha256')
    .update(bytes ?? '')
    .digest('hex');

describe('saving a user ACP engine connection through its engine route', () => {
  test('a default-model-only save lands, reads back fresh, and registers nothing twice', async () => {
    const f = await acpFixture();
    expect((await f.read()).config.defaultModel).toBeUndefined();

    const response = await f.saveThroughAcp(f.id, {
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
    expect((await f.read()).config.defaultModel).toBe('review-model-b');
    // The default model is the only setting written for the connection: its
    // name and switch stay in its ACP record, so no second copy exists.
    expect(f.appJson().agentConnections[f.id]).toEqual({
      config: { defaultModel: 'review-model-b' },
    });
    expect(await f.registryEntries()).toEqual([
      expect.objectContaining({ source: { kind: 'user-acp' } }),
    ]);
  });

  test('a mixed name, off and default model save lands every field in one request', async () => {
    const f = await acpFixture();

    const response = await f.saveThroughAcp(f.id, {
      name: 'Renamed engine',
      enabled: false,
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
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
    // Nothing went through the generic writer.
    expect(f.settingsWrites.count).toBe(0);
  });

  test('an emptied default model is cleared, and keys the connection does not keep are dropped', async () => {
    const f = await acpFixture();
    await f.saveThroughAcp(f.id, {
      config: { defaultModel: 'review-model-b' },
    });

    const response = await f.saveThroughAcp(f.id, {
      config: { defaultModel: '   ' },
    });

    expect(response.status).toBe(200);
    expect((await f.read()).config.defaultModel).toBeUndefined();
    // Nothing is left behind: no shell of a key that holds nothing.
    expect(f.appJson().agentConnections[f.id]).toBeUndefined();
  });

  test('a peer commit made while the save is in flight survives it', async () => {
    const f = await acpFixture();
    // The peer commits after this request has read the connection and before
    // it writes: the window a stale read-modify-write would lose.
    const realLoad = f.configLoader.loadACPConfig.bind(f.configLoader);
    vi.spyOn(f.configLoader, 'loadACPConfig').mockImplementationOnce(
      async () => {
        const loaded = await realLoad();
        await f.configLoader.mutateAppConfig((current) => ({
          agentConnections: {
            ...current.agentConnections,
            [f.id]: {
              ...current.agentConnections?.[f.id],
              name: 'Named by a peer',
            },
            'peer-engine': { config: { defaultModel: 'review-model-peer' } },
          },
        }));
        return loaded;
      },
    );

    const response = await f.saveThroughAcp(f.id, {
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
    expect(f.appJson().agentConnections).toEqual({
      [f.id]: {
        name: 'Named by a peer',
        config: { defaultModel: 'review-model-b' },
      },
      'peer-engine': { config: { defaultModel: 'review-model-peer' } },
    });
  });

  test('a save that names no settings leaves a peer-committed default model alone', async () => {
    const f = await acpFixture();
    const realLoad = f.configLoader.loadACPConfig.bind(f.configLoader);
    vi.spyOn(f.configLoader, 'loadACPConfig').mockImplementationOnce(
      async () => {
        const loaded = await realLoad();
        await f.configLoader.mutateAppConfig((current) => ({
          agentConnections: {
            ...current.agentConnections,
            [f.id]: { config: { defaultModel: 'review-model-peer' } },
          },
        }));
        return loaded;
      },
    );

    const response = await f.saveThroughAcp(f.id, {
      name: 'Renamed engine',
      enabled: false,
    });

    expect(response.status).toBe(200);
    expect((await f.read()).config.defaultModel).toBe('review-model-peer');
  });

  test('saving settings for a saved but unregistered connection registers nothing', async () => {
    const f = await acpFixture({ registered: false });
    await f.settle();

    const response = await f.saveThroughAcp(f.id, {
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
    expect(f.appJson().agentConnections[f.id]).toEqual({
      config: { defaultModel: 'review-model-b' },
    });
    expect(await f.registryEntries()).toHaveLength(0);
  });

  test('a save the settings file refuses reports it and changes nothing else', async () => {
    const f = await acpFixture();
    await f.settle();
    vi.spyOn(f.configLoader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk is read-only'),
    );

    const response = await f.saveThroughAcp(f.id, {
      name: 'Renamed engine',
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(500);
    expect((await json(response)).error).toMatch(/Nothing was changed/);
    expect((await f.configLoader.loadACPConfig()).connections[0].name).toBe(
      'Fixture engine',
    );
  });

  test('a record write that fails takes the model written for the same request back, and the answer is a failure', async () => {
    const f = await acpFixture();
    await f.saveThroughAcp(f.id, { config: { defaultModel: 'model-before' } });
    vi.spyOn(f.configLoader, 'saveACPConfig').mockRejectedValueOnce(
      new Error('acp.json is read-only'),
    );

    const response = await f.saveThroughAcp(f.id, {
      name: 'Renamed engine',
      config: { defaultModel: 'model-after' },
    });

    expect(response.ok).toBe(false);
    // Neither half of the request stands: not the new model, not the name.
    expect((await f.read()).config.defaultModel).toBe('model-before');
    expect(f.appJson().agentConnections[f.id]).toEqual({
      config: { defaultModel: 'model-before' },
    });
    expect((await f.configLoader.loadACPConfig()).connections[0].name).toBe(
      'Fixture engine',
    );
  });

  test('taking the model back for a failed record write leaves a peer commit to another key alone', async () => {
    const f = await acpFixture();
    await f.settle();
    vi.spyOn(f.configLoader, 'saveACPConfig').mockImplementationOnce(
      async () => {
        await f.configLoader.mutateAppConfig((current) => ({
          agentConnections: {
            ...current.agentConnections,
            'peer-engine': { config: { defaultModel: 'review-model-peer' } },
          },
        }));
        throw new Error('acp.json is read-only');
      },
    );

    const response = await f.saveThroughAcp(f.id, {
      name: 'Renamed engine',
      config: { defaultModel: 'model-after' },
    });

    expect(response.ok).toBe(false);
    expect(f.appJson().agentConnections).toEqual({
      'peer-engine': { config: { defaultModel: 'review-model-peer' } },
    });
  });

  // #5833: the registry can refuse the registration after the route's own
  // reads, here because a plugin bound the id while the connection was
  // probed.
  test('a registration refused late takes back the record and the model the request wrote, and the answer is a failure', async () => {
    const f = await acpFixture({ registered: false });
    await f.saveThroughAcp(f.id, { config: { defaultModel: 'model-before' } });
    f.bridge.addConnection.mockImplementationOnce(async () => {
      await registerEngineConnection(f.configLoader, f.id, {
        kind: 'plugin-acp',
        plugin: 'peer-plugin',
      });
      return true;
    });

    const response = await f.saveThroughAcp(f.id, {
      name: 'Renamed engine',
      config: { defaultModel: 'model-after' },
    });

    expect(response.ok).toBe(false);
    // Neither the record nor the settings of the refused save stand.
    expect(
      (await f.configLoader.loadACPConfig()).connections.find(
        (connection) => connection.id === f.id,
      ),
    ).toMatchObject({ name: 'Fixture engine' });
    expect(f.appJson().agentConnections[f.id]).toEqual({
      config: { defaultModel: 'model-before' },
    });
    // The peer's registration stands, and no Agent was made for this one.
    expect(await f.registryEntries()).toEqual([
      expect.objectContaining({
        source: { kind: 'plugin-acp', plugin: 'peer-plugin' },
      }),
    ]);
  });

  test('a record a peer changed after the late refusal keeps the peer change', async () => {
    const f = await acpFixture({ registered: false });
    await f.settle();
    f.bridge.addConnection.mockImplementationOnce(async () => {
      await registerEngineConnection(f.configLoader, f.id, {
        kind: 'plugin-acp',
        plugin: 'peer-plugin',
      });
      const config = await f.configLoader.loadACPConfig();
      config.connections = config.connections.map((connection) =>
        connection.id === f.id
          ? { ...connection, name: 'Peer name' }
          : connection,
      );
      await f.configLoader.saveACPConfig(config);
      return true;
    });

    const response = await f.saveThroughAcp(f.id, { name: 'Renamed engine' });

    expect(response.ok).toBe(false);
    expect(
      (await f.configLoader.loadACPConfig()).connections.find(
        (connection) => connection.id === f.id,
      ),
    ).toMatchObject({ name: 'Peer name' });
  });

  test('deleting a connection removes the settings it kept, so one added again under its id inherits no model', async () => {
    const f = await acpFixture();
    await f.saveThroughAcp(f.id, { config: { defaultModel: 'model-kept' } });
    expect(f.appJson().agentConnections[f.id]).toEqual({
      config: { defaultModel: 'model-kept' },
    });

    expect((await f.send('DELETE', `/acp/connections/${f.id}`)).status).toBe(
      200,
    );

    expect(f.appJson().agentConnections).not.toHaveProperty(f.id);
    const added = await f.send('POST', '/acp/connections', {
      id: f.id,
      name: 'Second engine',
      command: 'fixture-acp',
    });
    expect(added.status).toBe(200);
    expect((await f.read()).config.defaultModel).toBeUndefined();
  });

  test('a model-only save never connects or registers, even for a saved but unregistered connection', async () => {
    const f = await acpFixture({ registered: false });
    await f.settle();

    const response = await f.saveThroughAcp(f.id, {
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
    expect(f.bridge.addConnection).not.toHaveBeenCalled();
    expect(await f.registryEntries()).toHaveLength(0);
  });

  describe('an acp.json record with an empty folder and an empty icon', () => {
    /** The shape the loader accepts and the guide documents as editable. */
    async function withEmptyOptionalFields(
      options: Parameters<typeof acpFixture>[0] = {},
    ) {
      const f = await acpFixture(options);
      await f.settle();
      const acpJsonPath = join(dirname(f.appJsonPath), 'acp.json');
      const stored = JSON.parse(readFileSync(acpJsonPath, 'utf8'));
      stored.connections = stored.connections.map(
        (connection: Record<string, unknown>) => ({
          ...connection,
          cwd: '',
          icon: '',
        }),
      );
      writeFileSync(acpJsonPath, JSON.stringify(stored, null, 2));
      f.bridge.addConnection.mockClear();
      f.bridge.removeConnection.mockClear();
      return { ...f, acpJsonPath, acpBytes: () => readFileSync(acpJsonPath) };
    }

    test('stays byte-identical after a model-only save, which never reconnects', async () => {
      const f = await withEmptyOptionalFields();
      const before = sha256(f.acpBytes());

      const response = await f.saveThroughAcp(f.id, {
        config: { defaultModel: 'review-model-b' },
      });

      expect(response.status).toBe(200);
      expect((await f.read()).config.defaultModel).toBe('review-model-b');
      expect(sha256(f.acpBytes())).toBe(before);
      expect(f.bridge.removeConnection).not.toHaveBeenCalled();
      expect(f.bridge.addConnection).not.toHaveBeenCalled();
    });

    test('is not registered by a model-only save of a saved but unregistered connection', async () => {
      const f = await withEmptyOptionalFields({ registered: false });
      const before = sha256(f.acpBytes());

      const response = await f.saveThroughAcp(f.id, {
        config: { defaultModel: 'review-model-b' },
      });

      expect(response.status).toBe(200);
      expect(sha256(f.acpBytes())).toBe(before);
      expect(f.bridge.addConnection).not.toHaveBeenCalled();
      expect(await f.registryEntries()).toHaveLength(0);
    });

    test('keeps the fields a rename did not send, while the renamed field changes', async () => {
      const f = await withEmptyOptionalFields();

      const response = await f.saveThroughAcp(f.id, { name: 'Renamed engine' });

      expect(response.status).toBe(200);
      const saved = JSON.parse(f.acpBytes().toString('utf8')).connections[0];
      expect(saved).toMatchObject({
        name: 'Renamed engine',
        cwd: '',
        icon: '',
      });
    });

    test('normalizes the folder and icon a request does send', async () => {
      const f = await withEmptyOptionalFields();

      const response = await f.saveThroughAcp(f.id, { cwd: '', icon: '' });

      expect(response.status).toBe(200);
      const saved = JSON.parse(f.acpBytes().toString('utf8')).connections[0];
      expect(saved.cwd).toBeUndefined();
      expect(saved.icon).toBe('🔌');
    });
  });

  test('a save that also changes the record connects a saved but unregistered connection and registers it', async () => {
    const f = await acpFixture({ registered: false });
    await f.settle();
    expect(await f.registryEntries()).toHaveLength(0);

    const response = await f.saveThroughAcp(f.id, {
      enabled: true,
      name: 'Renamed engine',
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
    expect(f.bridge.addConnection).toHaveBeenCalled();
    expect(await f.registryEntries()).toHaveLength(1);
  });
});

describe('the generic connection save for a user ACP engine connection', () => {
  /** The same settings, in the compact bytes another writer leaves. */
  async function compactAppJson(f: Awaited<ReturnType<typeof acpFixture>>) {
    await f.settle();
    const canonical = f.appJsonBytes();
    expect(canonical).not.toBeNull();
    writeFileSync(f.appJsonPath, JSON.stringify(f.appJson()));
    const compact = f.appJsonBytes();
    // The point of the fixture: the same settings in other bytes.
    expect(sha256(compact)).not.toBe(sha256(canonical));
    return compact;
  }

  test.each([
    ['a registered connection', { registered: true }],
    ['a saved but unregistered one', { registered: false }],
    ['one on the retired id "default"', { registered: false, id: 'default' }],
    [
      'one whose id an Agent already owns',
      { registered: false, id: 'agent-owned-id', ownedByAgent: true },
    ],
  ])(
    'is refused for %s before any write, and a compact app.json keeps its SHA-256',
    async (_label, options) => {
      const f = await acpFixture(options);
      const before = await compactAppJson(f);

      const response = await f.send(
        'PUT',
        `/connections/${f.id}`,
        f.genericBody(),
      );

      expect(response.status).toBe(400);
      const body = await json(response);
      expect(body.code).toBe('use_engine_route');
      expect(body.error).toMatch(/Nothing was saved/);
      // The same bytes, not merely the same settings.
      expect(sha256(f.appJsonBytes())).toBe(sha256(before));
      expect(f.settingsWrites.count).toBe(0);
      // Nor was anything registered.
      expect(await f.registryEntries()).toHaveLength(
        options.registered ? 1 : 0,
      );
    },
  );
});

describe('an engine connection whose id is "acp"', () => {
  test('keeps its default model under a key of its own, across a save and a fresh read', async () => {
    const f = await acpFixture({ id: 'acp' });
    await f.configLoader.updateAppConfig({
      agentConnections: { acp: { name: 'Station ACP', enabled: true } },
    } as never);

    const response = await f.saveThroughAcp('acp', {
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
    expect((await f.read()).config.defaultModel).toBe('review-model-b');
    const stored = f.appJson().agentConnections;
    // The global adapter's entry is exactly as it was.
    expect(stored.acp).toEqual({ name: 'Station ACP', enabled: true });
    expect(stored['acp-connection:acp']).toEqual({
      config: { defaultModel: 'review-model-b' },
    });
  });

  test('saved as disabled while unregistered, it leaves another registered ACP engine on', async () => {
    const f = await acpFixture({ id: 'acp', registered: false });
    await f.settle();
    expect((await f.readConnection(OTHER_ID)).enabled).toBe(true);

    const response = await f.saveThroughAcp('acp', {
      enabled: false,
      config: { defaultModel: 'review-model-b' },
    });

    expect(response.status).toBe(200);
    const other = await f.readConnection(OTHER_ID);
    expect(other.enabled).toBe(true);
    expect(other.status).not.toBe('disabled');
    // The global adapter's switch was never written.
    expect(f.appJson().agentConnections.acp).toBeUndefined();
    // The generic save cannot write it either.
    const generic = await f.send('PUT', '/connections/acp', f.genericBody());
    expect(generic.status).toBe(400);
    expect((await json(generic)).code).toBe('use_engine_route');
    expect(f.appJson().agentConnections.acp).toBeUndefined();
    expect((await f.readConnection(OTHER_ID)).enabled).toBe(true);
  });

  describe('with the model an earlier version saved under the global adapter entry', () => {
    /** The shape the previous writer left: the switch and the model, together. */
    async function withLegacyModel() {
      const f = await acpFixture({ id: 'acp' });
      await f.configLoader.updateAppConfig({
        agentConnections: {
          acp: {
            name: 'Station ACP',
            enabled: true,
            config: { defaultModel: 'legacy-model' },
          },
        },
      } as never);
      return f;
    }

    test('reads it as the default model of the connection while its own key is absent', async () => {
      const f = await withLegacyModel();

      expect((await f.read()).config.defaultModel).toBe('legacy-model');
      // The switch stays in the global slot, where it was.
      expect(f.appJson().agentConnections.acp.enabled).toBe(true);
      expect(
        f.appJson().agentConnections['acp-connection:acp'],
      ).toBeUndefined();
    });

    test('moves it to the own key of the connection on the next save that names settings, and keeps the switch global', async () => {
      const f = await withLegacyModel();

      const response = await f.saveThroughAcp('acp', { config: {} });

      expect(response.status).toBe(200);
      expect(f.appJson().agentConnections['acp-connection:acp']).toEqual({
        config: { defaultModel: 'legacy-model' },
      });
      // The model moved: the switch and the name stay, the model does not.
      expect(f.appJson().agentConnections.acp).toEqual({
        name: 'Station ACP',
        enabled: true,
      });
      expect((await f.read()).config.defaultModel).toBe('legacy-model');
    });

    test('a changed model replaces it, and the old one is not read again', async () => {
      const f = await withLegacyModel();

      await f.saveThroughAcp('acp', { config: { defaultModel: 'new-model' } });

      expect((await f.read()).config.defaultModel).toBe('new-model');
      expect(f.appJson().agentConnections['acp-connection:acp']).toEqual({
        config: { defaultModel: 'new-model' },
      });
      expect(f.appJson().agentConnections.acp).toEqual({
        name: 'Station ACP',
        enabled: true,
      });
    });

    test('a rename alone moves it, and the global entry keeps its switch but not the model', async () => {
      const f = await withLegacyModel();

      const response = await f.saveThroughAcp('acp', {
        name: 'Renamed engine',
      });

      expect(response.status).toBe(200);
      expect(f.appJson().agentConnections['acp-connection:acp']).toEqual({
        config: { defaultModel: 'legacy-model' },
      });
      expect(f.appJson().agentConnections.acp).toEqual({
        name: 'Station ACP',
        enabled: true,
      });
      expect(await f.read()).toMatchObject({
        name: 'Renamed engine',
        config: { defaultModel: 'legacy-model' },
      });
    });

    test('a model cleared after a rename moved it is held nowhere, in the detail or in the app config', async () => {
      const f = await withLegacyModel();
      await f.saveThroughAcp('acp', { name: 'Renamed engine' });

      const response = await f.saveThroughAcp('acp', {
        config: { defaultModel: '' },
      });

      expect(response.status).toBe(200);
      expect((await f.read()).config.defaultModel).toBeUndefined();
      // No hiding entry is left: the model was moved, not copied.
      expect(
        f.appJson().agentConnections['acp-connection:acp'],
      ).toBeUndefined();
      const served = await f.configAgentConnections();
      expect(served['acp-connection:acp']).toBeUndefined();
      expect(JSON.stringify(served)).not.toContain('legacy-model');
      expect(served.acp.enabled).toBe(true);
    });

    test('a config write that carries the app config back as it was read does not bring the model back', async () => {
      const f = await withLegacyModel();
      await f.saveThroughAcp('acp', { name: 'Renamed engine' });
      await f.saveThroughAcp('acp', { config: { defaultModel: '' } });

      // What a client that edits another setting sends: the map it was served.
      const served = await f.configAgentConnections();
      const put = await f.send('PUT', '/config/app', {
        agentConnections: served,
      });

      expect(put.status).toBe(200);
      expect((await f.read()).config.defaultModel).toBeUndefined();
      expect(JSON.stringify(f.appJson().agentConnections)).not.toContain(
        'legacy-model',
      );
    });

    test('a connection deleted and added again under the same id inherits no model', async () => {
      const f = await withLegacyModel();
      await f.saveThroughAcp('acp', { name: 'Renamed engine' });
      await f.saveThroughAcp('acp', { config: { defaultModel: '' } });

      expect((await f.send('DELETE', '/acp/connections/acp')).status).toBe(200);
      const added = await f.send('POST', '/acp/connections', {
        id: 'acp',
        name: 'Second engine',
        command: 'fixture-acp',
      });

      expect(added.status).toBe(200);
      const again = await f.read();
      expect(again.name).toBe('Second engine');
      expect(again.config.defaultModel).toBeUndefined();
      expect(JSON.stringify(f.appJson().agentConnections)).not.toContain(
        'legacy-model',
      );
    });

    test('a rename that fails to write the record puts both model fields back, and keeps a peer key', async () => {
      const f = await withLegacyModel();
      vi.spyOn(f.configLoader, 'saveACPConfig').mockImplementationOnce(
        async () => {
          await f.configLoader.mutateAppConfig((current) => ({
            agentConnections: {
              ...current.agentConnections,
              'peer-engine': { config: { defaultModel: 'review-model-peer' } },
            },
          }));
          throw new Error('acp.json is read-only');
        },
      );

      const response = await f.saveThroughAcp('acp', {
        name: 'Renamed engine',
      });

      expect(response.ok).toBe(false);
      expect(f.appJson().agentConnections).toEqual({
        acp: {
          name: 'Station ACP',
          enabled: true,
          config: { defaultModel: 'legacy-model' },
        },
        'peer-engine': { config: { defaultModel: 'review-model-peer' } },
      });
      expect((await f.read()).config.defaultModel).toBe('legacy-model');
    });

    test('a save that changes nothing writes nothing, and a model-only save of the legacy connection takes the settings path alone', async () => {
      const f = await withLegacyModel();
      const before = sha256(
        readFileSync(join(dirname(f.appJsonPath), 'acp.json')),
      );

      await f.saveThroughAcp('acp', { name: 'Fixture engine' });
      await f.saveThroughAcp('acp', { config: { defaultModel: 'new-model' } });

      expect(
        sha256(readFileSync(join(dirname(f.appJsonPath), 'acp.json'))),
      ).toBe(before);
      expect(f.bridge.removeConnection).not.toHaveBeenCalled();
    });

    /** Both keys at once: an own model, and a stale one under the global entry. */
    async function withOwnAndStaleModel() {
      const f = await acpFixture({ id: 'acp' });
      await f.configLoader.updateAppConfig({
        agentConnections: {
          acp: {
            name: 'Station ACP',
            enabled: true,
            config: { defaultModel: 'legacy-model' },
          },
          'acp-connection:acp': { config: { defaultModel: 'own-model' } },
        },
      } as never);
      return f;
    }

    test('a rename alone consumes a stale global model beside an own one, so removing the own key shows none', async () => {
      const f = await withOwnAndStaleModel();
      expect((await f.read()).config.defaultModel).toBe('own-model');

      const response = await f.saveThroughAcp('acp', {
        name: 'Renamed engine',
      });

      expect(response.status).toBe(200);
      // The own value is unchanged, and the global entry keeps its switch.
      expect(f.appJson().agentConnections['acp-connection:acp']).toEqual({
        config: { defaultModel: 'own-model' },
      });
      expect(f.appJson().agentConnections.acp).toEqual({
        name: 'Station ACP',
        enabled: true,
      });
      expect(JSON.stringify(await f.configAgentConnections())).not.toContain(
        'legacy-model',
      );

      // A client that sends the map back with the own key removed.
      const { 'acp-connection:acp': _own, ...withoutOwn } =
        await f.configAgentConnections();
      const put = await f.send('PUT', '/config/app', {
        agentConnections: withoutOwn,
      });

      expect(put.status).toBe(200);
      expect((await f.read()).config.defaultModel).toBeUndefined();
      expect(JSON.stringify(f.appJson().agentConnections)).not.toContain(
        'legacy-model',
      );
    });

    test('a settings-only save beside an own model consumes the stale global one and keeps the own', async () => {
      const f = await withOwnAndStaleModel();

      // A settings save that names no model: nothing of the own value changes.
      const response = await f.saveThroughAcp('acp', { config: {} });

      expect(response.status).toBe(200);
      expect(f.appJson().agentConnections['acp-connection:acp']).toEqual({
        config: { defaultModel: 'own-model' },
      });
      expect(f.appJson().agentConnections.acp).toEqual({
        name: 'Station ACP',
        enabled: true,
      });
      expect((await f.read()).config.defaultModel).toBe('own-model');
    });

    test('a model the person clears stays cleared on every later read', async () => {
      const f = await withLegacyModel();

      const response = await f.saveThroughAcp('acp', {
        config: { defaultModel: '   ' },
      });

      expect(response.status).toBe(200);
      expect((await f.read()).config.defaultModel).toBeUndefined();
      // A second, unrelated save and a fresh read bring nothing back.
      await f.saveThroughAcp('acp', { name: 'Renamed engine' });
      expect((await f.read()).config.defaultModel).toBeUndefined();
    });

    test('a failed record write puts the legacy model back where it was read from', async () => {
      const f = await withLegacyModel();
      vi.spyOn(f.configLoader, 'saveACPConfig').mockRejectedValueOnce(
        new Error('acp.json is read-only'),
      );

      const response = await f.saveThroughAcp('acp', {
        name: 'Renamed engine',
        config: { defaultModel: '' },
      });

      expect(response.ok).toBe(false);
      expect((await f.read()).config.defaultModel).toBe('legacy-model');
      expect(
        f.appJson().agentConnections['acp-connection:acp'],
      ).toBeUndefined();
    });
  });
});
