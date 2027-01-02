import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build, type Rollup } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs';
import { importRetry } from '../vite-import-retry';
import {
  LINK_MS,
  PAUSES_MS,
  STILL_MS,
  stationParts,
} from '../vite-station-parts.mjs';

const makeTempDir = trackTempDirs({
  base: path.resolve('node_modules/.cache'),
});

async function entryOf(main: string): Promise<string> {
  mkdirSync(path.resolve('node_modules/.cache'), { recursive: true });
  const root = makeTempDir('station-import-retry-');
  writeFileSync(
    path.join(root, 'index.html'),
    '<body><script type="module" src="/main.js"></script></body>',
  );
  writeFileSync(path.join(root, 'main.js'), main);
  writeFileSync(path.join(root, 'page.css'), '.page { color: red; }');
  writeFileSync(
    path.join(root, 'page.js'),
    "import './page.css'; export const page = 'page';",
  );
  const result = await build({
    configFile: false,
    root,
    logLevel: 'silent',
    plugins: [importRetry()],
    build: { write: false, minify: false },
  });
  if (!('output' in result)) throw new Error('Expected one Vite build output');
  const outputs = result.output as (Rollup.OutputAsset | Rollup.OutputChunk)[];
  const entry = outputs.find(
    (output) => output.type === 'chunk' && output.isEntry,
  );
  if (entry?.type !== 'chunk') throw new Error('Expected the entry chunk');
  return entry.code;
}

