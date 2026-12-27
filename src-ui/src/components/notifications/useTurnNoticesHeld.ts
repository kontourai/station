import { useEffect, useState } from 'react';
import { hostLayerOf, layerToken } from '../overlay-layer';

/** What covers the page and takes the person's attention while it is there. */
const COVERS = '[aria-modal="true"], dialog[open], .sidebar-backdrop';
const FLOATING = '[role="dialog"], [role="menu"], [role="listbox"]';
const TOP_BAR = '.app-toolbar';
/** Often enough to be gone before a hand arrives, seldom enough for a stream. */
const LOOK_EVERY_MS = 100;

const shown = (element: Element) => element.checkVisibility?.() ?? true;

/** Whether a drawer, sheet, dialog or menu is open. */
function somethingOpen(): boolean {
  if ([...document.querySelectorAll(COVERS)].some(shown)) return true;
  const popover = layerToken('--layer-popover') || 1000;
  return [...document.querySelectorAll<HTMLElement>(FLOATING)].some(
    (element) =>
      // A list that is part of the page has no layer of its own.
      shown(element) && hostLayerOf(element, null) >= popover,
  );
}

/**
 * Whether a notice about finished or failed chats has to wait: never over
 * something that is open, nor under a finger that is on the top bar. Watches
 * the page only while there is such a notice.
 */
export function useTurnNoticesHeld(waiting: boolean): boolean {
  const [open, setOpen] = useState(() => waiting && somethingOpen());
  const [touching, setTouching] = useState(false);
  // Looked at before the first paint, or the notice would flash up and go.
  const [watched, setWatched] = useState(waiting);
  let covered = open;
  if (watched !== waiting) {
    // This very pass must answer right: what it lets through counts as shown.
    covered = waiting && somethingOpen();
    setWatched(waiting);
    setOpen(covered);
  }
  useEffect(() => {
    if (!waiting) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setOpen(somethingOpen());
      }, LOOK_EVERY_MS);
    };
    const observer = new MutationObserver(look);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-modal', 'open', 'role', 'hidden', 'class'],
    });
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(TOP_BAR))
        setTouching(true);
    };
    const up = () => setTouching(false);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      setTouching(false);
    };
  }, [waiting]);
  return waiting && (covered || touching);
}
