import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { build, type InlineConfig } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { offlineShell } from '../../../scripts/vite-offline-shell';
import { trackTempDirs } from '../../../src-server/__test-utils__/temp-dirs';

declare global {
  interface Window {
    connections: ReturnType<
      typeof import('@kontourai/station-connect').useConnections
    >;
    fixtureMounted?: boolean;
    liveNonceRan?: boolean;
    holdReconnectOnline?: boolean;
    reconnectOnlineObserved?: boolean;
    reading: typeof import('../lib/offlineReading') &
      typeof import('../lib/offlineReadingShelf');
    openWarm: () => Promise<{ decoder: string }>;
    openDock: (size: 'half' | 'full') => void;
    persistRequests?: number;
    workerChanged?: boolean;
  }
}

const ROOT = path
  .resolve(import.meta.dirname, '../../..')
  .replaceAll('\\', '/');
const temp = trackTempDirs({ base: path.join(ROOT, 'node_modules/.cache') });
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let server: ReturnType<typeof createServer>;
let origin: string;
let readerAsset: string;
let navigationFailure: 'disconnect' | 'unavailable' | undefined;
/** Runs before the worker's own code, to slow down what it stands on. */
let beforeWorker = '';
/** Files the server begins and never ends. */
let stopsHalfway: RegExp | undefined;
const requests: { path: string; cookie?: string }[] = [];
let selectUpdatedBuild: (updated: boolean) => void;
beforeAll(async () => {
  mkdirSync(path.join(ROOT, 'node_modules/.cache'), { recursive: true });
  const root = temp('offline-reading-browser-');
  writeFileSync(
    path.join(root, 'index.html'),
    '<head><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"><meta name="station-build-version" content="1"><meta name="station-build-commit" content="test-build"></head><body><div id="root"></div><script type="module" src="/main.tsx"></script></body>',
  );
  writeFileSync(
    path.join(root, 'main.tsx'),
    `
    import React,{useEffect,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {OfflineReadingBoundary} from '${ROOT}/src-ui/src/components/OfflineReadingBoundary';
    import {ReloadQuestion} from '${ROOT}/src-ui/src/components/ReloadQuestion';
    import {WebOfflineShell} from '${ROOT}/src-ui/src/components/WebOfflineShell';
    import {Button} from '${ROOT}/src-ui/src/components/Button';
    import '${ROOT}/src-ui/src/index.css';
    import {useMobileVisualViewport} from '${ROOT}/src-ui/src/hooks/useMobileVisualViewport';
    import {OfflineReadingRow} from '${ROOT}/src-ui/src/views/settings/OfflineReadingSection';
    import * as reading from '${ROOT}/src-ui/src/lib/offlineReading';
    import * as shelf from '${ROOT}/src-ui/src/lib/offlineReadingShelf';
    window.reading={...shelf,...reading};
    window.openWarm=()=>import('./warm-surface');
    import {ConnectionsProvider,useConnections} from '@kontourai/station-connect';
    function Probe(){window.connections=useConnections(); useEffect(()=>{window.fixtureMounted=true},[]); return null;}
    // App's and DockShell's markup and class names. The stylesheets, notices and
    // visual viewport are real; the dock's providers and controls are not here.
    function Dock({size}){
      const {style}=useMobileVisualViewport();
      return <div className="app app--with-sidebar"><div className="app__main">
        <header className="app-toolbar">Station</header>
        <main className="main-content"/>
        <section aria-label="Dock" className={'chat-dock chat-dock--bottom'+(size==='full'?' is-maximized':'')} style={{...style,height:'190px'}}>
          <div className="chat-dock__header"><Button>Restore</Button></div>
        </section>
      </div></div>;
    }
    function Workspace(){
      const [dock,setDock]=useState();
      window.openDock=setDock;
      return dock ? <Dock size={dock}/> : <main className="app" style={{padding:'var(--k-space-4)'}}>
        <h1>Live app</h1>
        <OfflineReadingRow/>
        <Button style={{marginTop:'auto',alignSelf:'end'}}>Link chat</Button>
      </main>;
    }
    function App(){return <><WebOfflineShell/><ReloadQuestion/><OfflineReadingBoundary><QueryClientProvider client={new QueryClient()}>
      <Workspace/>
    </QueryClientProvider></OfflineReadingBoundary></>}
    createRoot(document.getElementById('root')).render(<ConnectionsProvider defaultUrl={location.origin}><Probe/><App/></ConnectionsProvider>);

  `,
  );
  const fixture = `
    import {useConnections} from '${ROOT}/packages/connect/src/react/ConnectionsContext';
    export {ConnectionsProvider,useConnections} from '${ROOT}/packages/connect/src/react/ConnectionsContext';
    export const useConnectionStatus=()=>({status:'connected'});
    export const usePlatformProfile=()=>({isTauri:false});
    export const useAuthorityPersistence=()=>({namespace:'authority-a'});
    export function useHostRequestAuthorityScope(){const {captureCredentialEvidence}=useConnections(); const id=captureCredentialEvidence().connectionId; return {isCurrent:()=>id===window.connections.activeConnection.id}}
  `;
  // A lazy surface the worker warms, with a hashed binary it must keep offline.
  writeFileSync(
    path.join(root, 'warm-surface.ts'),
    "import decoderUrl from './decoder.wasm?url'; export const decoder = new URL(decoderUrl, location.href).href;",
  );
  writeFileSync(path.join(root, 'decoder.wasm'), Buffer.alloc(8192, 7));
  const fixturePath = path.join(root, 'connection-fixture.ts');
  writeFileSync(
    fixturePath,
    fixture +
      '\nexport const checkServerHealth = async () => true; export const probeServerConnection = async () => ({ok: true});',
  );
  const buildOptions: InlineConfig = {
    configFile: false,
    define: { 'import.meta.env.PROD': 'true' },
    root,
    publicDir: path.join(ROOT, 'src-ui/public'),
    logLevel: 'silent',
    esbuild: { jsx: 'automatic' },
    resolve: {
      alias: [
        { find: /^@kontourai\/station-connect$/, replacement: fixturePath },
        {
          find: /^.*\/(?:ApiBaseContext|AuthorityPersistenceContext|PlatformProfileContext|serverHealth)(?:\.tsx?)?$/,
          replacement: fixturePath,
        },
      ],
    },
    plugins: [offlineShell({ warmModules: ['warm-surface.ts'] })],
    build: { write: false, minify: false },
  };
  const result = await build(buildOptions);
  if (!('output' in result)) throw new Error('Expected one build output');
  const reader = result.output.find(
    (output) =>
      output.type === 'chunk' &&
      output.facadeModuleId?.endsWith('/OfflineSavedCopies.tsx'),
  );
  if (!reader) throw new Error('Expected a separate saved-copy reader chunk');
  readerAsset = '/' + reader.fileName;
  const initialOutputs = new Map(
    result.output.map((output) => [
      output.fileName,
      Buffer.from(output.type === 'chunk' ? output.code : output.source),
    ]),
  );
  writeFileSync(
    path.join(root, 'index.html'),
    readFileSync(path.join(root, 'index.html'), 'utf8').replace(
      'test-build',
      'updated-build',
    ),
  );
  writeFileSync(
    path.join(root, 'main.tsx'),
    `${readFileSync(path.join(root, 'main.tsx'), 'utf8')}\ndocument.documentElement.dataset.fixtureBuild='updated';`,
  );
  const updated = await build(buildOptions);
  if (!('output' in updated))
    throw new Error('Expected one updated build output');
  const updatedOutputs = new Map(
    updated.output.map((output) => [
      output.fileName,
      Buffer.from(output.type === 'chunk' ? output.code : output.source),
    ]),
  );
  let outputs = initialOutputs;
  selectUpdatedBuild = (updated) => {
    outputs = updated ? updatedOutputs : initialOutputs;
  };
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/' && navigationFailure) {
      if (navigationFailure === 'disconnect') req.socket.destroy();
      else {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end('{"success":false}');
      }
      return;
    }
    requests.push({ path: url.pathname, cookie: req.headers.cookie });
    if (url.pathname === '/api/private') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"secret":"api-secret"}');
      return;
    }
    const name =
      url.pathname === '/' || !path.extname(url.pathname)
        ? 'index.html'
        : url.pathname.slice(1);
    const content =
      outputs.get(name) ??
      (() => {
        try {
          return readFileSync(path.join(ROOT, 'src-ui/public', name));
        } catch {
          return undefined;
        }
      })();
    if (!content) {
      res.writeHead(404);
      res.end('Missing fixture asset');
      return;
    }
    const type = name.endsWith('.js')
      ? 'text/javascript'
      : name.endsWith('.css')
        ? 'text/css'
        : name.endsWith('.json')
          ? 'application/json'
          : name.endsWith('.html')
            ? 'text/html'
            : 'application/octet-stream';
    if (stopsHalfway?.test(url.pathname)) {
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': content.byteLength,
      });
      res.write(content.subarray(0, content.byteLength / 2));
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      ...(name === 'index.html'
        ? {
            'Content-Security-Policy':
              "default-src 'self'; script-src 'self' 'nonce-fresh-request'; style-src 'self' 'unsafe-inline'",
          }
        : {}),
    });
    res.end(
      name === 'index.html'
        ? content
            .toString()
            .replace(
              '<head>',
              '<head><script nonce="fresh-request">window.liveNonceRan=true</script>',
            )
        : name === 'sw.js'
          ? beforeWorker + content.toString()
          : content,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Expected TCP address');
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
}, 60000);
afterAll(async () => {
  await browser?.close();
  if (server)
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

const hitTarget = (button: Element) => {
  const box = button.getBoundingClientRect();
  return button.contains(
    document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
  );
};

/** A reload that somebody presses is always asked about. */
const agreeToReload = (page: Page) =>
  page
    .getByRole('alertdialog', { name: 'Reload Station?' })
    .getByRole('button', { name: 'Reload', exact: true })
    .click();

/** Install a new build's worker behind an open page. */
async function offerUpdate(page: Page) {
  await page.goto(origin);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  selectUpdatedBuild(true);
  await page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistration())!.update(),
  );
  const reload = page.getByRole('button', {
    name: 'Reload to update',
    exact: true,
  });
  await reload.waitFor({ state: 'visible' });
  return reload;
}

