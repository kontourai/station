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
        if (await reloadForStart(error)) return new Promise(() => {});
        if (!(error as { lost?: boolean }).lost) throw error;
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
 * A start that only a new document can help: a file that is gone after an
 * update, or a module loader that keeps a failure although the file is here.
 * Nothing has been typed yet, so the page loads itself anew, at most three
 * times in two minutes. False when a reload would not help or is used up.
 */
export async function reloadForStart(error: unknown): Promise<boolean> {
  const { gone, stuck } = error as { gone?: boolean; stuck?: boolean };
  if (!gone && !stuck) return false;
  // Several files are usually missing together: one reload serves them all.
  reloading ??= loadPageAnew().then((reloads) => {
    if (!reloads) reloading = undefined;
    return reloads;
  });
  return reloading;
}

let reloading: Promise<boolean> | undefined;

async function loadPageAnew(): Promise<boolean> {
  let reloads: number[];
  try {
    reloads = (
      JSON.parse(sessionStorage.getItem(RELOADS_KEY) ?? '[]') as number[]
    ).filter((at) => Date.now() - at < 120_000);
    if (reloads.length >= 3) return false;
    // Never into a page that cannot be fetched: that would lose this one.
    const page = await fetch(window.location.href, { cache: 'no-store' });
    if (!page.ok) return false;
    sessionStorage.setItem(
      RELOADS_KEY,
      JSON.stringify([...reloads, Date.now()]),
    );
  } catch {
    // No connection, or no storage to count in: a reload could repeat for ever.
    return false;
  }
  window.location.reload();
  return true;
}
