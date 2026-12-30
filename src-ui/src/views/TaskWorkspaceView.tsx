import { resolveWorkspaceBasisMcpPaneOccurrence } from '@kontourai/station-basis-pane/workspace-basis-mcp-pane';
import {
  createWholeTaskBasisPaneInstance,
  WORKSPACE_BASIS_PANE_DESCRIPTOR,
} from '@kontourai/station-basis-pane/workspace-basis-pane';
import { taskStatusLabel } from '@kontourai/station-contracts/task-graph';
import {
  gitHubIssueUrlFromWorkItemRef,
  trackerIssueUrl,
  WORK_ITEM_OBSERVATION_LIMITS,
} from '@kontourai/station-contracts/work-item-provider';
import { createWorkspacePaneHostBaselineDocument } from '@kontourai/station-contracts/workspace-pane-host';
import {
  bindStarterWork,
  type RelationGraphLink,
  type TaskGraph,
  type TaskRecord,
  type TaskWorkspaceBinding,
  telemetry,
  usePluginsQuery,
  useQueryClient,
  useTaskGraphQuery,
  useTaskRoomAgentRequestsQuery,
  useTasksQuery,
  useTaskWorkItemQuery,
} from '@kontourai/station-sdk';
import { useProjectTaskRoomDiscoveryQuery } from '@kontourai/station-sdk/project-task-rooms';
import { taskBasisQueries } from '@kontourai/station-sdk/task-basis';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AutomationChatMarker } from '../components/AutomationChatMarker';
import {
  AutomationStepList,
  TeamRunDetails,
  WhenAutomationSteps,
} from '../components/AutomationStepList';
import { useAutomationNewItemsEnabled } from '../components/automationNewItems';
import { Button } from '../components/Button';
import { DiffPanel } from '../components/coding-layout/DiffPanel';
import { FileContentViewer } from '../components/coding-layout/FileContentViewer';
import { useAutomationChatHold } from '../components/conversation/ConversationConnectionContext';
import { TrackerBrand, trackerFromUrl } from '../components/icons/TrackerBrand';
import { inItsPlace, LazyBoundary, latePart } from '../components/LazyBoundary';
import { LazyTaskMarkdown } from '../components/LazyTaskMarkdown';
import { usePageHeader } from '../components/page-frame';
import {
  Empty,
  ErrorState,
  SkeletonBlock,
  SkeletonList,
} from '../components/state';
import { useAgents } from '../contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import {
  useNavigation,
  useNavigationActions,
} from '../contexts/NavigationContext';
import { openChatsStore } from '../contexts/open-chats-store';
import { useScopedProjectsQuery } from '../contexts/ProjectsContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { clientOriginDetail } from '../utils/clientOrigin';
import { errorText } from '../utils/errorText';
import { describeStationFailure } from '../utils/stationFailure';
import { nextTabIndex } from '../utils/tab-navigation';
import { ProjectTaskRoomProvider } from '../workspace-panes/ProjectTaskRoomContext';
import {
  ProjectTaskRoomConversation,
  TaskRoomHistoryDetails,
} from '../workspace-panes/ProjectTaskRoomConversation';
import { TaskRoomEditorPane } from '../workspace-panes/TaskRoomEditorPane';
import { WorkspacePaneHost } from '../workspace-panes/WorkspacePaneHost';
import {
  type WorkspacePaneHostOpenAction,
  WorkspacePaneHostOpenContext,
} from '../workspace-panes/WorkspacePaneHostOpenContext';
import { WorkspacePaneHostRuntime } from '../workspace-panes/workspacePaneHostRuntime';
import { PublishedLessons } from './learning-review/PublishedLessons';
import { IssueTrackerButton } from './project-page/IssueTrackerButton';
import { TaskPullRequestRollup } from './project-page/TaskPullRequestRollup';
import { useTaskBoardModel } from './project-page/useTaskBoardModel';
import { automationApprovalWords } from './settings/automationReasons';
import './project-page/ProjectFrame.css';
import {
  observeTaskExperienceAvailability,
  type ResolvedTaskExperience,
  resolveTaskExperiences,
  type TaskExperienceId,
} from './task-experiences';
import { automationItemRows } from './task-workspace/AutomationItemDetails';
import { AutomationStepChoices } from './task-workspace/AutomationStepChoices';
import { RepairStop } from './task-workspace/RepairStop';
import { TaskCapabilityPath } from './task-workspace/TaskCapabilityPath';
import { TaskLearningPanel } from './task-workspace/TaskLearningPanel';
import { TaskMemoryPanel } from './task-workspace/TaskMemoryPanel';
import { TaskNext, taskNextIsActive } from './task-workspace/TaskNext';
import {
  type TaskOutputPromotion,
  TaskOutputsSection,
} from './task-workspace/TaskOutputsSection';
import { TaskPullRequestWatchPanel } from './task-workspace/TaskPullRequestWatchPanel';
import {
  TaskRelationships,
  TaskRelationshipsProvider,
} from './task-workspace/TaskRelationships';
import { TaskRemoteDelegationSection } from './task-workspace/TaskRemoteDelegationSection';
import { TaskResumeSection } from './task-workspace/TaskResumeSection';
import {
  TaskRoomHeader,
  TaskRoomRail,
  unconfirmedPlanChat,
  useTaskRoomResults,
} from './task-workspace/TaskRoomPage';
import { TaskRoomVerification } from './task-workspace/TaskRoomVerification';
import { TaskSupervisionPanel } from './task-workspace/TaskSupervisionPanel';
import { TaskTurnReferenceView } from './task-workspace/TaskTurnReferenceView';
import { TaskUserInputReferences } from './task-workspace/TaskUserInputReferences';
import { TaskWriteBackSection } from './task-workspace/TaskWriteBackSection';
import './page-layout.css';
import './TaskWorkspaceView.css';
import { useIsStationMember } from '../hooks/useStationPolicyReadOnly';

const TASK_VIEWS = {
  overview: 'Overview',
  chat: 'Chat',
  plan: 'Plan',
  details: 'Details',
  review: 'Review',
} as const;

type ReferenceKind = 'artifact' | 'receipt' | 'file' | 'external';

const loadTaskHistory = () =>
  import('./task-workspace/TaskHistorySection').then(
    ({ TaskHistorySection }) => ({ default: TaskHistorySection }),
  );
const LazyTaskBenchmarkPanel = latePart(
  () =>
    import('./task-workspace/TaskBenchmarkPanel').then(
      ({ TaskBenchmarkPanel }) => ({
        default: TaskBenchmarkPanel,
      }),
    ),
  inItsPlace(
    'the benchmark case',
    <SkeletonBlock label="Loading benchmark case" />,
  ),
);

const loadFactoryRunPanel = () =>
  import('./task-workspace/TaskOpenFactoryRunPanel').then((module) => ({
    default: module.TaskOpenFactoryRunPanel,
  }));

const LazyTaskBasisWorkspacePane = latePart(
  () =>
    import('../workspace-panes/BasisWorkspacePane').then(
      ({ BasisWorkspacePane }) => ({ default: BasisWorkspacePane }),
    ),
  inItsPlace('Basis'),
);
const LazyTaskOverviewTimeline = latePart(
  () =>
    import('./task-workspace/TaskOverviewTimeline').then(
      ({ TaskOverviewTimeline }) => ({
        default: TaskOverviewTimeline,
      }),
    ),
  inItsPlace('the timeline', <SkeletonBlock label="Loading Timeline" />),
);
const LazyTaskReviewTab = latePart(
  () =>
    import('./task-workspace/review/TaskReviewTab').then(
      ({ TaskReviewTab }) => ({
        default: TaskReviewTab,
      }),
    ),
  inItsPlace('the review', <SkeletonBlock label="Loading Review" />),
);
const LazyTaskBasisMcpWorkspacePane = latePart(
  () =>
    import('../workspace-panes/BasisMcpWorkspacePane').then(
      ({ BasisMcpWorkspacePane }) => ({ default: BasisMcpWorkspacePane }),
    ),
  inItsPlace(
    'the Basis app',
    <SkeletonBlock count={3} label="Loading Basis App" />,
  ),
);

interface ReferenceItem {
  id: string;
  kind: ReferenceKind;
  link: RelationGraphLink;
}

interface ReferenceSelection {
  taskId: string;
  kind: 'reference' | 'diff';
  id?: string;
}

type OutputOperationIds = {
  get: (relativePath: string, title: string) => string;
  clear: (relativePath: string, title: string) => void;
};

const OUTPUT_OPERATION_PREFIX = 'station.task-output-operation.v1:';
function outputOperationKey(
  taskId: string,
  relativePath: string,
  title: string,
) {
  return `${OUTPUT_OPERATION_PREFIX}${encodeURIComponent(JSON.stringify({ taskId, relativePath, title }))}`;
}

function outputTitle(relativePath: string): string {
  return relativePath.split('/').at(-1) || relativePath;
}

function unavailable(value: string | undefined): string {
  return value?.trim() || 'Unavailable';
}

function metadataPath(link: RelationGraphLink): string | undefined {
  const path = link.metadata?.path;
  return typeof path === 'string' && path.trim() ? path.trim() : undefined;
}

function isOpaquePath(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value);
}

