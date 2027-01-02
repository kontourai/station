// @vitest-environment node

import { spawn } from 'node:child_process';
import {
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  agentId,
  engineConnectionId,
  ReservedStationIdentityError,
} from '@kontourai/station-contracts/agent-identity';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForNextFileTime } from '../../__test-utils__/file-clock.js';
import {
  AgentRegistryConflictError,
  acquireAgentIdentityMutationLockAtHome,
  adoptNativeEngineConnection,
  loadOrCreateAgentRegistry,
  reconcilePluginEngineConnections,
  registerEngineConnection,
  replacePluginEngineConnections,
  saveNativeEngineConnection,
  unregisterEngineConnection,
  unregisterPluginEngineConnections,
  updateAgentRegistry,
} from '../agent-registry.js';
import { ConfigLoader } from '../config-loader.js';
import {
  ensureStationHomeSchema,
  STATION_HOME_SCHEMA_VERSION,
  StationHomeResetRequiredError,
} from '../home-schema-gate.js';

// Pass-through lock: the real lock is taken, and a test may then act at the
// exact point the registry write holds its path lock, which is where the
// in-lock path recheck runs.
const lockHooks = vi.hoisted(() => ({
  afterRegistryLock: undefined as (() => void) | undefined,
}));
vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLockAsync: async (
        ...args: Parameters<typeof actual.acquireFileMutationLockAsync>
      ) => {
        const release = await actual.acquireFileMutationLockAsync(...args);
        if (String(args[0]).endsWith('agent-registry.json.mutation')) {
          const hook = lockHooks.afterRegistryLock;
          lockHooks.afterRegistryLock = undefined;
          hook?.();
        }
        return release;
      },
    };
  },
);

const homes: string[] = [];
const createHome = () => {
  const home = mkdtempSync(join(tmpdir(), 'station-agent-registry-'));
  homes.push(home);
  return home;
};

// #5832: a native engine's settings write and its registration see one
// registry state, so a refused registration never needs its settings put back.
describe('saving a native engine with its settings', () => {
  const codex = engineConnectionId('codex');
  const seeded = async () => {
    const loader = new ConfigLoader({ projectHomeDir: createHome() });
    await loadOrCreateAgentRegistry(loader);
    return loader;
  };

  it('holds the registry across the settings write, so a peer registering the same id meanwhile waits and is refused', async () => {
    const loader = await seeded();
    let peer: Promise<unknown> | undefined;
    // The peer starts once the save holds the registry, after its read.
    lockHooks.afterRegistryLock = () => {
      // Settled into a value at once, so its refusal is never unhandled.
      peer = registerEngineConnection(loader, 'codex', {
        kind: 'user-acp',
      }).then(
        () => 'registered',
        (error: unknown) => error,
      );
    };
    const writeSettings = vi.fn(async () => {
      // Time enough for the peer to read the registry and reach its commit.
      await new Promise((resolve) => setTimeout(resolve, 150));
    });

    await expect(
      saveNativeEngineConnection(loader, codex, writeSettings),
    ).resolves.toEqual({ registered: true });

    expect(writeSettings).toHaveBeenCalledTimes(1);
    expect(peer).toBeDefined();
    expect(await peer).toMatchObject({
      code: 'ENGINE_CONNECTION_BINDING_COLLISION',
    });
    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.engineConnections).toEqual([
      { id: 'codex', source: { kind: 'native' } },
    ]);
    expect(registry.defaultAgents).toContainEqual({
      id: 'codex',
      kind: 'engine-connection',
      engineConnectionId: 'codex',
    });
  });

  it('refuses before any settings write when a peer registered the id under another source first', async () => {
    const loader = await seeded();
    await registerEngineConnection(loader, 'codex', { kind: 'user-acp' });
    const writeSettings = vi.fn(async () => {});

    await expect(
      saveNativeEngineConnection(loader, codex, writeSettings),
    ).rejects.toMatchObject({ code: 'ENGINE_CONNECTION_BINDING_COLLISION' });

    expect(writeSettings).not.toHaveBeenCalled();
    expect((await loadOrCreateAgentRegistry(loader)).engineConnections).toEqual(
      [{ id: 'codex', source: { kind: 'user-acp' } }],
    );
  });

  it('refuses before any settings write when an Agent owns the id', async () => {
    const loader = await seeded();
    await loader.saveAgent('codex', {
      name: 'Owner of the id',
      prompt: 'Help the person.',
    } as never);
    const writeSettings = vi.fn(async () => {});

    await expect(
      saveNativeEngineConnection(loader, codex, writeSettings),
    ).rejects.toMatchObject({ code: 'DEFAULT_AGENT_MUTATION_FORBIDDEN' });

    expect(writeSettings).not.toHaveBeenCalled();
    expect((await loadOrCreateAgentRegistry(loader)).engineConnections).toEqual(
      [],
    );
  });

  it('registers nothing when the settings write fails', async () => {
    const loader = await seeded();

    await expect(
      saveNativeEngineConnection(loader, codex, async () => {
        throw new Error('disk full');
      }),
    ).rejects.toThrow('disk full');

    expect((await loadOrCreateAgentRegistry(loader)).engineConnections).toEqual(
      [],
    );
  });

  it('only writes the settings of an engine already registered natively', async () => {
    const loader = await seeded();
    await registerEngineConnection(loader, 'codex');
    const before = await loadOrCreateAgentRegistry(loader);
    const writeSettings = vi.fn(async () => {});

    await expect(
      saveNativeEngineConnection(loader, codex, writeSettings),
    ).resolves.toEqual({ registered: false });

    expect(writeSettings).toHaveBeenCalledTimes(1);
    expect(await loadOrCreateAgentRegistry(loader)).toEqual(before);
  });
});

