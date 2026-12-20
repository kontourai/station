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
import type { HostResourceSnapshot } from '@kontourai/station-contracts/system-status';
import type { BrowserSessionView } from '@kontourai/station-contracts/workspace-browser-pane';
import {
  authenticatedFetch,
  type PeerCredentialSummary,
  readEnvelopeOrThrow,
  type SshEnvironmentView,
  StationHttpError,
  type SystemStatus,
  useContributedModelManifestQuery,
  useOrchestrationSessionsQuery,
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
import { DisclosureToggle } from '../../components/DisclosureToggle';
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
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { STATION_READINESS_WATCH_MS } from '../../hooks/useExecutionStationCatalog';
import { remoteInventoryBlocked } from '../../lib/queryDefaults';
import {
  checkServerHealth,
  probeServerConnection,
} from '../../lib/serverHealth';
import { peerPlacementRefusals } from '../../utils/executionPlacement';
import { formatBytes } from '../../utils/formatBytes';
import { peerStationLabel } from '../../utils/peerEnvironmentOptions';
import { type FleetHost, FleetMap } from './FleetMap';
import { RunnerCapacityControls } from './RunnerCapacityControls';
import {
  peerTaskAccess,
  StationHostIcon,
  StationPeerSetup,
} from './StationPeerSetup';
import {
  type StationHealth as Health,
  peerHealth,
  stationHealthBadges,
} from './station-health';
import { useStationPeers } from './useStationData';

const NOT_REPORTED = 'Not reported';
const TELEMETRY_POLL_MS = 15_000;
const FRESH_FOR_MS = 3 * TELEMETRY_POLL_MS;
const TELEMETRY = {
  retry: false,
  refetchOnMount: 'always',
  refetchInterval: TELEMETRY_POLL_MS,
} as const;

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

function AvailableStorage({ storage }: Pick<FleetCardProps, 'storage'>) {
  const valid =
    storage &&
    Number.isSafeInteger(storage.totalBytes) &&
    Number.isSafeInteger(storage.availableBytes) &&
    storage.totalBytes > 0 &&
    storage.availableBytes >= 0 &&
    storage.availableBytes <= storage.totalBytes;
  return (
    <div>
      <dt>Disk space available</dt>
      <dd>
        {valid ? (
          <>
            <div className="station-fleet__load">
              <meter
                aria-label="Disk space available"
                min={0}
                max={storage.totalBytes}
                value={storage.availableBytes}
                aria-valuetext={formatBytes(storage.availableBytes)}
              />
              <span>{formatBytes(storage.availableBytes)}</span>
            </div>
            <small>
              of {formatBytes(storage.totalBytes)} on the Station drive
            </small>
          </>
        ) : (
          NOT_REPORTED
        )}
      </dd>
    </div>
  );
}

function peerGuidance(peer: PeerCredentialSummary, health: Health) {
  if (health === 'unknown' || health === 'unchecked')
    return 'Station could not confirm this connection.';
  if (peer.readiness?.reason === 'identity-mismatch')
    return 'A different Station answered. Check the address with its owner before connecting again.';
  if (health === 'offline' || health === 'unreachable')
    return 'Check that Station is running and reachable from this network.';
  if (health === 'recovering' || health === 'reconnecting')
    return 'Wait for the Station to reconnect before sending work.';
  if (health === 'connected')
    return 'Connected over SSH. The saved address has separate access settings.';
  return peerPlacementRefusals(peer).length
    ? 'This connection does not allow tasks. Ask the Station operator to review its permissions.'
    : 'Choose this Station when you delegate. It checks the Project folder and Agent before starting.';
}

interface FleetCardProps extends FleetHost {
  capacity?: ReactNode;
  local?: boolean;
  peer?: PeerCredentialSummary;
  connectionCheck?: ReactNode;
  platform?: string;
  cpu?: number;
  memory?: number;
  storage?: HostResourceSnapshot['storage'];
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
  cardId,
  capacity,
  name,
  local,
  peer,
  connectionCheck,
  health,
  transport,
  trust,
  platform,
  cpu,
  memory,
  storage,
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
  const details = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <article
      id={cardId}
      tabIndex={-1}
      className="station-fleet__card content-stack"
      aria-labelledby={title}
    >
      <StatusSummary
        title={
          <span className="station-fleet__name">
            <StationHostIcon local={local} />
            {name}
          </span>
        }
        headingId={title}
        current={
          local
            ? system?.build?.shortSha
            : health === 'reachable'
              ? peer?.readiness?.software?.version
              : undefined
        }
        checkedAt={
          health === 'connected' ? undefined : peer?.readiness?.checkedAt
        }
        badge={stationHealthBadges[health]}
      />
      <div className="station-fleet__identity">
        {local &&
          transport !== CONNECTION_ROUTE_LABELS.local &&
          name !== 'This Station' && <span>This Station ·</span>}
        <span>{transport}</span>
        {trust && <Tag>{trust}</Tag>}
      </div>
      <dl className="station-fleet__facts">
        {local && (
          <>
            <div>
              <dt>Operating system</dt>
              <dd>{platform ?? NOT_REPORTED}</dd>
            </div>
            <Load label="CPU" value={cpu} />
            <Load label="Memory" value={memory} />
            <AvailableStorage storage={storage} />
          </>
        )}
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
        {local && (
          <>
            <div>
              <dt>Tasks in progress</dt>
              <dd>
                {tasks === undefined ? (
                  NOT_REPORTED
                ) : (
                  <InlineLink
                    to="/"
                    label={`${tasks} ${tasks === 1 ? 'task' : 'tasks'} in progress. Open Work`}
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
                    label={`${scheduledRuns} scheduled ${scheduledRuns === 1 ? 'automation' : 'automations'} running. Open Automations`}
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
          </>
        )}
        <div>
          <dt>Model sharing</dt>
          <dd>
            {contribution ?? NOT_REPORTED}
            {invokeGranted && <small>Permission to use models</small>}
          </dd>
        </div>
      </dl>
      {peer && (
        <div className="station-section__setup">
          <DisclosureToggle
            expanded={expanded}
            onToggle={() => setExpanded(!expanded)}
            controls={details}
          >
            Connection details
          </DisclosureToggle>
          {expanded && (
            <div id={details}>
              <p>{peer.apiBase}</p>
              {health === 'reachable' && peer.readiness?.software && (
                <dl className="station-fleet__facts">
                  <div>
                    <dt>Project tasks</dt>
                    <dd>
                      {peer.readiness.software.portableExecutionOffers
                        ? 'Supported'
                        : NOT_REPORTED}
                    </dd>
                  </div>
                  <div>
                    <dt>Duplicate protection</dt>
                    <dd>
                      {peer.readiness.software.delegationAttemptClaims
                        ? 'Supported'
                        : NOT_REPORTED}
                    </dd>
                  </div>
                </dl>
              )}
              <p>{peerGuidance(peer, health)}</p>
              {connectionCheck}
            </div>
          )}
        </div>
      )}
      {capacity}
      {local && (
        <div className="station-fleet__engine-section">
          <h4 id={enginesHeading}>Engines</h4>
          <dl
            className="station-fleet__engines"
            aria-labelledby={enginesHeading}
          >
            {engines.map(({ id, label }) => (
              <div key={id}>
                <dt>{label}</dt>
                <dd>{engineReadiness(system, id)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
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

function ThisStationCard({ identity }: { identity: FleetHost }) {
  const { apiBase } = useApiBase();
  const scope = useHostRequestAuthorityScope();

  const { observation } = useAuthorityPersistence();

  const online = identity.health === 'connected' && Boolean(scope?.isCurrent());
  const status = useSystemStatusForApiBaseQuery(apiBase, TELEMETRY_POLL_MS, {
    enabled: online,
  });
  const posture = useResourcePostureForApiBaseQuery(apiBase, {
    requestScope: scope ?? undefined,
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
  const grant = observation?.grant;
  const readModels =
    online &&
    grant?.kind === 'device' &&
    grant.grantedScopes.includes(PAIRING_SCOPE_INFERENCE_INVOKE);
  const inference = useContributedModelManifestQuery({
    ...TELEMETRY,
    enabled: readModels,
  });
  const mobile = useMobileDeviceInventoryQuery(
    scope ?? { apiBase, authorityKey: '' },
    { ...TELEMETRY, enabled: online },
  );
  const readBrowser = online && grant?.kind === 'operator';
  const browser = useQuery({
    queryKey: [
      'station-fleet',
      'browser-sessions',
      apiBase,
      scope?.authorityKey,
    ],
    enabled: readBrowser,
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
  const browserSessions = readBrowser ? fresh(browser) : undefined;
  const taskList = online ? fresh(tasks) : undefined;
  const runList = online ? fresh(runs) : undefined;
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
      {...identity}
      capacity={
        online && scope && grant?.kind === 'device' ? (
          <RunnerCapacityControls
            key={JSON.stringify([scope.apiBase, scope.authorityKey])}
            scope={scope}
          />
        ) : null
      }
      local
      trust={
        grant?.kind === 'operator'
          ? 'Operator token'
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
      storage={grant ? resources?.resources?.storage : undefined}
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
      contribution={contributionLabel(
        readModels ? fresh(inference) : undefined,
      )}
    />
  );
}

export default function StationFleet() {
  const { observation } = useAuthorityPersistence();
  const {
    peers,
    forbidden: peersForbidden,
    canEnroll,
    canRead,
  } = useStationPeers(STATION_READINESS_WATCH_MS);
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
  const peerReadFailed = canRead && peers.isError && !peersForbidden;
  const ssh = useSshEnvironmentsQuery(TELEMETRY);
  const readRemote =
    health === 'connected' &&
    !!observation &&
    !remoteInventoryBlocked(observation);
  const remote = useRemoteSessionsQuery({
    ...TELEMETRY,
    enabled: readRemote,
  });
  const remoteSessions = new Map(
    (readRemote ? fresh(remote) : undefined)?.environments.map(
      ({ environmentId, sessions }) => [environmentId, sessions],
    ),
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
    (canRead && peers.isSuccess ? peers.data : [])
      .filter((peer) => peer.environmentId !== observation?.environmentId)
      .map((peer) => [peer.environmentId, peer]),
  );
  const ids = new Set([...peerById.keys(), ...sshById.keys()]);
  const prefix = useId();
  const { apiBase } = useApiBase();
  const { activeConnection } = useConnections();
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
  const local = {
    cardId: `${prefix}-local`,
    name: useThisStationName() ?? 'This Station',
    health,
    transport: CONNECTION_ROUTE_LABELS[transport],
  } satisfies FleetCardProps;
  const now = useCoarseNow(undefined, {
    intervalMs: STATION_READINESS_WATCH_MS,
    enabled: health === 'connected',
  });
  const hosts = Array.from(ids, (id): FleetCardProps => {
    const peer = peerById.get(id);
    const tunnel = sshById.get(id);
    // A saved loopback address can forward to another machine.
    const route = peer
      ? connectionRouteKind({ url: peer.apiBase, kind: 'manual' })
      : undefined;
    const scopes = peer?.scope.split(/\s+/) ?? [];
    const directHealth = peerHealth(peer?.readiness, now, peers.dataUpdatedAt);
    const tunnelHealth = tunnel
      ? now - ssh.dataUpdatedAt <= FRESH_FOR_MS
        ? sshHealth(tunnel)
        : 'unknown'
      : undefined;
    const useTunnel =
      tunnelHealth === 'connected' || (tunnel && directHealth !== 'reachable');
    const hostHealth: Health =
      health === 'connected'
        ? ((useTunnel ? tunnelHealth : directHealth) ?? 'unknown')
        : 'unknown';
    const liveSessions =
      hostHealth === 'connected' && tunnel?.state.phase === 'connected'
        ? remoteSessions.get(tunnel.profile.id)
        : undefined;

    return {
      cardId: `${prefix}-peer-${encodeURIComponent(id)}`,
      name: tunnel?.profile.name ?? (peer ? peerStationLabel(peer) : id),
      health: hostHealth,
      peer,
      connectionCheck: peer && !useTunnel && (
        <StationReadinessCheck peer={peer} refresh={peers.refetch} />
      ),
      transport: useTunnel
        ? 'SSH'
        : route === 'local'
          ? 'Local address'
          : route
            ? CONNECTION_ROUTE_LABELS[route]
            : NOT_REPORTED,
      trust: peer && !useTunnel ? peerTaskAccess(peer) : undefined,
      sessions: activeSessions(liveSessions),
      invokeGranted:
        !useTunnel && scopes.includes(PAIRING_SCOPE_INFERENCE_INVOKE),
    };
  });
  return (
    <section className="station-section" aria-label="Execution hosts">
      <StationPeerSetup
        canEnroll={
          canRead && peers.isSuccess && health === 'connected'
            ? canEnroll
            : undefined
        }
      />
      {(!canRead || peersForbidden) && (
        <p>This sign-in can’t list saved task connections.</p>
      )}
      {(peerReadFailed || ssh.isError) && (
        <ErrorState
          variant="compact"
          title="Couldn't load some Stations"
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
      <FleetMap local={local} hosts={hosts} now={now} />
      <div className="station-fleet__grid">
        <ThisStationCard identity={local} />
        {hosts.length > 0 && (
          <div className="station-fleet__remotes">
            {hosts.map((host) => (
              <FleetCard key={host.cardId} {...host} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function checkError(error: Error) {
  if (error instanceof StationHttpError) {
    if (error.code === 'feature_preview_disabled')
      return 'Turn on the fleet preview in settings.';
    if (error.status === 404)
      return 'Update this Station to check connections.';
    if (error.status === 409) return 'The saved connection changed.';
    if (error.status === 429) return 'Try again when the other checks finish.';
    if (error.status === 403) return 'Check your access to this Station.';
  }
  return 'Couldn’t check the connection.';
}

function StationReadinessCheck({
  peer,
  refresh,
}: {
  peer: PeerCredentialSummary;
  refresh: () => Promise<unknown>;
}) {
  const scope = useHostRequestAuthorityScope();
  const { environmentId, apiBase, updatedAt } = peer;
  const check = useQuery({
    queryKey: [
      'station-fleet',
      'check-peer',
      scope?.apiBase,
      scope?.authorityKey,
      environmentId,
      apiBase,
      updatedAt,
    ],
    enabled: false,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!scope?.isCurrent()) throw new Error('Station changed');
      const query = new URLSearchParams({
        environmentId,
        updatedAt: String(updatedAt),
      });
      const response = await authenticatedFetch(
        `${scope.apiBase}/api/environments/peers/readiness?${query}`,
        { requestScope: scope, signal },
      );
      const answer =
        await readEnvelopeOrThrow<
          Pick<
            PeerCredentialSummary,
            'environmentId' | 'apiBase' | 'updatedAt' | 'readiness'
          >
        >(response);
      if (
        answer?.environmentId !== environmentId ||
        answer.apiBase !== apiBase ||
        answer.updatedAt !== updatedAt ||
        !answer.readiness ||
        !Number.isSafeInteger(answer.readiness.checkedAt)
      ) {
        throw new Error('Invalid connection check');
      }
      return answer.readiness.checkedAt;
    },
  });
  const run = async () => {
    if (!scope?.isCurrent()) return;
    const result = await check.refetch({ cancelRefetch: false });
    // Reconcile through the shared inventory. A late check must never restore a
    // deleted destination, overwrite newer telemetry or refresh another account.
    if (
      scope.isCurrent() &&
      (result.isSuccess ||
        (result.error instanceof StationHttpError &&
          [403, 409].includes(result.error.status)))
    ) {
      await refresh();
    }
  };
  return (
    <>
      <Button
        disabled={!scope?.isCurrent()}
        pending={check.isFetching}
        pendingLabel="Checking…"
        onClick={() => void run()}
      >
        Check connection
      </Button>
      <div role="status">
        {!check.isFetching &&
          (check.isError
            ? checkError(check.error)
            : check.isSuccess && peer.readiness?.checkedAt === check.data
              ? 'Connection checked'
              : null)}
      </div>
    </>
  );
}
