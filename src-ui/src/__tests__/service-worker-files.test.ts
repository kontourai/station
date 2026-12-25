/**
 * How the web worker (`public/sw.js`) answers for this build's own files when
 * the device's storage or the network misbehaves. The file runs in its own
 * scope, as the browser runs it, with a storage and a network that fail on
 * request. A saved copy is a favour: no fault in it may cost the page.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const ORIGIN = 'https://station.test';
const FILE = '/assets/page-12345678.js';
const SOURCE = readFileSync(
  join(__dirname, '..', '..', 'public', 'sw.js'),
  'utf8',
).replace(
  '/* STATION_OFFLINE_BUILD */ null',
  JSON.stringify({
    version: 'test',
    precache: ['/offline-shell.json'],
    warm: [],
    immutable: '^assets/',
    csp: '',
  }),
);

type Step = () => Promise<unknown>;
const never: Step = () => new Promise(() => {});
const broken: Step = () => Promise.reject(new Error('storage is broken'));

function worker({
  saved = {},
  open,
  match,
  put,
  network,
}: {
  saved?: Record<string, string>;
  open?: Step;
  match?: Step;
  put?: Step;
  network: (Step | string)[];
}) {
  const store = new Map(Object.entries(saved));
  const cache = {
    match: async (key: string) =>
      match
        ? match()
        : store.has(key)
          ? new Response(store.get(key))
          : undefined,
    put: async (key: string, response: Response) => {
      if (put) return put();
      store.set(key, await response.text());
    },
  };
  const answers = [...network];
  const fetch = vi.fn(async (_request: unknown) => {
    const next = answers.shift();
    if (next === undefined) throw new TypeError('network is gone');
    return typeof next === 'string' ? new Response(next) : next();
  });
  const handlers = new Map<string, (event: unknown) => void>();
  runInNewContext(SOURCE, {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        handlers.set(type, handler),
    },
    caches: { open: async () => (open ? open() : cache) },
    URL,
    Response,
    Headers,
    fetch,
    console,
    setTimeout,
    clearTimeout,
  });
  function ask(pathname: string, mode = 'cors') {
    let answer: Promise<Response> | undefined;
    const beside: Promise<unknown>[] = [];
    handlers.get('fetch')!({
      request: {
        method: 'GET',
        url: ORIGIN + pathname,
        mode,
        headers: new Headers(),
      },
      respondWith: (promise: Promise<Response>) => {
        answer = promise;
      },
      waitUntil: (promise: Promise<unknown>) => beside.push(promise),
    });
    if (!answer) throw new Error(`The worker left ${pathname} to the browser`);
    return { text: answer.then((response) => response.text()), beside };
  }
  return { ask, fetch, store };
}

describe('the web worker and this build’s files', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('answers from the saved copy without the network', async () => {
    const { ask, fetch } = worker({ saved: { [FILE]: 'saved' }, network: [] });
    expect(await ask(FILE).text).toBe('saved');
    expect(fetch).not.toHaveBeenCalled();
  });

  test('hands a downloaded file over and saves it beside the answer', async () => {
    const { ask, store } = worker({ network: ['fresh'] });
    const { text, beside } = ask(FILE);
    expect(await text).toBe('fresh');
    await Promise.all(beside);
    expect(store.get(FILE)).toBe('fresh');
  });

  test.each<[string, Parameters<typeof worker>[0]]>([
    ['saving is refused', { put: broken, network: ['fresh'] }],
    ['saving never ends', { put: never, network: ['fresh'] }],
    ['storage cannot be opened', { open: broken, network: ['fresh'] }],
    ['the saved copy cannot be read', { match: broken, network: ['fresh'] }],
    ['storage hangs', { open: never, network: ['fresh'] }],
    ['one download drops', { network: [broken, 'fresh'] }],
  ])('still hands the file over when %s', async (_name, trouble) => {
    const { ask } = worker(trouble);
    const { text, beside } = ask(FILE);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await text).toBe('fresh');
    // A save that fails must not surface as an unhandled rejection either.
    if (trouble.put !== never && trouble.open !== never)
      await expect(Promise.all(beside)).resolves.toBeDefined();
  });

  test('falls back to a slow saved copy when the network is gone', async () => {
    const { ask } = worker({
      match: () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(new Response('saved')), 1_500),
        ),
      network: [],
    });
    const { text } = ask(FILE);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await text).toBe('saved');
  });

  test('asks the network twice at most, then says that it failed', async () => {
    const { ask, fetch } = worker({ network: [] });
    await expect(ask(FILE).text).rejects.toThrow('network is gone');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('keeps a gateway’s own answer when the offline page cannot be read', async () => {
    const unavailable = async () => new Response('starting', { status: 503 });
    const away = worker({ open: broken, network: [unavailable] });
    expect(await away.ask('/projects', 'navigate').text).toBe('starting');
    const kept = worker({
      saved: { '/offline.html': 'offline page' },
      network: [unavailable],
    });
    expect(await kept.ask('/projects', 'navigate').text).toBe('offline page');
  });
});
