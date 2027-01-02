// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ChatVoiceCall from '../components/voice/ChatVoiceCall';
import { VoiceOrb } from '../components/voice/VoiceOrb';
import { ComposerVoice } from '../components/voice/voiceCallEntry';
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
    unsupportedReason: undefined as string | undefined,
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
  useOptionalVoiceProviderContext: () => null,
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
function page(messages: ChatMessage[] = [], blocked = false, busy = false) {
  return (
    <ChatVoiceCall
      agent={{ name: 'Aster', slug: 'aster' }}
      messages={messages}
      busy={busy}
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
  speech.output.isSupported = true;
  speech.input.isSupported = true;
  speech.input.unsupportedReason = undefined;
  speech.input.cancelListening();
  speech.output.cancel();
  vi.clearAllMocks();
});
afterEach(cleanup);

test('waits for permission to send, then speaks only the accepted turn in this chat', async () => {
  const view = render(page());
  fireEvent.click(button('Talk with Aster'));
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
  fireEvent.click(button('Talk with Aster'));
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
  fireEvent.click(button('Talk with Aster'));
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
  fireEvent.click(button('Talk with Aster'));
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
    fireEvent.click(button('Talk with Aster'));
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
  fireEvent.click(button('Talk with Aster'));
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
  fireEvent.click(button('Talk with Aster'));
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

// The composer's side as ConversationBody wires it: the microphone reads the
// same input service the call does.
function Composer({ fold, dictate }: { fold: boolean; dictate: () => void }) {
  const stt = useSTT();
  return (
    <ComposerVoice fold={fold} call={page()}>
      {(call) => (
        <VoiceOrb
          state={stt.state}
          supported={stt.supported}
          unsupportedReason={stt.unsupportedReason}
          onStart={dictate}
          onStop={vi.fn()}
          call={call}
        />
      )}
    </ComposerVoice>
  );
}
const composer = (fold: boolean, dictate = vi.fn()) => (
  <Composer fold={fold} dictate={dictate} />
);

test('a phone composer shows one voice control and reaches the same call from it', () => {
  const dictate = vi.fn();
  render(composer(true, dictate));
  expect(screen.queryByRole('button', { name: 'Talk with Aster' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dictate message' })).toBeNull();
  fireEvent.click(button('Voice'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Talk with Aster' }));
  expect(dictate).not.toHaveBeenCalled();
  // Choosing Talk opens the call's own consent step; nothing listens yet.
  expect(speech.input.startListening).not.toHaveBeenCalled();
  // An open call is not offered a second time from the microphone.
  expect(screen.queryByRole('button', { name: 'Voice' })).toBeNull();
  fireEvent.click(button('Start call'));
  expect(speech.input.state).toBe('listening');
  fireEvent.click(button('End call'));
  expect(speech.input.state).toBe('idle');
  fireEvent.click(button('Voice'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Dictate' }));
  expect(dictate).toHaveBeenCalledTimes(1);
});

test('a wide composer keeps Talk beside a microphone that only dictates', () => {
  const dictate = vi.fn();
  render(composer(false, dictate));
  expect(screen.queryByRole('button', { name: 'Voice' })).toBeNull();
  // An icon like the tools beside it, named and explained for a pointer.
  const talk = button('Talk with Aster');
  expect(talk.textContent).toBe('');
  expect(talk.querySelector('svg')).toBeTruthy();
  expect(talk.getAttribute('title')).toBe('Speak with Aster and hear replies');
  fireEvent.click(button('Dictate message'));
  expect(dictate).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a device that cannot capture speech says what it needs, ahead of the draft', () => {
  speech.input.isSupported = false;
  speech.input.unsupportedReason =
    'Microphone input needs a secure connection. Open Station over HTTPS.';
  render(page([], true));
  fireEvent.click(button('Talk with Aster'));
  const failure = screen.getByRole('alert');
  expect(failure.textContent).toContain("Talk can't start");
  expect(failure.textContent).toContain(
    'Microphone input needs a secure connection. Open Station over HTTPS.',
  );
  expect(
    within(failure).getByRole('link', { name: 'Voice settings' }),
  ).toBeTruthy();
  // Clearing the draft would not help, and there is no call to configure.
  expect(screen.queryByText(/Finish the pending/)).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getAllByRole('link', { name: 'Voice settings' })).toHaveLength(
    1,
  );
  expect(button('Start call')).toHaveProperty('disabled', true);
  fireEvent.click(button('Start call'));
  expect(speech.input.startListening).not.toHaveBeenCalled();
});

test('a folded call carries what it needs into the microphone menu', () => {
  speech.output.isSupported = false;
  const dictate = vi.fn();
  render(composer(true, dictate));
  fireEvent.click(button('Voice'));
  expect(
    screen.getByRole('menuitem', { name: 'Talk with Aster' }).textContent,
  ).toContain('Output cannot play replies in this browser.');
  // Dictation needs no playback, so it still runs.
  fireEvent.click(screen.getByRole('menuitem', { name: 'Dictate' }));
  expect(dictate).toHaveBeenCalledTimes(1);
});

test('a phone that cannot capture speech shows one unavailable microphone and its reason', () => {
  speech.input.isSupported = false;
  speech.input.unsupportedReason =
    'Microphone input needs a secure connection. Open Station over HTTPS.';
  const dictate = vi.fn();
  render(composer(true, dictate));
  expect(screen.queryByRole('button', { name: 'Talk with Aster' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Voice' })).toBeNull();
  fireEvent.click(button('Microphone unavailable'));
  expect(
    within(
      screen.getByRole('dialog', { name: 'Microphone unavailable' }),
    ).getByText(
      'Microphone input needs a secure connection. Open Station over HTTPS.',
    ),
  ).toBeTruthy();
  expect(dictate).not.toHaveBeenCalled();
  expect(speech.input.startListening).not.toHaveBeenCalled();
});

const answer = (turnId: string, content: string): ChatMessage => ({
  role: 'assistant',
  sessionId: 'child',
  turnId,
  answerEligible: true,
  content,
});

test('a call started during a running turn waits, reads that reply, then listens', async () => {
  const earlier = answer('earlier', 'An answer from before the call.');
  const view = render(page([earlier], false, true));
  fireEvent.click(button('Talk with Aster'));
  expect(
    screen.getByText('A reply is on its way. The call reads it, then listens.'),
  ).toBeTruthy();
  fireEvent.click(button('Start call'));
  // The call holds the audio and waits; nothing listens during the turn.
  expect(screen.getByText('Waiting for this reply')).toBeTruthy();
  expect(active).toHaveBeenLastCalledWith(true);
  expect(speech.input.startListening).not.toHaveBeenCalled();
  expect(speech.output.speak).not.toHaveBeenCalled();

  view.rerender(
    page(
      [earlier, answer('typed', 'The reply to what you typed.')],
      false,
      false,
    ),
  );
  await screen.findByText('Speaking');
  // Only the reply this turn produced: not one that was already there.
  expect(speech.output.speak).toHaveBeenCalledExactlyOnceWith(
    'The reply to what you typed.',
    undefined,
  );
  expect(speech.input.startListening).not.toHaveBeenCalled();
  act(() => speech.output.cancel());
  // Without the automatic choice, too: the call was started to talk.
  await waitFor(() => expect(speech.input.state).toBe('listening'));
  expect(send).not.toHaveBeenCalled();
});

test('a joined turn that ends with nothing to read goes on to listen', () => {
  vi.useFakeTimers();
  try {
    const earlier = answer('earlier', 'An answer from before the call.');
    const view = render(page([earlier], false, true));
    fireEvent.click(button('Talk with Aster'));
    fireEvent.click(button('Start call'));
    // Stopped, or failed: the turn is over and no new answer came.
    view.rerender(page([earlier], false, false));
    expect(speech.input.state).toBe('idle');
    act(() => vi.advanceTimersByTime(3000));
    expect(speech.input.state).toBe('listening');
    expect(speech.output.speak).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('a paused call resumes into a running turn the same way', async () => {
  const view = render(page());
  fireEvent.click(button('Talk with Aster'));
  fireEvent.click(button('Start call'));
  // A turn starts elsewhere while the call listens: it cannot send into it.
  view.rerender(page([], false, true));
  expect(speech.input.state).toBe('idle');
  expect(
    screen.getByText('The chat changed. Resume to continue.'),
  ).toBeTruthy();
  fireEvent.click(button('Resume'));
  expect(screen.getByText('Waiting for this reply')).toBeTruthy();
  expect(speech.input.state).toBe('idle');
  view.rerender(page([answer('other', 'Done.')], false, false));
  await screen.findByText('Speaking');
  expect(speech.output.speak).toHaveBeenCalledExactlyOnceWith(
    'Done.',
    undefined,
  );
});

test('speech is never sent into a running turn', () => {
  const view = render(page());
  fireEvent.click(button('Talk with Aster'));
  fireEvent.click(button('Start call'));
  finish('Summarize the work');
  expect(screen.getByText('Summarize the work')).toBeTruthy();
  view.rerender(page([], false, true));
  expect(screen.getByText('Wait for this turn to finish.')).toBeTruthy();
  expect(button('Send message')).toHaveProperty('disabled', true);
  fireEvent.click(button('Send message'));
  expect(send).not.toHaveBeenCalled();
  view.rerender(page());
  fireEvent.click(button('Send message'));
  expect(send).toHaveBeenCalledTimes(1);
});

test('a pending approval or change still holds a call back, and says so', () => {
  render(page([], true));
  fireEvent.click(button('Talk with Aster'));
  expect(
    screen.getByText(
      'Finish the pending approval or change in this chat first.',
    ),
  ).toBeTruthy();
  expect(button('Start call')).toHaveProperty('disabled', true);
  fireEvent.click(button('Start call'));
  expect(active).not.toHaveBeenCalledWith(true);
  expect(speech.input.startListening).not.toHaveBeenCalled();
});

test('a joined call still refuses spoken commands and mentions', async () => {
  const view = render(page([], false, true));
  fireEvent.click(button('Talk with Aster'));
  fireEvent.click(button('Start call'));
  view.rerender(page([answer('typed', 'Ready.')], false, false));
  await screen.findByText('Speaking');
  act(() => speech.output.cancel());
  await waitFor(() => expect(speech.input.state).toBe('listening'));
  finish('/clear');
  expect(
    screen.getByText('Use the composer for commands and mentions.'),
  ).toBeTruthy();
  fireEvent.click(button('Resume'));
  finish('ask @[m:secret]');
  expect(
    screen.getByText('Use the composer for commands and mentions.'),
  ).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

test('a call waiting on a running turn keeps the one audio owner', () => {
  const other = renderHook(() => useTTS());
  const draft = renderHook(() => useSTT());
  render(page([], false, true));
  fireEvent.click(button('Talk with Aster'));
  fireEvent.click(button('Start call'));
  expect(screen.getByText('Waiting for this reply')).toBeTruthy();
  // No other composer may dictate or read aloud over the waiting call.
  expect(other.result.current.supported).toBe(false);
  expect(draft.result.current.supported).toBe(false);
  act(() => other.result.current.speak('unrelated playback'));
  act(() => draft.result.current.startListening());
  expect(speech.output.speak).not.toHaveBeenCalled();
  expect(speech.input.startListening).not.toHaveBeenCalled();
  fireEvent.click(button('End call'));
  expect(other.result.current.supported).toBe(true);
});
