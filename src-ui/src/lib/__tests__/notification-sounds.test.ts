/** @vitest-environment jsdom */

import { DEFAULT_NOTIFICATION_SOUND_PREFERENCES } from '@kontourai/station-contracts/device-settings';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  notificationSoundForCategory,
  playDeliveredNotificationSound,
  previewNotificationSound,
} from '../notification-sounds';

describe('notification sounds', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('previews local audio without using browser notification or network APIs', () => {
    const oscillator = {
      type: 'sine',
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      addEventListener: vi.fn(),
    };
    const gain = {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
    const fetch = vi.fn();
    const Notification = vi.fn();
    const serviceWorker = { register: vi.fn() };
    const AudioContext = vi.fn(function FakeAudioContext() {
      return {
        currentTime: 0,
        destination: {},
        createOscillator: () => oscillator,
        createGain: () => gain,
        close: () => Promise.resolve(),
      };
    });
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('Notification', Notification);
    vi.stubGlobal('AudioContext', AudioContext);
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: serviceWorker,
    });

    previewNotificationSound('bell');

    expect(AudioContext).toHaveBeenCalledOnce();
    expect(oscillator.start).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    expect(Notification).not.toHaveBeenCalled();
    expect(serviceWorker.register).not.toHaveBeenCalled();
  });

  test('uses each stored category choice and has an audible fallback for new categories', () => {
    expect(
      notificationSoundForCategory(
        'job-failure',
        DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
      ),
    ).toBe('pulse');
    expect(
      notificationSoundForCategory(
        'future-provider-category',
        DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
      ),
    ).toBe('chime');
  });

  test.each([
    { tab: 'in use', visible: true, focused: true, after: 0 },
    {
      tab: 'visible but not in use',
      visible: true,
      focused: false,
      after: 300,
    },
    { tab: 'hidden', visible: false, focused: false, after: 600 },
  ])(
    'the tab that is $tab plays within $after ms, and nobody plays it again',
    ({ visible, focused, after }) => {
      vi.useFakeTimers();
      localStorage.clear();
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(!visible);
      vi.spyOn(document, 'hasFocus').mockReturnValue(focused);
      const AudioContext = vi.fn(function Silent() {
        throw new Error('no audio here');
      });
      vi.stubGlobal('AudioContext', AudioContext);
      const deliver = (id: string) => {
        try {
          playDeliveredNotificationSound(
            'job-failure',
            DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
            id,
          );
          vi.advanceTimersByTime(after);
        } catch {
          // The stand-in player throws; only whether it was asked matters.
        }
      };
      try {
        deliver('one');
        expect(AudioContext).toHaveBeenCalledTimes(1);
        // Another tab of this browser received the same notification.
        deliver('one');
        expect(AudioContext).toHaveBeenCalledTimes(1);
        deliver('two');
        expect(AudioContext).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    },
  );
});
