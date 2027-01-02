import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { bindOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { registerPluginInstallRoutes } from '../../../routes/plugins/plugin-install-routes.js';
import { registerPluginLifecycleRoutes } from '../../../routes/plugins/plugin-lifecycle-routes.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventStore } from '../../orchestration/event-store.js';
import { AgentPluginLoader } from '../agent-plugin-loader.js';
import { createPackageMcpAdmissionJournal } from '../package-mcp-admission.js';
import { resolvePluginMaterialization } from '../plugin-incarnation.js';
import { derivePluginConsentBasis } from '../plugin-install-consent.js';
import {
  installPluginFromSource,
  previewInstalledPluginRecovery,
  recoverInstalledPlugin,
  uninstallInstalledPlugin,
} from '../plugin-install-transaction.js';
import {
  localPluginDataScopes,
  localPluginInstallationState,
  localPluginMaterializations,
} from '../plugin-installation-local.js';
import {
  type PluginInstallationHost,
  PluginInstallationService,
} from '../plugin-installation-service.js';
import { readPluginManifestFile } from '../plugin-manifest-loader.js';
import { readPluginGrantRevision } from '../plugin-permissions.js';
import {
  observePluginRetirementOwner,
  type PluginRetirementOwnerState,
} from '../plugin-retirement-owner.js';

// A Station that dies while removing or updating a plugin leaves it fenced.
// Another Station must be able to finish the job, must not start the plugin on
// the way, and must never act on a change that is still running.

const tempDir = trackTempDirs();
const NAME = 'interrupted-fixture';
const children: ChildProcess[] = [];
const stores: EventStore[] = [];
const databases: DatabaseSync[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  for (const store of stores.splice(0)) store.close();
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
});
function start(file: string, args: string[], ipc = false) {
  const child = spawn(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      fileURLToPath(new URL(`./fixtures/${file}`, import.meta.url)),
      ...args,
    ],
    {
      windowsHide: true,
      stdio: ipc
        ? ['ignore', 'ignore', 'pipe', 'ipc']
        : ['ignore', 'ignore', 'pipe'],
    },
  );
  children.push(child);
  return child;
}

/** `null` installs it and interrupts nothing. */
async function interrupted(change: 'removal' | 'update' | null) {
  const home = tempDir('station-interrupted-change-');
  const source = join(home, 'source');
  mkdirSync(join(home, 'plugins'));
  mkdirSync(join(source, 'agents', 'interrupted-agent'), { recursive: true });
  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: NAME,
      version: '1.0.0',
      extensions: {
        'io.kontourai.station': {
          schemaVersion: '1.0',
          permissions: ['agents.invoke'],
          agents: [
            {
              slug: 'interrupted-agent',
              source: './agents/interrupted-agent/agent.json',
            },
          ],
        },
      },
    }),
  );
  writeFileSync(
    join(source, 'agents', 'interrupted-agent', 'agent.json'),
    JSON.stringify({ name: 'Interrupted Agent', prompt: 'Fixture' }),
  );
  if (change) {
    const child = start('plugin-interrupted-change-process.ts', [
      home,
      source,
      change,
    ]);
    let stderr = '';
    child.stderr!.on('data', (chunk) => {
      stderr += chunk;
    });
    const [code, signal] = await once(child, 'exit');
    // Windows ends the process as well, but names no signal.
    if (process.platform === 'win32') expect(code, stderr).not.toBe(0);
    else expect(signal, stderr).toBe('SIGKILL');
    expect(readFileSync(join(home, 'interrupted'), 'utf8')).toBe(change);
  }

  const store = new EventStore(join(home, 'events.sqlite'));
  stores.push(store);
  const journal = store.createPackageMcpAdmissionJournal();
  const deps = {
    projectHomeDir: home,
    pluginsDir: join(home, 'plugins'),
    agentsDir: join(home, 'agents'),
    packageMcpJournal: journal,
    buildPlugin: vi.fn(),
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as any,
  };
  const selected = () => {
    const current = journal.currentInstallation(NAME);
    if (current.state !== 'observed') throw new Error('No selection');
    return current.installation;
  };
  const running = () => ({
    admitted: journal.admissionOpen(selected()),
    loaded: new AgentPluginLoader({
      projectHomeDir: home,
      journal: () => journal,
    }).listInstalled().length,
  });
  const recover = async (overrides: object = {}) => {
    const review = await previewInstalledPluginRecovery(NAME, deps);
    return recoverInstalledPlugin(
      NAME,
      { ...deps, ...overrides },
      {
        recoveryRevision: review.recoveryRevision,
        consent: {
          kind: 'operator-decision',
          contentDigest: review.contentDigest,
          permissions: review.permissions.required,
          grantRevision: review.grantRevision,
          dependencies: [],
        },
      },
    );
  };
  if (!change) await installAgain(home, deps);
  const data = resolvePluginMaterialization(
    deps.pluginsDir,
    NAME,
    selected().materialization!,
  ).dataRoot!;
  writeFileSync(join(data, 'state.txt'), 'kept');
  return { home, journal, deps, selected, running, recover, data };
}
const OFF = { admitted: false, loaded: 0 };
/** A removal keeps the folder, which says whose chats are in it. */
const agentDefinition = (home: string) =>
  join(home, 'agents', 'interrupted-agent', 'agent.json');
