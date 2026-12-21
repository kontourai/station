/**
 * #2228 — the "Reconnect this Station" affordance for the host pairing
 * panel. The desktop's own local-service Station is the one Station whose
 * "needs review" state is never a user problem to solve: the app holds the
 * per-boot owner-secret and can self-provision. This helper is the
 * user-invoked counterpart of OnboardingGate's boot-time attempts — it is
 * deliberately NOT latched (a user who clicks Reconnect twice means it),
 * while the host-side command stays the single authority on whether a mint
 * actually happens.
 */

import { attemptLocalSelfProvision } from '@kontourai/station-connect';
import { nativeProfileRepository } from '../PlatformProfileContext';
import { isPinnedConnection } from './pinnedConnection';
import type { PinnedReconnectOutcome } from './pinnedReconnect';
import { invokeTauri } from './tauriInvoke';

/** Keep desktop reconnect and its refusal messages out of Home's initial bundle. */
export async function reconnectPinnedStationLazily(
  connectionId: string,
): Promise<PinnedReconnectOutcome> {
  const { reconnectPinnedStation } = await import('./pinnedReconnect');
  return reconnectPinnedStation(connectionId);
}

/**
 * Attempts `station_local_self_provision` for the process-selected local
 * Station. Resolves `false` when there is no local-service profile to
 * provision or the host refused (kept opaque by the connect wrapper) — the
 * panel renders its retry copy in that case. Never rejects: this promise is
 * consumed by a UI affordance whose alert state is already cleared, so a
 * best-effort store refresh failure must not escape as an unhandled
 * rejection. On success the shared saved Station store is re-read so the
 * panel's next poll carries the fresh credential the native command just
 * authorized.
 */
export async function reconnectLocalService(): Promise<boolean> {
  const profileName =
    nativeProfileRepository().pendingLocalSelfProvisionProfileName();
  if (!profileName) return false;
  const provisioned = await attemptLocalSelfProvision({
    invoke: invokeTauri,
    profileName,
  });
  if (provisioned) {
    try {
      await nativeProfileRepository().refresh();
    } catch {
      return false;
    }
  }
  return provisioned;
}

/**
 * The Reconnect affordance for the active Station. A Station reached through
 * the pinned local listener (#6019) reconnects through the shell's
 * person-initiated reconnect, which confirms any change of identity natively;
 * every other local Station keeps the self-provision path above. Never
 * rejects, for the same reason as {@link reconnectLocalService}: `false`
 * covers a refusal and a cancelled confirmation alike.
 */
export async function reconnectLocalStation(
  connection:
    | { id: string; credentialRef?: { id?: string } | null }
    | null
    | undefined,
): Promise<boolean> {
  if (!connection || !isPinnedConnection(connection))
    return reconnectLocalService();
  try {
    if ((await reconnectPinnedStationLazily(connection.id)) !== 'reconnected')
      return false;
    await nativeProfileRepository().refresh();
    return true;
  } catch {
    return false;
  }
}
