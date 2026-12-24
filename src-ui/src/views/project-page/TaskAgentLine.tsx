import type { TaskBoardDerivation } from '@kontourai/station-contracts/task-lane';
import { TaskStateChip } from './TaskStateChip';
import type { TaskStatusPresentation } from './taskStatusPresentation';

export function TaskAgentLine({
  derivation,
  presentation = derivation,
}: {
  derivation: TaskBoardDerivation;
  presentation?: TaskStatusPresentation;
}) {
  // The lane or the heading above says the status.
  const line = [presentation.word, presentation.detail]
    .filter(Boolean)
    .join(' · ');
  if (!line) return null;
  return (
    <span title={presentation.reason}>
      <TaskStateChip
        tone={presentation.tone}
        running={derivation.rung === 'running'}
      >
        {line}
      </TaskStateChip>
    </span>
  );
}
