import {
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import { useState } from 'react';
import { SEEDED_STATION_CONNECTION_NAME } from '../hooks/useActiveStationName';
import { openConnectionsModal } from '../lib/connectionModalEvents';
import { readRecentStations } from '../lib/recentStations';
import { describeStationFailure } from '../utils/stationFailure';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { ErrorState } from './state';

function canSwitchTo(connection: SavedConnection): boolean {
  return !(
    connection.injected &&
    (connection.injectedStatus === 'stopped' ||
      connection.injectedStatus === 'failed' ||
      connection.injectedStatus === 'starting')
  );
}

export function StationConnectionActions({
  onRetry,
  retryLabel,
  retriesItself = false,
}: {
  onRetry?: () => void;
  retryLabel: string;
  /** The screen goes on trying: the button only hurries, so it is a quiet one. */
  retriesItself?: boolean;
}) {
  const { activeConnection, connections, setActiveConnection } =
    useConnections();
  const [leaving, setLeaving] = useState(false);
  const [backError, setBackError] = useState<string | null>(null);
  const previous = readRecentStations()
    .map((id) => connections.find((connection) => connection.id === id))
    .find(
      (connection): connection is SavedConnection =>
        connection !== undefined &&
        connection.id !== activeConnection?.id &&
        canSwitchTo(connection),
    );
  const savedName = previous?.name?.trim();
  const previousName =
    savedName && savedName !== SEEDED_STATION_CONNECTION_NAME
      ? savedName
      : 'previous Station';

  const goBack = () => {
    if (!previous || leaving) return;
    setLeaving(true);
    setBackError(null);
    setActiveConnection(previous.id).catch((error: unknown) => {
      setLeaving(false);
      setBackError(
        `Could not switch to ${previousName}: ${describeStationFailure(error).body}`,
      );
    });
  };
  const manageStations = () => openConnectionsModal({ mode: 'list' });
  const retryAction = onRetry && (
    <Button
      key="retry"
      variant={retriesItself ? undefined : 'primary'}
      onClick={() => {
        setBackError(null);
        onRetry();
      }}
    >
      {retryLabel}
    </Button>
  );
  const backAction = previous && (
    <Button disabled={leaving} onClick={goBack}>
      {leaving ? 'Switching…' : `Back to ${previousName}`}
    </Button>
  );
  const manageAction = (
    <Button key="manage" onClick={manageStations}>
      Manage stations
    </Button>
  );
  return (
    <>
      <ActionRow
        className="station-connecting__actions"
        overflowLabel="More Station actions"
        primary={retryAction ?? manageAction}
        secondary={backAction ?? (retryAction && manageAction)}
        overflow={
          retryAction && backAction
            ? [
                {
                  key: 'manage',
                  label: 'Manage stations',
                  haspopup: 'dialog',
                  onSelect: manageStations,
                },
              ]
            : []
        }
      />
      {backError && (
        <ErrorState
          className="station-connecting__error"
          title={backError}
          variant="compact"
        />
      )}
    </>
  );
}
