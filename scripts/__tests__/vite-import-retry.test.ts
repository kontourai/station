import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build, type Rollup } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs';
import { importRetry } from '../vite-import-retry';
import { PAUSES_MS, stationParts } from '../vite-station-parts.mjs';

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
  const window = new EventTarget();
  type Answer = 'ok' | 'cut' | 404;
  /**
   * A browser that answers each request, by link or by `fetch`, in turn; the
   * last answer repeats. With `keepsFailedLinks`, a link for a file that
   * failed once fails again without asking, as in Chromium.
   */
  function parts(answers: Answer[], { keepsFailedLinks = false } = {}) {
    vi.useFakeTimers();
    const asked: string[] = [];
    const next = (by: string) => {
      asked.push(by);
      return answers.length > 1 ? answers.shift() : answers[0];
    };
    const failed = new Set<string>();
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', {
      querySelectorAll: () => [],
      createElement: () => {
        const link = new EventTarget();
        return Object.assign(link, { remove() {}, setAttribute() {} });
      },
      head: {
        appendChild(link: EventTarget & { href: string; rel: string }) {
          const refused = keepsFailedLinks && failed.has(link.href);
          const ok = !refused && next(link.rel) === 'ok';
          if (!ok) failed.add(link.href);
          queueMicrotask(() =>
            link.dispatchEvent(new Event(ok ? 'load' : 'error')),
          );
        },
      },
    });
    vi.stubGlobal('fetch', async () => {
      const answer = next('fetch');
      if (answer === 'cut') throw new TypeError('Failed to fetch');
      return answer === 'ok'
        ? new Response('export {}')
        : new Response('', { status: 404 });
    });
    return { asked, pieces: stationParts(PAUSES_MS) };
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
    const { asked, pieces } = parts(['cut', 'cut', 'cut', 'ok']);
    const piece = pieces.piece(url);
    await vi.runAllTimersAsync();
    await expect(piece).resolves.toBeUndefined();
    expect(asked).toEqual(['preload', 'fetch', 'preload', 'fetch', 'preload']);
  });

  it('goes on to the loader where the browser keeps a failed preload', async () => {
    const { asked, pieces } = parts(['cut', 'ok'], { keepsFailedLinks: true });
    await expect(pieces.piece(url)).resolves.toBeUndefined();
    expect(asked).toEqual(['preload', 'fetch']);
  });

  it('never goes on without a stylesheet', async () => {
    const { pieces } = parts(['cut', 'ok'], { keepsFailedLinks: true });
    const style = expect(
      pieces.piece('http://station.test/assets/page.css'),
    ).rejects.toMatchObject({ lost: true });
    await vi.runAllTimersAsync();
    await style;
  });

  it('does not repeat a file that is gone, and marks it', async () => {
    const { asked, pieces } = parts([404]);
    await expect(pieces.piece(url)).rejects.toMatchObject({ gone: true });
    expect(asked).toEqual(['preload', 'fetch']);
  });

  it('gives up after its tries, and starts clean the next time', async () => {
    const tries = PAUSES_MS.length + 1;
    const { asked, pieces } = parts([
      ...Array<Answer>(tries * 2).fill('cut'),
      'ok',
    ]);
    const lost = expect(pieces.piece(url)).rejects.toMatchObject({
      lost: true,
    });
    await vi.runAllTimersAsync();
    await lost;
    expect(asked).toHaveLength(tries * 2);
    await expect(pieces.piece(url)).resolves.toBeUndefined();
  });

  it('does not wait out a pause once the network is back', async () => {
    const { pieces } = parts(['cut', 'cut', 'ok']);
    const asked = pieces.piece(url);
    await vi.advanceTimersByTimeAsync(1);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(1);
    await expect(asked).resolves.toBeUndefined();
  });
});

it('builds the helper into a page with on-demand files, and only there', async () => {
  const code = await entryOf(
    "document.addEventListener('click', () => import('./page.js'));",
  );
  expect(code).toContain('stationPieces.piece(');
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
