import {
  boundaryText,
  boundedText,
  closedRecord,
  sha256,
  timestamp,
} from './contract-validation.js';
import type { ExecutionModelRequest } from './execution-target.js';
import type { TaskRoomAttachment } from './project-task-room.js';

export const TASK_ROOM_WORK_VERSION = 'station.task-room-work/v1' as const;

/**
 * Bounds for selected review comments. These equal the matching
 * `TASK_REVIEW_LIMITS` entries; a contract test keeps them in step. They live
 * here so shared work parsing does not load the full review contract.
 */
export const SHARED_REVIEW_SELECTION_LIMITS = Object.freeze({
  eventsPerThread: 200,
  bodyChars: 4000,
});

export const TASK_ROOM_CONTEXT_VERSION =
  'station.task-room-context/v1' as const;
export interface TaskRoomContextReference {
  version: typeof TASK_ROOM_CONTEXT_VERSION;
  digest: string;
}
export interface TaskRoomContextSnapshot extends TaskRoomContextReference {
  title: string;
  description: string;
  documentRevision: string;
  text: string;
}

export interface TaskRoomWorkInput {
  operationId: string;
  agentId: string;
  /** Receiver-owned default engine Agent; profile identity remains agentId. */
  executionAgentId?: string;
  expectedDefinitionFingerprint?: string;
  model?: ExecutionModelRequest;
  prompt: string;
  attachments?: TaskRoomAttachment[];
  context?: TaskRoomContextReference;
  /** The person was told who has the folder and starts beside them anyway. */
  startInBusyFolder?: true;
}

export interface TaskRoomWorkRecord {
  version: typeof TASK_ROOM_WORK_VERSION;
  taskId: string;
  projectId: string;
  taskCreatedAt: string;
  operationId: string;
  // A server-issued Task-scoped display identity, not an account or grant.
  requesterId: string;
  agentId: string;
  /** Receiver-owned default engine Agent; profile identity remains agentId. */
  executionAgentId?: string;
  expectedDefinitionFingerprint?: string;
  modelId?: string;
  /** SHA-256 of canonical JSON options; option values are never retained. */
  modelOptionsDigest?: string;
  prompt: string;
  attachments?: TaskRoomAttachment[];
  sessionId: string;
  createdAt: string;
  state: 'starting' | 'dispatched' | 'indeterminate' | 'refused';
  context?: TaskRoomContextSnapshot;
}

export type TaskRoomWorkList =
  | {
      kind: 'available';
      records: TaskRoomWorkRecord[];
      context?: TaskRoomContextSnapshot | null;
      contextVersion?: typeof TASK_ROOM_CONTEXT_VERSION;
    }
  | { kind: 'refused' };

export type TaskRoomWorkOutcome =
  | { kind: 'recorded'; record: TaskRoomWorkRecord; replayed: boolean }
  | {
      kind: 'refused';
      reason: 'access' | 'conflict' | 'capacity' | 'input' | 'context';
    }
  /** The request surely never reached the agent, so it can be sent again. */
  | TaskRoomWorkNotStarted;

/** The agent that has a Project's folder, and where to find it. */
export interface TaskRoomFolderHolder {
  /** The agent's name. */
  name?: string;
  /** It goes on only after a person says yes or answers. */
  waitsFor?: 'approval' | 'answer';
  /** The requester is the person it waits for. */
  yours?: true;
  place:
    | { kind: 'task'; id: string; title: string }
    | { kind: 'chat'; sessionId: string; title?: string };
}

export type TaskRoomWorkNotStarted =
  | {
      kind: 'refused';
      /** Another agent has the Project's folder. */
      reason: 'folder-busy';
      /** Who has it, when the requester may see that. */
      holder?: TaskRoomFolderHolder;
      /** `startInBusyFolder` would start it; the Project allows that. */
      canStartAnyway?: true;
    }
  /** `own-copy`: the Project gives each agent its own copy of the folder. */
  | { kind: 'refused'; reason: 'own-copy' | 'not-started' };

