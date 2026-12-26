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
  /** @type {Map<string, Promise<unknown>>} */
  const arriving = new Map();

  /** Tries again only for a file that did not arrive. */
  const repeated = async (ask) => {
    for (const ms of pauses) {
      try {
        return await ask();
      } catch (error) {
        if (!error.lost) throw error;
        await new Promise((resolve) => setTimeout(resolve, ms));
      }
    }
    return ask();
  };

  const failed = (url, mark) =>
    Object.assign(
      new TypeError(`Failed to fetch dynamically imported module: ${url}`),
      mark,
    );

  /** Rejects with the reason a file did not arrive, read to its end. */
  const reason = async (url) => {
    const response = await fetch(url).catch(() => {});
    const here =
      response?.ok &&
      (await response.arrayBuffer().then(
        () => true,
        () => false,
      ));
    if (!here)
      throw failed(url, { [response?.status === 404 ? 'gone' : 'lost']: true });
  };

  const link = (url, rel = 'preload') =>
    new Promise((resolve, reject) => {
      const element = document.createElement('link');
      if (url.endsWith('.css')) element.rel = 'stylesheet';
      else {
        element.rel = rel;
        element.as = 'script';
      }
      element.crossOrigin = '';
      element.href = url;
      element.onload = resolve;
      element.onerror = () => {
        element.remove();
        reject(failed(url, { lost: true }));
      };
      document.head.appendChild(element);
    });

  return {
    /** One piece; several parts that need it wait for the same request. */
    piece(url) {
      const known = arriving.get(url);
      if (known) return known;
      // The page's own entry script and styles; the entry is running this.
      const here = [
        ...document.querySelectorAll('script[src], link[rel=stylesheet]'),
      ].some((element) => (element.src || element.href) === url);
      const asked = here
        ? Promise.resolve()
        : repeated(() =>
            link(url).catch(async () => {
              await reason(url);
              if (url.endsWith('.css')) return link(url);
              // Chromium hands a failed preload to the next one who asks, once
              // for each; a `modulepreload` takes it away and then loads the
              // file. WebKit is content with a second preload.
              const again = () => link(url, 'modulepreload');
              await link(url)
                .catch(again)
                .catch(again)
                .catch(() => {});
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
      repeated(() =>
        base().catch((error) => {
          // The loader's own words for a file that did not arrive; an error
          // of the file's code stays what it is.
          if (/dynamically imported|module script/i.test(error))
            Object.assign(error, { lost: true, stuck: !alone });
          throw error;
        }),
      ),
  };
}
