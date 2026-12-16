import type {
  AgentId,
  EngineId,
} from '@kontourai/station-contracts/agent-identity';
import type { StagedAttachmentReference } from '@kontourai/station-contracts/attachment-staging';
import type { AttentionRequestReference } from '@kontourai/station-contracts/attention';
import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import type {
  ConversationContextBoundaryProjection,
  ConversationContextBoundaryRequest,
} from '@kontourai/station-contracts/conversation-context-boundary';
import type { CoordinatorForegroundTurnContext } from '@kontourai/station-contracts/coordinator';
import type {
  EnvironmentRef,
  ExecutionModelRequest,
  ExecutionResolutionReceipt,
  ExecutionTarget,
} from '@kontourai/station-contracts/execution-target';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  type ConversationHandoffStatusProjection,
  type ConversationInboxEntry,
  type ConversationInboxQueuedReceipt,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  type ForegroundMessageIndeterminate,
  type StagedConversationHandoff,
  type TurnDeliveryInspection,
} from '@kontourai/station-contracts/orchestration';
import {
  type PeerConversationHandoffReceiptV1,
  type PeerConversationHandoffRequestV1,
  parsePeerChatTargetRefusal,
  parsePeerConversationHandoffReceipt,
} from '@kontourai/station-contracts/peer-chat';
import { CLIENT_TURN_IN_FLIGHT_CODE } from '@kontourai/station-contracts/provider';
import type {
  SkillExperienceInventoryV1,
  SkillExperienceStartInputV1,
} from '@kontourai/station-contracts/skill-experience';
import {
  readSkillExperienceStartInput,
  sameSkillExperienceIdentity,
  skillExperiencesCanExecute,
} from '@kontourai/station-shared/skill-experience-values';
import {
  envelopeError,
  readEnvelopeFailure,
  StationHttpError,
} from './api-error-message';
import { ChatHttpError } from './chatHttpError';
import { type ClientRequestOptions, getJson, mutateJson } from './http';
import { rethrowDeadline } from './request-deadline';
import { chooseSentTurnKey, rememberSentTurnKey } from './sent-turn-key';
import { hasStationEnvelopeMarker, isStationAnswer } from './station-envelope';
/**
 * #2436: an approval-posture decision a send carries (a pick made before the
 * chat had a session, or while offline), and its compare-and-set basis: the
 * sequence of the latest decision the client had folded when the user
 * picked, `null` when it had folded none. The two travel together; a pick
 * without its basis is refused by the server rather than recorded
 * unconditionally.
 */
export type ApprovalPickCarry =
  | { setApprovalMode?: undefined; setApprovalModeBasedOn?: undefined }
  | {
      setApprovalMode: import('@kontourai/station-contracts/provider').ApprovalMode;
      setApprovalModeBasedOn: number | null;
    };

export type ForegroundMessageInput = ForegroundMessageFields &
  ApprovalPickCarry & {
    skillExperience?: SkillExperienceStartInputV1;
    /** Restricted first sends require a route older hosts cannot silently downgrade. */
    initialChatMemoryMode?: import('@kontourai/station-contracts/knowledge-memory').InitialChatMemoryMode;
  };

interface ForegroundMessageFields extends CoordinatorForegroundTurnContext {
  /** Hold an eligible follow-up in the server inbox if the conversation is busy. */
  whenBusy?: 'queue';
  expectedInputRequest?: AttentionRequestReference;
  /**
   * The person's personal per-engine approval default on a chat's first
   * send: a hint the server applies below the Agent's default and the
   * Project's layer, never a pick. A Station that predates it ignores it.
   */
  personalApprovalDefault?: 'ask' | 'auto' | 'never';
  target: Omit<ExecutionTarget, 'environment'> & {
    environment?: EnvironmentRef;
  };
  message: string;
  mcpPromptOrigin?: import('@kontourai/station-contracts/mcp-prompts').AgentMcpPromptOrigin;
  conversationId?: string;
  attachments?: ChatAttachmentInput[];
  /** Byte-free current-host staging references; hydrated only at provider dispatch. */
  attachmentRefs?: StagedAttachmentReference[];
  /** Ambient model context kept out of the persisted/rendered user turn. */
  ambientContext?: string;
  /** Stable client idempotency key reused for retry and offline replay. */
  clientTurnId?: string;
  /** Uses the fixed, more-restrictive automatic replay route. */
  automaticBackground?: boolean;
}

