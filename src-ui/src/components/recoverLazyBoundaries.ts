import { offerReload } from '../lib/reload-station';
import { missingFile, reloadForStart } from '../lib/startup-wait';
import { failedLazyBoundaries, type LazyBoundaryLoad } from './LazyBoundary';

/** Long enough for a loaded surface to mount and run its effects. */
const MOUNT_WINDOW_MS = 500;

/**
 * A surface may focus itself when it mounts. That is right after a press and
 * wrong when the connection put it there: someone may be typing elsewhere. So
 * the first focus a recovered surface takes goes back, unless the person moved
 * it or a modal needs it.
 */
function keepFocus(): () => void {
  const held = document.activeElement;
  if (!(held instanceof HTMLElement) || held === document.body) return () => {};
  const stop = () => {
    document.removeEventListener('focusin', giveBack, true);
    document.removeEventListener('pointerdown', stop, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Tab') stop();
  };
  const giveBack = (event: FocusEvent) => {
    if (event.target === held) return;
    stop();
    if (
      held.isConnected &&
      !(event.target as Element).closest('[aria-modal="true"]')
    )
      held.focus({ preventScroll: true });
  };
  document.addEventListener('focusin', giveBack, true);
  document.addEventListener('pointerdown', stop, true);
  document.addEventListener('keydown', onKey, true);
  return stop;
}

let latest = 0;

/** Two parts in a row without an answer: the connection is still gone. */
const GIVE_UP_AFTER = 2;

/**
 * Import each surface that failed once more, one at a time, so a Station that
 * has just started is not asked for all of them together. The failure stays on
 * screen until its import succeeds, and one that fails again keeps its Retry.
 * While nothing answers, the pass ends early, and the parts it tried go to the
 * end of the line. A newer pass replaces this one.
 */
export async function recoverLazyBoundaries(): Promise<void> {
  const pass = ++latest;
  const failedAgain = new Set<LazyBoundaryLoad>();
  let unanswered = 0;
  for (const boundary of [...failedLazyBoundaries]) {
    if (pass !== latest) return;
    const { load, retry } = boundary.props;
    if (failedAgain.has(load)) continue;
    try {
      await load();
      unanswered = 0;
    } catch (error) {
      const missing = missingFile(error);
      failedAgain.add(load);
      if (pass !== latest) return;
      // Where only a new document helps, it costs nothing while nobody has
      // touched this one; after that the card offers the reload.
      if (missing === 'stuck' && (await reloadForStart(error)) === 'reloading')
        return;
      const waiting = [...failedLazyBoundaries].filter(
        (part) => part.props.load === load,
      );
      for (const part of waiting) failedLazyBoundaries.delete(part);
      // A file that is gone does not come back; the others wait their turn.
      if (missing === 'gone') {
        offerReload();
        for (const part of waiting) part.onNeedsReload(true);
        continue;
      }
      for (const part of waiting) failedLazyBoundaries.add(part);
      // Station answered. The part offers the reload, and is still asked for.
      if (missing === 'stuck') {
        for (const part of waiting) part.onNeedsReload(missing);
        continue;
      }
      unanswered += 1;
      if (unanswered >= GIVE_UP_AFTER) return;
      continue;
    }
    if (pass !== latest) return;
    // Gone, or already retried by hand.
    if (!failedLazyBoundaries.has(boundary)) continue;
    const release = keepFocus();
    retry();
    window.setTimeout(release, MOUNT_WINDOW_MS);
  }
}
