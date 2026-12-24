import {
  shownTaskWorkNow,
  type TaskBoardDerivation,
} from '@kontourai/station-contracts/task-lane';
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
  const now = shownTaskWorkNow(derivation) !== undefined;
  // The lane or the heading above says the status.
  const line = [presentation.word, presentation.detail]
    .filter(Boolean)
    .join(' · ');
  if (!line) return null;
  return (
    <span
      title={
        derivation.waitingOnYou && !now
          ? presentation.word
          : presentation.reason
      }
    >
      <StatusChip
        tone={
          derivation.waitingOnYou
            ? 'caution'
            : TASK_TONE[presentation.tone].badge
        }
        running={derivation.rung === 'running'}
      >
        {derivation.waitingOnYou && !now ? (
          <>
            Waiting on you
            <span className="sr-only"> · {presentation.word}</span>
          </>
        ) : (
          line
        )}
      </StatusChip>
    </span>
  );
}