test('a real worker update and offline-reading action coexist and reload the new build', async () => {
  const context = await browser.newContext({
    viewport: { width: 320, height: 740 },
    hasTouch: true,
  });
  context.setDefaultTimeout(5000);
  try {
    const page = await context.newPage();
    const reload = await offerUpdate(page);
    const link = page.getByRole('button', { name: 'Link chat' });
    // The row's switch is the last control before the button in the corner.
    await page
      .getByRole('switch', { name: 'Read chats without a connection' })
      .press('Tab');
    expect(await link.evaluate((el) => el.matches(':focus-visible'))).toBe(
      true,
    );
    expect(await link.evaluate(hitTarget)).toBe(true);
    await context.setOffline(true);
    const read = page.getByRole('button', {
      name: 'Read saved copies',
      exact: true,
    });
    await read.waitFor({ state: 'visible' });
    expect(await read.evaluate(hitTarget)).toBe(true);
    expect(await reload.evaluate(hitTarget)).toBe(true);
    expect(await link.evaluate(hitTarget)).toBe(true);
    await read.click();
    await page.getByRole('heading', { name: 'Station is offline' }).waitFor();
    // An open workspace is still behind the reader, so returning is primary.
    expect(
      await page
        .getByRole('button', { name: 'Back to workspace' })
        .getAttribute('class'),
    ).toContain('button--primary');
    expect(
      await page
        .getByRole('button', { name: 'Reconnect' })
        .getAttribute('class'),
    ).not.toContain('button--primary');
    await page.getByRole('button', { name: 'Back to workspace' }).click();
    await read.waitFor({ state: 'visible' });
    await context.setOffline(false);
    await read.waitFor({ state: 'hidden' });
    await reload.click();
    await agreeToReload(page);
    await page.waitForFunction(
      () => document.documentElement.dataset.fixtureBuild === 'updated',
    );
    expect(
      await page
        .locator('meta[name="station-build-commit"]')
        .getAttribute('content'),
    ).toBe('updated-build');
    expect(await reload.count()).toBe(0);
  } finally {
    await context.close();
    selectUpdatedBuild(false);
  }
});

