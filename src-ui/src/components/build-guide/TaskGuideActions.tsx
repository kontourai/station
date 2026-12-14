import type { TaskRoomContextSnapshot } from '@kontourai/station-contracts/task-room-work';
import { lazy, Suspense, useState } from 'react';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { SkeletonBlock } from '../state';
import {
  fitsTaskDraft,
  type TaskChoice,
  taskChoices,
  taskRequests,
} from './guide-requests';

const TaskBuildGuide = lazy(() => import('./TaskBuildGuide'));

export default function TaskGuideActions({
  onAdd,
  ...task
}: {
  taskId: string;
  taskCreatedAt: string;
  projectSlug: string;
  context?: TaskRoomContextSnapshot | null;
  draft: string;
  onAdd(request: string): void;
}) {
  const [choice, setChoice] = useState<TaskChoice>();
  return (
    <>
      <ActionOverflowMenu
        label="Build guide"
        triggerText="Build guide"
        actions={[
          ...Object.entries(taskRequests).map(([key, { label, request }]) => ({
            key,
            label,
            onSelect: () => onAdd(request),
            disabled: !fitsTaskDraft(task.draft, request),
            disabledReason: 'Shorten the draft to add this request.',
          })),
          ...Object.entries(taskChoices).map(([key, { label }]) => ({
            key,
            label,
            separatorBefore: key === 'refine',
            haspopup: 'dialog' as const,
            onSelect: () => setChoice(key as TaskChoice),
          })),
        ]}
      />
      {choice && (
        <Suspense fallback={<SkeletonBlock label="Loading build guide" />}>
          <TaskBuildGuide
            {...task}
            step={choice}
            onClose={() => setChoice(undefined)}
            onAdd={(request) => {
              setChoice(undefined);
              onAdd(request);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
