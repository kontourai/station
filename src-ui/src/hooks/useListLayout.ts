import { useLayoutEffect, useRef, useState } from 'react';

// The same list can live on a full page, in a dock, or in a phone sheet.
// Only change the layout when a column fits or drops out.
function layoutFor(rems: number) {
  if (rems >= 44) return 'columns';
  if (rems >= 26) return 'stacked';
  return rems >= 23 ? 'compact' : 'tight';
}

export function useListLayout() {
  const ref = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<ReturnType<typeof layoutFor>>('stacked');
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      setLayout(layoutFor(entry.contentRect.width / rem));
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  return { ref, layout };
}
