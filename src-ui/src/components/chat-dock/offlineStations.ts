import type { RemoteSessionsResult } from '@kontourai/station-sdk';

export interface StationInventory {
  /** Verified person, host and activation. Absence revokes earlier rows. */
  authority?: string;
  error: unknown;
  data?: RemoteSessionsResult;
  readAt: number;
}

interface SeenRow {
  id: string;
  title: string;
  environmentId?: string;
}

interface StationSnapshot {
  id: string;
  name: string;
  lastSeen?: number;
  offline: boolean;
  rows: Pick<SeenRow, 'id' | 'title'>[];
}

interface MapSnapshot {
  authority: string;
  filter: string;
  stations: StationSnapshot[];
}

/**
 * Never merge the query's stale data on a failed read. Retain only display
 * text already in this view, never sessions, actions or counts. A Station
 * must explicitly report a transport outage on *each* subsequent read.
 */
export function stationSnapshot(
  previous: MapSnapshot | undefined,
  inventory: StationInventory | undefined,
  filter: string,
  visible: readonly SeenRow[],
): MapSnapshot | undefined {
  if (!inventory?.authority || inventory.error || !inventory.data) return;
  const { authority, data, readAt } = inventory;
  const prior =
    previous?.authority === authority && previous.filter === filter
      ? previous.stations
      : [];
  const denied = new Set(
    data.authenticationRequired.map(({ environmentId }) => environmentId),
  );
  const live = new Set(
    data.environments.map(({ environmentId }) => environmentId),
  );
  const stations: StationSnapshot[] = [];
  for (const {
    environmentId: id,
    environmentName: name,
  } of data.environments) {
    if (denied.has(id)) continue;
    stations.push({
      id,
      name,
      offline: false,
      lastSeen: readAt,
      rows: visible
        .filter((row) => row.environmentId === id)
        .map(({ id, title }) => ({ id, title })),
    });
  }
  for (const {
    environmentId: id,
    environmentName: name,
    offline,
  } of data.unavailable) {
    if (offline !== true || denied.has(id) || live.has(id)) continue;
    const held = prior.find(
      (station) => station.id === id && station.name === name,
    );
    stations.push({
      id,
      name,
      offline: true,
      lastSeen: held?.lastSeen,
      rows: held?.rows ?? [],
    });
  }
  return { authority, filter, stations };
}
