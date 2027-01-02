/**
 * @vitest-environment jsdom
 */

import { createHash, webcrypto } from 'node:crypto';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { TaskCodeReviewView } from '@kontourai/station-contracts/task-review';
import type { TaskRoomWorkList } from '@kontourai/station-contracts/task-room-work';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import type { FlowGateEvaluationProjection } from '@kontourai/station-sdk/flow-gate-evaluations';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../../src-server/__test-utils__/temp-dirs';
import { PageFrame } from '../components/page-frame';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
import {
  codingDiffProcessFixture as codingDiffFixture,
  THREE_NEW_FILES,
} from './fixtures/coding-diff-process';
import { installCodeViewViewport } from './helpers/code-view-viewport';

vi.mock('../views/task-workspace/TaskRelationships', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../views/task-workspace/TaskRelationships')
    >();
  return {
    ...original,
    TaskRelationships: (
      props: Parameters<typeof original.TaskRelationships>[0],
    ) =>
      props.kind === 'work-chats' ? (
        <section aria-label="Chats" />
      ) : (
        <original.TaskRelationships {...props} />
      ),
  };
});
vi.mock(
  '@kontourai/station-sdk/task-relationships',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@kontourai/station-sdk/task-relationships')
    >()),
    useTaskChildrenQuery: () => ({ isSuccess: true, data: { children: [] } }),
    // Its own behavior is task-history.test.tsx. A failed read would add an
    // alert to Details in the middle of another test.
    useTaskHistoryQuery: () => ({ isLoading: true }),
  }),
);
vi.mock('../views/task-workspace/TaskWriteBackSection', () => ({
  TaskWriteBackSection: ({ canSend }: { canSend?: boolean }) => (
    <div data-testid="task-write-back-section" data-send={canSend} />
  ),
}));
vi.mock('../views/task-workspace/review/TaskReviewTab', () => ({
  TaskReviewTab: () => (
    <section aria-label="Task review">Review content</section>
  ),
}));
vi.mock('../views/task-workspace/TaskOverviewTimeline', () => ({
  TaskOverviewTimeline: ({
    visible,
    onOpenCapture,
  }: {
    visible: boolean;
    onOpenCapture: (id: string) => void;
  }) =>
    visible ? (
      <section aria-label="Timeline">
        <button type="button" onClick={() => onOpenCapture('timeline-screen')}>
          Review Timeline Screen
        </button>
      </section>
    ) : null,
}));
let featurePreviews: Array<{ id: string; enabled: boolean }> = [];
let flowPreview = false;
let taskReviewView: TaskCodeReviewView | undefined;
let keptGateEvaluations: FlowGateEvaluationProjection[] = [];

vi.mock('@kontourai/station-sdk/flow-gate-evaluations', () => ({
  useTaskFlowGateEvaluationsQuery: () => ({ data: keptGateEvaluations }),
}));

const makeDiffTempDir = trackTempDirs();
let realDiffFixture: ReturnType<typeof codingDiffFixture> | undefined;
let realDiffLocation: { workingDir?: string; projectSlug?: string } | undefined;

const useTaskWorkItemQuery = vi.fn();
let queryResult: {
  data?: any;
  isLoading: boolean;
  error?: Error;
  refetch: ReturnType<typeof vi.fn>;
};
let projectsResult: {
  data?: Array<{ id: string; slug: string }>;
  isLoading: boolean;
  error?: Error;
  refetch: ReturnType<typeof vi.fn>;
};
let roomHistoryPages: import('@kontourai/station-contracts/project-task-room-browser').ProjectTaskRoomBrowserHistory[] =
  [];
let roomDiscoveryResult: {
  data: any;
  isLoading: boolean;
};
let roomDocumentResult: {
  data: any;
  isLoading: boolean;
  isFetching: boolean;
  refetch: ReturnType<typeof vi.fn>;
};
let turnReferencesResult: {
  data?: any[];
  isLoading: boolean;
  error?: Error;
  refetch: ReturnType<typeof vi.fn>;
};
let userInputReferencesResult: {
  data?: any[];
  isLoading: boolean;
  error?: Error;
};
let taskOutputsResult: {
  data?: any[];
  isLoading: boolean;
  error?: Error;
  refetch: ReturnType<typeof vi.fn>;
};
let answerSupportBundlesResult: {
  data?: { id: string }[];
  isLoading: boolean;
  error?: Error;
};
let answerSupportClaimsResult: {
  data?: { id: string }[];
  isLoading: boolean;
  error?: Error;
};
const createOutputMutation = {
  isPending: false,
  mutate: vi.fn(),
};
const createAnswerSupportMutation = { isPending: false, mutateAsync: vi.fn() };
const replaceAnswerSupportMutation = { isPending: false, mutateAsync: vi.fn() };
const removeAnswerSupportMutation = { isPending: false, mutateAsync: vi.fn() };
const deleteOutputMutation = {
  isPending: false,
  mutate: vi.fn(),
};
const downloadOutputContent = vi.fn();
const appendOutputFeedback = vi.fn();
const taskWorkspaceAuthorityScope = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'task-workspace-fixture',
  draftRecoveryKey: 'task-workspace-fixture-recovery',
  isCurrent: (): boolean => true,
}));

const pluginsResult: {
  data: Array<{ enabled?: boolean; manifest?: { capabilities?: string[] } }>;
} = { data: [] };
const readPlugins = vi.fn(() => ({
  ...pluginsResult,
  isFetchedAfterMount: true,
}));
vi.mock('../workspace-panes/resolvedWorkspacePaneCatalog', () => ({
  useResolvedWorkspacePaneCatalog: () => ({
    projectId: 'project-alpha',
    projectSlug: 'alpha',
    entries: [],
    isFetchedAfterMount: true,
  }),
}));
const bindStarterWork = vi.hoisted(() => vi.fn());
const chatHold = vi.hoisted(() => ({ held: false, reads: [] as string[] }));
const answerAutomationStep = vi.hoisted(() => vi.fn());
const roomCommand = vi.hoisted(() =>
  vi.fn(async () => ({
    kind: 'available',
    snapshot: { result: { outcome: 'joined' } },
  })),
);
const roomAgentBinding = vi.hoisted(() => vi.fn());
const roomAgentSend = vi.hoisted(() => vi.fn());
const starterQueryClient = vi.hoisted(() => ({
  setQueryData: vi.fn(),
  invalidateQueries: vi.fn(async () => {}),
}));
const completed: OrchestrationSessionSummary = {
  threadId: 'session-alpha',
  provider: 'claude',
  status: 'ready',
  lifecycleState: 'completed',
  displayTitle: 'Release checks',
  lifecycleChangedAt: '2026-07-19T00:04:00.000Z',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  isLoaded: true,
  isPersisted: true,
  eventCount: 2,
  createdAt: '2026-07-19T00:00:00.000Z',
  updatedAt: '2026-07-19T00:04:00.000Z',
};
let projectTasks: TaskListRecord[] | undefined;
let roomRequests: TaskRoomWorkList | undefined;
let taskSessionSummaries: OrchestrationSessionSummary[] | undefined = [];
let taskExecutionEvents: CanonicalRuntimeEvent[] = [];
/** The latest turn of a run at work, as the Overview reads it. */
let runActivity:
  | { events: { sequence: number; event: object }[]; session: unknown }
  | undefined;
vi.mock('../hooks/orchestration/useSessionTranscriptEvents', () => ({
  useSessionTranscriptEvents: () => ({
    events: taskExecutionEvents,
    settled: true,
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  resolveApiBase: async (apiBase?: string) => apiBase ?? '',
  resolveOrchestrationRequest: (
    await importOriginal<typeof import('@kontourai/station-sdk')>()
  ).resolveOrchestrationRequest,
  useAgentsQuery: () => ({ data: [] }),
  // An empty diff asks whether tracking has only just begun.
  useGitStatusQuery: () => ({ data: undefined }),
  useFeaturePreviewsQuery: () => ({ data: featurePreviews }),
  // #5066: the Task's pull request watch panel; this host does not serve it.
  usePullRequestFeedbackCapability: () => ({ data: false }),
  useTaskPullRequestWatchQuery: () => ({
    data: undefined,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
  useSetTaskPullRequestWatchMutation: () => ({
    isPending: false,
    error: null,
    mutate: vi.fn(),
  }),
  // A finished Task offers its lessons; their own file tests them.
  useTaskLearningQuery: () => ({
    data: undefined,
    isLoading: true,
    isFetching: true,
    error: null,
    refetch: vi.fn(),
  }),
  useTaskCodeReviewQuery: () => ({
    data: taskReviewView,
    error: taskReviewView
      ? null
      : new Error('Code review is unavailable in this Task-view fixture.'),
    isFetching: false,
    refetch: vi.fn(),
  }),
  useRequestTaskCodeReviewMutation: () => ({
    isPending: false,
    isError: false,
    mutateAsync: vi.fn(async () => {
      throw new Error('Code review execution is outside this fixture.');
    }),
  }),
  telemetry: { track: vi.fn() },
  readEnvelopeOrThrow: (
    await importOriginal<typeof import('@kontourai/station-sdk')>()
  ).readEnvelopeOrThrow,
  getJson: vi.fn(
    async () => new Response(JSON.stringify({ success: true, data: [] })),
  ),
  mutateJson: vi.fn(),
  updateTaskStatus: vi.fn(),
  useCreateTaskReferenceMutation: () => ({
    isPending: false,
    mutateAsync: vi.fn(),
  }),
  useUpdateTaskStatusMutation: () => ({
    isPending: false,
    mutateAsync: vi.fn(),
  }),
  useCodingChangesQuery: () => ({ data: undefined }),
  useCodingDiffQuery: (location: {
    workingDir?: string;
    projectSlug?: string;
  }) => {
    realDiffLocation = location;
    return useQuery({
      queryKey: ['real-task-diff', location.workingDir],
      queryFn: async () => {
        if (
          !realDiffFixture ||
          location.workingDir !== realDiffFixture.root ||
          location.projectSlug !== 'project-alpha'
        )
          throw new Error('Wrong Task diff binding');
        const response = await realDiffFixture.request();
        const body = (await response.json()) as {
          success: boolean;
          data?: { diff: string };
          error?: string;
        };
        if (!body.success) throw new Error(body.error);
        return body.data?.diff ?? '';
      },
      retry: false,
    });
  },
  useDiffCommentsQuery: () => ({ data: [] }),
  // The Task room marks itself read through the server read markers (#4795).
  useMarkReadMutation: () => ({ mutate: vi.fn() }),
  useCreateDiffCommentMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteDiffCommentMutation: () => ({ mutate: vi.fn(), isPending: false }),
  bindStarterWork: (...args: unknown[]) => bindStarterWork(...args),
  useQueryClient: () => starterQueryClient,
  useTaskGraphQuery: () => queryResult,
  useOrchestrationSessionsQuery: () => ({ data: taskSessionSummaries }),
  useOrchestrationSessionActivityQuery: () => ({ data: runActivity }),
  useTasksQuery: () => ({ data: projectTasks }),
  taskQueries: { list: () => ({ queryKey: ['tasks'] }) },
  useTaskRoomAgentRequestsQuery: () => ({ data: roomRequests }),
  useTaskPullRequestFactsQuery: () => ({ data: undefined }),
  useTaskWorkItemQuery: (taskId: string) => useTaskWorkItemQuery(taskId),
  // The Task memory panel's own behavior is TaskMemoryPanel.test.tsx.
  useTaskMemoryQuery: () => ({
    data: {
      version: 'station.task-memory/v1',
      taskId: 'task-alpha',
      records: [],
    },
    isLoading: false,
  }),
  useUpdateTaskSummaryMutation: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
  }),
  useWriteTaskRecordMutation: () => ({ mutate: vi.fn(), isPending: false }),
  // #5869: the choice buttons' mutation; the test reads what was sent.
  useAnswerAutomationStep: () => ({
    mutate: answerAutomationStep,
    isPending: false,
    error: null,
  }),
  TaskSummaryConflictError: class extends Error {},
  useTaskTurnReferencesQuery: () => turnReferencesResult,
  useAnswerSupportBundlesQuery: () => answerSupportBundlesResult,
  useAnswerSupportClaimsQuery: () => answerSupportClaimsResult,
  useCreateAnswerSupportMutation: () => createAnswerSupportMutation,
  useReplaceAnswerSupportMutation: () => replaceAnswerSupportMutation,
  useRemoveAnswerSupportMutation: () => removeAnswerSupportMutation,
  useTaskOutputsQuery: () => taskOutputsResult,
  useCreateTaskOutputMutation: () => createOutputMutation,
  useDeleteTaskOutputMutation: () => deleteOutputMutation,
  usePluginsQuery: () => readPlugins(),
  useProjectsQuery: () => projectsResult,
}));
vi.mock('@kontourai/station-sdk/task-user-input-references', () => ({
  useTaskUserInputReferencesQuery: () => userInputReferencesResult,
}));
// The real module stays underneath: the outputs section reads a refusal
// through `userFacingErrorMessage`, which needs the real `StationHttpError`
// and `envelopeReasons` (#2708).
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  downloadTaskOutputContent: (...args: unknown[]) =>
    downloadOutputContent(...args),
  // #5869: what the Task chat's Station says about its mark.
  readSessionAutomationHold: async (_apiBase: string, sessionId: string) => {
    chatHold.reads.push(sessionId);
    return { held: chatHold.held };
  },
}));
vi.mock('@kontourai/station-sdk/task-outputs', () => ({
  downloadTaskOutputContent: (...args: unknown[]) =>
    downloadOutputContent(...args),
  useTaskOutputsQuery: () => taskOutputsResult,
  useCreateTaskOutputMutation: () => createOutputMutation,
  useDeleteTaskOutputMutation: () => deleteOutputMutation,
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../contexts/ApiBaseContext')>();
  return {
    ...actual,
    useApiBase: () => ({ apiBase: 'http://station.test' }),
    useHostRequestAuthorityScope: () => taskWorkspaceAuthorityScope,
  };
});
vi.mock(
  '@kontourai/station-sdk/project-task-rooms',
  async (importOriginal) => ({
    projectTaskRoomQueries: (
      await importOriginal<
        typeof import('@kontourai/station-sdk/project-task-rooms')
      >()
    ).projectTaskRoomQueries,
    TaskRoomWorkNotSentError: class extends Error {},
    useAppendProjectTaskRoomOutputFeedbackMutation: () => ({
      isPending: false,
      mutateAsync: appendOutputFeedback,
    }),
    useTaskRoomAgentOptionsQuery: () => ({
      data: {
        targets: [{ id: 'researcher', name: 'Researcher', ready: true }],
      },
      isLoading: false,
      isError: false,
    }),
    useTaskRoomAgentRequestsQuery: () => ({
      data: { records: [] },
      isError: false,
      isFetching: false,
      refetch: vi.fn(async () => ({
        data: {
          context: {
            version: 'station.task-room-context/v1',
            digest: 'a'.repeat(64),
            title: 'Task',
            description: '',
            documentRevision: 'r1',
            text: '',
          },
        },
      })),
    }),
    useSubmitTaskRoomAgentRequestMutation: (...args: unknown[]) => {
      roomAgentBinding(...args);
      return { isPending: false, mutateAsync: roomAgentSend };
    },
    useProjectTaskRoomDiscoveryQuery: () => roomDiscoveryResult,
    useProjectTaskRoomDocumentQuery: () => roomDocumentResult,
    useProjectTaskRoomHistoryQuery: () => ({
      data: { pages: roomHistoryPages },
      isError: false,
    }),
    useProjectTaskRoomStream: () => vi.fn(),
    useCommandProjectTaskRoomLiveMutation: () => ({
      isPending: false,
      mutateAsync: roomCommand,
    }),
    usePlanProjectTaskRoomEditMutation: () => ({
      isPending: false,
      mutateAsync: vi.fn(),
    }),
    useSubmitProjectTaskRoomBatchMutation: () => ({
      isPending: false,
      mutateAsync: vi.fn(),
    }),
    useAppendProjectTaskRoomHumanMessageMutation: () => ({
      isPending: false,
      mutateAsync: vi.fn(),
    }),
  }),
);
vi.mock('../components/DetailHeader', () => ({
  DetailHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('../components/coding-layout/FileContentViewer', () => ({
  FileContentViewer: ({
    workingDir,
    filePath,
  }: {
    workingDir: string;
    filePath: string;
  }) => <div data-testid="file-content">{`${workingDir}:${filePath}`}</div>,
}));
vi.mock('../components/coding-layout/DiffPanel', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/coding-layout/DiffPanel')
    >();
  return {
    ...actual,
    DiffPanel: (props: React.ComponentProps<typeof actual.DiffPanel>) =>
      realDiffFixture ? (
        <actual.DiffPanel {...props} />
      ) : (
        <div data-testid="diff-panel">{props.workingDir}</div>
      ),
  };
});
vi.mock('../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({
    diffStyle: 'unified',
    diffWrap: true,
    developerToolsEnabled: flowPreview,
    experimentalFlowEnabled: flowPreview,
  }),
  useDeviceSettingsActions: () => ({ setDeviceSetting: vi.fn() }),
}));
vi.mock('../components/chat/LazyMarkdown', () => ({
  LazyMarkdown: ({ children }: { children: string }) => <div>{children}</div>,
}));
vi.mock('../workspace-panes/BasisWorkspacePane', () => ({
  BasisWorkspacePane: ({ instance }: { instance: { instanceId: string } }) => (
    <output data-testid="task-basis-pane">{instance.instanceId}</output>
  ),
}));

import {
  NavigationProvider,
  navigationStore,
} from '../contexts/NavigationContext';
import {
  relativeWorkspacePath,
  TaskWorkspaceView,
} from '../views/TaskWorkspaceView';
import { formatClaimValue } from '../views/task-workspace/TaskTurnReferenceView';
import type { WorkspacePaneHostLockManager } from '../workspace-panes/workspacePaneHostLease';

