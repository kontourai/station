import type { TaskBoardDerivation } from '@kontourai/station-contracts/task-lane';
import { StatusChip } from '../../components/StatusChip';
import {
  TASK_TONE,
  type TaskStatusPresentation,
} from './taskStatusPresentation';

export function TaskAgentLine({
  derivation,
  presentation = derivation,
}: {
  derivation: TaskBoardDerivation;
  presentation?: TaskStatusPresentation;
}) {
  // The column already states the Task's status. Without a run, a
  // placeholder agent status can even make a finished Task look unstarted.
  if (
    !derivation.evidence.sessionId &&
    !derivation.waitingOnYou &&
    (derivation.rung === 'notStarted' ||
      derivation.rung === 'backlog' ||
      derivation.rung === 'markedReview' ||
      derivation.rung === 'done' ||
      derivation.rung === 'canceled')
  ) {
    const detail = presentation.detail ?? derivation.detail;
    return detail ? <span>{detail}</span> : null;
  }
  return (
    <span
      title={derivation.waitingOnYou ? presentation.word : presentation.reason}
    >
      <StatusChip
        tone={
          derivation.waitingOnYou
            ? 'caution'
            : TASK_TONE[presentation.tone].badge
        }
        running={derivation.rung === 'running'}
      >
        {derivation.waitingOnYou ? (
          <>
            Waiting on you
            <span className="sr-only"> · {presentation.word}</span>
          </>
        ) : presentation.detail ? (
          `${presentation.word} · ${presentation.detail}`
        ) : (
          presentation.word
        )}
      </StatusChip>
    </span>
  );
}
