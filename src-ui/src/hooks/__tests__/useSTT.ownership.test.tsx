// @vitest-environment jsdom
/**
 * One dictation provider serves every composer on screen. The composer that
 * started listening is the one its transcript belongs to: a start composer's
 * dictation must not also land in the open chat's draft (and the reverse).
 */
import type { STTProvider, STTState } from '@kontourai/station-sdk';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { useSTT } from '../useSTT';

class FakeSTT implements STTProvider {
  readonly id = 'fake';
  readonly name = 'Fake';
  readonly isSupported = true;
  state: STTState = 'idle';
  transcript = '';
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private emit() {
    for (const fn of this.listeners) fn();
  }
  startListening() {
    if (this.state === 'listening' || this.state === 'transcribing') return;
    this.state = 'listening';
    this.transcript = '';
    this.emit();
  }
  transcribe() {
    this.state = 'transcribing';
    this.emit();
  }
  stopListening() {
    this.state = 'idle';
    this.emit();
  }
  /** A finished utterance, as a provider reports it. */
  finish(text: string) {
    this.transcript = text;
    this.state = 'idle';
    this.emit();
  }
}

const provider = vi.hoisted(() => ({ current: null as STTProvider | null }));
vi.mock('../../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => ({
    activeSTT: provider.current,
    dictationStatus: 'ready',
  }),
  useOptionalVoiceProviderContext: () => ({
    activeSTT: provider.current,
    dictationStatus: 'ready',
  }),
}));

afterEach(cleanup);

function renderTwoComposers() {
  const start = renderHook(useSTT);
  const chat = renderHook(useSTT);
  return {
    get start() {
      return start.result.current;
    },
    get chat() {
      return chat.result.current;
    },
    closeStart: start.unmount,
    closeChat: chat.unmount,
  };
}

describe('useSTT dictation ownership', () => {
  test('before anyone starts listening every composer reads the provider', () => {
    const stt = new FakeSTT();
    provider.current = stt;
    stt.state = 'error';
    const seen = renderTwoComposers();
    expect(seen.start.state).toBe('error');
    expect(seen.chat.state).toBe('error');
  });

  test('the transcript goes only to the composer that started listening', () => {
    const stt = new FakeSTT();
    provider.current = stt;
    const seen = renderTwoComposers();

    act(() => seen.start.startListening());
    expect(seen.start.state).toBe('listening');
    expect(seen.chat.state).toBe('idle');

    act(() => stt.finish('fix the build'));
    expect(seen.start.transcript).toBe('fix the build');
    expect(seen.chat.transcript).toBe('');

    // The other composer takes the mic: now it alone hears.
    act(() => seen.chat.startListening());
    act(() => stt.finish('and the tests'));
    expect(seen.chat.transcript).toBe('and the tests');
    expect(seen.start.transcript).toBe('');
  });

  test('a second composer cannot take a pending transcript or stop the next owner', () => {
    const stt = new FakeSTT();
    provider.current = stt;
    const seen = renderTwoComposers();
    act(() => seen.start.startListening());
    const staleStop = seen.start.stopListening;
    act(() => stt.transcribe());
    act(() => seen.chat.startListening());
    act(() => stt.finish('private draft'));
    expect(seen.start.transcript).toBe('private draft');
    expect(seen.chat.transcript).toBe('');

    act(() => seen.chat.startListening());
    act(staleStop);
    expect(stt.state).toBe('listening');
  });

  test('plugin dictation stays out of both drafts before and after a chat capture', () => {
    const stt = new FakeSTT();
    provider.current = stt;
    const seen = renderTwoComposers();
    function dictateOutsideChat() {
      act(() => stt.startListening());
      act(() => stt.finish('meeting notes'));
      expect(seen.start.transcript).toBe('');
      expect(seen.chat.transcript).toBe('');
    }
    dictateOutsideChat();
    act(() => seen.chat.startListening());
    act(() => stt.finish('chat question'));
    expect(seen.chat.transcript).toBe('chat question');
    dictateOutsideChat();
  });

  test('a composer that closes takes its dictation with it', () => {
    const stt = new FakeSTT();
    provider.current = stt;
    const stop = vi.spyOn(stt, 'stopListening');
    const seen = renderTwoComposers();
    act(() => seen.start.startListening());
    act(() => stt.finish('fix the build'));
    seen.closeStart();
    expect(seen.chat.transcript).toBe('');
    expect(seen.chat.state).toBe('idle');

    // One that closes mid-dictation stops the mic rather than leaving it
    // running for whichever composer is still on screen.
    act(() => seen.chat.startListening());
    seen.closeChat();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

test('a new owner cannot take over a non-cancellable recording', () => {
  const stt = new FakeSTT();
  provider.current = stt;
  const seen = renderTwoComposers();
  act(() => seen.start.startListening());
  act(() => seen.chat.startListening());
  act(() => stt.finish('private draft'));
  expect(seen.start.transcript).toBe('private draft');
  expect(seen.chat.transcript).toBe('');
});
