import type { StagedAttachmentReference } from '@kontourai/station-contracts/attachment-staging';
import type { AgentProfileCapability } from '@kontourai/station-contracts/enriched-agent';
import type { VerifiedWorkspaceRevision } from '@kontourai/station-contracts/execution-preparation';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import type { TaskRoomAttachment } from '@kontourai/station-contracts/project-task-room';
/**
 * Canonical delegation fetchers (archive#977), inside the shared client layer
 * (archive#167). Before this file, `POST /delegations` and
 * `POST /delegations/options` had only a UI-facing, React-Query-wrapped
 * caller (`packages/sdk/src/query-domains/chatRuntimeOrchestration.ts`) that
 * hand-rolls its own envelope-unwrap, and the other six routes had no HTTP
 * client at all.
 *
 * Routes (`src-server/routes/orchestration/orchestration.ts`):
 * - `POST /api/orchestration/delegations` — `delegateTask`
 * - `POST /api/orchestration/delegations/options` — `discoverDelegationOptions`
 *   (already wired before archive#977; no new server route needed for this one)
 * - `GET /api/orchestration/delegations` — `listDelegatedTasks`
 * - `GET /api/orchestration/delegations/:taskId` — `observeDelegatedTask`
 * - `GET /api/orchestration/delegations/:taskId/events` — `observeDelegatedTaskEvents`
 * - `POST /api/orchestration/delegations/:taskId/continue` — `continueDelegatedTask`
 * - `POST /api/orchestration/delegations/:taskId/respond` — `respondToDelegatedTaskRequest`
 * - `POST /api/orchestration/delegations/:taskId/interrupt` — `interruptDelegatedTask`
 *
 * Every interface below is declared locally rather than imported from
 * `src-server/tools/station-control-delegation.ts` (SDK package boundary) —
 * the same precedent `client/orchestration.ts`'s `SessionFlowRunView` already
 * documents: "Declared locally rather than imported from server-side types
 * (SDK package boundary)".
 *
 * `--after=<cursor>` is the opaque `nextCursor` string a previous
 * `observeDelegatedTaskEvents` page returned (`station-task-events:v1:<n>`),
 * never a raw integer — the server's `parseTaskEventCursor` rejects a bare
 * sequence number.
 *
 * Parses the response body before checking `response.ok` (parse-then-check,
 * the archive#167 convention documented in `client/runs.ts`'s
 * `unwrapRunsResponse` and mirrored by `client/orchestration.ts`'s
 * `unwrapOrchestrationResponse`), so a non-2xx `{success:false,error}` body's
 * `error` text is preserved. Implemented locally rather than importing
 * `orchestration.ts`'s (unexported) `unwrapOrchestrationResponse` — this
 * file's every fetcher uses the same bare `{success,data,error}` envelope
 * shape, so a local one-function copy keeps this module independently
 * readable without exporting a helper whose only other imaginable caller is
 * this same file.
 */

import type {
  AgentId,
  EngineId,
} from '@kontourai/station-contracts/agent-identity';
import type {
  ExecutionResolutionReceipt,
  ExecutionTarget,
} from '@kontourai/station-contracts/execution-target';
import type { InterruptTurnResult } from '@kontourai/station-contracts/orchestration';
import { envelopeError, type StationHttpError } from './api-error-message';
import { getAttachmentStagingCapability } from './attachment-staging';
import { type ClientRequestOptions, getJson, mutateJson } from './http';
import type { ApprovalDecision } from './orchestration';
import { rethrowDeadline } from './request-deadline';
import { chooseSentTurnKey, rememberSentTurnKey } from './sent-turn-key';

interface DelegationEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  retryable?: boolean;
  details?: unknown;
}

/** A delegated engine-start refusal with a stable machine-readable cause. */
export class DelegationApiError extends Error {
  readonly code?: string;
  readonly retryable?: boolean;
  /** The envelope's `details`, exactly as sent (e.g. #1796's refusal). */
  readonly details?: unknown;
  /**
   * The observed HTTP status and `Retry-After` (#2708), when the error was
   * built from a response; absent on the positional form.
   */
  readonly status?: number;
  readonly retryAfterMs?: number;