/** The source it was installed from, installed again by a person. */
async function installAgain(home: string, deps: any) {
  const source = join(home, 'source');
  const manifest = await readPluginManifestFile(join(source, 'plugin.json'));
  const basis = derivePluginConsentBasis(source, manifest)!;
  return installPluginFromSource(source, [], deps, {
    consent: {
      kind: 'operator-decision',
      permissions: basis.required,
      contentDigest: basis.contentDigest,
      dependencies: basis.dependencies,
      grantRevision: readPluginGrantRevision(home, NAME),
    },
  });
}

describe.each(['removal', 'update'] as const)(
  'a %s its Station did not finish',
  { timeout: 60_000 },
  (change) => {
    test('is reported as unfinished and stays off', async () => {
      const f = await interrupted(change);
      expect(f.journal.retirementInterrupted(f.selected())).toBe(true);
      expect(f.running()).toEqual(OFF);
      const app = new Hono();
      bindOperatorPrincipal(app);
      registerPluginInstallRoutes(app, {
        ...f.deps,
        projectVisiblePlugins: () => (installed) => installed,
      });
      const body = (await (await app.request('/')).json()) as any;
      expect(
        body.plugins.find((plugin: any) => plugin.name === NAME),
      ).toMatchObject({
        installationReadiness: { state: 'unavailable' },
        changeInterrupted: true,
        hasBundle: false,
      });
      expect(f.running()).toEqual(OFF);
    });

    test('can be finished as a removal, and a failed attempt leaves it off', async () => {
      const f = await interrupted(change);
      await expect(
        uninstallInstalledPlugin(NAME, {
          ...f.deps,
          removeEngineConnections: async () => {
            throw new Error('engine cleanup failed');
          },
        }),
      ).rejects.toThrow(
        'The removal is still unfinished and the plugin stays off: engine cleanup failed',
      );
      expect(f.running()).toEqual(OFF);
      expect(f.journal.retirementInterrupted(f.selected())).toBe(true);
      await expect(
        uninstallInstalledPlugin(NAME, f.deps),
      ).resolves.toMatchObject({ success: true });
      expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
      expect(existsSync(join(f.home, 'plugins', NAME))).toBe(false);
      expect(existsSync(agentDefinition(f.home))).toBe(false);
      expect(readFileSync(join(f.data, 'state.txt'), 'utf8')).toBe('kept');
    });

    test('can be reinstalled from its retained code, and a failed attempt leaves it off', async () => {
      const f = await interrupted(change);
      await expect(
        f.recover({
          reconcileEngineConnections: async () => {
            throw new Error('activation failed');
          },
        }),
      ).rejects.toThrow();
      expect(f.running()).toEqual(OFF);
      await expect(f.recover()).resolves.toMatchObject({ success: true });
      expect(f.running()).toEqual({ admitted: true, loaded: 1 });
      expect(existsSync(agentDefinition(f.home))).toBe(true);
      expect(readFileSync(join(f.data, 'state.txt'), 'utf8')).toBe('kept');
    });

    // Root ignores the folder's mode, and Windows has no equivalent.
    test.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
      'stays off when the plugins folder refuses either way out',
      async () => {
        const f = await interrupted(change);
        chmodSync(f.deps.pluginsDir, 0o500);
        try {
          await expect(uninstallInstalledPlugin(NAME, f.deps)).rejects.toThrow(
            /still unfinished and the plugin stays off\. Check the permissions/,
          );
          await expect(f.recover()).rejects.toThrow();
        } finally {
          chmodSync(f.deps.pluginsDir, 0o700);
        }
        expect(f.running()).toEqual(OFF);
        expect(f.journal.retirementInterrupted(f.selected())).toBe(true);
        await uninstallInstalledPlugin(NAME, f.deps);
        expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
      },
    );
  },
);

