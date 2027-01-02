import { isNarrowedDeviceRequest } from '../../security/narrowed-operator-device.js';
import { personStreamCarries } from '../../security/person-stream-audience.js';
import { UnavailableAgentProviderAmbiguousError } from '../../services/execution-target/execution-target-resolver.js';
import {
  START_REMAINING_HEADER,
  withStartDeadline,
} from '../../services/execution-target/start-deadline.js';

export { isCreateRequestHandle as isForegroundDispatchHandle } from '../../services/orchestration/create-request-claims.js';

import { createHash, randomUUID } from 'node:crypto';
import type { AgentDelegationContext } from '@kontourai/station-contracts/agent';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  parseStationAnswerNarrativePublishInput,
  parseStationAnswerNarrativeRemoveInput,
} from '@kontourai/station-contracts/answer-narrative-binding';
import type { StagedAttachmentReference } from '@kontourai/station-contracts/attachment-staging';
import type { AttentionRequestReference } from '@kontourai/station-contracts/attention';
import { ATTENTION_REQUEST_ID_MAX_CHARS } from '@kontourai/station-contracts/attention';
import type { AutomationChatHold } from '@kontourai/station-contracts/automation';
import {
  CHAT_ATTACHMENT_MAX_COMMAND_JSON_BYTES,
  CHAT_ATTACHMENT_MAX_COUNT,
  CHAT_ATTACHMENT_MAX_DATA_URL_LENGTH,
  CHAT_ATTACHMENT_MAX_NAME_LENGTH,
  CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
  type ChatAttachmentInput,
  parseChatAttachmentDataUrl,
  validateChatAttachment,
  validateChatAttachments,
  validatePersistedChatAttachmentDescriptor,
} from '@kontourai/station-contracts/chat-attachment';
import { CHILD_WORK_TRANSCRIPT_PAGE_MAX } from '@kontourai/station-contracts/child-work';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type { UsageLimitContinueOnOptions } from '@kontourai/station-contracts/connection-recovery';
import type {
  ConversationContextBoundaryProjection,
  ConversationContextBoundaryRequest,
} from '@kontourai/station-contracts/conversation-context-boundary';
import {
  COORDINATOR_CLIENT_OBSERVATION_INVALID_CODE,
  COORDINATOR_CLIENT_OBSERVATION_MAX_BYTES,
  type CoordinatorClientObservation,
  type CoordinatorForegroundTurnContext,
  coordinatorObservationFits,
} from '@kontourai/station-contracts/coordinator';
import type {
  CliSessionGroupListPage,
  CliSessionGroupView,
} from '@kontourai/station-contracts/delegation-group';
import {
  CLIENT_PROTOCOL_HEADER,
  readClientProtocolHeader,
  STATION_CONNECTION_REFUSED_CODE,
} from '@kontourai/station-contracts/environment-security';
import {
  CONTINUATION_WORKSPACE_REFUSAL_CODES,
  ENGINE_NO_ANSWER_CODE,
  ENGINE_NOT_READY_CODE,
  type EnvironmentRef,
  EXECUTION_CREDENTIAL_CHANGED_CODE,
  EXECUTION_ENGINE_CHANGED_CODE,
  type ExecutionModelRequest,
  type ExecutionTarget,
  environmentId,
  executionProfileAgentId,
} from '@kontourai/station-contracts/execution-target';
import type { InitialChatMemoryMode } from '@kontourai/station-contracts/knowledge-memory';
import { MANAGED_POLICY_ENGINE_REFUSED_CODE } from '@kontourai/station-contracts/managed-policy-engines';
import {
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type {
  OrchestrationEngineStartWaitFrame,
  OrchestrationSequencedEvent,
  TerminalProcessDetail,
  TerminalProcessSummary,
  TurnDeliveryInspection,
} from '@kontourai/station-contracts/orchestration';
import {
  CONTINUATION_UNCONFIRMED_CODE,
  CONTINUATION_UNSTARTED_CODE,
  CONVERSATION_HANDOFF_REFUSAL_CODES,
  type ConversationDeletionPreview,
  type ConversationInboxQueuedReceipt,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  type OrchestrationQuoteSource,
  QUOTE_SOURCE_MAX_BYTES,
  STAGED_CONVERSATION_HANDOFF_PREVIEW,
  TURN_START_BUSY_CODE,
} from '@kontourai/station-contracts/orchestration';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import type { TaskRoomAttachment } from '@kontourai/station-contracts/project-task-room';
import {
  APPROVAL_MODES,
  type ApprovalMode,
  ATTACHMENT_DISK_LOW_CODE,
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  ATTACHMENT_LIMIT_REACHED_CODE,
  CLIENT_TURN_IN_FLIGHT_CODE,
  CLIENT_TURN_INPUT_CONFLICT_CODE,
  type DelegationProvenance,
  INBOX_KEY_CONFLICT_CODE,
  isSteerConflictCode,
  MEMORY_CONTINUATION_CLIENT_TURN_PREFIX,
  PROVIDER_SESSION_STARTING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
} from '@kontourai/station-contracts/provider';
import { RESOURCE_ENGINE_START_CAPACITY_CODE } from '@kontourai/station-contracts/provider-failure';
import { isRuntimeEventContentDigest } from '@kontourai/station-contracts/runtime-event-content';
import {
  ATTACHED_SESSION_CONTINUATION_REFRESH,
  type CanonicalRuntimeEvent,
  ENGINE_MCP_SERVER_NAME_MAX_CHARS,
  isDeferredRetriableTurnError,
  ORCHESTRATION_STREAM_ACTIVITY_EVENT,
  ORCHESTRATION_STREAM_CAUGHT_UP_EVENT,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { SESSION_INVENTORY_CURRENT_GROUP_IDS } from '@kontourai/station-contracts/session-inventory';
import {
  parseStationSessionInventoryMcpNegotiatedInput,
  STATION_SESSION_INVENTORY_MCP_V2_VERSION,
} from '@kontourai/station-contracts/session-inventory-mcp';
import { SESSION_LIFECYCLE_STATES } from '@kontourai/station-contracts/session-lifecycle';
import type { SkillExperienceStartInputV1 } from '@kontourai/station-contracts/skill-experience';
import {
  TASK_ROOM_CONTEXT_VERSION,
  type TaskRoomContextSnapshot,
  type TaskRoomWorkOutcome,
} from '@kontourai/station-contracts/task-room-work';
import {
  type HostedTenantRegistry,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { PARALLEL_WRITER_REFUSED_CODE } from '@kontourai/station-contracts/workspace-isolation';
import { turnInterruptedContinueBoundaryId } from '@kontourai/station-shared/conversation-message';
import {
  assertDelegationFileSizes,
  DelegationFileRefusal,
} from '@kontourai/station-shared/delegation-files';
import { type Context, Hono } from 'hono';
import type { SSEStreamingApi } from 'hono/streaming';
import type { UnofficialStatusCode } from 'hono/utils/http-status';
import { z } from 'zod/v3';
import { CHAT_INPUT_MAX_CHARS } from '../../../src-shared/chat-input-limits.js';
import { servesSessionInventoryInputRead } from '../../capabilities/station-capability-flags.js';
import {
  ORCHESTRATION_STREAM_REPLAY_MAX_SERIALIZED_BYTES,
  ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD,
} from '../../constants.js';
import {
  managedSettingRefusalBody,
  withoutLockedNoOps,
} from '../../domain/managed-settings.js';
import type { ChatMemoryTurn } from '../../knowledge-store/chat-memory-capture.js';
import { PROVIDER_PROVEN_FINISH_REASONS } from '../../providers/finish-reason-authority.js';
import { providerFailure } from '../../providers/provider-failure.js';
import type {
  RequestDelegationResolver,
  ResolvedRequestDelegation,
} from '../../runtime/agents/request-delegation.js';
import {
  getTenantRequestContext,
  tenantExecutionContextForRequest,
} from '../../runtime/bootstrap/runtime-tenant-context.js';
import type { StationControlDispatchScope } from '../../runtime/mcp/station-control-dispatch-scope.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import {
  type FullAccessGrant,
  mayAnswerServerLogRequest,
  requestMayBeAnAgent,
} from '../../security/coding-authority.js';
import { managedEngineRefusalBody } from '../../security/managed-engine-limits.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import {
  personCredentialRequest,
  personTypedRequest,
} from '../../security/person-authorship.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  resolveClientOriginForRequest,
} from '../../security/runtime-request-security.js';
import { isStationCommand } from '../../security/station-connection-calls.js';
import {
  stationControlRequestAuthority,
  stationControlRequestCurrent,
} from '../../security/station-control-request-authority.js';
import type { AutomationChatHoldReader } from '../../services/automation/automation-chat-hold.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  approvalEventForViewer,
  approvalMessagesForViewer,
} from '../../services/orchestration/approval-choices.js';
import {
  type CliSessionGroupDispatchAdmission,
  type CliSessionGroupHost,
  CliSessionGroups,
  CliSessionGroupUnavailable,
} from '../../services/orchestration/cli-session-group.js';
import {
  CreateRequestCapacityError,
  CreateRequestConflictError,
  CreateRequestIndeterminateError,
  createRequestCallerSession,
  isCreateRequestHandle,
  runForegroundCreateClaim,
} from '../../services/orchestration/create-request-claims.js';
import { assertInheritedDelegationToolPolicy } from '../../services/orchestration/delegation-tool-policy.js';
import { redactInputRequestLinksForReader } from '../../services/orchestration/input-request-link-redaction.js';
import {
  eventWithoutFolder,
  frameWithoutFolder,
  sessionWithoutFolder,
  withoutStartContext,
} from '../../services/orchestration/start-context-cut.js';

/** #3483: an authenticated request that is not a station-control (internal) call. */
function isPersonRequest(request: Request): boolean {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  return principal !== undefined && principal.kind !== 'internal';
}

import { TurnIdempotencySettledError } from '@kontourai/monument';
import { ClientTurnInputConflictError } from '../../providers/adapter-shape.js';
import type { TurnPatchComments } from '../../services/checkpoints/turn-patch-comments.js';
import {
  AnswerAssessmentConflictError,
  AnswerAssessmentModule,
  AnswerAssessmentUnavailableError,
} from '../../services/evidence/answer-assessment-module.js';
import {
  AnswerNarrativeBindingModule,
  AnswerNarrativeConflictError,
  AnswerNarrativeUnavailableError,
} from '../../services/evidence/answer-narrative-binding-module.js';
import type { ExactAnswerBasisModule } from '../../services/evidence/exact-answer-basis-module.js';
import type { ReviewedSourceBasisResolver } from '../../services/evidence/reviewed-source-basis-resolver.js';
import {
  ForegroundMessageIndeterminateError,
  ForegroundMessageTurnIdentityUnavailableError,
} from '../../services/execution-target/execution-target-execution.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import { connectedAccountOwnerIdForTurnAccount } from '../../services/identity/connected-account-owner.js';
import { PrincipalUnresolvedError } from '../../services/identity/principal-resolver.js';
import { actionOperationActorForRequest } from '../../services/operations/action-operation-authority.js';
import {
  type ActionOperationTrackingService,
  beginActionOperationTracking,
  handoffActionOperationId,
} from '../../services/operations/action-operation-tracker.js';
import { ContinuationPlaceRefusedError } from '../../services/orchestration/attached-session-continuation-place.js';
import {
  AttachmentStageError,
  type AttachmentTurnBinding,
} from '../../services/orchestration/attachment-staging-service.js';
import { mayCommandChat } from '../../services/orchestration/chat-command-access.js';
import {
  ConversationDeletedError,
  ConversationDeletionRefusedError,
} from '../../services/orchestration/conversation-deletion.js';
import { ConversationContextBoundaryNotFoundError } from '../../services/orchestration/conversation-lineage.js';
import { CopyingIsOnError } from '../../services/orchestration/copied-chats-deletion.js';
import {
  DelegationAttemptCapacityError,
  DelegationAttemptClaimStore,
  DelegationAttemptConflictError,
  DelegationAttemptExistsError,
  DelegationAttemptPendingError,
  type DelegationAttemptProjection,
} from '../../services/orchestration/delegation-attempt-claim-store.js';
import type { DelegationStagedFiles } from '../../services/orchestration/delegation-files.js';
import {
  type DelegationResultArm,
  type DelegationResultCanceller,
  type DelegationResultDelivery,
  readRemoteDelegatedSettlement,
} from '../../services/orchestration/delegation-result-delivery.js';
import type { DispatchCwdAdmission } from '../../services/orchestration/dispatch-cwd-admission.js';
import type { MemoryExhaustionContinuation } from '../../services/orchestration/memory-exhaustion-continuation.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import {
  AdoptionContinuationInProgressError,
  AdoptionEngineNotReadyError,
  AdoptionSourceActiveError,
  OrchestrationCommandDispatchError,
} from '../../services/orchestration/orchestration-service.js';
import {
  OrchestrationStreamPresence,
  orchestrationStreamPresenceSubjectFromAuthority,
} from '../../services/orchestration/orchestration-stream-presence.js';
import type {
  PeerDelegationRecovery,
  PeerDispatchAttempt,
  PeerDispatchRequest,
} from '../../services/orchestration/peer-delegation-recovery.js';
import type { SessionInventoryAppReadModule } from '../../services/orchestration/session-inventory-app-read-module.js';
import type { SessionInventoryModule } from '../../services/orchestration/session-inventory-module.js';
import {
  type StartOwnerAttribution,
  UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
  VERIFIED_NARROWED_OWNER_ATTRIBUTION,
} from '../../services/orchestration/session-owner-attribution.js';
import { parseExperienceIdentity } from '../../services/orchestration/skill-experience-model.js';
import {
  SOMEBODY_ELSES_PART_CODE,
  SOMEBODY_ELSES_PART_COPY,
  SomebodyElsesPartError,
} from '../../services/orchestration/somebody-elses-part.js';
import {
  ConversationTurnQueuedError,
  type ThreadInboxAttachment,
  type ThreadInboxDelivery,
} from '../../services/orchestration/thread-inbox.js';
import { MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES } from '../../services/orchestration/thread-tool-result-adapter.js';
import {
  foregroundTurnSubmissionDigest,
  type StagedTurnSubmission,
} from '../../services/orchestration/turn-submission-digest.js';
import { verifyMcpPromptOrigin } from '../../services/plugins/mcp-prompt-origin-receipt.js';
import type { TaskConversation } from '../../services/projects/conversation-for-agent.js';
import { isPersonChatRequest } from '../../services/projects/project-chat-defaults.js';
import type { ReceiverExecutionAdmission } from '../../services/projects/project-contribution-service.js';
import {
  RECEIVER_EXECUTION_REFUSAL_COPY,
  ReceiverExecutionRefusal,
} from '../../services/projects/project-contribution-service.js';
import { ProjectWorktreeDirectoryError } from '../../services/projects/project-service.js';
import {
  composeAuthorizedSessionAnswerBasis,
  StationBasisCompositionInvariantError,
} from '../../services/projects/task-basis-module.js';
import { formatTaskRoomPrompt } from '../../services/projects/task-room-context.js';
import {
  type TaskRoomInvocationAdmission,
  TaskRoomWorkAuthorityChangedError,
  type TaskRoomWorkModule,
  type TaskRoomWorkScope,
} from '../../services/projects/task-room-work-module.js';
import {
  WORKTREE_UNAVAILABLE_CODE,
  WorktreeUnavailableError,
} from '../../services/projects/worktree-provisioning-service.js';
import { CLIENT_SESSION_ID_PATTERN } from '../../services/ssh/client-connection-presence.js';
import {
  orchestrationStreamDuration,
  orchestrationStreamPresenceOps,
  orchestrationStreamResumeDecisions,
  orchestrationStreamResumeGap,
  sseOps,
} from '../../telemetry/metrics.js';
import {
  type DelegatedTaskInterruptResult,
  type DelegateTaskInput,
  matchFollowUpTargetBinding,
  PEER_DELEGATION_ATTEMPT_INDETERMINATE_MESSAGE,
  PeerDelegationAttemptDuplicateError,
  PeerDelegationAttemptIndeterminateError,
} from '../../tools/station-control-delegation.js';
import { SCOPED_THREAD_COMMAND_FIELD } from '../../tools/station-control-policy.js';
import { sessionCorrelationBindings } from '../../utils/logger-correlation.js';
import {
  automationChatHeldChangeRefusal,
  automationChatHeldFromRequest,
  automationChatHeldReadRefusal,
  automationChatHeldSendRefusal,
  automationChatHoldAppliesToRequest,
  automationChatSendsOutside,
} from '../automation-chat-held-refusal.js';
import { assertBoundedJsonResponse } from '../chat/bounded-response.js';
import { mayReachRenameRoute } from '../chat/conversation-rename.js';
import {
  errorMessage,
  getBody,
  param,
  usageLimitContinueOnRequestSchema,
  validate,
} from '../schemas/schemas.js';
import { sseKeepalive, streamSSE } from '../sse-response.js';
import { refuseUngrantedDirectoryWorkspace } from '../working-directory-authority.js';
import { adoptSessionTargetSchema } from './adopt-session-target-schema.js';
import {
  fullAccessGrantForRequest,
  fullAccessRefusalFor,
  managedApprovalCeilingFailure,
  refuseAboveManagedCeiling,
  refuseUngrantedCarriedFullAccess,
  refuseUngrantedFullAccess,
  refuseUngrantedPick,
  requestedApprovalMode,
} from './approval-authority.js';
import {
  confirmDefaultSetStart,
  type DefaultSetStartRequest,
  type DelegationTargetDirectory,
  decideDefaultSetStart,
  delegationOptionsForCaller,
  dispatchCwdRefusalFor,
  foregroundDispatchTarget,
  foregroundStartsSession,
  namesAnotherStation,
  newSessionFacts,
  recheckDefaultSetStart,
  refuseCarriedPosture,
  refuseDefaultSetNewTaskTarget,
  refuseOutOfScopeDispatch,
  refuseRemoteForDefaultSetCaller,
  refuseRemoteForStationControlCaller,
  refuseUnavailableTargetAgent,
  scopeDispatch,
  withCallerProjectWorkspace,
  withCanonicalCwd,
  withDefaultSetOwnDirectory,
  withDefaultSetSpawnRecheck,
} from './dispatch-scope.js';
import {
  FOREGROUND_DELIVERY_CAPACITY_MESSAGE,
  ForegroundDeliveryReceiptCapacityError,
  ForegroundDeliveryReceipts,
} from './foreground-delivery-receipts.js';
import { taskRoomAttachmentsSchema } from './task-room-attachment-http.js';

// These are intentional public projections. The typed code/outcome and, when
// available, the receipt/session below give callers evidence to observe; a
// thrown implementation message must not become part of the route Interface.
// The guidance after the first sentence says what a person can do. It
// promises nothing engine-specific: what clears the held start depends on
// the engine, and the refusal a later send gets says which applies
// (`turn_start_held` or `turn_start_held_until_restart`). Nor does it claim
// the next send is refused: when the engine died during the start, its exit
// retires the claim and the conversation simply continues.
const INDETERMINATE_GUIDANCE =
  'Do not retry automatically: check the conversation for that turn. If Station still cannot tell whether it started when you send again, that message is refused and the refusal says what will clear it.';
const FOREGROUND_MESSAGE_INDETERMINATE_ERROR = `Foreground Agent message may have started. ${INDETERMINATE_GUIDANCE}`;
const FOREGROUND_CONTINUATION_INDETERMINATE_ERROR = `Foreground Agent continuation may have started. ${INDETERMINATE_GUIDANCE}`;

const CHECKPOINT_RESTORE_REASONS = new Set([
  'authorization_changed',
  'checkpoint_failed',
  'checkpoint_identity_mismatch',
  'checkpoint_missing',
  'checkpoint_pruned',
  'preview_invalid',
  'repository_config_refused',
  'repository_config_unreadable',
  'restore_verification_failed',
  'workspace_changed',
  'workspace_checkpoint_unsupported',
  'workspace_has_active_turn',
  'workspace_of_active_turn_unknown',
]);

function checkpointRestoreReason(error: unknown): string {
  const reason = error instanceof Error ? error.message : '';
  return CHECKPOINT_RESTORE_REASONS.has(reason) ? reason : 'restore_failed';
}

const reviewedSourceAssociationSchema = z
  .object({
    version: z.literal('station.reviewed-source-association/v1'),
    pluginName: z.string().min(1).max(512),
    sourceClaimId: z.string().min(1).max(512),
    sourceEvidenceId: z.string().min(1).max(512),
    answerClaimId: z.string().min(1).max(512),
    answerCitationEvidenceId: z.string().min(1).max(512),
    owner: z.literal('@kontourai/fieldwork'),
    runId: z.string().min(1).max(512),
    exactRef: z.string().min(1).max(512),
    assessmentRevision: z.number().int().positive(),
    projectId: z.string().min(1).max(512),
    workspaceId: z.string().min(1).max(512),
    principalId: z.string().min(1).max(512),
  })
  .strict();
const answerAssessmentPutSchema = z
  .object({
    expectedAnswer: z.unknown(),
    publicationId: z.string().min(1).max(512),
    bundle: z.unknown(),
    claimId: z.string().min(1).max(512),
    expectedRevision: z.number().int().nonnegative(),
    reviewedSource: reviewedSourceAssociationSchema.optional(),
  })
  .strict();
const answerAssessmentDeleteSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
  })
  .strict();
const answerNarrativePutSchema = z
  .object({
    expectedAnswer: z.unknown(),
    publicationId: z.string().min(1).max(512),
    expectedRevision: z.number().int().nonnegative(),
    ownerId: z.literal('flow-agents.project-narratives/v1'),
    narrativeRef: z.unknown(),
  })
  .strict();
const answerNarrativeDeleteSchema = z
  .object({ expectedRevision: z.number().int().nonnegative() })
  .strict();
const sessionOutputsQuerySchema = z
  .object({
    cursor: z.string().min(1).max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();
/** #3163: a child transcript page, by message offset. */
const childWorkTranscriptQuerySchema = z
  .object({
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(CHILD_WORK_TRANSCRIPT_PAGE_MAX)
      .default(30),
    // The latest messages; a tail read names no offset.
    tail: z.literal('1').optional(),
  })
  .strict()
  .refine((query) => !(query.tail && query.offset > 0), {
    message: 'A tail read names no offset',
  });
const sessionInventoryQueryBaseSchema = z
  .object({
    scope: z.enum(['whole-session', 'current-answer']),
    turnId: z.string().min(1).max(1024).optional(),
  })
  .strict();
const sessionInventoryQuerySchema = sessionInventoryQueryBaseSchema.superRefine(
  (value, ctx) => {
    if (value.scope === 'current-answer' && !value.turnId)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'turnId required' });
    if (value.scope === 'whole-session' && value.turnId)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'turnId not allowed',
      });
  },
);
const sessionInventoryPageQuerySchema = sessionInventoryQueryBaseSchema
  .extend({ continuation: z.string().min(1).max(1024).optional() })
  .superRefine((value, ctx) => {
    if (value.scope === 'current-answer' && !value.turnId)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'turnId required' });
    if (value.scope === 'whole-session' && value.turnId)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'turnId not allowed',
      });
  });
const sessionOutputInspectSchema = z.object({}).strict();

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** #2601: the typed refusals of `deps.resolveRequestDelegation`. */
const DELEGATION_REFUSAL_CODES = new Set([
  'delegation_depth_exceeded',
  'delegation_lineage_unavailable',
  'delegated_tool_blocked',
]);

/**
 * How a repeated follow-up ends: the same key was taken in with another input,
 * or an attempt under it, or another start on the Session, has not finished.
 */
const replyRepeatCodes: ReadonlySet<string> = new Set([
  CLIENT_TURN_INPUT_CONFLICT_CODE,
  CLIENT_TURN_IN_FLIGHT_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  TURN_START_BUSY_CODE,
]);
const continuationWorkspaceCodes: ReadonlySet<string> = new Set(
  CONTINUATION_WORKSPACE_REFUSAL_CODES,
);

function projectWorkspaceUnreachable(error: unknown): boolean {
  const cause = error instanceof WorktreeUnavailableError ? error.cause : error;
  return (
    cause instanceof ProjectWorktreeDirectoryError &&
    cause.reason === 'unreachable'
  );
}

function delegationRefusal(c: Context, error: unknown): Response | undefined {
  const code = errorCode(error);
  // #4515: an engine the managed policy does not allow, with the one body
  // every managed engine refusal carries (the delegation route had no
  // mapping for it and answered 400).
  if (code === MANAGED_POLICY_ENGINE_REFUSED_CODE)
    return c.json(managedEngineRefusalBody(error), 403);
  if (!code || !DELEGATION_REFUSAL_CODES.has(code)) return undefined;
  return c.json({ success: false, error: errorMessage(error), code }, 403);
}

export function isForegroundIndeterminateShape(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code ===
      FOREGROUND_MESSAGE_INDETERMINATE_CODE &&
    (error as { outcome?: unknown }).outcome === 'indeterminate'
  );
}

const chatAttachmentSchema = z
  .object({
    kind: z.enum(['image', 'file']),
    name: z.string().min(1).max(CHAT_ATTACHMENT_MAX_NAME_LENGTH),
    mimeType: z.string().min(1).max(128),
    size: z.number().int().positive(),
    dataUrl: z.string().max(CHAT_ATTACHMENT_MAX_DATA_URL_LENGTH),
  })
  .superRefine((attachment, ctx) => {
    const error = validateChatAttachment(
      attachment as unknown as ChatAttachmentInput,
    );
    if (error) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: error });
    }
  });

const adoptSessionCommandSchema = z.object({
  type: z.literal('adoptSession'),
  sourceThreadId: z.string().min(1).max(512),
  idempotencyKey: z.string().uuid().max(64).optional(),
  target: adoptSessionTargetSchema.optional(),
  continueWhileSourceActive: z.literal(true).optional(),
});

const interruptTurnCommandSchema = z.object({
  type: z.literal('interruptTurn'),
  threadId: z.string().min(1),
  turnId: z.string().optional(),
  // UX audit T1 review: the dispatch key this Stop is aimed at, so a cancel
  // recorded before its turn started can be bound to THAT turn instead of
  // whatever starts next on the thread. Bounded like every other client id on
  // this route; it is only ever compared, never executed or interpolated.
  clientTurnId: z.string().min(1).max(128).optional(),
});

const inspectSteerInputCommandSchema = z.object({
  type: z.literal('inspectSteerInput'),
  threadId: z.string().min(1).max(512),
  input: z.string().trim().min(1).max(CHAT_INPUT_MAX_CHARS),
  turnId: z.string().min(1).max(512).optional(),
  clientInputId: z.string().min(1).max(128),
});

const steerTurnCommandSchema = z.object({
  type: z.literal('steerTurn'),
  threadId: z.string().min(1),
  // archive#2831: this carries a composer draft verbatim (the queued-message
  // steer path sends the same string the composer's 200k courtesy check
  // gates), so it derives from the same declared maximum — the hardcoded
  // 100_000 that lived here refused at half the composer's limit with a
  // generic zod message, exactly the divergence archive#2807 unified away.
  input: z.string().trim().min(1).max(CHAT_INPUT_MAX_CHARS),
  turnId: z.string().optional(),
  clientInputId: z.string().min(1).max(128),
});

const steerTurnOnceCommandSchema = steerTurnCommandSchema.extend({
  type: z.literal('steerTurnOnce'),
  threadId: z.string().min(1).max(512),
  turnId: z.string().min(1).max(512).optional(),
  clientInputId: z.string().min(1).max(128),
});

const stagedAttachmentReferencesSchema = z
  .array(
    z.object({
      stageId: z.string().min(1).max(128),
      clientAttachmentId: z.string().min(1).max(128),
      source: z.literal('current-composer'),
      kind: z.enum(['image', 'file']),
      name: z.string().max(CHAT_ATTACHMENT_MAX_NAME_LENGTH),
      mimeType: z.enum([
        'image/gif',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/json',
        'application/pdf',
        'text/csv',
        'text/markdown',
        'text/plain',
      ]),
      size: z.number().int(),
      digest: z
        .string()
        .max(71)
        .regex(/^sha256-[0-9a-f]{64}$/)
        .transform((value): `sha256-${string}` => `sha256-${value.slice(7)}`),
      expiresAt: z.string().max(40).datetime(),
    }),
  )
  .max(CHAT_ATTACHMENT_MAX_COUNT)
  .optional();

const steerChildWorkCommandSchema = z.object({
  type: z.literal('steerChildWork'),
  threadId: z.string().min(1).max(512),
  childId: z.string().min(1).max(512),
  turnId: z.string().min(1).max(512),
  input: z.union([
    z.string().trim().min(1).max(CHAT_INPUT_MAX_CHARS),
    z
      .object({
        text: z.string().trim().max(CHAT_INPUT_MAX_CHARS),
        attachmentRefs: stagedAttachmentReferencesSchema
          .unwrap()
          .min(1)
          .refine(
            (refs) =>
              refs.every(
                (ref) =>
                  ref.kind === 'image' &&
                  !validatePersistedChatAttachmentDescriptor(ref),
              ) &&
              new Set(refs.map((ref) => ref.stageId)).size === refs.length &&
              new Set(refs.map((ref) => ref.clientAttachmentId)).size ===
                refs.length &&
              refs.reduce((total, ref) => total + ref.size, 0) <=
                CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
          ),
      })
      .strict(),
  ]),
  clientInputId: z.string().min(1).max(128),
});

const experienceIdentitySchema = z
  .object({
    pluginId: z.string().min(1).max(128),
    pluginVersion: z.string().min(1).max(128),
    experienceId: z.string().min(1).max(128),
    incarnation: z.string().min(1).max(128),
    materialization: z.string().min(1).max(128),
    contentDigest: z
      .string()
      .max(71)
      .regex(/^sha256:[a-f0-9]{64}$/),
    definitionDigest: z
      .string()
      .max(64)
      .regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .refine(
    (value) => Boolean(parseExperienceIdentity(value)),
    'Invalid installed experience identity',
  );

const experienceFrameReferenceSchema = z
  .object({
    identity: experienceIdentitySchema,
    eventId: z.string().min(1).max(512),
  })
  .strict();

const respondToRequestCommandSchema = z.object({
  type: z.literal('respondToRequest'),
  expectedSkillExperience: experienceFrameReferenceSchema.optional(),
  threadId: z.string().min(1),
  requestId: z.string().min(1),
  expectedRequestEventId: z
    .string()
    .min(1)
    .max(ATTENTION_REQUEST_ID_MAX_CHARS)
    .optional(),
  decision: z.enum(['accept', 'acceptForSession', 'decline', 'cancel']),
  // Typed, optional: an older client omits it and keeps the per-tool grant.
  // Only an `acceptForSession` answer reads it, and only a request that
  // offered the scope honours it (the adapter's grant computation): `server`
  // for an authentic Station browser call, `rule` for a Claude Bash ask with
  // suggested command prefixes.
  sessionGrantScope: z.enum(['server', 'rule', 'all']).optional(),
  // docs/design/event-content-spill.md: proof the client loaded a spilled
  // request's full content before allowing it. Checked by the service.
  viewedContentDigest: z
    .string()
    // 'sha256-' plus 64 hex digits; the regex fixes the exact shape.
    .max(71)
    .regex(/^sha256-[0-9a-f]{64}$/)
    .optional(),
  // Deprecated (#3390): a pre-0.9 client's harness answer; translated to
  // `content` by the service. Retained for compatibility; new callers use `content`.
  answers: z
    .record(
      z.string().min(1).max(256),
      z
        .object({
          optionIds: z.array(z.string().max(256)).max(32),
          custom: z.string().max(12000).optional(),
        })
        .strict(),
    )
    .optional(),
  // #3390: shape only. Whether it fits the open form is decided by the
  // service against the form itself; nothing here coerces or cuts values.
  content: z
    .record(
      z.string().min(1).max(256),
      z.union([
        z.string().max(12000),
        z.number(),
        z.boolean(),
        z.object({ custom: z.string().max(12000) }).strict(),
        z
          .array(
            z.union([
              z.string().max(512),
              z.object({ custom: z.string().max(12000) }).strict(),
            ]),
          )
          .max(65),
      ]),
    )
    .optional(),
});

const stopSessionCommandSchema = z.object({
  type: z.literal('stopSession'),
  threadId: z.string().min(1),
});

// #2436: a posture decision, recorded and ordered by the server; applied at
// the next session start or turn start whatever path sends it.
const approvalModeSchema = z.enum(
  APPROVAL_MODES as unknown as [ApprovalMode, ...ApprovalMode[]],
);
const setApprovalModeCommandSchema = z.object({
  type: z.literal('setApprovalMode'),
  threadId: z.string().min(1).max(512),
  approvalMode: approvalModeSchema,
  // Compare-and-set: the latest decision's sequence the client had folded
  // when the user picked (`null`: none). Required, so a client that forgets
  // it is refused rather than recorded unconditionally.
  basedOnSequence: z.number().int().nonnegative().nullable(),
});

// #2312: the server re-derives the Draft fact itself; the body names only
// the session.
const discardDraftCommandSchema = z.object({
  type: z.literal('discardDraft'),
  threadId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
});

// The server decides whether the chat may go; the body names only the chat.
const deleteConversationCommandSchema = z.object({
  type: z.literal('deleteConversation'),
  threadId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
});

const releaseUnknownOwnedWorkSchema = z.object({
  type: z.literal('releaseUnknownOwnedWork'),
  threadId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
  confirmation: z.literal('child-process-may-still-be-running'),
});

const sessionTransitionSchema = z.object({
  state: z.enum(SESSION_LIFECYCLE_STATES),
  reason: z
    .enum([
      'blocked_by_user',
      'retry_requested',
      'request_resolved',
      'manual_update',
      'system_recovered',
    ])
    .optional(),
  message: z.string().min(1).optional(),
});

// Exported (archive#2831) for the structural derivation pin in
// __tests__/orchestration-chat-input-limits.test.ts, which walks EVERY
// string field reachable in this union — a new command's text fields are
// seen by that walker without anyone remembering to enumerate them.
export const orchestrationCommandSchema = z.discriminatedUnion('type', [
  adoptSessionCommandSchema,
  interruptTurnCommandSchema,
  steerTurnCommandSchema,
  steerTurnOnceCommandSchema,
  steerChildWorkCommandSchema,
  inspectSteerInputCommandSchema,
  respondToRequestCommandSchema,
  stopSessionCommandSchema,
  setApprovalModeCommandSchema,
  discardDraftCommandSchema,
  deleteConversationCommandSchema,
  releaseUnknownOwnedWorkSchema,
]);

const environmentRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('current') }),
  z.object({
    kind: z.literal('saved'),
    id: z.string().min(1).max(512),
  }),
]);

const workspaceTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('project'),
    projectSlug: z.string().min(1).max(512),
    cwd: z.string().min(1).max(4_096).optional(),
  }),
  z.object({
    kind: z.literal('directory'),
    cwd: z.string().min(1).max(4_096),
  }),
  // #484 phase A: explicit portable execution intent — consent identity,
  // not an address. A receiver from before this slice refuses the whole
  // workspace object here (fail-closed), never a stripped-field fallback.
  z.object({
    kind: z.literal('project-portable'),
    portableProjectId: z.string().min(1).max(512),
    resourceId: z.string().min(1).max(512),
  }),
  // #2875 slice 1: the portable intent plus a version requirement. Mode,
  // scheme and guarantees are bounded open strings HERE on purpose: the
  // receiver refuses an unsupported value with a typed code naming the
  // dimension (execution-preparation.ts), never a generic 400.
  z.object({
    kind: z.literal('project-portable-prepared'),
    portableProjectId: z.string().min(1).max(512),
    resourceId: z.string().min(1).max(512),
    preparation: z.object({
      protocol: z.string().min(1).max(128),
      mode: z.string().min(1).max(64),
      version: z.object({
        scheme: z.string().min(1).max(64),
        value: z.string().min(1).max(256),
      }),
      guarantees: z.array(z.string().min(1).max(64)).min(1).max(8),
    }),
  }),
]);

const executionTargetSchema = z.object({
  environment: environmentRefSchema.optional(),
  agent: z.union([
    z.string().min(1).max(64),
    z
      .object({
        kind: z.literal('agent-execution-override'),
        agent: z.string().min(1).max(64),
        executionAgent: z.string().min(1).max(64),
        expectedDefinitionFingerprint: z
          .string()
          .max(71)
          .regex(/^sha256:[0-9a-f]{64}$/)
          .optional(),
      })
      .strict(),
  ]),
  model: z
    .object({
      override: z.string().min(1).max(512).optional(),
      options: z.record(z.unknown()).optional(),
    })
    .optional(),
  workspace: workspaceTargetSchema.optional(),
  // A precondition the resolver can only refuse on (never a selector). The
  // inner objects are strict so a field that would read as one is rejected.
  expectedEngine: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('station') }).strict(),
      z
        .object({
          kind: z.literal('connection'),
          connectionId: z.string().min(1).max(256),
        })
        .strict(),
    ])
    .optional(),
  // A precondition like `expectedEngine`: the credential selection the caller
  // was shown. The resolver can only refuse on it.
  expectedCredential: z
    .object({
      profileRef: z.string().min(1).max(256).nullable(),
      namespace: z.string().min(8).max(64).optional(),
    })
    .strict()
    .optional(),
});

function normalizeExecutionTarget(
  target: z.infer<typeof executionTargetSchema>,
  defaultEnvironment: EnvironmentRef = { kind: 'current' },
): ExecutionTarget {
  const selectedEnvironment = target.environment ?? defaultEnvironment;
  const { expectedEngine, ...rest } = target;
  return {
    ...rest,
    ...(expectedEngine
      ? {
          expectedEngine:
            expectedEngine.kind === 'station'
              ? { kind: 'station' as const }
              : {
                  kind: 'connection' as const,
                  connectionId: engineConnectionId(expectedEngine.connectionId),
                },
        }
      : {}),
    environment:
      selectedEnvironment.kind === 'saved'
        ? { kind: 'saved', id: environmentId(selectedEnvironment.id) }
        : { kind: 'current' },
    agent:
      typeof target.agent === 'string'
        ? agentId(target.agent)
        : {
            ...target.agent,
            agent: agentId(target.agent.agent),
            executionAgent: agentId(target.agent.executionAgent),
          },
  };
}

// archive#2807: the turn-starting text bounds below derive from the same
// declared prompt maximum the UI composer and `/chat`'s chatSchema use — a
// hardcoded literal here would make the composer's courtesy check lie the
// moment the constant moves. archive#2831 closed the last known gap on this
// seam: `steerTurnCommandSchema.input` (a composer draft, above) now derives
// too. These schemas are exported for the derivation pin (behavioral, for
// the message-shaped fields) and the structural walker (every string field
// of every exported schema here) in
// __tests__/orchestration-chat-input-limits.test.ts.
const agentDelegationContextSchema = z.object({
  mode: z.literal('isolated-child'),
  depth: z.number().int().min(1).max(64),
  maxDepth: z.number().int().min(1).max(64),
  parentAgentSlug: z.string().min(1).max(64),
  parentConversationId: z.string().min(1).max(512).optional(),
  rootAgentSlug: z.string().min(1).max(64),
  rootConversationId: z.string().min(1).max(512).optional(),
  allowedTools: z.array(z.string().min(1).max(256)).max(256).optional(),
  toolAllowlistConstraints: z
    .array(z.array(z.string().min(1).max(256)).max(256))
    .max(64)
    .optional(),
  blockedTools: z.array(z.string().min(1).max(256)).max(256).optional(),
  denyApprovals: z.boolean().optional(),
});

function delegationAttachmentValidationRefusal(
  issues: z.ZodIssue[],
): { code: string; error: string } | undefined {
  const issue = issues.find(
    ({ path }) => path.includes('attachmentRefs') || path[0] === 'attachments',
  );
  if (!issue) return undefined;
  const code =
    issue.code === 'too_big' && issue.type === 'array'
      ? 'delegation_files_count'
      : issue.code === 'invalid_type' && issue.expected === 'never'
        ? 'delegation_files_unsupported'
        : 'delegation_files_ref_invalid';
  const refusal = new DelegationFileRefusal(code);
  return { code, error: errorMessage(refusal) };
}

function validateFiles<T>(schema: z.ZodSchema<T>) {
  return validate(schema, { refusal: delegationAttachmentValidationRefusal });
}

export const delegateTaskSchema = z.object({
  expectedPeerUpdatedAt: z.number().int().safe().nonnegative().optional(),
  appearanceProposal: z.boolean().optional(),
  clientTurnId: z.string().min(1).max(200),
  attachmentRefs: stagedAttachmentReferencesSchema,
  // Inline bytes are not a delegation transport; never silently discard them.
  attachments: z.never().optional(),
  prompt: z.string().trim().min(1).max(CHAT_INPUT_MAX_CHARS),
  target: executionTargetSchema,
  parentTaskId: z.string().min(1).max(512).optional(),
  taskRoomRequest: z
    .object({
      taskId: z.string().min(1).max(160),
      taskCreatedAt: z.string().min(1).max(40),
      operationId: z.string().min(1).max(160),
      attachments: taskRoomAttachmentsSchema.optional(),
      context: z
        .object({
          version: z.literal(TASK_ROOM_CONTEXT_VERSION),
          // 64 hex chars; the explicit .max() keeps the bound machine-visible
          // to the seam walker (regex length is not).
          digest: z
            .string()
            .max(64)
            .regex(/^[0-9a-f]{64}$/),
        })
        .strict()
        .optional(),
    })
    .strict()
    .optional(),
  /**
   * #2601: a CLAIM, like `/chat/delegated`'s. `deps.resolveRequestDelegation`
   * derives the context from a verified caller, keeps it only when Station's
   * own engine attested it, and passes a peer Station's forward through.
   */
  delegation: agentDelegationContextSchema.optional(),
  delegationAttestation: z.string().min(1).max(128).optional(),
  /**
   * #485 receiver request-claim slice: CLOSED, OPT-IN correlation for
   * portable delegation creates. Opaque caller-minted token — never an
   * authorization by itself; the receiver keys its durable claim by the
   * VERIFIED delegation peer grant plus this token. Senders must gate the
   * field on the receiver's advertised `delegationAttemptClaims` handshake
   * capability: an older receiver would silently strip it here (its schema
   * never had the field) and the sender would falsely believe a claim
   * exists. Legacy bodies without the field are byte-unchanged.
   */
  attemptId: z
    .string()
    // 128 = 1 + 127 from the charset regex below. The explicit .max() keeps
    // the bound machine-visible to the seam walker (regex length is not).
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)
    .optional(),
});

const groupTaskFields = delegateTaskSchema
  .pick({ prompt: true, target: true, parentTaskId: true })
  .strict();

function isLocalGroupTask({
  target,
}: z.infer<typeof groupTaskFields>): boolean {
  return (
    (target.environment?.kind ?? 'current') === 'current' &&
    target.expectedEngine?.kind === 'connection' &&
    target.workspace?.kind !== 'project-portable' &&
    target.workspace?.kind !== 'project-portable-prepared'
  );
}

const groupTaskSchema = groupTaskFields.refine(
  isLocalGroupTask,
  'Session groups require a local, explicitly bound external engine.',
);
const groupSeatIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const groupCreateSchema = z
  .object({
    operationId: groupSeatIdSchema,
    members: z
      .array(
        groupTaskFields
          .extend({
            seatId: groupSeatIdSchema,
            needs: z.array(groupSeatIdSchema).max(32).default([]),
          })
          .refine(isLocalGroupTask),
      )
      .min(1)
      .max(32),
    maxConcurrent: z.number().int().min(1).max(32),
    maxDispatches: z.number().int().min(0).max(32).optional(),
    deadlineAt: z.number().int().positive(),
  })
  .strict();

const inputRequestReferenceSchema = z.object({
  threadId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
  requestId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
  requestEventId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
});
const skillExperienceSelectionSchema = z
  .object({
    identity: experienceIdentitySchema,
    inputs: z
      .record(z.string().max(128), z.string().max(CHAT_INPUT_MAX_CHARS))
      .refine(
        (value) => Object.keys(value).length <= 32,
        'Too many experience inputs',
      ),
    expectedPreviousInvocationEventId: z.string().min(1).max(512).optional(),
    attachmentInputs: z
      .record(
        z.string().max(128),
        z.array(z.number().int().min(0).max(4)).max(5),
      )
      .refine(
        (value) => Object.keys(value).length <= 32,
        'Too many attachment inputs',
      )
      .optional(),
  })
  .strict();

export const foregroundMessageObjectSchema = z.object({
  skillExperience: skillExperienceSelectionSchema.optional(),
  expectedInputRequest: inputRequestReferenceSchema.optional(),
  target: executionTargetSchema,
  // An image-only turn is meaningful: the attachment is the prompt. Keep the
  // text bound, but let the object-level check below require either text or an
  // attachment rather than silently rejecting a caption-less pasted image.
  message: z.string().max(CHAT_INPUT_MAX_CHARS),
  mcpPromptOrigin: z
    .object({
      serverId: z.string().min(1).max(256),
      name: z.string().min(1).max(256),
      receipt: z.string().min(1).max(4096),
    })
    .strict()
    .optional(),
  conversationId: z.string().min(1).max(512).optional(),
  // #6067: start the conversation without Station's default orchestration
  // tools. Restrict-only, and read only when this send starts a conversation;
  // an older Station strips the key and has no default tools to withhold.
  stationTools: z.literal('none').optional(),
  ambientContext: z.string().max(4000).optional(),
  attachments: z
    .array(chatAttachmentSchema)
    .max(CHAT_ATTACHMENT_MAX_COUNT)
    .superRefine((attachments, ctx) => {
      const error = validateChatAttachments(
        attachments as unknown as ChatAttachmentInput[],
      );
      if (error) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: error });
      }
    })
    .optional(),
  attachmentRefs: stagedAttachmentReferencesSchema,
  // Station's own continuation after a memory kill owns its key prefix; a
  // client claiming one could pre-empt that continuation.
  clientTurnId: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (key) => !key.startsWith(MEMORY_CONTINUATION_CLIENT_TURN_PREFIX),
      'This clientTurnId prefix is reserved for Station.',
    )
    .optional(),
  // #2436: a posture decision this send carries (a pick made before the chat
  // had a session, or while offline). Recorded on receipt, before the turn.
  setApprovalMode: approvalModeSchema.optional(),
  setApprovalModeBasedOn: z.number().int().nonnegative().nullable().optional(),
  // The person's personal per-engine default, a hint below the Agent's and
  // the Project's defaults (`recordPersonalApprovalDefault`), never a pick.
  personalApprovalDefault: z.enum(['ask', 'auto', 'never']).optional(),
});

const observationId = z.string().min(1).max(512);
const observationTitle = z.string().max(512).optional();
const observationStatus = z.string().min(1).max(80);
const observationCount = z.number().int().nonnegative().safe();
const observationItemsMax = COORDINATOR_CLIENT_OBSERVATION_MAX_BYTES;
const clientObservationSchema = z
  .object({
    capturedAt: z.string().max(40).datetime({ offset: true }),
    omittedCount: observationCount,
    visibleTasks: z
      .array(
        z
          .object({
            id: observationId,
            projectSlug: observationId.optional(),
            title: observationTitle,
            status: observationStatus,
          })
          .strict(),
      )
      .max(observationItemsMax),
    openApprovals: z
      .object({
        count: observationCount,
        ids: z.array(observationId).max(observationItemsMax),
      })
      .strict(),
    activeRuns: z
      .array(
        z
          .object({
            id: observationId,
            sessionId: observationId.optional(),
            projectSlug: observationId.optional(),
            status: observationStatus,
          })
          .strict(),
      )
      .max(observationItemsMax),
    visibleBoards: z
      .array(
        z
          .object({
            slug: observationId,
            title: observationTitle,
          })
          .strict(),
      )
      .max(observationItemsMax),
    route: z
      .object({
        path: z.string().min(1).max(2048).startsWith('/'),
        projectSlug: observationId.optional(),
      })
      .strict(),
  })
  .strict()
  .refine(
    ({ openApprovals }) => openApprovals.ids.length <= openApprovals.count,
  )
  .refine(coordinatorObservationFits);

class InvalidClientObservation extends Error {
  readonly code = COORDINATOR_CLIENT_OBSERVATION_INVALID_CODE;
  constructor() {
    super(
      'clientObservation must be a valid Coordinator UI snapshot of at most 16 KiB.',
    );
  }
}

/**
 * #3568: the follow-up a `/chat` send hands to its conversation's inbox when
 * the conversation is busy, or undefined when this send cannot be held there.
 * Only a plain continuation can: the inbox replays it through the
 * conversation's persisted binding later, without this request. Files can
 * wait with it when the host stores them (`filesQueueable`): their bytes go
 * to the attachment blob store and placement reads them back. A visual skill
 * start, an input reply, an approval pick, a delegated or another Station's
 * target all need this request's own authority, so they are refused when
 * busy, as before.
 */
function inboxFollowUpOf(
  body: z.infer<typeof foregroundMessageObjectSchema> & {
    whenBusy?: 'queue';
    automaticBackground?: true;
  },
  options: { delegated: boolean; remote: boolean; filesQueueable: boolean },
):
  | {
      conversationId: string;
      clientTurnId: string;
      message: string;
      ambientContext?: string;
      model?: ExecutionModelRequest;
      automaticBackground?: true;
    }
  | undefined {
  if (
    body.whenBusy !== 'queue' ||
    !body.conversationId ||
    !body.clientTurnId ||
    options.delegated ||
    options.remote ||
    ((body.attachments?.length || body.attachmentRefs?.length) &&
      !options.filesQueueable) ||
    body.skillExperience ||
    body.mcpPromptOrigin ||
    body.expectedInputRequest ||
    body.setApprovalMode !== undefined ||
    requestedApprovalMode(body.target.model?.options) !== undefined
  )
    return undefined;
  return {
    conversationId: body.conversationId,
    clientTurnId: body.clientTurnId,
    message: body.message,
    ...(body.automaticBackground ? { automaticBackground: true } : {}),
    ...(body.ambientContext ? { ambientContext: body.ambientContext } : {}),
    ...(body.target.model
      ? { model: body.target.model as ExecutionModelRequest }
      : {}),
  };
}

/** A refusal that only says the conversation is busy: the inbox can hold it. */
const INBOX_BUSY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  PROVIDER_TURN_IN_PROGRESS_CODE,
  PROVIDER_SESSION_STARTING_CODE,
]);

function requireMessageOrAttachment(
  value: {
    message: string;
    attachments?: unknown[];
    attachmentRefs?: unknown[];
  },
  ctx: z.RefinementCtx,
): void {
  if (value.attachments?.length && value.attachmentRefs?.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['attachmentRefs'],
      message:
        'Inline attachments and staged attachment references cannot be combined.',
    });
    return;
  }
  if (
    value.message.trim().length > 0 ||
    value.attachments?.length ||
    value.attachmentRefs?.length
  )
    return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: ['message'],
    message: 'A message or attachment is required.',
  });
}

/**
 * #2436: a carried approval pick must name its compare-and-set basis
 * (`setApprovalModeBasedOn`, `null` when the client had seen no decision).
 * Without one, a client bug would skip compare-and-set silently.
 */
function requireApprovalPickBasis(
  value: { setApprovalMode?: unknown; setApprovalModeBasedOn?: unknown },
  ctx: z.RefinementCtx,
): void {
  if (
    value.setApprovalMode !== undefined &&
    value.setApprovalModeBasedOn === undefined
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['setApprovalModeBasedOn'],
      message:
        'setApprovalModeBasedOn is required with setApprovalMode (null when no decision had been seen).',
    });
}

function requireForegroundBody(
  value: Parameters<typeof requireMessageOrAttachment>[0] & {
    setApprovalMode?: unknown;
    setApprovalModeBasedOn?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  requireApprovalPickBasis(value, ctx);
  requireMessageOrAttachment(value, ctx);
}

const composerMessageSchema = foregroundMessageObjectSchema.extend({
  startWorkspaceMode: z.enum(['shared', 'worktree']).optional(),
});

// #3568: only POST /chat (and its /background sibling, which never queues)
// takes `whenBusy`. An older Station strips the unknown key and refuses a busy
// send as it always did, so the client keeps holding the message.
export const foregroundMessageSchema = composerMessageSchema
  .extend({
    whenBusy: z.literal('queue').optional(),
    clientObservation: z.unknown().optional(),
  })
  .superRefine(requireForegroundBody);
// A distinct route prevents an older host from silently stripping a privacy choice.
const initialMemoryMessageSchema = composerMessageSchema
  .extend({
    initialChatMemoryMode: z.enum(['read-only', 'temporary']),
  })
  .superRefine(requireForegroundBody);
const delegatedForegroundMessageSchema = foregroundMessageObjectSchema
  .extend({
    delegation: agentDelegationContextSchema,
    // #2601: Station's own engine's attestation for `delegation`; verified,
    // never trusted, by `deps.resolveRequestDelegation`.
    delegationAttestation: z.string().min(1).max(128).optional(),
  })
  .superRefine(requireForegroundBody);

// Exported (archive#2831) for the structural derivation pin in
// __tests__/orchestration-chat-input-limits.test.ts: this continuation body
// starts turns too, so its string fields must be walked like every other
// turn-entry schema on this seam.
export const continueForegroundMessageSchema = foregroundMessageObjectSchema
  .omit({
    target: true,
    conversationId: true,
  })
  .extend({
    clientObservation: z.unknown().optional(),
    // A continuation is remote-capable. Never silently strip a current-host
    // reference: that would hide a cross-host byte dispatch from the caller.
    attachmentRefs: z.never().optional(),
    mcpPromptOrigin: z.never().optional(),
    environment: environmentRefSchema.optional(),
    // The persisted binding, not this continuation request, owns execution
    // identity. Preserve legacy clients that sent a scalar `model` field by
    // dropping it; an object is the explicit, validated next-turn override.
    model: z.preprocess(
      (value) =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
          ? value
          : undefined,
      executionTargetSchema.shape.model,
    ),
  })
  .superRefine(requireForegroundBody);

const inboxMessageSchema = z
  .string()
  .max(CHAT_INPUT_MAX_CHARS)
  .refine((message) => Boolean(message.trim()));

export const conversationInboxBodySchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('choose-model'),
      key: z.string().min(1).max(200),
      held: z.string().min(1).max(256),
      model: z.string().trim().min(1).max(256),
      all: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('resend'),
      key: z.string().min(1).max(200),
      previous: z.string().max(CHAT_INPUT_MAX_CHARS),
      message: inboxMessageSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('edit'),
      key: z.string().min(1).max(200),
      previous: z.string().max(CHAT_INPUT_MAX_CHARS),
      message: inboxMessageSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('move'),
      key: z.string().min(1).max(200),
      neighbor: z.string().min(1).max(200),
      direction: z.enum(['up', 'down']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('promote'),
      key: z.string().uuid(),
      source: z.string().min(1).max(200),
      message: inboxMessageSchema,
      expectedTurn: z.string().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      kind: z.literal('steer'),
      key: z.string().min(1).max(128),
      message: inboxMessageSchema,
      expectedHead: z.string().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      kind: z.literal('follow-up'),
      key: z.string().min(1).max(128),
      message: inboxMessageSchema,
      expectedHead: z.string().min(1).max(4096).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('display'),
      key: z.string().min(1).max(128),
      message: inboxMessageSchema,
      expectedHead: z.string().min(1).max(4096).optional(),
    })
    .strict(),
]);

export const conversationHandoffSchema = foregroundMessageObjectSchema
  .extend({
    // A handoff may target another Station; current-host staged references
    // have no portable byte authority and must be refused at validation.
    attachmentRefs: z.never().optional(),
    mcpPromptOrigin: z.never().optional(),
    idempotencyKey: z.string().min(1).max(200),
    stagedHandoff: z
      .object({
        expectedCurrentSessionId: z.string().min(1).max(512),
        contextPolicy: z.literal('continue-from-history'),
      })
      .strict()
      .optional(),
  })
  .superRefine(requireApprovalPickBasis)
  .superRefine((body, ctx) => {
    if (body.stagedHandoff && !body.target.expectedEngine) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['target', 'expectedEngine'],
        message: 'A staged Agent change requires the selected engine binding.',
      });
    }
  });

const conversationContextBoundarySchema = z.object({
  attachmentRefs: z.never().optional(),
  attachments: z.never().optional(),
  policy: z.enum(['continue-from-history', 'empty-next-cold-start']),
  idempotencyKey: z.string().min(1).max(200),
  expectedCurrentSessionId: z.string().min(1).max(512),
});

const delegationOptionsSchema = z.object({
  attachmentRefs: z.never().optional(),
  attachments: z.never().optional(),
  environmentId: z.string().min(1).max(512).optional(),
  projectSlug: z.string().min(1).max(512).optional(),
  projectPath: z.string().min(1).max(4_096).optional(),
});

const delegatedTaskListQuerySchema = z.object({
  environmentId: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const delegatedTaskQuerySchema = z.object({
  includeSettlement: z.literal('1').optional(),
  settlementAttemptId: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)
    .optional(),
  environmentId: z.string().min(1).max(512).optional(),
});

const delegatedTaskEventsQuerySchema = z.object({
  environmentId: z.string().min(1).max(512).optional(),
  cursor: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const continueDelegatedTaskBodySchema = z.object({
  clientTurnId: z.string().min(1).max(200),
  taskRoomReply: z
    .object({
      taskId: z.string().min(1).max(256),
      taskCreatedAt: z.string().max(40).datetime(),
      operationId: z.string().min(1).max(128),
      attachments: taskRoomAttachmentsSchema.optional(),
      attachBrief: z.boolean().optional(),
    })
    .strict()
    .optional(),
  attachmentRefs: z.never().optional(),
  attachments: z.never().optional(),
  message: z.string().min(1).max(CHAT_INPUT_MAX_CHARS),
  // `delegatedInputAnswers`: deliver `message` only as the answer to this
  // exact open input request on the task's current Session.
  expectedInputRequest: inputRequestReferenceSchema.optional(),
  environmentId: z.string().min(1).max(512).optional(),
  model: z.string().min(1).max(512).optional(),
  // archive#978: per-invocation settings passthrough on a follow-up turn.
  modelOptions: z.record(z.unknown()).optional(),
});

/** Decorate a delegated-task snapshot's open request for the reading caller. */
function withCallerCanRespond(
  data: unknown,
  mayAnswer: (taskId: string, requestType: string | undefined) => boolean,
): unknown {
  if (!data || typeof data !== 'object') return data;
  const snapshot = data as {
    taskId?: unknown;
    pendingRequest?: { type?: unknown } & Record<string, unknown>;
  };
  if (typeof snapshot.taskId !== 'string' || !snapshot.pendingRequest)
    return data;
  const requestType =
    typeof snapshot.pendingRequest.type === 'string'
      ? snapshot.pendingRequest.type
      : undefined;
  return {
    ...snapshot,
    pendingRequest: {
      ...snapshot.pendingRequest,
      callerCanRespond: mayAnswer(snapshot.taskId, requestType),
    },
  };
}

const respondToDelegatedTaskBodySchema = z.object({
  attachmentRefs: z.never().optional(),
  attachments: z.never().optional(),
  requestId: z.string().min(1).max(512),
  decision: z.enum(['accept', 'acceptForSession', 'decline', 'cancel']),
  environmentId: z.string().min(1).max(512).optional(),
});

const interruptDelegatedTaskBodySchema = z.object({
  attachmentRefs: z.never().optional(),
  attachments: z.never().optional(),
  environmentId: z.string().min(1).max(512).optional(),
  turnId: z.string().min(1).max(512).optional(),
});

const sessionEventPageQuerySchema = z.object({
  afterSequence: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * The de facto "client closed request" status (#5846): a Session request
 * whose caller went away before Station answered.
 */
const CLIENT_CLOSED_REQUEST_STATUS: number = 499;
/** The most sessions one `GET /sessions/read-model?limit` asks for. */
const SESSION_READ_MODEL_MAX_LIMIT = 1_000;
/**
 * #4992: the shortest interval between snapshot reconciles on one `/events`
 * stream that has fallen back from per-frame delivery. One second bounds the
 * read model rebuilds a backlogged subscriber can cause during sustained
 * streaming; its non-durable state is at most that much older.
 */
const SSE_OVERFLOW_RECONCILE_MIN_INTERVAL_MS = 1_000;

const sessionEventWindowQuerySchema = z.object({
  direction: z.literal('newest').optional(),
  cursor: z.string().min(1).max(512).optional(),
  turnLimit: z.coerce.number().int().min(1).max(20).default(10),
});

interface DelegateTaskRequest {
  expectedPeerUpdatedAt?: number;
  sessionGroupAdmission?: CliSessionGroupDispatchAdmission;
  createRequestCallerSessionId?: string;
  taskRoomAttachments?: ChatAttachmentInput[];
  delegatedAppearance?: { ownerId: string; parentSessionId: string };
  delegationGrantParent?: import('../../security/confinement/delegation-grants.js').VerifiedDelegationGrantParent;
  stagedFiles?: DelegationStagedFiles;
  prompt: string;
  /** Human-authored room title, before the provider brief is appended. */
  title?: string;
  target: ExecutionTarget;
  parentTaskId?: string;
  sessionId?: string;
  taskRoomInvocationAdmission?: TaskRoomInvocationAdmission;
  /** #2601: `deps.resolveRequestDelegation`'s derivation, never body JSON. */
  delegation?: AgentDelegationContext;
  /** #3323: how the route came by `delegation`; never body JSON. */
  delegationProvenance?: DelegationProvenance;
  userId: string;
  principal?: PrincipalRef;
  /**
   * Station #90 lane D (B2/D2): REQUIRED so every construction of a
   * session-starting request names its owner attribution explicitly (the
   * compiler enumerates them). `undefined` means "not an agent dispatch";
   * see `resolveDispatchActor`.
   */
  ownerAttribution: StartOwnerAttribution | undefined;
  /** #2493: `resolveDispatchActor`'s grant; REQUIRED like `ownerAttribution`. */
  fullAccessGrant: FullAccessGrant | null;
  /** #2873: `scopeDispatch`'s decision, run again at the engine spawn. */
  dispatchCwdAdmission?: DispatchCwdAdmission;
  clientOrigin?: ClientOrigin;
  /**
   * #484 controller/receiver split: for a `project-portable` workspace
   * intent, the route composes this server-only mint callable (bound to the
   * current request credential) instead of an admission — the admission is
   * minted inside `delegateTask` ONLY when this Station is the actual local
   * executor, so a controlling sender never needs a local offer. Never
   * public JSON (a function cannot cross it; the route schema strips it).
   */
  authorizeReceiverExecution?: (workspace: {
    portableProjectId: string;
    resourceId: string;
  }) => Promise<ReceiverExecutionAdmission>;
  /**
   * #484 no-onward-hop: the server-resolved paired-device kind for the
   * inbound credential, composed from the verified device record — never
   * body, userId, or metadata. Present only for portable intents.
   */
  inboundDeviceKind?: 'device' | 'delegation';
  /** Server-bound sender authority, checked again before forwarding. */
  isRequestAuthorityCurrent?: () => boolean;
  /**
   * #485: the validated opt-in attempt correlation id from the request
   * body (closed charset/bounds at the schema above). Forwarded in the
   * portable peer body; claimed on THIS Station only when the verified
   * caller grant composes below and this Station is the executing
   * receiver. Never an authorization by itself.
   */
  clientTurnId?: string;
  createRequestIntent?: unknown;
  delegationAttemptId?: string;
  peerAttemptRecovery?: DelegateTaskInput['peerAttemptRecovery'];
  /**
   * #485: the verified delegation-kind device grant behind the CURRENT
   * request, resolved by the runtime from the middleware-owned principal
   * (never body/user labels). Required, together with the claim owner, for
   * a receiver-local attempt claim and for the authorized lookup.
   */
  delegationAttemptCaller?: { readonly deviceId: string };
}

interface ForegroundMessageRequest extends CoordinatorForegroundTurnContext {
  initialChatMemoryMode?: InitialChatMemoryMode;
  initializeChatMemory?: (id: string) => void;
  /** #4827: see `ForegroundMessageInput.personAuthored`. */
  personAuthored?: true;
  skillExperience?: SkillExperienceStartInputV1;
  expectedInputRequest?: AttentionRequestReference;
  target: ExecutionTarget;
  message: string;
  mcpPromptOrigin?: import('@kontourai/station-contracts/mcp-prompts').VerifiedMcpPromptOrigin;
  conversationId?: string;
  /** #6067: see `ForegroundMessageInput.stationTools`. */
  stationTools?: 'none';
  attachments?: ChatAttachmentInput[];
  stagedSubmission?: StagedTurnSubmission;
  resolveAttachments?: (binding: {
    threadId: string;
    clientTurnId: string;
  }) => ChatAttachmentInput[];
  ambientContext?: string;
  clientTurnId?: string;
  /** #3568: stops only a same-key retry's join wait (`ForegroundMessageInput.joinWaitSignal`). */
  joinWaitSignal?: AbortSignal;
  /** #2436: see `ForegroundMessageInput.setApprovalMode`. */
  setApprovalMode?: ApprovalMode;
  setApprovalModeBasedOn?: number | null;
  userId: string;
  /**
   * archive#4075 stage 2: the dispatching caller's resolved `PrincipalRef`,
   * additive alongside `userId` — carried to `sendTurn`'s dispatch context
   * so the resulting `turn.started` is attributed at emit time. `undefined`
   * on the legacy test-only `getUserId` path (see `resolveActorPrincipal`).
   */
  principal?: PrincipalRef;
  /**
   * Station #90 lane D (B2/D2): REQUIRED so every construction of a
   * session-starting request names its owner attribution explicitly (the
   * compiler enumerates them). `undefined` means "not an agent dispatch";
   * see `resolveDispatchActor`.
   */
  ownerAttribution: StartOwnerAttribution | undefined;
  /** #2493: `resolveDispatchActor`'s grant; REQUIRED like `ownerAttribution`. */
  fullAccessGrant: FullAccessGrant | null;
  /** #2873: `scopeDispatch`'s decision, run again at the engine spawn. */
  dispatchCwdAdmission?: DispatchCwdAdmission;
  clientOrigin?: ClientOrigin;
  /** #3323: how the route came by the stamped delegation; never body JSON. */
  delegationProvenance?: DelegationProvenance;
  /** See `ForegroundMessageInput.personChatStart`; derived here, never body JSON. */
  personChatStart?: true;
  /** See `ForegroundMessageInput.personalApprovalDefault`. */
  personalApprovalDefault?: ApprovalMode;
}

interface ContinueForegroundMessageRequest
  extends CoordinatorForegroundTurnContext {
  conversationId: string;
  /** #3568: stops only a same-key retry's join wait (`ForegroundMessageInput.joinWaitSignal`). */
  joinWaitSignal?: AbortSignal;
  environment?: EnvironmentRef;
  model?: ExecutionModelRequest;
  /** #2436: see `ForegroundMessageInput.setApprovalMode`. */
  setApprovalMode?: ApprovalMode;
  setApprovalModeBasedOn?: number | null;
  message: string;
  attachments?: ChatAttachmentInput[];
  ambientContext?: string;
  clientTurnId?: string;
  userId: string;
  /** archive#4075 stage 2 review round 1 (F1) — see ForegroundMessageRequest.principal. */
  principal?: PrincipalRef;
  /**
   * Station #90 lane D (B2/D2): REQUIRED so every construction of a
   * session-starting request names its owner attribution explicitly (the
   * compiler enumerates them). `undefined` means "not an agent dispatch";
   * see `resolveDispatchActor`.
   */
  ownerAttribution: StartOwnerAttribution | undefined;
  /** #2493: `resolveDispatchActor`'s grant; REQUIRED like `ownerAttribution`. */
  fullAccessGrant: FullAccessGrant | null;
  clientOrigin?: ClientOrigin;
}

interface ConversationHandoffRequest
  extends Omit<
    z.infer<typeof conversationHandoffSchema>,
    'target' | 'attachments'
  > {
  target: ExecutionTarget;
  attachments?: ChatAttachmentInput[];
  conversationId: string;
  userId: string;
  /** archive#4075 stage 2 review round 1 (F1) — see ForegroundMessageRequest.principal. */
  principal?: PrincipalRef;
  /**
   * Station #90 lane D (B2/D2): REQUIRED so every construction of a
   * session-starting request names its owner attribution explicitly (the
   * compiler enumerates them). `undefined` means "not an agent dispatch";
   * see `resolveDispatchActor`.
   */
  ownerAttribution: StartOwnerAttribution | undefined;
  /** #2493: `resolveDispatchActor`'s grant; REQUIRED like `ownerAttribution`. */
  fullAccessGrant: FullAccessGrant | null;
  clientOrigin?: ClientOrigin;
}

interface ConversationContextBoundaryRouteRequest
  extends ConversationContextBoundaryRequest {
  conversationId: string;
  actorId: string;
  clientOrigin: ClientOrigin;
}

type DelegatedTaskListRequest = z.infer<typeof delegatedTaskListQuerySchema> & {
  userId: string;
};

type DelegatedTaskReferenceRequest = Omit<
  z.infer<typeof delegatedTaskQuerySchema>,
  'settlementAttemptId'
> & {
  taskId: string;
  settlementTurnId?: string;
  userId: string;
  principal?: PrincipalRef;
  clientOrigin?: ClientOrigin;
};

type DelegatedTaskEventsRequest = z.infer<
  typeof delegatedTaskEventsQuerySchema
> & {
  taskId: string;
  userId: string;
};

type ContinueDelegatedTaskRequest = z.infer<
  typeof continueDelegatedTaskBodySchema
> & {
  taskRoomInvocationAdmission?: TaskRoomInvocationAdmission;
  taskId: string;
  userId: string;
  principal?: PrincipalRef;
  /** Station #90 lane D (B2/D2): REQUIRED; see `resolveDispatchActor`. */
  ownerAttribution: StartOwnerAttribution | undefined;
  /** #2493: `resolveDispatchActor`'s grant; REQUIRED like `ownerAttribution`. */
  fullAccessGrant: FullAccessGrant | null;
  clientOrigin?: ClientOrigin;
};

type RespondToDelegatedTaskRequest = z.infer<
  typeof respondToDelegatedTaskBodySchema
> & {
  taskId: string;
  userId: string;
  principal?: PrincipalRef;
  /** Station #90 lane D (B2/D2): REQUIRED; see `resolveDispatchActor`. */
  ownerAttribution: StartOwnerAttribution | undefined;
  clientOrigin?: ClientOrigin;
};

type InterruptDelegatedTaskBody = z.infer<
  typeof interruptDelegatedTaskBodySchema
>;

type InterruptDelegatedTaskRequest = InterruptDelegatedTaskBody & {
  beforeProviderInterrupt?: (
    threadId: string,
    turnId: string | undefined,
  ) => void;
  taskId: string;
  userId: string;
  principal?: PrincipalRef;
  /** Station #90 lane D (B2/D2): REQUIRED; see `resolveDispatchActor`. */
  ownerAttribution: StartOwnerAttribution | undefined;
  clientOrigin?: ClientOrigin;
};

/**
 * True when an ORCHESTRATION_EVENT payload should be forwarded to a `/events`
 * subscriber filtered by `threadId`. The eventBus emits `{ event }` where the
 * canonical runtime event carries `threadId`; an unset filter forwards all
 * sessions (the all-sessions stream the app already consumes).
 */
function orchestrationEventMatchesThread(
  data: Record<string, unknown> | undefined,
  threadId: string | undefined,
): boolean {
  if (!threadId) return true;
  const event = (data as { event?: { threadId?: string } } | undefined)?.event;
  return event?.threadId === threadId;
}

/**
 * Parses an incoming `Last-Event-ID` header into a valid resume cursor
 * (archive#1092). Anything that isn't a plain non-negative integer —
 * missing, malformed, a foreign format from some other stream — is treated
 * as "no cursor" (fail-closed to the snapshot path) rather than thrown.
 */
function parseResumeCursor(
  headerValue: string | null | undefined,
): number | undefined {
  if (!headerValue || !/^\d+$/.test(headerValue)) return undefined;
  const value = Number(headerValue);
  return Number.isSafeInteger(value) ? value : undefined;
}

/**
 * Decides replay-vs-snapshot for a reconnecting `/events` client
 * (archive#1092, R1/R2). No cursor, or a cursor ahead of the current head
 * (stale/foreign/post-wipe), always falls to snapshot; a gap within
 * {@link ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD} replays. Exported for
 * unit coverage of the boundary without standing up an SSE stream.
 *
 * `threadMissedCount`, when passed, overrides the `head - cursor` arithmetic
 * used as the gap. This is required for a `threadId`-scoped connection
 * (review finding, post-merge HIGH): `head` is the CROSS-THREAD global
 * sequence, so `head - cursor` counts every thread's traffic, not this
 * thread's. A thread with a small cursor gap can still fail
 * `head - cursor <= threshold` purely because *some other* thread produced
 * over `threshold` events in between — forcing a snapshot for a
 * reconnecting client that has, in truth, missed almost nothing on its own
 * thread. The caller computes `threadMissedCount` via a bounded
 * (`LIMIT threshold + 1`) thread-scoped query so this stays cheap even when
 * the true count is large. Omitted (global, no-`threadId`, stream): the
 * cheap `head - cursor` arithmetic is a safe upper bound. Physical Draft
 * deletion can leave gaps, in which case it may choose a snapshot early.
 */
export function resolveStreamResumePlan(
  cursor: number | undefined,
  head: number,
  threadMissedCount?: number,
  epochMismatch = false,
): {
  decision: 'replay' | 'snapshot';
  reason:
    | 'no_cursor'
    | 'invalid_cursor'
    | 'gap_exceeded'
    | 'within_threshold'
    | 'epoch_mismatch';
  gap?: number;
} {
  if (epochMismatch) return { decision: 'snapshot', reason: 'epoch_mismatch' };
  if (cursor === undefined)
    return { decision: 'snapshot', reason: 'no_cursor' };
  if (cursor > head) return { decision: 'snapshot', reason: 'invalid_cursor' };
  const gap =
    threadMissedCount !== undefined ? threadMissedCount : head - cursor;
  if (gap > ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD) {
    return { decision: 'snapshot', reason: 'gap_exceeded', gap };
  }
  return { decision: 'replay', reason: 'within_threshold', gap };
}

/**
 * station#2301: who is on the other end of an `/events` connection, in the
 * terms an operator reconstructing a two-device divergence needs. The access
 * log's `stream-open-after=` line carries none of this, and without it a
 * desktop and a phone reconnecting against one headless server are
 * indistinguishable after the fact.
 *
 * - `clientSession` is the per-document id the client sends in
 *   `X-Station-Client-Session`: it changes on every app restart or reload and
 *   is stable across that document's reconnects, so it separates "the same
 *   client reconnected" from "a fresh JS context connected". Only a
 *   well-formed UUID is echoed; anything else reads `none`.
 * - `actor` is Station's own authenticated resolution (a paired device's id,
 *   or the operator) — never a client claim.
 * - `surface`/`build` are client-REPORTED and display-only, as everywhere
 *   else they appear.
 */
function describeOrchestrationStreamClient(request: Request): {
  clientSession: string;
  actor: string;
  surface: string;
  build: string | null;
} {
  const header = request.headers.get('x-station-client-session');
  const origin = resolveClientOriginForRequest(request);
  return {
    clientSession:
      header && CLIENT_SESSION_ID_PATTERN.test(header) ? header : 'none',
    actor:
      origin.actor.kind === 'device'
        ? `device:${origin.actor.deviceId}`
        : origin.actor.kind,
    surface: origin.reported.surface,
    build: origin.reported.build,
  };
}

/**
 * archive#4075 stage 2: the minimal per-request shape `resolvePrincipal`
 * needs — a duck-typed subset of Hono's `Context`, not the Hono type itself,
 * so this route module stays decoupled from Hono internals. Every route
 * handler below satisfies it with its own `c` (a real Hono `Context` has
 * `env`/`req.raw`/`req.header` and more, which is fine — a wider object
 * satisfies a narrower structural type).
 */
export interface PrincipalResolutionContext {
  env: unknown;
  req: {
    raw: Request;
    header(name: string): string | undefined;
  };
}

/**
 * archive#4075 stage 2: the ONE place this route module turns "who is
 * calling" into a `PrincipalRef` (+ the wire `userId` string every existing
 * join already keys on, derived from `principal.id`). Fail-closed by
 * construction — never a default:
 *
 * - `deps.resolvePrincipal` present (production, wired once at
 *   `runtime-routes.ts`'s single `createOrchestrationRoutes` call site) —
 *   the authority-gated resolver runs; an unresolvable caller means this
 *   THROWS {@link PrincipalUnresolvedError}, which propagates to the
 *   caller's own try/catch (or, for a route with none, Hono's default error
 *   response) — never a silent `getCachedUser().alias` default. This was
 *   the "one implicit principal" defect (archive#4075 architecture map,
 *   stage-2 probe finding 2): production never wired anything into the
 *   `getUserId` seam, so every one of this file's call sites fell through
 *   to the OS-account alias for every caller and device.
 * - `deps.resolvePrincipal` absent AND `deps.getUserId` present — a
 *   deliberately narrower TEST-ONLY escape hatch, not a default: a test
 *   double must explicitly inject a concrete userId (dozens of this file's
 *   existing route tests do), which is categorically different from a
 *   silent process-global read. `principal` is `undefined` on this path
 *   (no `PrincipalRef` to stamp — those tests were never asserting on
 *   `principal` propagation, and the field is additive/optional
 *   everywhere it lands).
 * - Neither present — throws {@link PrincipalUnresolvedError}. There is no
 *   third branch that fabricates an "unknown-user" value.
 */
export function resolveActorPrincipal(
  deps: {
    resolvePrincipal?: (c: PrincipalResolutionContext) => PrincipalRef;
    getUserId?: () => string;
  },
  c: PrincipalResolutionContext,
): { principal: PrincipalRef | undefined; userId: string } {
  if (deps.resolvePrincipal) {
    const principal = deps.resolvePrincipal(c);
    return { principal, userId: principal.id };
  }
  if (deps.getUserId) {
    return { principal: undefined, userId: deps.getUserId() };
  }
  throw new PrincipalUnresolvedError(
    'no principal resolver configured for this route (neither resolvePrincipal nor the legacy getUserId test double is set)',
  );
}

/**
 * Station #90 lane D (station #122), security review B2: who a dispatch
 * acts for when a station-control agent tool makes it.
 *
 * Every station-control REST call authenticates as Station's internal
 * principal (the local operator), so `resolveActorPrincipal` alone stamps
 * an agent-started session as the operator's. `deps.resolveAgentDispatchActor`
 * (runtime composition; server facts only) says instead:
 *
 * - `verified`: a `bound` caller whose acting principal is an
 *   authenticated session owner. The dispatch acts, and the new session is
 *   owned, as that principal. The turn's PrincipalRef is the caller's
 *   (`principalRefForSessionOwner`), never the operator's ingress one.
 * - `unattributed`: any other request authenticated as Station's internal
 *   principal (D3: headers prove nothing, so this is the default for that
 *   principal). Authority stays as today; the new session is marked so it
 *   acts for no one.
 * - `undefined`: an operator or device credential. Unchanged.
 */
/**
 * Station #90 lane D (D6): the PrincipalRef for a verified caller's session
 * owner. Station has no principal store to look an id up in (checked: the
 * only principal sources are the per-request resolvers, which hold no
 * record of other principals), so the owner id is rebuilt through the
 * `humanPrincipal` constructor that minted it, which validates it, and the
 * rebuilt id must equal the recorded one. The display is the subject, the
 * only label the id carries; a human's chosen display name is not
 * recoverable here. Any id the constructor refuses (a reserved or
 * malformed id) yields `undefined`.
 *
 * Downstream need, checked: `principal` is optional on every dispatch input;
 * it feeds turn attribution (`dispatchContextForAuthority` →
 * `clientOriginTurns`) and staged-attachment hydration, which an agent tool
 * never uses (it has no staged references, and the route refuses staging
 * without a principal). `isInboundDelegationPeer` ignores it and
 * `authorizeReceiverExecution` reads request currency, not the principal.
 */
function principalRefForSessionOwner(id: string): PrincipalRef | undefined {
  const match = /^human:([^:]+):(.+)$/.exec(id);
  if (!match) return undefined;
  try {
    const rebuilt = humanPrincipal(match[1]!, match[2]!, match[2]!);
    // The constructor normalizes nothing today; this keeps a future change
    // from silently attributing the turn to a different id.
    return rebuilt.id === id ? rebuilt : undefined;
  } catch {
    return undefined;
  }
}

export type AgentDispatchActor =
  | {
      readonly kind: 'verified';
      readonly principalId: string;
      /** RD-1: the caller's own turn was sent without owner standing. */
      readonly narrowed?: true;
    }
  | { readonly kind: 'unattributed' };

export function resolveDispatchActor(
  deps: {
    resolvePrincipal?: (c: PrincipalResolutionContext) => PrincipalRef;
    getUserId?: () => string;
    resolveAgentDispatchActor?: (
      request: Request,
    ) => AgentDispatchActor | undefined;
  },
  c: PrincipalResolutionContext & { req: { raw: Request } },
): {
  principal: PrincipalRef | undefined;
  userId: string;
  ownerAttribution?: StartOwnerAttribution;
  /**
   * #2493: this request's proof that the session it starts may reach beyond
   * its workspace (`host` confinement): `fullAccessGrantForRequest`, which
   * holds for the operator in person or a device holding
   * `approval:full-access`. `null` for every request Station's internal
   * principal carries (`resolveAgentDispatchActor` answers for all of them,
   * and `mayGrantFullAccess` refuses them too): any holder of the per-boot
   * token may be an agent, whatever headers it sends, so it starts confined.
   */
  fullAccessGrant: FullAccessGrant | null;
} {
  const actor = resolveActorPrincipal(deps, c);
  const agent = deps.resolveAgentDispatchActor?.(c.req.raw);
  if (!agent)
    return {
      ...actor,
      fullAccessGrant: fullAccessGrantForRequest(c as unknown as Context),
    };
  if (agent.kind === 'verified')
    return {
      principal:
        actor.principal?.id === agent.principalId
          ? actor.principal
          : principalRefForSessionOwner(agent.principalId),
      userId: agent.principalId,
      // S1: the service fails an internal-origin start closed unless the
      // seam vouches for it explicitly. RD-1: a caller whose turn was sent
      // without owner standing vouches for its owner, narrowed.
      ownerAttribution: agent.narrowed
        ? VERIFIED_NARROWED_OWNER_ATTRIBUTION
        : 'verified-bound',
      fullAccessGrant: null,
    };
  return {
    ...actor,
    ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
    fullAccessGrant: null,
  };
}

/**
 * #3158: record that the calling agent's conversation receives this child's
 * results. Only a context Station DERIVED from the station-control caller
 * (`caller-derived`) arms delivery:
 * the parent is the caller's own conversation, never an id the body or the
 * model named. Delivery acts exactly as this dispatch did: its user, its
 * owner attribution (`verified-bound` for a bound caller only, otherwise
 * `unattributed-agent`) and its principal. A request with no owner
 * attribution (not an agent dispatch) arms nothing.
 */
function armDelegationResult(
  c: Context,
  delivery: Pick<DelegationResultDelivery, 'arm'> | undefined,
  resolved: ResolvedRequestDelegation | undefined,
  dispatched: {
    handle: unknown;
    remoteEnvironmentId?: string;
    actor: {
      userId: string;
      principal: PrincipalRef | undefined;
      ownerAttribution: StartOwnerAttribution | undefined;
    };
  },
): void {
  if (!delivery || resolved?.provenance !== 'caller-derived') return;
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return;
  const callerConversationId =
    authority.caller.conversationId ?? authority.caller.sessionId;
  if (resolved.context.parentConversationId !== callerConversationId) return;
  const { actor } = dispatched;
  const child = delegatedChild(
    dispatched.handle,
    dispatched.remoteEnvironmentId,
  );
  if (!child || !actor.ownerAttribution) return;
  delivery.arm({
    ...child,
    parentConversationId: callerConversationId,
    actor: {
      userId: actor.userId,
      attribution: actor.ownerAttribution,
      ...(actor.principal ? { principal: actor.principal } : {}),
    },
  });
}

/**
 * Read the child identities from the dispatch receipt. The selected saved
 * Environment belongs to this Station, even if its receiver reports itself
 * as the current Environment.
 */
function delegatedChild(
  handle: unknown,
  remoteEnvironmentId?: string,
):
  | Pick<
      DelegationResultArm,
      'childConversationId' | 'taskId' | 'childAgent' | 'remoteEnvironmentId'
    >
  | undefined {
  if (!handle || typeof handle !== 'object') return undefined;
  const { conversationId, taskId, environment, target } = handle as Record<
    string,
    unknown
  >;
  const environmentKind =
    environment && typeof environment === 'object'
      ? (environment as { kind?: unknown }).kind
      : undefined;
  if (
    (!remoteEnvironmentId && environmentKind !== 'current') ||
    typeof conversationId !== 'string' ||
    typeof taskId !== 'string'
  )
    return undefined;
  const agent =
    target && typeof target === 'object'
      ? (target as { id?: unknown }).id
      : undefined;
  return {
    childConversationId: remoteEnvironmentId
      ? JSON.stringify(['remote', remoteEnvironmentId, conversationId])
      : conversationId,
    taskId,
    ...(remoteEnvironmentId ? { remoteEnvironmentId } : {}),
    ...(typeof agent === 'string' ? { childAgent: agent } : {}),
  };
}

/**
 * #3158: delivery bookkeeping never fails the request it rides on. The child
 * is already started, the read already answered, the interrupt still owed:
 * an error here is logged, and at worst a result is delivered that a read
 * already showed, or not delivered automatically at all.
 */
function bestEffortDelegationResult<T>(
  logger: { warn?(message: string, meta?: Record<string, unknown>): void },
  step: 'arm' | 'read' | 'cancel' | 'settle' | 'reopen',
  run: () => T,
): T | undefined {
  try {
    return run();
  } catch (error) {
    logger.warn?.('delegation result bookkeeping failed', {
      step,
      error: errorMessage(error),
    });
    return undefined;
  }
}

/**
 * #3158: who an `interrupt_task` request cancels a pending result for: an
 * agent caller only as its own conversation (the recorded parent is checked
 * by `beginCancel`), a person or device credential as its user. Station's
 * own server code and caller-less internal requests cancel nothing.
 */
function delegationResultCanceller(
  c: Context,
  userId: string,
): DelegationResultCanceller | undefined {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind === 'caller')
    return {
      kind: 'conversation',
      conversationId:
        authority.caller.conversationId ?? authority.caller.sessionId,
    };
  return authority === undefined ? { kind: 'person', userId } : undefined;
}

/** #3158: a verified caller's `get_task` read of a child; see `recordRead`. */
function recordDelegationResultRead(
  c: Context,
  delivery: Pick<DelegationResultDelivery, 'recordRead'> | undefined,
  snapshot: unknown,
  remoteEnvironmentId?: string,
): void {
  if (!delivery) return;
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return;
  if (!snapshot || typeof snapshot !== 'object') return;
  const read = snapshot as {
    conversationId?: unknown;
    status?: unknown;
    taskId?: unknown;
    currentSessionId?: unknown;
  };
  if (
    typeof read?.conversationId !== 'string' ||
    typeof read.status !== 'string'
  )
    return;
  if (remoteEnvironmentId && typeof read.currentSessionId !== 'string') return;
  delivery.recordRead({
    taskReference:
      remoteEnvironmentId && typeof read.taskId === 'string'
        ? read.taskId
        : read.conversationId,
    ...(remoteEnvironmentId && typeof read.currentSessionId === 'string'
      ? {
          remoteEnvironmentId,
          remoteSessionId: read.currentSessionId,
          remoteSettlement: readRemoteDelegatedSettlement(snapshot),
        }
      : {}),
    readerConversationId:
      authority.caller.conversationId ?? authority.caller.sessionId,
    status: read.status,
  });
}

type StartedTask = import('@kontourai/station-contracts/task-graph').TaskRecord;

export function createOrchestrationRoutes(
  orchestrationService: OrchestrationService,
  deps: {
    generalEventProducer?: (
      c: Context,
      stream: SSEStreamingApi,
      write: (frame: { event: string; data: string }) => Promise<void>,
      authority: ReturnType<typeof sessionReadAuthorityFromRequest>,
    ) => Promise<void>;
    eventBus: {
      subscribe(
        listener: (event: {
          event: string;
          data?: Record<string, unknown>;
        }) => void,
      ): () => void;
    };
    logger: {
      debug(message: string, meta?: Record<string, unknown>): void;
      /**
       * Optional: the `/events` stream lifecycle lines (open/close) go here so
       * they survive the default `info` level. Falls back to `debug` for the
       * narrow `{ debug }` test doubles this suite uses everywhere.
       */
      info?(message: string, meta?: Record<string, unknown>): void;
      warn?(message: string, meta?: Record<string, unknown>): void;
      /**
       * Optional (archive#1897 logging slice 3): binds a `conversationId`
       * (+ `agentSlug`/`userId` when known) child logger for the
       * `POST /chat` dispatch line below, so a `read_logs?q=<conversationId>`
       * query and a `MonitoringEmitter` event correlate on the same field
       * name (`logger-correlation.ts`). Optional so every existing narrow
       * `{ debug }` test double (dozens of call sites in this route's test
       * suite) keeps typechecking unchanged.
       */
      child?(bindings: Record<string, unknown>): {
        debug(message: string, meta?: Record<string, unknown>): void;
      };
    };
    /**
     * #3994: sessions the terminal socket owns, projected into the same
     * process shapes. Each call is authorized as the caller (terminal
     * observe to list or read, operate to close); refused ids read absent.
     */
    scopedTerminals?: {
      list(request: Request): Promise<TerminalProcessSummary[]>;
      read(
        request: Request,
        terminalId: string,
      ): Promise<TerminalProcessDetail | null>;
      close(request: Request, terminalId: string): Promise<boolean>;
    };
    /**
     * Station #90 lane D (B2): runtime-composed from server facts (the
     * verified station-control caller). See `resolveDispatchActor`.
     */
    resolveAgentDispatchActor?: (
      request: Request,
    ) => AgentDispatchActor | undefined;
    /**
     * #2377 slice C2a: the server's records for what a station-control
     * dispatch aims at, for the route-level scope rule
     * (`refuseOutOfScopeDispatch`). Absent: every station-control caller's
     * dispatch is refused.
     */
    stationControlDispatchScope?: StationControlDispatchScope;
    /**
     * #6067: Agents and Projects as the delegation rules read them, and the
     * question put to a person before a chat's default tools start work it
     * was not given. Absent: Agent availability is not decided, and a call
     * that needs the person's approval is refused.
     */
    delegationTargets?: DelegationTargetDirectory;
    delegateTask?: (
      input: DelegateTaskRequest & {
        onLocalStartPending?: (handle: unknown) => void;
        onLocalStartRefused?: (sessionId: string, reason: string) => void;
      },
    ) => Promise<unknown>;
    taskRoomWork?: {
      resolveAttachments?(input: {
        taskId: string;
        taskCreatedAt: string;
        request: Request;
        attachments: TaskRoomAttachment[];
      }): Promise<ChatAttachmentInput[] | undefined>;
      holdPublication?(taskId: string): () => void;
      beforeInvocation?(taskId: string): Promise<void>;
      /** An agent is given the Task's Plan as it stands. */
      planGiven?(taskId: string): void;
      conversation?(
        taskId: string,
        request: Request,
        principal: PrincipalRef,
      ): Promise<TaskConversation | undefined>;
      readByOthers?(taskId: string): boolean;
      continued?(taskId: string): Promise<void>;
      admitReply?(
        input: {
          context?: TaskRoomContextSnapshot;
          taskId: string;
          taskCreatedAt: string;
          sessionId: string;
          operationId: string;
        },
        request: Request,
        principal: PrincipalRef,
      ): Promise<TaskRoomInvocationAdmission | undefined>;
      module: TaskRoomWorkModule;
      /** The agent is at work; answers the Task when that moved its status. */
      onStarted?(
        task: { taskId: string; taskCreatedAt: string; agentId: string },
        request: Request,
      ): Promise<StartedTask | undefined>;
      /** The Task a busy Session works for, if this requester may see it. */
      busyTask?(
        sessionIds: readonly string[],
        request: Request,
        principal: PrincipalRef,
      ): Promise<{ id: string; title: string } | undefined>;
      onRecorded?(
        record: import('@kontourai/station-contracts/task-room-work').TaskRoomWorkRecord,
        request: Request,
        principal: PrincipalRef,
        moved?: StartedTask,
      ): Promise<void>;
      onReply?(
        input: {
          taskId: string;
          sessionId: string;
          taskCreatedAt: string;
          operationId: string;
          message: string;
          attachments?: TaskRoomAttachment[];
        },
        request: Request,
        principal: PrincipalRef,
      ): Promise<boolean>;
      resolveContext?(
        taskId: string,
        request: Request,
        principal: PrincipalRef,
      ): Promise<TaskRoomContextSnapshot | undefined>;
      authorize(
        taskId: string,
        request: Request,
        principal: PrincipalRef,
      ): Promise<TaskRoomWorkScope | undefined>;
    };
    /**
     * #484 phase A: admits (or refuses) the explicit portable-execution
     * intent against this Station's operator offer, binding the CURRENT
     * request credential via `authorityCurrent`. Composed by
     * `runtime-routes.ts` over the contribution service.
     */
    authorizeReceiverExecution?: (
      input: { portableProjectId: string; resourceId: string },
      authorityCurrent: () => boolean,
    ) => Promise<ReceiverExecutionAdmission>;
    /**
     * #484 no-onward-hop: resolves the inbound credential's server-owned
     * paired-device kind (`device` vs `delegation`) from the verified
     * device record. Wired once at `runtime-routes.ts`; absent in tests
     * that never simulate an enrolled peer (treated as non-peer).
     */
    resolveInboundDeviceKind?: (
      c: PrincipalResolutionContext,
    ) => 'device' | 'delegation' | undefined;
    /**
     * Writes a refusal of another Station to the security record: the gate
     * records its own, and these are decided here, from the body. `what` is
     * fixed text, never something the caller sent.
     */
    noteStationRefusal?: (c: Context, what: string) => void;
    receiverEnvironmentId?: () => string;
    /**
     * #485 receiver request-claim slice: resolves the VERIFIED
     * delegation-kind device grant (kind `delegation` +
     * `orchestration:operate` + live id match) for the CURRENT request from
     * the middleware-owned principal. The only identity a receiver claim or
     * an authorized attempt lookup is keyed by — never body, userId, or
     * reported origin. `undefined` for operator/internal/personal-device
     * callers and revoked grants.
     */
    resolveInboundDelegationDevice?: (
      c: PrincipalResolutionContext,
    ) => { readonly id: string } | undefined;
    /**
     * #485: the authorized read-only exact-attempt lookup over the durable
     * claim owner. Returns the bounded closed projection only for the SAME
     * verified delegation grant the claim was keyed by.
     */
    lookupDelegationAttempt?: (input: {
      attemptId: string;
      callerDeviceId: string;
    }) => Promise<DelegationAttemptProjection>;
    /**
     * #485: the receiver's durable attempt-claim owner, composed once by
     * the runtime. Server-only; never public JSON.
     */
    delegationAttemptClaimStore?: DelegationAttemptClaimStore;
    executeForegroundMessage?: (
      input: ForegroundMessageRequest,
    ) => Promise<unknown>;
    initializeChatMemory?: (
      context: Context,
      owner: string,
      id: string,
      mode: InitialChatMemoryMode,
    ) => void;
    withPrivateMemoryBrief?: (
      context: Context,
      send: () => Promise<unknown>,
      turn?: ChatMemoryTurn,
    ) => Promise<unknown>;
    /**
     * #2601: the delegation context a dispatch stamps on the session it
     * starts, derived from the verified caller (`request-delegation.ts`).
     * Without it, no request's claimed context is stamped.
     */
    resolveRequestDelegation?: RequestDelegationResolver;
    /**
     * Stores one queued follow-up file's bytes in the attachment blob store
     * and returns its content address, or undefined when it could not be
     * written. Present on hosts that hold files with queued follow-ups.
     */
    storeQueuedAttachment?: (bytes: Buffer) => string | undefined;
    /** Current-host only; resolves byte-free stage references immediately before dispatch. */
    hydrateStagedAttachments?: (
      owner: PrincipalRef,
      references: readonly StagedAttachmentReference[],
      binding: AttachmentTurnBinding,
      options?: { inspectOnly?: true },
    ) => ChatAttachmentInput[];
    acceptStagedAttachments?: (
      owner: PrincipalRef,
      references: readonly StagedAttachmentReference[],
      binding: { threadId: string; clientTurnId: string },
    ) => void;
    /** Undo the binding of a send refused before any engine effect. */
    releaseStagedAttachments?: (
      owner: PrincipalRef,
      references: readonly StagedAttachmentReference[],
      binding: AttachmentTurnBinding,
    ) => void;
    stagedHandoffEnabled?: () => boolean;
    startWorkspaceChoice?: FeaturePreviewSelector;
    handoffConversation?: (
      input: ConversationHandoffRequest,
    ) => Promise<unknown>;
    reserveConversationContextBoundary?: (
      input: ConversationContextBoundaryRouteRequest,
    ) => Promise<ConversationContextBoundaryProjection>;
    readConversationContextBoundary?: (
      conversationId: string,
      idempotencyKey: string,
      authority: any,
    ) => Promise<ConversationContextBoundaryProjection | null>;
    cancelConversationContextBoundary?: (
      conversationId: string,
      idempotencyKey: string,
      authority: any,
    ) => Promise<ConversationContextBoundaryProjection | null>;
    projectDefaultEnvironment?: (projectSlug: string) => EnvironmentRef;
    continueForegroundMessage?: (
      input: ContinueForegroundMessageRequest,
    ) => Promise<unknown>;
    discoverDelegationOptions?: (
      input: z.infer<typeof delegationOptionsSchema>,
    ) => Promise<unknown>;
    listDelegatedTasks?: (input: DelegatedTaskListRequest) => Promise<unknown>;
    mayReadDelegatedResult?: (c: Context, snapshot: unknown) => boolean;
    observeDelegatedTask?: (
      input: DelegatedTaskReferenceRequest,
    ) => Promise<unknown>;
    /**
     * `delegatedInputAnswers`: whether THIS request's caller passes this
     * Station's gates on the route that answers a task's open request —
     * `respond` (approve scope) for an approval, permission or
     * confirmation, `continue` (execute scope) for an input question. Used
     * to set `pendingRequest.callerCanRespond` on a task this Station serves
     * itself; a model of those gates only, the handler can still refuse.
     */
    callerMayAnswerDelegatedRequest?: (
      c: Context,
      taskId: string,
      requestType: string | undefined,
    ) => boolean;
    refreshDelegatedTaskActivity?: (input: { userId: string }) => Promise<void>;
    observeDelegatedTaskEvents?: (
      input: DelegatedTaskEventsRequest,
    ) => Promise<unknown>;
    continueDelegatedTask?: (
      input: ContinueDelegatedTaskRequest & {
        /**
         * #484 continuation: the trusted route-bound portable mint
         * factory, composed by the continue route. Server-only; never
         * public JSON.
         */
        authorizeReceiverExecution?: (workspace: {
          portableProjectId: string;
          resourceId: string;
        }) => Promise<ReceiverExecutionAdmission>;
      },
    ) => Promise<unknown>;
    respondToDelegatedTaskRequest?: (
      input: RespondToDelegatedTaskRequest & {
        /** Same trusted mint factory as continue. */
        authorizeReceiverExecution?: (workspace: {
          portableProjectId: string;
          resourceId: string;
        }) => Promise<ReceiverExecutionAdmission>;
      },
    ) => Promise<unknown>;
    interruptDelegatedTask?: (
      input: InterruptDelegatedTaskRequest,
    ) => Promise<DelegatedTaskInterruptResult>;
    /**
     * #3158: automatic delivery of a delegated child's results to its parent
     * conversation (`delegation-result-delivery.ts`). The routes only report
     * what they verified: a dispatch's caller-derived ownership, a parent's
     * read of its own child at rest, an interrupt.
     */
    /**
     * #3568: the durable inbox of follow-ups a busy conversation holds
     * (`thread-inbox.ts`). Absent on a hosted Station: `/chat` then refuses a
     * busy send as before.
     */
    threadInbox?: Pick<
      ThreadInboxDelivery,
      | 'mayContinue'
      | 'currentHead'
      | 'mustQueue'
      | 'submit'
      | 'submitSteer'
      | 'submitDisplay'
      | 'list'
      | 'entry'
      | 'cancel'
      | 'deliveryOutcome'
      | 'heldByOther'
      | 'inFlight'
      | 'keyBindingChanged'
      | 'nudge'
    > &
      Partial<
        Pick<
          ThreadInboxDelivery,
          | 'chooseQueuedModel'
          | 'resendRefused'
          | 'editQueued'
          | 'heldToItsOwn'
          | 'moveQueued'
          | 'promoteQueued'
          | 'currentSteerTarget'
          | 'currentSteerHead'
        >
      >;
    /**
     * Continuing a conversation whose engine was killed for memory
     * (`memory-exhaustion-continuation.ts`). Absent without an inbox.
     */
    memoryContinuation?: Pick<
      MemoryExhaustionContinuation,
      'continueOnRequest' | 'continuationEligibility'
    >;
    peerDelegationRecovery?: PeerDelegationRecovery;
    peerDelegationRecoveryEnabled?: () => boolean;
    delegationResults?: Pick<
      DelegationResultDelivery,
      | 'arm'
      | 'recordRead'
      | 'beginCancel'
      | 'settleCancellation'
      | 'reopenCancellation'
    > &
      Partial<Pick<DelegationResultDelivery, 'recordStartFailure'>>;
    /**
     * archive#4075 stage 2: DEPRECATED legacy test-only escape hatch. Never
     * wired by production runtime composition (production sets
     * `resolvePrincipal` below instead) — see `resolveActorPrincipal`'s
     * doc comment for the full contract. Kept only so this file's existing
     * route tests, which inject a bare userId string, keep working
     * unchanged; do not add a new production caller of this field.
     */
    getUserId?: () => string;
    /**
     * archive#4075 stage 2: resolves the calling request's `PrincipalRef`,
     * fail-closed (throws `PrincipalUnresolvedError` rather than ever
     * defaulting) — see `resolveActorPrincipal`. Wired once, in production,
     * at `runtime-routes.ts`'s single `createOrchestrationRoutes` call
     * site; every route in this file that used to read `getUserId` now
     * reads this instead.
     */
    resolvePrincipal?: (c: PrincipalResolutionContext) => PrincipalRef;
    /** Checks whether this request may invoke the continuation POST. */
    mayRequestMemoryContinuation?: (
      request: Request,
      conversationId: string,
    ) => boolean;
    /** Revalidates protected point-read publication at its response boundary. */
    isRequestPrincipalCurrent?: (request: Request) => boolean;
    /**
     * For a live stream: whether the connection is known to be no longer the
     * principal, with the standing, it opened as. Asked on every frame; a
     * change ends it.
     */
    requestAskerChanged?: (request: Request) => boolean;
    /**
     * Waits out "cannot tell" (a sign-in being asked again) before a frame
     * is written: true to write it, false to end the stream.
     */
    whenRequestAskerDecided?: (request: Request) => Promise<boolean>;
    /**
     * Authority model v2 (RD-7): whether this request is a person's held to
     * Project roles, whose Session stream carries only the kinds in
     * `security/person-stream-audience.ts`.
     */
    heldToProjects?: (request: Request) => Promise<boolean> | boolean;
    mayRespondToInputRequest?: (request: Request) => boolean;
    /** The Station owner's standing now (`createOperatorStanding`). */
    actsAsOperator?: (request: Request) => boolean;
    /** Whether this id was a chat that is deleted, and this person may know. */
    isConversationDeleted?: (conversationId: string, userId: string) => boolean;
    /** What a chat left in memory, for the question before it is deleted. */
    memoriesFromConversation?: (
      c: Context,
      conversationId: string,
    ) => Promise<
      Pick<ConversationDeletionPreview, 'memories' | 'projectNotes'>
    >;
    /** Whether older data of this Station still lies in kept copies. */
    olderDataCopies?: (
      request: Request,
    ) => Promise<
      NonNullable<ConversationDeletionPreview['olderDataCopies']> | false
    >;
    /**
     * Clears the sending person's own settled record for `conversationId`
     * (Open and Settled inbox). Called only for a send or steer the route
     * classified as person-authored, once it is admitted or queued.
     */
    reopenSettledConversation?: (c: Context, conversationId: string) => void;
    /**
     * #3075: the request's read-marker person key (`readMarkerPersonKey`),
     * `undefined` for a caller that is not a person. A `/events` subscriber
     * receives `read-markers:changed` only for its own key.
     */
    readMarkerPersonKey?: (c: Context) => string | undefined;
    /** Personal-only producer binding authority. Hosted requires a tenant adapter. */
    answerAssessmentModule?: AnswerAssessmentModule;
    /** Personal-only exact retained narrative binding owner. */
    answerNarrativeBindingModule?: AnswerNarrativeBindingModule;
    reviewedSourceBasisResolver?: ReviewedSourceBasisResolver;
    /** Shared runtime-composed exact Basis and Session inventory owners. */
    exactAnswerBasis?: ExactAnswerBasisModule;
    sessionInventory?: SessionInventoryModule;
    /** Bounded caller-bound MCP App occurrences for session inventory. */
    sessionInventoryAppRead?: SessionInventoryAppReadModule;
    callerBindingForRequest?: (request: Request) => string | undefined;
    cliSessionGroups?: { home: string; preview: FeaturePreviewSelector };
    /**
     * Immutable deployment registry supplied by runtime wiring. Its presence,
     * rather than any request field, selects hosted authorization semantics.
     */
    hostedTenantRegistry?: HostedTenantRegistry;
    /**
     * archive#1225: per-user live-subscriber presence for the `/events`
     * stream, read back by `/presence/summary` below (the runtime shares
     * one instance). Turn-completion notifications no longer consult it:
     * the delivery router decides per surface. Optional and
     * defaulted to a private, route-local instance so every existing test
     * that constructs this route without one keeps working unchanged — a
     * route-local fallback still tracks connect/disconnect correctly within
     * a single route instance, it just can't be queried from outside it
     * (which is exactly what every caller that omits it already does today).
     */
    presence?: OrchestrationStreamPresence;
    /**
     * archive#2802/2 + fix round: read-only list of a thread's
     * recorded turn checkpoint outcomes. Optional — omitted in tests that
     * don't wire the checkpoint layer, where the route answers 503 rather
     * than pretending a thread has no checkpoints. Async by design (fix
     * round M3): every `captured` phase is verified against the live git
     * object store (`objectStatus: ok | missing | object_pruned`) so an
     * index record can never present an expired, pruned checkpoint as an
     * intact one.
     */
    listThreadCheckpoints?: (threadId: string) => Promise<unknown[]>;
    mayReadWriterTask?: (request: Request, taskId: string) => boolean;
    workspaceCollisionWarnings?: OrchestrationService['readWorkspaceFileCollisionWarnings'];
    turnPatchComments?: {
      store: TurnPatchComments;
      readPatch(input: {
        threadId: string;
        turnId: string;
      }): Promise<{ patch: string; revision: string }>;
      requirePreview(): void;
    };
    /**
     * #5869: whether a chat is held because an automation rule started it
     * or a held chat's Agent delegated to it.
     */
    automationChatHold?: Pick<
      AutomationChatHoldReader,
      | 'forSession'
      | 'forConversation'
      | 'heldFrom'
      | 'peerStationRequest'
      | 'sendsOutside'
      | 'callerHeld'
    >;
    readTurnCheckpointDiff?: (input: {
      threadId: string;
      turnId: string;
    }) => Promise<string>;
    previewThreadCheckpointRestore?: (input: {
      threadId: string;
      turnId: string;
      phase: 'baseline' | 'settle' | 'undo';
      ownerKey: string;
    }) => Promise<unknown>;
    restoreThreadCheckpoint?: (input: {
      threadId: string;
      turnId: string;
      previewId: string;
      expectedCurrentTreeSha: string;
      ownerKey: string;
      confirmed: true;
      isAuthorized?: () => boolean;
    }) => Promise<unknown>;
    listCheckpointRestoreEvents?: (threadId: string) => unknown[];
    /** Shared status envelope for the existing attached-session handoff. */
    actionOperations?: ActionOperationTrackingService;
  },
): Hono {
  const app = new Hono();
  for (const path of ['/chat/*', '/delegations']) {
    app.use(path, (c, next) =>
      c.req.method === 'POST'
        ? withStartDeadline(next, c.req.header(START_REMAINING_HEADER))
        : next(),
    );
  }
  /**
   * Readers held to Project roles: they get a chat without its folder. Asked
   * once per request; one that can't be told is held (fail closed).
   */
  const heldReaders = new WeakSet<Request>();
  app.use('*', async (c, next) => {
    try {
      if ((await deps.heldToProjects?.(c.req.raw)) === true)
        heldReaders.add(c.req.raw);
    } catch {
      heldReaders.add(c.req.raw);
    }
    await next();
  });
  const sessionFor = <S extends object>(c: Context, session: S): S =>
    heldReaders.has(c.req.raw) ? sessionWithoutFolder(session) : session;
  type StreamFrame = {
    event: string;
    data: string;
    reader?: { data: string; nonOwnerData?: string };
    id?: string;
    threadId?: string;
    isAuthorized?: () => boolean;
    nonOwnerData?: string;
  };
  const canAnswerLogInChat = (c: Context) =>
    mayAnswerServerLogRequest(
      c.req.raw,
      deps.isRequestPrincipalCurrent,
      grantedPairingScope(c),
    );
  const eventFrame = (
    sent: { event: CanonicalRuntimeEvent } & Record<string, unknown>,
    globalSequence?: number,
  ): StreamFrame => {
    // The frame carries the event itself too, so both go without.
    const payload = { ...sent, event: withoutStartContext(sent.event) };
    const { event } = payload;
    const serialize = (visible: CanonicalRuntimeEvent) => {
      const nonOwnerEvent = approvalEventForViewer(visible, false);
      return {
        data: JSON.stringify({ ...payload, event: visible }),
        ...(nonOwnerEvent !== visible
          ? {
              nonOwnerData: JSON.stringify({
                ...payload,
                event: nonOwnerEvent,
              }),
            }
          : {}),
      };
    };
    const readerEvent = redactInputRequestLinksForReader(event, false);
    return {
      event: SERVER_EVENTS.ORCHESTRATION_EVENT,
      ...serialize(event),
      ...(readerEvent !== event ? { reader: serialize(readerEvent) } : {}),
      threadId: event.threadId,
      ...(globalSequence !== undefined ? { id: String(globalSequence) } : {}),
    };
  };
  // EventBus hands the same envelope to every subscriber synchronously.
  const liveFrames = new WeakMap<
    object,
    { frame: StreamFrame; hasBinding: boolean; bytes: number }
  >();
  const prepareLiveFrame = (evt: { data?: Record<string, unknown> }) => {
    const cached = liveFrames.get(evt);
    if (cached) return cached;
    const { globalSequence: sequence, ...payload } = evt.data ?? {};
    const event = payload.event as CanonicalRuntimeEvent;
    const globalSequence =
      typeof sequence === 'number'
        ? sequence
        : event.eventId
          ? orchestrationService.readEventGlobalSequence(event.eventId)
          : undefined;
    const conversation = orchestrationService.conversationStreamBinding(event);
    const frame = eventFrame(
      { ...payload, event, conversation },
      globalSequence,
    );
    const prepared = {
      frame,
      hasBinding: conversation !== undefined,
      bytes:
        Buffer.byteLength(frame.data) +
        Buffer.byteLength(frame.nonOwnerData ?? '') +
        Buffer.byteLength(frame.reader?.data ?? '') +
        Buffer.byteLength(frame.reader?.nonOwnerData ?? ''),
    };
    liveFrames.set(evt, prepared);
    return prepared;
  };

  const presence = deps.presence ?? new OrchestrationStreamPresence();
  // The keyed /chat requests this route is handling now: the `received`
  // answer of the delivery lookup below.
  const deliveryReceipts = new ForegroundDeliveryReceipts();
  const readAuthorityFor = (c: PrincipalResolutionContext) =>
    sessionReadAuthorityFromRequest(
      resolveActorPrincipal(deps, c).userId,
      getTenantRequestContext(c.req.raw),
      deps.hostedTenantRegistry,
    );
  /**
   * #5869: another chat's Agent reads no held chat's events. Refused only
   * when the caller can read the Session, so a caller who cannot gets the
   * route's own answer and learns nothing about the hold.
   */
  const heldSessionRead = (c: Context) =>
    automationChatHeldFromRequest(
      deps.automationChatHold,
      c.req.raw,
      param(c, 'threadId'),
    ) &&
    orchestrationService.canUserReadSession(
      param(c, 'threadId'),
      readAuthorityFor(c),
    );
  /**
   * #5869: whether any of these conversations is held from this request,
   * asked only for one this caller can read: a caller who cannot (a paired
   * Station probing ids included) gets the route's own answer.
   */
  const heldAfterOwnRead = async (
    c: Context,
    ids: readonly (string | undefined)[],
  ) => {
    for (const id of ids) {
      if (
        id === undefined ||
        !automationChatHeldFromRequest(deps.automationChatHold, c.req.raw, id)
      )
        continue;
      if (
        await orchestrationService.hasReadableSession(id, readAuthorityFor(c))
      )
        return true;
    }
    return false;
  };
  /**
   * #5869: whether this request is a held chat's own Agent sending work to
   * another Station, or into an existing chat outside its chat and delegates.
   */
  const heldCallerSendsOutside = (
    c: Context,
    remote: boolean,
    existingTargets: readonly (string | undefined)[],
  ) => {
    const hold = deps.automationChatHold;
    if (!hold) return false;
    const authority = stationControlRequestAuthority(c.req.raw);
    if (authority?.kind !== 'caller') return false;
    if (remote) return hold.callerHeld(authority.caller);
    return existingTargets.some(
      (id) =>
        id !== undefined && automationChatSendsOutside(hold, c.req.raw, id),
    );
  };
  /**
   * #5869: a write about a Session's turn (an assessment or a narrative).
   * Another chat's Agent is refused a held chat it can read; a held chat's
   * own Agent writes nothing outside its chat and delegates.
   */
  // Writing beside a turn (its narrative, its assessment) or moving the chat
  // on the board changes the Session: the change rule decides, not only the
  // read rule.
  // A conversation's context boundary changes its current Session.
  const mayChangeConversation = (c: Context, conversationId: string) => {
    const { userId, tenant } = mutationIdentity(c);
    return orchestrationService.canUserMutateSession(
      orchestrationService.currentConversationSessionId(conversationId) ??
        conversationId,
      userId,
      tenant,
      isNarrowedDeviceRequest(c.req.raw),
    );
  };
  /** The one reason the Station's owner may not write in a chat they see. */
  const somebodyElsesPart = (c: Context, threadId: string) =>
    orchestrationService.ownerWritesInSomebodyElses(
      threadId,
      mutationIdentity(c).userId,
    )
      ? c.json(
          {
            success: false,
            code: SOMEBODY_ELSES_PART_CODE,
            error: SOMEBODY_ELSES_PART_COPY,
            retryable: false,
          },
          403,
        )
      : undefined;
  const changeRefused = (c: Context, threadId: string) =>
    somebodyElsesPart(c, threadId) ??
    c.json({ success: false, error: 'Session not found' }, 404);
  const mayChangeTurnSession = (c: Context) => {
    const { userId, tenant } = mutationIdentity(c);
    return orchestrationService.canUserMutateSession(
      param(c, 'threadId'),
      userId,
      tenant,
      isNarrowedDeviceRequest(c.req.raw),
    );
  };
  const heldTurnWriteRefusal = (c: Context) => {
    if (heldSessionRead(c)) return automationChatHeldReadRefusal(c);
    if (heldCallerSendsOutside(c, false, [param(c, 'threadId')]))
      return automationChatHeldChangeRefusal(c);
    return undefined;
  };
  const readClientObservation = (
    c: Context,
    raw: unknown,
    conversationId: string | undefined,
  ): CoordinatorClientObservation | undefined => {
    if (raw === undefined || !conversationId || requestMayBeAnAgent(c.req.raw))
      return undefined;
    const authority = readAuthorityFor(c);
    if (
      authority.mode !== 'personal' ||
      !orchestrationService.isCoordinatorForPerson(
        conversationId,
        authority.userId,
      )
    )
      return undefined;
    const parsed = clientObservationSchema.safeParse(raw);
    if (!parsed.success) throw new InvalidClientObservation();
    return parsed.data;
  };
  const mutationIdentity = (c: PrincipalResolutionContext) => {
    const { userId } = resolveActorPrincipal(deps, c);
    const tenant = getTenantRequestContext(c.req.raw);
    return {
      userId,
      tenant: tenantExecutionContextForRequest(c.req.raw),
      ownerKey: JSON.stringify([userId, tenant?.tenantId ?? null]),
    };
  };
  const mayAnswerInputRequest = (
    c: PrincipalResolutionContext,
    threadId: string,
  ) => {
    const request = c.req.raw;
    if (
      deps.isRequestPrincipalCurrent?.(request) !== true ||
      deps.mayRespondToInputRequest?.(request) !== true
    )
      return false;
    return mayCommandChat(
      orchestrationService,
      {
        mayPostCommands: true,
        ...mutationIdentity(c),
        narrowed: isNarrowedDeviceRequest(c.req.raw),
      },
      threadId,
    );
  };
  const projectEventsFor = (c: Context) => {
    c.header('Cache-Control', 'private, no-store');
    const allowedBySession = new Map<string, boolean>();
    let canAnswerLog: boolean | undefined;
    const held = heldReaders.has(c.req.raw);
    return (stored: CanonicalRuntimeEvent): CanonicalRuntimeEvent => {
      const cut = withoutStartContext(stored);
      const event = held ? eventWithoutFolder(cut) : cut;
      const nonOwnerEvent = approvalEventForViewer(event, false);
      if (nonOwnerEvent !== event) canAnswerLog ??= canAnswerLogInChat(c);
      const visible = canAnswerLog === false ? nonOwnerEvent : event;
      const redacted = redactInputRequestLinksForReader(visible, false);
      if (redacted === visible) return visible;
      let allowed = allowedBySession.get(event.threadId);
      if (allowed === undefined) {
        allowed = mayAnswerInputRequest(c, event.threadId);
        allowedBySession.set(event.threadId, allowed);
      }
      return allowed ? visible : redacted;
    };
  };
  const projectEventPage = <
    T extends { events: OrchestrationSequencedEvent[] },
  >(
    c: Context,
    data: T,
  ): T => {
    const project = projectEventsFor(c);
    const { events, ...page } = data;
    return {
      // The chat itself and whatever else describes it.
      ...sessionFor(c, page),
      events: events.map((row) => ({ ...row, event: project(row.event) })),
    } as T;
  };
  /**
   * Another Station's work stays here: it never uses this Station's own
   * connections to reach a third one. Work bound to a folder is refused the
   * same way further in; here it is every kind, before anything is sent.
   */
  const refusePassingOn = (c: Context, staysHere: boolean) => {
    if (staysHere || deps.resolveInboundDeviceKind?.(c) !== 'delegation')
      return undefined;
    deps.noteStationRefusal?.(c, 'for a third Station');
    return c.json(
      {
        success: false,
        // The code Stations already know; the words fit every such call.
        code: 'receiver_execution_forwarding_refused',
        error:
          "This Station doesn't reach a third Station for another one. Connect to it directly.",
      },
      403,
    );
  };

  /**
   * A Task room is the people's and their own Agents'. Another Station's work
   * is neither, and no Station sends it: only the app does, to its own.
   */
  const refuseTaskRoom = (c: Context, taskRoom: unknown) => {
    if (
      taskRoom === undefined ||
      deps.resolveInboundDeviceKind?.(c) !== 'delegation'
    )
      return undefined;
    deps.noteStationRefusal?.(c, 'in a Task room');
    return c.json(
      {
        success: false,
        code: STATION_CONNECTION_REFUSED_CODE,
        error: "This Station doesn't let another Station do that.",
      },
      403,
    );
  };

  const delegationConversationIsLocal = async (
    c: PrincipalResolutionContext,
    conversationId: string,
  ) => {
    if (deps.resolveInboundDeviceKind?.(c) !== 'delegation') return true;
    const receiverId = deps.receiverEnvironmentId?.();
    if (!receiverId || deps.hostedTenantRegistry) return false;
    const detail = await orchestrationService.readCurrentConversationSession(
      conversationId,
      readAuthorityFor(c),
    );
    const started = detail
      ? [...detail.events]
          .reverse()
          .find((event) => event.method === 'session.started')
      : undefined;
    return (
      started?.metadata?.environmentId === receiverId &&
      deps.isRequestPrincipalCurrent?.(c.req.raw) === true
    );
  };
  /**
   * One in-flight peer-delegation reconciliation per caller.
   *
   * `refreshDelegatedTaskActivity` reads the caller's peer delegation
   * records (only those, never a second full read model: #5051), takes the
   * last 20 live ones and `Promise.allSettled`s a remote HTTP read per
   * delegation, each with a timeout
   * (`station-control-delegation.ts`'s `refreshPeerDelegationActivity`).
   * `GET /sessions/read-model` is polled, so awaiting that in the response
   * path put seconds of peer network latency in front of data the local
   * store already had, and a slow peer stalled every subsequent poll behind
   * its own predecessor.
   *
   * Keyed by userId, never shared: a poll from one caller must not suppress
   * another caller's reconciliation, whose peer set and authority are
   * different. The entry is cleared once the refresh settles, so a completed
   * (or failed) refresh does not stop the next poll from starting a fresh one.
   */
  const delegationActivityRefreshes = new Map<string, Promise<void>>();
  const startDelegatedTaskActivityRefresh = (userId: string): void => {
    const refresh = deps.refreshDelegatedTaskActivity;
    if (!refresh) return;
    if (delegationActivityRefreshes.has(userId)) return;
    const settled = (async () => {
      try {
        await refresh({ userId });
      } catch (error) {
        // Never rethrown, and not because a rejection would crash anything:
        // `crash-handlers.ts`'s `unhandledRejection` listener logs and
        // deliberately does NOT exit. Swallowing it here keeps a peer's
        // failure out of two places it does not belong — the response, which
        // the poll already answered from the local store, and that
        // process-level listener, which logs at `error` and would file an
        // ordinary peer timeout as a server error.
        (deps.logger.warn ?? deps.logger.debug)(
          'Peer delegation activity refresh failed',
          { error: error instanceof Error ? error.message : String(error) },
        );
      }
    })();
    // Install BEFORE arranging the cleanup. `refresh` can throw
    // SYNCHRONOUSLY — the production binding at `runtime-routes.ts` resolves
    // `readAuthorityForExecution(input.userId)` before its async body — and a
    // synchronous throw runs the whole try/catch to completion before the
    // async IIFE even returns. Clearing the entry from inside that body
    // therefore deleted a key that had not been written yet, and the `set`
    // below then installed an already-settled promise nothing would ever
    // remove: peer reconciliation silently off for that user for the life of
    // the process.
    delegationActivityRefreshes.set(userId, settled);
    const clearEntry = () => {
      // Identity-checked so an older refresh settling can never evict the
      // newer entry that replaced it.
      if (delegationActivityRefreshes.get(userId) === settled) {
        delegationActivityRefreshes.delete(userId);
      }
    };
    // `then(clear, clear)` rather than `finally`: the returned promise
    // fulfills on both paths, so even a logger double that throws inside the
    // catch above cannot produce a second unhandled rejection here.
    void settled.then(clearEntry, clearEntry);
  };

  const toolResultUnavailable = (c: Context, status: 404 | 503 = 404) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ success: false, error: 'Tool result unavailable' }, status);
  };
  const boundedToolResultId = (value: string) =>
    value.length > 0 &&
    Buffer.byteLength(value) <=
      Math.min(MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES, 1_024);

  app.get('/sessions/:threadId/input-requests/:requestId', (c) => {
    const parsed = inputRequestReferenceSchema.safeParse({
      threadId: param(c, 'threadId'),
      requestId: param(c, 'requestId'),
      requestEventId: c.req.query('eventId'),
    });
    if (!parsed.success || deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json(
        { success: false, error: 'Input request unavailable' },
        404,
      );
    const data = orchestrationService.inspectInputReplyContext(
      parsed.data,
      readAuthorityFor(c),
      { mayAnswer: mayAnswerInputRequest(c, parsed.data.threadId) },
    );
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json(
        { success: false, error: 'Input request unavailable' },
        404,
      );
    c.header('Cache-Control', 'private, no-store');
    return c.json({ success: true, data });
  });

  app.get('/sessions/:threadId/requests/:requestId', (c) => {
    c.header('Cache-Control', 'private, no-store');
    const parsed = z
      .object({
        threadId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
        requestId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
        requestEventId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS),
      })
      .safeParse({
        threadId: param(c, 'threadId'),
        requestId: param(c, 'requestId'),
        requestEventId: c.req.query('eventId'),
      });
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Invalid request reference' },
        400,
      );
    const authority = readAuthorityFor(c);
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json({ success: false, error: 'Request unavailable' }, 404);
    const data = orchestrationService.inspectAttentionRequest(
      parsed.data,
      authority,
    );
    if (
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.canUserReadSession(parsed.data.threadId, authority)
    )
      return c.json({ success: false, error: 'Request unavailable' }, 404);
    if (!data)
      return c.json({ success: false, error: 'Request not found' }, 404);
    return c.json({ success: true, data });
  });

  app.get('/providers', async (c) => {
    const data = await orchestrationService.listProviders(readAuthorityFor(c));
    return c.json({ success: true, data });
  });

  app.get('/providers/:provider/commands', async (c) => {
    const provider = param(c, 'provider');
    const data = await orchestrationService.getProviderCommands(provider);
    return c.json({ success: true, data });
  });

  app.get('/providers/:provider/models', async (c) => {
    const provider = param(c, 'provider');
    const data = await orchestrationService.getProviderModels(provider, {
      signal: c.req.raw.signal,
    });
    return c.json(
      assertBoundedJsonResponse(
        { success: true, data },
        'Orchestration provider model catalog',
      ),
    );
  });

  app.get('/sessions', async (c) => {
    const data = await orchestrationService.listSessions(readAuthorityFor(c));
    return c.json({
      success: true,
      data: data.map((session) => sessionFor(c, session)),
    });
  });

  app.get('/sessions/read-model', async (c) => {
    const authority = readAuthorityFor(c);
    // `limit`: only the newest N sessions by creation, still oldest first.
    // Another Station's remote-sessions list asks for its 200; a Station that
    // predates the parameter ignores it and that caller keeps its newest 200.
    const limitText = c.req.query('limit');
    if (
      limitText !== undefined &&
      (!/^[1-9][0-9]{0,3}$/u.test(limitText) ||
        Number(limitText) > SESSION_READ_MODEL_MAX_LIMIT)
    )
      return c.json({ success: false, error: 'Invalid session limit' }, 400);
    // Started under the caller's own principal, exactly as before, but no
    // longer awaited: what the refresh learns is written to the local store
    // and published by the NEXT read rather than this one. archive#847 asked
    // that peer evidence reach Activity, not that a poll block on a peer's
    // network round trip to do it.
    startDelegatedTaskActivityRefresh(resolveActorPrincipal(deps, c).userId);
    const { signal } = c.req.raw;
    try {
      const data = await orchestrationService.listSessionReadModel(authority, {
        purpose: 'session-list',
        signal,
        ...(limitText === undefined ? {} : { newestLimit: Number(limitText) }),
      });
      const mayRename = mayReachRenameRoute(c);
      // Folder membership is a fact about this host. Even an anonymous
      // notice can reveal work outside a tenant or a forwarded request.
      const writers =
        limitText === undefined &&
        authority.mode === 'personal' &&
        deps.heldToProjects &&
        !heldReaders.has(c.req.raw) &&
        deps.mayReadWriterTask &&
        deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
        personCredentialRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c))
          ? orchestrationService.workspaceWritersForChats(
              data,
              authority,
              (taskId) => deps.mayReadWriterTask?.(c.req.raw, taskId) === true,
            )
          : undefined;
      return c.json({
        success: true,
        data: data.map((session) => ({
          ...sessionFor(c, session),
          workspaceWriters: writers?.get(session.threadId),
          canRename:
            mayRename &&
            orchestrationService.canUserRenameSession(
              session.threadId,
              authority,
              isNarrowedDeviceRequest(c.req.raw),
            ),
        })),
      });
    } catch (error) {
      // SessionInventoryReader rejects with the request's exact abort reason.
      // A store failure can race the disconnect and must still reach Hono.
      if (signal.aborted && error === signal.reason)
        return new Response(null, { status: CLIENT_CLOSED_REQUEST_STATUS });
      throw error;
    }
  });

  app.get('/sessions/loaded', async (c) => {
    const data = await orchestrationService.listLoadedSessionReadModel(
      readAuthorityFor(c),
    );
    return c.json({
      success: true,
      data: data.map((session) => sessionFor(c, session)),
    });
  });

  app.get('/sessions/:threadId/skill-experience', async (c) => {
    try {
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) === false)
        return c.json({ success: false, error: 'Session not found' }, 404);
      const query = z
        .object({
          expectedSkillExperience: z.string().max(2048).optional(),
          cursor: z.string().min(1).max(512).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        })
        .parse(c.req.query());
      const expected = query.expectedSkillExperience
        ? experienceFrameReferenceSchema.parse(
            JSON.parse(query.expectedSkillExperience),
          )
        : undefined;
      const data = await orchestrationService.readSkillExperience(
        param(c, 'threadId'),
        readAuthorityFor(c),
        query.cursor,
        query.limit,
        expected,
      );
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) === false)
        return c.json({ success: false, error: 'Session not found' }, 404);
      return data
        ? c.json({ success: true, data })
        : c.json({ success: false, error: 'Session not found' }, 404);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  /**
   * #3568: a key the conversation's inbox holds for someone else, in a state
   * it may still send, is theirs. A send under it would take the turn claim
   * their message waits for, so `/chat` and `/chat/:id/continue` refuse it,
   * whether or not the send asks to be queued, and however the key was
   * learned. Only a caller who may read the conversation is told; anyone else
   * goes on to the dispatch, which refuses a conversation they may not read.
   */
  const inboxKeyHeldRefusal = async (
    c: Context,
    conversationId: string | undefined,
    clientTurnId: string | undefined,
    userId: string,
  ): Promise<Response | undefined> => {
    if (
      !conversationId ||
      !clientTurnId ||
      !deps.threadInbox?.heldByOther(conversationId, clientTurnId, userId) ||
      !(await orchestrationService.hasReadableSession(
        conversationId,
        readAuthorityFor(c),
      ))
    )
      return undefined;
    return c.json(
      {
        success: false,
        // #4512: a held Continue key means that interrupted turn is already
        // being continued (by Station after a restart, or another member);
        // resending under a new key would continue it twice.
        error:
          turnInterruptedContinueBoundaryId(clientTurnId) !== undefined
            ? 'This interrupted turn is already being continued.'
            : "This message key belongs to someone else's queued message. Send under a new key.",
        code: 'inbox_key_held',
      },
      409,
    );
  };

  /**
   * #3568: a key the inbox is starting in this process now, from before its
   * start begins until it answers, including past its deadline (`inFlight`).
   * No Session's ledger may hold the key yet (a cold start claims it once its
   * Session exists, and a live send may continue in a new Session), so a live
   * send under it would be a second send. It is refused with the retryable
   * `client_turn_in_flight`. Another sender meets `inboxKeyHeldRefusal` first
   * while the entry may still be sent, so this reaches the entry's own
   * sender, or anyone once the entry is dismissed (a dismissal does not end
   * the start). Once the start answers, a retry under the key is answered
   * from the conversation-wide ledger. The same read gate applies.
   */
  const inboxKeyDeliveryRefusal = async (
    c: Context,
    conversationId: string | undefined,
    clientTurnId: string | undefined,
    userId: string,
  ): Promise<Response | undefined> => {
    const inbox = deps.threadInbox;
    if (!conversationId || !clientTurnId || !inbox) return undefined;
    const inFlight = inbox.inFlight(conversationId, clientTurnId);
    const changed = inbox.keyBindingChanged(
      conversationId,
      clientTurnId,
      userId,
    );
    if (
      (!inFlight && !changed) ||
      !(await orchestrationService.hasReadableSession(
        conversationId,
        readAuthorityFor(c),
      ))
    )
      return undefined;
    if (changed)
      return c.json(
        {
          success: false,
          error: 'The conversation changed while this message was waiting.',
          code: 'conversation_binding_changed',
        },
        409,
      );
    return c.json(
      {
        success: false,
        error:
          'Station is still sending this queued message. Nothing new was sent; try again in a moment.',
        code: CLIENT_TURN_IN_FLIGHT_CODE,
        retryable: true,
      },
      409,
    );
  };

  /** #3568: what `/chat` answers for a follow-up it handed to the inbox. */
  const queuedFollowUpResponse = (
    c: Context,
    submitted: ReturnType<ThreadInboxDelivery['submit']>,
    followUp: { conversationId: string; clientTurnId: string },
  ): Response | undefined => {
    if (submitted.outcome === 'not-permitted') return undefined;
    if (submitted.outcome === 'conflict')
      return c.json(
        {
          success: false,
          error: submitted.replaced
            ? 'This message was replaced. Check the queue for the new message.'
            : 'This message key was already used for a different queued message.',
          code: INBOX_KEY_CONFLICT_CODE,
        },
        409,
      );
    if (submitted.outcome === 'capacity')
      return c.json(
        {
          success: false,
          error: `This conversation already holds ${submitted.limit} queued messages. Nothing was queued; send it after some of them go.`,
          code: 'conversation_inbox_full',
        },
        409,
      );
    const data: ConversationInboxQueuedReceipt = {
      outcome: 'queued',
      conversationId: submitted.entry.conversationId,
      clientTurnId: followUp.clientTurnId,
      entry: submitted.entry,
    };
    return c.json({ success: true, data }, 202);
  };

  /**
   * `composer`: this is the person-facing `/chat` route that Station's own
   * clients send a typed message through. Only it may mark a send as the
   * person's own (#4827); `/chat/delegated` and `/chat/background` share the
   * handler and never do.
   */
  /**
   * A person's own message reopens the conversation they settled (Open and
   * Settled inbox), for them only. Any client a person drives counts, the
   * CLI included (`personCredentialRequest`); a message sent for someone
   * else (`agentAttributed`) does not.
   */
  const reopenForPersonMessage = (
    c: Context,
    conversationId: string,
    agentAttributed = false,
  ) => {
    if (
      !agentAttributed &&
      personCredentialRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c))
    )
      deps.reopenSettledConversation?.(c, conversationId);
  };
  const handleForegroundMessage = async (
    c: Context,
    route: { composer?: true } = {},
  ) => {
    if (!deps.executeForegroundMessage) {
      return c.json(
        { success: false, error: 'Foreground Agent execution is unavailable' },
        503,
      );
    }
    // Visible to the catch below: what this send bound, for a refusal that
    // must release it.
    let stagedAttachmentsForRelease:
      | readonly StagedAttachmentReference[]
      | undefined;
    let stagedBindingForRelease: AttachmentTurnBinding | undefined;
    let releasePrincipal: PrincipalRef | undefined;
    let releaseDeliveryReceipt: (() => void) | undefined;
    // #3568: set once this send may wait in its conversation's inbox; a
    // busy refusal from the dispatch below then queues it instead.
    let queueOnBusyRefusal: (() => Promise<Response | undefined>) | undefined;
    let inspectBusySettlement: (() => unknown) | undefined;
    const settledRefusal = (error: unknown) =>
      error instanceof TurnIdempotencySettledError
        ? c.json(
            {
              success: false,
              error: errorMessage(error),
              code: error.code,
              disposition: error.disposition,
            },
            409,
          )
        : undefined;
    const receivedAt = performance.now();
    try {
      const {
        delegation: claimedDelegation,
        delegationAttestation,
        clientObservation: rawObservation,
        startWorkspaceMode,
        ...body
      } = getBody(c) as z.infer<typeof foregroundMessageObjectSchema> & {
        delegation?: z.infer<typeof agentDelegationContextSchema>;
        delegationAttestation?: string;
        automaticBackground?: true;
        whenBusy?: 'queue';
        startWorkspaceMode?: z.infer<
          typeof foregroundMessageSchema
        >['startWorkspaceMode'];
        initialChatMemoryMode?: InitialChatMemoryMode;
        clientObservation?: unknown;
      };
      if (!body.clientTurnId)
        return c.json(
          {
            success: false,
            code: 'client_turn_key_required',
            error: 'A client turn key is required.',
          },
          400,
        );
      // Before any lookup of the chat, which would only not find it: a device
      // that was offline must drop the message for good, not try it again.
      if (
        body.conversationId &&
        deps.isConversationDeleted?.(
          body.conversationId,
          resolveDispatchActor(deps, c).userId,
        )
      )
        return c.json(
          {
            success: false,
            error: 'This chat was deleted.',
            code: 'chat_deleted',
            retryable: false,
          },
          410,
        );
      const workspace = body.target.workspace;
      if (startWorkspaceMode) {
        if (
          !deps.startWorkspaceChoice?.select({
            enabled: () => true,
            disabled: () => false,
          })
        ) {
          return c.json(
            new FeaturePreviewDisabledError(
              'start-workspace-choice',
              'Chat workspace choice',
            ).refusal,
            404,
          );
        }
        if (
          !route.composer ||
          claimedDelegation ||
          body.whenBusy ||
          body.target.environment?.kind !== 'current' ||
          workspace?.kind !== 'project' ||
          workspace.cwd !== undefined ||
          !personCredentialRequest(
            c.req.raw,
            deps.resolveInboundDeviceKind?.(c),
          )
        ) {
          return c.json(
            {
              success: false,
              error:
                'Workspace choices require a personal foreground Project start on this Station, without a custom folder or queue.',
            },
            400,
          );
        }
        const { refused } = withoutLockedNoOps({
          defaultWorkspaceIsolation: startWorkspaceMode,
        });
        if (refused) return c.json(managedSettingRefusalBody(refused), 403);
        Object.assign(workspace, {
          workspaceIsolation: { mode: startWorkspaceMode },
        });
      }
      let verifiedMcpPromptOrigin:
        | import('@kontourai/station-contracts/mcp-prompts').VerifiedMcpPromptOrigin
        | undefined;
      if (body.mcpPromptOrigin) {
        try {
          verifiedMcpPromptOrigin = verifyMcpPromptOrigin(
            body.mcpPromptOrigin,
            body.message,
          );
        } catch {
          return c.json(
            {
              success: false,
              error:
                'MCP prompt origin is invalid or expired; run the prompt again.',
            },
            400,
          );
        }
      }
      // #2377 slice C3b: an agent sends without an approval posture.
      const postureRefused = refuseCarriedPosture(c, [
        { path: 'setApprovalMode', value: body.setApprovalMode, kind: 'pick' },
        // A person's approval hint is theirs to send; an agent sends none.
        {
          path: 'personalApprovalDefault',
          value: body.personalApprovalDefault,
          kind: 'pick',
        },
        {
          path: 'target.model.options',
          value: body.target.model?.options,
          kind: 'options',
        },
      ]);
      if (postureRefused) return postureRefused;
      // #2436: full access needs the operator in person or a granted device,
      // whether the send carries it as a pick or asks for it on the options.
      // #4518: a pick above the managed ceiling is refused; a posture carried
      // on the options is a default, lowered where it applies.
      const ceilingRefused = refuseAboveManagedCeiling(c, [
        body.setApprovalMode,
      ]);
      if (ceilingRefused) return ceilingRefused;
      const fullAccessRefused =
        refuseUngrantedFullAccess(c, [body.setApprovalMode]) ??
        refuseUngrantedCarriedFullAccess(c, body.target.model?.options);
      if (fullAccessRefused) return fullAccessRefused;
      const directoryRefused = refuseUngrantedDirectoryWorkspace(
        c,
        body.target,
      );
      if (directoryRefused) return directoryRefused;
      if (
        body.skillExperience &&
        (body.automaticBackground || !body.clientTurnId)
      )
        return c.json(
          {
            success: false,
            error:
              'Skill experiences require foreground execution on this Station and a client turn id.',
          },
          400,
        );
      const conversation = {
        ...(body.conversationId ? { conversationId: body.conversationId } : {}),
        ...(body.expectedInputRequest
          ? { inputReplyThreadId: body.expectedInputRequest.threadId }
          : {}),
      };
      // A station-control caller's new session with no workspace starts in
      // its own Project (owner decision 2026-10-13).
      const target = withCallerProjectWorkspace(
        c,
        deps.stationControlDispatchScope,
        body.target,
        foregroundStartsSession(deps.stationControlDispatchScope, conversation),
      );
      const projectSlug =
        target.workspace?.kind === 'project'
          ? target.workspace.projectSlug
          : undefined;
      // #2377 slice C2a: a station-control caller stays in its scope. An
      // input reply names its thread, a known conversation is a follow-up,
      // anything else starts a session in the Project the body names.
      const facts = newSessionFacts(target, deps.projectDefaultEnvironment);
      const scoped = scopeDispatch(
        c,
        deps.stationControlDispatchScope,
        (ownerId) =>
          foregroundDispatchTarget(deps.stationControlDispatchScope, {
            ownerId,
            ...facts,
            ...conversation,
          }),
      );
      if ('refused' in scoped) return scoped.refused;
      // #5869: another chat's Agent sends a held chat no work, once its scope
      // admitted the follow-up; its own Agent and a person still may.
      if (
        await heldAfterOwnRead(c, [
          conversation.conversationId,
          conversation.inputReplyThreadId,
        ])
      )
        return automationChatHeldReadRefusal(c);
      const projectDefault =
        !target.environment && projectSlug
          ? deps.projectDefaultEnvironment?.(projectSlug)
          : undefined;
      // The scope decision read this default without failing on a missing
      // Project (`newSessionFacts`). A default it could not read then that
      // names another Station now was never decided: refuse it as the rule
      // refuses another Station.
      if (!facts.remote && namesAnotherStation(projectDefault)) {
        const remoteRefused = refuseRemoteForStationControlCaller(c, true);
        if (remoteRefused) return remoteRefused;
      }
      const resolvedTarget = normalizeExecutionTarget(
        withCanonicalCwd(target, scoped.canonicalCwd),
        projectDefault,
      );
      if (
        deps.resolveInboundDeviceKind?.(c) === 'delegation' &&
        resolvedTarget.environment.kind !== 'current'
      ) {
        deps.noteStationRefusal?.(c, 'for a third Station');
        return c.json(
          { success: false, error: 'Receiver-local conversation required' },
          403,
        );
      }
      // #5869: a held chat's own Agent sends work only within its chat and
      // the chats it delegates to. A new chat it starts here is one of its
      // delegates (Station derives the delegation from the caller); an
      // existing chat outside them, or a chat on another Station, is not.
      if (
        heldCallerSendsOutside(
          c,
          resolvedTarget.environment.kind !== 'current',
          foregroundStartsSession(
            deps.stationControlDispatchScope,
            conversation,
          )
            ? []
            : [conversation.conversationId, conversation.inputReplyThreadId],
        )
      )
        return automationChatHeldSendRefusal(c);
      if (body.skillExperience && resolvedTarget.environment.kind !== 'current')
        return c.json(
          {
            success: false,
            error:
              'Skill experiences require foreground execution on this Station.',
          },
          400,
        );

      const { principal, userId, ownerAttribution, fullAccessGrant } =
        resolveDispatchActor(deps, c);
      const clientObservation =
        route.composer && resolvedTarget.environment.kind === 'current'
          ? readClientObservation(c, rawObservation, body.conversationId)
          : undefined;
      const keyHeld = await inboxKeyHeldRefusal(
        c,
        body.conversationId,
        body.clientTurnId,
        userId,
      );
      if (keyHeld) return keyHeld;
      if (body.expectedInputRequest) {
        const context = orchestrationService.inspectInputReplyContext(
          body.expectedInputRequest,
          readAuthorityFor(c),
        );
        if (
          deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
          context.state !== 'open' ||
          context.conversationId !== body.conversationId ||
          context.agentId !== executionProfileAgentId(resolvedTarget.agent) ||
          (typeof resolvedTarget.agent !== 'string' &&
            (resolvedTarget.agent.executionAgent !== context.executionAgentId ||
              resolvedTarget.agent.expectedDefinitionFingerprint !==
                context.expectedDefinitionFingerprint)) ||
          body.target.environment?.kind !== 'current' ||
          body.target.workspace ||
          body.target.model
        ) {
          return c.json(
            {
              success: false,
              error:
                'The input request or its conversation binding changed. Inspect the current request.',
              code: 'input_request_changed',
            },
            409,
          );
        }
        resolvedTarget.agent = context.executionAgentId
          ? {
              kind: 'agent-execution-override',
              agent: agentId(context.agentId),
              executionAgent: agentId(context.executionAgentId),
              ...(context.expectedDefinitionFingerprint
                ? {
                    expectedDefinitionFingerprint:
                      context.expectedDefinitionFingerprint,
                  }
                : {}),
            }
          : agentId(context.agentId);
      }
      const stagedAttachments = body.attachmentRefs as
        | StagedAttachmentReference[]
        | undefined;
      const stagedAttemptId = stagedAttachments?.length
        ? randomUUID()
        : undefined;
      if (stagedAttachments?.length && !principal) {
        throw new PrincipalUnresolvedError(
          'Attachment staging requires a resolved request principal.',
        );
      }
      if (
        stagedAttachments?.length &&
        (!body.conversationId || !body.clientTurnId)
      ) {
        throw new Error(
          'Attachment staging requires the resolved thread and client turn identities.',
        );
      }
      if (stagedAttachments?.length && !deps.hydrateStagedAttachments) {
        throw new Error('Attachment staging is unavailable for this Station.');
      }
      // #2601: the body's context is a claim; this is what gets stamped.
      const resolvedDelegation = await deps.resolveRequestDelegation?.(
        c.req.raw,
        {
          tool: 'send_message',
          ...(claimedDelegation
            ? { delegation: claimedDelegation as AgentDelegationContext }
            : {}),
          ...(delegationAttestation
            ? { attestation: delegationAttestation }
            : {}),
        },
      );
      const delegation = resolvedDelegation?.context;
      assertInheritedDelegationToolPolicy(delegation);
      let stagedBinding: AttachmentTurnBinding | undefined;
      const foregroundRequest = {
        ...body,
        ...(clientObservation ? { clientObservation } : {}),
        ...(verifiedMcpPromptOrigin
          ? { mcpPromptOrigin: verifiedMcpPromptOrigin }
          : {}),
        ...(delegation ? { delegation } : {}),
        // #3323: how the route came by `delegation`, stamped beside it by the
        // start. Set here only, after the body spread, so a body can never
        // supply it.
        delegationProvenance: resolvedDelegation?.provenance,
        // #4827: whether a person typed this message, decided here from the
        // route and the verified caller only, after the body spread, so a
        // body can never supply it. Not for a delegation, an automatic
        // background send, an agent-attributed start, or an MCP prompt
        // expansion (an MCP server wrote that text).
        personAuthored:
          route.composer === true &&
          !claimedDelegation &&
          !delegation &&
          body.automaticBackground !== true &&
          ownerAttribution === undefined &&
          !verifiedMcpPromptOrigin &&
          personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c))
            ? (true as const)
            : undefined,
        ...(stagedAttachments?.length
          ? {
              stagedSubmission: {
                ownerId: principal!.id,
                references: stagedAttachments,
              },
              resolveAttachments: (
                binding: { threadId: string; clientTurnId: string },
                options?: { inspectOnly?: true },
              ) =>
                (() => {
                  if (options?.inspectOnly)
                    return deps.hydrateStagedAttachments!(
                      principal!,
                      stagedAttachments,
                      binding,
                      options,
                    );
                  stagedBinding = { ...binding, attemptId: stagedAttemptId };
                  stagedBindingForRelease = stagedBinding;
                  stagedAttachmentsForRelease = stagedAttachments;
                  releasePrincipal = principal;
                  return deps.hydrateStagedAttachments!(
                    principal!,
                    stagedAttachments,
                    stagedBinding,
                  );
                })(),
            }
          : body.attachments
            ? { attachments: body.attachments as ChatAttachmentInput[] }
            : {}),
        target: resolvedTarget,
        userId,
        // archive#4075 stage 2: rides alongside `userId` to the ONE
        // production `sendTurn` implementation (station-control-delegation.ts),
        // which stamps it into the dispatch context so the resulting
        // `turn.started` carries the dispatching principal at emit time.
        principal,
        ownerAttribution,
        fullAccessGrant,
        // #2873: the scope decision above, run again where the engine spawns.
        ...(scoped.spawn ? { dispatchCwdAdmission: scoped.spawn } : {}),
        clientOrigin: resolveClientOriginForRequest(c.req.raw),
        // A person's own interactive chat, which alone records and inherits
        // a Project's last-used values (`project-chat-defaults.ts`).
        ...(isPersonChatRequest({
          mayBeAnAgent: requestMayBeAnAgent(c.req.raw),
          inboundDeviceKind: deps.resolveInboundDeviceKind?.(c),
          automaticBackground: body.automaticBackground === true,
          delegated: Boolean(claimedDelegation || delegation),
          ownerAttributed: ownerAttribution !== undefined,
        })
          ? { personChatStart: true as const }
          : {}),
        // Only the join wait a same-key retry may spend; never the send.
        joinWaitSignal: c.req.raw.signal,
      } as ForegroundMessageRequest;
      if (body.initialChatMemoryMode) {
        const mode = body.initialChatMemoryMode;
        const initialize = deps.initializeChatMemory;
        if (
          !initialize ||
          !foregroundRequest.personAuthored ||
          resolvedTarget.environment.kind !== 'current'
        )
          return c.json(
            {
              success: false,
              error:
                'Private memory requires a new personal chat on this Station.',
            },
            403,
          );
        foregroundRequest.initializeChatMemory = (id) =>
          initialize(c, userId, id, mode);
      }
      // Not a delegation or an automatic background send.
      const reopenForSender = () => {
        if (
          body.conversationId &&
          route.composer === true &&
          !claimedDelegation &&
          !delegation &&
          body.automaticBackground !== true
        )
          reopenForPersonMessage(
            c,
            body.conversationId,
            ownerAttribution !== undefined,
          );
      };
      const markPatchCommentsSent = async (
        conversationId: string,
        acceptingSessionId: string,
        clientTurnId: string,
      ) => {
        const review = deps.turnPatchComments;
        if (
          !foregroundRequest.personAuthored ||
          resolvedTarget.environment.kind !== 'current' ||
          !review ||
          !body.message.includes('Patch comment ')
        )
          return;
        try {
          if (!mayReviewTurnPatch(c, acceptingSessionId)) return;
          review.requirePreview();
          const members =
            orchestrationService.conversationSessionIds(conversationId);
          if (!members.includes(acceptingSessionId)) return;
          const tenantId = getTenantRequestContext(c.req.raw)?.tenantId ?? null;
          for (const threadId of members) {
            if (!mayReviewTurnPatch(c, threadId)) continue;
            const isAuthorized = () => {
              const currentMembers =
                orchestrationService.conversationSessionIds(conversationId);
              return (
                currentMembers.includes(acceptingSessionId) &&
                currentMembers.includes(threadId) &&
                mayReviewTurnPatch(c, acceptingSessionId) &&
                (threadId === acceptingSessionId ||
                  mayReviewTurnPatch(c, threadId))
              );
            };
            await review.store
              .markSent(
                { tenantId, threadId },
                userId,
                body.message,
                clientTurnId,
                isAuthorized,
              )
              .catch((error: unknown) => {
                deps.logger.warn?.('Could not update sent patch comments', {
                  threadId,
                  error: errorMessage(error),
                });
              });
          }
        } catch (error) {
          if (error instanceof FeaturePreviewDisabledError) return;
          deps.logger.warn?.('Could not update sent patch comments', {
            threadId: acceptingSessionId,
            error: errorMessage(error),
          });
        }
      };
      const inputDigest = foregroundTurnSubmissionDigest(foregroundRequest);
      if (body.conversationId && body.clientTurnId) {
        const conversationId = body.conversationId;
        const clientTurnId = body.clientTurnId;
        inspectBusySettlement = () =>
          orchestrationService.inspectTurnDelivery(
            conversationId,
            clientTurnId,
            readAuthorityFor(c),
            inputDigest,
          );
      }
      // Continuing a chat changes it: a caller who may read it but not change
      // it is refused here, before a follow-up is queued, a file is stored or
      // the chat is reopened for them. A chat the caller cannot read goes on
      // to the refusals below, unchanged.
      if (
        body.conversationId &&
        resolvedTarget.environment.kind === 'current' &&
        orchestrationService.ownerWritesInSomebodyElses(
          body.conversationId,
          userId,
        )
      )
        throw new SomebodyElsesPartError();
      if (
        body.conversationId &&
        (await orchestrationService.hasReadableSession(
          body.conversationId,
          readAuthorityFor(c),
        )) &&
        !mayChangeConversation(c, body.conversationId)
      )
        throw new Error('The requested conversation is unavailable.');
      // #3568: a follow-up to a busy conversation waits in its inbox rather
      // than being refused. Only for a caller that may read the conversation,
      // whose body names exactly the binding the inbox will continue through,
      // and whom placement would accept (`submit` refuses anyone else); any
      // other send goes on to the dispatch, which answers it as before.
      const followUp =
        deps.threadInbox && !clientObservation && !body.initialChatMemoryMode
          ? inboxFollowUpOf(body, {
              delegated: Boolean(claimedDelegation || delegation),
              remote: resolvedTarget.environment.kind !== 'current',
              filesQueueable: Boolean(
                deps.storeQueuedAttachment &&
                  (!stagedAttachments?.length ||
                    (principal &&
                      deps.hydrateStagedAttachments &&
                      deps.acceptStagedAttachments &&
                      deps.releaseStagedAttachments)),
              ),
            })
          : undefined;
      const followUpBinding =
        followUp &&
        (await orchestrationService.hasReadableSession(
          followUp.conversationId,
          readAuthorityFor(c),
        ))
          ? await matchFollowUpTargetBinding(
              orchestrationService,
              followUp.conversationId,
              body.target as ExecutionTarget,
              readAuthorityFor(c),
            )
          : undefined;
      if (followUp && followUpBinding) {
        const inbox = deps.threadInbox!;
        const delivery = orchestrationService.inspectTurnDelivery(
          followUp.conversationId,
          followUp.clientTurnId,
          readAuthorityFor(c),
          inputDigest,
        );
        if (delivery === null)
          throw new Error('The requested conversation is unavailable.');
        queueOnBusyRefusal = async () => {
          // Files wait in the blob store, not in the entry. A stage the live
          // attempt already bound keeps that binding; it is accepted only
          // once the entry is queued and released otherwise, so a resend of
          // the same chips is never refused as bound.
          const filesBinding = stagedAttachments?.length
            ? (stagedBinding ?? {
                threadId: followUp.conversationId,
                clientTurnId: followUp.clientTurnId,
                attemptId: stagedAttemptId,
              })
            : undefined;
          const settleStage = (queued: boolean) => {
            if (!filesBinding || !stagedAttachments?.length) return;
            if (queued)
              deps.acceptStagedAttachments?.(
                principal!,
                stagedAttachments,
                filesBinding,
              );
            else
              deps.releaseStagedAttachments?.(
                principal!,
                stagedAttachments,
                filesBinding,
              );
          };
          if (stagedAttachments?.length) {
            const pending =
              orchestrationService.readPendingConversationSubmission(
                followUp.conversationId,
                followUp.clientTurnId,
                readAuthorityFor(c),
                userId,
              );
            if (pending) {
              if (pending.inputDigest !== inputDigest)
                throw new ClientTurnInputConflictError();
              return queuedFollowUpResponse(
                c,
                { outcome: 'queued', entry: pending.entry },
                followUp,
              );
            }
          }
          let attachments: ThreadInboxAttachment[] | undefined;
          if (body.attachments?.length || stagedAttachments?.length) {
            const inputs = filesBinding
              ? deps.hydrateStagedAttachments!(
                  principal!,
                  stagedAttachments!,
                  filesBinding,
                )
              : (body.attachments as ChatAttachmentInput[]);
            attachments = [];
            for (const input of inputs) {
              const parsed = parseChatAttachmentDataUrl(input.dataUrl);
              const blobRef = parsed
                ? deps.storeQueuedAttachment!(
                    Buffer.from(parsed.base64, 'base64'),
                  )
                : undefined;
              if (!blobRef) {
                settleStage(false);
                return undefined;
              }
              attachments.push({
                kind: input.kind,
                name: input.name,
                mimeType: input.mimeType,
                size: input.size,
                blobRef,
              });
            }
          }
          const reviewSessionId =
            followUpBinding.expectedInboxSessionId ??
            orchestrationService.currentConversationSessionId(
              followUp.conversationId,
            );
          let submitted: ReturnType<ThreadInboxDelivery['submit']> | undefined;
          try {
            submitted = inbox.submit({
              conversationId: followUp.conversationId,
              clientTurnId: followUp.clientTurnId,
              payload: {
                message: followUp.message,
                ...followUpBinding,
                ...(attachments ? { attachments } : {}),
                ...(followUp.automaticBackground
                  ? { automaticBackground: true as const }
                  : {}),
                inputDigest,
                ...(followUp.ambientContext
                  ? { ambientContext: followUp.ambientContext }
                  : {}),
                ...(followUp.model ? { model: followUp.model } : {}),
                actor: {
                  userId,
                  ...(principal ? { principal } : {}),
                  ...(ownerAttribution ? { ownerAttribution } : {}),
                },
                clientOrigin: foregroundRequest.clientOrigin,
                ...(foregroundRequest.personAuthored
                  ? { authoredBy: 'person' as const }
                  : {}),
              },
            });
          } finally {
            settleStage(submitted?.outcome === 'queued');
          }
          if (submitted.outcome === 'queued') {
            reopenForSender();
            await markPatchCommentsSent(
              followUp.conversationId,
              reviewSessionId,
              followUp.clientTurnId,
            );
          }
          return queuedFollowUpResponse(c, submitted, followUp);
        };
        if (
          (!stagedAttachments?.length || delivery.outcome === 'not-received') &&
          inbox.mustQueue(followUp.conversationId)
        ) {
          const held = await queueOnBusyRefusal();
          if (held) return held;
          // Placement would refuse this sender: the live send answers it.
          queueOnBusyRefusal = undefined;
        }
      }
      // Not held, so this send takes the live path: never under a key the
      // inbox is still sending.
      const keyRefused = await inboxKeyDeliveryRefusal(
        c,
        body.conversationId,
        body.clientTurnId,
        userId,
      );
      if (keyRefused) return keyRefused;
      // Admitted: from here until the route answers, the delivery lookup says
      // Station has this send (a cold session start can take a long time
      // before the turn ledger holds anything).
      if (body.conversationId && body.clientTurnId)
        releaseDeliveryReceipt = deliveryReceipts.begin({
          callerKey: mutationIdentity(c).ownerKey,
          conversationId: body.conversationId,
          clientTurnId: body.clientTurnId,
          forwarded: resolvedTarget.environment.kind !== 'current',
        });
      reopenForSender();
      // Keep the notice on this response only. A retry gets the durable chat
      // handle, even if the owner has already decided the proposal.
      let pendingMemory = false;
      const data = await runForegroundCreateClaim(
        deps.delegationAttemptClaimStore?.createRequests,
        foregroundRequest,
        readAuthorityFor(c),
        body,
        (request) => {
          const send = () =>
            deps.executeForegroundMessage!(request as ForegroundMessageRequest);
          return foregroundRequest.personAuthored && deps.withPrivateMemoryBrief
            ? deps.withPrivateMemoryBrief(
                c,
                send,
                resolvedTarget.environment.kind === 'current' &&
                  !resolvedTarget.workspace &&
                  !body.initialChatMemoryMode &&
                  !body.expectedInputRequest
                  ? {
                      message: request.message,
                      conversationId: request.conversationId,
                      onPending: () => {
                        pendingMemory = true;
                      },
                    }
                  : undefined,
              )
            : send();
        },
        async (id) => orchestrationService.hasSessionStartRecord(id),
        await createRequestCallerSession(c.req.raw),
      );
      if (stagedAttachments?.length && stagedBinding) {
        deps.acceptStagedAttachments?.(
          principal!,
          stagedAttachments,
          stagedBinding,
        );
      }
      if (
        body.conversationId &&
        body.clientTurnId &&
        data.conversationId === body.conversationId
      )
        await markPatchCommentsSent(
          data.conversationId,
          data.sessionId,
          body.clientTurnId,
        );
      // archive#1897 logging slice 3: bind conversationId/agentSlug/userId
      // on the handle THIS dispatch actually resolved (never the request
      // body's optional `conversationId`, which is absent for a brand-new
      // conversation) so `read_logs?q=<conversationId>` and a
      // `MonitoringEmitter` event correlate on the same field.
      {
        const child = deps.logger.child?.(
          sessionCorrelationBindings({
            conversationId: data.conversationId,
            agentSlug:
              typeof data.target?.id === 'string' ? data.target.id : undefined,
            userId,
          }),
        );
        (child ?? deps.logger).debug('Foreground chat message dispatched', {
          hasAttachments: Boolean(body.attachments?.length),
        });
      }
      return c.json({
        success: true,
        data: pendingMemory
          ? { ...data, privateMemory: 'pending-review' }
          : data,
      });
    } catch (failure) {
      let error = failure;
      const ceilingFailure = managedApprovalCeilingFailure(c, error);
      if (ceilingFailure) return ceilingFailure;
      if (error instanceof CreateRequestCapacityError)
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            code: error.code,
            retryable: error.retryable,
            limit: error.limit,
          },
          429,
        );
      if (error instanceof CreateRequestConflictError)
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            code: 'client_turn_input_conflict',
          },
          409,
        );
      if (error instanceof CreateRequestIndeterminateError)
        return c.json(
          {
            ...providerFailure('indeterminate', 'indeterminate'),
            success: false,
            error: errorMessage(error),
            code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
            outcome: 'indeterminate',
            conversationId: error.sessionId,
            sessionId: error.sessionId,
            clientTurnId: error.clientTurnId,
          },
          409,
        );
      if (error instanceof ConversationTurnQueuedError)
        return queuedFollowUpResponse(
          c,
          { outcome: 'queued', entry: error.entry },
          error.entry,
        );
      const settled = settledRefusal(error);
      if (settled) return settled;
      const busyCode = errorCode(error);
      if (busyCode && INBOX_BUSY_REFUSAL_CODES.has(busyCode)) {
        try {
          inspectBusySettlement?.();
        } catch (inspectionError) {
          const closed = settledRefusal(inspectionError);
          if (closed) return closed;
          // An unavailable or unauthorized inspection supplies no settlement.
        }
        if (queueOnBusyRefusal) {
          try {
            const held = await queueOnBusyRefusal();
            if (held) return held;
          } catch (queueError) {
            const closed = settledRefusal(queueError);
            if (closed) return closed;
            if (!(queueError instanceof ClientTurnInputConflictError))
              throw queueError;
            error = queueError;
          }
        }
      }
      const refused =
        delegationRefusal(c, error) ??
        fullAccessRefusalFor(c, error) ??
        dispatchCwdRefusalFor(c, error);
      if (refused) return refused;
      if (error instanceof ForegroundDeliveryReceiptCapacityError)
        return c.json(
          {
            success: false,
            error: FOREGROUND_DELIVERY_CAPACITY_MESSAGE,
            code: 'foreground_delivery_capacity',
          },
          503,
        );
      if (error instanceof ForegroundMessageIndeterminateError) {
        return c.json(
          {
            ...providerFailure('indeterminate', 'indeterminate'),
            success: false,
            error: FOREGROUND_MESSAGE_INDETERMINATE_ERROR,
            code: error.code,
            outcome: error.outcome,
            receipt: error.detail.receipt,
            receiptStatus: error.detail.receiptStatus,
            session: error.detail.session,
          },
          409,
        );
      }
      if (error instanceof ForegroundMessageTurnIdentityUnavailableError) {
        return c.json(
          {
            ...providerFailure('indeterminate', 'indeterminate'),
            success: false,
            error: FOREGROUND_MESSAGE_INDETERMINATE_ERROR,
            code: error.code,
            outcome: error.outcome,
          },
          409,
        );
      }
      if (isForegroundIndeterminateShape(error)) {
        return c.json(
          {
            ...providerFailure('indeterminate', 'indeterminate'),
            success: false,
            error: FOREGROUND_MESSAGE_INDETERMINATE_ERROR,
            code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
            outcome: 'indeterminate',
          },
          409,
        );
      }
      // #480 scope correction: a foreground Project dispatch a peer does
      // not offer is a named refusal, not malformed input — exact safe
      // copy by the closed code, never the raw target or internals.
      if (error instanceof ReceiverExecutionRefusal)
        return c.json(
          {
            success: false,
            error: RECEIVER_EXECUTION_REFUSAL_COPY[error.code],
            code: error.code,
          },
          403,
        );
      // A stalled/unreachable server-side mount is temporary infrastructure
      // unavailability, not malformed client input (archive#2552).
      const unreachableWorkspace = projectWorkspaceUnreachable(error);
      // This attempt provably sent no files. Release only its lease in case
      // the winner is still sending a shared stage under the same key.
      if (
        (errorCode(error) === ATTACHMENT_INPUT_UNSUPPORTED_CODE ||
          errorCode(error) === ATTACHMENT_DISK_LOW_CODE ||
          errorCode(error) === ATTACHMENT_LIMIT_REACHED_CODE ||
          errorCode(error) === 'client_turn_input_conflict' ||
          (error instanceof OrchestrationCommandDispatchError &&
            error.receipt.status === 'rejected' &&
            error.kind === 'busy' &&
            error.failurePhase === 'refused')) &&
        stagedAttachmentsForRelease?.length &&
        stagedBindingForRelease &&
        releasePrincipal
      ) {
        deps.releaseStagedAttachments?.(
          releasePrincipal,
          stagedAttachmentsForRelease,
          stagedBindingForRelease,
        );
      }
      // A refusal with no closed code reaches the client only as generic
      // "try again" copy, and nothing else records it: name it here, or the
      // failure cannot be diagnosed afterwards.
      if (!errorCode(error))
        (deps.logger.warn ?? deps.logger.debug)(
          'Foreground chat message refused without a failure code',
          {
            conversationId: (getBody(c) as { conversationId?: unknown })
              .conversationId,
            errorName: error instanceof Error ? error.name : typeof error,
            error: errorMessage(error).slice(0, 500),
            elapsedMs: Math.round(performance.now() - receivedAt),
          },
        );
      return c.json(
        {
          success: false,
          error:
            errorCode(error) === MODEL_PROVIDER_AMBIGUOUS_CODE
              ? MODEL_PROVIDER_AMBIGUOUS_SUMMARY
              : errorMessage(error),
          ...(errorCode(error) ? { code: errorCode(error) } : {}),
          ...(error instanceof UnavailableAgentProviderAmbiguousError
            ? providerFailure('model_unavailable', 'refused')
            : {}),
          ...(error instanceof OrchestrationCommandDispatchError &&
          error.kind !== undefined
            ? {
                kind: error.kind,
                retryable: error.retryable,
                failurePhase: error.failurePhase,
              }
            : {}),
        },
        unreachableWorkspace
          ? 503
          : // #4520: the managed policy does not allow the engine.
            errorCode(error) === MANAGED_POLICY_ENGINE_REFUSED_CODE
            ? 403
            : // The caller's view of the Agent is stale: a conflict with the
              // current binding, not malformed input.
              errorCode(error) === EXECUTION_ENGINE_CHANGED_CODE ||
                errorCode(error) === EXECUTION_CREDENTIAL_CHANGED_CODE ||
                // An earlier handoff awaits its target Session: a conflict
                // with the conversation's state, as the handoff routes
                // answer it, not malformed input.
                errorCode(error) ===
                  CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget ||
                // Another attempt still holds the key: a conflict to retry,
                // as the inbox's own in-flight refusal answers it.
                errorCode(error) === CLIENT_TURN_IN_FLIGHT_CODE ||
                errorCode(error) === 'client_turn_input_conflict' ||
                errorCode(error) === 'inbox_key_held'
              ? 409
              : 400,
      );
    } finally {
      releaseDeliveryReceipt?.();
    }
  };
  app.post('/chat', validate(foregroundMessageSchema), (c) =>
    handleForegroundMessage(c, { composer: true }),
  );
  app.post(
    '/chat/with-private-memory',
    validate(initialMemoryMessageSchema),
    (c) => handleForegroundMessage(c, { composer: true }),
  );
  app.post('/chat/delegated', validate(delegatedForegroundMessageSchema), (c) =>
    handleForegroundMessage(c),
  );
  app.post('/chat/background', validate(foregroundMessageSchema), async (c) => {
    const body = getBody(c);
    c.set('body' as never, { ...body, automaticBackground: true });
    return await handleForegroundMessage(c);
  });

  const handleConversationHandoff = async (c: Context, staged: boolean) => {
    if (staged && !deps.stagedHandoffEnabled?.()) {
      const { id, label } = STAGED_CONVERSATION_HANDOFF_PREVIEW;
      return c.json(new FeaturePreviewDisabledError(id, label).refusal, 404);
    }
    if (!deps.handoffConversation) {
      return c.json(
        { success: false, error: 'Agent/engine handoff is unavailable' },
        503,
      );
    }
    try {
      const body = getBody(c);
      if (staged !== Boolean(body.stagedHandoff)) {
        return c.json(
          {
            success: false,
            error: 'The handoff route and context policy do not match.',
          },
          400,
        );
      }
      // #2377 slice C3b: no station-control tool reaches this route today;
      // if one ever does, it hands off without an approval posture.
      const postureRefused = refuseCarriedPosture(c, [
        {
          path: 'setApprovalMode',
          value: (body as { setApprovalMode?: unknown }).setApprovalMode,
          kind: 'pick',
        },
        {
          path: 'personalApprovalDefault',
          value: (body as { personalApprovalDefault?: unknown })
            .personalApprovalDefault,
          kind: 'pick',
        },
        {
          path: 'target.model.options',
          value: body.target.model?.options,
          kind: 'options',
        },
      ]);
      if (postureRefused) return postureRefused;
      // #4518: as on `/chat`, a pick above the managed ceiling is refused.
      const ceilingRefused = refuseAboveManagedCeiling(c, [
        (body as { setApprovalMode?: unknown }).setApprovalMode,
      ]);
      if (ceilingRefused) return ceilingRefused;
      const fullAccessRefused =
        refuseUngrantedFullAccess(c, [
          (body as { setApprovalMode?: unknown }).setApprovalMode,
        ]) ?? refuseUngrantedCarriedFullAccess(c, body.target.model?.options);
      if (fullAccessRefused) return fullAccessRefused;
      const directoryRefused = refuseUngrantedDirectoryWorkspace(
        c,
        body.target,
      );
      if (directoryRefused) return directoryRefused;
      const { principal, userId, ownerAttribution, fullAccessGrant } =
        resolveDispatchActor(deps, c);
      const conversationId = param(c, 'conversationId');
      const refused = somebodyElsesPart(c, conversationId);
      if (refused) return refused;
      const data = await deps.handoffConversation({
        ...body,
        target: normalizeExecutionTarget(body.target),
        ...(body.attachments
          ? { attachments: body.attachments as ChatAttachmentInput[] }
          : {}),
        conversationId,
        userId,
        // archive#4075 stage 2 review round 1 (F1): dropped here originally
        // — threaded exactly like /chat above, through
        // executeForegroundMessage/executeExecutionTargetMessage's existing
        // `input.principal` seam, so an explicit engine/Agent handoff's
        // turn.started is attributed at emit time too.
        principal,
        ownerAttribution,
        fullAccessGrant,
        clientOrigin: resolveClientOriginForRequest(c.req.raw),
      });
      if (!isCreateRequestHandle(data)) {
        return c.json(
          {
            ...providerFailure('indeterminate', 'indeterminate'),
            success: false,
            error:
              'Agent/engine handoff may have started but did not return a provider turn id',
            code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
            outcome: 'indeterminate',
          },
          409,
        );
      }
      return c.json({ success: true, data });
    } catch (error) {
      const fullAccessRefused = fullAccessRefusalFor(c, error);
      if (fullAccessRefused) return fullAccessRefused;
      if (error instanceof ForegroundMessageIndeterminateError) {
        return c.json(
          {
            ...providerFailure('indeterminate', 'indeterminate'),
            success: false,
            error: FOREGROUND_MESSAGE_INDETERMINATE_ERROR,
            code: error.code,
            outcome: error.outcome,
            receipt: error.detail.receipt,
            receiptStatus: error.detail.receiptStatus,
            session: error.detail.session,
          },
          409,
        );
      }
      if (
        error instanceof ForegroundMessageTurnIdentityUnavailableError ||
        isForegroundIndeterminateShape(error)
      ) {
        return c.json(
          {
            ...providerFailure('indeterminate', 'indeterminate'),
            success: false,
            error: FOREGROUND_MESSAGE_INDETERMINATE_ERROR,
            code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
            outcome: 'indeterminate',
          },
          409,
        );
      }
      return c.json(
        {
          success: false,
          error: errorMessage(error),
          ...(errorCode(error) ? { code: errorCode(error) } : {}),
          ...(error instanceof OrchestrationCommandDispatchError &&
          error.kind !== undefined
            ? {
                kind: error.kind,
                retryable: error.retryable,
                failurePhase: error.failurePhase,
              }
            : {}),
        },
        // #4520: the managed policy does not allow the engine.
        errorCode(error) === MANAGED_POLICY_ENGINE_REFUSED_CODE ? 403 : 409,
      );
    }
  };
  app.post(
    '/conversations/:conversationId/handoff',
    validateFiles(conversationHandoffSchema),
    (c) => handleConversationHandoff(c, false),
  );
  app.post(
    '/conversations/:conversationId/staged-handoff',
    validateFiles(conversationHandoffSchema),
    (c) => handleConversationHandoff(c, true),
  );

  /**
   * Foreground delivery lookup (`TurnDeliveryInspection`): what this Station
   * knows about the send that carried `clientTurnId` into the conversation.
   * Read-only. A conversation the caller may not read answers `not-received`
   * like a key nothing holds, never 404, so the lookup reveals nothing about
   * other callers' conversations. Not on any Station Control tool's route
   * table: it is a device's recovery read, not an agent capability.
   */
  app.get(
    '/conversations/:conversationId/turn-deliveries/:clientTurnId',
    (c) => {
      const conversationId = param(c, 'conversationId');
      const clientTurnId = param(c, 'clientTurnId');
      // The same bounds the send schemas put on these ids.
      if (
        conversationId.length === 0 ||
        conversationId.length > 512 ||
        clientTurnId.length === 0 ||
        clientTurnId.length > 200
      )
        return c.json(
          { success: false, error: 'Invalid conversation or turn key' },
          400,
        );
      const answer = (data: TurnDeliveryInspection) =>
        c.json({ success: true, data });
      let durable: ReturnType<OrchestrationService['inspectTurnDelivery']>;
      try {
        durable = orchestrationService.inspectTurnDelivery(
          conversationId,
          clientTurnId,
          readAuthorityFor(c),
        );
      } catch (error) {
        if (error instanceof TurnIdempotencySettledError)
          return c.json(
            {
              success: false,
              error: errorMessage(error),
              code: error.code,
              disposition: error.disposition,
            },
            409,
          );
        throw error;
      }
      // A turn the ledger settled outranks the request still being answered.
      // Only the public fields: the ledger also names the Session a live
      // claim is on (for a resend to join), which this answer never shows.
      if (durable && durable.outcome !== 'not-received')
        return answer(
          durable.outcome === 'started'
            ? {
                outcome: 'started',
                sessionId: durable.sessionId,
                turnId: durable.turnId,
                conversationId,
                clientTurnId,
              }
            : { outcome: durable.outcome, conversationId, clientTurnId },
        );
      // #3568: a follow-up the conversation's inbox holds for this caller.
      const held = deps.threadInbox?.deliveryOutcome(
        conversationId,
        clientTurnId,
        resolveDispatchActor(deps, c).userId,
      );
      if (held) return answer({ outcome: held, conversationId, clientTurnId });
      const inFlight = deliveryReceipts.has({
        callerKey: mutationIdentity(c).ownerKey,
        conversationId,
        clientTurnId,
      });
      if (inFlight)
        return answer({ outcome: 'received', conversationId, clientTurnId });
      // Nothing here holds the key. That proves the send never reached the
      // engine only when the conversation runs on THIS Station: one this
      // Station forwards elsewhere (its Project's default Environment is
      // another one, or a send was forwarded while this process ran) keeps
      // its turn ledger there, out of sight.
      const projectSlug = c.req.query('projectSlug');
      // Reached with no ledger record here (`durable` null or not-received):
      // a conversation that started on this Station can still have its later
      // sends forwarded elsewhere.
      const projectEnvironment =
        projectSlug && projectSlug.length <= 512
          ? deps.projectDefaultEnvironment?.(projectSlug)
          : undefined;
      const forwarded =
        (projectEnvironment !== undefined &&
          projectEnvironment.kind !== 'current') ||
        deliveryReceipts.forwarded({
          callerKey: mutationIdentity(c).ownerKey,
          conversationId,
        });
      return answer({
        outcome: forwarded ? 'unknown' : 'not-received',
        conversationId,
        clientTurnId,
      });
    },
  );

  /**
   * #3568: a conversation's inbox, the follow-ups Station holds for it and
   * sends when its turn ends. Every client of the conversation reads the
   * same list. A conversation the caller may not read answers 404, like one
   * that does not exist.
   */
  // The chats Station copied from other tools for one Project (`?project=`), or
  // from folders in no Project: GET says how many, DELETE begins to delete.
  const copiedChats =
    (act: 'copiedChats' | 'deleteCopiedChats') => async (c: Context) => {
      const project = c.req.query('project');
      if (
        project !== undefined &&
        !(project.length > 0 && project.length <= 256)
      )
        return c.json({ success: false, error: 'No such Project' }, 400);
      // Copied chats are the operator's, and only a person deletes chats.
      if (
        !personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c)) ||
        deps.actsAsOperator?.(c.req.raw) !== true
      )
        return c.json(
          {
            success: false,
            error:
              'Only this Station’s operator can delete copied chats, in the Station app.',
            code: 'person_only',
          },
          403,
        );
      try {
        return c.json({
          success: true,
          data: await orchestrationService[act](project),
        });
      } catch (error) {
        if (
          error instanceof CopyingIsOnError ||
          error instanceof ConversationDeletionRefusedError
        )
          return c.json(
            { success: false, error: error.message, code: error.code },
            409,
          );
        throw error;
      }
    };
  app.get('/copied-chats', copiedChats('copiedChats'));
  app.delete('/copied-chats', copiedChats('deleteCopiedChats'));

  // What the question before a delete says. It writes nothing.
  app.get('/conversations/:conversationId/deletion', async (c) => {
    const conversationId = param(c, 'conversationId');
    if (!personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c)))
      return c.json(
        {
          success: false,
          error: 'Only a person can delete a chat, in the Station app.',
          code: 'person_only',
        },
        403,
      );
    try {
      const { userId } = resolveDispatchActor(deps, c);
      const preview =
        conversationId.length <= ATTENTION_REQUEST_ID_MAX_CHARS
          ? await orchestrationService.previewConversationDeletion(
              conversationId,
              {
                userId,
                asOperator: deps.actsAsOperator?.(c.req.raw) === true,
                tenantExecutionContext: tenantExecutionContextForRequest(
                  c.req.raw,
                ),
              },
            )
          : undefined;
      if (!preview)
        return c.json({ success: false, error: 'Chat not found' }, 404);
      const olderDataCopies =
        !preview.refusal && (await deps.olderDataCopies?.(c.req.raw));
      const data: ConversationDeletionPreview = {
        ...preview,
        ...(olderDataCopies ? { olderDataCopies } : {}),
        ...(preview.refusal
          ? {}
          : await deps.memoriesFromConversation?.(c, preview.conversationId)),
        waitingMessages: preview.refusal
          ? 0
          : (deps.threadInbox
              ?.list(preview.conversationId, userId)
              .filter(
                ({ kind, state }) => kind === 'follow-up' && state === 'queued',
              ).length ?? 0),
      };
      return c.json({ success: true, data });
    } catch (error) {
      if (!(error instanceof ConversationDeletedError)) throw error;
      return c.json(
        { success: false, error: error.message, code: error.code },
        410,
      );
    }
  });
  /** A phone the owner is still asked about changes only its own messages. */
  const heldToItsOwnMessages = (
    c: Context,
    inbox: { heldToItsOwn?: ThreadInboxDelivery['heldToItsOwn'] },
    conversationId: string,
    keys: readonly string[],
  ) =>
    inbox.heldToItsOwn?.(
      conversationId,
      keys,
      resolveClientOriginForRequest(c.req.raw),
    )
      ? c.json(
          {
            success: false,
            code: 'device_waiting',
            error:
              'You can change this once the Station owner has confirmed this phone.',
          },
          403,
        )
      : undefined;

  app.get('/conversations/:conversationId/inbox', async (c) => {
    const conversationId = param(c, 'conversationId');
    if (!deps.threadInbox)
      return c.json(
        { success: false, error: 'This Station keeps no conversation inbox.' },
        404,
      );
    if (
      conversationId.length > 512 ||
      !(await orchestrationService.hasReadableSession(
        conversationId,
        readAuthorityFor(c),
      ))
    )
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    const entries = deps.threadInbox.list(
      conversationId,
      resolveDispatchActor(deps, c).userId,
    );
    return c.json({
      success: true,
      data: {
        currentHead: deps.threadInbox.currentHead(conversationId),
        steerHead: deps.threadInbox.currentSteerHead?.(conversationId),
        queueSteerTarget: entries.some(
          (entry) =>
            entry.kind === 'follow-up' &&
            entry.state === 'queued' &&
            entry.ownedByCaller === true &&
            !entry.attachments?.length,
        )
          ? deps.threadInbox.currentSteerTarget?.(conversationId)
          : undefined,
        queueControls: Boolean(
          deps.threadInbox.editQueued &&
            deps.threadInbox.moveQueued &&
            deps.threadInbox.promoteQueued,
        ),
        entries,
      },
    });
  });

  app.post(
    '/conversations/:conversationId/inbox',
    validate(conversationInboxBodySchema),
    async (c) => {
      const conversationId = param(c, 'conversationId');
      const inbox = deps.threadInbox;
      if (!inbox)
        return c.json({ success: false, error: 'Inbox unavailable.' }, 404);
      const body = getBody(c);
      // Before the read check: the owner may not be able to read that part.
      const notTheirs =
        conversationId.length > 512 ||
        body.kind === 'edit' ||
        body.kind === 'move'
          ? undefined
          : somebodyElsesPart(c, conversationId);
      if (notTheirs) return notTheirs;
      if (
        conversationId.length > 512 ||
        !(await orchestrationService.hasReadableSession(
          conversationId,
          readAuthorityFor(c),
        ))
      )
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      const actor = resolveDispatchActor(deps, c);
      if (!(await delegationConversationIsLocal(c, conversationId)))
        return c.json(
          { success: false, error: 'Receiver-local conversation required' },
          403,
        );
      const touched =
        body.kind === 'edit'
          ? [body.key]
          : body.kind === 'move'
            ? [body.key, body.neighbor]
            : body.kind === 'promote'
              ? [body.source]
              : [];
      const held = heldToItsOwnMessages(c, inbox, conversationId, touched);
      if (held) return held;
      if (body.kind === 'edit') {
        if (!inbox.editQueued)
          return c.json(
            { success: false, error: 'Queue editing unavailable.' },
            404,
          );
        if (
          !inbox.editQueued(
            conversationId,
            body.key,
            body.previous,
            body.message,
            actor.userId,
            // RD-1: the editor is recorded on the entry, with its standing.
            resolveClientOriginForRequest(c.req.raw),
            personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c)),
          )
        )
          return c.json({ success: false, error: 'The queue changed.' }, 409);
        return c.json({ success: true });
      }
      if (body.kind === 'choose-model') {
        if (!inbox.chooseQueuedModel)
          return c.json(
            { success: false, error: 'Choosing a model is unavailable.' },
            404,
          );
        const { key, held, model, all } = body;
        if (
          !inbox.chooseQueuedModel(
            { conversationId, key, held, model, ...(all ? { all } : {}) },
            actor.userId,
          )
        )
          return c.json({ success: false, error: 'The queue changed.' }, 409);
        return c.json({ success: true });
      }
      if (body.kind === 'move') {
        if (!inbox.moveQueued)
          return c.json(
            { success: false, error: 'Queue ordering unavailable.' },
            404,
          );
        if (
          !inbox.moveQueued(
            conversationId,
            body.key,
            body.neighbor,
            body.direction,
            actor.userId,
          )
        )
          return c.json({ success: false, error: 'The queue changed.' }, 409);
        return c.json({ success: true });
      }
      const input = {
        conversationId,
        clientTurnId: body.key,
        expectedHead:
          body.kind === 'promote' || body.kind === 'resend'
            ? undefined
            : body.expectedHead,
        payload: {
          message: body.message,
          actor: {
            userId: actor.userId,
            ...(actor.principal ? { principal: actor.principal } : {}),
            ...(actor.ownerAttribution
              ? { ownerAttribution: actor.ownerAttribution }
              : {}),
          },
          clientOrigin: resolveClientOriginForRequest(c.req.raw),
          // #4827: the composer's queued follow-up or steer, typed by a
          // person; decided from the verified caller only.
          ...(personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c))
            ? { authoredBy: 'person' as const }
            : {}),
        },
      };
      if (body.kind === 'resend') {
        const result = inbox.resendRefused?.(input, body.previous);
        if (result?.kind === 'missing-file')
          return c.json(
            {
              success: false,
              code: 'attachment_unavailable',
              error: `“${result.name}” is missing. Nothing was sent.`,
            },
            409,
          );
        if (result?.kind === 'capacity')
          return c.json(
            {
              success: false,
              code: 'conversation_inbox_full',
              error: 'The queue is full. Try again after a message goes out.',
            },
            409,
          );
        if (result?.kind !== 'accepted' && result?.kind !== 'existing')
          return c.json(
            {
              success: false,
              error: 'The message changed or is no longer yours to send.',
            },
            409,
          );
        return c.json({
          success: true,
          data: { clientTurnId: result.entry.key },
        });
      }
      let result: Awaited<ReturnType<ThreadInboxDelivery['promoteQueued']>>;
      try {
        if (body.kind === 'promote') {
          if (!inbox.promoteQueued)
            return c.json(
              { success: false, error: 'Queue steering unavailable.' },
              404,
            );
          result = await inbox.promoteQueued(
            { ...input, expectedTurn: body.expectedTurn },
            body.source,
          );
        } else {
          result =
            body.kind === 'steer'
              ? inbox.submitSteer({ ...input, expectedHead: body.expectedHead })
              : body.kind === 'follow-up'
                ? inbox.submit(input)
                : inbox.submitDisplay(input);
        }
      } catch (error) {
        if (!isSteerConflictCode(errorCode(error))) throw error;
        return c.json(
          {
            success: false,
            code: CLIENT_TURN_INPUT_CONFLICT_CODE,
            error: 'This key already names different steer input.',
          },
          409,
        );
      }
      if (result.outcome === 'steering-unavailable')
        return c.json(
          {
            success: false,
            code: 'inbox_steering_unavailable',
            error:
              'The running turn cannot accept a steer. The message is still queued.',
          },
          409,
        );
      if (result.outcome === 'stale-head')
        return c.json(
          {
            success: false,
            code: 'inbox_stale_head',
            error: 'The conversation changed before this entry was accepted.',
            currentHead: result.currentHead,
          },
          409,
        );
      if (result.outcome === 'not-permitted')
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      if (result.outcome === 'conflict')
        return c.json({ success: false, code: INBOX_KEY_CONFLICT_CODE }, 409);
      if (result.outcome === 'capacity')
        return c.json({ success: false, code: 'conversation_inbox_full' }, 409);
      reopenForPersonMessage(
        c,
        conversationId,
        actor.ownerAttribution !== undefined,
      );
      return c.json({ success: true, data: result.entry }, 202);
    },
  );

  /**
   * A person's Continue after the conversation's engine was killed for
   * memory: the same Station-authored turn, under the same key derived from
   * the dead turn, as Station's automatic continuation. Whichever arrives
   * second is the same entry (same sender) or a 409 (another sender), never a
   * second continuation. An older Station answers 404; the client then sends
   * an ordinary message.
   */
  app.post('/conversations/:conversationId/memory-continuation', async (c) => {
    const conversationId = param(c, 'conversationId');
    if (!deps.memoryContinuation)
      return c.json(
        { success: false, error: 'This Station has no memory continuation.' },
        404,
      );
    if (
      conversationId.length > 512 ||
      !(await orchestrationService.hasReadableSession(
        conversationId,
        readAuthorityFor(c),
      )) ||
      // Continuing changes the chat: reading it is not enough.
      !mayChangeConversation(c, conversationId)
    )
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    // #5869: as on `/chat/:id/continue`.
    if (await heldAfterOwnRead(c, [conversationId]))
      return automationChatHeldReadRefusal(c);
    if (heldCallerSendsOutside(c, false, [conversationId]))
      return automationChatHeldSendRefusal(c);
    const actor = resolveDispatchActor(deps, c);
    const outcome = deps.memoryContinuation.continueOnRequest({
      conversationId,
      actor: {
        userId: actor.userId,
        ...(actor.principal ? { principal: actor.principal } : {}),
        ...(actor.ownerAttribution
          ? { ownerAttribution: actor.ownerAttribution }
          : {}),
      },
    });
    if (outcome.kind === 'queued')
      return c.json(
        { success: true, data: { clientTurnId: outcome.clientTurnId } },
        202,
      );
    if (
      (outcome.kind === 'skipped' && outcome.reason === 'already-claimed') ||
      (outcome.kind === 'failed' && outcome.reason === 'conflict')
    )
      return c.json(
        {
          success: false,
          code: 'memory_continuation_already_started',
          error: 'This conversation is already being continued.',
        },
        409,
      );
    if (outcome.kind === 'skipped' && outcome.reason === 'withdrawn')
      return c.json(
        {
          success: false,
          code: 'memory_continuation_retries_exhausted',
          error:
            "This turn's continuation was cancelled or refused too many times. Send a message to continue the conversation.",
        },
        409,
      );
    if (outcome.kind === 'skipped')
      return c.json(
        {
          success: false,
          code: 'memory_continuation_not_applicable',
          error:
            "The conversation's latest turn did not end because its engine ran out of memory.",
        },
        409,
      );
    if (outcome.reason === 'not-permitted')
      return c.json(
        {
          success: false,
          code: 'memory_continuation_not_permitted',
          error: 'You cannot continue this conversation.',
        },
        403,
      );
    return c.json(
      { success: false, error: 'Station could not continue the conversation.' },
      503,
    );
  });

  /**
   * #3568: withdraw a held follow-up (its sender only), or dismiss one that
   * is unconfirmed or refused (anyone who may send to the conversation, so
   * one person's possibly-sent message cannot hold everyone's). Anyone else,
   * like a key the inbox does not hold, gets 404. One being sent right now
   * cannot be withdrawn.
   */
  app.delete(
    '/conversations/:conversationId/inbox/:clientTurnId',
    async (c) => {
      const conversationId = param(c, 'conversationId');
      const clientTurnId = param(c, 'clientTurnId');
      const notFound = () =>
        c.json({ success: false, error: 'Queued message not found' }, 404);
      if (
        !deps.threadInbox ||
        conversationId.length > 512 ||
        clientTurnId.length > 200 ||
        !(await orchestrationService.hasReadableSession(
          conversationId,
          readAuthorityFor(c),
        ))
      )
        return notFound();
      const held = heldToItsOwnMessages(c, deps.threadInbox, conversationId, [
        clientTurnId,
      ]);
      if (held) return held;
      const result = deps.threadInbox.cancel(
        conversationId,
        clientTurnId,
        resolveDispatchActor(deps, c).userId,
      );
      if (result.kind === 'missing' || result.kind === 'forbidden')
        return notFound();
      if (result.kind === 'in-flight')
        return c.json(
          {
            success: false,
            error:
              'Station is sending this message now; it cannot be withdrawn.',
            code: 'inbox_entry_sending',
          },
          409,
        );
      if (result.kind === 'placed')
        return c.json(
          {
            success: false,
            error: 'This message was already sent.',
            code: 'inbox_entry_sent',
          },
          409,
        );
      const entry = deps.threadInbox.entry(conversationId, clientTurnId);
      return entry ? c.json({ success: true, data: { entry } }) : notFound();
    },
  );

  app.delete(
    '/conversations/:conversationId/handoffs/:idempotencyKey',
    async (c) => {
      const conversationId = param(c, 'conversationId');
      const idempotencyKey = param(c, 'idempotencyKey');
      if (conversationId.length > 512 || idempotencyKey.length > 200)
        return c.json(
          { success: false, error: 'Invalid conversation or handoff key.' },
          400,
        );
      if (requestMayBeAnAgent(c.req.raw))
        return c.json(
          {
            success: false,
            error: 'Only the conversation owner can withdraw this request.',
          },
          403,
        );
      const { userId } = resolveDispatchActor(deps, c);
      const outcome =
        await orchestrationService.withdrawUnreservedConversationHandoff(
          conversationId,
          idempotencyKey,
          userId,
          readAuthorityFor(c),
        );
      if (outcome === 'unavailable')
        return c.json(
          { success: false, error: 'Conversation handoff not found' },
          404,
        );
      if (outcome === 'reserved')
        return c.json(
          {
            success: false,
            error: 'Station has already reserved this Agent change.',
          },
          409,
        );
      return c.json({ success: true, data: { outcome } });
    },
  );

  app.get(
    '/conversations/:conversationId/handoffs/:idempotencyKey',
    async (c) => {
      const data = await orchestrationService.readConversationHandoffStatus(
        param(c, 'conversationId'),
        param(c, 'idempotencyKey'),
        readAuthorityFor(c),
      );
      if (!data) {
        return c.json(
          { success: false, error: 'Conversation handoff not found' },
          404,
        );
      }
      return c.json({ success: true, data });
    },
  );

  app.post(
    '/conversations/:conversationId/context-boundary',
    validateFiles(conversationContextBoundarySchema),
    async (c) => {
      if (!deps.reserveConversationContextBoundary)
        return c.json(
          {
            success: false,
            error: 'Conversation context boundary is unavailable',
          },
          503,
        );
      const notTheirs = somebodyElsesPart(c, param(c, 'conversationId'));
      if (notTheirs) return notTheirs;
      if (!mayChangeConversation(c, param(c, 'conversationId')))
        return c.json(
          { success: false, error: 'Conversation context boundary not found' },
          404,
        );
      try {
        const { principal } = resolveActorPrincipal(deps, c);
        const data = await deps.reserveConversationContextBoundary({
          ...getBody(c),
          conversationId: param(c, 'conversationId'),
          actorId: principal!.id,
          clientOrigin: resolveClientOriginForRequest(c.req.raw),
        });
        return c.json({ success: true, data });
      } catch (error) {
        if (error instanceof ConversationContextBoundaryNotFoundError) {
          return c.json(
            {
              success: false,
              error: 'Conversation context boundary not found',
            },
            404,
          );
        }
        const code = errorCode(error);
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            ...(code === CONTINUATION_UNCONFIRMED_CODE ||
            code === CONTINUATION_UNSTARTED_CODE
              ? { code }
              : {}),
          },
          409,
        );
      }
    },
  );

  app.get(
    '/conversations/:conversationId/context-boundary/:idempotencyKey',
    async (c) => {
      const data = await deps.readConversationContextBoundary?.(
        param(c, 'conversationId'),
        param(c, 'idempotencyKey'),
        readAuthorityFor(c),
      );
      return data
        ? c.json({ success: true, data })
        : c.json(
            {
              success: false,
              error: 'Conversation context boundary not found',
            },
            404,
          );
    },
  );

  app.delete(
    '/conversations/:conversationId/context-boundary/:idempotencyKey',
    async (c) => {
      if (!mayChangeConversation(c, param(c, 'conversationId')))
        return c.json(
          {
            success: false,
            error: 'Conversation context boundary cannot be cancelled',
          },
          409,
        );
      const data = await deps.cancelConversationContextBoundary?.(
        param(c, 'conversationId'),
        param(c, 'idempotencyKey'),
        readAuthorityFor(c),
      );
      return data
        ? c.json({ success: true, data })
        : c.json(
            {
              success: false,
              error: 'Conversation context boundary cannot be cancelled',
            },
            409,
          );
    },
  );

  app.post(
    '/chat/:conversationId/continue',
    validateFiles(continueForegroundMessageSchema),
    async (c) => {
      if (!deps.continueForegroundMessage) {
        return c.json(
          {
            success: false,
            error: 'Foreground Agent continuation is unavailable',
          },
          503,
        );
      }
      try {
        const {
          clientObservation: rawObservation,
          environment,
          attachments,
          ...body
        } = getBody(c) as z.infer<typeof continueForegroundMessageSchema>;
        const conversationId = param(c, 'conversationId');
        if (!body.clientTurnId)
          return c.json(
            {
              success: false,
              code: 'client_turn_key_required',
              error: 'A client turn key is required.',
            },
            400,
          );
        if (!namesAnotherStation(environment)) {
          const refused = somebodyElsesPart(c, conversationId);
          if (refused) return refused;
        }
        // As on `/chat`: reading the chat is not enough to continue it.
        if (
          (await orchestrationService.hasReadableSession(
            conversationId,
            readAuthorityFor(c),
          )) &&
          !mayChangeConversation(c, conversationId)
        )
          throw new Error('The requested conversation is unavailable.');
        if (
          deps.resolveInboundDeviceKind?.(c) === 'delegation' &&
          // Unnamed means here, as it does for every other caller.
          ((environment !== undefined && environment.kind !== 'current') ||
            !(await delegationConversationIsLocal(c, conversationId)))
        ) {
          if (namesAnotherStation(environment))
            deps.noteStationRefusal?.(c, 'for a third Station');
          return c.json(
            { success: false, error: 'Receiver-local conversation required' },
            403,
          );
        }
        // #2377 slice C3b: an agent continues without an approval posture.
        const postureRefused = refuseCarriedPosture(c, [
          {
            path: 'setApprovalMode',
            value: body.setApprovalMode,
            kind: 'pick',
          },
          {
            path: 'personalApprovalDefault',
            value: (body as { personalApprovalDefault?: unknown })
              .personalApprovalDefault,
            kind: 'pick',
          },
          {
            path: 'model.options',
            value: body.model?.options,
            kind: 'options',
          },
        ]);
        if (postureRefused) return postureRefused;
        // #4518: as on `/chat`, a pick above the managed ceiling is refused.
        const ceilingRefused = refuseAboveManagedCeiling(c, [
          body.setApprovalMode,
        ]);
        if (ceilingRefused) return ceilingRefused;
        const fullAccessRefused =
          refuseUngrantedFullAccess(c, [body.setApprovalMode]) ??
          refuseUngrantedCarriedFullAccess(c, body.model?.options);
        if (fullAccessRefused) return fullAccessRefused;
        // #2377 slice C2a: a follow-up stays in the caller's scope.
        const scopeRefused = refuseOutOfScopeDispatch(
          c,
          deps.stationControlDispatchScope,
          () => ({
            kind: 'conversation',
            conversationId,
            remote: namesAnotherStation(environment),
          }),
        );
        if (scopeRefused) return scopeRefused;
        // #5869: as on `/chat`, another chat's Agent continues no held chat,
        // and a held chat's Agent continues no chat outside its own.
        if (await heldAfterOwnRead(c, [conversationId]))
          return automationChatHeldReadRefusal(c);
        if (
          heldCallerSendsOutside(c, namesAnotherStation(environment), [
            conversationId,
          ])
        )
          return automationChatHeldSendRefusal(c);
        const { principal, userId, ownerAttribution, fullAccessGrant } =
          resolveDispatchActor(deps, c);
        const clientObservation = namesAnotherStation(environment)
          ? undefined
          : readClientObservation(c, rawObservation, conversationId);
        const keyHeld = await inboxKeyHeldRefusal(
          c,
          conversationId,
          body.clientTurnId,
          userId,
        );
        if (keyHeld) return keyHeld;
        const keyRefused = await inboxKeyDeliveryRefusal(
          c,
          conversationId,
          body.clientTurnId,
          userId,
        );
        if (keyRefused) return keyRefused;
        const data = await deps.continueForegroundMessage({
          ...body,
          ...(attachments
            ? { attachments: attachments as ChatAttachmentInput[] }
            : {}),
          ...(clientObservation ? { clientObservation } : {}),
          ...(environment
            ? {
                environment:
                  environment.kind === 'saved'
                    ? {
                        kind: 'saved' as const,
                        id: environmentId(environment.id),
                      }
                    : { kind: 'current' as const },
              }
            : {}),
          conversationId,
          userId,
          // archive#4075 stage 2 review round 1 (F1, HIGH): this is the
          // PRIMARY send path after session start (the composer's own
          // mutation) — dropped here originally, meaning most ordinary
          // turns got no attribution. Threaded exactly like /chat above,
          // through continueForegroundMessage/continueExecutionTargetMessage's
          // existing `input.principal` seam (`...input` spread already
          // forwards it — station-control-delegation.ts's
          // `continueExecutionTargetMessage`).
          principal,
          // A continuation may start a new child session of the conversation.
          ownerAttribution,
          fullAccessGrant,
          clientOrigin: resolveClientOriginForRequest(c.req.raw),
          // Only the join wait a same-key retry may spend; never the send.
          joinWaitSignal: c.req.raw.signal,
        });
        if (!isCreateRequestHandle(data)) {
          return c.json(
            {
              ...providerFailure('indeterminate', 'indeterminate'),
              success: false,
              error:
                'Foreground Agent continuation may have started but did not return a provider turn id',
              code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
              outcome: 'indeterminate',
            },
            409,
          );
        }
        return c.json({ success: true, data });
      } catch (error) {
        const ceilingFailure = managedApprovalCeilingFailure(c, error);
        if (ceilingFailure) return ceilingFailure;
        if (error instanceof ConversationTurnQueuedError)
          return queuedFollowUpResponse(
            c,
            { outcome: 'queued', entry: error.entry },
            error.entry,
          );
        const fullAccessRefused = fullAccessRefusalFor(c, error);
        if (fullAccessRefused) return fullAccessRefused;
        if (error instanceof ForegroundMessageIndeterminateError) {
          return c.json(
            {
              ...providerFailure('indeterminate', 'indeterminate'),
              success: false,
              error: FOREGROUND_CONTINUATION_INDETERMINATE_ERROR,
              code: error.code,
              outcome: error.outcome,
              receipt: error.detail.receipt,
              receiptStatus: error.detail.receiptStatus,
              session: error.detail.session,
            },
            409,
          );
        }
        if (error instanceof ForegroundMessageTurnIdentityUnavailableError) {
          return c.json(
            {
              ...providerFailure('indeterminate', 'indeterminate'),
              success: false,
              error: FOREGROUND_CONTINUATION_INDETERMINATE_ERROR,
              code: error.code,
              outcome: error.outcome,
            },
            409,
          );
        }
        if (isForegroundIndeterminateShape(error)) {
          return c.json(
            {
              ...providerFailure('indeterminate', 'indeterminate'),
              success: false,
              error: FOREGROUND_CONTINUATION_INDETERMINATE_ERROR,
              code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
              outcome: 'indeterminate',
            },
            409,
          );
        }
        return c.json(
          {
            success: false,
            error:
              errorCode(error) === MODEL_PROVIDER_AMBIGUOUS_CODE
                ? MODEL_PROVIDER_AMBIGUOUS_SUMMARY
                : errorMessage(error),
            ...(errorCode(error) ? { code: errorCode(error) } : {}),
            ...(error instanceof UnavailableAgentProviderAmbiguousError
              ? providerFailure('model_unavailable', 'refused')
              : {}),
            ...(error instanceof OrchestrationCommandDispatchError &&
            error.kind !== undefined
              ? {
                  kind: error.kind,
                  retryable: error.retryable,
                  failurePhase: error.failurePhase,
                }
              : {}),
          },
          // #4520: the managed policy does not allow the engine.
          errorCode(error) === MANAGED_POLICY_ENGINE_REFUSED_CODE
            ? 403
            : // Another attempt still holds the key: a conflict to retry, as
              // the inbox's own in-flight refusal answers it.
              errorCode(error) === CLIENT_TURN_IN_FLIGHT_CODE ||
                errorCode(error) === 'client_turn_input_conflict' ||
                errorCode(error) === 'inbox_key_held'
              ? 409
              : 400,
        );
      }
    },
  );

  async function dispatchAuthorizedDelegation(
    c: Context,
    sent: z.infer<typeof delegateTaskSchema>,
    sessionGroupAdmission?: CliSessionGroupDispatchAdmission,
  ): Promise<Response> {
    if (!deps.delegateTask) {
      return c.json(
        { success: false, error: 'Task delegation is unavailable' },
        503,
      );
    }
    const passedOn = refusePassingOn(
      c,
      sent.target.environment?.kind === 'current',
    );
    if (passedOn) return passedOn;
    const roomRefused = refuseTaskRoom(c, sent.taskRoomRequest);
    if (roomRefused) return roomRefused;
    try {
      // A station-control caller's new task with no workspace starts in its
      // own Project (owner decision 2026-10-13): decided before every check
      // below, so each one reads the target that is dispatched.
      const body = {
        ...sent,
        target: withDefaultSetOwnDirectory(
          c,
          deps.stationControlDispatchScope,
          withCallerProjectWorkspace(
            c,
            deps.stationControlDispatchScope,
            sent.target,
            true,
          ),
        ),
      };
      // #6067: what a chat's default tools may start without the person.
      // Access (the scope rule below, and the owner's Project permissions)
      // decides what is possible; this decides what is refused outright and
      // what the person is asked first. The question is put only after every
      // other refusal below, so the person is asked about a call that would
      // otherwise run.
      const targetFacts = newSessionFacts(body.target);
      const defaultSetRequest: DefaultSetStartRequest = {
        toolName: 'delegate_task',
        agent: (body.target as { agent?: unknown }).agent,
        facts: targetFacts,
        directoryWorkspace: body.target.workspace?.kind === 'directory',
        remoteKey: JSON.stringify([
          body.target.environment ?? null,
          body.target.workspace?.kind ?? null,
        ]),
        // One approval is for this task's text and no other.
        prompt: body.prompt,
      };
      const defaultSetStart = await decideDefaultSetStart(
        c,
        deps.stationControlDispatchScope,
        defaultSetRequest,
        deps.delegationTargets,
      );
      if (defaultSetStart && 'refused' in defaultSetStart)
        return defaultSetStart.refused;
      const defaultSetRefused = refuseDefaultSetNewTaskTarget(c, body.target);
      if (defaultSetRefused) return defaultSetRefused;
      // #2377 slice C3b: an agent delegates without an approval posture.
      const postureRefused = refuseCarriedPosture(c, [
        {
          path: 'target.model.options',
          value: (body as { target?: { model?: { options?: unknown } } }).target
            ?.model?.options,
          kind: 'options',
        },
      ]);
      if (postureRefused) return postureRefused;
      const fullAccessRefused = refuseUngrantedCarriedFullAccess(
        c,
        (body as { target?: { model?: { options?: unknown } } }).target?.model
          ?.options,
      );
      if (fullAccessRefused) return fullAccessRefused;
      const directoryRefused = refuseUngrantedDirectoryWorkspace(
        c,
        body.target,
      );
      if (directoryRefused) return directoryRefused;
      // #2377 slice C2a: a new task starts in the Project the body names.
      const scoped = scopeDispatch(
        c,
        deps.stationControlDispatchScope,
        (ownerId) =>
          ownerId
            ? { kind: 'new', ownerId, ...newSessionFacts(body.target) }
            : undefined,
      );
      if ('refused' in scoped) return scoped.refused;
      // #6067: the Agent a chat's default tools name must be available where
      // the task runs, the rule a fork or a move already follows. Every
      // other caller delegates as it did before.
      const agentUnavailable = await refuseUnavailableTargetAgent(
        c,
        deps.stationControlDispatchScope,
        (body.target as { agent?: unknown }).agent,
        targetFacts,
        deps.delegationTargets,
      );
      if (agentUnavailable) return agentUnavailable;
      // #5869: a held chat's Agent delegates on this Station only; the new
      // chat is its delegate and is held with it.
      if (
        heldCallerSendsOutside(
          c,
          namesAnotherStation(body.target.environment),
          [
            'sessionId' in body && typeof body.sessionId === 'string'
              ? body.sessionId
              : undefined,
          ],
        )
      )
        return automationChatHeldSendRefusal(c);
      // #6067: the person's go-ahead, asked on the calling chat. Nothing
      // above this line started anything, and nothing below runs without it.
      const unconfirmed = await confirmDefaultSetStart(
        c,
        defaultSetStart,
        deps.delegationTargets,
      );
      if (unconfirmed) return unconfirmed;
      // Second review, finding 4: the wait above can be long. What was
      // decided before it is decided again, and any change refuses. The
      // same rules run once more where the engine is spawned (below).
      const changedWhileAsked = await recheckDefaultSetStart(
        c,
        deps.stationControlDispatchScope,
        defaultSetRequest,
        deps.delegationTargets,
        defaultSetStart,
      );
      if (changedWhileAsked) return changedWhileAsked;
      const defaultSetSpawn = withDefaultSetSpawnRecheck(
        c,
        deps.stationControlDispatchScope,
        defaultSetRequest,
        deps.delegationTargets,
        defaultSetStart,
        scoped.spawn,
      );
      const { principal, userId, ownerAttribution, fullAccessGrant } =
        resolveDispatchActor(deps, c);
      const references = body.attachmentRefs;
      if (
        references?.length &&
        (!principal ||
          !deps.hydrateStagedAttachments ||
          !deps.acceptStagedAttachments ||
          !deps.releaseStagedAttachments ||
          body.target.environment?.kind !== 'current' ||
          body.target.workspace?.kind === 'project-portable' ||
          body.target.workspace?.kind === 'project-portable-prepared' ||
          body.attemptId ||
          body.taskRoomRequest)
      )
        throw new DelegationFileRefusal('delegation_files_unsupported');
      if (references?.length) assertDelegationFileSizes(references);
      const stagedFiles: DelegationStagedFiles | undefined = references?.length
        ? {
            resolve: (binding) =>
              deps.hydrateStagedAttachments!(principal!, references, binding),
            accept: (binding) =>
              deps.acceptStagedAttachments!(principal!, references, binding),
            release: (binding) =>
              deps.releaseStagedAttachments!(principal!, references, binding),
          }
        : undefined;
      const clientOrigin = resolveClientOriginForRequest(c.req.raw);
      // #484 controller/receiver split: this route NEVER mints the
      // receiver admission itself — minting here, before `delegateTask`
      // resolves/forwards the environment, forced every controlling
      // sender to hold a local offer for a saved receiver's intent. The
      // admission is minted inside `delegateTask` ONLY when this Station
      // is the actual local executor. Capture the trusted mint factory
      // (bound to the CURRENT request credential) and the verified caller
      // facts BEFORE any await; the factory is server-only (a function
      // cannot cross public JSON) and is never invoked on a forwarding
      // sender. No environment is resolved here, so nothing races the
      // single resolution inside `delegateTask`.
      const authorizeReceiverExecution = deps.authorizeReceiverExecution
        ? (workspace: { portableProjectId: string; resourceId: string }) =>
            deps.authorizeReceiverExecution!(
              workspace,
              () => deps.isRequestPrincipalCurrent?.(c.req.raw) ?? false,
            )
        : undefined;
      const portableIntent =
        body.target.workspace?.kind === 'project-portable' ||
        body.target.workspace?.kind === 'project-portable-prepared';
      // #485 receiver request-claim slice: validate the opt-in correlation
      // at the route seam. The attempt id is admitted ONLY on a portable
      // intent (any other topology is an explicit refusal, never a silent
      // strip); the verified delegation caller grant is composed from the
      // middleware-owned principal — an operator or personal-device caller
      // forwards the id but can never claim, and on the receiver-local path
      // that composition is REQUIRED.
      if (body.attemptId !== undefined && !portableIntent) {
        return c.json(
          {
            success: false,
            error:
              RECEIVER_EXECUTION_REFUSAL_COPY.delegation_attempt_unsupported,
            code: 'delegation_attempt_unsupported',
          },
          403,
        );
      }
      const delegationAttemptCaller = body.attemptId
        ? deps.resolveInboundDelegationDevice?.(c)
        : undefined;
      // #2601: the body's context is a claim; this is what gets stamped.
      const {
        delegation: claimedDelegation,
        delegationAttestation,
        ...request
      } = body;
      const resolvedDelegation = await deps.resolveRequestDelegation?.(
        c.req.raw,
        {
          tool: 'delegate_task',
          ...(claimedDelegation
            ? { delegation: claimedDelegation as AgentDelegationContext }
            : {}),
          ...(delegationAttestation
            ? { attestation: delegationAttestation }
            : {}),
        },
      );
      const delegation = resolvedDelegation?.context;
      assertInheritedDelegationToolPolicy(delegation);
      if (
        resolvedDelegation?.provenance === 'caller-derived' &&
        delegation &&
        delegation.depth > 1
      ) {
        const authority = stationControlRequestAuthority(c.req.raw);
        const projectSlug =
          authority?.kind === 'caller'
            ? deps.stationControlDispatchScope?.ownProjectSlug(authority.caller)
            : undefined;
        const workspace = body.target.workspace;
        if (
          body.target.environment?.kind !== 'current' ||
          authority?.kind !== 'caller' ||
          ((authority.caller.localProjectId || authority.caller.projectSlug) &&
            projectSlug === undefined) ||
          ('sessionId' in body && body.sessionId) ||
          (body.parentTaskId &&
            body.parentTaskId !== delegation.parentConversationId) ||
          body.taskRoomRequest ||
          (workspace !== undefined &&
            (workspace.kind !== 'project' ||
              workspace.projectSlug !== projectSlug ||
              workspace.cwd !== undefined))
        ) {
          return c.json(
            {
              success: false,
              code: 'delegation_nested_out_of_scope',
              error:
                'A delegated Agent can start a new child only in its current Project on this Station.',
            },
            403,
          );
        }
      }
      const authority = stationControlRequestAuthority(c.req.raw);
      const caller =
        authority?.kind === 'caller' ? authority.caller : undefined;
      let delegatedAppearance: DelegateTaskRequest['delegatedAppearance'];
      if (body.appearanceProposal) {
        if (
          !caller?.principal?.elevationEligible ||
          caller.assurance === 'bearer-exposed' ||
          caller.principal.id !== userId ||
          !connectedAccountOwnerIdForTurnAccount(caller.principal.id) ||
          tenantExecutionContextForRequest(c.req.raw) ||
          resolvedDelegation?.provenance !== 'caller-derived' ||
          delegation?.depth !== 1 ||
          delegation.parentSessionId !== caller.sessionId ||
          body.target.environment?.kind !== 'current' ||
          body.target.workspace?.kind === 'project-portable' ||
          body.target.workspace?.kind === 'project-portable-prepared' ||
          ('sessionId' in body && body.sessionId) ||
          body.taskRoomRequest
        ) {
          return c.json(
            {
              success: false,
              code: 'delegation_appearance_scope_required',
              error:
                'An appearance proposal needs a new task on this Station, started by a chat acting for the person.',
            },
            403,
          );
        }
        delegatedAppearance = {
          ownerId: caller.principal.id,
          parentSessionId: caller.sessionId,
        };
      }
      const grantParent =
        caller?.principal?.elevationEligible &&
        caller.assurance === 'bound' &&
        caller.defaultSet !== true &&
        caller.principal.id === userId &&
        connectedAccountOwnerIdForTurnAccount(caller.principal.id) &&
        !tenantExecutionContextForRequest(c.req.raw) &&
        resolvedDelegation?.provenance === 'caller-derived' &&
        delegation?.depth === 1 &&
        delegation.parentSessionId === caller.sessionId &&
        delegation.parentConversationId &&
        body.target.environment?.kind === 'current' &&
        body.target.workspace?.kind === 'project' &&
        !body.taskRoomRequest &&
        !('sessionId' in body && body.sessionId)
          ? {
              sessionId: caller.sessionId,
              conversationId: delegation.parentConversationId,
              projectSlug:
                deps.stationControlDispatchScope?.ownProjectSlug(caller),
              credentialCurrent: () =>
                deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
            }
          : undefined;
      const delegate = deps.delegateTask;
      const roomRequest = body.taskRoomRequest;
      if (roomRequest && body.clientTurnId !== roomRequest.operationId)
        return c.json(
          {
            success: false,
            code: 'client_turn_input_conflict',
            error: 'The request key must match this Task Room operation.',
          },
          409,
        );
      const peerRecovery = deps.peerDelegationRecovery;
      const senderRequest: PeerDispatchRequest | undefined =
        caller &&
        delegation &&
        ownerAttribution === 'verified-bound' &&
        resolvedDelegation?.provenance === 'caller-derived' &&
        delegation.parentConversationId ===
          (caller.conversationId ?? caller.sessionId)
          ? {
              parentConversationId: delegation.parentConversationId,
              actor: {
                userId,
                attribution: ownerAttribution,
                ...(principal ? { principal } : {}),
              },
              clientTurnId: body.clientTurnId,
            }
          : undefined;
      const existingAttempt =
        senderRequest && peerRecovery?.store.read(senderRequest);
      const peerEnvironmentId =
        body.target.environment?.kind === 'saved'
          ? body.target.environment.id
          : undefined;
      const managedPreparation =
        body.target.workspace?.kind === 'project-portable-prepared' &&
        body.attemptId === undefined;
      const canRecoverPeer =
        !!senderRequest &&
        (!managedPreparation ||
          (authority?.kind === 'caller' &&
            authority.boundOperator &&
            stationControlRequestCurrent(c.req.raw))) &&
        !roomRequest &&
        !body.attemptId &&
        portableIntent &&
        peerEnvironmentId !== undefined;
      if (
        existingAttempt &&
        (!canRecoverPeer || peerEnvironmentId !== existingAttempt.environmentId)
      )
        throw new CreateRequestConflictError();
      const shouldRecoverPeer =
        canRecoverPeer &&
        (existingAttempt || deps.peerDelegationRecoveryEnabled?.());
      // A prepared receiver must claim an attempt before checking the source.
      // A verified sender may reserve that id on behalf of its calling Task.
      if (managedPreparation && !shouldRecoverPeer)
        return c.json(
          {
            success: false,
            error:
              RECEIVER_EXECUTION_REFUSAL_COPY.execution_preparation_attempt_required,
            code: 'execution_preparation_attempt_required',
          },
          403,
        );
      let reservedPeer: PeerDispatchAttempt | undefined;
      const peerAttemptRecovery: DelegateTaskRequest['peerAttemptRecovery'] =
        shouldRecoverPeer && senderRequest
          ? {
              ...(existingAttempt ? { existingAttempt } : {}),
              reserve(binding) {
                if (!peerRecovery)
                  throw new Error(
                    'Peer delegation recovery storage is unavailable. Nothing was sent.',
                  );
                const { attempt, created } = peerRecovery.store.reserve(
                  senderRequest,
                  binding,
                );
                if (!created)
                  throw new PeerDelegationAttemptIndeterminateError(
                    attempt.attemptId,
                    attempt.environmentId,
                  );
                reservedPeer = attempt;
                return attempt.attemptId;
              },
              confirm(taskId, turnId, workspaceRevision) {
                if (reservedPeer)
                  peerRecovery?.confirm(
                    reservedPeer,
                    taskId,
                    turnId,
                    workspaceRevision,
                  );
              },
            }
          : undefined;
      let roomAttachments: ChatAttachmentInput[] | undefined;
      let releaseRoomRequestPublication: (() => void) | undefined;
      const armChild = (handle: unknown) =>
        bestEffortDelegationResult(deps.logger, 'arm', () =>
          armDelegationResult(c, deps.delegationResults, resolvedDelegation, {
            handle,
            ...(body.target.environment?.kind === 'saved'
              ? { remoteEnvironmentId: body.target.environment.id }
              : {}),
            actor: { userId, principal, ownerAttribution },
          }),
        );
      const dispatch = async (
        sessionId: string | undefined = sessionGroupAdmission?.sessionId,
        recheck?: () => Promise<void>,
        roomBinding?: TaskRoomInvocationAdmission['roomBinding'],
        contextSnapshot?: TaskRoomContextSnapshot,
        history?: string,
      ) => {
        if (roomRequest) {
          releaseRoomRequestPublication ??=
            deps.taskRoomWork?.holdPublication?.(roomRequest.taskId);
          await deps.taskRoomWork?.beforeInvocation?.(roomRequest.taskId);
          if (contextSnapshot)
            deps.taskRoomWork?.planGiven?.(roomRequest.taskId);
        }
        sessionGroupAdmission?.assertCurrent();
        return delegate({
          ...request,
          ...(sessionGroupAdmission ? { sessionGroupAdmission } : {}),
          ...(!roomRequest &&
          body.target.environment?.kind !== 'saved' &&
          resolvedDelegation?.provenance === 'caller-derived' &&
          deps.delegationResults
            ? {
                onLocalStartPending: armChild,
                onLocalStartRefused: (sessionId: string, reason: string) =>
                  bestEffortDelegationResult(deps.logger, 'arm', () =>
                    deps.delegationResults?.recordStartFailure?.(
                      sessionId,
                      reason,
                    ),
                  ),
              }
            : {}),
          createRequestIntent: body,
          ...(delegatedAppearance ? { delegatedAppearance } : {}),
          ...(grantParent && !sessionId
            ? { delegationGrantParent: grantParent }
            : {}),
          createRequestCallerSessionId: await createRequestCallerSession(
            c.req.raw,
          ),
          ...(stagedFiles ? { stagedFiles } : {}),
          ...(roomAttachments ? { taskRoomAttachments: roomAttachments } : {}),
          ...(contextSnapshot
            ? {
                prompt:
                  formatTaskRoomPrompt(body.prompt, contextSnapshot) +
                  (history ? '\n\n' + history : ''),
                title: body.prompt.trim(),
              }
            : {}),
          ...(delegation ? { delegation } : {}),
          // #3323: how the route came by `delegation`; set only here.
          delegationProvenance: resolvedDelegation?.provenance,
          target: normalizeExecutionTarget(
            withCanonicalCwd(body.target, scoped.canonicalCwd),
          ),
          userId,
          principal,
          ownerAttribution,
          fullAccessGrant,
          // #2873: the scope decision above, run again where the engine
          // spawns. #6067: with the default-tools rules beside it.
          ...(defaultSetSpawn ? { dispatchCwdAdmission: defaultSetSpawn } : {}),
          clientOrigin,
          ...(sessionId ? { sessionId } : {}),
          ...(sessionId && roomRequest
            ? { parentTaskId: roomRequest.taskId }
            : {}),
          ...(recheck && roomBinding
            ? {
                taskRoomInvocationAdmission: {
                  roomBinding,
                  recheck: async () => {
                    try {
                      await recheck();
                    } catch (error) {
                      if (error instanceof TaskRoomWorkAuthorityChangedError)
                        throw new ReceiverExecutionRefusal(
                          'receiver_execution_authority_changed',
                          error.message,
                        );
                      throw error;
                    }
                  },
                },
              }
            : {}),
          ...(peerAttemptRecovery ? { peerAttemptRecovery } : {}),
          ...(body.attemptId ? { delegationAttemptId: body.attemptId } : {}),
          // The tool keys claims by `deviceId`: project the verified grant's
          // id explicitly — passing the `{ id }` grant object through would
          // key every claim under `undefined:` (cross-grant collision) and
          // lookups keyed by the real id would never hit.
          ...(body.attemptId && delegationAttemptCaller
            ? {
                delegationAttemptCaller: {
                  deviceId: delegationAttemptCaller.id,
                },
              }
            : {}),
          ...(deps.delegationAttemptClaimStore
            ? {
                delegationAttemptClaimStore: deps.delegationAttemptClaimStore,
              }
            : {}),
          ...(portableIntent
            ? {
                authorizeReceiverExecution,
                inboundDeviceKind: deps.resolveInboundDeviceKind?.(c),
                isRequestAuthorityCurrent: () =>
                  deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
                  (!managedPreparation ||
                    (stationControlRequestCurrent(c.req.raw) &&
                      (!!existingAttempt ||
                        deps.peerDelegationRecoveryEnabled?.() === true))),
              }
            : {}),
        });
      };
      if (roomRequest) {
        const work = deps.taskRoomWork;
        if (
          !work ||
          !principal ||
          body.target.environment?.kind !== 'current' ||
          body.target.workspace?.kind !== 'project'
        )
          return c.json(
            {
              success: false,
              error:
                'Task room agent requests are unavailable for this target.',
            },
            503,
          );
        const workspace = body.target.workspace;
        const authorize = async () => {
          const scope = await work.authorize(
            roomRequest.taskId,
            c.req.raw,
            principal,
          );
          return scope &&
            scope.projectSlug === workspace.projectSlug &&
            scope.taskCreatedAt === roomRequest.taskCreatedAt
            ? scope
            : undefined;
        };
        class AttachmentsUnavailable extends Error {}
        let movedTask: StartedTask | undefined;
        try {
          const submitted = await work.module.submit(
            roomRequest.taskId,
            userId,
            {
              operationId: roomRequest.operationId,
              ...(body.target.model ? { model: body.target.model } : {}),
              agentId: executionProfileAgentId(
                normalizeExecutionTarget(body.target).agent,
              ),
              ...(typeof body.target.agent !== 'string'
                ? {
                    executionAgentId: body.target.agent.executionAgent,
                    ...(body.target.agent.expectedDefinitionFingerprint
                      ? {
                          expectedDefinitionFingerprint:
                            body.target.agent.expectedDefinitionFingerprint,
                        }
                      : {}),
                  }
                : {}),
              prompt: body.prompt,
              ...(roomRequest.attachments?.length
                ? { attachments: roomRequest.attachments }
                : {}),
              ...(roomRequest.context ? { context: roomRequest.context } : {}),
            },
            authorize,
            async (sessionId, scope, recheck, contextSnapshot, history) => {
              const handle = await dispatch(
                sessionId,
                async () => {
                  await recheck();
                  if (
                    history &&
                    work.readByOthers?.(roomRequest.taskId) !== false
                  )
                    throw new TaskRoomWorkAuthorityChangedError(
                      'Task sharing changed.',
                    );
                },
                {
                  projectId: scope.roomProjectId,
                  taskId: roomRequest.taskId,
                },
                contextSnapshot,
                history,
              );
              if (
                !handle ||
                typeof handle !== 'object' ||
                !('sessionId' in handle) ||
                typeof handle.sessionId !== 'string'
              )
                throw new Error('Agent execution identity was not returned.');
              try {
                movedTask = await work.onStarted?.(
                  {
                    taskId: roomRequest.taskId,
                    taskCreatedAt: scope.taskCreatedAt,
                    agentId: executionProfileAgentId(
                      normalizeExecutionTarget(body.target).agent,
                    ),
                  },
                  c.req.raw,
                );
              } catch (error) {
                // The agent is at work either way; `onRecorded` tries again.
                deps.logger.warn?.('Task status did not follow its agent', {
                  error: errorMessage(error),
                });
              }
              return { sessionId: handle.sessionId };
            },
            () =>
              work.resolveContext?.(roomRequest.taskId, c.req.raw, principal) ??
              Promise.resolve(undefined),
            async () => {
              if (!roomRequest.attachments?.length) return;
              try {
                roomAttachments = await work.resolveAttachments?.({
                  ...roomRequest,
                  request: c.req.raw,
                  attachments: roomRequest.attachments,
                });
                if (!roomAttachments)
                  throw new Error('Attachments unavailable');
              } catch {
                throw new AttachmentsUnavailable();
              }
            },
            async () =>
              work.conversation?.(roomRequest.taskId, c.req.raw, principal),
          );
          let outcome: TaskRoomWorkOutcome;
          if ('busySessionIds' in submitted) {
            const task = await work.busyTask?.(
              submitted.busySessionIds,
              c.req.raw,
              principal,
            );
            outcome = {
              kind: 'refused',
              reason: 'folder-busy',
              ...(task ? { task } : {}),
            };
          } else outcome = submitted;
          if (
            outcome.kind === 'recorded' &&
            outcome.record.state !== 'refused'
          ) {
            try {
              await work.onRecorded?.(
                outcome.record,
                c.req.raw,
                principal,
                movedTask,
              );
            } catch (error) {
              deps.logger.warn?.('Task room request publication failed', {
                error: errorMessage(error),
              });
            }
            const release = releaseRoomRequestPublication;
            releaseRoomRequestPublication = undefined;
            setTimeout(() => {
              release?.();
              void Promise.resolve()
                .then(() => work.continued?.(roomRequest.taskId))
                .catch((error) =>
                  deps.logger.warn?.('Task room reconciliation failed', {
                    error: errorMessage(error),
                  }),
                );
            }, 0);
          }
          return c.json(
            { success: outcome.kind === 'recorded', data: outcome },
            outcome.kind === 'recorded'
              ? 200
              : outcome.reason === 'access'
                ? 403
                : 409,
          );
        } catch (error) {
          if (error instanceof AttachmentsUnavailable)
            return c.json(
              {
                success: false,
                code: 'task_room_attachments_unavailable',
                error:
                  'Task attachments are unavailable. Choose the files again. Nothing was sent.',
              },
              409,
            );
          throw error;
        } finally {
          releaseRoomRequestPublication?.();
        }
      }
      const data = await dispatch();
      if (!reservedPeer) armChild(data);
      return c.json({ success: true, data });
    } catch (error) {
      const ceilingFailure = managedApprovalCeilingFailure(c, error);
      if (ceilingFailure) return ceilingFailure;
      if (
        error instanceof DelegationFileRefusal ||
        error instanceof AttachmentStageError
      )
        return c.json(
          {
            success: false,
            error:
              error instanceof AttachmentStageError
                ? 'Attachment staging refused these delegation files.'
                : errorMessage(error),
            code: error.code,
          },
          error instanceof DelegationFileRefusal &&
            error.code === 'delegation_files_outcome_unknown'
            ? 409
            : 400,
        );
      if (error instanceof CreateRequestCapacityError)
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            code: error.code,
            retryable: error.retryable,
            limit: error.limit,
          },
          429,
        );
      if (errorCode(error) === RESOURCE_ENGINE_START_CAPACITY_CODE) {
        return c.json(
          {
            success: false,
            error:
              'Another engine is already starting. Try again after it settles.',
            code: RESOURCE_ENGINE_START_CAPACITY_CODE,
            ...providerFailure('busy', 'refused'),
          },
          503,
        );
      }
      const refused =
        delegationRefusal(c, error) ?? dispatchCwdRefusalFor(c, error);
      if (refused) return refused;
      if (
        error instanceof CreateRequestConflictError ||
        error instanceof CreateRequestIndeterminateError
      )
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            code: error.code,
            ...(error instanceof CreateRequestIndeterminateError
              ? {
                  outcome: error.outcome,
                  sessionId: error.sessionId,
                  clientTurnId: error.clientTurnId,
                }
              : {}),
          },
          409,
        );
      // #485: the receiver's typed duplicate outcomes — an explicit
      // pending/unknown or exists reference with the attempt id, NEVER a
      // manufactured completed handle and never a resend authorization.
      if (error instanceof DelegationAttemptPendingError) {
        return c.json(
          {
            success: false,
            error: error.message,
            code: error.code,
            attemptId: error.attemptId,
            outcome: 'pending',
          },
          409,
        );
      }
      if (error instanceof DelegationAttemptExistsError) {
        return c.json(
          {
            success: false,
            error: error.message,
            code: error.code,
            attemptId: error.attemptId,
            taskId: error.taskId,
            turnId: error.turnId,
          },
          409,
        );
      }
      if (
        error instanceof DelegationAttemptConflictError ||
        error instanceof DelegationAttemptCapacityError
      ) {
        return c.json(
          {
            success: false,
            error: error.message,
            code: error.code,
            ...(error instanceof DelegationAttemptConflictError
              ? { attemptId: error.attemptId }
              : {}),
          },
          409,
        );
      }
      if (error instanceof PeerDelegationAttemptIndeterminateError) {
        return c.json(
          {
            success: false,
            error: PEER_DELEGATION_ATTEMPT_INDETERMINATE_MESSAGE,
            code: error.code,
            outcome: 'indeterminate',
            retryable: false,
            details: {
              attemptId: error.attemptId,
              environmentId: error.environmentId,
            },
          },
          409,
        );
      }
      if (error instanceof PeerDelegationAttemptDuplicateError) {
        // #485: the receiver's duplicate outcome relayed verbatim — same
        // closed code, same attempt reference (and the exact initial turn
        // when the receiver named one); never a generic fault.
        return c.json(
          {
            success: false,
            error: error.message,
            code: error.code,
            ...(error.attemptId ? { attemptId: error.attemptId } : {}),
            ...(error.taskId ? { taskId: error.taskId } : {}),
            ...(error.turnId ? { turnId: error.turnId } : {}),
          },
          409,
        );
      }
      if (error instanceof ReceiverExecutionRefusal)
        return c.json(
          {
            success: false,
            error: RECEIVER_EXECUTION_REFUSAL_COPY[error.code],
            code: error.code,
          },
          403,
        );
      // #484 continuation: a portable refusal raised INSIDE the
      // provider-effect path arrives wrapped (the dispatch error carries
      // the closed code, never raw internals) — answer the same exact
      // 403 rather than degrading it into a 400.
      const wrappedCode = errorCode(error);
      if (
        wrappedCode &&
        Object.hasOwn(RECEIVER_EXECUTION_REFUSAL_COPY, wrappedCode)
      )
        return c.json(
          {
            success: false,
            error:
              RECEIVER_EXECUTION_REFUSAL_COPY[
                wrappedCode as ReceiverExecutionRefusal['code']
              ],
            code: wrappedCode,
          },
          403,
        );
      // The caller's stated engine no longer holds or can't take work now: a
      // conflict with the current binding, carrying its code so a delegating caller can tell it
      // from malformed input. Nothing was started.
      if (
        wrappedCode === PARALLEL_WRITER_REFUSED_CODE ||
        wrappedCode === EXECUTION_ENGINE_CHANGED_CODE ||
        wrappedCode === EXECUTION_CREDENTIAL_CHANGED_CODE ||
        wrappedCode === ENGINE_NO_ANSWER_CODE ||
        wrappedCode === ENGINE_NOT_READY_CODE ||
        wrappedCode === WORKTREE_UNAVAILABLE_CODE ||
        (wrappedCode !== undefined &&
          continuationWorkspaceCodes.has(wrappedCode))
      )
        return c.json(
          { success: false, error: errorMessage(error), code: wrappedCode },
          projectWorkspaceUnreachable(error) ? 503 : 409,
        );
      return c.json(
        {
          success: false,
          error: errorMessage(error),
        },
        400,
      );
    }
  }

  const groupConfiguration = deps.cliSessionGroups;
  if (groupConfiguration) {
    let groups: CliSessionGroups<z.infer<typeof groupTaskSchema>> | undefined;
    const previewEnabled = () =>
      groupConfiguration.preview.select({
        enabled: () => true,
        disabled: () => false,
      });

    function withoutSyncReceipt({
      contextSync: _receipt,
      ...view
    }: CliSessionGroupView) {
      return view;
    }

    const respondSessionGroup = async (
      c: Context,
      operation: (
        owner: NonNullable<typeof groups>,
        binding: string,
        assertCurrent: () => void,
        assertStopCurrent: () => void,
      ) => Promise<CliSessionGroupView | CliSessionGroupListPage>,
      includeContextSync = false,
    ): Promise<Response> => {
      c.header('Cache-Control', 'private, no-store');
      try {
        if (!previewEnabled())
          return c.json({ success: false, code: 'group_unavailable' }, 404);
        const request = c.req.raw;
        const binding = deps.callerBindingForRequest?.(request);
        const { userId } = resolveActorPrincipal(deps, c);
        const assertStopCurrent = () => {
          if (!previewEnabled())
            throw new CliSessionGroupUnavailable('group_unavailable');
          if (
            !binding ||
            !userId ||
            stationControlRequestAuthority(request)?.kind === 'caller' ||
            tenantExecutionContextForRequest(request) ||
            deps.isRequestPrincipalCurrent?.(request) !== true ||
            deps.callerBindingForRequest?.(request) !== binding ||
            resolveActorPrincipal(deps, c).userId !== userId
          )
            throw new CliSessionGroupUnavailable('group_authority_required');
        };
        const assertCurrent = () => {
          assertStopCurrent();
          // #5846: a request the client abandoned (it disconnected, or its
          // own timeout fired) is not an authority refusal.
          if (request.signal.aborted)
            throw new CliSessionGroupUnavailable('group_request_aborted');
        };
        assertCurrent();
        groups ??= new CliSessionGroups(
          groupConfiguration.home,
          (input) => groupTaskSchema.parse(input),
          deps.logger,
        );
        const data = await operation(
          groups,
          JSON.stringify([userId, binding]),
          assertCurrent,
          assertStopCurrent,
        );
        assertCurrent();
        if (includeContextSync) return c.json({ success: true, data });
        const view =
          'groups' in data
            ? { ...data, groups: data.groups.map(withoutSyncReceipt) }
            : withoutSyncReceipt(data);
        return c.json({ success: true, data: view });
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof z.ZodError)
          return c.json({ success: false, code: 'group_invalid' }, 400);
        if (error instanceof CliSessionGroupUnavailable) {
          const { code } = error;
          return c.json(
            {
              success: false,
              code,
              ...(error.reason === 'windows-folder-permissions'
                ? {
                    message:
                      'Station could not verify that the session groups folder is private to your Windows account. Check the permissions on runtime/cli-session-groups in your Station home.',
                  }
                : {}),
            },
            code === 'group_request_aborted'
              ? // The client closed the request; nobody reads this answer,
                // but logs and proxies see it as a client close, not a 403.
                (CLIENT_CLOSED_REQUEST_STATUS as UnofficialStatusCode)
              : code === 'group_authority_required'
                ? 403
                : code === 'group_not_found' || code === 'group_unavailable'
                  ? 404
                  : code === 'group_invalid'
                    ? 400
                    : 409,
          );
        }
        return c.json({ success: false, code: 'group_unavailable' }, 503);
      }
    };

    const retainedMemberContext = async (
      c: Context,
      handle: NonNullable<CliSessionGroupView['members'][number]['handle']>,
      assertCurrent: () => void,
    ) => {
      assertCurrent();
      const refused = refuseOutOfScopeDispatch(
        c,
        deps.stationControlDispatchScope,
        () => ({ kind: 'task', taskId: handle.taskId, remote: false }),
      );
      if (refused)
        throw new CliSessionGroupUnavailable('group_authority_required');
      if (!deps.observeDelegatedTask)
        throw new CliSessionGroupUnavailable('group_unavailable');
      const actor = resolveDispatchActor(deps, c);
      const clientOrigin = resolveClientOriginForRequest(c.req.raw);
      const snapshot = z
        .object({
          taskId: z.string(),
          conversationId: z.string(),
          currentSessionId: z.string(),
          environment: z.object({ kind: z.literal('current') }),
        })
        .safeParse(
          await deps.observeDelegatedTask({
            taskId: handle.taskId,
            userId: actor.userId,
            principal: actor.principal,
            clientOrigin,
          }),
        );
      assertCurrent();
      if (
        !snapshot.success ||
        snapshot.data.taskId !== handle.taskId ||
        snapshot.data.conversationId !== handle.conversationId ||
        snapshot.data.currentSessionId !== handle.sessionId
      )
        throw new CliSessionGroupUnavailable('group_not_found');
      return {
        ...actor,
        clientOrigin,
        requestCurrent: () =>
          !c.req.raw.signal.aborted &&
          deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
      };
    };

    const groupHost = (
      c: Context,
      assertCurrent: () => void,
      assertStopCurrent: () => void,
    ): CliSessionGroupHost<z.infer<typeof groupTaskSchema>> => ({
      assertCurrent,
      assertStopCurrent,
      dispatch: async (task, admission) => {
        admission.assertCurrent();
        const response = await dispatchAuthorizedDelegation(
          c,
          delegateTaskSchema.parse({
            ...task,
            clientTurnId: admission.initialClientTurnId,
          }),
          admission,
        );
        const { data } = z
          .object({
            success: z.literal(true),
            data: z.object({
              taskId: z.string().min(1),
              conversationId: z.string().min(1),
              sessionId: z.string().min(1),
              turnId: z.string().min(1),
            }),
          })
          .parse(await response.json());
        return { ...data, initialTurnId: data.turnId };
      },
      observe: async (handle) => {
        assertCurrent();
        const { sessionId, initialTurnId } = handle;
        if (!initialTurnId) return { sessionId, status: 'unknown' };
        const window = await orchestrationService.readSessionEventWindow(
          sessionId,
          { turnLimit: 20, authority: readAuthorityFor(c) },
        );
        assertCurrent();
        const terminal = window?.events.find(
          ({ event }) =>
            event.threadId === sessionId &&
            event.turnId === initialTurnId &&
            (event.method === 'turn.completed' ||
              event.method === 'turn.aborted' ||
              (event.method === 'runtime.error' &&
                !isDeferredRetriableTurnError(event))),
        )?.event;
        if (terminal?.method === 'turn.aborted')
          return { sessionId, status: 'canceled' };
        if (terminal?.method === 'runtime.error')
          return { sessionId, status: 'failed' };
        if (terminal?.method === 'turn.completed') {
          if (terminal.finishReason === 'cancelled')
            return { sessionId, status: 'canceled' };
          if (PROVIDER_PROVEN_FINISH_REASONS.has(terminal.finishReason ?? ''))
            return {
              sessionId,
              status: 'completed',
              completedEvent: {
                eventId: terminal.eventId,
                turnId: initialTurnId,
              },
            };
        }
        return { sessionId, status: 'unknown' };
      },
      interrupt: async (handle) => {
        assertStopCurrent();
        if (!handle.initialTurnId || !deps.interruptDelegatedTask)
          throw new CliSessionGroupUnavailable('group_turn_unconfirmed');
        const scoped = refuseOutOfScopeDispatch(
          c,
          deps.stationControlDispatchScope,
          () => ({ kind: 'task', taskId: handle.taskId, remote: false }),
        );
        if (scoped)
          throw new CliSessionGroupUnavailable('group_authority_required');
        const { principal, userId, ownerAttribution } = resolveDispatchActor(
          deps,
          c,
        );
        await deps.interruptDelegatedTask({
          taskId: handle.taskId,
          turnId: handle.initialTurnId,
          principal,
          userId,
          ownerAttribution,
          clientOrigin: resolveClientOriginForRequest(c.req.raw),
          beforeProviderInterrupt: (threadId, turnId) => {
            assertStopCurrent();
            if (
              threadId !== handle.sessionId ||
              turnId !== handle.initialTurnId
            )
              throw new CliSessionGroupUnavailable('group_turn_unconfirmed');
          },
        });
        assertStopCurrent();
      },
      prepareSync: async (handle) => {
        const context = await retainedMemberContext(c, handle, assertCurrent);
        await orchestrationService.assertRetainedSessionSyncAvailable(
          handle.sessionId,
          context,
        );
        assertCurrent();
      },
      sync: async (handle, input) => {
        const context = await retainedMemberContext(c, handle, assertCurrent);
        return orchestrationService.syncRetainedSession({
          threadId: handle.sessionId,
          ...input,
          context,
          assertCurrent: () => {
            assertCurrent();
            input.assertCurrent();
          },
        });
      },
    });

    app.post('/session-groups', (c) =>
      respondSessionGroup(c, async (owner, binding, assertCurrent) => {
        const body = await readBoundedRequestBody(c.req.raw, 262_144);
        if (body.status !== 'ok')
          throw new CliSessionGroupUnavailable('group_invalid');
        const input = groupCreateSchema.parse(JSON.parse(body.body));
        return owner.create(
          binding,
          input.operationId,
          {
            seats: input.members.map(({ seatId, needs, ...task }) => ({
              seatId,
              needs,
              input: task,
            })),
            maxConcurrent: input.maxConcurrent,
            maxDispatches: input.maxDispatches,
            deadlineAt: input.deadlineAt,
          },
          assertCurrent,
        );
      }),
    );
    app.get('/session-groups', (c) =>
      respondSessionGroup(
        c,
        (owner, binding, assertCurrent) =>
          owner.list(binding, c.req.query('afterGroupId'), assertCurrent),
        c.req.query('includeContextSync') === '1',
      ),
    );
    app.get('/session-groups/:groupId', (c) =>
      respondSessionGroup(
        c,
        (owner, binding) => owner.view(param(c, 'groupId'), binding),
        c.req.query('includeContextSync') === '1',
      ),
    );
    app.post('/session-groups/:groupId/run', (c) =>
      respondSessionGroup(
        c,
        (owner, binding, assertCurrent, assertStopCurrent) =>
          owner.run(
            param(c, 'groupId'),
            binding,
            groupHost(c, assertCurrent, assertStopCurrent),
            c.req.raw.signal,
          ),
      ),
    );
    app.post('/session-groups/:groupId/cancel', (c) =>
      respondSessionGroup(
        c,
        (owner, binding, assertCurrent, assertStopCurrent) =>
          owner.cancel(
            param(c, 'groupId'),
            binding,
            groupHost(c, assertCurrent, assertStopCurrent),
          ),
      ),
    );
    app.post('/session-groups/:groupId/sync', (c) =>
      respondSessionGroup(
        c,
        async (owner, binding, assertCurrent, assertStopCurrent) => {
          const body = await readBoundedRequestBody(c.req.raw, 262_144);
          if (body.status !== 'ok')
            throw new CliSessionGroupUnavailable('group_invalid');
          const input = z
            .object({
              operationId: z.string().min(1).max(128),
              runId: z.string().min(1).max(128),
              content: z
                .string()
                .min(1)
                .max(128 * 1024),
              deadlineAt: z.number().int().positive().safe(),
            })
            .strict()
            .parse(JSON.parse(body.body));
          assertCurrent();
          return owner.sync(
            param(c, 'groupId'),
            binding,
            input,
            groupHost(c, assertCurrent, assertStopCurrent),
            c.req.raw.signal,
          );
        },
        true,
      ),
    );
  }

  app.post('/delegations', validateFiles(delegateTaskSchema), (c) =>
    dispatchAuthorizedDelegation(c, getBody(c)),
  );

  app.post(
    '/delegations/options',
    validateFiles(delegationOptionsSchema),
    async (c) => {
      if (!deps.discoverDelegationOptions) {
        return c.json(
          { success: false, error: 'Delegation discovery is unavailable' },
          503,
        );
      }
      // #2377 slice C2b: a tool's discovery on a saved Environment arrives
      // here; another Station needs a bound operator, decided before the
      // route connects or forwards anything.
      const body = getBody(c) as z.infer<typeof delegationOptionsSchema>;
      const passedOn = refusePassingOn(c, body.environmentId === undefined);
      if (passedOn) return passedOn;
      const remoteRefused =
        refuseRemoteForDefaultSetCaller(c, body.environmentId !== undefined) ??
        refuseRemoteForStationControlCaller(
          c,
          body.environmentId !== undefined,
        );
      if (remoteRefused) return remoteRefused;
      const scope = deps.stationControlDispatchScope;
      const authority = stationControlRequestAuthority(c.req.raw);
      const projectSlug =
        body.projectSlug ??
        (authority?.kind === 'caller' &&
        body.environmentId === undefined &&
        body.projectPath === undefined
          ? scope?.ownProjectSlug(authority.caller)
          : undefined);
      const refused = refuseOutOfScopeDispatch(c, scope, (ownerId) =>
        ownerId
          ? {
              kind: 'new',
              ownerId,
              projectSlug,
              directory: body.projectPath,
              remote: body.environmentId !== undefined,
            }
          : undefined,
      );
      if (refused) return refused;
      // #6067: a chat's default tools are told here what `delegate_task`
      // will do with the same target: refused outright, or the person is
      // asked first. Nothing is asked by listing.
      const optionsFacts = {
        ...(projectSlug ? { projectSlug } : {}),
        ...(body.projectPath ? { directory: body.projectPath } : {}),
        remote: body.environmentId !== undefined,
      };
      const defaultSetStart = await decideDefaultSetStart(
        c,
        scope,
        {
          toolName: 'delegate_task',
          facts: optionsFacts,
          directoryWorkspace:
            body.projectPath !== undefined && projectSlug === undefined,
        },
        deps.delegationTargets,
      );
      if (defaultSetStart && 'refused' in defaultSetStart)
        return defaultSetStart.refused;
      try {
        const data = await deps.discoverDelegationOptions({
          ...body,
          ...(projectSlug ? { projectSlug } : {}),
        });
        return c.json({
          success: true,
          data: await delegationOptionsForCaller(
            c,
            scope,
            deps.delegationTargets,
            data,
            optionsFacts,
            defaultSetStart !== undefined,
          ),
        });
      } catch (error) {
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    },
  );

  app.get('/delegations', async (c) => {
    if (!deps.listDelegatedTasks) {
      return c.json(
        { success: false, error: 'Delegated task inventory is unavailable' },
        503,
      );
    }
    const parsed = delegatedTaskListQuerySchema.safeParse({
      environmentId: c.req.query('environmentId'),
      limit: c.req.query('limit'),
    });
    if (!parsed.success) {
      return c.json(
        { success: false, error: 'Invalid delegated task list query' },
        400,
      );
    }
    // #2377 slice C2b: as the single-task reads below.
    const remoteRefused =
      refuseRemoteForDefaultSetCaller(
        c,
        parsed.data.environmentId !== undefined,
      ) ??
      refuseRemoteForStationControlCaller(
        c,
        parsed.data.environmentId !== undefined,
      );
    if (remoteRefused) return remoteRefused;
    try {
      const data = await deps.listDelegatedTasks({
        ...parsed.data,
        userId: resolveActorPrincipal(deps, c).userId,
      });
      return c.json({ success: true, data });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  // #485 receiver request-claim slice: the authorized read-only lookup for
  // an exact opt-in attempt, served by the ACTUAL executing receiver only.
  // Authority: the CURRENT verified delegation-kind device grant with the
  // orchestration operate scope — the exact grant the claim is keyed by.
  // A non-delegation caller (operator, personal device, internal token) or
  // a revoked/rotated grant is refused with NO data — the SAME current grant
  // is re-resolved AFTER the store read, so a revocation landing mid-lookup
  // is still refused. The projection is the bounded closed shape only —
  // never a prompt, path, digest, transcript,
  // or provider output — and `none` is explicitly NOT permission to resend:
  // absence observed now does not fence a delayed original request. A store
  // fault answers a fixed 503 with no exception text.
  app.get('/delegations/attempts/:attemptId', async (c) => {
    if (!deps.lookupDelegationAttempt) {
      return c.json(
        { success: false, error: 'Attempt lookup is unavailable' },
        503,
      );
    }
    const attemptId = param(c, 'attemptId');
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(attemptId)) {
      return c.json({ success: false, error: 'Invalid attempt id' }, 400);
    }
    const caller = deps.resolveInboundDelegationDevice?.(c);
    if (!caller) {
      return c.json(
        {
          success: false,
          error:
            'Attempt lookup requires a current verified delegation peer grant.',
          code: 'delegation_attempt_caller_unsupported',
        },
        403,
      );
    }
    try {
      const data = await deps.lookupDelegationAttempt({
        attemptId,
        callerDeviceId: caller.id,
      });
      // TOCTOU close: the grant above was live BEFORE the store read.
      // Re-resolve the SAME current grant before disclosing anything — a
      // revocation or rotation that landed mid-lookup is refused with the
      // closed caller shape and no task/turn, never the read result.
      const current = deps.resolveInboundDelegationDevice?.(c);
      if (!current || current.id !== caller.id) {
        return c.json(
          {
            success: false,
            error:
              'Attempt lookup requires a current verified delegation peer grant.',
            code: 'delegation_attempt_caller_unsupported',
          },
          403,
        );
      }
      return c.json({ success: true, data });
    } catch {
      // Fixed safe copy: a store/IO fault answers unavailable with NO
      // exception text — the closed projection never carries fault internals.
      return c.json(
        { success: false, error: 'Attempt lookup is temporarily unavailable' },
        503,
      );
    }
  });

  // A denied local result must not look like a missing endpoint. Older
  // clients retry a 404 against the legacy Session API.
  const refuseDelegatedResult = (c: Context, data: unknown) =>
    deps.mayReadDelegatedResult?.(c, data) === false
      ? c.json(
          { success: false, error: 'Delegated result is unavailable.' },
          403,
        )
      : undefined;

  app.get('/delegations/:taskId', async (c) => {
    if (!deps.observeDelegatedTask) {
      return c.json(
        { success: false, error: 'Delegated task lookup is unavailable' },
        503,
      );
    }
    const parsed = delegatedTaskQuerySchema.safeParse({
      environmentId: c.req.query('environmentId'),
      includeSettlement: c.req.query('includeSettlement'),
      settlementAttemptId: c.req.query('settlementAttemptId'),
    });
    if (
      !parsed.success ||
      (parsed.data.settlementAttemptId !== undefined &&
        (!parsed.data.includeSettlement ||
          parsed.data.environmentId !== undefined))
    ) {
      return c.json(
        { success: false, error: 'Invalid delegated task query' },
        400,
      );
    }
    // #2377 slice C2a (decision 3): another Station needs a bound
    // operator; refused before the route resolves the Environment as
    // Station's own server code. #6067: a chat's default tools read no
    // task on another Station, on either credential.
    const remoteRefused =
      refuseRemoteForDefaultSetCaller(
        c,
        parsed.data.environmentId !== undefined,
      ) ??
      refuseRemoteForStationControlCaller(
        c,
        parsed.data.environmentId !== undefined,
      );
    if (remoteRefused) return remoteRefused;
    const { settlementAttemptId, ...query } = parsed.data;
    const taskId = param(c, 'taskId');
    const attemptCaller = settlementAttemptId
      ? deps.resolveInboundDelegationDevice?.(c)
      : undefined;
    const refusesSettlement = () =>
      c.json(
        {
          success: false,
          error:
            'A current delegation peer grant for this accepted attempt is required.',
        },
        403,
      );
    const attemptCallerCurrent = () =>
      attemptCaller !== undefined &&
      deps.resolveInboundDelegationDevice?.(c)?.id === attemptCaller.id;
    try {
      let settlementTurnId: string | undefined;
      if (settlementAttemptId) {
        if (
          deps.hostedTenantRegistry ||
          !attemptCaller ||
          !deps.lookupDelegationAttempt
        )
          return refusesSettlement();
        const attempt = await deps.lookupDelegationAttempt({
          attemptId: settlementAttemptId,
          callerDeviceId: attemptCaller.id,
        });
        if (
          !attemptCallerCurrent() ||
          attempt.attemptId !== settlementAttemptId ||
          attempt.state !== 'accepted' ||
          attempt.taskId !== taskId ||
          !attempt.turnId
        )
          return refusesSettlement();
        settlementTurnId = attempt.turnId;
      }
      const data = await deps.observeDelegatedTask({
        ...query,
        ...(settlementTurnId ? { settlementTurnId } : {}),
        ...(parsed.data.environmentId &&
        stationControlRequestAuthority(c.req.raw)?.kind === 'caller'
          ? { includeSettlement: '1' as const }
          : {}),
        taskId,
        userId: resolveActorPrincipal(deps, c).userId,
      });
      if (settlementAttemptId && !attemptCallerCurrent())
        return refusesSettlement();
      // #5869: a held chat's delegated task is not shown to another chat's
      // Agent. Decided once the caller's own observe call succeeded, and
      // before the read is recorded as the parent's.
      if (
        parsed.data.environmentId === undefined &&
        automationChatHeldFromRequest(
          deps.automationChatHold,
          c.req.raw,
          taskId,
        )
      )
        return automationChatHeldReadRefusal(c);
      const refused = refuseDelegatedResult(c, data);
      if (refused) return refused;
      // #3158: the parent read its own child at rest; that result is not
      // delivered to it again. Background observations do not consume it.
      if (!parsed.data.includeSettlement)
        bestEffortDelegationResult(deps.logger, 'read', () =>
          recordDelegationResultRead(
            c,
            deps.delegationResults,
            data,
            parsed.data.environmentId,
          ),
        );
      // Only for a task this Station serves: a forwarded read carries the
      // serving Station's own answer about this Station's credential.
      let visible = data;
      if (
        !parsed.data.includeSettlement &&
        data &&
        typeof data === 'object' &&
        'resultSettlement' in data
      ) {
        const { resultSettlement: _resultSettlement, ...snapshot } = data;
        visible = snapshot;
      }
      return c.json({
        success: true,
        data:
          parsed.data.environmentId === undefined &&
          deps.callerMayAnswerDelegatedRequest
            ? withCallerCanRespond(visible, (taskId, requestType) =>
                deps.callerMayAnswerDelegatedRequest!(c, taskId, requestType),
              )
            : visible,
      });
    } catch (error) {
      if (settlementAttemptId)
        return c.json(
          {
            success: false,
            error: 'Accepted delegation result is temporarily unavailable',
          },
          503,
        );
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.get('/delegations/:taskId/events', async (c) => {
    if (!deps.observeDelegatedTaskEvents) {
      return c.json(
        {
          success: false,
          error: 'Delegated task event history is unavailable',
        },
        503,
      );
    }
    const parsed = delegatedTaskEventsQuerySchema.safeParse({
      environmentId: c.req.query('environmentId'),
      cursor: c.req.query('cursor'),
      limit: c.req.query('limit'),
    });
    if (!parsed.success) {
      return c.json(
        { success: false, error: 'Invalid delegated task events query' },
        400,
      );
    }
    // #2377 slice C2a (decision 3): another Station needs a bound
    // operator; refused before the route resolves the Environment as
    // Station's own server code.
    const remoteRefused = refuseRemoteForStationControlCaller(
      c,
      parsed.data.environmentId !== undefined,
    );
    if (remoteRefused) return remoteRefused;
    try {
      const data = await deps.observeDelegatedTaskEvents({
        ...parsed.data,
        taskId: param(c, 'taskId'),
        userId: resolveActorPrincipal(deps, c).userId,
      });
      // #5869: as the task read above, once the caller's own read succeeded.
      if (
        parsed.data.environmentId === undefined &&
        automationChatHeldFromRequest(
          deps.automationChatHold,
          c.req.raw,
          param(c, 'taskId'),
        )
      )
        return automationChatHeldReadRefusal(c);
      const refused = refuseDelegatedResult(c, data);
      if (refused) return refused;
      return c.json({ success: true, data });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post(
    '/delegations/:taskId/continue',
    validateFiles(continueDelegatedTaskBodySchema),
    async (c) => {
      const passedOn = refusePassingOn(
        c,
        (getBody(c) as { environmentId?: string }).environmentId === undefined,
      );
      if (passedOn) return passedOn;
      const roomRefused = refuseTaskRoom(
        c,
        (getBody(c) as { taskRoomReply?: unknown }).taskRoomReply,
      );
      if (roomRefused) return roomRefused;
      if (!deps.continueDelegatedTask) {
        return c.json(
          {
            success: false,
            error: 'Delegated task follow-ups are unavailable',
          },
          503,
        );
      }
      try {
        const replyBody = getBody(c);
        if (
          replyBody.taskRoomReply &&
          (replyBody.environmentId || replyBody.model || replyBody.modelOptions)
        )
          return c.json(
            {
              success: false,
              error: 'A room thread uses its existing agent Session and model.',
            },
            400,
          );
        // #2377 slice C3b: an agent's follow-up carries no approval posture.
        const postureRefused = refuseCarriedPosture(c, [
          {
            path: 'modelOptions',
            value: (getBody(c) as { modelOptions?: unknown }).modelOptions,
            kind: 'options',
          },
        ]);
        if (postureRefused) return postureRefused;
        const fullAccessRefused = refuseUngrantedCarriedFullAccess(
          c,
          (getBody(c) as { modelOptions?: unknown }).modelOptions,
        );
        if (fullAccessRefused) return fullAccessRefused;
        // #2377 slice C2a: a follow-up to a task stays in the caller's scope.
        const scopeRefused = refuseOutOfScopeDispatch(
          c,
          deps.stationControlDispatchScope,
          () => ({
            kind: 'task',
            taskId: param(c, 'taskId'),
            remote:
              (getBody(c) as { environmentId?: unknown }).environmentId !==
              undefined,
          }),
        );
        if (scopeRefused) return scopeRefused;
        // #5869: a delegated task is a chat; as on `/chat/:id/continue`.
        if (await heldAfterOwnRead(c, [param(c, 'taskId')]))
          return automationChatHeldReadRefusal(c);
        if (
          heldCallerSendsOutside(
            c,
            (getBody(c) as { environmentId?: unknown }).environmentId !==
              undefined,
            [param(c, 'taskId')],
          )
        )
          return automationChatHeldSendRefusal(c);
        const { principal, userId, ownerAttribution, fullAccessGrant } =
          resolveDispatchActor(deps, c);
        // #484 continuation: the trusted route-bound mint factory for a
        // portable follow-up — captured before any await, bound to the
        // CURRENT request credential. The tool mints through it ONLY when
        // this Station is the actual local executor of a marked portable
        // thread (from that thread's OWN persisted marker, never body
        // ids); a forwarding sender never invokes it. Server-only: a
        // function cannot cross public JSON, and the follow-up body
        // carries no portable ids at all — so no new public intent or
        // capability negotiation was needed: the receiver distinguishes
        // portable from legacy purely by its own persisted marker, and a
        // forged or omitted intent cannot bypass the marker's guard.
        const authorizeReceiverExecution = deps.authorizeReceiverExecution
          ? (workspace: { portableProjectId: string; resourceId: string }) =>
              deps.authorizeReceiverExecution!(
                workspace,
                () => deps.isRequestPrincipalCurrent?.(c.req.raw) ?? false,
              )
          : undefined;
        const roomReply = getBody(c).taskRoomReply;
        if (roomReply && getBody(c).clientTurnId !== roomReply.operationId)
          return c.json(
            {
              success: false,
              code: 'client_turn_input_conflict',
              error: 'The request key must match this Task Room operation.',
            },
            409,
          );
        let context: TaskRoomContextSnapshot | undefined;
        if (roomReply && roomReply.attachBrief !== false && principal) {
          context = await deps.taskRoomWork?.resolveContext?.(
            roomReply.taskId,
            c.req.raw,
            principal,
          );
          if (!context)
            return c.json(
              {
                success: false,
                code: 'task_room_context_unavailable',
                error:
                  'The saved Task is unavailable. Retry or send just your message.',
              },
              409,
            );
        }
        const roomAdmission =
          roomReply && principal
            ? await deps.taskRoomWork?.admitReply?.(
                {
                  taskId: roomReply.taskId,
                  taskCreatedAt: roomReply.taskCreatedAt,
                  operationId: roomReply.operationId,
                  sessionId: param(c, 'taskId'),
                  ...(context ? { context } : {}),
                },
                c.req.raw,
                principal,
              )
            : undefined;
        if (roomReply && !roomAdmission)
          return c.json(
            {
              success: false,
              code: 'task_room_reply_refused',
              error:
                'This agent thread can’t go on. Ask the agent again as a new question.',
            },
            403,
          );
        try {
          const appendix =
            roomAdmission?.appendix ??
            (context ? formatTaskRoomPrompt('', context) : '');
          if (context && roomReply && (roomAdmission?.includesPlan ?? true))
            deps.taskRoomWork?.planGiven?.(roomReply.taskId);
          const roomAttachments = roomReply?.attachments?.length
            ? await deps.taskRoomWork?.resolveAttachments?.({
                ...roomReply,
                request: c.req.raw,
                attachments: roomReply.attachments,
              })
            : undefined;
          if (roomReply?.attachments?.length && !roomAttachments)
            return c.json(
              {
                success: false,
                error: 'Task attachments are unavailable.',
                code: 'task_room_reply_refused',
              },
              409,
            );
          const data = await deps.continueDelegatedTask({
            ...(roomAttachments
              ? { taskRoomAttachments: roomAttachments }
              : {}),
            ...(roomAdmission
              ? { taskRoomInvocationAdmission: roomAdmission }
              : {}),
            ...getBody(c),
            ...(appendix ? { message: getBody(c).message + appendix } : {}),
            taskId: param(c, 'taskId'),
            userId,
            principal,
            ownerAttribution,
            fullAccessGrant,
            clientOrigin: resolveClientOriginForRequest(c.req.raw),
            ...(authorizeReceiverExecution
              ? { authorizeReceiverExecution }
              : {}),
            // No-onward-hop + sender authority, from the verified
            // credential — never body/userId. The follow-up body carries
            // no portable signal, so both ride every follow-up: the tool
            // enforces the hop guard and the post-resolution currency
            // probe before any outbound forward.
            inboundDeviceKind: deps.resolveInboundDeviceKind?.(c),
            isRequestAuthorityCurrent: () =>
              deps.isRequestPrincipalCurrent?.(c.req.raw) ?? false,
          });
          await roomAdmission?.delivered?.().catch((error) =>
            deps.logger.warn?.('Task context receipt unavailable', {
              error: errorMessage(error),
            }),
          );
          let roomReplyDelivery: 'posted' | 'unpublished' | undefined;
          if (roomReply && principal) {
            roomReplyDelivery = 'unpublished';
            try {
              const posted = await deps.taskRoomWork?.onReply?.(
                {
                  ...roomReply,
                  sessionId: param(c, 'taskId'),
                  message: getBody(c).message,
                },
                c.req.raw,
                principal,
              );
              if (posted) roomReplyDelivery = 'posted';
              if (!posted)
                deps.logger.warn?.('Task room reply publication refused', {
                  taskId: roomReply.taskId,
                });
            } catch (error) {
              deps.logger.warn?.('Task room reply publication failed', {
                error: errorMessage(error),
              });
            }
            setTimeout(
              () =>
                void deps.taskRoomWork
                  ?.continued?.(roomReply.taskId)
                  .catch((error) => {
                    deps.logger.warn?.('Task room reconciliation failed', {
                      error: errorMessage(error),
                    });
                  }),
              0,
            );
          }
          return c.json({
            success: true,
            data:
              roomReplyDelivery && data && typeof data === 'object'
                ? { ...data, taskRoomReplyDelivery: roomReplyDelivery }
                : data,
          });
        } finally {
          if (roomAdmission?.releasePublication)
            setTimeout(roomAdmission.releasePublication, 0);
        }
      } catch (error) {
        const ceilingFailure = managedApprovalCeilingFailure(c, error);
        if (ceilingFailure) return ceilingFailure;
        // #484 phase A: a portable continuation refused for lack of a
        // current offer admission is a 403, like the create-path refusal.
        // Same wrapped-code mapping as the create path.
        const portableRefusal =
          error instanceof ReceiverExecutionRefusal
            ? error.code
            : (() => {
                const wrappedCode = errorCode(error);
                return wrappedCode &&
                  Object.hasOwn(RECEIVER_EXECUTION_REFUSAL_COPY, wrappedCode)
                  ? (wrappedCode as ReceiverExecutionRefusal['code'])
                  : undefined;
              })();
        if (portableRefusal)
          return c.json(
            {
              success: false,
              error: RECEIVER_EXECUTION_REFUSAL_COPY[portableRefusal],
              code: portableRefusal,
            },
            403,
          );
        const bindingCode = errorCode(error);
        if (
          bindingCode === WORKTREE_UNAVAILABLE_CODE ||
          (bindingCode !== undefined &&
            continuationWorkspaceCodes.has(bindingCode))
        )
          return c.json(
            { success: false, error: errorMessage(error), code: bindingCode },
            409,
          );
        // A delegated input answer must still address the same live request.
        if (bindingCode === 'input_binding_model_change')
          return c.json(
            { success: false, error: errorMessage(error), code: bindingCode },
            400,
          );
        if (
          bindingCode === 'input_request_changed' ||
          bindingCode === 'request_event_changed' ||
          bindingCode === 'input_binding_unsupported'
        )
          return c.json(
            {
              success: false,
              error: errorMessage(error),
              code:
                bindingCode === 'request_event_changed'
                  ? 'input_request_changed'
                  : bindingCode,
            },
            409,
          );
        // What a client that sends the same reply again must tell apart.
        const repeatCode =
          bindingCode && replyRepeatCodes.has(bindingCode)
            ? bindingCode
            : undefined;
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            ...(repeatCode ? { code: repeatCode } : {}),
          },
          repeatCode ? 409 : 400,
        );
      }
    },
  );

  app.post(
    '/delegations/:taskId/respond',
    validateFiles(respondToDelegatedTaskBodySchema),
    async (c) => {
      const passedOn = refusePassingOn(
        c,
        (getBody(c) as { environmentId?: string }).environmentId === undefined,
      );
      if (passedOn) return passedOn;
      if (!deps.respondToDelegatedTaskRequest) {
        return c.json(
          { success: false, error: 'Delegated task responses are unavailable' },
          503,
        );
      }
      try {
        // #2377 slice C2a (decision 3): answering a worker's request needs a
        // bound caller (the guard's table entry) whose owner holds the
        // Project `approve` action (admin or owner) where the task runs; in
        // the global space, the operator.
        const scopeRefused = refuseOutOfScopeDispatch(
          c,
          deps.stationControlDispatchScope,
          () => ({
            kind: 'task',
            taskId: param(c, 'taskId'),
            remote:
              (getBody(c) as { environmentId?: unknown }).environmentId !==
              undefined,
          }),
          'approve',
        );
        if (scopeRefused) return scopeRefused;
        // #5869: answering a delegated task's request sends it work.
        if (await heldAfterOwnRead(c, [param(c, 'taskId')]))
          return automationChatHeldReadRefusal(c);
        if (
          heldCallerSendsOutside(
            c,
            (getBody(c) as { environmentId?: unknown }).environmentId !==
              undefined,
            [param(c, 'taskId')],
          )
        )
          return automationChatHeldSendRefusal(c);
        const { principal, userId, ownerAttribution } = resolveDispatchActor(
          deps,
          c,
        );
        // Same trusted mint factory as the continue route.
        const authorizeReceiverExecution = deps.authorizeReceiverExecution
          ? (workspace: { portableProjectId: string; resourceId: string }) =>
              deps.authorizeReceiverExecution!(
                workspace,
                () => deps.isRequestPrincipalCurrent?.(c.req.raw) ?? false,
              )
          : undefined;
        const data = await deps.respondToDelegatedTaskRequest({
          ...getBody(c),
          taskId: param(c, 'taskId'),
          userId,
          principal,
          ownerAttribution,
          clientOrigin: resolveClientOriginForRequest(c.req.raw),
          ...(authorizeReceiverExecution ? { authorizeReceiverExecution } : {}),
          // Same verified-caller composition as the continue route.
          inboundDeviceKind: deps.resolveInboundDeviceKind?.(c),
          isRequestAuthorityCurrent: () =>
            deps.isRequestPrincipalCurrent?.(c.req.raw) ?? false,
        });
        return c.json({ success: true, data });
      } catch (error) {
        // #484 phase A: same 403 mapping as the create and continue paths.
        // Same wrapped-code mapping as the create path.
        const portableRefusal =
          error instanceof ReceiverExecutionRefusal
            ? error.code
            : (() => {
                const wrappedCode = errorCode(error);
                return wrappedCode &&
                  Object.hasOwn(RECEIVER_EXECUTION_REFUSAL_COPY, wrappedCode)
                  ? (wrappedCode as ReceiverExecutionRefusal['code'])
                  : undefined;
              })();
        if (portableRefusal)
          return c.json(
            {
              success: false,
              error: RECEIVER_EXECUTION_REFUSAL_COPY[portableRefusal],
              code: portableRefusal,
            },
            403,
          );
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    },
  );

  app.post(
    '/delegations/:taskId/interrupt',
    validateFiles(interruptDelegatedTaskBodySchema),
    async (c) => {
      const passedOn = refusePassingOn(
        c,
        (getBody(c) as { environmentId?: string }).environmentId === undefined,
      );
      if (passedOn) return passedOn;
      if (!deps.interruptDelegatedTask) {
        return c.json(
          { success: false, error: 'Delegated task interrupt is unavailable' },
          503,
        );
      }
      // #2377 slice C3: stopping a task's turn stays in the caller's scope,
      // like a follow-up to it (another Station needs a bound operator).
      const scopeRefused = refuseOutOfScopeDispatch(
        c,
        deps.stationControlDispatchScope,
        () => ({
          kind: 'task',
          taskId: param(c, 'taskId'),
          remote:
            (getBody(c) as { environmentId?: unknown }).environmentId !==
            undefined,
        }),
      );
      if (scopeRefused) return scopeRefused;
      // #5869: another chat's Agent stops no held chat's turn, and a held
      // chat's Agent stops none outside its chat and delegates.
      if (await heldAfterOwnRead(c, [param(c, 'taskId')]))
        return automationChatHeldReadRefusal(c);
      if (
        heldCallerSendsOutside(
          c,
          (getBody(c) as { environmentId?: unknown }).environmentId !==
            undefined,
          [param(c, 'taskId')],
        )
      )
        return automationChatHeldSendRefusal(c);
      try {
        const { principal, userId, ownerAttribution } = resolveDispatchActor(
          deps,
          c,
        );
        // #3158: the recorded parent's interrupt fences the turn it stops and
        // cancels results not yet delivered. Fenced before the effect (the
        // stopped turn's settlement is delivered synchronously from the
        // event), and undone below if the interrupt is refused or the
        // service reports it stopped nothing. A named turn is the only turn
        // the service will stop, so it is the only one fenced.
        const body = getBody(c) as InterruptDelegatedTaskBody;
        const canceller =
          body.environmentId === undefined
            ? delegationResultCanceller(c, userId)
            : undefined;
        const cancellation = canceller
          ? bestEffortDelegationResult(deps.logger, 'cancel', () =>
              deps.delegationResults?.beginCancel(
                param(c, 'taskId'),
                canceller,
                body.turnId,
              ),
            )
          : undefined;
        let data: DelegatedTaskInterruptResult;
        try {
          data = await deps.interruptDelegatedTask({
            ...getBody(c),
            taskId: param(c, 'taskId'),
            userId,
            principal,
            ownerAttribution,
            clientOrigin: resolveClientOriginForRequest(c.req.raw),
          });
        } catch (error) {
          if (cancellation)
            bestEffortDelegationResult(deps.logger, 'reopen', () =>
              deps.delegationResults?.reopenCancellation(cancellation),
            );
          throw error;
        }
        if (cancellation)
          bestEffortDelegationResult(deps.logger, 'settle', () =>
            deps.delegationResults?.settleCancellation(
              cancellation,
              data.interruptOutcome,
            ),
          );
        return c.json({ success: true, data });
      } catch (error) {
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    },
  );

  /**
   * station#1877: stop ONE provider-reported subagent. Task-scoped by
   * construction — there is deliberately no fallback to a turn interrupt,
   * because that would stop every sibling subagent too. #2486: some engines
   * (Codex) have no softer path and end their own active turn as part of
   * this call regardless — never any OTHER sibling.
   */
  app.post('/sessions/:threadId/provider-tasks/:taskId/stop', async (c) => {
    // Stopping an engine's task changes the Session: only a caller who may
    // change it reaches the engine; anyone else gets the not-found of a
    // missing Session.
    const threadId = param(c, 'threadId');
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json({ success: false, error: 'Session not found' }, 404);
    const identity = mutationIdentity(c);
    if (
      !orchestrationService.canUserEndSession(
        threadId,
        identity.userId,
        identity.tenant,
        isNarrowedDeviceRequest(c.req.raw),
      )
    )
      return c.json({ success: false, error: 'Session not found' }, 404);
    try {
      const data = await orchestrationService.stopProviderTask(
        threadId,
        param(c, 'taskId'),
      );
      return c.json({ success: true, data });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  /**
   * Restart one MCP server the session's ENGINE runs (one an
   * `engine-mcp.status` event named), or with `startOAuth` begin its sign-in;
   * the consent link then arrives as a URL input request. The person's own
   * act on their own Session, as for the usage-limit actions: the request
   * principal must be current and own the Session. Answers the engine's
   * outcome as it gave it (`EngineCommandOutcome`): an engine with no such
   * call answers `not-declared`, an adapter without one `unsupported`.
   */
  const reconnectMcpServerSchema = z
    .object({ startOAuth: z.boolean().optional() })
    .strict();
  app.post(
    '/sessions/:threadId/mcp-servers/:serverName/reconnect',
    async (c) => {
      const threadId = param(c, 'threadId');
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
        return c.json({ success: false, error: 'Session not found' }, 404);
      const identity = mutationIdentity(c);
      if (
        !orchestrationService.canUserMutateSession(
          threadId,
          identity.userId,
          identity.tenant,
          isNarrowedDeviceRequest(c.req.raw),
        )
      )
        return changeRefused(c, threadId);
      const serverName = param(c, 'serverName');
      if (
        serverName.length === 0 ||
        serverName.length > ENGINE_MCP_SERVER_NAME_MAX_CHARS
      )
        return c.json(
          { success: false, error: 'Invalid MCP server name' },
          400,
        );
      const parsed = reconnectMcpServerSchema.safeParse(
        await c.req.json().catch(() => ({})),
      );
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Invalid reconnect request' },
          400,
        );
      try {
        return c.json({
          success: true,
          data: await orchestrationService.reconnectEngineMcpServer(
            threadId,
            serverName,
            { startOAuth: parsed.data.startOAuth === true },
          ),
        });
      } catch (error) {
        return c.json({ success: false, error: errorMessage(error) }, 409);
      }
    },
  );

  /**
   * This Session's continuity as its live engine declared it (`live: false`
   * when no engine process holds it). Read under the same gate as the
   * Session's other reads; a client offers an engine-native action, such as
   * "Rewind conversation to here", only on what this answers.
   */
  app.get('/sessions/:threadId/continuity', async (c) => {
    const threadId = param(c, 'threadId');
    if (!orchestrationService.canUserReadSession(threadId, readAuthorityFor(c)))
      return c.json({ success: false, error: 'Session not found' }, 404);
    return c.json({
      success: true,
      data: await orchestrationService.readSessionLiveContinuity(threadId),
    });
  });

  /**
   * Rewind the Session's ENGINE context in place to before one of its turns.
   * The person's own act on their own Session, like the MCP reconnect above:
   * the request principal must be current and own the Session. The
   * transcript is never edited; the engine's marker event records the turns
   * it hid. Answers `SessionRewindOutcome`, including a typed refusal.
   */
  const rewindSessionSchema = z
    .object({ turnId: z.string().min(1).max(ATTENTION_REQUEST_ID_MAX_CHARS) })
    .strict();
  app.post('/sessions/:threadId/rewind', async (c) => {
    const threadId = param(c, 'threadId');
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json({ success: false, error: 'Session not found' }, 404);
    const identity = mutationIdentity(c);
    if (
      !orchestrationService.canUserMutateSession(
        threadId,
        identity.userId,
        identity.tenant,
        isNarrowedDeviceRequest(c.req.raw),
      )
    )
      return changeRefused(c, threadId);
    const parsed = rewindSessionSchema.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return c.json({ success: false, error: 'Invalid rewind request' }, 400);
    try {
      return c.json({
        success: true,
        data: await orchestrationService.rewindSessionToTurn(
          threadId,
          parsed.data.turnId,
        ),
      });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 409);
    } finally {
      // Sends refused busy while the engine rewound may go now, whatever
      // the rewind's outcome; no turn event says the Session is free.
      deps.threadInbox?.nudge(threadId);
    }
  });

  app.get('/session-board/projects/:projectSlug', async (c) => {
    try {
      const data = await orchestrationService.listProjectSessionBoard(
        param(c, 'projectSlug'),
        readAuthorityFor(c),
      );
      return c.json({ success: true, data });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post(
    '/sessions/:threadId/lifecycle',
    validate(sessionTransitionSchema),
    async (c) => {
      // Moving a chat on the board changes it: the change rule decides.
      if (!mayChangeTurnSession(c))
        return c.json({ success: false, error: 'Session not found' }, 404);
      try {
        const body = getBody(c);
        const data = await orchestrationService.sessionLifecycles.transition({
          threadId: param(c, 'threadId'),
          authority: readAuthorityFor(c),
          to: body.state,
          reason: body.reason ?? 'manual_update',
          source: 'user_action',
          message: body.message,
        });
        return c.json({ success: true, data });
      } catch (error) {
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    },
  );

  app.get('/runs', async (c) => {
    const data = await orchestrationService.listAgentRuns(readAuthorityFor(c));
    return c.json({ success: true, data });
  });

  app.get('/runs/:runId', async (c) => {
    const data = await orchestrationService.readAgentRun(
      param(c, 'runId'),
      readAuthorityFor(c),
    );
    if (!data) {
      return c.json({ success: false, error: 'Run not found' }, 404);
    }
    return c.json({ success: true, data });
  });

  app.get('/commands/receipts', async (c) => {
    const threadId = c.req.query('threadId');
    const data = orchestrationService.listCommandReceipts(
      readAuthorityFor(c),
      threadId,
    );
    return c.json({ success: true, data });
  });

  app.get('/commands/receipts/:commandId', async (c) => {
    const data = orchestrationService.readCommandReceipt(
      param(c, 'commandId'),
      readAuthorityFor(c),
    );
    if (!data) {
      return c.json(
        { success: false, error: 'Command receipt not found' },
        404,
      );
    }
    return c.json({ success: true, data });
  });

  // Session -> Flow run binding; evidence/exception calls then go through
  // the existing /api/projects/:slug/flow routes with the resolved run id.
  app.get('/sessions/:threadId/flow-run', async (c) => {
    try {
      const data = await orchestrationService.readSessionFlowRun(
        param(c, 'threadId'),
        readAuthorityFor(c),
      );
      if (!data) {
        return c.json(
          { success: false, error: 'No Flow run bound to session' },
          404,
        );
      }
      return c.json({ success: true, data });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  // archive#2802: a thread's recorded turn checkpoints (read-only; the only
  // route this slice ships). Serves the Station-home index annotated with
  // live object verification (checkpoint-read.ts) — it reads the recorded
  // repo only to verify checkpoint objects exist, never to enumerate
  // anything beyond the thread's own refs. Session read authority gates the
  // thread id exactly as the flow-run route above does, so checkpoint
  // metadata cannot be enumerated cross-user by guessing thread ids.
  const mayReviewTurnPatch = (
    c: PrincipalResolutionContext,
    threadId: string,
  ) => {
    const identity = mutationIdentity(c);
    return (
      deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
      orchestrationService.canUserMutateSession(
        threadId,
        identity.userId,
        identity.tenant,
        isNarrowedDeviceRequest(c.req.raw),
      ) &&
      orchestrationService.canUserReadSession(threadId, readAuthorityFor(c)) &&
      orchestrationService.hasPersistedSession(threadId)
    );
  };
  const missingTurnPatchSession = (c: Context) =>
    c.json({ success: false, error: 'Session not found' }, 404);
  app.get('/sessions/:threadId/checkpoints', async (c) => {
    if (!deps.listThreadCheckpoints) {
      return c.json(
        { success: false, error: 'Workspace checkpoints are unavailable' },
        503,
      );
    }
    const threadId = param(c, 'threadId');
    if (
      !orchestrationService.canUserReadSession(threadId, readAuthorityFor(c))
    ) {
      return c.json({ success: false, error: 'Session not found' }, 404);
    }
    const diffTurn = c.req.query('diff');
    if (diffTurn !== undefined) {
      const identity = mutationIdentity(c);
      const canReadDiff = () =>
        deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
        orchestrationService.canUserEndSession(
          threadId,
          identity.userId,
          identity.tenant,
          isNarrowedDeviceRequest(c.req.raw),
        );
      if (!canReadDiff())
        return c.json({ success: false, error: 'Session not found' }, 404);
      if (!deps.readTurnCheckpointDiff)
        return c.json(
          { success: false, error: 'Turn diff is unavailable' },
          404,
        );
      if (!diffTurn || diffTurn.length > 512)
        return c.json({ success: false, error: 'Invalid turn' }, 400);
      try {
        if (c.req.query('review') === '1' && deps.turnPatchComments) {
          c.header('Cache-Control', 'private, no-store');
          const { store, readPatch, requirePreview } = deps.turnPatchComments;
          const observed = await readPatch({ threadId, turnId: diffTurn });
          if (!mayReviewTurnPatch(c, threadId))
            return missingTurnPatchSession(c);
          requirePreview();
          const tenantId = getTenantRequestContext(c.req.raw)?.tenantId ?? null;
          const comments = store.list(
            { tenantId, threadId, turnId: diffTurn },
            observed.revision,
          );
          return c.json({ success: true, data: { ...observed, comments } });
        }
        const patch = await deps.readTurnCheckpointDiff({
          threadId,
          turnId: diffTurn,
        });
        if (
          !canReadDiff() ||
          !orchestrationService.canUserReadSession(
            threadId,
            readAuthorityFor(c),
          )
        )
          return c.json({ success: false, error: 'Session not found' }, 404);
        return c.json({ success: true, data: { patch } });
      } catch (error) {
        if (error instanceof FeaturePreviewDisabledError)
          return c.json(error.refusal, 404);
        return c.json(
          { success: false, error: 'Turn diff is unavailable' },
          409,
        );
      }
    }
    return c.json({
      success: true,
      data: await deps.listThreadCheckpoints(threadId),
    });
  });

  app.post('/sessions/:threadId/checkpoints/:turnId/comments', async (c) => {
    const threadId = param(c, 'threadId');
    const turnId = param(c, 'turnId');
    const review = deps.turnPatchComments;
    if (!review || !mayReviewTurnPatch(c, threadId))
      return missingTurnPatchSession(c);
    const parsed = z
      .object({
        revision: z.string().regex(/^[a-f0-9]{64}$/),
        filePath: z.string().min(1).max(4096),
        side: z.enum(['additions', 'deletions']),
        lineNumber: z.number().int().positive(),
        body: z.string().trim().min(1).max(2000),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !turnId || turnId.length > 512)
      return c.json({ success: false, error: 'Invalid patch comment' }, 400);
    try {
      const observed = await review.readPatch({ threadId, turnId });
      const authorId = mutationIdentity(c).userId;
      const tenantId = getTenantRequestContext(c.req.raw)?.tenantId ?? null;
      const comment = await review.store.create(
        { tenantId, threadId, turnId },
        observed,
        parsed.data,
        authorId,
        () => {
          review.requirePreview();
          return mayReviewTurnPatch(c, threadId);
        },
      );
      if (!mayReviewTurnPatch(c, threadId)) return missingTurnPatchSession(c);
      if (!comment)
        return c.json(
          { success: false, error: 'Patch line is unavailable' },
          409,
        );
      return c.json({ success: true, data: comment }, 201);
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404);
      return c.json(
        { success: false, error: 'Patch comment is unavailable' },
        409,
      );
    }
  });

  app.post(
    '/sessions/:threadId/checkpoints/:turnId/restore-preview',
    async (c) => {
      if (!deps.previewThreadCheckpointRestore)
        return c.json(
          { success: false, error: 'Workspace restore preview is unavailable' },
          503,
        );
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
        return c.json({ success: false, error: 'Session not found' }, 404);
      const threadId = param(c, 'threadId');
      const identity = mutationIdentity(c);
      if (
        !orchestrationService.canUserMutateSession(
          threadId,
          identity.userId,
          identity.tenant,
          isNarrowedDeviceRequest(c.req.raw),
        )
      )
        return changeRefused(c, threadId);
      const body = await c.req.json().catch(() => ({}));
      const parsed = z
        .object({
          phase: z.enum(['baseline', 'settle', 'undo']).default('settle'),
        })
        .safeParse(body);
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Invalid restore preview' },
          400,
        );
      try {
        return c.json({
          success: true,
          data: await deps.previewThreadCheckpointRestore({
            threadId,
            turnId: param(c, 'turnId'),
            phase: parsed.data.phase,
            ownerKey: identity.ownerKey,
          }),
        });
      } catch (error) {
        if (error instanceof FeaturePreviewDisabledError)
          return c.json(error.refusal, 404);
        return c.json(
          {
            success: false,
            error: 'Workspace restore preview failed',
            reason: checkpointRestoreReason(error),
          },
          409,
        );
      }
    },
  );

  app.post('/sessions/:threadId/checkpoints/:turnId/restore', async (c) => {
    if (!deps.restoreThreadCheckpoint)
      return c.json(
        {
          success: false,
          error: 'Workspace checkpoint restore is unavailable',
        },
        503,
      );
    const threadId = param(c, 'threadId');
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json({ success: false, error: 'Session not found' }, 404);
    const identity = mutationIdentity(c);
    if (
      !orchestrationService.canUserMutateSession(
        threadId,
        identity.userId,
        identity.tenant,
        isNarrowedDeviceRequest(c.req.raw),
      )
    )
      return changeRefused(c, threadId);
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        confirmed: z.literal(true),
        previewId: z.string().uuid(),
        expectedCurrentTreeSha: z.string().regex(/^[0-9a-f]{40,64}$/),
      })
      .safeParse(body);
    if (!parsed.success)
      return c.json(
        {
          success: false,
          error:
            'A current restore preview and explicit confirmation are required',
        },
        400,
      );
    try {
      return c.json({
        success: true,
        data: await deps.restoreThreadCheckpoint({
          threadId,
          turnId: param(c, 'turnId'),
          ownerKey: identity.ownerKey,
          isAuthorized: () =>
            deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
            orchestrationService.canUserMutateSession(
              threadId,
              identity.userId,
              identity.tenant,
              isNarrowedDeviceRequest(c.req.raw),
            ),
          ...parsed.data,
        }),
      });
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404);
      const reason = checkpointRestoreReason(error);
      const status =
        reason === 'checkpoint_missing' || reason === 'checkpoint_pruned'
          ? 404
          : 409;
      return c.json(
        {
          success: false,
          error: 'Workspace checkpoint restore failed',
          reason,
        },
        status,
      );
    }
  });

  app.get('/sessions/:threadId/checkpoint-restores', (c) => {
    if (!deps.listCheckpointRestoreEvents)
      return c.json(
        {
          success: false,
          error: 'Workspace checkpoint restore audit is unavailable',
        },
        503,
      );
    const threadId = param(c, 'threadId');
    if (!orchestrationService.canUserReadSession(threadId, readAuthorityFor(c)))
      return c.json({ success: false, error: 'Session not found' }, 404);
    return c.json({
      success: true,
      data: deps.listCheckpointRestoreEvents(threadId),
    });
  });

  // #3157: the chat banner for a Session that stopped on a provider usage
  // limit. The read answers with the recovery projection alone (never the
  // Session's event list). Resume now and Cancel auto-resume are the person's
  // own act on their own Session: the request principal must be current and
  // own the Session, as for a checkpoint restore. No station-control tool maps
  // these routes, so the central guard refuses an agent's internal token.
  app.get('/sessions/:threadId/usage-limit', async (c) => {
    const threadId = param(c, 'threadId');
    if (!orchestrationService.canUserReadSession(threadId, readAuthorityFor(c)))
      return c.json({ success: false, error: 'Session not found' }, 404);
    return c.json({
      success: true,
      data: {
        recovery: await orchestrationService.readUsageLimitRecovery(threadId),
      },
    });
  });

  // `resume-at-reset` and `hold`: the person's choice, on this one stop, of
  // what happens at the reset ("Resume at <reset>" / "Don't resume"), in
  // place of the auto-resume setting. They send nothing now.
  for (const action of [
    'resume',
    'cancel',
    'resume-at-reset',
    'hold',
  ] as const) {
    app.post(`/sessions/:threadId/usage-limit/${action}`, async (c) => {
      const threadId = param(c, 'threadId');
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
        return c.json({ success: false, error: 'Session not found' }, 404);
      const identity = mutationIdentity(c);
      if (
        !(action === 'cancel' || action === 'hold'
          ? orchestrationService.canUserEndSession(
              threadId,
              identity.userId,
              identity.tenant,
              isNarrowedDeviceRequest(c.req.raw),
            )
          : orchestrationService.canUserMutateSession(
              threadId,
              identity.userId,
              identity.tenant,
              isNarrowedDeviceRequest(c.req.raw),
            ))
      )
        return changeRefused(c, threadId);
      return c.json({
        success: true,
        data: await orchestrationService.actOnUsageLimitRecovery(
          threadId,
          action,
        ),
      });
    });
  }

  // "Continue on <label>": the enrolled credential profiles a waiting
  // usage-limit stop may continue on, and the person's choice of one. These
  // list and switch this Station's accounts, so their pairing scope is the
  // credential-management tier, not the Session family's.
  app.get('/sessions/:threadId/usage-limit/continue-on', async (c) => {
    const threadId = param(c, 'threadId');
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json({ success: false, error: 'Session not found' }, 404);
    const identity = mutationIdentity(c);
    if (
      !orchestrationService.canUserMutateSession(
        threadId,
        identity.userId,
        identity.tenant,
        isNarrowedDeviceRequest(c.req.raw),
      )
    )
      return changeRefused(c, threadId);
    return c.json({
      success: true,
      data: (await orchestrationService.readUsageLimitContinueOn(
        threadId,
      )) satisfies UsageLimitContinueOnOptions,
    });
  });

  app.post(
    '/sessions/:threadId/usage-limit/continue-on',
    validate(usageLimitContinueOnRequestSchema),
    async (c) => {
      const threadId = param(c, 'threadId');
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
        return c.json({ success: false, error: 'Session not found' }, 404);
      const identity = mutationIdentity(c);
      if (
        !orchestrationService.canUserMutateSession(
          threadId,
          identity.userId,
          identity.tenant,
          isNarrowedDeviceRequest(c.req.raw),
        )
      )
        return changeRefused(c, threadId);
      const { profileRef, stopId } = getBody(c) as {
        profileRef: string;
        stopId: string;
      };
      return c.json({
        success: true,
        data: await orchestrationService.actOnUsageLimitRecovery(
          threadId,
          'continue-on',
          { profileRef, stopId },
        ),
      });
    },
  );

  // Session -> Builder run join (archive#189 S4). A separate route from
  // `/flow-run` on purpose: the two runs have independent lifecycles, and a
  // session commonly has one and not the other. 404 means "no Builder run
  // could be joined AND there was nothing to disclose about why" — the
  // resolver returns a body whenever the absence itself is the finding.
  app.get('/sessions/:threadId/builder-run', async (c) => {
    try {
      const data = await orchestrationService.readSessionBuilderRun(
        param(c, 'threadId'),
        readAuthorityFor(c),
      );
      if (!data) {
        return c.json(
          { success: false, error: 'No Builder run joined to session' },
          404,
        );
      }
      return c.json({ success: true, data });
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.get('/sessions/:threadId/events', async (c) => {
    const detail = await orchestrationService.readSession(
      param(c, 'threadId'),
      readAuthorityFor(c),
    );
    if (!detail) {
      return c.json({ success: false, error: 'Session not found' }, 404);
    }
    return c.json({
      success: true,
      data: detail.events.map(projectEventsFor(c)),
    });
  });

  app.get('/sessions/:threadId/event-page', async (c) => {
    if (heldSessionRead(c)) return automationChatHeldReadRefusal(c);
    const parsed = sessionEventPageQuerySchema.safeParse({
      afterSequence: c.req.query('afterSequence'),
      limit: c.req.query('limit'),
    });
    if (!parsed.success) {
      return c.json(
        { success: false, error: 'Invalid event page cursor or limit' },
        400,
      );
    }
    const data = await orchestrationService.readSessionEventPage(
      param(c, 'threadId'),
      {
        ...parsed.data,
        authority: readAuthorityFor(c),
      },
    );
    if (!data) {
      return c.json({ success: false, error: 'Session not found' }, 404);
    }
    return c.json({ success: true, data: projectEventPage(c, data) });
  });

  app.get('/sessions/:threadId/event-window', async (c) => {
    if (heldSessionRead(c)) return automationChatHeldReadRefusal(c);
    const parsed = sessionEventWindowQuerySchema.safeParse({
      cursor: c.req.query('cursor'),
      direction: c.req.query('direction'),
      turnLimit: c.req.query('turnLimit'),
    });
    if (!parsed.success)
      return c.json({ success: false, error: 'Invalid event window' }, 400);
    const data = await orchestrationService.readSessionEventWindow(
      param(c, 'threadId'),
      { ...parsed.data, authority: readAuthorityFor(c) },
    );
    if (!data)
      return c.json({ success: false, error: 'Session not found' }, 404);
    return c.json({ success: true, data: projectEventPage(c, data) });
  });

  /**
   * docs/design/event-content-spill.md: the full value behind a runtime
   * event's out-of-line content reference, as its raw body (a string as
   * text, a subtree as JSON) with no JSON-in-JSON escaping. Authorized like
   * the window read that delivered the reference, so it works in hosted
   * mode under the same tenant scope and for paired devices. `maxChars`
   * returns a prefix for bounded readers, marked incomplete.
   */
  app.get('/sessions/:threadId/content/:ref', (c) => {
    c.header('Cache-Control', 'private, no-store');
    const threadId = param(c, 'threadId');
    const digest = param(c, 'ref');
    const maxCharsQuery = c.req.query('maxChars');
    const maxChars =
      maxCharsQuery === undefined ? undefined : Number(maxCharsQuery);
    if (
      !isRuntimeEventContentDigest(digest) ||
      (maxChars !== undefined &&
        (!Number.isSafeInteger(maxChars) || maxChars < 1))
    )
      return c.json(
        { success: false, error: 'Invalid content reference' },
        400,
      );
    const found = orchestrationService.readEventContent(
      threadId,
      digest,
      readAuthorityFor(c),
    );
    if (!found)
      return c.json({ success: false, error: 'Content not found' }, 404);
    const complete = maxChars === undefined || found.body.length <= maxChars;
    c.header('X-Station-Content-Kind', found.kind);
    c.header('X-Station-Content-Bytes', String(found.bytes));
    c.header('X-Station-Content-Complete', complete ? 'true' : 'false');
    c.header(
      'Content-Type',
      found.kind === 'string' || !complete
        ? 'text/plain; charset=utf-8'
        : 'application/json; charset=utf-8',
    );
    const prefix = complete
      ? found.body
      : found.body.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, '');
    return c.body(prefix);
  });

  /**
   * docs/design/event-content-spill.md: what an allow of this request must
   * load and the viewed-content digest the gate will check, as the server
   * defines them (the request and the tool calls bound to it). Authorized
   * like the window read.
   */
  app.get('/sessions/:threadId/requests/:requestId/content-binding', (c) => {
    c.header('Cache-Control', 'private, no-store');
    const binding = orchestrationService.readApprovalContentBinding(
      param(c, 'threadId'),
      param(c, 'requestId'),
      readAuthorityFor(c),
    );
    if (
      !binding ||
      (!canAnswerLogInChat(c) &&
        approvalEventForViewer(binding.request, false) !== binding.request)
    )
      return c.json({ success: false, error: 'Request not found' }, 404);
    return c.json({
      success: true,
      data: {
        ...binding,
        request: projectEventsFor(c)(binding.request),
      },
    });
  });

  app.get('/conversations/:conversationId/event-window', async (c) => {
    const parsed = sessionEventWindowQuerySchema.safeParse({
      cursor: c.req.query('cursor'),
      direction: c.req.query('direction'),
      turnLimit: c.req.query('turnLimit'),
    });
    if (!parsed.success)
      return c.json({ success: false, error: 'Invalid event window' }, 400);
    const data = await orchestrationService.readConversationEventWindow(
      param(c, 'conversationId'),
      { ...parsed.data, authority: readAuthorityFor(c) },
    );
    if (!data)
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    const eligibility = deps.memoryContinuation?.continuationEligibility(
      param(c, 'conversationId'),
    );
    return c.json({
      success: true,
      data: {
        ...projectEventPage(c, data),
        ...(eligibility
          ? {
              memoryContinuation: {
                ...eligibility,
                eligible:
                  eligibility.eligible &&
                  deps.mayRequestMemoryContinuation?.(
                    c.req.raw,
                    param(c, 'conversationId'),
                  ) === true &&
                  deps.threadInbox?.mayContinue(
                    param(c, 'conversationId'),
                    resolveDispatchActor(deps, c).userId,
                  ) === true,
              },
            }
          : {}),
      },
    });
  });

  /**
   * A conversation's usage tree: its own turns, each child (engine subagent
   * or delegated task) with how its usage relates to the parent, and a
   * roll-up total marked partial where it leaves something out. Authorized
   * like the conversation's other session reads; a tree past its bound is
   * refused (422), never cut.
   */
  app.get('/conversations/:conversationId/usage-tree', (c) => {
    c.header('Cache-Control', 'private, no-store');
    const unavailable = () =>
      c.json({ success: false, error: 'Conversation usage unavailable' }, 404);
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return unavailable();
    const outcome = orchestrationService.readThreadUsageTree(
      param(c, 'conversationId'),
      readAuthorityFor(c),
    );
    if (outcome.status === 'not-found') return unavailable();
    if (outcome.status === 'too-large')
      return c.json(
        {
          success: false,
          error: `This conversation's usage tree is past its ${outcome.limit} limit (${outcome.max}).`,
        },
        422,
      );
    return c.json({ success: true, data: outcome.tree });
  });

  // Native-SDK chat refresh: the persisted events projected into conversation
  // messages (same shape ACP/internal return), via the shared projection.
  const sessionOutputsUnavailable = (
    c: Context,
    status: 404 | 503 = 404,
    code?: 'session-output-changed' | 'session-output-folder-gone',
  ) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      {
        success: false,
        error: 'Session outputs unavailable',
        ...(code ? { code } : {}),
      },
      status,
    );
  };
  app.get('/sessions/:threadId/outputs', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const parsed = sessionOutputsQuerySchema.safeParse({
      cursor: c.req.query('cursor'),
      limit: c.req.query('limit'),
    });
    if (!parsed.success || deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return sessionOutputsUnavailable(c);
    const sessionId = param(c, 'threadId');
    const authority = readAuthorityFor(c);
    if (!orchestrationService.canUserReadSession(sessionId, authority))
      return sessionOutputsUnavailable(c);
    const outcome = await orchestrationService.sessionOutputs?.list({
      sessionId,
      authority,
      ...parsed.data,
      current: () =>
        deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
        orchestrationService.canUserReadSession(sessionId, authority),
    });
    if (outcome?.status === 'unavailable')
      return sessionOutputsUnavailable(c, 503);
    if (outcome?.status !== 'found') return sessionOutputsUnavailable(c);
    if (
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.canUserReadSession(sessionId, authority)
    )
      return sessionOutputsUnavailable(c);
    return c.json({ success: true, data: outcome.page });
  });
  app.post(
    '/sessions/:threadId/outputs/:eventId/inspect',
    validate(sessionOutputInspectSchema),
    async (c) => {
      c.header('Cache-Control', 'private, no-store');
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
        return sessionOutputsUnavailable(c);
      const sessionId = param(c, 'threadId');
      const authority = readAuthorityFor(c);
      if (!orchestrationService.canUserReadSession(sessionId, authority))
        return sessionOutputsUnavailable(c);
      const outcome = await orchestrationService.sessionOutputs?.inspect({
        sessionId,
        eventId: param(c, 'eventId'),
        authority,
        current: () =>
          deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
          orchestrationService.canUserReadSession(sessionId, authority),
      });
      if (outcome?.status === 'unavailable')
        return sessionOutputsUnavailable(
          c,
          503,
          outcome.changed
            ? 'session-output-changed'
            : outcome.folderGone && 'session-output-folder-gone',
        );
      if (outcome?.status !== 'found') return sessionOutputsUnavailable(c);
      if (
        deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
        !orchestrationService.canUserReadSession(sessionId, authority)
      )
        return sessionOutputsUnavailable(c);
      return c.json({ success: true, data: outcome.inspection });
    },
  );
  /**
   * #3163: one engine subagent's own transcript, read-only and paged. The
   * client names the reporting session and the child; the server resolves
   * the transcript from that session's persisted child-work facts, so no
   * path crosses this route. Authorized exactly as the session's outputs.
   */
  app.get('/sessions/:threadId/child-work/:childId/transcript', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const unavailable = (status: 404 | 503 = 404) =>
      c.json({ success: false, error: 'Child transcript unavailable' }, status);
    const parsed = childWorkTranscriptQuerySchema.safeParse({
      offset: c.req.query('offset'),
      limit: c.req.query('limit'),
      tail: c.req.query('tail'),
    });
    if (!parsed.success)
      return c.json({ success: false, error: 'Invalid transcript page' }, 400);
    if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return unavailable();
    const threadId = param(c, 'threadId');
    const authority = readAuthorityFor(c);
    if (!orchestrationService.canUserReadSession(threadId, authority))
      return unavailable();
    const outcome = await orchestrationService.childWorkTranscripts.read({
      threadId,
      childId: param(c, 'childId'),
      offset: parsed.data.offset,
      limit: parsed.data.limit,
      tail: parsed.data.tail === '1',
      authority,
    });
    if (outcome.status === 'unavailable') return unavailable(503);
    if (outcome.status !== 'found') return unavailable();
    // Authority can change while the engine's transcript is read.
    if (
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.canUserReadSession(threadId, authority)
    )
      return unavailable();
    return c.json({ success: true, data: outcome.page });
  });
  app.get('/sessions/:threadId/child-work/:childId/instructions', (c) => {
    c.header('Cache-Control', 'private, no-store');
    const unavailable = () =>
      c.json({ success: false, error: 'Child instructions unavailable' }, 404);
    const offsetText = c.req.query('offset') ?? '0';
    const limitText = c.req.query('limit') ?? '10';
    if (!/^\d{1,8}$/.test(offsetText) || !/^\d{1,2}$/.test(limitText))
      return c.json({ success: false, error: 'Invalid instruction page' }, 400);
    const offset = Number(offsetText);
    const limit = Number(limitText);
    if (limit < 1 || limit > 10 || offset > 1_000_000)
      return c.json({ success: false, error: 'Invalid instruction page' }, 400);
    const threadId = param(c, 'threadId');
    const childId = param(c, 'childId');
    const authority = readAuthorityFor(c);
    if (
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.childWorkTranscripts.ownsChild({
        threadId,
        childId,
        authority,
      })
    )
      return unavailable();
    const page = orchestrationService.readChildSteerInstructions(
      threadId,
      childId,
      offset,
      limit,
    );
    if (
      !page ||
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.childWorkTranscripts.ownsChild({
        threadId,
        childId,
        authority,
      })
    )
      return unavailable();
    return c.json({ success: true, data: page });
  });
  const sessionInventoryUnavailable = (c: Context, status: 404 | 503 = 404) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      { success: false, error: 'Session inventory unavailable' },
      status,
    );
  };
  app.get('/sessions/:threadId/inventory', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const parsed = sessionInventoryQuerySchema.safeParse({
      scope: c.req.query('scope'),
      turnId: c.req.query('turnId'),
    });
    if (!parsed.success || deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return sessionInventoryUnavailable(c);
    const sessionId = param(c, 'threadId');
    const authority = readAuthorityFor(c);
    if (!orchestrationService.canUserReadSession(sessionId, authority))
      return sessionInventoryUnavailable(c);
    const scope =
      parsed.data.scope === 'current-answer'
        ? {
            kind: 'current-answer' as const,
            sessionId,
            turnId: parsed.data.turnId!,
          }
        : { kind: 'whole-session' as const, sessionId };
    const outcome = await deps.sessionInventory?.read({
      scope,
      clientProtocol: (() => {
        const value = readClientProtocolHeader(
          c.req.header(CLIENT_PROTOCOL_HEADER),
        );
        return value.kind === 'declared' ? value.protocol : 1;
      })(),
      authority,
      current: () =>
        deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
        orchestrationService.canUserReadSession(sessionId, authority),
    });
    if (!outcome || outcome.status === 'unavailable')
      return sessionInventoryUnavailable(c, 503);
    if (
      outcome.status !== 'found' ||
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.canUserReadSession(sessionId, authority)
    )
      return sessionInventoryUnavailable(c);
    return c.json({ success: true, data: outcome.projection });
  });
  // App reads mint an opaque occurrence before any owner I/O.  This separate
  // POST family intentionally has no GET cache semantics and never accepts a
  // caller-supplied EventStore cursor.
  app.post('/sessions/:threadId/inventory/app-read', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    let occurrenceId: string | undefined;
    const request = c.req.raw;
    const sessionId = param(c, 'threadId');
    const authority = readAuthorityFor(c);
    const callerBinding = deps.callerBindingForRequest?.(request);
    try {
      const negotiated = parseStationSessionInventoryMcpNegotiatedInput(
        await c.req.json(),
      );
      const parsed = negotiated?.input;
      if (
        !parsed ||
        !callerBinding ||
        !deps.sessionInventoryAppRead ||
        parsed.scope.sessionId !== sessionId ||
        parsed.scope.kind === 'kept-in-task'
      )
        return sessionInventoryUnavailable(c, 503);
      const outcome =
        parsed.operation === 'open'
          ? await deps.sessionInventoryAppRead.open({
              version: negotiated!.version,
              scope: parsed.scope,
              routeFamily: 'orchestration',
              callerBinding,
              authority,
              request,
            })
          : await deps.sessionInventoryAppRead.page({
              version: negotiated!.version,
              scope: parsed.scope,
              routeFamily: 'orchestration',
              occurrenceId: parsed.occurrenceId,
              groupId: parsed.groupId,
              continuationToken: parsed.continuationToken,
              callerBinding,
              authority,
              request,
            });
      if (outcome.status !== 'available')
        return sessionInventoryUnavailable(c, 503);
      occurrenceId = outcome.occurrenceId;
      if (
        deps.isRequestPrincipalCurrent?.(request) !== true ||
        !orchestrationService.canUserReadSession(sessionId, authority)
      ) {
        deps.sessionInventoryAppRead.revoke({
          scope: parsed.scope,
          routeFamily: 'orchestration',
          callerBinding,
          occurrenceId,
        });
        return sessionInventoryUnavailable(c, 503);
      }
      return c.json({
        success: true,
        data: outcome.data,
        meta: {
          [negotiated!.version === STATION_SESSION_INVENTORY_MCP_V2_VERSION
            ? 'station.session-inventory-app/v2'
            : 'station.session-inventory-app/v1']: {
            occurrenceId,
            continuations: outcome.continuations,
          },
        },
      });
    } catch {
      if (occurrenceId && callerBinding) {
        try {
          deps.sessionInventoryAppRead?.revoke({
            routeFamily: 'orchestration',
            callerBinding,
            occurrenceId,
          });
        } catch {
          // Preserve an opaque outward failure if best-effort teardown fails.
        }
      }
      return sessionInventoryUnavailable(c, 503);
    }
  });
  app.delete('/sessions/:threadId/inventory/app-read', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const callerBinding = deps.callerBindingForRequest?.(c.req.raw);
    try {
      const body = z
        .object({ occurrenceId: z.string().regex(/^[A-Za-z0-9_-]{24,128}$/) })
        .strict()
        .safeParse(await c.req.json());
      if (!body.success || !callerBinding || !deps.sessionInventoryAppRead)
        return sessionInventoryUnavailable(c, 503);
      // A revoke cannot reveal whether the occurrence existed. Route-family
      // and caller bindings still prevent a direct Session route from
      // consuming a kept-in-task occurrence.
      deps.sessionInventoryAppRead.revoke({
        routeFamily: 'orchestration',
        callerBinding,
        occurrenceId: body.data.occurrenceId,
      });
      return c.json({ success: true });
    } catch {
      return sessionInventoryUnavailable(c, 503);
    }
  });
  app.get('/sessions/:threadId/inventory/groups/:groupId', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const parsed = sessionInventoryPageQuerySchema.safeParse({
      scope: c.req.query('scope'),
      turnId: c.req.query('turnId'),
      continuation: c.req.query('continuation'),
    });
    const groupId = param(c, 'groupId');
    if (
      !parsed.success ||
      !SESSION_INVENTORY_CURRENT_GROUP_IDS.includes(
        groupId as (typeof SESSION_INVENTORY_CURRENT_GROUP_IDS)[number],
      ) ||
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true
    )
      return sessionInventoryUnavailable(c);
    const sessionId = param(c, 'threadId');
    const authority = readAuthorityFor(c);
    if (!orchestrationService.canUserReadSession(sessionId, authority))
      return sessionInventoryUnavailable(c);
    const scope =
      parsed.data.scope === 'current-answer'
        ? {
            kind: 'current-answer' as const,
            sessionId,
            turnId: parsed.data.turnId!,
          }
        : { kind: 'whole-session' as const, sessionId };
    const outcome = await deps.sessionInventory?.page({
      scope,
      clientProtocol: (() => {
        const value = readClientProtocolHeader(
          c.req.header(CLIENT_PROTOCOL_HEADER),
        );
        return value.kind === 'declared' ? value.protocol : 1;
      })(),
      groupId:
        groupId as import('@kontourai/station-contracts/session-inventory').SessionInventoryV2GroupId,
      continuation: parsed.data.continuation,
      authority,
      current: () =>
        deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
        orchestrationService.canUserReadSession(sessionId, authority),
    });
    if (!outcome || outcome.status === 'unavailable')
      return sessionInventoryUnavailable(c, 503);
    if (
      outcome.status !== 'found' ||
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.canUserReadSession(sessionId, authority)
    )
      return sessionInventoryUnavailable(c);
    return c.json({ success: true, data: outcome.page });
  });
  app.get('/sessions/:threadId/messages', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const outcome = await orchestrationService.sessionQueries.read(
      { type: 'conversation', threadId: param(c, 'threadId') },
      readAuthorityFor(c),
    );
    if (outcome.status === 'unavailable') {
      return c.json(
        { success: false, error: 'Session messages unavailable' },
        503,
      );
    }
    const data =
      outcome.status === 'found'
        ? approvalMessagesForViewer(outcome.messages, canAnswerLogInChat(c))
        : [];
    return c.json({ success: true, data });
  });

  // An answer is addressed by the Session/turn tuple, never by transcript
  // position. The query Module owns both reauthorization and the one ordered
  // event replay, so a denied or missing answer is the same public 404.
  app.get('/sessions/:threadId/turns/:turnId/quote-source', async (c) => {
    const sessionId = param(c, 'threadId');
    const turnId = param(c, 'turnId');
    if (sessionId.length > 1024 || turnId.length > 1024)
      return c.json({ success: false, error: 'Quote source unavailable' }, 404);
    const authority = readAuthorityFor(c);
    const current = () =>
      deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
      orchestrationService.canUserReadSession(sessionId, authority);
    const missing = () =>
      c.json({ success: false, error: 'Quote source unavailable' }, 404);
    if (!current()) return missing();
    const outcome = await orchestrationService.sessionQueries.readAssistantTurn(
      { type: 'assistant-turn', threadId: sessionId, turnId },
      authority,
    );
    if (!current()) return missing();
    if (outcome.status === 'unavailable')
      return c.json({ success: false, error: 'Quote source unavailable' }, 503);
    if (
      outcome.status !== 'found' ||
      outcome.sessionId !== sessionId ||
      outcome.turnId !== turnId
    )
      return missing();
    const text = outcome.message.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n');
    if (!text || Buffer.byteLength(text, 'utf8') > QUOTE_SOURCE_MAX_BYTES)
      return c.json(
        { success: false, error: 'Quote source exceeds the bounded text view' },
        413,
      );
    const data: OrchestrationQuoteSource = {
      version: 1,
      sessionId,
      turnId,
      messageId: outcome.message.id,
      text,
      revision: createHash('sha256').update(text).digest('hex'),
    };
    c.header('Cache-Control', 'private, no-store');
    return c.json({ success: true, data });
  });

  app.get('/sessions/:threadId/turns/:turnId', async (c) => {
    const outcome = await orchestrationService.sessionQueries.readAssistantTurn(
      {
        type: 'assistant-turn',
        threadId: param(c, 'threadId'),
        turnId: param(c, 'turnId'),
      },
      readAuthorityFor(c),
    );
    if (outcome.status === 'unavailable') {
      return c.json(
        { success: false, error: 'Assistant answer unavailable' },
        503,
      );
    }
    if (outcome.status !== 'found') {
      return c.json(
        { success: false, error: 'Assistant answer not found' },
        404,
      );
    }
    return c.json({ success: true, data: outcome });
  });

  app.get('/sessions/:threadId/inputs/:eventId', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const threadId = param(c, 'threadId');
    const eventId = param(c, 'eventId');
    const turnId = c.req.query('turnId');
    const unavailable = (status: 404 | 503 = 404) =>
      c.json({ success: false, error: 'Input unavailable' }, status);
    if (
      !servesSessionInventoryInputRead({
        hosted: deps.hostedTenantRegistry !== undefined,
      }) ||
      !boundedToolResultId(threadId) ||
      !boundedToolResultId(eventId) ||
      !turnId ||
      !boundedToolResultId(turnId) ||
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true
    )
      return unavailable();
    const authority = readAuthorityFor(c);
    if (!orchestrationService.canUserReadSession(threadId, authority))
      return unavailable();
    try {
      const outcome = await orchestrationService.sessionQueries.readUserInput(
        { type: 'user-input', threadId, eventId },
        authority,
      );
      if (outcome.status === 'unavailable') return unavailable(503);
      if (
        outcome.status !== 'found' ||
        outcome.sessionId !== threadId ||
        outcome.eventId !== eventId ||
        outcome.turnId !== turnId ||
        deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
        !orchestrationService.canUserReadSession(threadId, authority)
      )
        return unavailable();
      const data = {
        sessionId: threadId,
        eventId,
        turnId,
        input: outcome.input,
      };
      if (Buffer.byteLength(JSON.stringify(data)) > 262_144)
        return unavailable(503);
      return c.json({ success: true, data });
    } catch {
      return unavailable(503);
    }
  });

  app.get('/sessions/:threadId/tool-results/:eventId', async (c) => {
    const threadId = param(c, 'threadId');
    const eventId = param(c, 'eventId');
    // Hosted storage has no tenant-scoped point-read owner. Never fall
    // through to the personal owner merely because a tuple is well formed.
    if (
      deps.hostedTenantRegistry !== undefined ||
      !boundedToolResultId(threadId) ||
      !boundedToolResultId(eventId)
    ) {
      return toolResultUnavailable(c);
    }
    try {
      // A missing current-principal guard is deliberately deny-by-default.
      if (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
        return toolResultUnavailable(c);
      const authority = readAuthorityFor(c);
      if (!orchestrationService.canUserReadSession(threadId, authority))
        return toolResultUnavailable(c);
      const outcome =
        await orchestrationService.sessionQueries.readToolResult?.(
          { type: 'tool-result', threadId, eventId },
          authority,
        );
      if (outcome?.status === 'unavailable')
        return toolResultUnavailable(c, 503);
      if (
        outcome?.status !== 'found' ||
        outcome.sessionId !== threadId ||
        outcome.eventId !== eventId ||
        outcome.result.resultId !== eventId
      ) {
        return toolResultUnavailable(c);
      }
      // The final checks are synchronous and adjacent to publication. A
      // revocation during owner I/O therefore withholds without a second read.
      if (
        deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
        !orchestrationService.canUserReadSession(threadId, authority)
      ) {
        return toolResultUnavailable(c);
      }
      c.header('Cache-Control', 'private, no-store');
      return c.json({
        success: true,
        data: { sessionId: threadId, eventId, result: outcome.result },
      });
    } catch {
      return toolResultUnavailable(c, 503);
    }
  });

  app.get('/sessions/:threadId/turns/:turnId/narrative/target', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const module = deps.answerNarrativeBindingModule;
    if (!module || deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json({ success: false, error: 'Narrative not found' }, 404);
    const outcome = await orchestrationService.sessionQueries.readAnswerBasis?.(
      {
        type: 'answer-basis',
        threadId: param(c, 'threadId'),
        turnId: param(c, 'turnId'),
      },
      readAuthorityFor(c),
    );
    if (outcome?.status === 'unavailable' || outcome?.status === 'corrupt')
      return c.json({ success: false, error: 'Narrative unavailable' }, 503);
    if (
      outcome?.status !== 'found' ||
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true
    )
      return c.json({ success: false, error: 'Narrative not found' }, 404);
    try {
      return c.json({
        success: true,
        data: module.readTarget(
          outcome,
          readAuthorityFor(c),
          () => deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
        ),
      });
    } catch (error) {
      return error instanceof AnswerNarrativeUnavailableError
        ? c.json({ success: false, error: 'Narrative unavailable' }, 503)
        : c.json({ success: false, error: 'Narrative not found' }, 404);
    }
  });

  // UNWIRED(#418): nothing in this repository publishes or removes a
  // narrative binding, and the SDK publisher has no consumer (#3895);
  // Flow Agents narrative publication under #418 will call these routes.
  app.put(
    '/sessions/:threadId/turns/:turnId/narrative',
    validate(answerNarrativePutSchema),
    async (c) => {
      c.header('Cache-Control', 'private, no-store');
      const module = deps.answerNarrativeBindingModule;
      const input = parseStationAnswerNarrativePublishInput(getBody(c));
      if (
        !module ||
        deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
        !mayChangeTurnSession(c) ||
        !input
      )
        return c.json({ success: false, error: 'Narrative not found' }, 404);
      const held = heldTurnWriteRefusal(c);
      if (held) return held;
      try {
        return c.json({
          success: true,
          data: await module.publish(
            param(c, 'threadId'),
            param(c, 'turnId'),
            input,
            readAuthorityFor(c),
            () => deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
          ),
        });
      } catch (error) {
        if (error instanceof AnswerNarrativeConflictError)
          return c.json({ success: false, error: 'Narrative conflicts' }, 409);
        if (error instanceof AnswerNarrativeUnavailableError)
          return c.json(
            { success: false, error: 'Narrative unavailable' },
            503,
          );
        return c.json({ success: false, error: 'Narrative not found' }, 404);
      }
    },
  );

  app.delete(
    '/sessions/:threadId/turns/:turnId/narrative',
    validate(answerNarrativeDeleteSchema),
    async (c) => {
      c.header('Cache-Control', 'private, no-store');
      const module = deps.answerNarrativeBindingModule;
      const input = parseStationAnswerNarrativeRemoveInput(getBody(c));
      if (
        !module ||
        deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
        !mayChangeTurnSession(c) ||
        !input
      )
        return c.json({ success: false, error: 'Narrative not found' }, 404);
      const held = heldTurnWriteRefusal(c);
      if (held) return held;
      try {
        return c.json({
          success: true,
          data: await module.remove(
            param(c, 'threadId'),
            param(c, 'turnId'),
            input.expectedRevision,
            readAuthorityFor(c),
            () => deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
          ),
        });
      } catch (error) {
        if (error instanceof AnswerNarrativeConflictError)
          return c.json({ success: false, error: 'Narrative conflicts' }, 409);
        if (error instanceof AnswerNarrativeUnavailableError)
          return c.json(
            { success: false, error: 'Narrative unavailable' },
            503,
          );
        return c.json({ success: false, error: 'Narrative not found' }, 404);
      }
    },
  );

  app.put(
    '/sessions/:threadId/turns/:turnId/assessment',
    validate(answerAssessmentPutSchema),
    async (c) => {
      c.header('Cache-Control', 'private, no-store');
      const module = deps.answerAssessmentModule;
      if (
        !module ||
        deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
        !mayChangeTurnSession(c)
      )
        return c.json({ success: false, error: 'Assessment not found' }, 404);
      const held = heldTurnWriteRefusal(c);
      if (held) return held;
      try {
        const data = await module.publish(
          param(c, 'threadId'),
          param(c, 'turnId'),
          getBody(c),
          readAuthorityFor(c),
          () => deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
        );
        return c.json({ success: true, data });
      } catch (error) {
        if (error instanceof AnswerAssessmentConflictError)
          return c.json({ success: false, error: 'Assessment conflicts' }, 409);
        if (error instanceof AnswerAssessmentUnavailableError)
          return c.json(
            { success: false, error: 'Assessment unavailable' },
            503,
          );
        return c.json({ success: false, error: 'Assessment not found' }, 404);
      }
    },
  );

  app.delete(
    '/sessions/:threadId/turns/:turnId/assessment',
    validate(answerAssessmentDeleteSchema),
    async (c) => {
      c.header('Cache-Control', 'private, no-store');
      const module = deps.answerAssessmentModule;
      if (
        !module ||
        deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
        !mayChangeTurnSession(c)
      )
        return c.json({ success: false, error: 'Assessment not found' }, 404);
      const held = heldTurnWriteRefusal(c);
      if (held) return held;
      try {
        const data = await module.remove(
          param(c, 'threadId'),
          param(c, 'turnId'),
          getBody(c).expectedRevision,
          readAuthorityFor(c),
          () => deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
        );
        return c.json({ success: true, data });
      } catch (error) {
        if (error instanceof AnswerAssessmentConflictError)
          return c.json({ success: false, error: 'Assessment conflicts' }, 409);
        if (error instanceof AnswerAssessmentUnavailableError)
          return c.json(
            { success: false, error: 'Assessment unavailable' },
            503,
          );
        return c.json({ success: false, error: 'Assessment not found' }, 404);
      }
    },
  );

  app.get('/sessions/:threadId/turns/:turnId/assessment/target', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const module = deps.answerAssessmentModule;
    if (!module || deps.isRequestPrincipalCurrent?.(c.req.raw) !== true)
      return c.json({ success: false, error: 'Assessment not found' }, 404);
    const outcome = await orchestrationService.sessionQueries.readAnswerBasis?.(
      {
        type: 'answer-basis',
        threadId: param(c, 'threadId'),
        turnId: param(c, 'turnId'),
      },
      readAuthorityFor(c),
    );
    if (
      outcome?.status !== 'found' ||
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true
    )
      return c.json({ success: false, error: 'Assessment not found' }, 404);
    // #5869: the answer to assess is the held chat's own content; said only
    // after the owner-scoped read, so it tells a caller nothing more.
    if (
      automationChatHeldFromRequest(
        deps.automationChatHold,
        c.req.raw,
        param(c, 'threadId'),
      )
    )
      return automationChatHeldReadRefusal(c);
    try {
      return c.json({
        success: true,
        data: module.readTarget(
          outcome,
          readAuthorityFor(c),
          () => deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
        ),
      });
    } catch (error) {
      if (error instanceof AnswerAssessmentUnavailableError)
        return c.json({ success: false, error: 'Assessment unavailable' }, 503);
      return c.json({ success: false, error: 'Assessment not found' }, 404);
    }
  });

  app.get('/sessions/:threadId/turns/:turnId/basis', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const sessionId = param(c, 'threadId');
    const authority = readAuthorityFor(c);
    const current = () =>
      deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
      orchestrationService.canUserReadSession(sessionId, authority);
    // #5869: a held chat's basis is its own content.
    if (heldSessionRead(c)) return automationChatHeldReadRefusal(c);
    const outcome = deps.exactAnswerBasis
      ? await deps.exactAnswerBasis.read({
          sessionId,
          turnId: param(c, 'turnId'),
          authority,
          current,
        })
      : undefined;
    if (outcome?.status === 'unavailable')
      return c.json({ success: false, error: 'Basis unavailable' }, 503);
    if (outcome?.status === 'not-found')
      return c.json({ success: false, error: 'Basis not found' }, 404);
    if (!outcome) {
      const answer =
        await orchestrationService.sessionQueries.readAnswerBasis?.(
          {
            type: 'answer-basis',
            threadId: sessionId,
            turnId: param(c, 'turnId'),
          },
          authority,
        );
      if (
        !answer ||
        answer.status === 'unavailable' ||
        answer.status === 'corrupt'
      )
        return c.json({ success: false, error: 'Basis unavailable' }, 503);
      if (answer.status !== 'found')
        return c.json({ success: false, error: 'Basis not found' }, 404);
      const assessed = deps.answerAssessmentModule
        ? await deps.answerAssessmentModule.readExactAnswerAssessmentWithReviewedSource(
            {
              authorizedAnswer: answer,
              authority,
              current,
            },
          )
        : undefined;
      const narrative = deps.answerNarrativeBindingModule
        ? await deps.answerNarrativeBindingModule.readExactAnswerNarrative({
            authorizedAnswer: answer,
            authority,
            current,
          })
        : undefined;
      const reviewedSource = deps.reviewedSourceBasisResolver
        ? await deps.reviewedSourceBasisResolver.read({
            answer,
            assessment: assessed,
            authority,
            current,
          })
        : undefined;
      if (!current())
        return c.json({ success: false, error: 'Basis not found' }, 404);
      try {
        return c.json({
          success: true,
          data: composeAuthorizedSessionAnswerBasis(
            answer,
            assessed?.assessment,
            narrative,
            reviewedSource,
          ),
        });
      } catch (error) {
        // Station's own projection failed Surface's contract: unavailable,
        // never an owner gap published as if it were Basis data.
        if (error instanceof StationBasisCompositionInvariantError) {
          deps.logger.warn?.('Station Basis composition invariant failed', {
            ...error.identity,
            surfaceGapCode: error.surfaceGap.code,
            surfaceGapMessage: error.surfaceGap.message,
          });
          return c.json({ success: false, error: 'Basis unavailable' }, 503);
        }
        throw error;
      }
    }
    if (
      deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
      !orchestrationService.canUserReadSession(sessionId, authority)
    )
      return c.json({ success: false, error: 'Basis not found' }, 404);
    return c.json({
      success: true,
      data: outcome.projection,
    });
  });

  // #5869: one narrow read, so a chat's menus offer only what the server
  // will do for it; the same facts decide the server's refusals.
  app.get('/sessions/:threadId/automation-hold', (c) => {
    const threadId = param(c, 'threadId');
    if (!orchestrationService.canUserReadSession(threadId, readAuthorityFor(c)))
      return c.json({ success: false, error: 'Session not found' }, 404);
    const hold = deps.automationChatHold?.forSession(threadId);
    const data: AutomationChatHold = { held: hold?.held ?? false };
    return c.json({ success: true, data });
  });

  app.get('/sessions/:threadId', async (c) => {
    const view = c.req.query('view');
    if (view === 'workspace-collisions-v1') {
      const threadId = param(c, 'threadId');
      const authority = readAuthorityFor(c);
      if (!orchestrationService.canUserReadSession(threadId, authority))
        return c.json({ success: false, error: 'Session not found' }, 404);
      try {
        const workspaceFileCollisions = await deps.workspaceCollisionWarnings?.(
          threadId,
          authority,
        );
        if (!workspaceFileCollisions)
          return c.json({ success: false, error: 'Session not found' }, 404);
        return c.json({ success: true, data: { workspaceFileCollisions } });
      } catch (error) {
        if (error instanceof FeaturePreviewDisabledError)
          return c.json(error.refusal, 404);
        throw error;
      }
    }
    // #5869: the window and the full detail carry the chat's turns.
    if (heldSessionRead(c)) return automationChatHeldReadRefusal(c);
    if (view !== undefined) {
      if (view !== 'window-v1')
        return c.json(
          { success: false, error: 'Invalid session detail view' },
          400,
        );
      const parsed = sessionEventWindowQuerySchema.safeParse({
        direction: 'newest',
        cursor: c.req.query('cursor'),
        turnLimit: c.req.query('turnLimit'),
      });
      if (!parsed.success)
        return c.json({ success: false, error: 'Invalid event window' }, 400);
      const data = await orchestrationService.readSessionEventWindow(
        param(c, 'threadId'),
        { ...parsed.data, authority: readAuthorityFor(c) },
      );
      if (!data)
        return c.json({ success: false, error: 'Session not found' }, 404);
      return c.json({ success: true, data: projectEventPage(c, data) });
    }
    const data = await orchestrationService.readSession(
      param(c, 'threadId'),
      readAuthorityFor(c),
    );
    if (!data) {
      return c.json({ success: false, error: 'Session not found' }, 404);
    }
    return c.json({
      success: true,
      data: {
        ...data,
        session: sessionFor(c, data.session),
        events: data.events.map(projectEventsFor(c)),
      },
    });
  });

  app.get('/processes/terminals', async (c) => {
    // Terminal state is process-global and carries no durable tenant binding.
    // Keep the complete surface unavailable in a hosted deployment until it
    // can be authorized from a tenant-bound terminal record. Do this before
    // looking at the optional sessions so an unavailable terminal is
    // indistinguishable from an unbound one and no process state is read.
    if (deps.hostedTenantRegistry) {
      return c.json({ success: false, error: 'Terminal not found' }, 404);
    }
    if (!deps.scopedTerminals) {
      return c.json(
        { success: false, error: 'Terminal service unavailable' },
        503,
      );
    }
    return c.json({
      success: true,
      data: await deps.scopedTerminals.list(c.req.raw),
    });
  });

  app.get('/processes/terminals/:sessionId', async (c) => {
    if (deps.hostedTenantRegistry) {
      return c.json({ success: false, error: 'Process not found' }, 404);
    }
    if (!deps.scopedTerminals) {
      return c.json(
        { success: false, error: 'Terminal service unavailable' },
        503,
      );
    }
    const data = await deps.scopedTerminals.read(
      c.req.raw,
      param(c, 'sessionId'),
    );
    if (!data) {
      return c.json({ success: false, error: 'Process not found' }, 404);
    }
    return c.json({ success: true, data });
  });

  app.delete('/processes/terminals/:sessionId', async (c) => {
    if (deps.hostedTenantRegistry) {
      return c.json({ success: false, error: 'Process not found' }, 404);
    }
    if (!deps.scopedTerminals) {
      return c.json(
        { success: false, error: 'Terminal service unavailable' },
        503,
      );
    }
    const sessionId = param(c, 'sessionId');
    if (!(await deps.scopedTerminals.close(c.req.raw, sessionId))) {
      return c.json({ success: false, error: 'Process not found' }, 404);
    }
    return c.json({ success: true, data: { sessionId } });
  });

  app.post(
    '/commands',
    validate(orchestrationCommandSchema, {
      maxBodyBytes: CHAT_ATTACHMENT_MAX_COMMAND_JSON_BYTES,
    }),
    async (c) => {
      const wireCommand = getBody(c);
      // Another Station may send only the commands Stations use. Decided on the
      // one parsed command, before anything it could start.
      if (
        !isStationCommand(wireCommand.type) &&
        deps.resolveInboundDeviceKind?.(c) === 'delegation'
      ) {
        // The type is one of the known ones: the parse above refused others.
        deps.noteStationRefusal?.(c, `command ${wireCommand.type}`);
        return c.json(
          {
            success: false,
            code: STATION_CONNECTION_REFUSED_CODE,
            error: "This Station doesn't let another Station do that.",
          },
          403,
        );
      }
      // New clients require receipt semantics through a distinct wire type;
      // older servers reject it instead of silently dropping clientInputId.
      const command =
        wireCommand.type === 'steerTurnOnce'
          ? { ...wireCommand, type: 'steerTurn' as const }
          : wireCommand;
      // Deleting cannot be undone, so it is offered to a person in one of
      // Station's apps, and refused to the CLI, an agent's Station tool and
      // another Station (`personTypedRequest` says what that can tell).
      if (
        command.type === 'deleteConversation' &&
        !personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c))
      )
        return c.json(
          {
            success: false,
            error: 'Only a person can delete a chat, in the Station app.',
            code: 'person_only',
          },
          403,
        );
      // #2436: full access needs the operator in person or a granted device.
      // #2377 slice C1: a Default that would run the engine at `never`
      // unconfined needs the grant too.
      if (command.type === 'setApprovalMode') {
        const refused = await refuseUngrantedPick(c, command.approvalMode, () =>
          orchestrationService.approvalPickReachesFullAccess({
            threadId: command.threadId,
            pick: command.approvalMode,
          }),
        );
        if (refused) return refused;
      }
      // Resolved once and reused for both the read authority below and the
      // dispatch context further down, rather than calling
      // `readAuthorityFor(c)` a second time — `resolveActorPrincipal` is the
      // single fail-closed resolution point (archive#4075 stage 2).
      // Station #90 lane D (R1): a start or adoption this request causes
      // carries the same agent owner attribution as the dispatch routes.
      // #2493: of these commands only `adoptSession` starts a session (the
      // adopted child), so the request's grant is carried for it alone.
      // Starter Work's `continue-session` launch is the second adoption
      // ingress and carries its request's grant the same way
      // (`starter-work.ts`, `services/starter-work/starter-session-owner.ts`).
      const {
        principal,
        userId: actorUserId,
        ownerAttribution,
        fullAccessGrant,
      } = resolveDispatchActor(deps, c);
      const readAuthority = sessionReadAuthorityFromRequest(
        actorUserId,
        getTenantRequestContext(c.req.raw),
        deps.hostedTenantRegistry,
      );
      // #5869: a command that acts on a Session (a steer, an adoption, an
      // interrupt, a stop, a discard or an approval) is refused to another
      // chat's Agent acting on a held chat, and to a held chat's Agent acting
      // outside its chat and delegates. Asked only about a Session this
      // caller can read, so the refusal tells it nothing more.
      const scopedField = Object.hasOwn(
        SCOPED_THREAD_COMMAND_FIELD,
        command.type,
      )
        ? SCOPED_THREAD_COMMAND_FIELD[command.type]
        : undefined;
      // Only a request the hold applies to (an Agent's or a paired
      // Station's) reads the targets: a person's command reads nothing here.
      // A read that throws counts as held.
      let commandTargets: string[] = [];
      if (
        deps.automationChatHold &&
        automationChatHoldAppliesToRequest(deps.automationChatHold, c.req.raw)
      ) {
        try {
          commandTargets = [
            ...new Set(
              [
                scopedField
                  ? (command as Record<string, unknown>)[scopedField]
                  : undefined,
                (command as { threadId?: unknown }).threadId,
              ].filter(
                (id): id is string =>
                  typeof id === 'string' &&
                  orchestrationService.canUserReadSession(id, readAuthority),
              ),
            ),
          ];
        } catch {
          return automationChatHeldReadRefusal(c);
        }
      }
      if (
        commandTargets.some((id) =>
          automationChatHeldFromRequest(deps.automationChatHold, c.req.raw, id),
        )
      )
        return automationChatHeldReadRefusal(c);
      if (heldCallerSendsOutside(c, false, commandTargets))
        return automationChatHeldSendRefusal(c);
      if (
        command.type === 'steerChildWork' &&
        (deps.isRequestPrincipalCurrent?.(c.req.raw) !== true ||
          !orchestrationService.canUserReadSession(
            command.threadId,
            readAuthority,
          ) ||
          !orchestrationService.canUserMutateSession(
            command.threadId,
            actorUserId,
            tenantExecutionContextForRequest(c.req.raw),
            isNarrowedDeviceRequest(c.req.raw),
          ))
      )
        return c.json({ success: false, error: 'Session not found' }, 404);
      // The operation below is stored before the command is checked.
      if (
        command.type === 'adoptSession' &&
        deps.actionOperations &&
        !orchestrationService.canUserAdoptSession(
          command.sourceThreadId,
          actorUserId,
          tenantExecutionContextForRequest(c.req.raw),
          isNarrowedDeviceRequest(c.req.raw),
        )
      )
        return c.json({ success: false, error: 'Session not found' }, 404);
      const actionOperationActor = actionOperationActorForRequest(
        c.req.raw,
        readAuthority,
        (sessionId) =>
          orchestrationService.canUserReadSession(sessionId, readAuthority),
      );
      const actionOperation =
        command.type === 'adoptSession'
          ? await beginActionOperationTracking({
              service: deps.actionOperations,
              actor: actionOperationActor,
              ...(deps.logger.warn
                ? {
                    logger: {
                      warn: (message: string, meta?: Record<string, unknown>) =>
                        deps.logger.warn?.(message, meta),
                    },
                  }
                : {}),
              operation: {
                id: handoffActionOperationId({
                  accountId: actionOperationActor.accountId,
                  sourceSessionId: command.sourceThreadId,
                  ...(command.idempotencyKey
                    ? { idempotencyKey: command.idempotencyKey }
                    : {}),
                }),
                scope: {
                  accountId: actionOperationActor.accountId,
                  sessionId: command.sourceThreadId,
                },
                title: 'Continue attached session',
                cancellation: 'unsupported',
                domain: {
                  kind: 'session-handoff',
                  sourceSessionId: command.sourceThreadId,
                },
                reentry: {
                  kind: 'session',
                  sessionId: command.sourceThreadId,
                },
              },
            })
          : undefined;
      const childImages =
        command.type === 'steerChildWork' && typeof command.input !== 'string'
          ? command.input.attachmentRefs
          : undefined;
      let imageBinding: AttachmentTurnBinding | undefined;
      const resolveChildImages =
        childImages &&
        principal &&
        deps.hydrateStagedAttachments &&
        deps.acceptStagedAttachments &&
        deps.releaseStagedAttachments
          ? () => {
              const binding = {
                threadId: command.threadId,
                clientTurnId:
                  'child-steer:' +
                  createHash('sha256')
                    .update(
                      JSON.stringify([
                        command.childId,
                        command.turnId,
                        command.clientInputId,
                      ]),
                    )
                    .digest('hex'),
                attemptId: randomUUID(),
              };
              const images = deps.hydrateStagedAttachments!(
                principal,
                childImages,
                binding,
              );
              imageBinding = binding;
              return images;
            }
          : undefined;
      try {
        await actionOperation?.update({
          status: 'running',
          progress: { kind: 'phase', code: 'creating-continuation' },
        });
        const result = await orchestrationService.dispatchWithReceipt(
          command,
          {
            userId: actorUserId,
            ...(ownerAttribution ? { ownerAttribution } : {}),
            ...(command.type === 'adoptSession' && fullAccessGrant
              ? { fullAccessGrant }
              : {}),
            // #2915: this route's authorization is the one `setApprovalMode`
            // uses (an Auto pick needs nothing beyond it), so an answer sent
            // here may record the Auto posture an edit-mode answer implies.
            ...(command.type === 'respondToRequest'
              ? { approvalModeAuthority: true as const }
              : {}),
            // #3483: a person answering, not a station-control tool call that
            // acts for its session's owner. Only a person's approval admits a
            // call the untrusted-content permission asks about.
            ...(command.type === 'respondToRequest' &&
            isPersonRequest(c.req.raw)
              ? { personAnswer: true as const }
              : {}),
            // #6067 second review, finding 1: Station's own question about a
            // chat's default tools is settled only by an answer typed into
            // one of Station's apps. The person check above also passes the
            // CLI, which an agent's shell can run as the operator; this one
            // does not, nor a delegation-kind device, nor anything an agent
            // may have sent.
            ...(command.type === 'respondToRequest' &&
            personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c))
              ? { personTypedAnswer: true as const }
              : {}),
            ...(command.type === 'respondToRequest'
              ? {
                  serverLogReadDecisionAuthorized: () => canAnswerLogInChat(c),
                }
              : {}),
            // A person's Stop, by Station's person check: never a delegation-
            // kind device or a request an Agent may have made. An automation
            // records the turn as stopped by a person only on this.
            ...(command.type === 'interruptTurn' &&
            personCredentialRequest(
              c.req.raw,
              deps.resolveInboundDeviceKind?.(c),
            )
              ? { personStop: true as const }
              : {}),
            ...(command.type === 'deleteConversation' &&
            deps.actsAsOperator?.(c.req.raw)
              ? { asOperator: true as const }
              : {}),
            ...(command.type === 'respondToRequest' &&
            command.expectedRequestEventId !== undefined
              ? {
                  requestCurrent: () =>
                    deps.isRequestPrincipalCurrent?.(c.req.raw) === true,
                }
              : {}),
            ...(command.type === 'steerChildWork'
              ? {
                  resolveChildImages,
                  requestCurrent: () =>
                    deps.isRequestPrincipalCurrent?.(c.req.raw) === true &&
                    stationControlRequestCurrent(c.req.raw) &&
                    orchestrationService.canUserReadSession(
                      command.threadId,
                      readAuthority,
                    ) &&
                    orchestrationService.canUserMutateSession(
                      command.threadId,
                      actorUserId,
                      tenantExecutionContextForRequest(c.req.raw),
                      isNarrowedDeviceRequest(c.req.raw),
                    ),
                }
              : {}),
            // archive#4075 stage 2: this is the STEER path's attribution
            // seam — `dispatchWithReceipt`'s `steerTurn` case wraps
            // `adapter.steerTurn` in the same begin/settle propagation
            // `sendTurn` uses, so the steering caller's principal lands on
            // the adapter-emitted `turn.started (inputKind:'steer')` at
            // emit time.
            principal,
            tenantExecutionContext: tenantExecutionContextForRequest(c.req.raw),
            clientOrigin: resolveClientOriginForRequest(c.req.raw),
          },
          // #4827: a steer typed into Station's composer is the person's own.
          // `sendTurn` here is not the composer's path, so it never is.
          ...(command.type === 'steerTurn' &&
          personTypedRequest(c.req.raw, deps.resolveInboundDeviceKind?.(c))
            ? ([{ personAuthored: true }] as const)
            : ([] as const)),
        );
        if (
          imageBinding &&
          childImages &&
          principal &&
          result.result &&
          'outcome' in result.result
        ) {
          if (result.result.outcome === 'steered')
            deps.acceptStagedAttachments!(principal, childImages, imageBinding);
          else if (result.result.outcome !== 'indeterminate')
            deps.releaseStagedAttachments!(
              principal,
              childImages,
              imageBinding,
            );
        }
        if (command.type === 'steerTurn')
          reopenForPersonMessage(c, command.threadId);
        if (actionOperation && command.type === 'adoptSession') {
          const targetSessionId =
            typeof result.result === 'object' &&
            result.result !== null &&
            typeof (result.result as { threadId?: unknown }).threadId ===
              'string'
              ? (result.result as { threadId: string }).threadId
              : undefined;
          await actionOperation.update({
            status: 'succeeded',
            ...(targetSessionId
              ? {
                  domain: {
                    kind: 'session-handoff' as const,
                    sourceSessionId: command.sourceThreadId,
                    targetSessionId,
                  },
                  reentry: {
                    kind: 'session' as const,
                    sessionId: targetSessionId,
                  },
                }
              : {}),
          });
        }
        return c.json({
          success: true,
          data: result.result ?? null,
          receipt: result.receipt,
          ...(result.receiptStatus
            ? { receiptStatus: result.receiptStatus }
            : {}),
        });
      } catch (error) {
        const indeterminate = isForegroundIndeterminateShape(error);
        const reconciliationNeeded =
          command.type === 'adoptSession' &&
          (indeterminate ||
            error instanceof AdoptionContinuationInProgressError ||
            (error instanceof OrchestrationCommandDispatchError &&
              error.indeterminateSession !== undefined));
        await actionOperation?.update(
          reconciliationNeeded
            ? {
                status: 'running',
                progress: {
                  kind: 'phase',
                  code: 'reconciliation-required',
                },
              }
            : {
                status: 'failed',
                errorSummary: 'Session continuation could not be completed.',
              },
        );
        return c.json(
          {
            success: false,
            error: indeterminate
              ? FOREGROUND_MESSAGE_INDETERMINATE_ERROR
              : errorMessage(error),
            ...(indeterminate
              ? {
                  code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
                  outcome: 'indeterminate' as const,
                }
              : {}),
            ...(error instanceof AdoptionContinuationInProgressError
              ? {
                  code: error.code,
                  kind: error.kind,
                  retryable: error.retryable,
                  failurePhase: error.failurePhase,
                }
              : {}),
            // #3386: a folder Station will not continue in; the same
            // request is refused again, so clients offer no retry.
            ...(error instanceof ContinuationPlaceRefusedError
              ? { code: error.code, retryable: false }
              : {}),
            // The source is still running and nothing was created; the
            // same request with `continueWhileSourceActive` proceeds.
            ...(error instanceof AdoptionSourceActiveError
              ? {
                  code: error.code,
                  kind: error.kind,
                  retryable: error.retryable,
                  failurePhase: error.failurePhase,
                }
              : {}),
            // #3429: the engine was not ready and nothing was created; the
            // reason is shown and the same request may be retried.
            ...(error instanceof AdoptionEngineNotReadyError
              ? {
                  code: error.code,
                  kind: error.kind,
                  retryable: error.retryable,
                  failurePhase: error.failurePhase,
                }
              : {}),
            ...(error instanceof ConversationDeletedError
              ? { code: error.code, retryable: false }
              : {}),
            ...(error instanceof OrchestrationCommandDispatchError
              ? {
                  receipt: error.receipt,
                  receiptStatus: error.receiptStatus,
                  ...(error.kind === undefined
                    ? {}
                    : {
                        kind: error.kind,
                        failurePhase: error.failurePhase,
                      }),
                  ...(error.code ? { code: error.code } : {}),
                  ...(error.retryable === undefined
                    ? {}
                    : { retryable: error.retryable }),
                  ...(error.indeterminateSession
                    ? {
                        outcome: 'indeterminate',
                        session: error.indeterminateSession,
                      }
                    : {}),
                }
              : {}),
          },
          error instanceof ConversationDeletedError
            ? 410
            : error instanceof OrchestrationCommandDispatchError &&
                error.code === MANAGED_POLICY_ENGINE_REFUSED_CODE
              ? 403
              : error instanceof AdoptionContinuationInProgressError ||
                  error instanceof AdoptionSourceActiveError ||
                  indeterminate ||
                  (error instanceof OrchestrationCommandDispatchError &&
                    (error.code === 'client_turn_input_conflict' ||
                      // A chat that stays, with what to do about it.
                      (command.type === 'deleteConversation' &&
                        error.code !== undefined) ||
                      error.code === 'request_event_changed' ||
                      error.code === 'request_verification_unavailable' ||
                      error.code === 'request_content_not_loaded'))
                ? 409
                : 400,
        );
      }
    },
  );

  const streamClosed = new Error('stream_closed');

  // archive#1205: this is the ownership-gated orchestration event stream —
  // every frame (live and replay) passes through
  // `orchestrationService.canUserReadSession` below. There is a sibling,
  // UNGATED broadcast route at the bare `/events` mount
  // (`createEventRoutes` in `./events.ts`, mounted in `runtime-routes.ts`)
  // that deliberately does NOT relay `SERVER_EVENTS.ORCHESTRATION_EVENT` at
  // all, specifically so it can never duplicate (and diverge from) this
  // gate. If you change what this route forwards or how it authorizes,
  // check whether `./events.ts`'s file-header note still holds.
  app.get('/events', (c) => {
    // Optional per-session filter: `?threadId=` narrows the stream to one
    // session's events for a focused live feed (e.g. the Sessions view).
    // Absent, the stream stays the all-sessions feed the app already consumes.
    const threadId = c.req.query('threadId');
    // archive#4075 stage 3 slice 2: resolved directly here (not via
    // `readAuthorityFor(c)`, which discards the `principal` half) so the
    // ALREADY-resolved stage-2 `PrincipalRef` can be retained on the
    // presence registration below — never re-resolved. Same
    // resolve-once-reuse-twice pattern as the `sendTurn`/`steerTurn`
    // dispatch handler above.
    const { principal, userId: actorUserId } = resolveActorPrincipal(deps, c);
    const authority = sessionReadAuthorityFromRequest(
      actorUserId,
      getTenantRequestContext(c.req.raw),
      deps.hostedTenantRegistry,
    );
    // archive#1092: a reconnecting `fetchSSE` client already retains and
    // resends this header. A cursor-less connect (the only case pre-#1092
    // clients or a first-ever connect produce) always takes the snapshot
    // path below, byte-identical to the prior behavior (AC4).
    const cursor = parseResumeCursor(c.req.header('Last-Event-ID'));
    // #3075 review: whose read-marker changes this stream carries is
    // resolved when each change is published, never captured at connect: a
    // device whose owner standing is withdrawn (narrowed to read-only, bound
    // to a person, revoked) stops receiving the owner's changes at once. A
    // per-session stream carries none.
    const readMarkerPerson = (): string | undefined => {
      if (threadId !== undefined) return undefined;
      try {
        return deps.readMarkerPersonKey?.(c);
      } catch {
        return undefined;
      }
    };
    if (c.req.query('includeGeneral') === '1' && deps.generalEventProducer) {
      c.header('X-Station-General-Stream', '1');
    }
    return streamSSE(c, async (stream) => {
      sseOps.add(1, {
        op: threadId ? 'orchestration_connect_thread' : 'orchestration_connect',
      });
      // Decided once per stream; a check that fails holds the stream as a
      // person's (fail closed).
      let heldPerson = false;
      try {
        heldPerson = (await deps.heldToProjects?.(c.req.raw)) === true;
      } catch {
        heldPerson = true;
      }
      // archive#1848: taken before anything can `await`, and paired with the
      // record in `finally` below, so the recorded span always covers this
      // connection's whole life — including a setup-time throw, which is
      // exactly the short-lived case a rate problem looks like.
      const connectedAt = Date.now();
      // station#2301: one line when the connection opens (after the resume
      // decision is known) and one when it ends, joined by `connectionId`.
      // The close line is the one that matters most for this defect class —
      // a stream that dies quietly and is never replaced — and it is the one
      // the access log never had.
      const logLifecycle = (deps.logger.info ?? deps.logger.debug).bind(
        deps.logger,
      );
      const connectionId = randomUUID();
      const client = describeOrchestrationStreamClient(c.req.raw);
      const rawLastEventId = c.req.header('Last-Event-ID');
      let framesWritten = 0;
      let closeReason:
        | 'client-abort'
        | 'authorization-expired'
        | 'write-error'
        | undefined;
      let setupError: string | undefined;
      // archive#1225: register this connection with the presence tracker
      // BEFORE anything else can `await`, so the `/presence/summary` roster
      // never misses a client that is in fact connecting.
      const presenceSubject =
        orchestrationStreamPresenceSubjectFromAuthority(authority);
      const releaseDeletionReader =
        orchestrationService.retainSessionDeletionReader(authority);
      const releasePresence = presenceSubject
        ? presence.connect(presenceSubject, principal)
        : () => {};
      orchestrationStreamPresenceOps.add(1, { op: 'connect' });

      // archive#1225 review (HIGH): `unsub`/`stopKeepAlive` are declared here
      // (not `const` at their original call sites) and the whole setup below
      // through the abort-wait runs inside the `try` below, so `finally` can
      // always release this connection's presence/subscription/timer no
      // matter WHERE an exception originates — including a throw from any
      // of the unguarded event-store reads below
      // (`readEventStreamHead`/`readEventStreamReplay`/
      // `listSessionReadModel`). Hono's `streamSSE` only ever calls
      // `stream.close()` in its own outer `finally` on an uncaught throw; it
      // has no idea this route registered presence/eventBus state that also
      // needs releasing. Without this, a setup-time throw would leak this
      // user's presence count forever — `isConnected(userId)` and the
      // `/presence/summary` roster would report them connected for the rest
      // of the process lifetime.
      let unsub: (() => void) | undefined;
      let stopKeepAlive: (() => void) | undefined;
      let receiverCurrencyTimer: ReturnType<typeof setInterval> | undefined;
      let stopActivityFlush: (() => void) | undefined;
      let clearPending: (() => void) | undefined;
      // General frames use a separate event name and no id, so Last-Event-ID
      // remains exclusively the durable orchestration cursor.
      const shared =
        c.req.query('includeGeneral') === '1' && deps.generalEventProducer;
      const abortShared = () => stream.abort();
      try {
        if (shared) {
          c.req.raw.signal.addEventListener('abort', abortShared, {
            once: true,
          });
          if (c.req.raw.signal.aborted) abortShared();
          void shared(
            c,
            stream,
            (frame) =>
              stream.writeSSE({
                event: 'station:general',
                data: JSON.stringify(frame),
              }),
            authority,
          ).then(abortShared, abortShared);
        }
        // station#2301 review (M2): register for the client going away
        // BEFORE anything below can await. Hono notifies only subscribers
        // registered before `abort()` runs, so a client that left during a
        // slow snapshot read used to leave this handler waiting forever: its
        // presence count, event subscription and keepalive timer leaked, and
        // no close line was ever written.
        const clientGone = new Promise<void>((resolve) => {
          const onGone = () => {
            closeReason ??= 'client-abort';
            // Release what the connection holds NOW, not in `finally`: a store
            // read that never settles would otherwise keep this user counted
            // as present (in the roster) and subscribed. All
            // three are idempotent; `finally` repeats them harmlessly.
            stopKeepAlive?.();
            if (receiverCurrencyTimer !== undefined)
              clearInterval(receiverCurrencyTimer);
            stopActivityFlush?.();
            clearPending?.();
            unsub?.();
            releasePresence();
            releaseDeletionReader();
            resolve();
          };
          if (stream.aborted) onGone();
          else stream.onAbort(onGone);
        });
        // ...and keep the connection audibly alive while that read runs. The
        // client abandons a body that writes nothing for its stall deadline,
        // and until caught-up this route used to write nothing at all, so a
        // snapshot slower than the deadline would reconnect forever. Each
        // frame is a single write, so a ping cannot land inside another frame.
        stopKeepAlive = sseKeepalive(stream);
        if (deps.resolveInboundDeviceKind?.(c) === 'delegation') {
          receiverCurrencyTimer = setInterval(() => {
            let current = false;
            try {
              current = deps.isRequestPrincipalCurrent?.(c.req.raw) === true;
            } catch {
              /* Unreadable authority ends the lease. */
            }
            if (!current) {
              closeReason ??= 'authorization-expired';
              stream.abort();
            }
          }, 250);
          receiverCurrencyTimer.unref();
        }
        // Ordering fence (R4): subscribe and buffer live events FIRST, before
        // any `await` below can yield to an event that was appended and
        // emitted concurrently. Nothing buffered here is written until after
        // the historical (replay-or-snapshot) frames and the caught-up marker
        // are flushed, so a live event can never overtake buffered history.
        let deliveredSequence = 0;
        const writeAuthorized = async (frame: StreamFrame) => {
          if (stream.aborted) throw streamClosed;
          if (
            deps.isRequestPrincipalCurrent?.(c.req.raw) === false ||
            deps.requestAskerChanged?.(c.req.raw) === true ||
            (deps.whenRequestAskerDecided !== undefined &&
              !(await deps.whenRequestAskerDecided(c.req.raw)))
          ) {
            closeReason ??= 'authorization-expired';
            stream.abort();
            throw new Error('Orchestration stream authorization expired');
          }
          // Queued frames cannot carry yesterday's authorization into a later write.
          if (
            frame.isAuthorized
              ? frame.isAuthorized()
              : !frame.threadId ||
                orchestrationService.canUserReadSession(
                  frame.threadId,
                  authority,
                )
          ) {
            const {
              threadId: frameThreadId,
              isAuthorized: _isAuthorized,
              reader,
              nonOwnerData,
              ...wire
            } = frame;
            const audience =
              reader &&
              (!frameThreadId || !mayAnswerInputRequest(c, frameThreadId))
                ? reader
                : { data: wire.data, nonOwnerData };
            const data =
              audience.nonOwnerData !== undefined && !canAnswerLogInChat(c)
                ? audience.nonOwnerData
                : audience.data;
            await stream.writeSSE({
              ...wire,
              data: heldPerson ? frameWithoutFolder(wire.event, data) : data,
            });
            framesWritten++;
          }
          if (frame.id !== undefined)
            deliveredSequence = Math.max(deliveredSequence, Number(frame.id));
        };
        const writeEngineStartWaits = async () => {
          for (const frame of orchestrationService.readableEngineStartWaits(
            authority,
          )) {
            if (threadId !== undefined && threadId !== frame.threadId) continue;
            await writeAuthorized({
              event: SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED,
              data: JSON.stringify(frame),
              isAuthorized: () =>
                orchestrationService
                  .readableEngineStartWaits(authority)
                  .some((current) => current.threadId === frame.threadId),
            });
          }
        };
        let caughtUp = false;
        const pending: StreamFrame[] = [];
        let pendingBytes = 0;
        clearPending = () => {
          pending.length = 0;
          pendingBytes = 0;
        };
        let pendingFrameLimit = 16_384;
        let projectionRevision = 0;
        // #4992: when this stream has fallen back to snapshots, start at most
        // one reconcile per interval. Revisions that arrive meanwhile fold
        // into the next one, so sustained streaming cannot rebuild the read
        // model back to back for a subscriber that overflowed.
        let lastReconcileAt = Number.NEGATIVE_INFINITY;
        let draining = false;
        let replaying = false;
        let replayTarget = 0;
        const drainPending = async () => {
          if (draining || stream.aborted) return;
          draining = true;
          try {
            for (;;) {
              if (stream.aborted) return;
              if (replaying) {
                let reconciledRevision = -1;
                // CLI observers treat EOF as completion. Recover on this socket,
                // one bounded durable page at a time, without rebuilding history.
                while (
                  deliveredSequence < replayTarget ||
                  reconciledRevision !== projectionRevision
                ) {
                  while (deliveredSequence < replayTarget) {
                    const page = orchestrationService.readEventStreamReplayPage(
                      deliveredSequence,
                      {
                        ...(threadId ? { threadId } : {}),
                        through: replayTarget,
                      },
                      authority,
                    );
                    for (const persisted of page.events)
                      await writeAuthorized(
                        eventFrame(
                          {
                            event: persisted.payload,
                            ...orchestrationService.replayTurnProvenanceSidecar(
                              persisted.payload,
                            ),
                          },
                          persisted.globalSequence,
                        ),
                      );
                    deliveredSequence = Math.max(
                      deliveredSequence,
                      page.scannedThrough,
                    );
                    await new Promise<void>((resolve) => setImmediate(resolve));
                  }
                  if (reconciledRevision !== projectionRevision) {
                    const wait =
                      lastReconcileAt +
                      SSE_OVERFLOW_RECONCILE_MIN_INTERVAL_MS -
                      performance.now();
                    if (wait > 0) {
                      await new Promise<void>((resolve) =>
                        setTimeout(resolve, wait),
                      );
                      if (stream.aborted) return;
                      // Durable frames that arrived while waiting go first.
                      continue;
                    }
                    // Compacted non-durable notifications require current state.
                    reconciledRevision = projectionRevision;
                    lastReconcileAt = performance.now();
                    const sessions =
                      await orchestrationService.listSessionReadModel(
                        authority,
                        {
                          purpose: 'sse-overflow-reconcile',
                          ...(threadId ? { threadIds: [threadId] } : {}),
                        },
                      );
                    await writeAuthorized({
                      event: 'orchestration:snapshot',
                      data: JSON.stringify({
                        sessions,
                        ...(epoch ? { epoch } : {}),
                      }),
                      id: String(deliveredSequence),
                    });
                    await writeEngineStartWaits();
                  }
                }
                replaying = false;
              }
              const frame = pending.shift();
              if (!frame) break;
              pendingBytes -= Buffer.byteLength(frame.data);
              await writeAuthorized(frame);
            }
          } catch {
            closeReason ??= 'write-error';
            stream.abort();
          } finally {
            draining = false;
          }
        };
        const forward = (
          frame: StreamFrame,
          bytes = Buffer.byteLength(frame.data),
        ) => {
          if (stream.aborted) return;
          if (frame.id !== undefined)
            replayTarget = Math.max(replayTarget, Number(frame.id));
          else projectionRevision++;
          if (!replaying) {
            // A byte cap before caught-up preserves large healthy snapshot backlogs;
            // excess durable frames are represented by a cursor, never an array.
            if (
              pendingBytes + bytes > 8 * 1024 * 1024 ||
              pending.length >= pendingFrameLimit
            ) {
              replaying = true;
              replayTarget = Math.max(
                replayTarget,
                orchestrationService.readEventStreamHead(),
              );
              pending.length = 0;
              pendingBytes = 0;
            } else {
              pending.push(frame);
              pendingBytes += bytes;
            }
          }
          if (caughtUp) void drainPending();
        };
        const dirtyActivityThreads = new Set<string>();
        let activityFlushTimer: ReturnType<typeof setTimeout> | undefined;
        stopActivityFlush = () => {
          if (activityFlushTimer !== undefined)
            clearTimeout(activityFlushTimer);
          activityFlushTimer = undefined;
          dirtyActivityThreads.clear();
        };
        const flushActivity = () => {
          activityFlushTimer = undefined;
          const threads = [...dirtyActivityThreads];
          dirtyActivityThreads.clear();
          for (const updatedThreadId of threads) {
            if (
              !orchestrationService.canUserReadSession(
                updatedThreadId,
                authority,
              )
            )
              continue;
            const conversation = orchestrationService.conversationStreamBinding(
              {
                threadId: updatedThreadId,
                method: 'content.text-delta',
                force: true,
              },
            );
            if (conversation)
              forward({
                event: ORCHESTRATION_STREAM_ACTIVITY_EVENT,
                threadId: updatedThreadId,
                data: JSON.stringify({ conversation }),
              });
          }
        };
        const noteActivity = (updatedThreadId: string, hasBinding: boolean) => {
          if (hasBinding) dirtyActivityThreads.delete(updatedThreadId);
          else dirtyActivityThreads.add(updatedThreadId);
          if (activityFlushTimer !== undefined)
            clearTimeout(activityFlushTimer);
          if (dirtyActivityThreads.size >= 1024) {
            flushActivity();
            return;
          }
          activityFlushTimer =
            dirtyActivityThreads.size > 0
              ? setTimeout(flushActivity, 100)
              : undefined;
        };
        unsub = deps.eventBus.subscribe((evt) => {
          if (
            deps.isRequestPrincipalCurrent?.(c.req.raw) === false ||
            deps.requestAskerChanged?.(c.req.raw) === true
          ) {
            closeReason ??= 'authorization-expired';
            stream.abort();
            return;
          }
          // RD-7: a person's stream carries only the kinds in the one table;
          // each kind still passes its own per-record filter below.
          if (
            heldPerson &&
            !personStreamCarries('orchestration-events', evt.event)
          )
            return;
          if (evt.event === SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED) {
            const deletedThreadId = evt.data?.threadId;
            const canRead = evt.data?.canRead;
            if (
              typeof deletedThreadId !== 'string' ||
              typeof canRead !== 'function' ||
              (threadId !== undefined && threadId !== deletedThreadId)
            )
              return;
            const isAuthorized = () => canRead(authority) === true;
            if (isAuthorized())
              forward({ event: evt.event, data: '{}', isAuthorized });
            return;
          }
          if (
            evt.event === SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED
          ) {
            // #4568: the producer captured who may see this start's wait (a
            // fresh start's own caller, or an existing Session's readers);
            // the frame is re-checked against this stream at write time.
            const frame = (
              evt.data as { frame?: OrchestrationEngineStartWaitFrame }
            )?.frame;
            const canRead = (evt.data as { canRead?: unknown })?.canRead;
            if (
              typeof frame?.threadId !== 'string' ||
              typeof canRead !== 'function' ||
              (threadId !== undefined && threadId !== frame.threadId)
            )
              return;
            const isAuthorized = () => canRead(authority) === true;
            if (isAuthorized())
              forward({
                event: evt.event,
                threadId: frame.threadId,
                data: JSON.stringify(frame),
                isAuthorized,
              });
            return;
          }
          if (evt.event === SERVER_EVENTS.READ_MARKERS_CHANGED) {
            // Only this person's own clients; the frame names no one.
            const personKey = (evt.data as { personKey?: unknown } | undefined)
              ?.personKey;
            if (
              typeof personKey === 'string' &&
              personKey === readMarkerPerson()
            )
              forward({ event: evt.event, data: '{}' });
            return;
          }
          if (evt.event === SERVER_EVENTS.ORCHESTRATION_INBOX_CHANGED) {
            const conversationId = evt.data?.conversationId;
            if (typeof conversationId !== 'string') return;
            const isAuthorized = () =>
              orchestrationService.canUserReadConversation(
                conversationId,
                authority,
              ) &&
              (threadId === undefined ||
                threadId === conversationId ||
                orchestrationService.conversationStreamBinding({
                  threadId,
                  method: 'content.text-delta',
                  force: true,
                })?.conversationId === conversationId);
            if (isAuthorized())
              forward({
                event: evt.event,
                data: JSON.stringify({ conversationId }),
                isAuthorized,
              });
            return;
          }
          if (evt.event === SERVER_EVENTS.ORCHESTRATION_PROMPT_SUGGESTION) {
            const { threadId: source, turnId, text } = evt.data ?? {};
            if (
              typeof source !== 'string' ||
              typeof turnId !== 'string' ||
              typeof text !== 'string' ||
              (threadId !== undefined && source !== threadId)
            )
              return;
            const isAuthorized = () =>
              orchestrationService.canUserReadSession(source, authority);
            if (isAuthorized())
              forward({
                event: evt.event,
                threadId: source,
                data: JSON.stringify({ threadId: source, turnId, text }),
                isAuthorized,
              });
            return;
          }
          if (
            evt.event === SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED
          ) {
            const updatedThreadId = evt.data?.threadId;
            if (
              typeof updatedThreadId !== 'string' ||
              (threadId !== undefined && updatedThreadId !== threadId) ||
              !orchestrationService.canUserReadSession(
                updatedThreadId,
                authority,
              )
            )
              return;
            // archive#4054: a watchdog observation is deliberately not a
            // synthetic canonical event. Its owner still wakes the same
            // session query reactively so Home clears the indicator on the
            // next watchdog progress event without polling or re-deriving.
            forward({
              event: SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED,
              threadId: updatedThreadId,
              data: JSON.stringify({
                threadId: updatedThreadId,
                ...(evt.data?.reason === ATTACHED_SESSION_CONTINUATION_REFRESH
                  ? { reason: ATTACHED_SESSION_CONTINUATION_REFRESH }
                  : {}),
              }),
            });
            return;
          }
          if (evt.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
          if (!orchestrationEventMatchesThread(evt.data, threadId)) return;
          const eventPayload = (
            evt.data as
              | {
                  event?: {
                    threadId?: string;
                    eventId?: string;
                    method?: string;
                    namespace?: string;
                    type?: string;
                  };
                }
              | undefined
          )?.event;
          const eventThreadId = eventPayload?.threadId;
          if (
            !eventThreadId ||
            !orchestrationService.canUserReadSession(eventThreadId, authority)
          )
            return;
          const prepared = prepareLiveFrame(evt);
          if (prepared.frame.id !== undefined && eventPayload?.method)
            noteActivity(eventThreadId, prepared.hasBinding);
          forward(prepared.frame, prepared.bytes);
        });

        const head = orchestrationService.readEventStreamHead();
        const epoch = orchestrationService.readEventStreamEpoch?.();
        const clientEpoch = c.req.header('X-Station-Stream-Epoch');
        // Thread-scoped gap fix (review finding, post-merge HIGH): for a
        // `threadId`-scoped connection, decide using this thread's own missed
        // count, not the cross-thread `head - cursor` gap — huge traffic on
        // some OTHER thread must never force this thread's reconnect onto the
        // snapshot path. The bounded query below both answers that question
        // AND, when the decision comes out `replay`, IS the replay data — no
        // second query.
        let threadReplayCandidateCount: number | undefined;
        if (threadId !== undefined && cursor !== undefined && cursor <= head) {
          // archive#1197: `userId` gates each candidate the same way the live
          // path's `canUserReadSession` call does (below) — a reconnecting
          // client must not replay another user's thread history.
          threadReplayCandidateCount =
            orchestrationService.readEventStreamReplayPlan(
              cursor,
              {
                threadId,
                limit: ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 1,
                maxSerializedBytes:
                  ORCHESTRATION_STREAM_REPLAY_MAX_SERIALIZED_BYTES,
              },
              authority,
            ).count;
        }
        const plan = resolveStreamResumePlan(
          cursor,
          head,
          threadReplayCandidateCount,
          epoch !== undefined &&
            clientEpoch !== undefined &&
            clientEpoch !== epoch,
        );
        orchestrationStreamResumeDecisions.add(1, {
          decision: plan.decision,
          reason: plan.reason,
          scope: threadId ? 'thread' : 'all',
        });
        if (plan.gap !== undefined) {
          orchestrationStreamResumeGap.record(plan.gap);
        }
        logLifecycle('Orchestration event stream opened', {
          connectionId,
          ...client,
          scope: threadId ? 'thread' : 'all',
          // Query-string supplied, so bounded like every other client field.
          ...(threadId ? { threadId: threadId.slice(0, 200) } : {}),
          // `invalid` = a header was sent but is not a cursor this server
          // accepts, which the resume plan then treats as no cursor.
          lastEventId:
            cursor !== undefined ? cursor : rawLastEventId ? 'invalid' : 'none',
          head,
          resumeDecision: plan.decision,
          resumeReason: plan.reason,
          ...(plan.gap !== undefined ? { resumeGap: plan.gap } : {}),
        });

        // The advertised resume cursor for the snapshot/caught-up frames:
        // `head`, read above BEFORE any `await` and after the live
        // subscription was armed. It is deliberately never re-read after the
        // snapshot is built (#2456 D1): an event appended while
        // `listSessionReadModel` is awaited may be missing from the snapshot,
        // yet a re-read head would already cover its sequence, so the client's
        // cursor would drop the buffered live frame and the event would be
        // lost. With `head`, every such event is newer than the cursor and is
        // delivered from `pending`; an event the snapshot DID already reflect
        // is re-applied, which the stream's consumers already tolerate at the
        // replay/snapshot boundary (resumeCursor.ts) — the snapshot carries
        // no transcript, and child-work deltas fold idempotently.
        const resolvedHead = head;
        let replaySessions:
          | Awaited<
              ReturnType<typeof orchestrationService.listSessionReadModel>
            >
          | undefined;

        if (plan.decision === 'replay') {
          const replayBudget = orchestrationService.readEventStreamReplayPlan(
            cursor as number,
            {
              ...(threadId ? { threadId } : {}),
              limit: ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 1,
              maxSerializedBytes:
                ORCHESTRATION_STREAM_REPLAY_MAX_SERIALIZED_BYTES,
            },
            authority,
          );
          if (!replayBudget.fitsBudget) {
            const sessions = await orchestrationService.listSessionReadModel(
              authority,
              {
                purpose: 'sse-snapshot',
                ...(threadId !== undefined ? { threadIds: [threadId] } : {}),
              },
            );
            // #2456 D1: `resolvedHead` stays `head` — see its declaration.
            await writeAuthorized({
              event: 'orchestration:snapshot',
              data: JSON.stringify({ sessions, ...(epoch ? { epoch } : {}) }),
              id: String(resolvedHead),
            });
          } else {
            const replayed = orchestrationService.readEventStreamReplay(
              cursor as number,
              {
                ...(threadId ? { threadId } : {}),
                limit: ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 1,
              },
              authority,
            );
            // Replayed completions carry the same provenance sidecar as live frames.
            for (const persisted of replayed)
              await writeAuthorized(
                eventFrame(
                  {
                    event: persisted.payload,
                    ...orchestrationService.replayTurnProvenanceSidecar(
                      persisted.payload,
                    ),
                  },
                  persisted.globalSequence,
                ),
              );
            // The replay carries historical events only. A binding computed
            // now would attach today's child and activity to an old frame.
            // Reconcile present-tense side effects once, after the replay.
            replaySessions = await orchestrationService.listSessionReadModel(
              authority,
              {
                purpose: 'sse-replay-reconcile',
                ...(threadId !== undefined ? { threadIds: [threadId] } : {}),
              },
            );
          }
        } else {
          const sessions = await orchestrationService.listSessionReadModel(
            authority,
            {
              purpose: 'sse-snapshot',
              ...(threadId !== undefined ? { threadIds: [threadId] } : {}),
            },
          );
          // #2456 D1: the head is NOT re-read here. An earlier review
          // ("LOW") re-read it to make the cursor "exact", but an exact
          // cursor is unsafe: events appended during the `await` above can
          // be absent from `sessions` while their sequence is ≤ the re-read
          // head, so the client drops their buffered live frames and loses
          // them. `head` (read before the await) is stale-but-safe: anything
          // newer is delivered live from `pending`.
          await writeAuthorized({
            event: 'orchestration:snapshot',
            data: JSON.stringify({ sessions, ...(epoch ? { epoch } : {}) }),
            id: String(resolvedHead),
          });
        }

        // Ordering-safe completion marker (R4): delivered through the exact
        // same `stream.writeSSE` call path as every other frame, so it cannot
        // be reordered relative to what came before or after it.
        await writeAuthorized({
          event: ORCHESTRATION_STREAM_CAUGHT_UP_EVENT,
          data: JSON.stringify({
            ...(epoch ? { epoch } : {}),
            ...(replaySessions ? { sessions: replaySessions } : {}),
          }),
          id: String(resolvedHead),
        });
        // #4568: the waits this reader may see, as of now, so a reconnect
        // replaces whatever its client held. Live changes buffered meanwhile
        // drain after these and so still win.
        await writeEngineStartWaits();
        // The one queue owns both buffered and subsequent live writes. This
        // switch has no await, so a new frame cannot overtake the buffer.
        pendingFrameLimit = pending.length + 1024;
        caughtUp = true;
        void drainPending().catch(() => {});

        await clientGone;
        deps.logger.debug('Orchestration SSE client disconnected');
      } catch (error) {
        // A snapshot can finish after its reader leaves. Unwind through
        // finally without reporting our own cancellation to Hono as a failure.
        if (error === streamClosed && closeReason === 'client-abort') return;
        // Recorded for the close line, then rethrown unchanged: Hono's
        // `streamSSE` still owns what an uncaught setup throw does.
        setupError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        // archive#1225 review (HIGH): this ALWAYS runs — a throw anywhere
        // above (setup, replay/snapshot writes, the abort-wait) still
        // releases this connection's timer/subscription/presence exactly
        // once, instead of leaking them only on the happy path. `unsub`
        // being `undefined` (a throw before `deps.eventBus.subscribe` ran)
        // or `stopKeepAlive` being `undefined` (a throw before the keepalive
        // was started) are both handled explicitly rather than relying on
        // `clearInterval(undefined)`/calling an unset function.
        if (shared) {
          c.req.raw.signal.removeEventListener('abort', abortShared);
          stream.abort();
        }
        stopKeepAlive?.();
        if (receiverCurrencyTimer !== undefined)
          clearInterval(receiverCurrencyTimer);
        stopActivityFlush?.();
        clearPending?.();
        unsub?.();
        releasePresence();
        releaseDeletionReader();
        orchestrationStreamPresenceOps.add(1, { op: 'disconnect' });
        orchestrationStreamDuration.record(Date.now() - connectedAt, {
          scope: threadId ? 'thread' : 'all',
        });
        logLifecycle('Orchestration event stream closed', {
          connectionId,
          clientSession: client.clientSession,
          actor: client.actor,
          // An authorization expiry mid-write throws into the catch above
          // too; the specific reason wins over the generic setup failure.
          reason:
            closeReason ?? (setupError !== undefined ? 'setup-error' : 'ended'),
          ...(setupError !== undefined
            ? { error: setupError.slice(0, 500) }
            : {}),
          durationMs: Date.now() - connectedAt,
          framesWritten,
        });
      }
    });
  });

  /**
   * archive#4075 stage 3 slice 2: the session-agnostic "who's connected"
   * roster — the piece the stage-3 pre-implementation map identified as
   * genuinely missing (Task-scoped room presence can't supply it; archive#2892
   * remains a separate open AC). Reads the SAME `presence` registry the
   * `/events` route above registers into, so it is derived only from
   * genuinely open SSE connections — no client heartbeat, no self-report,
   * no invented TTL. Principal ids only in this slice: no display/alias
   * surface (a later slice's concern, per the pre-implementation map), and
   * no session/thread enumeration.
   *
   * Hosted/tenant: multi-tenant rosters are Track-3/post-gate (deliberate
   * sequencing, not a gap — the pre-implementation map's slice-3 note).
   * This 404s a hosted caller with the SAME signal `readAuthorityFor`
   * above already uses to detect hosted mode
   * (`deps.hostedTenantRegistry !== undefined`) — the identical mechanism
   * `/api/live-activity` uses (`createLiveActivityRoutes`'s
   * `deps.hosted?.()`, wired from `isHostedTenantExecutionRequired` in
   * `runtime-routes.ts`) and `/api/client-presence/summary`'s
   * `clientPresenceAvailable: hostedTenantRegistry === undefined` wiring —
   * rather than inventing a second hosted-detection path for this route.
   */
  app.get('/presence/summary', (c) => {
    if (deps.hostedTenantRegistry !== undefined) {
      return c.json({ error: 'unavailable' }, 404);
    }
    // Only principals whose sessions this caller may read: a member of the
    // personal conversation account sees the account's connections, and
    // anyone else sees only their own. Connection presence is never
    // disclosed beyond what the caller's session reads already reveal.
    const readable = new Set(
      orchestrationService.readableSessionOwnerIds(readAuthorityFor(c)),
    );
    const principals = presence
      .roster()
      .filter((entry) => readable.has(entry.principal.id))
      .map((entry) => ({
        id: entry.principal.id,
        kind: entry.principal.kind,
        connections: entry.connections,
      }));
    return c.json({ principals, observedAt: Date.now() });
  });

  return app;
}
