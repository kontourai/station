import { useConnections } from '@kontourai/station-connect';
import { useEffect, useState } from 'react';
import {
  readDeviceOfflineCopies,
  subscribeOfflineReading,
} from '../lib/offlineReading';
import { offlineReadingBinding } from '../lib/offlineReadingShelf';
import { usePlatformProfile } from '../platform/PlatformProfileContext';

/**
 * Whether this browser keeps copies for the Station in use, asked only while
 * `wanted`. The installed apps keep none.
 */
export function useSavedCopies(wanted: boolean): boolean {
  const { captureCredentialEvidence } = useConnections();
  const binding = offlineReadingBinding(captureCredentialEvidence());
  const { isTauri } = usePlatformProfile();
  const [found, setFound] = useState(false);
  useEffect(() => {
    setFound(false);
    if (!wanted || !binding || isTauri || typeof indexedDB === 'undefined')
      return;
    let current = true;
    const look = () =>
      void readDeviceOfflineCopies(binding).then(
        (copies) => current && setFound(copies.length > 0),
        () => current && setFound(false),
      );
    look();
    const unsubscribe = subscribeOfflineReading(look);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [wanted, binding, isTauri]);
  return found;
}