/**
 * Converts an explicit task reference into a workspace-relative path without
 * allowing a URI, traversal, or a path outside the exact bound workspace.
 */
export function relativeWorkspacePath(
  candidate: string | undefined,
  workingDirectory: string | undefined,
): string | null {
  if (!candidate || !workingDirectory || isOpaquePath(candidate)) return null;

  const normalize = (value: string) =>
    value.trim().replaceAll('\\', '/').replace(/\/+$/, '');
  const base = normalize(workingDirectory);
  let value = normalize(candidate);
  if (!base || !value) return null;

  const absolute = value.startsWith('/') || /^[a-z]:\//i.test(value);
  if (absolute) {
    const compareBase = /^[a-z]:\//i.test(base) ? base.toLowerCase() : base;
    const compareValue = /^[a-z]:\//i.test(value) ? value.toLowerCase() : value;
    if (compareValue === compareBase) return null;
    if (!compareValue.startsWith(`${compareBase}/`)) return null;
    value = value.slice(base.length + 1);
  }

  value = value.replace(/^\.\//, '');
  const parts = value.split('/');
  if (
    !value ||
    parts.some((part) => !part || part === '.' || part === '..') ||
    value.startsWith('../')
  ) {
    return null;
  }
  return value;
}

function workspaceDirectory(binding: TaskWorkspaceBinding | undefined) {
  if (binding?.availability !== 'available') return undefined;
  return (
    binding?.worktreePath?.trim() ||
    binding?.repoRoot?.trim() ||
    binding?.workingDirectory?.trim()
  );
}

function referencePath(item: ReferenceItem, workingDirectory?: string) {
  return (
    relativeWorkspacePath(metadataPath(item.link), workingDirectory) ??
    relativeWorkspacePath(item.link.targetId, workingDirectory)
  );
}

function referenceLabel(item: ReferenceItem): string {
  return metadataPath(item.link) ?? item.link.targetId;
}

function isTaskNotFound(error: unknown): boolean {
  return error instanceof Error && /\b404\b|not found/i.test(error.message);
}

export function TaskWorkspaceView({ taskId }: { taskId: string }) {
  const previews = useSurfaceVisibilityFlags();
  // Task review graduated; the host lists its entry only where it serves
  // the review routes (not on hosted Stations).
  const reviewEnabled = previews.has('task-review');
  const { apiBase } = useApiBase();
  const requestScope = useHostRequestAuthorityScope();
  // Navigation survives authority verification remounts; protected pane state does not.
  const requestedView = useNavigation(() =>
    new URLSearchParams(window.location.search).get('taskView'),
  );
  const question = useNavigation(() =>
    new URLSearchParams(window.location.search).get('taskQuestion'),
  );
  const threadId = useNavigation(() =>
    new URLSearchParams(window.location.search).get('thread'),
  );
  const { navigate, updateParams } = useNavigationActions();
  // RD-7: a Project member opens a shared Task from its Project; the Task
  // board's own view is the Station owner's.
  const stationMember = useIsStationMember();
  const {
    data: graph,
    isLoading,
    error,
    refetch,
  } = useTaskGraphQuery(taskId, {
    enabled: taskId.length > 0 && !stationMember,
  });
  const setTab = useCallback(
    (tab: string) => {
      const view = Object.entries(TASK_VIEWS).find(
        ([, name]) => name === tab,
      )?.[0];
      if (view) updateParams({ taskView: view });
    },
    [updateParams],
  );
  const projectsQuery = useScopedProjectsQuery() as {
    data?: Array<{ id: string; slug: string }>;
    isLoading: boolean;
    error?: unknown;
    refetch: () => void;
  };
  const starterLinkUnverified =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('starterLink') ===
      'not-verified' &&
    new URLSearchParams(window.location.search).get('starter') === 'start-task';
  if (stationMember) return <TaskInYourProject />;
  if (isLoading || projectsQuery.isLoading) return <TaskLoadingState />;
  if (error || !graph) {
    return (
      <TaskLoadError
        taskId={taskId}
        error={error}
        onRetry={() => void refetch()}
      />
    );
  }
  if (projectsQuery.error || !Array.isArray(projectsQuery.data)) {
    return (
      <TaskProjectCheckError
        task={graph.task}
        error={projectsQuery.error}
        onRetry={() => void projectsQuery.refetch()}
      />
    );
  }
  const aliasedView = requestedView === 'conversation' ? 'chat' : requestedView;
  const tab =
    Object.entries(TASK_VIEWS).find(
      ([view]) => view === aliasedView && (view !== 'review' || reviewEnabled),
    )?.[1] ?? 'Overview';
  const taskProject = projectsQuery.data.find(
    (project) =>
      project.id === graph.task.projectId ||
      project.slug === graph.task.projectId,
  );
  if (!taskProject) return <DeletedProjectTaskState task={graph.task} />;
  return (
    <>
      {starterLinkUnverified && <StarterLinkRetry task={graph.task} />}
      <ProjectTaskRoomProvider
        key={JSON.stringify([
          apiBase,
          requestScope?.authorityKey,
          taskId,
          graph.task.createdAt,
        ])}
        taskId={taskId}
      >
        <TaskRelationshipsProvider task={graph.task}>
          <TaskWorkspaceContent
            taskId={taskId}
            graph={graph}
            projectSlug={taskProject.slug}
            projectId={taskProject.id}
            question={tab === 'Plan' ? question : null}
            reviewEnabled={reviewEnabled}
            tab={tab}
            linkedChatAddress={requestedView === 'work-chats'}
            setTab={setTab}
            threadAddress={{
              id: tab === 'Chat' ? (threadId ?? undefined) : undefined,
              open: (id) =>
                navigate(window.location.pathname, {
                  taskView: 'chat',
                  thread: id ?? null,
                }),
            }}
          />
        </TaskRelationshipsProvider>
      </ProjectTaskRoomProvider>
    </>
  );
}

function StarterLinkRetry({ task }: { task: TaskRecord }) {
  const taskId = task.id;
  const queryClient = useQueryClient();
  const { updateParams } = useNavigation();
  const [retrying, setRetrying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [failed, setFailed] = useState(false);
  if (verified) return null;
  async function retry() {
    setRetrying(true);
    setFailed(false);
    try {
      const outcome = await bindStarterWork({
        starterId: 'start-task',
        operationId: `task-create:${taskId}`,
        targetRef: { kind: 'task', id: taskId, projectId: task.projectId },
      });
      if (
        outcome.outcome !== 'bound' ||
        outcome.binding.targetRef.kind !== 'task' ||
        outcome.binding.targetRef.id !== taskId ||
        outcome.binding.targetRef.projectId !== task.projectId
      )
        throw new Error('Starter Work binding did not confirm the exact Task.');
      queryClient.setQueryData(['starter-work', 'start-task'], {
        state: 'bound',
        binding: outcome.binding,
      });
      await queryClient.invalidateQueries({
        queryKey: ['starter-work', 'start-task'],
      });
      setVerified(true);
      updateParams({ starter: null, starterLink: null });
    } catch {
      setFailed(true);
    } finally {
      setRetrying(false);
    }
  }
  return (
    <section
      className="task-workspace__section"
      role="status"
      aria-label="Starter work link"
    >
      {/* archive#3965: led with `NOT_VERIFIED` and buried the fact the reader
          cares about — the task exists. Outcome first, then the gap. */}
      <p>
        Your task was created. We couldn’t confirm it is linked to your
        first-task step, so that step may still look unfinished.
      </p>
      <Button size="sm" disabled={retrying} onClick={() => void retry()}>
        {retrying ? 'Linking…' : 'Link it now'}
      </Button>
      {failed && (
        <p>
          Still couldn’t link it. Your task is safe; try again later and it
          won’t create a second task.
        </p>
      )}
    </section>
  );
}

function taskReferences(graph: TaskGraph): ReferenceItem[] {
  return graph.links.flatMap<ReferenceItem>((link) => {
    if (
      link.targetType === 'artifact' &&
      link.relationType === 'references_artifact'
    )
      return [{ id: link.id, kind: 'artifact', link }];
    if (
      link.targetType === 'receipt' &&
      link.relationType === 'references_receipt'
    )
      return [{ id: link.id, kind: 'receipt', link }];
    if (link.targetType === 'file' && link.relationType === 'touches_file')
      return [{ id: link.id, kind: 'file', link }];
    if (
      link.targetType === 'external' &&
      link.relationType === 'references_external'
    )
      return [{ id: link.id, kind: 'external', link }];
    return [];
  });
}

function AutomationRunHistory({ links }: { links: RelationGraphLink[] }) {
  const runs = links
    .filter(
      (link) =>
        link.source === 'system' &&
        link.metadata?.automationRun === true &&
        typeof link.metadata.label === 'string' &&
        /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(?:\/attempts\/\d+)?$/.test(
          link.targetId,
        ),
    )
    .reverse();
  const { navigate } = useNavigation();
  const [notice, setNotice] = useState('');
  const sessions = links
    .filter(
      (link) =>
        link.source === 'dispatch' &&
        link.relationType === 'spawned_session' &&
        link.sourceType === 'task' &&
        link.targetType === 'session',
    )
    .reverse();
  const priorTasks = links.filter(
    (link) =>
      link.source === 'system' &&
      link.metadata?.automationPriorTask === true &&
      /^\/tasks\/[a-f0-9-]{36}$/.test(link.targetId),
  );
  if (runs.length === 0) return null;
  return (
    <section className="task-room-results" aria-label="Workflow history">
      <h2>Workflow history</h2>
      <ol>
        {runs.map((run) => (
          <li key={run.id}>
            <a href={run.targetId} target="_blank" rel="noreferrer">
              {String(run.metadata?.label)} ·{' '}
              {run.targetId
                .split('/runs/')[1]
                ?.replace('/attempts/', ' · attempt ')}
            </a>
          </li>
        ))}
      </ol>
      {sessions.length > 0 && (
        <details>
          <summary>Agent sessions ({sessions.length})</summary>
          {sessions.map((session) => (
            <Button
              key={session.id}
              type="button"
              onClick={async () => {
                setNotice('');
                if (!(await openChatsStore.openConversation(session.targetId)))
                  setNotice('This agent session could not be opened.');
              }}
            >
              Open session · {new Date(session.createdAt).toLocaleString()}
            </Button>
          ))}
        </details>
      )}
      {priorTasks.length > 0 && (
        <details>
          <summary>Previous Tasks ({priorTasks.length})</summary>
          {priorTasks.map((task) => (
            <Button
              key={task.id}
              type="button"
              onClick={() => navigate(task.targetId)}
            >
              {String(task.metadata?.label)} ·{' '}
              {new Date(task.createdAt).toLocaleDateString()}
            </Button>
          ))}
        </details>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}

function useReferenceSelection(taskId: string, references: ReferenceItem[]) {
  const [selection, setSelection] = useState<ReferenceSelection | null>(null);
  useEffect(() => {
    if (selection?.taskId !== taskId) setSelection(null);
  }, [selection?.taskId, taskId]);
  useEffect(() => {
    if (
      selection?.kind === 'reference' &&
      !references.some((reference) => reference.id === selection.id)
    )
      setSelection(null);
  }, [references, selection]);
  return [selection, setSelection] as const;
}

function useTaskExperienceSelection(taskId: string) {
  const [selection, setSelection] = useState<{
    taskId: string;
    experience: TaskExperienceId;
  }>({ taskId, experience: 'direct' });
  const experience =
    selection.taskId === taskId ? selection.experience : 'direct';

  function selectExperience(next: TaskExperienceId) {
    telemetry.track('ui.task_workspace.experience_selected', {
      experience: next,
    });
    setSelection({ taskId, experience: next });
  }

  return [experience, selectExperience] as const;
}

function TaskWorkspaceContent({
  taskId,
  graph,
  projectSlug,
  projectId,
  reviewEnabled,
  question,
  tab,
  linkedChatAddress,
  setTab,
  threadAddress,
}: {
  taskId: string;
  graph: TaskGraph;
  projectSlug: string;
  projectId: string;
  reviewEnabled: boolean;
  question: string | null;
  tab: string;
  linkedChatAddress: boolean;
  setTab: (tab: string) => void;
  threadAddress: { id: string | undefined; open(id: string | undefined): void };
}) {
  const requestScope = useHostRequestAuthorityScope();
  const { updateParams } = useNavigationActions();
  const references = useMemo(() => taskReferences(graph), [graph]);
  // AW-4: the list is derived from what this Station has actually
  // installed, not from a hardcoded filter. An optional experience appears
  // only when an installed, ENABLED plugin declares it provides that
  // contract; everything else stays behind the one Add plugins
  // affordance.
  const { data: plugins = [] } = usePluginsQuery() as {
    data: Array<{ enabled?: boolean; manifest?: { capabilities?: string[] } }>;
  };
  const experiences = useMemo(
    () => resolveTaskExperiences(observeTaskExperienceAvailability(plugins)),
    [plugins],
  );
  const [selection, setSelection] = useReferenceSelection(taskId, references);
  const [basisVisible, setBasisVisible] = useState(false);
  const [basisHostOpen, setBasisHostOpen] =
    useState<WorkspacePaneHostOpenAction | null>(null);
  const captureBasisHostOpen = useCallback(
    (action: WorkspacePaneHostOpenAction | null) =>
      setBasisHostOpen(
        action
          ? {
              ...action,
              open: (...args) => {
                const outcome = action.open(...args);
                if (outcome.ok) {
                  setBasisVisible(true);
                  setTab('Details');
                }
                return outcome;
              },
              focusExisting: (id) => {
                const focused = action.focusExisting?.(id) ?? false;
                if (focused) {
                  setBasisVisible(true);
                  setTab('Details');
                }
                return focused;
              },
            }
          : null,
      ),
    [setTab],
  );
  const [outputPromotion, setOutputPromotion] =
    useState<TaskOutputPromotion | null>(null);
  const outputOperationIds = useRef(new Map<string, string>());
  const operations = useMemo<OutputOperationIds>(
    () => ({
      get(relativePath, title) {
        const intent = JSON.stringify({ taskId, relativePath, title });
        const current = outputOperationIds.current.get(intent);
        if (current) return current;
        const key = outputOperationKey(taskId, relativePath, title);
        const persisted = window.sessionStorage.getItem(key);
        if (persisted && /^[A-Za-z0-9_-]{1,160}$/.test(persisted)) {
          outputOperationIds.current.set(intent, persisted);
          return persisted;
        }
        if (persisted) window.sessionStorage.removeItem(key);
        const operationId = randomCorrelationId();
        outputOperationIds.current.set(intent, operationId);
        window.sessionStorage.setItem(key, operationId);
        return operationId;
      },
      clear(relativePath, title) {
        const intent = JSON.stringify({ taskId, relativePath, title });
        outputOperationIds.current.delete(intent);
        window.sessionStorage.removeItem(
          outputOperationKey(taskId, relativePath, title),
        );
      },
    }),
    [taskId],
  );
  const [activeExperienceId, setActiveExperienceId] =
    useTaskExperienceSelection(taskId);
  const activeExperience =
    experiences.find((experience) => experience.id === activeExperienceId) ??
    experiences[0];
  const directory = workspaceDirectory(graph.task.workspaceBinding);
  const direct = references.filter(
    (reference) => reference.kind !== 'external',
  );
  const integrations = references.filter(
    (reference) => reference.kind === 'external',
  );
  const flags = useSurfaceVisibilityFlags();
  // `github-task-updates` and `tracker-issues` graduated: the host lists them
  // (always on) only where it serves issue write-back, so they stay the
  // capability check for these controls.
  const canSendGitHubUpdate =
    flags.has('github-task-updates') &&
    graph.task.workItemProvenance === 'project-board' &&
    !!graph.task.workItemRef?.startsWith('github:');
  const supervisionAuthority = requestScope;
  const agents = useAgents();
  const task = graph.task;
  const dispatchSessionId = graph.links
    .filter(
      (link) =>
        link.source === 'dispatch' &&
        link.relationType === 'spawned_session' &&
        link.sourceType === 'task' &&
        link.sourceId === task.id &&
        link.targetType === 'session',
    )
    .at(-1)?.targetId;
  const effectiveTask = useMemo(
    () =>
      task.sessionId || !dispatchSessionId
        ? task
        : { ...task, sessionId: dispatchSessionId },
    [task, dispatchSessionId],
  );
  // The Project's Task list names the chats this reader may see, and with
  // them who is at work. The Task's own graph leaves them out.
  const projectTasks = useTasksQuery(projectSlug).data;
  const listed = projectTasks?.find(
    (row) => row.id === taskId && row.createdAt === task.createdAt,
  );
  const workChats = listed?.workChatConversationIds;
  const allWorkChatsReadable = listed?.allWorkChatsReadable;
  const tasks = useMemo(
    () => [
      {
        ...effectiveTask,
        ...(workChats ? { workChatConversationIds: workChats } : {}),
        ...(allWorkChatsReadable ? { allWorkChatsReadable } : {}),
      },
    ],
    [effectiveTask, workChats, allWorkChatsReadable],
  );
  const requests = useTaskRoomAgentRequestsQuery(
    taskId,
    task.createdAt,
    requestScope,
    task.status !== 'done',
  ).data;
  const asked = useMemo(
    () =>
      requests?.kind === 'available'
        ? requests.records.filter((record) => record.state === 'starting')
        : undefined,
    [requests],
  );
  const model = useTaskBoardModel({
    projectSlug,
    tasks,
    tasksSettled: true,
    agents,
    readPullRequests: true,
    taskId,
    among: projectTasks,
    asked,
    live: true,
  });
  const derivation = model.derivations.get(taskId);
  const phone = useIsMobile();
  const { results, read: resultsRead } = useTaskRoomResults(
    task,
    projectId,
    derivation?.evidence.pullRequests,
    model.status === 'ready',
  );
  const nextIsActive = taskNextIsActive(task, derivation);
  // On a phone the result of a Task that is finished or in review stands first,
  // and how tall it is shows only once it is read: what follows it waits, so
  // that nothing moves. Once shown it stays, whatever is read again.
  const opened = `${task.id}:${task.createdAt}`;
  const [restShown, setRestShown] = useState<string>();
  const settled = model.status === 'ready';
  const resultFirst =
    restShown !== opened &&
    phone &&
    (task.status === 'done'
      ? !resultsRead
      : task.status === 'review' &&
        // Without a result, who is on it stands there instead.
        (!resultsRead || (results === null && !settled))) &&
    !linkedChatAddress;
  if (!resultFirst && restShown !== opened) setRestShown(opened);
  const next = tab === 'Overview' && (
    <TaskNext
      task={task}
      derivation={derivation}
      detail={model.presentations.get(taskId)?.detail}
      sessions={model.sessionsById}
      agents={agents}
      scope={requestScope ?? undefined}
      results={
        results && (
          <WorkspacePaneHostOpenContext.Provider value={basisHostOpen}>
            {results}
          </WorkspacePaneHostOpenContext.Provider>
        )
      }
      everyChatRead={allWorkChatsReadable === true}
      settled={model.status === 'ready'}
      onAsk={() => setTab('Chat')}
    />
  );
  const linkedChats = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (linkedChatAddress && tab === 'Overview')
      linkedChats.current?.scrollIntoView?.({ block: 'start' });
  }, [linkedChatAddress, tab]);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const revealTab = useCallback((button: HTMLElement) => {
    const strip = tabStripRef.current;
    if (!strip) return;
    const stripBounds = strip.getBoundingClientRect();
    const buttonBounds = button.getBoundingClientRect();
    const stripStyle = getComputedStyle(strip);
    const buttonStyle = getComputedStyle(button);
    const paddingLeft = Number.parseFloat(stripStyle.paddingLeft) || 0;
    const paddingRight = Number.parseFloat(stripStyle.paddingRight) || 0;
    const outline =
      (Number.parseFloat(buttonStyle.outlineWidth) || 0) +
      Math.max(0, Number.parseFloat(buttonStyle.outlineOffset) || 0);
    const left = stripBounds.left + strip.clientLeft + paddingLeft;
    const right =
      stripBounds.left + strip.clientLeft + strip.clientWidth - paddingRight;
    const clippedLeft = buttonBounds.left - outline - left;
    const clippedRight = buttonBounds.right + outline - right;
    if (clippedLeft < 0) strip.scrollLeft += clippedLeft;
    else if (clippedRight > 0) strip.scrollLeft += clippedRight;
  }, []);
  // The selected tab or its position can change when Review becomes available.
  // biome-ignore lint/correctness/useExhaustiveDependencies: selection and tab insertion change the DOM geometry.
  useLayoutEffect(() => {
    const selected = tabStripRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    if (selected) revealTab(selected);
  }, [tab, reviewEnabled, revealTab]);
  return (
    <div className="page page--full task-workspace">
      <TaskRoomHeader
        task={graph.task}
        projectSlug={projectSlug}
        projectId={projectId}
        presentation={model.presentations.get(taskId)}
        saysWhatHappens={tab !== 'Overview'}
        onDetails={() => setTab('Details')}
      />
      <div
        className="task-room-tabs page__tabs project-frame__tabs"
        ref={tabStripRef}
        role="tablist"
        aria-label="Task views"
      >
        {Object.entries(TASK_VIEWS)
          .filter(([view]) => view !== 'review' || reviewEnabled)
          .map(([, name]) => (
            <Button
              key={name}
              role="tab"
              tabIndex={tab === name ? 0 : -1}
              aria-selected={tab === name}
              aria-controls={`task-panel-${name.replaceAll(' ', '-')}`}
              id={`task-tab-${name.replaceAll(' ', '-')}`}
              className="page__tab"
              onClick={() => setTab(name)}
              onFocus={(event) => revealTab(event.currentTarget)}
              onKeyDown={(event) => {
                const tabs = Array.from(
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                    '[role="tab"]',
                  ) ?? [],
                ).filter((button) => button.offsetParent !== null);
                const next = nextTabIndex(
                  tabs.indexOf(event.currentTarget),
                  tabs.length,
                  event.key,
                );
                if (next === null) return;
                event.preventDefault();
                const target = tabs[next];
                if (target) {
                  target.focus({ preventScroll: true });
                  revealTab(target);
                  target.click();
                }
              }}
            >
              {name}
            </Button>
          ))}
      </div>
      {reviewEnabled && (
        <div
          className="task-room-panel task-review-panel"
          hidden={tab !== 'Review'}
          role="tabpanel"
          id="task-panel-Review"
          aria-labelledby="task-tab-Review"
        >
          <LazyTaskReviewTab task={graph.task} visible={tab === 'Review'} />
        </div>
      )}
      <div
        className="task-room-main"
        hidden={tab !== 'Chat'}
        role="tabpanel"
        id="task-panel-Chat"
        aria-labelledby="task-tab-Chat"
      >
        <ProjectTaskRoomConversation
          taskId={taskId}
          projectSlug={projectSlug}
          taskCreatedAt={graph.task.createdAt}
          threadAddress={threadAddress}
          active={tab === 'Chat'}
          done={graph.task.status === 'done'}
        />
      </div>
      <div
        className="task-room-panel"
        hidden={tab !== 'Plan'}
        role="tabpanel"
        id="task-panel-Plan"
        aria-labelledby="task-tab-Plan"
      >
        {/* #4003: what a Session dispatched for this Task is briefed with:
            the linked item, the Task document, and Task memory. */}
        {graph.task.workItemRef && trackerIssueUrl(graph.task.workItemRef) ? (
          <section
            className="task-workspace__work-item"
            aria-label="Linked issue"
          >
            <a
              href={trackerIssueUrl(graph.task.workItemRef)}
              target="_blank"
              rel="noreferrer"
            >
              <TrackerBrand
                name={
                  graph.task.workItemRef.startsWith('jira:') ? 'Jira' : 'Linear'
                }
              />{' '}
              {graph.task.workItemRef.split('/')[1]}
            </a>
            {flags.has('tracker-issues') && graph.task.workItemNativeId && (
              <IssueTrackerButton
                slug={graph.task.projectId}
                taskId={taskId}
                initial={
                  graph.task.workItemRef.startsWith('jira:') ? 'jira' : 'linear'
                }
              />
            )}
          </section>
        ) : graph.task.workItemRef ? (
          <TaskWorkItemHeader
            taskId={graph.task.id}
            workItemRef={graph.task.workItemRef}
          />
        ) : null}
        <TaskRoomEditorPane
          taskId={taskId}
          startInPreview
          description={graph.task.description}
          BriefMarkdown={graph.task.workItemRef ? LazyTaskMarkdown : undefined}
        />
        <TaskMemoryPanel
          taskId={graph.task.id}
          target={
            question ? { createdAt: graph.task.createdAt, question } : undefined
          }
          automationSteps={graph.task.automation?.steps}
          sessions={model.sessionsById}
          agents={agents}
        />
        {tab === 'Plan' && supervisionAuthority && (
          <PublishedLessons
            slug={projectSlug}
            projectId={projectId}
            authority={supervisionAuthority}
          />
        )}
        {graph.task.status === 'done' ? (
          <TaskLearningPanel
            taskId={graph.task.id}
            projectId={projectId}
            projectSlug={projectSlug}
            taskCreatedAt={graph.task.createdAt}
            authority={requestScope ?? undefined}
          />
        ) : null}
        {graph.task.status === 'done' &&
        flags.has('open-factory-benchmarks') ? (
          <LazyTaskBenchmarkPanel task={graph.task} />
        ) : null}
      </div>
      <div
        className="task-room-panel task-overview page-columns"
        hidden={tab !== 'Overview'}
        role="tabpanel"
        id="task-panel-Overview"
        aria-labelledby="task-tab-Overview"
      >
        {phone && nextIsActive && next}
        {resultFirst && results === undefined && (
          <SkeletonBlock count={2} label="Loading the Task" />
        )}
        <div className="page-columns__main" hidden={resultFirst}>
          {graph.task.status === 'blocked' && graph.task.repairStop ? (
            <RepairStop stop={graph.task.repairStop} />
          ) : null}
          {/* #5869: a Needs you row opens here, so a stepped automation's
              open question is answerable first. */}
          {graph.task.automation?.steps?.question ? (
            <WhenAutomationSteps>
              <section
                className="task-workspace__section"
                aria-labelledby="task-automation-question"
              >
                <h3
                  id="task-automation-question"
                  className="task-workspace__section-title"
                >
                  Needs your answer
                </h3>
                <AutomationStepChoices
                  steps={graph.task.automation.steps}
                  showQuestion
                />
              </section>
            </WhenAutomationSteps>
          ) : null}
          <TaskRoomRail
            task={graph.task}
            onBrief={() => setTab('Plan')}
            planChatId={unconfirmedPlanChat(graph)}
          />
          {/* Keep cancellation available on rehearsal Tasks even with the preview off. */}
          {graph.task.createdBy === 'open-factory' && (
            <LazyBoundary
              key={`${graph.task.id}:${graph.task.createdAt}`}
              load={loadFactoryRunPanel}
              surface={{ id: 'task-factory-run', label: 'the factory run' }}
              pending={<SkeletonBlock label="Loading factory run" />}
              componentProps={{
                projectId,
                task: graph.task,
                visible: tab === 'Overview',
              }}
            />
          )}
          {tab === 'Overview' && <TaskRemoteDelegationSection task={task} />}
          {tab === 'Overview' && (
            <TaskRelationships kind="children" existingOnly />
          )}
          {derivation?.evidence.pullRequests.length ? (
            <TaskPullRequestWatchPanel task={task} />
          ) : null}
          <TaskResumeSection task={task} />
          {reviewEnabled && (
            <LazyTaskOverviewTimeline
              taskId={graph.task.id}
              taskCreatedAt={graph.task.createdAt}
              visible={tab === 'Overview'}
              onOpenCapture={(id) =>
                updateParams({
                  taskView: 'review',
                  reviewKind: 'capture',
                  reviewItem: id,
                  reviewThread: null,
                })
              }
            />
          )}
        </div>
        <div className="page-columns__aside" hidden={resultFirst}>
          {!(phone && nextIsActive) && next}
          <div ref={linkedChats}>
            <TaskRelationships
              kind="work-chats"
              askedChats={workChats}
              sessions={model.sessionsById}
              agents={agents}
            />
          </div>
        </div>
      </div>
      <div
        className="task-workspace__body"
        hidden={tab !== 'Details'}
        role="tabpanel"
        id="task-panel-Details"
        aria-labelledby="task-tab-Details"
      >
        {requestScope && tab === 'Details' && (
          <LazyBoundary
            load={loadTaskHistory}
            surface={{ id: 'task-history', label: 'the history' }}
            componentProps={{
              task: graph.task,
              projectId,
              scope: requestScope,
              agents,
            }}
            pending={<SkeletonList count={3} label="Loading the history" />}
          />
        )}
        {tab === 'Details' && (
          <TaskCapabilityPath
            taskId={graph.task.id}
            taskCreatedAt={graph.task.createdAt}
            projectId={projectId}
            projectSlug={projectSlug}
            onView={(view) => {
              if (view === 'Details') setActiveExperienceId('direct');
              if (view === 'Work chats') {
                updateParams({ taskView: 'work-chats' });
                return;
              }
              setTab(view);
              document
                .getElementById(`task-tab-${view.replaceAll(' ', '-')}`)
                ?.focus();
            }}
          />
        )}
        {reviewEnabled && requestScope && (
          <TaskRoomVerification
            key={`${requestScope.apiBase}:${requestScope.authorityKey}:${projectId}:${graph.task.id}:${graph.task.createdAt}`}
            authority={requestScope}
            projectId={projectId}
            projectSlug={projectSlug}
            graph={graph}
            visible={tab === 'Details'}
          />
        )}
        {requestScope && (
          <TaskSupervisionPanel
            projectSlug={projectSlug}
            taskId={graph.task.id}
            taskCreatedAt={graph.task.createdAt}
            projectId={graph.task.projectId}
            authority={requestScope}
          />
        )}
        <AutomationRunHistory links={graph.links} />
        {flags.has('pull-request-agent-feedback') && tab === 'Details' && (
          <TaskPullRequestRollup
            entry={model.pullRequests.entries?.[taskId]}
            projectId={projectId}
          />
        )}
        {tab === 'Details' && <TaskRelationships kind="children" />}
        {(canSendGitHubUpdate ||
          (flags.has('tracker-issues') && task.workItemNativeId)) &&
          tab === 'Details' && (
            <TaskWriteBackSection
              canSend={canSendGitHubUpdate}
              taskId={taskId}
              taskCreatedAt={graph.task.createdAt}
            />
          )}
        {/* #4511: why an automation started (and stopped) this Task is shown
          outright, not folded into the record details. */}
        {graph.task.automation ? (
          <AutomationMandateSection
            automation={graph.task.automation}
            sessionId={graph.task.sessionId}
          />
        ) : null}
        <details className="task-workspace__record-details">
          <summary>Task identity and workspace</summary>
          <TaskIdentitySection task={graph.task} />
          <WorkspaceBindingSection task={graph.task} />
        </details>
        <TaskRoomWorkspaceSection
          task={graph.task}
          onOpenActionChange={captureBasisHostOpen}
          visible={basisVisible}
        />
        {/* #3883: Kept answers open Basis panes into the host just above, in
            the same panel, so an already-visible strip and focused tab can be
            revealed without moving the page. */}
        <details className="task-workspace__record-details">
          <summary>Answer details</summary>
          <WorkspacePaneHostOpenContext.Provider value={basisHostOpen}>
            <TaskTurnReferenceView
              taskId={taskId}
              projectId={graph.task.projectId}
            />
          </WorkspacePaneHostOpenContext.Provider>
        </details>
        <TaskUserInputReferences taskId={taskId} />
        <TaskOutputsSection
          task={graph.task}
          promotion={outputPromotion}
          onPromotionSettled={(promotion, success) => {
            if (success) {
              operations.clear(promotion.relativePath, promotion.title);
            }
            setOutputPromotion(null);
          }}
        />
        <TaskExperienceNavigation
          experiences={experiences}
          activeExperienceId={activeExperience.id}
          onSelect={setActiveExperienceId}
        />
        {activeExperience.id === 'direct' ? (
          <>
            <DirectExperienceBoundary experience={activeExperience} />
            <LocalReferencesSection
              taskId={taskId}
              projectSlug={graph.task.projectId}
              references={direct}
              directory={directory}
              selection={selection}
              onSelect={setSelection}
            />
            <IntegrationReferencesSection
              taskId={taskId}
              projectSlug={graph.task.projectId}
              references={integrations}
              selection={selection}
              onSelect={setSelection}
            />
            <InspectionSection
              taskId={taskId}
              projectSlug={graph.task.projectId}
              directory={directory}
              references={references}
              selection={selection}
              onSelect={setSelection}
              outputOperations={operations}
              promotionPending={outputPromotion !== null}
              onRequestOutput={(relativePath, title, operationId) => {
                setOutputPromotion({ relativePath, title, operationId });
              }}
            />
          </>
        ) : (
          <TaskExperienceBoundary experience={activeExperience} />
        )}
        <TaskRoomHistoryDetails taskId={taskId} requestScope={requestScope} />
      </div>
    </div>
  );
}

/** Space kept between the sticky page header and a revealed pane. */
const REVEAL_GAP_PX = 8;

/** Durable promoted workspace-file snapshots; no RelationGraph mirror. */
function TaskRoomWorkspaceSection({
  task,
  onOpenActionChange,
  visible,
}: {
  task: TaskRecord;
  visible: boolean;
  onOpenActionChange(action: WorkspacePaneHostOpenAction | null): void;
}) {
  const discovery = useProjectTaskRoomDiscoveryQuery(task.id);
  const queryClient = useQueryClient();
  const requestScope = useHostRequestAuthorityScope();
  const refreshBasis = useCallback(() => {
    if (requestScope)
      void queryClient.invalidateQueries({
        queryKey: taskBasisQueries.scope(task.id, requestScope),
      });
  }, [queryClient, requestScope, task.id]);
  const roomRef = useRef<HTMLElement>(null);
  // #3883: Results can open a pane while its Details host is hidden. The
  // page-published action selects the pane, focuses its tab after Details is
  // revealed, and scrolls only when the visible tab strips were out of view.
  // Panes opened inside this host keep the host's own open action.
  const revealFocusedPane = useCallback(() => {
    const room = roomRef.current;
    if (!room) return;
    // The framed Task route owns its header outside the workspace; direct
    // legacy mounts can still supply a DetailHeader inside it.
    const header =
      room
        .closest('.task-workspace')
        ?.querySelector<HTMLElement>(':scope > .detail-header') ??
      room
        .closest('.page-frame')
        ?.querySelector<HTMLElement>(':scope > .page-frame__header');
    const inView = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.top >= Math.max(0, header?.getBoundingClientRect().bottom ?? 0) &&
        rect.bottom <= window.innerHeight
      );
    };
    // Measured now, before the host's focus frame scrolls the tab to the
    // nearest edge.
    const strips = [...room.querySelectorAll('[role="tablist"]')];
    const roomWasInView =
      room.getClientRects().length > 0 &&
      strips.length > 0 &&
      strips.every(inView);
    // After the host's own focus frame, which is scheduled first.
    requestAnimationFrame(() => {
      const activeElement = room.ownerDocument.activeElement;
      const tab = room.contains(activeElement) ? activeElement : null;
      if (roomWasInView && tab && inView(tab)) return;
      const target =
        tab?.closest<HTMLElement>('.workspace-pane-host__group') ?? room;
      // The margin holds the group below the header for this one scroll.
      target.style.scrollMarginTop = header
        ? `${header.getBoundingClientRect().height + REVEAL_GAP_PX}px`
        : '';
      target.scrollIntoView?.({ block: 'start' });
      target.style.scrollMarginTop = '';
    });
  }, []);
  const publishOpenAction = useCallback(
    (action: WorkspacePaneHostOpenAction | null) =>
      onOpenActionChange(
        action && {
          ...action,
          open(instance, preparation, placement) {
            const outcome = action.open(instance, preparation, placement);
            if (outcome.ok) {
              refreshBasis();
              if (action.focusExisting?.(instance.instanceId))
                revealFocusedPane();
            }
            return outcome;
          },
          focusExisting(instanceId) {
            const found = action.focusExisting?.(instanceId) ?? false;
            if (found) {
              refreshBasis();
              revealFocusedPane();
            }
            return found;
          },
        },
      ),
    [onOpenActionChange, refreshBasis, revealFocusedPane],
  );
  const runtime = useRef<WorkspacePaneHostRuntime | null>(null);
  if (!runtime.current) runtime.current = new WorkspacePaneHostRuntime();
  const hostRuntime = runtime.current;
  const capabilities =
    discovery.data?.kind === 'opened' || discovery.data?.kind === 'existing'
      ? discovery.data.capabilities
      : undefined;
  const retainedCapabilities = useRef<
    | {
        taskId: string;
        value: NonNullable<typeof capabilities>;
      }
    | undefined
  >(undefined);
  if (retainedCapabilities.current?.taskId !== task.id)
    retainedCapabilities.current = undefined;
  if (capabilities)
    retainedCapabilities.current = { taskId: task.id, value: capabilities };
  // Once this Task has proved a readable room contract, keep its historical
  // surface mounted through a reconnect or later authorization loss. The pane
  // children re-check live capability and become read-only; unmounting here
  // would discard the exact async context they are designed to preserve.
  const workspaceCapabilities =
    capabilities ?? retainedCapabilities.current?.value;
  const basis = createWholeTaskBasisPaneInstance(task.projectId, task.id);
  const document =
    basis && workspaceCapabilities?.documentRead
      ? createWorkspacePaneHostBaselineDocument(
          `task-details-${task.id}`,
          {
            kind: 'task',
            projectId: task.projectId,
            taskId: task.id,
            layoutId: `task-${task.id}`,
          },
          [basis],
        )
      : null;
  if (discovery.isLoading)
    return visible ? (
      <SkeletonBlock count={2} label="Checking Task room capabilities" />
    ) : null;
  if (!document)
    return visible ? (
      <p role="status">Task room document is unavailable.</p>
    ) : null;
  return (
    <section
      ref={roomRef}
      className="task-workspace__room"
      aria-label="Task room workspace"
      hidden={!visible}
    >
      <WorkspacePaneHost
        document={document}
        runtime={hostRuntime}
        onOpenActionChange={publishOpenAction}
        presentationLabel={(instance) =>
          resolveWorkspaceBasisMcpPaneOccurrence(instance)?.descriptor.name ??
          null
        }
        renderPane={(instance) => {
          if (!visible) return null;
          const mcpBasis = resolveWorkspaceBasisMcpPaneOccurrence(instance);
          return instance.descriptorId ===
            WORKSPACE_BASIS_PANE_DESCRIPTOR.id ? (
            <LazyTaskBasisWorkspacePane
              presentation="chromeless"
              descriptor={WORKSPACE_BASIS_PANE_DESCRIPTOR}
              instance={instance}
            />
          ) : mcpBasis ? (
            <LazyTaskBasisMcpWorkspacePane
              descriptor={mcpBasis.descriptor}
              instance={instance}
            />
          ) : null;
        }}
      />
    </section>
  );
}

