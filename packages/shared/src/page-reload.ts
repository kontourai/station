/**
 * Decides about every reload for a missing file that nobody pressed: whether, how
 * often, and when again. Reloads that take a page away from somebody, such as
 * after lost access, are not decided here: unsent text must not hold those back.
 *
 * The start of a page, its stylesheets, its late files and the few lines that
 * watch the entry script before any of them runs all ask here, and count in
 * one place. Three reloads belong to one run. After them it takes ten minutes,
 * or the network or the person coming back, for one more. A run is over ten
 * minutes after its last reload, so failures that keep a distance count as well.
 *
 * Self-contained: the CLI sends it to the page with `Function.toString`, for the
 * watch that runs before any file of Station's own.
 */

interface PageStorage {
  readonly length: number;
  key(index: number): string | null;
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
  localStorage?: PageStorage;
  sessionStorage: PageStorage;
  dispatchEvent(event: any): boolean;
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
 * - `held`: something typed or chosen here would be lost, or the caller says no.
 * - `used-up`: the run's reloads are spent; `nextChance` tells when to ask again.
 * - `no-page`: the page itself doesn't come now, so a reload would lose this one.
 */
export type ReloadAnswer = 'reloading' | 'held' | 'used-up' | 'no-page';

export interface PageReloads {
  /** `alsoHeld` is asked again right before the reload. */
  reload(alsoHeld?: () => boolean): Promise<ReloadAnswer>;
  /** Once another reload may be tried. */
  nextChance(): Promise<void>;
  /** Whether somebody has pressed, typed or dropped anything here. */
  touched(): boolean;
  /** Whether typed text or chosen files would be lost, as far as known here. */
  unsent(): boolean;
}

export function pageReloads(page: ReloadingPage): PageReloads {
  const KEY = 'station-page-reloads';
  const MOST = 3;
  const PAUSE_MS = 600_000;
  const ANSWER_MS = 10_000;

  let touched = false;
  // Files leave their field at once, so only that some were chosen is known.
  let files = false;
  const fields = new Set<any>();
  const listen = (types: string[], listener: (event: any) => void) => {
    for (const type of types) page.addEventListener(type, listener, true);
  };
  listen(['pointerdown', 'keydown', 'input', 'drop', 'paste'], () => {
    touched = true;
  });
  listen(['input'], ({ target }) => {
    // A choice is no text, and what somebody searched for is no work.
    const kind = `${target?.type} ${target?.getAttribute?.('role')}`;
    if (!/checkbox|radio|range|color|select|search|combobox/.test(kind))
      fields.add(target);
  });
  listen(['change', 'drop', 'paste'], (event) => {
    const carried = event.dataTransfer ?? event.clipboardData ?? event.target;
    if (carried?.files?.length) files = true;
  });
  /** Whether this very text is saved here: a draft that a reload brings back. */
  const saved = (text: string) => {
    // Too short to tell a draft from a setting.
    if (text.length < 12) return false;
    const written = JSON.stringify(text).slice(1, -1);
    return (['localStorage', 'sessionStorage'] as const).some((name) => {
      try {
        const storage = page[name]!;
        for (let at = 0; at < storage.length; at += 1) {
          const value = storage.getItem(storage.key(at)!) ?? '';
          if (value.includes(text) || value.includes(written)) return true;
        }
      } catch {
        // Storage that can't be read keeps nothing.
      }
      return false;
    });
  };
  /**
   * What a reload would lose: chosen files, text that stands in a field and is
   * not saved, also where the field can't be seen just now, and whatever its
   * owner would hold the browser up for.
   */
  const unsent = () => {
    const typed = [...fields].some((field) => {
      const text = field?.isConnected
        ? String(field.value ?? field.textContent ?? '')
        : '';
      return text.trim() && !saved(text);
    });
    const leaving = new Event('beforeunload', { cancelable: true });
    return files || typed || !page.dispatchEvent(leaving);
  };

  let chance = false;
  /** Counts this reload, or refuses it. */
  const take = () => {
    const extra = chance;
    chance = false;
    try {
      const { count = 0, last = 0 } = JSON.parse(
        page.sessionStorage.getItem(KEY) ?? '{}',
      );
      const run = Math.abs(Date.now() - last) < PAUSE_MS ? count : 0;
      if (run >= MOST && !extra) return false;
      page.sessionStorage.setItem(
        KEY,
        JSON.stringify({ count: run + 1, last: Date.now() }),
      );
      return true;
    } catch {
      // Nothing can be counted without storage: one, and then only a chance.
      const [visit] = page.performance.getEntriesByType('navigation');
      return extra || (visit as { type?: string })?.type !== 'reload';
    }
  };

  const decide = async (alsoHeld: () => boolean): Promise<ReloadAnswer> => {
    const held = () => unsent() || alsoHeld();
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
    reload(alsoHeld = () => false) {
      asking ??= decide(alsoHeld).then((answer) => {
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
    touched: () => touched,
    unsent,
  };
}
