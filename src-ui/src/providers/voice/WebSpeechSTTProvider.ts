/**
 * WebSpeechSTTProvider — STTProvider backed by the Web Speech API.
 */
import type { STTProvider, STTState } from '@kontourai/station-sdk';
import { ListenerManager } from '@kontourai/station-sdk';

import type { CallInputOptions } from './voiceActivity';

// What each recognizer error needs from the person. Anything else keeps the
// generic line.
const RECOGNITION_FAILURES: Record<string, string> = {
  'not-allowed':
    'Microphone permission was denied. Allow microphone access and try again.',
  'service-not-allowed':
    'This browser does not allow speech recognition. Choose another input service in Voice settings.',
  network:
    'The browser’s speech service could not be reached. Check the connection and try again.',
  'no-speech': 'No speech detected. Try again.',
  'audio-capture':
    'No microphone was found. Check the input device and try again.',
  'language-not-supported':
    'The browser’s speech service does not support this language.',
};

interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: () => void;
  onspeechstart: () => void;
  onspeechend: () => void;
  onresult: (event: SpeechRecognitionEvent) => void;
  onerror: (event?: { error?: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}

function recognitionConstructor() {
  const browser: Window & {
    SpeechRecognition?: new () => Recognizer;
    webkitSpeechRecognition?: new () => Recognizer;
  } = window;
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

class WebSpeechSTTProvider extends ListenerManager implements STTProvider {
  readonly id = 'webspeech';
  readonly name = 'WebSpeech (Browser)';

  private _state: STTState = 'idle';
  private _transcript = '';
  private _rec: Recognizer | null = null;
  private _generation = 0;
  private _errorMessage: string | undefined;

  get isSupported(): boolean {
    return this.unsupportedReason === undefined;
  }

  get unsupportedReason(): string | undefined {
    // Asked first: a page served over plain HTTP from another computer has no
    // `navigator.mediaDevices` either, and that is not the browser's limit.
    if (window.isSecureContext === false) {
      return 'Microphone input needs a secure connection. Open Station over HTTPS.';
    }
    if (!recognitionConstructor()) {
      return 'This browser has no speech recognition. Choose another input service in Voice settings.';
    }
    if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      return 'Microphone capture is unavailable in this browser.';
    }
    return undefined;
  }

  get errorMessage(): string | undefined {
    return this._errorMessage;
  }

  get state(): STTState {
    return this._state;
  }
  get transcript(): string {
    return this._transcript;
  }

  startListening(opts?: CallInputOptions): void {
    const SpeechRec = recognitionConstructor();
    if (!SpeechRec || !this.isSupported) return;

    this.cancelListening();
    const generation = this._generation;
    this._setState('listening');

    // WebViews require an explicit permission request before recognition.
    void navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        for (const track of stream.getTracks()) track.stop();
        if (generation !== this._generation) return;
        try {
          this.startRecognizer(new SpeechRec(), opts);
        } catch {
          this._setError('The microphone could not start. Try again.');
        }
      })
      .catch((error: unknown) => {
        if (generation !== this._generation) return;
        this._setError(
          error instanceof DOMException && error.name === 'NotAllowedError'
            ? 'Microphone permission was denied. Allow microphone access and try again.'
            : 'Microphone input is unavailable. Check browser support and permissions.',
        );
      });
  }

  private startRecognizer(rec: Recognizer, opts?: CallInputOptions) {
    this._rec = rec;
    rec.continuous = opts?.continuous ?? false;
    rec.interimResults = opts?.interimResults ?? false;
    if (opts?.lang) rec.lang = opts.lang;
    rec.onstart = () => {
      if (this._rec === rec) this._setState('listening');
    };
    rec.onspeechstart = () => {
      if (this._rec === rec) opts?.onActivity?.(true);
    };
    rec.onspeechend = () => {
      if (this._rec === rec) opts?.onActivity?.(false);
    };
    rec.onresult = ({ results }) => {
      if (this._rec !== rec) return;
      const text = Array.from(results, (result) => result[0].transcript)
        .join(' ')
        .trim();
      if (text) {
        this._transcript = text;
        this._notify();
      }
    };
    rec.onerror = (event) => {
      if (this._rec === rec)
        this._setError(
          RECOGNITION_FAILURES[event?.error ?? ''] ??
            'Speech recognition failed. Try the microphone again.',
        );
    };
    rec.onend = () => {
      if (this._rec !== rec) return;
      this._rec = null;
      if (this._state === 'listening') this._setState('idle');
    };
    rec.start();
  }

  stopListening(): void {
    if (!this._rec) {
      if (this._state === 'listening') this.cancelListening();
      return;
    }
    // A normal stop still delivers the recognizer's final result.
    this._rec.stop();
  }

  cancelListening(): void {
    this._generation++;
    const rec = this._rec;
    this._rec = null;
    rec?.abort();
    this._transcript = '';
    this._errorMessage = undefined;
    this._setState('idle');
  }

  destroy(): void {
    this._clearListeners();
    this.cancelListening();
  }

  // The error stays until the next attempt or a cancel, so its sentence can
  // be read; a timed reset showed it for a second and a half.
  private _setError(message: string): void {
    this.cancelListening();
    this._errorMessage = message;
    this._setState('error');
  }

  private _setState(s: STTState): void {
    this._state = s;
    this._notify();
  }
}

export const webSpeechSTTProvider = new WebSpeechSTTProvider();
