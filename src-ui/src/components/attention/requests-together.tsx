import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

/** No request waits longer than this for the others. */
const TOGETHER_MS = 1_200;

function createBatch() {
  const loading = new Set<string>();
  const listeners = new Set<() => void>();
  let waiting = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const set = (next: boolean) => {
    if (next === waiting) return;
    waiting = next;
    clearTimeout(limit);
    if (next) limit = setTimeout(() => set(false), TOGETHER_MS);
    for (const listener of listeners) listener();
  };
  return {
    waiting: () => waiting,
    start(id: string) {
      if (loading.size === 0) set(true);
      loading.add(id);
    },
    end(id: string) {
      loading.delete(id);
      if (loading.size === 0) set(false);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const Together = createContext<ReturnType<typeof createBatch> | null>(null);

/** The requests of one list: what they ask appears at once, not one by one. */
export function RequestsTogether({ children }: { children: ReactNode }) {
  const [batch] = useState(createBatch);
  return <Together.Provider value={batch}>{children}</Together.Provider>;
}

const nothing = () => () => {};
const no = () => false;

/** Whether a request that is read already still waits for the others. */
export function useWaitsForOthers(loading: boolean): boolean {
  const batch = useContext(Together);
  const id = useId();
  const shown = useRef(false);
  useLayoutEffect(() => {
    if (!batch || !loading) return;
    batch.start(id);
    return () => batch.end(id);
  }, [batch, id, loading]);
  const waiting = useSyncExternalStore(
    batch?.subscribe ?? nothing,
    batch?.waiting ?? no,
    no,
  );
  const waits = waiting && !shown.current;
  useLayoutEffect(() => {
    if (!loading && !waits) shown.current = true;
  }, [loading, waits]);
  return waits;
}
