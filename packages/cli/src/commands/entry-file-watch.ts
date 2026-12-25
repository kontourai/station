/** The parts of the page this uses; the CLI compiles without the DOM lib. */
interface PageElement {
  textContent: string | null;
  style: { cssText: string };
  setAttribute(name: string, value: string): void;
  replaceChildren(child: PageElement): void;
  append(child: PageElement): void;
  addEventListener(type: 'click', listener: () => void): void;
}
export interface Page {
  document: {
    body: PageElement;
    getElementById(id: string): PageElement | null;
    createElement(name: string): PageElement;
  };
  location: { reload(): void };
  performance: {
    getEntriesByType(type: 'navigation'): { type?: string }[];
  };
  sessionStorage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
  addEventListener(
    type: string,
    listener: (event: { target: unknown }) => void,
    capture?: boolean,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: { target: unknown }) => void,
    capture?: boolean,
  ): void;
}

/**
 * Runs inside the page, before any file of Station's own. When the entry
 * script does not arrive there is no code left that could say so, and the page
 * stays empty. This says one sentence, asks for the file with growing pauses,
 * and reloads once it can be fetched: the browser's module loader may keep the
 * failure, so only a new document asks again.
 *
 * A page that keeps failing although its files arrive says so after three
 * reloads in two minutes, instead of reloading for ever. The app itself ends
 * the watch when its entry script runs (`stationEntryRuns`), and shares the
 * count of reloads (`src-ui/src/lib/startup-wait.ts`).
 *
 * Self-contained: it is serialized with `Function.prototype.toString`, and the
 * page passes its own `window`.
 */
export function watchEntryFile(page: Page): void {
  const key = 'station-entry-reloads';
  const root = () => page.document.getElementById('root') ?? page.document.body;
  const say = (text: string) => {
    const line = page.document.createElement('p');
    line.setAttribute('role', 'status');
    line.textContent = text;
    line.style.cssText =
      'margin:0;padding:40vh 24px 0;text-align:center;font:16px system-ui,sans-serif';
    (
      page.document.getElementById('root') ?? page.document.body
    ).replaceChildren(line);
  };
  const lost = (event: { target: unknown }) => {
    const script = event.target as { type?: string; src?: string };
    if (script.type !== 'module' || !script.src) return;
    const file = script.src;
    page.removeEventListener('error', lost, true);
    say('Waiting for the connection. Station opens by itself.');
    let pause = 500;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    const later = () => {
      asking = false;
      timer = setTimeout(ask, pause);
      pause = Math.min(pause * 2, 30_000);
    };
    const ask = () => {
      if (asking) return;
      asking = true;
      clearTimeout(timer);
      fetch(file, { cache: 'reload' }).then((response) => {
        // Gone means a newer version is there, and the page itself is old.
        if (!response.ok && response.status !== 404) return later();
        let mayReload = true;
        try {
          const reloads = JSON.parse(
            page.sessionStorage.getItem(key) ?? '[]',
          ).filter((at: number) => Date.now() - at < 120_000);
          mayReload = reloads.length < 3;
          if (mayReload)
            page.sessionStorage.setItem(
              key,
              JSON.stringify([...reloads, Date.now()]),
            );
        } catch {
          // Nothing can be counted without storage: one reload, never a second.
          mayReload =
            page.performance.getEntriesByType('navigation')[0]?.type !==
            'reload';
        }
        if (mayReload) return page.location.reload();
        say('Station could not start, although the connection works.');
        const button = page.document.createElement('button');
        button.textContent = 'Reload Station';
        button.style.cssText = 'display:block;margin:16px auto;padding:12px';
        button.addEventListener('click', () => page.location.reload());
        root().append(button);
      }, later);
    };
    page.addEventListener('online', ask);
    later();
  };
  page.addEventListener('error', lost, true);
  page.addEventListener('stationEntryRuns', () =>
    page.removeEventListener('error', lost, true),
  );
}
