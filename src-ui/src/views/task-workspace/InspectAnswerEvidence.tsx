import { createTaskAnswerBasisPaneInstance } from '@kontourai/station-basis-pane/workspace-basis-pane';
import { Button } from '../../components/Button';
import { useBasisPaneLauncher } from '../../workspace-panes/BasisPaneLauncher';

export function InspectAnswerEvidence({
  projectId,
  taskId,
  referenceId,
}: {
  projectId: string;
  taskId: string;
  referenceId: string;
}) {
  const { openBasis, fallback } = useBasisPaneLauncher();
  return (
    <>
      <Button
        size="sm"
        onClick={(event) =>
          openBasis(
            createTaskAnswerBasisPaneInstance(projectId, taskId, referenceId),
            { kind: 'task-answer', taskId, answerReferenceId: referenceId },
            event.currentTarget,
          )
        }
      >
        Inspect evidence
      </Button>
      {fallback}
    </>
  );
}
