import { invokeTauri } from './tauriInvoke';

/**
 * Reconnecting a Station on this computer after the app's access to it was
 * removed (#6019). The renderer names only the saved Station. The shell
 * decides everything else: it proceeds under the key it already trusts only
 * when the Station refuses the old credential and still names the same
 * environment, and it asks the person in a native dialog the webview cannot
 * answer before trusting a key that changed or that it no longer holds.
 */
export type PinnedReconnectOutcome = 'reconnected' | 'declined';

const STATION_PROFILE_PREFIX = 'station-profile:';

/** The saved Station a connection id names, or `undefined`. */
export function savedStationName(connectionId: string): string | undefined {
  if (!connectionId.startsWith(STATION_PROFILE_PREFIX)) return undefined;
  const name = connectionId.slice(STATION_PROFILE_PREFIX.length);
  return name.length > 0 ? name : undefined;
}

const REFUSALS: Record<string, string> = {
  'credential-current':
    'This app still has access to the Station on this computer. Try again in a moment.',
  'environment-changed':
    'The Station on this computer is no longer the one this entry was connected to. Remove this entry, then connect again.',
  'not-host-enrolled':
    'This saved Station is not one the app connected to on this computer.',
  'not-allowed': 'Reconnect from the main Station window.',
  unrevoked:
    'Station could not finish reconnecting and could not remove the new connection it made. Open Devices on the Station on this computer, remove the newest “Station app” entry, then try again.',
  'host-too-old':
    'The Station on this computer is too old for this. Run “station upgrade” in a terminal, then try again.',
  'home-unsafe':
    'Other accounts can change this computer’s Station folder, so Station won’t connect. Run “station doctor”.',
  'identity-mismatch':
    'Something else answered, and Station sent it nothing. Run “station service stop”, then “station service start”.',
  unreachable:
    'The Station on this computer isn’t responding. Start it, then try again.',
  'preview-disabled':
    'The Station on this computer has app connections off. Run “station open”, then turn on Private connection for the Station app in Feature previews.',
  'enrollment-expired': 'Reconnecting took too long. Try again.',
  'enrollment-limited':
    'Too many connection attempts. Wait a minute, then try again.',
  'enrollment-refused':
    'The Station on this computer refused the connection. Run “station doctor” in a terminal to check it.',
};

function field(error: unknown, name: 'code' | 'message'): string {
  return error && typeof error === 'object' && name in error
    ? String((error as Record<string, unknown>)[name])
    : '';
}

/**
 * Asks the shell to reconnect the saved Station `connectionId` names.
 * Resolves `declined` when the person cancelled the native confirmation;
 * rejects with a sentence to show for every other refusal.
 */
export async function reconnectPinnedStation(
  connectionId: string,
): Promise<PinnedReconnectOutcome> {
  const profileName = savedStationName(connectionId);
  if (!profileName) throw REFUSALS['not-host-enrolled'];
  try {
    const name = await invokeTauri<unknown>('station_local_service_reconnect', {
      profileName,
    });
    if (typeof name !== 'string' || name.length === 0) throw undefined;
    return 'reconnected';
  } catch (error) {
    if (field(error, 'code') === 'credential_replacement_write_failed')
      throw 'Station could not save the credential. Unlock your keychain or credential store, then try again.';
    if (field(error, 'code') === 'credential_replacement_publish_failed')
      throw 'Station could not finish saving access to this Station, so it removed the new connection. Try again.';
    const message = field(error, 'message');
    const reason = message.startsWith('reconnect:')
      ? message.slice('reconnect:'.length)
      : '';
    if (reason === 'declined') return 'declined';
    throw REFUSALS[reason] ?? 'Station could not reconnect. Try again.';
  }
}