  /** Built from the envelope helper's error, plus the body's `retryable`. */
  constructor(failure: StationHttpError, retryable?: boolean);
  constructor(
    message: string,
    code?: string,
    retryable?: boolean,
    details?: unknown,
  );
  constructor(
    first: string | StationHttpError,
    second?: string | boolean,
    retryable?: boolean,
    details?: unknown,
  ) {
    super(typeof first === 'string' ? first : first.message);
    this.name = 'DelegationApiError';
    const failure = typeof first === 'string' ? undefined : first;
    const code = failure ? failure.code : (second as string | undefined);
    const retry = failure ? (second as boolean | undefined) : retryable;
    const sent = failure ? failure.details : details;
    if (code !== undefined) this.code = code;
    if (retry !== undefined) this.retryable = retry;
    if (sent !== undefined) this.details = sent;
    if (failure) {
      this.status = failure.status;
      if (failure.retryAfterMs !== undefined)
        this.retryAfterMs = failure.retryAfterMs;
    }
  }
}

async function unwrapDelegationResponse<T>(response: Response): Promise<T> {
  const fallback = `Delegation API error: ${response.status}`;
  let result: DelegationEnvelope<T> | null = null;
  try {
    result = (await response.json()) as DelegationEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    // Not a `DelegationApiError`: a body that is not JSON is not Station's
    // refusal, and callers read that class as one (`delegate wait`).
    throw envelopeError(response, undefined, fallback);
  }
  if (!response.ok || !result.success) {
    throw new DelegationApiError(
      envelopeError(response, result, fallback),
      result.retryable,
    );
  }
  return result.data as T;
}

/**
 * Conversation/session identity was added after the original task-shaped
 * delegation API. A controller can still reach an older Station, so normalize
 * at this SDK boundary instead of letting every CLI caller render `undefined`
 * or independently guess how task identity maps to a Conversation.
 */
function normalizeDelegationIdentity<T>(data: T): T {
  const record = data as {
    taskId: string;
    conversationId?: string;
    sessionId?: string;
    currentSessionId?: string;
  };
  // The parsed response is locally owned after unwrap. Mutating its absent
  // additive aliases avoids another response-sized object on every call.
  record.conversationId ||= record.taskId;
  record.currentSessionId ||= record.sessionId ||= record.taskId;
  return data;
}

