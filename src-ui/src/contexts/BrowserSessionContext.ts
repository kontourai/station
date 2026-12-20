import { useConnections } from '@kontourai/station-connect';
import { createContext, useContext } from 'react';

/** Only provided for direct connections to the Station serving this browser. */
export const BrowserSessionRemoved = createContext<(() => void) | null>(null);

/** Suspend speculative reads while the authority check establishes whether access was lost. */
export function useBrowserAccessRequired() {
  const { activeConnection } = useConnections();
  const localBrowser = useContext(BrowserSessionRemoved);
  return (
    localBrowser !== null && activeConnection?.credentialState === 'required'
  );
}
