import {
  type TaskStatus,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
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
  status,
}: {
  derivation: TaskBoardDerivation;
  presentation?: TaskStatusPresentation;
  /** The Task's own status, where no lane says it. */
  status?: TaskStatus;
}) {
  const now = shownTaskWorkNow(derivation) !== undefined;
  const label = status && taskStatusLabel(status);
  const word =
    now && label && presentation.beside
      ? `${label} · ${presentation.beside.text}`
      : presentation.word || label || '';
  const line = [word, presentation.detail].filter(Boolean).join(' · ');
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
