import { useFeatureSettings } from '../../hooks/useFeatureSettings';
import { previewNotificationSound } from '../../lib/notification-sounds';
import { SettingsToggle } from './feature-toggle';

export function NotificationSoundSettings() {
  const {
    settings: { notificationSounds },
    update,
  } = useFeatureSettings();
  return (
    <SettingsToggle
      className="settings__toggle-row"
      label="Needs you sound"
      checked={notificationSounds.enabled}
      onChange={() => {
        const enabled = !notificationSounds.enabled;
        update({ notificationSounds: { ...notificationSounds, enabled } });
        if (enabled) previewNotificationSound(notificationSounds.tone);
      }}
    >
      <span className="settings__toggle-label">Needs you sound</span>
    </SettingsToggle>
  );
}
