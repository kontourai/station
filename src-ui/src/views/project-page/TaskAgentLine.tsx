import type { TaskBoardDerivation } from '@kontourai/station-contracts/task-lane';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import { TaskStateChip } from './TaskStateChip';
import type { TaskStatusPresentation } from './taskStatusPresentation';
import './TaskAgentLine.css';

function TaskUpdated({ at }: { at: string }) {
  const when = relativeTimeAgoFromIso(at).replace(/^on /, '');
  if (!when) return null;
  return (
    <time className="task-agent-line__updated" dateTime={at}>
      Updated {when}
    </time>
  );
}

export function TaskAgentLine({
  derivation,
  presentation = derivation,
}: {
  derivation: TaskBoardDerivation;
  presentation?: TaskStatusPresentation;
}) {
  // The lane or the heading above says the status.
  const line = [
    presentation.word,
    presentation.detail ?? presentation.waitingDetail,
  ]
    .filter(Boolean)
    .join(' · ');
  if (!line) {
    const { rung, detail, order } = derivation;
    // The PR chip names the wait.
    if (rung === 'awaitingReview' || rung === 'stationReviewPending')
      return null;
    // An automation rule's explanation stands even before the first run.
    if (rung === 'backlog' && detail) return <span>{detail}</span>;
    // A PR's factTime can be the last refresh, even for an unchanged Task.
    return <TaskUpdated at={order.updatedAt} />;
  }
  return (
    <span title={presentation.reason}>
      <TaskStateChip
        tone={presentation.tone}
        running={
          derivation.rung === 'running' && presentation.tone === 'active'
        }
      >
        {line}
      </TaskStateChip>
    </span>
  );
}
