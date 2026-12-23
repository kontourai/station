import type { STTProvider, STTState } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  type LocalTranscriptionResult,
  StationHttpError,
  StationRequestTimeoutError,
  transcribeAudio,
} from '@kontourai/station-sdk/client';

import { captureRefused, DICTATION_REASONS } from './speechChoice';
import { type CallInputOptions, watchSpeechEnd } from './voiceActivity';

type SpeechAuthority = ApiRequestScope & { isCurrent?: () => boolean };

export interface BatchSpeechService {
  id: string;
  name: string;
  transcribe(audio: Blob, signal: AbortSignal): Promise<string>;
}

const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_RECORDING_MS = 60 * 60_000;
const FAILURE_MESSAGES: Record<
  Extract<LocalTranscriptionResult, { status: 'failed' }>['reason'],
  string
> = {
  'invalid-input':
    'Station could not decode this recording. Try recording again in a browser that supports WebM, Ogg or MP4 audio.',
  'too-long':
    'The recording exceeds the 60-minute limit. Record a shorter message.',
  timeout:
    'Local transcription timed out, including time waiting for the recognizer. Retry with a shorter recording.',
  aborted: 'Local transcription was cancelled. Record the message again.',
  'engine-error':
    'The speech recognizer failed. Check the speech tools in Voice settings, then record again.',
  busy: 'The local recognizer queue is full. Wait a few seconds, then record the message again.',
};

interface Capture {
  controller: AbortController;
  recorder?: MediaRecorder;
  stream?: MediaStream;
  timer?: ReturnType<typeof setTimeout>;
  stopWatching?: () => void;
  chunks: Blob[];
  bytes: number;
}

/** Batch dictation: recording → transcribing → one final transcript notification. */
export class LocalSpeechSTTProvider implements STTProvider {
  get id() {
    return typeof this.service === 'string' ? 'station-local' : this.service.id;
  }
  get name() {
    return typeof this.service === 'string'
      ? 'Station (local)'
      : this.service.name;
  }
  private _state: STTState = 'idle';
  private _transcript = '';
  private _errorMessage: string | undefined;
  private capture: Capture | undefined;
  private readonly listeners = new Set<() => void>();
  private destroyed = false;
  /** The Station said it cannot transcribe until its speech tools are set up. */
  needsSetup = false;

  constructor(service: BatchSpeechService);
  /** The Station authority every recording from this provider belongs to. */
  constructor(apiBase: string, scope: SpeechAuthority);
  constructor(
    private readonly service: string | BatchSpeechService,
    private readonly scope?: SpeechAuthority,
  ) {}

