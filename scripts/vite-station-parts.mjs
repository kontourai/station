/** Pauses before the second, third and fourth try. */
export const PAUSES_MS = [250, 1_000, 3_000];

/**
 * Asks for the pieces of an on-demand part until they are here.
 *
 * `vite-import-retry.ts` puts the text of this file into Vite's import helper,
 * so it runs in the page and uses nothing from outside itself.
 *
 * - Every script is preloaded before the browser's module loader sees it. That
 *   loader keeps a failure: WebKit never asks again for an inner file that
 *   failed once, so a retried import would replay it until a reload. A plain
 *   preload stays outside the loader (`modulepreload` does not), and hands it
 *   the same response, so no file is asked for twice, with or without a cache.
 * - A link does not say why it failed; `fetch` asks once more and tells two
 *   failures apart. An answer such as 404 means the file is gone, usually
 *   after an update: it is final at once. No answer means the connection
 *   failed, and is asked again.
 * - A piece that stays away rejects without an import, so a later try, by hand
 *   or when the connection is back, starts clean. Its error is marked: `gone`
 *   for a file that no longer exists, `lost` for one that did not arrive.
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
        const arrives =
          error.lost ||
          /fetch|importing a module script|load failed/i.test(error);
        if (error.gone || !arrives) throw error;
        await pause(ms);
      }
    }
    return ask();
  };

  const failed = (url, mark) =>
    Object.assign(
      new TypeError(`Failed to fetch dynamically imported module: ${url}`),
      mark,
    );

  /** Rejects with the reason a file did not arrive. */
  const reason = async (url) => {
    let answered = false;
    try {
      const response = await fetch(url, { credentials: 'same-origin' });
      answered = response.status === 404 || response.status === 410;
      if (!response.ok) throw response;
      // Read to the end: a connection can break inside a file.
      await response.arrayBuffer();
    } catch {
      throw failed(url, answered ? { gone: true } : { lost: true });
    }
  };

  const link = (url, nonce) =>
    new Promise((resolve, reject) => {
      const element = document.createElement('link');
      if (url.endsWith('.css')) element.rel = 'stylesheet';
      else {
        element.rel = 'preload';
        element.as = 'script';
      }
      element.crossOrigin = '';
      element.href = url;
      if (nonce) element.setAttribute('nonce', nonce);
      element.addEventListener('load', () => resolve(undefined));
      element.addEventListener('error', () => {
        element.remove();
        reject(failed(url, { lost: true }));
      });
      document.head.appendChild(element);
    });

  return {
    /** One piece; several parts that need it wait for the same request. */
    piece(url, nonce) {
      const known = arriving.get(url);
      if (known) return known;
      const here = [...document.querySelectorAll('link[rel=stylesheet]')].some(
        (element) => element.href === url,
      );
      const asked = here
        ? Promise.resolve()
        : repeated(() =>
            link(url, nonce).catch(async () => {
              await reason(url);
              // Chromium keeps a failed preload, where its module loader asks
              // anew; WebKit is the other way round. The file has answered, so
              // a script may go on to the loader either way.
              await link(url, nonce).catch((error) => {
                if (url.endsWith('.css')) throw error;
              });
            }),
          );
      arriving.set(url, asked);
      // Only a piece that is here is remembered.
      asked.catch(() => arriving.delete(url));
      return asked;
    },
    /**
     * The import itself, once its pieces are here. It can still fail when the
     * browser fetches a file anew. `stuck` tells that every piece was here:
     * a module loader that keeps the failure then needs a new document.
     */
    module: (base, alone) =>
      repeated(base).catch((error) => {
        // The loader's own words for a file that did not arrive; an error of
        // the file's code stays what it is.
        if (/fetch|importing a module script|load failed/i.test(error))
          Object.assign(error, { lost: true, stuck: !alone });
        throw error;
      }),
  };
}
