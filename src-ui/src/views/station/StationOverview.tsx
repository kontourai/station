import {
  CONNECTION_ROUTE_LABELS,
  connectionRouteKind,
  describeDeviceActivity,
  describeDeviceScope,
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import type { PairedDevice } from '@kontourai/station-contracts';
import {
  useConfigQuery,
  useSystemStatusForApiBaseQuery,
} from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { PageCreateAction } from '../../components/PageCreateAction';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusPill } from '../../components/StatusPill';
import { Tag } from '../../components/Tag';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { probeStation } from '../../lib/stationSwitcher';
import { relativeTimeAgo } from '../../utils/relativeTime';
import { StationNameControl } from '../settings/StationNameControl';
import { PendingAccessRequests } from './PendingAccessRequests';
import { stationSectionCount } from './StationNav';
import { STATION_SECTIONS, stationSectionPath } from './station-sections';
import { useDevicesWithAccess, useStationCounts } from './useStationData';
import { useThisDeviceId } from './useThisDevice';

/** The few devices the overview lists before pointing at the full table. */
const OVERVIEW_DEVICE_LIMIT = 3;

/** How the Station you are using is reached, in a few words. */
function reachSentence(connection: SavedConnection | null | undefined): string {
  if (!connection) return '';
  const endpoint =
    connection.endpoints.find(
      (candidate) => candidate.id === connection.selectedEndpointId,
    ) ?? connection.endpoints[0];
  const kind = connectionRouteKind(
    endpoint ?? { url: connection.url, kind: 'manual' },
  );
  switch (kind) {
    case 'local':
      return 'Reached on this computer.';
    case 'tailscale':
    case 'tailscale-https':
      return 'Reached over Tailscale.';
    case 'lan':
      return 'Reached on your local network.';
    default: {
      try {
        return `Reached at ${new URL(connection.url).host}.`;
      } catch {
        return `Reached over ${CONNECTION_ROUTE_LABELS[kind]}.`;
      }
    }
  }
}

function DeviceSummaryRow({
  device,
  thisDevice,
}: {
  device: PairedDevice;
  thisDevice: boolean;
}) {
  const activity = describeDeviceActivity(device, Date.now());
  return (
    <PageRow
      label={device.name}
      tag={thisDevice ? <Tag>This device</Tag> : undefined}
      description={`${activity.lastUsedLabel} · ${describeDeviceScope(device.effectiveScope ?? device.scope)}`}
      to={stationSectionPath('devices')}
    />
  );
}

/** What each section row says under its name, the same on a phone and beside it. */
function sectionDescription(
  counts: ReturnType<typeof useStationCounts>,
  section: (typeof STATION_SECTIONS)[number]['id'],
): string | undefined {
  switch (section) {
    case 'devices':
      return counts.devices === null
        ? 'Connect a phone or computer, and it appears here once you approve it.'
        : `${counts.devices} with access`;
    case 'people':
      return 'A person’s role caps what their devices can do.';
    case 'stations':
      return 'A separate consent from opening a Station.';
    case 'saved':
      return `${counts.saved} saved on this device.`;
    default:
      return undefined;
  }
}

/**
 * The Station page's overview: the Station's name and state with Rename, any
 * device asking for access, then "This Station" (what is kept on it and the
 * same for everyone) and "On this device" (what this browser saved), each
 * under its own heading and note. On a phone the sections are a list that
 * pushes to each.
 */
