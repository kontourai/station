/** @vitest-environment jsdom */

import {
  DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
  type FeatureSettings,
} from '@kontourai/station-contracts/device-settings';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { update, previewNotificationSound, playDeliveredNotificationSound } =
  vi.hoisted(() => ({
    update: vi.fn(),
    previewNotificationSound: vi.fn(),
    playDeliveredNotificationSound: vi.fn(),
  }));
const settings: FeatureSettings = {
  ttsReadbackEnabled: false,
  pushNotificationsEnabled: false,
  voiceS2SEnabled: false,
  mobilePairingEnabled: false,
  notificationSounds: { ...DEFAULT_NOTIFICATION_SOUND_PREFERENCES },
};

vi.mock('../../../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({ settings, update }),
}));

vi.mock('../../../lib/notification-sounds', () => ({
  previewNotificationSound,
  playDeliveredNotificationSound,
}));

import { NotificationSoundSettings } from '../NotificationSoundSettings';

describe('NotificationSoundSettings', () => {
  beforeEach(() => {
    update.mockReset();
    previewNotificationSound.mockReset();
    playDeliveredNotificationSound.mockReset();
    settings.notificationSounds = { ...DEFAULT_NOTIFICATION_SOUND_PREFERENCES };
  });

  test('one switch mutes and restores the chosen tone without delivering a notification', () => {
    settings.notificationSounds = { enabled: true, tone: 'pulse' };
    const view = render(<NotificationSoundSettings />);
    expect(screen.queryByRole('combobox')).toBeNull();
    const sound = screen.getByRole('switch', { name: 'Needs you sound' });
    fireEvent.click(sound);
    expect(update).toHaveBeenCalledWith({
      notificationSounds: { enabled: false, tone: 'pulse' },
    });
    expect(previewNotificationSound).not.toHaveBeenCalled();
    settings.notificationSounds.enabled = false;
    view.rerender(<NotificationSoundSettings />);
    fireEvent.click(sound);
    expect(update).toHaveBeenLastCalledWith({
      notificationSounds: { enabled: true, tone: 'pulse' },
    });
    expect(previewNotificationSound).toHaveBeenCalledWith('pulse');
    expect(playDeliveredNotificationSound).not.toHaveBeenCalled();
  });
});