test('a page that already loaded the new build is not asked to reload when its worker arrives', async () => {
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.addInitScript(() =>
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        window.workerChanged = true;
      }),
    );
    selectUpdatedBuild(true);
    await page.reload();
    await page.waitForFunction(() => window.workerChanged);
    expect(
      await page.evaluate(() => document.documentElement.dataset.fixtureBuild),
    ).toBe('updated');
    // Longer than the page needs to compare itself with the served one.
    await page.waitForTimeout(1000);
    expect(
      await page.getByRole('button', { name: 'Reload to update' }).count(),
    ).toBe(0);
  } finally {
    await context.close();
    selectUpdatedBuild(false);
  }
});

test('an open dock on a phone turned sideways keeps both notices usable and gives their room to the keyboard', async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  context.setDefaultTimeout(5000);
  try {
    const page = await context.newPage();
    const reload = await offerUpdate(page);
    await context.setOffline(true);
    const read = page.getByRole('button', {
      name: 'Read saved copies',
      exact: true,
    });
    await read.waitFor({ state: 'visible' });
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-top', '24px');
      window.openDock('full');
    });
    await page.setViewportSize({ width: 740, height: 390 });
    expect(
      await page.evaluate(
        () => matchMedia('(max-height: 540px) and (pointer: coarse)').matches,
      ),
    ).toBe(true);

    const dock = page.getByRole('region', { name: 'Dock' });
    const edges = () =>
      dock.evaluate((el) => {
        const { top, bottom } = el.getBoundingClientRect();
        return { top: Math.round(top), bottom: Math.round(bottom) };
      });
    const showKeyboard = (visibleHeight: number) =>
      page.evaluate((height) => {
        Object.defineProperty(window.visualViewport, 'height', {
          configurable: true,
          value: height,
        });
        window.visualViewport!.dispatchEvent(new Event('resize'));
      }, visibleHeight);
    const noticesEnd = await read.evaluate((button) =>
      Math.round(button.closest('aside')!.getBoundingClientRect().bottom),
    );
    for (const size of ['full', 'half'] as const) {
      await page.evaluate((next) => window.openDock(next), size);
      await expect.poll(edges).toEqual({ top: noticesEnd, bottom: 390 });
      for (const action of [
        reload,
        read,
        dock.getByRole('button', { name: 'Restore' }),
      ])
        expect(await action.evaluate(hitTarget)).toBe(true);
      await showKeyboard(150);
      await expect.poll(edges).toEqual({ top: 24, bottom: 150 });
      await showKeyboard(390);
    }
    // Older engines position fixed children from a size container.
    await page.locator('.app__main').evaluate((el) => {
      el.style.contain = 'layout';
    });
    await expect.poll(edges).toEqual({ top: noticesEnd, bottom: 390 });

    await context.setOffline(false);
    await read.waitFor({ state: 'hidden' });
    await reload.click();
    await agreeToReload(page);
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.fixtureBuild === 'updated' &&
        window.fixtureMounted,
    );
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-top', '24px');
      window.openDock('half');
    });
    await expect.poll(edges).toEqual({ top: 24, bottom: 390 });
  } finally {
    await context.close();
    selectUpdatedBuild(false);
  }
}, 30000);