// Shared Task agents negotiate these independently of personal Task work.
export const TASK_ROOM_SHARED_WORK_VERSION =
  'station.task-room-shared-work/v1' as const;
export const TASK_ROOM_SHARED_CONTEXT_VERSION =
  'station.task-room-shared-context/v1' as const;
export const TASK_ROOM_SHARED_RESULT_VERSION =
  'station.task-room-shared-result/v1' as const;

export interface SharedTaskIdentity {
  projectId: string;
  taskId: string;
  taskCreatedAt: string;
}
export interface SharedThreadRef extends SharedTaskIdentity {
  conversationId: string;
  originSessionId: string;
}
export interface SharedResultRef extends SharedThreadRef {
  version: typeof TASK_ROOM_SHARED_RESULT_VERSION;
  sessionId: string;
  turnId: string;
  sequence: number;
  proposalDigest: string;
  /** SHA-256 of the published UTF-8 markdown, including any truncation notice. */
  contentDigest: string;
}
export interface SharedAnswerAcceptance {
  reference: SharedResultRef;
  approverId: string;
  acceptedAt: string;
}
export interface SharedAnswerDecisions {
  canApprove: boolean;
  accepted: readonly SharedAnswerAcceptance[];
}
export interface SharedContextSelection {
  version: typeof TASK_ROOM_SHARED_CONTEXT_VERSION;
  brief: { documentRevision: string; digest: string };
  results: readonly SharedResultRef[];
}
export interface SharedContextSnapshot {
  version: typeof TASK_ROOM_SHARED_CONTEXT_VERSION;
  digest: string;
  brief: TaskRoomContextSnapshot;
  results: readonly { reference: SharedResultRef; markdown: string }[];
}
export interface SharedReviewSelectionItem {
  readonly threadId: string;
  /** One-based position in the full append-only history, including state changes. */
  readonly ordinal: number;
  readonly body: string;
}

export interface SharedAgentRequest {
  /** Required on new submissions. Earlier v1 journal entries omit this field. */
  expectedDefinitionFingerprint?: string;
  /** Only selected comments on a single exact published answer. */
  review?: readonly SharedReviewSelectionItem[];
  version: typeof TASK_ROOM_SHARED_WORK_VERSION;
  expectedActorId: string;
  taskCreatedAt: string;
  operationId: string;
  agentId: string;
  modelId: string;
  context: SharedContextSelection;
  prompt: string;
  target: { kind: 'new-thread' } | { kind: 'thread'; thread: SharedThreadRef };
}
/** Equality preconditions for a withdrawal; they convey no authority. */
export interface SharedWithdrawalCommand extends SharedTaskIdentity {
  version: typeof TASK_ROOM_SHARED_WORK_VERSION;
  expectedActorId: string;
  operationId: string;
  inputDigest: string;
}
/** Receiver attestation that no acceptance or withdrawal mutation occurred. */
export interface SharedWorkRefusalReply extends SharedWithdrawalCommand {
  kind: 'not-sent';
  reason:
    | 'access'
    | 'input'
    | 'context'
    | 'capacity'
    | 'definition'
    | 'thread'
    | 'conflict'
    | 'unavailable';
}
export type SharedWorkCapability =
  | {
      version: typeof TASK_ROOM_SHARED_WORK_VERSION;
      kind: 'available';
      contextVersion: typeof TASK_ROOM_SHARED_CONTEXT_VERSION;
      resultVersion: typeof TASK_ROOM_SHARED_RESULT_VERSION;
      mode: 'model-only';
      nextTurn: 'durable';
      definitionBinding: 'required';
      agents: readonly {
        agentId: string;
        definitionFingerprint: string;
        modelIds: readonly string[];
      }[];
      context: TaskRoomContextSnapshot | null;
    }
  | {
      version: typeof TASK_ROOM_SHARED_WORK_VERSION;
      kind: 'unavailable';
      reason:
        | 'unsupported'
        | 'access'
        | 'host'
        | 'agent'
        | 'model'
        | 'compute'
        | 'confinement';
    };
