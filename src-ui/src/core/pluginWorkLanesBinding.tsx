import type { WorkLanesStore } from '@kontourai/station-sdk';
import { type ReactNode, useLayoutEffect } from 'react';
import { LazyBoundary } from '../components/LazyBoundary';

type ReadWorkLanes = ReturnType<WorkLanesStore['getSnapshot']>;
type PublishSnapshot = (read: ReadWorkLanes) => void;
const readLoading: ReadWorkLanes = () => ({ state: 'loading' });
const readUnavailable: ReadWorkLanes = () => ({ state: 'unavailable' });
const loadBridge = () =>
  import('../views/home/usePluginWorkLanes').then(
    ({ PluginWorkLanesBridge }) => ({ default: PluginWorkLanesBridge }),
  );

function UnavailableWorkLanes({ publish }: { publish: PublishSnapshot }) {
  useLayoutEffect(() => publish(readUnavailable), [publish]);
  return null;
}

function WorkLanesReader({ publish }: { publish: PublishSnapshot }) {
  useLayoutEffect(() => () => publish(readLoading), [publish]);
  return (
    <LazyBoundary
      load={loadBridge}
      componentProps={{ publish }}
      pending={null}
      unavailable={() => <UnavailableWorkLanes publish={publish} />}
      shareAcrossMounts
    />
  );
}

export function createPluginWorkLanesStore(
  showReader: (reader: ReactNode) => void,
): WorkLanesStore {
  let snapshot = readLoading;
  const listeners = new Set<() => void>();
  const publish: PublishSnapshot = (read) => {
    if (read === snapshot) return;
    snapshot = read;
    listeners.forEach((notify) => notify());
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1)
        showReader(<WorkLanesReader publish={publish} />);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) showReader(null);
      };
    },
  };
}
