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
  if (!line)
    // An automation rule's explanation stands even before the first run.
    return derivation.rung === 'backlog' && derivation.detail ? (
      <span>{derivation.detail}</span>
    ) : null;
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
