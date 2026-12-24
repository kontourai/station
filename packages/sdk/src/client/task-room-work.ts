import { isTaskRoomAttachments } from '@kontourai/station-contracts/project-task-room';
import {
  hasSharedTaskIdentity,
  isSharedAgentRequest,
  isSharedAnswerAcceptance,
  isSharedResultRef,
  isSharedThreadRef,
  isSharedWithdrawalCommand,
  isSharedWorkRefusalReply,
  type SharedAgentRequest,
  type SharedAnswerAcceptance,
  type SharedAnswerDecisions,
  type SharedContextSnapshot,
  type SharedResultRef,
  type SharedTaskIdentity,
  type SharedWithdrawalCommand,
  type SharedWorkCapability,
  type SharedWorkOutcome,
  type SharedWorkRecord,
  TASK_ROOM_CONTEXT_VERSION,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
  TASK_ROOM_WORK_VERSION,
  type TaskRoomContextSnapshot,
  type TaskRoomFolderHolder,
  type TaskRoomWorkInput,
  type TaskRoomWorkList,
  type TaskRoomWorkOutcome,
  type TaskRoomWorkRecord,
} from '@kontourai/station-contracts/task-room-work';
import { envelopeError } from './api-error-message';
import {
  type ApiRequestScope,
  type ClientRequestOptions,
  getJson,
  mutateJson,
} from './http';

/** Stable option identity shared by the request sender and durable reservation owner. */
export async function taskRoomModelOptionsDigest(
  options: unknown,
): Promise<string> {
  const canonical = JSON.stringify(options, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        )
      : value,
  );
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export class TaskRoomWorkProtocolError extends Error {}
export class TaskRoomWorkNotSentError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function contextSnapshot(value: unknown): value is TaskRoomContextSnapshot {
  return (
    object(value) &&
    value.version === TASK_ROOM_CONTEXT_VERSION &&
    typeof value.digest === 'string' &&
    /^[0-9a-f]{64}$/.test(value.digest) &&
    typeof value.title === 'string' &&
    value.title.length > 0 &&
    value.title.length <= 512 &&
    typeof value.description === 'string' &&
    value.description.length <= 12000 &&
    typeof value.documentRevision === 'string' &&
    value.documentRevision.length > 0 &&
    value.documentRevision.length <= 256 &&
    typeof value.text === 'string' &&
    value.text.length <= 16000
  );
}

function workRecord(
  value: unknown,
  taskId: string,
): value is TaskRoomWorkRecord {
  if (!object(value)) return false;
  return (
    (value.attachments === undefined ||
      isTaskRoomAttachments(value.attachments)) &&
    value.version === TASK_ROOM_WORK_VERSION &&
    value.taskId === taskId &&
    (value.expectedDefinitionFingerprint === undefined ||
      (typeof value.expectedDefinitionFingerprint === 'string' &&
        /^sha256:[0-9a-f]{64}$/.test(value.expectedDefinitionFingerprint))) &&
    (value.modelId === undefined ||
      (typeof value.modelId === 'string' &&
        value.modelId.length > 0 &&
        value.modelId.length <= 512)) &&
    (value.modelOptionsDigest === undefined ||
      (typeof value.modelOptionsDigest === 'string' &&
        /^[0-9a-f]{64}$/.test(value.modelOptionsDigest))) &&
    (value.executionAgentId === undefined ||
      (typeof value.executionAgentId === 'string' &&
        value.executionAgentId.length > 0 &&
        value.executionAgentId.length <= 64)) &&
    (value.context === undefined || contextSnapshot(value.context)) &&
    [
      'projectId',
      'taskCreatedAt',
      'operationId',
      'requesterId',
      'agentId',
      'prompt',
      'sessionId',
      'createdAt',
    ].every((key) => typeof value[key] === 'string' && value[key].length > 0) &&
    typeof value.state === 'string' &&
    ['starting', 'dispatched', 'indeterminate', 'refused'].includes(value.state)
  );
}

function folderHolder(value: unknown): value is TaskRoomFolderHolder {
  if (!object(value) || !object(value.place)) return false;
  const { kind, id, sessionId, title } = value.place;
  return (
    (value.name === undefined || typeof value.name === 'string') &&
    (value.waitsFor === undefined ||
      value.waitsFor === 'approval' ||
      value.waitsFor === 'answer') &&
    (value.yours === undefined || value.yours === true) &&
    ((kind === 'task' && typeof id === 'string' && typeof title === 'string') ||
      (kind === 'chat' &&
        typeof sessionId === 'string' &&
        (title === undefined || typeof title === 'string')))
  );
}

/**
 * A refusal the caller can act on: the agent was never reached, or Station
 * already has this operation with other content (`conflict`). Anything else is
 * unsure.
 */
function knownRefusal(
  value: unknown,
): Extract<TaskRoomWorkOutcome, { kind: 'refused' }> | undefined {
  if (!object(value) || value.kind !== 'refused') return undefined;
  const { reason, holder } = value;
  if (
    reason === 'conflict' ||
    reason === 'capacity' ||
    reason === 'input' ||
    reason === 'own-copy' ||
    reason === 'not-started'
  )
    return { kind: 'refused', reason };
  if (reason !== 'folder-busy') return undefined;
  return {
    kind: 'refused',
    reason,
    ...(folderHolder(holder) ? { holder } : {}),
    ...(value.canStartAnyway === true ? { canStartAnyway: true as const } : {}),
  };
}

