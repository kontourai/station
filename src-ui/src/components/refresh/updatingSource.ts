import { useSyncExternalStore } from 'react';

/**
 * Whether a list's background reads are in flight, published outside React
 * state. A list owner that read `isFetching` itself re-rendered every row when
 * each background read started and again when it ended. With a source, only
 * the status leaf that shows "Refreshing…" (or a Retry button's busy state)
 * re-renders.
 */
export interface UpdatingSource {
  subscribe(listener: () => void): () => void;
  isUpdating(): boolean;
}

/** A settable source; its owner writes, leaves read through `useUpdating`. */
export function createUpdatingSource(): UpdatingSource & {
  set(updating: boolean): void;
} {
  let updating = false;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isUpdating: () => updating,
    set(next) {
      if (next === updating) return;
      updating = next;
      for (const listener of listeners) listener();
    },
  };
}

const NEVER: UpdatingSource = {
  subscribe: () => () => undefined,
  isUpdating: () => false,
};

/** A plain flag, or the current value of a source (subscribing this leaf). */
export function useUpdating(
  updating: boolean | UpdatingSource | undefined,
): boolean {
  const source = typeof updating === 'object' ? updating : NEVER;
  const fromSource = useSyncExternalStore(
    source.subscribe,
    source.isUpdating,
    source.isUpdating,
  );
  return typeof updating === 'object' ? fromSource : updating === true;
}