function delegationQuery(
  params: Record<string, string | number | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

export type DelegationTargetKind = 'agent';

export type DelegationTarget = { kind: 'agent'; id: AgentId };

export interface DelegatedTaskEnvironment {
  id: string;
  name: string;
  kind: 'current' | 'ssh' | 'peer';
}

export interface DelegateTaskInput {
  /** Sender-only precondition on the selected saved peer. Never forwarded to the receiver. */
  expectedPeerUpdatedAt?: number;
  /**
   * Sender-only precondition on the selected saved SSH entry: its
   * `SshEnvironmentProfile.id`. Never forwarded to the receiver.
   */
  expectedSshProfileId?: string;
  /** Retry key for one create; omission uses attemptId or a fresh key. */
  clientTurnId?: string;
  /**
   * The entire authored request contract. Conversation/session identifiers
   * are server-produced handle fields, never caller-selected routing input.
   */
  prompt: string;
  /** Current-host staged files; refused on hosts without delegationFiles support. */
  attachmentRefs?: StagedAttachmentReference[];
  target: ExecutionTarget;
  parentTaskId?: string;
  /**
   * #485 receiver request-claim slice: CLOSED, OPT-IN correlation for
   * portable delegation creates. A caller-minted opaque token, stable
   * across retries of the SAME logical request. Gate sending this field on
   * the receiver's advertised `delegationAttemptClaims` handshake
   * capability — an older receiver silently strips it and no claim exists.
   * Never an authorization by itself: the receiver keys its durable claim
   * by the verified delegation peer grant plus this token, refuses a
   * redelivered request whose validated intent differs, and answers the
   * exact-attempt lookup (`lookupDelegationAttempt`) for the SAME grant
   * only. `none`/unknown from a lookup is NOT permission to resend.
   */
  attemptId?: string;
}

function delegationRequestProjection(
  input: DelegateTaskInput,
): DelegateTaskInput {
  return {
    prompt: input.prompt,
    ...(input.expectedPeerUpdatedAt === undefined
      ? {}
      : { expectedPeerUpdatedAt: input.expectedPeerUpdatedAt }),
    ...(input.expectedSshProfileId === undefined
      ? {}
      : { expectedSshProfileId: input.expectedSshProfileId }),
    clientTurnId: input.clientTurnId,
    ...(input.attachmentRefs ? { attachmentRefs: input.attachmentRefs } : {}),
    target: input.target,
    ...(input.parentTaskId === undefined
      ? {}
      : { parentTaskId: input.parentTaskId }),
    ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
  };
}

/**
 * station#1463: how `slug` came to name the project the work lands in.
 * Slugs are locally generated, so a cross-machine name match is a
 * coincidence rather than proof of identity, and it is disclosed rather than
 * assumed correct. #1425's portable manifest `id` retires the whole field.
 *
 * - `local` — the target is this Station, so the slug IS the local identity.
 * - `directory-corroborated` — a REMOTE target whose project working
 *   directory is byte-equal to the operator-verified project path for that
 *   environment. Corroborates the DIRECTORY only: two projects can be
 *   configured on one directory (station#1462), so it is disclosed, not
 *   treated as verification.
 * - `unverified-cross-machine` — a remote target matched by project *name*
 *   only.
 *
 * Absent means the record predates this field, not `local`.
 */
export type DelegationProjectSlugJoin =
  | 'local'
  | 'directory-corroborated'
  | 'unverified-cross-machine';

export interface DelegatedTaskHandle {
  clientTurnId?: string;
  /** Initial provider turn accepted by the receiver, when reported. */
  turnId?: string;
  /**
   * Durable identity for follow-up turns. `taskId` remains the legacy alias
   * for callers that already persisted it. Both it and every session field
   * below are produced by the server; callers cannot provide them on create.
   */
  conversationId: string;
  taskId: string;
  /** Active child Session selected for this dispatch. */
  sessionId: string;
  /** Explicit current-child spelling; equal to `sessionId` for 1:1 history. */
  currentSessionId: string;
  /** Activity thread on the sending Station for a task dispatched to a peer. */
  activityThreadId?: string;
  status: 'dispatched';
  environment: DelegatedTaskEnvironment;
  project?: {
    slug?: string;
    path: string;
    slugJoin?: DelegationProjectSlugJoin;
  };
  target: DelegationTarget;
  resolution?: ExecutionResolutionReceipt;
  model?: string;
  parentTaskId?: string;
  /** Engine this dispatch resolved to; names the delivery disclosure's channels. */
  provider?: string;
  /** Delivery receipts read back off the just-started session. */
  capabilityDelivery?: DelegatedCapabilityDelivery;
}

/**
 * SDK-local mirror of the server's delivery-disclosure view (declared
 * locally per this file's package-boundary convention). Derived by the
 * server from the session's capability-delivery receipts — a caller can
 * never author it.
 */
export interface DelegatedCapabilityDelivery {
  prompt?: {
    channel: 'system-prompt' | 'first-turn';
    status: 'delivered' | 'pending' | 'not-delivered';
    reason?: string;
  };
  dropped: Array<{
    capability: 'systemPrompt' | 'toolServers' | 'skills';
    id?: string;
    reason: string;
  }>;
}

/**
 * `POST /api/orchestration/delegations` — dispatch a Task through an exact
 * Agent target. Engine/provider binding is resolved by the selected Station.
 */
export async function delegateTask(
  apiBase: string,
  input: DelegateTaskInput,
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskHandle> {
  const clientTurnId = chooseSentTurnKey(input.clientTurnId ?? input.attemptId);
  try {
    const request = input.attachmentRefs?.length
      ? structuredClone(delegationRequestProjection({ ...input, clientTurnId }))
      : delegationRequestProjection({ ...input, clientTurnId });
    if (request.attachmentRefs?.length) {
      const capability = await getAttachmentStagingCapability(apiBase, opts);
      if (
        capability.state !== 'supported' ||
        capability.delegationFiles !== true
      )
        throw new DelegationApiError(
          'This Station does not support delegation files.',
          'delegation_files_unsupported',
        );
    }
    const response = await mutateJson(
      `${apiBase}/api/orchestration/delegations`,
      'POST',
      opts,
      request,
    );
    return {
      ...normalizeDelegationIdentity(
        await unwrapDelegationResponse<DelegatedTaskHandle>(response),
      ),
      clientTurnId,
    };
  } catch (error) {
    rememberSentTurnKey(error, clientTurnId);
    throw error;
  }
}

export interface DiscoverDelegationOptionsInput {
  environmentId?: string;
  projectSlug?: string;
  projectPath?: string;
}

export interface DelegationTargetOption {
  id: AgentId;
  name: string;
  description?: string;
  kind: 'agent';
  ready: boolean;
  definitionFingerprint?: string;
  profileCapabilities?: AgentProfileCapability[];
  unsupportedProfileCapabilities?: AgentProfileCapability[];
  executionDefault?: boolean;
  executionReady?: boolean;
  engineConnectionId?: string;
  engineId?: EngineId;
  engineName?: string;
  unavailableReason?: string;
  defaultModel?: string;
  models: Array<{ id: string; name: string; originalId: string }>;
  capabilities: {
    resume: boolean;
    interrupt: boolean;
    approvals: boolean;
    modelSelection: boolean;
  };
}

export interface DelegationOptions {
  environment: DelegatedTaskEnvironment;
  project?: { slug?: string; slugJoin?: DelegationProjectSlugJoin };
  targets: DelegationTargetOption[];
}

/**
 * `POST /api/orchestration/delegations/options` — discover ready Station
 * agents and External agents for one environment/project. Already wired
 * before archive#977; this is the missing SDK client fetcher.
 */
export async function discoverDelegationOptions(
  apiBase: string,
  input: DiscoverDelegationOptionsInput,
  opts?: ClientRequestOptions,
): Promise<DelegationOptions> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/delegations/options`,
    'POST',
    opts,
    input,
  );
  return unwrapDelegationResponse<DelegationOptions>(response);
}

export interface DelegatedTaskReferenceInput {
  environmentId?: string;
}

export interface DelegatedTaskPendingRequest {
  id: string;
  /** The serving Station offers approval for this call only. */
  singleCallApproval?: true;
  approvalOnceUnavailable?: true;
  allowedDecisions?: AllowedApprovalDecision[];
  title?: string;
  type?: string;
  /** `delegatedInputAnswers`: the request's `request.opened` event id. */
  eventId?: string;
  /** The question as the serving Station presents it. */
  body?: string;
  /**
   * The serving Station's check of the reading caller on the route that
   * answers the request; absent when it did not evaluate one.
   */
  callerCanRespond?: boolean;
}

/**
 * #2880: the latest decision recorded on a delegated task and what its
 * engine has reported since (mirrors the server's `DelegatedTaskDecision`;
 * this SDK is a typed carrier, not a deriver). `acknowledged` means the
 * engine closed the request after Station's well-formed reply, never that it
 * applied the decision; `not-reported` means the engine's protocol reports no
 * delivery.
 */
export interface DelegatedTaskDecision {
  requestId: string;
  status: string;
  delivery:
    | 'awaiting-acknowledgement'
    | 'acknowledged'
    | 'unacknowledged'
    | 'in-process'
    | 'closed-by-engine'
    | 'not-reported';
  reason?: 'no-acknowledgement' | 'invalid-reply';
  engineStatus?: string;
  waitedMs?: number;
}

export interface DelegatedTaskSnapshot {
  /** Durable identity accepted by `station delegate --session=<id>`. */
  conversationId: string;
  /** Compatibility alias for legacy task-oriented callers. */
  taskId: string;
  /** Current child Session being supervised. */
  sessionId: string;
  currentSessionId: string;
  status:
    | 'queued'
    | 'running'
    | 'stalled'
    | 'needs_input'
    | 'review_pending'
    | 'blocked'
    | 'completed'
    | 'failed'
    | 'canceled'
    | 'unknown';
  environment: DelegatedTaskEnvironment;
  target: DelegationTarget;
  provider?: string;
  model?: string;
  projectSlug?: string;
  parentTaskId?: string;
  /** Derived delivery disclosure; see `DelegatedCapabilityDelivery`. */
  capabilityDelivery?: DelegatedCapabilityDelivery;
  eventCount: number;
  lastEvent?: { method: string; createdAt?: string };
  /** #2880: the latest recorded decision and its delivery, if any. */
  lastDecision?: DelegatedTaskDecision;
  /**
   * #2880: earlier decisions the engine reported unacknowledged, oldest
   * first; `lastDecision` is never repeated here.
   */
  earlierUnacknowledgedDecisions?: DelegatedTaskDecision[];
  pendingRequest?: DelegatedTaskPendingRequest;
  canInterrupt: boolean;
  resumable: boolean;
  /**
   * #2269: effective per-turn supervision for the current turn, when the
   * serving Station's owning adapter declared any. Absent is honest unknown
   * — never a synthesized deadline. Each bound is present only when it was
   * declared: no `deadlineAt` means no total budget, no `idleLimitMs` means
   * no idle bound (a silent turn is not ended by Station).
   */
  supervision?: DelegatedTaskTurnSupervision;
  /** #2269: the serving Station's typed terminal attribution, when any. */
  reason?: DelegatedTaskReason;
  /** #2269: lifecycle transition reason the serving Station folded, if any. */
  transitionReason?: string;
}

/**
 * #2269: server-forwarded per-turn supervision (mirrors the server's
 * `DelegatedTurnSupervision`; this SDK is a typed carrier, not a deriver).
 */
export interface DelegatedTaskTurnSupervision {
  provider: string;
  turnId: string;
  elapsedMs: number;
  /** Present only when an idle bound was declared for the turn. */
  idleLimitMs?: number;
  /** Present together with `remainingMs`/`totalLimitMs` only for a declared total budget. */
  deadlineAt?: string;
  remainingMs?: number;
  totalLimitMs?: number;
  lastProgressEventAt?: string;
}

/**
 * #2269: server-forwarded typed reason (mirrors `DelegatedTaskReason`).
 *
 * #2265: a `provider-plan-quota-exhausted` reason additionally carries the
 * serving Station's re-validated bounded facts — the plan window, the
 * provider-reported (timezone-less) reset text for display only, and a
 * qualified retry-after only when one was genuinely supplied. This SDK is
 * a typed carrier, not a deriver: absent means unreported, never unknown.
 */
export interface DelegatedTaskReason {
  code: string;
  detail?: string;
  quotaWindow?: string;
  resetReported?: string;
  retryAfterMs?: number;
}

/**
 * `GET /api/orchestration/delegations/:taskId` — one secret-minimized
 * delegated task snapshot.
 */
export async function observeDelegatedTask(
  apiBase: string,
  taskId: string,
  input?: DelegatedTaskReferenceInput,
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskSnapshot> {
  const query = delegationQuery({ environmentId: input?.environmentId });
  const response = await getJson(
    `${apiBase}/api/orchestration/delegations/${encodeURIComponent(taskId)}${query}`,
    opts,
  );
  return normalizeDelegationIdentity(
    await unwrapDelegationResponse<DelegatedTaskSnapshot>(response),
  );
}

export interface DelegatedTaskEventsInput {
  environmentId?: string;
  /**
   * The opaque `nextCursor` string returned by a previous page
   * (`station-task-events:v1:<n>`) — never a raw sequence number.
   */
  cursor?: string;
  limit?: number;
}

export interface DelegatedTaskEvent {
  sequence: number;
  eventId?: string;
  method: string;
  kind:
    | 'lifecycle'
    | 'message'
    | 'activity'
    | 'tool'
    | 'request'
    | 'runtime'
    | 'usage'
    | 'gate'
    | 'plan';
  createdAt?: string;
  turnId?: string;
  /**
   * #2324: `'provider'` on the start and terminal of a turn the engine
   * opened on its own — a reply no caller asked for (for example after its
   * background work finished). Absent on every turn a caller sent.
   */
  trigger?: 'provider';
  text?: string;
  truncated?: true;
  /**
   * #2265: bounded provider-plan quota facts, present only on a classified
   * quota runtime event. `resetReported` is provider-reported civil text
   * with no timezone — display only, never a countdown source.
   */
  quotaWindow?: string;
  resetReported?: string;
  retryAfterMs?: number;
  toolName?: string;
  status?: string;
  requestId?: string;
  requestType?: string;
  title?: string;
  progress?: number;
  state?: string;
  previousState?: string;
  severity?: 'error' | 'warning';
  retriable?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Provider-reported cache writes with the five-minute ephemeral TTL. */
  cacheWriteTokens5m?: number;
  /** Provider-reported cache writes with the one-hour ephemeral TTL. */
  cacheWriteTokens1h?: number;
  /** Opaque provider-reported service tier, at most 64 characters. */
  serviceTier?: string;
  /** Provider-reported tokens currently occupying the context window. */
  contextTokens?: number;
  /** Provider-reported total context-window capacity in tokens. */
  contextWindowTokens?: number;
  verdict?: string;
  gateId?: string;
  runId?: string;
  phase?: string;
  counts?: Record<string, number>;
}

export interface DelegatedTaskEventPage {
  conversationId: string;
  taskId: string;
  sessionId: string;
  currentSessionId: string;
  status: DelegatedTaskSnapshot['status'];
  environment: DelegatedTaskEnvironment;
  target: DelegationTarget;
  provider?: string;
  model?: string;
  eventCount: number;
  events: DelegatedTaskEvent[];
  nextCursor: string;
  hasMore: boolean;
  canInterrupt: boolean;
  resumable: boolean;
}

/**
 * `GET /api/orchestration/delegations/:taskId/events` — one bounded page of
 * secret-minimized task activity, resumable via `nextCursor`.
 */
export async function observeDelegatedTaskEvents(
  apiBase: string,
  taskId: string,
  input?: DelegatedTaskEventsInput,
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskEventPage> {
  const query = delegationQuery({
    environmentId: input?.environmentId,
    cursor: input?.cursor,
    limit: input?.limit,
  });
  const response = await getJson(
    `${apiBase}/api/orchestration/delegations/${encodeURIComponent(taskId)}/events${query}`,
    opts,
  );
  return normalizeDelegationIdentity(
    await unwrapDelegationResponse<DelegatedTaskEventPage>(response),
  );
}

export interface ContinueDelegatedTaskInput
  extends DelegatedTaskReferenceInput {
  /** Retry key for one follow-up; Task Room replies default to operationId. */
  clientTurnId?: string;
  taskRoomReply?: {
    taskId: string;
    taskCreatedAt: string;
    operationId: string;
    attachments?: TaskRoomAttachment[];
    attachBrief?: boolean;
  };
  message: string;
  /**
   * Deliver `message` only as the answer to this exact open input request
   * on the task's current Session. The serving Station refuses with
   * `input_request_changed` when it is gone or replaced; forwarding to
   * another Station requires its `delegatedInputAnswers` capability.
   */
  expectedInputRequest?: {
    threadId: string;
    requestId: string;
    requestEventId: string;
  };
  model?: string;
  /** station#978: per-invocation settings passthrough on a follow-up turn. */
  modelOptions?: Record<string, unknown>;
}

export interface DelegatedTaskFollowUpHandle {
  clientTurnId?: string;
  /** The turn can be accepted while its shared human reply could not be posted. */
  taskRoomReplyDelivery?: 'posted' | 'unpublished';
  conversationId: string;
  taskId: string;
  sessionId: string;
  currentSessionId: string;
  status: 'dispatched';
  environment: DelegatedTaskEnvironment;
  target: DelegationTarget;
  model?: string;
}

/**
 * `POST /api/orchestration/delegations/:taskId/continue` — send one
 * follow-up turn through the task's persisted environment/target binding.
 */
export async function continueDelegatedTask(
  apiBase: string,
  taskId: string,
  input: ContinueDelegatedTaskInput,
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskFollowUpHandle> {
  const clientTurnId = chooseSentTurnKey(
    input.clientTurnId ?? input.taskRoomReply?.operationId,
  );
  try {
    const response = await mutateJson(
      `${apiBase}/api/orchestration/delegations/${encodeURIComponent(taskId)}/continue`,
      'POST',
      opts,
      { ...input, clientTurnId },
    );
    return {
      ...normalizeDelegationIdentity(
        await unwrapDelegationResponse<DelegatedTaskFollowUpHandle>(response),
      ),
      clientTurnId,
    };
  } catch (error) {
    rememberSentTurnKey(error, clientTurnId);
    throw error;
  }
}

export interface RespondToDelegatedTaskRequestInput
  extends DelegatedTaskReferenceInput {
  requestId: string;
  decision: ApprovalDecision;
}

export interface DelegatedTaskRequestResponseHandle {
  conversationId: string;
  taskId: string;
  sessionId: string;
  currentSessionId: string;
  requestId: string;
  status: 'resolved';
  decision: ApprovalDecision;
  environment: DelegatedTaskEnvironment;
  target: DelegationTarget;
}

/**
 * `POST /api/orchestration/delegations/:taskId/respond` — resolve one
 * currently open provider request through the task's binding.
 */
export async function respondToDelegatedTaskRequest(
  apiBase: string,
  taskId: string,
  input: RespondToDelegatedTaskRequestInput,
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskRequestResponseHandle> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/delegations/${encodeURIComponent(taskId)}/respond`,
    'POST',
    opts,
    input,
  );
  return normalizeDelegationIdentity(
    await unwrapDelegationResponse<DelegatedTaskRequestResponseHandle>(
      response,
    ),
  );
}

