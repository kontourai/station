import { usePairedDevicesQuery } from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { ArrowRightGlyph } from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import {
  peerTaskAccess,
  type StationHealth,
  StationHostIcon,
  stationHealthBadges,
} from './StationPeerSetup';
import { stationSectionPath } from './station-sections';

interface Destination {
  cardId: string;
  name: string;
  health: StationHealth;
  transport: string;
  trust?: string;
}

// A receiver only knows the grants it issued. The requester's chosen name
// is not an identity, a reachability probe, or a route back to the sender.
function useIncomingConnections(online: boolean, now: number) {
  const scope = useHostRequestAuthorityScope();
  const enabled = online && Boolean(scope?.isCurrent());
  const query = usePairedDevicesQuery(scope?.apiBase, {
    requestScope: scope ?? undefined,
    requireRequestScope: true,
    enabled,
  });
  return enabled && query.isSuccess && now - query.dataUpdatedAt <= 30_000
    ? query.data.filter(
        (device) =>
          device.kind === 'delegation' &&
          device.revokedAt === null &&
          !device.suspended,
      )
    : [];
}

// The map and detail cards share one observation. A route never means that a
// particular Project folder, worker or slot is available there.
export function FleetMap({
  hosts,
  online,
  now,
}: {
  hosts: Destination[];
  online: boolean;
  now: number;
}) {
  const name = useThisStationName() ?? 'This Station';
  const incoming = useIncomingConnections(online, now);
  if (!hosts.length && !incoming.length) return null;
  return (
    <div className="station-map-panel">
      {hosts.length > 0 && (
        <nav className="station-map" aria-label="Connections from this Station">
          <div className="station-map__source">
            <StationHostIcon local />
            <span>
              <small>From this Station</small>
              <strong>{name}</strong>
            </span>
          </div>
          <ul>
            {hosts.map(({ cardId, name, transport, health, trust }) => {
              const badge = stationHealthBadges[health];
              return (
                <li key={cardId}>
                  <ArrowRightGlyph className="station-map__arrow" />
                  <Button
                    className="station-map__destination"
                    aria-controls={cardId}
                    onClick={() => document.getElementById(cardId)?.focus()}
                  >
                    <span>
                      <strong>{name}</strong>
                      <small>
                        {transport}
                        {trust && ` · ${trust}`}
                      </small>
                    </span>
                    <StatusChip tone={badge.tone}>{badge.label}</StatusChip>
                  </Button>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
      {incoming.length > 0 && (
        <section
          className="station-map__incoming"
          aria-label="Incoming connections"
        >
          <strong>Incoming connections</strong>
          <ul>
            {incoming.map((device) => (
              <li key={device.id}>
                <StationHostIcon />
                <span>{device.name}</span>
                <ArrowRightGlyph />
                <span>{name}</span>
                <small>
                  {peerTaskAccess(
                    { scope: device.effectiveScope ?? device.scope },
                    'incoming',
                  )}
                </small>
              </li>
            ))}
          </ul>
          <InlineLink to={stationSectionPath('devices')}>
            Review incoming access
          </InlineLink>
        </section>
      )}
    </div>
  );
}