function DirectExperienceBoundary({
  experience,
}: {
  experience: ResolvedTaskExperience;
}) {
  return (
    <aside
      className="task-workspace__direct-boundary"
      aria-label="Direct experience"
    >
      <strong>From {experience.owner}</strong>
      <span>{experience.description}</span>
    </aside>
  );
}

function TaskExperienceNavigation({
  experiences,
  activeExperienceId,
  onSelect,
}: {
  experiences: ResolvedTaskExperience[];
  activeExperienceId: TaskExperienceId;
  onSelect: (id: TaskExperienceId) => void;
}) {
  if (experiences.length === 1) {
    return (
      <section
        className="task-workspace__experiences"
        aria-labelledby="task-inspection-heading"
      >
        <div className="task-workspace__experience-heading">
          <div>
            <h3 id="task-inspection-heading">Task inspection</h3>
            <p>Apps can add more ways to open this Task.</p>
          </div>
          <a className="editor-btn" href="/apps/discover">
            Find apps
          </a>
        </div>
      </section>
    );
  }
  return (
    <nav className="task-workspace__experiences" aria-label="Task experiences">
      <div className="task-workspace__experience-heading">
        <div>
          <h3>Task experiences</h3>
        </div>
      </div>
      <div className="task-workspace__experience-list">
        {experiences.map((experience) => (
          <button
            key={experience.id}
            type="button"
            className={`task-workspace__experience${
              activeExperienceId === experience.id
                ? ' task-workspace__experience--active'
                : ''
            }`}
            aria-label={`${experience.label} from ${experience.owner}, ${experience.availability}`}
            aria-pressed={activeExperienceId === experience.id}
            onClick={() => onSelect(experience.id)}
          >
            <span className="task-workspace__experience-name">
              {experience.label}
            </span>
            <span className="task-workspace__experience-owner">
              {experience.owner}
            </span>
            <span
              className={`task-workspace__experience-status task-workspace__experience-status--${experience.availability}`}
            >
              {experience.availability}
            </span>
          </button>
        ))}
      </div>
    </nav>
  );
}

