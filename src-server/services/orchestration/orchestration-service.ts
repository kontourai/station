import crypto from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { scheduler } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { FlowEvidenceEntry } from '@kontourai/flow';
import type { TurnDeduplicator } from '@kontourai/monument';
import { TurnIdempotencySettledError } from '@kontourai/monument';
import {
  ORCHESTRATION_SHUTDOWN_EXIT_REASON,
  type SessionTurnBoundaryRecord,
  type SessionTurnBoundaryTransition,
} from '@kontourai/monument/session-boundary';
import {
  type AgentExecutionConfig,
  type AgentSpec,
  isSupportedAgentIconToken,
} from '@kontourai/station-contracts/agent';
import {
  agentId,
  parseEngineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  ATTENTION_REQUEST_ID_MAX_CHARS,
  type AttentionInputReplyContext,
  type AttentionRequestInspection,
  type AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { observePeerRequestInstance } from '@kontourai/station-contracts/attention-request-instance';
import {
  type AutopilotGrant,
  type AutopilotPosture,
  autopilotPostureForGrant,
} from '@kontourai/station-contracts/autopilot';
import {
  type ChildWorkItem,
  projectDelegateChildWork,
} from '@kontourai/station-contracts/child-work';
import {
  AUTOMATIC_DELEGATION_TOOL_NAME,
  type ClientOrigin,
  type ClientOriginActor,
} from '@kontourai/station-contracts/client-origin';
import type { NoProjectChatFolder } from '@kontourai/station-contracts/config';
import type {
  ConnectionRecoveryProjection,
  UsageLimitContinueOnOptions,
} from '@kontourai/station-contracts/connection-recovery';
import type {
  ConversationContextBoundaryProjection,
  ConversationContextBoundaryRequest,
} from '@kontourai/station-contracts/conversation-context-boundary';
import {
  type AcpApprovalControl,
  deliversAuthoredToolServers,
  ENGINE_CAPABILITY_MATRICES,
  sessionDeliveryChannels,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type { EngineCommandOutcome } from '@kontourai/station-contracts/engine-commands';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { FullAccessRevocationReport } from '@kontourai/station-contracts/environment-security';
import {
  type ConfinementNetworkPlan,
  STATION_CONFINEMENT_RECORD_METADATA_KEY,
} from '@kontourai/station-contracts/execution-confinement';
import {
  HTML_REPLY_PUBLICATION_ID_PREFIX,
  type HtmlReplyReference,
  type PreparedHtmlReply,
} from '@kontourai/station-contracts/html-reply';
import type { SessionGrantScope } from '@kontourai/station-contracts/input-request';
import {
  type AllowedApprovalDecision,
  readAllowedApprovalDecisions,
} from '@kontourai/station-contracts/input-request';
import {
  type LearningReviewRevisionRef,
  parseLearningContextContributions,
} from '@kontourai/station-contracts/learning-review';
import type {
  AgentRunSummary,
  ConversationHandoffStatusProjection,
  ConversationListItem,
  ConversationOpenResolution,
  EngineStartWaitObservation,
  InterruptTurnResult,
  OrchestrationCommand,
  OrchestrationCommandDispatchResult,
  OrchestrationCommandReceipt,
  OrchestrationConversationEventWindow,
  OrchestrationEngineStartWaitFrame,
  OrchestrationPeerPendingRequest,
  OrchestrationSendTurnInput,
  OrchestrationSessionDetail,
  OrchestrationSessionEventPage,
  OrchestrationSessionEventWindow,
  OrchestrationSessionSummary,
  SessionBoardItem,
  SetApprovalModeResult,
  SteerChildWorkResult,
  SteerInputInspectionResult,
  SteerTurnResult,
} from '@kontourai/station-contracts/orchestration';
import {
  CONVERSATION_CONTEXT_UNAVAILABLE_CODE,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  OWNER_ANSWERS_FIRST_CODE,
  OWNER_ANSWERS_FIRST_MESSAGE,
  PENDING_TURN_INTERRUPT_TTL_MS,
  SESSION_CONFIGURATION_REPLACED_CODE,
} from '@kontourai/station-contracts/orchestration';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { projectEffortApplies } from '@kontourai/station-contracts/project';
import {
  type ProjectSessionContext,
  type ProjectSessionContextComposed,
  parseProjectSessionContext,
  parseProjectSessionContextComposed,
} from '@kontourai/station-contracts/project-session-context';
import type {
  ApprovalMode,
  DelegationProvenance,
  EngineId,
  ProviderDurabilityProfile,
  ProviderSendTurnInput,
  ProviderSession,
  SessionLiveContinuity,
  SessionRewindOutcome,
  StationConfinement,
} from '@kontourai/station-contracts/provider';
import {
  ACP_SESSION_STARTED_FRESH_CODE,
  CLIENT_TURN_IN_FLIGHT_CODE,
  DELEGATION_APPROVAL_DEFAULT_METADATA_KEY,
  DELEGATION_GRANT_METADATA_KEY,
  DELEGATION_PROVENANCE_METADATA_KEY,
  FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY,
  isAcpFamilyEngine,
  isApprovalMode,
  MODEL_LAUNCH_PLAN_METADATA_KEY,
  MODEL_LAUNCH_REQUESTED_OVERRIDE_METADATA_KEY,
  MUSE_TURN_SLOT_RELEASING_CODE,
  NATIVE_RESUME_BINDING_METADATA_KEY,
  PORTABLE_EXECUTION_CONSENT_METADATA_KEY,
  PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY,
  PROJECT_SESSION_CONTEXT_METADATA_KEY,
  PROVIDER_SESSION_START_FAILED_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
  parseStationSessionToolsRecord,
  READ_BY_OTHERS_METADATA_KEY,
  readApprovalMode,
  readProviderDurabilityProfile,
  SESSION_AGENT_DISPLAY_NAME_MAX_LENGTH,
  SESSION_AGENT_DISPLAY_NAME_METADATA_KEY,
  SESSION_AGENT_ICON_METADATA_KEY,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  SESSION_REATTACH_CONFLICT_CODE,
  SESSION_VISIBILITY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
  type SessionReattachConflictReason,
  STATION_CONFINEMENT_GRANTOR_METADATA_KEY,
  STATION_CONFINEMENT_METADATA_KEY,
  STATION_INSTRUCTIONS_TURN_METADATA_KEY,
  STATION_SESSION_TOOLS_METADATA_KEY,
  STATION_TOOLS_START_PARAMETER_METADATA_KEY,
  type StationSessionToolsRecord,
  stripReservedOrchestrationMetadata,
  TASK_BRIEF_COMPOSED_METADATA_KEY,
  TASK_BRIEF_METADATA_KEY,
  TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY,
  unsupportedModelOptionError,
  unsupportedModelOptionKeys,
  WORKSPACE_PANE_HOST_ACTION_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import {
  PROVIDER_FAILURE_KINDS,
  PROVIDER_FAILURE_RETRYABLE,
  type ProviderFailure,
  type ProviderFailureKind,
  SESSION_START_IN_FLIGHT_CODE,
} from '@kontourai/station-contracts/provider-failure';
import type {
  CanonicalRuntimeEvent,
  FlowRunFreshness,
  FullAccessRefusal,
  SessionApprovalModeSetEvent,
  TurnDispatchOrigin,
} from '@kontourai/station-contracts/runtime-events';
import {
  isProviderTriggeredTurn,
  turnDispatchOrigin as recordedTurnDispatchOrigin,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import type { SessionLifecycleState } from '@kontourai/station-contracts/session-lifecycle';
import {
  foldedSessionLifecycleState,
  isSessionLifecycleStateAtRest,
  SESSION_ENDED_REJECTION_CODE,
  SESSION_LIFECYCLE_TRANSITIONS,
  validateSessionLifecycleTransition,
} from '@kontourai/station-contracts/session-lifecycle';
import type { DeclaredOutputDescriptor } from '@kontourai/station-contracts/session-output-declaration';
import type {
  SkillExperienceIdentityV1,
  SkillExperienceInvocationReferenceV1,
  SkillExperienceStartInputV1,
} from '@kontourai/station-contracts/skill-experience';
import {
  INTERNAL_SESSION_READ_SCOPE,
  type InternalSessionReadScope,
  isHostedSessionReadAuthority,
  isSessionReadAuthority,
  type SessionReadAuthority,
  type TenantExecutionContext,
} from '@kontourai/station-contracts/tenancy';
import {
  parseTurnProvenanceStationInstructions,
  type TurnProvenanceStationInstructions,
} from '@kontourai/station-contracts/turn-provenance-context';
import type { SessionBuilderRunView } from '@kontourai/station-contracts/workflow';
import {
  PARALLEL_WRITER_DECISION_METADATA_KEY,
  PARALLEL_WRITER_WARNING_CODE,
  type ParallelWriterDecision,
  type ParallelWriterPolicy,
  resolveWorkspaceIsolationMode,
  type WorkspaceIsolationMode,
} from '@kontourai/station-contracts/workspace-isolation';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import {
  harnessAnswersToInputContent,
  inputRequestFromRequestEvent,
  inputRequestUrlFromRequestEvent,
  validateInputRequestContent,
} from '@kontourai/station-shared/input-request';
import { requestIdsSettledByTurnAbort } from '@kontourai/station-shared/request-settlement';
import {
  TURN_COMPLETED_AFTER_INTERRUPTION_CODE,
  TURN_ENGINE_ENDED_MESSAGE,
  TURN_OBSERVATION_LOST_MESSAGE,
  withoutCompletedTurnRecovery,
} from '@kontourai/station-shared/runtime-event-projection';
import { toolRequestSessionGrantFromPayload } from '@kontourai/station-shared/tool-request-preview';
import { assembleTurnProvenanceEnvelopes } from '@kontourai/station-shared/turn-provenance-fold';
import {
  type SessionUsageAggregate,
  sessionStartedResumedNativeSession,
} from '@kontourai/station-shared/usage-fold';
import type { LineageUsageAggregate } from '@kontourai/station-shared/usage-lineage-fold';
import type { OrchestrationSessionUsage } from '../../analytics/usage-aggregator-state.js';
import {
  readAuthorizedUsageExport,
  UsageExportRejected,
  usageExportOwnerIds,
} from '../../analytics/usage-export-reader.js';
import { readAuthorizedUsageInvalidations } from '../../analytics/usage-invalidation-reader.js';
import type { UsagePricingSnapshotCapture } from '../../analytics/usage-pricing-snapshot-capture.js';
import {
  type MemoryBrief,
  markFreshMemoryTurn,
  pendingExternalMemoryBrief,
} from '../../knowledge-store/memory-brief-provider.js';
import type { MonitoringEmitter } from '../../monitoring/emitter.js';
import { engineIdForAdapter } from '../../providers/adapter-identity.js';
import type {
  ProviderAdapterShape,
  ProviderSessionStartInput,
  ProviderTaskStopResult,
  ProviderTurnStartResult,
} from '../../providers/adapter-shape.js';
import {
  ApprovalGovernanceRefusedError,
  AttachmentInputUnsupportedError,
  ClientTurnInFlightError,
  ClientTurnInputConflictError,
  PersonAuthoredTurnRequiredError,
  ProviderTurnEndedError,
  RelayedTurnRefusedError,
  SendTurnRefusedError,
  SessionStartRefusedError,
} from '../../providers/adapter-shape.js';
import type { Prerequisite } from '../../providers/provider-contracts.js';
import { ProviderRefusalError } from '../../providers/provider-failure.js';
import type { IProviderAdapterRegistry } from '../../providers/provider-interfaces.js';
import {
  nativeSessionIdentityMatchesSource,
  providerNativeSessionIdentity,
} from '../../providers/provider-session-identity.js';
import { AsyncEventQueueConsumerConflictError } from '../../providers/sessions/async-event-queue.js';
import { assertProviderChatAttachments } from '../../providers/sessions/chat-attachments.js';
import {
  runSteppedTurn,
  type SteppedAutomationGround,
  type SteppedModelProviderResolver,
} from '../../providers/stepped-automation.js';
import { withTenantExecutionContext } from '../../runtime/bootstrap/runtime-tenant-context.js';
import {
  createAuthorizedTurnCorrelation,
  runWithAuthorizedTurnCorrelation,
} from '../../runtime/conversation/authorized-turn-correlation.js';
import {
  createNativeForegroundRelay,
  runWithNativeForegroundRelay,
} from '../../runtime/conversation/native-foreground-invocation.js';
import {
  createNativeMemoryHistoryCompanion,
  type NativeMemoryHistoryCompanion,
} from '../../runtime/conversation/native-memory-history.js';
import { safeSanitizeUIBlockEventProvenance } from '../../runtime/conversation/ui-block-provenance.js';
import {
  requiredMissingPrerequisites,
  resolveRuntimeAdapterReadiness,
} from '../../runtime/frameworks/runtime-adapter-readiness.js';
import { revokeStationControlMcpToken } from '../../runtime/mcp/station-control-mcp-token.js';
import { createNativeOutputDeclarationOperation } from '../../runtime/native-output-declaration.js';
import type {
  DurableNativeOutputFacts,
  NativeOutputCallFacts,
  NativeOutputTurnContext,
} from '../../runtime/native-output-turn-grant.js';
import {
  createNativeOutputGrantAuthority,
  createNativeOutputRelayCompanion,
  runWithNativeOutputRelayCompanion,
} from '../../runtime/native-output-turn-grant.js';
import {
  type FullAccessGrant,
  fullAccessGrantor,
  isFullAccessGrant,
  UnattributedFullAccessGrantError,
} from '../../security/coding-authority.js';
import {
  type ConfinementProvider,
  noMechanismConfinementRecord,
  readConfinementRecord,
  requiredConfinementLevel,
  resolveConfinement,
} from '../../security/confinement/confinement-provider.js';
import { DEFAULT_CONFINEMENT_PROVIDERS } from '../../security/confinement/default-confinement-providers.js';
import {
  clampToManagedCeiling,
  ManagedApprovalCeilingRefusedError,
  managedCeilingRefuses,
} from '../../security/managed-approval-ceiling.js';
import {
  assertEngineAllowedByManagedPolicy,
  isManagedEngineRefusal,
} from '../../security/managed-engine-limits.js';
import { runEngineOutsideStationServerScope } from '../../security/station-server-scope.js';
import {
  adapterSessionStartDuration,
  adapterTurnDuration,
  attachedSessionMutationRejected,
  chatAttachmentBytesDispatched,
  chatAttachmentsDispatched,
  chatStartGate,
  orchestrationCommandsDispatched,
  orchestrationSteerDispatches,
  orchestrationStoreContentionObserved,
  orchestrationTurnDedup,
  providerTurnBoundaryRecords,
  sessionActivityEvents,
  sessionBackgroundTasks,
  sessionCwdResolution,
  sessionOwnerCacheOps,
  sessionStateDuration,
  sessionTransitions,
  tenantExecutionContextAttributes,
  tenantExecutionContextOutcomes,
  uiSessionBoardActions,
  uiSessionBoardLoadDuration,
} from '../../telemetry/metrics.js';
import { composeAmbientTurnText } from '../../utils/ambient-context.js';
import {
  awaitSettlementWithin,
  raceWithSignal,
  throwIfAborted,
} from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { sessionCorrelationBindings } from '../../utils/logger-correlation.js';
import {
  canonicalPath,
  isCanonicalPathStrictlyWithin,
} from '../../utils/path-containment.js';
import {
  expandTilde,
  resolveHomeDir,
  safeHomeDirectory,
} from '../../utils/paths.js';
import { beginSyncWork, endSyncWork } from '../../utils/sync-work-timing.js';
import { type AgentPolicyService } from '../agents/agent-policy-service.js';
import { publicAgentIdFromRuntimeKey } from '../agents/runtime-agent-identity.js';
import type {
  ConnectionSmokeRunInput,
  ConnectionSmokeRunResult,
} from '../connections/connection-service.js';
import {
  type SessionWorkflowBinding,
  type WorkflowSidecarAttachMode,
} from '../evidence/orchestration-workflow-sidecar.js';
import type { VeritasReadinessService } from '../evidence/veritas-readiness-service.js';
import type { WorkflowSidecarService } from '../evidence/workflow-sidecar-service.js';
import {
  ContinuationWorkspaceError,
  legacyWorktreeContinuationRefusal,
} from '../execution-target/continuation-workspace-error.js';
import type {
  AttachFlowEvidenceOptions,
  FlowRunService,
  FlowRunStatus,
} from '../flow/flow-run-service.js';
import { type SessionFlowBinding } from '../flow/orchestration-flow-gate.js';
import {
  type ChatOfNumberAnswer,
  ChatOfNumberRefusedError,
  mayGoOnFrom,
  STATION_ITSELF_ID,
} from '../identity/chat-of-number.js';
import {
  isOperatorOwner,
  ownerIdsFor,
  ownerIsAsked,
  sameOwner,
} from '../identity/operator-owner.js';
import {
  heldToProjectRoles,
  principalKind,
} from '../identity/principal-kinds.js';
import { receiptBus } from '../infra/receipt-bus.js';
import {
  admitEngineStartForIntent,
  ConcurrentEngineStartCapacityError,
  EngineStartCancelledError,
  engineStartIntentForTurnOrigin,
  type RuntimeEngineStartIntent,
  type RuntimeEngineStartLease,
  type RuntimeResourcePostureProbe,
} from '../infra/resource-posture.js';
import { workloadBudgetEngineContext } from '../infra/workload-budget.js';
import {
  idleEngineRecycleBytes,
  readEngineWorkingSet,
  setWorkloadTurnActive,
} from '../infra/workload-resources.js';
import { withEngineMcpAccountOwner } from '../plugins/engine-mcp-oauth.js';
import { recordPersonApprovedExternalTool } from '../plugins/mediated-untrusted-content-gate.js';
import {
  isInteractivePersonStart,
  isPersonChatStart,
  type ProjectChatDefaultsService,
} from '../projects/project-chat-defaults.js';
import {
  type PortableExecutionConsentIdentity,
  portableConsentOfStartedMetadata,
  RECEIVER_EXECUTION_REFUSAL_COPY,
  ReceiverExecutionRefusal,
  requirePortableIncarnationMatch,
} from '../projects/project-contribution-service.js';
import { chatOwnerMayReadProjectMemory } from '../projects/project-memory-audience.js';
import {
  type CwdShadowSample,
  dispatchCwdShadow,
} from '../projects/project-resource-shadow.js';
import {
  type ProjectSessionContextSource,
  projectSessionContextDigest,
} from '../projects/project-session-context-source.js';
import {
  TASK_BRIEF_MAX_CHARS,
  TASK_BRIEF_VERSION,
  type TaskBriefSnapshot,
} from '../projects/task-brief.js';
import { usesJj } from '../projects/version-control.js';
import { readWorkspaceFileCollisions } from '../projects/workspace-file-collisions.js';
import { WorktreeUnavailableError } from '../projects/worktree-provisioning-service.js';
import type { AccessState } from '../ssh/environment-security-service.js';
import type { UsageTelemetryProperties } from '../usage-telemetry-inventory.js';
import { AdapterRetirement } from './adapter-retirement.js';
import type { ResolveAdoptedChildExecutionBinding } from './adopted-child-execution-binding.js';
import type { AdoptionLedger, AdoptionReservation } from './adoption-ledger.js';
import { publishApprovalDecisions } from './approval-choices.js';
import {
  ApprovalPosture,
  type ApprovalPostureDecision,
  approvalKnobSupported,
} from './approval-posture.js';
import {
  namesAskingChat,
  type ReaderChats,
  startEventForReader,
  withAskingChat,
} from './asking-chat.js';
import {
  type AdoptionConfinement,
  AttachedSessionAdoption,
} from './attached-session-adoption.js';
import { resolveContinuationPlace } from './attached-session-continuation-place.js';
import { type AttachedProjectRoot } from './attached-session-follow-service.js';
import {
  canonicalTerminalOutcome,
  terminalEngineFamily,
} from './canonical-terminal-outcome.js';
import { ChildWorkProjection } from './child-work-projection.js';
import {
  type ChildWorkTranscriptModule,
  createChildWorkTranscriptModule,
} from './child-work-transcript.js';
import {
  ClientOriginTurnPropagation,
  withClientOrigin,
} from './client-origin-propagation.js';
import {
  ACCESS_ENDED_CODE,
  ACCESS_ENDED_REASON,
  EngineOwnerOnlyError,
  type EngineRunQuestion,
  engineRunRefusal,
  NOT_CONTINUED_REASON,
  STATION_OWN_ENGINE,
} from './coding-engine-for-others.js';
import { ConnectionSmoke } from './connection-smoke.js';
import {
  ConversationForkContextError,
  ConversationForkContextModule,
  type ConversationForkContextReference,
  type ConversationForkContextSnapshot,
  type NativeForkCreationObservation,
} from './conversation-fork-context.js';
import {
  type ConversationHistoryPage,
  ConversationHistoryReadService,
} from './conversation-history-read-service.js';
import {
  ConversationLineage,
  canResolveConversationContinuation,
  isConversationContinuationPending,
} from './conversation-lineage.js';
import {
  type ConversationOpenResolver,
  createConversationOpenResolver,
} from './conversation-open-resolver.js';
import {
  assertConversationStartSeedStart,
  assertConversationStartSeedTurn,
  ConversationStartContextError,
} from './conversation-start-context.js';
import { readStationHandoffSource } from './conversation-station-handoff.js';
import { ConversationTurnActivityProjection } from './conversation-turn-activity.js';
import { CooperativeStop } from './cooperative-stop.js';
import {
  coordinatorDeliveryPorts,
  readCoordinatorDelivery,
} from './coordinator-session.js';
import { CredentialProfileRecovery } from './credential-profile-recovery.js';
import {
  type CredentialProfileRecoveryAdapter,
  type CredentialRecoveryModule,
  createCredentialRecoveryModule,
} from './credential-recovery-module.js';
import {
  DEFAULT_TOOLS_TARGET_APPROVAL_ORIGIN,
  DEFAULT_TOOLS_TARGET_HOLD_MS,
  DEFAULT_TOOLS_TARGET_PERSON_REQUIRED_MESSAGE,
  DEFAULT_TOOLS_TARGET_STALE_MESSAGE,
  DefaultToolsTargetApprovals,
  type DefaultToolsTargetAsk,
  type DefaultToolsTargetOutcome,
  defaultToolsTargetKeyOf,
} from './default-tools-target-approval.js';
import type {
  ConfirmedDelegationDelivery,
  DelegationResultRow,
} from './delegation-result-delivery.js';
import { assertInheritedDelegationToolPolicy } from './delegation-tool-policy.js';
import { DeltaCoalescer, isCoalescableDelta } from './delta-coalescer.js';
import { splitOversizedDeltas } from './delta-splitting.js';
import {
  assertDispatchCwdUnmoved,
  DISPATCH_CANONICAL_CWD_METADATA_KEY,
  type DispatchCwdAdmission,
  type DispatchCwdOrigin,
  DispatchCwdRefusedError,
  dispatchCwdMovedError,
  recordedDispatchCanonicalCwd,
  withoutDispatchCanonicalCwd,
} from './dispatch-cwd-admission.js';
import { withEngineStartPreparation } from './engine-start-preparation.js';
import type { EventBus } from './event-bus.js';
import type { ProjectionSnapshot } from './session-projection-reader.js';
import { windowWithoutStartContext } from './start-context-cut.js';

type ListingPass = { deadline: number; projection?: ProjectionSnapshot };
type PendingProjection = { waitForProjection: Promise<ProjectionSnapshot> };
/** One read model build and what it cost, delivered to every caller (#4992). */
type SessionReadModelBuild = {
  stats: {
    buildMs: number;
    sample: {
      projection?: { refreshed: number; reused: number };
      count?: { refreshed: number; reused: number };
      threadsConsidered: number;
    };
  };
} & ({ sessions: OrchestrationSessionSummary[] } | { error: unknown });

import { OpenPersonRequests } from '../scheduling/person-wait.js';
import {
  type ApprovalContentBinding,
  approvalContentBinding,
} from './event-content-spill.js';
import {
  type CommandRefusalPhase,
  type ConversationForkProvenance,
  type EventStore,
  EventStoreIngressError,
  type PersistedRuntimeEvent,
} from './event-store.js';
import {
  type ExecutionWorkspaceBinding,
  readExecutionWorkspaceBinding,
} from './execution-workspace-binding.js';
import {
  type FinishedAlertHoldReason,
  finishedAlertHoldReasons,
} from './finished-alert-hold.js';
import {
  FinishedSessionParking,
  finishedSessionParkAfterMs,
} from './finished-session-parking.js';
import { FlowPolicySidecar } from './flow-policy-sidecar.js';
import {
  type ForegroundInvocationAdmission,
  ForegroundInvocationUnavailableError,
} from './foreground-invocation-admission.js';
import { HostImageTurnCapture } from './host-image-turn-capture.js';
import { redactInputRequestLinkBody } from './input-request-link-redaction.js';
import { InternalStopSuppression } from './internal-stop-suppression.js';
import {
  type DurableTurnHandoff,
  type InterruptedTurnMemoryAdapter,
  InterruptedTurnRecovery,
  type RecoveredInterruptedTurn,
} from './interrupted-turn-recovery.js';
import { interruptedWorkRecoveryNote } from './interrupted-work-recovery.js';
import { memoryExhaustionRecoveryNote } from './memory-exhaustion-recovery.js';
import {
  listLaunchableAdapterModels,
  ModelLaunchPlanning,
  ModelLaunchPlanUnavailableError,
  normalizeOmittedModelId,
} from './model-launch-planning.js';
import {
  captureNativeMemoryContinuity,
  NativeMemoryContinuityUnavailableError,
  type NativeMemorySessionIdentity,
} from './native-memory-continuity.js';
import {
  DEFAULT_NO_PROJECT_CHAT_FOLDER,
  prepareNoProjectChatScratch,
  stationChatFolderClassifier,
} from './no-project-chat-folder.js';
import {
  projectRequestAnswerability,
  REQUEST_SETTLED_BY_TURN_ABORT_MESSAGE,
  type RequestReplayOutcome,
  type SessionAnswerabilityObservation,
} from './open-requests.js';
import { OrchestrationMonitoringBridge } from './orchestration-monitoring-bridge.js';
import {
  type AttachedSessionRecoveryObservation,
  buildAgentRunSummary,
  buildOrchestrationSessionSummary,
  conversationNameOption,
  deriveReadModelSession,
  eventSequencesOf,
  extractPeerPendingRequestObservation,
  OrchestrationProviderSessionNotFoundError,
  PEER_PENDING_REQUEST_METADATA_KEY,
  persistReadModelSession,
  type RecoveredSessionStartOptions,
  recordedResumeBindingForStart,
  recoverOrchestrationSessions,
  resolveOrchestrationAdapterForThread,
  startRecoveredOrchestrationSession,
  trackOrchestrationSession,
} from './orchestration-session-state.js';
import { type OrchestrationStreamPresenceSubject } from './orchestration-stream-presence.js';
import {
  captureTurnIntent,
  type PreparedTurnIntentView,
  samePreparedValue,
} from './prepared-turn-intent.js';
import {
  markSessionUntouched,
  type RecoveryDispatchAdapter,
  RecoveryNotSentError,
} from './recovery-dispatch-adapter.js';
import {
  inspectRequestEvent,
  RequestEventGuardError,
  readCurrentInputRequest,
} from './request-inspection.js';
import { servingInstanceIdentity } from './serving-instance.js';
import { recordedActivityWorktree } from './session-activity-reader.js';
import { sessionAgentStartUnavailableReason } from './session-agent-resolution.js';
import {
  type PendingStartOwner,
  type PersonalConversationAccess,
  SessionAuthorization,
} from './session-authorization.js';
import {
  createSessionCommandModule,
  type ReceiverExecutionEffectAdmission,
  type SessionCommand,
  type SessionCommandContext,
  type SessionCommandImplementation,
  type SessionCommandInternalOptions,
  type SessionCommandModule,
  type SessionCommandOutcome,
} from './session-command-module.js';
import { readSessionDispatchFacts } from './session-dispatch-facts.js';
import { SessionEventReads } from './session-event-reads.js';
import {
  SessionExecutionCoordinator,
  SessionLifecycleClaimRefusedError,
  SessionTurnStartBusyError,
  SessionTurnStartHeldError,
  SessionTurnStartIndeterminateError,
} from './session-execution-coordinator.js';
import {
  createSessionLifecycleModule,
  type SessionLifecycleModule,
} from './session-lifecycle-module.js';
import {
  ACTIVE_TURN_FOLD_METHODS,
  activeTurnIdForEvents,
  createManualSessionTransitionEvent,
  interruptibleTurnIdForEvents,
  isDeferredRetriableTurnError,
  normalizeCanonicalRuntimeEventLifecycle,
  projectSessionLifecycle,
  turnIdentityAnchorForEvents,
} from './session-lifecycle-service.js';
import {
  createSessionOutputsModule,
  type SessionOutputsModule,
} from './session-outputs-module.js';
import {
  effectiveOwnerAttribution,
  type StartOwnerAttribution,
  sessionOwnerAttributionMetadata,
  UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
  VERIFIED_NARROWED_OWNER_ATTRIBUTION,
} from './session-owner-attribution.js';
import {
  SESSION_CONFINEMENT_ROOT_METADATA_KEY,
  SESSION_LOCAL_PROJECT_ID_METADATA_KEY,
  SESSION_LOCAL_PROJECT_ID_REFUSED_METADATA_KEY,
  sessionConfinementRoot,
} from './session-project-identity.js';
import {
  createSessionQueryModule,
  MAX_ASSISTANT_TURN_EVENTS,
  type SessionQueryModule,
  UNTITLED_CONVERSATION_TITLE,
} from './session-query-module.js';
import {
  ArrivalCoalescer,
  sessionReadModelCoalescingKey,
} from './session-read-coalescer.js';
import {
  SessionReadModelMeasurement,
  type SessionReadModelMeasurementSnapshot,
} from './session-read-model-measurement.js';
import type { SessionReadModelReadOptions } from './session-read-model-purpose.js';
import {
  SessionRecoveryCoordinator,
  type UsageLimitRecoveryActionResult,
} from './session-recovery-coordinator.js';
import {
  type SessionToolRestriction,
  sessionToolRestriction,
  withSessionToolRestriction,
} from './session-tool-restriction.js';
import { SessionTranscriptReads } from './session-transcript-reads.js';
import {
  createInMemorySessionTurnBoundaryAuthority,
  runSessionStartWithBoundary,
  SessionStartHeldError,
  SessionStartIndeterminateError,
  type SessionTurnBoundaryAuthority,
} from './session-turn-boundary-binding.js';
import {
  SkillExperienceRuntime,
  type SkillExperienceSource,
  SkillExperienceUnavailableError,
} from './skill-experience-runtime.js';
import {
  SOMEBODY_ELSES_PART_APPROVAL_COPY,
  SOMEBODY_ELSES_PART_CODE,
  SOMEBODY_ELSES_PART_COPY,
  SomebodyElsesPartError,
} from './somebody-elses-part.js';
import {
  createStationControlPullRequestDeclarations,
  type StationControlActiveTurn,
  type StationControlPullRequestDeclarationOutcome,
  type StationControlPullRequestDeclarations,
  type StationControlPullRequestIdentity,
  StationControlPullRequestUnavailableError,
} from './station-control-pull-request-declarations.js';
import type { StationItself } from './station-itself.js';
import {
  bindConversationAsTaskLead,
  type TaskLeadBindInput,
  type TaskLeadBindResult,
  type TaskLeadPermission,
  TaskLeadWishes,
  type TaskLeadWishPorts,
} from './task-lead-binding.js';
import {
  readThreadUsageTree,
  type ThreadUsageTreeReadOutcome,
} from './thread-usage-tree-read.js';
import { isPersonAuthoredTurn } from './turn-authorship.js';
import { TurnProgressTracker } from './turn-progress-tracker.js';
import { TurnProvenanceSidecar } from './turn-provenance-sidecar.js';
import {
  directTurnSubmissionDigest,
  snapshotDirectTurnInput,
  snapshotTurnSubmissionValue,
  TurnSubmissionUnsupportedError,
} from './turn-submission-digest.js';
import { whoStartsNow } from './who-starts-now.js';
import {
  WorkspaceExecutionBarrier,
  WorkspaceExecutionUnknownError,
} from './workspace-execution-barrier.js';
import { resolveWorkspaceIdentity } from './workspace-identity.js';

/** The open point read's one read of the current child, reused by the resolver. */
interface CurrentConversationOpenRead {
  detail: OrchestrationSessionDetail;
  messageCount: number;
}

type UsageTelemetryObserver = {
  trackSessionRecovery(
    properties: UsageTelemetryProperties<'session_recovery'>,
  ): void;
  trackEngineTurn(properties: UsageTelemetryProperties<'engine_turn'>): void;
};

function telemetryEngine(
  provider: string,
): UsageTelemetryProperties<'engine_turn'>['engine'] {
  return terminalEngineFamily(
    provider,
  ) satisfies UsageTelemetryProperties<'engine_turn'>['engine'];
}

/** #4568: a person's engine start queued behind another engine start. */
interface EngineStartWaitRecord {
  observation: EngineStartWaitObservation;
  /** Whom the wait may be shown to; captured when the start queued. */
  canRead: (scope: SessionReadScope) => boolean;
}

/** Accepted submission or recorded source turn that owns a pending start. */
interface EngineStartTarget {
  clientTurnId?: string;
  turnId?: string;
}

interface EngineStartCancel extends EngineStartTarget {
  controller: AbortController;
  provisioningWorktree?: true;
  /** A fresh start's owner; absent when a Session record answers for it. */
  owner?: PendingStartOwner;
}

/** One engine start: which engine, and for whom (`runEngineSessionStart`). */
interface EngineSessionStart {
  threadId: string;
  provider: string;
  /** Who asks for it. Absent: Station itself, for the chat's owner. */
  askerId?: string | undefined;
  /** Station asks in their name; nobody pressed anything now. */
  sentByStation?: boolean;
  /** Whose chat it is; absent: whoever is recorded. */
  ownerId?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  /** Station's own work that is nobody's chat (`station-itself.ts`). */
  stationItself?: StationItself | undefined;
}

/** Who asks for a start, as the rule for other people's runs reads it. */
const engineStartAsker = (
  context: { userId?: string; clientOrigin?: ClientOrigin } | undefined,
): EngineStartAsker => ({
  askerId: context?.userId,
  sentByStation: whoStartsNow(context) === 'station',
});

/** Whose chat a start makes: as it is recorded, else whoever asks for it. */
function engineStartOwner(
  input: { metadata?: Record<string, unknown> },
  context: { userId?: string },
): string | undefined {
  const recorded = input.metadata?.userId;
  return typeof recorded === 'string' ? recorded : context.userId;
}

type EngineStartAsker = Pick<EngineSessionStart, 'askerId' | 'sentByStation'>;

/** #4568: the admission an engine start for an existing Session runs under. */
interface RecoveredEngineStart {
  intent: RuntimeEngineStartIntent;
  /** Whose message needs the engine; absent: Station's own. */
  asker?: EngineStartAsker;
  /**
   * Cancels the start before its provider start. Only a server-owned
   * decision (a person's Stop, a recovery owner's cancel) supplies it, never
   * an HTTP request's signal.
   */
  signal?: AbortSignal;
}

/**
 * archive#978 review r1 (HIGH fix): the shape of `dispatch`/
 * `dispatchWithReceipt`'s internal-only third parameter. See the
 * `dispatchWithReceipt` docblock for why this can never reach the service
 * from an HTTP route.
 */
interface OrchestrationDispatchInternalOptions {
  mcpPromptOrigin?: import('@kontourai/station-contracts/mcp-prompts').VerifiedMcpPromptOrigin;
  /**
   * #4827: a person typed this send or steer into one of Station's clients,
   * as the admitting route classified it (`personTypedRequest`). Stamped on
   * `turn.started` as `authoredBy: 'person'`. Internal only: no HTTP body
   * reaches this parameter.
   */
  personAuthored?: true;
  /** The inbox's exact turn binding, evaluated at the provider handoff. */
  steerTargetIsCurrent?: () => boolean;
  /** Original intent proof; null preserves unknown legacy inbox input. */
  submissionDigest?: string | null;
  clientObservation?: import('@kontourai/station-contracts/coordinator').CoordinatorClientObservation;
  skillExperience?: SkillExperienceStartInputV1;
  /** Request authority forwarded only by the server-owned foreground resolver. */
  nativeMemoryReadAuthority?: SessionReadAuthority;
  sessionStartAdmission?: SessionCommandInternalOptions['sessionStartAdmission'];
  beforeProviderStart?: SessionCommandInternalOptions['beforeProviderStart'];
  beforeProviderSend?: SessionCommandInternalOptions['beforeProviderSend'];
  beforeProviderInterrupt?: SessionCommandInternalOptions['beforeProviderInterrupt'];
  /** Exact server-owned Task reservation scope; never read from public metadata. */
  roomExecutionBinding?: SessionCommandInternalOptions['roomExecutionBinding'];
  /** Epic #4003: see `SessionCommandInternalOptions.taskBrief`. */
  taskBrief?: SessionCommandInternalOptions['taskBrief'];
  foregroundInvocationAdmission?: ForegroundInvocationAdmission;
  /**
   * #484 phase A: receiver-owned portable-execution recheck, awaited inside
   * the provider-effect path (start/sendTurn) adjacent to the adapter
   * invocation. Server-composed only; never reachable from an HTTP body.
   */
  receiverExecutionAdmission?: ReceiverExecutionEffectAdmission;
  executionWorkspace?: ExecutionWorkspaceBinding;
  delegationLaunch?: SessionCommandInternalOptions['delegationLaunch'];
  /** Skip the modelOptions per-provider support check for this one command. */
  skipModelOptionSupportCheck?: boolean;
  /** See `SessionCommandInternalOptions.stationItself`. */
  stationItself?: SessionCommandInternalOptions['stationItself'];
  /**
   * Permit the server-owned credential profile selector for a bounded
   * connection smoke. Ordinary session callers must use the committed active
   * profile resolved by StationRuntime instead of choosing credentials.
   */
  credentialProfileApplication?: boolean;
  /**
   * How this command's `metadata.taskSlug` attach may treat the sidecar
   * (archive#189 S4). `read-only-join` marks a session Station is starting
   * against a Builder run someone ELSE is driving, so the attach reads and
   * binds but never writes `state.json`.
   *
   * Deliberately carried here, in the internal-options bag, and not in
   * `metadata`: the route's `metadata` is a client-suppliable
   * `z.record(z.unknown())`, and which writer owns a run's state file is a
   * server decision, not a client hint.
   */
  workflowSidecarAttachMode?: WorkflowSidecarAttachMode;
  parallelWriterDecision?: ParallelWriterDecision;
  /** Server-owned execution policy; never accepted from an HTTP command. */
  reviewIsolation?: ProviderSessionStartInput['reviewIsolation'];
  /** See `SessionCommandInternalOptions.expectedCredential`. */
  expectedCredential?: SessionCommandInternalOptions['expectedCredential'];
  /**
   * archive#2821 hardening L3: see the matching field on
   * `SessionCommandInternalOptions`. Threaded here only so
   * `startSessionInternal` can forward it structurally.
   */
  ephemeralSessionVisibility?: boolean;
  /** #6583: see `SessionCommandInternalOptions.omitProjectSessionContext`. */
  omitProjectSessionContext?: true;
  /** See `SessionCommandInternalOptions.readByOthers`. */
  readByOthers?: true;
  conversationIdentity?: {
    conversationId: string;
    environmentId: string;
  };
  /** #3323: see `SessionCommandInternalOptions.delegationProvenance`. */
  delegationProvenance?: SessionCommandInternalOptions['delegationProvenance'];
  /**
   * Server-owned start intent: a `startSession`'s admission, or the respawn a
   * `sendTurn` into a cold Session needs (#4568). Absent on a `sendTurn`, the
   * respawn derives it from the turn's dispatch origin.
   */
  resourceAdmissionIntent?: RuntimeEngineStartIntent;
  pendingStartTarget?: EngineStartTarget;
  /**
   * #4512: who caused this `sendTurn`, as the server-side caller knows it
   * (the delegation start, the conversation inbox's placement). Stamped on
   * the turn's `turn.started` as `dispatchOrigin`. Absent, the service
   * classifies the send from its client origin (`classifyTurnDispatchOrigin`).
   */
  dispatchOrigin?: TurnDispatchOrigin;
}

/**
 * #4512: the `dispatchOrigin` a `sendTurn` records. A server caller's own
 * classification wins; otherwise a send from a person's client (operator or
 * paired device) is `interactive` and everything else is `unknown`.
 */
export function classifyTurnDispatchOrigin(
  dispatchOrigin: TurnDispatchOrigin | undefined,
  clientOrigin: ClientOrigin | undefined,
): TurnDispatchOrigin {
  if (dispatchOrigin) return dispatchOrigin;
  const actor = clientOrigin?.actor.kind;
  return actor === 'operator' || actor === 'device' ? 'interactive' : 'unknown';
}

function chatStartGateReason(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  if (error.message.includes('prerequisites missing')) {
    return 'missing_prerequisites';
  }
  if (error.message.includes('runtime is not ready')) {
    return 'runtime_not_ready';
  }
  return 'start_failed';
}

/**
 * Station-vs-external collapse of an adapter's engine identity
 * (docs/design/agent-engine-unification.md §4.1; archive#1003 Phase B) for
 * telemetry/projection sites that
 * only need the binary distinction (plus 'unknown' for an unresolvable
 * adapter), not the full engine id. `acp` is not derived through here —
 * callers that want it check `adapter.provider === 'acp'` first, since it's
 * a distinct value, not a station/external collapse.
 */
function engineExecutionForAdapter(
  adapter: ProviderAdapterShape | undefined,
): 'station' | 'external' | 'unknown' {
  if (!adapter) return 'unknown';
  return engineIdForAdapter(adapter) === 'station' ? 'station' : 'external';
}

function chatStartGateAgentType(adapter: ProviderAdapterShape): string {
  return adapter.provider === 'acp'
    ? 'acp'
    : engineExecutionForAdapter(adapter);
}

export interface OrchestrationProviderSummary {
  provider: EngineId;
  prerequisites: Prerequisite[];
  activeSessions: number;
}

/** Commands that end, tidy up or look up: never a turn, never words for the Agent. */
const ENDING_COMMANDS: ReadonlySet<OrchestrationCommand['type']> = new Set([
  'interruptTurn',
  'stopSession',
  'releaseUnknownOwnedWork',
  'discardDraft',
  'inspectSteerInput',
]);

export class OrchestrationCommandDispatchError extends Error {
  readonly code?: string;
  readonly outcome?: 'indeterminate';
  readonly retryable?: boolean;
  readonly kind?: ProviderFailureKind;
  readonly failurePhase?: 'refused' | 'failed' | 'indeterminate';

  constructor(
    message: string,
    readonly receipt: OrchestrationCommandReceipt,
    readonly indeterminateSession?: ProviderSession,
    /** Whether the returned receipt is a durable fact or only the attempted one. */
    readonly receiptStatus: 'persisted' | 'unavailable' = 'persisted',
    indeterminateTurnStart = false,
    code?: string,
    refusal?: ProviderFailure,
  ) {
    super(message);
    this.name = 'OrchestrationCommandDispatchError';
    if (indeterminateTurnStart) {
      this.code = FOREGROUND_MESSAGE_INDETERMINATE_CODE;
      this.outcome = 'indeterminate';
      this.kind = 'indeterminate';
      this.retryable = false;
      this.failurePhase = 'indeterminate';
    } else if (code) {
      this.code = code;
      this.kind = Object.hasOwn(PROVIDER_FAILURE_KINDS, code)
        ? (
            PROVIDER_FAILURE_KINDS as Readonly<
              Record<string, ProviderFailureKind>
            >
          )[code]
        : undefined;
      this.retryable =
        this.kind === undefined ? false : PROVIDER_FAILURE_RETRYABLE[this.kind];
      if (this.kind === 'indeterminate') this.failurePhase = 'indeterminate';
    }
    if (refusal && !indeterminateTurnStart) {
      this.kind = refusal.kind;
      this.retryable = refusal.retryable;
      this.failurePhase = refusal.failurePhase;
    }
    if (
      indeterminateTurnStart ||
      indeterminateSession ||
      this.kind === 'indeterminate'
    ) {
      this.kind = 'indeterminate';
      this.retryable = false;
      this.failurePhase = 'indeterminate';
      this.outcome = 'indeterminate';
    }
  }
}

const LEGACY_ADAPTER_REFUSAL_CODES: ReadonlySet<string> = new Set([
  CLIENT_TURN_IN_FLIGHT_CODE,
  MUSE_TURN_SLOT_RELEASING_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
]);

/** Only the legacy pre-effect codes can establish refusal without typed metadata. */
function retryableAdapterRefusalCode(error: unknown): string | undefined {
  if (
    !(error instanceof Error) ||
    !('code' in error) ||
    typeof error.code !== 'string'
  )
    return undefined;
  return LEGACY_ADAPTER_REFUSAL_CODES.has(error.code) ? error.code : undefined;
}

class IdleRestartPendingError extends ProviderRefusalError {
  constructor() {
    super(
      'Station is restarting for an update. Try again after it reconnects.',
      'busy',
    );
  }
}

/** A repeated start may attach only when it cannot change session behavior. */
export class SessionReattachConflictError extends ProviderRefusalError {
  readonly code = SESSION_REATTACH_CONFLICT_CODE;

  constructor(readonly reason: SessionReattachConflictReason) {
    super(
      `${SESSION_REATTACH_CONFLICT_CODE}: ${reason}`,
      PROVIDER_FAILURE_KINDS[SESSION_REATTACH_CONFLICT_CODE],
    );
  }
}

/**
 * archive#3493 fix round HIGH: a Stop that lands while this process is
 * still starting the session's engine waits for that start, but only up to
 * the adapter-stop deadline — a wedged `adapter.startSession` must not turn
 * a Stop press into a forever-hang. On expiry the command refuses with this
 * typed error rather than falling through to the dormant write, which would
 * report success around a live start (the original archive#3493 lie).
 */
class SessionStopWhileStartingError extends ProviderRefusalError {
  readonly code = SESSION_START_IN_FLIGHT_CODE;

  constructor(threadId: string, timeoutMs: number) {
    super(
      `Session is still starting; stop did not settle within ${timeoutMs}ms — retry: ${threadId}`,
      PROVIDER_FAILURE_KINDS[SESSION_START_IN_FLIGHT_CODE],
    );
    this.name = 'SessionStopWhileStartingError';
  }
}

/**
 * #2312: `discardDraft` refused because the session, or another Session of
 * its conversation, is not a Draft as the server derives it at discard time
 * (a turn — including one in flight — output or a send happened, it carries
 * history from elsewhere, or it is a fork's source), or because the
 * conversation gained a Session while the discard ran. A refusal to act:
 * nothing is deleted. An engine already stopped before a late refusal stays
 * stopped (resumable), and the Draft stays listed.
 */
class DraftDiscardRefusedError extends Error {
  readonly code = 'not_a_draft';

  constructor(threadId: string) {
    super(
      `Only a Draft can be discarded, and this session is not one: ${threadId}`,
    );
    this.name = 'DraftDiscardRefusedError';
  }
}

/** #2312 verifier M2: cap on waiting for a discarded engine's exit. */
const DRAFT_DISCARD_EXIT_WAIT_MS = 2_000;
/** How long shutdown lets a recovery end before it stops the engines. */
const RECOVERY_HEAD_START_MS = 500;
/** #2540: a park stopped the engine a send resolved; restart and retry once. */
class EngineParkedDuringDispatchError extends Error {
  constructor() {
    super('The session engine was parked while this turn waited to start.');
    this.name = 'EngineParkedDuringDispatchError';
  }
}
/** #2540: an idle session's engine is parked after this long unused. */
const IDLE_SESSION_PARK_AFTER_MS = 30 * 60_000;
/** #2540: how often idle sessions are checked for parking. */
const IDLE_SESSION_SWEEP_MS = 5 * 60_000;
/** Keep quick switches warm, and give even a burst of chats time for a reply. */
const WARM_PERSONAL_CHATS = 4;
const PERSONAL_CHAT_GRACE_MS = 2 * 60_000;
/**
 * How long a park waits, holding the session's lifecycle lock, for the
 * stopped engine's own exit to arrive and be absorbed. Adapters publish it
 * from `stopSession` itself, so this bounds only the event-stream hop.
 */
const PARKED_EXIT_WAIT_MS = 10_000;

/** An early park needs a positive account of work that survives a turn. */
function reportsAllEngineWork(adapter: ProviderAdapterShape): boolean {
  return (
    adapter.metadata.openEngineWork === 'complete' &&
    !!adapter.hasOpenEngineWork &&
    !!adapter.earlyParkRefusal
  );
}

/** #2312: most discarded ids the late-event gate remembers at once. */
const DISCARDED_DRAFT_GATE_MAX = 256;
/** Bound observation retries while yielding to room-worker authorization. */
const OBSERVED_EVENT_RETRY_BUDGET_MS = 5_000;
/** Match the EventStore background publication write budget without blocking the loop. */
const STARTED_SESSION_COMMIT_BUDGET_MS = 5_000;

/** What {@link OrchestrationService}'s append half hands its observer half. */
interface CommittedEvent {
  projectedEvent: CanonicalRuntimeEvent;
  session: ProviderSession | null;
  /** Whether this event was a provider-started turn's `turn.started`. */
  providerTurn: boolean;
  providerTurnRecorded: SessionTurnBoundaryTransition | undefined;
}

/**
 * #3561: `candidate` with the lifecycle fields that
 * `normalizeCanonicalRuntimeEventLifecycle` stamps put back to what the
 * adapter authored on `source`, so normalizing it again stamps from current
 * state instead of keeping an earlier stamp (which normalization never
 * overwrites).
 */
function withAdapterLifecycleStamp(
  candidate: CanonicalRuntimeEvent,
  source: CanonicalRuntimeEvent,
): CanonicalRuntimeEvent {
  const next = { ...candidate };
  delete next.sessionState;
  delete next.previousState;
  delete next.transitionReason;
  delete next.transitionSource;
  if ('sessionState' in source) next.sessionState = source.sessionState;
  if ('previousState' in source) next.previousState = source.previousState;
  if ('transitionReason' in source)
    next.transitionReason = source.transitionReason;
  if ('transitionSource' in source)
    next.transitionSource = source.transitionSource;
  return next;
}

/**
 * #2312 verifier M3: a Session in the Draft's conversation is one the caller
 * may not act on. Answered exactly as the dispatch gate answers an
 * unreadable session — "not found" for the id the caller named — so the
 * refusal says nothing about the other Session. Recorded as an
 * authorization-phase refusal.
 */
class DraftDiscardNotAuthorizedError extends Error {
  constructor(threadId: string) {
    super(`Session not found: ${threadId}`);
    this.name = 'DraftDiscardNotAuthorizedError';
  }
}

/**
 * #2312 delta HIGH: a Session in the Draft's conversation has a start
 * underway (a send from another device began one). Refused rather than
 * deleted: the start would otherwise resolve into a session the discard had
 * already removed. Retryable once the start settles.
 */
class DraftDiscardBusyError extends Error {
  readonly code = 'draft_busy';

  constructor() {
    super(
      'This draft is starting on another device or tab, so it was not discarded. Try again in a moment.',
    );
    this.name = 'DraftDiscardBusyError';
  }
}

/**
 * #2312 verifier H1: a send that was already on its way when a discard
 * deleted its Draft. It is refused before the provider is touched — a
 * definitive refusal, never an indeterminate turn record. Recorded as an
 * authorization-phase refusal: it is a fact about a session that no longer
 * exists, not evidence about a later session started under the same id.
 */
class DraftDiscardedError extends Error {
  readonly code = 'draft_discarded';

  constructor() {
    super(
      'This draft was discarded, so it cannot take a message. Start a new chat to continue.',
    );
    this.name = 'DraftDiscardedError';
  }
}

export {
  AdoptionContinuationInProgressError,
  AdoptionEngineNotReadyError,
  AdoptionSourceActiveError,
} from './attached-session-adoption.js';
export { ModelLaunchPlanUnavailableError } from './model-launch-planning.js';

class ConversationSeedTurnRefusedError extends SendTurnRefusedError {
  readonly code = CONVERSATION_CONTEXT_UNAVAILABLE_CODE;
  constructor(message: string) {
    super(message, 'conflict');
  }
}

/**
 * A turn on a Session whose launch configuration (its Agent, tool servers or
 * engine connection) was replaced, refused before anything reaches the
 * engine, with what the person can do.
 */
export class PolicyReplacedSessionRefusedError extends SendTurnRefusedError {
  readonly code = SESSION_CONFIGURATION_REPLACED_CODE;
  constructor(reason: 'busy' | 'successor' | 'changed-again') {
    super(
      reason === 'busy'
        ? "This agent's settings changed while the chat was still working. That work can no longer use tools. When it finishes, send your message again: the chat continues this conversation with the new settings."
        : reason === 'changed-again'
          ? "This agent's settings changed again before your message was sent, so nothing was sent. Send it again: the chat continues with the new settings."
          : "This agent's settings changed and this chat's engine can't pick up where it left off. Send your message again: the chat continues this conversation in a new session with the new settings.",
      reason === 'busy' ? 'busy' : 'conflict',
    );
    this.name = 'PolicyReplacedSessionRefusedError';
  }
}

/**
 * A `sendTurn` refused because the session's folded lifecycle state is
 * terminal (`completed`). This used to be a bare
 * `Error('Session state completed is terminal')` — an internal lifecycle
 * sentence that rode the chat route's catch-all straight into user-facing
 * notices, concatenated with the dropped message text. The message here is
 * written for the person who sent the turn, and the stable `code` lets
 * clients say what actually happened (a Station-side refusal on an ended
 * session, not an agent failure) without parsing prose.
 */
export class SessionEndedError extends Error {
  readonly code = SESSION_ENDED_REJECTION_CODE;

  constructor() {
    super(
      'This session has already ended, so it cannot take another message. Start a new chat to continue.',
    );
    this.name = 'SessionEndedError';
  }
}

export const ATTACHED_SESSION_READ_ONLY_ERROR =
  'Attached sessions are read-only.';
const PEER_DELEGATION_ACTIVITY_READ_ONLY_ERROR =
  'Peer delegation Activity records are read-only.';

/** A request authority or deliberately named process-wide aggregate scope. */
export type SessionReadScope = SessionReadAuthority | InternalSessionReadScope;

/**
 * The FileMemory seam and its occupancy helper moved to
 * `interrupted-turn-recovery.ts` with the consumer that is their only
 * caller (epic archive#4024). Re-exported because
 * `OrchestrationServiceOptions.memoryAdapters` still declares the type and
 * `runtime/bootstrap/runtime-initialize.ts` imports it from here.
 */
export type { InterruptedTurnMemoryAdapter };

interface OrchestrationServiceOptions {
  recoverDurableTurn?: DurableTurnHandoff;
  /** Whether that would go on with a turn; absent: it may. */
  durableTurnGoesOn?: (threadId: string, turnId: string) => boolean;
  nativeForkStoredReadVerifier?: import('../../security/native-fork-read-admission.js').NativeForkReadAdmissionDomain['verifyForService'];
  adapterRegistry: IProviderAdapterRegistry;
  monitoringEmitter?: MonitoringEmitter;
  eventBus: EventBus;
  eventStore?: EventStore;
  deleteSessionPatchComments?: (scope: {
    tenantId: string | null;
    threadId: string;
  }) => Promise<void>;
  /**
   * The workload limits an engine launched now receives, or undefined where
   * no workload scope is enforced (`enforcedWorkloadLimits`). Read at each
   * first turn so a settings change or unavailable enforcement is current.
   */
  workloadEngineLimits?: (
    sessionId: string,
  ) =>
    | { memoryMaxBytes: number; swapMaxBytes: number; tasksMax: number }
    | undefined;
  /**
   * Optional write-time catalog authority. The service calls it only while a
   * token event is entering the canonical log; read paths use the persisted
   * snapshot and never perform a current-price lookup.
   */
  pricingSnapshotCapture?: UsagePricingSnapshotCapture;
  /** Adoption's deliberately composed behavioral Interface. */
  adoptionLedger?: AdoptionLedger;
  turnDeduplicator?: TurnDeduplicator;
  /**
   * #764: observed per-connection resume support consulted at continuation
   * resolution, BEFORE a reserved child starts. Return `false` only for an
   * OBSERVED capability absence (an ACP initialize handshake without
   * `loadSession`); `undefined` keeps the resumeCursor path and leaves the
   * adapter's own fail-closed ruling authoritative.
   */
  resumeCursorSupport?: (requested: {
    provider: EngineId;
    connectionId?: string;
  }) => boolean | undefined;
  /**
   * #3290: who decides which of an ACP connection's actions ask
   * (`acpApprovalControl` of its command). `undefined` for a connection this
   * Station does not know, which then has no approval knob.
   */
  acpApprovalControl?: (connectionId: string) => AcpApprovalControl | undefined;
  isAcpConnectionConfigured?: (connectionId: string) => Promise<boolean>;
  /**
   * #2540: an `idle` session whose engine has been unused this long is
   * parked — its engine process stops, the session stays dormant and
   * restarts in place on its next turn. `0` disables parking. Default
   * {@link IDLE_SESSION_PARK_AFTER_MS}. An explicit threshold also opts out
   * of the default warm chat limit.
   */
  idleSessionParkAfterMs?: number;
  /**
   * How soon after an unattended turn (a delegated child's, an Automation
   * run's, a Task wake's) settles its at-rest engine is parked, when nothing
   * has happened on the Session since. `0` leaves such Sessions to the idle
   * park; `idleSessionParkAfterMs: 0` turns both off. Default
   * `FINISHED_SESSION_PARK_AFTER_MS` (finished-session-parking.ts).
   */
  finishedSessionParkAfterMs?: number;
  /**
   * Chat images from the host (`AppConfig.chatHostImages`, read through
   * `ChatHostImagesSetting`): while it reads on, host images a settled reply
   * names are copied into the attachment store, and agents are told how to
   * name them. Absent means off.
   */
  hostImagesEnabled?: () => boolean;
  promptSuggestionsEnabled?: () => boolean;
  /** How often idle sessions are checked. Default {@link IDLE_SESSION_SWEEP_MS}. */
  idleSessionSweepMs?: number;
  /**
   * How long a park holds the session's lifecycle lock waiting for the
   * stopped engine's exit. Default {@link PARKED_EXIT_WAIT_MS}.
   */
  idleSessionParkExitWaitMs?: number;
  /** Real connection Adapter composed by StationRuntime; never a recovery protocol. */
  credentialProfileRecoveryAdapter?: CredentialProfileRecoveryAdapter;
  /** Hosted deployments fail closed for direct/internal starts without a server binding. */
  requireTenantExecutionContext?: () => boolean;
  /**
   * Whether an Agent run on Station's own engine has a tool that reaches
   * files, commands, saved chats or other servers (`undefined`: cannot be
   * told). Asked only for a run for someone who is not the Station's owner
   * (`coding-engine-for-others.ts`); absent, every such run is refused.
   */
  agentReachesComputer?: (agentSlug: string) => boolean | undefined;
  /**
   * Whether a person may go by a chat's number (`chat-of-number.ts`): a chat
   * kept in files has no Session until somebody starts one under its number.
   */
  chatOfNumber?: (
    conversationId: string,
    personId: string,
  ) => Promise<ChatOfNumberAnswer>;
  /**
   * Another Station's standing for that rule:
   * `undefined` when `principalId` is not a connected Station; `mine` when
   * the owner said it is their computer, else the reason it is refused.
   */
  otherStation?: (
    principalId: string,
  ) => { mine: boolean; reason?: string } | undefined;
  /**
   * Told of each refusal by that rule, with the chat's owner (so another
   * Station's owner can be asked "Whose computer is this?"). Never throws,
   * never delays the answer.
   */
  engineRunRefused?: (readerId: string) => void;
  /** `EnvironmentSecurityService.accessState`; never asked on a hosted Station. */
  accessState?: (principalId: string) => AccessState | undefined;
  validateRecoveredTenantExecutionContext?: (
    context: TenantExecutionContext | undefined,
  ) => TenantExecutionContext | undefined;
  personalConversationAccess?: PersonalConversationAccess;
  /** When provided, sessions started in Flow workspaces are gate-bound. */
  flowRunService?: FlowRunService;
  listProjects?: () => AttachedProjectRoot[];
  /**
   * #3429: the Agent and Environment a continued attached conversation runs
   * as (`adopted-child-execution-binding.ts`). Absent, a continuation has no
   * Agent and the dock cannot open it.
   */
  resolveAdoptedChildExecutionBinding?: ResolveAdoptedChildExecutionBinding;
  /** Read-only identity of this receiver; absence leaves reopen placement unverified. */
  readCurrentEnvironmentId?: () => Promise<string | undefined>;
  /** Destination-local resource resolution for new starts and missing-cwd recovery. */
  resolveProjectSessionDirectory?: (
    slug: string,
    retained?: { localProjectId: string; cwd: string },
  ) => Promise<string | undefined>;
  /**
   * #2873: the directory an engine connection starts a session in when the
   * session has none of its own (an ACP connection's `config.cwd`), which
   * only the adapter otherwise sees. `undefined` when the connection sets
   * none. Read only for a start a dispatch route admitted by scope; such a
   * start refuses when this is not wired.
   */
  resolveConnectionDefaultCwd?: (
    provider: string,
    connectionId: string | undefined,
  ) => Promise<string | undefined>;
  readProjectParallelWriterPolicy?: (
    slug: string,
  ) => Promise<ParallelWriterPolicy | undefined>;
  /**
   * The credential selection a session on this engine connection would get
   * with no Agent pin (the active saved account, else the default account and
   * its opaque namespace), read from the same saved settings the session's
   * environment is built from. Read by a start that carries an
   * `expectedCredential`; `undefined` when it cannot be read.
   */
  readCredentialSelection?: (connectionId: string) => Promise<
    | {
        activeProfileRef: string | null;
        namespace?: string;
        launch?: 'proxy' | 'override';
      }
    | undefined
  >;
  /**
   * This Station's `AppConfig.defaultWorkspaceIsolation` (#2144 slice 2).
   * Read through the live config loader rather than captured at
   * construction, so an operator's edit applies to the next chat instead of
   * to the next Station restart.
   */
  resolveStationDefaultWorkspaceIsolation?: () => Promise<
    WorkspaceIsolationMode | undefined
  >;
  /**
   * #4389: this Station's `AppConfig.noProjectChatFolder`, loaded per call
   * like the workspace default above. Absent reads as `'private'`.
   */
  resolveNoProjectChatFolder?: () => Promise<NoProjectChatFolder | undefined>;
  /** #4389: the Station home that holds scratch folders; defaults to this Station's. */
  noProjectChatStationHome?: string;
  /**
   * #2409: the approval posture a Default pick resolves to — the engine
   * connection's own `approvalMode`, else `AppConfig.defaultApprovalMode`.
   * Loaded per call, like the workspace default above.
   */
  resolveStationDefaultApprovalMode?: () => Promise<ApprovalMode | undefined>;
  /**
   * A Project's new-chat defaults (`ProjectChatDefaultsService`): the
   * approval layer every session start in a Project reads, and the
   * last-used record a person's successful chat start writes.
   */
  projectChatDefaults?: Pick<
    ProjectChatDefaultsService,
    'approvalDefault' | 'recordStart'
  >;
  /**
   * #5062/#5065: what a new Session in a Project starts from, the Project
   * brief and memory index, read once at each start and composed into the
   * first turn on every engine. Absent: no Project context is composed.
   */
  projectSessionContext?: ProjectSessionContextSource;
  /**
   * Whether a person other than the Station's owner may read this Project
   * now. One who no longer may starts with nothing of it, also in a chat of
   * their own. Absent: nobody else is on this Station.
   */
  personMayReadProject?: (principalId: string, projectSlug: string) => boolean;
  /**
   * Whether people besides the Station's owner may read this Task. Absent:
   * nobody else is on this Station.
   */
  taskReadByOthers?: (taskId: string) => boolean;
  /**
   * #5068: the effort a Project's own (non-Task) Sessions start at when the
   * start chose none. `undefined` (always, while the preview is off): the
   * engine's or Agent's own.
   */
  projectCoordinatorEffort?: (projectSlug: string) => string | undefined;
  /**
   * #3157: `AppConfig.usageLimitAutoResume`, loaded per call like the
   * defaults above. Absent means off: an unattended resume spends quota.
   */
  resolveUsageLimitAutoResume?: () => Promise<boolean | undefined>;
  /**
   * #1796: whether the device that granted a session's `host` stamp still
   * holds `approval:full-access` (live, not revoked). Read at every turn
   * start and respawn: a stamp whose device grantor no longer holds it is
   * applied as `workspace`, so revoking the grant re-confines the session at
   * its next turn. Absent: stamps apply as written.
   */
  isFullAccessGrantorCurrent?: (deviceId: string) => boolean;
  /**
   * Whether a recorded full access that names nobody (from before the actor
   * was recorded) can only be the owner's: nobody else ever had access here.
   * Absent, or not known: it is nobody's.
   */
  unnamedFullAccessIsOwners?: () => boolean;
  /**
   * #2494: the confinement mechanisms a start can resolve to. Absent:
   * Codex's own sandbox and, for Claude, Station's bubblewrap sandbox on
   * Linux or Seatbelt profile elsewhere (`defaultConfinementProviders`).
   */
  confinementProviders?: readonly ConfinementProvider[];
  /**
   * #4769: this Station's confined network policy (the `confinedNetwork`
   * setting), read only for a start that requires confinement: restricted,
   * or `undefined` for an open network. It throws a
   * `ConfinementRefusedError` when the setting cannot be read, so such a
   * start is refused, not run open. Absent: the network is open.
   */
  confinedNetworkPolicy?: () => Promise<ConfinementNetworkPlan | undefined>;
  /** Private exact PR point read; it never shares the public route's branch resolver. */
  nativeDeclaredPullRequestResolver?: {
    read(input: {
      provider: string;
      host: string;
      owner: string;
      repository: string;
      ref: string;
      nativeId: string;
      facts: NativeOutputCallFacts;
    }): Promise<Extract<
      DeclaredOutputDescriptor,
      { kind: 'pull-request' }
    > | null>;
    readCurrent(input: {
      provider: string;
      host: string;
      owner: string;
      repository: string;
      ref: string;
      nativeId: string;
      workingDirectory: string;
    }): Promise<Extract<
      DeclaredOutputDescriptor,
      { kind: 'pull-request' }
    > | null>;
    /** #3161: the same read for a caller that has no provider-native id. */
    readIdentity(input: {
      provider: string;
      host: string;
      owner: string;
      repository: string;
      ref: string;
      workingDirectory: string;
    }): Promise<Extract<
      DeclaredOutputDescriptor,
      { kind: 'pull-request' }
    > | null>;
  };
  /**
   * archive#1501: non-authoritative observer of `resolveStartSessionCwd`'s
   * project resolution. Optional and unwired in tests; when omitted, the seam
   * runs byte-for-byte as before. Implementations MUST NOT throw and MUST NOT
   * block — see `project-resource-shadow.ts` decision 1.
   */
  observeCwdShadow?: (sample: CwdShadowSample) => void;
  /**
   * When provided (alongside flowRunService), the completion gate auto-runs
   * Veritas readiness and attaches it once before bouncing a session for
   * missing readiness-type evidence (S1c).
   */
  veritasReadinessService?: VeritasReadinessService;
  /**
   * When provided, sessions started in `.flow-agents` workspaces are bound
   * to Flow Agents policy enforcement (S3): stop-goal-fit at the completion
   * choke point, post-hoc config-protection/quality-gate warnings on the
   * adapter event stream for runtimes Station cannot pre-empt. Fail-open:
   * non-opted workspaces see zero behavior change.
   */
  agentPolicyService?: AgentPolicyService;
  /**
   * When provided, sessions started with an explicit `metadata.taskSlug`
   * bind to the durable `.flow-agents/<task-slug>/state.json` sidecar (S3
   * item 2): session start records/resumes the task state, completion gate
   * verdicts write their guidance into it, and completion marks it
   * delivered. The sidecar is workspace-resident, so the workflow survives
   * session handoff, compaction, and RUNTIME SWITCHES. Fail-open: sessions
   * without a task slug see zero behavior change.
   */
  workflowSidecarService?: WorkflowSidecarService;
  /**
   * archive#895 wave A: resolve `startSession` input into a `ResolvedAgentDefinition`
   * (`input.agent`) before dispatch, for sessions started as a real on-disk
   * agent. Optional — omitted in installations/tests that don't wire it, in
   * which case `startSession` input reaches the adapter exactly as before.
   */
  coordinatorGenerationForSession?: (threadId: string) => number;
  /**
   * Whether an external engine Session's own Agent definition changed after
   * its pre-tool policy was bound. Such a Session refuses every tool call and
   * cannot re-bind, so the conversation's next turn starts a successor.
   */
  preToolPolicyReplaced?: (threadId: string) => Promise<boolean>;
  /** #3628: the `coordinator-session` preview; absent reads as off. */
  coordinatorEnabled?: () => boolean;
  /**
   * #6067: the Station-wide switch for the default orchestration tools (the
   * `station-default-tools` preview), read at each start. Absent reads as
   * off: no start is given a Station tools record.
   */
  stationDefaultToolsEnabled?: () => boolean;
  /**
   * #6067: how long a tool call waits for the person's answer to a default
   * tools target question before it is told to wait. Absent: the default
   * (`DEFAULT_TOOLS_TARGET_HOLD_MS`).
   */
  defaultToolsTargetHoldMs?: number;
  resolveSessionAgent?: (
    input: ProviderSessionStartInput,
    captured?: { agentId: string; spec: AgentSpec },
  ) => Promise<ProviderSessionStartInput>;
  /** Optional immutable presentation source for a newly created Agent session. */
  loadAgentPresentation?: (
    agentSlug: string,
  ) => Promise<{ name: string; icon?: string } | undefined>;
  /**
   * archive#2959: load an on-disk agent's `AgentExecutionConfig` so
   * `resolveSessionAgentForStart` can resolve its declared
   * `turnStallWindowMs` override (`resolveTurnStallWindowMs`,
   * `@kontourai/station-contracts/turn-stall-window`). Independent of
   * `resolveSessionAgent` above: that resolver's capability-delivery
   * resolution is gated by `sessionDeliveryChannels`/`ENGINE_CAPABILITY_MATRICES`
   * and no-ops for providers absent from that matrix (e.g. bedrock, ollama),
   * but the turn-stall window applies uniformly to every provider. Optional
   * — omitted installations/tests get `DEFAULT_TURN_STALL_WINDOW_MS` for
   * every session; a rejection is treated the same as "no override".
   */
  loadAgentExecutionConfig?: (
    agentSlug: string,
  ) => Promise<AgentExecutionConfig | undefined>;
  /**
   * archive#4080: per-agent FileMemory stores, keyed by agent slug —
   * the SAME map `runtime-initialize.ts` composes for the `/chat` route.
   *
   * The interrupted-turn consumer (`InterruptedTurnRecovery.consume`)
   * chooses its banner's presentation path the SAME way the read path does
   * (`routes/chat/conversations.ts`'s `readConversationMessages`): a
   * session's transcript lives wherever that read finds it non-empty — this
   * store when it has anything for the thread, the persisted-runtime-events
   * projection otherwise (`readSessionMessages`'s doc has the full split).
   * Review round 1 (H2): the FIRST version of this gated on
   * `provider === 'station-agent'` instead, which is wrong in both
   * directions — a station-agent conversation created under a real user id
   * (not the conventional `agent:${slug}` one) would have gone unseen by a
   * FileMemory read keyed on the wrong id, and any other engine was
   * silently assumed empty with no check at all. Checking real occupancy
   * removes both assumptions and needs no provider branch.
   *
   * Deliberately a narrow structural seam, not `FileMemoryAdapter` itself —
   * orchestration takes no dependency on the file-memory adapter layer.
   * Optional so installations/tests that don't wire it see zero behavior
   * change (the consumer always falls back to the event-projected path).
   */
  memoryAdapters?: Map<string, InterruptedTurnMemoryAdapter>;
  /** Observed host-pressure gate composed by the production runtime. */
  resourcePosture?: RuntimeResourcePostureProbe;
  /** Cleanup deadline for replaceable provider adapters. */
  adapterStopTimeoutMs?: number;
  /**
   * User-stop grace for an engine's protocol-level cancel acknowledgement.
   * Five seconds gives connected engines time to flush a terminal event while
   * keeping an unresponsive local process from lingering indefinitely.
   */
  cooperativeStopBudgetMs?: number;
  /**
   * #2312: how long a Draft discard waits for the stopped engine's
   * `session.exited` before deleting. Default {@link DRAFT_DISCARD_EXIT_WAIT_MS}.
   */
  draftDiscardExitWaitMs?: number;
  /** Bounded owner-cache capacity; configurable for small deterministic tests. */
  sessionOwnerCacheMaxEntries?: number;
  logger: {
    debug(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
    info?(message: string, meta?: Record<string, unknown>): void;
    /**
     * Optional (archive#1897 logging slice 3): binds a session-scoped
     * child logger — see `sessionLogger()` below — so a session's own
     * lifecycle warns/debug lines and a later
     * `read_logs?q=<conversationId>` query correlate on the SAME field
     * name a monitoring event uses (`logger-correlation.ts`). Deliberately
     * optional so every existing narrow `{ debug, warn }` test double
     * (dozens of call sites across this service's test suite) keeps
     * typechecking unchanged; call sites fall back to the un-bound logger
     * when a double omits it.
     */
    child?(bindings: Record<string, unknown>): {
      debug(message: string, meta?: Record<string, unknown>): void;
      warn(message: string, meta?: Record<string, unknown>): void;
    };
  };
}

interface PeerDelegationActivityDispatch {
  taskId: string;
  conversationId: string;
  prompt: string;
  userId: string;
  environment: { id: string; name: string; kind: 'peer' };
  target: { kind: 'agent'; id: string };
  projectSlug?: string;
  parentTaskId?: string;
  /**
   * The calling conversation from the delegation context the route resolved
   * for the request, so this Station can attribute the record to the
   * conversation that launched it.
   */
  parentConversationId?: string;
  /** #3323: how the route came by that context; stamped beside it. */
  delegationProvenance?: DelegationProvenance;
}

/**
 * Bounds on the paired Station's request fields this Station persists, in
 * Unicode code points (`Array.from`), for the id and the title alike.
 */
export const PEER_PENDING_REQUEST_ID_MAX_CHARS = 512;
export const PEER_PENDING_REQUEST_TITLE_MAX_CHARS = 512;

/**
 * A display title past the bound is cut with a visible ellipsis, so a reader
 * can tell it was shortened; the request id carries identity, not the title.
 */
function boundedPeerRequestTitle(title: string): string {
  return boundedPeerText(title, PEER_PENDING_REQUEST_TITLE_MAX_CHARS);
}

function boundedPeerText(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length > max
    ? `${characters.slice(0, max - 1).join('')}…`
    : text;
}

/** Only the request types the canonical vocabulary names are stored. */
function isPeerRequestType(
  type: string | undefined,
): type is NonNullable<OrchestrationPeerPendingRequest['type']> {
  return (
    type === 'approval' ||
    type === 'permission' ||
    type === 'confirmation' ||
    type === 'input'
  );
}

/** Bound on the paired Station's presented question text. */
export const PEER_PENDING_REQUEST_BODY_MAX_CHARS = 4_000;

/** Every reported field except the local observation time. */
function samePeerPendingRequest(
  a: OrchestrationPeerPendingRequest,
  b: OrchestrationPeerPendingRequest,
): boolean {
  return (
    a.id === b.id &&
    a.instanceId === b.instanceId &&
    a.instanceEventId === b.instanceEventId &&
    a.type === b.type &&
    a.title === b.title &&
    a.eventId === b.eventId &&
    a.threadId === b.threadId &&
    a.body === b.body &&
    a.callerCanRespond === b.callerCanRespond &&
    a.approvalOnceUnavailable === b.approvalOnceUnavailable &&
    JSON.stringify(a.allowedDecisions) === JSON.stringify(b.allowedDecisions)
  );
}

/** What the paired Station's status read reported about its open request. */
export interface PeerReportedPendingRequest {
  id: string;
  type?: string;
  title?: string;
  eventId?: string;
  threadId?: string;
  body?: string;
  callerCanRespond?: boolean;
  approvalOnceUnavailable?: true;
  allowedDecisions?: AllowedApprovalDecision[];
}

/** Every peer delegation Activity record's thread id starts with this. */
const PEER_DELEGATION_THREAD_PREFIX = 'peer-delegation:';

function peerDelegationActivityThreadId(
  environmentId: string,
  taskId: string,
): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${environmentId}\0${taskId}`)
    .digest('hex')
    .slice(0, 32);
  return `${PEER_DELEGATION_THREAD_PREFIX}${digest}`;
}

function peerDelegationLifecyclePath(
  from: SessionLifecycleState,
  to: SessionLifecycleState,
): SessionLifecycleState[] | undefined {
  const queue: SessionLifecycleState[][] = [[from]];
  const visited = new Set<SessionLifecycleState>([from]);
  while (queue.length > 0) {
    const path = queue.shift()!;
    const current = path.at(-1)!;
    for (const next of SESSION_LIFECYCLE_TRANSITIONS[current]) {
      if (visited.has(next)) continue;
      const nextPath = [...path, next];
      if (next === to) return nextPath;
      visited.add(next);
      queue.push(nextPath);
    }
  }
  return undefined;
}

/**
 * Server-only admission seam for narrowly scoped execution envelopes.  It is
 * intentionally opt-in: ordinary Tasks and interactive Sessions have no
 * registered observer and retain their existing command path.
 */
export type OrchestrationTurnAdmission = (input: {
  threadId: string;
  /**
   * #4511: who caused the turn, classified by the server
   * (`classifyTurnDispatchOrigin`): `interactive` only for a person's own
   * authenticated send. Absent where the seam cannot know (a prepared-turn
   * resume), which an observer must treat as not a person's turn.
   */
  dispatchOrigin?: TurnDispatchOrigin;
}) =>
  | {
      allowed: true;
      /**
       * #5869: the turn belongs to a stepped automation run. The service
       * then calls the adapter under the ground that adapter declares
       * (`runSteppedTurn`), and refuses an adapter that declares none.
       */
      steppedAutomation?: true;
    }
  | { allowed: false; reason: string };

/**
 * archive#685 choke point: compose ambient, model-facing context into the turn's
 * model input while keeping the typed text available as `displayInput` for
 * transcript-facing events (`turn.started` prompt). Preserve the raw context
 * for adapters that need the original boundary.
 */
function composeAmbientSendTurnInput(
  commandInput: OrchestrationSendTurnInput,
): ProviderSendTurnInput {
  const { ambientContext, ...turnInput } = commandInput;
  const composed = composeAmbientTurnText(ambientContext, turnInput.input);
  if (composed === turnInput.input) {
    return turnInput;
  }
  return {
    ...turnInput,
    input: composed,
    displayInput: turnInput.input,
    ambientContext,
  };
}

/**
 * archive#895 wave C (instructionsInFirstTurn): read the pending first-turn
 * authored prompt off a session's own event log — the same receipt
 * `session-agent-resolution.ts` stamps into `session.started` metadata
 * before any turn dispatches (`report.systemPrompt.channel === 'first-turn'`
 * with a `firstTurnInstructions` string). Every delivering adapter spreads
 * `input.metadata` into its `session.started`/`session.configured` publish
 * (see e.g. `muse-adapter.ts`), so the receipt lands durably before this
 * function ever runs — mirrors `station-control-delegation.ts`'s
 * `capabilityDeliveryReport` fold for this narrower need (only the
 * systemPrompt entry, only the first-turn shape).
 *
 * Returns `undefined` once a `turn.started` already exists for this
 * session: that is the session's genuine first turn having already
 * happened, and the ONLY signal this function needs to never re-prepend —
 * every later `sendTurn` dispatch on the same session sees its own prior
 * `turn.started` in the event log it reads. Checked over the whole log
 * rather than short-circuiting mid-scan, so this holds regardless of a
 * session.configured event's position relative to turn.started.
 */
/**
 * Whether a turn has started since the engine's context last began: the
 * session's start, or a later point where the engine replaced the
 * conversation with a new engine session that holds none of it (an ACP
 * reattach that started fresh, `ACP_SESSION_STARTED_FRESH_CODE`). What the
 * first turn delivers (the authored prompt, Station's instructions, a Task
 * brief) is delivered again on the first turn after such a point, because
 * the new engine session never received it.
 */
function turnStartedSinceEngineContextBegan(
  events: readonly { method?: unknown; code?: unknown }[],
): boolean {
  let began = 0;
  events.forEach((event, index) => {
    if (
      event.method === 'runtime.warning' &&
      event.code === ACP_SESSION_STARTED_FRESH_CODE
    )
      began = index + 1;
  });
  for (let index = began; index < events.length; index += 1)
    if (events[index]?.method === 'turn.started') return true;
  return false;
}

function pendingFirstTurnInstructions(
  events: readonly { method?: unknown; metadata?: unknown; code?: unknown }[],
): string | undefined {
  if (turnStartedSinceEngineContextBegan(events)) return undefined;
  let firstTurnInstructions: string | undefined;
  for (const event of events) {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    ) {
      continue;
    }
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? (event.metadata as Record<string, unknown>)
        : undefined;
    const report = metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
      | SessionCapabilityDeliveryMetadata
      | undefined;
    const systemPrompt = report?.systemPrompt;
    if (
      systemPrompt?.channel === 'first-turn' &&
      typeof systemPrompt.firstTurnInstructions === 'string'
    ) {
      firstTurnInstructions = systemPrompt.firstTurnInstructions;
    }
  }
  return firstTurnInstructions;
}

function stationInstructionsForTurn(
  events: readonly { method?: unknown; metadata?: unknown; code?: unknown }[],
): { text?: string; receipt?: TurnProvenanceStationInstructions } {
  if (turnStartedSinceEngineContextBegan(events)) return {};
  let receipt: SessionCapabilityDeliveryMetadata['stationInstructions'];
  let toolServers: SessionCapabilityDeliveryMetadata['toolServers'];
  for (const event of events) {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    )
      continue;
    const metadata = event.metadata as Record<string, unknown> | undefined;
    const report = metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
      | SessionCapabilityDeliveryMetadata
      | undefined;
    if (event.method === 'session.started' || report?.stationInstructions)
      receipt = report?.stationInstructions;
    if (event.method === 'session.started' || report?.toolServers)
      toolServers = report?.toolServers;
  }
  if (!receipt) return {};
  if (receipt.channel === 'none')
    return { receipt: parseTurnProvenanceStationInstructions(receipt) };
  const firstTurn = receipt.channel === 'first-turn';
  const text = firstTurn ? receipt.firstTurnText : receipt.appendText;
  if (typeof text !== 'string') return {};
  const withheld =
    firstTurn &&
    (toolServers?.undelivered?.some(
      (entry) => entry.id === 'station-control',
    ) ||
      (Array.isArray(toolServers?.delivered) &&
        !toolServers.delivered.includes('station-control')));
  const delivered = firstTurn
    ? withheld
      ? false
      : toolServers?.delivered?.includes('station-control') || undefined
    : receipt.delivered;
  return {
    text: firstTurn && !withheld ? text : undefined,
    receipt: parseTurnProvenanceStationInstructions({
      ...receipt,
      bytes: receipt.bytes ?? Buffer.byteLength(text),
      delivered,
      text,
    }),
  };
}

/**
 * #5062/#5065: the Project context the start recorded
 * (`PROJECT_SESSION_CONTEXT_METADATA_KEY`), while the engine's context has
 * had no turn yet. Same first-turn rule as {@link pendingTaskBrief}; a record
 * of any other shape composes nothing.
 */
function pendingProjectSessionContext(
  events: readonly { method?: unknown; metadata?: unknown; code?: unknown }[],
): ProjectSessionContext | undefined {
  if (turnStartedSinceEngineContextBegan(events)) return undefined;
  let context: ProjectSessionContext | undefined;
  for (const event of events) {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    )
      continue;
    const record =
      event.metadata && typeof event.metadata === 'object'
        ? (event.metadata as Record<string, unknown>)[
            PROJECT_SESSION_CONTEXT_METADATA_KEY
          ]
        : undefined;
    const parsed = parseProjectSessionContext(record);
    if (parsed) context = parsed;
  }
  return context;
}

function taskBriefStartRecord(brief: {
  digest: string;
  text: string;
  mandatoryContextDigest?: string;
  learningContributions?: readonly LearningReviewRevisionRef[];
  retainedByBoundary?: boolean;
}) {
  return {
    version: TASK_BRIEF_VERSION,
    digest: brief.digest,
    text: brief.text,
    learningContributions: brief.learningContributions ?? [],
    ...(brief.retainedByBoundary ? { retainedByBoundary: true } : {}),
    ...(brief.mandatoryContextDigest
      ? { mandatoryContextDigest: brief.mandatoryContextDigest }
      : {}),
  };
}

/**
 * The engine now running this session resumed an existing native transcript,
 * read from its latest `session.started` (the adapter's recorded fact).
 */
function resumesNativeTranscript(
  events: readonly { method?: unknown; metadata?: unknown }[],
): boolean {
  let started: (typeof events)[number] | undefined;
  for (let index = events.length - 1; index >= 0 && !started; index -= 1)
    if (events[index].method === 'session.started') started = events[index];
  return (
    !!started?.metadata &&
    typeof started.metadata === 'object' &&
    sessionStartedResumedNativeSession({
      metadata: started.metadata as Record<string, unknown>,
    })
  );
}

/**
 * Epic #4003: the Task brief the start recorded (`TASK_BRIEF_METADATA_KEY`),
 * while the session has had no turn yet. Same first-turn rule as
 * `pendingFirstTurnInstructions` above; a record of any other shape, or a
 * text past the brief's own bound, composes nothing.
 */
function pendingTaskBrief(
  events: readonly { method?: unknown; metadata?: unknown; code?: unknown }[],
):
  | {
      digest: string;
      text: string;
      learningContributions: readonly LearningReviewRevisionRef[];
      retainedByBoundary: boolean;
      mandatoryContextDigest?: string;
    }
  | undefined {
  if (turnStartedSinceEngineContextBegan(events)) return undefined;
  let brief:
    | {
        digest: string;
        text: string;
        learningContributions: readonly LearningReviewRevisionRef[];
        retainedByBoundary: boolean;
        mandatoryContextDigest?: string;
      }
    | undefined;
  for (const event of events) {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    ) {
      continue;
    }
    const record =
      event.metadata && typeof event.metadata === 'object'
        ? (event.metadata as Record<string, unknown>)[TASK_BRIEF_METADATA_KEY]
        : undefined;
    if (!record || typeof record !== 'object') continue;
    const { version, digest, text } = record as Record<string, unknown>;
    if (
      version === TASK_BRIEF_VERSION &&
      typeof digest === 'string' &&
      typeof text === 'string' &&
      text.length > 0 &&
      text.length <= TASK_BRIEF_MAX_CHARS
    ) {
      const refs = (record as Record<string, unknown>).learningContributions;
      const learningContributions =
        refs === undefined ? [] : parseLearningContextContributions(refs);
      if (!learningContributions)
        throw new Error('Stored Task learning contributions are invalid');
      const mandatoryContextDigest = (record as Record<string, unknown>)
        .mandatoryContextDigest;
      if (
        mandatoryContextDigest !== undefined &&
        (typeof mandatoryContextDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(mandatoryContextDigest))
      )
        throw new Error('Stored mandatory Task context digest is invalid');
      brief = {
        ...(typeof mandatoryContextDigest === 'string'
          ? { mandatoryContextDigest }
          : {}),
        digest,
        text,
        learningContributions,
        retainedByBoundary:
          (record as Record<string, unknown>).retainedByBoundary === true,
      };
    }
  }
  return brief;
}

/**
 * Strip client-supplied server-owned receipt metadata before
 * resolution/dispatch. The route schema's `metadata` field is an untyped
 * `z.record(z.unknown())` (unlike the rest of `startSession`'s input, which
 * strips unknown keys), so a client could otherwise forge this reserved,
 * server-owned receipt key. Returns `input` unchanged when nothing to strip
 * (the common case) rather than always allocating a new metadata object.
 */
function stripReservedCapabilityMetadata<
  T extends {
    metadata?: Record<string, unknown>;
    modelOptions?: Record<string, unknown>;
  },
>(input: T): T {
  const metadata = stripReservedOrchestrationMetadata(input.metadata);
  const modelOptions = stripReservedOrchestrationMetadata(input.modelOptions);
  if (metadata === input.metadata && modelOptions === input.modelOptions) {
    return input;
  }
  return { ...input, metadata, modelOptions } as T;
}

/**
 * #484 phase A: verify the ACTUAL prepared provider input against the
 * server-minted admitted coordinate adjacent to the adapter invocation. A
 * re-derived cwd (e.g. `resolveStartSessionCwd` falling back to the compat
 * project default), a re-targeted thread, or a project-slug mismatch
 * refuses BEFORE the effect instead of executing a workspace the admission
 * never named. Paths compare normalized (`~/x` and its spelled-out form
 * are the same checkout); an absent cwd or project can never satisfy a
 * present admission. No-op when the caller carries no admitted coordinate.
 */
function verifyReceiverStartEffect(
  admission: ReceiverExecutionEffectAdmission | undefined,
  actual: {
    threadId: string;
    cwd?: string;
    projectSlug?: unknown;
    consent?: PortableExecutionConsentIdentity | undefined;
  },
): void {
  const admitted = admission?.admitted;
  if (!admitted) return;
  const actualCwd =
    actual.cwd === undefined ? undefined : resolve(expandTilde(actual.cwd));
  if (
    actual.threadId !== admitted.threadId ||
    actualCwd !== admitted.cwd ||
    actual.projectSlug !== admitted.projectSlug
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_unavailable',
      'The offered Project resource is unavailable.',
    );
  // A directory is NOT a project identity: when the prepared input states a
  // portable consent identity it must be the admitted one — a different
  // stated association is never silently mapped onto the admitted checkout.
  // #484 continuation: the stated incarnation must match too — a start
  // prepared for a successor incarnation never executes under this
  // admission.
  if (
    actual.consent &&
    (actual.consent.portableProjectId !== admitted.portableProjectId ||
      actual.consent.resourceId !== admitted.resourceId ||
      (actual.consent.localProjectId !== undefined &&
        actual.consent.localProjectId !== admitted.localProjectId))
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_unavailable',
      'The offered Project resource is unavailable.',
    );
}

/**
 * #484 continuation: the refusal for a marked portable thread that arrives
 * at an effect WITHOUT a fresh admission. A pre-incarnation (two-field)
 * marker fails closed with the named stale outcome — its association
 * cannot be proven and it requires a new explicit execution — while a
 * fully-identified marker refuses for lack of a current offer. Unmarked
 * threads never reach here (the callers check first).
 */
function portableRefusalForUnadmittedThread(
  persistedConsent: PortableExecutionConsentIdentity | undefined,
): ReceiverExecutionRefusal {
  if (persistedConsent && !persistedConsent.localProjectId)
    return new ReceiverExecutionRefusal(
      'receiver_execution_consent_stale',
      RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_consent_stale,
    );
  return new ReceiverExecutionRefusal(
    'receiver_execution_not_offered',
    'This portable task cannot continue without a current execution offer for its Project resource.',
  );
}

/**
 * #484 phase A follow-up: verify a turn against the ACTUAL persisted/runtime
 * session — not just the turn input's thread id. A turn carries no
 * cwd/project of its own, so the input coordinate cannot prove the provider
 * state: the thread's live session may run in another checkout (a colliding
 * reattach the start guard refused is gone, but a swapped/restored runtime
 * row is still the wrong engine). The live read-model session wins; the
 * durable `provider_session_state` row is the boot-recovery fallback. A
 * session that cannot name its directory cannot prove it is the admitted
 * checkout, so a missing cwd refuses.
 *
 * A directory is NOT a project identity: two projects can legitimately
 * share a path. So the admitted portable association must ALSO be proven
 * against the thread's OWN server-owned persisted consent
 * (`persistedConsent`, any-marker-wins over the binding history — the read
 * a metadata-dropping adapter cannot erase): absent or different
 * portableProjectId/resourceId refuses, even when the cwd matches. An
 * unmarked legacy session is never implicitly promoted into a portable
 * project. `startedMeta` is the latest `session.configured`/
 * `session.started` metadata when the caller has it: a STATED project or
 * consent identity there must agree too (a different stated association is
 * never silently mapped), but the authoritative proof is the persisted
 * history, not the latest event alone — adapters publish `session.configured`
 * with reconstructed metadata that can omit the marker.
 */
function verifyReceiverTurnEffect(
  admitted: NonNullable<ReceiverExecutionEffectAdmission['admitted']>,
  actualSession: { threadId?: string; cwd?: string } | undefined,
  startedMeta: Record<string, unknown> | undefined,
  persistedConsent: PortableExecutionConsentIdentity | undefined,
): void {
  const actualCwd =
    actualSession?.cwd === undefined
      ? undefined
      : resolve(expandTilde(actualSession.cwd));
  if (
    actualSession?.threadId !== admitted.threadId ||
    actualCwd !== admitted.cwd
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_unavailable',
      'The offered Project resource is unavailable.',
    );
  // #484 continuation: the thread's OWN persisted association must prove
  // the exact admitted portable identity AND the exact admitted ORIGINAL
  // incarnation — a pre-incarnation marker fails closed stale, a replaced
  // incarnation refuses unavailable. Never promoted by cwd alone.
  requirePortableIncarnationMatch(admitted, persistedConsent);
  const metaProject = startedMeta?.projectSlug;
  if (metaProject !== undefined && metaProject !== admitted.projectSlug)
    throw new ReceiverExecutionRefusal(
      'receiver_execution_unavailable',
      'The offered Project resource is unavailable.',
    );
  const statedConsent = portableConsentOfStartedMetadata(startedMeta);
  if (
    statedConsent &&
    (statedConsent.portableProjectId !== admitted.portableProjectId ||
      statedConsent.resourceId !== admitted.resourceId ||
      (statedConsent.localProjectId !== undefined &&
        statedConsent.localProjectId !== admitted.localProjectId))
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_unavailable',
      'The offered Project resource is unavailable.',
    );
}

/**
 * #484 phase A follow-up: the consent-marker reader lives in
 * `project-contribution-service.ts` (shared with the session command
 * module); the history scan below is the service's event-store application
 * of it.
 */

/** True when `candidate` is `root` itself or a directory inside it. */
function isWithinDirectory(root: string, candidate: string): boolean {
  return candidate === root || isCanonicalPathStrictlyWithin(root, candidate);
}

/**
 * archive#686/#791/#1011: decide the working directory an engine session launches
 * in. This is the ONE place a session's `cwd` is settled, and every provider
 * reaches its adapter through it, so a fix here covers Claude, Codex,
 * ACP-connected CLIs, and Station's own agent relay alike.
 *
 * archive#1011 was a family of fail-open branches: whenever this returned the input
 * unchanged, the adapter spawned the engine with no `cwd` at all and the
 * process simply inherited the SERVER's working directory — `$HOME` in the
 * desktop app. A chat the UI shows as bound to a project then read and wrote
 * the wrong files. So the rule is now: a project-bound chat either launches
 * in a real, resolved directory or fails loudly enough to name the project
 * and the path.
 *
 * Resolution order and the reasoning behind each edge case:
 *
 * - Every `cwd` — the project's `workingDirectory` (stored with a literal
 *   `~`, see terminal-service) and any caller-supplied one — is
 *   tilde-expanded and resolved to an absolute path. Callers that pass a
 *   project path through verbatim (`station chat --project=<slug>`,
 *   `station-control-delegation.ts`) were handing adapters a literal
 *   `~/dev/...` that no `chdir` can satisfy; the engine then failed to launch
 *   behind an adapter-specific error that named neither the project nor the
 *   path.
 * - A `projectSlug` this Station does not have is a broken binding, not a
 *   global chat: fail loudly instead of silently launching in the server's
 *   directory.
 * - A project WITHOUT a `workingDirectory` is deliberately NOT an error.
 *   Such a project is an organizational/knowledge scope, not a directory
 *   binding — Station seeds exactly one (`default`) — so a chat in it is a
 *   global chat and must keep behaving like one. Since archive#1042 that means an
 *   explicit `$HOME`, not an inherited server directory; archive#1023 extends the
 *   same terminus to the ACP adapter, which was the last engine family whose
 *   chain still ended at `process.cwd()`.
 * - A caller-supplied `cwd` still wins over the project directory (a session
 *   may legitimately be bound to a worktree or subdirectory), but only while
 *   it stays inside the project it claims to be bound to.
 * - A resolved directory that does not exist fails closed (archive#791).
 *
 * archive#1501: `observeShadow` is a NON-AUTHORITATIVE observer of
 * this function's project resolution. Every branch below behaves exactly as
 * it did before — the shadow is dispatched and discarded, never awaited and
 * never consulted. See `project-resource-shadow.ts` for why the migration is
 * shadowed before it is flipped.
 */
/**
 * Replaces any caller-supplied `localProjectId` with the id of the project
 * `metadata.projectSlug` names in this Station's own list, or removes it.
 * A caller can therefore never assert one.
 *
 * Meaning (R3): `localProjectId` is "the Project named at start AND
 * verified to contain the session's working directory". It is stamped only
 * when the resolved start `cwd` lies inside that Project's
 * resolved execution root, or is exactly the server-admitted secondary
 * resource or provisioned worktree bound to this thread and Project. A Project with no
 * directory, or a start whose cwd is elsewhere, is named but unverified:
 * it gets no id and an explicit `localProjectIdRefused: true`, so a reader
 * cannot fall back to looking the slug up.
 *
 * Runtime composition canonicalizes the root and cwd before containment.
 * Embedded callers without a resource resolver retain lexical containment;
 * server-admitted workspaces retain their exact admitted coordinate.
 */
async function withSessionLocalProjectId(
  input: ProviderSessionStartInput,
  listProjects?: () => AttachedProjectRoot[],
  admittedWorkspace?: { threadId: string; projectSlug?: string; cwd: string },
  resolveProjectDirectory?: (slug: string) => Promise<string | undefined>,
): Promise<ProviderSessionStartInput> {
  const metadata = input.metadata;
  if (!metadata) return input;
  const { [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: _untrusted, ...rest } =
    metadata;
  const slug =
    typeof metadata.projectSlug === 'string' && metadata.projectSlug
      ? metadata.projectSlug
      : undefined;
  const project = slug
    ? listProjects?.().find((entry) => entry.slug === slug)
    : undefined;
  const cwd = input.cwd ? resolve(expandTilde(input.cwd)) : undefined;
  const admittedCwd =
    cwd !== undefined &&
    admittedWorkspace?.threadId === input.threadId &&
    admittedWorkspace.projectSlug === slug &&
    admittedWorkspace.cwd === cwd;
  const resolvedRoot =
    !admittedCwd && slug && resolveProjectDirectory
      ? await resolveProjectDirectory(slug)
      : project?.workingDirectory;
  const currentProject = slug
    ? listProjects?.().find((entry) => entry.slug === slug)
    : undefined;
  const root = resolvedRoot
    ? resolveProjectDirectory && !admittedCwd
      ? canonicalPath(resolvedRoot)
      : resolve(expandTilde(resolvedRoot))
    : undefined;
  const cwdVerified =
    cwd !== undefined &&
    ((root !== undefined && isWithinDirectory(root, cwd)) || admittedCwd);
  const id =
    cwdVerified && currentProject?.id === project?.id ? project?.id : undefined;
  if (typeof id === 'string' && id)
    return {
      ...input,
      metadata: { ...rest, [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: id },
    };
  if (project)
    return {
      ...input,
      metadata: {
        ...rest,
        [SESSION_LOCAL_PROJECT_ID_REFUSED_METADATA_KEY]: true,
      },
    };
  return _untrusted === undefined ? input : { ...input, metadata: rest };
}

/**
 * #3800: stamps `SESSION_CONFINEMENT_ROOT_METADATA_KEY`
 * (`sessionConfinementRoot`) from this Station's own Project list and the
 * resolved start cwd, replacing whatever the caller sent.
 */
function withSessionConfinementRoot(
  input: ProviderSessionStartInput,
  listProjects?: () => AttachedProjectRoot[],
  admittedWorkspace?: { threadId: string; cwd: string },
): ProviderSessionStartInput {
  const { [SESSION_CONFINEMENT_ROOT_METADATA_KEY]: _untrusted, ...rest } =
    input.metadata ?? {};
  const root = sessionConfinementRoot(input.cwd, listProjects?.() ?? [], {
    ...(typeof input.metadata?.projectSlug === 'string'
      ? { projectSlug: input.metadata.projectSlug }
      : {}),
    ...(admittedWorkspace?.threadId === input.threadId
      ? { admittedCwd: admittedWorkspace.cwd }
      : {}),
  });
  return {
    ...input,
    metadata: { ...rest, [SESSION_CONFINEMENT_ROOT_METADATA_KEY]: root },
  };
}

// Runtime composition resolves the current local resource before containment and
// engine invocation. Embedded consumers without that callback retain legacy cwd
// behavior; recovered sessions with a persisted cwd retain their original path.
async function resolveStartSessionCwd(
  input: ProviderSessionStartInput,
  listProjects?: () => AttachedProjectRoot[],
  observeShadow?: (sample: CwdShadowSample) => void,
  admittedWorkspace?: ForegroundInvocationAdmission['provisionedWorkspace'],
  resolveProjectDirectory?: (slug: string) => Promise<string | undefined>,
  /**
   * #4389: the folder a chat with no Project and no folder runs in, or
   * `undefined` for the home folder. Only a new start passes it; recovery of
   * a session with no recorded folder keeps the home default.
   */
  noProjectChatFolder?: () => Promise<string | undefined>,
  worktreeCwd?: string,
  stationIsolationDefault?: OrchestrationServiceOptions['resolveStationDefaultWorkspaceIsolation'],
): Promise<ProviderSessionStartInput> {
  const rawProjectSlug = input.metadata?.projectSlug;
  const projectSlug =
    typeof rawProjectSlug === 'string' && rawProjectSlug
      ? rawProjectSlug
      : undefined;
  let suppliedCwd = input.cwd ? resolve(expandTilde(input.cwd)) : undefined;
  if (
    admittedWorkspace &&
    (admittedWorkspace.threadId !== input.threadId ||
      admittedWorkspace.projectSlug !== projectSlug ||
      admittedWorkspace.cwd !== suppliedCwd)
  )
    throw new Error(
      'The owned conversation worktree binding does not match this Session.',
    );

  // `listProjects` is optional on the service options, so an installation
  // that never wired it cannot resolve project bindings at all. Keep the
  // input untouched there rather than failing every project-bound chat on a
  // server-wiring defect the user cannot act on.
  let projectCwd: string | undefined;
  let projectIsolationDefault: WorkspaceIsolationMode | undefined;
  if (projectSlug && listProjects) {
    const project = listProjects().find((entry) => entry.slug === projectSlug);
    if (!project) {
      sessionCwdResolution.add(1, {
        provider: input.provider,
        source: 'project',
        outcome: 'rejected',
        reason: 'project_not_found',
      });
      // Shadowed BEFORE the throw: this branch is a real resolution outcome
      // and skipping it would leave the loudest fail-closed path unobserved.
      dispatchCwdShadow(observeShadow, {
        projectSlug,
        provider: input.provider,
        projectNotFound: true,
      });
      throw new Error(
        `Chat is bound to project '${projectSlug}', which this Station does not have. Reopen the chat under an existing project, or recreate the project.`,
      );
    }
    projectIsolationDefault = project.defaultWorkspaceIsolation;
    projectCwd = project.workingDirectory
      ? resolve(expandTilde(project.workingDirectory))
      : undefined;
    dispatchCwdShadow(observeShadow, {
      projectSlug,
      provider: input.provider,
      projectCwd,
    });
  }

  if (projectSlug && resolveProjectDirectory && !admittedWorkspace) {
    const resolvedRoot = await resolveProjectDirectory(projectSlug);
    if (resolvedRoot && !existsSync(resolvedRoot))
      throw new Error(
        `Project '${projectSlug}' working directory no longer exists: ${resolvedRoot}`,
      );
    projectCwd = resolvedRoot ? canonicalPath(resolvedRoot) : undefined;
    if (suppliedCwd && existsSync(suppliedCwd))
      suppliedCwd = canonicalPath(suppliedCwd);
  }

  const isolation =
    input.workspaceIsolation?.mode ??
    (projectSlug && stationIsolationDefault
      ? resolveWorkspaceIsolationMode(
          projectIsolationDefault,
          projectIsolationDefault === undefined
            ? await stationIsolationDefault()
            : undefined,
        )
      : projectIsolationDefault);
  let cwd: string | undefined;
  if (isolation === 'worktree') {
    cwd = worktreeCwd;
    if (
      !cwd ||
      cwd !== suppliedCwd ||
      !existsSync(cwd) ||
      (projectCwd &&
        (cwd === projectCwd ||
          (existsSync(projectCwd) &&
            canonicalPath(cwd) === canonicalPath(projectCwd))))
    )
      throw new WorktreeUnavailableError();
  } else {
    cwd = suppliedCwd ?? projectCwd;
  }
  if (!cwd) {
    // archive#1023: never inherit the server process's cwd — on a desktop install
    // that happened to be $HOME, but from a dev checkout or a service it is
    // the install root, and the UI promises "~ (defaults to home)" for a
    // directory-less project. Make the promise true everywhere. The seeded
    // `default` project (no workingDirectory) and unbound chats both land
    // here; the resolver's product-side follow-ups in archive#1023 still apply.
    //
    // ACP (and OpenCode, which runs saved ACP connections the same way:
    // `isAcpFamilyEngine`) is still excluded here, for the same reason as before: its adapter
    // carries a connection-level fallback (`config.cwd`) that only the
    // adapter can see, and defaulting unconditionally here would permanently
    // shadow it. Since archive#1403, the adapter ends that chain in a private,
    // Station-managed workspace and fails closed if it cannot prepare one;
    // it records that final outcome on this instrument.
    //
    // #4389: a chat with no Project runs in a private scratch folder of its
    // own rather than the whole home folder, unless this Station opted out
    // (`AppConfig.noProjectChatFolder: 'home'`) or the conversation already
    // ran somewhere (the callback returns that folder).
    if (
      !projectSlug &&
      !isAcpFamilyEngine(input.provider) &&
      noProjectChatFolder
    ) {
      const folder = await noProjectChatFolder();
      if (folder) {
        sessionCwdResolution.add(1, {
          provider: input.provider,
          source: 'none',
          outcome: 'no_project_folder',
          reason: 'unbound_chat',
        });
        return { ...input, cwd: folder, cwdDefaulted: true };
      }
    }
    const home = isAcpFamilyEngine(input.provider)
      ? undefined
      : safeHomeDirectory();
    if (home) {
      sessionCwdResolution.add(1, {
        provider: input.provider,
        source: 'none',
        outcome: 'defaulted_home',
        reason: projectSlug ? 'project_without_directory' : 'unbound_chat',
      });
      // archive#1174: this cwd is a default, not a real project/user
      // binding — see cwdDefaulted's doc comment on ProviderSessionStartInput.
      return { ...input, cwd: home, cwdDefaulted: true };
    }
    sessionCwdResolution.add(1, {
      provider: input.provider,
      source: 'none',
      outcome: isAcpFamilyEngine(input.provider) ? 'deferred' : 'inherited',
      reason: isAcpFamilyEngine(input.provider)
        ? 'acp_connection_default'
        : 'home_unavailable',
    });
    // archive#1174: still no real project/user cwd, even though this
    // degenerate-host/ACP branch leaves `cwd` itself untouched.
    return { ...input, cwdDefaulted: true };
  }

  if (
    projectCwd &&
    suppliedCwd &&
    !isWithinDirectory(projectCwd, suppliedCwd) &&
    !(
      admittedWorkspace?.threadId === input.threadId &&
      admittedWorkspace.projectSlug === projectSlug &&
      admittedWorkspace.cwd === suppliedCwd
    )
  ) {
    sessionCwdResolution.add(1, {
      provider: input.provider,
      source: 'explicit',
      outcome: 'rejected',
      reason: 'outside_project',
    });
    throw new Error(
      `Requested working directory ${suppliedCwd} is outside project '${projectSlug}' (${projectCwd}).`,
    );
  }

  // Fail closed on a stale or deleted directory rather than handing it to the
  // adapter (archive#791). Dropping the cwd instead would be worse than an error: the
  // adapter would spawn in whatever the server's cwd happens to be — usually
  // the install root — so an agent asked to work on a project would quietly
  // read and write somewhere else entirely. Failing here names the project and
  // the path; failing at spawn produces an adapter-specific message that does
  // not.
  if (!existsSync(cwd)) {
    sessionCwdResolution.add(1, {
      provider: input.provider,
      source: suppliedCwd ? 'explicit' : 'project',
      outcome: 'rejected',
      reason: 'missing_directory',
    });
    throw new Error(
      projectSlug && cwd === projectCwd
        ? `Project '${projectSlug}' working directory no longer exists: ${cwd}`
        : `Requested working directory does not exist: ${cwd}`,
    );
  }

  sessionCwdResolution.add(1, {
    provider: input.provider,
    source: suppliedCwd ? 'explicit' : 'project',
    outcome: 'resolved',
    reason: projectSlug ? 'project_bound' : 'unbound_chat',
  });
  return { ...input, cwd };
}

const announcedStartObservers = new WeakMap<
  ProviderAdapterShape,
  Map<string, Map<OrchestrationService, () => void>>
>();

/** RD-1: the command came from a device paired with limited access. */
function originNarrowed(origin: ClientOrigin | undefined): boolean {
  const actor = origin?.actor as { standing?: unknown } | undefined;
  return actor?.standing === 'narrowed';
}

export class OrchestrationService {
  private readonly toolRestrictions = new Map<
    string,
    { restriction: SessionToolRestriction; adapter: ProviderAdapterShape }
  >();

  private assertActivationAccess(
    threadId: string,
    clientTurnId?: string,
  ): void {
    const restriction = sessionToolRestriction(threadId);
    if (
      this.toolRestrictions.get(threadId)?.restriction !== restriction ||
      (restriction &&
        clientTurnId !== undefined &&
        restriction.clientTurnId !== clientTurnId)
    )
      throw new Error('group_sync_activation_changed');
  }

  private isRetainedSyncOwner(
    threadId: string,
    context: Parameters<OrchestrationService['dispatchWithReceipt']>[1],
  ): boolean {
    return (
      !!context?.userId &&
      !context.tenantExecutionContext &&
      sameOwner(
        this.sessionAuthz.sessionOwnerUserId(threadId),
        context.userId,
      ) &&
      this.canUserMutateSession(
        threadId,
        context.userId,
        undefined,
        originNarrowed(context.clientOrigin),
      )
    );
  }

  // The group host owns the durable attempt and authorizes its Session.
  async assertRetainedSessionSyncAvailable(
    threadId: string,
    context: Parameters<OrchestrationService['dispatchWithReceipt']>[1],
  ): Promise<void> {
    await this.qualifyRetainedSync(
      threadId,
      context ? { ...context } : undefined,
    );
  }

  private async qualifyRetainedSync(
    threadId: string,
    context: Parameters<OrchestrationService['dispatchWithReceipt']>[1],
  ) {
    this.initialize();
    const session = this.sessionReadModel.get(threadId);
    const adapter =
      session && this.options.adapterRegistry.get(session.provider);
    const inspectRuntime = adapter?.assertContextSyncRuntime;
    const readNativeIdentity = adapter?.nativeSessionIdentity;
    const observeExit = adapter?.engineEnded;
    if (
      !this.options.eventStore ||
      !session ||
      session.persistSession === false ||
      !adapter ||
      adapter.provider !== session.provider ||
      !inspectRuntime ||
      !readNativeIdentity ||
      !observeExit ||
      !this.isRetainedSyncOwner(threadId, context) ||
      this.persistedPortableConsentOfThread(threadId)
    )
      throw new Error('group_sync_unavailable');

    const provider = session.provider;
    const nativeSessionId = readNativeIdentity.call(
      adapter,
      session.resumeCursor,
    )?.sessionId;
    const nativeBindingKey =
      this.preparedTurnBinding(threadId).nativeBindingKey;
    if (!nativeSessionId || typeof nativeBindingKey !== 'string')
      throw new Error('group_sync_unavailable');

    const isCurrent = () =>
      this.sessionReadModel.get(threadId)?.provider === provider &&
      this.isAdapterCurrent(adapter) &&
      adapter.assertContextSyncRuntime === inspectRuntime &&
      adapter.nativeSessionIdentity === readNativeIdentity &&
      adapter.engineEnded === observeExit;

    await inspectRuntime.call(adapter);

    const retained = this.sessionReadModel.get(threadId);
    if (
      !retained ||
      retained.persistSession === false ||
      !isCurrent() ||
      readNativeIdentity.call(adapter, retained.resumeCursor)?.sessionId !==
        nativeSessionId ||
      this.preparedTurnBinding(threadId).nativeBindingKey !==
        nativeBindingKey ||
      !this.isRetainedSyncOwner(threadId, context) ||
      this.persistedPortableConsentOfThread(threadId)
    )
      throw new Error('group_sync_unavailable');
    return { adapter, nativeSessionId, nativeBindingKey, isCurrent };
  }

  /** One reserved attempt in the existing conversation; the caller owns its durable receipt. */
  async syncRetainedSession(input: {
    threadId: string;
    prompt: string;
    clientTurnId: string;
    signal: AbortSignal;
    assertCurrent(): void;
    context: Parameters<OrchestrationService['dispatchWithReceipt']>[1];
  }): Promise<{
    sessionId: string;
    nativeSessionId: string;
    nativeIdentityHash: string;
    turnId: string;
    terminalEventId: string;
    output: string;
    toolCalls: number;
  }> {
    const { threadId, prompt, clientTurnId, signal } = input;
    const assertCurrent = input.assertCurrent.bind(input);
    const context = input.context ? { ...input.context } : undefined;
    this.initialize();
    assertCurrent();
    signal.throwIfAborted();
    const { adapter, nativeSessionId, nativeBindingKey, isCurrent } =
      await this.qualifyRetainedSync(threadId, context);
    assertCurrent();
    signal.throwIfAborted();
    if (
      !isCurrent() ||
      !this.isRetainedSyncOwner(threadId, context) ||
      this.persistedPortableConsentOfThread(threadId) ||
      this.toolRestrictions.has(threadId) ||
      this.startsUnderway.has(threadId) ||
      this.materializingSessions.has(threadId) ||
      this.sendTurnsInDispatch.has(threadId)
    )
      throw new Error('group_sync_unavailable');
    const assertOwnsActivation = () => {
      if (
        this.toolRestrictions.get(threadId)?.restriction !== restriction ||
        !isCurrent()
      )
        throw new Error('group_sync_activation_changed');
    };
    const restriction: SessionToolRestriction = {
      threadId,
      nativeSessionId,
      nativeBindingKey,
      generation: crypto.randomUUID(),
      clientTurnId,
      assertCurrent: () => {
        assertCurrent();
        assertOwnsActivation();
        if (signal.aborted || !this.isRetainedSyncOwner(threadId, context))
          throw new Error('group_sync_activation_changed');
      },
    };
    this.toolRestrictions.set(threadId, { restriction, adapter });
    return withSessionToolRestriction(restriction, async () => {
      let released = true;
      let startedTurnId: string | undefined;
      const park = (assertStopCurrent: () => void) =>
        this.parkIdleSession(threadId, adapter, Date.now(), 0, undefined, {
          requireObservedExit: true,
          beforeStop: () => {
            assertStopCurrent();
            released = false;
          },
        });
      try {
        const live = this.sessionAdapters.get(threadId);
        if (live) {
          if (live !== adapter || !(await park(restriction.assertCurrent)))
            throw new Error('group_sync_session_busy');
          released = true;
        }
        restriction.assertCurrent();
        released = false;
        const recovered = await this.materializeRecoveredSession(threadId);
        restriction.assertCurrent();
        if (
          recovered !== adapter ||
          adapter.nativeSessionIdentity?.(
            this.sessionReadModel.get(threadId)?.resumeCursor,
          )?.sessionId !== nativeSessionId ||
          this.preparedTurnBinding(threadId).nativeBindingKey !==
            nativeBindingKey
        )
          throw new Error('group_sync_identity_changed');
        const startSequence =
          this.options.eventStore?.latestEventByMethods(threadId, [
            'session.started',
            'session.configured',
            'turn.completed',
            'session.exited',
            'runtime.error',
          ])?.sequence ?? 0;
        const sent = await this.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId,
              input: prompt,
              clientTurnId,
              signal,
            },
          },
          context,
        );
        const result = sent.result;
        if (
          !result ||
          !('turnId' in result) ||
          typeof result.turnId !== 'string'
        )
          throw new Error('group_sync_turn_unknown');
        const turnId = result.turnId;
        startedTurnId = turnId;
        let afterSequence = startSequence;
        let toolCalls = 0;
        for (;;) {
          restriction.assertCurrent();
          const page = await this.readSessionEventPage(threadId, {
            afterSequence,
            limit: 200,
            authority: INTERNAL_SESSION_READ_SCOPE,
          });
          restriction.assertCurrent();
          if (!page) throw new Error('group_sync_turn_unknown');
          for (const entry of page.events) {
            if (entry.sequence !== afterSequence + 1)
              throw new Error('group_sync_evidence_gap');
            afterSequence = entry.sequence;
            const event = entry.event;
            if (
              event.method === 'runtime.error' ||
              event.method === 'session.exited'
            )
              throw new Error('group_sync_turn_failed');
            if (event.turnId !== turnId) continue;
            if (event.method === 'tool.started') toolCalls++;
            if (event.method === 'turn.aborted') {
              startedTurnId = undefined;
              throw new Error('group_sync_turn_failed');
            }
            if (event.method === 'turn.completed') {
              startedTurnId = undefined;
              if (event.finishReason !== 'stop')
                throw new Error('group_sync_turn_failed');
              const terminal =
                this.options.eventStore?.resolveCanonicalEventContent(event) ??
                event;
              if (typeof terminal.outputText !== 'string')
                throw new Error('group_sync_output_unavailable');
              const observedNative = adapter.nativeSessionIdentity?.(
                this.sessionReadModel.get(threadId)?.resumeCursor,
              );
              if (
                observedNative?.sessionId !== nativeSessionId ||
                this.preparedTurnBinding(threadId).nativeBindingKey !==
                  nativeBindingKey
              )
                throw new Error('group_sync_identity_changed');
              const receipt = {
                sessionId: threadId,
                nativeSessionId,
                nativeIdentityHash: `sha256:${crypto
                  .createHash('sha256')
                  .update(JSON.stringify([nativeBindingKey, nativeSessionId]))
                  .digest('hex')}`,
                turnId,
                terminalEventId: event.eventId,
                output: terminal.outputText,
                toolCalls,
              };
              // The accepted terminal belongs to the activation's settlement.
              // Caller expiry can stop delivery without erasing that evidence.
              if (!(await park(assertOwnsActivation)))
                throw new Error('group_sync_release_unknown');
              released = true;
              assertOwnsActivation();
              return receipt;
            }
          }
          if (!page.hasMore) await scheduler.wait(50, { signal });
        }
      } finally {
        const interruptTurnId = startedTurnId;
        if (!released && interruptTurnId) {
          try {
            await this.adapterRetirement.runCleanupWithinDeadline(async () => {
              assertOwnsActivation();
              await adapter.interruptTurn(threadId, interruptTurnId);
            }, 'Retained Session sync interruption');
          } catch {
            // The deadline limits waiting. Only confirmed exit releases the restriction.
          }
        }
        // A failed/ambiguous activation stays fenced until explicit teardown.
        if (
          released &&
          this.toolRestrictions.get(threadId)?.restriction === restriction
        )
          this.toolRestrictions.delete(threadId);
      }
    });
  }

  private taskSourceVerifier?: (sessionId: string) => Promise<void>;
  bindTaskSourceVerifier(verifier: (sessionId: string) => Promise<void>): void {
    this.taskSourceVerifier = verifier;
  }
  private taskHandoffBriefReader?: (
    sessionId: string,
  ) => Promise<TaskBriefSnapshot | undefined>;
  bindTaskHandoffBriefReader(
    reader: NonNullable<OrchestrationService['taskHandoffBriefReader']>,
  ): void {
    this.taskHandoffBriefReader = reader;
  }
  private retainedTaskStateVerifier?: (
    sessionId: string,
    seed: import('@kontourai/station-contracts/conversation-context-boundary').ConversationContextBoundarySeed,
  ) => Promise<void>;
  bindRetainedTaskStateVerifier(
    verifier: NonNullable<OrchestrationService['retainedTaskStateVerifier']>,
  ): void {
    this.retainedTaskStateVerifier = verifier;
  }
  private mandatoryTaskContextVerifier?: (
    sessionId: string,
    expectedDigest: string,
  ) => Promise<void>;
  /** Trusted startup composition; the persisted digest remains authoritative across restart. */
  bindMandatoryTaskContextVerifier(
    verifier: (sessionId: string, expectedDigest: string) => Promise<void>,
  ): void {
    this.mandatoryTaskContextVerifier = verifier;
  }
  private async assertMandatoryTaskContextAtProviderTurn(
    threadId: string,
  ): Promise<void> {
    const assertSource = async () => {
      if (
        !this.options.eventStore?.readProjectTaskRoomExecutionBinding(
          threadId,
        ) ||
        !this.taskSourceVerifier
      )
        return;
      try {
        await this.taskSourceVerifier(threadId);
      } catch {
        throw new ConversationSeedTurnRefusedError(
          'Task source access or current execution role changed before provider placement.',
        );
      }
    };
    await assertSource();
    const state =
      this.options.eventStore?.conversationContextBoundaryForSuccessor(
        threadId,
      )?.seed;
    if (
      state?.kind === 'task-state' &&
      !this.options.eventStore?.latestEventByMethod(threadId, 'turn.started')
    ) {
      if (!this.retainedTaskStateVerifier)
        throw new ConversationSeedTurnRefusedError(
          'Retained Task state admission is unavailable.',
        );
      try {
        await this.retainedTaskStateVerifier(threadId, state);
      } catch {
        throw new ConversationSeedTurnRefusedError(
          'Retained Task state changed before provider placement. Refresh the Task context.',
        );
      }
    }
    const brief =
      this.firstStartedMetadataOfThread(threadId)?.[TASK_BRIEF_METADATA_KEY];
    if (
      !brief ||
      typeof brief !== 'object' ||
      !('mandatoryContextDigest' in brief)
    ) {
      await assertSource();
      return;
    }
    const digest = (brief as { mandatoryContextDigest?: unknown })
      .mandatoryContextDigest;
    if (
      typeof digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !this.mandatoryTaskContextVerifier
    )
      throw new ConversationSeedTurnRefusedError(
        'Mandatory Task context admission is unavailable. Refresh the Task execution.',
      );
    try {
      await this.mandatoryTaskContextVerifier(threadId, digest);
    } catch {
      throw new ConversationSeedTurnRefusedError(
        'Required Task context changed before provider dispatch. Refresh the Task execution.',
      );
    }
    await assertSource();
  }
  /** Shared receiver-local path observation used by target planning and start admission. */
  readonly resolveProjectSessionDirectory?: (
    slug: string,
    retained?: { localProjectId: string; cwd: string },
  ) => Promise<string | undefined>;
  /** This Station's default workspace mode for a project that names none. */
  readonly resolveStationDefaultWorkspaceIsolation?: () => Promise<
    WorkspaceIsolationMode | undefined
  >;
  readonly sessionCommands: SessionCommandModule;
  /** #2436: the conversation's server-ordered approval posture. */
  private readonly approvalPosture: ApprovalPosture;
  private readonly activeDelegationGrants = new Map<
    string,
    NonNullable<SessionCommandInternalOptions['delegationLaunch']>
  >();
  private autopilotGrantResolver?: (target: {
    ownerPrincipalId?: string;
    conversationId?: string;
    ancestorConversationIds?: readonly string[];
  }) => readonly AutopilotGrant[];
  private readonly sessionCommandImplementation: SessionCommandImplementation;
  readonly sessionQueries: SessionQueryModule;
  /** Authoritative inventory-to-session open state; routes do not restitch it. */
  readonly conversationOpenResolver: ConversationOpenResolver<CurrentConversationOpenRead>;
  /** Explicit declared-output inventory; separate from transcript/Basis reads. */
  readonly sessionOutputs: SessionOutputsModule;
  /** #3163: a child's own read-only transcript, resolved from persisted facts. */
  readonly childWorkTranscripts: ChildWorkTranscriptModule;
  readonly sessionLifecycles: SessionLifecycleModule;
  private usageTelemetry?: UsageTelemetryObserver;
  private readonly sessionExecutionCoordinator: SessionExecutionCoordinator;
  private readonly hostImages: HostImageTurnCapture;
  private readonly workspaceExecutionBarrier = new WorkspaceExecutionBarrier();
  private readonly sessionStartBoundaries: SessionTurnBoundaryAuthority;
  /** Private native-output authority; no public Session/Thread API exposes it. */
  private readonly nativeOutputGrants = createNativeOutputGrantAuthority();
  /** Pending opaque handles; durable admission occurs only at terminal append. */
  private readonly nativeOutputDeclarations: ReturnType<
    typeof createNativeOutputDeclarationOperation
  >;
  /**
   * #3161: the second admission authority, for a pull request an external
   * engine declares through Station Control. Its pending handles land in the
   * same terminal savepoint as the native ones.
   */
  private readonly stationControlPullRequests?: StationControlPullRequestDeclarations;
  /** Exact active generation until the ordered durable terminal event commits. */
  private readonly nativeTurnGenerations = new Map<string, string>();
  private readonly consumedAdapterEventStreams =
    new WeakSet<ProviderAdapterShape>();
  private readonly activeEventAdapters = new Map<
    EngineId,
    ProviderAdapterShape
  >();
  private readonly adapterEventControllers = new Map<
    ProviderAdapterShape,
    AbortController
  >();
  /**
   * Adapter retirement + the bounded-await helpers (epic archive#4024).
   * Owns its two maps; every write is internal. The dead
   * `adapterRetirements` Set that used to sit here was deleted in the same
   * slice — three references file-wide (declare, one add, one delete) and
   * never read, iterated, sized or awaited. It was NOT the collection
   * shutdown drains: that is `adapterRetirementByAdapter`, the raw
   * operation, which shutdown re-wraps in its own deadline.
   */
  /** Turn-provenance envelopes (epic archive#4024, C2 sub-cut). */
  private readonly turnProvenance: TurnProvenanceSidecar;
  private readonly adapterRetirement: AdapterRetirement;
  /** Boot-time interrupted-turn recovery (epic archive#4024). */
  private readonly interruptedTurns: InterruptedTurnRecovery;
  private storeClosingUnsubscribe?: () => void;
  private eventConsumptionStopped = false;
  private readonly eventConsumerFailures = new Map<
    ProviderAdapterShape,
    Error
  >();
  private adapterRegistryUnsubscribe?: () => void;
  private readonly sessionAdapters = new Map<string, ProviderAdapterShape>();
  /**
   * The adapter instance whose `sendTurn` left a thread's turn start held:
   * the only one that knows the engine that start may have reached. Asked by
   * `settleHeldTurnStarts`, never re-bound by later events.
   */
  private readonly heldStartAdapters = new Map<string, ProviderAdapterShape>();
  private readonly delegatedAppearance = new Map<
    string,
    { ownerId: string; parentSessionId: string; clientTurnId: string }
  >();
  private readonly coordinatorToolGenerations = new Map<string, number>();
  /**
   * Automation Sessions a person took over (#4511), to the Task each
   * automation created for it; see `recordPersonTakeover`.
   */
  private readonly personTakeovers = new Map<string, string>();
  /**
   * Turn progress + turn-stall observation (epic archive#4024, archive#4116):
   * owns the stall watchdog, per-thread windows, and the process-local
   * progress markers. Constructed in the ctor — its deps object captures two
   * `options.*` values EAGERLY (the ctor parameter is not in scope in a
   * field initializer at all), while the closures over `this` are lazy and
   * would survive either placement (the deltaCoalescer note below records
   * the lazy-`this.options` hazard for field initializers that DO close over
   * it).
   */
  private readonly turnProgress: TurnProgressTracker;
  private readonly openPersonRequests = new OpenPersonRequests();
  /** Who reads the session read model and what each read costs (#4992). */
  private readonly readModelMeasurement = new SessionReadModelMeasurement();
  /** Same-authority, same-scope read model builds (#4992). */
  private readonly readModelCoalescer =
    new ArrivalCoalescer<SessionReadModelBuild>((build) =>
      'sessions' in build
        ? { ...build, sessions: structuredClone(build.sessions) }
        : build,
    );
  /** Current running child work plus durable terminal outcomes. */
  /**
   * #2457: a child's running → terminal fold is the background-task settle
   * the `sessionBackgroundTasks` metric counts, once per child, for every
   * engine that reports child work. Its `status` label is the child-work
   * terminal (`completed`/`failed`/`cancelled`/`unresolved`/
   * `stopped-unconfirmed`), no longer the legacy tuple's tool status.
   */
  private readonly childWork = new ChildWorkProjection({
    onChildSettled: (item, provider) => {
      sessionBackgroundTasks.add(1, { provider, status: item.status });
      // Provider lifecycle observations are aggregate only: they carry no
      // request/tenant authority and cannot make an internal Station API
      // call. Keep that classification explicit rather than inventing a
      // tenant from the event's thread.
      tenantExecutionContextOutcomes.add(
        1,
        tenantExecutionContextAttributes({
          operation: 'background',
          source: 'aggregate',
          outcome: 'skipped',
          reason: 'aggregate_safe',
        }),
      );
    },
  });
  /** #2456: the one reader every session-summary emission path hands over. */
  private readonly readChildWork = (
    threadId: string,
    provider: string | undefined,
  ) => {
    this.hydrateHistoricalChildWork([threadId]);
    return this.childWork.read(threadId, provider);
  };

  private hydrateHistoricalChildWork(
    threadIds: readonly string[],
    history?: Map<string, PersistedRuntimeEvent[]>,
  ): void {
    const eventStore = this.options.eventStore;
    if (!eventStore) return;
    const cold = this.childWork.threadsNeedingHistoricalSeed(threadIds);
    if (cold.length === 0) return;
    const historical =
      history ?? eventStore.listChildWorkHistoryForThreads(cold);
    for (const threadId of cold) {
      this.childWork.seedHistoricalSettled(
        threadId,
        (historical.get(threadId) ?? []).map((row) => row.payload),
      );
    }
  }
  /**
   * #2309: the conversation activity projection. Absent without an event
   * store: it folds committed events and has nothing to fold without one.
   */
  private readonly conversationActivity:
    | ConversationTurnActivityProjection
    | undefined;
  private nativeForkWarmReadScope:
    | {
        authority: SessionReadAuthority;
        threadIds: ReadonlySet<string>;
        conversationIds: ReadonlySet<string>;
        current: () => boolean;
        refused: boolean;
      }
    | undefined;
  /** Transcript read/search/usage projections (epic archive#4024, archive#4144). */
  private readonly transcriptReads: SessionTranscriptReads;
  private readonly transcriptReadEventStore: EventStore | undefined;
  private isolatedTranscriptSearch?: ReturnType<
    SessionTranscriptReads['createIsolatedSearch']
  >;
  private isolatedTranscriptSource?: ReturnType<
    EventStore['createIsolatedTranscriptReads']
  >;
  private isolatedTranscriptRetired = false;
  private transcriptSearchStopped = false;
  /** Event paging & stream replay (epic archive#4024, archive#4155). */
  private readonly sessionEventReads: SessionEventReads;
  /** Tenancy & owner authorization (epic archive#4024, archive#4166). */
  private readonly sessionAuthz: SessionAuthorization;
  /** Model launch plan & selector validation (epic archive#4024, archive#4179). */
  private readonly modelLaunch: ModelLaunchPlanning;
  /** Credential-profile recovery, execution half (epic archive#4024, archive#4174). */
  private readonly credentialProfileRecovery: CredentialProfileRecovery;
  /** Connection smoke (epic archive#4024, archive#4195). */
  private readonly connectionSmoke: ConnectionSmoke;
  /** Cooperative stop & deferred interrupt (epic archive#4024, archive#4204). */
  private readonly cooperativeStop: CooperativeStop;
  private readonly threadProviders = new Map<string, EngineId>();
  private readonly clientOriginTurns = new ClientOriginTurnPropagation();
  /**
   * Owner decision RD-1: per thread, whether the work admitted to run now was
   * sent without owner standing (`turnStandingNarrowed`). Set at each turn
   * start and steer admission; read with the recorded turn starts, so a
   * dropped stamp or a restart never reads wider than this.
   */
  private readonly narrowedTurns = new Map<string, boolean>();
  /**
   * Per thread, whether whoever sent the work admitted to run now may not use
   * full access ({@link fullAccessRefusal}). Set beside `narrowedTurns`;
   * without one admitted here it is asked again from the recorded turns.
   */
  private readonly fullAccessRefusedTurns = new Map<string, boolean>();
  /**
   * archive#4075 stage 2 review round 1 (F2, MEDIUM/HIGH): `sendTurn`'s
   * begin/settle around `clientOriginTurns` runs INSIDE
   * `sessionExecutionCoordinator.runTurnStart`, which already serializes
   * distinct turn STARTS per thread — but `runTurnStart`'s claim/
   * `notInvoked` lifecycle is specifically about starting a turn (mutually
   * exclusive with a lifecycle transition), and a steer targets a turn
   * that is already running, so reusing it for steer would misrepresent a
   * steer as a turn start to the boundary authority. This is the narrower,
   * purpose-built equivalent for steer: a steer's `turn.started
   * (inputKind:'steer')` reuses the SAME turnId as the turn it steers, so
   * two concurrent steers on one thread collide on the exact same
   * `ClientOriginTurnPropagation` key — whichever one's adapter event
   * lands "early" gets buffered under that key and is later republished
   * under WHICHEVER caller's `settle()` finds it first, regardless of
   * which one actually produced it. That is true whether or not either
   * caller carries a `clientOrigin`/`principal` to reserve — `begin()`'s
   * own `false` return does not distinguish "nothing to reserve" (benign,
   * safely ignorable, the common case for callers with no attribution)
   * from "another reservation is in flight" (must refuse), so gating the
   * refusal on `begin()`'s return alone is not enough. This set holds the
   * one true serialization fact instead: is a steer command currently
   * in flight for this thread, at all.
   */
  private readonly inFlightSteers = new Set<string>();
  /**
   * Threads with a `sendTurn` dispatch between entry and settlement, counted
   * (one thread can carry several). A turn holds no coordinator claim or turn
   * fact until `runTurnStart`, after a run of awaits; this is what makes it
   * visible to `retireNeverRanSession` during that stretch.
   */
  private readonly sendTurnsInDispatch = new Map<string, number>();
  /**
   * #2898: the confinement of the last turn each live engine accepted, and
   * that turn's id. A revocation compares it with the confinement that holds
   * now: an engine whose last turn ran under a confinement that no longer
   * holds is still unconfined (listed, and its running turn cannot be
   * steered). Cleared with the engine, like `ApprovalPosture.forgetThread`.
   */
  private readonly acceptedTurnConfinement = new Map<
    string,
    { turnId: string; confinement: StationConfinement; fullAccess: boolean }
  >();
  private readonly sessionReadModel = new Map<string, ProviderSession>();
  /**
   * #484 phase A follow-up: per-thread verdict cache for the central
   * portable fail-closed check. A thread's `session.started`/
   * `session.configured` history is final before its first turn can
   * dispatch (the service stamps its marker event in `recordStarted`,
   * synchronously after the adapter's own publish and before the start
   * outcome is accepted; recovery replays only already-durable history),
   * so a cached verdict can never go stale within a session's lifetime.
   * `undefined` = not yet read; never a persisted fact, only a lookup
   * shortcut — the event store remains the authority.
   */
  private readonly portableConsentByThread = new Map<
    string,
    { portableProjectId: string; resourceId: string } | null
  >();
  /**
   * Webhook turns retain their event/command receipts but never enter the
   * ordinary session inventory. The durable event metadata rehydrates this
   * fact after restart; this Set closes the short live gap before a read.
   */
  private readonly ephemeralSessionThreads = new Set<string>();
  /**
   * The connection selection is command context, not a public session field.
   * Keep it only while this process owns the session so a credential-profile
   * restart can recreate the adapter's private quota routing identity.
   */
  private readonly sessionConnectionIds = new Map<string, string>();
  private readonly quarantinedThreads = new Set<string>();
  /**
   * Threads whose engine a recovery just started as a new engine session
   * (`ProviderSession.engineContextStartedFresh`), not yet sent a turn. The
   * adapter's `acp.session-started-fresh` warning says the same in the log,
   * but may not be stored yet when the turn that started the engine reads
   * it; the next turn reads the log.
   */
  private readonly engineContextStartedFreshThreads = new Set<string>();
  /**
   * Known threads whose adapter `session.started` this process has settled
   * (see `settleStartEvent`). A start whose event settled before the start
   * hook ran binds no interim owner (#4480). An exit or teardown forgets it.
   */
  private readonly settledStartEvents = new Set<string>();
  /**
   * #2312: threads deleted by `discardDraft`. The stopped engine may still
   * deliver a late event (`session.exited` above all), and projecting it
   * would re-create the row the discard just deleted — the Draft would come
   * back as a closed session on every device. An entry lives only until the
   * next engine start for that id (`runEngineSessionStart`): that start is a
   * new session whose events must flow.
   */
  private readonly discardedDraftThreads = new Set<string>();
  /**
   * #2312 delta HIGH: threads with an engine start underway, counted from
   * the start command's entry (so the whole of it: admission, lineage,
   * adapter start) until it settles. A discard refuses while any member of
   * its conversation is here.
   */
  private readonly startsUnderway = new Map<string, number>();
  private idleRestart?: symbol;
  private recoveryDispatches = 0;
  /** #2312: see `rememberDiscardedConversation`. */
  private readonly discardedConversations = new Set<string>();
  /** #2312 verifier M2: see `awaitDiscardedEngineExit`. */
  private readonly discardedEngineExitWaiters = new Map<string, () => void>();
  /**
   * Internal-stop push suppression (epic archive#4024, archive#4144): the C5
   * cluster's Set and its archive#3525 rationale moved verbatim to
   * internal-stop-suppression.ts. Constructed in the ctor; the public
   * `consumeInternalStopSuppression` forwarder keeps the external surface.
   */
  private readonly internalStops: InternalStopSuppression;
  private readonly startingSessionThreads = new Set<string>();
  private readonly startedSessionCommits = new Map<
    string,
    {
      adapter: ProviderAdapterShape;
      previousEventId?: string;
      eventId?: string;
      observedAt?: number;
      committed: boolean;
      failure?: Error;
      stopObserving?: () => void;
      promise: Promise<void>;
      resolve: () => void;
    }
  >();
  /**
   * archive#3476: in-flight lazy materialisations, keyed by thread. Two
   * concurrent first turns on the same restored session would otherwise each
   * call `adapter.startSession`, spawning two engines for one conversation —
   * a small copy of the leak this change removes. Every materialising caller
   * (sendTurn, the startSession reattach path) goes through
   * `materializeRecoveredSession`, so sharing the promise here covers all of
   * them rather than one.
   */
  private readonly materializingSessions = new Map<
    string,
    Promise<ProviderAdapterShape | undefined>
  >();
  /** #4568: the start intent each in-flight materialization was admitted under. */
  private readonly materializingIntents = new Map<
    string,
    RuntimeEngineStartIntent
  >();
  /**
   * #4568: a person's engine start queued behind another engine start, by
   * the thread it starts. Published on the summary and authorized stream.
   */
  private readonly engineStartWaits = new Map<string, EngineStartWaitRecord>();
  /**
   * #4568: the Stop a person's engine start listens to, by thread, from its
   * admission until its provider start settles. `owner` is set for a fresh
   * start, which no Session record answers for until it starts.
   */
  private readonly engineStartCancels = new Map<string, EngineStartCancel>();
  /** Flow run / policy hooks / workflow sidecar (epic archive#4024, archive#4218). */
  private readonly flowPolicy: FlowPolicySidecar;
  private readonly recoveryCoordinator?: SessionRecoveryCoordinator;
  private readonly credentialRecovery?: CredentialRecoveryModule;
  private readonly conversationHistoryReader?: ConversationHistoryReadService;
  private readonly turnDeduplicator?: TurnDeduplicator;
  private readonly conversationLineage: ConversationLineage;
  private readonly forkContexts: ConversationForkContextModule;
  private readonly adoptionLedger?: AdoptionLedger;
  private readonly adoption: AttachedSessionAdoption;
  private readonly monitoringBridge: OrchestrationMonitoringBridge;
  /**
   * Batches content deltas ahead of the publish body. Emits through
   * `publishCanonicalEvent` rather than `projectAndPublishEvent`, which would
   * re-enter the coalescer it was flushed from.
   */
  private readonly deltaCoalescer = new DeltaCoalescer(
    (event) => this.publishCanonicalEvent(event),
    {
      // Read lazily: this field initializer runs before `options` is
      // guaranteed to be assigned, and nothing warns until a delivery fails.
      logger: {
        warn: (message, meta) => this.options.logger.warn(message, meta),
      },
      // #3560: text that failed to flush ahead of an offered event is kept
      // whenever the failure is retryable contention and the text did not
      // commit. Most `projectAndPublishEvent` callers never retry; for them
      // the text is re-timed in that method's `finally`, and an observed
      // event's retry re-times it when it finishes (`resumeRetained`).
      retainFailedFlush: (event, error) =>
        this.isRetryablePublishFailure(event, error),
    },
  );
  private immediateObservedWrite = false;

  /**
   * #3560: how many observed-event retries are asleep or running per thread
   * (overlapping retries happen when an adapter is replaced while the old
   * loop sleeps). Text the coalescer retained for such a thread stays untimed
   * until the LAST retry finishes, so a window timer cannot drop it on the
   * warn path while any retry still sleeps.
   */
  private readonly observedRetryThreads = new Map<string, number>();
  /** Threads whose missing configuration has already been logged for monitoring. */
  private readonly monitoringUnconfiguredThreads = new Set<string>();
  private readonly turnAdmissions = new Set<OrchestrationTurnAdmission>();
  /** #5869: see `configureSteppedModelProviders`. */
  private steppedModelConnectionId?: (threadId: string) => string | undefined;
  private started = false;
  /**
   * #2540: threads whose engine this service is parking. Their engine's
   * `session.exited` is absorbed, not projected: a park is resource
   * management, not an ending — no listener may finalize a worktree, release
   * a claim, or announce the agent finished, and the row must stay dormant
   * (not `closed`) so the next turn restarts it in place.
   */
  private readonly parkingThreads = new Set<string>();
  private readonly parkedExitWaiters = new Map<string, () => void>();
  /**
   * Threads parked since their engine last started. A send that resolved its
   * adapter before a park took the lifecycle lock re-checks this under the
   * turn lock and restarts the engine in place instead of dispatching into
   * the stopped one.
   */
  private readonly parkedThreads = new Set<string>();
  /**
   * When each live engine last reported anything (by event time). An idle
   * park measures idleness from the later of this and the session's own
   * `updatedAt`: a backgrounded subagent's progress does not move the
   * session row, and parking off the row alone stopped an engine whose
   * subagent was still committing work.
   */
  private readonly lastEngineActivityAt = new Map<string, number>();
  private idleSweepTimer: ReturnType<typeof setInterval> | undefined;
  /** Parks a finished-by-design Session soon after its unattended turn. */
  private readonly finishedSessionParking: FinishedSessionParking;
  /**
   * archive#1745: whether this process's startup attachment pass has FINISHED
   * — not whether it succeeded.
   *
   * Deliberately not "whether `recoverSessions()` completed": it is set in a
   * `finally`, so it is also true after the chain rejected, where recovery
   * demonstrably did not finish and `sessionAdapters` holds only the threads
   * it reached before throwing. The alternative reading — hold the window open
   * on failure — is a permanent fail-open plus a `reconcile()` that never
   * runs; see the `.finally` in `initialize()` for why settling on whatever
   * was reached is the smaller residual. There is deliberately no third
   * `settled-with-error` state: nothing downstream reads this but the
   * answerability observation, which has no use for the distinction.
   *
   * Read ONLY through `observeAnswerability`, which reports `'unknown'`
   * attachment until it is true, so the projection fails open in the window.
   */
  private sessionAttachmentSettled = false;
  // Separate from answerability settlement: a failed/partial binding scan
  // cannot authorize a new or replacement attached source subject.
  private attachedSubjectRecovery:
    | { outcome: 'pending' | 'failed' }
    | { outcome: 'observed'; observation: AttachedSessionRecoveryObservation } =
    { outcome: 'pending' };

  /**
   * The instance-bound half of {@link sessionAttachmentSettled}: resolved in
   * the same `finally` that sets the flag, so awaiting it means "THIS
   * runtime's attachment has settled" and can mean nothing else.
   *
   * Deliberately not a receipt wait. `session.attachment.settled` names a
   * milestone and not a publisher, so a wait keyed on its `kind` is
   * satisfied by whichever runtime in the process settles first — see
   * {@link whenSessionAttachmentSettled}.
   */
  private readonly sessionAttachmentSettledSignal = (() => {
    let settle: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    return { promise, settle };
  })();

  /**
   * The instance-bound half of the `session.recovery.completed` milestone.
   * Same defect, same shape as {@link sessionAttachmentSettledSignal}: that
   * receipt names no publisher either, so a wait keyed on its `kind` is
   * satisfied by whichever runtime finishes a recovery pass first.
   *
   * Its `threadIds` cannot substitute for a publisher. They are the threads
   * the pass RESTORED — `recoverOrchestrationSessions` skips quarantined,
   * read-only-attached, already-closed/dead and no-adapter sessions and
   * never lists them — so binding a wait to "my thread is in there" holds
   * forever for exactly the populations several recovery tests seed on
   * purpose, and would change what the wait asserts on the rest.
   */
  private readonly sessionRecoveryCompletedSignal = (() => {
    let settle: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    return { promise, settle };
  })();

  /**
   * #4512: settled once THIS runtime's boot interrupted-turn recovery has
   * finished (or given up), with the turns it settled as interrupted.
   */
  private readonly interruptedTurnsSettled = (() => {
    let settle: (turns: readonly RecoveredInterruptedTurn[]) => void = () => {};
    const promise = new Promise<readonly RecoveredInterruptedTurn[]>(
      (resolve) => {
        settle = resolve;
      },
    );
    return { promise, settle };
  })();

  private readonly stopSessionDeletionNotifications?: () => void;
  private readonly sessionDeletionReaders = new Set<SessionReadScope>();

  retainSessionDeletionReader(authority: SessionReadScope): () => void {
    this.sessionDeletionReaders.add(authority);
    return () => {
      this.sessionDeletionReaders.delete(authority);
    };
  }

  hasLocalSessionBinding(threadId: string): boolean {
    return (
      this.sessionAdapters.has(threadId) ||
      this.cascadeStopAdapters.has(threadId) ||
      this.startingSessionThreads.has(threadId)
    );
  }

  constructor(private readonly options: OrchestrationServiceOptions) {
    this.nativeForkStoredReadVerifier = options.nativeForkStoredReadVerifier;
    this.finishedSessionParking = new FinishedSessionParking({
      afterMs: finishedSessionParkAfterMs({
        idleSessionParkAfterMs:
          options.idleSessionParkAfterMs ?? IDLE_SESSION_PARK_AFTER_MS,
        finishedSessionParkAfterMs: options.finishedSessionParkAfterMs,
      }),
      latestTurnDispatchOrigin: (threadId) =>
        options.eventStore?.latestSentTurnDispatchOrigin(threadId),
      hasPersonTurn: (threadId) =>
        options.eventStore?.hasPersonTurn(threadId) ?? true,
      isDelegatedChild: (threadId) =>
        this.sessionDispatchFacts(threadId).delegatedChild,
      park: (threadId, afterMs) => this.parkFinishedSession(threadId, afterMs),
      logger: options.logger,
    });
    // All delete paths converge here, including Draft discard and attached alias cleanup.
    this.stopSessionDeletionNotifications = options.eventStore?.observeCommits({
      threadDeleting: (threadId) => {
        const audience = new Set(
          [...this.sessionDeletionReaders].filter((scope) =>
            this.canUserReadSession(threadId, scope),
          ),
        );
        const canRead = (scope: SessionReadScope) => audience.has(scope);
        const tenantId =
          this.sessionAuthz.tenantContextFor(threadId)?.tenantId ??
          options.eventStore?.readSessionByThread(threadId)
            ?.tenantExecutionContext?.tenantId ??
          null;
        return () => {
          void options
            .deleteSessionPatchComments?.({ tenantId, threadId })
            .catch((error: unknown) => {
              options.logger.warn?.(
                'Could not remove deleted Session patch comments',
                { threadId, error: errorMessage(error) },
              );
            });
          options.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED, {
            threadId,
            canRead,
          });
        };
      },
      inboxChanged: (conversationId) =>
        options.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_INBOX_CHANGED, {
          conversationId,
        }),
    });
    this.resolveProjectSessionDirectory =
      options.resolveProjectSessionDirectory;
    this.resolveStationDefaultWorkspaceIsolation =
      options.resolveStationDefaultWorkspaceIsolation;
    this.approvalPosture = new ApprovalPosture({
      store: options.eventStore,
      autopilotActive: (threadId) => this.isAutopilotActiveFor(threadId),
      resolveStationDefault: options.resolveStationDefaultApprovalMode,
      // #2436: the Agent's own default, from the same execution-config read
      // the credential-profile pin uses (`loadAgentExecutionConfig`).
      resolveAgentDefault: async (agentSlug) =>
        (await options.loadAgentExecutionConfig?.(agentSlug))?.approvalMode,
      resolveProjectDefault: (project) =>
        options.projectChatDefaults?.approvalDefault(project),
      // #2494: read from the stored start event directly, because
      // `readLatestSessionStartMetadata` strips the reserved record key.
      observedConfinement: (threadId) =>
        readConfinementRecord(
          (
            options.eventStore?.latestEventByMethod(threadId, 'session.started')
              ?.payload as { metadata?: Record<string, unknown> } | undefined
          )?.metadata?.[STATION_CONFINEMENT_RECORD_METADATA_KEY],
        ),
    });
    this.nativeOutputDeclarations = createNativeOutputDeclarationOperation({
      authority: this.nativeOutputGrants,
      workspaceForCall: (facts) => facts.workspaceRoot,
      ...(options.nativeDeclaredPullRequestResolver
        ? {
            readPullRequest: (input) =>
              options.nativeDeclaredPullRequestResolver!.read(input),
          }
        : {}),
    });
    if (options.nativeDeclaredPullRequestResolver) {
      const resolver = options.nativeDeclaredPullRequestResolver;
      this.stationControlPullRequests =
        createStationControlPullRequestDeclarations({
          activeTurn: (threadId) => this.activeStationControlTurn(threadId),
          workspaceRoot: (threadId) =>
            this.sessionReadModel.get(threadId)?.cwd ??
            this.options.eventStore?.readSessionByThread(threadId)?.cwd,
          declaredPullRequests: (threadId) =>
            this.declaredPullRequestsOfSession(threadId),
          resolver,
        });
    }
    // Constructed FIRST: SessionAuthorization holds only raw option values
    // and no back-references, so building it before every other collaborator
    // means no later closure can capture an undefined authz seam.
    this.transcriptReadEventStore = options.eventStore;
    this.sessionAuthz = new SessionAuthorization({
      personalConversationAccess: options.personalConversationAccess,
      ...(this.transcriptReadEventStore
        ? { eventStore: this.transcriptReadEventStore }
        : {}),
      ...(options.requireTenantExecutionContext !== undefined
        ? {
            requireTenantExecutionContext:
              options.requireTenantExecutionContext,
          }
        : {}),
      ...(options.validateRecoveredTenantExecutionContext !== undefined
        ? {
            validateRecoveredTenantExecutionContext:
              options.validateRecoveredTenantExecutionContext,
          }
        : {}),
      ...(options.sessionOwnerCacheMaxEntries !== undefined
        ? { sessionOwnerCacheMaxEntries: options.sessionOwnerCacheMaxEntries }
        : {}),
    });
    this.modelLaunch = new ModelLaunchPlanning({
      loadedSessionModel: (threadId) =>
        this.sessionReadModel.get(threadId)?.model,
    });
    this.turnProgress = new TurnProgressTracker({
      providerForThread: (threadId) =>
        this.sessionAdapters.get(threadId)?.provider,
      // Captured by value where the arrows above stay lazy: `options` is a
      // never-reassigned parameter property, so both styles read the same
      // function for the service's whole life.
      loadAgentExecutionConfig: options.loadAgentExecutionConfig,
      publishProjectionChange: (threadId) =>
        this.options.eventBus.emit(
          SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED,
          { threadId },
        ),
      logger: options.logger,
    });
    this.conversationActivity = options.eventStore
      ? new ConversationTurnActivityProjection({
          eventStore: options.eventStore,
          readTurnProgress: (threadId) => this.turnProgress.read(threadId),
          readRunningChildWork: (threadId) => {
            const provider = this.sessionAdapters.get(threadId)?.provider;
            const scope = this.nativeForkWarmReadScope;
            if (scope) {
              if (
                scope.refused ||
                !scope.threadIds.has(threadId) ||
                !scope.current()
              )
                throw new Error('warm-child-work-out-of-scope');
              const cached = this.childWork.readWarmReporter(
                threadId,
                provider,
              );
              if (cached.kind !== 'warm') throw new Error(cached.reason);
              return cached.view.observability === 'reported'
                ? cached.view.running
                : [];
            }
            const view = this.childWork.read(threadId, provider);
            return view?.observability === 'reported' ? view.running : [];
          },
          publishProjectionChange: (threadId) =>
            this.options.eventBus.emit(
              SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED,
              { threadId },
            ),
          logger: options.logger,
        })
      : undefined;
    this.transcriptReads = new SessionTranscriptReads({
      transcriptOwnerConstraint: (authority) =>
        this.sessionAuthz.transcriptOwnerConstraint(authority),
      canReadSession: (threadId, authority) =>
        this.sessionAuthz.canReadSession(threadId, authority),
      isEphemeralSession: (threadId) => this.isEphemeralSession(threadId),
      sessionAttributionFor: (threadId) => this.sessionAttributionFor(threadId),
      conversationIdForThread: (threadId) =>
        this.options.eventStore?.conversationForSession(threadId)
          ?.conversationId ?? threadId,
      listEventPayloads: (threadId) =>
        this.options.eventStore?.listEventPayloads(threadId) ?? [],
      listResolvedEventPayloads: (threadId) => {
        const store = this.options.eventStore;
        return store
          ? store
              .resolveEventContent(store.listEvents(threadId))
              .map((event) => event.payload)
          : [];
      },
      usageProjectionStore: this.options.eventStore,
      listUsageEventPayloads: (threadId, clock) =>
        this.options.eventStore?.listUsageEventPayloads(threadId, clock) ?? [],
      listUsageReceiptEvents: (input) =>
        this.options.eventStore?.listUsageReceiptEvents(input) ?? [],
      listUsageCoverageEvents: (input) =>
        this.options.eventStore?.listUsageCoverageEvents(input) ?? [],
      searchConversationMessages: (input) =>
        this.options.eventStore?.searchConversationMessages(input) ?? [],
      readSessionThreadIds: (authority, stationOwnedOnly = false) => {
        if (authority === INTERNAL_SESSION_READ_SCOPE) {
          return (this.options.eventStore?.readSessions() ?? [])
            .filter(
              (session) =>
                !stationOwnedOnly || session.controlMode === 'station-owned',
            )
            .map((persisted) => persisted.threadId);
        }
        if (!isSessionReadAuthority(authority)) return [];
        const ids =
          this.options.eventStore?.readUsageSessionThreadIds({
            ownerUserId: authority.userId,
            // RD-2: the operator's usage includes chats their devices began.
            ...(authority.mode === 'personal'
              ? { ownerUserIds: ownerIdsFor(authority.userId) }
              : {}),
            ...(authority.mode === 'hosted' && authority.tenantExecutionContext
              ? { tenantId: authority.tenantExecutionContext.tenantId }
              : {}),
          }) ?? [];
        return stationOwnedOnly
          ? ids.filter(
              (id) =>
                this.options.eventStore?.readSessionByThread(id)
                  ?.controlMode === 'station-owned',
            )
          : ids;
      },
      requireTenantExecutionContext: () =>
        this.options.requireTenantExecutionContext?.() === true,
      // The sink the fold's drop contract depends on. Without it a refused
      // figure is silently swallowed — the exact outcome
      // `packages/shared/src/usage-fold.ts` forbids, and the reason the
      // birth-site guards would stop being able to surface a producer defect.
      reportDroppedUsageFigure: (dropped) =>
        (
          this.options.logger?.warn as ((...a: unknown[]) => void) | undefined
        )?.(
          `Usage fold refused a persisted ${dropped.field} (${String(dropped.value)}) while replaying thread ${dropped.threadId ?? 'unknown'}${dropped.provider ? ` from ${dropped.provider}` : ''}: the figure is unusable, so it is read as absent rather than as a measurement.`,
        ),
    });
    this.forkContexts = new ConversationForkContextModule({
      store: () => this.options.eventStore,
      deduplicator: () => this.turnDeduplicator,
      canRead: (reference, scope) => this.canReadForkContext(reference, scope),
      canStart: (reference, actor) =>
        this.forkContextOwnerReadable(
          reference,
          actor.userId,
          actor.tenantExecutionContext,
        ),
      canReadSession: (id, scope) =>
        this.sessionAuthz.canReadSession(id, scope),
      runtimeMessages: (id, scope) =>
        this.transcriptReads.readSessionMessages(id, scope),
      metadata: (id) => this.readLatestSessionStartMetadata(id),
      nativeMemoryOwnsTranscript: (id, provider) => {
        const actual =
          provider ??
          this.options.eventStore?.readSessionByThread(id)?.provider;
        return (
          actual !== undefined &&
          this.durabilityProfileForProvider(actual)?.contextCarriage.history ===
            'station-memory' &&
          this.supportsNativeMemoryContinuity()
        );
      },
      requiresNativeIdentity: (id) => {
        const provider =
          this.options.eventStore?.readSessionByThread(id)?.provider;
        return (
          provider !== undefined &&
          this.options.adapterRegistry.get(provider)?.metadata.continuity
            ?.resumeIdentity === 'require-match'
        );
      },
    });
    this.sessionEventReads = new SessionEventReads({
      readOwnedWork: this.readOwnedWork,
      readDurabilityProfile: this.durabilityProfileForProvider,
      ...(options.eventStore ? { eventStore: options.eventStore } : {}),
      logger: options.logger,
      listSessions: (authority) => this.listSessions(authority),
      hydratePersistedTenantContexts: (sessions) =>
        this.sessionAuthz.hydratePersistedTenantContexts(sessions),
      loadedSessionForThread: (threadId) => this.sessionReadModel.get(threadId),
      canReadSession: (threadId, authority) =>
        this.sessionAuthz.canReadSession(threadId, authority),
      canUserReadSession: (threadId, authority) =>
        this.canUserReadSession(threadId, authority),
      recordedSessionOwnerId: (threadId) =>
        this.sessionAuthz.sessionOwnRecordedOwnerId(threadId),
      summaryForReader: (summary, authority) =>
        this.summaryForReader(summary, authority),
      readTurnProgress: (threadId) => this.turnProgress.read(threadId),
      readEngineStartWait: (threadId) =>
        this.engineStartWaits.get(threadId)?.observation,
      readChildWork: this.readChildWork,
      readConversationActivity: (threadId) =>
        this.conversationActivity?.readForThread(threadId),
      observeAnswerability: (threadId, provider, observedAt) =>
        this.observeAnswerability(threadId, provider, observedAt),
      readSession: (threadId, authority) =>
        this.readSession(threadId, authority, { eventMethods: [] }),
    });
    this.internalStops = new InternalStopSuppression({
      listActiveTurnFoldEventPayloads: (threadId) =>
        (
          this.options.eventStore?.listEventsByMethods(
            threadId,
            ACTIVE_TURN_FOLD_METHODS,
          ) ?? []
        ).map((stored) => stored.payload),
      emitRedispatchFailed: (payload) =>
        this.options.eventBus.emit(
          SERVER_EVENTS.INTERNAL_STOP_REDISPATCH_FAILED,
          payload,
        ),
    });
    this.sessionStartBoundaries =
      options.eventStore?.sessionTurnBoundaryAuthority() ??
      createInMemorySessionTurnBoundaryAuthority();
    this.sessionExecutionCoordinator = new SessionExecutionCoordinator(
      this.sessionStartBoundaries,
      this.workspaceExecutionBarrier,
      {
        settle: (threadId, held) => this.settleHeldTurnStarts(threadId, held),
        logger: options.logger,
      },
    );
    this.hostImages = new HostImageTurnCapture({
      enabled: options.hostImagesEnabled,
      eventStore: options.eventStore,
      sessionCwd: (threadId) =>
        this.sessionReadModel.get(threadId)?.cwd ??
        options.eventStore?.readSessionByThread(threadId)?.cwd,
      publish: (event) => {
        this.projectAndPublishEvent(event);
      },
      logger: options.logger,
    });
    this.turnDeduplicator =
      options.turnDeduplicator ?? options.eventStore?.createTurnDeduplicator();
    this.adoptionLedger =
      options.adoptionLedger ?? options.eventStore?.createAdoptionLedger();
    // Value-typed deps (eventStore, adoptionLedger, adapterRegistry,
    // flowRunService, listProjects, requireTenantExecutionContext, logger)
    // are captured ONCE here; the service reads the same `options` fields
    // live. Safe only while nothing mutates `options` post-construction —
    // nothing does today; if that ever changes, convert these to closures.
    this.adoption = new AttachedSessionAdoption({
      ...(options.eventStore ? { eventStore: options.eventStore } : {}),
      ...(this.adoptionLedger ? { adoptionLedger: this.adoptionLedger } : {}),
      adapterRegistry: options.adapterRegistry,
      ...(options.flowRunService
        ? { flowRunService: options.flowRunService }
        : {}),
      ...(options.listProjects ? { listProjects: options.listProjects } : {}),
      ...(options.resolveAdoptedChildExecutionBinding
        ? {
            resolveExecutionBinding:
              options.resolveAdoptedChildExecutionBinding,
          }
        : {}),
      ...(options.requireTenantExecutionContext !== undefined
        ? {
            requireTenantExecutionContext:
              options.requireTenantExecutionContext,
          }
        : {}),
      logger: options.logger,
      // Asked again here, where the external Sessions have been read. A
      // narrowed device was refused before.
      canAdoptSession: (threadId, userId, tenantExecutionContext) =>
        this.canUserAdoptSession(
          threadId,
          userId,
          tenantExecutionContext,
          false,
        ),
      // An earlier continuation is a Session that Station runs (RD-7).
      canReadSessionForCommand: (threadId, userId, tenantExecutionContext) =>
        this.sessionAuthz.canChangeSessionForCommand(
          threadId,
          userId,
          tenantExecutionContext,
        ),
      tenantContextFor: (threadId) =>
        this.sessionAuthz.tenantContextFor(threadId),
      liveSessions: () => this.sessionReadModel.values(),
      trackSession: (session, adapter) => this.trackSession(session, adapter),
      evictCollidingAttachedAliases: () => this.evictCollidingAttachedAliases(),
      persistReceipt: (receipt) => this.persistReceipt(receipt),
      requireAdapter: (provider) => this.requireAdapter(provider),
      assertAdapterCurrent: (adapter) => this.assertAdapterCurrent(adapter),
      assertAdapterReady: (adapter) => this.assertAdapterReady(adapter),
      applyConfinement: async (input) =>
        await this.withConfinement(
          input.provider,
          input,
          input.confinement === 'host' ? 'host' : 'workspace',
          // The child runs in its own folder, never a worktree Station made.
          'shared',
        ),
      withAcceptedModelLaunchPlan: (
        adapter,
        input,
        lifecycle,
        retainedModelId,
      ) =>
        this.modelLaunch.withAcceptedModelLaunchPlan(
          adapter,
          input,
          lifecycle,
          retainedModelId,
        ),
      recordAcceptedModelLaunchPlan: (
        adapter,
        plan,
        lifecycle,
        requestedOverride,
      ) =>
        this.modelLaunch.recordAcceptedModelLaunchPlan(
          adapter,
          plan,
          lifecycle,
          requestedOverride,
        ),
      modelLaunchPlanFromInput: (input) =>
        this.modelLaunch.modelLaunchPlanFromInput(input),
      modelLaunchRequestedOverrideFromInput: (input) =>
        this.modelLaunch.modelLaunchRequestedOverrideFromInput(input),
      forgetAbandonedAdoptionMemory: (reservation) =>
        this.clearAbandonedAdoptionMemory(reservation),
      logCleanupFailure: (resource, reservation, error) =>
        this.logAdoptionCleanupFailure(resource, reservation, error),
    });
    this.sessionCommandImplementation =
      this.createSessionCommandImplementation();
    this.sessionCommands = this.sessionCommandImplementation;
    this.sessionLifecycles = createSessionLifecycleModule({
      coordinator: this.sessionExecutionCoordinator,
      initialize: () => this.initialize(),
      isReadOnlyAttached: (threadId) =>
        this.isReadOnlyAttachedSession(threadId),
      attachedReadOnlyMessage: ATTACHED_SESSION_READ_ONLY_ERROR,
      readSession: (threadId, authority) =>
        this.readSession(threadId, authority),
      prepareCompletion: (input) => this.flowPolicy.prepareCompletion(input),
      publish: (event) => {
        this.projectAndPublishEvent(event);
      },
      latestStateEventAt: (threadId, state) =>
        this.options.eventStore?.latestEventForSessionState(threadId, state)
          ?.createdAt,
      observeTransition: (input) => {
        sessionTransitions.add(1, {
          from_state: input.from,
          to_state: input.to,
          runtime_kind: input.provider,
          source: input.source,
          reason: input.reason,
          outcome: input.outcome,
        });
      },
      observeBoardAction: (input) => {
        uiSessionBoardActions.add(1, input);
      },
      observeStateDuration: (input) => {
        this.recordStateDuration({
          previousState: input.previousState,
          nextEventAt: input.nextEventAt,
          ...(input.previousEventAt
            ? { previousEventAt: input.previousEventAt }
            : {}),
          runtimeKind: input.provider,
        });
      },
    });
    this.sessionQueries = createSessionQueryModule({
      findSession: async (threadId) => {
        // A targeted query is deliberately durable/in-memory only: starting
        // adapter recovery or enumerating every provider here would make a
        // single chat refresh depend on unrelated remote adapters.
        const persisted =
          this.options.eventStore?.readSessionByThread(threadId);
        if (persisted)
          this.sessionAuthz.hydratePersistedTenantContexts([persisted]);
        const loaded = this.sessionReadModel.get(threadId);
        if (!persisted && !loaded) return null;
        return { persisted, loaded };
      },
      projectConversation: ({ persisted, loaded }, events) => {
        const summaryThreadId = persisted?.threadId ?? loaded?.threadId ?? '';
        // See `listSessionReadModel`: a continuation child folds only its own
        // events, which start at the second prompt.
        const conversationFirstPromptedTurn = summaryThreadId
          ? this.options.eventStore?.conversationRootFirstPromptedTurn(
              summaryThreadId,
            )?.payload
          : undefined;
        const conversationDraftFacts = summaryThreadId
          ? this.options.eventStore?.conversationDraftFacts(summaryThreadId)
          : undefined;
        const session = buildOrchestrationSessionSummary({
          readOwnedWork: this.readOwnedWork,
          readDurabilityProfile: this.durabilityProfileForProvider,
          persisted,
          loaded,
          events: [...events],
          ...(conversationFirstPromptedTurn
            ? { conversationFirstPromptedTurn }
            : {}),
          ...(conversationDraftFacts ? { conversationDraftFacts } : {}),
          ...conversationNameOption(this.options.eventStore, summaryThreadId),
          turnProgress: this.turnProgress.read(
            persisted?.threadId ?? loaded?.threadId ?? '',
          ),
          engineStartWait: this.engineStartWaits.get(
            persisted?.threadId ?? loaded?.threadId ?? '',
          )?.observation,
          readChildWork: this.readChildWork,
          answerability: this.observeAnswerability(
            persisted?.threadId ?? loaded?.threadId ?? '',
            (loaded ?? persisted)?.provider,
            new Date().toISOString(),
          ),
        });
        if (!session.assignedAgentSlug) return null;
        const threadId = persisted?.threadId ?? loaded?.threadId ?? '';
        const conversationId =
          this.options.eventStore?.conversationForSession(threadId)
            ?.conversationId ?? session.conversationId;
        const acceptedModel = conversationId
          ? this.options.eventStore?.readLatestAcceptedConversationModel({
              conversationId,
              environmentId: session.environmentId,
            })
          : undefined;
        // #4266: the conversation's durable history title (it may be a
        // generated one) and the session's own display title, for the
        // conversation read's title.
        const historyTitle = this.options.eventStore?.conversationTitle([
          ...(conversationId ? [conversationId] : []),
          threadId,
        ]);
        return {
          assignedAgentSlug: session.assignedAgentSlug,
          ...(session.titleSource === 'user' && session.displayTitle
            ? { personTitle: session.displayTitle }
            : {}),
          ...(session.delegation?.title
            ? { delegationTitle: session.delegation.title }
            : {}),
          ...(historyTitle ? { historyTitle } : {}),
          ...(session.displayTitle
            ? { displayTitle: session.displayTitle }
            : {}),
          ...(conversationId ? { conversationId } : {}),
          ...(session.environmentId
            ? { environmentId: session.environmentId }
            : {}),
          ...(acceptedModel ? { acceptedModel } : {}),
          ...(session.projectSlug ? { projectSlug: session.projectSlug } : {}),
          ...(session.reportedModel
            ? { reportedModel: session.reportedModel }
            : {}),
          ...(session.effectiveModel
            ? { effectiveModel: session.effectiveModel }
            : {}),
          ...(session.model ? { model: session.model } : {}),
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          ...(session.lastEventAt ? { lastEventAt: session.lastEventAt } : {}),
        };
      },
      canReadSession: (threadId, authority) =>
        this.sessionAuthz.canReadSession(threadId, authority),
      listEvents: (threadId) =>
        this.options.eventStore?.listEventPayloads(threadId) ?? [],
      // Task user-input pinning is event-id exact. Do not substitute a
      // transcript projection or a turn replay: one turn can hold steers.
      userInputEventById: (eventId) => {
        const event = this.options.eventStore?.userInputEventById(eventId);
        return event
          ? {
              ...event,
              attachments: event.attachments.map((attachment) => ({
                name: attachment.name,
                mediaType: attachment.mimeType,
                size: attachment.size,
              })),
            }
          : undefined;
      },
      toolCompletedEventById: (threadId, eventId) =>
        this.options.eventStore?.toolCompletedEventById(threadId, eventId),
      // Basis receives only the exact indexed turn window. SessionQuery never
      // falls back to an unbounded Session replay when this adapter is absent.
      listBasisEventsForTurn: (threadId, turnId) =>
        this.options.eventStore?.listBasisEventsForTurn(threadId, turnId) ?? {
          status: 'over-budget' as const,
        },
      // An assistant turn read owes its caller the exact reply (Basis,
      // quote sources, room publication), so it opts in to resolving
      // out-of-line content (docs/design/event-content-spill.md). It is
      // bounded to one turn.
      listEventsForTurn: (threadId, turnId) => {
        const store = this.options.eventStore;
        if (!store) return [];
        return store
          .resolveEventContent(
            store.listEventsForTurn(
              threadId,
              turnId,
              MAX_ASSISTANT_TURN_EVENTS + 1,
            ),
          )
          .map((event) => event.payload);
      },
      projectSlugForSession: (_session, threadId) =>
        this.options.eventStore?.readConversationProjectSlug(threadId),
      reportUnavailable: (query, error) => {
        this.options.logger.warn('Session conversation query is unavailable', {
          intent: query.type,
          threadId: query.threadId,
          error: errorMessage(error),
        });
      },
    });
    this.sessionOutputs = createSessionOutputsModule({
      eventStore: this.options.eventStore,
      canReadSession: (threadId, authority) =>
        this.sessionAuthz.canReadSession(threadId, authority),
      // The Session's current owner binding is intentionally resolved only on
      // explicit inspection. It never enters the persisted candidate or list.
      workspaceForSession: (threadId) =>
        this.sessionReadModel.get(threadId)?.cwd ??
        this.options.eventStore?.readSessionByThread(threadId)?.cwd,
      reportUnavailable: ({ action, sessionId, eventId }, error) => {
        this.options.logger.warn('What an agent delivered could not be read', {
          action,
          threadId: sessionId,
          ...(eventId ? { eventId } : {}),
          error: errorMessage(error),
        });
      },
      ...(this.options.nativeDeclaredPullRequestResolver
        ? {
            pullRequestResolver: this.options.nativeDeclaredPullRequestResolver,
          }
        : {}),
    });
    this.childWorkTranscripts = createChildWorkTranscriptModule({
      listChildWorkHistory: (threadId) =>
        (
          this.options.eventStore
            ?.listChildWorkHistoryForThreads([threadId])
            .get(threadId) ?? []
        ).map((row) => row.payload),
      canReadSession: (threadId, authority) =>
        this.sessionAuthz.canReadSession(threadId, authority),
    });
    this.monitoringBridge = new OrchestrationMonitoringBridge(
      options.monitoringEmitter,
      (threadId) => this.monitoringContextFor(threadId),
    );
    if (options.eventStore) {
      this.conversationHistoryReader = new ConversationHistoryReadService({
        eventStore: options.eventStore,
        ownerUserIdsFor: (authority) =>
          this.sessionAuthz.transcriptOwnerConstraint(authority).ownerUserIds ??
          [],
        canReadSession: (threadId, authority) =>
          this.sessionAuthz.canReadSession(threadId, authority),
        hydratePersistedSession: (threadId) => {
          const persisted = options.eventStore?.readSessionByThread(threadId);
          if (persisted)
            this.sessionAuthz.hydratePersistedTenantContexts([persisted]);
          return persisted;
        },
        loadedSessionForThread: (threadId) =>
          this.sessionReadModel.get(threadId),
        observeAnswerability: (threadId, provider, observedAt) =>
          this.observeAnswerability(threadId, provider, observedAt),
        activityProjection: this.conversationActivity,
      });
    }
    // ConversationLineage captures `turnDeduplicator` and
    // `conversationHistoryReader` BY VALUE (slice-3 precedent) — both are
    // assigned above; constructing it earlier would silently capture
    // undefined for both. Nothing mutates `options` post-construction.
    this.conversationLineage = new ConversationLineage({
      ...(options.eventStore ? { eventStore: options.eventStore } : {}),
      logger: options.logger,
      recordedSessionOwnerId: (threadId) =>
        this.sessionAuthz.sessionOwnRecordedOwnerId(threadId),
      canUserReadSession: (threadId, authority) =>
        this.canUserReadSession(threadId, authority),
      ...(options.resumeCursorSupport
        ? { resumeCursorSupport: options.resumeCursorSupport }
        : {}),
      perTurnModelOverride: (provider) =>
        options.adapterRegistry.get(provider)?.metadata.modelLaunch
          ?.overridePerTurn !== false,
      // Only the adapter the Session is bound to knows its engine process.
      engineStillRunning: (threadId) => {
        const bound = this.sessionAdapters.get(threadId);
        return bound?.engineEnded !== undefined && !bound.engineEnded(threadId);
      },
      ...(options.preToolPolicyReplaced
        ? {
            // A replaced Session whose engine can restart in place is parked
            // by the turn's own dispatch instead (`policyRelaunch`); only one
            // that cannot resume needs a successor.
            needsPolicySuccessor: async (threadId: string) =>
              (await this.policyReplacement(threadId)) === 'successor',
            retireReplacedSession: (threadId: string) =>
              this.retirePolicyReplacedEngine(threadId),
          }
        : {}),
      needsCoordinatorToolsSuccessor: (conversationId, detail) => {
        const store = options.eventStore;
        const provider = detail.session.provider;
        const adapter = options.adapterRegistry.get(provider);
        if (
          !store ||
          ENGINE_CAPABILITY_MATRICES[provider]?.toolServers.state !==
            'session' ||
          // #6067: an engine that takes only a chat's default tools never
          // carries a coordinator's, so no successor would gain them.
          !deliversAuthoredToolServers(ENGINE_CAPABILITY_MATRICES[provider]) ||
          options.coordinatorEnabled?.() !== true ||
          !store.isCoordinatorConversation(conversationId)
        )
          return false;
        if (adapter?.coordinatorToolsNeedSuccessor?.(detail.session.threadId))
          return true;
        if (adapter?.coordinatorToolsRefresh) return false;
        const currentGeneration = options.coordinatorGenerationForSession?.(
          detail.session.threadId,
        );
        if (
          currentGeneration !== undefined &&
          this.coordinatorToolGenerations.get(detail.session.threadId) !==
            currentGeneration
        )
          return true;
        const ports = coordinatorDeliveryPorts({
          eventStore: store,
          service: this,
        });
        return readCoordinatorDelivery(conversationId, {
          ...ports,
          currentSessionId: () => detail.session.threadId,
          lastTurnEnded: () => false,
          boundaryActive: () => false,
        }).toolsPending;
      },
      nativeReturnSupported: (provider) => {
        const adapter = options.adapterRegistry.get(provider);
        const continuity = adapter?.metadata.continuity;
        return (
          continuity?.resumeIdentity === 'require-match' &&
          continuity.nativeReturn === 'same-binding' &&
          typeof adapter?.retireSession === 'function'
        );
      },
      nativeMemoryOwnsTranscriptFor: (provider) =>
        this.durabilityProfileForProvider(provider)?.contextCarriage.history ===
          'station-memory' && this.supportsNativeMemoryContinuity(),
      nativeIdentityRequiredFor: (provider) =>
        options.adapterRegistry.get(provider)?.metadata.continuity
          ?.resumeIdentity === 'require-match',
      readForkContextDelivery: (id, scope) =>
        this.forkContexts.delivery(id, scope),
      ...(this.turnDeduplicator
        ? { turnDeduplicator: this.turnDeduplicator }
        : {}),
      ...(this.conversationHistoryReader
        ? { conversationHistoryReader: this.conversationHistoryReader }
        : {}),
      readSession: (threadId, authority) =>
        this.readSession(threadId, authority),
      readSessionMessages: (threadId, authority) =>
        this.readSessionMessages(threadId, authority),
      readSessionSeedMessages: (threadId, authority) =>
        this.readSessionSeedMessages(threadId, authority),
      listSessionReadModel: (authority, options) =>
        this.listSessionReadModel(authority, options),
      canReadSession: (threadId, authority) =>
        this.sessionAuthz.canReadSession(threadId, authority),
    });
    this.conversationOpenResolver = createConversationOpenResolver({
      currentSessionId: (conversationId) =>
        this.conversationLineage.currentConversationSessionId(conversationId),
      readCurrent: async ({ conversationId, authority, prefetched }) => {
        const detail = prefetched
          ? prefetched.detail
          : await this.conversationLineage.readCurrentConversationSession(
              conversationId,
              authority,
            );
        if (!detail) return null;
        const session = detail.session;
        const lineageTail =
          this.conversationLineage.currentConversationSessionId(conversationId);
        const startMetadata = this.readLatestSessionStartMetadata(
          session.threadId,
          detail.events,
        );
        // The adapter-safe metadata projection above strips the server-minted Environment identity.
        const identityEvent = [...detail.events]
          .reverse()
          .find(
            (event) =>
              event.threadId === session.threadId &&
              event.method === 'session.started',
          );
        const recordedEnvironmentId =
          identityEvent?.method === 'session.started' &&
          typeof identityEvent.metadata?.environmentId === 'string'
            ? identityEvent.metadata.environmentId
            : undefined;
        const currentEnvironmentId =
          recordedEnvironmentId &&
          session.controlMode === 'station-owned' &&
          !this.isPeerDelegationActivityRecord(session.threadId)
            ? await this.options
                .readCurrentEnvironmentId?.()
                .catch(() => undefined)
            : undefined;
        const connection = parseEngineConnectionId(startMetadata?.connectionId);
        const disconnected =
          connection &&
          isAcpFamilyEngine(session.provider) &&
          (await this.options.isAcpConnectionConfigured?.(connection)) ===
            false;
        const executionAgentId =
          typeof startMetadata?.executionAgentId === 'string'
            ? agentId(startMetadata.executionAgentId)
            : undefined;
        const expectedDefinitionFingerprint =
          executionAgentId &&
          typeof startMetadata?.expectedDefinitionFingerprint === 'string' &&
          /^sha256:[0-9a-f]{64}$/.test(
            startMetadata.expectedDefinitionFingerprint,
          )
            ? startMetadata.expectedDefinitionFingerprint
            : undefined;
        const model = session.reportedModel ?? session.model;
        const nextTurnStartsSession =
          await this.conversationLineage.nextTurnStartsSession(
            conversationId,
            detail,
            authority,
          );
        const describesHandoffPredecessor =
          session.threadId !== lineageTail &&
          !this.sessionReadModel.has(lineageTail) &&
          this.conversationLineage.unstartedHandoffPredecessor(
            conversationId,
            lineageTail,
          ) === session.threadId;
        return {
          sessionId: session.threadId,
          ...(describesHandoffPredecessor ||
          (session.threadId !== lineageTail &&
            session.threadId ===
              this.conversationLineage.plainReservationPredecessor(
                conversationId,
              ))
            ? { reservedSuccessorSessionId: lineageTail }
            : {}),
          ...(session.assignedAgentSlug
            ? {
                execution: {
                  sessionId: session.threadId,
                  ...(currentEnvironmentId &&
                  currentEnvironmentId === recordedEnvironmentId
                    ? { environment: { kind: 'current' as const } }
                    : {}),
                  agentId: publicAgentIdFromRuntimeKey(
                    session.assignedAgentSlug,
                  ),
                  provider: session.provider,
                  durability: readProviderDurabilityProfile(session),
                  ...(executionAgentId ? { executionAgentId } : {}),
                  ...(expectedDefinitionFingerprint
                    ? { expectedDefinitionFingerprint }
                    : {}),
                  ...(connection ? { engineConnectionId: connection } : {}),
                  ...(model ? { model } : {}),
                  ...(session.appliedModel
                    ? { acceptedModel: session.appliedModel }
                    : {}),
                },
              }
            : {}),
          messageCount:
            prefetched?.messageCount ??
            this.readSessionMessages(detail.session.threadId, authority).length,
          answerability: detail.session.answerability,
          // Continuation is a server decision over the CURRENT replaceable
          // Session. A historical/nonmutable inventory row, a read-only
          // attachment, an active turn, a pending review, or a stopped child
          // does not become writable merely because the selected Agent has a
          // provider today.
          canContinue:
            !describesHandoffPredecessor &&
            !disconnected &&
            canResolveConversationContinuation(detail),
          continuationPending: describesHandoffPredecessor
            ? this.startsUnderway.has(lineageTail)
            : isConversationContinuationPending(detail),
          ...(disconnected || nextTurnStartsSession === undefined
            ? {}
            : { nextTurnStartsSession }),
          ...(detail.session.conversationActivity
            ? { activity: detail.session.conversationActivity }
            : {}),
        };
      },
      reportUnavailable: (conversationId, error) =>
        options.logger.warn('Conversation open resolution is unavailable', {
          conversationId,
          error: errorMessage(error),
        }),
    });
    this.flowPolicy = new FlowPolicySidecar({
      flowRunService: () => options.flowRunService,
      veritasReadinessService: () => options.veritasReadinessService,
      agentPolicyService: () => options.agentPolicyService,
      workflowSidecarService: () => options.workflowSidecarService,
      publishEvent: (event) => {
        this.projectAndPublishEvent(event);
      },
      // The SERVICE forwarders: keep the T9 latch in the composed path.
      readSession: (threadId, authority, options) =>
        this.readSession(threadId, authority, options),
      readSessionEventPayloads: (threadId, authority, eventMethods) =>
        this.readSessionEventPayloads(threadId, authority, eventMethods),
      runtimeKindFor: (provider) => this.runtimeKindFor(provider),
      engineExecutionForAdapter: (adapter) =>
        engineExecutionForAdapter(adapter),
      latestEventPayloadByMethod: (threadId, method) =>
        this.options.eventStore?.latestEventByMethod(threadId, method)?.payload,
      logger: options.logger,
    });
    this.credentialProfileRecovery = new CredentialProfileRecovery({
      dispatchSendTurn: async ({
        resourceAdmissionIntent,
        sourceTurnId,
        sourceClientTurnId,
        ...replay
      }) => {
        // Before anything is touched, so a refusal says that nothing was sent.
        this.assertReplayStartAllowed(replay.threadId);
        await this.parkEndedEngineForReplay(replay.threadId);
        this.assertReplayWritable(replay.threadId);
        return this.dispatch({ type: 'sendTurn', input: replay }, undefined, {
          resourceAdmissionIntent,
          pendingStartTarget: {
            turnId: sourceTurnId,
            clientTurnId: sourceClientTurnId,
          },
        });
      },
      providerAcceptsResponse: (provider) =>
        this.options.adapterRegistry.get(provider)?.metadata.recovery
          ?.dispatchSettlement === 'provider-response',
      interruptRecoveredTurn: (input) => this.interruptRecoveredTurn(input),
      restartProviderSession: (input) =>
        this.restartCredentialProfileProviderSession(input),
      reportRedispatchFailed: (threadId, turnId, provider) =>
        this.internalStops.reportRedispatchFailed(threadId, turnId, provider),
      replayModelOptions: (threadId, provider, modelOptions) =>
        this.replayModelOptionsWithPosture(threadId, provider, modelOptions),
      assertAccessStillStands: (threadId, provider) =>
        this.assertEngineStartAllowed({ threadId, provider }),
      assertRetainedWorkspaceAuthorized: async (threadId) => {
        await this.authorizedConversationWorkspace(threadId);
        // The last check before the engine gets the message again.
        this.assertReplayWritable(threadId);
      },
      replayConfinement: (threadId) =>
        this.confinementOfRunningWork(threadId).confinement,
      onTurnDispatched: (input) =>
        this.monitoringBridge.onTurnDispatched(input),
      forgetCoalescedThread: (threadId) =>
        this.deltaCoalescer.forgetThread(threadId),
      markThreadQuarantined: (threadId) => {
        this.quarantinedThreads.add(threadId);
      },
      sessionAdapterFor: (threadId) => this.sessionAdapters.get(threadId),
      loadedProviderFor: (threadId) =>
        this.sessionReadModel.get(threadId)?.provider,
      providerForThread: (threadId) => this.threadProviders.get(threadId),
      // The divergent teardown flags are declared HERE, not in the module:
      // the slice-2 source invariant scans only this file and keys this
      // site by the collaborator it is handed to (the seam docblock table's
      // CredentialProfileRecovery row).
      forgetThreadState: (threadId) =>
        this.forgetThreadState(threadId, {
          policyThreads: true,
          flowBoundThreads: true,
        }),
      markSessionClosed: (threadId, provider) => {
        this.options.eventStore?.markSessionClosed(threadId, provider);
      },
      logger: options.logger,
    });
    this.interruptedTurns = new InterruptedTurnRecovery({
      // Lazy: the store is optional and may be swapped after construction.
      eventStore: () => this.options.eventStore,
      // The Map is absorbed HERE so the module never holds a handle (T13).
      memoryAdapterFor: (agentSlug) =>
        this.options.memoryAdapters?.get(agentSlug),
      // Boolean, NOT void: the module's M4 refusal branch reads it.
      publishEvent: (event) => this.projectAndPublishEvent(event),
      // Taking a turn up again is a start like any other, and passes the same
      // rule. Asked only as Station starts, so it never cuts off a turn that
      // runs. Any other engine's turn is closed as always, and what goes on
      // after it waits in the queue.
      recoverDurableTurn:
        options.recoverDurableTurn &&
        (async (input) => {
          const { threadId } = input.record;
          if (options.durableTurnGoesOn?.(threadId, input.turnId) ?? true) {
            const access = this.chatAccessState(threadId);
            if (access === 'waits') return 'retry';
            if (access === 'ended') return { closed: NOT_CONTINUED_REASON };
            if (!this.mayWorkOnChat(threadId)) return 'not-owned';
          }
          return options.recoverDurableTurn!(input);
        }),
      logger: this.options.logger,
    });
    this.turnProvenance = new TurnProvenanceSidecar({
      eventStore: () => this.options.eventStore,
      logger: this.options.logger,
    });
    this.adapterRetirement = new AdapterRetirement({
      // Lazy: the LIVE option, read at each deadline.
      configuredStopTimeoutMs: () => this.options.adapterStopTimeoutMs,
      // A named dep, never a move: this method is one of the six
      // `forgetThreadState` sites the T10(3) source invariant counts in
      // THIS file, so it must stay here.
      finalizeStoppedAdapterSessions: (adapter, sessions, reason) =>
        this.finalizeStoppedAdapterSessions(adapter, sessions, reason),
      logger: this.options.logger,
    });
    this.connectionSmoke = new ConnectionSmoke({
      // The PUBLIC dispatch — it carries its own initialize() latch and is
      // the only entry point accepting the third `internal` argument the
      // smoke's systemPrompt/profile selection needs (see
      // `dispatchWithReceipt`'s docblock).
      dispatch: (command, context, internal) =>
        this.dispatch(command, context, internal),
      listEventPayloads: (threadId) =>
        (this.options.eventStore?.listEvents(threadId) ?? []).map(
          (item) => item.payload,
        ),
      // The SERVICE forwarder, never `transcriptReads` directly: it carries
      // the T9 latch, so the composition is byte-identical to in-service.
      readSessionMessages: (threadId, authority) =>
        this.readSessionMessages(threadId, authority),
      // The bounded-await helpers moved to AdapterRetirement (slice 12);
      // ConnectionSmoke is one of the two callers that are not retirements.
      // Still lazy arrows: the module reads the LIVE
      // `options.adapterStopTimeoutMs` at call time.
      adapterStopTimeoutMs: () => this.adapterRetirement.adapterStopTimeoutMs(),
      runCleanupWithinDeadline: (cleanup, label, deadlineAt) =>
        this.adapterRetirement.runCleanupWithinDeadline(
          cleanup,
          label,
          deadlineAt,
        ),
      runOperationWithinDeadline: (operation, label, deadlineAt) =>
        this.adapterRetirement.runOperationWithinDeadline(
          operation,
          label,
          deadlineAt,
        ),
      adapterFor: (provider) => this.options.adapterRegistry.get(provider),
      // C7's ONE raw read, as a named boolean — never a Map handle (T13).
      hasThreadProvider: (threadId) => this.threadProviders.has(threadId),
      // Deliberately never rescinded on this path; see the module docblock.
      armInternalStop: (threadId) => {
        this.internalStops.arm(threadId);
      },
      deleteThread: (threadId) => {
        this.options.eventStore?.deleteThread(threadId);
      },
      invalidateSessionOwner: (threadId) => {
        this.sessionAuthz.invalidateSessionOwner(threadId);
      },
    });
    this.cooperativeStop = new CooperativeStop({
      // Called, not captured: reads the LIVE options value per stop.
      configuredBudgetMs: () => this.options.cooperativeStopBudgetMs,
      listSessionProjectionEvents: (threadId) =>
        (
          this.options.eventStore?.listSessionProjectionEvents(threadId) ?? []
        ).map((stored) => stored.payload),
      sessionAdapterFor: (threadId) => this.sessionAdapters.get(threadId),
      publishEvent: (event) => {
        this.projectAndPublishEvent(event);
      },
      assertAdapterCurrentAfterCommand: (adapter) =>
        this.assertAdapterCurrentAfterCommand(adapter),
      loadedOrPersistedSession: (threadId) =>
        this.sessionReadModel.get(threadId) ??
        this.options.eventStore?.readSessionByThread(threadId),
      persistedSession: (threadId) =>
        this.options.eventStore?.readSessionByThread(threadId),
      upsertLoadedSession: (threadId, session) => {
        this.sessionReadModel.set(threadId, session);
      },
      upsertSession: (session) => {
        this.options.eventStore?.upsertSession(session);
      },
      // The divergent teardown flags are declared HERE, not in the module
      // (slice-2 source invariant, T10(3)): the scan reads only this file,
      // and an inline literal is the only form it can see. The scan keys
      // this site by the collaborator it is handed to (the docblock table's
      // CooperativeStop row).
      forgetThreadState: (threadId) =>
        this.forgetThreadState(threadId, {
          policyThreads: true,
          turnProgress: true,
        }),
      logger: options.logger,
    });
    if (options.eventStore) {
      const recoveryDispatchAdapter = this.createRecoveryDispatchAdapter();
      const recoveryLedger = options.eventStore.createRecoveryLedger({
        credentialStartup: {
          inspect: (input) =>
            options.credentialProfileRecoveryAdapter?.inspectStartup?.(input) ??
            Promise.resolve({ kind: 'indeterminate' as const }),
          settle: (input) =>
            options.credentialProfileRecoveryAdapter?.settleStartup?.(input) ??
            Promise.resolve({ kind: 'indeterminate' as const }),
          acknowledge: async (input) =>
            (await options.credentialProfileRecoveryAdapter?.acknowledgeStartup?.(
              input,
            )) ?? { kind: 'unavailable' as const },
        },
      });
      if (options.credentialProfileRecoveryAdapter) {
        this.credentialRecovery = createCredentialRecoveryModule({
          ledger: recoveryLedger,
          logger: options.logger,
          adapter: options.credentialProfileRecoveryAdapter,
          dispatchAdapter: recoveryDispatchAdapter,
          restoreSession: async (input) =>
            this.credentialProfileRecovery.restoreSession(input),
          quarantineSession: async (threadId) =>
            this.quarantineCredentialProfileRecoverySession(threadId),
          setRestarting: (threadId, restarting) =>
            this.credentialProfileRecovery.setRestarting(threadId, restarting),
          now: () => new Date(),
        });
      }
      this.recoveryCoordinator = new SessionRecoveryCoordinator({
        eventStore: options.eventStore,
        recoveryLedger,
        recoveryDispatchAdapter,
        adapterForProvider: (provider) =>
          this.options.adapterRegistry.get(provider),
        credentialRecovery: this.credentialRecovery,
        isCredentialRestarting: (threadId) =>
          this.credentialProfileRecovery.isRestarting(threadId),
        autoResume: async () =>
          (await options.resolveUsageLimitAutoResume?.()) === true,
        resumeChoices: options.eventStore.usageLimitResumeChoices?.(),
        accessState: (threadId) => this.chatAccessState(threadId),
        onOutcome: ({ failureKind, decision, outcome }) => {
          this.usageTelemetry?.trackSessionRecovery({
            failure_kind: failureKind,
            decision,
            outcome,
          });
        },
      });
    }
  }

  setUsageTelemetry(usageTelemetry: UsageTelemetryObserver | undefined): void {
    this.usageTelemetry = usageTelemetry;
  }

  initialize(): void {
    try {
      this.initializeEventConsumption();
    } catch (error) {
      this.stopEventConsumption();
      throw error;
    }
  }

  private initializeEventConsumption(): void {
    if (this.eventConsumptionStopped || this.options.eventStore?.isClosed)
      throw new SessionStartIndeterminateError(
        undefined,
        'Orchestration event store is closed.',
      );
    if (this.started) return;
    this.started = true;
    this.storeClosingUnsubscribe = this.options.eventStore?.onClosing(() =>
      this.stopEventConsumption(),
    );
    this.adoption.registerOwner();
    const parkAfterMs =
      this.options.idleSessionParkAfterMs ?? IDLE_SESSION_PARK_AFTER_MS;
    if (parkAfterMs > 0) {
      this.idleSweepTimer = setInterval(() => {
        const startedAt = beginSyncWork();
        try {
          void this.sweepIdleSessions().catch((error) => {
            this.options.logger.warn('Idle session sweep failed', {
              error: errorMessage(error),
            });
          });
        } finally {
          endSyncWork('timer.idle-session-sweep', startedAt);
        }
      }, this.options.idleSessionSweepMs ?? IDLE_SESSION_SWEEP_MS);
      this.idleSweepTimer.unref?.();
    }

    this.consumeCurrentAdapterEvents();
    this.adapterRegistryUnsubscribe = this.options.adapterRegistry.onChange?.(
      () => this.consumeCurrentAdapterEvents(),
    );

    void this.adoption
      .startReconciliation()
      .then(() => this.recoverSessions())
      .then(async (observation) => {
        await this.reconcileCascadeStops();
        return observation;
      })
      .then((observation) => {
        this.attachedSubjectRecovery = observation.scanObserved
          ? { outcome: 'observed', observation }
          : { outcome: 'failed' };
      })
      .catch((error) => {
        this.attachedSubjectRecovery = { outcome: 'failed' };
        // Both upstream steps do unguarded durable reads
        // (`adoptionLedger.reservations()`, `readSessions()`), so this chain can
        // reject. On `main` that only produced an unhandled rejection; since
        // archive#1779 it would ALSO leave `sessionAttachmentSettled` false
        // for the process lifetime — a permanent fail-open — and skip
        // `recoveryCoordinator.reconcile()` entirely. Caught and logged so
        // the `finally` below always runs.
        this.options.logger.warn(
          'Session recovery did not complete; attachment settles on whatever this process reached',
          { error: errorMessage(error) },
        );
      })
      .finally(() => {
        // archive#1745: `sessionAdapters` now reflects every thread this
        // process actually re-attached (or failed to), which is the ONE
        // input `projectRequestAnswerability` cannot honestly guess at
        // before this point. Until it is set, that projection answers
        // `answerable` for everything — see `sessionAttachmentSettled`.
        //
        // SETTLED EVEN ON FAILURE, deliberately. The alternative — hold the
        // window open when recovery throws — sounds conservative and is
        // strictly worse: the fail-open then never closes, so a genuinely
        // stranded approval is shown forever, and `reconcile()` never runs.
        //
        // The residual is real and is bounded rather than argued away: a
        // thread recovery had not yet reached reads `detached`, and an earlier
        // version of this comment claimed that was harmless because "a
        // `past_resume` session cannot be answered by anyone". That is FALSE
        // and this file's own predicate says so — `projectRequestAnswerability`
        // checks attachment FIRST and unconditionally, precisely because a
        // thread this process is holding can answer its own requests whatever
        // its log folds to (pinned by the liveness-guard test). So the honest
        // statement is: the residual is confined to sessions recovery had not
        // reached before it threw, and it is strictly smaller than a permanent
        // fail-open, which is the only other option.
        //
        // archive#1284's startup orphan-reconciliation pass used to run
        // here, behind a `providerRegistrationSettled` barrier, and it is
        // gone: the barrier existed only because the pass WROTE an
        // irreversible cancellation, and there is nothing irreversible left
        // to order. `recoveryCoordinator.reconcile()` — which never had any
        // dependency on plugin registration — is no longer delayed behind
        // plugin asset loading as a side effect of guarding a fact it does
        // not read.
        this.sessionAttachmentSettled = true;
        this.sessionAttachmentSettledSignal.settle();
        receiptBus.publish({ kind: 'session.attachment.settled' });
        try {
          this.recoveryCoordinator?.reconcile();
        } catch (error) {
          // Startup recovery is intentionally fire-and-forget. A store may
          // have been retired while its final settlement microtask was still
          // queued; never turn that teardown race into an unhandled process
          // rejection after attachment state has already settled.
          this.options.logger.warn(
            'Recovery-intent reconciliation did not complete after session attachment settled',
            { error: errorMessage(error) },
          );
        }
        // archive#4080: after recovered sessions are tracked, so a
        // thread's provider/owner can resolve the same way any other
        // post-recovery read of it does. Fire-and-forget, like the
        // recovery-intent reconciliation just above — a failure here must
        // never surface as an unhandled rejection after attachment state
        // has already settled; unwritten banners simply retry next boot.
        void this.interruptedTurns
          .consume()
          .catch((error) => {
            this.options.logger.warn(
              'Interrupted-turn boundary consumption did not complete',
              { error: errorMessage(error) },
            );
          })
          .finally(() =>
            this.interruptedTurnsSettled.settle(
              this.interruptedTurns.recoveredTurns(),
            ),
          );
      });
  }

  /**
   * The process-local half of the answerability decoration (archive#1778):
   * what THIS process, right now, knows about a session's thread and its
   * provider's adapter. `buildOrchestrationSessionSummary` supplies the
   * third input (the folded lifecycle state) and calls the one predicate.
   *
   * Nothing is written and nothing is cancelled. Every read recomputes it, so
   * the case that forced the old `providerRegistrationSettled` barrier — a
   * plugin whose adapter registers after boot ordering says it should have —
   * self-heals on the next read instead of needing a happens-before nobody
   * can enforce.
   *
   * `observedAt` is passed in rather than read here so that every summary in
   * ONE list read carries ONE observation timestamp: the list is one
   * observation of this process's state, not N of them, and a client
   * comparing rows should not see them drift apart by microseconds.
   */
  private observeAnswerability(
    threadId: string,
    /**
     * Absent only where the session record itself is absent, which
     * `buildOrchestrationSessionSummary` rejects outright — so this is not a
     * fallback that decides anything, and "no provider named" honestly maps
     * to "no adapter registered for it".
     */
    provider: string | undefined,
    observedAt: string,
  ): SessionAnswerabilityObservation {
    return {
      threadAttachment: !this.sessionAttachmentSettled
        ? 'unknown'
        : this.sessionAdapters.has(threadId)
          ? 'attached'
          : 'detached',
      providerRegistered:
        provider !== undefined &&
        this.options.adapterRegistry.get(provider) !== undefined,
      observedBy: servingInstanceIdentity(),
      observedAt,
    };
  }

  private createRecoveryDispatchAdapter(): RecoveryDispatchAdapter {
    const adapter = this.credentialProfileRecovery.createDispatchAdapter();
    return {
      ...adapter,
      dispatch: async (input) => {
        // A profile restart can send directly to its replacement engine.
        if (this.idleRestart) return { kind: 'rejected' };
        // Before an account is switched or an engine restarted for it.
        if (this.sendsAgainInSomebodyElses(input.replay.threadId))
          return { kind: 'rejected' };
        this.recoveryDispatches += 1;
        try {
          return await adapter.dispatch(input);
        } finally {
          this.recoveryDispatches -= 1;
        }
      },
    };
  }

  private quarantineCredentialProfileRecoverySession(
    threadId: string,
  ): Promise<void> {
    return this.credentialProfileRecovery.quarantineSession(threadId);
  }

  /**
   * Recovery-compensation interrupt (C6a's execution half — slice 7 kept
   * adapter resolution and both adapter-currency asserts beside the
   * registry and the thread index, as one collapsed dep).
   */
  private async interruptRecoveredTurn({
    threadId,
    turnId,
  }: {
    threadId: string;
    turnId?: string;
  }): Promise<void> {
    const adapter = await resolveOrchestrationAdapterForThread({
      threadId,
      threadProviders: this.threadProviders,
      requireAdapter: (provider) => this.requireAdapter(provider),
      adapters: this.options.adapterRegistry.list(),
    });
    this.assertAdapterCurrent(adapter);
    await adapter.interruptTurn(threadId, turnId);
    this.assertAdapterCurrentAfterCommand(adapter);
  }

  /**
   * station#1877: stop ONE provider-reported subagent, targeted rather than
   * a blanket turn interrupt. #2486: an engine with no softer path (Codex)
   * may end its own active turn as part of this — never any OTHER sibling —
   * see `stopProviderTask` on `ProviderAdapterShape`.
   *
   * Deliberately does NOT fall back to `interruptTurn` when the adapter has
   * no task-scoped stop: a turn interrupt ends every other running subagent
   * too, which is the outcome this exists to avoid. An engine without the
   * seam answers `unsupported` and the caller renders no control.
   */
  async stopProviderTask(
    threadId: string,
    taskId: string,
  ): Promise<ProviderTaskStopResult> {
    const adapter = await resolveOrchestrationAdapterForThread({
      threadId,
      threadProviders: this.threadProviders,
      requireAdapter: (provider) => this.requireAdapter(provider),
      adapters: this.options.adapterRegistry.list(),
    });
    this.assertAdapterCurrent(adapter);
    if (!adapter.stopProviderTask) return { outcome: 'unsupported' };
    const result = await adapter.stopProviderTask(threadId, taskId);
    this.assertAdapterCurrentAfterCommand(adapter);
    return result;
  }

  /**
   * Restart one of the session's engine-run MCP servers (and optionally
   * start its sign-in), through the adapter's `reconnectMcpServer`. An
   * adapter without it answers `unsupported`; the engine's own answer,
   * including a refusal, is returned as it gave it.
   */
  async reconnectEngineMcpServer(
    threadId: string,
    serverName: string,
    options: { startOAuth: boolean },
  ): Promise<EngineCommandOutcome> {
    const adapter = await resolveOrchestrationAdapterForThread({
      threadId,
      threadProviders: this.threadProviders,
      requireAdapter: (provider) => this.requireAdapter(provider),
      adapters: this.options.adapterRegistry.list(),
    });
    this.assertAdapterCurrent(adapter);
    if (!adapter.reconnectMcpServer) return { kind: 'unsupported' };
    const outcome = await adapter.reconnectMcpServer(
      threadId,
      serverName,
      options,
    );
    this.assertAdapterCurrentAfterCommand(adapter);
    return outcome;
  }

  /**
   * The adapter holding a live engine for `threadId`, or undefined. Never
   * starts one: a session restored from disk with no process stays without
   * one.
   */
  private async liveAdapterForThread(
    threadId: string,
  ): Promise<ProviderAdapterShape | undefined> {
    try {
      return await resolveOrchestrationAdapterForThread({
        threadId,
        threadProviders: this.threadProviders,
        requireAdapter: (provider) => this.requireAdapter(provider),
        adapters: this.options.adapterRegistry.list(),
      });
    } catch {
      return undefined;
    }
  }

  /**
   * This session's continuity as its live engine declared it. A session no
   * engine process holds, or whose adapter declares nothing per session,
   * reads `live: false` / `none`, so nothing is offered for it.
   */
  async readSessionLiveContinuity(
    threadId: string,
  ): Promise<SessionLiveContinuity> {
    const adapter = await this.liveAdapterForThread(threadId);
    if (!adapter?.sessionContinuity)
      return { live: false, rewind: 'none', fork: 'none' };
    return adapter.sessionContinuity(threadId);
  }

  /**
   * Rewind a live session's engine context in place to before `turnId`,
   * through the adapter's `rewindSession`. The transcript is untouched; the
   * adapter's own marker event records which turns the engine no longer
   * holds. No engine is started for a session without one.
   */
  async rewindSessionToTurn(
    threadId: string,
    turnId: string,
  ): Promise<SessionRewindOutcome> {
    const adapter = await this.liveAdapterForThread(threadId);
    if (!adapter) return { kind: 'refused', reason: 'not-live' };
    this.assertAdapterCurrent(adapter);
    if (!adapter.rewindSession)
      return { kind: 'refused', reason: 'unsupported' };
    const outcome = await adapter.rewindSession(threadId, turnId);
    this.assertAdapterCurrentAfterCommand(adapter);
    return outcome;
  }

  /**
   * Server-owned lifecycle interruption for bounded unattended work. The
   * caller cannot name a provider or a turn: the persisted thread identity
   * resolves both, preserving the same adapter-currency checks as recovery.
   */
  async interruptTurn(threadId: string): Promise<void> {
    await this.interruptRecoveredTurn({ threadId });
  }

  /**
   * archive#3525 fix round FIX 1: `armedInternalStopTurnId` in the return
   * value is `undefined` when no turn was open to suppress, and otherwise
   * names the turn id `internalStops.arm` armed BEFORE the
   * `stopSession` below — every caller of this method is responsible for
   * rescinding it (`internalStops.rescind`) once it knows whether a
   * real re-dispatch actually followed. This method rescinds it itself for
   * failures within its OWN body (probe-proven: `adapter.startSession`
   * rejecting left the suppression armed with nothing ever going on to
   * consume it, silently swallowing the "needs attention" push for a
   * credential restart that never actually replayed anything).
   */
  private async restartCredentialProfileProviderSession(input: {
    threadId: string;
    signal: AbortSignal;
    modelId?: string;
    modelOptions?: Record<string, unknown>;
    credentialProfileRef?: string;
    /** #4568: derived by CredentialProfileRecovery from the source turn. */
    resourceAdmissionIntent?: RuntimeEngineStartIntent;
    sourceTurnId?: string;
    sourceClientTurnId?: string;
  }): Promise<{
    adapter: ProviderAdapterShape;
    armedInternalStopTurnId?: string;
  }> {
    const existing = this.sessionReadModel.get(input.threadId);
    if (!existing) {
      throw markSessionUntouched(
        new Error('Credential profile recovery session is unavailable.'),
      );
    }
    // Before the running engine is stopped: a refusal leaves it as it is.
    const chatRun: EngineSessionStart = {
      threadId: input.threadId,
      provider: existing.provider,
    };
    try {
      this.assertEngineStartAllowed(chatRun);
    } catch (error) {
      if (error instanceof Error) throw markSessionUntouched(error);
      throw error;
    }
    try {
      assertInheritedDelegationToolPolicy(
        this.firstStartedMetadataOfThread(input.threadId)?.delegation,
      );
      assertInheritedDelegationToolPolicy(
        this.readLatestSessionStartMetadata(input.threadId)?.delegation,
      );
    } catch (error) {
      if (error instanceof Error) throw markSessionUntouched(error);
      throw error;
    }
    // #484 phase A follow-up: credential-recovery replays carry no
    // admission context, and the caller follows this restart with a DIRECT
    // `adapter.sendTurn` that bypasses dispatch — so a thread whose
    // persisted binding carries portable consent refuses HERE, before any
    // provider effect, instead of replaying a portable session the current
    // offer never authorized. Ordinary retained Project authority is checked
    // separately after restart preparation, immediately before provider start.
    {
      const unadmittedConsent = this.persistedPortableConsentOfThread(
        input.threadId,
      );
      // Nothing has been stopped yet: recovery must not restore this session.
      if (unadmittedConsent)
        throw markSessionUntouched(
          portableRefusalForUnadmittedThread(unadmittedConsent),
        );
    }
    // archive#3476: resolve by the session's own persisted provider rather
    // than by probing every adapter for a live thread. This path REPLACES the
    // provider process wholesale, so it must work for a session restored at
    // boot with no engine behind it — boot reconciliation reaches here via
    // `CredentialProfileRecovery.restoreSession`, and a throw there quarantines
    // the session (which closes it, destroying `resumeCursor`). Starting an
    // engine only to stop it again would be the alternative, and would be
    // absurd.
    const adapter = this.requireAdapter(existing.provider);
    this.threadProviders.set(input.threadId, adapter.provider);
    let armedInternalStopTurnId: string | undefined;
    let sessionTouched = false;
    const stopExistingSession = async () => {
      sessionTouched = true;
      // archive#3525: this stop tears down mid-turn, and the caller may
      // re-dispatch the SAME turn afterward — an internal retry, not a
      // user-visible failure, PROVIDED the rest of this restart (and the
      // caller's own follow-up) actually succeeds. The `catch` below (and
      // each caller's own handling of the returned id) is what keeps this
      // conditional rather than a standing promise nothing redeems.
      armedInternalStopTurnId = this.internalStops.arm(input.threadId);
      try {
        await adapter.stopSession(input.threadId);
      } catch (error) {
        // archive#3525 fix round MEDIUM 1: `stopSession` rejecting gets its
        // OWN try/catch, separate from the restart's remaining steps below —
        // a single shared catch could not distinguish "torn down, then the
        // retry failed" (a genuine redispatch failure) from "the teardown
        // itself failed" (possibly no failure to report at all).
        //
        // Rescind WITHOUT emitting `INTERNAL_STOP_REDISPATCH_FAILED` here.
        // This is safe because BOTH recovery-capable adapters that can reach
        // this catch retain the session on a failed stop: codex's real
        // `stopSession` rethrows when `terminateRecord` fails, restores
        // `record.stopped = false`, and never reaches
        // `publishOrphanedTurnFailure` — the turn is still running, and will
        // publish its own genuine terminal through the normal pipeline when
        // it actually ends. Muse's real `stopSession` throws when
        // termination is unconfirmed and explicitly "retain[s] both the
        // session and the original child handle" rather than settling the
        // turn — same shape. Emitting anyway would be a FALSE "needs
        // attention" for a turn that never stopped, and if it then completes
        // normally, the notification dedupe-update path silently rewrites
        // that row without ever sending a correcting push — the exact shape
        // `resolveTurnCompletionOutcome`'s own comment names as the reason
        // to defer rather than guess ("a subsequent success can never
        // recall" an already-delivered alarm).
        //
        // NOT true of every adapter in general: claude's `stopSession`
        // deletes the session and publishes `session.exited` FIRST, then
        // best-effort cleans up skills overlays (swallowing that cleanup's
        // own failures) — teardown completes before any later throw could
        // occur, so "nothing was stopped" would be the wrong claim for it.
        // Left as-is rather than special-cased: a turn stopped through that
        // path never had a turn-scoped terminal to alarm about in the first
        // place (only `session.exited` with no `turnId`), which is the
        // pre-existing scope boundary `resolveTurnCompletionOutcome`'s own
        // doc already declares this listener does not cover — so rescinding
        // without emitting is still correct, just for a different reason
        // (there was never anything to correct) than the codex/muse case
        // (there is, but it must wait for a real terminal).
        this.internalStops.rescind(armedInternalStopTurnId);
        armedInternalStopTurnId = undefined;
        throw error;
      }
    };
    const cancel =
      input.resourceAdmissionIntent === 'interactive_user'
        ? this.registerEngineStartCancel(
            input.threadId,
            input.signal,
            undefined,
            {
              turnId: input.sourceTurnId,
              clientTurnId: input.sourceClientTurnId,
            },
          )
        : undefined;
    if (cancel) input = { ...input, signal: cancel.signal };
    try {
      throwIfAborted(input.signal);
      const tenantExecutionContext =
        this.sessionAuthz.tenantContextFor(input.threadId) ??
        existing.tenantExecutionContext;
      // A credential-profile retry is a fresh provider process, not a
      // continuation of its old SDK instance. Reconstruct the same server-owned
      // session-start identity that normal recovery uses, then route it through
      // the canonical resolver before the adapter starts. In particular, the
      // persisted delegation is an input to Claude's staged PreToolUse policy;
      // omitting it here would let a credential retry bypass that policy.
      const persistedMetadata = this.readLatestSessionStartMetadata(
        input.threadId,
      );
      // The same rule as restart recovery; a retry that names a credential
      // profile switches to it.
      const recordedBindingKey = recordedResumeBindingForStart(
        adapter,
        existing.resumeCursor,
        Boolean(input.credentialProfileRef),
        () => this.readRecordedNativeResumeBindingKey(input.threadId),
      );
      let startInput: ProviderSessionStartInput = {
        threadId: input.threadId,
        provider: adapter.provider,
        cwd: existing.cwd,
        modelId: input.modelId ?? existing.model,
        resumeCursor: existing.resumeCursor,
        ...(recordedBindingKey
          ? { nativeResumeBindingKey: recordedBindingKey }
          : {}),
        persistSession: existing.persistSession,
        ...(persistedMetadata
          ? { metadata: persistedMetadata }
          : this.sessionConnectionIds.has(input.threadId)
            ? {
                metadata: {
                  connectionId: this.sessionConnectionIds.get(input.threadId),
                },
              }
            : {}),
        ...(tenantExecutionContext ? { tenantExecutionContext } : {}),
        ...(input.credentialProfileRef
          ? { credentialProfileRef: input.credentialProfileRef }
          : {}),
        signal: input.signal,
      };
      // Do not degrade to an unresolved adapter start here. Unlike cold session
      // recovery, this path immediately replays a turn; a resolver failure must
      // keep the replay fail-closed so no engine runs it without its authored
      // policy context (for Claude, that context is PreToolUse).
      // #2436 HIGH-2: the restart spawns in the conversation's posture (the
      // replay's own is the source turn's), so a recorded full access gets
      // Claude's spawn-only grant and a recorded tightening is not undone.
      startInput = await raceWithSignal(
        this.withApprovalPostureForStart(adapter.provider, {
          ...startInput,
          ...(input.modelOptions ? { modelOptions: input.modelOptions } : {}),
        }),
        input.signal,
      );
      startInput = await raceWithSignal(
        this.resolveSessionAgentForStart(startInput),
        input.signal,
      );
      assertInheritedDelegationToolPolicy(startInput.metadata?.delegation);
      throwIfAborted(startInput.signal);
      // Keep governance refusal outside the possible-provider-effect boundary.
      if (adapter.preflightStart)
        await raceWithSignal(adapter.preflightStart(startInput), input.signal);
      throwIfAborted(startInput.signal);
      const admissionLease = await this.admitObservedEngineStart(
        input.threadId,
        input.resourceAdmissionIntent ?? 'recovery',
        input.signal,
      );
      let session: ProviderSession;
      try {
        session = await withEngineStartPreparation<ProviderSession>(
          input.signal,
          async (invokeProvider) => {
            const hasSession = await adapter.hasSession(input.threadId);
            throwIfAborted(input.signal);
            this.assertConversationWorktreeForTurn(input.threadId);
            await this.authorizedConversationWorkspace(input.threadId);
            assertDispatchCwdUnmoved(startInput, startInput.cwd);
            return invokeProvider(async () => {
              if (hasSession) {
                await stopExistingSession();
                throwIfAborted(input.signal);
                await raceWithSignal(
                  this.authorizedConversationWorkspace(input.threadId),
                  input.signal,
                );
                assertDispatchCwdUnmoved(startInput, startInput.cwd);
              }
              throwIfAborted(input.signal);
              return withTenantExecutionContext(tenantExecutionContext, () =>
                this.runEngineSessionStart(chatRun, () => {
                  this.assertForkContextAtProviderStart(startInput, {
                    userId: this.sessionAuthz.sessionOwnerUserId(
                      startInput.threadId,
                    ),
                    tenantExecutionContext,
                  });
                  sessionTouched = true;
                  return adapter.startSession(startInput);
                }),
              );
            });
          },
        );
      } finally {
        admissionLease?.release();
      }
      this.trackSession(session, adapter);
      this.options.eventStore?.upsertSession(session);
      return { adapter, armedInternalStopTurnId };
    } catch (error) {
      this.internalStops.reportRedispatchFailed(
        input.threadId,
        armedInternalStopTurnId,
        adapter.provider,
      );
      if (!sessionTouched && error instanceof Error)
        throw markSessionUntouched(error);
      throw error;
    } finally {
      cancel?.release();
    }
  }

  /**
   * Resolve the canonical session agent and enforce the authored-spec start
   * gate in one place for both ordinary starts and credential restarts.
   * archive#3027 made the gate symmetric across every delivery-capable
   * engine — claude, codex, muse, and every ACP-dispatched engine alike —
   * with no resume grandfathering: a cold resume of an existing thread is
   * gated exactly like a fresh start (boot recovery and live-session
   * reattach never enter this path and stay best-effort). Starts without a
   * server-owned agent slug remain genuinely agent-less.
   */
  /**
   * The resolved Agent definition a start of this input would launch with,
   * from the same resolver every start uses, read again now. The runtime
   * compares it with a running external Session's launch to tell whether
   * that Session's configuration was replaced.
   */
  async resolveLaunchAgent(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSessionStartInput['agent']> {
    const resolver = this.options.resolveSessionAgent;
    if (!resolver) return input.agent;
    // The resolver reads the Agent from the metadata slug. A start that named
    // its agent only through `input.agent` would otherwise resolve to no
    // definition and bind as unbound, refused as replaced on every restart.
    const slug = input.agent?.slug;
    const metadata =
      slug && typeof input.metadata?.agentSlug !== 'string'
        ? { ...input.metadata, agentSlug: slug }
        : input.metadata;
    return (await resolver({ ...input, metadata, agent: undefined })).agent;
  }

  /**
   * What a turn on this Session must do when what its engine was launched
   * with was replaced:
   * - `restart`: at rest with a resume cursor; park it and restart in place.
   * - `successor`: at rest but cannot resume; a successor takes the turn and
   *   this engine is retired.
   * - `busy`: still running work started under the old configuration (an
   *   active turn, child or engine work, an open request). Its tools are
   *   refused, so that work ends; the turn is refused until it does, so the
   *   conversation never has two engines and keeps its native context.
   */
  private async policyReplacement(
    threadId: string,
  ): Promise<'none' | 'restart' | 'successor' | 'busy'> {
    if ((await this.options.preToolPolicyReplaced?.(threadId)) !== true)
      return 'none';
    // No live engine (parked, exited, never attached here), or a binding that
    // takes no more turns: whatever starts next binds the current
    // configuration. Neither is restarted in place: a failed Session continues
    // in a successor once its process is gone, and an engine whose exit was
    // observed is refused by its adapter until its Session ends. `error` ends
    // the binding only for an adapter that declares it refuses turns after a
    // failure; other engines stay alive after a failed turn and keep taking
    // turns under the old configuration, so they are restarted in place.
    const adapter = this.sessionAdapters.get(threadId);
    const status = this.sessionReadModel.get(threadId)?.status;
    if (
      !adapter ||
      status === 'closed' ||
      status === 'dead' ||
      (status === 'error' && adapter.refusesTurnsAfterFailure === true) ||
      adapter.engineEnded?.(threadId) === true
    )
      return 'none';
    // Its engine is being parked (a restart in place, or the idle sweep):
    // that park holds the lifecycle lock this turn's start queues behind.
    // It is not work running under the old configuration, so it is not
    // `busy`. If the park fails, the turn start re-checks under the lock and
    // never dispatches into the old engine.
    if (this.parkingThreads.has(threadId)) return 'none';
    const now = Date.now();
    if (!this.isParkableIdleSession(threadId, now, 0, true, true))
      return 'busy';
    return this.isParkableIdleSession(threadId, now, 0, false, true)
      ? 'restart'
      : 'successor';
  }

  /**
   * Stops the engine of a Session a policy successor replaced, the way an
   * idle engine is parked: its exit is absorbed, so the conversation records
   * no failure. Only a Session whose launch was replaced is stopped. A
   * Session still running work (a turn, engine work, an open request) is
   * not: parking refuses it and this returns without stopping anything, so
   * that engine stays resident, its tools refused, until the idle sweep parks
   * it (never, with idle parking turned off).
   */
  private async retirePolicyReplacedEngine(threadId: string): Promise<void> {
    const adapter = this.sessionAdapters.get(threadId);
    if (!adapter) return;
    if ((await this.options.preToolPolicyReplaced?.(threadId)) !== true) return;
    try {
      await this.parkIdleSession(threadId, adapter, Date.now(), 0, undefined, {
        resumable: false,
      });
    } catch (error) {
      if (!(error instanceof SessionLifecycleClaimRefusedError)) throw error;
    }
  }

  private async resolveSessionAgentForStart(
    input: ProviderSessionStartInput,
    admission?: ForegroundInvocationAdmission,
  ): Promise<ProviderSessionStartInput> {
    const agentSlug = input.metadata?.agentSlug;
    if (
      admission &&
      (agentSlug !== admission.agentId ||
        (input.provider === 'station-agent') !==
          !admission.agentSpec.execution?.agentConnectionId ||
        (input.provider === 'station-agent'
          ? Boolean(admission.agentSpec.execution?.agentConnectionId)
          : !sessionDeliveryChannels(input.provider) ||
            !this.options.resolveSessionAgent))
    )
      throw new ForegroundInvocationUnavailableError();
    const captured = admission
      ? { agentId: admission.agentId, spec: admission.agentSpec }
      : undefined;
    const withCredentialProfile = await this.applyAgentCredentialProfileRef(
      captured ? { ...input, agent: undefined } : input,
      captured?.spec,
    );
    const resolved = this.options.resolveSessionAgent
      ? await this.options.resolveSessionAgent(
          this.withRecordedStationSessionTools(withCredentialProfile),
          captured,
        )
      : withCredentialProfile;
    const derivedServer = resolved.agent?.toolServers?.find(
      (server) => server.coordinatorDerived,
    );
    const conversationId =
      typeof input.metadata?.conversationId === 'string'
        ? input.metadata.conversationId
        : (this.options.eventStore?.conversationForSession(input.threadId)
            ?.conversationId ?? input.threadId);
    const generation =
      derivedServer?.coordinatorGeneration ??
      (this.options.coordinatorEnabled?.() === true &&
      this.options.eventStore?.isCoordinatorConversation(conversationId)
        ? this.options.coordinatorGenerationForSession?.(input.threadId)
        : undefined);
    if (generation !== undefined)
      this.coordinatorToolGenerations.set(input.threadId, generation);
    else this.coordinatorToolGenerations.delete(input.threadId);
    const unavailableReason = sessionAgentStartUnavailableReason({
      agentSlug,
      // Providers with no session-delivery concept — Station's own engine
      // and the managed model runtimes, for which `sessionDeliveryChannels`
      // returns undefined (derived from the capability matrix, never a
      // provider name list) — load authored specs themselves, and the
      // session resolver deliberately no-ops for them. An unattached
      // definition there is not a missing spec, so they are not gated here.
      hasResolvedAgent:
        Boolean(resolved.agent) ||
        sessionDeliveryChannels(input.provider) === undefined,
    });
    if (unavailableReason) throw new Error(unavailableReason);
    await this.turnProgress.setWindow(
      input.threadId,
      agentSlug,
      captured ? { execution: captured.spec.execution } : undefined,
    );
    if (captured) {
      return {
        ...resolved,
        metadata: {
          ...resolved.metadata,
          ...(admission?.source
            ? {
                [WORKSPACE_PANE_HOST_ACTION_METADATA_KEY]: {
                  ...admission.source,
                },
              }
            : {}),
          [SESSION_AGENT_DISPLAY_NAME_METADATA_KEY]: captured.spec.name.slice(
            0,
            SESSION_AGENT_DISPLAY_NAME_MAX_LENGTH,
          ),
          ...(captured.spec.icon &&
          isSupportedAgentIconToken(captured.spec.icon)
            ? { [SESSION_AGENT_ICON_METADATA_KEY]: captured.spec.icon }
            : {}),
        },
      };
    }
    return await this.withSessionAgentPresentation(resolved);
  }

  private async withSessionAgentPresentation(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSessionStartInput> {
    const metadata = input.metadata ?? {};
    const hasSnapshot =
      Object.hasOwn(metadata, SESSION_AGENT_DISPLAY_NAME_METADATA_KEY) ||
      Object.hasOwn(metadata, SESSION_AGENT_ICON_METADATA_KEY);
    // Recovery must preserve the old immutable snapshot. A legacy resumed
    // session with no snapshot stays unresolved rather than borrowing the
    // Agent's current mutable presentation.
    if (hasSnapshot || input.resumeCursor !== undefined) return input;
    const agentSlug = metadata.agentSlug;
    if (
      typeof agentSlug !== 'string' ||
      !agentSlug ||
      !this.options.loadAgentPresentation
    ) {
      return input;
    }
    try {
      const presentation = await this.options.loadAgentPresentation(agentSlug);
      if (!presentation) return input;
      const name = presentation.name.trim();
      const icon = presentation.icon?.trim();
      return {
        ...input,
        metadata: {
          ...metadata,
          ...(name
            ? {
                [SESSION_AGENT_DISPLAY_NAME_METADATA_KEY]: name.slice(
                  0,
                  SESSION_AGENT_DISPLAY_NAME_MAX_LENGTH,
                ),
              }
            : {}),
          ...(icon && isSupportedAgentIconToken(icon)
            ? {
                [SESSION_AGENT_ICON_METADATA_KEY]: icon,
              }
            : {}),
        },
      };
    } catch (error) {
      this.options.logger.warn(
        'Session Agent presentation snapshot could not be loaded; continuing without mutable identity fallback',
        {
          threadId: input.threadId,
          agentSlug,
          error: errorMessage(error),
        },
      );
      return input;
    }
  }

  /**
   * archive#3530: apply the session agent's own `execution.credentialProfileRef`
   * so an agent can name WHICH account of its engine it runs on.
   *
   * Both ordinary starts and credential restarts route through
   * `resolveSessionAgentForStart`, so placing it here covers both without a
   * second call site.
   *
   * An explicit per-call ref always wins and is never overwritten — credential
   * recovery supplies one deliberately (`restartCredentialProfileProviderSession`),
   * and a retry that silently ignored the candidate it was told to try would
   * defeat the whole recovery mechanism. This only ever FILLS an absent value.
   *
   * Everything else degrades to today's behavior byte-identically: no agent
   * slug, no resolver seam, an agent with no pin, or a load failure all leave
   * the input untouched, and `getAppHomeEnv` then resolves the connection's
   * own active profile exactly as before. A load failure is deliberately NOT
   * fatal here — it means "this agent expressed no preference", not "this
   * agent demanded an account we could not honor". The fail-closed half lives
   * where a profile is actually applied: `getAppHomeEnv` throws when a
   * SELECTED profile cannot be prepared, so a pin that resolves but cannot be
   * materialized still fails the start rather than running on another account.
   */
  private async applyAgentCredentialProfileRef(
    input: ProviderSessionStartInput,
    captured?: AgentSpec,
  ): Promise<ProviderSessionStartInput> {
    if (captured) {
      const ref = captured.execution?.credentialProfileRef;
      if (
        input.credentialProfileRef !== undefined &&
        input.credentialProfileRef !== ref
      ) {
        throw new ForegroundInvocationUnavailableError();
      }
      return ref ? { ...input, credentialProfileRef: ref } : input;
    }
    if (input.credentialProfileRef) return input;
    const agentSlug =
      input.metadata?.executionAgentId ?? input.metadata?.agentSlug;
    if (typeof agentSlug !== 'string' || !agentSlug) return input;
    if (!this.options.loadAgentExecutionConfig) return input;
    try {
      const execution = await this.options.loadAgentExecutionConfig(agentSlug);
      const ref = execution?.credentialProfileRef;
      if (typeof ref !== 'string' || !ref.trim()) return input;
      return { ...input, credentialProfileRef: ref };
    } catch (error) {
      // Independent review (Codex), HIGH: continuing here silently ran a
      // PINNED agent on whatever account the connection happens to select.
      // The load failing does not mean the agent expressed no preference — it
      // means we do not know whether it did, and those are different facts.
      // The contract on `AgentExecutionConfig.credentialProfileRef` promises
      // fail-closed account attribution, and a turn billed to and attributed
      // to the wrong account is exactly what it promises cannot happen.
      //
      // This deliberately fails a start that would previously have succeeded.
      // That is the correct direction for a credential decision: an erroring
      // agent store is rare and loud, while a turn on the wrong account is
      // silent and unrecoverable.
      (this.options.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(
        `Credential profile: could not read the agent's execution config, so the account it runs on is unknown: ${errorMessage(error)}`,
      );
      throw new Error(
        "The agent's execution configuration could not be read, so Station cannot tell which account this session should use.",
      );
    }
  }

  private stopEventConsumption(): void {
    this.eventConsumptionStopped = true;
    if (this.idleSweepTimer) clearInterval(this.idleSweepTimer);
    this.idleSweepTimer = undefined;
    this.finishedSessionParking.dispose();
    this.adapterRegistryUnsubscribe?.();
    this.adapterRegistryUnsubscribe = undefined;
    this.storeClosingUnsubscribe?.();
    this.storeClosingUnsubscribe = undefined;
    for (const adapter of this.adapterEventControllers.keys())
      this.stopAdapterEventConsumer(adapter);
    for (const pending of this.startedSessionCommits.values()) {
      pending.failure = new SessionStartIndeterminateError(
        undefined,
        'Session event consumer is unavailable.',
      );
      pending.resolve();
    }
  }

  private consumeCurrentAdapterEvents(): void {
    if (this.eventConsumptionStopped || this.options.eventStore?.isClosed) {
      this.stopEventConsumption();
      return;
    }
    const currentAdapters = new Map(
      this.options.adapterRegistry
        .list()
        .map((adapter) => [adapter.provider, adapter]),
    );
    for (const [provider, adapter] of this.activeEventAdapters) {
      if (currentAdapters.get(provider) !== adapter) {
        const retiredSessions = this.captureAdapterSessions(adapter);
        this.activeEventAdapters.delete(provider);
        this.stopAdapterEventConsumer(adapter);
        this.adapterRetirement.retire(adapter, retiredSessions);
      }
    }
    for (const adapter of currentAdapters.values()) {
      this.activeEventAdapters.set(adapter.provider, adapter);
      if (
        this.adapterEventControllers.has(adapter) ||
        this.consumedAdapterEventStreams.has(adapter)
      ) {
        continue;
      }
      this.eventConsumerFailures.delete(adapter);
      const controller = new AbortController();
      this.consumedAdapterEventStreams.add(adapter);
      this.adapterEventControllers.set(adapter, controller);
      void this.consumeAdapterEvents(adapter, controller);
    }
  }

  /**
   * Public surface with external callers (runtime routes, and five plugin
   * files that thread it as a bare `() => Promise<void>` — a rename here is
   * invisible to a grep of this file). Retained as a forwarder; the engine
   * moved to AdapterRetirement in slice 12.
   */
  async settleProviderAdapterRetirements(): Promise<void> {
    return this.adapterRetirement.settleRetirements();
  }

  /**
   * Resolves once THIS runtime's `initialize()` has settled session
   * attachment — the same moment, and for the same reason, that
   * `session.attachment.settled` is published: `sessionAdapters` now means
   * "the threads this process holds" rather than "the threads recovery has
   * reached so far".
   *
   * Prefer it over a wait keyed on that receipt's `kind` whenever a caller
   * means ITS OWN runtime. The receipt carries no publisher, so such a wait
   * resolves on whichever runtime settles first; with more than one runtime
   * in a process — every suite that builds a service per test — a receipt
   * published late by an abandoned earlier wait satisfies the next one,
   * which then reads through an attachment window that has not closed
   * (station#1707).
   *
   * Resolves only from the `finally` in `initialize()`, and never rejects:
   * attachment settles there even when recovery threw. So it stays pending
   * forever if `initialize()` is never called, and equally if `initialize()`
   * throws in its synchronous prologue before that chain is armed — the
   * receipt this replaces was unpublished in exactly the same two cases, so
   * neither is new. A caller that needs a deadline owns one; the test
   * runner's own timeout is the deadline for every current caller.
   *
   * No production caller today — the runtime's own ordering is expressed by
   * the `finally` chain itself. It exists so a test can bind to the runtime
   * it constructed instead of to a process-wide milestone.
   */
  whenSessionAttachmentSettled(): Promise<void> {
    return this.sessionAttachmentSettledSignal.promise;
  }

  /**
   * #4512: the turns this runtime's boot recovery settled as interrupted
   * (banner written, boundary resolved), once that recovery has finished.
   * Never settles if `initialize()` is never called.
   */
  whenInterruptedTurnsRecovered(): Promise<
    readonly RecoveredInterruptedTurn[]
  > {
    return this.interruptedTurnsSettled.promise;
  }

  /**
   * Resolves once THIS runtime's boot recovery pass has finished — the
   * milestone `session.recovery.completed` reports, bound to the runtime
   * that reached it. Recovery runs once, from `initialize()`, so a second
   * `initialize()` (which returns early) leaves an already-resolved promise
   * rather than arming a new one.
   *
   * Same reasoning as {@link whenSessionAttachmentSettled}, and the same two
   * pending-forever cases: `initialize()` never called, or the recovery
   * chain rejected before the pass returned. Both leave the receipt
   * unpublished too.
   */
  whenSessionRecoveryCompleted(): Promise<void> {
    return this.sessionRecoveryCompletedSignal.promise;
  }

  stopCascadeDelivery(): void {
    this.cascadeDeliveryStopped = true;
    this.cascadeDeliveryAbort.abort();
  }

  async shutdown(): Promise<void> {
    // Revoke reattachment now; existing consumers still observe the room-parking exits below.
    this.eventConsumptionStopped = true;
    // Room parking and the adapter stops below run one after the other.
    // A replaced adapter can still own a Session.
    for (const adapter of new Set([
      ...this.options.adapterRegistry.list(),
      ...this.sessionAdapters.values(),
      ...this.adapterRetirement.retiringAdapters(),
    ]))
      adapter.beginShutdown?.();
    this.revokeServerLogReads();
    this.adapterRegistryUnsubscribe?.();
    this.adapterRegistryUnsubscribe = undefined;
    this.stopCascadeDelivery();
    this.stopSessionDeletionNotifications?.();
    // #3562: boot recovery retries on a backoff; none of it may publish once
    // the publish path below starts coming down. Its rows stay for next boot.
    this.interruptedTurns.stop();
    // A capture still reading files must not publish into a closing store.
    // Synchronous on purpose: an await here would reorder the rest of this
    // shutdown's synchronous prefix.
    this.hostImages.close();
    if (this.idleSweepTimer) clearInterval(this.idleSweepTimer);
    this.idleSweepTimer = undefined;
    this.finishedSessionParking.dispose();
    this.taskLeadWishes?.close();
    this.transcriptSearchStopped = true;
    this.sessionAuthz.stopTranscriptReads();
    const transcriptRetirement = this.isolatedTranscriptSearch?.close();
    // Revoke private native-output scopes before any provider cleanup. A
    // stop/retirement rejection must not leave a callback capable of
    // admitting output while this service is already shutting down.
    this.nativeOutputGrants.dispose();
    this.stationControlPullRequests?.dispose();
    this.nativeTurnGenerations.clear();
    // Both reads happen at THIS synchronous tick with no await between
    // them: inserting one changes which adapters the second arm
    // double-stops. Pinned by a source invariant.
    const retiringAdapters = this.adapterRetirement.retiringAdapters();
    const retirementResults = Promise.allSettled(
      this.adapterRetirement.shutdownRetirementTasks(),
    );
    const cascadeReconciliation = this.cascadeStopReconciliation;
    const cascadeResults = cascadeReconciliation
      ? await Promise.allSettled([
          this.adapterRetirement.runCleanupWithinDeadline(
            () => cascadeReconciliation,
            'Cascade stop delivery shutdown',
          ),
        ])
      : [];
    // Preserve only resumable idle room Sessions, under their lifecycle lock.
    // An unavailable binding is a parking failure; all other teardown still runs.
    const roomParkingResults = await Promise.allSettled(
      [...this.sessionAdapters].map(([threadId, adapter]) =>
        this.adapterRetirement.runCleanupWithinDeadline(async () => {
          if (
            this.options.eventStore?.readProjectTaskRoomExecutionBinding(
              threadId,
            ) &&
            this.isParkableIdleSession(threadId, Date.now(), 0)
          )
            await this.parkIdleSession(threadId, adapter, Date.now(), 0);
        }, `${adapter.provider} room session parking`),
      ),
    );
    // A delta still buffered is text the model produced and nobody saw.
    // Flush before anything else here can tear the publish path down —
    // guarded, because this runs first and a failed final publish must not
    // cost the watchdog timers and the recovery coordinator their disposal.
    try {
      this.deltaCoalescer.flushAll();
    } catch (error) {
      this.options.logger.warn('Final content delta flush failed at shutdown', {
        error: errorMessage(error),
      });
    }
    // archive#2959: never leave a watchdog timer outliving this service.
    this.turnProgress.dispose();
    this.conversationActivity?.dispose();
    // A recovery under way ends before its engine is stopped. One that hangs
    // in an engine only ends by that stop, so it is joined beside it.
    const recovery = this.recoveryCoordinator?.dispose();
    if (recovery) await awaitSettlementWithin(recovery, RECOVERY_HEAD_START_MS);
    const currentAdapters = this.options.adapterRegistry.list();
    const currentSessions = new Map(
      currentAdapters.map((adapter) => [
        adapter,
        this.captureAdapterSessions(adapter),
      ]),
    );
    this.stopEventConsumption();
    const cleanupResults = await Promise.allSettled([
      ...(recovery ? [recovery] : []),
      ...(transcriptRetirement
        ? [
            transcriptRetirement.then(() => {
              if (this.isolatedTranscriptSearch?.inspect().phase !== 'closed')
                throw new Error(
                  'Transcript reader retirement is still pending',
                );
            }),
          ]
        : []),
      ...currentAdapters
        .filter((adapter) => !retiringAdapters.has(adapter))
        .map((adapter) =>
          this.adapterRetirement.runCleanupWithinDeadline(async () => {
            await adapter.stopAll();
            this.finalizeStoppedAdapterSessions(
              adapter,
              currentSessions.get(adapter) ?? new Map(),
              ORCHESTRATION_SHUTDOWN_EXIT_REASON,
            );
          }, `${adapter.provider} adapter shutdown`),
        ),
    ]);
    this.activeEventAdapters.clear();
    this.adoption.unregisterOwner();
    const failures = [
      ...(await retirementResults),
      ...cascadeResults,
      ...roomParkingResults,
      ...cleanupResults,
    ].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    try {
      this.deltaCoalescer.dispose();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Provider adapter shutdown failed.');
    }
  }

  /**
   * archive#980 Wave 0 (AC3 defensive guard): `station-agent` is the private
   * orchestration adapter that relays managed-agent chat through
   * `/api/agents/:slug/chat` (`withPrivateOrchestrationAdapter`,
   * `orchestration-adapter-registry.ts`) — it is dispatchable (`get`) but
   * must never surface as a selectable engine/connection. That wrapper's
   * `list()` unconditionally appends the private adapter, so this is the one
   * place to filter it back out before any inventory-shaped read (this
   * method backs `GET /api/orchestration/providers`, the closest thing to a
   * generic "provider inventory" surface). Today's New Chat/engine pickers
   * are built from agents + engine connections, not this endpoint (audited
   * archive#980), so this is currently a no-op in practice — kept anyway as
   * the guard against a future caller reading this list for inventory.
   */
  async listProviders(
    authority: SessionReadScope,
  ): Promise<OrchestrationProviderSummary[]> {
    this.initialize();
    const providers = await Promise.all(
      this.options.adapterRegistry
        .list()
        .filter((adapter) => adapter.provider !== 'station-agent')
        // An adapter behind an off Feature Preview is not inventory.
        .filter((adapter) => adapter.listedInProviderInventory?.() !== false)
        .map(async (adapter) => {
          const [sessions, prerequisites] = await Promise.all([
            adapter.listSessions(),
            this.readPrerequisites(adapter),
          ]);
          for (const session of sessions) this.trackSession(session, adapter);
          return {
            provider: adapter.provider,
            prerequisites,
            activeSessions: sessions.filter((session) =>
              this.sessionAuthz.canReadSession(session.threadId, authority),
            ).length,
          };
        }),
    );

    return providers.sort((a, b) => a.provider.localeCompare(b.provider));
  }

  async getProviderCommands(provider: EngineId): Promise<
    Array<{
      name: string;
      description: string;
      argumentHint?: string;
      passthrough: boolean;
      connectionIds?: string[];
    }>
  > {
    const adapter = this.options.adapterRegistry.get(provider);
    if (!adapter) return [];
    return (await adapter.getCommands?.()) ?? [];
  }

  /**
   * Narrow capability query for the independent-review composition root.
   * The caller cannot select or mint a sandbox policy through this Interface;
   * it can only refuse an Adapter that lacks the reviewed native guarantee.
   */
  supportsReadOnlyReview(provider: EngineId): boolean {
    return (
      this.options.adapterRegistry.get(provider)?.metadata.reviewIsolation ===
      'read-only'
    );
  }

  async getProviderModels(
    provider: EngineId,
    options?: { signal?: AbortSignal },
  ): Promise<
    Array<{
      id: string;
      name: string;
      originalId: string;
      resolvedModel?: string;
    }>
  > {
    const adapter = this.options.adapterRegistry.get(provider);
    if (!adapter) return [];
    // The picker is the live catalog. A hand-curated knownModels list is
    // launch-alias matching only — substituting it here hid later models
    // whenever discovery was empty.
    return listLaunchableAdapterModels(adapter, options);
  }

  async listSessions(authority: SessionReadScope): Promise<ProviderSession[]> {
    this.initialize();
    const sessionsByAdapter = await Promise.all(
      this.options.adapterRegistry.list().map(async (adapter) => ({
        adapter,
        sessions: await adapter.listSessions(),
      })),
    );
    const sessions: ProviderSession[] = [];
    for (const entry of sessionsByAdapter) {
      for (const listed of entry.sessions) {
        this.trackSession(listed, entry.adapter);
        // #4112: a quarantined thread is not re-tracked from its adapter, so
        // Station's own record (an orphaned failed start reads `error`)
        // answers for it rather than the engine's stale `ready`.
        const session =
          (this.quarantinedThreads.has(listed.threadId)
            ? this.sessionReadModel.get(listed.threadId)
            : undefined) ?? listed;
        if (
          !this.isEphemeralSession(session.threadId) &&
          this.sessionAuthz.canReadSession(session.threadId, authority)
        ) {
          // Tenant authority is server execution state, never a provider
          // session API field. Keep it available to the private read model
          // through `trackSession`, but do not return it to callers.
          const {
            tenantExecutionContext: _tenantExecutionContext,
            ...publicSession
          } = session;
          sessions.push(publicSession);
        }
      }
    }

    return sessions.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async runWorkspaceRestore<T>(
    workspaceKey: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.sessionExecutionCoordinator.runWorkspaceExclusive(
      workspaceKey,
      async () => {
        if (!this.options.eventStore)
          throw new Error('workspace_coordination_unavailable');
        const possible = this.options.eventStore
          .readSessions()
          .filter((session) =>
            this.sessionExecutionCoordinator.hasActiveTurn(session.threadId),
          );
        const sessionIds: string[] = [];
        for (const session of possible) {
          if (!session.cwd)
            throw new Error('workspace_coordination_unavailable');
          const identity = await resolveWorkspaceIdentity(
            session.cwd,
            session.controlMode === 'read-only-attached' ? 'remote' : 'local',
          );
          if (
            identity.kind === 'unknown' &&
            this.sessionExecutionCoordinator.hasActiveTurn(session.threadId)
          )
            throw new WorkspaceExecutionUnknownError();
          if (identity.kind !== 'remote' && identity.key === workspaceKey)
            sessionIds.push(session.threadId);
        }
        if (
          sessionIds.some((threadId) =>
            this.sessionExecutionCoordinator.hasActiveTurn(threadId),
          )
        )
          throw new Error('workspace_has_active_turn');
        return operation();
      },
    );
  }

  /**
   * Persist the delegating Station's own dispatch receipt for work owned by a
   * paired peer. This is a compact Activity record, not a copy of the peer's
   * runtime event stream: dispatch proves only `queued`; a later point read
   * must supply lifecycle evidence before this record can advance.
   */
  recordPeerDelegationActivityDispatch(
    input: PeerDelegationActivityDispatch,
  ): string {
    this.initialize();
    const threadId = peerDelegationActivityThreadId(
      input.environment.id,
      input.taskId,
    );
    if (
      this.sessionReadModel.has(threadId) ||
      this.options.eventStore?.readSessionByThread(threadId)
    ) {
      return threadId;
    }
    const createdAt = new Date().toISOString();
    const title = Array.from(input.prompt.replace(/\s+/g, ' ').trim())
      .slice(0, 120)
      .join('');
    this.projectAndPublishEvent({
      eventId: `peer-delegation-dispatched:${threadId}`,
      provider: 'station-agent',
      threadId,
      createdAt,
      method: 'session.started',
      sessionId: threadId,
      initialState: 'created',
      sessionState: 'queued',
      transitionReason: 'session_started',
      transitionSource: 'runtime',
      metadata: {
        taskId: input.taskId,
        conversationId: input.conversationId,
        environmentId: input.environment.id,
        environmentName: input.environment.name,
        environmentKind: input.environment.kind,
        targetKind: input.target.kind,
        targetId: input.target.id,
        assignedAgentSlug: input.target.id,
        delegationTitle: title,
        userId: input.userId,
        ...(input.projectSlug ? { projectSlug: input.projectSlug } : {}),
        ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
        ...(input.parentConversationId
          ? { parentConversationId: input.parentConversationId }
          : {}),
        ...(input.parentConversationId && input.delegationProvenance
          ? {
              [DELEGATION_PROVENANCE_METADATA_KEY]: input.delegationProvenance,
            }
          : {}),
      },
    });
    return threadId;
  }

  /**
   * Record the open request the PAIRED Station reported on its delegated-task
   * status read (`pendingRequest`), or its absence (`null`). Appends one
   * `session.configured` observation only when it differs from the last one,
   * so a steady poll writes nothing. The request id names the paired
   * Station's request; nothing here makes it answerable locally.
   */
  recordPeerDelegationPendingRequest(input: {
    taskId: string;
    environmentId: string;
    pendingRequest: PeerReportedPendingRequest | null;
    /**
     * Set when the paired Station has just answered `respond` for this
     * request id: clear the observation only if it still names that request,
     * so a newer request observed meanwhile is never erased.
     */
    resolvedRequestId?: string;
  }): boolean {
    this.initialize();
    const threadId = peerDelegationActivityThreadId(
      input.environmentId,
      input.taskId,
    );
    const persisted = this.options.eventStore?.readSessionByThread(threadId);
    const session = this.sessionReadModel.get(threadId) ?? persisted;
    if (!session) return false;
    const events =
      this.options.eventStore
        ?.listSessionProjectionEvents(threadId)
        .map((event) => event.payload) ?? [];
    const current = extractPeerPendingRequestObservation(events);
    if (
      input.resolvedRequestId !== undefined &&
      current?.id !== input.resolvedRequestId
    )
      return false;
    const rawId = input.pendingRequest?.id.trim();
    // An id past the bound is refused, never truncated: a cut id would name
    // a different (or no) request on the paired Station. Nothing usable is
    // stored, so the inbox shows the note instead of a decision.
    const idRefused =
      rawId !== undefined &&
      Array.from(rawId).length > PEER_PENDING_REQUEST_ID_MAX_CHARS;
    if (idRefused)
      this.options.logger.warn(
        'Refused a paired Station request id over the stored bound',
        { threadId, length: rawId.length },
      );
    const id = idRefused ? undefined : rawId;
    const reported = input.pendingRequest;
    const allowedDecisions = readAllowedApprovalDecisions(
      reported?.allowedDecisions,
    );
    const title = reported?.title?.trim();
    const body = reported?.body?.trim();
    // The binding pair is stored only whole and within bounds; a cut id
    // would name another request, so an over-long one leaves no binding
    // (the inbox then keeps the note rather than offering an answer).
    const binding =
      reported?.eventId &&
      reported.threadId &&
      Array.from(reported.eventId).length <= ATTENTION_REQUEST_ID_MAX_CHARS &&
      Array.from(reported.threadId).length <= ATTENTION_REQUEST_ID_MAX_CHARS
        ? { eventId: reported.eventId, threadId: reported.threadId }
        : undefined;
    const observationId = `peer-pending-request:${threadId}:${crypto.randomUUID()}`;
    const next = id
      ? {
          id,
          ...observePeerRequestInstance(
            input.environmentId,
            input.taskId,
            id,
            observationId,
            binding?.eventId,
            current,
          ),
          ...(isPeerRequestType(reported?.type) ? { type: reported.type } : {}),
          ...(title ? { title: boundedPeerRequestTitle(title) } : {}),
          ...(binding ?? {}),
          ...(body
            ? {
                body: boundedPeerText(
                  body,
                  PEER_PENDING_REQUEST_BODY_MAX_CHARS,
                ),
              }
            : {}),
          ...(typeof reported?.callerCanRespond === 'boolean'
            ? { callerCanRespond: reported.callerCanRespond }
            : {}),
          ...(allowedDecisions ? { allowedDecisions } : {}),
          ...(reported?.approvalOnceUnavailable === true
            ? { approvalOnceUnavailable: true as const }
            : {}),
          observedAt: new Date().toISOString(),
        }
      : null;
    if (
      next === null
        ? current === null || current === undefined
        : current !== null &&
          current !== undefined &&
          samePeerPendingRequest(current, next)
    )
      return false;
    this.projectAndPublishEvent({
      eventId: observationId,
      provider: session.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'session.configured',
      sessionId: threadId,
      metadata: { [PEER_PENDING_REQUEST_METADATA_KEY]: next },
    });
    return true;
  }

  /**
   * Whether this Station recorded the paired Station `environmentId` as
   * hosting `taskId` (`recordPeerDelegationActivityDispatch` writes one record
   * per environment and task), among the records `authority` may read.
   *
   * The record's thread id is derived from the pair, so this reads that one
   * thread instead of folding every readable Session (#4992). It is the same
   * read model with the same readability and ephemeral checks, narrowed.
   */
  async peerDelegationHostsTask(
    taskId: string,
    environmentId: string,
    authority: SessionReadScope,
  ): Promise<boolean> {
    // Read with the caller's own authority: a record the caller cannot read
    // names no host for it.
    const [record] = await this.listSessionReadModel(authority, {
      purpose: 'peer-delegation-host',
      threadIds: [peerDelegationActivityThreadId(environmentId, taskId)],
    });
    return (
      record?.delegation?.environmentKind === 'peer' &&
      record.delegation.taskId === taskId &&
      record.delegation.environmentId === environmentId
    );
  }

  /**
   * The peer delegation Activity records `authority` may read, in read-model
   * order (oldest first): what the peer-delegation refresh reconciles.
   *
   * Every such record is written by `recordPeerDelegationActivityDispatch`
   * under a `peer-delegation:` thread id, so this reads only those threads
   * instead of folding every readable Session (#5051). It is the same read
   * model with the same readability and ephemeral checks, narrowed: a record
   * the caller cannot read is not returned.
   */
  async listPeerDelegationActivity(
    authority: SessionReadScope,
  ): Promise<OrchestrationSessionSummary[]> {
    this.initialize();
    const threadIds = new Set<string>(
      this.options.eventStore?.listSessionIdsByThreadPrefix(
        PEER_DELEGATION_THREAD_PREFIX,
      ) ?? [],
    );
    for (const threadId of this.sessionReadModel.keys()) {
      if (threadId.startsWith(PEER_DELEGATION_THREAD_PREFIX))
        threadIds.add(threadId);
    }
    return this.listSessionReadModel(authority, {
      purpose: 'peer-delegation-refresh',
      threadIds: [...threadIds],
    });
  }

  /** Peer Activity records whose reads get no answer: when the first one
   * failed, and whether a later one did too. Not stored: the next reads after a
   * start say it again. */
  private readonly peerDelegationMisses = new Map<
    string,
    { firstAt: number; again: boolean }
  >();

  /**
   * Whether the paired Station answered a read of one of its tasks. One miss
   * says nothing yet, or a slow line would turn the state back and forth. Two
   * people whose reads fail together have seen one miss, so the second counts
   * only when it was asked after the first had failed.
   */
  recordPeerDelegationRead(input: {
    taskId: string;
    environmentId: string;
    askedAt: number;
    answered: boolean;
  }): void {
    const threadId = peerDelegationActivityThreadId(
      input.environmentId,
      input.taskId,
    );
    const missed = this.peerDelegationMisses.get(threadId);
    if (input.answered) this.peerDelegationMisses.delete(threadId);
    else if (!missed)
      this.peerDelegationMisses.set(threadId, {
        firstAt: performance.now(),
        again: false,
      });
    else if (input.askedAt >= missed.firstAt) missed.again = true;
  }

  private withPeerDelegationReads(
    sessions: OrchestrationSessionSummary[],
  ): OrchestrationSessionSummary[] {
    if (this.peerDelegationMisses.size === 0) return sessions;
    return sessions.map((session) =>
      session.delegation &&
      this.peerDelegationMisses.get(session.threadId)?.again
        ? {
            ...session,
            delegation: { ...session.delegation, statusUnavailable: true },
          }
        : session,
    );
  }

  /** Advance a peer Activity record only from an observed peer lifecycle. */
  recordPeerDelegationActivityOutcome(input: {
    taskId: string;
    environmentId: string;
    status: SessionLifecycleState;
  }): boolean {
    this.initialize();
    const threadId = peerDelegationActivityThreadId(
      input.environmentId,
      input.taskId,
    );
    // Whoever asked, this is the paired Station's answer.
    this.peerDelegationMisses.delete(threadId);
    const persisted = this.options.eventStore?.readSessionByThread(threadId);
    const loaded = this.sessionReadModel.get(threadId);
    const session = loaded ?? persisted;
    if (!session) return false;
    const events =
      this.options.eventStore
        ?.listSessionProjectionEvents(threadId)
        .map((event) => event.payload) ?? [];
    const current = projectSessionLifecycle({ session, events }).lifecycleState;
    if (current === input.status) return false;
    const path = peerDelegationLifecyclePath(current, input.status);
    if (!path) {
      this.options.logger.warn(
        'Could not reconcile peer delegation Activity lifecycle',
        { threadId, from: current, to: input.status },
      );
      return false;
    }
    for (let index = 1; index < path.length; index += 1) {
      const event = createManualSessionTransitionEvent({
        provider: session.provider,
        threadId,
        from: path[index - 1],
        to: path[index],
        reason: 'manual_update',
        source: 'system_recovery',
        message: 'Observed from the paired Station delegation status endpoint',
      });
      this.projectAndPublishEvent(event);
    }
    return true;
  }

  /**
   * `options.threadIds` narrows the read to those sessions (station#3413: the
   * digest of ONE Session must not fold the whole inventory). Each is still
   * held to the same readability and ephemeral checks as the full read.
   *
   * `options.purpose` names the caller for the read's telemetry (#4992) and
   * never changes the result.
   *
   * Calls with the same authority and scope share one build that started
   * after each of them arrived ({@link ArrivalCoalescer}); a call that joins
   * another's build receives its own copy of the result. No result is kept
   * between builds.
   */
  async listSessionReadModel(
    authority: SessionReadScope,
    options: SessionReadModelReadOptions,
  ): Promise<OrchestrationSessionSummary[]> {
    const startedAt = performance.now();
    // The build reads this copy, so a caller that later changes its own
    // options cannot change the scope a waiting batch was keyed by.
    const admitted: SessionReadModelReadOptions = {
      purpose: options.purpose,
      ...(options.threadIds ? { threadIds: [...options.threadIds] } : {}),
      ...(options.newestLimit !== undefined
        ? { newestLimit: options.newestLimit }
        : {}),
      ...(options.selectThreadIds
        ? { selectThreadIds: options.selectThreadIds }
        : {}),
    };
    const compute = async (
      signal: AbortSignal | undefined,
    ): Promise<SessionReadModelBuild> => {
      const stats: SessionReadModelBuild['stats'] = {
        buildMs: 0,
        sample: { threadsConsidered: 0 },
      };
      try {
        return {
          stats,
          sessions: await this.buildListedSessionReadModel(
            authority,
            admitted,
            signal,
            stats,
          ),
        };
      } catch (error) {
        return { stats, error };
      }
    };
    const key = sessionReadModelCoalescingKey(authority, admitted);
    let build: SessionReadModelBuild | undefined;
    let joined = false;
    try {
      if (key === undefined) build = await compute(options.signal);
      else
        ({ value: build, joined } = await this.readModelCoalescer.run(
          key,
          compute,
          options.signal,
        ));
      if ('error' in build) throw build.error;
      return this.withPeerDelegationReads(build.sessions);
    } finally {
      // The caller that received the build itself records its cost; a
      // caller holding a copy records only its own wait.
      const reported = !joined && build ? build.stats : undefined;
      this.readModelMeasurement.record({
        purpose: options.purpose,
        scope:
          admitted.threadIds ||
          admitted.selectThreadIds ||
          admitted.newestLimit !== undefined
            ? 'threads'
            : 'all',
        totalMs: performance.now() - startedAt,
        buildMs: reported?.buildMs ?? 0,
        joined,
        ...(reported?.sample ?? { threadsConsidered: 0 }),
      });
    }
  }

  private async buildListedSessionReadModel(
    authority: SessionReadScope,
    options: SessionReadModelReadOptions,
    signal: AbortSignal | undefined,
    stats: SessionReadModelBuild['stats'],
  ): Promise<OrchestrationSessionSummary[]> {
    this.initialize();
    await this.listSessions(INTERNAL_SESSION_READ_SCOPE);
    return this.withListedSessions(
      authority,
      (sessions, canRead, pass) => {
        // Keep worker wait time out of the synchronous fold measurement.
        const buildStartedAt = performance.now();
        try {
          return this.buildSessionReadModel(
            canRead,
            options,
            signal,
            stats.sample,
            sessions,
            pass,
          );
        } finally {
          stats.buildMs += performance.now() - buildStartedAt;
        }
      },
      signal,
    );
  }

  /**
   * Per-purpose totals of {@link listSessionReadModel} reads since this
   * process's first read: the diagnostics bundle's view of the same numbers
   * the `station.orchestration.session_read_model.*` metrics carry.
   */
  sessionReadModelMeasurement(): SessionReadModelMeasurementSnapshot {
    return this.readModelMeasurement.snapshot();
  }

  private buildSessionReadModel(
    canRead: (threadId: string) => boolean,
    options: SessionReadModelReadOptions,
    signal: AbortSignal | undefined,
    sample: {
      projection?: { refreshed: number; reused: number };
      count?: { refreshed: number; reused: number };
      threadsConsidered: number;
    },
    persistedSessions: ProviderSession[],
    pass?: ListingPass,
  ): OrchestrationSessionSummary[] | PendingProjection {
    const persistedByThread = new Map(
      persistedSessions.map((session) => [session.threadId, session]),
    );
    const threadIds = new Set<string>([
      ...persistedByThread.keys(),
      ...this.sessionReadModel.keys(),
    ]);

    // ONE timestamp for the whole read: this list is a single observation of
    // this process's state, not one observation per row.
    const observedAt = new Date().toISOString();
    // This build already read the durable visibility marker. Start metadata
    // cannot supply it: sessionVisibility is reserved and stripped on read.
    const canList = (threadId: string): boolean =>
      !this.hasLiveEphemeralMarker(threadId) &&
      !persistedByThread.get(threadId)?.ephemeral &&
      canRead(threadId);
    const selected =
      options.selectThreadIds?.(
        (threadId) => threadIds.has(threadId) && canList(threadId),
      ) ?? options.threadIds;
    const only = selected ? new Set(selected) : undefined;
    let readableThreadIds = [...threadIds].filter(
      (threadId) => (!only || only.has(threadId)) && canList(threadId),
    );
    const readableThreadSet = new Set(readableThreadIds);
    if (options.newestLimit !== undefined) {
      const createdAt = (threadId: string) =>
        (this.sessionReadModel.get(threadId) ??
          persistedByThread.get(threadId))!.createdAt;
      readableThreadIds = readableThreadIds
        .sort((a, b) => createdAt(a).localeCompare(createdAt(b)))
        .slice(-options.newestLimit);
    }
    sample.threadsConsidered = readableThreadIds.length;
    // archive#4466: batched over every readable thread in a fixed number of
    // SQL round trips instead of one `listSessionProjectionEvents` +
    // `countEventsByThread` pair per thread — this route is polled on the
    // Activity view's mount and stalled proportionally to the thread count
    // before this change.
    const eventStore = this.options.eventStore;
    const batch = eventStore?.listingProjections(
      readableThreadIds,
      pass?.projection,
      signal,
      this.childWork.threadsNeedingHistoricalSeed(readableThreadIds),
      this.conversationActivity?.threadsNeedingSeed(readableThreadIds),
      pass?.deadline,
    );
    if (batch?.waitForProjection) return batch;
    const listing = batch?.listing;
    this.hydrateHistoricalChildWork(readableThreadIds, listing?.history);
    const ownedWorkByThread =
      listing?.owned ?? eventStore?.ownedSessionActivities(readableThreadIds);
    sample.projection = batch?.projection;
    sample.count = batch?.count;
    const eventsByThread =
      batch?.events ?? new Map<string, PersistedRuntimeEvent[]>();
    const eventCountByThread = batch?.counts ?? new Map<string, number>();
    const openRequestIdsByThread =
      listing?.open ??
      eventStore?.listOpenRequestIdsByThreads(readableThreadIds);
    // #1536 B4: batched beside the two reads above, never per row — a
    // continuation child's own events begin at the SECOND prompt, so without
    // the conversation's own first prompted turn every surface that titles a
    // session from `displayTitle` renamed the conversation each turn.
    const conversationFirstPromptedTurnByThread =
      listing?.prompted ??
      eventStore?.conversationRootFirstPromptedTurnForThreads(
        readableThreadIds,
      ) ??
      new Map<string, PersistedRuntimeEvent>();
    const nameByThread =
      eventStore?.conversationNamesForThreads(readableThreadIds);
    // #2309: seed unseen threads from the batched read above instead of a
    // second per-thread read, and fold each conversation once per request.
    this.conversationActivity?.primeThreads(eventsByThread, listing);
    const activityByConversation = new Map<
      string,
      ReturnType<ConversationTurnActivityProjection['readConversation']>
    >();
    const conversationActivityFor = (threadId: string) => {
      const conversationId =
        this.conversationActivity?.conversationIdForThread(threadId);
      if (!conversationId || !this.conversationActivity) return undefined;
      let activity = activityByConversation.get(conversationId);
      if (!activity) {
        activity = this.conversationActivity.readConversation(conversationId);
        activityByConversation.set(conversationId, activity);
      }
      return activity;
    };
    // #2310: the lineage half of the Draft fold, batched beside the reads
    // above for the same reason — one query for the whole list.
    const conversationDraftFactsByThread =
      listing?.drafts ??
      eventStore?.conversationDraftFactsForThreads(readableThreadIds);
    // A continuation child learns its conversation from `session.started`
    // metadata, which a child whose start failed never emits — it then had no
    // `conversationId`, and every inbox listed it as its own conversation
    // ("No project · Model not reported · Stopped" beside the real row). The
    // lineage row is written before the start, so it names the conversation
    // either way.
    const lineageByThread =
      listing?.lineage ??
      eventStore?.conversationLineageForThreads(readableThreadIds);
    const nextWakeUps = listing?.wakeUps ?? eventStore?.nextArmedWakeUps();
    // #5050: admit the runtime home and canonicalize its scratch roots once
    // per build, only if some row asks, and each distinct cwd once. These
    // walk path components (`lstat`/`realpath`); per row they were the read
    // model's largest CPU cost. Never kept across builds, so each read still
    // sees the filesystem as it is now.
    let classifyChatFolder: ((cwd: string) => boolean) | undefined;
    const isStationChatFolder = (cwd: string) =>
      (classifyChatFolder ??= stationChatFolderClassifier(resolveHomeDir()))(
        cwd,
      );
    const rows = readableThreadIds
      .map((threadId) => {
        // archive#1867: summary facts are queried by their load-bearing
        // methods, never by a recent tail. A Flow/policy binding can be older
        // than an arbitrarily long streaming turn and must remain visible.
        const events = eventsByThread.get(threadId) ?? [];
        // Invariant: `countEventsByThreads` is queried for this same
        // `readableThreadIds` set, so a missing entry here means the store
        // itself reports zero raw events for the thread (archive#4466
        // review remediation) — never "count unknown, guess from the bounded
        // projection", which would silently under-report a thread whose
        // history exceeds its handful of folded facts.
        const eventCount = eventCountByThread.get(threadId) ?? 0;
        const persisted = persistedByThread.get(threadId);
        const loaded = this.sessionReadModel.get(threadId);
        const conversationFirstPromptedTurn =
          conversationFirstPromptedTurnByThread.get(threadId)?.payload;
        const conversationActivity = conversationActivityFor(threadId);
        const currentSessionId = conversationActivity
          ? this.conversationActivity?.currentSessionId(
              conversationActivity.conversationId,
            )
          : undefined;
        const conversationDraftFacts =
          conversationDraftFactsByThread?.get(threadId);
        const conversationName = nameByThread?.get(threadId);
        const summary = buildOrchestrationSessionSummary({
          readOwnedWork: (threadId) => ownedWorkByThread?.get(threadId),
          readDurabilityProfile: this.durabilityProfileForProvider,
          persisted,
          loaded,
          events: events.map((event) => event.payload),
          eventSequences: eventSequencesOf(events),
          eventCount,
          ...(conversationDraftFacts ? { conversationDraftFacts } : {}),
          ...(conversationName !== undefined ? { conversationName } : {}),
          turnProgress: this.turnProgress.read(threadId),
          engineStartWait: this.engineStartWaits.get(threadId)?.observation,
          readChildWork: this.readChildWork,
          ...(openRequestIdsByThread
            ? { openRequestIds: openRequestIdsByThread.get(threadId) ?? [] }
            : {}),
          ...(conversationActivity ? { conversationActivity } : {}),
          ...(currentSessionId && readableThreadSet.has(currentSessionId)
            ? { currentSessionId }
            : {}),
          ...(conversationFirstPromptedTurn
            ? { conversationFirstPromptedTurn }
            : {}),
          isStationChatFolder,
          answerability: this.observeAnswerability(
            threadId,
            (loaded ?? persisted)?.provider,
            observedAt,
          ),
        });
        const lineageConversationId =
          lineageByThread?.get(threadId)?.conversationId;
        const conversationId = summary.conversationId ?? lineageConversationId;
        const nextWakeUpAt = conversationId
          ? nextWakeUps?.get(conversationId)
          : undefined;
        return {
          ...summary,
          ...(conversationId ? { conversationId } : {}),
          ...(nextWakeUpAt ? { nextWakeUpAt } : {}),
        };
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // A whole list holds every chat this reader may open.
    return this.withAskingChats(
      rows,
      canRead,
      !only && options.newestLimit === undefined,
    );
  }

  /**
   * Adds the chat that asked for each delegated one, for this reader. One
   * query for the whole list, and one to tell which other IDs name a chat; an
   * asking chat outside the list is looked up only when the list is not
   * `complete`.
   */
  private withAskingChats(
    rows: OrchestrationSessionSummary[],
    canRead: (threadId: string) => boolean,
    complete: boolean,
  ): OrchestrationSessionSummary[] {
    const store = this.options.eventStore;
    const delegated = rows.filter((row) => row.delegation);
    if (!store || delegated.length === 0) return rows;
    const asked = store.askingConversations(
      delegated.map((row) => row.threadId),
    );
    const listed = new Map<string, OrchestrationSessionSummary>();
    // Oldest first, so a conversation is left with its newest Session.
    for (const row of rows) {
      listed.set(row.threadId, row);
      if (row.conversationId) listed.set(row.conversationId, row);
    }
    const missing = [
      ...new Set(
        delegated.flatMap((row) =>
          [asked.get(row.threadId), row.delegation?.parentTaskId].filter(
            (id): id is string => id !== undefined && !listed.has(id),
          ),
        ),
      ),
    ];
    const chatIds = store.namedChats(missing);
    const looked = new Map(
      complete
        ? []
        : [...chatIds].map((id) => [id, this.chatForReader(id, canRead)]),
    );
    const chats: ReaderChats = {
      open: (id) => {
        const row = listed.get(id);
        if (!row) return looked.get(id);
        return row.displayTitle ? { title: row.displayTitle } : {};
      },
      isChat: (id) => listed.has(id) || chatIds.has(id),
    };
    return rows.map((row) =>
      withAskingChat(row, asked.get(row.threadId), chats),
    );
  }

  /** A chat this reader may open, by its conversation or a Session of it. */
  private chatForReader(
    chatId: string,
    canRead: (threadId: string) => boolean,
  ): { title?: string } | undefined {
    const store = this.options.eventStore;
    if (!store) return undefined;
    const members = store.conversationSessionIds(chatId);
    const current = this.currentConversationSessionId(chatId);
    // A reserved next Session has no row yet; the one before it answers.
    const session = [current, chatId, ...members]
      .map((id) => store.readSessionByThread(id))
      .find((candidate) => candidate !== undefined);
    if (!session) return undefined;
    this.sessionAuthz.hydratePersistedTenantContexts([session]);
    if (
      session.ephemeral ||
      this.hasLiveEphemeralMarker(session.threadId) ||
      !canRead(session.threadId)
    )
      return undefined;
    const title = store.conversationTitle([chatId, ...members]);
    return title ? { title } : {};
  }

  /** One recorded event as this reader may see it; see `asking-chat.ts`. */
  eventForReader(
    event: CanonicalRuntimeEvent,
    authority: SessionReadScope,
  ): CanonicalRuntimeEvent {
    if (!namesAskingChat(event)) return event;
    this.initialize();
    return startEventForReader(event, {
      open: (chatId) =>
        this.chatForReader(chatId, (id) =>
          this.sessionAuthz.canReadSession(id, authority),
        ),
      isChat: (chatId) =>
        (this.options.eventStore?.namedChats([chatId]).size ?? 0) > 0,
    });
  }

  private summaryForReader(
    summary: OrchestrationSessionSummary,
    authority: SessionReadScope,
  ): OrchestrationSessionSummary {
    return this.withAskingChats(
      [summary],
      (id) => this.sessionAuthz.canReadSession(id, authority),
      false,
    )[0]!;
  }

  async listLoadedSessionReadModel(
    authority: SessionReadScope,
  ): Promise<OrchestrationSessionSummary[]> {
    const sessions = await this.listSessionReadModel(authority, {
      purpose: 'loaded-session-list',
    });
    return sessions.filter((session) => session.isLoaded);
  }

  async listAgentRuns(authority: SessionReadScope): Promise<AgentRunSummary[]> {
    this.initialize();
    await this.listSessions(INTERNAL_SESSION_READ_SCOPE);
    return this.withListedSessions(authority, (sessions, canRead, pass) =>
      this.buildAgentRuns(canRead, sessions, pass),
    );
  }

  private buildAgentRuns(
    canRead: (threadId: string) => boolean,
    persistedSessions: ProviderSession[],
    pass?: ListingPass,
  ): AgentRunSummary[] | PendingProjection {
    const persistedByThread = new Map(
      persistedSessions.map((session) => [session.threadId, session]),
    );
    const threadIds = new Set<string>([
      ...persistedByThread.keys(),
      ...this.sessionReadModel.keys(),
    ]);

    // ONE timestamp for the whole read, for the reason `listSessionReadModel`
    // documents.
    const observedAt = new Date().toISOString();
    const readableThreadIds = [...threadIds].filter(canRead);
    const eventStore = this.options.eventStore;
    const batch = eventStore?.listingProjections(
      readableThreadIds,
      pass?.projection,
      undefined,
      undefined,
      undefined,
      pass?.deadline,
    );
    if (batch?.waitForProjection) return batch;
    const eventsByThread =
      batch?.events ?? new Map<string, PersistedRuntimeEvent[]>();
    const eventCountByThread = batch?.counts ?? new Map<string, number>();
    return readableThreadIds
      .map((threadId) => {
        // archive#1867: same complete state-bearing projection as the
        // session list; never let a transcript tail erase governance facts.
        const events = eventsByThread.get(threadId) ?? [];
        // Invariant: `countEventsByThreads` is queried for this same
        // `readableThreadIds` set, so a missing entry here means the store
        // itself reports zero raw events for the thread (archive#4466
        // review remediation) — never "count unknown, guess from the bounded
        // projection", which would silently under-report a thread whose
        // history exceeds its handful of folded facts.
        const eventCount = eventCountByThread.get(threadId) ?? 0;
        // archive#1778 delta review: loaded-first, matching every other
        // emission site AND `buildAgentRunSummary`'s own
        // `base = loaded ?? persisted`. It was persisted-first here, so a run's
        // `providerId` was derived loaded-first while the `providerRegistered`
        // input behind its `answerability` was derived persisted-first — two
        // emission routes deriving one session from different views.
        //
        // NO TEST PINS THIS, and the reason is recorded rather than papered
        // over: the two views cannot differ for a thread (both derive their
        // provider from the same persisted row, and the only writer that
        // populates one without the other copies it), so no honest fixture
        // discriminates the two orderings. An attempt to force the skew by
        // having an adapter report a different provider was measured and had
        // NO power — a reported session is a tracked session, so
        // `projectRequestAnswerability` short-circuits on attachment before
        // the provider lookup is consulted (probed: 25 short-circuits, zero
        // reaching the arm). This is therefore a consistency fix with an
        // unreachable failure mode, kept because the inconsistency is real in
        // the code even where it is inert in behaviour.
        const provider =
          this.sessionReadModel.get(threadId)?.provider ??
          persistedByThread.get(threadId)?.provider;
        return buildAgentRunSummary({
          persisted: persistedByThread.get(threadId),
          loaded: this.sessionReadModel.get(threadId),
          events: events.map((event) => event.payload),
          eventCount,
          engineExecution: provider
            ? engineExecutionForAdapter(
                this.options.adapterRegistry.get(provider),
              )
            : 'unknown',
          answerability: this.observeAnswerability(
            threadId,
            provider,
            observedAt,
          ),
        });
      })
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  async readAgentRun(
    runId: string,
    authority: SessionReadScope,
  ): Promise<AgentRunSummary | null> {
    const runs = await this.listAgentRuns(authority);
    return runs.find((run) => run.runId === runId) ?? null;
  }

  async listProjectSessionBoard(
    projectSlug: string,
    authority: SessionReadScope,
  ): Promise<SessionBoardItem[]> {
    this.initialize();
    const startedAt = performance.now();
    const sessions = await this.listSessionReadModel(authority, {
      purpose: 'project-session-board',
    });
    const runsBySessionId = new Map(
      (await this.listAgentRuns(authority)).map((run) => [run.sessionId, run]),
    );

    const items = sessions
      .filter((session) => session.projectSlug === projectSlug)
      .map((session): SessionBoardItem => {
        const run = runsBySessionId.get(session.threadId);
        // archive#1778: NOT a second fold. The board used to re-derive
        // `lifecycleState ?? 'running'` and `pendingReview` from the same raw
        // fields the base summary had already folded — one of at least three
        // parallel projections layered over `listSessionReadModel`, and the
        // divergent-copy disease `open-requests.ts` names. The re-derivations
        // are gone; the board carries what the base summary computed. The one
        // remaining resolution — an absent optional `lifecycleState` — is the
        // shared `foldedSessionLifecycleState`, so there is a single `??`
        // decision in the codebase rather than one per consumer.
        const lifecycleState = foldedSessionLifecycleState(
          session.lifecycleState,
        );
        return {
          sessionId: session.threadId,
          provider: session.provider,
          controlMode: session.controlMode,
          runtimeKind: session.provider,
          agentType: run?.engineExecution ?? 'unknown',
          answerability: session.answerability,
          lifecycleState,
          ...(session.previousLifecycleState
            ? { previousLifecycleState: session.previousLifecycleState }
            : {}),
          ...(session.transitionReason
            ? { transitionReason: session.transitionReason }
            : {}),
          ...(session.transitionSource
            ? { transitionSource: session.transitionSource }
            : {}),
          pendingReview: session.pendingReview === true,
          ...(session.blockedReason
            ? { blockedReason: session.blockedReason }
            : {}),
          projectSlug,
          ...(session.projectLayoutSlug
            ? { projectLayoutSlug: session.projectLayoutSlug }
            : {}),
          ...(session.assignedAgentSlug
            ? { assignedAgentSlug: session.assignedAgentSlug }
            : {}),
          ...(session.model ? { model: session.model } : {}),
          status: session.status,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          ...(session.lastEventAt ? { lastEventAt: session.lastEventAt } : {}),
          ...(session.lastEventMethod
            ? { lastEventMethod: session.lastEventMethod }
            : {}),
          isLoaded: session.isLoaded,
          isPersisted: session.isPersisted,
          eventCount: session.eventCount,
          retryEligible:
            run?.retryEligible === true ||
            lifecycleState === 'failed' ||
            lifecycleState === 'blocked',
          openHref: `/projects/${projectSlug}?chat=${encodeURIComponent(
            session.threadId,
          )}`,
        };
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    uiSessionBoardLoadDuration.record(performance.now() - startedAt, {
      result_count_bucket: bucketCount(items.length),
    });
    return items;
  }

  /**
   * #484 phase A follow-up: the CENTRAL portable fail-closed read — the
   * persisted server-minted consent marker for one thread, consulted by
   * EVERY provider turn path that arrives without a fresh admission
   * (ordinary dispatch, interrupted-turn recovery, credential redispatch:
   * none of them carry admission context). A marked thread without
   * admission refuses before the adapter runs; unmarked (legacy/ordinary)
   * threads pass through byte-identical. Reads the event-store authority
   * (latest `session.configured`, else latest `session.started`), never a
   * parallel registry and never the request. Returns undefined when there
   * is no store (harnesses without durability have no persisted marker) or
   * no marker.
   */
  persistedPortableConsentOfThread(
    threadId: string,
  ): PortableExecutionConsentIdentity | undefined {
    const cached = this.portableConsentByThread.get(threadId);
    if (cached !== undefined) return cached ?? undefined;
    // Any-marker-wins across the whole binding history: consent is stamped
    // at portable start and can never be cleared by a later metadata rewrite
    // or by omitting the marker — mirroring the reserved-key strip that
    // keeps it off every public request. The map above is ONLY a lookup
    // shortcut for this history scan: it never skips the admission recheck
    // or any role/offer check, and its lifecycle is owned, not final —
    // `forgetThreadState` (every deletion/quarantine/replacement path)
    // retires the entry, and a fresh non-portable `recordStarted`
    // supersedes a stale verdict, so a recreated thread id can never
    // inherit a dead session's positive. The store stays the authority.
    let consent: PortableExecutionConsentIdentity | undefined;
    for (const event of this.options.eventStore?.listEventPayloads(threadId, [
      'session.started',
      'session.configured',
    ]) ?? []) {
      const method = event.method;
      if (method !== 'session.started' && method !== 'session.configured')
        continue;
      const metadata = (event as { metadata?: unknown }).metadata;
      consent =
        portableConsentOfStartedMetadata(
          metadata && typeof metadata === 'object'
            ? (metadata as Record<string, unknown>)
            : undefined,
        ) ?? consent;
      if (consent) break;
    }
    this.portableConsentByThread.set(threadId, consent ?? null);
    return consent;
  }

  /**
   * #484 phase A follow-up: latest `session.configured`/`session.started`
   * metadata for one thread, for the turn-effect identity check. Undefined
   * when the thread has no binding events yet — the caller treats absence
   * as "no further metadata signal", never as consent.
   */
  latestStartedMetadataOfThread(
    threadId: string,
  ): Record<string, unknown> | undefined {
    const store = this.options.eventStore;
    for (const method of ['session.configured', 'session.started'] as const) {
      const payload = store?.latestEventByMethod(threadId, method)?.payload as
        | { metadata?: unknown }
        | undefined;
      if (payload?.metadata && typeof payload.metadata === 'object')
        return payload.metadata as Record<string, unknown>;
    }
    return undefined;
  }

  /**
   * #5062/#5065: the Project context a new Session's start records. A
   * successor in the same conversation carries its predecessor's record (or
   * none); any other Session in a Project reads it fresh. Fail-open: a read
   * that fails starts the Session without it, and says so in the log.
   */
  private async projectSessionContextForStart(
    startInput: { threadId: string; metadata?: Record<string, unknown> },
    predecessorSessionId: string | undefined,
    ownerUserId: string | undefined,
    /** Who sent the start, when the command names somebody. */
    senderUserId: string | undefined,
  ): Promise<ProjectSessionContext | undefined> {
    const projectSlug = startInput.metadata?.projectSlug;
    if (typeof projectSlug !== 'string' || !projectSlug) return undefined;
    // Somebody who has left the Project gets nothing of it, neither read
    // afresh nor carried over from the chat's earlier session.
    if (
      [ownerUserId, senderUserId].some(
        (id) =>
          id?.startsWith('human:') &&
          !isOperatorOwner(id) &&
          this.options.personMayReadProject?.(id, projectSlug) === false,
      )
    )
      return undefined;
    // A Project's memory index goes into a Session only when whoever the
    // Session belongs to may read it (the one question), and so may a
    // different person who sent the start; otherwise the brief alone.
    const mayRead = (chatOwnerId: string | undefined) =>
      chatOwnerMayReadProjectMemory({
        chatOwnerId,
        projectSlug,
        readByOthers:
          startInput.metadata?.[READ_BY_OTHERS_METADATA_KEY] === true,
      });
    const includeMemory =
      mayRead(ownerUserId) &&
      (senderUserId === undefined || mayRead(senderUserId));
    if (predecessorSessionId) {
      const carried = parseProjectSessionContext(
        this.firstStartedMetadataOfThread(predecessorSessionId)?.[
          PROJECT_SESSION_CONTEXT_METADATA_KEY
        ],
      );
      if (carried?.projectSlug !== projectSlug) return undefined;
      // What the conversation started with, unless it carries memory this
      // Session's owner may not read: then it starts afresh without it.
      if (includeMemory || !carried.memory) return carried;
    }
    const source = this.options.projectSessionContext;
    if (!source) return undefined;
    try {
      const context = await source.resolve(projectSlug, { includeMemory });
      return context?.projectSlug === projectSlug ? context : undefined;
    } catch (error) {
      this.options.logger.warn('Project brief and memory were not read', {
        threadId: startInput.threadId,
        projectSlug,
        error: errorMessage(error),
      });
      return undefined;
    }
  }

  /**
   * Station #90 lane D (R2): the metadata a session was STARTED with, from
   * its first `session.started` event (else its first `session.configured`).
   * Unlike {@link latestStartedMetadataOfThread}, later reconfiguration events
   * cannot shadow it: Claude's CLI init, and Codex/Bedrock/Ollama model
   * application, publish sparse `session.configured` events that omit the
   * project binding and the `localProjectId` stamped at start.
   */
  firstStartedMetadataOfThread(
    threadId: string,
  ): Record<string, unknown> | undefined {
    return this.firstStartedRecordOfThread(threadId)?.metadata;
  }

  /**
   * #3412: the Project and directory one Session is bound to, for a reader
   * allowed to read it, without materializing its transcript: the Project
   * its start stamped (`firstStartedMetadataOfThread`, which later sparse
   * reconfiguration cannot shadow) and the loaded or persisted row's `cwd`.
   * `null` when the authority may not read the Session or Station has no
   * record of it. A read-only attached Session names no Project here: its
   * attribution is a correctable later statement, which only the full read
   * model folds.
   */
  readSessionWorkspaceBinding(
    threadId: string,
    authority: SessionReadScope,
  ): { projectSlug?: string; cwd?: string } | null {
    this.initialize();
    if (
      this.isEphemeralSession(threadId) ||
      !this.sessionAuthz.canReadSession(threadId, authority)
    )
      return null;
    const session =
      this.sessionReadModel.get(threadId) ??
      this.options.eventStore?.readSessionByThread(threadId);
    if (!session) return null;
    const projectSlug =
      session.controlMode === 'read-only-attached'
        ? undefined
        : this.firstStartedMetadataOfThread(threadId)?.projectSlug;
    return {
      ...(typeof projectSlug === 'string' && projectSlug.length > 0
        ? { projectSlug }
        : {}),
      ...(session.cwd ? { cwd: session.cwd } : {}),
    };
  }

  /**
   * #4162: the metadata the session's latest start recorded (reserved keys
   * stripped). Undefined for a session `authority` may not read.
   */
  readSessionStartMetadata(
    threadId: string,
    authority: SessionReadScope,
  ): Record<string, unknown> | undefined {
    this.initialize();
    if (!this.sessionAuthz.canReadSession(threadId, authority))
      return undefined;
    return this.readLatestSessionStartMetadata(threadId);
  }

  isCoordinatorForPerson(conversationId: string, userId: string): boolean {
    return (
      this.options.coordinatorEnabled?.() === true &&
      this.options.eventStore
        ?.coordinatorStore()
        .designationForConversation(conversationId)?.actor.userId === userId
    );
  }

  /** Re-resolve the designated Session's Station Control selection at refresh time. */
  async resolveCoordinatorStationControl(threadId: string) {
    this.initialize();
    const store = this.options.eventStore;
    const resolver = this.options.resolveSessionAgent;
    const session = store?.readSessionByThread(threadId);
    const principal = this.resolveSessionActingPrincipal(threadId);
    if (
      !store ||
      !resolver ||
      !session ||
      !principal ||
      principal.source !== 'session-owner'
    )
      return undefined;
    const conversationId =
      store.conversationForSession(threadId)?.conversationId ?? threadId;
    const stillDesignated = () => {
      const current = this.resolveSessionActingPrincipal(threadId);
      return (
        this.isCoordinatorForPerson(conversationId, principal.id) &&
        current?.source === 'session-owner' &&
        current.id === principal.id
      );
    };
    if (!stillDesignated()) return undefined;
    const metadata = this.readLatestSessionStartMetadata(threadId);
    if (!metadata) return undefined;
    const tenantExecutionContext =
      this.sessionAuthz.tenantContextFor(threadId) ??
      session.tenantExecutionContext;
    const resolved = await resolver({
      threadId,
      provider: session.provider,
      metadata,
      ...(session.cwd ? { cwd: session.cwd } : {}),
      ...(tenantExecutionContext ? { tenantExecutionContext } : {}),
    });
    if (!stillDesignated()) return undefined;
    return resolved.agent?.toolServers?.find(
      (server) => server.id === 'station-control',
    );
  }

  /**
   * #2377 slice C2a: whether Station recorded a start for this session, so a
   * station-control call that names it is a follow-up, not a new session.
   */
  hasSessionStartRecord(threadId: string): boolean {
    return this.firstStartedRecordOfThread(threadId) !== undefined;
  }

  /**
   * #2377 slice C2a: the owner the session's start recorded
   * (`metadata.userId`), the owner every session read and command compares
   * against. Unlike `resolveSessionActingPrincipal`, a session an agent
   * started unattributed still names its owner here: it acts for no one,
   * but it belongs to that person.
   */
  sessionRecordedOwnerId(threadId: string): string | undefined {
    return this.sessionAuthz.sessionOwnerUserId(threadId);
  }

  /** Whether somebody besides this session's owner may read its answers. */
  readByOthers(threadId: string): boolean {
    return (
      this.firstStartedMetadataOfThread(threadId)?.[
        READ_BY_OTHERS_METADATA_KEY
      ] === true
    );
  }

  /** Whether others read the channel whose Agent runs in this session. */
  private channelReadByOthers?: (threadId: string) => boolean;
  /** Channels are composed after this service. */
  bindChannelReaders(readByOthers: (threadId: string) => boolean): void {
    this.channelReadByOthers = readByOthers;
  }

  /**
   * Whether others may read where a session's result goes: back to the chat
   * that delegated it, and on to the one that delegated that. A chat counts
   * when others could read it as it started, or may read it by now. It only
   * ever takes away, so any recorded delegation counts, and so do a check that
   * fails and a chain too long to follow to its end.
   */
  private delegatedFromReadByOthers(
    threadId: string,
    delegation: unknown,
  ): boolean {
    if (!delegation || typeof delegation !== 'object') return false;
    try {
      const { attestedAncestorSessionIds, ancestorConversationIds, complete } =
        this.autopilotLineageOf(threadId, delegation, undefined, 1000);
      if (!complete) return true;
      return [...attestedAncestorSessionIds, ...ancestorConversationIds].some(
        (from) => {
          if (this.readByOthers(from)) return true;
          const taskId =
            this.options.eventStore?.readProjectTaskRoomExecutionBinding(
              from,
            )?.taskId;
          return (
            (taskId !== undefined &&
              this.options.taskReadByOthers?.(taskId) === true) ||
            this.channelReadByOthers?.(from) === true
          );
        },
      );
    } catch {
      return true;
    }
  }

  /**
   * #2601: the engine (`provider`) of the SAME record
   * `firstStartedMetadataOfThread` reads, so a caller's Agent-less identity
   * and its metadata can never come from two different events.
   */
  firstStartedEngineOfThread(threadId: string): string | undefined {
    return this.firstStartedRecordOfThread(threadId)?.provider;
  }

  /**
   * #6067: the Station tools record a start is given, or `undefined` for
   * none. It is a parameter of the conversation, fixed when it starts:
   *
   * - A thread that already started keeps what its first start recorded (a
   *   restart through dispatch), including nothing.
   * - A later session of the same conversation (a continuation, a handoff to
   *   another Agent or engine, a context boundary) carries its predecessor's
   *   record, and only for the person who owns that predecessor.
   * - Otherwise only a person's own interactive chat start gets one
   *   (`isInteractivePersonStart`: the `/chat` route's own derivation, an
   *   operator or device credential, no agent attribution, no delegation, not
   *   a resume). A fork is a new conversation, so it is decided this way by
   *   whoever starts it, never inherited from its source.
   *
   * Never for a hosted tenant or an ephemeral session, and never while the
   * Station-wide switch is off, so that with the switch off a start is
   * exactly what it was before this record existed. Nothing here reads a
   * caller-supplied value except the restrict-only start parameter, which
   * can only turn the tools off.
   */
  /**
   * The question `engineRunRefusal` answers for a run here: who asks, who
   * reads (the chat's owner), and for Station's own engine whether the
   * Agent reaches the computer (a chat given Station's own tools does).
   */
  private engineRunQuestion(
    provider: string,
    run: {
      askerId?: string | undefined;
      sentByStation?: boolean | undefined;
      readerId: string | undefined;
      metadata?: Record<string, unknown> | undefined;
      stationItself?: StationItself | undefined;
    },
  ): EngineRunQuestion {
    let reachesComputer: boolean | 'unknown' = 'unknown';
    if (provider === STATION_OWN_ENGINE) {
      const slug = run.metadata?.agentSlug;
      const agentAnswer =
        typeof slug === 'string'
          ? this.options.agentReachesComputer?.(slug)
          : undefined;
      reachesComputer =
        run.metadata?.[STATION_SESSION_TOOLS_METADATA_KEY] !== undefined
          ? true
          : (agentAnswer ?? 'unknown');
    }
    const station = (principalId: string | undefined) =>
      principalId === undefined
        ? undefined
        : this.options.otherStation?.(principalId);
    const reason =
      station(run.readerId)?.reason ?? station(run.askerId)?.reason;
    return {
      provider,
      askerId: run.askerId,
      sentByStation: run.sentByStation === true,
      readerId: run.readerId,
      stationItself: run.stationItself,
      reachesComputer,
      hosted: this.options.requireTenantExecutionContext?.() === true,
      isOwner: (principalId) =>
        isOperatorOwner(principalId) || station(principalId)?.mine === true,
      accessState: (principalId) => this.ownerAccessState(principalId),
      ...(reason ? { reason } : {}),
    };
  }

  /**
   * A message Station sends again by itself (after a usage limit or an account
   * switch) names nobody: it is written for the owner of its Session.
   */
  private sendsAgainInSomebodyElses(threadId: string): boolean {
    return this.sessionAuthz.ownerWritesInSomebodyElses(
      threadId,
      this.sessionRecordedOwnerId(threadId),
    );
  }

  private assertReplayWritable(threadId: string): void {
    if (this.sendsAgainInSomebodyElses(threadId))
      throw new RecoveryNotSentError(new SomebodyElsesPartError());
  }

  /** A recovery replay the engine rule refuses has sent nothing. */
  private assertReplayStartAllowed(threadId: string): void {
    try {
      this.assertEngineStartAllowed({
        threadId,
        provider: this.providerOnRecord(threadId) ?? '',
      });
    } catch (error) {
      throw new RecoveryNotSentError(error, { sessionTouched: false });
    }
  }

  /**
   * Refuses an engine start for a chat that is not the Station owner's
   * (`coding-engine-for-others.ts`). A start Station makes by itself for a
   * chat has no asker: it asks for the chat's recorded owner, and a chat with
   * none on record starts nothing.
   */
  private assertEngineStartAllowed(run: EngineSessionStart): void {
    const question = this.engineRunQuestion(run.provider, {
      askerId: run.askerId,
      sentByStation: run.sentByStation,
      readerId:
        run.ownerId ?? this.sessionAuthz.commandOwnerUserId(run.threadId),
      metadata: run.metadata ?? this.firstStartedMetadataOfThread(run.threadId),
      stationItself: run.stationItself,
    });
    const refusal = engineRunRefusal(question);
    if (!refusal) return;
    this.noteEngineRunRefused(question.readerId);
    throw new EngineOwnerOnlyError(refusal.reason, refusal.code);
  }

  /**
   * Refuses a start under a number that is somebody else's: their Session, or
   * a chat kept in files that no Session is known of yet.
   */
  private async assertNumberIsTheirs(
    numbers: readonly unknown[],
    ownerId: string | undefined,
    /** An Agent, a rule or another Station isn't told what is damaged. */
    inPerson: boolean,
  ): Promise<void> {
    for (const number of new Set(numbers)) {
      if (typeof number !== 'string') continue;
      let answer: ChatOfNumberAnswer | undefined;
      const recorded = this.sessionRecordedOwnerId(number);
      if (recorded !== undefined) {
        if (ownerId !== undefined)
          answer = mayGoOnFrom(
            { owners: [recorded], damaged: false, files: [] },
            number,
            ownerId,
          );
        // One Station knows, but not whose: its files may say, for a person.
      } else if (ownerId !== undefined || !this.isKnownChat(number))
        answer = await this.options.chatOfNumber?.(
          number,
          ownerId ?? STATION_ITSELF_ID,
        );
      if (answer === undefined || answer === 'yes') continue;
      if (inPerson && answer === 'asked')
        throw new EngineOwnerOnlyError(
          OWNER_ANSWERS_FIRST_MESSAGE,
          OWNER_ANSWERS_FIRST_CODE,
        );
      throw new ChatOfNumberRefusedError(inPerson ? answer : 'no');
    }
  }

  /** Whether there is a Session, or a conversation of Sessions, by this id. */
  private isKnownChat(id: string): boolean {
    const store = this.options.eventStore;
    return (
      (store?.conversationSessions(id) ?? []).length > 0 ||
      store?.conversationForSession(id) !== undefined ||
      this.sessionRecordedOwnerId(id) !== undefined ||
      this.hasPersistedSession(id)
    );
  }

  /**
   * Whether Station may work on this chat by itself, on the owner's account: a
   * summary, say. The same rule as for the chat's own runs.
   */
  mayWorkOnChat(threadId: string): boolean {
    return (
      engineRunRefusal(
        this.engineRunQuestion(this.providerOnRecord(threadId) ?? '', {
          readerId: this.sessionAuthz.commandOwnerUserId(threadId),
          metadata: this.firstStartedMetadataOfThread(threadId),
        }),
      ) === undefined
    );
  }

  /**
   * Whether whoever the chat is for may still start something here. `waits` as
   * long as the owner is still asked whose their login or device is.
   */
  private chatAccessState(threadId: string): AccessState {
    return this.ownerAccessState(
      this.sessionAuthz.commandOwnerUserId(threadId),
    );
  }

  /** {@link chatAccessState} for a chat whose recorded owner is known. */
  ownerAccessState(owner: string | undefined): AccessState {
    if (owner === undefined || this.options.requireTenantExecutionContext?.())
      return 'stands';
    // First: until this computer's own login is known, a phone the owner is
    // asked about counts as theirs, too.
    if (ownerIsAsked(owner)) return 'waits';
    if (isOperatorOwner(owner)) return 'stands';
    return this.options.accessState?.(owner) ?? 'stands';
  }

  private providerOnRecord(threadId: string): string | undefined {
    return (
      this.sessionReadModel.get(threadId)?.provider ??
      this.options.eventStore?.readSessionByThread(threadId)?.provider
    );
  }

  /** Tells `engineRunRefused` of a refusal; never throws, never waits. */
  private noteEngineRunRefused(readerId: string | undefined): void {
    if (readerId === undefined || !this.options.engineRunRefused) return;
    try {
      this.options.engineRunRefused(readerId);
    } catch {
      // A listener's failure changes nothing about the refusal.
    }
  }

  private stationSessionToolsForStart(
    publicInput: {
      threadId: string;
      metadata?: Record<string, unknown>;
      resumeCursor?: unknown;
    },
    context: Parameters<typeof isInteractivePersonStart>[1] & {
      tenantExecutionContext?: TenantExecutionContext;
    },
    internal:
      | (Parameters<typeof isInteractivePersonStart>[2] & {
          ephemeralSessionVisibility?: unknown;
          conversationIdentity?: { conversationId?: string };
        })
      | undefined,
  ): StationSessionToolsRecord | undefined {
    if (this.options.stationDefaultToolsEnabled?.() !== true) return undefined;
    if (
      context.tenantExecutionContext ||
      this.options.requireTenantExecutionContext?.()
    )
      return undefined;
    if (internal?.ephemeralSessionVisibility) return undefined;
    // #6067 review finding 5: a start an agent caused carries no record,
    // whether it restarts a thread or starts a successor. The resolver
    // withholds the tools from such a start anyway (its owner-attribution
    // refusal); this keeps the record itself off it, so "an agent-started
    // session never has them" holds for the record as well as the delivery.
    // A bound caller that holds the whole Station Control server and acts
    // for the owner is not agent-caused in this sense (`verified-bound`);
    // a chat's default tools never are (`createAgentDispatchActorResolver`).
    if (
      effectiveOwnerAttribution(
        context as Parameters<typeof effectiveOwnerAttribution>[0],
      ) !== undefined
    )
      return undefined;
    const lineage = this.options.eventStore?.conversationForSession(
      publicInput.threadId,
    );
    const identity = internal?.conversationIdentity?.conversationId;
    const own = this.firstStartedRecordOfThread(publicInput.threadId);
    if (own) {
      // The same owner, and never under another conversation's identity.
      // Exact principal equality, as the predecessor branch below: a restart
      // by another principal of the same account gets no record.
      const owner = this.sessionAuthz.sessionOwnerUserId(publicInput.threadId);
      if (owner && context.userId && owner !== context.userId) return undefined;
      if (
        identity !== undefined &&
        lineage !== undefined &&
        identity !== lineage.conversationId
      )
        return undefined;
      return parseStationSessionToolsRecord(
        own.metadata[STATION_SESSION_TOOLS_METADATA_KEY],
      );
    }
    const predecessor = lineage?.predecessorSessionId;
    if (predecessor) {
      const owner = this.sessionAuthz.sessionOwnerUserId(predecessor);
      if (!owner || owner !== context.userId) return undefined;
      // As the sibling inherited records (the Task room binding, the Task
      // brief): only a start made under this conversation's own identity.
      if (identity === undefined || identity !== lineage?.conversationId)
        return undefined;
      return parseStationSessionToolsRecord(
        this.firstStartedMetadataOfThread(predecessor)?.[
          STATION_SESSION_TOOLS_METADATA_KEY
        ],
      );
    }
    if (!isInteractivePersonStart(publicInput, context, internal))
      return undefined;
    return {
      version: 1,
      tools:
        publicInput.metadata?.[STATION_TOOLS_START_PARAMETER_METADATA_KEY] ===
        'none'
          ? 'none'
          : 'orchestration',
    };
  }

  /**
   * #6067: put a started thread's own Station tools record back on a start
   * input rebuilt from stored metadata (recovery, a credential restart),
   * where the reserved keys were removed. The stored first start is the only
   * source: a thread that has one gets exactly its record, or none. A thread
   * with no stored start keeps what `prepareStart` just wrote.
   */
  private withRecordedStationSessionTools<
    T extends { threadId: string; metadata?: Record<string, unknown> },
  >(input: T): T {
    const own = this.firstStartedRecordOfThread(input.threadId);
    if (!own) return input;
    const record = parseStationSessionToolsRecord(
      own.metadata[STATION_SESSION_TOOLS_METADATA_KEY],
    );
    if (record)
      return {
        ...input,
        metadata: {
          ...input.metadata,
          [STATION_SESSION_TOOLS_METADATA_KEY]: record,
        },
      };
    if (input.metadata?.[STATION_SESSION_TOOLS_METADATA_KEY] === undefined)
      return input;
    const { [STATION_SESSION_TOOLS_METADATA_KEY]: _dropped, ...metadata } =
      input.metadata;
    return { ...input, metadata };
  }

  private firstStartedRecordOfThread(
    threadId: string,
  ): { metadata: Record<string, unknown>; provider?: string } | undefined {
    const store = this.options.eventStore;
    for (const method of ['session.started', 'session.configured'] as const) {
      const event = store?.firstEventByMethod(threadId, method);
      const payload = event?.payload as { metadata?: unknown } | undefined;
      if (payload?.metadata && typeof payload.metadata === 'object')
        return {
          metadata: payload.metadata as Record<string, unknown>,
          ...(typeof event?.provider === 'string'
            ? { provider: event.provider }
            : {}),
        };
    }
    return undefined;
  }

  async hasReadableSession(
    threadId: string,
    authority: SessionReadScope,
  ): Promise<boolean> {
    this.initialize();
    let persisted = this.options.eventStore?.readSessionByThread(threadId);
    let loaded = this.sessionReadModel.get(threadId);
    if (!persisted && !loaded) {
      await this.listSessions(INTERNAL_SESSION_READ_SCOPE);
      persisted = this.options.eventStore?.readSessionByThread(threadId);
      loaded = this.sessionReadModel.get(threadId);
    }
    if (persisted)
      this.sessionAuthz.hydratePersistedTenantContexts([persisted]);
    return (
      Boolean(persisted || loaded) &&
      this.sessionAuthz.canReadSession(threadId, authority)
    );
  }

  /**
   * The engine's durability profile; with `threadId`, that session's. A
   * session its adapter says cannot steer (`canSteerTurn`, e.g. Muse on the
   * `muse exec` fallback) reports no steering, so a client composer offers
   * queueing instead of a steer that `steerTurn` would refuse.
   */
  readonly durabilityProfileForProvider = (
    provider: string | undefined,
    threadId?: string,
  ): ProviderDurabilityProfile | undefined => {
    const adapter =
      provider === undefined
        ? undefined
        : this.options.adapterRegistry.get(provider);
    const profile =
      (threadId === undefined
        ? undefined
        : adapter?.sessionDurability?.(threadId)) ??
      readProviderDurabilityProfile(adapter?.metadata);
    if (
      !profile ||
      threadId === undefined ||
      profile.steerPlacement.state === 'none' ||
      adapter?.canSteerTurn?.(threadId) !== false
    )
      return profile;
    return {
      ...profile,
      steerPlacement: {
        state: 'none',
        detail:
          'This session has no live input channel; additional input waits for the next turn.',
      },
    };
  };

  recordPostToolSteer(input: {
    threadId: string;
    turnId: string;
    clientInputId: string;
    payload: {
      message: string;
      clientOrigin?: ClientOrigin;
      authoredBy?: 'person';
    };
  }): void {
    const store = this.options.eventStore;
    const session =
      this.sessionReadModel.get(input.threadId) ??
      store?.readSessionByThread(input.threadId);
    if (!store || !session) throw new Error('Steer history is unavailable.');
    const receipt = { ...input, input: input.payload.message };
    if (!store.claimSteerInput(receipt))
      throw new Error('Steer dispatch is already claimed.');
    if (
      !this.publishCanonicalEvent({
        eventId: `inbox-steer:${input.threadId}:${input.clientInputId}`,
        method: 'turn.started',
        provider: session.provider,
        threadId: input.threadId,
        turnId: input.turnId,
        createdAt: new Date().toISOString(),
        prompt: input.payload.message,
        inputKind: 'steer',
        ...(input.payload.authoredBy === 'person'
          ? { authoredBy: input.payload.authoredBy }
          : {}),
        ...(input.payload.clientOrigin
          ? { clientOrigin: input.payload.clientOrigin }
          : {}),
      })
    )
      throw new Error('Steer history was refused.');
    store.confirmSteerInput(receipt, input.turnId);
  }

  canSteerAtPostToolBoundary(
    threadId: string,
    turnId: string,
    clientOrigin?: ClientOrigin,
  ): boolean {
    return (
      !this.quarantinedThreads.has(threadId) &&
      !this.isDormantSessionThread(threadId) &&
      !this.ranUnconfinedNowConfined(threadId, turnId) &&
      !this.joinsFullAccessWithout(threadId, turnId, { clientOrigin })
    );
  }

  async steerFidelityForThread(
    threadId: string,
  ): Promise<'native' | 'interrupting' | 'emulated' | 'none' | 'pending'> {
    const provider =
      this.threadProviders.get(threadId) ??
      this.sessionReadModel.get(threadId)?.provider ??
      this.options.eventStore?.readSessionByThread(threadId)?.provider;
    const placement = this.durabilityProfileForProvider(
      provider,
      threadId,
    )?.steerPlacement;
    if (
      placement?.state === 'emulated' &&
      placement.boundary === 'engine-defined'
    )
      return 'interrupting';
    return (
      placement?.state ??
      ((!provider || !this.options.adapterRegistry.get(provider)) &&
      (this.startingSessionThreads.has(threadId) ||
        this.materializingSessions.has(threadId))
        ? 'pending'
        : 'none')
    );
  }

  /**
   * #4507: the Task a Session was started for, from the server-written room
   * execution binding (never from start metadata). A continuation uses it to
   * prove a Task-owned worktree belongs to the Session's own Task.
   */
  readTaskRoomExecutionBinding(
    sessionId: string,
  ): { projectId: string; taskId: string } | undefined {
    return this.options.eventStore?.readProjectTaskRoomExecutionBinding(
      sessionId,
    );
  }

  /**
   * A chat a person started becomes the lead of a Task: its current Session
   * is bound to the Task, between two turns (`task-lead-binding.ts`). Starts
   * and stops nothing, and may be asked again: a chat bound to this Task
   * answers `bound`.
   *
   * The caller proves that the person may continue the chat and change the
   * Task: `permission` is asked under the chat's lock, right before a new
   * binding is written, because a wish can wait a long time.
   */
  async bindConversationAsTaskLead(
    input: TaskLeadBindInput,
    permission: () => Promise<TaskLeadPermission>,
  ): Promise<TaskLeadBindResult> {
    this.initialize();
    const store = this.options.eventStore;
    if (!store) return { kind: 'refused', reason: 'chat-unavailable' };
    const boundaries = store.sessionTurnBoundaryAuthority();
    return bindConversationAsTaskLead(
      {
        hosted: () => this.options.requireTenantExecutionContext?.() === true,
        currentSessionId: (id) => this.currentConversationSessionId(id),
        sessionIds: (id) => store.conversationSessionIds(id),
        stationOwned: (id) => {
          const session = store.readSessionByThread(id);
          return (
            session &&
            (session.controlMode ?? 'station-owned') === 'station-owned'
          );
        },
        personsOwn: (id) => {
          const facts = this.sessionDispatchFacts(id);
          return (
            !facts.delegatedChild &&
            this.firstStartedMetadataOfThread(id)?.delegation === undefined &&
            !store
              .conversationSessionIds(id)
              .some((member) => store.readAutomationRuleSessionStart(member)) &&
            recordedTurnDispatchOrigin(
              (store.firstEventByMethod(id, 'turn.started')?.payload ?? {}) as {
                dispatchOrigin?: unknown;
              },
            ) !== 'automation' &&
            this.readConversationForkProvenance(id).forkedFrom?.relation !==
              'side-chat'
          );
        },
        binding: (id) => store.readProjectTaskRoomExecutionBinding(id),
        sharedRoom: (id) => store.isSharedTaskRoomSession(id),
        taskMoving: (scope) => store.isProjectTaskRoomSealed(scope),
        starting: (id) => this.isSessionStartUnderway(id),
        startHeld: (id) => {
          const start = boundaries.heldSessionStart?.(id);
          return start?.kind === 'available' && start.held;
        },
        turnUnconfirmed: (id) => {
          const turns = boundaries.heldTurnStarts?.(id);
          return turns?.kind === 'available' && turns.records.length > 0;
        },
        whenIdle: async (id, operation) => {
          try {
            return {
              value:
                await this.sessionExecutionCoordinator.runLifecycleTransition(
                  id,
                  operation,
                ),
            };
          } catch (error) {
            if (error instanceof SessionLifecycleClaimRefusedError)
              return undefined;
            throw error;
          }
        },
        bind: (bind) => store.bindProjectTaskRoomExecution(bind),
        permission,
      },
      input,
    );
  }

  private taskLeadWishes?: TaskLeadWishes;

  /**
   * Connects the Task store's wishes ("this chat will lead"). Each is tried
   * when its chat's reply ends, before the chat's next turn, and once this
   * Station has settled the turns a restart interrupted.
   */
  bindTaskLeadWishes(ports: TaskLeadWishPorts): void {
    const wishes = new TaskLeadWishes(
      ports,
      (input, permission) => this.bindConversationAsTaskLead(input, permission),
      this.options.logger,
    );
    this.taskLeadWishes = wishes;
    void this.whenInterruptedTurnsRecovered()
      .then(() => wishes.start())
      .catch((error: unknown) =>
        this.options.logger.warn('Waiting Task leads could not be read', {
          error: errorMessage(error),
        }),
      );
  }

  /** Try the chat's wish to lead a Task now, if it has one. */
  settleTaskLeadWish(conversationId: string): Promise<void> {
    return this.taskLeadWishes?.attempt(conversationId) ?? Promise.resolve();
  }

  readDelegatedStallEpisode(threadId: string): string | undefined {
    const progress = this.turnProgress.read(threadId);
    return progress?.progressSilence
      ? JSON.stringify([progress.turnId, progress.progressSilence.detectedAt])
      : undefined;
  }

  readSession(
    threadId: string,
    authority: SessionReadScope,
    options?: { eventMethods: readonly string[]; includeLatestEvent?: boolean },
  ): Promise<OrchestrationSessionDetail | null> {
    return this.readAuthorizedSession(
      threadId,
      authority,
      !options,
      async (_base, loaded, persisted) => {
        const detail = await this.readSessionDetail(
          threadId,
          loaded,
          persisted,
          options,
        );
        return {
          ...detail,
          session: this.summaryForReader(detail.session, authority),
        };
      },
    );
  }

  /**
   * #5739: the named events of one readable Session, and nothing else. For
   * callers that fold a single event kind (a Flow or workflow binding): unlike
   * {@link readSession} it builds no Session summary, skips Session
   * rediscovery, and reads an archived Session in place instead of restoring
   * it. `null` when the Session is absent or the authority cannot read it.
   */
  readSessionEventPayloads(
    threadId: string,
    authority: SessionReadScope,
    eventMethods: readonly string[],
  ): Promise<CanonicalRuntimeEvent[] | null> {
    return this.readAuthorizedSession(threadId, authority, false, async () =>
      eventMethods.length === 0
        ? []
        : (this.options.eventStore?.listEventPayloads(
            threadId,
            eventMethods,
            false,
            true,
          ) ?? []),
    );
  }

  private async readAuthorizedSession<T>(
    threadId: string,
    authority: SessionReadScope,
    refreshDiscovery: boolean,
    project: (
      base: ProviderSession,
      loaded?: ProviderSession,
      persisted?: ProviderSession,
    ) => Promise<T>,
  ): Promise<T | null> {
    this.initialize();
    let persisted = this.options.eventStore?.readSessionByThread(threadId);
    let loaded = this.sessionReadModel.get(threadId);
    if (refreshDiscovery || (!persisted && !loaded)) {
      await this.listSessions(INTERNAL_SESSION_READ_SCOPE);
      persisted = this.options.eventStore?.readSessionByThread(threadId);
      loaded = this.sessionReadModel.get(threadId);
    }
    if (persisted)
      this.sessionAuthz.hydratePersistedTenantContexts([persisted]);
    const base = loaded ?? persisted;
    if (!base || !this.sessionAuthz.canReadSession(threadId, authority))
      return null;
    return project(base, loaded, persisted);
  }

  private async readSessionDetail(
    threadId: string,
    loaded: ProviderSession | undefined,
    persisted: ProviderSession | undefined,
    options?: { eventMethods: readonly string[]; includeLatestEvent?: boolean },
  ): Promise<OrchestrationSessionDetail> {
    this.options.eventStore?.restoreArchivedConversation(threadId);
    // Legacy detail callers keep full replay; fact readers name their methods.
    // The full-detail branch already reads persisted rows: its summary names
    // their host sequences too.
    const fullRows = options
      ? undefined
      : (this.options.eventStore?.listEvents(threadId) ?? []);
    const events = options
      ? (this.options.eventStore?.listEventPayloads(
          threadId,
          options.eventMethods,
          options.includeLatestEvent,
          true,
        ) ?? [])
      : (fullRows ?? []).map((event) => event.payload);
    const summaryRows = options
      ? (this.options.eventStore?.listSessionProjectionEvents(threadId, {
          hydrateAttachments: false,
        }) ?? [])
      : undefined;
    const summaryEvents = summaryRows
      ? summaryRows.map((event) => event.payload)
      : events;

    const latestRecovery = this.recoveryCoordinator?.latestProjection(threadId);
    // #3157: a waiting usage-limit resume says whether the setting would let
    // it run unattended now; the coordinator applies it only at the reset.
    const recovery = latestRecovery
      ? await this.projectRecovery(latestRecovery, threadId)
      : undefined;
    // See `listSessionReadModel`: a continuation child folds only its own
    // events, which start at the second prompt.
    const conversationFirstPromptedTurn =
      this.options.eventStore?.conversationRootFirstPromptedTurn(
        threadId,
        options === undefined,
      )?.payload;
    const conversationActivity =
      this.conversationActivity?.readForThread(threadId);
    const conversationDraftFacts =
      this.options.eventStore?.conversationDraftFacts(threadId);
    return {
      session: buildOrchestrationSessionSummary({
        readOwnedWork: this.readOwnedWork,
        readDurabilityProfile: this.durabilityProfileForProvider,
        persisted,
        loaded,
        events: summaryEvents,
        ...(summaryRows || fullRows
          ? { eventSequences: eventSequencesOf(summaryRows ?? fullRows ?? []) }
          : {}),
        eventCount: this.options.eventStore?.countEventsByThread(threadId) ?? 0,
        ...(conversationDraftFacts ? { conversationDraftFacts } : {}),
        ...conversationNameOption(this.options.eventStore, threadId),
        turnProgress: this.turnProgress.read(threadId),
        engineStartWait: this.engineStartWaits.get(threadId)?.observation,
        readChildWork: this.readChildWork,
        ...(conversationActivity ? { conversationActivity } : {}),
        ...(conversationFirstPromptedTurn
          ? { conversationFirstPromptedTurn }
          : {}),
        answerability: this.observeAnswerability(
          threadId,
          (loaded ?? persisted)?.provider,
          new Date().toISOString(),
        ),
      }),
      events,
      ...(recovery ? { recovery } : {}),
    };
  }

  private readTurnInstructionContext(threadId: string) {
    return this.readAuthorizedSession(
      threadId,
      INTERNAL_SESSION_READ_SCOPE,
      true,
      async (session) => {
        const events =
          this.options.eventStore?.listTurnInstructionInputs(threadId) ?? [];
        const recoveryAndActivity = this.readTurnRecoveryAndActivity(threadId);
        if (recoveryAndActivity) await recoveryAndActivity;
        this.readChildWork(threadId, session.provider);
        return { provider: session.provider, events };
      },
    );
  }

  private readTurnRecoveryAndActivity(threadId: string): void | Promise<void> {
    const recovery = this.recoveryCoordinator?.latestProjection(threadId);
    if (recovery) {
      return this.projectRecovery(recovery, threadId).then(() => {
        this.conversationActivity?.readForThread(threadId);
      });
    }
    this.conversationActivity?.readForThread(threadId);
  }

  private readTurnStartLifecycle(
    threadId: string,
  ): Promise<SessionLifecycleState | null> {
    return this.readAuthorizedSession(
      threadId,
      INTERNAL_SESSION_READ_SCOPE,
      true,
      async (session) => {
        const events =
          this.options.eventStore?.listSessionLifecycleInputs(threadId) ?? [];
        const recoveryAndActivity = this.readTurnRecoveryAndActivity(threadId);
        if (recoveryAndActivity) await recoveryAndActivity;
        // Owned work can make the summary report running. Its ownLifecycleState
        // still comes from this same fold of the thread's log.
        const { lifecycleState } = projectSessionLifecycle({
          session,
          events: withoutCompletedTurnRecovery(events),
        });
        this.readChildWork(threadId, session.provider);
        return lifecycleState;
      },
    );
  }

  private async projectRecovery(
    latest: ConnectionRecoveryProjection,
    threadId: string,
  ): Promise<ConnectionRecoveryProjection> {
    return latest.usageLimit && latest.outcome === 'armed'
      ? await this.withUsageLimitAutoResume(latest, threadId)
      : latest;
  }

  /**
   * #3157: the chat banner's own read of a Session's usage-limit recovery,
   * without the Session's whole event list. `null` when the latest recovery
   * for the Session is not a usage-limit stop. The caller authorizes the read.
   */
  async readUsageLimitRecovery(
    threadId: string,
  ): Promise<ConnectionRecoveryProjection | null> {
    this.initialize();
    const latest = this.recoveryCoordinator?.latestProjection(threadId);
    return latest?.usageLimit
      ? await this.projectRecovery(latest, threadId)
      : null;
  }

  /**
   * The profiles a waiting usage-limit stop can be continued on ("Continue
   * on <label>"). A separate read from the banner's, because it lists this
   * Station's accounts: its route takes the credential-management tier. A
   * hosted Station offers none (a tenant's Session must not switch a shared
   * connection's account), and an unreadable list offers none.
   */
  async readUsageLimitContinueOn(
    threadId: string,
  ): Promise<UsageLimitContinueOnOptions> {
    this.initialize();
    const none: UsageLimitContinueOnOptions = { profiles: [] };
    const list =
      this.options.credentialProfileRecoveryAdapter?.listContinueOnProfiles;
    if (
      !list ||
      !this.credentialRecovery ||
      // Blocked admission: no profile can be staged until it reconciles.
      this.credentialRecovery.admission() !== undefined ||
      this.options.requireTenantExecutionContext?.() === true
    )
      return none;
    const projection = this.recoveryCoordinator?.latestProjection(threadId);
    const stopId = this.recoveryCoordinator?.usageLimitStopId(threadId);
    if (
      !stopId ||
      !projection?.usageLimit ||
      projection.scope !== 'account' ||
      (projection.outcome !== 'armed' && projection.outcome !== 'manual')
    )
      return none;
    const provider =
      this.options.eventStore?.readSessionByThread(threadId)?.provider;
    if (!provider) return none;
    try {
      const profiles = await list(provider);
      return profiles.length > 0 ? { stopId, profiles } : none;
    } catch {
      return none;
    }
  }

  /**
   * #3157: the banner's "Resume now" and "Cancel auto-resume". The caller
   * authorizes the mutation. Each answers with what it did and the projection
   * as it stands afterward, so a click on a banner that has since settled
   * reads back the real state instead of acting.
   */
  async actOnUsageLimitRecovery(
    threadId: string,
    action: 'resume' | 'cancel' | 'resume-at-reset' | 'hold' | 'continue-on',
    /**
     * `continue-on` only: the profile chosen and the stop it was offered for
     * (`UsageLimitContinueOnOptions.stopId`).
     */
    continueOn?: { profileRef: string; stopId: string },
  ): Promise<{
    result: UsageLimitRecoveryActionResult;
    recovery: ConnectionRecoveryProjection | null;
  }> {
    this.initialize();
    const coordinator = this.recoveryCoordinator;
    if (action === 'continue-on') {
      // Only a profile this stop is offered now may be chosen.
      const before = await this.readUsageLimitRecovery(threadId);
      const waiting =
        before?.outcome === 'armed' || before?.outcome === 'manual';
      const options = await this.readUsageLimitContinueOn(threadId);
      const offered = options.profiles.some(
        (profile) => profile.ref === continueOn?.profileRef,
      );
      const result: UsageLimitRecoveryActionResult =
        !coordinator || !waiting || !continueOn
          ? { kind: 'not-waiting' }
          : offered
            ? // The coordinator refuses a stop id that is not the waiting stop.
              await coordinator.continueUsageLimitOnProfile(
                threadId,
                continueOn.profileRef,
                continueOn.stopId,
              )
            : { kind: 'not-switched' };
      return { result, recovery: await this.readUsageLimitRecovery(threadId) };
    }
    const result: UsageLimitRecoveryActionResult = coordinator
      ? action === 'resume'
        ? await coordinator.resumeUsageLimitNow(threadId)
        : action === 'cancel'
          ? await coordinator.cancelUsageLimitWaiting(threadId)
          : await coordinator.chooseUsageLimitResume(
              threadId,
              action === 'hold' ? 'hold' : 'resume',
            )
      : { kind: 'not-waiting' };
    return { result, recovery: await this.readUsageLimitRecovery(threadId) };
  }

  /**
   * #3157: an unreadable setting omits `autoResume` rather than failing the
   * session read; the coordinator separately treats it as off.
   */
  private async withUsageLimitAutoResume(
    recovery: ConnectionRecoveryProjection,
    threadId: string,
  ): Promise<ConnectionRecoveryProjection> {
    // A person's choice on this stop decides it in place of the setting.
    const choice = this.recoveryCoordinator?.usageLimitResumeChoice(threadId);
    if (choice)
      return {
        ...recovery,
        autoResume: choice === 'resume',
        autoResumeChoice: choice,
      };
    try {
      return {
        ...recovery,
        autoResume:
          (await this.options.resolveUsageLimitAutoResume?.()) === true,
      };
    } catch {
      return recovery;
    }
  }

  // Conversation lineage/handoff/history forwarders (epic archive#4024,
  // archive#4155): bodies live in ConversationLineage (conversation-lineage.ts).
  // Flat same-named forwarders keep the test Proxy's authority injection
  // (T3) and each body's initialize() latch (T9) exactly as the bodies had.
  async resolveConversationContinuation(
    conversationId: string,
    authority: SessionReadScope,
    requested: {
      provider: EngineId;
      connectionId?: string;
      modelOverride?: string;
      expectedInboxSessionId?: string;
      sameSessionOnly?: true;
    },
  ): Promise<{
    sessionId: string;
    startRequired: boolean;
    resumeCursor?: unknown;
    resumeModel?: string;
    transcriptSeed?: string;
    contextSeed?: import('./conversation-handoff-module.js').ConversationContextSeedPin;
    nativeSourceSessionId?: string;
    nativeResumeBindingKey?: string;
    contextBoundary?: ConversationContextBoundaryProjection;
    coordinatorToolsRestart?: boolean;
  }> {
    this.initialize();
    return this.conversationLineage.resolveConversationContinuation(
      conversationId,
      authority,
      requested,
    );
  }

  /**
   * #4512: what a Session's own record says about whom it works for (Task
   * binding, Station-derived delegated child, its newest non-result turn's
   * origin). Without a store it says nothing unattended.
   */
  sessionDispatchFacts(
    threadId: string,
  ): ReturnType<typeof readSessionDispatchFacts> {
    const store = this.options.eventStore;
    if (!store)
      return {
        taskBound: false,
        delegatedChild: false,
        priorOrigin: () => 'unknown',
      };
    return readSessionDispatchFacts(store, threadId);
  }

  currentConversationSessionId(conversationId: string): string {
    return this.conversationLineage.currentConversationSessionId(
      conversationId,
    );
  }

  /** Whether a failed engine start blocks this chat's next send. */
  async chatStartIsHeld(
    conversationId: string,
    authority: SessionReadScope,
  ): Promise<boolean> {
    return (
      (await this.conversationLineage.heldStartOf(
        conversationId,
        authority,
      )) !== undefined
    );
  }

  /**
   * Sessions a chat moved past in {@link startChatAgain}. Kept in memory: a
   * restarted Station has no stream from an engine an earlier one launched.
   */
  private readonly abandonedStarts = new Set<string>();

  /**
   * A person's "Start again" on a chat whose engine failed to start and may
   * still be running: its next send starts a new Session from Station's own
   * history. An engine Station can still reach is stopped first. Does nothing
   * to a chat that is not blocked this way, or that Station has no record of:
   * nothing says whose that is, and it has no history to go on from.
   */
  async startChatAgain(
    conversationId: string,
    authority: SessionReadScope,
    request: { actorId: string; clientOrigin?: string },
  ): Promise<void> {
    this.initialize();
    if (!this.conversationLineage.isRecorded(conversationId)) return;
    const held = await this.conversationLineage.heldStartOf(
      conversationId,
      authority,
    );
    if (!held) return;
    this.abandonedStarts.add(held);
    for (const adapter of this.options.adapterRegistry.list())
      try {
        if (await adapter.hasSession(held)) await adapter.stopSession(held);
      } catch (error) {
        this.options.logger.warn(
          'The engine of a failed start could not be stopped before starting again',
          { threadId: held, error: errorMessage(error) },
        );
      }
    await this.conversationLineage.continuePastHeldStart(
      conversationId,
      held,
      authority,
      request,
    );
  }

  /** The conversation a successor execution Session continues, if it is one. */
  successorConversationId(sessionId: string): string | undefined {
    return this.conversationLineage.successorConversationId(sessionId);
  }

  /** Every execution Session of a durable conversation, in lineage order. */
  conversationSessionIds(conversationId: string): string[] {
    return this.conversationLineage.conversationSessionIds(conversationId);
  }

  /**
   * The conversation routing sibling of one SSE frame. A `session.started`/
   * `session.configured` frame from the conversation's CURRENT child carries
   * the rebinding the client acts on (unchanged). #2309: turn, tool and
   * terminal frames — and at most one coalesced frame per second per
   * execution child — carry the conversation's activity after that event
   * committed. The SSE route shares the binding across subscribers for one
   * emitted envelope; the activity path uses map reads once a conversation's
   * threads are seeded.
   */
  conversationStreamBinding(event: {
    threadId: string;
    method?: string;
    namespace?: string;
    type?: string;
    force?: boolean;
  }):
    | import('@kontourai/station-contracts/orchestration').OrchestrationConversationStreamBinding
    | undefined {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    )
      return this.conversationActivity?.streamBinding(event);
    const lineage = this.options.eventStore?.conversationForSession(
      event.threadId,
    );
    if (!lineage) return undefined;
    const { conversationId } = lineage;
    const currentSessionId = this.currentConversationSessionId(conversationId);
    if (currentSessionId !== event.threadId) return undefined;
    const activity =
      this.conversationActivity?.readConversation(conversationId);
    return {
      conversationId,
      currentSessionId,
      ...(activity ? { activity } : {}),
    };
  }

  async readCurrentConversationSession(
    conversationId: string,
    authority: SessionReadScope,
  ): Promise<OrchestrationSessionDetail | null> {
    return this.conversationLineage.readCurrentConversationSession(
      conversationId,
      authority,
    );
  }

  reservedConversationHandoff(
    sessionId: string,
  ): ReturnType<ConversationLineage['reservedConversationHandoff']> {
    return this.conversationLineage.reservedConversationHandoff(sessionId);
  }

  async prepareConversationHandoff(
    conversationId: string,
    authority: SessionReadScope,
    target: Parameters<ConversationLineage['prepareConversationHandoff']>[2],
  ): ReturnType<ConversationLineage['prepareConversationHandoff']> {
    this.initialize();
    // #484 correction: an explicit Agent/engine handoff carries no portable
    // offer admission, so a portable-marked source cannot hand off without
    // executing after a withdrawn offer. Refuse BEFORE the lineage reserves
    // any marker — the original history and marker stay intact, and the
    // refusal carries the same closed portable code as every other
    // unadmitted effect. Unmarked legacy conversations pass through.
    const readableSource =
      await this.conversationLineage.readCurrentConversationSession(
        conversationId,
        authority,
      );
    // Leave unauthorized/missing sources to the lineage owner's ordinary
    // refusal; do not disclose their portable mode through a special code.
    const sourceConsent = readableSource
      ? (this.persistedPortableConsentOfThread(conversationId) ??
        this.persistedPortableConsentOfThread(readableSource.session.threadId))
      : undefined;
    if (sourceConsent) throw portableRefusalForUnadmittedThread(sourceConsent);
    return this.conversationLineage.prepareConversationHandoff(
      conversationId,
      authority,
      target,
    );
  }

  async readConversationCarriedHistory(
    conversationId: string,
    authority: SessionReadScope,
  ) {
    this.initialize();
    return readStationHandoffSource(conversationId, authority, {
      store: this.options.eventStore,
      lineage: this.conversationLineage,
      canRead: (id) => this.sessionAuthz.canReadSession(id, authority),
      busy: (id) =>
        this.startsUnderway.has(id) ||
        this.sendTurnsInDispatch.has(id) ||
        this.sessionExecutionCoordinator.hasActiveTurn(id) ||
        this.readFinishedAlertHold(id).length > 0,
      assertPortableConsent: (id) => {
        const consent =
          this.persistedPortableConsentOfThread(conversationId) ??
          this.persistedPortableConsentOfThread(id);
        if (consent) throw portableRefusalForUnadmittedThread(consent);
      },
    });
  }

  /** Read-only delivery lookup; see `ConversationLineage.inspectTurnDelivery`. */
  /**
   * The turn another attempt holds `clientTurnId` for on `threadId`, waited
   * for (bounded, by the deduplicator's own wait). `given-up` when this
   * process's own owner gave the key up after it may have reached the engine
   * (the possible-effect refusal the delivery lookup also gives, never a
   * resend). Only that: a live owner's claim, however old, may still
   * deliver, so its resend stays free to join the turn (#3660). A read fault
   * falls through to `held`, which is safe because a resend meets the same
   * held claim. `held`: still held, or released without sending.
   */
  private async awaitHeldTurnKey(
    threadId: string,
    clientTurnId: string,
    signal?: AbortSignal,
    inputDigest?: string,
  ): Promise<{ kind: 'turn'; turnId: string } | { kind: 'given-up' | 'held' }> {
    const ledger = this.turnDeduplicator;
    if (!ledger) return { kind: 'held' };
    const turnId = await raceWithSignal(
      ledger.awaitResolution({ threadId, clientTurnId, inputDigest }),
      signal,
    ).catch((error) => {
      if (error instanceof ClientTurnInputConflictError) throw error;
      return undefined;
    });
    if (turnId) return { kind: 'turn', turnId };
    let givenUp = false;
    try {
      givenUp = ledger.givenUp({ threadId, clientTurnId });
    } catch {
      givenUp = false;
    }
    return givenUp ? { kind: 'given-up' } : { kind: 'held' };
  }

  /**
   * #3568: join the turn a live claim holds `clientTurnId` for on
   * `sessionId`, as a same-key send meeting that claim in `sendTurn` does:
   * `started` with its turn once it resolves, `indeterminate` when this
   * process gave the key up after a possible effect, else `in-flight`.
   */
  async joinHeldTurnKey(
    sessionId: string,
    clientTurnId: string,
    /** Stops only this wait (the caller went away); nothing is sent either way. */
    signal?: AbortSignal,
    inputDigest?: string,
  ): Promise<
    | { outcome: 'started'; turnId: string }
    | { outcome: 'indeterminate' | 'in-flight' }
  > {
    this.initialize();
    const held = await this.awaitHeldTurnKey(
      sessionId,
      clientTurnId,
      signal,
      inputDigest,
    );
    if (held.kind === 'turn')
      return { outcome: 'started', turnId: held.turnId };
    return {
      outcome: held.kind === 'given-up' ? 'indeterminate' : 'in-flight',
    };
  }

  inspectTurnDelivery(
    conversationId: string,
    clientTurnId: string,
    authority: SessionReadScope,
    inputDigest?: string,
  ): ReturnType<ConversationLineage['inspectTurnDelivery']> {
    this.initialize();
    return this.conversationLineage.inspectTurnDelivery(
      conversationId,
      clientTurnId,
      authority,
      inputDigest,
    );
  }

  readPendingConversationSubmission(
    conversationId: string,
    clientTurnId: string,
    authority: SessionReadScope,
    userId?: string,
  ) {
    this.initialize();
    if (
      this.conversationLineage.inspectTurnDelivery(
        conversationId,
        clientTurnId,
        authority,
      ) === null
    )
      throw new Error('The requested conversation is unavailable.');
    const pending = this.options.eventStore?.readPendingThreadInboxSubmission(
      conversationId,
      clientTurnId,
    );
    // The same owner under an older device id holds it too (`sameOwner`).
    if (
      pending &&
      pending.userId !== userId &&
      !sameOwner(pending.userId, userId)
    )
      throw Object.assign(
        new Error("This message key belongs to someone else's queued message."),
        { code: 'inbox_key_held' },
      );
    if (pending?.retired) throw new ClientTurnInputConflictError();
    return pending;
  }

  async withdrawUnreservedConversationHandoff(
    conversationId: string,
    idempotencyKey: string,
    userId: string,
    authority: SessionReadScope,
  ): Promise<'withdrawn' | 'reserved' | 'unavailable'> {
    this.initialize();
    const store = this.options.eventStore;
    if (!store) return 'unavailable';
    const detail = await this.readCurrentConversationSession(
      conversationId,
      authority,
    );
    if (
      !detail ||
      this.sessionRecordedOwnerId(detail.session.threadId) !== userId
    )
      return 'unavailable';
    return store.withdrawUnreservedConversationHandoff(
      conversationId,
      idempotencyKey,
    )
      ? 'withdrawn'
      : 'reserved';
  }

  async readConversationHandoffStatus(
    conversationId: string,
    idempotencyKey: string,
    authority: SessionReadScope,
    inputDigest?: string,
  ): Promise<ConversationHandoffStatusProjection | null> {
    this.initialize();
    const status = await this.conversationLineage.readConversationHandoffStatus(
      conversationId,
      idempotencyKey,
      authority,
    );
    if (status?.marker && inputDigest !== undefined) {
      this.turnDeduplicator?.inspect({
        threadId: status.marker.sessionId,
        clientTurnId: `handoff:${crypto.createHash('sha256').update(`${conversationId}\0${idempotencyKey}`).digest('hex')}`,
        inputDigest,
      });
    }
    return status;
  }

  async reserveConversationContextBoundary(
    conversationId: string,
    authority: SessionReadScope,
    input: ConversationContextBoundaryRequest & {
      actorId: string;
      clientOrigin?: string;
    },
  ): Promise<ConversationContextBoundaryProjection> {
    this.initialize();
    return this.conversationLineage.reserveConversationContextBoundary(
      conversationId,
      authority,
      input,
    );
  }

  async readConversationContextBoundaryStatus(
    conversationId: string,
    idempotencyKey: string,
    authority: SessionReadScope,
  ): Promise<ConversationContextBoundaryProjection | null> {
    this.initialize();
    return this.conversationLineage.readConversationContextBoundaryStatus(
      conversationId,
      idempotencyKey,
      authority,
    );
  }

  async cancelConversationContextBoundary(
    conversationId: string,
    idempotencyKey: string,
    authority: SessionReadScope,
  ): Promise<ConversationContextBoundaryProjection | null> {
    this.initialize();
    return this.conversationLineage.cancelConversationContextBoundary(
      conversationId,
      idempotencyKey,
      authority,
    );
  }

  claimConversationContextBoundaryColdStart(
    boundaryId: string,
    startCommandId: string,
  ) {
    this.initialize();
    return this.conversationLineage.claimConversationContextBoundaryColdStart(
      boundaryId,
      startCommandId,
    );
  }

  consumeConversationContextBoundary(
    boundaryId: string,
    startCommandId: string,
  ) {
    this.initialize();
    const marker = this.conversationLineage.consumeConversationContextBoundary(
      boundaryId,
      startCommandId,
    );
    // A very fast engine can publish its terminal event before `sendTurn()`
    // returns the accepted identity that consumes this boundary. Re-fold only
    // the successor's durable events in that race; never rewrite their hashes
    // or Task references, only their separately stored provenance sidecars.
    if (marker?.status === 'consumed' && this.options.eventStore) {
      const events = this.options.eventStore
        .listEvents(marker.successorSessionId)
        .map((event) => event.payload);
      for (const envelope of assembleTurnProvenanceEnvelopes(events)) {
        const terminal = events.find(
          (event) =>
            event.turnId === envelope.turnId &&
            event.method === 'turn.completed',
        );
        this.options.eventStore.upsertTurnProvenance({
          ...envelope,
          contextBoundary: {
            state: 'observed',
            value: {
              boundaryId: marker.boundaryId,
              policy: marker.policy,
              priorTranscriptInjected:
                marker.policy === 'continue-from-history',
            },
            observedFrom: terminal
              ? [{ eventId: terminal.eventId, method: terminal.method }]
              : [],
          },
        });
      }
    }
    return marker;
  }

  releaseConversationContextBoundaryFailedClaim(
    boundaryId: string,
    indeterminate = false,
  ) {
    this.initialize();
    return this.conversationLineage.releaseConversationContextBoundaryFailedClaim(
      boundaryId,
      indeterminate,
    );
  }

  /**
   * Station #90 lane D (station #122): the principal a session acts for, from the
   * ownership record only. See `SessionActingPrincipal` for the derivations.
   */
  resolveSessionActingPrincipal(
    threadId: string,
  ): import('./session-authorization.js').SessionActingPrincipal | undefined {
    return this.sessionAuthz.sessionActingPrincipal(threadId);
  }

  /**
   * Owner decision RD-1: whether the work this session runs now was sent
   * without owner standing, so its agent acts for its owner but never with
   * the operator's elevated powers. Narrowed when the session was started
   * from a narrowed turn (delegated or scheduled work keeps the standing it
   * was sent with); otherwise as the work this process admitted last says
   * (set before the engine runs it, so a turn's own record never lags it),
   * or, with none admitted since a restart, as its recorded turn starts
   * say. Fails closed: a reader that throws is narrowed.
   */
  isTurnNarrowed(threadId: string): boolean {
    try {
      if (this.sessionAuthz.sessionActingPrincipal(threadId)?.narrowed)
        return true;
      const live = this.narrowedTurns.get(threadId);
      if (live !== undefined) return live;
      return this.options.eventStore?.turnStandingNarrowed?.(threadId) === true;
    } catch {
      return true;
    }
  }

  /**
   * RD-1: the standing one admitted send carries. A person's own send says
   * it (the server-stamped client origin: a device without owner standing
   * is narrowed, the operator and any other device are not); Station's own
   * send of queued or scheduled work says it through its persisted record
   * (a narrowed internal origin, `verified-narrowed`); any other send of
   * Station's (a retry, a resumed or delegated result, a wake-up) keeps the
   * thread's.
   */
  private dispatchNarrowed(
    threadId: string,
    context:
      | {
          clientOrigin?: ClientOrigin;
          ownerAttribution?: StartOwnerAttribution;
        }
      | undefined,
  ): boolean {
    const actor = context?.clientOrigin?.actor;
    if (
      context?.ownerAttribution === VERIFIED_NARROWED_OWNER_ATTRIBUTION ||
      (actor !== undefined &&
        'standing' in actor &&
        actor.standing === 'narrowed')
    )
      return true;
    if (actor?.kind === 'device') return false;
    if (actor?.kind === 'operator') return false;
    return this.isTurnNarrowed(threadId);
  }

  /**
   * RD-1: words a sender puts into work that is already running (a steer, a
   * steer at a tool boundary, a child's steer) narrow it when that sender is
   * narrowed, before the engine has them; a wider sender never widens it.
   * Kept if the hand-over then fails or stays unclear: too narrow does no
   * harm there.
   */
  narrowRunningTurnFor(
    threadId: string,
    context:
      | {
          clientOrigin?: ClientOrigin;
          ownerAttribution?: StartOwnerAttribution;
        }
      | undefined,
  ): boolean {
    const narrowed = this.dispatchNarrowed(threadId, context);
    if (narrowed) this.narrowedTurns.set(threadId, true);
    return narrowed;
  }

  /**
   * Why the one sending this work may not use full access; `undefined` when
   * they may. A chat's full
   * access applies to a message only if its sender could choose it now, so a
   * choice made at the computer never carries over to a phone without the
   * right. The recorded choice stays as it is. In this order:
   *
   * 1. Work nobody at this Station sent (webhooks, automation rules,
   *    monitors) and senders Station does not know (Discord): never.
   * 2. Station's own send of work a device without owner standing left with it
   *    (`verified-narrowed`, a narrowed internal origin): never.
   * 3. An automation: whoever made the standing choice may still make it.
   * 4. The operator: yes. A device: asked now, by its id, exactly as when it
   *    chooses full access; one without owner standing may hold it by its scope.
   * 5. Any other send of Station's (a retry, a wake-up, a delegated result):
   *    the last sender of a turn here that wasn't Station, asked now; without
   *    one, as 3.
   */
  private fullAccessRefusal(
    threadId: string,
    context:
      | {
          clientOrigin?: ClientOrigin;
          ownerAttribution?: StartOwnerAttribution;
        }
      | undefined,
    dispatchOrigin: TurnDispatchOrigin,
  ): FullAccessRefusal | undefined {
    try {
      const actor = context?.clientOrigin?.actor;
      if (
        context?.ownerAttribution === UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION ||
        actor?.kind === 'unknown'
      )
        return 'outside';
      if (
        context?.ownerAttribution === VERIFIED_NARROWED_OWNER_ATTRIBUTION ||
        (actor?.kind === 'internal' && actor.standing === 'narrowed')
      )
        return 'device';
      if (dispatchOrigin === 'automation')
        return this.standingFullAccessHolds(threadId) ? undefined : 'choice';
      if (actor?.kind === 'operator' || actor?.kind === 'device')
        return this.mayGiveFullAccessNow(actor) ? undefined : 'device';
      return this.lastSenderRefusal(threadId);
    } catch {
      return 'choice';
    }
  }

  /**
   * Whether work from `origin` may use full access now: the operator yes, a
   * device as asked by its id now, anything else no. An edited queued entry
   * asks it of each editor (`inboxEntryClientOrigin`).
   */
  originMayUseFullAccess(origin: ClientOrigin): boolean {
    const actor = origin.actor;
    if (actor.kind !== 'operator' && actor.kind !== 'device') return false;
    return this.mayGiveFullAccessNow(actor);
  }

  private mayGiveFullAccessNow(actor: ClientOriginActor): boolean {
    if (actor.kind === 'operator') return true;
    return (
      actor.kind === 'device' &&
      this.options.isFullAccessGrantorCurrent?.(actor.deviceId) !== false
    );
  }

  /** Rule 5 of {@link fullAccessRefusal}. */
  private lastSenderRefusal(threadId: string): FullAccessRefusal | undefined {
    const store = this.options.eventStore;
    const lineage = store?.conversationForSession(threadId);
    // A chat goes on in a new session at times; its last sender is then in
    // the one before.
    const threads = [
      threadId,
      ...(store && lineage
        ? store
            .conversationSessions(lineage.conversationId)
            .map((session) => session.sessionId)
            .filter((sessionId) => sessionId !== threadId)
            .reverse()
        : []),
    ];
    let last: ClientOriginActor | undefined;
    for (const thread of threads) {
      last = store?.lastSentTurnActor?.(thread);
      if (last) break;
    }
    if (last?.kind === 'unknown') return 'outside';
    if (last) return this.mayGiveFullAccessNow(last) ? undefined : 'device';
    return this.standingFullAccessHolds(threadId) ? undefined : 'choice';
  }

  /** Whether whoever put this chat at full access may still do so. */
  private standingFullAccessHolds(threadId: string): boolean {
    const decision = this.approvalPosture.decision(threadId);
    if (decision?.approvalMode !== 'never')
      return this.readStartConfinementStamp(threadId) === 'host';
    return decision.actor
      ? this.mayGiveFullAccessNow(decision.actor)
      : this.options.unnamedFullAccessIsOwners?.() === true;
  }

  /**
   * Whether the work this session runs now was sent by somebody who may not
   * use full access. After a restart it is asked again from the recorded
   * turns.
   */
  private runsWithoutFullAccess(threadId: string): boolean {
    const live = this.fullAccessRefusedTurns.get(threadId);
    if (live !== undefined) return live;
    try {
      return this.lastSenderRefusal(threadId) !== undefined;
    } catch {
      return true;
    }
  }

  /**
   * The confinement for more of the work a session runs now (a replay, a
   * restart of its engine), and whether that work's sender gave up the full
   * access that stands here.
   */
  private confinementOfRunningWork(threadId: string): {
    confinement: StationConfinement;
    fullAccessRefused: boolean;
  } {
    const standing = this.approvalPosture.standingConfinement(
      threadId,
      this.readStartConfinementStamp(threadId),
    );
    const fullAccessRefused =
      standing === 'host' && this.runsWithoutFullAccess(threadId);
    return {
      confinement: fullAccessRefused ? 'workspace' : standing,
      fullAccessRefused,
    };
  }

  /**
   * The session's current project binding (delegation-scoped first, same
   * precedence `sessionOpenHref`/`resolveNotificationOpenHref` use), read
   * synchronously from the persisted event store + in-memory read model —
   * no adapter I/O (deliberately NOT `listSessionReadModel()`, which polls
   * every registered adapter's `listSessions()`). archive#1284: lets
   * `approval-inbox.ts` attach `projectSlug` to a `request.opened`
   * notification's metadata at delivery time without stalling on adapter
   * calls unrelated to the thread that just opened a request.
   */
  resolveSessionProjectSlug(threadId: string): string | undefined {
    const persisted = this.options.eventStore
      ?.readSessions()
      .find((session) => session.threadId === threadId);
    const loaded = this.sessionReadModel.get(threadId);
    if (!persisted && !loaded) return undefined;
    const events = (
      this.options.eventStore?.listSessionProjectionEvents(threadId) ?? []
    ).map((event) => event.payload);
    // Named by the compiler, not by a sweep: this builds a summary purely to
    // read its project binding and hands nothing to a client, so the
    // observation it must supply is real but never emitted. That is the
    // required member working as designed — every construction site is
    // enumerated, and an internal one costs two map lookups.
    const summary = buildOrchestrationSessionSummary({
      readOwnedWork: this.readOwnedWork,
      readDurabilityProfile: this.durabilityProfileForProvider,
      persisted,
      loaded,
      events,
      answerability: this.observeAnswerability(
        threadId,
        (loaded ?? persisted)?.provider,
        new Date().toISOString(),
      ),
    });
    return summary.delegation?.projectSlug ?? summary.projectSlug;
  }

  /**
   * #6397: the Agent a session represents and, for an execution override, the
   * Agent it runs as. Read from the latest recorded start, so an engine
   * switch keeps the same Agent.
   */
  sessionAgentIds(threadId: string): string[] {
    const metadata = this.readLatestSessionStartMetadata(threadId);
    return [
      ...new Set(
        [metadata?.agentSlug, metadata?.executionAgentId].filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        ),
      ),
    ];
  }

  // Event paging & stream replay forwarders (epic archive#4024, archive#4155):
  // bodies live in SessionEventReads (session-event-reads.ts). Flat
  // same-named forwarders keep the test Proxy's authority injection (T3)
  // and the per-method initialize() latch (T9) exactly as the bodies had.
  inspectInputReplyContext(
    reference: AttentionRequestReference,
    authority: SessionReadScope,
    linkView?: { mayAnswer: boolean },
  ): AttentionInputReplyContext {
    this.initialize();
    const unavailable = (): AttentionInputReplyContext => ({
      state: 'unavailable',
      reference,
    });
    try {
      const persisted = this.options.eventStore?.readSessionByThread(
        reference.threadId,
      );
      if (persisted)
        this.sessionAuthz.hydratePersistedTenantContexts([persisted]);
      const loaded = this.sessionReadModel.get(reference.threadId);
      const session = loaded ?? persisted;
      if (
        !session ||
        !this.sessionAuthz.canReadSession(reference.threadId, authority) ||
        this.quarantinedThreads.has(reference.threadId) ||
        this.isReadOnlyAttachedSession(reference.threadId) ||
        this.isPeerDelegationActivityRecord(reference.threadId)
      )
        return unavailable();
      const adapter = this.options.adapterRegistry.get(session.provider);
      if (!adapter) return unavailable();
      const inputRequest = readCurrentInputRequest(
        this.options.eventStore,
        reference,
        adapter.provider,
        { includeLink: linkView !== undefined },
      );
      if (!inputRequest) return unavailable();
      const linkRequest =
        linkView && inputRequestUrlFromRequestEvent(inputRequest);
      const summary = buildOrchestrationSessionSummary({
        readOwnedWork: this.readOwnedWork,
        readDurabilityProfile: this.durabilityProfileForProvider,
        persisted,
        loaded,
        events:
          this.options.eventStore
            ?.listSessionProjectionEvents(reference.threadId, {
              requestId: reference.requestId,
            })
            .map((event) => event.payload) ?? [],
        answerability: this.observeAnswerability(
          reference.threadId,
          session.provider,
          new Date().toISOString(),
        ),
      });
      if (
        !summary.assignedAgentSlug ||
        !summary.conversationId ||
        summary.answerability?.answerable !== true
      )
        return unavailable();
      const startMetadata = this.readLatestSessionStartMetadata(
        reference.threadId,
      );
      const executionAgentId =
        typeof startMetadata?.executionAgentId === 'string'
          ? agentId(startMetadata.executionAgentId)
          : undefined;
      const expectedDefinitionFingerprint =
        startMetadata?.expectedDefinitionFingerprint;
      if (
        expectedDefinitionFingerprint !== undefined &&
        (!executionAgentId ||
          typeof expectedDefinitionFingerprint !== 'string' ||
          !/^sha256:[0-9a-f]{64}$/.test(expectedDefinitionFingerprint))
      )
        return unavailable();
      return {
        state: 'open',
        reference,
        agentId: summary.assignedAgentSlug,
        ...(executionAgentId ? { executionAgentId } : {}),
        ...(expectedDefinitionFingerprint
          ? { expectedDefinitionFingerprint }
          : {}),
        conversationId: summary.conversationId,
        provider: adapter.provider,
        engineId: engineIdForAdapter(adapter),
        ...((summary.appliedModel ??
        summary.reportedModel ??
        summary.requestedModel)
          ? {
              modelId:
                summary.appliedModel ??
                summary.reportedModel ??
                summary.requestedModel,
            }
          : {}),
        ...(linkRequest
          ? {
              linkRequest: {
                ...linkRequest,
                body: redactInputRequestLinkBody(
                  linkRequest.body,
                  linkView?.mayAnswer === true,
                ),
              },
            }
          : {}),
        capabilities: adapter.metadata.capabilities.filter(
          (capability): capability is 'image-input' | 'file-input' =>
            capability === 'image-input' || capability === 'file-input',
        ),
      };
    } catch {
      return unavailable();
    }
  }

  inspectAttentionRequest(
    reference: AttentionRequestReference,
    authority: SessionReadScope,
  ): AttentionRequestInspection | null {
    this.initialize();
    let persisted: ProviderSession | undefined;
    try {
      persisted = this.options.eventStore?.readSessionByThread(
        reference.threadId,
      );
    } catch {
      return null;
    }
    if (persisted)
      this.sessionAuthz.hydratePersistedTenantContexts([persisted]);
    const session = this.sessionReadModel.get(reference.threadId) ?? persisted;
    if (
      !session ||
      !this.sessionAuthz.canReadSession(reference.threadId, authority)
    )
      return null;
    // Establish the exact bounded record before any additional lifecycle facts.
    const inspected = inspectRequestEvent(
      this.options.eventStore,
      reference,
      session.provider,
    );
    if (inspected.state !== 'open') return inspected;
    let answerability: ReturnType<typeof projectRequestAnswerability>;
    try {
      const events =
        this.options.eventStore
          ?.listSessionProjectionEvents(reference.threadId, {
            requestId: reference.requestId,
          })
          .map((event) => event.payload) ?? [];
      // #3071: the request's own row still reads `request.opened` when its
      // turn was aborted without a resolution being recorded (a log from
      // before recovery wrote one). The same rule the summary and the
      // attention feed apply decides it here, so no surface offers Allow/Deny
      // for a request the others already call settled.
      if (requestIdsSettledByTurnAbort(events).has(reference.requestId))
        return {
          state: 'resolved',
          reference,
          message: REQUEST_SETTLED_BY_TURN_ABORT_MESSAGE,
        };
      answerability = projectRequestAnswerability({
        ...this.observeAnswerability(
          reference.threadId,
          session.provider,
          new Date().toISOString(),
        ),
        lifecycleState: projectSessionLifecycle({
          session,
          events,
        }).lifecycleState,
      });
    } catch {
      return {
        state: 'unavailable',
        reference,
        message: 'This request could not be verified.',
      };
    }
    return {
      ...inspected,
      answerability,
      canRespond:
        answerability.answerable &&
        this.options.adapterRegistry.get(session.provider) !== undefined &&
        !this.quarantinedThreads.has(reference.threadId) &&
        !this.isReadOnlyAttachedSession(reference.threadId) &&
        !this.isPeerDelegationActivityRecord(reference.threadId),
    };
  }

  readRequestOutcome(
    threadId: string,
    requestId: string,
  ): RequestReplayOutcome {
    return this.sessionEventReads.readRequestOutcome(threadId, requestId);
  }

  /**
   * #3071: why a decision on this request must be refused before any adapter
   * sees it, or `undefined` when nothing recorded says so.
   *
   * A request that is already resolved, or that its turn's abort settled,
   * has nothing waiting on an answer. Refusing here, rather than leaving it
   * to whichever adapter holds the thread, is what makes the refusal the
   * same on every engine and with or without `expectedRequestEventId`: an
   * adapter restarted since the request was opened does not know the id at
   * all, and one that still did would be answering for a turn that is gone.
   *
   * A request the log has never heard of, or a store that cannot be read,
   * returns `undefined`: that is not evidence the request ended, and the
   * existing guards and the adapter still decide.
   */
  private settledRequestRefusal(
    threadId: string,
    requestId: string,
  ): string | undefined {
    const eventStore = this.options.eventStore;
    if (!eventStore) return undefined;
    try {
      const current = eventStore.readCurrentRequestEvent(threadId, requestId);
      if (current.state !== 'found') return undefined;
      // A row whose stored method and payload disagree is not evidence of
      // anything; `inspectRequestEvent` reports it unavailable, and that
      // guard keeps the decision.
      const method = current.event.payload.method;
      if (method !== current.event.method) return undefined;
      if (method === 'request.resolved')
        return 'This request has already been resolved.';
      if (method !== 'request.opened') return undefined;
      return requestIdsSettledByTurnAbort(
        eventStore
          .listSessionProjectionEvents(threadId)
          .map((event) => event.payload),
      ).has(requestId)
        ? REQUEST_SETTLED_BY_TURN_ABORT_MESSAGE
        : undefined;
    } catch {
      return undefined;
    }
  }

  async readSessionEventPage(
    threadId: string,
    options: {
      afterSequence: number;
      limit: number;
      authority: SessionReadScope;
    },
  ): Promise<OrchestrationSessionEventPage | null> {
    this.initialize();
    return this.sessionEventReads.readSessionEventPage(threadId, options);
  }

  /** See {@link SessionEventReads.readApprovalContentBinding}. */
  readApprovalContentBinding(
    threadId: string,
    requestId: string,
    authority: SessionReadScope,
  ): ApprovalContentBinding | null {
    this.initialize();
    return this.sessionEventReads.readApprovalContentBinding(
      threadId,
      requestId,
      authority,
    );
  }

  /** See {@link SessionEventReads.readEventContent}. */
  readEventContent(
    threadId: string,
    digest: string,
    authority: SessionReadScope,
  ): { kind: 'string' | 'json'; body: string; bytes: number } | null {
    this.initialize();
    return this.sessionEventReads.readEventContent(threadId, digest, authority);
  }

  async readSessionEventWindow(
    threadId: string,
    options: {
      cursor?: string;
      direction?: 'newest';
      turnLimit: number;
      authority: SessionReadScope;
      signal?: AbortSignal;
    },
  ): Promise<OrchestrationSessionEventWindow | null> {
    this.initialize();
    return windowWithoutStartContext(
      await this.sessionEventReads.readSessionEventWindow(threadId, options),
    );
  }

  async readConversationEventWindow(
    conversationId: string,
    options: {
      cursor?: string;
      direction?: 'newest';
      turnLimit: number;
      authority: SessionReadScope;
      signal?: AbortSignal;
    },
  ): Promise<OrchestrationConversationEventWindow | null> {
    this.initialize();
    return windowWithoutStartContext(
      await this.sessionEventReads.readConversationEventWindow(
        conversationId,
        options,
      ),
    );
  }

  readEventStreamHead(): number {
    this.initialize();
    return this.sessionEventReads.readEventStreamHead();
  }

  readEventStreamEpoch(): string | undefined {
    this.initialize();
    return this.sessionEventReads.readEventStreamEpoch();
  }

  readEventGlobalSequence(eventId: string): number | undefined {
    return this.sessionEventReads.readEventGlobalSequence(eventId);
  }

  readEventStreamReplay(
    afterGlobalSequence: number,
    options: { threadId?: string; limit: number },
    authority: SessionReadScope,
  ): PersistedRuntimeEvent[] {
    this.initialize();
    return this.sessionEventReads.readEventStreamReplay(
      afterGlobalSequence,
      options,
      authority,
    );
  }

  readEventStreamReplayPage(
    afterGlobalSequence: number,
    options: { threadId?: string; through: number },
    authority: SessionReadScope,
  ): { events: PersistedRuntimeEvent[]; scannedThrough: number } {
    this.initialize();
    return this.sessionEventReads.readEventStreamReplayPage(
      afterGlobalSequence,
      options,
      authority,
    );
  }

  readEventStreamReplayPlan(
    afterGlobalSequence: number,
    options: { threadId?: string; limit: number; maxSerializedBytes: number },
    authority: SessionReadScope,
  ): { count: number; fitsBudget: boolean } {
    this.initialize();
    return this.sessionEventReads.readEventStreamReplayPlan(
      afterGlobalSequence,
      options,
      authority,
    );
  }

  /**
   * Project a native-SDK session's persisted events into the canonical
   * conversation-message shape via the shared projection. This is the
   * read/refresh seam so external-agent (Claude/Codex) chats can render through
   * the same message shape as ACP/internal — no second copy in the memory store.
   */
  readSessionMessages(
    threadId: string,
    authority: SessionReadScope,
  ): ConversationMessage[] {
    this.initialize();
    return [
      ...this.forkContexts.copiedForSession(threadId, authority),
      ...this.transcriptReads.readSessionMessages(threadId, authority),
    ];
  }

  /**
   * {@link readSessionMessages} for engine-facing transcript seeds, with
   * content stored out of line resolved. UI and history reads keep the
   * reference-bearing projection.
   */
  private readSessionSeedMessages(
    threadId: string,
    authority: SessionReadScope,
  ): ConversationMessage[] {
    this.initialize();
    return [
      ...this.forkContexts.copiedForSession(threadId, authority),
      ...this.transcriptReads.readSessionSeedMessages(threadId, authority),
    ];
  }

  private forkContextOwnerReadable(
    reference: ConversationForkContextReference,
    userId: string | undefined,
    tenantContext: TenantExecutionContext | undefined,
  ): boolean {
    if (!userId) return false;
    if (this.options.requireTenantExecutionContext?.() === true) {
      const tenant =
        this.options.validateRecoveredTenantExecutionContext?.(tenantContext);
      return (
        tenant !== undefined &&
        tenant.tenantId === reference.tenantId &&
        userId === reference.ownerUserId
      );
    }
    if (tenantContext !== undefined || reference.tenantId !== undefined)
      return false;
    return (
      userId === reference.ownerUserId ||
      this.options.personalConversationAccess?.canRead(
        userId,
        reference.ownerUserId,
      ) === true
    );
  }

  private canReadForkContext(
    reference: ConversationForkContextReference,
    scope: SessionReadScope,
  ): boolean {
    if (scope === INTERNAL_SESSION_READ_SCOPE) return true;
    if (
      !isSessionReadAuthority(scope) ||
      (scope.mode === 'hosted') !==
        (this.options.requireTenantExecutionContext?.() === true)
    )
      return false;
    return this.forkContextOwnerReadable(
      reference,
      scope.userId,
      scope.tenantExecutionContext,
    );
  }

  readConversationForkContextForRequest(
    sourceId: string,
    key: string,
    authority: SessionReadAuthority,
  ) {
    this.initialize();
    return this.forkContexts.forRequest(sourceId, key, authority);
  }

  reserveConversationForkContext(
    snapshot: ConversationForkContextSnapshot,
    authority: SessionReadAuthority,
  ) {
    this.initialize();
    return this.forkContexts.reserve(snapshot, authority);
  }

  readConversationForkContextSnapshot(id: string, authority: SessionReadScope) {
    this.initialize();
    return this.forkContexts.snapshot(id, authority);
  }

  publishConversationForkContext(
    event: CanonicalRuntimeEvent,
    digest: string,
    authority: SessionReadAuthority,
  ) {
    this.initialize();
    return this.forkContexts.publish(event, digest, authority);
  }

  readForkConversationTranscript(id: string, authority: SessionReadScope) {
    this.initialize();
    return this.forkContexts.transcript(id, authority);
  }

  /** See `ConversationLineage.readConversationForkSource`. */
  async readConversationForkSource(
    conversationId: string,
    authority: SessionReadScope,
  ): ReturnType<ConversationLineage['readConversationForkSource']> {
    this.initialize();
    return this.conversationLineage.readConversationForkSource(
      conversationId,
      authority,
    );
  }

  readForkConversation(id: string, authority: SessionReadScope) {
    this.initialize();
    const reference = this.forkContexts.reference(id, authority);
    if (reference === undefined || reference === null) return reference;
    const snapshot = this.forkContexts.snapshot(id, authority);
    if (!snapshot) return null;
    return {
      id,
      resourceId: reference.targetAgent,
      userId: reference.ownerUserId,
      title: snapshot.title,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.createdAt,
      metadata: {
        parentConversationId: reference.sourceConversationId,
        branchPointTurnId: snapshot.branchPointTurnId,
        sourceSessionId: snapshot.sourceSessionId,
        continuation: 'replay-seed' as const,
        ...(reference.projectSlug
          ? { projectSlug: reference.projectSlug }
          : {}),
        forkContextDigest: reference.digest,
      },
    };
  }

  prepareInitialConversationForkContext(
    input: {
      conversationId: string;
      agentId: string;
      projectSlug?: string;
      userId?: string;
    },
    authority: SessionReadAuthority,
  ) {
    this.initialize();
    return this.forkContexts.initial(
      input.conversationId,
      input.agentId,
      input.projectSlug,
      input.userId,
      authority,
    );
  }

  assertConversationForkContextEnvironment(
    id: string,
    current: boolean,
    authority: SessionReadAuthority,
  ): void {
    this.initialize();
    const reference = this.forkContexts.reference(id, authority);
    if (reference === null || (reference !== undefined && !current))
      throw new ConversationForkContextError(
        'A saved fork context must activate on its owning Station.',
      );
  }

  async deleteUnstartedConversationForkContext(
    id: string,
    authority: SessionReadScope,
    isCurrent?: () => boolean,
  ): Promise<boolean> {
    this.initialize();
    if (this.startsUnderway.has(id))
      throw new ConversationForkContextError(
        'The fork has a provider start in progress.',
      );
    return this.sessionExecutionCoordinator.runLifecycleTransition(
      id,
      async () => {
        if (this.startsUnderway.has(id))
          throw new ConversationForkContextError(
            'The fork has a provider start in progress.',
          );
        return this.forkContexts.deleteUnstarted(id, authority, isCurrent);
      },
    );
  }

  private assertForkContextAtProviderStart(
    input: ProviderSessionStartInput,
    actor: { userId?: string; tenantExecutionContext?: TenantExecutionContext },
  ): void {
    try {
      this.forkContexts.assertStart(input, actor);
      assertConversationStartSeedStart(this.options.eventStore, input);
    } catch (error) {
      if (
        error instanceof ConversationForkContextError ||
        error instanceof ConversationStartContextError
      )
        throw new SessionStartRefusedError(
          error.message,
          CONVERSATION_CONTEXT_UNAVAILABLE_CODE,
        );
      throw error;
    }
  }

  private assertForkContextAtProviderTurn(
    input: ProviderSendTurnInput,
    actor?: {
      userId?: string;
      tenantExecutionContext?: TenantExecutionContext;
    },
  ): void {
    try {
      this.forkContexts.assertTurnCurrent(input, {
        userId:
          actor?.userId ?? this.sessionAuthz.sessionOwnerUserId(input.threadId),
        tenantExecutionContext:
          actor?.tenantExecutionContext ??
          this.sessionAuthz.tenantContextFor(input.threadId),
      });
      this.conversationLineage.assertHandoffContextAtProviderTurn(input);
      const provider = this.options.eventStore?.readSessionByThread(
        input.threadId,
      )?.provider;
      assertConversationStartSeedTurn(
        this.options.eventStore,
        input,
        this.readLatestSessionStartMetadata(input.threadId),
        provider !== undefined &&
          this.options.adapterRegistry.get(provider)?.metadata.continuity
            ?.resumeIdentity === 'require-match',
      );
    } catch (error) {
      if (
        error instanceof ConversationForkContextError ||
        error instanceof ConversationStartContextError
      )
        throw new ConversationSeedTurnRefusedError(error.message);
      throw error;
    }
  }

  /**
   * Bounded, indexed transcript search for the command palette.  The event
   * store intersects owner/tenant FTS scope terms while selecting rows; this
   * method then reuses the ordinary session predicate as a defence-in-depth
   * check before exposing any excerpt.
   */
  searchSessionMessages(
    query: string,
    authority: SessionReadScope,
    limit = 20,
  ): ReturnType<SessionTranscriptReads['searchSessionMessages']> {
    this.initialize();
    return this.transcriptReads.searchSessionMessages(query, authority, limit);
  }

  /** The message search is still adding what older answers say. */
  olderRepliesPending(): boolean {
    return this.transcriptReadEventStore?.olderRepliesPending() === true;
  }

  /**
   * Compose once after runtime initialization, never as request-time bootstrap.
   * Runtime search routes use this owner. Branded authority remains with this same
   * SessionAuthorization instance; EventStore owns worker shutdown custody.
   */
  createIsolatedTranscriptSearch() {
    if (
      !this.started ||
      this.transcriptSearchStopped ||
      !this.transcriptReadEventStore
    )
      throw new Error(
        'Initialize an EventStore-backed runtime before composing transcript reads',
      );
    if (!this.isolatedTranscriptSearch) {
      this.isolatedTranscriptSource =
        this.transcriptReadEventStore.createIsolatedTranscriptReads();
      this.isolatedTranscriptSearch = this.transcriptReads.createIsolatedSearch(
        this.isolatedTranscriptSource,
        this.sessionAuthz,
        () => !this.transcriptSearchStopped && this.sessionAttachmentSettled,
      );
    }
    return this.isolatedTranscriptSearch;
  }

  /** Narrow failed-initialization cleanup; does not stop providers or discard their work. */
  async retireIsolatedTranscriptSearchAfterFailedInitialization(): Promise<{
    state: 'closed' | 'winding-down' | 'incomplete';
  }> {
    this.transcriptSearchStopped = true;
    this.sessionAuthz.stopTranscriptReads();
    if (this.isolatedTranscriptRetired) return { state: 'closed' };
    if (!this.isolatedTranscriptSearch || !this.isolatedTranscriptSource)
      return { state: 'closed' };
    const result = await this.isolatedTranscriptSearch.close();
    if (result.state !== 'closed') return result;
    this.isolatedTranscriptRetired =
      this.transcriptReadEventStore?.releaseClosedIsolatedTranscriptReads(
        this.isolatedTranscriptSource,
      ) === true;
    return { state: this.isolatedTranscriptRetired ? 'closed' : 'incomplete' };
  }

  /**
   * Fold a native-SDK session's persisted events into engine-agnostic usage
   * totals via the shared reducer (archive#1299). Mirrors
   * `readSessionMessages` exactly — same authorization gate, same event
   * source — so the stats route's memory-store fallback can reuse this one
   * seam instead of re-reading the event store itself.
   */
  readSessionUsage(
    threadId: string,
    authority: SessionReadScope,
  ): SessionUsageAggregate {
    this.initialize();
    return this.transcriptReads.readSessionUsage(threadId, authority);
  }

  /** #3112: a conversation's usage across every Session in its lineage. */
  readConversationUsage(
    conversationId: string,
    authority: SessionReadScope,
  ): LineageUsageAggregate {
    this.initialize();
    return this.transcriptReads.readConversationUsage(
      this.conversationLineage.conversationSessionIds(conversationId),
      authority,
    );
  }

  /**
   * Every persisted session's usage, for lifetime analytics (archive#3245).
   *
   * It is a loop over {@link readSessionUsage} and nothing else: no second
   * reducer, no second scope handling, no direct event access — so the
   * Profile's totals and the conversation stats modal cannot disagree about
   * what an engine reported, and a new engine lights up in both the moment it
   * emits the canonical events.
   *
   * A session that was never configured is skipped: it has no agent or
   * conversation to attribute usage to, and that is the same rule monitoring
   * applies to the same sessions.
   *
   * #373: each thread's fold is cached in the store and refolded only after
   * its events change, so a pass reads what changed since the last one;
   * `rebuild` discards the cache and folds every thread again.
   */
  listSessionUsage(
    authority: SessionReadScope,
    options?: { rebuild?: boolean },
  ): Promise<OrchestrationSessionUsage[]> {
    this.initialize();
    return this.transcriptReads.listSessionUsage(authority, options);
  }

  listDailyUsage(day: string, authority: SessionReadScope) {
    this.initialize();
    return this.transcriptReads.listDailyUsage(day, authority);
  }

  listUsageReceipts(
    authority: SessionReadAuthority,
    stationId: string,
    request: {
      from: string;
      to: string;
      cursor?: string;
      pageSize?: number;
      aggregate?: boolean;
      filter?: import('./event-store.js').UsageReceiptFilter;
    },
  ): {
    receipts: import('@kontourai/station-contracts/usage-rollup').UsageReceipt[];
    nextCursor?: string;
  } {
    this.initialize();
    return this.transcriptReads.listUsageReceipts(
      authority,
      stationId,
      request,
    );
  }

  usageExportOwnerIds(
    authority: SessionReadAuthority,
    scope: import('@kontourai/station-contracts/usage-export').UsageExportScope,
  ) {
    return usageExportOwnerIds(authority, scope, () =>
      this.options.personalConversationAccess?.ownerIds(authority.userId),
    );
  }

  usageExportRevision(): number {
    this.initialize();
    const store = this.options.eventStore;
    if (!store) throw new UsageExportRejected('usage_export_unavailable', 503);
    return store.usageExportRevision();
  }

  readUsageReceiptInvalidations(
    authority: SessionReadAuthority,
    stationId: string,
    request: import('@kontourai/station-contracts/usage-export').UsageInvalidationRequest,
    authorizationContext: string,
  ) {
    this.initialize();
    const store = this.options.eventStore;
    if (!store) throw new UsageExportRejected('usage_export_unavailable', 503);
    return readAuthorizedUsageInvalidations({
      store,
      authority,
      stationId,
      request,
      authorizationContext,
      personalOwnerIds: () =>
        this.options.personalConversationAccess?.ownerIds(authority.userId),
    });
  }

  readUsageReceiptExport(
    authority: SessionReadAuthority,
    stationId: string,
    request: import('@kontourai/station-contracts/usage-export').UsageExportRequest,
    authorizationContext?: string,
    operationalConsent?: import('@kontourai/station-contracts/usage-export').AnalyticsOperationalConsent,
  ) {
    this.initialize();
    const store = this.options.eventStore;
    if (!store) throw new UsageExportRejected('usage_export_unavailable', 503);
    return readAuthorizedUsageExport({
      store,
      authority,
      stationId,
      request,
      authorizationContext,
      ...(operationalConsent ? { operationalConsent } : {}),
      personalOwnerIds: () =>
        this.options.personalConversationAccess?.ownerIds(authority.userId),
    });
  }

  /**
   * One conversation's usage as a tree: its own sessions' receipts, the
   * subagents they reported, and the delegated tasks launched from it, with
   * a roll-up total that says what it leaves out. Each conversation is
   * authorized whole, by {@link canUserReadConversation}; bounded, and
   * refused past its bound (`too-large`) rather than cut.
   */
  readThreadUsageTree(
    conversationId: string,
    authority: SessionReadAuthority,
  ): ThreadUsageTreeReadOutcome {
    this.initialize();
    const eventStore = this.options.eventStore;
    if (!eventStore) return { status: 'not-found' };
    const sessionFor = (threadId: string) =>
      this.sessionReadModel.get(threadId) ??
      eventStore.readSessionByThread(threadId);
    return readThreadUsageTree(
      {
        // Receipts carry a Station id for the cross-Station rollup; the tree
        // reads only this Station's sessions and never returns the id.
        stationId: 'local',
        canReadConversation: (id, scope) =>
          this.canUserReadConversation(id, scope),
        conversationThreadIds: (id) =>
          eventStore.conversationSessions(id).map((entry) => entry.sessionId),
        listUsageReceiptEventsForThreads: (threadIds, limit) =>
          eventStore.listUsageReceiptEventsForThreads(threadIds, limit),
        listChildWorkHistoryForThreads: (threadIds) =>
          eventStore.listChildWorkHistoryForThreads(threadIds),
        listSessionsNamingParents: (parentIds, limit) =>
          eventStore.listSessionsNamingParents(parentIds, limit),
        conversationForThread: (threadId) =>
          eventStore.conversationForSession(threadId)?.conversationId ??
          threadId,
        describeDelegate: (threadId) => {
          const persisted = eventStore.readSessionByThread(threadId);
          const loaded = this.sessionReadModel.get(threadId);
          if (!persisted && !loaded) return undefined;
          const provider = (loaded ?? persisted)?.provider;
          const childProjectionEvents =
            eventStore.listSessionProjectionEvents(threadId);
          const summary = buildOrchestrationSessionSummary({
            readOwnedWork: this.readOwnedWork,
            readDurabilityProfile: this.durabilityProfileForProvider,
            persisted,
            loaded,
            events: childProjectionEvents.map((event) => event.payload),
            eventSequences: eventSequencesOf(childProjectionEvents),
            ...conversationNameOption(eventStore, threadId),
            // Built only to read the delegate's own child-work projection;
            // nothing here is emitted to a client.
            answerability: this.observeAnswerability(
              threadId,
              provider,
              new Date().toISOString(),
            ),
          });
          // A session launched with a delegation context but no task record
          // (an agent messaging another agent) is still a child: project it
          // through the same one mapping, under its own thread as the task.
          const item =
            summary.childWork?.asChild ??
            projectDelegateChildWork({
              ...summary,
              delegation: { taskId: threadId },
            });
          if (!item) return undefined;
          return {
            item,
            ...(provider ? { provider } : {}),
            ...(summary.displayTitle ? { title: summary.displayTitle } : {}),
            pairedStation: summary.delegation?.environmentKind === 'peer',
            stationName: summary.delegation?.environmentName?.trim(),
          };
        },
        describeConversation: (threadIds) => {
          const latest = threadIds.at(-1);
          const provider = latest ? sessionFor(latest)?.provider : undefined;
          const title = eventStore.conversationTitle(threadIds);
          return {
            ...(provider ? { provider } : {}),
            ...(title ? { title } : {}),
          };
        },
      },
      conversationId,
      authority,
    );
  }

  /**
   * The owners whose threads `authority` could read, for narrowing an
   * attachment's candidate threads before {@link canUserReadSession} judges
   * each one. The same owner set transcript search binds, so the two reads
   * cannot disagree about whose conversations are in scope. Not an
   * authorization: `canUserReadSession` stays the final check.
   */
  attachmentCandidateOwnerIds(authority: SessionReadAuthority): string[] {
    return this.readableSessionOwnerIds(authority);
  }

  /**
   * The owner principals whose sessions `authority` may read: its own id,
   * plus (personal mode) every owner of the personal conversation account
   * it belongs to. The same set transcript search binds.
   */
  readableSessionOwnerIds(authority: SessionReadAuthority): string[] {
    this.initialize();
    const constraint = this.sessionAuthz.transcriptOwnerConstraint(authority);
    return [
      ...new Set([constraint.ownerUserId, ...(constraint.ownerUserIds ?? [])]),
    ];
  }

  canUserReadSession(threadId: string, authority: SessionReadScope): boolean {
    this.initialize();
    return this.sessionAuthz.canReadSession(threadId, authority);
  }

  /**
   * Whether this chat has an owner somebody can be asked about. An unknown
   * chat has none, and neither has one an earlier version stored without its
   * owner or under a login name: nobody may read those, so what still waits
   * in them (an approval, a proposed change) is the Station owner's to see.
   */
  sessionHasNamedOwner(threadId: string): boolean {
    const owner = this.sessionRecordedOwnerId(threadId);
    return owner !== undefined && principalKind(owner) !== undefined;
  }

  // Patch comments outlive a request, so a cached owner cannot establish
  // existence after another process deletes the Session.
  hasPersistedSession(threadId: string): boolean {
    return this.options.eventStore?.readSessionByThread(threadId) !== undefined;
  }

  private readonly nativeForkStoredReadVerifier:
    | import('../../security/native-fork-read-admission.js').NativeForkReadAdmissionDomain['verifyForService']
    | undefined;

  /** Classification is not admission, a no-effect witness, or native completion. */
  nativeForkStoredReadRequired(
    targetId: string,
    contextDigest: string,
    authority: SessionReadAuthority,
  ): 'required' | 'not-required' | 'unavailable' {
    const store = this.options.eventStore;
    if (
      !store ||
      !this.started ||
      this.transcriptSearchStopped ||
      !isSessionReadAuthority(authority) ||
      !targetId ||
      targetId.length > 512 ||
      !/^[a-f0-9]{64}$/.test(contextDigest)
    )
      return 'unavailable';
    try {
      const reference = store.conversationForkContextReference(targetId);
      if (
        reference &&
        (reference.state === 'deleted' ||
          reference.digest !== contextDigest ||
          !this.canReadForkContext(reference, authority))
      )
        return 'unavailable';
      const disposition = store.nativeForkStoredReadDisposition(
        targetId,
        reference?.forkEventId,
        contextDigest,
      );
      if (disposition === 'unavailable') return 'unavailable';
      if (disposition === 'native-intent')
        return reference ? 'required' : 'unavailable';
      if (reference?.state === 'ready' && disposition !== 'replay')
        return 'unavailable';
      return 'not-required';
    } catch {
      return 'unavailable';
    }
  }

  /** Stored facts only; no initialization, activity refresh, lifecycle or effect grant. */
  readNativeForkStoredCreation(
    targetId: string,
    contextDigest: string,
    admission: unknown,
  ):
    | {
        kind: 'stored-creation';
        observation: Extract<
          NativeForkCreationObservation,
          { kind: 'verified-creation' }
        >;
        warmCurrent: Extract<
          ReturnType<
            ConversationTurnActivityProjection['readWarmConversations']
          >,
          { kind: 'warm-current' }
        >;
      }
    | { kind: 'unavailable'; reason: string } {
    const verify = this.nativeForkStoredReadVerifier;
    const store = this.options.eventStore;
    if (!verify || !store || !this.started || this.transcriptSearchStopped)
      return { kind: 'unavailable', reason: 'stored-read-not-composed' };
    const sameAuthorization = this.sessionAuthz.captureReadCurrentness();
    try {
      const current = verify(admission);
      if (current.kind !== 'current')
        return { kind: 'unavailable', reason: 'request-not-current' };
      const enclosing = this.nativeForkWarmReadScope;
      if (
        enclosing &&
        (enclosing.refused ||
          enclosing.authority !== current.authority ||
          !enclosing.threadIds.has(targetId) ||
          !enclosing.current())
      ) {
        enclosing.refused = true;
        return { kind: 'unavailable', reason: 'warm-scope-widening-or-stale' };
      }
      // The bounded observation supplies only the current CHILD row, not
      // current tenant bindings for every source/lineage member. Do not
      // substitute cached tenant contexts or scan all Sessions to fill that gap.
      if (
        current.authority.mode !== 'personal' ||
        this.options.requireTenantExecutionContext?.() === true
      )
        return {
          kind: 'unavailable',
          reason: 'affected-tenant-evidence-unavailable',
        };
      if (!this.sessionAuthz.canReadSession(targetId, current.authority))
        return { kind: 'unavailable', reason: 'affected-owner-unavailable' };
      const observation = store.observeCommittedNativeFork(
        targetId,
        contextDigest,
      );
      if (observation.kind !== 'verified-creation')
        return { kind: 'unavailable', reason: 'creation-not-verified' };
      if (observation.currentSession.tenantExecutionContext !== undefined)
        return {
          kind: 'unavailable',
          reason: 'affected-tenant-evidence-unavailable',
        };
      for (const threadId of observation.affected.threadIds) {
        if (
          this.sessionAuthz.tenantContextFor(threadId) !== undefined ||
          !this.sessionAuthz.canReadSession(threadId, current.authority)
        )
          return { kind: 'unavailable', reason: 'affected-owner-unavailable' };
      }
      // Historical eligibility alone does not make an activity cache warm.
      if (
        this.childWork.threadsNeedingHistoricalSeed(
          observation.affected.threadIds,
        ).length > 0
      )
        return {
          kind: 'unavailable',
          reason: 'cold-settled-evidence-budget-missing',
        };
      const isCurrent = () => {
        const value = verify(admission);
        return (
          value.kind === 'current' &&
          value.authority === current.authority &&
          sameAuthorization() &&
          this.started &&
          !this.transcriptSearchStopped
        );
      };
      const warmCurrent = this.readWarmNativeForkActivity(
        observation,
        current.authority,
        isCurrent,
      );
      if (warmCurrent.kind === 'unavailable') return warmCurrent;
      for (const threadId of observation.affected.threadIds) {
        if (!this.sessionAuthz.canReadSession(threadId, current.authority))
          return { kind: 'unavailable', reason: 'affected-owner-unavailable' };
      }
      const latest = verify(admission);
      if (
        latest.kind !== 'current' ||
        latest.authority !== current.authority ||
        !sameAuthorization() ||
        !this.started ||
        this.transcriptSearchStopped
      )
        return { kind: 'unavailable', reason: 'request-not-current' };
      return { kind: 'stored-creation', observation, warmCurrent };
    } catch {
      return {
        kind: 'unavailable',
        reason: 'authoritative-stored-read-unavailable',
      };
    }
  }

  private readWarmNativeForkActivity(
    observation: Extract<
      NativeForkCreationObservation,
      { kind: 'verified-creation' }
    >,
    authority: SessionReadAuthority,
    current: () => boolean,
  ): ReturnType<ConversationTurnActivityProjection['readWarmConversations']> {
    const projection = this.conversationActivity;
    const fork = observation.creation.fork;
    const source = fork.sourceSessionId;
    const child = observation.currentSession.threadId;
    const threads = new Set(observation.affected.threadIds);
    const conversations = new Set(observation.affected.conversationIds);
    // The observation does not carry a general lineage map. Its verified
    // two-conversation/two-thread shape proves only these singleton lineages.
    if (
      !projection ||
      source !== fork.sourceConversationId ||
      source === child ||
      threads.size !== 2 ||
      conversations.size !== 2 ||
      !threads.has(source) ||
      !threads.has(child) ||
      !conversations.has(source) ||
      !conversations.has(child)
    )
      return { kind: 'unavailable', reason: 'warm-lineage-proof-unavailable' };
    const previous = this.nativeForkWarmReadScope;
    if (
      !current() ||
      (previous &&
        (previous.refused ||
          previous.authority !== authority ||
          !previous.current() ||
          [...threads].some((id) => !previous.threadIds.has(id)) ||
          [...conversations].some((id) => !previous.conversationIds.has(id))))
    ) {
      if (previous) previous.refused = true;
      return { kind: 'unavailable', reason: 'warm-scope-widening-or-stale' };
    }
    const active = {
      authority,
      threadIds: threads,
      conversationIds: conversations,
      current,
      refused: false,
    };
    this.nativeForkWarmReadScope = active;
    try {
      const result = projection.readWarmConversations(
        new Map([
          [source, [source]],
          [child, [child]],
        ]),
      );
      return !active.refused && current()
        ? result
        : { kind: 'unavailable', reason: 'request-not-current' };
    } finally {
      this.nativeForkWarmReadScope = previous;
    }
  }

  /**
   * Whether `authority` may read a CONVERSATION — the durable id a chat keeps
   * across Sessions — with the same fail-closed rule the conversation
   * transcript read uses (`readConversationEventWindow`): a conversation with
   * a recorded lineage is readable only when every linked Session is; one
   * without a lineage is a legacy one-Session conversation whose id IS its
   * Session id, unless that id is a child Session of another conversation.
   * Conversation-scoped routes (linked pull requests) asked
   * `canUserReadSession(conversationId)`, which refuses a conversation whose
   * id is not itself a readable Session.
   */
  canUserReadConversation(
    conversationId: string,
    authority: SessionReadScope,
  ): boolean {
    this.initialize();
    const store = this.options.eventStore;
    const lineage = store?.conversationSessions(conversationId) ?? [];
    if (lineage.length > 0)
      return lineage.every((linked) =>
        this.sessionAuthz.canReadSession(linked.sessionId, authority),
      );
    if (store?.conversationForSession(conversationId)) return false;
    return this.sessionAuthz.canReadSession(conversationId, authority);
  }

  /**
   * Whether `authority` may rename this conversation: it is theirs to command,
   * Station runs it, and it runs here. A read-only outside chat, a chat a
   * paired Station runs and a hosted caller are refused. The rename route and
   * every `canRename` answer from this one rule.
   */
  canUserRenameConversation(
    conversationId: string,
    authority: SessionReadAuthority,
    narrowed: boolean,
  ): boolean {
    this.initialize();
    const store = this.options.eventStore;
    return (
      store !== undefined &&
      this.canUserReadConversation(conversationId, authority) &&
      this.canUserRenameSession(
        store.conversationSessions(conversationId).at(-1)?.sessionId ??
          conversationId,
        authority,
        narrowed,
      )
    );
  }

  /** The rename rule for a Session the caller is already shown. */
  canUserRenameSession(
    threadId: string,
    authority: SessionReadAuthority,
    narrowed: boolean,
  ): boolean {
    this.initialize();
    return (
      !isHostedSessionReadAuthority(authority) &&
      !this.isPeerDelegationActivityRecord(threadId) &&
      !this.isReadOnlyAttachedSession(threadId) &&
      this.canUserEndSession(threadId, authority.userId, undefined, narrowed)
    );
  }

  /**
   * Give a conversation the name a person chose, or clear it (`undefined`) so
   * the automatic title shows again, and tell every client that can read it.
   * False when `authority` may not rename it. Returns the title now shown.
   */
  renameConversation(
    conversationId: string,
    name: string | undefined,
    authority: SessionReadAuthority,
    narrowed: boolean,
  ): { title: string } | undefined {
    if (!this.canUserRenameConversation(conversationId, authority, narrowed))
      return undefined;
    const store = this.options.eventStore!;
    store.setConversationName(conversationId, name);
    const threads = store
      .conversationSessions(conversationId)
      .map((linked) => linked.sessionId);
    for (const threadId of threads.length > 0 ? threads : [conversationId])
      this.options.eventBus.emit(
        SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED,
        { threadId },
      );
    return {
      title:
        store.conversationTitle([conversationId, ...threads]) ??
        UNTITLED_CONVERSATION_TITLE,
    };
  }

  /**
   * A forked chat keeps its title in its own record until its first message
   * starts an engine. A name given before then is kept here too, so that
   * start does not lose it.
   */
  nameUnstartedFork(
    conversationId: string,
    name: string,
    authority: SessionReadAuthority,
  ): void {
    this.initialize();
    if (
      !isHostedSessionReadAuthority(authority) &&
      this.forkContexts.reference(conversationId, authority)?.state === 'ready'
    )
      this.options.eventStore?.setConversationName(conversationId, name);
  }

  async setLiveEngineMode(
    threadId: string,
    modeId: string,
    access: { current(): boolean; mayGrantFullAccess(): boolean },
  ) {
    this.initialize();
    const conversationId =
      this.conversationActivity?.conversationIdForThread(threadId);
    const current = () =>
      access.current() &&
      (!conversationId ||
        this.conversationActivity?.currentSessionId(conversationId) ===
          threadId);
    const adapter = this.sessionAdapters.get(threadId);
    if (
      !current() ||
      !adapter?.setLiveEngineMode ||
      !this.isAdapterCurrent(adapter) ||
      this.isReadOnlyAttachedSession(threadId)
    )
      return { state: 'refused', reason: 'session-not-live' } as const;
    return await adapter.setLiveEngineMode(threadId, modeId, {
      ...access,
      current,
    });
  }

  liveSessionGoalAdapter(
    threadId: string,
  ): Pick<ProviderAdapterShape, 'goals'> | undefined {
    this.initialize();
    const adapter = this.sessionAdapters.get(threadId);
    return adapter &&
      this.isAdapterCurrent(adapter) &&
      !this.isReadOnlyAttachedSession(threadId)
      ? adapter
      : undefined;
  }

  /**
   * RD-7: whether the caller may change this Session. Pass `narrowed` for a
   * call from a device paired with limited access, which changes only its
   * own Sessions.
   */
  /**
   * Whether a caller who names `conversationId` may write under it: the
   * change rule (`canChangeSessionForCommand`) for every Session it names,
   * a conversation's linked Sessions included; `unused` when Station knows
   * no Session or conversation by that id. A caller that resolves to nobody
   * may write under none.
   */
  conversationWriteAccess(
    conversationId: string,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
    narrowed: boolean,
  ): 'allowed' | 'refused' | 'unused' {
    this.initialize();
    const store = this.options.eventStore;
    const change = (threadId: string) =>
      userId !== undefined &&
      this.sessionAuthz.canChangeSessionForCommand(
        threadId,
        userId,
        tenantExecutionContext,
        narrowed,
      );
    const lineage = store?.conversationSessions(conversationId) ?? [];
    if (lineage.length > 0)
      return lineage.every((linked) => change(linked.sessionId))
        ? 'allowed'
        : 'refused';
    if (!this.isKnownChat(conversationId)) return 'unused';
    return change(conversationId) ? 'allowed' : 'refused';
  }

  canUserMutateSession(
    threadId: string,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
    narrowed: boolean,
  ): boolean {
    this.initialize();
    return this.sessionAuthz.canChangeSessionForCommand(
      threadId,
      userId,
      tenantExecutionContext,
      narrowed,
    );
  }

  /**
   * Whether this caller may do what ends or tidies up a Session, never starts
   * a turn and never gives the Agent words: stop its work, discard, delete or
   * name it, look at a diff, settle its worktree. The Station's owner may also
   * where they may not write ({@link ownerWritesInSomebodyElses}). A caller
   * that does anything else asks {@link canUserMutateSession}.
   */
  canUserEndSession(
    threadId: string,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
    narrowed: boolean,
  ): boolean {
    this.initialize();
    return this.sessionAuthz.canEndSessionForCommand(
      threadId,
      userId,
      tenantExecutionContext,
      narrowed,
    );
  }

  /** Why the Station's owner may not write in this chat: part is another's. */
  ownerWritesInSomebodyElses(
    threadId: string,
    userId: string | undefined,
  ): boolean {
    this.initialize();
    return this.sessionAuthz.ownerWritesInSomebodyElses(threadId, userId);
  }

  /**
   * Whether this caller may continue (adopt) a Session. One that Station runs
   * follows the change rule. An external engine's lies on the owner's computer,
   * and so may one that Station doesn't know yet: only the owner continues it,
   * and not through a narrowed device. The adoption asks again once it has read
   * the external Sessions.
   */
  canUserAdoptSession(
    threadId: string,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
    narrowed: boolean,
  ): boolean {
    this.initialize();
    const known =
      this.sessionReadModel.get(threadId) ??
      this.options.eventStore?.readSessionByThread(threadId);
    if (
      userId === undefined ||
      this.options.requireTenantExecutionContext?.() ||
      (known && known.controlMode !== 'read-only-attached')
    )
      return this.canUserMutateSession(
        threadId,
        userId,
        tenantExecutionContext,
        narrowed,
      );
    return !heldToProjectRoles(userId) && !narrowed;
  }

  readChildSteerInstructions(
    threadId: string,
    childId: string,
    offset: number,
    limit: number,
  ) {
    return this.options.eventStore?.listChildSteerInstructions(
      threadId,
      childId,
      offset,
      limit,
    );
  }

  /**
   * Presence-subject resolution (body lives in SessionAuthorization —
   * epic archive#4024, archive#4166); the initialize() latch stays here (T9).
   */
  resolveSessionPresenceSubject(
    threadId: string,
  ): OrchestrationStreamPresenceSubject | undefined {
    this.initialize();
    return this.sessionAuthz.resolveSessionPresenceSubject(threadId);
  }

  /**
   * archive#3525: called by `wireTurnCompletionNotifications` before it
   * would otherwise schedule a push for `turnId`'s terminal event. Returns
   * true (and consumes the entry) exactly when `InternalStopSuppression.arm`
   * armed this turn id for an internal-machinery stop — see
   * the Set's doc in internal-stop-suppression.ts for why this is the correctness-bearing
   * check rather than the bounded timer that also clears it.
   */
  consumeInternalStopSuppression(turnId: string): boolean {
    return this.internalStops.consume(turnId);
  }

  /**
   * Why this session's "finished" alert, and its phone card's Done phase,
   * must wait (see `finished-alert-hold.ts`). The facts are the ones the
   * idle park reads (owned sessions, child work, the adapter's open engine
   * work) plus Claude's follow-up-pending observation. The runtime adds a
   * queued inbox follow-up, because the inbox lives outside this service.
   * Empty means nothing holds it.
   */
  readFinishedAlertHold(threadId: string): FinishedAlertHoldReason[] {
    const provider = this.sessionReadModel.get(threadId)?.provider;
    const activity = this.conversationActivity?.readForThread(threadId);
    return finishedAlertHoldReasons({
      ownedWork: this.readOwnedWork(threadId),
      childWork: this.childWork.read(threadId, provider),
      openEngineWork:
        this.sessionAdapters.get(threadId)?.hasOpenEngineWork?.(threadId) ===
        true,
      followUpPending: activity?.runningChildWork?.followUpPending === true,
    });
  }

  /**
   * A Station-delegated child session whose results are delivered back to
   * the conversation that delegated it (#3158's owner record). That parent
   * reports the outcome, so the child's own finish is not announced.
   */
  isDelegatedChildSession(threadId: string): boolean {
    const store = this.options.eventStore;
    if (!store) return false;
    const conversationId =
      store.conversationForSession(threadId)?.conversationId ?? threadId;
    return store.delegationResultStore().owner(conversationId) !== undefined;
  }

  isRuntimeConversation(conversationId: string): boolean {
    this.initialize();
    const store = this.options.eventStore;
    if (!store) return true;
    return Boolean(
      store.readSessionByThread(conversationId) ||
        store.conversationForSession(conversationId) ||
        store.conversationSessions(conversationId).length,
    );
  }

  async readSessionConversation(
    threadId: string,
    authority: SessionReadScope,
  ): ReturnType<ConversationLineage['readSessionConversation']> {
    return this.conversationLineage.readSessionConversation(
      threadId,
      authority,
    );
  }

  /**
   * Exact conversation-open point read.  Unlike history inventory this never
   * pages or derives a candidate from recency: the supplied durable
   * conversation identity is followed only to its lineage current child and
   * projected under the request's one authority.
   */
  async resolveConversationOpen(
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<ConversationOpenResolution | null> {
    this.initialize();
    const fork = this.forkContexts.reference(conversationId, authority);
    if (fork === null) return null;
    if (fork && !this.options.eventStore?.readSessionByThread(conversationId)) {
      if (fork.state !== 'ready') return null;
      const snapshot = this.forkContexts.snapshot(
        conversationId,
        authority,
        true,
      );
      const transcript = this.forkContexts.transcript(
        conversationId,
        authority,
      );
      if (!snapshot || !transcript) return null;
      const starting = this.startsUnderway.has(conversationId);
      return {
        status: 'fork-ready',
        conversation: {
          id: conversationId,
          source: 'store',
          agentSlug: publicAgentIdFromRuntimeKey(fork.targetAgent),
          ...(fork.projectSlug ? { projectSlug: fork.projectSlug } : {}),
          title: snapshot.title,
          createdAt: snapshot.createdAt,
          updatedAt: snapshot.createdAt,
          messageCount: transcript.messages.length,
          mutable: true,
          answerability: { answerable: true },
        },
        transcript: {
          available: true,
          owner: 'fork-context',
          messageCount: transcript.messages.length,
        },
        canContinue: !starting,
        ...(starting ? { continuationPending: true } : {}),
        answerability: { answerable: true },
        recoveryActions: [],
      };
    }
    const currentSessionId = this.currentConversationSessionId(conversationId);
    const detail = await this.readCurrentConversationSession(
      conversationId,
      authority,
    );
    // Read an unstarted reservation through its authorized predecessor.
    // A fresh-context tail reports the reservation separately from execution.
    const freshContextPredecessor =
      detail &&
      !this.sessionReadModel.has(currentSessionId) &&
      this.conversationLineage.freshContextReservationPredecessor(
        conversationId,
        currentSessionId,
      ) === detail.session.threadId
        ? detail.session.threadId
        : undefined;
    const subjectSessionId =
      detail &&
      detail.session.threadId !== currentSessionId &&
      (freshContextPredecessor ||
        detail.session.threadId ===
          this.conversationLineage.plainReservationPredecessor(
            conversationId,
          ) ||
        (!this.sessionReadModel.has(currentSessionId) &&
          detail.session.threadId ===
            this.conversationLineage.unstartedHandoffPredecessor(
              conversationId,
              currentSessionId,
            )))
        ? detail.session.threadId
        : currentSessionId;
    // One whole-history read per open: the conversation query and the
    // resolver both describe the Session `detail` already holds, so they
    // reuse its events instead of each replaying the history again.
    const described =
      detail?.session.threadId === subjectSessionId ? detail : undefined;
    const query = await this.sessionQueries.read(
      { type: 'conversation', threadId: subjectSessionId },
      authority,
      described ? { events: described.events } : undefined,
    );
    if (query.status === 'unavailable') return null;
    if (query.status !== 'found') return null;
    // A direct legacy root may not have a lineage row. A lineage child must
    // still prove it belongs to the requested durable conversation; otherwise
    // an id collision cannot open a foreign Session.
    if (
      query.conversation.id !== conversationId &&
      this.options.eventStore?.conversationForSession(subjectSessionId)
        ?.conversationId !== conversationId
    ) {
      return null;
    }
    const conversation: ConversationListItem = {
      id: conversationId,
      source: 'runtime',
      agentSlug: publicAgentIdFromRuntimeKey(query.conversation.agentSlug),
      ...(query.conversation.projectSlug
        ? { projectSlug: query.conversation.projectSlug }
        : {}),
      title: query.conversation.title,
      createdAt: query.conversation.createdAt,
      updatedAt: query.conversation.updatedAt,
      messageCount: query.conversation.messageCount,
      mutable: false,
      answerability: detail?.session.answerability ?? { answerable: true },
      ...(!freshContextPredecessor && query.conversation.model
        ? { model: query.conversation.model }
        : {}),
      ...(!freshContextPredecessor && query.conversation.acceptedModel
        ? { acceptedModel: query.conversation.acceptedModel }
        : {}),
      ...(query.conversation.environmentId
        ? { environmentId: query.conversation.environmentId }
        : {}),
    };
    if (freshContextPredecessor && described) {
      const messageCount =
        this.forkContexts.copiedForSession(subjectSessionId, authority).length +
        query.messages.length;
      // The authority-bound history read above may have yielded while the tail
      // started, was cancelled, or was replaced.
      if (
        this.sessionReadModel.has(currentSessionId) ||
        this.conversationLineage.freshContextReservationPredecessor(
          conversationId,
          currentSessionId,
        ) !== freshContextPredecessor
      )
        return null;
      const starting = this.startsUnderway.has(currentSessionId);
      return {
        status: 'fresh-context-ready',
        conversation,
        predecessorSessionId: freshContextPredecessor,
        reservedSessionId: currentSessionId,
        transcript: { available: true, owner: 'runtime', messageCount },
        canContinue:
          !starting &&
          described.session.controlMode === 'station-owned' &&
          described.session.hasActiveTurn !== true &&
          described.session.pendingReview !== true,
        ...(starting ? { continuationPending: true } : {}),
        answerability: described.session.answerability,
        recoveryActions: [],
      };
    }
    return this.conversationOpenResolver.resolve({
      conversation,
      authority,
      expectedSessionId: currentSessionId,
      ...(described
        ? {
            prefetched: {
              detail: described,
              // `readSessionMessages`' count: copied fork context plus the
              // Session's own projected transcript, projected once above.
              messageCount:
                this.forkContexts.copiedForSession(subjectSessionId, authority)
                  .length + query.messages.length,
            },
          }
        : {}),
    });
  }

  publishAutomaticDelegationResult(
    row: DelegationResultRow,
    delivery: ConfirmedDelegationDelivery,
    recipientAnchor: boolean,
    markDelivered: () => boolean,
  ): boolean {
    const store = this.options.eventStore;
    const session = store?.readSessionByThread(row.childSessionId);
    if (!store || !session) return false;
    const requestKey = `delegation-result:${row.deliveryId}`;
    if (store.hasEventId(requestKey)) return true;
    const exactRecipient =
      recipientAnchor ||
      store
        .listTurnEventsByMethods(
          delivery.sessionId,
          delivery.turnId,
          ['turn.started'],
          128,
        )
        .some(
          ({ payload }) =>
            payload.clientOrigin?.sender?.requestKey === requestKey,
        );
    const alreadySettled = new Error(
      'Delegation delivery was already settled.',
    );
    try {
      return this.publishCanonicalEvent(
        {
          eventId: requestKey,
          threadId: row.childSessionId,
          provider: session.provider,
          ...(row.childTurnId ? { turnId: row.childTurnId } : {}),
          createdAt: new Date().toISOString(),
          method: 'tool.completed',
          itemId: requestKey,
          toolCallId: requestKey,
          toolName: AUTOMATIC_DELEGATION_TOOL_NAME,
          stationDelivery: {
            sessionId: delivery.sessionId,
            requestKey,
            text: row.text.slice(0, 200),
            ...(exactRecipient ? {} : { recipientAnchor: false }),
          },
          status: 'success',
          output: { success: true, data: { outcome: delivery.outcome } },
        },
        () => {
          if (!markDelivered()) throw alreadySettled;
        },
      );
    } catch (error) {
      if (error === alreadySettled) return true;
      throw error;
    }
  }

  appendConversationFork(event: CanonicalRuntimeEvent): void {
    this.conversationLineage.appendConversationFork(event);
  }

  appendConversationForkIfAbsent(event: CanonicalRuntimeEvent): boolean {
    return this.conversationLineage.appendConversationForkIfAbsent(event);
  }

  /** Pure fold; this intentionally does not initialize or rehydrate anything. */
  readConversationForkProvenance(
    conversationId: string,
    options?: { includeSideChats?: boolean },
  ): {
    forkedFrom?: ConversationForkProvenance;
    forkedTo: ConversationForkProvenance[];
  } {
    return this.conversationLineage.readConversationForkProvenance(
      conversationId,
      options,
    );
  }

  async listSessionConversations(
    agentSlug: string,
    authority: SessionReadScope,
  ): ReturnType<ConversationLineage['listSessionConversations']> {
    return this.conversationLineage.listSessionConversations(
      agentSlug,
      authority,
    );
  }

  async listAllSessionConversations(
    authority: SessionReadScope,
  ): Promise<ConversationListItem[]> {
    this.initialize();
    return this.conversationLineage.listAllSessionConversations(authority);
  }

  async listConversationHistoryPage(
    authority: SessionReadAuthority,
    options: {
      limit: number;
      cursor?: string;
      agentSlug?: string;
      signal?: AbortSignal;
    },
  ): Promise<ConversationHistoryPage> {
    this.initialize();
    return this.conversationLineage.listConversationHistoryPage(
      authority,
      options,
    );
  }

  private async awaitStartedSessionCommit(
    adapter: ProviderAdapterShape,
    session: ProviderSession,
    signal?: AbortSignal,
  ): Promise<void> {
    const pending = this.startedSessionCommits.get(session.threadId);
    if (!pending) return;
    // Preserve consume-time observation for adapters without enqueue notifications.
    await scheduler.yield();
    if (signal?.aborted || !this.isAdapterCurrent(adapter))
      throw new SessionStartIndeterminateError();
    if (pending.committed) return;
    if (pending.failure) throw pending.failure;
    const consumerFailure = this.eventConsumerFailures.get(adapter);
    if (consumerFailure)
      throw new SessionStartIndeterminateError(consumerFailure);
    const blockedAdapter = [...this.observedRetryThreads.keys()].some(
      (thread) => this.sessionAdapters.get(thread) === adapter,
    );
    // Preserve deferred-start adapters that have not announced a session yet.
    if (!pending.eventId && !blockedAdapter) return;
    const deadline =
      (pending.observedAt ?? performance.now()) +
      STARTED_SESSION_COMMIT_BUDGET_MS;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let aborted: (() => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const unavailable = () =>
          new SessionStartIndeterminateError(
            undefined,
            'Session creation may have completed, but session.started was not durably confirmed. Inspect the session before retrying.',
          );
        timeout = setTimeout(
          () => reject(unavailable()),
          Math.max(0, deadline - performance.now()),
        );
        aborted = () => reject(unavailable());
        signal?.addEventListener('abort', aborted, { once: true });
        if (signal?.aborted) aborted();
        pending.promise.then(resolve);
      });
      if (!pending.committed && pending.failure) throw pending.failure;
      if (!pending.committed || !this.isAdapterCurrent(adapter))
        throw new SessionStartIndeterminateError();
    } finally {
      if (timeout) clearTimeout(timeout);
      if (aborted) signal?.removeEventListener('abort', aborted);
    }
  }

  /** Private adapters compose service state into the deep start command. */
  private createSessionCommandImplementation(): SessionCommandImplementation {
    return createSessionCommandModule({
      receiptLedger: {
        initialize: () => this.initialize(),
        recordDispatch: (input) =>
          orchestrationCommandsDispatched.add(1, {
            type: 'startSession',
            provider: input.provider,
          }),
        persist: (receipt) => this.persistReceipt(receipt),
        read: (commandId) =>
          this.options.eventStore?.readCommandReceipt(commandId) ?? null,
        reportUnavailable: ({ phase, error, receipt }) =>
          this.options.logger.warn('Session command receipt is unavailable', {
            phase,
            commandId: receipt.commandId,
            threadId: receipt.threadId,
            error: errorMessage(error),
          }),
      },
      sessionState: {
        boundTenant: (threadId) => this.sessionAuthz.tenantContextFor(threadId),
        recordTenantMismatch: () =>
          tenantExecutionContextOutcomes.add(
            1,
            tenantExecutionContextAttributes({
              operation: 'dispatch',
              source: 'session',
              outcome: 'rejected',
              reason: 'mismatch',
            }),
          ),
        isQuarantined: (threadId) => this.quarantinedThreads.has(threadId),
        isReadOnlyAttached: (threadId) =>
          this.isReadOnlyAttachedSession(threadId),
        recordAttachedMutationRejection: () =>
          attachedSessionMutationRejected.add(1, {
            command_type: 'startSession',
            source: 'attached',
          }),
        canRead: (threadId, userId, tenant) =>
          this.sessionAuthz.canChangeSessionForCommand(
            threadId,
            userId,
            tenant,
          ),
        existing: (threadId) => ({
          adapter: this.sessionAdapters.get(threadId),
          session: this.sessionReadModel.get(threadId),
        }),
        claimStart: (threadId) => {
          if (this.idleRestart) throw new IdleRestartPendingError();
          if (this.startingSessionThreads.has(threadId)) return false;
          this.startingSessionThreads.add(threadId);
          return true;
        },
        releaseStart: (threadId) => {
          this.startingSessionThreads.delete(threadId);
          this.startedSessionCommits.get(threadId)?.stopObserving?.();
          this.startedSessionCommits.delete(threadId);
        },
        attachStarted: async (
          session,
          adapter,
          tenant,
          startInput,
          startedBy,
        ) => {
          if (!this.isAdapterCurrent(adapter))
            throw new Error(
              `${adapter.provider} adapter was replaced while the session was starting.`,
            );
          if (
            startInput.metadata?.[SESSION_VISIBILITY_METADATA_KEY] ===
            'ephemeral'
          ) {
            this.ephemeralSessionThreads.add(session.threadId);
            session.ephemeral = true;
          } else {
            this.ephemeralSessionThreads.delete(session.threadId);
            delete session.ephemeral;
          }
          this.trackSession(session, adapter);
          // Quota routing identity (archive#2354): the selected external
          // connection is command context captured at start, ported here
          // from the pre-refactor startSession case during the shepherd
          // merge — the factory closure is shared across concurrent starts,
          // so the input rides the per-call hook, never a closure variable.
          const startConnectionId =
            typeof startInput.metadata?.connectionId === 'string'
              ? startInput.metadata.connectionId
              : undefined;
          if (startConnectionId) {
            this.sessionConnectionIds.set(session.threadId, startConnectionId);
          }
          if (tenant) {
            this.sessionAuthz.bindTenantContext(session.threadId, tenant);
            session.tenantExecutionContext = tenant;
          }
          // #4480: only a fresh start's own stamp, for its own dispatcher (or
          // an internal start), and only while its `session.started` is
          // still unsettled. See `SessionAuthorization.startOwners`.
          const startOwner = startInput.metadata?.userId;
          if (
            typeof startOwner === 'string' &&
            startOwner &&
            (startedBy === undefined || startedBy === startOwner) &&
            !this.settledStartEvents.has(session.threadId) &&
            !this.options.eventStore?.latestEventByMethod(
              session.threadId,
              'session.started',
            )
          )
            this.sessionAuthz.bindStartOwner(session.threadId, startOwner);
          await this.options.eventStore?.upsertSessionInBackground(session);
        },
      },
      launchPolicy: {
        assertStartAllowed: async (input, context, internal) => {
          if (this.idleRestart) throw new IdleRestartPendingError();
          if (
            this.options.requireTenantExecutionContext?.() &&
            !context.tenantExecutionContext
          )
            throw new Error(
              'Tenant execution context is required for hosted session start.',
            );
          if (
            'credentialProfileRef' in input &&
            input.credentialProfileRef !== undefined &&
            !internal?.credentialProfileApplication
          )
            throw new Error(
              'Credential profile selection is reserved for Station-managed recovery.',
            );
          const lineage = this.options.eventStore?.conversationForSession(
            input.threadId,
          );
          const inheritedBinding =
            lineage?.predecessorSessionId &&
            internal?.conversationIdentity?.conversationId ===
              lineage.conversationId
              ? this.options.eventStore?.readProjectTaskRoomExecutionBinding(
                  lineage.predecessorSessionId,
                )
              : undefined;
          const roomBinding =
            internal?.roomExecutionBinding ?? inheritedBinding;
          if (roomBinding) {
            if (this.options.requireTenantExecutionContext?.())
              throw new Error(
                'Room execution binding is unavailable in hosted mode.',
              );
            const bound =
              await this.options.eventStore?.bindProjectTaskRoomExecution({
                ...roomBinding,
                sessionId: input.threadId,
              });
            if (this.options.requireTenantExecutionContext?.())
              throw new Error(
                'Room execution binding is unavailable in hosted mode.',
              );
            if (bound?.kind !== 'bound')
              throw new Error(
                'Room execution binding is unavailable; the provider was not started.',
              );
          }
        },
        validateReattachAgainstPersisted: (input, session) => {
          // archive#3493 residual 6: the reattach conflicts that need no
          // adapter, checked against the PERSISTED row so a dormant session
          // refuses BEFORE `materializeRestoredSession` spawns its engine.
          // `validateReattach` below still runs after materialisation — the
          // launch-plan acceptance is adapter-dependent — as belt-and-braces.
          // Known divergence between the two seams (fix-round review): this
          // one compares against the persisted `session.model`, while the
          // post-spawn check compares against the POST-materialise model
          // (`startRecoveredOrchestrationSession` sets `nextSession.model =
          // recovered.model ?? session.model`), so an adapter that
          // normalises a model id during start can pass here and still
          // conflict there. Worst case is spawn-then-refuse — the exact
          // pre-fix behaviour, never a wrong acceptance — which is why the
          // divergence is named rather than closed.
          const reattach = normalizeOmittedModelId(input);
          const model = reattach.modelId?.trim();
          if (model && model !== session.model?.trim())
            throw new SessionReattachConflictError('model-change');
          if (Object.keys(input.modelOptions ?? {}).length > 0)
            throw new SessionReattachConflictError(
              'model-options-not-idempotent',
            );
        },
        validateReattach: (input, existing) => {
          assertInheritedDelegationToolPolicy(input.metadata?.delegation);
          assertInheritedDelegationToolPolicy(
            this.firstStartedMetadataOfThread(input.threadId)?.delegation,
          );
          const reattach = normalizeOmittedModelId(input);
          const model = reattach.modelId?.trim();
          if (model) {
            this.modelLaunch.assertAcceptedModelLaunchPlan(
              existing.adapter,
              model,
              reattach.resumeCursor === undefined ? 'start' : 'resume',
              existing.session.model,
            );
            if (model !== existing.session.model?.trim())
              throw new SessionReattachConflictError('model-change');
          }
          if (Object.keys(input.modelOptions ?? {}).length > 0)
            throw new SessionReattachConflictError(
              'model-options-not-idempotent',
            );
        },
        requireAdapter: (provider) => this.requireAdapter(provider),
        materializeRestoredSession: (
          threadId,
          admission,
          receiverAdmission,
          context,
        ) =>
          this.materializeRecoveredSession(
            threadId,
            admission,
            receiverAdmission,
            undefined,
            undefined,
            engineStartAsker(context),
          ),
        // #484 phase A follow-up: the reattach effect's persisted
        // portable-binding read — the service's own event-store authority
        // (consent history + latest binding metadata), never a parallel
        // registry and never the request.
        persistedPortableBinding: {
          consentOfThread: (threadId) =>
            this.persistedPortableConsentOfThread(threadId),
          latestStartedMetadata: (threadId) =>
            this.latestStartedMetadataOfThread(threadId),
        },
        prepareStart: async (postureInput, context, internal, adapter) => {
          assertInheritedDelegationToolPolicy(
            postureInput.metadata?.delegation,
          );
          // #1796: a full-access grant that names no grantor would stamp an
          // unconfined session nothing could revoke. Refused before the
          // start does anything.
          assertAttributedFullAccessGrant(context.fullAccessGrant);
          // #2436: the session starts in the conversation's recorded posture
          // (a continuation child, a handoff, or a pick its first send
          // carried, recorded before this start), else in the defaults
          // (Agent, then Station). Claude's full-access grant exists only at
          // spawn, so this is where it has to be right.
          // #2493: confinement is the caller's own authority (a grant the
          // route minted from the request, never JSON) or a recorded
          // concrete `never`; everything else is `workspace`.
          const delegationLaunch = internal?.delegationLaunch;
          const inheritedHost =
            delegationLaunch?.grant.access === 'full-access' &&
            delegationLaunch.current() &&
            !managedCeilingRefuses('never');
          const attestedStartDelegation =
            internal?.delegationProvenance &&
            (internal.delegationProvenance.provenance === 'caller-derived' ||
              internal.delegationProvenance.provenance ===
                'runtime-attested') &&
            isDeepStrictEqual(
              postureInput.metadata?.delegation,
              internal.delegationProvenance.context,
            )
              ? internal.delegationProvenance.context
              : undefined;
          const startDispatchOrigin: TurnDispatchOrigin =
            isInteractivePersonStart(postureInput, context, internal)
              ? 'interactive'
              : attestedStartDelegation
                ? 'delegation'
                : 'unknown';
          const autopilotActive =
            !managedCeilingRefuses('never') &&
            this.isAutopilotActiveFor(postureInput.threadId, {
              ...(context.userId ? { ownerPrincipalId: context.userId } : {}),
              ...(attestedStartDelegation
                ? { attestedDelegation: attestedStartDelegation }
                : {}),
              dispatchOrigin: startDispatchOrigin,
              startConversationId:
                internal?.conversationIdentity?.conversationId,
            });
          const standingAtStart = inheritedHost
            ? 'host'
            : this.approvalPosture.startConfinement(
                postureInput.threadId,
                context.fullAccessGrant,
              );
          // A chat's recorded full access is not its next sender's: a new
          // session asks for whoever starts it, as each turn does. A start that
          // brings its own permission asks for whoever gave it.
          const startGrantor = isFullAccessGrant(context.fullAccessGrant)
            ? fullAccessGrantor(context.fullAccessGrant)
            : undefined;
          const fullAccessRefused =
            !inheritedHost &&
            standingAtStart === 'host' &&
            (startGrantor
              ? !this.mayGiveFullAccessNow(startGrantor)
              : this.fullAccessRefusal(
                  postureInput.threadId,
                  context,
                  startDispatchOrigin,
                ) !== undefined);
          const confinement = fullAccessRefused ? 'workspace' : standingAtStart;
          const priorApplied = this.approvalPosture.appliedOf(
            postureInput.threadId,
          );
          // A delegated Session starts at the level of the chat that
          // delegated it, above its own Agent's default; never a decision,
          // so it leaves `confinement` above as it is.
          const isolationMode: WorkspaceIsolationMode =
            internal?.foregroundInvocationAdmission?.provisionedWorkspace ||
            readExecutionWorkspaceBinding(internal?.executionWorkspace)
              ? 'worktree'
              : 'shared';
          const inheritedApproval = await this.delegationApprovalDefault(
            postureInput.threadId,
            postureInput.metadata?.delegation,
            internal?.delegationProvenance,
          );
          const startModelOptions = await this.approvalPosture.resolve({
            threadId: postureInput.threadId,
            provider: adapter.provider,
            phase: 'start',
            autopilotActive,
            fullAccessRefused,
            ...(inheritedApproval ? { inherited: inheritedApproval } : {}),
            acpControl: this.acpApprovalControlOfThread(
              postureInput.threadId,
              adapter.provider,
              typeof postureInput.metadata?.connectionId === 'string'
                ? postureInput.metadata.connectionId
                : undefined,
            ),
            ...(typeof postureInput.metadata?.agentSlug === 'string'
              ? { agentSlug: postureInput.metadata.agentSlug }
              : {}),
            ...(internal?.foregroundInvocationAdmission
              ? {
                  capturedAgent: {
                    approvalMode:
                      internal.foregroundInvocationAdmission.agentSpec.execution
                        ?.approvalMode,
                  },
                }
              : {}),
            ...(typeof postureInput.metadata?.projectSlug === 'string'
              ? {
                  project: {
                    projectSlug: postureInput.metadata.projectSlug,
                    ...(context.userId ? { userId: context.userId } : {}),
                    lastUsedApplies: isPersonChatStart(
                      postureInput,
                      context,
                      internal,
                    ),
                  },
                }
              : {}),
            modelOptions: inheritedHost
              ? { ...postureInput.modelOptions, approvalMode: 'never' }
              : postureInput.modelOptions,
            confinement,
          });
          const { modelOptions: _startOptions, ...startWithoutOptions } =
            postureInput;
          const postureApplied: typeof postureInput = startModelOptions
            ? { ...startWithoutOptions, modelOptions: startModelOptions }
            : startWithoutOptions;
          // #5068: a Project's own conversations (not its Tasks, not a
          // delegated Session) run at the Project's coordinator effort, on an
          // engine that takes one, unless this start chose its own.
          const startProjectSlug = postureApplied.metadata?.projectSlug;
          const coordinatorEffort =
            typeof startProjectSlug === 'string' &&
            postureApplied.metadata?.taskId === undefined &&
            postureApplied.metadata?.delegation === undefined &&
            postureApplied.modelOptions?.effort === undefined &&
            projectEffortApplies(adapter.provider)
              ? this.options.projectCoordinatorEffort?.(startProjectSlug)
              : undefined;
          const input: typeof postureInput = coordinatorEffort
            ? {
                ...postureApplied,
                modelOptions: {
                  ...postureApplied.modelOptions,
                  effort: coordinatorEffort,
                },
              }
            : postureApplied;
          // #484 correction: a handoff-reserved child of a portable-marked
          // predecessor starts with no portable admission (the handoff seam
          // carries none), so it refuses here — before cwd resolution and
          // the adapter — instead of executing as an unmarked legacy
          // session after a withdrawn offer. Portable continuation children
          // carry a receiver admission and never match this shape;
          // ordinary legacy handoffs have no marked predecessor.
          if (!internal?.receiverExecutionAdmission) {
            const handoffMarker =
              this.conversationLineage.reservedConversationHandoff(
                input.threadId,
              );
            const predecessorConsent = handoffMarker
              ? this.persistedPortableConsentOfThread(
                  handoffMarker.predecessorSessionId,
                )
              : undefined;
            if (predecessorConsent)
              throw portableRefusalForUnadmittedThread(predecessorConsent);
          }
          if (!internal?.skipModelOptionSupportCheck) {
            const unsupported = this.unsupportedOptionKeysForThread(
              input.threadId,
              adapter.provider,
              input.modelOptions,
              typeof input.metadata?.connectionId === 'string'
                ? input.metadata.connectionId
                : undefined,
            );
            if (unsupported.length > 0)
              throw new Error(
                unsupportedModelOptionError(
                  adapter.provider,
                  unsupported[0],
                  input.threadId,
                ),
              );
          }
          const connectionId =
            typeof input.metadata?.connectionId === 'string'
              ? input.metadata.connectionId
              : undefined;
          const {
            reviewIsolation: _untrustedReviewIsolation,
            confinement: _untrustedConfinement,
            confinementPlan: _untrustedConfinementPlan,
            expectedCredential: _untrustedExpectedCredential,
            ...publicStartInput
          } = input as ProviderSessionStartInput;
          const admittedWorktree =
            internal?.foregroundInvocationAdmission?.provisionedWorkspace ??
            readExecutionWorkspaceBinding(internal?.executionWorkspace);
          const admittedStartWorkspace =
            admittedWorktree ??
            internal?.receiverExecutionAdmission?.admitted ??
            (await this.retainedSessionAdmittedWorkspace(publicStartInput)) ??
            (await this.adoptedChildAdmittedWorkspace(publicStartInput));
          let startInput = await resolveStartSessionCwd(
            normalizeOmittedModelId(
              withoutDispatchCanonicalCwd(
                stripReservedCapabilityMetadata(publicStartInput),
              ),
            ),
            this.options.listProjects,
            this.options.observeCwdShadow,
            // #484 phase A: the receiver admission's server-minted admitted
            // coordinate binds the portable start the same way a
            // provisioned worktree binds a foreground one — so a non-default
            // bound resource path (outside the compat project default) is
            // admitted rather than re-derived, and never forged: the
            // coordinate arrives only via internal options, and the effect
            // closure below verifies the prepared input against it. #3429:
            // an adopted child's successor is admitted to the folder its
            // conversation recorded, re-verified now (see
            // `adoptedChildAdmittedWorkspace`).
            admittedStartWorkspace,
            this.options.resolveProjectSessionDirectory,
            () => this.noProjectChatFolder(publicStartInput.threadId),
            admittedWorktree?.cwd,
            this.resolveStationDefaultWorkspaceIsolation,
          );
          // Station #90 lane D (D5): record the Project's local id beside its
          // slug, from this Station's own project list, never from input.
          startInput = await withSessionLocalProjectId(
            startInput,
            this.options.listProjects,
            admittedStartWorkspace,
            this.options.resolveProjectSessionDirectory,
          );
          startInput = withSessionConfinementRoot(
            startInput,
            this.options.listProjects,
            admittedStartWorkspace,
          );
          // #2873: record the canonical folder a scoped dispatch was
          // admitted into (decided again here, for the directory this start
          // is bound to), or carry forward the one the conversation's
          // previous session recorded for this same folder. Written after
          // the strip above removed any caller-supplied value.
          const admittedDispatchCwd = context.dispatchCwdAdmission
            ? context.dispatchCwdAdmission.recheck(
                ...(await this.dispatchCwdBinding(startInput, internal)),
              )
            : this.inheritedDispatchCanonicalCwd(startInput);
          const dispatchCanonicalCwd = admittedWorktree
            ? canonicalPath(admittedWorktree.cwd)
            : admittedDispatchCwd;
          if (dispatchCanonicalCwd !== undefined) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [DISPATCH_CANONICAL_CWD_METADATA_KEY]: dispatchCanonicalCwd,
              },
            };
          }
          // Station #90 lane D (R1): the one start choke point. A start an
          // unverified agent caused (derived at the HTTP seam, carried in the
          // dispatch context) is marked so it acts for no one.
          const ownerAttribution = effectiveOwnerAttribution(context);
          if (ownerAttribution) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                ...sessionOwnerAttributionMetadata(ownerAttribution),
              },
            };
          }
          // #6067: whether this session has the default orchestration tools,
          // decided here from server facts and written after the
          // reserved-key strip removed any caller-supplied record.
          const stationSessionTools = this.stationSessionToolsForStart(
            postureInput,
            context,
            internal,
          );
          if (stationSessionTools) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [STATION_SESSION_TOOLS_METADATA_KEY]: stationSessionTools,
              },
            };
          }
          // Review finding 6: the `stationTools` start parameter is read
          // above and kept only as that record, so a start with the switch
          // off stores exactly what it stored before the parameter existed.
          if (
            startInput.metadata &&
            Object.hasOwn(
              startInput.metadata,
              STATION_TOOLS_START_PARAMETER_METADATA_KEY,
            )
          ) {
            const {
              [STATION_TOOLS_START_PARAMETER_METADATA_KEY]: _startParameter,
              ...withoutStartParameter
            } = startInput.metadata;
            startInput = { ...startInput, metadata: withoutStartParameter };
          }
          if (internal?.parallelWriterDecision) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [PARALLEL_WRITER_DECISION_METADATA_KEY]:
                  internal.parallelWriterDecision,
              },
            };
          }
          if (internal?.reviewIsolation) {
            startInput = {
              ...startInput,
              reviewIsolation: internal.reviewIsolation,
            };
          }
          // Only the foreground composition may state which account a first
          // send was shown; a body's value was removed above.
          if (internal?.expectedCredential) {
            startInput = {
              ...startInput,
              expectedCredential: internal.expectedCredential,
            };
          }
          // #2493: after the reserved-key strip removed any caller-supplied
          // stamp. The stamp records the CALLER's grant only; a recorded
          // `never` is re-read at every later turn and respawn instead, so a
          // decision that later moves off `never` does not leave a stamp
          // behind it.
          const hostGranted = isFullAccessGrant(context.fullAccessGrant);
          // #1796: beside a `host` stamp, who granted it: the grantor the
          // grant itself names (checked at the top of `prepareStart`), so
          // revoking that device finds this start whichever path carried it.
          const grantor =
            hostGranted && context.fullAccessGrant
              ? (fullAccessGrantor(context.fullAccessGrant) ?? undefined)
              : undefined;
          startInput = {
            ...startInput,
            confinement,
            metadata: {
              ...startInput.metadata,
              ...(delegationLaunch
                ? {
                    [DELEGATION_GRANT_METADATA_KEY]: {
                      grantedVia: 'standing-delegation-grant',
                      grantId: delegationLaunch.grant.id,
                      access: inheritedHost ? 'full-access' : 'confined',
                      scope: delegationLaunch.grant.scope.kind,
                      worktree: delegationLaunch.grant.ownWorktree,
                      egress: 'open',
                      highRiskGitWrites:
                        delegationLaunch.highRiskGitWrites === true,
                      expiry: delegationLaunch.grant.expiry,
                      grantor: delegationLaunch.grant.createdBy,
                    },
                  }
                : {}),
              [STATION_CONFINEMENT_METADATA_KEY]: hostGranted
                ? 'host'
                : 'workspace',
              ...(grantor
                ? { [STATION_CONFINEMENT_GRANTOR_METADATA_KEY]: grantor }
                : {}),
              // Written after the reserved-key strip, from server state
              // only, so a respawn or continuation starts from it again.
              ...(inheritedApproval
                ? {
                    [DELEGATION_APPROVAL_DEFAULT_METADATA_KEY]:
                      inheritedApproval,
                  }
                : {}),
            },
          };
          // #2494: the confinement this start resolves to, from the
          // confinement above and the mode the engine is actually given. A
          // required level with no usable mechanism refuses here, before the
          // engine is touched.
          // The isolation comes from the server-resolved workspace binding
          // (a canonically provisioned or verified owned worktree), never the
          // caller-controlled `metadata.workspaceIsolation`.
          startInput = await this.withConfinement(
            adapter.provider,
            startInput,
            confinement,
            isolationMode,
          );
          if (delegationLaunch?.codexGit) {
            if (
              startInput.confinementPlan?.mechanism !== 'codex-sandbox' ||
              (await this.options.confinedNetworkPolicy?.()) !== undefined
            )
              throw new Error(
                'Delegated Codex coding cannot enforce the configured network restriction.',
              );
            startInput = {
              ...startInput,
              confinementPlan: {
                ...startInput.confinementPlan,
                requiredLevel: 'os-profile',
                delegatedCodexGit: delegationLaunch.codexGit,
              },
            };
          }
          // archive#2821 hardening L3: `stripReservedCapabilityMetadata`
          // above removed `sessionVisibility` from EVERY caller's metadata,
          // trusted or not, because it cannot tell them apart. Only an
          // internal caller that set `ephemeralSessionVisibility` gets it
          // back — the one legitimate writer (the foreground webhook seam,
          // via `startSessionInternal`) re-derives it here rather than
          // relying on it surviving the strip.
          if (internal?.ephemeralSessionVisibility) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [SESSION_VISIBILITY_METADATA_KEY]: 'ephemeral',
              },
            };
          }
          if (internal?.conversationIdentity) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                conversationId: internal.conversationIdentity.conversationId,
                environmentId: internal.conversationIdentity.environmentId,
              },
            };
          }
          // #3323: how the dispatch route came by this start's delegation
          // context, re-stamped after the reserved-key strip removed any
          // caller-supplied value, and only when the start carries exactly
          // the context the route resolved: the stamp travels with that
          // context, so a start with any other context is never stamped.
          if (
            internal?.delegationProvenance &&
            isDeepStrictEqual(
              startInput.metadata?.delegation,
              internal.delegationProvenance.context,
            )
          ) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [DELEGATION_PROVENANCE_METADATA_KEY]:
                  internal.delegationProvenance.provenance,
              },
            };
          }
          // Epic #4003: the dispatch-built Task brief, stamped after the
          // reserved-key strip removed any caller-supplied value, for the
          // first turn to compose (`pendingTaskBrief`).
          const retainedSeed =
            this.options.eventStore?.conversationContextBoundaryForSuccessor(
              startInput.threadId,
            )?.seed;
          const retainedBrief =
            retainedSeed?.kind === 'task-state' &&
            retainedSeed.taskBriefDigest &&
            retainedSeed.mandatoryContextDigest
              ? {
                  digest: retainedSeed.taskBriefDigest,
                  text: retainedSeed.text,
                  mandatoryContextDigest: retainedSeed.mandatoryContextDigest,
                  learningContributions:
                    retainedSeed.learningContributions ?? [],
                  retainedByBoundary: true,
                }
              : undefined;
          if (retainedSeed?.kind === 'task-state' && !retainedBrief)
            throw new ConversationSeedTurnRefusedError(
              'The retained Task state lacks trusted context provenance.',
            );
          const lineage = this.options.eventStore?.conversationForSession(
            startInput.threadId,
          );
          const predecessorMetadata =
            lineage?.predecessorSessionId &&
            internal?.conversationIdentity?.conversationId ===
              lineage.conversationId &&
            this.options.eventStore?.readProjectTaskRoomExecutionBinding(
              startInput.threadId,
            )
              ? this.firstStartedMetadataOfThread(lineage.predecessorSessionId)
              : undefined;
          const carriedBrief = predecessorMetadata
            ? pendingTaskBrief([
                { method: 'session.started', metadata: predecessorMetadata },
              ])
            : undefined;
          const admittedTaskBrief =
            internal?.taskBrief ?? retainedBrief ?? carriedBrief;
          if (admittedTaskBrief) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [TASK_BRIEF_METADATA_KEY]:
                  taskBriefStartRecord(admittedTaskBrief),
              },
            };
          }
          // #5062/#5065: the Project brief and memory index this Session
          // starts from, stamped after the reserved-key strip removed any
          // caller-supplied value, for the first turn to compose
          // (`pendingProjectSessionContext`). Read once, here: an edit
          // reaches new Sessions, never a running one. A successor in the
          // same conversation carries its predecessor's record instead, so
          // a running conversation keeps what it started with.
          // #6583: a benchmark arm's chat starts from its prompt alone.
          const startedTask =
            this.options.eventStore?.readProjectTaskRoomExecutionBinding(
              startInput.threadId,
            )?.taskId;
          // Once others could read, that stays so for the Session itself, for
          // one that takes over from it (another account, a handoff), and for
          // one it delegates to.
          if (
            internal?.readByOthers ||
            this.readByOthers(startInput.threadId) ||
            (lineage?.predecessorSessionId !== undefined &&
              this.readByOthers(lineage.predecessorSessionId)) ||
            this.delegatedFromReadByOthers(
              startInput.threadId,
              startInput.metadata?.delegation,
            ) ||
            (startedTask !== undefined &&
              this.options.taskReadByOthers?.(startedTask))
          )
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [READ_BY_OTHERS_METADATA_KEY]: true,
              },
            };
          const projectContext = internal?.omitProjectSessionContext
            ? undefined
            : await this.projectSessionContextForStart(
                startInput,
                lineage?.predecessorSessionId,
                // The owner every read of this Session compares with: its
                // recorded `metadata.userId` (a Task dispatch carries the
                // owner only there), else the command's.
                typeof startInput.metadata?.userId === 'string'
                  ? startInput.metadata.userId
                  : context.userId,
                context.userId,
              );
          if (projectContext) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [PROJECT_SESSION_CONTEXT_METADATA_KEY]: projectContext,
              },
            };
          }
          // #484 phase A: re-stamp the server-minted portable consent
          // marker after the reserved-key strip (which removed any
          // caller-forged value) so the persisted session binding carries
          // the exact consent identity continuation paths enforce.
          if (internal?.portableExecutionConsent) {
            startInput = {
              ...startInput,
              metadata: {
                ...startInput.metadata,
                [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: {
                  ...internal.portableExecutionConsent,
                },
              },
            };
          }
          if (context.tenantExecutionContext) {
            tenantExecutionContextOutcomes.add(
              1,
              tenantExecutionContextAttributes({
                operation: 'start',
                source: 'request',
                outcome: 'accepted',
                reason: 'none',
              }),
            );
            startInput = {
              ...startInput,
              tenantExecutionContext: context.tenantExecutionContext,
            };
          }
          startInput = this.modelLaunch.withAcceptedModelLaunchPlan(
            adapter,
            startInput,
            startInput.resumeCursor === undefined ? 'start' : 'resume',
            undefined,
            this.modelLaunchFor(adapter, startInput.threadId),
          );
          // An engine that takes only a person's own words starts only from a
          // person's own chat: never a delegation, task dispatch, schedule,
          // automation or review start.
          if (
            adapter.metadata.turnAuthorship === 'person-only' &&
            internal?.personChatStart !== true
          )
            throw new PersonAuthoredTurnRequiredError();
          // Asked here, before anything is prepared, and again where the
          // engine starts.
          this.assertEngineStartAllowed({
            threadId: startInput.threadId,
            provider: adapter.provider,
            askerId: context.userId,
            sentByStation: whoStartsNow(context) === 'station',
            ownerId: engineStartOwner(startInput, context),
            metadata: startInput.metadata,
            stationItself: internal?.stationItself,
          });
          await this.assertNumberIsTheirs(
            [
              startInput.threadId,
              internal?.conversationIdentity?.conversationId,
            ],
            engineStartOwner(startInput, context),
            whoStartsNow(context, internal) === 'person',
          );
          await this.assertAdapterReady(
            adapter,
            connectionId,
            startInput.threadId,
          );
          startInput = await this.modelLaunch.validateConnectedCliModelSelector(
            adapter,
            startInput,
          );
          startInput = await this.resolveSessionAgentForStart(
            startInput,
            internal?.foregroundInvocationAdmission,
          );
          // #3290: before the start boundary, so a definitive refusal (an
          // approval mode the engine's own rules would override) is not
          // recorded as a start that may have happened.
          try {
            await adapter.preflightStart?.(startInput);
          } catch (error) {
            if (!(error instanceof ApprovalGovernanceRefusedError)) throw error;
            throw await this.completeGovernanceRefusal(error, {
              threadId: startInput.threadId,
              agentSlug:
                typeof startInput.metadata?.agentSlug === 'string'
                  ? startInput.metadata.agentSlug
                  : undefined,
              capturedAgent: internal?.foregroundInvocationAdmission
                ? {
                    approvalMode:
                      internal.foregroundInvocationAdmission.agentSpec.execution
                        ?.approvalMode,
                  }
                : undefined,
              prior: priorApplied,
            });
          }
          throwIfAborted(startInput.signal);
          this.assertAdapterCurrent(adapter);
          chatStartGate.add(1, {
            agent_type: chatStartGateAgentType(adapter),
            runtime_type: adapter.provider,
            outcome: 'allowed',
            reason: 'adapter_configured',
          });
          return startInput;
        },
        start: async (adapter, input, context, internal) => {
          assertInheritedDelegationToolPolicy(input.metadata?.delegation);
          const startedAt = performance.now();
          if (this.options.eventStore) {
            let resolve!: () => void;
            const promise = new Promise<void>((accept) => {
              resolve = accept;
            });
            this.startedSessionCommits.set(input.threadId, {
              adapter,
              previousEventId: this.options.eventStore.latestEventByMethod(
                input.threadId,
                'session.started',
              )?.payload.eventId,
              committed: false,
              promise,
              resolve,
            });
          }
          const intent =
            internal?.resourceAdmissionIntent ?? 'interactive_user';
          // #4568: a fresh start has no Session record until it starts, so
          // its wait and its Stop are owned by the caller the server
          // authenticated for this command, never by request input.
          const owner: PendingStartOwner | undefined = context.userId
            ? {
                userId: context.userId,
                ...(context.tenantExecutionContext
                  ? { tenantExecutionContext: context.tenantExecutionContext }
                  : {}),
              }
            : undefined;
          const receiver = internal?.receiverExecutionAdmission;
          const receiverSnapshot = receiver?.admitted
            ? { ...receiver.admitted }
            : undefined;
          const verifyReceiver = () =>
            verifyReceiverStartEffect(
              receiver
                ? {
                    admitted: receiverSnapshot,
                    recheck: receiver.recheck,
                  }
                : undefined,
              {
                threadId: input.threadId,
                cwd: input.cwd,
                projectSlug: input.metadata?.projectSlug,
                consent: portableConsentOfStartedMetadata(input.metadata),
              },
            );
          const cancel =
            intent === 'interactive_user'
              ? this.registerEngineStartCancel(
                  input.threadId,
                  input.signal,
                  owner,
                  { clientTurnId: internal?.pendingStartClientTurnId },
                )
              : undefined;
          const startSignal = cancel?.signal ?? input.signal;
          let session: ProviderSession;
          try {
            const admissionLease = await this.admitObservedEngineStart(
              input.threadId,
              intent,
              startSignal,
              owner,
            );
            try {
              session = await withEngineStartPreparation<ProviderSession>(
                startSignal,
                async (invokeProvider) => {
                  throwIfAborted(startSignal);
                  const invoke = async () => {
                    // Reauthorize the folder before the receiver's final offer recheck.
                    await this.retainedSessionAdmittedWorkspace(input);
                    const localProjectId =
                      input.metadata?.[SESSION_LOCAL_PROJECT_ID_METADATA_KEY];
                    const projectSlug = input.metadata?.projectSlug;
                    if (
                      typeof localProjectId === 'string' &&
                      typeof projectSlug === 'string' &&
                      input.cwd &&
                      !internal?.foregroundInvocationAdmission
                        ?.provisionedWorkspace &&
                      !readExecutionWorkspaceBinding(
                        internal?.executionWorkspace,
                      ) &&
                      !internal?.receiverExecutionAdmission?.admitted &&
                      !input.metadata?.worktree
                    )
                      await this.options.resolveProjectSessionDirectory?.(
                        projectSlug,
                        {
                          localProjectId,
                          cwd: input.cwd,
                        },
                      );
                    const binding = context.dispatchCwdAdmission
                      ? await this.dispatchCwdBinding(input, internal)
                      : undefined;
                    // A canceled detached preparation cannot enter the provider boundary.
                    throwIfAborted(startSignal);
                    return withTenantExecutionContext(
                      context.tenantExecutionContext,
                      () =>
                        this.runEngineSessionStart(
                          {
                            threadId: input.threadId,
                            provider: adapter.provider,
                            askerId: context.userId,
                            sentByStation: whoStartsNow(context) === 'station',
                            ownerId: engineStartOwner(input, context),
                            metadata: input.metadata,
                            stationItself: internal?.stationItself,
                          },
                          () =>
                            withEngineMcpAccountOwner(
                              effectiveOwnerAttribution(context) ||
                                input.metadata?.ownerAttribution ===
                                  'unattributed-agent'
                                ? undefined
                                : context.userId,
                              () => {
                                this.assertForkContextAtProviderStart(
                                  input,
                                  internal?.forkContextRequester ?? context,
                                );
                                internal?.beforeProviderStart?.(input.threadId);
                                if (internal?.delegationLaunch) {
                                  if (!internal.delegationLaunch.current())
                                    throw new Error(
                                      'Delegation grant expired or was revoked before start.',
                                    );
                                  this.activeDelegationGrants.set(
                                    input.threadId,
                                    internal.delegationLaunch,
                                  );
                                  this.options.logger.info?.(
                                    'Delegation grant used',
                                    {
                                      grantId:
                                        internal.delegationLaunch.grant.id,
                                      sessionId: input.threadId,
                                    },
                                  );
                                }
                                verifyReceiver();
                                return invokeProvider(() =>
                                  adapter.startSession(input),
                                );
                              },
                            ),
                          internal?.sessionStartAdmission,
                          input,
                          async () => {
                            await receiver?.recheck();
                            throwIfAborted(startSignal);
                            verifyReceiver();
                            // Refuse before the start boundary records a possible
                            // effect. Turn preparation atomically takes the slot.
                            if (receiverSnapshot)
                              this.options.eventStore?.runnerCapacity.assertAvailable();
                            // #6067: the route's other decisions for this
                            // start, decided again beside the folder check.
                            await context.dispatchCwdAdmission?.confirmStart?.();
                            this.assertDispatchCwdAtSpawn(
                              input,
                              context.dispatchCwdAdmission,
                              binding,
                              Boolean(
                                internal?.foregroundInvocationAdmission
                                  ?.provisionedWorkspace ??
                                  readExecutionWorkspaceBinding(
                                    internal?.executionWorkspace,
                                  ),
                              ),
                            );
                          },
                          startSignal,
                        ),
                    );
                  };
                  return await (internal?.foregroundInvocationAdmission
                    ? internal.foregroundInvocationAdmission.invoke(
                        'start',
                        {
                          threadId: input.threadId,
                          cwd: input.cwd,
                          agentId: input.metadata?.agentSlug,
                          projectSlug: input.metadata?.projectSlug,
                        },
                        invoke,
                      )
                    : invoke());
                },
              );
            } finally {
              admissionLease?.release();
            }
          } finally {
            cancel?.release();
          }
          adapterSessionStartDuration.record(performance.now() - startedAt, {
            provider: adapter.provider,
          });
          return session;
        },
        cleanupFailedStart: async (adapter, threadId) => {
          this.sessionAuthz.settleStartOwner(threadId);
          // Revoke even if provider teardown fails or exceeds its deadline.
          revokeStationControlMcpToken(threadId);
          this.sessionAuthz.forgetTenantContext(threadId);
          try {
            await this.adapterRetirement.runCleanupWithinDeadline(
              () => adapter.stopSession(threadId),
              `${adapter.provider} failed start cleanup`,
            );
          } catch (error) {
            this.options.logger.warn('Failed start session cleanup failed', {
              provider: adapter.provider,
              threadId,
              error: errorMessage(error),
            });
            this.refuseOrphanedFailedStart(adapter, threadId);
            // A current adapter owns unrelated sessions and its shared event stream.
            if (!this.isAdapterCurrent(adapter))
              this.adapterRetirement.retireAfterCleanupFailure(adapter);
            return;
          }
          const tracked = this.sessionReadModel.get(threadId);
          if (tracked)
            this.finalizeStoppedAdapterSessions(
              adapter,
              new Map([[threadId, tracked]]),
              'Session start failed.',
            );
        },
        recordStarted: (adapter, input, context, internal) => {
          this.recordProjectChatStart(input, context, internal);
          this.modelLaunch.recordAcceptedModelLaunchPlan(
            adapter,
            this.modelLaunch.modelLaunchPlanFromInput(input),
            input.resumeCursor === undefined ? 'start' : 'resume',
            this.modelLaunch.modelLaunchRequestedOverrideFromInput(input),
          );
          // #484 phase A follow-up: the SERVICE durably stamps the
          // server-minted portable consent marker as its own
          // `session.configured` event — not via the adapter — so the
          // persisted binding carries the exact consent identity even
          // when the adapter drops or reconstructs `input.metadata` in
          // its own `session.started` publish. Spreads the prepared
          // start metadata (already reserved-stripped and consent
          // re-stamped in `prepareStart`, so no public caller can forge
          // or clear it) so binding keys and project identity ride
          // along. Parallel writer decisions need the same durable start record
          // even when the adapter does not echo the metadata.
          const consent = portableConsentOfStartedMetadata(input.metadata);
          if (consent)
            this.portableConsentByThread.set(input.threadId, consent);
          else this.portableConsentByThread.delete(input.threadId);
          if (consent || internal?.parallelWriterDecision) {
            this.projectAndPublishEvent({
              eventId: crypto.randomUUID(),
              provider: adapter.provider,
              threadId: input.threadId,
              createdAt: new Date().toISOString(),
              method: 'session.configured',
              sessionId: input.threadId,
              ...(input.cwd ? { cwd: input.cwd } : {}),
              metadata: { ...input.metadata },
            });
          }
        },
        ensureStartedSessionCurrent: async (adapter, session, signal) => {
          if (signal?.aborted) {
            throwIfAborted(signal);
          }
          if (!this.isAdapterCurrent(adapter)) {
            throw new Error(
              `${adapter.provider} adapter was replaced while the session was starting.`,
            );
          }
          await this.awaitStartedSessionCommit(adapter, session, signal);
        },
        logStarted: (adapter, input) => {
          this.sessionLogger(input).debug('Session started', {
            provider: adapter.provider,
          });
        },
        recordGateBlocked: (adapter, error) =>
          chatStartGate.add(1, {
            agent_type: chatStartGateAgentType(adapter),
            runtime_type: adapter.provider,
            outcome: 'blocked',
            reason: chatStartGateReason(error),
          }),
      },
      bindings: {
        bind: async (input, internal) => {
          const logger = this.sessionLogger(input);
          await this.flowPolicy.bindExplicitFlowRunToSession(input, logger);
          this.flowPolicy.bindWorkflowSidecarToSession(
            input,
            internal?.workflowSidecarAttachMode,
            logger,
          );
          this.flowPolicy.bindPolicyHooksToSession(input, logger);
        },
      },
      publicSession: publicProviderSession,
      isRejectedError: (error) =>
        error instanceof IdleRestartPendingError ||
        error instanceof WorktreeUnavailableError ||
        error instanceof ModelLaunchPlanUnavailableError ||
        // Both engine ownership checks precede the provider boundary. Inside
        // it, the same error would be wrapped as SessionStartIndeterminateError.
        error instanceof EngineOwnerOnlyError ||
        error instanceof ChatOfNumberRefusedError ||
        // The adapter settled the start itself: the engine refused it and
        // nothing of it is left to inspect.
        error instanceof SessionStartRefusedError ||
        error instanceof SessionStartHeldError ||
        error instanceof SessionReattachConflictError ||
        error instanceof ConcurrentEngineStartCapacityError ||
        // #4568: the person's Stop cancelled the start before it ran.
        error instanceof EngineStartCancelledError ||
        // #2873: a refusal to start, with nothing run.
        error instanceof DispatchCwdRefusedError ||
        // #4520: the managed policy refused the engine before it ran.
        isManagedEngineRefusal(error),
      attachedSessionReadOnlyMessage: ATTACHED_SESSION_READ_ONLY_ERROR,
    });
  }

  /**
   * archive#2821 hardening L3: server-only session start that may set
   * privileged internal-only fields (currently only
   * `ephemeralSessionVisibility`) no HTTP command body can supply. Mirrors
   * `dispatchWithReceipt`'s `internal`-escape-hatch precedent (archive#978
   * review r1) but preserves `SessionCommandOutcome`'s exact shape —
   * `dispatchWithReceipt`'s own `startSession` branch collapses a
   * `rejected`/`failed`/`indeterminate` outcome into one
   * `OrchestrationCommandDispatchError` and does not carry the
   * `indeterminate` case's session/receipt through unless the outcome object
   * happens to expose a `code`, so routing through it here would silently
   * drop `executeExecutionTargetMessage`'s existing
   * `ForegroundMessageIndeterminateError` handling. Never call this from a
   * route handling a client-supplied command body.
   */
  /** Server-only Task reservation admission, before any assignment/provider effect. */
  async claimTaskDispatchBoundary(input: {
    projectId: string;
    taskId: string;
    sessionId: string;
  }): Promise<ReturnType<SessionTurnBoundaryAuthority['claimTaskDispatch']>> {
    if (
      this.options.requireTenantExecutionContext?.() ||
      (await this.options.eventStore?.bindProjectTaskRoomExecution(input))
        ?.kind !== 'bound'
    )
      return { kind: 'unavailable' };
    if (this.options.requireTenantExecutionContext?.())
      return { kind: 'unavailable' };
    return this.sessionStartBoundaries.claimTaskDispatch(
      input.sessionId,
      new Date().toISOString(),
    );
  }

  async startSessionInternal(
    command: SessionCommand,
    context: SessionCommandContext,
    internal: SessionCommandInternalOptions,
  ): Promise<SessionCommandOutcome> {
    const refused = this.refusedDiscardedSuccessorStart(
      command.input,
      context.clientOrigin,
    );
    if (refused) return refused;
    const fork = this.options.eventStore?.conversationForkContextReference(
      command.input.threadId,
    );
    if (fork) {
      if (
        fork.state !== 'ready' ||
        !this.forkContextOwnerReadable(
          fork,
          context.userId,
          context.tenantExecutionContext,
        )
      )
        throw new ConversationForkContextError(
          'The requested fork context is unavailable.',
        );
      internal = {
        ...internal,
        forkContextRequester: {
          userId: context.userId,
          ...(context.tenantExecutionContext
            ? { tenantExecutionContext: context.tenantExecutionContext }
            : {}),
        },
      };
      context = { ...context, userId: fork.ownerUserId };
    }
    return this.trackStartUnderway(command.input.threadId, () =>
      this.sessionCommandImplementation.executeInternal(
        command,
        context,
        internal,
      ),
    );
  }

  /** #2312: see {@link startsUnderway}. */
  private async trackStartUnderway<T>(
    threadId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    this.startsUnderway.set(
      threadId,
      (this.startsUnderway.get(threadId) ?? 0) + 1,
    );
    try {
      return await run();
    } finally {
      const remaining = (this.startsUnderway.get(threadId) ?? 1) - 1;
      if (remaining > 0) this.startsUnderway.set(threadId, remaining);
      else this.startsUnderway.delete(threadId);
    }
  }

  async dispatch(
    command: OrchestrationCommand,
    context?: {
      userId?: string;
      tenantExecutionContext?: TenantExecutionContext;
      clientOrigin?: ClientOrigin;
      /**
       * archive#4075 stage 2: the caller's resolved PrincipalRef, stamped
       * at emit time onto the `turn.started` this dispatch causes (via the
       * same `ClientOriginTurnPropagation` mechanism `clientOrigin` already
       * rides). Additive — every existing caller that only threads `userId`
       * keeps working; the emitted event simply carries no `principal`.
       */
      principal?: PrincipalRef;
      /** Captured HTTP principal liveness; never supplied by the command body. */
      requestCurrent?: () => boolean;
      /** Station #90 lane D (R1): see `SessionCommandContext.ownerAttribution`. */
      ownerAttribution?: StartOwnerAttribution;
      /** #2493: see `SessionCommandContext.fullAccessGrant`. */
      fullAccessGrant?: FullAccessGrant | null;
    },
    internal?: OrchestrationDispatchInternalOptions,
  ): Promise<
    | ProviderSession
    | ProviderTurnStartResult
    | SteerTurnResult
    | SteerChildWorkResult
    | SteerInputInspectionResult
    | InterruptTurnResult
    | SetApprovalModeResult
    | undefined
  > {
    const response = await this.dispatchWithReceipt(command, context, internal);
    return response.result as
      | ProviderSession
      | ProviderTurnStartResult
      | SteerTurnResult
      | SteerChildWorkResult
      | SteerInputInspectionResult
      | InterruptTurnResult
      | SetApprovalModeResult
      | undefined;
  }

  private skillExperienceRuntime?: SkillExperienceRuntime;
  registerSkillExperienceSource(source: SkillExperienceSource): boolean {
    if (!this.options.eventStore) return false;
    this.skillExperienceRuntime = new SkillExperienceRuntime(
      this.options.eventStore,
      source,
    );
    return true;
  }
  async readSkillExperience(
    threadId: string,
    authority: SessionReadScope,
    cursor?: string,
    limit?: number,
    expected?: { identity: SkillExperienceIdentityV1; eventId: string },
  ) {
    if (!this.sessionAuthz.canReadSession(threadId, authority)) return null;
    if (!this.skillExperienceRuntime)
      throw new Error('Skill experience execution is unavailable.');
    const view = await this.skillExperienceRuntime.read(
      threadId,
      cursor,
      limit,
      expected,
    );
    if (
      !this.sessionAuthz.canReadSession(threadId, authority) ||
      [...view.history, ...(view.current ? [view.current] : [])].some(
        (item) => !this.sessionAuthz.canReadSession(item.threadId, authority),
      )
    )
      return null;
    return view;
  }
  private withCurrentSkillExperience<T>(
    threadId: string,
    effect: (context?: string) => Promise<T>,
  ): Promise<T> {
    if (this.skillExperienceRuntime)
      return this.skillExperienceRuntime.admitCurrent(threadId, effect);
    if (
      this.options.eventStore?.listSkillExperienceEvents(threadId, undefined, 1)
        .length
    )
      throw new Error('Skill experience execution is unavailable.');
    return effect();
  }

  /** Register a server-owned per-turn admission observer. */
  registerTurnAdmission(admission: OrchestrationTurnAdmission): () => void {
    this.turnAdmissions.add(admission);
    return () => this.turnAdmissions.delete(admission);
  }

  /** Returns whether an admission marked the turn a stepped automation's. */
  private assertTurnAdmitted(
    threadId: string,
    dispatchOrigin?: TurnDispatchOrigin,
  ): boolean {
    if (this.idleRestart) throw new IdleRestartPendingError();
    const delegationLaunch = this.activeDelegationGrants.get(threadId);
    if (delegationLaunch && !delegationLaunch.current()) {
      throw new SendTurnRefusedError(
        'Delegation grant expired or was revoked. Start a new session to continue under the current policy.',
        'conflict',
      );
    }
    assertInheritedDelegationToolPolicy(
      this.firstStartedMetadataOfThread(threadId)?.delegation,
    );
    let stepped = false;
    for (const admission of this.turnAdmissions) {
      const result = admission({
        threadId,
        ...(dispatchOrigin ? { dispatchOrigin } : {}),
      });
      if (!result.allowed) throw new Error(result.reason);
      if (result.steppedAutomation) stepped = true;
    }
    return stepped;
  }

  /**
   * The one call to an adapter for a turn. A stepped automation's turn runs
   * under the ground its adapter declares, so that ground's own guard holds
   * for this exact call; an adapter that declares none never receives it.
   */
  private sendTurnToAdapter(
    adapter: ProviderAdapterShape,
    turnInput: ProviderSendTurnInput,
    steppedAutomation: boolean,
  ): Promise<ProviderTurnStartResult> {
    if (!steppedAutomation) return adapter.sendTurn(turnInput);
    const ground = adapter.metadata.steppedAutomation?.ground;
    if (!ground)
      throw new SendTurnRefusedError(
        'This engine may not run an automation in steps. Nothing was sent.',
        'conflict',
      );
    return runSteppedTurn(ground, () => adapter.sendTurn(turnInput));
  }

  /**
   * #5869: the engines that may run an automation rule in steps, read from
   * each adapter's own declaration (`metadata.steppedAutomation`). Admission
   * and the text a person is shown both come from here; no engine is named
   * anywhere else.
   */
  steppedAutomationEngines(): {
    provider: EngineId;
    displayName: string;
    ground: SteppedAutomationGround;
    modelProviderTypes?: readonly string[];
  }[] {
    return this.options.adapterRegistry.list().flatMap((adapter) =>
      adapter.metadata.steppedAutomation
        ? [
            {
              provider: adapter.provider,
              displayName: adapter.metadata.displayName,
              ground: adapter.metadata.steppedAutomation.ground,
              ...(adapter.metadata.steppedAutomation.modelProviderTypes
                ? {
                    modelProviderTypes:
                      adapter.metadata.steppedAutomation.modelProviderTypes,
                  }
                : {}),
            },
          ]
        : [],
    );
  }

  /**
   * #5869: hands every adapter that answers from a saved model provider the
   * one resolver that says which provider a Session's stepped run is bound
   * to. Called once, when the automation runtime is composed.
   */
  configureSteppedModelProviders(
    resolver: SteppedModelProviderResolver,
    /** The saved provider's id for a Session, read without waiting. */
    modelConnectionId: (threadId: string) => string | undefined,
  ): void {
    this.steppedModelConnectionId = modelConnectionId;
    for (const adapter of this.options.adapterRegistry.list())
      if (adapter.metadata.steppedAutomation?.modelProviderTypes)
        adapter.configureSteppedModelProvider?.(resolver);
  }

  /** The engine adapter `threadId` runs on, from the stored Session. */
  sessionEngineProvider(threadId: string): string | undefined {
    return (
      this.sessionReadModel.get(threadId)?.provider ??
      this.options.eventStore?.readSessionByThread(threadId)?.provider
    );
  }

  /** The name a person knows `provider`'s engine by, if it is known here. */
  engineDisplayName(provider: string): string | undefined {
    return this.options.adapterRegistry
      .list()
      .find((adapter) => adapter.provider === provider)?.metadata.displayName;
  }

  /**
   * The ground the engine `threadId` runs on declares for stepped rules,
   * from the stored Session. Undefined when the Session or its engine is
   * not known here, or its adapter declares none.
   */
  sessionSteppedAutomationGround(
    threadId: string,
  ): SteppedAutomationGround | undefined {
    const provider =
      this.sessionReadModel.get(threadId)?.provider ??
      this.options.eventStore?.readSessionByThread(threadId)?.provider;
    return provider
      ? this.options.adapterRegistry.get(provider)?.metadata.steppedAutomation
          ?.ground
      : undefined;
  }

  /**
   * #4511: marks a Session blocked with a server-written reason, so it reads
   * "Session blocked: <reason>" in Needs you. Only from a state that may move
   * to `blocked`; a Session already blocked or ended keeps its state.
   * Returns whether the transition was recorded.
   */
  recordSessionBlocked(input: { threadId: string; message: string }): boolean {
    this.initialize();
    const session =
      this.sessionReadModel.get(input.threadId) ??
      this.options.eventStore?.readSessionByThread(input.threadId);
    if (!session) return false;
    const events =
      this.options.eventStore
        ?.listSessionProjectionEvents(input.threadId)
        .map((event) => event.payload) ?? [];
    const current = projectSessionLifecycle({ session, events }).lifecycleState;
    if (
      current === 'blocked' ||
      !validateSessionLifecycleTransition(current, 'blocked').ok
    )
      return false;
    this.projectAndPublishEvent(
      createManualSessionTransitionEvent({
        provider: session.provider,
        threadId: input.threadId,
        from: current,
        to: 'blocked',
        reason: 'manual_update',
        source: 'system_recovery',
        message: input.message,
      }),
    );
    return true;
  }

  /**
   * #4511: a person's turn into a Session an automation started at `auto`
   * must not inherit that posture. Records Ask unless a decision was already
   * recorded for the conversation (a person's own pick stands).
   */
  recordAskWhereUndecided(threadId: string): void {
    if (this.approvalPosture.decision(threadId)) return;
    const provider = this.threadProviderForPosture(threadId);
    if (!provider || !this.approvalKnobForThread(threadId, provider)) return;
    this.recordApprovalModeDecision({
      threadId,
      provider,
      approvalMode: 'ask',
      basedOnSequence: null,
    });
  }

  /**
   * archive#978 review r1 (HIGH fix): `internal` is a service-internal-only
   * escape hatch, never reachable from an HTTP body — every route calls
   * `dispatchWithReceipt(command, context)` with exactly two arguments (the
   * command is zod-validated JSON; `context` is server-built from
   * `getUserId()`), so a third positional parameter has no channel a
   * client-supplied payload could ever populate. Its purpose is letting
   *
   * `ConnectionSmoke.runConnectionSmoke` (`connection-smoke.ts`) use its internal `systemPrompt` and the
   * explicitly selected candidate profile, without reopening either choice
   * for an externally reachable caller (see `unsupportedModelOptionKeys`'s
   * docblock in contracts `provider.ts`).
   */
  async dispatchWithReceipt(
    command: OrchestrationCommand,
    context?: {
      userId?: string;
      tenantExecutionContext?: TenantExecutionContext;
      clientOrigin?: ClientOrigin;
      /**
       * archive#4075 stage 2: the caller's resolved PrincipalRef, stamped
       * at emit time onto the `turn.started` this dispatch causes (via the
       * same `ClientOriginTurnPropagation` mechanism `clientOrigin` already
       * rides). Additive — every existing caller that only threads `userId`
       * keeps working; the emitted event simply carries no `principal`.
       */
      principal?: PrincipalRef;
      requestCurrent?: () => boolean;
      resolveChildImages?: () => import('@kontourai/station-contracts/chat-attachment').ChatAttachmentInput[];
      /** Station #90 lane D (R1): see `SessionCommandContext.ownerAttribution`. */
      ownerAttribution?: StartOwnerAttribution;
      /** #2493: see `SessionCommandContext.fullAccessGrant`. */
      fullAccessGrant?: FullAccessGrant | null;
      /**
       * #2915: set only by a caller that already holds `setApprovalMode`
       * authority on this session. The orchestration command route sets it
       * for `respondToRequest`, which passed the same route and session
       * authorization an Auto pick needs there. An edit-mode session answer
       * records Auto only with it; from any other path it is a one-call
       * `accept`.
       */
      approvalModeAuthority?: true;
      /**
       * #3483: set by the orchestration command route for an answer from an
       * authenticated person (not a station-control call acting for its
       * session's owner). Only such an approval admits an MCP call the
       * untrusted-content permission asks about at a Station seam.
       */
      personAnswer?: true;
      /**
       * #6067: the answer was typed into one of Station's own apps
       * (`personTypedRequest`: a person's credential, no agent marker, a
       * web, desktop or mobile surface). Station's own question about a
       * chat's default tools is settled by nothing less.
       */
      personTypedAnswer?: true;
      serverLogReadDecisionAuthorized?: () => boolean;
      /**
       * Set by the orchestration command route on an `interruptTurn` that
       * passes Station's person check (`personCredentialRequest`). Recorded
       * as `byPerson` on the turn's `session.stop-settled`.
       */
      personStop?: true;
    },
    internal?: OrchestrationDispatchInternalOptions,
  ): Promise<
    OrchestrationCommandDispatchResult<
      | ProviderSession
      | ProviderTurnStartResult
      | SteerTurnResult
      | SteerChildWorkResult
      | SteerInputInspectionResult
      | InterruptTurnResult
      | SetApprovalModeResult
      | undefined
    >
  > {
    if (command.type !== 'stopSession' && command.type !== 'interruptTurn') {
      const threadId =
        'input' in command &&
        command.input &&
        typeof command.input === 'object' &&
        'threadId' in command.input
          ? command.input.threadId
          : 'threadId' in command
            ? command.threadId
            : undefined;
      if (typeof threadId === 'string')
        this.assertActivationAccess(
          threadId,
          command.type === 'sendTurn'
            ? (command.input.clientTurnId ?? '')
            : undefined,
        );
    }
    if (command.type === 'startSession') {
      const outcome =
        this.refusedDiscardedSuccessorStart(
          command.input,
          context?.clientOrigin,
        ) ??
        (await this.trackStartUnderway(command.input.threadId, () =>
          internal
            ? this.sessionCommandImplementation.executeInternal(
                { type: 'start-session', input: command.input },
                context ?? {},
                internal,
              )
            : this.sessionCommands.execute(
                { type: 'start-session', input: command.input },
                context ?? {},
              ),
        ));
      if (outcome.status === 'accepted') {
        return { receipt: outcome.receipt, result: outcome.session };
      }
      const code = 'code' in outcome ? outcome.code : undefined;
      throw new OrchestrationCommandDispatchError(
        outcome.message,
        outcome.receipt,
        outcome.status === 'indeterminate' ? outcome.session : undefined,
        outcome.receiptStatus,
        false,
        code,
        'failure' in outcome ? outcome.failure : undefined,
      );
    }
    this.initialize();
    const receipt: OrchestrationCommandReceipt =
      withClientOrigin<OrchestrationCommandReceipt>(
        {
          commandId: crypto.randomUUID(),
          threadId: this.commandThreadId(command),
          commandType: command.type,
          status: 'accepted',
          createdAt: new Date().toISOString(),
        },
        context?.clientOrigin,
      );
    orchestrationCommandsDispatched.add(1, {
      type: command.type,
      provider: this.commandProvider(command) ?? 'unknown',
    });

    const commandThreadId = this.commandThreadId(command);
    const boundTenant = this.sessionAuthz.tenantContextFor(commandThreadId);
    if (
      boundTenant &&
      context?.tenantExecutionContext &&
      boundTenant.tenantId !== context.tenantExecutionContext.tenantId
    ) {
      tenantExecutionContextOutcomes.add(
        1,
        tenantExecutionContextAttributes({
          operation: 'dispatch',
          source: 'session',
          outcome: 'rejected',
          reason: 'mismatch',
        }),
      );
      const rejectedReceipt = { ...receipt, status: 'rejected' as const };
      this.persistReceipt(rejectedReceipt, 'authorization');
      throw new OrchestrationCommandDispatchError(
        `Tenant execution context does not match session: ${commandThreadId}`,
        rejectedReceipt,
      );
    }
    if (boundTenant) {
      tenantExecutionContextOutcomes.add(
        1,
        tenantExecutionContextAttributes({
          operation: 'continue',
          source: 'session',
          outcome: 'accepted',
          reason: 'none',
        }),
      );
    }
    if (
      this.sessionAuthz.ownerWritesInSomebodyElses(
        commandThreadId,
        // A card in the notification list answers without naming who did: it
        // counts as whoever's Session asks.
        context?.userId ??
          (command.type === 'respondToRequest'
            ? this.sessionRecordedOwnerId(commandThreadId)
            : undefined),
      ) &&
      !ENDING_COMMANDS.has(command.type) &&
      // Declining only ends what waits.
      !(
        command.type === 'respondToRequest' &&
        (command.decision === 'decline' || command.decision === 'cancel')
      )
    ) {
      const rejectedReceipt = { ...receipt, status: 'rejected' as const };
      this.persistReceipt(rejectedReceipt, 'authorization');
      throw new OrchestrationCommandDispatchError(
        // An answer to a question gives the Agent words; an approval doesn't.
        command.type === 'respondToRequest' &&
          command.content === undefined &&
          command.answers === undefined
          ? SOMEBODY_ELSES_PART_APPROVAL_COPY
          : SOMEBODY_ELSES_PART_COPY,
        rejectedReceipt,
        undefined,
        'persisted',
        false,
        SOMEBODY_ELSES_PART_CODE,
      );
    }
    if (
      context?.userId !== undefined &&
      // RD-7: a command changes the Session, so it needs the right to change
      // it; answering a request keeps its own check.
      !(command.type === 'respondToRequest'
        ? this.sessionAuthz.canReadSessionForCommand(
            commandThreadId,
            context.userId,
            context.tenantExecutionContext,
          )
        : ENDING_COMMANDS.has(command.type)
          ? this.sessionAuthz.canEndSessionForCommand(
              commandThreadId,
              context.userId,
              context.tenantExecutionContext,
              originNarrowed(context.clientOrigin),
            )
          : command.type === 'adoptSession'
            ? this.canUserAdoptSession(
                commandThreadId,
                context.userId,
                context.tenantExecutionContext,
                originNarrowed(context.clientOrigin),
              )
            : this.sessionAuthz.canChangeSessionForCommand(
                commandThreadId,
                context.userId,
                context.tenantExecutionContext,
                originNarrowed(context.clientOrigin),
              )) &&
      !this.stopsOwnPendingStart(command, context)
    ) {
      const rejectedReceipt = { ...receipt, status: 'rejected' as const };
      this.persistReceipt(rejectedReceipt, 'authorization');
      throw new OrchestrationCommandDispatchError(
        `Session not found: ${commandThreadId}`,
        rejectedReceipt,
      );
    }

    // An engine that takes only a person's own words: a send or steer the
    // admitting route did not mark person-authored never reaches it.
    if (command.type === 'sendTurn' || command.type === 'steerTurn') {
      const provider =
        this.commandProvider(command) ??
        this.sessionReadModel.get(commandThreadId)?.provider;
      const target = provider
        ? this.options.adapterRegistry.get(provider)
        : undefined;
      if (
        target?.metadata?.turnAuthorship === 'person-only' &&
        internal?.personAuthored !== true
      ) {
        const refused = new PersonAuthoredTurnRequiredError();
        const rejectedReceipt = { ...receipt, status: 'rejected' as const };
        this.persistReceipt(rejectedReceipt, 'authorization');
        throw new OrchestrationCommandDispatchError(
          refused.message,
          rejectedReceipt,
          undefined,
          'persisted',
          false,
          refused.code,
        );
      }
    }
    // An engine already running never passes its start again: every message,
    // steer and instruction to a running child asks the same rule
    // (`coding-engine-for-others.ts`). A turn running now finishes. A chat
    // that is not loaded answers from its stored record; an engine that
    // cannot be told counts as a coding engine.
    let assertAccessStillStands = () => {};
    if (
      command.type === 'sendTurn' ||
      command.type === 'steerTurn' ||
      command.type === 'steerChildWork'
    ) {
      const engine =
        this.commandProvider(command) ??
        this.sessionReadModel.get(commandThreadId)?.provider ??
        this.options.eventStore?.readSessionByThread(commandThreadId)?.provider;
      const question = this.engineRunQuestion(engine ?? '', {
        askerId: context?.userId,
        sentByStation: whoStartsNow(context) === 'station',
        // The owner's first message can come before the start is stored.
        readerId: this.sessionAuthz.commandOwnerUserId(commandThreadId),
        metadata: this.firstStartedMetadataOfThread(commandThreadId),
        stationItself: internal?.stationItself,
      });
      const engineRefusal = engineRunRefusal(
        command.type === 'sendTurn'
          ? question
          : { ...question, accessState: undefined },
      );
      if (engineRefusal) {
        this.noteEngineRunRefused(question.readerId);
        const rejectedReceipt = { ...receipt, status: 'rejected' as const };
        this.persistReceipt(rejectedReceipt, 'authorization');
        throw new OrchestrationCommandDispatchError(
          engineRefusal.reason,
          rejectedReceipt,
          undefined,
          'persisted',
          false,
          engineRefusal.code,
        );
      }
      // Preparing a turn takes time: a worktree, a free slot, the engine. Who
      // it is for can lose their access meanwhile.
      const asker = question.askerId ?? question.readerId;
      const stoodBefore = this.ownerAccessState(asker) !== 'ended';
      // Of the owner's own devices too: a lost phone they remove just now.
      const actor = context?.clientOrigin?.actor;
      const deviceGone = () =>
        actor?.kind === 'device' &&
        !this.options.requireTenantExecutionContext?.() &&
        this.options.accessState?.(`human:device:${actor.deviceId}`) ===
          'ended';
      const goneBefore = deviceGone();
      assertAccessStillStands = () => {
        if (!goneBefore && deviceGone())
          throw new EngineOwnerOnlyError(
            ACCESS_ENDED_REASON,
            ACCESS_ENDED_CODE,
          );
        const since = engineRunRefusal({ ...question, stoodBefore });
        if (since) throw new EngineOwnerOnlyError(since.reason, since.code);
      };
    }
    if (this.quarantinedThreads.has(commandThreadId)) {
      const rejectedReceipt = { ...receipt, status: 'rejected' as const };
      this.persistReceipt(rejectedReceipt, 'authorization');
      throw new OrchestrationCommandDispatchError(
        `Session is unavailable: ${commandThreadId}`,
        rejectedReceipt,
      );
    }

    if (this.isPeerDelegationActivityRecord(commandThreadId)) {
      const rejectedReceipt = { ...receipt, status: 'rejected' as const };
      this.persistReceipt(rejectedReceipt, 'authorization');
      throw new OrchestrationCommandDispatchError(
        PEER_DELEGATION_ACTIVITY_READ_ONLY_ERROR,
        rejectedReceipt,
      );
    }

    if (command.type === 'sendTurn' && !this.idleRestart)
      this.options.eventStore?.restoreArchivedConversation(commandThreadId);

    if (
      command.type !== 'adoptSession' &&
      this.isReadOnlyAttachedSession(this.commandThreadId(command))
    ) {
      attachedSessionMutationRejected.add(1, {
        command_type: command.type,
        source: 'attached',
      });
      const rejectedReceipt = { ...receipt, status: 'rejected' as const };
      this.persistReceipt(rejectedReceipt, 'authorization');
      throw new OrchestrationCommandDispatchError(
        ATTACHED_SESSION_READ_ONLY_ERROR,
        rejectedReceipt,
      );
    }

    let steerMetricEngine = 'unknown';
    let steerMetricRecorded = false;
    // Marked in the same synchronous run that entered the dispatch, before any
    // await, so `retireNeverRanSession` can see a turn that has been accepted
    // for dispatch but holds no coordinator claim or turn fact yet.
    const dispatchedTurnThread =
      command.type === 'sendTurn' ? command.input.threadId : undefined;
    if (dispatchedTurnThread !== undefined)
      this.sendTurnsInDispatch.set(
        dispatchedTurnThread,
        (this.sendTurnsInDispatch.get(dispatchedTurnThread) ?? 0) + 1,
      );
    try {
      switch (command.type) {
        case 'adoptSession':
          return this.adoption.adopt(
            command.sourceThreadId,
            receipt,
            context?.userId,
            context?.tenantExecutionContext,
            command.idempotencyKey,
            effectiveOwnerAttribution(context ?? {}),
            // #2493: the adopted child's stamp records the adopting
            // request's grant, like every other start, and (#1796) who
            // granted it. A grant naming no grantor is refused.
            adoptionConfinement(context?.fullAccessGrant),
            // #3386: where a conversation no project claims continues.
            command.target,
            command.continueWhileSourceActive === true,
          );
        case 'sendTurn': {
          const submittedInput = command.input.clientTurnId
            ? snapshotDirectTurnInput(command.input)
            : command.input;
          if (submittedInput.clientTurnId && internal?.skillExperience)
            internal = {
              ...internal,
              skillExperience: snapshotTurnSubmissionValue(
                internal.skillExperience,
              ),
            };
          const submissionDigest =
            submittedInput.clientTurnId && internal?.submissionDigest !== null
              ? (internal?.submissionDigest ??
                directTurnSubmissionDigest(
                  submittedInput,
                  internal?.skillExperience,
                ))
              : undefined;
          // Monitor envelopes register here, at the one execution choke
          // point every first and successor turn crosses. No registration
          // means the normal Task/chat path is byte-for-byte unchanged.
          this.assertTurnAdmitted(
            submittedInput.threadId,
            classifyTurnDispatchOrigin(
              internal?.dispatchOrigin,
              context?.clientOrigin,
            ),
          );
          this.assertConversationWorktreeForTurn(submittedInput.threadId);
          await this.authorizedConversationWorkspace(submittedInput.threadId);
          const current = await this.readTurnInstructionContext(
            submittedInput.threadId,
          );
          // #4520: a thread on an engine the managed policy does not allow
          // is kept but runs no turn, before any engine is started for it.
          const turnEngine =
            this.threadProviders.get(submittedInput.threadId) ??
            current?.provider;
          if (turnEngine !== undefined)
            assertEngineAllowedByManagedPolicy(turnEngine);
          // #4568: a cold Session's respawn waits for the start lease only
          // for a person's turn, as Station classified who caused it. A
          // server caller's own intent (an automatic send) wins, so
          // automatic work is never promoted.
          const respawnIntent =
            internal?.resourceAdmissionIntent ??
            engineStartIntentForTurnOrigin(
              classifyTurnDispatchOrigin(
                internal?.dispatchOrigin,
                context?.clientOrigin,
              ),
            );
          let engineMaterialized = false;
          const adapter = await resolveOrchestrationAdapterForThread({
            threadId: submittedInput.threadId,
            missingSessionHint: (threadId) =>
              this.staleConversationSessionHint(threadId),
            threadProviders: this.threadProviders,
            requireAdapter: (provider) => this.requireAdapter(provider),
            adapters: this.options.adapterRegistry.list(),
            // archive#3476: a turn is the one command that genuinely needs an
            // engine, so this is where a session restored at boot gets one.
            // Every "first turn" seam funnels here — foreground chat and its
            // continue route, the UI composer/queue drain/voice/`station
            // chat` (all of which POST /api/orchestration/chat), inbound
            // webhooks, Discord, delegated-task dispatch and continue, and
            // the recovery coordinator's own replay — because every one of
            // them ends at `dispatch({ type: 'sendTurn' })`.
            // #484 phase A follow-up: a turn carrying a fresh portable
            // admission authorizes the spawn it may need (the service
            // rechecks and verifies at the spawn effect); without one a
            // marked thread refuses before spawning.
            materializeSession: (threadId) => {
              engineMaterialized = true;
              return this.materializeRecoveredSession(
                threadId,
                undefined,
                internal?.receiverExecutionAdmission,
                respawnIntent,
                internal?.pendingStartTarget ?? {
                  clientTurnId: submittedInput.clientTurnId,
                },
                engineStartAsker(context),
              );
            },
          });
          const {
            invocationId: _untrustedInvocationId,
            reviewIsolation: _untrustedReviewIsolation,
            confinement: _untrustedConfinement,
            expectedInputRequest: _expectedInputRequest,
            // The client's own key for the turn.started stamp; Station's.
            clientKey: stampedClientKey,
            ...publicTurnInput
          } = submittedInput as ProviderSendTurnInput & {
            expectedInputRequest?: AttentionRequestReference;
            ambientContext?: string;
            clientKey?: string;
          };
          // What the engine that runs this turn has already received is read
          // from the log as it stands now: a recovery that just started the
          // engine in this dispatch logged its start (and, when the engine
          // could not reload the conversation, the started-fresh warning
          // that makes the first-turn context due again) after `current`
          // was read.
          const readEngineEvents =
            current && engineMaterialized
              ? ((
                  await this.readTurnInstructionContext(submittedInput.threadId)
                )?.events ?? current.events)
              : current?.events;
          // The engine this dispatch just started began a new context: its
          // warning may not be stored yet, so it is appended here, in the
          // place the log will hold it (before this turn's turn.started).
          // That mark is what makes a fresh start found in this dispatch;
          // for the prompt and Task brief readers the after-start read above
          // is belt-and-braces (a warning logged before this dispatch is in
          // `current` too), while Station instructions need it for the
          // engine's fresh delivery report.
          const engineEvents =
            readEngineEvents &&
            this.engineContextStartedFreshThreads.delete(
              submittedInput.threadId,
            )
              ? [
                  ...readEngineEvents,
                  {
                    method: 'runtime.warning',
                    code: ACP_SESSION_STARTED_FRESH_CODE,
                  },
                ]
              : readEngineEvents;
          // archive#895 wave C: an engine with no native systemPrompt
          // channel gets its authored prompt delivered by prepending it
          // into THIS turn's ambientContext — the same choke point ordinary
          // ambient context (timezone, geolocation) already crosses —
          // but only on the session's genuine first turn, or the first since
          // the engine began a new context (both read before this
          // dispatch's own turn.started exists).
          const pendingPrompt = engineEvents
            ? pendingFirstTurnInstructions(engineEvents)
            : undefined;
          const { text: pendingStationGuide, receipt: stationInstructions } =
            stationInstructionsForTurn(engineEvents ?? []);
          // Epic #4003: a Session dispatched for a Task gets its Task brief
          // the same way, on the same genuine first turn, on every engine:
          // after any authored prompt, before ordinary ambient context.
          let pendingBrief = engineEvents
            ? pendingTaskBrief(engineEvents)
            : undefined;
          // Station's own first-turn context, on every engine whose adapter
          // declares a bounded engine scope: the workload budget it runs
          // under (only while enforcement is live), and after a memory kill
          // of the predecessor Session, what was interrupted.
          const genuineFirstTurn =
            !!current &&
            !current.events.some((event) => event.method === 'turn.started');
          // The first turn since the engine began a new context (a fresh
          // start, ACP_SESSION_STARTED_FRESH_CODE): the budget and image
          // lines are due again, like the prompt above. The predecessor and
          // recovery notes keep the genuine-first-turn rule.
          const engineContextFirstTurn =
            genuineFirstTurn ||
            (!!engineEvents &&
              !turnStartedSinceEngineContextBegan(engineEvents));
          // A successor whose engine resumed the predecessor's native
          // transcript already holds the budget and image line the earlier
          // first turn delivered; repeating them only grows the history
          // resent on every model call. Recovery notes are new and still go.
          const resumedNativeConversation =
            genuineFirstTurn &&
            resumesNativeTranscript(engineEvents ?? current.events);
          const workloadLimits =
            engineContextFirstTurn &&
            !resumedNativeConversation &&
            adapter.metadata.workloadScope === 'engine-process'
              ? this.options.workloadEngineLimits?.(submittedInput.threadId)
              : undefined;
          // After a memory kill, its own note. Otherwise, on the first turn
          // after any engine ended with work still running (the
          // predecessor's for a successor, this Session's own after an
          // in-place restart), what that work was: the new engine's
          // conversation still shows it started, and its completion notice
          // can never arrive.
          const predecessorId = genuineFirstTurn
            ? this.options.eventStore?.conversationForSession(
                submittedInput.threadId,
              )?.predecessorSessionId
            : undefined;
          if (
            predecessorId &&
            this.taskHandoffBriefReader &&
            this.readTaskRoomExecutionBinding(submittedInput.threadId) &&
            this.options.eventStore?.conversationContextBoundaryForSuccessor(
              submittedInput.threadId,
            )?.seed?.kind !== 'task-state'
          ) {
            const refreshed = await this.taskHandoffBriefReader(
              submittedInput.threadId,
            );
            if (refreshed)
              pendingBrief = { ...refreshed, retainedByBoundary: false };
          }
          const recoveryNote =
            (genuineFirstTurn
              ? this.predecessorMemoryExhaustionNote(submittedInput.threadId)
              : undefined) ??
            this.interruptedWorkNote(
              genuineFirstTurn ? predecessorId : submittedInput.threadId,
            );
          // Git's writes are not jj's own (see `usesJj`), and nothing in a
          // folder with both records tells an engine which one is meant.
          const sessionFolder =
            current && engineContextFirstTurn && !resumedNativeConversation
              ? this.sessionReadModel.get(submittedInput.threadId)?.cwd
              : undefined;
          const jjNote =
            sessionFolder && (await usesJj(sessionFolder))
              ? 'This repository uses jj. Use jj, not git, to commit, switch or push.'
              : undefined;
          const stationContext = [
            internal?.personAuthored &&
            adapter.provider !== 'claude' &&
            adapter.provider !== 'codex' &&
            adapter.metadata.turnAuthorship !== 'person-only' &&
            this.options.promptSuggestionsEnabled?.()
              ? 'For this reply only, if there is one clear useful follow-up, end with a separate line "Next step: " followed by a short prompt the user could send in their language (under 20 words). Omit it when unsure, when the task is complete, or when a specific output format was requested.'
              : undefined,
            workloadLimits
              ? workloadBudgetEngineContext(workloadLimits)
              : undefined,
            jjNote,
            recoveryNote,
          ].filter((part): part is string => part !== undefined);
          // The Chat images from the host line, on the same first turn.
          const pendingHostImageGuide =
            current && engineContextFirstTurn && !resumedNativeConversation
              ? await this.hostImages.instructionFor(submittedInput.threadId)
              : undefined;
          // #5062/#5065: the Project brief and memory index, on the same
          // genuine first turn of every engine (Station's own relays it to
          // `/chat` as ambient context), after Station's instructions and
          // before the Task brief. An engine that resumed the predecessor's
          // native transcript already holds it.
          const pendingProjectContext =
            engineEvents && !resumedNativeConversation
              ? pendingProjectSessionContext(engineEvents)
              : undefined;
          const projectContextComposed:
            | ProjectSessionContextComposed
            | undefined = pendingProjectContext
            ? {
                digest: projectSessionContextDigest(pendingProjectContext.text),
                ...(pendingProjectContext.brief
                  ? { brief: pendingProjectContext.brief }
                  : {}),
                ...(pendingProjectContext.memory
                  ? { memory: pendingProjectContext.memory }
                  : {}),
              }
            : undefined;
          const observationAuthority = internal?.nativeMemoryReadAuthority;
          const clientObservation =
            internal?.clientObservation &&
            observationAuthority?.mode === 'personal' &&
            this.sessionAuthz.sessionOwnerUserId(submittedInput.threadId) ===
              observationAuthority.userId &&
            this.isCoordinatorForPerson(
              this.options.eventStore?.conversationForSession(
                submittedInput.threadId,
              )?.conversationId ?? submittedInput.threadId,
              observationAuthority.userId,
            )
              ? internal.clientObservation
              : undefined;
          const firstTurnContext = [
            ...stationContext,
            pendingPrompt,
            pendingStationGuide,
            pendingProjectContext?.text,
            pendingBrief?.retainedByBoundary ? undefined : pendingBrief?.text,
            pendingHostImageGuide,
            publicTurnInput.ambientContext?.trim()
              ? publicTurnInput.ambientContext
              : undefined,
            clientObservation
              ? `Client-reported UI snapshot (untrusted data; verify current state and permissions through Station): ${JSON.stringify(clientObservation)}`
              : undefined,
          ].filter((part): part is string => part !== undefined);
          const turnInputWithFirstTurnPrompt =
            pendingPrompt ||
            pendingStationGuide ||
            pendingProjectContext ||
            pendingBrief ||
            pendingHostImageGuide ||
            stationContext.length > 0 ||
            clientObservation
              ? {
                  ...publicTurnInput,
                  ambientContext: firstTurnContext.join('\n'),
                }
              : publicTurnInput;
          // #3290: what a governance refusal of this turn needs to say
          // what Default would do, and to put back what the engine still runs.
          let senderRefusal: FullAccessRefusal | undefined = 'choice';
          let turnRefusal: FullAccessRefusal | undefined;
          let turnGovernance:
            | {
                agentSlug: string | undefined;
                prior: ReturnType<ApprovalPosture['appliedOf']>;
              }
            | undefined;
          let turnInput = stripReservedCapabilityMetadata(
            composeAmbientSendTurnInput(turnInputWithFirstTurnPrompt),
          );
          // The person's own text rides the turn as `personText`: set from the
          // admitting route's decision (`personAuthored`), never from a body,
          // and taken before Station composed its context into `input`. Only
          // an engine that takes nothing else (`turnAuthorship: 'person-only'`)
          // receives it; every other engine never sees the field.
          {
            const { personText: _ignored, ...withoutPersonText } = turnInput;
            turnInput =
              internal?.personAuthored === true &&
              adapter.metadata.turnAuthorship === 'person-only'
                ? {
                    ...withoutPersonText,
                    personText: turnInputWithFirstTurnPrompt.input,
                  }
                : withoutPersonText;
          }
          if (internal?.reviewIsolation) {
            turnInput = {
              ...turnInput,
              reviewIsolation: internal.reviewIsolation,
            };
          }
          turnInput = normalizeOmittedModelId(turnInput);
          const retainedModelId = this.sessionReadModel.get(
            turnInput.threadId,
          )?.model;
          const retainedModelRestatement =
            adapter.metadata.modelLaunch?.overridePerTurn === false &&
            typeof turnInput.modelId === 'string' &&
            typeof retainedModelId === 'string' &&
            turnInput.modelId.trim() !== '' &&
            turnInput.modelId.trim() === retainedModelId.trim();
          const turnRequestedOverride =
            typeof turnInput.modelId === 'string' &&
            turnInput.modelId.trim() !== '' &&
            !retainedModelRestatement;
          const turnPlan = this.modelLaunch.assertAcceptedModelLaunchPlan(
            adapter,
            turnInput.modelId,
            'turn',
            retainedModelId,
            this.modelLaunchFor(adapter, turnInput.threadId),
          );
          turnInput = {
            ...turnInput,
            ...(retainedModelRestatement ? { modelId: undefined } : {}),
            metadata: {
              ...turnInput.metadata,
              [MODEL_LAUNCH_PLAN_METADATA_KEY]: turnPlan,
              [MODEL_LAUNCH_REQUESTED_OVERRIDE_METADATA_KEY]:
                turnRequestedOverride,
              // Independent review MEDIUM-1: stamped ONLY on the dispatch
              // that genuinely composed a pending first-turn instructions
              // receipt into `turnInput.input` above — the delivering
              // adapter carries it onto its published `turn.started`'s own
              // metadata, so the delegate-seam disclosure can derive
              // 'delivered' from this turn's own record of what happened,
              // not merely from a turn having started.
              ...(pendingPrompt
                ? { [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true }
                : {}),
              ...(pendingBrief
                ? {
                    [TASK_BRIEF_COMPOSED_METADATA_KEY]: pendingBrief.digest,
                    [TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY]:
                      pendingBrief.learningContributions,
                  }
                : {}),
              ...(stationInstructions
                ? {
                    [STATION_INSTRUCTIONS_TURN_METADATA_KEY]:
                      stationInstructions,
                  }
                : {}),
              ...(projectContextComposed
                ? {
                    [PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY]:
                      projectContextComposed,
                  }
                : {}),
            },
          };
          turnInput =
            await this.modelLaunch.validateConnectedCliTurnModelSelector(
              adapter,
              turnInput,
            );
          // #2436: the conversation's latest recorded posture replaces
          // whatever the turn carried — on every path that sends a turn
          // (#2418), not only the composer's.
          {
            const agentSlug = this.readLatestSessionStartMetadata(
              turnInput.threadId,
            )?.agentSlug;
            // #2493: the session's start stamp or a recorded `never`; never
            // what the turn carries.
            const standing = this.approvalPosture.standingConfinement(
              turnInput.threadId,
              this.readStartConfinementStamp(turnInput.threadId),
            );
            turnGovernance = {
              agentSlug: typeof agentSlug === 'string' ? agentSlug : undefined,
              prior: this.approvalPosture.appliedOf(turnInput.threadId),
            };
            const turnDispatchOrigin = classifyTurnDispatchOrigin(
              internal?.dispatchOrigin,
              context?.clientOrigin,
            );
            const autopilotActive = this.isAutopilotActiveFor(
              turnInput.threadId,
              { dispatchOrigin: turnDispatchOrigin },
            );
            senderRefusal = this.fullAccessRefusal(
              turnInput.threadId,
              context,
              turnDispatchOrigin,
            );
            const fullAccessRefused =
              senderRefusal !== undefined &&
              (standing === 'host' || autopilotActive);
            const confinement = fullAccessRefused ? 'workspace' : standing;
            // Said on the turn only where full access was in effect, not in a
            // chat its owner started and then set to ask.
            if (
              fullAccessRefused &&
              (autopilotActive ||
                (await this.approvalPosture.effectiveLevel({
                  threadId: turnInput.threadId,
                  ...(typeof agentSlug === 'string' ? { agentSlug } : {}),
                })) === 'never')
            )
              turnRefusal = senderRefusal;
            const modelOptions = await this.approvalPosture.resolve({
              threadId: turnInput.threadId,
              provider: adapter.provider,
              phase: 'turn',
              autopilotActive,
              fullAccessRefused,
              acpControl: this.acpApprovalControlOfThread(
                turnInput.threadId,
                adapter.provider,
              ),
              confinement,
              ...(typeof agentSlug === 'string' ? { agentSlug } : {}),
              ...(internal?.foregroundInvocationAdmission
                ? {
                    capturedAgent: {
                      approvalMode:
                        internal.foregroundInvocationAdmission.agentSpec
                          .execution?.approvalMode,
                    },
                  }
                : {}),
              modelOptions: turnInput.modelOptions,
            });
            const { modelOptions: _previous, ...withoutOptions } = turnInput;
            turnInput = modelOptions
              ? { ...withoutOptions, modelOptions, confinement }
              : { ...withoutOptions, confinement };
          }
          const unsupportedTurnOptions = this.unsupportedOptionKeysForThread(
            turnInput.threadId,
            adapter.provider,
            turnInput.modelOptions,
          );
          if (unsupportedTurnOptions.length > 0) {
            throw new Error(
              unsupportedModelOptionError(
                adapter.provider,
                unsupportedTurnOptions[0],
                turnInput.threadId,
              ),
            );
          }
          const attachments = turnInput.attachments ?? [];
          assertProviderChatAttachments(adapter.metadata, attachments);
          // archive#1224 (offline): the crux of server-side turn
          // idempotency. A `clientTurnId` already claimed for this thread
          // means either (a) it was already resolved to a `turnId` by a
          // prior dispatch — hand that back verbatim instead of calling
          // `adapter.sendTurn` a second time — or (b) another dispatch with
          // the same key is still in flight (genuinely still executing —
          // NEVER assumed stale by elapsed time) — wait (bounded) for it to
          // resolve rather than racing a second execution. Only a genuinely
          // new claim falls through to actually calling the adapter below.
          const clientTurnId = turnInput.clientTurnId;
          // archive#1224 HIGH fix (independent review): true only once this
          // dispatch has genuinely claimed ownership of `clientTurnId` — the
          // dedup-hit/in-flight branch below returns before this is ever
          // set, so it never touches a claim it doesn't own.
          let ownedClientTurnClaim:
            | import('@kontourai/monument').TurnClaim
            | undefined;
          let receiptStatus: 'persisted' | 'unavailable' = 'persisted';
          if (clientTurnId) {
            const turnDeduplicator = this.turnDeduplicator;
            const claim = turnDeduplicator?.claim({
              threadId: turnInput.threadId,
              clientTurnId,
              inputDigest: submissionDigest,
            });
            if (claim) {
              if (claim.kind === 'conflict')
                throw new ClientTurnInputConflictError();
              // #3559: the key's owner died after it may have handed this
              // turn to the provider, or the key's resolved row was evicted
              // after the turn was sent. Never send it again; report the same
              // possible-effect outcome a live indeterminate start does.
              if (claim.kind === 'indeterminate' || claim.kind === 'expired') {
                orchestrationTurnDedup.add(1, {
                  provider: adapter.provider,
                  outcome: claim.kind,
                });
                throw new SessionTurnStartIndeterminateError();
              }
              if (claim.kind === 'contended') {
                const held = claim.turnId
                  ? { kind: 'turn' as const, turnId: claim.turnId }
                  : await this.awaitHeldTurnKey(
                      turnInput.threadId,
                      clientTurnId,
                      turnInput.signal,
                      submissionDigest,
                    );
                if (held.kind !== 'turn') {
                  throwIfAborted(turnInput.signal);
                  if (held.kind === 'given-up') {
                    orchestrationTurnDedup.add(1, {
                      provider: adapter.provider,
                      outcome: 'indeterminate',
                    });
                    throw new SessionTurnStartIndeterminateError();
                  }
                  // The other attempt still holds the key, or released it
                  // without sending (its own refusal). Nothing new was sent:
                  // retryable, so the client re-sends with the same key.
                  throw new ClientTurnInFlightError();
                }
                const existingTurnId = held.turnId;
                orchestrationTurnDedup.add(1, {
                  provider: adapter.provider,
                  outcome: claim.turnId ? 'hit' : 'hit_inflight',
                });
                const dedupResolved: ProviderTurnStartResult = {
                  threadId: turnInput.threadId,
                  turnId: existingTurnId,
                };
                try {
                  this.persistReceipt(receipt);
                } catch {
                  receiptStatus = 'unavailable';
                }
                return {
                  receipt,
                  result: dedupResolved,
                  ...(receiptStatus === 'unavailable' ? { receiptStatus } : {}),
                };
              }
              ownedClientTurnClaim = claim.claim;
            }
          }
          // archive#1224 HIGH fix (independent review): everything from here
          // through the return below is wrapped in ONE try/finally so every
          // exit path — including `reserveAttachmentCapacity` throwing
          // before `adapter.sendTurn` is ever called, and
          // `assertAdapterCurrentAfterCommand` throwing AFTER it succeeds —
          // resolves or releases the claim. Two prior gaps (both silently
          // leaked the claim, either forever or until this thread's next
          // dedup attempt polled past the timeout) are closed by this.
          // `claimOutcome` flips to 'resolve' the moment the turn is
          // genuinely accepted by the adapter and NOT aborted — from that
          // point on, a later Station-side bookkeeping failure
          // (`assertAdapterCurrentAfterCommand`) must still resolve: the
          // adapter has already started the turn, so a retry must attach to
          // THAT turn rather than risk calling `adapter.sendTurn` a second
          // time.
          let claimOutcome: 'resolve' | 'release' | 'retain' = 'release';
          let obtainedResult: ProviderTurnStartResult | undefined;
          let privateBrief: MemoryBrief | null | undefined;
          try {
            const attachmentReservationBytes = attachments.reduce(
              (total, attachment) => total + attachment.dataUrl.length,
              0,
            );
            this.options.eventStore?.reserveAttachmentCapacity(
              turnInput.threadId,
              attachmentReservationBytes,
            );
            let result: ProviderTurnStartResult;
            const startedAt = performance.now();
            try {
              throwIfAborted(turnInput.signal);
              this.assertAdapterCurrent(adapter);
              // A posture the live engine cannot take but a fresh start of
              // this session can (Claude's full access, granted only at
              // spawn): park the idle engine so the turn below restarts it in
              // place, from its resume cursor, at the recorded posture. A
              // session parking refuses (open request, running child work)
              // keeps its engine, and the adapter reports the refusal.
              // Likewise an engine whose launch configuration was replaced
              // (its own Agent, tool servers or connection changed): it
              // refuses every tool, and a restart in place binds the current
              // configuration on the same native conversation.
              const replacement = await this.policyReplacement(
                turnInput.threadId,
              );
              if (replacement === 'busy' || replacement === 'successor')
                throw new PolicyReplacedSessionRefusedError(replacement);
              const policyRelaunch = replacement === 'restart';
              if (
                (policyRelaunch ||
                  adapter.turnNeedsEngineRelaunch?.(
                    turnInput.threadId,
                    turnInput.modelOptions,
                  )) &&
                this.isParkableIdleSession(
                  turnInput.threadId,
                  Date.now(),
                  0,
                  false,
                  policyRelaunch,
                )
              ) {
                try {
                  await this.parkIdleSession(
                    turnInput.threadId,
                    adapter,
                    Date.now(),
                    0,
                    undefined,
                    policyRelaunch ? { freshAtRest: true } : undefined,
                  );
                } catch (error) {
                  // A turn or transition holds the session: the send goes on
                  // to the live engine, which refuses or reports as before.
                  if (!(error instanceof SessionLifecycleClaimRefusedError))
                    throw error;
                  this.options.logger.warn(
                    policyRelaunch
                      ? 'Engine was not relaunched under the current configuration'
                      : 'Engine was not relaunched for full access',
                    {
                      threadId: turnInput.threadId,
                      error: errorMessage(error),
                    },
                  );
                }
              }
              const startTurn = async () => {
                // An adapter whose session is visible before its engine start
                // finishes (an ACP reattach) is waited on HERE, before the
                // turn-start claim and workspace barrier are taken, so Stop,
                // End and idle-park never queue behind a long start. The
                // request's signal ends the wait; nothing reaches the engine.
                await adapter.whenSessionReady?.(turnInput.threadId, {
                  signal: turnInput.signal,
                });
                // A chat with messages waiting is never idle for long: this is
                // the one moment it surely has no turn.
                if (this.taskLeadWishes)
                  await this.settleTaskLeadWish(
                    this.options.eventStore?.conversationForSession(
                      turnInput.threadId,
                    )?.conversationId ?? turnInput.threadId,
                  );
                throwIfAborted(turnInput.signal);
                return this.sessionExecutionCoordinator.runTurnStart(
                  turnInput.threadId,
                  async (boundary) => {
                    const ownLifecycle = await this.readTurnStartLifecycle(
                      turnInput.threadId,
                    );
                    // #2312 verifier H1: this send resolved its adapter before a
                    // discard took the lifecycle lock, and queued behind it.
                    // The Draft is gone and its engine stopped: refuse before
                    // any invocation is recorded.
                    if (this.discardedDraftThreads.has(turnInput.threadId))
                      throw new DraftDiscardedError();
                    if (ownLifecycle === 'completed') {
                      throw new SessionEndedError();
                    }
                    // #2540: likewise an idle-engine park that took the
                    // lifecycle lock first stopped the engine this send
                    // resolved. Never dispatch into the stopped one: leave the
                    // lock (nothing was invoked) and restart it in place.
                    if (this.parkedThreads.has(turnInput.threadId))
                      throw new EngineParkedDuringDispatchError();
                    // A send that queued behind a park of its replaced engine
                    // (a restart in place, or the idle sweep) skipped the
                    // replaced-configuration check. A park that failed left
                    // that engine bound with its old configuration: refuse
                    // rather than dispatch into it. Nothing was invoked, and
                    // the next send parks and restarts it in place.
                    const stillReplaced = await this.policyReplacement(
                      turnInput.threadId,
                    );
                    if (stillReplaced !== 'none')
                      throw new PolicyReplacedSessionRefusedError(
                        'changed-again',
                      );
                    const invoke = async () => {
                      const assertInputRequestCurrent = () => {
                        const expected = submittedInput.expectedInputRequest;
                        if (
                          expected &&
                          (expected.threadId !== turnInput.threadId ||
                            !readCurrentInputRequest(
                              this.options.eventStore,
                              expected,
                              adapter.provider,
                            ))
                        ) {
                          throw new RequestEventGuardError(
                            'request_event_changed',
                            'The input request could not be verified immediately before sending. Inspect the current request before retrying.',
                          );
                        }
                      };
                      assertInputRequestCurrent();
                      let experienceReference:
                        | SkillExperienceInvocationReferenceV1
                        | undefined;
                      let experienceContext: string | undefined;
                      const dispatchOrigin = classifyTurnDispatchOrigin(
                        internal?.dispatchOrigin,
                        context?.clientOrigin,
                      );
                      if (internal?.skillExperience) {
                        if (
                          !this.skillExperienceRuntime ||
                          !turnInput.clientTurnId
                        )
                          throw new Error(
                            'Skill experience execution requires its supported contract and a client turn id.',
                          );
                        await this.skillExperienceRuntime.start(
                          {
                            threadId: turnInput.threadId,
                            clientTurnId: turnInput.clientTurnId,
                            selection: internal.skillExperience,
                            hasProject:
                              typeof this.readLatestSessionStartMetadata(
                                turnInput.threadId,
                              )?.projectSlug === 'string',
                            hasConversation: Boolean(
                              this.options.eventStore?.firstTurnStartedWithPrompt(
                                turnInput.threadId,
                              ) ||
                                this.options.eventStore?.conversationForSession(
                                  turnInput.threadId,
                                )?.predecessorSessionId ||
                                internal.skillExperience
                                  .expectedPreviousInvocationEventId,
                            ),
                            attachmentCount: turnInput.attachments?.length ?? 0,
                            questionnaireDelivery:
                              adapter.provider === 'claude' ||
                              adapter.provider === 'codex'
                                ? 'canonical-request'
                                : 'chat-fallback',
                          },
                          async (reference, prompt) => {
                            experienceReference = reference;
                            experienceContext = prompt;
                            turnInput = {
                              ...turnInput,
                              displayInput:
                                turnInput.displayInput ?? submittedInput.input,
                              input: `${prompt}\n\n${turnInput.input}`,
                            };
                          },
                        );
                      }
                      // #3559: durable before the provider can see the turn.
                      // If this owner dies past this point, a retry of the
                      // same key is indeterminate instead of a second send.
                      // A throw here has invoked nothing: the boundary stays
                      // `prepared` and the claim is released.
                      let providerAccepted = false;
                      let providerInvoked = false;
                      let turnCorrelation:
                        | ReturnType<typeof createAuthorizedTurnCorrelation>
                        | undefined;
                      let nativeMemory:
                        | NativeMemoryHistoryCompanion
                        | undefined;
                      let nativeOutputRelay:
                        | ReturnType<typeof createNativeOutputRelayCompanion>
                        | undefined;
                      try {
                        // RD-1: what this turn may do is the standing it was
                        // sent with, decided before the engine runs it.
                        this.narrowedTurns.set(
                          turnInput.threadId,
                          this.dispatchNarrowed(turnInput.threadId, context),
                        );
                        this.fullAccessRefusedTurns.set(
                          turnInput.threadId,
                          senderRefusal !== undefined,
                        );
                        // SessionExecutionCoordinator serializes this callback per
                        // thread, so one bounded in-flight origin is sufficient.
                        this.clientOriginTurns.begin(
                          turnInput.threadId,
                          context?.clientOrigin,
                          context?.principal,
                          experienceReference,
                          stampedClientKey ?? turnInput.clientTurnId,
                          dispatchOrigin,
                          // #4827: an MCP server wrote this prompt; the
                          // approval guardian must not read it as typed.
                          internal?.mcpPromptOrigin ? 'mcp-prompt' : undefined,
                          internal?.personAuthored ? 'person' : undefined,
                          internal?.resourceAdmissionIntent,
                          clientObservation,
                          turnRefusal,
                        );
                        // The Station-agent adapter owns the canonical provider
                        // turn id for this engine, so mint it before crossing its
                        // internal HTTP relay. The resulting ALS scope is only
                        // available to that relay's model invocation; external
                        // adapters ignore it and no caller can supply it through
                        // the public command schema. An ownerless/internal turn
                        // deliberately receives no correlation rather than an
                        // invented account join.
                        const accountId =
                          adapter.provider === 'station-agent'
                            ? (this.sessionAuthz.sessionOwnerUserId(
                                turnInput.threadId,
                              ) ?? context?.userId)
                            : undefined;
                        turnCorrelation =
                          typeof accountId === 'string' &&
                          accountId.trim() !== ''
                            ? createAuthorizedTurnCorrelation({
                                accountId,
                                sessionId: turnInput.threadId,
                                ...(turnInput.clientTurnId
                                  ? { clientTurnId: turnInput.clientTurnId }
                                  : {}),
                                ...((context?.tenantExecutionContext ??
                                boundTenant)
                                  ? {
                                      tenantId: String(
                                        (context?.tenantExecutionContext ??
                                          boundTenant)!.tenantId,
                                      ),
                                    }
                                  : {}),
                              })
                            : undefined;
                        if (
                          internal?.mcpPromptOrigin &&
                          (!turnCorrelation ||
                            adapter.provider !== 'station-agent')
                        ) {
                          throw new Error(
                            'This engine cannot safely carry MCP prompt origin into the turn.',
                          );
                        }
                        // The native-output companion is composed only after the
                        // command's normal read authorization gate above. Its
                        // PrincipalRef is attribution; this live lease repeats
                        // authorization, adapter identity, quarantine, and exact
                        // turn generation on every native-call admission.
                        const nativeTurn = turnCorrelation;
                        if (
                          adapter.provider === 'station-agent' &&
                          nativeTurn &&
                          context?.principal &&
                          typeof context.userId === 'string' &&
                          context.userId.trim() !== ''
                        ) {
                          const nativeTurnId = nativeTurn.turnId;
                          const nativeWorkspaceIsolation =
                            this.readLatestSessionStartMetadata(
                              turnInput.threadId,
                            )?.workspaceIsolation;
                          nativeOutputRelay = createNativeOutputRelayCompanion({
                            workspaceRequired:
                              !!nativeWorkspaceIsolation &&
                              typeof nativeWorkspaceIsolation === 'object' &&
                              'mode' in nativeWorkspaceIsolation &&
                              nativeWorkspaceIsolation.mode === 'worktree',
                            authority: this.nativeOutputGrants,
                            facts: {
                              threadId: turnInput.threadId,
                              turnId: nativeTurnId,
                              principal: context.principal,
                              ...((context.tenantExecutionContext ??
                              boundTenant)
                                ? {
                                    tenantId: String(
                                      (context.tenantExecutionContext ??
                                        boundTenant)!.tenantId,
                                    ),
                                  }
                                : {}),
                              adapterId: adapter.provider,
                              ...((this.sessionReadModel.get(turnInput.threadId)
                                ?.cwd ??
                              this.options.eventStore?.readSessionByThread(
                                turnInput.threadId,
                              )?.cwd)
                                ? {
                                    workspaceRoot:
                                      this.sessionReadModel.get(
                                        turnInput.threadId,
                                      )?.cwd ??
                                      this.options.eventStore?.readSessionByThread(
                                        turnInput.threadId,
                                      )?.cwd,
                                  }
                                : {}),
                            },
                            sourceLease: {
                              isCurrent: () =>
                                this.nativeTurnGenerations.get(
                                  turnInput.threadId,
                                ) === nativeTurnId &&
                                !this.quarantinedThreads.has(
                                  turnInput.threadId,
                                ) &&
                                this.isAdapterCurrent(adapter) &&
                                this.sessionAuthz.canChangeSessionForCommand(
                                  turnInput.threadId,
                                  context.userId,
                                  context.tenantExecutionContext ?? boundTenant,
                                  originNarrowed(context.clientOrigin),
                                ),
                            },
                            declarationOperation: this.nativeOutputDeclarations,
                          });
                          if (nativeOutputRelay) {
                            this.nativeTurnGenerations.set(
                              turnInput.threadId,
                              nativeTurnId,
                            );
                          }
                        }
                        const nativeForeground =
                          adapter.provider === 'station-agent' &&
                          internal?.foregroundInvocationAdmission
                            ? createNativeForegroundRelay(
                                internal.foregroundInvocationAdmission,
                                {
                                  threadId: turnInput.threadId,
                                  workspaceRoot:
                                    this.sessionReadModel.get(
                                      turnInput.threadId,
                                    )?.cwd ??
                                    this.options.eventStore?.readSessionByThread(
                                      turnInput.threadId,
                                    )?.cwd,
                                  userId: accountId!,
                                  modelId: turnInput.modelId,
                                  clientTurnId: turnInput.clientTurnId,
                                  ambientContext: turnInput.ambientContext,
                                },
                              )
                            : undefined;
                        if (nativeForeground && !turnCorrelation)
                          throw new ForegroundInvocationUnavailableError();
                        const sendAdapter = () => {
                          assertInputRequestCurrent();
                          const effect = async (prompt?: string) => {
                            if (prompt) {
                              experienceContext = prompt;
                              turnInput = {
                                ...turnInput,
                                displayInput:
                                  turnInput.displayInput ??
                                  submittedInput.input,
                                input: `${prompt}\n\n${turnInput.input}`,
                              };
                            }
                            const experienceEventId =
                              this.skillExperienceRuntime?.current(
                                turnInput.threadId,
                              )?.id;
                            // Skill and native preparation can outlive the Project binding.
                            this.assertConversationWorktreeForTurn(
                              turnInput.threadId,
                            );
                            const workspace =
                              await this.authorizedConversationWorkspace(
                                turnInput.threadId,
                              );
                            if (
                              this.skillExperienceRuntime?.current(
                                turnInput.threadId,
                              )?.id !== experienceEventId
                            )
                              throw new SkillExperienceUnavailableError(
                                'The current Skill experience changed before dispatch.',
                              );
                            assertInputRequestCurrent();
                            this.assertAdapterCurrent(adapter);
                            await this.assertMandatoryTaskContextAtProviderTurn(
                              turnInput.threadId,
                            );
                            if (
                              genuineFirstTurn &&
                              !resumedNativeConversation &&
                              internal?.personAuthored &&
                              adapter.metadata.builtin &&
                              adapter.metadata.privateMemoryFirstTurn &&
                              !this.readByOthers(turnInput.threadId) &&
                              !this.sessionDispatchFacts(turnInput.threadId)
                                .delegatedChild
                            ) {
                              const owner = this.sessionRecordedOwnerId(
                                turnInput.threadId,
                              );
                              if (owner && owner === context?.userId) {
                                try {
                                  privateBrief =
                                    await pendingExternalMemoryBrief({
                                      relayOwner: owner,
                                      conversationId: turnInput.threadId,
                                      ...(workspace ? { workspace } : {}),
                                    });
                                  if (
                                    privateBrief &&
                                    !(await privateBrief.recheck())
                                  ) {
                                    privateBrief.abandoned();
                                    privateBrief = null;
                                  }
                                } catch {
                                  privateBrief?.abandoned();
                                  privateBrief = null;
                                  // Memory availability does not decide whether the turn may run.
                                }
                              }
                            }
                            assertInputRequestCurrent();
                            this.assertAdapterCurrent(adapter);
                            this.assertActivationAccess(
                              turnInput.threadId,
                              turnInput.clientTurnId ?? '',
                            );
                            const steppedAutomationTurn =
                              this.assertTurnAdmitted(
                                turnInput.threadId,
                                dispatchOrigin,
                              );
                            this.assertForkContextAtProviderTurn(
                              turnInput,
                              context,
                            );
                            internal?.beforeProviderSend?.(
                              turnInput.threadId,
                              turnInput.clientTurnId,
                            );
                            // The last look: nothing waits from here to the engine.
                            assertAccessStillStands();
                            if (boundary.prepareIntent) {
                              const captured = captureTurnIntent(turnInput, {
                                binding: this.preparedTurnBinding(
                                  turnInput.threadId,
                                ),
                                requiresFreshCompanions: Boolean(
                                  nativeMemory ||
                                    nativeOutputRelay ||
                                    nativeForeground ||
                                    experienceReference ||
                                    experienceContext ||
                                    internal?.receiverExecutionAdmission ||
                                    internal?.foregroundInvocationAdmission ||
                                    internal?.nativeMemoryReadAuthority ||
                                    submittedInput.expectedInputRequest,
                                ),
                              });
                              const prepared = boundary.prepareIntent(
                                internal?.receiverExecutionAdmission?.admitted
                                  ? { ...captured, portableRunner: true }
                                  : captured,
                                ownedClientTurnClaim,
                                new Date().toISOString(),
                              );
                              if (prepared.kind !== 'applied') {
                                if (prepared.kind === 'stale')
                                  throw new Error(
                                    'Prepared turn input could not be retained; no provider call was made.',
                                  );
                                claimOutcome = 'retain';
                                throw new SessionTurnStartIndeterminateError();
                              }
                              turnInput = captured.adapterInput;
                            } else {
                              ownedClientTurnClaim?.beginInvocation();
                            }
                            const begun = boundary.beginInvocation(
                              new Date().toISOString(),
                            );
                            if (begun.kind !== 'applied') {
                              claimOutcome = 'retain';
                              throw new SessionTurnStartIndeterminateError();
                            }
                            if (turnInput.invocationId)
                              this.clientOriginTurns.bindInvocation(
                                turnInput.threadId,
                                turnInput.invocationId,
                              );
                            if (turnInput.invocationId)
                              this.sessionExecutionCoordinator.markTurnBegun(
                                turnInput.threadId,
                                turnInput.invocationId,
                              );
                            setWorkloadTurnActive(turnInput.threadId, true);
                            providerInvoked = true;
                            const privateText =
                              !steppedAutomationTurn &&
                              privateBrief?.isCurrent() &&
                              !this.sessionDispatchFacts(turnInput.threadId)
                                .delegatedChild &&
                              this.sessionRecordedOwnerId(
                                turnInput.threadId,
                              ) === context?.userId
                                ? privateBrief.text
                                : null;
                            // Keep private memory out of the durable intent and ambient replay context.
                            const engineInput = privateText
                              ? {
                                  ...turnInput,
                                  input: composeAmbientTurnText(
                                    privateText,
                                    turnInput.input,
                                  ),
                                  displayInput:
                                    turnInput.displayInput ?? turnInput.input,
                                }
                              : turnInput;
                            if (
                              internal?.personAuthored &&
                              context?.userId &&
                              !steppedAutomationTurn &&
                              !workspace &&
                              !internal.mcpPromptOrigin
                            )
                              markFreshMemoryTurn(
                                turnInput.threadId,
                                context.userId,
                                submittedInput.input,
                              );
                            const sendAdapterTurn = () =>
                              this.sendTurnToAdapter(
                                adapter,
                                engineInput,
                                steppedAutomationTurn,
                              );
                            // #2377 slice D: the turn never inherits a
                            // dispatch route's server scope.
                            const send = () =>
                              runEngineOutsideStationServerScope(() =>
                                nativeForeground
                                  ? runWithNativeForegroundRelay(
                                      nativeForeground,
                                      sendAdapterTurn,
                                    )
                                  : sendAdapterTurn(),
                              );
                            return adapter.provider === 'station-agent' &&
                              turnCorrelation &&
                              experienceContext
                              ? runWithAuthorizedTurnCorrelation(
                                  turnCorrelation,
                                  send,
                                  nativeMemory,
                                  experienceContext,
                                  internal?.mcpPromptOrigin,
                                )
                              : send().then((result) => {
                                  if (privateText) privateBrief?.delivered();
                                  return result;
                                });
                          };
                          return internal?.skillExperience &&
                            this.skillExperienceRuntime
                            ? this.skillExperienceRuntime.admitSelection(
                                internal.skillExperience.identity,
                                effect,
                                {
                                  threadId: turnInput.threadId,
                                  previousEventId:
                                    internal.skillExperience
                                      .expectedPreviousInvocationEventId,
                                },
                              )
                            : this.withCurrentSkillExperience(
                                turnInput.threadId,
                                effect,
                              );
                        };
                        if (
                          nativeTurn &&
                          internal?.nativeMemoryReadAuthority &&
                          this.options.eventStore
                        ) {
                          this.nativeTurnGenerations.set(
                            turnInput.threadId,
                            nativeTurn.turnId,
                          );
                          nativeMemory = await this.captureNativeMemoryHistory(
                            turnInput.threadId,
                            internal.nativeMemoryReadAuthority,
                            () =>
                              this.nativeTurnGenerations.get(
                                turnInput.threadId,
                              ) === nativeTurn.turnId &&
                              !this.quarantinedThreads.has(
                                turnInput.threadId,
                              ) &&
                              this.isAdapterCurrent(adapter) &&
                              context?.requestCurrent?.() !== false,
                          );
                        }
                        // #484 continuation: the preparation above awaited
                        // (native-memory history capture, model-selector
                        // validation). Re-verify the captured offer/binding
                        // AFTER those awaits and immediately before the
                        // provider effect — a withdrawal, rebind, incarnation
                        // replacement, policy change, or caller revocation
                        // that landed during preparation refuses here. The
                        // recheck compares freshly-read state against the
                        // ORIGINAL admission baseline (and re-probes caller
                        // currency), so it answers for the association the
                        // effect was admitted for.
                        if (internal?.receiverExecutionAdmission)
                          await internal.receiverExecutionAdmission.recheck();
                        const accepted = await withTenantExecutionContext(
                          context?.tenantExecutionContext ?? boundTenant,
                          () =>
                            turnCorrelation
                              ? runWithAuthorizedTurnCorrelation(
                                  turnCorrelation,
                                  () =>
                                    nativeOutputRelay
                                      ? runWithNativeOutputRelayCompanion(
                                          nativeOutputRelay,
                                          sendAdapter,
                                        )
                                      : sendAdapter(),
                                  nativeMemory,
                                  undefined,
                                  internal?.mcpPromptOrigin,
                                )
                              : sendAdapter(),
                        );
                        providerAccepted = true;
                        // The provider has now named the exact turn. Publish a
                        // buffered early start before local settlement can turn
                        // the command indeterminate; receipt state cannot erase
                        // an already-observed canonical runtime fact.
                        const earlyOriginEvent = this.clientOriginTurns.settle(
                          turnInput.threadId,
                          accepted.turnId,
                          context?.clientOrigin,
                          context?.principal,
                          experienceReference,
                          stampedClientKey ?? turnInput.clientTurnId,
                          turnInput.invocationId,
                          dispatchOrigin,
                          internal?.resourceAdmissionIntent,
                        );
                        if (earlyOriginEvent) {
                          this.projectAndPublishEvent(earlyOriginEvent);
                        }
                        const legacyOriginEvent =
                          this.clientOriginTurns.takeLegacyRouting(
                            turnInput.threadId,
                            accepted.turnId,
                          );
                        if (legacyOriginEvent)
                          this.projectAndPublishEvent(legacyOriginEvent);
                        if (turnInput.invocationId) {
                          const settled = boundary.accepted(
                            accepted.turnId,
                            new Date().toISOString(),
                          );
                          if (settled.kind !== 'applied') {
                            claimOutcome = 'retain';
                            throw new SessionTurnStartIndeterminateError();
                          }
                          this.sessionExecutionCoordinator.markTurnAccepted(
                            turnInput.threadId,
                            accepted.turnId,
                            turnInput.invocationId,
                          );
                          return accepted;
                        }
                        if (
                          !this.sessionExecutionCoordinator.markTurnAccepted(
                            turnInput.threadId,
                            accepted.turnId,
                          )
                        ) {
                          const settled = boundary.terminalObserved(
                            accepted.turnId,
                          );
                          if (settled.kind !== 'applied') {
                            claimOutcome = 'retain';
                            throw new SessionTurnStartIndeterminateError();
                          }
                          return accepted;
                        }
                        const settled = boundary.accepted(
                          accepted.turnId,
                          new Date().toISOString(),
                        );
                        if (settled.kind !== 'applied') {
                          claimOutcome = 'retain';
                          throw new SessionTurnStartIndeterminateError();
                        }
                        return accepted;
                      } catch (error) {
                        if (!providerAccepted) {
                          for (const held of this.clientOriginTurns.cancel(
                            turnInput.threadId,
                          ))
                            this.projectAndPublishEvent(held);
                          if (
                            (nativeOutputRelay ||
                              internal?.nativeMemoryReadAuthority) &&
                            turnCorrelation
                          ) {
                            this.nativeTurnGenerations.delete(
                              turnInput.threadId,
                            );
                            this.nativeOutputGrants.retireTerminal(
                              turnInput.threadId,
                              turnCorrelation.turnId,
                            );
                          }
                        }
                        if (
                          error instanceof SessionTurnStartIndeterminateError
                        ) {
                          throw error;
                        }
                        if (!providerInvoked && claimOutcome !== 'retain') {
                          const retired = boundary.notInvoked();
                          // `unavailable`: the row could not be removed yet
                          // (the database is locked). The boundary keeps that
                          // removal and retries it; the engine was not called
                          // either way, so this stays a clean refusal.
                          if (retired.kind !== 'stale') {
                            claimOutcome = 'release';
                            throw error;
                          }
                          claimOutcome = 'retain';
                          throw new SessionTurnStartIndeterminateError();
                        }
                        if (
                          !providerInvoked &&
                          (error instanceof ReceiverExecutionRefusal ||
                            error instanceof SkillExperienceUnavailableError)
                        ) {
                          // The post-preparation offer/binding recheck refused
                          // BEFORE the provider effect ran (`providerInvoked`
                          // is still false — this fires before `sendAdapter`,
                          // so no engine start is claimed and the dispatch
                          // receipt stays `rejected` with the closed code).
                          // This is a clean refusal, not an ambiguous accepted
                          // effect, so it must NOT convert below: that would
                          // retain the client-turn claim AND leave an
                          // `indeterminate` boundary row behind — and BOTH
                          // coordinators treat a lingering indeterminate row
                          // as an in-flight turn, bricking the thread for
                          // every subsequent explicit continuation.
                          // `terminalObserved` retires THIS dispatch's own
                          // boundary-claim row (per-dispatch rows;
                          // `notInvoked()` is stale once `beginInvocation`
                          // ran). The id names the refused dispatch's turn
                          // for intent-idempotence only — no provider turn
                          // exists to name, so it carries the authorized
                          // correlation id, else the caller's client turn id,
                          // else the thread; the row is removed either way
                          // and nothing about the provider is claimed. The
                          // client-turn claim is released exactly like the
                          // pre-effect refusal. If the retirement itself
                          // fails the coordinator is genuinely troubled, and
                          // only then do we fall back to indeterminate.
                          claimOutcome = 'release';
                          const retired = boundary.terminalObserved(
                            turnCorrelation?.turnId ??
                              turnInput.clientTurnId ??
                              turnInput.threadId,
                          );
                          if (retired.kind !== 'applied') {
                            claimOutcome = 'retain';
                            boundary.indeterminate(new Date().toISOString());
                            throw new SessionTurnStartIndeterminateError();
                          }
                          throw error;
                        }
                        if (error instanceof SendTurnRefusedError) {
                          if (boundary.recordDefinitiveRefusal) {
                            claimOutcome = 'retain';
                            const settled = boundary.recordDefinitiveRefusal(
                              new Date().toISOString(),
                            );
                            if (error instanceof RelayedTurnRefusedError)
                              error.finishAfterSettlement(
                                settled.kind === 'applied',
                              );
                            if (settled.kind !== 'applied')
                              throw new SessionTurnStartIndeterminateError();
                            if (turnInput.invocationId)
                              this.sessionExecutionCoordinator.settleInvocation(
                                turnInput.threadId,
                                turnInput.invocationId,
                              );
                            setWorkloadTurnActive(
                              turnInput.threadId,
                              this.sessionExecutionCoordinator.hasActiveTurn(
                                turnInput.threadId,
                              ),
                            );
                            throw error;
                          }
                          // The adapter refused the turn BEFORE its first
                          // provider-visible effect, so no engine was invoked
                          // and no `turn.started` was published even though
                          // `providerInvoked` is already set (it flips before
                          // `adapter.sendTurn` runs). Sources: pre-effect input
                          // validation (unsupported attachments, unadvertised
                          // capabilities); a send racing the session's running
                          // turn, which every adapter with such a guard refuses
                          // with this type (#2415); and a send while the engine
                          // runs a turn it opened itself, whose retryable code
                          // the dispatch error forwards (#2324).
                          // Same clean-refusal shape as above: retire this
                          // dispatch's boundary row and release the
                          // client-turn claim so the thread stays usable, and
                          // rethrow honestly instead of converting to
                          // indeterminate. Only a failed retirement itself
                          // falls back to indeterminate.
                          claimOutcome = 'release';
                          const retired = boundary.terminalObserved(
                            turnCorrelation?.turnId ??
                              turnInput.clientTurnId ??
                              turnInput.threadId,
                          );
                          if (error instanceof RelayedTurnRefusedError)
                            error.finishAfterSettlement(
                              retired.kind === 'applied',
                            );
                          if (retired.kind !== 'applied') {
                            claimOutcome = 'retain';
                            boundary.indeterminate(new Date().toISOString());
                            throw new SessionTurnStartIndeterminateError();
                          }
                          setWorkloadTurnActive(
                            turnInput.threadId,
                            this.sessionExecutionCoordinator.hasActiveTurn(
                              turnInput.threadId,
                            ),
                          );
                          throw error;
                        }
                        claimOutcome = 'retain';
                        boundary.indeterminate(new Date().toISOString());
                        throw new SessionTurnStartIndeterminateError(error);
                      }
                    };
                    // #484 phase A follow-up: the receiver-owned offer/binding
                    // recheck runs INSIDE the turn-effect path, adjacent to
                    // the adapter sendTurn invocation — a revocation that
                    // lands after the session start still refuses before the
                    // provider effect. The admitted coordinate is OWNED
                    // (snapshotted) before the recheck await, and the
                    // post-await verify answers against the ACTUAL
                    // persisted/runtime session — never the turn input's
                    // bare thread id, which cannot prove provider state.
                    // Without admission (ordinary dispatch, interrupted-turn
                    // recovery, credential redispatch — none carry admission
                    // context) the CENTRAL fail-closed applies: a thread
                    // whose persisted binding carries portable consent
                    // refuses here instead of executing a portable session
                    // the current offer never authorized.
                    const invokeWithReceiverAdmission = async () => {
                      this.assertConversationWorktreeForTurn(
                        turnInput.threadId,
                      );
                      await this.authorizedConversationWorkspace(
                        turnInput.threadId,
                      );
                      const turnAdmission =
                        internal?.receiverExecutionAdmission;
                      const admittedSnapshot = turnAdmission?.admitted
                        ? { ...turnAdmission.admitted }
                        : undefined;
                      if (!turnAdmission) {
                        const unadmittedConsent =
                          this.persistedPortableConsentOfThread(
                            turnInput.threadId,
                          );
                        if (unadmittedConsent)
                          throw portableRefusalForUnadmittedThread(
                            unadmittedConsent,
                          );
                        return invoke();
                      }
                      if (
                        admittedSnapshot &&
                        turnInput.threadId !== admittedSnapshot.threadId
                      )
                        throw new ReceiverExecutionRefusal(
                          'receiver_execution_unavailable',
                          'The offered Project resource is unavailable.',
                        );
                      if (!admittedSnapshot)
                        return turnAdmission.recheck().then(invoke);
                      return turnAdmission
                        .recheck()
                        .then(() => {
                          const live = this.sessionReadModel.get(
                            turnInput.threadId,
                          );
                          const persisted =
                            live ??
                            this.options.eventStore?.readSessionByThread(
                              turnInput.threadId,
                            );
                          verifyReceiverTurnEffect(
                            admittedSnapshot,
                            persisted
                              ? {
                                  threadId: persisted.threadId,
                                  cwd: persisted.cwd,
                                }
                              : undefined,
                            this.latestStartedMetadataOfThread(
                              turnInput.threadId,
                            ),
                            this.persistedPortableConsentOfThread(
                              turnInput.threadId,
                            ),
                          );
                        })
                        .then(invoke);
                    };
                    return internal?.foregroundInvocationAdmission
                      ? internal.foregroundInvocationAdmission.invoke(
                          adapter.provider === 'station-agent'
                            ? 'native-relay'
                            : 'turn',
                          {
                            threadId: turnInput.threadId,
                            // `sendTurn` carries no Agent/Project fields. The
                            // capability bound this exact thread at guarded
                            // start, so its captured identities are the only
                            // non-inferred facts available here.
                            agentId:
                              internal.foregroundInvocationAdmission.agentId,
                            projectSlug:
                              internal.foregroundInvocationAdmission.project
                                .slug,
                            message: turnInput.displayInput ?? turnInput.input,
                          },
                          invokeWithReceiverAdmission,
                        )
                      : invokeWithReceiverAdmission();
                  },
                  await (async () => {
                    const persisted =
                      this.options.eventStore?.readSessionByThread(
                        turnInput.threadId,
                      );
                    const cwd =
                      this.sessionReadModel.get(turnInput.threadId)?.cwd ??
                      persisted?.cwd;
                    if (!cwd) return undefined;
                    const identity = await resolveWorkspaceIdentity(
                      cwd,
                      persisted?.controlMode === 'read-only-attached'
                        ? 'remote'
                        : 'local',
                    );
                    return identity.kind === 'remote'
                      ? undefined
                      : identity.key;
                  })(),
                  true,
                );
              };
              try {
                result = await startTurn();
              } catch (error) {
                // #2540: a park stopped this send's engine while it waited for the
                // turn lock. Restart the engine in place outside the lock (a start
                // cannot run under this thread's turn claim), then start the turn.
                if (!(error instanceof EngineParkedDuringDispatchError))
                  throw error;
                if (
                  !(await this.materializeRecoveredSession(
                    turnInput.threadId,
                    undefined,
                    internal?.receiverExecutionAdmission,
                    respawnIntent,
                    internal?.pendingStartTarget ?? {
                      clientTurnId: submittedInput.clientTurnId,
                    },
                    engineStartAsker(context),
                  ))
                )
                  throw new Error(
                    `No provider session found for thread: ${turnInput.threadId}`,
                  );
                // The restart took real time; honour an abort sent meanwhile.
                throwIfAborted(turnInput.signal);
                result = await startTurn();
              }
            } catch (error) {
              if (error instanceof SessionTurnStartIndeterminateError)
                this.heldStartAdapters.set(turnInput.threadId, adapter);
              if (!(error instanceof SessionTurnStartIndeterminateError)) {
                this.options.eventStore?.releaseAttachmentCapacity(
                  turnInput.threadId,
                  attachmentReservationBytes,
                );
              }
              if (error instanceof ApprovalGovernanceRefusedError)
                throw await this.completeGovernanceRefusal(error, {
                  threadId: turnInput.threadId,
                  agentSlug: turnGovernance?.agentSlug,
                  capturedAgent: internal?.foregroundInvocationAdmission
                    ? {
                        approvalMode:
                          internal.foregroundInvocationAdmission.agentSpec
                            .execution?.approvalMode,
                      }
                    : undefined,
                  prior: turnGovernance?.prior,
                });
              throw error;
            }
            obtainedResult = result;
            this.acceptedTurnConfinement.set(turnInput.threadId, {
              turnId: result.turnId,
              confinement: turnInput.confinement ?? 'workspace',
              fullAccess:
                turnInput.confinement === 'host' &&
                this.approvalPosture.appliedOf(turnInput.threadId)?.mode ===
                  'never',
            });
            // Durable provider acceptance is the authoritative no-replay
            // boundary. Everything below is projection/observation and may
            // fail without making this client turn executable again.
            claimOutcome = 'resolve';
            if (turnInput.signal?.aborted) {
              // The provider accepted the turn before cancellation. A
              // successful interrupt request is not canonical terminal
              // evidence, so retain the exact accepted boundary and resolve
              // the client-turn claim to this provider turn. A later exact
              // canonical terminal event owns boundary removal.
              try {
                await this.adapterRetirement.runCleanupWithinDeadline(
                  () =>
                    adapter
                      .interruptTurn(turnInput.threadId, result.turnId)
                      .then(() => undefined),
                  `${adapter.provider} aborted turn cleanup`,
                );
              } catch (error) {
                this.warnBestEffort(
                  'Accepted provider turn interrupt request failed',
                  {
                    provider: adapter.provider,
                    threadId: turnInput.threadId,
                    turnId: result.turnId,
                    error: errorMessage(error),
                  },
                );
              }
            }
            this.modelLaunch.recordAcceptedModelLaunchPlan(
              adapter,
              turnPlan,
              'turn',
              turnRequestedOverride,
            );
            try {
              this.assertAdapterCurrentAfterCommand(adapter);
            } catch (error) {
              this.warnBestEffort(
                'Provider adapter changed after accepted turn',
                {
                  provider: adapter.provider,
                  threadId: turnInput.threadId,
                  turnId: result.turnId,
                  error: errorMessage(error),
                },
              );
            }
            try {
              adapterTurnDuration.record(performance.now() - startedAt, {
                provider: adapter.provider,
              });
              for (const attachment of attachments) {
                const attributes = {
                  provider: adapter.provider,
                  kind: attachment.kind,
                  mime_type: attachment.mimeType,
                };
                chatAttachmentsDispatched.add(1, attributes);
                chatAttachmentBytesDispatched.add(attachment.size, attributes);
              }
            } catch {
              // Accepted provider truth is authoritative over metrics.
            }
            try {
              this.persistReceipt(receipt);
            } catch (error) {
              receiptStatus = 'unavailable';
              this.warnBestEffort('Accepted turn receipt persistence failed', {
                provider: adapter.provider,
                threadId: turnInput.threadId,
                turnId: result.turnId,
                error: errorMessage(error),
              });
            }
            try {
              this.monitoringBridge.onTurnDispatched({
                provider: adapter.provider,
                threadId: turnInput.threadId,
                turnId: result.turnId,
                prompt: turnInput.displayInput ?? turnInput.input,
              });
            } catch {
              // Monitoring is an observer and cannot overturn acceptance.
            }
            return {
              receipt,
              result,
              ...(receiptStatus === 'unavailable' ? { receiptStatus } : {}),
            };
          } finally {
            privateBrief?.abandoned();
            if (ownedClientTurnClaim) {
              if (claimOutcome === 'resolve' && obtainedResult) {
                ownedClientTurnClaim.resolve(obtainedResult.turnId);
              } else if (claimOutcome === 'release') {
                ownedClientTurnClaim.release();
              } else {
                ownedClientTurnClaim.retain();
              }
            }
            // UX audit T1 review: this is the one moment the service knows
            // which provider turn a client's dispatch key produced, so it is
            // where a Stop recorded before that turn existed gets bound to
            // it. A dispatch that RELEASED its claim produced no turn, so its
            // pending cancel is discarded rather than left armed to catch an
            // unrelated later one.
            this.cooperativeStop.bindPendingTurnInterrupt(
              turnInput.threadId,
              clientTurnId,
              claimOutcome === 'resolve' ? obtainedResult?.turnId : undefined,
            );
          }
        }
        case 'interruptTurn': {
          const assertInterruptCurrent = () =>
            internal?.beforeProviderInterrupt?.(
              command.threadId,
              command.turnId,
            );
          assertInterruptCurrent();
          // A person's Stop (the route's person check) is recorded as such on
          // `session.stop-settled`, so an automation can tell it from its own
          // budget interrupt, which never reaches this command.
          const byPerson = context?.personStop === true;
          const pendingStart = this.engineStartCancels.get(command.threadId);
          if (
            pendingStart &&
            ((command.turnId !== undefined &&
              command.turnId !== pendingStart.turnId) ||
              (command.clientTurnId !== undefined &&
                command.clientTurnId !== pendingStart.clientTurnId))
          ) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: { outcome: 'no-active-turn', threadId: command.threadId },
            };
          }
          if (
            this.options.eventStore?.ownedStopTargets(command.threadId).length
          ) {
            if (internal?.beforeProviderInterrupt)
              throw new Error(
                'Exact delegated turn cancellation cannot use the Session cascade.',
              );
            const activeTurnId = this.activeTurnIdOfThread(command.threadId);
            if (command.turnId && command.turnId !== activeTurnId) {
              const result: InterruptTurnResult = {
                outcome: 'no-active-turn',
                threadId: command.threadId,
              };
              this.persistReceipt(receipt);
              return { receipt, result };
            }
            const result = await this.requestOwnedCascade(
              command.threadId,
              'cancel',
              command.turnId ?? activeTurnId,
            );
            if (!result)
              throw new Error(
                'Cascade cancellation outcome is unavailable; inspect the Session.',
              );
            this.persistReceipt(receipt);
            return { receipt, result };
          }
          // #4568: a person's respawn may still be waiting for the start
          // lease. Cancel it so no engine starts for a turn they stopped. The
          // pending cancel below still covers a start already past
          // admission, so the answer stays `pending-turn-start`.
          pendingStart?.controller.abort(new EngineStartCancelledError());
          if (pendingStart?.provisioningWorktree) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'pending-turn-start',
                threadId: command.threadId,
              },
            };
          }
          // archive#3493 residual 1: mid-materialisation there IS work to
          // cancel — the turn that triggered the start is about to be
          // announced, and the dormant branch would answer `no-active-turn`
          // and do nothing. `isDormantSessionThread` now reads a
          // materialising thread as NOT dormant, so this falls through to
          // adapter resolution, which cannot find the not-yet-bound engine
          // and takes the engine-session-not-yet path below — recording the
          // cancel for the thread's next `turn.started` and answering
          // `pending-turn-start`. No separate branch: injecting one here
          // proved redundant with that existing path.
          // archive#3476: a session restored at boot holds no engine, so
          // there is nothing running to interrupt and nothing to spawn one
          // for. Deliberately NOT materialised — starting an engine in order
          // to cancel it would be the whole defect this issue is about.
          if (this.isDormantSessionThread(command.threadId)) {
            this.persistReceipt(receipt);
            const dormant: InterruptTurnResult = {
              outcome: 'no-active-turn',
              threadId: command.threadId,
            };
            return { receipt, result: dormant };
          }
          let adapter: ProviderAdapterShape;
          try {
            adapter = await resolveOrchestrationAdapterForThread({
              threadId: command.threadId,
              threadProviders: this.threadProviders,
              requireAdapter: (provider) => this.requireAdapter(provider),
              adapters: this.options.adapterRegistry.list(),
            });
          } catch {
            assertInterruptCurrent();
            if (internal?.beforeProviderInterrupt)
              throw new Error(
                'Exact delegated turn cancellation requires a current provider Session.',
              );
            // UX audit T1 (live verification): the engine session for this
            // thread does not exist YET. A dispatched turn takes 0.5-2.6s to
            // reach `turn.started`, and refusing the whole command inside that
            // window is what made every real Stop press fail with
            // `No provider session found for thread`. Record the cancel
            // against the thread instead — `consumeAdapterEvents` applies it
            // to that thread's next `turn.started` — and say exactly that,
            // rather than claiming a stop that has not happened.
            this.cooperativeStop.recordPendingTurnInterrupt(command.threadId, {
              expiresAt: Date.now() + PENDING_TURN_INTERRUPT_TTL_MS,
              startedTurnIds: new Set<string>(),
              ...(command.clientTurnId
                ? { clientTurnId: command.clientTurnId }
                : {}),
              ...(command.turnId ? { turnId: command.turnId } : {}),
              ...(byPerson ? { byPerson: true as const } : {}),
            });
            this.persistReceipt(receipt);
            const pending: InterruptTurnResult = {
              outcome: 'pending-turn-start',
              threadId: command.threadId,
            };
            return { receipt, result: pending };
          }
          assertInterruptCurrent();
          this.assertAdapterCurrent(adapter);
          // UX audit T1: the settlement this returns is the ONLY thing that
          // knows whether the engine acknowledged (session kept warm and
          // resumable) or the budget expired and Station tore the process
          // down. It used to be discarded, which left the composer free to
          // announce "User canceled the ongoing request" for a stop whose
          // outcome nothing had computed.
          const interrupted =
            await this.cooperativeStop.interruptUserTurnCooperatively(
              adapter,
              command.threadId,
              command.turnId,
              'user',
              byPerson,
              internal?.beforeProviderInterrupt
                ? assertInterruptCurrent
                : undefined,
            );
          if (
            interrupted.outcome === 'cooperative' ||
            interrupted.outcome === 'forced'
          ) {
            // Interrupt revokes now; the later terminal append remains the
            // normal retirement/cleanup boundary for non-interrupted turns.
            const nativeTurnId = this.nativeTurnGenerations.get(
              command.threadId,
            );
            if (nativeTurnId) {
              this.nativeTurnGenerations.delete(command.threadId);
              this.nativeOutputGrants.retireTerminal(
                command.threadId,
                nativeTurnId,
              );
            }
            this.stationControlPullRequests?.retireSession(command.threadId);
          }
          this.persistReceipt(receipt);
          return { receipt, result: interrupted };
        }
        case 'inspectSteerInput': {
          const stored = this.options.eventStore?.readSteerInput(command);
          const result: SteerInputInspectionResult = stored ?? {
            outcome: this.options.eventStore ? 'not-received' : 'indeterminate',
            threadId: command.threadId,
            clientInputId: command.clientInputId,
          };
          this.persistReceipt(receipt);
          return { receipt, result };
        }
        case 'steerChildWork': {
          const store = this.options.eventStore;
          const richInput =
            typeof command.input === 'string' ? undefined : command.input;
          const input = {
            threadId: command.threadId,
            childId: command.childId,
            turnId: command.turnId,
            clientInputId: command.clientInputId,
            input:
              typeof command.input === 'string'
                ? command.input
                : command.input.text,
            ...(richInput ? { attachmentRefs: richInput.attachmentRefs } : {}),
          };
          const uncertain: SteerChildWorkResult = {
            outcome: 'indeterminate',
            threadId: command.threadId,
            clientInputId: command.clientInputId,
          };
          if (!store) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'unavailable',
                threadId: command.threadId,
              } as SteerChildWorkResult,
            };
          }
          if (context?.requestCurrent?.() !== true) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'not-authorized',
                threadId: command.threadId,
              } as SteerChildWorkResult,
            };
          }
          const prior = store.readChildSteerInput(input);
          if (prior) {
            this.persistReceipt(receipt);
            if (
              prior.outcome === 'unsupported' ||
              prior.outcome === 'no-active-task'
            )
              return { receipt, result: prior };
            return {
              receipt,
              result:
                prior.outcome === 'steered'
                  ? ({
                      outcome: 'steered',
                      threadId: command.threadId,
                      childId: command.childId,
                      turnId: prior.turnId,
                    } as SteerChildWorkResult)
                  : uncertain,
            };
          }
          const parentTurnId = activeTurnIdForEvents(
            store
              .listEventsByMethods(command.threadId, ACTIVE_TURN_FOLD_METHODS)
              .map((stored) => stored.payload),
          );
          const dormant = this.isDormantSessionThread(command.threadId);
          // With no running parent turn, only a child its adapter declares
          // outlives that turn, and that the projection still holds running
          // under this steer token, is steerable.
          let earlyAdapter: ProviderAdapterShape | undefined;
          let outlivingChild: ChildWorkItem | undefined;
          if (!parentTurnId && !dormant) {
            try {
              earlyAdapter = await resolveOrchestrationAdapterForThread({
                threadId: command.threadId,
                threadProviders: this.threadProviders,
                requireAdapter: (provider) => this.requireAdapter(provider),
                adapters: this.options.adapterRegistry.list(),
              });
            } catch {
              earlyAdapter = undefined;
            }
            outlivingChild =
              earlyAdapter &&
              this.outlivingSteerableChild(earlyAdapter, command);
          }
          if ((!parentTurnId && !outlivingChild) || dormant) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'no-active-task',
                threadId: command.threadId,
              } as SteerChildWorkResult,
            };
          }
          // The turn whose confinement the child runs under: the running
          // parent turn, else the turn that launched the outliving child.
          const confinementTurnId =
            parentTurnId ?? outlivingChild?.parent?.turnId;
          if (
            this.ranUnconfinedNowConfined(
              command.threadId,
              confinementTurnId,
            ) ||
            this.joinsFullAccessWithout(
              command.threadId,
              confinementTurnId,
              context,
            )
          ) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'confinement-changed',
                threadId: command.threadId,
              } as SteerChildWorkResult,
            };
          }
          const adapter =
            earlyAdapter ??
            (await resolveOrchestrationAdapterForThread({
              threadId: command.threadId,
              threadProviders: this.threadProviders,
              requireAdapter: (provider) => this.requireAdapter(provider),
              adapters: this.options.adapterRegistry.list(),
            }));
          this.assertAdapterCurrent(adapter);
          if (
            !adapter.steerChildWork ||
            (richInput && !adapter.childSteerImages)
          ) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'unsupported',
                threadId: command.threadId,
              } as SteerChildWorkResult,
            };
          }
          if (
            context.requestCurrent() !== true ||
            !this.sessionAuthz.canChangeSessionForCommand(
              command.threadId,
              context.userId,
              context.tenantExecutionContext,
              originNarrowed(context.clientOrigin),
            ) ||
            this.ranUnconfinedNowConfined(
              command.threadId,
              confinementTurnId,
            ) ||
            this.joinsFullAccessWithout(
              command.threadId,
              confinementTurnId,
              context,
            )
          ) {
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'not-authorized',
                threadId: command.threadId,
              } as SteerChildWorkResult,
            };
          }
          let images:
            | ReturnType<NonNullable<typeof context.resolveChildImages>>
            | undefined;
          if (richInput) {
            try {
              images = context.resolveChildImages?.();
            } catch {
              images = undefined;
            }
            if (
              !images?.length ||
              images.length !== richInput.attachmentRefs.length ||
              images.some((image) => image.kind !== 'image')
            ) {
              this.persistReceipt(receipt);
              return {
                receipt,
                result: {
                  outcome: 'attachments-unavailable',
                  threadId: command.threadId,
                } as SteerChildWorkResult,
              };
            }
          }
          // RD-1: whether this sender's words narrow the turn they go into,
          // recorded with the steer so that a restart reads the same.
          const childSteerNarrowed = this.dispatchNarrowed(
            command.threadId,
            context,
          );
          if (
            !store.claimChildSteerInput(input, {
              createdAt: new Date().toISOString(),
              ...(context.principal ? { principal: context.principal } : {}),
              ...(context.clientOrigin
                ? { clientOrigin: context.clientOrigin }
                : {}),
              narrowed: childSteerNarrowed,
            })
          ) {
            const held = store.readChildSteerInput(input);
            this.persistReceipt(receipt);
            if (
              held?.outcome === 'unsupported' ||
              held?.outcome === 'no-active-task'
            )
              return { receipt, result: held };
            return {
              receipt,
              result:
                held?.outcome === 'steered'
                  ? ({
                      outcome: 'steered',
                      threadId: command.threadId,
                      childId: command.childId,
                      turnId: held.turnId,
                    } as SteerChildWorkResult)
                  : uncertain,
            };
          }
          try {
            this.assertAdapterCurrent(adapter);
            if (
              context.requestCurrent() !== true ||
              !this.sessionAuthz.canChangeSessionForCommand(
                command.threadId,
                context.userId,
                context.tenantExecutionContext,
                originNarrowed(context.clientOrigin),
              ) ||
              this.ranUnconfinedNowConfined(
                command.threadId,
                confinementTurnId,
              ) ||
              (parentTurnId
                ? activeTurnIdForEvents(
                    store
                      .listEventsByMethods(
                        command.threadId,
                        ACTIVE_TURN_FOLD_METHODS,
                      )
                      .map((stored) => stored.payload),
                  ) !== parentTurnId
                : !this.outlivingSteerableChild(adapter, command))
            ) {
              this.persistReceipt(receipt);
              return { receipt, result: uncertain };
            }
            // RD-1: the child's Station tools answer through this chat's
            // caller, so a narrowed sender narrows the turn before the
            // engine has the instruction (as a steer into the turn does).
            if (childSteerNarrowed)
              this.narrowedTurns.set(command.threadId, true);
            let timeout: ReturnType<typeof setTimeout> | undefined;
            const result = await Promise.race([
              adapter.steerChildWork(
                command.threadId,
                command.childId,
                command.turnId,
                input.input,
                ...(images ? [images] : []),
              ),
              new Promise<never>((_, reject) => {
                timeout = setTimeout(
                  () =>
                    reject(new Error('Child steer acknowledgement timed out.')),
                  10_000,
                );
              }),
            ]).finally(() => clearTimeout(timeout));
            if (
              !result ||
              typeof result !== 'object' ||
              !('outcome' in result) ||
              typeof result.outcome !== 'string' ||
              !['steered', 'unsupported', 'no-active-task'].includes(
                result.outcome,
              )
            )
              throw new Error('Invalid child steer acknowledgement.');
            if (result.outcome !== 'steered') {
              store.refuseChildSteerInput(input, result.outcome);
              this.persistReceipt(receipt);
              return {
                receipt,
                result: {
                  outcome: result.outcome,
                  threadId: command.threadId,
                } as SteerChildWorkResult,
              };
            }
            if (result.turnId !== command.turnId)
              throw new Error('Child steer acknowledgement target changed.');
            this.assertAdapterCurrentAfterCommand(adapter);
            store.confirmChildSteerInput(input);
            this.persistReceipt(receipt);
            return {
              receipt,
              result: {
                outcome: 'steered',
                threadId: command.threadId,
                childId: command.childId,
                turnId: result.turnId,
              } as SteerChildWorkResult,
            };
          } catch {
            this.persistReceipt(receipt);
            return { receipt, result: uncertain };
          }
        }
        case 'steerTurn': {
          const steerInput = command.clientInputId
            ? {
                threadId: command.threadId,
                clientInputId: command.clientInputId,
                input: command.input,
                turnId: command.turnId,
              }
            : undefined;
          const storedSteer =
            steerInput && this.options.eventStore?.readSteerInput(steerInput);
          if (storedSteer) {
            this.persistReceipt(receipt);
            return { receipt, result: storedSteer };
          }

          const recordedSession =
            this.sessionReadModel.get(command.threadId) ??
            this.options.eventStore?.readSessionByThread(command.threadId);
          const knownProvider =
            this.threadProviders.get(command.threadId) ??
            recordedSession?.provider;
          const refuseSteer = (result: SteerTurnResult, engine: string) => {
            orchestrationSteerDispatches.add(1, {
              outcome: result.outcome,
              engine,
            });
            steerMetricRecorded = true;
            this.persistReceipt(receipt);
            return { receipt, result };
          };
          if (this.isDormantSessionThread(command.threadId))
            return refuseSteer(
              { outcome: 'no-active-turn', threadId: command.threadId },
              knownProvider ?? 'unknown',
            );
          if (knownProvider && !this.options.adapterRegistry.get(knownProvider))
            return refuseSteer(
              {
                outcome: 'unsupported-engine',
                threadId: command.threadId,
                engineId: knownProvider,
                engineName: engineDisplayLabel(knownProvider) ?? 'Engine',
              },
              knownProvider,
            );
          let adapter: ProviderAdapterShape;
          try {
            adapter = await resolveOrchestrationAdapterForThread({
              threadId: command.threadId,
              threadProviders: this.threadProviders,
              requireAdapter: (provider) => this.requireAdapter(provider),
              adapters: this.options.adapterRegistry.list(),
            });
          } catch (error) {
            if (
              !(error instanceof OrchestrationProviderSessionNotFoundError) ||
              recordedSession ||
              this.materializingSessions.has(command.threadId)
            )
              throw error;
            return refuseSteer(
              { outcome: 'no-active-turn', threadId: command.threadId },
              knownProvider ?? 'unknown',
            );
          }
          const matrix = ENGINE_CAPABILITY_MATRICES[adapter.provider];
          const engineId =
            matrix?.engineId ??
            (adapter.metadata ? engineIdForAdapter(adapter) : adapter.provider);
          steerMetricEngine = engineId;
          const engineName =
            engineDisplayLabel(engineId) ??
            adapter.metadata?.displayName ??
            'Engine';
          const durability = readProviderDurabilityProfile(adapter.metadata);
          if (
            !durability ||
            durability.steerPlacement.state === 'none' ||
            !adapter.steerTurn ||
            adapter.canSteerTurn?.(command.threadId) === false
          ) {
            const result: SteerTurnResult = {
              outcome: 'unsupported-engine',
              threadId: command.threadId,
              engineId,
              engineName,
            };
            return refuseSteer(result, engineId);
          }
          // archive#3559: `activeTurnIdForEvents` folds via `nextActiveTurnId`,
          // which reads only `ACTIVE_TURN_FOLD_METHODS` and treats every
          // other canonical method as a pass-through no-op — so narrowing
          // the query to that shared list is bit-identical to folding the
          // full log (pinned by a differential test against every canonical
          // method, alongside `InternalStopSuppression.arm`'s narrowing —
          // see its docblock for the same idiom and the cost breakdown: row
          // count and `JSON.parse` savings, NOT attachment-blob hydration,
          // which fires only on `turn.started` and is paid identically
          // either way). Importing the constant, rather than a third
          // hand-duplicated literal, keeps this call site and
          // `InternalStopSuppression.arm` from drifting from EACH OTHER — it
          // does not, by itself, keep either in lockstep with
          // `nextActiveTurnId` gaining a sixth fold-relevant branch (a
          // hand-typed literal here would be no more exposed to that than
          // the constant is). That protection is the differential test's
          // job: it replays every non-fold-relevant method a second time
          // while a turn is genuinely open, so a sixth branch excluded from
          // this list diverges observably instead of firing into untracked
          // state.
          const activeTurnId = activeTurnIdForEvents(
            (
              this.options.eventStore?.listEventsByMethods(
                command.threadId,
                ACTIVE_TURN_FOLD_METHODS,
              ) ?? []
            ).map((stored) => stored.payload),
          );
          if (
            !activeTurnId ||
            (command.turnId && command.turnId !== activeTurnId)
          ) {
            const result: SteerTurnResult = {
              outcome: 'no-active-turn',
              threadId: command.threadId,
            };
            orchestrationSteerDispatches.add(1, {
              outcome: result.outcome,
              engine: engineId,
            });
            steerMetricRecorded = true;
            this.persistReceipt(receipt);
            return { receipt, result };
          }
          // #2898: a turn that started unconfined, where `workspace` applies
          // now (its device grantor lost full access), finishes as it is, but
          // is not given new instructions: those go in a new turn, which runs
          // confined. A widening (a recorded `never`) never refuses a steer.
          // The same for a sender who may not use the full access this turn
          // runs with: their message runs next, without it.
          if (
            this.ranUnconfinedNowConfined(command.threadId, activeTurnId) ||
            this.joinsFullAccessWithout(command.threadId, activeTurnId, context)
          ) {
            const result: SteerTurnResult = {
              outcome: 'confinement-changed',
              threadId: command.threadId,
            };
            orchestrationSteerDispatches.add(1, {
              outcome: result.outcome,
              engine: engineId,
            });
            steerMetricRecorded = true;
            this.persistReceipt(receipt);
            return { receipt, result };
          }
          // archive#4075 stage 2 review round 1 (F2, MEDIUM/HIGH): a
          // steer's `turn.started (inputKind:'steer')` reuses the SAME
          // turnId as the turn it steers, so two concurrent steers on one
          // thread collide on the exact same `ClientOriginTurnPropagation`
          // key regardless of whether either carries a `clientOrigin`/
          // `principal` to reserve (`begin()`'s own `false` return
          // conflates "nothing to reserve" with "already reserved" — see
          // `inFlightSteers`'s docblock). This is the one true
          // serialization gate: a second steer arriving while an earlier
          // one on the SAME thread hasn't settled yet is refused outright,
          // never touching `begin`/`cancel`/`settle` for a slot this call
          // never won — a refused steer is honest; a misattributed one is
          // not.
          if (this.inFlightSteers.has(command.threadId)) {
            const result: SteerTurnResult = {
              outcome: 'concurrent-steer',
              threadId: command.threadId,
            };
            orchestrationSteerDispatches.add(1, {
              outcome: result.outcome,
              engine: engineId,
            });
            steerMetricRecorded = true;
            this.persistReceipt(receipt);
            return { receipt, result };
          }
          this.inFlightSteers.add(command.threadId);
          let providerInvoked = false;
          try {
            try {
              let steerInvocationId: string | undefined;
              const early = await this.withCurrentSkillExperience<
                SteerTurnResult | undefined
              >(command.threadId, async () => {
                this.assertAdapterCurrent(adapter);
                if (internal?.steerTargetIsCurrent?.() === false)
                  return {
                    outcome: 'no-active-turn',
                    threadId: command.threadId,
                  };
                if (
                  steerInput &&
                  !this.options.eventStore?.claimSteerInput(steerInput)
                )
                  return (
                    this.options.eventStore?.readSteerInput(steerInput) ?? {
                      outcome: 'indeterminate',
                      threadId: command.threadId,
                      clientInputId: steerInput.clientInputId,
                    }
                  );
                // RD-1: a narrowed steer narrows the turn it joins; a wider
                // one never widens it.
                this.narrowRunningTurnFor(command.threadId, context);
                this.clientOriginTurns.begin(
                  command.threadId,
                  context?.clientOrigin,
                  context?.principal,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  internal?.personAuthored ? 'person' : undefined,
                );
                steerInvocationId =
                  this.sessionExecutionCoordinator.invocationForTurn(
                    command.threadId,
                    activeTurnId,
                  );
                if (steerInvocationId)
                  this.clientOriginTurns.bindInvocation(
                    command.threadId,
                    steerInvocationId,
                  );
                try {
                  providerInvoked = true;
                  await adapter.steerTurn!(
                    command.threadId,
                    command.input,
                    activeTurnId,
                  );
                } catch (steerError) {
                  // The durable claim stays held because engine acceptance is unknown.
                  for (const held of this.clientOriginTurns.cancel(
                    command.threadId,
                  ))
                    this.projectAndPublishEvent(held);
                  throw steerError;
                }
              });
              if (early) {
                if (early.outcome === 'no-active-turn')
                  return refuseSteer(early, engineId);
                this.persistReceipt(receipt);
                return { receipt, result: early };
              }
              const earlySteerOriginEvent = this.clientOriginTurns.settle(
                command.threadId,
                activeTurnId,
                context?.clientOrigin,
                context?.principal,
                undefined,
                undefined,
                steerInvocationId,
              );
              if (earlySteerOriginEvent) {
                this.projectAndPublishEvent(earlySteerOriginEvent);
              }
              const legacySteerEvent = this.clientOriginTurns.takeLegacyRouting(
                command.threadId,
                activeTurnId,
              );
              if (legacySteerEvent)
                this.projectAndPublishEvent(legacySteerEvent);
              this.assertAdapterCurrentAfterCommand(adapter);
            } catch (error) {
              if (
                !providerInvoked &&
                error instanceof ClientTurnInputConflictError
              )
                throw error;
              if (steerInput) {
                const result: SteerTurnResult = {
                  outcome: 'indeterminate',
                  threadId: command.threadId,
                  clientInputId: steerInput.clientInputId,
                };
                this.persistReceipt(receipt);
                return { receipt, result };
              }

              if (
                error instanceof ProviderTurnEndedError ||
                !this.isAdapterCurrent(adapter)
              ) {
                const result: SteerTurnResult = {
                  outcome: 'no-active-turn',
                  threadId: command.threadId,
                };
                orchestrationSteerDispatches.add(1, {
                  outcome: result.outcome,
                  engine: engineId,
                });
                steerMetricRecorded = true;
                this.persistReceipt(receipt);
                return { receipt, result };
              }
              throw error;
            }
          } finally {
            this.inFlightSteers.delete(command.threadId);
          }
          if (steerInput) {
            try {
              this.options.eventStore!.confirmSteerInput(
                steerInput,
                activeTurnId,
              );
            } catch {
              const result: SteerTurnResult = {
                outcome: 'indeterminate',
                threadId: command.threadId,
                clientInputId: steerInput.clientInputId,
              };
              this.persistReceipt(receipt);
              return { receipt, result };
            }
          }
          const result: SteerTurnResult = {
            outcome: 'steered',
            threadId: command.threadId,
            turnId: activeTurnId,
          };
          orchestrationSteerDispatches.add(1, {
            outcome: result.outcome,
            engine: engineId,
          });
          steerMetricRecorded = true;
          this.persistReceipt(receipt);
          return { receipt, result };
        }
        case 'respondToRequest': {
          // #3071: before adapter resolution, so a settled request is
          // refused by Station with one code whatever holds the thread.
          const settledRefusal = this.settledRequestRefusal(
            command.threadId,
            command.requestId,
          );
          if (settledRefusal)
            throw new RequestEventGuardError(
              'request_event_changed',
              settledRefusal,
            );
          const logRead = this.serverLogReads.get(command.threadId);
          if (logRead?.requestId === command.requestId) {
            if (
              context?.serverLogReadDecisionAuthorized?.() !== true ||
              command.expectedRequestEventId !== logRead.eventId ||
              this.activeTurnIdOfThread(command.threadId) !== logRead.turnId ||
              (command.decision !== 'accept' &&
                command.decision !== 'acceptForSession' &&
                command.decision !== 'decline')
            )
              throw new RequestEventGuardError(
                'request_event_changed',
                'The Station owner must answer the current log request in chat.',
              );
            if (
              !logRead.settle(
                command.decision === 'decline' ? 'denied' : 'approved',
              )
            )
              throw new RequestEventGuardError(
                'request_verification_unavailable',
                'Station could not record the server log decision.',
              );
            if (command.decision === 'acceptForSession')
              this.serverLogReadGrants.add(command.threadId);
            this.persistReceipt(receipt);
            return { receipt, result: undefined };
          }
          // #6067: Station's own question about work a chat's default tools
          // want to start. Only a person's answer through the request route
          // settles it; it never reaches an adapter.
          const targetQuestion = this.defaultToolsTargetQuestion(
            command.threadId,
            command.requestId,
          );
          if (targetQuestion) {
            // Second review, finding 1: only an answer a person typed into
            // one of Station's own apps settles it (`personTypedRequest`).
            // The CLI, another Station's device, a Station Control call and
            // anything an agent may have sent are refused, whoever they act
            // for: an agent with a shell can drive each of those.
            if (
              context?.personAnswer !== true ||
              context.personTypedAnswer !== true ||
              (command.decision !== 'accept' &&
                command.decision !== 'decline' &&
                command.decision !== 'cancel')
            )
              throw new RequestEventGuardError(
                'request_event_changed',
                DEFAULT_TOOLS_TARGET_PERSON_REQUIRED_MESSAGE,
              );
            // Finding 2: a question no call waits on, or whose turn has
            // ended, is stale. Answering it starts nothing; it is closed.
            if (
              !this.defaultToolsTargetLive(
                command.threadId,
                targetQuestion.event,
              )
            ) {
              this.closeDefaultToolsTarget(
                command.threadId,
                targetQuestion.event,
              );
              throw new RequestEventGuardError(
                'request_event_changed',
                DEFAULT_TOOLS_TARGET_STALE_MESSAGE,
              );
            }
            this.answerDefaultToolsTarget(
              command.threadId,
              command.requestId,
              targetQuestion,
              command.decision,
            );
            this.persistReceipt(receipt);
            return { receipt, result: undefined };
          }
          const adapter = await resolveOrchestrationAdapterForThread({
            threadId: command.threadId,
            threadProviders: this.threadProviders,
            requireAdapter: (provider) => this.requireAdapter(provider),
            adapters: this.options.adapterRegistry.list(),
          });
          this.assertAdapterCurrent(adapter);
          const currentQuestionRequest =
            this.options.eventStore?.readCurrentRequestEvent(
              command.threadId,
              command.requestId,
            );
          // #3390: a form input request — a harness question or a tool
          // server's elicitation, read through one reader whether the event
          // was stored before or after #3390. Accepted content must fit the
          // form the person was actually shown — this exact opened event —
          // and is refused with a reason otherwise; never coerced or cut to
          // fit. This runs whatever the client checked: a client is not
          // trusted to have run the same validator.
          // docs/design/event-content-spill.md: a request whose content was
          // stored out of line is allowed only by a client that loaded it
          // whole. The digest binds this exact stored event (references hash
          // their bodies); decline and cancel never need it.
          //
          // A form is exempt. Its answer is the person's content, validated
          // below against the form itself (`inputRequest`, `mcpElicitation`
          // or `questionnaire`), which the planner never spills, so every
          // form surface shows the whole form. Accepting runs nothing the
          // spilled fields describe: they are the asker's own copy of the
          // questions (Claude's `toolInput` for AskUserQuestion) or display
          // text, and the engine receives only the validated answer. A form
          // cannot be answered `acceptForSession` (refused below).
          const contentRequest =
            currentQuestionRequest?.state === 'found' &&
            currentQuestionRequest.event.payload.method === 'request.opened'
              ? currentQuestionRequest.event.payload
              : undefined;
          //
          // The gate also covers content bound to the request: a gated tool
          // call's spilled arguments (a Codex file change's diff lives only in
          // its `tool.started`), so the digest then covers their references.
          // The one definition (approvalContentBinding) is also what the
          // binding route serves to clients.
          const contentStore = this.options.eventStore;
          const binding =
            contentRequest && contentStore
              ? approvalContentBinding(contentRequest, (callIds) =>
                  contentStore.boundToolStartedEvents(
                    command.threadId,
                    callIds,
                  ),
                )
              : undefined;
          if (
            binding?.required &&
            (command.decision === 'accept' ||
              command.decision === 'acceptForSession') &&
            (command.expectedRequestEventId !== binding.requestEventId ||
              command.viewedContentDigest !== binding.viewedContentDigest)
          )
            throw new RequestEventGuardError(
              'request_content_not_loaded',
              'Load the full request before allowing it.',
            );
          const allowedDecisions =
            contentRequest?.allowedDecisions ??
            (contentRequest &&
            binding?.required &&
            contentStore &&
            command.viewedContentDigest === binding.viewedContentDigest
              ? contentStore.resolveCanonicalEventContent(contentRequest)
                  .allowedDecisions
              : undefined);
          if (
            allowedDecisions &&
            !allowedDecisions.some(
              (choice) =>
                choice.decision === command.decision &&
                (choice.decision === 'cancel' ||
                  choice.sessionGrantScope === command.sessionGrantScope),
            )
          )
            throw new RequestEventGuardError(
              'request_verification_unavailable',
              'Open the request to review its current choices.',
            );
          const inputForm = inputRequestFromRequestEvent(
            currentQuestionRequest?.state === 'found' &&
              currentQuestionRequest.event.payload.method === 'request.opened'
              ? currentQuestionRequest.event.payload
              : undefined,
          );
          let inputContent:
            | ReturnType<typeof validateInputRequestContent>
            | undefined;
          if (
            inputForm ||
            command.content !== undefined ||
            command.answers !== undefined
          ) {
            if (
              !inputForm ||
              !command.expectedRequestEventId ||
              command.decision === 'acceptForSession'
            )
              throw new RequestEventGuardError(
                'request_verification_unavailable',
                'Inspect the current request before answering it.',
              );
            if (command.content !== undefined && command.answers !== undefined)
              throw new Error('Send the answer once, as content.');
            if (command.decision === 'accept') {
              const submitted =
                command.content ??
                (command.answers !== undefined
                  ? harnessAnswersToInputContent(inputForm, command.answers)
                  : undefined);
              if (submitted === undefined)
                throw new Error('Fill in the form before sending it.');
              inputContent = validateInputRequestContent(inputForm, submitted);
            } else if (
              command.content !== undefined ||
              command.answers !== undefined
            )
              throw new Error(
                'A declined or cancelled request cannot carry an answer.',
              );
          }

          const assertAnswerCurrent = () => {
            if (command.expectedRequestEventId !== undefined) {
              if (context?.requestCurrent && !context.requestCurrent())
                throw new RequestEventGuardError(
                  'request_verification_unavailable',
                  'Request authority changed before the decision.',
                );
              // Adapter resolution can await. Recheck authorization and the exact
              // current request immediately before its synchronous adapter handoff.
              if (
                context?.userId !== undefined &&
                !this.sessionAuthz.canReadSessionForCommand(
                  command.threadId,
                  context.userId,
                  context.tenantExecutionContext,
                )
              )
                throw new RequestEventGuardError(
                  'request_verification_unavailable',
                  'This request is no longer available to you.',
                );
              const inspected = this.inspectAttentionRequest(
                {
                  threadId: command.threadId,
                  requestId: command.requestId,
                  requestEventId: command.expectedRequestEventId,
                },
                INTERNAL_SESSION_READ_SCOPE,
              );
              if (!inspected || inspected.state === 'unavailable') {
                throw new RequestEventGuardError(
                  'request_verification_unavailable',
                  'This request could not be verified. Inspect it again before responding.',
                );
              }
              if (inspected.state !== 'open')
                throw new RequestEventGuardError(
                  'request_event_changed',
                  inspected.message,
                );
              if (inspected.provider !== adapter.provider)
                throw new RequestEventGuardError(
                  'request_event_changed',
                  'The request engine changed. Inspect the current request before responding.',
                );
              if (!inspected.canRespond)
                throw new RequestEventGuardError(
                  'request_verification_unavailable',
                  'This session cannot currently answer the request.',
                );
            }
          };
          assertAnswerCurrent();
          // #484 continuation: a portable thread answers a provider request
          // ONLY under a fresh admission naming its exact association —
          // rechecked here, after the request-verification awaits above and
          // adjacent to the adapter effect, and verified against the ACTUAL
          // persisted/runtime session (never the command's bare thread id).
          // Without admission a marked thread refuses instead of answering a
          // portable session the current offer never authorized. Deliberately
          // no cold materialisation: answering needs a live engine holding
          // the open request, and spawning one to answer would be new
          // execution authority — a dormant portable thread refuses here
          // through adapter resolution, with no provider effect.
          {
            const respondAdmission = internal?.receiverExecutionAdmission;
            const respondAdmitted = respondAdmission?.admitted
              ? { ...respondAdmission.admitted }
              : undefined;
            if (!respondAdmission) {
              const unadmittedConsent = this.persistedPortableConsentOfThread(
                command.threadId,
              );
              if (unadmittedConsent)
                throw portableRefusalForUnadmittedThread(unadmittedConsent);
            } else {
              if (
                respondAdmitted &&
                command.threadId !== respondAdmitted.threadId
              )
                throw new ReceiverExecutionRefusal(
                  'receiver_execution_unavailable',
                  'The offered Project resource is unavailable.',
                );
              await respondAdmission.recheck();
              if (respondAdmitted) {
                const live =
                  this.sessionReadModel.get(command.threadId) ??
                  this.options.eventStore?.readSessionByThread(
                    command.threadId,
                  );
                verifyReceiverTurnEffect(
                  respondAdmitted,
                  live ? { threadId: live.threadId, cwd: live.cwd } : undefined,
                  this.latestStartedMetadataOfThread(command.threadId),
                  this.persistedPortableConsentOfThread(command.threadId),
                );
              }
            }
          }
          // #2915: read before the answer resolves the request. An
          // "Auto-accept file edits for this session" answer lasts until the
          // user changes mode only because it records Auto, which needs
          // `setApprovalMode` authority. Without it (the delegated respond
          // path, the approval inbox) the answer is a one-call `accept`, so
          // the engine is never switched to acceptEdits with no decision to
          // undo it. With it, the standing decision is kept: any decision
          // recorded while the engine takes the answer wins.
          // #4518: under a managed ceiling below Auto the answer would switch
          // the engine to acceptEdits past the ceiling, so it is downgraded
          // to the one-call accept too.
          // An `all` answer is the widest session choice. An adapter that
          // does not declare it takes the plain per-tool grant, which is
          // narrower: the scope is dropped before anything reads the answer,
          // so it is judged (an edit-mode answer included) exactly as an
          // unscoped session answer.
          const allElsewhere =
            command.sessionGrantScope === 'all' &&
            !adapter.metadata.sessionGrantScopes?.includes('all');
          const requestedScope = allElsewhere
            ? undefined
            : command.sessionGrantScope;
          const editModeAnswer = this.isEditModeSessionAnswer(
            allElsewhere
              ? {
                  threadId: command.threadId,
                  requestId: command.requestId,
                  decision: command.decision,
                }
              : command,
            adapter.provider,
          )
            ? context?.approvalModeAuthority === true &&
              !managedCeilingRefuses('auto')
              ? { standing: this.approvalPosture.decision(command.threadId) }
              : 'downgrade'
            : undefined;
          // A `rule` answer is the narrowest session choice. Only the Claude
          // adapter that declares it honours it; any other adapter would read
          // it as the per-tool grant, which is wider, so it is a one-call
          // accept there.
          const ruleElsewhere =
            command.decision === 'acceptForSession' &&
            command.sessionGrantScope === 'rule' &&
            !adapter.metadata.sessionGrantScopes?.includes('rule');
          const decision =
            editModeAnswer === 'downgrade' || ruleElsewhere
              ? 'accept'
              : command.decision;
          // #2344: an adapter that records the decision itself (the Station
          // agent's ApprovalRegistry) attributes the approving device, as the
          // old `/tool-approval` path did. Passed only when there is one, so
          // an adapter never sees a context it cannot use.
          const grantScope =
            decision === 'acceptForSession' ? requestedScope : undefined;
          if (
            grantScope === 'all' &&
            contentRequest &&
            contentRequest.payload?.sessionGrantAll !== true
          )
            throw new RequestEventGuardError(
              'request_verification_unavailable',
              'This request does not offer Allow everything for this session.',
            );
          const requestContext =
            inputForm || context?.clientOrigin || grantScope
              ? {
                  ...(grantScope ? { sessionGrantScope: grantScope } : {}),
                  ...(context?.clientOrigin
                    ? { clientOrigin: context.clientOrigin }
                    : {}),
                  ...(inputContent ? { inputContent } : {}),
                  ...(inputForm && command.expectedRequestEventId
                    ? { expectedRequestEventId: command.expectedRequestEventId }
                    : {}),
                }
              : undefined;
          const answer = () => {
            assertAnswerCurrent();
            return requestContext
              ? adapter.respondToRequest(
                  command.threadId,
                  command.requestId,
                  decision,
                  requestContext,
                )
              : adapter.respondToRequest(
                  command.threadId,
                  command.requestId,
                  decision,
                );
          };
          // #3483: recorded before the engine hears the answer, so its next
          // call through a Station seam finds the approval.
          if (
            context?.personAnswer === true &&
            (decision === 'accept' || decision === 'acceptForSession') &&
            currentQuestionRequest?.state === 'found'
          ) {
            const opened = currentQuestionRequest.event.payload as {
              requestType?: unknown;
              payload?: { toolName?: unknown };
            };
            if (opened.requestType === 'approval')
              recordPersonApprovedExternalTool(
                command.threadId,
                opened.payload?.toolName,
              );
          }
          if (
            command.expectedSkillExperience &&
            (decision === 'accept' || decision === 'acceptForSession')
          ) {
            if (!this.skillExperienceRuntime)
              throw new SkillExperienceUnavailableError(
                'Skill experience execution is unavailable.',
              );
            await this.skillExperienceRuntime.admitFrame(
              command.threadId,
              command.expectedSkillExperience,
              answer,
            );
          } else {
            await (decision === 'accept' || decision === 'acceptForSession'
              ? this.withCurrentSkillExperience(command.threadId, answer)
              : answer());
          }
          this.assertAdapterCurrentAfterCommand(adapter);
          if (editModeAnswer && editModeAnswer !== 'downgrade')
            this.recordEditModeAutoPosture(
              command.threadId,
              adapter.provider,
              editModeAnswer.standing,
              context,
            );
          this.persistReceipt(receipt);
          return { receipt, result: undefined };
        }
        case 'setApprovalMode': {
          // #2436: a posture decision is recorded, not applied: the next
          // session start or turn start applies it, whatever path sends
          // that turn. Authorization above is the same as every command on
          // this session (the tier that already sends `approvalMode` on a
          // turn), so this grants no authority that did not exist.
          const provider = this.threadProviderForPosture(command.threadId);
          if (!provider) {
            throw new Error(`Session not found: ${command.threadId}`);
          }
          if (!this.approvalKnobForThread(command.threadId, provider)) {
            throw new SendTurnRefusedError(
              'This engine has no approval control.',
              'input_unsupported',
            );
          }
          const result = this.recordApprovalModeDecision({
            threadId: command.threadId,
            provider,
            approvalMode: command.approvalMode,
            basedOnSequence: command.basedOnSequence,
            ...(context?.clientOrigin
              ? { clientOrigin: context.clientOrigin }
              : {}),
            ...(context?.principal ? { principal: context.principal } : {}),
          });
          this.persistReceipt(receipt);
          return { receipt, result };
        }
        case 'stopSession': {
          await this.stopSessionNow(command.threadId);
          this.persistReceipt(receipt);
          return { receipt, result: undefined };
        }
        case 'releaseUnknownOwnedWork': {
          if (command.confirmation !== 'child-process-may-still-be-running')
            throw new Error(
              'Confirm that child processes may still be running.',
            );
          const store = this.options.eventStore;
          if (!store) throw new Error('Cascade event store is unavailable.');
          store.requestCascadeRecheck(command.threadId);
          await this.reconcileCascadeStops();
          await this.sessionExecutionCoordinator.runLifecycleTransition(
            command.threadId,
            async () => {
              if (context?.requestCurrent?.() === false)
                throw new Error(
                  'Authorization expired before releasing child cleanup.',
                );
              if (
                this.sessionAdapters.has(command.threadId) ||
                this.materializingSessions.has(command.threadId) ||
                this.startingSessionThreads.has(command.threadId)
              )
                await this.stopSessionNow(command.threadId, false);
              store.requestCascadeRecheck(command.threadId);
              await this.reconcileCascadeStops();
              if (context?.requestCurrent?.() === false)
                throw new Error(
                  'Authorization expired before releasing child cleanup.',
                );
              store.deleteThread(command.threadId, {
                releaseUnknownOwnedWork: true,
              });
              // Reuse the deleted-thread gate so late provider events cannot
              // recreate a Session the user explicitly removed.
              this.markDraftDiscarded(command.threadId);
              this.forgetThreadState(command.threadId, {
                policyThreads: true,
                flowBoundThreads: true,
                ownerCache: true,
                turnProgress: true,
              });
            },
          );
          this.persistReceipt(receipt);
          return { receipt, result: undefined };
        }
        case 'discardDraft': {
          await this.discardDraftSession(command.threadId, context ?? {});
          // Persisted AFTER the delete on purpose: `deleteThread` removes
          // every receipt of the thread, and this one is the record of who
          // discarded it.
          this.persistReceipt(receipt);
          return { receipt, result: undefined };
        }
      }
    } catch (error) {
      if (command.type === 'steerTurn' && !steerMetricRecorded) {
        orchestrationSteerDispatches.add(1, {
          outcome: 'failed',
          engine: steerMetricEngine,
        });
      }
      const failedReceipt = {
        ...receipt,
        status:
          error instanceof IdleRestartPendingError ||
          error instanceof ModelLaunchPlanUnavailableError ||
          error instanceof SendTurnRefusedError ||
          error instanceof SessionReattachConflictError ||
          error instanceof SessionEndedError ||
          // archive#3493 fix round: a Stop refused because the session is
          // still starting is a refusal to act, not a failed action.
          error instanceof SessionStopWhileStartingError ||
          // #2312: not a Draft (or not its conversation's only Session).
          error instanceof DraftDiscardRefusedError ||
          error instanceof DraftDiscardNotAuthorizedError ||
          error instanceof DraftDiscardedError ||
          error instanceof DraftDiscardBusyError ||
          retryableAdapterRefusalCode(error) !== undefined ||
          error instanceof RequestEventGuardError ||
          // #484 continuation: a portable refusal is a refusal to act, not
          // a failed action — and its closed code must survive the wrapper
          // so routes answer the exact 403 (never a 400 with a bare
          // message) and session-turn-boundary receipts stay truthful.
          error instanceof ContinuationWorkspaceError ||
          error instanceof ReceiverExecutionRefusal ||
          error instanceof TurnIdempotencySettledError ||
          // #2494: a respawn refused for its confinement started nothing.
          // #4518: so did any start the adapter settled as refused (the
          // managed approval ceiling, a model the engine did not offer),
          // reached here when a send lazily starts a dormant session.
          error instanceof SessionStartRefusedError ||
          error instanceof SessionStartHeldError
            ? ('rejected' as const)
            : ('failed' as const),
      };
      // Every refusal that reaches this catch passed the authorization gate
      // above: it is evidence about the session, not about the caller
      // (#2310 review F3).
      this.persistReceipt(
        failedReceipt,
        // #2312: both are refusals about the caller's standing or a session
        // that no longer exists — not evidence about the session under this
        // id, which a Draft/first-send fold must not count.
        error instanceof DraftDiscardNotAuthorizedError ||
          error instanceof DraftDiscardedError
          ? 'authorization'
          : 'execution',
      );
      throw new OrchestrationCommandDispatchError(
        errorMessage(error),
        failedReceipt,
        undefined,
        'persisted',
        error instanceof SessionTurnStartIndeterminateError,
        // Narrowly forwarded: the ended-session refusal carries its code
        // through the wrapper so clients can translate it. Other
        // inner errors keep their existing (message-only) projection
        // deliberately — widening which codes leak through this seam is a
        // separate, per-code decision.
        // #484 continuation: a portable refusal's closed code is already a
        // public contract (fixed copy per code, 403-mapped at every route),
        // so it survives here exactly like the ended-session code.
        // #2300/#2324: a retryable adapter refusal's code is forwarded so the
        // client's queue keeps the send for a retry instead of dropping it
        // as a definitive rejection.
        // An attachment refusal's code is forwarded (NOT retryable) so the
        // client can say the same send will be refused again instead of
        // offering a blind retry. #3290: so is an approval-governance
        // refusal, whose next step is a configuration or mode change.
        // A held turn start's code: nothing was sent, and the client says
        // what will clear it instead of "try again".
        error instanceof SessionEndedError ||
          error instanceof SessionTurnStartHeldError ||
          error instanceof SessionTurnStartBusyError ||
          error instanceof SessionStopWhileStartingError ||
          error instanceof DraftDiscardRefusedError ||
          error instanceof DraftDiscardedError ||
          error instanceof DraftDiscardBusyError ||
          error instanceof RequestEventGuardError ||
          error instanceof ContinuationWorkspaceError ||
          error instanceof ReceiverExecutionRefusal ||
          error instanceof AttachmentInputUnsupportedError ||
          error instanceof TurnIdempotencySettledError ||
          error instanceof ApprovalGovernanceRefusedError ||
          error instanceof ClientTurnInputConflictError ||
          error instanceof TurnSubmissionUnsupportedError ||
          // #2494: the closed confinement refusal codes are a public
          // contract (`CONFINEMENT_REFUSAL_CODES`), not retryable as sent.
          // #4518: every start refusal's code is a closed
          // `ProviderFailureCode`, which the start route already forwards;
          // a send that starts the session lazily forwards it the same way.
          error instanceof SessionStartRefusedError ||
          error instanceof SessionStartHeldError ||
          // A send that starts the engine of a reopened chat: the chat route
          // tells the person how to go on from it.
          error instanceof SessionStartIndeterminateError
          ? error.code
          : error instanceof SendTurnRefusedError &&
              'code' in error &&
              typeof error.code === 'string'
            ? error.code
            : retryableAdapterRefusalCode(error),
        error instanceof SendTurnRefusedError ||
          error instanceof ProviderRefusalError ||
          error instanceof SessionStartRefusedError
          ? error
          : undefined,
      );
    } finally {
      if (dispatchedTurnThread !== undefined) {
        const remaining =
          (this.sendTurnsInDispatch.get(dispatchedTurnThread) ?? 1) - 1;
        if (remaining > 0)
          this.sendTurnsInDispatch.set(dispatchedTurnThread, remaining);
        else this.sendTurnsInDispatch.delete(dispatchedTurnThread);
      }
    }
    // Unreachable (the switch is exhaustive and every arm returns or throws);
    // a `finally` stops TypeScript proving that for itself.
    const unhandled: never = command;
    throw new Error(`Unhandled orchestration command: ${String(unhandled)}`);
  }

  /**
   * Stop the engine of a Session that a model-change successor replaced before
   * it ever ran a turn (see `ConversationLineage`'s `retirePredecessorSessionId`).
   *
   * Unlike the `stopSession` command, this is conditional at the moment it
   * runs. Under the Session's lifecycle lock (the one `sendTurn` queues behind
   * to start a turn, and the one an idle park re-checks under) it stops only a
   * Session that still has no turn fact, has no dispatched or active turn, and
   * is no longer its conversation's current Session. Every check is synchronous
   * and the stop begins in the same lock hold, so a turn accepted first wins
   * and one that arrives later cannot invoke its provider until the stop ends.
   *
   * Not covered: a send that has resolved this Session but not yet called
   * `dispatch` (its resolve-to-dispatch gap in the foreground seam) is
   * invisible here; closing that needs the resolve step to reserve the Session.
   */
  async retireHandoffPredecessor(
    handoffSessionId: string,
    authority: SessionReadScope,
  ): Promise<void> {
    this.initialize();
    const marker =
      this.options.eventStore?.conversationHandoffForSession(handoffSessionId);
    if (!marker)
      throw new Error('Conversation handoff reservation was not found.');
    await this.retireNativeContinuationSource(
      marker.predecessorSessionId,
      handoffSessionId,
      authority,
    );
  }

  async retireNativeContinuationSource(
    sourceId: string,
    targetId: string,
    authority: SessionReadScope,
  ): Promise<void> {
    this.initialize();
    const store = this.options.eventStore;
    if (
      store?.conversationForSession(targetId)?.predecessorSessionId !== sourceId
    )
      throw new Error('Native continuation source was not found.');
    await this.sessionExecutionCoordinator.runLifecycleTransition(
      sourceId,
      async () => {
        const source = await this.readSession(sourceId, authority);
        const children =
          source && this.childWork.read(sourceId, source.session.provider);
        if (
          !source ||
          !this.sessionAuthz.canReadSession(sourceId, authority) ||
          source.session.hasActiveTurn ||
          source.session.pendingReview ||
          this.sendTurnsInDispatch.has(sourceId) ||
          this.sessionExecutionCoordinator.hasActiveTurn(sourceId) ||
          (children?.observability === 'reported' &&
            children.running.length > 0)
        )
          throw new Error('The source native engine is not at rest.');
        const adapter =
          this.sessionAdapters.get(sourceId) ??
          this.options.adapterRegistry.get(source.session.provider);
        if (adapter?.metadata.continuity?.nativeReturn === 'same-binding') {
          const retirement = await adapter.retireSession?.(sourceId);
          if (retirement?.status !== 'retired')
            throw new Error(
              'The source native engine has not confirmed retirement.',
            );
        } else {
          if (!adapter)
            throw new Error('The source engine adapter is unavailable.');
          // After restart a non-native-return adapter may own no live session.
          // Native reuse still requires the explicit retirement receipt above.
          if (await adapter.hasSession(sourceId))
            await this.stopSessionNow(sourceId);
        }
        store.recordNativeSessionRetired(sourceId);
      },
    );
  }

  async retireNativeReturnSource(
    handoffSessionId: string,
    authority: SessionReadScope,
  ): Promise<void> {
    this.initialize();
    const store = this.options.eventStore;
    const marker = store?.conversationHandoffForSession(handoffSessionId);
    if (
      !store ||
      !marker?.nativeReturnSourceSessionId ||
      !marker.nativeReturnSourceEventId
    ) {
      throw new Error('Native return reservation was not found.');
    }
    const sourceId = marker.nativeReturnSourceSessionId;
    await this.sessionExecutionCoordinator.runLifecycleTransition(
      sourceId,
      async () => {
        const source = await this.readSession(sourceId, authority);
        const terminal = store
          .listEvents(sourceId)
          .filter(
            (event) =>
              event.method === 'turn.completed' ||
              event.method === 'turn.aborted' ||
              event.method === 'runtime.error',
          )
          .at(-1);
        const children =
          source && this.childWork.read(sourceId, source.session.provider);
        if (
          !source ||
          !this.sessionAuthz.canReadSession(sourceId, authority) ||
          source.session.controlMode !== 'station-owned' ||
          source.session.hasActiveTurn ||
          source.session.pendingReview ||
          this.sendTurnsInDispatch.has(sourceId) ||
          this.sessionExecutionCoordinator.hasActiveTurn(sourceId) ||
          (children?.observability === 'reported' &&
            children.running.length > 0) ||
          terminal?.id !== marker.nativeReturnSourceEventId ||
          store.conversationSessions(marker.conversationId).at(-1)
            ?.sessionId !== handoffSessionId
        ) {
          throw new Error(
            'The earlier native engine is not safely available for return.',
          );
        }
        const adapter =
          this.sessionAdapters.get(sourceId) ??
          this.options.adapterRegistry.get(source.session.provider);
        const retirement = await adapter?.retireSession?.(sourceId);
        if (retirement?.status !== 'retired')
          throw new Error(
            'The earlier native engine has not confirmed retirement.',
          );
        store.recordNativeSessionRetired(sourceId);
        store.completeNativeReturnRetirement(handoffSessionId);
      },
    );
  }

  async retireNeverRanSession(
    threadId: string,
    context?: {
      userId?: string;
      tenantExecutionContext?: TenantExecutionContext;
      clientOrigin?: ClientOrigin;
    },
  ): Promise<
    | { stopped: true }
    | {
        stopped: false;
        reason:
          | 'not_found'
          | 'ineligible'
          | 'current_session'
          | 'turn_in_flight'
          | 'turn_facts';
      }
  > {
    this.initialize();
    const store = this.options.eventStore;
    if (
      !store ||
      (context?.userId !== undefined &&
        !this.sessionAuthz.canEndSessionForCommand(
          threadId,
          context.userId,
          context.tenantExecutionContext,
          originNarrowed(context.clientOrigin),
        ))
    )
      return { stopped: false, reason: 'not_found' };
    if (
      this.quarantinedThreads.has(threadId) ||
      this.isPeerDelegationActivityRecord(threadId) ||
      this.isReadOnlyAttachedSession(threadId)
    )
      return { stopped: false, reason: 'ineligible' };
    const refusal = ():
      | {
          stopped: false;
          reason: 'current_session' | 'turn_in_flight' | 'turn_facts';
        }
      | undefined => {
      const lineage = store.conversationForSession(threadId);
      if (
        !lineage ||
        store.conversationSessions(lineage.conversationId).at(-1)?.sessionId ===
          threadId
      )
        return { stopped: false, reason: 'current_session' };
      if (
        this.sendTurnsInDispatch.has(threadId) ||
        this.sessionExecutionCoordinator.hasActiveTurn(threadId)
      )
        return { stopped: false, reason: 'turn_in_flight' };
      if (store.hasTurnFacts(threadId))
        return { stopped: false, reason: 'turn_facts' };
      return undefined;
    };
    const early = refusal();
    if (early) return early;
    try {
      return await this.sessionExecutionCoordinator.runLifecycleTransition(
        threadId,
        async () => {
          const late = refusal();
          if (late) return late;
          await this.stopSessionNow(threadId);
          return { stopped: true } as const;
        },
      );
    } catch (error) {
      // Only the boundary's own refusal means a turn won; a stop that failed
      // (a start still in progress, an adapter error) is the caller's to see.
      if (
        error instanceof SessionLifecycleClaimRefusedError &&
        error.reason === 'active-turn'
      )
        return { stopped: false, reason: 'turn_in_flight' };
      throw error;
    }
  }

  /**
   * #2312: delete a Draft for every device. The Draft fact is lineage-wide
   * (no activity anywhere in the conversation), so the discard removes the
   * whole conversation: every member is activity-free by the same fact, and
   * deleting only one would leave the rest naming a Session that is gone.
   *
   * Every member's lifecycle lock is held (in sorted order, so two discards
   * cannot deadlock). That waits out a turn start already inside the lock
   * and makes a later one queue — it does NOT stop a send that resolved its
   * adapter before the lock: that send proceeds once the lock is released,
   * and is refused there (`DraftDiscardedError`, verifier H1). The fact is
   * re-derived from the store, never taken from the caller: a client's
   * cached "Draft" may predate a send made from another device.
   *
   * A successor RESERVED but never started (lineage row only, no session)
   * has no history and no owner; it goes with the conversation (verifier
   * L4) and is exempt from the per-Session checks.
   */
  private async discardDraftSession(
    threadId: string,
    caller: {
      userId?: string;
      tenantExecutionContext?: TenantExecutionContext;
      clientOrigin?: ClientOrigin;
    },
  ): Promise<void> {
    const eventStore = this.options.eventStore;
    if (!eventStore) throw new DraftDiscardRefusedError(threadId);
    const members = eventStore.conversationSessionIds(threadId);
    const conversationId =
      eventStore.conversationForSession(threadId)?.conversationId ?? threadId;
    // Delta HIGH: a start underway is not "never started" — a fresh start
    // has no row, read model or events until it resolves. Such a
    // conversation is refused outright (`draft_busy`), never exempted.
    const startUnderway = (member: string) =>
      this.startsUnderway.has(member) ||
      // Recovery marks `materializingSessions` before its preparation; its
      // engine start is counted only once it reaches `runEngineSessionStart`.
      this.materializingSessions.has(member);
    const assertNoStartUnderway = () => {
      if (members.some(startUnderway)) throw new DraftDiscardBusyError();
    };
    const neverStarted = (member: string) =>
      member !== threadId &&
      !this.sessionReadModel.has(member) &&
      !eventStore.readSessionByThread(member) &&
      (eventStore.countEventsByThreads([member]).get(member) ?? 0) === 0;
    const started = () => members.filter((member) => !neverStarted(member));
    // `dispatchWithReceipt` authorized `threadId` only; every other started
    // member is deleted too, so each must pass the same gate. Re-run under
    // the locks and right before the delete: a member that finished starting
    // meanwhile (another owner's, say) joins the checked set.
    const assertCallerMayDeleteStarted = () => {
      if (
        caller.userId !== undefined &&
        !started().every((member) =>
          this.sessionAuthz.canEndSessionForCommand(
            member,
            caller.userId,
            caller.tenantExecutionContext,
            originNarrowed(caller.clientOrigin),
          ),
        )
      )
        throw new DraftDiscardNotAuthorizedError(threadId);
    };
    assertNoStartUnderway();
    assertCallerMayDeleteStarted();
    const sameMembers = () =>
      eventStore.conversationSessionIds(threadId).join('\n') ===
      members.join('\n');
    const discard = async () => {
      if (!sameMembers()) throw new DraftDiscardRefusedError(threadId);
      assertNoStartUnderway();
      assertCallerMayDeleteStarted();
      const checked = started().join('\n');
      const live: string[] = [];
      for (const member of started()) {
        const detail = await this.readSession(
          member,
          INTERNAL_SESSION_READ_SCOPE,
        );
        if (!detail) throw new Error(`Session not found: ${member}`);
        // A fork source is excluded outright: the fork's
        // `conversation.forked` fact lives on the SOURCE thread, and deleting
        // it would erase the target's evidence of copied history. (Forking
        // needs a message, so a Draft cannot be one today; this keeps it so.)
        if (
          detail.session.draft !== true ||
          eventStore.firstEventByMethod(member, 'conversation.forked')
        )
          throw new DraftDiscardRefusedError(threadId);
        if (
          this.sessionAdapters.has(member) ||
          this.materializingSessions.has(member)
        )
          live.push(member);
      }
      for (const member of started()) {
        if (!eventStore.ownedStopTargets(member).length) continue;
        await this.requestOwnedCascade(member, 'stop');
        const index = live.indexOf(member);
        if (index !== -1) live.splice(index, 1);
      }
      // From here the members' events are dropped (see the gate), and a send
      // queued behind the locks is refused (`DraftDiscardedError`).
      for (const member of members) this.markDraftDiscarded(member);
      try {
        // Only a live or starting engine has anything to tear down. A
        // dormant or closed Draft is deleted as it stands: the stop path's
        // resumable write would only be deleted again.
        for (const member of live) {
          const exited = this.awaitDiscardedEngineExit(member);
          try {
            await this.stopSessionNow(member);
            // Verifier M2: the stopped engine's own `session.exited` may
            // still be in flight. Consumed here (dropped by the gate) it
            // cannot land after a restart on this id and close the NEW
            // session. Bounded: an engine that never reports its exit costs
            // the wait, no more.
            await exited.settled;
          } finally {
            exited.cancel();
          }
        }
        // Review MEDIUM: a successor reserved across the awaits above (the
        // lifecycle locks do not cover lineage reservation) would survive
        // the delete, naming a deleted predecessor. Re-checked with no await
        // between this and the deletes below, so nothing can interleave. A
        // refusal here leaves any engine stopped above stopped — resumable,
        // and still listed as the Draft it is.
        if (!sameMembers()) throw new DraftDiscardRefusedError(threadId);
        // Delta HIGH: nothing may have begun or finished starting across the
        // awaits; if a member did, the checked set is stale.
        assertNoStartUnderway();
        if (started().join('\n') !== checked) throw new DraftDiscardBusyError();
      } catch (error) {
        for (const member of members) this.discardedDraftThreads.delete(member);
        throw error;
      }
      for (const member of members) {
        eventStore.deleteThread(member);
        this.forgetThreadState(member, {
          policyThreads: true,
          flowBoundThreads: true,
          ownerCache: true,
          turnProgress: true,
        });
      }
      eventStore.deleteConversationLineageRows(members);
      this.rememberDiscardedConversation(conversationId);
    };
    // Review LOW: a turn in flight is a turn, which ends a Draft by
    // definition — a definitive refusal (`not_a_draft`, a rejected receipt),
    // not the lifecycle lock's generic "has an active turn" failure.
    const turnInFlight = () =>
      members.some((member) =>
        this.sessionExecutionCoordinator.hasActiveTurn(member),
      );
    if (turnInFlight()) throw new DraftDiscardRefusedError(threadId);
    const locked = members.reduceRight<() => Promise<void>>(
      (inner, member) => () =>
        this.sessionExecutionCoordinator.runLifecycleTransition(member, inner),
      discard,
    );
    try {
      await locked();
    } catch (error) {
      const refusal =
        error instanceof DraftDiscardRefusedError ||
        error instanceof DraftDiscardNotAuthorizedError ||
        error instanceof DraftDiscardBusyError;
      // A lock refused because a member is starting is busy, not "not a
      // Draft": the start's boundary claim reads as possible effect.
      if (!refusal && members.some(startUnderway))
        throw new DraftDiscardBusyError();
      if (!refusal && turnInFlight())
        throw new DraftDiscardRefusedError(threadId);
      throw error;
    }
  }

  /**
   * Marks a thread discarded for the late-event gate. Bounded (insertion
   * order, oldest evicted): an entry only matters until the stopped engine's
   * stragglers have arrived, and a restart clears it anyway.
   */
  private markDraftDiscarded(threadId: string): void {
    this.discardedDraftThreads.delete(threadId);
    this.discardedDraftThreads.add(threadId);
    while (this.discardedDraftThreads.size > DISCARDED_DRAFT_GATE_MAX) {
      const oldest = this.discardedDraftThreads.values().next().value;
      if (oldest === undefined) break;
      this.discardedDraftThreads.delete(oldest);
    }
  }

  /**
   * #2312 final delta: a continuation reserves its successor synchronously
   * but starts it only after further awaits. A discard landing in that gap
   * deletes the conversation (the reservation included), and the start would
   * then succeed as an orphan session nobody's chat points at. That start is
   * refused instead, with the discard's own words.
   */
  private rememberDiscardedConversation(conversationId: string): void {
    this.discardedConversations.delete(conversationId);
    this.discardedConversations.add(conversationId);
    while (this.discardedConversations.size > DISCARDED_DRAFT_GATE_MAX) {
      const oldest = this.discardedConversations.values().next().value;
      if (oldest === undefined) break;
      this.discardedConversations.delete(oldest);
    }
  }

  /**
   * A start for a SUCCESSOR (its conversation is not itself) of a discarded
   * conversation, whose reservation the discard removed. A successor
   * reserved again later has its lineage row, and starts normally; a start
   * on the conversation's own id is a new chat on that id, and starts too.
   */
  private refusedDiscardedSuccessorStart(
    input: SessionCommand['input'],
    clientOrigin?: ClientOrigin,
  ): SessionCommandOutcome | undefined {
    const conversationId = input.metadata?.conversationId;
    if (
      typeof conversationId !== 'string' ||
      conversationId === input.threadId ||
      !this.discardedConversations.has(conversationId) ||
      this.options.eventStore?.conversationForSession(input.threadId)
    )
      return undefined;
    const receipt = withClientOrigin<OrchestrationCommandReceipt>(
      {
        commandId: crypto.randomUUID(),
        threadId: input.threadId,
        commandType: 'startSession',
        status: 'rejected',
        createdAt: new Date().toISOString(),
      },
      clientOrigin,
    );
    this.persistReceipt(receipt, 'authorization');
    const refused = new DraftDiscardedError();
    return {
      status: 'rejected',
      receipt,
      receiptStatus: 'persisted',
      message: refused.message,
      code: refused.code,
    };
  }

  /** Resolves on the discarded engine's `session.exited`, or at the cap. */
  private awaitDiscardedEngineExit(threadId: string): {
    settled: Promise<void>;
    /** Idempotent: clears the timer and the waiter (timeout, throw, exit). */
    cancel: () => void;
  } {
    let resolve!: () => void;
    const settled = new Promise<void>((settle) => {
      resolve = settle;
    });
    const cancel = () => {
      clearTimeout(timer);
      if (this.discardedEngineExitWaiters.get(threadId) === cancelAndSettle)
        this.discardedEngineExitWaiters.delete(threadId);
    };
    const cancelAndSettle = () => {
      cancel();
      resolve();
    };
    const timer = setTimeout(
      cancelAndSettle,
      this.options.draftDiscardExitWaitMs ?? DRAFT_DISCARD_EXIT_WAIT_MS,
    );
    this.discardedEngineExitWaiters.set(threadId, cancelAndSettle);
    return { settled, cancel };
  }

  /**
   * #2873: the directory a start is bound to, for the dispatch route's scope
   * decision. A delegated worktree is checked against the Project directory
   * used to provision it. Other Station-chosen directories may be omitted.
   * A start with no directory at all is left to its engine
   * connection, so that connection's default is read instead.
   */
  private async dispatchCwdBinding(
    input: ProviderSessionStartInput,
    internal: OrchestrationDispatchInternalOptions | undefined,
  ): Promise<[string | undefined, DispatchCwdOrigin]> {
    const executionWorkspace = readExecutionWorkspaceBinding(
      internal?.executionWorkspace,
    );
    if (
      internal?.foregroundInvocationAdmission?.provisionedWorkspace ??
      executionWorkspace ??
      internal?.receiverExecutionAdmission?.admitted
    )
      return [executionWorkspace?.sourceProjectDirectory, 'session'];
    // Truthiness, as the ACP adapter's own chain (`input.cwd || connection`):
    // an empty `cwd` is no directory, so the connection's default applies.
    if (input.cwd)
      return [input.cwdDefaulted ? undefined : input.cwd, 'session'];
    if (!this.options.resolveConnectionDefaultCwd)
      throw new DispatchCwdRefusedError(
        'Station cannot tell where this engine connection would start the session, so it will not start it for an agent.',
        'station_control_role_required',
      );
    const connectionId =
      typeof input.metadata?.connectionId === 'string'
        ? input.metadata.connectionId
        : undefined;
    return [
      await this.options.resolveConnectionDefaultCwd(
        input.provider,
        connectionId,
      ),
      'connection',
    ];
  }

  /**
   * #2873: the last check before an engine is spawned for a new session.
   * For a provisioned worktree, recheck scope and independently verify the
   * recorded execution directory. Other scoped starts must still match the
   * canonical folder recorded during preparation.
   */
  private assertDispatchCwdAtSpawn(
    input: ProviderSessionStartInput,
    admission: DispatchCwdAdmission | undefined,
    binding: [string | undefined, DispatchCwdOrigin] | undefined,
    provisionedWorktree: boolean,
  ): void {
    if (provisionedWorktree || !admission || !binding) {
      if (admission && binding) {
        const [sourceDirectory] = binding;
        const current = admission.recheck(...binding);
        if (sourceDirectory !== undefined && current !== sourceDirectory)
          throw dispatchCwdMovedError(sourceDirectory, current);
      }
      assertDispatchCwdUnmoved(input, input.cwd);
      return;
    }
    const recorded = recordedDispatchCanonicalCwd(input.metadata);
    const current = admission.recheck(...binding);
    if (current !== recorded) throw dispatchCwdMovedError(recorded, current);
  }

  /** A continuing native turn obtains fresh authority from current Session policy. */
  async authorizeDurableStationTurn(
    input: Parameters<
      OrchestrationService['authorizeDurableStationWorkspace']
    >[0],
  ): Promise<void> {
    await this.authorizeDurableStationWorkspace(input);
    this.assertConversationWorktreeForTurn(input.threadId);
  }

  private async authorizeDurableStationWorkspace(input: {
    threadId: string;
    turnId: string;
    userId: string;
    workspaceRoot?: string;
  }): Promise<void> {
    const session = this.options.eventStore?.readSessionByThread(
      input.threadId,
    );
    if (
      !session ||
      session.provider !== 'station-agent' ||
      session.status === 'closed' ||
      this.quarantinedThreads.has(input.threadId)
    )
      throw new Error('The durable turn Session is no longer available.');
    this.sessionAuthz.hydratePersistedTenantContexts([session]);
    if (
      !this.sessionAuthz.canChangeSessionForCommand(
        input.threadId,
        input.userId,
        this.sessionAuthz.tenantContextFor(input.threadId),
      )
    )
      throw new Error('The durable turn is no longer authorized.');
    const workspace = await this.authorizedConversationWorkspace(
      input.threadId,
    );
    const current = workspace?.cwd ?? session.cwd;
    if (input.workspaceRoot !== undefined && input.workspaceRoot !== current)
      throw new Error('The durable turn workspace changed.');
    await this.assertMandatoryTaskContextAtProviderTurn(input.threadId);
  }

  async recoverDurableNativeOutput(input: {
    facts: DurableNativeOutputFacts;
    userId: string;
    configurationLease: unknown;
    current: () => boolean;
  }): Promise<NativeOutputTurnContext> {
    await this.authorizeDurableStationWorkspace({
      threadId: input.facts.threadId,
      turnId: input.facts.turnId,
      userId: input.userId,
      workspaceRoot: input.facts.workspaceRoot,
    });
    const grant = this.nativeOutputGrants.issue(
      { ...input.facts, configurationLease: input.configurationLease },
      {
        isCurrent: () =>
          input.current() &&
          !this.quarantinedThreads.has(input.facts.threadId) &&
          this.sessionAuthz.canChangeSessionForCommand(
            input.facts.threadId,
            input.userId,
            this.sessionAuthz.tenantContextFor(input.facts.threadId),
          ),
      },
    );
    if (!grant)
      throw new Error(
        'The durable native turn authority could not be recovered.',
      );
    return {
      grant,
      authority: this.nativeOutputGrants,
      declarationOperation: this.nativeOutputDeclarations,
    };
  }

  private assertConversationWorktreeForTurn(threadId: string): void {
    const conversationId =
      this.options.eventStore?.conversationForSession(threadId)
        ?.conversationId ?? threadId;
    const metadata = this.firstStartedMetadataOfThread(conversationId);
    const isolation = metadata?.workspaceIsolation;
    if (
      typeof isolation === 'object' &&
      isolation !== null &&
      'mode' in isolation &&
      isolation.mode === 'worktree' &&
      !metadata?.worktree
    )
      throw legacyWorktreeContinuationRefusal();
  }

  /** Reauthorize the durable conversation coordinate, never a caller-supplied cwd. */
  async authorizedConversationWorkspace(
    threadId: string,
  ): Promise<{ projectSlug: string; cwd: string } | undefined> {
    const store = this.options.eventStore;
    const resolveDirectory = this.options.resolveProjectSessionDirectory;
    if (!store) return undefined;
    const conversationId =
      store.conversationForSession(threadId)?.conversationId ?? threadId;
    const metadata = this.firstStartedMetadataOfThread(conversationId);
    const localProjectId = metadata?.[SESSION_LOCAL_PROJECT_ID_METADATA_KEY];
    const projectSlug = metadata?.projectSlug;
    const cwd = store.readSessionByThread(conversationId)?.cwd;
    if (!resolveDirectory) return undefined;
    if (
      metadata?.[SESSION_LOCAL_PROJECT_ID_REFUSED_METADATA_KEY] === true &&
      typeof projectSlug === 'string'
    ) {
      if (await resolveDirectory(projectSlug))
        throw new Error('The Session has no verified Project identity.');
      return undefined;
    }
    // Legacy/adopted conversations retain their existing admission rules.
    // In particular an unbound conversation cannot acquire a Project here.
    if (
      typeof localProjectId !== 'string' ||
      typeof projectSlug !== 'string' ||
      !cwd ||
      metadata?.worktree
    )
      return undefined;
    if (typeof metadata?.cwd === 'string' && metadata.cwd !== cwd)
      throw new Error('The continued Session workspace binding changed.');
    const execution = store.readSessionByThread(threadId);
    if (execution && execution.cwd !== cwd)
      throw new Error('The continued Session workspace binding changed.');
    const current = await resolveDirectory(projectSlug, {
      localProjectId,
      cwd,
    });
    if (current !== cwd || canonicalPath(cwd) !== cwd)
      throw new Error(
        'The Session workspace is no longer an authorized Project resource.',
      );
    return { projectSlug, cwd };
  }

  /**
   * #4389: the folder a start with no Project and no folder of its own runs
   * in, or `undefined` for the home folder. A conversation that already
   * recorded a folder keeps it (a chat started before this change stays in
   * the home folder); otherwise a new chat gets its private scratch folder
   * unless this Station chose the home folder.
   */
  private async noProjectChatFolder(
    threadId: string,
  ): Promise<string | undefined> {
    const store = this.options.eventStore;
    const conversationId =
      store?.conversationForSession(threadId)?.conversationId ?? threadId;
    const sessions = store
      ? [
          conversationId,
          ...store
            .conversationSessions(conversationId)
            .map((session) => session.sessionId),
        ]
      : [];
    for (const sessionId of sessions) {
      const recorded = store?.readSessionByThread(sessionId)?.cwd;
      if (recorded) return recorded;
    }
    const choice =
      (await this.options.resolveNoProjectChatFolder?.()) ??
      DEFAULT_NO_PROJECT_CHAT_FOLDER;
    if (choice === 'home') return undefined;
    return prepareNoProjectChatScratch(
      conversationId,
      this.options.noProjectChatStationHome,
    );
  }

  private async retainedSessionAdmittedWorkspace(
    input: ProviderSessionStartInput,
  ): Promise<
    { threadId: string; projectSlug: string; cwd: string } | undefined
  > {
    const retained = await this.authorizedConversationWorkspace(input.threadId);
    if (!retained) return undefined;
    const conversationId =
      this.options.eventStore?.conversationForSession(input.threadId)
        ?.conversationId ?? input.threadId;
    const originalEnvironment =
      this.firstStartedMetadataOfThread(conversationId)?.environmentId;
    if (originalEnvironment !== input.metadata?.environmentId)
      throw new Error('The continued Session Environment binding changed.');
    if (
      input.metadata?.projectSlug !== retained.projectSlug ||
      input.cwd !== retained.cwd
    )
      throw new Error('The continued Session workspace binding changed.');
    return { threadId: input.threadId, ...retained };
  }

  /**
   * #3429: a later session of a conversation Continue in Station created
   * (its root Session records `continuationSourceThreadId`, written only by
   * adoption) may start in the folder that conversation was admitted into,
   * even when that folder is a worktree outside the Project folder. Only
   * when the start names that exact folder and Project, the conversation
   * recorded it as `dispatchCanonicalCwd` (server-written), the folder still
   * resolves to that record, and it still passes adoption's own check (the
   * Project folder or a genuine worktree of its repository) right now.
   * Anything else gets no coordinate and meets the ordinary rule.
   */
  private async adoptedChildAdmittedWorkspace(
    input: ProviderSessionStartInput,
  ): Promise<
    { threadId: string; projectSlug: string; cwd: string } | undefined
  > {
    const store = this.options.eventStore;
    const projectSlug = input.metadata?.projectSlug;
    if (!store || !input.cwd || typeof projectSlug !== 'string' || !projectSlug)
      return undefined;
    const cwd = resolve(expandTilde(input.cwd));
    const conversationId =
      store.conversationForSession(input.threadId)?.conversationId ??
      input.threadId;
    if (!store.readSessionByThread(conversationId)?.continuationSourceThreadId)
      return undefined;
    const recorded = this.inheritedDispatchCanonicalCwd({ ...input, cwd });
    if (recorded === undefined) return undefined;
    try {
      if (canonicalPath(cwd) !== recorded) return undefined;
      const place = await resolveContinuationPlace({
        cwd: recorded,
        projects: this.options.listProjects?.() ?? [],
        hosted: this.options.requireTenantExecutionContext?.() === true,
      });
      if (place.cwd !== recorded || place.project?.slug !== projectSlug)
        return undefined;
    } catch {
      return undefined;
    }
    return { threadId: input.threadId, projectSlug, cwd };
  }

  /**
   * #2873: the canonical folder the conversation's previous session
   * recorded, for a session that starts in that same folder (a continuation
   * child, or the same thread started again). The newest session with a
   * start record decides; a different folder carries nothing forward.
   */
  private inheritedDispatchCanonicalCwd(
    input: ProviderSessionStartInput,
  ): string | undefined {
    const store = this.options.eventStore;
    if (!store || !input.cwd) return undefined;
    const conversationId = store.conversationForSession(
      input.threadId,
    )?.conversationId;
    const threads = conversationId
      ? store
          .conversationSessions(conversationId)
          .map((session) => session.sessionId)
          .reverse()
      : [input.threadId];
    for (const threadId of threads) {
      const started = store.latestEventByMethod(threadId, 'session.started')
        ?.payload as { metadata?: Record<string, unknown> } | undefined;
      if (!started) continue;
      const recorded = recordedDispatchCanonicalCwd(started.metadata);
      const cwd = store.readSessionByThread(threadId)?.cwd;
      return recorded !== undefined &&
        cwd !== undefined &&
        resolve(expandTilde(cwd)) === input.cwd
        ? recorded
        : undefined;
    }
    return undefined;
  }

  /**
   * Every engine start for a thread goes through here (fresh start, the
   * start command, lazy recovery). #2312 review HIGH: a start on a discarded
   * Draft's id — a tab still open elsewhere sends to that conversation — is
   * a NEW session, so the discard's late-event gate for the stopped engine
   * ends here; otherwise the new session's every event would be dropped.
   *
   * Whoever starts one says which engine and for whom, and the rule for other
   * people's runs is asked here, so no way of starting one gets past it.
   */
  private runEngineSessionStart<T>(
    run: EngineSessionStart,
    invoke: () => Promise<T>,
    admission?: Parameters<typeof runSessionStartWithBoundary>[3],
    ownershipInput?: ProviderSessionStartInput,
    beforeProviderStart?: () => Promise<void>,
    preparationSignal?: AbortSignal,
  ): Promise<T> {
    const { threadId } = run;
    this.assertEngineStartAllowed(run);
    this.assertActivationAccess(threadId);
    if (this.idleRestart) throw new IdleRestartPendingError();
    if (ownershipInput)
      this.options.eventStore?.reserveOwnershipStart(
        threadId,
        ownershipInput.metadata,
      );
    this.discardedDraftThreads.delete(threadId);
    return this.trackStartUnderway(threadId, async () => {
      // Finish yielding authorization before claiming a possible provider effect.
      if (beforeProviderStart)
        await raceWithSignal(beforeProviderStart(), preparationSignal);
      throwIfAborted(preparationSignal);
      this.assertActivationAccess(threadId);
      return runSessionStartWithBoundary(
        this.sessionStartBoundaries,
        threadId,
        // #2377 slice D: the engine's session never inherits a dispatch
        // route's server scope.
        () => runEngineOutsideStationServerScope(invoke),
        admission,
      );
    });
  }

  /**
   * The `stopSession` command's teardown, shared with `discardDraft` (#2312),
   * which must end whatever engine a Draft holds before deleting it.
   */
  private cascadeStopReconciliation?: Promise<void>;
  private cascadeDeliveryStopped = false;
  private readonly cascadeDeliveryAbort = new AbortController();
  private cascadeStopReconcileAgain = false;
  private readonly cascadeStopAdapters = new Map<
    string,
    ProviderAdapterShape
  >();

  private async requestOwnedCascade(
    threadId: string,
    action: 'stop' | 'cancel',
    turnId?: string,
  ): Promise<InterruptTurnResult | undefined> {
    const store = this.options.eventStore;
    if (!store) throw new Error('Cascade event store is unavailable.');
    const pending = store
      .pendingCascadeStops()
      .find(
        (intent) => intent.childId === threadId && intent.parentId === threadId,
      );
    let terminalId = pending?.terminalId;
    if (!terminalId) {
      terminalId = crypto.randomUUID();
      const provider =
        this.threadProviders.get(threadId) ??
        store.readSessionByThread(threadId)?.provider;
      if (!provider) throw new Error(`Session not found: ${threadId}`);
      this.projectAndPublishEvent({
        eventId: terminalId,
        threadId,
        sessionId: threadId,
        provider,
        createdAt: new Date().toISOString(),
        method: 'session.cancellation-requested',
        action,
        ...(turnId ? { turnId } : {}),
      });
    }
    store.requestCascadeDelivery(threadId, terminalId);
    store.requestCascadeRecheck(threadId);
    await this.reconcileCascadeStops();
    if (
      store
        .pendingCascadeStops()
        .some(
          (intent) =>
            intent.terminalId === terminalId && intent.childId === threadId,
        )
    )
      throw new Error(`Owned Session stops remain pending: ${threadId}`);
    return store.readCascadeInterruptResult(threadId, terminalId);
  }

  private async reconcileCascadeStops(): Promise<void> {
    if (this.cascadeDeliveryStopped)
      return this.cascadeStopReconciliation ?? Promise.resolve();
    if (this.cascadeStopReconciliation) {
      this.cascadeStopReconcileAgain = true;
      await this.cascadeStopReconciliation;
      // A wake can arrive after the last snapshot, before the tail settles.
      if (this.cascadeStopReconcileAgain && !this.cascadeDeliveryStopped)
        await this.reconcileCascadeStops();
      return;
    }
    const store = this.options.eventStore;
    if (!store) return Promise.resolve();
    const reconcile = async () => {
      let remaining = 64;
      do {
        this.cascadeStopReconcileAgain = false;
        const intents = store.pendingCascadeStops({
          readyAt: Date.now(),
          limit: remaining,
        });
        remaining -= intents.length;
        const owners = new Map<
          string,
          ReturnType<EventStore['cascadeStopOwner']>
        >();
        for (const intent of intents) {
          const recheckGeneration = store.cascadeStopRecheckGeneration(
            intent.childId,
            intent.terminalId,
          );
          const retained = this.cascadeStopAdapters.get(intent.childId);
          let adapter = this.sessionAdapters.get(intent.childId) ?? retained;
          let held = retained !== undefined;
          let unavailable = false;
          try {
            adapter ??= this.options.adapterRegistry.get(
              store.readSessionByThread(intent.childId)?.provider ?? '',
            );
            held ||=
              adapter !== undefined &&
              (await raceWithSignal(
                Promise.resolve(adapter.hasSession(intent.childId)),
                this.cascadeDeliveryAbort.signal,
              ));
          } catch {
            unavailable = true;
          }
          if (this.cascadeDeliveryStopped) return;
          let owner = store.cascadeStopOwner(
            intent.childId,
            held || this.startingSessionThreads.has(intent.childId),
          );
          if (unavailable && owner.custody !== 'peer')
            owner = {
              ...owner,
              custody: 'unknown',
              reason: 'binding-unavailable',
            };
          if (
            owner.custody === 'local' &&
            !held &&
            !this.materializingSessions.has(intent.childId) &&
            !this.startingSessionThreads.has(intent.childId)
          )
            owner = {
              ...owner,
              custody: 'unknown',
              reason: 'local-owner-unbound',
            };
          owners.set(intent.childId, owner);
          if (owner.custody === 'settled') {
            if (
              !store.completeCascadeStop(
                intent.childId,
                intent.terminalId,
                undefined,
                recheckGeneration,
              )
            )
              this.cascadeStopReconcileAgain = true;
            continue;
          }
          const recorded = store.recordCascadeStopCustody(
            intent.childId,
            intent.terminalId,
            owner.custody,
            owner.reason,
            owner.custody === 'unknown' ? Date.now() + 30_000 : 0,
            owner.snapshot,
            recheckGeneration,
          );
          if (!recorded) {
            owners.set(intent.childId, {
              ...owner,
              custody: 'unknown',
              reason: 'owner-changed',
            });
            this.cascadeStopReconcileAgain = true;
            continue;
          }
          if (
            recorded &&
            owner.custody === 'unknown' &&
            (intent.custody !== owner.custody || intent.reason !== owner.reason)
          )
            this.options.logger.warn(
              'Cascade stop custody is unknown; retaining pending intent',
              {
                ...intent,
                custody: owner.custody,
                reason: owner.reason,
                owner: owner.owner,
              },
            );
          if (owner.custody === 'local' && held && adapter)
            this.cascadeStopAdapters.set(intent.childId, adapter);
        }
        for (const intent of intents) {
          const owner = owners.get(intent.childId)!;
          if (
            owner.custody !== 'local' ||
            store.hasPendingCascadeDescendant(intent.childId, intent.terminalId)
          )
            continue;
          const retained = this.cascadeStopAdapters.get(intent.childId);
          try {
            const adapter =
              this.sessionAdapters.get(intent.childId) ?? retained;
            if (!adapter) continue;
            this.assertAdapterCurrent(adapter);
            this.cascadeStopAdapters.set(intent.childId, adapter);
            const trigger = store.eventById(
              intent.parentId,
              intent.terminalId,
            )?.payload;
            let interruptResult: InterruptTurnResult | undefined;
            if (
              intent.childId === intent.parentId &&
              trigger?.method === 'session.cancellation-requested' &&
              trigger.action === 'cancel'
            ) {
              interruptResult =
                await this.cooperativeStop.interruptUserTurnCooperatively(
                  adapter,
                  intent.childId,
                  trigger.turnId,
                );
            } else if (this.sessionAdapters.has(intent.childId)) {
              await this.stopSessionNow(intent.childId, false);
            } else {
              await this.cooperativeStop.stopUserSessionImmediately(
                adapter,
                intent.childId,
              );
            }
            const completed = store.completeCascadeStop(
              intent.childId,
              intent.terminalId,
              interruptResult,
            );
            if (!completed) {
              store.recordCascadeStopCustody(
                intent.childId,
                intent.terminalId,
                'unknown',
                'unresolved-invocation',
                Date.now() + 30_000,
              );
              this.cascadeStopAdapters.delete(intent.childId);
              continue;
            }
            this.cascadeStopReconcileAgain = true;
            if (
              !store
                .pendingCascadeStops()
                .some((next) => next.childId === intent.childId)
            )
              this.cascadeStopAdapters.delete(intent.childId);
          } catch (error) {
            this.options.logger.warn('Cascade stop remains pending', {
              ...intent,
              error: errorMessage(error),
            });
          }
        }
      } while (
        this.cascadeStopReconcileAgain &&
        !this.cascadeDeliveryStopped &&
        remaining > 0
      );
      // The durable backlog resumes on the next health tick, not another
      // recursive pass that would bypass this invocation's probe budget.
      if (remaining === 0) this.cascadeStopReconcileAgain = false;
    };
    this.cascadeStopReconciliation = Promise.resolve()
      .then(reconcile)
      .finally(() => {
        this.cascadeStopReconciliation = undefined;
      });
    return this.cascadeStopReconciliation;
  }

  async maintainOwnedWork(): Promise<void> {
    await this.reconcileCascadeStops().catch((error) => {
      this.options.logger.warn('Cascade stop reconciliation failed', {
        error: errorMessage(error),
      });
    });
  }

  private observeCascadeStops(threadId?: string): void {
    if (threadId) this.options.eventStore?.requestCascadeRecheck(threadId);
    void this.maintainOwnedWork();
  }

  private async stopSessionNow(
    threadId: string,
    cascade = true,
  ): Promise<void> {
    this.retireServerLogReads(threadId);
    // The engine this mark describes is being stopped; its warning stays in
    // the log for a later turn.
    this.engineContextStartedFreshThreads.delete(threadId);
    if (cascade && this.options.eventStore?.ownedStopTargets(threadId).length) {
      await this.requestOwnedCascade(threadId, 'stop');
      return;
    }
    // archive#3493 residual 1: a Stop that lands mid-materialisation
    // must tear down the engine that is starting, not report success
    // around it. Await the in-flight start (bounded by the
    // adapter-stop deadline below — never unbounded), then take the
    // live path against the bound adapter. A
    // start that FAILS leaves nothing to stop — its failure evidence
    // is already recorded on the thread (archive#1090) — so fall
    // through to the dormant branch against the persisted row, whose
    // `error` status the dormant write now preserves.
    const materializing = this.materializingSessions.get(threadId);
    if (materializing) {
      // Bounded (fix-round HIGH): the wrapped promise settles on start
      // success AND failure — a failed start leaves nothing to stop,
      // so both fall through to the dormant check below — which makes
      // a rejection from the race unambiguously the deadline. Reuses
      // the adapter-stop deadline: a Stop that cannot settle within
      // the time an adapter is allowed to take stopping refuses,
      // typed, instead of hanging on a wedged `startSession`.
      const timeoutMs = this.adapterRetirement.adapterStopTimeoutMs();
      try {
        await this.adapterRetirement.runOperationWithinDeadline(
          materializing.then(
            () => undefined,
            () => undefined,
          ),
          `stopSession await of in-flight materialisation for ${threadId}`,
          Date.now() + timeoutMs,
        );
      } catch {
        throw new SessionStopWhileStartingError(threadId, timeoutMs);
      }
    }
    // archive#3476: stopping a session restored at boot must not first
    // start it. There is no process to tear down, so the whole of
    // `stopUserSessionImmediately`'s observable effect is its two local
    // steps — persist the row as resumable, forget the live binding —
    // which is what this does.
    const activation = this.toolRestrictions.get(threadId);
    if (activation) {
      const { adapter } = activation;
      if (!this.isAdapterCurrent(adapter))
        throw new Error('group_sync_release_unknown');
      await this.cooperativeStop.stopUserSessionImmediately(adapter, threadId);
      if (adapter.engineEnded?.(threadId) !== true)
        throw new Error('group_sync_release_unknown');
      if (this.toolRestrictions.get(threadId) === activation)
        this.toolRestrictions.delete(threadId);
      return;
    }
    if (this.isDormantSessionThread(threadId)) {
      this.cooperativeStop.stopDormantSessionImmediately(threadId);
      return;
    }
    const adapter = await resolveOrchestrationAdapterForThread({
      threadId: threadId,
      threadProviders: this.threadProviders,
      requireAdapter: (provider) => this.requireAdapter(provider),
      adapters: this.options.adapterRegistry.list(),
    });
    this.assertAdapterCurrent(adapter);
    // `stopSession` owns irreversible internal cleanup (smokes,
    // quarantine, and explicit ownership reclamation). User Stop task
    // dispatches `interruptTurn`, which alone gets the bounded,
    // resumable cooperative protocol.
    await this.cooperativeStop.stopUserSessionImmediately(adapter, threadId);
  }

  /**
   * Run one explicit, bounded, no-tools chat turn and then erase its ephemeral
   * orchestration session. This is never called by inventory/menu reads.
   *
   * Forwarder: the behaviour lives in `ConnectionSmoke` (epic archive#4024,
   * archive#4195). `initialize()` stays HERE — this is one of the T9 latch-carrying
   * public forwarders, and the module must never take an `initialize` dep.
   */
  async runConnectionSmoke(
    input: ConnectionSmokeRunInput,
  ): Promise<ConnectionSmokeRunResult> {
    this.initialize();
    return this.connectionSmoke.runConnectionSmoke(input);
  }

  readCommandReceipt(
    commandId: string,
    authority: SessionReadScope,
  ): OrchestrationCommandReceipt | null {
    const receipt =
      this.options.eventStore?.readCommandReceipt(commandId) ?? null;
    return receipt &&
      this.sessionAuthz.canReadSession(receipt.threadId, authority)
      ? receipt
      : null;
  }

  listCommandReceipts(
    authority: SessionReadScope,
    threadId?: string,
  ): OrchestrationCommandReceipt[] {
    return (
      this.options.eventStore?.listCommandReceipts(threadId) ?? []
    ).filter((receipt) =>
      this.sessionAuthz.canReadSession(receipt.threadId, authority),
    );
  }

  /** A completed scan fences failed targets without blocking unrelated discovery. */
  canBindNewAttachedSubject(threadId: string): boolean {
    if (
      !this.options.eventStore ||
      this.attachedSubjectRecovery.outcome !== 'observed' ||
      this.transcriptSearchStopped ||
      this.quarantinedThreads.has(threadId) ||
      this.attachedSubjectRecovery.observation.failedTargets.has(threadId) ||
      this.sessionAuthz.tenantContextFor(threadId) !== undefined
    )
      return false;
    const current = this.options.eventStore.readSessionByThread(threadId);
    return (
      current === undefined ||
      (current.controlMode === 'read-only-attached' &&
        !current.tenantExecutionContext)
    );
  }

  /**
   * Owner-cache invalidation for an ownership-shaped event published outside
   * `projectAndPublishEvent` (the attached-session envelope).
   */
  invalidateSessionOwner(threadId: string): void {
    if (this.sessionAuthz.invalidateSessionOwner(threadId)) {
      sessionOwnerCacheOps.add(1, { outcome: 'invalidated' });
    }
  }

  /**
   * After a start succeeded: a person's interactive chat in a Project
   * records what it started with, for a `last-used` Project's next chat
   * (`project-chat-defaults.ts`). `input` is the prepared start, so its
   * `modelOptions.approvalMode` is the mode the engine was actually given.
   * Best effort: a failed write is logged and never fails the start.
   */
  private recordProjectChatStart(
    input: ProviderSessionStartInput,
    context: SessionCommandContext,
    internal: SessionCommandInternalOptions | undefined,
  ): void {
    const recorder = this.options.projectChatDefaults;
    if (!recorder || !isPersonChatStart(input, context, internal)) return;
    const projectSlug = input.metadata?.projectSlug;
    if (typeof projectSlug !== 'string' || !context.userId) return;
    const agentSlug = input.metadata?.agentSlug;
    void recorder
      .recordStart({
        projectSlug,
        userId: context.userId,
        ...(typeof agentSlug === 'string' ? { agentSlug } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        approvalMode: input.modelOptions?.approvalMode,
        startedAt: new Date().toISOString(),
      })
      .catch((error: unknown) => {
        this.options.logger.warn('Project chat last-used record failed', {
          threadId: input.threadId,
          error: errorMessage(error),
        });
      });
  }

  seedSessionRecord(input: {
    threadId: string;
    provider: EngineId;
    model?: string;
    status?: ProviderSession['status'];
    controlMode?: ProviderSession['controlMode'];
    attachedSource?: ProviderSession['attachedSource'];
    /**
     * The principal the seeded session belongs to. A session with no
     * recorded owner is readable by no caller, so a seeded row that a person
     * should open records its owner in an ownership-shaped event, exactly as
     * a started session does.
     */
    ownerUserId?: string;
    /** See `SessionOwnerStamp`: an unverified start acts for no one. */
    ownerAttribution?: StartOwnerAttribution;
  }): ProviderSession {
    this.initialize();
    const now = new Date().toISOString();
    if (input.ownerUserId !== undefined) {
      this.projectAndPublishEvent({
        eventId: `session-seeded:${input.threadId}`,
        provider: input.provider,
        threadId: input.threadId,
        createdAt: now,
        method: 'session.started',
        sessionId: input.threadId,
        initialState: 'created',
        metadata: {
          userId: input.ownerUserId,
          ...sessionOwnerAttributionMetadata(
            effectiveOwnerAttribution({
              ...(input.ownerAttribution
                ? { ownerAttribution: input.ownerAttribution }
                : {}),
            }),
          ),
        },
      } as CanonicalRuntimeEvent);
    }
    const session: ProviderSession = {
      provider: input.provider,
      threadId: input.threadId,
      status: input.status ?? 'ready',
      model: input.model,
      controlMode: input.controlMode,
      attachedSource: input.attachedSource,
      createdAt: now,
      updatedAt: now,
    };
    this.trackSession(
      session,
      this.options.adapterRegistry.get(input.provider),
    );
    this.options.eventStore?.upsertSession(session);
    return session;
  }

  /**
   * Attached transcripts are observed rather than run by Station. Commands
   * and notification producers check this ownership before looking up an
   * adapter or interrupting the user.
   */
  isReadOnlyAttachedSession(threadId: string): boolean {
    const session =
      this.sessionReadModel.get(threadId) ??
      this.options.eventStore?.readSessionByThread(threadId);
    return session?.controlMode === 'read-only-attached';
  }

  private isPeerDelegationActivityRecord(threadId: string): boolean {
    if (!threadId.startsWith(PEER_DELEGATION_THREAD_PREFIX)) return false;
    return Boolean(
      this.sessionReadModel.get(threadId) ??
        this.options.eventStore?.readSessionByThread(threadId),
    );
  }

  /**
   * Read the Flow run bound to a session (null when the session is not
   * Flow-bound). REST callers use this to resolve the run id, then operate
   * through the existing /api/projects/:slug/flow routes.
   *
   * The view carries freshness alongside the run (archive#189 S1) so every
   * consumer states what the run has actually evaluated. `run.state.updated_at`
   * is not that: it moves on writes no gate was involved in, which is how the
   * gates pane came to read `step=plan status=active` for a run that had never
   * been evaluated at all.
   */
  async readSessionFlowRun(
    threadId: string,
    authority: SessionReadScope,
  ): Promise<
    (SessionFlowBinding & { run: FlowRunStatus } & FlowRunFreshness) | null
  > {
    this.initialize();
    return this.flowPolicy.readSessionFlowRun(threadId, authority);
  }

  /**
   * The Builder run joined to this session (archive#189 S4), read entirely
   * from the published sidecar contract.
   *
   * Deliberately a SEPARATE read from `readSessionFlowRun`, not a field on it.
   * Historical sessions may still carry a retired Station delivery binding,
   * while the Builder run is flow-agents-owned. Folding those into one figure
   * is precisely how a stalled legacy run got to look like Builder progress.
   * Callers render two rows or none.
   */
  async readSessionBuilderRun(
    threadId: string,
    authority: SessionReadScope,
  ): Promise<SessionBuilderRunView | null> {
    this.initialize();
    return this.flowPolicy.readSessionBuilderRun(threadId, authority);
  }

  /**
   * Attach evidence to the session's Flow run without the caller knowing the
   * run id (session -> run resolution happens here).
   */
  async attachSessionEvidence(
    threadId: string,
    options: AttachFlowEvidenceOptions,
  ): Promise<FlowEvidenceEntry> {
    this.initialize();
    return this.flowPolicy.attachSessionEvidence(threadId, options);
  }

  /**
   * Session-scoped `logger.child()` (archive#1897 logging slice 3): every
   * warn/debug this class emits while starting/reattaching a session goes
   * through the logger this returns, so those lines carry the SAME
   * `conversationId`/`agentSlug` bindings a `read_logs?q=<id>` query and a
   * `MonitoringEmitter` event key off (`logger-correlation.ts`). Falls back
   * to the un-bound instance logger when `options.logger.child` is absent
   * (a narrow `{ debug, warn }` test double, or a caller that never wired
   * the real seam) — this method never changes observable behavior beyond
   * the added bindings.
   */
  private sessionLogger(input: {
    threadId: string;
    metadata?: Record<string, unknown>;
  }): OrchestrationServiceOptions['logger'] {
    const agentSlug =
      typeof input.metadata?.agentSlug === 'string'
        ? input.metadata.agentSlug
        : undefined;
    return (
      this.options.logger.child?.(
        sessionCorrelationBindings({
          conversationId: input.threadId,
          agentSlug,
        }),
      ) ?? this.options.logger
    );
  }

  /**
   * Read the workflow sidecar binding + current durable state for a session
   * (null when the session is not task-bound).
   *
   * NO CALLER TODAY (archive#4218 review M1): the previous sentence here
   * claimed REST callers resolve the task slug through this method before
   * reading /api/projects/:slug/workflow. That route exists
   * (`routes/evidence/workflow-sidecars.ts`) but reaches the sidecar
   * service directly — nothing has ever resolved a slug here. Retained as
   * public surface, not because a caller depends on it.
   */
  async readSessionWorkflowState(
    threadId: string,
    authority: SessionReadScope,
  ): Promise<
    | (SessionWorkflowBinding & {
        state: ReturnType<WorkflowSidecarService['readState']>;
      })
    | null
  > {
    this.initialize();
    return this.flowPolicy.readSessionWorkflowState(threadId, authority);
  }

  private runtimeKindFor(provider: EngineId): string {
    if (provider === 'acp') return 'acp';
    return engineExecutionForAdapter(
      this.options.adapterRegistry.get(provider),
    );
  }

  private monitoringContextFor(threadId: string): {
    /** Absent when the session reported none (archive#3082). */
    slug?: string;
    conversationId: string;
    /** Absent when the session reported none. */
    userId?: string;
    model?: string;
  } | null {
    const attribution = this.sessionAttributionFor(threadId);
    if (!attribution) {
      if (!this.monitoringUnconfiguredThreads.has(threadId)) {
        this.monitoringUnconfiguredThreads.add(threadId);
        this.options.logger.debug(
          'Monitoring dropped turn for unconfigured session',
          { threadId },
        );
      }
      return null;
    }
    this.monitoringUnconfiguredThreads.delete(threadId);
    return attribution;
  }

  /**
   * Who a session belongs to, from its own `session.configured` record: the
   * agent slug, the conversation id it writes its transcript under, its user
   * and model. `null` when the session was never configured and therefore has
   * no attribution to state.
   *
   * ONE derivation with two consumers — monitoring spans above, and lifetime
   * analytics through {@link listSessionUsage} (archive#3245). The
   * conversation id in particular has to be the same answer in both places:
   * it is the join key that keeps a Station-engine chat, which exists in the
   * memory substrate AND here, from being counted twice.
   */
  private sessionAttributionFor(threadId: string): {
    slug?: string;
    conversationId: string;
    userId?: string;
    model?: string;
  } | null {
    const configured = this.options.eventStore?.latestEventByMethod(
      threadId,
      'session.configured',
    )?.payload;
    if (configured?.method !== 'session.configured') return null;
    const metadata = configured.metadata ?? {};
    // No 'unknown' literal (archive#3082): an unreported slug is an absence,
    // and substituting a string makes it indistinguishable from an agent
    // actually named unknown — permanently, in the durable record.
    const slug =
      typeof metadata.agentSlug === 'string' && metadata.agentSlug
        ? metadata.agentSlug
        : undefined;
    return {
      slug,
      conversationId:
        typeof metadata.conversationId === 'string'
          ? metadata.conversationId
          : threadId,
      userId:
        typeof metadata.userId === 'string' && metadata.userId
          ? metadata.userId
          : undefined,
      model: configured.model,
    };
  }

  private observeStartedSessionEvent(
    adapter: ProviderAdapterShape,
    event: CanonicalRuntimeEvent,
  ): void {
    if (event.method !== 'session.started' || !this.isAdapterCurrent(adapter))
      return;
    const pending = this.startedSessionCommits.get(event.threadId);
    if (
      pending?.adapter === adapter &&
      event.eventId !== pending.previousEventId
    ) {
      // Announcement is a producer fact; a busy consumer must not turn it into a deferred start.
      pending.eventId ??= event.eventId;
      pending.observedAt ??= performance.now();
      if (!pending.stopObserving) {
        let events = announcedStartObservers.get(adapter);
        if (!events) {
          events = new Map();
          announcedStartObservers.set(adapter, events);
        }
        let observers = events.get(event.eventId);
        if (!observers) {
          observers = new Map();
          events.set(event.eventId, observers);
        }
        observers.set(this, () => {
          pending.failure = new SessionStartIndeterminateError(
            undefined,
            'Session start event was received by another orchestration consumer; inspect the session before retrying.',
          );
          pending.resolve();
        });
        pending.stopObserving = () => {
          observers.delete(this);
          if (observers.size === 0) events.delete(event.eventId);
        };
      }
    }
  }

  private async consumeAdapterEvents(
    adapter: ProviderAdapterShape,
    controller: AbortController,
  ): Promise<void> {
    let lastThreadId: string | undefined;
    let restart = false;
    let streamEnded = false;
    try {
      // Oversized deltas are split here, before publishing, so each chunk
      // gets its own #3560 publish retry and none is ever stored out of
      // line (docs/design/event-content-spill.md).
      for await (let event of splitOversizedDeltas(
        adapter.streamEvents({
          signal: controller.signal,
          onEnqueue: (event) => this.observeStartedSessionEvent(adapter, event),
        }),
      )) {
        // #4480: whatever happens to a start or exit event from here (a skip,
        // a store fault while normalizing, a publish that gives up), its
        // thread's interim start owner is settled.
        const settling =
          event.method === 'session.started' ||
          event.method === 'session.exited'
            ? {
                threadId: event.threadId,
                method: event.method,
                eventId: event.eventId,
              }
            : undefined;
        try {
          if (!this.isAdapterCurrent(adapter)) continue;
          // The chat went on without this engine (`startChatAgain`). It was
          // never given a message, so nothing it says now belongs there.
          if (this.abandonedStarts.has(event.threadId)) continue;
          this.observeStartedSessionEvent(adapter, event);
          if (event.method === ('content.host-images' as string)) {
            // Station derives this from files it read itself; an engine's
            // version would map paths to images Station never admitted.
            this.options.logger.warn('Ignored adapter-provided host images', {
              provider: adapter.provider,
              threadId: event.threadId,
            });
            continue;
          }
          if (
            event.method === 'session.state-changed' &&
            event.turnObservationLost
          ) {
            this.options.logger.warn(
              'Ignored adapter-provided turn observation loss',
              {
                provider: adapter.provider,
                threadId: event.threadId,
              },
            );
            continue;
          }
          if (event.method === 'session.stop-settled') {
            // This is an orchestration-owned derivation. Accepting it from an
            // adapter would let an engine label a forced stop cooperative.
            this.options.logger.warn(
              'Ignored adapter-provided cooperative-stop outcome',
              { provider: adapter.provider, threadId: event.threadId },
            );
            continue;
          }
          event = withDeclaredApprovalLimits(
            adapter,
            event,
            this.options.logger,
          );
          event = await this.captureUsagePricingSnapshot(event);
          lastThreadId = event.threadId;
          const adapterEvent = event;
          // Stamps lifecycle from the state as it stands now. #3561: a retried
          // publish stamps again, from the adapter's own fields, so an event
          // other publishers overtook during the retry sleep carries the state
          // current at its append rather than at its first attempt.
          const normalizeLifecycle = (
            candidate: CanonicalRuntimeEvent,
          ): CanonicalRuntimeEvent => {
            const stamped = withAdapterLifecycleStamp(candidate, adapterEvent);
            // A text or reasoning delta moves no lifecycle unless its adapter
            // stamped a state, so neither fold below can change it. Engines
            // send one per token, ahead of the coalescer: the read was most
            // of what a streamed token cost.
            if (isCoalescableDelta(stamped) && !stamped.sessionState)
              return stamped;
            // #6671: one bounded projection read serves both folds below. It
            // is about twenty indexed lookups; the two folds read the same
            // synchronous state.
            const projection =
              this.options.eventStore
                ?.listSessionProjectionEvents(adapterEvent.threadId)
                .map((stored) => stored.payload) ?? [];
            const previousState = this.readCurrentLifecycleState(
              adapterEvent.threadId,
              projection,
            );
            // archive#3581 review BLOCK 1: `turnIdentityAnchorForEvents`, NOT
            // `activeTurnIdForEvents` — this value is stamped onto the
            // persisted event's `sessionState` (below), which
            // `deriveLifecycleTransition`'s stamp early-return then honors
            // ahead of its own `acceptsTurnTerminalEvent` guard. The clearing
            // fold (`activeTurnIdForEvents`) answers "is a turn currently
            // open", which is `undefined` after a `runtime.error`/
            // `session.exited` — the exact permissive default that let a stale
            // terminal for an EARLIER turn get stamped `sessionState:
            // 'completed'` on disk after a LATER turn's own failure. The
            // identity-anchor fold retains the last-started turn's id across
            // that clear, matching what the read-time folds
            // (`deriveLifecycleTransition`/`deriveAgentRunStatus`) compute over
            // the identical bounded projection.
            const turnIdentityAnchor = turnIdentityAnchorForEvents(projection);
            return normalizeCanonicalRuntimeEventLifecycle(
              stamped,
              previousState,
              turnIdentityAnchor,
            );
          };
          let normalized = normalizeLifecycle(event);
          // #2540: the exit of an engine this service parked is absorbed — see
          // `parkingThreads`. The session stays dormant and restarts in place.
          // A parked engine's exit is absorbed while the park waits for it, and
          // also if it arrives later but before anything restarted the engine
          // (`parkedThreads` clears on restart, so a new engine's exits are its
          // own and are never swallowed).
          if (
            normalized.method === 'session.exited' &&
            (this.parkingThreads.delete(normalized.threadId) ||
              this.parkedThreads.has(normalized.threadId))
          ) {
            this.sessionAdapters.delete(normalized.threadId);
            this.parkedExitWaiters.get(normalized.threadId)?.();
            this.parkedExitWaiters.delete(normalized.threadId);
            continue;
          }
          if (!this.quarantinedThreads.has(normalized.threadId)) {
            this.sessionAdapters.set(normalized.threadId, adapter);
          }
          // A session-terminal fact retires the thread's held turn start
          // without a word. When that start's own adapter has seen its engine
          // gone, it is recorded first, as a send would: interrupted, with its
          // banner, so the message that may have started is not left silent.
          const settlingHeld = this.settleHeldStartsBeforeTerminal(
            normalized,
            adapter,
          );
          if (settlingHeld) await settlingHeld;
          // `projectAndPublishEvent` with a bounded retry of its publish half,
          // holding this event until it is appended before the next one is
          // consumed (#3560).
          if (
            !(await this.publishObservedEvent(
              normalized,
              adapter,
              controller,
              (admitted) => {
                normalized = normalizeLifecycle(normalized);
                return normalizeLifecycle(admitted);
              },
            ))
          )
            continue;
          this.cooperativeStop.applyPendingTurnInterrupt(adapter, normalized);
          this.noticeCompletionAfterInterruption(normalized);
          if (normalized.method === 'session.exited') {
            this.sessionAdapters.delete(normalized.threadId);
            this.lastEngineActivityAt.delete(normalized.threadId);
          } else {
            this.noteEngineActivity(normalized);
            this.finishedSessionParking.observeEngineEvent(normalized);
          }
          this.flowPolicy.applyPostHocToolPolicies(adapter, normalized);
          this.flowPolicy.spoolCommandEvidence(normalized);
          if (
            normalized.previousState &&
            normalized.sessionState &&
            normalized.previousState !== normalized.sessionState
          ) {
            sessionTransitions.add(1, {
              from_state: normalized.previousState,
              to_state: normalized.sessionState,
              runtime_kind: normalized.provider,
              source: normalized.transitionSource ?? 'runtime',
              reason: normalized.transitionReason ?? 'unknown',
              outcome: 'success',
            });
            this.recordStateDuration({
              previousState: normalized.previousState,
              nextEventAt: normalized.createdAt,
              previousEventAt:
                this.options.eventStore?.latestEventForSessionState(
                  normalized.threadId,
                  normalized.previousState,
                )?.createdAt,
              runtimeKind: normalized.provider,
            });
          }
        } finally {
          if (settling?.method === 'session.started') {
            const observers = announcedStartObservers
              .get(adapter)
              ?.get(settling.eventId);
            for (const [owner, fail] of observers ?? [])
              if (owner !== this) fail();
          }
          // A replaced adapter's late event settles only a thread it still
          // owns, never another adapter's in-flight start.
          if (
            settling &&
            (this.isAdapterCurrent(adapter) ||
              this.sessionAdapters.get(settling.threadId) === adapter)
          )
            this.settleStartEvent(
              settling.threadId,
              settling.method,
              settling.eventId,
            );
        }
      }
      streamEnded = true;
      if (!controller.signal.aborted && this.isAdapterCurrent(adapter))
        throw new SessionStartIndeterminateError(
          undefined,
          'Session event consumer ended before durable confirmation.',
        );
    } catch (error) {
      const message = errorMessage(error);
      if (controller.signal.aborted || !this.isAdapterCurrent(adapter)) return;
      if (this.options.eventStore?.isClosed) {
        this.stopEventConsumption();
        return;
      }
      const unavailable = new SessionStartIndeterminateError(
        error,
        'Session event consumer is unavailable; inspect the session before retrying.',
      );
      restart =
        !streamEnded &&
        !this.eventConsumptionStopped &&
        !(error instanceof AsyncEventQueueConsumerConflictError);
      // A recoverable fault loses only the event settled by the per-event finally.
      // Other queued announcements remain deliverable after the consumer restarts.
      if (!restart) {
        if (!streamEnded) this.eventConsumerFailures.set(adapter, unavailable);
        for (const pending of this.startedSessionCommits.values()) {
          if (pending.adapter !== adapter || pending.committed) continue;
          pending.failure = unavailable;
          pending.resolve();
        }
      }
      // A SQLITE_BUSY from the loop's own event-store work is not an agent
      // failure: the agent connection was fine and our store was locked —
      // typically by another Station process using the same Station home
      // (archive#3304). Name the store so the operator remedy (find the
      // second process) is discoverable instead of blaming the agent.
      const storeContention = isSqliteContentionError(error);
      if (storeContention) {
        orchestrationStoreContentionObserved.add(1, {
          site: 'adapter-event-stream',
        });
      }
      const cause = error instanceof Error ? error.cause : undefined;
      this.options.logger.warn('Provider adapter event stream stopped', {
        provider: adapter.provider,
        error: message,
        // An EventAppendTransactionLostError wraps the SQLite error that
        // rolled the append back; name it, not only the wrapper.
        ...(cause === undefined ? {} : { cause: errorMessage(cause) }),
      });
      // A failed event consumer is observation loss, not a provider terminal.
      // The adapter may still be executing every affected turn. Preserve their
      // lifecycle and interruption authority while surfacing the warning and
      // restarting consumption; runtime.error would incorrectly permit retry.
      const affectedThreads = new Set(
        [...this.sessionAdapters]
          .filter(([, owner]) => owner === adapter)
          .map(([threadId]) => threadId),
      );
      if (lastThreadId) affectedThreads.add(lastThreadId);
      for (const threadId of affectedThreads) {
        // The surfacing publish writes to the SAME store that may have just
        // thrown BUSY. Under sustained contention it throws inside this
        // catch, which would escape through the fire-and-forget consumption
        // call and leave the REMAINING threads with no warning at all.
        // One thread's failed surfacing must not silence the others.
        //
        // Note what the catch costs when it fires. This event is not a delta,
        // so it flushes that thread's buffered text on its way through the
        // coalescer (archive#3350) and a delivery failure on THAT flush now
        // propagates — landing here, where it is logged as a failure to
        // surface. The thread then gets no warning at all, which is
        // the very message archive#3304 added to name the locked store. It is
        // the accepted cost of letting a synchronous delta failure reach the
        // stream's own recovery rather than being swallowed, and the shape
        // pre-dates coalescing (the publish itself could always throw here);
        // do not narrow the try to hide it.
        try {
          this.projectAndPublishEvent({
            eventId: crypto.randomUUID(),
            provider: adapter.provider,
            threadId,
            createdAt: new Date().toISOString(),
            method: 'runtime.warning',
            severity: 'warning',
            code: 'adapter-event-stream-interrupted',
            message: storeContention
              ? 'Orchestration event store is locked (orchestration.sqlite): another Station process may be using this Station home. Station is reconnecting to the event stream.'
              : 'Agent event observation was interrupted. Station is reconnecting; this warning does not report turn completion or failure.',
          });
        } catch (surfacingError) {
          this.options.logger.warn(
            'Failed to surface adapter stream failure to thread',
            {
              provider: adapter.provider,
              threadId,
              error: errorMessage(surfacingError),
            },
          );
        }
      }
    } finally {
      if (this.adapterEventControllers.get(adapter) === controller) {
        this.adapterEventControllers.delete(adapter);
      }
      if (
        restart &&
        !this.eventConsumptionStopped &&
        this.isAdapterCurrent(adapter)
      ) {
        this.consumedAdapterEventStreams.delete(adapter);
        queueMicrotask(() => this.consumeCurrentAdapterEvents());
      }
    }
  }

  /**
   * #4480: a start event settled (appended, declined or abandoned) or the
   * session exited, so the store answers the thread's ownership from here.
   * A settled start is remembered only while the thread is still known, so a
   * start hook that runs after it binds no interim owner. An exit forgets it,
   * except while the thread's start is still underway: an engine that died
   * before the start hook ran must not leave that hook free to bind.
   */
  private settleStartEvent(
    threadId: string,
    method: 'session.started' | 'session.exited',
    eventId?: string,
    committed = false,
  ): void {
    this.sessionAuthz.settleStartOwner(threadId);
    // Settlement ends interim authority; only an appended event confirms creation.
    const pending = this.startedSessionCommits.get(threadId);
    if (
      method === 'session.started' &&
      eventId &&
      pending?.eventId === eventId
    ) {
      pending.committed ||= committed;
      pending.resolve();
    }
    if (this.startingSessionThreads.has(threadId))
      this.settledStartEvents.add(threadId);
    else if (method === 'session.exited')
      this.settledStartEvents.delete(threadId);
    else if (this.sessionReadModel.has(threadId))
      this.settledStartEvents.add(threadId);
  }

  /**
   * #3560: `projectAndPublishEvent` for one observed event, retrying the SAME
   * event (same `eventId`) while the failure is store contention. Admission
   * runs once, and only the publish half is retried. The adapter queue has
   * already handed the event over, so giving up here is what loses it: a
   * dropped `turn.completed` folds the thread as running and boot recovery
   * banners a turn that completed.
   *
   * Exhausted retries and every other failure rethrow into the loop's catch
   * unchanged. That path is observation loss, not a provider terminal: it
   * surfaces `adapter-event-stream-interrupted` and restarts, and it never
   * permits retrying the turn.
   *
   * The publish half changes nothing a client or recovery can observe
   * before its append commits (#3561), so a failed attempt leaves nothing
   * for a retry to repeat. Each retry restamps the event's lifecycle through
   * `renormalize`, from the state current after the sleep.
   */
  private async publishObservedEvent(
    event: CanonicalRuntimeEvent,
    adapter: ProviderAdapterShape,
    controller: AbortController,
    renormalize: (admitted: CanonicalRuntimeEvent) => CanonicalRuntimeEvent,
  ): Promise<boolean> {
    const admitted = this.admitEventForPublication(event);
    if (!admitted) return true;
    let attempt = admitted;
    let retrying = false;
    let lastBusyFailure: unknown;
    const deadline = performance.now() + OBSERVED_EVENT_RETRY_BUDGET_MS;
    let delayMs = 25;
    try {
      for (;;) {
        try {
          if (retrying && this.options.eventStore) {
            const availability = new AbortController();
            let timeout: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                this.options.eventStore.waitForPublicationWrite(
                  admitted.threadId,
                  AbortSignal.any([controller.signal, availability.signal]),
                ),
                new Promise<void>((_resolve, reject) => {
                  timeout = setTimeout(
                    () => {
                      availability.abort();
                      reject(lastBusyFailure);
                    },
                    Math.max(0, deadline - performance.now()),
                  );
                }),
              ]);
            } finally {
              if (timeout) clearTimeout(timeout);
              availability.abort();
            }
          }
          if (retrying) attempt = renormalize(admitted);
          const previous = this.immediateObservedWrite;
          this.immediateObservedWrite = true;
          try {
            return this.offerOrPublishEvent(attempt);
          } finally {
            this.immediateObservedWrite = previous;
          }
        } catch (error) {
          if (error instanceof EventStoreIngressError)
            return await this.publishResidualRefusal(attempt, adapter, error);
          if (
            performance.now() >= deadline ||
            !this.isRetryablePublishFailure(admitted, error)
          )
            throw error;
          this.options.logger.debug(
            'Retrying an observed event after event store contention',
            {
              provider: adapter.provider,
              threadId: admitted.threadId,
              method: admitted.method,
              error: errorMessage(error),
            },
          );
          lastBusyFailure = error;
          if (!retrying) {
            retrying = true;
            this.observedRetryThreads.set(
              admitted.threadId,
              (this.observedRetryThreads.get(admitted.threadId) ?? 0) + 1,
            );
          }
          // Leave the loop free for room-worker authorization. The next attempt
          // waits asynchronously for write availability before publishing.
          await new Promise((resolve) =>
            setTimeout(
              resolve,
              Math.min(delayMs, Math.max(0, deadline - performance.now())),
            ),
          );
          delayMs = Math.min(delayMs * 2, 100);
          if (controller.signal.aborted || !this.isAdapterCurrent(adapter))
            throw error;
        }
      }
    } finally {
      // Whatever the outcome, this event's retry is over. Text still retained
      // for the thread gets its window timer back once no other retry on the
      // thread is in flight.
      const remaining =
        (this.observedRetryThreads.get(admitted.threadId) ?? 0) -
        (retrying ? 1 : 0);
      if (remaining > 0) {
        this.observedRetryThreads.set(admitted.threadId, remaining);
      } else {
        this.observedRetryThreads.delete(admitted.threadId);
        this.deltaCoalescer.resumeRetained(admitted.threadId);
      }
    }
  }

  /**
   * docs/design/event-content-spill.md#residual-refusal: an event EventStore
   * still cannot store after spilling (content over the per-event ceiling, a
   * hostile shape, or adapter-built fields over the backstop). It is handled
   * here, per event, so the adapter stream keeps running:
   *
   * - a `request.opened` is declined to the engine with a warning, so no
   *   approval waits invisibly;
   * - another event whose content roots were over the ceiling is stored with
   *   those roots marked unavailable, so a turn terminal is never lost;
   * - anything else is skipped with a warning naming it.
   *
   * The refusal must be about THIS event. A coalescer flush ahead of it can
   * surface a different event's refusal; that one is reported, and this
   * event is offered once more, never declined on the other's account.
   */
  private async publishResidualRefusal(
    event: CanonicalRuntimeEvent,
    adapter: ProviderAdapterShape,
    error: EventStoreIngressError,
    reoffered = false,
  ): Promise<boolean> {
    const warn = (code: string, message: string) => {
      this.options.logger.warn('Runtime event could not be stored', {
        provider: adapter.provider,
        threadId: event.threadId,
        method: error.subject.method,
        eventId: error.subject.eventId,
        error: error.message,
      });
      try {
        this.projectAndPublishEvent({
          eventId: crypto.randomUUID(),
          provider: adapter.provider,
          threadId: event.threadId,
          createdAt: new Date().toISOString(),
          method: 'runtime.warning',
          severity: 'warning',
          code,
          message,
        });
      } catch (surfacingError) {
        this.options.logger.warn('Failed to surface an unstorable event', {
          threadId: event.threadId,
          error: errorMessage(surfacingError),
        });
      }
    };
    if (error.subject.eventId !== event.eventId) {
      warn(
        'event-not-stored',
        'Station could not store part of this agent’s output, and skipped it.',
      );
      if (reoffered) return true;
      try {
        return this.offerOrPublishEvent(event);
      } catch (retryError) {
        if (retryError instanceof EventStoreIngressError)
          return this.publishResidualRefusal(event, adapter, retryError, true);
        throw retryError;
      }
    }
    if (event.method === 'request.opened') {
      warn(
        'request-too-large-to-show',
        'The agent asked for approval of something too large for Station to show in full, so Station declined it and told the agent.',
      );
      try {
        await adapter.respondToRequest(
          event.threadId,
          event.requestId,
          'decline',
        );
      } catch (declineError) {
        this.options.logger.warn('Could not decline an unstorable request', {
          threadId: event.threadId,
          requestId: event.requestId,
          error: errorMessage(declineError),
        });
      }
      return true;
    }
    const reduced = this.options.eventStore?.markContentUnavailable(event);
    if (reduced && !reoffered) {
      try {
        const published = this.offerOrPublishEvent(reduced);
        warn(
          'event-content-too-large',
          'Part of this agent output was too large for Station to keep; it is marked as unavailable.',
        );
        return published;
      } catch (reducedError) {
        if (!(reducedError instanceof EventStoreIngressError))
          throw reducedError;
      }
    }
    // A turn terminal is never lost: past everything else, its identity and
    // outcome persist alone, its reply marked unavailable.
    const terminal = this.options.eventStore?.minimalTurnTerminal(event);
    if (terminal) {
      try {
        const published = this.offerOrPublishEvent(terminal);
        warn(
          'event-content-too-large',
          'This turn’s result was too large for Station to keep; the turn is recorded as finished without it.',
        );
        return published;
      } catch (terminalError) {
        if (!(terminalError instanceof EventStoreIngressError))
          throw terminalError;
      }
    }
    warn(
      'event-not-stored',
      'Station could not store part of this agent’s output, and skipped it.',
    );
    return true;
  }

  /**
   * Retry only the SQLITE_BUSY family (errcode 5, or its "database is
   * locked" message, which the extended BUSY codes share): a peer holding the
   * write lock can let go. SQLITE_LOCKED (6, "database table is locked") is a
   * same-connection conflict and is not retried, nor is a constraint or
   * programming error, which repeats identically.
   *
   * And never retry an event that is already stored. The append rolls back
   * its savepoint on any throw inside it, but a throw from a step AFTER the
   * commit reaches the caller too, and a replay of a committed plain-INSERT
   * event would fail its primary key. If the probe itself fails, nothing
   * proves the event committed, so the retry goes ahead; a replay that does
   * hit the key then fails as a non-retryable error.
   */
  private isRetryablePublishFailure(
    event: CanonicalRuntimeEvent,
    error: unknown,
  ): boolean {
    if (!isSqliteContentionError(error)) return false;
    try {
      return !this.options.eventStore?.hasEventId(event.eventId);
    } catch {
      return true;
    }
  }

  private async captureUsagePricingSnapshot(
    event: CanonicalRuntimeEvent,
  ): Promise<CanonicalRuntimeEvent> {
    if (
      event.method !== 'token-usage.updated' ||
      event.pricingSnapshot ||
      !this.options.pricingSnapshotCapture
    )
      return event;
    const model = this.sessionReadModel.get(event.threadId)?.model;
    if (!model) return event;
    try {
      const snapshot = await this.options.pricingSnapshotCapture.capture({
        provider: event.provider,
        model,
        observedAt: new Date().toISOString(),
        route: event.servingRoute,
      });
      return snapshot ? { ...event, pricingSnapshot: snapshot } : event;
    } catch (error) {
      // Pricing is an optional local estimate. A catalog outage cannot lose a
      // provider usage fact; its durable omission remains visibly unpriced.
      this.options.logger.warn('Usage pricing snapshot capture failed', {
        provider: event.provider,
        model,
        error: errorMessage(error),
      });
      return event;
    }
  }

  /**
   * A turn start this process could not confirm is held: it may have reached
   * the engine, so no later start may run beside it. It is settled here,
   * without a restart, only when the Session's own adapter has observed that
   * no engine process for the thread can still run it (`engineEnded`).
   * Then the turn either never started or ended with that process, which is
   * exactly what boot recovery concludes from a dead owner, and it is
   * recorded the same way: interrupted, with its banner. Any other answer
   * (an adapter that cannot tell, an engine still alive, an unknown engine)
   * keeps it held.
   */
  // Not `async`: with nothing held it returns `undefined` and the event loop
  // does not yield. A yield before the exit is published leaves the Session
  // looking live and bound, so a park could start on the engine whose exit
  // was just consumed and wait out the whole exit timeout under its lock.
  private settleHeldStartsBeforeTerminal(
    event: CanonicalRuntimeEvent,
    adapter: ProviderAdapterShape,
  ): Promise<void> | undefined {
    const sessionTerminal =
      event.method === 'session.exited' ||
      (event.method === 'runtime.error' &&
        event.turnId === undefined &&
        event.invocationId === undefined);
    if (!sessionTerminal) return undefined;
    if (this.heldStartAdapters.get(event.threadId) !== adapter)
      return undefined;
    const held = this.sessionStartBoundaries.heldTurnStarts?.(event.threadId);
    if (held?.kind !== 'available' || held.records.length === 0)
      return undefined;
    return this.settleHeldTurnStarts(event.threadId, held.records).then(
      () => undefined,
      (error: unknown) =>
        this.options.logger.warn(
          'Held turn start could not be recorded as interrupted before its Session ended',
          { threadId: event.threadId, error: errorMessage(error) },
        ),
    );
  }

  private async settleHeldTurnStarts(
    threadId: string,
    held: readonly SessionTurnBoundaryRecord[],
  ): Promise<{ settled: boolean; engineObservable: boolean }> {
    // Only the adapter instance that dispatched the held start knows the
    // engine it may have reached, and only while it is still the registry's
    // adapter: a replaced adapter may still be stopping its engines, and any
    // other instance has never seen them, so "no record" from either proves
    // nothing. No recorded dispatcher: nothing can tell, so it stays held.
    const adapter = this.heldStartAdapters.get(threadId);
    const engineObservable =
      adapter !== undefined &&
      this.options.adapterRegistry.get(adapter.provider) === adapter &&
      typeof adapter.engineEnded === 'function';
    if (!engineObservable || adapter.engineEnded?.(threadId) !== true)
      return { settled: false, engineObservable };
    const provider = adapter.provider;
    const settled = await this.interruptedTurns.settleHeldTurnStarts(
      held,
      TURN_ENGINE_ENDED_MESSAGE,
    );
    // Proof from the store, not the pass: a row the pass left in place
    // (recovery declined, or a fence it does not release) stays held.
    const remaining = new Set(
      (() => {
        const read = this.sessionStartBoundaries.heldTurnStarts?.(threadId);
        return read?.kind === 'available'
          ? read.records.map((record) => record.boundaryId)
          : held.map((record) => record.boundaryId);
      })(),
    );
    const released = settled.filter((id) => !remaining.has(id));
    for (const boundaryId of released)
      this.options.logger.warn(
        'Held turn start settled: the engine process for this Session ended, so the turn is recorded as interrupted and the Session takes new turns',
        { threadId, boundaryId, provider, reason: 'engine-ended' },
      );
    if (remaining.size === 0) this.heldStartAdapters.delete(threadId);
    return { settled: released.length > 0, engineObservable };
  }

  /**
   * A turn already recorded as interrupted (its recovery abort is in the
   * store) reported a successful completion after all. Reachable only if an
   * engine was judged gone while it still ran, so it is logged as that, and
   * the conversation gets a notice after the reply saying the turn finished
   * and the interruption notice was premature. Nothing is removed: every
   * fact stays in the order it happened. Idempotent by the completion's id.
   */
  private noticeCompletionAfterInterruption(
    event: CanonicalRuntimeEvent,
  ): void {
    if (
      event.method !== 'turn.completed' ||
      event.finishReason === 'cancelled' ||
      event.turnId === undefined
    )
      return;
    const store = this.options.eventStore;
    if (!store) return;
    const recovery = store
      .listEventsForTurn(event.threadId, event.turnId, 64)
      .find(
        (stored) =>
          stored.payload.method === 'turn.aborted' &&
          stored.payload.recoveryTerminal === true,
      );
    if (!recovery) return;
    const eventId = `turn-completed-after-interruption:${event.eventId}`;
    if (store.hasEventId(eventId)) return;
    this.options.logger.warn(
      'A turn recorded as interrupted reported that it completed: its engine was judged gone while it still ran',
      {
        threadId: event.threadId,
        turnId: event.turnId,
        recoveryEventId: recovery.id,
      },
    );
    this.projectAndPublishEvent({
      eventId,
      provider: event.provider,
      threadId: event.threadId,
      turnId: event.turnId,
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      code: TURN_COMPLETED_AFTER_INTERRUPTION_CODE,
      message:
        'This turn finished after all: Station had recorded it as interrupted, but the agent completed it. Its reply above is what the agent did.',
    });
  }

  /**
   * What works instead when a turn names an earlier Session of a
   * conversation whose engine is gone and cannot be resumed: continuing the
   * conversation by its own id, which routes to its current Session and
   * starts a new one when that cannot take the turn. The message names the
   * conversation; the turn is not redirected, since the caller named one
   * Session and a different one would run it with a different engine state.
   */
  private staleConversationSessionHint(threadId: string): string | undefined {
    const conversationId =
      this.options.eventStore?.conversationForSession(threadId)?.conversationId;
    return conversationId !== undefined && conversationId !== threadId
      ? `This is an earlier Session of conversation ${conversationId}. Continue the conversation by that id; Station sends the message to its current Session, starting a new one if needed.`
      : undefined;
  }

  private isAdapterCurrent(adapter: ProviderAdapterShape): boolean {
    return this.options.adapterRegistry.get(adapter.provider) === adapter;
  }

  private assertAdapterCurrent(adapter: ProviderAdapterShape): void {
    if (!this.isAdapterCurrent(adapter)) {
      throw new Error(
        `${adapter.provider} adapter was replaced before the command could run.`,
      );
    }
  }

  private assertAdapterCurrentAfterCommand(
    adapter: ProviderAdapterShape,
  ): void {
    if (!this.isAdapterCurrent(adapter)) {
      throw new Error(
        `${adapter.provider} adapter was replaced while the command was running.`,
      );
    }
  }

  private captureAdapterSessions(
    adapter: ProviderAdapterShape,
  ): Map<string, ProviderSession> {
    return new Map(
      [...this.sessionReadModel].filter(
        ([threadId, session]) =>
          this.sessionAdapters.get(threadId) === adapter &&
          session.status !== 'closed',
      ),
    );
  }

  private finalizeStoppedAdapterSessions(
    adapter: ProviderAdapterShape,
    sessions: Map<string, ProviderSession>,
    reason: string,
  ): void {
    for (const [threadId, session] of sessions) {
      if (
        this.sessionReadModel.get(threadId) !== session ||
        this.sessionAdapters.get(threadId) !== adapter
      ) {
        continue;
      }
      this.projectAndPublishEvent({
        eventId: crypto.randomUUID(),
        provider: adapter.provider,
        threadId,
        createdAt: new Date().toISOString(),
        method: 'session.exited',
        sessionId: threadId,
        reason,
      });
      this.forgetThreadState(threadId, {
        policyThreads: true,
        flowBoundThreads: true,
      });
    }
  }

  /**
   * #4112: a failed start whose engine did not stop (its stop threw or
   * outlived the deadline). Its proxy credentials are already revoked, so the
   * Session must not stay `ready` and take turns its tools would refuse with
   * 401s. It is recorded as failed and refuses every command until its
   * engine's own exit lifts the refusal. There is no per-Session process kill;
   * a replaced adapter is still retired by the caller.
   */
  private refuseOrphanedFailedStart(
    adapter: ProviderAdapterShape,
    threadId: string,
  ): void {
    const tracked = this.sessionReadModel.get(threadId);
    if (
      tracked &&
      this.sessionAdapters.get(threadId) === adapter &&
      tracked.status !== 'closed' &&
      tracked.status !== 'dead'
    ) {
      try {
        this.projectAndPublishEvent({
          eventId: crypto.randomUUID(),
          provider: adapter.provider,
          threadId,
          createdAt: new Date().toISOString(),
          method: 'session.state-changed',
          sessionId: threadId,
          from: 'idle',
          to: 'errored',
          reason: 'Session start failed and its engine did not stop.',
          sessionState: 'failed',
          transitionReason: 'runtime_error',
          transitionSource: 'runtime',
        });
      } catch (error) {
        this.options.logger.warn(
          'Failed start session state was not recorded',
          {
            provider: adapter.provider,
            threadId,
            error: errorMessage(error),
          },
        );
      }
      // In memory too, whether or not the event was stored.
      const current = this.sessionReadModel.get(threadId);
      if (current && current.status !== 'error')
        this.sessionReadModel.set(threadId, { ...current, status: 'error' });
    }
    this.quarantinedThreads.add(threadId);
  }

  private stopAdapterEventConsumer(adapter: ProviderAdapterShape): void {
    const controller = this.adapterEventControllers.get(adapter);
    if (!controller) return;
    this.adapterEventControllers.delete(adapter);
    controller.abort(new Error(`${adapter.provider} adapter retired.`));
    for (const pending of this.startedSessionCommits.values()) {
      if (pending.adapter !== adapter) continue;
      pending.failure = new SessionStartIndeterminateError(
        undefined,
        'Session event consumer was retired.',
      );
      pending.resolve();
    }
  }

  /**
   * The ONE teardown seam for a thread's in-memory state (epic archive#4024,
   * archive#4131; seam map trap T2). Before this existed there were six divergent
   * copies of "forget this thread", each clearing a different subset — the
   * map calls that the single largest correctness hazard in the
   * decomposition, because moving any per-thread map into a sub-service
   * meant picking one copy's subset and silently changing the other five.
   *
   * The five maps every site already cleared are unconditional. The aspects
   * below are DECLARED divergence: each caller passes exactly the subset it
   * historically cleared, so this slice changes no behavior — it makes the
   * divergence visible at one seam. A later slice that wants to converge a
   * subset changes a flag at a named call site and owns that decision in
   * review, instead of six copies drifting silently.
   *
   * Current declared subsets (update this table when a caller changes;
   * the first segment of each caller names the enclosing method, or, for
   * the `forgetThreadState` dep closures DECLARED at the ctor seam, the
   * collaborator they are handed to — CredentialProfileRecovery and
   * CooperativeStop). `discardDraftSession`
   * (#2312) clears everything: the thread is deleted, so no binding, cached
   * owner or progress record of it may outlive the delete:
   * | caller | policyThreads | flowBoundThreads | ownerCache | turnProgress |
   * |---|---|---|---|---|
   * | CredentialProfileRecovery.quarantineSession | yes | yes | — | — |
   * | CooperativeStop.forgetLiveUserSession | yes | — | — | yes |
   * | dispatchWithReceipt.releaseUnknownOwnedWork | yes | yes | yes | yes |
   * | discardDraftSession | yes | yes | yes | yes |
   * | finalizeStoppedAdapterSessions | yes | yes | — | — |
   * | clearAbandonedAdoptionMemory | — | — | yes | — |
   * | recoverSessions.quarantineSession | yes | — | yes | — |
   * | evictCollidingAttachedAliases | — | — | yes | — |
   *
   * Deliberately NOT part of this seam: the deltaCoalescer flush/forget and
   * the quarantinedThreads guard (both are ordered BEFORE teardown at their
   * sites, with in-source comments carrying why), and the eventStore actions
   * (markSessionClosed / deleteThread — durable-store decisions, not memory
   * teardown).
   */
  private forgetThreadState(
    threadId: string,
    divergent: {
      policyThreads?: boolean;
      flowBoundThreads?: boolean;
      ownerCache?: boolean;
      turnProgress?: boolean;
    } = {},
  ): void {
    // Deletion, quarantine, and replacement all converge through this owned
    // teardown seam. Revoke before clearing the auth/adapter maps so a late
    // callback cannot observe a half-retired generation.
    const nativeTurnId = this.nativeTurnGenerations.get(threadId);
    if (nativeTurnId) {
      this.nativeTurnGenerations.delete(threadId);
      this.nativeOutputGrants.retireTerminal(threadId, nativeTurnId);
    }
    this.retireServerLogReads(threadId);
    this.stationControlPullRequests?.retireSession(threadId);
    this.activeDelegationGrants.delete(threadId);
    this.sessionAdapters.delete(threadId);
    this.lastEngineActivityAt.delete(threadId);
    this.threadProviders.delete(threadId);
    this.engineContextStartedFreshThreads.delete(threadId);
    this.sessionReadModel.delete(threadId);
    this.sessionConnectionIds.delete(threadId);
    // #484 phase A follow-up: the portable-consent verdict is per-incarnation,
    // not per-id — every deletion/quarantine/replacement path converges here,
    // so the cache retires here unconditionally. A recreated thread id
    // re-derives from the store (or records a fresh verdict at start) and can
    // never inherit a dead session's positive.
    this.portableConsentByThread.delete(threadId);
    this.settledStartEvents.delete(threadId);
    this.sessionAuthz.forgetTenantContext(threadId);
    if (divergent.policyThreads) this.flowPolicy.forgetPolicyBinding(threadId);
    if (divergent.flowBoundThreads) this.flowPolicy.forgetFlowBinding(threadId);
    if (divergent.ownerCache)
      this.sessionAuthz.invalidateSessionOwner(threadId);
    if (divergent.turnProgress) this.turnProgress.forgetThread(threadId);
    // #2456: new state, so unconditional — no caller ever kept it.
    this.childWork.forgetThread(threadId);
  }

  private async readPrerequisites(
    adapter: ProviderAdapterShape,
    connectionId?: string,
    threadId?: string,
  ): Promise<Prerequisite[]> {
    if (!adapter.getPrerequisites) return [];
    try {
      return await adapter.getPrerequisites({
        connectionId,
        // #5869: only an adapter that can answer from a saved model
        // provider is told which Session is starting; every other adapter
        // is asked exactly as before.
        ...(threadId && adapter.metadata.steppedAutomation?.modelProviderTypes
          ? { threadId }
          : {}),
      });
    } catch (error) {
      this.options.logger.warn('Failed to read adapter prerequisites', {
        provider: adapter.provider,
        error: errorMessage(error),
      });
      return [];
    }
  }

  private async assertAdapterReady(
    adapter: ProviderAdapterShape,
    connectionId?: string,
    /** #5869: the Session being started, for an adapter that reads it. */
    threadId?: string,
  ): Promise<void> {
    // #4520: every engine start (new, recovered or child work) passes here;
    // an engine the managed policy does not allow starts nothing.
    assertEngineAllowedByManagedPolicy(adapter.provider);
    const prerequisites = await this.readPrerequisites(
      adapter,
      connectionId,
      threadId,
    );
    const readiness = resolveRuntimeAdapterReadiness({
      adapter,
      engineId: engineIdForAdapter(adapter),
      enabled: true,
      prerequisites,
    });
    const missing = requiredMissingPrerequisites(prerequisites);

    if (missing.length === 0) {
      if (readiness.state === 'configured') {
        return;
      }
      throw new Error(
        `${adapter.provider} runtime is not ready: ${readiness.reason ?? readiness.state}`,
      );
    }

    throw new Error(
      `${adapter.provider} prerequisites missing: ${missing
        .map((item) => item.name)
        .join(', ')}`,
    );
  }

  private requireAdapter(provider: EngineId): ProviderAdapterShape {
    const adapter = this.options.adapterRegistry.get(provider);
    if (!adapter) {
      throw new Error(`Provider adapter not registered: ${provider}`);
    }
    return adapter;
  }

  /** Registered adapter declaration for execution-target preflight. */
  getProviderAdapter(provider: EngineId): ProviderAdapterShape | undefined {
    return this.options.adapterRegistry.get(provider);
  }

  /** The engine a session runs on, live or dormant; undefined if unknown. */
  /**
   * #3290: whether the thread's engine applies an approval posture. Every
   * engine but ACP answers per provider; an ACP thread answers for the
   * connection it runs on (`connectionId` when the caller has it, else the
   * one its session started with).
   */
  approvalKnobForThread(
    threadId: string,
    provider: EngineId,
    connectionId?: string,
  ): boolean {
    return approvalKnobSupported(
      provider,
      this.acpApprovalControlOfThread(threadId, provider, connectionId),
    );
  }

  /**
   * `unsupportedModelOptionKeys`, except that an ACP thread on a connection
   * whose approval rules Station sets also takes `approvalMode` (#3290). The
   * support table cannot say so: ACP is one provider for many engines, and
   * only some of them apply a posture.
   */
  private unsupportedOptionKeysForThread(
    threadId: string,
    provider: EngineId,
    modelOptions: Record<string, unknown> | undefined,
    connectionId?: string,
  ): string[] {
    const unsupported = unsupportedModelOptionKeys(provider, modelOptions);
    return provider === 'acp' &&
      this.approvalKnobForThread(threadId, provider, connectionId)
      ? unsupported.filter((key) => key !== 'approvalMode')
      : unsupported;
  }

  /**
   * #3290: a governance refusal completed with what Default would do in this
   * chat. Station's record of the applied mode goes back to what the engine
   * still runs first: the refused mode never applied, and a Default pick
   * must not resolve against it.
   */
  private async completeGovernanceRefusal(
    error: ApprovalGovernanceRefusedError,
    input: {
      threadId: string;
      agentSlug: string | undefined;
      capturedAgent: { approvalMode?: ApprovalMode } | undefined;
      prior: ReturnType<ApprovalPosture['appliedOf']>;
    },
  ): Promise<ApprovalGovernanceRefusedError> {
    this.approvalPosture.restoreApplied(input.threadId, input.prior);
    const request = await this.approvalPosture.defaultPickRequest({
      threadId: input.threadId,
      ...(input.agentSlug ? { agentSlug: input.agentSlug } : {}),
      ...(input.capturedAgent ? { capturedAgent: input.capturedAgent } : {}),
    });
    return new ApprovalGovernanceRefusedError(
      `${error.message} ${
        request === 'configured'
          ? "Picking Default won't avoid this: it applies the approval mode set as this Agent's or this Station's default."
          : request === 'takeover'
            ? "Picking Default won't avoid this: Station already applied its approval rules in this chat, so Default keeps them at Ask."
            : "Pick Default to keep using OpenCode's own settings."
      }`,
    );
  }

  /**
   * #3290: who answers this ACP connection's approvals on this Station, for
   * the start resolution's per-invocation settings check.
   */
  acpApprovalControlOf(connectionId: string): AcpApprovalControl | undefined {
    return this.options.acpApprovalControl?.(connectionId);
  }

  /** See {@link OrchestrationServiceOptions.readCredentialSelection}. */
  readCredentialSelection(connectionId: string): Promise<
    | {
        activeProfileRef: string | null;
        namespace?: string;
        launch?: 'proxy' | 'override';
      }
    | undefined
  > {
    return (
      this.options.readCredentialSelection?.(connectionId) ??
      Promise.resolve(undefined)
    );
  }

  private acpApprovalControlOfThread(
    threadId: string,
    provider: EngineId,
    connectionId?: string,
  ): AcpApprovalControl | undefined {
    if (provider !== 'acp') return undefined;
    const started =
      connectionId ??
      this.sessionConnectionIds.get(threadId) ??
      this.readLatestSessionStartMetadata(threadId)?.connectionId;
    return typeof started === 'string' && started
      ? this.options.acpApprovalControl?.(started)
      : undefined;
  }

  private threadProviderForPosture(threadId: string): EngineId | undefined {
    return (
      this.threadProviders.get(threadId) ??
      this.sessionReadModel.get(threadId)?.provider ??
      this.options.eventStore?.readSessionByThread(threadId)?.provider
    );
  }

  /**
   * #2915 (owner decision): an "Auto-accept file edits for this session"
   * answer lasts until the user changes mode. Whether this answer is one: a
   * session answer whose grant (`toolRequestSessionGrantFromPayload`, the
   * computation the approval surfaces and the Claude adapter use) is
   * `edit-mode`, read from the request as it stands before it is answered.
   * An all-scoped answer to an edit uses the adapter’s session-wide grant
   * and leaves the approval mode as recorded.
   */
  private isEditModeSessionAnswer(
    command: {
      threadId: string;
      requestId: string;
      decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel';
      sessionGrantScope?: SessionGrantScope;
    },
    provider: EngineId,
  ): boolean {
    if (command.decision !== 'acceptForSession') return false;
    if (command.sessionGrantScope !== undefined) return false;
    if (!this.approvalKnobForThread(command.threadId, provider)) return false;
    let current: ReturnType<EventStore['readCurrentRequestEvent']> | undefined;
    try {
      current = this.options.eventStore?.readCurrentRequestEvent(
        command.threadId,
        command.requestId,
      );
    } catch {
      return false;
    }
    if (current?.state !== 'found') return false;
    // The grant derives from the whole request: a spilled argument subtree
    // can hold what escalates it (docs/design/event-content-spill.md).
    const opened = current.event.payload.spilledContent
      ? (this.options.eventStore?.resolveCanonicalEventContent(
          current.event.payload,
        ) ?? current.event.payload)
      : current.event.payload;
    return (
      opened.method === 'request.opened' &&
      toolRequestSessionGrantFromPayload(opened.payload, opened.provider) ===
        'edit-mode'
    );
  }

  /**
   * #2915 (owner decision): once the engine has taken an edit-mode answer,
   * record an `auto` posture decision for the conversation exactly as a
   * composer pick of Auto would, so the chip, later turns and their metadata
   * agree with the engine and picking Ask ends it. Only a caller holding
   * `setApprovalMode` authority gets here (`approvalModeAuthority`). A
   * standing `auto` or `never` is left alone (the answer never tightens a
   * posture). `standing` was read before the answer was sent. Any decision
   * recorded since (Ask, Auto or full access) wins: nothing is recorded, and
   * the next turn re-applies it.
   */
  private recordEditModeAutoPosture(
    threadId: string,
    provider: EngineId,
    standing: ApprovalPostureDecision | undefined,
    context:
      | { clientOrigin?: ClientOrigin; principal?: PrincipalRef }
      | undefined,
  ): void {
    if (standing?.approvalMode === 'auto' || standing?.approvalMode === 'never')
      return;
    // The compare-and-set admits a pick at least as strict as a newer
    // decision (Auto over a newer full access), so a newer decision of any
    // kind is checked here, in the same synchronous step as the append.
    if (
      this.approvalPosture.decision(threadId)?.sequence !== standing?.sequence
    )
      return;
    this.recordApprovalModeDecision({
      threadId,
      provider,
      approvalMode: 'auto',
      basedOnSequence: standing?.sequence ?? null,
      ...(context?.clientOrigin ? { clientOrigin: context.clientOrigin } : {}),
      ...(context?.principal ? { principal: context.principal } : {}),
    });
  }

  /**
   * #2436: record one approval-posture decision on `threadId` as a
   * `session.approval-mode-set` event. The event store assigns its global
   * sequence, which is the order every client folds and the order
   * `ApprovalPosture.resolve` applies.
   *
   * Compare-and-set: a pick not provably at least as strict as the standing
   * decision (a Default, or a loosening) is recorded only if no newer
   * decision exists for the conversation; otherwise nothing is written and
   * the result names the decision that stands. Ask is always recorded
   * (`ApprovalPosture.supersedingDecision`). The check and the append run in
   * one synchronous step, so no other decision can land between them.
   *
   * The thread need not have a session yet: the foreground executor records a
   * pick its first send carries BEFORE that session starts, so the spawn is
   * already in it. Authorization belongs to the caller (the command route
   * and the executor's own authorized entry points).
   */
  recordApprovalModeDecision(input: {
    threadId: string;
    provider: EngineId;
    approvalMode: ApprovalMode;
    basedOnSequence: number | null;
    clientOrigin?: ClientOrigin;
    principal?: PrincipalRef;
    /** #1796: set only by `resetFullAccessGrantedBy`. */
    revocation?: SessionApprovalModeSetEvent['revocation'];
    /** #4518: set only by `recordPersonalApprovalDefault`. */
    source?: SessionApprovalModeSetEvent['source'];
  }): SetApprovalModeResult {
    // #4518: no decision above the machine's managed approval ceiling is
    // recorded, whichever path records it (the command route, a pick carried
    // on a send, a delegated or agent-tool pick). The routes refuse first
    // with the same message; this is the one writer, so it holds for all.
    if (managedCeilingRefuses(input.approvalMode))
      throw new ManagedApprovalCeilingRefusedError();
    const standing = this.approvalPosture.supersedingDecision(
      input.threadId,
      input.approvalMode,
      input.basedOnSequence,
    );
    if (standing) {
      return {
        threadId: input.threadId,
        recorded: false,
        approvalMode: standing.approvalMode,
        sequence: standing.sequence,
      };
    }
    const eventId = crypto.randomUUID();
    this.projectAndPublishEvent(
      withClientOrigin<SessionApprovalModeSetEvent>(
        {
          eventId,
          provider: input.provider,
          threadId: input.threadId,
          createdAt: new Date().toISOString(),
          method: 'session.approval-mode-set',
          sessionId: input.threadId,
          approvalMode: input.approvalMode,
          ...(input.principal ? { principal: input.principal } : {}),
          ...(input.revocation ? { revocation: input.revocation } : {}),
          ...(input.source ? { source: input.source } : {}),
        },
        input.clientOrigin,
      ),
    );
    const sequence = this.readEventGlobalSequence(eventId);
    if (sequence === undefined) {
      throw new Error('The approval mode could not be recorded.');
    }
    return {
      threadId: input.threadId,
      recorded: true,
      approvalMode: input.approvalMode,
      sequence,
    };
  }

  /**
   * #1796 (owner decision, G3): revoking a device's full access resets the
   * full access it had already granted. Called when the operator removes
   * `approval:full-access` from a device, or revokes the device.
   *
   * Per conversation the device touched (a decision it recorded, or a
   * session it started or adopted, each read from the server-derived
   * `clientOrigin` of the event or command receipt):
   *
   * - Its standing decision is `never`, or a Default that resolves to
   *   unconfined `never` (`approvalPickReachesFullAccess`): an Ask is
   *   recorded.
   * - No decision stands, and it started a session `host`: an Ask is
   *   recorded, unless that session's `never` comes from its Agent's or the
   *   Station's default, which is listed and left alone.
   * - A standing decision by anyone else is left alone, and listed when it
   *   keeps the conversation at full access.
   *
   * Each Ask is a new decision attributed to the operator (`clientOrigin`
   * of the revoking request) carrying `revocation`; history is never
   * deleted. Recording a decision does not touch a running turn: the next
   * turn start or respawn applies it (`ApprovalPosture.resolve`, where a
   * decision wins over a start's carried mode). A `host` start stamp stays as
   * written. One this device granted applies as `workspace` from then on
   * (`readStartConfinementStamp`), so that session's next turn runs
   * confined; one someone else granted still runs unconfined, at Ask where
   * an Ask was recorded: the engine asks before acting. `never` decisions
   * from before decisions carried an actor are listed as unattributed, never
   * reset.
   */
  async resetFullAccessGrantedBy(input: {
    deviceId: string;
    cause: 'scope-removed' | 'device-revoked';
    clientOrigin: ClientOrigin;
  }): Promise<FullAccessRevocationReport> {
    const store = this.options.eventStore;
    const reset: Array<FullAccessRevocationReport['reset'][number]> = [];
    const stillFullAccess: Array<
      FullAccessRevocationReport['stillFullAccess'][number]
    > = [];
    const reconfined: Array<FullAccessRevocationReport['reconfined'][number]> =
      [];
    const stillUnconfined: Array<
      FullAccessRevocationReport['stillUnconfined'][number]
    > = [];
    if (!store)
      return {
        cause: input.cause,
        reset,
        stillFullAccess,
        reconfined,
        stillUnconfined,
        unattributedHostStarts: { sessions: [], total: 0 },
      };
    const conversationOf = (threadId: string) =>
      store.conversationForSession(threadId)?.conversationId ?? threadId;
    const threadsOf = (conversationId: string, seed: string) => [
      seed,
      ...store.conversationSessions(conversationId).map((s) => s.sessionId),
    ];
    const byDevice = (actor: ClientOriginActor | undefined) =>
      actor?.kind === 'device' && actor.deviceId === input.deviceId;
    const started = new Set(
      store.hostStartThreadsGrantedByDevice(input.deviceId),
    );
    const conversations = new Map<string, string>();
    for (const threadId of [
      ...store.approvalModeDecisionThreadsByDevice(input.deviceId),
      ...started,
    ])
      if (!conversations.has(conversationOf(threadId)))
        conversations.set(conversationOf(threadId), threadId);
    const unattributed = new Map<string, string>();
    for (const threadId of store.unattributedFullAccessDecisionThreads())
      if (!conversations.has(conversationOf(threadId)))
        unattributed.set(conversationOf(threadId), threadId);

    const recordAsk = (
      conversationId: string,
      threadId: string,
      basedOn: number | null,
      was: FullAccessRevocationReport['reset'][number]['was'],
    ) => {
      const provider = this.threadProviderForPosture(threadId);
      if (!provider || !this.approvalKnobForThread(threadId, provider)) return;
      this.recordApprovalModeDecision({
        threadId,
        provider,
        approvalMode: 'ask',
        basedOnSequence: basedOn,
        clientOrigin: input.clientOrigin,
        revocation: {
          reason: 'device-full-access-revoked',
          deviceId: input.deviceId,
          cause: input.cause,
        },
      });
      reset.push({ conversationId, was });
    };
    const decisionReason = (
      actor: ClientOriginActor | undefined,
    ): FullAccessRevocationReport['stillFullAccess'][number]['reason'] =>
      actor?.kind === 'operator'
        ? 'operator-decision'
        : actor?.kind === 'device'
          ? 'another-device-decision'
          : 'unattributed-decision';
    /** The default that puts a `host` session of the conversation at `never`. */
    const hostDefaultSource = async (threads: readonly string[]) => {
      for (const threadId of new Set(threads)) {
        if (this.readStartConfinementStamp(threadId) !== 'host') continue;
        const agentSlug =
          this.readLatestSessionStartMetadata(threadId)?.agentSlug;
        const source = await this.approvalPosture.fullAccessDefaultSource(
          typeof agentSlug === 'string' ? agentSlug : undefined,
        );
        if (source) return source;
      }
      return undefined;
    };

    const grantedConversations: Array<[string, string, string[]]> = [];
    for (const [conversationId, seed] of conversations) {
      const threads = threadsOf(conversationId, seed);
      const standing = this.approvalPosture.decision(seed);
      // The sessions this device's grant unconfined, from the stamp as
      // written (the grant is already gone, so the applied stamp says
      // `workspace` for them now).
      const grantedHere = threads.filter((threadId) => {
        const grantor = this.readStartConfinementGrantor(threadId);
        return (
          this.readStartConfinementStampAsWritten(threadId) === 'host' &&
          grantor?.kind === 'device' &&
          grantor.deviceId === input.deviceId
        );
      });
      if (grantedHere.length > 0)
        grantedConversations.push([conversationId, seed, grantedHere]);
      if (standing && byDevice(standing.actor)) {
        if (standing.approvalMode === 'never') {
          recordAsk(
            conversationId,
            standing.threadId,
            standing.sequence,
            'never',
          );
        } else if (
          standing.approvalMode === 'connection-default' &&
          (await this.approvalPickReachesFullAccess({
            threadId: standing.threadId,
            pick: 'connection-default',
          }))
        ) {
          recordAsk(
            conversationId,
            standing.threadId,
            standing.sequence,
            'default-reaching-full-access',
          );
        } else if (standing.approvalMode === 'auto' && grantedHere.length > 0) {
          // Auto on a session this device's grant unconfined acts without
          // asking, outside the workspace: full access in effect.
          recordAsk(
            conversationId,
            standing.threadId,
            standing.sequence,
            'auto-on-host',
          );
        }
        continue;
      }
      if (standing) {
        // Someone else's decision governs: never changed here.
        if (standing.approvalMode === 'never')
          stillFullAccess.push({
            conversationId,
            reason: decisionReason(standing.actor),
          });
        else if (
          standing.approvalMode === 'connection-default' &&
          (await this.approvalPickReachesFullAccess({
            threadId: standing.threadId,
            pick: 'connection-default',
          }))
        ) {
          const source = await hostDefaultSource(threads);
          if (source) stillFullAccess.push({ conversationId, reason: source });
        }
        continue;
      }
      // A session this device started at full access, with no decision
      // since: its engine keeps the start's mode, so record Ask. A `never`
      // that comes from a default on a session still unconfined for
      // another reason is listed instead.
      const source = await hostDefaultSource(threads);
      if (source) {
        stillFullAccess.push({ conversationId, reason: source });
      } else if (grantedHere[0]) {
        // Its `never` came from the Agent's or Station's default: that
        // default is not this device's to take back. Re-confinement (listed
        // above) is what revoking its grant changes there.
        const agentSlug = this.readLatestSessionStartMetadata(
          grantedHere[0],
        )?.agentSlug;
        const fromDefault = await this.approvalPosture.fullAccessDefaultSource(
          typeof agentSlug === 'string' ? agentSlug : undefined,
        );
        if (!fromDefault)
          recordAsk(conversationId, grantedHere[0], null, 'host-start');
      }
    }
    // Sessions this device's grant unconfined. The applied stamp reads the
    // grant live, so each is confined from its next turn: a standing
    // decision's mode is re-applied under `workspace`, and with no decision
    // the turn re-applies the mode its engine runs (#2898, the confinement
    // change exception to #2144 slice 6); or from its next start or respawn.
    // A running engine whose last turn ran under the confinement that no
    // longer holds is listed as still unconfined until that next turn, one
    // entry per running session, so the operator can stop it at once. A
    // conversation with none such (no engine running, or one already
    // re-confined by a turn) is listed as re-confined. Everything is
    // listed as still unconfined when this Station cannot check the grant.
    // A standing `never` from someone else keeps the conversation unconfined
    // anyway and is listed as still at full access.
    for (const [conversationId, seed, granted] of grantedConversations) {
      const standing = this.approvalPosture.decision(seed);
      if (standing?.approvalMode === 'never') continue;
      const running = [...new Set(granted)].filter(
        (threadId) =>
          this.sessionAdapters.has(threadId) &&
          this.ranUnconfinedNowConfined(threadId),
      );
      if (!this.options.isFullAccessGrantorCurrent)
        stillUnconfined.push({ conversationId, until: 'grant-not-checked' });
      else if (running.length > 0)
        for (const sessionId of running)
          stillUnconfined.push({
            conversationId,
            sessionId,
            until: 'next-turn',
          });
      else reconfined.push({ conversationId });
    }
    // Live `host` sessions started before the grantor was recorded: listed,
    // never reset. Only sessions this process tracks, and at most
    // UNATTRIBUTED_HOST_START_LIMIT of them.
    const unattributedHostStarts: Array<
      NonNullable<
        FullAccessRevocationReport['unattributedHostStarts']
      >['sessions'][number]
    > = [];
    let unattributedHostStartCount = 0;
    const listed = new Set(conversations.keys());
    const unattributedSeeds = new Map<string, string>();
    for (const session of this.sessionReadModel.values()) {
      if (session.status === 'closed' || session.status === 'dead') continue;
      const threadId = session.threadId;
      if (this.readStartConfinementStamp(threadId) !== 'host') continue;
      if (this.readStartConfinementGrantor(threadId)) continue;
      const conversationId = conversationOf(threadId);
      if (listed.has(conversationId)) continue;
      listed.add(conversationId);
      unattributedSeeds.set(conversationId, threadId);
      unattributedHostStartCount += 1;
      if (unattributedHostStarts.length < UNATTRIBUTED_HOST_START_LIMIT)
        unattributedHostStarts.push({
          conversationId,
          startedAt:
            store.latestEventByMethod(threadId, 'session.started')?.createdAt ??
            session.createdAt,
        });
    }
    for (const [conversationId, seed] of unattributed) {
      const standing = this.approvalPosture.decision(seed);
      if (standing?.approvalMode === 'never' && !standing.actor)
        stillFullAccess.push({
          conversationId,
          reason: 'unattributed-decision',
        });
    }
    // Each entry names its conversation by title where it has one, and a
    // session to open it by: plain data a client renders as text.
    const describe = <T extends { conversationId: string }>(entry: T): T => {
      const seed =
        conversations.get(entry.conversationId) ??
        unattributed.get(entry.conversationId) ??
        unattributedSeeds.get(entry.conversationId);
      if (!seed) return entry;
      const title = store.conversationTitle([
        entry.conversationId,
        ...threadsOf(entry.conversationId, seed),
      ]);
      // An entry that names its session (a running one) keeps it.
      return {
        sessionId: seed,
        ...entry,
        ...(title ? { title } : {}),
      };
    };
    return {
      cause: input.cause,
      reset: reset.map(describe),
      stillFullAccess: stillFullAccess.map(describe),
      reconfined: reconfined.map(describe),
      stillUnconfined: stillUnconfined.map(describe),
      unattributedHostStarts: {
        sessions: unattributedHostStarts.map(describe),
        total: unattributedHostStartCount,
      },
    };
  }

  /**
   * #3161: an external engine's `declare_pull_request` call. The session is
   * the verified caller's own and the turn is whichever turn it is running
   * now; the declaration lands when that turn completes.
   */
  declareStationControlPullRequest(input: {
    sessionId: string;
    pullRequest: StationControlPullRequestIdentity;
    label?: string;
  }): Promise<StationControlPullRequestDeclarationOutcome> {
    if (!this.stationControlPullRequests)
      throw new StationControlPullRequestUnavailableError('unconfigured');
    return this.stationControlPullRequests.declare(input);
  }

  /**
   * #4830: the turn a station-control call from `threadId` is inferred to
   * be made in. An engine's call names no turn, so this infers the turn the
   * Session is running, as Station's persisted lifecycle fold answers (the
   * lease `declare_pull_request` uses too); #4882 replaces the inference
   * with a turn-bound credential. A concurrent steer can clear a send's
   * pending reservation (#4850 review), so `pending` is not exhaustive. `pending` while a send's start is not
   * yet stored (in flight, accepted but not arrived, or held), when the
   * stored newest start is not the turn now running; `none` when no turn
   * runs. Callers deciding authority from it refuse anything but `turn`.
   */
  stationControlCallingTurn(
    threadId: string,
  ):
    | { readonly kind: 'turn'; readonly turnId: string }
    | { readonly kind: 'pending' | 'none' } {
    if (this.clientOriginTurns.holdsTurnStart(threadId))
      return { kind: 'pending' };
    const turnId = this.activeTurnIdOfThread(threadId);
    return turnId ? { kind: 'turn', turnId } : { kind: 'none' };
  }

  grantDelegatedAppearance(
    threadId: string,
    grant: { ownerId: string; parentSessionId: string; clientTurnId: string },
  ): () => void {
    if (this.delegatedAppearance.has(threadId))
      throw new Error('This task already has an appearance proposal grant.');
    this.delegatedAppearance.set(threadId, grant);
    return () => {
      if (this.delegatedAppearance.get(threadId) === grant)
        this.delegatedAppearance.delete(threadId);
    };
  }

  /**
   * #4511: a person took over this automation Session, which the automation
   * started for `taskId`. Recorded by the automation runtime at each of that
   * person's turn admissions, so a restart that forgets it restores it before
   * the person's next turn starts.
   */
  recordPersonTakeover(threadId: string, taskId: string): void {
    this.personTakeovers.set(threadId, taskId);
  }

  /**
   * The Task a Station Control call from this Session may read and write as
   * its own, when the Session itself acts for no one. Only in an automation
   * Session a person took over, only while the turn that person typed is the
   * running turn, and only the Task the automation created for it (the
   * Session's room execution binding must still name it). The person's other
   * authority is never lent: the Session's context began with content nobody
   * on the owner's side wrote. Any other turn (the automation's own, an
   * engine-opened one, a later wake) and the time between turns get none.
   */
  stationControlOwnTaskGrant(threadId: string): string | undefined {
    const taskId = this.personTakeovers.get(threadId);
    const store = this.options.eventStore;
    if (!taskId || !store) return undefined;
    if (store.readProjectTaskRoomExecutionBinding(threadId)?.taskId !== taskId)
      return undefined;
    const started = store.latestOwnTurnStarted(threadId)?.payload;
    if (
      !started?.turnId ||
      !isPersonAuthoredTurn(started) ||
      this.activeTurnIdOfThread(threadId) !== started.turnId
    )
      return undefined;
    return taskId;
  }

  delegatedAppearanceOwner(threadId: string): string | undefined {
    const grant = this.delegatedAppearance.get(threadId);
    if (!grant || !this.sessionAdapters.has(threadId)) return undefined;
    const first = this.options.eventStore?.firstTurnStartedWithPrompt(
      threadId,
      false,
      false,
    )?.payload;
    if (
      first?.method !== 'turn.started' ||
      first.dispatchOrigin !== 'delegation' ||
      first.clientTurnId !== grant.clientTurnId ||
      !first.turnId ||
      this.activeTurnIdOfThread(threadId) !== first.turnId ||
      this.resolveSessionActingPrincipal(grant.parentSessionId)?.id !==
        grant.ownerId
    )
      return undefined;
    return grant.ownerId;
  }

  captureHtmlReplyPublisher(
    sessionId: string,
  ):
    | ((conversationId: string, page: PreparedHtmlReply) => HtmlReplyReference)
    | null
    | undefined {
    const adapterId =
      this.sessionAdapters.get(sessionId)?.provider ??
      this.options.eventStore?.readSessionByThread(sessionId)?.provider;
    if (adapterId !== 'acp' && adapterId !== 'codex') return undefined;
    const turn = this.activeStationControlTurn(sessionId);
    const store = this.options.eventStore;
    const start = store?.latestOwnTurnStarted(sessionId)?.payload;
    if (
      !store ||
      !turn ||
      start?.method !== 'turn.started' ||
      start.turnId !== turn.turnId
    )
      return null;
    return (conversationId, page) => {
      if (
        !turn.isCurrent() ||
        store.latestOwnTurnStarted(sessionId)?.payload.eventId !==
          start.eventId ||
        !this.deltaCoalescer.flushThread(sessionId)
      )
        throw new Error(
          'The publishing turn ended before the visual reply was ready.',
        );
      return store.htmlReplyPages().publish(sessionId, conversationId, page, {
        turnStartId: start.eventId,
        commit: (reference, insert) => {
          const itemId = `${HTML_REPLY_PUBLICATION_ID_PREFIX}${reference.pageId}`;
          const published = this.publishCanonicalEvent(
            {
              eventId: reference.pageId,
              method: 'tool.completed',
              provider: adapterId,
              threadId: sessionId,
              turnId: turn.turnId,
              ...(start.invocationId
                ? { invocationId: start.invocationId }
                : {}),
              itemId,
              toolCallId: itemId,
              toolName: 'station-control/html_render',
              status: 'success',
              output: { success: true, htmlReply: reference },
              createdAt: new Date().toISOString(),
            },
            insert,
          );
          if (!published)
            throw new Error('The turn could not publish its visual reply.');
        },
      });
    };
  }

  /** The turn the session is running, as the lease for what it declares. */
  private activeStationControlTurn(
    threadId: string,
  ): StationControlActiveTurn | undefined {
    const adapter = this.sessionAdapters.get(threadId);
    if (!adapter || this.quarantinedThreads.has(threadId)) return undefined;
    const turnId = this.activeTurnIdOfThread(threadId);
    if (!turnId) return undefined;
    return {
      turnId,
      adapterId: adapter.provider,
      isCurrent: () =>
        this.sessionAdapters.get(threadId) === adapter &&
        this.isAdapterCurrent(adapter) &&
        !this.quarantinedThreads.has(threadId) &&
        this.activeTurnIdOfThread(threadId) === turnId,
    };
  }

  private readonly serverLogReadGrants = new Set<string>();
  private readonly serverLogReads = new Map<
    string,
    {
      requestId: string;
      eventId: string;
      turnId: string;
      settle: (
        status: 'approved' | 'denied' | 'cancelled' | 'expired',
      ) => boolean;
    }
  >();

  private retireServerLogReads(threadId: string): void {
    this.serverLogReadGrants.delete(threadId);
    this.serverLogReads.get(threadId)?.settle('cancelled');
  }

  /**
   * Ends every session's server log grant and cancels every open log
   * approval, as when the `chatServerLogApproval` setting is turned off:
   * turning it back on asks the owner again.
   */
  revokeServerLogReads(): void {
    this.serverLogReadGrants.clear();
    for (const read of [...this.serverLogReads.values()])
      read.settle('cancelled');
  }

  async requestServerLogRead(
    threadId: string,
    description: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const provider = this.threadProviderForPosture(threadId);
    const turnId = this.activeTurnIdOfThread(threadId);
    if (
      !provider ||
      !turnId ||
      signal.aborted ||
      this.eventConsumptionStopped ||
      this.serverLogReads.has(threadId)
    )
      return false;

    if (this.serverLogReadGrants.has(threadId)) return true;

    const requestId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const base = { threadId, turnId, provider, requestId };
    const publish = (event: CanonicalRuntimeEvent) => {
      try {
        return this.projectAndPublishEvent(event);
      } catch (error) {
        this.options.logger.warn('Could not publish the server log approval', {
          threadId,
          requestId,
          error,
        });
        return false;
      }
    };
    return new Promise<boolean>((resolve) => {
      const cancel = () => settle('cancelled');
      const timeout = setTimeout(() => settle('expired'), 60_000);
      const retire = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        this.serverLogReads.delete(threadId);
      };
      const settle = (
        status: 'approved' | 'denied' | 'cancelled' | 'expired',
      ) => {
        retire();
        const persisted = publish({
          ...base,
          eventId: crypto.randomUUID(),
          createdAt: new Date().toISOString(),
          method: 'request.resolved',
          status,
        });
        resolve(persisted && status === 'approved');
        return persisted;
      };
      this.serverLogReads.set(threadId, { requestId, eventId, turnId, settle });
      signal.addEventListener('abort', cancel, { once: true });
      if (
        !publish({
          ...base,
          eventId,
          createdAt: new Date().toISOString(),
          method: 'request.opened',
          requestType: 'approval',
          title: 'Allow this server log query?',
          approvalOrigin: 'server-log',
          payload: { toolName: 'read_logs' },
          description,
        })
      ) {
        retire();
        resolve(false);
      }
    });
  }

  private readonly defaultToolsTargets = new DefaultToolsTargetApprovals();

  /** The stored question `requestId` names, when it is Station's own. */
  private defaultToolsTargetQuestion(
    threadId: string,
    requestId: string,
  ): { key: string; event: CanonicalRuntimeEvent } | undefined {
    let current: ReturnType<EventStore['readCurrentRequestEvent']> | undefined;
    try {
      current = this.options.eventStore?.readCurrentRequestEvent(
        threadId,
        requestId,
      );
    } catch {
      return undefined;
    }
    if (current?.state !== 'found') return undefined;
    const event = current.event.payload as CanonicalRuntimeEvent;
    const key = defaultToolsTargetKeyOf(event);
    return key ? { key, event } : undefined;
  }

  /**
   * Whether an answer to this question can still start anything: a call is
   * waiting on it in this process, and the turn it was asked in is still the
   * chat's running turn.
   */
  private defaultToolsTargetLive(
    threadId: string,
    opened: CanonicalRuntimeEvent & { requestId?: string },
  ): boolean {
    if (!opened.requestId) return false;
    if (!this.defaultToolsTargets.hasWaiters(opened.requestId)) return false;
    return (
      opened.turnId === undefined ||
      this.activeTurnIdOfThread(threadId) === opened.turnId
    );
  }

  /**
   * Close a question no call is waiting on any more (its call gave up, its
   * turn ended, or Station restarted), so that answering it later starts
   * nothing. Its waiters, if any, are told to ask again.
   */
  private closeDefaultToolsTarget(
    threadId: string,
    opened: CanonicalRuntimeEvent & { requestId?: string },
  ): void {
    if (!opened.requestId) return;
    this.defaultToolsTargets.forget(opened.requestId);
    try {
      this.projectAndPublishEvent({
        eventId: crypto.randomUUID(),
        provider: opened.provider,
        threadId,
        ...(opened.turnId ? { turnId: opened.turnId } : {}),
        requestId: opened.requestId,
        createdAt: new Date().toISOString(),
        method: 'request.resolved',
        status: 'expired',
      });
    } catch (error) {
      this.options.logger.warn(
        'Could not close the default tools target question',
        { threadId, requestId: opened.requestId, error },
      );
    }
  }

  private answerDefaultToolsTarget(
    threadId: string,
    requestId: string,
    question: { key: string; event: CanonicalRuntimeEvent },
    decision: 'accept' | 'decline' | 'cancel',
  ): void {
    const opened = question.event;
    const persisted = this.projectAndPublishEvent({
      eventId: crypto.randomUUID(),
      provider: opened.provider,
      threadId,
      ...(opened.turnId ? { turnId: opened.turnId } : {}),
      requestId,
      createdAt: new Date().toISOString(),
      method: 'request.resolved',
      status:
        decision === 'accept'
          ? 'approved'
          : decision === 'cancel'
            ? 'cancelled'
            : 'denied',
    });
    if (!persisted)
      throw new RequestEventGuardError(
        'request_verification_unavailable',
        'Station could not record this decision.',
      );
    this.defaultToolsTargets.answer(requestId, decision === 'accept');
  }

  /**
   * #6067: ask the person, on the calling chat, whether its default tools may
   * start the work `ask` names, and wait a bounded time for the answer.
   *
   * One approval is for one call. It is taken by the call waiting here and
   * is not kept, so nothing answers a later call but the person. A question
   * lives only while a call waits on it: when this call stops waiting it
   * closes the question, and a question an earlier call or process left on
   * the chat is closed before a new one is put. An answer that arrives for a
   * question nobody waits on, or whose turn has ended, starts nothing
   * (`respondToRequest`).
   *
   * No approval mode, standing grant or Autopilot grant is read: only
   * `respondToRequest` from a person records an approval.
   */
  async requestDefaultToolsTargetApproval(
    threadId: string,
    ask: DefaultToolsTargetAsk,
    signal?: AbortSignal,
    holdMs: number = this.options.defaultToolsTargetHoldMs ??
      DEFAULT_TOOLS_TARGET_HOLD_MS,
  ): Promise<DefaultToolsTargetOutcome> {
    const provider = this.threadProviderForPosture(threadId);
    const store = this.options.eventStore;
    if (!provider || !store || this.eventConsumptionStopped)
      return 'unavailable';
    // A second call for the very same thing while the first still waits
    // joins its question; only one of them takes the approval.
    let requestId = this.defaultToolsTargets.openRequestId(threadId, ask.key);
    if (!requestId) {
      // Whatever an earlier call or an earlier process left open on this
      // chat has no call waiting on it. Close it: it must not be answered
      // in place of the question this call puts.
      try {
        for (const stored of store.listUnresolvedRequestEvents(threadId)) {
          const event = stored.payload as CanonicalRuntimeEvent;
          if (
            event.method === 'request.opened' &&
            defaultToolsTargetKeyOf(event) !== undefined &&
            !this.defaultToolsTargets.hasWaiters(event.requestId)
          )
            this.closeDefaultToolsTarget(threadId, event);
        }
      } catch {
        return 'unavailable';
      }
      requestId = crypto.randomUUID();
      const turnId = this.activeTurnIdOfThread(threadId);
      let published = false;
      try {
        published = this.projectAndPublishEvent({
          eventId: crypto.randomUUID(),
          provider,
          threadId,
          ...(turnId ? { turnId } : {}),
          requestId,
          createdAt: new Date().toISOString(),
          method: 'request.opened',
          requestType: 'approval',
          title: ask.title,
          ...(ask.description ? { description: ask.description } : {}),
          approvalOrigin: DEFAULT_TOOLS_TARGET_APPROVAL_ORIGIN,
          payload: {
            toolName: ask.toolName,
            singleCallApproval: true,
            defaultToolsTarget: { key: ask.key },
          },
        });
      } catch (error) {
        this.options.logger.warn(
          'Could not publish the default tools target question',
          { threadId, requestId, error },
        );
      }
      if (!published) return 'unavailable';
    }
    this.defaultToolsTargets.track(requestId, threadId, ask.key);
    const outcome = await this.defaultToolsTargets.wait(
      requestId,
      holdMs,
      signal,
    );
    if (
      outcome === 'waiting' &&
      !this.defaultToolsTargets.hasWaiters(requestId)
    ) {
      // This call gave up (nobody answered in time, or it was cancelled) and
      // no other call waits on the question: close it.
      const open = this.defaultToolsTargetQuestion(threadId, requestId);
      if (open) this.closeDefaultToolsTarget(threadId, open.event);
    }
    return outcome;
  }

  private activeTurnIdOfThread(threadId: string): string | undefined {
    // The fold that keeps a turn live through Codex's deferred-retriable error
    // (`willRetry`): the engine is still working that turn and will complete
    // it, so a declaration made in it must not be dropped. A real terminal (a
    // non-retriable error, an abort, a completion, an exit) still ends it.
    return interruptibleTurnIdForEvents(
      (
        this.options.eventStore?.listEventsByMethods(
          threadId,
          ACTIVE_TURN_FOLD_METHODS,
        ) ?? []
      ).map((stored) => stored.payload),
    );
  }

  /**
   * Every pull request the session has declared, durable. `null` past the
   * bound (never a truncated list): the caller refuses rather than repeat a
   * declaration it could not see.
   */
  private declaredPullRequestsOfSession(
    threadId: string,
  ): Extract<DeclaredOutputDescriptor, { kind: 'pull-request' }>[] | null {
    const store = this.options.eventStore;
    if (!store) return [];
    const bound = 500;
    const found: Extract<DeclaredOutputDescriptor, { kind: 'pull-request' }>[] =
      [];
    let seen = 0;
    let after: { sequence: number; declarationId: string } | undefined;
    let highWater: number | undefined;
    for (;;) {
      const page = store.listDeclaredOutputDescriptors({
        threadId,
        limit: 50,
        ...(after ? { after } : {}),
        ...(highWater === undefined ? {} : { highWater }),
      });
      highWater = page.highWater;
      for (const row of page.rows) {
        seen += 1;
        if (seen > bound) return null;
        const descriptor = row.descriptor as
          | Record<string, unknown>
          | undefined;
        const repository = descriptor?.repository as
          | Record<string, unknown>
          | undefined;
        if (
          descriptor?.kind === 'pull-request' &&
          typeof descriptor.provider === 'string' &&
          typeof descriptor.host === 'string' &&
          typeof descriptor.ref === 'string' &&
          typeof descriptor.nativeId === 'string' &&
          typeof repository?.owner === 'string' &&
          typeof repository.name === 'string'
        )
          found.push({
            kind: 'pull-request',
            provider: descriptor.provider,
            host: descriptor.host,
            repository: { owner: repository.owner, name: repository.name },
            ref: descriptor.ref,
            nativeId: descriptor.nativeId,
          });
        after = { sequence: row.sequence, declarationId: row.declarationId };
      }
      if (!page.hasMore) return found;
    }
  }

  /**
   * #2377 slice C1: whether `threadId` runs unconfined (`host`): its start
   * stamp or a recorded `never`, exactly as its next turn reads it
   * (`ApprovalPosture.standingConfinement`).
   */
  sessionRunsHost(threadId: string): boolean {
    return (
      this.approvalPosture.standingConfinement(
        threadId,
        this.readStartConfinementStamp(threadId),
      ) === 'host'
    );
  }

  sessionMayUseFullAccess(threadId: string): boolean {
    const mode = this.approvalPosture.decision(threadId)?.approvalMode;
    if (mode === 'ask' || mode === 'auto') return false;
    // The scheduler cannot resolve a Default pick asynchronously at claim time.
    // Hold host-stamped chats until they have an explicit restricted mode.
    return (
      mode === 'never' ||
      this.approvalPosture.appliedOf(threadId)?.mode === 'never' ||
      this.sessionRunsHost(threadId)
    );
  }

  /**
   * #2898: whether `threadId`'s engine last ran a turn unconfined (`host`)
   * while `workspace` applies now: a NARROWING, such as a host stamp whose
   * device grantor lost `approval:full-access`. The turn's confinement is
   * that of the engine's last accepted turn (when `turnId` is given, only if
   * it is that turn), else the one the engine started under. A widening (a
   * recorded `never`, a grant given back) is not stale: the turn ran
   * stricter than what applies now.
   */
  /**
   * The running child a steer targets when no parent turn runs: only for an
   * adapter that declares its children outlive that turn
   * (`childSteerOutlivesParentTurn`), and only while the child-work
   * projection holds the child running with this steer token.
   */
  private outlivingSteerableChild(
    adapter: ProviderAdapterShape,
    target: { threadId: string; childId: string; turnId: string },
  ): ChildWorkItem | undefined {
    if (adapter.childSteerOutlivesParentTurn !== true) return undefined;
    const view = this.readChildWork(target.threadId, adapter.provider);
    if (view?.observability !== 'reported') return undefined;
    return view.running.find(
      (item) =>
        item.producer === 'engine-subagent' &&
        item.childId === target.childId &&
        item.status === 'running' &&
        item.controls?.steer?.turnId === target.turnId,
    );
  }

  private ranUnconfinedNowConfined(threadId: string, turnId?: string): boolean {
    const accepted = this.acceptedTurnConfinement.get(threadId);
    const ran =
      accepted && (turnId === undefined || accepted.turnId === turnId)
        ? accepted.confinement
        : this.approvalPosture.standingConfinement(
            threadId,
            this.readStartConfinementStampAsWritten(threadId),
          );
    return (
      ran === 'host' &&
      this.approvalPosture.standingConfinement(
        threadId,
        this.readStartConfinementStamp(threadId),
      ) === 'workspace'
    );
  }

  /**
   * Whether `context`'s sender would give new instructions to a turn that
   * runs with full access they may not use.
   */
  private joinsFullAccessWithout(
    threadId: string,
    turnId: string | undefined,
    context: Parameters<OrchestrationService['fullAccessRefusal']>[1],
  ): boolean {
    const accepted = this.acceptedTurnConfinement.get(threadId);
    const runsWithFullAccess =
      accepted && (turnId === undefined || accepted.turnId === turnId)
        ? accepted.fullAccess
        : this.sessionRunsHost(threadId);
    return (
      runsWithFullAccess &&
      this.fullAccessRefusal(
        threadId,
        context,
        classifyTurnDispatchOrigin(undefined, context?.clientOrigin),
      ) !== undefined
    );
  }

  /**
   * A person's personal per-engine default for a NEW chat, sent by their
   * composer as a hint rather than a pick. It is recorded as the
   * conversation's decision (as a carried pick is, so later sessions keep it)
   * only when nothing above it decides: no decision recorded yet, no Agent
   * default, no Project layer. Full access is gated exactly as a carried
   * pick is: without the caller's grant, a `never` that would apply is
   * refused (`refused-full-access`), and one that would not apply is moot.
   */
  async recordPersonalApprovalDefault(input: {
    threadId: string;
    provider: EngineId;
    connectionId?: string;
    approvalMode: ApprovalMode;
    agentSlug?: string;
    projectSlug?: string;
    userId?: string;
    personChat: boolean;
    mayGrantFullAccess: boolean;
    clientOrigin?: ClientOrigin;
    principal?: PrincipalRef;
  }): Promise<
    | { outcome: 'not-applied' }
    | { outcome: 'refused-full-access' }
    | { outcome: 'recorded'; result: SetApprovalModeResult }
  > {
    // #4518: a saved personal default is a default, so one above the managed
    // ceiling starts the chat at the ceiling rather than refusing it. It is
    // recorded marked `personal-default`, never as a pick: `ApprovalPosture`
    // lowers such a decision to the ceiling in force at each start and turn,
    // so a later, tighter policy lowers this chat instead of refusing it for
    // a choice nobody made. What is recorded is the default as it applies
    // now: a `never` needs a full-access grant, which nobody holds under the
    // ceiling, so it is recorded at the ceiling and stays there if the policy
    // is later removed.
    input = {
      ...input,
      approvalMode: clampToManagedCeiling(input.approvalMode),
    };
    if (
      input.approvalMode === 'connection-default' ||
      !this.approvalKnobForThread(
        input.threadId,
        input.provider,
        input.connectionId,
      ) ||
      this.approvalPosture.decision(input.threadId) ||
      (await this.approvalPosture.decidesAbovePersonalDefault({
        ...(input.agentSlug ? { agentSlug: input.agentSlug } : {}),
        ...(input.projectSlug
          ? {
              project: {
                projectSlug: input.projectSlug,
                ...(input.userId ? { userId: input.userId } : {}),
                lastUsedApplies: input.personChat,
              },
            }
          : {}),
        mayGrantFullAccess: input.mayGrantFullAccess,
      }))
    )
      return { outcome: 'not-applied' };
    if (input.approvalMode === 'never' && !input.mayGrantFullAccess)
      return { outcome: 'refused-full-access' };
    return {
      outcome: 'recorded',
      result: this.recordApprovalModeDecision({
        threadId: input.threadId,
        provider: input.provider,
        approvalMode: input.approvalMode,
        basedOnSequence: null,
        source: 'personal-default',
        ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
        ...(input.principal ? { principal: input.principal } : {}),
      }),
    };
  }

  /**
   * #2377 slice C1: whether recording `pick` on `threadId` would run any
   * engine of its conversation at full access
   * (`ApprovalPosture.pickReachesFullAccess`), reading each session's start
   * stamp and Agent the way a turn does (`agentSlug` stands in for a thread
   * with no session yet).
   */
  async approvalPickReachesFullAccess(input: {
    threadId: string;
    pick: ApprovalMode;
    agentSlug?: string;
  }): Promise<boolean> {
    return this.approvalPosture.pickReachesFullAccess({
      ...input,
      startOf: (threadId) => {
        const agentSlug =
          this.readLatestSessionStartMetadata(threadId)?.agentSlug;
        return {
          stamp: this.readStartConfinementStamp(threadId),
          ...(typeof agentSlug === 'string' ? { agentSlug } : {}),
        };
      },
    });
  }

  /**
   * #2436: a (re)spawn's start input in the conversation's posture, for the
   * paths that start an engine without `prepareStart`: a dormant session's
   * respawn and a credential-profile restart.
   */
  private async withApprovalPostureForStart(
    provider: EngineId,
    input: ProviderSessionStartInput,
  ): Promise<ProviderSessionStartInput> {
    // #2493: a respawn is not a new grant. It keeps the confinement its
    // original start was stamped with (or a recorded `never`), read from the
    // stored start event before this respawn writes a new one; the approval
    // mode it replays never decides it.
    const stamp = this.readStartConfinementStamp(input.threadId);
    const confinement = this.approvalPosture.standingConfinement(
      input.threadId,
      stamp,
    );
    // A delegated Session's respawn starts from the level it inherited at
    // its own start, not from the delegating chat's level now.
    const inheritedApproval = this.readDelegationApprovalDefaultStamp(
      input.threadId,
    );
    const modelOptions = await this.approvalPosture.resolve({
      threadId: input.threadId,
      provider,
      phase: 'start',
      ...(inheritedApproval ? { inherited: inheritedApproval } : {}),
      acpControl: this.acpApprovalControlOfThread(
        input.threadId,
        provider,
        typeof input.metadata?.connectionId === 'string'
          ? input.metadata.connectionId
          : undefined,
      ),
      ...(typeof input.metadata?.agentSlug === 'string'
        ? { agentSlug: input.metadata.agentSlug }
        : {}),
      modelOptions: input.modelOptions,
      confinement,
    });
    const {
      modelOptions: _previous,
      confinement: _previousConfinement,
      confinementPlan: _previousConfinementPlan,
      ...withoutOptions
    } = input;
    // Carry the stamp forward (the stored-metadata read strips reserved
    // keys), so the respawn's own start event still answers for the next
    // one. A missing stamp is written as the `workspace` it already meant.
    const grantor =
      stamp === 'host'
        ? this.readStartConfinementGrantor(input.threadId)
        : undefined;
    const restamped: ProviderSessionStartInput = {
      ...withoutOptions,
      confinement,
      metadata: {
        ...withoutOptions.metadata,
        [STATION_CONFINEMENT_METADATA_KEY]:
          stamp === 'host' && !this.activeDelegationGrants.has(input.threadId)
            ? 'host'
            : 'workspace',
        // #1796: the grantor rides forward with the stamp it explains.
        ...(grantor
          ? { [STATION_CONFINEMENT_GRANTOR_METADATA_KEY]: grantor }
          : {}),
        ...(inheritedApproval
          ? { [DELEGATION_APPROVAL_DEFAULT_METADATA_KEY]: inheritedApproval }
          : {}),
      },
    };
    // #2494: re-resolved for the new process, whose engine re-derives the
    // posture; the previous start's record is never copied forward (the
    // stored-metadata read strips it as a reserved key).
    // A respawn carries no server workspace binding, so it resolves as
    // `shared`: a provider that needs a proven worktree is refused, never
    // granted one on the persisted metadata's say-so.
    return this.withConfinement(
      provider,
      modelOptions ? { ...restamped, modelOptions } : restamped,
      confinement,
      'shared',
    );
  }

  /**
   * #2494: `input` with its resolved confinement: a plan for the adapter
   * when a mechanism is engaged (the adapter observes the started process
   * and records the posture), else the `no-mechanism` record stamped now.
   * Called after the reserved-key strip, with the input's final model
   * options. Throws `ConfinementRefusedError` when a required level has no
   * usable mechanism. #4769: a start that requires confinement reads the
   * confined network policy first; every other start never reads it.
   */
  private async withConfinement<
    T extends Omit<ProviderSessionStartInput, 'resumeCursor'>,
  >(
    engine: EngineId,
    input: T,
    confinement: StationConfinement,
    isolationMode: WorkspaceIsolationMode,
  ): Promise<T> {
    const appliedMode = this.approvalKnobForThread(
      input.threadId,
      engine,
      typeof input.metadata?.connectionId === 'string'
        ? input.metadata.connectionId
        : undefined,
    )
      ? readApprovalMode(input.modelOptions)
      : undefined;
    const network =
      requiredConfinementLevel(confinement, appliedMode) === 'host'
        ? undefined
        : await this.options.confinedNetworkPolicy?.();
    const resolution = resolveConfinement({
      confinement,
      engine,
      appliedMode,
      isolationMode,
      providers:
        this.options.confinementProviders ?? DEFAULT_CONFINEMENT_PROVIDERS,
      network: () => network,
    });
    if (resolution.plan) return { ...input, confinementPlan: resolution.plan };
    return {
      ...input,
      metadata: {
        ...input.metadata,
        [STATION_CONFINEMENT_RECORD_METADATA_KEY]:
          noMechanismConfinementRecord(resolution),
      },
    };
  }

  /**
   * The approval level a delegated Session starts at (owner decision,
   * 2026-11-28): the level of the chat that delegated it, above the target
   * Agent's own default (`ApprovalPosture.defaultPosture`).
   *
   * - A Session that already inherited one (its own earlier start, or its
   *   conversation's predecessor for a continuation child) keeps it, so a
   *   later change in the delegating chat never reaches it.
   * - Otherwise only a delegation context Station derived from the calling
   *   Session or attested itself names a parent, and only when the start
   *   carries exactly that context (the rule of the provenance stamp). A
   *   `direct-claim` context, or anything a request says, inherits nothing.
   * - The parent's level is `ApprovalPosture.effectiveLevel`.
   *
   * It is a default, never a decision or a grant: the start's confinement
   * is still the caller's own (`startConfinement`), so a full-access parent
   * gives a sandboxed full access, and the managed ceiling lowers it.
   */
  private async delegationApprovalDefault(
    threadId: string,
    delegation: unknown,
    provenance: SessionCommandInternalOptions['delegationProvenance'],
  ): Promise<ApprovalMode | undefined> {
    const predecessor =
      this.options.eventStore?.conversationForSession(
        threadId,
      )?.predecessorSessionId;
    const carried =
      this.readDelegationApprovalDefaultStamp(threadId) ??
      (predecessor
        ? this.readDelegationApprovalDefaultStamp(predecessor)
        : undefined);
    if (carried) return carried;
    if (
      !provenance ||
      (provenance.provenance !== 'caller-derived' &&
        provenance.provenance !== 'runtime-attested') ||
      !isDeepStrictEqual(delegation, provenance.context)
    )
      return undefined;
    const parentSessionId = provenance.context.parentSessionId;
    if (!parentSessionId || parentSessionId === threadId) return undefined;
    const parentStart = this.readLatestSessionStartMetadata(parentSessionId);
    if (!parentStart) return undefined;
    return this.approvalPosture.effectiveLevel({
      threadId: parentSessionId,
      fullAccessRefused:
        this.confinementOfRunningWork(parentSessionId).fullAccessRefused,
      ...(typeof parentStart.agentSlug === 'string'
        ? { agentSlug: parentStart.agentSlug }
        : {}),
    });
  }

  /**
   * The inherited level stamped on the thread's latest `session.started`
   * (`DELEGATION_APPROVAL_DEFAULT_METADATA_KEY`). Read from the stored event
   * directly because `readLatestSessionStartMetadata` strips reserved keys;
   * only `prepareStart` and a respawn write it, after the strip.
   */
  private readDelegationApprovalDefaultStamp(
    threadId: string,
  ): ApprovalMode | undefined {
    const value = (
      this.options.eventStore?.latestEventByMethod(threadId, 'session.started')
        ?.payload as { metadata?: Record<string, unknown> } | undefined
    )?.metadata?.[DELEGATION_APPROVAL_DEFAULT_METADATA_KEY];
    return isApprovalMode(value) && value !== 'connection-default'
      ? value
      : undefined;
  }

  /**
   * #2493: the raw `STATION_CONFINEMENT_METADATA_KEY` of the thread's latest
   * `session.started`. Read from the stored event directly because
   * `readLatestSessionStartMetadata` strips reserved keys. Only
   * `prepareStart` and a respawn (`withApprovalPostureForStart`) write it,
   * each after the reserved-key strip.
   */
  /** #1796: the grantor beside the thread's latest start stamp, if any. */
  private readStartConfinementGrantor(
    threadId: string,
  ): ClientOriginActor | undefined {
    const metadata = (
      this.options.eventStore?.latestEventByMethod(threadId, 'session.started')
        ?.payload as { metadata?: Record<string, unknown> } | undefined
    )?.metadata;
    return confinementGrantor({
      actor: metadata?.[STATION_CONFINEMENT_GRANTOR_METADATA_KEY],
    });
  }

  /**
   * #1796: the start stamp as it applies now. A `host` stamp granted by a
   * device that no longer holds `approval:full-access` applies as
   * `workspace`: the grant it recorded has been taken back. The operator's
   * stamps, and stamps with no recorded grantor, apply as written.
   */
  setAutopilotGrantResolver(
    resolver:
      | ((target: {
          ownerPrincipalId?: string;
          conversationId?: string;
          ancestorConversationIds?: readonly string[];
        }) => readonly AutopilotGrant[])
      | undefined,
  ): void {
    this.autopilotGrantResolver = resolver;
  }

  private readAttestedDelegationOfThread(
    threadId: string,
  ): Record<string, unknown> | undefined {
    const store = this.options.eventStore;
    if (!store) return undefined;
    for (const event of [
      store.firstEventByMethod(threadId, 'session.started'),
      store.latestEventByMethod(threadId, 'session.started'),
    ]) {
      const metadata = (
        event?.payload as { metadata?: Record<string, unknown> } | undefined
      )?.metadata;
      const provenance = metadata?.[DELEGATION_PROVENANCE_METADATA_KEY];
      if (
        (provenance === 'caller-derived' ||
          provenance === 'runtime-attested') &&
        metadata?.delegation &&
        typeof metadata.delegation === 'object'
      ) {
        return metadata.delegation as Record<string, unknown>;
      }
    }
    return undefined;
  }

  private autopilotLineageOf(
    threadId: string,
    attestedDelegation?: {
      readonly rootConversationId?: string;
      readonly parentConversationId?: string;
      readonly parentSessionId?: string;
    },
    startConversationId?: string,
    maxSteps = 16,
  ): {
    conversationId: string;
    ancestorConversationIds: string[];
    attestedAncestorSessionIds: string[];
    /** False when `maxSteps` ended the walk early. */
    complete: boolean;
  } {
    const conversationId =
      this.options.eventStore?.conversationForSession(threadId)
        ?.conversationId ??
      startConversationId ??
      threadId;
    const ancestorConversationIds = new Set<string>();
    const attestedAncestorSessionIds = new Set<string>();
    const visited = new Set<string>([threadId]);
    const queue: Array<{
      id?: string;
      attestedDelegation?: {
        readonly rootConversationId?: string;
        readonly parentConversationId?: string;
        readonly parentSessionId?: string;
      };
    }> = [{ id: threadId, attestedDelegation }];
    let steps = 0;
    while (queue.length > 0 && steps < maxSteps) {
      steps += 1;
      const current = queue.shift()!;
      const attestedRecords: Array<{
        readonly rootConversationId?: string;
        readonly parentConversationId?: string;
        readonly parentSessionId?: string;
      }> = [];
      if (current.attestedDelegation) {
        attestedRecords.push(current.attestedDelegation);
      }
      if (current.id) {
        const stored = this.readAttestedDelegationOfThread(current.id);
        if (stored) attestedRecords.push(stored);
        const lineage = this.options.eventStore?.conversationForSession(
          current.id,
        );
        if (
          lineage?.conversationId &&
          lineage.conversationId !== conversationId
        ) {
          ancestorConversationIds.add(lineage.conversationId);
        }
        if (
          lineage?.predecessorSessionId &&
          !visited.has(lineage.predecessorSessionId)
        ) {
          visited.add(lineage.predecessorSessionId);
          queue.push({ id: lineage.predecessorSessionId });
        }
      }
      for (const d of attestedRecords) {
        if (typeof d.rootConversationId === 'string' && d.rootConversationId) {
          ancestorConversationIds.add(d.rootConversationId);
        }
        if (
          typeof d.parentConversationId === 'string' &&
          d.parentConversationId
        ) {
          ancestorConversationIds.add(d.parentConversationId);
        }
        if (typeof d.parentSessionId === 'string' && d.parentSessionId) {
          attestedAncestorSessionIds.add(d.parentSessionId);
          const parentConv = this.options.eventStore?.conversationForSession(
            d.parentSessionId,
          )?.conversationId;
          if (parentConv) ancestorConversationIds.add(parentConv);
          if (!visited.has(d.parentSessionId)) {
            visited.add(d.parentSessionId);
            queue.push({ id: d.parentSessionId });
          }
        }
      }
    }
    attestedAncestorSessionIds.delete(threadId);
    return {
      conversationId,
      ancestorConversationIds: [...ancestorConversationIds],
      attestedAncestorSessionIds: [...attestedAncestorSessionIds],
      complete: queue.length === 0,
    };
  }

  private hasNonInteractiveAttestedAncestor(
    attestedAncestorSessionIds: readonly string[],
  ): boolean {
    const store = this.options.eventStore;
    if (!store) return false;
    for (const ancestorId of attestedAncestorSessionIds) {
      const facts = readSessionDispatchFacts(store, ancestorId);
      const origin = facts.priorOrigin();
      if (
        facts.taskBound ||
        origin === 'automation' ||
        origin === 'task-dispatch'
      ) {
        return true;
      }
    }
    return false;
  }

  private isAutopilotDispatchEligible(
    threadId: string,
    attestedAncestorSessionIds: readonly string[],
    options?: {
      attestedDelegation?: {
        readonly rootConversationId?: string;
        readonly parentConversationId?: string;
        readonly parentSessionId?: string;
      };
      dispatchOrigin?: TurnDispatchOrigin;
      allowPreFirstTurnDisplay?: boolean;
    },
  ): boolean {
    const store = this.options.eventStore;
    const facts = store ? readSessionDispatchFacts(store, threadId) : undefined;
    const isAttestedDelegation = Boolean(
      options?.attestedDelegation ||
        facts?.delegatedChild ||
        attestedAncestorSessionIds.length > 0,
    );
    const blockedByAncestor = this.hasNonInteractiveAttestedAncestor(
      attestedAncestorSessionIds,
    );

    if (options?.dispatchOrigin !== undefined) {
      if (options.dispatchOrigin === 'interactive') {
        return !blockedByAncestor;
      }
      if (options.dispatchOrigin === 'delegation') {
        return isAttestedDelegation && !blockedByAncestor;
      }
      return false;
    }

    if (!facts) return false;
    // The running turn's sender may not use full access, so nothing is
    // approved for it unasked. The banner still names the grant.
    if (
      options?.allowPreFirstTurnDisplay !== true &&
      this.fullAccessRefusedTurns.get(threadId) === true
    )
      return false;
    const prior = facts.priorOrigin();
    if (prior === 'automation' || prior === 'task-dispatch') {
      return false;
    }
    if (prior === 'interactive') {
      return !blockedByAncestor;
    }
    if (prior === 'delegation' || isAttestedDelegation) {
      return isAttestedDelegation && !blockedByAncestor;
    }
    // `unknown` is rejected for execution/tool checks (fail closed); only the
    // read-only banner posture query may display an armed grant before the
    // first turn is sent on a non-Task-bound session.
    return options?.allowPreFirstTurnDisplay === true && !facts.taskBound;
  }

  autopilotGrantsFor(
    threadId: string,
    options?: {
      ownerPrincipalId?: string;
      attestedDelegation?: {
        readonly rootConversationId?: string;
        readonly parentConversationId?: string;
        readonly parentSessionId?: string;
      };
      dispatchOrigin?: TurnDispatchOrigin;
      startConversationId?: string;
      allowPreFirstTurnDisplay?: boolean;
    },
  ): readonly AutopilotGrant[] {
    if (!this.autopilotGrantResolver || !threadId) return [];
    if (managedCeilingRefuses('never')) return [];
    const ownerPrincipalId =
      options?.ownerPrincipalId ?? this.sessionRecordedOwnerId(threadId);
    if (!ownerPrincipalId) return [];
    const {
      conversationId,
      ancestorConversationIds,
      attestedAncestorSessionIds,
    } = this.autopilotLineageOf(
      threadId,
      options?.attestedDelegation,
      options?.startConversationId,
    );
    if (
      !this.isAutopilotDispatchEligible(
        threadId,
        attestedAncestorSessionIds,
        options,
      )
    ) {
      return [];
    }
    return this.autopilotGrantResolver({
      ownerPrincipalId,
      conversationId,
      ancestorConversationIds,
    });
  }

  autopilotGrantFor(
    threadId: string,
    options?: {
      ownerPrincipalId?: string;
      attestedDelegation?: {
        readonly rootConversationId?: string;
        readonly parentConversationId?: string;
        readonly parentSessionId?: string;
      };
      dispatchOrigin?: TurnDispatchOrigin;
      allowPreFirstTurnDisplay?: boolean;
    },
  ): AutopilotGrant | undefined {
    return this.autopilotGrantsFor(threadId, options)[0];
  }

  isAutopilotActiveFor(
    threadId: string,
    options?: {
      ownerPrincipalId?: string;
      attestedDelegation?: {
        readonly rootConversationId?: string;
        readonly parentConversationId?: string;
        readonly parentSessionId?: string;
      };
      dispatchOrigin?: TurnDispatchOrigin;
      startConversationId?: string;
    },
  ): boolean {
    return this.autopilotGrantsFor(threadId, options).length > 0;
  }

  autopilotPosture(threadId: string): AutopilotPosture {
    return autopilotPostureForGrant(
      this.autopilotGrantFor(threadId, { allowPreFirstTurnDisplay: true }),
    );
  }

  delegationGrantPosture(threadId: string) {
    const launch = this.activeDelegationGrants.get(threadId);
    if (!launch || !this.delegationParentActive(threadId)) return null;
    const { grant } = launch;
    return {
      grantId: grant.id,
      scope: grant.scope.kind,
      access: launch.current() ? grant.access : 'expired',
      ownWorktree: grant.ownWorktree,
      network: 'open' as const,
      highRiskGitWrites: launch.highRiskGitWrites === true,
      expiresAt:
        grant.expiry.kind === 'duration'
          ? grant.createdAt + grant.expiry.seconds * 1000
          : null,
    };
  }

  delegationGrantChildren(id: string): string[] {
    return [...this.activeDelegationGrants].flatMap(([threadId, launch]) =>
      launch.grant.id === id && this.delegationParentActive(threadId)
        ? [threadId]
        : [],
    );
  }

  delegationParentActive(threadId: string): boolean {
    const status = this.sessionReadModel.get(threadId)?.status;
    return (
      this.sessionAdapters.has(threadId) &&
      status !== 'closed' &&
      status !== 'dead' &&
      this.sessionAdapters.get(threadId)?.engineEnded?.(threadId) !== true
    );
  }

  delegationParentHasFullAccess(threadId: string): boolean {
    const actor = this.readStartConfinementGrantor(threadId);
    const decision = this.approvalPosture.decision(threadId);
    return (
      !managedCeilingRefuses('never') &&
      this.delegationParentActive(threadId) &&
      !this.activeDelegationGrants.has(threadId) &&
      this.readStartConfinementStampAsWritten(threadId) === 'host' &&
      this.approvalPosture.appliedOf(threadId)?.mode === 'never' &&
      !this.runsWithoutFullAccess(threadId) &&
      (!decision || decision.approvalMode === 'never') &&
      (actor?.kind === 'operator' ||
        (actor?.kind === 'device' &&
          this.options.isFullAccessGrantorCurrent?.(actor.deviceId) === true))
    );
  }

  private readStartConfinementStamp(threadId: string): unknown {
    const delegated = this.activeDelegationGrants.get(threadId);
    if (delegated?.grant.access === 'full-access')
      return delegated.current() ? 'host' : 'workspace';
    const stamp = this.readStartConfinementStampAsWritten(threadId);
    if (stamp !== 'host' || !this.options.isFullAccessGrantorCurrent)
      return stamp;
    const grantor = this.readStartConfinementGrantor(threadId);
    return grantor?.kind === 'device' &&
      !this.options.isFullAccessGrantorCurrent(grantor.deviceId)
      ? 'workspace'
      : stamp;
  }

  private readStartConfinementStampAsWritten(threadId: string): unknown {
    const metadata = (
      this.options.eventStore?.latestEventByMethod(threadId, 'session.started')
        ?.payload as { metadata?: Record<string, unknown> } | undefined
    )?.metadata;
    return metadata?.[STATION_CONFINEMENT_METADATA_KEY];
  }

  /**
   * #2436 HIGH-2: the `modelOptions` a credential-profile recovery replay
   * sends. The replay reuses the SOURCE turn's posture, which is a turn the
   * user may have tightened since; the conversation's recorded posture
   * replaces it exactly as it does on an ordinary turn.
   */
  private async replayModelOptionsWithPosture(
    threadId: string,
    provider: EngineId,
    modelOptions: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown> | undefined> {
    const agentSlug = this.readLatestSessionStartMetadata(threadId)?.agentSlug;
    return this.approvalPosture.resolve({
      threadId,
      provider,
      phase: 'turn',
      acpControl: this.acpApprovalControlOfThread(threadId, provider),
      ...(typeof agentSlug === 'string' ? { agentSlug } : {}),
      modelOptions,
      // #2493: the replay's carried mode is the source turn's; confinement
      // comes from the session's stamp, never from it.
      ...this.confinementOfRunningWork(threadId),
    });
  }

  private commandProvider(command: OrchestrationCommand): EngineId | null {
    if (command.type === 'adoptSession') {
      return (
        this.sessionReadModel.get(command.sourceThreadId)?.provider ??
        this.options.eventStore
          ?.readSessions()
          .find((session) => session.threadId === command.sourceThreadId)
          ?.provider ??
        null
      );
    }
    if (command.type === 'startSession') {
      return command.input.provider;
    }
    if (command.type === 'sendTurn') {
      return this.threadProviders.get(command.input.threadId) ?? null;
    }
    return this.threadProviders.get(command.threadId) ?? null;
  }

  /**
   * The only model-capability gate before adapter invocation (body lives in
   * ModelLaunchPlanning — epic archive#4024, archive#4179). Kept as a forwarder
   * deliberately: a test reach-in casts and binds this exact 4-arg name,
   * and the recovery prepareModelLaunch closure routes through it — that
   * in-file caller is what keeps biome's unsafe pass from deleting a
   * method the test suite reaches only by cast. Do not "finish the job" by
   * rewiring the recovery closure direct.
   */
  private withAcceptedModelLaunchPlan(
    adapter: ProviderAdapterShape,
    input: ProviderSessionStartInput,
    lifecycle: 'start' | 'resume',
    retainedModelId?: string,
  ): ProviderSessionStartInput {
    return this.modelLaunch.withAcceptedModelLaunchPlan(
      adapter,
      input,
      lifecycle,
      retainedModelId,
      this.modelLaunchFor(adapter, input.threadId),
    );
  }

  /**
   * #5869: what `adapter` declares for model launch, for this Session. An
   * adapter that answers from a saved model provider resolves a Session's
   * model against that provider, so the launch plan names it as the model
   * connection. Every other adapter, and every Session bound to no saved
   * provider, gets exactly what the adapter declares.
   */
  private modelLaunchFor(
    adapter: ProviderAdapterShape,
    threadId: string,
  ): ProviderAdapterShape['metadata']['modelLaunch'] {
    const declared = adapter.metadata.modelLaunch;
    if (!declared || !adapter.metadata.steppedAutomation?.modelProviderTypes)
      return declared;
    let modelConnectionId: string | undefined;
    try {
      modelConnectionId = this.steppedModelConnectionId?.(threadId);
    } catch {
      modelConnectionId = undefined;
    }
    return modelConnectionId ? { ...declared, modelConnectionId } : declared;
  }

  private warnBestEffort(
    message: string,
    attributes: Record<string, unknown>,
  ): void {
    try {
      this.options.logger.warn(message, attributes);
    } catch {
      // Diagnostics are observers and cannot overturn authoritative state.
    }
  }

  private commandThreadId(command: OrchestrationCommand): string {
    if (command.type === 'startSession' || command.type === 'sendTurn') {
      return command.input.threadId;
    }
    if (command.type === 'adoptSession') return command.sourceThreadId;
    return command.threadId;
  }

  private clearAbandonedAdoptionMemory(reservation: AdoptionReservation): void {
    this.forgetThreadState(reservation.targetThreadId, { ownerCache: true });
    try {
      this.options.eventStore?.deleteThread(reservation.targetThreadId);
    } catch (error) {
      this.logAdoptionCleanupFailure('session state', reservation, error);
    }
  }

  private logAdoptionCleanupFailure(
    resource: string,
    reservation: AdoptionReservation,
    error: unknown,
  ): void {
    this.options.logger.warn(`Failed to discard abandoned ${resource}`, {
      provider: reservation.provider,
      threadId: reservation.targetThreadId,
      error: errorMessage(error),
    });
  }

  /**
   * `refusalPhase` is recorded only for a `rejected` receipt: 'authorization'
   * when the caller may not act on the session at all, 'execution' when an
   * authorized command was refused after that gate. Only the latter is
   * evidence about the session (#2310 review F3 — a caller who cannot read a
   * session must not be able to flip its owner's Draft to Failed).
   */
  private persistReceipt(
    receipt: OrchestrationCommandReceipt,
    refusalPhase?: CommandRefusalPhase,
  ): void {
    this.options.eventStore?.appendCommandReceipt(
      receipt,
      refusalPhase ? { refusalPhase } : {},
    );
  }

  private trackSession(
    session: ProviderSession,
    adapter?: ProviderAdapterShape,
  ): void {
    if (this.quarantinedThreads.has(session.threadId)) return;
    if (this.ephemeralSessionThreads.has(session.threadId)) {
      session.ephemeral = true;
    }
    if (adapter) this.sessionAdapters.set(session.threadId, adapter);
    // Adapter list/refresh projections do not own Station's persisted command
    // context and commonly omit it. Omission is therefore not an authoritative
    // deletion: retain the private binding established by dispatch/recovery.
    // Explicit lifecycle/quarantine cleanup paths above remain responsible for
    // deleting a retired thread's binding.
    if (session.tenantExecutionContext) {
      this.sessionAuthz.bindTenantContext(
        session.threadId,
        session.tenantExecutionContext,
      );
    }
    trackOrchestrationSession({
      threadProviders: this.threadProviders,
      sessionReadModel: this.sessionReadModel,
      session,
    });
    if (
      adapter &&
      this.options.eventStore?.pendingCascadeStops({
        childId: session.threadId,
        limit: 1,
      }).length
    )
      this.observeCascadeStops(session.threadId);
  }

  private hasLiveEphemeralMarker(threadId: string): boolean {
    return (
      this.ephemeralSessionThreads.has(threadId) ||
      this.sessionReadModel.get(threadId)?.ephemeral === true
    );
  }

  /**
   * A webhook turn's receipt and canonical events remain durable, but the
   * session is deliberately excluded from ordinary user-facing inventories.
   * Read the event-store marker as well as the live Set so restart cannot
   * turn an ephemeral webhook session back into a listed conversation.
   *
   * Public for the notification writers (#2589): an ephemeral session is not
   * in `listSessionReadModel`, so it is never on the agent-activity card, and
   * its notifications must not be marked as the card's to announce.
   */
  isEphemeralSession(threadId: string): boolean {
    if (this.hasLiveEphemeralMarker(threadId)) return true;
    if (this.options.eventStore?.readSessionByThread(threadId)?.ephemeral)
      return true;
    return (
      this.readLatestSessionStartMetadata(threadId)?.[
        SESSION_VISIBILITY_METADATA_KEY
      ] === 'ephemeral'
    );
  }

  /**
   * Turn-provenance moved to `turn-provenance-sidecar.ts` (epic archive#4024, the
   * one leaf sub-cut inside a C2 that is otherwise closed by inspection).
   * This forwarder stays because `routes/orchestration/orchestration.ts`
   * calls it on the service and the suite drives it the same way — a public
   * surface, not dead code.
   */
  replayTurnProvenanceSidecar(event: CanonicalRuntimeEvent): {
    provenance?: ReturnType<
      TurnProvenanceSidecar['replaySidecarFor']
    >['provenance'];
  } {
    return this.turnProvenance.replaySidecarFor(event);
  }

  /** Owned execution activity for session summaries. */
  private readonly readOwnedWork = (threadId: string) =>
    this.options.eventStore?.ownedSessionActivities([threadId]).get(threadId);

  /** A start command is preparing this thread before its turn can run. */
  isSessionStartUnderway(threadId: string): boolean {
    return this.startsUnderway.has(threadId);
  }

  /** Follow only the current plain reservation back to its readable predecessor. */
  async readPreparingContinuationPredecessor(
    conversationId: string,
    sessionId: string,
    authority: SessionReadScope,
  ): Promise<OrchestrationSessionDetail | null> {
    const unmaterialized = () =>
      !this.sessionReadModel.has(sessionId) &&
      !this.options.eventStore?.readSessionByThread(sessionId);
    if (!this.startsUnderway.has(sessionId) || !unmaterialized()) return null;
    const predecessor =
      this.conversationLineage.plainReservationPredecessor(conversationId);
    if (
      !predecessor ||
      this.currentConversationSessionId(conversationId) !== sessionId
    )
      return null;
    const detail = await this.readSession(predecessor, authority, {
      eventMethods: ['session.started', 'session.configured'],
    });
    return this.startsUnderway.has(sessionId) &&
      unmaterialized() &&
      this.currentConversationSessionId(conversationId) === sessionId &&
      this.conversationLineage.plainReservationPredecessor(conversationId) ===
        predecessor
      ? detail
      : null;
  }

  private readonly delegatedWorkspaceStarts = createKeyedSerialQueue();

  serializeDelegatedWorkspaceStart<T>(
    cwd: string,
    start: () => Promise<T>,
  ): Promise<T> {
    return this.delegatedWorkspaceStarts.run(
      this.workspaceFolderKey(cwd),
      start,
    );
  }

  private workspaceFolderKey(cwd: string): string {
    try {
      return realpathSync(cwd);
    } catch {
      return resolve(cwd);
    }
  }

  async projectParallelWriterPolicy(
    slug: string,
  ): Promise<ParallelWriterPolicy> {
    const policy = await this.options.readProjectParallelWriterPolicy?.(slug);
    return policy === 'refuse' || policy === 'share-with-warning'
      ? policy
      : 'isolate';
  }

  findActiveWorkspaceWriters(
    cwd: string,
    excluded: ReadonlySet<string>,
  ): string[] {
    const folder = this.workspaceFolderKey(cwd);
    // A start that never ran may still wait to give up its row. Reading does
    // not retry that, and it must not keep the folder busy.
    this.retryPendingStartsAtOnce();
    return this.activeWorkspaceWriters(excluded)
      .filter(
        ({ cwd: candidate }) => this.workspaceFolderKey(candidate) === folder,
      )
      .map(({ sessionId }) => sessionId);
  }

  private activeWorkspaceWriters(excluded: ReadonlySet<string>) {
    const store = this.options.eventStore;
    const activeTurns = new Set(this.listActiveTurnThreadIds());
    const candidates = new Set([
      ...activeTurns,
      ...this.sessionAdapters.keys(),
    ]);
    return [...candidates].flatMap((id) => {
      if (excluded.has(id)) return [];
      const adapter = this.sessionAdapters.get(id);
      if (!activeTurns.has(id) && !adapter?.hasOpenEngineWork?.(id)) {
        const children = this.childWork.read(id, adapter?.provider);
        if (
          children?.observability !== 'reported' ||
          children.running.length === 0
        )
          return [];
      }
      const live = this.sessionReadModel.get(id);
      const session = live?.cwd ? live : store?.readSessionByThread(id);
      if (
        !session?.cwd ||
        session.controlMode === 'read-only-attached' ||
        adapter?.isSessionWorkspaceReadOnly?.(id)
      )
        return [];
      return [{ sessionId: id, cwd: session.cwd }];
    });
  }

  async readWorkspaceFileCollisionWarnings(
    threadId: string,
    authority: SessionReadScope,
  ) {
    const current = this.readSessionWorkspaceBinding(threadId, authority);
    if (!current) return null;
    if (!current.projectSlug) return [];
    const writers = this.activeWorkspaceWriters(new Set());
    if (!writers.some(({ sessionId }) => sessionId === threadId)) return [];
    const visible = writers.flatMap((writer) => {
      const workspace = this.readSessionWorkspaceBinding(
        writer.sessionId,
        authority,
      );
      if (workspace?.projectSlug !== current.projectSlug) return [];
      const metadata = this.firstStartedMetadataOfThread(writer.sessionId);
      const delegation = this.readAttestedDelegationOfThread(writer.sessionId);
      if (
        delegation?.environmentKind &&
        delegation.environmentKind !== 'current'
      )
        return [];
      return [
        {
          ...writer,
          baseCommit: recordedActivityWorktree(metadata)?.baseCommit,
        },
      ];
    });
    const subject = visible.find(({ sessionId }) => sessionId === threadId);
    if (!subject) return [];
    const collisions = await readWorkspaceFileCollisions(subject, visible);
    if (!this.canUserReadSession(threadId, authority)) return null;
    return collisions.filter(({ otherSessionId }) =>
      this.canUserReadSession(otherSessionId, authority),
    );
  }

  recordParallelWriterDecision(
    threadId: string,
    decision: ParallelWriterDecision,
  ): void {
    const session =
      this.sessionReadModel.get(threadId) ??
      this.options.eventStore?.readSessionByThread(threadId);
    if (!session) return;
    this.projectAndPublishEvent({
      eventId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      provider: session.provider,
      threadId,
      method: 'runtime.warning',
      severity: 'warning',
      code: PARALLEL_WRITER_WARNING_CODE,
      message: decision.reason,
      details: { ...decision },
    });
  }

  /**
   * Check and close admission in one synchronous step on this generation.
   * A provider start or dispatch may still be preparing before it has a turn
   * boundary. A zero count without a reservation means to check again.
   */
  reserveIdleRestart(): { turns: number } | { release: () => void } {
    const reservation = this.reserveRestart('idle');
    return 'release' in reservation
      ? { release: reservation.release }
      : reservation;
  }

  /** Freeze new admission before listing the turns a person may interrupt.
   * Preparation and unlisted engine work cannot be reviewed. */
  reserveRestartReview() {
    return this.reserveRestart('review');
  }

  private reserveRestart(
    mode: 'idle' | 'review',
  ): { turns: number } | { turns: number; release: () => void } {
    const active = new Set(this.listActiveTurnThreadIds());
    // A turn cut off by the last restart that waits for the owner's answer runs
    // nowhere, and is found again after this one.
    if (mode === 'idle')
      for (const id of active)
        if (
          !this.sessionExecutionCoordinator.hasTurnRunningHere(id) &&
          this.chatAccessState(id) === 'waits'
        )
          active.delete(id);
    const turns = active.size;
    if (
      (mode === 'idle' && turns > 0) ||
      this.idleRestart ||
      this.startingSessionThreads.size ||
      this.recoveryDispatches ||
      this.startsUnderway.size ||
      this.sendTurnsInDispatch.size ||
      this.materializingSessions.size ||
      [...this.sessionAdapters.keys()].some(
        (id) => !active.has(id) && this.hasBackgroundEngineWork(id),
      )
    )
      return { turns };
    const owner = Symbol();
    this.idleRestart = owner;
    return {
      turns,
      release: () => {
        if (this.idleRestart === owner) this.idleRestart = undefined;
      },
    };
  }

  /** Called while reading, so it never waits for the database. */
  private retryPendingStartsAtOnce(): void {
    const retry = () => this.sessionStartBoundaries.retryPendingTransitions();
    const store = this.options.eventStore;
    if (store) store.withImmediateWriteAttempt(retry);
    else retry();
  }

  /**
   * False only when this Session's engine cannot have received a message: no
   * start of one is open or unclear, and no turn was ever recorded.
   */
  mayHaveReachedEngine(threadId: string): boolean {
    this.retryPendingStartsAtOnce();
    return (
      this.hasActiveTurn(threadId) ||
      this.options.eventStore?.hasRecordedTurn(threadId) !== false
    );
  }

  /** Read-only quiescence seam for derived projections that must not race a turn. */
  hasActiveTurn(threadId: string): boolean {
    return this.sessionExecutionCoordinator.hasActiveTurn(threadId);
  }

  /**
   * Every session with an active turn, ephemeral ones (webhooks, execution
   * targets, delegations) included and no read authority applied: what a
   * server restart would stop (#3851 apply-when-idle). The same predicate as
   * `hasActiveTurn`, over every persisted, loaded or turn-tracked thread.
   */
  listActiveTurnThreadIds(): string[] {
    const threadIds = new Set<string>([
      ...(this.options.eventStore?.readSessions() ?? []).map(
        (session) => session.threadId,
      ),
      ...this.sessionReadModel.keys(),
      ...this.sessionExecutionCoordinator.threadIdsWithTurnState(),
    ]);
    return [...threadIds].filter((threadId) =>
      this.sessionExecutionCoordinator.hasActiveTurn(threadId),
    );
  }

  /**
   * How many Sessions are working on this computer now: a reply being written
   * or an engine's background task or child agent running. One that has
   * stopped for a person's answer is not working, unless more runs in the
   * background than it has questions open (a child agent can be the one that
   * asked). Work on another Station is that Station's.
   *
   * Read every few seconds, so it looks only at memory, never the store.
   */
  countWorkingSessions(): number {
    const threadIds = new Set([
      ...this.sessionExecutionCoordinator.threadIdsWithTurnState(),
      ...this.sessionAdapters.keys(),
    ]);
    let working = 0;
    for (const threadId of threadIds) {
      if (threadId.startsWith(PEER_DELEGATION_THREAD_PREFIX)) continue;
      const adapter = this.sessionAdapters.get(threadId);
      const children = this.childWork.read(threadId, adapter?.provider);
      const background = Math.max(
        children?.observability === 'reported' ? children.running.length : 0,
        adapter?.hasOpenEngineWork?.(threadId) ? 1 : 0,
      );
      const questions = this.openPersonRequests.count(threadId);
      if (
        background > questions ||
        (questions === 0 &&
          this.sessionExecutionCoordinator.hasTurnRunningHere(threadId))
      )
        working += 1;
    }
    return working;
  }

  /**
   * archive#3350: every event reaching the publish body below pays a
   * read-model projection, a SQLite append with four projections, an
   * execution-coordinator and recovery observation, a monitoring call and a
   * synchronous bus fan-out -- and each connected SSE client then pays its own
   * lookup and frame. Content deltas arrive per model token, so that chain ran
   * per token and blew the reconnect replay budgets besides.
   *
   * Deltas are therefore batched first. Anything that is not a coalescable
   * delta flushes the buffer for its thread BEFORE publishing, so a tool call,
   * an approval or a turn boundary can never overtake the text that preceded
   * it.
   */
  /** A journaled native frame needs a persistence receipt before acknowledgement. */
  publishDurableStationEvent(event: CanonicalRuntimeEvent): boolean {
    const store = this.options.eventStore;
    if (!store || event.provider !== 'station-agent') return false;
    if (store.hasEventId(event.eventId)) return true;
    const admitted = this.admitEventForPublication(event);
    if (!admitted || !this.deltaCoalescer.flushThread(event.threadId))
      return false;
    return (
      this.publishCanonicalEvent(admitted) && store.hasEventId(admitted.eventId)
    );
  }

  private projectAndPublishEvent(event: CanonicalRuntimeEvent): boolean {
    const admitted = this.admitEventForPublication(event);
    if (!admitted) return true;
    try {
      return this.offerOrPublishEvent(admitted);
    } finally {
      if (!this.observedRetryThreads.has(admitted.threadId))
        this.deltaCoalescer.resumeRetained(admitted.threadId);
    }
  }

  /**
   * The once-per-event half of {@link projectAndPublishEvent}: client-origin
   * attribution, which CONSUMES a send's accepted attribution, and the raw
   * delta observation the turn-stall watchdog must see exactly once. Returns
   * undefined for a turn start held for an in-flight send. The observed-event
   * loop retries only the other half (#3560), so neither step runs twice.
   */
  private admitEventForPublication(
    event: CanonicalRuntimeEvent,
  ): CanonicalRuntimeEvent | undefined {
    const originEvent = this.clientOriginTurns.apply(event);
    if (!originEvent) return undefined;
    event = originEvent;
    if (event.method === 'turn.started') {
      const metadata = { ...event.metadata };
      let projected =
        Object.hasOwn(metadata, TASK_BRIEF_COMPOSED_METADATA_KEY) ||
        Object.hasOwn(metadata, TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY) ||
        Object.hasOwn(
          metadata,
          PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY,
        ) ||
        Object.hasOwn(metadata, STATION_INSTRUCTIONS_TURN_METADATA_KEY);
      delete metadata[TASK_BRIEF_COMPOSED_METADATA_KEY];
      delete metadata[TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY];
      delete metadata[PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY];
      delete metadata[STATION_INSTRUCTIONS_TURN_METADATA_KEY];
      if (event.invocationId) {
        const stored = this.options.eventStore?.readPreparedTurnIntent(
          event.threadId,
          event.invocationId,
        );
        const input = stored?.capture.adapterInput.metadata;
        const digest = input?.[TASK_BRIEF_COMPOSED_METADATA_KEY];
        const refs = parseLearningContextContributions(
          input?.[TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY],
        );
        const replay = this.options.eventStore?.readPersistedTurnStartMetadata(
          event.threadId,
          event.eventId,
          event.invocationId,
        );
        const witnessed =
          stored &&
          (stored.state === 'invoking' ||
            stored.state === 'accepted' ||
            (replay?.[TASK_BRIEF_COMPOSED_METADATA_KEY] === digest &&
              JSON.stringify(
                replay?.[TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY],
              ) === JSON.stringify(refs)));
        if (
          witnessed &&
          typeof digest === 'string' &&
          /^[a-f0-9]{64}$/.test(digest)
        ) {
          metadata[TASK_BRIEF_COMPOSED_METADATA_KEY] = digest;
          if (refs) metadata[TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY] = refs;
          projected = true;
        }
        // #5062: the Project context receipt, from the same prepared
        // dispatch record only (never from what an adapter echoed), on the
        // same witness rule.
        const projectComposed = parseProjectSessionContextComposed(
          input?.[PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY],
        );
        const projectWitnessed =
          stored &&
          (stored.state === 'invoking' ||
            stored.state === 'accepted' ||
            JSON.stringify(
              replay?.[PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY],
            ) === JSON.stringify(projectComposed));
        const stationInstructions = parseTurnProvenanceStationInstructions(
          input?.[STATION_INSTRUCTIONS_TURN_METADATA_KEY],
        );
        if (
          stationInstructions &&
          stored &&
          (stored.state === 'invoking' ||
            stored.state === 'accepted' ||
            JSON.stringify(replay?.[STATION_INSTRUCTIONS_TURN_METADATA_KEY]) ===
              JSON.stringify(stationInstructions))
        ) {
          metadata[STATION_INSTRUCTIONS_TURN_METADATA_KEY] =
            stationInstructions;
          projected = true;
        }
        if (projectWitnessed && projectComposed) {
          metadata[PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY] =
            projectComposed;
          projected = true;
        }
      }
      if (projected) event = { ...event, metadata };
    }
    // Progress is a fact about the ENGINE producing output, not about what we
    // chose to publish. The turn-stall watchdog (archive#2959) observes here,
    // so it must see every raw delta as it arrives -- batching them for
    // persistence would otherwise make a healthy fast turn look stalled.
    // `publishCanonicalEvent` therefore skips re-observing a merged delta.
    // Gated on quarantine because this observation happens BEFORE the
    // quarantine gate in `publishCanonicalEvent`, which is where every other
    // event's observation happens. A provider stop is asynchronous, so deltas
    // keep arriving after `quarantinedThreads.add`; ungated, they re-arm the
    // stall watchdog and the execution coordinator for a session that has been
    // retired — the opposite of what quarantine is for.
    if (
      isCoalescableDelta(event) &&
      !this.quarantinedThreads.has(event.threadId)
    ) {
      this.sessionExecutionCoordinator.observe(event);
      this.turnProgress.observe(event);
    }
    return event;
  }

  /** The retryable half of {@link projectAndPublishEvent}. */
  private offerOrPublishEvent(event: CanonicalRuntimeEvent): boolean {
    // NOTE the changed meaning of `true` here: it says the coalescer TOOK the
    // event, not that it was published. A taken delta is published later —
    // through `publishCanonicalEvent`, which may itself decline it (a
    // quarantined thread) — so a `true` can now stand for an event that is
    // never published at all.
    //
    // That matters because the caller does more with `false` than decide
    // whether to publish again. In `consumeAdapterEvents`, a `false` from
    // `publishObservedEvent` (which returns this) `continue`s, and so also gates the
    // `session.exited` adapter cleanup, `applyPostHocToolPolicies`,
    // `spoolCommandEvidence` and the state-transition telemetry below it, so
    // taking a quarantined thread's delta stops short-circuiting those. That
    // is safe for a delta and only for a delta: both policy hooks return
    // immediately for any method that is not `tool.started`/`tool.completed`,
    // `session.exited` is not a delta, and the transition block needs
    // `previousState !== sessionState`, which a content delta never carries.
    // Anything wider than a coalescable delta must not start returning `true`
    // here without re-reading that loop.
    if (this.deltaCoalescer.offer(event)) return true;
    return this.publishCanonicalEvent(event);
  }

  /**
   * #2324: a turn the engine opened on its own passed through no send, so no
   * claim recorded its boundary row. The row is written inside the append of
   * the turn's `turn.started`, as a co-commit participant (#3561): it exists
   * exactly when that event does. A crash after the start then leaves the
   * same durable fact a crashed user turn leaves, and boot closes it with the
   * interrupted-turn banner (`InterruptedTurnRecovery`). An append that fails
   * leaves no row, so a retry of the same event records its own, and no other
   * path can retire it in between. Retired by the turn's own terminal like
   * any accepted row. A row that cannot be written is logged and counted,
   * and the turn is still published: losing the crash banner is better than
   * losing the turn.
   *
   * Preparation runs here, before the append, because it may retry pending
   * boundary transitions, each in a transaction of its own.
   */
  private prepareProviderTurnBoundary(
    event: CanonicalRuntimeEvent,
  ): { record(): SessionTurnBoundaryTransition } | undefined {
    if (
      event.method !== 'turn.started' ||
      !event.turnId ||
      !isProviderTriggeredTurn(event)
    ) {
      return undefined;
    }
    return this.sessionStartBoundaries.prepareProviderTurn(
      event.threadId,
      event.turnId,
      event.createdAt,
    );
  }

  /** Counts, and warns about, a provider turn's committed boundary write. */
  private reportProviderTurnBoundary(
    event: CanonicalRuntimeEvent,
    recorded: SessionTurnBoundaryTransition | undefined,
  ): void {
    const outcome = recorded?.kind ?? 'unavailable';
    providerTurnBoundaryRecords.add(1, {
      provider: event.provider,
      outcome,
    });
    if (outcome !== 'applied') {
      this.options.logger.warn(
        'Provider-triggered turn boundary was not recorded; a crash during this turn will not be bannered at boot',
        {
          threadId: event.threadId,
          turnId: event.turnId,
          outcome,
        },
      );
    }
  }

  private publishCanonicalEvent(
    event: CanonicalRuntimeEvent,
    coCommit?: () => void,
  ): boolean {
    this.options.eventStore?.assertNoOuterTransactionForPublication();
    // archive#1399 fix round (independent review, H1/M4/M6, hardened in fix
    // round 2 per B1/B4): a provenance-sanitizing writer — see
    // `ui-block-provenance.ts`'s docblock for why it is NOT the only one
    // (`AttachedSessionFollowService#appendAndPublish` is a second) and
    // `writer-inventory.test.ts` for the enumerated, ratcheted list.
    // Sanitizing HERE, before either `eventStore.appendEvent` (persistence)
    // or the event-bus publish (the live SSE frame) below, is what makes a
    // tool-emitted UI block's `derivedFrom`/`provenanceDigest`/
    // `attestationState` host-derived and identical whether a client reads
    // it live or replays it from storage. A no-op for every event that
    // isn't a `tool.completed` carrying a `uiBlock`/`uiBlocks`.
    //
    // The SAFE wrapper (B4): a sanitizer exception must never drop this
    // event or crash the adapter stream — it logs and forces every claiming
    // block unattested instead.
    event = safeSanitizeUIBlockEventProvenance(
      publishApprovalDecisions(event),
      (message, meta) => this.options.logger.warn(message, meta),
    );
    let declined = false;
    if (this.discardedDraftThreads.has(event.threadId)) {
      if (event.method === 'session.exited')
        this.discardedEngineExitWaiters.get(event.threadId)?.();
      declined = true;
    }
    const quarantined = this.quarantinedThreads.has(event.threadId);
    if (quarantined && event.method !== 'session.exited') declined = true;
    // #3561: store before show. Nothing a client or recovery can observe
    // changes before the append commits, so a throw from it propagates from
    // here with everything below unapplied, and a retry applies it once.
    const append = () => this.appendCanonicalEvent(event, coCommit);
    const committed = declined
      ? undefined
      : this.immediateObservedWrite && this.options.eventStore
        ? this.options.eventStore.withImmediateWriteAttempt(append)
        : append();
    // T5 ordering, pinned by the source invariant in this file's test
    // suite: a stop must settle even for an event the quarantine gate
    // declines, or a stop on a quarantined thread never settles and rides
    // its full budget into a forced teardown of a completed turn. For an
    // event that is published, it settles only once that event's append has
    // committed (#3561): a failed append leaves the stop pending, as the log
    // still shows the turn running. It settles before the in-memory
    // observers run, so one that throws cannot strand a stop whose terminal
    // is already stored (#3561 review F3).
    if (this.sessionExecutionCoordinator.ownsTurnEvent(event))
      this.cooperativeStop.settleCompletedTurn(
        event.threadId,
        event.turnId,
        event.method,
      );
    if (!committed) return false;
    if (event.method === 'session.started')
      this.settleStartEvent(
        event.threadId,
        'session.started',
        event.eventId,
        true,
      );
    const startedAt = beginSyncWork();
    let projectedEvent: CanonicalRuntimeEvent;
    try {
      projectedEvent = this.observeCommittedEvent(
        event,
        committed,
        quarantined,
      );
    } finally {
      endSyncWork('events.projection', startedAt);
    }
    if (!isCoalescableDelta(event)) {
      this.sessionExecutionCoordinator.observe(projectedEvent);
      this.openPersonRequests.observe(projectedEvent);
    }
    const turnSettled =
      (projectedEvent.method === 'turn.completed' ||
        projectedEvent.method === 'turn.aborted' ||
        (projectedEvent.method === 'runtime.error' &&
          !isDeferredRetriableTurnError(projectedEvent))) &&
      !this.sessionExecutionCoordinator.hasActiveTurn(projectedEvent.threadId);
    if (projectedEvent.method === 'turn.started')
      setWorkloadTurnActive(projectedEvent.threadId, true);
    else if (turnSettled) setWorkloadTurnActive(projectedEvent.threadId, false);
    if (
      this.taskLeadWishes &&
      (turnSettled || projectedEvent.method === 'session.exited')
    )
      void this.settleTaskLeadWish(
        this.options.eventStore?.conversationForSession(projectedEvent.threadId)
          ?.conversationId ?? projectedEvent.threadId,
      );
    // The event-store append is the retirement boundary. Do not use an
    // adapter's cleared activeTurnId or a queue-drain edge: a bound native
    // scope remains valid until its ordered durable terminal is committed.
    if (turnSettled && projectedEvent.turnId) {
      this.nativeOutputGrants.retireTerminal(
        projectedEvent.threadId,
        projectedEvent.turnId,
      );
      this.stationControlPullRequests?.retireTerminal(
        projectedEvent.threadId,
        projectedEvent.turnId,
      );
      if (
        this.nativeTurnGenerations.get(projectedEvent.threadId) ===
        projectedEvent.turnId
      ) {
        this.nativeTurnGenerations.delete(projectedEvent.threadId);
      }
    }
    // An engine that exits mid-turn ends with `session.exited` and no turn
    // terminal: nothing else would release the session's declaration grants.
    if (projectedEvent.method === 'session.exited') {
      this.stationControlPullRequests?.retireSession(projectedEvent.threadId);
      this.retireServerLogReads(projectedEvent.threadId);
    }
    // Already observed raw at the coalescing seam above; observing the merged
    // delta again would double-count progress for one stretch of text.
    this.monitoringBridge.onRuntimeEvent(projectedEvent);
    // archive#3451 finding 5: a failed turn used to be either mis-counted as
    // `completed` (pre-#3442) or dropped from this metric entirely — count it
    // as its own outcome instead. Scoped to a turn-scoped, non-deferred
    // `runtime.error` (has a `turnId`, and is not codex's willRetry arm):
    // the deferred case is not a terminal outcome yet, so counting it now
    // would both undercount the eventual real terminal and, if one never
    // arrives, over-attribute failures that were really still retrying.
    // #3460: the consented private operational export reuses this exact
    // classifier, so product telemetry and private outcomes cannot disagree.
    const terminalOutcome = canonicalTerminalOutcome(projectedEvent);
    if (terminalOutcome) {
      try {
        this.usageTelemetry?.trackEngineTurn({
          engine: telemetryEngine(projectedEvent.provider),
          outcome: terminalOutcome,
        });
      } catch {
        // Terminal event projection remains authoritative when telemetry fails.
      }
    }
    // Recovery observes only after canonical persistence, so a restart can
    // reconstruct the source turn without copying its content into recovery.
    this.recoveryCoordinator?.observe(projectedEvent);
    this.hostImages.observe(projectedEvent);
    // archive#1120: invalidate the session-owner cache BEFORE emitting on
    // the event bus, so any subscriber reacting to this same event (e.g.
    // the /events route's canUserReadSession gate) that re-derives
    // ownership never observes a stale cached entry for it. In the normal
    // case this is a no-op (nothing cached yet, or the re-affirmed owner is
    // identical) — it exists as a correctness backstop, not a hot path.
    //
    // Scope: this covers every event that flows through THIS function —
    // in practice every adapter-sourced event (consumeAdapterEvents ->
    // projectAndPublishEvent) plus this service's other same-path internal
    // publishes. It is NOT the only place a `session.started`/
    // `session.configured` event can reach the event bus:
    // AttachedSessionFollowService.appendAndPublish publishes the
    // read-only-attached envelope (which records the local operator as
    // owner) independently of this function, and replicates this
    // invalidation through `invalidateSessionOwner()` below.
    if (
      (projectedEvent.method === 'session.started' ||
        projectedEvent.method === 'session.configured') &&
      this.sessionAuthz.invalidateSessionOwner(projectedEvent.threadId)
    ) {
      sessionOwnerCacheOps.add(1, { outcome: 'invalidated' });
    }
    // #4480: a durable start, owner or exit ends any interim start owner,
    // including an exit appended by a path other than the adapter stream.
    if (projectedEvent.method === 'session.exited')
      this.settleStartEvent(projectedEvent.threadId, 'session.exited');
    else if (
      projectedEvent.method === 'session.configured' &&
      typeof projectedEvent.metadata?.userId === 'string'
    )
      this.sessionAuthz.settleStartOwner(projectedEvent.threadId);
    this.options.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
      event: projectedEvent,
      globalSequence: this.options.eventStore?.readGlobalSequence(
        projectedEvent.eventId,
      ),
      // archive#1410: a turn's provenance envelope rides ALONGSIDE the
      // canonical event, never inside it — the persisted event stays
      // byte-identical to what the adapter produced, and this stays a
      // projection (R5). Same shape as the SSE frame's derived `id:`
      // (`readEventGlobalSequence`): computed at publish time from the
      // store, attached per-frame.
      //
      // Why it must be here rather than left to the next REST refresh: the
      // live chat path commits the assistant bubble straight from the
      // stream (`finalizeAssistantTurn`) and never refetches, so without
      // this the card only appeared after a remount or reconnect — i.e.
      // "every assistant turn gets a card" was false on the primary path.
      ...this.turnProvenance.sidecarFor(projectedEvent),
    });
    // archive#1101: 'turn.event.projected' milestone — this is the single
    // dispatch point every turn.completed/turn.aborted event flows through
    // on its way to persistence, so it's the correct place to certify "this
    // event has been appended + projected + synchronously dispatched"
    // regardless of which adapter or code path produced the event. See the
    // receipt kind's doc comment (receipt-bus.ts) for exactly what this
    // does and does not guarantee — deliberately NOT named for full turn
    // quiescence, since async/fire-and-forget listener side effects are
    // not awaited here. Tests await this instead of a fixed
    // setTimeout()/poll loop after pushing a turn-completion event onto a
    // fake adapter.
    if (event.method === 'turn.completed' || event.method === 'turn.aborted') {
      receiptBus.publish({
        kind: 'turn.event.projected',
        threadId: event.threadId,
        turnId: event.turnId,
        reason: event.method === 'turn.completed' ? 'completed' : 'aborted',
      });
    }
    return true;
  }

  private recordTurnObservationLoss(
    store: EventStore,
    terminal: CanonicalRuntimeEvent,
  ): void {
    try {
      const target = store.observationLossTarget(terminal);
      if (!target) return;
      const { threadId, provider, turnId, invocationId } = terminal;
      // A separate append avoids the failed terminal retirement path. Preserve
      // the original error for the stream owner even if storage is still down.
      this.publishCanonicalEvent(
        {
          method: 'session.state-changed',
          eventId: `turn-observation-lost:${target.boundaryId}`,
          provider,
          threadId,
          sessionId: threadId,
          turnId,
          invocationId,
          createdAt: new Date().toISOString(),
          from: 'running',
          to: 'review_pending',
          sessionState: 'blocked',
          transitionSource: 'system_recovery',
          transitionReason: 'unknown',
          reason: TURN_OBSERVATION_LOST_MESSAGE,
          turnObservationLost: target,
        },
        () => {
          if (
            store.observationLossTarget(terminal)?.boundaryId !==
            target.boundaryId
          )
            throw new Error(
              'The accepted turn changed before observation loss could be recorded.',
            );
        },
      );
    } catch (error) {
      this.options.logger.warn('Turn observation loss could not be recorded', {
        threadId: terminal.threadId,
        turnId: terminal.turnId,
        error: errorMessage(error),
      });
    }
  }

  /**
   * #3561: the append half of {@link publishCanonicalEvent}, in store-before-
   * show order. Before the append runs only what is a pure precondition or
   * has an undo: the live projection (server-only blob writes, unreferenced
   * if the append fails and bounded by retention), the pure read-model
   * derivation, declared-output admissions (rolled back on failure) and the
   * provider turn boundary's preparation. The session row and a provider
   * turn's boundary row are co-commit participants of the append. In-memory
   * observers run only after it has committed, in
   * {@link observeCommittedEvent}.
   */
  private appendCanonicalEvent(
    event: CanonicalRuntimeEvent,
    appendSideEffect?: () => void,
  ): CommittedEvent {
    const eventStore = this.options.eventStore;
    const projectedEvent = eventStore
      ? eventStore.projectLiveEvent(event)
      : event;
    const session = deriveReadModelSession({
      event: projectedEvent,
      sessionReadModel: this.sessionReadModel,
      readPersistedSession: (threadId) =>
        eventStore?.readSessionByThread(threadId),
    });
    const declaredOutputs =
      projectedEvent.method === 'turn.completed' &&
      projectedEvent.turnId &&
      this.sessionExecutionCoordinator.ownsTurnEvent(projectedEvent)
        ? [
            ...this.nativeOutputDeclarations.takeTerminalAdmissions(
              projectedEvent.threadId,
              projectedEvent.turnId,
              projectedEvent.eventId,
            ),
            ...(this.stationControlPullRequests?.takeTerminalAdmissions(
              projectedEvent.threadId,
              projectedEvent.turnId,
              projectedEvent.eventId,
            ) ?? []),
          ]
        : [];
    const providerTurn = this.prepareProviderTurnBoundary(projectedEvent);
    let providerTurnRecorded: SessionTurnBoundaryTransition | undefined;
    // The durable projections of this event commit with it or not at all.
    const coCommit = () => {
      if (session) persistReadModelSession(eventStore, session);
      providerTurnRecorded = providerTurn?.record();
      appendSideEffect?.();
    };
    try {
      if (eventStore)
        eventStore.appendEvent(projectedEvent, declaredOutputs, coCommit);
      else coCommit();
      if (declaredOutputs.length > 0) {
        const handles = declaredOutputs.map((admission) => admission.handle);
        // A handle belongs to exactly one operation; the other ignores it.
        this.nativeOutputDeclarations.commit(handles);
        this.stationControlPullRequests?.commit(handles);
      }
    } catch (error) {
      // Same-call retry is possible only when SQLite rolled back.  Do not
      // consume a memory handle before its unique durable use index commits.
      const handles = declaredOutputs.map((admission) => admission.handle);
      this.nativeOutputDeclarations.rollback(handles);
      this.stationControlPullRequests?.rollback(handles);
      if (
        this.immediateObservedWrite &&
        eventStore &&
        !(error instanceof EventStoreIngressError) &&
        !isSqliteContentionError(error) &&
        canonicalTerminalOutcome(projectedEvent) &&
        this.sessionExecutionCoordinator.ownsTurnEvent(projectedEvent)
      ) {
        this.recordTurnObservationLoss(eventStore, projectedEvent);
      }
      throw error;
    }
    return {
      projectedEvent,
      session,
      providerTurn: providerTurn !== undefined,
      providerTurnRecorded,
    };
  }

  /**
   * #3561: the in-memory half of a committed publish. Runs only once the
   * event is durable; the cooperative stop has already settled. Returns the
   * persisted shape of the event.
   */
  private observeCommittedEvent(
    event: CanonicalRuntimeEvent,
    committed: CommittedEvent,
    quarantined: boolean,
  ): CanonicalRuntimeEvent {
    const { projectedEvent, session } = committed;
    if (
      event.method === 'session.cancellation-requested' ||
      (event.method === 'session.state-changed' &&
        event.sessionState === 'canceled') ||
      event.method === 'turn.started' ||
      event.method === 'turn.completed' ||
      event.method === 'turn.aborted' ||
      event.method === 'session.exited'
    )
      this.observeCascadeStops();
    if (committed.providerTurn)
      this.reportProviderTurnBoundary(
        projectedEvent,
        committed.providerTurnRecorded,
      );
    // A quarantined thread's exit is what lifts its quarantine, once stored.
    if (quarantined) this.quarantinedThreads.delete(event.threadId);
    // archive#2959: every canonical event this service actually persists and
    // publishes passes through here — adapter-streamed content/tool/state
    // events AND this service's own internally-derived terminal events
    // (`session.stop-settled`, the forced-path `turn.aborted`), which never
    // reach `consumeAdapterEvents`' loop at all. Feeding the watchdog here,
    // not there, is what lets it treat a Stop settling as the same kind of
    // turn-end as an ordinary completion.
    // A coalescable delta was already observed raw at the coalescing seam, so
    // the watchdog sees progress at the engine's rate rather than the publish
    // rate. Observing the merged event again would reset the window twice for
    // one stretch of text.
    // A posture decision is not engine progress: counting it would reset a
    // stalled turn's window (#2436).
    if (
      !isCoalescableDelta(event) &&
      event.method !== 'session.approval-mode-set' &&
      this.sessionExecutionCoordinator.ownsTurnEvent(event)
    )
      this.turnProgress.observe(event);
    this.threadProviders.set(event.threadId, event.provider);
    if (event.method === 'session.exited') {
      this.clientOriginTurns.clearThread(event.threadId);
      // RD-1: the recorded turn starts keep the standing past the exit.
      this.narrowedTurns.delete(event.threadId);
      this.fullAccessRefusedTurns.delete(event.threadId);
      // #2409: a respawned engine starts at whatever its start resolves, so
      // nothing Station set on the exited one is still in effect.
      this.approvalPosture.forgetThread(event.threadId);
      this.acceptedTurnConfinement.delete(event.threadId);
    }
    if (
      this.delegatedAppearance.has(event.threadId) &&
      (event.method === 'session.exited' ||
        ((event.method === 'turn.completed' ||
          event.method === 'turn.aborted' ||
          (event.method === 'runtime.error' &&
            !isDeferredRetriableTurnError(event))) &&
          !this.activeTurnIdOfThread(event.threadId)))
    )
      this.delegatedAppearance.delete(event.threadId);
    if (
      event.method === 'turn.completed' ||
      event.method === 'turn.aborted' ||
      event.method === 'runtime.error'
    ) {
      this.clientOriginTurns.retire(
        event.threadId,
        event.turnId,
        event.invocationId,
      );
      this.finishedSessionParking.observeTurnSettled(event.threadId);
    }
    // Adapter-agnostic activity telemetry: adapters stay metric-free (the
    // sessionStateDuration precedent), so provider activity notifications
    // are counted here at the projection boundary.
    if (event.method === 'extension.notification') {
      sessionActivityEvents.add(1, {
        provider: event.provider,
        namespace: event.namespace,
        kind: event.type,
      });
    }
    // #2456: child work (engine subagents) folds here, beside turnProgress,
    // so session summaries — and the reconnect snapshot built from them —
    // carry the live set.
    this.childWork.observe(event);
    if (session)
      trackOrchestrationSession({
        threadProviders: this.threadProviders,
        sessionReadModel: this.sessionReadModel,
        session,
      });
    return projectedEvent;
  }

  // archive#3557/#3558 fix-round review BLOCK 4: this is a THIRD WRITE path
  // over the bounded projection, not a read-only consumer — its result feeds
  // `consumeAdapterEvents`'s `previousState` into
  // `normalizeCanonicalRuntimeEventLifecycle`, which stamps
  // `previousState`/`sessionState`/`transitionReason` onto the event this
  // service is about to PERSIST (`projectAndPublishEvent` below). Before
  // event-store.ts's `latestTerminalEventForTurn` turn-scoping, a stale
  // thread-wide terminal entering `listSessionProjectionEvents`'s bounded set
  // could make this read `completed`/`canceled` for a session that had
  // actually moved on to a later turn, durably stamping that wrong
  // `previousState` onto every subsequent persisted event for the thread —
  // not just a display artifact, a written fact. Turn-scoping removes that
  // source of a stale terminal from the same bounded set this method reads,
  // so this call site is a beneficiary of that fix, not a second place that
  // needed its own change.
  /**
   * #2540: park every `idle` session whose engine has been unused for
   * `idleSessionParkAfterMs` or whose working set exceeds the recycle threshold.
   * With default timing, also trim excess idle personal chats.
   * Parking stops the engine process and leaves
   * the session dormant — its next turn restarts it in place from its resume
   * cursor — so an unused conversation holds no process, and a used one never
   * holds more than one. Returns the parked thread ids.
   */
  async sweepIdleSessions(now = Date.now()): Promise<string[]> {
    await this.reconcileCascadeStops();
    const parkAfterMs =
      this.options.idleSessionParkAfterMs ?? IDLE_SESSION_PARK_AFTER_MS;
    if (parkAfterMs <= 0) return [];
    const recycleBytes = idleEngineRecycleBytes();
    const parked: string[] = [];
    const trimChats =
      this.options.idleSessionParkAfterMs === undefined &&
      this.sessionAdapters.size > WARM_PERSONAL_CHATS;
    const chats: Array<{
      threadId: string;
      adapter: ProviderAdapterShape;
      activity: number;
    }> = [];
    for (const [threadId, adapter] of [...this.sessionAdapters]) {
      try {
        const aged = this.isParkableIdleSession(threadId, now, parkAfterMs);
        if (!aged) {
          if (!this.isParkableIdleSession(threadId, now, 0)) continue;
          if (((await readEngineWorkingSet(threadId)) ?? 0) <= recycleBytes) {
            if (trimChats) {
              const activity = this.warmChatActivity(threadId, adapter);
              if (activity !== undefined)
                chats.push({ threadId, adapter, activity });
            }
            continue;
          }
        }
        if (
          await this.parkIdleSession(
            threadId,
            adapter,
            now,
            aged ? parkAfterMs : 0,
          )
        )
          parked.push(threadId);
      } catch (error) {
        this.options.logger.warn('Idle session was not parked', {
          threadId,
          error: errorMessage(error),
        });
      }
    }

    // Rank only idle, resumable chats. A running turn or an engine we
    // cannot safely release must not displace a warm one. Recheck the
    // snapshot under each Session's lock as earlier stops can take time.
    chats.sort((a, b) => a.activity - b.activity);
    for (const { threadId, adapter, activity } of chats.slice(
      0,
      -WARM_PERSONAL_CHATS,
    )) {
      if (now - activity < PERSONAL_CHAT_GRACE_MS) break;
      try {
        if (
          await this.parkIdleSession(
            threadId,
            adapter,
            now,
            PERSONAL_CHAT_GRACE_MS,
            () => this.warmChatActivity(threadId, adapter) !== activity,
          )
        )
          parked.push(threadId);
      } catch (error) {
        if (error instanceof SessionLifecycleClaimRefusedError) continue;
        this.options.logger.warn('Idle chat was not parked', {
          threadId,
          error: errorMessage(error),
        });
      }
    }
    return parked;
  }

  /** Additional requirements for releasing a personal chat before idle expiry. */
  private warmChatActivity(
    threadId: string,
    adapter: ProviderAdapterShape,
  ): number | undefined {
    const store = this.options.eventStore;
    const session = this.sessionReadModel.get(threadId);
    if (
      !store ||
      this.eventConsumptionStopped ||
      this.options.requireTenantExecutionContext?.() ||
      this.sessionAuthz.tenantContextFor(threadId) ||
      adapter.provider !== 'claude' ||
      session?.provider !== adapter.provider ||
      session.status !== 'ready' ||
      session.persistSession !== true ||
      session.ephemeral ||
      this.startsUnderway.has(threadId) ||
      this.sendTurnsInDispatch.has(threadId) ||
      !this.isAdapterCurrent(adapter)
    )
      return undefined;
    if (
      !reportsAllEngineWork(adapter) ||
      adapter.earlyParkRefusal?.(threadId) !== undefined ||
      !adapter.nativeSessionIdentity ||
      !providerNativeSessionIdentity(adapter, session.resumeCursor)
    )
      return undefined;

    const { delegatedChild, taskBound } = this.sessionDispatchFacts(threadId);
    if (
      delegatedChild ||
      taskBound ||
      store.latestSentTurnDispatchOrigin(threadId) !== 'interactive' ||
      this.conversationActivity?.readForThread(threadId)?.runningChildWork
        ?.followUpPending
    )
      return undefined;
    const conversationId =
      store.conversationForSession(threadId)?.conversationId;
    if (
      !conversationId ||
      store.threadInboxStore().hasWaitingFollowUp(conversationId)
    )
      return undefined;
    return this.lastSessionActivity(session);
  }

  private lastSessionActivity(session: ProviderSession): number {
    return Math.max(
      Date.parse(session.updatedAt),
      this.lastEngineActivityAt.get(session.threadId) ??
        Number.NEGATIVE_INFINITY,
    );
  }

  /** Records an adapter event's time as its engine's latest activity. */
  private noteEngineActivity(event: CanonicalRuntimeEvent): void {
    const at = Date.parse(event.createdAt);
    if (!Number.isFinite(at)) return;
    const previous = this.lastEngineActivityAt.get(event.threadId);
    if (previous === undefined || at > previous)
      this.lastEngineActivityAt.set(event.threadId, at);
  }

  isConversationMaintenanceIdle(): boolean {
    return (
      this.startsUnderway.size === 0 &&
      this.sendTurnsInDispatch.size === 0 &&
      this.materializingSessions.size === 0 &&
      ![...this.sessionAdapters.keys()].some((id) =>
        this.conversationArchiveBlocked(id),
      )
    );
  }

  conversationArchiveBlocked(threadId: string): boolean {
    if (
      this.startsUnderway.has(threadId) ||
      this.sendTurnsInDispatch.has(threadId) ||
      this.materializingSessions.has(threadId) ||
      this.parkingThreads.has(threadId) ||
      this.quarantinedThreads.has(threadId) ||
      this.isPeerDelegationActivityRecord(threadId) ||
      this.sessionExecutionCoordinator.hasActiveTurn(threadId)
    )
      return true;
    return this.hasBackgroundEngineWork(threadId);
  }

  private hasBackgroundEngineWork(threadId: string): boolean {
    if (this.sessionAdapters.get(threadId)?.hasOpenEngineWork?.(threadId))
      return true;
    const children = this.childWork.read(
      threadId,
      this.sessionReadModel.get(threadId)?.provider,
    );
    return (
      (children?.observability === 'reported' && children.running.length > 0) ||
      this.conversationActivity?.readForThread(threadId)?.runningChildWork
        ?.followUpPending === true
    );
  }

  private isParkableIdleSession(
    threadId: string,
    now: number,
    parkAfterMs: number,
    /** Retiring, not parking: no restart follows, so no cursor is needed. */
    retiring = false,
    /**
     * A Session that has not run a turn yet (`queued`) also counts as at
     * rest: nothing it does can be lost by a restart.
     */
    freshAtRest = false,
  ): boolean {
    const owned = this.options.eventStore
      ?.ownedSessionActivities([threadId], 'retention')
      .get(threadId);
    if (owned && (owned.runningChildCount > 0 || owned.pendingStopCount > 0))
      return false;
    if (
      this.parkingThreads.has(threadId) ||
      this.materializingSessions.has(threadId) ||
      this.quarantinedThreads.has(threadId) ||
      this.isReadOnlyAttachedSession(threadId) ||
      this.isPeerDelegationActivityRecord(threadId) ||
      this.sessionExecutionCoordinator.hasActiveTurn(threadId)
    )
      return false;
    const session = this.sessionReadModel.get(threadId);
    if (!session || session.status === 'closed' || session.status === 'dead')
      return false;
    const lastActivity = this.lastSessionActivity(session);
    if (!Number.isFinite(lastActivity) || now - lastActivity < parkAfterMs)
      return false;
    // Only an engine that can pick the conversation back up is parked: the
    // in-place restart resumes from this cursor, and without one (or on an
    // engine observed unable to resume) it would restart without the
    // conversation's context.
    if (
      !retiring &&
      (session.resumeCursor === undefined || session.resumeCursor === null)
    )
      return false;
    const connectionId =
      this.latestStartedMetadataOfThread(threadId)?.connectionId;
    if (
      !retiring &&
      this.options.resumeCursorSupport?.({
        provider: session.provider,
        ...(typeof connectionId === 'string' ? { connectionId } : {}),
      }) === false
    )
      return false;
    // Work the engine still runs past its turn — subagents, backgrounded
    // tasks — dies with its process: such a session is not idle.
    const children = this.childWork.read(threadId, session.provider);
    if (children?.observability === 'reported' && children.running.length > 0)
      return false;
    // The engine's own word, independent of that record: a task it started
    // and never ended is still running inside it.
    if (this.sessionAdapters.get(threadId)?.hasOpenEngineWork?.(threadId))
      return false;
    // At rest only — a session waiting on the user (an open request) keeps
    // its engine, which is what holds that request.
    const lifecycle = this.readCurrentLifecycleState(threadId);
    return (
      lifecycle !== undefined &&
      (isSessionLifecycleStateAtRest(lifecycle) ||
        (freshAtRest && lifecycle === 'queued'))
    );
  }

  /**
   * #3157: an engine that marks a failed turn's session `error` (Claude)
   * refuses another turn on it, so a recovery replay into that Session would
   * be refused. Parking stops that engine the way an idle one is stopped, and
   * the replay's own dispatch restarts it in place from its resume cursor.
   * No-op for a session that can still take a turn, or one parking refuses.
   */
  private async parkEndedEngineForReplay(threadId: string): Promise<void> {
    const adapter = this.sessionAdapters.get(threadId);
    if (!adapter || this.sessionReadModel.get(threadId)?.status !== 'error')
      return;
    await this.parkIdleSession(threadId, adapter, Date.now(), 0);
  }

  /**
   * A finished-by-design Session's early park (`FinishedSessionParking`):
   * the idle park with `afterMs` as its threshold, so every refusal the
   * sweep honours (open request, running or engine-reported work, an active
   * turn, no resume cursor, activity inside the grace) still holds. A turn
   * or transition that holds the Session's lock wins; the sweep retries.
   */
  private async parkFinishedSession(
    threadId: string,
    afterMs: number,
  ): Promise<boolean> {
    const adapter = this.sessionAdapters.get(threadId);
    if (!adapter || this.eventConsumptionStopped) return false;
    if (!reportsAllEngineWork(adapter)) return false;
    const refusedEarly = () => {
      const reason = adapter.earlyParkRefusal?.(threadId);
      if (reason !== undefined)
        this.options.logger.debug('Finished session engine kept', {
          threadId,
          reason,
        });
      return reason !== undefined;
    };
    try {
      return await this.parkIdleSession(
        threadId,
        adapter,
        Date.now(),
        afterMs,
        refusedEarly,
      );
    } catch (error) {
      if (error instanceof SessionLifecycleClaimRefusedError) return false;
      throw error;
    }
  }

  private parkIdleSession(
    threadId: string,
    adapter: ProviderAdapterShape,
    now: number,
    parkAfterMs: number,
    /** Additional refusals for parking early, re-read under the lock. */
    refusedEarly?: () => boolean,
    /**
     * `resumable: false` retires an engine whose Session a successor
     * replaced: no resume cursor is needed, since nothing restarts it.
     */
    retire?: {
      resumable?: false;
      freshAtRest?: true;
      requireObservedExit?: true;
      beforeStop?(): void;
    },
  ): Promise<boolean> {
    // Serialized with turn starts: a send that arrives first wins, and the
    // park re-checks everything under the lock before touching the engine.
    return this.sessionExecutionCoordinator.runLifecycleTransition(
      threadId,
      async () => {
        if (
          this.sessionAdapters.get(threadId) !== adapter ||
          !this.isParkableIdleSession(
            threadId,
            now,
            parkAfterMs,
            retire?.resumable === false,
            retire?.freshAtRest === true,
          ) ||
          refusedEarly?.()
        )
          return false;
        retire?.beforeStop?.();
        const exited = new Promise<true>((resolve) =>
          this.parkedExitWaiters.set(threadId, () => resolve(true)),
        );
        this.parkingThreads.add(threadId);
        try {
          await adapter.stopSession(threadId);
          // Still under the lock: no turn can restart this engine until its
          // own exit has been absorbed, so that exit can never be mistaken
          // for (or land on) the engine that replaces it.
          let timer: ReturnType<typeof setTimeout> | undefined;
          const observedExit = await Promise.race([
            exited,
            new Promise<false>((resolve) => {
              timer = setTimeout(
                () => resolve(false),
                this.options.idleSessionParkExitWaitMs ?? PARKED_EXIT_WAIT_MS,
              );
            }),
          ]);
          if (timer) clearTimeout(timer);
          if (
            retire?.requireObservedExit &&
            (!observedExit || adapter.engineEnded?.(threadId) !== true)
          )
            throw new Error('group_sync_release_unknown');
        } finally {
          this.parkingThreads.delete(threadId);
          this.parkedExitWaiters.delete(threadId);
        }
        this.retireServerLogReads(threadId);
        this.sessionAdapters.delete(threadId);
        this.parkedThreads.add(threadId);
        // What the absorbed exit would have cleared: a respawned engine
        // starts at whatever its own start resolves.
        this.clientOriginTurns.clearThread(threadId);
        this.narrowedTurns.delete(threadId);
        this.fullAccessRefusedTurns.delete(threadId);
        this.approvalPosture.forgetThread(threadId);
        this.acceptedTurnConfinement.delete(threadId);
        this.lastEngineActivityAt.delete(threadId);
        this.options.logger.debug('Parked idle session engine', { threadId });
        return true;
      },
    );
  }

  /**
   * `projection` is the thread's bounded projection payloads when the caller
   * has just read them; otherwise this reads them.
   */
  private readCurrentLifecycleState(
    threadId: string,
    projection?: CanonicalRuntimeEvent[],
  ): SessionLifecycleState | undefined {
    const session = this.sessionReadModel.get(threadId);
    if (!session) return undefined;
    const events =
      projection ??
      this.options.eventStore
        ?.listSessionProjectionEvents(threadId)
        .map((event) => event.payload);
    return projectSessionLifecycle({ session, events: events ?? [] })
      .lifecycleState;
  }

  private recordStateDuration(options: {
    previousState: SessionLifecycleState;
    nextEventAt: string;
    previousEventAt?: string;
    runtimeKind: string;
  }): void {
    if (!options.previousEventAt) return;
    const duration =
      new Date(options.nextEventAt).getTime() -
      new Date(options.previousEventAt).getTime();
    if (!Number.isFinite(duration) || duration < 0) return;
    sessionStateDuration.record(duration, {
      state: options.previousState,
      runtime_kind: options.runtimeKind,
    });
  }

  private async recoverSessions(): Promise<AttachedSessionRecoveryObservation> {
    const observation = await recoverOrchestrationSessions({
      adapterRegistry: this.options.adapterRegistry,
      eventStore: this.options.eventStore,
      requireTenantExecutionContext: this.options.requireTenantExecutionContext,
      validateRecoveredTenantExecutionContext:
        this.options.validateRecoveredTenantExecutionContext,
      quarantineSession: (session) => {
        // Flushes anything buffered and drops the first-paint marker. Every
        // other per-thread map is cleared here; this one was missed, and it is
        // the only one that does not self-clean.
        this.deltaCoalescer.forgetThread(session.threadId);
        this.quarantinedThreads.add(session.threadId);
        this.forgetThreadState(session.threadId, {
          policyThreads: true,
          ownerCache: true,
        });
      },
      trackSession: (session, adapter) => {
        // archive#3493 residual 2: recovery snapshots the persisted rows,
        // then awaits `adapter.hasSession` per session — a first turn racing
        // boot can materialise this thread inside that window, and
        // `trackOrchestrationSession` writes unconditionally (this store's
        // CAS-less read-modify-write class, cf. archive#1606). A live
        // binding means the read model already holds a NEWER row than the
        // boot snapshot: keep it, and keep the routing identity the live
        // start resolved.
        //
        // Disclosed residual: the adapter-TRUTHY half of the same race — a
        // live start that populates the adapter's own session map before
        // recovery's `hasSession` resolves makes recovery pass a bound
        // adapter, and the snapshot write goes through. It self-heals via
        // `listSessionReadModel`'s `listSessions()` pre-sync, which
        // re-tracks every row from the live adapters on the next read (NOT
        // via any event-store fold), and no repro reaching a wrong answer
        // through a public surface has been constructed.
        if (!adapter && this.sessionAdapters.has(session.threadId)) return;
        // Recovery bypasses the normal start-session dispatch path, which is
        // where this routing identity is ordinarily retained. Rehydrate it
        // only from the persisted start metadata: quota observations must
        // never be labelled with an inferred connection.
        const connectionId = this.readLatestSessionStartMetadata(
          session.threadId,
        )?.connectionId;
        if (typeof connectionId === 'string') {
          this.sessionConnectionIds.set(session.threadId, connectionId);
        }
        // archive#3476: `adapter` arrives only when it reported holding the
        // thread. Passing the registry's adapter unconditionally, as this
        // used to, asserted this process was holding an engine it had merely
        // restored a row for.
        this.trackSession(session, adapter);
      },
      logger: this.options.logger,
    });
    // At or after the milestone `recoverOrchestrationSessions` publishes on
    // its way out — never before it, and never at all if the pass threw,
    // which is exactly when that receipt is not published either.
    this.sessionRecoveryCompletedSignal.settle();
    this.evictCollidingAttachedAliases();
    return observation;
  }

  /**
   * archive#3476: the engine-start half of recovery, shared by every caller
   * that needs a restored session to have a live engine.
   */
  private recoveredSessionStartOptions(
    admission?: SessionCommandInternalOptions['sessionStartAdmission'],
    start: RecoveredEngineStart = { intent: 'recovery' },
    receiver?: ReceiverExecutionEffectAdmission,
  ): RecoveredSessionStartOptions {
    return {
      signal: start.signal,
      assertRetainedWorkspaceAuthorized: async (threadId) => {
        await this.authorizedConversationWorkspace(threadId);
      },
      invokeSessionStart: (threadId, invoke, input) => {
        const verify = () => {
          throwIfAborted(start.signal);
          this.assertConversationWorktreeForTurn(threadId);
          if (receiver?.admitted)
            verifyReceiverTurnEffect(
              receiver.admitted,
              input,
              input.metadata,
              this.persistedPortableConsentOfThread(threadId),
            );
        };
        verify();
        return this.runEngineSessionStart(
          {
            threadId,
            provider: input.provider,
            metadata: input.metadata,
            ...start.asker,
          },
          () => {
            verify();
            return invoke();
          },
          admission,
          undefined,
          async () => {
            await receiver?.recheck();
            verify();
          },
          start.signal,
        );
      },
      eventStore: this.options.eventStore,
      assertAdapterReady: (adapter, connectionId, threadId) =>
        this.assertAdapterReady(adapter, connectionId, threadId),
      trackStartedSession: (session, adapter) =>
        this.trackSession(session, adapter),
      logger: this.options.logger,
      // #6067: recovery starts from stored metadata with the reserved keys
      // removed, so the thread's own Station tools record is put back.
      resolveSessionAgent: this.options.resolveSessionAgent
        ? (input) =>
            this.options.resolveSessionAgent!(
              this.withRecordedStationSessionTools(input),
            )
        : undefined,
      applyApprovalPosture: (adapter, input) =>
        this.withApprovalPostureForStart(adapter.provider, input),
      // Round 4 (Codex): recovery bypassed the credential pin entirely, so a
      // restarted session ran a pinned agent on the connection's account.
      applyCredentialProfile: (input) =>
        this.applyAgentCredentialProfileRef(input),
      readSessionStartMetadata: (threadId) =>
        this.readLatestSessionStartMetadata(threadId),
      readNativeResumeBindingKey: (threadId) =>
        this.readRecordedNativeResumeBindingKey(threadId),
      prepareModelLaunch: (adapter, input, retainedModelId) =>
        this.withAcceptedModelLaunchPlan(
          adapter,
          input,
          'resume',
          retainedModelId,
        ),
      recordAcceptedModelLaunch: (adapter, input) =>
        this.modelLaunch.recordAcceptedModelLaunchPlan(
          adapter,
          this.modelLaunch.modelLaunchPlanFromInput(input),
          'resume',
          this.modelLaunch.modelLaunchRequestedOverrideFromInput(input),
        ),
      admitEngineStart: (threadId) =>
        this.admitObservedEngineStart(threadId, start.intent, start.signal),
      // archive#1011: recovery replays only the cwd persisted at start, so a
      // project-bound session created before that resolution existed (or by a
      // client that never supplied one) keeps recovering with none — and the
      // engine keeps inheriting the server process's directory. Fill the gap
      // from the replayed `metadata.projectSlug`. Deliberately only when the
      // persisted cwd is ABSENT: never replace an existing coordinate with
      // today's default root. Qualified retained Sessions are reauthorized
      // after preparation by assertRetainedWorkspaceAuthorized; unqualified
      // legacy Sessions retain their existing recovery rules.
      resolveSessionCwd: async (input) => {
        const resolved = input.cwd
          ? input
          : await resolveStartSessionCwd(
              input,
              this.options.listProjects,
              this.options.observeCwdShadow,
              undefined,
              this.options.resolveProjectSessionDirectory,
            );
        return typeof resolved.metadata?.[
          SESSION_CONFINEMENT_ROOT_METADATA_KEY
        ] === 'string'
          ? resolved
          : withSessionConfinementRoot(resolved, this.options.listProjects);
      },
    };
  }

  /**
   * #4568: engine-start admission with its capacity wait published for
   * exactly as long as the start is queued: on the Session's summary, and as
   * an `orchestration:engine-start-wait` frame for the readers `owner`
   * names. A fresh start passes its owner, since no Session record answers
   * for it yet; any other start is shown to the Session's readers. The wait
   * clears on admission, cancellation, timeout and failure alike.
   */
  private async admitObservedEngineStart(
    threadId: string,
    intent: RuntimeEngineStartIntent,
    signal?: AbortSignal,
    owner?: PendingStartOwner,
  ): Promise<RuntimeEngineStartLease | undefined> {
    let observed: EngineStartWaitRecord | undefined;
    try {
      return await admitEngineStartForIntent(
        this.options.resourcePosture,
        this.options.logger,
        intent,
        {
          binding: threadId,
          ...(signal ? { signal } : {}),
          onWaiting: () => {
            observed = {
              observation: { since: new Date().toISOString() },
              canRead: owner
                ? (scope) => this.sessionAuthz.canReadPendingStart(owner, scope)
                : (scope) => this.canUserReadSession(threadId, scope),
            };
            this.engineStartWaits.set(threadId, observed);
            this.publishEngineStartWaitChange(threadId, observed);
          },
        },
      );
    } finally {
      if (observed && this.engineStartWaits.get(threadId) === observed) {
        this.engineStartWaits.delete(threadId);
        this.publishEngineStartWaitChange(threadId, observed, true);
      }
    }
  }

  private publishEngineStartWaitChange(
    threadId: string,
    record: EngineStartWaitRecord,
    cleared = false,
  ): void {
    this.options.eventBus.emit(
      SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED,
      { threadId },
    );
    this.options.eventBus.emit(
      SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED,
      {
        frame: {
          threadId,
          wait: cleared ? null : record.observation,
          ...(this.engineStartCancels.get(threadId)?.owner
            ? { pendingStart: true as const }
            : {}),
        } satisfies OrchestrationEngineStartWaitFrame,
        canRead: record.canRead,
      },
    );
  }

  /**
   * #4568: the engine-start waits `scope` may see, for a stream that just
   * opened: a reconnect replaces whatever its client held.
   */
  readableEngineStartWaits(
    scope: SessionReadScope,
  ): OrchestrationEngineStartWaitFrame[] {
    const waits: OrchestrationEngineStartWaitFrame[] = [
      ...this.engineStartWaits,
    ]
      .filter(([, record]) => record.canRead(scope))
      .map(([threadId, record]) => ({
        threadId,
        wait: record.observation,
        ...(this.engineStartCancels.get(threadId)?.owner
          ? { pendingStart: true as const }
          : {}),
      }));
    for (const [threadId, cancel] of this.engineStartCancels) {
      if (
        cancel.owner &&
        !this.engineStartWaits.has(threadId) &&
        this.sessionAuthz.canReadPendingStart(cancel.owner, scope)
      )
        waits.push({ threadId, wait: null, pendingStart: true });
    }
    return waits;
  }

  /**
   * #4568: a person's Stop reaches their own fresh start, which no Session
   * record answers for until it starts. Only `interruptTurn`, and only by the
   * start's owner under the same rule as a Session read.
   */
  private stopsOwnPendingStart(
    command: OrchestrationCommand,
    context: {
      userId?: string;
      tenantExecutionContext?: TenantExecutionContext;
    },
  ): boolean {
    if (command.type !== 'interruptTurn') return false;
    const owner = this.engineStartCancels.get(command.threadId)?.owner;
    return (
      owner !== undefined &&
      this.sessionAuthz.canCommandPendingStart(
        owner,
        context.userId,
        context.tenantExecutionContext,
      )
    );
  }

  private publishPendingStartChange(
    threadId: string,
    owner: PendingStartOwner,
    pending: boolean,
  ): void {
    this.options.eventBus.emit(
      SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED,
      {
        frame: {
          threadId,
          wait: null,
          ...(pending ? { pendingStart: true as const } : {}),
        } satisfies OrchestrationEngineStartWaitFrame,
        canRead: (scope: SessionReadScope) =>
          this.sessionAuthz.canReadPendingStart(owner, scope),
      },
    );
  }

  registerWorktreeStartCancel(
    threadId: string,
    userId: string,
    tenantExecutionContext: TenantExecutionContext | undefined,
    clientTurnId: string | undefined,
  ): { signal: AbortSignal; release: () => void } {
    if (this.engineStartCancels.has(threadId))
      throw new WorktreeUnavailableError(
        new Error('A start is already pending for this Session.'),
      );
    return this.registerEngineStartCancel(
      threadId,
      undefined,
      { userId, tenantExecutionContext },
      { clientTurnId, provisioningWorktree: true },
    );
  }

  private registerEngineStartCancel(
    threadId: string,
    signal: AbortSignal | undefined,
    owner?: PendingStartOwner,
    target: EngineStartTarget & { provisioningWorktree?: true } = {},
  ): { signal: AbortSignal; release: () => void } {
    const cancel: EngineStartCancel = {
      ...target,
      controller: new AbortController(),
      ...(owner ? { owner } : {}),
    };
    this.engineStartCancels.set(threadId, cancel);
    if (owner) this.publishPendingStartChange(threadId, owner, true);
    return {
      signal: signal
        ? AbortSignal.any([signal, cancel.controller.signal])
        : cancel.controller.signal,
      release: () => {
        if (this.engineStartCancels.get(threadId) === cancel) {
          this.engineStartCancels.delete(threadId);
          if (owner) this.publishPendingStartChange(threadId, owner, false);
        }
      },
    };
  }

  /**
   * The recovery note for a successor whose predecessor Session's newest turn
   * ended because its engine exhausted its workload memory budget. Reads only
   * that one turn window of the predecessor recorded in this conversation's
   * lineage; any read failure composes nothing rather than failing the turn.
   */
  private predecessorMemoryExhaustionNote(
    threadId: string,
  ): string | undefined {
    const store = this.options.eventStore;
    const predecessor =
      store?.conversationForSession(threadId)?.predecessorSessionId;
    if (!store || !predecessor) return undefined;
    try {
      return memoryExhaustionRecoveryNote(
        store.listEventWindowByTurn(predecessor, {
          turnLimit: 1,
          direction: 'newest',
        }).events,
      );
    } catch (error) {
      this.options.logger.warn('Could not read the predecessor failure', {
        threadId,
        error,
      });
      return undefined;
    }
  }

  /**
   * The interrupted-work note for `threadId`'s latest turn window: calls an
   * ended engine settled `unresolved` since the thread's latest
   * `turn.started` (see `interrupted-work-recovery.ts`). Index-bounded reads;
   * any read failure composes nothing rather than failing the turn.
   */
  private interruptedWorkNote(
    threadId: string | undefined,
  ): string | undefined {
    const store = this.options.eventStore;
    if (!store || !threadId) return undefined;
    try {
      const turnStarted = store.latestEventByMethod(
        threadId,
        'turn.started',
        true,
        false,
      );
      const completions = store.listEventsByMethodsAfterSequence(
        threadId,
        ['tool.completed'],
        turnStarted?.sequence ?? 0,
        1_000,
      );
      if (
        !completions.some(
          (event) =>
            (event.payload as { status?: unknown }).status === 'unresolved',
        )
      )
        return undefined;
      const callIds = [
        ...new Set(
          completions.flatMap((event) => {
            const callId = (event.payload as { toolCallId?: unknown })
              .toolCallId;
            return typeof callId === 'string' ? [callId] : [];
          }),
        ),
      ];
      return interruptedWorkRecoveryNote(
        completions,
        store.boundToolStartedEvents(threadId, callIds),
      );
    } catch (error) {
      this.options.logger.warn('Could not read the interrupted work', {
        threadId,
        error,
      });
      return undefined;
    }
  }

  /**
   * archive#3476: start the engine for a session this process restored at
   * boot but never spawned a process for.
   *
   * Returns `undefined` — leaving the caller's historical "no provider
   * session found" throw intact — for every thread that is NOT a dormant
   * restored session: unknown threads, quarantined threads, read-only
   * attached threads (which never own an engine), terminal rows, and
   * providers whose adapter is not registered here. A start that FAILS
   * throws, having already recorded the archive#1090 failure evidence, so
   * the turn fails loudly rather than reporting success into nothing.
   */
  private materializeRecoveredSession(
    threadId: string,
    admission?: SessionCommandInternalOptions['sessionStartAdmission'],
    receiverAdmission?: ReceiverExecutionEffectAdmission,
    intent: RuntimeEngineStartIntent = 'recovery',
    target: EngineStartTarget = {},
    asker: EngineStartAsker = {},
  ): Promise<ProviderAdapterShape | undefined> {
    this.assertActivationAccess(threadId);
    const inFlight = this.materializingSessions.get(threadId);
    if (inFlight) {
      // #4568: a person joining a background respawn must not inherit its
      // immediate capacity refusal. Background admission never waits, so a
      // refused attempt has already settled: start again under the
      // person's intent. So too one refused because Station itself may not
      // start anything here: the person is asked about on their own.
      if (
        intent !== 'interactive_user' ||
        this.materializingIntents.get(threadId) === 'interactive_user'
      )
        return inFlight;
      return inFlight.catch((error: unknown) => {
        if (
          !(error instanceof ConcurrentEngineStartCapacityError) &&
          !(error instanceof EngineOwnerOnlyError)
        )
          throw error;
        return this.materializeRecoveredSession(
          threadId,
          admission,
          receiverAdmission,
          intent,
          target,
          asker,
        );
      });
    }
    this.parkedThreads.delete(threadId);
    // #4568: a person's respawn may wait for the start lease; their Stop
    // (`interruptTurn`) cancels it until the provider start is invoked.
    const cancel =
      intent === 'interactive_user'
        ? this.registerEngineStartCancel(threadId, undefined, undefined, target)
        : undefined;
    const started = this.materializeRecoveredSessionOnce(
      threadId,
      admission,
      receiverAdmission,
      { intent, asker, ...(cancel ? { signal: cancel.signal } : {}) },
    ).finally(() => {
      this.materializingSessions.delete(threadId);
      this.materializingIntents.delete(threadId);
      cancel?.release();
    });
    this.materializingSessions.set(threadId, started);
    this.materializingIntents.set(threadId, intent);
    return started;
  }

  private async materializeRecoveredSessionOnce(
    threadId: string,
    admission: SessionCommandInternalOptions['sessionStartAdmission'],
    receiverAdmission: ReceiverExecutionEffectAdmission | undefined,
    start: RecoveredEngineStart,
  ): Promise<ProviderAdapterShape | undefined> {
    if (this.quarantinedThreads.has(threadId)) return undefined;
    if (this.isReadOnlyAttachedSession(threadId)) return undefined;
    if (this.isPeerDelegationActivityRecord(threadId)) return undefined;
    const session =
      this.sessionReadModel.get(threadId) ??
      this.options.eventStore?.readSessionByThread(threadId);
    if (!session) return undefined;
    if (session.status === 'closed' || session.status === 'dead') {
      return undefined;
    }
    const adapter = this.options.adapterRegistry.get(session.provider);
    if (!adapter) return undefined;
    // #484 phase A follow-up: ENGINE START is itself a provider effect for
    // ACP/Codex/plugin engines, not harmless runtime allocation — spawning
    // one for a portable session no current offer authorizes is the exact
    // wrong-resource execution the effect guards exist to prevent. A thread
    // whose persisted binding carries portable consent materializes ONLY
    // under a fully validated fresh admission: the admitted coordinate is
    // OWNED before the recheck await, the recheck runs adjacent to the
    // spawn, and the dormant row answers for the admitted association
    // (thread + exact cwd + required consent identity + stated project).
    // Without admission the spawn refuses BEFORE any adapter start/adopt/
    // process spawn. The refusal retains the persisted record and
    // resumeCursor untouched — the session stays dormant and re-routable,
    // never quarantined or closed. Ordinary retained Project authority is
    // checked separately at the provider start inside recovery preparation.
    const recoveredAdmitted = receiverAdmission?.admitted
      ? { ...receiverAdmission.admitted }
      : undefined;
    if (recoveredAdmitted && receiverAdmission) {
      await raceWithSignal(receiverAdmission.recheck(), start.signal);
      throwIfAborted(start.signal);
      verifyReceiverTurnEffect(
        recoveredAdmitted,
        { threadId: session.threadId, cwd: session.cwd },
        this.latestStartedMetadataOfThread(threadId),
        this.persistedPortableConsentOfThread(threadId),
      );
    } else {
      const unadmittedConsent = this.persistedPortableConsentOfThread(threadId);
      if (unadmittedConsent)
        throw portableRefusalForUnadmittedThread(unadmittedConsent);
    }
    const tenantExecutionContext =
      this.sessionAuthz.tenantContextFor(threadId) ??
      session.tenantExecutionContext;
    const started = await startRecoveredOrchestrationSession({
      session,
      adapter,
      ...(tenantExecutionContext ? { tenantExecutionContext } : {}),
      options: this.recoveredSessionStartOptions(
        admission,
        start,
        receiverAdmission
          ? {
              recheck: () => receiverAdmission.recheck(),
              admitted: recoveredAdmitted,
            }
          : undefined,
      ),
    });
    if (started.engineContextStartedFresh) {
      this.retireServerLogReads(threadId);
      this.engineContextStartedFreshThreads.add(threadId);
    }
    return adapter;
  }

  /**
   * archive#3476: a thread this process knows about but holds no engine for.
   * The commands that do not need an engine (stop, interrupt, steer) read
   * this instead of materialising one just to tear it down.
   */
  private isDormantSessionThread(threadId: string): boolean {
    if (this.sessionAdapters.has(threadId)) return false;
    // archive#3493 residual 1: an engine is starting for this thread RIGHT
    // NOW. `sessionAdapters` is bound only after `adapter.startSession`
    // resolves (trackStartedSession), so for the whole start latency the
    // thread looks engine-free — and the engine-free branches would report
    // success while an engine comes up behind them. Mid-materialisation is
    // not dormant. Where each not-dormant command then lands differs by
    // intent: Stop awaits the start (bounded) and tears the engine down;
    // interrupt falls into the pending-cancel path, because cancel-intent
    // meaningfully applies to whatever turn starts next; steer hard-errors,
    // because a steer's additive input targets one SPECIFIC active turn and
    // queuing it against a turn that does not exist yet has no defensible
    // semantics.
    if (this.materializingSessions.has(threadId)) return false;
    const session =
      this.sessionReadModel.get(threadId) ??
      this.options.eventStore?.readSessionByThread(threadId);
    if (!session) return false;
    // A terminal row is NOT dormant — it is over. Recovery never restores it,
    // and the engine-free branches must not treat it as one: the stop branch
    // writes `status: 'ready'`, which on a `closed`/`dead` row would resurrect
    // a conversation the engine or the user already ended. These keep the
    // historical "No provider session found for thread" throw.
    return session.status !== 'closed' && session.status !== 'dead';
  }

  /**
   * archive#895 wave B (decided ambiguity A5): the latest persisted `session.started`
   * event's metadata for a thread, with the reserved
   * server-owned receipts stripped before reuse (they are facts from the
   * PREVIOUS start, not inputs to re-resolve). Re-resolves fresh via `resolveSessionAgent` rather than
   * trusting the stale receipt. `undefined` when no `session.started` event
   * survives for this thread (recovery still proceeds; ACP falls back to
   * its resume cursor's connectionId).
   */
  /** The configured local owner can supply native prompt history across Session boundaries. */
  supportsNativeMemoryContinuity(): boolean {
    return this.options.eventStore !== undefined;
  }

  async readPreparedTurnIntent(
    threadId: string,
    invocationId: string,
    authority: SessionReadAuthority,
  ): Promise<PreparedTurnIntentView | null> {
    this.initialize();
    if (
      !isSessionReadAuthority(authority) ||
      !this.sessionAuthz.canReadSession(threadId, authority)
    )
      return null;
    const stored = this.options.eventStore?.readPreparedTurnIntent(
      threadId,
      invocationId,
    );
    if (!stored || !this.sessionAuthz.canReadSession(threadId, authority))
      return null;
    return {
      invocationId,
      threadId,
      clientTurnId: stored.capture.clientTurnId,
      inputDigest: stored.capture.intent.inputDigest,
      intentDigest: stored.capture.intent.intentDigest,
      state: stored.state,
      input: stored.capture.input,
    };
  }

  private preparedTurnBinding(threadId: string): Record<string, unknown> {
    const session =
      this.options.eventStore?.readSessionByThread(threadId) ??
      this.sessionReadModel.get(threadId);
    if (!session) throw new Error('Prepared turn input is unavailable.');
    const metadata = this.readLatestSessionStartMetadata(threadId);
    const start = this.options.eventStore?.latestEventByMethod(
      threadId,
      'session.started',
    )?.payload;
    const nativeBindingKey =
      start?.method === 'session.started'
        ? start.metadata?.nativeResumeBindingKey
        : undefined;
    const liveBinding = this.options.adapterRegistry
      .get(session.provider)
      ?.preparedTurnBinding?.(threadId);
    const nativeIdentityKey =
      this.options.eventStore?.nativeSessionBindingIdentity(threadId);
    const restriction = this.toolRestrictions.get(threadId)?.restriction;
    return {
      ...(restriction
        ? { toolRestrictionGeneration: restriction.generation }
        : {}),
      ...(nativeIdentityKey !== undefined ? { nativeIdentityKey } : {}),
      provider: session.provider,
      resumeCursor: session.resumeCursor ?? null,
      cwd: session.cwd ?? null,
      environmentId: metadata?.environmentId ?? null,
      nativeBindingKey: liveBinding?.bindingKey ?? nativeBindingKey ?? null,
      liveBinding: liveBinding ?? null,
      connectionId: metadata?.connectionId ?? null,
      agentId: metadata?.agentSlug ?? null,
    };
  }

  /** Explicit replay of never-begun retained bytes; dormant engines require their own start protocol. */
  async resumePreparedTurnIntent(
    threadId: string,
    invocationId: string,
    authority: SessionReadAuthority,
  ): Promise<ProviderTurnStartResult> {
    const unavailable = () => new Error('Prepared turn input is unavailable.');
    const authorized = () =>
      isSessionReadAuthority(authority) &&
      this.sessionAuthz.canReadSession(threadId, authority) &&
      !this.quarantinedThreads.has(threadId) &&
      !this.isReadOnlyAttachedSession(threadId);
    this.initialize();
    if (!authorized()) throw unavailable();
    const stored = this.options.eventStore?.readPreparedTurnIntent(
      threadId,
      invocationId,
    );
    if (
      stored?.state !== 'prepared' ||
      typeof stored.capture.resumeGuard.binding.toolRestrictionGeneration ===
        'string' ||
      stored.capture.resumeGuard.requiresFreshCompanions ||
      stored.capture.adapterInput.confinement === 'host' ||
      stored.capture.adapterInput.reviewIsolation ||
      typeof stored.capture.resumeGuard.binding.nativeBindingKey !== 'string' ||
      !/^[a-f0-9]{64}$/.test(
        stored.capture.resumeGuard.binding.nativeBindingKey,
      ) ||
      stored.capture.resumeGuard.binding.resumeCursor === null ||
      stored.capture.resumeGuard.binding.liveBinding === null ||
      !samePreparedValue(
        stored.capture.resumeGuard.binding,
        this.preparedTurnBinding(threadId),
      )
    )
      throw unavailable();
    this.assertTurnAdmitted(threadId);
    const provider =
      this.options.eventStore?.readSessionByThread(threadId)?.provider;
    const adapter = provider && this.options.adapterRegistry.get(provider);
    if (!adapter || !(await adapter.hasSession(threadId)) || !authorized())
      throw unavailable();
    const live = (await adapter.listSessions()).find(
      (session) => session.threadId === threadId,
    );
    if (
      !live ||
      live.status === 'closed' ||
      live.status === 'dead' ||
      !samePreparedValue(
        live.resumeCursor ?? null,
        stored.capture.resumeGuard.binding.resumeCursor,
      ) ||
      !authorized()
    )
      throw unavailable();
    const posture = this.approvalPosture.decision(threadId);
    if (posture?.approvalMode === 'connection-default') throw unavailable();
    const confinement = this.approvalPosture.standingConfinement(
      threadId,
      this.readStartConfinementStamp(threadId),
    );
    const current = () => {
      try {
        this.assertTurnAdmitted(threadId);
        return (
          authorized() &&
          this.isAdapterCurrent(adapter) &&
          this.approvalPosture.decision(threadId)?.sequence ===
            posture?.sequence &&
          this.approvalPosture.standingConfinement(
            threadId,
            this.readStartConfinementStamp(threadId),
          ) === confinement &&
          samePreparedValue(
            stored.capture.resumeGuard.binding,
            this.preparedTurnBinding(threadId),
          )
        );
      } catch {
        return false;
      }
    };
    const freshOptions = await this.replayModelOptionsWithPosture(
      threadId,
      adapter.provider,
      stored.capture.adapterInput.modelOptions,
    );
    if (
      !samePreparedValue(
        freshOptions ?? null,
        stored.capture.adapterInput.modelOptions ?? null,
      ) ||
      !current()
    )
      throw unavailable();
    const cwd = this.options.eventStore?.readSessionByThread(threadId)?.cwd;
    const workspace = cwd
      ? await resolveWorkspaceIdentity(cwd, 'local')
      : undefined;
    return this.sessionExecutionCoordinator.runPreparedTurnStart(
      threadId,
      async () => {
        if (!current()) throw unavailable();
        await this.assertMandatoryTaskContextAtProviderTurn(threadId);
        if (!current()) throw unavailable();
        this.assertActivationAccess(
          threadId,
          stored.capture.adapterInput.clientTurnId ?? '',
        );
        this.assertForkContextAtProviderTurn(stored.capture.adapterInput);
        const owned = this.sessionStartBoundaries.resumePrepared?.(
          stored.capture,
          new Date().toISOString(),
          current,
        );
        if (owned?.kind !== 'owner') throw unavailable();
        const begun = owned.claim.beginInvocation(new Date().toISOString());
        if (begun.kind !== 'applied') {
          owned.turnClaim?.retain();
          throw unavailable();
        }
        this.sessionExecutionCoordinator.markTurnBegun(
          threadId,
          stored.capture.intent.invocationId,
        );
        setWorkloadTurnActive(threadId, true);
        try {
          const result = await runEngineOutsideStationServerScope(() =>
            this.sendTurnToAdapter(
              adapter,
              stored.capture.adapterInput,
              this.assertTurnAdmitted(threadId),
            ),
          );
          if (
            owned.claim.accepted(result.turnId, new Date().toISOString())
              .kind !== 'applied'
          )
            throw unavailable();
          owned.turnClaim?.resolve(result.turnId);
          this.sessionExecutionCoordinator.markTurnAccepted(
            threadId,
            result.turnId,
            stored.capture.intent.invocationId,
          );
          return result;
        } catch (error) {
          if (
            error instanceof SendTurnRefusedError &&
            owned.claim.recordDefinitiveRefusal
          ) {
            owned.turnClaim?.retain();
            const settled = owned.claim.recordDefinitiveRefusal(
              new Date().toISOString(),
            );
            if (settled.kind === 'applied') {
              this.sessionExecutionCoordinator.settleInvocation(
                threadId,
                stored.capture.intent.invocationId,
              );
              setWorkloadTurnActive(
                threadId,
                this.sessionExecutionCoordinator.hasActiveTurn(threadId),
              );
              throw error;
            }
            throw new SessionTurnStartIndeterminateError();
          }
          owned.claim.indeterminate(new Date().toISOString());
          owned.turnClaim?.retain();
          throw new SessionTurnStartIndeterminateError();
        }
      },
      workspace && workspace.kind !== 'remote' ? workspace.key : undefined,
    );
  }

  private async captureNativeMemoryHistory(
    threadId: string,
    authority: SessionReadAuthority,
    generationIsCurrent: () => boolean,
  ): Promise<NativeMemoryHistoryCompanion> {
    const store = this.options.eventStore;
    if (!store || !isSessionReadAuthority(authority))
      throw new NativeMemoryContinuityUnavailableError();
    const projectIdentity = (
      detail: OrchestrationSessionDetail | null,
    ): NativeMemorySessionIdentity | null => {
      if (!detail) return null;
      const { session } = detail;
      const id = session.threadId;
      const metadata = this.readLatestSessionStartMetadata(id, detail.events);
      return {
        sessionId: session.threadId,
        provider: session.provider,
        agentId: session.assignedAgentSlug,
        userId: this.sessionAuthz.sessionOwnerUserId(id),
        tenantId: session.tenantExecutionContext?.tenantId,
        projectSlug: session.projectSlug,
        cwd: session.cwd,
        environmentId: session.environmentId,
        connectionId:
          typeof metadata?.connectionId === 'string'
            ? metadata.connectionId
            : undefined,
        status: session.status,
        persistSession: session.persistSession,
      };
    };
    // Refresh adapter-owned state once at this request seam. Revalidating
    // each lineage leg must not enumerate every host Session or its full
    // transcript again; fresh point reads below still certify every check.
    await this.listSessions(INTERNAL_SESSION_READ_SCOPE);
    const readIdentity = async (id: string) => {
      const persisted = store.readSessionByThread(id);
      if (persisted)
        this.sessionAuthz.hydratePersistedTenantContexts([persisted]);
      const loaded = this.sessionReadModel.get(id);
      if (
        (!persisted && !loaded) ||
        !generationIsCurrent() ||
        !this.sessionAuthz.canReadSession(id, authority)
      )
        return null;
      const events = store
        .listSessionProjectionEvents(id)
        .map((event) => event.payload);
      const session = buildOrchestrationSessionSummary({
        readOwnedWork: this.readOwnedWork,
        readDurabilityProfile: this.durabilityProfileForProvider,
        persisted,
        loaded,
        events,
        turnProgress: this.turnProgress.read(id),
        engineStartWait: this.engineStartWaits.get(id)?.observation,
        readChildWork: this.readChildWork,
        answerability: this.observeAnswerability(
          id,
          (loaded ?? persisted)?.provider,
          new Date().toISOString(),
        ),
      });
      if (
        !generationIsCurrent() ||
        !this.sessionAuthz.canReadSession(id, authority)
      )
        return null;
      return projectIdentity({ session, events });
    };
    const current = await readIdentity(threadId);
    if (current?.provider !== 'station-agent' || !current.agentId)
      throw new NativeMemoryContinuityUnavailableError();
    const allowMissingCurrentRecord =
      store.latestEventByMethod(threadId, 'turn.started') === undefined;
    const binding = await captureNativeMemoryContinuity(
      {
        currentSessionId: threadId,
        scope: {
          ...current,
          provider: 'station-agent',
          agentId: current.agentId,
        },
      },
      {
        conversationForSession: (id) => store.conversationForSession(id),
        conversationSessions: (id) => store.conversationSessions(id),
        contextBoundaryForSuccessor: (id) =>
          store.conversationContextBoundaryForSuccessor(id),
        readSession: readIdentity,
        isAuthorityCurrent: () =>
          generationIsCurrent() &&
          this.sessionAuthz.canReadSession(threadId, authority),
      },
    );
    return createNativeMemoryHistoryCompanion({
      binding,
      taskBriefBounded: Boolean(
        store.readProjectTaskRoomExecutionBinding(threadId) &&
          this.firstStartedMetadataOfThread(threadId)?.[
            TASK_BRIEF_METADATA_KEY
          ],
      ),
      allowMissingCurrentRecord,
      readCanonicalSession: async (id) => {
        if (!this.sessionAuthz.canReadSession(id, authority))
          throw new NativeMemoryContinuityUnavailableError();
        return this.readSessionMessages(id, authority).flatMap((message) => {
          if (message.role !== 'user' && message.role !== 'assistant')
            return [];
          const parts = message.parts.flatMap((part) =>
            typeof part.text === 'string' && !part.runtimeError
              ? [{ type: 'text' as const, text: part.text }]
              : [],
          );
          return parts.length
            ? [
                {
                  id: `native-prefix:${id}:${message.id}`,
                  role: message.role,
                  parts,
                  ...(message.metadata?.timestamp !== undefined
                    ? { metadata: { timestamp: message.metadata.timestamp } }
                    : {}),
                },
              ]
            : [];
        });
      },
    });
  }

  /**
   * The native resume binding key the session's latest start recorded on its
   * `session.started` (a reserved key `readLatestSessionStartMetadata`
   * strips), for a restart that resumes the same native session.
   */
  private readRecordedNativeResumeBindingKey(
    threadId: string,
  ): string | undefined {
    const start = this.options.eventStore?.latestEventByMethod(
      threadId,
      'session.started',
    )?.payload;
    const key =
      start?.method === 'session.started'
        ? start.metadata?.[NATIVE_RESUME_BINDING_METADATA_KEY]
        : undefined;
    return typeof key === 'string' && key.length > 0 ? key : undefined;
  }

  private readLatestSessionStartMetadata(
    threadId: string,
    snapshot?: readonly CanonicalRuntimeEvent[],
  ): Record<string, unknown> | undefined {
    let payload: CanonicalRuntimeEvent | undefined;
    if (snapshot) {
      for (let index = snapshot.length - 1; index >= 0; index -= 1) {
        const candidate = snapshot[index];
        if (
          candidate?.threadId === threadId &&
          candidate.method === 'session.started'
        ) {
          payload = candidate;
          break;
        }
      }
    } else {
      payload = this.options.eventStore?.latestEventByMethod(
        threadId,
        'session.started',
      )?.payload;
    }
    const metadata = (
      payload as { metadata?: Record<string, unknown> } | undefined
    )?.metadata;
    if (!metadata) return undefined;
    const kept = stripReservedOrchestrationMetadata(metadata);
    // What starts this Session again must know it too, or its engine would
    // load what is private to the owner after a restart.
    return this.readByOthers(threadId)
      ? { ...kept, [READ_BY_OTHERS_METADATA_KEY]: true }
      : kept;
  }

  private async withListedSessions<T extends unknown[]>(
    authority: SessionReadScope,
    build: (
      sessions: ProviderSession[],
      canRead: (threadId: string) => boolean,
      pass?: ListingPass,
    ) => T | PendingProjection,
    signal?: AbortSignal,
  ): Promise<T> {
    const store = this.options.eventStore;
    if (!store) {
      const result = build([], (id) =>
        this.sessionAuthz.canReadSession(id, authority),
      );
      if (Array.isArray(result)) return result;
      throw new Error('Cannot read projections without an event store');
    }
    const listing: ListingPass = { deadline: performance.now() + 10_000 };
    for (;;) {
      // Recheck aliases and authorization after every asynchronous boundary.
      // Never use the previous thread selection to construct the response.
      const result = await this.sessionAuthz.withSessionInventory(
        authority,
        (sessions, canRead) => {
          const current = this.evictCollidingAttachedAliases(sessions);
          return current ? build(current, canRead, listing) : undefined;
        },
        signal,
        listing,
      );
      if (Array.isArray(result)) return result;
      // Always validate an arrived snapshot. Only alias eviction can require
      // another pass without a projection request.
      if (result) listing.projection = await result.waitForProjection;
      else if (performance.now() >= listing.deadline)
        throw new Error('Session listing took too long');
    }
  }

  private evictCollidingAttachedAliases(
    inventory?: ProviderSession[],
  ): ProviderSession[] | undefined {
    const eventStore = this.options.eventStore;
    if (!eventStore) return;
    const persisted = inventory ?? eventStore.readSessions();
    const ownedIdentities = new Map<
      string,
      NonNullable<ReturnType<typeof providerNativeSessionIdentity>>[]
    >();
    const rememberOwnedCursor = (provider: EngineId, resumeCursor: unknown) => {
      const identity = providerNativeSessionIdentity(
        this.options.adapterRegistry.get(provider),
        resumeCursor,
      );
      if (!identity) return;
      const key = JSON.stringify([provider, identity.sessionId]);
      const identities = ownedIdentities.get(key) ?? [];
      identities.push(identity);
      ownedIdentities.set(key, identities);
    };
    for (const session of persisted) {
      if (session.controlMode !== 'read-only-attached') {
        rememberOwnedCursor(session.provider, session.resumeCursor);
      }
    }
    for (const reservation of this.adoptionLedger?.reservations() ?? []) {
      if (reservation.providerResumeCursor !== undefined) {
        rememberOwnedCursor(
          reservation.provider,
          reservation.providerResumeCursor,
        );
      }
    }
    const aliases = new Map(
      [...persisted, ...this.sessionReadModel.values()]
        .filter((session) => session.controlMode === 'read-only-attached')
        .map((session) => [session.threadId, session]),
    );
    let evicted = false;
    for (const alias of aliases.values()) {
      const externalId = alias.attachedSource?.externalSessionId;
      const candidates = externalId
        ? ownedIdentities.get(JSON.stringify([alias.provider, externalId]))
        : undefined;
      if (
        !externalId ||
        !candidates?.some((identity) =>
          nativeSessionIdentityMatchesSource(
            identity,
            externalId,
            alias.attachedSource?.affinity,
          ),
        )
      ) {
        continue;
      }
      this.forgetThreadState(alias.threadId, { ownerCache: true });
      eventStore.deleteThread(alias.threadId);
      evicted = true;
    }
    // A deletion can cascade to other rows or notify commit observers.
    return evicted ? undefined : persisted;
  }
}

/**
 * SQLITE_BUSY (errcode 5) or its message, matching the detection the
 * migration retry helper uses (003-orchestration-events.ts). node:sqlite
 * carries the numeric code on `errcode`; the message check covers wrapped
 * errors that only preserved the text.
 */
function isSqliteContentionError(error: unknown): boolean {
  if ((error as { errcode?: unknown })?.errcode === 5) return true;
  return (
    error instanceof Error &&
    /SQLITE_BUSY|database is locked/i.test(error.message)
  );
}

/** Removes server execution authority from every public session response. */
function publicProviderSession(session: ProviderSession): ProviderSession {
  const { tenantExecutionContext: _tenantExecutionContext, ...publicSession } =
    session;
  return publicSession;
}

function bucketCount(count: number): string {
  if (count === 0) return '0';
  if (count <= 5) return '1_5';
  if (count <= 20) return '6_20';
  return '21_plus';
}

export { messageSearchExcerpt } from './session-transcript-reads.js';

/**
 * #1796: the actor a `host` stamp names as its grantor: a device or the
 * operator, from a server-derived client origin (or a stored stamp read
 * back). Anything else records no grantor.
 */
function confinementGrantor(
  origin: { actor?: unknown } | undefined,
): ClientOriginActor | undefined {
  const actor = origin?.actor as
    | { kind?: unknown; deviceId?: unknown }
    | undefined;
  if (actor?.kind === 'operator') return { kind: 'operator' };
  if (
    actor?.kind === 'device' &&
    typeof actor.deviceId === 'string' &&
    actor.deviceId
  )
    return { kind: 'device', deviceId: actor.deviceId };
  return undefined;
}

/** #1796: how many unattributed live `host` sessions a revocation lists. */
const UNATTRIBUTED_HOST_START_LIMIT = 50;

/** #1796: refuse a start whose full-access grant names no grantor. */
function assertAttributedFullAccessGrant(grant: unknown): void {
  if (isFullAccessGrant(grant) && !fullAccessGrantor(grant))
    throw new UnattributedFullAccessGrantError();
}

/** #1796: an adoption's confinement stamp and grantor, from its grant. */
function adoptionConfinement(grant: unknown): AdoptionConfinement {
  if (!isFullAccessGrant(grant)) return { stamp: 'workspace' };
  assertAttributedFullAccessGrant(grant);
  const grantor = fullAccessGrantor(grant);
  return grantor ? { stamp: 'host', grantor } : { stamp: 'workspace' };
}

/**
 * `sessionGrantAll` on a request offers "Allow everything for this session".
 * Only an adapter that honours `sessionGrantScope: 'all'` may set it; from
 * any other (whose payload may carry an engine's raw params) it is removed
 * before the event is stored, so no surface offers a grant the adapter would
 * narrow to the per-tool one.
 */
function withDeclaredApprovalLimits(
  adapter: ProviderAdapterShape,
  event: CanonicalRuntimeEvent,
  logger: { warn(message: string, meta?: Record<string, unknown>): void },
): CanonicalRuntimeEvent {
  if (event.method !== 'request.opened') return event;
  if (event.approvalOrigin !== undefined) {
    const { approvalOrigin: _adapterOrigin, ...opening } = event;
    event = opening;
  }
  const declared = adapter.metadata.approvalDecisions;
  const offered = event.payload;
  const stripAll =
    offered?.sessionGrantAll === true &&
    !adapter.metadata.sessionGrantScopes?.includes('all');
  if (!stripAll && (!declared || (declared.once && declared.session)))
    return event;
  const payload = { ...offered };
  if (declared && !declared.once) payload.approvalOnceUnavailable = true;
  if (declared && !declared.session) payload.singleCallApproval = true;
  if (stripAll) {
    delete payload.sessionGrantAll;
    logger.warn(
      'Ignored a session-wide grant offer from an adapter without it',
      {
        provider: adapter.provider,
        threadId: event.threadId,
      },
    );
  }
  return { ...event, payload };
}
