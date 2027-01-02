/**
 * Runtime-owned Project/Task room authority.  HTTP callers name only a Task;
 * this module derives the Project scope and every opaque room grant from the
 * authenticated request on each operation.
 */
import { createHash, hash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import type { HomeTransferClosingSeal } from '@kontourai/station-contracts/cloud-move';
import {
  LIVE_ACTIVITY_MAX_PARTICIPANTS,
  LIVE_ACTIVITY_MAX_ROOMS,
  LIVE_ACTIVITY_SCHEMA_VERSION,
  type LiveActivityRoomProjection,
} from '@kontourai/station-contracts/live-activity';
import type {
  ProjectTaskRoomAppendOutcome,
  ProjectTaskRoomAuthority,
  ProjectTaskRoomGrant,
  ProjectTaskRoomGrantKind,
  ProjectTaskRoomOpenOutcome,
  ProjectTaskRoomOutputFeedback,
  ProjectTaskRoomPrincipal,
  ProjectTaskRoomReadOutcome,
  ProjectTaskRoomRecord,
  ProjectTaskRoomScope,
  TaskRoomAttachment,
} from '@kontourai/station-contracts/project-task-room';
import { isTaskRoomAttachments } from '@kontourai/station-contracts/project-task-room';
import {
  isWellFormedUnicode,
  type TaskDispatchResult,
  type TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import {
  type TaskMemoryRecord,
  type TaskRecordAutomationMark,
  type TaskRecordWrite,
  type TaskSummaryRevision,
  taskAwaitsAnswer,
} from '@kontourai/station-contracts/task-memory';
import {
  isSharedResultRef,
  type SharedResultRef,
  TASK_ROOM_SHARED_RESULT_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import {
  DEFAULT_LIVE_WORK_BOUNDS,
  LIVE_WORK_RECOVERY_SCHEMA_VERSION,
  type LiveWorkAuthorization,
  type LiveWorkCapability,
  type LiveWorkMutationOutcome,
  type LiveWorkRecoveryAuthorization,
  type LiveWorkRecoveryState,
  type LiveWorkScope,
  LiveWorkSession,
} from '../../domain/live-work-session.js';
import type { RevisionEvidenceAdmissionRefusal } from '../../domain/revision-bound-evidence.js';
import {
  SHARED_WORKING_STATE_SCHEMA_VERSION,
  SharedWorkingState,
  type TextDocumentOperation,
} from '../../domain/shared-working-state.js';
import {
  createSharedWorkingStateEditingCapability,
  lowSortingIntentId,
  type SharedWorkingStateEditBatch,
  sharedWorkingStateEditBatchDigest,
} from '../../domain/shared-working-state-editing.js';
import { taskRoomDocumentSeedRefusal } from '../../domain/task-room-document-capacity.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { createLogger } from '../../utils/logger.js';
import type { SaidMessage } from '../projects/conversation-for-agent.js';
import type { ChangeAuthor } from '../projects/task-change-author.js';
import type { AuthoredTaskGraph } from '../projects/task-graph-service.js';
import type { TaskRoomAttachments } from '../projects/task-room-attachments.js';
import { ProjectTaskLiveWorkHistoryAdapter } from './project-task-live-work-history-adapter.js';
import {
  projectTaskRoomDocumentId,
  projectTaskRoomRevisionPublicationId,
} from './project-task-room-document-id.js';
import type {
  ProjectTaskRoomAgentGrantAuthority,
  ProjectTaskRoomCapabilityAuthority,
  ProjectTaskRoomCapabilityResolution,
  ProjectTaskRoomHistory,
  ProjectTaskRoomLinkAuthority,
  ProjectTaskRoomOutputFeedbackTargets,
} from './project-task-room-history.js';
import {
  PROJECT_TASK_ROOM_LIMITS,
  projectTaskRoomChannelId,
} from './project-task-room-history.js';
import {
  type ReplicaAction,
  type ReplicaIntent,
  type ReplicaOutcome,
  validReplicaAction,
} from './project-task-room-replica.js';
import type { ProjectTaskRoomRevisionEvidencePort } from './project-task-room-revision-evidence-bridge.js';
import type { ProjectTaskRoomWorkingState } from './project-task-room-working-state.js';
import { createOrchestrationRunId } from './run-projection.js';
import { sharedRoomAnswerIdentity } from './shared-room-answer-identity.js';
import type { SharedTaskRoomTurn } from './shared-task-room-turn.js';
import type {
  TaskMemoryStore,
  TaskRecordWriteOutcome,
  TaskRecordWriteResult,
  TaskSummaryUpdateOutcome,
  TaskSummaryUpdateResult,
} from './task-memory-store.js';

const logger = createLogger({ name: 'project-task-room' });
/** Long enough for a room worker that was ended to be started again. */
const BRIEF_SEED_PAUSES_MS = [300, 1_200] as const;

type RecoverableRoomHistory = Omit<ProjectTaskRoomAuthority, 'append'> &
  Pick<ProjectTaskRoomHistory, 'append'> &
  Partial<
    Pick<
      ProjectTaskRoomHistory,
      | 'readLatest'
      | 'findByProposal'
      | 'readSourceSeal'
      | 'transferReplica'
      | 'readReplicaAttachment'
    >
  >;
type BrowserCapability = 'discover' | 'history-read' | 'message-write';
type RequestCapability = BrowserCapability | 'edit-plan' | 'other';
type RoomCapability =
  | BrowserCapability
  | 'lifecycle-append'
  | 'home-transfer'
  | 'revision-link'
  | 'agent-publish';
// Room policy is deliberately independent from mutable Task projection fields
// such as status, dispatch association, and updatedAt. Those transitions are
// enforced through the exact task/document and principal checks at each effect.
const PROJECT_TASK_ROOM_POLICY_REVISION = 'project-task-room-policy/v1';
const PROJECT_TASK_ROOM_CURSOR_TTL_MS = 15_000;
/**
 * A browser tab goes quiet whenever it is hidden for a while (#6937). Someone
 * back within a working day was never away as far as the Task's history goes.
 * Recording each lapse would also crowd out messages: history keeps a fixed
 * number of records.
 */
const PROJECT_TASK_ROOM_LIVE_BOUNDS = { absenceMs: 12 * 60 * 60 * 1000 };
const MAX_TABS_PER_PERSON = 32;
/** Bounds one request: at most this many reads of up to a page each. */
const MAX_SHOWN_HISTORY_READS = 40;

/** Which browser tab sent this, as the client's own opaque id. */
function clientTab(request: Request): string | undefined {
  const tab = request.headers.get('X-Station-Client-Session');
  return tab && tab.length <= 64 ? tab.toLowerCase() : undefined;
}
const PROJECT_TASK_ROOM_CURSOR_LIMIT = 64;
const PROJECT_TASK_ROOM_CURSOR_RATE_PER_SECOND = 20;
export const LIVE_ACTIVITY_MAX_ROOM_SCAN = LIVE_ACTIVITY_MAX_ROOMS * 4;

/** Pure bounded ordering: unreadable entries cannot consume the 64-room cap. */
export function orderedLiveActivityEntries<
  T extends {
    readonly room: {
      readonly scope: Pick<LiveWorkScope, 'projectId' | 'taskId' | 'surfaceId'>;
    };
  },
>(entries: readonly T[]): readonly T[] {
  return [...entries]
    .sort((left, right) =>
      [
        left.room.scope.projectId,
        left.room.scope.taskId,
        left.room.scope.surfaceId,
      ]
        .join('\u0000')
        .localeCompare(
          [
            right.room.scope.projectId,
            right.room.scope.taskId,
            right.room.scope.surfaceId,
          ].join('\u0000'),
        ),
    )
    .slice(0, LIVE_ACTIVITY_MAX_ROOM_SCAN);
}

export function canCollectLiveActivityRoom(authorizedRooms: number): boolean {
  return authorizedRooms < LIVE_ACTIVITY_MAX_ROOMS;
}
interface RequestPrincipal {
  readonly kind: 'granted';
  readonly operatorId: string;
  readonly deviceId: string;
  readonly policyRevision: string;
  readonly displayName?: string;
  readonly member?: true;
}

export interface ProjectTaskRoomRequestAuthority {
  matchesMemberPublication?(
    request: Request,
    taskId: string,
    expected: { principalId: string; shareId: string },
  ): boolean;
  /** Synchronous grant recheck for SQLite transactions; absent support refuses writes. */
  isCurrent?(
    request: Request,
    principal: RequestPrincipal,
    taskId: string,
    capability: RequestCapability,
  ): boolean;
  resolve(
    request: Request,
    taskId: string,
    capability: RequestCapability,
  ): Promise<RequestPrincipal | { readonly kind: 'revoked' | 'unavailable' }>;
}
interface ProjectTaskRoomRuntimeDeps {
  readonly subscribeMembershipChanges?: (
    listener: (change: {
      projectId: string;
      principalId: string;
      revision: number;
    }) => void,
  ) => () => void;
  readonly attachments?: TaskRoomAttachments;
  readonly taskGraph: Pick<
    { readTaskView(taskId: string): TaskRecord | null },
    'readTaskView'
  > &
    Partial<Pick<AuthoredTaskGraph, 'by' | 'recordedPlace'>>;
  readonly authorOf?: (request: Request) => ChangeAuthor;
  readonly projectForId: (
    projectId: string,
  ) => { readonly id: string; readonly slug: string } | undefined;
  readonly history: (authority: {
    capabilities: ProjectTaskRoomCapabilityAuthority;
    agents: ProjectTaskRoomAgentGrantAuthority;
    links?: ProjectTaskRoomLinkAuthority;
    outputFeedbackTargets?: ProjectTaskRoomOutputFeedbackTargets;
  }) => RecoverableRoomHistory;
  /** archive#3546 bridge: recorder, scope-bound resolver, and lifecycle owner. */
  readonly revisionEvidence?: ProjectTaskRoomRevisionEvidencePort;
  readonly outputFeedbackTargets?: ProjectTaskRoomOutputFeedbackTargets;
  readonly working: ProjectTaskRoomWorkingState;
  readonly requestAuthority: ProjectTaskRoomRequestAuthority;
  /** Private journal lookup, filtered by current Task incarnation and immutable execution binding. */
  readonly readAgentRequests?: (taskId: string) => Promise<
    readonly {
      sessionId: string;
      agentId: string;
      ownerOperatorId: string;
      taskCreatedAt: string;
      createdAt: string;
    }[]
  >;
  /** Durable Session projection used to reconstruct exact provider/lifecycle. */
  readonly readAgentLifecycle?: (input: { sessionId: string }) => Promise<
    | {
        readonly provider: string;
        readonly createdAt?: string;
        readonly updatedAt?: string;
        readonly outcome?: 'completed' | 'failed' | 'cancelled';
      }
    | undefined
  >;
  /**
   * The immutable Session -> Task room binding written at provider start.
   * Task-memory write authority starts here; absent, no Session can write.
   */
  readonly readExecutionBinding?: (
    sessionId: string,
  ) => { readonly projectId: string; readonly taskId: string } | undefined;
  readonly conversationOfSession?: (sessionId: string) => string;
  readonly currentConversationSessionId?: (conversationId: string) => string;
  /** #4003 Task memory; absent, memory reads and writes are unavailable. */
  readonly memory?: TaskMemoryStore;
  /**
   * #4003 lead wake: told of each Task record version after its write has
   * committed. Its outcome and any throw are its own: the write stands.
   */
  readonly afterTaskRecord?: (input: {
    readonly incarnation: {
      readonly taskId: string;
      readonly taskCreatedAt: string;
    };
    readonly record: TaskMemoryRecord;
  }) => Promise<unknown> | unknown;
  readonly readDisplayName?: (
    id: string,
    taskId: string,
  ) => Promise<string | undefined>;
  /** The name of somebody a member of this Task's Project can see there now. */
  readonly readVisibleName?: (
    id: string,
    taskId: string,
  ) => Promise<string | undefined>;
  readonly readAgentLabel?: (agentId: string) => Promise<string | undefined>;
  readonly readSharedTaskRoomTurn?: (
    sessionId: string,
    turnId: string,
  ) => SharedTaskRoomTurn | undefined;
  readonly readAgentAnswers?: (input: {
    alreadyPublished(turnId: string): Promise<boolean>;
    sessionId: string;
    ownerOperatorId: string;
  }) => Promise<
    readonly { turnId: string; text: string; occurredAt: string }[]
  >;
  readonly onAnswerUnavailable?: (
    error: TaskRoomAnswerUnavailableError,
    taskId: string,
  ) => void;
  /** Hosted tenancy has no task-room ownership model yet: never expose it. */
  readonly hosted?: () => boolean;
  /** Test-only crash boundary for durable publication recovery proofs. */
  readonly afterRevisionPublicationStep?: (
    step: 'document-commit' | 'freeze' | 'link-commit',
  ) => void;
}
interface IssuedGrant {
  readonly capability: RoomCapability;
  readonly scope: ProjectTaskRoomScope;
  readonly principal:
    | RequestPrincipal
    | Extract<ProjectTaskRoomPrincipal, { kind: 'agent' }>;
  readonly request?: Request;
  /** A bounded server-minted live-material authority, never a browser key. */
  readonly material?: true;
  readonly receiptId: string;
  readonly currentSharedAnswer?: () => boolean;
  readonly currentSharedRead?: () => Promise<boolean>;
  readonly expectedTaskCreatedAt?: string;
}
interface IssuedEditPlan {
  readonly batch: SharedWorkingStateEditBatch;
  readonly scope: { projectId: string; taskId: string; documentId: string };
  readonly principal: RequestPrincipal;
  readonly issuedAt: number;
  readonly onlyIfEmpty?: true;
}
interface LiveMaterialAuthority {
  readonly principal: RequestPrincipal;
}
interface PersistedLiveRoomRecovery {
  readonly schemaVersion: 'station.project-task-room-runtime-recovery/v1';
  readonly state: LiveWorkRecoveryState;
  /** Only armed intents may cross a process boundary into system replay. */
  readonly armedIntentIds: readonly string[];
  /** Private, server-only bindings for durable system reconciliation. */
  readonly authorities: readonly {
    readonly token: string;
    readonly principal: RequestPrincipal;
  }[];
}
export type SharedTaskChange = 'history' | 'document' | 'closed';
type SharedTaskListener = (change: SharedTaskChange) => void;

interface RoomSubscriber {
  readonly request: Request;
  readonly emit: (event: unknown) => void;
  readonly principal: RequestPrincipal;
  unsubscribeMembership?: () => void;
  ready: boolean;
  pending: unknown[];
}
interface LiveRoomEntry {
  readonly generation: string;
  readonly room: LiveWorkSession;
  readonly authorities: Map<string, LiveMaterialAuthority>;
  /** Current TTL authority per paired-device actor. */
  readonly ttlAuthorities: Map<string, string>;
  /** Each person's latest admitted request, to notice when access ends. */
  readonly admissions: Map<
    string,
    {
      readonly request: Request;
      readonly principal: RequestPrincipal;
      /** When each of their open tabs stops counting as here. */
      readonly tabs: Map<string, number>;
    }
  >;
  readonly cursors: Map<
    string,
    {
      readonly actorId: string;
      readonly workingRevision: string;
      readonly selection: { readonly anchor: number; readonly focus: number };
      readonly expiresAt: number;
      readonly publicationId: string;
    }
  >;
  readonly cursorAdmissions: Map<
    string,
    { readonly timestamp: number; readonly publicationId: string }[]
  >;
  /**
   * Agent presence is projected only after TaskDispatcher has durably bound
   * the exact Task, Agent, and orchestration Session. It is intentionally
   * separate from paired-device identity material: a browser can neither
   * mint nor mutate these entries.
   */
  readonly agentParticipants: Map<
    string,
    {
      readonly actor: {
        readonly actorId: string;
        readonly kind: 'agent';
        readonly label: string;
      };
      readonly work: {
        readonly sessionId: string;
        readonly runId?: string;
        readonly workName: string;
        readonly workState: 'working' | 'blocked';
        readonly startedAt: number;
      };
      readonly publication: 'published';
    }
  >;
}
interface PendingAgentLifecycle {
  readonly taskId: string;
  readonly sessionId: string;
  readonly provider?: string;
  readonly outcome: 'started' | 'completed' | 'failed' | 'cancelled';
  readonly dispatchId: string;
  readonly occurredAt: string;
  readonly authorizationReceiptId: string;
}

type TaskRoomWrittenMessage = Omit<SaidMessage, 'threadId'> & {
  sessionId?: string;
};
type ProjectTaskRoomRuntimeOutcome<T> =
  | T
  | { readonly kind: 'not-found' | 'unavailable' };

type ProjectTaskRoomInspectionOutcome =
  | {
      readonly kind: 'available';
      readonly taskId: string;
      readonly channelId: string;
    }
  | { readonly kind: 'not-found' | 'denied' | 'unavailable' };

type ProjectTaskRoomSourceSealObservationOutcome =
  | { readonly kind: 'sealed'; readonly seal: HomeTransferClosingSeal }
  | {
      readonly kind:
        | 'unsealed'
        | 'denied'
        | 'not-found'
        | 'unavailable'
        | 'conflict';
    };

type LiveCommandInput = {
  taskId: string;
  request: Request;
  command:
    | 'join'
    | 'heartbeat'
    | 'announce'
    | 'depart'
    | 'watch'
    | 'follow'
    | 'stop'
    | 'typing'
    | 'cursor'
    | 'finish';
  requestId?: string;
  paneId?: string;
  targetActorId?: string;
  active?: boolean;
  generation?: string;
  workingRevision?: string;
  selection?: { anchor: number; focus: number };
  outcome?: 'completed' | 'failed' | 'cancelled';
};

export class TaskRoomAnswerUnavailableError extends Error {
  constructor(
    readonly sessionId: string,
    readonly turnId: string,
  ) {
    super('Completed Task answer is unavailable.');
    this.name = 'TaskRoomAnswerUnavailableError';
  }
}

export class ProjectTaskRoomRuntime {
  readonly #deps: ProjectTaskRoomRuntimeDeps;
  readonly #issued = new Map<string, IssuedGrant>();
  readonly #plans = new Map<string, IssuedEditPlan>();
  /** Ephemeral request context for one in-flight material effect only. */
  readonly #activeLiveMaterial = new Map<string, Request>();
  /** System recovery is explicit and never borrows a subscriber request. */
  readonly #activeLiveRecovery = new Set<string>();
  readonly #history: RecoverableRoomHistory;
  readonly #live = new Map<string, LiveRoomEntry>();
  readonly #liveStateChains = createKeyedSerialQueue();
  readonly #recovery = new Map<string, Promise<boolean>>();
  readonly #subscribers = new Map<string, Set<RoomSubscriber>>();
  /**
   * Document projection is causally independent of ephemeral live presence.
   * Keep its exact in-order stream apart from the latter's potentially slow
   * per-delivery reauthorization, so typing/cursor recovery cannot stall a
   * durable accepted edit's rendered projection.
   */
  readonly #documentNotificationChains = new Map<string, Promise<void>>();
  readonly #notificationChains = new Map<string, Promise<void>>();
  #unwatchWorking: (() => void) | undefined;
  readonly #sessionRuns = new Map<string, string>();
  readonly #agentNames = new Map<string, string>();
  readonly #displayNames = new Map<string, string>();
  readonly #published = new Set<string>();
  readonly #unpostedAnswers = new Set<string>();
  readonly #sharedTaskListeners = new Map<string, Set<SharedTaskListener>>();
  #closed = false;

  constructor(deps: ProjectTaskRoomRuntimeDeps) {
    this.#deps = deps;
    this.#history = deps.history({
      capabilities: {
        resolve: (input) => this.#resolveGrant(input.grant, input.required),
      },
      ...(deps.outputFeedbackTargets
        ? { outputFeedbackTargets: deps.outputFeedbackTargets }
        : {}),
      agents: { revalidate: (receipt) => this.#revalidateAgent(receipt) },
      ...(deps.revisionEvidence ? { links: deps.revisionEvidence.links } : {}),
    });
  }

  #publicationKey(scope: ProjectTaskRoomScope, proposalId: string): string {
    return JSON.stringify([
      scope,
      this.#deps.taskGraph.readTaskView(scope.taskId)?.createdAt,
      proposalId,
    ]);
  }

  #rememberPublication(key: string) {
    while (this.#published.size >= 4096)
      this.#published.delete(this.#published.keys().next().value!);
    this.#published.add(key);
  }

  async #alreadyPublished(
    scope: ProjectTaskRoomScope,
    principal: Extract<ProjectTaskRoomPrincipal, { kind: 'agent' }>,
    proposalId: string,
    taskCreatedAt: string,
  ) {
    const key = this.#publicationKey(scope, proposalId);
    if (this.#published.has(key)) return true;
    const existing = await this.#history.findByProposal?.({
      grant: this.#issueAgent(scope, principal, 'history-read', taskCreatedAt),
      proposalId,
    });
    if (existing) this.#rememberPublication(key);
    return Boolean(existing);
  }

  async #visibleNames(result: ProjectTaskRoomReadOutcome) {
    const names = new Map<string, string>();
    if (result.kind !== 'available') return names;
    const taskIds = new Map(
      result.records.flatMap(({ principal, scope }) =>
        principal.kind === 'agent'
          ? []
          : [[personIdOf(principal), scope.taskId] as const],
      ),
    );
    for (const [id, taskId] of taskIds) {
      const name = await this.#deps.readVisibleName?.(id, taskId);
      if (name) names.set(id, name);
    }
    return names;
  }

  async #hydrateHistoryLabels(result: ProjectTaskRoomReadOutcome) {
    if (result.kind !== 'available') return;
    const people = new Set<string>();
    const agents = new Set<string>();
    const sessions = new Set<string>();
    for (const record of result.records) {
      if (record.principal.kind !== 'agent') {
        const personId = personIdOf(record.principal);
        if (people.has(personId)) continue;
        people.add(personId);
        const name = await this.#deps.readDisplayName?.(
          personId,
          record.scope.taskId,
        );
        if (name) this.#displayNames.set(personId, name);
      } else if (record.principal.kind === 'agent') {
        if (!agents.has(record.principal.agentId)) {
          agents.add(record.principal.agentId);
          const name = await this.#deps.readAgentLabel?.(
            record.principal.agentId,
          );
          if (name) this.#agentNames.set(record.principal.agentId, name);
        }
        const sessionId = agentSessionId(record.principal);
        if (!sessionId || sessions.has(sessionId)) continue;
        sessions.add(sessionId);
        const session = await this.#deps.readAgentLifecycle?.({ sessionId });
        if (sessionId && session)
          this.#sessionRuns.set(
            sessionId,
            createOrchestrationRunId(session.provider, sessionId),
          );
      }
    }
  }

  /** Server-only ingress after Task/Session association; no browser DTO enters here. */
  async prepareAgentStarted(result: TaskDispatchResult): Promise<void> {
    const lifecycle = agentStartedLifecycle(result);
    if (!lifecycle) return;
    if ((await this.#persistAgentLifecycle(lifecycle)) !== 'stored')
      throw new Error('Agent lifecycle publication could not be stored');
  }

  /** Server-only ingress after Task/Session association; no browser DTO enters here. */
  async publishAgentStarted(result: TaskDispatchResult): Promise<void> {
    const lifecycle = agentStartedLifecycle(result);
    if (!lifecycle) return;
    await this.#persistAgentLifecycle(lifecycle);
    await this.#publishAgentLifecycle(lifecycle);
  }

  /**
   * Server-only agent editing ingress. The caller supplies no operation graph,
   * actor identity, Project scope, or room authority: all of those are derived
   * again from the durable Task/Session association on both sides of every
   * asynchronous boundary.
   */
  async seedPerformanceOperations(input: {
    readonly taskId: string;
    readonly count: 1 | 10 | 10_000;
  }): Promise<{
    readonly kind: 'seeded';
    readonly taskId: string;
    readonly operationCount: number;
    readonly baseRevision: string;
    readonly revision: string;
  }> {
    if (this.#closed || this.#deps.hosted?.())
      throw new Error('Performance operation seed is unavailable');
    const roomScope = this.#scope(input.taskId);
    if (!roomScope)
      throw new Error('Performance operation Task is unavailable');
    const scope = { ...roomScope, documentId: documentIdFor(roomScope) };
    const snapshot = await this.#deps.working.privateSnapshot({ scope });
    if (!snapshot)
      throw new Error('Performance operation state is unavailable');
    const actorId = 'performance-seed';
    const epoch = authorizationEpoch(this.#roomPolicyRevision(roomScope));
    const seedId = randomUUID().replaceAll('-', '').slice(0, 12);
    let revision = snapshot.revision;
    const operationAt = (index: number): TextDocumentOperation => {
      const operationId = `p:${seedId}:${index}`;
      const priorOperationId =
        index === 0 ? undefined : `p:${seedId}:${index - 1}`;
      return {
        schemaVersion: SHARED_WORKING_STATE_SCHEMA_VERSION,
        operationId,
        documentId: scope.documentId,
        replicaId: `p:${seedId}`,
        actor: {
          actorId,
          kind: 'agent',
        },
        parents: priorOperationId ? [priorOperationId] : [],
        authorizationEpoch: epoch,
        kind: 'insert',
        after: priorOperationId ? `${priorOperationId}:0` : null,
        text: String(index % 10),
      };
    };
    for (let offset = 0; offset < input.count; offset += 300) {
      const operations = Array.from(
        { length: Math.min(300, input.count - offset) },
        (_, index) => operationAt(offset + index),
      );
      const intentId = `p:${seedId}:b:${offset}`;
      const result = await this.#deps.working.settle({
        scope,
        intentId,
        intentDigest: sharedWorkingStateEditBatchDigest({
          intentId,
          scope,
          operations,
        }),
        actorId,
        actorLabel: 'Performance fixture',
        actorKind: 'agent',
        epoch,
        operations,
        suppressRevisionPublicationForDiagnostic: true,
      });
      if (result.kind !== 'committed' && result.kind !== 'duplicate')
        throw new Error(
          `Performance operation seed was ${result.kind} at ${offset}`,
        );
      if (!result.revision)
        throw new Error('Performance operation seed lacks revision');
      revision = result.revision;
    }
    return {
      kind: 'seeded',
      taskId: input.taskId,
      operationCount: input.count,
      baseRevision: snapshot.revision,
      revision,
    };
  }

  /** Who changes the Plan, and where the Task's history keeps that. */
  #recorded(taskId: string, author: () => ChangeAuthor | undefined) {
    const place = this.#deps.taskGraph.recordedPlace?.(taskId);
    if (!place) return {};
    return {
      recorded: {
        ...place,
        author: author() ?? {
          kind: 'not_recorded' as const,
          reason: 'request',
        },
      },
    };
  }

  async publishAgentDocumentEdit(input: {
    readonly taskId: string;
    readonly agentId: string;
    readonly sessionId: string;
    readonly provider: string;
    readonly desiredText: string;
  }): Promise<
    | {
        readonly kind: 'committed' | 'duplicate' | 'unchanged';
        readonly revision: string;
        readonly text: string;
        readonly sessionId: string;
        readonly runId: string;
      }
    | {
        readonly kind: 'not-found' | 'refused' | 'unavailable';
        readonly reason?: string;
      }
  > {
    if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
    const association = this.#agentAssociation(input);
    if (!association) return { kind: 'not-found' };
    const snapshot = await this.#deps.working.privateSnapshot({
      scope: association.document,
    });
    if (!snapshot || !this.#agentAssociation(input))
      return { kind: 'unavailable' };
    const state = new SharedWorkingState({
      scope: association.document,
      snapshot,
    });
    const runId = createOrchestrationRunId(input.provider, input.sessionId);
    const actorId = agentActorId(input.taskId, input.agentId, input.sessionId);
    const capability = createSharedWorkingStateEditingCapability({
      scope: association.document,
      snapshot: () => snapshot,
      authorization: () => ({
        scope: association.document,
        epoch: authorizationEpoch(this.#roomPolicyRevision(association.scope)),
        allowedActorIds: new Set([actorId]),
      }),
      actor: () => ({
        actorId,
        kind: 'agent',
        displayLabel: input.agentId,
      }),
      attribution: () => ({
        projectId: association.scope.projectId,
        taskId: input.taskId,
        agentSessionId: input.sessionId,
        runId,
        correlationId: `agent-edit:${input.taskId}:${input.sessionId}`,
      }),
      replicaId: `agent-session:${input.sessionId}`,
      nextIntentId: roomEditIntentId,
    });
    const plan = capability.plan({
      currentText: state.text(),
      desiredText: input.desiredText,
      selection: {
        anchor: input.desiredText.length,
        focus: input.desiredText.length,
      },
      pending: [],
    });
    if (plan.outcome === 'unchanged')
      return {
        kind: 'unchanged',
        revision: snapshot.revision,
        text: state.text(),
        sessionId: input.sessionId,
        runId,
      };
    if (plan.outcome !== 'planned')
      return { kind: 'refused', reason: plan.reason };
    const settlement = {
      scope: association.document,
      intentId: plan.batch.intentId,
      intentDigest: plan.batch.digest,
      coalesceRevisionPublication: true,
      ...this.#recorded(input.taskId, () => ({
        kind: 'agent',
        agent: input.agentId,
        sessionId: input.sessionId,
      })),
      actorId,
      actorLabel: input.agentId,
      actorKind: 'agent',
      publicationCorrelation: {
        agentSessionId: input.sessionId,
        runId,
      },
      // Evidence publication still requires the durable Task owner; the
      // immutable working operations themselves retain exact Agent + Session
      // + Run attribution.
      publicationPrincipal: {
        operatorId: association.task.createdBy,
        deviceId: `agent-session:${input.sessionId}`,
        policyRevision: this.#roomPolicyRevision(association.scope),
      },
      epoch: plan.batch.operations[0]?.authorizationEpoch ?? 0,
      operations: plan.batch.operations,
      beforeCommit: async () => Boolean(this.#agentAssociation(input)),
    } as const;
    let result = await this.#deps.working.settle(settlement);
    if (
      result.kind === 'rejected' &&
      result.reason === 'revision-publication-pending' &&
      this.#agentAssociation(input)
    ) {
      await this.#drainRevisionPublication({
        taskId: input.taskId,
        scope: association.document,
        systemRecovery: true,
      });
      if (!this.#agentAssociation(input)) return { kind: 'not-found' };
      // The worker receipt makes this exact retry duplicate-safe if the first
      // attempt committed but its response was lost at the process boundary.
      result = await this.#deps.working.settle(settlement);
    }
    if (!this.#agentAssociation(input)) return { kind: 'not-found' };
    if (result.kind !== 'committed' && result.kind !== 'duplicate')
      return result.kind === 'rejected'
        ? {
            kind: 'refused',
            reason: result.reason ?? 'working-operation-rejected',
          }
        : { kind: 'unavailable' };
    if (!result.revision || result.text === undefined)
      return { kind: 'unavailable' };
    this.#publishAgentPresence({
      task: association.task,
      scope: association.scope,
      agentId: input.agentId,
      sessionId: input.sessionId,
      provider: input.provider,
      startedAt: Date.parse(
        association.task.dispatchedAt ?? association.task.updatedAt,
      ),
    });
    await this.#notify(association.document, { type: 'document', ...result });
    return {
      kind: result.kind,
      revision: result.revision,
      text: result.text,
      sessionId: input.sessionId,
      runId,
    };
  }

  /**
   * Epic #4003: server-only read of the shared Task document for a Task
   * brief. No request principal: the callers hold their own authority (an
   * admitted dispatch, or a Session's immutable room execution binding).
   * Hosted mode and a closed runtime have no document to read.
   */
  async readTaskDocumentForBrief(taskId: string): Promise<
    | {
        readonly kind: 'available';
        readonly revision: string;
        readonly text: string;
      }
    | { readonly kind: 'unavailable'; readonly reason: string }
  > {
    if (this.#closed || this.#deps.hosted?.())
      return { kind: 'unavailable', reason: 'the Task room is not running' };
    const scope = this.#scope(taskId);
    if (!scope) return { kind: 'unavailable', reason: 'the Task has no room' };
    const document = { ...scope, documentId: documentIdFor(scope) };
    const result = await this.#deps.working.read({
      scope: document,
    });
    const current = this.#scope(taskId);
    if (
      !current ||
      !sameDocument(
        { ...current, documentId: documentIdFor(current) },
        document,
      )
    )
      return {
        kind: 'unavailable',
        reason: 'the Task changed during the read',
      };
    if (
      result.kind !== 'snapshot' ||
      typeof result.revision !== 'string' ||
      typeof result.text !== 'string'
    )
      return {
        kind: 'unavailable',
        reason: 'the Task document is unavailable',
      };
    return {
      kind: 'available',
      revision: result.revision,
      text: result.text,
    };
  }

  /**
   * `task_summary_update` (#4003): rewrite the Task summary for the calling
   * Session's Task. The caller names only its own Session (the verified
   * station-control caller), the text and the revision it read. The Task
   * comes from the Session's immutable room execution binding, and the
   * Session must still be the Task's lead or a recorded independent request
   * of this Task incarnation; the write re-checks that inside its
   * transaction. Nothing here reads or writes Task status or the document.
   */
  async updateTaskSummaryForSession(input: {
    readonly sessionId: string;
    readonly text: string;
    readonly baseRevision: number;
  }): Promise<TaskSummaryUpdateOutcome> {
    const access = await this.#sessionMemoryAccess(input.sessionId);
    if (access.kind !== 'granted') return access;
    return this.#updateSummary(access, input);
  }

  /** A person's summary edit from the Task workspace: room request authority. */
  async updateTaskSummaryForPerson(input: {
    readonly taskId: string;
    readonly request: Request;
    readonly text: string;
    readonly baseRevision: number;
  }): Promise<TaskSummaryUpdateOutcome> {
    const access = await this.#personMemoryAccess(input.taskId, input.request);
    if (access.kind !== 'granted') return access;
    return this.#updateSummary(access, input);
  }

  /** `task_record` (#4003): the same authority as the summary's. */
  async writeTaskRecordForSession(input: {
    readonly sessionId: string;
    readonly write: TaskRecordWrite;
  }): Promise<TaskRecordWriteOutcome> {
    const access = await this.#sessionMemoryAccess(input.sessionId);
    if (access.kind !== 'granted') return access;
    return this.#afterRecord(access, this.#writeRecord(access, input.write));
  }

  /** A person's record write (an answer, say) from the Task workspace. */
  async writeTaskRecordForPerson(input: {
    readonly taskId: string;
    readonly request: Request;
    readonly write: TaskRecordWrite;
  }): Promise<TaskRecordWriteOutcome> {
    const access = await this.#personMemoryAccess(input.taskId, input.request);
    if (access.kind !== 'granted') return access;
    return this.#afterRecord(access, this.#writeRecord(access, input.write));
  }

  /**
   * The open questions agents left on these Tasks that this person may answer.
   * The right to answer decides, so nobody is asked what they can't settle: a
   * run's own question goes to whom `mayAnswerRun` names, any other to a
   * person who may write the Task's records.
   */
  async openQuestionsFor(input: {
    readonly tasks: readonly TaskRecord[];
    readonly request: Request;
    readonly mayAnswerRun: (
      task: TaskRecord,
      mark: TaskRecordAutomationMark,
    ) => boolean;
  }): Promise<
    { task: TaskRecord; projectSlug?: string; record: TaskMemoryRecord }[]
  > {
    const memory = this.#deps.memory;
    if (!memory || this.#closed || this.#deps.hosted?.()) return [];
    const incarnation = (task: TaskRecord) => ({
      taskId: task.id,
      taskCreatedAt: task.createdAt,
    });
    const counts = memory.countOpenQuestions(input.tasks.map(incarnation));
    const asking = input.tasks.filter((task) =>
      taskAwaitsAnswer({
        status: task.status,
        openQuestionCount: counts.get(task.id),
      }),
    );
    const questions = await Promise.all(
      asking.map(async (task) => {
        const access = await this.#personMemoryAccess(task.id, input.request);
        if (
          access.kind !== 'granted' ||
          access.write.taskCreatedAt !== task.createdAt
        )
          return [];
        const projectSlug = this.#deps.projectForId(task.projectId)?.slug;
        return memory
          .listOpenQuestions(incarnation(task))
          .flatMap(({ record }) =>
            record.author.kind === 'session' &&
            (!record.automation || input.mayAnswerRun(task, record.automation))
              ? [{ task, record, ...(projectSlug ? { projectSlug } : {}) }]
              : [],
          );
      }),
    );
    return questions.flat();
  }

  /** The Task's memory for a person allowed to read its room. */
  async readTaskMemory(input: {
    readonly taskId: string;
    readonly request: Request;
    /** Also read up to this many summary revisions, newest first. */
    readonly summaryHistory?: number;
  }): Promise<
    | {
        readonly kind: 'available';
        readonly summary: TaskSummaryRevision | undefined;
        readonly records: TaskMemoryRecord[];
        readonly history?: { revisions: TaskSummaryRevision[]; total: number };
      }
    | { readonly kind: 'not-found' | 'unavailable' }
  > {
    const memory = this.#deps.memory;
    if (!memory) return { kind: 'unavailable' };
    const authorized = await this.#authorizedDocument(
      input.taskId,
      input.request,
    );
    const task = this.#deps.taskGraph.readTaskView(input.taskId);
    if (!authorized || !task) return { kind: 'not-found' };
    const incarnation = { taskId: task.id, taskCreatedAt: task.createdAt };
    try {
      return {
        kind: 'available',
        summary: memory.readSummary(incarnation),
        records: memory.listRecords(incarnation),
        ...(input.summaryHistory
          ? {
              history: memory.listSummaryRevisions({
                ...incarnation,
                limit: input.summaryHistory,
              }),
            }
          : {}),
      };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /**
   * #4003 layer 4 (Learning): a person's access to review a Task's lessons,
   * under the same request authority as their Task memory writes. The
   * learning routes derive the candidates and write the knowledge record;
   * `isCurrent` re-checks the Task incarnation and room before a write.
   */
  async personTaskLearningAccess(input: {
    readonly taskId: string;
    readonly request: Request;
  }): Promise<
    | {
        readonly kind: 'granted';
        readonly memory: TaskMemoryStore;
        readonly task: TaskRecord;
        readonly projectId: string;
        readonly principalId: string;
        readonly isCurrent: () => boolean;
      }
    | { readonly kind: 'not-found' | 'unavailable' }
  > {
    const access = await this.#personMemoryAccess(input.taskId, input.request);
    if (access.kind !== 'granted') return access;
    const task = this.#deps.taskGraph.readTaskView(input.taskId);
    const { author } = access.write;
    if (!task || author.kind !== 'person') return { kind: 'not-found' };
    return {
      kind: 'granted',
      memory: access.memory,
      task,
      projectId: access.write.projectId,
      principalId: author.principalId,
      isCurrent: access.write.beforeCommit,
    };
  }

  #updateSummary(
    access: TaskMemoryAccess,
    input: { readonly text: string; readonly baseRevision: number },
  ): TaskSummaryUpdateOutcome {
    let result: TaskSummaryUpdateResult;
    try {
      result = access.memory.updateSummary({
        ...access.write,
        text: input.text,
        baseRevision: input.baseRevision,
      });
    } catch {
      return { kind: 'unavailable' };
    }
    if (result.kind === 'stale') return access.staleOutcome;
    if (result.kind === 'updated')
      return {
        kind: 'updated',
        taskId: access.write.taskId,
        summary: result.summary,
        ...(result.unchanged ? { unchanged: true as const } : {}),
      };
    return result;
  }

  /**
   * Record before effect: the version has committed before the lead wake
   * runs, and nothing the wake does changes the write's outcome.
   */
  async #afterRecord(
    access: TaskMemoryAccess,
    outcome: TaskRecordWriteOutcome,
  ): Promise<TaskRecordWriteOutcome> {
    if (outcome.kind !== 'recorded' || !this.#deps.afterTaskRecord)
      return outcome;
    try {
      await this.#deps.afterTaskRecord({
        incarnation: {
          taskId: access.write.taskId,
          taskCreatedAt: access.write.taskCreatedAt,
        },
        record: outcome.record,
      });
    } catch {
      // The wake reports its own failures; the committed write stands.
    }
    return outcome;
  }

  #writeRecord(
    access: TaskMemoryAccess,
    write: TaskRecordWrite,
  ): TaskRecordWriteOutcome {
    let result: TaskRecordWriteResult;
    try {
      result = access.memory.writeRecord({ ...access.write, write });
    } catch {
      return { kind: 'unavailable' };
    }
    if (result.kind === 'stale') return access.staleOutcome;
    if (result.kind === 'recorded')
      return {
        kind: 'recorded',
        taskId: access.write.taskId,
        record: result.record,
      };
    return result;
  }

  #readExecutionBinding(sessionId: string) {
    try {
      return this.#deps.readExecutionBinding?.(sessionId);
    } catch {
      return 'unavailable' as const;
    }
  }

  /**
   * A Session's write access to Task memory: the Task its immutable room
   * execution binding names, while the Session is that Task's lead or a
   * recorded independent request of this incarnation. `beforeCommit`
   * repeats the check synchronously inside the write transaction: the
   * binding, the Task incarnation and its room scope are unchanged, and a
   * lead Session is still the Task's Session. An independent request is an
   * immutable journal record of this incarnation, so the incarnation check
   * covers it.
   */
  async #sessionMemoryAccess(sessionId: string) {
    const memory = this.#deps.memory;
    if (!memory) return { kind: 'unavailable' as const };
    const access = await this.#sessionTaskAccess(sessionId);
    return access.kind === 'granted' ? { ...access, memory } : access;
  }

  async #personMemoryAccess(taskId: string, request: Request) {
    const memory = this.#deps.memory;
    if (!memory) return { kind: 'unavailable' as const };
    const access = await this.#personTaskAccess(taskId, request);
    return access.kind === 'granted' ? { ...access, memory } : access;
  }

  personTaskReviewAccess(input: { taskId: string; request: Request }) {
    return this.#personTaskAccess(input.taskId, input.request);
  }

  /** Context placement uses the current lead or immutable independent request, without granting review rights. */
  sessionTaskContextAccess(sessionId: string) {
    return this.#sessionTaskAccess(sessionId);
  }

  async sessionTaskReviewAccess(sessionId: string) {
    const access = await this.#sessionTaskAccess(sessionId);
    if (access.kind !== 'granted') return access;
    const workspace = JSON.stringify(
      this.#deps.taskGraph.readTaskView(access.write.taskId)?.workspaceBinding,
    );
    const isLead = () => {
      const task = this.#deps.taskGraph.readTaskView(access.write.taskId);
      return Boolean(
        task?.sessionId &&
          this.#currentSessionMatches(task.sessionId, sessionId) &&
          JSON.stringify(task.workspaceBinding) === workspace,
      );
    };
    if (!isLead()) return { kind: 'no-task' as const };
    return {
      ...access,
      write: {
        ...access.write,
        beforeCommit: () => isLead() && access.write.beforeCommit(),
      },
    };
  }

  async readPlanForReview(taskId: string, request: Request) {
    const access = await this.#personTaskAccess(taskId, request);
    if (access.kind !== 'granted') return { kind: 'unavailable' as const };
    return this.#readReviewPlan(access);
  }

  async readPlanForSessionReview(taskId: string, sessionId: string) {
    const access = await this.sessionTaskReviewAccess(sessionId);
    if (access.kind !== 'granted' || access.write.taskId !== taskId)
      return { kind: 'unavailable' as const };
    return this.#readReviewPlan(access);
  }

  async readPlanOrdinalsForReview(
    taskId: string,
    request: Request,
    revision: string,
    revisions: readonly string[],
  ) {
    const access = await this.#personTaskAccess(taskId, request);
    return access.kind === 'granted'
      ? this.#readReviewPlanOrdinals(access, revision, revisions)
      : undefined;
  }

  async readPlanOrdinalsForSessionReview(
    taskId: string,
    sessionId: string,
    revision: string,
    revisions: readonly string[],
  ) {
    const access = await this.sessionTaskReviewAccess(sessionId);
    return access.kind === 'granted' && access.write.taskId === taskId
      ? this.#readReviewPlanOrdinals(access, revision, revisions)
      : undefined;
  }

  async #readReviewPlanOrdinals(
    access: TaskReviewAccess,
    revision: string,
    revisions: readonly string[],
  ) {
    const scope = this.#scope(access.write.taskId);
    if (!scope) return undefined;
    const result = await this.#deps.working.readRevisionOrdinals({
      scope: { ...scope, documentId: documentIdFor(scope) },
      revision,
      revisions,
    });
    return access.write.beforeCommit() && result.kind === 'available'
      ? result.revisionOrdinals
      : undefined;
  }

  async #readReviewPlan(access: TaskReviewAccess) {
    const result = await this.readTaskDocumentForBrief(access.write.taskId);
    const scope = this.#scope(access.write.taskId);
    if (!access.write.beforeCommit() || !scope || result.kind !== 'available')
      return { kind: 'unavailable' as const };
    return { ...result, documentId: documentIdFor(scope) };
  }

  async #sessionTaskAccess(
    sessionId: string,
  ): Promise<TaskReviewAccess | { readonly kind: 'no-task' | 'unavailable' }> {
    if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
    const binding = this.#readExecutionBinding(sessionId);
    if (binding === 'unavailable') return { kind: 'unavailable' };
    if (!binding) return { kind: 'no-task' };
    const association = await this.#lifecycleAssociation(
      binding.taskId,
      sessionId,
    );
    if (
      !association ||
      association.task.id !== binding.taskId ||
      association.scope.projectId !== binding.projectId
    )
      return { kind: 'no-task' };
    const { task, scope } = association;
    const lead = Boolean(
      task.sessionId && this.#currentSessionMatches(task.sessionId, sessionId),
    );
    return {
      kind: 'granted',
      staleOutcome: { kind: 'no-task' },
      write: {
        projectId: scope.projectId,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        author: { kind: 'session', sessionId },
        beforeCommit: () => {
          if (
            this.#closed ||
            !this.#currentSessionMatches(sessionId, sessionId)
          )
            return false;
          const nowBinding = this.#readExecutionBinding(sessionId);
          const now = this.#deps.taskGraph.readTaskView(task.id);
          const nowScope = this.#scope(task.id);
          return Boolean(
            nowBinding &&
              nowBinding !== 'unavailable' &&
              nowBinding.taskId === binding.taskId &&
              nowBinding.projectId === binding.projectId &&
              now &&
              now.createdAt === task.createdAt &&
              (!lead ||
                Boolean(
                  now.sessionId &&
                    this.#currentSessionMatches(now.sessionId, sessionId),
                )) &&
              nowScope &&
              sameScope(nowScope, scope),
          );
        },
      },
    };
  }

  /** A person's write access: the same request authority as document edits. */
  async #personTaskAccess(
    taskId: string,
    request: Request,
  ): Promise<
    TaskReviewAccess | { readonly kind: 'not-found' | 'unavailable' }
  > {
    const authorized = await this.#authorizedDocumentWithPrincipal(
      taskId,
      request,
      'edit-plan',
    );
    const task = this.#deps.taskGraph.readTaskView(taskId);
    const scope = this.#scope(taskId);
    if (!authorized || !task || !scope) return { kind: 'not-found' };
    return {
      kind: 'granted',
      staleOutcome: { kind: 'not-found' },
      write: {
        projectId: scope.projectId,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        author: {
          kind: 'person',
          principalId: authorized.principal.operatorId,
        },
        beforeCommit: () => {
          const now = this.#deps.taskGraph.readTaskView(task.id);
          const nowScope = this.#scope(task.id);
          return Boolean(
            !this.#closed &&
              this.#deps.requestAuthority.isCurrent?.(
                request,
                authorized.principal,
                taskId,
                'edit-plan',
              ) === true &&
              now &&
              now.createdAt === task.createdAt &&
              nowScope &&
              sameScope(nowScope, scope),
          );
        },
      },
    };
  }

  /** Only the canonical room record can become context for a later shared turn. */
  async publishSharedAnswer(
    turn: SharedTaskRoomTurn,
    markdown: string,
    current: () => boolean,
  ): Promise<SharedResultRef | undefined> {
    if (
      !markdown ||
      !fitsRoomAnswer(markdown) ||
      !isWellFormedUnicode(markdown)
    )
      return;
    const bound = structuredClone(turn);
    const record = await this.#sharedAnswer(bound, current, markdown);
    if (record?.body.kind !== 'human-message' || record.body.text !== markdown)
      return;
    const reference = {
      ...bound.thread,
      version: TASK_ROOM_SHARED_RESULT_VERSION,
      sessionId: bound.sessionId,
      turnId: bound.turnId,
      sequence: record.envelope.seq,
      proposalDigest: record.envelope.proposalDigest,
      contentDigest: createHash('sha256').update(markdown).digest('hex'),
    };
    return isSharedResultRef(reference) ? reference : undefined;
  }

  async readSharedAnswer(
    turn: SharedTaskRoomTurn,
    current: () => boolean,
  ): Promise<ProjectTaskRoomRecord | undefined> {
    return this.#sharedAnswer(structuredClone(turn), current);
  }

  async #sharedAnswer(
    turn: SharedTaskRoomTurn,
    current: () => boolean,
    markdown?: string,
  ): Promise<ProjectTaskRoomRecord | undefined> {
    const tokens: string[] = [];
    try {
      const { taskId, taskCreatedAt, projectId } = turn.thread;
      const scope = this.#scope(taskId);
      if (
        !scope ||
        scope.projectId !== turn.roomProjectId ||
        (scope.projectId !== projectId &&
          scope.projectId !== scope.projectSlug) ||
        !this.#history.findByProposal
      )
        return;
      // History deliberately collapses denied and missing lookups. A revoked
      // read must never look like permission to start a fresh publication.
      let revoked = false;
      const check = () => {
        if (this.#closed || this.#deps.hosted?.() || !current()) return false;
        const project = this.#deps.projectForId(projectId);
        const live = this.#scope(taskId);
        return (
          !!live &&
          sameScope(scope, live) &&
          project?.id === projectId &&
          project.slug === scope.projectSlug &&
          this.#deps.taskGraph.readTaskView(taskId)?.createdAt ===
            taskCreatedAt &&
          isDeepStrictEqual(
            this.#deps.readSharedTaskRoomTurn?.(turn.sessionId, turn.turnId),
            turn,
          )
        );
      };
      const authorized = () => {
        if (revoked) return false;
        try {
          if (check()) return true;
        } catch {
          // An unavailable standing check closes this operation too.
        }
        revoked = true;
        return false;
      };
      if (!authorized()) return;
      const { deviceId, proposalId, correlationId, causationId } =
        sharedRoomAnswerIdentity(turn);
      const grant = <K extends 'discover' | 'agent-publish' | 'history-read'>(
        capability: K,
      ) => {
        const issued = this.#issueAgent(
          scope,
          {
            kind: 'agent',
            agentId: turn.agentId,
            ownerOperatorId: turn.actorId,
            deviceId,
            authorizationReceiptId: `shared-room:${randomUUID()}`,
          },
          capability,
          taskCreatedAt,
          authorized,
        );
        tokens.push(issued.opaqueToken);
        return issued;
      };
      const lookup = () =>
        this.#history.findByProposal?.({
          grant: grant('history-read'),
          proposalId,
        });
      let record = await lookup();
      if (!authorized()) return;
      if (!record && markdown !== undefined) {
        const opened = await this.#history.open({ grant: grant('discover') });
        if (
          (opened.kind !== 'opened' && opened.kind !== 'existing') ||
          !authorized()
        )
          return;
        const result = await this.#history.append({
          grant: grant('agent-publish'),
          intent: {
            proposalId,
            correlationId,
            causationId,
            occurredAt: new Date().toISOString(),
            body: { kind: 'human-message', text: markdown },
          },
          admitNewWrite: async () => authorized(),
        });
        if (result.kind === 'denied' || !authorized()) return;
        // Recover an acknowledged commit or a lost worker response from the
        // sequenced proposal. The append receipt hashes a different object.
        record = await lookup();
        if (!authorized()) return;
        if (
          record &&
          (result.kind === 'committed' || result.kind === 'unavailable')
        ) {
          await this.#publishHistory({
            ...scope,
            documentId: documentIdFor(scope),
          });
          if (!authorized()) return;
        }
      }
      if (
        record &&
        sameScope(scope, record.scope) &&
        record.principal.kind === 'agent' &&
        record.principal.agentId === turn.agentId &&
        record.principal.ownerOperatorId === turn.actorId &&
        record.principal.deviceId === deviceId &&
        record.envelope.proposal.proposalId === proposalId &&
        record.correlationId === correlationId &&
        record.causationId === causationId &&
        record.body.kind === 'human-message'
      )
        return record;
    } catch {
      return undefined;
    } finally {
      for (const token of tokens) this.#issued.delete(token);
    }
  }

  /** Publish only completed answers read from the bound Session's canonical projection. */
  async publishAgentAnswers(taskId: string, sessionId: string): Promise<void> {
    const association = await this.#lifecycleAssociation(taskId, sessionId);
    if (!association || !this.#deps.readAgentAnswers) return;
    const principal: Extract<ProjectTaskRoomPrincipal, { kind: 'agent' }> = {
      kind: 'agent',
      agentId: association.agentId,
      ownerOperatorId: association.ownerOperatorId,
      deviceId: `agent-session:${sessionId}`,
      authorizationReceiptId: agentLifecycleReceiptId(
        taskId,
        sessionId,
        'completed',
      ),
    };
    const proposalFor = (turnId: string) =>
      `room-answer:${sessionId}:${turnId}`;
    const alreadyPublished = (turnId: string) =>
      this.#alreadyPublished(
        association.scope,
        principal,
        proposalFor(turnId),
        association.task.createdAt,
      );
    let answers: Awaited<
      ReturnType<NonNullable<ProjectTaskRoomRuntimeDeps['readAgentAnswers']>>
    >;
    try {
      answers = await this.#deps.readAgentAnswers({
        sessionId,
        alreadyPublished,
        ownerOperatorId: association.ownerOperatorId,
      });
    } catch (error) {
      const current = await this.#lifecycleAssociation(taskId, sessionId);
      if (
        current &&
        current.task.createdAt === association.task.createdAt &&
        sameScope(current.scope, association.scope)
      ) {
        this.#unpostedAnswers.add(sessionId);
        this.#publishAgentPresence({
          task: current.task,
          scope: current.scope,
          agentId: current.agentId,
          sessionId,
          startedAt: Date.parse(current.task.createdAt),
        });
      }
      throw error;
    }
    const current = await this.#lifecycleAssociation(taskId, sessionId);
    if (
      !current ||
      current.task.createdAt !== association.task.createdAt ||
      !sameScope(current.scope, association.scope) ||
      current.agentId !== association.agentId ||
      current.ownerOperatorId !== association.ownerOperatorId
    )
      return;
    let opened = false;
    let changed = false;
    let complete = true;
    try {
      for (const answer of answers) {
        if (await alreadyPublished(answer.turnId)) continue;
        const proposalId = proposalFor(answer.turnId);
        if (!opened) {
          const result = await this.#history.open({
            grant: this.#issueAgent(
              current.scope,
              principal,
              'discover',
              current.task.createdAt,
            ),
          });
          if (result.kind !== 'opened' && result.kind !== 'existing') {
            complete = false;
            return;
          }
          opened = true;
        }
        // The existing text body accepts agent-publish authority. Envelope correlation
        // retains exact Session/turn identity without a new history storage format.
        let text = answer.text;
        if (!fitsRoomAnswer(text)) {
          const notice =
            '\n\n_Answer shortened for the room. Open full run for the complete answer._';
          const points = Array.from(answer.text);
          let low = 0;
          let high = Math.min(
            points.length,
            PROJECT_TASK_ROOM_LIMITS.stringBytes - notice.length,
          );
          while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (fitsRoomAnswer(points.slice(0, middle).join('') + notice))
              low = middle;
            else high = middle - 1;
          }
          text = points.slice(0, low).join('') + notice;
        }
        const result = await this.#history.append({
          grant: this.#issueAgent(
            current.scope,
            principal,
            'agent-publish',
            current.task.createdAt,
          ),
          intent: {
            proposalId,
            occurredAt: answer.occurredAt,
            correlationId: `room-answer:${sessionId}`,
            causationId: answer.turnId,
            body: { kind: 'human-message', text },
          },
        });
        if (result.kind === 'committed' || result.kind === 'duplicate') {
          this.#rememberPublication(
            this.#publicationKey(current.scope, proposalId),
          );
          changed ||= result.kind === 'committed';
        } else if (
          result.kind === 'unavailable' &&
          (await alreadyPublished(answer.turnId))
        ) {
          // A lost worker reply can follow a commit. Notify the open room
          // on this pass without appending again or dispatching another turn.
          changed = true;
        } else complete = false;
      }
    } catch (error) {
      complete = false;
      throw error;
    } finally {
      if (complete) this.#unpostedAnswers.delete(sessionId);
      else {
        const final = await this.#lifecycleAssociation(taskId, sessionId);
        if (
          final &&
          final.task.createdAt === current.task.createdAt &&
          sameScope(final.scope, current.scope)
        ) {
          this.#unpostedAnswers.add(sessionId);
          this.#publishAgentPresence({
            task: final.task,
            scope: final.scope,
            agentId: final.agentId,
            sessionId,
            startedAt: Date.parse(final.task.createdAt),
          });
        }
      }
    }
    // An error refreshing a subscriber cannot undo a committed answer.
    if (changed)
      await this.#publishHistory({
        ...current.scope,
        documentId: documentIdFor(current.scope),
      });
  }

  /** Server-only ingress from canonical session.exited. */
  async publishAgentFinished(input: {
    taskId: string;
    sessionId: string;
    provider: string;
    outcome: 'completed' | 'failed' | 'cancelled';
    occurredAt?: string;
  }): Promise<void> {
    const association = await this.#lifecycleAssociation(
      input.taskId,
      input.sessionId,
    );
    if (!association) return;
    const { task } = association;
    const lifecycle: PendingAgentLifecycle = {
      taskId: task.id,
      sessionId: input.sessionId,
      provider: input.provider,
      outcome: input.outcome,
      dispatchId: `room-exit:${input.sessionId}`,
      occurredAt: input.occurredAt ?? new Date().toISOString(),
      authorizationReceiptId: agentLifecycleReceiptId(
        task.id,
        input.sessionId,
        input.outcome,
      ),
    };
    await this.#persistAgentLifecycle(lifecycle);
    await this.#publishAgentLifecycle(lifecycle);
  }

  async reconcileAgentLifecycles(taskIds: readonly string[]): Promise<void> {
    for (const taskId of taskIds) {
      const scope = this.#scope(taskId);
      if (!scope) continue;
      const document = { ...scope, documentId: documentIdFor(scope) };
      const pending = await this.#deps.working.readAgentLifecycles({
        scope: document,
      });
      for (const record of pending) {
        const lifecycle = parsePendingAgentLifecycle(record.value);
        if (!lifecycle || lifecycle.taskId !== taskId) continue;
        await this.#publishAgentLifecycle(lifecycle, true);
      }
      for (const request of (await this.#deps.readAgentRequests?.(taskId)) ??
        []) {
        const durable = await this.#deps.readAgentLifecycle?.({
          sessionId: request.sessionId,
        });
        if (!durable) continue;
        try {
          await this.publishAgentAnswers(taskId, request.sessionId);
        } catch (error) {
          if (!(error instanceof TaskRoomAnswerUnavailableError)) throw error;
          this.#deps.onAnswerUnavailable?.(error, taskId);
          continue;
        }
        const started: PendingAgentLifecycle = {
          taskId,
          sessionId: request.sessionId,
          provider: durable.provider,
          outcome: 'started',
          dispatchId: `room-request:${request.sessionId}`,
          occurredAt: durable.createdAt ?? request.createdAt,
          authorizationReceiptId: agentLifecycleReceiptId(
            taskId,
            request.sessionId,
            'started',
          ),
        };
        await this.#publishAgentLifecycle(started);
        if (durable.outcome) {
          await this.publishAgentFinished({
            taskId,
            sessionId: request.sessionId,
            provider: durable.provider,
            outcome: durable.outcome,
            occurredAt: durable.updatedAt,
          });
          // The session-level finish receipt may already describe an older turn.
          // Current canonical lifecycle still ends this turn's live presence.
          const terminal = await this.#lifecycleAssociation(
            taskId,
            request.sessionId,
          );
          if (terminal)
            this.#removeAgentPresence(
              terminal.scope,
              terminal.agentId,
              request.sessionId,
            );
        }
      }
      // Task association is the durable source of a started publication. It
      // closes the crash window before an outbox insert (or when that insert
      // was unavailable) without ever retrying provider dispatch.
      const task = this.#deps.taskGraph.readTaskView(taskId);
      const durableLifecycle =
        task?.agentId && task.sessionId
          ? await this.#deps.readAgentLifecycle?.({
              sessionId: task.sessionId,
            })
          : undefined;
      if (task?.agentId && task.sessionId)
        await this.#publishAgentLifecycle({
          taskId: task.id,
          sessionId: task.sessionId,
          ...(durableLifecycle?.provider
            ? { provider: durableLifecycle.provider }
            : {}),
          outcome: 'started',
          dispatchId: `task-association:${task.id}:${task.sessionId}`,
          occurredAt: task.dispatchedAt ?? task.createdAt,
          authorizationReceiptId: agentLifecycleReceiptId(
            task.id,
            task.sessionId,
            'started',
          ),
        });
      if (task?.agentId && task.sessionId && durableLifecycle?.outcome) {
        const lifecycle: PendingAgentLifecycle = {
          taskId: task.id,
          sessionId: task.sessionId,
          provider: durableLifecycle.provider,
          outcome: durableLifecycle.outcome,
          dispatchId: `room-recovery:${task.sessionId}`,
          occurredAt: task.updatedAt,
          authorizationReceiptId: agentLifecycleReceiptId(
            task.id,
            task.sessionId,
            durableLifecycle.outcome,
          ),
        };
        await this.#persistAgentLifecycle(lifecycle);
        await this.#publishAgentLifecycle({
          ...lifecycle,
        });
      }
    }
  }

  /** Replays only an already-committed document publication; never an edit. */
  async reconcileRevisionPublications(
    taskIds: readonly string[],
  ): Promise<void> {
    if (this.#closed || this.#deps.hosted?.()) return;
    for (const taskId of taskIds) {
      const scope = this.#scope(taskId);
      if (!scope) continue;
      await this.#drainRevisionPublication({
        taskId,
        scope: { ...scope, documentId: documentIdFor(scope) },
        systemRecovery: true,
      });
    }
  }

  async discover(input: {
    taskId: string;
    request: Request;
  }): Promise<ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomOpenOutcome>> {
    const grant = await this.#issue(input.taskId, input.request, 'discover');
    if (!grant) return { kind: 'not-found' };
    const opened = this.#mapOpen(await this.#history.open({ grant }));
    if (opened.kind !== 'opened' && opened.kind !== 'existing') return opened;
    const scope = this.#scope(input.taskId);
    if (scope)
      await this.#drainRevisionPublication({
        taskId: input.taskId,
        request: input.request,
        scope: { ...scope, documentId: documentIdFor(scope) },
        historyOpened: true,
      });
    const viewer = await this.#principal(
      input.request,
      input.taskId,
      'discover',
    );
    const writer = await this.#principal(
      input.request,
      input.taskId,
      'message-write',
    );
    const current = await this.#principal(
      input.request,
      input.taskId,
      'discover',
    );
    if (!viewer || !current || !samePrincipal(viewer, current))
      return { kind: 'not-found' };
    return {
      ...opened,
      revisionLinksAvailable: this.#deps.revisionEvidence?.available() === true,
      roomCapabilities: {
        messageWrite: !!writer && samePrincipal(viewer, writer),
        // The account-bound allowlist does not admit the batch settlement leaf.
        documentWrite: !viewer.member,
      },
    } as typeof opened & {
      readonly revisionLinksAvailable: boolean;
      readonly roomCapabilities: {
        messageWrite: boolean;
        documentWrite: boolean;
      };
    };
  }

  /**
   * Resolve the exact current room identity for transfer coordination without
   * opening the room or touching its history, publication, or live state.
   */
  async inspectTransferRoom(input: {
    taskId: string;
    request: Request;
  }): Promise<ProjectTaskRoomInspectionOutcome> {
    if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
    const initialScope = this.#scope(input.taskId);
    if (!initialScope) return { kind: 'not-found' };
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'home-transfer',
    );
    if (!grant) {
      if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
      return this.#scope(input.taskId)
        ? { kind: 'denied' }
        : { kind: 'not-found' };
    }
    try {
      const resolved = await this.#resolveGrant(grant, 'home-transfer');
      if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
      const currentScope = this.#scope(input.taskId);
      if (!currentScope || !sameScope(currentScope, initialScope))
        return { kind: 'not-found' };
      if (resolved.kind !== 'granted') {
        return this.#scope(input.taskId)
          ? { kind: resolved.kind === 'unavailable' ? 'unavailable' : 'denied' }
          : { kind: 'not-found' };
      }
      if (!sameScope(currentScope, resolved.receipt.scope))
        return { kind: 'not-found' };
      return {
        kind: 'available',
        taskId: resolved.receipt.scope.taskId,
        channelId: projectTaskRoomChannelId(resolved.receipt.scope),
      };
    } catch {
      return { kind: 'unavailable' };
    } finally {
      this.#issued.delete(grant.opaqueToken);
    }
  }

  /** A paired device still needs a live, operation-specific local operator approval. */
  async transferRoomReplica(
    input: ReplicaIntent & {
      taskId: string;
      channelId: string;
      request: Request;
      replica: ReplicaAction;
      controllerDeviceId: string;
      environmentId: string;
      current: () => boolean;
    },
  ): Promise<ReplicaOutcome> {
    if (!validReplicaAction(input.replica)) return { kind: 'denied' };
    const replica = structuredClone(input.replica);
    const scope = this.#scope(input.taskId);
    if (!scope || projectTaskRoomChannelId(scope) !== input.channelId)
      return { kind: 'conflict' };
    const current = () => {
      const now = this.#scope(input.taskId);
      return (
        !this.#closed &&
        !this.#deps.hosted?.() &&
        !!now &&
        sameScope(scope, now) &&
        input.current()
      );
    };
    if (!current()) return { kind: 'denied' };
    const transfer = this.#history.transferReplica?.bind(this.#history);
    const { taskGraph, authorOf } = this.#deps;
    if (!transfer || !taskGraph.by || !authorOf) return { kind: 'unavailable' };
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'home-transfer',
    );
    if (!grant) return { kind: 'denied' };
    try {
      const outcome = await taskGraph.by(authorOf(input.request)).transferRoom(
        {
          taskId: input.taskId,
          current,
          action: replica.action,
          operation: hash(
            'sha256',
            JSON.stringify([
              input.environmentId,
              input.controllerDeviceId,
              input.channelId,
              input.operationId,
              input.sourceHomeRef,
              input.targetHomeRef,
            ]),
          ),
        },
        (identity) =>
          transfer({
            ...identity,
            ...(this.#deps.attachments
              ? {
                  readLocalFile: (id: string) =>
                    this.#deps.attachments!.read(
                      { ...scope, taskCreatedAt: identity.taskCreatedAt },
                      id,
                    ),
                }
              : {}),
            grant,
            current,
            replica,
            operationId: input.operationId,
            sourceHomeRef: input.sourceHomeRef,
            targetHomeRef: input.targetHomeRef,
          }),
      );
      if (outcome.kind !== 'unavailable') return outcome;
      // The other Station only learns "unavailable"; this one keeps why.
      logger.warn('A Task could not be moved and stays where it is', {
        taskId: input.taskId,
        task: this.#deps.taskGraph.readTaskView(input.taskId)?.title,
        step: replica.action,
        reason:
          'reason' in outcome
            ? 'Station was too busy to confirm the permission in time'
            : 'the room could not be read or written',
      });
      return { kind: 'unavailable' };
    } finally {
      this.#issued.delete(grant.opaqueToken);
    }
  }

  /** Observe an existing source seal without opening or mutating either room. */
  async readTransferSourceSeal(input: {
    taskId: string;
    request: Request;
    channelId: string;
    operationId: string;
    sourceHomeRef: string;
    targetHomeRef: string;
  }): Promise<ProjectTaskRoomSourceSealObservationOutcome> {
    if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
    const initialScope = this.#scope(input.taskId);
    if (!initialScope) return { kind: 'not-found' };
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'history-read',
    );
    if (!grant) {
      if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
      return this.#scope(input.taskId)
        ? { kind: 'denied' }
        : { kind: 'not-found' };
    }
    try {
      const admission = await this.#resolveGrant(grant, 'history-read');
      if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
      if (admission.kind !== 'granted')
        return {
          kind:
            admission.kind === 'unavailable'
              ? 'unavailable'
              : admission.kind === 'not-found'
                ? 'not-found'
                : 'denied',
        };
      const admittedScope = this.#scope(input.taskId);
      if (!admittedScope) return { kind: 'not-found' };
      if (
        !sameScope(admission.receipt.scope, initialScope) ||
        !sameScope(admittedScope, initialScope) ||
        projectTaskRoomChannelId(admittedScope) !== input.channelId
      )
        return { kind: 'conflict' };
      if (!this.#history.readSourceSeal) return { kind: 'unavailable' };
      const observed = await this.#history.readSourceSeal({ grant });
      if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
      const currentScope = this.#scope(input.taskId);
      if (!currentScope) return { kind: 'not-found' };
      if (
        !sameScope(currentScope, initialScope) ||
        projectTaskRoomChannelId(currentScope) !== input.channelId
      )
        return { kind: 'conflict' };
      const delivery = await this.#resolveGrant(grant, 'history-read');
      if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
      const finalScope = this.#scope(input.taskId);
      if (!finalScope) return { kind: 'not-found' };
      if (delivery.kind !== 'granted')
        return {
          kind:
            delivery.kind === 'unavailable'
              ? 'unavailable'
              : delivery.kind === 'not-found'
                ? 'not-found'
                : 'denied',
        };
      if (
        !sameScope(finalScope, currentScope) ||
        !sameScope(delivery.receipt.scope, finalScope) ||
        projectTaskRoomChannelId(finalScope) !== input.channelId
      )
        return { kind: 'conflict' };
      if (observed.kind !== 'sealed') return observed;
      if (
        observed.seal.operationId !== input.operationId ||
        observed.seal.sourceHomeRef !== input.sourceHomeRef ||
        observed.seal.targetHomeRef !== input.targetHomeRef ||
        observed.seal.checkpoint.channelId !== input.channelId
      )
        return { kind: 'conflict' };
      return observed;
    } catch {
      return { kind: 'unavailable' };
    } finally {
      this.#issued.delete(grant.opaqueToken);
    }
  }

  async history(input: {
    taskId: string;
    request: Request;
    cursor?: Parameters<ProjectTaskRoomAuthority['read']>[0]['cursor'];
    limit?: number;
    /** Route-only browser projection; internal callers retain durable records. */
    project?: boolean;
  }): Promise<ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomReadOutcome>> {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'history-read',
    );
    if (!grant) return { kind: 'not-found' };
    const read = (
      cursor: typeof input.cursor,
      limit: number | undefined,
    ): Promise<ProjectTaskRoomReadOutcome> =>
      this.#history.read({
        grant,
        ...(cursor ? { cursor } : {}),
        ...(limit === undefined ? {} : { limit }),
      });
    let result = input.project
      ? await this.#readShownHistory(read, input.cursor, input.limit)
      : await read(input.cursor, input.limit);
    if (result.kind === 'denied' || result.kind === 'not-found')
      return { kind: 'not-found' };
    const reader = this.#issued.get(grant.opaqueToken)?.principal;
    if (reader?.kind !== 'granted') return { kind: 'not-found' };
    if (reader.member && result.kind === 'available') {
      // Whichever way a member asks, they read what the shared page shows.
      // Shared answers come only through the exact result route.
      result = { ...result, records: whatMembersRead(result.records) };
    }
    if (input.project && reader.member) {
      const names = await this.#visibleNames(result);
      if ((await this.#resolveGrant(grant, 'history-read')).kind !== 'granted')
        return { kind: 'not-found' };
      return projectHistory(
        result,
        // Whoever isn't in the Project, or has left it, stays unnamed.
        (id, principal) => names.get(id) ?? participantLabel(principal),
        () => undefined,
        () => undefined,
      ) as ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomReadOutcome>;
    }
    if (input.project) {
      await this.#hydrateHistoryLabels(result);
      if ((await this.#resolveGrant(grant, 'history-read')).kind !== 'granted')
        return { kind: 'not-found' };
    }
    return input.project
      ? (projectHistory(
          result,
          (id: string) => this.#displayNames.get(id),
          (id: string) => this.#agentNames.get(id),
          (id: string) => this.#sessionRuns.get(id),
        ) as ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomReadOutcome>)
      : result;
  }

  /**
   * A page of what a browser shows. People coming and going are records too,
   * and never shown, so a page read as stored can come back empty with more
   * behind it. This reads on until the page is at least half full.
   */
  async #readShownHistory(
    read: (
      cursor: Parameters<ProjectTaskRoomAuthority['read']>[0]['cursor'],
      limit: number | undefined,
    ) => Promise<ProjectTaskRoomReadOutcome>,
    cursor: Parameters<ProjectTaskRoomAuthority['read']>[0]['cursor'],
    limit = 50,
  ): Promise<ProjectTaskRoomReadOutcome> {
    const records: ProjectTaskRoomRecord[] = [];
    let next = cursor;
    for (let reads = 1; ; reads += 1) {
      const page = await read(next, limit - records.length);
      if (page.kind !== 'available') return page;
      const shown = page.records.filter((record) => !humanPresence(record));
      records.push(...shown);
      if (
        !page.hasMore ||
        !page.nextCursor ||
        // Nothing was skipped, so the page is as full as its size allows.
        shown.length === page.records.length ||
        records.length * 2 >= limit ||
        reads >= MAX_SHOWN_HISTORY_READS
      )
        return { ...page, records };
      next = page.nextCursor;
    }
  }

  async writtenMessages(input: {
    taskId: string;
    request: Request;
    projectId: string;
    taskCreatedAt: string;
  }): Promise<
    | {
        firstSeq: number;
        throughSeq: number;
        messages: readonly TaskRoomWrittenMessage[];
      }
    | undefined
  > {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'history-read',
      undefined,
      input.taskCreatedAt,
    );
    const reader = grant && this.#issued.get(grant.opaqueToken)?.principal;
    if (!grant || reader?.kind !== 'granted' || reader.member) return undefined;
    let page = await this.#history.readLatest?.({
      grant,
      limit: 50,
    });
    if (page?.kind !== 'available') return undefined;
    const end = page.checkpoint.throughSeq;
    const records = [...page.records];
    // A page can stop at its byte limit before it reaches the one after it.
    while ((records.at(-1)?.envelope.seq ?? end) < end) {
      if (!page.nextCursor) return undefined;
      page = await this.#history.read({
        grant,
        cursor: page.nextCursor,
        limit: end - records.at(-1)!.envelope.seq,
      });
      if (page.kind !== 'available' || !page.records.length) return undefined;
      records.push(...page.records);
    }
    if (
      records.some(
        (r) =>
          r.scope.taskId !== input.taskId ||
          r.scope.projectId !== input.projectId,
      )
    )
      return;
    await this.#hydrateHistoryLabels({ ...page, records });
    if ((await this.#resolveGrant(grant, 'history-read')).kind !== 'granted')
      return;
    return {
      firstSeq: records[0]?.envelope.seq ?? end + 1,
      throughSeq: end,
      messages: records.flatMap((record) => this.#writtenMessage(record)),
    };
  }

  #writtenMessage({
    principal,
    body,
    envelope,
    correlationId,
  }: ProjectTaskRoomRecord): TaskRoomWrittenMessage[] {
    if (
      body.kind !== 'human-message' ||
      ['room-status', 'room-system'].includes(correlationId ?? '')
    )
      return [];
    const agent = principal.kind === 'agent';
    const sessionId = correlationId?.startsWith('room-thread:')
      ? correlationId.slice('room-thread:'.length)
      : agent
        ? agentSessionId(principal)
        : undefined;
    return [
      {
        id: envelope.proposal.proposalId,
        seq: envelope.seq,
        agent,
        name: agent
          ? (this.#agentNames.get(principal.agentId) ?? principal.agentId)
          : (this.#displayNames.get(
              principal.kind === 'member'
                ? principal.principalId
                : principal.operatorId,
            ) ?? 'Teammate'),
        at: envelope.committedAt,
        text: body.text,
        ...(body.attachments?.length
          ? { files: body.attachments.map((file) => file.name) }
          : {}),
        ...(sessionId ? { sessionId } : {}),
      },
    ];
  }

  async sharedHistory(input: {
    taskId: string;
    request: Request;
    current: () => Promise<boolean>;
    cursor?: Parameters<ProjectTaskRoomAuthority['read']>[0]['cursor'];
  }) {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'history-read',
      input.current,
    );
    if (!grant) return { kind: 'not-found' } as const;
    // The worker revalidates this request's grant on every page. Never
    // identify the reader from a display name, request field, or device alone.
    const reader = this.#issued.get(grant.opaqueToken)?.principal;
    if (reader?.kind !== 'granted') return { kind: 'not-found' } as const;
    const project = (page: ProjectTaskRoomReadOutcome) =>
      projectHistory(
        page,
        () => undefined,
        () => undefined,
        () => undefined,
        { memberId: reader.member ? reader.operatorId : undefined },
      ) as ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomReadOutcome>;
    const records: ProjectTaskRoomRecord[] = [];
    let cursor = input.cursor;
    for (;;) {
      const page = await this.#history.read({
        grant,
        ...(cursor ? { cursor } : {}),
      });
      if (!(await input.current())) return { kind: 'not-found' } as const;
      if (page.kind === 'denied') return { kind: 'not-found' } as const;
      if (page.kind !== 'available') return project(page);
      const human = whatMembersRead(page.records);
      // Keep the next physical page intact if its human records do not fit.
      // Private-only pages may advance the cursor without becoming empty chat pages.
      if (records.length && records.length + human.length > 100)
        return project({ ...page, records, hasMore: true, nextCursor: cursor });
      records.push(...human);
      if (!page.hasMore) {
        const { nextCursor: _next, ...complete } = page;
        return project({ ...complete, records, hasMore: false });
      }
      if (!page.nextCursor) return { kind: 'unavailable' } as const;
      cursor = page.nextCursor;
    }
  }

  async sharedDocument(input: {
    taskId: string;
    request: Request;
    current: () => Promise<boolean>;
  }) {
    const value = await this.document({
      taskId: input.taskId,
      request: input.request,
      currentSharedRead: input.current,
    });
    return (await input.current()) ? value : ({ kind: 'not-found' } as const);
  }
  async storeAttachments(input: {
    taskId: string;
    taskCreatedAt: string;
    request: Request;
    attachments: ChatAttachmentInput[];
  }) {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'message-write',
      undefined,
      input.taskCreatedAt,
    );
    if (!grant || !this.#deps.attachments) return undefined;
    return this.#deps.attachments.store(async () => {
      const admission = await this.#resolveGrant(grant, 'message-write');
      if (admission.kind === 'granted')
        return {
          ...admission.receipt.scope,
          taskCreatedAt: input.taskCreatedAt,
        };
    }, input.attachments);
  }
  async resolveAttachments(input: {
    taskId: string;
    taskCreatedAt: string;
    request: Request;
    attachments: TaskRoomAttachment[];
  }): Promise<ChatAttachmentInput[] | undefined> {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'message-write',
      undefined,
      input.taskCreatedAt,
    );
    if (!grant || !this.#deps.attachments) return undefined;
    const admission = await this.#resolveGrant(grant, 'message-write');
    if (admission.kind !== 'granted') return undefined;
    const scope = {
      ...admission.receipt.scope,
      taskCreatedAt: input.taskCreatedAt,
    };
    if (!isTaskRoomAttachments(input.attachments))
      throw new Error('Invalid Task attachments.');
    const files: ChatAttachmentInput[] = [];
    for (const descriptor of input.attachments) {
      const { id, ...metadata } = descriptor;
      const stored =
        this.#deps.attachments.read(scope, id) ??
        (await this.#history.readReplicaAttachment?.({
          grant,
          taskCreatedAt: input.taskCreatedAt,
          id,
        }));
      if (
        !stored ||
        stored.attachment.id !== id ||
        stored.attachment.name !== metadata.name ||
        stored.attachment.kind !== metadata.kind ||
        stored.attachment.mimeType !== metadata.mimeType ||
        stored.attachment.size !== metadata.size
      )
        throw new Error(
          `${metadata.name} is unavailable. Choose the file again.`,
        );
      files.push({ ...metadata, dataUrl: stored.dataUrl });
    }
    return (await this.#resolveGrant(grant, 'message-write')).kind === 'granted'
      ? files
      : undefined;
  }
  async readAttachment(input: {
    taskId: string;
    taskCreatedAt: string;
    request: Request;
    id: string;
  }) {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'history-read',
      undefined,
      input.taskCreatedAt,
    );
    if (!grant || !this.#deps.attachments) return undefined;
    const admission = await this.#resolveGrant(grant, 'history-read');
    if (admission.kind !== 'granted') return undefined;
    return (
      this.#deps.attachments.read(
        { ...admission.receipt.scope, taskCreatedAt: input.taskCreatedAt },
        input.id,
      ) ??
      this.#history.readReplicaAttachment?.({
        grant,
        taskCreatedAt: input.taskCreatedAt,
        id: input.id,
      })
    );
  }
  // Only committed changes to public projections reach this channel. Each
  // stream independently revalidates its exact publication before delivery.
  watchSharedTask(taskId: string, notify: SharedTaskListener) {
    if (this.#closed) {
      notify('closed');
      return () => {};
    }
    const listeners =
      this.#sharedTaskListeners.get(taskId) ?? new Set<SharedTaskListener>();
    this.#sharedTaskListeners.set(taskId, listeners);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) this.#sharedTaskListeners.delete(taskId);
    };
  }

  async message(input: {
    taskId: string;
    request: Request;
    proposalId: string;
    text: string;
    attachments?: TaskRoomAttachment[];
    occurredAt?: string;
    expectedTaskCreatedAt?: string;
    expectedMember?: { principalId: string; shareId: string };
    correlationId?: string;
    causationId?: string;
  }): Promise<ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomAppendOutcome>> {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'message-write',
      undefined,
      input.expectedTaskCreatedAt,
      input.expectedMember,
    );
    if (!grant) return { kind: 'not-found' };
    const result = await this.#history.append({
      grant,
      ...(input.attachments?.length
        ? {
            admitNewWrite: async () =>
              Boolean(
                input.expectedTaskCreatedAt &&
                  (await this.resolveAttachments({
                    taskId: input.taskId,
                    taskCreatedAt: input.expectedTaskCreatedAt,
                    request: input.request,
                    attachments: input.attachments!,
                  })),
              ),
          }
        : {}),
      intent: {
        proposalId: input.proposalId,
        occurredAt: input.occurredAt ?? new Date().toISOString(),
        ...(input.correlationId ? { correlationId: input.correlationId } : {}),
        ...(input.causationId ? { causationId: input.causationId } : {}),
        body: {
          kind: 'human-message',
          text: input.text,
          ...(input.attachments?.length
            ? { attachments: input.attachments }
            : {}),
        },
      },
    });
    if (result.kind === 'committed' && !input.correlationId) {
      for (const notify of this.#sharedTaskListeners.get(input.taskId) ?? [])
        notify('history');
    }
    if (result.kind === 'committed' || result.kind === 'duplicate') {
      const scope = this.#scope(input.taskId);
      if (scope)
        await this.#publishHistory({
          projectId: scope.projectId,
          taskId: scope.taskId,
          documentId: documentIdFor(scope),
        });
    }
    return result.kind === 'denied' ? { kind: 'not-found' } : result;
  }

  async outputFeedback(input: {
    taskId: string;
    request: Request;
    proposalId: string;
    occurredAt: string;
    feedback: ProjectTaskRoomOutputFeedback;
  }): Promise<ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomAppendOutcome>> {
    const grant = await this.#issue(
      input.taskId,
      input.request,
      'message-write',
      undefined,
      input.feedback.target.taskCreatedAt,
    );
    if (!grant) return { kind: 'not-found' };
    const result = await this.#history.append({
      grant,
      intent: {
        proposalId: input.proposalId,
        occurredAt: input.occurredAt,
        body: input.feedback,
      },
    });
    if (result.kind === 'committed' || result.kind === 'duplicate') {
      const delivery = await this.#resolveGrant(grant, 'message-write');
      if (delivery.kind !== 'granted') return { kind: 'not-found' };
      const scope = this.#scope(input.taskId);
      if (scope)
        await this.#publishHistory({
          projectId: scope.projectId,
          taskId: scope.taskId,
          documentId: documentIdFor(scope),
        });
    }
    const current = await this.#resolveGrant(grant, 'message-write');
    if (current.kind !== 'granted') return { kind: 'not-found' };
    return result.kind === 'denied' ? { kind: 'not-found' } : result;
  }

  /** Browser-safe text projection: no atom graph or write authority leaves this seam. */
  async document(input: {
    taskId: string;
    request: Request;
    after?: string;
    /** Shared projections recheck their separate Project/share admission at the effect seam. */
    currentSharedRead?: () => Promise<boolean>;
  }) {
    const scope = await this.#authorizedDocument(input.taskId, input.request);
    const principal = scope
      ? await this.#principal(input.request, input.taskId, 'history-read')
      : undefined;
    if (
      !scope ||
      !principal ||
      (input.currentSharedRead && !(await input.currentSharedRead()))
    )
      return { kind: 'not-found' } as const;
    const result = await this.#deps.working.read({
      scope,
      ...(input.after ? { after: input.after } : {}),
    });
    // SQLite reads cross a worker boundary. Revalidate the exact Project/Task
    // scope and the original paired-device/operator principal before this
    // browser-safe projection becomes observable.
    const currentScope = await this.#authorizedDocument(
      input.taskId,
      input.request,
    );
    const currentPrincipal = await this.#principal(
      input.request,
      input.taskId,
      'history-read',
    );
    if (
      !currentScope ||
      !currentPrincipal ||
      !sameDocument(currentScope, scope) ||
      !samePrincipal(currentPrincipal, principal) ||
      (input.currentSharedRead && !(await input.currentSharedRead()))
    )
      return { kind: 'not-found' } as const;
    return result.kind === 'unavailable'
      ? ({ kind: 'unavailable' } as const)
      : result;
  }

  /** Settles only an exact, server-issued private edit plan. */
  async submitBatch(input: {
    taskId: string;
    request: Request;
    intentId: string;
    intentDigest: string;
    /**
     * Server-internal diagnostic observer. It runs only after a durable working
     * settlement has been reauthorized and immediately before that settlement
     * is projected to subscribers. It must never be used as room authority.
     */
    onDurableSettlementForDiagnostic?: () => void;
  }) {
    const scope = await this.#authorizedDocument(
      input.taskId,
      input.request,
      'edit-plan',
    );
    const principal = scope
      ? await this.#principal(input.request, input.taskId, 'edit-plan')
      : undefined;
    if (!scope || !principal) return { kind: 'not-found' } as const;
    const plan = this.#plans.get(input.intentId);
    if (!plan) {
      const receipt = await this.#deps.working.receipt({
        scope,
        intentId: input.intentId,
        intentDigest: input.intentDigest,
      });
      // A durable duplicate can cross the worker boundary just like a fresh
      // settlement.  Reauthorize before its text reaches either the caller or
      // a room subscriber.
      if (
        !(await this.#sameAuthorizedDocument(
          input.taskId,
          input.request,
          scope,
          principal,
          'edit-plan',
        ))
      )
        return { kind: 'not-found' } as const;
      if (receipt.kind === 'duplicate') {
        input.onDurableSettlementForDiagnostic?.();
        await this.#notify(scope, { type: 'document', ...receipt });
        let revisionEvidence = await this.#drainRevisionPublication({
          taskId: input.taskId,
          request: input.request,
          scope,
          expectedIntentId: projectTaskRoomRevisionPublicationId(
            input.intentId,
          ),
        });
        if (revisionEvidence.kind !== 'linked' && receipt.revision) {
          const grant = await this.#issue(
            input.taskId,
            input.request,
            'history-read',
          );
          const record = grant
            ? await this.#history.findByProposal?.({
                grant,
                proposalId: projectTaskRoomRevisionPublicationId(
                  input.intentId,
                ),
              })
            : undefined;
          if (
            record?.body.kind === 'outcome-link' &&
            record.body.link.kind === 'revision' &&
            this.#deps.revisionEvidence?.matchesCommittedRevision?.({
              scope,
              workingRevision: receipt.revision,
              evidenceRevision: record.body.link.stableId,
            })
          )
            revisionEvidence = {
              kind: 'linked',
              revisionId: record.body.link.stableId,
            };
        }
        if (
          !(await this.#sameAuthorizedDocument(
            input.taskId,
            input.request,
            scope,
            principal,
            'edit-plan',
          ))
        )
          return { kind: 'not-found' } as const;
        return { ...receipt, revisionEvidence };
      }
      return receipt.kind === 'conflict'
        ? ({ kind: 'rejected', reason: 'idempotency-conflict' } as const)
        : ({ kind: 'rejected' } as const);
    }
    if (
      plan.issuedAt + 5 * 60_000 < Date.now() ||
      plan.batch.digest !== input.intentDigest ||
      !sameDocument(plan.scope, scope) ||
      !samePrincipal(plan.principal, principal)
    )
      return { kind: 'rejected' as const };
    // The grant is checked immediately before the private atomic commit; a
    // revocation during planning therefore cannot settle a previously-issued plan.
    const current = await this.#principal(
      input.request,
      input.taskId,
      'edit-plan',
    );
    if (!current || !samePrincipal(current, plan.principal))
      return { kind: 'not-found' as const };
    const settlement = {
      scope,
      intentId: input.intentId,
      intentDigest: input.intentDigest,
      coalesceRevisionPublication: true,
      ...(plan.onlyIfEmpty ? { onlyIfEmpty: true } : {}),
      ...this.#recorded(input.taskId, () =>
        this.#deps.authorOf?.(input.request),
      ),
      actorId: actorIdFor(plan.principal),
      actorLabel: plan.principal.operatorId,
      publicationPrincipal: {
        operatorId: plan.principal.operatorId,
        deviceId: plan.principal.deviceId,
        policyRevision: plan.principal.policyRevision,
      },
      epoch: plan.batch.operations[0]?.authorizationEpoch ?? 0,
      operations: plan.batch.operations,
      beforeCommit: async () =>
        this.#sameAuthorizedDocument(
          input.taskId,
          input.request,
          scope,
          plan.principal,
          'edit-plan',
        ),
    } as const;
    let result = await this.#deps.working.settle(settlement);
    if (
      result.kind === 'rejected' &&
      result.reason === 'revision-publication-pending'
    ) {
      if (
        !(await this.#sameAuthorizedDocument(
          input.taskId,
          input.request,
          scope,
          plan.principal,
          'edit-plan',
        ))
      )
        return { kind: 'not-found' } as const;
      await this.#drainRevisionPublication({
        taskId: input.taskId,
        request: input.request,
        scope,
      });
      if (
        !(await this.#sameAuthorizedDocument(
          input.taskId,
          input.request,
          scope,
          plan.principal,
          'edit-plan',
        ))
      )
        return { kind: 'not-found' } as const;
      result = await this.#deps.working.settle(settlement);
    }
    // Do not accept or publish a result that crossed an asynchronous worker
    // boundary after its initiating paired-device grant was revoked.
    if (
      !(await this.#sameAuthorizedDocument(
        input.taskId,
        input.request,
        scope,
        plan.principal,
        'edit-plan',
      ))
    )
      return { kind: 'not-found' } as const;
    if (result.kind === 'committed' || result.kind === 'duplicate') {
      input.onDurableSettlementForDiagnostic?.();
      await this.#notify(scope, { type: 'document', ...result });
      if (result.kind === 'committed')
        this.#deps.afterRevisionPublicationStep?.('document-commit');
      const discover = await this.#issue(
        input.taskId,
        input.request,
        'discover',
      );
      if (discover) await this.#history.open({ grant: discover });
      await new Promise<void>((resolve) => setImmediate(resolve));
      return { ...result, revisionEvidence: { kind: 'unavailable' as const } };
    }
    if (result.kind === 'conflict')
      return { kind: 'rejected', reason: 'idempotency-conflict' } as const;
    return result.kind === 'unavailable'
      ? ({ kind: 'unavailable' } as const)
      : result;
  }

  /** Freeze only the exact revision requested by a consumer, before it links. */
  async freezeDocumentRevision(input: {
    taskId: string;
    documentId: string;
    workingRevision: string;
    beforeCommit: () => boolean;
  }): Promise<boolean> {
    const scope = this.#scope(input.taskId);
    if (
      !scope ||
      this.#closed ||
      this.#deps.hosted?.() ||
      !input.beforeCommit() ||
      documentIdFor(scope) !== input.documentId
    )
      return false;
    // Refuse before claiming: a claim the bridge cannot drain blocks every
    // later save in this room until evidence becomes available again.
    if (!this.#deps.revisionEvidence?.available()) return false;
    const document = { ...scope, documentId: input.documentId };
    const task = this.#deps.taskGraph.readTaskView(input.taskId);
    if (!task) return false;
    const initialPrincipal = {
      operatorId: task.createdBy,
      deviceId: 'initial-revision',
      policyRevision: this.#roomPolicyRevision(scope),
    };
    const requested = await this.#deps.working.requestRevisionPublication?.({
      scope: document,
      workingRevision: input.workingRevision,
      initialPrincipal,
      initialActorId: actorIdFor({ kind: 'granted', ...initialPrincipal }),
      beforeCommit: async () => input.beforeCommit(),
    });
    if (!input.beforeCommit()) return false;
    if (requested?.kind === 'existing')
      return (
        this.#deps.revisionEvidence?.matchesCommittedRevision?.({
          scope: document,
          workingRevision: input.workingRevision,
          evidenceRevision: requested.evidenceRevision,
        }) === true
      );
    if (requested?.kind !== 'requested') return false;
    const result = await this.#drainRevisionPublication({
      taskId: input.taskId,
      scope: document,
      systemRecovery: true,
      expectedWorkingRevision: input.workingRevision,
    });
    return input.beforeCommit() && result.kind === 'linked';
  }

  async #drainRevisionPublication(input: {
    taskId: string;
    request?: Request;
    scope: { projectId: string; taskId: string; documentId: string };
    historyOpened?: boolean;
    systemRecovery?: boolean;
    expectedIntentId?: string;
    expectedWorkingRevision?: string;
  }): Promise<
    | { readonly kind: 'linked'; readonly revisionId: string }
    | { readonly kind: 'unavailable' }
  > {
    try {
      const bridge = this.#deps.revisionEvidence;
      if (!bridge) return { kind: 'unavailable' };
      // The ordered document notification has completed its authorization and
      // entered the transport. Give queued stream/socket work a real event-loop
      // turn before the synchronous ledger restore in available()/freeze().
      // Persistence remains awaited; delivery is not evidence-link completion.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (this.#closed) return { kind: 'unavailable' };
      const read = await this.#deps.working.readRevisionPublication({
        scope: input.scope,
      });
      if (read.kind !== 'available') return { kind: 'unavailable' };
      const publication = read.publication;
      if (
        publication.freezeRequested === false ||
        (input.expectedWorkingRevision &&
          publication.workingRevision !== input.expectedWorkingRevision) ||
        !bridge.available()
      )
        return { kind: 'unavailable' };
      if (
        input.expectedIntentId &&
        publication.intentId !== input.expectedIntentId
      )
        return { kind: 'unavailable' };
      let revisionId = publication.evidenceRevision;
      if (!revisionId) {
        const recorded = bridge.recordPublication(publication);
        if (recorded.kind === 'refused') {
          await this.#deps.working.releaseRevisionPublication?.({
            scope: input.scope,
            intentId: publication.intentId,
          });
          return { kind: 'unavailable' };
        }
        if (recorded.kind !== 'recorded') return { kind: 'unavailable' };
        revisionId = recorded.revisionId;
        this.#deps.afterRevisionPublicationStep?.('freeze');
        const marked = await this.#deps.working.markRevisionPublication({
          scope: input.scope,
          intentId: publication.intentId,
          evidenceRevision: revisionId,
        });
        if (marked !== 'marked' && marked !== 'duplicate')
          return { kind: 'unavailable' };
      } else {
        const validated = await this.#deps.working.markRevisionPublication({
          scope: input.scope,
          intentId: publication.intentId,
          evidenceRevision: revisionId,
        });
        if (validated !== 'duplicate') return { kind: 'unavailable' };
      }
      if (!input.historyOpened) {
        const discover = input.request
          ? await this.#issue(input.taskId, input.request, 'discover')
          : input.systemRecovery
            ? this.#issueSystemLiveMaterial(
                input.taskId,
                { principal: { kind: 'granted', ...publication.principal } },
                'discover',
              )
            : undefined;
        if (!discover) return { kind: 'unavailable' };
        const opened = await this.#history.open({ grant: discover });
        if (opened.kind !== 'opened' && opened.kind !== 'existing')
          return { kind: 'unavailable' };
      }
      const currentGrant = input.request
        ? await this.#issue(input.taskId, input.request, 'revision-link')
        : input.systemRecovery
          ? true
          : undefined;
      if (!currentGrant) return { kind: 'unavailable' };
      const grant = this.#issueSystemLiveMaterial(
        input.taskId,
        { principal: { kind: 'granted', ...publication.principal } },
        'revision-link',
      );
      if (!grant) return { kind: 'unavailable' };
      const append = await this.#history.append({
        grant,
        intent: {
          proposalId: publication.intentId,
          occurredAt: publication.createdAt,
          correlationId: revisionId,
          body: {
            kind: 'outcome-link',
            linkKind: 'revision',
            reference: revisionId,
          },
        },
      });
      if (append.kind !== 'committed' && append.kind !== 'duplicate')
        return { kind: 'unavailable' };
      this.#deps.afterRevisionPublicationStep?.('link-commit');
      const removed = await this.#deps.working.removeRevisionPublication({
        scope: input.scope,
        intentId: publication.intentId,
        evidenceRevision: revisionId,
      });
      return removed === 'removed' || removed === 'missing'
        ? { kind: 'linked', revisionId }
        : { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /**
   * Check the document's own bounds before creating a Task (#4007).
   * Seeding keeps an unlinked candidate and does not reserve ledger capacity.
   */
  async proposalBriefRefusal(
    text: string,
  ): Promise<RevisionEvidenceAdmissionRefusal | null> {
    return taskRoomDocumentSeedRefusal(text);
  }

  /**
   * Acceptance reuses human editing authority and never replaces later edits.
   * A capacity refusal is returned as its reason: no retry can succeed.
   */
  async seedProposalBrief(input: {
    taskId: string;
    request: Request;
    text: string;
  }): Promise<boolean | RevisionEvidenceAdmissionRefusal> {
    const plan = await this.editPlan({
      ...input,
      intentId: randomUUID(),
      desiredText: input.text,
      selection: { anchor: 0, focus: 0 },
      onlyIfEmpty: true,
    });
    if (plan.kind === 'unchanged') return true;
    if (plan.kind !== 'planned') return false;
    const submit = () =>
      this.submitBatch({
        taskId: input.taskId,
        request: input.request,
        intentId: plan.intentId,
        intentDigest: plan.digest,
      });
    let result = await submit();
    // The same edit under the same id is stored once, so a Task made while
    // Station was busy still gets its brief without the person's help.
    for (const pause of BRIEF_SEED_PAUSES_MS) {
      if (result.kind !== 'unavailable') break;
      await new Promise<void>((resolve) => setTimeout(resolve, pause));
      result = await submit();
    }
    if (result.kind === 'committed' || result.kind === 'duplicate') return true;
    if (
      result.kind === 'rejected' &&
      'reason' in result &&
      (result.reason === 'document-full' ||
        result.reason === 'evidence-ledger-full')
    )
      return result.reason;
    // A concurrent accept may have committed the same brief after our plan.
    const document = await this.document({
      taskId: input.taskId,
      request: input.request,
    });
    return document.kind === 'snapshot' && document.text === input.text;
  }

  async editPlan(input: {
    taskId: string;
    request: Request;
    intentId: string;
    desiredText: string;
    /** Proposal acceptance must never overwrite an existing document. */
    onlyIfEmpty?: boolean;
    selection: { anchor: number; focus: number };
  }) {
    const scope = await this.#authorizedDocument(
      input.taskId,
      input.request,
      'edit-plan',
    );
    const principal = scope
      ? await this.#principal(input.request, input.taskId, 'edit-plan')
      : undefined;
    if (!scope || !principal) return { kind: 'not-found' } as const;
    const snapshot = await this.#deps.working.privateSnapshot({ scope });
    if (!snapshot) return { kind: 'unavailable' } as const;
    const state = new SharedWorkingState({ scope, snapshot });
    if (input.onlyIfEmpty && state.text())
      return { kind: 'unchanged' } as const;
    // Document operations participate in the room policy, not the credential
    // version of the browser that happened to plan them. Exact device
    // reauthorization still fences the eventual commit below.
    const roomScope = this.#scope(input.taskId);
    if (!roomScope) return { kind: 'not-found' } as const;
    const epoch = authorizationEpoch(this.#roomPolicyRevision(roomScope));
    const capability = createSharedWorkingStateEditingCapability({
      scope,
      snapshot: () => snapshot,
      authorization: () => ({
        scope,
        epoch,
        allowedActorIds: new Set([actorIdFor(principal)]),
      }),
      actor: () => ({ actorId: actorIdFor(principal), kind: 'human' }),
      replicaId: `room:${principal.deviceId}`,
      // The browser's local request identity is not an operation identity.
      // Operation IDs are minted under this server authority, below every id
      // the planned document holds (#4008).
      nextIntentId: roomEditIntentId,
    });
    const plan = capability.plan({
      currentText: state.text(),
      desiredText: input.desiredText,
      selection: input.selection,
      pending: [],
    });
    if (plan.outcome !== 'planned') return { kind: plan.outcome };
    while (this.#plans.size >= 256)
      this.#plans.delete(this.#plans.keys().next().value!);
    this.#plans.set(plan.batch.intentId, {
      batch: plan.batch,
      scope,
      principal,
      issuedAt: Date.now(),
      ...(input.onlyIfEmpty ? { onlyIfEmpty: true } : {}),
    });
    return {
      kind: 'planned' as const,
      intentId: plan.batch.intentId,
      digest: plan.batch.digest,
      optimistic: plan.batch.optimistic,
      selection: plan.batch.selection,
      operationCount: plan.batch.operations.length,
    };
  }

  async recovery(input: { taskId: string; request: Request }) {
    const scope = await this.#authorizedDocument(input.taskId, input.request);
    const principal = scope
      ? await this.#principal(input.request, input.taskId, 'history-read')
      : undefined;
    if (!scope || !principal) return { kind: 'not-found' } as const;
    const stored = await this.#deps.working.readRecovery({ scope });
    if (
      !(await this.#sameAuthorizedDocument(
        input.taskId,
        input.request,
        scope,
        principal,
      ))
    )
      return { kind: 'not-found' } as const;
    if (stored.kind !== 'available') return stored;
    const recovery = parsePersistedRecovery(stored.value);
    return recovery
      ? { ...stored, value: recovery.state }
      : ({ kind: 'unavailable' } as const);
  }

  /** Closed browser vocabulary; identity and exact room scope remain server-derived. */
  #serializeLiveState<T>(
    taskId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.#liveStateChains.run(taskId, operation);
  }

  live(input: LiveCommandInput) {
    // Prepared, armed, and settled images belong to one request. Another
    // command must not checkpoint its prepared intents or advance its clock.
    return this.#serializeLiveState(input.taskId, () =>
      this.#applyLiveCommand(input),
    );
  }

  async #applyLiveCommand(input: LiveCommandInput) {
    if (this.#closed) return { kind: 'unavailable' } as const;
    const document = await this.#authorizedDocument(
      input.taskId,
      input.request,
    );
    const principal = document
      ? await this.#principal(input.request, input.taskId, 'history-read')
      : undefined;
    if (!document || !principal) return { kind: 'not-found' } as const;
    if (!(await this.#recoverPending(document)))
      return { kind: 'unavailable' } as const;
    // Every mutation, recovery export, and returned projection in this live
    // transaction shares one sampled clock. Awaited persistence may not make a
    // later wall-clock regression invalidate an already-authorized command.
    const now = Date.now();
    const actorId = actorIdFor(principal);
    const entry = this.#liveEntry(document, now);
    // Closing one tab is not leaving while the same person shows this Task in
    // another. It then only renews the presence that the other tab holds.
    const closingTab =
      input.command === 'depart' &&
      this.#leaveTab(entry, actorId, input.request, now);
    if (closingTab)
      input = {
        taskId: input.taskId,
        request: input.request,
        command: 'heartbeat',
      };
    const scope = entry.room.scope;
    const authorization: LiveWorkAuthorization = {
      actorId,
      scope,
      capabilities: new Set([
        'join',
        'read',
        'write',
        'watch',
        'follow',
        'announce',
        'history-read',
      ]),
    };
    if (input.command === 'depart') entry.admissions.delete(actorId);
    else if (
      !closingTab &&
      (input.command === 'join' || entry.admissions.has(actorId))
    )
      this.#admit(entry, actorId, input, principal, now);
    if (input.command === 'join') {
      const snapshot = entry.room.snapshotAfterMutation(authorization, now);
      if (
        snapshot.outcome === 'available' &&
        snapshot.snapshot.state === 'degraded'
      ) {
        const checkpoint = await this.#checkpointForRequest({
          taskId: input.taskId,
          request: input.request,
          document,
          principal,
          entry,
          now,
        });
        if (checkpoint !== 'stored') return { kind: checkpoint } as const;
        const reconciled = await this.#reconcileCadencePending(
          document,
          entry,
          now,
        );
        if (reconciled === undefined) return { kind: 'unavailable' } as const;
        const settled = await this.#checkpointForRequest({
          taskId: input.taskId,
          request: input.request,
          document,
          principal,
          entry,
          now,
        });
        if (settled !== 'stored') return { kind: settled } as const;
      }
    }
    const priorTtlAuthority =
      input.command === 'join' ? entry.ttlAuthorities.get(actorId) : undefined;
    let retireTtlAuthority: string | undefined;
    const material = ['announce', 'depart', 'finish'].includes(input.command);
    // A browser request ID is never an authority lookup key. Material effects
    // and the join-created TTL closure receive distinct server-minted tokens.
    const requestId =
      material || input.command === 'join'
        ? this.#bindLiveMaterial(entry, principal)
        : (input.requestId ?? randomUUID());
    const cursorPublicationId =
      input.command === 'cursor' ? randomUUID() : undefined;
    // Material appends retain a pre-effect recovery image. Non-material live
    // activity is checkpointed once after mutation, avoiding two recovery-rate
    // admissions for the normal 120-transition/minute workload.
    if (material && input.command !== 'announce') {
      const checkpoint = await this.#checkpointForRequest({
        taskId: input.taskId,
        request: input.request,
        document,
        principal,
        entry,
        now,
      });
      if (checkpoint !== 'stored') return { kind: checkpoint } as const;
    }
    if (material) {
      if (
        !(await this.#sameAuthorizedDocument(
          input.taskId,
          input.request,
          document,
          principal,
        ))
      )
        return { kind: 'not-found' } as const;
      this.#activeLiveMaterial.set(requestId, input.request);
    }
    let result: LiveWorkMutationOutcome;
    try {
      if (input.command === 'join')
        result = entry.room.join({ actorId, requestId }, authorization, now);
      else if (input.command === 'heartbeat')
        result = entry.room.heartbeat({ actorId }, authorization, now);
      else if (input.command === 'announce') {
        // Prepare the exact durable proposal first.  With an asynchronous room
        // history port this produces an indeterminate pending intent without
        // dispatching it, so the recovery image below is the authoritative retry
        // record before SQLite can commit `live-work-started`.
        const current = entry.room.snapshotAfterMutation(authorization, now);
        const published =
          current.outcome === 'available' &&
          current.snapshot.participants.some(
            (participant) =>
              participant.actor.actorId === actorId &&
              participant.publication === 'published',
          );
        const prepared: LiveWorkMutationOutcome = published
          ? { outcome: 'refreshed' }
          : entry.room.announce({ actorId, requestId }, authorization, now);
        if (
          prepared.outcome === 'degraded' &&
          prepared.state === 'indeterminate'
        ) {
          const preparedCheckpoint = await this.#checkpointForRequest({
            taskId: input.taskId,
            request: input.request,
            document,
            principal,
            entry,
            now,
            unarmedLifecycleId: prepared.intentId,
          });
          if (preparedCheckpoint !== 'stored') {
            await this.#discardPreparedRecovery(
              document,
              entry,
              prepared.intentId,
              requestId,
              now,
            );
            return { kind: preparedCheckpoint } as const;
          }
          const armedCheckpoint = await this.#checkpointForRequest({
            taskId: input.taskId,
            request: input.request,
            document,
            principal,
            entry,
            now,
          });
          if (armedCheckpoint !== 'stored') {
            await this.#discardPreparedRecovery(
              document,
              entry,
              prepared.intentId,
              requestId,
              now,
            );
            return { kind: armedCheckpoint } as const;
          }
          this.#activeLiveMaterial.set(requestId, input.request);
          result = await entry.room.settlePreparedAsync(
            prepared.intentId,
            authorization,
            now,
          );
        } else result = prepared;
      } else if (input.command === 'depart')
        result = await entry.room.departAsync(
          { actorId, requestId },
          authorization,
          now,
        );
      else if (input.command === 'watch')
        result = entry.room.watch(
          {
            actorId,
            paneId: input.paneId ?? '',
            targetActorId: input.targetActorId ?? '',
          },
          authorization,
          now,
        );
      else if (input.command === 'follow')
        result = entry.room.follow(
          {
            actorId,
            paneId: input.paneId ?? '',
            targetActorId: input.targetActorId ?? '',
          },
          authorization,
          now,
        );
      else if (input.command === 'stop')
        result = entry.room.localInput(
          { actorId, paneId: input.paneId ?? '' },
          authorization,
          now,
        );
      else if (input.command === 'typing')
        result = entry.room.setTyping(
          { actorId, active: input.active === true },
          authorization,
          now,
        );
      else if (input.command === 'cursor')
        result = await this.#setCursor({
          document,
          entry,
          actorId,
          generation: input.generation,
          workingRevision: input.workingRevision,
          selection: input.selection,
          authorization,
          now,
          request: input.request,
          principal,
          taskId: input.taskId,
          publicationId: cursorPublicationId!,
        });
      else
        result = await entry.room.finishAsync(
          { actorId, requestId, outcome: input.outcome ?? 'cancelled' },
          authorization,
          now,
        );
    } finally {
      this.#activeLiveMaterial.delete(requestId);
    }
    // Never disclose a settled result if the paired-device/operator grant was
    // revoked while the durable append awaited its worker boundary.
    if (
      material &&
      !(await this.#sameAuthorizedDocument(
        input.taskId,
        input.request,
        document,
        principal,
      ))
    )
      return { kind: 'not-found' } as const;
    if (
      (material || input.command === 'join') &&
      result.outcome !== 'degraded' &&
      result.outcome !== 'unavailable'
    )
      entry.authorities.delete(requestId);
    if (input.command === 'join') {
      const currentTtl = entry.ttlAuthorities.get(actorId);
      if (result.outcome === 'joined' || result.outcome === 'refreshed') {
        // The identity authority installed a replacement token during join.
        // Retire its old token only after the replacement reached recovery
        // storage; a crash between mutation and checkpoint must still replay
        // the old durable closure with its matching authority.
        if (priorTtlAuthority && priorTtlAuthority !== currentTtl)
          retireTtlAuthority = priorTtlAuthority;
      } else {
        // Identity resolution happens inside LiveWorkSession.join. Restore the
        // prior closure authority when that admission did not take effect.
        if (currentTtl && currentTtl !== priorTtlAuthority)
          entry.authorities.delete(currentTtl);
        if (priorTtlAuthority)
          entry.ttlAuthorities.set(actorId, priorTtlAuthority);
        else entry.ttlAuthorities.delete(actorId);
      }
    }
    if (
      input.command === 'depart' &&
      (result.outcome === 'updated' || result.outcome === 'departed')
    ) {
      this.#releaseTtlAuthority(entry, actorId);
      entry.cursors.delete(actorId);
      entry.cursorAdmissions.delete(actorId);
    }
    // A successful announce must persist its lifecycle and dormant TTL closure
    // before this response becomes observable. Other successful material
    // effects are already terminally durable; degraded material remains
    // checkpointed for exact retry. Every non-material command checkpoints
    // once after mutation.
    const mustCheckpointAfter =
      (input.command !== 'cursor' && !material) ||
      input.command === 'announce' ||
      result.outcome === 'degraded' ||
      result.outcome === 'unavailable';
    if (mustCheckpointAfter) {
      const checkpoint = await this.#checkpointForRequest({
        taskId: input.taskId,
        request: input.request,
        document,
        principal,
        entry,
        now,
      });
      if (checkpoint !== 'stored') return { kind: checkpoint } as const;
    }
    // The immediately preceding checkpoint (if any) and every material
    // settlement crossed an async boundary. No live projection may be returned
    // until the exact initiating principal is current one final time.
    if (
      !(await this.#sameAuthorizedDocument(
        input.taskId,
        input.request,
        document,
        principal,
      ))
    ) {
      if (cursorPublicationId) {
        if (entry.cursors.get(actorId)?.publicationId === cursorPublicationId)
          entry.cursors.delete(actorId);
        const admissions = entry.cursorAdmissions
          .get(actorId)
          ?.filter(
            (admission) => admission.publicationId !== cursorPublicationId,
          );
        if (admissions?.length) entry.cursorAdmissions.set(actorId, admissions);
        else entry.cursorAdmissions.delete(actorId);
      }
      return { kind: 'not-found' } as const;
    }
    if (retireTtlAuthority) entry.authorities.delete(retireTtlAuthority);
    const event = {
      kind: 'available' as const,
      generation: entry.generation,
      viewerActorId: actorId,
      result,
      // #checkpointLive may advance the session safe clock. Never take a
      // projection with the stale pre-checkpoint clock.
      snapshot: this.#liveSnapshot(entry, authorization, now, principal, true),
    };
    this.#notify(document, { type: 'live', ...event });
    return event;
  }

  subscribe(input: {
    taskId: string;
    request: Request;
    emit: (event: unknown) => void;
    after?: string;
  }) {
    return this.#serializeLiveState(input.taskId, () => this.#subscribe(input));
  }

  async #subscribe(input: {
    taskId: string;
    request: Request;
    emit: (event: unknown) => void;
    after?: string;
  }) {
    const document = await this.#authorizedDocument(
      input.taskId,
      input.request,
    );
    const principal = document
      ? await this.#principal(input.request, input.taskId, 'history-read')
      : undefined;
    if (!document || !principal) return { kind: 'not-found' } as const;
    const key = documentKey(document);
    const subscribers = this.#subscribers.get(key) ?? new Set<RoomSubscriber>();
    const subscriber: RoomSubscriber = {
      request: input.request,
      emit: input.emit,
      principal,
      ready: false,
      pending: [],
    };
    subscribers.add(subscriber);
    this.#subscribers.set(key, subscribers);
    try {
      subscriber.unsubscribeMembership =
        this.#deps.subscribeMembershipChanges?.((change) => {
          if (change.principalId !== principal.operatorId) {
            // Someone else's access changed: show who is here now.
            void this.#serializeLiveState(input.taskId, async () => {
              const live = this.#live.get(key);
              if (live && subscribers.has(subscriber))
                this.#deliver(subscriber, {
                  type: 'live',
                  kind: 'available',
                  generation: live.generation,
                  viewerActorId: actorIdFor(principal),
                  snapshot: this.#liveSnapshot(
                    live,
                    {
                      actorId: actorIdFor(principal),
                      scope: live.room.scope,
                      capabilities: new Set(['read']),
                    },
                    Date.now(),
                    principal,
                    true,
                  ),
                });
            }).catch(() => {});
            return;
          }
          void this.#subscriberAuthorized(document, subscriber)
            .catch(() => false)
            .then((authorized) => {
              if (!authorized && subscribers.has(subscriber)) {
                this.#deliver(subscriber, { type: 'terminal' });
                this.#removeSubscriber(document, subscriber);
              }
            });
        });
      if (!this.#unwatchWorking)
        this.#unwatchWorking = this.#deps.working.watch(() => {
          void this.#publishWorkingChanges();
        });
      if (!(await this.#recoverPending(document))) {
        this.#removeSubscriber(document, subscriber);
        return { kind: 'not-found' } as const;
      }
      const now = Date.now();
      const entry = this.#liveEntry(document, now);
      const authorization: LiveWorkAuthorization = {
        actorId: actorIdFor(principal),
        scope: entry.room.scope,
        capabilities: new Set(['read']),
      };
      const documentProjection = await this.#deps.working.read({
        scope: document,
        ...(input.after ? { after: input.after } : {}),
      });
      if (
        !(await this.#sameAuthorizedDocument(
          input.taskId,
          input.request,
          document,
          principal,
        ))
      ) {
        this.#removeSubscriber(document, subscriber);
        return { kind: 'not-found' } as const;
      }
      return {
        kind: 'subscribed' as const,
        initial: {
          type: 'snapshot',
          generation: entry.generation,
          viewerActorId: actorIdFor(principal),
          live: this.#liveSnapshot(entry, authorization, now, principal),
          document: documentProjection,
        },
        unsubscribe: () => {
          this.#removeSubscriber(document, subscriber);
        },
        activate: () => {
          subscriber.ready = true;
          for (const event of subscriber.pending.splice(0))
            subscriber.emit(event);
        },
      };
    } catch (error) {
      this.#removeSubscriber(document, subscriber);
      throw error;
    }
  }

  /** SSE cadence rechecks the same request authority even when the document is idle. */
  async subscriptionAlive(input: { taskId: string; request: Request }) {
    const document = await this.#authorizedDocument(
      input.taskId,
      input.request,
    );
    if (!document) return false;
    const subscriber = [
      ...(this.#subscribers.get(documentKey(document)) ?? []),
    ].find((item) => item.request === input.request);
    return subscriber
      ? this.#subscriberAuthorized(document, subscriber)
      : false;
  }

  /**
   * Cadence is not merely a heartbeat: it advances TTL pruning, checkpoints
   * its recovery image, and republishes the resulting live projection under
   * the subscriber's still-current paired-device authority.
   */
  subscriptionCadence(input: { taskId: string; request: Request }) {
    return this.#serializeLiveState(input.taskId, () =>
      this.#applySubscriptionCadence(input),
    );
  }

  async #applySubscriptionCadence(input: { taskId: string; request: Request }) {
    const document = await this.#authorizedDocument(
      input.taskId,
      input.request,
    );
    const principal = document
      ? await this.#principal(input.request, input.taskId, 'history-read')
      : undefined;
    if (!document || !principal) return false;
    const entry = this.#live.get(documentKey(document));
    if (!entry) return true;
    const now = Date.now();
    const authorization: LiveWorkAuthorization = {
      actorId: actorIdFor(principal),
      scope: entry.room.scope,
      capabilities: new Set(['read']),
    };
    const snapshot = this.#liveSnapshot(entry, authorization, now, principal);
    if (snapshot.outcome !== 'available') return false;
    // snapshot() is also the TTL prune point. Persist that pre-effect image
    // before attempting the newly materialized closure(s), so a crash can
    // replay exactly the same durable intent.
    if (
      (await this.#checkpointForRequest({
        taskId: input.taskId,
        request: input.request,
        document,
        principal,
        entry,
        now,
      })) !== 'stored'
    )
      return false;
    const reconciled = await this.#reconcileCadencePending(
      document,
      entry,
      now,
    );
    if (reconciled === undefined) return false;
    if (
      reconciled &&
      (await this.#checkpointForRequest({
        taskId: input.taskId,
        request: input.request,
        document,
        principal,
        entry,
        now,
      })) !== 'stored'
    )
      return false;
    const current = this.#liveSnapshot(entry, authorization, now, principal);
    if (current.outcome !== 'available') return false;
    if (reconciled) await this.#publishHistory(document);
    this.#notify(document, {
      type: 'live',
      kind: 'available',
      generation: entry.generation,
      result: { outcome: 'updated' },
      snapshot: current,
    });
    return true;
  }

  /**
   * Host-wide Activity read composed from the already-live room authorities.
   * This is intentionally a projection only: it never opens a room, restores
   * presence, or turns a connected browser into a publishing participant.
   */
  async liveActivity(input: { request: Request }): Promise<
    | {
        readonly kind: 'available';
        readonly projection: LiveActivityRoomProjection;
      }
    | { readonly kind: 'unavailable' }
  > {
    if (this.#closed || this.#deps.hosted?.()) return { kind: 'unavailable' };
    const observedAt = Date.now();
    const rows: LiveActivityRoomProjection['participants'][number][] = [];
    const entries = orderedLiveActivityEntries([...this.#live.values()]);
    let authorizedRooms = 0;

    for (const entry of entries) {
      if (
        rows.length >= LIVE_ACTIVITY_MAX_PARTICIPANTS ||
        !canCollectLiveActivityRoom(authorizedRooms)
      )
        break;
      const taskScope = this.#scope(entry.room.scope.taskId);
      const document = await this.#authorizedDocument(
        entry.room.scope.taskId,
        input.request,
      );
      const principal = document
        ? await this.#principal(
            input.request,
            entry.room.scope.taskId,
            'history-read',
          )
        : undefined;
      if (
        !taskScope ||
        !document ||
        !principal ||
        !sameDocument(document, {
          projectId: entry.room.scope.projectId,
          taskId: entry.room.scope.taskId,
          documentId: entry.room.scope.surfaceId,
        })
      )
        continue;
      const live = await this.#serializeLiveState(
        entry.room.scope.taskId,
        async () => {
          // Authority and clock belong to the actual read, after any queued work.
          if (
            !(await this.#sameAuthorizedDocument(
              entry.room.scope.taskId,
              input.request,
              document,
              principal,
            ))
          )
            return undefined;
          return this.#liveSnapshot(
            entry,
            {
              actorId: actorIdFor(principal),
              scope: entry.room.scope,
              capabilities: new Set(['read']),
            },
            Date.now(),
            principal,
          );
        },
      );
      if (!live) continue;
      authorizedRooms += 1;
      if (live.outcome !== 'available') continue;
      const visibleByActor = new Map(
        live.snapshot.participants.map((participant) => [
          participant.actor.actorId,
          participant,
        ]),
      );
      const paneByActor = new Map(
        live.snapshot.panes
          .filter(
            (pane) =>
              (pane.state === 'watching' || pane.state === 'following') &&
              pane.targetActorId !== undefined &&
              visibleByActor.has(pane.targetActorId),
          )
          .map((pane) => [pane.actorId, pane]),
      );
      for (const participant of live.snapshot.participants) {
        if (rows.length >= LIVE_ACTIVITY_MAX_PARTICIPANTS) break;
        if (participant.publication !== 'published') continue;
        const pane = paneByActor.get(participant.actor.actorId);
        const target = pane?.targetActorId
          ? visibleByActor.get(pane.targetActorId)
          : undefined;
        const watchingState =
          pane?.state === 'watching' || pane?.state === 'following'
            ? pane.state
            : undefined;
        rows.push({
          id: createHash('sha256')
            .update(
              `${entry.room.scope.projectId}\u0000${entry.room.scope.taskId}\u0000${participant.actor.actorId}`,
            )
            .digest('hex')
            .slice(0, 24),
          actor: {
            kind: participant.actor.kind,
            label: participant.actor.label,
          },
          scope: {
            projectId: taskScope.projectId,
            projectSlug: taskScope.projectSlug,
            taskId: taskScope.taskId,
          },
          work:
            participant.actor.kind === 'agent'
              ? participant.work
              : {
                  workName: participant.work.workName,
                  workState: participant.work.workState,
                  startedAt: participant.work.startedAt,
                },
          ...(watchingState && target
            ? {
                watching: {
                  state: watchingState,
                  targetLabel: target.actor.label,
                },
              }
            : {}),
        });
      }
    }
    return {
      kind: 'available',
      projection: {
        schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
        observedAt,
        participants: rows,
      },
    };
  }

  async close() {
    this.#closed = true;
    for (const listeners of this.#sharedTaskListeners.values())
      for (const notify of listeners) notify('closed');
    this.#sharedTaskListeners.clear();
    // Closing the ports settles outstanding I/O; waiting for it here first
    // would deadlock a queued request against the shutdown that releases it.
    this.#liveStateChains.clear();
    this.#issued.clear();
    this.#plans.clear();
    this.#recovery.clear();
    this.#activeLiveMaterial.clear();
    this.#activeLiveRecovery.clear();
    this.#unwatchWorking?.();
    this.#unwatchWorking = undefined;
    for (const subscribers of this.#subscribers.values())
      for (const subscriber of subscribers)
        subscriber.unsubscribeMembership?.();
    this.#subscribers.clear();
    this.#documentNotificationChains.clear();
    this.#notificationChains.clear();
    await Promise.all(
      [...this.#live.values()].map((entry) => entry.room.close()),
    );
    this.#live.clear();
    await this.#deps.working.close();
    const history = await this.#history.close();
    this.#deps.revisionEvidence?.close();
    return history;
  }

  async #persistAgentLifecycle(
    lifecycle: PendingAgentLifecycle,
  ): Promise<'stored' | 'unavailable'> {
    if (this.#closed || this.#deps.hosted?.()) return 'unavailable';
    const scope = this.#scope(lifecycle.taskId);
    if (!scope) return 'unavailable';
    if (
      this.#published.has(
        this.#publicationKey(
          scope,
          `agent:${lifecycle.outcome}:${lifecycle.sessionId}`,
        ),
      )
    )
      return 'stored';
    return this.#deps.working.agentLifecycle({
      scope: { ...scope, documentId: documentIdFor(scope) },
      intentId: `agent:${lifecycle.outcome}:${lifecycle.sessionId}`,
      value: lifecycle,
    });
  }

  async #publishAgentLifecycle(
    lifecycle: PendingAgentLifecycle,
    pending = false,
  ): Promise<void> {
    if (this.#closed || this.#deps.hosted?.()) return;
    const association = await this.#lifecycleAssociation(
      lifecycle.taskId,
      lifecycle.sessionId,
    );
    if (!association) return;
    const { task, scope, agentId, ownerOperatorId } = association;
    if (lifecycle.provider)
      this.#sessionRuns.set(
        lifecycle.sessionId,
        createOrchestrationRunId(lifecycle.provider, lifecycle.sessionId),
      );
    const label = await this.#deps.readAgentLabel?.(agentId);
    if (label) this.#agentNames.set(agentId, label);
    const principal: Extract<ProjectTaskRoomPrincipal, { kind: 'agent' }> = {
      kind: 'agent',
      agentId,
      ownerOperatorId,
      deviceId: `agent-session:${lifecycle.sessionId}`,
      authorizationReceiptId: lifecycle.authorizationReceiptId,
    };
    const proposalId = `agent:${lifecycle.outcome}:${lifecycle.sessionId}`;
    if (
      await this.#alreadyPublished(scope, principal, proposalId, task.createdAt)
    ) {
      if (pending)
        await this.#deps.working.removeAgentLifecycle({
          scope: { ...scope, documentId: documentIdFor(scope) },
          intentId: proposalId,
        });
      if (lifecycle.outcome === 'started')
        this.#publishAgentPresence({
          task,
          scope,
          agentId,
          sessionId: lifecycle.sessionId,
          provider: lifecycle.provider,
          startedAt: Date.parse(lifecycle.occurredAt),
        });
      else this.#removeAgentPresence(scope, agentId, lifecycle.sessionId);
      return;
    }
    // The channel must exist before append. This is a private server grant;
    // the browser never receives it and cannot select the agent identity.
    const opened = this.#issueAgent(
      scope,
      principal,
      'discover',
      task.createdAt,
    );
    const open = await this.#history.open({ grant: opened });
    if (open.kind !== 'opened' && open.kind !== 'existing') return;
    const grant = this.#issueAgent(
      scope,
      principal,
      'agent-publish',
      task.createdAt,
    );
    const append = await this.#history.append({
      grant,
      intent: {
        proposalId,
        occurredAt: lifecycle.occurredAt,
        correlationId: lifecycle.sessionId,
        causationId: lifecycle.dispatchId,
        body:
          lifecycle.outcome === 'started'
            ? { kind: 'live-work-started', sessionId: lifecycle.sessionId }
            : {
                kind: 'live-work-finished',
                sessionId: lifecycle.sessionId,
                outcome: lifecycle.outcome,
              },
      },
    });
    if (append.kind === 'committed' || append.kind === 'duplicate') {
      this.#rememberPublication(this.#publicationKey(scope, proposalId));
      if (lifecycle.outcome === 'started')
        this.#publishAgentPresence({
          task,
          scope,
          agentId,
          sessionId: lifecycle.sessionId,
          provider: lifecycle.provider,
          startedAt: Date.parse(lifecycle.occurredAt),
        });
      else this.#removeAgentPresence(scope, agentId, lifecycle.sessionId);
      await this.#deps.working.removeAgentLifecycle({
        scope: { ...scope, documentId: documentIdFor(scope) },
        intentId: `agent:${lifecycle.outcome}:${lifecycle.sessionId}`,
      });
      if (append.kind === 'committed')
        await this.#publishHistory({
          projectId: scope.projectId,
          taskId: scope.taskId,
          documentId: documentIdFor(scope),
        });
    }
  }

  async #lifecycleAssociation(taskId: string, sessionId: string) {
    if (this.#closed || this.#deps.hosted?.()) return undefined;
    const before = this.#deps.taskGraph.readTaskView(taskId);
    const scope = this.#scope(taskId);
    if (!before || !scope) return undefined;
    if (
      before.agentId &&
      before.sessionId &&
      this.#currentSessionMatches(before.sessionId, sessionId)
    )
      return {
        task: before,
        scope,
        agentId: before.agentId,
        ownerOperatorId: before.createdBy,
      };
    const request = (await this.#deps.readAgentRequests?.(taskId))?.find(
      (candidate) =>
        this.#currentSessionMatches(candidate.sessionId, sessionId) &&
        candidate.taskCreatedAt === before.createdAt,
    );
    const task = this.#deps.taskGraph.readTaskView(taskId);
    const currentScope = this.#scope(taskId);
    if (
      !request ||
      !task ||
      task.createdAt !== before.createdAt ||
      !currentScope ||
      !sameScope(scope, currentScope)
    )
      return undefined;
    return {
      task,
      scope: currentScope,
      agentId: request.agentId,
      ownerOperatorId: request.ownerOperatorId,
    };
  }

  #agentAssociation(input: {
    readonly taskId: string;
    readonly agentId: string;
    readonly sessionId: string;
  }):
    | {
        readonly task: TaskRecord;
        readonly scope: ProjectTaskRoomScope;
        readonly document: {
          readonly projectId: string;
          readonly taskId: string;
          readonly documentId: string;
        };
      }
    | undefined {
    if (this.#closed || this.#deps.hosted?.()) return undefined;
    const task = this.#deps.taskGraph.readTaskView(input.taskId);
    const scope = this.#scope(input.taskId);
    if (
      !task ||
      !scope ||
      task.id !== input.taskId ||
      task.agentId !== input.agentId ||
      !task.sessionId ||
      !this.#currentSessionMatches(task.sessionId, input.sessionId) ||
      task.projectId !== scope.projectId
    )
      return undefined;
    return {
      task,
      scope,
      document: { ...scope, documentId: documentIdFor(scope) },
    };
  }

  #currentSessionMatches(reference: string, candidate: string): boolean {
    if (
      !this.#deps.conversationOfSession ||
      !this.#deps.currentConversationSessionId
    )
      return reference === candidate;
    const conversation = this.#deps.conversationOfSession(reference);
    return (
      this.#deps.conversationOfSession(candidate) === conversation &&
      this.#deps.currentConversationSessionId(conversation) === candidate
    );
  }

  #publishAgentPresence(input: {
    readonly task: TaskRecord;
    readonly scope: ProjectTaskRoomScope;
    readonly agentId: string;
    readonly sessionId: string;
    readonly provider?: string;
    readonly startedAt: number;
  }): void {
    if (this.#closed) return;
    const document = {
      ...input.scope,
      documentId: documentIdFor(input.scope),
    };
    const entry = this.#liveEntry(
      document,
      Number.isSafeInteger(input.startedAt) && input.startedAt >= 0
        ? input.startedAt
        : Date.now(),
    );
    const actorId = agentActorId(input.task.id, input.agentId, input.sessionId);
    const existingRunId = entry.agentParticipants.get(actorId)?.work.runId;
    const runId = input.provider
      ? createOrchestrationRunId(input.provider, input.sessionId)
      : existingRunId;
    entry.agentParticipants.set(actorId, {
      actor: {
        actorId,
        kind: 'agent',
        label: this.#agentNames.get(input.agentId) ?? input.agentId,
      },
      work: {
        sessionId: input.sessionId,
        ...(runId ? { runId } : {}),
        workName: this.#unpostedAnswers.has(input.sessionId)
          ? "Answer couldn't be posted"
          : input.task.title,
        workState: this.#unpostedAnswers.has(input.sessionId)
          ? 'blocked'
          : 'working',
        startedAt:
          Number.isSafeInteger(input.startedAt) && input.startedAt >= 0
            ? input.startedAt
            : Date.now(),
      },
      publication: 'published',
    });
    this.#notify(document, {
      type: 'live',
      kind: 'available',
      generation: entry.generation,
      result: { outcome: 'updated' },
      snapshot: { outcome: 'available' },
    });
  }

  #removeAgentPresence(
    scope: ProjectTaskRoomScope,
    agentId: string,
    sessionId: string,
  ): void {
    const document = { ...scope, documentId: documentIdFor(scope) };
    const entry = this.#live.get(documentKey(document));
    if (!entry) return;
    if (this.#unpostedAnswers.has(sessionId)) {
      const actorId = agentActorId(scope.taskId, agentId, sessionId);
      const participant = entry.agentParticipants.get(actorId);
      if (participant)
        entry.agentParticipants.set(actorId, {
          ...participant,
          work: {
            ...participant.work,
            workState: 'blocked',
            workName: "Answer couldn't be posted",
          },
        });
      this.#notify(document, {
        type: 'live',
        kind: 'available',
        generation: entry.generation,
        result: { outcome: 'updated' },
        snapshot: { outcome: 'available' },
      });
      return;
    }
    entry.agentParticipants.delete(
      agentActorId(scope.taskId, agentId, sessionId),
    );
    this.#notify(document, {
      type: 'live',
      kind: 'available',
      generation: entry.generation,
      result: { outcome: 'updated' },
      snapshot: { outcome: 'available' },
    });
  }

  #issueAgent<K extends 'discover' | 'agent-publish' | 'history-read'>(
    scope: ProjectTaskRoomScope,
    principal: Extract<ProjectTaskRoomPrincipal, { kind: 'agent' }>,
    capability: K,
    expectedTaskCreatedAt: string,
    currentSharedAnswer?: () => boolean,
  ): ProjectTaskRoomGrant<K> {
    const token = randomUUID();
    while (this.#issued.size >= 256)
      this.#issued.delete(this.#issued.keys().next().value!);
    this.#issued.set(token, {
      capability,
      scope,
      principal,
      expectedTaskCreatedAt,
      currentSharedAnswer,
      receiptId: principal.authorizationReceiptId,
    });
    return Object.freeze({
      schemaVersion: 'station.project-task-room-grant/v1',
      capability,
      opaqueToken: token,
    }) as ProjectTaskRoomGrant<K>;
  }

  #bindLiveMaterial(
    entry: Pick<LiveRoomEntry, 'authorities' | 'ttlAuthorities'>,
    principal: RequestPrincipal,
  ) {
    const token = randomUUID();
    // A live TTL closure is the only system authority that can later emit its
    // exact durable departure. Never evict a currently-live closure token to
    // make room for a transient material request.
    while (entry.authorities.size >= 256) {
      const pinned = new Set(entry.ttlAuthorities.values());
      const evict = [...entry.authorities.keys()].find(
        (candidate) => !pinned.has(candidate),
      );
      if (!evict) break;
      entry.authorities.delete(evict);
    }
    entry.authorities.set(token, { principal });
    return token;
  }
  #releaseTtlAuthority(
    entry: LiveRoomEntry,
    actorId: string,
    token = entry.ttlAuthorities.get(actorId),
  ) {
    if (token) entry.authorities.delete(token);
    if (entry.ttlAuthorities.get(actorId) === token)
      entry.ttlAuthorities.delete(actorId);
  }

  async #issueLiveMaterial<K extends RoomCapability>(
    taskId: string,
    authority: LiveMaterialAuthority,
    capability: K,
    materialId: string,
    ttlClosureAuthority = false,
  ): Promise<ProjectTaskRoomGrant<K> | undefined> {
    const request = this.#activeLiveMaterial.get(materialId);
    if (!request) {
      if (!ttlClosureAuthority && !this.#activeLiveRecovery.has(materialId))
        return undefined;
      return this.#issueSystemLiveMaterial(taskId, authority, capability);
    }
    // The binding carries immutable identity for collision-free recovery, but
    // every live effect mints its grant from a fresh canonical request check.
    const grant = await this.#issue(taskId, request, capability);
    if (!grant) return undefined;
    const current = await this.#principal(
      request,
      taskId,
      roomRequestCapability(capability),
    );
    return current && samePrincipal(authority.principal, current)
      ? grant
      : undefined;
  }
  /** Mints a bounded private grant for a persisted, system-authorized retry. */
  #issueSystemLiveMaterial<K extends RoomCapability>(
    taskId: string,
    authority: LiveMaterialAuthority,
    capability: K,
  ): ProjectTaskRoomGrant<K> | undefined {
    const scope = this.#scope(taskId);
    if (!scope) return undefined;
    const token = randomUUID();
    while (this.#issued.size >= 256)
      this.#issued.delete(this.#issued.keys().next().value!);
    this.#issued.set(token, {
      capability,
      scope,
      principal: authority.principal,
      material: true,
      receiptId: requestReceiptId(scope, authority.principal, capability),
    });
    return Object.freeze({
      schemaVersion: 'station.project-task-room-grant/v1',
      capability,
      opaqueToken: token,
    }) as ProjectTaskRoomGrant<K>;
  }

  async #revalidateAgent(receipt: {
    capability: ProjectTaskRoomGrantKind;
    receiptId: string;
    scope: ProjectTaskRoomScope;
    principal: ProjectTaskRoomPrincipal;
  }) {
    if (receipt.principal.kind !== 'agent') return { kind: 'denied' as const };
    if (receipt.receiptId.startsWith('shared-room:')) {
      // Receipts are cloned by the history owner. Match the unique in-flight
      // grant, including its capability, without persisting a bearer token.
      for (const issued of this.#issued.values()) {
        if (issued.receiptId !== receipt.receiptId) continue;
        if (
          issued.capability === receipt.capability &&
          sameScope(issued.scope, receipt.scope) &&
          isDeepStrictEqual(issued.principal, receipt.principal) &&
          issued.currentSharedAnswer?.()
        )
          return { kind: 'authorized' as const, principal: receipt.principal };
        break;
      }
      return { kind: 'revoked' as const };
    }
    const sessionId = agentSessionId(receipt.principal);
    const association =
      sessionId &&
      (await this.#lifecycleAssociation(receipt.scope.taskId, sessionId));
    return association &&
      sameScope(receipt.scope, association.scope) &&
      receipt.receiptId === receipt.principal.authorizationReceiptId &&
      association.agentId === receipt.principal.agentId &&
      association.ownerOperatorId === receipt.principal.ownerOperatorId
      ? { kind: 'authorized' as const, principal: receipt.principal }
      : { kind: 'revoked' as const };
  }

  async #issue<K extends RoomCapability>(
    taskId: string,
    request: Request,
    capability: K,
    currentSharedRead?: () => Promise<boolean>,
    expectedTaskCreatedAt?: string,
    expectedMember?: { principalId: string; shareId: string },
  ): Promise<ProjectTaskRoomGrant<K> | undefined> {
    if (this.#closed || this.#deps.hosted?.()) return undefined;
    const scope = this.#scope(taskId);
    if (!scope) return undefined;
    const principal = await this.#principal(
      request,
      taskId,
      roomRequestCapability(capability),
    );
    if (!principal) return undefined;
    if (
      expectedMember &&
      (!principal.member ||
        principal.operatorId !== expectedMember.principalId ||
        !this.#deps.requestAuthority.matchesMemberPublication?.(
          request,
          taskId,
          expectedMember,
        ))
    )
      return undefined;
    const token = randomUUID();
    // Grants span only the one request → history-worker operation. Keep their
    // registry bounded even when a peer floods distinct, otherwise-valid
    // requests; eviction merely makes an old in-flight operation unavailable.
    while (this.#issued.size >= 256)
      this.#issued.delete(this.#issued.keys().next().value!);
    this.#issued.set(token, {
      capability,
      scope,
      principal,
      request,
      receiptId: requestReceiptId(scope, principal, capability),
      ...(currentSharedRead ? { currentSharedRead } : {}),
      ...(expectedTaskCreatedAt ? { expectedTaskCreatedAt } : {}),
    });
    return Object.freeze({
      schemaVersion: 'station.project-task-room-grant/v1',
      capability,
      opaqueToken: token,
    }) as ProjectTaskRoomGrant<K>;
  }

  async #setCursor(input: {
    document: { projectId: string; taskId: string; documentId: string };
    entry: LiveRoomEntry;
    actorId: string;
    generation?: string;
    workingRevision?: string;
    selection?: { anchor: number; focus: number };
    authorization: LiveWorkAuthorization;
    now: number;
    request: Request;
    principal: RequestPrincipal;
    taskId: string;
    publicationId: string;
  }): Promise<LiveWorkMutationOutcome> {
    if (
      input.generation !== input.entry.generation ||
      typeof input.workingRevision !== 'string' ||
      !input.workingRevision ||
      !input.selection ||
      !Number.isSafeInteger(input.selection.anchor) ||
      !Number.isSafeInteger(input.selection.focus) ||
      input.selection.anchor < 0 ||
      input.selection.focus < 0
    )
      return { outcome: 'invalid' };
    const live = input.entry.room.snapshot(input.authorization, input.now);
    if (live.outcome !== 'available') return live;
    if (
      !live.snapshot.participants.some(
        (participant) => participant.actor.actorId === input.actorId,
      )
    )
      return { outcome: 'forbidden' };
    const document = await this.#deps.working.read({ scope: input.document });
    const authorized = await this.#sameAuthorizedDocument(
      input.taskId,
      input.request,
      input.document,
      input.principal,
    );
    if (
      !authorized ||
      input.entry.generation !== input.generation ||
      actorIdFor(input.principal) !== input.actorId
    )
      return { outcome: 'unavailable' };
    if (
      (document.kind !== 'snapshot' && document.kind !== 'delta') ||
      document.revision !== input.workingRevision ||
      typeof document.text !== 'string' ||
      input.selection.anchor > document.text.length ||
      input.selection.focus > document.text.length
    )
      return { outcome: 'invalid' };
    // No await occurs after this exact post-worker authority/revision witness.
    // The staged cursor becomes public in one synchronous critical section.
    this.#pruneCursors(input.entry, input.now);
    const admissions = (
      input.entry.cursorAdmissions.get(input.actorId) ?? []
    ).filter((admission) => admission.timestamp > input.now - 1_000);
    if (admissions.length >= PROJECT_TASK_ROOM_CURSOR_RATE_PER_SECOND)
      return { outcome: 'rate_limited' };
    if (
      !input.entry.cursors.has(input.actorId) &&
      input.entry.cursors.size >= PROJECT_TASK_ROOM_CURSOR_LIMIT
    )
      return { outcome: 'capacity_exceeded' };
    admissions.push({
      timestamp: input.now,
      publicationId: input.publicationId,
    });
    input.entry.cursorAdmissions.set(input.actorId, admissions);
    input.entry.cursors.set(input.actorId, {
      actorId: input.actorId,
      workingRevision: input.workingRevision,
      selection: { ...input.selection },
      expiresAt: input.now + PROJECT_TASK_ROOM_CURSOR_TTL_MS,
      publicationId: input.publicationId,
    });
    return { outcome: 'updated' };
  }

  #pruneCursors(entry: LiveRoomEntry, now: number): void {
    for (const [actorId, cursor] of entry.cursors)
      if (cursor.expiresAt <= now) entry.cursors.delete(actorId);
    for (const [actorId, admissions] of entry.cursorAdmissions) {
      const current = admissions.filter(
        (admission) => admission.timestamp > now - 1_000,
      );
      if (current.length) entry.cursorAdmissions.set(actorId, current);
      else entry.cursorAdmissions.delete(actorId);
    }
  }

  #admit(
    entry: LiveRoomEntry,
    actorId: string,
    input: LiveCommandInput,
    principal: RequestPrincipal,
    now: number,
  ) {
    const tabs =
      entry.admissions.get(actorId)?.tabs ?? new Map<string, number>();
    const tab = clientTab(input.request);
    if (tab && (input.command === 'join' || input.command === 'heartbeat')) {
      for (const [id, until] of tabs) if (until <= now) tabs.delete(id);
      if (tabs.has(tab) || tabs.size < MAX_TABS_PER_PERSON)
        tabs.set(tab, now + DEFAULT_LIVE_WORK_BOUNDS.ttlMs);
    }
    entry.admissions.set(actorId, { request: input.request, principal, tabs });
  }

  /** Forgets a closing tab. True when another of the person's tabs is here. */
  #leaveTab(
    entry: LiveRoomEntry,
    actorId: string,
    request: Request,
    now: number,
  ): boolean {
    const tab = clientTab(request);
    const tabs = entry.admissions.get(actorId)?.tabs;
    // A client that names no tab leaves outright, as it always has.
    if (!tab || !tabs) return false;
    tabs.delete(tab);
    return [...tabs.values()].some((until) => until > now);
  }

  /**
   * Someone removed from the Task, or signed out, stops being shown on the next
   * read. Their lease, and any absence it allows, belongs to people who still
   * have access.
   */
  #endLostAccess(entry: LiveRoomEntry, now: number) {
    const { isCurrent } = this.#deps.requestAuthority;
    if (!isCurrent) return;
    for (const [actorId, { request, principal }] of entry.admissions) {
      let current = false;
      try {
        current = isCurrent.call(
          this.#deps.requestAuthority,
          request,
          principal,
          entry.room.scope.taskId,
          'history-read',
        );
      } catch {
        // Access that cannot be confirmed is not shown.
      }
      if (current) continue;
      entry.admissions.delete(actorId);
      entry.cursors.delete(actorId);
      entry.room.endPresence(actorId, now);
    }
  }

  #liveSnapshot(
    entry: LiveRoomEntry,
    authorization: LiveWorkAuthorization,
    now: number,
    reader: { readonly member?: true },
    afterMutation = false,
  ) {
    this.#endLostAccess(entry, now);
    this.#pruneCursors(entry, now);
    const read = afterMutation
      ? entry.room.snapshotAfterMutation(authorization, now)
      : entry.room.snapshot(authorization, now);
    if (read.outcome !== 'available') return read;
    const isMember = (actorId: string) => {
      const token = entry.ttlAuthorities.get(actorId);
      return !!(token && entry.authorities.get(token)?.principal.member);
    };
    // A member sees only members, each of whom asked to be seen. The owner's
    // own page announces them by opening a Task, so they, like their agents,
    // stay out of a member's view.
    const present = reader.member
      ? read.snapshot.participants.filter(({ actor }) =>
          isMember(actor.actorId),
        )
      : read.snapshot.participants;
    const participants = present.map((participant) => {
      return isMember(participant.actor.actorId)
        ? {
            ...participant,
            actor: { ...participant.actor, standing: 'member' as const },
          }
        : participant;
    });
    for (const participant of reader.member
      ? []
      : entry.agentParticipants.values())
      if (
        !participants.some(
          (candidate) => candidate.actor.actorId === participant.actor.actorId,
        )
      )
        participants.push(participant);
    participants.sort((left, right) =>
      left.actor.actorId.localeCompare(right.actor.actorId),
    );
    const visibleActors = new Set(
      participants.map((participant) => participant.actor.actorId),
    );
    return {
      outcome: 'available' as const,
      snapshot: {
        ...read.snapshot,
        participants,
        ...(reader.member
          ? {
              panes: read.snapshot.panes.filter(
                ({ actorId, targetActorId }) =>
                  visibleActors.has(actorId) &&
                  (!targetActorId || visibleActors.has(targetActorId)),
              ),
              typing: read.snapshot.typing.filter(({ actorId }) =>
                visibleActors.has(actorId),
              ),
            }
          : {}),
        cursors: [...entry.cursors.values()]
          .filter((cursor) => visibleActors.has(cursor.actorId))
          .sort((left, right) => left.actorId.localeCompare(right.actorId))
          .map((cursor) => ({
            actorId: cursor.actorId,
            workingRevision: cursor.workingRevision,
            selection: { ...cursor.selection },
            expiresAt: cursor.expiresAt,
          })),
      },
    };
  }

  #liveEntry(
    document: { projectId: string; taskId: string; documentId: string },
    sessionStartedAt: number,
  ) {
    const key = `${document.projectId}\u0000${document.taskId}\u0000${document.documentId}`;
    const existing = this.#live.get(key);
    if (existing) return existing;
    const generation = randomUUID();
    const scope: LiveWorkScope = {
      projectId: document.projectId,
      taskId: document.taskId,
      surfaceId: document.documentId,
      sessionId: generation,
      channelId: `room:${document.documentId}`,
    };
    const authorities = new Map<string, LiveMaterialAuthority>();
    const ttlAuthorities = new Map<string, string>();
    const room = this.#createLiveSession(
      scope,
      document,
      authorities,
      ttlAuthorities,
      sessionStartedAt,
    );
    const entry: LiveRoomEntry = {
      generation,
      room,
      authorities,
      ttlAuthorities,
      admissions: new Map(),
      cursors: new Map(),
      cursorAdmissions: new Map(),
      agentParticipants: new Map(),
    };
    this.#live.set(key, entry);
    return entry;
  }
  #createLiveSession(
    scope: LiveWorkScope,
    document: { projectId: string; taskId: string; documentId: string },
    authorities: Map<string, LiveMaterialAuthority>,
    ttlAuthorities: Map<string, string>,
    sessionStartedAt: number,
  ) {
    const adapter = new ProjectTaskLiveWorkHistoryAdapter(this.#history, {
      issue: async ({ requestId, capability }) => {
        const authority = authorities.get(requestId);
        const grant = authority
          ? await this.#issueLiveMaterial(
              document.taskId,
              authority,
              capability,
              requestId,
              [...ttlAuthorities.values()].includes(requestId),
            )
          : undefined;
        return grant ? { kind: 'granted', grant } : { kind: 'denied' as const };
      },
    });
    return new LiveWorkSession(
      scope,
      PROJECT_TASK_ROOM_LIVE_BOUNDS,
      { history: adapter },
      {
        identityAuthority: {
          resolve: ({ actorId, requestId }) => {
            const authority = authorities.get(requestId);
            if (!authority || actorIdFor(authority.principal) !== actorId)
              return { state: 'UNAVAILABLE' as const };
            const ttlClosureRequestId = this.#bindLiveMaterial(
              { authorities, ttlAuthorities },
              authority.principal,
            );
            ttlAuthorities.set(actorId, ttlClosureRequestId);
            return {
              state: 'AVAILABLE' as const,
              identity: {
                actor: {
                  actorId,
                  kind: 'human',
                  // The browser may distinguish live collaborators, but a
                  // paired-device identifier is private authority material.
                  // Derive a stable opaque display label from the actor ID so
                  // every SSE projection remains safe to persist or share.
                  label: authority.principal.displayName ?? 'Teammate',
                },
                occurrenceId: `${scope.sessionId}:${actorId}`,
                sessionId: scope.sessionId,
                workName: 'Project task work',
                workState: 'working',
                startedAt: sessionStartedAt,
                ttlClosureRequestId,
              },
            };
          },
        },
        // This runtime owns the private SQLite recovery adapter and is the
        // only composition seam permitted to use system recovery authority.
        recoveryAuthority: {
          authorize: ({ authorization, scope }) =>
            authorization.kind === 'system' &&
            authorization.scope.projectId === scope.projectId &&
            authorization.scope.taskId === scope.taskId &&
            authorization.scope.surfaceId === scope.surfaceId &&
            authorization.scope.sessionId === scope.sessionId &&
            authorization.scope.channelId === scope.channelId,
        },
      },
    );
  }
  #notify(
    document: { projectId: string; taskId: string; documentId: string },
    event: unknown,
  ) {
    const key = documentKey(document);
    const documentEvent = isDocumentNotification(event);
    if (documentEvent && event.kind === 'committed') {
      for (const notify of this.#sharedTaskListeners.get(document.taskId) ?? [])
        notify('document');
    }
    const chains = documentEvent
      ? this.#documentNotificationChains
      : this.#notificationChains;
    const prior = chains.get(key) ?? Promise.resolve();
    const next = prior
      .then(() => this.#notifyAuthorized(document, event))
      .catch(() => {});
    chains.set(key, next);
    void next.finally(() => {
      if (chains.get(key) === next) chains.delete(key);
    });
    return next;
  }
  /** One teardown seam for setup failures, terminal delivery, and unsubscribe. */
  #removeSubscriber(
    document: { projectId: string; taskId: string; documentId: string },
    subscriber: RoomSubscriber,
  ) {
    subscriber.unsubscribeMembership?.();
    subscriber.unsubscribeMembership = undefined;
    const key = documentKey(document);
    const subscribers = this.#subscribers.get(key);
    if (!subscribers) return;
    subscribers.delete(subscriber);
    if (!subscribers.size) this.#subscribers.delete(key);
    if (!this.#subscribers.size) {
      this.#unwatchWorking?.();
      this.#unwatchWorking = undefined;
    }
  }
  async #notifyAuthorized(
    document: { projectId: string; taskId: string; documentId: string },
    event: unknown,
  ) {
    const subscribers = this.#subscribers.get(documentKey(document));
    if (!subscribers) return;
    for (const subscriber of [...subscribers]) {
      const projected = await this.#subscriberEvent(
        document,
        subscriber,
        event,
      );
      if (projected === undefined) {
        this.#deliver(subscriber, { type: 'terminal' });
        this.#removeSubscriber(document, subscriber);
        continue;
      }
      this.#deliver(subscriber, projected);
    }
    if (!subscribers.size) this.#subscribers.delete(documentKey(document));
  }
  #subscriberEvent(
    document: { projectId: string; taskId: string; documentId: string },
    subscriber: RoomSubscriber,
    event: unknown,
  ) {
    const project = () =>
      this.#projectSubscriberEvent(document, subscriber, event);
    // Document delivery remains independent; only mutable live projections
    // must wait for a prepared/armed material transition to settle.
    return event &&
      typeof event === 'object' &&
      (event as { type?: unknown }).type === 'live'
      ? this.#serializeLiveState(document.taskId, project)
      : project();
  }

  async #projectSubscriberEvent(
    document: { projectId: string; taskId: string; documentId: string },
    subscriber: RoomSubscriber,
    event: unknown,
  ): Promise<unknown | undefined> {
    const current = await this.#authorizedDocumentWithPrincipal(
      document.taskId,
      subscriber.request,
    );
    if (
      !current ||
      !sameDocument(current.document, document) ||
      !samePrincipal(current.principal, subscriber.principal)
    )
      return undefined;
    if (
      !event ||
      typeof event !== 'object' ||
      (event as { type?: unknown }).type !== 'live'
    )
      return event;
    const entry = this.#live.get(documentKey(document));
    if (!entry) return undefined;
    const authorization: LiveWorkAuthorization = {
      actorId: actorIdFor(current.principal),
      scope: entry.room.scope,
      capabilities: new Set(['read']),
    };
    return {
      ...(event as Record<string, unknown>),
      viewerActorId: actorIdFor(current.principal),
      snapshot: this.#liveSnapshot(
        entry,
        authorization,
        Date.now(),
        current.principal,
        true,
      ),
    };
  }
  #deliver(subscriber: RoomSubscriber, event: unknown) {
    if (!subscriber.ready) {
      if (subscriber.pending.length < 64) subscriber.pending.push(event);
      else {
        subscriber.pending = [{ type: 'terminal' }];
      }
      return;
    }
    try {
      subscriber.emit(event);
    } catch {}
  }
  async #subscriberAuthorized(
    document: { projectId: string; taskId: string; documentId: string },
    subscriber: RoomSubscriber,
  ) {
    const current = await this.#authorizedDocumentWithPrincipal(
      document.taskId,
      subscriber.request,
    );
    return Boolean(
      current &&
        sameDocument(current.document, document) &&
        samePrincipal(current.principal, subscriber.principal),
    );
  }
  async #publishHistory(document: {
    projectId: string;
    taskId: string;
    documentId: string;
  }) {
    const subscribers = this.#subscribers.get(documentKey(document));
    if (!subscribers) return;
    for (const subscriber of [...subscribers]) {
      if (!(await this.#subscriberAuthorized(document, subscriber))) {
        this.#deliver(subscriber, { type: 'terminal' });
        this.#removeSubscriber(document, subscriber);
        continue;
      }
      const result = await this.history({
        taskId: document.taskId,
        request: subscriber.request,
        limit: 50,
        project: true,
      });
      if (result.kind === 'not-found') {
        this.#deliver(subscriber, { type: 'terminal' });
        this.#removeSubscriber(document, subscriber);
      } else if (result.kind !== 'unavailable')
        this.#deliver(subscriber, { type: 'history', ...result });
    }
  }

  async #checkpointLive(
    document: { projectId: string; taskId: string; documentId: string },
    entry: LiveRoomEntry,
    now: number,
    armedIntentIds?: readonly string[],
    unarmedLifecycleId?: string,
  ) {
    const authorization: LiveWorkRecoveryAuthorization = {
      kind: 'system',
      recoveryId: `room-recovery:${entry.generation}`,
      scope: entry.room.scope,
    };
    const recovery = entry.room.checkpointRecovery(authorization, now);
    if (recovery.outcome !== 'available') return false;
    const value: PersistedLiveRoomRecovery = {
      schemaVersion: 'station.project-task-room-runtime-recovery/v1',
      state: recovery.state,
      armedIntentIds:
        armedIntentIds ??
        recovery.state.pending
          .filter((pending) => pending.lifecycleId !== unarmedLifecycleId)
          .map((pending) => pending.intent.intentId),
      authorities: [...entry.authorities.entries()].map(
        ([token, authority]) => ({ token, principal: authority.principal }),
      ),
    };
    return (
      (await this.#deps.working.recovery({
        scope: document,
        generation: entry.generation,
        value,
      })) === 'stored'
    );
  }
  /**
   * A recovery checkpoint crosses the private worker boundary. Its result is
   * never a credential lease: immediately prove the original document and
   * paired-device principal again before the caller can proceed.
   */
  async #checkpointForRequest(input: {
    taskId: string;
    request: Request;
    document: { projectId: string; taskId: string; documentId: string };
    principal: RequestPrincipal;
    entry: LiveRoomEntry;
    now: number;
    armedIntentIds?: readonly string[];
    unarmedLifecycleId?: string;
  }): Promise<'stored' | 'not-found' | 'unavailable'> {
    if (
      !(await this.#checkpointLive(
        input.document,
        input.entry,
        input.now,
        input.armedIntentIds,
        input.unarmedLifecycleId,
      ))
    )
      return 'unavailable';
    return (await this.#sameAuthorizedDocument(
      input.taskId,
      input.request,
      input.document,
      input.principal,
    ))
      ? 'stored'
      : 'not-found';
  }
  /** Clears a non-replayable prepared announce after authority is revoked. */
  async #discardPreparedRecovery(
    document: { projectId: string; taskId: string; documentId: string },
    entry: LiveRoomEntry,
    intentId: string,
    requestId: string,
    now: number,
  ) {
    this.#activeLiveMaterial.delete(requestId);
    entry.authorities.delete(requestId);
    entry.room.discardPrepared(intentId);
    return this.#checkpointLive(document, entry, now);
  }

  /**
   * Reconcile every durable pending fact created by the cadence prune. The
   * recovery image is the source of the actor/capability tuple; no subscriber
   * request identity is reused for another participant's TTL closure.
   */
  async #reconcileCadencePending(
    document: { projectId: string; taskId: string; documentId: string },
    entry: LiveRoomEntry,
    now: number,
  ): Promise<boolean | undefined> {
    const stored = await this.#deps.working.readRecovery({ scope: document });
    if (
      stored.kind !== 'available' ||
      stored.generation !== entry.generation ||
      !stored.value
    )
      return undefined;
    const recovery = parsePersistedRecovery(stored.value);
    if (!recovery) return undefined;
    for (const { principal } of recovery.authorities.values())
      if (principal.displayName)
        this.#displayNames.set(principal.operatorId, principal.displayName);
    let reconciled = false;
    const authorization: LiveWorkRecoveryAuthorization = {
      kind: 'system',
      recoveryId: `room-recovery:${entry.generation}`,
      scope: entry.room.scope,
    };
    const closing = new Set(
      recovery.state.lifecycles
        .filter((lifecycle) => lifecycle.state === 'closing')
        .map((lifecycle) => lifecycle.announcementId),
    );
    for (const pending of recovery.state.pending) {
      if (
        pending.intent.kind !== 'departure' ||
        !closing.has(pending.lifecycleId ?? '')
      )
        continue;
      const intentId = pending?.intent?.intentId;
      if (
        typeof intentId !== 'string' ||
        typeof pending.actorId !== 'string' ||
        !recovery.armedIntentIds.has(intentId) ||
        !isLiveCapability(pending.capability)
      )
        return undefined;
      const authority = recovery.authorities.get(pending.intent.requestId);
      if (!authority || actorIdFor(authority.principal) !== pending.actorId)
        return undefined;
      entry.authorities.set(pending.intent.requestId, authority);
      this.#activeLiveRecovery.add(pending.intent.requestId);
      let outcome: LiveWorkMutationOutcome;
      try {
        outcome = await entry.room.recoverAsync(intentId, authorization, now);
      } finally {
        this.#activeLiveRecovery.delete(pending.intent.requestId);
      }
      if (
        outcome.outcome === 'unavailable' ||
        outcome.outcome === 'degraded' ||
        outcome.outcome === 'rate_limited'
      )
        return undefined;
      if (outcome.outcome === 'updated' || outcome.outcome === 'departed')
        this.#releaseTtlAuthority(
          entry,
          pending.actorId,
          pending.intent.requestId,
        );
      reconciled = true;
    }
    return reconciled;
  }

  /** Recovery settles durable effects only; a restart begins a new live room. */
  async #recoverPending(document: {
    projectId: string;
    taskId: string;
    documentId: string;
  }) {
    const key = documentKey(document);
    const existing = this.#recovery.get(key);
    if (existing) return existing;
    const recovery = this.#restorePending(document);
    this.#recovery.set(key, recovery);
    return recovery.then((available) => {
      if (!available && this.#recovery.get(key) === recovery)
        this.#recovery.delete(key);
      return available;
    });
  }
  async #restorePending(document: {
    projectId: string;
    taskId: string;
    documentId: string;
  }): Promise<boolean> {
    try {
      const stored = await this.#deps.working.readRecovery({ scope: document });
      if (this.#closed) return false;
      if (stored.kind === 'unavailable') return true;
      const persisted = parsePersistedRecovery(stored.value);
      if (!persisted) return false;
      const state = persisted.state;
      const unarmedLifecycleIds = new Set(
        state.pending
          .filter(
            (pending) => !persisted.armedIntentIds.has(pending.intent.intentId),
          )
          .map((pending) => pending.lifecycleId)
          .filter(
            (lifecycleId): lifecycleId is string => lifecycleId !== undefined,
          ),
      );
      if (unarmedLifecycleIds.size) {
        // A prepared block never crossed the post-reauthorization arm
        // boundary. Discard only that lifecycle block; an earlier participant
        // may already have an armed announce/closure that must still replay.
        const retained = discardUnarmedRecoveryBlocks(
          state,
          unarmedLifecycleIds,
        );
        const cleared = await this.#deps.working.recovery({
          scope: document,
          generation: stored.generation,
          value: persistedRecoveryValue(
            retained,
            persisted.authorities,
            retained.pending.map((pending) => pending.intent.intentId),
          ),
        });
        // Re-enter once against the reduced durable state so retained armed
        // blocks settle in this restart rather than waiting for another one.
        return (
          cleared === 'stored' &&
          !this.#closed &&
          (await this.#restorePending(document))
        );
      }
      const authorities = new Map(persisted.authorities);
      let repaired = false;
      for (const pending of state.pending) {
        if (!authorities.has(pending.intent.requestId)) {
          const lifecycle = state.lifecycles.find(
            (item) => item.announcementId === pending.lifecycleId,
          );
          if (
            pending.intent.kind !== 'departure' ||
            !lifecycle ||
            lifecycle.identity.actor.kind !== 'human' ||
            lifecycle.identity.ttlClosureRequestId !== pending.intent.requestId
          )
            return false;
          // Older renewal checkpoints could retire this handle too early.
          // Restore only a captured principal proven by its original room receipt.
          for (const candidate of authorities.values()) {
            if (actorIdFor(candidate.principal) !== pending.actorId) continue;
            const grant = this.#issueSystemLiveMaterial(
              document.taskId,
              candidate,
              'history-read',
            );
            if (!grant) continue;
            let record: ProjectTaskRoomRecord | undefined;
            try {
              record = await this.#history.findByProposal?.({
                grant,
                proposalId: lifecycle.announcementId,
              });
            } finally {
              this.#issued.delete(grant.opaqueToken);
            }
            const body = record?.envelope.proposal.body;
            if (
              record?.body.kind === 'live-work-started' &&
              record.body.sessionId === pending.intent.work.sessionId &&
              plainRecord(body) &&
              plainRecord(body.grantReceipt) &&
              body.grantReceipt.capability === 'lifecycle-append' &&
              body.grantReceipt.receiptId ===
                requestReceiptId(
                  record.scope,
                  candidate.principal,
                  'lifecycle-append',
                )
            ) {
              authorities.set(pending.intent.requestId, candidate);
              repaired = true;
              break;
            }
          }
        }
        const authority = authorities.get(pending.intent.requestId);
        if (!authority || actorIdFor(authority.principal) !== pending.actorId)
          return false;
      }
      const recoveryScope = state?.scope;
      // The recovery row belongs to one Project/Task/document and generation.
      // Never let a syntactically valid image from another row reissue its
      // material intents through this room authority.
      if (
        !recoveryScope ||
        recoveryScope.projectId !== document.projectId ||
        recoveryScope.taskId !== document.taskId ||
        recoveryScope.surfaceId !== document.documentId ||
        recoveryScope.sessionId !== stored.generation ||
        recoveryScope.channelId !== `room:${document.documentId}`
      )
        return false;
      if (
        repaired &&
        (await this.#deps.working.recovery({
          scope: document,
          generation: stored.generation,
          value: persistedRecoveryValue(state, authorities, [
            ...persisted.armedIntentIds,
          ]),
        })) !== 'stored'
      )
        return false;
      const authorization: LiveWorkRecoveryAuthorization = {
        kind: 'system',
        recoveryId: `room-recovery:${stored.generation}`,
        scope: recoveryScope,
      };
      const now = Date.now();
      const ports = {
        history: new ProjectTaskLiveWorkHistoryAdapter(this.#history, {
          issue: async ({ capability, requestId }) => {
            const authority = authorities.get(requestId);
            const grant = authority
              ? this.#issueSystemLiveMaterial(
                  document.taskId,
                  authority,
                  capability,
                )
              : undefined;
            return grant
              ? { kind: 'granted', grant }
              : ({ kind: 'denied' } as const);
          },
        }),
      };
      // Settling an announce recreates its dormant TTL closure. Rehydrate that
      // one derived recovery generation as well, so a hard exit after the
      // durable start cannot strand it until another restart.
      let recoveryState = state;
      let corrected: ReturnType<LiveWorkSession['exportRecovery']> | undefined;
      for (let generation = 0; generation < 2; generation += 1) {
        const restored = LiveWorkSession.restore(
          recoveryScope,
          recoveryState,
          authorization,
          now,
          PROJECT_TASK_ROOM_LIVE_BOUNDS,
          ports,
          { recoveryAuthority: { authorize: () => true } },
        );
        if (restored.outcome !== 'available' || this.#closed) return false;
        for (const pending of recoveryState.pending) {
          const outcome = await restored.session.recoverAsync(
            pending.intent.intentId,
            authorization,
            now,
          );
          if (this.#closed || outcome.outcome === 'unavailable') return false;
        }
        corrected = restored.session.exportRecovery(authorization, now);
        if (corrected.outcome !== 'available' || this.#closed) return false;
        if (!corrected.state.pending.length) break;
        recoveryState = corrected.state;
      }
      if (corrected?.outcome !== 'available') return false;
      const storedRecovery = await this.#deps.working.recovery({
        scope: document,
        generation: stored.generation,
        value: persistedRecoveryValue(corrected.state, authorities),
      });
      if (storedRecovery !== 'stored' || this.#closed) return false;
      return true;
    } catch {
      return false;
    }
  }

  async #publishWorkingChanges() {
    for (const [key, subscribers] of this.#subscribers) {
      const [projectId, taskId, documentId] = key.split('\u0000');
      const scope = {
        projectId: projectId!,
        taskId: taskId!,
        documentId: documentId!,
      };
      const projection = await this.#deps.working.read({ scope });
      for (const subscriber of [...subscribers]) {
        // Every externally-observed update is reauthorized at delivery time.
        if (!(await this.#subscriberAuthorized(scope, subscriber))) {
          this.#deliver(subscriber, { type: 'terminal' });
          this.#removeSubscriber(scope, subscriber);
          continue;
        }
        this.#deliver(subscriber, { type: 'document', ...projection });
      }
      // The working-state watch samples SQLite data_version. A remote
      // EventStore process can therefore wake this worker for a durable room
      // history append even when its document projection is unchanged. Replay
      // the bounded history through the normal authority seam in that case.
      await this.#publishHistory(scope);
      if (!subscribers.size) this.#subscribers.delete(key);
    }
    if (!this.#subscribers.size) {
      this.#unwatchWorking?.();
      this.#unwatchWorking = undefined;
    }
  }

  #scope(taskId: string): ProjectTaskRoomScope | undefined {
    const task = this.#deps.taskGraph.readTaskView(taskId);
    if (!task) return undefined;
    const project = this.#deps.projectForId(task.projectId);
    return project?.id === task.projectId
      ? { projectId: project.id, projectSlug: project.slug, taskId: task.id }
      : undefined;
  }
  /** One policy epoch is shared by every human, device, and agent in a room. */
  #roomPolicyRevision(scope: ProjectTaskRoomScope): string {
    return `${PROJECT_TASK_ROOM_POLICY_REVISION}:${scope.projectId}:${scope.taskId}`;
  }
  async #authorizedDocument(
    taskId: string,
    request: Request,
    capability: RequestCapability = 'history-read',
  ) {
    return (
      await this.#authorizedDocumentWithPrincipal(taskId, request, capability)
    )?.document;
  }
  /**
   * A content delivery needs both the exact current document scope and its
   * principal. Resolve them once: running the same paired-request authority
   * twice serially turns one required recheck into avoidable delivery latency.
   */
  async #authorizedDocumentWithPrincipal(
    taskId: string,
    request: Request,
    capability: RequestCapability = 'history-read',
  ) {
    if (this.#closed || this.#deps.hosted?.() || !this.#scope(taskId))
      return undefined;
    const principal = await this.#principal(request, taskId, capability);
    if (!principal) return undefined;
    const scope = this.#scope(taskId)!;
    return {
      document: {
        projectId: scope.projectId,
        taskId: scope.taskId,
        documentId: documentIdFor(scope),
      },
      principal,
    };
  }
  async #sameAuthorizedDocument(
    taskId: string,
    request: Request,
    expectedDocument: { projectId: string; taskId: string; documentId: string },
    expectedPrincipal: RequestPrincipal,
    capability: RequestCapability = 'history-read',
  ) {
    const [document, principal] = await Promise.all([
      this.#authorizedDocument(taskId, request, capability),
      this.#principal(request, taskId, capability),
    ]);
    return Boolean(
      document &&
        principal &&
        sameDocument(document, expectedDocument) &&
        samePrincipal(principal, expectedPrincipal),
    );
  }
  async #principal(
    request: Request,
    taskId: string,
    capability: RequestCapability,
  ): Promise<RequestPrincipal | undefined> {
    try {
      const result = await this.#deps.requestAuthority.resolve(
        request,
        taskId,
        capability,
      );
      if (result.kind !== 'granted') return undefined;
      if (result.displayName)
        this.#displayNames.set(result.operatorId, result.displayName);
      return result;
    } catch {
      return undefined;
    }
  }
  async #resolveGrant(
    grant: ProjectTaskRoomGrant<ProjectTaskRoomGrantKind>,
    required: ProjectTaskRoomGrantKind,
  ): Promise<ProjectTaskRoomCapabilityResolution> {
    const issued = this.#issued.get(grant.opaqueToken);
    if (
      !issued ||
      issued.capability !== required ||
      grant.capability !== required
    )
      return { kind: 'denied' };
    if (
      issued.expectedTaskCreatedAt &&
      this.#deps.taskGraph.readTaskView(issued.scope.taskId)?.createdAt !==
        issued.expectedTaskCreatedAt
    )
      return { kind: 'revoked' };
    const currentScope = this.#scope(issued.scope.taskId);
    if (issued.principal.kind === 'agent') {
      if (issued.currentSharedAnswer) {
        if (!issued.currentSharedAnswer()) return { kind: 'revoked' };
        return {
          kind: 'granted',
          receipt: {
            receiptId: issued.receiptId,
            capability: required,
            scope: issued.scope,
            principal: issued.principal,
            policyRevision: this.#roomPolicyRevision(issued.scope),
          },
        };
      }
      const sessionId = agentSessionId(issued.principal);
      const association =
        sessionId &&
        (await this.#lifecycleAssociation(issued.scope.taskId, sessionId));
      if (
        !association ||
        association.task.createdAt !== issued.expectedTaskCreatedAt ||
        !sameScope(association.scope, issued.scope) ||
        issued.receiptId !== issued.principal.authorizationReceiptId ||
        association.agentId !== issued.principal.agentId ||
        association.ownerOperatorId !== issued.principal.ownerOperatorId
      )
        return { kind: 'revoked' };
      return {
        kind: 'granted',
        receipt: {
          receiptId: issued.receiptId,
          capability: required,
          scope: association.scope,
          principal: issued.principal,
          policyRevision: this.#roomPolicyRevision(association.scope),
        },
      };
    }
    // A live-material authority is minted from the immutable principal/scope/
    // policy snapshot immediately before the effect. It deliberately carries
    // no Request (and therefore no bearer credential) across async recovery.
    if (issued.material) {
      if (!currentScope || !sameScope(currentScope, issued.scope))
        return { kind: 'revoked' };
      const principal = issued.principal as RequestPrincipal;
      return {
        kind: 'granted',
        receipt: {
          receiptId: issued.receiptId,
          capability: required,
          scope: currentScope,
          principal: roomPersonPrincipal(principal),
          policyRevision: this.#roomPolicyRevision(currentScope),
        },
      };
    }
    if (!issued.request) return { kind: 'revoked' };
    if (issued.currentSharedRead && !(await issued.currentSharedRead()))
      return { kind: 'revoked' };
    const currentPrincipal = await this.#principal(
      issued.request,
      issued.scope.taskId,
      roomRequestCapability(issued.capability),
    );
    const settledScope = this.#scope(issued.scope.taskId);
    if (
      !settledScope ||
      !currentPrincipal ||
      !sameScope(settledScope, issued.scope) ||
      (issued.expectedTaskCreatedAt !== undefined &&
        this.#deps.taskGraph.readTaskView(issued.scope.taskId)?.createdAt !==
          issued.expectedTaskCreatedAt) ||
      !samePrincipal(currentPrincipal, issued.principal)
    )
      return { kind: 'revoked' };
    return {
      kind: 'granted',
      receipt: {
        receiptId: issued.receiptId,
        capability: required,
        scope: settledScope,
        principal: roomPersonPrincipal(currentPrincipal),
        policyRevision: this.#roomPolicyRevision(settledScope),
      },
    };
  }
  #mapOpen(
    result: ProjectTaskRoomOpenOutcome,
  ): ProjectTaskRoomRuntimeOutcome<ProjectTaskRoomOpenOutcome> {
    return result.kind === 'denied' || result.kind === 'not-found'
      ? { kind: 'not-found' }
      : result;
  }
}
const documentIdFor = projectTaskRoomDocumentId;
function documentKey(scope: {
  projectId: string;
  taskId: string;
  documentId: string;
}) {
  return `${scope.projectId}\u0000${scope.taskId}\u0000${scope.documentId}`;
}

