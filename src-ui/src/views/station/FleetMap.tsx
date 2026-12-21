import {
  CONNECTION_ROUTE_LABELS,
  connectionRouteKind,
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import {
  type PeerCredentialSummary,
  usePairedDevicesQuery,
} from '@kontourai/station-sdk';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { GraphToggle } from '../../components/ConnectionGraph';
import { InlineLink } from '../../components/InlineLink';
import { ArrowRightGlyph, PlusGlyph } from '../../components/icons/Glyph';
import { StatusSummary } from '../../components/StatusSummary';
import { FilteredEmpty } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { needsAccess } from '../../lib/stationSwitcher';
import { peerPlacementRefusals } from '../../utils/executionPlacement';
import { absoluteTime, relativeTimeAgo } from '../../utils/relativeTime';
import { COMPUTERS_PATH } from '../connections-hub/connection-sections';
import { FleetGraphCanvas } from './FleetGraph';
import { peerTaskAccess, StationHostIcon } from './StationPeerSetup';
import { openTaskSetup, savedTaskRoute } from './savedTaskRoute';
import { STATION_SECTION_GLYPHS } from './station-glyphs';
import { type StationHealth, stationHealthBadges } from './station-health';
import { stationSectionLabel, stationSectionPath } from './station-sections';

export interface FleetHost {
  cardId: string;
  environmentId?: string | null;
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

function HostRoute({ host }: { host: FleetHost }) {
  return (
    <>
      {host.trust && host.peer ? (
        <>
          <span>
            {peerPlacementRefusals(host.peer).length
              ? 'This connection doesn’t allow sending tasks.'
              : 'The receiver decides whether to accept each task.'}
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

interface GraphProps {
  now: number;
  local: FleetHost;
  hosts: FleetHost[];
  peers?: readonly PeerCredentialSummary[];
  canEnroll: boolean;
}

interface Machine {
  key: string;
  name: string;
  host?: FleetHost;
  profiles: SavedConnection[];
}

// Names and addresses are not identity. A device profile and a peer can
// share a node only when the Station has confirmed its environment ID.
function machines(
  local: FleetHost,
  hosts: FleetHost[],
  connections: SavedConnection[],
  active?: SavedConnection | null,
) {
  const rows: Machine[] = [local, ...hosts].map((host) => ({
    key: host.cardId,
    name: host.name,
    host,
    profiles: [],
  }));
  const known = new Map<string, Machine>();
  for (const row of rows) {
    const id = row.host?.environmentId;
    if (id) known.set(id, row);
  }
  if (active) rows[0].profiles.push(active);
  for (const profile of connections) {
    if (profile.id === active?.id) continue;
    const id = profile.environmentId;
    let row = id ? known.get(id) : undefined;
    if (!row) {
      row = {
        key: `profile-${profile.id}`,
        name: profile.name || 'Unnamed Station',
        profiles: [],
      };
      rows.push(row);
      if (id) known.set(id, row);
    }
    row.profiles.push(profile);
  }
  // Keep the same name in the chooser, on the node and in its accessible
  // actions, even when search hides the other Station with that name.
  const byName = new Map<string, Machine[]>();
  for (const row of rows) {
    const label = row.name.trim().toLowerCase();
    const group = byName.get(label) ?? [];
    group.push(row);
    byName.set(label, group);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const ids = group.map(
      (row) =>
        row.host?.environmentId ?? row.profiles[0]?.environmentId ?? row.key,
    );
    const short = ids.map((id) => id.slice(-8));
    const distinct = new Set(short).size === group.length ? short : ids;
    group.forEach((row, i) => {
      if (row.host !== local) row.name = `${row.name} · ${distinct[i]}`;
    });
  }
  return rows;
}

function deviceRoutes(profile: SavedConnection) {
  if (!profile.endpoints.length && !profile.url) return [];
  if (profile.brokerRoute || profile.nativeBrokerRoute)
    return [CONNECTION_ROUTE_LABELS.relay];
  if (profile.sshForward) return [CONNECTION_ROUTE_LABELS.ssh];
  return (
    profile.endpoints.length
      ? profile.endpoints
      : [{ url: profile.url, kind: 'manual' as const }]
  ).map((endpoint) => CONNECTION_ROUTE_LABELS[connectionRouteKind(endpoint)]);
}

function FleetGraph({ local, hosts, peers, canEnroll, now }: GraphProps) {
  const { activeConnection, connections } = useConnections();
  const scope = useHostRequestAuthorityScope();
  const [selected, select] = useState<string>();
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(8);
  const [destinationLimit, setDestinationLimit] = useState(8);
  const details = useId();
  const rows = machines(local, hosts, connections, activeConnection);
  const eligible = canEnroll && scope?.isCurrent();
  const [source, ...targets] = rows.map((row) => {
    const routes = new Set(row.profiles.flatMap(deviceRoutes));
    if (row.host === local) routes.add(local.transport);
    const task = row.profiles
      .filter((profile) => !needsAccess(profile))
      .map((profile) =>
        savedTaskRoute(profile, {
          activeConnection,
          scope,
          peers,
          canEnroll,
          environmentId: local.environmentId,
        }),
      )
      .find(Boolean);
    return { ...row, routes: Array.from(routes), task };
  });
  const query = search.trim().toLowerCase();
  const matches = targets.filter((row) =>
    [row.name, ...row.profiles.map((p) => p.name)].some((name) =>
      name.toLowerCase().includes(query),
    ),
  );
  const visible = [source, ...matches.slice(0, limit)];
  const destinations = targets.flatMap(({ name, key, task }) =>
    typeof task === 'function' ? [{ key, name, open: task }] : [],
  );
  const choosing = selected === 'setup' && eligible;
  function disclosure(key: string) {
    const expanded = selected === key;
    return {
      'aria-expanded': expanded,
      'aria-controls': expanded ? details : undefined,
      onClick: () => select(expanded ? undefined : key),
    };
  }

  return (
    <section aria-label="Station connections" className="fleet-graph">
      {(targets.length > 3 || search) && (
        <input
          type="search"
          aria-label="Find a machine"
          placeholder="Find a machine"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setLimit(8);
            select(undefined);
          }}
        />
      )}
      <FleetGraphCanvas>
        <div data-anchor="device" className="fleet-graph__device">
          {STATION_SECTION_GLYPHS.devices} This device
        </div>
        <div className="fleet-graph__machines">
          {visible.map(({ key, name, host, profiles, routes, task }) => {
            const current = host === local;
            const access =
              host && !current ? (host.trust ?? 'SSH tunnel') : undefined;
            const badge = host && stationHealthBadges[host.health];
            const locked = profiles.every(needsAccess);
            const status =
              badge?.label ?? (locked ? 'Needs access' : 'Saved on device');
            const add =
              current && eligible
                ? destinations.length
                  ? disclosure('setup')
                  : { onClick: () => openTaskSetup(scope) }
                : typeof task === 'function'
                  ? { onClick: task }
                  : undefined;
            const setupLabel = current
              ? `Connect for tasks from ${local.name}`
              : `Connect for tasks from ${local.name} to ${name}`;
            const deviceKey = `device-${key}`;
            const inspecting = selected === deviceKey;
            const lastConnected = profiles.reduce(
              (latest, profile) => Math.max(latest, profile.lastSuccessAt ?? 0),
              0,
            );
            return (
              <div key={key} className="fleet-graph__row" data-machine="">
                {access && (
                  <Button
                    className="fleet-graph__link"
                    data-anchor="link"
                    aria-label={`${access} from ${local.name} to ${name}`}
                    {...disclosure(key)}
                  >
                    <span>{access}</span>
                  </Button>
                )}
                {routes.length > 0 && (
                  <Button
                    className="fleet-graph__routes"
                    aria-label={`Device access from this device to ${name}`}
                    aria-description={routes.join(', ')}
                    {...disclosure(deviceKey)}
                  >
                    {routes.map((route) => (
                      <span
                        key={route}
                        data-anchor="route"
                        data-route={
                          current &&
                          local.health === 'connected' &&
                          route === local.transport
                            ? 'active'
                            : 'saved'
                        }
                      >
                        {route}
                      </span>
                    ))}
                  </Button>
                )}
                <div
                  className="fleet-graph__machine"
                  data-anchor="host"
                  data-tone={badge?.tone}
                  data-current={current}
                >
                  <Button
                    className="fleet-graph__node"
                    {...(host
                      ? {
                          onClick: () =>
                            document.getElementById(host.cardId)?.focus(),
                        }
                      : disclosure(deviceKey))}
                  >
                    <StationHostIcon local={current} />
                    <span>
                      <strong>{name}</strong>{' '}
                      <small>
                        {status}
                        {access && host ? ` · ${host.transport}` : ''}
                      </small>
                    </span>
                  </Button>
                  {add && (
                    <Button
                      className="fleet-graph__plus"
                      aria-label={setupLabel}
                      title={setupLabel}
                      {...add}
                    >
                      <PlusGlyph />
                    </Button>
                  )}
                </div>
                {current && choosing && (
                  <div className="station-map__actions" id={details}>
                    <strong>
                      Send tasks from <bdi>{local.name}</bdi> to…
                    </strong>
                    {destinations
                      .slice(0, destinationLimit)
                      .map(({ key, name, open }) => (
                        <Button key={key} onClick={open}>
                          {name}
                        </Button>
                      ))}
                    {destinations.length > destinationLimit && (
                      <Button
                        onClick={() =>
                          setDestinationLimit(destinationLimit + 8)
                        }
                      >
                        More destinations (
                        {destinations.length - destinationLimit})
                      </Button>
                    )}
                    <Button onClick={() => openTaskSetup(scope)}>
                      Another address
                    </Button>
                    <Button variant="ghost" onClick={() => select(undefined)}>
                      Cancel
                    </Button>
                  </div>
                )}
                {(inspecting || selected === key) && (
                  <div className="station-map__actions" id={details}>
                    <StatusSummary
                      compact
                      title={
                        <>
                          <bdi>{inspecting ? 'This device' : local.name}</bdi> →{' '}
                          <bdi>{name}</bdi>
                        </>
                      }
                      current={
                        !inspecting && host?.health === 'reachable'
                          ? host.peer?.readiness?.software?.version
                          : undefined
                      }
                      checkedAt={
                        !inspecting && host?.trust
                          ? host.peer?.readiness?.checkedAt
                          : undefined
                      }
                    />
                    {inspecting ? (
                      <>
                        {!current && lastConnected > 0 && (
                          <time title={absoluteTime(lastConnected)}>
                            Last connected {relativeTimeAgo(lastConnected, now)}
                          </time>
                        )}
                        <span>Device access is separate from task access.</span>
                        <InlineLink to={stationSectionPath('saved')}>
                          {stationSectionLabel('saved')}
                        </InlineLink>
                        {task === 'review' && (
                          <InlineLink to={stationSectionPath('stations')}>
                            Review task access
                          </InlineLink>
                        )}
                        {add && !current && (
                          <Button {...add}>Connect for tasks</Button>
                        )}
                      </>
                    ) : (
                      host && <HostRoute host={host} />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </FleetGraphCanvas>
      {!matches.length && query && (
        <FilteredEmpty
          query={search}
          noun="machines"
          onClear={() => setSearch('')}
        />
      )}
      {matches.length > limit && (
        <Button onClick={() => setLimit(limit + 8)}>
          Show more ({matches.length - limit})
        </Button>
      )}
      <div className="fleet-graph__key">
        <span data-line="active">In use</span>
        <span data-line="saved">Saved on device</span>
        <span data-line="task">Station → Station</span>
      </div>
    </section>
  );
}

// The graph and cards use the same observation. Only the sender knows its routes.
export function FleetMap({ local, hosts, now, ...setup }: GraphProps) {
  const [expanded, setExpanded] = useState(true);
  const incoming = useIncomingConnections(local.health === 'connected', now);
  return (
    <div className="station-map-panel content-stack">
      <div className="station-map__heading">
        <GraphToggle
          expanded={expanded}
          toggle={() => setExpanded(!expanded)}
        />
        {expanded ? (
          <span>Select a route for access or a machine for details.</span>
        ) : (
          <span>
            From this device through <strong>{local.name}</strong> to{' '}
            {hosts.length} {hosts.length === 1 ? 'host' : 'hosts'}
          </span>
        )}
      </div>
      {expanded && (
        <FleetGraph local={local} hosts={hosts} now={now} {...setup} />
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
