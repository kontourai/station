import { useEffect, useRef, useState } from 'react';

// Small, plugin-owned line drawings keep the bundle independent of host assets.
const icons = {
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3 M9 22h6',
  call: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2 M12 18v3 M8 21h8 M7 10v2 M10 8v6 M14 9v4 M17 10v2',
  record:
    'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  upload: 'M12 16V3 M6 9l6-6 6 6 M3 15v4q0 2 2 2h14q2 0 2-2v-4',
  download: 'M12 3v13 M6 10l6 6 6-6 M3 16v3q0 2 2 2h14q2 0 2-2v-3',
  notes:
    'M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1 M8 8h8 M8 12h8 M8 16h5',
  transcript: 'M3 6h2 M9 6h12 M3 12h2 M9 12h9 M3 18h2 M9 18h11',
  check: 'M4 12l5 5L20 6',
  arrow: 'M4 12h16 M14 6l6 6-6 6',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  pause: 'M8 5v14 M16 5v14',
  play: 'M6 4l13 8-13 8z',
  stop: 'M5 5h14v14H5z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  edit: 'M4 16L17 3l4 4L8 20l-5 1z M14 6l4 4',
  wave: 'M2 10v4 M6 7v10 M10 3v18 M14 6v12 M18 8v8 M22 10v4',
  spark: 'M10 4Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 4Z M19 2v6 M16 5h6',
};

export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      className="mn-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

export function Soundmark({ detected }: { detected: boolean }) {
  return (
    <div className="mn-soundmark" aria-hidden="true">
      <svg aria-hidden="true" viewBox="0 0 240 128" fill="none">
        <circle cx="120" cy="64" r="61" stroke="currentColor" opacity=".13" />
        <circle cx="120" cy="64" r="49" stroke="currentColor" opacity=".24" />
        <circle cx="120" cy="64" r="37" fill="currentColor" />
        <path
          stroke="currentColor"
          strokeWidth="4"
          strokeLinecap="round"
          d="M6 62v4 M14 59v10 M22 53v22 M30 58v12 M38 46v36 M46 36v56 M54 49v30 M62 55v18 M70 60v8 M170 59v10 M178 50v28 M186 43v42 M194 53v22 M202 37v54 M210 48v32 M218 56v16 M226 60v8 M234 63v2"
        />
      </svg>
      <Icon name={detected ? 'call' : 'mic'} />
    </div>
  );
}

function Level({
  track,
  source,
  paused,
}: {
  track: MediaStreamTrack;
  source: string;
  paused: boolean;
}) {
  const bars = useRef<SVGPathElement>(null);
  const [status, setStatus] = useState('Checking audio');
  useEffect(() => {
    if (paused) return;
    setStatus('Checking audio');
    let context: AudioContext | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      context = new AudioContext();
      const node = context.createAnalyser();
      context.createMediaStreamSource(new MediaStream([track])).connect(node);
      // No connection to the audio destination. Monitoring must never echo a call.
      const samples = new Float32Array(node.fftSize);
      const history = Array<number>(48).fill(0);
      let quiet = 0;
      void context.resume().catch(() => setStatus('Meter unavailable'));
      timer = setInterval(() => {
        if (context?.state !== 'running') return;
        node.getFloatTimeDomainData(samples);
        let peak = 0;
        for (const value of samples) peak = Math.max(peak, Math.abs(value));
        quiet = peak < 0.004 ? quiet + 1 : 0;
        if (!quiet) setStatus('Audio detected');
        if (quiet === 50) setStatus('No sound detected');
        history.shift();
        history.push(Math.max(1, Math.min(18, Math.sqrt(peak) * 24)));
        bars.current?.setAttribute(
          'd',
          history.map((h, i) => `M${3 + i * 6} ${20 - h}v${2 * h}`).join(' '),
        );
      }, 100);
    } catch {
      setStatus('Meter unavailable');
    }
    return () => {
      clearInterval(timer);
      void context?.close().catch(() => {});
    };
  }, [track, paused]);
  return (
    <div className="mn-level" data-channel={source}>
      <div>
        <Icon name={source === 'Mic' ? 'mic' : 'call'} />
        <strong>{source}</strong>
        <small>{paused ? 'Paused' : status}</small>
      </div>
      <svg aria-hidden="true" viewBox="0 0 288 40" preserveAspectRatio="none">
        <path
          ref={bars}
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

export function InputMeters({
  inputs,
  paused,
}: {
  inputs: ReadonlyMap<string, MediaStreamTrack>;
  paused: boolean;
}) {
  return (
    <div className="mn-meters">
      {Array.from(inputs, ([source, track]) => (
        <Level key={source} source={source} track={track} paused={paused} />
      ))}
    </div>
  );
}
