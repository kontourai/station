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
import { HIDDEN_TAB_RELEASE_MS } from '../hiddenTabStreams';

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
  /** Opens tabs as a person does: each new one hides the one before it. */
  async function openTabs(count: number, query = '', host?: string) {
    const tabs: Page[] = [];
    for (let i = 0; i < count; i += 1) {
      const previous = tabs.at(-1);
      if (previous) await hideForAWhile(previous);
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
    // The tab in use, and the one hidden tab that keeps its stream.
    await expect.poll(() => fixture.streams()).toBe(2);
    expect(await answered(tabs[0]!, '/status')).toBe(200);
  }, 30_000);

  test('four Task tabs open, and a send and an approval go through', async () => {
    const tabs = await openTabs(4, 'task=1');
    await expect.poll(() => fixture.streams('/events/task')).toBe(1);
    await expect.poll(() => fixture.streams('/events/main')).toBe(2);
    expect(await answered(tabs[3]!, '/send')).toBe(200);
    expect(await answered(tabs[3]!, '/approve')).toBe(200);
    expect(fixture.posts).toEqual(['/send', '/approve']);
  }, 30_000);

  test('a tab that comes back receives what it missed, once', async () => {
    const [first, second] = await openTabs(3);
    await expect.poll(() => fixture.streams()).toBe(2);
    fixture.publish('one');
    fixture.publish('two');
    // The first hidden tab kept its stream; the second gave it up.
    await first!.waitForFunction(() => window.received.length === 2);
    expect(await second!.evaluate(() => window.received)).toEqual([]);
    await setHidden(second!, false);
    await second!.waitForFunction(() => window.received.length === 2);
    fixture.publish('three');
    await second!.waitForFunction(() => window.received.length === 3);
    expect(await second!.evaluate(() => window.received)).toEqual([
      'one',
      'two',
      'three',
    ]);
  }, 30_000);

  test('closing the tab that kept its stream hands the job on', async () => {
    const [first, second] = await openTabs(3);
    await expect.poll(() => fixture.streams()).toBe(2);
    await first!.close();
    fixture.publish('after');
    await second!.waitForFunction(() => window.received.length === 1);
    expect(fixture.streams()).toBe(2);
  }, 30_000);

  test('over plain HTTP elsewhere, hidden tabs release their second stream', async () => {
    const tabs = await openTabs(4, 'task=1', 'station.test');
    expect(await tabs[0]!.evaluate(() => isSecureContext)).toBe(false);
    await expect.poll(() => fixture.streams('/events/task')).toBe(1);
    await expect.poll(() => fixture.streams('/events/main')).toBe(4);
    expect(await answered(tabs[3]!, '/send')).toBe(200);
  }, 30_000);
});
