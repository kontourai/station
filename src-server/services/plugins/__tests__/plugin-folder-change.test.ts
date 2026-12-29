import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { bindOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { registerPluginLifecycleRoutes } from '../../../routes/plugins/plugin-lifecycle-routes.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventStore } from '../../orchestration/event-store.js';
import {
  deletePluginFilesPutAside,
  pluginFilesPutAside,
  unfinishedPluginFolderChanges,
} from '../plugin-folder-change.js';
import { derivePluginConsentBasis } from '../plugin-install-consent.js';
import {
  installPluginFromSource,
  settleUnfinishedPluginChanges,
  uninstallInstalledPlugin,
} from '../plugin-install-transaction.js';
import { readPluginManifestFile } from '../plugin-manifest-loader.js';
import { readPluginGrantRevision } from '../plugin-permissions.js';

// An app in the old format is one folder without retained versions. Station can
// end at any moment of replacing or removing it. What does the person have then,
// after Station has started again?

const NAME = 'old-format';
const real = { ...fs };
const makeTempDir = trackTempDirs();
let home = '';
beforeEach(() => {
  home = real.realpathSync(makeTempDir('station-folder-change-'));
});
afterEach(() => {
  Object.assign(fs, { renameSync: real.renameSync });
  syncBuiltinESMExports();
});

const json = (value: unknown) => JSON.stringify(value);
function write(root: string, files: Record<string, unknown>) {
  for (const [name, content] of Object.entries(files)) {
    real.mkdirSync(join(root, name, '..'), { recursive: true });
    real.writeFileSync(
      join(root, name),
      typeof content === 'string' ? content : json(content),
    );
  }
}
/** One version of the app, with the Agents and integrations it brings. */
const release = (version: string, agents: string[], tools: string[]) => ({
  'version.txt': version,
  'plugin.json': {
    name: NAME,
    version: `${version}.0.0`,
    agents: agents.map((slug) => ({ slug, source: 'agent.json' })),
  },
  ...Object.fromEntries(
    agents.map((slug) => [
      `agents/${slug}/agent.json`,
      { name: slug, prompt: version },
    ]),
  ),
  ...Object.fromEntries(
    tools.map((id) => [
      `integrations/${id}/integration.json`,
      { id, kind: 'mcp', transport: 'stdio', command: 'node', args: [version] },
    ]),
  ),
});
const ONE = release('1', ['both', 'first'], ['tool', 'first-tool']);
const TWO = release('2', ['both', 'second'], ['tool', 'second-tool']);

/** Version 1 is installed; the person gave an Agent a Project and a chat, turned a tool off and edited a file. */
function arrange() {
  write(join(home, 'plugins', NAME), { ...ONE, 'by-hand.txt': 'mine' });
  write(join(home, 'source'), TWO);
  for (const slug of ['both', 'first'])
    write(join(home, 'agents', slug), {
      'agent.json': { name: slug, prompt: '1', project: 'demo' },
      'memory/chat.json': 'a chat',
      '.station-plugin-owner.json': { plugin: NAME },
    });
  for (const id of ['tool', 'first-tool'])
    write(join(home, 'integrations', id), {
      'integration.json': {
        ...(ONE as any)[`integrations/${id}/integration.json`],
        plugin: NAME,
        enabled: false,
      },
    });
}
/** What the person has: which version of each part, and what is theirs. */
function has(root = home) {
  const read = (...path: string[]) => {
    try {
      return real.readFileSync(join(root, ...path), 'utf8');
    } catch {
      return undefined;
    }
  };
  const parsed = (...path: string[]) => {
    const text = read(...path);
    return text === undefined ? undefined : JSON.parse(text);
  };
  const names = (part: string, file: string) =>
    real.existsSync(join(root, part))
      ? real
          .readdirSync(join(root, part))
          .filter((name) => real.existsSync(join(root, part, name, file)))
          .sort()
      : [];
  const plugins = join(root, 'plugins');
  return {
    app: read('plugins', NAME, 'version.txt'),
    edited: read('plugins', NAME, 'by-hand.txt') !== undefined,
    agents: names('agents', 'agent.json').map((slug) => {
      const { prompt, project } = parsed('agents', slug, 'agent.json');
      return `${slug} ${prompt}${project ? ` in ${project}` : ''}`;
    }),
    tools: names('integrations', 'integration.json').map((id) => {
      const { args, enabled } = parsed('integrations', id, 'integration.json');
      return `${id} ${args}${enabled === false ? ' off' : ''}`;
    }),
    chats: ['both', 'first'].filter((slug) =>
      read('agents', slug, 'memory', 'chat.json'),
    ).length,
    putAside: pluginFilesPutAside(plugins, NAME) !== undefined,
    unfinished: unfinishedPluginFolderChanges(plugins).length,
  };
}
const BEFORE = {
  app: '1',
  edited: true,
  agents: ['both 1 in demo', 'first 1 in demo'],
  tools: ['first-tool 1 off', 'tool 1 off'],
  chats: 2,
  putAside: false,
  unfinished: 0,
};
const UPDATED = {
  ...BEFORE,
  app: '2',
  edited: false,
  agents: ['both 2 in demo', 'second 2'],
  tools: ['second-tool 2', 'tool 2 off'],
  putAside: true,
};
const REMOVED = {
  ...BEFORE,
  app: undefined,
  edited: false,
  agents: [],
  tools: [],
};

const deps = (root: string, overrides: object = {}) =>
  ({
    projectHomeDir: root,
    pluginsDir: join(root, 'plugins'),
    agentsDir: join(root, 'agents'),
    buildPlugin: async () => {},
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    ...overrides,
  }) as any;
async function install(overrides: object = {}) {
  const source = join(home, 'source');
  const manifest = await readPluginManifestFile(join(source, 'plugin.json'));
  const basis = derivePluginConsentBasis(source, manifest)!;
  return installPluginFromSource(source, [], deps(home, overrides), {
    consent: {
      kind: 'operator-decision',
      permissions: basis.required,
      contentDigest: basis.contentDigest,
      dependencies: basis.dependencies,
      grantRevision: readPluginGrantRevision(home, NAME),
    },
  });
}
const remove = (overrides: object = {}) =>
  uninstallInstalledPlugin(NAME, deps(home, overrides));

function git(cwd: string, ...args: string[]) {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(home, 'no-git-config'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    },
  });
}
/** The same two versions, as a clone and its origin. */
function arrangeGit() {
  arrange();
  const [app, origin] = [join(home, 'plugins', NAME), join(home, 'origin')];
  write(origin, ONE);
  git(origin, 'init', '-q', '--template=');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', 'one');
  real.rmSync(app, { recursive: true });
  git(home, 'clone', '-q', '--template=', origin, app);
  write(app, { 'by-hand.txt': 'mine' });
  for (const name of real.readdirSync(origin))
    if (name !== '.git') real.rmSync(join(origin, name), { recursive: true });
  write(origin, TWO);
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', 'two');
}
async function pull(overrides: object = {}) {
  const store = new EventStore(join(home, 'events.sqlite'));
  const app = new Hono();
  bindOperatorPrincipal(app);
  registerPluginLifecycleRoutes(app, {
    ...deps(home, overrides),
    packageMcpJournal: store.createPackageMcpAdmissionJournal(),
    visibility: {
      resolvePrincipal: () => ({
        id: LOCAL_OPERATOR_PRINCIPAL_ID,
        kind: 'human',
        display: 'Operator',
      }),
    },
  } as any);
  try {
    const response = await app.request(`/${NAME}/update`, { method: 'POST' });
    if (!response.ok) throw new Error(((await response.json()) as any).error);
  } finally {
    store.close();
  }
}

