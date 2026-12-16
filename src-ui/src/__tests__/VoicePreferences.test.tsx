// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { VoicePreferences } from '../views/settings/VoicePreferences';

const device = vi.hoisted(() => ({
  connection: 'home',
  speak: vi.fn(),
  settings: {
    speechVoice: 'default',
    speechRate: 1.25,
    agentVoices: {} as Record<string, string>,
  },
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'reviewer', name: 'Reviewer' }],
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => ({
    connectionId: device.connection,
    stationVoice: true,
    activeTTS: {
      id: 'webspeech',
      isSupported: true,
      speaking: false,
      subscribe: () => () => {},
      speak: device.speak,
    },
  }),
}));
vi.mock('../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({
    settings: device.settings,
    update: (value: object) => Object.assign(device.settings, value),
  }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('the selected agent voice applies only to its Station and never falls back when the voice disappears', () => {
  const synth = Object.assign(new EventTarget(), {
    getVoices: () =>
      ['default', 'second'].map((voiceURI) => ({
        name: voiceURI,
        voiceURI,
        localService: true,
        lang: 'en',
      })),
  });
  vi.stubGlobal('speechSynthesis', synth);
  const view = render(<VoicePreferences />);
  fireEvent.change(screen.getByLabelText('Voice for'), {
    target: { value: 'reviewer' },
  });
  fireEvent.change(screen.getByLabelText('Speaking voice'), {
    target: { value: 'second' },
  });
  view.rerender(<VoicePreferences />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview voice' }));
  expect(device.speak).toHaveBeenLastCalledWith(expect.any(String), {
    voiceURI: 'second',
    rate: 1.25,
  });
  device.connection = 'work';
  view.rerender(<VoicePreferences />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview voice' }));
  expect(device.speak).toHaveBeenLastCalledWith(expect.any(String), {
    voiceURI: 'default',
    rate: 1.25,
  });
  device.connection = 'home';
  synth.getVoices = () => [];
  view.rerender(<VoicePreferences />);
  act(() => {
    synth.dispatchEvent(new Event('voiceschanged'));
  });
  expect(
    screen
      .getByRole('button', { name: 'Preview voice' })
      .hasAttribute('disabled'),
  ).toBe(true);
  expect(screen.getByText('Saved voice unavailable')).toBeTruthy();
});
