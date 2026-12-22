/** @vitest-environment jsdom */

/**
 * Each setting must be one native button carrying `role="switch"`. A prior
 * implementation put that button inside an activatable outer row, which axe
 * correctly reports as nested interactive controls. These assertions pin the
 * one-control contract for feature, context-provider, and push settings.
 */

import { DEFAULT_NOTIFICATION_SOUND_PREFERENCES } from '@kontourai/station-contracts/device-settings';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ activeConnection: null }),
  useHostUrl: () => ({ hostUrl: 'http://localhost:3141', isDetecting: false }),
  QRDisplay: () => null,
}));

const featureSettings = {
  voiceS2SEnabled: false,
  mobilePairingEnabled: false,
  ttsReadbackEnabled: false,
  pushNotificationsEnabled: false,
  notificationSounds: DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
};
const toggleFeature = vi.fn();

vi.mock('../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({
    settings: featureSettings,
    toggle: toggleFeature,
  }),
}));

const selectSpeech = vi.fn();
vi.mock('../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => ({
    availableSTT: [
      { id: 'browser', name: 'Browser', isSupported: true },
      { id: 'local', name: 'Station (local)', isSupported: true },
      { id: 'missing', name: 'Offline', isSupported: false },
    ],
    availableTTS: [],
    activeSTT: { id: 'browser' },
    activeTTS: null,
    setSTTProvider: selectSpeech,
    setTTSProvider: vi.fn(),
  }),
}));

const contextProvider = {
  id: 'provider-1',
  name: 'Open files',
  enabled: false,
  description: 'Currently open files in the editor',
};
const toggleProvider = vi.fn();

vi.mock('../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({
    providers: [contextProvider],
    toggleProvider,
  }),
}));

vi.mock('../contexts/PushNotificationsContext', () => ({
  usePushNotificationsState: () => ({ supported: false }),
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));

import {
  NotificationsSection,
  VoiceFeaturesSection,
} from '../views/settings/VoiceFeaturesSection';

// Voice preferences and in-app alerts now always render (both graduated);
// Settings mounts them under the app's query client.
function renderRows() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <VoiceFeaturesSection />
      <NotificationsSection />
    </QueryClientProvider>,
  );
}

function getSwitch(name: RegExp) {
  return screen.getByRole('switch', { name });
}

function getRow(name: RegExp) {
  return getSwitch(name).closest(
    '.settings__feature-toggle, .settings__toggle-row',
  ) as HTMLElement;
}

/**
 * `spy` is the exact mock the row's activation calls in the real component —
 * both the feature-list row and the push-notifications row share
 * `useFeatureSettings.toggle` (`FEATURE_META`'s voiceS2SEnabled entry and
 * `NotificationsSection`'s pushNotificationsEnabled toggle are two distinct
 * calls into the same mocked function), so their call counts are
 * indistinguishable by count alone across DIFFERENT rows in one test — each
 * row is exercised in isolation per `test`, so that is not a problem here.
 */
const ROWS: Array<{
  label: string;
  name: RegExp;
  spy: () => ReturnType<typeof vi.fn>;
}> = [
  {
    label: 'feature-list row (voice pill)',
    name: /voice pill/i,
    spy: () => toggleFeature,
  },
  {
    label: 'message-context provider row',
    name: /open files/i,
    spy: () => toggleProvider,
  },
  {
    label: 'push-notifications row',
    name: /push notifications/i,
    spy: () => toggleFeature,
  },
];

describe('VoiceFeaturesSection / NotificationsSection — one native switch per row', () => {
  beforeEach(() => {
    toggleFeature.mockClear();
    toggleProvider.mockClear();
  });

  test('only available voice services can be selected and changes reach the correct provider', () => {
    renderRows();
    const input = screen.getByRole('combobox', {
      name: 'Speech-to-text (microphone input)',
    });
    expect(input).toHaveProperty('value', 'browser');
    expect(
      screen.getByRole('option', { name: 'Offline (not available)' }),
    ).toHaveProperty('disabled', true);
    expect(
      screen.getByRole('combobox', { name: 'Text-to-speech service' }),
    ).toHaveProperty('disabled', true);
    fireEvent.change(input, { target: { value: 'local' } });
    expect(selectSpeech).toHaveBeenCalledWith('local');
  });

  for (const { label, name, spy } of ROWS) {
    test(`${label}: the row itself is the one native switch, and a click toggles it once`, () => {
      renderRows();
      const toggle = getSwitch(name);

      // The switch IS the row container: no activatable wrapper around it.
      expect(getRow(name)).toBe(toggle);
      expect(toggle.tagName).toBe('BUTTON');
      expect(toggle.getAttribute('type')).toBe('button');
      expect(toggle.getAttribute('role')).toBe('switch');
      expect(toggle.getAttribute('tabindex')).toBeNull();
      expect(toggle.getAttribute('aria-label')).toMatch(name);

      fireEvent.click(toggle);

      expect(spy()).toHaveBeenCalledTimes(1);
    });
  }

  test('a row without a privacy note is described by its description alone', () => {
    renderRows();

    expect(getSwitch(/voice pill/i).getAttribute('aria-describedby')).toBe(
      'feature-desc-voiceS2SEnabled',
    );
  });
});
