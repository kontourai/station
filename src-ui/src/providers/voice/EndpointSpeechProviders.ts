import { ListenerManager, type TTSProvider } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  assertClientRawEgressAllowed,
} from '@kontourai/station-sdk/client';
import { LocalSpeechSTTProvider } from './LocalSpeechSTTProvider';
import { markBuiltInSpeech } from './speechChoice';

export type SpeechModel = {
  id: string;
  task: 'automatic-speech-recognition' | 'text-to-speech';
};
export function speechOrigin(address: string) {
  const url = new URL(address);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  ) {
    throw new Error('Use an HTTPS origin or a loopback address.');
  }
  return url.origin;
}

function modelId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 256 &&
    /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(value)
  );
}

// Direct, session-only Speaches connection. Never inherit browser cookies,
// Station auth headers, redirects or the page's URL.
export class SpeechEndpoint {
  readonly origin: string;
  constructor(
    address: string,
    private scope: ApiRequestScope & { isCurrent?: () => boolean },
  ) {
    this.origin = speechOrigin(address);
  }

  private async request(path: string, signal: AbortSignal, init?: RequestInit) {
    if (this.scope.isCurrent?.() === false) throw new Error('Station changed');
    assertClientRawEgressAllowed(this.scope.apiBase, 'voice', this.scope);
    const response = await fetch(`${this.origin}/v1/${path}`, {
      ...init,
      signal,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    });
    if (!response.ok || this.scope.isCurrent?.() === false)
      throw new Error('Speech service unavailable');
    return response;
  }

  async list(catalog: boolean, signal: AbortSignal): Promise<SpeechModel[]> {
    const response = await this.request(
      catalog ? 'registry' : 'models',
      signal,
    );
    const { data } = await response.json();
    if (!Array.isArray(data)) throw new Error('Invalid model list');
    return data.filter(
      (item) =>
        modelId(item?.id) &&
        (item.task === 'automatic-speech-recognition' ||
          item.task === 'text-to-speech'),
    );
  }

  async change(
    model: SpeechModel,
    method: 'POST' | 'DELETE',
    signal: AbortSignal,
  ) {
    if (!modelId(model.id)) throw new Error('Invalid model');
    await this.request(`models/${model.id}`, signal, { method });
  }

  input(model: string, id: string) {
    const provider = new LocalSpeechSTTProvider({
      id,
      name: `${model} · ${this.origin}`,
      transcribe: async (audio, signal) => {
        const body = new FormData();
        body.append('model', model);
        body.append(
          'file',
          audio,
          `recording.${audio.type.split(';')[0].split('/')[1] || 'webm'}`,
        );
        const response = await this.request('audio/transcriptions', signal, {
          method: 'POST',
          body,
        });
        const { text } = await response.json();
        if (typeof text !== 'string') throw new Error('Invalid transcription');
        return text;
      },
    });
    return markBuiltInSpeech(provider);
  }

  output(model: string, voice: string, id: string) {
    const playback = new EndpointPlayback(
      id,
      `${model} · ${this.origin}`,
      async (input, signal) => {
        const response = await this.request('audio/speech', signal, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, voice, input, response_format: 'mp3' }),
        });
        return response.blob();
      },
    );
    return markBuiltInSpeech(playback);
  }
}

class EndpointPlayback extends ListenerManager implements TTSProvider {
  readonly isSupported = typeof Audio !== 'undefined';
  private job?: AbortController;
  private audio?: HTMLAudioElement;
  errorMessage?: string;
  constructor(
    readonly id: string,
    readonly name: string,
    private synthesize: (text: string, signal: AbortSignal) => Promise<Blob>,
  ) {
    super();
  }

  get speaking() {
    return Boolean(this.job);
  }
  speak(text: string) {
    this.cancel();
    this.errorMessage = undefined;
    const job = new AbortController();
    this.job = job;
    this._notify();
    const finish = (failed: boolean) => {
      if (this.job !== job) return;
      if (failed)
        this.errorMessage =
          'Playback failed. Check the service, model and voice.';
      this.cancel();
    };
    void this.synthesize(text, job.signal)
      .then((blob) => {
        if (job.signal.aborted) return;
        const audio = new Audio();
        this.audio = audio;
        audio.src = URL.createObjectURL(blob);
        audio.onended = () => finish(false);
        audio.onerror = () => finish(true);
        return audio.play();
      })
      .catch(() => finish(true));
  }
  cancel() {
    this.job?.abort();
    this.job = undefined;
    if (this.audio) {
      this.audio.onended = this.audio.onerror = null;
      this.audio.pause();
      URL.revokeObjectURL(this.audio.src);
      this.audio = undefined;
    }
    this._notify();
  }
}