function TaskExperienceBoundary({
  experience,
}: {
  experience: ResolvedTaskExperience;
}) {
  const isExternalAlternative = experience.alternativeHref?.startsWith('http');
  return (
    <section
      className="task-workspace__section task-workspace__experience-boundary"
      aria-labelledby={`task-experience-${experience.id}`}
    >
      <div className="task-workspace__section-heading">
        <div>
          <p className="task-workspace__experience-eyebrow">
            From {experience.owner}
          </p>
          <h3
            id={`task-experience-${experience.id}`}
            className="task-workspace__section-title"
          >
            {experience.label} experience
          </h3>
          <p>{experience.description}</p>
        </div>
      </div>
      {/* The callout and its alternative explain an experience that cannot
          open; an attached, available one has nothing to apologize for. */}
      {experience.availability === 'unavailable' && (
        <div className="task-workspace__experience-callout">
          <p>{experience.unavailableDescription}</p>
          {experience.alternativeHref && experience.alternativeLabel ? (
            <a
              className="editor-btn"
              href={experience.alternativeHref}
              target={isExternalAlternative ? '_blank' : undefined}
              rel={isExternalAlternative ? 'noreferrer' : undefined}
            >
              {experience.alternativeLabel}
            </a>
          ) : null}
        </div>
      )}
    </section>
  );
}

