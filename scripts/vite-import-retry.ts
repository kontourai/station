import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

const HELPER = 'vite/preload-helper';

/** The two lines of Vite's import helper this plugin takes over. */
const PRELOAD = 'promise = allSettled(';
const ASK = 'return baseModule().catch(handlePreloadError);';

/** As text: a transpiler may add names that do not exist in the page. */
const PARTS = readFileSync(
  new URL('./vite-station-parts.mjs', import.meta.url),
  'utf8',
).replaceAll(/^export /gm, '');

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
      for (const line of [PRELOAD, ASK])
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

/** Vite's helper, with its pieces and its import asked for by `stationParts`. */
export function withParts(code: string): string {
  return `${PARTS}\nconst stationPieces = stationParts(PAUSES_MS);\n${code
    .replace(
      PRELOAD,
      `promise = allSettled(deps.map((dep) => stationPieces.piece(new URL(assetsURL(dep, importerUrl), document.baseURI).href, cspNonce)));\n\t\tif (false) allSettled(`,
    )
    .replace(
      ASK,
      'return stationPieces.module(baseModule, !(deps && deps.length)).catch(handlePreloadError);',
    )}`;
}
