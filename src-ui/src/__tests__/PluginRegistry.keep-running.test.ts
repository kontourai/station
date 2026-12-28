/**
 * @vitest-environment jsdom
 *
 * A change to one app must not restart the others: an app keeps its running
 * copy, and so whatever a person typed into it, across a registry reload when
 * its files, version and permissions are the ones it runs with. Everything
 * else, and every app Station cannot vouch for, is taken down as before.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PluginRegistry } from '../core/PluginRegistry';

const ORIGIN = window.location.origin;

const app = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  version: '1.0.0',
  hasBundle: true,
  layout: { slug: `${name}-panel` },
  installationGeneration: JSON.stringify([`${name}-1`, 'digest-1']),
  permissions: { granted: ['navigation.dock'] },
  ...extra,
});

/** What `GET /api/plugins` answers next; a promise holds the read open. */
let inventory: () => Promise<Response> | Response;
const list = (...plugins: unknown[]) => {
  inventory = () => Response.json({ plugins });
};
/** Holds the next read open until the returned function answers it. */
const hold = (...plugins: unknown[]) => {
  let answer = () => {};
  const held = new Promise<Response>((resolve) => {
    answer = () => resolve(Response.json({ plugins }));
  });
  inventory = () => held;
  return answer;
};

/** What each app's bundle registers and does when it runs. */
let bundles: Record<string, () => object>;
let ran: string[];
let observer: MutationObserver;
const globals = window as any;

beforeEach(() => {
  bundles = {};
  ran = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/plugins')) return inventory();
      return new Response('.panel { color: red }');
    }),
  );
  // jsdom does not fetch script addresses: run the bundle, then report it.
  observer = new MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes])) {
      if (!(node instanceof HTMLScriptElement) || !node.src) continue;
      const name = decodeURIComponent(node.src.split('/').at(-2) ?? '');
      ran.push(name);
      globals.__station_ai_plugins ??= {};
      globals.__station_ai_plugins[name] = bundles[name]?.() ?? {
        components: { [`${name}-panel`]: () => null },
      };
      node.dispatchEvent(new Event('load'));
    }
  });
  observer.observe(document.head, { childList: true });
});

afterEach(() => {
  observer.disconnect();
  vi.unstubAllGlobals();
  document.head
    .querySelectorAll('[data-station-plugin]')
    .forEach((node) => node.remove());
  delete globals.__station_ai_plugins;
});

function newRegistry(kind: 'isolated' | 'in-process') {
  const isolated = kind === 'isolated';
  const registry = new PluginRegistry(
    Promise.resolve({ platform: isolated ? ('tauri' as const) : 'web' }),
  );
  const connect = (key: string) =>
    registry.setApiBase(ORIGIN, key, {
      allowRemoteBundles: isolated,
      remoteProfile: isolated,
    });
  connect('first');
  const contributions = new Map<string, any>();
  const panel = (name: string) => {
    if (!contributions.has(name))
      contributions.set(name, {
        id: `plugin:${name}:${name}-panel`,
        version: '1.0.0',
        sourceIdentity: {
          id: name,
          kind: isolated ? 'remote' : 'local',
          source: `plugins/${name}`,
        },
        provenance: { origin: 'plugin', pluginId: name },
      });
    // The page reads its catalog again with every reload: equal, never the same.
    return registry.getTrustedLayout(
      `${name}-panel`,
      structuredClone(contributions.get(name)),
    );
  };
  return { registry, panel, connect };
}

const styles = (name: string) =>
  document.head.querySelectorAll(
    `style[data-station-plugin*="/${name}/bundle.css"]`,
  ).length;

