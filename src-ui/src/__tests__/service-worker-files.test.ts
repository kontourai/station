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
  const fetch = vi.fn(async (request: unknown, init?: unknown) => {
    const next = answers.shift();
    if (next === undefined) throw new TypeError('network is gone');
    return typeof next === 'string'
      ? new Response(next)
      : (next as (...asked: unknown[]) => Promise<unknown>)(request, init);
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
    AbortController,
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
    return {
      response: answer,
      text: answer.then((response) => response.text()),
      beside,
    };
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

  const slowCopy = () =>
    new Promise((resolve) =>
      setTimeout(() => resolve(new Response('saved')), 1_500),
    );
  test.each<[string, (Step | string)[]]>([
    ['hangs', [never]],
    ['fails, and hangs when asked again', [broken, never]],
  ])(
    'a slow saved copy answers while the network %s',
    async (_what, network) => {
      const { ask } = worker({ match: slowCopy, network });
      const { text } = ask(FILE);
      await vi.advanceTimersByTimeAsync(1_600);
      // Without the copy nothing would ever answer.
      expect(await text).toBe('saved');
    },
  );

  /** Headers at once, then half of the file; the rest breaks off or never comes. */
  const half =
    (breaksOff: boolean, signals: (AbortSignal | undefined)[] = []) =>
    async (_request?: unknown, init?: { signal?: AbortSignal }) => {
      signals.push(init?.signal);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('half a fi'));
            if (breaksOff) controller.error(new TypeError('cut'));
          },
        }),
      );
    };

  test.each([
    ['never sends the rest', false],
    ['breaks off', true],
  ])(
    'a slow saved copy answers when the network begins a file and %s',
    async (_what, breaksOff) => {
      const signals: (AbortSignal | undefined)[] = [];
      const { ask, store } = worker({
        match: slowCopy,
        network: [half(breaksOff, signals)],
      });
      const { text } = ask(FILE);
      await vi.advanceTimersByTimeAsync(1_600);
      expect(await text).toBe('saved');
      // Nobody waits for the rest, and half a file is not kept.
      expect(signals[0]?.aborted).toBe(true);
      expect(store.size).toBe(0);
    },
  );

  test('without a copy, a file that breaks off is a failure and not half a file', async () => {
    const { ask } = worker({
      match: () => slowNothing(),
      network: [half(true)],
    });
    const { response } = ask(FILE);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await response).type).toBe('error');
  });

  test('the network answers while storage hangs, and its file is saved', async () => {
    const { ask, store } = worker({ match: never, network: ['fresh'] });
    const { text, beside } = ask(FILE);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await text).toBe('fresh');
    await Promise.all(beside);
    expect(store.get(FILE)).toBe('fresh');
  });

  const slowNothing = () =>
    new Promise((resolve) => setTimeout(() => resolve(undefined), 1_500));
  const answer =
    (status: number, type = 'text/plain') =>
    async () =>
      new Response('not the file', {
        status,
        headers: { 'content-type': type },
      });

  test.each<[string, () => Promise<unknown>]>([
    ['says 503', answer(503)],
    ['says 404', answer(404)],
    ['sends a piece of the file', answer(206, 'text/javascript')],
    ['sends its page instead', answer(200, 'text/html')],
  ])('prefers a slow saved copy when the server %s', async (_what, reply) => {
    const { ask, store } = worker({ match: slowCopy, network: [reply, reply] });
    const { text, beside } = ask(FILE);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await text).toBe('saved');
    await Promise.all(beside);
    expect(store.size).toBe(0);
  });

  test.each<[string, number, number]>([
    ['the slow one it began', 5_500, 5_500],
    ['a new one while the first hangs', Number.POSITIVE_INFINITY, 0],
  ])(
    'after refusals either reading may bring the copy: %s',
    async (_which, firstMs, secondMs) => {
      const waits = [firstMs, secondMs];
      const { ask } = worker({
        match: () => {
          const ms = waits.shift() ?? 0;
          return new Promise((resolve) => {
            if (ms !== Number.POSITIVE_INFINITY)
              setTimeout(() => resolve(new Response('saved')), ms);
          });
        },
        network: [answer(503), answer(503)],
      });
      const { text } = ask(FILE);
      // Within the first second and the five after it.
      await vi.advanceTimersByTimeAsync(5_900);
      expect(await text).toBe('saved');
    },
  );

  test('without a copy the page reads the refusal, but never gets a piece of a file', async () => {
    const refused = worker({ network: [answer(404), answer(404)] });
    expect(await refused.ask(FILE).text).toBe('not the file');
    const piece = answer(206, 'text/javascript');
    const { ask, store } = worker({ network: [piece, piece] });
    const { response, beside } = ask(FILE);
    expect((await response).type).toBe('error');
    await Promise.all(beside);
    expect(store.size).toBe(0);
  });

  test('shows a slow offline page rather than a gateway’s error', async () => {
    const { ask } = worker({ match: slowCopy, network: [answer(503)] });
    const { text } = ask('/projects', 'navigate');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await text).toBe('saved');
  });

  test('storage that hangs does not hold a refusal back for ever', async () => {
    const { ask } = worker({
      open: never,
      network: [answer(503), answer(503)],
    });
    const { text } = ask(FILE);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await text).toBe('not the file');
  });

  test('never saves a page that a server sends in place of a file', async () => {
    const page = async () =>
      new Response('<!doctype html>', {
        headers: { 'content-type': 'text/html' },
      });
    const { ask, store } = worker({ network: [page, page] });
    const { text, beside } = ask(FILE);
    // The page gets what came, as it would without a worker.
    expect(await text).toBe('<!doctype html>');
    await Promise.all(beside);
    expect(store.size).toBe(0);
  });

  test('asks the network twice at most, then says that it failed', async () => {
    const { ask, fetch } = worker({ network: [] });
    expect((await ask(FILE).response).type).toBe('error');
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
