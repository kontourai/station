import type { StartTaskStarterLaunchResult } from '@kontourai/station-contracts/starter-work';
import { taskWorkingDirectory } from '@kontourai/station-contracts/task-graph';
import type {
  TaskLaneDerivation,
  TaskNextAction,
} from '@kontourai/station-contracts/task-lane';
import { workItemRefKey } from '@kontourai/station-contracts/work-item-provider';
import { resolveWorkflowTaskMatch } from '@kontourai/station-contracts/workflow';
import {
  type GitStatusResult,
  type ProviderWorkItem,
  type RelationGraphLink,
  type TaskListRecord,
  type TaskRecord,
  taskQueries,
  useCreateTaskMutation,
  useDispatchTaskMutation,
  useLaunchStartTaskStarterMutation,
  useQueryClient,
  useStartTaskFromWorkItemMutation,
  useTaskClaimQuery,
  useTaskGraphQuery,
  useTasksQuery,
  useUpdateTaskStatusMutation,
  useWorkflowTasksQuery,
  useWorkItemClaimQuery,
  useWorkItemsQuery,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import type { FormEvent } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { WorkflowStatusLine } from '../../components/flow/WorkflowStatusLine';
import { PageSection } from '../../components/PageSection';
import { ProjectTaskBoard } from '../../components/ProjectTaskBoard';
import {
  ListRefreshActions,
  ListRefreshPull,
  ListRefreshStatus,
  refreshListQueries,
  useListRefresh,
} from '../../components/refresh/ListRefresh';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  READ_FAILURE_FALLBACK,
  SkeletonBlock,
  SkeletonList,
} from '../../components/state';
import { TaskPlanProgressForTask } from '../../components/TaskPlanProgress';
import { useAgents } from '../../contexts/AgentsContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { toastStore } from '../../contexts/ToastContext';
import { useOpenPullRequestInRegion } from '../../contexts/useOpenInRegion';
import { useShowSurface } from '../../contexts/useShowSurface';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { isStationReadAccessRefusal } from '../../lib/queryDefaults';
import { browserStarterWorkOperationStore } from '../../lib/starter-work-operation-store';
import { requestTaskShaping } from '../../lib/task-shaping';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { openSessionFromSummary } from '../../utils/openSession';
import { absoluteTime } from '../../utils/relativeTime';
import { ProjectTaskSharingControl } from './ProjectTaskSharingControl';
import {
  ProjectPullRequestRollup,
  TaskPullRequestRollup,
} from './TaskPullRequestRollup';
import {
  TASK_TONE,
  type TaskStatusPresentation,
} from './taskStatusPresentation';
import { useTaskBoardModel } from './useTaskBoardModel';
import '../ProjectPage.css';
import './ProjectTasksSection.css';
import { StatusChip } from '../../components/StatusChip';

/** Human-readable label for a claim actor (roadmap archive#584, part of epic
 * archive#580, S4) — used by both the local-task guard and the provider-item badge. */
function actorLabel(actor: {
  runtime: string;
  sessionId: string;
  human?: string | null;
}): string {
  if (actor.human) return actor.human;
  return `${actor.runtime}:${actor.sessionId}`;
}

function relationLabel(link: RelationGraphLink): string {
  const target =
    link.targetType === 'session'
      ? link.targetId.replace(/^task-/, '')
      : link.targetId;
  return `${link.relationType.replaceAll('_', ' ')} · ${link.targetType}:${target}`;
}

