import {
  type SavedConnection,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { isApprovalMode } from '@kontourai/station-contracts/provider';
import type { UsageRollup } from '@kontourai/station-contracts/usage-rollup';
import {
  fetchPairedDevices,
  useAgentsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import {
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  getJson,
} from '@kontourai/station-sdk/client';
import {
  fetchUsageRollup,
  useUsageRollupQuery,
} from '@kontourai/station-sdk/usage-rollup-query';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState, useSyncExternalStore } from 'react';
import { agentRunnability } from '../../components/agent-runnability';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { useStationConditions } from '../../components/notifications/StationConditions';
import { openStationDetails } from '../../components/notifications/stationDetailsEvents';
import { PageCallout } from '../../components/PageCallout';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { captureStationConnectionAuthority } from '../../connections/station-connection-authority';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfigSnapshot } from '../../contexts/ConfigContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import {
  checkServerHealth,
  probeServerConnection,
} from '../../lib/serverHealth';
import { needsAccess } from '../../lib/stationSwitcher';
import {
  resolveThemeMode,
  subscribeSystemThemeMode,
} from '../../lib/theme-mode';
import { chatRegion } from '../../regions/region-model';
import { approvalModeLabel } from '../../utils/approvalMode';
import { describeStationFailure } from '../../utils/stationFailure';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { useDevicesWithAccess } from '../station/useStationData';
import { SettingsScopeBadge } from './SettingsScopeBadge';
import { settingsStationAccess } from './SettingsStationAccess';
import { SETTINGS_OVERVIEW_AREAS } from './settings-overview-areas';
import './SettingsOverview.css';

type AreaScope = 'account' | 'device' | 'station';

function AreaCards({
  scope,
  values,
}: {
  scope: AreaScope;
  values?: Record<string, ReactNode>;
}) {
  return (
    <PageGroupList>
      {SETTINGS_OVERVIEW_AREAS.filter((area) => area.scope === scope).map(
        ({ title, href }) => (
          <PageRow
            key={title}
            title={title}
            to={href}
            status={values?.[title]}
          />
        ),
      )}
    </PageGroupList>
  );
}

const stationTokenWindow = {
  days: 7,
  groupBy: 'day',
  localOnly: true,
} as const;

function stationTokens(usage: UsageRollup): ReactNode {
  const measured = usage.rows.filter(
    (row) => row.inputTokens !== undefined || row.outputTokens !== undefined,
  );
  if (!measured.length) return 'Not reported';
  const totals = new Map<string, number>();
  for (const { day, inputTokens, outputTokens } of measured) {
    if (!day) continue;
    totals.set(
      day,
      (totals.get(day) ?? 0) + (inputTokens ?? 0) + (outputTokens ?? 0),
    );
  }
  const sum = measured.reduce(
    (sum, row) => sum + (row.inputTokens ?? 0) + (row.outputTokens ?? 0),
    0,
  );
  const partial = usage.coverage.some(({ state }) => state !== 'complete');
  const values = [...totals].sort(([a], [b]) => a.localeCompare(b));
  const max = Math.max(1, ...totals.values());
  return (
    <>
      {values.length > 0 && (
        <span className="settings-overview__token-bars" aria-hidden="true">
          {values.map(([day, value]) => (
            <span key={day} style={{ height: `${(value / max) * 100}%` }} />
          ))}
        </span>
      )}
      {`${partial ? 'At least ' : ''}${sum.toLocaleString()}`}
    </>
  );
}

function ActiveStationFacts() {
  const { config, error } = useConfigSnapshot();
  const { devices, query: deviceQuery } = useDevicesWithAccess();
  const scope = useHostRequestAuthorityScope();
  const usage = useUsageRollupQuery(stationTokenWindow, {
    requestScope: scope ?? undefined,
    requireRequestScope: true,
    enabled: scope?.isCurrent() === true,
  });
  const tokens =
    usage.isError || !scope
      ? 'Unavailable'
      : usage.data
        ? stationTokens(usage.data)
        : 'Loading';
  return (
    <StationOverviewFacts
      mode={
        error
          ? 'Unavailable'
          : config
            ? approvalModeLabel(
                config.defaultApprovalMode ?? 'connection-default',
              )
            : 'Loading'
      }
      devices={
        deviceQuery.isError
          ? 'Unavailable'
          : (devices?.filter(({ kind }) => kind === 'device').length ??
            'Loading')
      }
      tokens={tokens}
    />
  );
}

