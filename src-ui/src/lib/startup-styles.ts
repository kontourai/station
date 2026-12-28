import { stationPieces } from '../../../scripts/vite-station-parts.mjs';

/** Chromium gives one that failed an empty sheet, or one it won't show. */
function arrived({ sheet }: HTMLLinkElement): boolean {
  try {
    return Boolean(sheet?.cssRules.length);
  } catch {
    return false;
  }
}

const SETTLED_MS = 10_000;

/** Resolves once the browser has an answer for it, whichever it is. */
const settled = (link: HTMLLinkElement) =>
  new Promise<void>((resolve) => {
    const done = () => resolve();
    if (document.readyState === 'complete') return done();
    link.addEventListener('load', done);
    link.addEventListener('error', done);
    // The page's own load waits for it as well: an answer from before this.
    // Something else may hold that up for ever.
    window.addEventListener('load', done);
    setTimeout(done, SETTLED_MS);
  });

/** The addresses of those that were missing when the page began. */
let missing: Promise<string[]> | undefined;

async function findMissing(): Promise<string[]> {
  const late = [
    ...document.querySelectorAll<HTMLLinkElement>(
      // As the build writes them; anybody else's are no condition.
      'link[rel="stylesheet"][href*="/assets/"]:not([media])',
    ),
  ].filter((link) => !arrived(link));
  await Promise.all(late.map(settled));
  return late.filter((link) => !arrived(link)).map(stationPieces.takeOut);
}

/**
 * The document's own stylesheets are plain links, which a browser asks for
 * once. One that did not arrive is from then on asked for like a piece of a
 * late part, and fails with the same marks (`missingFile`); `untilHere` repeats
 * that. A person's own colour theme comes from elsewhere and is no condition for
 * starting: it is applied once it is here (`color-theme-apply.ts`).
 */
export async function restoreStartupStyles(): Promise<unknown> {
  missing ??= findMissing();
  return Promise.all((await missing).map(stationPieces.piece));
}
