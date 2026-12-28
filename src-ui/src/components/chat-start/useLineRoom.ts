import { type RefObject, useLayoutEffect } from 'react';

/**
 * A start box that rests as one line lies over the page, which keeps a line's
 * height for it (`.start-line`). At rest it can have more to say, such as that
 * its Agent can't start: then the page keeps room for all of it, and what is
 * below is never covered. Opening it changes nothing on the page.
 */
export function useLineRoom(
  root: RefObject<HTMLElement | null>,
  rest: boolean,
) {
  useLayoutEffect(() => {
    const box = root.current;
    const line = box?.closest<HTMLElement>('.start-line');
    if (!rest || !box || !line || typeof ResizeObserver === 'undefined') return;
    const keep = () =>
      line.style.setProperty('--line-room', `${box.offsetHeight}px`);
    keep();
    const observer = new ResizeObserver(keep);
    observer.observe(box);
    return () => observer.disconnect();
  }, [root, rest]);
}
