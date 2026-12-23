import { useCallback, useState } from 'react';

/** How long before a view opens a finished read still counts as its own. */
const RECENT_READ_MS = 60_000;

/**
 * Whether a query's data was read since this view opened, or just before.
 * `isFetchedAfterMount` alone misses a read another part of the page made
 * first, so the same list was confirmed on one load and not on the next. The
 * answer never lapses while the view stays open.
 */
export function useReadRecently(): (dataUpdatedAt: number) => boolean {
  const [openedAt] = useState(() => Date.now());
  return useCallback(
    (dataUpdatedAt: number) => dataUpdatedAt >= openedAt - RECENT_READ_MS,
    [openedAt],
  );
}
