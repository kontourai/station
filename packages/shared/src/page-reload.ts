/**
 * Decides about every reload for a missing file that nobody pressed: whether, how
 * often, and when again. Reloads that take a page away from somebody, such as
 * after lost access, are not decided here: unsent text must not hold those back.
 *
 * The start of a page, its stylesheets, its late files and the few lines that
 * watch the entry script before any of them runs all ask here, and count in
 * one place: three reloads, and after them one for every ten minutes, or for
 * the network or the person coming back. Time gives one back, never all three:
 * a server that keeps sending an old page would get three more each time.
 *
 * Self-contained: the CLI sends it to the page with `Function.toString`, for the
 * watch that runs before any file of Station's own.
 */

interface PageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The parts of a window this uses; the CLI compiles without the DOM lib. */
export interface ReloadingPage {
  document: {
    visibilityState?: string;
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  };
  location: { href: string; reload(): void };
  performance: { getEntriesByType(type: string): object[] };
  sessionStorage: PageStorage;
  addEventListener(
    type: string,
    listener: (event: any) => void,
    capture?: boolean,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: any) => void,
    capture?: boolean,
  ): void;
}

/**
 * - `reloading`: on its way.
 * - `held`: the caller says no.
 * - `used-up`: the reloads are spent; `nextChance` tells when to ask again.
 * - `no-page`: the page itself doesn't come now, so a reload would lose this one.
 */
export type ReloadAnswer = 'reloading' | 'held' | 'used-up' | 'no-page';

export interface PageReloads {
  /** `held` is asked again right before the reload. */
  reload(held?: () => boolean): Promise<ReloadAnswer>;
  /** Once another reload may be tried. */
  nextChance(): Promise<void>;
}

export function pageReloads(page: ReloadingPage): PageReloads {
  const KEY = 'station-page-reloads';
  const MOST = 3;
  const PAUSE_MS = 600_000;
  const ANSWER_MS = 10_000;

  let chance = false;
  /** Counts this reload, or refuses it. */
  const take = () => {
    const extra = chance;
    chance = false;
    try {
      const { count = 0, last = 0 } = JSON.parse(
        page.sessionStorage.getItem(KEY) ?? '{}',
      );
      // One is given back, however much later the clock says it is.
      const used = count - (count && Date.now() - last >= PAUSE_MS ? 1 : 0);
      if (used >= MOST && !extra) return false;
      page.sessionStorage.setItem(
        KEY,
        JSON.stringify({ count: Math.min(used + 1, MOST), last: Date.now() }),
      );
      return true;
    } catch {
      // Nothing can be counted without storage: one, if the browser tells that
      // this page is no reload already, and then only a chance.
      const [visit] = page.performance.getEntriesByType('navigation');
      const { type } = (visit ?? {}) as { type?: string };
      return extra || (Boolean(type) && type !== 'reload');
    }
  };

  const decide = async (held: () => boolean): Promise<ReloadAnswer> => {
    if (held()) return 'held';
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ANSWER_MS);
    const answer = await fetch(page.location.href, {
      cache: 'no-store',
      // As a browser asks for a page: Station answers 404 to anything else on
      // a deep link. A way to a sign-in page is an answer as well.
      headers: { Accept: 'text/html' },
      redirect: 'manual',
      signal: stop.signal,
    }).catch(() => undefined);
    clearTimeout(timer);
    if (!answer?.ok && answer?.type !== 'opaqueredirect') return 'no-page';
    if (held()) return 'held';
    if (!take()) return 'used-up';
    page.location.reload();
    return 'reloading';
  };
  let asking: Promise<ReloadAnswer> | undefined;

  return {
    // Several files are usually missing together, and one reload serves all.
    reload(held = () => false) {
      asking ??= decide(held).then((answer) => {
        if (answer !== 'reloading') asking = undefined;
        return answer;
      });
      return asking;
    },
    nextChance: () =>
      new Promise((resolve) => {
        const due = () => {
          // A hidden page rests; being seen again is its chance.
          if (page.document.visibilityState === 'hidden') return;
          clearTimeout(timer);
          page.removeEventListener('online', due);
          page.document.removeEventListener('visibilitychange', due);
          chance = true;
          resolve();
        };
        const timer = setTimeout(due, PAUSE_MS);
        page.addEventListener('online', due);
        page.document.addEventListener('visibilitychange', due);
      }),
  };
}
