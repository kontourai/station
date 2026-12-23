import { useLayoutEffect, useRef, useState } from 'react';

export type InboxColumns = 1 | 2 | 3;

/** "Needs you" and "Finished" side by side from here. */
const TWO_COLUMNS_FROM = 860;
/** Room for the selected entry between them from here. */
const THREE_COLUMNS_FROM = 1700;

export function inboxColumns(width: number): InboxColumns {
  if (width >= THREE_COLUMNS_FROM) return 3;
  return width >= TWO_COLUMNS_FROM ? 2 : 1;
}

/**
 * How many columns fit, from the page's own width. The window says nothing
 * about it: the sidebar and a docked chat take their part first. Read in
 * script rather than a container query because the third column is content of
 * its own, mounted only where it shows.
 */
export function useInboxColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState<InboxColumns>(1);
  useLayoutEffect(() => {
    const page = ref.current;
    if (!page) return;
    const measure = () => setColumns(inboxColumns(page.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => observer.disconnect();
  }, []);
  return { ref, columns };
}