function render(
  ui: Parameters<typeof rtlRender>[0],
  options?: Parameters<typeof rtlRender>[1] & { openDetails?: boolean },
) {
  const { openDetails = true, ...renderOptions } = options ?? {};
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = rtlRender(ui, {
    wrapper: ({ children }) => (
      <NavigationProvider>
        <QueryClientProvider client={client}>
          <PageFrame
            spec={{ title: 'Task', body: 'fill', flush: true }}
            routeIdentity="task:test"
          >
            {children}
          </PageFrame>
        </QueryClientProvider>
      </NavigationProvider>
    ),
    ...renderOptions,
  });
  const details = screen.queryByRole('tab', { name: 'Details' });
  if (openDetails && details) fireEvent.click(details);
  return view;
}

// jsdom has no layout: make each tab's viewport rectangle depend on the
// actual scroll position, including the strip's padding and scroll limits.
function installTaskTabGeometry(strip: HTMLElement, tabs: HTMLElement[]) {
  const width = 200;
  const padding = 10;
  const tabWidth = 100;
  const currentTabs = () =>
    Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"]'));
  const contentWidth = () => padding * 2 + currentTabs().length * tabWidth;
  let scrollLeft = 0;
  strip.style.paddingLeft = `${padding}px`;
  strip.style.paddingRight = `${padding}px`;
  Object.defineProperties(strip, {
    clientWidth: { configurable: true, value: width },
    clientLeft: { configurable: true, value: 0 },
    scrollWidth: { configurable: true, get: contentWidth },
    scrollLeft: {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = Math.max(0, Math.min(contentWidth() - width, value));
      },
    },
    getBoundingClientRect: {
      configurable: true,
      value: () => new DOMRect(0, 0, width, 44),
    },
  });
  tabs.forEach((tab) => {
    Object.defineProperties(tab, {
      offsetParent: { configurable: true, value: strip },
      getBoundingClientRect: {
        configurable: true,
        value: () =>
          new DOMRect(
            padding + currentTabs().indexOf(tab) * tabWidth - scrollLeft,
            0,
            tabWidth,
            44,
          ),
      },
    });
  });
}

function expectTaskTabVisible(strip: HTMLElement, tab: HTMLElement) {
  const bounds = tab.getBoundingClientRect();
  expect(bounds.left).toBeGreaterThanOrEqual(10);
  expect(bounds.right).toBeLessThanOrEqual(strip.clientWidth - 10);
}

function expectTaskTabSelected(tab: HTMLElement) {
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(
    screen.getByRole('tabpanel', { name: tab.textContent ?? '' }),
  ).toBeTruthy();
}

function openAnswerDetails() {
  fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
  fireEvent.click(screen.getByText('Answer details', { selector: 'summary' }));
}

function graph(overrides: Record<string, unknown> = {}) {
  return {
    task: {
      id: 'task-alpha',
      projectId: 'project-alpha',
      title: 'Inspect the workspace',
      description: '',
      priority: 'normal',
      status: 'in_progress',
      createdBy: 'user',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      sessionId: 'session-alpha',
      agentId: 'agent-alpha',
      workspaceBinding: {
        availability: 'available',
        workingDirectory: '/project',
        repoRoot: '/project',
        worktreePath: '/project/worktrees/task-alpha',
        branch: 'agent/task-alpha',
      },
      ...overrides,
    },
    links: [
      {
        id: 'artifact-1',
        sourceType: 'task',
        sourceId: 'task-alpha',
        targetType: 'artifact',
        targetId: 'artifact-report',
        relationType: 'references_artifact',
        confidence: 1,
        createdAt: '2026-07-19T00:00:00.000Z',
        source: 'user',
        metadata: { path: 'reports/result.md' },
      },
      {
        id: 'receipt-1',
        sourceType: 'task',
        sourceId: 'task-alpha',
        targetType: 'receipt',
        targetId: '/project/worktrees/task-alpha/receipts/verify.md',
        relationType: 'references_receipt',
        confidence: 1,
        createdAt: '2026-07-19T00:00:00.000Z',
        source: 'user',
      },
      {
        id: 'file-1',
        sourceType: 'task',
        sourceId: 'task-alpha',
        targetType: 'file',
        targetId: '/project/worktrees/task-alpha/src/app.ts',
        relationType: 'touches_file',
        confidence: 1,
        createdAt: '2026-07-19T00:00:00.000Z',
        source: 'system',
      },
    ],
  };
}

function answerProvenance(overrides: Record<string, unknown> = {}) {
  return {
    envelopeVersion: 1,
    sessionId: 'session-answer',
    turnId: 'turn-answer',
    outcome: 'completed',
    observedAt: '2026-08-23T00:00:00.000Z',
    engine: {
      state: 'observed',
      value: { provider: 'claude' },
      observedFrom: [{ eventId: 'event-answer', method: 'turn.completed' }],
    },
    requestedModel: { state: 'unavailable', reason: 'not-reported-by-engine' },
    reportedModel: { state: 'unavailable', reason: 'not-reported-by-engine' },
    tools: { state: 'unavailable', reason: 'not-reported-by-engine' },
    usage: { state: 'unavailable', reason: 'not-reported-by-engine' },
    routingReceipt: { state: 'unavailable', reason: 'not-captured-by-station' },
    sources: { state: 'unavailable', reason: 'not-captured-by-station' },
    trustReport: { state: 'unavailable', reason: 'not-captured-by-station' },
    ...overrides,
  };
}

function taskOutput(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: 'output-alpha',
    taskId: 'task-alpha',
    projectId: 'project-alpha',
    title: 'local.md',
    source: { kind: 'workspace-file', relativePath: 'local.md' },
    materialization: {
      kind: 'snapshot',
      fileName: 'local.md',
      mediaType: 'text/plain',
      byteLength: 23,
      digest: `sha256:${'a'.repeat(64)}`,
      contentAvailable: true,
    },
    createdAt: '2026-08-24T12:00:00.000Z',
    ...overrides,
  };
}

function bindDownloadedVersion(bytes: Uint8Array) {
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const output = taskOutputsResult.data?.[0];
  if (!output) throw new Error('expected selected output');
  output.materialization = {
    ...output.materialization,
    digest,
    byteLength: bytes.byteLength,
  };
  return { bytes, etag: `"${digest}"` };
}

