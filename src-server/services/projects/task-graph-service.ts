import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  constants as fsConstants,
  lstatSync,
  realpathSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { SessionStartBoundaryClaim } from '@kontourai/monument/session-boundary';
import {
  canTransitionTaskStatus,
  createTaskSessionId,
  isTaskPriority,
  isTaskReferenceKind,
  isTaskStatus,
  isTaskWorkspaceAvailability,
  MAX_TASK_REFERENCES_PER_TASK,
  parseTaskTurnReference,
  type RelationGraphLink,
  type RelationGraphLinkInput,
  type RelationType,
  type SessionRelations,
  type TaskAssignmentClaimSummary,
  type TaskClaimStatus,
  type TaskCreateInput,
  type TaskDispatchInput,
  type TaskDispatchRecord,
  type TaskDispatchResult,
  type TaskGraph,
  type TaskKeptDeclaredPullRequest,
  type TaskKeptDeclaredPullRequestOutcome,
  type TaskRecord,
  type TaskReferenceInput,
  type TaskStatus,
  type TaskWorkspaceBinding,
  taskReferenceToRelationGraphLinkInput,
  taskWorkingDirectory,
  validateRelationGraphLinkInput,
  validateTaskCreateInput,
  validateTaskReferenceInput,
} from '@kontourai/station-contracts';
import {
  type ClientOrigin,
  isClientOrigin,
  withStorableClientOrigins,
} from '@kontourai/station-contracts/client-origin';
import {
  ISOLATED_REPAIR_STOP_REASONS,
  type IsolatedRepairStop,
} from '@kontourai/station-contracts/isolated-repair';
import { projectEffortApplies } from '@kontourai/station-contracts/project';
import type {
  EngineId,
  ProviderSession,
} from '@kontourai/station-contracts/provider';
import type { TaskPullRequestWatchModeInput } from '@kontourai/station-contracts/pull-request-watch';
import type {
  TaskChildCreateInput,
  TaskIdentity,
  TaskParentMutationInput,
  TaskParentMutationResult,
  TaskPullRequestWatchHold,
  TaskWorkChatMutationInput,
  TaskWorkChatMutationResult,
} from '@kontourai/station-contracts/task-graph';
import {
  isTaskResumeSupported,
  TASK_RESUME_ID_MAX_CHARS,
  TASK_RESUME_MAX_PER_INCARNATION,
  TASK_RESUME_REASON_MAX_CHARS,
  TASK_RESUME_WINDOW_MS,
  type TaskResumeRecord,
  type TaskResumeRefusalCode,
  type TaskResumeRequest,
  type TaskResumeResult,
} from '@kontourai/station-contracts/task-resume';
import {
  canonicalGitHubWorkItemRef,
  workItemRefKey,
} from '@kontourai/station-contracts/work-item-provider';
import { looksLikeWorkflowTaskSlugRef } from '@kontourai/station-contracts/workflow';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import {
  acquireFileMutationLockAsync,
  type FileMutationLock,
} from '@kontourai/station-shared/lifecycle-events';
import { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import {
  graphLinkCreatedTotal,
  graphQueryTotal,
  taskAssignmentClaimTotal,
  taskDispatchStartLatencyMs,
  taskDispatchTotal,
  taskReferenceCreatedTotal,
  taskWorkspaceBindingTotal,
  taskWorkspaceOpenTotal,
} from '../../telemetry/metrics.js';
import { errorMessage } from '../../utils/error-message.js';
import { execGit } from '../../utils/git-exec.js';
import { expandTilde } from '../../utils/paths.js';
import type {
  AssignmentClaimActor,
  AssignmentClaimService,
} from '../evidence/assignment-claim-service.js';
import type { WorkflowSidecarService } from '../evidence/workflow-sidecar-service.js';
import {
  AgentCatalogRefreshingError,
  resolveOnceAgentsAreRead,
} from '../execution-target/execution-target-resolver.js';
import { JsonFileStore } from '../infra/json-store.js';
import { captureExecutionWorkspaceBinding } from '../orchestration/execution-workspace-binding.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import type {
  RecordedChangesStore,
  RecordedPlace,
  TaskChangeMark,
} from '../orchestration/recorded-changes-store.js';
import type { SessionOwnerStamp } from '../orchestration/session-owner-attribution.js';
import { createIsolatedTaskSearch } from '../search/isolated-task-search.js';
import { taskBelongsToProject } from './project-local-id.js';
import { ProjectResourceResolver } from './project-resource-resolver.js';
import type { ProjectService } from './project-service.js';
import {
  resolveProjectWorkspaceOutcome,
  type WorkspacePathResolver,
} from './project-workspace-path.js';
import { TaskContextAdmissionError } from './task-brief.js';
import type { TaskBriefSource } from './task-brief-source.js';
import type { ChangeAuthor } from './task-change-author.js';
import { type TaskChange, taskChanges } from './task-change-diff.js';
import type {
  TaskDispatchAgentStart,
  TaskDispatchExecutionAuthority,
} from './task-dispatcher.js';
import {
  type TaskDispatchReservation as DispatcherReservation,
  type DispatchIntent,
  type TaskDispatchAssociation,
  type TaskDispatchClaims,
  type TaskDispatchGraphState,
  type TaskDispatchRemoteSessions,
  TaskDispatchStartRefusedError,
  type TaskDispatchTelemetry,
} from './task-dispatcher.js';
import {
  authorizeRelationship,
  relationshipProject,
  requireRelationshipTask,
  sameTask,
  type TaskRelationshipAuthority,
  TaskRelationshipError,
  type TaskRelationshipReceipt,
  type TaskWorkChatRecord,
  taskIdentity,
  validateParentChain,
  validateRelationshipState,
  validTaskIdentity,
} from './task-relationship-state.js';
import {
  assertTransferFences,
  type TaskTransferFence,
  type TaskTransferRequest,
  transferTaskGraph,
  validTransferFences,
} from './task-transfer-fence.js';
import {
  type TaskWorktreeEntry,
  type TaskWorktreeKeptReason,
  TaskWorktreeStore,
} from './task-worktree-store.js';
import {
  defaultTaskWorktreePath,
  WorktreePreparationError,
  WorktreeProvisioningService,
  type WorktreeTerminalState,
} from './worktree-provisioning-service.js';

interface TaskGraphStoreData {
  transferFences?: TaskTransferFence[];
  tasks: PersistedTaskRecord[];
  workChats: TaskWorkChatRecord[];
  relationshipReceipts: TaskRelationshipReceipt[];
  links: RelationGraphLink[];
  dispatches: TaskDispatchRecord[];
  /** Private, non-projected exact narrative revision retained by a Task Keep. */
  answerNarrativePins: PersistedTaskAnswerNarrativePin[];
  /** Private mutation receipts for identity-only declared PR curation. */
  declaredPullRequestKeeps: PersistedDeclaredPullRequestKeep[];
  declaredPullRequestKeepTombstones: PersistedDeclaredPullRequestKeepTombstone[];
  /**
   * The number of each Task's last recorded change, saved with the change
   * itself. After a stop it tells whether that change reached this file. Kept
   * beside the Tasks, so no reader of a Task ever sees it.
   */
  lastChanges?: { taskId: string; taskCreatedAt: string; changeId: string }[];
}

type PersistedDeclaredPullRequestKeep = TaskKeptDeclaredPullRequest & {
  operationId: string;
  fingerprint: string;
  targetKey: string;
};
type PersistedDeclaredPullRequestKeepTombstone = {
  taskId: string;
  operationId: string;
  fingerprint: string;
  targetKey: string;
};

type PersistedTaskAnswerNarrativePin = {
  schemaVersion: 1;
  taskId: string;
  turnTargetId: string;
  associationRevision: number;
  capturedAt: string;
};

/** Internal only: routes obtain this from the association owner, never clients. */
type TaskAnswerNarrativePinCapture = {
  associationRevision?: number;
  isCurrent(): boolean;
};

/**
 * A route-owned authorization witness evaluated only while the mutation lock
 * holds the freshly reloaded Task store. The graph never receives a Request,
 * credential, or Session owner; it only binds the caller's snapshot to the
 * actual Task record about to be changed.
 */
export interface TaskReferenceCommitAuthorization {
  expectedProjectId: string;
  isAuthorized(
    task: Pick<
      TaskRecord,
      'id' | 'projectId' | 'createdAt' | 'workspaceBinding'
    >,
  ): boolean;
}

export class TaskStatusNotFoundError extends Error {}

/** A save that changes a Task without saying who does it. Nothing was saved. */
export class TaskChangeAuthorMissingError extends Error {
  constructor() {
    super('A change to a Task must say who makes it.');
  }
}

export class TaskStatusLockedError extends Error {
  constructor() {
    super('Task dispatch is being established; status is locked');
  }
}

export class TaskStatusTransitionRefusedError extends Error {
  constructor(
    readonly from: TaskStatus,
    readonly to: TaskStatus,
  ) {
    super(`Cannot transition task from ${from} to ${to}`);
  }
}

export class TaskReferenceAuthorizationError extends Error {
  constructor() {
    super('Task reference authorization is no longer current');
  }
}

export class TaskReferenceRejectedError extends Error {
  constructor(
    readonly reason: 'not-found' | 'invalid' | 'capacity',
    message: string,
  ) {
    super(message);
  }
}
export class TaskDeclaredOutputKeepConflictError extends Error {}
export class TaskDeclaredOutputKeepDeletedError extends Error {}

function taskReferenceAuthorizationCurrent(
  authorization: TaskReferenceCommitAuthorization,
  task: Pick<TaskRecord, 'id' | 'projectId' | 'createdAt' | 'workspaceBinding'>,
): boolean {
  if (task.projectId !== authorization.expectedProjectId) return false;
  try {
    return authorization.isAuthorized(task) === true;
  } catch {
    return false;
  }
}

/**
 * A persisted, short-lived handoff between the locked admission decision and
 * an asynchronous provider start. It is deliberately private to the graph
 * store: callers never receive a task as "started" until a dispatch record
 * exists.
 */
interface PersistedTaskDispatchReservation {
  generation: string;
  phase: 'pre_provider' | 'provider_starting' | 'indeterminate';
  sessionId: string;
  reservedAt: string;
  expiresAt: string;
  priorStatus: TaskStatus;
  priorEndedAt?: string;
  priorDispatchedAt?: string;
  priorSessionId?: string;
}

type PersistedTaskRecord = TaskRecord & {
  dispatchReservation?: PersistedTaskDispatchReservation;
};

interface TaskDispatchReservation extends DispatcherReservation {
  task: PersistedTaskRecord;
  persisted: PersistedTaskDispatchReservation;
}

/** Typed admission truth stays inside the graph Adapter, never in message text. */
class TaskDispatchAdmissionError extends Error {
  constructor(
    readonly outcome: 'not-found' | 'contended' | 'terminal',
    message: string,
  ) {
    super(message);
    this.name = 'TaskDispatchAdmissionError';
  }
}

/**
 * The graph is an authoritative lifecycle record. A syntactically valid JSON
 * value with an invented field or a missing dispatch invariant is not an older
 * shape to repair: it is an unreadable graph and must remain untouched for
 * inspection.
 */
class TaskGraphStoreShapeError extends Error {
  constructor(
    readonly filePath: string,
    readonly problems: readonly string[],
  ) {
    super(`Task graph store is unavailable: ${problems.join('; ')}`);
    this.name = 'TaskGraphStoreShapeError';
  }
}

interface TaskGraphServiceLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

type TaskDispatchOrchestration = Pick<
  OrchestrationService,
  'dispatch' | 'seedSessionRecord'
> &
  Partial<
    Pick<
      OrchestrationService,
      'claimTaskDispatchBoundary' | 'getProviderAdapter'
    >
  >;

interface TaskGraphServiceDeps {
  /** Return only the local Project id, never the remote assignment or its actor. */
  fleetAssignmentProject?: (subject: string) => string | undefined;
  orchestrationService?: TaskDispatchOrchestration;
  projectService?: Pick<ProjectService, 'getProject'>;
  /**
   * The opaque id of the Project an id or slug names (`localProjectIdFor`).
   * Absent: Projects compare as exact strings.
   */
  localProjectIdFor?: (identity: string) => string | undefined;
  execGit?: typeof execGit;
  /** AssignmentProvider claim/release/status backend (roadmap archive#584). When
   * absent (e.g. most tests), dispatch of a workItemRef-bearing task simply
   * skips claim tracking rather than throwing. */
  assignmentClaimService?: Pick<
    AssignmentClaimService,
    'claim' | 'release' | 'status'
  >;
  /** Resolve a projectId to its workspace path (the same resolver
   * `resolveWorkspacePath` in `runtime-routes.ts` already builds), used to
   * derive the AssignmentProvider `artifactRoot`
   * (`<workspace>/.kontourai/flow-agents`).
   *
   * May be async since archive#1501: production wires it to
   * `resolveProjectWorkspacePath`, which performs live filesystem/git checks
   * (`docs/design/portable-project-identity.md` §2.2.1, consumer A7). */
  resolveProjectWorkspace?: WorkspacePathResolver;
  /**
   * Read side of the workflow sidecar (archive#189 S4), used ONLY to confirm
   * that a task's bare-slug `workItemRef` names a sidecar that already exists
   * before a dispatch declares `metadata.taskSlug`. Absent (e.g. most tests)
   * means dispatch declares no task slug — the S4 join then falls back to the
   * run-correlation path exactly as it does for a session Station did not
   * start.
   */
  workflowSidecarReader?: Pick<WorkflowSidecarService, 'readState'>;
  /**
   * #4507: provisions and finalizes Task-owned worktrees for Projects that
   * resolve to worktree isolation. Defaults to the real git-backed service.
   */
  worktreeProvisioning?: Pick<
    WorktreeProvisioningService,
    'provisionForTask' | 'finalizeForTask'
  >;
  /**
   * #4507: whether a Session running in `path` has a running turn. A Task
   * worktree is never removed while one does; finalization is retried
   * through `retryDeferredTaskWorktreeFinalizations` when a turn ends.
   * Absent (most tests): nothing is treated as running.
   */
  isWorkspaceBusy?: (path: string) => boolean;
  /**
   * This Station's own id, for the claims it writes into a Project's folder.
   * The assignment provider only compares it, to tell two computers apart.
   */
  stationId?: () => string | null;
  logger?: TaskGraphServiceLogger;
  /**
   * Where every change is recorded with its author. With it, a change that
   * names no author is refused. Absent only in tests of this service alone.
   */
  recordedChanges?: {
    readonly store: RecordedChangesStore;
    stationId(): string;
  };
  /** Injectable only to make cross-instance contention deterministic in tests. */
  acquireMutationLock?: FileMutationLock;
}

/** Concrete integrations captured at the TaskDispatcher composition Seam. */
/** #5068: a Project's Task model and effort (`ProjectConfig.task*`). */
export interface ProjectTaskDefaults {
  modelId?: string;
  /** The engine `modelId` belongs to; another engine's Agent ignores it. */
  providerId?: string;
  effort?: string;
}

/**
 * The dispatch start with the Project's Task defaults filled in, or
 * `undefined` when none applies. The model applies only to an Agent on the
 * engine it belongs to; the effort only on an engine that takes one
 * (`projectEffortApplies`). What the dispatch named itself always wins.
 */
export function withProjectTaskDefaults<T extends object>(
  start: T & {
    modelId?: string;
    modelOptions?: Readonly<Record<string, unknown>>;
  },
  provider: string,
  defaults: ProjectTaskDefaults | undefined,
): T | undefined {
  if (!defaults) return undefined;
  const modelId =
    !start.modelId &&
    defaults.modelId &&
    (!defaults.providerId || defaults.providerId === provider)
      ? defaults.modelId
      : undefined;
  const effort =
    start.modelOptions?.effort === undefined &&
    defaults.effort &&
    projectEffortApplies(provider)
      ? defaults.effort
      : undefined;
  if (!modelId && !effort) return undefined;
  return {
    ...start,
    ...(modelId ? { modelId } : {}),
    ...(effort ? { modelOptions: { ...start.modelOptions, effort } } : {}),
  };
}

export interface TaskDispatchAdapterDeps {
  orchestrationService?: TaskDispatchOrchestration;
  assignmentClaimService?: Pick<
    AssignmentClaimService,
    'claim' | 'release' | 'status'
  >;
  resolveProjectWorkspace?: WorkspacePathResolver;
  /**
   * Epic #4003: builds the Task brief an engine-started Session receives with
   * its first turn. Absent (most tests, the seeded `task-dispatch` path)
   * attaches no brief.
   */
  taskBrief?: Pick<TaskBriefSource, 'forDispatch'>;
  /**
   * #4005: resolves the Agent an engine-started Task Session runs as, through
   * the same resolver a foreground `/chat` start uses
   * (`resolveTaskDispatchAgentStart`). A dispatch that names no provider
   * starts the Agent's own engine. Absent, a dispatch that would start an
   * engine is refused: an engine Session with no Agent binding can never
   * take a turn. The seeded `task-dispatch` path does not need it.
   */
  /**
   * #4005: whether this Station has the Agent a seeded (`task-dispatch`)
   * dispatch records; throws when it does not. Absent, a seeded dispatch
   * records the Agent unchecked.
   */
  assertAgentExists?: (agentId: string) => Promise<void>;
  resolveAgentStart?: (input: {
    agentId: string;
    projectSlug: string;
    cwd?: string;
    modelId?: string;
    modelOptions?: Readonly<Record<string, unknown>>;
  }) => Promise<TaskDispatchAgentStart>;
  /**
   * #5068: the Project's Task model and effort, read at each dispatch so a
   * change reaches the next dispatched Task only. A dispatch that names its
   * own model or effort keeps it. Absent (or `undefined`, while the
   * `project-coordination` preview is off): the Agent's own defaults.
   */
  projectTaskDefaults?: (
    projectSlug: string,
  ) => ProjectTaskDefaults | undefined;
}

/**
 * A `workItemRef` is only a safe AssignmentProvider subject id when it is
 * globally namespaced (the SAME contract invariant `ProviderWorkItem
 * .workItemRef` already documents, e.g. `github:owner/repo#123`) — a bare id
 * has no cross-provider meaning and must never be treated as a claimable
 * subject.
 */
/** `value` when it is an ISO instant in `toISOString` form, else undefined. */
function canonicalInstant(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) || new Date(ms).toISOString() !== value
    ? undefined
    : value;
}

/** The engine a dispatch names, if it names one. */
function requestedDispatchProvider(
  input: TaskDispatchInput,
): EngineId | undefined {
  return input.runtimeConfig?.provider ?? input.provider ?? undefined;
}

/**
 * #4005: a start the session service rejected before any provider effect
 * (`receipt.status: 'rejected'`, not indeterminate) is a definite refusal,
 * so the Dispatcher restores the Task rather than stranding it
 * indeterminate. Every other failure keeps its possible-start meaning.
 */
async function refuseDefiniteStartRejection<T>(start: Promise<T>): Promise<T> {
  try {
    return await start;
  } catch (error) {
    // Read-only Task workers import this module without loading execution.
    const { OrchestrationCommandDispatchError } = await import(
      '../orchestration/orchestration-service.js'
    );
    if (
      error instanceof OrchestrationCommandDispatchError &&
      error.receipt.status === 'rejected' &&
      error.outcome !== 'indeterminate'
    )
      throw new TaskDispatchStartRefusedError(error.message, error.code);
    throw error;
  }
}

function isNamespacedWorkItemRef(ref: string): boolean {
  return ref.includes(':');
}

/** Before Station has read its identity; its session id is still unique. */
const UNIDENTIFIED_STATION = 'station';

function toClaimActor(actor: AssignmentClaimActor) {
  return {
    runtime: actor.runtime,
    sessionId: actor.session_id,
    host: actor.host,
    human: actor.human ?? null,
  };
}

function resultBucket(count: number): string {
  if (count === 0) return 'empty';
  if (count < 5) return '1_4';
  if (count < 20) return '5_19';
  return '20_plus';
}

function normalizeText(value: string | undefined): string {
  return value?.trim() ?? '';
}

/**
 * Cardinality (#4003): the one Task, not done or canceled, whose primary
 * work item is `workItemRef`. Refs compare by `workItemRefKey` (a GitHub
 * ref's lowercase spelling, anything else exactly).
 *
 * Only a ref the Project's board offered (a canonical GitHub ref with
 * `workItemProvenance: 'project-board'`) is unique across Projects, and only
 * against other board-checked Tasks: Station has checked that both name one
 * real item. Every other ref (`linear:ENG-1`, a Flow slug, an unchecked
 * `github:` ref) is unique only within its Project, so a caller cannot use
 * a typed ref to find, or squat on, another Project's Task (review round 2,
 * P2-1). Projects compare by `sameProject`, an id or slug resolved to one
 * Project (P3-1).
 */
function openTaskForWorkItem(
  tasks: readonly TaskRecord[],
  workItemRef: string,
  where: {
    readonly projectId: string;
    readonly boardChecked: boolean;
    readonly sameProject: (a: string, b: string) => boolean;
  },
): TaskRecord | undefined {
  const key = workItemRefKey(workItemRef);
  const global =
    where.boardChecked && canonicalGitHubWorkItemRef(workItemRef) !== null;
  return tasks.find(
    (task) =>
      task.workItemRef !== undefined &&
      workItemRefKey(task.workItemRef) === key &&
      ((global && task.workItemProvenance === 'project-board') ||
        where.sameProject(task.projectId, where.projectId)) &&
      task.status !== 'done' &&
      task.status !== 'canceled',
  );
}

export class TaskProposalProjectConflictError extends Error {
  constructor() {
    super('This proposal was already accepted in another Project');
    this.name = 'TaskProposalProjectConflictError';
  }
}

/**
 * A create naming a work item that already has an open Task (review F5).
 * Carries only the open Task's id and Project: the caller may not be able
 * to read a Task in another Project.
 */
export class TaskWorkItemTakenError extends Error {
  constructor(readonly existing: { id: string; projectId: string }) {
    super('This work item already has an open Task.');
    this.name = 'TaskWorkItemTakenError';
  }
}

function metricSourceSurface(value: unknown): string {
  const sourceSurface =
    typeof value === 'string' ? value.trim().toLowerCase() : '';
  switch (sourceSurface) {
    case 'api':
    case 'cli':
    case 'ui':
      return sourceSurface;
    default:
      return 'other';
  }
}

function metricReferenceKind(value: unknown): string {
  return typeof value === 'string' && isTaskReferenceKind(value)
    ? value
    : 'invalid';
}

function workspaceValuesConflict(
  supplied: TaskWorkspaceBinding | undefined,
  derived: TaskWorkspaceBinding,
): string | null {
  if (!supplied) return null;
  for (const key of [
    'availability',
    'workingDirectory',
    'repoRoot',
    'worktreePath',
    'branch',
  ] as const) {
    const actual = supplied[key];
    const expected = derived[key] ?? '';
    const equivalent =
      actual === undefined ||
      (key === 'workingDirectory' ||
      key === 'repoRoot' ||
      key === 'worktreePath'
        ? canonicalPathForComparison(actual) ===
          canonicalPathForComparison(expected)
        : actual.trim() === expected);
    if (!equivalent) {
      return `workspaceBinding.${key} conflicts with the server-derived Project workspace`;
    }
  }
  return null;
}

function canonicalPathForComparison(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return realpathSync(trimmed);
  } catch {
    return resolve(trimmed);
  }
}

function sameWorkspace(
  stored: TaskWorkspaceBinding | undefined,
  current: TaskWorkspaceBinding,
): boolean {
  return Boolean(
    stored &&
      stored.availability === 'available' &&
      current.availability === 'available' &&
      stored.workingDirectory === current.workingDirectory &&
      stored.repoRoot === current.repoRoot &&
      stored.worktreePath === current.worktreePath &&
      stored.branch === current.branch,
  );
}

type TaskReferenceMetricContext = {
  kind: string;
  sourceSurface: string;
};

function uniqueLinks(links: RelationGraphLink[]): RelationGraphLink[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = [
      link.sourceType,
      link.sourceId,
      link.targetType,
      link.targetId,
      link.relationType,
    ].join(':');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function linkIdentity(
  input: Pick<
    RelationGraphLink,
    'sourceType' | 'sourceId' | 'targetType' | 'targetId' | 'relationType'
  >,
): string {
  return [
    input.sourceType,
    input.sourceId,
    input.targetType,
    input.targetId,
    input.relationType,
  ].join(':');
}

function stripDeclaredPullRequestKeep(
  keep: PersistedDeclaredPullRequestKeep,
): TaskKeptDeclaredPullRequest {
  return {
    schemaVersion: 1,
    taskId: keep.taskId,
    provider: keep.provider,
    host: keep.host,
    repository: { owner: keep.repository.owner, name: keep.repository.name },
    ref: keep.ref,
    nativeId: keep.nativeId,
    provenance: {
      sessionId: keep.provenance.sessionId,
      turnId: keep.provenance.turnId,
      toolCallId: keep.provenance.toolCallId,
      declarationId: keep.provenance.declarationId,
      eventId: keep.provenance.eventId,
    },
    keptAt: keep.keptAt,
  };
}

/** Pull requests kept on the Task. */
function keepsOf(
  data: TaskGraphStoreData,
  task: Pick<TaskRecord, 'id'>,
): PersistedDeclaredPullRequestKeep[] {
  return data.declaredPullRequestKeeps.filter(
    (keep) => keep.taskId === task.id,
  );
}

/** Opted in, and `done` is a transition the Task may make right now. */
function closeOutReachable(task: PersistedTaskRecord): boolean {
  return (
    task.closeOnMerge === true &&
    task.status !== 'done' &&
    !task.dispatchReservation &&
    canTransitionTaskStatus(task.status, 'done')
  );
}

const DISPATCH_RESERVATION_LEASE_MS = 5 * 60 * 1000;

const TASK_GRAPH_ROOT_KEYS = ['tasks', 'links', 'dispatches'] as const;
const TASK_GRAPH_ROOT_ALLOWED_KEYS = [
  ...TASK_GRAPH_ROOT_KEYS,
  'transferFences',
  'workChats',
  'relationshipReceipts',
  'answerNarrativePins',
  'declaredPullRequestKeeps',
  'declaredPullRequestKeepTombstones',
  'lastChanges',
] as const;
const TASK_RECORD_KEYS = [
  'parent',
  'relationshipRevision',
  'id',
  'projectId',
  'title',
  'description',
  'priority',
  'status',
  'skillName',
  'agentId',
  'createdBy',
  'createdAt',
  'updatedAt',
  'createdClientOrigin',
  'updatedClientOrigin',
  'dispatchedAt',
  'sessionId',
  'workspaceBinding',
  'sourceProvider',
  'workItemRef',
  'workItemObservedAt',
  'workItemNativeId',
  'workItemProvenance',
  'closeOnMerge',
  'endedAt',
  'resumes',
  'overviewReopenedAt',
  'pullRequestWatch',
  'pullRequestWatchHold',
  'repairStop',
  'dispatchReservation',
] as const;
const TASK_RESUME_RECORD_KEYS = [
  'resumeId',
  'taskId',
  'taskCreatedAt',
  'fromStatus',
  'endedAt',
  'resumedAt',
  'resumedBy',
  'clientOrigin',
  'reason',
  'previousLeadOwner',
  'previousSessionId',
  'previousDispatchedAt',
  'followUpsSeenThrough',
] as const;
const DISPATCH_RESERVATION_KEYS = [
  'generation',
  'phase',
  'sessionId',
  'reservedAt',
  'expiresAt',
  'priorStatus',
  'priorEndedAt',
  'priorDispatchedAt',
  'priorSessionId',
] as const;
const WORKSPACE_BINDING_KEYS = [
  'availability',
  'workingDirectory',
  'repoRoot',
  'worktreePath',
  'branch',
  'sourceSurface',
  'clientOrigin',
  'capturedAt',
] as const;
const LINK_KEYS = [
  'id',
  'sourceType',
  'sourceId',
  'targetType',
  'targetId',
  'relationType',
  'confidence',
  'createdAt',
  'source',
  'metadata',
  'clientOrigin',
] as const;
const DISPATCH_KEYS = [
  'id',
  'taskId',
  'sessionId',
  'provider',
  'outcome',
  'createdAt',
  'sourceSurface',
  'clientOrigin',
  'claim',
] as const;
const CLAIM_KEYS = [
  'outcome',
  'subjectId',
  'actor',
  'kind',
  'holderActor',
  'reason',
  'claimedAt',
] as const;
const CLAIM_ACTOR_KEYS = ['runtime', 'sessionId', 'host', 'human'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function validateExactObject(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
  at: string,
  problems: string[],
): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    problems.push(`${at}: must be an object`);
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) problems.push(`${at}.${key}: unknown field`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) problems.push(`${at}.${key}: required`);
  }
  return true;
}