export interface ForegroundMessageReceipt {
  conversationId: string;
  sessionId: string;
  /** Only on the fresh foreground response when Station confirmed a pending proposal. */
  privateMemory?: 'pending-review';
  /** Exact provider identity required for accepted outbound settlement. */
  providerTurnId: string;
  target: { kind: 'agent'; id: AgentId };
  resolution: ExecutionResolutionReceipt;
  /**
   * #4162: this send started `sessionId`, so `resolution.engine` is the engine
   * that Session runs on. Absent when the turn went to an already-running
   * Session (its engine may differ from the Agent's current binding) and from
   * Stations that predate the field.
   */
  sessionStarted?: true;
  handoff?: ConversationHandoffReceipt;
  /**
   * #2436: what became of the approval pick the send carried. Absent when it
   * carried none, or the Station that ran it predates the command; a client
   * must then treat the pick as not yet received.
   */
  approvalMode?: import('@kontourai/station-contracts/orchestration').SetApprovalModeResult;
}

/** Receipt from a foreground SDK call that chose and sent a turn key. */
export type KeyedForegroundMessageReceipt = ForegroundMessageReceipt & {
  readonly clientTurnId: string;
};

export interface ConversationHandoffReceipt {
  predecessorSessionId: string;
  sessionId: string;
  currentSessionId: string;
  outcome: 'created' | 'existing';
  target: {
    agentId: AgentId;
    executionAgentId?: AgentId;
    provider?: EngineId;
    expectedDefinitionFingerprint?: string;
    engine: ExecutionResolutionReceipt['engine'];
    modelId?: string;
  };
  carried: readonly string[];
  reset: readonly string[];
}

/** Typed foreground refusal: inspect the returned session; do not retry start. */
export class ForegroundMessageIndeterminateError extends ChatHttpError {
  override readonly code = FOREGROUND_MESSAGE_INDETERMINATE_CODE;
  readonly outcome = 'indeterminate' as const;
  readonly detail: ForegroundMessageIndeterminate;

  /**
   * The client builds it from the envelope helper's error (#2708), keeping
   * status, `details` and `Retry-After`; Station's server code keeps the
   * positional form.
   */
  constructor(
    failure: StationHttpError,
    detail: ForegroundMessageIndeterminate,
  );
  constructor(
    status: number,
    message: string,
    detail: ForegroundMessageIndeterminate,
  );
  constructor(
    first: number | StationHttpError,
    second: string | ForegroundMessageIndeterminate,
    third?: ForegroundMessageIndeterminate,
  ) {
    super(
      typeof first === 'number'
        ? new StationHttpError(first, second as string, {
            code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
          })
        : first,
      // Only Station's own answer names this outcome with its detail.
      true,
    );
    this.detail = (
      typeof first === 'number' ? third : second
    ) as ForegroundMessageIndeterminate;
    this.name = 'ForegroundMessageIndeterminateError';
  }
}

/** Station retained this message in its FIFO inbox; no provider turn is accepted yet. */
export class ForegroundMessageQueuedError extends Error {
  readonly status = 202;
  readonly outcome = 'queued';
  constructor(readonly receipt: ConversationInboxQueuedReceipt) {
    super('This message is already waiting in the conversation inbox.');
    this.name = 'ForegroundMessageQueuedError';
  }
}

type ExecutionErrorResponse = {
  success: boolean;
  data?: ForegroundMessageReceipt | ConversationInboxQueuedReceipt;
  error?: string;
  code?: string;
  outcome?: unknown;
  receipt?: unknown;
  receiptStatus?: unknown;
  session?: unknown;
};