  /** A Station's recording has nowhere to go without current authority. */
  private get unauthorized(): boolean {
    return (
      typeof this.service === 'string' &&
      (!this.scope || this.scope.isCurrent?.() === false)
    );
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  get state(): STTState {
    return this._state;
  }
  get transcript(): string {
    return this._transcript;
  }
  get errorMessage(): string | undefined {
    return this._errorMessage;
  }
  get unsupportedReason(): string | undefined {
    if (typeof MediaRecorder === 'undefined')
      return 'MediaRecorder is unavailable. Use a browser with audio recording support, such as current Chrome, Firefox or Safari.';
    if (typeof navigator.mediaDevices?.getUserMedia !== 'function')
      return 'Microphone capture is unavailable. Open Station over HTTPS or on this computer’s loopback address in a browser with microphone support.';
    if (window.isSecureContext === false)
      return 'Microphone input requires HTTPS or this computer’s loopback address.';
    return undefined;
  }
  get isSupported(): boolean {
    return this.unsupportedReason === undefined;
  }

  startListening(opts?: CallInputOptions): void {
    // A screen can still hold this provider after its Station, preview or
    // choice went away. It must not record for a recipient no longer chosen.
    if (this.capture || this.destroyed || this.unauthorized) return;
    this._transcript = '';
    this._errorMessage = undefined;
    this.needsSetup = false;
    const refusal = captureRefused()
      ? DICTATION_REASONS.off
      : this.unsupportedReason;
    if (refusal) {
      this.fail(undefined, refusal);
      return;
    }
    if (
      typeof this.service === 'string' &&
      opts?.lang &&
      !/^en(?:-|$)/i.test(opts.lang)
    ) {
      this.fail(
        undefined,
        'Station (local) supports English only. Choose another dictation service in Voice settings.',
      );
      return;
    }
    const capture: Capture = {
      controller: new AbortController(),
      chunks: [],
      bytes: 0,
    };
    this.capture = capture;
    this.setState('listening');
    void this.record(capture, opts);
  }

  private async record(
    capture: Capture,
    opts?: CallInputOptions,
  ): Promise<void> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (this.capture !== capture) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      capture.stream = stream;
      const mimeType = [
        'audio/webm;codecs=opus',
        'audio/ogg;codecs=opus',
        'audio/mp4',
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(
        stream,
        mimeType ? { mimeType } : undefined,
      );
      capture.recorder = recorder;
      recorder.ondataavailable = (event) => {
        if (this.capture !== capture || !event.data.size) return;
        capture.bytes += event.data.size;
        if (capture.bytes > MAX_AUDIO_BYTES) {
          this.fail(
            capture,
            'The recording exceeds the 32 MiB upload limit. Record a shorter message.',
          );
          return;
        }
        capture.chunks.push(event.data);
      };
      recorder.onerror = () =>
        this.fail(
          capture,
          'Microphone recording failed. Check the input device and record again.',
        );
      recorder.onstop = () => {
        void this.transcribe(capture);
      };
      recorder.start(1000);
      if (opts?.continuous === false) {
        capture.stopWatching = watchSpeechEnd(
          stream,
          () => {
            if (this.capture === capture) this.stopListening();
          },
          opts.onActivity,
        );
      }
      capture.timer = setTimeout(
        () => this.fail(capture, FAILURE_MESSAGES['too-long']),
        MAX_RECORDING_MS,
      );
    } catch (error) {
      if (this.capture !== capture) return;
      this.fail(
        capture,
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access for Station, then try again.'
          : 'The microphone could not start. Check the input device and browser microphone permissions, then try again.',
      );
    }
  }

  stopListening(): void {
    const capture = this.capture;
    if (!capture || this._state === 'transcribing') return;
    if (!capture.recorder) {
      this.cancelListening();
      return;
    }
    this.setState('transcribing');
    try {
      capture.recorder.stop();
    } catch {
      this.fail(
        capture,
        'The microphone could not finish recording. Check the input device and record again.',
      );
    }
  }

  cancelListening(): void {
    const capture = this.capture;
    this.capture = undefined;
    if (capture) {
      this.releaseRecording(capture);
      capture.controller.abort();
    }
    this._transcript = '';
    this._errorMessage = undefined;
    this.setState('idle');
  }

  destroy(): void {
    this.destroyed = true;
    this.cancelListening();
    this.listeners.clear();
  }

  private releaseRecording(capture: Capture): void {
    clearTimeout(capture.timer);
    capture.stopWatching?.();
    capture.stopWatching = undefined;
    if (capture.recorder) {
      capture.recorder.ondataavailable = null;
      capture.recorder.onstop = null;
      capture.recorder.onerror = null;
      if (capture.recorder.state !== 'inactive') capture.recorder.stop();
    }
    capture.stream?.getTracks().forEach((track) => track.stop());
  }

