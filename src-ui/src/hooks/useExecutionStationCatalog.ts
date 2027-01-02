import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  type PeerStationReadiness,
} from '@kontourai/station-contracts/environment-security';
import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import {
  usePeerCredentialsQuery,
  useSshEnvironmentsQuery,
} from '@kontourai/station-sdk';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { computerName } from '../utils/computerName';
import {
  executionRoutes,
  peerPlacementRefusals,
  peerStationLabel,
  sshPlacementRefusals,
} from '../utils/executionPlacement';
import { useDevicePresentation } from './useDevicePresentation';
import { useIsStationMember } from './useStationPolicyReadOnly';

export type ExecutionStation = {
  id: string;
  name: string;
  kind: 'current' | 'ssh' | 'paired';
  readiness?: PeerStationReadiness;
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
 * Station whose handshake is not `online`) stays listed with its readiness,
 * so the picker can grey it out and say why. An SSH
 * Station without an active tunnel stays choosable after verification.
 * Resolving work on it reconnects automatically.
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
  const member = useIsStationMember();
  const enabled = !member && Boolean(scope?.isCurrent());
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
  const canStartTasks =
    authority.isError ||
    grant?.kind === 'operator' ||
    grant?.grantedScopes.includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE);
  const saved =
    enabled && environments.isSuccess ? (environments.data ?? []) : [];
  const { ambiguous, peerStations } = executionRoutes(
    saved,
    enabled && peers.isSuccess && environments.isSuccess
      ? peers.data
      : undefined,
  );
  const currentName = computerName(device) ?? 'This Station';
  const stations: ExecutionStation[] = [
    { id: 'current', name: currentName, kind: 'current' },
  ];
  const names = new Map([['current', currentName]]);
  for (const { profile, state } of saved) {
    const { environmentId: id, name } = profile;
    if (!id || ambiguous.has(id)) continue;
    names.set(id, name);
    if (canStartTasks && !sshPlacementRefusals(profile, projectSelected).length)
      stations.push({
        id,
        name,
        kind: 'ssh',
        sshDisconnected:
          state.phase === 'error' ||
          state.phase === 'disconnected' ||
          state.phase === 'idle',
      });
  }
  for (const peer of peerStations) {
    const id = peer.environmentId;
    const name = peerStationLabel(peer);
    names.set(id, name);
    if (canStartTasks && !peerPlacementRefusals(peer).length)
      stations.push({ id, name, kind: 'paired', readiness: peer.readiness });
  }
  return {
    enabled,
    stations,
    /** A listed Station's name, offered or not (a remembered choice). */
    nameFor: (id: string) => names.get(id),
    settled:
      enabled &&
      (environments.isSuccess || environments.isError) &&
      (peers.isSuccess || peers.isError) &&
      (authority.isSuccess || authority.isError),
    peers,
    stationsUnavailable: enabled && (environments.isError || peers.isError),
    retryStations: () =>
      enabled
        ? Promise.all([
            environments.refetch(),
            peers.refetch(),
            authority.refetch(),
          ])
        : Promise.resolve([]),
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
