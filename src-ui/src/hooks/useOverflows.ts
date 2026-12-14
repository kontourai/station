import { type RefObject, useEffect, useState } from 'react';

/** Only put a scroll region in the Tab order when there's content to scroll. */
export function useOverflows(ref: RefObject<HTMLElement | null>): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () =>
      setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    // A box that is capped (the viewport limit) keeps its size while its
    // content grows, so resizes alone miss that. A child that updates below
    // this component also never re-renders it. The subtree's own changes
    // are the signal for both.
    const mutations =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(measure);
    mutations?.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    const resizes =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    if (resizes) {
      resizes.observe(element);
      for (const child of Array.from(element.children)) resizes.observe(child);
    }
    return () => {
      mutations?.disconnect();
      resizes?.disconnect();
    };
  });
  return overflows;
}
