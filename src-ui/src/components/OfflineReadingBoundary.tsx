import { useConnections } from '@kontourai/station-connect';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  clearOfflineReading,
  offlineReadingBinding,
} from '../lib/offlineReadingShelf';
import { reloadStation } from '../lib/reload-station';
import { pageWasUsed } from '../lib/startup-wait';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { LazyBoundary } from './LazyBoundary';
import { SkeletonList } from './Skeleton';
import { OutcomeChip } from './WriteOutcome';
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
  const [reloadHelps, setReloadHelps] = useState(false);
  const previousBinding = useRef(binding);
  useEffect(() => {
    if (previousBinding.current !== null && previousBinding.current !== binding)
      void clearOfflineReading().catch(() => {});
    previousBinding.current = binding;
  }, [binding]);
  useEffect(() => {
    const changed = () => {
      setOffline(navigator.onLine === false);
      // The anonymous fallback intentionally omits runtime endpoint bootstraps.
      if (
        navigator.onLine &&
        document.querySelector('meta[name="station-offline-shell"]')
      ) {
        if (pageWasUsed()) setReloadHelps(true);
        else window.location.reload();
      }
    };
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => {
      window.removeEventListener('online', changed);
      window.removeEventListener('offline', changed);
    };
  }, []);
  const showReader = offline && readerOpen && !profile.isTauri;
  const reconnectAction = (
    <Button
      variant={reloadShell ? 'primary' : 'secondary'}
      onClick={reloadStation}
    >
      Reconnect
    </Button>
  );
  const backAction = (
    <Button
      variant={reloadShell ? 'secondary' : 'primary'}
      onClick={() => setReaderOpen(false)}
    >
      Back to workspace
    </Button>
  );
  return (
    <>
      {/* A strip above the app, in the page's flow: the page gives it its own
          row, so it never floats over a card's text or a row's time. */}
      {(offline ? !readerOpen && !profile.isTauri : reloadHelps) && (
        <aside
          className="offline-reading-launcher offline-reading-launcher--strip"
          aria-label={offline ? 'Offline' : 'Online again'}
        >
          {offline ? (
            <>
              <span>Offline</span>
              <Button
                variant="ghost"
                tone="link"
                size="sm"
                onClick={() => setReaderOpen(true)}
              >
                Read saved copies
              </Button>
            </>
          ) : (
            <OutcomeChip
              tone="positive"
              chip="Online again"
              hover="Reload to go on."
              action={{ label: 'Reload', onClick: reloadStation }}
            />
          )}
        </aside>
      )}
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
