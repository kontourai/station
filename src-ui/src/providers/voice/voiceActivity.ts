// One analyser shares the recording stream. No second microphone request or
// audio output. Devices without a running AudioContext retain Done speaking.
export function watchSpeechEnd(stream: MediaStream, finish: () => void) {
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
    let voiced = 0;
    let quiet = 0;
    const timer = setInterval(() => {
      if (audio.state !== 'running') return;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += value * value;
      if (Math.sqrt(sum / samples.length) > 0.025) {
        voiced++;
        quiet = 0;
      } else if (voiced >= 3 && ++quiet >= 12) {
        clearInterval(timer);
        finish();
      } else if (voiced < 3) voiced = 0;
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