function snapshotExecutionOptions(
  opts: ClientRequestOptions | undefined,
): ClientRequestOptions | undefined {
  return opts
    ? {
        ...opts,
        ...(opts.requestScope
          ? { requestScope: { ...opts.requestScope } }
          : {}),
        ...(opts.headers ? { headers: { ...opts.headers } } : {}),
      }
    : undefined;
}

/** A refused execution request, marked with whether Station answered it. */
function chatRefusal(
  response: Response,
  body: unknown,
  fallback: string,
  binding?: {
    apiBase: string;
    mutationKey?: string;
    opts?: ClientRequestOptions;
  },
): ChatHttpError {
  const relay =
    binding &&
    /\/api\/environments\/peers\/([^/]+)\/chat-api$/.exec(binding.apiBase);
  const observation =
    relay &&
    binding?.opts?.requestScope &&
    response.status === 424 &&
    hasStationEnvelopeMarker(response)
      ? parsePeerChatTargetRefusal(body, {
          environmentId: decodeURIComponent(relay[1]!),
          mutationKey: binding.mutationKey,
        })
      : null;
  const failure = envelopeError(response, body, fallback);
  const needsMarker =
    failure.code === MODEL_PROVIDER_AMBIGUOUS_CODE ||
    failure.code === CLIENT_TURN_IN_FLIGHT_CODE;
  const stationEnvelope = relay
    ? !!observation ||
      (hasStationEnvelopeMarker(response) &&
        [401, 403].includes(response.status))
    : isStationAnswer(response, body) &&
      (!needsMarker ||
        (!response.redirected &&
          hasStationEnvelopeMarker(response) &&
          typeof body === 'object' &&
          body !== null &&
          'success' in body &&
          body.success === false &&
          !('outcome' in body)));
  return new ChatHttpError(failure, stationEnvelope);
}

/**
 * The parsed body. A failure whose body is not JSON (a proxy's HTML 502)
 * throws a `ChatHttpError` with the status it arrived under (#2708); an
 * unreadable 2xx is a protocol failure and rethrows the parse error.
 */
async function readExecutionBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    rethrowDeadline(error);
    if (!response.ok) {
      const failed = `Execution API error: ${response.status}`;
      throw chatRefusal(response, undefined, failed);
    }
    throw error;
  }
}

function providerTurnIdentityUnavailable(message: string): ChatHttpError & {
  outcome: 'indeterminate';
} {
  const error = new ChatHttpError(
    409,
    message,
    FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  ) as ChatHttpError & { outcome: 'indeterminate' };
  error.outcome = 'indeterminate';
  return error;
}

function indeterminateDetail(
  result: ExecutionErrorResponse,
): ForegroundMessageIndeterminate | null {
  if (
    result.code !== FOREGROUND_MESSAGE_INDETERMINATE_CODE ||
    result.outcome !== 'indeterminate' ||
    result.receiptStatus !== 'unavailable' ||
    typeof result.receipt !== 'object' ||
    result.receipt === null ||
    typeof result.session !== 'object' ||
    result.session === null
  ) {
    return null;
  }
  return {
    code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
    outcome: 'indeterminate',
    receipt: result.receipt as ForegroundMessageIndeterminate['receipt'],
    receiptStatus: 'unavailable',
    session: result.session as ForegroundMessageIndeterminate['session'],
  };
}

