import type { StartTaskStarterLaunchResult } from '@kontourai/station-contracts/starter-work';
import type {
  TaskLaneDerivation,
  TaskNextAction,
} from '@kontourai/station-contracts/task-lane';
import { workItemRefKey } from '@kontourai/station-contracts/work-item-provider';
import { resolveWorkflowTaskMatch } from '@kontourai/station-contracts/workflow';
import {
  type GitStatusResult,
  type ProviderWorkItem,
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
import { useEffect, useRef, useState } from 'react';
import { useAutomationNewItemsEnabled } from '../../components/automationNewItems';
import { Button } from '../../components/Button';
import { IconButton } from '../../components/IconButton';
import { RefreshGlyph } from '../../components/icons/Glyph';
import { HideableHeldReadNote } from '../../components/notifications/HideableHeldReadNote';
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
  describeWriteFailure,
  Empty,
  ErrorState,
  READ_FAILURE_FALLBACK,
  readFailureRetryable,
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
import { describeStationFailure } from '../../utils/stationFailure';
import { STATION_FLEET_PREVIEW } from '../station/station-sections';
import { FlowFleetDispatch } from './FlowFleetDispatch';
import { GitHubIssueImport } from './GitHubIssueImport';
import { IssueTrackerButton } from './IssueTrackerButton';
import {
  LocalTaskDetail,
  ProviderItemDetail,
  TaskDetailPane,
} from './ProjectTaskDetail';
import {
  ProjectPullRequestRollup,
  TaskPullRequestRollup,
} from './TaskPullRequestRollup';
import { dispatchTarget } from './taskDispatch';
import {
  TASK_TONE,
  type TaskStatusPresentation,
} from './taskStatusPresentation';
import { useTaskBoardModel } from './useTaskBoardModel';
import '../ProjectPage.css';
import './ProjectTasksSection.css';
import { StatusChip } from '../../components/StatusChip';

function sortTasks(tasks: TaskListRecord[]): TaskListRecord[] {
  return [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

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
    parentPath:
      'worktreeParentPath' in details &&
      typeof details.worktreeParentPath === 'string'
        ? details.worktreeParentPath
        : undefined,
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
  const detail = describeWriteFailure(error, 'start the Task');
  return detail === READ_FAILURE_FALLBACK ? 'Couldn’t start the Task.' : detail;
}

export function ProjectTasksSection({
  slug,
  active = true,
  projectId,
  projectName,
  projectWorkingDirectory,
  gitStatus,
  agents,
  presentation = 'list',
  onPresentationChange,
}: {
  slug: string;
  active?: boolean;
  projectId?: string;
  projectName?: string;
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
  const automationNewItems = useAutomationNewItemsEnabled();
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
    dataUpdatedAt: tasksUpdatedAt = 0,
  } = useTasksQuery(slug);
  const tasksAccessRefused = isStationReadAccessRefusal(tasksError);
  const tasks = tasksAccessRefused ? [] : (tasksData ?? []);
  const taskReadFailed = Boolean(
    tasksError &&
      (!tasksData?.length || presentation === 'board' || tasksAccessRefused),
  );
  const sortedTasks = sortTasks(tasks);
  const flags = useSurfaceVisibilityFlags();
  const [importProject, setImportProject] = useState<string>();
  const showPullRequestRollup = flags.has('pull-request-agent-feedback');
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
        setStarterLaunchReason(describeWriteFailure(error, 'start the Task'));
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

  /** Dispatch for a Task, or null: the one eligibility decision. */
  function dispatchable(task: TaskRecord) {
    return dispatchTarget(
      task,
      // The claim is read for the selected Task only; the server decides the rest.
      task.id === selectedTaskId ? taskClaim : undefined,
      dispatchTaskMutation.isPending || pendingTaskIds.has(task.id),
    );
  }

  // The claim is read for the selected Task only. Where it is known and the
  // one decision refuses, the card's Start is shown blocked, not offered and
  // then refused by the handler.
  const startBlockedTaskIds: ReadonlySet<string> = new Set(
    selectedTask && taskClaim && !dispatchable(selectedTask)
      ? [selectedTask.id]
      : [],
  );

  async function dispatchSelectedTask() {
    const target = selectedTask && dispatchable(selectedTask);
    if (!target) return;
    let result: Awaited<ReturnType<typeof dispatchTaskMutation.mutateAsync>>;
    try {
      result = await dispatchTaskMutation.mutateAsync(dispatchInput(target));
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
          else {
            // The pending mark above is this action's own; a second Dispatch
            // is the only thing it must not count against itself.
            const target = dispatchTarget(
              task,
              task.id === selectedTaskId ? taskClaim : undefined,
              dispatchTaskMutation.isPending,
            );
            if (target)
              await dispatchTaskMutation.mutateAsync(dispatchInput(target));
          }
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
              `Couldn’t mark the Task done. ${describeWriteFailure(error, 'mark the Task done')}`,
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
  async function startTaskFromProviderItem(
    item: Pick<ProviderWorkItem, 'workItemRef'>,
    githubIssueImport = false,
  ) {
    if (!item.workItemRef) return;
    setStartFromWorkItemError('');
    let result: Awaited<
      ReturnType<typeof startFromWorkItemMutation.mutateAsync>
    >;
    try {
      result = await startFromWorkItemMutation.mutateAsync({
        projectId: slug,
        workItemRef: item.workItemRef,
        ...(githubIssueImport
          ? { githubIssueImport: true as const }
          : { agentId: agents?.[0] }),
        workspaceBinding: {
          workingDirectory: projectWorkingDirectory,
          repoRoot: gitStatus?.isRepo ? gitStatus.repoRoot : undefined,
          worktreePath: gitStatus?.isRepo ? gitStatus.repoRoot : undefined,
          branch: gitStatus?.isRepo ? gitStatus.branch : undefined,
          sourceSurface: 'ui',
        },
      });
    } catch (error) {
      setStartFromWorkItemError(describeWriteFailure(error, 'start the Task'));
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
    if (githubIssueImport) setImportProject(undefined);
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
  const canImport =
    active && hasLocalWorkspace && flags.has('github-issue-import');
  const importScope = JSON.stringify([
    namespace,
    slug,
    projectWorkingDirectory,
  ]);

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
            <>
              <ListRefreshStatus
                compact="phone"
                activity="Refreshing tasks…"
                phase={taskListRefresh.phase}
                updating={
                  !tasksLoading &&
                  (tasksFetching ||
                    board.sessions.fetching ||
                    workItemsFetching)
                }
              />
              <ListRefreshActions
                label="Task list actions"
                refreshLabel="Refresh tasks"
                refresh={taskListRefresh}
              />
            </>
          ) : (
            <IconButton
              aria-label="Refresh Tasks"
              onClick={() => void refetchTasks()}
            >
              <RefreshGlyph />
            </IconButton>
          )}
          {active && hasLocalWorkspace && flags.has('tracker-issues') && (
            <IssueTrackerButton
              slug={slug}
              onOpen={(id) => {
                void invalidateTasks(id);
                navigate(`/tasks/${encodeURIComponent(id)}`);
              }}
            />
          )}
          {canImport && (
            <Button
              onClick={() => {
                setStartFromWorkItemError('');
                setImportProject(importScope);
              }}
            >
              Import issue
            </Button>
          )}
          {/* The starter form replaces New Task, except when its own record is
              unreadable: then New Task is the way forward the message names. */}
          {(starterId !== 'start-task' ||
            starterLaunchProblem === 'retry-state-corrupt') && (
            <Button
              // The starter's own Add task is the primary while its form is
              // open; New Task is the way forward only when that record is
              // unreadable.
              variant={starterId === 'start-task' ? 'secondary' : 'primary'}
              onClick={() => requestTaskShaping({ projectSlug: slug })}
            >
              New Task
            </Button>
          )}
        </>
      }
    >
      {canImport && importProject === importScope && (
        <GitHubIssueImport
          key={importScope}
          namespace={namespace}
          projectSlug={slug}
          tasks={tasks}
          pending={startFromWorkItemMutation.isPending}
          error={startFromWorkItemError}
          onClose={() => {
            setImportProject(undefined);
            setStartFromWorkItemError('');
          }}
          onImport={(item) => void startTaskFromProviderItem(item, true)}
          onOpen={(id) => {
            setImportProject(undefined);
            navigate(`/tasks/${encodeURIComponent(id)}`);
          }}
        />
      )}
      {active &&
        projectId &&
        hasLocalWorkspace &&
        flags.has(STATION_FLEET_PREVIEW) && (
          <FlowFleetDispatch
            slug={slug}
            localProjectId={projectId}
            items={providerItems}
          />
        )}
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
          <Button
            type="submit"
            variant="primary"
            disabled={
              !title.trim() ||
              createTaskMutation.isPending ||
              launchStarterMutation.isPending
            }
          >
            Add task
          </Button>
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
            {/* Rows held from an earlier answer say how old they are: the
                shared note ("From {time} · Refresh"), or "Offline · from
                {time}" with no action while there is no network. */}
            {presentation === 'list' && !taskReadFailed && (
              <HideableHeldReadNote
                since={tasksUpdatedAt}
                failed={Boolean(tasksError)}
                warning={{
                  id: `project-tasks:${projectId ?? slug}`,
                  label: `Tasks for ${projectName ?? 'this Project'} could not be refreshed`,
                  facts: [
                    tasksError
                      ? describeStationFailure(tasksError).title
                      : undefined,
                  ],
                }}
                retrying={tasksFetching}
                onRefresh={
                  readFailureRetryable(tasksError)
                    ? () => void taskListRefresh.run(true)
                    : undefined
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
                title="Couldn't load tasks"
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
                        startBlockedTaskIds={startBlockedTaskIds}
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
        </div>

        <div
          className="project-page__task-detail"
          hidden={
            presentation === 'board'
              ? !selectedProviderItem
              : !showRecordDetails && !selectedProviderItem
          }
        >
          <TaskDetailPane>
            {selectedProviderItem ? (
              <ProviderItemDetail
                item={selectedProviderItem}
                claimed={providerItemClaim?.state === 'claimed'}
                claimActor={
                  providerItemClaim?.state === 'claimed'
                    ? (providerItemClaim.actor ?? undefined)
                    : undefined
                }
                startPending={startFromWorkItemMutation.isPending}
                startError={startFromWorkItemError}
                onStart={() =>
                  void startTaskFromProviderItem(selectedProviderItem)
                }
              />
            ) : selectedTask ? (
              <LocalTaskDetail
                task={selectedTask}
                automationNewItems={automationNewItems}
                dispatchError={
                  selectedDispatchError ? (
                    <>
                      <div>
                        {taskDispatchErrorMessage(
                          selectedDispatchError,
                          worktreeFailure,
                        )}
                      </div>
                      {worktreeFailure?.parentPath && (
                        <div>
                          <div>Worktree parent folder</div>
                          <code dir="ltr">{worktreeFailure.parentPath}</code>
                        </div>
                      )}
                      {worktreeFailure?.path && worktreeFailure.parentPath ? (
                        <div>
                          <div>Previous worktree</div>
                          <code dir="ltr">{worktreeFailure.path}</code>
                        </div>
                      ) : (
                        worktreeFailure?.path && (
                          <code dir="ltr">{worktreeFailure.path}</code>
                        )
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
                    </>
                  ) : undefined
                }
                slug={slug}
                projectId={projectId}
                claim={taskClaim}
                claimActor={
                  taskClaim?.state === 'claimed-by-other'
                    ? (taskClaim.actor ?? undefined)
                    : undefined
                }
                workflowMatch={workflowMatch}
                links={links}
                dispatchPending={dispatchTaskMutation.isPending}
                onDispatch={dispatchSelectedTask}
                onCloseDetails={
                  presentation === 'list' && showRecordDetails
                    ? () => setShowRecordDetails(false)
                    : undefined
                }
              />
            ) : (
              /* empty-state action: task selection list is adjacent */
              <Empty variant="compact" label="Nothing selected" />
            )}
          </TaskDetailPane>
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
    <StatusChip
      tone={TASK_TONE[presentation.tone].badge}
      workStatus={presentation.word}
    >
      {presentation.detail
        ? `${presentation.word} · ${presentation.detail}`
        : presentation.word}
    </StatusChip>
  );
}
