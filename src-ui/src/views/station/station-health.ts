import { stationReadinessReason } from '@kontourai/station-contracts/environment-security';
import type { PeerCredentialSummary } from '@kontourai/station-sdk';
import { STATION_READINESS_WATCH_MS } from '../../hooks/useExecutionStationCatalog';

// The paired route reports a public handshake, while the local client and
// SSH report a live connection. Neither observation grants task access.
export const stationHealthBadges = {
  connected: { label: 'Connected', tone: 'positive' },
  reconnecting: { label: 'Reconnecting', tone: 'caution' },
  reachable: { label: 'Online', tone: 'positive' },
  recovering: { label: 'Recovering', tone: 'caution' },
  unreachable: { label: 'Unreachable', tone: 'negative' },
  offline: { label: 'Offline', tone: 'negative' },
  mismatch: { label: 'Identity changed', tone: 'negative' },
  unchecked: { label: 'Not checked', tone: 'neutral' },
  unknown: { label: 'Unconfirmed', tone: 'neutral' },
} as const;
export type StationHealth = keyof typeof stationHealthBadges;

export function peerHealth(
  readiness: PeerCredentialSummary['readiness'],
  now: number,
  updatedAt: number,
): StationHealth {
  if (readiness?.reason === 'identity-mismatch') return 'mismatch';
  // Use the client's last successful list read, independent of server clock
  // skew. A delayed refresh must not advertise old successes as live.
  if (!readiness) return 'unchecked';
  switch (readiness.status) {
    case 'online':
      return now - updatedAt <= 2 * STATION_READINESS_WATCH_MS
        ? 'reachable'
        : 'unchecked';
    case 'recovering':
      return 'recovering';
    case 'unreachable':
      return 'unreachable';
    default:
      return 'unknown';
  }
}

/** Older peers without handshake support are still selectable. */
export function peerRefusal(readiness: PeerCredentialSummary['readiness']) {
  return readiness && stationReadinessReason(readiness);
}