async function data(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  if (!response.ok || !object(body) || body.success !== true)
    throw envelopeError(response, body, 'Task agent request is unavailable.');
  return body.data;
}

/** A successful, versioned read is required before sending the additive create field. */
export async function fetchTaskRoomAgentRequests(
  apiBase: string,
  taskId: string,
  options?: ClientRequestOptions,
): Promise<Extract<TaskRoomWorkList, { kind: 'available' }>> {
  const value = await data(
    await getJson(
      `${apiBase}/api/tasks/${encodeURIComponent(taskId)}/room/agent-requests`,
      options,
    ),
  );
  if (
    !object(value) ||
    value.version !== TASK_ROOM_WORK_VERSION ||
    value.kind !== 'available' ||
    !Array.isArray(value.records) ||
    !value.records.every((record) => workRecord(record, taskId))
  )
    throw new TaskRoomWorkProtocolError(
      'This Station does not support Task agent requests.',
    );
  if (
    value.contextVersion !== undefined &&
    (value.contextVersion !== TASK_ROOM_CONTEXT_VERSION ||
      (value.context !== null && !contextSnapshot(value.context)))
  )
    throw new TaskRoomWorkProtocolError('Task brief context is unavailable.');
  return {
    kind: 'available',
    records: value.records,
    ...(value.contextVersion === TASK_ROOM_CONTEXT_VERSION
      ? {
          contextVersion: TASK_ROOM_CONTEXT_VERSION,
          context: contextSnapshot(value.context) ? value.context : null,
        }
      : {}),
  };
}

export async function submitTaskRoomAgentRequest(
  apiBase: string,
  taskId: string,
  projectSlug: string,
  taskCreatedAt: string,
  input: TaskRoomWorkInput,
  options?: ClientRequestOptions,
): Promise<TaskRoomWorkOutcome> {
  if (input.expectedDefinitionFingerprint && !input.executionAgentId)
    throw new TaskRoomWorkNotSentError(
      'A verified Agent definition requires an explicit execution binding. Nothing was sent.',
    );
  const modelId = input.model?.override?.trim() || undefined;
  const modelOptionsDigest =
    input.model?.options === undefined
      ? undefined
      : await taskRoomModelOptionsDigest(input.model.options);
  try {
    const supported = await fetchTaskRoomAgentRequests(
      apiBase,
      taskId,
      options,
    );
    if (input.context && supported.contextVersion !== TASK_ROOM_CONTEXT_VERSION)
      throw new TaskRoomWorkProtocolError(
        'This Station does not support saved Task briefs.',
      );
  } catch (cause) {
    throw new TaskRoomWorkNotSentError(
      'Task agent requests are unavailable. Nothing was sent.',
      cause,
    );
  }
  const response = await mutateJson(
    `${apiBase}/api/orchestration/delegations`,
    'POST',
    options,
    {
      prompt: input.prompt,
      clientTurnId: input.operationId,
      target: {
        environment: { kind: 'current' },
        agent: input.executionAgentId
          ? {
              kind: 'agent-execution-override',
              agent: input.agentId,
              executionAgent: input.executionAgentId,
              ...(input.expectedDefinitionFingerprint
                ? {
                    expectedDefinitionFingerprint:
                      input.expectedDefinitionFingerprint,
                  }
                : {}),
            }
          : input.agentId,
        ...(input.model ? { model: input.model } : {}),
        workspace: { kind: 'project', projectSlug },
      },
      taskRoomRequest: {
        taskId,
        taskCreatedAt,
        operationId: input.operationId,
        ...(input.attachments?.length
          ? { attachments: input.attachments }
          : {}),
        ...(input.context ? { context: input.context } : {}),
        ...(input.startInBusyFolder ? { startInBusyFolder: true } : {}),
      },
    },
  );
  const acknowledgement: unknown = await response.json();
  if (
    response.status === 409 &&
    object(acknowledgement) &&
    acknowledgement.success === false &&
    acknowledgement.code === 'task_room_attachments_unavailable'
  )
    throw new TaskRoomWorkNotSentError(
      'Task attachments are unavailable. Choose the files again. Nothing was sent.',
    );
  if (
    input.context &&
    response.status === 409 &&
    object(acknowledgement) &&
    acknowledgement.success === false &&
    object(acknowledgement.data) &&
    acknowledgement.data.kind === 'refused' &&
    acknowledgement.data.reason === 'context'
  )
    throw new TaskRoomWorkNotSentError(
      'The Task brief changed or is unavailable. Refresh the brief before sending. Nothing was sent.',
    );
  const refusal =
    response.status === 409 && object(acknowledgement)
      ? knownRefusal(acknowledgement.data)
      : undefined;
  if (refusal) return refusal;
  if (
    !response.ok ||
    !object(acknowledgement) ||
    acknowledgement.success !== true
  )
    throw envelopeError(
      response,
      acknowledgement,
      'Task agent request is unavailable.',
    );
  const value = acknowledgement.data;
  if (
    object(value) &&
    value.kind === 'recorded' &&
    typeof value.replayed === 'boolean' &&
    workRecord(value.record, taskId) &&
    value.record.operationId === input.operationId &&
    value.record.agentId === input.agentId &&
    value.record.executionAgentId === input.executionAgentId &&
    value.record.expectedDefinitionFingerprint ===
      input.expectedDefinitionFingerprint &&
    value.record.modelId === modelId &&
    value.record.modelOptionsDigest === modelOptionsDigest &&
    (value.record.attachments ?? []).length ===
      (input.attachments ?? []).length &&
    (value.record.attachments ?? []).every((attachment, index) => {
      const other = input.attachments?.[index];
      return (
        other &&
        attachment.id === other.id &&
        attachment.kind === other.kind &&
        attachment.name === other.name &&
        attachment.mimeType === other.mimeType &&
        attachment.size === other.size
      );
    }) &&
    value.record.prompt === input.prompt.trim() &&
    value.record.taskCreatedAt === taskCreatedAt &&
    value.record.context?.digest === input.context?.digest
  )
    return { kind: 'recorded', record: value.record, replayed: value.replayed };
  if (
    object(value) &&
    value.kind === 'refused' &&
    (value.reason === 'access' ||
      value.reason === 'conflict' ||
      value.reason === 'capacity' ||
      value.reason === 'input')
  )
    return { kind: 'refused', reason: value.reason };
  throw new TaskRoomWorkProtocolError(
    'Agent request acknowledgement is unavailable. Check requests before retrying.',
  );
}

