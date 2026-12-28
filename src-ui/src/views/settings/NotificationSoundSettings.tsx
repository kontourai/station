import { useId } from 'react';
import { useFeatureSettings } from '../../hooks/useFeatureSettings';
import { previewNotificationSound } from '../../lib/notification-sounds';
import { SettingsToggle } from './feature-toggle';

export function NotificationSoundSettings() {
  const description = useId();
  const {
    settings: { notificationSounds },
    update,
  } = useFeatureSettings();
  return (
    <SettingsToggle
      className="settings__toggle-row"
      label="Needs you sound"
      describedBy={description}
      checked={notificationSounds.enabled}
      onChange={() => {
        const enabled = !notificationSounds.enabled;
        update({ notificationSounds: { ...notificationSounds, enabled } });
        if (enabled) previewNotificationSound(notificationSounds.tone);
      }}
    >
      <div>
        <div className="settings__toggle-label">Needs you sound</div>
        <div className="settings__toggle-desc" id={description}>
          Play a sound on this device when something needs your input or fails.
        </div>
      </div>
    </SettingsToggle>
  );
}