function isDocumentNotification(
  value: unknown,
): value is { type: 'document'; kind?: unknown } {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as { type?: unknown }).type === 'document'
  );
}
function sameScope(a: ProjectTaskRoomScope, b: ProjectTaskRoomScope) {
  return (
    a.projectId === b.projectId &&
    a.projectSlug === b.projectSlug &&
    a.taskId === b.taskId
  );
}
function roomRequestCapability(capability: RoomCapability): RequestCapability {
  if (capability === 'lifecycle-append') return 'history-read';
  if (capability === 'revision-link') return 'edit-plan';
  return capability === 'discover' ||
    capability === 'history-read' ||
    capability === 'message-write'
    ? capability
    : 'other';
}
function roomPersonPrincipal(
  principal: RequestPrincipal,
): ProjectTaskRoomPrincipal {
  return principal.member
    ? {
        kind: 'member',
        principalId: principal.operatorId,
        deviceId: principal.deviceId,
      }
    : {
        kind: 'operator',
        operatorId: principal.operatorId,
        deviceId: principal.deviceId,
      };
}
function samePrincipal(a: RequestPrincipal, b: RequestPrincipal) {
  return (
    a.member === b.member &&
    a.operatorId === b.operatorId &&
    a.deviceId === b.deviceId &&
    a.policyRevision === b.policyRevision
  );
}
function sameDocument(
  a: { projectId: string; taskId: string; documentId: string },
  b: { projectId: string; taskId: string; documentId: string },
) {
  return (
    a.projectId === b.projectId &&
    a.taskId === b.taskId &&
    a.documentId === b.documentId
  );
}
/** A live actor is a paired-device identity, never the first room caller. */
function actorIdFor(
  principal:
    | RequestPrincipal
    | Extract<ProjectTaskRoomPrincipal, { kind: 'operator' | 'member' }>,
) {
  const personId =
    principal.kind === 'member' ? principal.principalId : principal.operatorId;
  return `human:${createHash('sha256')
    .update(`${personId}\u0000${principal.deviceId}`)
    .digest('hex')}`;
}