type SharedWorkAccess = {
  /** The publication the caller reviewed, retained for lookup and retries. */
  shareId: string;
  isCurrent: () => boolean;
};

export type SharedWorkRequestOptions = SharedWorkAccess &
  (
    | (ClientRequestOptions & {
        requestScope: ApiRequestScope;
        authentication?: 'required';
      })
    | {
        /** Account entry uses the signed-in browser on the host's own origin. */
        authentication: 'omit';
        signal?: AbortSignal;
        timeoutMs?: number | null;
        requestScope?: never;
        headers?: never;
        credential?: never;
        credentialOrigin?: never;
        requireCredential?: never;
      }
  );

const publicationId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function captureSharedOptions(
  apiBase: string,
  options: SharedWorkRequestOptions,
): (SharedWorkRequestOptions & { redirect?: 'error' }) | undefined {
  const { shareId, isCurrent, signal } = options;
  if (
    typeof shareId !== 'string' ||
    !publicationId.test(shareId) ||
    !isCurrent()
  )
    return;
  if (options.authentication === 'omit') {
    const browser = (
      globalThis as { window?: { location?: { origin?: string } } }
    ).window;
    if (
      browser?.location?.origin !== apiBase ||
      !/^https?:\/\//.test(apiBase) ||
      options.requestScope !== undefined ||
      options.headers !== undefined ||
      options.credential !== undefined ||
      options.credentialOrigin !== undefined ||
      options.requireCredential !== undefined
    )
      return;
    return {
      authentication: 'omit',
      redirect: 'error',
      shareId,
      isCurrent,
      signal,
      timeoutMs: options.timeoutMs,
    };
  }
  if (options.requestScope?.apiBase !== apiBase) return;
  return {
    ...options,
    shareId,
    isCurrent,
    signal,
    headers: options.headers ? { ...options.headers } : undefined,
    requestScope: { apiBase, authorityKey: options.requestScope.authorityKey },
  };
}
function sharedReadOptions(
  apiBase: string,
  callerOptions: SharedWorkRequestOptions,
) {
  const options = captureSharedOptions(apiBase, callerOptions);
  if (!options)
    throw new TaskRoomWorkProtocolError(
      'Reopen the shared Task to verify your access.',
    );
  return options;
}
const unavailable = (): SharedWorkCapability => ({
  version: TASK_ROOM_SHARED_WORK_VERSION,
  kind: 'unavailable',
  reason: 'unsupported',
});
function sharedPath(
  apiBase: string,
  taskId: string,
  shareId: string,
  suffix = '',
) {
  const query = new URLSearchParams({ share: shareId });
  return `${apiBase}/api/tasks/${encodeURIComponent(taskId)}/room/agent-requests/shared${suffix}?${query}`;
}
const sharedDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const sharedText = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  value.trim() === value &&
  !/(?:\p{Cc}|\p{Cf}|\p{Cs}|\u034f)/u.test(value);
const keys = (
  value: unknown,
  names: readonly string[],
): value is Record<string, unknown> =>
  object(value) &&
  Object.keys(value).length === names.length &&
  names.every((name) => Object.keys(value).includes(name));
const same = (left: unknown, right: unknown) =>
  JSON.stringify(left, canonicalOrder) ===
  JSON.stringify(right, canonicalOrder);
