import {
  CONNECTION_ROUTE_LABELS,
  connectionRouteKind,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import {
  PAIRING_SCOPE_INFERENCE_INVOKE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
} from '@kontourai/station-contracts/environment-security';
import type { FleetContributionManifest } from '@kontourai/station-contracts/fleet-contribution';
import type { MobileDeviceSummary } from '@kontourai/station-contracts/mobile-device';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { BrowserSessionView } from '@kontourai/station-contracts/workspace-browser-pane';
import {
  authenticatedFetch,
  readEnvelopeOrThrow,
  type SshEnvironmentView,
  StationHttpError,
  type SystemStatus,
  useContributedModelManifestQuery,
  useOrchestrationSessionsQuery,
  usePeerCredentialsQuery,
  useRemoteSessionsQuery,
  useRunsQuery,
  useSshEnvironmentsQuery,
  useSystemStatusForApiBaseQuery,
  useTasksQuery,
  useWorkloadBudgetsQuery,
} from '@kontourai/station-sdk';
import { useMobileDeviceInventoryQuery } from '@kontourai/station-sdk/mobile-devices-query';
import { useResourcePostureForApiBaseQuery } from '@kontourai/station-sdk/resource-posture';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { StatusSummary } from '../../components/StatusSummary';
import { ErrorState } from '../../components/state';
import { Tag } from '../../components/Tag';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useOpenDeviceInRegion } from '../../contexts/useOpenDeviceInRegion';
import { useOpenBrowserSessionInRegion } from '../../contexts/useOpenInRegion';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { STATION_READINESS_WATCH_MS } from '../../hooks/useExecutionStationCatalog';
import {
  checkServerHealth,
  probeServerConnection,
} from '../../lib/serverHealth';
import { peerStationLabel } from '../../utils/peerEnvironmentOptions';

const NOT_REPORTED = 'Not reported';
const TELEMETRY_POLL_MS = 15_000;
const FRESH_FOR_MS = 3 * TELEMETRY_POLL_MS;
const TELEMETRY = {
  retry: false,
  refetchOnMount: 'always',
  refetchInterval: TELEMETRY_POLL_MS,
} as const;

const healthBadges = {
  connected: { label: 'Connected', tone: 'positive' },
  reconnecting: { label: 'Reconnecting', tone: 'caution' },
  offline: { label: 'Offline', tone: 'negative' },
  unknown: { label: 'Unconfirmed', tone: 'neutral' },
} as const;
type Health = keyof typeof healthBadges;

const engines = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'station', label: 'Station' },
] as const;

function engineReadiness(
  status: SystemStatus | undefined,
  id: (typeof engines)[number]['id'],
) {
  if (id === 'station') {
    const ready = status?.providers?.configuredChatReady;
    return ready === undefined ? NOT_REPORTED : ready ? 'Ready' : 'Needs setup';
  }
  const reported = status?.externalEngines?.filter(
    (engine) => engine.engineId === id,
  );
  if (reported?.some((engine) => engine.ready)) return 'Ready';
  if (reported?.some((engine) => engine.reason === 'sign_in_required'))
    return 'Sign-in required';
  if (
    reported?.length &&
    reported.every((engine) => engine.reason !== 'cannot_verify')
  )
    return 'Not ready';
  return NOT_REPORTED;
}

function contributionLabel(manifest: FleetContributionManifest | undefined) {
  switch (manifest?.participation) {
    case 'contributing':
      return 'Contributing';
    case 'disabled':
      return 'Off';
    case 'nothing-contributed':
      return 'No connections selected';
    case 'contributed-unavailable':
      return 'Unavailable';
    default:
      return NOT_REPORTED;
  }
}

function sshHealth({ state }: SshEnvironmentView): Health {
  switch (state.phase) {
    case 'connected':
      return 'connected';
    case 'starting':
    case 'verifying':
    case 'launching':
      return 'reconnecting';
    default:
      return 'offline';
  }
}