function fitsRoomAnswer(value: string) {
  return (
    value.length <= PROJECT_TASK_ROOM_LIMITS.stringBytes &&
    Buffer.byteLength(value, 'utf8') <= PROJECT_TASK_ROOM_LIMITS.stringBytes &&
    Buffer.byteLength(
      JSON.stringify({ kind: 'human-message', text: value }),
      'utf8',
    ) <= PROJECT_TASK_ROOM_LIMITS.bodyBytes
  );
}

function agentSessionId(
  principal: Extract<ProjectTaskRoomPrincipal, { kind: 'agent' }>,
) {
  const prefix = 'agent-session:';
  return principal.deviceId.startsWith(prefix)
    ? principal.deviceId.slice(prefix.length)
    : undefined;
}

function isLiveCapability(value: unknown): value is LiveWorkCapability {
  return (
    value === 'join' ||
    value === 'read' ||
    value === 'write' ||
    value === 'watch' ||
    value === 'follow' ||
    value === 'announce' ||
    value === 'history-read'
  );
}

function persistedRecoveryValue(
  state: LiveWorkRecoveryState,
  authorities: ReadonlyMap<string, LiveMaterialAuthority>,
  armedIntentIds = state.pending.map((pending) => pending.intent.intentId),
): PersistedLiveRoomRecovery {
  return {
    schemaVersion: 'station.project-task-room-runtime-recovery/v1',
    state,
    armedIntentIds: [...armedIntentIds],
    authorities: [...authorities.entries()].map(([token, authority]) => ({
      token,
      principal: authority.principal,
    })),
  };
}