function canonicalOrder(_key: string, value: unknown): unknown {
  return object(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      )
    : value;
}
function sameTask(
  value: SharedTaskIdentity,
  scope: SharedTaskIdentity,
): boolean {
  return (
    value.projectId === scope.projectId &&
    value.taskId === scope.taskId &&
    value.taskCreatedAt === scope.taskCreatedAt
  );
}
function sharedBrief(value: unknown): value is TaskRoomContextSnapshot {
  return (
    keys(value, [
      'version',
      'digest',
      'title',
      'description',
      'documentRevision',
      'text',
    ]) && contextSnapshot(value)
  );
}
function sharedSnapshot(
  value: unknown,
  scope: SharedTaskIdentity,
): value is SharedContextSnapshot {
  return (
    keys(value, ['version', 'digest', 'brief', 'results']) &&
    value.version === TASK_ROOM_SHARED_CONTEXT_VERSION &&
    sharedDigest(value.digest) &&
    sharedBrief(value.brief) &&
    Array.isArray(value.results) &&
    value.results.length <= 160 &&
    value.results.every(
      (item) =>
        keys(item, ['reference', 'markdown']) &&
        isSharedResultRef(item.reference) &&
        sameTask(item.reference, scope) &&
        typeof item.markdown === 'string',
    )
  );
}
async function publishedDigest(markdown: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(markdown),
  );
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
async function snapshotContentMatches(
  snapshot: SharedContextSnapshot,
  scope: SharedTaskIdentity,
): Promise<boolean> {
  const brief = snapshot.brief;
  const source = JSON.stringify([
    TASK_ROOM_CONTEXT_VERSION,
    scope.projectId,
    scope.taskId,
    scope.taskCreatedAt,
    brief.title,
    brief.description,
    brief.documentRevision,
    brief.text,
  ]);
  if ((await publishedDigest(source)) !== brief.digest) return false;
  for (const result of snapshot.results) {
    if (
      (await publishedDigest(result.markdown)) !==
      result.reference.contentDigest
    )
      return false;
  }
  return true;
}
function sharedRecordShape(
  value: unknown,
  scope: SharedTaskIdentity,
): value is SharedWorkRecord {
  return (
    keys(value, [
      'version',
      'projectId',
      'taskId',
      'taskCreatedAt',
      'operationId',
      'requesterId',
      'expectedActorId',
      'agentId',
      'modelId',
      'inputDigest',
      'context',
      'thread',
      'target',
      'state',
    ]) &&
    value.version === TASK_ROOM_SHARED_WORK_VERSION &&
    value.projectId === scope.projectId &&
    value.taskId === scope.taskId &&
    value.taskCreatedAt === scope.taskCreatedAt &&
    sharedText(value.operationId, 160) &&
    sharedText(value.requesterId, 512) &&
    sharedText(value.expectedActorId, 512) &&
    sharedText(value.agentId, 160) &&
    sharedText(value.modelId, 512) &&
    sharedDigest(value.inputDigest) &&
    isSharedThreadRef(value.thread) &&
    sameTask(value.thread, scope) &&
    (same(value.target, { kind: 'new-thread' }) ||
      same(value.target, { kind: 'thread', thread: value.thread })) &&
    sharedSnapshot(value.context, scope) &&
    typeof value.state === 'string' &&
    [
      'waiting',
      'placing',
      'placed',
      'refused',
      'withdrawn',
      'unconfirmed',
    ].includes(value.state)
  );
}
function sharedRecord(
  value: unknown,
  scope: SharedTaskIdentity,
  input: SharedAgentRequest,
  inputDigest: string,
): value is SharedWorkRecord {
  return (
    sharedRecordShape(value, scope) &&
    value.operationId === input.operationId &&
    value.expectedActorId === input.expectedActorId &&
    value.agentId === input.agentId &&
    value.modelId === input.modelId &&
    value.inputDigest === inputDigest &&
    same(value.target, input.target) &&
    value.context.brief.digest === input.context.brief.digest &&
    value.context.brief.documentRevision ===
      input.context.brief.documentRevision &&
    same(
      value.context.results.map((item) => item.reference),
      input.context.results,
    )
  );
}
type AvailableSharedCapability = Extract<
  SharedWorkCapability,
  { kind: 'available' }
>;
type UnavailableReason = Extract<
  SharedWorkCapability,
  { kind: 'unavailable' }
>['reason'];