// People delete folders when nothing else helps. The files are gone then, but
// Station's own record still names the plugin, and must not leave it stuck.
describe.each([
  ['its own folder', (plugins: string) => [join(plugins, NAME)], false],
  [
    'everything in the plugins folder',
    (plugins: string) =>
      readdirSync(plugins).map((name) => join(plugins, name)),
    true,
  ],
  ['the plugins folder', (plugins: string) => [plugins], true],
] as const)(
  'after an unfinished removal a person deleted %s',
  { timeout: 60_000 },
  (_, paths, gone) => {
    async function deleted() {
      const f = await interrupted('removal');
      for (const path of paths(f.deps.pluginsDir))
        rmSync(path, { recursive: true, force: true });
      const app = new Hono();
      bindOperatorPrincipal(app);
      registerPluginInstallRoutes(app, {
        ...f.deps,
        projectVisiblePlugins: () => (installed) => installed,
      });
      const row = async () =>
        ((await (await app.request('/')).json()) as any).plugins.find(
          (plugin: any) => plugin.name === NAME,
        );
      return { ...f, row };
    }

    test('the list says what happened, and it can be removed', async () => {
      const f = await deleted();
      expect(await f.row()).toMatchObject(
        gone
          ? {
              rejection: {
                code: 'manifest-missing',
                reason:
                  'This plugin’s files are missing from Station’s data folder.',
                recovery: { kind: 'reinstall-plugin' },
              },
            }
          : { changeInterrupted: true },
      );
      await expect(
        uninstallInstalledPlugin(NAME, f.deps),
      ).resolves.toMatchObject({ success: true });
      expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
      expect(await f.row()).toBeUndefined();
      expect(existsSync(agentDefinition(f.home))).toBe(false);
    });

    test('it can be installed again, also after an attempt that failed', async () => {
      const f = await deleted();
      await expect(
        installAgain(f.home, {
          ...f.deps,
          reconcileEngineConnections: async () => {
            throw new Error('activation failed');
          },
        }),
      ).rejects.toThrow();
      expect(f.running().loaded).toBe(0);
      await installAgain(f.home, f.deps);
      expect(f.running()).toEqual({ admitted: true, loaded: 1 });
      expect(await f.row()).toMatchObject({
        installationReadiness: { state: 'ready' },
      });
      expect(existsSync(agentDefinition(f.home))).toBe(true);
    });
  },
);

// One cause can make both the change and its undo fail. The plugin was not
// changed then, and has to stay usable.
test.each(['ENOSPC', 'EACCES'])(
  'a removal Station cannot write (%s) leaves the plugin running, and works later',
  { timeout: 60_000 },
  async (code) => {
    const f = await interrupted(null);
    const refuse = async () => {
      throw Object.assign(new Error(`${code}: write refused`), { code });
    };
    const full: PluginInstallationHost = {
      reconcile: async () => ({ status: 'applied', pending: [] }),
      service: async () =>
        new PluginInstallationService(
          localPluginInstallationState(f.journal),
          { ...localPluginMaterializations(f.deps.pluginsDir), select: refuse },
          localPluginDataScopes(f.deps.pluginsDir),
        ),
    };
    await expect(
      uninstallInstalledPlugin(NAME, { ...f.deps, installationHost: full }),
    ).rejects.toThrow(/Check the permissions and free space/);
    expect(f.running()).toEqual({ admitted: true, loaded: 1 });
    await expect(uninstallInstalledPlugin(NAME, f.deps)).resolves.toMatchObject(
      { success: true },
    );
    expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
  },
);