test('opt-in text survives an offline reload under CSP, stays read-only, and clears on request', async () => {
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  try {
    await context.addInitScript(() => {
      // Count the opt-in's storage-persistence requests; the browser's
      // own answer on a test origin is not under test.
      window.persistRequests = 0;
      Object.defineProperty(navigator.storage, 'persist', {
        value: async () => {
          window.persistRequests = (window.persistRequests ?? 0) + 1;
          return false;
        },
      });
      window.addEventListener(
        'online',
        (event) => {
          if (!window.holdReconnectOnline) return;
          event.stopImmediatePropagation();
          window.reconnectOnlineObserved = true;
        },
        { capture: true },
      );
    });
    await context.addCookies([
      { name: 'private-cookie', value: 'not-for-cache', url: origin },
    ]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => {
      errors.push(error.message);
    });
    await page.goto(origin);
    await page
      .getByRole('switch', { name: 'Read chats without a connection' })
      .waitFor();
    expect(await page.getByRole('main').count()).toBe(1);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    // A first offline visit needs the reader even with Save-Data. Verify
    // the worker has it before the page has ever requested its code.
    expect(
      await page.evaluate(
        async (path) => ({
          cached: !!(await caches.match(path)),
          requested: performance.getEntriesByName(
            new URL(path, location.href).href,
          ).length,
        }),
        readerAsset,
      ),
    ).toEqual({ cached: true, requested: 0 });
    expect(await page.getByRole('switch').getAttribute('aria-checked')).toBe(
      'false',
    );
    expect(await page.evaluate(() => window.persistRequests)).toBe(0);
    await page.getByRole('switch').click();
    await expect
      .poll(() => page.getByRole('switch').getAttribute('aria-checked'))
      .toBe('true');
    expect(await page.evaluate(() => window.persistRequests)).toBe(1);
    await page.evaluate(async () => {
      const reading = (window as any).reading;
      await reading.saveOfflineReading(
        'authority-a',
        'conversation-a',
        [
          {
            sequence: 1,
            event: {
              method: 'turn.started',
              turnId: 't',
              prompt: 'Remember this prompt',
              ambientContext: 'private ambient',
              metadata: { token: 'secret' },
            },
          },
          {
            sequence: 2,
            event: {
              method: 'content.text-delta',
              turnId: 't',
              delta: 'Saved answer',
              itemId: 'a',
            },
          },
          {
            sequence: 3,
            event: {
              method: 'tool.started',
              turnId: 't',
              arguments: 'tool-secret',
            },
          },
        ],
        () => true,
      );
    });
    expect(
      await page.evaluate(() => fetch('/api/private').then((r) => r.json())),
    ).toEqual({ secret: 'api-secret' });
    const before = await page.evaluate(
      () => window.connections.captureCredentialEvidence()!.generation,
    );
    await page.evaluate(() => {
      const c = window.connections;
      c.recordEndpointFailure(c.activeConnection!.id, 'unreachable');
    });
    await expect
      .poll(() =>
        page.evaluate(
          () => window.connections.captureCredentialEvidence()!.generation,
        ),
      )
      .toBeGreaterThan(before);
    expect(
      await page.evaluate(async () =>
        window.reading.readOfflineReading('authority-a'),
      ),
    ).toMatchObject({
      enabled: true,
      copies: [{ conversationId: 'conversation-a' }],
    });
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Read saved copies' }).click();
    await page.getByText('Chat conversation-a', { exact: true }).waitFor();
    expect(await page.getByRole('main').count()).toBe(1);
    await page.reload();
    await page.getByRole('heading', { name: 'Station is offline' }).waitFor();
    expect(await page.getByRole('main').count()).toBe(1);
    await page.getByText('Chat conversation-a', { exact: true }).click();
    await page.getByText('Saved answer', { exact: true }).waitFor();
    expect(await page.getByRole('textbox').count()).toBe(0);
    expect(await page.getByText(/Read-only copy saved/).count()).toBe(1);
    expect(await page.locator('body').textContent()).not.toMatch(
      /tool-secret|private ambient/,
    );
    expect(await page.evaluate(() => window.liveNonceRan)).toBeUndefined();
    // Settings and the reader both subscribe. Deny shelf reads until the
    // reader reports the error. A storage error must not leave a
    // previously expanded transcript readable, even without a network.
    await page.evaluate(() => {
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = new Proxy(original, {
        apply(target, database, args) {
          if (
            database.name === 'station-offline-reading' &&
            args[1] === 'readonly'
          ) {
            throw new DOMException('Storage unavailable', 'InvalidStateError');
          }
          return Reflect.apply(target, database, args);
        },
      });
      window.addEventListener(
        'restore-storage',
        () => {
          IDBDatabase.prototype.transaction = original;
        },
        { once: true },
      );
      window.dispatchEvent(new Event('station:offline-reading-changed'));
    });
    const reader = page.locator('.offline-reading');
    const unavailable = reader.getByText('Offline storage is unavailable.');
    try {
      await unavailable.waitFor();
      expect(
        await reader.getByText('Saved answer', { exact: true }).count(),
      ).toBe(0);
      expect(
        await reader.getByText('Chat conversation-a', { exact: true }).count(),
      ).toBe(0);
    } finally {
      await page.evaluate(() =>
        window.dispatchEvent(new Event('restore-storage')),
      );
    }
    // Restoring access does not emit a change event. Retry must re-read the
    // local shelf without reconnecting, reloading or clearing it.
    const retry = reader.getByRole('button', { name: 'Retry' });
    await retry.focus();
    await retry.press('Enter');
    await reader.getByText('Chat conversation-a', { exact: true }).click();
    await reader.getByText('Saved answer', { exact: true }).waitFor();
    expect(await unavailable.count()).toBe(0);
    const keys = await page.evaluate(async () =>
      Promise.all(
        (await caches.keys()).map(async (name) => ({
          name,
          urls: (await (await caches.open(name)).keys()).map(
            (r) => new URL(r.url).pathname,
          ),
        })),
      ),
    );
    expect(keys.flatMap((k) => k.urls)).not.toContain('/api/private');
    expect(keys.flatMap((k) => k.urls)).not.toContain('/');
    expect(keys.flatMap((k) => k.urls)).toContain('/offline.html');
    expect(
      requests
        .filter((r) => r.path === '/offline-shell.json')
        .every((r) => !r.cookie),
    ).toBe(true);
    expect(errors).toEqual([]);
    await reader
      .getByRole('button', { name: 'Clear copies and stop saving' })
      .click();
    await page.getByText('Saved copies cleared.', { exact: true }).waitFor();
    await page.reload();
    await page.getByText(/No saved copies/).waitFor();
    await page.waitForFunction(() => window.fixtureMounted);
    expect(
      await page.evaluate(
        () => !!document.querySelector('meta[name="station-offline-shell"]'),
      ),
    ).toBe(true);
    expect(await page.evaluate(() => window.liveNonceRan)).toBeUndefined();
    // Chromium restores pages before workers. Hold its online notification
    // until both transports are restored, then deliver it to the real owner.
    await page.evaluate(() => {
      window.holdReconnectOnline = true;
      window.reconnectOnlineObserved = false;
    });
    await context.setOffline(false);
    await page.waitForFunction(() => window.reconnectOnlineObserved);
    await Promise.all([
      page.waitForEvent('framenavigated', {
        predicate: (frame) => frame === page.mainFrame(),
      }),
      page.evaluate(() => {
        window.holdReconnectOnline = false;
        window.dispatchEvent(new Event('online'));
      }),
    ]);
    await page.waitForLoadState('domcontentloaded');
    expect(
      await page.evaluate(() => ({
        offlineShell: !!document.querySelector(
          'meta[name="station-offline-shell"]',
        ),
        liveNonceRan: window.liveNonceRan,
      })),
    ).toEqual({ offlineShell: false, liveNonceRan: true });
    await page.getByRole('heading', { name: 'Live app' }).waitFor();
    expect(await page.getByRole('main').count()).toBe(1);
  } finally {
    await context.close();
  }
}, 30000);

