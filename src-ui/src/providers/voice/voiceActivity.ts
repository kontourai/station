import type { STTOptions } from '@kontourai/station-sdk';

// Browser recognition reports speech boundaries. Recorded input also exposes
// the RMS level already measured for silence detection.
export interface CallInputOptions extends STTOptions {
  onActivity?: (activity: boolean | number) => void;
}

// One analyser shares the recording stream. No second microphone request or
// audio output. Undefined where the device cannot analyse audio; a context
// that never runs reports nothing.
export function watchLevel(
  stream: MediaStream,
  onLevel: (level: number) => void,
): (() => void) | undefined {
  if (typeof AudioContext === 'undefined') return;
  let context: AudioContext | undefined;
  try {
    const audio = new AudioContext();
    context = audio;
    const source = audio.createMediaStreamSource(stream);
    const analyser = audio.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      if (audio.state !== 'running') return;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += value * value;
      onLevel(Math.sqrt(sum / samples.length));
    }, 100);
    return () => {
      clearInterval(timer);
      source.disconnect();
      void audio.close().catch(() => {});
    };
  } catch {
    void context?.close().catch(() => {});
  }
}

// Devices without a running AudioContext retain Done speaking.
export function watchSpeechEnd(
  stream: MediaStream,
  finish: () => void,
  onActivity?: CallInputOptions['onActivity'],
) {
  let voiced = 0;
  let quiet = 0;
  let ended = false;
  return watchLevel(stream, (level) => {
    if (ended) return;
    onActivity?.(level);
    if (level > 0.025) {
      voiced++;
      quiet = 0;
    } else if (voiced >= 3 && ++quiet >= 12) {
      ended = true;
      finish();
    } else if (voiced < 3) voiced = 0;
  });
}
