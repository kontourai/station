import { useMemo, useState } from 'react';
import type { ReplayFrame } from '../../hooks/orchestration/replay/tape';
import type { ConversationTimelineLandmark } from '../../hooks/orchestration/replay/timeline';
import { formatDuration } from '../../utils/relativeTime';
import { Button } from '../Button';
import { CodeGlyph, MessageGlyph } from '../icons/Glyph';

interface Span {
  name: string;
  start: number;
  end?: number;
  frame: number;
  result?: string;
  tool?: boolean;
}

// The next prompt can be hours later. Only a matching terminal event ends a span.
function spans(
  frames: readonly ReplayFrame[],
  turn: ConversationTimelineLandmark,
) {
  const first = frames[turn.startFrame]!;
  const root: Span = {
    name: turn.label,
    start: first.atMs,
    frame: turn.endFrame,
  };
  const rows = [root];
  const pending = new Map<string, Span>();
  for (let i = turn.startFrame; i <= turn.endFrame; i++) {
    const frame = frames[i]!;
    if (frame.kind !== 'runtime') continue;
    const e = frame.event;
    if (e.turnId !== turn.turnId) continue;
    if (e.method === 'turn.completed' || e.method === 'turn.aborted') {
      root.end = frame.atMs;
      if (e.method === 'turn.aborted') root.result = 'Stopped';
    }
    if (e.method === 'tool.started') {
      const row: Span = {
        name: e.toolName,
        start: frame.atMs,
        frame: i,
        tool: true,
      };
      pending.set(e.toolCallId, row);
      rows.push(row);
    }
    if (e.method === 'tool.completed') {
      const row = pending.get(e.toolCallId);
      if (!row) continue;
      pending.delete(e.toolCallId);
      row.frame = i;
      if (e.status !== 'unresolved') row.end = frame.atMs;
      if (e.status === 'error') row.result = 'Failed';
      if (e.status === 'cancelled') row.result = 'Stopped';
    }
  }
  return rows;
}

function elapsed(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : formatDuration(ms);
}

export function SessionOutline({
  frames,
  turns,
  active,
  seek,
  seekFrame,
}: {
  frames: readonly ReplayFrame[];
  turns: readonly ConversationTimelineLandmark[];
  active: number;
  seek: (index: number) => void;
  seekFrame: (frame: number) => void;
}) {
  const [mode, setMode] = useState<'outline' | 'timing'>();
  const [shown, setShown] = useState(12);
  const turn = turns[active];
  const rows = useMemo(
    () => (mode === 'timing' && turn ? spans(frames, turn) : []),
    [mode, frames, turn],
  );
  const start = rows[0]?.start ?? 0;
  const range = rows.reduce(
    (max, row) =>
      Math.max(max, (row.end ?? row.start) - start, row.start - start),
    1,
  );
  const offset = Math.max(0, Math.min(active - 4, turns.length - 9));
  return (
    <div className="session-outline">
      <div className="session-outline__controls">
        <Button
          aria-pressed={mode === 'outline'}
          onClick={() => setMode(mode === 'outline' ? undefined : 'outline')}
        >
          Outline
        </Button>
        <Button
          aria-pressed={mode === 'timing'}
          disabled={!turn}
          onClick={() => setMode(mode === 'timing' ? undefined : 'timing')}
        >
          Timing
        </Button>
      </div>
      {mode === 'outline' && (
        <ol aria-label="Conversation turns" start={offset + 1}>
          {turns.slice(offset, offset + 9).map((t, i) => (
            <li key={t.startFrame}>
              <Button
                aria-label={`Turn ${offset + i + 1} ${t.label}`}
                aria-current={active === offset + i ? 'step' : undefined}
                onClick={() => seek(offset + i)}
              >
                <span className="session-outline__step">{offset + i + 1}</span>
                <span>{t.label}</span>
              </Button>
            </li>
          ))}
        </ol>
      )}
      {mode === 'timing' && turn && (
        <ol aria-label="Recorded time by call">
          {rows.slice(0, shown).map((row) => {
            const duration =
              row.end !== undefined && row.end >= row.start
                ? row.end - row.start
                : undefined;
            const label =
              duration === undefined ? 'Unknown' : elapsed(duration);
            return (
              <li key={row.tool ? row.frame : 'turn'}>
                <Button
                  className="session-outline__span"
                  onClick={() =>
                    row.tool ? seekFrame(row.frame) : seek(active)
                  }
                  data-result={row.result}
                  data-tool={row.tool}
                >
                  <span>
                    {row.tool ? <CodeGlyph /> : <MessageGlyph />}
                    {row.name}
                  </span>
                  <span className="session-outline__scale" aria-hidden="true">
                    <span
                      style={{
                        marginInlineStart:
                          Math.max(0, ((row.start - start) / range) * 100) +
                          '%',
                        inlineSize: `${((duration ?? 0) / range) * 100}%`,
                      }}
                    />
                  </span>
                  <span>
                    {row.result} {label}
                    {row.tool && row.start >= start && (
                      <small>+{elapsed(row.start - start)}</small>
                    )}
                  </span>
                </Button>
              </li>
            );
          })}
          {shown < rows.length && (
            <li>
              <Button onClick={() => setShown(shown + 12)}>
                Show more ({rows.length - shown})
              </Button>
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
