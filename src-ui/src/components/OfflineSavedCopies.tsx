import { useEffect, useRef, useState } from 'react';
import {
  readDeviceOfflineCopies,
  subscribeOfflineReading,
} from '../lib/offlineReading';
import {
  clearOfflineReading,
  type OfflineCopy,
} from '../lib/offlineReadingShelf';
import { Button } from './Button';
import { SkeletonList } from './Skeleton';
import { ErrorState } from './state/ErrorState';

/** Mounted only while reading offline. A binding change remounts this view. */
export default function OfflineSavedCopies({
  binding,
}: {
  binding: string | null;
}) {
  const [copies, setCopies] = useState<OfflineCopy[]>();
  const [error, setError] = useState<'read' | 'clear'>();
  const retry = useRef<(() => void) | null>(null);
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    if (!binding) return;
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
          setCopies(values);
          if (values.length) {
            setCleared(false);
            expiry = setTimeout(
              () => void refresh(),
              Math.max(
                1,
                Math.min(...values.map((copy) => copy.expiresAt)) - Date.now(),
              ),
            );
          }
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
  }, [binding]);
  return (
    <>
      {error === 'read' && (
        <ErrorState
          variant="compact"
          title="Offline storage is unavailable."
          onRetry={() => retry.current?.()}
          retrying={clearing}
        />
      )}
      {error === 'clear' && (
        <ErrorState variant="compact" title="Couldn’t clear saved copies." />
      )}
      {!error && binding && !copies && !cleared && (
        <SkeletonList count={2} label="Loading saved copies" />
      )}
      {!error && !cleared && copies?.length === 0 && (
        <p>
          No saved copies. Turn on offline reading in Settings › Privacy &
          sharing while connected.
        </p>
      )}
      {copies?.map((copy) => (
        <details key={copy.conversationId}>
          <summary>Chat {copy.conversationId}</summary>
          <p role="status">
            Read-only copy saved {new Date(copy.savedAt).toLocaleString()}.
            Recent text only, without tools or attachments.
            {copy.truncated ? ' Earlier text was left out to save space.' : ''}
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
    </>
  );
}
