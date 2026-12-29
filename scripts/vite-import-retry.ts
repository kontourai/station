import { fileURLToPath } from 'node:url';
import { normalizePath, type Plugin } from 'vite';

const HELPER = 'vite/preload-helper';

/** How Vite's helper resolves a file's address: kept, `base` included. */
const ADDRESS = 'const assetsURL = ';
/** Where the function begins that this plugin replaces. */
const PRELOAD =
  'export const __vitePreload = function preload(baseModule, deps, importerUrl)';

const PARTS = normalizePath(
  fileURLToPath(new URL('./vite-station-parts.mjs', import.meta.url)),
);

/**
 * Every on-demand import of a build goes through one helper of Vite's, so the
 * retry stands there instead of in each of the several hundred callers. A
 * build whose helper no longer has the expected lines fails: the retry must
 * not disappear with a Vite update.
 */
export function importRetry(): Plugin {
  let patched = false;
  return {
    name: 'station-import-retry',
    apply: 'build',
    transform(code, id) {
      if (!id.includes(HELPER)) return;
      for (const line of [ADDRESS, PRELOAD])
        if (!code.includes(line))
          this.error(`Vite's import helper has changed: expected "${line}"`);
      patched = true;
      return { code: withParts(code), map: null };
    },
    generateBundle(_options, bundle) {
      const dynamic = Object.values(bundle).some(
        (output) => output.type === 'chunk' && output.dynamicImports.length,
      );
      if (dynamic && !patched)
        this.error('The on-demand file retry was not built in.');
    },
  };
}

/** Vite's helper, with `stationPieces` in place of its own preloads. */
function withParts(code: string): string {
  return `import { stationPieces } from ${JSON.stringify(PARTS)};
${code.slice(0, code.indexOf(PRELOAD))}
export const __vitePreload = (baseModule, deps, importerUrl) => {
  const pieces = (deps ?? []).map(
    (dep) => new URL(assetsURL(dep, importerUrl), document.baseURI).href,
  );
  return Promise.all(pieces.map(stationPieces.piece)).then(() =>
    stationPieces.module(baseModule, pieces),
  );
};
`;
}
