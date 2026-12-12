import type { WorkLanesStore } from '@kontourai/station-sdk';
import { createContext, type ReactNode, useState } from 'react';

type CreateStore = (showReader: (reader: ReactNode) => void) => WorkLanesStore;
type BindWorkLanes = (createStore: CreateStore) => WorkLanesStore;

export const PluginWorkLanesHostContext = createContext<BindWorkLanes | null>(
  null,
);

export function PluginWorkLanesHost({ children }: { children: ReactNode }) {
  const [reader, showReader] = useState<ReactNode>(null);
  const [bind] = useState<BindWorkLanes>(() => {
    let store: WorkLanesStore | undefined;
    return (createStore: CreateStore) => (store ??= createStore(showReader));
  });
  return (
    <PluginWorkLanesHostContext.Provider value={bind}>
      {children}
      {reader}
    </PluginWorkLanesHostContext.Provider>
  );
}