/** Runs a change and keeps the data folder as it is after each whole move. */
async function cuts(change: () => Promise<unknown>) {
  const seen: [string, string][] = [];
  Object.assign(fs, {
    renameSync: (from: string, to: string) => {
      real.renameSync(from, to);
      const part = to.slice(home.length + 1).split(/[\\/]/);
      if (!/^(plugins|agents|integrations)$/.test(part[0]!)) return;
      const root = join(home, '..', `${basename(home)}-cut-${seen.length}`);
      for (const name of ['plugins', 'agents', 'integrations'])
        if (real.existsSync(join(home, name)))
          real.cpSync(join(home, name), join(root, name), {
            recursive: true,
            // Its locks end with a process; this one goes on.
            filter: (path) => !path.includes('.mutation'),
          });
      cutHomes.push(root);
      const label =
        part[1] === '.replaced'
          ? part[3]!
          : part[1] === '.kept'
            ? 'kept'
            : part[0] === 'plugins'
              ? 'in place'
              : part[0]!;
      seen.push([label, root]);
    },
  });
  syncBuiltinESMExports();
  try {
    await change();
  } finally {
    Object.assign(fs, { renameSync: real.renameSync });
    syncBuiltinESMExports();
  }
  return seen;
}
const cutHomes: string[] = [];
afterEach(() => {
  for (const root of cutHomes.splice(0))
    real.rmSync(root, { recursive: true, force: true });
});
const startAgain = (root: string) => settleUnfinishedPluginChanges(deps(root));