// A newer Station can tighten what it accepts, and a file can be damaged. The
// plugin then does not run, and it must not be stuck either.
describe.each([
  ['damaged', '{ "name": "interrupted-fixture", "version": '],
  [
    'refused, and naming what is not its own',
    JSON.stringify({
      name: '../../outside',
      version: 7,
      agents: [{ slug: 'someone-elses', source: './x.json' }],
    }),
  ],
])(
  'an installed plugin whose plugin.json is %s',
  { timeout: 60_000 },
  (_, bytes) => {
    async function refused() {
      const f = await interrupted('removal');
      await f.recover();
      expect(f.running()).toEqual({ admitted: true, loaded: 1 });
      const other = join(f.home, 'agents', 'someone-elses');
      mkdirSync(other, { recursive: true });
      writeFileSync(
        join(other, '.station-plugin-owner.json'),
        JSON.stringify({ plugin: 'another-plugin' }),
      );
      const root = resolvePluginMaterialization(
        f.deps.pluginsDir,
        NAME,
        f.selected().materialization!,
      ).packageRoot;
      chmodSync(join(root, 'plugin.json'), 0o600);
      writeFileSync(join(root, 'plugin.json'), bytes);
      expect(f.running().loaded).toBe(0);
      return { ...f, other };
    }

    test('is removed from Station’s own records, touching nothing else', async () => {
      const f = await refused();
      await expect(
        uninstallInstalledPlugin(NAME, f.deps),
      ).resolves.toMatchObject({ success: true });
      expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
      expect(existsSync(agentDefinition(f.home))).toBe(false);
      expect(existsSync(f.other)).toBe(true);
      expect(readFileSync(join(f.data, 'state.txt'), 'utf8')).toBe('kept');
    });

    test('a removal that fails partway never runs it, and can be repeated', async () => {
      const f = await refused();
      await expect(
        uninstallInstalledPlugin(NAME, {
          ...f.deps,
          removeEngineConnections: async () => {
            throw new Error('engine cleanup failed');
          },
        }),
      ).rejects.toThrow('the plugin stays off: engine cleanup failed');
      expect(f.running().loaded).toBe(0);
      await uninstallInstalledPlugin(NAME, f.deps);
      expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
    });

    test('is replaced by installing it again, with its data', async () => {
      const f = await refused();
      await installAgain(f.home, f.deps);
      expect(f.running()).toEqual({ admitted: true, loaded: 1 });
      expect(existsSync(agentDefinition(f.home))).toBe(true);
      expect(existsSync(f.other)).toBe(true);
      expect(readFileSync(join(f.data, 'state.txt'), 'utf8')).toBe('kept');
    });
  },
);

/** The same home, on a host that cannot prove what became of the process. */
async function unproven(owner: { state: PluginRetirementOwnerState }) {
  const f = await interrupted('removal');
  const database = new DatabaseSync(join(f.home, 'events.sqlite'));
  databases.push(database);
  const journal = createPackageMcpAdmissionJournal(
    database,
    { id: randomUUID(), pid: 999_999, birth: 'now', identityKind: 'exact' },
    undefined,
    undefined,
    () => owner.state,
  );
  const deps = { ...f.deps, packageMcpJournal: journal };
  const app = new Hono();
  bindOperatorPrincipal(app);
  const visible = {
    projectVisiblePlugins: () => (installed: any) => installed,
  };
  registerPluginLifecycleRoutes(app, {
    ...deps,
    visibility: {
      resolvePrincipal: () => ({
        id: LOCAL_OPERATOR_PRINCIPAL_ID,
        kind: 'human' as const,
        display: 'Operator',
      }),
    } as any,
  });
  registerPluginInstallRoutes(app, { ...deps, ...visible });
  const row = async () =>
    ((await (await app.request('/')).json()) as any).plugins.find(
      (plugin: any) => plugin.name === NAME,
    );
  const confirm = (change: string) =>
    app.request(`/${NAME}/confirm-interrupted-change`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ change }),
    });
  const off = () => !journal.admissionOpen(f.selected());
  return { ...f, journal, deps, row, confirm, off };
}

