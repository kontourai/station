import {
  type DeviceSettings,
  NOTIFICATION_SOUND_CATEGORIES,
  NOTIFICATION_SOUND_VALUES,
  type NotificationSound,
} from '@kontourai/station-contracts/device-settings';
import { isRecord } from '../utils/isRecord';

const BOOLEAN_FIELDS = [
  'ttsReadbackEnabled',
  'pushNotificationsEnabled',
  'voiceS2SEnabled',
  'mobilePairingEnabled',
  'smoothReveal',
  'bufferedDelivery',
  'autoFloatAgentBrowserSessions',
];

export function normalizeImportedFeatureSettings(
  candidate: unknown,
  defaults: DeviceSettings['featureSettings'],
): DeviceSettings['featureSettings'] | null {
  if (
    !isRecord(candidate) ||
    BOOLEAN_FIELDS.some(
      (field) =>
        Object.hasOwn(candidate, field) &&
        typeof candidate[field] !== 'boolean',
    )
  )
    return null;

  const sounds = candidate.notificationSounds;
  if (
    sounds !== undefined &&
    (!isRecord(sounds) ||
      NOTIFICATION_SOUND_CATEGORIES.some(
        (category) =>
          Object.hasOwn(sounds, category) &&
          !NOTIFICATION_SOUND_VALUES.includes(
            sounds[category] as NotificationSound,
          ),
      ))
  )
    return null;

  const values = { ...candidate };
  for (const retired of [
    'voiceModeEnabled',
    'meetingTranscriptionEnabled',
    'locationContextEnabled',
    'offlineQueueEnabled',
  ])
    delete values[retired];
  return {
    ...defaults,
    ...values,
    notificationSounds: {
      ...defaults.notificationSounds,
      ...sounds,
    },
  };
}