function sortTasks(tasks: TaskListRecord[]): TaskListRecord[] {
  return [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const KEPT_REASON_TEXT: Record<
  NonNullable<NonNullable<TaskRecord['taskWorktree']>['kept']>['reason'],
  string
> = {
  policy: 'the Project keeps Task worktrees',
  uncommitted: 'it has uncommitted changes',
  unpushed: 'it has unpushed commits',
  'session-running': 'a run in it was still working',
  'checked-out-elsewhere': 'another checkout needs the branch',
  'unsafe-config': 'its repository config names a program git would run',
  failed: 'cleaning it up failed',
};

const starterWorkOperations = browserStarterWorkOperationStore();

/**
 * A `workItemRef` is only a safe cross-provider join key when it is
 * globally namespaced (contract invariant on
 * `ProviderWorkItem.workItemRef`, e.g. `github:owner/repo#123`) — a bare,
 * unnamespaced id (no `:` separator) from a future backend could otherwise
 * collide with an unrelated local task's ref and false-hide a distinct
 * provider item (archive#583 finding). Namespaced refs join local↔external
 * on purpose (that's the point of the shared vocabulary); unnamespaced ones
 * never participate in the hide/dedupe decision in either direction.
 */
function isNamespacedWorkItemRef(ref: string): boolean {
  return ref.includes(':');
}

/**
 * Provider-backed work items to render alongside local tasks (archive#583, part of
 * epic archive#580, S3). Local-kind provider results are excluded — the local task
 * list above already renders those TaskRecords directly — and any item
 * whose (namespaced) `workItemRef` already matches an open local task's
 * `workItemRef` is excluded too, so a task that has already joined its
 * upstream work item doesn't render twice. A done or canceled Task no longer
 * holds its item (#4003 cardinality), so that item shows again and can start
 * a new Task. The tracker item itself stays read-only.
 */
function externalProviderItems(
  providers: Array<{ identity: { kind: string }; items: ProviderWorkItem[] }>,
  localTasks: TaskRecord[],
): ProviderWorkItem[] {
  const localWorkItemRefs = new Set(
    localTasks.flatMap((task) =>
      task.workItemRef &&
      isNamespacedWorkItemRef(task.workItemRef) &&
      task.status !== 'done' &&
      task.status !== 'canceled'
        ? [workItemRefKey(task.workItemRef)]
        : [],
    ),
  );
  return providers
    .filter((provider) => provider.identity.kind !== 'local')
    .flatMap((provider) => provider.items)
    .filter(
      (item) =>
        !item.workItemRef ||
        !isNamespacedWorkItemRef(item.workItemRef) ||
        // GitHub refs compare case-insensitively (#4003 review F5).
        !localWorkItemRefs.has(workItemRefKey(item.workItemRef)),
    );
}

function taskWorktreeDispatchFailure(error: unknown) {
  if (
    !(error instanceof StationHttpError) ||
    !error.code?.startsWith('task-worktree-')
  )
    return undefined;
  const details =
    error.details && typeof error.details === 'object' ? error.details : {};
  const path =
    'worktreePath' in details && typeof details.worktreePath === 'string'
      ? details.worktreePath
      : undefined;
  const changedPaths =
    error.code === 'task-worktree-project-dirty' &&
    'changedPaths' in details &&
    Array.isArray(details.changedPaths)
      ? details.changedPaths
          .filter((path): path is string => typeof path === 'string')
          .slice(0, 3)
      : [];
  const remainingChangedPathCount =
    'remainingChangedPathCount' in details &&
    typeof details.remainingChangedPathCount === 'number' &&
    Number.isSafeInteger(details.remainingChangedPathCount)
      ? details.remainingChangedPathCount
      : 0;
  return {
    path,
    message: error.message,
    changedPaths,
    remainingChangedPathCount,
  };
}

function taskDispatchErrorMessage(
  error: unknown,
  worktree: ReturnType<typeof taskWorktreeDispatchFailure>,
): string {
  if (worktree) return worktree.message;
  const detail = describeReadFailure(error);
  return detail === READ_FAILURE_FALLBACK ? 'Couldn’t start the Task.' : detail;
}

export function ProjectTasksSection({
  slug,
  active = true,
  projectId,
  projectWorkingDirectory,
  gitStatus,
  agents,
  presentation = 'list',
  onPresentationChange,
}: {
  slug: string;
  active?: boolean;
  projectId?: string;
  projectWorkingDirectory?: string;
  gitStatus?: GitStatusResult | null;
  agents?: string[];
  presentation?: 'list' | 'board';
  /** Offers the list/board toggle; the Project page owns the choice. */
  onPresentationChange?: (presentation: 'list' | 'board') => void;
}) {
  const { navigate } = useNavigation();
  const showSurface = useShowSurface();
  const openPullRequest = useOpenPullRequestInRegion();
  const agentSummaries = useAgents();
  const dispatchReasonId = useId();
  const starterId =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('starter')
      : null;
  const [starterLaunchProblem, setStarterLaunchProblem] = useState<
    | 'correlation'
    | 'failed'
    | 'aborted'
    | 'deferred'
    | 'unavailable'
    | 'indeterminate'
    | 'retry-state-corrupt'
    | 'retry-state-unavailable'
    | null
  >(null);
  const [starterLaunchReason, setStarterLaunchReason] = useState('');
  const queryClient = useQueryClient();
  // `= []` alone makes a failed read look like a project with no
  // tasks, so both panes below claimed "No tasks yet." / "Select a task." over
  // a read that never answered.
  const {
    data: tasksData,
    error: tasksError,
    refetch: refetchTasks,
    isLoading: tasksLoading,
    isFetching: tasksFetching,
  } = useTasksQuery(slug);
  const tasksAccessRefused = isStationReadAccessRefusal(tasksError);
  const tasks = tasksAccessRefused ? [] : (tasksData ?? []);
  const taskReadFailed = Boolean(
    tasksError &&
      (!tasksData?.length || presentation === 'board' || tasksAccessRefused),
  );
  const sortedTasks = sortTasks(tasks);
  const showPullRequestRollup = useSurfaceVisibilityFlags().has(
    'pull-request-agent-feedback',
  );
  const board = useTaskBoardModel({
    projectSlug: slug,
    tasks,
    tasksSettled: tasksData !== undefined && !taskReadFailed,
    agents: agentSummaries,
    // Only the board reads the forge; the list claims nothing about PRs.
    readPullRequests: presentation === 'board',
  });
  const tasksById = new Map(sortedTasks.map((task) => [task.id, task]));
  const [pendingTaskIds, setPendingTaskIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [collection, setCollection] = useState<'now' | 'backlog' | 'history'>(
    'now',
  );
  const collections = {
    now: sortedTasks.filter((task) =>
      ['ready', 'in_progress', 'blocked', 'review', 'verification'].includes(
        task.status,
      ),
    ),
    backlog: sortedTasks.filter((task) =>
      ['todo', 'triage'].includes(task.status),
    ),
    history: sortedTasks.filter((task) =>
      ['done', 'canceled'].includes(task.status),
    ),
  };
  const visibleTasks = collections[collection];
  const [title, setTitle] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [showRecordDetails, setShowRecordDetails] = useState(false);
  const [selectedProviderItemId, setSelectedProviderItemId] = useState('');
  const createTaskMutation = useCreateTaskMutation();
  const dispatchTaskMutation = useDispatchTaskMutation();
  const updateTaskStatusMutation = useUpdateTaskStatusMutation();
  const launchStarterMutation = useLaunchStartTaskStarterMutation();
  const startFromWorkItemMutation = useStartTaskFromWorkItemMutation();
  const [startFromWorkItemError, setStartFromWorkItemError] = useState('');
  const starterOperationId = useRef<string | null>(null);
  const selectedTask = sortedTasks.find((task) => task.id === selectedTaskId);
  const { data: taskGraph } = useTaskGraphQuery(selectedTaskId, {
    enabled: selectedTaskId.length > 0,
  });

  // archive#582: resolve the selected task's flow-agents sidecar — durable
  // workItemRef join first, then a collision-guarded title-slug heuristic
  // (suppressed entirely when 2+ project tasks normalize to the same slug).
  // Renders nothing when neither path yields a match.
  // A project can intentionally have no local workspace binding. These
  // sidecars resolve files from that binding, so do not ask their
  // workspace-only endpoints until one exists (archive#1501).
  const hasLocalWorkspace = Boolean(projectWorkingDirectory);
  const { data: workflowTasks = [] } = useWorkflowTasksQuery(slug, {
    enabled: hasLocalWorkspace,
  });
  const workflowMatch = selectedTask
    ? resolveWorkflowTaskMatch(selectedTask, sortedTasks, workflowTasks)
    : undefined;

  // archive#583: provider seam — local backend items render as the task list above
  // (unchanged); provider-backed items from other backends (e.g. the
  // flow-agents-contract GitHub backend) render as additional, visually
  // distinguished rows below them.
  const {
    data: workItemsData,
    error: workItemsError,
    isLoading: workItemsLoading,
    isFetching: workItemsFetching,
    refetch: refetchWorkItems,
  } = useWorkItemsQuery(slug, { enabled: active && hasLocalWorkspace });
  const { namespace } = useAuthorityPersistence();
  const tasksListRef = useRef<HTMLDivElement>(null);
  const taskListRefresh = useListRefresh({
    scope: JSON.stringify([namespace, projectId, slug]),
    enabled: active && presentation === 'list',
    refresh: () =>
      refreshListQueries(
        refetchTasks,
        board.sessions.refetch,
        ...(hasLocalWorkspace ? [refetchWorkItems] : []),
      ),
  });
  const providerItems = externalProviderItems(
    isStationReadAccessRefusal(workItemsError)
      ? []
      : (workItemsData?.providers ?? []),
    sortedTasks,
  );
  const selectedProviderItem = providerItems.find(
    (item) => item.id === selectedProviderItemId,
  );

  // archive#584: AssignmentProvider claim state. The local task's own claim (keyed
  // by taskId, so the guard also knows "claimed by me" vs "by another
  // actor") drives the Dispatch guard; the selected provider item's claim
  // (keyed by its raw workItemRef — it has no local task yet) is
  // read-only/informational, matching that row's existing "dispatch is not
  // available for this item yet" read-only detail pane.
  const { data: taskClaim } = useTaskClaimQuery(selectedTaskId, {
    enabled: Boolean(selectedTask?.workItemRef),
  });
  const { data: providerItemClaim } = useWorkItemClaimQuery(
    slug,
    selectedProviderItem?.workItemRef,
  );

  // Reconcile a stranded selection (archive#583 finding): the 30s
  // useWorkItemsQuery/useTasksQuery refetch can move, dedupe, or drop the
  // currently selected row (provider board movement, a local task deletion,
  // a provider going unavailable). Without this, the detail pane would keep
  // rendering "Select a task" forever once the selected id no longer
  // resolves against the latest data — clear it so the fallback below picks
  // a sane default instead.
  useEffect(() => {
    if (
      selectedTaskId &&
      !sortedTasks.some((task) => task.id === selectedTaskId)
    ) {
      setSelectedTaskId('');
    }
  }, [selectedTaskId, sortedTasks]);

  useEffect(() => {
    if (
      selectedProviderItemId &&
      !providerItems.some((item) => item.id === selectedProviderItemId)
    ) {
      setSelectedProviderItemId('');
    }
  }, [selectedProviderItemId, providerItems]);

  useEffect(() => {
    if (!selectedTaskId && !selectedProviderItemId && sortedTasks[0]) {
      setSelectedTaskId(sortedTasks[0].id);
    }
  }, [selectedTaskId, selectedProviderItemId, sortedTasks]);

  async function invalidateTasks(taskId?: string) {
    await queryClient.invalidateQueries({
      queryKey: taskQueries.list(slug).queryKey,
    });
    if (taskId) {
      await queryClient.invalidateQueries({
        queryKey: taskQueries.graph(taskId).queryKey,
      });
    }
  }

  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextTitle = title.trim();
    if (!nextTitle) return;
    const createInput = {
      projectId: slug,
      title: nextTitle,
      agentId: agents?.[0],
      createdBy: 'user',
      workspaceBinding: {
        workingDirectory: projectWorkingDirectory,
        repoRoot: gitStatus?.isRepo ? gitStatus.repoRoot : undefined,
        worktreePath: gitStatus?.isRepo ? gitStatus.repoRoot : undefined,
        branch: gitStatus?.isRepo ? gitStatus.branch : undefined,
        sourceSurface: 'ui',
      },
    };
    if (starterId === 'start-task') {
      setStarterLaunchProblem(null);
      setStarterLaunchReason('');
      const reservation = await starterWorkOperations.reserve(slug);
      if (reservation.state === 'corrupt') {
        setStarterLaunchProblem('retry-state-corrupt');
        return;
      }
      if (reservation.state === 'unavailable') {
        setStarterLaunchProblem('retry-state-unavailable');
        return;
      }
      const operationId = reservation.operationId;
      starterOperationId.current = operationId;
      let launched: StartTaskStarterLaunchResult;
      try {
        launched = await launchStarterMutation.mutateAsync({
          starterId,
          operationId,
          task: createInput,
          dispatch: {
            agentId: agents?.[0],
            runtimeConfig: projectWorkingDirectory
              ? { cwd: projectWorkingDirectory }
              : undefined,
          },
        });
      } catch (error) {
        setStarterLaunchProblem('unavailable');
        setStarterLaunchReason(describeReadFailure(error));
        return;
      }
      if (launched.state !== 'started') {
        setStarterLaunchProblem(launched.state);
        setStarterLaunchReason(launched.reason);
        return;
      }
      setTitle('');
      const cleared = await starterWorkOperations.clear(slug, operationId);
      if (cleared.state === 'cleared') {
        starterOperationId.current = null;
      } else {
        toastStore.show(
          'The Task was created, but this device could not clear its retry state. Reopening Starter Work may return to the same Task.',
          undefined,
          12_000,
        );
      }
      selectLocalTask(launched.task.id);
      await invalidateTasks(launched.task.id);
      if (launched.correlation.state === 'bound') {
        queryClient.setQueryData(['starter-work', starterId], {
          state: 'bound',
          binding: launched.correlation.binding,
        });
      }
      if (launched.correlation.state !== 'bound') {
        setStarterLaunchProblem('correlation');
        setStarterLaunchReason(launched.correlation.reason);
        navigate(`/tasks/${encodeURIComponent(launched.task.id)}`, {
          starter: starterId,
          starterLink: 'not-verified',
        });
        return;
      }
      if (launched.dispatch.state !== 'dispatched') {
        setStarterLaunchProblem(launched.dispatch.state);
        setStarterLaunchReason(launched.dispatch.reason);
        navigate(`/tasks/${encodeURIComponent(launched.task.id)}`, {
          starter: starterId,
          starterLink: 'not-verified',
        });
        return;
      }
      navigate(`/tasks/${encodeURIComponent(launched.task.id)}`);
      return;
    }
    const task = await createTaskMutation.mutateAsync(createInput);
    setTitle('');
    selectLocalTask(task.id);
    await invalidateTasks(task.id);
    navigate(`/tasks/${encodeURIComponent(task.id)}`);
  }

  function dispatchInput(task: TaskRecord & { agentId: string }) {
    return {
      taskId: task.id,
      dispatch: {
        agentId: task.agentId,
        skillName: task.skillName,
        runtimeConfig: projectWorkingDirectory
          ? { cwd: projectWorkingDirectory }
          : undefined,
        sourceSurface: 'project-page' as const,
      },
    };
  }

  const selectedDispatchError =
    dispatchTaskMutation.variables?.taskId === selectedTask?.id
      ? dispatchTaskMutation.error
      : undefined;
  const worktreeFailure = taskWorktreeDispatchFailure(selectedDispatchError);
  const visibleTaskDetails = useRef<string | undefined>(undefined);
  visibleTaskDetails.current =
    presentation === 'list' && showRecordDetails && !selectedProviderItem
      ? selectedTask?.id
      : undefined;

  async function dispatchSelectedTask() {
    if (!selectedTask?.agentId?.trim()) return;
    let result: Awaited<ReturnType<typeof dispatchTaskMutation.mutateAsync>>;
    try {
      result = await dispatchTaskMutation.mutateAsync(
        dispatchInput({ ...selectedTask, agentId: selectedTask.agentId }),
      );
    } catch {
      return; // The selected Task displays the mutation's refusal below.
    }
    selectLocalTask(result.task.id);
    await invalidateTasks(result.task.id);
  }

  function openTask(taskId: string) {
    navigate(`/tasks/${encodeURIComponent(taskId)}`);
  }

  /** A card's one next action (derived Task lanes). */
  async function runTaskAction(taskId: string, action: TaskNextAction) {
    const task = tasksById.get(taskId);
    if (!task) return;
    switch (action.kind) {
      case 'open-task':
        openTask(taskId);
        return;
      case 'open-session': {
        const session = board.sessionsById.get(action.sessionId);
        if (session) openSessionFromSummary(session, showSurface);
        else openTask(taskId);
        return;
      }
      case 'open-pull-request': {
        const { pullRequest, url } = action;
        const opened = openPullRequest?.(
          {
            host: pullRequest.host,
            owner: pullRequest.repository.owner,
            repository: pullRequest.repository.name,
            ref: pullRequest.ref,
          },
          projectId ?? null,
        );
        if (opened?.ok) return;
        if (url) window.open(url, '_blank', 'noopener,noreferrer');
        else toastStore.show('This pull request can’t be opened here.');
        return;
      }
      case 'mark-done':
      case 'dispatch': {
        setPendingTaskIds((ids) => new Set(ids).add(taskId));
        try {
          if (action.kind === 'mark-done')
            await updateTaskStatusMutation.mutateAsync({
              taskId,
              status: 'done',
            });
          else if (task.agentId?.trim())
            await dispatchTaskMutation.mutateAsync(
              dispatchInput({ ...task, agentId: task.agentId }),
            );
          await invalidateTasks(taskId);
        } catch (error) {
          if (action.kind === 'dispatch') {
            if (visibleTaskDetails.current === taskId) return;
            const worktreeFailure = taskWorktreeDispatchFailure(error);
            const guidance = worktreeFailure?.path
              ? 'Couldn’t start the Task. Open Details for the worktree path.'
              : worktreeFailure?.changedPaths.length
                ? 'Couldn’t start the Task. Open Details for the changed files.'
                : taskDispatchErrorMessage(error, worktreeFailure);
            toastStore.show(guidance);
          } else {
            toastStore.show(
              `Couldn’t mark the Task done. ${describeReadFailure(error)}`,
            );
          }
        } finally {
          setPendingTaskIds((ids) => {
            const next = new Set(ids);
            next.delete(taskId);
            return next;
          });
        }
        return;
      }
    }
  }

  /**
   * Start Task on a board item (#4003): the server observes the item, creates
   * the Task with the item's body and latest comments as its brief, or answers
   * with the item's open Task, which this opens instead.
   */
  async function startTaskFromProviderItem(item: ProviderWorkItem) {
    if (!item.workItemRef) return;
    setStartFromWorkItemError('');
    let result: Awaited<
      ReturnType<typeof startFromWorkItemMutation.mutateAsync>
    >;
    try {
      result = await startFromWorkItemMutation.mutateAsync({
        projectId: slug,
        workItemRef: item.workItemRef,
        agentId: agents?.[0],
        workspaceBinding: {
          workingDirectory: projectWorkingDirectory,
          repoRoot: gitStatus?.isRepo ? gitStatus.repoRoot : undefined,
          worktreePath: gitStatus?.isRepo ? gitStatus.repoRoot : undefined,
          branch: gitStatus?.isRepo ? gitStatus.branch : undefined,
          sourceSurface: 'ui',
        },
      });
    } catch (error) {
      setStartFromWorkItemError(describeReadFailure(error));
      return;
    }
    // The item's open Task is in another Project: say so here, and stay on
    // this board rather than open a Task this Project does not hold.
    if ('elsewhere' in result && result.elsewhere) {
      setStartFromWorkItemError(
        'This item already has an open Task in another Project.',
      );
      return;
    }
    if (result.existing)
      toastStore.show('This item already has an open Task. Opening it.');
    else if (!result.briefSaved)
      toastStore.show(
        'The Task was created, but the item’s description could not be copied into it. Open the item to read it.',
        undefined,
        12_000,
      );
    await invalidateTasks(result.task.id);
    navigate(`/tasks/${encodeURIComponent(result.task.id)}`);
  }

  function selectLocalTask(taskId: string) {
    setSelectedProviderItemId('');
    setSelectedTaskId(taskId);
  }

  function selectProviderItem(itemId: string) {
    setStartFromWorkItemError('');
    setSelectedTaskId('');
    setSelectedProviderItemId(itemId);
  }

  const links = taskGraph?.links ?? [];
  const binding = selectedTask?.workspaceBinding;

  return (
    <PageSection
      className={
        presentation === 'list'
          ? 'project-tasks-section project-tasks-section--list'
          : 'project-tasks-section'
      }
      title="Tasks"
      description="Goals you and your agents are working through in this Project."
      actions={
        <>
          {onPresentationChange ? (
            <fieldset
              className="project-tasks-section__view-toggle"
              aria-label="Show Tasks as"
            >
              {(['board', 'list'] as const).map((view) => (
                <Button
                  key={view}
                  size="sm"
                  active={presentation === view}
                  aria-pressed={presentation === view}
                  onClick={() => onPresentationChange(view)}
                >
                  {view === 'board' ? 'Board' : 'List'}
                </Button>
              ))}
            </fieldset>
          ) : null}
          {presentation === 'list' ? (
            <ListRefreshActions
              label="Task list actions"
              refreshLabel="Refresh tasks"
              refresh={taskListRefresh}
            />
          ) : (
            <Button onClick={() => void refetchTasks()}>Refresh Tasks</Button>
          )}
          {/* The starter form replaces New Task, except when its own record is
              unreadable: then New Task is the way forward the message names. */}
          {(starterId !== 'start-task' ||
            starterLaunchProblem === 'retry-state-corrupt') && (
            <Button
              variant="primary"
              onClick={() => requestTaskShaping({ projectSlug: slug })}
            >
              New Task
            </Button>
          )}
        </>
      }
    >
      {presentation === 'board' && showPullRequestRollup && (
        <ProjectPullRequestRollup entries={board.pullRequests.entries} />
      )}
      {presentation === 'list' && (
        <nav
          className="project-tasks-section__collections"
          aria-label="Task collection"
        >
          {(['now', 'backlog', 'history'] as const).map((id) => (
            <Button
              key={id}
              active={collection === id}
              aria-pressed={collection === id}
              onClick={() => {
                setCollection(id);
                setShowRecordDetails(false);
              }}
            >
              {{ now: 'Now', backlog: 'Backlog', history: 'History' }[id]} ·{' '}
              {collections[id].length}
            </Button>
          ))}
        </nav>
      )}

      {starterId === 'start-task' && (
        <form className="project-page__task-form" onSubmit={createTask}>
          <input
            className="project-page__task-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="What should the agent work on?"
            aria-label="Task title"
          />
          <button
            className="project-page__add-btn project-page__add-btn--primary"
            type="submit"
            disabled={
              !title.trim() ||
              createTaskMutation.isPending ||
              launchStarterMutation.isPending
            }
          >
            Add task
          </button>
        </form>
      )}
      {/*
        station#3965: these six sentences are what a person reads after
        pressing "Add task", and every one of them used to name the mechanism
        instead of the outcome — "Starter correlation is NOT_VERIFIED",
        "dispatch is indeterminate", "retry state is corrupt". Each now leads
        with what happened to the reader's work, says plainly what we could
        not confirm, and names the one thing they can do next. `NOT_VERIFIED`
        is an internal verification token; it stays on the wire and off the
        screen.
*/}
      {starterLaunchProblem === 'correlation' && (
        <p role="status">
          Your task was created and opened. Your first-task step may still look
          unfinished; you can link it from the task.
        </p>
      )}
      {starterLaunchProblem === 'indeterminate' && (
        <p role="status">
          Your task was created, but we couldn’t tell whether the agent started
          working on it. Open the task to see before starting it again.
        </p>
      )}
      {starterLaunchProblem === 'retry-state-corrupt' && (
        <p role="status">
          This device’s record of your first-task setup can’t be read, so
          Station won’t start it here. Create the task with New Task instead.
        </p>
      )}
      {starterLaunchProblem === 'retry-state-unavailable' && (
        <p role="status">
          Nothing was started. This device can’t reach its record of your
          first-task setup; try again later.
        </p>
      )}
      {starterLaunchProblem === 'deferred' && (
        <p role="status">
          Waiting for the agent to be ready. {starterLaunchReason} Try again
          then; it reuses the same task.
        </p>
      )}
      {starterLaunchProblem &&
        starterLaunchProblem !== 'correlation' &&
        starterLaunchProblem !== 'deferred' &&
        starterLaunchProblem !== 'indeterminate' &&
        starterLaunchProblem !== 'retry-state-corrupt' &&
        starterLaunchProblem !== 'retry-state-unavailable' && (
          <p role="status">
            Station stopped before starting the work ({starterLaunchProblem}).{' '}
            {starterLaunchReason} Try again once Station says it is safe — this
            picks up the same task rather than making another.
          </p>
        )}

      <div
        className={`project-page__task-grid${presentation === 'board' ? ' project-page__task-grid--board' : ' project-tasks-section__list-layout'}`}
      >
        <div
          ref={tasksListRef}
          className={
            taskReadFailed ||
            (sortedTasks.length === 0 && providerItems.length === 0)
              ? 'project-page__task-list project-page__task-list--state'
              : presentation === 'board'
                ? 'project-page__task-list project-page__task-list--board'
                : 'project-page__task-list'
          }
        >
          <ListRefreshPull
            surfaceRef={tasksListRef}
            refresh={presentation === 'list' ? taskListRefresh : undefined}
          >
            {presentation === 'list' && tasksError && !taskReadFailed && (
              <ErrorState
                variant="compact"
                title="Showing last known results"
                action={
                  <Button
                    size="sm"
                    onClick={() => void taskListRefresh.run(true)}
                  >
                    Retry
                  </Button>
                }
              />
            )}
            {presentation === 'list' && workItemsError && (
              <ErrorState
                variant="compact"
                title="Couldn’t refresh linked work"
                action={
                  <Button size="sm" onClick={() => taskListRefresh.run()}>
                    Retry
                  </Button>
                }
              />
            )}
            {taskReadFailed ? (
              <ErrorState
                variant="compact"
                title="Unable to load tasks"
                description={describeReadFailure(tasksError)}
                action={
                  <Button
                    size="sm"
                    onClick={() =>
                      void (presentation === 'list'
                        ? taskListRefresh.run(true)
                        : refetchTasks())
                    }
                  >
                    Retry
                  </Button>
                }
              />
            ) : (tasksLoading || workItemsLoading) &&
              sortedTasks.length === 0 &&
              providerItems.length === 0 ? (
              <SkeletonList count={3} label="Loading tasks" />
            ) : sortedTasks.length === 0 && providerItems.length === 0 ? (
              /* empty-state action: New Task sits in the section header */
              presentation === 'list' && workItemsError ? null : (
                <Empty
                  variant="compact"
                  label="Start a Task"
                  description="Describe a goal and work through it here."
                />
              )
            ) : (
              <>
                {presentation === 'board' ? (
                  board.status === 'loading' ? (
                    <SkeletonBlock count={3} label="Loading the Task board" />
                  ) : (
                    <>
                      {board.sessions.failed ? (
                        <ErrorState
                          variant="compact"
                          title="Couldn’t read agent runs."
                          description="Lanes may be out of date."
                          action={
                            <Button
                              size="sm"
                              onClick={() => void board.sessions.refetch()}
                            >
                              Retry
                            </Button>
                          }
                        />
                      ) : null}
                      {board.pullRequests.failed ? (
                        <ErrorState
                          variant="compact"
                          title="Couldn’t refresh pull requests"
                          description={
                            board.pullRequests.asOf
                              ? `Showing pull requests as of ${absoluteTime(Date.parse(board.pullRequests.asOf))}.`
                              : 'Pull request states are not shown.'
                          }
                          action={
                            <Button
                              size="sm"
                              onClick={board.pullRequests.refetch}
                            >
                              Retry
                            </Button>
                          }
                        />
                      ) : null}
                      <ProjectTaskBoard
                        partition={board.partition}
                        derivations={board.derivations}
                        presentations={board.presentations}
                        tasks={tasksById}
                        settled={board.pullRequests.settled}
                        projectBranch={
                          gitStatus?.isRepo ? gitStatus.branch : undefined
                        }
                        pendingTaskIds={pendingTaskIds}
                        notice={
                          board.pullRequests.checking ? (
                            <SkeletonBlock
                              count={1}
                              label="Checking pull requests"
                              className="project-task-board__checking"
                            />
                          ) : undefined
                        }
                        onOpenTask={openTask}
                        onAction={(taskId, action) =>
                          void runTaskAction(taskId, action)
                        }
                      />
                    </>
                  )
                ) : (
                  visibleTasks.map((task) => (
                    <div
                      className="project-tasks-section__outcome"
                      key={task.id}
                    >
                      <a
                        className="project-tasks-section__open"
                        href={`/tasks/${encodeURIComponent(task.id)}`}
                        onClick={(event) => {
                          if (!isPlainLeftClick(event)) return;
                          event.preventDefault();
                          navigate(`/tasks/${encodeURIComponent(task.id)}`);
                        }}
                      >
                        <span className="project-tasks-section__title">
                          {task.title}
                        </span>
                        <span className="project-page__task-row-meta">
                          <TaskDerivedBadge
                            presentation={
                              board.status === 'ready'
                                ? board.presentations.get(task.id)
                                : undefined
                            }
                          />
                          {task.agentId?.trim() && (
                            <span>Agent: {task.agentId}</span>
                          )}
                          {task.priority !== 'normal' && (
                            <span>{task.priority}</span>
                          )}
                        </span>
                        <TaskPlanProgressForTask
                          sessionId={
                            board.derivations.get(task.id)?.evidence.sessionId
                          }
                          running={isRunning(board.derivations.get(task.id))}
                        />
                        <span className="project-tasks-section__next">
                          Open Task
                        </span>
                      </a>
                      {board.pullRequests.entries?.[task.id]
                        ?.linkedPullRequests !== undefined && (
                        <TaskPullRequestRollup
                          entry={board.pullRequests.entries[task.id]}
                          projectId={projectId}
                        />
                      )}
                      <Button
                        size="sm"
                        aria-label={`Details for ${task.title}`}
                        aria-expanded={
                          showRecordDetails && selectedTaskId === task.id
                        }
                        onClick={() => {
                          selectLocalTask(task.id);
                          setShowRecordDetails(true);
                        }}
                      >
                        Details
                      </Button>
                    </div>
                  ))
                )}
                {presentation === 'list' && visibleTasks.length === 0 && (
                  <p className="project-tasks-section__collection-empty">
                    {
                      {
                        now: 'Nothing active right now.',
                        backlog: 'The backlog is clear.',
                        history: 'Completed and canceled Tasks appear here.',
                      }[collection]
                    }
                  </p>
                )}
              </>
            )}
            {(presentation === 'list' || !taskReadFailed) &&
              providerItems.map((item) => (
                <button
                  className={`project-page__task-row ${
                    item.id === selectedProviderItemId
                      ? 'project-page__task-row--active'
                      : ''
                  }`}
                  key={item.id}
                  type="button"
                  onClick={() => selectProviderItem(item.id)}
                >
                  <span className="project-page__task-row-title">
                    {item.title}
                  </span>
                  <span className="project-page__task-row-meta">
                    <span
                      className="project-page__task-row-chip"
                      data-testid="provider-chip"
                    >
                      {item.provider.label}
                    </span>{' '}
                    {item.status}
                  </span>
                </button>
              ))}
          </ListRefreshPull>
          {presentation === 'list' && (
            <ListRefreshStatus
              activity="Refreshing tasks…"
              phase={taskListRefresh.phase}
              updating={
                !tasksLoading &&
                (tasksFetching || board.sessions.fetching || workItemsFetching)
              }
            />
          )}
        </div>

        <div
          className="project-page__task-detail"
          hidden={
            presentation === 'board'
              ? !selectedProviderItem
              : !showRecordDetails && !selectedProviderItem
          }
        >
          {presentation === 'list' &&
            showRecordDetails &&
            !selectedProviderItem && (
              <Button size="sm" onClick={() => setShowRecordDetails(false)}>
                Close details
              </Button>
            )}
          {selectedProviderItem ? (
            <>
              <div className="project-page__task-detail-header">
                <div>
                  <div className="project-page__task-detail-title">
                    {selectedProviderItem.title}
                  </div>
                  <div className="project-page__task-detail-meta">
                    <span
                      className="project-page__task-row-chip"
                      data-testid="source-chip-detail"
                    >
                      {selectedProviderItem.provider.label}
                    </span>{' '}
                    {selectedProviderItem.status} · read-only
                  </div>
                  {selectedProviderItem.url && (
                    <div className="project-page__task-detail-meta">
                      <a
                        href={selectedProviderItem.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {selectedProviderItem.url}
                      </a>
                    </div>
                  )}
                  {providerItemClaim?.state === 'claimed' &&
                    providerItemClaim.actor && (
                      <div
                        className="project-page__task-detail-meta"
                        data-testid="provider-claim-badge"
                      >
                        Claimed by {actorLabel(providerItemClaim.actor)}
                      </div>
                    )}
                </div>
                {selectedProviderItem.workItemRef ? (
                  <div className="project-page__task-detail-actions project-page__task-detail-actions--start">
                    <Button
                      className="project-page__start-task"
                      variant="primary"
                      pending={startFromWorkItemMutation.isPending}
                      pendingLabel="Starting…"
                      onClick={() =>
                        void startTaskFromProviderItem(selectedProviderItem)
                      }
                    >
                      Start Task
                    </Button>
                  </div>
                ) : null}
              </div>
              {startFromWorkItemError ? (
                <p className="project-page__task-detail-meta" role="alert">
                  Couldn’t start a Task from this item. {startFromWorkItemError}
                </p>
              ) : (
                <div className="project-page__task-empty">
                  {selectedProviderItem.workItemRef
                    ? 'Start Task copies this item’s description and latest comments into a new Task, or opens the item’s open Task.'
                    : 'This item has no tracker reference, so a Task can’t be started from it.'}
                </div>
              )}
            </>
          ) : selectedTask ? (
            <>
              <div className="project-page__task-detail-header">
                <div>
                  <div className="project-page__task-detail-title">
                    {selectedTask.title}
                  </div>
                  <div className="project-page__task-detail-meta">
                    {selectedTask.sessionId ? 'Run linked' : 'No session yet'}
                  </div>
                  {taskClaim?.state === 'claimed-by-me' && (
                    <div
                      className="project-page__task-detail-meta"
                      data-testid="task-claim-badge"
                    >
                      Claimed by you
                    </div>
                  )}
                  {taskClaim?.state === 'claimed-by-other' &&
                    taskClaim.actor && (
                      <div
                        className="project-page__task-detail-meta"
                        data-testid="task-claim-badge"
                      >
                        Claimed by {actorLabel(taskClaim.actor)}
                      </div>
                    )}
                  {!selectedTask.agentId?.trim() && (
                    <div
                      className="project-page__task-detail-meta"
                      role="status"
                      id={dispatchReasonId}
                    >
                      Dispatch needs an agent, and this Task has none. See{' '}
                      <a
                        href={`/projects/${encodeURIComponent(slug)}/edit?section=agents`}
                        onClick={(event) => {
                          if (!isPlainLeftClick(event)) return;
                          event.preventDefault();
                          navigate(
                            `/projects/${encodeURIComponent(slug)}/edit`,
                            {
                              section: 'agents',
                            },
                          );
                        }}
                      >
                        Project settings › Agents
                      </a>
                      .
                    </div>
                  )}
                  {workflowMatch && (
                    <WorkflowStatusLine
                      entry={{
                        taskSlug: workflowMatch.match.taskSlug,
                        status: workflowMatch.match.status,
                        phase: workflowMatch.match.phase,
                        currentStep: workflowMatch.match.flowRun?.current_step,
                        openGateIds: workflowMatch.match.flowRun?.open_gate_ids,
                        matchKind: workflowMatch.kind,
                      }}
                    />
                  )}
                </div>
                <div className="project-page__task-detail-actions">
                  <button
                    className="project-page__add-btn"
                    type="button"
                    onClick={() =>
                      navigate(`/tasks/${encodeURIComponent(selectedTask.id)}`)
                    }
                  >
                    Open Task
                  </button>
                  <button
                    className="project-page__add-btn"
                    type="button"
                    aria-describedby={
                      !selectedTask.agentId?.trim()
                        ? dispatchReasonId
                        : undefined
                    }
                    disabled={
                      !selectedTask.agentId?.trim() ||
                      dispatchTaskMutation.isPending ||
                      selectedTask.status === 'done' ||
                      selectedTask.status === 'canceled' ||
                      taskClaim?.state === 'claimed-by-other'
                    }
                    onClick={dispatchSelectedTask}
                  >
                    {taskClaim?.state === 'claimed-by-other'
                      ? 'Claimed by another actor'
                      : 'Dispatch'}
                  </button>
                </div>
              </div>
              {selectedDispatchError && (
                <div className="project-page__task-dispatch-error" role="alert">
                  <div>
                    {taskDispatchErrorMessage(
                      selectedDispatchError,
                      worktreeFailure,
                    )}
                  </div>
                  {worktreeFailure?.path && (
                    <code dir="ltr">{worktreeFailure.path}</code>
                  )}
                  {worktreeFailure &&
                    worktreeFailure.changedPaths.length > 0 && (
                      <ul>
                        {worktreeFailure.changedPaths.map((path) => (
                          <li key={path}>
                            <code dir="ltr">{path}</code>
                          </li>
                        ))}
                        {worktreeFailure.remainingChangedPathCount > 0 && (
                          <li>
                            {worktreeFailure.remainingChangedPathCount} more
                          </li>
                        )}
                      </ul>
                    )}
                </div>
              )}
              <details className="project-page__task-record-details">
                <summary>Details</summary>
                <dl className="project-page__task-binding">
                  {selectedTask.sessionId && (
                    <div>
                      <dt>Session</dt>
                      <dd>{selectedTask.sessionId}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Working directory</dt>
                    <dd>
                      {taskWorkingDirectory(selectedTask) ?? 'Unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt>Project Git top-level</dt>
                    <dd>{binding?.repoRoot ?? 'Unavailable'}</dd>
                  </div>
                  <div>
                    <dt>Worktree</dt>
                    <dd>
                      {selectedTask.taskWorktreeUnknown
                        ? 'Unknown (worktree record unreadable)'
                        : (selectedTask.taskWorktree?.path ??
                          binding?.worktreePath ??
                          'Unavailable')}
                    </dd>
                  </div>
                  <div>
                    <dt>Branch</dt>
                    <dd>
                      {selectedTask.taskWorktreeUnknown
                        ? 'Unknown (worktree record unreadable)'
                        : (selectedTask.taskWorktree?.branch ??
                          binding?.branch ??
                          'Unavailable')}
                    </dd>
                  </div>
                  {selectedTask.taskWorktree?.kept ? (
                    <div>
                      <dt>Kept</dt>
                      <dd>
                        {selectedTask.taskWorktree.kept.detail ??
                          KEPT_REASON_TEXT[
                            selectedTask.taskWorktree.kept.reason
                          ]}
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>Agent</dt>
                    <dd>{selectedTask.agentId ?? 'Unavailable'}</dd>
                  </div>
                </dl>
              </details>
              <ProjectTaskSharingControl
                slug={slug}
                projectId={projectId}
                task={{
                  id: selectedTask.id,
                  createdAt: selectedTask.createdAt,
                }}
              />
              <details className="project-page__task-record-details">
                <summary>References</summary>
                <div className="project-page__relation-timeline">
                  {links.length === 0 ? (
                    <div className="project-page__task-empty">
                      No relations recorded.
                    </div>
                  ) : (
                    links.map((link) => (
                      <div className="project-page__relation-row" key={link.id}>
                        <span className="project-page__relation-dot" />
                        <span>{relationLabel(link)}</span>
                      </div>
                    ))
                  )}
                </div>
              </details>
            </>
          ) : (
            /* empty-state action: task selection list is adjacent */
            <Empty variant="compact" label="Nothing selected" />
          )}
        </div>
      </div>
    </PageSection>
  );
}

function isRunning(derivation: TaskLaneDerivation | undefined) {
  return (
    derivation?.placement.kind === 'lane' &&
    derivation.placement.lane === 'running'
  );
}

/** A list row's one status: the same presentation the board card prints. */
function TaskDerivedBadge({
  presentation,
}: {
  presentation: TaskStatusPresentation | undefined;
}) {
  if (!presentation) return null;
  return (
    <StatusChip tone={TASK_TONE[presentation.tone].badge}>
      {presentation.detail
        ? `${presentation.word} · ${presentation.detail}`
        : presentation.word}
    </StatusChip>
  );
}