describe('a change Station cannot prove was abandoned', {
  timeout: 60_000,
}, () => {
  test('waits for a person, stays off when they confirm, and can then be finished', async () => {
    const f = await unproven({ state: 'unproven' });
    const row = await f.row();
    expect(row).toMatchObject({
      installationReadiness: { state: 'unavailable' },
      changeUnconfirmed: expect.any(String),
    });
    expect(row.changeInterrupted).toBeUndefined();
    // Nothing takes it over unasked, and nothing is touched on the way.
    await expect(uninstallInstalledPlugin(NAME, f.deps)).rejects.toThrow(
      /can’t tell whether another Station is still working on this plugin/,
    );
    await expect(previewInstalledPluginRecovery(NAME, f.deps)).rejects.toThrow(
      /can’t tell whether another Station/,
    );
    expect(await f.row()).toMatchObject({
      changeUnconfirmed: row.changeUnconfirmed,
    });

    expect((await f.confirm(randomUUID())).status).toBe(409);
    expect(await f.row()).toMatchObject({
      changeUnconfirmed: row.changeUnconfirmed,
    });
    expect((await f.confirm(row.changeUnconfirmed)).status).toBe(200);
    expect(await f.row()).toMatchObject({
      installationReadiness: { state: 'unavailable' },
      changeInterrupted: true,
    });
    expect(f.off()).toBe(true);
    await expect(uninstallInstalledPlugin(NAME, f.deps)).resolves.toMatchObject(
      {
        success: true,
      },
    );
    expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
  });

  test('refuses the confirmation while a process that may own it is running, and names it', async () => {
    const owner: { state: PluginRetirementOwnerState } = {
      state: 'possibly-running',
    };
    const f = await unproven(owner);
    const { changeUnconfirmed } = await f.row();
    const refused = await f.confirm(changeUnconfirmed);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as any).error).toMatch(
      /^Process \d+ is still running and may be working on this plugin\./,
    );
    expect(await f.row()).toMatchObject({ changeUnconfirmed });
    expect(f.off()).toBe(true);
    owner.state = 'running';
    // Known to be running: no question to ask, and still no way past it.
    expect((await f.row()).changeUnconfirmed).toBeUndefined();
    expect((await f.confirm(changeUnconfirmed)).status).toBe(409);
    await expect(uninstallInstalledPlugin(NAME, f.deps)).rejects.toThrow(
      /Another Station is still removing or updating this plugin/,
    );
  });
});

async function peer(path: string) {
  const child = start('package-mcp-journal-process.ts', [path], true);
  await once(child, 'message');
  let id = 0;
  return {
    child,
    request: async (message: object): Promise<any> => {
      const sent = ++id;
      child.send({ ...message, id: sent });
      for (;;) {
        const [reply] = (await once(child, 'message')) as [any];
        if (reply.id === sent) return reply.result ?? reply;
      }
    },
  };
}

