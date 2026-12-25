/**
 * Why a file of Station's own is not here, or `undefined` for every other
 * error: code that arrived and failed is not a missing file. The build's import
 * helper sets the marks (`scripts/vite-station-parts.mjs`).
 *
 * - `lost`: it did not arrive; it comes with the connection.
 * - `gone`: it no longer exists, usually after an update.
 * - `stuck`: it is here, but the browser's module loader keeps a failure.
 *
 * Only a new document helps for the last two.
 */
export function missingFile(
  error: unknown,
): 'lost' | 'gone' | 'stuck' | undefined {
  const marks = (error ?? {}) as Record<string, unknown>;
  return (['gone', 'stuck', 'lost'] as const).find((mark) => marks[mark]);
}

/** How long to wait before each try for the start; the last repeats. */
const WAITS_MS = [500, 2_000, 5_000, 15_000, 30_000] as const;

/** What every start screen says while a file it needs has not arrived. */
export const WAITING_FOR_FILES =
  'Waiting for the connection. Station opens by itself.';

let waits = 0;
const listeners = new Set<() => void>();

/**
 * The sentence replaces the step on whichever start screen is up: the launch
 * splash, which is plain elements and gets it here, and the screens React
 * draws after it, which read it (`StationPreparingSurface`).
 */
function show() {
  for (const listener of listeners) listener();
  document.querySelector('[data-startup-waiting]')?.remove();
  const splash = document.querySelector(
    '.station-startup:not(.station-preparing)',
  );
  if (!waits || !splash) return;
  const line = document.createElement('p');
  line.dataset.startupWaiting = '';
  line.setAttribute('role', 'status');
  line.textContent = WAITING_FOR_FILES;
  splash.append(line);
}

/** Says it until the returned function is called, once per missing file. */
export function sayWaiting(): () => void {
  waits += 1;
  if (waits === 1) show();
  let over = false;
  return () => {
    if (over) return;
    over = true;
    waits -= 1;
    if (waits === 0) show();
  };
}

export const isWaitingForFiles = () => waits > 0;
export function onWaitingForFiles(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The next try: after its wait, or at once when the network is back. */
function nextTry(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener('online', done);
  });
}

/**
 * For code Station cannot start without: its first files, the shell, Home and
 * Chat. One that did not arrive is waited for, with one sentence on the start
 * screen, and never reported as a failure. Where only a new document helps,
 * the page loads itself anew. Code that arrived and failed rejects, and is the
 * caller's to show.
 */
export async function untilHere<T>(open: () => Promise<T>): Promise<T> {
  let arrived: (() => void) | undefined;
  try {
    for (let tries = 0; ; tries += 1) {
      try {
        return await open();
      } catch (error) {
        if (!missingFile(error)) throw error;
        const reloads = await reloadForStart(error);
        if (reloads) return new Promise(() => {});
        if (reloads === false) throw error;
        // A single lost file is usually here again before this is read.
        if (tries) arrived ??= sayWaiting();
        await nextTry(WAITS_MS[Math.min(tries, WAITS_MS.length - 1)]!);
      }
    }
  } finally {
    arrived?.();
  }
}

let touched = false;
for (const press of ['pointerdown', 'keydown'])
  globalThis.document?.addEventListener(
    press,
    () => {
      touched = true;
    },
    { capture: true, once: true },
  );

/** Whether a press or a key has reached this page: a reload could lose work. */
export const pageWasTouched = () => touched;

/** Shared with the page's own watch (`watchEntryFile` in the CLI). */
const RELOADS_KEY = 'station-entry-reloads';

/**
 * Loads the page anew where only a new document can help: a file that is gone
 * after an update, or a module loader that keeps refusing. Several files are
 * usually missing together, and one reload serves them all. `false` when the
 * reloads are used up, `undefined` when this error needs none or the page
 * itself cannot be fetched now: a reload would lose this one.
 */
export async function reloadForStart(
  error: unknown,
): Promise<boolean | undefined> {
  if (!['gone', 'stuck'].includes(missingFile(error)!)) return undefined;
  reloading ??= loadPageAnew().then((reloads) => {
    if (!reloads) reloading = undefined;
    return reloads;
  });
  return reloading;
}

let reloading: Promise<boolean | undefined> | undefined;

async function loadPageAnew(): Promise<boolean | undefined> {
  const page = await fetch(window.location.href, { cache: 'no-store' }).catch(
    () => undefined,
  );
  if (!page?.ok) return undefined;
  if (!countReload()) return false;
  window.location.reload();
  return true;
}

/** At most three reloads in two minutes; one where nothing can be counted. */
function countReload(): boolean {
  try {
    const reloads = (
      JSON.parse(sessionStorage.getItem(RELOADS_KEY) ?? '[]') as number[]
    ).filter((at) => Date.now() - at < 120_000);
    if (reloads.length >= 3) return false;
    sessionStorage.setItem(
      RELOADS_KEY,
      JSON.stringify([...reloads, Date.now()]),
    );
    return true;
  } catch {
    const [visit] = performance.getEntriesByType('navigation');
    return (visit as PerformanceNavigationTiming)?.type !== 'reload';
  }
}
