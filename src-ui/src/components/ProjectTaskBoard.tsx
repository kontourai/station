import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  TASK_BOARD_SHELVES,
  TASK_DONE_SHELF_LIMIT,
  type TaskBoardDerivation,
  type TaskBoardLane,
  type TaskNextAction,
  type TaskPullRequestFact,
  taskBoardGroupLabel,
} from '@kontourai/station-contracts/task-lane';
import type { TaskListRecord } from '@kontourai/station-sdk';
import {
  type FocusEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useIsMobile } from '../hooks/useIsMobile';
import { isPlainLeftClick } from '../utils/attentionOpen';
import type { WorkFacts } from '../views/home/work-facts';
import { TaskAgentLine } from '../views/project-page/TaskAgentLine';
import { TaskBoardControl } from '../views/project-page/TaskBoardControls';
import { TaskPullRequestChip } from '../views/project-page/TaskPullRequestChip';
import type { TaskStatusPresentation } from '../views/project-page/taskStatusPresentation';
import type { TaskBoardModel } from '../views/project-page/useTaskBoardModel';
import {
  TaskMoveNotice,
  TaskStatusMover,
  type TaskStatusMoverHandle,
  taskStatusMoves,
  useTaskStatusMove,
} from '../views/task-workspace/useTaskStatusMove';
import { Button } from './Button';
import { type ContextMenuAction } from './ContextMenu';
import { Count } from './Count';
import { DisclosureToggle } from './DisclosureToggle';
import { useItemContextMenu } from './ItemContextMenu';
import UnconfirmedDeliveryFlag from './inbox-row/UnconfirmedDeliveryFlag';
import './InlineLink.css';
import { Empty } from './state';
import { Tag } from './Tag';
import { TaskPlanProgressLine, useTaskPlanProgress } from './TaskPlanProgress';
import './ProjectTaskBoard.css';

/** A focused element's place on a card, so focus returns to the same one. */
type CardFocus = {
  taskId: string;
  role: 'title' | 'action';
  element: HTMLElement;
};
const ROLE_SELECTOR = {
  title: '.task-card__title',
  action: '.task-card__action button',
} as const;

export interface ProjectTaskBoardProps
  extends Pick<TaskBoardModel, 'partition' | 'derivations' | 'presentations'> {
  tasks: ReadonlyMap<string, TaskListRecord>;
  settled: boolean;
  delivery?: TaskBoardModel['delivery'];
  selectedLane?: TaskBoardLane;
  list?: boolean;
  /** Only the Tasks that match are here, so none of them stays folded away. */
  filtered?: boolean;
  projectBranch?: string;
  pendingTaskIds?: ReadonlySet<string>;
  startBlockedTaskIds?: ReadonlySet<string>;
  notice?: ReactNode;
  onOpenTask(taskId: string): void;
  onOpenPullRequest?(fact: TaskPullRequestFact): void;
  onAction(
    taskId: string,
    action: Exclude<TaskNextAction, { kind: 'mark-done' }>,
  ): void;
}

