import { useConnections } from '@kontourai/station-connect';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { onOpenOfflineReader } from '../lib/offlineReader';
import {
  clearOfflineReading,
  offlineReadingBinding,
} from '../lib/offlineReadingShelf';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { LazyBoundary } from './LazyBoundary';
import { SkeletonList } from './Skeleton';
import './OfflineReadingBoundary.css';

const loadCopies = () => import('./OfflineSavedCopies');

/** Local opt-in copies live outside the access gate, never inside its query cache. */
export function OfflineReadingBoundary({ children }: { children: ReactNode }) {
  const { captureCredentialEvidence } = useConnections();
  const evidence = captureCredentialEvidence();
  const binding = offlineReadingBinding(evidence);
  const profile = usePlatformProfile();
  const isReloadShell = () =>
    document.querySelector('meta[name="station-offline-shell"]') !== null;
  const initiallyOffline = () => navigator.onLine === false || isReloadShell();
  // In the reload-time shell there is no live workspace behind the reader, so
  // reloading is the way back; in an open workspace, returning to it is.
  const [reloadShell] = useState(isReloadShell);
  const [offline, setOffline] = useState(initiallyOffline);
  const [readerOpen, setReaderOpen] = useState(initiallyOffline);
  // Opened from the Station menu, also where the network is there and only the
  // Station can't be reached.
  const [requested, setRequested] = useState(false);
  useEffect(
    () =>
      onOpenOfflineReader(() => {
        setRequested(true);
        setReaderOpen(true);
      }),
    [],
  );
  const previousBinding = useRef(binding);
  useEffect(() => {
    if (previousBinding.current !== null && previousBinding.current !== binding)
      void clearOfflineReading().catch(() => {});
    previousBinding.current = binding;
  }, [binding]);
  useEffect(() => {
    const changed = () => {
      setOffline(navigator.onLine === false);
      if (navigator.onLine) setRequested(false);
      // The anonymous fallback intentionally omits runtime endpoint bootstraps.
      if (
        navigator.onLine &&
        document.querySelector('meta[name="station-offline-shell"]')
      )
        window.location.reload();
    };
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => {
      window.removeEventListener('online', changed);
      window.removeEventListener('offline', changed);
    };
  }, []);
  const showReader = (offline || requested) && readerOpen && !profile.isTauri;
  const reconnectAction = (
    <Button
      variant={reloadShell ? 'primary' : 'secondary'}
      onClick={() => window.location.reload()}
    >
      Reconnect
    </Button>
  );
  const backAction = (
    <Button
      variant={reloadShell ? 'secondary' : 'primary'}
      onClick={() => {
        setReaderOpen(false);
        setRequested(false);
      }}
    >
      Back to workspace
    </Button>
  );
  return (
    <>
      <div
        hidden={showReader}
        style={showReader ? undefined : { display: 'contents' }}
      >
        {children}
      </div>
      {showReader && (
        <main className="offline-reading content-stack">
          <h1>Station is offline</h1>
          <ActionRow
            label="Offline reading actions"
            overflowLabel="More offline reading actions"
            primary={reloadShell ? reconnectAction : backAction}
            secondary={reloadShell ? backAction : reconnectAction}
          />
          <LazyBoundary
            key={binding}
            load={loadCopies}
            componentProps={{ binding }}
            surface={{ id: 'offline-saved-copies', label: 'saved copies' }}
            pending={<SkeletonList count={2} label="Loading saved copies" />}
          />
        </main>
      )}
    </>
  );
}
