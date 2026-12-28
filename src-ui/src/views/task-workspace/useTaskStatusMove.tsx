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
  useId,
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
  const { state, reset } = write;
  const refused = state.kind === 'refused';
  // A refusal is about the Task as it stood: it goes once that has moved, or has
  // finished starting.
  const { status, statusLocked } = task;
  const stood = useRef({ status, statusLocked });
  useEffect(() => {
    const was = stood.current;
    stood.current = { status, statusLocked };
    if (
      refused &&
      (was.status !== status || (was.statusLocked && !statusLocked))
    )
      reset();
  }, [status, statusLocked, refused, reset]);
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
 * What came of a card's move, in place of one of the card's own lines
 * (`children`). A refusal goes with a press on it, with Escape in its card and
 * when the Task moves; the card's button or menu moves it again. A move that
 * worked says so by changing lanes. Without an answer Station goes on looking
 * by itself, with growing pauses.
 */
export function TaskMoveNotice({
  write: { state, check, reset },
  children,
}: {
  write: {
    state: WriteState;
    check: () => Promise<unknown>;
    reset: () => void;
  };
  children: ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const looks = useRef(0);
  const { kind } = state;
  const id = useId();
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
  useEffect(() => {
    const words = document.getElementById(id);
    if (kind !== 'refused' || !words) return;
    const card = words.closest('.task-card');
    const press = ({ target }: MouseEvent) => {
      if (!(target as Element).closest('button')) reset();
    };
    const pressKey = (event: KeyboardEvent) => {
      const at = document.activeElement;
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Elsewhere, Escape is for what is open there.
      if (at && at !== document.body && !card?.contains(at)) return;
      event.preventDefault();
      reset();
    };
    const strip = words.parentElement;
    strip?.addEventListener('click', press);
    document.addEventListener('keydown', pressKey);
    return () => {
      strip?.removeEventListener('click', press);
      document.removeEventListener('keydown', pressKey);
    };
  }, [id, kind, reset]);
  const looking = kind === 'unconfirmed' || kind === 'checking';
  return (
    <AttachedNotice
      side="top"
      className="task-move-notice"
      lines={2}
      id={id}
      notice={
        state.kind === 'refused'
          ? {
              tone: 'warning',
              // On the Task's own card "This Task is" goes without saying. The
              // narrowest cards have room for one line of it.
              text: `Not moved: ${state.said.replace(/^This Task is /, '')}`,
              attempt,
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
  children: ReactNode;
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
