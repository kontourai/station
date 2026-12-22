// @vitest-environment jsdom
import { type STTProvider, voiceRegistry } from '@kontourai/station-sdk';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { VoiceProviderContext } from '../../../contexts/VoiceProviderContext';
import { useSTT } from '../../../hooks/useSTT';
import { useTTS } from '../../../hooks/useTTS';

vi.mock('../../../hooks/useServerCapabilities', () => ({
  useServerCapabilities: () => {},
}));
vi.mock('../useLocalSpeechProvider', () => ({
  useLocalSpeechProvider: () => ({ stationVoice: false, localSpeech: 'off' }),
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Studio',
}));
vi.mock('../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({
    sttProvider: 'mic',
    ttsProvider: 'speaker',
    featureSettings: {},
  }),
  useDeviceSettingsActions: () => ({ setDeviceSetting: vi.fn() }),
}));

function speaker() {
  return {
    id: 'speaker',
    name: 'Readback',
    isSupported: true,
    speaking: false,
    speak: vi.fn(),
    cancel: vi.fn(),
    subscribe: () => () => {},
  };
}

afterEach(() => {
  cleanup();
  voiceRegistry.unregisterTTS('speaker');
  voiceRegistry.unregisterSTT('mic');
});

test('replacing a readback provider stops its playback without interrupting dictation', async () => {
  const mic: STTProvider = {
    id: 'mic',
    name: 'Dictation',
    isSupported: true,
    state: 'idle',
    transcript: '',
    startListening: vi.fn(),
    stopListening: vi.fn(),
    cancelListening: vi.fn(),
    subscribe: () => () => {},
  };
  const first = speaker();
  const next = speaker();
  voiceRegistry.registerSTT(mic);
  voiceRegistry.registerTTS(first);
  const { result, unmount } = renderHook(
    () => ({ mic: useSTT(), playback: useTTS() }),
    { wrapper: VoiceProviderContext },
  );
  await act(async () => {
    result.current.mic.startListening();
    result.current.playback.speak('First answer', { rate: 1.25 });
  });
  expect(mic.startListening).toHaveBeenCalledOnce();
  expect(first.speak).toHaveBeenCalledWith('First answer', { rate: 1.25 });

  await act(async () => {
    voiceRegistry.registerTTS(next);
  });
  await waitFor(() => expect(first.cancel).toHaveBeenCalledOnce());
  expect(mic.cancelListening).not.toHaveBeenCalled();
  expect(mic.stopListening).not.toHaveBeenCalled();
  result.current.playback.speak('Next answer', { lang: 'en' });
  expect(next.speak).toHaveBeenCalledWith('Next answer', { lang: 'en' });
  expect(next.cancel).not.toHaveBeenCalled();

  unmount();
  expect(next.cancel).toHaveBeenCalledOnce();
  expect(mic.cancelListening).toHaveBeenCalledOnce();
});

test('the host retires microphones started directly by plugins without a composer', () => {
  function microphone(name: string): STTProvider {
    let listening = false;
    return {
      id: 'mic',
      name,
      isSupported: true,
      get state() {
        return listening ? 'listening' : 'idle';
      },
      transcript: '',
      startListening: () => {
        listening = true;
      },
      stopListening: vi.fn(() => {
        listening = false;
      }),
      subscribe: () => () => {},
    };
  }
  const legacy = microphone('Legacy microphone');
  const next = microphone('Batch microphone');
  next.cancelListening = vi.fn();
  voiceRegistry.registerSTT(legacy);
  const { unmount } = renderHook(useTTS, { wrapper: VoiceProviderContext });
  legacy.startListening();
  act(() => {
    voiceRegistry.registerSTT(next);
  });
  expect(legacy.state).toBe('idle');
  next.startListening();
  unmount();
  expect(next.cancelListening).toHaveBeenCalledOnce();
  expect(next.stopListening).not.toHaveBeenCalled();
});
