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
  type Answer = 'ok' | 'cut' | 404;
  /**
   * A browser that answers each request, by link or by `fetch`, in turn; the
   * last answer repeats. With `keepsFailedLinks`, the next link for a file
   * that failed gets that failure without asking, as in Chromium.
   */
  function parts(answers: Answer[], { keepsFailedLinks = false } = {}) {
    vi.useFakeTimers();
    const asked: string[] = [];
    const next = (by: string) => {
      asked.push(by);
      return answers.length > 1 ? answers.shift() : answers[0];
    };
    const failed = new Set<string>();
    vi.stubGlobal('document', {
      querySelectorAll: () => [],
      createElement: () => ({ remove() {} }),
      head: {
        appendChild(link: {
          href: string;
          rel: string;
          onload(): void;
          onerror(): void;
        }) {
          const refused = keepsFailedLinks && failed.delete(link.href);
          const ok = !refused && next(link.rel) === 'ok';
          if (!ok && !refused) failed.add(link.href);
          queueMicrotask(() => (ok ? link.onload() : link.onerror()));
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

  it('takes a failed preload away where the browser keeps it, before the loader asks', async () => {
    const { asked, pieces } = parts(['cut', 'ok'], { keepsFailedLinks: true });
    await expect(pieces.piece(url)).resolves.toBeUndefined();
    expect(asked).toEqual(['preload', 'fetch', 'modulepreload']);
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
