import { PAIRING_SCOPE_ORCHESTRATION_READ } from '@kontourai/station-contracts/environment-security';
import type { PeerCredentialSummary } from '@kontourai/station-sdk';
import { useId } from 'react';
import { PageGroup } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { peerPlacementRefusals } from '../../utils/executionPlacement';
import { STATION_SECTION_GLYPHS } from './station-glyphs';
import { stationSectionPath } from './station-sections';

export function StationHostIcon({ local = false }: { local?: boolean }) {
  return (
    <span aria-hidden="true" className="station-host-icon">
      {STATION_SECTION_GLYPHS[local ? 'overview' : 'stations']}
    </span>
  );
}

/** A saved permission says nothing about reachability or a particular Project. */
export function peerTaskAccess(
  peer: Pick<PeerCredentialSummary, 'scope'>,
  direction: 'incoming' | 'outgoing' = 'outgoing',
) {
  if (!peerPlacementRefusals(peer).length)
    return direction === 'incoming'
      ? 'Task access granted'
      : 'Task access saved';
  return peer.scope.trim() === PAIRING_SCOPE_ORCHESTRATION_READ
    ? 'Read-only'
    : 'No task access';
}

function SetupRoute({ id, sender }: { id?: string; sender?: string }) {
  return (
    <div id={id} className="station-peer-setup__route">
      <span>
        {sender
          ? STATION_SECTION_GLYPHS.overview
          : STATION_SECTION_GLYPHS.devices}
        <bdi>{sender ?? 'This device'}</bdi>
      </span>
      <div className="sr-only">to</div>
      <span>
        <span aria-hidden="true">→</span>
        {STATION_SECTION_GLYPHS.stations}
        <span>Another Station</span>
      </span>
    </div>
  );
}

export function StationPeerSetup({
  canEnroll,
}: {
  canEnroll: boolean | undefined;
}) {
  const name = useThisStationName() ?? 'This Station';
  const scope = useHostRequestAuthorityScope();
  const taskRouteId = useId();
  return (
    <PageGroup label="Add Station">
      <div className="station-peer-setup">
        <PageRow
          label="Open another Station"
          to={stationSectionPath('saved')}
          description={<SetupRoute />}
        />
        {canEnroll && scope?.isCurrent() && (
          <PageRow
            label="Connect for tasks"
            aria-describedby={taskRouteId}
            description={<SetupRoute id={taskRouteId} sender={name} />}
            onSelect={() => {
              if (scope.isCurrent())
                openConnectionsModal({
                  mode: 'connect-station',
                  peerOnly: true,
                });
            }}
          />
        )}
        {canEnroll === false && (
          <PageRow
            label="Connect for tasks"
            description={
              <>
                Ask the owner to set this up on <bdi>{name}</bdi>. If you own
                this Station, check Local task connections and the approval
                address.
              </>
            }
          />
        )}
      </div>
    </PageGroup>
  );
}