export function StationOverview({ phone }: { phone: boolean }) {
  const name = useThisStationName() ?? 'This Station';
  const { activeConnection } = useConnections();
  const { apiBase } = useApiBase();
  const status = useSystemStatusForApiBaseQuery(apiBase);
  const config = useConfigQuery();
  const counts = useStationCounts();
  const { devices } = useDevicesWithAccess();
  const thisDeviceId = useThisDeviceId();
  const [renaming, setRenaming] = useState(false);
  // Rename needs a saved name and an operator's write; a device that cannot
  // read the Station's settings has no Rename to offer.
  const canRename = config.isSuccess;
  const address = activeConnection?.url ?? apiBase;
  const handshake = useQuery({
    queryKey: ['station-handshake-version', address],
    queryFn: () => probeStation(address),
    staleTime: 60_000,
    retry: false,
  });
  const version = handshake.data?.serverVersion;
  const build = status.data?.build;
  return (
    <div className="station-overview">
      <header className="station-identity">
        <p className="station-identity__line">
          <StatusPill tone={status.isError ? 'negative' : 'positive'}>
            {status.isError ? 'Can’t connect' : 'Connected'}
          </StatusPill>{' '}
          <span className="station-identity__reach">
            The Station you are using now. {reachSentence(activeConnection)}
          </span>{' '}
          {canRename && !renaming ? (
            <Button variant="link" onClick={() => setRenaming(true)}>
              Rename
            </Button>
          ) : null}
        </p>
        {renaming ? (
          <StationNameControl
            currentName={name}
            autoFocus
            onDone={() => setRenaming(false)}
          />
        ) : null}
      </header>
      <PageCreateAction
        label="Connect a device"
        phone="inline"
        onClick={() => openConnectionsModal({ mode: 'pair-host' })}
      />
      <PendingAccessRequests />
      {phone ? (
        <>
          {(['station', 'device'] as const).map((scope) => (
            <PageGroup
              key={scope}
              label={scope === 'station' ? 'This Station' : 'On this device'}
              description={
                scope === 'station'
                  ? `Kept on ${name} · same for everyone`
                  : 'Saved in this browser only'
              }
            >
              <PageGroupList>
                {STATION_SECTIONS.filter((entry) => entry.scope === scope).map(
                  (entry) => {
                    const count = stationSectionCount(counts, entry.id);
                    return (
                      <PageRow
                        key={entry.id}
                        label={entry.label}
                        description={sectionDescription(counts, entry.id)}
                        to={entry.path}
                        tag={count === null ? undefined : <Tag>{count}</Tag>}
                      />
                    );
                  },
                )}
              </PageGroupList>
            </PageGroup>
          ))}
        </>
      ) : (
        <div className="station-overview__columns">
          <div className="station-overview__column">
            <PageGroup
              label="This Station"
              description={`Kept on ${name} · same for everyone`}
            >
              <PageGroupList>
                {devices && devices.length > 0 ? (
                  <>
                    {devices.slice(0, OVERVIEW_DEVICE_LIMIT).map((device) => (
                      <DeviceSummaryRow
                        key={device.id}
                        device={device}
                        thisDevice={device.id === thisDeviceId}
                      />
                    ))}
                    {devices.length > OVERVIEW_DEVICE_LIMIT ? (
                      <PageRow
                        label={`All ${devices.length} devices with access`}
                        to={stationSectionPath('devices')}
                      />
                    ) : null}
                  </>
                ) : (
                  <PageRow
                    label="Devices with access"
                    description="Connect a phone or computer, and it appears here once you approve it."
                    to={stationSectionPath('devices')}
                  />
                )}
                <PageRow
                  label="People"
                  description={sectionDescription(counts, 'people')}
                  to={stationSectionPath('people')}
                  tag={
                    counts.people === null ? undefined : (
                      <Tag>{counts.people}</Tag>
                    )
                  }
                />
                <PageRow
                  label="Other Stations"
                  description={sectionDescription(counts, 'stations')}
                  to={stationSectionPath('stations')}
                  tag={
                    counts.otherStations === null ? undefined : (
                      <Tag>{counts.otherStations}</Tag>
                    )
                  }
                />
              </PageGroupList>
            </PageGroup>
          </div>
          <div className="station-overview__column">
            <PageGroup
              label="On this device"
              description="Saved in this browser only"
            >
              <PageGroupList>
                <PageRow
                  label="Stations you can open"
                  description={`${counts.saved} saved. Forgetting one removes it from this device only.`}
                  to={stationSectionPath('saved')}
                />
              </PageGroupList>
            </PageGroup>
            <PageGroup label="Details">
              <PageGroupList>
                <PageRow label="Address" description={<code>{address}</code>} />
                {version ? (
                  <PageRow label="Version" description={version} />
                ) : null}
                {build?.shortSha ? (
                  <PageRow
                    label="Build"
                    description={[build.shortSha, build.channel]
                      .filter(Boolean)
                      .join(' · ')}
                  />
                ) : null}
                {status.isError || status.dataUpdatedAt ? (
                  <PageRow
                    label="Health"
                    description={
                      status.isError ? (
                        <span className="station-details__bad">
                          Can’t reach it
                        </span>
                      ) : (
                        `Checked ${relativeTimeAgo(status.dataUpdatedAt, Date.now())}`
                      )
                    }
                  />
                ) : null}
              </PageGroupList>
            </PageGroup>
          </div>
        </div>
      )}
    </div>
  );
}