function validateNonBlankString(
  value: unknown,
  at: string,
  problems: string[],
): value is string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.trim() !== value
  ) {
    problems.push(`${at}: must be a canonical non-blank string`);
    return false;
  }
  return true;
}

function isCanonicalUuidV4(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  );
}

function validateStationGeneratedId(
  value: unknown,
  at: string,
  problems: string[],
): value is string {
  if (!isCanonicalUuidV4(value)) {
    problems.push(`${at}: must be a canonical UUIDv4`);
    return false;
  }
  return true;
}

function validateCanonicalTimestamp(
  value: unknown,
  at: string,
  problems: string[],
): value is string {
  if (!validateNonBlankString(value, at, problems)) return false;
  const parsed = new Date(value);
  const canonical = parsed.toISOString();
  // Every Station-authored timestamp is emitted through `toISOString()`.
  // Any alternate spelling is persisted corruption, not a value to rewrite.
  if (Number.isNaN(parsed.getTime()) || value !== canonical) {
    problems.push(`${at}: must be a canonical ISO timestamp`);
    return false;
  }
  return true;
}

function canonicalizeProviderTimestamp(value: string, field: string): string {
  // AssignmentProvider emits UTC RFC3339 timestamps. It may omit the
  // fractional component or include it at source precision; Station records
  // the canonical millisecond form below. Do not let Date's locale and
  // offset parsing reinterpret a provider claim before it is persisted.
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?Z$/.exec(
    value,
  );
  if (!match) {
    throw new Error(`${field} must be an RFC3339 UTC timestamp`);
  }
  const parsed = new Date(value);
  // Date accepts the grammar above but still normalizes invalid calendar
  // components in some runtimes. Preserve the complete-second component to
  // reject those values rather than silently changing a provider claim.
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 19) !== match[1]
  ) {
    throw new Error(`${field} must be an RFC3339 UTC timestamp`);
  }
  return parsed.toISOString();
}

function validateOptionalText(
  value: unknown,
  at: string,
  problems: string[],
): void {
  if (value === undefined) return;
  validateNonBlankString(value, at, problems);
}

function validateClientOrigin(
  value: unknown,
  at: string,
  problems: string[],
): void {
  if (value !== undefined && !isClientOrigin(value)) {
    problems.push(`${at}: invalid client origin`);
  }
}

function validateClaimActor(
  value: unknown,
  at: string,
  problems: string[],
): void {
  if (
    !validateExactObject(
      value,
      CLAIM_ACTOR_KEYS,
      ['runtime', 'sessionId', 'host'],
      at,
      problems,
    )
  ) {
    return;
  }
  validateNonBlankString(value.runtime, `${at}.runtime`, problems);
  validateNonBlankString(value.sessionId, `${at}.sessionId`, problems);
  validateNonBlankString(value.host, `${at}.host`, problems);
  if (
    value.human !== undefined &&
    value.human !== null &&
    !validateNonBlankString(value.human, `${at}.human`, problems)
  ) {
    return;
  }
}

/**
 * #4554: the append-only resume records of one Task incarnation. Records are
 * bounded and bound to the Task they sit on; a record that names another
 * Task or incarnation is corruption, never a value to repair.
 */
function validateTaskResumes(
  value: unknown,
  task: Record<string, unknown>,
  at: string,
  problems: string[],
): void {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(`${at}.resumes: must be a non-empty array when present`);
    return;
  }
  if (value.length > TASK_RESUME_MAX_PER_INCARNATION)
    problems.push(
      `${at}.resumes: at most ${TASK_RESUME_MAX_PER_INCARNATION} records`,
    );
  const ids = new Set<string>();
  for (const [index, record] of value.entries()) {
    const where = `${at}.resumes[${index}]`;
    if (
      !validateExactObject(
        record,
        TASK_RESUME_RECORD_KEYS,
        [
          'resumeId',
          'taskId',
          'taskCreatedAt',
          'fromStatus',
          'endedAt',
          'resumedAt',
          'resumedBy',
          'reason',
        ],
        where,
        problems,
      )
    )
      continue;
    if (
      typeof record.resumeId !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(record.resumeId) ||
      record.resumeId.length > TASK_RESUME_ID_MAX_CHARS
    )
      problems.push(`${where}.resumeId: invalid`);
    else if (ids.has(record.resumeId))
      problems.push(`${where}.resumeId: duplicate`);
    else ids.add(record.resumeId);
    if (record.taskId !== task.id)
      problems.push(`${where}.taskId: must be the Task's id`);
    if (record.taskCreatedAt !== task.createdAt)
      problems.push(`${where}.taskCreatedAt: must be the Task's incarnation`);
    if (record.fromStatus !== 'done')
      problems.push(`${where}.fromStatus: must be 'done'`);
    validateCanonicalTimestamp(record.endedAt, `${where}.endedAt`, problems);
    validateCanonicalTimestamp(
      record.resumedAt,
      `${where}.resumedAt`,
      problems,
    );
    validateNonBlankString(record.resumedBy, `${where}.resumedBy`, problems);
    validateClientOrigin(
      record.clientOrigin,
      `${where}.clientOrigin`,
      problems,
    );
    if (
      typeof record.reason !== 'string' ||
      record.reason.trim().length === 0 ||
      record.reason.length > TASK_RESUME_REASON_MAX_CHARS
    )
      problems.push(`${where}.reason: invalid`);
    validateOptionalText(
      record.previousLeadOwner,
      `${where}.previousLeadOwner`,
      problems,
    );
    validateOptionalText(
      record.previousSessionId,
      `${where}.previousSessionId`,
      problems,
    );
    for (const key of ['previousDispatchedAt', 'followUpsSeenThrough'] as const)
      if (record[key] !== undefined)
        validateCanonicalTimestamp(record[key], `${where}.${key}`, problems);
  }
}

/** Whether a document carries a field only #4554's format can hold. */
function hasTaskResumeFormat(data: TaskGraphStoreData): boolean {
  return data.tasks.some(
    (task) =>
      task.endedAt !== undefined ||
      task.resumes !== undefined ||
      task.dispatchReservation?.priorEndedAt !== undefined,
  );
}

/**
 * #4554: the copy of `task-graph.json` taken before the first write that
 * adds `endedAt` or `resumes`. Older builds refuse a document with those
 * fields (their decoder accepts an exact field list), so a downgrade
 * restores this copy, losing Task changes made after it.
 */
export function taskGraphPreResumeSnapshotPath(storePath: string): string {
  return `${storePath}.pre-task-resume`;
}

/** A refused resume. Nothing was written. */
export class TaskResumeRefusedError extends Error {
  constructor(
    readonly code: TaskResumeRefusalCode,
    readonly existing?: { id: string; projectId: string },
  ) {
    super(code);
    this.name = 'TaskResumeRefusedError';
  }
}

export interface TaskResumeInput {
  taskId: string;
  request: TaskResumeRequest;
  /** The authenticated resumer. */
  principalId: string;
  clientOrigin?: ClientOrigin;
  /**
   * The resumer's current Task read and execution authority for this Task
   * incarnation, evaluated synchronously under the store lock immediately
   * before any write or replay disclosure. Anything but `true` refuses.
   */
  authorize(task: TaskRecord): boolean;
  /**
   * Whether any of these Sessions (or their conversations' current Sessions)
   * has an open turn. Synchronous, evaluated under the store lock.
   */
  isTaskSessionTurnActive(sessionIds: readonly string[]): boolean;
  /** The earlier lead Session's recorded owner, for the resume record. */
  leadOwnerOf?(sessionId: string): string | undefined;
  /**
   * Whether resume is still offered (the `task-resume` preview's live
   * choice), read under the store lock before authority, any write or any
   * replay disclosure. Anything but `true` refuses as unavailable.
   */
  available?(): boolean;
  now?: () => number;
}

/** The live preview choice; anything but `true`, or a failed read, refuses. */
function taskResumeStillAvailable(input: TaskResumeInput): boolean {
  if (!input.available) return true;
  try {
    return input.available() === true;
  } catch {
    return false;
  }
}

function validateTaskGraphStoreData(
  value: unknown,
  filePath: string,
): TaskGraphStoreData {
  const problems: string[] = [];
  if (
    !validateExactObject(
      value,
      TASK_GRAPH_ROOT_ALLOWED_KEYS,
      TASK_GRAPH_ROOT_KEYS,
      'task graph',
      problems,
    )
  ) {
    throw new TaskGraphStoreShapeError(filePath, problems);
  }
  for (const key of TASK_GRAPH_ROOT_KEYS) {
    if (!Array.isArray(value[key]))
      problems.push(`task graph.${key}: must be an array`);
  }
  if (
    value.answerNarrativePins !== undefined &&
    !Array.isArray(value.answerNarrativePins)
  ) {
    problems.push('task graph.answerNarrativePins: must be an array');
  }
  if (
    value.declaredPullRequestKeeps !== undefined &&
    !Array.isArray(value.declaredPullRequestKeeps)
  )
    problems.push('task graph.declaredPullRequestKeeps: must be an array');
  if (
    value.declaredPullRequestKeepTombstones !== undefined &&
    !Array.isArray(value.declaredPullRequestKeepTombstones)
  )
    problems.push(
      'task graph.declaredPullRequestKeepTombstones: must be an array',
    );
  if (problems.length > 0)
    throw new TaskGraphStoreShapeError(filePath, problems);

  problems.push(
    ...validateRelationshipState(
      value.tasks as unknown[],
      value.workChats,
      value.relationshipReceipts,
    ),
  );

  const taskIds = new Set<string>();
  const reservationSessionIds = new Set<string>();
  for (const [index, task] of (value.tasks as unknown[]).entries()) {
    const at = `tasks[${index}]`;
    if (
      !validateExactObject(
        task,
        TASK_RECORD_KEYS,
        [
          'id',
          'projectId',
          'title',
          'description',
          'priority',
          'status',
          'createdBy',
          'createdAt',
          'updatedAt',
        ],
        at,
        problems,
      )
    ) {
      continue;
    }
    if (validateStationGeneratedId(task.id, `${at}.id`, problems)) {
      if (taskIds.has(task.id)) problems.push(`${at}.id: duplicate task id`);
      taskIds.add(task.id);
    }
    validateNonBlankString(task.projectId, `${at}.projectId`, problems);
    validateNonBlankString(task.title, `${at}.title`, problems);
    if (typeof task.description !== 'string') {
      problems.push(`${at}.description: must be a string`);
    }
    if (typeof task.priority !== 'string' || !isTaskPriority(task.priority)) {
      problems.push(`${at}.priority: invalid task priority`);
    }
    if (typeof task.status !== 'string' || !isTaskStatus(task.status)) {
      problems.push(`${at}.status: invalid task status`);
    }
    validateNonBlankString(task.createdBy, `${at}.createdBy`, problems);
    validateCanonicalTimestamp(task.createdAt, `${at}.createdAt`, problems);
    validateCanonicalTimestamp(task.updatedAt, `${at}.updatedAt`, problems);
    validateClientOrigin(
      task.createdClientOrigin,
      `${at}.createdClientOrigin`,
      problems,
    );
    validateClientOrigin(
      task.updatedClientOrigin,
      `${at}.updatedClientOrigin`,
      problems,
    );
    validateOptionalText(task.skillName, `${at}.skillName`, problems);
    validateOptionalText(task.agentId, `${at}.agentId`, problems);
    validateOptionalText(task.dispatchedAt, `${at}.dispatchedAt`, problems);
    if (task.dispatchedAt !== undefined) {
      validateCanonicalTimestamp(
        task.dispatchedAt,
        `${at}.dispatchedAt`,
        problems,
      );
    }
    validateOptionalText(task.sessionId, `${at}.sessionId`, problems);
    validateOptionalText(task.sourceProvider, `${at}.sourceProvider`, problems);
    validateOptionalText(task.workItemRef, `${at}.workItemRef`, problems);
    validateOptionalText(
      task.workItemNativeId,
      `${at}.workItemNativeId`,
      problems,
    );
    if (task.workItemObservedAt !== undefined)
      validateCanonicalTimestamp(
        task.workItemObservedAt,
        `${at}.workItemObservedAt`,
        problems,
      );
    if (
      task.workItemProvenance !== undefined &&
      task.workItemProvenance !== 'project-board'
    )
      problems.push(
        `${at}.workItemProvenance: must be 'project-board' when present`,
      );
    if (task.closeOnMerge !== undefined && task.closeOnMerge !== true)
      problems.push(`${at}.closeOnMerge: must be true when present`);
    if (task.endedAt !== undefined) {
      validateCanonicalTimestamp(task.endedAt, `${at}.endedAt`, problems);
      if (task.status !== 'done' && task.status !== 'canceled')
        problems.push(`${at}.endedAt: only an ended Task has an end time`);
    }
    if (task.resumes !== undefined)
      validateTaskResumes(task.resumes, task, at, problems);
    if (task.overviewReopenedAt !== undefined)
      validateCanonicalTimestamp(
        task.overviewReopenedAt,
        `${at}.overviewReopenedAt`,
        problems,
      );
    if (
      task.pullRequestWatch !== undefined &&
      task.pullRequestWatch !== 'on' &&
      task.pullRequestWatch !== 'off'
    )
      problems.push(`${at}.pullRequestWatch: must be 'on' or 'off'`);
    if (task.pullRequestWatchHold !== undefined) {
      const hold = task.pullRequestWatchHold as unknown;
      const record =
        hold && typeof hold === 'object' && !Array.isArray(hold)
          ? (hold as Record<string, unknown>)
          : undefined;
      if (
        !record ||
        Object.keys(record).some(
          (key) => !['checks', 'pullRequest', 'at'].includes(key),
        ) ||
        !Array.isArray(record.checks) ||
        record.checks.length > 20 ||
        !record.checks.every(
          (check) =>
            typeof check === 'string' &&
            check.length > 0 &&
            check.length <= 200,
        ) ||
        typeof record.pullRequest !== 'string' ||
        record.pullRequest.length === 0 ||
        record.pullRequest.length > 300
      )
        problems.push(
          `${at}.pullRequestWatchHold: must name its checks and pull request`,
        );
      else
        validateCanonicalTimestamp(
          record.at,
          `${at}.pullRequestWatchHold.at`,
          problems,
        );
    }
    if (task.repairStop !== undefined) {
      const stop = task.repairStop as unknown;
      const record =
        stop && typeof stop === 'object' && !Array.isArray(stop)
          ? (stop as Record<string, unknown>)
          : undefined;
      if (
        !record ||
        Object.keys(record).some(
          (key) => !['ran', 'reason', 'detail', 'at'].includes(key),
        ) ||
        typeof record.ran !== 'boolean' ||
        !(ISOLATED_REPAIR_STOP_REASONS as readonly unknown[]).includes(
          record.reason,
        ) ||
        (record.detail !== undefined &&
          (typeof record.detail !== 'string' || record.detail.length > 300))
      )
        problems.push(`${at}.repairStop: must say what stopped the repair`);
      else
        validateCanonicalTimestamp(record.at, `${at}.repairStop.at`, problems);
    }
    if (task.workspaceBinding === undefined) {
      problems.push(`${at}.workspaceBinding: required`);
    } else if (
      validateExactObject(
        task.workspaceBinding,
        WORKSPACE_BINDING_KEYS,
        [],
        `${at}.workspaceBinding`,
        problems,
      )
    ) {
      const binding = task.workspaceBinding;
      if (
        binding.availability !== undefined &&
        (typeof binding.availability !== 'string' ||
          !isTaskWorkspaceAvailability(binding.availability))
      ) {
        problems.push(`${at}.workspaceBinding.availability: invalid value`);
      }
      for (const key of [
        'workingDirectory',
        'repoRoot',
        'worktreePath',
        'branch',
        'sourceSurface',
      ] as const) {
        validateOptionalText(
          binding[key],
          `${at}.workspaceBinding.${key}`,
          problems,
        );
      }
      if (binding.capturedAt !== undefined) {
        validateCanonicalTimestamp(
          binding.capturedAt,
          `${at}.workspaceBinding.capturedAt`,
          problems,
        );
      }
    }
    if (task.dispatchReservation !== undefined) {
      if (
        validateExactObject(
          task.dispatchReservation,
          DISPATCH_RESERVATION_KEYS,
          [
            'generation',
            'phase',
            'sessionId',
            'reservedAt',
            'expiresAt',
            'priorStatus',
          ],
          `${at}.dispatchReservation`,
          problems,
        )
      ) {
        const reservation = task.dispatchReservation;
        validateStationGeneratedId(
          reservation.generation,
          `${at}.dispatchReservation.generation`,
          problems,
        );
        if (
          reservation.phase !== 'pre_provider' &&
          reservation.phase !== 'provider_starting' &&
          reservation.phase !== 'indeterminate'
        ) {
          problems.push(`${at}.dispatchReservation.phase: invalid phase`);
        }
        if (
          validateNonBlankString(
            reservation.sessionId,
            `${at}.dispatchReservation.sessionId`,
            problems,
          )
        ) {
          if (reservationSessionIds.has(reservation.sessionId)) {
            problems.push(
              `${at}.dispatchReservation.sessionId: duplicate reservation`,
            );
          }
          reservationSessionIds.add(reservation.sessionId);
          if (task.sessionId !== reservation.sessionId) {
            problems.push(`${at}.sessionId: must match dispatch reservation`);
          }
        }
        validateCanonicalTimestamp(
          reservation.reservedAt,
          `${at}.dispatchReservation.reservedAt`,
          problems,
        );
        validateCanonicalTimestamp(
          reservation.expiresAt,
          `${at}.dispatchReservation.expiresAt`,
          problems,
        );
        if (
          typeof reservation.reservedAt === 'string' &&
          typeof reservation.expiresAt === 'string' &&
          Date.parse(reservation.expiresAt) -
            Date.parse(reservation.reservedAt) !==
            DISPATCH_RESERVATION_LEASE_MS
        ) {
          problems.push(`${at}.dispatchReservation: invalid lease duration`);
        }
        if (
          typeof reservation.priorStatus !== 'string' ||
          !isTaskStatus(reservation.priorStatus)
        ) {
          problems.push(
            `${at}.dispatchReservation.priorStatus: invalid status`,
          );
        }
        if (task.status !== 'in_progress') {
          problems.push(`${at}.status: reservation requires in_progress`);
        }
        if (task.dispatchedAt !== reservation.reservedAt) {
          problems.push(`${at}.dispatchedAt: must equal reservation time`);
        }
        if (task.updatedAt !== reservation.reservedAt) {
          problems.push(`${at}.updatedAt: must equal reservation time`);
        }
        if (reservation.priorEndedAt !== undefined) {
          const path = `${at}.dispatchReservation.priorEndedAt`;
          validateCanonicalTimestamp(reservation.priorEndedAt, path, problems);
          if (reservation.priorStatus !== 'done')
            problems.push(`${path}: only a done Task has a prior end time`);
        }
        if (reservation.priorDispatchedAt !== undefined) {
          validateCanonicalTimestamp(
            reservation.priorDispatchedAt,
            `${at}.dispatchReservation.priorDispatchedAt`,
            problems,
          );
        }
        if (reservation.priorSessionId !== undefined) {
          validateNonBlankString(
            reservation.priorSessionId,
            `${at}.dispatchReservation.priorSessionId`,
            problems,
          );
        }
      }
    }
  }

  const linkIds = new Set<string>();
  const linkIdentities = new Set<string>();
  for (const [index, link] of (value.links as unknown[]).entries()) {
    const at = `links[${index}]`;
    if (
      !validateExactObject(
        link,
        LINK_KEYS,
        [
          'id',
          'sourceType',
          'sourceId',
          'targetType',
          'targetId',
          'relationType',
          'confidence',
          'createdAt',
          'source',
        ],
        at,
        problems,
      )
    ) {
      continue;
    }
    if (validateStationGeneratedId(link.id, `${at}.id`, problems)) {
      if (linkIds.has(link.id)) problems.push(`${at}.id: duplicate link id`);
      linkIds.add(link.id);
    }
    const relationProblems = validateRelationGraphLinkInput({
      sourceType: link.sourceType as RelationGraphLink['sourceType'],
      sourceId: link.sourceId as string,
      targetType: link.targetType as RelationGraphLink['targetType'],
      targetId: link.targetId as string,
      relationType: link.relationType as RelationGraphLink['relationType'],
      confidence: link.confidence as number,
      source: link.source as RelationGraphLink['source'],
      metadata: link.metadata as Record<string, unknown> | undefined,
    });
    problems.push(...relationProblems.map((problem) => `${at}: ${problem}`));
    validateCanonicalTimestamp(link.createdAt, `${at}.createdAt`, problems);
    validateClientOrigin(link.clientOrigin, `${at}.clientOrigin`, problems);
    if (
      typeof link.sourceType === 'string' &&
      typeof link.sourceId === 'string' &&
      typeof link.targetType === 'string' &&
      typeof link.targetId === 'string' &&
      typeof link.relationType === 'string'
    ) {
      const identity = linkIdentity(link as unknown as RelationGraphLink);
      if (linkIdentities.has(identity))
        problems.push(`${at}: duplicate relation link`);
      linkIdentities.add(identity);
    }
  }

  const dispatchIds = new Set<string>();
  const sessions = new Set<string>();
  for (const [index, dispatch] of (value.dispatches as unknown[]).entries()) {
    const at = `dispatches[${index}]`;
    if (
      !validateExactObject(
        dispatch,
        DISPATCH_KEYS,
        [
          'id',
          'taskId',
          'sessionId',
          'provider',
          'outcome',
          'createdAt',
          'sourceSurface',
        ],
        at,
        problems,
      )
    ) {
      continue;
    }
    if (validateStationGeneratedId(dispatch.id, `${at}.id`, problems)) {
      if (dispatchIds.has(dispatch.id))
        problems.push(`${at}.id: duplicate dispatch id`);
      dispatchIds.add(dispatch.id);
    }
    if (
      validateNonBlankString(dispatch.taskId, `${at}.taskId`, problems) &&
      !taskIds.has(dispatch.taskId)
    ) {
      problems.push(`${at}.taskId: does not name a stored task`);
    }
    if (
      validateNonBlankString(dispatch.sessionId, `${at}.sessionId`, problems)
    ) {
      if (sessions.has(dispatch.sessionId))
        problems.push(`${at}.sessionId: duplicate dispatch session`);
      sessions.add(dispatch.sessionId);
    }
    validateNonBlankString(dispatch.provider, `${at}.provider`, problems);
    validateClientOrigin(dispatch.clientOrigin, `${at}.clientOrigin`, problems);
    if (dispatch.outcome !== 'started' && dispatch.outcome !== 'seeded') {
      problems.push(`${at}.outcome: invalid dispatch outcome`);
    }
    validateCanonicalTimestamp(dispatch.createdAt, `${at}.createdAt`, problems);
    validateNonBlankString(
      dispatch.sourceSurface,
      `${at}.sourceSurface`,
      problems,
    );
    if (dispatch.claim !== undefined) {
      if (
        validateExactObject(
          dispatch.claim,
          CLAIM_KEYS,
          ['outcome', 'subjectId'],
          `${at}.claim`,
          problems,
        )
      ) {
        const claim = dispatch.claim;
        const outcome = claim.outcome;
        if (
          outcome !== 'claimed' &&
          outcome !== 'blocked' &&
          outcome !== 'unavailable' &&
          outcome !== 'released'
        )
          problems.push(`${at}.claim.outcome: invalid claim outcome`);
        validateNonBlankString(
          claim.subjectId,
          `${at}.claim.subjectId`,
          problems,
        );
        if (outcome === 'claimed' || outcome === 'released') {
          if (claim.actor === undefined)
            problems.push(`${at}.claim.actor: required for ${outcome}`);
          else validateClaimActor(claim.actor, `${at}.claim.actor`, problems);
          if (claim.claimedAt === undefined)
            problems.push(`${at}.claim.claimedAt: required for ${outcome}`);
          else
            validateCanonicalTimestamp(
              claim.claimedAt,
              `${at}.claim.claimedAt`,
              problems,
            );
          for (const key of ['kind', 'holderActor', 'reason'] as const) {
            if (claim[key] !== undefined)
              problems.push(`${at}.claim.${key}: forbidden for ${outcome}`);
          }
        } else if (outcome === 'blocked') {
          if (claim.kind !== 'conflict' && claim.kind !== 'operational-error')
            problems.push(`${at}.claim.kind: required blocked kind`);
          if (claim.reason === undefined)
            problems.push(`${at}.claim.reason: required for blocked`);
          else
            validateNonBlankString(
              claim.reason,
              `${at}.claim.reason`,
              problems,
            );
          if (claim.actor !== undefined || claim.claimedAt !== undefined)
            problems.push(
              `${at}.claim: actor and claimedAt forbidden for blocked`,
            );
          if (claim.kind === 'conflict' && claim.holderActor !== undefined)
            validateClaimActor(
              claim.holderActor,
              `${at}.claim.holderActor`,
              problems,
            );
          if (
            claim.kind === 'operational-error' &&
            claim.holderActor !== undefined
          )
            problems.push(
              `${at}.claim.holderActor: forbidden for operational error`,
            );
        } else if (outcome === 'unavailable') {
          if (claim.reason === undefined)
            problems.push(`${at}.claim.reason: required for unavailable`);
          else
            validateNonBlankString(
              claim.reason,
              `${at}.claim.reason`,
              problems,
            );
          for (const key of [
            'actor',
            'kind',
            'holderActor',
            'claimedAt',
          ] as const) {
            if (claim[key] !== undefined)
              problems.push(`${at}.claim.${key}: forbidden for unavailable`);
          }
        }
      }
    }
  }

  for (const sessionId of reservationSessionIds) {
    if (sessions.has(sessionId)) {
      problems.push(
        `dispatches: reservation session ${sessionId} already has a dispatch`,
      );
    }
  }

  const pins = Array.isArray(value.answerNarrativePins)
    ? value.answerNarrativePins
    : [];
  const pinKeys = new Set<string>();
  for (const [index, pin] of pins.entries()) {
    const at = `answerNarrativePins[${index}]`;
    if (
      !validateExactObject(
        pin,
        [
          'schemaVersion',
          'taskId',
          'turnTargetId',
          'associationRevision',
          'capturedAt',
        ],
        [
          'schemaVersion',
          'taskId',
          'turnTargetId',
          'associationRevision',
          'capturedAt',
        ],
        at,
        problems,
      )
    )
      continue;
    if (pin.schemaVersion !== 1) problems.push(`${at}.schemaVersion: invalid`);
    validateNonBlankString(pin.taskId, `${at}.taskId`, problems);
    validateNonBlankString(pin.turnTargetId, `${at}.turnTargetId`, problems);
    if (
      typeof pin.associationRevision !== 'number' ||
      !Number.isSafeInteger(pin.associationRevision) ||
      pin.associationRevision < 1
    )
      problems.push(`${at}.associationRevision: invalid`);
    validateCanonicalTimestamp(pin.capturedAt, `${at}.capturedAt`, problems);
    const key = `${String(pin.taskId)}\0${String(pin.turnTargetId)}`;
    if (pinKeys.has(key)) problems.push(`${at}: duplicate pin`);
    pinKeys.add(key);
    if (
      !taskIds.has(String(pin.taskId)) ||
      !parseTaskTurnReference(String(pin.turnTargetId)) ||
      !(Array.isArray(value.links) ? value.links : []).some(
        (link) =>
          link.sourceType === 'task' &&
          link.sourceId === pin.taskId &&
          link.targetType === 'turn' &&
          link.relationType === 'references_turn' &&
          link.targetId === pin.turnTargetId,
      )
    )
      problems.push(`${at}: must pin an existing Task turn reference`);
  }
  const keeps = Array.isArray(value.declaredPullRequestKeeps)
    ? value.declaredPullRequestKeeps
    : [];
  const keepTargets = new Set<string>();
  for (const [index, keep] of keeps.entries()) {
    const at = `declaredPullRequestKeeps[${index}]`;
    if (
      !validateExactObject(
        keep,
        [
          'schemaVersion',
          'taskId',
          'provider',
          'host',
          'repository',
          'ref',
          'nativeId',
          'provenance',
          'keptAt',
          'operationId',
          'fingerprint',
          'targetKey',
        ],
        [
          'schemaVersion',
          'taskId',
          'provider',
          'host',
          'repository',
          'ref',
          'nativeId',
          'provenance',
          'keptAt',
          'operationId',
          'fingerprint',
          'targetKey',
        ],
        at,
        problems,
      )
    )
      continue;
    if (keep.schemaVersion !== 1) problems.push(`${at}.schemaVersion: invalid`);
    for (const key of [
      'taskId',
      'provider',
      'host',
      'ref',
      'nativeId',
      'operationId',
      'fingerprint',
      'targetKey',
    ] as const) {
      validateNonBlankString(keep[key], `${at}.${key}`, problems);
      if (typeof keep[key] === 'string' && keep[key].length > 4096)
        problems.push(`${at}.${key}: too long`);
    }
    if (typeof keep.operationId === 'string' && keep.operationId.length > 160)
      problems.push(`${at}.operationId: too long`);
    validateCanonicalTimestamp(keep.keptAt, `${at}.keptAt`, problems);
    if (
      validateExactObject(
        keep.repository,
        ['owner', 'name'],
        ['owner', 'name'],
        `${at}.repository`,
        problems,
      )
    ) {
      validateNonBlankString(
        keep.repository.owner,
        `${at}.repository.owner`,
        problems,
      );
      validateNonBlankString(
        keep.repository.name,
        `${at}.repository.name`,
        problems,
      );
      if (
        (typeof keep.repository.owner === 'string' &&
          keep.repository.owner.length > 256) ||
        (typeof keep.repository.name === 'string' &&
          keep.repository.name.length > 256)
      )
        problems.push(`${at}.repository: too long`);
    }
    if (
      validateExactObject(
        keep.provenance,
        ['sessionId', 'turnId', 'toolCallId', 'declarationId', 'eventId'],
        ['sessionId', 'turnId', 'toolCallId', 'declarationId', 'eventId'],
        `${at}.provenance`,
        problems,
      )
    )
      for (const key of [
        'sessionId',
        'turnId',
        'toolCallId',
        'declarationId',
        'eventId',
      ] as const) {
        validateNonBlankString(
          keep.provenance[key],
          `${at}.provenance.${key}`,
          problems,
        );
        if (
          typeof keep.provenance[key] === 'string' &&
          keep.provenance[key].length > 1024
        )
          problems.push(`${at}.provenance.${key}: too long`);
      }
    if (!taskIds.has(String(keep.taskId)))
      problems.push(`${at}.taskId: missing`);
    const key = `${String(keep.taskId)}\0${String(keep.targetKey)}`;
    if (keepTargets.has(key)) problems.push(`${at}: duplicate target`);
    keepTargets.add(key);
  }
  const tombstones = Array.isArray(value.declaredPullRequestKeepTombstones)
    ? value.declaredPullRequestKeepTombstones
    : [];
  for (const [index, tombstone] of tombstones.entries()) {
    const at = `declaredPullRequestKeepTombstones[${index}]`;
    if (
      !validateExactObject(
        tombstone,
        ['taskId', 'operationId', 'fingerprint', 'targetKey'],
        ['taskId', 'operationId', 'fingerprint', 'targetKey'],
        at,
        problems,
      )
    )
      continue;
    for (const key of [
      'taskId',
      'operationId',
      'fingerprint',
      'targetKey',
    ] as const)
      validateNonBlankString(tombstone[key], `${at}.${key}`, problems);
  }
  if (problems.length > 0)
    throw new TaskGraphStoreShapeError(filePath, problems);
  const graph = {
    ...(value as unknown as Omit<
      TaskGraphStoreData,
      | 'answerNarrativePins'
      | 'declaredPullRequestKeeps'
      | 'declaredPullRequestKeepTombstones'
    >),
    workChats: (value.workChats ?? []) as TaskWorkChatRecord[],
    relationshipReceipts: (value.relationshipReceipts ??
      []) as TaskRelationshipReceipt[],
    answerNarrativePins: pins as PersistedTaskAnswerNarrativePin[],
    declaredPullRequestKeeps: keeps as PersistedDeclaredPullRequestKeep[],
    declaredPullRequestKeepTombstones:
      tombstones as PersistedDeclaredPullRequestKeepTombstone[],
  };
  if (!validTransferFences(graph))
    throw new TaskGraphStoreShapeError(filePath, [
      'Invalid Task transfer fence',
    ]);
  return graph;
}

