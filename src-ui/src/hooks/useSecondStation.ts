import { usePeerCredentialsQuery } from '@kontourai/station-sdk';
import { useStationConnectionsOptional } from '../connections/StationConnectionsContext';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { taskConnectionAccess } from './useTaskConnectionAccess';

/**
 * Whether a second Station exists: this app has saved another one, or this
 * Station is paired with another (a peer credential). Peers are read only
 * when `ask` is true, no second Station is saved and this device may list
 * them (the same check as the Fleet page). With one Station, fleet
 * entries stay out of the way (owner decision, 2026-12-23).
 */
export function useSecondStation(
  options: { savedStations?: number; ask?: boolean } = {},
): boolean {
  const context = useStationConnectionsOptional()?.savedStationCount ?? 0;
  const saved = options.savedStations ?? context;
  const { observation } = useAuthorityPersistence();
  const scope = useHostRequestAuthorityScope();
  const canRead = Boolean(
    scope?.isCurrent() && taskConnectionAccess(observation).canRead,
  );
  const peers = usePeerCredentialsQuery({
    enabled: (options.ask ?? true) && saved <= 1 && canRead,
    requestScope: scope ?? undefined,
  });
  return saved > 1 || (peers.data?.length ?? 0) > 0;
}

/**
 * Manage fleet, the Fleet page and Project → Task connections: shown once a
 * second Station exists. The routes stay.
 */
export function useFleetVisible(savedStations?: number): boolean {
  return useSecondStation({
    ask: true,
    ...(savedStations !== undefined ? { savedStations } : {}),
  });
}

/**
 * The same rule where the caller already lists every Station it can run on
 * (this one and the paired ones), so nothing more is read.
 */
export function useFleetVisibleAmong(stationCount: number): boolean {
  return stationCount > 1;
}