export type SharedWorkState =
  | 'waiting'
  | 'placing'
  | 'placed'
  | 'refused'
  | 'withdrawn'
  | 'unconfirmed';
export interface SharedWorkRecord extends SharedTaskIdentity {
  version: typeof TASK_ROOM_SHARED_WORK_VERSION;
  operationId: string;
  requesterId: string;
  expectedActorId: string;
  agentId: string;
  modelId: string;
  inputDigest: string;
  context: SharedContextSnapshot;
  thread: SharedThreadRef;
  target: SharedAgentRequest['target'];
  state: SharedWorkState;
}
export type SharedWorkOutcome =
  | { kind: 'not-sent'; reason: string }
  | { kind: 'accepted'; record: SharedWorkRecord; replayed: boolean }
  | { kind: 'unconfirmed'; operationId: string; intent: SharedAgentRequest };

function sharedObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function closed(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return closedRecord(value, keys) && Object.keys(value).length === keys.length;
}
function sharedText(value: unknown, max: number): value is string {
  return boundaryText(value, max);
}
function digest(value: unknown): value is string {
  return sha256(value);
}
const threadKeys = [
  'projectId',
  'taskId',
  'taskCreatedAt',
  'conversationId',
  'originSessionId',
] as const;
/** Check the identity fields shared by requests, threads and recovery reads. */
export function hasSharedTaskIdentity(
  value: unknown,
): value is SharedTaskIdentity {
  return (
    sharedObject(value) &&
    sharedText(value.projectId, 160) &&
    sharedText(value.taskId, 160) &&
    timestamp(value.taskCreatedAt)
  );
}
function threadFields(value: Record<string, unknown>): boolean {
  return (
    hasSharedTaskIdentity(value) &&
    sharedText(value.conversationId, 160) &&
    sharedText(value.originSessionId, 160)
  );
}
export function isSharedWithdrawalCommand(
  value: unknown,
): value is SharedWithdrawalCommand {
  return (
    closed(value, [
      'version',
      'expectedActorId',
      'projectId',
      'taskId',
      'taskCreatedAt',
      'operationId',
      'inputDigest',
    ]) &&
    value.version === TASK_ROOM_SHARED_WORK_VERSION &&
    sharedText(value.expectedActorId, 512) &&
    hasSharedTaskIdentity(value) &&
    sharedText(value.operationId, 160) &&
    digest(value.inputDigest)
  );
}
export function isSharedWorkRefusalReply(
  value: unknown,
): value is SharedWorkRefusalReply {
  return (
    closed(value, [
      'version',
      'expectedActorId',
      'projectId',
      'taskId',
      'taskCreatedAt',
      'operationId',
      'inputDigest',
      'kind',
      'reason',
    ]) &&
    value.version === TASK_ROOM_SHARED_WORK_VERSION &&
    value.kind === 'not-sent' &&
    (value.reason === 'access' ||
      value.reason === 'input' ||
      value.reason === 'context' ||
      value.reason === 'capacity' ||
      value.reason === 'definition' ||
      value.reason === 'thread' ||
      value.reason === 'conflict' ||
      value.reason === 'unavailable') &&
    sharedText(value.expectedActorId, 512) &&
    hasSharedTaskIdentity(value) &&
    sharedText(value.operationId, 160) &&
    digest(value.inputDigest)
  );
}
export function isSharedThreadRef(value: unknown): value is SharedThreadRef {
  return closed(value, threadKeys) && threadFields(value);
}
export function isSharedResultRef(value: unknown): value is SharedResultRef {
  return (
    closed(value, [
      ...threadKeys,
      'version',
      'sessionId',
      'turnId',
      'sequence',
      'proposalDigest',
      'contentDigest',
    ]) &&
    threadFields(value) &&
    value.version === TASK_ROOM_SHARED_RESULT_VERSION &&
    sharedText(value.sessionId, 160) &&
    sharedText(value.turnId, 160) &&
    Number.isSafeInteger(value.sequence) &&
    typeof value.sequence === 'number' &&
    value.sequence > 0 &&
    digest(value.proposalDigest) &&
    digest(value.contentDigest)
  );
}
export function isSharedAnswerAcceptance(
  value: unknown,
): value is SharedAnswerAcceptance {
  return (
    closed(value, ['reference', 'approverId', 'acceptedAt']) &&
    isSharedResultRef(value.reference) &&
    sharedText(value.approverId, 256) &&
    timestamp(value.acceptedAt)
  );
}
export function isSharedContextSelection(
  value: unknown,
): value is SharedContextSelection {
  return (
    closed(value, ['version', 'brief', 'results']) &&
    value.version === TASK_ROOM_SHARED_CONTEXT_VERSION &&
    closed(value.brief, ['documentRevision', 'digest']) &&
    sharedText(value.brief.documentRevision, 256) &&
    digest(value.brief.digest) &&
    Array.isArray(value.results) &&
    value.results.length <= 160 &&
    value.results.every(isSharedResultRef)
  );
}
export function sharedReviewSelectionText(value: unknown): string | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 8) return;
  const seen = new Set<string>();
  const lines = ['Selected review comments:'];
  for (const item of value) {
    if (
      !closed(item, ['threadId', 'ordinal', 'body']) ||
      typeof item.threadId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        item.threadId,
      ) ||
      typeof item.ordinal !== 'number' ||
      !Number.isSafeInteger(item.ordinal) ||
      item.ordinal < 1 ||
      item.ordinal > SHARED_REVIEW_SELECTION_LIMITS.eventsPerThread ||
      !boundedText(item.body, SHARED_REVIEW_SELECTION_LIMITS.bodyChars) ||
      !item.body.trim()
    )
      return;
    const key = item.threadId + ':' + item.ordinal;
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(lines.length + '. ' + JSON.stringify(item.body));
  }
  const text = lines.join('\n');
  return new TextEncoder().encode(text).length <= 8192 ? text : undefined;
}

