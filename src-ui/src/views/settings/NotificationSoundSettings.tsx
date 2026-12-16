import {
  NOTIFICATION_SOUND_CATEGORIES,
  type NotificationSound,
} from '@kontourai/station-contracts/device-settings';
import { Select } from '@kontourai/ui/react';
import { useFeatureSettings } from '../../hooks/useFeatureSettings';
import {
  NOTIFICATION_SOUND_OPTIONS,
  previewNotificationSound,
} from '../../lib/notification-sounds';

const CATEGORY_LABELS: Record<
  (typeof NOTIFICATION_SOUND_CATEGORIES)[number],
  string
> = {
  'approval-request': 'Approval requests',
  'pairing-request': 'Access requests',
  'job-failure': 'Job failures',
  'job-missed': 'Missed jobs',
  'scheduler-unhealthy': 'Automations not running',
  'turn-failed': 'Failed turns',
  'turn-completed': 'Completed turns',
  'turn-stopped': 'Stopped turns',
};

/** Device-local sound choices for the categories currently emitted by Station. */
export function NotificationSoundSettings() {
  const { settings, update } = useFeatureSettings();

  return (
    <details className="settings__subsection">
      <summary>Notification sounds</summary>
      <fieldset className="settings__notification-sounds">
        <legend className="sr-only">Notification sounds</legend>
        <p className="settings__notification-sounds-help">
          Choose a sound to preview it on this device.
        </p>
        <div className="settings__notification-sounds-grid">
          {NOTIFICATION_SOUND_CATEGORIES.map((category) => {
            const id = `notification-sound-${category}`;
            return (
              <label
                key={category}
                htmlFor={id}
                className="settings__notification-sound"
              >
                <span>{CATEGORY_LABELS[category]}</span>
                <Select
                  id={id}
                  aria-label={`${CATEGORY_LABELS[category]} sound`}
                  value={settings.notificationSounds[category]}
                  onChange={(event) => {
                    const sound = event.currentTarget
                      .value as NotificationSound;
                    update({
                      notificationSounds: {
                        ...settings.notificationSounds,
                        [category]: sound,
                      },
                    });
                    previewNotificationSound(sound);
                  }}
                >
                  {NOTIFICATION_SOUND_OPTIONS.map((sound) => (
                    <option key={sound.value} value={sound.value}>
                      {sound.label}
                    </option>
                  ))}
                </Select>
              </label>
            );
          })}
        </div>
      </fieldset>
    </details>
  );
}