function isUnavailableReason(value: unknown): value is UnavailableReason {
  return (
    value === 'unsupported' ||
    value === 'access' ||
    value === 'host' ||
    value === 'agent' ||
    value === 'model' ||
    value === 'compute' ||
    value === 'confinement'
  );
}
function isSharedCapabilityAgent(
  value: unknown,
): value is AvailableSharedCapability['agents'][number] {
  return (
    keys(value, ['agentId', 'definitionFingerprint', 'modelIds']) &&
    sharedText(value.agentId, 160) &&
    typeof value.definitionFingerprint === 'string' &&
    /^sha256:[0-9a-f]{64}$/.test(value.definitionFingerprint) &&
    Array.isArray(value.modelIds) &&
    value.modelIds.length > 0 &&
    value.modelIds.length <= 160 &&
    value.modelIds.every((id) => sharedText(id, 512)) &&
    new Set(value.modelIds).size === value.modelIds.length
  );
}
function isAvailableSharedCapability(
  value: unknown,
): value is AvailableSharedCapability {
  return (
    keys(value, [
      'version',
      'kind',
      'contextVersion',
      'resultVersion',
      'mode',
      'nextTurn',
      'definitionBinding',
      'agents',
      'context',
    ]) &&
    value.version === TASK_ROOM_SHARED_WORK_VERSION &&
    value.kind === 'available' &&
    value.contextVersion === TASK_ROOM_SHARED_CONTEXT_VERSION &&
    value.resultVersion === TASK_ROOM_SHARED_RESULT_VERSION &&
    value.mode === 'model-only' &&
    value.nextTurn === 'durable' &&
    value.definitionBinding === 'required' &&
    Array.isArray(value.agents) &&
    value.agents.length <= 160 &&
    value.agents.every(isSharedCapabilityAgent) &&
    (value.context === null || sharedBrief(value.context))
  );
}
function decodeSharedCapability(value: unknown): SharedWorkCapability {
  if (
    keys(value, ['version', 'kind', 'reason']) &&
    value.version === TASK_ROOM_SHARED_WORK_VERSION &&
    value.kind === 'unavailable' &&
    isUnavailableReason(value.reason)
  )
    return {
      version: TASK_ROOM_SHARED_WORK_VERSION,
      kind: 'unavailable',
      reason: value.reason,
    };
  if (isAvailableSharedCapability(value))
    return {
      version: TASK_ROOM_SHARED_WORK_VERSION,
      kind: 'available',
      contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
      resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
      mode: 'model-only',
      nextTurn: 'durable',
      definitionBinding: 'required',
      agents: value.agents,
      context: value.context,
    };
  return unavailable();
}
function sharedIntentMatchesTask(
  input: SharedAgentRequest,
  scope: SharedTaskIdentity,
): boolean {
  return (
    isSharedAgentRequest(input) &&
    input.taskCreatedAt === scope.taskCreatedAt &&
    !input.context.results.some((ref) => !sameTask(ref, scope)) &&
    (input.target.kind !== 'thread' || sameTask(input.target.thread, scope))
  );
}
async function sharedAcknowledgement(
  value: unknown,
  task: SharedTaskIdentity,
  intent: SharedAgentRequest,
  inputDigest: string,
): Promise<
  Extract<SharedWorkOutcome, { kind: 'accepted' | 'not-sent' }> | undefined
> {
  if (
    isSharedWorkRefusalReply(value) &&
    value.expectedActorId === intent.expectedActorId &&
    value.projectId === task.projectId &&
    value.taskId === task.taskId &&
    value.taskCreatedAt === task.taskCreatedAt &&
    value.operationId === intent.operationId &&
    value.inputDigest === inputDigest
  )
    return { kind: 'not-sent', reason: value.reason };
  if (
    keys(value, ['kind', 'record', 'replayed']) &&
    value.kind === 'accepted' &&
    typeof value.replayed === 'boolean' &&
    sharedRecord(value.record, task, intent, inputDigest) &&
    (await snapshotContentMatches(value.record.context, task))
  )
    return { kind: 'accepted', record: value.record, replayed: value.replayed };
  return undefined;
}
export async function fetchSharedTaskRoomCapabilities(
  apiBase: string,
  taskId: string,
  callerOptions: SharedWorkRequestOptions,
): Promise<SharedWorkCapability> {
  const options = sharedReadOptions(apiBase, callerOptions);
  let response: Response;
  try {
    response = await getJson(
      sharedPath(apiBase, taskId, options.shareId, '-capabilities'),
      options,
    );
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return unavailable();
  }
  if (response.status === 404) return unavailable();
  let value: unknown;
  try {
    value = await data(response);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return unavailable();
  }
  if (!options.isCurrent())
    throw new TaskRoomWorkProtocolError('Task request connection changed.');
  return decodeSharedCapability(value);
}
export async function submitSharedTaskRoomAgentRequest(
  apiBase: string,
  scope: SharedTaskIdentity,
  input: SharedAgentRequest,
  callerOptions: SharedWorkRequestOptions,
): Promise<SharedWorkOutcome> {
  const options = captureSharedOptions(apiBase, callerOptions);
  if (!options) return { kind: 'not-sent', reason: 'authority' };
  if (!sharedIntentMatchesTask(input, scope))
    return { kind: 'not-sent', reason: 'input' };
  const intent = structuredClone(input);
  const task = { ...scope };
  const capability = await fetchSharedTaskRoomCapabilities(
    apiBase,
    task.taskId,
    options,
  );
  if (
    capability.kind !== 'available' ||
    !capability.agents.some(
      (agent) =>
        agent.agentId === intent.agentId &&
        agent.definitionFingerprint === intent.expectedDefinitionFingerprint &&
        agent.modelIds.includes(intent.modelId),
    )
  )
    return { kind: 'not-sent', reason: 'unavailable' };
  if (options.signal?.aborted) throw options.signal.reason;
  const inputDigest = await taskRoomModelOptionsDigest(intent);
  if (!options.isCurrent()) return { kind: 'not-sent', reason: 'authority' };
  try {
    const response = await mutateJson(
      sharedPath(apiBase, task.taskId, options.shareId),
      'POST',
      options,
      intent,
    );
    const value = await data(response);
    if (options.isCurrent()) {
      const acknowledgement = await sharedAcknowledgement(
        value,
        task,
        intent,
        inputDigest,
      );
      if (acknowledgement && options.isCurrent()) return acknowledgement;
    }
  } catch {
    // Once dispatch begins, failure or cancellation does not prove non-acceptance.
  }
  return { kind: 'unconfirmed', operationId: intent.operationId, intent };
}
function checkSharedRead(options: SharedWorkRequestOptions) {
  if (options.signal?.aborted) throw options.signal.reason;
  if (!options.isCurrent())
    throw new TaskRoomWorkProtocolError('Task request connection changed.');
}

