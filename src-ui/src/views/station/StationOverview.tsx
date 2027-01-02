import { describeDeviceActivity } from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { PairedDevice } from '@kontourai/station-contracts';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { LinkedConversationHistory } from '../../components/chat/LinkedConversationHistory';
import { PhoneGlyph, RefreshGlyph } from '../../components/icons/Glyph';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { Tag } from '../../components/Tag';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useFleetVisible } from '../../hooks/useSecondStation';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { AttachTaskProject } from '../project-settings/AttachTaskProject';
import { StationNameControl } from '../settings/StationNameControl';
import { PendingAccessRequests } from './PendingAccessRequests';
import { StationDetails } from './StationDetails';
import { stationSectionCount } from './StationNav';
import {
  STATION_FLEET_LABEL,
  STATION_FLEET_PATH,
  STATION_SECTIONS,
  stationSectionPath,
} from './station-sections';
import {
  deviceScopeLabel,
  useDevicesWithAccess,
  useStationCounts,
} from './useStationData';
import { useThisDeviceId } from './useThisDevice';

/** The few devices the overview lists before pointing at the full table. */
const OVERVIEW_DEVICE_LIMIT = 3;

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
      description={`${activity.lastUsedLabel} · ${deviceScopeLabel(device.effectiveScope ?? device.scope)}`}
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
      if (counts.hasWaitingDevices && counts.devices === 0)
        return 'Waiting for the Station owner’s answer';
      if (counts.hasSuspendedDevices && counts.devices === 0)
        return 'Device access is suspended by policy.';
      return counts.devices === null
        ? 'Choose Connect a device to add a phone or computer.'
        : `${counts.devices} with access`;
    case 'people':
      return 'A person’s role caps what their devices can do.';
    case 'stations':
      return 'Connect another Station to run tasks.';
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
export function StationOverview({
  phone,
  onOpenUpdates,
  renaming,
  onRenameDone,
}: {
  phone: boolean;
  onOpenUpdates: (target: 'server') => void;
  /** The Rename editor is open; the identity line in the header opened it. */
  renaming: boolean;
  onRenameDone: () => void;
}) {
  const name = useThisStationName() ?? 'This Station';
  const counts = useStationCounts();
  const { observation } = useAuthorityPersistence();
  const flags = useSurfaceVisibilityFlags();
  const fleetVisible = useFleetVisible();
  const { devices } = useDevicesWithAccess();
  const thisDeviceId = useThisDeviceId();
  return (
    <div className="station-overview">
      {renaming ? (
        <StationNameControl
          currentName={name}
          autoFocus
          onDone={onRenameDone}
        />
      ) : null}
      <ActionRow
        label="Server controls"
        overflowLabel="More server controls"
        primaryFirst
        primary={
          <Button
            variant="primary"
            onClick={() => openConnectionsModal({ mode: 'pair-host' })}
          >
            <PhoneGlyph />
            {PAIRING_LABELS.connectDevice}
          </Button>
        }
        secondary={
          <Button onClick={() => onOpenUpdates('server')}>
            <RefreshGlyph />
            Server updates
          </Button>
        }
      />
      <PendingAccessRequests />
      {flags.has('linked-conversation-history') ? (
        <LinkedConversationHistory />
      ) : null}
      {fleetVisible ? (
        <PageGroupList>
          <PageRow
            label={STATION_FLEET_LABEL}
            description="Check connections, task access and activity."
            to={STATION_FLEET_PATH}
          />
          {/* A bearer alone cannot pass the Station owner check. */}
          {observation?.grant.kind !== 'operator' && (
            <AttachTaskProject stationName={name} />
          )}
        </PageGroupList>
      ) : null}
      {phone ? (
        <>
          {(['station', 'device'] as const).map((scope) => (
            <PageGroup
              key={scope}
              label={scope === 'station' ? 'This Station' : 'On this device'}
              description={
                scope === 'station'
                  ? `Kept on ${name} · same for everyone`
                  : `Saved ${currentDeviceNoun().location} only`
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
          <StationDetails />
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
                    description={
                      counts.hasWaitingDevices || counts.hasSuspendedDevices
                        ? sectionDescription(counts, 'devices')
                        : 'Choose Connect a device to add a phone or computer.'
                    }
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
              description={`Saved ${currentDeviceNoun().location} only`}
            >
              <PageGroupList>
                <PageRow
                  label="Stations you can open"
                  description={`${counts.saved} saved. Forgetting one removes it from this device only.`}
                  to={stationSectionPath('saved')}
                />
              </PageGroupList>
            </PageGroup>
            <StationDetails />
          </div>
        </div>
      )}
    </div>
  );
}
