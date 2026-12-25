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
  function parts(...answers: ('ok' | 'cut' | 404)[]) {
    vi.useFakeTimers();
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    const fetch = vi.fn(async () => {
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer === 'cut') throw new TypeError('Failed to fetch');
      return answer === 'ok'
        ? new Response('export {}')
        : new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetch);
    return { fetch, pieces: stationParts(PAUSES_MS) };
  }
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks again after a cut connection, and remembers a piece that is here', async () => {
    const { fetch, pieces } = parts('cut', 'cut', 'ok');
    const asked = pieces.piece(url);
    await vi.runAllTimersAsync();
    await expect(asked).resolves.toBeUndefined();
    await pieces.piece(url);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not repeat a file that is gone, and marks it', async () => {
    const { fetch, pieces } = parts(404);
    await expect(pieces.piece(url)).rejects.toMatchObject({ gone: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('gives up after its tries, and starts clean the next time', async () => {
    const { fetch, pieces } = parts('cut', 'cut', 'cut', 'cut', 'ok');
    const lost = expect(pieces.piece(url)).rejects.toThrow('Failed to fetch');
    await vi.runAllTimersAsync();
    await lost;
    expect(fetch).toHaveBeenCalledTimes(PAUSES_MS.length + 1);
    await expect(pieces.piece(url)).resolves.toBeUndefined();
  });

  it('does not wait out a pause once the network is back', async () => {
    const { pieces } = parts('cut', 'ok');
    const asked = pieces.piece(url);
    await vi.advanceTimersByTimeAsync(1);
    window.dispatchEvent(new Event('online'));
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
