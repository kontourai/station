import type {
  PageReloads,
  ReloadingPage,
} from '@kontourai/station-shared/page-reload';

/** The parts of the page this uses; the CLI compiles without the DOM lib. */
interface PageElement {
  textContent: string | null;
  style: { cssText: string };
  setAttribute(name: string, value: string): void;
  replaceChildren(child: PageElement): void;
  append(child: PageElement): void;
  addEventListener(type: 'click', listener: () => void): void;
}
export interface Page extends ReloadingPage {
  document: ReloadingPage['document'] & {
    body: PageElement;
    getElementById(id: string): PageElement | null;
    createElement(name: string): PageElement;
  };
}

/**
 * Runs inside the page, before any file of Station's own. When the entry
 * script does not arrive there is no code left that could say so, and the page
 * stays empty. This says one sentence, asks for the file with growing pauses,
 * and has the page loaded anew once it can be fetched: the browser's module
 * loader may keep the failure, so only a new document asks again.
 *
 * `reloads` decides whether that is allowed, for this and for the app
 * (`packages/shared/src/page-reload.ts`). A page that keeps failing although
 * its files arrive says so once they are used up, and goes on by itself at the
 * next chance. The app ends the watch when its entry script runs
 * (`stationEntryRuns`).
 *
 * Self-contained: it is serialized with `Function.prototype.toString`, and the
 * page passes its own `window`.
 */
export function watchEntryFile(page: Page, reloads: PageReloads): void {
  // Nothing can be typed or lost here before the app runs. From then on this
  // does nothing any more.
  let over = false;
  const root = () => page.document.getElementById('root') ?? page.document.body;
  const say = (text: string) => {
    const line = page.document.createElement('p');
    line.setAttribute('role', 'status');
    line.textContent = text;
    line.style.cssText =
      'margin:0;padding:40vh 24px 0;text-align:center;font:16px system-ui,sans-serif';
    root().replaceChildren(line);
  };
  const offerReload = () => {
    say('Station could not start, although the connection works.');
    const button = page.document.createElement('button');
    button.textContent = 'Reload Station';
    button.style.cssText = 'display:block;margin:16px auto;padding:12px';
    button.addEventListener('click', () => page.location.reload());
    root().append(button);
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
    const ask = async () => {
      if (asking || over) return;
      asking = true;
      clearTimeout(timer);
      // A request that hangs would keep every later try from asking.
      const stop = new AbortController();
      const limit = setTimeout(() => stop.abort(), 10_000);
      const response = await fetch(file, {
        cache: 'reload',
        signal: stop.signal,
      }).catch(() => null);
      clearTimeout(limit);
      // Gone means a newer version is there, and the page itself is old.
      if (!response?.ok && response?.status !== 404) return later();
      const answer = await reloads.reload(() => over);
      if (answer === 'reloading') return;
      if (answer === 'used-up') {
        offerReload();
        await reloads.nextChance();
      }
      later();
    };
    page.addEventListener('online', ask);
    later();
  };
  page.addEventListener('error', lost, true);
  page.addEventListener('stationEntryRuns', () => {
    over = true;
    page.removeEventListener('error', lost, true);
  });
}
