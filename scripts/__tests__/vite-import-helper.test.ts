import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build, type Rollup } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs';
import { smallImportHelper } from '../vite-import-helper';

const makeTempDir = trackTempDirs({
  base: path.resolve('node_modules/.cache'),
});

type Link = {
  rel: string;
  href: string;
  onload?: () => void;
  onerror?: () => void;
};

/** The helper as a page gets it: from a real build, with its own address rule. */
async function helperOf(present: string[] = []) {
  mkdirSync(path.resolve('node_modules/.cache'), { recursive: true });
  const root = makeTempDir('station-import-helper-');
  writeFileSync(
    path.join(root, 'index.html'),
    '<body><script type="module" src="/main.js"></script></body>',
  );
  writeFileSync(
    path.join(root, 'main.js'),
    "document.addEventListener('click', () => import('./page.js'));",
  );
  writeFileSync(path.join(root, 'page.css'), '.page { color: red; }');
  writeFileSync(
    path.join(root, 'page.js'),
    "import './page.css'; export const page = 'page';",
  );
  const result = await build({
    configFile: false,
    root,
    logLevel: 'silent',
    plugins: [smallImportHelper()],
    build: { write: false, minify: false, modulePreload: { polyfill: false } },
  });
  if (!('output' in result)) throw new Error('Expected one Vite build output');
  const entry = (
    result.output as (Rollup.OutputAsset | Rollup.OutputChunk)[]
  ).find((output) => output.type === 'chunk' && output.isEntry);
  if (entry?.type !== 'chunk') throw new Error('Expected the entry chunk');
  const code = entry.code;
  const links: Link[] = [];
  const document = {
    addEventListener() {},
    createElement: () => ({}),
    querySelector: (selector: string) =>
      present.some((href) => selector.includes(`"${href}"`)) ? {} : null,
    head: { appendChild: (link: Link) => links.push(link) },
  };
  const preload = new Function(
    'document',
    `${code.replaceAll(/^export .*$/gm, '')}\nreturn __vitePreload;`,
  )(document) as (
    base: () => Promise<unknown>,
    deps?: string[],
  ) => Promise<unknown>;
  return { code, links, preload };
}

describe("Station's import helper", () => {
  it('is the one in a build, without what nothing here uses', async () => {
    const { code } = await helperOf();
    expect(code).toContain('__vitePreload(');
    expect(code).not.toContain('vite:preloadError');
    expect(code).not.toContain('csp-nonce');
  });

  it('asks for each file once and imports after the styles are here', async () => {
    const { links, preload } = await helperOf(['/assets/here.css']);
    const page = vi.fn(async () => 'page');
    const opened = preload(page, [
      'assets/page.js',
      'assets/page.css',
      'assets/here.css',
    ]);
    const again = preload(page, ['assets/page.js']);
    await expect(again).resolves.toBe('page');
    expect(links.map(({ rel, href }) => [rel, href])).toEqual([
      ['modulepreload', '/assets/page.js'],
      ['stylesheet', '/assets/page.css'],
    ]);
    expect(page).toHaveBeenCalledTimes(1);
    links[1]!.onload!();
    await expect(opened).resolves.toBe('page');
  });

  it('says that the styles are missing in the words the page knows', async () => {
    const { links, preload } = await helperOf();
    const page = vi.fn(async () => 'page');
    const opened = preload(page, ['assets/page.css']);
    links[0]!.onerror!();
    // `RouteViewBoundary` recognizes a page that did not download by them.
    await expect(opened).rejects.toThrow('Unable to preload CSS for /assets');
    expect(page).not.toHaveBeenCalled();
  });

  it('imports a file without pieces at once', async () => {
    const { links, preload } = await helperOf();
    await expect(preload(async () => 'alone')).resolves.toBe('alone');
    expect(links).toEqual([]);
  });

  it('fails the build when Vite’s helper is no longer the one it replaces', () => {
    const transform = smallImportHelper().transform as unknown as (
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
      transform.call(context, 'changed', '\0vite/preload-helper.js'),
    ).toThrow("Vite's import helper has changed");
    expect(transform.call(context, 'anything', '/src/main.ts')).toBeUndefined();
  });
});