export interface InterruptDelegatedTaskInput
  extends DelegatedTaskReferenceInput {
  turnId?: string;
}

export type DelegatedTaskInterruptResult = DelegatedTaskSnapshot & {
  interruptRequested: true;
  /**
   * What the stop actually did, as the Station that ran it derived it
   * (`InterruptTurnResult['outcome']`). `no-active-turn` means nothing was
   * interrupted: no turn was running, or the requested `turnId` was not the
   * running one. Absent from a Station that does not report it.
   */
  interruptOutcome?: InterruptTurnResult['outcome'];
};

/**
 * `POST /api/orchestration/delegations/:taskId/interrupt` — stop the active
 * turn while keeping the task resumable. The server-side handler validates
 * an empty JSON object body, so this always sends `{}` at minimum.
 */
/**
 * station#1877: stop ONE provider-reported subagent without ending the turn.
 * Task-scoped by construction — a caller must not substitute a turn interrupt
 * when this is unavailable, since that stops every sibling subagent too.
 */
export type ProviderTaskStopResult =
  | { outcome: 'stopped'; taskId: string }
  | { outcome: 'no-active-task'; taskId: string }
  | { outcome: 'unsupported' };

export async function stopProviderTask(
  apiBase: string,
  threadId: string,
  taskId: string,
  opts?: ClientRequestOptions,
): Promise<ProviderTaskStopResult> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/provider-tasks/${encodeURIComponent(taskId)}/stop`,
    'POST',
    opts,
    {},
  );
  return unwrapDelegationResponse<ProviderTaskStopResult>(response);
}

export async function interruptDelegatedTask(
  apiBase: string,
  taskId: string,
  input?: InterruptDelegatedTaskInput,
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskInterruptResult> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/delegations/${encodeURIComponent(taskId)}/interrupt`,
    'POST',
    opts,
    input ?? {},
  );
  return normalizeDelegationIdentity(
    await unwrapDelegationResponse<DelegatedTaskInterruptResult>(response),
  );
}