function readExecutionReceipt(
  response: Response,
  result: ExecutionErrorResponse,
  binding?: {
    apiBase: string;
    mutationKey?: string;
    opts?: ClientRequestOptions;
  },
): ForegroundMessageReceipt {
  if (!response.ok || !result.success || !result.data) {
    const detail = indeterminateDetail(result);
    if (detail) {
      throw new ForegroundMessageIndeterminateError(
        envelopeError(
          response,
          result,
          'Foreground session start is indeterminate.',
        ),
        detail,
      );
    }
    if (
      result.code === FOREGROUND_MESSAGE_INDETERMINATE_CODE &&
      result.outcome === 'indeterminate'
    ) {
      const failure = readEnvelopeFailure(
        response,
        result,
        'Foreground message may have started.',
      );
      throw providerTurnIdentityUnavailable(failure.message);
    }
    const failed = `Execution API error: ${response.status}`;
    throw chatRefusal(response, result, failed, binding);
  }
  if (
    response.status === 202 &&
    'outcome' in result.data &&
    result.data.outcome === 'queued' &&
    typeof result.data.conversationId === 'string' &&
    typeof result.data.clientTurnId === 'string' &&
    result.data.entry?.conversationId === result.data.conversationId &&
    result.data.entry.clientTurnId === result.data.clientTurnId
  )
    throw new ForegroundMessageQueuedError(result.data);
  if (
    !('providerTurnId' in result.data) ||
    typeof result.data.providerTurnId !== 'string' ||
    !result.data.providerTurnId
  ) {
    // A response can only be an accepted foreground receipt when it carries
    // the exact provider turn terminal correlation. Treat an older/broken
    // peer response as possible-effect rather than allowing a queue Adapter
    // to settle it by session identity.
    throw providerTurnIdentityUnavailable(
      'Foreground message may have started but the provider turn id is unavailable.',
    );
  }
  return result.data;
}

/** Reads installed visual skill inventory for a source-bound start. */
export type SkillExperienceInventoryReader = (
  apiBase: string,
  opts?: ClientRequestOptions,
) => Promise<SkillExperienceInventoryV1>;

/**
 * `sendExecutionMessage` with the inventory reader supplied by the caller.
 * This module does not import the static reader (#3209): first-paint code
 * imports it for the other execution calls, and an import here would carry
 * the canonical validator into that chunk.
 */
export async function sendExecutionMessageWithInventory(
  apiBase: string,
  input: ForegroundMessageInput,
  readInventory: SkillExperienceInventoryReader,
  opts?: ClientRequestOptions,
): Promise<KeyedForegroundMessageReceipt> {
  opts = snapshotExecutionOptions(opts);
  const clientTurnId = chooseSentTurnKey(input.clientTurnId);
  try {
    const mode = input.initialChatMemoryMode;
    if (
      mode !== undefined &&
      ((mode !== 'read-only' && mode !== 'temporary') ||
        input.automaticBackground ||
        input.whenBusy ||
        input.mcpPromptOrigin ||
        input.target.environment?.kind !== 'current')
    ) {
      throw new Error('Choose private memory for a new chat on this Station.');
    }
    if (input.skillExperience) {
      if (input.automaticBackground)
        throw new Error(
          'Visual skill starts require an explicit foreground send.',
        );
      if (!readSkillExperienceStartInput(input.skillExperience))
        throw new Error('The selected visual skill input is unsupported.');
      const inventory = await readInventory(apiBase, opts);
      if (!skillExperiencesCanExecute(inventory))
        throw new Error(
          'This Station cannot execute visual skill starts. Your selection has not been sent.',
        );
      if (
        !inventory.experiences.some((entry) =>
          sameSkillExperienceIdentity(
            entry.identity,
            input.skillExperience!.identity,
          ),
        )
      )
        throw new Error(
          'The selected visual skill source changed or is unavailable. Review it before starting.',
        );
    }
    const { automaticBackground, ...body } = input;
    const route = mode
      ? '/with-private-memory'
      : automaticBackground
        ? '/background'
        : '';
    const response = await mutateJson(
      `${apiBase}/api/orchestration/chat${route}`,
      'POST',
      opts,
      { ...body, clientTurnId },
    );
    const result = (await readExecutionBody(
      response,
    )) as ExecutionErrorResponse;
    return {
      ...readExecutionReceipt(response, result, {
        apiBase,
        mutationKey: clientTurnId,
        opts,
      }),
      clientTurnId,
    };
  } catch (error) {
    rememberSentTurnKey(error, clientTurnId);
    throw error;
  }
}