function fresh<T>(query: {
  isSuccess: boolean;
  data: T | undefined;
  dataUpdatedAt: number;
}): T | undefined {
  return query.isSuccess && Date.now() - query.dataUpdatedAt <= FRESH_FOR_MS
    ? query.data
    : undefined;
}

function percent(value: number | undefined): number | undefined {
  return value !== undefined &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
    ? Math.round(value)
    : undefined;
}

function activeSessions(
  sessions: readonly OrchestrationSessionSummary[] | undefined,
) {
  if (!sessions) return undefined;
  const onHost = sessions.filter(
    ({ delegation }) =>
      delegation?.environmentKind !== 'peer' &&
      delegation?.environmentKind !== 'ssh',
  );
  // Some older peers return process state without the turn observation.
  if (
    onHost.some(
      (session) =>
        session.hasActiveTurn === undefined && session.status === 'running',
    )
  )
    return undefined;
  return onHost.filter((session) => session.hasActiveTurn === true).length;
}

function Load({ label, value }: { label: string; value?: number }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {value === undefined ? (
          NOT_REPORTED
        ) : (
          <div className="station-fleet__load">
            <meter min={0} max={100} value={value} aria-label={label} />
            <span>{value}%</span>
          </div>
        )}
      </dd>
    </div>
  );
}

interface FleetCardProps {
  name: string;
  current?: boolean;
  health: Health;
  transport: string;
  trust?: string;
  platform?: string;
  cpu?: number;
  memory?: number;
  sessions?: number;
  tasks?: number;
  scheduledRuns?: number;
  browser?: ReactNode;
  devices?: ReactNode;
  system?: SystemStatus;
  contribution?: string;
  invokeGranted?: boolean;
}

