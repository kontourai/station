import { type RefObject, useLayoutEffect } from 'react';

/** Keep the longest complete prefix that fits beside the marks and caret. */
export function useAgentAlone(
  label: RefObject<HTMLElement | null>,
  names: string | undefined,
): void {
  useLayoutEffect(() => {
    const line = label.current;
    const slot = line?.closest('.composer-choices');
    if (!names || !line || !slot) return;
    const parts = Array.from(line.children).filter(
      (part): part is HTMLElement => part instanceof HTMLElement,
    );
    const showAll = () => {
      for (const part of parts) part.hidden = false;
    };
    const measure = () => {
      // Restore the full label before measuring so widening the slot can
      // bring the model and effort back. Separators belong to their words.
      showAll();
      let room = line.getBoundingClientRect().width;
      const widths = parts.map((part) => part.getBoundingClientRect().width);
      for (const [index, part] of parts.entries()) {
        room -= widths[index];
        part.hidden = room < 0;
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return showAll;
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    // Hidden words cannot report their new metrics when a font arrives.
    document.fonts?.addEventListener('loadingdone', measure);
    for (const part of parts) observer.observe(part);
    return () => {
      document.fonts?.removeEventListener('loadingdone', measure);
      observer.disconnect();
      showAll();
    };
  }, [label, names]);
}