  private async transcribe(capture: Capture): Promise<void> {
    if (this.capture !== capture) return;
    if (this.unauthorized) return this.cancelListening();
    this.releaseRecording(capture);
    this.setState('transcribing');
    const audio = new Blob(capture.chunks, {
      type: capture.recorder?.mimeType || capture.chunks[0]?.type,
    });
    capture.chunks = [];
    if (!audio.size) {
      this.fail(
        capture,
        'The microphone recorded no audio. Check the input device and try again.',
      );
      return;
    }
    try {
      if (typeof this.service !== 'string') {
        const text = await this.service.transcribe(
          audio,
          capture.controller.signal,
        );
        if (this.capture !== capture) return;
        this._transcript = text.trim();
        if (!this._transcript)
          return this.fail(capture, 'No speech was detected. Try again.');
        this.capture = undefined;
        this.setState('idle');
        return;
      }
      const result = await transcribeAudio(this.service, audio, {
        signal: capture.controller.signal,
        ...(this.scope && {
          requestScope: {
            apiBase: this.scope.apiBase,
            authorityKey: this.scope.authorityKey,
          },
        }),
      });
      if (this.capture !== capture) return;
      if (this.unauthorized) return this.cancelListening();
      switch (result.status) {
        case 'transcribed':
          this._transcript = result.segments
            .map((segment) => segment.text.trim())
            .filter(Boolean)
            .join(' ');
          this.capture = undefined;
          if (!this._transcript) {
            this.fail(
              undefined,
              'No speech was detected. Check the microphone and speak again.',
            );
            return;
          }
          this.setState('idle');
          return;
        case 'unavailable':
          switch (result.reason) {
            case 'needs-consent':
              this.needsSetup = true;
              this.fail(
                capture,
                'This Station is missing speech tools. Select the microphone to set up dictation.',
              );
              return;
            case 'unsupported-platform':
              this.needsSetup = true;
              this.fail(
                capture,
                `Local speech is unavailable on ${result.platform}. Select the microphone to choose another service.`,
              );
              return;
            default:
              this.fail(capture, unexpectedTranscription(result));
              return;
          }
        case 'failed':
          this.fail(
            capture,
            FAILURE_MESSAGES[result.reason] ?? FAILURE_MESSAGES['engine-error'],
          );
          return;
        default:
          this.fail(capture, unexpectedTranscription(result));
          return;
      }
    } catch (error) {
      if (this.capture !== capture) return;
      if (typeof this.service !== 'string') {
        this.fail(
          capture,
          'Speech service unavailable. Check the address, model and browser permissions.',
        );
        return;
      }
      if (this.unauthorized) return this.cancelListening();
      if (
        error instanceof StationHttpError &&
        error.code === 'feature_preview_disabled'
      )
        this.needsSetup = true;
      const message =
        error instanceof StationHttpError
          ? error.code === 'feature_preview_disabled'
            ? 'Local speech is off on this Station. Select the microphone to choose another service.'
            : error.code === 'busy'
              ? FAILURE_MESSAGES.busy
              : error.status === 401 || error.status === 403
                ? 'Station refused local transcription. Reconnect or sign in to this Station, then try again.'
                : error.code === 'upload-too-large'
                  ? 'The recording exceeds the 32 MiB upload limit. Record a shorter message.'
                  : error.code === 'invalid-input'
                    ? FAILURE_MESSAGES['invalid-input']
                    : 'Station could not transcribe this recording. Check the Station connection and retry.'
          : error instanceof StationRequestTimeoutError
            ? FAILURE_MESSAGES.timeout
            : 'Could not reach local transcription. Check the Station connection and retry.';
      this.fail(capture, message);
    }
  }

  private fail(capture: Capture | undefined, message: string): void {
    if (capture && this.capture !== capture) return;
    if (capture) {
      this.releaseRecording(capture);
      capture.controller.abort();
    }
    this.capture = undefined;
    this._errorMessage = message;
    this.setState('error');
  }
  private setState(state: STTState): void {
    this._state = state;
    this.listeners.forEach((listener) => listener());
  }
}

function unexpectedTranscription(_result: never): string {
  return 'Station returned an unsupported local speech result. Check the speech tools in Voice settings and retry.';
}
