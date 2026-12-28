import type { TaskBoardDerivation } from '@kontourai/station-contracts/task-lane';
import { StatusChip } from '../../components/StatusChip';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import {
  showsOnlyRunActivity,
  TASK_TONE,
  type TaskStatusPresentation,
} from './taskStatusPresentation';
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
  presentation,
  surface,
}: {
  derivation: TaskBoardDerivation;
  presentation?: TaskStatusPresentation;
  surface: 'card' | 'header';
}) {
  if (!derivation.evidence.sessionId && !derivation.waitingOnYou) {
    // The header keeps Not started until the first request, then its
    // status control already says In progress. Cards have no such control.
    const { rung } = derivation;
    if (rung === 'awaitingReview' || rung === 'stationReviewPending') {
      // The PR chip names the wait.
      return null;
    }
    if (
      (surface === 'card' && rung === 'notStarted') ||
      (surface === 'header' && rung === 'roomRequest') ||
      showsOnlyRunActivity(derivation)
    ) {
      if ((rung === 'notStarted' || rung === 'backlog') && derivation.detail) {
        return <span>{derivation.detail}</span>;
      }
      // A PR's factTime can be the last refresh, even for an unchanged Task.
      return <TaskUpdated at={derivation.order.updatedAt} />;
    }
  }
  const { word, reason, tone, detail } = presentation ?? derivation;
  return (
    <span title={derivation.waitingOnYou ? word : reason}>
      <StatusChip
        tone={derivation.waitingOnYou ? 'caution' : TASK_TONE[tone].badge}
        running={derivation.rung === 'running' && tone === 'active'}
      >
        {derivation.waitingOnYou ? (
          <>
            Waiting on you
            {presentation?.waitingDetail && ` · ${presentation.waitingDetail}`}
            <span className="sr-only"> · {word}</span>
          </>
        ) : detail ? (
          `${word} · ${detail}`
        ) : (
          word
        )}
      </StatusChip>
    </span>
  );
}
