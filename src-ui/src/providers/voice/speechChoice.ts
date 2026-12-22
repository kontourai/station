import type { STTProvider } from '@kontourai/station-sdk';

/**
 * What this device saved for dictation or playback. `''` is no choice yet,
 * `SPEECH_OFF` is a deliberate Off, and anything else names one service.
 * Station transcription also names the Station: the provider id alone says
 * which kind of service listens, not which computer receives the recording.
 */
export const SPEECH_OFF = 'station:off';
export const LOCAL_SPEECH_ID = 'station-local';
const BOUND = `${LOCAL_SPEECH_ID}@`;

/** Why a saved choice cannot be used now. `ready` names the usable one. */
export type SpeechStatus =
  | 'ready'
  | 'unset'
  | 'off'
  | 'checking'
  | 'preview-off'
  | 'station-unverified'
  | 'confirm-station'
  | 'other-station'
  | 'unavailable';

export const DICTATION_REASONS: Record<
  Exclude<SpeechStatus, 'ready'>,
  string
> = {
  unset: 'Choose where dictation goes in Voice settings.',
  off: 'Dictation is off. Turn it on in Voice settings.',
  checking: 'Checking speech on this Station…',
  'preview-off': 'Local speech is off on this Station.',
  'station-unverified':
    'Reconnect or sign in to confirm which Station receives recordings.',
  'confirm-station': 'Confirm this Station for dictation in Voice settings.',
  'other-station':
    'Dictation is set to another Station. Choose again in Voice settings.',
  unavailable:
    'Your dictation service is unavailable. Choose another in Voice settings.',
};

/**
 * The computer behind a connection. The Station reports `environmentId`
 * itself, so an edited address or a reused display name does not match, and
 * the connection id keeps a copied Station home from matching either.
 */
export function stationIdentity(
  connectionId: string | undefined,
  environmentId: string | undefined,
): string | undefined {
  return connectionId && environmentId
    ? JSON.stringify([connectionId, environmentId])
    : undefined;
}

export function savedProviderId(stored: string): string {
  return stored.startsWith(BOUND) ? LOCAL_SPEECH_ID : stored;
}

export function boundLocalSpeech(identity: string): string {
  return `${BOUND}${identity}`;
}

/**
 * Providers Station itself registered. A plugin may register any id, so the
 * id alone never earns the wording (or the binding) of a built-in service.
 */
const builtIn = new WeakSet<object>();
export function markBuiltInSpeech<T extends object>(provider: T): T {
  builtIn.add(provider);
  return provider;
}
export function isBuiltInSpeech(provider: object): boolean {
  return builtIn.has(provider);
}

/**
 * Off is refused where recording starts. Plugins reach providers through the
 * registry, past every control that Off removes.
 */
let refusals = 0;
export function refuseCapture(): () => void {
  refusals += 1;
  return () => {
    refusals -= 1;
  };
}
export function captureRefused(): boolean {
  return refusals > 0;
}

/** The one provider that may record for the saved choice, or why none may. */
export function resolveDictation(
  stored: string,
  available: readonly STTProvider[],
  station: {
    identity?: string;
    localSpeech: 'on' | 'off' | 'checking';
  },
): { status: SpeechStatus; provider: STTProvider | null } {
  const none = (status: SpeechStatus) => ({ status, provider: null });
  if (!stored) return none('unset');
  if (stored === SPEECH_OFF) return none('off');
  const id = savedProviderId(stored);
  const provider = available.find((candidate) => candidate.id === id);
  if (id !== LOCAL_SPEECH_ID)
    return provider ? { status: 'ready', provider } : none('unavailable');
  if (!station.identity) return none('station-unverified');
  if (stored === LOCAL_SPEECH_ID) return none('confirm-station');
  if (stored !== boundLocalSpeech(station.identity))
    return none('other-station');
  if (station.localSpeech === 'off') return none('preview-off');
  if (station.localSpeech === 'checking' || !provider) return none('checking');
  return isBuiltInSpeech(provider)
    ? { status: 'ready', provider }
    : none('unavailable');
}
