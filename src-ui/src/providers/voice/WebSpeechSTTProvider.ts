/**
 * WebSpeechSTTProvider — STTProvider backed by the Web Speech API.
 */
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { STTProvider, STTState } from '@kontourai/station-sdk';
import { ListenerManager } from '@kontourai/station-sdk';

import type { CallInputOptions } from './voiceActivity';

const ERROR_RESET_MS = 1500;

interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: () => void;
  onspeechstart: () => void;
  onspeechend: () => void;
  onresult: (event: SpeechRecognitionEvent) => void;
  onerror: () => void;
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
  private _errorTimer: ReturnType<typeof setTimeout> | null = null;

  get isSupported(): boolean {
    return this.unsupportedReason === undefined;
  }

  get unsupportedReason(): string | undefined {
    if (!recognitionConstructor()) {
      return `Speech recognition is unavailable ${currentDeviceNoun().location}.`;
    }
    if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      return `Microphone capture is unavailable ${currentDeviceNoun().location}.`;
    }
    if (window.isSecureContext === false) {
      return 'Microphone input requires a secure browser connection.';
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
    rec.onerror = () => {
      if (this._rec === rec)
        this._setError('Speech recognition failed. Try the microphone again.');
    };
    rec.onend = () => {
      if (this._rec !== rec) return;
      this._rec = null;
      if (this._state === 'listening') this._setState('idle');
    };
    rec.start();
  }

  stopListening(): void {
    this._clearErrorTimer();
    if (!this._rec) {
      if (this._state === 'listening') this.cancelListening();
      return;
    }
    // A normal stop still delivers the recognizer's final result.
    this._rec.stop();
  }

  cancelListening(): void {
    this._clearErrorTimer();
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

  private _setError(message: string): void {
    this.cancelListening();
    this._errorMessage = message;
    this._setState('error');
    this._errorTimer = setTimeout(() => {
      this._errorTimer = null;
      this._errorMessage = undefined;
      this._setState('idle');
    }, ERROR_RESET_MS);
  }

  private _clearErrorTimer(): void {
    if (this._errorTimer !== null) {
      clearTimeout(this._errorTimer);
      this._errorTimer = null;
    }
  }

  private _setState(s: STTState): void {
    this._state = s;
    this._notify();
  }
}

export const webSpeechSTTProvider = new WebSpeechSTTProvider();
