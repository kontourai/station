import { useLayoutEffect, useSyncExternalStore } from 'react';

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
  const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode())
    if (
      text.textContent?.trim() &&
      !text.parentElement?.closest('[aria-hidden="true"], svg')
    )
      return text.textContent.trim();
  return null;
}

/** Publishes what the heading says after every render of the page's frame. */
export function usePublishPageName(
  heading: React.RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const next = heading.current && nameIn(heading.current);
    if (next === pageName) return;
    pageName = next;
    changed();
  });
  useLayoutEffect(
    () => () => {
      pageName = null;
      changed();
    },
    [],
  );
}

/** What the page on screen calls itself, once its heading is there. */
export function usePageName(): string | null {
  return useSyncExternalStore(subscribe, () => pageName);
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
  return useSyncExternalStore(subscribe, () => trails > 0);
}
