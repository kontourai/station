import { usePeerCredentialsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { copyToClipboard } from '../../lib/clipboard';
import { PEER_CREDENTIAL_COMMAND } from '../connections-hub/peer-credential-command';
import { stationSectionPath } from './station-sections';

/**
 * Other Stations this Station can send work to, as Computers listed them,
 * moved onto the Station page. Opening a Station from this device is a
 * separate thing, under "On this device".
 */
export function StationOtherStations() {
  const peers = usePeerCredentialsQuery();
  const [copied, setCopied] = useState<boolean | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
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
              description={peer.apiBase}
              status={<StatusChip tone="neutral">Can send work</StatusChip>}
            />
          ))}
        </PageGroupList>
      )}
      <p className="station-section__setup">
        Or set it up when you open it:{' '}
        <InlineLink to={stationSectionPath('saved')}>
          Stations you can open
        </InlineLink>
      </p>
      <div className="station-section__setup">
        <DisclosureToggle
          expanded={setupOpen}
          onToggle={() => setSetupOpen((open) => !open)}
          controls="station-peer-setup"
        >
          Let this Station send work to another Station
        </DisclosureToggle>
        {setupOpen ? (
          <div id="station-peer-setup">
            <p>
              Station needs a credential from the other Station first. Add it
              from a terminal: <code>{PEER_CREDENTIAL_COMMAND}</code>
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
    </div>
  );
}
