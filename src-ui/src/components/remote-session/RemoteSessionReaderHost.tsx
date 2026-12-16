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
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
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
  const station =
    owner?.attempt === attempt && owner.station?.isCurrent()
      ? owner.station
      : undefined;
  const dialog = (body: React.ReactNode) => (
    <Dialog
      title={request.title}
      subtitle={`On ${request.environmentLabel} · Read only`}
      closeLabel="Close remote session"
      size="lg"
      onClose={close}
    >
      {body}
    </Dialog>
  );
  if (station)
    return (
      <LazyBoundary
        load={loadRemoteReader}
        shareAcrossMounts
        componentProps={{ request, station, onClose: close }}
        pending={dialog(<SkeletonBlock label="Opening remote session" />)}
        unavailable={(onRetry) =>
          dialog(
            <LazyBoundaryError
              onRetry={onRetry}
              surface={{ id: 'remote-session', label: 'remote session' }}
            />,
          )
        }
      />
    );
  return dialog(
    <div data-testid="remote-session-reader-connecting">
      {!connections || (owner?.attempt === attempt && owner.error) ? (
        <ErrorState
          title="Station unavailable"
          description={describeStationFailure(owner?.error).body}
          action={
            <Button onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
          }
        />
      ) : (
        <SkeletonBlock label="Connecting to this Station" />
      )}
    </div>,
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