describe('the pieces of a late part', () => {
  const url = 'http://station.test/assets/page.js';
  const first = 'http://station.test/assets/index-11111111.js';
  type Answer =
    | 'ok'
    | 'cut'
    | 'none'
    | number
    | 'a page'
    /** Chromium: the preload of a page in place of a script succeeds. */
    | 'a quiet page'
    | 'a 503 page'
    | 'slow'
    /** A byte every 28 seconds, whenever anybody looks. */
    | 'a drip';
  /** What stands at Station's address: this build, another, or a stranger. */
  type Entry = 'same' | 'other' | 'a page' | 'cut';
  /**
   * A browser that answers each request, by link or by `fetch`, in turn; the
   * last answer repeats. With `keepsFailedLinks`, the next link for a file
   * that failed gets that failure without asking, as in Chromium.
   */
  function parts(
    answers: Answer[],
    {
      keepsFailedLinks = false,
      entry = 'same',
      knowsModulePreload = true,
    }: {
      keepsFailedLinks?: boolean;
      entry?: Entry;
      knowsModulePreload?: boolean;
    } = {},
  ) {
    vi.useFakeTimers();
    const asked: string[] = [];
    const addresses = new Set<string>();
    const next = (by: string, address: string) => {
      asked.push(by);
      addresses.add(address);
      return answers.length > 1 ? answers.shift() : answers[0];
    };
    const failed = new Set<string>();
    interface Node {
      href?: string;
      rel?: string;
      relList?: { supports(rel: string): boolean };
      onload?: (() => void) | null;
      onerror?: (() => void) | null;
      remove(): void;
      replaceWith(other: Node): void;
    }
    const head: Node[] = [];
    const node = (): Node => ({
      relList: {
        supports: (rel) => rel !== 'modulepreload' || knowsModulePreload,
      },
      remove() {
        head.splice(head.indexOf(this), 1);
      },
      replaceWith(other) {
        head.splice(head.indexOf(this), 1, other);
        request(other);
      },
    });
    const request = (link: Node) => {
      if (!link.href || !link.rel) return;
      // Safari before 17: nobody asks, and nobody answers.
      if (link.rel === 'modulepreload' && !knowsModulePreload) return;
      const refused = keepsFailedLinks && failed.delete(link.href);
      const answer = refused ? 'cut' : next(link.rel, link.href);
      if (answer === 'none') return;
      const arrives = answer === 'ok' || answer === 'a quiet page';
      if (!arrives && !refused) failed.add(link.href);
      queueMicrotask(() => (arrives ? link.onload?.() : link.onerror?.()));
    };
    vi.stubGlobal('document', {
      querySelectorAll: (which: string) =>
        which.includes('type=module') ? [{ src: first }] : [],
      createElement: node,
      createComment: node,
      head: {
        appendChild(link: Node) {
          head.push(link);
          request(link);
        },
      },
    });
    vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
      if (address === 'http://station.test/?current') {
        asked.push('entry');
        if (entry === 'cut') throw new TypeError('Failed to fetch');
        const script = entry === 'other' ? first.replace(/1/g, '2') : first;
        return new Response(
          entry === 'a page'
            ? '<form>Sign in</form><script type="module" src="/assets/index-33333333.js"></script>'
            : `<div class="station-startup"></div><script type="module" crossorigin src="${new URL(script).pathname}"></script>`,
          { headers: { 'content-type': 'text/html' } },
        );
      }
      const answer = next(
        address.endsWith('?current')
          ? 'station'
          : init.cache === 'reload'
            ? 'renew'
            : 'fetch',
        address,
      );
      init.signal?.addEventListener('abort', () => asked.push('given up'));
      if (answer === 'none')
        return new Promise((_, reject) =>
          init.signal!.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          ),
        );
      if (answer === 'cut') throw new TypeError('Failed to fetch');
      if (answer === 'slow' || answer === 'a drip') {
        // A piece now and then, for longer than any one limit.
        const pause = answer === 'slow' ? STILL_MS - 10_000 : 28_000;
        let pieces = 0;
        return new Response(
          new ReadableStream({
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, pause));
              controller.enqueue(new Uint8Array(1));
              if (++pieces === 8) controller.close();
            },
          }),
        );
      }
      if (answer === 'a page' || answer === 'a quiet page')
        return new Response('<!doctype html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      if (answer === 'a 503 page')
        return new Response('<!doctype html>', {
          status: 503,
          headers: { 'content-type': 'text/html' },
        });
      return typeof answer === 'number'
        ? new Response('', { status: answer })
        : new Response('export {}');
    });
    const styles = () => head.map(({ href }) => href?.split('/').at(-1));
    return {
      asked,
      addresses,
      styles,
      pieces: stationParts(PAUSES_MS),
    };
  }
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks for a file once, outside the module loader, and remembers it', async () => {
    const { asked, pieces } = parts(['ok']);
    await pieces.piece(url);
    await pieces.piece(url);
    expect(asked).toEqual(['preload']);
  });

  it('asks again after a cut connection until the loader can have the file', async () => {
    const { asked, pieces } = parts(['cut', 'cut', 'cut', 'cut', 'ok']);
    const piece = pieces.piece(url);
    await vi.runAllTimersAsync();
    await expect(piece).resolves.toBeUndefined();
    expect(asked).toEqual([
      ...['preload', 'fetch', 'station'],
      ...['preload', 'fetch', 'preload'],
    ]);
  });

  // The worker of the build before this one answers a 404 with a failure.
  it('asks Station itself when a service worker turned the answer down', async () => {
    const { asked, addresses, pieces } = parts(['cut', 'cut', 404], {
      entry: 'other',
    });
    await expect(pieces.piece(url)).rejects.toMatchObject({ gone: true });
    expect(asked).toEqual(['preload', 'fetch', 'station', 'entry']);
    expect([...addresses]).toEqual([url, `${url}?current`]);
  });

  it('asks again when nobody answers, and gives up in the end', async () => {
    const { asked, pieces } = parts(['none', 'none', 'none', 'ok']);
    const piece = pieces.piece(url);
    await vi.advanceTimersByTimeAsync(LINK_MS - 1);
    expect(asked).toEqual(['preload']);
    await vi.runAllTimersAsync();
    await expect(piece).resolves.toBeUndefined();
    expect(asked).toEqual([
      ...['preload', 'fetch', 'given up', 'station', 'given up'],
      'preload',
    ]);

    const never = parts(['none']);
    const lost = expect(never.pieces.piece(url)).rejects.toMatchObject({
      lost: true,
    });
    await vi.runAllTimersAsync();
    await lost;
  });

  it('does not take a slow line for a hanging one', async () => {
    const { asked, pieces } = parts(['none', 'ok', 'none']);
    void pieces.piece(url).catch(() => {});
    await vi.advanceTimersByTimeAsync(LINK_MS - 10_000);
    // Another file arrives, so the line is alive and this one may still come.
    await pieces.piece('http://station.test/assets/other.js');
    await vi.advanceTimersByTimeAsync(LINK_MS - 10_000);
    expect(asked).toEqual(['preload', 'preload']);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked.length).toBeGreaterThan(2);
  });

  it('lets one slow and steady file arrive, however long it takes', async () => {
    const { asked, pieces } = parts(['cut', 'slow', 'ok']);
    const piece = pieces.piece(url);
    const begun = Date.now();
    await vi.runAllTimersAsync();
    await expect(piece).resolves.toBeUndefined();
    expect(Date.now() - begun).toBeGreaterThan(4 * STILL_MS);
    expect(asked).toEqual(['preload', 'fetch', 'preload']);
  });

  // The look comes every five seconds, wherever the byte falls between two.
  it('counts from the last byte itself, not from the look after it', async () => {
    const { asked, pieces } = parts(['cut', 'a drip', 'ok']);
    const piece = pieces.piece(url);
    await vi.runAllTimersAsync();
    await expect(piece).resolves.toBeUndefined();
    expect(asked).toEqual(['preload', 'fetch', 'preload']);
  });

  it('gives nothing up in a hidden page, whose clock ticks once a minute', async () => {
    const { asked, pieces } = parts(['none']);
    for (const name of ['one', 'two', 'three'])
      void pieces
        .piece(`http://station.test/assets/${name}.js`)
        .catch(() => {});
    for (let minute = 0; minute < 10; minute += 1) {
      vi.setSystemTime(Date.now() + 55_000);
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(asked).toEqual(['preload', 'preload', 'preload']);
    // Seen again: from here on the wait counts, for all of them.
    await vi.advanceTimersByTimeAsync(LINK_MS + 10_000);
    expect(asked.filter((by) => by === 'fetch')).toHaveLength(3);
  });

  it('starts to count anew after the computer slept', async () => {
    const { asked, pieces } = parts(['none']);
    void pieces.piece(url).catch(() => {});
    await vi.advanceTimersByTimeAsync(LINK_MS - 10_000);
    vi.setSystemTime(Date.now() + 8 * 3_600_000);
    await vi.advanceTimersByTimeAsync(LINK_MS - 10_000);
    expect(asked).toEqual(['preload']);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toEqual(['preload', 'fetch']);
  });

  // The later one of two rules wins, so a style must not move to the end.
  it('puts a stylesheet that is asked for again where it stood', async () => {
    const { pieces, styles } = parts(['cut', 'ok', 'ok', 'ok']);
    const early = pieces.piece('http://station.test/assets/early.css');
    const late = pieces.piece('http://station.test/assets/late.css');
    await vi.runAllTimersAsync();
    await Promise.all([early, late]);
    expect(styles()).toEqual(['early.css', 'late.css']);
  });

  // The browser's queue of messages: a second copy would know nothing of the
  // first, and could send a message twice.
  it('asks for a lost file only under its own address, so no part is ever here twice', async () => {
    const { addresses, pieces } = parts(['cut', 'cut', 503, 'ok'], {
      keepsFailedLinks: true,
    });
    const piece = pieces.piece(url);
    await vi.runAllTimersAsync();
    await piece;
    const queue = {};
    const load = vi
      .fn()
      .mockRejectedValueOnce(
        new TypeError(`Failed to fetch dynamically imported module: ${url}`),
      )
      .mockResolvedValue(queue);
    const module = pieces.module(load, []);
    await vi.runAllTimersAsync();
    await expect(module).resolves.toBe(queue);
    expect(load.mock.calls).toEqual([[], []]);
    // The question to Station is no module, only an answer that is looked at.
    expect([...addresses]).toEqual([url, `${url}?current`]);
  });

  it.each([503, 'a 503 page'] as const)(
    'asks again while Station restarts: %s',
    async (answer) => {
      const { asked, pieces } = parts([answer, answer, answer, answer, 'ok']);
      const piece = pieces.piece(url);
      await vi.runAllTimersAsync();
      await expect(piece).resolves.toBeUndefined();
      expect(asked).toEqual([
        'preload',
        'fetch',
        'preload',
        'fetch',
        'preload',
      ]);
    },
  );

  it('says that a file is lost, not gone, when Station stays away', async () => {
    const { pieces } = parts(['a 503 page']);
    const piece = pieces.piece(url).then(
      () => ({}),
      ({ lost, gone }) => ({ lost, gone }),
    );
    await vi.runAllTimersAsync();
    expect(await piece).toEqual({ lost: true, gone: undefined });
  });

  it('takes a failed preload away where the browser keeps it, before the loader asks', async () => {
    const { asked, pieces } = parts(['cut', 'ok'], { keepsFailedLinks: true });
    await expect(pieces.piece(url)).resolves.toBeUndefined();
    expect(asked).toEqual(['preload', 'fetch', 'modulepreload']);
  });

  it('does not wait for a request that the browser does not know', async () => {
    const { asked, pieces } = parts(['cut', 'ok'], {
      keepsFailedLinks: true,
      knowsModulePreload: false,
    });
    const here = vi.fn();
    void pieces.piece(url).then(here);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(here).toHaveBeenCalled();
    expect(asked).toEqual(['preload', 'fetch']);
  });

  it('never goes on without a stylesheet', async () => {
    const tries = PAUSES_MS.length + 1;
    const { pieces } = parts(
      Array<Answer[]>(tries).fill(['cut', 'ok', 'cut']).flat(),
    );
    const style = expect(
      pieces.piece('http://station.test/assets/page.css'),
    ).rejects.toMatchObject({ lost: true });
    await vi.runAllTimersAsync();
    await style;
  });

  it.each([404, 'a page'] as const)(
    'does not repeat a file that an update took, and marks it: %s',
    async (answer) => {
      const { asked, pieces } = parts([answer], { entry: 'other' });
      await expect(pieces.piece(url)).rejects.toMatchObject({ gone: true });
      expect(asked).toEqual(['preload', 'fetch', 'renew', 'entry']);
    },
  );

  // A sign-in page, a hotel's network, a proxy: none of them is an update.
  it.each([
    [404, 'same'],
    [401, 'same'],
    [403, 'same'],
    [410, 'same'],
    ['a page', 'same'],
    ['a page', 'a page'],
    [404, 'cut'],
  ] as const)(
    'calls no other answer an update: %s, and at Station’s address %s',
    async (answer, entry) => {
      const { asked, pieces } = parts([answer], { entry });
      const marks = pieces.piece(url).catch((error) => ({ ...error }));
      await vi.runAllTimersAsync();
      expect(await marks).toEqual({ refused: true });
      expect(asked).toHaveLength(4 * (PAUSES_MS.length + 1));
    },
  );

  describe('one file alone, which the browser fetches without saying why it fails', () => {
    const failing = () =>
      vi.fn(async () => {
        throw new TypeError('Importing a module script failed.');
      });

    it.each([
      ['an update took', 'other', { gone: true }, 1],
      ['did not arrive though the page is current', 'same', { lost: true }, 4],
      ['did not arrive while a stranger answers', 'a page', { lost: true }, 4],
      ['did not arrive while nothing answers', 'cut', { lost: true }, 4],
    ] as const)('that %s is marked so', async (_what, entry, mark, tries) => {
      const { asked, pieces } = parts(['ok'], { entry });
      const load = failing();
      const marked = expect(pieces.module(load, [])).rejects.toMatchObject(
        mark,
      );
      await vi.runAllTimersAsync();
      await marked;
      expect(load).toHaveBeenCalledTimes(tries);
      // Only Station's entry page can tell, past every saved copy.
      expect(asked).toEqual(Array(tries).fill('entry'));
    });
  });

  it('sees that a page came in place of a script only once the import fails', async () => {
    const { asked, pieces } = parts(['a quiet page']);
    await pieces.piece(url);
    const load = vi.fn(async () => {
      throw new TypeError(
        `Failed to fetch dynamically imported module: ${url}`,
      );
    });
    const marks = pieces.module(load, [url]).catch((error) => ({ ...error }));
    await vi.runAllTimersAsync();
    expect(await marks).toEqual({ refused: true });
    // Not remembered as here: the next try asks for it anew.
    const before = asked.length;
    await pieces.piece(url);
    expect(asked.slice(before)).toEqual(['preload']);
  });

  it('keeps a loaded outbox usable when another import sharing its files fails', async () => {
    const { pieces } = parts(['ok', 'a quiet page', 404]);
    const shared = 'http://station.test/assets/shared.js';
    await pieces.piece(shared);
    await pieces.module(async () => ({}), [shared]);

    // The later page preloads, but its import fails. The server no longer
    // has either file when the turn finishes and the outbox is needed.
    await pieces.piece(url);
    const missing = pieces.module(async () => {
      throw new TypeError('Importing a module script failed.');
    }, [url, shared]);
    await Promise.all([
      expect(missing).rejects.toMatchObject({ refused: true }),
      vi.runAllTimersAsync(),
    ]);
    await Promise.all([
      expect(pieces.piece(shared)).resolves.toBeUndefined(),
      vi.runAllTimersAsync(),
    ]);
  });

  it('asks past a stranger’s answer that the browser kept', async () => {
    const { asked, pieces } = parts([404, 404, 'ok']);
    await expect(pieces.piece(url)).resolves.toBeUndefined();
    expect(asked).toEqual(['preload', 'fetch', 'renew', 'preload']);
  });

  it('says that the loader is stuck only when every piece is really here', async () => {
    const { pieces } = parts(['ok']);
    await pieces.piece(url);
    const load = vi.fn(async () => {
      throw new TypeError('Importing a module script failed.');
    });
    const marks = pieces.module(load, [url]).catch((error) => ({ ...error }));
    await vi.runAllTimersAsync();
    expect(await marks).toEqual({ lost: true, stuck: true });
  });

  it.each([
    ['other', { gone: true }],
    ['same', { lost: true }],
    ['a page', { lost: true }],
    ['cut', { lost: true }],
  ] as const)(
    'checks the build once after a preload exhausts its retries, with entry %s, then starts clean',
    async (entry, expected) => {
      const attempts = Array(PAUSES_MS.length + 1)
        .fill(['preload', 'fetch', 'station'])
        .flat();
      const { asked, pieces } = parts(
        [...Array<Answer>(attempts.length).fill('cut'), 'ok'],
        { entry },
      );
      const marks = pieces.piece(url).catch((error) => ({ ...error }));
      await vi.runAllTimersAsync();
      expect(await marks).toEqual(expected);
      expect(asked).toEqual([...attempts, 'entry']);
      await expect(pieces.piece(url)).resolves.toBeUndefined();
    },
  );
});

it('builds the helper into a page with on-demand files, and only there', async () => {
  const code = await entryOf(
    "document.addEventListener('click', () => import('./page.js'));",
  );
  expect(code).toContain('stationPieces.piece');
  expect(code).toContain('stationPieces.module(');
  await expect(entryOf("document.title = 'plain';")).resolves.not.toContain(
    'stationPieces',
  );
});

it('fails the build when Vite’s helper no longer has the lines it takes over', () => {
  const plugin = importRetry();
  const transform = plugin.transform as unknown as (
    this: { error: (message: string) => never },
    code: string,
    id: string,
  ) => unknown;
  const context = {
    error: (message: string): never => {
      throw new Error(message);
    },
  };
  expect(() =>
    transform.call(context, 'return baseModule();', '\0vite/preload-helper.js'),
  ).toThrow("Vite's import helper has changed");
  expect(transform.call(context, 'anything', '/src/main.ts')).toBeUndefined();
});
