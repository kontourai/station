import type { WorkLanesStore } from '@kontourai/station-sdk';
import {
  createContext,
  type ReactNode,
  useLayoutEffect,
  useState,
} from 'react';
import { LazyBoundary } from '../components/LazyBoundary';

type ReadWorkLanes = ReturnType<WorkLanesStore['getSnapshot']>;
const readLoading: ReadWorkLanes = () => ({ state: 'loading' });
const readUnavailable: ReadWorkLanes = () => ({ state: 'unavailable' });
const loadBridge = () =>
  import('../views/home/usePluginWorkLanes').then(
    ({ PluginWorkLanesBridge }) => ({
      default: PluginWorkLanesBridge,
    }),
  );

function createWorkLanesStore(setActive: (active: boolean) => void) {
  let snapshot = readLoading;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) setActive(true);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) setActive(false);
      };
    },
    publish(read: ReadWorkLanes) {
      if (read === snapshot) return;
      snapshot = read;
      listeners.forEach((notify) => notify());
    },
  };
}

export const PluginWorkLanesHostContext = createContext<
  WorkLanesStore | undefined
>(undefined);

function UnavailableWorkLanes({
  publish,
}: {
  publish: (read: ReadWorkLanes) => void;
}) {
  useLayoutEffect(() => publish(readUnavailable), [publish]);
  return null;
}

export function PluginWorkLanesHost({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(false);
  const [store] = useState(() => createWorkLanesStore(setActive));
  useLayoutEffect(() => {
    if (!active) store.publish(readLoading);
  }, [active, store]);
  return (
    <PluginWorkLanesHostContext.Provider value={store}>
      {children}
      {active && (
        <LazyBoundary
          load={loadBridge}
          componentProps={{ publish: store.publish }}
          pending={null}
          unavailable={() => <UnavailableWorkLanes publish={store.publish} />}
          shareAcrossMounts
        />
      )}
    </PluginWorkLanesHostContext.Provider>
  );
}