export interface DelegatedTaskListInput {
  environmentId?: string;
  limit?: number;
}

export type DelegatedTaskListItem = Omit<
  DelegatedTaskSnapshot,
  'pendingRequest'
>;

export interface DelegatedTaskInventory {
  environment: DelegatedTaskEnvironment;
  tasks: DelegatedTaskListItem[];
  truncated: boolean;
}

/**
 * `GET /api/orchestration/delegations` — recover compact resumable task
 * handles for one environment without replaying task history.
 */
export async function listDelegatedTasks(
  apiBase: string,
  input?: DelegatedTaskListInput,
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskInventory> {
  const query = delegationQuery({
    environmentId: input?.environmentId,
    limit: input?.limit,
  });
  const response = await getJson(
    `${apiBase}/api/orchestration/delegations${query}`,
    opts,
  );
  const inventory =
    await unwrapDelegationResponse<DelegatedTaskInventory>(response);
  inventory.tasks = inventory.tasks.map(normalizeDelegationIdentity);
  return inventory;
}

/**
 * #485 receiver request-claim slice — the bounded closed projection of one
 * durable receiver attempt claim. Declared locally (SDK package boundary):
 * it mirrors the receiver's `GET /api/orchestration/delegations/attempts/:attemptId`
 * response. Never contains a prompt, path, request digest, transcript, or provider
 * output.
 */
export interface DelegationAttemptView {
  attemptId: string;
  /**
   * - `none` — no claim under this key AS OBSERVED NOW. This is NOT
   *   permission to resend: a delayed original request can still arrive.
   * - `preparing` — claimed; the requested initial turn is not yet durably
   *   evidenced (a started session alone is not acceptance).
   * - `accepted` — the one real execution; `taskId` is the receiver task
   *   handle and `turnId` is the real initial turn. A lost acknowledgement
   *   resolves to exactly that task/turn WITHOUT re-POSTing.
   * - `unresolved` — the invocation may have happened and completion is
   *   not proven. Never a resend authorization.
   * - `refused` — a clean pre-effect refusal was recorded (terminal; the
   *   attempt key can never execute again under changed intent).
   */
  state: 'none' | 'preparing' | 'accepted' | 'unresolved' | 'refused';
  /**
   * The reserved receiver task reference. Present for every KNOWN claim so
   * an unknown outcome stays reconcilable against session/turn evidence; a
   * reference only — never proof the turn was accepted, never permission
   * to resend.
   */
  taskId?: string;
  /** Present only when `state === 'accepted'`: the real initial turn id. */
  turnId?: string;
  /** Present when the accepted attempt carried a verified Git revision. */
  workspaceRevision?: VerifiedWorkspaceRevision;
  /**
   * Present only when `state === 'refused'` and the refusal carried a closed
   * code, such as `execution_preparation_version_mismatch` (#2875).
   */
  refusalCode?: string;
}

/**
 * `GET /api/orchestration/delegations/attempts/:attemptId` — the authorized
 * read-only lookup for one exact opt-in attempt. Served by the ACTUAL
 * executing receiver only; requires the CURRENT verified delegation peer
 * grant the claim is keyed by (the server refuses everyone else with no
 * data). Use this to settle a lost acknowledgement WITHOUT re-POSTing the
 * create request.
 */
export async function lookupDelegationAttempt(
  apiBase: string,
  attemptId: string,
  opts?: ClientRequestOptions,
): Promise<DelegationAttemptView> {
  const response = await getJson(
    `${apiBase}/api/orchestration/delegations/attempts/${encodeURIComponent(attemptId)}`,
    opts,
  );
  return unwrapDelegationResponse<DelegationAttemptView>(response);
}
