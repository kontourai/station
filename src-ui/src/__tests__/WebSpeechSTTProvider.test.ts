/**
 * @vitest-environment jsdom
 *
 * WebSpeechSTTProvider — unit tests for the state machine and error recovery.
 *
 * SpeechRecognition is mocked as a controllable event emitter so tests can
 * drive state transitions without real microphone access.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---- SpeechRecognition mock ------------------------------------------------
type RecognitionHandler = ((e?: any) => void) | null;

interface MockRec {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: RecognitionHandler;
  onspeechstart?: () => void;
  onspeechend?: () => void;
  onresult: RecognitionHandler;
  onerror: RecognitionHandler;
  onend: RecognitionHandler;
  start: () => void;
  stop: () => void;
  abort: () => void;
  // Test helpers
  _fireStart(): void;
  _fireResult(transcript: string): void;
  _fireError(error?: string): void;
  _fireEnd(): void;
}

function makeMockRec(): MockRec {
  const rec: MockRec = {
    continuous: false,
    interimResults: false,
    lang: '',
    onstart: null,
    onresult: null,
    onerror: null,
    onend: null,
    start: vi.fn(),
    stop: vi.fn(),
    abort: vi.fn(),
    _fireStart() {
      rec.onstart?.();
    },
    _fireResult(transcript: string) {
      rec.onresult?.({
        results: [{ 0: { transcript }, length: 1 }],
      });
    },
    _fireError(error?: string) {
      rec.onerror?.(error ? { error } : undefined);
    },
    _fireEnd() {
      rec.onend?.();
    },
  };
  return rec;
}

// ---- Test setup ------------------------------------------------------------

// We import the provider fresh in each test by resetting the module registry
// so the singleton doesn't bleed state between tests.

let lastRec: MockRec | null = null;
const SpeechRecognitionMock = vi.fn(function MockSpeechRecognition() {
  lastRec = makeMockRec();
  return lastRec;
});

beforeEach(() => {
  vi.useFakeTimers();
  lastRec = null;
  vi.stubGlobal('window', { SpeechRecognition: SpeechRecognitionMock });
  vi.stubGlobal('navigator', {});
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(() => Promise.resolve({ getTracks: () => [] })),
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Import AFTER setting up window so isSupported is computed correctly
async function getProvider() {
  // Force re-import to get a clean singleton per test.
  // With vitest we use vi.resetModules + dynamic import.
  vi.resetModules();
  const mod = await import('../providers/voice/WebSpeechSTTProvider');
  return mod.webSpeechSTTProvider;
}

async function startProvider(p: Awaited<ReturnType<typeof getProvider>>) {
  p.startListening();
  await Promise.resolve();
}

// ---- Tests -----------------------------------------------------------------

describe('WebSpeechSTTProvider', () => {
  it('releases a late microphone grant without starting a canceled recording', async () => {
    const p = await getProvider();
    const stop = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
      },
    });
    p.startListening();
    p.cancelListening();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledOnce();
    expect(lastRec).toBeNull();
    expect(p.state).toBe('idle');
  });

  describe('initial state', () => {
    it('starts idle with empty transcript', async () => {
      const p = await getProvider();
      expect(p.state).toBe('idle');
      expect(p.transcript).toBe('');
    });

    it('isSupported when SpeechRecognition exists on window', async () => {
      const p = await getProvider();
      expect(p.isSupported).toBe(true);
    });

    it('is unsupported up front when microphone capture is unavailable', async () => {
      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        configurable: true,
        value: undefined,
      });
      const p = await getProvider();

      expect(p.isSupported).toBe(false);
      expect(p.unsupportedReason).toContain('Microphone capture');
      await startProvider(p);
      expect(lastRec).toBeNull();
    });

    it('names the insecure connection when plain HTTP removed microphone capture', async () => {
      // A browser on another computer's http:// address has neither a secure
      // context nor `navigator.mediaDevices`.
      vi.stubGlobal('window', {
        SpeechRecognition: SpeechRecognitionMock,
        isSecureContext: false,
      });
      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        configurable: true,
        value: undefined,
      });
      const p = await getProvider();

      expect(p.isSupported).toBe(false);
      expect(p.unsupportedReason).toBe(
        'Microphone input needs a secure connection. Open Station over HTTPS.',
      );
      await startProvider(p);
      expect(lastRec).toBeNull();
    });

    it('says the browser has no recognition before asking for a microphone', async () => {
      vi.stubGlobal('window', {});
      const p = await getProvider();

      expect(p.isSupported).toBe(false);
      expect(p.unsupportedReason).toBe(
        'Speech recognition is unavailable in this browser. Choose another input service in Voice settings.',
      );
    });
  });

  describe('startListening → listening', () => {
    it('transitions to listening when recognition fires onstart', async () => {
      const p = await getProvider();
      const listener = vi.fn();
      p.subscribe(listener);

      await startProvider(p);
      lastRec!._fireStart();

      expect(p.state).toBe('listening');
      expect(listener).toHaveBeenCalled();
    });

    it('reports speech boundaries only for the live recognition attempt', async () => {
      const p = await getProvider();
      const onActivity = vi.fn();
      p.startListening({ onActivity });
      await Promise.resolve();
      const first = lastRec!;
      first.onspeechstart?.();
      first.onspeechend?.();
      expect(onActivity.mock.calls).toEqual([[true], [false]]);
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
      p.cancelListening();
      await startProvider(p);
      first.onspeechstart?.();
      expect(onActivity).toHaveBeenCalledTimes(2);
    });

    it('accumulates transcript from onresult events', async () => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireResult('hello world');

      expect(p.transcript).toBe('hello world');
    });

    it('transitions to idle when recognition ends normally', async () => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireEnd();

      expect(p.state).toBe('idle');
    });
  });

  describe('error state and recovery', () => {
    it('publishes a visible permission error when capture is denied at click time', async () => {
      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: vi.fn(() =>
            Promise.reject(
              new DOMException('Permission denied', 'NotAllowedError'),
            ),
          ),
        },
      });
      const p = await getProvider();

      await startProvider(p);
      await Promise.resolve();
      await Promise.resolve();

      expect(p.state).toBe('error');
      expect(p.errorMessage).toContain('permission was denied');
      expect(lastRec).toBeNull();
    });

    it('transitions to error on onerror', async () => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireError();

      expect(p.state).toBe('error');
    });

    it('keeps the error and its sentence until the next attempt', async () => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireError();

      expect(p.state).toBe('error');
      // The sentence used to vanish after 1.5 seconds, before it could be read.
      vi.advanceTimersByTime(60_000);
      expect(p.state).toBe('error');
      expect(p.errorMessage).toBe(
        'Speech recognition failed. Try the microphone again.',
      );

      await startProvider(p);
      expect(p.state).toBe('listening');
      expect(p.errorMessage).toBeUndefined();
    });

    it.each([
      ['not-allowed', 'Microphone permission was denied.'],
      [
        'service-not-allowed',
        'This browser does not allow speech recognition.',
      ],
      ['network', 'speech service could not be reached.'],
      ['no-speech', 'No speech detected.'],
      ['audio-capture', 'No microphone was found.'],
      ['language-not-supported', 'does not support this language.'],
    ])('says what a %s recognizer failure needs', async (code, sentence) => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireError(code);

      expect(p.state).toBe('error');
      expect(p.errorMessage).toContain(sentence);
    });

    it('does not override error state when recognition fires onend', async () => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireError();
      // onend fires after onerror in some browsers
      lastRec!._fireEnd();

      expect(p.state).toBe('error'); // error state preserved
    });

    it('a new attempt after a failure listens and stays listening', async () => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireError();

      await startProvider(p);
      lastRec!._fireStart();

      vi.advanceTimersByTime(1500);
      expect(p.state).toBe('listening');
    });
  });

  it('releases a late permission grant without starting recognition after stop', async () => {
    const stop = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
      },
    });
    const p = await getProvider();
    p.startListening();
    expect(p.state).toBe('listening');
    p.stopListening();
    expect(p.state).toBe('idle');
    await Promise.resolve();
    expect(stop).toHaveBeenCalledOnce();
    expect(lastRec).toBeNull();
  });

  it('ignores recognition events after another capture takes over', async () => {
    const p = await getProvider();
    await startProvider(p);
    const previous = lastRec!;
    previous._fireStart();
    await startProvider(p);
    lastRec!._fireStart();
    previous._fireResult('discarded words');
    previous._fireEnd();
    expect(p.transcript).toBe('');
    expect(p.state).toBe('listening');
  });

  describe('stopListening', () => {
    it('calls stop on the recognition instance', async () => {
      const p = await getProvider();
      await startProvider(p);
      const rec = lastRec!;
      p.stopListening();

      expect(rec.stop).toHaveBeenCalledOnce();
      rec._fireResult('final words');
      rec._fireEnd();
      expect(p.transcript).toBe('final words');
    });

    it('keeps a failed capture visible when stopped', async () => {
      const p = await getProvider();
      await startProvider(p);
      lastRec!._fireStart();
      lastRec!._fireError();

      p.stopListening();
      vi.advanceTimersByTime(1500);
      expect(p.state).toBe('error');
    });
  });

  it('discards interim and late results when a composer cancels capture', async () => {
    const p = await getProvider();
    await startProvider(p);
    const rec = lastRec!;
    rec._fireStart();
    rec._fireResult('partial words');
    p.cancelListening();
    expect(rec.abort).toHaveBeenCalledOnce();
    expect(p.transcript).toBe('');
    rec._fireResult('late words');
    rec._fireError();
    expect(p.transcript).toBe('');
    expect(p.state).toBe('idle');
  });

  describe('destroy', () => {
    it('aborts the recognition instance', async () => {
      const p = await getProvider();
      await startProvider(p);
      const rec = lastRec!;
      p.destroy();

      expect(rec.abort).toHaveBeenCalled();
    });

    it('clears subscribers so a late recognizer event notifies nobody', async () => {
      const p = await getProvider();
      const listener = vi.fn();
      p.subscribe(listener);
      await startProvider(p);
      const rec = lastRec!;
      // The recognizer's handlers do reach subscribers while it is live...
      rec._fireStart();
      expect(listener).toHaveBeenCalled();
      listener.mockClear();

      p.destroy();
      // ...and they stay bound after destroy, so an event the aborted
      // recognizer still delivers must find no one to notify.
      rec._fireStart();
      rec._fireResult('late words');
      expect(listener).not.toHaveBeenCalled();
    });
  });
});
