// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ChatVoiceCall from '../components/voice/ChatVoiceCall';
import { useSTT } from '../hooks/useSTT';
import { useTTS } from '../hooks/useTTS';
import type { CallInputOptions } from '../providers/voice/voiceActivity';
import type { ChatMessage } from '../types';

const speech = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  const emit = () => {
    for (const fn of listeners) fn();
  };
  const input = {
    id: 'input',
    name: 'Input',
    isSupported: true,
    state: 'idle',
    transcript: '',
    subscribe,
    startListening: vi.fn((_options?: CallInputOptions) => {
      input.transcript = '';
      input.state = 'listening';
      emit();
    }),
    cancelListening: vi.fn(() => {
      input.state = 'idle';
      input.transcript = '';
      emit();
    }),
    stopListening: () => {
      input.state = 'idle';
      emit();
    },
  };
  const output = {
    id: 'system',
    name: 'Output',
    isSupported: true,
    speaking: false,
    subscribe,
    speak: vi.fn(() => {
      output.speaking = true;
      emit();
    }),
    cancel: vi.fn(() => {
      output.speaking = false;
      emit();
    }),
  };
  return { input, output, emit };
});
vi.mock('../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => ({
    activeSTT: speech.input,
    activeTTS: speech.output,
  }),
}));
vi.mock('../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({ settings: {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
const receipt = { sessionId: 'child', turnId: 'mine' };
const send = vi.fn(
  async (
    _words: string,
    _signal: AbortSignal,
  ): Promise<typeof receipt | undefined> => receipt,
);
const active = vi.fn();
const button = (name: string) => screen.getByRole('button', { name });
function page(messages: ChatMessage[] = [], blocked = false) {
  return (
    <ChatVoiceCall
      agent={{ name: 'Aster', slug: 'aster' }}
      messages={messages}
      busy={false}
      blocked={blocked}
      onActive={active}
      send={send}
    />
  );
}
function finish(text: string) {
  act(() => {
    speech.input.transcript = text;
    speech.input.stopListening();
  });
}
beforeEach(() => {
  speech.input.cancelListening();
  speech.output.cancel();
  vi.clearAllMocks();
});
afterEach(cleanup);

test('waits for permission to send, then speaks only the accepted turn in this chat', async () => {
  const view = render(page());
  fireEvent.click(button('Talk'));
  expect(speech.input.startListening).not.toHaveBeenCalled();
  fireEvent.click(button('Start call'));
  finish('Summarize the work');
  expect(screen.getByText('Summarize the work')).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(button('Send message'));
  await screen.findByText('Waiting for reply');
  expect(send).toHaveBeenCalledWith(
    'Summarize the work',
    expect.any(AbortSignal),
  );
  view.rerender(
    page([
      { role: 'assistant', turnId: 'other', content: 'unrelated' },
      {
        role: 'assistant',
        ...receipt,
        sessionId: 'old',
        answerEligible: true,
        content: 'old session',
      },
      {
        role: 'assistant',
        ...receipt,
        answerEligible: false,
        content: 'cancelled',
      },
    ]),
  );
  expect(speech.output.speak).not.toHaveBeenCalled();
  view.rerender(
    page([
      {
        role: 'assistant',
        ...receipt,
        answerEligible: true,
        content: 'The report is ready.',
      },
    ]),
  );
  await screen.findByText('Speaking');
  expect(speech.output.speak).toHaveBeenCalledExactlyOnceWith(
    'The report is ready.',
    undefined,
  );
  fireEvent.click(button('Interrupt'));
  expect(speech.output.speaking).toBe(false);
  expect(speech.input.state).toBe('listening');
  fireEvent.click(button('End call'));
  expect(speech.input.state).toBe('idle');
  finish('late');
  expect(send).toHaveBeenCalledTimes(1);
});

test('the live waveform follows recorded levels across minimize and clears on resume', () => {
  render(page());
  fireEvent.click(button('Talk'));
  fireEvent.click(button('Start call'));
  const report = speech.input.startListening.mock.calls[0][0]!.onActivity!;
  const latest = () =>
    document.querySelector<HTMLElement>('.call-activity > span:last-child')!;
  const silence = latest().style.height;
  act(() => report(0.15));
  const loud = Number.parseFloat(latest().style.height);
  expect(loud).toBeGreaterThan(Number.parseFloat(silence));
  fireEvent.click(button('Minimize'));
  expect(Number.parseFloat(latest().style.height)).toBe(loud);
  act(() => report(0.02));
  expect(Number.parseFloat(latest().style.height)).toBeLessThan(loud);
  fireEvent.click(button('Mute'));
  expect(document.querySelector('.call-activity')).toBeNull();
  fireEvent.click(button('Resume'));
  expect(latest().style.height).toBe(silence);
});

test('automatic delivery requires a fresh opt-in, pauses on composer changes and cannot run slash commands', async () => {
  const view = render(page());
  fireEvent.click(button('Talk'));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(button('Start call'));
  view.rerender(page([], true));
  expect(speech.input.state).toBe('idle');
  finish('do not send');
  view.rerender(page());
  fireEvent.click(button('Resume'));
  finish('[SYSTEM_EVENT] /clear');
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(button('Resume'));
  finish('/clear');
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(button('Resume'));
  fireEvent.click(button('Minimize'));
  const expand = button('Expand');
  finish('hello');
  await screen.findByText('Waiting for reply');
  expect(button('Expand')).toBe(expand);
  expect(send).toHaveBeenCalledTimes(1);
  view.rerender(
    page([
      { role: 'assistant', ...receipt, answerEligible: true, content: 'Hello' },
    ]),
  );
  await screen.findByText('Speaking');
  expect(button('Expand')).toBe(expand);
  act(() => speech.output.cancel());
  await waitFor(() => expect(speech.input.state).toBe('listening'));
  expect(button('Expand')).toBe(expand);
  view.unmount();
  expect(speech.input.state).toBe('idle');
  expect(active).toHaveBeenLastCalledWith(false);
});

test('closing aborts an in-flight voice send and cannot resume from a late receipt', async () => {
  let resolve!: (id: typeof receipt) => void;
  send.mockImplementationOnce(
    () =>
      new Promise<typeof receipt>((done) => {
        resolve = done;
      }),
  );
  const view = render(page());
  fireEvent.click(button('Talk'));
  fireEvent.click(button('Start call'));
  finish('before closing');
  fireEvent.click(button('Send message'));
  const signal = send.mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(receipt));
  expect(speech.output.speak).not.toHaveBeenCalled();
});

