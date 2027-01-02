import { type RefObject, useLayoutEffect, useState } from 'react';

/**
 * Whether a heading has too little room for the words of its last control
 * (`data-may-shorten`), which then shows only its mark. The heading's own
 * name and the other links come first. The words stay in the page, clipped,
 * so their width is known and a screen reader still hears them.
 */
export function useShortLabel(
  part: RefObject<HTMLElement | null>,
  /** What else changes the row: other links in it. */
  links: string,
): boolean {
  const [short, setShort] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other links are another row to measure
  useLayoutEffect(() => {
    const heading = part.current?.querySelector('.home-board__heading');
    const label = heading?.querySelector('[data-may-shorten]');
    const title = heading?.querySelector('h2');
    const actions = label?.closest('.home-board__heading-actions');
    if (!heading || !label || !title || !actions) return;
    const measure = () => {
      const gap = (node: Element) =>
        Number.parseFloat(getComputedStyle(node).columnGap) || 0;
      const others = [...actions.children].filter(
        (one) => !one.contains(label),
      );
      const needed =
        title.scrollWidth +
        gap(heading) +
        others.reduce(
          (sum, one) => sum + one.getBoundingClientRect().width + gap(actions),
          0,
        ) +
        label.scrollWidth;
      setShort(needed > heading.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const one of [heading, title, ...actions.children])
      observer.observe(one);
    return () => observer.disconnect();
  }, [part, links]);
  return short;
}