function parsePersistedRecovery(value: unknown):
  | {
      readonly state: LiveWorkRecoveryState;
      readonly authorities: ReadonlyMap<string, LiveMaterialAuthority>;
      readonly armedIntentIds: ReadonlySet<string>;
    }
  | undefined {
  if (
    !plainRecord(value) ||
    !exactKeys(value, [
      'schemaVersion',
      'state',
      'armedIntentIds',
      'authorities',
    ]) ||
    value.schemaVersion !== 'station.project-task-room-runtime-recovery/v1' ||
    !plainRecord(value.state) ||
    value.state.schemaVersion !== LIVE_WORK_RECOVERY_SCHEMA_VERSION ||
    !Array.isArray(value.armedIntentIds) ||
    value.armedIntentIds.length > 256 ||
    !value.armedIntentIds.every((intentId) => boundedId(intentId)) ||
    new Set(value.armedIntentIds).size !== value.armedIntentIds.length ||
    !Array.isArray(value.authorities) ||
    value.authorities.length > 256
  )
    return undefined;
  const authorities = new Map<string, LiveMaterialAuthority>();
  for (const item of value.authorities) {
    if (
      !plainRecord(item) ||
      !exactKeys(item, ['token', 'principal']) ||
      !boundedId(item.token) ||
      !plainRecord(item.principal) ||
      !exactKeys(item.principal, [
        'kind',
        'operatorId',
        'deviceId',
        'policyRevision',
        ...(Object.hasOwn(item.principal, 'displayName')
          ? ['displayName']
          : []),
        ...(Object.hasOwn(item.principal, 'member') ? ['member'] : []),
      ]) ||
      item.principal.kind !== 'granted' ||
      !boundedId(item.principal.operatorId) ||
      !boundedId(item.principal.deviceId) ||
      !boundedId(item.principal.policyRevision) ||
      (item.principal.displayName !== undefined &&
        !boundedId(item.principal.displayName)) ||
      (item.principal.member !== undefined && item.principal.member !== true) ||
      authorities.has(item.token)
    )
      return undefined;
    authorities.set(item.token, {
      principal: {
        kind: 'granted',
        operatorId: item.principal.operatorId,
        deviceId: item.principal.deviceId,
        policyRevision: item.principal.policyRevision,
        ...(item.principal.member === true ? { member: true as const } : {}),
        ...(typeof item.principal.displayName === 'string'
          ? { displayName: item.principal.displayName }
          : {}),
      },
    });
  }
  return {
    state: value.state as unknown as LiveWorkRecoveryState,
    authorities,
    armedIntentIds: new Set(value.armedIntentIds),
  };
}

