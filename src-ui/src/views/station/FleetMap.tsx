import { usePairedDevicesQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import {
  ConnectionGraph,
  type ConnectionNode,
  GraphToggle,
} from '../../components/ConnectionGraph';
import { InlineLink } from '../../components/InlineLink';
import { ArrowRightGlyph } from '../../components/icons/Glyph';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { peerTaskAccess, StationHostIcon } from './StationPeerSetup';
import { STATION_SECTION_GLYPHS } from './station-glyphs';
import { type StationHealth, stationHealthBadges } from './station-health';
import { stationSectionPath } from './station-sections';

export interface FleetHost {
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

function hostNode(host: FleetHost, local = false): ConnectionNode {
  const { label, tone } = stationHealthBadges[host.health];
  return {
    key: host.cardId,
    name: host.name,
    icon: STATION_SECTION_GLYPHS[local ? 'overview' : 'stations'],
    detail: [label, !local && host.transport, host.trust]
      .filter(Boolean)
      .join(' · '),
    tone,
    open: () => document.getElementById(host.cardId)?.focus(),
  };
}

// The graph and cards use the same observation. Only the sender knows its routes.
export function FleetMap({
  local,
  hosts,
  now,
}: {
  local: FleetHost;
  hosts: FleetHost[];
  now: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const incoming = useIncomingConnections(local.health === 'connected', now);
  return (
    <div className="station-map-panel content-stack">
      <div className="station-map__heading">
        <GraphToggle
          expanded={expanded}
          toggle={() => setExpanded(!expanded)}
        />
        <span>
          From this device through <strong>{local.name}</strong> to{' '}
          {hosts.length} {hosts.length === 1 ? 'host' : 'hosts'}
        </span>
      </div>
      {expanded && (
        <ConnectionGraph
          label="Station connections"
          source={{
            key: 'device',
            name: 'This device',
            detail: local.transport,
            icon: STATION_SECTION_GLYPHS.devices,
          }}
          center={hostNode(local, true)}
          links={hosts.map((host) => hostNode(host))}
        />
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
                <span>{local.name}</span>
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
