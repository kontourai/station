// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useLiveVoice } from '../useLiveVoice';

const providers = vi.hoisted(() => ({
  activeSTT: {
    id: 'station-local',
    isSupported: true,
    subscribe: () => () => {},
    state: 'idle',
    transcript: '',
    startListening: vi.fn(),
    cancelListening: vi.fn(),
  },
  activeTTS: {
    isSupported: true,
    subscribe: () => () => {},
    speaking: false,
    speak: vi.fn(),
    cancel: vi.fn(),
  },
}));
vi.mock('../../../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => providers,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
test.each(['listening', 'transcribing'])(
  'live entry leaves another composer %s undisturbed',
  (state) => {
    providers.activeSTT.state = state;
    const fail = vi.fn();
    const { result } = renderHook(() => useLiveVoice(vi.fn(), fail, vi.fn()));
    expect(result.current.handsFree).toBe(false);
    act(() => result.current.listen());
    act(() => result.current.speak('What is visible?'));
    expect(fail).toHaveBeenCalledTimes(2);
    expect(providers.activeSTT.startListening).not.toHaveBeenCalled();
    expect(providers.activeSTT.cancelListening).not.toHaveBeenCalled();
    expect(providers.activeTTS.speak).not.toHaveBeenCalled();
    expect(providers.activeTTS.cancel).not.toHaveBeenCalled();
  },
);
test('a batch recognizer still offers manual dictation', () => {
  providers.activeSTT.state = 'idle';
  const { result } = renderHook(() => useLiveVoice(vi.fn(), vi.fn(), vi.fn()));
  expect(result.current.supported).toBe(true);
  expect(result.current.handsFree).toBe(false);
  act(() => result.current.listen());
  expect(providers.activeSTT.startListening).toHaveBeenCalledOnce();
  act(() => result.current.mute());
  expect(providers.activeSTT.cancelListening).toHaveBeenCalledOnce();
});