function discardUnarmedRecoveryBlocks(
  state: LiveWorkRecoveryState,
  lifecycleIds: ReadonlySet<string>,
): LiveWorkRecoveryState {
  return {
    ...state,
    pending: state.pending.filter(
      (pending) =>
        !pending.lifecycleId || !lifecycleIds.has(pending.lifecycleId),
    ),
    lifecycles: state.lifecycles.filter(
      (lifecycle) => !lifecycleIds.has(lifecycle.announcementId),
    ),
    terminal: state.terminal.filter(
      (terminal) =>
        !terminal.lifecycleId || !lifecycleIds.has(terminal.lifecycleId),
    ),
    replay: state.replay.filter((event) => !lifecycleIds.has(event.intentId)),
  };
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length && actual.every((key) => keys.includes(key))
  );
}
function boundedId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function parsePendingAgentLifecycle(
  value: unknown,
): PendingAgentLifecycle | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<PendingAgentLifecycle>;
  return typeof candidate.taskId === 'string' &&
    typeof candidate.sessionId === 'string' &&
    typeof candidate.provider === 'string' &&
    typeof candidate.dispatchId === 'string' &&
    typeof candidate.occurredAt === 'string' &&
    typeof candidate.authorizationReceiptId === 'string' &&
    (candidate.outcome === 'started' ||
      candidate.outcome === 'completed' ||
      candidate.outcome === 'failed' ||
      candidate.outcome === 'cancelled')
    ? (candidate as PendingAgentLifecycle)
    : undefined;
}

