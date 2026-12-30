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
import { type ReactNode, useState } from 'react';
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
const selectPlayback = vi.fn();
const speech = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const browser = { id: 'browser', name: 'Browser', isSupported: true };
const ready = {
  availableSTT: [
    browser,
    { id: 'cloud', name: 'Cloud words', isSupported: true },
    { id: 'missing', name: 'Offline', isSupported: false },
  ],
  availableTTS: [browser],
  activeSTT: browser,
  activeTTS: browser,
  dictationStatus: 'ready',
  dictationChoice: 'browser',
  playbackChoice: '',
  localSpeech: 'off',
  stationName: 'Studio',
  setSTTProvider: selectSpeech,
  setTTSProvider: selectPlayback,
};
vi.mock('../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => speech.value,
  useOptionalVoiceProviderContext: () => speech.value,
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));

const contextProvider = {
  id: 'coding-files',
  name: 'Attached files',
  enabled: false,
  description: 'Includes files attached to the next message.',
};
const toggleProvider = vi.fn();

vi.mock('../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({
    providers: [
      contextProvider,
      { id: 'timezone', name: 'Time zone', enabled: true },
    ],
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

import { MessageContextSettings } from '../views/settings/MessageContextSettings';
import { SettingsSection } from '../views/settings/SettingsSection';
import { SETTINGS_CATALOG } from '../views/settings/settings-catalog';
import {
  NotificationsSection,
  VoiceFeaturesSection,
} from '../views/settings/VoiceFeaturesSection';

// Voice preferences and in-app alerts now always render (both graduated);
// Settings mounts them under the app's query client.
function Queries({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function renderRows() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <VoiceFeaturesSection />
      <MessageContextSettings />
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
    label: 'push-notifications row',
    name: /push notifications/i,
    spy: () => toggleFeature,
  },
];

describe('VoiceFeaturesSection / NotificationsSection — one native switch per row', () => {
  beforeEach(() => {
    toggleFeature.mockClear();
    toggleProvider.mockClear();
    selectSpeech.mockClear();
    selectPlayback.mockClear();
    speech.value = ready;
  });

  test('Dictation and Read aloud are chosen apart, and each has an Off', () => {
    renderRows();
    const input = screen.getByRole('button', { name: /^Transcribe with, / });
    const output = screen.getByRole('button', { name: /^Read with, / });
    fireEvent.click(input);
    const offline = screen.getByRole('menuitemradio', { name: 'Offline' });
    expect(offline.getAttribute('aria-disabled')).toBe('true');
    expect(offline.textContent).toContain('Not available');
    fireEvent.click(offline);
    expect(selectSpeech).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Cloud words' }));
    expect(selectSpeech).toHaveBeenLastCalledWith('cloud');
    fireEvent.click(output);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Off' }));
    expect(selectPlayback).toHaveBeenCalledExactlyOnceWith('station:off');
    expect(selectSpeech).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toMatch(/speech-to-|\bSTT\b|\bTTS\b/);
  });

  test('names the Station while checking and then describes who receives audio', () => {
    speech.value = { ...ready, activeSTT: null, dictationStatus: 'checking' };
    const view = render(<VoiceFeaturesSection />, { wrapper: Queries });
    const checking = screen.getByRole('status', {
      name: 'Checking speech on Studio',
    });
    const input = screen.getByRole('button', {
      name: /^Transcribe with, /,
      description: 'Checking speech on Studio',
    });
    speech.value = ready;
    view.rerender(<VoiceFeaturesSection />);
    expect(checking.isConnected).toBe(false);
    expect(
      screen.getByRole('button', { description: /decides where audio goes/ }),
    ).toBe(input);
    expect(selectSpeech).not.toHaveBeenCalled();
  });

  test('a saved service that is gone is named, not replaced', () => {
    speech.value = {
      ...ready,
      activeSTT: null,
      dictationStatus: 'unavailable',
      dictationChoice: 'speaches-session-input',
    };
    renderRows();
    expect(
      screen.getByRole('button', {
        name: 'Transcribe with, Speaches (disconnected), unavailable',
      }),
    ).toBeTruthy();
    expect(screen.getByText(/Your saved service isn’t connected/)).toBeTruthy();
    expect(selectSpeech).not.toHaveBeenCalled();
  });

  // Station Voice graduated (2026-12-21): Talk and Manage are offered with
  // Local speech on or off.
  test.each(['on', 'off'] as const)(
    'with Local speech %s, Talk and Manage speech services are offered',
    (localSpeech) => {
      speech.value = { ...ready, localSpeech };
      render(<VoiceFeaturesSection />, { wrapper: Queries });
      expect(
        screen.queryAllByRole('link', { name: 'Manage speech services' }),
      ).toHaveLength(1);
      expect(document.querySelector('#talk')?.textContent).toContain(
        'You review your words before sending',
      );
      expect(screen.queryByLabelText('Playback speed')).toBeNull();
    },
  );

  test('Message context has one trailing switch per provider and keeps its Chat search target', () => {
    const chat = (id: string) => (
      <SettingsSection
        title="Chat"
        icon={null}
        matches={SETTINGS_CATALOG.filter((entry) => entry.id === id)}
      >
        <MessageContextSettings />
      </SettingsSection>
    );
    const view = render(chat('message-context'));
    const heading = screen.getByRole('heading', { name: 'Message context' });
    expect(heading.id).toBe('message-context');
    expect(heading.tabIndex).toBe(-1);
    const toggle = screen.getByRole('switch', {
      name: contextProvider.name,
      description: contextProvider.description,
      checked: false,
    });
    expect(toggle.matches('button[type="button"]')).toBe(true);
    expect(toggle.tabIndex).toBe(0);
    expect(toggle.closest('.page-row__control')).toBeTruthy();
    expect(toggle.closest('.page-row')).toBe(heading.nextElementSibling);
    expect(toggle.parentElement?.closest('button, [role="switch"]')).toBeNull();
    expect(screen.getAllByRole('switch')).toHaveLength(2);
    const timezone = screen.getByRole('switch', {
      name: 'Time zone',
      checked: true,
    });
    expect(timezone.hasAttribute('aria-describedby')).toBe(false);
    fireEvent.click(screen.getByText(contextProvider.name));
    fireEvent.click(screen.getByText(contextProvider.description));
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText('Time zone'));
    expect(toggleProvider.mock.calls).toEqual([
      [contextProvider.id],
      [contextProvider.id],
      [contextProvider.id],
      ['timezone'],
    ]);
    view.rerender(chat('confirm-conversation-delete'));
    expect(screen.queryByText('Message context')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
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
