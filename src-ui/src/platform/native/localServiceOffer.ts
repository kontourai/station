import { useCallback, useEffect, useState } from 'react';
import { invokeTauri } from './tauriInvoke';

/**
 * The Station already running on this computer (#6020 L10). The shell
 * decides whether to offer it: the home's registry must name one service
 * whose process identity is proven, and a TLS handshake pinned to the
 * home's identity key must succeed. No address, code or credential crosses
 * this boundary in either direction.
 */
export type LocalServiceOffer =
  | { state: 'available' }
  | { state: 'connected'; profileName: string }
  | { state: 'unavailable'; reason: string };

function parseOffer(value: unknown): LocalServiceOffer | null {
  if (!value || typeof value !== 'object') return null;
  const offer = value as Record<string, unknown>;
  if (offer.state === 'available') return { state: 'available' };
  if (offer.state === 'connected' && typeof offer.profileName === 'string')
    return { state: 'connected', profileName: offer.profileName };
  if (offer.state === 'unavailable' && typeof offer.reason === 'string')
    return { state: 'unavailable', reason: offer.reason };
  return null;
}

/** `null` when this shell has no such command or answers something else. */
export async function readLocalServiceOffer(): Promise<LocalServiceOffer | null> {
  try {
    return parseOffer(
      await invokeTauri<unknown>('station_local_service_offer'),
    );
  } catch {
    return null;
  }
}

// Shown only in the desktop app (the commands exist only there). Each names
// what to run: the offer requires a Station running as a background service,
// which the `station` CLI manages.
const OPEN_PREVIEW =
  'Run “station open” in a terminal, turn on Settings → Advanced → Feature previews → Private connection for the Station app, then try again.';
const REFUSALS: Record<string, string> = {
  'no-service':
    'The Station on this computer is no longer running. Run “station service start” in a terminal, then try again.',
  'ambiguous-service':
    'More than one Station is running from this computer’s Station folder. Run “station service status” in a terminal to find them, stop the extra one, then try again.',
  'unverified-service':
    'Station couldn’t confirm which process is running the Station on this computer. Run “station service stop”, then “station service start” in a terminal, and try again.',
  'registry-unavailable':
    'Station couldn’t read which Station is running on this computer. Try again. If it keeps happening, run “station doctor” in a terminal.',
  'host-too-old':
    'The Station on this computer is too old to connect this way. Run “station upgrade” in a terminal, then try again.',
  'home-unsafe':
    'Other accounts on this computer can change its Station folder, so Station won’t connect to it. Run “station doctor” in a terminal to see what to fix.',
  'identity-changed':
    'The Station on this computer has a new identity. Remove its saved Station under Manage Stations, then connect again.',
  'identity-mismatch':
    'Something other than your Station answered, and Station sent it nothing. Run “station service stop”, then “station service start” in a terminal, and try again.',
  unreachable: `The Station on this computer isn’t accepting app connections yet. ${OPEN_PREVIEW}`,
  'preview-disabled': `The Station on this computer has app connections turned off. ${OPEN_PREVIEW}`,
  'enrollment-expired': 'Connecting took too long. Try again.',
  'enrollment-limited':
    'Too many connection attempts. Wait a minute, then try again.',
  'enrollment-refused':
    'The Station on this computer refused the connection. Run “station doctor” in a terminal to check it.',
};

/** The person-readable reason for a refusal code from the shell. */
export function localServiceRefusal(reason: string): string {
  return REFUSALS[reason] ?? 'Station could not connect. Try again.';
}

/**
 * Connects to the Station running on this computer and returns the saved
 * Station's name. Call it only from a person's action: it is the one place
 * the app starts host enrollment.
 */
export async function connectLocalService(): Promise<string> {
  try {
    const name = await invokeTauri<unknown>('station_local_service_connect');
    if (typeof name !== 'string' || name.length === 0) throw undefined;
    return name;
  } catch (error) {
    const message =
      error && typeof error === 'object' && 'message' in error
        ? String((error as { message: unknown }).message)
        : '';
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code: unknown }).code)
        : '';
    if (code === 'credential_replacement_write_failed')
      throw 'Station could not save the credential. Unlock your keychain or credential store, then try again.';
    const reason = message.startsWith('local-service:')
      ? message.slice('local-service:'.length)
      : '';
    throw localServiceRefusal(reason);
  }
}

export function useLocalServiceOffer(enabled: boolean) {
  const [offer, setOffer] = useState<LocalServiceOffer | null>(null);
  const refresh = useCallback(async () => {
    const next = enabled ? await readLocalServiceOffer() : null;
    setOffer(next);
    return next;
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void readLocalServiceOffer().then((next) => {
      if (current) setOffer(next);
    });
    return () => {
      current = false;
    };
  }, [enabled]);
  return [enabled ? offer : null, refresh] as const;
}
