import {
  CONNECTION_ROUTE_LABELS,
  connectionRouteKind,
  type SavedConnection,
} from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';

/**
 * How the Station you are using is reached, in a few words and without a
 * verb: "on this computer", "over Tailscale". The Station page says "Reached
 * {phrase}." and the header menu says "Connected · {phrase} · checked …", so
 * both read the same way from one place.
 */
export function reachPhrase(
  connection: SavedConnection | null | undefined,
): string {
  if (!connection) return '';
  const endpoint =
    connection.endpoints.find(
      (candidate) => candidate.id === connection.selectedEndpointId,
    ) ?? connection.endpoints[0];
  const kind = connectionRouteKind(
    endpoint ?? { url: connection.url, kind: 'manual' },
  );
  switch (kind) {
    case 'local':
      return currentDeviceNoun().onStationComputer;
    case 'tailscale':
    case 'tailscale-https':
      return 'over Tailscale';
    case 'lan':
      return 'on your local network';
    default: {
      try {
        return `at ${new URL(connection.url).host}`;
      } catch {
        return `over ${CONNECTION_ROUTE_LABELS[kind]}`;
      }
    }
  }
}
