/** Pauses before the second, third and fourth try. */
export const PAUSES_MS = [250, 1_000, 3_000];
/** A link tells only its end: so long may it take, unless others arrive. */
export const LINK_MS = 120_000;
/** A request that shows its progress: so long may it stand still. */
export const STILL_MS = 30_000;
/** How often a wait is looked at. A longer gap means the computer slept. */
const LOOK_MS = 5_000;

/**
 * Asks for the pieces of an on-demand part until they are here.
 *
 * This runs in the page: `vite-import-retry.ts` makes Vite's import helper use
 * it, and `startup-styles.ts` asks through it for the document's own styles.
 *
 * - Every script is preloaded before the browser's module loader sees it. That
 *   loader keeps a failure: WebKit never asks again for an inner file that
 *   failed once, so a retried import would replay it until a reload. A plain
 *   preload stays outside the loader (`modulepreload` does not), and hands it
 *   the same response, so no file is asked for twice, with or without a cache.
 * - A link does not say why it failed; `fetch` asks once more and tells the
 *   failures apart. Each is asked again a few times, except the first:
 *   - `gone`: an update took the file. Only Station's own entry page can tell,
 *     by naming another build: a sign-in page, a hotel's network or a proxy
 *     answers with a 404 or a page of its own as well.
 *   - `refused`: somebody answers, but not with the file.
 *   - `lost`: nobody answers, or only that Station is not ready.
 * - A piece that stays away rejects without an import, so a later try, by hand
 *   or when the connection is back, starts clean. Its error carries the mark.
 *
 * @param {readonly number[]} pauses
 */
