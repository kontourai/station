import { PAIRING_SCOPE_ORCHESTRATION_READ } from '@kontourai/station-contracts/environment-security';
import type { PeerCredentialSummary } from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { peerPlacementRefusals } from '../../utils/executionPlacement';
import { STATION_SECTION_GLYPHS } from './station-glyphs';
import { stationSectionPath } from './station-sections';

// The paired route reports a public handshake, while the local client and
// SSH report a live connection. Neither observation grants task access.
export const stationHealthBadges = {
  connected: { label: 'Connected', tone: 'positive' },
  reconnecting: { label: 'Reconnecting', tone: 'caution' },
  reachable: { label: 'Reachable', tone: 'positive' },
  recovering: { label: 'Recovering', tone: 'caution' },
  offline: { label: 'Offline', tone: 'negative' },
  mismatch: { label: 'Identity changed', tone: 'negative' },
  unknown: { label: 'Unconfirmed', tone: 'neutral' },
} as const;
export type StationHealth = keyof typeof stationHealthBadges;

export function peerHealth(
  readiness: PeerCredentialSummary['readiness'],
): StationHealth {
  if (readiness?.reason === 'identity-mismatch') return 'mismatch';
  switch (readiness?.status) {
    case 'online':
      return 'reachable';
    case 'recovering':
      return 'recovering';
    case 'unreachable':
      return 'offline';
    default:
      return 'unknown';
  }
}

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

export function StationPeerSetup() {
  const name = useThisStationName() ?? 'this Station';
  const scope = useHostRequestAuthorityScope();
  return (
    <PageGroupList>
      <PageRow
        className="station-peer-setup"
        icon={STATION_SECTION_GLYPHS.fleet}
        label={`Send work from ${name}`}
        description={
          scope?.isCurrent()
            ? 'Ask the other Station to approve task access.'
            : 'Reconnect to this Station to request task access.'
        }
        control={
          <div className="station-peer-setup__actions">
            <InlineLink to={stationSectionPath('saved')}>
              Open another Station
            </InlineLink>
            <Button
              variant="primary"
              disabled={!scope?.isCurrent()}
              onClick={() => {
                if (scope?.isCurrent())
                  openConnectionsModal({
                    mode: 'connect-station',
                    peerOnly: true,
                  });
              }}
            >
              Connect for tasks
            </Button>
          </div>
        }
      />
    </PageGroupList>
  );
}