export function isSharedAgentRequest(
  value: unknown,
): value is SharedAgentRequest {
  if (
    !sharedObject(value) ||
    !closed(value, [
      ...('review' in value ? ['review'] : []),
      ...('expectedDefinitionFingerprint' in value
        ? ['expectedDefinitionFingerprint']
        : []),
      'version',
      'expectedActorId',
      'taskCreatedAt',
      'operationId',
      'agentId',
      'modelId',
      'context',
      'prompt',
      'target',
    ]) ||
    value.version !== TASK_ROOM_SHARED_WORK_VERSION ||
    !sharedText(value.expectedActorId, 512) ||
    !timestamp(value.taskCreatedAt) ||
    !sharedText(value.operationId, 160) ||
    !sharedText(value.agentId, 160) ||
    ('expectedDefinitionFingerprint' in value &&
      (typeof value.expectedDefinitionFingerprint !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(value.expectedDefinitionFingerprint))) ||
    !sharedText(value.modelId, 512) ||
    !boundedText(value.prompt, 12000) ||
    !isSharedContextSelection(value.context)
  )
    return false;
  if (!sharedObject(value.target)) return false;
  if (value.target.kind === 'new-thread')
    return !('review' in value) && closed(value.target, ['kind']);
  if ('review' in value) {
    const [answer] = value.context.results;
    const thread = value.target.thread;
    if (
      !sharedReviewSelectionText(value.review) ||
      value.context.results.length !== 1 ||
      !answer ||
      !isSharedThreadRef(thread) ||
      threadKeys.some((key) => answer[key] !== thread[key])
    )
      return false;
  }
  return (
    value.target.kind === 'thread' &&
    closed(value.target, ['kind', 'thread']) &&
    isSharedThreadRef(value.target.thread) &&
    value.target.thread.taskCreatedAt === value.taskCreatedAt
  );
}
