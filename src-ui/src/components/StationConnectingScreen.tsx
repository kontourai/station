import { useConnections } from '@kontourai/station-connect';
import { useEffect, useLayoutEffect, useState } from 'react';
import {
  SEEDED_STATION_CONNECTION_NAME,
  useActiveStationName,
} from '../hooks/useActiveStationName';
import { openConnectionsModal } from '../lib/connectionModalEvents';
import { readRecentStations } from '../lib/recentStations';
import {
  rememberPreparingStation,
  retainInitialStartup,
} from '../lib/startup-presentation';
import { Button } from './Button';
import { LazyBoundary } from './LazyBoundary';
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

const loadStationConnectionActions = () =>
  import('./StationConnectionActions').then((module) => ({
    default: module.StationConnectionActions,
  }));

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
  const { activeConnection } = useConnections();
  const displayName = useActiveStationName();
  const host = hostOf(activeConnection?.url);
  const name =
    (displayName && displayName !== SEEDED_STATION_CONNECTION_NAME
      ? displayName
      : host) || 'Station';
  const [slow, setSlow] = useState(false);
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

  const manage = (
    <Button onClick={() => openConnectionsModal({ mode: 'list' })}>
      Manage stations
    </Button>
  );
  const hasReturnTarget =
    recovery && readRecentStations().some((id) => id !== activeConnection?.id);
  const retry =
    onRetry &&
    (() => {
      setSlow(false);
      onRetry();
    });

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
      {showActions &&
        (slow || retry || hasReturnTarget ? (
          <LazyBoundary
            load={loadStationConnectionActions}
            componentProps={{
              onRetry: retry,
              retryLabel: recovery ? 'Try now' : 'Try again',
              retriesItself: Boolean(recovery),
            }}
            pending={manage}
            unavailable={() => manage}
            shareAcrossMounts
          />
        ) : (
          manage
        ))}
    </StationPreparingSurface>
  );
}