interface TaskMemoryAccess extends TaskReviewAccess {
  readonly memory: TaskMemoryStore;
}

export interface TaskReviewAccess {
  readonly kind: 'granted';
  /** What a write the in-transaction re-check stopped reports. */
  readonly staleOutcome: { readonly kind: 'no-task' | 'not-found' };
  readonly write: {
    readonly projectId: string;
    readonly taskId: string;
    readonly taskCreatedAt: string;
    readonly author: TaskMemoryRecord['author'];
    readonly beforeCommit: () => boolean;
  };
}

function agentLifecycleReceiptId(
  taskId: string,
  sessionId: string,
  outcome: PendingAgentLifecycle['outcome'],
) {
  return `agent-room:${createHash('sha256')
    .update(`${taskId}\u0000${sessionId}\u0000${outcome}`)
    .digest('hex')}`;
}

function agentActorId(taskId: string, agentId: string, sessionId: string) {
  return `agent:${createHash('sha256')
    .update(`${taskId}\u0000${agentId}\u0000${sessionId}`)
    .digest('hex')}`;
}

function requestReceiptId(
  scope: ProjectTaskRoomScope,
  principal: RequestPrincipal,
  capability: RoomCapability,
) {
  return `room-request:${createHash('sha256')
    .update(
      `${scope.projectId}\u0000${scope.taskId}\u0000${principal.operatorId}\u0000${principal.deviceId}\u0000${principal.policyRevision}\u0000${capability}`,
    )
    .digest('hex')}`;
}

