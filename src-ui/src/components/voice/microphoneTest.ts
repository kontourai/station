import { watchLevel } from '../../providers/voice/voiceActivity';

export const MICROPHONE_TEST_MS = 10_000;
/** Below this the input is open but nothing reaches it: muted, or the wrong one. */
const SILENCE = 0.005;

export type MicrophoneTestState =
  | { status: 'idle' }
  | { status: 'starting' }
  | { status: 'recording' }
  | {
      status: 'done';
      /** Undefined when this device cannot measure sound. */
      heard: boolean | undefined;
      /** An object URL for playback here, when this device can record. */
      clip?: string;
    }
  | { status: 'error'; message: string };

function openFailure(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError')
    return 'Microphone permission was denied. Allow microphone access for Station, then test again.';
  if (name === 'NotFoundError')
    return 'No microphone was found. Connect one, then test again.';
  return 'The microphone could not start. Close other apps that use it, then test again.';
}

/**
 * Opens the microphone for a short check that stays in this page: the sound is
 * measured, kept in memory for playback, and never handed to a speech service.
 * `dispose` ends it at any point and forgets the clip.
 */
export function startMicrophoneTest(
  report: (state: MicrophoneTestState) => void,
  onLevel: (level: number) => void,
) {
  let disposed = false;
  let finished = false;
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let stopLevel: (() => void) | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let clip: string | undefined;
  let peak: number | undefined;
  const chunks: Blob[] = [];

  function release() {
    clearTimeout(limit);
    stopLevel?.();
    stopLevel = undefined;
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    for (const track of stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
  }

  function settle(state: MicrophoneTestState) {
    if (disposed || finished) return;
    finished = true;
    release();
    report(state);
  }

  function finish() {
    if (disposed || finished) return;
    const audio = new Blob(chunks, { type: recorder?.mimeType });
    if (audio.size) clip = URL.createObjectURL(audio);
    settle({
      status: 'done',
      heard: peak === undefined ? undefined : peak >= SILENCE,
      clip,
    });
  }

  function stop() {
    if (!recorder) finish();
    // Already stopping otherwise: `onstop` follows with the last of the clip.
    else if (recorder.state === 'recording') recorder.stop();
  }

  async function open() {
    report({ status: 'starting' });
    try {
      const opened = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream = opened;
      if (disposed) return release();
      for (const track of opened.getTracks())
        track.onended = () =>
          settle({
            status: 'error',
            message:
              'The microphone disconnected. Check the input device, then test again.',
          });
      stopLevel = watchLevel(opened, (level) => {
        peak = Math.max(peak ?? 0, level);
        onLevel(level);
      });
      if (typeof MediaRecorder !== 'undefined') {
        recorder = new MediaRecorder(opened);
        recorder.ondataavailable = ({ data }) => chunks.push(data);
        recorder.onstop = finish;
        recorder.onerror = () =>
          settle({
            status: 'error',
            message:
              'Recording failed. Check the input device, then test again.',
          });
        recorder.start();
      }
      limit = setTimeout(stop, MICROPHONE_TEST_MS);
      report({ status: 'recording' });
    } catch (error) {
      settle({ status: 'error', message: openFailure(error) });
    }
  }
  void open();

  return {
    stop,
    dispose() {
      disposed = true;
      release();
      if (clip) URL.revokeObjectURL(clip);
      clip = undefined;
    },
  };
}