function TaskHeader({ task }: { task: TaskRecord }) {
  usePageHeader({ title: task.title, subtitle: `Task ${task.id}` });
  return null;
}

/**
 * The Task's linked tracker item (#4003), re-read every time the Task opens.
 * The tracker owns state and labels; Station shows them as read, never syncs
 * them. "New comments" are those created after the Task last recorded the
 * item (`workItemObservedAt`).
 */
function TaskWorkItemHeader({
  taskId,
  workItemRef,
}: {
  taskId: string;
  workItemRef: string;
}) {
  const { data, error, isLoading } = useTaskWorkItemQuery(taskId);
  const observation = data?.status === 'observed' ? data.observation : null;
  const url = observation?.url ?? gitHubIssueUrlFromWorkItemRef(workItemRef);
  const vendor = url && trackerFromUrl(url);
  const newComments =
    observation && data?.commentsSince !== undefined
      ? (observation.comments?.length ?? 0)
      : undefined;
  const newCommentLabel =
    newComments === undefined
      ? null
      : newComments === 0
        ? 'No new comments'
        : `${newComments}${newComments >= WORK_ITEM_OBSERVATION_LIMITS.comments ? '+' : ''} new comment${newComments === 1 ? '' : 's'}`;
  return (
    <section
      className="task-workspace__work-item"
      aria-label="Linked work item"
      data-testid="task-work-item-header"
    >
      {url ? (
        <a
          className="task-workspace__work-item-ref"
          href={url}
          target="_blank"
          rel="noreferrer"
        >
          {vendor && (
            <>
              <TrackerBrand name={vendor} markOnly />{' '}
            </>
          )}
          {workItemRef}
        </a>
      ) : (
        <span className="task-workspace__work-item-ref">{workItemRef}</span>
      )}
      {observation ? (
        <>
          <span
            className={`task-workspace__work-item-state task-workspace__work-item-state--${observation.state}`}
          >
            {observation.state === 'open' ? 'Open' : 'Closed'}
            {observation.stateReason && observation.state === 'closed'
              ? ` · ${observation.stateReason.replaceAll('_', ' ')}`
              : ''}
          </span>
          {observation.labels.map((label) => (
            <span className="task-workspace__work-item-label" key={label}>
              {label}
            </span>
          ))}
          {newCommentLabel ? (
            <span className="task-workspace__work-item-comments">
              {newCommentLabel}
            </span>
          ) : null}
        </>
      ) : isLoading ? (
        <span className="task-workspace__work-item-note">
          Reading the item…
        </span>
      ) : (
        <span className="task-workspace__work-item-note" role="status">
          Couldn’t read the item.{' '}
          {data && data.status !== 'observed'
            ? data.reason
            : error
              ? errorText(error)
              : ''}
        </span>
      )}
    </section>
  );
}

