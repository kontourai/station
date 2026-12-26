// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildUiBootstrapScript } from '../commands/lifecycle.js';

// The CLI compiles without the DOM lib; jsdom supplies these at run time.
const page = globalThis as unknown as {
  document: any;
  window: any;
  sessionStorage: any;
  Event: any;
};
const reload = vi.fn();
let storage: unknown;
let visit = 'navigate';
const ask = vi.fn();
const text = () => page.document.getElementById('root').textContent;

const listeners: [string, (event: any) => void, any][] = [];

/** Runs what the page is really sent, in a window whose reload is counted. */
function startPage() {
  const body = buildUiBootstrapScript({}).replace(/^<script>|<\/script>$/g, '');
  const { document, window } = page;
  new Function('document', 'window', 'fetch', body)(
    { currentScript: { remove() {} } },
    {
      document,
      sessionStorage: storage,
      performance: { getEntriesByType: () => [{ type: visit }] },
      location: { reload },
      addEventListener(type: string, listener: () => void, capture: any) {
        listeners.push([type, listener, capture]);
        window.addEventListener(type, listener, capture);
      },
      removeEventListener: window.removeEventListener.bind(window),
    },
    ask,
  );
}
function entryIsLost() {
  const script = page.document.createElement('script');
  script.type = 'module';
  script.setAttribute('src', '/assets/index-1.js');
  page.document.head.append(script);
  script.dispatchEvent(new page.Event('error'));
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  page.sessionStorage.clear();
  storage = page.sessionStorage;
  visit = 'navigate';
  page.document.body.innerHTML = '<div id="root">Station</div>';
  reload.mockClear();
  ask.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
});
afterEach(() => {
  for (const listener of listeners.splice(0))
    page.window.removeEventListener(...listener);
  vi.useRealTimers();
});

test('a lost entry file is said, asked for again, and only then loaded anew', async () => {
  startPage();
  entryIsLost();
  expect(text()).toBe('Waiting for the connection. Station opens by itself.');
  await pass(60_000);
  const asked = ask.mock.calls.length;
  expect(asked).toBeGreaterThan(3);
  expect(asked).toBeLessThan(12);
  expect(reload).not.toHaveBeenCalled();
  ask.mockResolvedValue({ ok: true, status: 200 });
  await pass(30_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('the network coming back asks at once, and once', async () => {
  startPage();
  entryIsLost();
  await pass(10_000);
  ask.mockClear();
  ask.mockResolvedValue({ ok: true, status: 200 });
  page.window.dispatchEvent(new page.Event('online'));
  await pass(60_000);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('a file that is gone belongs to an older version: the page loads anew', async () => {
  ask.mockResolvedValue({ ok: false, status: 404 });
  startPage();
  entryIsLost();
  await pass(500);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('a page that keeps failing with a good connection says so instead of reloading for ever', async () => {
  ask.mockResolvedValue({ ok: true, status: 200 });
  for (let start = 0; start < 4; start += 1) {
    startPage();
    entryIsLost();
    await pass(500);
  }
  expect(reload).toHaveBeenCalledTimes(3);
  expect(text()).toContain('although the connection works.');
  page.document.querySelector('button').click();
  expect(reload).toHaveBeenCalledTimes(4);
  reload.mockClear();
  await pass(120_000);
  expect(reload).not.toHaveBeenCalled();
});

test('without storage to count in, it reloads once and never a second round', async () => {
  storage = {
    getItem() {
      throw new Error('storage is blocked');
    },
  };
  ask.mockResolvedValue({ ok: false, status: 404 });
  startPage();
  entryIsLost();
  await pass(500);
  expect(reload).toHaveBeenCalledTimes(1);

  visit = 'reload';
  startPage();
  entryIsLost();
  await pass(120_000);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(text()).toContain('although the connection works.');
});

test('once the app runs, the page leaves every failure to it', async () => {
  startPage();
  page.window.dispatchEvent(new page.Event('stationEntryRuns'));
  entryIsLost();
  await pass(5_000);
  expect(ask).not.toHaveBeenCalled();
  expect(text()).toBe('Station');
});
