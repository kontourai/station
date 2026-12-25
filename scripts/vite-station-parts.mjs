/** Pauses before the second, third and fourth try. */
export const PAUSES_MS = [250, 1_000, 3_000];

/**
 * Asks for the pieces of an on-demand part until they are here.
 *
 * `vite-import-retry.ts` puts the text of this file into Vite's import helper,
 * so it runs in the page and uses nothing from outside itself.
 *
 * - Every script is fetched before the browser's module loader sees it. That
 *   loader keeps a failure: WebKit never asks again for an inner file that
 *   failed once, so a retried import would replay it until a reload.
 * - `fetch` also tells two failures apart. An answer such as 404 means the
 *   file is gone, usually after an update: it is final at once. No answer
 *   means the connection failed, and is asked again.
 * - A piece that stays away rejects without an import, so a later try, by hand
 *   or when the connection is back, starts clean.
 *
 * @param {readonly number[]} pauses
 */
export function stationParts(pauses) {
  /** @type {Map<string, Promise<void>>} */
  const arriving = new Map();

  /** The next try, sooner if the browser gets its network back. */
  const pause = (ms) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        window.removeEventListener('online', done);
        resolve(undefined);
      };
      const timer = setTimeout(done, ms);
      window.addEventListener('online', done);
    });

  const repeated = async (ask) => {
    for (const ms of pauses) {
      try {
        return await ask();
      } catch (error) {
        if (error.gone) throw error;
        await pause(ms);
      }
    }
    return ask();
  };

  const script = async (url) => {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok)
      throw Object.assign(
        new TypeError(`Failed to fetch dynamically imported module: ${url}`),
        { gone: true },
      );
    // Read to the end: a connection can break inside a file.
    await response.arrayBuffer();
  };

  const stylesheet = (url, nonce) =>
    new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.crossOrigin = '';
      link.href = url;
      if (nonce) link.setAttribute('nonce', nonce);
      link.addEventListener('load', () => resolve(undefined));
      link.addEventListener('error', () => {
        link.remove();
        reject(new Error(`Unable to preload CSS for ${url}`));
      });
      document.head.appendChild(link);
    });

  return {
    /** One piece; several parts that need it wait for the same request. */
    piece(url, nonce) {
      const known = arriving.get(url);
      if (known) return known;
      const style = url.endsWith('.css');
      const here =
        style &&
        [...document.querySelectorAll('link')].some(
          (link) => link.rel === 'stylesheet' && link.href === url,
        );
      const asked = here
        ? Promise.resolve()
        : repeated(() => (style ? stylesheet(url, nonce) : script(url)));
      arriving.set(url, asked);
      // Only a piece that is here is remembered.
      asked.catch(() => arriving.delete(url));
      return asked;
    },
    /** A part without other pieces has nothing to fetch first. */
    module: (base, alone) => (alone ? repeated(base) : base()),
  };
}
