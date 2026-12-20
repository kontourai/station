import { useConnections } from '@kontourai/station-connect';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  clearOfflineReading,
  type OfflineCopy,
  offlineReadingBinding,
  readDeviceOfflineCopies,
  subscribeOfflineReading,
} from '../lib/offlineReading';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { ErrorState } from './state/ErrorState';
import './OfflineReadingBoundary.css';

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
  const [copies, setCopies] = useState<{
    binding: string;
    values: OfflineCopy[];
  }>();
  const [error, setError] = useState<'read' | 'clear'>();
  const retry = useRef<(() => void) | null>(null);
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState(false);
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
  useEffect(() => {
    if (!offline || !binding) {
      setCopies(undefined);
      setError(undefined);
      setCleared(false);
      return;
    }
    let revision = 0;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const current = ++revision;
      clearTimeout(expiry);
      // A different tab may have just cleared the shelf, or a copy expired.
      setCopies(undefined);
      setError(undefined);
      try {
        const values = await readDeviceOfflineCopies(binding);
        if (current === revision) {
          setCopies({ binding, values });
          if (values.length) setCleared(false);
          if (values.length)
            expiry = setTimeout(
              () => void refresh(),
              Math.max(
                1,
                Math.min(...values.map((copy) => copy.expiresAt)) - Date.now(),
              ),
            );
        }
      } catch {
        if (current === revision) setError('read');
      }
    };
    retry.current = refresh;
    void refresh();
    const unsubscribe = subscribeOfflineReading(() => void refresh());
    return () => {
      revision++;
      retry.current = null;
      clearTimeout(expiry);
      unsubscribe();
    };
  }, [offline, binding]);
  const values = copies?.binding === binding ? copies.values : [];
  const showReader = offline && readerOpen && !profile.isTauri;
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
      onClick={() => setReaderOpen(false)}
    >
      Back to workspace
    </Button>
  );
  return (
    <>
      {/* A strip above the app, in the page's flow: the page gives it its own
          row, so it never floats over a card's text or a row's time. */}
      {offline && !readerOpen && !profile.isTauri && (
        <aside
          className="offline-reading-launcher offline-reading-launcher--strip"
          aria-label="Offline"
        >
          <span>Offline</span>
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            onClick={() => setReaderOpen(true)}
          >
            Read saved copies
          </Button>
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
          {error === 'read' && (
            <ErrorState
              variant="compact"
              title="Offline storage is unavailable."
              onRetry={() => retry.current?.()}
              retrying={clearing}
            />
          )}
          {error === 'clear' && (
            <p role="alert">Couldn’t clear saved copies.</p>
          )}
          {!error && binding && !copies && !cleared && (
            <p role="status">Loading saved copies…</p>
          )}
          {!error &&
            !cleared &&
            copies?.binding === binding &&
            !values.length && (
              <p>
                No saved copies. Turn on offline reading in Settings › Privacy &
                sharing while connected.
              </p>
            )}
          {values.map((copy) => (
            <details key={copy.conversationId}>
              <summary>Chat {copy.conversationId}</summary>
              <p role="status">
                Read-only copy saved {new Date(copy.savedAt).toLocaleString()}.
                Recent text only, without tools or attachments.
                {copy.truncated
                  ? ' Earlier text was left out to save space.'
                  : ''}
              </p>
              {copy.turns.map((turn, index) => (
                <div key={`${index}-${turn.role}`}>
                  <strong>{turn.role === 'user' ? 'You' : 'Agent'}</strong>
                  <p className="offline-reading__text">{turn.text}</p>
                </div>
              ))}
            </details>
          ))}
          {!cleared && (
            <Button
              variant="secondary"
              pending={clearing}
              onClick={async () => {
                setClearing(true);
                setCleared(false);
                try {
                  await clearOfflineReading();
                  setCopies(undefined);
                  setCleared(true);
                } catch {
                  setError('clear');
                } finally {
                  setClearing(false);
                }
              }}
            >
              Clear copies and stop saving
            </Button>
          )}
          {cleared && <p role="status">Saved copies cleared.</p>}
        </main>
      )}
    </>
  );
}