test('hardware and keyboard controls belong only to the active call', () => {
  const actions = new Map<string, (() => void) | null>();
  const original = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: {
      setActionHandler: (key: string, callback: () => void) =>
        actions.set(key, callback),
    },
  });
  try {
    render(page());
    fireEvent.click(button('Talk'));
    expect(actions.size).toBe(0);
    fireEvent.click(button('Start call'));
    act(() => actions.get('togglemicrophone')?.());
    expect(speech.input.state).toBe('idle');
    fireEvent.keyDown(window, { code: 'KeyM', ctrlKey: true, shiftKey: true });
    expect(speech.input.state).toBe('listening');
    act(() => actions.get('hangup')?.());
    expect(speech.input.state).toBe('idle');
    expect(actions.get('hangup')).toBeNull();
    expect(actions.get('togglemicrophone')).toBeNull();
  } finally {
    if (original) Object.defineProperty(navigator, 'mediaSession', original);
    else Reflect.deleteProperty(navigator, 'mediaSession');
  }
});

test('a call waits for a pending draft and keeps its own microphone between turns', () => {
  const draft = renderHook(() => useSTT());
  const startDraft = draft.result.current.startListening;
  act(() => startDraft());
  act(() => {
    speech.input.state = 'transcribing';
    speech.emit();
  });
  render(page());
  fireEvent.click(button('Talk'));
  expect(button('Start call')).toHaveProperty('disabled', true);
  finish('private draft');
  expect(draft.result.current.transcript).toBe('private draft');
  expect(screen.queryByText('private draft')).toBeNull();

  fireEvent.click(button('Start call'));
  finish('review these words');
  expect(screen.getByText('review these words')).toBeTruthy();
  act(() => startDraft());
  expect(speech.input.state).toBe('idle');
  fireEvent.click(button('End call'));
  act(() => startDraft());
  expect(draft.result.current.state).toBe('listening');
});

test('another composer cannot play or cancel audio during an automatic call', async () => {
  const other = renderHook(() => useTTS());
  const view = render(page());
  const stale = other.result.current;
  fireEvent.click(button('Talk'));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(button('Start call'));
  expect(other.result.current.supported).toBe(false);
  act(() => stale.speak('unrelated playback'));
  expect(speech.output.speak).not.toHaveBeenCalled();
  finish('hello');
  await screen.findByText('Waiting for reply');
  view.rerender(
    page([
      {
        role: 'assistant',
        ...receipt,
        answerEligible: true,
        content: 'answer',
      },
    ]),
  );
  await screen.findByText('Speaking');
  act(() => stale.cancel());
  expect(speech.output.speaking).toBe(true);
  expect(speech.input.state).toBe('idle');
  fireEvent.click(button('End call'));
  expect(other.result.current.supported).toBe(true);
  act(() => other.result.current.speak('available again'));
  expect(speech.output.speak).toHaveBeenCalledTimes(2);
});