/**
 * #3568: a follow-up Station may hold for its conversation. `started` is the
 * ordinary receipt; `queued` means Station holds the message in the
 * conversation's inbox behind a running turn and sends it itself when that
 * turn ends, so the client may forget it (and must not send it again).
 */
export type QueuedFollowUpResult =
  | { readonly outcome: 'started'; readonly receipt: ForegroundMessageReceipt }
  | ConversationInboxQueuedReceipt;

/**
 * #3568: send a follow-up that Station holds in the conversation's inbox when
 * the conversation is busy, instead of refusing it. Station queues only a
 * plain continuation (no attachments, approval pick, input reply or visual
 * skill start); any other busy send is refused as `sendExecutionMessage`'s
 * is. So is every busy send to a Station that predates the inbox, which
 * ignores `whenBusy`: keep the message on a `provider_turn_in_progress` or
 * `provider_session_starting` refusal. For a begun keyed refusal with one of
 * those busy codes, `client_turn_settled` HTTP409 requires authorized inspection
 * of the original key proving its retained settlement. Other first definitive
 * adapter refusals preserve the original actionable error envelope even when
 * the key has closed; a later authorized lookup or same-key retry reports the
 * retained closed-key409. Never retry a settled key or generate a replacement
 * automatically. A deliberate new request requires a new key.
 */
export async function queueExecutionMessage(
  apiBase: string,
  input: ForegroundMessageFields & {
    conversationId: string;
    clientTurnId: string;
    /** Station never holds a send that carries an approval pick. */
    setApprovalMode?: undefined;
    setApprovalModeBasedOn?: undefined;
  },
  opts?: ClientRequestOptions,
): Promise<QueuedFollowUpResult> {
  opts = snapshotExecutionOptions(opts);
  input = { ...input };
  if (
    'initialChatMemoryMode' in input &&
    input.initialChatMemoryMode !== undefined
  )
    throw new Error('Private memory choices cannot be queued as a follow-up.');
  const { automaticBackground, ...body } = input;
  const response = await mutateJson(
    `${apiBase}/api/orchestration/chat${automaticBackground ? '/background' : ''}`,
    'POST',
    opts,
    { ...body, whenBusy: 'queue' },
  );
  const result = (await readExecutionBody(response)) as ExecutionErrorResponse;
  const queued = (result as { data?: unknown }).data as
    | Partial<ConversationInboxQueuedReceipt>
    | undefined;
  if (
    response.status === 202 &&
    result.success &&
    queued?.outcome === 'queued' &&
    queued.clientTurnId === input.clientTurnId &&
    queued.entry
  )
    return queued as ConversationInboxQueuedReceipt;
  return {
    outcome: 'started',
    receipt: readExecutionReceipt(response, result, {
      apiBase,
      mutationKey: input.clientTurnId,
      opts,
    }),
  };
}

/**
 * #3568: the follow-ups Station holds for a conversation, in the order it
 * sends them, as every client of the conversation sees them. A Station
 * without an inbox, or a conversation the caller may not read, answers 404.
 */
