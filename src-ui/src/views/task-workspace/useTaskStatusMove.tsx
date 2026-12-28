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
import {
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import type { WriteState } from '../../hooks/useConfirmedWrite';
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

/**
 * What came of a card's move, in place of the card's own line (`children`). A
 * card without such a line has it over its edge, where it can be put away.
 * A move that worked says so by changing lanes. Without an answer Station goes
 * on looking by itself, with growing pauses.
 */
export function TaskMoveNotice({
  write: { state, check, retry, reset },
  children,
}: {
  write: {
    state: WriteState;
    check: () => Promise<unknown>;
    retry: () => Promise<unknown>;
    reset: () => void;
  };
  children?: ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const looks = useRef(0);
  const { kind } = state;
  useEffect(() => {
    if (kind === 'refused') setAttempt((count) => count + 1);
    if (kind === 'saving' || kind === 'saved') looks.current = 0;
    if (kind !== 'unconfirmed') return;
    looks.current += 1;
    const timer = setTimeout(
      () => void check(),
      Math.min(2 ** looks.current, 30) * 1000,
    );
    return () => clearTimeout(timer);
  }, [kind, check]);
  const looking = kind === 'unconfirmed' || kind === 'checking';
  return (
    <AttachedNotice
      place={children ? 'line' : 'over'}
      className="task-move-notice"
      lines={2}
      notice={
        state.kind === 'refused'
          ? {
              tone: 'warning',
              text: 'Not moved',
              detail: state.said,
              // In the card's own line the reason has the room, and the card's
              // button or menu moves it again.
              action:
                state.retryable && !children
                  ? { label: 'Move again', onClick: () => void retry() }
                  : undefined,
              attempt,
              onDismiss: children ? undefined : reset,
            }
          : looking
            ? { tone: 'info', text: 'Still moving…' }
            : null
      }
    >
      {children}
    </AttachedNotice>
  );
}

export interface TaskStatusMoverHandle {
  disabled: boolean;
  move: (to: TaskStatus) => void;
}

/** A card's Move to: the write, its outcome and its confirmation. */
export function TaskStatusMover({
  task,
  handleRef,
  children,
}: {
  task: TaskRecord;
  handleRef: Ref<TaskStatusMoverHandle>;
  children?: ReactNode;
}) {
  const { write, modal, disabled, move } = useTaskStatusMove(task);
  useImperativeHandle(handleRef, () => ({ disabled, move }));
  return (
    <>
      <TaskMoveNotice write={write}>{children}</TaskMoveNotice>
      {modal}
    </>
  );
}