async function sharedRequestRecords(
  apiBase: string,
  task: SharedTaskIdentity,
  options: SharedWorkRequestOptions,
): Promise<readonly unknown[]> {
  checkSharedRead(options);
  const value = await data(
    await getJson(sharedPath(apiBase, task.taskId, options.shareId), options),
  );
  if (
    !keys(value, ['version', 'records']) ||
    value.version !== TASK_ROOM_SHARED_WORK_VERSION ||
    !Array.isArray(value.records)
  )
    throw new TaskRoomWorkProtocolError('Invalid shared request records.');
  checkSharedRead(options);
  return value.records;
}

export async function fetchSharedTaskRoomRequests(
  apiBase: string,
  scope: SharedTaskIdentity,
  input: SharedAgentRequest,
  callerOptions: SharedWorkRequestOptions,
): Promise<readonly SharedWorkRecord[]> {
  const options = sharedReadOptions(apiBase, callerOptions);
  if (
    !isSharedAgentRequest(input) ||
    input.taskCreatedAt !== scope.taskCreatedAt
  )
    throw new TaskRoomWorkProtocolError('Invalid shared request.');
  const intent = structuredClone(input);
  const task = { ...scope };
  const inputDigest = await taskRoomModelOptionsDigest(intent);
  const records = await sharedRequestRecords(apiBase, task, options);
  const matches: SharedWorkRecord[] = [];
  for (const record of records) {
    if (!object(record) || !sharedText(record.operationId, 160))
      throw new TaskRoomWorkProtocolError('Invalid shared request record.');
    if (record.operationId !== intent.operationId) continue;
    if (
      !sharedRecord(record, task, intent, inputDigest) ||
      !(await snapshotContentMatches(record.context, task))
    )
      throw new TaskRoomWorkProtocolError('Invalid shared request record.');
    matches.push(record);
  }
  if (!options.isCurrent())
    throw new TaskRoomWorkProtocolError('Task request connection changed.');
  return matches;
}
function withdrawalCommand(
  task: SharedTaskIdentity,
  expectedActorId: string,
  operationId: string,
  inputDigest: string,
): SharedWithdrawalCommand {
  return {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId,
    projectId: task.projectId,
    taskId: task.taskId,
    taskCreatedAt: task.taskCreatedAt,
    operationId,
    inputDigest,
  };
}

async function sendWithdrawal(
  apiBase: string,
  command: SharedWithdrawalCommand,
  options: SharedWorkRequestOptions,
) {
  return data(
    await mutateJson(
      sharedPath(
        apiBase,
        command.taskId,
        options.shareId,
        `/${encodeURIComponent(command.operationId)}`,
      ),
      'DELETE',
      options,
      command,
    ),
  );
}

export async function withdrawSharedTaskRoomRequest(
  apiBase: string,
  scope: SharedTaskIdentity,
  input: SharedAgentRequest,
  callerOptions: SharedWorkRequestOptions,
): Promise<SharedWorkOutcome> {
  const options = captureSharedOptions(apiBase, callerOptions);
  if (!options) return { kind: 'not-sent', reason: 'authority' };
  if (!sharedIntentMatchesTask(input, scope))
    return { kind: 'not-sent', reason: 'input' };
  if (options.signal?.aborted) throw options.signal.reason;
  const intent = structuredClone(input);
  const task = { ...scope };
  const inputDigest = await taskRoomModelOptionsDigest(intent);
  const command = withdrawalCommand(
    task,
    intent.expectedActorId,
    intent.operationId,
    inputDigest,
  );
  if (!isSharedWithdrawalCommand(command))
    return { kind: 'not-sent', reason: 'input' };
  if (!options.isCurrent()) return { kind: 'not-sent', reason: 'authority' };
  try {
    const value = await sendWithdrawal(apiBase, command, options);
    const acknowledgement = await sharedAcknowledgement(
      value,
      task,
      intent,
      inputDigest,
    );
    if (acknowledgement && options.isCurrent()) return acknowledgement;
  } catch {
    // A dispatched withdrawal can settle even if its response is lost.
  }
  return {
    kind: 'unconfirmed',
    operationId: intent.operationId,
    intent,
  };
}
/** A status read is never a request to resend the original prompt. */
export interface PendingSharedTaskRoomRequest extends SharedWithdrawalCommand {
  shareId: string;
  agentId: string;
  modelId: string;
  state: 'waiting' | 'placing' | 'unconfirmed';
  /** A single verified source in the target thread, or just the destination kind. */
  target: 'new-thread' | 'thread' | SharedResultRef;
}