describe('Station ended while it was changing an app in the old format', {
  timeout: 120_000,
}, () => {
  test.each([
    ['an update from a catalog', arrange, install, BEFORE, UPDATED],
    // Its own copy of the edited file goes along with a pull.
    [
      'an update with Git',
      arrangeGit,
      pull,
      BEFORE,
      { ...UPDATED, edited: true },
    ],
  ] as const)('%s', async (_name, prepare, change, before, after) => {
    prepare();
    const seen = await cuts(() => change());
    expect(has()).toEqual(after);
    // The old folder out, the new one in, and complete; then what it brings.
    const labels = seen.map(([label]) => label);
    const complete = labels.indexOf('aside');
    expect(labels.slice(0, complete + 1)).toEqual([
      'before',
      'in place',
      'aside',
    ]);
    expect(new Set(labels.slice(complete + 1))).toEqual(
      new Set(['agents', 'integrations', 'kept']),
    );
    for (const [index, [label, root]] of seen.entries()) {
      await startAgain(root);
      expect(has(root), `${index}: ${label}`).toEqual(
        index < complete
          ? // The half-made new version is not cleared, but put aside.
            { ...before, putAside: label === 'in place' }
          : after,
      );
    }
  });

  test('a removal', async () => {
    arrange();
    const seen = await cuts(() => remove());
    expect(has()).toEqual(REMOVED);
    expect(seen.slice(0, 2).map(([label]) => label)).toEqual([
      'before',
      'deleting',
    ]);
    for (const [label, root] of seen) {
      await startAgain(root);
      expect(has(root), label).toEqual(label === 'before' ? BEFORE : REMOVED);
    }
  });

  test('a first installation', async () => {
    arrange();
    for (const part of ['plugins', 'agents', 'integrations'])
      real.rmSync(join(home, part), { recursive: true });
    const seen = await cuts(() => install());
    const fresh = {
      ...UPDATED,
      agents: ['both 2', 'second 2'],
      tools: ['second-tool 2', 'tool 2'],
      chats: 0,
      putAside: false,
    };
    expect(has()).toEqual(fresh);
    expect(seen[0]![0]).toBe('in place');
    for (const [label, root] of seen) {
      await startAgain(root);
      expect(has(root), label).toEqual(fresh);
    }
  });

  test('a settling that is cut off itself is settled at the next start', async () => {
    arrange();
    const seen = await cuts(() => install());
    const half = seen.find(([label]) => label === 'in place')![1];
    const original = home;
    home = half;
    const again = await cuts(() => startAgain(half));
    home = original;
    expect(again.map(([label]) => label)).toEqual([
      'found',
      'in place',
      'kept',
    ]);
    for (const [label, root] of again) {
      await startAgain(root);
      expect(has(root), label).toEqual({ ...BEFORE, putAside: true });
    }
  });

  test('a version somebody put there themselves is kept as well', async () => {
    arrange();
    const seen = await cuts(() => remove());
    const root = seen[0]![1];
    write(join(root, 'plugins', NAME), { ...TWO, 'theirs.txt': 'theirs' });
    await startAgain(root);
    expect(has(root)).toEqual({ ...BEFORE, putAside: true });
    const { folder, bytes } = pluginFilesPutAside(join(root, 'plugins'), NAME)!;
    expect(bytes).toBeGreaterThan(0);
    const [version] = real.readdirSync(folder);
    expect(
      real.readFileSync(join(folder, version!, 'found', 'theirs.txt'), 'utf8'),
    ).toBe('theirs');
    // The person deletes them; the app itself stays as it is.
    deletePluginFilesPutAside(join(root, 'plugins'), NAME);
    expect(has(root)).toEqual(BEFORE);
  });

  test('only the last version put aside stays, and every one somebody edited', async () => {
    arrange();
    real.rmSync(join(home, 'plugins'), { recursive: true });
    const kept = () => {
      const folder = join(home, 'plugins', '.kept', NAME);
      return real
        .readdirSync(folder)
        .map((entry) =>
          real.readFileSync(
            join(folder, entry, 'aside', 'version.txt'),
            'utf8',
          ),
        )
        .sort();
    };
    const next = async (version: string) => {
      write(join(home, 'source'), release(version, ['both'], ['tool']));
      await install();
    };
    for (const version of ['1', '2', '3']) await next(version);
    expect(kept()).toEqual(['2']);
    write(join(home, 'plugins', NAME), { 'by-hand.txt': 'mine' });
    for (const version of ['4', '5', '6']) await next(version);
    expect(kept()).toEqual(['3', '5']);
    // Deleting them does not make Station forget what it installed.
    deletePluginFilesPutAside(join(home, 'plugins'), NAME);
    for (const version of ['7', '8']) await next(version);
    expect(kept()).toEqual(['7']);
    await remove();
    expect(real.readdirSync(join(home, 'plugins', '.kept'))).toEqual([]);
  });

  test('a new change goes on from there without a start in between', async () => {
    arrange();
    const seen = await cuts(() => install());
    const root = seen[0]![1];
    await uninstallInstalledPlugin(NAME, deps(root));
    expect(has(root)).toEqual(REMOVED);
  });

  test('nothing is created where nothing was cut off', async () => {
    arrange();
    await startAgain(home);
    expect(real.readdirSync(join(home, 'plugins'))).toEqual([NAME]);
    expect(has()).toEqual(BEFORE);
  });
});

describe('a change to an app in the old format that fails', {
  timeout: 60_000,
}, () => {
  const fails = () => {
    let failed = false;
    return {
      reconcileEngineConnections: async () => {
        if (failed) return;
        failed = true;
        throw new Error('activation failed');
      },
    };
  };
  const cannotBuild = {
    buildPlugin: async () => {
      throw new Error('build failed');
    },
  };
  test.each([
    ['an update from a catalog', arrange, () => install(fails())],
    ['an update that cannot be built', arrange, () => install(cannotBuild)],
    ['an update with Git', arrangeGit, () => pull(fails())],
    ['a pull that cannot be built', arrangeGit, () => pull(cannotBuild)],
    [
      'a removal',
      arrange,
      () =>
        remove({
          removeEngineConnections: fails().reconcileEngineConnections,
        }),
    ],
  ] as const)(
    '%s: the person has what they had',
    async (_name, prepare, change) => {
      prepare();
      await expect(change()).rejects.toThrow(/activation failed|build failed/);
      expect(has()).toEqual(BEFORE);
    },
  );
});