function TaskIdentitySection({ task }: { task: TaskRecord }) {
  const origin = task.updatedClientOrigin ?? task.createdClientOrigin;
  const originDetail = clientOriginDetail(origin);
  return (
    <section
      className="task-workspace__section"
      aria-labelledby="task-identity"
    >
      <h3 id="task-identity" className="task-workspace__section-title">
        Task identity
      </h3>
      <dl className="task-workspace__details">
        <TaskDetail label="Task ID" value={task.id} />
        <TaskDetail label="Title" value={task.title} />
        <TaskDetail label="Status" value={taskStatusLabel(task.status)} />
        <TaskDetail label="Project" value={task.projectId} />
        {task.workItemRef ? (
          <TaskDetail label="Work item" value={task.workItemRef} />
        ) : null}
        <TaskDetail label="Last action origin" value={originDetail} />
      </dl>
    </section>
  );
}

/**
 * #4511: the read-only authority an automation-started Task was created
 * under. Everything here is server-derived from the private intent bound to
 * this Task; nothing is editable.
 */
function AutomationMandateSection({
  automation,
  sessionId,
}: {
  automation: NonNullable<TaskRecord['automation']>;
  sessionId?: string;
}) {
  const { mandate } = automation;
  // #5869: whether the chat is held, read from its own Station.
  const { apiBase } = useApiBase();
  const requestScope = useHostRequestAuthorityScope();
  const heldReason = useAutomationChatHold(sessionId, {
    apiBase,
    ...(requestScope ? { requestScope } : {}),
  });
  const fields = mandate.event.fields;
  const action = mandate.action;
  const team =
    action.kind === 'dispatch-task' ? action.responsibility : undefined;
  const runUrl = fields['run.html_url'];
  // #5869: a new issue or pull request run shows its item, with the preview on.
  const newItems = useAutomationNewItemsEnabled();
  const itemRows = newItems ? automationItemRows(mandate) : undefined;
  return (
    <section
      className="task-workspace__section"
      aria-labelledby="task-automation-mandate"
    >
      <h3
        id="task-automation-mandate"
        className="task-workspace__section-title"
      >
        Started by automation
      </h3>
      {automation.revocation ? (
        <p className="task-workspace__work-item-note" role="status">
          {automation.revocation.message}
        </p>
      ) : null}
      {automation.personTakeoverAt ? (
        <p className="task-workspace__work-item-note">
          A person took over this Task’s chat using their own permissions.
        </p>
      ) : null}
      <AutomationChatMarker held={Boolean(heldReason)} />
      {automation.steps ? (
        <AutomationStepChoices steps={automation.steps} showQuestion />
      ) : null}
      <dl className="task-workspace__details">
        <TaskDetail label="Rule" value={mandate.ruleName} />
        <TaskDetail label="Rule ID" value={mandate.ruleId} />
        {team && mandate.teamRun ? (
          <WhenAutomationSteps>
            <TeamRunDetails
              action={action}
              trigger={mandate.event.type}
              sourceId={mandate.sourceId}
              facts={mandate.teamRun}
              task
            />
          </WhenAutomationSteps>
        ) : null}
        <TaskDetail
          label="Policy version at start"
          value={mandate.policyFingerprint.slice(0, 12)}
        />
        <TaskDetail label="Episode" value={mandate.episodeId} />
        {mandate.retry ? (
          <TaskDetail label="Operator retry" value={String(mandate.retry)} />
        ) : null}
        {itemRows ? (
          itemRows.map((row) =>
            row.link ? (
              <TaskDetailLink
                key={row.label}
                label={row.label}
                href={row.href}
              />
            ) : (
              <TaskDetail key={row.label} label={row.label} value={row.value} />
            ),
          )
        ) : (
          <>
            <TaskDetail label="Repository" value={fields.repository} />
            <TaskDetail label="Workflow" value={fields['workflow.path']} />
            <TaskDetail label="Run" value={fields['run.id']} />
            <TaskDetail label="Conclusion" value={fields['run.conclusion']} />
            <TaskDetailLink
              label="Run link"
              href={
                runUrl?.startsWith('https://github.com/') ? runUrl : undefined
              }
              shown={runUrl}
            />
          </>
        )}
        <TaskDetail
          label="Action"
          value={`${action.kind} · Agent ${action.agentId}`}
        />
        {action.kind === 'dispatch-task' ? (
          <>
            <TaskDetail
              label="Approval"
              value={
                // #5869: with new items on, the rule row's words, which read an
                // omitted mode as ask, the way the runtime does.
                newItems
                  ? automationApprovalWords(action)
                  : // A run in steps answers in text; it asks for no approval.
                    action.steps
                    ? 'None: answers in text, no tools'
                    : (action.approvalMode ?? 'Agent default')
              }
            />
            <TaskDetail
              label="Budget"
              value={`${action.budget.maxTurns} turns · ${action.budget.maxTokens.toLocaleString()} tokens · ${team ? `${action.budget.maxWallRuntimeMs / 1000} s` : `${Math.round(action.budget.maxWallRuntimeMs / 60_000)} min`}`}
            />
          </>
        ) : null}
        <TaskDetail label="Instructions" value={action.instructions} />
        {automation.steps && action.kind === 'dispatch-task' && action.steps ? (
          <WhenAutomationSteps>
            <div className="task-workspace__detail task-workspace__detail--wide">
              <dt>
                Step {automation.steps.stepIndex + 1} of{' '}
                {automation.steps.stepCount}
              </dt>
              <dd>
                <AutomationStepList
                  steps={action.steps}
                  answers={automation.steps.answers}
                />
              </dd>
            </div>
          </WhenAutomationSteps>
        ) : null}
        <TaskDetail
          label="Amendments"
          value={
            automation.amendments.length === 0
              ? 'None'
              : automation.amendments
                  .map(
                    (amendment) =>
                      `${amendment.at} (${amendment.changed.join(', ')})`,
                  )
                  .join('; ')
          }
        />
      </dl>
    </section>
  );
}