test('the worker waits for a session to warm named chunks anonymously and keeps hashed binaries offline', async () => {
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  try {
    await context.addCookies([
      { name: 'private-cookie', value: 'not-for-cache', url: origin },
    ]);
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    // Chromium's own install check: manifest, icons and a fetch-handling worker.
    const cdp = await context.newCDPSession(page);
    expect(
      (await cdp.send('Page.getAppManifest')).errors.map(
        (error) => error.message,
      ),
    ).toEqual([]);
    expect(
      (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors,
    ).toEqual([]);
    const cached = () =>
      page.evaluate(async () =>
        (
          await Promise.all(
            (
              await caches.keys()
            ).map(async (name) =>
              (
                await (await caches.open(name)).keys()
              ).map((request) => new URL(request.url).pathname),
            ),
          )
        ).flat(),
      );
    const hasWarmChunk = async () =>
      (await cached()).some((url) =>
        /^\/assets\/warm-surface-[\w-]+\.js$/.test(url),
      );
    expect(await cached()).toContain('/offline.html');
    expect(await hasWarmChunk()).toBe(false);
    await page.evaluate(() =>
      navigator.serviceWorker.controller!.postMessage('station:warm-workspace'),
    );
    await expect.poll(hasWarmChunk).toBe(true);
    const warmFetches = requests.filter((request) =>
      request.path.startsWith('/assets/warm-surface-'),
    );
    expect(warmFetches.length).toBeGreaterThan(0);
    expect(warmFetches.every((request) => !request.cookie)).toBe(true);
    const decoder = new URL(
      await page.evaluate(async () => (await window.openWarm()).decoder),
    ).pathname;
    expect(decoder).toMatch(/^\/assets\/decoder-[\w-]+\.wasm$/);
    const online = await page.evaluate(
      async (url) => (await (await fetch(url)).arrayBuffer()).byteLength,
      decoder,
    );
    expect(online).toBe(8192);
    await expect
      .poll(async () => (await cached()).includes(decoder))
      .toBe(true);
    await context.setOffline(true);
    expect(
      await page.evaluate(
        async (url) => (await (await fetch(url)).arrayBuffer()).byteLength,
        decoder,
      ),
    ).toBe(8192);
  } finally {
    await context.close();
  }
});

test('a saved file that is read slowly opens although the network stops halfway', async () => {
  beforeWorker = `{ const read = Cache.prototype.match;
    Cache.prototype.match = async function (...asked) {
      await new Promise((done) => setTimeout(done, 1500));
      return read.apply(this, asked);
    }; }\n`;
  const context = await browser.newContext();
  context.setDefaultTimeout(15_000);
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(() =>
      navigator.serviceWorker.controller!.postMessage('station:warm-workspace'),
    );
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const names = await caches.keys();
            const saved = await (await caches.open(names[0]!)).keys();
            return saved.some(({ url }) => url.includes('/warm-surface-'));
          }),
        { timeout: 20_000 },
      )
      .toBe(true);
    stopsHalfway = /\/warm-surface-/;
    const before = requests.length;
    const opened = await page.evaluate(() =>
      Promise.race([
        window.openWarm().then(({ decoder }) => decoder),
        new Promise<string>((late) => setTimeout(() => late('never'), 8_000)),
      ]),
    );
    expect(opened).toContain('/assets/decoder-');
    // The network was asked, and had begun the file.
    expect(
      requests
        .slice(before)
        .some(({ path: asked }) => stopsHalfway!.test(asked)),
    ).toBe(true);
  } finally {
    stopsHalfway = undefined;
    beforeWorker = '';
    await context.close();
  }
});

