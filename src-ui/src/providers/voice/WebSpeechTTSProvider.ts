/**
 * WebSpeechTTSProvider — TTSProvider backed by the SpeechSynthesis API.
 */
import type { TTSOptions, TTSProvider } from '@kontourai/station-sdk';
import { ListenerManager } from '@kontourai/station-sdk';

class WebSpeechTTSProvider extends ListenerManager implements TTSProvider {
  readonly id = 'webspeech';
  readonly name = 'WebSpeech (Browser)';

  private _speaking = false;
  errorMessage?: string;
  private current?: SpeechSynthesisUtterance;

  get isSupported(): boolean {
    return 'speechSynthesis' in window;
  }

  get speaking(): boolean {
    return this._speaking;
  }

  speak(text: string, opts?: TTSOptions & { voiceURI?: string }): void {
    if (!this.isSupported) return;
    this.cancel();
    this.errorMessage = undefined;
    const utt = new SpeechSynthesisUtterance(text);
    if (opts?.voiceURI) {
      const voice = window.speechSynthesis
        .getVoices()
        .find((item) => item.voiceURI === opts.voiceURI);
      if (!voice) {
        this.errorMessage =
          'Saved voice unavailable. Choose a voice in Settings.';
        this._notify();
        return;
      }
      utt.voice = voice;
    }
    this.current = utt;
    if (opts?.lang) utt.lang = opts.lang;
    if (opts?.rate !== undefined) utt.rate = opts.rate;
    if (opts?.pitch !== undefined) utt.pitch = opts.pitch;
    if (opts?.volume !== undefined) utt.volume = opts.volume;
    const finish = () => {
      if (this.current !== utt) return;
      this.current = undefined;
      this._speaking = false;
      this._notify();
    };
    utt.onend = finish;
    utt.onerror = () => {
      if (this.current !== utt) return;
      this.errorMessage = 'Playback failed. Check the selected voice.';
      finish();
    };
    this._speaking = true;
    this._notify();
    window.speechSynthesis.speak(utt);
  }

  cancel(): void {
    this.current = undefined;
    window.speechSynthesis?.cancel();
    if (this._speaking) {
      this._speaking = false;
      this._notify();
    }
  }

  destroy(): void {
    this.cancel();
    this._clearListeners();
  }
}

export const webSpeechTTSProvider = new WebSpeechTTSProvider();
