import { useEffect, useState, useSyncExternalStore } from 'react';
import { useStationConnectionsOptional } from '../../connections/StationConnectionsContext';
import type { StationConnection } from '../../connections/station-connection';
import {
  type RemoteSessionReaderRequest,
  remoteSessionReaderStore,
} from '../../contexts/remote-session-reader-store';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonBlock } from '../state';

const loadRemoteReader = () =>
  import('./RemoteSessionReader').then(({ RemoteSessionReader }) => ({
    default: RemoteSessionReader,
  }));

/**
 * Resolves the reader's owning connection: this Station, which relays the
 * remote read. The surface never derives host authority itself.
 */
function RemoteSessionReaderShell({
  request,
}: {
  request: RemoteSessionReaderRequest;
}) {
  const connections = useStationConnectionsOptional();
  const [attempt, setAttempt] = useState(0);
  const [owner, setOwner] = useState<{
    attempt: number;
    station?: StationConnection;
    error?: unknown;
  }>();
  useEffect(() => {
    if (!connections) return;
    let active = true;
    let release = () => {};
    void connections
      .resolve({})
      .then((lease) => {
        release = lease.release;
        if (!active) {
          release();
          return;
        }
        setOwner({ attempt, station: lease.connection });
      })
      .catch((error: unknown) => {
        if (active) setOwner({ attempt, error });
      });
    return () => {
      active = false;
      release();
    };
  }, [connections, attempt]);
  const close = () => remoteSessionReaderStore.close(request);
  const resolved = owner?.attempt === attempt ? owner : undefined;
  const station = resolved?.station;
  const retry = () => setAttempt((n) => n + 1);
  return (
    <Dialog
      title={request.title}
      subtitle={`On ${request.environmentLabel} · Read only`}
      closeLabel="Close remote session"
      size="lg"
      onClose={close}
    >
      {station?.isCurrent() ? (
        <LazyBoundary
          load={loadRemoteReader}
          shareAcrossMounts
          surface={{ id: 'remote-session', label: 'remote session' }}
          componentProps={{ request, station, retry }}
          pending={<SkeletonBlock label="Opening remote session" />}
        />
      ) : (
        <div data-testid="remote-session-reader-connecting">
          {!connections || resolved ? (
            <ErrorState
              title="Station unavailable"
              description={
                resolved?.error
                  ? describeStationFailure(resolved.error).body
                  : undefined
              }
              action={<Button onClick={retry}>Retry</Button>}
            />
          ) : (
            <SkeletonBlock label="Connecting to this Station" />
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Mounted once with the app overlays; renders nothing until a row asks. */
export function RemoteSessionReaderHost() {
  const request = useSyncExternalStore(
    remoteSessionReaderStore.subscribe,
    remoteSessionReaderStore.getSnapshot,
  );
  return request ? (
    <RemoteSessionReaderShell key={request.epoch} request={request} />
  ) : null;
}
