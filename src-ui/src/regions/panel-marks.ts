import { useSyncExternalStore } from 'react';
import type { DockRegionId } from './region-model';

/**
 * Which panels hold something that needs the person, for the toolbar's
 * toggles. A mounted panel reports for itself and clears on the way out.
 */
let marked: ReadonlySet<DockRegionId> = new Set();
const listeners = new Set<() => void>();

export function reportPanelMark(region: DockRegionId, needsYou: boolean): void {
  if (marked.has(region) === needsYou) return;
  const next = new Set(marked);
  if (needsYou) next.add(region);
  else next.delete(region);
  marked = next;
  for (const listener of listeners) listener();
}

export function usePanelMarks(): ReadonlySet<DockRegionId> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => marked,
  );
}
