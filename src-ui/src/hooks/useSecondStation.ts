import { usePeerCredentialsQuery } from '@kontourai/station-sdk';
import { useStationConnectionsOptional } from '../connections/StationConnectionsContext';
import { STATION_FLEET_PREVIEW } from '../views/station/station-sections';
import { useSurfaceVisibilityFlags } from './useSurfaceVisibilityFlags';

/**
 * Whether a second Station exists: this app has saved another one, or this
 * Station is paired with another (a peer credential). Peers are read only
 * when `ask` is true and no second Station is saved. With one Station, fleet
 * entries stay out of the way (owner decision, 2026-12-23).
 */
export function useSecondStation(
  options: { savedStations?: number; ask?: boolean } = {},
): boolean {
  const context = useStationConnectionsOptional()?.savedStationCount ?? 0;
  const saved = options.savedStations ?? context;
  const peers = usePeerCredentialsQuery({
    enabled: (options.ask ?? true) && saved <= 1,
  });
  return saved > 1 || (peers.data?.length ?? 0) > 0;
}

/**
 * Manage fleet, the Fleet page and Project → Task connections: shown once a
 * second Station exists, and never while the host lists the Station Fleet
 * preview as off (an older host). The routes stay.
 */
export function useFleetVisible(savedStations?: number): boolean {
  const served = useSurfaceVisibilityFlags().has(STATION_FLEET_PREVIEW);
  const second = useSecondStation({
    ask: served,
    ...(savedStations !== undefined ? { savedStations } : {}),
  });
  return served && second;
}

/**
 * The same rule where the caller already lists every Station it can run on
 * (this one and the paired ones), so nothing more is read.
 */
export function useFleetVisibleAmong(stationCount: number): boolean {
  const served = useSurfaceVisibilityFlags().has(STATION_FLEET_PREVIEW);
  return served && stationCount > 1;
}
