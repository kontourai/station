import {
  type SavedConnection,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { DEFAULT_CLIENT_REQUEST_TIMEOUT_MS } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { useStationConditions } from '../../components/notifications/StationConditions';
import { openStationDetails } from '../../components/notifications/stationDetailsEvents';
import { PageCallout } from '../../components/PageCallout';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { captureStationConnectionAuthority } from '../../connections/station-connection-authority';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import {
  checkServerHealth,
  probeServerConnection,
} from '../../lib/serverHealth';
import { needsAccess } from '../../lib/stationSwitcher';
import { describeStationFailure } from '../../utils/stationFailure';
import { SettingsScopeBadge } from './SettingsScopeBadge';
import { settingsStationAccess } from './SettingsStationAccess';
import { SETTINGS_OVERVIEW_AREAS } from './settings-overview-areas';
import './SettingsOverview.css';

type AreaScope = 'account' | 'device' | 'station';

function AreaCards({ scope }: { scope: AreaScope }) {
  return (
    <PageGroupList>
      {SETTINGS_OVERVIEW_AREAS.filter((area) => area.scope === scope).map(
        ({ title, href }) => (
          <PageRow key={title} title={title} to={href} />
        ),
      )}
    </PageGroupList>
  );
}

function SavedStationRow({ connection }: { connection: SavedConnection }) {
  const { setActiveConnection } = useConnections();
  const scope = useHostRequestAuthorityScope();
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<unknown>();
  const requiresAccess = needsAccess(connection);
  const canObserve = Boolean(
    scope?.isCurrent() && !requiresAccess && connection.environmentId,
  );
  const observation = useQuery({
    queryKey: [
      'settings-station-access',
      scope?.authorityKey,
      connection.id,
      connection.url,
      connection.environmentId,
      connection.credentialState,
    ],
    enabled: canObserve,
    retry: false,
    queryFn: async ({ signal }) => {
      const authority = await captureStationConnectionAuthority(
        connection.id,
        () => Boolean(scope?.isCurrent() && !signal.aborted),
      );
      try {
        const result = await getAuthorityObservation(
          authority.requestScope.apiBase,
          {
            requestScope: authority.requestScope,
            signal,
            timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
          },
        );
        if (result.environmentId !== connection.environmentId)
          throw new Error('A different Station answered.');
        return result;
      } finally {
        authority.release();
      }
    },
  });
  const access =
    canObserve && observation.isSuccess
      ? settingsStationAccess(observation.data)
      : undefined;
  const switchStation = () => {
    setSwitching(true);
    setSwitchError(undefined);
    navigationStore.runNavigationGuards(
      () => {
        void setActiveConnection(connection.id)
          .catch(setSwitchError)
          .finally(() => setSwitching(false));
      },
      () => setSwitching(false),
    );
  };

  return (
    <>
      <PageRow
        title={connection.name}
        description={
          requiresAccess ? 'Access required' : (access ?? 'Access unverified')
        }
        status={
          observation.isFetching ? (
            <SkeletonBlock count={1} label={`Checking ${connection.name}`} />
          ) : access ? (
            <StatusChip tone="positive">Reachable</StatusChip>
          ) : null
        }
        control={
          <Button size="sm" pending={switching} onClick={switchStation}>
            Open {connection.name}
          </Button>
        }
      />
      {switchError != null && (
        <ErrorState
          variant="compact"
          title={`Could not open ${connection.name}`}
          description={describeStationFailure(switchError).body}
          action={
            <Button size="sm" onClick={switchStation}>
              Retry
            </Button>
          }
        />
      )}
    </>
  );
}

export function SettingsOverview({
  access,
  hrefForSection,
}: {
  access: ReturnType<typeof settingsStationAccess>;
  hrefForSection: (section: string) => string;
}) {
  const { activeConnection, connections } = useConnections();
  const name = useActiveStationName() ?? 'This Station';
  const health = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  const condition = useStationConditions().find(({ tone }) => tone !== 'info');

  return (
    <div className="settings-overview content-stack">
      <p>
        What follows you, what stays on this device, and each Station you can
        reach.
      </p>
      {condition && (
        <PageCallout
          calloutId="settings-overview-attention"
          tone={condition.tone}
          title="Needs attention"
          ariaLabel="Needs attention"
          action={
            <Button
              size="sm"
              variant="ghost"
              tone="link"
              onClick={openStationDetails}
            >
              Review Station
            </Button>
          }
        >
          {condition.message}
        </PageCallout>
      )}
      <div className="settings-overview__scopes">
        <PageGroup
          label="You"
          description={
            <>
              {' '}
              <SettingsScopeBadge scope="account" />
            </>
          }
        >
          <AreaCards scope="account" />
        </PageGroup>
        <PageGroup label="This device">
          <AreaCards scope="device" />
        </PageGroup>
      </div>
      <PageGroup
        label="Your Stations"
        description={
          <>
            {' '}
            <SettingsScopeBadge scope="station" />
          </>
        }
      >
        <PageGroupList>
          {activeConnection ? (
            <PageRow
              title={name}
              description={
                access === 'Member'
                  ? 'Member · read-only settings'
                  : (access ?? 'Access unverified')
              }
              status={
                health.status === 'connected' ? (
                  <StatusChip tone="positive">Connected</StatusChip>
                ) : health.status === 'connecting' ? (
                  <StatusChip tone="neutral">Connecting</StatusChip>
                ) : (
                  <StatusChip tone="caution">
                    Connection needs attention
                  </StatusChip>
                )
              }
              to="/station"
            />
          ) : !connections.length ? (
            <Empty label="Connect your first Station" />
          ) : null}
          {connections
            .filter(({ id }) => id !== activeConnection?.id)
            .map((connection) => (
              <SavedStationRow key={connection.id} connection={connection} />
            ))}
        </PageGroupList>
        <Button
          size="sm"
          onClick={() => openConnectionsModal({ mode: 'connect-station' })}
        >
          Connect a Station
        </Button>
        {activeConnection && (
          <PageGroup label={`Settings on ${name}`}>
            <AreaCards scope="station" />
          </PageGroup>
        )}
      </PageGroup>
      <PageGroupList>
        <PageRow
          title="Customize"
          description="Agents, engines, tools and knowledge"
          to="/customize"
        />
        <PageRow
          title="Feature previews"
          to={hrefForSection('feature-previews')}
        />
        <PageRow title="Help and about" to={hrefForSection('about')} />
      </PageGroupList>
    </div>
  );
}
