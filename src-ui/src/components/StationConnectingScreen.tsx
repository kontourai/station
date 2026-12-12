import {
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import { useEffect, useLayoutEffect, useState } from 'react';
import {
  SEEDED_STATION_CONNECTION_NAME,
  useActiveStationName,
} from '../hooks/useActiveStationName';
import { openConnectionsModal } from '../lib/connectionModalEvents';
import {
  rememberPreparingStation,
  retainInitialStartup,
} from '../lib/startup-presentation';
import { readRecentStations } from '../lib/stationSwitcher';
import { describeStationFailure } from '../utils/stationFailure';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { StationPreparingSurface } from './StationPreparingSurface';
import './StationConnectingScreen.css';

/**
 * How long a Station may take before the screen offers a way out. A healthy
 * Station answers well inside this; the observation read itself may wait far
 * longer (its deadline is the client request timeout).
 */
export const STATION_CONNECTING_SLOW_MS = 6_000;

function hostOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function canSwitchTo(connection: SavedConnection): boolean {
  return !(
    connection.injected &&
    (connection.injectedStatus === 'stopped' ||
      connection.injectedStatus === 'failed' ||
      connection.injectedStatus === 'starting')
  );
}

/**
 * A saved name. The seeded placeholder names no machine, and the machine name
 * the header shows for it comes from that Station's own status, which is not
 * readable from here, so it is called what it is to the person.
 */
function savedName(connection: SavedConnection): string {
  const name = connection.name?.trim();
  return name && name !== SEEDED_STATION_CONNECTION_NAME
    ? name
    : 'previous Station';
}

/**
 * The selected Station and its current step. Access and data loading offer
 * actions after a delay. Recovery offers them as soon as the check starts so
 * an operator who could already leave the wait can still do so.
 *
 * The cold-launch splash yields as soon as the actions are available.
 */
export function StationConnectingScreen({
  step,
  onRetry,
  answered = false,
  recovery,
}: { onRetry?: () => void } & (
  | { step: string; answered?: boolean; recovery?: never }
  | { recovery: string; step?: never; answered?: never }
)) {
  const { activeConnection, connections, setActiveConnection } =
    useConnections();
  const displayName = useActiveStationName();
  const host = hostOf(activeConnection?.url);
  const name =
    (displayName && displayName !== SEEDED_STATION_CONNECTION_NAME
      ? displayName
      : host) || 'Station';
  const connectionId = activeConnection?.id;
  const [slow, setSlow] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [backError, setBackError] = useState<string | null>(null);
  useEffect(() => {
    if (recovery || slow) return;
    const timer = window.setInterval(
      () => setSlow(true),
      STATION_CONNECTING_SLOW_MS,
    );
    return () => window.clearInterval(timer);
  }, [recovery, slow]);
  const showActions = Boolean(recovery) || slow;
  // What the Station is doing, by name: the cold-launch splash shows this as
  // its one line, and later preparing stages keep it as their title.
  const title =
    answered || recovery ? `Opening ${name}` : `Connecting to ${name}`;
  useLayoutEffect(() => rememberPreparingStation(title), [title]);
  useLayoutEffect(
    () => (showActions ? undefined : retainInitialStartup(`${title}…`)),
    [showActions, title],
  );

  const previous = readRecentStations()
    .map((id) => connections.find((connection) => connection.id === id))
    .find(
      (connection): connection is SavedConnection =>
        connection !== undefined &&
        connection.id !== connectionId &&
        canSwitchTo(connection),
    );
  const previousName = previous ? savedName(previous) : '';

  const goBack = () => {
    if (!previous || leaving) return;
    setLeaving(true);
    setBackError(null);
    // The toast layer lives in the tree this screen stands in for, so a
    // failure is shown here.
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
      variant="primary"
      onClick={() => {
        setSlow(false);
        setBackError(null);
        onRetry();
      }}
    >
      {recovery ? 'Retry' : 'Try again'}
    </Button>
  );
  const backAction = previous && (
    <Button disabled={leaving} onClick={goBack}>
      {leaving ? 'Switching…' : `Back to ${previousName}`}
    </Button>
  );
  const manageAction = (
    <Button key="manage" onClick={manageStations}>
      Manage Stations
    </Button>
  );

  const message =
    recovery ??
    (!slow
      ? `${step}…`
      : answered
        ? `${name} answered, but is still loading its data.`
        : `Still no answer from ${name}. It may be offline or unreachable from this device.`);

  return (
    <StationPreparingSurface
      title={title}
      host={host && host !== name ? host : undefined}
      message={message}
      busy={!showActions}
    >
      {showActions && (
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
                    label: 'Manage Stations',
                    haspopup: 'dialog',
                    onSelect: manageStations,
                  },
                ]
              : []
          }
        />
      )}
      {backError && (
        <p className="station-connecting__error" role="alert">
          {backError}
        </p>
      )}
    </StationPreparingSurface>
  );
}