test('two Stations on one home: a change still running elsewhere is never taken over, one that ended is, and possible work stays on record', {
  timeout: 60_000,
}, async () => {
  const path = join(tempDir('station-interrupted-peers-'), 'events.sqlite');
  const other = await peer(path);
  const { installation } = await other.request({
    operation: 'record',
    input: {
      pluginId: NAME,
      contentDigest: `sha256:${'a'.repeat(64)}`,
      previous: null,
    },
  });
  const claim = await other.request({ operation: 'reserve', installation });
  await other.request({ operation: 'effect', handle: claim.handle });
  expect(
    (await other.request({ operation: 'retire', installation })).state,
  ).toBe('fenced');

  const store = new EventStore(path);
  stores.push(store);
  const journal = store.createPackageMcpAdmissionJournal();
  expect(journal.retirementInterrupted(installation)).toBe(false);
  expect(journal.requestRetirement(installation)).toEqual({ state: 'blocked' });

  const exited = once(other.child, 'exit');
  other.child.kill('SIGKILL');
  await exited;
  expect(journal.retirementInterrupted(installation)).toBe(true);
  expect(journal.admissionOpen(installation)).toBe(false);
  expect(journal.reserve(installation, 'managed').state).toBe('blocked');

  const taken = journal.requestRetirement(installation);
  if (taken.state !== 'fenced') throw new Error('Not taken over');
  // This Station is alive, so a third one may not take it over in turn.
  const third = await peer(path);
  expect(await third.request({ operation: 'retire', installation })).toEqual({
    state: 'blocked',
  });
  expect(taken.retirement.cancel()).toEqual({ state: 'applied' });
  expect(journal.admissionOpen(installation)).toBe(false);
  expect(journal.retirementInterrupted(installation)).toBe(true);

  const again = journal.requestRetirement(installation);
  if (again.state !== 'fenced') throw new Error('Not taken over again');
  expect(again.retirement.withdraw()).toEqual({ state: 'applied' });
  expect(journal.history(NAME)).toMatchObject({
    state: 'observed',
    generations: [{ selected: false, possibleEffects: 1 }],
  });
});

describe('what is known of the process that set the mark', () => {
  const BOOT = '11111111-2222-3333-4444-555555555555';
  const mac = 'Wed Dec 23 01:00:00 2026';
  const windows = '2026-12-23T01:00:00.0000000Z';
  const linux = (boot: string) => `linux:${boot}:4321`;
  const here = { machine: 'a'.repeat(64) };
  const elsewhere = { machine: 'b'.repeat(64) };
  const container = { ...here, processes: 'pid:[1]' };
  const dead = { state: 'dead' as const };
  const exact = (start: string) => ({
    state: 'exact' as const,
    identity: { pid: 4321, start },
  });
  test.each([
    ['this computer wrote it, its id is free', mac, here, dead, 'ended'],
    [
      'this computer wrote it, its id belongs to a later process',
      mac,
      here,
      exact('Wed Dec 23 02:00:00 2026'),
      'ended',
    ],
    ['Windows: its id is free', windows, here, dead, 'ended'],
    [
      'Windows: its id belongs to a later process',
      windows,
      here,
      exact('2026-12-23T02:00:00.0000000Z'),
      'ended',
    ],
    ['it is still running', mac, here, exact(mac), 'running'],
    ['it runs, and nothing says where', mac, null, exact(mac), 'running'],
    ['another computer wrote it', mac, elsewhere, dead, 'unproven'],
    ['another Windows computer wrote it', windows, elsewhere, dead, 'unproven'],
    [
      'another computer wrote it, and its id is used here',
      mac,
      elsewhere,
      exact('Wed Dec 23 02:00:00 2026'),
      'unproven',
    ],
    ['an older Station wrote it', mac, null, dead, 'unproven'],
    ['its start time is cut off', windows.slice(0, 16), here, dead, 'unproven'],
    [
      'a process has its id and hides its start time',
      mac,
      here,
      { state: 'unavailable' as const },
      'possibly-running',
    ],
    [
      'a process has its id and an unfamiliar start time',
      mac,
      here,
      exact(windows),
      'possibly-running',
    ],
    [
      'Linux: another container of this computer wrote it',
      linux(BOOT),
      { ...here, processes: 'pid:[2]' },
      dead,
      'unproven',
    ],
    [
      'Linux: another container wrote it before this boot',
      linux('99999999-2222-3333-4444-555555555555'),
      { ...here, processes: 'pid:[2]' },
      dead,
      'ended',
    ],
    ['Linux: this container wrote it', linux(BOOT), container, dead, 'ended'],
  ] as const)('%s', (_case, birth, host, process, state) => {
    expect(
      observePluginRetirementOwner({ pid: 4321, birth }, host, {
        probe: () => process,
        here: () => (birth.startsWith('linux:') ? container : here),
        linuxBoot: () => BOOT,
      }),
    ).toBe(state);
  });
  test('a computer that cannot name itself proves nothing', () => {
    expect(
      observePluginRetirementOwner({ pid: 4321, birth: mac }, here, {
        probe: () => dead,
        here: () => null,
      }),
    ).toBe('unproven');
  });
});
