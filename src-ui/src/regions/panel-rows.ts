import { useSyncExternalStore } from 'react';
import type { ContextMenuAction } from '../components/ContextMenu';

const listeners = new Set<() => void>();
let rows: readonly ContextMenuAction[] = [];

/** The panel's own rows, for the chat's menu where that stands in the row. */
export function reportPanelRows(next: readonly ContextMenuAction[]): void {
  rows = next;
  for (const listener of listeners) listener();
}

export function usePanelRows(): readonly ContextMenuAction[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => rows,
  );
}
