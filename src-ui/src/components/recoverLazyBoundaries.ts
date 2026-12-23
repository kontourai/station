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

/**
 * Station answers again: import each surface that failed once more, one at a
 * time, so a Station that has just started is not asked for all of them
 * together. The failure stays on screen until its import succeeds, and one
 * that fails again keeps its Retry. A newer reconnect replaces this pass.
 */
export async function recoverLazyBoundaries(): Promise<void> {
  const pass = ++latest;
  const failedAgain = new Set<LazyBoundaryLoad>();
  for (const boundary of [...failedLazyBoundaries]) {
    if (pass !== latest) return;
    const { load, retry } = boundary.props;
    if (failedAgain.has(load)) continue;
    try {
      await load();
    } catch {
      failedAgain.add(load);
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
