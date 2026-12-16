/**
 * WebSpeechSTTProvider — STTProvider backed by the Web Speech API.
 */
import type { STTProvider, STTState } from '@kontourai/station-sdk';
import { ListenerManager } from '@kontourai/station-sdk';

import type { CallInputOptions } from './voiceActivity';

const ERROR_RESET_MS = 1500;

class WebSpeechSTTProvider extends ListenerManager implements STTProvider {
  readonly id = 'webspeech';
  readonly name = 'WebSpeech (Browser)';

  private _state: STTState = 'idle';
  private attempt = 0;
  private _transcript = '';
  private _rec: any = null;
  private _errorMessage: string | undefined;
  private _errorTimer: ReturnType<typeof setTimeout> | null = null;

  get isSupported(): boolean {
    return this.unsupportedReason === undefined;
  }

  get unsupportedReason(): string | undefined {
    const win = window as any;
    if (!(win.SpeechRecognition ?? win.webkitSpeechRecognition)) {
      return 'Speech recognition is unavailable in this browser.';
    }
    if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      return 'Microphone capture is unavailable in this browser.';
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
    const win = window as any;
    const SpeechRec = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!SpeechRec || !this.isSupported) return;

    this.cancelListening();
    const attempt = this.attempt;
    this._errorMessage = undefined;
    this._setState('listening');

    // Request mic permission explicitly — required in WebViews / mobile
    const startRec = () => {
      if (this.attempt !== attempt) return;
      const rec = new SpeechRec();
      rec.continuous = opts?.continuous ?? false;
      rec.interimResults = opts?.interimResults ?? false;
      if (opts?.lang) rec.lang = opts.lang;

      rec.onstart = () => {
        if (this.attempt === attempt) this._setState('listening');
      };

      rec.onspeechstart = () => {
        if (this._rec === rec) opts?.onActivity?.(true);
      };
      rec.onspeechend = () => {
        if (this._rec === rec) opts?.onActivity?.(false);
      };

      rec.onresult = (e: any) => {
        if (this.attempt !== attempt) return;
        const t = Array.from(e.results as any[])
          .map((r: any) => r[0].transcript)
          .join(' ')
          .trim();
        if (t) {
          this._transcript = t;
          this._notify();
        }
      };

      rec.onerror = (e: any) => {
        if (this.attempt !== attempt) return;
        console.warn('[STT] SpeechRecognition error:', e?.error ?? e);
        this._setError('Speech recognition failed. Try the microphone again.');
      };

      rec.onend = () => {
        if (this.attempt !== attempt) return;
        this._rec = null;
        // Don't override an error state that hasn't expired yet
        if (this._state === 'listening') this._setState('idle');
      };

      this._rec = rec;
      try {
        rec.start();
      } catch (err) {
        console.warn('[STT] Failed to start:', err);
        this._setError('The microphone could not start. Try again.');
      }
    };

    // Ensure mic permission before starting — getUserMedia triggers the prompt
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((stream) => {
          // Got permission — stop the stream immediately, SpeechRecognition manages its own
          stream.getTracks().forEach((t) => t.stop());
          startRec();
        })
        .catch((err) => {
          if (this.attempt !== attempt) return;
          console.warn('[STT] Mic permission denied:', err);
          this._setError(
            err instanceof DOMException && err.name === 'NotAllowedError'
              ? 'Microphone permission was denied. Allow microphone access and try again.'
              : 'Microphone input is unavailable. Check browser support and permissions.',
          );
        });
    }
  }

  stopListening(): void {
    this._clearErrorTimer();
    if (!this._rec) {
      if (this._state === 'listening') this.cancelListening();
      return;
    }
    this._rec.stop();
  }

  cancelListening(): void {
    this.attempt++;
    this._clearErrorTimer();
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
