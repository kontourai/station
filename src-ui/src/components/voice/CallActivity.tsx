import { useSyncExternalStore } from 'react';
import './CallActivity.css';

type InputActivity = boolean | number[];

// Keep only the last few seconds of levels. The recorder supplies ten per second.
const bars = Array.from({ length: 56 }, (_, i) => i);

// Limit level updates to the waveform, including when the user switches
// between the panel and the strip during an utterance.
export class CallMeter {
  private samples: InputActivity = false;
  private readonly listeners = new Set<() => void>();
  read = () => this.samples;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  report = (sample: number | boolean) => {
    const previous = this.samples;
    this.samples =
      typeof sample === 'boolean'
        ? sample
        : [
            ...(Array.isArray(previous) ? previous.slice(1 - bars.length) : []),
            sample,
          ];
    for (const listener of this.listeners) listener();
  };
}

export function CallActivity({
  state,
  meter,
  compact,
}: {
  state: string;
  meter: CallMeter;
  compact: boolean;
}) {
  const input = useSyncExternalStore(meter.subscribe, meter.read);
  if (state === 'setup' || state === 'review' || state === 'paused')
    return null;
  const listening = state === 'listening';
  const waiting = !listening && state !== 'speaking';
  const levels = listening && Array.isArray(input) ? input : [];
  const active = state === 'speaking' || (listening && input === true);
  const count = waiting ? 3 : compact ? 5 : bars.length;
  const mode = waiting ? 'pending' : active ? 'pulse' : 'level';
  return (
    <div className="call-activity" data-mode={mode} aria-hidden="true">
      {bars.slice(0, count).map((index) => {
        const level = levels[levels.length - count + index] ?? 0;
        const height = active
          ? 0.28 + 0.6 * Math.sin(index * 1.83) ** 2
          : Math.min(1, Math.sqrt(level * 5));
        return (
          <span
            key={index}
            style={waiting ? undefined : { height: `${height * 100}%` }}
          />
        );
      })}
    </div>
  );
}