function sharedHumanMessage(
  record: Pick<ProjectTaskRoomRecord, 'principal' | 'body' | 'correlationId'>,
): boolean {
  return (
    record.principal.kind !== 'agent' &&
    record.body.kind === 'human-message' &&
    !record.correlationId?.startsWith('room-thread:') &&
    !['room-status', 'room-system'].includes(record.correlationId ?? '')
  );
}

/**
 * What a member of the Project reads of a shared Task's chat: what people
 * wrote in it, as text. The owner's own Agent runs, what they wrote in those
 * threads, the details of files and the ids of people mentioned stay out. Every
 * way of reading the chat asks this, so that no address says more than the page.
 */
export function whatMembersRead(
  records: readonly ProjectTaskRoomRecord[],
): ProjectTaskRoomRecord[] {
  return records.filter(sharedHumanMessage).flatMap((record) =>
    record.body.kind === 'human-message'
      ? [
          {
            ...record,
            body: { kind: 'human-message', text: record.body.text },
          },
        ]
      : [],
  );
}

function guestAuthorLabel(
  principal: Exclude<ProjectTaskRoomPrincipal, { kind: 'agent' }>,
  memberId: string | undefined,
) {
  if (principal.kind === 'member' && principal.principalId === memberId)
    return 'You';
  return participantLabel(principal);
}

