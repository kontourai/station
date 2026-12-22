import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  isBuiltInSpeech,
  LOCAL_SPEECH_ID,
  SPEECH_OFF,
  savedProviderId,
} from '../../providers/voice/speechChoice';

type Service = { id: string; name: string };
export type SpeechPlace = 'station' | 'browser' | 'direct' | 'extension';

export const SPEECH_PLACES: Record<SpeechPlace, string> = {
  station: 'On this Station',
  browser: 'Browser service, may go online',
  direct: 'Direct from this device',
  extension: 'Chosen by an extension',
};

/** Who gets the audio (or reply text), in words that claim no more than known. */
export function speechRecipient(
  service: Service,
  station: string,
): { place: SpeechPlace; name: string; hears: string; reads: string } {
  // An extension can register any id; only Station's own objects earn the
  // built-in wording.
  if (isBuiltInSpeech(service)) {
    if (service.id === LOCAL_SPEECH_ID)
      return {
        place: 'station',
        name: station,
        hears: `Recordings go to ${station} and are transcribed there. English only.`,
        reads: `Reply text goes to ${station}.`,
      };
    if (service.id === 'webspeech')
      return {
        place: 'browser',
        name: 'Browser speech',
        hears: `Your browser’s speech service hears you ${currentDeviceNoun().location}. It may process audio online.`,
        reads: `Your browser reads replies ${currentDeviceNoun().location}. Online voices receive the reply text.`,
      };
    return {
      place: 'direct',
      name: service.name,
      hears: 'Recordings go straight to this server. It disconnects on reload.',
      reads: 'Reply text goes straight to this server until you reload.',
    };
  }
  return {
    place: 'extension',
    name: service.name,
    hears: 'An extension provides this service and decides where audio goes.',
    reads: 'An extension provides this service and receives reply text.',
  };
}

/** A saved choice that has no service behind it right now. */
export function savedServiceName(stored: string): string {
  const id = savedProviderId(stored);
  if (id === LOCAL_SPEECH_ID) return 'Station transcription';
  if (id === 'webspeech') return 'Browser speech';
  if (id.startsWith('speaches-session-')) return 'Speaches (disconnected)';
  return id === SPEECH_OFF ? 'Off' : id;
}