describe('the right of an isolated app that is running', () => {
  /** What its frame asks before it takes files or an answer. */
  const right = (panel: (name: string) => unknown) => {
    const element = (panel('notes') as () => any)();
    return element.props.componentProps.authorize as () => boolean;
  };

  test.each([
    ['removed', []],
    ['turned off', [app('notes', { browserDisabled: true })]],
    ['updated', [app('notes', { installationGeneration: 'notes-2' })]],
    [
      'given fewer permissions',
      [app('notes', { permissions: { granted: [] } })],
    ],
  ])(
    'ends at once when it is %s, also after the catalog was read again',
    async (_, then) => {
      list(app('notes'));
      const { registry, panel } = newRegistry('isolated');
      await registry.reload();
      const running = right(panel);
      // Another app comes: this one goes on, and so does its right.
      list(app('board'), app('notes'));
      await registry.reload(['board']);
      expect(right(panel)).toBe(running);
      expect(running()).toBe(true);

      // Before the new list is there: a Station that hangs must not extend it.
      const answer = hold(app('board'), ...then);
      const settled = registry.reload(['notes']);
      expect(running()).toBe(false);
      answer();
      await settled;
      expect(running()).toBe(false);
    },
  );

  test('an app stopped by its switch is known to be off before the list says so', async () => {
    list(app('notes'), app('board'));
    const { registry } = newRegistry('isolated');
    await registry.reload();
    const off = () =>
      ['notes', 'board'].filter((name) => registry.turnOff?.isOff(name));
    const answer = hold(app('notes', { browserDisabled: true }), app('board'));
    const settled = registry.reload(['notes'], true);
    expect(off()).toEqual(['notes']);
    answer();
    await settled;
    expect(off()).toEqual(['notes']);

    // Switched on again: it was not running, so that says nothing yet.
    list(app('notes'), app('board'));
    await registry.reload(['notes'], true);
    expect(off()).toEqual([]);
    // Removed is not turned off.
    list(app('board'));
    await registry.reload(['notes']);
    expect(off()).toEqual([]);
  });

  test('ends without a word about it, once the list says so', async () => {
    list(app('notes'));
    const { registry, panel } = newRegistry('isolated');
    await registry.reload();
    const running = right(panel);
    list(app('notes', { permissions: { granted: [] } }));
    await registry.reload(['board']);
    expect(running()).toBe(false);
    expect(right(panel)()).toBe(true);
  });
});

describe.each(['isolated', 'in-process'] as const)('%s apps', (kind) => {
  test('an app that did not change keeps its panel while another is installed, and during the read', async () => {
    list(app('notes'));
    const { registry, panel } = newRegistry(kind);
    await registry.reload();
    const notes = panel('notes');
    expect(notes).not.toBeNull();

    const answer = hold(app('board'), app('notes'));
    const settled = registry.reload(['board']);
    expect(registry.getLoadStatus().state).toBe('loading');
    expect(panel('notes')).toBe(notes);
    answer();
    await expect(settled).resolves.toBe('ready');

    expect(panel('notes')).toBe(notes);
    expect(panel('board')).not.toBeNull();
    // The order stays the one Station lists.
    expect(registry.listLayouts().map(({ name }) => name)).toEqual([
      'board',
      'notes',
    ]);
  });

  test.each([
    [
      'other files',
      { installationGeneration: JSON.stringify(['notes-1', 'digest-2']) },
    ],
    ['another permission', { permissions: { granted: [] } }],
    ['no mark of its files', { installationGeneration: undefined }],
  ])('restarts an app with %s, and only that one', async (_, change) => {
    list(app('notes'), app('board'));
    const { registry, panel } = newRegistry(kind);
    await registry.reload();
    const [notes, board] = [panel('notes'), panel('board')];
    list(app('notes', change), app('board'));
    await registry.reload();
    expect(panel('notes')).not.toBeNull();
    expect(panel('notes')).not.toBe(notes);
    expect(panel('board')).toBe(board);
  });

  test('the app a change names leaves at once, also while another reload runs', async () => {
    list(app('notes'), app('board'));
    const { registry, panel } = newRegistry(kind);
    await registry.reload();
    const board = panel('board');
    const answer = hold(app('notes'), app('board'));
    const first = registry.reload();
    expect(panel('notes')).not.toBeNull();
    const told = vi.fn();
    registry.subscribe(told);
    void registry.reload(['notes']);
    expect(panel('notes')).toBeNull();
    expect(told).toHaveBeenCalled();
    expect(panel('board')).toBe(board);
    answer();
    list(app('board'));
    await first;
    expect(panel('notes')).toBeNull();
    expect(panel('board')).toBe(board);
  });

  test('a change that does not say which app it is about stops every app before the read', async () => {
    list(app('notes'), app('board'));
    const { registry, panel } = newRegistry(kind);
    await registry.reload();
    // Never answered while the assertion runs: a Station that hangs.
    const answer = hold(
      app('notes', { permissions: { granted: [] } }),
      app('board'),
    );
    const settled = registry.reload(null);
    expect([panel('notes'), panel('board')]).toEqual([null, null]);
    answer();
    await expect(settled).resolves.toBe('ready');
    expect(panel('notes')).not.toBeNull();
    expect(panel('board')).not.toBeNull();
  });

  test('a window that was disconnected compares granted permissions and restarts only the app whose permissions changed', async () => {
    list(app('notes'), app('board'));
    const { registry, panel } = newRegistry(kind);
    await registry.reload();
    const [notes, board] = [panel('notes'), panel('board')];
    const without = [
      app('notes', { permissions: { granted: [] } }),
      app('board'),
    ];
    const answer = hold(...without);
    // The check reads the list, then the reload it starts reads it again.
    const second = inventory;
    inventory = () => {
      inventory = second;
      return Response.json({ plugins: without });
    };
    const checked = registry.turnOff?.reconcile();
    await vi.waitFor(() => expect(panel('notes')).toBeNull());
    expect(panel('board')).toBe(board);
    answer();
    await expect(checked).resolves.toBe('reloaded');
    expect(panel('notes')).not.toBeNull();
    expect(panel('notes')).not.toBe(notes);
    expect(panel('board')).toBe(board);
    list(...without);
    expect(await registry.turnOff?.reconcile()).toBe('unchanged');
  });

  test('an app that is turned off, not ready or gone does not keep running', async () => {
    const { registry, panel } = newRegistry(kind);
    for (const listing of [
      [app('notes', { browserDisabled: true })],
      [app('notes', { installationReadiness: { state: 'pending' } })],
      [],
    ]) {
      list(app('notes'));
      await registry.reload();
      expect(panel('notes')).not.toBeNull();
      list(...listing);
      await registry.reload();
      expect(panel('notes')).toBeNull();
      expect(registry.listLayouts()).toEqual([]);
    }
  });

  test('nothing keeps running when Station refuses the list or the connection is another one', async () => {
    list(app('notes'));
    const { registry, panel, connect } = newRegistry(kind);
    await registry.reload();
    inventory = () => new Response('', { status: 403 });
    await expect(registry.reload()).resolves.toBe('degraded');
    expect(panel('notes')).toBeNull();

    list(app('notes'));
    await registry.reload();
    const notes = panel('notes');
    expect(notes).not.toBeNull();
    connect('second');
    const answer = hold(app('notes'));
    const settled = registry.reload();
    expect(panel('notes')).toBeNull();
    answer();
    await settled;
    expect(panel('notes')).not.toBeNull();
    expect(panel('notes')).not.toBe(notes);
  });
});

