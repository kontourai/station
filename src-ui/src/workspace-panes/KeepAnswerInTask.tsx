import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useState } from 'react';
import { Button } from '../components/Button';
import { inItsPlace, latePart } from '../components/LazyBoundary';
import { SkeletonBlock } from '../components/state';

const Picker = latePart(
  () =>
    import('./BasisAnswerTaskPicker').then(({ BasisAnswerTaskPicker }) => ({
      default: BasisAnswerTaskPicker,
    })),
  inItsPlace('Tasks', <SkeletonBlock count={1} label="Loading Tasks" />),
);

/** Opening the chooser captures the answer and connection; it never follows the active chat. */
export function KeepAnswerInTask({
  sessionId,
  turnId,
  currentProjectId,
  requestScope,
  initialTrigger,
}: {
  sessionId: string;
  turnId: string;
  currentProjectId?: string;
  requestScope: ApiRequestScope;
  initialTrigger?: HTMLElement;
}) {
  const [target, setTarget] = useState<{
    answer: {
      sessionId: string;
      turnId: string;
      requestScope: ApiRequestScope;
    };
    trigger: HTMLElement;
  } | null>(() =>
    initialTrigger
      ? { answer: { sessionId, turnId, requestScope }, trigger: initialTrigger }
      : null,
  );
  const [keptTask, setKeptTask] = useState<string | null>(null);
  const open = (trigger: HTMLElement) =>
    setTarget({ answer: { sessionId, turnId, requestScope }, trigger });
  return (
    <>
      {!initialTrigger && (
        <Button
          size="sm"
          aria-label="Keep in Task: this answer"
          onClick={(event) => open(event.currentTarget)}
        >
          Keep in Task
        </Button>
      )}
      {keptTask ? (
        <span role="status">Answer kept in Task “{keptTask}”.</span>
      ) : null}
      {target ? (
        <Picker
          target={target.answer}
          currentProjectId={currentProjectId}
          returnFocusTarget={target.trigger}
          onClose={() => setTarget(null)}
          onKept={setKeptTask}
        />
      ) : null}
    </>
  );
}
