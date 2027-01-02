import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { bindOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { registerPluginInstallRoutes } from '../../../routes/plugins/plugin-install-routes.js';
import { registerPluginLifecycleRoutes } from '../../../routes/plugins/plugin-lifecycle-routes.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventStore } from '../../orchestration/event-store.js';
import {
  completePluginFolder,
  leavePluginFolderChange,
  openPluginFolderChange,
  replacePluginFolder,
} from '../plugin-folder-change.js';
import { resolvePluginMaterialization } from '../plugin-incarnation.js';
import { settleUnfinishedPluginChanges } from '../plugin-install-transaction.js';
import { grantPermissions } from '../plugin-permissions.js';

// What a person can do on the page of an app whose change was cut off, against
// every state such an app can be in. Each cell goes through the routes the
// page calls, on a data folder a real Station process was killed in.

const NAME = 'interrupted-fixture';
const makeTempDir = trackTempDirs({ lifetime: 'file' });
let root: string;
let home: string;
const stores: EventStore[] = [];

/** A killed process's data folder, kept aside: its links name `home`. */
const snapshot = (change: string) => join(root, `after-${change}`);
/** With the plugin's pointer as Station made it: a copied junction is not one. */
function copyHome(from: string, to: string) {
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  if (process.platform !== 'win32') return;
  const pointer = join('plugins', NAME);
  const target = readlinkSync(join(from, pointer));
  rmSync(join(to, pointer), { recursive: true, force: true });
  symlinkSync(target, join(to, pointer), 'junction');
}
beforeAll(async () => {
  root = realpathSync(makeTempDir('station-change-table-'));
  home = join(root, 'home');
  for (const change of ['removal', 'update']) {
    const source = join(home, 'source');
    mkdirSync(join(home, 'plugins'), { recursive: true });
    mkdirSync(join(source, 'agents', 'interrupted-agent'), {
      recursive: true,
    });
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
    const child = spawn(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(
          new URL(
            './fixtures/plugin-interrupted-change-process.ts',
            import.meta.url,
          ),
        ),
        home,
        source,
        change,
      ],
      { windowsHide: true, stdio: 'ignore' },
    );
    await once(child, 'exit');
    expect(readFileSync(join(home, 'interrupted'), 'utf8')).toBe(change);
    copyHome(home, snapshot(change));
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  rmSync(home, { recursive: true, force: true });
});

function changeManifest(change: (text: string) => string) {
  const store = new EventStore(join(home, 'events.sqlite'));
  const current = store
    .createPackageMcpAdmissionJournal()
    .currentInstallation(NAME);
  store.close();
  if (current.state !== 'observed') throw new Error('No selection');
  const file = join(
    resolvePluginMaterialization(
      join(home, 'plugins'),
      NAME,
      current.installation.materialization!,
    ).packageRoot,
    'plugin.json',
  );
  chmodSync(file, 0o600);
  writeFileSync(file, change(readFileSync(file, 'utf8')));
}

const FILES = {
  'files intact': () => {},
  'its folder deleted': () =>
    rmSync(join(home, 'plugins', NAME), { recursive: true, force: true }),
  'plugins folder emptied': () => {
    for (const name of readdirSync(join(home, 'plugins')))
      rmSync(join(home, 'plugins', name), { recursive: true, force: true });
  },
  'plugins folder deleted': () =>
    rmSync(join(home, 'plugins'), { recursive: true, force: true }),
  'manifest damaged': () =>
    changeManifest(() => '{ "name": "interrupted-fixture", "version": '),
  // Valid, and leaving out the Agent that Station's own record names.
  'manifest altered': () =>
    changeManifest((text) => {
      const manifest = JSON.parse(text);
      delete manifest.extensions['io.kontourai.station'].agents;
      return JSON.stringify(manifest);
    }),
} as const;

const inDatabase = (sql: string, ...values: string[]) => {
  const database = new DatabaseSync(join(home, 'events.sqlite'));
  database.prepare(sql).run(...values);
  database.close();
};
const OWNERS = {
  // This computer wrote the mark, and the process is gone.
  ended: { asks: false, apply: () => {} },
  // Somebody else's computer wrote it: its processes are not visible here.
  'from another computer': {
    asks: true,
    apply: () =>
      inDatabase(
        'UPDATE package_plugin_change_hosts SET host_json = ?',
        JSON.stringify({ machine: 'f'.repeat(64) }),
      ),
  },
  // A Station from before this table: the mark says nothing about where.
  'of an older Station': {
    asks: true,
    apply: () => inDatabase('DROP TABLE package_plugin_change_hosts'),
  },
} as const;

type State = {
  change: 'removal' | 'update';
  files: keyof typeof FILES;
  owner: keyof typeof OWNERS;
};
const STATES: State[] = (['removal', 'update'] as const).flatMap((change) =>
  (Object.keys(FILES) as State['files'][]).flatMap((files) =>
    (Object.keys(OWNERS) as State['owner'][]).map((owner) => ({
      change,
      files,
      owner,
    })),
  ),
);

/** The page's own view of Station: rows, facts beside them, and its calls. */
function station(overrides: object = {}, beforeAnswer = () => {}) {
  const store = new EventStore(join(home, 'events.sqlite'));
  stores.push(store);
  const journal = store.createPackageMcpAdmissionJournal();
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  } as any;
  const deps = {
    projectHomeDir: home,
    pluginsDir: join(home, 'plugins'),
    agentsDir: join(home, 'agents'),
    packageMcpJournal: journal,
    buildPlugin: async () => {},
    logger,
    ...overrides,
  };
  const app = new Hono();
  bindOperatorPrincipal(app);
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
  registerPluginInstallRoutes(app, {
    ...deps,
    projectVisiblePlugins: () => (installed) => {
      beforeAnswer();
      return installed;
    },
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const page = async () => {
    const { status, body } = await call('GET', '/');
    expect(status, JSON.stringify(body)).toBe(200);
    return {
      row: body.plugins.find((plugin: any) => plugin.name === NAME),
      // Absent once no app is left that has any.
      facts: body.decisionFacts?.[NAME],
    };
  };
  const remove = async (revision?: string) =>
    call(
      'DELETE',
      `/${NAME}?revision=${revision ?? (await page()).facts.removal}`,
    );
  /** From the code Station kept, or from its source once that is unusable. */
  const installAgain = async () => {
    if ((await page()).row?.changeInterrupted) {
      const { status, body } = await call('GET', `/${NAME}/recovery-preview`);
      if (status !== 200) return { status, body };
      return call('POST', `/${NAME}/recover`, {
        recoveryRevision: body.recoveryRevision,
        consent: {
          contentDigest: body.contentDigest,
          grantRevision: body.grantRevision,
          permissions: body.permissions.required,
          dependencies: [],
        },
      });
    }
    const source = join(home, 'source');
    const { body } = await call('POST', '/preview', { source });
    // An Agent of its own is no conflict: skipping it would drop it.
    expect(body.conflicts, JSON.stringify(body)).toEqual([]);
    return call('POST', '/install', {
      source,
      consent: {
        permissions: body.permissions.required,
        contentDigest: body.contentDigest,
        grantRevision: body.grantRevision,
        dependencies: [],
      },
    });
  };
  return { journal, call, page, remove, installAgain };
}

const agent = () => join(home, 'agents', 'interrupted-agent', 'agent.json');
function enter(state: State) {
  copyHome(snapshot(state.change), home);
  FILES[state.files]();
  OWNERS[state.owner].apply();
  return station();
}
const usable = (state: State) =>
  state.files === 'files intact' || state.files === 'its folder deleted';

describe.each(STATES)(
  '$change cut off, $files, mark $owner',
  { timeout: 60_000 },
  (state) => {
    const { asks } = OWNERS[state.owner];
    /** What the page shows first, and that nothing else works before it. */
    async function reach(f: ReturnType<typeof station>) {
      const { row, facts } = await f.page();
      if (usable(state))
        expect(row).toMatchObject({
          installationReadiness: { state: 'unavailable' },
          ...(asks
            ? { changeUnconfirmed: facts.changeUnconfirmed }
            : { changeInterrupted: true }),
        });
      else expect(row).toMatchObject({ status: 'rejected' });
      if (state.files === 'manifest altered')
        expect(row.rejection.reason).toMatch(
          /not the ones that were installed/,
        );
      if (!asks) {
        expect(facts.changeUnconfirmed).toBeUndefined();
        return;
      }
      expect(facts.changeUnconfirmed).toEqual(expect.any(String));
      const refused = await f.remove();
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.body.error).toMatch(/can’t tell whether another Station/);
      expect(
        await f.call('POST', `/${NAME}/confirm-interrupted-change`, {
          change: facts.changeUnconfirmed,
        }),
      ).toMatchObject({ status: 200, body: { success: true } });
      expect((await f.page()).facts.changeUnconfirmed).toBeUndefined();
    }

    test('Finish removing', async () => {
      const f = enter(state);
      await reach(f);
      expect(await f.remove()).toMatchObject({
        status: 200,
        body: { success: true },
      });
      expect((await f.page()).row).toBeUndefined();
      expect(f.journal.currentInstallation(NAME).state).toBe('not-observed');
      expect(existsSync(agent())).toBe(false);
    });

    test('Install again', async () => {
      const f = enter(state);
      await reach(f);
      const installed = await f.installAgain();
      expect(installed.status, JSON.stringify(installed.body)).toBe(200);
      expect((await f.page()).row).toMatchObject({
        version: '1.0.0',
        installationReadiness: { state: 'ready' },
      });
      expect(existsSync(agent())).toBe(true);
    });
  },
);

test('a removal is refused once another window has installed the app again', async () => {
  const f = enter({
    change: 'removal',
    files: 'files intact',
    owner: 'ended',
  });
  const seen = (await f.page()).facts.removal;
  expect((await f.installAgain()).status).toBe(200);
  expect(await f.remove(seen)).toMatchObject({
    status: 409,
    body: { error: expect.stringMatching(/changed since you opened it/) },
  });
  expect((await f.page()).row).toMatchObject({
    installationReadiness: { state: 'ready' },
  });
  expect(existsSync(agent())).toBe(true);
});

// Station can be cut off again while it helps, after any single step.
test.each([
  ['nothing but the storage folders', ['.generations', '.data']],
  ['the place without its data', ['.data']],
  ['the data without the place', ['.generations']],
] as const)('making the empty place works again after %s', async (_, lost) => {
  const f = enter({
    change: 'removal',
    files: 'files intact',
    owner: 'ended',
  });
  const plugins = join(home, 'plugins');
  for (const name of [NAME, ...lost])
    rmSync(join(plugins, name), { recursive: true, force: true });
  const scope = readdirSync(plugins).includes('.generations')
    ? join(plugins, '.generations', `plugin-${NAME}`)
    : null;
  if (scope)
    for (const generation of readdirSync(scope))
      rmSync(join(scope, generation, 'data-scope'));
  expect(await f.remove()).toMatchObject({ status: 200 });
  expect((await f.page()).row).toBeUndefined();
});

test('the app is freed when Station ended after choosing the new version and before writing its Agents', async () => {
  for (const way of ['remove', 'install'] as const) {
    const f = enter({
      change: 'update',
      files: 'files intact',
      owner: 'ended',
    });
    // As that end leaves it: the Agents still name an installation before.
    const marker = join(
      home,
      'agents',
      'interrupted-agent',
      '.station-plugin-owner.json',
    );
    const before = JSON.parse(readFileSync(marker, 'utf8'));
    expect((await f.installAgain()).status).toBe(200);
    writeFileSync(marker, JSON.stringify(before));
    if (way === 'remove') expect((await f.remove()).status).toBe(200);
    else {
      const source = join(home, 'source');
      const { body } = await f.call('POST', '/preview', { source });
      const installed = await f.call('POST', '/install', {
        source,
        consent: {
          permissions: body.permissions.required,
          contentDigest: body.contentDigest,
          grantRevision: body.grantRevision,
          dependencies: [],
        },
      });
      expect(installed.status, JSON.stringify(installed.body)).toBe(200);
    }
    expect(existsSync(agent())).toBe(way === 'install');
    for (const store of stores.splice(0)) store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

// The same page and routes for an app in the old format, which has one folder.
describe.each(['damaged', 'missing', 'altered'] as const)(
  'an old-format app whose plugin.json is %s',
  { timeout: 60_000 },
  (manifest) => {
    const OLD = 'old-format';
    const folder = () => join(home, 'plugins', OLD);
    const source = () => join(home, 'source');
    const own = () => join(home, 'agents', 'old-agent', 'agent.json');
    function arrange() {
      const text = JSON.stringify({
        name: OLD,
        version: '1.0.0',
        agents: [{ slug: 'old-agent', source: 'agent.json' }],
      });
      for (const root of [source(), folder()]) {
        mkdirSync(join(root, 'agents', 'old-agent'), { recursive: true });
        writeFileSync(
          join(root, 'agents', 'old-agent', 'agent.json'),
          JSON.stringify({ name: 'Old', prompt: 'Fixture' }),
        );
        writeFileSync(join(root, 'plugin.json'), text);
      }
      writeFileSync(join(folder(), 'mine.txt'), 'the only copy');
      if (manifest === 'missing') rmSync(join(folder(), 'plugin.json'));
      else
        writeFileSync(
          join(folder(), 'plugin.json'),
          manifest === 'damaged'
            ? '{ damaged'
            : JSON.stringify({ name: OLD, version: '1.0.0' }),
        );
      mkdirSync(join(own(), '..'), { recursive: true });
      writeFileSync(own(), JSON.stringify({ name: 'Mine', prompt: 'Mine' }));
      writeFileSync(
        join(own(), '..', '.station-plugin-owner.json'),
        JSON.stringify({ plugin: OLD }),
      );
    }
    const install = async (f: ReturnType<typeof station>) => {
      const { body } = await f.call('POST', '/preview', { source: source() });
      return f.call('POST', '/install', {
        source: source(),
        consent: {
          permissions: body.permissions.required,
          contentDigest: body.contentDigest,
          grantRevision: body.grantRevision,
          dependencies: [],
        },
      });
    };

    test('Install again', async () => {
      arrange();
      const installed = await install(station());
      expect(installed.status, JSON.stringify(installed.body)).toBe(200);
      expect(existsSync(join(folder(), 'plugin.json'))).toBe(true);
      expect(existsSync(own())).toBe(true);
    });

    test('Remove', async () => {
      arrange();
      expect(await station().call('DELETE', `/${OLD}`)).toMatchObject({
        status: 200,
        body: { success: true },
      });
      expect(existsSync(folder())).toBe(false);
      expect(existsSync(own())).toBe(false);
    });

    test('a build that fails changes nothing', async () => {
      arrange();
      // The routes use Station's own builder, so the source really is broken.
      writeFileSync(
        join(source(), 'plugin.json'),
        JSON.stringify({
          name: OLD,
          version: '2.0.0',
          entrypoint: './src/index.tsx',
        }),
      );
      mkdirSync(join(source(), 'src'));
      writeFileSync(join(source(), 'src', 'index.tsx'), 'export const = ;');
      const refused = await install(station());
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.body.error).toMatch(/Build failed/);
      expect(readFileSync(join(folder(), 'mine.txt'), 'utf8')).toBe(
        'the only copy',
      );
      expect(JSON.parse(readFileSync(own(), 'utf8')).name).toBe('Mine');
    });
  },
);

test('the row and its removal come from one reading', async () => {
  const f = enter({
    change: 'removal',
    files: 'files intact',
    owner: 'ended',
  });
  expect((await f.installAgain()).status).toBe(200);
  // Another Station replaces the app after its row was read, before the answer.
  const other = station({}, () => {
    const current = f.journal.currentInstallation(NAME);
    if (current.state !== 'observed') throw new Error('No selection');
    const { contentDigest, materialization, dataScope, origin } =
      current.installation;
    const taken = f.journal.requestRetirement(current.installation);
    if (taken.state !== 'fenced') throw new Error('Not replaced');
    taken.retirement.replace({
      contentDigest,
      materialization: materialization!,
      dataScope: dataScope!,
      ...(origin ? { origin } : {}),
    });
  });
  const { row, facts } = await other.page();
  expect(row).toBeDefined();
  expect(await f.remove(facts.removal)).toMatchObject({ status: 409 });
  expect(f.journal.currentInstallation(NAME).state).toBe('observed');
});

test('a working app whose stored data is gone is not given an empty folder unasked', async () => {
  const f = enter({
    change: 'removal',
    files: 'files intact',
    owner: 'ended',
  });
  expect((await f.installAgain()).status).toBe(200);
  rmSync(join(home, 'plugins', '.data'), { recursive: true, force: true });
  const { row, facts } = await f.page();
  expect(row.rejection.reason).toMatch(
    /What this plugin had stored is missing/,
  );
  expect(facts.installBlocked).toBe(true);
  const refused = await f.installAgain();
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(refused.body.error).toMatch(/Put it back, or remove the plugin/);
  expect(existsSync(join(home, 'plugins', '.data', `plugin-${NAME}`))).toBe(
    false,
  );
  // The way out that is offered works, and then installing starts empty.
  expect((await f.remove()).status).toBe(200);
  expect((await f.installAgain()).status).toBe(200);
});

describe('an app in the old format whose change was cut off', () => {
  const plugins = () => join(home, 'plugins');
  const settle = () =>
    settleUnfinishedPluginChanges({
      agentsDir: join(home, 'agents'),
      pluginsDir: plugins(),
      projectHomeDir: home,
      logger: { warn: vi.fn(), error: vi.fn() } as any,
    });
  /** Station ended after version 2 was complete in version 1's place. */
  const manifest = (version: string) =>
    JSON.stringify({ name: NAME, version, permissions: ['network.fetch'] });
  async function cutOff() {
    mkdirSync(join(plugins(), NAME), { recursive: true });
    writeFileSync(join(plugins(), NAME, 'plugin.json'), manifest('1.0.0'));
    await grantPermissions(home, NAME, ['network.fetch']);
    const change = openPluginFolderChange(plugins(), NAME);
    mkdirSync(change.incoming);
    writeFileSync(join(change.incoming, 'plugin.json'), manifest('2.0.0'));
    replacePluginFolder(plugins(), change);
    completePluginFolder(change, 'aside');
    leavePluginFolderChange(change);
    return change;
  }

  test('the page names the earlier files with their size until the person deletes them', async () => {
    await cutOff();
    await settle();
    const f = station();
    const { row, facts } = await f.page();
    expect(row.version).toBe('2.0.0');
    // Asked again, and the page says why: the code is not the approved one.
    expect(row.permissions).toMatchObject({
      contentBinding: 'changed',
      withheld: ['network.fetch'],
    });
    expect(facts.filesPutAside).toEqual({
      folder: join(plugins(), '.kept', NAME),
      bytes: Buffer.byteLength(manifest('1.0.0')),
    });
    expect((await f.call('DELETE', `/${NAME}/files-put-aside`)).status).toBe(
      200,
    );
    const after = await f.page();
    expect(after.row.version).toBe('2.0.0');
    expect(after.facts?.filesPutAside).toBeUndefined();
  });

  test('one that cannot be settled says so, and Reload plugins tries again', async () => {
    await cutOff();
    // Its Agents cannot be written: a file lies where they belong.
    writeFileSync(join(home, 'agents'), 'in the way');
    await settle();
    const f = station();
    const { row } = await f.page();
    expect(row).toMatchObject({
      status: 'rejected',
      rejection: {
        recovery: { instruction: expect.stringContaining('Reload') },
      },
    });
    rmSync(join(home, 'agents'));
    await f.call('POST', '/reload');
    expect((await f.page()).row.version).toBe('2.0.0');
  });
});
