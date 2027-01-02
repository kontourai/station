/**
 * @vitest-environment jsdom
 *
 * archive#4287 — how a plugin bundle reaches the shell's realm, and what the
 * shell hands it on the way.
 *
 * jsdom does not enforce CSP and never loads an external `<script src>`, so
 * these tests pin the SHAPE of the injection (URL vs inlined bytes, nonce vs
 * no nonce) and the live policy is exercised in `tests/plugin-bundle-csp.spec.ts`
 * against a real browser and the real header.
 */

import { setClientCredentialResolver } from '@kontourai/station-sdk';
import { createElement } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PluginRegistry } from '../core/PluginRegistry';
import { activateDesktopPlugin } from '../platform/native/tauriPluginActivation';

const SAME_ORIGIN = 'http://localhost:3000';
const CROSS_ORIGIN = 'http://127.0.0.1:3141';

function pluginScript(): HTMLScriptElement | null {
  return document.head.querySelector<HTMLScriptElement>(
    'script[data-station-plugin]',
  );
}

async function awaitPluginScript(): Promise<HTMLScriptElement> {
  return await vi.waitFor(
    () => {
      const script = pluginScript();
      if (!script)
        throw new Error('no plugin script element was ever appended');
      return script;
    },
    { timeout: 30_000 },
  );
}

/** jsdom does not load URL scripts; evaluation precedes the browser's load event. */
async function completeBundleLoad(
  evaluate?: () => void,
): Promise<HTMLScriptElement> {
  const script = await awaitPluginScript();
  evaluate?.();
  script.dispatchEvent(new Event('load'));
  return script;
}

function stubInventory(bundleBody = 'void 0;') {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.endsWith('/api/plugins')) {
      return new Response(
        JSON.stringify({
          plugins: [{ name: 'demo-layout', version: '1.0.0', hasBundle: true }],
        }),
      );
    }
    if (url.endsWith('/bundle.css')) return new Response('.demo {}');
    if (url.endsWith('/bundle.js')) return new Response(bundleBody);
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.head
    .querySelectorAll('[data-station-plugin]')
    .forEach((node) => node.remove());
  document.head
    .querySelectorAll('[data-station-csp-nonce]')
    .forEach((node) => node.remove());
  delete (window as any).__station_ai_plugins;
  delete (window as any).__STATION_CSP_NONCE__;
  delete (window as any).__STATION_PLUGIN_CAPABILITY__;
  delete (window as any).require;
});

describe('same-origin plugin bundles', () => {
  test('loads the bundle by URL and gives it no nonce', async () => {
    (window as any).__STATION_CSP_NONCE__ = 'shell-response-nonce';
    const marker = document.createElement('script');
    marker.nonce = 'tauri-runtime-nonce';
    marker.setAttribute('data-station-csp-nonce', '');
    document.head.appendChild(marker);
    stubInventory();

    const registry = new PluginRegistry();
    registry.setApiBase(SAME_ORIGIN);
    const settled = registry.initialize();
    const script = await completeBundleLoad();

    expect(script.getAttribute('src')).toBe(
      `${SAME_ORIGIN}/api/plugins/demo-layout/bundle.js`,
    );
    expect(script.textContent).toBe('');
    expect(script.nonce).toBe('');
    expect(script.getAttribute('nonce')).toBe(null);
    await settled;
  });

  test('never fetches the bundle bytes, so no credential rides the load', async () => {
    const fetchMock = stubInventory();
    setClientCredentialResolver(() => ({
      credential: 'shell-session-credential',
      origin: SAME_ORIGIN,
    }));

    const registry = new PluginRegistry();
    registry.setApiBase(SAME_ORIGIN);
    const settled = registry.initialize();
    await completeBundleLoad();
    await settled;

    const requested = fetchMock.mock.calls.map(([input]) => input.toString());
    expect(requested).toContain(`${SAME_ORIGIN}/api/plugins`);
    expect(requested).toContain(
      `${SAME_ORIGIN}/api/plugins/demo-layout/bundle.css`,
    );
    expect(requested).not.toContain(
      `${SAME_ORIGIN}/api/plugins/demo-layout/bundle.js`,
    );
  });

  test('registers the bundle exports once the browser reports the load', async () => {
    stubInventory();
    const registry = new PluginRegistry();
    registry.setApiBase(SAME_ORIGIN);
    const settled = registry.initialize();
    await completeBundleLoad(() => {
      (window as any).__station_ai_plugins = {
        'demo-layout': { components: { 'demo-pane': () => null } },
      };
    });
    // The exports read must happen after the script evaluated, not before it
    // was appended. It must ALSO not happen after the load was reported --
    // that is archive#4302's late-bundle window, pinned in
    // `PluginRegistry.late-bundle.test.ts`.
    expect(await settled).toBe('ready');
    expect(registry.hasLayout('demo-pane')).toBe(true);
  });

  test('a refused bundle response fails the plugin, and the element stays put', async () => {
    stubInventory();
    const registry = new PluginRegistry();
    registry.setApiBase(SAME_ORIGIN);
    const settled = registry.reload();
    (await awaitPluginScript()).dispatchEvent(new Event('error'));

    expect(await settled).toBe('degraded');
    expect(registry.getLoadStatus().failedPluginNames).toEqual(['demo-layout']);
    // Deliberately NOT removed. Removing a `<script src>` does not cancel its
    // pending fetch or its evaluation, so removal cannot mean "this will not
    // run" -- it would only hide a load still in flight. The reload sweep
    // clears `[data-station-plugin]`, which is what actually tidies up.
    expect(pluginScript()).not.toBe(null);
  });
});