test('an in-process app that stays is neither run again nor cleaned up, and keeps its styles', async () => {
  const activate = vi.fn();
  const dispose = vi.fn();
  bundles.notes = () => ({
    components: { 'notes-panel': () => null },
    activate: () => {
      activate();
      return dispose;
    },
  });
  list(app('notes'));
  const { registry, panel } = newRegistry('in-process');
  await registry.reload();
  const registration = globals.__station_ai_plugins.notes;
  list(app('notes'), app('board'));
  await registry.reload(['board']);
  expect(ran).toEqual(['notes', 'board']);
  expect(activate).toHaveBeenCalledOnce();
  expect(dispose).not.toHaveBeenCalled();
  expect(globals.__station_ai_plugins.notes).toBe(registration);
  expect([styles('notes'), styles('board')]).toEqual([1, 1]);

  // Taken down with everything it left in the page once it does change.
  list(app('board'));
  await registry.reload(['notes']);
  expect(dispose).toHaveBeenCalledOnce();
  expect(panel('notes')).toBeNull();
  expect(globals.__station_ai_plugins.notes).toBeUndefined();
  expect([styles('notes'), styles('board')]).toEqual([0, 1]);
  expect(ran).toEqual(['notes', 'board']);
});

test('an app whose component name another app had taken gets it back when that app goes', async () => {
  const mine = () => null;
  bundles.notes = () => ({ components: { shared: mine } });
  bundles.board = () => ({ components: { shared: () => null } });
  list(app('notes'), app('board'));
  const { registry } = newRegistry('in-process');
  await registry.reload();
  expect(registry.getLayout('shared')).not.toBe(mine);
  list(app('notes'));
  await registry.reload(['board']);
  expect(registry.getLayout('shared')).toBe(mine);
  expect(ran).toEqual(['notes', 'board']);
});

test('an isolated app whose frame failed is started again by the next reload', async () => {
  list(app('notes'));
  const { registry, panel } = newRegistry('isolated');
  await registry.reload();
  const notes = panel('notes') as unknown as () => {
    props: { componentProps: { onFailure: () => void } };
  };
  notes().props.componentProps.onFailure();
  expect(registry.getLoadStatus().failedPluginNames).toEqual(['notes']);
  await expect(registry.reload()).resolves.toBe('ready');
  expect(panel('notes')).not.toBe(notes);
});
