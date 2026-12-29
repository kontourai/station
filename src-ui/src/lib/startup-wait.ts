import {
  pageReloads,
  type ReloadAnswer,
} from '@kontourai/station-shared/page-reload';

/**
 * Why a file of Station's own is not here, or `undefined` for every other
 * error: code that arrived and failed is not a missing file. The build's import
 * helper sets the marks (`scripts/vite-station-parts.mjs`).
 *
 * - `lost`: nobody answered; it comes with the connection.
 * - `refused`: somebody answered without having it, such as a sign-in page.
 * - `gone`: an update took it.
 * - `stuck`: it is here, but the browser's module loader keeps a failure.
 *
 * Only a new document helps for the last two.
 */
export function missingFile(
  error: unknown,
): 'lost' | 'refused' | 'gone' | 'stuck' | undefined {
  const marks = (error ?? {}) as Record<string, unknown>;
  return (['gone', 'stuck', 'refused', 'lost'] as const).find(
    (mark) => marks[mark],
  );
}

/**
 * Whether only a reload brings a part that failed. `stuck` is asked for again
 * all the same, as some browsers let go of the failure.
 */
export type NeedsReload = boolean | 'stuck';
export function needsReload(error: unknown): NeedsReload {
  const missing = missingFile(error);
  return missing === 'stuck' ? missing : missing === 'gone';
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

let used = false;
/**
 * Somebody pressed, typed, pasted, dropped or scrolled here, or another app
 * handed something over. From then on Station never reloads this page by itself:
 * nobody has to know who holds what, as there is always one more who does. It
 * stays so until the page is left.
 */
export const pageIsUsed = () => {
  used = true;
};
export const pageWasUsed = () => used;
for (const type of [
  'pointerdown',
  'keydown',
  'click',
  'input',
  'paste',
  'drop',
  'wheel',
])
  globalThis.window?.addEventListener(type, pageIsUsed, {
    capture: true,
    passive: true,
  });

/** Decides about every reload for a missing file that nobody pressed. */
const reloads = globalThis.window && pageReloads(window);

/**
 * Loads the page anew where only a new document can help: a file that is gone
 * after an update, or a module loader that keeps refusing. `undefined` when
 * this error needs none.
 */
export async function reloadForStart(
  error: unknown,
  /** Also asked right before the reload: somebody may have begun something. */
  held?: () => boolean,
): Promise<ReloadAnswer | undefined> {
  if (!['gone', 'stuck'].includes(missingFile(error)!)) return undefined;
  return reloads?.reload(() => used || Boolean(held?.()));
}

/**
 * For code Station cannot start without: its first files, the shell, Home and
 * Chat. One that did not arrive is waited for, with one sentence on the start
 * screen, and never reported as a failure. Where only a new document helps,
 * the page loads itself anew. Code that arrived and failed rejects, and is the
 * caller's to show. So does a missing file once the start `isOver`: it ended
 * otherwise, and nobody waits any more.
 */
export async function untilHere<T>(
  open: () => Promise<T>,
  isOver: () => boolean = () => false,
): Promise<T> {
  let arrived: (() => void) | undefined;
  try {
    for (let tries = 0; ; tries += 1) {
      try {
        return await open();
      } catch (error) {
        const missing = missingFile(error);
        // Whoever refused it may do so for ever: the caller offers a way out.
        if (!missing || missing === 'refused' || isOver()) throw error;
        const answer = await reloadForStart(error, isOver);
        if (answer === 'reloading') return new Promise(() => {});
        // Only a press may reload it now, or a later chance.
        if (answer === 'used-up' || answer === 'held') throw error;
        // A single lost file is usually here again before this is read.
        if (tries) arrived ??= sayWaiting();
        await nextTry(WAITS_MS[Math.min(tries, WAITS_MS.length - 1)]!);
        if (isOver()) throw error;
      }
    }
  } finally {
    arrived?.();
  }
}

/** How long before each look behind a screen that offers a way out. */
const LOOKS_MS = [5_000, 10_000, 30_000] as const;

/** After its wait, or at once when the network or the person is back. */
function nextLook(ms: number): Promise<void> {
  return new Promise((resolve) => {
    // A hidden page rests; being seen again is its next look.
    const look = () => {
      if (document.visibilityState === 'hidden') return;
      clearTimeout(timer);
      window.removeEventListener('online', look);
      document.removeEventListener('visibilitychange', look);
      resolve();
    };
    const timer = setTimeout(look, ms);
    window.addEventListener('online', look);
    document.addEventListener('visibilitychange', look);
  });
}

/**
 * Goes on where `untilHere` gave a missing file up and a screen offers a way
 * out: whoever answered in Station's place may be gone. It looks calmly, says
 * nothing while the answer stays the same, and opens Station by itself. Code
 * that arrived and failed rejects here as well.
 */
export async function lookAgain<T>(
  open: () => Promise<T>,
  stillMissing: (error: unknown) => void,
): Promise<T> {
  let chance: Promise<void> | undefined;
  for (let looks = 0; ; looks += 1) {
    // Asking for the file costs nothing; a reload waits for its chance.
    await Promise.race([
      nextLook(LOOKS_MS[Math.min(looks, LOOKS_MS.length - 1)]!),
      ...(chance ? [chance] : []),
    ]);
    try {
      return await open();
    } catch (error) {
      if (!missingFile(error)) throw error;
      const answer = chance ? undefined : await reloadForStart(error);
      if (answer === 'reloading') return new Promise(() => {});
      if (answer === 'used-up')
        chance = reloads?.nextChance().then(() => {
          chance = undefined;
        });
      stillMissing(error);
    }
  }
}