function runSchemaGateInChild(home: string): Promise<void> {
  const gateUrl = new URL('../home-schema-gate.ts', import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `import { ensureStationHomeSchema } from ${JSON.stringify(gateUrl)}; await ensureStationHomeSchema(process.argv[1]);`,
      home,
    ],
    { cwd: process.cwd(), stdio: 'ignore' },
  );
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`schema-gate child exited ${code}`));
    });
  });
}

/**
 * A separate process that takes the real sibling home-schema lock with the
 * production lock and holds it until its stdin closes (#5842).
 */
async function holdHomeSchemaLockInChild(home: string) {
  const lockPath = join(
    realpathSync(dirname(home)),
    `.${basename(home)}.station-home-schema.lock`,
  );
  const lockUrl = new URL(
    '../../../packages/shared/src/lifecycle-events.ts',
    import.meta.url,
  ).href;
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `import { acquireFileMutationLock } from ${JSON.stringify(lockUrl)};
const release = acquireFileMutationLock(process.argv[1]);
process.stdout.write('held\\n');
process.stdin.resume();
process.stdin.on('end', () => { release(); process.exit(0); });`,
      lockPath,
    ],
    {
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    },
  );
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => resolve(code)),
  );
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    void exited.then((code) =>
      reject(new Error(`lock holder exited ${code} before holding the lock`)),
    );
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('held')) resolve();
    });
  });
  return {
    release: async () => {
      child.stdin.end();
      return exited;
    },
  };
}

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

