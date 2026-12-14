import * as client from '@kontourai/station-sdk/client';

// The SDK comes from the running Station. A standalone build can resolve
// older declarations, so check the host export before requesting devices.
const transcribeAudio =
  'transcribeAudio' in client && typeof client.transcribeAudio === 'function'
    ? client.transcribeAudio
    : undefined;
export const supportsSpeech = !!transcribeAudio;

export interface Clip {
  source: string;
  offset: number;
  audio: Blob;
}
export interface Line {
  clip: Clip;
  start: number;
  text: string;
}

export function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export async function recognize(
  apiBase: string,
  clip: Clip,
  signal: AbortSignal,
): Promise<Line[]> {
  if (!transcribeAudio) throw new Error('Update Station to use Local speech.');
  const result = await transcribeAudio(apiBase, clip.audio, { signal });
  if (result.status === 'failed') throw new Error(result.message);
  if (result.status === 'unavailable') {
    throw new Error(
      result.reason === 'needs-consent'
        ? 'Ask your Station operator to install the Local speech tools and model.'
        : `Local speech is unavailable on ${result.platform}.`,
    );
  }
  const lines: Line[] = [];
  for (const segment of result.segments) {
    const text = segment.text.trim();
    if (text) lines.push({ clip, start: segment.startMs, text });
  }
  return lines;
}

export interface Recording {
  inputs: ReadonlyMap<string, MediaStreamTrack>;
  stop: () => void;
  pause: (paused: boolean) => void;
}

// MediaRecorder timeslices share a container header. Finish each file before
// sending it to the decoder, and keep the device tracks open across files.
export async function recordMeeting(options: {
  shared: boolean;
  rolling: boolean;
  signal: AbortSignal;
  onClip: (clip: Clip) => void;
  onEnd: (reason?: string) => void;
}): Promise<Recording> {
  const { signal } = options;
  const tracks: MediaStreamTrack[] = [];
  const inputs = new Map<string, MediaStreamTrack>();
  const recorders = new Set<MediaRecorder>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let paused = false;
  let start = 0;
  let elapsed = 0;
  let endReason: string | undefined;

  function stop(reason?: string) {
    if (stopped) return;
    stopped = true;
    endReason = reason;
    signal.removeEventListener('abort', cancel);
    clearTimeout(timer);
    clearTimeout(limit);
    for (const recorder of recorders) {
      if (recorder.state !== 'inactive') recorder.stop();
    }
    for (const track of tracks) track.stop();
    if (!recorders.size && !signal.aborted) options.onEnd(reason);
  }
  function cancel() {
    stop();
  }

  function take(stream: MediaStream, source: string) {
    if (signal.aborted || stopped) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error('Recording canceled.');
    }
    tracks.push(...stream.getTracks());
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') {
      throw new Error(
        `No ${source} audio. Share a tab or screen with audio enabled, or choose microphone only.`,
      );
    }
    inputs.set(source, track);
    for (const item of stream.getTracks())
      item.onended = () => stop(`${source} sharing ended.`);
  }

  function begin() {
    start = performance.now();
    const offset = elapsed;
    for (const [source, track] of inputs) {
      const recorder = new MediaRecorder(new MediaStream([track]), {
        audioBitsPerSecond: 48000,
      });
      const parts: Blob[] = [];
      let bytes = 0;
      recorder.ondataavailable = ({ data }) => {
        if (!data.size || signal.aborted) return;
        parts.push(data);
        bytes += data.size;
        if (bytes >= 31 * 1024 * 1024)
          stop('Recording reached the upload limit.');
      };
      recorder.onerror = () =>
        stop('Recorder failed. Check each available track before saving.');
      recorder.onstop = () => {
        recorders.delete(recorder);
        if (signal.aborted) return;
        if (bytes)
          options.onClip({
            source,
            offset,
            audio: new Blob(parts, { type: recorder.mimeType }),
          });
        else if (!stopped) {
          stop('Recorder returned no audio.');
          return;
        } else endReason = 'Recorder returned no audio.';
        if (stopped && !recorders.size) options.onEnd(endReason);
        else if (!stopped && recorder === current.get(source))
          stop('Recorder stopped unexpectedly.');
      };
      recorder.start(1000);
      current.set(source, recorder);
      recorders.add(recorder);
    }
    timer = setTimeout(
      () => {
        if (stopped || paused) return;
        finishPart();
        try {
          begin();
        } catch {
          stop('Could not continue recording.');
        }
      },
      options.rolling ? 30_000 : 15 * 60_000,
    );
  }
  const current = new Map<string, MediaRecorder>();
  function finishPart() {
    clearTimeout(timer);
    elapsed += performance.now() - start;
    for (const recorder of current.values()) {
      if (recorder.state !== 'inactive') recorder.stop();
    }
    current.clear();
  }
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (options.shared) {
      take(
        await navigator.mediaDevices.getDisplayMedia({
          audio: true,
          video: true,
        }),
        'Call',
      );
    }
    take(
      await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true },
      }),
      'Mic',
    );
    begin();
    limit = setTimeout(
      () => stop('Four-hour recording limit reached.'),
      4 * 60 * 60_000,
    );
    return {
      inputs,
      stop: () => stop(),
      pause(value) {
        if (stopped || paused === value) return;
        paused = value;
        for (const track of inputs.values()) track.enabled = !paused;
        if (paused) finishPart();
        else {
          try {
            begin();
          } catch {
            stop('Could not resume recording.');
          }
        }
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