/**
 * A `ProjectResourceResolver` whose PROJECT source is the injected
 * `projectService` and whose manifest/binding stores live under
 * `projectHomeDir` (archive#1501, seam S4).
 *
 * Not the resolver's default (`new FileStorageAdapter(homeDir)`) deliberately.
 * In production the two are the same object graph — `runtime-routes.ts` wires
 * `context.projectService`, which reads `context.configLoader
 * .getProjectHomeDir()`, the same directory this service was constructed over.
 * But `projectService` is an injection point, and letting the resolver read a
 * DIFFERENT project store than the one this service was handed would be a
 * silent second source of truth about where a project lives — the exact defect
 * class this seam migration exists to remove. `listLayouts` is delegated
 * rather than stubbed: `composeManifest` reads it for real once a manifest
 * exists, and a `() => []` stub would quietly report a manifest with no
 * layouts.
 */
function buildProjectResourceResolver(
  projectHomeDir: string,
  projectService: Pick<ProjectService, 'getProject'>,
): ProjectResourceResolver {
  const storage = new FileStorageAdapter(projectHomeDir);
  return new ProjectResourceResolver({
    homeDir: projectHomeDir,
    source: {
      getProject: (slug) => projectService.getProject(slug),
      listLayouts: (slug) => storage.listLayouts(slug),
    },
  });
}

function relationshipFingerprint(kind: string, input: unknown): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, item]) => [key, canonical(item)]),
          )
        : value;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([kind, canonical(input)]))
    .digest('hex');
}
function relationshipReplay(
  data: TaskGraphStoreData,
  operationId: string,
  fingerprint: string,
) {
  if (
    typeof operationId !== 'string' ||
    !operationId.trim() ||
    operationId !== operationId.trim() ||
    operationId.length > 160
  )
    throw new TaskRelationshipError('invalid');
  const prior = data.relationshipReceipts.find(
    (receipt) => receipt.operationId === operationId,
  );
  if (prior && prior.fingerprint !== fingerprint)
    throw new TaskRelationshipError('conflict');
  return prior?.result;
}

function createTaskGraphStore(storePath: string, maxReadBytes?: number) {
  return new JsonFileStore<TaskGraphStoreData>(
    storePath,
    {
      tasks: [],
      workChats: [],
      relationshipReceipts: [],
      links: [],
      dispatches: [],
      answerNarrativePins: [],
      declaredPullRequestKeeps: [],
      declaredPullRequestKeepTombstones: [],
    },
    {
      onCorruption: 'throw',
      durableAtomicWrite: true,
      maxReadBytes,
      // An older Station refuses the whole graph for an origin it does not
      // read; going back a version must never make every Task unreadable.
      prepareForWrite: withStorableClientOrigins,
    },
  );
}

function mostRecentlyUpdatedFirst(a: TaskRecord, b: TaskRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

function isTaskTurnReferenceLink(link: RelationGraphLink): boolean {
  return (
    link.sourceType === 'task' &&
    link.targetType === 'turn' &&
    link.relationType === 'references_turn'
  );
}

/** Owner-private worker read: the same canonical parser and recovery as TaskGraph. */
export function readTaskGraphForIsolatedSearch(
  storePath: string,
  maxReadBytes: number,
): TaskRecord[] {
  const data = validateTaskGraphStoreData(
    createTaskGraphStore(storePath, maxReadBytes).read(),
    storePath,
  );
  return data.tasks.sort(mostRecentlyUpdatedFirst);
}

// One serialized document plus its validated snapshot, at most 4 MiB of UTF-16 text.
const TASK_GRAPH_READ_CACHE_MAX_CHARS = 2 * 1024 * 1024;

function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === 'done' || status === 'canceled';
}

/**
 * #4507: the worktree policy outcome a Task's terminal status selects. A
 * `done` Task completed, so `cleanupOnCompletion` decides. A `canceled` Task
 * did not, and its branch may be the only copy of its work, so it takes the
 * failure branch: `preserveOnFailure` (default true) keeps it.
 */
function taskWorktreeTerminalState(status: TaskStatus): WorktreeTerminalState {
  return status === 'done' ? 'completed' : 'failed';
}

/**
 * #4507: the read-only worktree fields a Task record carries for a reader,
 * from its worktree state. Nothing here is ever written back to the store.
 */
function taskWorktreeProjection(
  state:
    | { state: 'recorded'; entry: TaskWorktreeEntry }
    | { state: 'none' }
    | { state: 'unknown' },
): Pick<TaskRecord, 'taskWorktree' | 'taskWorktreeUnknown'> {
  if (state.state === 'unknown') return { taskWorktreeUnknown: true };
  if (state.state === 'none') return {};
  const { worktree, kept } = state.entry;
  return {
    taskWorktree: {
      path: worktree.path,
      branch: worktree.branch,
      ...(kept ? { kept: { ...kept } } : {}),
    },
  };
}

/** The chat a Task is made from. `current` is asked under the store's lock. */
export interface NewTaskChat {
  conversationId: string;
  current(): boolean;
}

type TaskChangeFunction =
  | 'createTask'
  | 'createTaskForWorkItem'
  | 'createTaskIdempotent'
  | 'createChildTask'
  | 'setTaskParent'
  | 'setTaskWorkChat'
  | 'startTaskRoomWork'
  | 'updateTaskTitle'
  | 'updateTaskStatus'
  | 'blockTaskForRepairStop'
  | 'setCloseOnMerge'
  | 'reopenOnOverview'
  | 'setPullRequestWatch'
  | 'holdTaskForPullRequestWatch'
  | 'completeTaskOnMerge'
  | 'resumeTask'
  | 'completeProposalAcceptance'
  | 'createLink'
  | 'createTaskReference'
  | 'recordAutomationTaskRun'
  | 'keepDeclaredPullRequest'
  | 'deleteKeptDeclaredPullRequest'
  | 'transferRoom';
export type TaskChanges = Pick<TaskGraphService, TaskChangeFunction>;
/** The Task store as the product sees it: to change a Task, say who does it. */
export type AuthoredTaskGraph = Omit<TaskGraphService, TaskChangeFunction>;

export class TaskGraphService {
  private readCache?: {
    text: string;
    data: TaskGraphStoreData;
    workspaceRoots?: readonly string[];
  };
  private readonly storePath: string;
  private readonly factoryStorePath: string;
  private factoryAdmission?: (
    task: TaskRecord,
  ) => Promise<(current: TaskRecord) => boolean>;

  bindFactoryAdmission(
    prepare: NonNullable<TaskGraphService['factoryAdmission']>,
  ) {
    this.factoryAdmission = prepare;
  }

  // Never await Git, model discovery or a Project lookup under the graph's
  // mutation lock. The returned witness rechecks the durable decision there.
  private async prepareFactoryAdmission(id: string) {
    const absent = () => {
      try {
        return !lstatSync(this.factoryStorePath, { throwIfNoEntry: false });
      } catch {
        // Inaccessible policy storage is not proof the Project opted out.
        return false;
      }
    };
    if (absent()) return absent;
    const task = this.readTaskView(id);
    if (!task || !this.factoryAdmission) return () => false;
    try {
      const permits = await this.factoryAdmission(task);
      return (current: TaskRecord) => {
        try {
          return permits(current);
        } catch {
          return false;
        }
      };
    } catch {
      return () => false;
    }
  }
  private readonly store: JsonFileStore<TaskGraphStoreData>;
  private readonly acquireMutationLock: FileMutationLock;
  private readonly projectService?: Pick<ProjectService, 'getProject'>;
  private readonly localProjectIdFor?: (identity: string) => string | undefined;
  private readonly recordedChanges: TaskGraphServiceDeps['recordedChanges'];
  /** Set only while a function reached through `by` runs. */
  private readonly author = new AsyncLocalStorage<ChangeAuthor>();
  /**
   * archive#1501, seam S4. Captured with `projectService` at this
   * Module's construction seam, so the two can never answer differently about
   * the same project during this graph's lifetime.
   */
  private readonly projectResourceResolver?: ProjectResourceResolver;
  private readonly runGit: typeof execGit;
  private readonly orchestrationService: TaskDispatchOrchestration | undefined;
  private readonly fleetAssignmentProject?: TaskGraphServiceDeps['fleetAssignmentProject'];
  private readonly assignmentClaimService:
    | Pick<AssignmentClaimService, 'claim' | 'release' | 'status'>
    | undefined;
  private readonly resolveProjectWorkspace?: WorkspacePathResolver;
  private readonly workflowSidecarReader?: Pick<
    WorkflowSidecarService,
    'readState'
  >;
  private readonly logger?: TaskGraphServiceLogger;
  private readonly worktreeProvisioning: NonNullable<
    TaskGraphServiceDeps['worktreeProvisioning']
  >;
  /**
   * #4507: one in-process queue per Task for its worktree's provisioning,
   * recording and finalization, so two dispatches of one Task (or a
   * dispatch and its Task finishing) never race on the same checkout.
   */
  private readonly taskWorktreeCustody = new Map<string, Promise<unknown>>();
  /** #4507: Task-owned worktree records, kept out of the task store. */
  private readonly taskWorktrees: TaskWorktreeStore;
  private readonly isWorkspaceBusy?: (path: string) => boolean;
  private readonly stationId: () => string | null;
  /** Tasks whose worktree finalization waits for a running turn to end. */
  private readonly deferredTaskWorktrees = new Set<string>();
  /** Whether deferrals recorded by an earlier process were read back yet. */
  private deferredTaskWorktreesLoaded = false;

  constructor(projectHomeDir: string, deps: TaskGraphServiceDeps = {}) {
    this.worktreeProvisioning =
      deps.worktreeProvisioning ?? new WorktreeProvisioningService();
    this.taskWorktrees = new TaskWorktreeStore(
      projectHomeDir,
      deps.acquireMutationLock,
    );
    this.isWorkspaceBusy = deps.isWorkspaceBusy;
    this.stationId = deps.stationId ?? (() => null);
    this.orchestrationService = deps.orchestrationService;
    this.projectService = deps.projectService;
    this.localProjectIdFor = deps.localProjectIdFor;
    this.projectResourceResolver = deps.projectService
      ? buildProjectResourceResolver(projectHomeDir, deps.projectService)
      : undefined;
    this.runGit = deps.execGit ?? execGit;
    this.fleetAssignmentProject = deps.fleetAssignmentProject;
    this.assignmentClaimService = deps.assignmentClaimService;
    this.resolveProjectWorkspace = deps.resolveProjectWorkspace;
    this.workflowSidecarReader = deps.workflowSidecarReader;
    this.logger = deps.logger;
    this.recordedChanges = deps.recordedChanges;
    this.storePath = join(projectHomeDir, 'task-graph.json');
    this.factoryStorePath = join(projectHomeDir, 'open-factory', 'runs.json');
    this.store = createTaskGraphStore(this.storePath);
    this.acquireMutationLock =
      deps.acquireMutationLock ?? acquireFileMutationLockAsync;
  }

  /**
   * The flow-agents task slug a dispatch of `task` should declare as
   * `metadata.taskSlug`, or undefined when there is none to declare
   * (archive#189 S4 — "populate `metadata.taskSlug` when Station starts a
   * builder session").
   *
   * Two conditions, both required, neither of them a heuristic:
   *
   *  1. `workItemRef` is a BARE flow-agents slug — the identity-grade join
   *     archive#594/#582 already established. A namespaced ref (`github:owner/repo#1`)
   *     names a work item, not a sidecar directory, and the slugified-title
   *     fallback is explicitly not used here: this value binds a session to a
   *     durable artifact, and archive#582 settled that a heuristic must never be
   *     presented as identity.
   *  2. That sidecar ALREADY EXISTS in the workspace THIS SESSION WILL RUN
   *     IN. `metadata.taskSlug` is create-or-resume downstream (`ensureTask`),
   *     so declaring an unverified slug would have Station manufacture
   *     `.kontourai/flow-agents/<slug>/` directories in the user's repo as a
   *     side effect of a read-side join. Station joins Builder runs; it does
   *     not invent them.
   *
   * The workspace checked is deliberately the dispatch's own
   * `runtimeConfig.cwd` and nothing else — the project's `workingDirectory` is
   * NOT a substitute, because a dispatch that supplies no cwd carries no
   * `projectSlug` either and its session resolves to `$HOME` rather than the
   * project directory. Checking one workspace and binding in another is how a
   * verified-existence check turns back into an unverified one. The tilde
   * expansion and `resolve` mirror `resolveStartSessionCwd` so a `~/…` cwd is
   * not a false negative.
   *
   * That mirroring is close, not identical, and the gap is worth naming: a
   * fresh dispatch runs through `resolveStartSessionCwd`, but the
   * already-exists branch of `startSession` binds the RAW input instead, so
   * for that branch the value attached is the unresolved one. A dispatch
   * always allocates a new `sessionId`, so it takes the fresh path; the caveat
   * matters only if that ever stops being true.
   *
   * Never throws: an unreadable or malformed sidecar means no slug, which
   * degrades to the correlation path rather than failing the dispatch.
   */
  private resolveDispatchTaskSlug(
    task: TaskRecord,
    cwd: string | undefined,
  ): string | undefined {
    const reader = this.workflowSidecarReader;
    const ref = normalizeText(task.workItemRef);
    if (!reader || !ref || !cwd || isNamespacedWorkItemRef(ref)) {
      return undefined;
    }
    if (!looksLikeWorkflowTaskSlugRef(ref)) return undefined;
    try {
      return reader.readState(resolve(expandTilde(cwd)), ref) ? ref : undefined;
    } catch (error) {
      this.logger?.warn('Could not read workflow sidecar for dispatch', {
        taskId: task.id,
        taskSlug: ref,
        error: errorMessage(error),
      });
      return undefined;
    }
  }

  private loadStore(): TaskGraphStoreData {
    return validateTaskGraphStoreData(this.store.read(), this.storePath);
  }

  /** Content equality reuses validation, never a filesystem or authorization decision. */
  private loadStoreForRead<T>(select: (data: TaskGraphStoreData) => T): T {
    let source: string | undefined;
    let hit: { snapshot: T } | undefined;
    let cloneFailed = false;
    try {
      const value = this.store.read((text) => {
        source = text;
        if (this.readCache?.text === text) {
          try {
            hit = { snapshot: structuredClone(select(this.readCache.data)) };
            return this.readCache.data;
          } catch {
            cloneFailed = true;
          }
        }
        this.readCache = undefined;
        return JSON.parse(text);
      });
      if (hit) return hit.snapshot;
      const data = validateTaskGraphStoreData(value, this.storePath);
      this.readCache = undefined;
      if (
        !cloneFailed &&
        source !== undefined &&
        source.length <= TASK_GRAPH_READ_CACHE_MAX_CHARS
      ) {
        try {
          this.readCache = { text: source, data: structuredClone(data) };
        } catch {
          // Valid JSON can exceed structuredClone's stack limit. Retention is optional.
        }
      }
      return select(data);
    } catch (error) {
      this.readCache = undefined;
      throw error;
    }
  }

  /**
   * A reservation has no durable provider session until its matching dispatch
   * record is published. If the process dies in that interval, its lease is
   * the explicit authority for a later mutation to restore the task's prior
   * state. A record that somehow contains both is rejected by schema
   * validation rather than guessing which side is authoritative.
   */
  private reconcileExpiredDispatchReservations(
    data: TaskGraphStoreData,
  ): TaskGraphStoreData {
    const now = Date.now();
    let changed = false;
    const tasks = data.tasks.map((task) => {
      const reservation = task.dispatchReservation;
      if (!reservation) return task;
      if (reservation.phase !== 'pre_provider') return task;
      if (Date.parse(reservation.expiresAt) > now) return task;
      changed = true;
      const { dispatchReservation: _reservation, ...unreserved } = task;
      return {
        ...unreserved,
        status: reservation.priorStatus,
        endedAt: reservation.priorEndedAt,
        dispatchedAt: reservation.priorDispatchedAt,
        sessionId: reservation.priorSessionId,
        updatedAt: new Date(now).toISOString(),
      };
    });
    return changed ? { ...data, tasks } : data;
  }

  async transferRoom<T extends { kind: string }>(
    input: TaskTransferRequest,
    run: (identity: {
      taskCreatedAt: string;
      taskDigest: string;
    }) => Promise<T>,
  ) {
    const release = await this.acquireMutationLock(
      `${this.storePath}.mutation`,
    );
    try {
      this.readCache = undefined;
      const author = this.author.getStore();
      if (this.recordedChanges && !author)
        throw new TaskChangeAuthorMissingError();
      const data = structuredClone(this.loadStore());
      const result = await transferTaskGraph(
        data,
        input,
        () => {
          validateTaskGraphStoreData(data, this.storePath);
          this.store.write(data);
          this.readCache = undefined;
        },
        run,
      );
      if (author) this.recordMoves(data, author);
      return result;
    } finally {
      await release();
    }
  }

  /**
   * Runs an authoritative transition against a newly read document while the
   * cross-process lock is held. The lock surrounds the read as well as the
   * durable write: an atomic rename alone prevents torn JSON but does not
   * prevent a stale instance from discarding another instance's task/link.
   */
  private async mutateStore<T>(
    transition: (data: TaskGraphStoreData) => {
      data: TaskGraphStoreData;
      result: T;
      /** Who has the changed Task now, when the Task does not say it. */
      heldByAgent?: string;
    },
  ): Promise<T> {
    const release = await this.acquireMutationLock(
      `${this.storePath}.mutation`,
    );
    try {
      this.readCache = undefined;
      const loaded = this.loadStore();
      const data = this.reconcileExpiredDispatchReservations(loaded);
      const next = transition(structuredClone(data));
      assertTransferFences(data, next.data);
      this.saveRecorded(
        next.data,
        [
          // Somebody else's save put these back. It is not that person's change.
          [
            taskChanges(loaded, data),
            { kind: 'station', reason: 'expired_start' },
          ],
          [
            taskChanges(data, next.data).map((change) =>
              next.heldByAgent
                ? { ...change, heldByAgent: next.heldByAgent }
                : change,
            ),
            this.author.getStore(),
          ],
        ],
        () => {
          validateTaskGraphStoreData(next.data, this.storePath);
          if (!hasTaskResumeFormat(data) && hasTaskResumeFormat(next.data))
            this.retainPreResumeSnapshot();
          this.store.write(next.data);
        },
      );
      return next.result;
    } finally {
      await release();
    }
  }

  /**
   * Saves the Task file together with who changed what
   * (`recorded-changes-store.ts` has the order). Runs under the store's lock.
   */
  private saveRecorded(
    data: TaskGraphStoreData,
    changes: readonly (readonly [TaskChange[], ChangeAuthor | undefined])[],
    write: () => void,
  ): void {
    if (!this.recordedChanges) {
      write();
      return;
    }
    const { store, stationId } = this.recordedChanges;
    const drafts = changes.flatMap(([list, author]) =>
      list.map((change) => {
        if (!author) throw new TaskChangeAuthorMissingError();
        return {
          ...change,
          projectId: this.recordedProjectId(change.projectId),
          author,
        };
      }),
    );
    if (drafts.length === 0) {
      write();
      return;
    }
    const station = stationId();
    // The file on disk still carries the numbers of the last save.
    store.settle(station, this.changeMarks(data));
    const ids = store.begin(station, drafts);
    // By both, because the id of a deleted Task can be used again.
    const last = new Map(
      (data.lastChanges ?? []).map((entry) => [
        `${entry.taskCreatedAt}:${entry.taskId}`,
        entry,
      ]),
    );
    for (const [index, { task }] of drafts.entries())
      last.set(`${task.createdAt}:${task.id}`, {
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        changeId: ids[index]!,
      });
    data.lastChanges = [...last.values()];
    try {
      write();
    } catch (error) {
      store.abandon(ids);
      throw error;
    }
    try {
      store.finish(ids);
    } catch (error) {
      // The change is saved and carries its number: the next save ends it.
      this.logger?.warn('A recorded Task change is not marked done yet', {
        error: errorMessage(error),
      });
    }
  }

  /**
   * A Task moves by its fence, which is saved with it and names the operation.
   * So the entry can follow it, also after a stop: only its author is lost then.
   */
  private recordMoves(data: TaskGraphStoreData, author: ChangeAuthor): void {
    if (!this.recordedChanges) return;
    const { store, stationId } = this.recordedChanges;
    for (const fence of data.transferFences ?? []) {
      const task = data.tasks.find((item) => item.id === fence.taskId);
      // `target` is a copy that has not arrived yet.
      if (!task || fence.phase === 'target') continue;
      try {
        store.add(stationId(), {
          id: `move:${fence.operation}:${fence.phase}`,
          at: new Date().toISOString(),
          projectId: this.recordedProjectId(task.projectId),
          task: { id: task.id, createdAt: task.createdAt },
          texts: [
            {
              field: fence.phase === 'source' ? 'moving_away' : 'moved_here',
            },
          ],
          author,
        });
      } catch (error) {
        this.logger?.warn('A moved Task is not recorded yet', {
          error: errorMessage(error),
        });
      }
    }
  }

  /** Where another store records a change to this Task (its Plan). */
  recordedPlace(taskId: string): RecordedPlace | undefined {
    const task = this.recordedChanges && this.readTaskView(taskId);
    return task
      ? {
          stationId: this.recordedChanges!.stationId(),
          projectId: this.recordedProjectId(task.projectId),
          task: { id: task.id, createdAt: task.createdAt },
        }
      : undefined;
  }

  /** An agent was given this Task's Plan: its history keeps what it read. */
  planGiven(taskId: string): void {
    const task = this.recordedChanges && this.readTaskView(taskId);
    if (task)
      this.recordedChanges!.store.planGiven({
        id: task.id,
        createdAt: task.createdAt,
      });
  }

  private recordedProjectId(identity: string): string {
    return this.localProjectIdFor?.(identity) ?? identity;
  }

  private changeMarks(data: TaskGraphStoreData): TaskChangeMark[] {
    const numbers = new Map(
      (data.lastChanges ?? []).map((entry) => [
        `${entry.taskCreatedAt}:${entry.taskId}`,
        entry.changeId,
      ]),
    );
    const here = new Set(
      data.tasks.map((task) => `${task.createdAt}:${task.id}`),
    );
    return [
      ...data.tasks.map((task) => ({
        task: { id: task.id, createdAt: task.createdAt },
        projectId: this.recordedProjectId(task.projectId),
        changeId: numbers.get(`${task.createdAt}:${task.id}`),
      })),
      // A deleted Task is gone from the file, its deletion is not.
      ...(data.lastChanges ?? [])
        .filter((entry) => !here.has(`${entry.taskCreatedAt}:${entry.taskId}`))
        .map((entry) => ({
          task: { id: entry.taskId, createdAt: entry.taskCreatedAt },
          changeId: entry.changeId,
        })),
    ];
  }

  /** At the start: ends what a stop left open, and notices a restored backup. */
  async settleRecordedChanges(): Promise<void> {
    const recorded = this.recordedChanges;
    if (!recorded) return;
    const release = await this.acquireMutationLock(
      `${this.storePath}.mutation`,
    );
    try {
      const data = this.loadStore();
      recorded.store.settle(recorded.stationId(), this.changeMarks(data));
      this.recordMoves(data, { kind: 'not_recorded', reason: 'stopped' });
    } finally {
      await release();
    }
  }

  /**
   * The functions that change Tasks, done by `author`. The product only gets
   * them here (`AuthoredTaskGraph`), so a caller that does not say who it is does not
   * compile. The author holds for that one call and what it awaits. `undefined`
   * is for a composition without sign-ins, in tests: a store that records
   * refuses it.
   */
  by(author: ChangeAuthor | undefined): TaskChanges {
    return new Proxy<TaskChanges>(this, {
      get: (_graph, name) => {
        const change: unknown = Reflect.get(this, name);
        return typeof change === 'function'
          ? (...input: unknown[]) =>
              this.asAuthor(author, () => Reflect.apply(change, this, input))
          : change;
      },
    });
  }

  private asAuthor<T>(author: ChangeAuthor | undefined, change: () => T): T {
    return author ? this.author.run(author, change) : change();
  }

  /**
   * #4554 format migration: before the first write that adds `endedAt` or
   * `resumes`, keep the document an older build can still read. The first
   * snapshot is kept; a failure refuses the write rather than migrating
   * without a way back. Runs under the store's mutation lock.
   */
  private retainPreResumeSnapshot(): void {
    const snapshot = taskGraphPreResumeSnapshotPath(this.storePath);
    if (!existsSync(this.storePath) || existsSync(snapshot)) return;
    copyFileSync(this.storePath, snapshot, fsConstants.COPYFILE_EXCL);
  }

  /** Short read/publication fence. Lock order: TaskGraph, sharing DB, Room DB.
   * The callback must be synchronous; never hold this lock over provider work.
   */
  async withTaskReadFence<T>(operation: () => T): Promise<T> {
    const release = await this.acquireMutationLock(
      `${this.storePath}.mutation`,
    );
    try {
      this.loadStore();
      const result = operation();
      if (result && typeof (result as { then?: unknown }).then === 'function')
        throw new Error('Task publication fence requires synchronous work');
      return result;
    } finally {
      await release();
    }
  }

