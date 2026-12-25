import { useConnections } from '@kontourai/station-connect';
import type { PairedDevice } from '@kontourai/station-contracts';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import {
  type ApiRequestScope,
  StationHttpError,
  useAttentionQuery,
  usePairedDevicesQuery,
  usePeerCredentialsQuery,
  useStationPeopleQuery,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';

import {
  taskConnectionAccess,
  useTaskConnectionAccess,
} from '../../hooks/useTaskConnectionAccess';
import { CONNECTIONS_MODAL_CLOSED_EVENT } from '../../lib/connectionModalEvents';

export function useStationPeers(watchMs?: number) {
  const { observation } = useAuthorityPersistence();
  const scope = useHostRequestAuthorityScope();
  const { operator, canRead: allowed } = taskConnectionAccess(observation);
  const canRead = Boolean(scope?.isCurrent() && allowed);
  const enrollment = useTaskConnectionAccess(
    scope,
    canRead,
    observation ?? null,
  );
  const peers = usePeerCredentialsQuery({
    enabled: canRead,
    requestScope: scope ?? undefined,
    ...(watchMs && {
      refetchOnMount: 'always' as const,
      refetchInterval: watchMs,
    }),
  });
  const forbidden =
    peers.error instanceof StationHttpError && peers.error.status === 403;
  // A pending check is not a refusal. Only show guidance after an answer.
  const canEnroll =
    operator || enrollment.isSuccess ? enrollment.canEnroll : undefined;
  return { peers, forbidden, operator, canRead, canEnroll, scope };
}

/** Devices that still have access, newest use first; revoked records are not access. */
function devicesWithAccess(devices: readonly PairedDevice[]): PairedDevice[] {
  return devices
    .filter((device) => device.revokedAt === null)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
}

/**
 * A phone that was just added is listed and counted when its dialog closes,
 * not at the next interval.
 */
export function useFreshDevicesAfterDialog(): void {
  const client = useQueryClient();
  useEffect(() => {
    const read = () =>
      void client.invalidateQueries(
        { queryKey: ['paired-devices'] },
        { cancelRefetch: false },
      );
    window.addEventListener(CONNECTIONS_MODAL_CLOSED_EVENT, read);
    return () =>
      window.removeEventListener(CONNECTIONS_MODAL_CLOSED_EVENT, read);
  }, [client]);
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
  const { peers, canRead, scope } = useStationPeers();
  // The page's own list, so the count and the rows never disagree.
  const devices = usePairedDevicesQuery(scope?.apiBase, {
    requestScope: scope ?? undefined,
  });
  useFreshDevicesAfterDialog();
  const people = useStationPeopleQuery();
  const { connections } = useConnections();
  const pending = usePendingDeviceRequests();
  return {
    devices: devices.data ? devicesWithAccess(devices.data).length : null,
    // Only the requests this viewer can decide: the Station withholds the
    // rest, and the page lists none of them.
    pending: pending.filter((request) => request.viewerCanDecide).length,
    people: people.data ? people.data.length : null,
    otherStations: canRead && peers.isSuccess ? peers.data.length : null,
    saved: connections.length,
  };
}

export function useDevicesWithAccess(requestScope?: ApiRequestScope) {
  useFreshDevicesAfterDialog();
  const query = usePairedDevicesQuery(requestScope?.apiBase, { requestScope });
  return {
    query,
    devices: query.data ? devicesWithAccess(query.data) : undefined,
  };
}
