import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  type PeerStationReadiness,
  stationReadinessReason,
} from '@kontourai/station-contracts/environment-security';
import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import {
  usePeerCredentialsQuery,
  useSshEnvironmentsQuery,
} from '@kontourai/station-sdk';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  peerPlacementRefusals,
  sshPlacementRefusals,
} from '../utils/executionPlacement';
import {
  peerStationLabel,
  selectablePeerStations,
} from '../utils/peerEnvironmentOptions';
import { useDevicePresentation } from './useDevicePresentation';

export type ExecutionStation = {
  id: string;
  name: string;
  kind: 'current' | 'ssh' | 'paired';
  readiness?: PeerStationReadiness;
  /**
   * Set when the Station is listed but cannot take work right now (a paired
   * Station that is not `online`). The picker shows it greyed with this
   * reason instead of hiding it.
   */
  unavailableReason?: string;
  sshDisconnected?: boolean;
};

/**
 * The Stations this caller may choose to run work on, as the server reports
 * them. Each list joins only when its read SUCCEEDS for this caller: a
 * scoped Device whose `GET /api/environments/peers` is refused
 * (`access:manage`) never sees a paired choice. A listed Station is offered
 * only when the task launcher would accept it (`executionPlacement.ts`, the
 * rules both read): no unverified SSH environment, no SSH environment while a
 * Project is selected, no paired Station whose credential cannot operate.
 *
 * Another Station runs the work as a task, which needs
 * `orchestration:operate` here, so a caller whose authority observation
 * reports a grant without it is offered This Station only. Any failed read
 * of the observation (an older Station without it, a refusal, a server error,
 * an unreadable body, or a stale authority) hides nothing: starting the task
 * still needs `orchestration:operate`, so the launcher and the server refuse
 * what is not allowed.
 * `settled` is false until every read has answered, so nothing is offered
 * before it is known.
 *
 * A Station that is offered but not ready to take work right now (a paired
 * Station whose handshake is not `online`) stays listed with
 * `unavailableReason`, so the picker can grey it out and say why. An SSH
 * Station whose last connection failed stays choosable with a notice,
 * because choosing it reconnects.
 *
 * A paired Station whose id is also a saved SSH profile is that SSH profile:
 * the server resolves a saved id to its SSH profile first and the launcher
 * selects it the same way, so it is listed (or refused) once, as SSH.
 */
/**
 * How often an open Station list re-reads the peer list. The server answers
 * from its readiness store and refreshes it in the background on each read,
 * so this cadence is what keeps an open list current.
 */
export const STATION_READINESS_WATCH_MS = 5_000;

export function useExecutionStations({
  projectSelected = false,
  watchReadiness = false,
}: {
  projectSelected?: boolean;
  /** The list is open: read fresh on open and keep readiness current. */
  watchReadiness?: boolean;
} = {}) {
  const scope = useHostRequestAuthorityScope();
  const device = useDevicePresentation();
  const enabled = Boolean(scope?.isCurrent());
  const environments = useSshEnvironmentsQuery({ enabled });
  const peers = usePeerCredentialsQuery({
    enabled,
    requestScope: scope ?? undefined,
    ...(watchReadiness
      ? {
          refetchOnMount: 'always' as const,
          refetchInterval: STATION_READINESS_WATCH_MS,
        }
      : {}),
  });
  const authority = useQuery({
    queryKey: [
      'execution-station-authority',
      scope?.apiBase,
      scope?.authorityKey,
    ],
    enabled,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) => {
      if (!scope?.isCurrent())
        throw new Error('Reconnect to this Station before choosing one.');
      return getAuthorityObservation(scope.apiBase, {
        requestScope: scope,
        signal,
      });
    },
  });
  const grant = authority.data?.grant;
  const canStartTasks = authority.isError
    ? true
    : grant?.kind === 'operator' ||
      (grant?.kind === 'device' &&
        grant.grantedScopes.includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE));
  const saved = environments.isSuccess ? (environments.data ?? []) : [];
  const paired = peers.isSuccess
    ? selectablePeerStations(peers.data, saved)
    : [];
  const listed: Array<ExecutionStation & { offered: boolean }> = [
    {
      id: 'current',
      name: device?.hostName ?? 'This Station',
      kind: 'current',
      offered: true,
    },
    ...saved.flatMap((entry) =>
      entry.profile.environmentId
        ? [
            {
              id: entry.profile.environmentId,
              name: entry.profile.name,
              kind: 'ssh' as const,
              sshDisconnected: entry.state.phase === 'error',
              offered:
                canStartTasks &&
                sshPlacementRefusals(entry.profile, projectSelected).length ===
                  0,
            },
          ]
        : [],
    ),
    ...paired.map((entry) => ({
      id: entry.environmentId,
      name: peerStationLabel(entry),
      kind: 'paired' as const,
      readiness: entry.readiness,
      // An older host reports no readiness: unknown is not unavailable.
      unavailableReason: entry.readiness
        ? stationReadinessReason(entry.readiness)
        : undefined,
      offered: canStartTasks && peerPlacementRefusals(entry).length === 0,
    })),
  ];
  const stations: ExecutionStation[] = listed
    .filter((station) => station.offered)
    .map(({ offered: _offered, ...station }) => station);
  return {
    enabled,
    stations,
    /** A listed Station's name, offered or not (a remembered choice). */
    nameFor: (id: string) => listed.find((station) => station.id === id)?.name,
    settled:
      enabled &&
      (environments.isSuccess || environments.isError) &&
      (peers.isSuccess || peers.isError) &&
      (authority.isSuccess || authority.isError),
    peers,
    stationsUnavailable: environments.isError || peers.isError,
    retryStations: () =>
      Promise.all([
        environments.refetch(),
        peers.refetch(),
        authority.refetch(),
      ]),
  };
}

/**
 * Where a start runs before anything is chosen: an explicit choice wins,
 * else the Project's saved default environment, else This Station.
 */
export function effectiveExecutionStationId(
  environmentId: string | undefined,
  projectDefault: EnvironmentRef | undefined,
): string {
  if (environmentId) return environmentId;
  return projectDefault?.kind === 'saved' ? projectDefault.id : 'current';
}