  private readStore(): TaskGraphStoreData {
    return this.loadStoreForRead((data) => data);
  }

  /** Read-only task lookup used by capability descriptors. */
  private readStoreView(): TaskGraphStoreData {
    return this.loadStoreForRead((data) => data);
  }

  listTasks(projectId?: string): TaskRecord[] {
    const selected = this.loadStoreForRead(({ tasks }) =>
      projectId ? tasks.filter((task) => task.projectId === projectId) : tasks,
    );
    return selected.sort(mostRecentlyUpdatedFirst);
  }

  /**
   * Only rule out an empty reverse lookup. A match needs the entire recent
   * Task window in list order: later Tasks can gain or lose links while
   * the caller awaits authorization for an earlier one.
   */
  listRecentTaskIdsIfTurnReferenced(
    matches: (targetId: string) => boolean,
    limit: number,
  ): string[] {
    return this.loadStoreForRead(({ tasks, links }) => {
      if (
        !links.some(
          (link) => isTaskTurnReferenceLink(link) && matches(link.targetId),
        )
      )
        return [];
      return [...tasks]
        .sort(mostRecentlyUpdatedFirst)
        .slice(0, limit)
        .map((task) => task.id);
    });
  }

  countProjectTasks(projectRefs: readonly string[]): number {
    let count = 0;
    for (const task of this.readStore().tasks) {
      if (taskBelongsToProject(task, projectRefs)) count++;
    }
    return count;
  }

  /** One validated read. The caller must authorize each Task and chat before projection. */
  workMapCandidates() {
    const data = this.readStore();
    return {
      tasks: data.tasks,
      links: data.links,
      chats: data.workChats.filter((c) => c.linked),
      dispatches: data.dispatches,
      keeps: data.declaredPullRequestKeeps.map(stripDeclaredPullRequestKeep),
    };
  }

  taskBoundConversationIds(): ReadonlySet<string> {
    const { tasks, workChats, links, dispatches } = this.readStore();
    const ids = new Set(dispatches.map(({ sessionId }) => sessionId));
    for (const task of tasks) if (task.sessionId) ids.add(task.sessionId);
    for (const chat of workChats) if (chat.linked) ids.add(chat.conversationId);
    for (const link of links) {
      if (link.sourceType === 'task' && link.targetType === 'session')
        ids.add(link.targetId);
      if (link.targetType === 'task' && link.sourceType === 'session')
        ids.add(link.sourceId);
    }
    return ids;
  }

  /** Cache derived roots only after the owner has read and validated current bytes. */
  listWorkspaceRoots(): readonly string[] {
    const paths = this.loadStoreForRead(({ tasks }) => {
      if (this.readCache?.workspaceRoots) return [];
      return tasks.flatMap((task) => {
        const binding = task.workspaceBinding;
        return [
          typeof binding?.workingDirectory === 'string'
            ? resolve(expandTilde(binding.workingDirectory))
            : undefined,
          typeof binding?.repoRoot === 'string'
            ? resolve(expandTilde(binding.repoRoot))
            : undefined,
          typeof binding?.worktreePath === 'string'
            ? resolve(expandTilde(binding.worktreePath))
            : undefined,
        ].filter((path): path is string => typeof path === 'string');
      });
    });
    if (this.readCache?.workspaceRoots) return this.readCache.workspaceRoots;
    const roots = Object.freeze([...new Set(paths)]);
    if (this.readCache) this.readCache.workspaceRoots = roots;
    return roots;
  }

  /**
   * Personal-only, explicit lifecycle. Composition owns one reader per runtime
   * and must close it; this does not authorize a hosted or external caller.
   * No route/runtime caller is installed by the Task search tracer (#1413).
   */
  createPersonalSearchReader(stationId: string) {
    return createIsolatedTaskSearch({ storePath: this.storePath, stationId });
  }

  private readStoredTask(taskId: string): PersistedTaskRecord | null {
    return this.loadStoreForRead(
      (data) => data.tasks.find((task) => task.id === taskId) ?? null,
    );
  }

  readTask(taskId: string): TaskRecord | null {
    return this.readStoredTask(taskId);
  }

  /**
   * Minimal read authority for protected turn references. A malformed legacy
   * tuple must degrade only that answer to the opaque unavailable state; it
   * must not make every Task unreadable or weaken the strict generic store
   * validator used by all normal graph reads and mutations.
   */
  readTaskTurnReferenceScope(taskId: string): { projectId: string } | null {
    try {
      return this.loadStoreForRead(({ tasks }) => {
        const task = tasks.find((item) => item.id === taskId);
        return task ? { projectId: task.projectId } : null;
      });
    } catch (error) {
      if (!(error instanceof TaskGraphStoreShapeError)) throw error;
      const raw = this.store.read() as unknown;
      if (!isPlainObject(raw) || !Array.isArray(raw.tasks)) return null;
      const task = raw.tasks.find(
        (item): item is Record<string, unknown> =>
          isPlainObject(item) && item.id === taskId,
      );
      return task && typeof task.projectId === 'string' && task.projectId.trim()
        ? { projectId: task.projectId }
        : null;
    }
  }

  /** Minimal read authority for protected authored-input references. */
  readTaskUserInputReferenceScope(
    taskId: string,
  ): { projectId: string } | null {
    return this.readTaskTurnReferenceScope(taskId);
  }

  /** Non-persisting counterpart to `readTask` for capability intent binding. */
  readTaskView(taskId: string): TaskRecord | null {
    return this.readStoredTask(taskId);
  }

  async readTaskForOpen(taskId: string): Promise<TaskRecord | null> {
    const stored = this.readStoredTask(taskId);
    if (!stored) return null;
    const { dispatchReservation, ...task } = stored;
    const status = dispatchReservation ? { statusLocked: true as const } : {};
    const workspaceBinding = await this.resolveWorkspaceForOpen(task);
    const projection = taskWorktreeProjection(this.taskWorktreeState(task));
    const worktree = projection.taskWorktree;
    if (!worktree)
      return { ...task, ...status, workspaceBinding, ...projection };
    // #4507: the Task's own worktree is where its work is. The Project
    // checkout stays `workingDirectory`; the Task view's existing "Task
    // worktree" and branch rows show the Task's checkout.
    return {
      ...task,
      ...status,
      workspaceBinding: {
        ...workspaceBinding,
        worktreePath: worktree.path,
        branch: worktree.branch,
      },
      taskWorktree: worktree,
    };
  }

  /**
   * #4507 for a Tasks list: each Task's worktree projection, as
   * {@link readTaskForOpen} computes it, from one worktree-record read for
   * the whole list. Only the projection fields are added; the Task's stored
   * `workspaceBinding` is left as recorded. While the record store cannot be
   * read, each Task with a repository root costs one `existsSync` of its
   * default worktree path (the same fallback `readTaskForOpen` makes); a
   * Project's list is bounded by its Task count, and that state is a fault.
   */
  projectTaskWorktrees<T extends TaskRecord>(tasks: readonly T[]): T[] {
    if (!tasks.length) return [];
    const listed = this.taskWorktrees.listState();
    const entries =
      listed.state === 'listed'
        ? new Map(listed.entries.map(({ taskId, entry }) => [taskId, entry]))
        : undefined;
    return tasks.map((task) => {
      const entry = entries?.get(task.id);
      const read = !entries
        ? ({ state: 'unreadable' } as const)
        : entry?.taskCreatedAt === task.createdAt
          ? ({ state: 'recorded', entry } as const)
          : ({ state: 'none' } as const);
      const projection = taskWorktreeProjection(
        this.taskWorktreeStateFrom(task, read),
      );
      return projection.taskWorktree || projection.taskWorktreeUnknown
        ? { ...task, ...projection }
        : task;
    });
  }

  /**
   * #4507: {@link taskWorkingDirectory} for a Task record read from the
   * store, which never carries the worktree projection itself.
   */
  taskWorkingDirectory(
    task: Pick<TaskRecord, 'id' | 'createdAt' | 'workspaceBinding'>,
  ): string | undefined {
    const state = this.taskWorktreeState(task);
    const worktree =
      state.state === 'recorded' ? state.entry.worktree : undefined;
    return taskWorkingDirectory({
      workspaceBinding: task.workspaceBinding,
      ...(state.state === 'unknown' ? { taskWorktreeUnknown: true } : {}),
      ...(worktree
        ? { taskWorktree: { path: worktree.path, branch: worktree.branch } }
        : {}),
    });
  }

  /**
   * #4507: the Task's worktree record, or `unknown` when the record store
   * cannot be read and a worktree exists at the Task's default derived path
   * (where Task dispatch makes it). A Task with nothing there falls back to
   * its Project checkout, as a shared Project's Task does.
   */
  private taskWorktreeState(
    task: Pick<TaskRecord, 'id' | 'createdAt' | 'workspaceBinding'>,
  ):
    | { state: 'recorded'; entry: TaskWorktreeEntry }
    | { state: 'none' }
    | { state: 'unknown' } {
    return this.taskWorktreeStateFrom(
      task,
      this.taskWorktrees.readState(task.id, task.createdAt),
    );
  }

  /** {@link taskWorktreeState} from a record read already made. */
  private taskWorktreeStateFrom(
    task: Pick<TaskRecord, 'id' | 'createdAt' | 'workspaceBinding'>,
    read:
      | { state: 'recorded'; entry: TaskWorktreeEntry }
      | { state: 'none' }
      | { state: 'unreadable' },
  ):
    | { state: 'recorded'; entry: TaskWorktreeEntry }
    | { state: 'none' }
    | { state: 'unknown' } {
    if (read.state !== 'unreadable') return read;
    const root = task.workspaceBinding?.repoRoot;
    return root && existsSync(defaultTaskWorktreePath(root, task.id))
      ? { state: 'unknown' }
      : { state: 'none' };
  }

  /**
   * A create that names a work item already the primary item of an open
   * Task (see `openTaskForWorkItem`) throws `TaskWorkItemTakenError`,
   * decided under the store's mutation lock. `workItemProvenance` is the
   * caller's statement that it checked the Project's board offered the ref
   * (`TaskRecord.workItemProvenance`).
   */
  async createTask(
    input: TaskCreateInput,
    clientOrigin?: ClientOrigin,
    taskId: string = crypto.randomUUID(),
    authorize?: () => boolean,
    options: {
      workItemProvenance?: 'project-board';
      chat?: NewTaskChat;
    } = {},
  ): Promise<TaskRecord> {
    const created = await this.createTaskRecord(
      input,
      clientOrigin,
      taskId,
      authorize,
      options.workItemProvenance
        ? { provenance: options.workItemProvenance, onTaken: 'refuse' }
        : { onTaken: 'refuse' },
      options.chat,
    );
    return created.task;
  }

  /**
   * Start Task on a tracker item (#4003). A work item is the primary item of
   * at most one Task that is not done or canceled, in any Project
   * (docs/design/tracker-backed-tasks.md "Cardinality"): when such a Task
   * exists it is returned with `existing: true` and nothing is written. The
   * check runs under the store's mutation lock, so two concurrent starts
   * create one Task.
   */
  async createTaskForWorkItem(
    input: TaskCreateInput & { workItemRef: string },
    workItemObservedAt: string,
    clientOrigin?: ClientOrigin,
    authorize?: () => boolean,
    workItemNativeId?: string,
  ): Promise<{ task: TaskRecord; existing: boolean }> {
    if (!normalizeText(input.workItemRef))
      throw new Error('workItemRef is required');
    // Start Task observed only a ref the Project's board offered.
    return this.createTaskRecord(
      input,
      clientOrigin,
      crypto.randomUUID(),
      authorize,
      {
        workItemObservedAt,
        workItemNativeId,
        provenance: 'project-board',
        onTaken: 'return-existing',
      },
    );
  }

  /**
   * The open Task whose primary work item is `workItemRef` as seen from
   * `projectId`: any Project's board-checked Task when `boardChecked`, else
   * only that Project's (see `openTaskForWorkItem`).
   */
  findOpenTaskForWorkItem(
    workItemRef: string,
    where: { projectId: string; boardChecked: boolean },
  ): TaskRecord | null {
    return (
      openTaskForWorkItem(this.readStore().tasks, workItemRef, {
        ...where,
        sameProject: (a, b) => this.sameProject(a, b),
      }) ?? null
    );
  }

  /**
   * The slug of the Project a Task names. A Task's `projectId` is the slug it
   * was created with; a Project that cannot be read keeps that value, and the
   * Agent resolution then refuses it.
   */
  private projectSlugFor(projectId: string): string {
    try {
      return this.projectService?.getProject(projectId)?.slug || projectId;
    } catch {
      return projectId;
    }
  }

  /** Whether two Project identities (ids or slugs) name one Project. */
  sameProject(a: string, b: string): boolean {
    if (a === b) return true;
    const resolve = this.localProjectIdFor;
    if (!resolve) return false;
    const left = resolve(a);
    return left !== undefined && left === resolve(b);
  }

  /** All relationship state shares the cross-process TaskGraph lock and receipts. */
  async setTaskParent(
    input: TaskParentMutationInput,
    authority: TaskRelationshipAuthority,
  ): Promise<TaskParentMutationResult> {
    if (
      !validTaskIdentity(input.child) ||
      (input.parent !== null && !validTaskIdentity(input.parent)) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 0
    )
      throw new TaskRelationshipError('invalid');
    return this.mutateStore((data) => {
      const child = requireRelationshipTask(data.tasks, input.child);
      const parent = input.parent
        ? requireRelationshipTask(data.tasks, input.parent)
        : undefined;
      const previous = child.parent
        ? requireRelationshipTask(data.tasks, child.parent)
        : undefined;
      authorizeRelationship(authority, [
        child,
        ...(parent ? [parent] : []),
        ...(previous ? [previous] : []),
      ]);
      const fingerprint = relationshipFingerprint('parent', input);
      const prior = relationshipReplay(data, input.operationId, fingerprint);
      if (prior) {
        if (!('child' in prior)) throw new TaskRelationshipError('conflict');
        return { data, result: prior };
      }
      if ((child.relationshipRevision ?? 0) !== input.expectedRevision)
        throw new TaskRelationshipError('conflict');
      if (parent) validateParentChain(data.tasks, child, parent, authority);
      const result: TaskParentMutationResult = {
        child: input.child,
        parent: input.parent,
        previousParent: child.parent ?? null,
        revision: (child.relationshipRevision ?? 0) + 1,
      };
      child.parent = input.parent ?? undefined;
      child.relationshipRevision = result.revision;
      data.relationshipReceipts.push({
        operationId: input.operationId,
        fingerprint,
        result,
      });
      authorizeRelationship(authority, [
        child,
        ...(parent ? [parent] : []),
        ...(previous ? [previous] : []),
      ]);
      return { data, result };
    });
  }

  async createChildTask(
    input: TaskChildCreateInput,
    authority: TaskRelationshipAuthority,
  ): Promise<{ task: TaskRecord; relationship: TaskParentMutationResult }> {
    if (!validTaskIdentity(input.parent))
      throw new TaskRelationshipError('invalid');
    if (
      Object.keys(input.task).some(
        (key) =>
          ![
            'projectId',
            'title',
            'description',
            'priority',
            'skillName',
            'agentId',
          ].includes(key),
      ) ||
      validateTaskCreateInput(input.task).length
    )
      throw new TaskRelationshipError('invalid');
    const fingerprint = relationshipFingerprint('create-child', input);
    const { task: preparedTask } = await this.prepareTaskRecord(input.task);
    return this.mutateStore((data) => {
      const parent = requireRelationshipTask(data.tasks, input.parent);
      authorizeRelationship(authority, [parent]);
      const prior = relationshipReplay(data, input.operationId, fingerprint);
      if (prior) {
        if (!('child' in prior)) throw new TaskRelationshipError('conflict');
        const task = requireRelationshipTask(data.tasks, prior.child);
        authorizeRelationship(authority, [parent, task]);
        return { data, result: { task, relationship: prior } };
      }
      const task: TaskRecord = {
        ...preparedTask,
        parent: input.parent,
        relationshipRevision: 1,
      };
      authorizeRelationship(authority, [parent, task]);
      validateParentChain(data.tasks, task, parent, authority);
      const result: TaskParentMutationResult = {
        child: taskIdentity(task),
        parent: input.parent,
        previousParent: null,
        revision: 1,
      };
      data.tasks.push(task);
      data.relationshipReceipts.push({
        operationId: input.operationId,
        fingerprint,
        result,
      });
      return { data, result: { task, relationship: result } };
    });
  }

  async setTaskWorkChat(
    input: TaskWorkChatMutationInput,
    authority: TaskRelationshipAuthority,
  ): Promise<TaskWorkChatMutationResult> {
    if (
      !validTaskIdentity(input.task) ||
      typeof input.conversationId !== 'string' ||
      !input.conversationId.trim() ||
      input.conversationId !== input.conversationId.trim() ||
      input.conversationId.length > 4096 ||
      typeof input.linked !== 'boolean' ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 0
    )
      throw new TaskRelationshipError('invalid');
    return this.mutateStore((data) => {
      const task = requireRelationshipTask(data.tasks, input.task);
      const project = authorizeRelationship(authority, [task]);
      if (!authority.canReadConversation(input.conversationId, project))
        throw new TaskRelationshipError('unavailable');
      const fingerprint = relationshipFingerprint('work-chat', input);
      const prior = relationshipReplay(data, input.operationId, fingerprint);
      if (prior) {
        if (!('conversationId' in prior))
          throw new TaskRelationshipError('conflict');
        return { data, result: prior };
      }
      const existing = data.workChats.find(
        (chat) =>
          sameTask(chat.task, input.task) &&
          chat.conversationId === input.conversationId,
      );
      if ((existing?.revision ?? 0) !== input.expectedRevision)
        throw new TaskRelationshipError('conflict');
      const result: TaskWorkChatMutationResult = {
        task: input.task,
        conversationId: input.conversationId,
        linked: input.linked,
        revision: (existing?.revision ?? 0) + 1,
      };
      if (existing) Object.assign(existing, result);
      else data.workChats.push(structuredClone(result));
      data.relationshipReceipts.push({
        operationId: input.operationId,
        fingerprint,
        result,
      });
      authorizeRelationship(authority, [task]);
      if (!authority.canReadConversation(input.conversationId, project))
        throw new TaskRelationshipError('unavailable');
      return { data, result };
    });
  }

  listTaskChildren(
    identity: TaskIdentity,
    authority: TaskRelationshipAuthority,
  ): TaskRecord[] {
    const data = this.readStore();
    const parent = requireRelationshipTask(data.tasks, identity);
    relationshipProject(authority, [parent]);
    if (!authority.canReadTask(parent))
      throw new TaskRelationshipError('unavailable');
    return data.tasks
      .filter((task) => task.parent && sameTask(task.parent, identity))
      .filter((task) => {
        try {
          relationshipProject(authority, [parent, task]);
          return authority.canReadTask(task);
        } catch {
          return false;
        }
      })
      .map((task) => ({ ...task, parent: undefined }));
  }

  /** Exact candidate lookup retains the unlink tombstone revision for relinking. */
  readTaskWorkChat(
    identity: TaskIdentity,
    conversationId: string,
    authority: TaskRelationshipAuthority,
  ): TaskWorkChatMutationResult {
    const data = this.readStore();
    const task = requireRelationshipTask(data.tasks, identity);
    const project = relationshipProject(authority, [task]);
    if (
      !authority.canReadTask(task) ||
      !authority.canReadConversation(conversationId, project)
    )
      throw new TaskRelationshipError('unavailable');
    const existing = data.workChats.find(
      (chat) =>
        sameTask(chat.task, identity) && chat.conversationId === conversationId,
    );
    return existing
      ? structuredClone(existing)
      : { task: identity, conversationId, linked: false, revision: 0 };
  }

  /** Discovery only; callers must authorize the exact Task and Conversation before disclosure. */
  listTaskWorkChatCandidates() {
    return this.readStore()
      .workChats.filter((chat) => chat.linked)
      .map((chat) => structuredClone(chat));
  }

  listTaskWorkChats(
    identity: TaskIdentity,
    authority: TaskRelationshipAuthority,
  ): { conversationId: string; revision: number }[] {
    const data = this.readStore();
    const task = requireRelationshipTask(data.tasks, identity);
    const project = relationshipProject(authority, [task]);
    if (!authority.canReadTask(task))
      throw new TaskRelationshipError('unavailable');
    return data.workChats
      .filter(
        (chat) =>
          chat.linked &&
          sameTask(chat.task, identity) &&
          authority.canReadConversation(chat.conversationId, project),
      )
      .map((chat) => ({
        conversationId: chat.conversationId,
        revision: chat.revision,
      }));
  }

  private async prepareTaskRecord(
    input: TaskCreateInput,
    clientOrigin?: ClientOrigin,
    taskId: string = crypto.randomUUID(),
  ) {
    const sourceSurface = metricSourceSurface(
      input.workspaceBinding?.sourceSurface,
    );
    const errors = validateTaskCreateInput(input);
    if (errors.length > 0) {
      taskWorkspaceBindingTotal.add(1, {
        outcome: 'unavailable',
        source_surface: sourceSurface,
      });
      throw new Error(errors.join('; '));
    }

    const now = new Date().toISOString();
    const workspaceBinding = await this.captureWorkspaceBinding(
      input,
      now,
      sourceSurface,
    );
    const task: TaskRecord = {
      id: taskId,
      projectId: input.projectId.trim(),
      title: input.title.trim(),
      description: normalizeText(input.description),
      priority: input.priority ?? 'normal',
      status: 'todo',
      skillName: normalizeText(input.skillName) || undefined,
      agentId: input.shapingSource
        ? undefined
        : normalizeText(input.agentId) || undefined,
      createdBy: normalizeText(input.createdBy) || 'user',
      createdAt: now,
      updatedAt: now,
      ...(clientOrigin
        ? {
            createdClientOrigin: clientOrigin,
            updatedClientOrigin: clientOrigin,
          }
        : {}),
      workspaceBinding,
      sourceProvider: normalizeText(input.sourceProvider) || undefined,
      workItemRef: normalizeText(input.workItemRef) || undefined,
    };

    return { task, workspaceBinding, sourceSurface };
  }

  private async createTaskRecord(
    input: TaskCreateInput,
    clientOrigin: ClientOrigin | undefined,
    taskId: string,
    authorize: (() => boolean) | undefined,
    workItem: {
      workItemObservedAt?: string;
      workItemNativeId?: string;
      provenance?: 'project-board';
      /** An open Task for the ref: return it, or throw `TaskWorkItemTakenError`. */
      onTaken: 'return-existing' | 'refuse';
    },
    chat?: NewTaskChat,
  ): Promise<{ task: TaskRecord; existing: boolean }> {
    const {
      task: preparedTask,
      workspaceBinding,
      sourceSurface,
    } = await this.prepareTaskRecord(input, clientOrigin, taskId);
    const task: TaskRecord = {
      ...preparedTask,
      ...(workItem.workItemNativeId
        ? { workItemNativeId: workItem.workItemNativeId }
        : {}),
      ...(workItem.workItemObservedAt
        ? { workItemObservedAt: workItem.workItemObservedAt }
        : {}),
      ...(workItem.provenance && normalizeText(input.workItemRef)
        ? { workItemProvenance: workItem.provenance }
        : {}),
    };

    const persisted = await this.mutateStore((data) => {
      const source = input.shapingSource;
      const acceptedTaskId = source
        ? data.links.find(
            (link) =>
              link.sourceType === 'task' &&
              link.targetType === 'session' &&
              link.targetId === source.sessionId &&
              link.relationType === 'spawned_session' &&
              link.metadata?.shapingTurnId === source.turnId,
          )?.sourceId
        : undefined;
      const prior = data.tasks.find(
        (existing) => existing.id === (acceptedTaskId ?? task.id),
      );
      if (authorize && !authorize())
        throw new Error(
          input.githubIssueImport
            ? 'Issue import is no longer available'
            : 'Shaping source is no longer available',
        );
      if (prior && input.shapingSource) {
        if (prior.projectId !== task.projectId)
          throw new TaskProposalProjectConflictError();
        return { data, result: { task: prior, existing: true } };
      }
      if (prior) {
        throw new Error(`Task '${task.id}' already exists`);
      }
      // At most one open Task per work item, for every create that names
      // one (review F5), decided here under the mutation lock.
      const open = task.workItemRef
        ? openTaskForWorkItem(data.tasks, task.workItemRef, {
            projectId: task.projectId,
            boardChecked: task.workItemProvenance === 'project-board',
            sameProject: (a, b) => this.sameProject(a, b),
          })
        : undefined;
      if (open) {
        if (workItem.onTaken === 'return-existing')
          return { data, result: { task: open, existing: true } };
        throw new TaskWorkItemTakenError({
          id: open.id,
          projectId: open.projectId,
        });
      }
      return {
        data: {
          ...data,
          tasks: [...data.tasks, task],
          // As linked by hand: it can be taken back, and binds nothing.
          workChats: chat?.current()
            ? [
                ...data.workChats,
                {
                  task: { taskId: task.id, taskCreatedAt: task.createdAt },
                  conversationId: chat.conversationId,
                  linked: true,
                  revision: 1,
                },
              ]
            : data.workChats,
          links: input.shapingSource
            ? [
                ...data.links,
                {
                  id: crypto.randomUUID(),
                  sourceType: 'task' as const,
                  sourceId: task.id,
                  targetType: 'session' as const,
                  targetId: input.shapingSource.sessionId,
                  relationType: 'spawned_session' as const,
                  confidence: 1,
                  createdAt: task.createdAt,
                  source: 'user' as const,
                  ...(clientOrigin ? { clientOrigin } : {}),
                  metadata: { shapingTurnId: input.shapingSource.turnId },
                },
              ]
            : data.links,
        },
        result: { task, existing: false },
      };
    });
    taskWorkspaceBindingTotal.add(1, {
      outcome: workspaceBinding.availability,
      source_surface: sourceSurface,
    });
    return persisted;
  }

  /** Owner-local idempotent creation for a bounded caller intent. */
  async createTaskIdempotent(
    input: TaskCreateInput,
    namespace: string,
    operationId: string,
    clientOrigin?: ClientOrigin,
    authorize?: () => boolean,
  ): Promise<TaskRecord> {
    const digest = crypto
      .createHash('sha256')
      .update(`${namespace}:${operationId}`)
      .digest();
    // Deterministic owner identity in the canonical UUIDv4 shape the Task store accepts.
    digest[6] = (digest[6] & 0x0f) | 0x40;
    digest[8] = (digest[8] & 0x3f) | 0x80;
    const hex = digest.subarray(0, 16).toString('hex');
    const taskId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    const assertAuthorized = () => {
      if (authorize && !authorize())
        throw new Error('Task creation is no longer authorized');
    };
    assertAuthorized();
    const existing = this.readTask(taskId);
    if (existing) return this.assertIdempotentTask(existing, input, taskId);
    try {
      return await this.createTask(input, clientOrigin, taskId, authorize);
    } catch (error) {
      const replay = this.readTask(taskId);
      if (replay) {
        assertAuthorized();
        return this.assertIdempotentTask(replay, input, taskId);
      }
      throw error;
    }
  }

  private assertIdempotentTask(
    existing: TaskRecord,
    input: TaskCreateInput,
    taskId: string,
  ): TaskRecord {
    if (
      existing.projectId !== input.projectId.trim() ||
      existing.title !== input.title.trim() ||
      // Stored as an empty text when none was given.
      (existing.description || undefined) !==
        (normalizeText(input.description) || undefined) ||
      existing.priority !== (input.priority ?? 'normal') ||
      existing.agentId !== (normalizeText(input.agentId) || undefined)
    )
      throw new Error(
        `Task create operation '${taskId}' conflicts with its original input`,
      );
    return existing;
  }

  private async captureWorkspaceBinding(
    input: TaskCreateInput,
    capturedAt: string,
    sourceSurface: string,
  ): Promise<TaskWorkspaceBinding> {
    try {
      return await this.deriveWorkspaceBinding(
        input.projectId.trim(),
        input.workspaceBinding,
        capturedAt,
      );
    } catch (error) {
      taskWorkspaceBindingTotal.add(1, {
        outcome:
          error instanceof Error &&
          error.message.startsWith('workspaceBinding.')
            ? 'ambiguous'
            : 'unavailable',
        source_surface: sourceSurface,
      });
      throw error;
    }
  }

