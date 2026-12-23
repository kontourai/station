import {
  canTransitionTaskStatus,
  TASK_STATUSES,
  type TaskRecord,
  type TaskStatus,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import {
  TASK_BOARD_LANES,
  TASK_BOARD_SHELVES,
  taskBoardPlacement,
} from '@kontourai/station-contracts/task-lane';
import { type Ref, useImperativeHandle } from 'react';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useConfirmTerminalStatus } from './useConfirmTerminalStatus';
import { useTaskStatusWrite } from './useTaskStatusWrite';

export function taskStatusGroup(status: TaskStatus) {
  const placement = taskBoardPlacement(status);
  return placement.kind === 'lane' ? placement.lane : placement.shelf;
}

/**
 * Where a Task can be moved: one status per lane or shelf it is not already
 * in. None while the Task starts (`statusLocked`) or once it has ended.
 */
export function taskStatusMoves(
  task: Pick<TaskRecord, 'status' | 'statusLocked'>,
): { status: TaskStatus; label: string }[] {
  if (task.statusLocked) return [];
  const current = taskStatusGroup(task.status);
  return [...TASK_BOARD_LANES, ...TASK_BOARD_SHELVES].flatMap((group) => {
    if (group === current) return [];
    const status = TASK_STATUSES.find(
      (candidate) =>
        taskStatusGroup(candidate) === group &&
        canTransitionTaskStatus(task.status, candidate),
    );
    return status ? [{ status, label: taskStatusLabel(status) }] : [];
  });
}

/** Moves a Task, asking first before Done or Canceled, which are final. */
export function useTaskStatusMove(task: TaskRecord) {
  const write = useTaskStatusWrite(task);
  const terminal = useConfirmTerminalStatus();
  return {
    write,
    modal: terminal.modal,
    disabled: write.pending || write.state.kind === 'unconfirmed',
    move: (to: TaskStatus) => {
      const apply = () => void write.run({ from: task.status, to });
      if (to === 'done' || to === 'canceled')
        terminal.confirmStatusChange(to, apply);
      else apply();
    },
  };
}

export interface TaskStatusMoverHandle {
  disabled: boolean;
  move: (to: TaskStatus) => void;
}

const MOVE_WORDS = {
  done: 'Moved',
  pending: 'Moving…',
  notDone: 'Not moved',
  whether: 'whether it moved',
  notFound: 'The Task has not moved.',
};

/** A card's Move to: the write, its outcome and its confirmation. */
export function TaskStatusMover({
  task,
  handleRef,
}: {
  task: TaskRecord;
  handleRef: Ref<TaskStatusMoverHandle>;
}) {
  const { write, modal, disabled, move } = useTaskStatusMove(task);
  useImperativeHandle(handleRef, () => ({ disabled, move }));
  return (
    <>
      <WriteOutcome
        state={write.state}
        words={MOVE_WORDS}
        onCheck={() => void write.check()}
        onRetry={() => void write.retry()}
      />
      {modal}
    </>
  );
}