const KEPT_REASON_TEXT: Record<
  NonNullable<NonNullable<TaskRecord['taskWorktree']>['kept']>['reason'],
  string
> = {
  policy: 'the Project keeps Task worktrees',
  uncommitted: 'it has uncommitted changes',
  unpushed: 'it has unpushed commits',
  'branch-recreated': 'its branch was recreated during cleanup',
  'session-running': 'a run in it was still working',
  'checked-out-elsewhere': 'another checkout needs the branch',
  'unsafe-config': 'its repository config names a program git would run',
  failed: 'cleaning it up failed',
};

function WorkspaceBindingSection({ task }: { task: TaskRecord }) {
  const binding = task.workspaceBinding;
  const availability = binding?.availability ?? 'unavailable';
  return (
    <section
      className="task-workspace__section"
      aria-labelledby="task-workspace-binding"
    >
      <h3 id="task-workspace-binding" className="task-workspace__section-title">
        Local workspace
      </h3>
      <dl className="task-workspace__details">
        <TaskDetail label="Workspace availability" value={availability} />
        <TaskDetail
          label="Project working directory"
          value={binding?.workingDirectory}
        />
        <TaskDetail label="Project Git top-level" value={binding?.repoRoot} />
        <TaskDetail
          label="Working directory"
          value={
            task.taskWorktreeUnknown
              ? undefined
              : (task.taskWorktree?.path ?? binding?.workingDirectory)
          }
        />
        <TaskDetail
          label="Task worktree"
          value={
            task.taskWorktreeUnknown
              ? 'Unknown (worktree record unreadable)'
              : (task.taskWorktree?.path ?? binding?.worktreePath)
          }
        />
        <TaskDetail
          label="Branch"
          value={
            task.taskWorktreeUnknown
              ? 'Unknown (worktree record unreadable)'
              : (task.taskWorktree?.branch ?? binding?.branch)
          }
        />
        {task.taskWorktree?.kept && (
          <TaskDetail
            label="Kept"
            value={KEPT_REASON_TEXT[task.taskWorktree.kept.reason]}
          />
        )}
        <TaskDetail label="Session" value={task.sessionId} />
        <TaskDetail label="Agent" value={task.agentId} />
      </dl>
      {availability !== 'available' ? (
        <WorkspaceAvailabilityNotice availability={availability} />
      ) : null}
    </section>
  );
}

function WorkspaceAvailabilityNotice({
  availability,
}: {
  availability: 'ambiguous' | 'unavailable';
}) {
  const description =
    availability === 'ambiguous'
      ? 'Stored workspace facts disagree with the current Project or Git state. Local inspection is disabled.'
      : 'The exact stored workspace is no longer available. Snapshot identity remains visible, but local inspection is disabled.';
  return (
    <Empty
      variant="compact"
      label={`Task workspace is ${availability}`}
      description={description}
    />
  );
}

interface ReferenceSectionProps {
  taskId: string;
  projectSlug: string;
  references: ReferenceItem[];
  selection: ReferenceSelection | null;
  onSelect: (selection: ReferenceSelection | null) => void;
}

function ReferenceList({
  taskId,
  references,
  selection,
  onSelect,
}: ReferenceSectionProps) {
  return (
    <div className="task-workspace__reference-list">
      {references.map((reference) => (
        <ReferenceButton
          key={reference.id}
          reference={reference}
          selected={
            selection?.taskId === taskId &&
            selection.kind === 'reference' &&
            selection.id === reference.id
          }
          onSelect={() =>
            onSelect({ taskId, kind: 'reference', id: reference.id })
          }
        />
      ))}
    </div>
  );
}

