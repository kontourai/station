/**
 * @vitest-environment jsdom
 *
 * Authority model E-7 (S3 SQ-6): plugin code already running in an open
 * window must stop when the plugin is withdrawn: turned off, removed, hidden
 * from this viewer, or no longer ready.
 *
 * - A window that missed the change catches up when asked to reconcile (its
 *   stream reopened): the registry compares admission and rebuilds only when
 *   it changed, retrying a failed check.
 * - A bundle that ignores disposal cannot be force-unloaded; the registry
 *   marks it withdrawn (its surfaces say so) and reloads the document the
 *   next time it is hidden, again after a reload the person cancelled.
 * - Only a successfully read listing can withdraw a plugin: a failed read, a
 *   record the server could not read, and an ordinary update do not.
 *
 * jsdom never loads an external `<script src>`, so the bundle's registration
 * footer runs first and the browser's load report is stood in for, as the
 * sibling `PluginRegistry.late-bundle.test.ts` does.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PluginRegistry } from '../core/PluginRegistry';
import {
  documentReload,
  RECONCILE_RETRY_DELAYS_MS,
} from '../core/pluginTurnOff';

const SAME_ORIGIN = 'http://localhost:3000';
const PLUGIN = 'drops';

/** What `GET /api/plugins` answers; tests change it between passes. */
const station: {
  refused: boolean;
  listing: () => readonly unknown[];
} = { refused: false, listing: () => [drops()] };

function drops(extra: Record<string, unknown> = {}) {
  return {
    name: PLUGIN,
    displayName: 'Drops',
    version: '1.0.0',
    hasBundle: true,
    ...extra,
  };
}

function stubInventory() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.endsWith('/api/plugins')) {
      if (station.refused)
        return Response.json({ success: false }, { status: 403 });
      return Response.json({ plugins: station.listing() });
    }
    if (url.endsWith('/bundle.css')) return new Response('');
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const inventoryReads = (fetchMock: ReturnType<typeof stubInventory>) =>
  fetchMock.mock.calls.filter(([input]) =>
    String(input).endsWith('/api/plugins'),
  ).length;

async function awaitPluginScript(): Promise<HTMLScriptElement> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const script = document.head.querySelector<HTMLScriptElement>(
      'script[data-station-plugin]',
    );
    if (script) return script;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('no plugin script element was ever appended');
}

