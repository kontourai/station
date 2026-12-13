import { useConnections } from '@kontourai/station-connect';
import { useId, useRef, useState } from 'react';
import { navigationStore } from '../../contexts/navigation-store';
import { useStationProbes } from '../../hooks/useStationProbes';
import { readRecentStations } from '../../lib/recentStations';
import { releaseVersionShortLabel } from '../../lib/releaseVersionLabel';
import {
  describeStationRow,
  isProbeable,
  needsAccess,
  orderStations,
} from '../../lib/stationSwitcher';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { useBundledServerStatus } from '../../platform/useBundledServerStatus';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { PageRow } from '../PageRow';
import { ErrorState } from '../state';
import '../../views/page-layout.css';
import { StatusChip } from '../StatusChip';

export function SavedStationUpdates({
  onSwitched,
}: {
  onSwitched: () => void;
}) {
  const { connections, activeConnection, setActiveConnection } =
    useConnections();
  const { supervisesBundledServer } = usePlatformProfile();
  const native = useBundledServerStatus(supervisesBundledServer);
  const activeId = activeConnection?.id;
  const { probeFor, now } = useStationProbes(connections, activeId);
  const [recent] = useState(readRecentStations);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const switching = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const otherStations = orderStations(connections, activeId, recent).filter(
    (station) => station.id !== activeId,
  );

  function switchTo(id: string) {
    if (switching.current) return;
    switching.current = true;
    setSwitchingId(id);
    setError(null);
    const release = () => {
      switching.current = false;
      setSwitchingId(null);
    };
    navigationStore.runNavigationGuards(() => {
      void setActiveConnection(id)
        .then(onSwitched)
        .catch((failure: unknown) =>
          setError(describeStationFailure(failure).body),
        )
        .finally(release);
    }, release);
  }

  if (!otherStations.length) return null;
  return (
    <section className="content-stack" aria-labelledby={headingId}>
      <h3 id={headingId}>Other Stations</h3>
      {error && (
        <ErrorState
          variant="compact"
          title="Could not switch Stations."
          description={error}
        />
      )}
      <ul className="updates-stations">
        {otherStations.map((station) => {
          const probeable = isProbeable(station);
          const probe = probeFor(station);
          const differentStation = Boolean(
            station.environmentId &&
              probe?.environmentId &&
              station.environmentId !== probe.environmentId,
          );
          const row = describeStationRow({
            connection: station,
            now,
            switching: station.id === switchingId,
            probeable,
            probe,
          });
          const local = Boolean(
            supervisesBundledServer &&
              native?.instanceId &&
              station.ownerId === native.instanceId,
          );
          const builtIn = local && native?.ownership === 'sidecar';
          const localService = local && native?.ownership === 'service';
          const version = differentStation ? undefined : probe?.serverVersion;
          const detail = [
            version && releaseVersionShortLabel(version),
            builtIn && 'Updates with this app',
            localService && 'Runs on this computer',
            row.detail,
          ]
            .filter(Boolean)
            .join(' · ');
          const availability = differentStation
            ? 'Different Station answered'
            : row.label === 'Online'
              ? 'Reachable'
              : row.label;
          const unavailable =
            differentStation ||
            needsAccess(station) ||
            (station.injected && !station.url) ||
            probe?.reachability === 'unreachable' ||
            probe?.reachability === 'recovering';
          return (
            <li key={station.id}>
              <PageRow
                label={builtIn ? 'Built-in server' : station.name}
                status={<StatusChip tone="neutral">{availability}</StatusChip>}
                statusPlacement="label"
                description={
                  version ? <span title={version}>{detail}</span> : detail
                }
                control={
                  !unavailable && (
                    <Button
                      size="sm"
                      disabled={switchingId !== null}
                      aria-label={`Switch to ${station.name}`}
                      onClick={() => switchTo(station.id)}
                    >
                      Switch
                    </Button>
                  )
                }
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