/** A person arriving or leaving. Recorded, and never shown as a message. */
function humanPresence(record: ProjectTaskRoomRecord): boolean {
  return (
    (record.body.kind === 'live-work-started' ||
      record.body.kind === 'live-work-presence-ended') &&
    record.principal.kind !== 'agent'
  );
}
const personIdOf = (
  principal: Exclude<ProjectTaskRoomPrincipal, { kind: 'agent' }>,
) =>
  principal.kind === 'member' ? principal.principalId : principal.operatorId;

const participantLabel = (
  principal: Exclude<ProjectTaskRoomPrincipal, { kind: 'agent' }>,
) => `Participant ${actorIdFor(principal).slice(-12)}`;

/**
 * Browser history is a deliberately smaller DTO than the durable record.
 * Grant receipts, device/operator identities, policy revisions, and scope
 * only exist inside the history worker's verified record.
 */
function projectHistory(
  value: any,
  displayName: (
    id: string,
    principal: Exclude<ProjectTaskRoomPrincipal, { kind: 'agent' }>,
  ) => string | undefined,
  agentName: (id: string) => string | undefined,
  runId: (id: string) => string | undefined,
  guest?: { memberId: string | undefined },
): unknown {
  if (value?.kind === 'available') {
    return {
      kind: 'available',
      records: value.records
        .filter(
          (record: any) =>
            !humanPresence(record) && (!guest || sharedHumanMessage(record)),
        )
        .map((record: any) => ({
          actor: {
            kind: record.principal.kind === 'agent' ? 'agent' : 'human',
            ...(!guest && record.principal.kind === 'member'
              ? { standing: 'member' }
              : {}),
            id:
              record.principal.kind === 'agent'
                ? agentActorId(
                    record.scope.taskId,
                    record.principal.agentId,
                    agentSessionId(record.principal) ?? '',
                  )
                : actorIdFor(record.principal),
            label:
              record.principal.kind === 'agent'
                ? guest
                  ? `Agent ${record.principal.agentId}`
                  : (agentName(record.principal.agentId) ??
                    record.principal.agentId)
                : guest
                  ? guestAuthorLabel(record.principal, guest.memberId)
                  : (displayName(
                      personIdOf(record.principal),
                      record.principal,
                    ) ?? 'Teammate'),
          },
          sequence: record.envelope.seq,
          occurredAt: record.envelope.proposal.happenedAt,
          ...(record.principal.kind === 'agent' &&
          record.body.kind === 'human-message' &&
          record.correlationId ===
            `room-answer:${agentSessionId(record.principal)}` &&
          record.causationId
            ? {
                execution: {
                  sessionId: agentSessionId(record.principal),
                  turnId: record.causationId,
                  ...(runId(agentSessionId(record.principal)!)
                    ? { runId: runId(agentSessionId(record.principal)!) }
                    : {}),
                },
              }
            : {}),
          ...(record.principal.kind === 'operator' &&
          record.correlationId?.startsWith('room-thread:')
            ? {
                threadSessionId: record.correlationId.slice(
                  'room-thread:'.length,
                ),
              }
            : {}),
          ...(record.principal.kind === 'operator' &&
          ['room-status', 'room-system'].includes(record.correlationId)
            ? { system: true }
            : {}),
          body: projectBody(record.body),
          digests: {
            proposal: record.envelope.proposalDigest,
            checkpoint: record.checkpointDigest,
          },
          integrity: 'L0',
        })),
      checkpoint: projectCheckpoint(value.checkpoint),
      hasMore: value.hasMore === true,
      ...(value.nextCursor
        ? { nextCursor: encodeCursor(value.nextCursor) }
        : {}),
      integrity: 'L0',
    };
  }
  if (value?.kind === 'gap')
    return {
      kind: 'gap',
      missingThroughSeq: value.missingThroughSeq,
      checkpoint: projectCheckpoint(value.checkpoint),
      resumeCursor: encodeCursor(value.resumeCursor),
    };
  if (value?.kind === 'stale')
    return {
      kind: 'stale',
      ...(value.checkpoint
        ? { checkpoint: projectCheckpoint(value.checkpoint) }
        : {}),
    };
  return value;
}
function projectCheckpoint(value: any) {
  return {
    throughSeq: value.throughSeq,
    checkpointDigest: value.checkpointDigest,
    retainedAnchorSeq: value.retainedAnchorSeq,
    retainedAnchorDigest: value.retainedAnchorDigest,
  };
}
function projectBody(value: any): unknown {
  if (value?.kind === 'output-feedback')
    return {
      kind: value.kind,
      target: { ...value.target },
      review: value.review,
      text: value.text,
    };
  if (value?.kind === 'human-message')
    return {
      kind: value.kind,
      text: value.text,
      ...(value.attachments ? { attachments: value.attachments } : {}),
      ...(value.mentions ? { mentions: value.mentions } : {}),
    };
  if (value?.kind === 'live-work-started')
    return {
      kind: value.kind,
      sessionId: value.sessionId,
      ...(value.run ? { run: projectLink(value.run) } : {}),
    };
  if (value?.kind === 'live-work-presence-ended')
    return {
      kind: value.kind,
      sessionId: value.sessionId,
      reason: value.reason,
      ...(value.run ? { run: projectLink(value.run) } : {}),
    };
  if (value?.kind === 'live-work-finished')
    return {
      kind: value.kind,
      sessionId: value.sessionId,
      outcome: value.outcome,
      ...(value.run ? { run: projectLink(value.run) } : {}),
      ...(value.revision ? { revision: projectLink(value.revision) } : {}),
      ...(value.outcomeLink
        ? { outcomeLink: projectLink(value.outcomeLink) }
        : {}),
    };
  return { kind: 'outcome-link', link: projectLink(value.link) };
}
function projectLink(value: any) {
  return { kind: value.kind, stableId: value.stableId, digest: value.digest };
}
function encodeCursor(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
/** A policy revision is opaque; map it to the positive protocol epoch. */
function authorizationEpoch(policyRevision: string) {
  const value = createHash('sha256')
    .update(policyRevision)
    .digest()
    .readUInt32BE(0);
  return value === 0 ? 1 : value;
}

function agentStartedLifecycle(
  result: TaskDispatchResult,
): PendingAgentLifecycle | undefined {
  // A Task without an Agent has no agent-start publication to manufacture.
  if (!result.task.agentId) return undefined;
  return {
    taskId: result.task.id,
    sessionId: result.session.threadId,
    provider: result.session.provider,
    outcome: 'started',
    dispatchId: `task-association:${result.task.id}:${result.session.threadId}`,
    occurredAt: result.task.dispatchedAt ?? result.dispatch.createdAt,
    authorizationReceiptId: agentLifecycleReceiptId(
      result.task.id,
      result.session.threadId,
      'started',
    ),
  };
}

/** Every room edit plan mints its identity from the planned state (#4008). */
function roomEditIntentId({ below }: { readonly below: string | null }) {
  const intentId = lowSortingIntentId(below);
  // Unreachable in practice (36^8 edits). The throw reaches the planner's
  // catch, which returns a refused plan ('editing authority unavailable').
  if (!intentId) throw new Error('room edit identity space is exhausted');
  return intentId;
}
