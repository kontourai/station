/**
 * The shell's slot for a detail view's mobile action bar (`DetailHeader`'s
 * `mobileFooter`).
 *
 * The bar is `position: fixed` to the bottom of the screen, but the route
 * outlet (`.content-view`) ends at the bar so a control scrolls clear of it. A
 * bar that stayed a DOM descendant of the outlet would therefore sit below its
 * ancestor's clip: out of reach of anything that judges a control by the
 * scrollports around it, and it is where nobody should look for the shell's own
 * bottom chrome. The bar mounts here instead, a sibling of the route outlet and
 * of the chat dock, after the one and before the other, so the tab order runs
 * from the form to Cancel and Save and on to the dock.
 *
 * `DetailHeader.css` keys the outlet's and the framed editor pane's end-at-the-bar
 * margins on a bar being present in this slot.
 */
import { useSyncExternalStore } from 'react';

let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function registerSlot(element: HTMLElement | null): void {
  if (slot === element) return;
  slot = element;
  for (const listener of Array.from(listeners)) listener();
}

/** The mounted slot, or null while the shell has not mounted one. */
export function useDetailFooterSlot(): HTMLElement | null {
  return useSyncExternalStore(
    subscribe,
    () => slot,
    () => null,
  );
}

/**
 * Mount once, in the shell, next to the route outlet. `hidden` follows the
 * outlet: a surface that hides and inerts the route (the full-screen dock)
 * takes the bar with it.
 */
export function DetailFooterSlot({ hidden }: { hidden?: boolean }) {
  return (
    <div
      className="detail-footer-slot"
      data-detail-footer-slot=""
      ref={registerSlot}
      style={hidden ? { visibility: 'hidden' } : undefined}
      inert={hidden || undefined}
      aria-hidden={hidden || undefined}
    />
  );
}
