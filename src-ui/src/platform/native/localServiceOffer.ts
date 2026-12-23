import { useCallback, useEffect, useState } from 'react';
import { invokeTauri } from './tauriInvoke';

/** What a refusal is about, when the shell can name it. */
interface RefusalSubject {
  folder?: string;
  address?: string;
  services: string[];
  /** How an unfinished update can be settled on this computer. */
  settle?: 'reopen' | 'command' | 'installer';
  /** The installed Station's own command, for `settle: 'command'`. */
  program?: string;
}

/**
 * The Station already running on this computer (#6020 L10). The shell
 * decides whether to offer it: the home's registry must name one service
 * whose process identity is proven, and a TLS handshake pinned to the
 * home's identity key must succeed. No code or credential crosses this
 * boundary in either direction. A refusal may name this computer's own
 * Station folder, loopback address and service names, for its message only.
 */
export type LocalServiceOffer =
  | { state: 'available' }
  | { state: 'connected'; profileName: string }
  | { state: 'unavailable'; reason: string; subject?: RefusalSubject };

function parseSubject(value: unknown): RefusalSubject | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { folder, address, services, settle, program } = value as Record<
    string,
    unknown
  >;
  return {
    ...(typeof folder === 'string' ? { folder } : {}),
    ...(typeof address === 'string' ? { address } : {}),
    services: Array.isArray(services)
      ? services.filter((name) => typeof name === 'string')
      : [],
    ...(settle === 'reopen' || settle === 'command' || settle === 'installer'
      ? { settle }
      : {}),
    ...(typeof program === 'string' ? { program } : {}),
  };
}

function parseOffer(value: unknown): LocalServiceOffer | null {
  if (!value || typeof value !== 'object') return null;
  const offer = value as Record<string, unknown>;
  if (offer.state === 'available') return { state: 'available' };
  if (offer.state === 'connected' && typeof offer.profileName === 'string')
    return { state: 'connected', profileName: offer.profileName };
  if (offer.state === 'unavailable' && typeof offer.reason === 'string') {
    const subject = parseSubject(offer.subject);
    return {
      state: 'unavailable',
      reason: offer.reason,
      ...(subject ? { subject } : {}),
    };
  }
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
  'Run “station open”, then turn on Private connection for the Station app in Feature previews.';
/** One pasteable word, or nothing when no shell can be trusted with it. */
function shellWord(path: string): string | undefined {
  if (/^[\w./:@+-]+$/.test(path)) return path;
  // Double quotes hold in every shell Station supports, except around these.
  return /["`$!%\r\n]|\\$/.test(path) ? undefined : `"${path}"`;
}
/**
 * The flags that make a service command reach the Station a refusal is about.
 * With a name alone the command looks in its own default folder, so the
 * folder goes along. Only text that is safe to paste into a shell is printed.
 */
function serviceFlags(name: string | undefined, folder?: string): string {
  const word = folder && shellWord(folder);
  const base = word ? ` --base=${word}` : '';
  return name && (name === '<name>' || /^[\w.-]+$/.test(name))
    ? ` --instance=${name}${base}`
    : base;
}
/** The command for the one service the shell named, or for the default one. */
function serviceCommand(
  action: 'start' | 'stop',
  { services, folder }: RefusalSubject,
): string {
  const name = services.length === 1 ? services[0] : undefined;
  return `“station service ${action}${serviceFlags(name, folder)}”`;
}
/** Never a restart: that can put the earlier data back over later work. */
function settleUpdate({ settle, folder, program }: RefusalSubject): string {
  if (settle === 'reopen')
    return 'Quit Station and open it again to choose which data to use.';
  const command = settle === 'command' && program && shellWord(program);
  const base = serviceFlags(undefined, folder);
  return command && base
    ? `To choose which data to use, run “${command} service recover${base}”.`
    : 'Run the current Station installer. It doesn’t switch versions, and it shows how to choose which data to use.';
}
const STOPS_WORK = 'This stops anything running on that Station.';
const REFUSALS: Record<string, string | ((subject: RefusalSubject) => string)> =
  {
    'no-service': (subject) =>
      `The Station on this computer stopped. Run ${serviceCommand('start', subject)} in a terminal, then try again.`,
    'ambiguous-service': ({ services, folder }) =>
      `More than one Station is using the same folder${services.length > 1 ? `: ${services.join(', ')}` : ''}. Check “station service status${serviceFlags('<name>', folder)}” before stopping one. ${STOPS_WORK}`,
    'unverified-service': (subject) =>
      `Station couldn’t confirm the Station on this computer. Run ${serviceCommand('stop', subject)}, then ${serviceCommand('start', subject)}. ${STOPS_WORK}`,
    'registry-unavailable':
      'Station couldn’t read which Stations are running on this computer. Wait for any that are starting, then try again.',
    'update-running':
      'The Station on this computer is updating. Wait for it to finish, then try again.',
    'update-unfinished': (subject) =>
      `An update to the Station on this computer didn’t finish, and its data hasn’t been restored. Don’t restart it. ${settleUpdate(subject)}`,
    'host-too-old':
      'The Station on this computer is too old for this. Run “station upgrade” in a terminal, then try again.',
    'home-unsafe': ({ folder }) =>
      `Other accounts can open or change private files in ${folder ?? 'this computer’s Station folder'}. Limit it to your account, then try again.`,
    'identity-changed':
      'The Station on this computer has a new identity. Remove its saved entry in your Stations, then connect again.',
    // On its next start a Station takes a free address if its last is in use.
    'identity-mismatch': (subject) =>
      `Another program is using ${subject.address ?? 'this Station’s address'}. To get a free one, run ${serviceCommand('stop', subject)}, then ${serviceCommand('start', subject)}. ${STOPS_WORK}`,
    unreachable: `The Station on this computer isn’t accepting the app yet. ${OPEN_PREVIEW}`,
    'preview-disabled': `The Station on this computer has app connections off. ${OPEN_PREVIEW}`,
    'enrollment-expired': 'Connecting took too long. Try again.',
    'enrollment-limited':
      'Too many connection attempts. Wait a minute, then try again.',
    'enrollment-refused':
      'The Station on this computer couldn’t confirm this app. Try again, or restart that Station first.',
  };

/** The person-readable reason for a refusal code from the shell. */
function localServiceRefusal(
  reason: string,
  subject: RefusalSubject = { services: [] },
): string {
  const refusal = REFUSALS[reason] ?? 'Station could not connect. Try again.';
  return typeof refusal === 'string' ? refusal : refusal(subject);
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
    if (typeof REFUSALS[reason] !== 'function')
      throw localServiceRefusal(reason);
    // The refusal carries only its code. Name what it is about if the shell
    // still sees the same problem.
    const offer = await readLocalServiceOffer();
    throw localServiceRefusal(
      reason,
      offer?.state === 'unavailable' && offer.reason === reason
        ? offer.subject
        : undefined,
    );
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
