import { useConnections } from '@kontourai/station-connect';
import {
  type PeerCredentialSummary,
  usePairedDevicesQuery,
} from '@kontourai/station-sdk';
import { type ReactNode, useId, useState } from 'react';
import {
  ConnectionGraph,
  type ConnectionNode,
  GraphToggle,
} from '../../components/ConnectionGraph';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import { ArrowRightGlyph } from '../../components/icons/Glyph';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { needsAccess } from '../../lib/stationSwitcher';
import { peerPlacementRefusals } from '../../utils/executionPlacement';
import { COMPUTERS_PATH } from '../connections-hub/connection-sections';
import { peerTaskAccess, StationHostIcon } from './StationPeerSetup';
import { STATION_SECTION_GLYPHS } from './station-glyphs';
import { type StationHealth, stationHealthBadges } from './station-health';
import { stationSectionLabel, stationSectionPath } from './station-sections';

export interface FleetHost {
  cardId: string;
  name: string;
  health: StationHealth;
  transport: string;
  trust?: string;
  peer?: PeerCredentialSummary;
  connectionCheck?: ReactNode;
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

function DeviceRoutes({ local }: { local: FleetHost }) {
  const { activeConnection, connections } = useConnections();
  const saved = connections.filter(({ id }) => id !== activeConnection?.id);
  return (
    <>
      <span>
        {local.health === 'connected' ? (
          <>
            This device has <bdi>{local.name}</bdi> open.{' '}
          </>
        ) : null}
        Task access is separate.
      </span>
      {saved.length > 0 && (
        <div className="station-map__saved">
          <strong>Also saved on this device</strong>
          {saved.map((connection) => (
            <span key={connection.id}>
              <StationHostIcon />
              <bdi>{connection.name || 'Unnamed Station'}</bdi>
              {needsAccess(connection) && <small>Needs access</small>}
            </span>
          ))}
        </div>
      )}
      <InlineLink to={stationSectionPath('saved')}>
        {stationSectionLabel('saved')}
      </InlineLink>
    </>
  );
}

function HostRoute({ host }: { host: FleetHost }) {
  return (
    <>
      {host.trust && host.peer ? (
        <>
          <span>
            {peerPlacementRefusals(host.peer).length
              ? 'This connection doesn’t allow sending tasks.'
              : 'The sender has saved permission to request tasks.'}{' '}
            Only the address is checked here.
          </span>
          {host.connectionCheck}
        </>
      ) : (
        <>
          <span>SSH provides a tunnel. Task access is separate.</span>
          <InlineLink to={COMPUTERS_PATH}>Manage computers</InlineLink>
          {host.peer && (
            <span>Saved connection · {peerTaskAccess(host.peer)}</span>
          )}
        </>
      )}
      {host.peer && (
        <InlineLink to={stationSectionPath('stations')}>
          Review task access
        </InlineLink>
      )}
    </>
  );
}

function FleetGraph({
  local,
  hosts,
}: {
  local: FleetHost;
  hosts: FleetHost[];
}) {
  const [selected, select] = useState<string>();
  const details = useId();
  function hostNode(host: FleetHost): ConnectionNode {
    const localRoute = host === local;
    const { label, tone } = stationHealthBadges[host.health];
    const access = localRoute ? 'Device access' : (host.trust ?? 'SSH tunnel');
    const from = localRoute ? 'This device' : local.name;
    const expanded = selected === host.cardId;
    return {
      key: host.cardId,
      name: host.name,
      icon: STATION_SECTION_GLYPHS[localRoute ? 'overview' : 'stations'],
      detail: localRoute ? label : `${label} · ${host.transport}`,
      tone,
      open: () => document.getElementById(host.cardId)?.focus(),
      edge: (
        <div className="station-map__edge">
          <DisclosureToggle
            expanded={expanded}
            controls={expanded ? details : undefined}
            onToggle={() => select(expanded ? undefined : host.cardId)}
          >
            {access}{' '}
            <span className="sr-only">
              from {localRoute ? 'this device' : from} to {host.name}
            </span>
          </DisclosureToggle>
          {expanded && (
            <div id={details} className="station-map__actions">
              <strong>
                <bdi>{from}</bdi> → <bdi>{host.name}</bdi>
              </strong>
              {localRoute ? (
                <DeviceRoutes local={local} />
              ) : (
                <HostRoute host={host} />
              )}
            </div>
          )}
        </div>
      ),
    };
  }
  return (
    <ConnectionGraph
      label="Station connections"
      source={{
        key: 'device',
        name: 'This device',
        detail: local.transport,
        icon: STATION_SECTION_GLYPHS.devices,
      }}
      center={hostNode(local)}
      links={hosts.map(hostNode)}
    />
  );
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
        {expanded ? (
          <span>
            Choose a connection to manage it or a machine to see its status.
          </span>
        ) : (
          <span>
            From this device through <strong>{local.name}</strong> to{' '}
            {hosts.length} {hosts.length === 1 ? 'host' : 'hosts'}
          </span>
        )}
      </div>
      {expanded && <FleetGraph local={local} hosts={hosts} />}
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