export async function listConversationInbox(
  apiBase: string,
  conversationId: string,
  opts?: ClientRequestOptions & {
    onHead?: (head: string) => void;
    onSteerHead?: (head: string | null) => void;
    onQueueControls?: (supported: boolean, steerTarget?: string) => void;
  },
): Promise<ConversationInboxEntry[]> {
  const response = await getJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/inbox`,
    opts,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: {
      entries?: ConversationInboxEntry[];
      currentHead?: unknown;
      steerHead?: unknown;
      queueControls?: unknown;
      queueSteerTarget?: unknown;
    };
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success || !Array.isArray(result.data?.entries))
    throw chatRefusal(
      response,
      result,
      'The conversation inbox is unavailable.',
      { apiBase, opts },
    );
  if (
    typeof result.data.currentHead === 'string' &&
    result.data.currentHead.length > 0 &&
    result.data.currentHead.length <= 4096
  )
    opts?.onHead?.(result.data.currentHead);
  const steerHead = result.data.steerHead;
  if (steerHead === null) opts?.onSteerHead?.(null);
  else if (
    typeof steerHead === 'string' &&
    steerHead.length > 0 &&
    steerHead.length <= 4096
  )
    opts?.onSteerHead?.(steerHead);
  const target = result.data.queueSteerTarget;
  opts?.onQueueControls?.(
    result.data.queueControls === true,
    typeof target === 'string' && target.length > 0 && target.length <= 4096
      ? target
      : undefined,
  );
  return result.data.entries;
}

/** Read the current execution head before preparing a keyed steer. */
export async function readConversationInboxHead(
  apiBase: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<string> {
  const url = `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/inbox`;
  const read = await getJson(url, opts);
  const snapshot = (await readExecutionBody(read)) as {
    success?: boolean;
    data?: { currentHead?: unknown; steerHead?: unknown };
    error?: string;
    code?: string;
  };
  const steerHead = snapshot.data?.steerHead;
  const head = steerHead === undefined ? snapshot.data?.currentHead : steerHead;
  if (
    !read.ok ||
    !snapshot.success ||
    typeof head !== 'string' ||
    !head ||
    head.length > 4096
  )
    throw chatRefusal(
      read,
      snapshot,
      'This Station cannot safely queue steering.',
      { apiBase, opts },
    );
  return head;
}

export type ConversationQueueAction =
  | { kind: 'edit'; key: string; previous: string; message: string }
  | { kind: 'move'; key: string; neighbor: string; direction: 'up' | 'down' }
  | {
      kind: 'promote';
      key: string;
      source: string;
      message: string;
      expectedTurn: string;
    };

export async function updateConversationQueue(
  apiBase: string,
  conversationId: string,
  action: ConversationQueueAction,
  opts?: ClientRequestOptions,
): Promise<void> {
  opts = snapshotExecutionOptions(opts);
  const url = `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/inbox`;
  const response = await mutateJson(url, 'POST', opts, action);
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success)
    throw chatRefusal(response, result, 'Could not update the queue.', {
      apiBase,
      opts,
    });
}

/** Submit a steer against the original observed head. */
export async function submitConversationSteer(
  apiBase: string,
  conversationId: string,
  input: { key: string; message: string; expectedHead?: string },
  opts?: ClientRequestOptions,
): Promise<ConversationInboxEntry> {
  opts = snapshotExecutionOptions(opts);
  input = { ...input };
  const url = `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/inbox`;
  const head =
    input.expectedHead ??
    (await readConversationInboxHead(apiBase, conversationId, opts));
  const response = await mutateJson(url, 'POST', opts, {
    kind: 'steer',
    key: input.key,
    message: input.message,
    expectedHead: head,
  });
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: ConversationInboxEntry;
    error?: string;
    code?: string;
  };
  if (
    response.status !== 202 ||
    !result.success ||
    result.data?.kind !== 'steer' ||
    result.data.clientTurnId !== input.key ||
    result.data.conversationId !== conversationId ||
    result.data.message !== input.message ||
    result.data.expectedHead !== head ||
    ![
      'queued',
      'sending',
      'sent',
      'unconfirmed',
      'refused',
      'cancelled',
    ].includes(result.data.state)
  )
    throw chatRefusal(
      response,
      result,
      'Station could not accept this steer.',
      { apiBase, mutationKey: input.key, opts },
    );
  return result.data;
}

/**
 * #3568: withdraw a follow-up Station still holds, or dismiss one that is
 * `unconfirmed` (which also lets the messages behind it go) or `refused`.
 * Refused with `inbox_entry_sending` while Station is sending it, and
 * `inbox_entry_sent` once it went.
 */
export async function cancelConversationInboxEntry(
  apiBase: string,
  conversationId: string,
  clientTurnId: string,
  opts?: ClientRequestOptions,
): Promise<ConversationInboxEntry> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/inbox/${encodeURIComponent(clientTurnId)}`,
    'DELETE',
    opts,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: { entry?: ConversationInboxEntry };
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success || !result.data?.entry)
    throw chatRefusal(
      response,
      result,
      'The queued message could not be removed.',
      { apiBase, opts },
    );
  return result.data.entry;
}

