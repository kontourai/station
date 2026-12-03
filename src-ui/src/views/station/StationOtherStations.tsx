import { usePeerCredentialsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusPill } from '../../components/StatusPill';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { copyToClipboard } from '../../lib/clipboard';
import { PEER_CREDENTIAL_COMMAND } from '../connections-hub/peer-credential-command';

/**
 * Other Stations this Station can send work to, as Computers listed them,
 * moved onto the Station page. Opening a Station from this device is a
 * separate thing, under "On this device".
 */
export function StationOtherStations() {
  const peers = usePeerCredentialsQuery();
  const [copied, setCopied] = useState<boolean | null>(null);
  if (peers.isPending)
    return <SkeletonList count={2} label="Loading Stations" />;
  if (peers.isError)
    return (
      <ErrorState
        variant="compact"
        title="Other Stations could not be loaded"
        description="This Station could not read the Stations it can send work to."
        action={
          <Button size="sm" onClick={() => void peers.refetch()}>
            Retry
          </Button>
        }
      />
    );
  return (
    <div className="station-section">
      {peers.data.length === 0 ? (
        <Empty
          variant="compact"
          label="Other Stations appear here once added"
          description="Station needs a credential from the other Station before it can send work there."
        />
      ) : (
        <PageGroupList>
          {peers.data.map((peer) => (
            <PageRow
              key={peer.environmentId}
              label={peer.label ?? peer.environmentId}
              description={`Can send work to ${peer.label ?? peer.environmentId}. ${peer.apiBase}`}
              status={<StatusPill tone="neutral">Credential saved</StatusPill>}
            />
          ))}
        </PageGroupList>
      )}
      <details className="station-section__setup">
        <summary>Let this Station send work to another Station</summary>
        <p>
          Station needs a credential from the other Station first. Add it from a
          terminal: <code>{PEER_CREDENTIAL_COMMAND}</code>
        </p>
        <Button
          size="sm"
          onClick={() => {
            void copyToClipboard(PEER_CREDENTIAL_COMMAND).then(setCopied);
          }}
        >
          {copied === null ? 'Copy command' : copied ? 'Copied' : 'Can’t copy'}
        </Button>
      </details>
    </div>
  );
}
