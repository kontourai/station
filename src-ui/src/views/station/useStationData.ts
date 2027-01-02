import {
  describeDeviceScope,
  useConnections,
} from '@kontourai/station-connect';
import type { PairedDevice } from '@kontourai/station-contracts';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import { parsePairingScope } from '@kontourai/station-contracts/environment-security';
import {
  StationHttpError,
  useAttentionQuery,
  usePairedDevicesQuery,
  usePeerCredentialsQuery,
  useStationPeopleQuery,
} from '@kontourai/station-sdk';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';

import {
  taskConnectionAccess,
  useTaskConnectionAccess,
} from '../../hooks/useTaskConnectionAccess';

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

export function deviceScopeLabel(scope: string) {
  if (scope === '') return 'No permissions';
  return parsePairingScope(scope)
    ? describeDeviceScope(scope)
    : 'Permission details unavailable';
}

// A sign-in under review still acts as that person until the owner answers.
export function deviceListStatus(device: PairedDevice) {
  if (device.revokedAt !== null) return 'removed';
  if (device.ownerConfirmation === 'unconfirmed') return 'waiting';
  return device.suspended ? 'suspended' : 'active';
}

function byLastUse(a: PairedDevice, b: PairedDevice) {
  return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
}

/** The management page also needs devices waiting for an owner’s answer. */
export function unrevokedDevices(devices: readonly PairedDevice[]) {
  return devices
    .filter((device) => deviceListStatus(device) !== 'removed')
    .sort(byLastUse);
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
  const { devices, hasWaitingDevices, hasSuspendedDevices } =
    useScopedDevices(scope);
  const current = scope?.isCurrent() === true;
  const people = useStationPeopleQuery(scope?.apiBase, {
    requestScope: scope,
    enabled: current,
  });
  const { connections } = useConnections();
  const pending = usePendingDeviceRequests();
  return {
    devices: devices?.length ?? null,
    hasWaitingDevices,
    hasSuspendedDevices,
    // Only the requests this viewer can decide: the Station withholds the
    // rest, and the page lists none of them.
    pending: pending.filter((request) => request.viewerCanDecide).length,
    people:
      current && !people.isError && people.data ? people.data.length : null,
    otherStations: canRead && peers.isSuccess ? peers.data.length : null,
    saved: connections.length,
  };
}

export function useDevicesWithAccess() {
  return useScopedDevices(useHostRequestAuthorityScope());
}

function useScopedDevices(
  requestScope: ReturnType<typeof useHostRequestAuthorityScope>,
) {
  const current = requestScope?.isCurrent() === true;
  const query = usePairedDevicesQuery(requestScope?.apiBase, {
    requestScope,
    requireRequestScope: true,
    enabled: current,
    keepPreviousData: false,
  });
  const inventory =
    current && !query.isError && !query.isPlaceholderData
      ? query.data
      : undefined;
  return {
    query,
    hasSuspendedDevices: inventory?.some(
      (device) => deviceListStatus(device) === 'suspended',
    ),
    hasWaitingDevices: inventory?.some(
      (device) => deviceListStatus(device) === 'waiting',
    ),
    devices: inventory
      ?.filter((device) => deviceListStatus(device) === 'active')
      .sort(byLastUse),
  };
}