describe('Desktop installed plugin delivery', () => {
  test.each([true, false])(
    'device activity follows desktop admission and is revoked on a Station switch (supported=%s)',
    async (supported) => {
      vi.stubGlobal('__TAURI_INTERNALS__', {
        convertFileSrc: () => 'station-plugin://localhost/',
      });
      vi.stubGlobal('__STATION_PLUGIN_CAPABILITY__', 'C'.repeat(43));
      stubInventory();
      const registry = new PluginRegistry(
        Promise.resolve({
          platform: 'tauri',
          activatePlugin: (plugin, apiBase, signal) =>
            activateDesktopPlugin(plugin, apiBase, signal, {
              id: 'audio-input-activity',
              reason: 'test',
              state: supported ? 'permission-required' : 'unsupported',
            }),
        }),
      );
      registry.setApiBase('http://127.0.0.1:43123');
      const loaded = registry.reload();
      const css = await vi.waitFor(() => {
        const link = document.head.querySelector('link[data-station-plugin]');
        if (!link) throw new Error('Missing stylesheet');
        return link;
      });
      css.dispatchEvent(new Event('load'));
      const activate = vi.fn();
      await completeBundleLoad(() => {
        window.__station_ai_plugins = { 'demo-layout': { activate } };
      });
      expect(await loaded).toBe('ready');
      expect(activate).toHaveBeenCalledTimes(1);
      const context = activate.mock.calls[0][0];
      expect(!!context.audioActivity).toBe(supported);
      registry.setApiBase('http://127.0.0.1:43124');
      if (supported)
        expect(
          await context.audioActivity.watch(
            new AbortController().signal,
            vi.fn(),
          ),
        ).toBe('stopped');
    },
  );

  test.each(['station-plugin://localhost', 'http://station-plugin.localhost'])(
    'loads installed CSS and JavaScript through %s without a nonce',
    async (protocolOrigin) => {
      const convertFileSrc = vi.fn(() => `${protocolOrigin}/`);
      vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
      vi.stubGlobal('__STATION_PLUGIN_CAPABILITY__', 'C'.repeat(43));
      const marker = document.createElement('script');
      marker.nonce = 'shell-only-nonce';
      marker.setAttribute('data-station-csp-nonce', '');
      document.head.appendChild(marker);
      const fetchMock = stubInventory();
      const registry = new PluginRegistry(
        Promise.resolve({ platform: 'tauri' }),
      );
      registry.setApiBase('http://127.0.0.1:43123');
      const settled = registry.reload();
      const css = await vi.waitFor(() => {
        const link = document.head.querySelector<HTMLLinkElement>(
          'link[data-station-plugin]',
        );
        if (!link) throw new Error('Desktop stylesheet was not appended');
        return link;
      });
      expect(css.href).toBe(
        `${protocolOrigin}/api/plugins/demo-layout/bundle.css?port=43123&capability=${'C'.repeat(43)}`,
      );
      expect(css.referrerPolicy).toBe('no-referrer');
      css.dispatchEvent(new Event('load'));
      const script = await completeBundleLoad(() => {
        Object.assign(window, {
          __station_ai_plugins: {
            'demo-layout': { components: { 'desktop-pane': () => null } },
          },
        });
      });
      expect(script.src).toBe(
        `${protocolOrigin}/api/plugins/demo-layout/bundle.js?port=43123&capability=${'C'.repeat(43)}`,
      );
      expect(script.referrerPolicy).toBe('no-referrer');
      expect(script.nonce).toBe('');
      expect(script.getAttribute('nonce')).toBeNull();
      expect(script.textContent).toBe('');
      expect(await settled).toBe('ready');
      expect(registry.hasLayout('desktop-pane')).toBe(true);
      expect(convertFileSrc).toHaveBeenCalledWith('', 'station-plugin');
      expect(fetchMock.mock.calls.map(([input]) => input.toString())).toEqual([
        'http://127.0.0.1:43123/api/plugins',
      ]);
      // Drafts have a different byte/authorization contract and stay refused.
      expect(await registry.executesBundlesInProcess()).toBe(false);
    },
  );

  test.each([undefined, '', 'short', 'x'.repeat(44)])(
    'refuses installed assets without a valid launch capability (%s)',
    async (capability) => {
      vi.stubGlobal('__STATION_PLUGIN_CAPABILITY__', capability);
      const convertFileSrc = vi.fn(() => 'station-plugin://localhost/');
      vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
      stubInventory();
      const registry = new PluginRegistry(
        Promise.resolve({ platform: 'tauri' }),
      );
      registry.setApiBase('http://127.0.0.1:43123');
      expect(await registry.reload()).toBe('degraded');
      expect(registry.getLoadStatus().failedPluginNames).toEqual([
        'demo-layout',
      ]);
      expect(document.head.querySelector('[data-station-plugin]')).toBeNull();
      expect(convertFileSrc).not.toHaveBeenCalled();
    },
  );

  test.each([
    [SAME_ORIGIN, false],
    [SAME_ORIGIN, true],
    ['http://127.0.0.1:43123', false],
    ['http://127.0.0.1:43123', true],
  ] as const)(
    'refuses Desktop draft execution on %s with remote consent %s before loading assets',
    async (apiBase, allowRemoteBundles) => {
      const convertFileSrc = vi.fn(() => 'station-plugin://localhost/');
      vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
      const fetchMock = stubInventory();
      const registry = new PluginRegistry(
        Promise.resolve({ platform: 'tauri' }),
      );
      registry.setApiBase(apiBase, 'local', {
        allowRemoteBundles,
      });
      await expect(
        registry.loadDraftBundle({
          bundleUrl: `${apiBase}/api/plugin-drafts/project/revision/bundle.js`,
          cssUrl: `${apiBase}/api/plugin-drafts/project/revision/bundle.css`,
          registrationKey: 'desktop-draft',
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow('Plugin drafts do not run on this connection.');
      expect(convertFileSrc).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(document.querySelector('[data-station-plugin-draft]')).toBeNull();
    },
  );

  test.each(['http://localhost:43123', 'http://127.0.0.1:43123/foreign'])(
    'does not turn %s into supervised Desktop authority',
    async (apiBase) => {
      const convertFileSrc = vi.fn();
      vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
      stubInventory();
      const registry = new PluginRegistry(
        Promise.resolve({ platform: 'tauri' }),
      );
      registry.setApiBase(apiBase, apiBase, { allowRemoteBundles: true });
      expect(await registry.reload()).toBe('degraded');
      expect(convertFileSrc).not.toHaveBeenCalled();
      expect(pluginScript()).toBeNull();
    },
  );
});

describe('Desktop delivery for a host-enrolled Station on this computer (#6019)', () => {
  const PINNED = 'https://127.0.0.1:43125';
  const capability = 'C'.repeat(43);

  test('loads installed CSS and JavaScript through the pinned transport, with no device grant', async () => {
    const convertFileSrc = vi.fn(() => 'station-plugin://localhost/');
    vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
    vi.stubGlobal('__STATION_PLUGIN_CAPABILITY__', capability);
    const fetchMock = stubInventory();
    const activatePlugin = vi.fn();
    const registry = new PluginRegistry(
      Promise.resolve({ platform: 'tauri', activatePlugin }),
    );
    // The saved Station is not this desktop's supervised service, and no
    // remote-bundle consent was given.
    registry.setApiBase(PINNED, 'this-computer', {
      remoteProfile: true,
      pinnedLocal: true,
    });
    const settled = registry.reload();
    const css = await vi.waitFor(() => {
      const link = document.head.querySelector<HTMLLinkElement>(
        'link[data-station-plugin]',
      );
      if (!link) throw new Error('Pinned stylesheet was not appended');
      return link;
    });
    expect(css.href).toBe(
      `station-plugin://localhost/api/plugins/demo-layout/bundle.css?port=43125&transport=pinned&capability=${capability}`,
    );
    css.dispatchEvent(new Event('load'));
    const activate = vi.fn();
    const script = await completeBundleLoad(() => {
      window.__station_ai_plugins = {
        'demo-layout': {
          activate,
          components: { 'pinned-pane': () => createElement('div') },
        },
      };
    });
    expect(script.src).toBe(
      `station-plugin://localhost/api/plugins/demo-layout/bundle.js?port=43125&transport=pinned&capability=${capability}`,
    );
    expect(script.textContent).toBe('');
    expect(await settled).toBe('ready');
    expect(registry.hasLayout('pinned-pane')).toBe(true);
    // The webview fetched only the inventory, through the native broker;
    // the bundle bytes came through the desktop host.
    expect(fetchMock.mock.calls.map(([input]) => input.toString())).toEqual([
      `${PINNED}/api/plugins`,
    ]);
    // No device ports: the plugin is activated as any other, not as a
    // supervised local bundle.
    expect(activatePlugin).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledWith({ apiBase: PINNED });
    // Drafts stay refused on the desktop.
    expect(await registry.executesBundlesInProcess()).toBe(false);
  });

  test('this desktop’s own Station keeps its plain origin and device ports after the cutover', async () => {
    const convertFileSrc = vi.fn(() => 'station-plugin://localhost/');
    vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
    vi.stubGlobal('__STATION_PLUGIN_CAPABILITY__', capability);
    stubInventory();
    const activatePlugin = vi.fn();
    const registry = new PluginRegistry(
      Promise.resolve({ platform: 'tauri', activatePlugin }),
    );
    // The owned local profile: not remote, host-enrolled, plain endpoint.
    registry.setApiBase('http://127.0.0.1:43123', 'local', {
      pinnedLocal: true,
    });
    const settled = registry.reload();
    const css = await vi.waitFor(() => {
      const link = document.head.querySelector<HTMLLinkElement>(
        'link[data-station-plugin]',
      );
      if (!link) throw new Error('Stylesheet was not appended');
      return link;
    });
    expect(css.href).toBe(
      `station-plugin://localhost/api/plugins/demo-layout/bundle.css?port=43123&transport=pinned&capability=${capability}`,
    );
    css.dispatchEvent(new Event('load'));
    const script = await completeBundleLoad(() => {
      window.__station_ai_plugins = {
        'demo-layout': {
          components: { 'owned-pane': () => createElement('div') },
        },
      };
    });
    expect(script.src).toBe(
      `station-plugin://localhost/api/plugins/demo-layout/bundle.js?port=43123&transport=pinned&capability=${capability}`,
    );
    expect(await settled).toBe('ready');
    // The device ports it had before the cutover.
    expect(activatePlugin).toHaveBeenCalledTimes(1);
  });

  test.each([
    // An ordinary remote profile on an HTTPS loopback origin.
    [PINNED, { remoteProfile: true, pinnedLocal: false }],
    // The pinned flag on an origin that is not an enrolled loopback origin.
    ['https://example.com:43125', { remoteProfile: true, pinnedLocal: true }],
    ['https://localhost:43125', { remoteProfile: true, pinnedLocal: true }],
    ['http://127.0.0.1:43125', { remoteProfile: true, pinnedLocal: true }],
  ] as const)(
    'keeps %s with %o behind remote consent and loads nothing',
    async (apiBase, options) => {
      const convertFileSrc = vi.fn(() => 'station-plugin://localhost/');
      vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
      vi.stubGlobal('__STATION_PLUGIN_CAPABILITY__', capability);
      const fetchMock = stubInventory();
      const registry = new PluginRegistry(
        Promise.resolve({ platform: 'tauri' }),
      );
      registry.setApiBase(apiBase, 'saved', options);
      expect(await registry.reload()).toBe('degraded');
      expect(registry.getLoadStatus().failure).toBe('remote-isolation');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(convertFileSrc).not.toHaveBeenCalled();
      expect(document.head.querySelector('[data-station-plugin]')).toBeNull();
    },
  );

  test('never names the pinned transport for a supervised or unflagged origin', async () => {
    const convertFileSrc = vi.fn(() => 'station-plugin://localhost/');
    vi.stubGlobal('__TAURI_INTERNALS__', { convertFileSrc });
    vi.stubGlobal('__STATION_PLUGIN_CAPABILITY__', capability);
    stubInventory();
    // A local (non-remote) profile on the HTTPS origin without the flag:
    // the supervised path refuses an HTTPS origin.
    const registry = new PluginRegistry(Promise.resolve({ platform: 'tauri' }));
    registry.setApiBase(PINNED, 'local', { allowRemoteBundles: true });
    expect(await registry.reload()).toBe('degraded');
    expect(registry.getLoadStatus().failedPluginNames).toEqual(['demo-layout']);
    expect(document.head.querySelector('[data-station-plugin]')).toBeNull();
  });

  test('the pinned flag means nothing outside the desktop shell', async () => {
    const fetchMock = stubInventory();
    const registry = new PluginRegistry(
      Promise.resolve({ platform: 'web' as const }),
    );
    registry.setApiBase(PINNED, 'browser', {
      remoteProfile: true,
      pinnedLocal: true,
    });
    await registry.reload();
    expect(
      fetchMock.mock.calls.map(([input]) => input.toString()),
    ).not.toContain(`${PINNED}/api/plugins/demo-layout/bundle.js`);
    expect(document.head.querySelector('[data-station-plugin]')).toBeNull();
  });
});

describe('cross-origin plugin bundles', () => {
  test.each([false, true])(
    'refuses installed bytes even with remote consent %s and a shell nonce',
    async (allowRemoteBundles) => {
      const marker = document.createElement('script');
      marker.nonce = 'tauri-runtime-nonce';
      marker.setAttribute('data-station-csp-nonce', '');
      document.head.appendChild(marker);
      const fetchMock = stubInventory('window.__desktop_bundle_ran = true;');
      const registry = new PluginRegistry(
        Promise.resolve({ platform: 'web' as const }),
      );
      registry.setApiBase(CROSS_ORIGIN, 'local', { allowRemoteBundles });

      expect(await registry.reload()).toBe('degraded');
      expect(registry.getLoadStatus()).toEqual({
        state: 'degraded',
        failedPluginNames: ['demo-layout'],
        failure: 'bundle-load-failure',
      });
      expect(pluginScript()).toBeNull();
      expect(
        fetchMock.mock.calls.map(([input]) => input.toString()),
      ).not.toContain(`${CROSS_ORIGIN}/api/plugins/demo-layout/bundle.js`);
      expect(await registry.executesBundlesInProcess()).toBe(false);
    },
  );

  test('refuses a cross-origin draft URL on an otherwise same-origin connection', async () => {
    stubInventory();
    const registry = new PluginRegistry();
    registry.setApiBase(SAME_ORIGIN);
    expect(await registry.executesBundlesInProcess()).toBe(true);
    await expect(
      registry.loadDraftBundle({
        bundleUrl: `${CROSS_ORIGIN}/draft.js`,
        registrationKey: 'draft',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('Cross-origin plugin bundles are not supported.');
    expect(
      document.querySelector('script[data-station-plugin-draft]'),
    ).toBeNull();
  });
});
