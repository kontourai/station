// @vitest-environment node

/**
 * #6937: a working tab stays usable however many Station tabs are open.
 *
 * Chromium and a plain Node server speak HTTP/1.1, so the tabs share the
 * browser's real connection pool, not a mock of it. Each page runs the real
 * stream client and release policy. The baseline shows the fault: enough open
 * tabs fill the pool, and a request from a tab already open gets no answer.
 *
 * Headless pages never become hidden, so the test sets `document.hidden` and
 * moves the page's clock past the release delay.
 */
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from '@playwright/test';
import { build } from 'esbuild';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest';
import {
  chromiumIsInstalled,
  chromiumRequired,
} from '../../../../tests/helpers/css-cascade-fixture';
import { HIDDEN_TAB_RELEASE_MS } from '../hiddenTabRules';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../');
/** The longest an answered request may take. A stuck one never returns. */
const ANSWERED_WITHIN_MS = 2_000;

function startServer(bundle: string) {
  const events: string[] = [];
  const open = new Set<{ path: string; response: ServerResponse }>();
  const posts: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://fixture').pathname;
    if (path === '/harness.js') {
      response.setHeader('Content-Type', 'text/javascript');
      response.end(bundle);
    } else if (path.startsWith('/events/')) {
      const stream = { path, response };
      open.add(stream);
      request.on('close', () => open.delete(stream));
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(': open\n\n');
      if (path !== '/events/main') return;
      const applied = Number(request.headers['last-event-id'] ?? 0);
      events
        .slice(applied)
        .forEach((data, at) =>
          response.write(`id: ${applied + at + 1}\ndata: ${data}\n\n`),
        );
    } else if (request.method === 'POST') {
      posts.push(path);
      request.resume();
      request.on('end', () => response.end('{}'));
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end(
        '<!doctype html><script type="module" src="/harness.js"></script>',
      );
    }
  });
  return {
    posts,
    streams: (path = '/events/') =>
      [...open].filter((stream) => stream.path.startsWith(path)).length,
    publish(data: string) {
      events.push(data);
      for (const { path, response } of open)
        if (path === '/events/main')
          response.write(`id: ${events.length}\ndata: ${data}\n\n`);
    },
    async listen() {
      await new Promise<void>((done) =>
        server.listen(0, '127.0.0.1', () => done()),
      );
      return (server.address() as AddressInfo).port;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

const CHROMIUM = chromiumIsInstalled(REPO_ROOT);

// A lane that owns browser suites must not pass this one by skipping it.
if (!CHROMIUM && chromiumRequired())
  test('Playwright Chromium is installed for the hidden-tab suite', () => {
    throw new Error(
      'Playwright Chromium is missing in a lane that requires it: run npm run install:playwright',
    );
  });

describe.skipIf(!CHROMIUM)('hidden tabs over HTTP/1.1 (#6937)', () => {
  let bundle = '';
  let browser: Browser;
  let context: BrowserContext;
  let fixture: ReturnType<typeof startServer>;
  let port = 0;

  beforeAll(async () => {
    const output = await build({
      entryPoints: [
        resolve(import.meta.dirname, 'fixtures/hiddenTabHarness.ts'),
      ],
      bundle: true,
      write: false,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      logLevel: 'error',
      define: {
        'process.env.NODE_ENV': '"production"',
        // Vite supplies this in the app.
        'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"production"}',
      },
      loader: { '.css': 'empty' },
    });
    bundle = output.outputFiles[0]!.text;
    browser = await chromium.launch({
      // A second name for this machine, which is not a secure context.
      args: ['--host-resolver-rules=MAP station.test 127.0.0.1'],
    });
  }, 60_000);

  beforeEach(async () => {
    fixture = startServer(bundle);
    port = await fixture.listen();
    context = await browser.newContext();
    await context.addInitScript(() => {
      let hidden = false;
      Object.defineProperty(document, 'hidden', { get: () => hidden });
      Object.defineProperty(document, 'visibilityState', {
        get: () => (hidden ? 'hidden' : 'visible'),
      });
      addEventListener('test-visibility', (event) => {
        hidden = (event as CustomEvent<boolean>).detail;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    });
  });

  afterEach(async () => {
    await context?.close();
    await fixture?.close();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function openTab(query = '', host = '127.0.0.1') {
    const page = await context.newPage();
    const crashed = new Promise<never>((_, reject) => {
      page.once('pageerror', reject);
    });
    await page.clock.install();
    await page.goto(`http://${host}:${port}/?${query}`);
    await Promise.race([crashed, page.waitForFunction(() => 'send' in window)]);
    crashed.catch(() => {});
    return page;
  }
  const setHidden = (page: Page, hidden: boolean) =>
    page.evaluate(
      (detail) => dispatchEvent(new CustomEvent('test-visibility', { detail })),
      hidden,
    );
  async function hideForAWhile(page: Page) {
    await setHidden(page, true);
    await page.clock.fastForward(HIDDEN_TAB_RELEASE_MS);
  }
  /** Opens tabs one right after another: each hides the one before it. */
  async function openTabs(count: number, query = '', host?: string) {
    const tabs: Page[] = [];
    for (let i = 0; i < count; i += 1) {
      const previous = tabs.at(-1);
      if (previous) await setHidden(previous, true);
      tabs.push(await openTab(query, host));
    }
    return tabs;
  }
  async function answered(page: Page, path: string) {
    return Promise.race([
      page.evaluate((target) => window.send(target), path),
      new Promise<'no answer'>((done) =>
        setTimeout(() => done('no answer'), ANSWERED_WITHIN_MS),
      ),
    ]);
  }

  test('without the release, six tabs leave a request with no answer', async () => {
    const tabs = await openTabs(6, 'release=0');
    await expect.poll(() => fixture.streams()).toBe(6);
    expect(await answered(tabs[0]!, '/status')).toBe('no answer');
    expect(fixture.posts).toEqual([]);
  }, 30_000);

  test('six Home tabs: the first one is still answered', async () => {
    const tabs = await openTabs(6);
    // The tab in use, and the one just left.
    await expect.poll(() => fixture.streams()).toBe(2);
    expect(await answered(tabs[0]!, '/status')).toBe(200);
  }, 30_000);

  test('eight Task tabs hidden before their rules have loaded still answer', async () => {
    const tabs = await openTabs(8, 'task=1&early=1');
    // The tab in use holds two. The others let go as they were hidden, and one
    // connects again until that tab has its rules and says it is visible.
    await expect.poll(() => fixture.streams(), { timeout: 10_000 }).toBe(3);
    expect(await answered(tabs[0]!, '/status')).toBe(200);
    expect(await answered(tabs[7]!, '/status')).toBe(200);
  }, 30_000);

  test('four Task tabs open, and a send and an approval go through', async () => {
    const tabs = await openTabs(4, 'task=1');
    // The tab in use and the one just left; the two before them have let go.
    await expect
      .poll(
        async () => ({
          task: fixture.streams('/events/task'),
          main: fixture.streams('/events/main'),
          connected: await Promise.all(
            tabs.map((tab) => tab.evaluate(() => window.connected())),
          ),
        }),
        { timeout: 10_000 },
      )
      .toEqual({ task: 2, main: 2, connected: [false, false, true, true] });
    expect(await answered(tabs[3]!, '/send')).toBe(200);
    expect(await answered(tabs[3]!, '/approve')).toBe(200);
    expect(fixture.posts).toEqual(['/send', '/approve']);
  }, 30_000);

  test('a tab that comes back receives what it missed, once', async () => {
    const [first] = await openTabs(3);
    await expect.poll(() => fixture.streams()).toBe(2);
    fixture.publish('one');
    fixture.publish('two');
    expect(await first!.evaluate(() => window.received)).toEqual([]);
    await setHidden(first!, false);
    await first!.waitForFunction(() => window.received.length === 2);
    fixture.publish('three');
    await first!.waitForFunction(() => window.received.length === 3);
    expect(await first!.evaluate(() => window.received)).toEqual([
      'one',
      'two',
      'three',
    ]);
  }, 30_000);

  test.each([
    { address: '127.0.0.1', locks: true },
    { address: 'station.test', locks: false },
  ])(
    'with every tab hidden, $address keeps one connected, and hands the job on',
    async ({ address, locks }) => {
      const tabs = await openTabs(3, 'task=1', address);
      expect(await tabs[0]!.evaluate(() => 'locks' in navigator)).toBe(locks);
      await hideForAWhile(tabs[2]!);
      const connected = async () => {
        const at = [];
        for (const tab of tabs)
          if (!tab.isClosed())
            at.push(await tab.evaluate(() => window.received.length));
        return at;
      };
      // Tabs without locks call the roll every few seconds, in real time.
      const settled = { timeout: 15_000 };
      await expect.poll(() => fixture.streams(), settled).toBe(1);
      fixture.publish('one');
      await expect.poll(async () => Math.max(...(await connected()))).toBe(1);
      const keeper = (await connected()).indexOf(1);
      await tabs[keeper]!.close();
      // The server may count the closed tab's stream for a moment longer, so
      // this waits for the next tab to take over and read what it missed.
      fixture.publish('two');
      await expect
        .poll(async () => Math.max(...(await connected())), settled)
        .toBe(2);
      await expect.poll(() => fixture.streams(), settled).toBe(1);
    },
    40_000,
  );

  test('200 fast swaps in random order never leave a third tab connected', async () => {
    const tabs = await openTabs(4);
    let inUse = 3;
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const wrong: string[] = [];
    for (let swap = 1; swap <= 200; swap += 1) {
      const next = (inUse + 1 + random(3)) % 4;
      const hide = () => setHidden(tabs[inUse]!, true);
      const show = () => setHidden(tabs[next]!, false);
      const order = random(3);
      if (order === 0) await Promise.all([hide(), show()]);
      else if (order === 1) await Promise.all([show(), hide()]);
      else {
        await hide();
        await show();
      }
      inUse = next;
      // The tab in use and the one just left. Twice, so it has settled.
      let connected: boolean[] = [];
      let settled = 0;
      const until = Date.now() + 1_500;
      while (settled < 2 && Date.now() < until) {
        connected = await Promise.all(
          tabs.map((tab) => tab.evaluate(() => window.connected())),
        );
        const right =
          connected[inUse] === true && connected.filter(Boolean).length === 2;
        settled = right ? settled + 1 : 0;
      }
      if (settled < 2) wrong.push(`${swap}: ${connected.join(' ')}`);
    }
    expect(wrong).toEqual([]);
  }, 150_000);

  test('two windows of Task tabs both stay usable', async () => {
    const windows: Page[][] = [[], []];
    for (let at = 0; at < 6; at += 1) {
      const own = windows[at % 2]!;
      const previous = own.at(-1);
      if (previous) await setHidden(previous, true);
      own.push(await openTab('task=1'));
    }
    await expect.poll(() => fixture.streams()).toBe(4);
    for (const own of windows)
      expect(await answered(own.at(-1)!, '/send')).toBe(200);
  }, 30_000);
});