test('storage bounds, authority fencing, expiry and clearing prevent stale copies returning', async () => {
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  try {
    const page = await context.newPage();
    await page.goto(origin);

    await page.getByRole('switch').waitFor();
    const result = await page.evaluate(async () => {
      const r = (window as any).reading;
      const binding = r.offlineReadingBinding(
        window.connections.captureCredentialEvidence(),
      );
      const events = (text: string) => [
        {
          sequence: 1,
          event: { method: 'turn.started', turnId: 't', prompt: text },
        },
      ];
      await r.saveOfflineReading(
        'authority-a',
        'off',
        events('not saved'),
        () => true,
      );
      const disabled = await r.readOfflineReading('authority-a');
      await r.configureOfflineReading('authority-a', binding, true, () => true);
      for (let i = 0; i < 25; i++)
        await r.saveOfflineReading(
          'authority-a',
          `c${i}`,
          events('small'),
          () => true,
        );
      const count = (await r.readOfflineReading('authority-a')).copies.length;
      for (let i = 0; i < 25; i++)
        await r.saveOfflineReading(
          'authority-a',
          `big${i}`,
          events('😀'.repeat(200000)),
          () => true,
        );
      const bounded = await r.readOfflineReading('authority-a');
      const serialized = new TextEncoder().encode(
        JSON.stringify(bounded.copies),
      ).length;
      const largest = Math.max(
        ...bounded.copies.map(
          (copy: unknown) =>
            new TextEncoder().encode(JSON.stringify(copy)).length,
        ),
      );
      const foreign = await r.readDeviceOfflineCopies('other-device');
      const oldNow = Date.now;
      Date.now = () => oldNow() + 25 * 60 * 60 * 1000;
      const expired = await r.readOfflineReading('authority-a');
      Date.now = oldNow;
      await r.saveOfflineReading(
        'authority-a',
        'stale',
        events('must not return'),
        () => false,
      );
      const stale = (await r.readOfflineReading('authority-a')).copies.some(
        (c: any) => c.conversationId === 'stale',
      );
      const inFlight = r.saveOfflineReading(
        'authority-a',
        'late',
        events('must not return'),
        () => true,
      );
      await r.clearOfflineReading();
      await inFlight;
      return {
        disabled,
        count,
        serialized,
        largest,
        foreign,
        expired,
        stale,
        cleared: await r.readOfflineReading('authority-a'),
      };
    });
    expect(result.disabled).toEqual({ enabled: false, copies: [] });
    expect(result.count).toBe(20);
    expect(result.serialized).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(result.largest).toBeLessThanOrEqual(256 * 1024);
    expect(result.foreign).toEqual([]);
    expect(result.expired.copies).toEqual([]);
    expect(result.stale).toBe(false);
    expect(result.cleared).toEqual({ enabled: false, copies: [] });
  } finally {
    await context.close();
  }
}, 30000);

