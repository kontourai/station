/** How long to wait before each try for the start; the last repeats. */
const WAITS_MS = [2_000, 5_000, 15_000, 30_000] as const;

function sayWaiting() {
  const root = document.getElementById('root');
  if (!root || root.querySelector('[data-startup-waiting]')) return;
  const line = document.createElement('p');
  line.dataset.startupWaiting = '';
  line.setAttribute('role', 'status');
  line.textContent = 'Waiting for the connection. Station opens by itself.';
  (root.querySelector('.station-startup') ?? root).append(line);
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
 * The app's first files, which nothing can go on without. One that did not
 * arrive is waited for, with one sentence on the start screen. A file that is
 * gone belongs to an older version, so the page is loaded anew, once. Anything
 * else is a failure of the app, and the caller's to show.
 */
export async function untilStartFilesAreHere<T>(
  open: () => Promise<T>,
): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      const opened = await open();
      document.querySelector('[data-startup-waiting]')?.remove();
      return opened;
    } catch (error) {
      if (await reloadForStart(error)) return new Promise(() => {});
      const { lost } = error as { lost?: boolean };
      if (!lost) throw error;
      sayWaiting();
      await nextTry(WAITS_MS[Math.min(tries, WAITS_MS.length - 1)]!);
    }
  }
}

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