function pendingTarget(
  record: SharedWorkRecord,
): PendingSharedTaskRoomRequest['target'] {
  if (record.target.kind === 'new-thread') return 'new-thread';
  const { results } = record.context;
  const source = results.length === 1 ? results[0].reference : undefined;
  return source &&
    source.conversationId === record.thread.conversationId &&
    source.originSessionId === record.thread.originSessionId
    ? source
    : 'thread';
}

async function pendingSharedRequests(
  apiBase: string,
  task: SharedTaskIdentity,
  expectedActorId: string,
  options: SharedWorkRequestOptions,
) {
  if (!sharedText(expectedActorId, 512) || !hasSharedTaskIdentity(task))
    throw new TaskRoomWorkProtocolError('Invalid shared request scope.');
  const records = await sharedRequestRecords(apiBase, task, options);
  const seen = new Set<string>();
  const pending: {
    status: PendingSharedTaskRoomRequest;
    record: SharedWorkRecord;
  }[] = [];
  for (const record of records) {
    checkSharedRead(options);
    if (
      !sharedRecordShape(record, task) ||
      record.expectedActorId !== expectedActorId ||
      record.requesterId !== expectedActorId ||
      seen.has(record.operationId)
    )
      throw new TaskRoomWorkProtocolError('Invalid shared request record.');
    seen.add(record.operationId);
    const { state, operationId, inputDigest, agentId, modelId } = record;
    if (state !== 'waiting' && state !== 'placing' && state !== 'unconfirmed')
      continue;
    const { version, brief, results, digest } = record.context;
    if (
      !(await snapshotContentMatches(record.context, task)) ||
      (await taskRoomModelOptionsDigest({ version, brief, results })) !== digest
    )
      throw new TaskRoomWorkProtocolError('Invalid shared request context.');
    pending.push({
      status: {
        ...withdrawalCommand(task, expectedActorId, operationId, inputDigest),
        shareId: options.shareId,
        agentId,
        modelId,
        state,
        target: pendingTarget(record),
      },
      record,
    });
  }
  checkSharedRead(options);
  return pending;
}

/** Recover incomplete work for this account, Device and publication after reopening. */
export async function fetchPendingSharedTaskRoomRequests(
  apiBase: string,
  scope: SharedTaskIdentity,
  expectedActorId: string,
  callerOptions: SharedWorkRequestOptions,
): Promise<readonly PendingSharedTaskRoomRequest[]> {
  const options = sharedReadOptions(apiBase, callerOptions);
  const pending = await pendingSharedRequests(
    apiBase,
    { ...scope },
    expectedActorId,
    options,
  );
  checkSharedRead(options);
  return pending.map(({ status }) => status);
}

export async function withdrawPendingSharedTaskRoomRequest(
  apiBase: string,
  scope: SharedTaskIdentity,
  expectedActorId: string,
  selection: PendingSharedTaskRoomRequest,
  callerOptions: SharedWorkRequestOptions,
): Promise<
  { kind: 'withdrawn' } | { kind: 'not-sent' } | { kind: 'unconfirmed' }
> {
  const options = captureSharedOptions(apiBase, callerOptions);
  if (
    !options ||
    !object(selection) ||
    selection.version !== TASK_ROOM_SHARED_WORK_VERSION ||
    selection.state !== 'waiting' ||
    selection.expectedActorId !== expectedActorId ||
    selection.shareId !== options.shareId ||
    !sameTask(selection, scope)
  )
    return { kind: 'not-sent' };
  const task = { ...scope };
  const selected = structuredClone(selection);
  const command = withdrawalCommand(
    task,
    expectedActorId,
    selected.operationId,
    selected.inputDigest,
  );
  if (!isSharedWithdrawalCommand(command)) return { kind: 'not-sent' };
  // The status contains no prompt, so only an authenticated reread can bind
  // it to the server's original request before a withdrawal.
  const pending = await pendingSharedRequests(
    apiBase,
    task,
    expectedActorId,
    options,
  );
  const original = pending.find(({ status }) => same(status, selected));
  checkSharedRead(options);
  if (!original) return { kind: 'not-sent' };
  try {
    const reply = await sendWithdrawal(apiBase, command, options);
    checkSharedRead(options);
    if (
      keys(reply, ['kind', 'record', 'replayed']) &&
      reply.kind === 'accepted' &&
      typeof reply.replayed === 'boolean' &&
      same(reply.record, { ...original.record, state: 'withdrawn' })
    )
      return { kind: 'withdrawn' };
    if (
      isSharedWorkRefusalReply(reply) &&
      same(reply, { ...command, kind: 'not-sent', reason: reply.reason })
    )
      return { kind: 'not-sent' };
  } catch {
    // A lost response cannot establish whether the original work stopped.
  }
  return { kind: 'unconfirmed' };
}

function decisionPath(apiBase: string, taskId: string, share: string) {
  return `${apiBase}/api/tasks/${encodeURIComponent(taskId)}/room/agent-decisions/shared?${new URLSearchParams({ share })}`;
}