export function stationParts(pauses) {
  /** @type {Map<string, Promise<unknown>>} */
  const arriving = new Map();
  // A successful import proves more than a preload (which can return HTML).
  // Keep its dependencies available even if a later, overlapping import
  // fails after an update removed this build from Station.
  const loaded = Promise.resolve();

  /** Tries again only for a file that did not arrive. */
  const repeated = async (ask) => {
    for (const ms of pauses) {
      try {
        return await ask();
      } catch (error) {
        if (!error.lost && !error.refused) throw error;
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

  /** @type {Set<{ moved: number, limit: number, give: () => void }>} */
  const waits = new Set();
  let clock;
  /**
   * Calls `give` once nothing has `moved` for `limit`, at the next look. After
   * a sleep the time starts over, and so it does at each look of a hidden page,
   * whose browser looks once a minute at most.
   */
  const watch = (limit, give) => {
    const wait = { moved: Date.now(), limit, give };
    waits.add(wait);
    let last = Date.now();
    clock ??= setInterval(() => {
      const now = Date.now();
      const slept = now - last > 2 * LOOK_MS;
      last = now;
      for (const one of [...waits])
        if (slept) one.moved = now;
        else if (now - one.moved >= one.limit) end(one).give();
    }, LOOK_MS);
    return wait;
  };
  const end = (wait) => {
    waits.delete(wait);
    if (!waits.size) {
      clearInterval(clock);
      clock = undefined;
    }
    return wait;
  };

  /** The answer, read to its end if `whole`; nothing if none came. */
  const ask = async (url, init) => {
    const stop = new AbortController();
    const wait = watch(STILL_MS, () => stop.abort());
    try {
      const response = await fetch(url, { ...init, signal: stop.signal });
      const decoder = new TextDecoder();
      const reader = response.body?.getReader();
      let text = '';
      try {
        for (;;) {
          wait.moved = Date.now();
          const { done, value } = (await reader?.read()) ?? { done: true };
          if (done) return { response, whole: true, text };
          // Only the entry page is looked at, and it is short.
          if (text.length < 50_000)
            text += decoder.decode(value, { stream: true });
        }
      } catch {
        return { response, whole: false, text };
      }
    } catch {
      return {};
    } finally {
      end(wait);
    }
  };

  /**
   * Past the service worker, which leaves an address with a query alone, and
   * past every saved copy.
   */
  const askStation = (url) => ask(`${url}?current`, { cache: 'no-store' });

  /**
   * Whether Station has another build than this page: its entry page starts
   * with another script. Anybody else's page proves nothing.
   */
  let looking;
  const outdated = () => {
    looking ??= (async () => {
      const [mine] = document.querySelectorAll('script[type=module][src]');
      if (!mine) return false;
      const { response, whole, text } = await askStation(
        new URL('/', mine.src).href,
      );
      if (!response?.ok || !whole || !text.includes('class="station-startup"'))
        return false;
      const first = /<script type="module"[^>]* src="([^"]+)"/.exec(text)?.[1];
      return Boolean(first) && new URL(first, mine.src).href !== mine.src;
    })().finally(() => {
      looking = undefined;
    });
    return looking;
  };

  /** Whether somebody answered, but not with the file. */
  const isRefusal = ({ response }) =>
    response?.ok
      ? /^text\/html/i.test(response.headers.get('content-type') ?? '')
      : response?.status < 500 && ![408, 429].includes(response.status);

  /** Rejects with the reason a file did not arrive. */
  const reason = async (url) => {
    let answer = await ask(url);
    // A browser may have kept a stranger's answer under this address.
    if (isRefusal(answer)) answer = await ask(url, { cache: 'reload' });
    // No answer can also be a service worker that turned one down.
    if (!answer.response) answer = await askStation(url);
    if (isRefusal(answer))
      throw failed(url, { [(await outdated()) ? 'gone' : 'refused']: true });
    if (!answer.response?.ok || !answer.whole)
      throw failed(url, { lost: true });
  };

  const knowsModulePreload = () =>
    document.createElement('link').relList?.supports?.('modulepreload') ??
    false;

  /** Where a stylesheet that failed stood: the order of styles decides. */
  const places = new Map();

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
      const fail = () => {
        end(wait);
        element.onload = element.onerror = null;
        if (element.rel === 'stylesheet') {
          const place = document.createComment('');
          places.set(url, place);
          element.replaceWith(place);
        } else element.remove();
        reject(failed(url, { lost: true }));
      };
      const wait = watch(LINK_MS, fail);
      element.onload = () => {
        end(wait);
        // A line on which files arrive is slow, not dead.
        for (const other of waits)
          if (other.limit === LINK_MS) other.moved = Date.now();
        resolve();
      };
      element.onerror = fail;
      const place = places.get(url);
      if (place) place.replaceWith(element);
      else document.head.appendChild(element);
    });

  return {
    /**
     * A stylesheet of the document itself that did not arrive: a browser asks
     * for it only once. Its address is then a `piece` like any other, which
     * comes to where the link stood.
     */
    takeOut(link) {
      const place = document.createComment('');
      places.set(link.href, place);
      link.replaceWith(place);
      return link.href;
    },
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
              // Safari knows it since 17. Before that, nobody would answer.
              const again = () =>
                knowsModulePreload()
                  ? link(url, 'modulepreload')
                  : Promise.reject();
              await link(url)
                .catch(again)
                .catch(again)
                .catch(() => {});
            }),
          ).catch(async (error) => {
            // A lost dependency stops the import, so the module below never
            // checks whether an update replaced this page. Ask once here.
            if (error.lost && (await outdated()))
              throw failed(url, { gone: true });
            throw error;
          });
      arriving.set(url, asked);
      // Only a piece that is here is remembered.
      asked.catch(() => {
        if (arriving.get(url) === asked) arriving.delete(url);
      });
      return asked;
    },
    /**
     * The import itself, once its pieces are here. It can still fail when the
     * browser fetches a file anew. `stuck` tells that every piece was here:
     * a module loader that keeps the failure then needs a new document.
     *
     * A part that is one file comes without `pieces`. Browsers ask for it
     * again, but do not say why it failed. Nor do they for a page that came in
     * place of a script. Its preload succeeds, so check every piece that
     * hasn't already been used by a successful import.
     */
    module: async (base, pieces) => {
      const result = await repeated(() =>
        base().catch(async (error) => {
          // The loader's own words for a file that did not arrive; an error
          // of the file's code stays what it is.
          if (!/dynamically imported|module script/i.test(error)) throw error;
          if (await outdated()) throw Object.assign(error, { gone: true });
          const unverified = pieces.filter(
            (url) => arriving.get(url) !== loaded,
          );
          await Promise.all(unverified.map(reason)).catch((missing) => {
            // Another import may have finished while we asked.
            for (const url of unverified)
              if (arriving.get(url) !== loaded) arriving.delete(url);
            throw missing;
          });
          throw Object.assign(error, { lost: true, stuck: pieces.length > 0 });
        }),
      );
      for (const url of pieces) arriving.set(url, loaded);
      return result;
    },
  };
}

/** The page's own: whoever asks here for the same file shares one request. */
export const stationPieces = stationParts(PAUSES_MS);
