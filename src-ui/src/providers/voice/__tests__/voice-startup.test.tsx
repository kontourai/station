// @vitest-environment jsdom
/**
 * The voice runtime loads after the first view. These cover the time before it
 * arrives, and a chunk that fails, on a document that opened on Home.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../useLocalSpeechProvider', () => ({
  useLocalSpeechProvider: () => ({ stationVoice: false, localSpeech: 'off' }),
}));
vi.mock('../../../hooks/useServerCapabilities', () => ({
  useServerCapabilities: () => {},
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Studio',
}));

const mounted = vi.fn();
const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => {}));

function Screen({
  useVoice,
}: {
  useVoice: typeof import('../../../contexts/VoiceProviderContext')['useVoiceProviderContext'];
}) {
  const voice = useVoice();
  useEffect(() => {
    mounted();
  }, []);
  return (
    <>
      <output>
        {voice.dictationStatus} / {voice.stationName} /{' '}
        {voice.activeSTT?.id ?? 'none'}
      </output>
      <button type="button" onClick={() => voice.setSTTProvider('station:off')}>
        Off
      </button>
      <button type="button">Other</button>
    </>
  );
}

/** One page load: every module, and what each remembers, starts again. */
async function openHome(sttProvider = '') {
  vi.resetModules();
  localStorage.clear();
  const { deviceSettingsStore } = await import(
    '../../../lib/device-settings-store'
  );
  if (sttProvider) deviceSettingsStore.set('sttProvider', sttProvider);
  const { markHomeStartPainted } = await import(
    '../../../app-shell/after-home-paint'
  );
  const { useVoiceProviderContext, VoiceProviderContext } = await import(
    '../../../contexts/VoiceProviderContext'
  );
  const { voiceRegistry } = await import('@kontourai/station-sdk');
  render(
    <VoiceProviderContext>
      <Screen useVoice={useVoiceProviderContext} />
    </VoiceProviderContext>,
  );
  await settle();
  return { deviceSettingsStore, markHomeStartPainted, voiceRegistry };
}
/** Long enough for a runtime that was asked for to have arrived. */
const settle = () =>
  act(async () => {
    // real-time: proves that nothing loads unasked, which no event reports.
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
const shown = () => screen.getByRole('status').textContent;

beforeEach(() => {
  mounted.mockClear();
  getUserMedia.mockClear();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('SpeechRecognition', class {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
});
afterEach(() => {
  cleanup();
  vi.doUnmock('../VoiceRuntime');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('no speech service exists until Home has painted, and its arrival remounts nothing', async () => {
  const page = await openHome('webspeech');
  expect(shown()).toBe('checking / this Station / none');
  expect(page.voiceRegistry.getAvailableSTT()).toEqual([]);

  act(() => page.markHomeStartPainted());
  expect(await screen.findByText('ready / Studio / webspeech')).toBeTruthy();
  expect(mounted).toHaveBeenCalledTimes(1);
});

test('a click before Home has painted brings the services at once', async () => {
  await openHome();
  fireEvent.click(screen.getByRole('button', { name: 'Other' }));
  expect(await screen.findByText('unset / Studio / none')).toBeTruthy();
});

test('Off chosen before the services load is saved and refuses a plugin as soon as one registers', async () => {
  const page = await openHome('webspeech');
  const errors: (string | undefined)[] = [];
  // A plugin that records the moment a service appears.
  page.voiceRegistry.subscribe(() => {
    const provider = page.voiceRegistry.getSTT('webspeech');
    if (!provider || errors.length) return;
    provider.startListening();
    errors.push(provider.errorMessage);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Off' }));
  expect(page.deviceSettingsStore.get('sttProvider')).toBe('station:off');
  expect(await screen.findByText('off / Studio / none')).toBeTruthy();
  expect(errors).toEqual([expect.stringContaining('Dictation is off')]);
  expect(getUserMedia).not.toHaveBeenCalled();
});

test('services that fail to load say so, and the next click tries again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.doMock('../VoiceRuntime', () => {
    throw new Error('chunk unavailable');
  });
  const page = await openHome('webspeech');
  act(() => page.markHomeStartPainted());
  expect(
    await screen.findByText('unavailable / this Station / none'),
  ).toBeTruthy();
  vi.doUnmock('../VoiceRuntime');
  fireEvent.click(screen.getByRole('button', { name: 'Other' }));
  expect(await screen.findByText('ready / Studio / webspeech')).toBeTruthy();
  expect(mounted).toHaveBeenCalledTimes(1);
});
