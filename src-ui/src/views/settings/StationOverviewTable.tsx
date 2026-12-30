import {
  type SavedConnection,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import { isApprovalMode } from '@kontourai/station-contracts/provider';
import type { UsageRollup } from '@kontourai/station-contracts/usage-rollup';
import { fetchPairedDevices } from '@kontourai/station-sdk';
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
import { type ReactNode, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { PageGroupList } from '../../components/PageGroup';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { captureStationConnectionAuthority } from '../../connections/station-connection-authority';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfigSnapshot } from '../../contexts/ConfigContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  checkServerHealth,
  probeServerConnection,
} from '../../lib/serverHealth';
import { needsAccess } from '../../lib/stationSwitcher';
import { approvalModeLabel } from '../../utils/approvalMode';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  deviceListStatus,
  useDevicesWithAccess,
} from '../station/useStationData';
import { settingsStationAccess } from './SettingsStationAccess';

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
        <span
          className="settings-overview__token-bars"
          role="img"
          aria-label={values
            .map(([day, value]) => `${day}: ${value.toLocaleString()} tokens`)
            .join(', ')}
        >
          {values.map(([day, value]) => (
            <span
              key={day}
              title={`${day}: ${value.toLocaleString()} tokens`}
              style={{ height: `${(value / max) * 100}%` }}
            />
          ))}
        </span>
      )}
      {`${partial ? 'At least ' : ''}${sum.toLocaleString()}`}
    </>
  );
}

const STATION_COLUMNS = [
  'Station',
  'Your access',
  'Default mode',
  'Devices with access',
  'Tokens, 7 days',
  'Actions',
] as const;

function DeviceNames({ devices }: { devices: readonly PairedDevice[] }) {
  const paired = devices.filter(
    (device) =>
      device.kind === 'device' && deviceListStatus(device) === 'active',
  );
  if (!paired.length) return 'None';
  if (paired.length <= 2) return paired.map(({ name }) => name).join(', ');
  return (
    <details>
      <summary>{paired.length} devices</summary>
      <ul>
        {paired.map(({ id, name }) => (
          <li key={id}>{name}</li>
        ))}
      </ul>
    </details>
  );
}

function StationRow({
  name,
  endpoint,
  health,
  access,
  mode,
  devices,
  tokens,
  action,
  error,
}: {
  name: string;
  endpoint?: string;
  health?: ReactNode;
  access: string;
  mode: string;
  devices: ReactNode;
  tokens: ReactNode;
  action: ReactNode;
  error?: ReactNode;
}) {
  return (
    <>
      <tr>
        <th scope="row">
          <div>{name}</div>
          {endpoint && (
            <div className="settings-overview__endpoint">{endpoint}</div>
          )}
          {health}
        </th>
        {[access, mode, devices, tokens, action].map((value, index) => (
          <td key={STATION_COLUMNS[index + 1]}>
            {index < 4 && (
              <span
                className="settings-overview__cell-label"
                aria-hidden="true"
              >
                {STATION_COLUMNS[index + 1]}
              </span>
            )}
            {value}
          </td>
        ))}
      </tr>
      {error && (
        <tr>
          <td colSpan={STATION_COLUMNS.length}>{error}</td>
        </tr>
      )}
    </>
  );
}

function stationEndpoint(connection: SavedConnection): string | undefined {
  const endpoint = connection.endpoints.find(
    ({ id }) => id === connection.selectedEndpointId,
  );
  switch (endpoint?.kind) {
    case 'managed-loopback':
      return 'This device';
    case 'tailnet-https':
      return 'Tailnet';
    case 'lan-http':
    case 'lan-https':
      return 'Local network';
    case 'ssh-forward':
      return 'SSH tunnel';
    case 'broker-route':
      return 'Relay';
    default:
      try {
        return new URL(connection.url).hostname;
      } catch {
        return undefined;
      }
  }
}

function ActiveStationRow({
  connection,
  name,
  access,
  health,
}: {
  connection: SavedConnection;
  name: string;
  access: ReturnType<typeof settingsStationAccess>;
  health: ReactNode;
}) {
  const { config, error } = useConfigSnapshot();
  const { devices, query: deviceQuery } = useDevicesWithAccess();
  const scope = useHostRequestAuthorityScope();
  const usage = useUsageRollupQuery(stationTokenWindow, {
    requestScope: scope ?? undefined,
    requireRequestScope: true,
    enabled: scope?.isCurrent() === true,
  });
  return (
    <StationRow
      name={name}
      endpoint={stationEndpoint(connection)}
      health={health}
      access={
        access === 'Member'
          ? 'Member · read-only settings'
          : (access ?? 'Access unverified')
      }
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
        deviceQuery.isError ? (
          'Unavailable'
        ) : devices ? (
          <DeviceNames devices={devices} />
        ) : (
          'Loading'
        )
      }
      tokens={
        usage.isError || !scope
          ? 'Unavailable'
          : usage.data
            ? stationTokens(usage.data)
            : 'Loading'
      }
      action={
        <InlineLink
          to="/station"
          label={`Open ${name}`}
          className="button button--secondary"
        >
          Open
        </InlineLink>
      }
    />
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
          devices: devices.status === 'fulfilled' ? devices.value : undefined,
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
    <StationRow
      name={connection.name}
      endpoint={stationEndpoint(connection)}
      access={
        requiresAccess ? 'Access required' : (access ?? 'Access unverified')
      }
      health={
        observation.isFetching ? (
          <SkeletonBlock count={1} label={`Checking ${connection.name}`} />
        ) : access ? (
          <StatusChip tone="positive">Reachable</StatusChip>
        ) : null
      }
      mode={facts?.mode ?? unread}
      devices={
        facts?.devices ? <DeviceNames devices={facts.devices} /> : unread
      }
      tokens={facts?.tokens ?? unread}
      action={
        <Button
          pending={switching}
          onClick={switchStation}
          aria-label={`Open ${connection.name}`}
        >
          Open
        </Button>
      }
      error={
        switchError != null && (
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
        )
      }
    />
  );
}

export function StationOverviewTable({
  name,
  access,
}: {
  name: string;
  access: ReturnType<typeof settingsStationAccess>;
}) {
  const { activeConnection, connections } = useConnections();
  const health = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  return connections.length || activeConnection ? (
    <PageGroupList>
      <table className="settings-overview__stations">
        <thead>
          <tr>
            {STATION_COLUMNS.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {activeConnection && (
            <ActiveStationRow
              connection={activeConnection}
              name={name}
              access={access}
              health={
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
            />
          )}
          {connections
            .filter(({ id }) => id !== activeConnection?.id)
            .map((connection) => (
              <SavedStationRow key={connection.id} connection={connection} />
            ))}
        </tbody>
      </table>
    </PageGroupList>
  ) : (
    <Empty label="Connect your first Station" />
  );
}
