import { useSyncExternalStore } from 'react';
import { remoteSessionReaderStore } from '../../contexts/remote-session-reader-store';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';

const loadRemoteReader = () =>
  import('./RemoteSessionReader').then(({ RemoteSessionReader }) => ({
    default: RemoteSessionReader,
  }));

// Open a closable dialog immediately. Only the requested reader needs a
// connection to the Station that relays its history.
export function RemoteSessionReaderHost() {
  const request = useSyncExternalStore(
    remoteSessionReaderStore.subscribe,
    remoteSessionReaderStore.getSnapshot,
  );
  if (!request) return null;
  return (
    <Dialog
      key={request.epoch}
      title={request.title}
      subtitle={`On ${request.environmentLabel} · Read only`}
      closeLabel="Close remote session"
      size="lg"
      onClose={() => remoteSessionReaderStore.close(request)}
    >
      <LazyBoundary
        load={loadRemoteReader}
        shareAcrossMounts
        surface={{ id: 'remote-session', label: 'remote session' }}
        componentProps={{ request }}
        pending={<SkeletonBlock label="Opening remote session" />}
      />
    </Dialog>
  );
}
