import type { PeerCredentialSummary } from '@kontourai/station-sdk';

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
  unknown: { label: 'Unconfirmed', tone: 'neutral' },
} as const;
export type StationHealth = keyof typeof stationHealthBadges;

export function peerHealth(
  readiness: PeerCredentialSummary['readiness'],
): StationHealth {
  if (readiness?.reason === 'identity-mismatch') return 'mismatch';
  switch (readiness?.status) {
    case 'online':
      return 'reachable';
    case 'recovering':
      return 'recovering';
    case 'unreachable':
      return 'unreachable';
    default:
      return 'unknown';
  }
}