/** Loads the plugin in-process; `exports` is what its bundle registers. */
async function loadInProcess(
  registry: PluginRegistry,
  exports: object = { components: { 'drops-board': () => null } },
) {
  const settled = registry.reload();
  const script = await awaitPluginScript();
  const globals = window as any;
  globals.__station_ai_plugins = globals.__station_ai_plugins || {};
  globals.__station_ai_plugins[PLUGIN] = exports;
  script.dispatchEvent(new Event('load'));
  expect(await settled).toBe('ready');
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function newRegistry() {
  const reloadDocument = vi.fn();
  documentReload.run = reloadDocument;
  const registry = new PluginRegistry();
  registry.setApiBase(SAME_ORIGIN);
  return { registry, reloadDocument };
}

const realDocumentReload = documentReload.run;
const realRetryDelays = [...RECONCILE_RETRY_DELAYS_MS];

afterEach(() => {
  station.refused = false;
  station.listing = () => [drops()];
  documentReload.run = realDocumentReload;
  RECONCILE_RETRY_DELAYS_MS.splice(0, Infinity, ...realRetryDelays);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setVisibility('visible');
  document.head
    .querySelectorAll('[data-station-plugin]')
    .forEach((node) => node.remove());
  delete (window as any).__station_ai_plugins;
});

describe('withdrawing a plugin stops its code in open windows', () => {
  test('a turn-off missed while disconnected is caught up on reconcile; an unchanged inventory rebuilds nothing', async () => {
    const fetchMock = stubInventory();
    const { registry } = newRegistry();
    const dispose = vi.fn();
    await loadInProcess(registry, {
      components: { 'drops-board': () => null },
      activate: () => dispose,
    });
    expect(registry.hasLayout('drops-board')).toBe(true);

    // Nothing changed: one inventory read, no rebuild.
    const bundleReads = () =>
      fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith('/bundle.css'),
      ).length;
    const before = bundleReads();
    expect(await registry.turnOff!.reconcile()).toBe('unchanged');
    expect(bundleReads()).toBe(before);
    expect(registry.hasLayout('drops-board')).toBe(true);

    // The operator turned it off while this window's stream was down.
    station.listing = () => [drops({ browserDisabled: true })];
    expect(await registry.turnOff!.reconcile()).toBe('reloaded');
    expect(registry.hasLayout('drops-board')).toBe(false);
    expect(dispose).toHaveBeenCalledOnce();
    expect(registry.turnOff!.turnedOffPluginFor('drops-board')).toBe('Drops');
    expect(registry.turnOff!.turnedOffPluginNames()).toEqual([PLUGIN]);
  });

  // A hidden tab closes its stream on purpose (#6937), so it misses these too.
  test.each([
    ['updated', { version: '1.1.0' }],
    ['replaced by another build', { installationGeneration: 'second' }],
    ['given fewer permissions', { permissions: { granted: [] } }],
  ])(
    'a plugin %s while disconnected is loaded again, not withdrawn',
    async (_, change) => {
      const before = {
        installationGeneration: 'first',
        permissions: { granted: ['network'] },
      };
      station.listing = () => [drops(before)];
      stubInventory();
      const { registry } = newRegistry();
      await loadInProcess(registry);
      const reload = vi.spyOn(registry, 'reload').mockResolvedValue('ready');
      expect(await registry.turnOff!.reconcile()).toBe('unchanged');
      expect(reload).not.toHaveBeenCalled();

      station.listing = () => [drops({ ...before, ...change })];
      expect(await registry.turnOff!.reconcile()).toBe('reloaded');
      expect(reload).toHaveBeenCalledOnce();
      expect(registry.turnOff!.turnedOffPluginNames()).toEqual([]);
    },
  );

  test.each([
    ['removed', () => []],
    // A plugin hidden from this viewer is simply absent from their listing.
    ['hidden from this viewer', () => []],
    ['turned off', () => [drops({ browserDisabled: true })]],
    [
      'pending review',
      () => [
        drops({
          installationReadiness: { state: 'pending', recovery: 'review' },
        }),
      ],
    ],
    [
      'unavailable',
      () => [drops({ installationReadiness: { state: 'unavailable' } })],
    ],
    [
      'turned off while still activating',
      () => [
        drops({
          browserDisabled: true,
          installationReadiness: { state: 'pending', recovery: 'review' },
          activationInFlight: true,
        }),
      ],
    ],
  ] as const)(
    'a plugin %s after it ran here reloads the window when next hidden',
    async (_kind, listing) => {
      stubInventory();
      const { registry, reloadDocument } = newRegistry();
      await loadInProcess(registry);

      station.listing = listing;
      expect(await registry.reload()).toBe('ready');
      expect(registry.turnOff!.turnedOffPluginNames()).toEqual([PLUGIN]);
      expect(registry.turnOff!.turnedOffPluginFor('drops-board')).toBe('Drops');
      expect(reloadDocument).not.toHaveBeenCalled();
      setVisibility('hidden');
      expect(reloadDocument).toHaveBeenCalledOnce();
    },
  );

  test.each([
    [
      'a failed inventory read',
      () => {
        station.refused = true;
      },
      'degraded',
    ],
    [
      'a record the server could not read this time',
      () => {
        station.listing = () => [
          {
            status: 'rejected',
            name: PLUGIN,
            displayName: 'Drops',
            rejection: { reason: 'unreadable' },
          },
        ];
      },
      'ready',
    ],
    [
      'a reinstall still activating',
      () => {
        station.listing = () => [
          drops({
            installationReadiness: { state: 'pending', recovery: 'review' },
            activationInFlight: true,
          }),
        ];
      },
      'ready',
    ],
    [
      'an ordinary update',
      () => {
        station.listing = () => [drops({ version: '2.0.0' })];
      },
      'ready',
    ],
  ] as const)(
    '%s does not withdraw a plugin that ran here',
    async (_kind, change, outcome) => {
      stubInventory();
      const { registry, reloadDocument } = newRegistry();
      await loadInProcess(registry);

      change();
      const pass = registry.reload();
      if (_kind === 'an ordinary update') {
        // The updated bundle loads again in this window.
        const script = await awaitPluginScript();
        const globals = window as any;
        globals.__station_ai_plugins = globals.__station_ai_plugins || {};
        globals.__station_ai_plugins[PLUGIN] = {
          components: { 'drops-board': () => null },
        };
        script.dispatchEvent(new Event('load'));
      }
      const settled = await pass;
      if (outcome === 'degraded') expect(settled).toBe('degraded');
      expect(registry.turnOff!.turnedOffPluginNames()).toEqual([]);
      setVisibility('hidden');
      expect(reloadDocument).not.toHaveBeenCalled();
    },
  );

  test('a bundle that ignores disposal keeps running; a reload the person cancels is tried again the next time the window is hidden', async () => {
    stubInventory();
    const { registry, reloadDocument } = newRegistry();
    // Hostile: it returns no disposer and keeps a timer running.
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    try {
      await loadInProcess(registry);

      station.listing = () => [drops({ browserDisabled: true })];
      expect(await registry.reload()).toBe('ready');
      // Its code is still running: only a document reload stops it.
      const seen = ticks;
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(ticks).toBeGreaterThan(seen);
      // Not in front of the person: it waits until the window is hidden.
      expect(reloadDocument).not.toHaveBeenCalled();
      setVisibility('hidden');
      expect(reloadDocument).toHaveBeenCalledOnce();
      // The person kept the page (an unsaved-work prompt): it is still here,
      // so the next time it is hidden it tries again. Never while shown.
      setVisibility('visible');
      expect(reloadDocument).toHaveBeenCalledOnce();
      setVisibility('hidden');
      expect(reloadDocument).toHaveBeenCalledTimes(2);
    } finally {
      clearInterval(timer);
    }
  });

  test('a script the registry stopped waiting for may still run, so withdrawing it later reloads the window', async () => {
    stubInventory();
    const { registry, reloadDocument } = newRegistry();
    // The load is reported failed; the browser may still run the script.
    const pass = registry.reload();
    (await awaitPluginScript()).dispatchEvent(new Event('error'));
    expect(await pass).toBe('degraded');
    expect(registry.hasLayout('drops-board')).toBe(false);

    station.listing = () => [drops({ browserDisabled: true })];
    expect(await registry.reload()).toBe('ready');
    expect(registry.turnOff!.turnedOffPluginNames()).toEqual([PLUGIN]);
    setVisibility('hidden');
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  test('a failed reconcile is retried on a bounded ladder, then when the window is next shown', async () => {
    RECONCILE_RETRY_DELAYS_MS.splice(0, Infinity, 1, 1);
    const fetchMock = stubInventory();
    const { registry, reloadDocument } = newRegistry();
    await loadInProcess(registry);

    station.refused = true;
    const before = inventoryReads(fetchMock);
    expect(await registry.turnOff!.reconcile()).toBe('unavailable');
    // The first check and two retries, then it stops.
    expect(inventoryReads(fetchMock) - before).toBe(3);

    // Meanwhile the plugin was turned off; the window comes back into view.
    station.refused = false;
    station.listing = () => [drops({ browserDisabled: true })];
    setVisibility('hidden');
    setVisibility('visible');
    await vi.waitFor(() =>
      expect(registry.turnOff!.turnedOffPluginNames()).toEqual([PLUGIN]),
    );
    expect(registry.hasLayout('drops-board')).toBe(false);
    setVisibility('hidden');
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  test('turned off while the hidden window heard nothing: on show its surfaces say so first, and it reloads the next time it is hidden', async () => {
    stubInventory();
    const { registry, reloadDocument } = newRegistry();
    await loadInProcess(registry);

    // Hidden, with its stream closed: the turn-off arrives as no event.
    setVisibility('hidden');
    station.listing = () => [drops({ browserDisabled: true })];
    expect(registry.turnOff!.turnedOffPluginFor('drops-board')).toBeNull();

    // Shown again; the reopened stream asks for the check.
    setVisibility('visible');
    expect(await registry.turnOff!.reconcile()).toBe('reloaded');
    expect(registry.turnOff!.turnedOffPluginFor('drops-board')).toBe('Drops');
    expect(reloadDocument).not.toHaveBeenCalled();
    setVisibility('hidden');
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  test('many reconcile requests at once read the inventory once per window', async () => {
    const fetchMock = stubInventory();
    const { registry } = newRegistry();
    await loadInProcess(registry);
    const before = inventoryReads(fetchMock);
    const results = await Promise.all([
      registry.turnOff!.reconcile(),
      registry.turnOff!.reconcile(),
      registry.turnOff!.reconcile(),
    ]);
    expect(results).toEqual(['unchanged', 'unchanged', 'unchanged']);
    expect(inventoryReads(fetchMock) - before).toBe(1);
  });

  test('a removal that fails and is retried withdraws only that plugin, and only once it is gone', async () => {
    const other = {
      name: 'tides',
      displayName: 'Tides',
      version: '1.0.0',
      hasBundle: true,
    };
    station.listing = () => [drops(), other];
    stubInventory();
    const { registry, reloadDocument } = newRegistry();
    const loadBoth = async () => {
      const pass = registry.reload();
      for (const [name, component] of [
        [PLUGIN, 'drops-board'],
        ['tides', 'tides-board'],
      ] as const) {
        let script: HTMLScriptElement | null = null;
        for (let attempt = 0; attempt < 200 && !script; attempt += 1) {
          script = document.head.querySelector<HTMLScriptElement>(
            `script[data-station-plugin][src*="/${name}/"]`,
          );
          if (!script) await new Promise((resolve) => setTimeout(resolve, 5));
        }
        const globals = window as any;
        globals.__station_ai_plugins = globals.__station_ai_plugins || {};
        globals.__station_ai_plugins[name] = {
          components: { [component]: () => null },
        };
        script!.dispatchEvent(new Event('load'));
      }
      return pass;
    };
    expect(await loadBoth()).toBe('ready');

    // The removal failed: both are still listed and ready.
    expect(await loadBoth()).toBe('ready');
    expect(registry.turnOff!.turnedOffPluginNames()).toEqual([]);

    // Retried and done: only the removed one is withdrawn.
    station.listing = () => [other];
    const pass = registry.reload();
    let script: HTMLScriptElement | null = null;
    for (let attempt = 0; attempt < 200 && !script; attempt += 1) {
      script = document.head.querySelector<HTMLScriptElement>(
        'script[data-station-plugin][src*="/tides/"]',
      );
      if (!script) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const globals = window as any;
    globals.__station_ai_plugins = globals.__station_ai_plugins || {};
    globals.__station_ai_plugins.tides = {
      components: { 'tides-board': () => null },
    };
    script!.dispatchEvent(new Event('load'));
    expect(await pass).toBe('ready');
    expect(registry.turnOff!.turnedOffPluginNames()).toEqual([PLUGIN]);
    expect(registry.turnOff!.turnedOffPluginFor('tides-board')).toBeNull();
    expect(registry.hasLayout('tides-board')).toBe(true);
    setVisibility('hidden');
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  test('a Station that lists no plugin never loads withdrawal tracking', async () => {
    // First paint: the tracking module is fetched only once a plugin exists.
    station.listing = () => [];
    const fetchMock = stubInventory();
    const { registry } = newRegistry();
    expect(await registry.reload()).toBe('ready');
    expect(registry.turnOff).toBeUndefined();

    // A reconnect reads the list once more and shows no loading state.
    const states: string[] = [];
    registry.subscribe(() => states.push(registry.getLoadStatus().state));
    registry.readAgainQuietly();
    registry.readAgainQuietly();
    await vi.waitFor(() => expect(inventoryReads(fetchMock)).toBe(2));
    expect(registry.turnOff).toBeUndefined();
    expect(states).toEqual([]);

    station.listing = () => [drops()];
    await loadInProcess(registry);
    expect(registry.turnOff).toBeDefined();
  });

  test('a plugin turned off before it ever ran here needs no reload', async () => {
    station.listing = () => [drops({ browserDisabled: true })];
    stubInventory();
    const { registry, reloadDocument } = newRegistry();
    expect(await registry.reload()).toBe('ready');
    setVisibility('hidden');
    expect(reloadDocument).not.toHaveBeenCalled();
    expect(registry.turnOff!.turnedOffPluginNames()).toEqual([]);
  });
});