function FleetCard({
  name,
  current,
  health,
  transport,
  trust,
  platform,
  cpu,
  memory,
  sessions,
  tasks,
  scheduledRuns,
  browser,
  devices,
  system,
  contribution,
  invokeGranted,
}: FleetCardProps) {
  const title = useId();
  const enginesHeading = useId();
  return (
    <article
      className="station-fleet__card content-stack"
      aria-labelledby={title}
    >
      <StatusSummary
        title={name}
        headingId={title}
        badge={healthBadges[health]}
      />
      <div className="station-fleet__identity">
        {current && <span>This Station</span>}
        <span>{transport}</span>
        {trust && <Tag>{trust}</Tag>}
      </div>
      <dl className="station-fleet__facts">
        <div>
          <dt>Operating system</dt>
          <dd>{platform ?? NOT_REPORTED}</dd>
        </div>
        <Load label="CPU" value={cpu} />
        <Load label="Memory" value={memory} />
        <div>
          <dt>Active sessions</dt>
          <dd>
            {sessions === undefined ? (
              NOT_REPORTED
            ) : (
              <InlineLink
                to="/"
                label={`${sessions} active ${sessions === 1 ? 'session' : 'sessions'}. Open Work`}
              >
                {sessions}
              </InlineLink>
            )}
          </dd>
        </div>
        <div>
          <dt>Tasks in progress</dt>
          <dd>
            {tasks === undefined ? (
              NOT_REPORTED
            ) : (
              <InlineLink
                to="/"
                label={`${tasks} Tasks in progress. Open Work`}
              >
                {tasks}
              </InlineLink>
            )}
          </dd>
        </div>
        <div>
          <dt>Scheduled runs</dt>
          <dd>
            {scheduledRuns === undefined ? (
              NOT_REPORTED
            ) : (
              <InlineLink
                to="/automations"
                label={`${scheduledRuns} running scheduled automations. Open Automations`}
              >
                {scheduledRuns}
              </InlineLink>
            )}
          </dd>
        </div>
        <div>
          <dt>Live browser sessions</dt>
          <dd>{browser ?? NOT_REPORTED}</dd>
        </div>
        <div>
          <dt>Booted mobile devices</dt>
          <dd>{devices ?? NOT_REPORTED}</dd>
        </div>
        <div>
          <dt>Fleet inference</dt>
          <dd>
            {contribution ?? NOT_REPORTED}
            {invokeGranted && <small>Invoke access granted</small>}
          </dd>
        </div>
      </dl>
      <div className="station-fleet__engine-section">
        <h4 id={enginesHeading}>Engines</h4>
        <dl className="station-fleet__engines" aria-labelledby={enginesHeading}>
          {engines.map(({ id, label }) => (
            <div key={id}>
              <dt>{label}</dt>
              <dd>{engineReadiness(system, id)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </article>
  );
}

function LiveBrowsers({ sessions }: { sessions: BrowserSessionView[] }) {
  const openBrowser = useOpenBrowserSessionInRegion();
  const [failed, setFailed] = useState(false);
  if (!sessions.length) return 'None live';
  return (
    <>
      {sessions.length} live
      <ul>
        {sessions.map((session) => (
          <li key={session.browserSessionId}>
            {openBrowser && session.surfaceId ? (
              <Button
                variant="ghost"
                tone="link"
                onClick={() => {
                  const outcome = openBrowser(session);
                  setFailed(!outcome.ok);
                }}
              >
                {session.title || 'Open browser session'}
              </Button>
            ) : (
              <InlineLink
                to={`/projects/${encodeURIComponent(session.projectSlug)}`}
              >
                {session.title || 'Open Project'}
              </InlineLink>
            )}
          </li>
        ))}
      </ul>
      <span role="status">
        {failed ? 'Browser session could not be opened.' : ''}
      </span>
    </>
  );
}

function BootedDevices({
  devices,
  scope,
}: {
  devices: MobileDeviceSummary[];
  scope: { apiBase: string; authorityKey: string };
}) {
  const openDevice = useOpenDeviceInRegion();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <ul>
        {devices.map(({ hostId, platform, deviceId, name }) => (
          <li key={`${platform}:${deviceId}`}>
            {openDevice ? (
              <Button
                variant="ghost"
                tone="link"
                onClick={() => {
                  setFailed(
                    !openDevice(scope, { hostId, platform, deviceId }).ok,
                  );
                }}
              >
                {name}
              </Button>
            ) : (
              name
            )}
          </li>
        ))}
      </ul>
      <span role="status">
        {failed ? 'Mobile device could not be opened.' : ''}
      </span>
    </>
  );
}

function ThisStationCard({ health }: { health: Health }) {
  const { apiBase } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  const { activeConnection } = useConnections();
  const { observation } = useAuthorityPersistence();
  const name = useThisStationName();
  const online = health === 'connected' && Boolean(scope?.isCurrent());
  const status = useSystemStatusForApiBaseQuery(apiBase, TELEMETRY_POLL_MS, {
    enabled: online,
  });
  const posture = useResourcePostureForApiBaseQuery(apiBase, {
    ...TELEMETRY,
    enabled: online,
  });
  const workloads = useWorkloadBudgetsQuery(apiBase, {
    enabled: online,
    retry: false,
  });
  const sessions = useOrchestrationSessionsQuery(
    { ...TELEMETRY, enabled: online },
    scope ?? null,
  );
  const tasks = useTasksQuery(undefined, {
    ...TELEMETRY,
    enabled: online,
    requestScope: scope ?? undefined,
  });
  const runs = useRunsQuery({ ...TELEMETRY, enabled: online });
  const inference = useContributedModelManifestQuery({
    ...TELEMETRY,
    enabled: online,
  });
  const mobile = useMobileDeviceInventoryQuery(
    scope ?? { apiBase, authorityKey: '' },
    { ...TELEMETRY, enabled: online },
  );
  const browser = useQuery({
    queryKey: [
      'station-fleet',
      'browser-sessions',
      apiBase,
      scope?.authorityKey,
    ],
    enabled: online && observation?.grant.kind === 'operator',
    ...TELEMETRY,
    queryFn: async ({ signal }) => {
      const response = await authenticatedFetch(
        `${apiBase}/api/browser/sessions`,
        {
          signal,
          requestScope: scope ?? undefined,
        },
      );
      const sessions =
        await readEnvelopeOrThrow<BrowserSessionView[]>(response);
      if (!Array.isArray(sessions))
        throw new Error('Browser sessions were not reported');
      return sessions.filter(
        (session) =>
          session.state === 'live' &&
          (session.hostId === undefined || session.hostId === 'local'),
      );
    },
  });
  const postureReading = online ? fresh(posture) : undefined;
  const resources =
    (postureReading?.ageMs ?? 0) <= FRESH_FOR_MS ? postureReading : undefined;
  const memory = resources?.resources?.memory;
  const cpu =
    resources?.kind !== 'unavailable'
      ? percent(resources?.busyPercent)
      : undefined;
  const inventory = online ? fresh(mobile) : undefined;
  const booted = inventory?.devices.filter((device) => device.booted);
  const browserSessions = online ? fresh(browser) : undefined;
  const taskList = online ? fresh(tasks) : undefined;
  const runList = online ? fresh(runs) : undefined;
  const endpoint =
    activeConnection?.endpoints.find(
      (candidate) => candidate.id === activeConnection.selectedEndpointId,
    ) ?? activeConnection?.endpoints[0];
  const transport =
    activeConnection?.brokerRoute || activeConnection?.nativeBrokerRoute
      ? 'relay'
      : activeConnection?.sshForward
        ? 'ssh'
        : connectionRouteKind(endpoint ?? { url: apiBase, kind: 'manual' });
  const grant = observation?.grant;
  const platform =
    online && workloads.isSuccess
      ? workloads.data.enforcement.platform
      : undefined;
  const platformLabel =
    platform === 'darwin'
      ? 'macOS'
      : platform === 'linux'
        ? 'Linux'
        : platform === 'win32'
          ? 'Windows'
          : platform;

  return (
    <FleetCard
      name={name ?? 'This Station'}
      current={Boolean(name && name !== 'This Station')}
      health={health}
      transport={CONNECTION_ROUTE_LABELS[transport]}
      trust={
        grant?.kind === 'operator'
          ? 'Owner'
          : grant &&
              grant.grantedScopes.length > 0 &&
              grant.grantedScopes.every(
                (scope) => scope === PAIRING_SCOPE_ORCHESTRATION_READ,
              )
            ? 'Read-only'
            : grant
              ? 'Scoped device grant'
              : undefined
      }
      platform={platformLabel}
      cpu={cpu}
      memory={
        platform && platform !== 'darwin' && memory
          ? percent(100 * (1 - memory.freeBytes / memory.totalBytes))
          : undefined
      }
      sessions={activeSessions(online ? fresh(sessions) : undefined)}
      tasks={taskList?.filter((task) => task.status === 'in_progress').length}
      scheduledRuns={
        runList?.filter(
          (run) => run.source === 'schedule' && run.status === 'running',
        ).length
      }
      browser={browserSessions && <LiveBrowsers sessions={browserSessions} />}
      devices={
        online ? (
          <>
            {inventory?.state !== 'unavailable' && booted?.length && scope ? (
              <BootedDevices devices={booted} scope={scope} />
            ) : inventory?.state === 'ready' ? (
              'None booted'
            ) : (
              NOT_REPORTED
            )}
            <Button
              variant="ghost"
              tone="link"
              disabled={mobile.isFetching}
              onClick={() => void mobile.refetch()}
            >
              Refresh mobile devices
            </Button>
          </>
        ) : undefined
      }
      system={online ? fresh(status) : undefined}
      contribution={contributionLabel(online ? fresh(inference) : undefined)}
    />
  );
}

export default function StationFleet() {
  const { observation } = useAuthorityPersistence();
  const isOperator = observation?.grant.kind === 'operator';
  const connection = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  const health =
    connection.status === 'connected'
      ? 'connected'
      : connection.status === 'connecting'
        ? 'reconnecting'
        : 'offline';
  const peers = usePeerCredentialsQuery({
    ...TELEMETRY,
    enabled: isOperator,
    refetchInterval: STATION_READINESS_WATCH_MS,
  });
  const peersForbidden =
    peers.error instanceof StationHttpError && peers.error.status === 403;
  const peerReadFailed = isOperator && peers.isError && !peersForbidden;
  const ssh = useSshEnvironmentsQuery(TELEMETRY);
  const remote = useRemoteSessionsQuery({
    ...TELEMETRY,
    enabled: health === 'connected' && isOperator,
  });
  const remoteSessions = new Map(
    fresh(remote)?.environments.map(({ environmentId, sessions }) => [
      environmentId,
      sessions,
    ]),
  );
  const sshById = new Map<string, SshEnvironmentView>();
  for (const view of ssh.isSuccess ? ssh.data : []) {
    const id = view.profile.environmentId;
    if (!id || id === observation?.environmentId) continue;
    const existing = sshById.get(id);
    if (
      !existing ||
      (existing.state.phase !== 'connected' && view.state.phase === 'connected')
    )
      sshById.set(id, view);
  }
  const peerById = new Map(
    (isOperator && peers.isSuccess ? peers.data : [])
      .filter((peer) => peer.environmentId !== observation?.environmentId)
      .map((peer) => [peer.environmentId, peer]),
  );
  const ids = new Set([...peerById.keys(), ...sshById.keys()]);
  return (
    <section className="station-section" aria-label="Execution hosts">
      {(observation?.grant.kind === 'device' ||
        (isOperator && peersForbidden)) && (
        <p>Other Stations are visible to the owner when added as peers.</p>
      )}
      {(peerReadFailed || ssh.isError) && (
        <ErrorState
          variant="compact"
          title="Some Stations could not be loaded"
          action={
            <Button
              onClick={() => {
                if (peerReadFailed) void peers.refetch();
                if (ssh.isError) void ssh.refetch();
              }}
            >
              Retry
            </Button>
          }
        />
      )}
      <div className="station-fleet__grid">
        <ThisStationCard health={health} />
        {Array.from(ids, (id) => {
          const peer = peerById.get(id);
          const tunnel = sshById.get(id);
          const scopes = peer?.scope.split(/\s+/) ?? [];
          const readiness = peer?.readiness;
          const peerHealth: Health =
            readiness?.status === 'online'
              ? 'connected'
              : readiness?.status === 'recovering'
                ? 'reconnecting'
                : readiness?.status === 'unreachable'
                  ? 'offline'
                  : 'unknown';
          const tunnelHealth = tunnel ? sshHealth(tunnel) : undefined;
          const useTunnel =
            tunnelHealth === 'connected' ||
            (tunnel && peerHealth !== 'connected');
          const hostHealth =
            health === 'connected'
              ? ((useTunnel ? tunnelHealth : peerHealth) ?? 'unknown')
              : 'unknown';
          const liveSessions =
            hostHealth === 'connected' && tunnel?.state.phase === 'connected'
              ? remoteSessions.get(tunnel.profile.id)
              : undefined;
          return (
            <FleetCard
              key={id}
              name={
                tunnel?.profile.name ?? (peer ? peerStationLabel(peer) : id)
              }
              health={hostHealth}
              transport={
                useTunnel
                  ? 'SSH'
                  : peer
                    ? CONNECTION_ROUTE_LABELS[
                        connectionRouteKind({
                          url: peer.apiBase,
                          kind: 'manual',
                        })
                      ]
                    : NOT_REPORTED
              }
              trust={
                peer &&
                (scopes.length === 1 &&
                scopes[0] === PAIRING_SCOPE_ORCHESTRATION_READ
                  ? 'Read-only'
                  : 'Scoped peer grant')
              }
              sessions={activeSessions(liveSessions)}
              invokeGranted={scopes.includes(PAIRING_SCOPE_INFERENCE_INVOKE)}
            />
          );
        })}
      </div>
    </section>
  );
}