export type ContinueForegroundMessageInput = Omit<
  ForegroundMessageFields,
  'target' | 'conversationId'
> & { environment?: EnvironmentRef; model?: ExecutionModelRequest };

/** Continue an existing conversation through its server-verified Agent binding. */
export async function continueExecutionMessage(
  apiBase: string,
  conversationId: string,
  input: ContinueForegroundMessageInput,
  opts?: ClientRequestOptions,
): Promise<KeyedForegroundMessageReceipt> {
  opts = snapshotExecutionOptions(opts);
  const clientTurnId = chooseSentTurnKey(input.clientTurnId);
  try {
    if ('skillExperience' in input && input.skillExperience !== undefined)
      throw new Error(
        'Visual skill starts use the canonical foreground chat route.',
      );
    const response = await mutateJson(
      `${apiBase}/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
      'POST',
      opts,
      { ...input, clientTurnId },
    );
    const result = (await readExecutionBody(
      response,
    )) as ExecutionErrorResponse;
    return {
      ...readExecutionReceipt(response, result, {
        apiBase,
        mutationKey: clientTurnId,
        opts,
      }),
      clientTurnId,
    };
  } catch (error) {
    rememberSentTurnKey(error, clientTurnId);
    throw error;
  }
}

/** Explicitly hand a durable conversation to another configured Agent/engine. */
export async function handoffExecutionMessage(
  apiBase: string,
  conversationId: string,
  input: Omit<ForegroundMessageFields, 'conversationId'> &
    ApprovalPickCarry & {
      idempotencyKey: string;
      stagedHandoff?: StagedConversationHandoff;
    },
  opts?: ClientRequestOptions,
): Promise<ForegroundMessageReceipt & { handoff: ConversationHandoffReceipt }> {
  if ('skillExperience' in input && input.skillExperience !== undefined)
    throw new Error(
      'Visual skill starts use the canonical foreground chat route.',
    );
  const route = input.stagedHandoff ? 'staged-handoff' : 'handoff';
  const response = await mutateJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/${route}`,
    'POST',
    opts,
    input,
  );
  const result = (await readExecutionBody(response)) as ExecutionErrorResponse;
  const receipt = readExecutionReceipt(response, result);
  if (!receipt.handoff) {
    throw providerTurnIdentityUnavailable(
      'Agent/engine handoff may have started but did not return its durable marker.',
    );
  }
  return receipt as ForegroundMessageReceipt & {
    handoff: ConversationHandoffReceipt;
  };
}

/**
 * Continue a conversation on a paired Station. Its own Station sends the
 * conversation's bounded text history there, and the paired Station saves it
 * as a new conversation for the same Agent. No turn is sent: the caller sends
 * the first one through that Station's connection to the returned
 * conversation. A same-key retry returns the same conversation.
 */
export async function handoffConversationToStation(
  apiBase: string,
  environmentId: string,
  input: PeerConversationHandoffRequestV1,
  opts?: ClientRequestOptions,
): Promise<PeerConversationHandoffReceiptV1> {
  const response = await mutateJson(
    `${apiBase}/api/environments/peers/${encodeURIComponent(environmentId)}/conversation-handoffs`,
    'POST',
    opts,
    input,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: unknown;
  };
  if (!response.ok || result?.success !== true)
    throw chatRefusal(
      response,
      result,
      'The paired Station did not take this chat.',
      { apiBase, opts },
    );
  const receipt = parsePeerConversationHandoffReceipt(result.data, {
    environmentId,
  });
  // A success this client cannot read may still have created the chat there.
  if (!receipt)
    throw providerTurnIdentityUnavailable(
      "The paired Station didn't confirm the handoff. Retrying won't create a second chat.",
    );
  return receipt;
}

/** Observe durable handoff effect truth without replaying mutable target setup. */
export async function getConversationHandoffStatus(
  apiBase: string,
  conversationId: string,
  idempotencyKey: string,
  opts?: ClientRequestOptions,
): Promise<ConversationHandoffStatusProjection> {
  const response = await getJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoffs/${encodeURIComponent(idempotencyKey)}`,
    opts,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: ConversationHandoffStatusProjection;
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success || !result.data) {
    throw chatRefusal(
      response,
      result,
      'Conversation handoff status is unavailable.',
      { apiBase, opts },
    );
  }
  return result.data;
}

/** Durably withdraw a request that has no handoff reservation. */
export async function withdrawUnreservedConversationHandoff(
  apiBase: string,
  conversationId: string,
  idempotencyKey: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoffs/${encodeURIComponent(idempotencyKey)}`,
    'DELETE',
    opts,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: { outcome?: string };
    error?: string;
  };
  if (!response.ok || !result.success || result.data?.outcome !== 'withdrawn')
    throw chatRefusal(response, result, 'Station did not confirm withdrawal.', {
      apiBase,
      opts,
    });
}

