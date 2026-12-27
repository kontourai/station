import { type RefObject, useLayoutEffect, useSyncExternalStore } from 'react';

/**
 * The top bar's trail and the page's heading know each other through this:
 * the bar ends with the page's own name, and the page drops the line above
 * its heading while the bar shows the way. Both sit above the route, apart
 * from each other.
 */
let pageName: string | null = null;
let trails = 0;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The name in a heading, without its mark, its state or its buttons. */
function nameIn(heading: HTMLElement): string | null {
  // Renaming puts a field there; the page keeps its name until that is saved.
  if (heading.querySelector('input, textarea')) return pageName;
  const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    // Only what is hidden inside the heading: a dialog or the start screen
    // hides the whole page, and the page keeps its name behind it.
    const hidden = text.parentElement?.closest('[aria-hidden="true"], svg');
    const inHeading = hidden && hidden !== heading && heading.contains(hidden);
    if (text.textContent?.trim() && !inHeading) return text.textContent.trim();
  }
  return null;
}

function publish(next: string | null) {
  if (next === pageName) return;
  pageName = next;
  changed();
}

/**
 * Publishes what the heading says: before the page paints, and again when a
 * part of the heading changes by itself, such as a renamed agent.
 */
export function usePublishPageName(
  heading: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    publish(heading.current && nameIn(heading.current));
  });
  useLayoutEffect(() => {
    const element = heading.current;
    if (!element) return;
    const observer = new MutationObserver(() => publish(nameIn(element)));
    observer.observe(element, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
      publish(null);
    };
  }, [heading]);
}

/** What the page on screen calls itself, once its heading is there. */
export function usePageName(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => pageName,
    () => null,
  );
}

/** The top bar says whether it shows a trail for this page. */
export function useShowsTrail(shown: boolean): void {
  useLayoutEffect(() => {
    if (!shown) return;
    trails += 1;
    changed();
    return () => {
      trails -= 1;
      changed();
    };
  }, [shown]);
}

export function useTrailInTopBar(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => trails > 0,
    () => false,
  );
}