export async function fetchSharedAnswerDecisions(
  apiBase: string,
  scope: SharedTaskIdentity,
  callerOptions: SharedWorkRequestOptions,
): Promise<SharedAnswerDecisions | null> {
  const options = sharedReadOptions(apiBase, callerOptions);
  const task = { ...scope };
  const response = await getJson(
    decisionPath(apiBase, task.taskId, options.shareId),
    options,
  );
  checkSharedRead(options);
  // Older hosts and disabled previews both omit this action.
  if (response.status === 404) return null;
  const value = await data(response);
  checkSharedRead(options);
  if (
    !keys(value, ['canApprove', 'accepted']) ||
    typeof value.canApprove !== 'boolean' ||
    !Array.isArray(value.accepted) ||
    !value.accepted.every(
      (item) =>
        isSharedAnswerAcceptance(item) && sameTask(item.reference, task),
    )
  )
    throw new TaskRoomWorkProtocolError('Invalid shared answer decisions.');
  return { canApprove: value.canApprove, accepted: value.accepted };
}

export async function acceptSharedAnswer(
  apiBase: string,
  reference: SharedResultRef,
  expectedActorId: string,
  callerOptions: SharedWorkRequestOptions,
): Promise<SharedAnswerAcceptance> {
  const options = sharedReadOptions(apiBase, callerOptions);
  const captured = structuredClone(reference);
  if (!isSharedResultRef(captured) || !sharedText(expectedActorId, 256))
    throw new TaskRoomWorkProtocolError('Invalid shared answer selection.');
  const value = await data(
    await mutateJson(
      decisionPath(apiBase, captured.taskId, options.shareId),
      'POST',
      options,
      { reference: captured, expectedActorId },
    ),
  );
  checkSharedRead(options);
  if (
    !isSharedAnswerAcceptance(value) ||
    !same(value.reference, captured) ||
    value.approverId !== expectedActorId
  )
    throw new TaskRoomWorkProtocolError('Unconfirmed answer decision.');
  return value;
}

export interface SharedTaskRoomResultSummary {
  agentId: string;
  modelId: string;
  requesterId: string;
  reference: SharedResultRef;
}

/** Discover published answers without reading anyone's private request. */
export async function fetchSharedTaskRoomResults(
  apiBase: string,
  scope: SharedTaskIdentity,
  callerOptions: SharedWorkRequestOptions,
): Promise<readonly SharedTaskRoomResultSummary[]> {
  const options = sharedReadOptions(apiBase, callerOptions);
  const task = { ...scope };
  const query = new URLSearchParams({ share: options.shareId });
  const value = await data(
    await getJson(
      `${apiBase}/api/tasks/${encodeURIComponent(task.taskId)}/room/agent-results/shared?${query}`,
      options,
    ),
  );
  if (!options.isCurrent())
    throw new TaskRoomWorkProtocolError('Task request connection changed.');
  if (
    !Array.isArray(value) ||
    !value.every(
      (entry: unknown): entry is SharedTaskRoomResultSummary =>
        keys(entry, ['agentId', 'modelId', 'requesterId', 'reference']) &&
        sharedText(entry.agentId, 160) &&
        sharedText(entry.modelId, 512) &&
        sharedText(entry.requesterId, 512) &&
        isSharedResultRef(entry.reference) &&
        sameTask(entry.reference, task),
    )
  )
    throw new TaskRoomWorkProtocolError('Invalid shared result list.');
  return value;
}

/** Capture the exact publication once for the answer and its review. */
export function sharedResultRequest(
  apiBase: string,
  scope: SharedTaskIdentity,
  reference: SharedResultRef,
  callerOptions: SharedWorkRequestOptions,
) {
  const options = sharedReadOptions(apiBase, callerOptions);
  if (!isSharedResultRef(reference) || !sameTask(reference, scope))
    throw new TaskRoomWorkProtocolError('Invalid shared result reference.');
  const task = { ...scope };
  const captured = structuredClone(reference);
  const query = new URLSearchParams({
    share: options.shareId,
    sequence: String(captured.sequence),
    proposalDigest: captured.proposalDigest,
    contentDigest: captured.contentDigest,
  });
  const path = `${apiBase}/api/tasks/${encodeURIComponent(task.taskId)}/room/agent-results/${encodeURIComponent(captured.sessionId)}/${encodeURIComponent(captured.turnId)}`;
  return {
    path,
    query,
    options,
    captured,
    matches: (value: unknown) => same(value, captured),
    checkCurrent: () => checkSharedRead(options),
  };
}

export async function fetchSharedTaskRoomResult(
  apiBase: string,
  scope: SharedTaskIdentity,
  reference: SharedResultRef,
  callerOptions: SharedWorkRequestOptions,
): Promise<string> {
  const { path, query, options, captured, matches, checkCurrent } =
    sharedResultRequest(apiBase, scope, reference, callerOptions);
  const value = await data(await getJson(`${path}?${query}`, options));
  if (
    !keys(value, ['reference', 'markdown']) ||
    !matches(value.reference) ||
    typeof value.markdown !== 'string'
  )
    throw new TaskRoomWorkProtocolError('Invalid shared result.');
  if ((await publishedDigest(value.markdown)) !== captured.contentDigest)
    throw new TaskRoomWorkProtocolError('Shared result digest mismatch.');
  checkCurrent();
  return value.markdown;
}