  async startTaskRoomWork(
    taskId: string,
    expectedCreatedAt: string,
    /** The agent asked in the Task's chat. The Task itself does not name it. */
    agent?: string,
  ): Promise<{ task: TaskRecord; changed: boolean }> {
    return this.mutateStore<{ task: TaskRecord; changed: boolean }>((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task || task.createdAt !== expectedCreatedAt)
        throw new Error(`Task not found: ${taskId}`);
      if (task.dispatchReservation)
        throw new Error('Task dispatch is being established; status is locked');
      if (task.status !== 'todo' && task.status !== 'ready')
        return { data, result: { task, changed: false } };
      const next: TaskRecord = {
        ...task,
        status: 'in_progress',
        updatedAt: new Date().toISOString(),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) => (item.id === taskId ? next : item)),
        },
        result: { task: next, changed: true },
        ...(agent ? { heldByAgent: agent } : {}),
      };
    });
  }

  async updateTaskTitle(
    taskId: string,
    title: string,
    expectedCreatedAt: string,
    clientOrigin?: ClientOrigin,
  ): Promise<TaskRecord> {
    const trimmed = title.trim();
    if (!trimmed || trimmed.length > 512)
      throw new Error('Task title must contain 1–512 characters');
    return this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task || task.createdAt !== expectedCreatedAt)
        throw new Error(`Task not found: ${taskId}`);
      const next = {
        ...task,
        title: trimmed,
        updatedAt: new Date().toISOString(),
        ...(clientOrigin ? { updatedClientOrigin: clientOrigin } : {}),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) => (item.id === taskId ? next : item)),
        },
        result: next,
      };
    });
  }

  /**
   * Task-lifecycle boundary release (review finding #2, following the S4
   * ship): `session.exited` (`releaseClaimForSession`) only ever fires for
   * a REAL orchestrated session — the seeded `'task-dispatch'` path (a
   * dispatch with no Agent, or one that asks for `task-dispatch`, such as an
   * external monitor; `OrchestrationService.seedSessionRecord`, verified
   * against `orchestration-service.ts`) is a pure record write that emits NO
   * session-level event at all, so a task dispatched that way
   * would otherwise never release its claim until Station restarts
   * into a reconciliation sweep, and its own next dispatch would self-block
   * on the leaked claim. A task reaching `done`/`canceled` is a real,
   * always-reachable terminus for BOTH dispatch shapes, so every transition
   * into a terminal status releases the task's active claim here.
   */
  async updateTaskStatus(
    taskId: string,
    status: TaskStatus,
    clientOrigin?: ClientOrigin,
  ): Promise<TaskRecord> {
    const updated = await this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task) throw new TaskStatusNotFoundError('Task not found.');
      if (task.dispatchReservation) {
        throw new TaskStatusLockedError();
      }
      if (!canTransitionTaskStatus(task.status, status)) {
        throw new TaskStatusTransitionRefusedError(task.status, status);
      }
      const now = new Date().toISOString();
      // #4554: the end time is written with the move into an ended status
      // and never by a later write; an ended Task has no other transition.
      const ending =
        (status === 'done' || status === 'canceled') && task.status !== status;
      // #5066: the hold says why Station blocked the Task; any move
      // settles it. So does a stopped repair's reason.
      const {
        pullRequestWatchHold: _hold,
        repairStop: _stop,
        ...unheld
      } = task;
      const nextTask: TaskRecord = {
        ...(status === task.status ? task : unheld),
        status,
        updatedAt: now,
        ...(ending ? { endedAt: now } : {}),
        ...(clientOrigin ? { updatedClientOrigin: clientOrigin } : {}),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === taskId ? nextTask : item,
          ),
        },
        result: nextTask,
      };
    });
    if (status === 'done' || status === 'canceled') {
      await this.releaseClaimForTask(taskId, `task status -> ${status}`);
      // #4507: after the transition, not part of it: the outcome is
      // recorded on the Task's worktree, and the status answer never waits
      // on git.
      void this.finalizeTaskWorktree(taskId);
    }
    return updated;
  }

  /**
   * #3161: a PERSON's opt-in to close a Task when every pull request kept on
   * it is merged. There is no agent tool for this (the station-control table
   * names no route that reaches it), and the flag lives on the Task record:
   * a Task recreated under the same id starts without it.
   */
  async setCloseOnMerge(
    taskId: string,
    enabled: boolean,
    clientOrigin?: ClientOrigin,
  ): Promise<TaskRecord> {
    return this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task not found: ${taskId}`);
      if (task.status === 'done' || task.status === 'canceled')
        throw new Error(`Task is already ${task.status}`);
      const { closeOnMerge: _previous, ...rest } = task;
      const nextTask: PersistedTaskRecord = {
        ...rest,
        ...(enabled ? { closeOnMerge: true } : {}),
        updatedAt: new Date().toISOString(),
        ...(clientOrigin ? { updatedClientOrigin: clientOrigin } : {}),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === taskId ? nextTask : item,
          ),
        },
        result: nextTask,
      };
    });
  }

  /**
   * #5064: a PERSON reopens a Task the Project Overview auto-resolved after
   * its quiet period. The mark restarts that clock, so the Task returns to
   * the group its facts place it in. It is not a Task edit: `updatedAt`
   * stays, so the Tasks board keeps its order. No agent tool names the route.
   */
  async reopenOnOverview(
    taskId: string,
    clientOrigin?: ClientOrigin,
  ): Promise<TaskRecord> {
    return this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task not found: ${taskId}`);
      if (task.status === 'done' || task.status === 'canceled')
        throw new Error(`Task is already ${task.status}`);
      const nextTask: PersistedTaskRecord = {
        ...task,
        overviewReopenedAt: new Date().toISOString(),
        ...(clientOrigin ? { updatedClientOrigin: clientOrigin } : {}),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === taskId ? nextTask : item,
          ),
        },
        result: nextTask,
      };
    });
  }

  /**
   * #5066: a PERSON's choice whether this Task watches its kept pull
   * requests. `project` drops the Task's own choice. Like close-on-merge,
   * no agent tool reaches it.
   */
  async setPullRequestWatch(
    taskId: string,
    mode: TaskPullRequestWatchModeInput,
    clientOrigin?: ClientOrigin,
  ): Promise<TaskRecord> {
    return this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task not found: ${taskId}`);
      if (task.status === 'done' || task.status === 'canceled')
        throw new Error(`Task is already ${task.status}`);
      const { pullRequestWatch: _previous, ...rest } = task;
      const nextTask: PersistedTaskRecord = {
        ...rest,
        ...(mode === 'project' ? {} : { pullRequestWatch: mode }),
        updatedAt: new Date().toISOString(),
        ...(clientOrigin ? { updatedClientOrigin: clientOrigin } : {}),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === taskId ? nextTask : item,
          ),
        },
        result: nextTask,
      };
    });
  }

  /**
   * #5066: a watched pull request used every fix attempt. Move the Task to
   * `blocked` (the board's Needs you) with the failing checks named, when
   * that is a transition it may make now. A Task already blocked keeps its
   * status and gains the reason. Returns whether the Task was changed.
   */
  async holdTaskForPullRequestWatch(input: {
    taskId: string;
    hold: TaskPullRequestWatchHold;
  }): Promise<boolean> {
    return this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === input.taskId);
      if (
        !task ||
        task.dispatchReservation ||
        (task.status !== 'blocked' &&
          !canTransitionTaskStatus(task.status, 'blocked'))
      )
        return { data, result: false };
      const nextTask: PersistedTaskRecord = {
        ...task,
        status: 'blocked',
        pullRequestWatchHold: {
          checks: input.hold.checks.slice(0, 20).map((c) => c.slice(0, 200)),
          pullRequest: input.hold.pullRequest.slice(0, 300),
          at: input.hold.at,
        },
        updatedAt: new Date().toISOString(),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === input.taskId ? nextTask : item,
          ),
        },
        result: true,
      };
    });
  }

  /**
   * An isolated repair stopped: move its Task to `blocked` and keep why.
   * Applies only to the Task the repair was created for (`createdAt`), in a
   * status that may be blocked now. Returns whether the Task was changed.
   */
  async blockTaskForRepairStop(input: {
    taskId: string;
    createdAt: string;
    stop: IsolatedRepairStop;
  }): Promise<boolean> {
    return this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === input.taskId);
      if (
        !task ||
        task.createdAt !== input.createdAt ||
        task.dispatchReservation ||
        (task.status !== 'blocked' &&
          !canTransitionTaskStatus(task.status, 'blocked'))
      )
        return { data, result: false };
      const nextTask: PersistedTaskRecord = {
        ...task,
        status: 'blocked',
        repairStop: input.stop,
        updatedAt: new Date().toISOString(),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === input.taskId ? nextTask : item,
          ),
        },
        result: true,
      };
    });
  }

  /**
   * What close-out may act on, read without writing: the Task's incarnation
   * and the pull requests kept on it. `undefined` when there is nothing to
   * reconcile (flag off, Task gone or already settled, a status `done` is
   * not reachable from, dispatch being established, nothing kept).
   *
   * The incarnation (`taskCreatedAt`) travels with the plan so the close is
   * applied only to the Task the observation was for: the provider reads in
   * between are slow, and a Task recreated under the same id meanwhile is
   * not the one whose pull requests were read.
   */
  readCloseOutPlan(taskId: string):
    | {
        taskId: string;
        /** The incarnation the plan was read for. */
        taskCreatedAt: string;
        keeps: TaskKeptDeclaredPullRequest[];
      }
    | undefined {
    const data = this.readStore();
    const task = data.tasks.find((item) => item.id === taskId);
    const keeps = task ? keepsOf(data, task) : [];
    if (!task || !closeOutReachable(task) || keeps.length === 0)
      return undefined;
    return {
      taskId,
      taskCreatedAt: task.createdAt,
      keeps: keeps.map(stripDeclaredPullRequestKeep),
    };
  }

  /**
   * Move the Task to `done` because every pull request kept on it was
   * observed merged. Decided under the store lock, against the Task as it is
   * NOW: the same incarnation the observation was for, still opted in, a
   * transition `canTransitionTaskStatus` allows, and no keep that was not
   * observed (a pull request kept after the read blocks the close). Returns
   * whether the Task was moved.
   */
  async completeTaskOnMerge(input: {
    taskId: string;
    taskCreatedAt: string;
    /**
     * The keeps observed merged, by declaration and target. Every
     * declaration in one turn shares that turn's terminal event, so the
     * event cannot tell two kept pull requests of one turn apart.
     */
    mergedKeeps: readonly {
      declarationId: string;
      provider: string;
      host: string;
      repository: { owner: string; name: string };
      ref: string;
      nativeId: string;
    }[];
  }): Promise<boolean> {
    const moved = await this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === input.taskId);
      if (!task || task.createdAt !== input.taskCreatedAt)
        return { data, result: false };
      const keeps = keepsOf(data, task);
      if (
        !closeOutReachable(task) ||
        keeps.length === 0 ||
        !keeps.every((keep) =>
          input.mergedKeeps.some(
            (merged) =>
              // The target fields below already tell two keeps of one Task
              // apart (a Task keeps one pull request once); the declaration
              // is defense in depth, so a keep replaced under the same target
              // is not taken for the one that was read.
              merged.declarationId === keep.provenance.declarationId &&
              merged.provider === keep.provider &&
              merged.host === keep.host &&
              merged.repository.owner === keep.repository.owner &&
              merged.repository.name === keep.repository.name &&
              merged.ref === keep.ref &&
              merged.nativeId === keep.nativeId,
          ),
        )
      )
        return { data, result: false };
      const now = new Date().toISOString();
      const nextTask: PersistedTaskRecord = {
        ...task,
        status: 'done',
        updatedAt: now,
        endedAt: now,
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === input.taskId ? nextTask : item,
          ),
        },
        result: true,
      };
    });
    if (moved) {
      await this.releaseClaimForTask(input.taskId, 'task status -> done');
      void this.finalizeTaskWorktree(input.taskId);
    }
    return moved;
  }

  /**
   * #4554: the Station operator in person moves a tracker-backed Task from
   * `done` back to `ready` (owner-approved option B). Not a status
   * transition: `TASK_STATUS_TRANSITIONS` keeps `done: []`, and only this
   * method leaves `done`.
   *
   * Order, all inside the Task's worktree custody queue and one synchronous
   * store mutation (nothing is awaited under the store lock):
   * 1. the resumer's current authority (`authorize`), before anything about
   *    the Task, including a stored receipt, is disclosed;
   * 2. an authorized replay of the same `resumeId` by the same principal
   *    answers the immutable receipt and the Task as it is now, before the
   *    end-time compare a committed resume has already cleared;
   * 3. the compare and set on incarnation, status and `endedAt`, the window,
   *    the record bound, the dispatch reservation, the work item's other
   *    open Tasks, open turns and the kept worktree's occupancy;
   * 4. one write: `ready`, `endedAt`, `closeOnMerge` and the lead attachment
   *    (`sessionId`, `dispatchedAt`) cleared, and the resume record appended.
   *
   * Clearing the attachment is what keeps every automatic wake (Task
   * questions, tracker follow-ups) off the earlier lead: each wake and its
   * inbox placement re-check resolves `TaskRecord.sessionId`. Resume starts
   * no Session and sends nothing.
   *
   * The custody queue is process-local. Station runs one lifecycle writer
   * per home; a second process would need shared custody before this
   * ordering held across processes. The store write itself is serialized
   * across processes by the store's file lock.
   */
  async resumeTask(input: TaskResumeInput): Promise<TaskResumeResult> {
    const { taskId, request } = input;
    const now = input.now ?? Date.now;
    const permits = await this.prepareFactoryAdmission(taskId);
    const result = await this.withTaskWorktreeCustody(taskId, () =>
      this.mutateStore<TaskResumeResult>((data) => {
        // The route admitted the request before waiting for custody and the
        // lock; a preview turned off meanwhile must still refuse.
        if (!taskResumeStillAvailable(input))
          throw new TaskResumeRefusedError('task_resume_unavailable');
        const task = data.tasks.find((item) => item.id === taskId);
        // Unknown Task and refused authority answer alike.
        if (!task)
          throw new TaskResumeRefusedError('task_resume_not_permitted');
        let authorized = false;
        try {
          authorized = input.authorize(task) === true;
        } catch {
          authorized = false;
        }
        if (!authorized)
          throw new TaskResumeRefusedError('task_resume_not_permitted');

        const prior = task.resumes?.find(
          (record) => record.resumeId === request.resumeId,
        );
        if (prior) {
          if (prior.resumedBy !== input.principalId)
            throw new TaskResumeRefusedError('task_resume_not_permitted');
          if (
            prior.taskCreatedAt !== request.expectedCreatedAt ||
            prior.endedAt !== request.expectedEndedAt ||
            prior.reason !== request.reason ||
            prior.followUpsSeenThrough !== request.followUpsSeenThrough
          )
            throw new TaskResumeRefusedError('task_resume_conflict');
          return {
            data,
            result: { task, resume: prior, replayed: true },
          };
        }

        if (task.createdAt !== request.expectedCreatedAt)
          throw new TaskResumeRefusedError('task_resume_conflict');
        if (!isTaskResumeSupported(task))
          throw new TaskResumeRefusedError('task_resume_not_supported');
        if (task.status === 'canceled')
          throw new TaskResumeRefusedError('task_resume_canceled');
        if (task.status !== 'done')
          throw new TaskResumeRefusedError(
            // The person saw it ended; someone resumed it since.
            task.resumes?.some(
              (record) => record.endedAt === request.expectedEndedAt,
            )
              ? 'task_resume_conflict'
              : 'task_resume_not_ended',
          );
        if (task.endedAt === undefined)
          throw new TaskResumeRefusedError('task_resume_end_unknown');
        if (task.endedAt !== request.expectedEndedAt)
          throw new TaskResumeRefusedError('task_resume_conflict');
        const nowMs = now();
        if (nowMs - Date.parse(task.endedAt) > TASK_RESUME_WINDOW_MS)
          throw new TaskResumeRefusedError('task_resume_expired');
        if ((task.resumes?.length ?? 0) >= TASK_RESUME_MAX_PER_INCARNATION)
          throw new TaskResumeRefusedError('task_resume_limit');
        if (task.dispatchReservation)
          throw new TaskResumeRefusedError('task_resume_dispatch_reserved');
        const holder = openTaskForWorkItem(
          data.tasks.filter((item) => item.id !== taskId),
          task.workItemRef!,
          {
            projectId: task.projectId,
            boardChecked: true,
            sameProject: (a, b) => this.sameProject(a, b),
          },
        );
        if (holder)
          throw new TaskResumeRefusedError('task_resume_work_item_taken', {
            id: holder.id,
            projectId: holder.projectId,
          });
        // Every Session this incarnation dispatched, and its lead. Distinct
        // from the worktree check below: a Session may run elsewhere, and a
        // kept worktree may host a Session no dispatch record names.
        const sessionIds = [
          ...new Set([
            ...(task.sessionId ? [task.sessionId] : []),
            ...data.dispatches
              .filter(
                (dispatch) =>
                  dispatch.taskId === taskId &&
                  dispatch.createdAt >= task.createdAt,
              )
              .map((dispatch) => dispatch.sessionId),
          ]),
        ];
        let busy = true;
        try {
          const worktree = this.taskWorktrees.readState(taskId, task.createdAt);
          busy =
            worktree.state === 'unreadable' ||
            input.isTaskSessionTurnActive(sessionIds) !== false ||
            (worktree.state === 'recorded' &&
              this.isWorkspaceBusy?.(worktree.entry.worktree.path) !== false);
        } catch {
          busy = true;
        }
        if (busy) throw new TaskResumeRefusedError('task_resume_turn_running');

        if (!permits(task))
          throw new TaskResumeRefusedError('task_resume_not_permitted');
        const resumedAt = new Date(nowMs).toISOString();
        let previousLeadOwner: string | undefined;
        if (task.sessionId) {
          try {
            previousLeadOwner = input.leadOwnerOf?.(task.sessionId);
          } catch {
            previousLeadOwner = undefined;
          }
        }
        const resume: TaskResumeRecord = {
          resumeId: request.resumeId,
          taskId,
          taskCreatedAt: task.createdAt,
          fromStatus: 'done',
          endedAt: task.endedAt,
          resumedAt,
          resumedBy: input.principalId,
          ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
          reason: request.reason,
          ...(previousLeadOwner ? { previousLeadOwner } : {}),
          ...(task.sessionId ? { previousSessionId: task.sessionId } : {}),
          ...(task.dispatchedAt
            ? { previousDispatchedAt: task.dispatchedAt }
            : {}),
          ...(request.followUpsSeenThrough
            ? { followUpsSeenThrough: request.followUpsSeenThrough }
            : {}),
        };
        const {
          endedAt: _endedAt,
          closeOnMerge: _closeOnMerge,
          sessionId: _sessionId,
          dispatchedAt: _dispatchedAt,
          ...kept
        } = task;
        const resumed: PersistedTaskRecord = {
          ...kept,
          status: 'ready',
          updatedAt: resumedAt,
          ...(input.clientOrigin
            ? { updatedClientOrigin: input.clientOrigin }
            : {}),
          resumes: [...(task.resumes ?? []), resume],
        };
        return {
          data: {
            ...data,
            tasks: data.tasks.map((item) =>
              item.id === taskId ? resumed : item,
            ),
          },
          result: { task: resumed, resume, replayed: false },
        };
      }),
    );
    // A finalization deferred while the Task was ended has nothing to do now.
    if (!result.replayed) this.deferredTaskWorktrees.delete(taskId);
    return result;
  }

  async completeProposalAcceptance(
    taskId: string,
    source: { sessionId: string; turnId: string },
  ): Promise<void> {
    await this.mutateStore((data) => ({
      data: {
        ...data,
        links: data.links.map((link) =>
          link.sourceType === 'task' &&
          link.sourceId === taskId &&
          link.targetType === 'session' &&
          link.targetId === source.sessionId &&
          link.relationType === 'spawned_session' &&
          link.source === 'user' &&
          link.metadata?.shapingTurnId === source.turnId
            ? {
                ...link,
                metadata: { ...link.metadata, proposalBriefSaved: true },
              }
            : link,
        ),
      },
      result: undefined,
    }));
  }

  async createLink(input: RelationGraphLinkInput): Promise<RelationGraphLink> {
    const errors = validateRelationGraphLinkInput(input);
    if (errors.length > 0) {
      graphLinkCreatedTotal.add(1, {
        relation_type: input.relationType,
        source: input.source ?? 'system',
        outcome: 'rejected',
      });
      throw new Error(errors.join('; '));
    }

    const link: RelationGraphLink = {
      id: crypto.randomUUID(),
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      targetType: input.targetType,
      targetId: input.targetId,
      relationType: input.relationType,
      confidence: input.confidence ?? 1,
      createdAt: new Date().toISOString(),
      source: input.source ?? 'system',
      metadata: input.metadata,
    };

    const persisted = await this.mutateStore((data) => {
      const existing = data.links.find(
        (item) => linkIdentity(item) === linkIdentity(link),
      );
      if (existing) return { data, result: existing };
      return {
        data: { ...data, links: [...data.links, link] },
        result: link,
      };
    });
    graphLinkCreatedTotal.add(1, {
      relation_type: link.relationType,
      source: link.source,
      outcome: 'created',
    });
    return persisted;
  }

  async recordAutomationTaskRun(input: {
    taskId: string;
    createdAt: string;
    url: string;
    label: string;
    priorTasks: { taskId: string; createdAt: string }[];
    authorize: () => boolean;
    complete?: {
      sessionId: string;
      authorize: (sessionIds: string[]) => boolean;
    };
  }): Promise<void> {
    const completed = await this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === input.taskId);
      if (
        task?.createdAt !== input.createdAt ||
        task.createdBy !== 'automation-rule' ||
        !input.authorize()
      )
        return { data, result: false };
      const reference = {
        ...taskReferenceToRelationGraphLinkInput(task.id, {
          kind: 'external',
          targetId: input.url,
          metadata: { label: input.label, automationRun: true },
        }),
        source: 'system' as const,
      };
      const prior = new Map(
        input.priorTasks.map(({ taskId, createdAt }) => [taskId, createdAt]),
      );
      const references = [
        reference,
        ...data.tasks.flatMap((previous) =>
          previous.projectId === task.projectId &&
          previous.createdBy === 'automation-rule' &&
          previous.status !== 'canceled' &&
          previous.createdAt === prior.get(previous.id)
            ? [
                {
                  ...taskReferenceToRelationGraphLinkInput(task.id, {
                    kind: 'external',
                    targetId: `/tasks/${encodeURIComponent(previous.id)}`,
                    metadata: {
                      automationPriorTask: true,
                      label: previous.title,
                    },
                  }),
                  source: 'system' as const,
                },
              ]
            : [],
        ),
      ];
      const existing = new Set(data.links.map(linkIdentity));
      const added = references.filter(
        (link) => !existing.has(linkIdentity(link)),
      );
      const completed =
        input.complete?.sessionId === task.sessionId &&
        (task.status === 'in_progress' || task.status === 'review') &&
        !task.dispatchReservation &&
        keepsOf(data, task).length === 0 &&
        input.complete?.authorize(
          data.dispatches
            .filter((dispatch) => dispatch.taskId === task.id)
            .map((dispatch) => dispatch.sessionId),
        ) === true;
      if (added.length === 0 && !completed) return { data, result: false };
      const now = new Date().toISOString();
      return {
        data: {
          ...data,
          ...(completed
            ? {
                tasks: data.tasks.map((item) =>
                  item === task
                    ? {
                        ...item,
                        status: 'done' as const,
                        updatedAt: now,
                        endedAt: now,
                      }
                    : item,
                ),
              }
            : {}),
          links: [
            ...data.links,
            ...added.map((link) => ({
              ...link,
              id: crypto.randomUUID(),
              confidence: 1,
              createdAt: now,
            })),
          ],
        },
        result: completed,
      };
    });
    if (completed) {
      await this.releaseClaimForTask(input.taskId, 'task status -> done');
      void this.finalizeTaskWorktree(input.taskId);
    }
  }

  async createTaskReference(
    taskId: string,
    input: TaskReferenceInput,
    clientOrigin?: ClientOrigin,
    authorization?: TaskReferenceCommitAuthorization,
    narrativePin?: TaskAnswerNarrativePinCapture,
  ): Promise<RelationGraphLink> {
    const metricContext = {
      sourceSurface: metricSourceSurface(input.sourceSurface),
      kind: metricReferenceKind(input.kind),
    };
    const link = await this.mutateStore<{
      link: RelationGraphLink;
      outcome: 'existing' | 'created';
    }>((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task)
        this.rejectTaskReference(
          metricContext,
          'not-found',
          `Task not found: ${taskId}`,
        );
      // Recheck inside mutateStore, after its lock has reloaded the actual
      // Task. A route-side preflight cannot authorize a write queued behind a
      // competing mutation or a credential/session revocation.
      if (
        authorization &&
        !taskReferenceAuthorizationCurrent(authorization, task)
      ) {
        this.recordTaskReferenceOutcome(metricContext, 'rejected');
        throw new TaskReferenceAuthorizationError();
      }
      if (narrativePin && !narrativePin.isCurrent()) {
        this.recordTaskReferenceOutcome(metricContext, 'rejected');
        throw new TaskReferenceAuthorizationError();
      }
      const errors = validateTaskReferenceInput(input);
      if (errors.length > 0)
        this.rejectTaskReference(metricContext, 'invalid', errors.join('; '));
      const relationInput = taskReferenceToRelationGraphLinkInput(
        taskId,
        input,
      );
      const existing = data.links.find(
        (candidate) => linkIdentity(candidate) === linkIdentity(relationInput),
      );
      if (existing)
        return {
          data,
          result: { link: existing, outcome: 'existing' as const },
        };
      const references = data.links.filter(
        (candidate) =>
          candidate.sourceType === 'task' &&
          candidate.sourceId === taskId &&
          candidate.source === 'user',
      );
      if (references.length >= MAX_TASK_REFERENCES_PER_TASK) {
        this.rejectTaskReference(
          metricContext,
          'capacity',
          `Task may have at most ${MAX_TASK_REFERENCES_PER_TASK} references`,
        );
      }
      const created: RelationGraphLink = {
        id: crypto.randomUUID(),
        ...relationInput,
        confidence: relationInput.confidence ?? 1,
        createdAt: new Date().toISOString(),
        source: relationInput.source ?? 'system',
        ...(clientOrigin ? { clientOrigin } : {}),
      };
      const turnTargetId = input.kind === 'turn' ? created.targetId : undefined;
      const pin =
        turnTargetId && narrativePin?.associationRevision !== undefined
          ? {
              schemaVersion: 1 as const,
              taskId,
              turnTargetId,
              associationRevision: narrativePin.associationRevision,
              capturedAt: new Date().toISOString(),
            }
          : undefined;
      return {
        data: {
          ...data,
          links: [...data.links, created],
          ...(pin
            ? { answerNarrativePins: [...data.answerNarrativePins, pin] }
            : {}),
        },
        result: { link: created, outcome: 'created' as const },
      };
    });
    this.recordTaskReferenceOutcome(metricContext, link.outcome);
    return link.link;
  }

  /**
   * Atomically retain one exact declared PR identity.  This is intentionally
   * separate from generic external references: its receipt/tombstone and
   * curation provenance are TaskGraph-owned, while current provider access is
   * established by the route-owned authorization witness.
   */
  async keepDeclaredPullRequest(
    input: {
      taskId: string;
      operationId: string;
      provider: string;
      host: string;
      repository: { owner: string; name: string };
      ref: string;
      nativeId: string;
      provenance: TaskKeptDeclaredPullRequest['provenance'];
    },
    authorization: TaskReferenceCommitAuthorization,
  ): Promise<TaskKeptDeclaredPullRequestOutcome> {
    const fields = [
      input.taskId,
      input.operationId,
      input.provider,
      input.host,
      input.repository?.owner,
      input.repository?.name,
      input.ref,
      input.nativeId,
      input.provenance?.sessionId,
      input.provenance?.turnId,
      input.provenance?.toolCallId,
      input.provenance?.declarationId,
      input.provenance?.eventId,
    ];
    if (
      fields.some(
        (value) =>
          typeof value !== 'string' || value.length < 1 || value.length > 4096,
      )
    )
      throw new TaskDeclaredOutputKeepConflictError();
    const targetKey = JSON.stringify({
      provider: input.provider,
      host: input.host,
      repository: input.repository,
      ref: input.ref,
      nativeId: input.nativeId,
    });
    const fingerprint = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          targetKey,
          provenance: input.provenance,
        }),
      )
      .digest('hex');
    return this.mutateStore<TaskKeptDeclaredPullRequestOutcome>((data) => {
      const task = data.tasks.find(
        (candidate) => candidate.id === input.taskId,
      );
      if (!task || !taskReferenceAuthorizationCurrent(authorization, task))
        throw new TaskReferenceAuthorizationError();
      const existingOperation = data.declaredPullRequestKeeps.find(
        (keep) =>
          keep.taskId === input.taskId &&
          keep.operationId === input.operationId,
      );
      if (existingOperation) {
        if (existingOperation.fingerprint !== fingerprint)
          throw new TaskDeclaredOutputKeepConflictError();
        return {
          data,
          result: {
            outcome: 'already-kept' as const,
            reference: stripDeclaredPullRequestKeep(existingOperation),
          },
        };
      }
      const deletedOperation = data.declaredPullRequestKeepTombstones.find(
        (entry) =>
          entry.taskId === input.taskId &&
          entry.operationId === input.operationId,
      );
      if (deletedOperation) {
        if (deletedOperation.fingerprint !== fingerprint)
          throw new TaskDeclaredOutputKeepConflictError();
        throw new TaskDeclaredOutputKeepDeletedError();
      }
      const exactTarget = data.declaredPullRequestKeeps.find(
        (keep) => keep.taskId === input.taskId && keep.targetKey === targetKey,
      );
      if (exactTarget)
        return {
          data,
          result: {
            outcome: 'already-kept' as const,
            reference: stripDeclaredPullRequestKeep(exactTarget),
          },
        };
      if (
        data.declaredPullRequestKeepTombstones.some(
          (entry) =>
            entry.taskId === input.taskId && entry.targetKey === targetKey,
        )
      )
        throw new TaskDeclaredOutputKeepDeletedError();
      if (
        data.declaredPullRequestKeeps.length >= 512 ||
        data.declaredPullRequestKeepTombstones.length >= 512
      )
        throw new TaskDeclaredOutputKeepConflictError();
      const keep: PersistedDeclaredPullRequestKeep = {
        schemaVersion: 1,
        taskId: input.taskId,
        provider: input.provider,
        host: input.host,
        repository: { ...input.repository },
        ref: input.ref,
        nativeId: input.nativeId,
        provenance: { ...input.provenance },
        keptAt: new Date().toISOString(),
        operationId: input.operationId,
        fingerprint,
        targetKey,
      };
      return {
        data: {
          ...data,
          declaredPullRequestKeeps: [...data.declaredPullRequestKeeps, keep],
        },
        result: {
          outcome: 'kept' as const,
          reference: stripDeclaredPullRequestKeep(keep),
        },
      };
    });
  }

  /** Metadata-only exact lookup for a Task-scoped inventory projection. */
  readKeptDeclaredPullRequest(
    taskId: string,
    sessionId: string,
    eventId: string,
  ): TaskKeptDeclaredPullRequest | undefined {
    const keep = this.readStore().declaredPullRequestKeeps.find(
      (keep) =>
        keep.taskId === taskId &&
        keep.provenance.sessionId === sessionId &&
        keep.provenance.eventId === eventId,
    );
    return keep
      ? structuredClone(stripDeclaredPullRequestKeep(keep))
      : undefined;
  }

  /**
   * Metadata-only retained PR identities for one exact Session. This is the
   * only list form exposed to the Session-inventory seam; it cannot widen a
   * Session view to another Task's live external references.
   */
  listKeptDeclaredPullRequests(taskId: string): TaskKeptDeclaredPullRequest[] {
    return this.readStore()
      .declaredPullRequestKeeps.filter((keep) => keep.taskId === taskId)
      .map((keep) => structuredClone(stripDeclaredPullRequestKeep(keep)));
  }

  /**
   * The kept declared pull requests of every Task in `taskIds`, in one store
   * read: the Project board reads them for a whole page of Tasks.
   */
  listKeptDeclaredPullRequestsForTasks(
    taskIds: readonly string[],
  ): TaskKeptDeclaredPullRequest[] {
    const wanted = new Set(taskIds);
    return this.readStore()
      .declaredPullRequestKeeps.filter((keep) => wanted.has(keep.taskId))
      .map((keep) => structuredClone(stripDeclaredPullRequestKeep(keep)));
  }

  listKeptDeclaredPullRequestsForSession(
    taskId: string,
    sessionId: string,
  ): TaskKeptDeclaredPullRequest[] {
    return this.readStore()
      .declaredPullRequestKeeps.filter(
        (keep) =>
          keep.taskId === taskId && keep.provenance.sessionId === sessionId,
      )
      .map((keep) => structuredClone(stripDeclaredPullRequestKeep(keep)));
  }

  /**
   * Every Task's kept declared pull requests whose provenance names one of
   * `sessionIds` — one store read, for a conversation spanning several
   * Sessions (the per-Task, per-Session reader above re-reads the store each
   * call).
   */
  listKeptDeclaredPullRequestsForSessions(
    sessionIds: readonly string[],
  ): TaskKeptDeclaredPullRequest[] {
    const wanted = new Set(sessionIds);
    return this.readStore()
      .declaredPullRequestKeeps.filter((keep) =>
        wanted.has(keep.provenance.sessionId),
      )
      .map((keep) => structuredClone(stripDeclaredPullRequestKeep(keep)));
  }

  /** Task-owned removal keeps a bounded tombstone so replay cannot resurrect it. */
  async deleteKeptDeclaredPullRequest(
    taskId: string,
    sessionId: string,
    eventId: string,
    authorization: TaskReferenceCommitAuthorization,
  ): Promise<boolean> {
    return this.mutateStore((data) => {
      const task = data.tasks.find((candidate) => candidate.id === taskId);
      if (!task || !taskReferenceAuthorizationCurrent(authorization, task))
        throw new TaskReferenceAuthorizationError();
      const index = data.declaredPullRequestKeeps.findIndex(
        (keep) =>
          keep.taskId === taskId &&
          keep.provenance.sessionId === sessionId &&
          keep.provenance.eventId === eventId,
      );
      if (index < 0) return { data, result: false };
      if (data.declaredPullRequestKeepTombstones.length >= 512)
        throw new TaskDeclaredOutputKeepConflictError();
      const keep = data.declaredPullRequestKeeps[index]!;
      const tombstone: PersistedDeclaredPullRequestKeepTombstone = {
        taskId: keep.taskId,
        operationId: keep.operationId,
        fingerprint: keep.fingerprint,
        targetKey: keep.targetKey,
      };
      return {
        data: {
          ...data,
          declaredPullRequestKeeps: data.declaredPullRequestKeeps.filter(
            (_keep, candidateIndex) => candidateIndex !== index,
          ),
          declaredPullRequestKeepTombstones: [
            ...data.declaredPullRequestKeepTombstones,
            tombstone,
          ],
        },
        result: true,
      };
    });
  }

  private rejectTaskReference(
    metricContext: TaskReferenceMetricContext,
    reason: 'not-found' | 'invalid' | 'capacity',
    message: string,
  ): never {
    this.recordTaskReferenceOutcome(metricContext, 'rejected');
    throw new TaskReferenceRejectedError(reason, message);
  }

  private recordTaskReferenceOutcome(
    { kind, sourceSurface }: TaskReferenceMetricContext,
    outcome: 'created' | 'existing' | 'rejected',
  ): void {
    taskReferenceCreatedTotal.add(1, {
      kind,
      source_surface: sourceSurface,
      outcome,
    });
  }

  /** Read-only proof of a completed association, never a reservation or retry. */
  readCompletedDispatchForRecovery(sessionId: string):
    | {
        task: TaskRecord;
        dispatch: TaskDispatchRecord;
        links: RelationGraphLink[];
      }
    | undefined {
    const data = this.readStoreView();
    const matches = data.dispatches.filter(
      (dispatch) => dispatch.sessionId === sessionId,
    );
    if (matches.length !== 1) return undefined;
    const dispatch = matches[0];
    const task = data.tasks.find((task) => task.id === dispatch.taskId);
    if (!task || task.dispatchReservation || task.sessionId !== sessionId)
      return undefined;
    return structuredClone({
      task,
      dispatch,
      links: data.links.filter(
        (link) =>
          (link.sourceType === 'task' && link.sourceId === task.id) ||
          (link.targetType === 'task' && link.targetId === task.id),
      ),
    });
  }

  async readTaskGraph(taskId: string): Promise<TaskGraph | null> {
    const data = this.readStore();
    const task = data.tasks.find((item) => item.id === taskId);
    if (!task) return null;
    const links = data.links.filter(
      (link) =>
        (link.sourceType === 'task' && link.sourceId === taskId) ||
        (link.targetType === 'task' && link.targetId === taskId),
    );
    graphQueryTotal.add(1, {
      query_type: 'task_graph',
      result_bucket: resultBucket(links.length),
    });
    const workspaceBinding = await this.resolveWorkspaceForOpen(task);
    const { dispatchReservation, ...record } = task;
    const projectedTask: TaskRecord = {
      ...record,
      workspaceBinding,
      ...(dispatchReservation ? { statusLocked: true } : {}),
      ...taskWorktreeProjection(this.taskWorktreeState(task)),
    };
    taskWorkspaceOpenTotal.add(1, {
      availability_bucket: workspaceBinding.availability,
      source_surface: metricSourceSurface(task.workspaceBinding?.sourceSurface),
    });
    return { task: projectedTask, links };
  }

  /**
   * Return only the Task's stored turn-reference links. This is intentionally
   * a graph read, not an answer resolver: the orchestration query Module owns
   * Session authorization and exact assistant-answer projection at the
   * runtime-route composition seam.
   */
  readTaskTurnReferenceLinks(taskId: string): RelationGraphLink[] | null {
    let links: RelationGraphLink[] | null;
    try {
      links = this.loadStoreForRead((data) => {
        if (!data.tasks.some((task) => task.id === taskId)) return null;
        return data.links.filter(
          (link) => link.sourceId === taskId && isTaskTurnReferenceLink(link),
        );
      });
      if (!links) return null;
    } catch (error) {
      if (!(error instanceof TaskGraphStoreShapeError)) throw error;
      const raw = this.store.read() as unknown;
      if (
        !isPlainObject(raw) ||
        !Array.isArray(raw.tasks) ||
        !Array.isArray(raw.links) ||
        !raw.tasks.some((item) => isPlainObject(item) && item.id === taskId)
      ) {
        return null;
      }
      // The route uses only `id` and `targetId`, and collapses every invalid
      // target to one sentinel. Do not reinterpret any other unvalidated
      // graph field here.
      links = raw.links.flatMap((item, index): RelationGraphLink[] => {
        if (
          !isPlainObject(item) ||
          item.sourceType !== 'task' ||
          item.sourceId !== taskId ||
          item.targetType !== 'turn' ||
          item.relationType !== 'references_turn'
        ) {
          return [];
        }
        return [
          {
            id: typeof item.id === 'string' ? item.id : `legacy-turn-${index}`,
            sourceType: 'task',
            sourceId: taskId,
            targetType: 'turn',
            targetId: typeof item.targetId === 'string' ? item.targetId : '',
            relationType: 'references_turn',
            confidence: 1,
            createdAt: '',
            source: 'system',
          },
        ];
      });
    }
    graphQueryTotal.add(1, {
      query_type: 'task_turn_references',
      result_bucket: resultBucket(links.length),
    });
    return links;
  }

  /**
   * Private Task-owned association revision. Its absence is intentional: it
   * represents a legacy/unbound Keep and is never backfilled from a producer
   * head. This is deliberately not part of any Task graph projection.
   */
  readTaskAnswerNarrativePin(
    taskId: string,
    turnTargetId: string,
  ): number | undefined {
    try {
      const data = this.readStore();
      if (!data.tasks.some((task) => task.id === taskId)) return undefined;
      return data.answerNarrativePins.find(
        (pin) => pin.taskId === taskId && pin.turnTargetId === turnTargetId,
      )?.associationRevision;
    } catch (error) {
      if (error instanceof TaskGraphStoreShapeError) return undefined;
      throw error;
    }
  }

  /**
   * Return only protected user-input tuple links. Resolution remains at the
   * orchestration composition seam; TaskGraph never receives prompt content.
   */
  readTaskUserInputReferenceLinks(taskId: string): RelationGraphLink[] | null {
    let links: RelationGraphLink[];
    try {
      const data = this.readStore();
      if (!data.tasks.some((task) => task.id === taskId)) return null;
      links = data.links.filter(
        (link) =>
          link.sourceType === 'task' &&
          link.sourceId === taskId &&
          link.targetType === 'user_input' &&
          link.relationType === 'references_user_input',
      );
    } catch (error) {
      if (!(error instanceof TaskGraphStoreShapeError)) throw error;
      const raw = this.store.read() as unknown;
      if (
        !isPlainObject(raw) ||
        !Array.isArray(raw.tasks) ||
        !Array.isArray(raw.links) ||
        !raw.tasks.some((item) => isPlainObject(item) && item.id === taskId)
      ) {
        return null;
      }
      links = raw.links.flatMap((item, index): RelationGraphLink[] => {
        if (
          !isPlainObject(item) ||
          item.sourceType !== 'task' ||
          item.sourceId !== taskId ||
          item.targetType !== 'user_input' ||
          item.relationType !== 'references_user_input'
        ) {
          return [];
        }
        return [
          {
            id: typeof item.id === 'string' ? item.id : `legacy-input-${index}`,
            sourceType: 'task',
            sourceId: taskId,
            targetType: 'user_input',
            targetId: typeof item.targetId === 'string' ? item.targetId : '',
            relationType: 'references_user_input',
            confidence: 1,
            createdAt: '',
            source: 'system',
          },
        ];
      });
    }
    graphQueryTotal.add(1, {
      query_type: 'task_user_input_references',
      result_bucket: resultBucket(links.length),
    });
    return links;
  }

  /**
   * Return only protected tool-result tuples. The Task graph remains content
   * free; SessionQuery owns exact EventStore lookup and authorization.
   */
  readTaskToolResultReferenceLinks(taskId: string): RelationGraphLink[] | null {
    let links: RelationGraphLink[];
    try {
      const data = this.readStore();
      if (!data.tasks.some((task) => task.id === taskId)) return null;
      links = data.links.filter(
        (link) =>
          link.sourceType === 'task' &&
          link.sourceId === taskId &&
          link.targetType === 'tool_result' &&
          link.relationType === 'references_tool_result',
      );
    } catch (error) {
      if (!(error instanceof TaskGraphStoreShapeError)) throw error;
      const raw = this.store.read() as unknown;
      if (
        !isPlainObject(raw) ||
        !Array.isArray(raw.tasks) ||
        !Array.isArray(raw.links) ||
        !raw.tasks.some((item) => isPlainObject(item) && item.id === taskId)
      ) {
        return null;
      }
      links = raw.links.flatMap((item, index): RelationGraphLink[] => {
        if (
          !isPlainObject(item) ||
          item.sourceType !== 'task' ||
          item.sourceId !== taskId ||
          item.targetType !== 'tool_result' ||
          item.relationType !== 'references_tool_result'
        ) {
          return [];
        }
        return [
          {
            id:
              typeof item.id === 'string'
                ? item.id
                : `legacy-tool-result-${index}`,
            sourceType: 'task',
            sourceId: taskId,
            targetType: 'tool_result',
            targetId: typeof item.targetId === 'string' ? item.targetId : '',
            relationType: 'references_tool_result',
            confidence: 1,
            createdAt: '',
            source: 'system',
          },
        ];
      });
    }
    graphQueryTotal.add(1, {
      query_type: 'task_tool_result_references',
      result_bucket: resultBucket(links.length),
    });
    return links;
  }

  /** Protected retained Flow receipt identities; never part of the generic graph. */
  readTaskGateEvaluationReferenceLinks(
    taskId: string,
  ): RelationGraphLink[] | null {
    try {
      const data = this.readStore();
      if (!data.tasks.some((task) => task.id === taskId)) return null;
      return data.links.filter(
        (link) =>
          link.sourceType === 'task' &&
          link.sourceId === taskId &&
          link.targetType === 'gate_evaluation' &&
          link.relationType === 'references_gate_evaluation',
      );
    } catch {
      return null;
    }
  }

  /**
   * Where does this Project live on disk?
   *
   * Two independently-added dependencies answer the same question: the full
   * `projectService` (used by the Task workspace binding) and the lighter
   * `resolveProjectWorkspace` (added for the AssignmentProvider artifact root).
   * Either is sufficient, so this asks whichever is wired rather than making
   * callers configure both. With neither, binding stays fail-closed: a Task is
   * never created carrying a workspace nobody could verify.
   *
   * archive#1501, seam S4 (`docs/design/portable-project-identity.md`
   * §2.2.1). Both branches now route through `resolveProjectResource`.
   *
   * **The `Project not found: ${projectId}` throw is PRESERVED** — same
   * trigger, same source, same sentence: `projectService.getProject` throwing.
   * It is load-bearing; `deriveWorkspaceBinding` lets it escape so a Task is
   * never created against a project that does not exist.
   *
   * That existence check is deliberately kept SEPARATE from the resolution,
   * rather than folded into the adapter's `error` outcome, because `error`
   * cannot distinguish "this project does not exist" from "the resolver blew
   * up" (an unreadable manifest — resolver decision 7 — or a genuine bug).
   * Relabelling every one of those `Project not found` would be a claim with
   * no source, and it hid a real fault during this slice's own development:
   * a test's module mock left a telemetry instrument undefined, the resulting
   * `TypeError` was caught by the adapter, and eighteen tests reported that a
   * project that plainly existed did not. So: `getProject` answers existence,
   * and any OTHER resolver failure is re-thrown with its own message. Both
   * still fail closed.
   *
   * **What that costs, stated accurately (slice 3b review, FIX 6).** It is a
   * second, uncached read: `FileStorageAdapter.getProject` is `existsSync` +
   * `readFileSync` + `JSON.parse` on every call, and `ProjectService
   * .getProject` is a pass-through to it. There is no cache anywhere on that
   * path. So one binding derivation reads and parses `project.json` TWICE —
   * once here for existence, once inside `resolveProjectResource` — on top of
   * the manifest and binding-store reads the resolver does. The decision
   * stands: a binding derivation is a per-Task-create/per-Task-open
   * operation, not a hot loop, and two small JSON reads are the price of not
   * relabelling an unreadable manifest as a missing project. It is a real
   * cost, not a free one.
   *
   * **Behavior delta for a project without a manifest.** The old code
   * returned `project.workingDirectory` verbatim and `deriveWorkspaceBinding`
   * then `existsSync`'d that UNEXPANDED string — so a project stored as
   * `~/dev/repo` failed the check and its Tasks bound `availability:
   * 'unavailable'`, blocking dispatch. The resolver's compat branch returns
   * `resolve(expandTilde(...))`, so those projects now bind `available`. That
   * is the same latent tilde bug seam S3 carried, and the same fix.
   *
   * **That fix reaches NEWLY DERIVED bindings only (slice 3b review, FIX 5).**
   * A Task created while its `~`-stored project did not resolve persisted
   * `availability: 'unavailable'` with no `workingDirectory`. Reopening it now
   * derives an `available` current binding, and `resolveWorkspaceForOpen`
   * reports `ambiguous` — not `available` — because `sameWorkspace` requires
   * BOTH sides to be `available`. See that method's docblock for why the
   * transition is deliberately not an auto-re-bind.
   */
  private async readProjectWorkingDirectory(
    projectId: string,
  ): Promise<string | undefined> {
    if (this.projectService && this.projectResourceResolver) {
      try {
        this.projectService.getProject(projectId);
      } catch {
        throw new Error(`Project not found: ${projectId}`);
      }
      const outcome = await resolveProjectWorkspaceOutcome(projectId, {
        resolver: this.projectResourceResolver,
      });
      if (outcome.available) return outcome.path;
      if (outcome.state === 'error') throw new Error(outcome.reason);
      // Every other state — `unbound` (nothing is recorded), `missing` (a
      // recorded realization, binding or declared workingDirectory, whose path
      // is gone — archive#1594 moved the second half of the old `unbound`
      // here), `drifted`, `stale`, `ambiguous` — is a real answer: this
      // Project has no workspace we can vouch for right now. The binding
      // models that as `unavailable`, exactly as it modelled an absent
      // `workingDirectory` before.
      return undefined;
    }
    if (this.resolveProjectWorkspace) {
      // A wired resolver answering `undefined` is a real answer — "this
      // Project has no resolvable workspace" — which the binding models as
      // `unavailable`, not as a failure to look it up.
      return await this.resolveProjectWorkspace(projectId);
    }
    throw new Error('Project workspace resolver is unavailable');
  }

  private async deriveWorkspaceBinding(
    projectId: string,
    supplied: TaskWorkspaceBinding | undefined,
    capturedAt: string,
  ): Promise<TaskWorkspaceBinding> {
    const sourceSurface = normalizeText(supplied?.sourceSurface) || undefined;
    const workingDirectory = normalizeText(
      await this.readProjectWorkingDirectory(projectId),
    );
    if (!workingDirectory || !existsSync(workingDirectory)) {
      const unavailable: TaskWorkspaceBinding = {
        availability: 'unavailable',
        sourceSurface,
        capturedAt,
      };
      const conflict = workspaceValuesConflict(supplied, unavailable);
      if (conflict) throw new Error(conflict);
      return unavailable;
    }

    const canonicalWorkingDirectory = realpathSync(workingDirectory);
    const binding: TaskWorkspaceBinding = {
      availability: 'available',
      workingDirectory: canonicalWorkingDirectory,
      sourceSurface,
      capturedAt,
    };
    try {
      const opts = {
        cwd: canonicalWorkingDirectory,
        encoding: 'utf-8' as const,
      };
      const [root, branch] = await Promise.all([
        this.runGit(['rev-parse', '--show-toplevel'], opts),
        this.runGit(['rev-parse', '--abbrev-ref', 'HEAD'], opts),
      ]);
      const repoRoot = realpathSync(
        resolve(canonicalWorkingDirectory, root.stdout.trim()),
      );
      binding.repoRoot = repoRoot;
      binding.worktreePath = repoRoot;
      binding.branch = branch.stdout.trim() || undefined;
    } catch {
      // A Project need not be Git-backed. Its canonical working directory is
      // still a useful, available local Task workspace.
    }
    const conflict = workspaceValuesConflict(supplied, binding);
    if (conflict) throw new Error(conflict);
    return binding;
  }

  /**
   * Projects a Task's PERSISTED workspace binding against the project's
   * workspace as it is right now, for the read paths (`readTaskForOpen`,
   * `readTaskGraph`). It never writes.
   *
   * **archive#1501 review, FIX 5 — the pre-existing-Task
   * consequence of the tilde fix.** Seam S4 made a `~`-stored project resolve
   * to a real directory. A Task created BEFORE that, against such a project,
   * persisted `availability: 'unavailable'` and no `workingDirectory`.
   * Reopening it now derives an `available` `current`, and `sameWorkspace`
   * returns false (it requires the STORED side to be `available` too), so
   * this reports `ambiguous`. That population is exactly the one the tilde fix
   * was for, so it is worth being explicit: those Tasks do NOT silently become
   * `available` — only newly derived bindings do.
   *
   * **Decision: an `unavailable` → `available` transition is deliberately NOT
   * an auto-re-bind.** Returning `available` here was considered and rejected:
   *
   * - This is a read path. Adopting a workspace the Task never bound would
   *   report a binding that is nowhere on disk — the projection and the stored
   *   record would disagree, and the next writer would have to decide which
   *   one was real.
   * - `unavailable` has more than one cause. "The project's directory string
   *   was unexpandable and a later Station fixed that" and "the project has
   *   since been pointed at a directory it did not have" are indistinguishable
   *   from the stored binding, and they are not the same event. `ambiguous` is
   *   the honest label for "the recorded workspace and the current one do not
   *   agree, and I cannot tell you why" — it is the repair prompt, not a
   *   failure.
   * - `ambiguous` is a read-side projection here; it does not tighten
   *   anything. `claimForDispatch` gates on the freshly derived binding, not
   *   on this, so a re-created Task or a new dispatch already gets the fixed
   *   `available` answer.
   */
  private async resolveWorkspaceForOpen(
    task: TaskRecord,
  ): Promise<TaskWorkspaceBinding> {
    if (!task.workspaceBinding) {
      return { availability: 'unavailable' };
    }
    let current: TaskWorkspaceBinding;
    try {
      current = await this.deriveWorkspaceBinding(
        task.projectId,
        undefined,
        task.workspaceBinding.capturedAt ?? task.updatedAt,
      );
    } catch {
      return { ...task.workspaceBinding, availability: 'unavailable' };
    }
    if (current.availability !== 'available') return current;
    if (!sameWorkspace(task.workspaceBinding, current)) {
      return { ...task.workspaceBinding, availability: 'ambiguous' };
    }
    return {
      ...current,
      sourceSurface: task.workspaceBinding.sourceSurface,
      capturedAt: task.workspaceBinding.capturedAt,
    };
  }

  /** Every Session dispatched for a Task, oldest first (epic #4003 brief). */
  listTaskDispatchSessions(
    taskId: string,
  ): { sessionId: string; provider: string; createdAt: string }[] {
    return this.readStore()
      .dispatches.filter((dispatch) => dispatch.taskId === taskId)
      .map((dispatch) => ({
        sessionId: dispatch.sessionId,
        provider: dispatch.provider,
        createdAt: dispatch.createdAt,
      }));
  }

  listTaskDispatchSessionsForTasks(
    taskIds: readonly string[],
  ): ReadonlyMap<string, string[]> {
    const byTaskId = new Map(taskIds.map((id) => [id, [] as string[]]));
    for (const dispatch of this.readStore().dispatches)
      byTaskId.get(dispatch.taskId)?.push(dispatch.sessionId);
    return byTaskId;
  }

  readSessionRelations(sessionId: string): SessionRelations {
    const links = this.readStore().links.filter(
      (link) =>
        (link.sourceType === 'session' && link.sourceId === sessionId) ||
        (link.targetType === 'session' && link.targetId === sessionId),
    );
    graphQueryTotal.add(1, {
      query_type: 'session_relations',
      result_bucket: resultBucket(links.length),
    });
    return { sessionId, links };
  }

  /**
   * Composition Seam for the deep TaskDispatcher Module. The adapters expose
   * durable graph transitions and concrete Station integrations, while the
   * dispatch algorithm and compensation ordering live in task-dispatcher.ts.
   */
  createTaskDispatchAdapters(deps: TaskDispatchAdapterDeps = {}): {
    graph: TaskDispatchGraphState;
    claims: TaskDispatchClaims;
    remoteSessions: TaskDispatchRemoteSessions;
    telemetry: TaskDispatchTelemetry;
    execution?: TaskDispatchExecutionAuthority;
  } {
    const orchestrationService =
      deps.orchestrationService ?? this.orchestrationService;
    const assignmentClaimService =
      deps.assignmentClaimService ?? this.assignmentClaimService;
    const resolveProjectWorkspace =
      deps.resolveProjectWorkspace ?? this.resolveProjectWorkspace;
    const taskBrief = deps.taskBrief;
    const resolveAgentStart = deps.resolveAgentStart;
    const projectTaskDefaults = deps.projectTaskDefaults;
    const assertAgentExists = deps.assertAgentExists;
    const graph: TaskDispatchGraphState = {
      reserve: async (taskId, input, agentStart) => {
        try {
          return {
            kind: 'reserved',
            reservation: await this.asAuthor(input.author, () =>
              this.reserveTaskDispatch(taskId, input, agentStart),
            ),
          };
        } catch (error) {
          if (error instanceof TaskDispatchAdmissionError) {
            return { kind: error.outcome, reason: error.message };
          }
          throw error;
        }
      },
      markProviderStarting: (reservation) =>
        this.markDispatchReservationProviderStarting(
          reservation as TaskDispatchReservation,
        ),
      associate: (reservation, input, association) =>
        this.asAuthor(input.author, () =>
          this.associateTaskDispatch(
            reservation as TaskDispatchReservation,
            input,
            association,
          ),
        ),
      markIndeterminate: (reservation) =>
        this.markDispatchReservationIndeterminate(
          reservation as TaskDispatchReservation,
        ),
      releaseReservation: async (reservation) => {
        const retained = reservation as TaskDispatchReservation;
        // The start did not work out, and Station puts the Task back.
        const outcome = await this.asAuthor(
          { kind: 'station', reason: 'failed_start' },
          () => this.releaseTaskDispatchReservation(retained),
        );
        if (
          outcome.kind === 'released' &&
          retained.persisted.priorStatus === 'done'
        )
          void this.finalizeTaskWorktree(retained.task.id);
        return outcome;
      },
    };
    const claims = {
      claim: (
        reservation: DispatcherReservation,
        signal: AbortSignal | undefined,
      ) =>
        this.claimForDispatch(
          reservation.task,
          reservation.sessionId,
          signal,
          assignmentClaimService,
          resolveProjectWorkspace,
        ),
      compensate: (reservation: DispatcherReservation, cause: unknown) =>
        this.compensateFailedDispatchClaim(
          reservation.task,
          reservation.sessionId,
          cause,
          assignmentClaimService,
          resolveProjectWorkspace,
        ),
    };
    const remoteSessions = {
      readiness: (reservation: DispatcherReservation) =>
        reservation.provider !== 'task-dispatch' && !orchestrationService
          ? {
              kind: 'unavailable' as const,
              reason: 'orchestration service is not ready',
              retryable: true,
            }
          : { kind: 'ready' as const },
      mayHaveStarted: (reservation: DispatcherReservation) =>
        reservation.provider !== 'task-dispatch' &&
        orchestrationService !== undefined,
      // #4005: the dispatch runs as the Task's Agent: the dispatch's
      // `agentId`, else the Agent the Task records (the same fallback the
      // association writes). Resolved before the reservation, any claim or
      // any provider effect, so an unknown Agent, an engine that is not
      // ready, a model that cannot launch, or a provider other than the
      // Agent's refuses definitely and leaves the Task as it was, instead of
      // starting a Session no turn can reach or stranding the Task
      // indeterminate. A dispatch that names no provider starts the Agent's
      // own engine (the UI's Dispatch sends only `agentId`); only a dispatch
      // with no Agent at all, or one that asks for `task-dispatch`, seeds.
      prepare: async (taskId: string, input: DispatchIntent) => {
        const task = this.readTaskView(taskId);
        // A missing Task is answered by the reservation (`not-found`).
        if (!task) return { kind: 'ready' as const };
        const permits = await this.prepareFactoryAdmission(taskId);
        if (!permits(task))
          return {
            kind: 'refused' as const,
            reason:
              'Open Factory requires a current Task approval. Review the Task in Project settings → Factory runs.',
          };
        const agentId = normalizeText(input.agentId) || task.agentId;
        const explicitProvider = requestedDispatchProvider(input);
        if (
          explicitProvider === 'task-dispatch' ||
          (!explicitProvider && !agentId)
        ) {
          if (agentId && assertAgentExists) {
            try {
              await assertAgentExists(agentId);
            } catch (error) {
              return {
                kind: 'refused' as const,
                reason: `Agent '${agentId}' cannot be recorded on this Task: ${errorMessage(error)}`,
              };
            }
          }
          return { kind: 'ready' as const };
        }
        if (!agentId)
          return {
            kind: 'refused' as const,
            reason:
              'A Task dispatch that starts an engine needs an Agent: name agentId, or assign an Agent to the Task',
          };
        // An explicit engine with no orchestration yet is the retryable
        // `unavailable` the readiness check answers after the reservation.
        if (!orchestrationService && explicitProvider)
          return { kind: 'ready' as const };
        if (!orchestrationService || !resolveAgentStart)
          return {
            kind: 'refused' as const,
            reason: 'Agent execution is unavailable for Task dispatch',
          };
        let agentStart: TaskDispatchAgentStart;
        try {
          const projectSlug = this.projectSlugFor(task.projectId);
          const startInput = {
            agentId,
            projectSlug,
            ...(input.runtimeConfig?.cwd !== undefined
              ? { cwd: input.runtimeConfig.cwd }
              : {}),
            ...(input.runtimeConfig?.modelId
              ? { modelId: input.runtimeConfig.modelId }
              : {}),
            ...(input.runtimeConfig?.modelOptions
              ? { modelOptions: input.runtimeConfig.modelOptions }
              : {}),
          };
          agentStart = await resolveOnceAgentsAreRead(async () => {
            const resolved = await resolveAgentStart(startInput);
            // Recompute Project defaults for the current engine on each read.
            const withDefaults = withProjectTaskDefaults(
              startInput,
              resolved.provider,
              projectTaskDefaults?.(projectSlug),
            );
            return withDefaults ? resolveAgentStart(withDefaults) : resolved;
          }, input.signal);
        } catch (error) {
          if (error instanceof AgentCatalogRefreshingError)
            return {
              kind: 'unavailable' as const,
              reason:
                'The Agent catalog is still refreshing. Try dispatching the Task again.',
            };
          return {
            kind: 'refused' as const,
            reason: `Agent '${agentId}' cannot start this Task: ${errorMessage(error)}`,
          };
        }
        if (explicitProvider && agentStart.provider !== explicitProvider)
          return {
            kind: 'refused' as const,
            reason: `Agent '${agentId}' runs on ${agentStart.provider}, not ${explicitProvider}`,
          };
        // #5869: a stepped automation run, and only that, starts on the
        // engine its admission resolved. The Agent resolved above as for any
        // dispatch; only the engine, the model and the model options differ.
        if (input.steppedAutomationStart) {
          // Whatever asked, the engine must itself declare that it runs
          // stepped rules from a saved model provider. Any other engine is
          // refused here, before the reservation and any provider effect.
          if (
            !orchestrationService?.getProviderAdapter?.(
              input.steppedAutomationStart.provider,
            )?.metadata.steppedAutomation?.modelProviderTypes
          )
            return {
              kind: 'refused' as const,
              reason:
                'A rule in steps starts only on an engine that declares it may run one. Nothing was started.',
            };
          const { modelOptions: _none, ...resolvedStart } = agentStart;
          agentStart = {
            ...resolvedStart,
            provider: input.steppedAutomationStart.provider,
            modelId: input.steppedAutomationStart.modelId,
          };
        }
        // #4507: a worktree-isolated Project runs every Session of a Task in
        // that Task's own worktree, provisioned here: inside the dispatch
        // deadline, before the reservation and any provider effect, so a
        // checkout that cannot be made refuses the dispatch as `failed`.
        // Setup commands for a new checkout (#3759) would run here, after
        // provisioning and before the start; none run today.
        if (
          agentStart.workspaceIsolation?.mode === 'worktree' &&
          !input.recurringAutomationTask
        ) {
          let worktree: WorktreeSessionMetadata;
          try {
            worktree = await this.provisionTaskWorktree(task.id, agentStart);
          } catch (error) {
            if (error instanceof WorktreePreparationError)
              return {
                kind: 'refused' as const,
                reason: error.taskMessage,
                worktreeRefusal: error.refusal,
              };
            return {
              kind: 'refused' as const,
              reason: `The Task's worktree could not be prepared: ${errorMessage(error)}`,
            };
          }
          agentStart = {
            ...agentStart,
            cwd: worktree.path,
            worktree,
            metadata: { ...agentStart.metadata, worktree },
          };
        }
        return { kind: 'ready' as const, agentStart };
      },
      startOrSeed: async (
        reservation: DispatcherReservation,
        input: DispatchIntent,
        admission?: SessionStartBoundaryClaim,
        agentStart?: TaskDispatchAgentStart,
      ) => {
        if (reservation.provider !== 'task-dispatch' && orchestrationService) {
          // `prepare` resolved the Agent for every engine start; without it
          // the Session would have no binding, so never start one.
          if (!agentStart)
            throw new Error('Task dispatch has no resolved Agent to start');
          if (
            input.recurringAutomationTask &&
            agentStart.workspaceIsolation?.mode === 'worktree'
          ) {
            try {
              const worktree = await this.provisionTaskWorktree(
                reservation.task.id,
                agentStart,
              );
              agentStart = {
                ...agentStart,
                cwd: worktree.path,
                worktree,
                metadata: { ...agentStart.metadata, worktree },
              };
            } catch (error) {
              throw new TaskDispatchStartRefusedError(
                error instanceof WorktreePreparationError
                  ? error.taskMessage
                  : errorMessage(error),
                undefined,
                error instanceof WorktreePreparationError
                  ? error.refusal
                  : undefined,
              );
            }
          }
          const taskSlug = this.resolveDispatchTaskSlug(
            reservation.task,
            input.runtimeConfig?.cwd,
          );
          // Epic #4003: the Task brief, built before the provider start so
          // the start records exactly what the first turn will carry. A
          // Optional brief reads degrade to explicit gaps. Mandatory reviewed
          // context refusal stops dispatch before any provider start.
          let brief:
            | {
                digest: string;
                text: string;
                mandatoryContextDigest: string;
                learningContributions: import('@kontourai/station-contracts/learning-review').LearningReviewTaskContext['contributions'];
              }
            | undefined;
          let workItemObservedAt: string | undefined;
          if (taskBrief) {
            try {
              const built = await taskBrief.forDispatch(
                reservation.task,
                reservation.sessionId,
                input.ownerUserId,
              );
              brief = {
                digest: built.brief.digest,
                text: built.brief.text,
                mandatoryContextDigest: built.brief.mandatoryContextDigest,
                learningContributions: built.brief.learningContributions,
              };
              workItemObservedAt = built.workItemObservedAt;
            } catch (error) {
              if (error instanceof TaskContextAdmissionError)
                throw new TaskDispatchStartRefusedError(
                  'Required Task context could not be verified. Review the Project working configuration.',
                );
              this.logger?.warn('Task brief could not be built for dispatch', {
                taskId: reservation.task.id,
                error: errorMessage(error),
              });
            }
          }
          // #4507: the process-local capability that admits the Task's
          // worktree as this Session's directory, re-verified against git
          // and the Task that owns it. Nothing has started yet, so a
          // checkout that is no longer the Task's refuses the start.
          let executionWorkspace:
            | Awaited<ReturnType<typeof captureExecutionWorkspaceBinding>>
            | undefined;
          if (agentStart.worktree) {
            const projectSlug = agentStart.metadata.projectSlug;
            try {
              if (typeof projectSlug !== 'string')
                throw new Error('The Task start names no Project');
              executionWorkspace = await captureExecutionWorkspaceBinding({
                threadId: reservation.sessionId,
                ownerTaskId: reservation.task.id,
                projectSlug,
                cwd: agentStart.cwd,
                worktree: agentStart.worktree,
              });
            } catch (error) {
              throw new TaskDispatchStartRefusedError(
                error instanceof WorktreePreparationError
                  ? error.taskMessage
                  : errorMessage(error),
                undefined,
                error instanceof WorktreePreparationError
                  ? error.refusal
                  : undefined,
              );
            }
          }
          const assertFactoryCurrent =
            await this.assertDispatchReservationProviderStarting(
              reservation as TaskDispatchReservation,
            );
          const session = (await refuseDefiniteStartRejection(
            orchestrationService.dispatch(
              {
                type: 'startSession',
                input: {
                  threadId: reservation.sessionId,
                  provider: reservation.provider,
                  cwd: agentStart.cwd,
                  ...(agentStart.modelId
                    ? { modelId: agentStart.modelId }
                    : {}),
                  ...(agentStart.modelOptions
                    ? { modelOptions: { ...agentStart.modelOptions } }
                    : {}),
                  workspaceIsolation: agentStart.workspaceIsolation ?? {
                    mode: 'shared',
                  },
                  // #765 A1, as a foreground start: the Session is a durable
                  // conversation whose later turns may resume its native
                  // transcript, so the engine must keep it.
                  persistSession: true,
                  metadata: {
                    // #4005: the Environment + Agent binding a continuation
                    // verifies, and the Agent whose prompt, skills and tools
                    // the start applies. The service strips and re-stamps
                    // `environmentId`/`conversationId` from
                    // `conversationIdentity` below.
                    ...agentStart.metadata,
                    userId: input.ownerUserId,
                    ...(taskSlug ? { taskSlug } : {}),
                  },
                },
              },
              // #2493: the dispatching request's grant, or none (a monitor, the
              // board intent): the session runs `host` only with it. The owner
              // attribution marks an unverified agent's or external sender's
              // session to act for no one, at the service's start choke point.
              // #1796: and the dispatching request's origin, so the start's
              // receipt records who asked (the grant names its own grantor).
              input.fullAccessGrant ||
                input.ownerAttribution ||
                input.clientOrigin
                ? {
                    ...(input.fullAccessGrant
                      ? { fullAccessGrant: input.fullAccessGrant }
                      : {}),
                    ...(input.ownerAttribution
                      ? { ownerAttribution: input.ownerAttribution }
                      : {}),
                    ...(input.clientOrigin
                      ? { clientOrigin: input.clientOrigin }
                      : {}),
                  }
                : undefined,
              {
                resourceAdmissionIntent: 'queued_background',
                roomExecutionBinding: {
                  projectId: reservation.task.projectId,
                  taskId: reservation.task.id,
                },
                ...(brief ? { taskBrief: brief } : {}),
                beforeProviderStart: (sessionId: string) => {
                  assertFactoryCurrent();
                  input.monitor?.beforeProviderStart?.(sessionId);
                },
                // The dispatched Session is the root of its own conversation.
                conversationIdentity: {
                  conversationId: reservation.sessionId,
                  environmentId: agentStart.environmentId,
                },
                ...(admission ? { sessionStartAdmission: admission } : {}),
                ...(executionWorkspace ? { executionWorkspace } : {}),
                ...(taskSlug
                  ? { workflowSidecarAttachMode: 'read-only-join' as const }
                  : {}),
              },
            ),
          )) as ProviderSession;
          return {
            session,
            outcome: 'started' as const,
            ...(workItemObservedAt ? { workItemObservedAt } : {}),
          };
        }
        return {
          session: this.seedSession(
            reservation.sessionId,
            reservation.provider,
            {
              ownerUserId: input.ownerUserId,
              ...(input.ownerAttribution
                ? { ownerAttribution: input.ownerAttribution }
                : {}),
            },
            reservation.modelId,
            orchestrationService,
          ),
          outcome: 'seeded' as const,
        };
      },
    };
    const telemetry: TaskDispatchTelemetry = {
      succeeded: (reservation, result, startedAt) => {
        for (const link of result.links) {
          graphLinkCreatedTotal.add(1, {
            relation_type: link.relationType,
            source: link.source,
            outcome: 'created',
          });
        }
        taskDispatchTotal.add(1, {
          outcome: result.dispatch.outcome,
          runtime_kind: reservation.provider,
          source_surface: reservation.sourceSurface,
        });
        taskDispatchStartLatencyMs.record(performance.now() - startedAt, {
          runtime_kind: reservation.provider,
        });
      },
      failed: (reservation, startedAt, blocked) => {
        taskDispatchTotal.add(1, {
          outcome: blocked ? 'blocked' : 'failed',
          runtime_kind: reservation.provider,
          source_surface: reservation.sourceSurface,
        });
        taskDispatchStartLatencyMs.record(performance.now() - startedAt, {
          runtime_kind: reservation.provider,
        });
      },
    };
    const execution: TaskDispatchExecutionAuthority | undefined =
      orchestrationService?.claimTaskDispatchBoundary
        ? {
            claim: async (reservation) =>
              orchestrationService.claimTaskDispatchBoundary!({
                projectId: reservation.task.projectId,
                taskId: reservation.task.id,
                sessionId: reservation.sessionId,
              }),
          }
        : undefined;
    return {
      graph,
      claims,
      remoteSessions,
      telemetry,
      ...(execution ? { execution } : {}),
    };
  }

  /**
   * Persist a short-lived `in_progress` reservation before any provider or
   * assignment-provider await. The lock is never held ACROSS that provider
   * await — the reservation, not the lock, is what gives other processes an
   * authoritative reason to refuse a duplicate start. Since archive#2646 the
   * acquisition itself is awaited rather than busy-waited, so a contended
   * reservation yields the event loop instead of freezing the listener; the
   * critical section it guards is still only the read-modify-write.
   */
  private async reserveTaskDispatch(
    taskId: string,
    input: DispatchIntent,
    agentStart?: TaskDispatchAgentStart,
  ): Promise<TaskDispatchReservation> {
    const permits = await this.prepareFactoryAdmission(taskId);
    return await this.mutateStore((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      if (!task) {
        throw new TaskDispatchAdmissionError(
          'not-found',
          `Task not found: ${taskId}`,
        );
      }
      if (task.dispatchReservation) {
        throw new TaskDispatchAdmissionError(
          task.dispatchReservation.phase === 'pre_provider'
            ? 'contended'
            : 'terminal',
          task.dispatchReservation.phase === 'pre_provider'
            ? 'Task dispatch reservation is active'
            : 'Task dispatch start is indeterminate; explicit reconciliation is required',
        );
      }
      if (!permits(task))
        throw new TaskDispatchAdmissionError(
          'terminal',
          'Open Factory requires a current Task approval. Review the Task in Project settings → Factory runs.',
        );
      const allowed = input.recurringAutomationTask
        ? task.status === 'done' &&
          task.createdBy === 'automation-rule' &&
          task.createdAt === input.recurringAutomationTask.createdAt &&
          task.sessionId === input.recurringAutomationTask.sessionId
        : canTransitionTaskStatus(task.status, 'ready');
      if (!allowed) {
        throw new TaskDispatchAdmissionError(
          'terminal',
          `Task cannot be dispatched from ${task.status}`,
        );
      }
      if (
        input.recurringAutomationTask &&
        !input.recurringAutomationTask.authorize(
          data.dispatches
            .filter((dispatch) => dispatch.taskId === taskId)
            .map((dispatch) => dispatch.sessionId),
        )
      ) {
        throw new TaskDispatchAdmissionError(
          'contended',
          'A previous Task session is active',
        );
      }
      const dispatchIndex =
        data.dispatches.filter((dispatch) => dispatch.taskId === taskId)
          .length + 1;
      const sessionId = createTaskSessionId(taskId, dispatchIndex);
      // #4005: the Agent `prepare` resolved must still be the Task's Agent
      // under this lock, or the start would run as an Agent nobody chose.
      if (
        agentStart &&
        (normalizeText(input.agentId) || task.agentId) !== agentStart.agentId
      ) {
        throw new TaskDispatchAdmissionError(
          'contended',
          "The Task's Agent changed while it was being dispatched; dispatch it again",
        );
      }
      const provider =
        requestedDispatchProvider(input) ??
        agentStart?.provider ??
        'task-dispatch';
      const sourceSurface = normalizeText(input.sourceSurface) || 'api';
      const modelId = agentStart
        ? agentStart.modelId
        : input.runtimeConfig?.modelId;
      const reservedAt = new Date().toISOString();
      const reservation: PersistedTaskDispatchReservation = {
        generation: crypto.randomUUID(),
        phase: 'pre_provider',
        sessionId,
        reservedAt,
        expiresAt: new Date(
          Date.parse(reservedAt) + DISPATCH_RESERVATION_LEASE_MS,
        ).toISOString(),
        priorStatus: task.status,
        priorEndedAt: task.endedAt,
        priorDispatchedAt: task.dispatchedAt,
        priorSessionId: task.sessionId,
      };
      const { endedAt: _endedAt, ...activeTask } = task;
      const reserved: PersistedTaskRecord = {
        ...activeTask,
        status: 'in_progress',
        dispatchedAt: reservedAt,
        sessionId,
        updatedAt: reservedAt,
        dispatchReservation: reservation,
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === taskId ? reserved : item,
          ),
        },
        result: {
          task: reserved,
          persisted: reservation,
          sessionId,
          provider,
          sourceSurface,
          modelId,
        },
      };
    });
  }

  /** Atomic durable publication after the Dispatcher has acquired a session. */
  private async associateTaskDispatch(
    reservation: TaskDispatchReservation,
    input: TaskDispatchInput,
    association: TaskDispatchAssociation,
  ): Promise<TaskDispatchResult> {
    const { task, sessionId, provider, sourceSurface } = reservation;
    return await this.mutateStore((data) => {
      const currentTask = data.tasks.find((item) => item.id === task.id);
      if (
        !currentTask ||
        currentTask.sessionId !== sessionId ||
        currentTask.status !== 'in_progress' ||
        currentTask.updatedAt !== reservation.task.updatedAt ||
        currentTask.dispatchReservation?.sessionId !== sessionId ||
        currentTask.dispatchReservation.reservedAt !==
          reservation.persisted.reservedAt ||
        currentTask.dispatchReservation.generation !==
          reservation.persisted.generation ||
        currentTask.dispatchReservation.phase !== 'provider_starting'
      ) {
        throw new Error('Task dispatch reservation was superseded');
      }
      const now = new Date().toISOString();
      const { dispatchReservation: _persistedReservation, ...unreserved } =
        currentTask;
      // Epic #4003: the dispatch's tracker read becomes the Task's "comments
      // since" mark only now that the Session exists, so a failed start
      // cannot hide comments from the next dispatch. Never moves backwards,
      // and only a canonical instant is stored (the store validates it).
      const observedAt = canonicalInstant(association.workItemObservedAt);
      const advanceObservation =
        observedAt !== undefined &&
        (unreserved.workItemObservedAt === undefined ||
          Date.parse(observedAt) > Date.parse(unreserved.workItemObservedAt));
      const updatedTask: TaskRecord = {
        ...unreserved,
        ...(advanceObservation ? { workItemObservedAt: observedAt } : {}),
        agentId: normalizeText(input.agentId) || unreserved.agentId,
        skillName: normalizeText(input.skillName) || unreserved.skillName,
        status: association.outcome === 'started' ? 'in_progress' : 'ready',
        dispatchedAt: now,
        sessionId,
        updatedAt: now,
        ...(input.clientOrigin
          ? { updatedClientOrigin: input.clientOrigin }
          : {}),
      };
      const dispatch: TaskDispatchRecord = {
        id: crypto.randomUUID(),
        taskId: task.id,
        sessionId,
        provider,
        outcome: association.outcome,
        createdAt: now,
        sourceSurface,
        ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
        claim: association.claim,
      };
      const links = this.buildDispatchLinks(updatedTask, input, sessionId);
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === task.id ? updatedTask : item,
          ),
          dispatches: [...data.dispatches, dispatch],
          links: uniqueLinks([...data.links, ...links]),
        },
        result: {
          task: updatedTask,
          dispatch,
          session: association.session,
          links,
        },
      };
    });
  }

  private async releaseTaskDispatchReservation(
    reservation: TaskDispatchReservation,
  ): Promise<{ kind: 'released' } | { kind: 'indeterminate'; reason: string }> {
    return await this.mutateStore<
      { kind: 'released' } | { kind: 'indeterminate'; reason: string }
    >((data) => {
      const current = data.tasks.find(
        (item) => item.id === reservation.task.id,
      );
      if (
        !current ||
        current.sessionId !== reservation.sessionId ||
        current.status !== 'in_progress' ||
        current.updatedAt !== reservation.task.updatedAt ||
        current.dispatchReservation?.sessionId !== reservation.sessionId ||
        current.dispatchReservation.reservedAt !==
          reservation.persisted.reservedAt ||
        current.dispatchReservation.generation !==
          reservation.persisted.generation
      ) {
        return {
          data,
          result: {
            kind: 'indeterminate' as const,
            reason: 'Task dispatch reservation was superseded during cleanup',
          },
        };
      }
      const { dispatchReservation: persistedReservation, ...unreserved } =
        current;
      const restored: TaskRecord = {
        ...unreserved,
        status: persistedReservation.priorStatus,
        endedAt: persistedReservation.priorEndedAt,
        dispatchedAt: persistedReservation.priorDispatchedAt,
        sessionId: persistedReservation.priorSessionId,
        updatedAt: new Date().toISOString(),
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === restored.id ? restored : item,
          ),
        },
        result: { kind: 'released' as const },
      };
    });
  }

  private async markDispatchReservationProviderStarting(
    reservation: TaskDispatchReservation,
  ): Promise<void> {
    const permits = await this.prepareFactoryAdmission(reservation.task.id);
    await this.mutateStore((data) => {
      const current = data.tasks.find(
        (item) => item.id === reservation.task.id,
      );
      if (!current?.dispatchReservation) {
        throw new Error('Task dispatch reservation was superseded');
      }
      if (!permits(current))
        throw new TaskDispatchStartRefusedError(
          'Open Factory approval changed before dispatch.',
        );
      const currentReservation = current.dispatchReservation;
      if (
        currentReservation.phase !== 'pre_provider' ||
        currentReservation.generation !== reservation.persisted.generation ||
        currentReservation.sessionId !== reservation.sessionId ||
        current?.updatedAt !== reservation.persisted.reservedAt
      ) {
        throw new Error('Task dispatch reservation was superseded');
      }
      const nextReservation: PersistedTaskDispatchReservation = {
        ...current.dispatchReservation,
        phase: 'provider_starting',
      };
      const nextTask: PersistedTaskRecord = {
        ...current,
        dispatchReservation: nextReservation,
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === nextTask.id ? nextTask : item,
          ),
        },
        result: undefined,
      };
    });
  }

  private async assertDispatchReservationProviderStarting(
    reservation: TaskDispatchReservation,
  ): Promise<() => void> {
    const permits = await this.prepareFactoryAdmission(reservation.task.id);
    const release = await this.acquireMutationLock(
      `${this.storePath}.mutation`,
    );
    try {
      const current = this.loadStore().tasks.find(
        (item) => item.id === reservation.task.id,
      );
      if (!current?.dispatchReservation) {
        throw new Error('Task dispatch reservation was superseded');
      }
      if (!permits(current))
        throw new TaskDispatchStartRefusedError(
          'Open Factory approval changed before dispatch.',
        );
      const currentReservation = current.dispatchReservation;
      if (
        currentReservation.phase !== 'provider_starting' ||
        currentReservation.generation !== reservation.persisted.generation ||
        currentReservation.sessionId !== reservation.sessionId ||
        current?.updatedAt !== reservation.persisted.reservedAt
      ) {
        throw new Error('Task dispatch reservation was superseded');
      }
      return () => {
        const latest = this.readTaskView(current.id);
        if (
          !latest ||
          latest.createdAt !== current.createdAt ||
          !permits(latest)
        )
          throw new TaskDispatchStartRefusedError(
            'Open Factory approval withdrawn.',
          );
      };
    } finally {
      await release();
    }
  }

  private async markDispatchReservationIndeterminate(
    reservation: TaskDispatchReservation,
  ): Promise<void> {
    await this.mutateStore((data) => {
      const current = data.tasks.find(
        (item) => item.id === reservation.task.id,
      );
      if (
        !current ||
        current.dispatchReservation?.generation !==
          reservation.persisted.generation ||
        current.dispatchReservation.sessionId !== reservation.sessionId
      ) {
        return { data, result: undefined };
      }
      const nextTask: PersistedTaskRecord = {
        ...current,
        dispatchReservation: {
          ...current.dispatchReservation,
          phase: 'indeterminate',
        },
      };
      return {
        data: {
          ...data,
          tasks: data.tasks.map((item) =>
            item.id === nextTask.id ? nextTask : item,
          ),
        },
        result: undefined,
      };
    });
  }

  /** AssignmentProvider artifact root for a project workspace — the SAME
   * `<workspace>/.kontourai/flow-agents` root the pinned package's own
   * `ensure-session`/`assignment-provider` CLI resolve (verified against
   * `workflow-sidecar.js`'s `artifactRoot = path.dirname(path.resolve(dir))`
   * for a `.kontourai/flow-agents/<slug>` artifact dir). */
  private assignmentArtifactRoot(workspace: string): string {
    return join(workspace, '.kontourai', 'flow-agents');
  }

  /** Resolves the (subjectId, artifactRoot, actor) triple a claim/release
   * call needs for this task+session, or null when claim tracking doesn't
   * apply (no/unnamespaced workItemRef, or no resolvable project
   * workspace). Shared by `claimForDispatch` and the compensating-release
   * path so both derive the SAME actor/artifactRoot, never a second,
   * drifting computation.
   *
   * It performs no I/O of its OWN; since archive#1501 the injected
   * `resolveProjectWorkspace` does (a live filesystem/git check through
   * `resolveProjectResource`), which is why this is async. It is still a pure
   * function of the task, the session and that resolver — it reads no store
   * and writes nothing. */
  private async buildClaimContext(
    task: TaskRecord,
    sessionId: string,
    resolveProjectWorkspace = this.resolveProjectWorkspace,
  ): Promise<{
    subjectId: string;
    artifactRoot: string;
    actor: AssignmentClaimActor;
  } | null> {
    const subjectId = task.workItemRef;
    if (!subjectId || !isNamespacedWorkItemRef(subjectId)) return null;
    const workspace = await resolveProjectWorkspace?.(task.projectId);
    if (!workspace) return null;
    return {
      subjectId,
      artifactRoot: this.assignmentArtifactRoot(workspace),
      actor: {
        runtime: 'station',
        session_id: sessionId,
        host: this.stationId() ?? UNIDENTIFIED_STATION,
      },
    };
  }

  /**
   * Attempts an AssignmentProvider claim for a dispatch of a provider-backed
   * task (namespaced `workItemRef`). Returns undefined for a local task (no
   * workItemRef) — unchanged dispatch behavior. Never throws.
   *
   * Fail-open is reserved for EXACTLY ONE condition (review findings #4 and
   * its confirmation-pass follow-up): the assignment-provider CLI package is
   * CONFIRMED not installed (`AssignmentClaimService` itself resolved no
   * package root) — `'unavailable'`, dispatch proceeds unclaimed. Every
   * other degraded path — no `assignmentClaimService` wired at all, an
   * unresolvable project workspace (`resolveProjectWorkspace` returning
   * undefined is production-reachable whenever a project's
   * `workingDirectory` is unset), a genuine actor conflict, or an
   * operational claim failure that leaves ownership indeterminate (lock
   * timeout, corrupt record, malformed output) — resolves to `'blocked'`
   * and the caller refuses dispatch. None of those are "no claim system
   * exists"; they are all "the claim system could not be consulted", which
   * must never be silently treated the same as package-absence.
   */
  private async claimForDispatch(
    task: TaskRecord,
    sessionId: string,
    signal?: AbortSignal,
    assignmentClaimService = this.assignmentClaimService,
    resolveProjectWorkspace = this.resolveProjectWorkspace,
  ): Promise<TaskAssignmentClaimSummary | undefined> {
    signal?.throwIfAborted();
    const subjectId = task.workItemRef;
    if (!subjectId || !isNamespacedWorkItemRef(subjectId)) return undefined;
    // The local Task is already visible to the fleet sender’s open-Task check.
    // Check the other direction before contacting Flow, even when the preview
    // has since been disabled. Only board-verified refs span Projects.
    const key = canonicalGitHubWorkItemRef(subjectId);
    const assigned = key && this.fleetAssignmentProject?.(key);
    if (
      assigned &&
      (task.workItemProvenance === 'project-board' ||
        this.sameProject(task.projectId, assigned))
    ) {
      taskAssignmentClaimTotal.add(1, {
        operation: 'claim',
        outcome: 'blocked',
      });
      return {
        outcome: 'blocked',
        subjectId,
        kind: 'conflict',
        reason:
          'An assignment for this issue is pending or running. Check its status in Tasks.',
      };
    }
    if (!assignmentClaimService) {
      // No claim service wired at all is an operational gap, not a
      // confirmed "no claim system installed" — fail CLOSED (confirmation
      // pass on finding #4).
      taskAssignmentClaimTotal.add(1, {
        operation: 'claim',
        outcome: 'blocked',
      });
      return {
        outcome: 'blocked',
        subjectId,
        kind: 'operational-error',
        reason: 'assignment claim service not configured',
      };
    }
    const context = await this.buildClaimContext(
      task,
      sessionId,
      resolveProjectWorkspace,
    );
    if (!context) {
      // An unresolvable project workspace is production-reachable
      // (`workingDirectory` is optional) and is NOT proof the package is
      // absent — fail CLOSED here too, rather than silently proceeding
      // claimless (confirmation pass on finding #4).
      taskAssignmentClaimTotal.add(1, {
        operation: 'claim',
        outcome: 'blocked',
      });
      return {
        outcome: 'blocked',
        subjectId,
        kind: 'operational-error',
        reason: 'project workspace not resolvable',
      };
    }
    const { artifactRoot, actor } = context;

    // Redispatch self-handoff (review finding #2 follow-through): if THIS
    // task's own prior dispatch still holds an active claim on the same
    // subject (the task-lifecycle-boundary / session.exited release
    // triggers haven't fired yet — e.g. the task is still 'ready' and the
    // user dispatched it again), release it first. This is Station
    // releasing its OWN previously-recorded claim using data it already
    // persisted — never a stale-lease/liveness reclaim of a claim some
    // OTHER actor holds, which still goes through claim()'s normal
    // conflict path below and can legitimately come back 'blocked'.
    const priorDispatch = this.readStore().dispatches.find(
      (item) =>
        item.taskId === task.id &&
        item.sessionId !== sessionId &&
        item.claim?.outcome === 'claimed' &&
        item.claim.subjectId === subjectId,
    );
    if (priorDispatch) {
      await this.releaseDispatchClaim(
        priorDispatch,
        task.id,
        `superseded by redispatch (session ${sessionId})`,
      );
    }

    const result = await assignmentClaimService.claim({
      artifactRoot,
      subjectId,
      actor,
      branch: `station/${sessionId}`,
      artifactDir: join(artifactRoot, subjectId),
      reason: `Station dispatch: task ${task.id}`,
    });
    const summary: TaskAssignmentClaimSummary =
      result.outcome === 'claimed'
        ? {
            outcome: 'claimed',
            subjectId,
            actor: toClaimActor(actor),
            claimedAt: canonicalizeProviderTimestamp(
              result.record.claimed_at,
              'Assignment-provider claimed_at',
            ),
          }
        : result.outcome === 'blocked'
          ? {
              outcome: 'blocked',
              subjectId,
              kind: result.kind,
              reason: result.reason,
              holderActor: result.holderActor
                ? toClaimActor(result.holderActor)
                : undefined,
            }
          : { outcome: 'unavailable', subjectId, reason: result.reason };
    taskAssignmentClaimTotal.add(1, {
      operation: 'claim',
      outcome: summary.outcome,
    });
    return summary;
  }

  /**
   * Compensates a claim acquired before durable dispatch association. Its
   * result is deliberately total: a caller must never restore a reservation
   * as retryable while the external claim may still be held.
   */
  private async compensateFailedDispatchClaim(
    task: TaskRecord,
    sessionId: string,
    originalError: unknown,
    assignmentClaimService = this.assignmentClaimService,
    resolveProjectWorkspace = this.resolveProjectWorkspace,
  ): Promise<{ kind: 'released' } | { kind: 'indeterminate'; reason: string }> {
    try {
      if (!assignmentClaimService) {
        return {
          kind: 'indeterminate',
          reason: 'assignment claim service is not configured for compensation',
        };
      }
      const context = await this.buildClaimContext(
        task,
        sessionId,
        resolveProjectWorkspace,
      );
      if (!context) {
        return {
          kind: 'indeterminate',
          reason: 'project workspace is not resolvable for compensation',
        };
      }
      const result = await assignmentClaimService.release({
        artifactRoot: context.artifactRoot,
        subjectId: context.subjectId,
        actor: context.actor,
        reason: `dispatch failed after claim: ${errorMessage(originalError)}`,
      });
      taskAssignmentClaimTotal.add(1, {
        operation: 'release',
        outcome: result.outcome,
      });
      if (result.outcome === 'released' || result.outcome === 'skipped') {
        return { kind: 'released' };
      }
      this.logger?.warn(
        'Failed to release assignment claim after a failed dispatch — claim may be orphaned until the next startup reconciliation sweep',
        {
          taskId: task.id,
          sessionId,
          subjectId: context.subjectId,
          reason: result.reason,
        },
      );
      return { kind: 'indeterminate', reason: result.reason };
    } catch (releaseError) {
      const reason = errorMessage(releaseError);
      this.logger?.warn('compensateFailedDispatchClaim threw unexpectedly', {
        taskId: task.id,
        sessionId,
        error: reason,
      });
      return { kind: 'indeterminate', reason };
    }
  }

  /**
   * Releases the AssignmentProvider claim recorded on a specific dispatch
   * record, if it is still marked `'claimed'`. Only ever marks the dispatch
   * record `'released'` in the store when the CLI confirmed the claim is
   * actually gone (`'released'`, or the CLI's own idempotent `'skipped'`
   * no-op) — a release that itself failed (`'failed'`/`'unavailable'`)
   * leaves the record `'claimed'` so it is found and retried again later
   * (review finding #3: a failed release must never read as success).
   * Never throws — every internal failure is logged and reported through
   * the return value.
   */
  private async releaseDispatchClaim(
    dispatch: TaskDispatchRecord,
    taskId: string,
    reason: string,
  ): Promise<
    'released' | 'skipped' | 'failed' | 'unavailable' | 'not-claimed'
  > {
    if (!this.assignmentClaimService) return 'unavailable';
    const claim = dispatch.claim;
    if (!claim?.actor || claim.outcome !== 'claimed') return 'not-claimed';
    const task = this.readTask(taskId);
    if (!task) return 'not-claimed';
    const workspace = await this.resolveProjectWorkspace?.(task.projectId);
    if (!workspace) {
      this.logger?.warn(
        'Cannot release assignment claim: project workspace not resolvable',
        { taskId, sessionId: dispatch.sessionId },
      );
      return 'unavailable';
    }
    const artifactRoot = this.assignmentArtifactRoot(workspace);
    const result = await this.assignmentClaimService.release({
      artifactRoot,
      subjectId: claim.subjectId,
      actor: {
        runtime: claim.actor.runtime,
        session_id: claim.actor.sessionId,
        host: claim.actor.host,
        human: claim.actor.human ?? null,
      },
      reason,
    });
    taskAssignmentClaimTotal.add(1, {
      operation: 'release',
      outcome: result.outcome,
    });
    if (result.outcome === 'unavailable' || result.outcome === 'failed') {
      this.logger?.warn(
        'Failed to release assignment claim; leaving it active for retry',
        {
          taskId,
          sessionId: dispatch.sessionId,
          outcome: result.outcome,
          reason: result.reason,
        },
      );
      return result.outcome;
    }
    // 'released' and 'skipped' (the CLI's own idempotent no-op) both mean
    // nothing is left to release — safe to mark this dispatch record so.
    await this.markDispatchClaimReleased(dispatch.id);
    return result.outcome;
  }

  /** Flips a dispatch record's `claim.outcome` to `'released'` in the
   * store — the ONLY place that ever does so; every release call site
   * (session-exited, task-terminal, redispatch self-handoff, startup
   * reconciliation) routes through `releaseDispatchClaim` above, which only
   * calls this after the CLI confirmed the claim is actually gone. */
  private async markDispatchClaimReleased(dispatchId: string): Promise<void> {
    await this.mutateStore((data) => {
      const index = data.dispatches.findIndex((item) => item.id === dispatchId);
      if (index === -1) return { data, result: undefined };
      const existingClaim = data.dispatches[index].claim;
      if (existingClaim?.outcome !== 'claimed') {
        return { data, result: undefined };
      }
      const updated: TaskDispatchRecord = {
        ...data.dispatches[index],
        claim: { ...existingClaim, outcome: 'released' },
      };
      return {
        data: {
          ...data,
          dispatches: data.dispatches.map((item, at) =>
            at === index ? updated : item,
          ),
        },
        result: undefined,
      };
    });
  }

  /**
   * Releases a task's AssignmentProvider claim on orchestration session end
   * or cancel (roadmap archive#584) — fires only for a REAL orchestrated session
   * (`session.exited`); the seeded `'task-dispatch'` path never
   * reaches this trigger at all (see `updateTaskStatus`'s doc comment) and
   * relies on `releaseClaimForTask` instead. Never throws; idempotent since
   * `session.exited` can fire more than once for the same thread.
   */
  async releaseClaimForSession(
    sessionId: string,
    reason: string,
  ): Promise<void> {
    try {
      if (!this.assignmentClaimService) return;
      const data = this.readStore();
      const task = data.tasks.find((item) => item.sessionId === sessionId);
      if (!task?.workItemRef) return;
      const dispatch = data.dispatches.find(
        (item) =>
          item.sessionId === sessionId && item.claim?.outcome === 'claimed',
      );
      if (!dispatch) return;
      await this.releaseDispatchClaim(dispatch, task.id, reason);
    } catch (error) {
      this.logger?.warn('releaseClaimForSession failed unexpectedly', {
        sessionId,
        error: errorMessage(error),
      });
    }
  }

  /**
   * Releases a task's active AssignmentProvider claim keyed by task id
   * rather than session id — the task-lifecycle-boundary release trigger
   * (review finding #2). Called by `updateTaskStatus` on every transition
   * into `done`/`canceled`, and by `claimForDispatch`'s redispatch
   * self-handoff. Never throws; idempotent (a task with no active claim is
   * a no-op).
   */
  /**
   * #4507: the worktree this Task's Sessions run in, if it has one: the
   * record in the Task worktree store for this Task incarnation.
   */
  readTaskWorktree(taskId: string): WorktreeSessionMetadata | undefined {
    const task = this.readStore().tasks.find((item) => item.id === taskId);
    return task
      ? this.taskWorktrees.read(taskId, task.createdAt)?.worktree
      : undefined;
  }

  /**
   * #4507: the Task's one worktree, provisioned or reused under its custody
   * queue and recorded in the Task worktree store before the queue moves
   * on. Recording is not tied to any dispatch's deadline: a dispatch that
   * stops waiting still leaves the checkout owned by the Task, so its next
   * dispatch reuses it and its terminal transition finalizes it. A Task
   * that finished (or was removed) while the checkout was being made has
   * it finalized here.
   */
  private async provisionTaskWorktree(
    taskId: string,
    agentStart: TaskDispatchAgentStart,
  ): Promise<WorktreeSessionMetadata> {
    return await this.withTaskWorktreeCustody(taskId, async () => {
      const task = this.readStore().tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task not found: ${taskId}`);
      if (isTerminalTaskStatus(task.status))
        throw new Error(`Task is ${task.status}`);
      const worktreeState = this.taskWorktrees.readState(
        taskId,
        task.createdAt,
      );
      if (task.resumes?.length && worktreeState.state === 'unreadable')
        throw new Error('The Task worktree store could not be read');
      const recorded =
        worktreeState.state === 'recorded' ? worktreeState.entry : undefined;
      // #4554: a resumed Task's first dispatch may find the kept worktree
      // still occupied by an earlier Session's turn (one that started after
      // the resume). It refuses rather than share the checkout; a later
      // dispatch, once the turn ends, reuses it.
      if (
        recorded &&
        task.resumes?.length &&
        task.dispatchedAt === undefined &&
        this.isWorkspaceBusy?.(recorded.worktree.path) !== false
      )
        throw new Error(
          "The Task's kept worktree has a running turn; dispatch it again once that turn ends",
        );
      const provisioned = await this.worktreeProvisioning.provisionForTask({
        repoPath: agentStart.cwd,
        taskId,
        providerKind: agentStart.provider,
        isolation: { ...agentStart.workspaceIsolation, mode: 'worktree' },
        ...(recorded ? { recorded: recorded.worktree } : {}),
      });
      if (provisioned.provenance !== 'reused')
        await this.taskWorktrees.update(taskId, () => ({
          taskCreatedAt: task.createdAt,
          worktree: provisioned.metadata,
        }));
      const current = this.readStore().tasks.find((item) => item.id === taskId);
      if (
        !current ||
        current.createdAt !== task.createdAt ||
        isTerminalTaskStatus(current.status)
      ) {
        await this.finalizeRecordedTaskWorktree(
          taskId,
          task.createdAt,
          current?.createdAt === task.createdAt ? current.status : 'done',
        );
        throw new Error(
          current?.createdAt === task.createdAt
            ? `Task is ${current.status}`
            : `Task was removed while its worktree was being provisioned`,
        );
      }
      return provisioned.metadata;
    });
  }

  /**
   * #4507: finalizes a done or canceled Task's worktree per its policy and
   * forgets a removed one. Never throws: the Task's transition has already
   * happened, and a worktree that could not be finalized stays recorded.
   */
  private async finalizeTaskWorktree(taskId: string): Promise<void> {
    try {
      await this.withTaskWorktreeCustody(taskId, async () => {
        const task = this.readStore().tasks.find((item) => item.id === taskId);
        if (!task || !isTerminalTaskStatus(task.status)) return;
        await this.finalizeRecordedTaskWorktree(
          taskId,
          task.createdAt,
          task.status,
        );
      });
    } catch (error) {
      this.logger?.warn('Task worktree could not be finalized', {
        taskId,
        error: errorMessage(error),
      });
    }
  }

  /**
   * #4507: retries finalization for every terminal Task whose worktree was
   * kept because a Session in it had a running turn. Called when a turn or
   * Session ends; a no-op while nothing is deferred.
   */
  async retryDeferredTaskWorktreeFinalizations(): Promise<void> {
    // A deferral is recorded on the Task's worktree entry, so one made
    // before a restart is picked up by the first retry after it (the
    // runtime retries once at startup, then on every turn or Session end).
    // Read back once the store can be read: a deferral recorded before a
    // restart, and a terminal Task whose worktree was never finalized (it
    // finished while the store was unreadable, or Station stopped before
    // finalization ran). While the store cannot be read, every later retry
    // tries again.
    if (!this.deferredTaskWorktreesLoaded) {
      const listed = this.taskWorktrees.listState();
      if (listed.state === 'listed') {
        this.deferredTaskWorktreesLoaded = true;
        // Discovery is synchronous. Finalization rechecks each Task under custody.
        const tasks = listed.entries.length ? this.readStore().tasks : [];
        for (const { taskId, entry } of listed.entries) {
          const task = tasks.find((item) => item.id === taskId);
          if (
            (entry.kept === undefined ||
              entry.kept.reason === 'session-running') &&
            task?.createdAt === entry.taskCreatedAt &&
            isTerminalTaskStatus(task.status)
          )
            this.deferredTaskWorktrees.add(taskId);
        }
      }
    }
    if (this.deferredTaskWorktrees.size === 0) return;
    for (const taskId of [...this.deferredTaskWorktrees])
      await this.finalizeTaskWorktree(taskId);
  }

  /** Runs inside the Task's custody queue. */
  private async finalizeRecordedTaskWorktree(
    taskId: string,
    taskCreatedAt: string,
    status: TaskStatus,
  ): Promise<void> {
    this.deferredTaskWorktrees.delete(taskId);
    const entry = this.taskWorktrees.read(taskId, taskCreatedAt);
    if (!entry) return;
    let finalization: Awaited<
      ReturnType<WorktreeProvisioningService['finalizeForTask']>
    >;
    try {
      finalization = await this.worktreeProvisioning.finalizeForTask({
        metadata: entry.worktree,
        taskId,
        terminalState: taskWorktreeTerminalState(status),
        ...(this.isWorkspaceBusy
          ? { isWorkspaceBusy: this.isWorkspaceBusy }
          : {}),
      });
    } catch (error) {
      await this.recordTaskWorktreeKept(taskId, entry.worktree.path, {
        reason: 'failed',
        detail: errorMessage(error),
      });
      throw error;
    }
    if (finalization.outcome !== 'kept') {
      await this.taskWorktrees.update(taskId, (current) =>
        current?.worktree.path === entry.worktree.path ? undefined : current,
      );
      return;
    }
    if (finalization.reason === 'session-running')
      this.deferredTaskWorktrees.add(taskId);
    await this.recordTaskWorktreeKept(taskId, entry.worktree.path, {
      reason: finalization.reason,
      ...(finalization.detail ? { detail: finalization.detail } : {}),
    });
  }

  private async recordTaskWorktreeKept(
    taskId: string,
    path: string,
    kept: { reason: TaskWorktreeKeptReason; detail?: string },
  ): Promise<void> {
    await this.taskWorktrees.update(taskId, (current) =>
      current?.worktree.path === path
        ? { ...current, kept: { ...kept, at: new Date().toISOString() } }
        : current,
    );
  }

  private async withTaskWorktreeCustody<T>(
    taskId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.taskWorktreeCustody.get(taskId) ?? Promise.resolve();
    const next = previous.then(operation, operation);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.taskWorktreeCustody.set(taskId, settled);
    try {
      return await next;
    } finally {
      if (this.taskWorktreeCustody.get(taskId) === settled)
        this.taskWorktreeCustody.delete(taskId);
    }
  }

  async releaseClaimForTask(taskId: string, reason: string): Promise<void> {
    try {
      if (!this.assignmentClaimService) return;
      const data = this.readStore();
      const dispatch = data.dispatches.find(
        (item) => item.taskId === taskId && item.claim?.outcome === 'claimed',
      );
      if (!dispatch) return;
      await this.releaseDispatchClaim(dispatch, taskId, reason);
    } catch (error) {
      this.logger?.warn('releaseClaimForTask failed unexpectedly', {
        taskId,
        error: errorMessage(error),
      });
    }
  }

  /**
   * Startup reconciliation sweep (review finding #5, hardened against a
   * confirmation-pass follow-up finding). a crash between `claim()`
   * succeeding and its compensating release (or a `session.exited`/
   * task-completion release that never landed because Station itself was
   * down) leaves a durable claim with no live owner. Never throws.
   *
   * SUBJECT-centric, not task-centric (the confirmation-pass fix): a
   * `workItemRef` can be shared by more than one local task, and the SAME
   * artifact root/subject can be shared across two different Station
   * homes. Evaluating "is this still MY current session" per task
   * independently let one task's own terminal status release ANOTHER
   * task's — or another Station instance's — genuinely live claim, because
   * `runtime === 'station'` on its own is not ownership proof (any Station
   * instance's dispatch writes that runtime string). The fix requires a
   * claim to clear ALL of:
   *
   *   1. Every LOCAL task referencing the subject is terminal
   *      (`done`/`canceled`) — if even one is still active, the claim is
   *      left alone entirely, no matter which session the CLI reports
   *      holding it.
   *   2. The claim is held by `runtime: 'station'` (never touches another
   *      runtime's claim, e.g. a live flow-agents CLI session).
   *   3. A dispatch record THIS instance itself persisted proves it: same
   *      subject, `claim.outcome === 'claimed'`, and an EXACT
   *      `sessionId` match against the CLI's reported holder session. This
   *      is the actual ownership proof — without it, a `'station'`-owned
   *      claim on a terminal-locally task's subject could just as easily
   *      be another Station instance's own live dispatch, and is left
   *      alone.
   *
   * Ambiguous cases (no proving dispatch record found, or any sibling task
   * still active) are NEVER released — "looks superseded relative to a
   * sibling task" is not a release condition. Re-checks the local
   * terminal/non-terminal set immediately before releasing to narrow the
   * race against a new task being dispatched onto the subject while the
   * sweep is still running.
   *
   * Residual gap (accepted limitation, ties to kontourai/archive#592's
   * `@kontourai/flow-agents` bump): a crash between `claim()` succeeding
   * and the dispatch's task-store write landing leaves NO dispatch record
   * at all for that attempt, so this sweep cannot prove ownership of it —
   * by design (never guess), that claim is left alone rather than reclaimed
   * on weaker evidence. The pinned 3.4.3 bare `assignment-provider claim`
   * has no TTL/liveness of its own to fall back on here; closing this fully
   * needs the typed, liveness-aware provider (archive#592).
   */
  async reconcileStaleAssignmentClaims(): Promise<{
    releasedSubjects: string[];
  }> {
    const released: string[] = [];
    try {
      if (!this.assignmentClaimService) return { releasedSubjects: released };
      const data = this.readStore();
      // One group per work item, however its ref is spelled (review round
      // 2, P3-7): an open Task on `github:A/b#1` keeps the claim a done Task
      // made on `github:a/b#1`. Each spelling is still released as the
      // subject its dispatch claimed.
      const tasksBySubject = new Map<string, TaskRecord[]>();
      for (const task of data.tasks) {
        const subjectId = task.workItemRef;
        if (!subjectId || !isNamespacedWorkItemRef(subjectId)) continue;
        const key = workItemRefKey(subjectId);
        const list = tasksBySubject.get(key) ?? [];
        list.push(task);
        tasksBySubject.set(key, list);
      }

      for (const [subjectKey, tasksForSubject] of tasksBySubject) {
        const isTerminal = (task: TaskRecord) =>
          task.status === 'done' || task.status === 'canceled';
        if (tasksForSubject.some((task) => !isTerminal(task))) continue;
        for (const subjectId of new Set(
          tasksForSubject.map((task) => task.workItemRef!),
        )) {
          let artifactRoot: string | undefined;
          for (const task of tasksForSubject) {
            const workspace = await this.resolveProjectWorkspace?.(
              task.projectId,
            );
            if (workspace) {
              artifactRoot = this.assignmentArtifactRoot(workspace);
              break;
            }
          }
          if (!artifactRoot) continue;

          const status = await this.assignmentClaimService.status({
            artifactRoot,
            subjectId,
          });
          if (status.outcome !== 'claimed') continue;
          if (status.actor.runtime !== 'station') continue;

          // Ownership proof: a dispatch record THIS instance persisted for a
          // task sharing this subject, whose session_id matches the CLI's
          // reported holder EXACTLY. `runtime === 'station'` alone proves
          // nothing about WHICH Station instance/task made the claim.
          const provingDispatch = data.dispatches.find(
            (dispatch) =>
              dispatch.claim?.outcome === 'claimed' &&
              dispatch.claim.subjectId === subjectId &&
              dispatch.sessionId === status.actor.session_id &&
              tasksForSubject.some((task) => task.id === dispatch.taskId),
          );
          if (!provingDispatch) continue; // ambiguous — never guess

          // Narrow the race against a new task being created and dispatched
          // onto this subject while the sweep is still running.
          const stillAllTerminal = this.readStore()
            .tasks.filter(
              (task) =>
                task.workItemRef !== undefined &&
                workItemRefKey(task.workItemRef) === subjectKey,
            )
            .every(isTerminal);
          if (!stillAllTerminal) continue;

          const result = await this.releaseDispatchClaim(
            provingDispatch,
            provingDispatch.taskId,
            'startup reconciliation: task reached a terminal status without a claim release',
          );
          taskAssignmentClaimTotal.add(1, {
            operation: 'reconcile',
            outcome: result,
          });
          if (result === 'released' || result === 'skipped') {
            released.push(subjectId);
          } else if (result === 'failed' || result === 'unavailable') {
            this.logger?.warn(
              'Startup reconciliation failed to release a stale assignment claim',
              { taskId: provingDispatch.taskId, subjectId, outcome: result },
            );
          }
        }
      }
    } catch (error) {
      this.logger?.warn('reconcileStaleAssignmentClaims failed unexpectedly', {
        error: errorMessage(error),
      });
    }
    return { releasedSubjects: released };
  }

  /**
   * Read-time AssignmentProvider claim status for a task's `workItemRef`
   * (roadmap archive#584) — independent of dispatch history, so the Tasks board
   * can show claim state and guard dispatch BEFORE the user attempts it.
   */
  async readClaimStatus(taskId: string): Promise<TaskClaimStatus> {
    const task = this.readStore().tasks.find((item) => item.id === taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const subjectId = task.workItemRef;
    if (!subjectId || !isNamespacedWorkItemRef(subjectId)) {
      return { state: 'none' };
    }
    if (!this.assignmentClaimService) {
      return {
        state: 'unavailable',
        subjectId,
        reason: 'assignment claim service not configured',
      };
    }
    const workspace = await this.resolveProjectWorkspace?.(task.projectId);
    if (!workspace) {
      return {
        state: 'unavailable',
        subjectId,
        reason: 'project workspace not resolvable',
      };
    }
    const artifactRoot = this.assignmentArtifactRoot(workspace);
    const result = await this.assignmentClaimService.status({
      artifactRoot,
      subjectId,
    });
    if (result.outcome === 'unavailable') {
      return { state: 'unavailable', subjectId, reason: result.reason };
    }
    if (result.outcome === 'free') {
      return { state: 'free', subjectId };
    }
    const actor = toClaimActor(result.actor);
    const mine =
      actor.runtime === 'station' && actor.sessionId === task.sessionId;
    return {
      state: mine ? 'claimed-by-me' : 'claimed-by-other',
      subjectId,
      actor,
    };
  }

  private seedSession(
    sessionId: string,
    provider: EngineId,
    owner: SessionOwnerStamp,
    model?: string,
    orchestrationService = this.orchestrationService,
  ): ProviderSession {
    if (orchestrationService) {
      return orchestrationService.seedSessionRecord({
        threadId: sessionId,
        provider,
        model,
        status: 'ready',
        ownerUserId: owner.ownerUserId,
        ...(owner.ownerAttribution
          ? { ownerAttribution: owner.ownerAttribution }
          : {}),
      });
    }
    const now = new Date().toISOString();
    return {
      provider,
      threadId: sessionId,
      status: 'ready',
      model,
      createdAt: now,
      updatedAt: now,
    };
  }

  private buildDispatchLinks(
    task: TaskRecord,
    input: TaskDispatchInput,
    sessionId: string,
  ): RelationGraphLink[] {
    const now = new Date().toISOString();
    const links: Array<Omit<RelationGraphLink, 'id' | 'createdAt'>> = [
      {
        sourceType: 'task',
        sourceId: task.id,
        targetType: 'session',
        targetId: sessionId,
        relationType: 'spawned_session',
        confidence: 1,
        source: 'dispatch',
      },
    ];

    const agentId = normalizeText(input.agentId) || task.agentId;
    if (agentId) {
      links.push({
        sourceType: 'task',
        sourceId: task.id,
        targetType: 'agent',
        targetId: agentId,
        relationType: 'owned_by_agent',
        confidence: 1,
        source: 'dispatch',
      });
    }

    const skillName = normalizeText(input.skillName) || task.skillName;
    if (skillName) {
      links.push({
        sourceType: 'task',
        sourceId: task.id,
        targetType: 'skill',
        targetId: skillName,
        relationType: 'uses_skill',
        confidence: 1,
        source: 'dispatch',
      });
    }

    for (const file of input.relatedFiles ?? []) {
      const targetId = normalizeText(file);
      if (!targetId) continue;
      links.push({
        sourceType: 'task',
        sourceId: task.id,
        targetType: 'file',
        targetId,
        relationType: 'touches_file' as RelationType,
        confidence: 0.8,
        source: 'dispatch',
      });
    }

    return links.map((link) => ({
      ...link,
      id: crypto.randomUUID(),
      createdAt: now,
    }));
  }
}