export function ProjectTaskBoard({
  partition,
  derivations,
  presentations,
  tasks,
  settled,
  delivery,
  selectedLane,
  list = false,
  filtered = false,
  projectBranch,
  pendingTaskIds,
  startBlockedTaskIds,
  notice,
  onOpenTask,
  onOpenPullRequest,
  onAction,
}: ProjectTaskBoardProps) {
  const phone = useIsMobile();
  const swipe = phone && !list;
  const laneStrip = useRef<HTMLDivElement>(null);
  const laneElements = useRef(new Map<TaskBoardLane, HTMLElement>());
  const [activeLane, setActiveLane] = useState<TaskBoardLane>(
    selectedLane ?? 'todo',
  );
  const [showDone, setShowDone] = useState(false);
  const announcement = useWaitingAnnouncement(derivations, tasks, settled);

  const revealLane = useCallback((id: TaskBoardLane, inStrip: boolean) => {
    const lane = laneElements.current.get(id);
    if (!lane) return;
    const strip = laneStrip.current;
    if (inStrip && strip) {
      strip.scrollLeft +=
        lane.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    } else {
      lane.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      lane.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    if (!selectedLane || list) return;
    setActiveLane(selectedLane);
    revealLane(selectedLane, swipe);
  }, [list, revealLane, selectedLane, swipe]);

  const readActiveLane = useEffectEvent(() => activeLane);
  // A phone shows one lane, so turning the filter on goes to one with a match.
  // After that the person chooses, also an empty one.
  const showMatch = useEffectEvent(() => {
    const held = partition.lanes.filter((lane) => lane.taskIds.length > 0);
    if (!held[0] || held.some((lane) => lane.id === activeLane)) return;
    setActiveLane(held[0].id);
    revealLane(held[0].id, true);
  });
  useEffect(() => {
    if (filtered && swipe) showMatch();
  }, [filtered, swipe]);

  useEffect(() => {
    const strip = laneStrip.current;
    if (!swipe || !strip) return;
    let stripWidth = strip.getBoundingClientRect().width;
    let frame: number | undefined;
    const measure = () => {
      frame = undefined;
      const bounds = strip.getBoundingClientRect();
      const selected = readActiveLane();
      // WebKit can clamp the old offset to the last lane on rotation.
      // A scroll event can arrive before the resize notification.
      if (bounds.width !== stripWidth) {
        stripWidth = bounds.width;
        if (stripWidth) revealLane(selected, true);
        return;
      }
      let widest = 0;
      let visible: TaskBoardLane | undefined;
      for (const [id, lane] of laneElements.current) {
        const box = lane.getBoundingClientRect();
        const width =
          Math.min(bounds.right, box.right) - Math.max(bounds.left, box.left);
        // Keep the selected lane at the midpoint of a swipe.
        if (
          width > widest ||
          (width === widest && width > 0 && id === selected)
        ) {
          widest = width;
          visible = id;
        }
      }
      if (visible) setActiveLane(visible);
    };
    function schedule() {
      frame ??= requestAnimationFrame(measure);
    }
    strip.addEventListener('scroll', schedule);
    const resize =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(schedule);
    resize?.observe(strip);
    schedule();
    return () => {
      strip.removeEventListener('scroll', schedule);
      resize?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [revealLane, swipe]);

  const boardRef = useRef<HTMLDivElement>(null);
  const focused = useRef<CardFocus | null>(null);
  // A card that changes lanes is a new element in another list, so the
  // browser drops its focus to the body. Put it back on the same control of
  // the same card, and only then: if the reader has moved focus anywhere
  // else, or the element it was on still exists, nothing is taken.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each new partition, the only render that moves a card.
  useLayoutEffect(() => {
    const last = focused.current;
    const board = boardRef.current;
    if (!last || !board || last.element.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const target = board.querySelector<HTMLElement>(
      `[data-task-id="${CSS.escape(last.taskId)}"] ${ROLE_SELECTOR[last.role]}`,
    );
    if (!target) return;
    target.focus();
    focused.current = { ...last, element: target };
  }, [partition]);

  const rememberFocus = (event: FocusEvent<HTMLDivElement>) => {
    const element = event.target as HTMLElement;
    const card = element.closest<HTMLElement>('[data-task-id]');
    const taskId = card?.dataset.taskId;
    focused.current = taskId
      ? {
          taskId,
          role: element.closest('.task-card__action') ? 'action' : 'title',
          element,
        }
      : null;
  };
  const forgetFocus = (event: FocusEvent<HTMLDivElement>) => {
    const left = event.target as HTMLElement;
    // Decide once the blur has settled. If the control is still in the page,
    // the reader moved focus away (to another control, or by clicking blank
    // space, which leaves no relatedTarget): forget it, so a later move of
    // the card never pulls focus back. Only a control that vanished (its
    // card moved lanes) is restored. A control that went busy (disabled
    // while its action runs) loses focus without the reader choosing to
    // leave, so it stays remembered.
    queueMicrotask(() => {
      if (
        left.isConnected &&
        !left.matches(':disabled') &&
        focused.current?.element === left
      )
        focused.current = null;
    });
  };

  const card = (taskId: string) => {
    const derivation = derivations.get(taskId);
    const task = tasks.get(taskId);
    if (!derivation || !task) return null;
    const runId = derivation.evidence.sessionId;
    return (
      <li key={taskId}>
        <TaskCard
          task={task}
          derivation={derivation}
          presentation={presentations.get(taskId)}
          turns={runId ? delivery?.get(runId) : undefined}
          projectBranch={projectBranch}
          list={list}
          pending={pendingTaskIds?.has(taskId)}
          startBlocked={startBlockedTaskIds?.has(taskId)}
          onOpenTask={onOpenTask}
          onOpenPullRequest={onOpenPullRequest}
          onAction={onAction}
        />
      </li>
    );
  };

  return (
    <div
      ref={boardRef}
      onFocusCapture={rememberFocus}
      onBlurCapture={forgetFocus}
      className="project-task-board"
      data-phone={phone || undefined}
      data-layout={list ? 'list' : swipe ? 'swipe' : 'board'}
    >
      {notice}
      {swipe && (
        <TaskBoardControl
          label="Task lanes"
          selected={activeLane}
          options={partition.lanes.map(({ id, label, taskIds }) => ({
            id,
            label: (
              <>
                <span>{label} ·</span> <Count value={taskIds.length} quiet />
              </>
            ),
          }))}
          onChange={(id) => {
            setActiveLane(id);
            revealLane(id, true);
          }}
        />
      )}
      <div className="project-task-board__lanes" ref={laneStrip}>
        {partition.lanes.map(({ id, label, taskIds }) => {
          const limited =
            id === 'done' && taskIds.length > TASK_DONE_SHELF_LIMIT;
          const shown =
            limited && !showDone
              ? taskIds.slice(0, TASK_DONE_SHELF_LIMIT)
              : taskIds;
          return (
            <section
              key={id}
              ref={(node) => {
                if (node) laneElements.current.set(id, node);
                else laneElements.current.delete(id);
              }}
              className="project-task-board__lane"
              data-lane={id}
              tabIndex={-1}
              inert={swipe && activeLane !== id}
              aria-label={label}
            >
              <h3
                className={
                  swipe ? 'sr-only' : 'project-task-board__lane-header'
                }
              >
                {label} <Count value={taskIds.length} />
              </h3>
              {shown.length ? (
                <ul className="project-task-board__cards">{shown.map(card)}</ul>
              ) : (
                <Empty label="Nothing here" />
              )}
              {limited && (
                <Button
                  size="sm"
                  aria-expanded={showDone}
                  onClick={() => setShowDone(!showDone)}
                >
                  {showDone ? 'Show fewer' : `Show all ${taskIds.length}`}
                </Button>
              )}
            </section>
          );
        })}
      </div>
      <div className="project-task-board__shelves">
        {TASK_BOARD_SHELVES.map((shelf) => {
          const ids = partition.shelves[shelf];
          return (
            <TaskShelf
              key={`${shelf}:${filtered}`}
              reveal={filtered}
              label={taskBoardGroupLabel(shelf)}
              count={ids.length}
              waiting={
                ids.filter((id) => derivations.get(id)?.waitingOnYou).length
              }
            >
              {ids.length ? (
                <ul className="project-task-board__cards">{ids.map(card)}</ul>
              ) : (
                <Empty label="Nothing here" />
              )}
            </TaskShelf>
          );
        })}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}

function TaskShelf({
  label,
  count,
  waiting,
  reveal,
  children,
}: {
  label: string;
  count: number;
  waiting: number;
  /** Open while it holds something, until the person folds it. */
  reveal: boolean;
  children: ReactNode;
}) {
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? (reveal && count > 0);
  const id = useId();
  return (
    <section className="project-task-board__shelf">
      <DisclosureToggle
        expanded={open}
        onToggle={() => setChosen(!open)}
        controls={id}
      >
        {label} · {/* All of them waiting is one number, not two. */}
        {(waiting === 0 || waiting < count) && (
          <>
            <Count value={count} quiet />
            {waiting > 0 && ' · '}
          </>
        )}
        {waiting > 0 && (
          <>
            <span aria-hidden="true">
              <Count value={waiting} attention />
            </span>
            <span className="sr-only">{waiting} waiting on you</span>
          </>
        )}
      </DisclosureToggle>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </section>
  );
}

function TaskCard({
  task,
  derivation,
  presentation,
  turns,
  projectBranch,
  list,
  pending,
  startBlocked,
  onOpenTask,
  onOpenPullRequest,
  onAction,
}: {
  task: TaskListRecord;
  derivation: TaskBoardDerivation;
  presentation?: TaskStatusPresentation;
  turns?: NonNullable<WorkFacts['unconfirmedDelivery']>;
  projectBranch?: string;
  list: boolean;
  pending?: boolean;
  startBlocked?: boolean;
  onOpenTask: ProjectTaskBoardProps['onOpenTask'];
  onOpenPullRequest: ProjectTaskBoardProps['onOpenPullRequest'];
  onAction: ProjectTaskBoardProps['onAction'];
}) {
  const id = useId();
  const titleId = `${id}-title`;
  const href = `/tasks/${encodeURIComponent(task.id)}`;
  const branch = task.taskWorktree?.branch;
  const action = derivation.nextAction;
  const plan = useTaskPlanProgress(derivation.evidence.sessionId, {
    running:
      derivation.activity.kind === 'lane' &&
      derivation.activity.lane === 'running',
  });
  const open = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onOpenTask(task.id);
  };
  const markDone = useRef<HTMLButtonElement>(null);
  const pullRequest = onOpenPullRequest && derivation.evidence.pullRequests[0];
  const wording = pullRequest && pullRequestWording(pullRequest);
  // The card's own buttons, and what its Task page offers: Move to, Copy link.
  const nextAction: ContextMenuAction[] = list
    ? []
    : action.kind === 'mark-done'
      ? [
          {
            key: 'mark-done',
            label: 'Mark done',
            // The card's own button, so its confirmation and its pending
            // state are the menu's too.
            disabled: markDone.current?.disabled,
            onSelect: () => markDone.current?.click(),
          },
        ]
      : action.kind !== 'open-task' || action.label !== 'Open Task'
        ? [
            {
              key: 'action',
              label: action.label,
              disabled: pending || (startBlocked && action.kind === 'dispatch'),
              onSelect: () => onAction(task.id, action),
            },
          ]
        : [];
  const mover = useRef<TaskStatusMoverHandle>(null);
  const [menuUsed, setMenuUsed] = useState(false);
  // Done is offered once: by the card's own Mark done where it has one.
  const moves = taskStatusMoves(task).filter(
    ({ status }) => status !== 'done' || nextAction[0]?.key !== 'mark-done',
  );
  const { gesture, menu } = useItemContextMenu({
    label: `Actions for ${task.title}`,
    path: href,
    actions: [
      { key: 'open', label: 'Open Task', onSelect: () => onOpenTask(task.id) },
      ...nextAction,
      ...(pullRequest && wording
        ? [
            {
              key: 'pull-request',
              label: `Open ${wording.abbreviation} ${wording.reference}`,
              onSelect: () => onOpenPullRequest(pullRequest),
            },
          ]
        : []),
      ...moves.map(({ status, label }) => ({
        key: `move-${status}`,
        label,
        group: 'Move to',
        disabled: mover.current?.disabled,
        onSelect: () => mover.current?.move(status),
      })),
    ],
  });
  // The write behind Move to is set up once a card's menu has been opened, not
  // for every card on the board, and then stays to show how a move ended.
  if (menu && !menuUsed) setMenuUsed(true);
  // How a move ended stands in place of a line of the card: beside its button,
  // its last line, or its status.
  const hasButton =
    !list && (action.kind !== 'open-task' || action.label !== 'Open Task');
  const facts =
    !list &&
    ((branch && branch !== projectBranch) ||
      task.taskWorktreeUnknown ||
      task.taskWorktree?.kept ||
      task.agentId);
  const moveIn = hasButton || facts ? 'facts' : 'status';
  const moved = (place: typeof moveIn, line: ReactNode) =>
    menuUsed && place === moveIn ? (
      <TaskStatusMover task={task} handleRef={mover}>
        {line}
      </TaskStatusMover>
    ) : (
      line
    );
  const line = moved(
    'facts',
    <p className="task-card__meta">
      {branch && branch !== projectBranch && (
        <Tag className="tag--wrap">{branch}</Tag>
      )}
      {task.taskWorktreeUnknown && <Tag>Worktree unknown</Tag>}
      {task.taskWorktree?.kept && <Tag>Worktree kept</Tag>}
      {task.agentId && <span>{task.agentId}</span>}
    </p>,
  );

  return (
    <article
      className="task-card"
      data-task-id={task.id}
      data-rung={derivation.rung}
      {...gesture}
      onKeyDown={(event) => {
        if (
          list ||
          event.defaultPrevented ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey
        )
          return;
        const step =
          event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'a[href], button:not(:disabled)',
          ),
        );
        if (controls.length < 2) return;
        const current = controls.indexOf(document.activeElement as HTMLElement);
        const next = (current + step + controls.length) % controls.length;
        event.preventDefault();
        controls[next]?.focus();
      }}
    >
      {list ? (
        <span className="task-card__title" id={titleId} data-notice-stops="">
          {task.title}
        </span>
      ) : (
        <a
          className="task-card__title"
          data-item-link=""
          href={href}
          onClick={open}
          aria-describedby={turns?.length ? id : undefined}
          aria-keyshortcuts="ArrowDown ArrowUp"
        >
          {task.title}
        </a>
      )}
      {moved(
        'status',
        <TaskAgentLine derivation={derivation} presentation={presentation} />,
      )}
      {plan && <TaskPlanProgressLine progress={plan} />}
      {derivation.feedbackNote && (
        <span className="task-card__feedback">
          {derivation.feedbackNote.text}
        </span>
      )}
      {onOpenPullRequest && (
        <TaskPullRequestChip
          facts={derivation.evidence.pullRequests}
          onOpen={onOpenPullRequest}
          tabIndex={list ? undefined : -1}
          describedBy={list ? titleId : undefined}
        />
      )}
      {turns?.length ? (
        <UnconfirmedDeliveryFlag
          turns={turns}
          checkable
          title={task.title}
          id={id}
          checkTabIndex={list ? undefined : -1}
        />
      ) : null}
      {list ? (
        <a
          className="inline-link"
          data-item-link=""
          href={href}
          onClick={open}
          aria-label={`Open Task: ${task.title}`}
        >
          Open Task
        </a>
      ) : (
        <div className="task-card__footer">
          {action.kind === 'mark-done' ? (
            <MarkTaskDone task={task} buttonRef={markDone}>
              {line}
            </MarkTaskDone>
          ) : (
            line
          )}
          {action.kind !== 'mark-done' && hasButton ? (
            <span className="task-card__action">
              <Button
                size="sm"
                tabIndex={-1}
                pending={pending}
                disabled={startBlocked && action.kind === 'dispatch'}
                aria-label={`${action.label.replace('…', '')} ${task.title}`}
                onClick={() => onAction(task.id, action)}
              >
                {action.label}
              </Button>
            </span>
          ) : null}
        </div>
      )}
      {menu}
    </article>
  );
}

function useWaitingAnnouncement(
  derivations: ProjectTaskBoardProps['derivations'],
  tasks: ProjectTaskBoardProps['tasks'],
  settled: boolean,
) {
  const [message, setMessage] = useState('');
  const seen = useRef<Set<string> | undefined>(undefined);
  useEffect(() => {
    if (!settled) return;
    const waiting = [...derivations.values()].filter(
      (item) => item.waitingOnYou,
    );
    if (!seen.current) {
      seen.current = new Set(waiting.map((item) => item.taskId));
      return;
    }
    const announced = seen.current;
    const arrivals = waiting.filter((item) => !announced.has(item.taskId));
    for (const { taskId } of arrivals) announced.add(taskId);
    if (arrivals.length)
      setMessage(
        arrivals
          .map(
            ({ taskId }) =>
              `${tasks.get(taskId)?.title ?? 'A Task'} is waiting on you`,
          )
          .join('. '),
      );
  }, [derivations, tasks, settled]);
  return message;
}

function MarkTaskDone({
  task,
  buttonRef,
  children,
}: {
  task: TaskListRecord;
  buttonRef: Ref<HTMLButtonElement>;
  children: ReactNode;
}) {
  const { write: status, modal, move } = useTaskStatusMove(task);
  return (
    <>
      <TaskMoveNotice write={status}>{children}</TaskMoveNotice>
      <span className="task-card__action">
        <Button
          ref={buttonRef}
          size="sm"
          tabIndex={-1}
          pending={status.pending}
          disabled={status.state.kind === 'unconfirmed'}
          aria-label={`Mark done ${task.title}`}
          onClick={() => move('done')}
        >
          Mark done
        </Button>
      </span>
      {modal}
    </>
  );
}
