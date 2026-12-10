import type { TaskLaneDerivation } from '@kontourai/station-contracts/task-lane';
import { StatusChip } from '../../components/StatusChip';
import {
  TASK_TONE,
  type TaskStatusPresentation,
} from './taskStatusPresentation';

export function TaskAgentLine({
  derivation,
  presentation = derivation,
}: {
  derivation: TaskLaneDerivation;
  presentation?: TaskStatusPresentation;
}) {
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