describe('agent registry', () => {
  it('adopts a detected native engine once, then settles as exists (#1575)', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });

    expect(await adoptNativeEngineConnection(loader, 'claude')).toBe('adopted');
    expect(await adoptNativeEngineConnection(loader, 'claude')).toBe('exists');

    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.engineConnections).toContainEqual({
      id: 'claude',
      source: { kind: 'native', addedBy: 'station' },
    });
    expect(registry.defaultAgents).toContainEqual({
      id: 'claude',
      kind: 'engine-connection',
      engineConnectionId: 'claude',
    });
  });

  it('explicitly adding an adopted engine clears its origin while retaining its default Agent', async () => {
    const loader = new ConfigLoader({ projectHomeDir: createHome() });
    await adoptNativeEngineConnection(loader, 'codex');
    const adopted = await loadOrCreateAgentRegistry(loader);
    expect(adopted.engineConnections).toEqual([
      { id: 'codex', source: { kind: 'native', addedBy: 'station' } },
    ]);

    await registerEngineConnection(loader, 'codex');
    const claimed = await loadOrCreateAgentRegistry(loader);
    expect(claimed.engineConnections).toEqual([
      { id: 'codex', source: { kind: 'native' } },
    ]);
    expect(claimed.defaultAgents).toEqual(adopted.defaultAgents);
  });

  it('records a decline when a native engine is removed, and adoption honors it (#1575)', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });

    await adoptNativeEngineConnection(loader, 'codex');
    await unregisterEngineConnection(loader, 'codex');

    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.declinedEngineConnections).toEqual(['codex']);
    // A deliberate user deletion outranks detection, forever.
    expect(await adoptNativeEngineConnection(loader, 'codex')).toBe('declined');
    expect((await loadOrCreateAgentRegistry(loader)).engineConnections).toEqual(
      [],
    );
  });

  it('a concurrent decline cannot be overridden by automatic adoption (#1575 review HIGH)', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });

    await adoptNativeEngineConnection(loader, 'codex');
    await unregisterEngineConnection(loader, 'codex');

    // The review's probe: calling the registration CAS directly with the
    // adoption posture (as adopt does internally, AFTER any stale pre-read)
    // must refuse — the decline check lives inside the CAS snapshot now.
    expect(await adoptNativeEngineConnection(loader, 'codex')).toBe('declined');
    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.engineConnections).toEqual([]);
    expect(registry.declinedEngineConnections).toEqual(['codex']);
  });

  it('an explicit registration clears a recorded decline in the same CAS (#1575)', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });

    await adoptNativeEngineConnection(loader, 'codex');
    await unregisterEngineConnection(loader, 'codex');
    // The user asking for the engine back (Providers-UI save path) wins and
    // erases the decline — no contradictory declined+exists state.
    await registerEngineConnection(loader, 'codex');

    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.engineConnections.map((c) => c.id)).toEqual(['codex']);
    expect(registry.declinedEngineConnections).toEqual([]);
  });

  it('an absent-source removal records a decline (hand-edited registry, #1575)', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);
    await updateAgentRegistry(loader, 0, (value) => ({
      ...value,
      engineConnections: [{ id: engineConnectionId('codex') }],
      defaultAgents: [
        ...value.defaultAgents,
        {
          id: agentId(engineConnectionId('codex')),
          kind: 'engine-connection',
          engineConnectionId: engineConnectionId('codex'),
        },
      ],
    }));

    await unregisterEngineConnection(loader, 'codex');
    expect(
      (await loadOrCreateAgentRegistry(loader)).declinedEngineConnections,
    ).toEqual(['codex']);
  });

  it('does not record declines for non-native engine removals (#1575)', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });

    await registerEngineConnection(loader, 'kiro', {
      kind: 'user-acp',
    });
    await unregisterEngineConnection(loader, 'kiro');

    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.declinedEngineConnections).toBeUndefined();
  });

  it('adoption never overwrites a user-authored agent squatting the id (#1575)', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    // Bootstrap the schema marker first: an authored agent in a marker-less
    // home is (correctly) rejected by the home gate before adoption runs.
    await loadOrCreateAgentRegistry(loader);
    await loader.createAgent({ name: 'claude', prompt: 'mine' });

    expect(await adoptNativeEngineConnection(loader, 'claude')).toBe(
      'agent-collision',
    );
    expect((await loadOrCreateAgentRegistry(loader)).engineConnections).toEqual(
      [],
    );
  });

  it('rejects duplicate plugin identities before mutating the registry', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await expect(
      reconcilePluginEngineConnections(loader, [
        { id: 'plugin-agent', plugin: 'one' },
        { id: 'plugin-agent', plugin: 'two' },
      ]),
    ).rejects.toMatchObject({ code: 'ENGINE_CONNECTION_BINDING_COLLISION' });
    expect((await loadOrCreateAgentRegistry(loader)).engineConnections).toEqual(
      [],
    );
  });
  it('rejects provenance takeover without changing the existing owner', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await registerEngineConnection(loader, 'plugin-agent', {
      kind: 'plugin-acp',
      plugin: 'one',
    });

    await expect(
      registerEngineConnection(loader, 'plugin-agent', {
        kind: 'user-acp',
      }),
    ).rejects.toMatchObject({ code: 'ENGINE_CONNECTION_BINDING_COLLISION' });
    expect(
      (await loadOrCreateAgentRegistry(loader)).engineConnections,
    ).toContainEqual({
      id: 'plugin-agent',
      source: { kind: 'plugin-acp', plugin: 'one' },
    });
  });

  it('retains plugin identities when a later startup cannot load the provider', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await reconcilePluginEngineConnections(loader, [
      { id: 'plugin-agent', plugin: 'one' },
    ]);

    await reconcilePluginEngineConnections(loader, []);

    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.engineConnections).toContainEqual(
      expect.objectContaining({
        id: 'plugin-agent',
        source: { kind: 'plugin-acp', plugin: 'one' },
      }),
    );
    expect(registry.defaultAgents).toContainEqual(
      expect.objectContaining({ id: 'plugin-agent' }),
    );
  });

  it('removes only identities owned by an explicitly uninstalled plugin', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await reconcilePluginEngineConnections(loader, [
      { id: 'plugin-one', plugin: 'one' },
      { id: 'plugin-two', plugin: 'two' },
    ]);

    const registry = await unregisterPluginEngineConnections(loader, 'one');

    expect(
      registry.engineConnections.map((connection) => connection.id),
    ).toEqual(['plugin-two']);
    expect(registry.defaultAgents.map((agent) => agent.id)).toEqual([
      'station',
      'plugin-two',
    ]);
  });

  it('atomically replaces identities for an explicitly updated plugin', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await replacePluginEngineConnections(loader, 'one', ['old', 'retained']);

    const registry = await replacePluginEngineConnections(loader, 'one', [
      'retained',
      'added',
    ]);

    expect(
      registry.engineConnections.map((connection) => connection.id),
    ).toEqual(['retained', 'added']);
    expect(registry.defaultAgents.map((agent) => agent.id)).toEqual([
      'station',
      'retained',
      'added',
    ]);
  });

  it('rejects the retired default identity as an engine/default pair', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });

    await expect(
      registerEngineConnection(loader, 'default', {
        kind: 'native',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_ID_RESERVED' });
  });

  it('lower-level custom Agent writes fail closed when the registry is symlinked', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await registerEngineConnection(loader, 'codex');
    const registryPath = join(home, 'config', 'agent-registry.json');
    const realRegistryPath = `${registryPath}.real`;
    const externalRegistry = join(
      home,
      '..',
      `${Date.now()}-external-agent-registry.json`,
    );
    homes.push(externalRegistry);
    renameSync(registryPath, realRegistryPath);
    writeFileSync(
      externalRegistry,
      JSON.stringify({
        version: 2,
        revision: 0,
        engineConnections: [],
        defaultAgents: [{ id: 'station', kind: 'station' }],
      }),
      'utf8',
    );
    symlinkSync(externalRegistry, registryPath);

    await expect(
      loader.createAgent({ name: 'Codex', prompt: 'must not be written' }),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });
    expect(existsSync(join(home, 'agents', 'codex', 'agent.json'))).toBe(false);
    expect(readFileSync(externalRegistry, 'utf8')).toContain('"revision":0');
  });
  it('commits an external connection and its same-ID default in one registry update', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });

    const registered = await registerEngineConnection(loader, 'claude');
    expect(registered).toMatchObject({
      revision: 1,
      engineConnections: [{ id: 'claude', source: { kind: 'native' } }],
      defaultAgents: expect.arrayContaining([
        {
          id: 'claude',
          kind: 'engine-connection',
          engineConnectionId: 'claude',
        },
      ]),
    });

    const removed = await unregisterEngineConnection(loader, 'claude');
    expect(removed.engineConnections).toEqual([]);
    expect(removed.defaultAgents).toEqual([{ id: 'station', kind: 'station' }]);
  });
  it('allows exactly one winner when a custom Agent races a same-ID engine default', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);

    const results = await Promise.allSettled([
      loader.createAgent({ name: 'Codex', prompt: 'custom' }),
      registerEngineConnection(loader, 'codex'),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    const registry = await loadOrCreateAgentRegistry(loader);
    const customExists = existsSync(
      join(home, 'agents', 'codex', 'agent.json'),
    );
    const defaultExists = registry.defaultAgents.some(
      (agent) => agent.id === 'codex',
    );
    expect(Number(customExists) + Number(defaultExists)).toBe(1);
  });
  it('initializes an empty home with a schema marker and immutable station seed', async () => {
    const home = createHome();
    const registry = await loadOrCreateAgentRegistry(
      new ConfigLoader({ projectHomeDir: home }),
    );

    expect(registry).toEqual({
      version: 2,
      revision: 0,
      engineConnections: [],
      defaultAgents: [{ id: 'station', kind: 'station' }],
    });
    expect(
      readFileSync(join(home, '.station-home-schema.json'), 'utf8'),
    ).toContain(`"version": ${STATION_HOME_SCHEMA_VERSION}`);
  });

  it('rejects the previous duplicate-identity registry instead of migrating it', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);
    writeFileSync(
      join(home, 'config', 'agent-registry.json'),
      JSON.stringify({
        version: 1,
        revision: 0,
        engineConnections: [
          { id: 'claude', runtimeConnectionId: 'claude-runtime' },
        ],
        defaultAgents: [{ id: 'station', kind: 'station' }],
      }),
      'utf8',
    );

    await expect(loadOrCreateAgentRegistry(loader)).rejects.toMatchObject({
      code: 'STATION_HOME_RESET_REQUIRED',
    });
  });

  it('allows empty config scaffolding but rejects a markerless populated home without reading or changing it', async () => {
    const home = createHome();
    mkdirSync(join(home, 'config'));
    await expect(
      loadOrCreateAgentRegistry(new ConfigLoader({ projectHomeDir: home })),
    ).resolves.toBeDefined();

    const incompatible = createHome();
    mkdirSync(join(incompatible, 'config'));
    const appPath = join(incompatible, 'config', 'app.json');
    writeFileSync(appPath, '{"doNotRead":true}', 'utf8');
    const before = readFileSync(appPath, 'utf8');
    await expect(
      loadOrCreateAgentRegistry(
        new ConfigLoader({ projectHomeDir: incompatible }),
      ),
    ).rejects.toMatchObject({
      code: 'STATION_HOME_RESET_REQUIRED',
    } satisfies Partial<StationHomeResetRequiredError>);
    expect(readFileSync(appPath, 'utf8')).toBe(before);
    expect(() =>
      readFileSync(join(incompatible, '.station-home-schema.json')),
    ).toThrow();
  });

  it('refuses a future marker without mutating incompatible files', async () => {
    const home = createHome();
    const marker = join(home, '.station-home-schema.json');
    writeFileSync(marker, '{"version":999}', 'utf8');
    const before = readFileSync(marker, 'utf8');
    await expect(
      loadOrCreateAgentRegistry(new ConfigLoader({ projectHomeDir: home })),
    ).rejects.toMatchObject({
      code: 'STATION_HOME_SCHEMA_DOWNGRADE_REFUSED',
    });
    expect(readFileSync(marker, 'utf8')).toBe(before);
  });

  it('rejects marker, config, and registry symlinks without escaping the home', async () => {
    const markerHome = createHome();
    const externalMarker = join(markerHome, '..', `${Date.now()}-marker.json`);
    homes.push(externalMarker);
    writeFileSync(externalMarker, '{"version":1}', 'utf8');
    symlinkSync(externalMarker, join(markerHome, '.station-home-schema.json'));
    await expect(
      loadOrCreateAgentRegistry(
        new ConfigLoader({ projectHomeDir: markerHome }),
      ),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });

    const configHome = createHome();
    await ensureStationHomeSchema(configHome);
    const externalConfig = join(configHome, '..', `${Date.now()}-config`);
    homes.push(externalConfig);
    mkdirSync(externalConfig);
    symlinkSync(externalConfig, join(configHome, 'config'));
    await expect(
      loadOrCreateAgentRegistry(
        new ConfigLoader({ projectHomeDir: configHome }),
      ),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });

    const registryHome = createHome();
    const loader = new ConfigLoader({ projectHomeDir: registryHome });
    await loadOrCreateAgentRegistry(loader);
    const registryPath = join(registryHome, 'config', 'agent-registry.json');
    const externalRegistry = join(
      registryHome,
      '..',
      `${Date.now()}-registry.json`,
    );
    homes.push(externalRegistry);
    renameSync(registryPath, externalRegistry);
    symlinkSync(externalRegistry, registryPath);
    await expect(loadOrCreateAgentRegistry(loader)).rejects.toMatchObject({
      code: 'STATION_HOME_RESET_REQUIRED',
    });
  });

  it('fails closed when a marker is swapped to a symlink before a fallback open', async () => {
    const home = createHome();
    await ensureStationHomeSchema(home);
    const markerPath = join(home, '.station-home-schema.json');
    const movedMarker = `${markerPath}.moved`;
    const externalMarker = join(
      home,
      '..',
      `${Date.now()}-fallback-marker.json`,
    );
    homes.push(externalMarker);
    writeFileSync(externalMarker, '{"version":1}', 'utf8');

    await expect(
      ensureStationHomeSchema(home, {
        markerOpenFlags: constants.O_RDONLY,
        beforeMarkerOpen: () => {
          renameSync(markerPath, movedMarker);
          symlinkSync(externalMarker, markerPath);
        },
      }),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });
    expect(readFileSync(externalMarker, 'utf8')).toBe('{"version":1}');
  });

  it('refuses marker publication when application data appears after the initial check', async () => {
    const home = createHome();
    const appPath = join(home, 'config', 'app.json');
    await expect(
      ensureStationHomeSchema(home, {
        beforeMarkerRevalidate: () => {
          mkdirSync(join(home, 'config'));
          writeFileSync(appPath, '{"doNotRead":true}', 'utf8');
        },
      }),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });
    expect(readFileSync(appPath, 'utf8')).toBe('{"doNotRead":true}');
    expect(() =>
      readFileSync(join(home, '.station-home-schema.json'), 'utf8'),
    ).toThrow();
  });

  it('rejects a Station-home path swap before marker rename', async () => {
    const home = createHome();
    const movedHome = `${home}-moved`;
    homes.push(movedHome);
    await expect(
      ensureStationHomeSchema(home, {
        beforeMarkerRevalidate: () => {
          renameSync(home, movedHome);
          mkdirSync(home);
        },
      }),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });
    expect(() =>
      readFileSync(join(home, '.station-home-schema.json'), 'utf8'),
    ).toThrow();
    expect(() =>
      readFileSync(join(movedHome, '.station-home-schema.json'), 'utf8'),
    ).toThrow();
  });

  it('concurrently seeds exactly one complete registry', async () => {
    const home = createHome();
    const [first, second] = await Promise.all([
      loadOrCreateAgentRegistry(new ConfigLoader({ projectHomeDir: home })),
      loadOrCreateAgentRegistry(new ConfigLoader({ projectHomeDir: home })),
    ]);
    expect(first).toEqual(second);
    expect(
      JSON.parse(
        readFileSync(join(home, 'config', 'agent-registry.json'), 'utf8'),
      ),
    ).toEqual(first);
  });

  it('uses the sibling lock across independent processes', async () => {
    const home = createHome();
    await Promise.all([runSchemaGateInChild(home), runSchemaGateInChild(home)]);
    expect(
      readFileSync(join(home, '.station-home-schema.json'), 'utf8'),
    ).toContain(`"version": ${STATION_HOME_SCHEMA_VERSION}`);
  });

  it('keeps the event loop and the request deadline responsive while another process holds the home schema lock (#5842)', async () => {
    const home = createHome();
    await ensureStationHomeSchema(home);
    const loader = new ConfigLoader({ projectHomeDir: home });
    const holder = await holdHomeSchemaLockInChild(home);
    try {
      const began = performance.now();
      let timerFiredAfter: number | undefined;
      const timer = setTimeout(() => {
        timerFiredAfter = performance.now() - began;
      }, 75);
      const controller = new AbortController();
      const deadline = setTimeout(
        () => controller.abort(new Error('request deadline')),
        400,
      );
      try {
        await expect(
          loadOrCreateAgentRegistry(loader, {}, controller.signal),
        ).rejects.toThrow('request deadline');
      } finally {
        clearTimeout(timer);
        clearTimeout(deadline);
      }
      const elapsed = performance.now() - began;
      // A synchronous lock wait would hold both until the lock's 10-second
      // acquisition budget ran out.
      expect(timerFiredAfter).toBeDefined();
      expect(timerFiredAfter).toBeLessThan(400);
      expect(elapsed).toBeLessThan(2_000);
    } finally {
      expect(await holder.release()).toBe(0);
    }

    // With the lock free again, the same request succeeds.
    const registry = await loadOrCreateAgentRegistry(loader);
    expect(registry.revision).toBe(0);
  });

  it('accepts a canonicalized symlinked parent while rejecting a symlinked home root', async () => {
    const realParent = createHome();
    const linkedParent = `${realParent}-link`;
    homes.push(linkedParent);
    symlinkSync(realParent, linkedParent);
    const linkedHome = join(linkedParent, 'station-home');
    mkdirSync(join(realParent, 'station-home'));

    await ensureStationHomeSchema(linkedHome);
    expect(
      readFileSync(
        join(realParent, 'station-home', '.station-home-schema.json'),
        'utf8',
      ),
    ).toContain(`"version": ${STATION_HOME_SCHEMA_VERSION}`);

    const symlinkedHome = createHome();
    const symlinkTarget = createHome();
    const rootLink = `${symlinkedHome}-root-link`;
    homes.push(rootLink);
    symlinkSync(symlinkTarget, rootLink);
    await expect(ensureStationHomeSchema(rootLink)).rejects.toMatchObject({
      code: 'STATION_RUNTIME_HOME_REJECTED',
    });
  });

  it('rejects stale revisions and leaves the persisted registry unchanged', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);
    const path = join(home, 'config', 'agent-registry.json');
    const before = readFileSync(path, 'utf8');
    await expect(
      updateAgentRegistry(loader, 1, (current) => ({ ...current })),
    ).rejects.toBeInstanceOf(AgentRegistryConflictError);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('rejects a registry edited after its signature was read and keeps the edit', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);
    const path = join(home, 'config', 'agent-registry.json');
    let concurrent = '';

    // `mutate` runs after updateAgentRegistry read the source signature and
    // before it saves, so an edit here is a concurrent writer winning the race.
    await expect(
      updateAgentRegistry(loader, 0, (current) => {
        concurrent = JSON.stringify({ ...current, revision: 7 }, null, 2);
        // The signature is size and file times, and this edit keeps the size.
        waitForNextFileTime(path, join(home, 'clock-probe'));
        writeFileSync(path, concurrent);
        return current;
      }),
    ).rejects.toBeInstanceOf(AgentRegistryConflictError);
    expect(readFileSync(path, 'utf8')).toBe(concurrent);
  });

  it('rejects a config-parent path swap immediately before registry rename', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);
    const configPath = join(home, 'config');
    const movedConfigPath = `${configPath}-moved`;
    lockHooks.afterRegistryLock = () => {
      renameSync(configPath, movedConfigPath);
      mkdirSync(configPath);
    };
    await expect(
      updateAgentRegistry(loader, 0, (current) => current),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });
    expect(lockHooks.afterRegistryLock).toBeUndefined();
    expect(
      readFileSync(join(movedConfigPath, 'agent-registry.json'), 'utf8'),
    ).toContain('"revision": 0');
    expect(() =>
      readFileSync(join(configPath, 'agent-registry.json'), 'utf8'),
    ).toThrow();
  });

  it('keeps the v1 registry shape ready for a hyphenated plugin engine default', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);

    const updated = await updateAgentRegistry(loader, 0, (current) => ({
      ...current,
      engineConnections: [{ id: engineConnectionId('plugin-engine') }],
      defaultAgents: [
        ...current.defaultAgents,
        {
          id: agentId('plugin-engine'),
          kind: 'engine-connection' as const,
          engineConnectionId: engineConnectionId('plugin-engine'),
        },
      ],
    }));

    expect(updated).toMatchObject({
      revision: 1,
      engineConnections: [{ id: 'plugin-engine' }],
      defaultAgents: expect.arrayContaining([
        {
          id: 'plugin-engine',
          kind: 'engine-connection',
          engineConnectionId: 'plugin-engine',
        },
      ]),
    });
  });

  it('rejects an engine connection without its same-ID default Agent', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);

    await expect(
      updateAgentRegistry(loader, 0, (current) => ({
        ...current,
        engineConnections: [{ id: engineConnectionId('plugin-engine') }],
      })),
    ).rejects.toThrow(
      'Every engine connection must own exactly one default Agent',
    );
  });

  it('rejects station as an engine connection ID', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);

    await expect(
      updateAgentRegistry(loader, 0, (current) => ({
        ...current,
        engineConnections: [{ id: engineConnectionId('station') }],
      })),
    ).rejects.toBeInstanceOf(ReservedStationIdentityError);
  });

  it('rejects a partial registry read without rewriting it', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);
    const path = join(home, 'config', 'agent-registry.json');
    writeFileSync(path, '{"version":1,"revision":', 'utf8');
    const before = readFileSync(path, 'utf8');
    await expect(loadOrCreateAgentRegistry(loader)).rejects.toThrow(
      SyntaxError,
    );
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('fails closed when a registry is swapped to a symlink before a fallback open', async () => {
    const home = createHome();
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loadOrCreateAgentRegistry(loader);
    const path = join(home, 'config', 'agent-registry.json');
    const moved = `${path}.moved`;
    const external = join(home, '..', `${Date.now()}-fallback-registry.json`);
    homes.push(external);
    writeFileSync(
      external,
      JSON.stringify({
        version: 2,
        revision: 99,
        engineConnections: [],
        defaultAgents: [{ id: 'station', kind: 'station' }],
      }),
      'utf8',
    );

    await expect(
      loadOrCreateAgentRegistry(loader, {
        registryOpenFlags: constants.O_RDONLY,
        beforeRegistryOpen: () => {
          renameSync(path, moved);
          symlinkSync(external, path);
        },
      }),
    ).rejects.toMatchObject({ code: 'STATION_HOME_RESET_REQUIRED' });
    expect(readFileSync(external, 'utf8')).toContain('"revision":99');
  });
});

describe('agent identity mutation lock (#2646 review MEDIUM)', () => {
  it('acquires asynchronously: a contender waits without starving the event loop and takes a clean handoff', async () => {
    const home = createHome();
    // Every in-process acquirer of this lock file is async now — a sync
    // acquirer queued behind an async holder would Atomics.wait-spin the
    // event loop, which also blocks the holder's release from ever running
    // (deterministic full-timeout freeze). This pins the fixed behavior:
    // the contender's wait keeps timers firing and the handoff completes.
    const releaseHolder = await acquireAgentIdentityMutationLockAtHome(home);
    let ticks = 0;
    let observedProgress!: () => void;
    const progress = new Promise<void>((resolve) => {
      observedProgress = resolve;
    });
    const ticker = setInterval(() => {
      ticks += 1;
      if (ticks === 4) observedProgress();
    }, 10);
    try {
      const contention = acquireAgentIdentityMutationLockAtHome(home);
      // Release only after timers have progressed while the lock is held.
      await progress;
      await releaseHolder();
      const releaseContender = await contention;
      expect(ticks).toBeGreaterThanOrEqual(4);
      await releaseContender();
    } finally {
      clearInterval(ticker);
    }
  });
});