function LocalReferencesSection(
  props: ReferenceSectionProps & { directory?: string },
) {
  return (
    <section
      className="task-workspace__section"
      aria-labelledby="task-references"
    >
      <div className="task-workspace__section-heading">
        <div>
          <h3 id="task-references" className="task-workspace__section-title">
            Local references
          </h3>
          <p>
            Artifact, receipt, and changed-file references remain in this Task
            workspace.
          </p>
        </div>
        {props.directory ? (
          <button
            className="editor-btn"
            type="button"
            onClick={() =>
              props.onSelect({ taskId: props.taskId, kind: 'diff' })
            }
          >
            Inspect worktree diff
          </button>
        ) : null}
      </div>
      {props.references.length ? (
        <ReferenceList {...props} />
      ) : (
        <Empty
          variant="compact"
          label="References not recorded yet"
          description="Artifacts, receipts, and changed files will appear here when this Task records them."
        />
      )}
    </section>
  );
}

function IntegrationReferencesSection(props: ReferenceSectionProps) {
  return (
    <section
      className="task-workspace__section"
      aria-labelledby="task-integrations"
    >
      <h3 id="task-integrations" className="task-workspace__section-title">
        Optional integration references
      </h3>
      {props.references.length ? (
        <ReferenceList {...props} />
      ) : (
        <Empty
          variant="compact"
          label="Optional integrations not attached"
          description="Direct local workspace inspection remains available without Builder, Knowledge, or Console integrations."
        />
      )}
    </section>
  );
}

function InspectionSection(
  props: ReferenceSectionProps & {
    directory?: string;
    outputOperations: OutputOperationIds;
    promotionPending: boolean;
    onRequestOutput: (
      relativePath: string,
      title: string,
      operationId: string,
    ) => void;
  },
) {
  const selected =
    props.selection?.taskId === props.taskId ? props.selection : null;
  const reference =
    selected?.kind === 'reference'
      ? props.references.find((item) => item.id === selected.id)
      : undefined;
  return (
    <section
      className="task-workspace__section task-workspace__inspection"
      aria-labelledby="task-inspection"
    >
      <h3 id="task-inspection" className="task-workspace__section-title">
        Inspection
      </h3>
      <InspectionContent
        {...props}
        selection={selected}
        reference={reference}
      />
    </section>
  );
}

function InspectionContent(
  props: ReferenceSectionProps & {
    directory?: string;
    reference?: ReferenceItem;
    outputOperations: OutputOperationIds;
    promotionPending: boolean;
    onRequestOutput: (
      relativePath: string,
      title: string,
      operationId: string,
    ) => void;
  },
) {
  if (props.selection?.kind === 'diff')
    return props.directory ? (
      <div className="task-workspace__diff">
        <DiffPanel
          workingDir={props.directory}
          projectSlug={props.projectSlug}
        />
      </div>
    ) : (
      <UnavailableInspection />
    );
  if (!props.reference) return <NoSelectionInspection {...props} />;
  if (props.reference.kind === 'external')
    return (
      <Empty
        variant="compact"
        label="External reference is opaque"
        description="Station does not read opaque external references as local files."
      />
    );
  // Two causes, and the condition that used to name both at once already
  // separates them: with no bound workspace there is nothing to resolve a
  // reference against, which is a property of the Task, not of the reference
  // the user just picked (archive#3158).
  if (!props.directory)
    return (
      <Empty
        variant="compact"
        label="Reference content is unavailable"
        description="This Task has no available workspace, so Station cannot resolve any reference to a local file."
      />
    );
  const path = referencePath(props.reference, props.directory);
  // What remains is the one thing `referencePath` actually decided: no safe
  // relative path inside the workspace. It does not report WHY (opaque
  // target, outside the workspace, unsafe segments), so this does not guess.
  if (!path)
    return (
      <Empty
        variant="compact"
        label="Reference content is unavailable"
        description="Station could not resolve this reference to a safe file path inside the exact Task workspace."
      />
    );
  return (
    <LocalReferenceContent
      {...props}
      reference={props.reference}
      path={path}
      directory={props.directory}
    />
  );
}

function NoSelectionInspection({ directory }: { directory?: string }) {
  return (
    <Empty
      variant="compact"
      label="Select a reference to inspect"
      description={
        directory
          ? 'Choose a local reference or inspect the exact bound worktree diff.'
          : 'No exact Task workspace is available for local file or diff inspection.'
      }
    />
  );
}

function LocalReferenceContent(
  props: ReferenceSectionProps & {
    reference: ReferenceItem;
    path: string;
    directory: string;
    outputOperations: OutputOperationIds;
    promotionPending: boolean;
    onRequestOutput: (
      relativePath: string,
      title: string,
      operationId: string,
    ) => void;
  },
) {
  const title = outputTitle(props.path);
  function keepAsOutput() {
    const operationId = props.outputOperations.get(props.path, title);
    props.onRequestOutput(props.path, title, operationId);
  }
  return (
    <div className="task-workspace__content">
      <div className="task-workspace__content-actions">
        <Button
          size="sm"
          onClick={keepAsOutput}
          pending={props.promotionPending}
          pendingLabel="Keeping output…"
          aria-label={`Keep ${props.path} as output`}
        >
          Keep
        </Button>
        <span>{props.path}</span>
      </div>
      {props.reference.kind === 'file' ? (
        <button
          className="editor-btn"
          type="button"
          onClick={() => props.onSelect({ taskId: props.taskId, kind: 'diff' })}
        >
          View worktree diff
        </button>
      ) : null}
      <FileContentViewer
        workingDir={props.directory}
        filePath={props.path}
        onClose={() => props.onSelect(null)}
        projectSlug={props.projectSlug}
      />
    </div>
  );
}

function TaskLoadingState() {
  return (
    <div className="page page--full task-workspace">
      <SkeletonList count={5} label="Loading task workspace" />
    </div>
  );
}

function DeletedProjectTaskState({ task }: { task: TaskRecord }) {
  return (
    <div className="page page--full task-workspace">
      <TaskHeader task={task} />
      <div className="task-workspace__body">
        <ErrorState
          title="Project deleted"
          description={`Its Project (${task.projectId}) no longer exists. Chats and Task details remain; Project workspace controls are unavailable.`}
        />
        <TaskIdentitySection task={task} />
      </div>
    </div>
  );
}

function TaskProjectCheckError({
  task,
  error,
  onRetry,
}: {
  task: TaskRecord;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <div className="page page--full task-workspace">
      <TaskHeader task={task} />
      <div className="task-workspace__body">
        <ErrorState
          title="Unable to verify Task project"
          description={errorText(error)}
          action={
            <button
              className="editor-btn editor-btn--primary"
              type="button"
              onClick={onRetry}
            >
              Retry
            </button>
          }
        />
      </div>
    </div>
  );
}

/** Where a Project member opens a Task shared with them. */
function TaskInYourProject() {
  return (
    <div className="page page--full task-workspace task-workspace__state">
      <Empty
        variant="prominent"
        label="Open this Task from its Project"
        description="Tasks shared with you are in the Projects you're in. Open the Project in the sidebar and find it under shared work."
      />
    </div>
  );
}

function TaskLoadError({
  taskId,
  error,
  onRetry,
}: {
  taskId: string;
  error: unknown;
  onRetry: () => void;
}) {
  const notFound = isTaskNotFound(error);
  const description = notFound
    ? `Task ${taskId} is unavailable or no longer exists.`
    : describeStationFailure(error).body;
  return (
    <div className="page page--full task-workspace task-workspace__state">
      <ErrorState
        title={notFound ? 'Task not found' : "Couldn't load task"}
        description={description}
        action={
          <button
            className="editor-btn editor-btn--primary"
            type="button"
            onClick={onRetry}
          >
            Retry
          </button>
        }
      />
    </div>
  );
}

function TaskDetail({ label, value }: { label: string; value?: string }) {
  return (
    <div className="task-workspace__detail">
      <dt>{label}</dt>
      <dd>{unavailable(value)}</dd>
    </div>
  );
}

/**
 * A detail row whose value is a GitHub link; without one, `shown` as plain
 * text, or "Unavailable".
 */
function TaskDetailLink({
  label,
  href,
  shown,
}: {
  label: string;
  href?: string;
  shown?: string;
}) {
  return (
    <div className="task-workspace__detail">
      <dt>{label}</dt>
      <dd>
        {href ? (
          <a href={href} target="_blank" rel="noreferrer">
            {href}
          </a>
        ) : (
          unavailable(shown)
        )}
      </dd>
    </div>
  );
}

function ReferenceButton({
  reference,
  selected,
  onSelect,
}: {
  reference: ReferenceItem;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      aria-pressed={selected}
      className={`task-workspace__reference${
        selected ? ' task-workspace__reference--selected' : ''
      }`}
      type="button"
      onClick={onSelect}
    >
      <span className="task-workspace__reference-kind">{reference.kind}</span>
      <span className="task-workspace__reference-label">
        {referenceLabel(reference)}
      </span>
    </button>
  );
}

function UnavailableInspection() {
  return (
    <Empty
      variant="compact"
      label="Task workspace is unavailable"
      description="A worktree, repository root, or working directory was not captured for this Task."
    />
  );
}
