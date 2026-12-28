import type { TaskBoardDerivation } from '@kontourai/station-contracts/task-lane';
import { StatusChip } from '../../components/StatusChip';
import {
  showsOnlyRunActivity,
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
  if (!derivation.evidence.sessionId && !derivation.waitingOnYou) {
    // Keep an automation rule's explanation even before the first run.
    if (derivation.rung === 'notStarted' || derivation.rung === 'backlog') {
      return derivation.detail ? <span>{derivation.detail}</span> : null;
    }
    if (showsOnlyRunActivity(derivation)) return null;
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