/**
 * What Station knows about one foreground send, by the idempotency key it
 * carried (`clientTurnId`) into `conversationId`. Read-only: it never sends,
 * claims or releases anything, so a device can ask after losing its
 * connection, or after a restart, whether resending the same key is safe.
 * See `TurnDeliveryInspection` for each outcome. A Station without this
 * lookup answers 404, which surfaces as a refusal, never as `not-received`.
 */
export async function getTurnDelivery(
  apiBase: string,
  conversationId: string,
  clientTurnId: string,
  opts?: ClientRequestOptions & {
    /**
     * The Project the send named, if any. A Project whose default
     * Environment is another Station keeps its turns there, so Station then
     * answers `unknown` rather than claiming the key was never received.
     */
    projectSlug?: string;
  },
): Promise<TurnDeliveryInspection> {
  const { projectSlug, ...requestOptions } = opts ?? {};
  const response = await getJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/turn-deliveries/${encodeURIComponent(clientTurnId)}${projectSlug ? `?projectSlug=${encodeURIComponent(projectSlug)}` : ''}`,
    requestOptions,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: TurnDeliveryInspection;
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success || !result.data) {
    throw chatRefusal(response, result, 'Message delivery is unavailable.', {
      apiBase,
      opts,
    });
  }
  return result.data;
}

/** Reserve one deliberate next-context replacement; the following cold start consumes it. */
export async function reserveConversationContextBoundary(
  apiBase: string,
  conversationId: string,
  input: ConversationContextBoundaryRequest,
  opts?: ClientRequestOptions,
): Promise<ConversationContextBoundaryProjection> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/context-boundary`,
    'POST',
    opts,
    input,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: ConversationContextBoundaryProjection;
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success || !result.data)
    throw chatRefusal(
      response,
      result,
      'Conversation context boundary is unavailable.',
      { apiBase, opts },
    );
  return result.data;
}

export async function getConversationContextBoundaryStatus(
  apiBase: string,
  conversationId: string,
  idempotencyKey: string,
  opts?: ClientRequestOptions,
): Promise<ConversationContextBoundaryProjection> {
  const response = await getJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/context-boundary/${encodeURIComponent(idempotencyKey)}`,
    opts,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: ConversationContextBoundaryProjection;
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success || !result.data)
    throw chatRefusal(
      response,
      result,
      'Conversation context boundary is unavailable.',
      { apiBase, opts },
    );
  return result.data;
}

export async function cancelConversationContextBoundary(
  apiBase: string,
  conversationId: string,
  idempotencyKey: string,
  opts?: ClientRequestOptions,
): Promise<ConversationContextBoundaryProjection> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/context-boundary/${encodeURIComponent(idempotencyKey)}`,
    'DELETE',
    opts,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: ConversationContextBoundaryProjection;
    error?: string;
    code?: string;
  };
  if (!response.ok || !result.success || !result.data)
    throw chatRefusal(
      response,
      result,
      'Conversation context boundary cannot be cancelled.',
      { apiBase, opts },
    );
  return result.data;
}
