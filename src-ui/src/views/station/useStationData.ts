import { useConnections } from '@kontourai/station-connect';
import type { PairedDevice } from '@kontourai/station-contracts';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import {
  useAttentionQuery,
  usePairedDevicesQuery,
  usePeerCredentialsQuery,
  useStationPeopleQuery,
} from '@kontourai/station-sdk';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';

/** Devices that still have access, newest use first; revoked records are not access. */
function devicesWithAccess(devices: readonly PairedDevice[]): PairedDevice[] {
  return devices
    .filter((device) => device.revokedAt === null)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
}

/** Pending requests from devices asking for access, from the attention projection. */
export function usePendingDeviceRequests(): DevicePairingAttentionItem[] {
  const { apiBase } = useApiBase();
  const { data } = useAttentionQuery(apiBase);
  return (data?.items ?? []).filter(
    (item): item is DevicePairingAttentionItem =>
      item.kind === 'device-pairing',
  );
}

/**
 * What the Station page's left list and overview count. A section whose read
 * the Station refuses this device (a visitor cannot list devices or people)
 * has no count rather than a zero that claims there is nothing.
 */
export function useStationCounts() {
  const { observation } = useAuthorityPersistence();
  const isOperator = observation?.grant.kind === 'operator';
  const devices = usePairedDevicesQuery();
  const people = useStationPeopleQuery();
  const peers = usePeerCredentialsQuery({ enabled: isOperator });
  const { connections } = useConnections();
  const pending = usePendingDeviceRequests();
  return {
    devices: devices.data ? devicesWithAccess(devices.data).length : null,
    // Only the requests this viewer can decide: the Station withholds the
    // rest, and the page lists none of them.
    pending: pending.filter((request) => request.viewerCanDecide).length,
    people: people.data ? people.data.length : null,
    otherStations: isOperator && peers.data ? peers.data.length : null,
    saved: connections.length,
  };
}

export function useDevicesWithAccess() {
  const query = usePairedDevicesQuery();
  return {
    query,
    devices: query.data ? devicesWithAccess(query.data) : undefined,
  };
}
