import type { SavedConnection } from '@kontourai/station-connect';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import {
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
import { buildAuthorityNamespace } from '../lib/authorityNamespace';
import { needsAccess } from '../lib/stationSwitcher';
import { conversationCapabilitiesFromAuthority } from './station-connection';
import { captureStationConnectionAuthority } from './station-connection-authority';

export function canBrowseHistory(profile: SavedConnection): boolean {
  return Boolean(
    profile.environmentId &&
      (profile.credentialState === 'saved' ||
        profile.credentialState === 'device-session') &&
      !needsAccess(profile) &&
      !profile.brokerRoute &&
      !profile.nativeBrokerRoute,
  );
}

export type HistoryProfile = Awaited<ReturnType<typeof acquireHistoryProfile>>;

/**
 * History picks an exact saved sign-in. Two profiles can reach the same
 * environment as different people, so never resolve by environment or relay.
 */
export async function acquireHistoryProfile(
  profile: SavedConnection,
  sourceIsCurrent: () => boolean,
  signal: AbortSignal,
) {
  if (!canBrowseHistory(profile)) throw new StationRequestAuthorityError();
  const authority = await captureStationConnectionAuthority(
    profile.id,
    () => sourceIsCurrent() && !signal.aborted,
  );
  const { requestScope } = authority;
  const observe = async (signal: AbortSignal) => {
    const observation = await getAuthorityObservation(requestScope.apiBase, {
      requestScope,
      signal,
      timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
    });
    if (
      !authority.isCurrent() ||
      observation.environmentId !== profile.environmentId ||
      conversationCapabilitiesFromAuthority(observation, {
        remote: true,
        mutationAllowed: authority.mutationAllowed,
      }).historyRead.state !== 'allowed'
    )
      throw new StationRequestAuthorityError();
    return buildAuthorityNamespace(observation);
  };
  try {
    const namespace = await observe(signal);
    return {
      readTarget: { targetApiBase: requestScope.apiBase, requestScope },
      isCurrent: authority.isCurrent,
      release: authority.release,
      async verify(checkSignal = signal) {
        if (
          !authority.isCurrent() ||
          (await observe(checkSignal)) !== namespace
        )
          throw new StationRequestAuthorityError();
        return true;
      },
    };
  } catch (error) {
    authority.release();
    throw error;
  }
}