describe('TaskWorkspaceView', () => {
  beforeEach(() => {
    chatHold.held = false;
    chatHold.reads = [];
    taskSessionSummaries = [];
    projectTasks = undefined;
    roomRequests = undefined;
    taskExecutionEvents = [];
    featurePreviews = [];
    flowPreview = false;
    taskReviewView = undefined;
    keptGateEvaluations = [];
    navigationStore.navigate('/projects/project-alpha/tasks/task-alpha', {
      taskView: null,
      thread: null,
      starter: null,
      starterLink: null,
    });
    queryResult = {
      data: graph(),
      isLoading: false,
      refetch: vi.fn(),
    };
    projectsResult = {
      data: [{ id: 'project-alpha', slug: 'alpha' }],
      isLoading: false,
      refetch: vi.fn(),
    };
    turnReferencesResult = {
      data: [],
      isLoading: false,
      refetch: vi.fn(),
    };
    userInputReferencesResult = { data: [], isLoading: false };
    taskOutputsResult = {
      data: [],
      isLoading: false,
      refetch: vi.fn(),
    };
    answerSupportBundlesResult = {
      data: [{ id: 'bundle-a' }],
      isLoading: false,
    };
    answerSupportClaimsResult = { data: [{ id: 'claim-a' }], isLoading: false };
    createAnswerSupportMutation.isPending = false;
    createAnswerSupportMutation.mutateAsync.mockReset();
    replaceAnswerSupportMutation.isPending = false;
    replaceAnswerSupportMutation.mutateAsync.mockReset();
    removeAnswerSupportMutation.isPending = false;
    removeAnswerSupportMutation.mutateAsync.mockReset();
    createOutputMutation.isPending = false;
    createOutputMutation.mutate.mockReset();
    deleteOutputMutation.isPending = false;
    deleteOutputMutation.mutate.mockReset();
    downloadOutputContent.mockReset();
    appendOutputFeedback.mockReset();
    vi.stubGlobal('crypto', webcrypto);
    pluginsResult.data = [];
    readPlugins.mockClear();
    roomHistoryPages = [];
    roomDiscoveryResult = {
      data: { kind: 'unavailable' },
      isLoading: false,
    };
    roomDocumentResult = {
      data: { kind: 'unavailable' },
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    };
  });

  test('a renamed Factory Task still offers run maintenance on Overview with the preview off', async () => {
    queryResult.data = graph({
      createdBy: 'open-factory',
      title: 'Renamed review',
    });
    render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
    expect(
      await screen.findByRole('button', { name: 'Show run' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.queryByRole('button', { name: 'Show run' })).toBeNull();
  });

  test('a Task thread opens at its own history address and reloads there', async () => {
    roomDiscoveryResult = {
      data: {
        kind: 'existing',
        scope: { taskId: 'task-alpha' },
        capabilities: { historyRead: true },
      },
      isLoading: false,
    };
    roomHistoryPages = [
      {
        kind: 'available',
        checkpoint: {
          throughSeq: 1,
          checkpointDigest: 'b'.repeat(64),
          retainedAnchorSeq: 0,
          retainedAnchorDigest: 'c'.repeat(64),
        },
        hasMore: false,
        integrity: 'L0',
        records: [
          {
            actor: { kind: 'agent', label: 'Researcher' },
            sequence: 1,
            body: { kind: 'human-message', text: 'An answer in the Task' },
            occurredAt: '2026-10-15T10:04:00.000Z',
            digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
            integrity: 'L0',
            execution: { sessionId: 'research-run', turnId: 'turn-1' },
          },
        ],
      },
    ];
    act(() =>
      navigationStore.navigate('/tasks/task-alpha', {
        taskView: 'conversation',
      }),
    );
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    const historyLength = window.history.length;
    fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));

    expect(new URLSearchParams(window.location.search).get('thread')).toBe(
      'research-run',
    );
    expect(window.history.length).toBe(historyLength + 1);
    expect(
      within(screen.getByRole('region', { name: 'Agent thread' })).getByText(
        'An answer in the Task',
      ),
    ).toBeTruthy();
    view.unmount();
    render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
    expect(screen.getByRole('region', { name: 'Agent thread' })).toBeTruthy();

    await act(async () => window.history.back());
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Agent thread' })).toBeNull(),
    );
    expect(new URLSearchParams(window.location.search).get('taskView')).toBe(
      'conversation',
    );
    expect(new URLSearchParams(window.location.search).has('thread')).toBe(
      false,
    );
  });

  describe('linked work item header (#4003)', () => {
    const ref = 'github:acme/widgets#42';
    const observed = (comments: number) => ({
      data: {
        status: 'observed',
        commentsSince: '2026-10-21T10:00:00.000Z',
        observation: {
          workItemRef: ref,
          url: 'https://github.com/acme/widgets/issues/42',
          title: 'Widgets jam',
          state: 'closed',
          stateReason: 'not_planned',
          labels: ['bug', 'P1'],
          updatedAt: '2026-10-21T12:00:00Z',
          observedAt: '2026-10-21T12:30:00.000Z',
          comments: Array.from({ length: comments }, (_, index) => ({
            author: `c${index}`,
            createdAt: '2026-10-21T11:00:00Z',
            excerpt: 'new',
          })),
        },
      },
      isLoading: false,
    });
    beforeEach(() => {
      useTaskWorkItemQuery.mockReset();
      queryResult = {
        data: graph({
          workItemRef: ref,
          workItemObservedAt: '2026-10-21T10:00:00.000Z',
        }),
        isLoading: false,
        refetch: vi.fn(),
      };
    });

    test('shows the item, its state and labels, and comments since the Task last read it', () => {
      useTaskWorkItemQuery.mockReturnValue(observed(2));
      render(<TaskWorkspaceView taskId="task-alpha" />);
      // The linked item heads the Plan view.
      fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
      const header = screen.getByRole('region', { name: 'Linked work item' });
      expect(useTaskWorkItemQuery).toHaveBeenCalledWith('task-alpha');
      const link = within(header).getByRole('link', { name: ref });
      expect(link.querySelector('[data-tracker="GitHub"]')).toBeTruthy();
      expect(link.getAttribute('href')).toBe(
        'https://github.com/acme/widgets/issues/42',
      );
      expect(within(header).getByText('Closed · not planned')).toBeTruthy();
      expect(within(header).getByText('bug')).toBeTruthy();
      expect(within(header).getByText('P1')).toBeTruthy();
      expect(within(header).getByText('2 new comments')).toBeTruthy();
    });

    test('a full comment page reads as at least that many', () => {
      useTaskWorkItemQuery.mockReturnValue(observed(30));
      render(<TaskWorkspaceView taskId="task-alpha" />);
      // The linked item heads the Plan view.
      fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
      expect(screen.getByText('30+ new comments')).toBeTruthy();
    });

    test('says why the item could not be read', () => {
      useTaskWorkItemQuery.mockReturnValue({
        data: {
          status: 'unauthenticated',
          reason: 'Run `gh auth login` on the Station host.',
        },
        isLoading: false,
      });
      render(<TaskWorkspaceView taskId="task-alpha" />);
      // The linked item heads the Plan view.
      fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
      const header = screen.getByRole('region', { name: 'Linked work item' });
      expect(header.textContent).toContain(
        'Couldn’t read the item. Run `gh auth login` on the Station host.',
      );
      // The ref still links to the item even when it cannot be read.
      expect(
        within(header).getByRole('link', { name: ref }).getAttribute('href'),
      ).toBe('https://github.com/acme/widgets/issues/42');
    });

    test('a Task without a linked item has no header and no tracker read', () => {
      queryResult = { data: graph(), isLoading: false, refetch: vi.fn() };
      render(<TaskWorkspaceView taskId="task-alpha" />);
      // The linked item heads the Plan view.
      fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
      expect(
        screen.queryByRole('region', { name: 'Linked work item' }),
      ).toBeNull();
      expect(useTaskWorkItemQuery).not.toHaveBeenCalled();
    });
  });

  test('a subtask title survives Task views and still guards leaving from Plan', () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const title = () =>
      screen.getByRole<HTMLInputElement>('textbox', { name: 'Subtask title' });
    fireEvent.change(title(), { target: { value: 'Check the release notes' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(title().value).toBe('Check the release notes');
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    act(() => navigationStore.navigate('/tasks/other'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(title().value).toBe('Check the release notes');
    act(() => navigationStore.navigate('/tasks/other'));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(window.location.pathname).toBe('/tasks/other');
  });

  test('opens on Overview and preserves the live plan draft across Task views', async () => {
    roomDocumentResult.data = {
      kind: 'snapshot',
      revision: 'r1',
      text: '# Goal\nA useful room',
    };
    roomDiscoveryResult = {
      data: {
        kind: 'existing',
        capabilities: {
          historyRead: true,
          messageWrite: true,
          documentRead: true,
          documentWrite: true,
          live: true,
        },
      },
      isLoading: false,
    };
    render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
    expect(
      screen
        .getByRole('tab', { name: 'Overview' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('tab', { name: 'Overview' }).tabIndex).toBe(0);
    expect(screen.getByRole('tab', { name: 'Plan' }).tabIndex).toBe(-1);
    expect(screen.queryByRole('textbox', { name: 'Plan' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(screen.getByRole('tab', { name: 'Chat' }).tabIndex).toBe(-1);
    expect(screen.getByRole('tab', { name: 'Plan' }).tabIndex).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    const editor = screen.getByRole('textbox', { name: 'Plan' });
    fireEvent.change(editor, { target: { value: '# Goal\nA revised room' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(
      (
        screen.getByRole('textbox', {
          name: 'Plan',
        }) as HTMLTextAreaElement
      ).value,
    ).toBe('# Goal\nA revised room');
    expect(screen.getByRole('textbox', { name: 'Plan' })).toBe(editor);
    expect(new URLSearchParams(window.location.search).get('taskView')).toBe(
      'plan',
    );
    act(() =>
      navigationStore.navigate('/projects/project-beta/tasks/task-beta'),
    );
    expect(window.location.pathname).toBe(
      '/projects/project-alpha/tasks/task-alpha',
    );
    expect(screen.getByRole('textbox', { name: 'Plan' })).toBe(editor);
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(
      await screen.findByRole('region', { name: 'Who should work on it?' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.getByText('Raw room history')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Task document' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Task conversation' })).toBeNull();
    expect(
      screen.queryByText('Workspace pane changes are saved in this tab.'),
    ).toBeNull();
    const details = screen.getByRole('tabpanel', { name: 'Details' });
    expect(within(details).queryByRole('tablist')).toBeNull();
    expect(
      details.lastElementChild?.querySelector('summary')?.textContent,
    ).toBe('Raw room history');
  });

  test.each([false, true])(
    'reveals keyboard-selected Task tabs at both edges (Review enabled: %s)',
    (reviewEnabled) => {
      if (reviewEnabled)
        featurePreviews = [{ id: 'task-review', enabled: true }];
      render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
      const strip = screen.getByRole('tablist', { name: 'Task views' });
      const tabs = within(strip).getAllByRole('tab');
      installTaskTabGeometry(strip, tabs);
      const first = tabs[0];
      const last = tabs[tabs.length - 1];
      const readingPosition = strip.parentElement!;
      readingPosition.scrollTop = 75;
      first.focus();

      fireEvent.keyDown(first, { key: 'End' });
      expect(document.activeElement).toBe(last);
      expectTaskTabSelected(last);
      expect(strip.scrollLeft).toBeGreaterThan(0);
      expectTaskTabVisible(strip, last);
      expect(readingPosition.scrollTop).toBe(75);
      strip.scrollLeft = 0;
      fireEvent.keyDown(last, { key: 'End' });
      expectTaskTabSelected(last);
      expectTaskTabVisible(strip, last);

      fireEvent.keyDown(last, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(first);
      expectTaskTabSelected(first);
      expectTaskTabVisible(strip, first);
      expect(strip.scrollLeft).toBe(0);
      strip.scrollLeft = strip.scrollWidth;
      fireEvent.keyDown(first, { key: 'Home' });
      expectTaskTabSelected(first);
      expectTaskTabVisible(strip, first);
      fireEvent.keyDown(first, { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(last);
      expectTaskTabVisible(strip, last);
      fireEvent.keyDown(last, { key: 'Home' });
      expect(document.activeElement).toBe(first);
      expectTaskTabVisible(strip, first);
      fireEvent.keyDown(first, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(tabs[1]);
      expectTaskTabVisible(strip, tabs[1]);
      expect(readingPosition.scrollTop).toBe(75);
    },
  );

  test('reveals changed URL-selected tabs without stealing focus or undoing later manual scrolling', () => {
    featurePreviews = [{ id: 'task-review', enabled: true }];
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    const strip = screen.getByRole('tablist', { name: 'Task views' });
    const tabs = within(strip).getAllByRole('tab');
    installTaskTabGeometry(strip, tabs);
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    const readingPosition = strip.parentElement!;
    readingPosition.scrollTop = 75;

    act(() => navigationStore.updateParams({ taskView: 'details' }));
    const details = within(strip).getByRole('tab', { name: 'Details' });
    expect(strip.scrollLeft).toBeGreaterThan(0);
    expectTaskTabVisible(strip, details);
    expect(document.activeElement).toBe(outside);
    expect(readingPosition.scrollTop).toBe(75);

    act(() => navigationStore.updateParams({ taskView: 'review' }));
    const review = within(strip).getByRole('tab', { name: 'Review' });
    expectTaskTabVisible(strip, review);
    expect(document.activeElement).toBe(outside);
    strip.scrollLeft = 0;
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(strip.scrollLeft).toBe(0);
    expect(readingPosition.scrollTop).toBe(75);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  test('reveals the selected Details tab when Review becomes available later', () => {
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    const strip = screen.getByRole('tablist', { name: 'Task views' });
    installTaskTabGeometry(strip, within(strip).getAllByRole('tab'));
    act(() => navigationStore.updateParams({ taskView: 'details' }));
    const details = within(strip).getByRole('tab', { name: 'Details' });
    expectTaskTabSelected(details);
    expectTaskTabVisible(strip, details);

    featurePreviews = [{ id: 'task-review', enabled: true }];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(within(strip).getByRole('tab', { name: 'Review' })).toBeTruthy();
    expectTaskTabSelected(details);
    expectTaskTabVisible(strip, details);
    strip.scrollLeft = 0;
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(strip.scrollLeft).toBe(0);
  });

  test('renders a retained Task as orphaned when its Project has been deleted', () => {
    projectsResult.data = [];

    render(<TaskWorkspaceView taskId="task-alpha" />);

    expect(screen.getByText('Project deleted')).toBeTruthy();
    // The question before Delete says so: only title and status can be opened.
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText(/Chats and Task details remain/)).toBeTruthy();
    expect(
      screen.getByText(/Project workspace controls are unavailable/),
    ).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Task room workspace' }),
    ).toBeNull();
  });

  test('shows the automation mandate outright on Details, with its stop reason (#4511)', () => {
    queryResult.data = graph({
      createdBy: 'automation-rule',
      status: 'blocked',
      automation: {
        state: 'running',
        amendments: [],
        personTakeoverAt: '2026-11-06T00:01:00.000Z',
        revocation: {
          at: '2026-11-06T00:00:00.000Z',
          cause: 'rule-disabled',
          message: 'Stopped: automation rule “Diagnose” was disabled.',
        },
        mandate: {
          ruleId: 'rule-1',
          ruleName: 'Diagnose',
          sourceId: 'source-1',
          episodeId: '42',
          policyFingerprint: 'a'.repeat(64),
          capturedAt: '2026-11-06T00:00:00.000Z',
          event: {
            type: 'github.workflow_run.completed',
            semanticKey: 'workflow_run:42:1:completed',
            occurredAt: '2026-11-06T00:00:00.000Z',
            fields: {
              repository: 'kontourai/station',
              'workflow.path': '.github/workflows/ci.yml',
              'run.id': '42',
              'run.conclusion': 'failure',
              'run.html_url':
                'https://github.com/kontourai/station/actions/runs/42',
            },
          },
          action: {
            kind: 'dispatch-task',
            projectId: 'project-alpha',
            agentId: 'agent-alpha',
            instructions: 'Diagnose the failing run.',
            budget: { maxTurns: 2, maxTokens: 1000, maxWallRuntimeMs: 60000 },
          },
        },
      },
    });
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const block = screen.getByRole('region', { name: 'Started by automation' });
    // Not folded into the collapsed record details.
    expect(block.closest('details')).toBeNull();
    expect(
      within(block).getByText(
        'Stopped: automation rule “Diagnose” was disabled.',
      ),
    ).toBeTruthy();
    expect(
      within(block).getByText(
        'A person took over this Task’s chat using their own permissions.',
      ),
    ).toBeTruthy();
    expect(within(block).getByText('Diagnose the failing run.')).toBeTruthy();
    expect(
      within(block).getByRole('link', {
        name: 'https://github.com/kontourai/station/actions/runs/42',
      }),
    ).toBeTruthy();
  });

  test('Task Details links passing and failing workflow runs', () => {
    const taskGraph = graph({ createdBy: 'automation-rule' });
    queryResult.data = {
      ...taskGraph,
      links: [
        ...taskGraph.links,
        ...[
          ['Workflow failed', '42'],
          ['Recovered', '43'],
        ].map(([label, id]) => ({
          id: `run-${id}`,
          source: 'system',
          sourceType: 'task',
          sourceId: 'task-alpha',
          targetType: 'external',
          targetId: `https://github.com/kontourai/station/actions/runs/${id}`,
          relationType: 'references_external',
          confidence: 1,
          createdAt: '2026-11-06T00:00:00.000Z',
          metadata: { label, automationRun: true },
        })),
      ],
    };
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const history = within(
      screen.getByRole('region', { name: 'Workflow history' }),
    );
    expect(
      history
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      [
        'Recovered · 43',
        'https://github.com/kontourai/station/actions/runs/43',
      ],
      [
        'Workflow failed · 42',
        'https://github.com/kontourai/station/actions/runs/42',
      ],
    ]);
  });

  /** A stepped automation Task, waiting at its first question or not. */
  const steppedTask = (
    waiting: boolean,
    answers?: {
      stepIndex: number;
      choiceId: string;
      label: string;
      next: 'continue' | 'stop';
      principalId: string;
      at: string;
    }[],
  ) =>
    graph({
      createdBy: 'automation-rule',
      automation: {
        state: waiting ? 'waiting' : 'running',
        amendments: [],
        steps: {
          runId: 'a'.repeat(64),
          stepIndex: waiting ? 0 : 1,
          stepCount: 2,
          ...(answers ? { answers } : {}),
          ...(waiting
            ? {
                question: {
                  waitId: 'b'.repeat(32),
                  text: 'Open a pull request with the fix?',
                  choices: [
                    { id: 'yes', label: 'Open it', next: 'continue' },
                    { id: 'no', label: 'Leave it', next: 'stop' },
                  ],
                  openedAt: '2026-12-01T00:00:00.000Z',
                  expiresAt: '2026-12-08T00:00:00.000Z',
                },
              }
            : {}),
        },
        mandate: {
          ruleId: 'rule-1',
          ruleName: 'Diagnose',
          teamRun: {
            ownerName: 'Jo',
            reviewerName: 'Mira',
            maxStartsPerHour: 3,
            maxActivePerRule: 1,
            maxConcurrentActions: 2,
          },
          sourceId: 'source-1',
          episodeId: '42',
          policyFingerprint: 'a'.repeat(64),
          capturedAt: '2026-11-06T00:00:00.000Z',
          event: {
            type: 'github.workflow_run.completed',
            semanticKey: 'workflow_run:42:1:completed',
            occurredAt: '2026-11-06T00:00:00.000Z',
            fields: {
              repository: 'kontourai/station',
              'workflow.path': '.github/workflows/ci.yml',
              'run.id': '42',
              'run.conclusion': 'failure',
              'run.html_url':
                'https://github.com/kontourai/station/actions/runs/42',
            },
          },
          action: {
            kind: 'dispatch-task',
            projectId: 'project-alpha',
            agentId: 'agent-alpha',
            instructions: 'Diagnose the failing run.',
            budget: { maxTurns: 2, maxTokens: 1000, maxWallRuntimeMs: 60000 },
            responsibility: {
              team: 'Platform',
              portableProjectId: 'shared-alpha',
              owner: { principalId: 'human:deployment:jo', revision: 1 },
              reviewer: { principalId: 'human:deployment:mira', revision: 1 },
            },
            steps: [
              {
                id: 'look',
                instructions: 'Find the cause.',
                ask: {
                  question: 'Open a pull request with the fix?',
                  choices: [
                    { id: 'yes', label: 'Open it', next: 'continue' },
                    { id: 'no', label: 'Leave it', next: 'stop' },
                  ],
                },
              },
              { id: 'act', instructions: 'Open the pull request.' },
            ],
          },
        },
      },
    });

  test('with the steps preview off a waiting stepped Task shows no question, no choice buttons and no step list (#5869)', () => {
    queryResult.data = steppedTask(true);
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(
      screen.queryByRole('region', { name: 'Needs your answer' }),
    ).toBeNull();
    expect(screen.queryByTestId('automation-step-choices')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.queryByTestId('automation-step-list')).toBeNull();
    expect(screen.queryByText('Mira')).toBeNull();
    expect(screen.queryByTestId('automation-step-choices')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open it' })).toBeNull();
  });

  test('a stepped automation waiting for an answer shows its question and choices on Overview, and a choice answers the run (#5869)', () => {
    answerAutomationStep.mockReset();
    featurePreviews = [{ id: 'automation-steps', enabled: true }];
    queryResult.data = steppedTask(true);
    render(<TaskWorkspaceView taskId="task-alpha" />);
    // Overview is where a Needs you row opens the Task.
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    const asking = screen.getByRole('region', { name: 'Needs your answer' });
    expect(
      within(asking).getByText('Open a pull request with the fix?'),
    ).toBeTruthy();
    expect(
      within(asking).getByRole('button', { name: 'Leave it' }),
    ).toBeTruthy();
    fireEvent.click(within(asking).getByRole('button', { name: 'Open it' }));
    // The button names the wait the Task read showed, not only the choice.
    expect(answerAutomationStep).toHaveBeenCalledWith({
      runId: 'a'.repeat(64),
      waitId: 'b'.repeat(32),
      choiceId: 'yes',
    });
    // The automation's own record shows the same question, and its steps.
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const block = screen.getByRole('region', { name: 'Started by automation' });
    expect(within(block).getByRole('button', { name: 'Open it' })).toBeTruthy();
    expect(within(block).getByText('Step 1 of 2')).toBeTruthy();
    expect(within(block).getByText('Mira')).toBeTruthy();
    expect(within(block).getByText('Jo')).toBeTruthy();
    expect(within(block).getByText('Platform')).toBeTruthy();
    expect(within(block).getByText(/3 starts per hour/)).toBeTruthy();
    // A run in steps answers in text: no approval posture is claimed.
    expect(
      within(block).getByText('None: answers in text, no tools'),
    ).toBeTruthy();
    expect(
      within(within(block).getByTestId('automation-step-list'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Find the cause. Then asks: Open a pull request with the fix? (Open it: continues; Leave it: stops)',
      'Open the pull request.',
    ]);
  });

  test('a stepped automation shows the choice a person recorded beside the step it answered (#5869)', () => {
    featurePreviews = [{ id: 'automation-steps', enabled: true }];
    queryResult.data = steppedTask(false, [
      {
        stepIndex: 0,
        choiceId: 'no',
        label: 'Leave it',
        next: 'stop',
        principalId: 'operator',
        at: '2026-12-01T10:00:00.000Z',
      },
    ]);
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const block = screen.getByRole('region', { name: 'Started by automation' });
    const items = within(
      within(block).getByTestId('automation-step-list'),
    ).getAllByRole('listitem');
    expect(
      within(items[0]!).getByTestId('automation-step-answer').textContent,
    ).toMatch(/^ Answered: Leave it · /);
    expect(
      within(items[1]!).queryByTestId('automation-step-answer'),
    ).toBeNull();
  });

  test('a stepped automation that is not waiting offers no answer, and an unstepped one shows no steps (#5869)', () => {
    featurePreviews = [{ id: 'automation-steps', enabled: true }];
    queryResult.data = steppedTask(false);
    const view = render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(
      screen.queryByRole('region', { name: 'Needs your answer' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.queryByRole('button', { name: 'Open it' })).toBeNull();
    expect(
      within(
        screen.getByRole('region', { name: 'Started by automation' }),
      ).getByText('Step 2 of 2'),
    ).toBeTruthy();
    view.unmount();
    const plain = steppedTask(false);
    const { steps: _steps, ...automation } = (
      plain.task as unknown as {
        automation: {
          steps: unknown;
          mandate: { action: Record<string, unknown> };
        };
      }
    ).automation;
    const { steps: _actionSteps, ...action } = automation.mandate.action;
    queryResult.data = graph({
      createdBy: 'automation-rule',
      automation: { ...automation, mandate: { ...automation.mandate, action } },
    });
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const block = screen.getByRole('region', { name: 'Started by automation' });
    expect(within(block).queryByTestId('automation-step-list')).toBeNull();
    expect(within(block).queryByText(/^Step \d/)).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Needs your answer' }),
    ).toBeNull();
  });

  /** #5869: a Task a new pull request rule started. */
  const pullRequestTask = (association: string) =>
    graph({
      createdBy: 'automation-rule',
      automation: {
        state: 'running',
        amendments: [],
        mandate: {
          ruleId: 'rule-2',
          ruleName: 'Review PRs',
          sourceId: 'source-1',
          episodeId: 'pull_request:900',
          policyFingerprint: 'b'.repeat(64),
          capturedAt: '2026-11-06T00:00:00.000Z',
          event: {
            type: 'github.pull_request.opened',
            semanticKey: 'pull_request:900:opened',
            occurredAt: '2026-11-06T00:00:00.000Z',
            fields: {
              repository: 'kontourai/station',
              'pull_request.id': '900',
              'pull_request.number': '17',
              'pull_request.html_url':
                'https://github.com/kontourai/station/pull/17',
              'pull_request.author_association': association,
              'pull_request.created_at': '2026-11-06T00:00:00.000Z',
              'pull_request.draft': 'false',
              'pull_request.head_sha': 'c'.repeat(40),
              'pull_request.cross_repository': 'true',
            },
          },
          action: {
            kind: 'dispatch-task',
            projectId: 'project-alpha',
            agentId: 'agent-alpha',
            instructions: 'Review the pull request.',
            budget: { maxTurns: 2, maxTokens: 1000, maxWallRuntimeMs: 60000 },
          },
        },
      },
    });
  const detail = (block: HTMLElement, label: string) =>
    within(block).getByText(label, { selector: 'dt' }).nextElementSibling
      ?.textContent;

  test('a new pull request Task shows its number, link, author, draft and fork, and its chat’s mark (#5869)', async () => {
    featurePreviews = [{ id: 'github-automation-new-items', enabled: true }];
    chatHold.held = true;
    queryResult.data = pullRequestTask('FIRST_TIME_CONTRIBUTOR');
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const block = screen.getByRole('region', { name: 'Started by automation' });
    expect(detail(block, 'Repository')).toBe('kontourai/station');
    expect(detail(block, 'Pull request')).toBe('#17');
    expect(
      within(block).getByRole('link', {
        name: 'https://github.com/kontourai/station/pull/17',
      }),
    ).toBeTruthy();
    expect(detail(block, 'Author')).toBe('First-time contributor (outside)');
    expect(detail(block, 'Draft')).toBe('No');
    expect(detail(block, 'From a fork')).toBe('Yes');
    // No workflow run rows on an item Task.
    expect(
      within(block).queryByText('Workflow', { selector: 'dt' }),
    ).toBeNull();
    const marker = await within(block).findByTestId('automation-chat-marker');
    expect(within(marker).getByText('Automation chat')).toBeTruthy();
    expect(marker.textContent).toContain(
      'This chat is part of an automation rule’s run, so its work stays here.',
    );
    expect(marker.textContent).not.toContain('approve');
    // A rule that states no approval mode asks, as the runtime reads it.
    expect(detail(block, 'Approval')).toBe('Asks before acting');
  });

  test('a Task whose chat Station says is not held carries no marker, whoever opened the item (#5869)', async () => {
    featurePreviews = [{ id: 'github-automation-new-items', enabled: true }];
    queryResult.data = pullRequestTask('NONE');
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const block = screen.getByRole('region', { name: 'Started by automation' });
    expect(detail(block, 'Author')).toBe('No association (outside)');
    await waitFor(() => expect(chatHold.reads.length).toBeGreaterThan(0));
    await act(async () => {});
    expect(within(block).queryByTestId('automation-chat-marker')).toBeNull();
  });

  test('a Task whose chat is held shows the marker with the preview off too (#5869)', async () => {
    featurePreviews = [];
    chatHold.held = true;
    queryResult.data = pullRequestTask('MEMBER');
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const block = screen.getByRole('region', { name: 'Started by automation' });
    expect(
      await within(block).findByTestId('automation-chat-marker'),
    ).toBeTruthy();
  });

  test('with the new item preview off, an item Task shows none of its item rows or marker (#5869)', () => {
    featurePreviews = [];
    queryResult.data = pullRequestTask('NONE');
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const block = screen.getByRole('region', { name: 'Started by automation' });
    expect(within(block).queryByTestId('automation-chat-marker')).toBeNull();
    expect(
      within(block).queryByText('Pull request', { selector: 'dt' }),
    ).toBeNull();
    expect(within(block).queryByText('Author', { selector: 'dt' })).toBeNull();
    // The Approval row keeps its words from before the preview.
    expect(detail(block, 'Approval')).toBe('Agent default');
    // What main shows: the workflow run rows.
    expect(
      within(block).getByText('Run link', { selector: 'dt' }),
    ).toBeTruthy();
  });

  test('a Task no automation started shows no mandate block', () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.queryByRole('region', { name: 'Started by automation' }),
    ).toBeNull();
  });

  test('retains a previously verified Task room as read-only async context', () => {
    roomDiscoveryResult = {
      data: {
        kind: 'existing',
        scope: { taskId: 'task-alpha' },
        capabilities: {
          documentRead: true,
          documentWrite: true,
          historyRead: true,
          messageWrite: true,
          revisionLinks: true,
          live: true,
        },
      },
      isLoading: false,
    };
    roomDocumentResult = {
      data: {
        kind: 'snapshot',
        revision: `swsr-v1:${'a'.repeat(64)}`,
        text: 'Retained async context',
      },
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = () => (
      <QueryClientProvider client={queryClient}>
        <TaskWorkspaceView taskId="task-alpha" />
      </QueryClientProvider>
    );
    const { rerender } = render(view());
    expect(
      screen.queryByRole('region', { name: 'Task room workspace' }),
    ).toBeNull();

    roomDiscoveryResult = {
      data: { kind: 'unavailable' },
      isLoading: false,
    };
    rerender(view());

    expect(
      screen.queryByRole('region', { name: 'Task room workspace' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(screen.getByDisplayValue('Retained async context')).toBeTruthy();
    expect(screen.getByText(/Task room is unavailable/i)).toBeTruthy();
  });

  test('the status button says who is working, and nobody only when every chat was read', () => {
    const unassigned = { sessionId: undefined, agentId: undefined };
    queryResult.data = graph(unassigned);
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: true,
    });
    const status = (words: string) =>
      screen.getByRole('button', { name: `Status: ${words}. Change status` });
    const list = (over: object) => {
      projectTasks = [{ ...queryResult.data.task, ...over }];
      view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    };
    expect(status('In progress')).toBeTruthy();
    list({ workChatConversationIds: [] });
    expect(status('In progress')).toBeTruthy();
    list({ workChatConversationIds: [], allWorkChatsReadable: true });
    expect(status('In progress · nobody working')).toBeTruthy();

    taskSessionSummaries = [
      {
        ...completed,
        threadId: 'asked',
        lifecycleState: 'running',
        hasActiveTurn: true,
      },
    ];
    list({ workChatConversationIds: ['asked'] });
    expect(status('In progress · Claude Code is working')).toBeTruthy();
    // The same chat on two Tasks says nothing about either.
    projectTasks = [...projectTasks!, { ...projectTasks![0], id: 'task-beta' }];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(status('In progress')).toBeTruthy();
  });

  test.each([
    ['starting', 'In progress · An agent is starting'],
    ['refused', 'In progress'],
    ['indeterminate', 'In progress'],
    ['dispatched', 'In progress'],
  ] as const)('a request that is %s reads "%s"', (state, words) => {
    queryResult.data = graph({ sessionId: undefined, agentId: undefined });
    roomRequests = {
      kind: 'available',
      records: [{ state, agentId: 'gone', sessionId: 'asked' } as never],
    };
    render(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.getByRole('button', {
        name: `Status: ${words}. Change status`,
      }),
    ).toBeTruthy();
  });

  test('an unassigned To do Task starts one request for the explicitly chosen agent in the same Project and Task', async () => {
    queryResult.data = graph({
      status: 'todo',
      sessionId: undefined,
      agentId: undefined,
    });
    roomAgentBinding.mockClear();
    roomAgentSend
      .mockReset()
      .mockResolvedValue({ kind: 'recorded', record: { state: 'dispatched' } });
    roomDiscoveryResult = {
      data: {
        kind: 'existing',
        scope: { taskId: 'task-alpha' },
        capabilities: {
          documentRead: true,
          documentWrite: true,
          historyRead: true,
          messageWrite: true,
          revisionLinks: true,
          live: true,
        },
      },
      isLoading: false,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TaskWorkspaceView taskId="task-alpha" />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Chat' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Ask an agent' }),
    );
    fireEvent.click(
      screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
    );
    expect(
      screen.queryByRole('checkbox', { name: 'Include brief' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview brief' })).toBeNull();
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Message the Task' }),
      {
        target: { value: 'Probe this idea' },
      },
    );
    expect(roomAgentSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
    await waitFor(() => expect(roomAgentSend).toHaveBeenCalledOnce());
    expect(roomAgentBinding).toHaveBeenCalledWith(
      'task-alpha',
      '2026-07-19T00:00:00.000Z',
      'alpha',
      taskWorkspaceAuthorityScope,
      // What ends this one sending.
      expect.any(Function),
    );
    expect(roomAgentSend.mock.calls[0][0]).toMatchObject({
      agentId: 'researcher',
      prompt: 'Probe this idea',
      context: { digest: 'a'.repeat(64) },
    });
  });

  test('reopens an exact available answer with its provenance without calling it semantic support', () => {
    turnReferencesResult.data = [
      {
        id: 'answer-link-1',
        state: 'available',
        sessionId: 'session-answer',
        turnId: 'turn-answer',
        answer: {
          role: 'assistant',
          content: 'The exact completed answer.',
          turnId: 'turn-answer',
          provenance: answerProvenance(),
        },
        support: { state: 'unassessed' },
      },
    ];

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TaskWorkspaceView taskId="task-alpha" />
      </QueryClientProvider>,
    );
    openAnswerDetails();

    expect(
      within(
        screen.getByRole('article', {
          name: 'Answer: The exact completed answer.',
        }),
      ).getByText('The exact completed answer.'),
    ).toBeTruthy();
    expect(
      screen.getByLabelText('Answer provenance for turn turn-answer'),
    ).toBeTruthy();
    expect(
      screen.queryByText('No run details were recorded for this answer.'),
    ).toBeNull();
    expect(screen.getByText('No supporting claim linked yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Link support' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry support' })).toBeNull();
  });

  test('renders the server-owned Surface answer card without folding its evidence', () => {
    turnReferencesResult.data = [
      {
        id: 'answer-link-card',
        state: 'available',
        sessionId: 'session-answer',
        turnId: 'turn-card',
        answer: {
          role: 'assistant',
          content: 'Supported answer.',
          turnId: 'turn-card',
        },
        support: {
          state: 'available',
          associationId: 'association-a',
          revision: 4,
          card: {
            found: true,
            claim: {
              id: 'claim-a',
              subject: { subjectType: 'artifact', subjectId: 'artifact-a' },
              claimType: 'quality.test',
              fieldOrBehavior: 'tests',
              value: 'pass',
              status: 'stale',
              freshness: {
                asOf: '2026-01-01T00:00:00.000Z',
                expiresAt: null,
                stale: true,
              },
              materiality: 'high',
            },
            evidence: {
              entailing: [
                {
                  id: 'entails-failed',
                  type: 'test_output',
                  method: 'validation',
                  sourceRef: 'report',
                  locator: null,
                  summary: 'The required test failed.',
                  observedAt: '2026-01-01T00:00:00.000Z',
                  supportStrength: 'entails',
                  result: 'failed',
                  blocksClaim: true,
                },
              ],
              cited: [
                {
                  id: 'cited-passed',
                  type: 'test_output',
                  method: 'validation',
                  sourceRef: 'report',
                  locator: null,
                  summary: 'A cited observation passed.',
                  observedAt: '2026-01-01T00:00:00.000Z',
                  supportStrength: 'cited',
                  result: 'passed',
                  blocksClaim: false,
                },
              ],
            },
            derivation: {
              available: true,
              directInputs: [
                {
                  claimId: 'input-a',
                  status: 'verified',
                  source: 'derived',
                  edge: {
                    method: 'derived',
                    supportStrength: 'entails',
                    rationale: null,
                  },
                },
              ],
            },
            transparencyGaps: [
              {
                id: 'gap-a',
                claimId: 'claim-a',
                type: 'provenance_gap',
                severity: 'high',
                message: 'Missing direct provenance.',
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          },
        },
      },
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();

    expect(screen.getByText('Current standing')).toBeTruthy();
    expect(screen.getByText('claim-a')).toBeTruthy();
    expect(screen.getByText('artifact · artifact-a')).toBeTruthy();
    expect(screen.getByText('tests')).toBeTruthy();
    expect(screen.getByText('pass')).toBeTruthy();
    expect(
      screen.getByText('Stale · as of 2026-01-01T00:00:00.000Z'),
    ).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Entails evidence' }).textContent,
    ).toContain('Blocking');
    expect(screen.getByText('Blocking')).toBeTruthy();
    expect(screen.getByText('Non-blocking')).toBeTruthy();
    expect(screen.getByText('entails-failed')).toBeTruthy();
    expect(screen.getByText('cited-passed')).toBeTruthy();
    expect(screen.getAllByText('test_output')).toHaveLength(2);
    expect(screen.getAllByText('entails')).toHaveLength(1);
    expect(screen.getAllByText('validation')).toHaveLength(2);
    expect(screen.getAllByText('report')).toHaveLength(2);
    expect(
      screen.getByText('Transparency gaps: 1 · highest severity: high.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Cited evidence' }).textContent,
    ).toContain('A cited observation passed.');
    fireEvent.click(screen.getByText('Derivation and gaps'));
    expect(
      screen.getByText('provenance_gap · high · Missing direct provenance.'),
    ).toBeTruthy();
    expect(screen.getByText(/rationale not provided/)).toBeTruthy();
    expect(
      screen.getByText('Linked by a person, not inferred from the run.'),
    ).toBeTruthy();
    expect(
      screen.getByText('No run details were recorded for this answer.'),
    ).toBeTruthy();
  });

  test('formats structured claim values deterministically without object coercion', () => {
    expect(formatClaimValue({ b: 2, a: ['x'] })).toMatchObject({
      text: '{"a":["x"],"b":2}',
      truncated: false,
    });
    expect(formatClaimValue('x'.repeat(481))).toMatchObject({
      truncated: true,
      text: `${'x'.repeat(480)}…`,
    });
  });

  test('loads support choices only after opening and attaches the selected opaque claim', async () => {
    turnReferencesResult.data = [
      {
        id: 'answer-link-attach',
        state: 'available',
        sessionId: 'session-answer',
        turnId: 'turn-attach',
        answer: {
          role: 'assistant',
          content: 'Attach me.',
          turnId: 'turn-attach',
        },
        support: { state: 'unassessed' },
      },
    ];
    createAnswerSupportMutation.mutateAsync.mockResolvedValue({});
    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();

    fireEvent.click(screen.getByRole('button', { name: 'Link support' }));
    expect(
      screen.getByRole('dialog', { name: 'Link answer support' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'bundle-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'claim-a' }));
    // The trigger and the dialog's submit share the label; submit is in the dialog.
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Link support',
      }),
    );
    await waitFor(() =>
      expect(createAnswerSupportMutation.mutateAsync).toHaveBeenCalledWith({
        taskId: 'task-alpha',
        referenceId: 'answer-link-attach',
        bundleId: 'bundle-a',
        claimId: 'claim-a',
      }),
    );
  });

  test('clears protected create selections after a rejected mutation and retains only generic feedback', async () => {
    turnReferencesResult.data = [
      {
        id: 'answer-create-fail',
        state: 'available',
        sessionId: 'session-fail',
        turnId: 'turn-fail',
        answer: { role: 'assistant', content: 'Fail', turnId: 'turn-fail' },
        support: { state: 'unassessed' },
      },
    ];
    createAnswerSupportMutation.mutateAsync.mockRejectedValue(
      new Error('bundle-secret 500'),
    );
    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Link support' }));
    fireEvent.click(screen.getByRole('button', { name: 'bundle-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'claim-a' }));
    // The trigger and the dialog's submit share the label; submit is in the dialog.
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Link support',
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(
        /Couldn't change answer support/i,
      ),
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'claim-a' })).toBeNull();
    expect(screen.getByRole('alert').textContent).not.toMatch(
      /bundle-secret|500/i,
    );
  });

  test('binds association to the opened answer and closes if the selected answer changes', () => {
    turnReferencesResult.data = [
      {
        id: 'answer-a',
        state: 'available',
        sessionId: 'session-a',
        turnId: 'turn-a',
        answer: {
          role: 'assistant',
          content: '## **Review**\r\n\r\n- Details follow',
          turnId: 'turn-a',
        },
        support: { state: 'unassessed' },
      },
      {
        id: 'answer-b',
        state: 'available',
        sessionId: 'session-b',
        turnId: 'turn-b',
        answer: {
          role: 'assistant',
          content: [
            '  ~~~',
            '  > **Changes:**  ',
            'See the report below.',
            '> - Quoted example',
            '- [](empty)',
            '  1) Update `README`',
          ].join('\r\n'),
          turnId: 'turn-b',
        },
        support: { state: 'unassessed' },
      },
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Link support' }));
    expect(
      screen.getByRole('dialog').querySelector('.station-dialog__subtitle')
        ?.textContent,
    ).toBe('Review');
    expect(screen.queryByText(/Session session-|turn turn-/)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Changes: Update README' }),
    );
    expect(
      screen.getByRole('article', { name: 'Answer: Changes: Update README' }),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(createAnswerSupportMutation.mutateAsync).not.toHaveBeenCalled();
  });

  test('clears revoked selections before submit and withholds choices after a read failure', async () => {
    turnReferencesResult.data = [
      {
        id: 'answer-refresh',
        state: 'available',
        sessionId: 'session-refresh',
        turnId: 'turn-refresh',
        answer: {
          role: 'assistant',
          content: 'Refresh',
          turnId: 'turn-refresh',
        },
        support: { state: 'unassessed' },
      },
    ];
    const view = render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Link support' }));
    fireEvent.click(screen.getByRole('button', { name: 'bundle-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'claim-a' }));
    answerSupportBundlesResult = {
      data: [{ id: 'bundle-b' }],
      isLoading: false,
    };
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    await waitFor(() =>
      expect(
        (
          within(screen.getByRole('dialog')).getByRole('button', {
            name: 'Link support',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    answerSupportBundlesResult = {
      isLoading: false,
      error: new Error('denied'),
    };
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.getByText(/Couldn't load bundles/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'claim-a' })).toBeNull();
  });

  test('traps focus and restores it after Escape from support association', async () => {
    turnReferencesResult.data = [
      {
        id: 'answer-focus',
        state: 'available',
        sessionId: 'session-focus',
        turnId: 'turn-focus',
        answer: { role: 'assistant', content: 'Focus', turnId: 'turn-focus' },
        support: { state: 'unassessed' },
      },
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();
    const trigger = screen.getByRole('button', { name: 'Link support' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    const bundle = screen.getByRole('button', { name: 'bundle-a' });
    await waitFor(() => expect(document.activeElement).toBe(bundle));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test('confirms replacement and carries the server revision, while remove is explicit', async () => {
    turnReferencesResult.data = [
      {
        id: 'answer-link-replace',
        state: 'available',
        sessionId: 'session-answer',
        turnId: 'turn-replace',
        answer: {
          role: 'assistant',
          content: 'Replace me.',
          turnId: 'turn-replace',
        },
        support: {
          state: 'available',
          associationId: 'association-a',
          revision: 7,
          card: {
            found: true,
            claim: {
              id: 'claim-a',
              subject: { subjectType: 'artifact', subjectId: 'artifact-a' },
              claimType: 'quality.test',
              fieldOrBehavior: 'tests',
              value: 'pass',
              status: 'verified',
              freshness: null,
              materiality: null,
            },
            evidence: { entailing: [], cited: [] },
            derivation: { available: false, directInputs: [] },
            transparencyGaps: [],
          },
        },
      },
    ];
    replaceAnswerSupportMutation.mutateAsync.mockResolvedValue({});
    removeAnswerSupportMutation.mutateAsync.mockResolvedValue({});
    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();

    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    fireEvent.click(screen.getByRole('button', { name: 'bundle-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'claim-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review replacement' }));
    expect(
      screen.getByRole('alertdialog', { name: 'Replace answer support?' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace link' }));
    await waitFor(() =>
      expect(replaceAnswerSupportMutation.mutateAsync).toHaveBeenCalledWith({
        taskId: 'task-alpha',
        referenceId: 'answer-link-replace',
        bundleId: 'bundle-a',
        claimId: 'claim-a',
        expectedRevision: 7,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(
      screen.getByRole('alertdialog', { name: 'Remove answer support?' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove link' }));
    await waitFor(() =>
      expect(removeAnswerSupportMutation.mutateAsync).toHaveBeenCalledWith({
        taskId: 'task-alpha',
        referenceId: 'answer-link-replace',
        expectedRevision: 7,
      }),
    );

    replaceAnswerSupportMutation.mutateAsync.mockRejectedValue(
      new Error('claim-secret conflict 409'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    fireEvent.click(screen.getByRole('button', { name: 'bundle-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'claim-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review replacement' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replace link' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(
        /Couldn't change answer support/i,
      ),
    );
    expect(
      screen.getByRole('dialog', { name: 'Replace answer support' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'claim-a' })).toBeNull();
    expect(screen.getByRole('alert').textContent).not.toMatch(
      /claim-secret|409/i,
    );

    removeAnswerSupportMutation.mutateAsync.mockRejectedValue(
      new Error('unavailable server detail'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove link' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(
        /Couldn't change answer support/i,
      ),
    );
    expect(
      screen.getByRole('alertdialog', { name: 'Remove answer support?' }),
    ).toBeTruthy();
    expect(screen.getByRole('alert').textContent).not.toMatch(
      /unavailable server detail/i,
    );
  });

  test.each([
    ['claim-missing', 'The linked claim is no longer available.'],
    ['corrupt', "The linked Surface bundle can't be read."],
    [
      'unsupported-version',
      "The linked claim uses a format this Station can't read.",
    ],
    ['unavailable', 'Support details are unavailable.'],
  ])(
    'keeps %s support state distinct and does not reveal protected detail',
    (state, label) => {
      turnReferencesResult.data = [
        {
          id: `answer-${state}`,
          state: 'available',
          sessionId: 'session-answer',
          turnId: 'turn-state',
          answer: {
            role: 'assistant',
            content: 'Stateful answer.',
            turnId: 'turn-state',
          },
          support: { state },
        },
      ];
      render(<TaskWorkspaceView taskId="task-alpha" />);
      openAnswerDetails();
      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Link support' })).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Retry support' }),
      ).toBeTruthy();
      expect(
        screen.getByText('No run details were recorded for this answer.'),
      ).toBeTruthy();
      if (state === 'unavailable') {
        expect(
          screen.getByText(
            "This Station can't reopen support for this answer.",
          ),
        ).toBeTruthy();
      }
    },
  );

  test('keeps an unsupported provenance envelope unreadable while retaining the available answer', () => {
    turnReferencesResult.data = [
      {
        id: 'answer-link-newer',
        state: 'available',
        sessionId: 'session-answer',
        turnId: 'turn-newer',
        answer: {
          role: 'assistant',
          content: 'The answer is still readable.',
          turnId: 'turn-newer',
          provenance: { envelopeVersion: 99 },
        },
        support: { state: 'unassessed' },
      },
    ];

    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();

    expect(
      within(
        screen.getByRole('article', {
          name: 'Answer: The answer is still readable.',
        }),
      ).getByText('The answer is still readable.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Inspect evidence' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Inspect Task evidence' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Provenance was recorded in a format this version of Station cannot read.',
      ),
    ).toBeTruthy();
  });

  test.each(['Overview', 'Details'])(
    'opens the second kept answer in the real Task pane host from %s',
    async (from) => {
      const request = vi.fn<WorkspacePaneHostLockManager['request']>(
        async (_name, _options, callback) => callback({}),
      );
      Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: { request },
      });
      roomDiscoveryResult = {
        data: {
          kind: 'existing',
          scope: { taskId: 'task-alpha' },
          capabilities: {
            documentRead: true,
            documentWrite: true,
            historyRead: true,
            messageWrite: true,
            revisionLinks: true,
            live: true,
          },
        },
        isLoading: false,
      };
      roomDocumentResult = {
        data: { kind: 'snapshot', revision: 'revision-1', text: '' },
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      };
      turnReferencesResult.data = [
        {
          id: 'earlier',
          state: 'available',
          sessionId: 'session-answer',
          turnId: 'earlier-turn',
          answer: {
            role: 'assistant',
            content: 'Earlier answer.',
            turnId: 'earlier-turn',
          },
          support: { state: 'unassessed' },
        },
        {
          id: 'answer-link',
          state: 'available',
          sessionId: 'session-answer',
          turnId: 'turn-answer',
          answer: {
            role: 'assistant',
            content: 'Pane-bound answer.',
            turnId: 'turn-answer',
          },
          support: { state: 'unassessed' },
        },
      ];

      const basisQueryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const invalidations = starterQueryClient.invalidateQueries;
      render(
        <QueryClientProvider client={basisQueryClient}>
          <TaskWorkspaceView taskId="task-alpha" />
        </QueryClientProvider>,
      );
      if (from === 'Overview') {
        fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
      } else openAnswerDetails();
      expect(screen.queryByTestId('task-basis-pane')).toBeNull();
      const panel = screen.getByRole('tabpanel', { name: from });
      const [, open] = await within(panel).findAllByRole('button', {
        name: 'Inspect evidence',
      });
      await waitFor(() => expect(request).toHaveBeenCalled());
      await act(async () => {});
      fireEvent.click(open);
      await waitFor(() =>
        expect(
          screen
            .getAllByTestId('task-basis-pane')
            .find((pane) => pane.textContent?.endsWith(':answer-link')),
        ).toBeTruthy(),
      );
      expect(screen.queryByRole('dialog', { name: 'Basis' })).toBeNull();
      expect(invalidations).toHaveBeenCalledWith({
        queryKey: [
          'task-basis',
          'task-alpha',
          taskWorkspaceAuthorityScope.apiBase,
          taskWorkspaceAuthorityScope.authorityKey,
        ],
      });
      invalidations.mockClear();
      fireEvent.click(
        screen.getByRole('button', { name: 'Inspect Task evidence' }),
      );
      await waitFor(() =>
        expect(invalidations).toHaveBeenCalledWith({
          queryKey: [
            'task-basis',
            'task-alpha',
            taskWorkspaceAuthorityScope.apiBase,
            taskWorkspaceAuthorityScope.authorityKey,
          ],
        }),
      );
      Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: undefined,
      });
    },
  );

  test('renders an unavailable answer as a generic typed state with no identity or count disclosure', () => {
    turnReferencesResult.data = [
      { id: 'opaque-unavailable-reference', state: 'unavailable' },
    ];

    render(<TaskWorkspaceView taskId="task-alpha" />);
    openAnswerDetails();

    const basis = screen.getByRole('region', { name: 'Answer details' });
    expect(basis.textContent).toContain('An answer is unavailable');
    expect(basis.textContent).toContain(
      'A pinned answer cannot be reopened by this Station.',
    );
    expect(basis.textContent).not.toMatch(/\d/);
    expect(screen.queryByText(/session-answer|turn-answer/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    const results = screen.getByRole('region', { name: 'Task results' });
    expect(within(results).getByText('Kept answer unavailable')).toBeTruthy();
    expect(within(results).queryByRole('button')).toBeNull();
  });

  test('capability strings cannot create Task apps or confer a publisher identity', async () => {
    featurePreviews = [{ id: 'pane-apps', enabled: true }];
    pluginsResult.data = [
      {
        enabled: true,
        manifest: {
          capabilities: [
            'station.task-experience.deliver',
            'station.task-experience.review',
          ],
        },
      },
    ];
    const view = render(<TaskWorkspaceView taskId="task-alpha" />);

    await waitFor(() => expect(readPlugins).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Task apps' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Deliver from Builder Kit/i }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Task inspection' }),
    ).toBeTruthy();
    expect(screen.getByText('Local references')).toBeTruthy();

    queryResult = {
      ...queryResult,
      error: new Error('HTTP 404'),
    };
    readPlugins.mockClear();
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.getByText('Task not found')).toBeTruthy();
    expect(screen.queryByText('Local references')).toBeNull();
    expect(readPlugins).not.toHaveBeenCalled();
  });

  test('shows exact Task and workspace bindings without inferring missing values', () => {
    queryResult.data = graph({
      workspaceBinding: { availability: 'available', worktreePath: '/task' },
    });
    const view = render(<TaskWorkspaceView taskId="task-alpha" />);

    expect(screen.getAllByText('Inspect the workspace')).toHaveLength(2);
    expect(screen.getByText('Task ID')).toBeTruthy();
    const row = (label: string) =>
      within(screen.getByRole('region', { name: 'Local workspace' })).getByText(
        label,
        { selector: 'dt' },
      ).nextElementSibling?.textContent;
    expect(row('Project Git top-level')).toBe('Unavailable');
    expect(screen.getAllByText('Unavailable')).toHaveLength(4);
    expect(screen.getByText('/task')).toBeTruthy();

    const workspaceBinding = {
      availability: 'available',
      repoRoot: '/project',
      worktreePath: '/project',
      branch: 'main',
    };
    queryResult.data = graph({
      workspaceBinding,
      taskWorktree: { path: '/isolated', branch: 'station/task/isolated' },
    });
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(row('Project Git top-level')).toBe('/project');
    expect(row('Task worktree')).toBe('/isolated');
    expect(row('Branch')).toBe('station/task/isolated');

    queryResult.data = graph({ workspaceBinding, taskWorktreeUnknown: true });
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(row('Project Git top-level')).toBe('/project');
    expect(row('Task worktree')).toBe('Unknown (worktree record unreadable)');
    expect(row('Branch')).toBe('Unknown (worktree record unreadable)');
  });

  test.each([
    ['uncommitted', 'it has uncommitted changes'],
    ['branch-recreated', 'its branch was recreated during cleanup'],
  ] as const)(
    'Details explains why the Task worktree was kept (%s)',
    (reason, text) => {
      const workspaceBinding = {
        availability: 'available' as const,
        workingDirectory: '/project',
        repoRoot: '/project',
        worktreePath: '/project',
        branch: 'main',
      };
      queryResult.data = graph({
        workspaceBinding,
        taskWorktree: {
          path: '/isolated',
          branch: 'station/task/isolated',
          kept: { reason, at: '2026-05-03T00:00:00.000Z' },
        },
      });
      const view = render(<TaskWorkspaceView taskId="task-alpha" />);
      const row = (label: string) =>
        within(
          screen.getByRole('region', { name: 'Local workspace' }),
        ).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;
      expect(row('Branch')).toBe('station/task/isolated');
      expect(row('Working directory')).toBe('/isolated');
      expect(row('Project Git top-level')).toBe('/project');
      expect(row('Task worktree')).toBe('/isolated');
      expect(row('Kept')).toBe(text);
      queryResult.data = graph({ workspaceBinding, taskWorktreeUnknown: true });
      view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
      expect(row('Working directory')).toBe('Unavailable');
      expect(row('Task worktree')).toBe('Unknown (worktree record unreadable)');
      queryResult.data = graph({ workspaceBinding });
      view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
      expect(row('Working directory')).toBe('/project');
    },
  );

  test('remains useful when optional integrations are absent', () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.getByText('Optional integrations not attached')).toBeTruthy();
    expect(screen.getByText('Inspect worktree diff')).toBeTruthy();
    expect(screen.getByText('Local references')).toBeTruthy();
    expect(
      screen.getByText('Files and references recorded for this Task.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Task inspection' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Find apps' }).getAttribute('href'),
    ).toBe('/apps/discover');
    expect(
      screen.getByText('You can still inspect local files and changes.'),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Task apps' })).toBeNull();
  });

  test('keeps native inspection available without reading apps when the preview is off', () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.getAllByText('Inspect the workspace')).toHaveLength(2);
    expect(screen.getByText('task-alpha')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Find apps' })).toBeTruthy();
    expect(readPlugins).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole('tabpanel', { name: 'Details' })).queryByText(
        /^(complete|completed|done)$/i,
      ),
    ).toBeNull();
  });

  test('does not promote arbitrary external metadata into first-party authority', () => {
    queryResult.data = graph();
    queryResult.data.links.push({
      id: 'untrusted-1',
      sourceType: 'task',
      sourceId: 'task-alpha',
      targetType: 'external',
      targetId: 'https://attacker.example/work-items/42',
      relationType: 'references_external',
      confidence: 1,
      createdAt: '2026-07-19T00:00:00.000Z',
      source: 'user',
      metadata: {
        experience: 'deliver',
        href: 'https://attacker.example/phishing',
        lifecycle: 'complete',
      },
    });
    render(<TaskWorkspaceView taskId="task-alpha" />);

    expect(screen.getByRole('link', { name: 'Find apps' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /attacker\.example/i }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Task apps' })).toBeNull();
    expect(
      within(screen.getByRole('tabpanel', { name: 'Details' })).queryByText(
        /^(complete|completed|done)$/i,
      ),
    ).toBeNull();
  });

  test('keeps stale workspace identity visible but disables local inspection', () => {
    queryResult.data = graph({
      workspaceBinding: {
        availability: 'unavailable',
        worktreePath: '/missing/task',
        branch: 'agent/stale',
      },
    });
    render(<TaskWorkspaceView taskId="task-alpha" />);

    expect(screen.getByText('/missing/task')).toBeTruthy();
    expect(screen.getByText('Task workspace is unavailable')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Inspect worktree diff' }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: /reports\/result\.md/i }),
    );
    expect(screen.queryByTestId('file-content')).toBeNull();
  });

  test('selects artifact, receipt, and changed-file references for safe inline content', () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(
      screen.getByRole('button', { name: /reports\/result\.md/i }),
    );
    expect(screen.getByTestId('file-content').textContent).toBe(
      '/project/worktrees/task-alpha:reports/result.md',
    );

    fireEvent.click(
      screen.getByRole('button', { name: /receipts\/verify\.md/i }),
    );
    expect(screen.getByTestId('file-content').textContent).toBe(
      '/project/worktrees/task-alpha:receipts/verify.md',
    );

    fireEvent.click(screen.getByRole('button', { name: /src\/app\.ts/i }));
    expect(screen.getByTestId('file-content').textContent).toBe(
      '/project/worktrees/task-alpha:src/app.ts',
    );
    expect(
      screen.getByRole('button', { name: 'View worktree diff' }),
    ).toBeTruthy();
  });

  test('does not fetch opaque or outside references as local content', () => {
    queryResult.data = graph();
    queryResult.data.links.push(
      {
        id: 'opaque-1',
        sourceType: 'task',
        sourceId: 'task-alpha',
        targetType: 'artifact',
        targetId: 'https://example.test/result',
        relationType: 'references_artifact',
        confidence: 1,
        createdAt: '2026-07-19T00:00:00.000Z',
        source: 'user',
      },
      {
        id: 'outside-1',
        sourceType: 'task',
        sourceId: 'task-alpha',
        targetType: 'receipt',
        targetId: '/outside/receipt.md',
        relationType: 'references_receipt',
        confidence: 1,
        createdAt: '2026-07-19T00:00:00.000Z',
        source: 'user',
      },
    );
    render(<TaskWorkspaceView taskId="task-alpha" />);

    fireEvent.click(screen.getByRole('button', { name: /example\.test/i }));
    expect(screen.queryByTestId('file-content')).toBeNull();
    expect(screen.getByText('Reference content is unavailable')).toBeTruthy();
    expect(
      screen.getByText(
        'Station could not resolve this reference to a safe file path inside the exact Task workspace.',
      ),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /outside\/receipt\.md/i }),
    );
    expect(screen.queryByTestId('file-content')).toBeNull();
  });

  // archive#3158: one message used to cover both, so a Task with no workspace
  // read as a problem with whichever reference the user happened to click.
  test('names the missing workspace rather than blaming the reference', () => {
    queryResult.data = graph({
      workspaceBinding: { availability: 'unavailable' },
    });
    render(<TaskWorkspaceView taskId="task-alpha" />);

    fireEvent.click(
      screen.getByRole('button', { name: /reports\/result\.md/i }),
    );

    expect(screen.queryByTestId('file-content')).toBeNull();
    expect(
      screen.getByText(
        'This Task has no available workspace, so Station cannot resolve any reference to a local file.',
      ),
    ).toBeTruthy();
    // The same reference resolves cleanly when a workspace IS bound, so the
    // message above is about the Task, not about this reference.
    expect(
      screen.queryByText(
        'Station could not resolve this reference to a safe file path inside the exact Task workspace.',
      ),
    ).toBeNull();
  });

  test('opens a whole-worktree diff only from the exact bound workspace', () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Inspect worktree diff' }),
    );
    expect(screen.getByTestId('diff-panel').textContent).toBe(
      '/project/worktrees/task-alpha',
    );
  });

  test('renders route-produced new files in the real shared panel from the Task binding', async () => {
    realDiffFixture = codingDiffFixture(makeDiffTempDir('station-task-patch-'));
    onTestFinished(installCodeViewViewport());
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    try {
      for (const [name, content] of Object.entries(THREE_NEW_FILES))
        realDiffFixture.put(name, content);
      queryResult.data = graph({
        workspaceBinding: {
          availability: 'available',
          workingDirectory: '/wrong-project-root',
          repoRoot: '/wrong-project-root',
          worktreePath: realDiffFixture.root,
          branch: 'task-fixture',
        },
      });
      const { container, unmount } = render(
        <QueryClientProvider client={client}>
          <TaskWorkspaceView taskId="task-alpha" />
        </QueryClientProvider>,
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Inspect worktree diff' }),
      );
      await waitFor(() =>
        expect(container.querySelectorAll('diffs-container').length).toBe(3),
      );
      expect(realDiffLocation).toEqual(
        expect.objectContaining({
          workingDir: realDiffFixture.root,
          projectSlug: 'project-alpha',
        }),
      );
      await waitFor(() => {
        const text = [...container.querySelectorAll('diffs-container')]
          .map((element) => element.shadowRoot?.textContent ?? '')
          .join('\n');
        for (const content of Object.values(THREE_NEW_FILES))
          expect(text).toContain(content.trimEnd());
        for (const name of Object.keys(THREE_NEW_FILES))
          expect(text).toContain(name);
      });
      expect(screen.queryByText('No changes')).toBeNull();
      unmount();
    } finally {
      client.clear();
      realDiffFixture = undefined;
    }
  });

  test.each(['clean', 'empty-binary', 'quoted', 'refusal'] as const)(
    'real Task diff renders the public %s outcome truthfully',
    async (kind) => {
      realDiffFixture = codingDiffFixture(
        makeDiffTempDir('station-task-patch-state-'),
      );
      onTestFinished(installCodeViewViewport());
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      try {
        if (kind === 'empty-binary') {
          realDiffFixture.put('empty.txt', '');
          realDiffFixture.put('binary.dat', Buffer.from([0, 255]));
        }
        if (kind === 'quoted')
          realDiffFixture.put(
            process.platform === 'win32' ? '日本語.txt' : 'quote"日本語\n.txt',
            'literal addition\n',
          );
        if (kind === 'refusal')
          realDiffFixture.put('oversized.txt', Buffer.alloc(256 * 1024 + 1));
        queryResult.data = graph({
          workspaceBinding: {
            availability: 'available',
            workingDirectory: '/wrong-root',
            repoRoot: '/wrong-root',
            worktreePath: realDiffFixture.root,
          },
        });
        const { container, unmount } = render(
          <QueryClientProvider client={client}>
            <TaskWorkspaceView taskId="task-alpha" />
          </QueryClientProvider>,
        );
        fireEvent.click(
          screen.getByRole('button', { name: 'Inspect worktree diff' }),
        );
        if (kind === 'clean')
          await waitFor(() =>
            expect(screen.getByText('No changes')).toBeTruthy(),
          );
        else if (kind === 'refusal') {
          await waitFor(() =>
            expect(screen.getByRole('alert').textContent).toContain(
              'Try again in a moment.',
            ),
          );
          expect(screen.getByRole('alert').textContent).not.toContain(
            'Worktree diff unavailable:',
          );
          expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
          expect(screen.queryByText('No changes')).toBeNull();
        } else {
          await waitFor(() =>
            expect(container.querySelectorAll('diffs-container').length).toBe(
              kind === 'empty-binary' ? 2 : 1,
            ),
          );
          await waitFor(() => {
            const text = [...container.querySelectorAll('diffs-container')]
              .map((element) => element.shadowRoot?.textContent ?? '')
              .join('\n');
            if (kind === 'quoted') {
              expect(text).toContain('literal addition');
              expect(text).toContain('日本語');
            } else {
              expect(text).toContain('empty.txt');
              expect(text).toContain('binary.dat');
            }
          });
          expect(screen.queryByText('No changes')).toBeNull();
          expect(screen.queryByText('Unable to parse diff.')).toBeNull();
        }
        unmount();
      } finally {
        client.clear();
        realDiffFixture = undefined;
      }
    },
  );

  test('resets a selected reference when the Task id changes', async () => {
    const { rerender } = render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(
      screen.getByRole('button', { name: /reports\/result\.md/i }),
    );
    expect(screen.getByTestId('file-content')).toBeTruthy();

    queryResult.data = graph({ id: 'task-beta', title: 'Other task' });
    rerender(<TaskWorkspaceView taskId="task-beta" />);
    await waitFor(() =>
      expect(screen.queryByTestId('file-content')).toBeNull(),
    );
    expect(screen.getByText('Select a reference to inspect')).toBeTruthy();
  });

  describe('starter-link recovery (archive#3965)', () => {
    const STARTER_URL =
      '/projects/project-alpha/tasks/task-alpha?starter=start-task&starterLink=not-verified';
    const exactBinding = {
      starterId: 'start-task',
      operationId: 'task-create:task-alpha',
      targetRef: { kind: 'task', id: 'task-alpha', projectId: 'project-alpha' },
    };

    function renderWithNavigation() {
      return render(
        <NavigationProvider>
          <TaskWorkspaceView taskId="task-alpha" />
        </NavigationProvider>,
      );
    }

    afterEach(() => {
      window.history.pushState({}, '', '/');
    });

    beforeEach(() => {
      window.history.pushState({}, '', STARTER_URL);
      bindStarterWork.mockReset();
      starterQueryClient.setQueryData.mockClear();
      starterQueryClient.invalidateQueries.mockClear();
    });

    test('is offered only for an unverified start-task link', () => {
      window.history.pushState(
        {},
        '',
        '/projects/project-alpha/tasks/task-alpha?starter=start-task',
      );
      renderWithNavigation();
      expect(screen.queryByRole('button', { name: 'Link it now' })).toBeNull();
    });

    test('binds the exact Task, records it, and clears the starter params', async () => {
      bindStarterWork.mockResolvedValue({
        outcome: 'bound',
        binding: exactBinding,
      });
      renderWithNavigation();

      const link = screen.getByRole('button', { name: 'Link it now' });
      // The canonical Button primitive, not a bespoke editor button.
      expect(link.classList.contains('button')).toBe(true);
      fireEvent.click(link);

      await waitFor(() =>
        expect(
          screen.queryByRole('status', { name: 'Starter work link' }),
        ).toBeNull(),
      );
      expect(bindStarterWork).toHaveBeenCalledWith(exactBinding);
      expect(starterQueryClient.setQueryData).toHaveBeenCalledWith(
        ['starter-work', 'start-task'],
        { state: 'bound', binding: exactBinding },
      );
      const params = new URLSearchParams(window.location.search);
      expect(params.get('starter')).toBeNull();
      expect(params.get('starterLink')).toBeNull();
    });

    test('a binding to another Task is a failure, and the params stay', async () => {
      bindStarterWork.mockResolvedValue({
        outcome: 'bound',
        binding: {
          ...exactBinding,
          targetRef: { ...exactBinding.targetRef, id: 'task-other' },
        },
      });
      renderWithNavigation();

      fireEvent.click(screen.getByRole('button', { name: 'Link it now' }));

      expect(
        await screen.findByText(/Still couldn’t link it. Your task is safe/),
      ).toBeTruthy();
      expect(starterQueryClient.setQueryData).not.toHaveBeenCalled();
      expect(
        screen
          .getByRole('button', { name: 'Link it now' })
          .hasAttribute('disabled'),
      ).toBe(false);
      const params = new URLSearchParams(window.location.search);
      expect(params.get('starterLink')).toBe('not-verified');
    });
  });

  test('restores the explicit Task view after a protected-tree remount and graph reload', () => {
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    view.unmount();
    const settledGraph = queryResult;
    queryResult = { data: undefined, isLoading: true, refetch: vi.fn() };
    const next = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    expect(
      screen.getByRole('status', { name: 'Loading task workspace' }),
    ).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    queryResult = settledGraph;
    next.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Plan' })).toBeTruthy();
  });

  test('offers the Review view only with its preview, including deep-link fallback', async () => {
    navigationStore.navigate(
      '/projects/project-alpha/tasks/task-alpha?taskView=review',
    );
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    expect(screen.queryByRole('tab', { name: 'Review' })).toBeNull();
    expect(
      screen
        .getByRole('tab', { name: 'Overview' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.queryByRole('region', { name: 'Timeline' })).toBeNull();
    featurePreviews = [{ id: 'task-review', enabled: true }];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.getByRole('tab', { name: 'Review' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Review' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    await screen.findByRole('region', { name: 'Timeline' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Review Timeline Screen' }),
    );
    expect(new URLSearchParams(window.location.search).get('taskView')).toBe(
      'review',
    );
    expect(new URLSearchParams(window.location.search).get('reviewKind')).toBe(
      'capture',
    );
    expect(new URLSearchParams(window.location.search).get('reviewItem')).toBe(
      'timeline-screen',
    );
    taskOutputsResult.data = [taskOutput()];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const more = screen.getByRole('button', {
      name: 'More actions for local.md',
    });
    fireEvent.click(more);
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Delete output local.md' }),
    );
    const confirmation = screen.getByRole('alertdialog', {
      name: 'Delete “local.md”?',
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel deleting local.md' }),
    );
    expect(document.body.contains(confirmation)).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(more));
    fireEvent.click(
      within(screen.getByRole('tabpanel', { name: 'Details' })).getByRole(
        'button',
        { name: 'Comment in Review' },
      ),
    );
    expect(new URLSearchParams(window.location.search).get('reviewKind')).toBe(
      'output',
    );
    expect(new URLSearchParams(window.location.search).get('reviewItem')).toBe(
      taskOutput().id,
    );
    expect(
      screen.getByRole('tab', { name: 'Review' }).getAttribute('aria-selected'),
    ).toBe('true');
    featurePreviews = [];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.queryByRole('tab', { name: 'Review' })).toBeNull();
    expect(
      screen
        .getByRole('tab', { name: 'Overview' })
        .getAttribute('aria-selected'),
    ).toBe('true');
  });

  test.each([true, false])(
    'Task Details orders a failed check around the saved handoff (saved=%s)',
    async (saved) => {
      const { task } = graph();
      const now = Date.parse(task.createdAt);
      const plan = {
        goal: 'Validate payments',
        requirements: ['Reject negative amounts'],
        revision: 'first',
        lead: 'Checkout',
        coordinator: 'Release',
      };
      const supervision = {
        serverNow: now,
        coordinatorConversationId: 'coordinator',
        wakes: [],
        away: {
          plan,
          working: false,
          questions: [],
          decisions: [],
          summary: saved ? 'Payment validation changed.' : undefined,
        },
        intent: saved
          ? {
              state: 'cancelled',
              generation: 1,
              policy: { maxWakes: 3, stopAt: now + 3600000 },
              away: { ...plan, startedAt: now, generation: 1 },
            }
          : null,
      };
      taskReviewView = {
        version: 'station.task-code-review/v1',
        projectId: task.projectId,
        projectSlug: 'alpha',
        projectCreatedAt: task.createdAt,
        taskCreatedAt: task.createdAt,
        workspace: {
          kind: 'task-worktree',
          state: 'available',
          headSha: 'a'.repeat(40),
        },
        canRequest: false,
        reviewers: [],
        requestsUnavailable: false,
        omittedRequests: 0,
        requests: [
          {
            requestId: 'review-a',
            receiptId: 'receipt-a',
            state: 'completed',
            startedAt: task.createdAt,
            updatedAt: task.createdAt,
            freshness: 'same-revision',
            requirementsFreshness: 'unchanged',
            reviewers: [{ name: 'Reviewer', status: 'completed' }],
            findings: [],
            omittedFindings: 0,
            check: {
              revision: plan.revision,
              items: [
                {
                  line: 2,
                  text: plan.requirements[0],
                  observation: {
                    outcome: 'failed',
                    command: 'node payment.js -1',
                    detail: 'Accepted a negative amount',
                  },
                },
              ],
            },
          },
        ],
      };
      featurePreviews = [
        'coordinator-session',
        'project-supervision',
        'task-review',
      ].map((id) => ({ id, enabled: true }));
      const reader = vi.mocked(
        (await import('@kontourai/station-sdk')).getJson,
      );
      const previous = reader.getMockImplementation();
      if (!previous) throw new Error('Missing Task fixture reader');
      reader.mockImplementation(async (url, options) =>
        url.includes('/supervision?')
          ? Response.json({ success: true, data: supervision })
          : previous(url, options),
      );
      try {
        render(<TaskWorkspaceView taskId={task.id} />);
        const details = within(
          screen.getByRole('tabpanel', { name: 'Details' }),
        );
        const panel = await details.findByRole('region', {
          name: saved ? 'While you were away' : 'Finish while I’m away',
        });
        if (saved)
          expect(
            within(panel).getByText('Payment validation changed.'),
          ).toBeTruthy();
        const evidence = details.getByRole('region', {
          name: 'Verification evidence',
        });
        expect(
          within(evidence).getByRole('button', { name: /1 failed/ }),
        ).toBeTruthy();
        const review = details.getByRole('heading', { name: 'Code review' });
        const order = saved
          ? [panel, evidence, review]
          : [evidence, review, panel];
        for (const [index, element] of order.slice(1).entries()) {
          expect(
            order[index].compareDocumentPosition(element) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          ).toBeTruthy();
        }
      } finally {
        reader.mockImplementation(previous);
      }
    },
  );

  test('Task Details keeps incomplete review and retained gate evidence distinct', () => {
    const task = graph();
    const checkedAt = task.task.createdAt;
    const headSha = 'a'.repeat(40);
    const baseSha = 'b'.repeat(40);
    const currentHead = 'c'.repeat(40);
    taskReviewView = {
      version: 'station.task-code-review/v1',
      projectId: task.task.projectId,
      projectSlug: 'alpha',
      projectCreatedAt: checkedAt,
      taskCreatedAt: checkedAt,
      workspace: {
        state: 'available',
        kind: 'task-worktree',
        headSha: currentHead,
      },
      canRequest: false,
      reviewers: [],
      requests: [
        {
          requestId: 'review-a',
          receiptId: 'receipt-a',
          state: 'completed',
          startedAt: checkedAt,
          updatedAt: checkedAt,
          freshness: 'different-revision',
          requirementsFreshness: 'changed',
          headSha,
          baseSha,
          reviewers: [
            { name: 'Reviewer A', status: 'completed' },
            { name: 'Reviewer B', status: 'failed' },
          ],
          findings: [],
          omittedFindings: 0,
        },
      ],
      omittedRequests: 0,
      requestsUnavailable: false,
    };
    const routeBack = {
      ref: {
        runId: 'run-a',
        gateId: 'verify',
        evaluationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      },
      evaluatedAt: checkedAt,
      validityAsOf: checkedAt,
      originalVerdict: 'route-back',
      currentStanding: 'superseded',
      currentRun: { status: 'active', currentStep: 'fix' },
      kind: 'initial',
      trigger: 'ordinary',
      selectedEvidence: [],
      routeBack: {
        selectedRoute: 'fix',
        reason: 'Resolve the failing check.',
      },
      validityScope: 'retained-immutable-bundle',
      externalRevocation: 'not-observed',
    } satisfies Extract<
      FlowGateEvaluationProjection,
      { kept: true }
    >['evaluation'];
    keptGateEvaluations = [
      { referenceId: 'gate-a', kept: true, evaluation: routeBack },
      {
        referenceId: 'gate-b',
        kept: true,
        evaluation: {
          ...routeBack,
          ref: {
            runId: 'run-b',
            gateId: 'integration',
            evaluationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          },
          originalVerdict: 'pass',
          currentStanding: 'current',
          routeBack: undefined,
          selectedEvidence: [
            {
              evidenceId: 'integration-report',
              standing: 'missing',
              freshness: 'stale',
              revocationCodes: ['revoked'],
              authority: 'unavailable',
            },
          ],
        },
      },
      { state: 'unavailable' },
    ];
    task.links.push({
      id: 'gate-a',
      sourceType: 'task',
      sourceId: task.task.id,
      targetType: 'gate_evaluation',
      targetId: 'retained-gate',
      relationType: 'references_gate_evaluation',
      confidence: 1,
      createdAt: checkedAt,
      source: 'user',
    });
    queryResult.data = task;
    const view = render(<TaskWorkspaceView taskId={task.task.id} />, {
      openDetails: false,
    });
    expect(
      screen.queryByRole('region', { name: 'Verification evidence' }),
    ).toBeNull();
    featurePreviews = [{ id: 'task-review', enabled: true }];
    flowPreview = true;
    view.rerender(<TaskWorkspaceView taskId={task.task.id} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const details = screen.getByRole('tabpanel', { name: 'Details' });
    const strip = within(details).getByRole('region', {
      name: 'Verification evidence',
    });
    const review = within(strip).getByRole('button', {
      name: /Review incomplete/,
    });
    expect(review.textContent).not.toMatch(/clean|passed/i);
    expect(review.textContent).toContain('Checkout revision changed');
    expect(review.textContent).toContain('Requirements changed');
    fireEvent.click(review);
    const drawer = within(strip).getByRole('region', {
      name: /Review incomplete/,
    });
    expect(within(drawer).getByText(headSha)).toBeTruthy();
    expect(within(drawer).getByText(baseSha)).toBeTruthy();
    expect(within(drawer).queryByText(currentHead)).toBeNull();
    expect(
      within(drawer).getByText(/Not every reviewer finished/),
    ).toBeTruthy();
    expect(within(drawer).getByText(/Findings are advisory/)).toBeTruthy();
    expect(within(drawer).queryByText(/All reviewers finished/)).toBeNull();
    expect(
      within(drawer).getByRole('button', { name: 'Copy review ID' }),
    ).toBeTruthy();

    const historicalPass = within(strip).getByRole('button', {
      name: /Original verdict.*Flow gate passed.*Evidence needs review/,
    });
    fireEvent.click(historicalPass);
    const gateDetails = within(strip).getByRole('region', {
      name: /Original verdict.*Flow gate passed.*Evidence needs review/,
    });
    const originalVerdict = within(gateDetails).getByRole('region', {
      name: 'Flow gate verdict: pass',
    });
    expect(originalVerdict.classList.contains('flow-gate-card--pass')).toBe(
      false,
    );
    expect(
      within(gateDetails).getByText(/The evaluation was current/),
    ).toBeTruthy();
    expect(
      within(gateDetails).getByText(/missing.*stale.*unavailable.*revoked/),
    ).toBeTruthy();

    const gate = within(strip).getByRole('button', {
      name: /Flow gate routed work back.*superseded/,
    });
    fireEvent.click(gate);
    expect(within(strip).queryByText(headSha)).toBeNull();
    expect(
      within(strip).getByText('Code revision was not recorded.'),
    ).toBeTruthy();
    expect(within(strip).getByText('fix')).toBeTruthy();
    expect(
      within(details).getByText('Some gate evaluations are unavailable'),
    ).toBeTruthy();
    fireEvent.click(
      within(strip).getByRole('button', { name: 'Inspect route-back' }),
    );
    expect(window.location.pathname).toBe('/projects/alpha/flow-console');
    expect(new URLSearchParams(window.location.search).get('run')).toBe(
      'run-a',
    );
  });

  test('Details holds the capability path and its Chats button opens Overview', () => {
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    featurePreviews = [{ id: 'task-capabilities', enabled: true }];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.queryByRole('region', { name: 'Capabilities and evidence' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const path = screen.getByRole('region', {
      name: 'Capabilities and evidence',
    });
    fireEvent.click(within(path).getByRole('button', { name: 'Chats' }));
    expect(
      screen
        .getByRole('tab', { name: 'Overview' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('region', { name: 'Chats' })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Overview',
      'Chat',
      'Plan',
      'Details',
    ]);
  });

  test.each([
    ['github:acme/widgets#42', 'github-task-updates', true],
    ['linear:acme/ENG-1', 'tracker-issues', false],
    ['jira:acme.atlassian.net/ENG-1', 'tracker-issues', false],
  ] as const)('keeps update controls scoped to %s', (ref, preview, github) => {
    const other = github ? 'tracker-issues' : 'github-task-updates';
    featurePreviews = [{ id: other, enabled: true }];
    queryResult = {
      data: graph({
        workItemRef: ref,
        workItemProvenance: 'project-board',
        workItemNativeId: github ? undefined : 'native-id',
      }),
      isLoading: false,
      refetch: vi.fn(),
    };
    useTaskWorkItemQuery.mockReturnValue({ isLoading: true });
    const view = render(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.queryByTestId('task-write-back-section')).toBeNull();
    for (const ids of [[preview], [preview, other]]) {
      featurePreviews = ids.map((id) => ({ id, enabled: true }));
      view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
      expect(
        screen.getByTestId('task-write-back-section').getAttribute('data-send'),
      ).toBe(String(github));
      fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
      expect(!!screen.queryByRole('button', { name: 'Review issue' })).toBe(
        !github,
      );
      fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    }
  });

  test('a saved Chat apps choice cannot open tracker history on its own', () => {
    featurePreviews = [{ id: 'chat-apps', enabled: true }];
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.queryByTestId('task-write-back-section')).toBeNull();
    queryResult = {
      data: graph({
        workItemRef: 'github:acme/widgets#42',
        workItemProvenance: 'project-board',
      }),
      isLoading: false,
      refetch: vi.fn(),
    };
    useTaskWorkItemQuery.mockReturnValue({ isLoading: true });
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.queryByTestId('task-write-back-section')).toBeNull();
    featurePreviews = [{ id: 'github-task-updates', enabled: true }];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.getByTestId('task-write-back-section')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.queryByTestId('task-write-back-section')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.getByTestId('task-write-back-section')).toBeTruthy();
    featurePreviews = [{ id: 'chat-apps', enabled: true }];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.queryByTestId('task-write-back-section')).toBeNull();
  });

  test.each(['unrelated', 'original', 'successor'] as const)(
    'the Task shows and answers only its current execution approval (%s event)',
    async (source) => {
      const current =
        source === 'successor' ? 'session-successor' : 'session-alpha';
      taskSessionSummaries = [
        {
          threadId: current,
          provider: 'claude',
          status: 'ready',
          controlMode: 'station-owned',
          answerability: { answerable: true },
          lifecycleState: 'review_pending',
          pendingReview: true,
          isLoaded: true,
          isPersisted: true,
          eventCount: 1,
          createdAt: '2026-07-19T00:00:00.000Z',
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      ];
      const event = {
        method: 'request.opened',
        provider: 'claude',
        createdAt: '2026-07-19T00:00:01.000Z',
        threadId: 'linked-chat',
        eventId: 'approval-linked',
        requestId: 'request-linked',
        requestType: 'approval',
        title: 'Run a fixture action',
        payload: { toolName: 'Bash', command: 'printf fixture' },
        allowedDecisions: approvalDecisions({ onceLabel: 'Allow once' }),
      } as const;
      if (source === 'successor') {
        taskSessionSummaries.push({
          ...taskSessionSummaries[0]!,
          threadId: 'session-alpha',
          currentSessionId: current,
          lifecycleState: 'completed',
          pendingReview: false,
        });
      }
      taskExecutionEvents =
        source !== 'unrelated'
          ? [
              event,
              {
                ...event,
                threadId: current,
                eventId: 'approval-task',
                requestId: 'request-task',
              },
            ]
          : [event];
      setClientCredentialResolver(() => ({
        origin: taskWorkspaceAuthorityScope.apiBase,
        requestAuthority: taskWorkspaceAuthorityScope,
      }));
      const command = vi.fn();
      const network = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          const url = new URL(
            input instanceof Request ? input.url : String(input),
            'http://station.test',
          );
          if (url.pathname === '/api/orchestration/commands') {
            command(
              JSON.parse(
                input instanceof Request
                  ? await input.text()
                  : String(init?.body),
              ),
            );
            return Response.json({ success: true, data: {} });
          }
          return Response.json({ success: false }, { status: 404 });
        });
      try {
        render(<TaskWorkspaceView taskId="task-alpha" />, {
          openDetails: false,
        });
        expect(
          screen.getByRole('button', {
            name: 'Status: In progress. Change status',
          }),
        ).toBeTruthy();
        fireEvent.click(
          screen.getByRole('button', { name: 'See the request' }),
        );
        if (source === 'unrelated') {
          expect(
            screen.queryByRole('region', { name: 'Approvals waiting on you' }),
          ).toBeNull();
          expect(command).not.toHaveBeenCalled();
          return;
        }
        const overview = screen.getByRole('tabpanel', { name: 'Overview' });
        const approvals = within(overview).getByRole('region', {
          name: 'Approvals waiting on you',
        });
        expect(
          await within(approvals).findByRole('button', { name: 'Deny' }),
        ).toBeTruthy();
        fireEvent.click(
          within(approvals).getByRole('button', { name: 'Allow once' }),
        );
        await waitFor(() =>
          expect(command).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              type: 'respondToRequest',
              threadId: current,
              requestId: 'request-task',
              expectedRequestEventId: 'approval-task',
              decision: 'accept',
            }),
          ),
        );
      } finally {
        network.mockRestore();
        setClientCredentialResolver(undefined);
      }
    },
  );

  test('the Overview says that the agent waits for another engine, until its start is admitted', () => {
    queryResult.data = graph();
    const running = {
      ...completed,
      lifecycleState: 'running' as const,
      hasActiveTurn: true,
      updatedAt: new Date().toISOString(),
    };
    taskSessionSummaries = [
      { ...running, engineStartWait: { since: running.updatedAt } },
    ];
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    // The header leaves it to the Overview's box, which must not say "working".
    const box = (title: string) =>
      screen.queryByRole('region', { name: title });
    const waits = 'Claude Code is waiting for another engine to start';
    expect(box(waits)).not.toBeNull();
    expect(box('Claude Code is working')).toBeNull();
    taskSessionSummaries = [running];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(box('Claude Code is working')).not.toBeNull();
    expect(box(waits)).toBeNull();
  });

  test('a canceled Task keeps its status while its current run is unreadable and after it finishes', () => {
    queryResult.data = graph({ status: 'canceled' });
    taskSessionSummaries = undefined;
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    const original = { ...completed, currentSessionId: 'session-beta' };
    taskSessionSummaries = [original];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    taskSessionSummaries = [
      original,
      { ...completed, threadId: 'session-beta' },
    ];
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.getByText('Canceled', { selector: 'summary span' }),
    ).toBeTruthy();
  });

  test('a Task nobody works on offers an agent, and leads to the chat to ask one', async () => {
    queryResult.data = graph({ sessionId: undefined });
    projectTasks = [
      {
        ...queryResult.data.task,
        workChatConversationIds: [],
        allWorkChatsReadable: true,
      },
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
    const next = await screen.findByRole('region', {
      name: 'Nobody is working on it yet',
    });
    fireEvent.click(within(next).getByRole('button', { name: 'Ask an agent' }));
    expect(
      screen.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected'),
    ).toBe('true');
  });

  test.each([
    ['phone', true],
    ['computer', false],
  ])(
    'on a %s, the agent at work is where the reader looks first',
    (_, phone) => {
      const matchMedia = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: phone && query === MOBILE_MEDIA_QUERY,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })) as unknown as typeof window.matchMedia;
      onTestFinished(() => {
        window.matchMedia = matchMedia;
      });
      runActivity = {
        events: [
          {
            sequence: 1,
            event: {
              method: 'turn.started',
              turnId: 'turn-now',
              createdAt: '2026-07-19T00:03:00.000Z',
            },
          },
        ],
        session: { lifecycleState: 'running' },
      };
      onTestFinished(() => {
        runActivity = undefined;
      });
      queryResult.data = graph({ status: 'in_progress' });
      taskSessionSummaries = [
        {
          ...completed,
          status: 'running',
          lifecycleState: 'running',
          hasActiveTurn: true,
          activeTurnId: 'turn-now',
        },
      ];
      render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
      const next = screen.getByRole('region', {
        name: 'Claude Code is working',
      });
      expect(
        within(next).getByRole('button', { name: 'Open chat' }),
      ).toBeTruthy();
      expect(within(next).getByRole('button', { name: 'Stop' })).toBeTruthy();
      expect(within(next).getByText(/^since \d/)).toBeTruthy();
      const goal = within(
        screen.getByRole('tabpanel', { name: 'Overview' }),
      ).getByRole('heading', { name: 'Goal' });
      expect(
        Boolean(
          next.compareDocumentPosition(goal) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      ).toBe(phone);
    },
  );

  test.each([
    ['its result', true],
    ['that nothing was kept', false],
  ])(
    'on a phone, a finished Task says %s above its goal, and the place is kept while it is read',
    async (_, kept) => {
      const matchMedia = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query === MOBILE_MEDIA_QUERY,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })) as unknown as typeof window.matchMedia;
      onTestFinished(() => {
        window.matchMedia = matchMedia;
      });
      queryResult.data = graph({ status: 'done' });
      turnReferencesResult.data = [];
      taskOutputsResult.data = kept ? [taskOutput()] : [];
      render(<TaskWorkspaceView taskId="task-alpha" />, {
        openDetails: false,
      });
      const overview = screen.getByRole('tabpanel', { name: 'Overview' });
      const goal = within(overview).getByText('Goal').closest('[hidden]');
      // A file that is known already is there at once; only the goal waits.
      expect(overview.firstElementChild?.getAttribute('aria-busy')).toBe(
        kept ? null : 'true',
      );
      expect(goal).not.toBeNull();
      const said = kept
        ? await screen.findByRole('region', { name: 'What came of it' })
        : await screen.findByText('Nothing was kept from this Task.');
      expect(overview.firstElementChild).toBe(said);
      await waitFor(() => expect(goal?.hasAttribute('hidden')).toBe(false));
    },
  );

  test.each([
    ['finished', 'cannot be read', 'done', { error: new Error('offline') }],
    ['finished', 'is read again later', 'done', { isLoading: false }],
    ['reviewed', 'is read again later', 'review', { isLoading: false }],
  ] as const)(
    'on a phone, a %s Task shows its goal when its result %s',
    async (_, __, status, then) => {
      const matchMedia = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query === MOBILE_MEDIA_QUERY,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })) as unknown as typeof window.matchMedia;
      onTestFinished(() => {
        window.matchMedia = matchMedia;
      });
      queryResult.data = graph({ status });
      turnReferencesResult.data = undefined;
      turnReferencesResult.isLoading = true;
      const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
        openDetails: false,
      });
      const overview = screen.getByRole('tabpanel', { name: 'Overview' });
      const goal = within(overview).getByText('Goal');
      expect(goal.closest('[hidden]')).not.toBeNull();
      Object.assign(turnReferencesResult, { isLoading: false, ...then });
      view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
      await waitFor(() => expect(goal.closest('[hidden]')).toBeNull());
      // Every later read asks again who may see an answer.
      Object.assign(turnReferencesResult, {
        isLoading: true,
        error: undefined,
      });
      view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
      expect(goal.closest('[hidden]')).toBeNull();
    },
  );

  test('a kept file says what it is and how old, and has the exact facts behind Details', () => {
    taskOutputsResult.data = [
      taskOutput({
        title: 'Weekly order summary',
        createdAt: new Date(Date.now() - 3_700_000).toISOString(),
      }),
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const row = within(
      screen.getByRole('list', { name: 'Task outputs' }),
    ).getByRole('listitem');
    expect(within(row).getByText('Text · 1h ago')).toBeTruthy();
    const facts = within(row)
      .getByText('Details', { selector: 'summary' })
      .closest('details')!;
    expect(facts.open).toBe(false);
    for (const exact of ['local.md', 'text/plain', '23 B', /^sha256:a+$/])
      expect(facts.contains(within(row).getByText(exact))).toBe(true);
  });

  test('on a phone, the box keeps its place above the goal while the runs are read', () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    onTestFinished(() => {
      window.matchMedia = matchMedia;
    });
    queryResult.data = graph({ status: 'in_progress' });
    taskSessionSummaries = undefined;
    render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
    const overview = screen.getByRole('tabpanel', { name: 'Overview' });
    const box = overview.firstElementChild!;
    expect(box.getAttribute('aria-busy')).toBe('true');
    expect(box.getAttribute('data-coming')).toBe('agent');
    expect(screen.queryByText(/Nobody is working/)).toBeNull();
  });

  test('of several agents, the one that needs an answer has the box; the others are one line', () => {
    queryResult.data = graph({ status: 'in_progress', sessionId: undefined });
    const running = {
      ...completed,
      status: 'running' as const,
      lifecycleState: 'running' as const,
      hasActiveTurn: true,
    };
    taskSessionSummaries = [
      { ...running, threadId: 'first' },
      { ...running, threadId: 'second' },
      {
        ...running,
        threadId: 'asks',
        lifecycleState: 'review_pending',
        pendingReview: true,
      },
    ];
    projectTasks = [
      {
        ...queryResult.data.task,
        workChatConversationIds: ['first', 'second', 'asks'],
      },
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
    const next = screen.getByRole('region', {
      name: 'Claude Code needs your approval',
    });
    expect(within(next).getByText('2 more are working.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  test('what an agent handed in is there to look at: answers, files and pull requests', async () => {
    taskSessionSummaries = [completed];
    turnReferencesResult.data = [
      {
        id: 'answer-fixture',
        state: 'available',
        sessionId: 'session-alpha',
        answer: {
          role: 'assistant',
          content: 'The checks passed.',
          timestamp: '2026-07-19T00:01:00.000Z',
        },
        support: { state: 'unassessed' },
      },
    ];
    taskOutputsResult.data = [
      taskOutput({
        id: 'file-fixture',
        createdAt: '2026-07-19T00:02:00.000Z',
        title: 'checklist.txt',
      }),
    ];
    const sdk = await import('@kontourai/station-sdk');
    const reader = vi.mocked(sdk.getJson);
    const previous = reader.getMockImplementation();
    reader.mockImplementation(async (url, options) =>
      url.endsWith('/kept-pull-requests')
        ? Response.json({
            success: true,
            data: [
              {
                provider: 'github',
                host: 'github.com',
                nativeId: 'fixture-pr',
                repository: { owner: 'fixture', name: 'release' },
                provenance: { sessionId: 'session-alpha' },
                ref: '12',
                keptAt: '2026-07-19T00:03:00.000Z',
              },
            ],
          })
        : ((await previous?.(url, options)) ??
          Response.json({ success: true, data: [] })),
    );
    try {
      render(<TaskWorkspaceView taskId="task-alpha" />, { openDetails: false });
      const kept = await screen.findByRole('region', {
        name: 'What came of it so far',
      });
      await within(kept).findByText(/#12/);
      expect(kept.textContent).toContain('The checks passed.');
      expect(kept.textContent).toContain('checklist.txt');
      expect(screen.queryByText('Nobody is working on it yet')).toBeNull();
    } finally {
      if (previous) reader.mockImplementation(previous);
    }
  });

  test('reads Task view deep links and browser Back without carrying the view to a different Task', async () => {
    navigationStore.navigate(
      '/projects/project-alpha/tasks/task-alpha?taskView=conversation',
    );
    const view = render(<TaskWorkspaceView taskId="task-alpha" />, {
      openDetails: false,
    });
    expect(
      screen.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    act(() =>
      navigationStore.navigate('/projects/project-alpha/tasks/task-beta'),
    );
    queryResult.data = graph({ id: 'task-beta' });
    view.rerender(<TaskWorkspaceView taskId="task-beta" />);
    expect(new URLSearchParams(window.location.search).has('taskView')).toBe(
      false,
    );
    expect(
      screen
        .getByRole('tab', { name: 'Overview' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    await act(async () => {
      window.history.back();
      await waitFor(() =>
        expect(window.location.pathname).toBe(
          '/projects/project-alpha/tasks/task-alpha',
        ),
      );
    });
    queryResult.data = graph();
    view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected'),
    ).toBe('true');
    act(() => navigationStore.updateParams({ taskView: 'unknown' }));
    expect(
      screen
        .getByRole('tab', { name: 'Overview' })
        .getAttribute('aria-selected'),
    ).toBe('true');
  });

  test.each(['incarnation', 'authority'])(
    'keeps only the nonsecret view on a new Task %s',
    (change) => {
      const originalAuthority = taskWorkspaceAuthorityScope.authorityKey;
      const view = render(<TaskWorkspaceView taskId="task-alpha" />);
      fireEvent.click(
        screen.getByRole('button', { name: /reports\/result\.md/i }),
      );
      expect(screen.getByTestId('file-content')).toBeTruthy();
      if (change === 'incarnation')
        queryResult.data = graph({ createdAt: '2026-10-21T00:00:00.000Z' });
      else taskWorkspaceAuthorityScope.authorityKey = 'replacement-authority';
      try {
        view.rerender(<TaskWorkspaceView taskId="task-alpha" />);
        expect(
          screen
            .getByRole('tab', { name: 'Details' })
            .getAttribute('aria-selected'),
        ).toBe('true');
        expect(screen.queryByTestId('file-content')).toBeNull();
        expect(screen.getByText('Select a reference to inspect')).toBeTruthy();
      } finally {
        taskWorkspaceAuthorityScope.authorityKey = originalAuthority;
      }
    },
  );

  test('renders loading, error, and Task 404 states', () => {
    queryResult = { data: undefined, isLoading: true, refetch: vi.fn() };
    const { rerender } = render(<TaskWorkspaceView taskId="task-alpha" />);
    expect(
      screen.getByRole('status', { name: 'Loading task workspace' }),
    ).toBeTruthy();

    queryResult = {
      data: undefined,
      isLoading: false,
      error: new Error('HTTP 404'),
      refetch: vi.fn(),
    };
    rerender(<TaskWorkspaceView taskId="task-alpha" />);
    expect(screen.getByText('Task not found')).toBeTruthy();
  });

  test('only returns safe relative workspace paths', () => {
    expect(relativeWorkspacePath('src/index.ts', '/repo')).toBe('src/index.ts');
    expect(relativeWorkspacePath('/repo/src/index.ts', '/repo')).toBe(
      'src/index.ts',
    );
    expect(
      relativeWorkspacePath('file:///repo/src/index.ts', '/repo'),
    ).toBeNull();
    expect(relativeWorkspacePath('/other/src/index.ts', '/repo')).toBeNull();
    expect(relativeWorkspacePath('../secrets.txt', '/repo')).toBeNull();
  });

  test('promotes the selected safe local reference without offering a manual path', () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);

    expect(screen.queryByLabelText('Workspace-relative file')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /src\/app\.ts/i }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Keep src/app.ts as output' }),
    );

    expect(createOutputMutation.mutate).toHaveBeenCalledTimes(1);
    expect(createOutputMutation.mutate.mock.calls[0][0]).toMatchObject({
      taskId: 'task-alpha',
      relativePath: 'src/app.ts',
      title: 'app.ts',
    });
  });

  test('keeps an operation id stable when a selected-file promotion can be retried', async () => {
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('button', { name: /src\/app\.ts/i }));
    const keep = screen.getByRole('button', {
      name: 'Keep src/app.ts as output',
    });
    fireEvent.click(keep);
    const [firstInput, firstOptions] =
      createOutputMutation.mutate.mock.calls[0];
    act(() => firstOptions.onError(new Error('Request timed out')));

    expect(screen.getByRole('alert').textContent).toMatch(/Couldn’t keep/i);
    fireEvent.click(keep);
    const [secondInput] = createOutputMutation.mutate.mock.calls[1];
    expect(secondInput.operationId).toBe(firstInput.operationId);

    await act(async () => {
      await firstOptions.onSuccess(taskOutput());
    });
    const details = screen.getByRole('tabpanel', { name: 'Details' });
    expect(within(details).getByText(/Kept “app.ts”/)).toBeTruthy();
    expect(
      screen
        .getByRole('tab', { name: 'Details' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(taskOutputsResult.refetch).toHaveBeenCalledTimes(1);
  });

  test('renders output query failure and lets the reader retry it', () => {
    taskOutputsResult = {
      data: undefined,
      isLoading: false,
      error: new Error('Offline'),
      refetch: vi.fn(),
    };
    render(<TaskWorkspaceView taskId="task-alpha" />);

    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load Task outputs: Try again in a moment.",
    );
    expect(screen.getByRole('alert').textContent).not.toContain('Offline');
    fireEvent.click(screen.getByRole('button', { name: 'Retry outputs' }));
    expect(taskOutputsResult.refetch).toHaveBeenCalledTimes(1);
  });

  test('requires a named confirmation and returns focus when output deletion is cancelled', async () => {
    taskOutputsResult.data = [taskOutput()];
    render(<TaskWorkspaceView taskId="task-alpha" />);

    const deleteButton = screen.getByRole('button', {
      name: 'Delete output local.md',
    });
    fireEvent.click(deleteButton);
    const confirmation = screen.getByRole('alertdialog', {
      name: 'Delete “local.md”?',
    });
    const input = screen.getByRole('textbox', {
      name: 'Confirm deletion of local.md',
    });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(
      (
        screen.getByRole('button', {
          name: 'Delete local.md',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.change(input, { target: { value: 'local.md' } });
    expect(
      (
        screen.getByRole('button', {
          name: 'Delete local.md',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel deleting local.md' }),
    );
    expect(document.body.contains(confirmation)).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(deleteButton));
  });

  test('reports deletion failures and never inline-renders unsafe output media', async () => {
    taskOutputsResult.data = [
      taskOutput({
        title: 'unsafe.html',
        materialization: {
          ...taskOutput().materialization,
          fileName: 'unsafe.html',
          mediaType: 'text/html',
        },
      }),
    ];
    downloadOutputContent.mockResolvedValue({
      ...bindDownloadedVersion(
        new TextEncoder().encode('<script>window.pwned = true</script>'),
      ),
      mediaType: 'text/html',
      fileName: 'unsafe.html',
    });
    render(<TaskWorkspaceView taskId="task-alpha" />);

    fireEvent.click(
      screen.getByRole('button', { name: 'View output unsafe.html' }),
    );
    await waitFor(() =>
      expect(screen.getByText(/download-only/i)).toBeTruthy(),
    );
    expect(screen.queryByText(/window\.pwned/)).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Delete output unsafe.html' }),
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Confirm deletion of unsafe.html' }),
      { target: { value: 'unsafe.html' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete unsafe.html' }));
    const [, options] = deleteOutputMutation.mutate.mock.calls[0];
    act(() => options.onError(new Error('Still in use')));
    const refusal = within(
      screen.getByRole('alertdialog', { name: 'Delete “unsafe.html”?' }),
    ).getByRole('status');
    expect(refusal.textContent).toMatch(
      /Couldn’t delete “unsafe\.html”.*Try again in a moment\./i,
    );
    expect(refusal.textContent).not.toContain('Still in use');
  });

  test('renders PNG only from the exact safe server receipt and revokes its URL', async () => {
    taskOutputsResult.data = [
      taskOutput({
        title: 'safe.png',
        materialization: {
          ...taskOutput().materialization,
          fileName: 'safe.png',
          mediaType: 'image/png',
        },
      }),
    ];
    const createUrl = vi.fn(() => 'blob:safe-output');
    const revokeUrl = vi.fn();
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: createUrl,
        revokeObjectURL: revokeUrl,
      }),
    );
    downloadOutputContent.mockResolvedValue({
      ...bindDownloadedVersion(new Uint8Array([137, 80, 78, 71])),
      mediaType: 'image/png',
      fileName: 'safe.png',
      safePreview: 'image/png',
    });
    const { unmount } = render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(
      screen.getByRole('button', { name: 'View output safe.png' }),
    );
    await waitFor(() => expect(screen.getByRole('img')).toBeTruthy());
    expect(createUrl).toHaveBeenCalledTimes(1);
    unmount();
    expect(revokeUrl).toHaveBeenCalledWith('blob:safe-output');
  });

  test('never previews PNG without its receipt or executable markup', async () => {
    for (const [title, type, receipt] of [
      ['spoof.png', 'image/png', null],
      ['unsafe.svg', 'image/svg+xml', null],
      ['unsafe.html', 'text/html', null],
    ] as const) {
      taskOutputsResult.data = [
        taskOutput({
          title,
          materialization: {
            ...taskOutput().materialization,
            fileName: title,
            mediaType: type,
          },
        }),
      ];
      const createUrl = vi.fn();
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl }));
      downloadOutputContent.mockResolvedValue({
        ...bindDownloadedVersion(
          new TextEncoder().encode('<svg><script>x</script></svg>'),
        ),
        mediaType: type,
        fileName: title,
        safePreview: receipt,
      });
      const view = render(<TaskWorkspaceView taskId="task-alpha" />);
      fireEvent.click(
        screen.getByRole('button', { name: `View output ${title}` }),
      );
      await waitFor(() =>
        expect(screen.getByText(/download-only/i)).toBeTruthy(),
      );
      expect(screen.queryByRole('img')).toBeNull();
      expect(createUrl).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  test('canonical delete dialog traps both tab directions and returns focus for Escape and Cancel', async () => {
    taskOutputsResult.data = [taskOutput()];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const trigger = screen.getByRole('button', {
      name: 'Delete output local.md',
    });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('alertdialog');
    const input = screen.getByRole('textbox', {
      name: 'Confirm deletion of local.md',
    });
    const remove = screen.getByRole('button', { name: 'Delete local.md' });
    await waitFor(() => expect(document.activeElement).toBe(input));
    remove.focus();
    fireEvent.keyDown(remove, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    input.focus();
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    fireEvent.click(trigger);
    const reopenedInput = screen.getByRole('textbox', {
      name: 'Confirm deletion of local.md',
    });
    await waitFor(() => expect(document.activeElement).toBe(reopenedInput));
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel deleting local.md' }),
    );
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test('persists same-intent operation IDs across remount, rejects corrupt values, and clears on success', async () => {
    const view = render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('button', { name: /src\/app\.ts/i }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Keep src/app.ts as output' }),
    );
    const [first, options] = createOutputMutation.mutate.mock.calls[0];
    act(() => options.onError(new Error('timeout')));
    view.unmount();
    const remount = render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('button', { name: /src\/app\.ts/i }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Keep src/app.ts as output' }),
    );
    expect(createOutputMutation.mutate.mock.calls[1][0].operationId).toBe(
      first.operationId,
    );
    await act(async () => {
      await createOutputMutation.mutate.mock.calls[1][1].onSuccess(
        taskOutput(),
      );
    });
    remount.unmount();
    const next = render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('button', { name: /src\/app\.ts/i }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Keep src/app.ts as output' }),
    );
    expect(createOutputMutation.mutate.mock.calls[2][0].operationId).not.toBe(
      first.operationId,
    );
    next.unmount();
  });

  test('replaces corrupt persisted output operation identity', () => {
    const intent = encodeURIComponent(
      JSON.stringify({
        taskId: 'task-alpha',
        relativePath: 'src/app.ts',
        title: 'app.ts',
      }),
    );
    window.sessionStorage.setItem(
      `station.task-output-operation.v1:${intent}`,
      'not a valid operation id!',
    );
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(screen.getByRole('button', { name: /src\/app\.ts/i }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Keep src/app.ts as output' }),
    );
    expect(createOutputMutation.mutate.mock.calls[0][0].operationId).not.toBe(
      'not a valid operation id!',
    );
  });

  test('keeps pinned inputs in Details with authored content and disclosed origin', () => {
    turnReferencesResult.data = [];
    userInputReferencesResult.data = [
      {
        id: 'input-link',
        state: 'available',
        sessionId: 'session-origin',
        turnId: 'turn-origin',
        eventId: 'event-origin',
        input: {
          prompt: 'A very long hostile-looking prompt '.repeat(30),
          attachments: [
            { name: 'brief.pdf', mediaType: 'application/pdf', size: 2048 },
          ],
        },
      },
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const details = screen.getByRole('tabpanel', { name: 'Details' });
    const inputs = within(details).getByRole('region', {
      name: 'Pinned inputs',
    });
    expect(
      within(details).getByText(
        'Add a completed assistant answer to this Task to reopen it here.',
      ),
    ).toBeTruthy();
    expect(inputs.textContent).toContain('Pinned to this Task by a person.');
    expect(inputs.textContent).toContain(
      'brief.pdf · application/pdf · 2,048 bytes',
    );
    const origin = inputs.querySelector('details');
    expect(origin?.open).toBe(false);
    fireEvent.click(screen.getByText('View origin'));
    expect(inputs.textContent).toContain('session-origin');
    expect(inputs.textContent).toContain('turn-origin');
    expect(inputs.textContent).toContain('event-origin');
    expect(details.contains(inputs)).toBe(true);
  });

  test('withholds unavailable pinned-input identity and cached detail', () => {
    userInputReferencesResult.data = [{ state: 'unavailable' }];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const inputs = screen.getByRole('region', { name: 'Pinned inputs' });
    expect(inputs.textContent).toContain(
      'This pinned input cannot be reopened by this Station.',
    );
    expect(inputs.textContent).not.toMatch(/session|turn|event|\d/i);
  });

  test('renders a generic retry when the protected read has no current data', () => {
    userInputReferencesResult = {
      data: undefined,
      isLoading: false,
      error: new Error('protected tuple must not render'),
    };
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const region = screen.getByRole('region', { name: 'Pinned inputs' });
    expect(region.textContent).toContain('Pinned inputs are unavailable');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText(/protected tuple/i)).toBeNull();
  });

  test('does not invent an authored-prompt label for an attachment-only input', () => {
    userInputReferencesResult.data = [
      {
        id: 'attachment-only',
        state: 'available',
        sessionId: 'session-a',
        turnId: 'turn-a',
        eventId: 'event-a',
        input: {
          prompt: '',
          attachments: [{ name: 'only.png', mediaType: 'image/png', size: 12 }],
        },
      },
    ];
    render(<TaskWorkspaceView taskId="task-alpha" />);
    const region = screen.getByRole('region', { name: 'Pinned inputs' });
    expect(region.textContent).toContain('only.png · image/png · 12 bytes');
    expect(screen.queryByText('Authored prompt')).toBeNull();
  });

  test('output review waits for exact bytes, preserves uncertain retry on canceled Hide, and records human speech', async () => {
    taskOutputsResult.data = [taskOutput()];
    roomDiscoveryResult.data = {
      kind: 'existing',
      capabilities: { messageWrite: true },
    };
    const bytes = new TextEncoder().encode('reviewed immutable content');
    const content = {
      ...bindDownloadedVersion(bytes),
      mediaType: 'text/plain',
      fileName: 'local.md',
      safePreview: null,
    };
    let release!: (value: unknown) => void;
    downloadOutputContent.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    render(<TaskWorkspaceView taskId="task-alpha" />);
    fireEvent.click(
      screen.getByRole('button', { name: 'View output local.md' }),
    );
    expect(
      screen.queryByRole('button', { name: 'Review this version' }),
    ).toBeNull();
    await act(async () => {
      release(content);
    });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Review this version' }),
      ).toBeTruthy(),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Review this version' }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), {
      target: { value: 'This exact version is useful.' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Review' }), {
      target: { value: 'accepted' },
    });
    appendOutputFeedback
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce({ kind: 'duplicate' });
    fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Retry same statement' }),
      ).toBeTruthy(),
    );
    const first = appendOutputFeedback.mock.calls[0][0];
    fireEvent.click(
      screen.getByRole('button', { name: 'Hide output local.md' }),
    );
    expect(
      screen.getByRole('dialog', { name: 'Unsaved Changes' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      (screen.getByRole('textbox', { name: 'Comment' }) as HTMLTextAreaElement)
        .value,
    ).toBe(first.feedback.text);
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry same statement' }),
    );
    await waitFor(() =>
      expect(
        screen.getByText(
          'Human review recorded in Task room history. Task status is unchanged.',
        ),
      ).toBeTruthy(),
    );
    expect(appendOutputFeedback.mock.calls[1][0]).toEqual(first);
    expect(first.feedback.target.digest).toBe(
      taskOutputsResult.data[0].materialization.digest,
    );
  });

  test.each(['mismatch', 'unavailable', 'retired'] as const)(
    'does not offer review after %s content admission',
    async (failure) => {
      taskOutputsResult.data = [taskOutput()];
      const bytes = new TextEncoder().encode('expected bytes');
      const content = {
        ...bindDownloadedVersion(bytes),
        mediaType: 'text/plain',
        fileName: 'local.md',
        safePreview: null,
      };
      roomDiscoveryResult.data = {
        kind: 'existing',
        capabilities: { messageWrite: true },
      };
      let release!: (value: unknown) => void;
      let reject!: (error: Error) => void;
      downloadOutputContent.mockImplementation(
        () =>
          new Promise((resolve, fail) => {
            release = resolve;
            reject = fail;
          }),
      );
      const authority = vi.spyOn(taskWorkspaceAuthorityScope, 'isCurrent');
      const view = render(<TaskWorkspaceView taskId="task-alpha" />);
      fireEvent.click(
        screen.getByRole('button', { name: 'View output local.md' }),
      );
      try {
        if (failure === 'retired') authority.mockReturnValue(false);
        await act(async () => {
          if (failure === 'unavailable') reject(new Error('deleted'));
          else
            release(
              failure === 'mismatch'
                ? { ...content, bytes: new TextEncoder().encode('other bytes') }
                : content,
            );
        });
        if (failure !== 'retired')
          await waitFor(() =>
            expect(
              screen.getByText(/Output content is unavailable:/),
            ).toBeTruthy(),
          );
        expect(
          screen.queryByRole('button', { name: 'Review this version' }),
        ).toBeNull();
        expect(appendOutputFeedback).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        authority.mockRestore();
      }
    },
  );

  test.each([true, false])(
    'plain HTTP without SubtleCrypto admits matching bytes=%s and retains preview support',
    async (matching) => {
      vi.stubGlobal('crypto', {
        getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      });
      taskOutputsResult.data = [taskOutput()];
      const bytes = new TextEncoder().encode('portable digest preview');
      const content = {
        ...bindDownloadedVersion(bytes),
        mediaType: 'text/plain',
        fileName: 'local.md',
        safePreview: null,
      };
      roomDiscoveryResult.data = {
        kind: 'existing',
        capabilities: { messageWrite: true },
      };
      downloadOutputContent.mockResolvedValue(
        matching
          ? content
          : { ...content, bytes: new TextEncoder().encode('wrong digest') },
      );
      render(<TaskWorkspaceView taskId="task-alpha" />);
      fireEvent.click(
        screen.getByRole('button', { name: 'View output local.md' }),
      );
      if (matching) {
        await waitFor(() =>
          expect(screen.getByText('portable digest preview')).toBeTruthy(),
        );
        expect(
          screen.getByRole('button', { name: 'Review this version' }),
        ).toBeTruthy();
      } else {
        await waitFor(() =>
          expect(
            screen.getByText(/Output content is unavailable:/),
          ).toBeTruthy(),
        );
        expect(
          screen.queryByRole('button', { name: 'Review this version' }),
        ).toBeNull();
      }
    },
  );
});
