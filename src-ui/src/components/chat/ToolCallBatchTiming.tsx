import { parseEpochMs } from '../../utils/parseEpochMs';
import { formatDuration, messageTime } from '../../utils/relativeTime';
import { ToolCallElapsed } from './ToolCallElapsed';
import type { ToolCallGroup } from './tool-call-groups';

export function ToolCallBatchTiming({ group }: { group: ToolCallGroup }) {
  let start = Infinity;
  let end = -Infinity;
  for (const { part, denied } of group.calls) {
    const started = parseEpochMs(part.startedAt);
    if (started === undefined) return null;
    start = Math.min(start, started);
    const completed = parseEpochMs(part.completedAt);
    // #6170: a denied call never ran, so with no end of its own it does not
    // hold the group open (the live shell records a denial without a time).
    if (completed === undefined && denied) continue;
    end = completed === undefined ? Infinity : Math.max(end, completed);
  }
  const startedAt = new Date(start).toISOString();
  return (
    <span className="tool-call-batch__time">
      <time dateTime={startedAt}>
        {group.inProgress ? 'started ' : null}
        {messageTime(start, Date.now())}
      </time>
      {group.inProgress ? (
        <ToolCallElapsed startedAt={startedAt} />
      ) : Number.isFinite(end) && end >= start ? (
        <span>
          <span className="sr-only">Duration </span>
          {formatDuration(end - start)}
        </span>
      ) : null}
    </span>
  );
}