test('changing the selected authority clears local text instead of revealing it on return', async () => {
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByRole('switch').waitFor();
    await page.getByRole('switch').click();
    await expect
      .poll(() => page.getByRole('switch').getAttribute('aria-checked'))
      .toBe('true');
    await page.evaluate(async () => {
      await (window as any).reading.saveOfflineReading(
        'authority-a',
        'private-conversation',
        [
          {
            sequence: 1,
            event: {
              method: 'turn.started',
              turnId: 't',
              prompt: 'Private saved text',
            },
          },
        ],
        () => true,
      );
    });
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Read saved copies' }).click();
    await page
      .getByText('Chat private-conversation', { exact: true })
      .waitFor();
    await page.evaluate(() => {
      const c = window.connections;
      c.setCredential(c.activeConnection!.id, 'replacement-credential');
    });
    await page.getByText(/No saved copies/).waitFor();
    await page.evaluate(() => {
      const c = window.connections;
      c.removeCredential(c.activeConnection!.id);
    });
    await page.getByText(/No saved copies/).waitFor();
    expect(
      await page
        .getByText('Chat private-conversation', { exact: true })
        .count(),
    ).toBe(0);
  } finally {
    await context.close();
  }
});

test.each(['disconnect', 'unavailable'] as const)(
  'fallback opens the local reader when the Station route is %s but the browser link stays online',
  async (failure) => {
    const context = await browser.newContext();
    context.setDefaultTimeout(5000);
    try {
      const page = await context.newPage();
      await page.goto(origin);
      await page.getByRole('switch').waitFor();
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await page.getByRole('switch').click();
      await expect
        .poll(() => page.getByRole('switch').getAttribute('aria-checked'))
        .toBe('true');
      await page.evaluate(async () => {
        await (window as any).reading.saveOfflineReading(
          'authority-a',
          'route-offline',
          [
            {
              sequence: 1,
              event: {
                method: 'turn.started',
                turnId: 't',
                prompt: 'Route offline copy',
              },
            },
          ],
          () => true,
        );
      });
      navigationFailure = failure;
      await page.reload();
      expect(await page.evaluate(() => navigator.onLine)).toBe(true);
      await page.getByRole('heading', { name: 'Station is offline' }).waitFor();
      // The reload-time shell has no live workspace behind it: reload is primary.
      expect(
        await page
          .getByRole('button', { name: 'Reconnect' })
          .getAttribute('class'),
      ).toContain('button--primary');
      await page.getByText('Chat route-offline', { exact: true }).click();
      await page.getByText('Route offline copy', { exact: true }).waitFor();
      navigationFailure = undefined;
      await page.getByRole('button', { name: 'Reconnect' }).click();
      await agreeToReload(page);
      await page.getByRole('heading', { name: 'Live app' }).waitFor();
      expect(
        await page.getByText('Route offline copy', { exact: true }).count(),
      ).toBe(0);
    } finally {
      navigationFailure = undefined;
      await context.close();
    }
  },
);
