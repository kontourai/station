import { stationReadinessReason } from '@kontourai/station-contracts/environment-security';
import {
  type PeerCredentialSummary,
  StationHttpError,
  useRemovePeerCredentialMutation,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { STATION_READINESS_WATCH_MS } from '../../hooks/useExecutionStationCatalog';
import { copyToClipboard } from '../../lib/clipboard';
import { peerStationLabel } from '../../utils/peerEnvironmentOptions';
import { PEER_CREDENTIAL_COMMAND } from '../connections-hub/peer-credential-command';
import {
  peerTaskAccess,
  StationHostIcon,
  StationPeerSetup,
} from './StationPeerSetup';
import { peerHealth, stationHealthBadges } from './station-health';
import { useStationPeers } from './useStationData';

function RemoveTaskConnection({
  peer,
  revision,
  scope,
}: {
  peer: PeerCredentialSummary;
  revision: string;
  scope: NonNullable<ReturnType<typeof useStationPeers>['scope']>;
}) {
  const sender = useThisStationName() ?? 'this Station';
  const [open, setOpen] = useState(false);
  const remove = useRemovePeerCredentialMutation();
  const status =
    remove.error instanceof StationHttpError ? remove.error.status : undefined;
  const reviewAgain = status === 409 || status === 404;
  const name = peerStationLabel(peer);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Remove task connection to ${name}`}
        onClick={() => {
          remove.reset();
          setOpen(true);
        }}
      >
        Remove
      </Button>
      <ConfirmModal
        isOpen={open}
        variant="danger"
        title={`Remove the connection to ${name}?`}
        message={`${sender} will forget this task connection. To revoke access, open Devices with access on ${name}.`}
        details={
          <>
            <div>
              {peer.apiBase} · {peer.environmentId}
            </div>
            <div>Running work may continue.</div>
          </>
        }
        confirmLabel="Remove connection"
        pending={remove.isPending}
        confirmDisabled={!scope.isCurrent() || reviewAgain}
        error={
          reviewAgain
            ? 'This connection changed. Close and review the updated list.'
            : remove.isError
              ? 'Couldn’t remove the connection. Check your operator access and try again.'
              : null
        }
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          if (!scope.isCurrent() || reviewAgain || remove.isPending) return;
          remove.mutate(
            {
              environmentId: peer.environmentId,
              removalRevision: revision,
              requestScope: {
                apiBase: scope.apiBase,
                authorityKey: scope.authorityKey,
              },
            },
            { onSuccess: () => setOpen(false) },
          );
        }}
      />
    </>
  );
}

export function StationOtherStations() {
  const { observation, reobserve } = useAuthorityPersistence();
  const { peers, forbidden, operator, canRead, canEnroll, scope } =
    useStationPeers(STATION_READINESS_WATCH_MS);
  const now = useCoarseNow(undefined, {
    intervalMs: STATION_READINESS_WATCH_MS,
    enabled: canRead,
  });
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
      {canEnroll ? (
        <StationPeerSetup canEnroll />
      ) : (
        <p>
          You can view task connections. To add one, ask the operator to open
          this Station on its own computer.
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
            const status = peerHealth(peer.readiness, now, peers.dataUpdatedAt);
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
                control={
                  operator && scope && peer.removalRevision ? (
                    <RemoveTaskConnection
                      key={JSON.stringify([
                        scope.apiBase,
                        scope.authorityKey,
                        peer.removalRevision,
                      ])}
                      peer={peer}
                      revision={peer.removalRevision}
                      scope={scope}
                    />
                  ) : undefined
                }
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
                Run <code>{PEER_CREDENTIAL_COMMAND}</code> on the sender with a
                delegation credential and options. This can replace a saved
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
