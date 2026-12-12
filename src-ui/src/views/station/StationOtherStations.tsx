import { stationReadinessReason } from '@kontourai/station-contracts/environment-security';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { STATION_READINESS_WATCH_MS } from '../../hooks/useExecutionStationCatalog';
import { copyToClipboard } from '../../lib/clipboard';
import { peerStationLabel } from '../../utils/peerEnvironmentOptions';
import { PEER_CREDENTIAL_COMMAND } from '../connections-hub/peer-credential-command';
import {
  peerHealth,
  peerTaskAccess,
  StationHostIcon,
  StationPeerSetup,
  stationHealthBadges,
} from './StationPeerSetup';
import { useStationPeers } from './useStationData';

export function StationOtherStations() {
  const { observation, reobserve } = useAuthorityPersistence();
  const { peers, forbidden, operator, canRead } = useStationPeers(
    STATION_READINESS_WATCH_MS,
  );
  const [copied, setCopied] = useState<boolean | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  if (!observation)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't check your access"
        description={
          reobserve
            ? undefined
            : 'Reconnect to this Station to manage task access.'
        }
        action={reobserve && <Button onClick={reobserve}>Retry</Button>}
      />
    );
  if (!canRead || forbidden)
    return <p>Open this Station as its owner to manage task access.</p>;
  if (peers.isPending)
    return <SkeletonList count={2} label="Loading Stations" />;
  if (peers.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load saved Stations"
        action={
          <Button size="sm" onClick={() => void peers.refetch()}>
            Retry
          </Button>
        }
      />
    );
  return (
    <div className="station-section">
      {operator ? (
        <StationPeerSetup />
      ) : (
        <p>
          You can view task connections. Adding one requires operator access on
          this Station.
        </p>
      )}
      {peers.data.length === 0 ? (
        <Empty
          variant="compact"
          label="You haven’t connected a Station for tasks yet"
          description="Opening another Station switches your view. Sending work needs separate approval."
        />
      ) : (
        <PageGroupList>
          {peers.data.map((peer) => {
            const status = peerHealth(peer.readiness);
            const badge = stationHealthBadges[status];
            return (
              <PageRow
                key={peer.environmentId}
                className="station-peer-row"
                icon={<StationHostIcon />}
                label={peerStationLabel(peer)}
                description={
                  <>
                    {peer.label && peer.apiBase}
                    {status === 'mismatch' && peer.readiness && (
                      <div>{stationReadinessReason(peer.readiness)}</div>
                    )}
                  </>
                }
                status={
                  <StatusChip tone={badge.tone}>{badge.label}</StatusChip>
                }
                tag={<Tag>{peerTaskAccess(peer)}</Tag>}
              />
            );
          })}
        </PageGroupList>
      )}
      {operator && (
        <div className="station-section__setup">
          <DisclosureToggle
            expanded={setupOpen}
            onToggle={() => setSetupOpen((open) => !open)}
            controls="station-peer-setup"
          >
            Set up from a terminal
          </DisclosureToggle>
          {setupOpen ? (
            <div id="station-peer-setup">
              <p>
                Use <code>{PEER_CREDENTIAL_COMMAND}</code> on the sending
                Station only if you already have a delegation credential. This
                command requires additional options and can replace a saved
                connection.
              </p>
              <Button
                size="sm"
                onClick={() => {
                  void copyToClipboard(PEER_CREDENTIAL_COMMAND).then(setCopied);
                }}
              >
                {copied === null
                  ? 'Copy command'
                  : copied
                    ? 'Copied'
                    : 'Can’t copy'}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
