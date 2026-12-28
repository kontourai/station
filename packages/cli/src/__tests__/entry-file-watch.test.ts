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
      location: { href: 'http://station.test/', reload },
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
  expect(ask.mock.calls.map(([address]) => address)).toEqual([
    new URL('/assets/index-1.js', page.document.baseURI).href,
    'http://station.test/',
  ]);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('a request that hangs ends, and the network coming back asks again', async () => {
  ask.mockImplementation(
    (_address, { signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('late'))),
      ),
  );
  startPage();
  entryIsLost();
  await pass(500);
  expect(ask).toHaveBeenCalledTimes(1);
  await pass(10_000);
  ask.mockResolvedValue({ ok: true, status: 200 });
  page.window.dispatchEvent(new page.Event('online'));
  await pass(0);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('a file that is gone belongs to an older version: the page loads anew', async () => {
  ask.mockImplementation(async (address) =>
    address.includes('/assets/')
      ? { ok: false, status: 404 }
      : { ok: true, status: 200 },
  );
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
  // Nobody has to press: the network coming back is a chance of its own.
  page.window.dispatchEvent(new page.Event('online'));
  await pass(60_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('failures that keep a distance end as well', async () => {
  ask.mockResolvedValue({ ok: true, status: 200 });
  for (let start = 0; start < 8; start += 1) {
    startPage();
    entryIsLost();
    await pass(41_000);
  }
  expect(reload).toHaveBeenCalledTimes(3);
});

test('without storage to count in, it reloads once and never a second round', async () => {
  storage = {
    getItem() {
      throw new Error('storage is blocked');
    },
  };
  ask.mockResolvedValue({ ok: true, status: 200 });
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

test('a press on the waiting sentence does not stop it: nothing can be lost there', async () => {
  startPage();
  entryIsLost();
  for (const type of ['pointerdown', 'click', 'keydown'])
    page.document
      .querySelector('[role=status]')
      .dispatchEvent(new page.Event(type, { bubbles: true }));
  ask.mockResolvedValue({ ok: true, status: 200 });
  await pass(500);
  expect(reload).toHaveBeenCalledTimes(1);
});

test.each([
  ['before its next request', 0],
  ['while it asks for the page', 1],
])(
  'an app that starts after all, %s, is never reloaded by the watch',
  async (_when, answered) => {
    let answer = (_: unknown) => {};
    ask.mockImplementation(() =>
      ask.mock.calls.length > 1
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve({ ok: true, status: 200 }),
    );
    startPage();
    entryIsLost();
    if (answered) await pass(500);
    expect(ask).toHaveBeenCalledTimes(answered * 2);
    page.window.dispatchEvent(new page.Event('stationEntryRuns'));
    answer({ ok: true, status: 200 });
    await pass(60_000);
    page.window.dispatchEvent(new page.Event('online'));
    await pass(60_000);
    expect(ask).toHaveBeenCalledTimes(answered * 2);
    expect(reload).not.toHaveBeenCalled();
  },
);

test('once the app runs, the page leaves every failure to it', async () => {
  startPage();
  page.window.dispatchEvent(new page.Event('stationEntryRuns'));
  entryIsLost();
  await pass(5_000);
  expect(ask).not.toHaveBeenCalled();
  expect(text()).toBe('Station');
});