function StationOverviewFacts({
  mode,
  devices,
  tokens,
}: {
  mode: string;
  devices: ReactNode;
  tokens: ReactNode;
}) {
  return (
    <dl className="settings-overview__station-facts">
      <div>
        <dt>Default mode</dt>
        <dd>{mode}</dd>
      </div>
      <div>
        <dt>Devices with access</dt>
        <dd>{devices}</dd>
      </div>
      <div>
        <dt>Tokens, 7 days</dt>
        <dd>{tokens}</dd>
      </div>
    </dl>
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
        const { requestScope } = authority;
        const { apiBase } = requestScope;
        const options = {
          requestScope,
          signal,
          timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
        };
        const result = await getAuthorityObservation(apiBase, options);
        if (result.environmentId !== connection.environmentId)
          throw new Error('A different Station answered.');
        const [config, devices, usage] = await Promise.allSettled([
          getJson(`${apiBase}/config/app`, options).then(async (response) => {
            if (!response.ok)
              throw new Error('Could not read Station settings.');
            const body = await response.json();
            if (!body.success || !body.data)
              throw new Error('Station settings unavailable.');
            const mode = body.data.defaultApprovalMode;
            return approvalModeLabel(
              isApprovalMode(mode) ? mode : 'connection-default',
            );
          }),
          fetchPairedDevices(apiBase, options),
          fetchUsageRollup(stationTokenWindow, options),
        ]);
        return {
          access: settingsStationAccess(result),
          mode: config.status === 'fulfilled' ? config.value : 'Unavailable',
          devices:
            devices.status === 'fulfilled'
              ? devices.value.filter(
                  ({ revokedAt, kind }) =>
                    revokedAt === null && kind === 'device',
                ).length
              : 'Unavailable',
          tokens:
            usage.status === 'fulfilled'
              ? stationTokens(usage.value)
              : 'Unavailable',
        };
      } finally {
        authority.release();
      }
    },
  });
  const facts = canObserve ? observation.data : undefined;
  const access = facts?.access;
  const unread =
    canObserve && observation.isFetching ? 'Loading' : 'Unavailable';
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
      >
        <StationOverviewFacts
          mode={facts?.mode ?? unread}
          devices={facts?.devices ?? unread}
          tokens={facts?.tokens ?? unread}
        />
      </PageRow>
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
  const account = useAccountPreferences();
  const device = useDeviceSettings();
  const regionModel = useRegionModelOptional();
  const dockPosition = regionModel
    ? chatRegion(regionModel.regions)
    : device.dockSlotPlacement;
  const resolvedTheme = useSyncExternalStore(subscribeSystemThemeMode, () =>
    resolveThemeMode(device.theme),
  );
  const accountValues = {
    Account:
      account.status === 'account'
        ? 'Signed in'
        : account.status === 'device'
          ? 'On this device'
          : account.status === 'loading'
            ? 'Loading'
            : 'Unavailable',
    Theme:
      device.theme === 'system'
        ? `System, ${resolvedTheme} now`
        : resolvedTheme === 'dark'
          ? 'Dark'
          : 'Light',
    'Chat and voice': `${device.modelPickerPreferences?.favorites?.length ?? 0} favorites`,
  };
  const deviceValues = {
    'Show estimates': device.showEstimatedCosts ? 'On' : 'Off',
    Notifications: device.featureSettings?.pushNotificationsEnabled
      ? 'Push on'
      : 'Push off',
    'Keyboard shortcuts': Object.keys(device.shortcutOverrides ?? {}).length
      ? 'Customized'
      : 'Defaults',
    'Chat layout': {
      bottom: 'Dock at the bottom',
      left: 'Dock on the left',
      right: 'Dock on the right',
    }[dockPosition ?? device.dockSlotPlacement],
    Sounds: Object.values(
      device.featureSettings?.notificationSounds ?? {},
    ).some((sound) => sound !== 'none')
      ? 'On'
      : 'Off',
    'Voice input': device.sttProvider ? 'Push to talk' : 'Off',
  };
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
          title={WORK_STATUS_WORDS.needsYou}
          ariaLabel={WORK_STATUS_WORDS.needsYou}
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
          <AreaCards scope="account" values={accountValues} />
        </PageGroup>
        <PageGroup label="This device">
          <AreaCards scope="device" values={deviceValues} />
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
            >
              <ActiveStationFacts />
            </PageRow>
          ) : !connections.length ? (
            <Empty label="Connect your first Station" />
          ) : null}
          {connections
            .filter(({ id }) => id !== activeConnection?.id)
            .map((connection) => (
              <SavedStationRow key={connection.id} connection={connection} />
            ))}
        </PageGroupList>
        <p>
          What you can change on a Station depends on your access. Members see
          its settings but can't change them.
        </p>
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
        {activeConnection && <CustomizeSummary />}
        <PageRow
          title="Feature previews"
          to={hrefForSection('feature-previews')}
        />
        <PageRow title="Help and about" to={hrefForSection('about')} />
      </PageGroupList>
    </div>
  );
}

function CustomizeSummary() {
  const { data: agents, catalogState } = useAgentsQuery();
  const { data: providers } = useModelConnectionsQuery();
  const { data: tools } = useIntegrationsQuery();
  const counts = [
    agents &&
      catalogState !== 'reconciling' &&
      `${plural(agents.filter((agent) => agentRunnability(agent).runnable).length, 'agent')} ready`,
    providers && plural(providers.length, 'provider'),
    tools && plural(tools.length, 'tool server'),
  ];
  return (
    <PageRow
      title="Agents, engines, tools and knowledge live in Customize"
      description={["For the Station you're on", ...counts]
        .filter(Boolean)
        .join(' · ')}
      control={<InlineLink to="/customize">Open Customize</InlineLink>}
    />
  );
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
