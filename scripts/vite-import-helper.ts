import type { Plugin } from 'vite';

/** Kept from Vite: how it resolves a file's address. */
const ADDRESS = 'const assetsURL = ';
const PRELOAD =
  'export const __vitePreload = function preload(baseModule, deps, importerUrl)';

/**
 * Vite's import helper is in the first file every visitor downloads. This is
 * the same helper without what Station does not use: the `vite:preloadError`
 * event, a nonce for its links, and its own `Promise.allSettled`.
 */
const HELPER = `
export const __vitePreload = (baseModule, deps, importerUrl) =>
  Promise.all(
    (deps ?? []).map((dep) => {
      const href = assetsURL(dep, importerUrl);
      const rel = href.endsWith('.css') ? 'stylesheet' : 'modulepreload';
      if (seen[href] || document.querySelector(\`link[rel=\${rel}][href="\${href}"]\`))
        return;
      seen[href] = 1;
      const link = document.createElement('link');
      link.rel = rel;
      link.crossOrigin = '';
      link.href = href;
      const loaded =
        rel === 'stylesheet' &&
        new Promise((resolve, reject) => {
          link.onload = resolve;
          link.onerror = () =>
            reject(new Error(\`Unable to preload CSS for \${href}\`));
        });
      document.head.appendChild(link);
      return loaded;
    }),
  ).then(() => baseModule());
`;

export function smallImportHelper(): Plugin {
  return {
    name: 'station-import-helper',
    apply: 'build',
    transform(code, id) {
      if (!id.includes('vite/preload-helper')) return;
      for (const line of [ADDRESS, PRELOAD])
        if (!code.includes(line))
          this.error(`Vite's import helper has changed: expected "${line}"`);
      return { code: code.slice(0, code.indexOf(PRELOAD)) + HELPER, map: null };
    },
  };
}
