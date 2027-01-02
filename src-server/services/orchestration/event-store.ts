import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import type { SQLOutputValue, StatementSync } from 'node:sqlite';
import { getCallSites, isDeepStrictEqual } from 'node:util';
import {
  awaitTurnResolution,
  createPreparedTurnClaim,
  createTurnDeduplicator,
  resolveKernelLimits,
  type TurnDeduplicator,
  TurnIdempotencyStore,
} from '@kontourai/monument';
import {
  createRecoveryLedger,
  createSqliteRecoveryStorage,
  type RecoveryLedgerProcessIdentity,
  type RecoveryOwner,
  type RecoveryStoragePort,
  releaseRecoveryLedgerOwner,
} from '@kontourai/monument/recovery';
import {
  isProviderTurnBoundary,
  ORCHESTRATION_SHUTDOWN_EXIT_REASON,
  releaseSessionTurnBoundaryOwner,
  type SessionTurnBoundaryRecord,
  SHUTDOWN_RETAINED_BOUNDARIES,
} from '@kontourai/monument/session-boundary';
import {
  openSqliteKernelStorage,
  type SqliteKernelStorage,
} from '@kontourai/monument/sqlite';
import { isSupportedAgentIconToken } from '@kontourai/station-contracts/agent';
import type { StagedAttachmentReference } from '@kontourai/station-contracts/attachment-staging';
import { ATTENTION_REQUEST_MAX_BYTES } from '@kontourai/station-contracts/attention';
import {
  CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_ATTACHMENT_MAX_COUNT,
  CHAT_ATTACHMENT_MAX_DATA_URL_LENGTH,
  CHAT_ATTACHMENT_MAX_NAME_LENGTH,
  CHAT_ATTACHMENT_MAX_SESSION_ENCODED_BYTES,
  CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
  type PersistedChatAttachment,
  parseChatAttachmentDataUrl,
  sniffChatImageMimeType,
  validateChatAttachments,
  validatePersistedChatAttachmentDescriptor,
} from '@kontourai/station-contracts/chat-attachment';
import {
  type ClientOriginActor,
  type ClientOriginSender,
  clientOriginSender,
  isClientOrigin,
  storableClientOrigin,
} from '@kontourai/station-contracts/client-origin';
import type {
  ConnectionRecoveryIntent,
  ConnectionRecoveryOutcomeReason,
  ConnectionRecoveryProjection,
} from '@kontourai/station-contracts/connection-recovery';
import { isLowContentPrompt } from '@kontourai/station-contracts/conversation-title';
import { appearanceProposalReferenceOfEvent } from '@kontourai/station-contracts/custom-appearance';
import { parseMcpToolRef } from '@kontourai/station-contracts/layout';
import { parseLearningContextContributions } from '@kontourai/station-contracts/learning-review';
import {
  CONVERSATION_FORK_REFUSAL_CODES,
  CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE,
  type ConversationForkProvenance,
  type ConversationHandoffProjection,
  type InterruptTurnResult,
  type OrchestrationCommandReceipt,
  type OrchestrationSessionEventWindow,
  type OwnedSessionActivity,
  type RuntimeEventElisionReason,
  type SteerTurnResult,
} from '@kontourai/station-contracts/orchestration';
import {
  ATTACHMENT_DISK_LOW_CODE,
  ATTACHMENT_LIMIT_REACHED_CODE,
  CLIENT_ORIGIN_STANDING_METADATA_KEY,
  type ProviderSession,
  SESSION_AGENT_DISPLAY_NAME_MAX_LENGTH,
  SESSION_AGENT_DISPLAY_NAME_METADATA_KEY,
  SESSION_AGENT_ICON_METADATA_KEY,
  TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { RunSummary } from '@kontourai/station-contracts/runs';
import {
  collectRuntimeEventContentRefs,
  isRuntimeEventContentDigest,
  isRuntimeEventContentRef,
  type RuntimeEventContentBody,
  resolveRuntimeEventContent,
  runtimeEventContentForDisplay,
} from '@kontourai/station-contracts/runtime-event-content';
import {
  type CanonicalRuntimeEvent,
  isProviderTriggeredTurn,
  PROVIDER_TURN_TRIGGER,
  TURN_DISPATCH_ORIGINS,
  type TurnDispatchOrigin,
  type TurnObservationLoss,
  turnDispatchOrigin,
} from '@kontourai/station-contracts/runtime-events';
import { isSessionLifecycleStateAtRest } from '@kontourai/station-contracts/session-lifecycle';
import {
  parseSessionWorkItemAssociation,
  type SessionWorkItemAssociation,
} from '@kontourai/station-contracts/session-work-item';
import {
  parseStationControlRefusal,
  stationControlToolName,
} from '@kontourai/station-contracts/station-control-refusal';
import { parseTenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type { TurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import type {
  UsageInvalidationPage,
  UsageTerminalFact,
} from '@kontourai/station-contracts/usage-export';
import { isAuthoredInputContent } from '@kontourai/station-shared/authored-input';
import {
  CLAUDE_TRANSCRIPT_NAMESPACE,
  claudeTaskNotification,
} from '@kontourai/station-shared/extension-transcript-markers';
import { htmlReplyReference } from '@kontourai/station-shared/html-reply-document';
import { isSuccessfulMcpResult } from '@kontourai/station-shared/mcp-app-result';
import {
  exactProcessIdentity,
  probeExactProcessIdentity,
} from '@kontourai/station-shared/process-identity';
import { createStandingUnresolvedCompletionProjection } from '@kontourai/station-shared/runtime-event-projection';
import {
  corruptionMarkerFromError,
  recordCorruptionObserved,
} from '@kontourai/station-shared/sqlite-corruption-marker';
import { watchForSqliteCorruption } from '@kontourai/station-shared/sqlite-corruption-watch';
import { explicitCorruption } from '@kontourai/station-shared/sqlite-integrity';
import {
  CumulativeCostSegments,
  isUsableCost,
  NATIVE_SESSION_RESUMED_METADATA_KEY,
  providerCostScope,
  providerUsageScope,
} from '@kontourai/station-shared/usage-fold';
import { z } from 'zod';
import { CHAT_INPUT_MAX_CHARS } from '../../../src-shared/chat-input-limits.js';
import {
  canonicalPersistedRequestId,
  ensureCredentialApplicationCommitPendingIndex,
  ensureNativeInvocationRunColumns,
  ensureOrchestrationAdoptionColumns,
  ensureOrchestrationBoundaryPurpose,
  ensureOrchestrationEventStoreColumns,
  ensureOrchestrationRecoverySettlementColumns,
  ensureOrchestrationSessionStateColumns,
  ensureOrchestrationTurnDedupColumns,
  ensureVoiceTurnRunColumns,
  upgradeOrchestrationSchema,
  WORKTREE_START_PREDICATE,
  WORKTREE_START_SCOPE,
} from '../../domain/migrations/003-orchestration-events.js';
import { OPERATIONAL_EVENT_OUTBOX_MIGRATION } from '../../domain/migrations/004-operational-events.js';
import { REVISION_EVIDENCE_RECEIPTS_MIGRATION } from '../../domain/migrations/007-revision-evidence-receipts.js';
import { PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION } from '../../domain/migrations/008-project-task-room-revision-publication.js';
import { ensureProjectTaskRoomRevisionAttributionColumn } from '../../domain/migrations/009-project-task-room-revision-attribution.js';
import {
  CONVERSATION_HANDOFF_MIGRATION,
  ensureConversationHandoffContextSeedColumn,
  ensureConversationHandoffExecutionAgentColumn,
  ensureConversationHandoffMessageDigestColumn,
  ensureConversationHandoffNativeReturnColumn,
} from '../../domain/migrations/011-conversation-handoffs.js';
import {
  CONVERSATION_CONTEXT_BOUNDARY_MIGRATION,
  ensureConversationContextBoundaryColumns,
} from '../../domain/migrations/012-conversation-context-boundaries.js';
import { SESSION_WORK_ITEM_ASSOCIATIONS_MIGRATION } from '../../domain/migrations/013-session-work-items.js';
import { ensureTurnBoundarySequenceFence } from '../../domain/migrations/014-turn-boundary-sequence-fence.js';
import { migrateSessionParentMentions } from '../../domain/migrations/016-session-parent-mentions.js';
import { ensurePreparedTurnIntents } from '../../domain/migrations/017-prepared-turn-intents.js';
import { ensureInvocationTerminalRetirement } from '../../domain/migrations/018-invocation-terminal-retirement.js';
import {
  assertPositiveTurnStartIndex,
  ensurePositiveTurnStartIndex,
  POSITIVE_TURN_START_INDEX,
  POSITIVE_TURN_START_SQL,
} from '../../domain/migrations/019-positive-turn-start-index.js';
import { CONVERSATION_FORK_CONTEXT_MIGRATION } from '../../domain/migrations/020-conversation-fork-context.js';
import { TASK_MEMORY_MIGRATION } from '../../domain/migrations/020-task-memory.js';
import { CONVERSATION_START_CONTEXT_MIGRATION } from '../../domain/migrations/021-conversation-start-context.js';
import { TASK_LEARNING_DISMISSALS_MIGRATION } from '../../domain/migrations/021-task-learning-dismissals.js';
import { TASK_LEARNING_PROMOTIONS_MIGRATION } from '../../domain/migrations/022-task-learning-promotions.js';
import { TASK_REVIEW_MIGRATION } from '../../domain/migrations/023-task-review.js';
import {
  ensureUsageExportInvalidations,
  USAGE_EXPORT_JOURNAL_MARKER,
} from '../../domain/migrations/023-usage-export-invalidations.js';
import { CONVERSATION_NATIVE_FORK_EFFECT_MIGRATION } from '../../domain/migrations/024-conversation-native-fork-effect.js';
import {
  EVENT_CONTENT_MIGRATION,
  EVENT_CONTENT_ORPHAN_SWEEP,
} from '../../domain/migrations/024-event-content.js';
import { ensureProjectTaskRoomRevisionFreezeColumn } from '../../domain/migrations/024-project-task-room-revision-freeze.js';
import { ensureConversationHistoryTitleSourceColumn } from '../../domain/migrations/025-conversation-history-title-source.js';
import { migrateContextSummaryBoundaries } from '../../domain/migrations/026-context-summary-boundaries.js';
import { TASK_WRITE_BACK_MIGRATION } from '../../domain/migrations/026-task-write-back.js';
import {
  ensureWorktreeOutputSettlementOwnerColumn,
  WORKTREE_OUTPUT_SETTLEMENTS_MIGRATION,
} from '../../domain/migrations/029-worktree-output-settlements.js';
import { USAGE_PROJECTION_CACHE_MIGRATION } from '../../domain/migrations/030-usage-projection-cache.js';
import { ensureConversationForkContextRelationColumn } from '../../domain/migrations/031-conversation-fork-context-relation.js';
import { ensureRunnerCapacity } from '../../domain/migrations/033-runner-capacity.js';
import { SHARED_COMPUTE_GENERATIONS_MIGRATION } from '../../domain/migrations/033-shared-compute-generations.js';
import { CONVERSATION_NAMES_MIGRATION } from '../../domain/migrations/034-conversation-names.js';
import { RECORDED_CHANGES_MIGRATION } from '../../domain/migrations/035-recorded-changes.js';
import {
  type CanonicalProposedChangeLookup,
  type RevisionAttributionAuthority,
  RevisionEvidenceModule,
} from '../../domain/revision-bound-evidence.js';
import { ClientTurnInputConflictError } from '../../providers/adapter-shape.js';
import { NATIVE_TURN_IDENTITY_METADATA_KEY } from '../../providers/adapters/native-resume-binding.js';
import { appendToolOutputNote } from '../../providers/tool-output-projection.js';
import type { NativeOutputTerminalAdmission } from '../../runtime/native-output-declaration.js';
import {
  attachmentBytesStripped,
  conversationSessionLineageMutations,
  eventContentBytesSpilled,
  eventContentOrphansSwept,
  eventContentValuesSpilled,
  orchestrationEventPersistDuration,
  orchestrationEventsPersisted,
  orchestrationEventWindowElisions,
  orchestrationStoreCorruptionObserved,
} from '../../telemetry/metrics.js';
import {
  emptyWriteAhead,
  overwriteDeletedText,
} from '../../utils/erase-rows.js';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import {
  applyWalJournalMode,
  isSqliteContentionError,
  restoreFixtureSynchronousMode,
} from '../../utils/sqlite-wal.js';
import { beginSyncWork, endSyncWork } from '../../utils/sync-work-timing.js';
import { publicAgentIdFromRuntimeKey } from '../agents/runtime-agent-identity.js';
import {
  type AutomationProposalStore,
  createSqliteAutomationProposalStore,
} from '../automation/automation-proposals.js';
import {
  type OperationalEventConsumer,
  type OperationalEventConsumerConfig,
  type OperationalEventConsumerOpenOutcome,
  openOperationalEventConsumer,
} from '../operational-events/operational-event-delivery.js';
import {
  createOperationalEventOutbox,
  type OperationalEventNotificationAdapter,
  type OperationalEventPublisher,
  type OperationalEventReader,
} from '../operational-events/operational-event-outbox.js';
import {
  createOperationalEventSubscriptionRegistry,
  type OperationalEventSubscriptionAuthorizer,
  type OperationalEventSubscriptionCloseOutcome,
  type OperationalEventSubscriptionRegistry,
} from '../operational-events/operational-event-subscriptions.js';
import { createSqliteOperationalEventDeliveryCoordinator } from '../operational-events/sqlite-operational-event-delivery.js';
import { createSqliteOperationalEventCoordinator } from '../operational-events/sqlite-operational-event-outbox.js';
import {
  createPackageMcpAdmissionJournal as composePackageMcpAdmissionJournal,
  PACKAGE_MCP_ADMISSION_SCHEMA,
  type PackageMcpAdmissionJournal,
} from '../plugins/package-mcp-admission.js';
import { currentPluginChangeHost } from '../plugins/plugin-change-host.js';
import { observePluginRetirementOwner } from '../plugins/plugin-retirement-owner.js';
import { registryReceiptMatchesAppliedPolicy } from '../plugins/registry-acquisition.js';
import {
  createRegistryTrustPolicyDecisions as composeRegistryTrustPolicyDecisions,
  REGISTRY_TRUST_POLICY_SCHEMA,
  type RegistryTrustPolicyDecisions,
} from '../plugins/registry-trust-policy.js';
import {
  createIsolatedTranscriptReads,
  type IsolatedTranscriptReads,
} from '../search/isolated-transcript-search.js';
import {
  type AdoptionLedger,
  createAdoptionLedger,
} from './adoption-ledger.js';
import {
  type AgentScheduleStore,
  createSqliteAgentScheduleStore,
} from './agent-schedule.js';
import { publishApprovalDecisions } from './approval-choices.js';
import {
  AttachmentBlobStore,
  AttachmentRefusedError,
  attachmentBlobRefFor,
  isAttachmentBlobRef,
} from './attachment-blob-store.js';
import {
  AUTOMATION_RULE_SESSION_STARTS_SCHEMA,
  type AutomationRuleSessionStart,
  clearAutomationRuleSessionStart,
  promoteAutomationRuleSession,
  readAutomationRuleSessionStart,
  readAutomationRuleSessionStartsSince,
  recordAutomationRuleSessionStart,
} from './automation-rule-session-starts.js';
import {
  backfillCascadeStopIntents,
  CANCELLATION_FENCE_SCHEMA,
  type CascadeSessionFacts,
  completeCascadeStop,
  deriveCascadeStopIntents,
  isCascadeStopSettled,
  readCascadeInterruptResult,
  readCascadeSessionFacts,
  recordCascadeStopIntent,
} from './cancellation-fence.js';
import {
  CANONICAL_TERMINAL_EVENT_SQL,
  canonicalTerminalOutcome,
  terminalEngineFamily,
} from './canonical-terminal-outcome.js';
import { ChatsLeftInIndexStore } from './chats-left-in-index.js';
import { hasRunningChildWorkFromHistory } from './child-work-history.js';
import { createSqliteContextCompactionStore } from './context-compaction.js';
import {
  ConversationContextBoundaryConflictError,
  type ConversationContextBoundaryMarker,
  type ConversationContextBoundaryModule,
  createConversationContextBoundaryModule,
} from './conversation-context-boundary-module.js';
import {
  type ConversationSeedWitness,
  createConversationSeedWitness,
  readConversationSeedWitness,
} from './conversation-context-seed-witness.js';
import {
  type ConversationDeletion,
  ConversationDeletionStore,
} from './conversation-deletion-store.js';
import {
  ConversationForkContextError,
  type ConversationForkContextReference,
  type ConversationForkContextSnapshot,
  decodeCommittedNativeForkCreation,
  type NativeForkCommitInput,
  type NativeForkCreationObservation,
  type NativeForkEffectClaim,
  type NativeForkEffectRecord,
  type NativeForkSourceSeal,
  nativeForkHash,
  nativeForkJson,
  readConversationForkContext,
  readNativeForkEffect,
} from './conversation-fork-context.js';
import {
  ConversationHandoffConflictError,
  type ConversationHandoffMarker,
  type ConversationHandoffModule,
  conversationHandoffClientTurnId,
  createConversationHandoffModule,
  readConversationContextSeedPin,
} from './conversation-handoff-module.js';
import {
  conversationHistoryTitleSource,
  type HistoryQuery,
  type HistorySelection,
  registerHistoryTitle,
} from './conversation-history-query.js';
import {
  type ArchiveProblem,
  CONVERSATION_RETENTION_SCHEMA,
  ConversationRetention,
  isDamagedDatabase,
} from './conversation-retention.js';
import {
  type ConversationSessionLineage,
  ConversationSessionLineageConflictError,
  type ConversationSessionLineageModule,
  ConversationSessionLineageStructureError,
  createConversationSessionLineageModule,
  isSameConversationSessionLineage,
} from './conversation-session-lineage.js';
import {
  ConversationStartContextError,
  readConversationStartSeedCarrier,
} from './conversation-start-context.js';
import { derivedConversationTitle } from './conversation-title.js';
import {
  type CoordinatorStore,
  createSqliteCoordinatorStore,
} from './coordinator-session.js';
import {
  type CopiedChat,
  CopiedChatsDeletionStore,
} from './copied-chats-deletion.js';
import {
  type CredentialApplicationHandle,
  createCredentialApplicationFactory,
} from './credential-application-ledger.js';
import {
  createSqliteDelegationResultStore,
  type DelegationResultStore,
  migrateDelegationResultSchema,
  writeTransaction,
} from './delegation-result-delivery.js';
import {
  MAX_EVENT_CONTENT_BYTES,
  MAX_EVENT_CONTENT_CONTAINER_ENTRIES,
  MAX_EVENT_CONTENT_DEPTH,
  type PlannedSpill,
  planEventContentSpill,
  withUnavailableContent,
} from './event-content-spill.js';
import { FlowAssignmentStore } from './flow-assignment-store.js';
import { createHtmlReplyPages } from './html-reply-pages.js';
import {
  createNativeInvocationRuns,
  type NativeInvocationRunReader,
  type NativeInvocationStarter,
  releaseNativeInvocationOwner,
} from './native-invocation-runs.js';
import { NATIVE_SESSION_OWNERSHIP_MIGRATION } from './native-session-ownership.js';
import {
  type ConversationDraftFacts,
  clientOriginIdentity,
  projectionFactKeysForEvent,
} from './orchestration-session-state.js';
import {
  backfillSessionOwnership,
  OWNERSHIP_TREE_SCHEMA,
  ownedDescendantsBottomUp,
  recordSessionOwnership,
  reserveOwnershipStart,
} from './ownership-tree.js';
import {
  createPeerDelegationAttemptStore,
  type PeerDelegationAttemptStore,
} from './peer-delegation-recovery.js';
import { decodeTurnIntent } from './prepared-turn-intent.js';
import { createSqliteProjectSupervisionStore } from './project-supervision.js';
import {
  PROJECT_TASK_ROOM_APPEND_RECEIPT_COLUMNS,
  type ProjectTaskRoomAppendReceiptReadResult,
  type ProjectTaskRoomAppendReceiptRow,
  parseDurableProjectTaskRoomAppendReceipt,
  projectTaskRoomReceiptLookupIdentifier,
} from './project-task-room-append-receipt.js';
import type { ProjectTaskRoomOutputFeedbackTargets } from './project-task-room-history.js';
import {
  createProjectTaskRoomHistory,
  type ProjectTaskRoomAgentGrantAuthority,
  type ProjectTaskRoomCapabilityAuthority,
  type ProjectTaskRoomHistory,
  type ProjectTaskRoomLinkAuthority,
  type ProjectTaskRoomWriteAdmissionPort,
} from './project-task-room-history.js';
import {
  bindRoomWithContentionRetry,
  initializeProjectTaskRoomSourceSeals,
  isSharedTaskRoomSession,
} from './project-task-room-source-seal.js';
import {
  createProjectTaskRoomWorkingState,
  type ProjectTaskRoomWorkingState,
} from './project-task-room-working-state.js';
import {
  createSqliteRecordedChangesStore,
  type RecordedChangesStore,
} from './recorded-changes-store.js';
import type {
  RecoveryLedger,
  RecoveryLedgerCoordinator,
} from './recovery-ledger-binding.js';
import { RunnerCapacityStore } from './runner-capacity.js';
import {
  type InventorySnapshot,
  inventoryRevision,
  SESSION_INVENTORY_SQL,
  SESSION_OWNER_OR_ARCHIVE_SQL,
} from './session-inventory.js';
import { SessionInventoryReader } from './session-inventory-reader.js';
import {
  activeTurnIdForEvents,
  projectSessionLifecycle,
} from './session-lifecycle-service.js';
import {
  type ListingFacts,
  SessionListingReader,
  WorkerProjectionReader,
} from './session-listing-facts.js';
import {
  NARROWED_DEVICE_OWNER_ATTRIBUTION,
  SESSION_OWNER_ATTRIBUTION_METADATA_KEY,
  UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
} from './session-owner-attribution.js';
import {
  EVENT_STORE_BATCH_CHUNK_SIZE,
  LIFECYCLE_METHODS,
  mapPersistedEventRow,
  PROMPTED_TURN_SQL,
  type ProjectionSnapshot,
  readCanonicalEventPayload,
} from './session-projection-reader.js';
import type {
  SessionBasisTurnDescriptorEvent,
  SessionBasisTurnDescriptorWindow,
} from './session-query-module.js';
import {
  createSessionTurnBoundaryAuthority,
  SESSION_START_INDETERMINATE_CODE,
  type SessionTurnBoundaryAuthority,
} from './session-turn-boundary-binding.js';
import {
  createSessionWorkItemAdmissionRegistry,
  type SessionWorkItemAdmissionClaim,
  type SessionWorkItemAdmissionRegistry,
} from './session-work-item-admission.js';
import type { SessionWorkItemCandidate } from './session-work-item-candidate.js';
import { SharedComputeGenerations } from './shared-compute-generations.js';
import {
  parseSharedTaskRoomTurn,
  readSharedTaskRoomTurn,
  type SharedTaskRoomTurn,
  settleSharedTaskRoomTurn,
} from './shared-task-room-turn.js';
import {
  createSkillExperienceSnapshots,
  type SkillExperienceSnapshots,
} from './skill-experience-snapshots.js';
import { createSqliteAdoptionCoordinator } from './sqlite-adoption-persistence.js';
import type { SqliteDatabase } from './sqlite-database.js';
import { createSqliteRevisionEvidencePersistence } from './sqlite-revision-evidence-persistence.js';
import {
  createSqliteSessionControlRequestKeys,
  SESSION_CONTROL_REQUEST_KEY_SCHEMA,
  type SessionControlRequestKeys,
} from './sqlite-session-control-request-keys.js';
import { createSqliteSessionTurnBoundaryCoordinator } from './sqlite-session-turn-boundary.js';
import {
  chatTurnDedupKey,
  STATION_TURN_DEDUP_KERNEL_TABLES,
  stationTurnDedupHost,
  TURN_DEDUP_MAX_ENTRIES,
  TURN_DEDUP_RESOLVED_RETENTION_MS,
  type TurnIdempotencyProcessIdentity,
  turnDedupKey,
  turnDedupThreadPrefix,
} from './station-turn-dedup-bindings.js';
import {
  createSqliteTaskMemoryStore,
  type TaskMemoryStore,
} from './task-memory-store.js';
import {
  createSqliteTaskReviewStore,
  type TaskReviewStore,
} from './task-review-store.js';
import {
  createSqliteTaskWriteBackStore,
  type TaskWriteBackStore,
} from './task-write-back-store.js';
import {
  createSqliteThreadInboxStore,
  type ThreadInboxStore,
  threadInboxFiles,
} from './thread-inbox.js';
import {
  MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES,
  MAX_TOOL_RESULT_DESCRIPTOR_LABEL_BYTES,
  MAX_TOOL_RESULT_DESCRIPTOR_OUTPUT_BYTES,
} from './thread-tool-result-adapter.js';
import {
  capSearchText,
  cjkSearchTerms,
  messageOwnerScopeKey,
  messageTenantScopeKey,
  olderRepliesPending,
  querySessionOwner,
  queryTranscriptMessages,
  wholeReply,
} from './transcript-search-queries.js';
import {
  isPersonAuthoredTurn,
  PERSON_AUTHORED_TURN_SQL,
} from './turn-authorship.js';
import {
  createSqliteUsageLimitResumeChoices,
  type UsageLimitResumeChoices,
} from './usage-limit-resume-choices.js';
import {
  createVoiceTurnRuns,
  releaseVoiceTurnOwner,
  type VoiceTurnRuns,
  type VoiceTurnRunsReader,
} from './voice-turn-runs.js';
import {
  createSqliteWorkClaimStore,
  WORK_CLAIMS_SCHEMA,
  type WorkClaimStore,
} from './work-claims.js';
import {
  SESSION_WORK_ITEM_READ_MAX_OBSERVATIONS,
  SESSION_WORK_ITEM_READ_MAX_SERIALIZED_BYTES,
} from './work-item-result-projector.js';
import {
  createSqliteWorktreeOutputSettlementStore,
  type WorktreeOutputSettlementStore,
} from './worktree-output-settlement-store.js';

const require = createRequire(import.meta.url);
const logger = createLogger({ name: 'event-store' });

/**
 * #3561 review F1: an append's transaction ended while a co-commit
 * participant ran, so nothing of the append may be written. Thrown instead of
 * letting the remaining statements autocommit.
 */
class EventAppendTransactionLostError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(
      'The event append transaction was rolled back by SQLite during a co-commit participant',
      options,
    );
    this.name = 'EventAppendTransactionLostError';
  }
}
const SQLITE_BUSY_TIMEOUT_MS = 5_000;
/** The most side chats one conversation may have (#5865). */
const SIDE_CHATS_PER_CONVERSATION_MAX = 50;

// The polling projection and writer cleanup must classify exactly the same rows.
const SESSION_TURN_TERMINAL_RETIREMENT_PREDICATE = `state NOT IN ('lifecycle', 'settled') AND purpose != 'task-dispatch'
            AND (? IS NULL OR thread_id = ?)
            AND EXISTS (
              SELECT 1 FROM orchestration_events AS event
               WHERE event.thread_id = orchestration_turn_boundaries.thread_id
                 AND NOT (event.method = 'runtime.error' AND event.provider = 'codex' AND COALESCE(json_extract(event.payload, '$.retriable'), 0) = 1)
                 AND (
                   (
                     ((event.method = 'session.exited'
                       -- Station's own shutdown leaves a turn that may have
                       -- reached its engine for the next boot's recovery (see
                       -- the constant); every other row, a session start or a
                       -- turn that never invoked among them, retires.
                       AND (COALESCE(json_extract(event.payload, '$.reason'), '')
                              != '${ORCHESTRATION_SHUTDOWN_EXIT_REASON}'
                            OR NOT ((${SHUTDOWN_RETAINED_BOUNDARIES.boundaryIdPrefixes
                              .map(
                                (prefix) =>
                                  `substr(orchestration_turn_boundaries.boundary_id, 1, ${prefix.length}) = '${prefix}'`,
                              )
                              .join(' OR ')})
                              AND orchestration_turn_boundaries.state IN (${SHUTDOWN_RETAINED_BOUNDARIES.states
                                .map((state) => `'${state}'`)
                                .join(', ')}))))
                      OR (event.method = 'runtime.error' AND event.turn_id IS NULL
                          AND json_extract(event.payload, '$.invocationId') IS NULL
                          AND COALESCE(json_extract(event.payload, '$.code'), '') != ?))
                     AND (
                       (orchestration_turn_boundaries.created_sequence IS NULL
                        AND event.created_at >= orchestration_turn_boundaries.created_at)
                       OR event.global_sequence > orchestration_turn_boundaries.created_sequence
                     )
                   )
                   OR (
                     orchestration_turn_boundaries.invocation_id IS NULL
                     AND orchestration_turn_boundaries.input_digest IS NULL
                     AND orchestration_turn_boundaries.intent_digest IS NULL
                     AND orchestration_turn_boundaries.body_ref IS NULL
                     AND orchestration_turn_boundaries.dedup_key IS NULL
                     AND orchestration_turn_boundaries.state = 'accepted'
                     AND event.created_at >= orchestration_turn_boundaries.created_at
                     AND event.turn_id = orchestration_turn_boundaries.provider_turn_id
                     AND event.method IN ('turn.completed', 'turn.aborted', 'runtime.error')
                     -- station#2235: a recovery-synthesized abort
                     -- (the recoveryTerminal marker field) is the recovery's
                     -- own terminal fact for the dead turn, published mid-flow
                     -- before its banner/FileMemory/explicit-close sequence
                     -- completes. Retiring the row on it would delete the very
                     -- record the next boot needs to finish that sequence
                     -- after a mid-flow crash. Matched on the marker field,
                     -- never on prose, same precedent as the code extraction
                     -- one clause up.
                     AND NOT (
                       event.method = 'turn.aborted'
                       AND COALESCE(
                         json_extract(event.payload, '$.recoveryTerminal'),
                         0
                       ) = 1
                     )
                   )
                 )
            )`;
const CANONICAL_TERMINAL_TARGET = `state NOT IN ('lifecycle','settled') AND purpose != 'task-dispatch'
  AND prepared_settlement IS NULL
  AND (invocation_id IS NOT NULL OR input_digest IS NOT NULL OR intent_digest IS NOT NULL OR body_ref IS NOT NULL OR dedup_key IS NOT NULL)`;
const MESSAGE_SEARCH_BACKGROUND_WRITE = Symbol('message-search-backfill');
/**
 * Last-resort ceiling on an event's STORED form. Large engine content is
 * spilled out of line first (event-content-spill.ts), so after spilling only
 * adapter-built fields can reach this.
 */
export const MAX_EVENT_STORE_INGRESS_BYTES = 64 * 1024;
/**
 * Structural limits make the last-resort byte ceiling cheap to enforce even
 * when a provider hands the store an object that is merely *typed* as a
 * canonical event. These are deliberately generous relative to canonical
 * runtime events; adapters, not this persistence backstop, own useful
 * projection of arbitrary provider output.
 */
const MAX_EVENT_STORE_INGRESS_DEPTH = 32;
/** Per container: object properties or array items. */
const MAX_EVENT_STORE_INGRESS_PROPERTIES = 512;
const MAX_UNACKNOWLEDGED_CREDENTIAL_APPLICATIONS = 64;
const MAX_BASIS_DESCRIPTOR_ROWS = 1_000;
const MAX_BASIS_DESCRIPTOR_BYTES = 128 * 1_024;
const MAX_BASIS_FINISH_REASON_BYTES = 128;
const MAX_BASIS_PROMPT_BYTES = 16 * 1_024;
const MAX_BASIS_OUTPUT_TEXT_BYTES = 64 * 1_024;
const MAX_BASIS_ATTACHMENT_NAME_BYTES = CHAT_ATTACHMENT_MAX_NAME_LENGTH * 4;
const MAX_BASIS_ATTACHMENT_MIME_BYTES = 128;
const MAX_BASIS_STATUS_BYTES = 16;
const MAX_BASIS_INPUT_KIND_BYTES = 16;
const MAX_SESSION_WORK_ITEM_ASSOCIATION_ROW_BYTES = 8 * 1024;
const MAX_SESSION_ACTIVITY_TOOL_NAME_BYTES = 256;

/** Descriptor-only row for the Session Outputs owner. No event payload crosses it. */
/**
 * What one batched session-projection read did with the per-thread cache
 * (#4992), reported to an optional observer so a caller can measure it
 * without reaching into the cache. A read inside a transaction, or with
 * caches disabled, refreshes every requested thread.
 */
export interface SessionProjectionCacheOutcome {
  /** Threads read from the database again. */
  refreshed: number;
  /** Threads served from the cache. */
  reused: number;
}

export interface DeclaredOutputDescriptorRow {
  declarationId: string;
  eventId: string;
  threadId: string;
  turnId: string;
  toolCallId: string;
  declaredAt: string;
  label?: string;
  /** Parsed only by the Outputs owner, which can surface typed corruption. */
  descriptor: unknown;
  sequence: number;
}

export type DeclaredOutputDescriptorPage = {
  rows: readonly DeclaredOutputDescriptorRow[];
  /** The frozen event sequence that makes a cursor restart-safe. */
  highWater: number;
  hasMore: boolean;
};

/** Store-authenticated continuation state for the metadata-only outputs view. */
export type DeclaredOutputCursor = {
  sessionId: string;
  turnId?: string;
  authority: string;
  highWater: number;
  sequence: number;
  declarationId: string;
};

export type AnswerInventoryLineageRead =
  | {
      status: 'found';
      decisions: readonly {
        eventId: string;
        requestId: string;
        status: 'accepted' | 'declined' | 'cancelled' | 'pending';
      }[];
      delegations: readonly {
        eventId: string;
        toolCallId: string;
        childSessionId: string;
      }[];
      partialDelegations: boolean;
    }
  | { status: 'corrupt' };

/** Store-authenticated cursor for a folded Session-inventory group. */
export type SessionInventoryCursor = {
  version: 'station.session-inventory/v1' | 'station.session-inventory/v2';
  sessionId: string;
  authority: string;
  scope: 'whole-session' | 'current-answer' | 'kept-in-task';
  turnId?: string;
  taskId?: string;
  groupId: string;
  /** The exact event-store sequence observed when the rowset was folded. */
  highWater: number;
  /** SHA-256 over the dialect and descriptors of the issuing event page or full folded group. */
  contentDigest: string;
  position: number;
  pageSize?: number;
  pageStartSequence?: number;
  pageStartEventId?: string;
  nextSequence?: number;
  nextEventId?: string;
};

/**
 * The complete, deliberately narrow event vocabulary available to the
 * metadata-only Whole Session inventory.  It is not a projection-state read:
 * each matching historical event is retained, in sequence order, so a
 * multi-turn session cannot silently lose its earlier inputs, terminal tool
 * calls, decisions, or usage observations.
 */
const SESSION_INVENTORY_EVENT_METHODS = [
  'turn.started',
  'tool.completed',
  'request.resolved',
  'session.configured',
  'token-usage.updated',
] as const;

export type SessionInventoryEventRead = {
  /** Metadata-only descriptors. Canonical payloads never cross this seam. */
  events: readonly SessionInventoryEventDescriptor[];
  /** Session-wide high water; rows appended after this value are excluded. */
  highWater: number;
  continuation?: SessionInventoryEventPageCursor;
};

export type SessionInventoryEventPageCursor = {
  sequence: number;
  eventId: string;
};
export type SessionInventoryEventGroup =
  | 'inputs'
  | 'execution'
  | 'decisions'
  | 'resources';

export type SessionInventoryEventDescriptor =
  | {
      id: string;
      sequence: number;
      method: 'turn.started';
      turnId: string;
      inputKind?: 'steer';
      /** #2324: the engine opened this turn itself; no input was provided. */
      trigger?: 'provider';
      attachments: readonly {
        name: string;
        mediaType: string;
        length: number;
      }[];
    }
  | {
      id: string;
      sequence: number;
      method: 'tool.completed';
      turnId: string;
      toolCallId: string;
      name: string;
      /**
       * station#1558: a command that never reported an outcome. The
       * inventory projection emits it as a `ThreadToolResultRow` with
       * `terminalStatus: 'unresolved'` only to a client of protocol 4 or
       * later (#4178) and omits it for older clients, whose validator does
       * not know the member — see `session-inventory-module.ts`.
       */
      terminalStatus: 'succeeded' | 'failed' | 'cancelled' | 'unresolved';
    }
  | {
      id: string;
      sequence: number;
      method: 'request.resolved';
      requestId: string;
      status: 'accepted' | 'declined' | 'cancelled' | 'pending';
    }
  | {
      id: string;
      sequence: number;
      method: 'session.configured';
      model?: string;
      engine?: string;
    }
  | {
      id: string;
      sequence: number;
      method: 'token-usage.updated';
      inputTokens?: number;
      outputTokens?: number;
      cachedTokens?: number;
      costMicros?: number;
    };

const SESSION_INVENTORY_EVENT_PAGE_MAX = 20;
const SESSION_INVENTORY_GROUP_METHODS: Readonly<
  Record<SessionInventoryEventGroup, readonly string[]>
> = {
  inputs: ['turn.started'],
  execution: ['tool.completed'],
  decisions: ['request.resolved'],
  resources: ['session.configured', 'token-usage.updated'],
};

/**
 * The receipt facts joined onto each `token-usage.updated` row: its
 * conversation, task, model and credential account. The cost segment is
 * not a per-row join: it is replayed over each thread's whole history by
 * `cumulativeCostSegmentsFor`.
 * Shared by the windowed usage rollup and the per-conversation usage tree so
 * the two cannot attribute one event differently.
 *
 * The two-method lookups are pinned to the history index. Left to itself
 * SQLite takes `(thread_id, sequence)` to satisfy the ORDER BY and, when no
 * configuration names the field, walks the thread's whole history once per
 * usage row.
 */
const USAGE_RECEIPT_EVENT_SELECT = `SELECT e.id, e.provider, e.thread_id, e.turn_id, e.method, e.payload,
                e.created_at, e.observed_at, e.sequence, e.global_sequence,
                COALESCE(cs.conversation_id, h.thread_id) AS conversation_id,
                (SELECT json_extract(config.payload, '$.metadata.taskId')
                   FROM orchestration_events config INDEXED BY idx_events_history_projection
                  WHERE config.thread_id = e.thread_id
                    AND config.sequence <= e.sequence
                    AND config.method IN ('session.started', 'session.configured')
                    AND json_valid(config.payload)
                    AND json_type(config.payload, '$.metadata.taskId') = 'text'
                  ORDER BY config.sequence DESC LIMIT 1) AS task_id,
                (SELECT json_extract(config.payload, '$.metadata.projectSlug')
                   FROM orchestration_events config
                  WHERE config.thread_id = e.thread_id
                    AND config.sequence <= e.sequence
                    AND config.method = 'session.started'
                    AND json_valid(config.payload)
                    AND json_type(config.payload, '$.metadata.projectSlug') = 'text'
                  ORDER BY config.sequence DESC LIMIT 1) AS project_slug,
                (SELECT COALESCE(json_extract(config.payload, '$.metadata.effectiveModel'), json_extract(config.payload, '$.model'))
                   FROM orchestration_events config
                  WHERE config.thread_id = e.thread_id
                    AND config.sequence <= e.sequence
                    AND config.method = 'session.configured'
                    AND json_valid(config.payload)
                    AND (json_type(config.payload, '$.metadata.effectiveModel') = 'text'
                      OR json_type(config.payload, '$.model') = 'text')
                  ORDER BY config.sequence DESC LIMIT 1) AS model,
                (SELECT json_quote(json_extract(config.payload, '$.metadata.usageAccountKey'))
                   FROM orchestration_events config INDEXED BY idx_events_history_projection
                  WHERE config.thread_id = e.thread_id
                    AND config.sequence <= e.sequence
                    AND config.method IN ('session.started', 'session.configured')
                    AND json_valid(config.payload)
                    AND json_type(config.payload, '$.metadata.usageAccountKey') = 'text'
                    AND config.sequence >= COALESCE((SELECT MAX(epoch.sequence) FROM orchestration_events epoch WHERE epoch.thread_id = e.thread_id AND epoch.method = 'session.started' AND epoch.sequence <= e.sequence), 0)
                  ORDER BY config.sequence DESC LIMIT 1) AS credential_profile_json
`;

/** The `session.started` that opened this usage event's process epoch, or 0. */
const USAGE_RECEIPT_EPOCH = `COALESCE((SELECT MAX(epoch.sequence) FROM orchestration_events epoch
                    WHERE epoch.thread_id = e.thread_id AND epoch.method = 'session.started'
                      AND epoch.sequence <= e.sequence), 0)`;

const USAGE_RECEIPT_AGENT_ID = `CASE WHEN json_valid(config.payload) THEN COALESCE(
  CASE WHEN json_type(config.payload, '$.metadata.assignedAgentSlug') = 'text'
    THEN NULLIF(json_extract(config.payload, '$.metadata.assignedAgentSlug'), '') END,
  CASE WHEN json_type(config.payload, '$.metadata.agentSlug') = 'text'
    THEN NULLIF(json_extract(config.payload, '$.metadata.agentSlug'), '') END
) END`;

const USAGE_RECEIPT_AGENT_NAME = `CASE WHEN json_valid(config.payload) THEN
  CASE WHEN json_type(config.payload, '$.metadata.agentName') = 'text'
    THEN NULLIF(json_extract(config.payload, '$.metadata.agentName'), '') END
END`;

// Use the assignment at turn start, or at observation for imports without a turn
// start. A Session start without an assignment ends the previous run's attribution.
const USAGE_RECEIPT_AGENT_COLUMN = `,
                (SELECT json_object('id', ${USAGE_RECEIPT_AGENT_ID},
                                    'name', ${USAGE_RECEIPT_AGENT_NAME},
                                    'sequence', config.global_sequence)
                   FROM orchestration_events config INDEXED BY idx_events_history_projection
                  WHERE config.thread_id = e.thread_id
                    AND config.method IN ('session.started', 'session.configured')
                    AND config.sequence <= COALESCE(
                      (SELECT started.sequence
                         FROM orchestration_events started INDEXED BY idx_events_thread_turn_sequence
                        WHERE started.thread_id = e.thread_id
                          AND started.turn_id = e.turn_id
                          AND started.method = 'turn.started'
                          AND started.sequence <= e.sequence
                        ORDER BY started.sequence ASC LIMIT 1),
                      e.sequence)
                    AND (config.method = 'session.started' OR ${USAGE_RECEIPT_AGENT_ID} IS NOT NULL)
                  ORDER BY config.sequence DESC LIMIT 1) AS agent_attribution
`;

/**
 * A launch plan `extractModelLaunchPlan` (orchestration-session-state.ts)
 * recognizes: an accepted Station-resolved plan or a declared engine choice.
 */
const ACCEPTED_LAUNCH_PLAN = `json_type(attribution.payload, '$.metadata.modelLaunchPlan') = 'object'
                    AND ((json_extract(attribution.payload, '$.metadata.modelLaunchPlan.kind') = 'station-resolved'
                          AND json_type(attribution.payload, '$.metadata.modelLaunchPlan.modelConnectionId') = 'text'
                          AND json_type(attribution.payload, '$.metadata.modelLaunchPlan.modelId') = 'text'
                          AND json_extract(attribution.payload, '$.metadata.modelLaunchPlan.evidence') = 'catalog-accepted')
                      OR (json_extract(attribution.payload, '$.metadata.modelLaunchPlan.kind') = 'engine-selected'
                          AND json_extract(attribution.payload, '$.metadata.modelLaunchPlan.evidence') IN ('adapter-declared', 'capability-absent')))`;

/**
 * Connection attribution, joined only by the windowed rollup: export pages
 * and the conversation usage tree never carry it, so they never pay for it.
 *
 * Both facts belong to the usage event's process epoch. The engine
 * connection is the latest one recorded since the epoch's `session.started`
 * (a reconfiguration may restate it); the model connection is the launch
 * plan in effect at that event, so a mid-thread model switch attributes
 * later usage to the new plan and an engine-selected plan to none. Every
 * lookup is an equality on `(thread_id, method)` over the history index,
 * never a scan of the thread's whole history: the planner otherwise prefers
 * the `(thread_id, sequence)` index and walks every event of the epoch.
 */
const USAGE_RECEIPT_CONNECTION_COLUMNS = `,
                COALESCE(
                  (SELECT json_extract(attribution.payload, '$.metadata.connectionId')
                     FROM orchestration_events attribution INDEXED BY idx_events_history_projection
                    WHERE attribution.thread_id = e.thread_id
                      AND attribution.method = 'session.configured'
                      AND attribution.sequence > ${USAGE_RECEIPT_EPOCH}
                      AND attribution.sequence <= e.sequence
                      AND json_valid(attribution.payload)
                      AND json_type(attribution.payload, '$.metadata.connectionId') = 'text'
                    ORDER BY attribution.sequence DESC LIMIT 1),
                  (SELECT json_extract(started.payload, '$.metadata.connectionId')
                     FROM orchestration_events started INDEXED BY idx_events_history_projection
                    WHERE started.thread_id = e.thread_id
                      AND started.method = 'session.started'
                      AND started.sequence = ${USAGE_RECEIPT_EPOCH}
                      AND json_valid(started.payload)
                      AND json_type(started.payload, '$.metadata.connectionId') = 'text')
                ) AS connection_id,
                (SELECT CASE WHEN json_extract(attribution.payload, '$.metadata.modelLaunchPlan.kind') = 'station-resolved'
                             THEN json_extract(attribution.payload, '$.metadata.modelLaunchPlan.modelConnectionId') END
                   FROM orchestration_events attribution INDEXED BY idx_events_history_projection
                  WHERE attribution.thread_id = e.thread_id
                    AND attribution.method = 'session.configured'
                    AND attribution.sequence > ${USAGE_RECEIPT_EPOCH}
                    AND attribution.sequence <= e.sequence
                    AND json_valid(attribution.payload)
                    AND ${ACCEPTED_LAUNCH_PLAN}
                  ORDER BY attribution.sequence DESC LIMIT 1) AS model_connection_id
`;

function connectionFilterValues(filter: UsageReceiptFilter): string[] {
  return [
    ...(filter.connectionId !== undefined ? [filter.connectionId] : []),
    ...(filter.modelConnectionId !== undefined
      ? [filter.modelConnectionId]
      : []),
  ];
}

/**
 * The windowed rollup's receipt selection. A connection filter first selects
 * the threads that ever recorded that connection (an indexed lookup of their
 * configuration events), so usage events of every other thread are never
 * projected; the exact per-event attribution then decides membership.
 * Exported so a test can pin that query plan.
 */
export function usageReceiptEventsSql(
  ownerCount: number,
  filter: UsageReceiptFilter,
): string {
  const owners = usageOwnerPlaceholders(
    Array.from({ length: ownerCount }, () => ''),
  );
  const candidateThreads = [
    ...(filter.connectionId !== undefined
      ? [
          `e.thread_id IN (SELECT candidate.thread_id FROM orchestration_events candidate
              WHERE candidate.method IN ('session.started', 'session.configured')
                AND json_valid(candidate.payload)
                AND json_extract(candidate.payload, '$.metadata.connectionId') = ?)`,
        ]
      : []),
    ...(filter.modelConnectionId !== undefined
      ? [
          `e.thread_id IN (SELECT candidate.thread_id FROM orchestration_events candidate
              WHERE candidate.method = 'session.configured'
                AND json_valid(candidate.payload)
                AND json_extract(candidate.payload, '$.metadata.modelLaunchPlan.modelConnectionId') = ?)`,
        ]
      : []),
  ];
  const exact = [
    ...(filter.connectionId !== undefined ? ['connection_id = ?'] : []),
    ...(filter.modelConnectionId !== undefined
      ? ['model_connection_id = ?']
      : []),
  ];
  const agentColumn = filter.includeAgentAttribution
    ? USAGE_RECEIPT_AGENT_COLUMN
    : '';
  return `SELECT * FROM (${USAGE_RECEIPT_EVENT_SELECT}${USAGE_RECEIPT_CONNECTION_COLUMNS}${agentColumn}
           FROM orchestration_events e
           INNER JOIN orchestration_conversation_history h ON h.thread_id = e.thread_id
           LEFT JOIN orchestration_conversation_sessions cs ON cs.session_id = e.thread_id
          WHERE e.method = 'token-usage.updated'
            AND e.observed_at >= ? AND e.observed_at <= ?
            AND h.owner_user_id IN (${owners})
            AND (? IS NULL OR h.tenant_id = ?)
            AND (? IS NULL OR e.provider = ?)
            AND (? IS NULL OR e.observed_at > ? OR (e.observed_at = ? AND e.id > ?))
            ${candidateThreads.map((clause) => `AND ${clause}`).join('\n            ')})
          ${exact.length ? `WHERE ${exact.join(' AND ')}` : ''}
          ORDER BY observed_at ASC, id ASC
          LIMIT ?`;
}

/** How much of a turn's prompt the digest read keeps (the first line is clipped from it). */
export const TURN_DIGEST_PROMPT_PREFIX_CHARS = 1024;
/** The most Sessions one conversation lineage the digest reads may name. */
const TURN_DIGEST_LINEAGE_MAX = 500;

/** The digest read's lineage is past what it reads; refused, never cut. */
export class TurnDigestLineageTooLongError extends Error {
  readonly code = 'session_digest_lineage_too_long';
  constructor() {
    super('The Session lineage is longer than the digest reads.');
    this.name = 'TurnDigestLineageTooLongError';
  }
}
const TURN_DIGEST_FILES_READ = 50;
const TURN_DIGEST_PULL_REQUESTS_READ = 50;

type TurnDigestTerminalMethod =
  | 'turn.completed'
  | 'turn.aborted'
  | 'runtime.error';

/**
 * A turn's successful calls the engine reported as changing a file, and every
 * path they name: one argument, or one for each entry of Codex's `changes`.
 */
const TURN_FILES_SQL = `WITH changed AS (
        SELECT done.sequence AS sequence, call.payload AS payload
          FROM orchestration_events done
          JOIN orchestration_events call
            ON call.thread_id = done.thread_id AND call.turn_id = done.turn_id
           AND call.method = 'tool.started' AND json_valid(call.payload)
           AND json_extract(call.payload, '$.toolCallId') = json_extract(done.payload, '$.toolCallId')
         WHERE done.thread_id = ? AND done.turn_id = ? AND done.method = 'tool.completed'
           AND json_valid(done.payload)
           AND json_extract(done.payload, '$.status') = 'success'
           AND json_extract(done.payload, '$.toolKind') IN ('edit', 'delete', 'move')
      ), named AS (
        SELECT sequence, COALESCE(json_extract(payload, '$.arguments.path'),
               json_extract(payload, '$.arguments.file_path'),
               json_extract(payload, '$.arguments.filePath'),
               json_extract(payload, '$.arguments.notebook_path')) AS path
          FROM changed
        UNION ALL
        SELECT changed.sequence,
               CASE change.type WHEN 'object' THEN json_extract(change.value, '$.path') END
          FROM changed, json_each(changed.payload, '$.arguments.changes') AS change
      ), files AS (SELECT sequence, path FROM named WHERE typeof(path) = 'text')`;
const TURN_FILE_COUNT_SQL = `${TURN_FILES_SQL} SELECT COUNT(DISTINCT path) AS total FROM files`;
/** Calls that changed something without naming a file. */
const TURN_UNNAMED_CHANGES_SQL = `${TURN_FILES_SQL} SELECT COUNT(*) AS total FROM changed
        WHERE sequence NOT IN (SELECT sequence FROM files)`;
/** Whether the engine reports tool kinds for the turn at all. */
const TURN_TOOL_KINDS_SQL = `SELECT COUNT(*) AS total FROM orchestration_events
        WHERE thread_id = ? AND turn_id = ? AND method = 'tool.completed'
          AND json_valid(payload)
          AND json_extract(payload, '$.toolKind') IS NOT NULL`;

/** The recorded facts of one turn; see `EventStore.readTurnDigestFacts`. */
export interface TurnDigestFacts {
  threadId: string;
  turnId: string;
  startedAt: string;
  /** The `turn.started` event's global sequence: the paging position. */
  startSequence: number;
  promptPrefix?: string;
  /** The engine opened this turn on its own (`PROVIDER_TURN_TRIGGER`). */
  providerTriggered?: true;
  sender?: ClientOriginSender;
  terminal?: { method: TurnDigestTerminalMethod; finishReason?: string };
  toolCalls: Array<{ toolName: string; calls: number }>;
  /**
   * Whether any `tool.completed` of the turn carried an engine-reported
   * `toolKind`. Without one, an absent `files` says nothing about what the
   * turn touched: the engine never says.
   */
  toolKindsReported: boolean;
  /** Distinct recorded file paths (all of them), and the first few. */
  filesTotal: number;
  files: string[];
  /** Declared `pull-request` descriptors, unparsed beyond JSON. */
  declaredPullRequests: unknown[];
}

/** A session that names a parent conversation; see `listSessionsNamingParents`. */
export interface SessionNamingParent {
  threadId: string;
  parentId: string;
  binding: 'delegation-context' | 'parent-task-id';
  stationDerived: boolean;
}

/** One thing a Session said about its Project; without a name: that it has none, or can't tell. */
export interface SessionProjectStatement {
  projectSlug?: string;
  localProjectId?: string;
  /** When it first said so. */
  firstSaidAt: string;
}

/**
 * Narrowing applied inside the bounded receipt selection, so a busy engine or
 * connection cannot fill the window's limit and crowd a quiet one out.
 */
export interface UsageReceiptFilter {
  provider?: string;
  connectionId?: string;
  modelConnectionId?: string;
  includeAgentAttribution?: boolean;
}

/** One `token-usage.updated` row with the receipt facts joined onto it. */
export interface UsageReceiptEventRow {
  event: PersistedRuntimeEvent;
  conversationId: string;
  taskId?: string;
  agentId?: string;
  agentName?: string;
  agentNameSourceSequence?: number;
  /** The Project the Session's start recorded (#5068). */
  projectSlug?: string;
  model?: string;
  /**
   * The `CumulativeCostSegments` key of this event's cost figure when its
   * provider's cost is `engine-process-cumulative`; figures sharing a key
   * restate one running total (station#3320).
   */
  costSegment?: string;
  accountKey?: string;
  connectionId?: string;
  modelConnectionId?: string;
}

/**
 * `IN (?, ...)` placeholders for a usage read's owner set. An empty set would
 * be `IN ()`, which is not SQL and is never a meaningful request: a caller
 * with no owner reads nothing, so it must say so before reaching the store.
 */
function usageOwnerPlaceholders(ownerUserIds: readonly string[]): string {
  if (ownerUserIds.length === 0) {
    throw new Error('A usage read requires at least one owner');
  }
  return ownerUserIds.map(() => '?').join(', ');
}

function hasBoundedDescriptorText(
  value: unknown,
  maximum: number,
): value is string {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maximum)
    return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * SQL for a string content field EventStore may have stored out of line
 * (docs/design/event-content-spill.md): the joined body when the field is a
 * `string` reference, otherwise the inline value. `thread` must be a
 * QUALIFIED thread column of the outer row; unqualified, it would bind to
 * the content table inside the subquery. A reference whose row is missing
 * reads as NULL text, never as its preview.
 */
function spilledTextSql(path: string, thread: string, payload = 'payload') {
  return `(CASE WHEN json_extract(${payload}, '${path}."$stationContent"') = 1
                 AND json_extract(${payload}, '${path}.kind') = 'string'
            THEN (SELECT spill.body FROM orchestration_event_content AS spill
                   WHERE spill.thread_id = ${thread}
                     AND spill.digest = json_extract(${payload}, '${path}.ref'))
            ELSE json_extract(${payload}, '${path}') END)`;
}

/** `json_type` of a field, reading a `string` reference as `'text'`. */
function spilledTypeSql(path: string, payload = 'payload') {
  return `(CASE WHEN json_extract(${payload}, '${path}."$stationContent"') = 1
                 AND json_extract(${payload}, '${path}.kind') = 'string'
            THEN 'text' ELSE json_type(${payload}, '${path}') END)`;
}

/**
 * A turn's own `turn.started`. A steer re-announces its turn with another
 * `turn.started` of the same id; it neither starts a turn nor marks one.
 */
/** Every origin this build classifies, as an SQL list (fixed literals). */
const KNOWN_TURN_DISPATCH_ORIGINS_SQL = TURN_DISPATCH_ORIGINS.map(
  (origin) => `'${origin}'`,
).join(', ');
const OWN_TURN_START_SQL = `method = 'turn.started' AND (CASE WHEN json_valid(payload) THEN json_extract(payload, '$.inputKind') END) IS NOT 'steer'`;
const CLAUDE_NOTICE_START_PAIR_SQL = `
  start.provider = 'claude' AND start.method = 'turn.started'
  AND start.turn_id IS NOT NULL AND marker.method = 'extension.notification'
  AND (CASE WHEN json_valid(start.payload) THEN json_extract(start.payload, '$.metadata.trigger') END) = 'provider'
  AND (CASE WHEN json_valid(start.payload) THEN json_extract(start.payload, '$.inputKind') END) IS NOT 'steer'
  AND (CASE WHEN json_valid(marker.payload) THEN json_extract(marker.payload, '$.namespace') END) = '${CLAUDE_TRANSCRIPT_NAMESPACE}'`;

/** SQLite function: whether an unresolved completion stands in the transcript. */
const UNRESOLVED_COMPLETION_STANDS_SQL_FUNCTION =
  'station_unresolved_completion_stands';
/** Distinct (thread, high-water) transcript checks kept for paging reuse. */
const STANDING_UNRESOLVED_CACHE_MAX = 8;
const STANDING_UNRESOLVED_SCAN_PAGE_SIZE = 512;
/**
 * Threads whose session projection facts and event count are kept between
 * reads (#4992). Each entry holds a thread's handful of folded facts, without
 * hydrated attachment data, so the bound is on thread count, not history.
 */
const SESSION_PROJECTION_CACHE_MAX = 2048;

/** SQLite function: whether the exact input read would serve this row. */
const READABLE_USER_INPUT_SQL_FUNCTION = 'station_is_readable_user_input';
/**
 * The descriptor fields of one `orchestration_events` row, in the argument
 * order `parseUserInputDescriptorFields` takes. The Session inventory listing
 * and the exact input read select exactly this, so the two cannot disagree on
 * what a stored input looks like. Attachments arrive as one compact
 * `[type, kind, name, mimeType, size]` tuple per entry: never `dataUrl` bytes,
 * and never built for an array over the count limit (that alone refuses).
 */
const USER_INPUT_DESCRIPTOR_FIELD_EXPRESSIONS = [
  'id',
  'thread_id',
  'turn_id',
  'json_valid(payload)',
  "CASE WHEN json_valid(payload) THEN json_type(payload, '$.turnId') END",
  `CASE WHEN json_valid(payload) AND json_type(payload, '$.turnId') = 'text'
        THEN json_extract(payload, '$.turnId') END`,
  `CASE WHEN json_valid(payload) THEN ${spilledTypeSql('$.prompt')} END`,
  `CASE WHEN json_valid(payload) AND ${spilledTypeSql('$.prompt')} = 'text'
        THEN ${spilledTextSql('$.prompt', 'orchestration_events.thread_id')} END`,
  "CASE WHEN json_valid(payload) THEN json_type(payload, '$.inputKind') END",
  `CASE WHEN json_valid(payload) AND json_type(payload, '$.inputKind') = 'text'
        THEN json_extract(payload, '$.inputKind') END`,
  "CASE WHEN json_valid(payload) THEN json_type(payload, '$.attachments') END",
  `CASE WHEN json_valid(payload) AND json_type(payload, '$.attachments') = 'array'
        THEN json_array_length(payload, '$.attachments') END`,
  `CASE WHEN json_valid(payload) AND json_type(payload, '$.attachments') = 'array'
          AND json_array_length(payload, '$.attachments') BETWEEN 1 AND ${CHAT_ATTACHMENT_MAX_COUNT}
        THEN (
          SELECT json_group_array(json_array(
            attachment.type,
            CASE WHEN attachment.type = 'object' AND json_type(attachment.value, '$.kind') = 'text'
                 THEN json_extract(attachment.value, '$.kind') END,
            CASE WHEN attachment.type = 'object' AND json_type(attachment.value, '$.name') = 'text'
                 THEN json_extract(attachment.value, '$.name') END,
            CASE WHEN attachment.type = 'object' AND json_type(attachment.value, '$.mimeType') = 'text'
                 THEN json_extract(attachment.value, '$.mimeType') END,
            CASE WHEN attachment.type = 'object' AND json_type(attachment.value, '$.size') IN ('integer', 'real')
                 THEN json_extract(attachment.value, '$.size') END
          ))
          FROM (SELECT key, type, value FROM json_each(payload, '$.attachments') ORDER BY key) AS attachment
        ) END`,
] as const;
/** The fields as SQL function arguments (the listing's filter). */
const USER_INPUT_DESCRIPTOR_FIELDS_SQL =
  USER_INPUT_DESCRIPTOR_FIELD_EXPRESSIONS.join(',\n  ');
/** The same fields as named columns `f0`… (the exact read). */
const USER_INPUT_DESCRIPTOR_COLUMNS_SQL =
  USER_INPUT_DESCRIPTOR_FIELD_EXPRESSIONS.map(
    (expression, index) => `${expression} AS f${index}`,
  ).join(',\n  ');

type UserInputDescriptorFields = Omit<UserInputEventDescriptor, 'method'>;

/**
 * The one rule for whether a stored turn start is an input the exact read
 * serves (#4182). `userInputEventById` refuses whatever this refuses, and the
 * Session inventory listing calls it as a SQLite function, so a listed input
 * is always one its drill-down can read: no prompt over CHAT_INPUT_MAX_CHARS,
 * no malformed or over-count attachment descriptor, nothing authored-empty,
 * and a turn id the read reports exactly as the listing does.
 */
function parseUserInputDescriptorFields(
  id: unknown,
  threadId: unknown,
  turnId: unknown,
  validJson: unknown,
  payloadTurnIdType: unknown,
  payloadTurnId: unknown,
  promptType: unknown,
  prompt: unknown,
  inputKindType: unknown,
  inputKind: unknown,
  attachmentsType: unknown,
  attachmentCount: unknown,
  attachmentsJson: unknown,
): UserInputDescriptorFields | undefined {
  if (
    validJson !== 1 ||
    !hasBoundedDescriptorText(id, MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES) ||
    !hasBoundedDescriptorText(threadId, MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES) ||
    (turnId !== null &&
      !hasBoundedDescriptorText(turnId, MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES)) ||
    // The listing names `payload.turnId ?? turn_id`; the read answers with
    // `turn_id`. A payload id that disagrees would be listed and then refused.
    (payloadTurnIdType !== null &&
      payloadTurnIdType !== 'null' &&
      payloadTurnId !== turnId) ||
    (promptType !== null && promptType !== 'null' && promptType !== 'text') ||
    (typeof prompt === 'string' && prompt.length > CHAT_INPUT_MAX_CHARS) ||
    (inputKindType !== null &&
      (inputKindType !== 'text' || inputKind !== 'steer')) ||
    (attachmentsType !== null && attachmentsType !== 'array')
  )
    return undefined;
  const count = attachmentCount === null ? 0 : Number(attachmentCount);
  if (!Number.isSafeInteger(count) || count > CHAT_ATTACHMENT_MAX_COUNT)
    return undefined;
  const attachments: Array<{ name: string; mimeType: string; size: number }> =
    [];
  if (count > 0) {
    let tuples: unknown;
    try {
      tuples = JSON.parse(String(attachmentsJson));
    } catch {
      return undefined;
    }
    if (!Array.isArray(tuples) || tuples.length !== count) return undefined;
    for (const tuple of tuples) {
      if (!Array.isArray(tuple)) return undefined;
      const [type, kind, name, mimeType, size] = tuple as unknown[];
      if (
        type !== 'object' ||
        typeof kind !== 'string' ||
        typeof name !== 'string' ||
        typeof mimeType !== 'string' ||
        typeof size !== 'number'
      )
        return undefined;
      const descriptor = {
        kind: kind as PersistedChatAttachment['kind'],
        name,
        mimeType: mimeType as PersistedChatAttachment['mimeType'],
        size,
      };
      if (validatePersistedChatAttachmentDescriptor(descriptor))
        return undefined;
      attachments.push({ name, mimeType, size });
    }
  }
  if (!isAuthoredInputContent(prompt, attachments.length)) return undefined;
  return {
    eventId: id as string,
    threadId: threadId as string,
    ...(typeof turnId === 'string' && turnId ? { turnId } : {}),
    ...(inputKindType === null
      ? { inputKind: 'initial' as const }
      : { inputKind: 'steer' as const }),
    ...(typeof prompt === 'string' ? { prompt } : {}),
    attachments,
  };
}

function readBasisAttachment(row: Record<string, SQLOutputValue>) {
  const {
    attachment_key: index,
    attachment_name: name,
    attachment_kind: kind,
    attachment_mime: mediaType,
    attachment_size: size,
  } = row;
  if (
    typeof index !== 'number' ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= CHAT_ATTACHMENT_MAX_COUNT ||
    row.attachment_type !== 'object' ||
    typeof kind !== 'string' ||
    typeof name !== 'string' ||
    typeof mediaType !== 'string' ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0
  )
    return null;
  if (
    validatePersistedChatAttachmentDescriptor({
      kind: kind as PersistedChatAttachment['kind'],
      name,
      mimeType: mediaType as PersistedChatAttachment['mimeType'],
      size,
    })
  )
    return null;
  return { name, mediaType, size };
}

/** The descriptor query never materializes a window aggregate just to count. */
function measuredBasisDescriptorBytes(
  rows: readonly Record<string, unknown>[],
): number {
  const bytes = (value: unknown) =>
    typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0;
  const seen = new Set<string>();
  let total = 0;
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : undefined;
    if (!id) return Number.POSITIVE_INFINITY;
    if (!seen.has(id)) {
      seen.add(id);
      total +=
        bytes(row.id) +
        bytes(row.thread_id) +
        bytes(row.turn_id) +
        bytes(row.method) +
        bytes(row.finish_reason) +
        bytes(row.prompt) +
        bytes(row.input_kind ?? 'initial') +
        bytes(row.tool_call_id) +
        bytes(row.tool_name) +
        bytes(row.tool_status) +
        bytes(row.tool_output) +
        bytes(row.tool_error) +
        (typeof row.output_text_bytes === 'number'
          ? row.output_text_bytes
          : 0) +
        bytes(String(row.sequence)) +
        (row.denied_type === 'true' ? 4 : 0);
    }
    total +=
      bytes(row.attachment_kind) +
      bytes(row.attachment_name) +
      bytes(row.attachment_mime) +
      bytes(String(row.attachment_size ?? ''));
    if (total > MAX_BASIS_DESCRIPTOR_BYTES) return total;
  }
  return total;
}

type EventStoreIngressJson =
  | null
  | boolean
  | number
  | string
  | EventStoreIngressJson[]
  | { [key: string]: EventStoreIngressJson };

/**
 * A deliberately tiny path state, not a general path matcher. The only
 * in-memory bytes EventStore may receive above its ordinary event ceiling are
 * attachment bytes at this exact canonical event path: a `turn.started`'s
 * request attachments, or the images a `tool.completed` returned to the model.
 * Both are replaced by blob references before anything persists.
 */
type EventStoreIngressLocation =
  | 'ordinary'
  | 'event-root'
  | 'canonical-attachments'
  | 'canonical-attachment'
  | 'canonical-attachment-data-url';

/** How long one part of a chat's deletion may hold everybody up. */
const DELETE_SLICE_MS = 10;

/** How many live events' pending blob refs/charges are remembered. */
const LIVE_TOOL_IMAGE_REF_MEMORY = 256;

/** An event as it will persist, plus the pending-ref ledger entry to settle. */
type PersistedIngressForm = {
  payload: CanonicalRuntimeEvent;
  blobRefs: string[];
  toolImageKey?: string;
};

/** What one ingress produced, ready to append without re-projection. */
type PreparedEventIngress = {
  event: CanonicalRuntimeEvent;
  requestId: string | null;
  persisted: PersistedIngressForm;
  serializedPayload: string;
  spills: PlannedSpill[];
};

/**
 * Tell the reader of a tool's output which of its images were not kept, and
 * why. An adapter marks a kept image `[image: <name>]` where its bytes were;
 * that marker is rewritten in place, so the output never promises an image
 * the transcript cannot show. Images no marker names get one summary line.
 */
function withToolImageNotes(
  output: unknown,
  notes: ReadonlyArray<{ name: string; reason: string }>,
): unknown {
  const unplaced = new Set(notes);
  const rewrite = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') {
      let text = value;
      for (const note of notes) {
        const marker = `[image: ${note.name}]`;
        if (!text.includes(marker)) continue;
        text = text
          .split(marker)
          .join(`[image not shown: ${note.name} ${note.reason}]`);
        unplaced.delete(note);
      }
      return text;
    }
    if (!value || typeof value !== 'object' || depth > 8) return value;
    if (Array.isArray(value)) return value.map((v) => rewrite(v, depth + 1));
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, rewrite(v, depth + 1)]),
    );
  };
  const rewritten = rewrite(output, 0);
  if (unplaced.size === 0) return rewritten;
  const line = [...unplaced]
    .map((note) => `[image not shown: ${note.name} ${note.reason}]`)
    .join('\n');
  // Every output shape the tool row renders gets the note (see
  // appendToolOutputNote), including a plain object, which the row shows as
  // its JSON.
  return appendToolOutputNote(rewritten, line);
}

/** The event a refusal is about, when its shape allowed reading it. */
export interface EventStoreIngressSubject {
  eventId?: string;
  method?: string;
  threadId?: string;
}

class EventStoreIngressError extends Error {
  /**
   * Identity of the refused event. A residual handler must match this
   * against the event it offered before acting on it (a coalescer flush can
   * surface a different event's refusal).
   */
  readonly subject: EventStoreIngressSubject;
  constructor(reason: string, subject: EventStoreIngressSubject = {}) {
    super(`Runtime event cannot be safely persisted by EventStore: ${reason}.`);
    this.name = 'EventStoreIngressError';
    this.subject = subject;
  }
}

/**
 * station#2210: a deterministic ingress rejection used to carry no identity —
 * the same oversized event failed on every poll and the log could not say
 * WHICH event or WHO published it. Exported so the follow service can tell a
 * deterministic "this value can never fit" failure from a transient one.
 */
export { EventStoreIngressError };

function eventStoreIngressCeilingError(limit: number): EventStoreIngressError {
  return new EventStoreIngressError(
    `it exceeds the ${limit}-byte ingress ceiling`,
  );
}

/**
 * A deliberately small JSON projector used before EventStore serializes a
 * runtime event. It counts the exact compact-JSON UTF-8 byte shape as it
 * walks, while reading only own data descriptors. Consequently an oversized,
 * cyclic, getter-backed, or hostile Proxy value is refused before
 * `JSON.stringify` could allocate its complete payload or invoke user code.
 */
interface EventStoreIngressLimits {
  bytes: number;
  depth: number;
  entries: number;
}

const STORED_EVENT_INGRESS_LIMITS: EventStoreIngressLimits = {
  bytes: MAX_EVENT_STORE_INGRESS_BYTES,
  depth: MAX_EVENT_STORE_INGRESS_DEPTH,
  entries: MAX_EVENT_STORE_INGRESS_PROPERTIES,
};

/**
 * The raw event, before spilling: engine content up to the per-event ceiling
 * (docs/design/event-content-spill.md). The stored form is then held to
 * {@link STORED_EVENT_INGRESS_LIMITS}.
 */
const RAW_EVENT_INGRESS_LIMITS: EventStoreIngressLimits = {
  bytes: MAX_EVENT_CONTENT_BYTES,
  depth: MAX_EVENT_CONTENT_DEPTH,
  entries: MAX_EVENT_CONTENT_CONTAINER_ENTRIES,
};

class BoundedEventStoreIngressProjector {
  private bytes = 0;
  private readonly ancestors = new Set<object>();
  private attachmentBytes = 0;

  constructor(
    private readonly limits: EventStoreIngressLimits = STORED_EVENT_INGRESS_LIMITS,
  ) {}

  project(
    value: unknown,
    options: { allowCanonicalAttachmentDataUrls?: boolean } = {},
  ): EventStoreIngressJson {
    const location =
      options.allowCanonicalAttachmentDataUrls &&
      this.isCanonicalAttachmentBearingEvent(value)
        ? 'event-root'
        : 'ordinary';
    const projected = this.projectValue(value, 0, false, location);
    if (projected === undefined) {
      throw new EventStoreIngressError('the event root is not JSON data');
    }
    return projected;
  }

  private addBytes(bytes: number): void {
    this.bytes += bytes;
    if (this.bytes > this.limits.bytes) {
      throw eventStoreIngressCeilingError(this.limits.bytes);
    }
  }

  private addAscii(value: string): void {
    this.addBytes(value.length);
  }

  /** Count exactly what JSON.stringify emits for a string, without copying it. */
  private addJsonString(value: string): void {
    this.addBytes(2); // quotes
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code === 0x22 || code === 0x5c) {
        this.addBytes(2);
      } else if (
        code === 0x08 ||
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0c ||
        code === 0x0d
      ) {
        this.addBytes(2);
      } else if (code < 0x20) {
        this.addBytes(6);
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          this.addBytes(4);
          index += 1;
        } else {
          // JSON.stringify's well-formed JSON behaviour escapes lone surrogates.
          this.addBytes(6);
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        this.addBytes(6);
      } else if (code < 0x80) {
        this.addBytes(1);
      } else if (code < 0x800) {
        this.addBytes(2);
      } else {
        this.addBytes(3);
      }
    }
  }

  /**
   * This is intentionally descriptor-only. It decides whether the root can
   * receive the narrow attachment allowance without invoking a getter or
   * proxy-provided value read; the full traversal still validates everything.
   */
  private isCanonicalAttachmentBearingEvent(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    const method = this.ownDescriptor(value, 'method');
    return (
      !!method &&
      method.enumerable === true &&
      'value' in method &&
      (method.value === 'turn.started' || method.value === 'tool.completed')
    );
  }

  private acceptCanonicalAttachmentDataUrl(value: string): void {
    // parseChatAttachmentDataUrl owns both the data-URL grammar and the
    // encoded-length ceiling. Keep the explicit length branch so this seam's
    // failure remains clear even if that helper is refactored later.
    if (value.length > CHAT_ATTACHMENT_MAX_DATA_URL_LENGTH) {
      throw new EventStoreIngressError(
        `an attachment exceeds the ${CHAT_ATTACHMENT_MAX_BYTES}-byte limit`,
      );
    }
    const parsed = parseChatAttachmentDataUrl(value);
    if (!parsed || parsed.decodedBytes < 1) {
      throw new EventStoreIngressError('an attachment data URL is invalid');
    }
    if (parsed.decodedBytes > CHAT_ATTACHMENT_MAX_BYTES) {
      throw new EventStoreIngressError(
        `an attachment exceeds the ${CHAT_ATTACHMENT_MAX_BYTES}-byte limit`,
      );
    }
    this.attachmentBytes += parsed.decodedBytes;
    if (this.attachmentBytes > CHAT_ATTACHMENT_MAX_TOTAL_BYTES) {
      throw new EventStoreIngressError(
        `attachments exceed the ${CHAT_ATTACHMENT_MAX_TOTAL_BYTES}-byte combined limit`,
      );
    }
  }

  private projectValue(
    value: unknown,
    depth: number,
    inArray: boolean,
    location: EventStoreIngressLocation,
  ): EventStoreIngressJson | undefined {
    if (value === null) {
      this.addAscii('null');
      return null;
    }
    switch (typeof value) {
      case 'string':
        if (location === 'canonical-attachment-data-url') {
          this.acceptCanonicalAttachmentDataUrl(value);
        } else {
          this.addJsonString(value);
        }
        return value;
      case 'boolean':
        this.addAscii(value ? 'true' : 'false');
        return value;
      case 'number': {
        if (!Number.isFinite(value)) {
          this.addAscii('null');
          return null;
        }
        this.addAscii(String(value));
        return value;
      }
      case 'undefined':
      case 'function':
      case 'symbol':
        if (inArray) {
          this.addAscii('null');
          return null;
        }
        return undefined;
      case 'bigint':
        throw new EventStoreIngressError('it contains a bigint');
      case 'object':
        break;
      default:
        throw new EventStoreIngressError('it contains unsupported data');
    }

    if (depth >= this.limits.depth) {
      throw new EventStoreIngressError('it exceeds the structural depth limit');
    }
    const object = value as object;
    if (this.ancestors.has(object)) {
      throw new EventStoreIngressError('it contains a cycle');
    }
    this.ancestors.add(object);
    try {
      let isArray: boolean;
      try {
        isArray = Array.isArray(object);
      } catch {
        throw new EventStoreIngressError('its array shape cannot be inspected');
      }
      return isArray
        ? this.projectArray(object, depth, location)
        : this.projectObject(object, depth, location);
    } finally {
      this.ancestors.delete(object);
    }
  }

  private ownDescriptor(
    object: object,
    key: string,
  ): PropertyDescriptor | undefined {
    try {
      return Object.getOwnPropertyDescriptor(object, key);
    } catch {
      throw new EventStoreIngressError(
        `its ${JSON.stringify(key)} property descriptor cannot be inspected`,
      );
    }
  }

  private projectArray(
    object: object,
    depth: number,
    location: EventStoreIngressLocation,
  ): EventStoreIngressJson[] {
    const lengthDescriptor = this.ownDescriptor(object, 'length');
    if (
      !lengthDescriptor ||
      !('value' in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      throw new EventStoreIngressError(
        'its array length is not safe JSON data',
      );
    }
    const length = lengthDescriptor.value;
    if (length > this.limits.entries) {
      throw new EventStoreIngressError('it exceeds the structural array limit');
    }
    if (
      location === 'canonical-attachments' &&
      length > CHAT_ATTACHMENT_MAX_COUNT
    ) {
      throw new EventStoreIngressError(
        `it has more than ${CHAT_ATTACHMENT_MAX_COUNT} attachments`,
      );
    }
    const projected: EventStoreIngressJson[] = [];
    this.addAscii('[');
    for (let index = 0; index < length; index += 1) {
      if (index > 0) this.addAscii(',');
      const descriptor = this.ownDescriptor(object, String(index));
      if (descriptor && !('value' in descriptor)) {
        throw new EventStoreIngressError(
          `its ${JSON.stringify(String(index))} array item is an accessor`,
        );
      }
      projected.push(
        this.projectValue(
          descriptor?.value,
          depth + 1,
          true,
          location === 'canonical-attachments'
            ? 'canonical-attachment'
            : 'ordinary',
        ) ?? null,
      );
    }
    this.addAscii(']');
    return projected;
  }

  private projectObject(
    object: object,
    depth: number,
    location: EventStoreIngressLocation,
  ): { [key: string]: EventStoreIngressJson } {
    let keys: readonly PropertyKey[];
    try {
      keys = Reflect.ownKeys(object);
    } catch {
      throw new EventStoreIngressError('its own keys cannot be inspected');
    }
    if (keys.length > this.limits.entries) {
      throw new EventStoreIngressError(
        'it exceeds the structural property limit',
      );
    }
    const projected: { [key: string]: EventStoreIngressJson } = {};
    let properties = 0;
    this.addAscii('{');
    for (const key of keys) {
      if (typeof key !== 'string') continue;
      const descriptor = this.ownDescriptor(object, key);
      if (!descriptor?.enumerable) continue;
      if (!('value' in descriptor)) {
        throw new EventStoreIngressError(
          `its ${JSON.stringify(key)} property is an accessor`,
        );
      }
      const value = descriptor.value;
      if (
        value === undefined ||
        typeof value === 'function' ||
        typeof value === 'symbol'
      ) {
        continue;
      }
      properties += 1;
      if (properties > this.limits.entries) {
        throw new EventStoreIngressError(
          'it exceeds the structural property limit',
        );
      }
      if (properties > 1) this.addAscii(',');
      this.addJsonString(key);
      this.addAscii(':');
      const childLocation: EventStoreIngressLocation =
        location === 'event-root' && key === 'attachments'
          ? 'canonical-attachments'
          : location === 'canonical-attachment' && key === 'dataUrl'
            ? 'canonical-attachment-data-url'
            : 'ordinary';
      const child = this.projectValue(value, depth + 1, false, childLocation);
      // The primitive omission cases above were handled before writing the key.
      if (child === undefined) {
        throw new EventStoreIngressError('it contains unsupported object data');
      }
      // Assignment to `__proto__` would mutate this projector's prototype
      // instead of preserving the JSON own property.
      Object.defineProperty(projected, key, {
        configurable: true,
        enumerable: true,
        value: child,
        writable: true,
      });
    }
    this.addAscii('}');
    return projected;
  }
}
const SQLITE_SLOW_STATEMENT_MS = 5;

function slowSqliteStatementLabel(operation: string): string {
  // Skip this formatter, endSyncWork and the observer/proxy frames.
  const site = getCallSites(5, { sourceMap: true })[4];
  return site
    ? `event-store.sqlite.${site.functionName || 'statement'}:${site.lineNumber}:${site.columnNumber}.${operation}`
    : `event-store.sqlite.${operation}`;
}

const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (
    path: string,
    options?: { timeout?: number; readOnly?: boolean },
  ) => {
    /** node:sqlite: true while any transaction or savepoint is open. */
    readonly isTransaction: boolean;
    exec(sql: string): void;
    prepare(sql: string): {
      run: (...args: unknown[]) => unknown;
      get: (...args: unknown[]) => Record<string, SQLOutputValue> | undefined;
      all: (...args: unknown[]) => Record<string, SQLOutputValue>[];
      readonly sourceSQL: string;
      iterate: StatementSync['iterate'];
    };
    close(): void;
    function(
      name: string,
      options: { deterministic?: boolean },
      fn: (...args: SQLOutputValue[]) => SQLOutputValue,
    ): void;
  };
};

export interface PersistedRuntimeEvent {
  id: string;
  provider: string;
  threadId: string;
  turnId?: string;
  method: string;
  payload: CanonicalRuntimeEvent;
  createdAt: string;
  /** Station ingestion time; absent on rows written before archive#4135. */
  observedAt?: string;
  /** Monotonic within `threadId` only — see {@link PersistedRuntimeEvent.globalSequence}. */
  sequence: number;
  /**
   * Monotonic across every thread (archive#1092). The resume cursor for the
   * `/api/orchestration/events` SSE stream: it is what the route sets as the
   * frame's `id:` and what a reconnecting client sends back as
   * `Last-Event-ID`, so ordering must hold across sessions, not just within
   * one.
   */
  globalSequence: number;
  /**
   * Set only by a BOUNDED read whose budget withheld part of the stored
   * payload (archive#3386) — never persisted, and never set by a full read.
   * Its absence is therefore a fact about this read, not a default.
   */
  elided?: RuntimeEventElisionReason;
}

/** Exact turn.started row stripped to the only safe user-input read fields. */
export interface UserInputEventDescriptor {
  eventId: string;
  threadId: string;
  turnId?: string;
  method: string;
  inputKind?: 'initial' | 'steer';
  prompt?: string;
  attachments: ReadonlyArray<{ name: string; mimeType: string; size: number }>;
}

export interface PersistedRuntimeEventPage {
  events: PersistedRuntimeEvent[];
  hasMore: boolean;
  nextSequence: number;
  /** The thread's `MAX(sequence)`, read in the same snapshot as `events`. */
  highWaterSequence: number;
}
export interface PersistedRuntimeEventReplayDescriptor {
  threadId: string;
  globalSequence: number;
  /** Exact UTF-8 bytes of the JSON data field emitted for this replay frame. */
  serializedFrameBytes: number;
}

export interface PersistedRuntimeEventWindow {
  events: PersistedRuntimeEvent[];
  hasMore: boolean;
  nextCursor?: string;
  /** See `OrchestrationSessionEventWindow.turnStartDetached`. */
  turnStartDetached?: true;
  /** Highest stream sequence for this thread at the same read boundary. */
  watermark: number;
}

export type { ConversationForkProvenance };

interface ForkContextReferenceRow {
  target_conversation_id: string;
  fork_event_id: string;
  source_conversation_id: string;
  source_agent: string;
  target_agent: string;
  owner_user_id: string;
  tenant_key: string;
  project_slug: string | null;
  requested_project_slug: string | null;
  requested_branch_point_turn_id: string | null;
  idempotency_key: string | null;
  context_digest: string;
  state: ConversationForkContextReference['state'];
  created_at: string;
}
const FORK_CONTEXT_REFERENCE_COLUMNS = `target_conversation_id, fork_event_id, source_conversation_id,
  source_agent, target_agent, owner_user_id, tenant_key, project_slug, requested_project_slug,
  requested_branch_point_turn_id, idempotency_key, context_digest, state, created_at`;

function forkContextReference(
  row: ForkContextReferenceRow,
): ConversationForkContextReference {
  return {
    targetConversationId: row.target_conversation_id,
    forkEventId: row.fork_event_id,
    sourceConversationId: row.source_conversation_id,
    sourceAgent: row.source_agent,
    targetAgent: row.target_agent,
    ownerUserId: row.owner_user_id,
    ...(row.tenant_key ? { tenantId: row.tenant_key } : {}),
    ...(row.project_slug !== null ? { projectSlug: row.project_slug } : {}),
    ...(row.requested_project_slug !== null
      ? { requestedProjectSlug: row.requested_project_slug }
      : {}),
    ...(row.requested_branch_point_turn_id !== null
      ? { requestedBranchPointTurnId: row.requested_branch_point_turn_id }
      : {}),
    ...(row.idempotency_key !== null
      ? { idempotencyKey: row.idempotency_key }
      : {}),
    digest: row.context_digest,
    state: row.state,
    createdAt: row.created_at,
  };
}

const SESSION_STATE_FACT_METHODS = [
  'request.opened',
  'request.resolved',
  'runtime.error',
  'session.exited',
  'session.stop-settled',
  'session.state-changed',
  'turn.aborted',
  'turn.completed',
  'turn.started',
] as const;

const SESSION_EVENT_WINDOW_MAX_EVENTS = 150;
/**
 * How many bound threads the blob route will put through the session-read
 * predicate. Small on purpose: one owner needs one readable thread to pass,
 * and the cap is what keeps an authorized read off O(bindings).
 */
const ATTACHMENT_CANDIDATE_THREAD_LIMIT = 4;
const SNAPSHOT_TOOL_OUTPUT_MAX_CHARS = 84;
/** Station's own HTML render tool, under every name it is exposed as. */
/**
 * Per-event ceiling for a window read. Sized to clear the 16 KiB transcript
 * chunks the session sources persist (`MAX_TEXT_CHUNK_BYTES` in
 * `claude-transcript-session-source.ts` / `codex-rollout-session-source.ts`):
 * at 4 KiB every one of those deltas stripped to identity fields and any
 * turn whose text lived only in them vanished from the transcript while its
 * short user prompt survived. The window-wide
 * `SESSION_EVENT_WINDOW_MAX_SERIALIZED_BYTES` budget still bounds each page;
 * this ceiling only decides when a single event stops being an event.
 */
const SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES = 24_576;
/**
 * A `turn.completed` carries the turn's full reply text, so it gets the same
 * headroom on every window path (the newest-first path always allowed it;
 * the turn and conversation paths did not, and dropped long replies there).
 */
const TURN_COMPLETED_SNAPSHOT_MAX_BYTES = 48_000;
const SESSION_EVENT_WINDOW_MAX_SERIALIZED_BYTES = 56_000;
/** Hard complete JSON response budget for one authenticated event window. */
export const SESSION_EVENT_WINDOW_MAX_RESPONSE_BYTES = 64_000;

function persistedRequestId(event: CanonicalRuntimeEvent): string | null {
  if (
    event.method !== 'request.opened' &&
    event.method !== 'request.resolved'
  ) {
    return null;
  }
  try {
    return canonicalPersistedRequestId(event.requestId);
  } catch {
    throw new Error(
      `Cannot persist ${event.method} without a non-empty request identity`,
    );
  }
}

/** Cursor mode survives a reconnect or client upgrade; old cursors keep their order. */
function requestsNewestWindow(options: {
  cursor?: string;
  direction?: 'newest';
}): boolean {
  if (!options.cursor) return options.direction === 'newest';
  try {
    return (
      JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8'))
        ?.kind === 'newest-event-window-v1'
    );
  } catch {
    return false;
  }
}

interface EventWindowCursor {
  createdAt: string;
  turnId: string;
  eventSequence?: number;
  newestCreatedAt?: string;
  newestTurnId?: string;
}

/**
 * A lineage pin names the immutable lineage prefix a cursor was minted
 * against WITHOUT embedding every session id: the cursor grows with the
 * lineage otherwise (one ~36-char id per continued session), and past ~7
 * sessions the route's 512-char cursor cap rejects the server's own cursor
 * with `Invalid event window` on the next page. `size` is the pinned prefix
 * length; `hash` authenticates it against the live lineage at decode time,
 * so a cursor minted for one conversation can never page another's prefix.
 */
interface LineagePin {
  lineageSize: number;
  lineageHash: string;
}

/** 128-bit lineage authenticator: collision-infeasible, cursor-compact. */
const LINEAGE_HASH_HEX_CHARS = 32;

function hashLineageThreadIds(threadIds: readonly string[]): string {
  return createHash('sha256')
    .update(threadIds.join('\0'), 'utf8')
    .digest('hex')
    .slice(0, LINEAGE_HASH_HEX_CHARS);
}

function pinLineageThreadIds(threadIds: readonly string[]): LineagePin {
  return {
    lineageSize: threadIds.length,
    lineageHash: hashLineageThreadIds(threadIds),
  };
}

/**
 * Resolve the immutable lineage prefix a cursor pins: cursors minted before
 * the pin carry the ids themselves (accepted unchanged); newer ones carry
 * the pin and resolve against the live lineage. Either way the result is
 * the pinned prefix, or the cursor is invalid. A continuation that appended
 * a child since the cursor was minted keeps paging the pinned prefix; the
 * next head reload discovers the child separately.
 */
function resolvePinnedLineagePrefix(
  parsed: Record<string, unknown>,
  threadIds: readonly string[],
): string[] | undefined {
  if (parsed.threadIds !== undefined) {
    if (
      !Array.isArray(parsed.threadIds) ||
      parsed.threadIds.length === 0 ||
      !parsed.threadIds.every((id: unknown) => typeof id === 'string') ||
      parsed.threadIds.length > threadIds.length ||
      (parsed.threadIds as string[]).some(
        (id: string, index: number) => id !== threadIds[index],
      )
    ) {
      return undefined;
    }
    return [...(parsed.threadIds as string[])];
  }
  if (
    !Number.isSafeInteger(parsed.lineageSize) ||
    typeof parsed.lineageHash !== 'string' ||
    (parsed.lineageSize as number) < 1 ||
    (parsed.lineageSize as number) > threadIds.length ||
    (parsed.lineageHash as string).length !== LINEAGE_HASH_HEX_CHARS
  ) {
    return undefined;
  }
  const prefix = threadIds.slice(0, parsed.lineageSize as number);
  if (hashLineageThreadIds(prefix) !== parsed.lineageHash) return undefined;
  return [...prefix];
}

/** Opaque global-sequence cursor for an ordered conversation lineage window. */
interface ConversationEventWindowCursor {
  threadIds: string[];
  beforeGlobalSequence: number;
  watermark: number;
  rangeStartGlobalSequence?: number;
  rangeEndExclusive?: number;
  afterGlobalSequence?: number;
  olderTurnsRemain?: boolean;
}

function encodeConversationEventWindowCursor(
  cursor: ConversationEventWindowCursor,
): string {
  const { threadIds, ...rest } = cursor;
  return Buffer.from(
    JSON.stringify({ ...rest, ...pinLineageThreadIds(threadIds) }),
    'utf8',
  ).toString('base64url');
}

function decodeConversationEventWindowCursor(
  value: string | undefined,
  threadIds: readonly string[],
): ConversationEventWindowCursor | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Number.isSafeInteger(parsed.beforeGlobalSequence) ||
      !Number.isSafeInteger(parsed.watermark) ||
      parsed.beforeGlobalSequence < 1 ||
      parsed.watermark < parsed.beforeGlobalSequence ||
      (parsed.olderTurnsRemain !== undefined &&
        typeof parsed.olderTurnsRemain !== 'boolean') ||
      !validConversationRangeCursor(parsed)
    ) {
      throw new Error('invalid');
    }
    const pinned = resolvePinnedLineagePrefix(
      parsed as Record<string, unknown>,
      threadIds,
    );
    if (!pinned) throw new Error('invalid');
    // Rebuild explicitly: the pin fields and any other unknown members of
    // the opaque token must not ride along into the reader.
    const cursor: ConversationEventWindowCursor = {
      threadIds: pinned,
      beforeGlobalSequence: parsed.beforeGlobalSequence,
      watermark: parsed.watermark,
    };
    if (parsed.rangeStartGlobalSequence !== undefined)
      cursor.rangeStartGlobalSequence = parsed.rangeStartGlobalSequence;
    if (parsed.rangeEndExclusive !== undefined)
      cursor.rangeEndExclusive = parsed.rangeEndExclusive;
    if (parsed.afterGlobalSequence !== undefined)
      cursor.afterGlobalSequence = parsed.afterGlobalSequence;
    if (parsed.olderTurnsRemain !== undefined)
      cursor.olderTurnsRemain = parsed.olderTurnsRemain;
    return cursor;
  } catch {
    throw new Error('Conversation event window cursor is invalid');
  }
}

function validConversationRangeCursor(value: Record<string, unknown>): boolean {
  const present = [
    value.rangeStartGlobalSequence,
    value.rangeEndExclusive,
    value.afterGlobalSequence,
  ].filter((item) => item !== undefined);
  if (present.length === 0) return true;
  if (present.length !== 3 || !present.every(Number.isSafeInteger))
    return false;
  return (
    (value.rangeStartGlobalSequence as number) >= 1 &&
    (value.afterGlobalSequence as number) >=
      (value.rangeStartGlobalSequence as number) &&
    (value.afterGlobalSequence as number) <
      (value.rangeEndExclusive as number) &&
    (value.rangeEndExclusive as number) <= (value.watermark as number) + 1
  );
}

function encodeEventWindowCursor(
  threadId: string,
  cursor: EventWindowCursor,
): string {
  return Buffer.from(JSON.stringify({ threadId, ...cursor })).toString(
    'base64url',
  );
}

function decodeEventWindowCursor(
  value: string | undefined,
  threadId: string,
): EventWindowCursor | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const hasContinuation =
      parsed.eventSequence === undefined &&
      parsed.newestCreatedAt === undefined &&
      parsed.newestTurnId === undefined
        ? true
        : Number.isInteger(parsed.eventSequence) &&
          (parsed.eventSequence as number) >= 0 &&
          typeof parsed.newestCreatedAt === 'string' &&
          typeof parsed.newestTurnId === 'string';
    return parsed.threadId === threadId &&
      typeof parsed.createdAt === 'string' &&
      typeof parsed.turnId === 'string' &&
      hasContinuation
      ? {
          createdAt: parsed.createdAt,
          turnId: parsed.turnId,
          ...(parsed.eventSequence === undefined
            ? {}
            : {
                eventSequence: parsed.eventSequence as number,
                newestCreatedAt: parsed.newestCreatedAt as string,
                newestTurnId: parsed.newestTurnId as string,
              }),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Cuts one snapshot text field to its ceiling and reports whether it cut. */
/** An output as an excerpt shows it: text as is, references as previews. */
function displayedSnapshotOutput(output: unknown): string {
  if (typeof output === 'string') return output;
  const shown = runtimeEventContentForDisplay(output);
  return typeof shown === 'string' ? shown : JSON.stringify(shown);
}

function sliceSnapshotText(value: unknown): { text: string; cut: boolean } {
  const text = String(value);
  return {
    text: text.slice(0, SNAPSHOT_TOOL_OUTPUT_MAX_CHARS),
    cut: text.length > SNAPSHOT_TOOL_OUTPUT_MAX_CHARS,
  };
}

/**
 * Bounds one event for a window read, and — archive#3386 — SAYS SO when it
 * bounded it. Both budgets here used to be silent: a `tool.completed` came
 * back cut to 84 characters with no mark, and any payload over the
 * per-event ceiling came back as identity fields alone, which is how a
 * pasted image over ~3 KB lost both its prompt and its chip on restore
 * (archive#3374).
 * From the client, a stripped payload and a payload that never had those
 * fields are the same bytes.
 */
function snapshotEvent(
  event: PersistedRuntimeEvent,
  maxBytes = SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES,
): PersistedRuntimeEvent {
  const payload = event.payload as unknown as Record<string, unknown>;
  let outputCut = false;
  let snapshotPayload = payload;
  // Only Station-stamped definition metadata can retain a bounded App envelope.
  // Server result metadata cannot expand ordinary history windows.
  const result = payload.output;
  if (
    event.method === 'tool.completed' &&
    payload.status === 'success' &&
    !payload.error &&
    typeof payload.toolName === 'string' &&
    parseMcpToolRef(payload.toolName) &&
    typeof payload.mcpAppResourceUri === 'string' &&
    isSuccessfulMcpResult(result) &&
    Buffer.byteLength(JSON.stringify(payload)) <= maxBytes
  )
    return event;
  if (event.method === 'tool.completed') {
    // archive#3427: an empty-string error is a tool that failed with no
    // message — a fact about the run, not the absence of one — so it is
    // preserved the same way an empty-string output already was; a
    // truthiness guard on `error` alone used to drop it from the snapshot.
    //
    // `error` and `output` are still NOT handled identically below, and this
    // reads persisted JSON as `Record<string, unknown>`, not the contract
    // type, so both can genuinely be `null`/`0`/`false`/structured on disk —
    // that's what makes both cases reachable. Both now agree on `null`:
    // rather than let `sliceSnapshotText`'s `String(value)` fabricate the
    // four-character string `"null"`, a `null` value is left exactly as
    // sent, via the `...payload` spread below (no override is produced for
    // it). `null` here is a value the producer SENT — it says nothing about
    // intent (this function does not know whether "the tool returned JSON
    // null" and "the tool returned nothing" are different facts to whoever
    // produced the event); "nothing was sent at all" is the separate
    // `payload.output === undefined` half of the same check below, not this
    // one. Where `error` and `output` diverge is *why* each is narrowed: `error` is
    // contract-typed `string | undefined`, so any other shape on disk is
    // unexpected data, and is left completely untouched (not just `null`) —
    // narrowed to `typeof === 'string'`, nothing else is transformed.
    // `output` is contract-typed `unknown`, and real producers legitimately
    // emit structured values (e.g. `claude-transcript-session-source.ts`'s
    // `output: raw.content`), so a non-null, non-string `output` is
    // JSON-serialised rather than left alone — archive#3462 — preserving a
    // structured tool result instead of reading it back as the fixed string
    // `"[object Object]"`. A string `output` passes through without
    // JSON-quoting it (no double-encoding: a string result must not come
    // back wrapped in extra `"`s) — it is still sliced at the same 84-char
    // ceiling below, same as every other shape, so "unchanged" would
    // overstate it.
    //
    // The per-field ceiling itself (84 chars) is unchanged for either field.
    // What changed is which values reach it: the old `String(value)` gave a
    // non-string `output` a small, roughly fixed size — `"[object Object]"`
    // is 15 chars for any object, which never hit the ceiling, though
    // `String([...])`'s comma-joined list could. The JSON-serialised form is
    // usually longer and hits it far more often, so a window of
    // `tool.completed` events carrying structured output is now measurably
    // larger than before — up to +69 chars each (84 vs. 15), and more bytes
    // than that for non-ASCII, since `JSON.stringify` does not escape it and
    // the budgets below are counted in UTF-8 bytes — against both
    // `SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES` (this function's own 4 KB
    // per-event ceiling, below) and `SESSION_EVENT_WINDOW_MAX_SERIALIZED_BYTES`
    // (the caller's window-wide budget). That can make a window read hit its
    // byte budget and paginate sooner than it used to for the same events —
    // not silent data loss: `listEventWindowByTurn` already reports that as
    // `hasMore`/`nextCursor`, same as it does for any other byte-budget
    // crossing.
    // A spilled output or error is already a small reference that the
    // client resolves on demand; its stamps were derived at ingress.
    const error =
      typeof payload.error === 'string'
        ? sliceSnapshotText(payload.error)
        : undefined;
    // A nested reference (an MCP `{content:[{text: ref}]}`) or an
    // unavailable marker shows in the excerpt as its marked preview text,
    // never as the raw reference object.
    const output =
      payload.output === undefined ||
      payload.output === null ||
      isRuntimeEventContentRef(payload.output)
        ? undefined
        : sliceSnapshotText(displayedSnapshotOutput(payload.output));
    outputCut = Boolean(error?.cut) || Boolean(output?.cut);
    // Page references are bounded display metadata, like attachment refs.
    // Keep them outside the ordinary 84-character tool-output excerpt.
    const pageReference =
      typeof payload.toolName === 'string' &&
      stationControlToolName(payload.toolName) === 'html_render'
        ? htmlReplyReference(payload.output)
        : undefined;
    // A station-control refusal is the tool's whole result, as JSON: the
    // excerpt below no longer parses, so its code and sentence ride along
    // whole (bounded), read from the full text before the cut.
    const toolName =
      typeof payload.toolName === 'string' ? payload.toolName : undefined;
    const refusal =
      parseStationControlRefusal(toolName, payload.error) ??
      parseStationControlRefusal(toolName, payload.output);
    const appearance = appearanceProposalReferenceOfEvent(event.payload);
    snapshotPayload = {
      ...payload,
      ...(appearance
        ? { appearanceProposal: appearance }
        : { appearanceProposal: undefined }),
      ...(pageReference ? { htmlReply: pageReference } : {}),
      ...(refusal ? { stationControlRefusal: refusal } : {}),
      ...(error ? { error: error.text } : {}),
      ...(output ? { output: output.text } : {}),
    };
  }
  if (Buffer.byteLength(JSON.stringify(snapshotPayload)) <= maxBytes) {
    return {
      ...event,
      payload: snapshotPayload as unknown as CanonicalRuntimeEvent,
      ...(outputCut ? { elided: 'output_limit' as const } : {}),
    };
  }
  return {
    ...event,
    payload: {
      eventId: event.payload.eventId,
      provider: event.payload.provider,
      threadId: event.payload.threadId,
      turnId: event.payload.turnId,
      createdAt: event.payload.createdAt,
      method: event.payload.method,
    } as CanonicalRuntimeEvent,
    // `byte_limit` supersedes a same-event `output_limit`: the cut fields are
    // gone with the rest of the payload, so naming the narrower budget would
    // understate what this read withheld.
    elided: 'byte_limit',
  };
}

/**
 * archive#3433 round 2: moving the persist instruments outside the savepoint
 * try (archive#3386's shape) stopped a throwing instrument from masking a
 * committed insert as a rollback — but a throwing instrument here still
 * propagated out of `appendEvent`/`appendEventIfAbsent` themselves, to
 * callers that do not catch (`runtime-initialize.ts`,
 * `orchestration-service.ts` (two call sites), `orchestration-session-
 * state.ts`, `attached-session-follow-service.ts` — none of them wrap the
 * call). A committed, successful append must not fail its
 * caller because an OTel exporter is unreachable — the same rule
 * `attachment-blob-store.ts`'s `count()` already enforces for this file's
 * sibling persistence path: "Telemetry observes persistence; it never
 * decides it."
 *
 * The instruments are passed as thunks, not values, for the same reason
 * `count()`'s are: a partial test double of the metrics module that omits
 * this export makes the property access itself throw, and that access must
 * happen inside the try below to be caught, not at the call site.
 */
function observeEventPersisted(
  counter: () => {
    add: (value: number, attributes?: Record<string, string>) => void;
  },
  duration: () => {
    record: (value: number, attributes?: Record<string, string>) => void;
  },
  durationMs: number,
  attributes: Record<string, string>,
): void {
  try {
    counter().add(1, attributes);
  } catch {
    // Observation only.
  }
  try {
    duration().record(durationMs, attributes);
  } catch {
    // Observation only.
  }
}

export interface ConversationHistoryCursor {
  updatedAt: string;
  threadId: string;
}

export interface ConversationHistoryRecord {
  threadId: string;
  conversationId: string;
  environmentId?: string;
  ownerUserId?: string;
  tenantId?: string;
  agentSlug?: string;
  title: string;
  /** Where `title` came from; absent for a row written before #4266. */
  titleSource?: ConversationHistoryTitleSource;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where a runtime conversation's history title came from (#4266): derived from
 * a prompt, supplied with the start (a delegation title), generated by the
 * title model, or given by a person. Only a `'prompt'` (or legacy NULL) title
 * is ever replaced. `'user'` is never stored in the history row: it marks a
 * name read from `orchestration_conversation_names`.
 */
export type ConversationHistoryTitleSource =
  | 'user'
  | 'prompt'
  | 'provider'
  | 'generated';

/** A NULL source is a pre-#4266 prompt- or start-derived title. */
function isReplaceableTitleSource(value: unknown): boolean {
  return value === null || value === undefined || value === 'prompt';
}

export interface ConversationHistoryPage {
  records: ConversationHistoryRecord[];
  hasMore: boolean;
  nextCursor?: ConversationHistoryCursor;
}

export interface ConversationHistoryUpgrade {
  status: 'complete';
  quarantinedCount: number;
}

export interface ConversationHistoryQuarantineRecord {
  threadId: string;
  reason: 'unbound';
  recordedAt: string;
}

/**
 * Legacy dedup soft cap, re-exported for the `/chat` facade.
 */
export { TURN_DEDUP_MAX_ENTRIES };

const NATIVE_INVOCATION_TERMINAL_RETENTION = 1000;
const VOICE_TURN_TERMINAL_RETENTION = 1000;
const NATIVE_INVOCATION_STARTUP_ATTEMPTS = 8;
/**
 * Legacy message projection work per event-loop task. This caps both the
 * read and the write transaction, so a large pre-search home cannot wedge
 * startup by replaying its complete event ledger at once.
 */
export const MESSAGE_SEARCH_BACKFILL_EVENT_BATCH_SIZE = 500;
/** Events walked in one step; only the turns that end in it are read. */
const WHOLE_REPLY_BACKFILL_WINDOW = 1_000;

/**
 * One year adds 0.000000365 to FTS5's ascending score: enough to settle an
 * equal textual match by recency, but too small to displace material BM25
 * relevance. Keep this explicit so ranking does not drift by accident.
 */
export { MESSAGE_SEARCH_RECENCY_SCORE_PER_DAY } from './transcript-search-queries.js';

type MessageSearchProjection = {
  table: string;
  projectionTable: string;
  backfillTable: string;
  cjkAware: boolean;
};

const MESSAGE_SEARCH_PROJECTIONS: readonly MessageSearchProjection[] = [
  {
    table: 'orchestration_message_search_v3',
    projectionTable: 'orchestration_message_search_projection_v3',
    backfillTable: 'orchestration_message_search_backfill_v3',
    cjkAware: true,
  },
  {
    table: 'orchestration_message_search_v2',
    projectionTable: 'orchestration_message_search_projection',
    backfillTable: 'orchestration_message_search_backfill',
    cjkAware: false,
  },
];
const nativeInvocationStartupBackoff = new Int32Array(
  new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
);

export class NativeInvocationStartupUnavailableError extends Error {
  constructor() {
    super('Native invocation run recovery is temporarily unavailable.');
    this.name = 'NativeInvocationStartupUnavailableError';
  }
}

export class VoiceTurnStartupUnavailableError extends Error {
  constructor() {
    super('Voice turn run recovery is temporarily unavailable.');
    this.name = 'VoiceTurnStartupUnavailableError';
  }
}

/**
 * The reactive path's typed corruption failure (archive#3219). There is no
 * per-boot `PRAGMA quick_check` any more — that check cost O(database size)
 * on every start and could not see damage arriving after boot. Corruption is
 * now classified where SQLite itself raises it (`explicitCorruption`), and a
 * constructor whose migration dies on a corrupt store translates that verdict
 * into this error, with the raw SQLite failure as `cause`.
 */
/**
 * #2310 review F3: the phase that refused a `rejected` command. Server-
 * internal (persisted, never returned on a receipt).
 */
export type CommandRefusalPhase = 'authorization' | 'execution';

/**
 * #3075: the events that are readable transcript content, the ones that move
 * a conversation's content version: a person's prompt, assistant text, a
 * tool result, host images, and a turn finishing, ending unfinished or
 * failing. Lifecycle bookkeeping (start, stop, exit, restore, state and
 * metadata changes) never is.
 */
const READABLE_CONTENT_METHODS = new Set([
  'content.text-delta',
  'tool.completed',
  'content.host-images',
  'turn.completed',
  'turn.aborted',
  'runtime.error',
]);
function isReadableContentEvent(event: CanonicalRuntimeEvent): boolean {
  if (READABLE_CONTENT_METHODS.has(event.method)) return true;
  return (
    event.method === 'turn.started' &&
    typeof event.prompt === 'string' &&
    event.prompt.length > 0 &&
    !isProviderTriggeredTurn(event)
  );
}
/** Threads per committed batch of the content-projection backfill. */
export const THREAD_CONTENT_BACKFILL_BATCH = 500;
/** {@link isReadableContentEvent} over stored rows (alias `e`). */
const READABLE_CONTENT_EVENT_SQL = `(e.method IN (${[
  ...READABLE_CONTENT_METHODS,
]
  .map((method) => `'${method}'`)
  .join(', ')}) OR (e.method = 'turn.started'
  AND json_valid(e.payload)
  AND json_type(e.payload, '$.prompt') = 'text'
  AND length(json_extract(e.payload, '$.prompt')) > 0
  AND COALESCE(json_extract(e.payload, '$.metadata.trigger'), '') <> '${PROVIDER_TURN_TRIGGER}'))`;
/**
 * The next thread after the backfill's cursor: one seek into the thread
 * index, never a read of the thread's events.
 */
export const THREAD_CONTENT_BACKFILL_NEXT_THREAD_SQL = `SELECT MIN(thread_id) AS thread_id
  FROM orchestration_events WHERE thread_id > ?`;
/**
 * One thread's content version at or below the cutoff: a walk back over
 * `idx_events_thread_global_sequence` from the thread's newest event at the
 * cutoff to its newest readable one. Pinned to that index because a range or
 * per-method plan over the whole table (`idx_events_method`) reads every
 * readable event in the store for each call.
 */
export const THREAD_CONTENT_BACKFILL_PROJECT_SQL = `INSERT INTO orchestration_thread_content (thread_id, content_sequence)
  SELECT e.thread_id, e.global_sequence
  FROM orchestration_events e INDEXED BY idx_events_thread_global_sequence
  WHERE e.thread_id = ? AND e.global_sequence <= ?
    AND ${READABLE_CONTENT_EVENT_SQL}
  ORDER BY e.global_sequence DESC
  LIMIT 1
  ON CONFLICT(thread_id) DO UPDATE SET
    content_sequence = MAX(content_sequence, excluded.content_sequence)`;

type SteerReceiptInput = {
  threadId: string;
  clientInputId: string;
  input: string;
  turnId?: string;
  childId?: string;
  attachmentRefs?: readonly StagedAttachmentReference[];
};
type ChildSteerReceiptInput = SteerReceiptInput & {
  childId: string;
  turnId: string;
};

export class EventStoreIntegrityError extends Error {
  readonly code = 'STATION_EVENT_STORE_CORRUPT';

  constructor(options?: { cause?: unknown }) {
    super(
      'Station orchestration data failed integrity validation. Stop every Station using this home, then restore a validated backup with `station home restore --from=<backup-dir> --confirm`.',
      options,
    );
    this.name = 'EventStoreIntegrityError';
  }
}

/**
 * archive#4075 stage 2: thrown by {@link EventStore.appendEvent} /
 * {@link EventStore.appendEventIfAbsent} when an ownership-shaped event
 * (`session.started`/`session.configured`) carrying a `metadata.userId`
 * disagrees with the thread's already-established owner
 * ({@link EventStore.findSessionOwnerUserId}). Attribution is immutable once
 * recorded — see the append-time guard for the full argument.
 */
export class SessionOwnershipConflictError extends Error {
  constructor(
    readonly threadId: string,
    readonly existingOwnerUserId: string,
    readonly attemptedOwnerUserId: string,
  ) {
    super(
      `Session ${threadId} is already owned by ${JSON.stringify(existingOwnerUserId)}; refusing to append an ownership-shaped event attributing it to ${JSON.stringify(attemptedOwnerUserId)}`,
    );
    this.name = 'SessionOwnershipConflictError';
  }
}

/** A malformed immutable work-item row is never projected to a caller. */
export class SessionWorkItemObservationCorruptionError extends Error {
  constructor() {
    super('Session work-item observations are corrupt.');
    this.name = 'SessionWorkItemObservationCorruptionError';
  }
}

type SessionWorkItemTerminalAdmission =
  | {
      kind: 'association';
      claim: SessionWorkItemAdmissionClaim;
      association: SessionWorkItemAssociation;
    }
  | { kind: 'closed'; claim: SessionWorkItemAdmissionClaim };

type SessionWorkItemAssociationMetadataRow = Record<string, unknown>;

/**
 * #2309: a process-local observer of this store's committed writes, for an
 * in-memory projection that must see EVERY writer — not only the service's
 * `publishCanonicalEvent` (attached-follow, fork provenance and boot recovery
 * append here directly).
 *
 * Callbacks run synchronously after the row is durable and are isolated: a
 * throwing observer never fails the write, so an observer owns its own error
 * reporting. `deferred`
 * is true when the append ran inside a caller's still-open outer
 * transaction, whose rollback could still retract it; an observer must not
 * fold such an event and should instead re-read the thread's durable state.
 */
export interface EventStoreCommitObserver {
  eventCommitted?(input: {
    event: CanonicalRuntimeEvent;
    globalSequence: number;
    deferred: boolean;
  }): void;
  /** Capture private read audience before deletion; callback runs only after commit. */
  threadDeleting?(threadId: string): (() => void) | undefined;
  inboxChanged?(conversationId: string): void;
  /** `deleteThread` removed every durable fact of `threadId`. */
  threadDeleted?(threadId: string): void;
  /**
   * Conversation lineage may have gained or confirmed `sessionId` under
   * `conversationId`. Invalidation only; re-read the lineage to learn more.
   */
  lineageChanged?(input: { conversationId: string; sessionId: string }): void;
}

type CascadeStopOwner = {
  custody: 'local' | 'peer' | 'unknown' | 'settled';
  reason: string;
  owner?: { pid: number; birth?: string };
  snapshot: string;
};

/** #2309: see {@link EventStore.readTurnActivitySeed}. */
export interface TurnActivitySeed {
  head?: { globalSequence: number; createdAt: string };
  /** #2324: `trigger` is read from the turn's first `turn.started`. */
  openTurn?: { startedAt: string; invocationId?: string; trigger?: 'provider' };
  tools: Array<{
    method: 'tool.started' | 'tool.completed';
    callId: string;
    name: string;
    status?: string;
    createdAt: string;
  }>;
  toolsTruncated: boolean;
  lastTool?: {
    callId: string;
    name: string;
    status?: string;
    createdAt: string;
  };
}

type NativeForkNotice =
  | { kind: 'event'; event: CanonicalRuntimeEvent; globalSequence: number }
  | { kind: 'lineage'; conversationId: string; sessionId: string };
interface NativeForkNoticeCapture {
  targetId: string;
  intentId: string;
  eventDigests: ReadonlyMap<string, string>;
  notices: NativeForkNotice[];
}

/** How many bytes a base64 text of this length holds. */
const decodedBytes = (encoded: number) => Math.ceil((encoded * 3) / 4);

export class EventStore extends SessionListingReader {
  private nativeForkNoticeCapture?: NativeForkNoticeCapture;
  /** The Session inventory listing currently executing, for its SQL filter. */
  private inventoryTranscriptRead?: {
    threadId: string;
    highWater: number;
    standing?: ReadonlySet<string>;
  };
  /**
   * Unresolved completions the transcript still shows, per thread and frozen
   * high-water mark. Keyed also by the high-water row's \`global_sequence\`:
   * a thread deleted and recreated under the same id repeats its per-thread
   * sequences, but never a global one, so an entry can only describe the
   * events it was computed from. Events at or below a mark never change, so
   * an entry stays true; continuation pages of one read reuse it. Small LRU,
   * per process.
   */
  private readonly standingUnresolvedCache = new Map<
    string,
    ReadonlySet<string>
  >();
  private readonly unresolvedProjectionHeads = new Map<
    string,
    {
      highWater: number;
      globalSequence: number;
      projection: ReturnType<
        typeof createStandingUnresolvedCompletionProjection
      >;
    }
  >();
  /**
   * Per-thread session projection facts and event count, keyed by the
   * thread's highest `global_sequence` (#4992). Every write that can change a
   * thread's projection (an append, which also maintains its fact and request
   * rows, or the thread's deletion) moves or removes that mark, and global
   * sequences come from a monotonic high-water and are never reused. So an
   * entry whose mark still matches describes exactly the rows a fresh read
   * would fold. Rows are stored unhydrated and frozen; attachment data is
   * read at return time, as before. Small LRU, per process.
   */
  private readonly sessionProjectionCache = new Map<
    string,
    {
      highWater: number;
      events?: readonly PersistedRuntimeEvent[];
      eventCount?: number;
    }
  >();
  /** Set only while the projection is computed for the cache above. */
  private deferAttachmentHydration = false;
  /** Kept private: room history receives a separate connection, never this DB. */
  readonly databasePath: string;
  private usageExportActivation?: () => string;
  private streamRecoveryId?: () => string | undefined;
  private steerReceipts?: SqliteKernelStorage;
  private htmlReplyPageStore?: ReturnType<typeof createHtmlReplyPages>;
  protected readonly db: InstanceType<typeof DatabaseSync>;
  private readonly retention: ConversationRetention;
  private readonly cachedStatements = new Map<
    string,
    ReturnType<EventStore['db']['prepare']>
  >();

  private readonly cachesDisabled =
    process.env.STATION_DISABLE_EVENT_STORE_CACHES === '1';

  /**
   * One prepared statement per SQL text on this connection, for reads and for
   * the fixed-SQL writes an event append makes. Preparing costs about as much
   * as running a short indexed read, and a single appended event runs 15 to 20
   * of these, so the hot paths reuse them. Never for a statement that is
   * iterated: a second caller would reset the first one's cursor.
   */
  protected cachedStatement(sql: string) {
    if (this.cachesDisabled) return this.db.prepare(sql);
    let statement = this.cachedStatements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      // Dynamic method counts must not grow a connection's cache forever.
      if (this.cachedStatements.size >= 128)
        this.cachedStatements.delete(
          this.cachedStatements.keys().next().value!,
        );
      this.cachedStatements.set(sql, statement);
    } else {
      this.cachedStatements.delete(sql);
      this.cachedStatements.set(sql, statement);
    }
    return statement;
  }

  private writeStatement(
    slot:
      | 'appendEventInsert'
      | 'appendEventInsertOrIgnore'
      | 'appendEventWriterReservation'
      | 'appendEventHighWaterUpdate'
      | 'eventContentInsert',
    sql: string,
  ) {
    if (this.cachesDisabled) return this.db.prepare(sql);
    this[slot] ??= this.db.prepare(sql);
    return this[slot];
  }

  private appendEventInsert?: ReturnType<EventStore['db']['prepare']>;
  private appendEventInsertOrIgnore?: ReturnType<EventStore['db']['prepare']>;
  private appendEventWriterReservation?: ReturnType<
    EventStore['db']['prepare']
  >;
  private appendEventHighWaterUpdate?: ReturnType<EventStore['db']['prepare']>;
  /** Persisted with this store so issued cursors survive a Station restart. */
  private readonly declaredOutputCursorKey: Buffer;
  private readonly sessionInventoryCursorKey: Buffer;
  /**
   * Attachment bytes live beside the database, not inside it (archive#3374).
   * Derived from `dbPath` rather than injected: the blobs are as much this
   * store's own state as its SQLite file is, and a dependency a caller can
   * forget to pass is one that silently reverts to writing megabytes of base64
   * into every `turn.started` row.
   */
  private readonly attachmentBlobs: AttachmentBlobStore;
  private readonly turnIdempotence: TurnIdempotencyStore;
  private readonly turnDedupKernel: SqliteKernelStorage;
  private readonly turnDedupMaxEntries: number;
  private readonly recoveryLedgerOwner: RecoveryOwner;
  private readonly recoveryProcessIdentity: RecoveryLedgerProcessIdentity;
  private readonly nativeInvocationRuns: ReturnType<
    typeof createNativeInvocationRuns
  >;
  private readonly nativeInvocationStarterAdapter: NativeInvocationStarter;
  private readonly nativeInvocationRunReaderAdapter: NativeInvocationRunReader;
  private readonly voiceTurnRuns: VoiceTurnRuns;
  readonly runnerCapacity: RunnerCapacityStore;
  private readonly sessionTurnBoundaries: SessionTurnBoundaryAuthority;
  /** Process-local candidates; durable association truth remains SQLite-owned. */
  private readonly sessionWorkItemAdmissions: SessionWorkItemAdmissionRegistry =
    createSessionWorkItemAdmissionRegistry();
  /**
   * archive#4080: the dead-owner `accepted`/`indeterminate` findings
   * from this process's OWN boot-time `initializeSessionTurnBoundaries()`
   * reconcile pass — each one "a turn was in flight when its owning process
   * died". Drained exactly once by `takeInterruptedTurnBoundaries()`; a
   * caller that never drains it simply never banners (fails closed, not
   * open — no invented completion, no invented failure).
   */
  private pendingInterruptedTurnBoundaries: SessionTurnBoundaryRecord[] = [];
  private readonly conversationSessionLineage: ConversationSessionLineageModule;
  private readonly conversationHandoffs: ConversationHandoffModule;
  private readonly conversationContextBoundaries: ConversationContextBoundaryModule;
  private readonly operationalEventConsumers =
    new Set<OperationalEventConsumer>();
  private readonly commitObservers = new Set<EventStoreCommitObserver>();
  private readonly backgroundWriteTails = new Map<
    string | symbol,
    Promise<void>
  >();
  private readonly operationalEventSubscriptionRegistries =
    new Set<OperationalEventSubscriptionRegistry>();
  private readonly projectTaskRoomHistories = new Set<ProjectTaskRoomHistory>();
  private readonly revisionEvidenceModules = new Set<RevisionEvidenceModule>();
  private nativeInvocationRunsReady = false;
  private messageSearchBackfillClosed = false;
  private isolatedTranscriptReads?: IsolatedTranscriptReads;
  private transcriptReadClose?: Promise<unknown>;
  private storeClosed = false;
  private readonly closingListeners = new Set<() => void>();
  private packageMcpAdmissionJournal?: PackageMcpAdmissionJournal;
  private skillExperienceSnapshots?: SkillExperienceSnapshots;
  private registryTrustPolicyDecisions?: RegistryTrustPolicyDecisions;
  private sessionControlKeys?: SessionControlRequestKeys;
  private recoverySql?: RecoveryStoragePort<
    ConnectionRecoveryIntent,
    ConnectionRecoveryProjection,
    ConnectionRecoveryOutcomeReason
  >;
  private delegationResults?: DelegationResultStore;
  private flowAssignments?: FlowAssignmentStore;
  private peerDelegationAttempts?: PeerDelegationAttemptStore;
  private threadInbox?: ThreadInboxStore;
  private taskMemory?: TaskMemoryStore;
  private taskReview?: TaskReviewStore;
  private taskWriteBack?: TaskWriteBackStore;
  private recordedChanges?: RecordedChangesStore;
  private worktreeOutputSettlements?: WorktreeOutputSettlementStore;
  private agentSchedule?: AgentScheduleStore;
  private automationProposals?: AutomationProposalStore;
  private coordinator?: CoordinatorStore;
  /** Notes of deleted chats, and the origins chats split from them keep. */
  readonly conversationDeletions: ConversationDeletionStore;
  readonly copiedChatsDeletions: CopiedChatsDeletionStore;
  readonly chatsLeftInIndex: ChatsLeftInIndexStore;
  private resumeChoices?: UsageLimitResumeChoices;
  private mcpAppResourceResolver?: (toolRef: string) => string | undefined;

  /** Bootstrap-owned reader of already-open catalogs; never connects a server. */
  setMcpAppResourceResolver(
    resolve: (toolRef: string) => string | undefined,
  ): void {
    this.mcpAppResourceResolver = resolve;
  }

  constructor(
    dbPath: string,
    turnDedupMaxEntries = TURN_DEDUP_MAX_ENTRIES,
    turnProcessIdentity?: TurnIdempotencyProcessIdentity,
    /**
     * Private fault seams, named so an added seam cannot silently rebind
     * another's injection. Each proves one failure path; no production
     * caller passes any of them.
     */
    private readonly faults: {
      /** Post-write recovery readback. */
      recoveryTransition?: () => void;
      /** Native direct-invocation terminal readback. */
      nativeInvocationTransition?: () => void;
      /** Startup-gate retry. */
      nativeInvocationStartup?: () => void;
      /** Voice terminal post-write readback. */
      voiceTurnTransition?: () => void;
      /** Work-item terminal settlement shares the event savepoint. */
      sessionWorkItemAdmission?: () => void;
      /** No admission is taken before SAVEPOINT opens. */
      sessionWorkItemSavepointOpen?: () => void;
      /** Unknown package-admission commit acknowledgement. */
      packageMcpCommit?: () => void;
      /** Before the content migration writes or reads its cutoff. */
      threadContentMigrationStart?: () => void;
      /** After each committed content-projection backfill batch. */
      threadContentBackfillBatch?: (threadCursor: string) => void;
    } = {},
  ) {
    super();
    this.databasePath = dbPath;
    this.turnDedupMaxEntries = turnDedupMaxEntries;
    this.recoveryProcessIdentity = turnProcessIdentity ?? {
      exact: (pid) => {
        const identity = exactProcessIdentity(pid);
        return identity;
      },
      probe: probeExactProcessIdentity,
    };
    const identity = this.recoveryProcessIdentity.exact(process.pid);
    this.recoveryLedgerOwner = identity
      ? {
          id: randomUUID(),
          pid: process.pid,
          birth: identity.start,
          identityKind: 'exact',
        }
      : { id: randomUUID(), pid: process.pid, identityKind: 'unverified' };
    mkdirSync(dirname(dbPath), { recursive: true });
    this.attachmentBlobs = new AttachmentBlobStore({
      rootDir: join(dirname(dbPath), 'attachments'),
    });
    // Wrap the handle, not the call sites. Corruption can surface from any of
    // the ~180 prepared statements in this file, so a per-site change is one
    // somebody forgets to make at the next site; the connection is the single
    // place every one of them passes through. The watch observes and rethrows,
    // so no query's behaviour changes — only what Station knows afterwards
    // (archive#3215).
    const connection = new DatabaseSync(dbPath, {
      timeout: SQLITE_BUSY_TIMEOUT_MS,
    });
    // The listing query and the exact input read share one readability rule
    // (#4182); a listed input is one its drill-down can read.
    connection.function(
      READABLE_USER_INPUT_SQL_FUNCTION,
      { deterministic: true },
      (
        id,
        threadId,
        turnId,
        validJson,
        payloadTurnIdType,
        payloadTurnId,
        promptType,
        prompt,
        inputKindType,
        inputKind,
        attachmentsType,
        attachmentCount,
        attachmentsJson,
      ) =>
        parseUserInputDescriptorFields(
          id,
          threadId,
          turnId,
          validJson,
          payloadTurnIdType,
          payloadTurnId,
          promptType,
          prompt,
          inputKindType,
          inputKind,
          attachmentsType,
          attachmentCount,
          attachmentsJson,
        )?.turnId
          ? 1
          : 0,
    );
    registerHistoryTitle(connection);
    // Whether an unresolved completion still stands in the transcript of the
    // listing being read (see listSessionInventoryEvents). Not deterministic:
    // the answer belongs to that read's thread and high-water mark.
    connection.function(
      UNRESOLVED_COMPLETION_STANDS_SQL_FUNCTION,
      { deterministic: false },
      (id) => {
        const read = this.inventoryTranscriptRead;
        if (!read || typeof id !== 'string') return 1;
        read.standing ??= this.standingUnresolvedCompletionIds(
          read.threadId,
          read.highWater,
        );
        return read.standing.has(id) ? 1 : 0;
      },
    );
    this.db = watchForSqliteCorruption(connection, {
      beginOperation: beginSyncWork,
      endOperation: (operation, startedAt) =>
        endSyncWork(
          slowSqliteStatementLabel,
          startedAt,
          SQLITE_SLOW_STATEMENT_MS,
          operation,
        ),
      onCorruptionObserved: (error) => {
        // The shared mapping (archive#3220's extraction — two copies of it are two
        // chances to record different truths about one error) with main's
        // MARKER-FIRST ordering: the watch swallows observer failures
        // whole, so anything thrown before the marker write kills the
        // diagnosis, and a counter is exactly the kind of dependency that
        // fails in surprising contexts (a test mock missing the new
        // instrument did precisely this, silently). The durable evidence
        // outranks the telemetry about it.
        //
        // archive#3433 class sweep: this callback is NOT structurally
        // outside a rollback-catch — `wrapStatement` (sqlite-corruption-
        // watch.ts) fires it from inside the catch of whatever statement
        // failed, which is dynamically inside this constructor's own
        // SAVEPOINT tries elsewhere in the file whenever that statement is
        // transactional. It is exempt from the archive#3433 fix for a different,
        // already-independent reason: `watchForSqliteCorruption`'s own
        // `report()` wraps `onCorruptionObserved(error)` in try/catch and
        // unconditionally rethrows the ORIGINAL `error` afterward — so a
        // throwing marker write or counter here can never become the value
        // a savepoint catch sees, and can never turn a released savepoint
        // into a rollback of one already gone.
        const marker = corruptionMarkerFromError(dbPath, error);
        recordCorruptionObserved(marker);
        orchestrationStoreCorruptionObserved.add(1, {
          errcode: marker.errcode ?? 'unknown',
          // Both detection paths carry `source` so the counter can answer
          // which one found it. A dimension only one site sets is one the
          // other silently aggregates into "unset" (archive#3218).
          source: 'query',
        });
      },
    });
    this.retention = new ConversationRetention(this.db, dbPath);
    // Set the PRAGMA too, not only the constructor option.
    //
    // scheduler-ledger.ts already carries this lesson at its own open: Node's
    // SQLite constructor timeout "does not consistently govern explicit
    // BEGIN IMMEDIATE statements across supported builds", so it sets both.
    // This seam relied on the option alone, which is how a peer's write lock
    // could return SQLITE_BUSY here with no wait at all.
    //
    // Distinct from SQLITE_SCHEMA contention (archive#3200) — that one was never
    // BUSY, and its known trigger, the per-boot quick_check, was itself
    // removed by archive#3219 — but the same shape of gap, with one seam
    // already knowing what the other did not (archive#3188 review).
    try {
      this.db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    } catch {
      // Best-effort. An unreadable database fails the migration below with a
      // truthful, corruption-classified verdict, which is the actionable
      // failure.
    }
    // WAL before the first write (archive#2895). A STATION_HOME can legitimately be
    // open by more than one runtime — a desktop bundle and a managed service
    // share one home — and in the default `delete` journal mode a writer takes
    // an exclusive lock that blocks every other connection. Worse, when a
    // connection has to upgrade a held shared lock while another writer holds
    // RESERVED, SQLite returns SQLITE_BUSY *immediately* to avoid deadlock,
    // without ever consulting the busy handler — so the `timeout` above does
    // not cover the case that actually fails. That is how the migration below
    // died with a bare `database is locked` and took the whole boot with it.
    //
    // The scheduler ledger has always opened WAL (`scheduler-ledger.ts`), and
    // on a host where both runtimes ran, its database survived the same boot
    // race this one failed. WAL lets readers and one writer proceed together
    // and makes writer/writer contention honor the busy timeout.
    //
    // Best-effort, and deliberately so: switching journal mode is itself a
    // write that needs a lock no other connection holds, so making it fatal
    // would fail precisely in the contended boot this exists to survive (it
    // broke this file's own writer-contention tests when written that way).
    // The mode is persistent in the database header, so the first uncontended
    // open converts the file for good and every later open is a no-op that
    // succeeds even under contention.
    // archive#3661: retried, because the CONVERSION on a never-WAL file is
    // refused instantly rather than waiting out `busy_timeout` — a bare
    // swallow left a brand-new home in rollback-journal mode for the whole
    // boot that raced. Still advisory: the migration below has its own
    // contention handling and the header persists the mode either way.
    applyWalJournalMode(this.db, { store: 'orchestration event store' });
    try {
      upgradeOrchestrationSchema(this.db);
      this.db.exec(CANCELLATION_FENCE_SCHEMA);
      this.db.exec(OWNERSHIP_TREE_SCHEMA);
      this.db.exec(AUTOMATION_RULE_SESSION_STARTS_SCHEMA);
      this.db.exec(`CREATE TABLE IF NOT EXISTS orchestration_steer_inputs (
        thread_id TEXT NOT NULL,
        client_input_id TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        confirmed_turn_id TEXT,
        PRIMARY KEY (thread_id, client_input_id)
      )`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS orchestration_child_steer_keys (
        client_input_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL
      )`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS orchestration_child_steer_instructions (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL, child_id TEXT NOT NULL, turn_id TEXT NOT NULL,
        client_input_id TEXT NOT NULL, input TEXT NOT NULL, created_at TEXT NOT NULL,
        principal_json TEXT, client_origin_json TEXT, delivery TEXT NOT NULL, refusal_code TEXT,
        UNIQUE(thread_id, client_input_id)
      );
      CREATE INDEX IF NOT EXISTS child_steer_instruction_page
        ON orchestration_child_steer_instructions(thread_id, child_id, sequence)`);
      const hasChildAttachments = () =>
        this.db
          .prepare(
            "SELECT 1 FROM pragma_table_info('orchestration_child_steer_instructions') WHERE name = 'attachments_json'",
          )
          .get();
      if (!hasChildAttachments()) {
        try {
          this.db.exec(
            'ALTER TABLE orchestration_child_steer_instructions ADD COLUMN attachments_json TEXT',
          );
        } catch (error) {
          if (!hasChildAttachments()) throw error;
        }
      }
      // RD-1: the standing a child's steer was sent with ('narrowed' or
      // 'full'); none on a row from before it was recorded.
      const hasChildStanding = () =>
        this.db
          .prepare(
            "SELECT 1 FROM pragma_table_info('orchestration_child_steer_instructions') WHERE name = 'standing'",
          )
          .get();
      if (!hasChildStanding()) {
        try {
          this.db.exec(
            'ALTER TABLE orchestration_child_steer_instructions ADD COLUMN standing TEXT',
          );
        } catch (error) {
          if (!hasChildStanding()) throw error;
        }
      }
      // #3160: the request keys behind `send_to_session` / `interrupt_session`.
      this.db.exec(SESSION_CONTROL_REQUEST_KEY_SCHEMA);
      // #3158: delegated-result ownership and its one consumption record,
      // migrated from any earlier version of the schema.
      migrateDelegationResultSchema(this.db);
      this.db.exec(PACKAGE_MCP_ADMISSION_SCHEMA);
      this.db.exec(REGISTRY_TRUST_POLICY_SCHEMA);
      this.db
        .prepare(
          'INSERT OR IGNORE INTO package_mcp_admission_journal(singleton, journal_id, state_json) VALUES (1, ?, ?)',
        )
        .run(randomUUID(), JSON.stringify({ version: 1, generations: [] }));
      this.ensureObservedAtColumn();
      this.ensureUsageReceiptIndex();
      this.db.exec(CONVERSATION_START_CONTEXT_MIGRATION);
      this.db.exec(CONVERSATION_FORK_CONTEXT_MIGRATION);
      ensureConversationForkContextRelationColumn(this.db);
      this.db.exec(CONVERSATION_NATIVE_FORK_EFFECT_MIGRATION);
      this.conversationDeletions = new ConversationDeletionStore(
        this.db,
        (threadId, query) => this.retention.read(threadId, query),
      );
      this.copiedChatsDeletions = new CopiedChatsDeletionStore(this.db);
      this.chatsLeftInIndex = new ChatsLeftInIndexStore(this.db);
      // What is deleted from here on is overwritten, whatever deletes it. When
      // another connection is writing now, a delete tries again first.
      overwriteDeletedText(connection);
      this.db.exec(CONVERSATION_HANDOFF_MIGRATION);
      this.db.exec(NATIVE_SESSION_OWNERSHIP_MIGRATION);
      ensureConversationHandoffMessageDigestColumn(this.db);
      ensureConversationHandoffNativeReturnColumn(this.db);
      ensureConversationHandoffExecutionAgentColumn(this.db);
      ensureConversationHandoffContextSeedColumn(this.db);
      this.db.exec(CONVERSATION_CONTEXT_BOUNDARY_MIGRATION);
      ensureConversationContextBoundaryColumns(this.db);
      migrateContextSummaryBoundaries(this.db);
      this.db.exec(SESSION_WORK_ITEM_ASSOCIATIONS_MIGRATION);
      // #3413 B: the claims agents declare on their work.
      this.db.exec(WORK_CLAIMS_SCHEMA);
      this.db.exec(OPERATIONAL_EVENT_OUTBOX_MIGRATION);
      initializeProjectTaskRoomSourceSeals(this.db);
      this.db.exec(REVISION_EVIDENCE_RECEIPTS_MIGRATION);
      this.db.exec(PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION);
      ensureProjectTaskRoomRevisionAttributionColumn(this.db);
      ensureProjectTaskRoomRevisionFreezeColumn(this.db);
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS orchestration_attachment_quota (
        thread_id TEXT PRIMARY KEY,
        encoded_bytes INTEGER NOT NULL CHECK (encoded_bytes >= 0)
      )
    `);
      // Which threads reference which blob (archive#3385 review).
      //
      // The blob store is content-addressed and deduped across every thread
      // and every user, so a reference on its own authorizes nobody: a digest
      // is a function of the CONTENT, and anyone holding the same bytes can
      // compute it offline. Without this table the blob route would be a
      // cross-user existence-and-content oracle. It is what lets the route ask
      // the ordinary question — can this caller read a session that references
      // these bytes — instead of trusting the reference itself.
      //
      // Composite key, not one row per blob: dedup means one blob legitimately
      // belongs to several threads, and each owner must pass through their own.
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS orchestration_attachment_refs (
        blob_ref TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        PRIMARY KEY (blob_ref, thread_id)
      )
    `);
      this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_attachment_refs_thread
        ON orchestration_attachment_refs(thread_id)
    `);
      this.declaredOutputCursorKey = this.ensureDeclaredOutputCursorKey();
      this.sessionInventoryCursorKey = this.ensureCursorKey(
        'session-inventory/v1',
      );
      // Client-turn claims are shared by orchestration and direct /chat.
      // Monument runs the shared claim algorithm against these SQLite tables.
      // `value` is NULL while the claiming request's `adapter.sendTurn` call is
      // still in flight, and set once it resolves.
      ensureOrchestrationTurnDedupColumns(this.db);
      ensureOrchestrationBoundaryPurpose(this.db);
      ensureTurnBoundarySequenceFence(this.db);
      ensurePreparedTurnIntents(this.db);
      ensureInvocationTerminalRetirement(this.db);
      ensureRunnerCapacity(this.db);
      this.runnerCapacity = new RunnerCapacityStore(this.db);
      this.turnDedupKernel = openSqliteKernelStorage({
        database: this.db,
        tables: STATION_TURN_DEDUP_KERNEL_TABLES,
      });
      const turnDedupLimits = resolveKernelLimits({
        turnDedupMaxEntries: this.turnDedupMaxEntries,
        turnDedupMinResolvedEntries: this.turnDedupMaxEntries,
        turnDedupResolvedRetentionMs: TURN_DEDUP_RESOLVED_RETENTION_MS,
        turnDedupTombstoneRetention: [],
      });
      this.turnIdempotence = new TurnIdempotencyStore(
        {
          execute: (command, liveness) =>
            this.turnDedupKernel.executeSync(command, {
              liveness,
              limits: turnDedupLimits,
            }),
        },
        stationTurnDedupHost(turnProcessIdentity),
      );
      ensureOrchestrationSessionStateColumns(this.db);
      // Older Stop handling materialized reserved children that never started.
      // Keep their lineage and diagnostic events; only remove the empty projection.
      this.db.exec(`
        DELETE FROM provider_session_state
        WHERE status = 'closed' AND model IS NULL AND cwd IS NULL
          AND resume_cursor IS NULL AND tenant_execution_context IS NULL
          AND control_mode = 'station-owned' AND attached_source IS NULL
          AND continuation_source_thread_id IS NULL AND adoption_idempotency_key IS NULL
          AND persist_session = 0 AND ephemeral = 0
          AND thread_id IN (
            SELECT session_id FROM orchestration_conversation_sessions
            WHERE predecessor_session_id IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_events e
            WHERE e.thread_id = provider_session_state.thread_id
              AND e.method NOT IN ('session.exited', 'runtime.warning')
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_command_receipts r
            WHERE r.thread_id = provider_session_state.thread_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_turn_boundaries b
            WHERE b.thread_id = provider_session_state.thread_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_prepared_turns p
            WHERE p.thread_id = provider_session_state.thread_id
          )
      `);

      ensureNativeInvocationRunColumns(this.db);
      ensureVoiceTurnRunColumns(this.db);
      ensureOrchestrationRecoverySettlementColumns(this.db);
      ensureCredentialApplicationCommitPendingIndex(this.db);
      ensureOrchestrationEventStoreColumns(this.db);
      migrateSessionParentMentions(this.db);
      backfillSessionOwnership(this.db);
      backfillCascadeStopIntents(this.db, (childId) =>
        this.isCascadeSessionSettled(childId),
      );
      ensurePositiveTurnStartIndex(this.db);
      // #4003: Task memory (summary revisions and keyed records), apart from
      // the room document.
      this.db.exec(TASK_MEMORY_MIGRATION);
      // #4003 layer 4: dismissed promotion candidates.
      this.db.exec(TASK_LEARNING_DISMISSALS_MIGRATION);
      // #4003 layer 4: the store each promoted record version went to.
      this.db.exec(TASK_LEARNING_PROMOTIONS_MIGRATION);
      ensureUsageExportInvalidations(this.db);
      this.db.exec(TASK_REVIEW_MIGRATION);
      this.db.exec(TASK_WRITE_BACK_MIGRATION);
      // #4771: what became of each worktree Session's output.
      this.db.exec(WORKTREE_OUTPUT_SETTLEMENTS_MIGRATION);
      ensureWorktreeOutputSettlementOwnerColumn(this.db);
      this.db.exec(EVENT_CONTENT_MIGRATION);
      this.db.exec(CONVERSATION_RETENTION_SCHEMA);
      this.sweepOrphanedEventContent();
      // #373: lifetime usage's per-thread fold cache and its watermark.
      this.db.exec(USAGE_PROJECTION_CACHE_MIGRATION);
      this.db.exec(CONVERSATION_NAMES_MIGRATION);
      this.db.exec(RECORDED_CHANGES_MIGRATION);
      this.db.exec(SHARED_COMPUTE_GENERATIONS_MIGRATION);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO orchestration_stream_identity(singleton, high_water)
         SELECT 1, COALESCE(MAX(global_sequence), 0) FROM orchestration_events`,
        )
        .run();
      this.db
        .prepare(
          'INSERT OR IGNORE INTO orchestration_stream_epoch(singleton, epoch) VALUES (1, ?)',
        )
        .run(randomUUID());
      ensureOrchestrationAdoptionColumns(this.db);
      this.ensureConversationHistoryProjectSlugColumn();
      ensureConversationHistoryTitleSourceColumn(this.db);
      // Repair the bounded pre-existing history projection before the full
      // upgrade creates new rows. Fresh rows already derive project_slug from
      // their selected metadata, so this ordering prevents the repair from
      // preparing a duplicate payload read without carrying an unbounded
      // exclusion set into SQLite.
      this.fillOldProjectSlugs(MESSAGE_SEARCH_BACKFILL_EVENT_BATCH_SIZE);
      this.ensureConversationHistoryUpgrade();
      this.ensureThreadContentProjection();
      this.conversationSessionLineage =
        this.composeConversationSessionLineage();
      this.conversationSessionLineage.backfillLegacySessions();
      this.conversationHandoffs = this.composeConversationHandoffs();
      this.conversationContextBoundaries =
        this.composeConversationContextBoundaries();
      this.conversationContextBoundaries.reconcileAtBoot();
      // Answers up to here were indexed by an older version. Later ones are whole.
      this.db
        .prepare(
          `INSERT OR IGNORE INTO orchestration_message_search_reply_backfill
             (id, last_global_sequence, target_global_sequence, updated_at)
           SELECT 1, 0, coalesce(max(global_sequence), 0), ? FROM orchestration_events`,
        )
        .run(new Date().toISOString());
      if (this.backfillNextMessageSearchProjection()) {
        this.scheduleMessageSearchBackfill();
      }
      this.nativeInvocationRuns = this.composeNativeInvocationRuns();
      this.initializeNativeInvocationRuns();
      this.skillExperienceSnapshots = createSkillExperienceSnapshots(this.db);
      this.htmlReplyPages();
      this.voiceTurnRuns = this.composeVoiceTurnRuns();
      this.initializeVoiceTurnRuns();
      this.sessionTurnBoundaries = this.composeSessionTurnBoundaries();
      this.initializeSessionTurnBoundaries();
      this.steerReceiptStorage();
      this.nativeInvocationStarterAdapter = Object.freeze({
        begin: (input: Parameters<NativeInvocationStarter['begin']>[0]) =>
          this.nativeInvocationRunsReady
            ? this.nativeInvocationRuns.begin(input)
            : ({ kind: 'unavailable' } as const),
      });
      this.nativeInvocationRunReaderAdapter = Object.freeze({
        list: () =>
          this.nativeInvocationRunsReady
            ? this.nativeInvocationRuns.list()
            : ({ kind: 'unavailable' } as const),
        read: (runId: Parameters<NativeInvocationRunReader['read']>[0]) =>
          this.nativeInvocationRunsReady
            ? this.nativeInvocationRuns.read(runId)
            : ({ kind: 'unavailable' } as const),
      });
    } catch (error) {
      // A constructor failure leaves no usable EventStore instance. Close the
      // native handle before propagating the diagnostic so Windows can remove
      // or replace the just-upgraded database immediately.
      //
      // Corruption is classified here rather than re-checked: `this.db` is
      // the watched connection, so by the time this catch runs the watch has
      // already recorded the corruption marker (marker first, counter second,
      // `source: 'query'`) for any exec/prepare failure above — including a
      // header-read failure on the very first `CREATE TABLE IF NOT EXISTS`
      // of a `not a sqlite database` file (errcode 26). This block's own job
      // is only what the observer cannot do: preserve the hot WAL through
      // the close, and surface the typed error the boot path acts on.
      const corrupt = explicitCorruption(error);
      // DISCLOSED LIMIT of the preservation below (archive#3219 review): the
      // reactive ordering commits migration frames BEFORE a read can find
      // damage (~7 frames measured), and on a hot WAL already near SQLite's
      // auto-checkpoint threshold (~1000 pages) those commits can complete a
      // checkpoint that folds the pre-existing frames into the DAMAGED main
      // file and restarts the WAL — something the deleted check-before-write
      // ordering made impossible. Not data loss (a checkpoint only resets
      // after frames are durable in main), but salvage (archive#3251) then receives
      // frames interleaved into a damaged tree rather than a clean WAL. The
      // holder below protects the frames from the CLOSE; nothing here
      // protects them from the boot's own writes.
      //
      // Closing a read-write connection to a corrupt WAL-mode store deletes
      // the hot WAL outright — measured (archive#3217 review): wal 206032 ->
      // GONE, main byte-identical, because the close takes an exclusive lock
      // and unlinks the WAL after its checkpoint fails on the damage. Those
      // frames are the user's last committed events, they exist in no other
      // file, and the quarantine/salvage path (archive#3217/#3251) is about to try
      // to preserve them.
      //
      // The guard is a read-only holder that has PERFORMED A READ. A
      // merely-open connection is not enough — probed three ways: a holder
      // that never read, wal GONE; one autocommit SELECT, wal intact through
      // both closes; a held BEGIN likewise. Reading is what registers the
      // holder with the WAL, and a registered reader is what makes the
      // closing writer skip the unlink. The BEGIN below pins the snapshot for
      // the whole window rather than relying on the residue of a completed
      // statement — the injection that removed only the BEGIN stayed green,
      // so the transaction is belt-and-braces, not the load-bearing part.
      let walHolder: InstanceType<typeof DatabaseSync> | undefined;
      if (corrupt) {
        try {
          walHolder = new DatabaseSync(dbPath, { readOnly: true });
          walHolder.exec('BEGIN');
          // Page 1 is intact whenever this path is reached (the header
          // opened), so this read acquires the lock without touching damaged
          // pages.
          walHolder.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').all();
        } catch {
          // Unopenable (e.g. NOTADB): there is no WAL to protect.
        }
      }
      try {
        this.db.close();
      } catch {
        // The initialization error is the actionable failure; a best-effort
        // cleanup failure must not erase it.
      }
      try {
        walHolder?.close();
      } catch {
        // Best-effort by construction.
      }
      throw corrupt ? new EventStoreIntegrityError({ cause: error }) : error;
    }
  }

  private ensureDeclaredOutputCursorKey(): Buffer {
    return this.ensureCursorKey('declared-output/v1');
  }

  private ensureCursorKey(name: string): Buffer {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS orchestration_cursor_keys (
        name TEXT PRIMARY KEY,
        secret BLOB NOT NULL
      )
    `);
    const existing = this.db
      .prepare('SELECT secret FROM orchestration_cursor_keys WHERE name = ?')
      .get(name) as { secret?: unknown } | undefined;
    if (existing?.secret instanceof Uint8Array && existing.secret.length >= 32)
      return Buffer.from(existing.secret);
    const secret = randomBytes(32);
    this.db
      .prepare(
        'INSERT OR IGNORE INTO orchestration_cursor_keys (name, secret) VALUES (?, ?)',
      )
      .run(name, secret);
    const inserted = this.db
      .prepare('SELECT secret FROM orchestration_cursor_keys WHERE name = ?')
      .get(name) as { secret?: unknown } | undefined;
    if (
      !(inserted?.secret instanceof Uint8Array) ||
      inserted.secret.length < 32
    )
      throw new Error('Cursor key is unavailable.');
    return Buffer.from(inserted.secret);
  }

  /**
   * Cursor authentication belongs beside the store snapshot it resumes. The
   * payload remains opaque to callers and is bound to the module's exact
   * session and request authority projection before a query can use it.
   */
  issueDeclaredOutputCursor(value: DeclaredOutputCursor): string {
    const payload = Buffer.from(JSON.stringify(value), 'utf8').toString(
      'base64url',
    );
    const signature = createHmac('sha256', this.declaredOutputCursorKey)
      .update(payload)
      .digest('base64url');
    return `station-output-cursor:v1:${payload}.${signature}`;
  }

  readDeclaredOutputCursor(value: string): DeclaredOutputCursor | undefined {
    const prefix = 'station-output-cursor:v1:';
    if (!value.startsWith(prefix)) return undefined;
    const encoded = value.slice(prefix.length);
    const separator = encoded.lastIndexOf('.');
    if (separator < 1 || separator === encoded.length - 1) return undefined;
    const payload = encoded.slice(0, separator);
    const supplied = encoded.slice(separator + 1);
    const expected = createHmac('sha256', this.declaredOutputCursorKey)
      .update(payload)
      .digest();
    let actual: Buffer;
    try {
      actual = Buffer.from(supplied, 'base64url');
    } catch {
      return undefined;
    }
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      return undefined;
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      );
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        (Object.keys(parsed).length !== 5 &&
          Object.keys(parsed).length !== 6) ||
        !Object.keys(parsed).every((key) =>
          [
            'sessionId',
            'authority',
            'highWater',
            'sequence',
            'declarationId',
            'turnId',
          ].includes(key),
        )
      )
        return undefined;
      const cursor = parsed as Record<string, unknown>;
      return typeof cursor.sessionId === 'string' &&
        (cursor.turnId === undefined || typeof cursor.turnId === 'string') &&
        typeof cursor.authority === 'string' &&
        Number.isSafeInteger(cursor.highWater) &&
        (cursor.highWater as number) >= 0 &&
        Number.isSafeInteger(cursor.sequence) &&
        (cursor.sequence as number) >= 0 &&
        typeof cursor.declarationId === 'string'
        ? {
            sessionId: cursor.sessionId,
            ...(typeof cursor.turnId === 'string'
              ? { turnId: cursor.turnId }
              : {}),
            authority: cursor.authority,
            highWater: cursor.highWater as number,
            sequence: cursor.sequence as number,
            declarationId: cursor.declarationId,
          }
        : undefined;
    } catch {
      return undefined;
    }
  }

  issueSessionInventoryCursor(value: SessionInventoryCursor): string {
    const payload = Buffer.from(JSON.stringify(value), 'utf8').toString(
      'base64url',
    );
    const signature = createHmac('sha256', this.sessionInventoryCursorKey)
      .update(payload)
      .digest('base64url');
    return `station-inventory-cursor:v1:${payload}.${signature}`;
  }

  readSessionInventoryCursor(
    value: string,
  ): SessionInventoryCursor | undefined {
    const prefix = 'station-inventory-cursor:v1:';
    if (!value.startsWith(prefix)) return undefined;
    const encoded = value.slice(prefix.length);
    const separator = encoded.lastIndexOf('.');
    if (separator < 1 || separator === encoded.length - 1) return undefined;
    const payload = encoded.slice(0, separator);
    let actual: Buffer;
    try {
      actual = Buffer.from(encoded.slice(separator + 1), 'base64url');
    } catch {
      return undefined;
    }
    const expected = createHmac('sha256', this.sessionInventoryCursorKey)
      .update(payload)
      .digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      return undefined;
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      );
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return undefined;
      const cursor = parsed as Record<string, unknown>;
      const keys = Object.keys(cursor);
      if (
        !keys.every((key) =>
          [
            'version',
            'sessionId',
            'authority',
            'scope',
            'turnId',
            'taskId',
            'groupId',
            'highWater',
            'contentDigest',
            'position',
            'pageSize',
            'pageStartSequence',
            'pageStartEventId',
            'nextSequence',
            'nextEventId',
          ].includes(key),
        ) ||
        keys.length < 8 ||
        (cursor.version !== 'station.session-inventory/v1' &&
          cursor.version !== 'station.session-inventory/v2') ||
        typeof cursor.sessionId !== 'string' ||
        typeof cursor.authority !== 'string' ||
        (cursor.scope !== 'whole-session' &&
          cursor.scope !== 'current-answer' &&
          cursor.scope !== 'kept-in-task') ||
        (cursor.turnId !== undefined && typeof cursor.turnId !== 'string') ||
        (cursor.taskId !== undefined && typeof cursor.taskId !== 'string') ||
        typeof cursor.groupId !== 'string' ||
        !Number.isSafeInteger(cursor.highWater) ||
        (cursor.highWater as number) < 0 ||
        typeof cursor.contentDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(cursor.contentDigest) ||
        !Number.isSafeInteger(cursor.position) ||
        (cursor.position as number) < 0 ||
        (cursor.pageSize !== undefined &&
          (!Number.isSafeInteger(cursor.pageSize) ||
            (cursor.pageSize as number) < 1 ||
            (cursor.pageSize as number) > 20)) ||
        (cursor.pageStartSequence === undefined) !==
          (cursor.pageStartEventId === undefined) ||
        (cursor.nextSequence === undefined) !==
          (cursor.nextEventId === undefined) ||
        (cursor.pageStartSequence !== undefined &&
          (!Number.isSafeInteger(cursor.pageStartSequence) ||
            (cursor.pageStartSequence as number) < 0)) ||
        (cursor.nextSequence !== undefined &&
          (!Number.isSafeInteger(cursor.nextSequence) ||
            (cursor.nextSequence as number) < 0)) ||
        (cursor.pageStartEventId !== undefined &&
          typeof cursor.pageStartEventId !== 'string') ||
        (cursor.nextEventId !== undefined &&
          typeof cursor.nextEventId !== 'string')
      )
        return undefined;
      if (
        (cursor.scope === 'whole-session' &&
          (cursor.turnId !== undefined || cursor.taskId !== undefined)) ||
        (cursor.scope === 'current-answer' &&
          (typeof cursor.turnId !== 'string' || cursor.taskId !== undefined)) ||
        (cursor.scope === 'kept-in-task' &&
          (cursor.turnId !== undefined || typeof cursor.taskId !== 'string'))
      )
        return undefined;
      return cursor as SessionInventoryCursor;
    } catch {
      return undefined;
    }
  }

  /**
   * Complete typed input for the Whole Session inventory. The query is bound
   * to one exact thread and a closed method set; it selects no payload-bearing
   * vocabulary such as text/reasoning deltas, tool arguments/output, errors,
   * or metadata-only events. Consumers must still project descriptors rather
   * than return these canonical payloads directly.
   */
  listSessionInventoryEvents(
    threadId: string,
    input: {
      frozenHighWater?: number;
      continuation?: SessionInventoryEventPageCursor;
      group?: SessionInventoryEventGroup;
      limit?: number;
    } = {},
  ): SessionInventoryEventRead {
    const currentHighWater = this.readSessionInventoryHighWater(threadId);
    // The caller rechecks the issuing page at its frozen watermark. Seek
    // past earlier sequences without decoding their payloads again.
    // The index covers sequence. ORDER BY id breaks ties within it.
    const { continuation } = input;
    const highWater = input.frozenHighWater ?? currentHighWater;
    const limit = Math.min(
      SESSION_INVENTORY_EVENT_PAGE_MAX + 1,
      Math.max(1, input.limit ?? SESSION_INVENTORY_EVENT_PAGE_MAX),
    );
    const methods = input.group
      ? SESSION_INVENTORY_GROUP_METHODS[input.group]
      : SESSION_INVENTORY_EVENT_METHODS;
    const placeholders = methods.map(() => '?').join(', ');
    // With both sequence bounds SQLite can choose the thread index and
    // walk unrelated events between sparse matches. A single method keeps
    // the history index in sequence order without sorting the whole group.
    const methodIndex =
      continuation && methods.length === 1
        ? 'INDEXED BY idx_events_history_projection'
        : '';
    // The transcript read this listing's unresolved rows are checked against:
    // this thread, frozen at this read's high-water mark.
    this.inventoryTranscriptRead = { threadId, highWater };
    let rows: SessionInventoryEventDescriptor[];
    try {
      rows = this.db
        .prepare(
          `SELECT id, provider, turn_id, method, sequence,
             json_extract(payload, '$.turnId') AS event_turn_id,
             json_extract(payload, '$.inputKind') AS input_kind,
             json_extract(payload, '$.metadata.trigger') AS turn_trigger,
             json_extract(payload, '$.toolCallId') AS tool_call_id,
             json_extract(payload, '$.toolName') AS tool_name,
             json_extract(payload, '$.status') AS status,
             json_extract(payload, '$.requestId') AS request_id,
             json_extract(payload, '$.model') AS model,
             json_extract(payload, '$.promptTokens') AS prompt_tokens,
             json_extract(payload, '$.completionTokens') AS completion_tokens,
             json_extract(payload, '$.cacheReadTokens') AS cache_read_tokens,
             json_extract(payload, '$.reportedCostUsd') AS reported_cost_usd,
             CASE WHEN method = 'turn.started' THEN (
               SELECT json_group_array(json_object(
                 'name', json_extract(value, '$.name'),
                 'mediaType', json_extract(value, '$.mimeType'),
                 'length', json_extract(value, '$.size')
               )) FROM json_each(json_extract(payload, '$.attachments'))
             ) ELSE '[]' END AS attachments
           FROM orchestration_events ${methodIndex}
           WHERE thread_id = ?
             AND sequence <= ?
             AND method IN (${placeholders})
             -- A turn start the exact input read (userInputEventById) would
             -- refuse is not listed: nothing authored (an imported Codex turn
             -- without a user message), a prompt over the chat limit, or a
             -- malformed attachment descriptor (#4182). Filtered here, not
             -- after the read, so a page and its "at least" count hold only
             -- inputs the drill-down can open.
             AND (
               method <> 'turn.started'
               OR ${READABLE_USER_INPUT_SQL_FUNCTION}(${USER_INPUT_DESCRIPTOR_FIELDS_SQL}) = 1
             )
             -- An \`unresolved\` completion is listed only while the
             -- transcript still shows it: the call's own late result can
             -- replace that row (station#1569 H1). The transcript projection
             -- decides (${UNRESOLVED_COMPLETION_STANDS_SQL_FUNCTION}), not a
             -- second copy of its rule (#4178 review). Asked only for
             -- unresolved rows, so a page without one never projects.
             AND (
               method <> 'tool.completed'
               OR CASE WHEN json_extract(payload, '$.status') = 'unresolved'
                       THEN ${UNRESOLVED_COMPLETION_STANDS_SQL_FUNCTION}(id)
                       ELSE 1 END = 1
             )
             ${continuation ? 'AND (sequence, id) > (?, ?)' : ''}
           ORDER BY sequence ASC, id ASC
           LIMIT ?`,
        )
        .all(
          threadId,
          highWater,
          ...methods,
          ...(continuation
            ? [continuation.sequence, continuation.eventId]
            : []),
          limit + 1,
        )
        .map((row) => this.projectSessionInventoryEventRow(row));
    } finally {
      this.inventoryTranscriptRead = undefined;
    }
    const events = rows.slice(0, limit);
    const last = events.at(-1);
    return {
      events,
      highWater,
      ...(rows.length > limit && last
        ? { continuation: { sequence: last.sequence, eventId: last.id } }
        : {}),
    };
  }

  /** The unresolved tool rows visible in the transcript at this frozen mark. */
  standingUnresolvedCompletionIds(
    threadId: string,
    highWater: number,
  ): ReadonlySet<string> {
    const readAnchor = (sequence: number) => {
      const row = this.cachedStatement(
        `SELECT global_sequence FROM orchestration_events
          WHERE thread_id = ? AND sequence = ?`,
      ).get(threadId, sequence) as { global_sequence: number } | undefined;
      return row?.global_sequence;
    };
    const globalSequence = readAnchor(highWater);
    const cacheable =
      !this.cachesDisabled &&
      !this.db.isTransaction &&
      globalSequence !== undefined;
    const key = `${threadId}\u0000${highWater}\u0000${globalSequence ?? 'none'}`;
    const cached = cacheable
      ? this.standingUnresolvedCache.get(key)
      : undefined;
    if (cached) {
      this.standingUnresolvedCache.delete(key);
      this.standingUnresolvedCache.set(key, cached);
      return cached;
    }

    const previous = cacheable
      ? this.unresolvedProjectionHeads.get(threadId)
      : undefined;
    const canResume =
      previous &&
      previous.highWater <= highWater &&
      (previous.highWater === highWater
        ? globalSequence
        : readAnchor(previous.highWater)) === previous.globalSequence;
    // Remove the mutable fold before advancing it. A read or decode error
    // cannot leave a partially advanced projection published at an old mark.
    if (canResume) this.unresolvedProjectionHeads.delete(threadId);
    const projection = canResume
      ? previous.projection
      : createStandingUnresolvedCompletionProjection();
    let sequence = canResume ? previous.highWater : -1;
    // Nonempty text can establish an assistant row's turn ownership. Keep
    // that distinction when omitting the display body from the projection.
    const page = this.cachedStatement(
      `SELECT sequence, CASE
        WHEN method IN ('content.text-delta', 'content.reasoning-delta')
          AND json_extract(payload, '$.method') = method
          THEN json_object('method', method, 'threadId', json_extract(payload, '$.threadId'),
            'createdAt', json_extract(payload, '$.createdAt'), 'delta',
            CASE WHEN json_extract(payload, '$.delta') <> '' THEN 'x' ELSE '' END)
        WHEN method = 'turn.completed' AND json_type(payload, '$.outputText') = 'text'
          THEN json_set(payload, '$.outputText',
            CASE WHEN json_extract(payload, '$.outputText') <> '' THEN 'x' ELSE '' END)
        ELSE json_remove(payload, '$.prompt', '$.attachments', '$.arguments', '$.output')
        END AS payload
        FROM orchestration_events
        WHERE thread_id = ? AND sequence > ? AND sequence <= ?
        ORDER BY sequence ASC LIMIT ?`,
    );
    while (sequence < highWater) {
      const rows = page.all(
        threadId,
        sequence,
        highWater,
        STANDING_UNRESOLVED_SCAN_PAGE_SIZE,
      ) as { sequence: number; payload: string }[];
      for (const row of rows)
        projection.append(JSON.parse(row.payload) as CanonicalRuntimeEvent);
      if (rows.length < STANDING_UNRESOLVED_SCAN_PAGE_SIZE) break;
      sequence = rows[rows.length - 1]!.sequence;
    }

    const standing = projection.snapshot();
    if (cacheable) {
      this.standingUnresolvedCache.set(key, standing);
      const oldestSnapshot = this.standingUnresolvedCache.keys().next().value;
      if (
        this.standingUnresolvedCache.size > STANDING_UNRESOLVED_CACHE_MAX &&
        oldestSnapshot !== undefined
      )
        this.standingUnresolvedCache.delete(oldestSnapshot);

      // A frozen continuation may need its own fold. Preserve the newer
      // cached head for the next current read when that head still exists.
      if (
        !previous ||
        previous.highWater <= highWater ||
        readAnchor(previous.highWater) !== previous.globalSequence
      ) {
        this.unresolvedProjectionHeads.delete(threadId);
        this.unresolvedProjectionHeads.set(threadId, {
          highWater,
          globalSequence,
          projection,
        });
        const oldestHead = this.unresolvedProjectionHeads.keys().next().value;
        if (
          this.unresolvedProjectionHeads.size > STANDING_UNRESOLVED_CACHE_MAX &&
          oldestHead !== undefined
        )
          this.unresolvedProjectionHeads.delete(oldestHead);
      }
    }
    return standing;
  }

  private projectSessionInventoryEventRow(
    row: Record<string, unknown>,
  ): SessionInventoryEventDescriptor {
    const id = row.id as string;
    const sequence = row.sequence as number;
    switch (row.method) {
      case 'turn.started':
        return {
          id,
          sequence,
          method: 'turn.started',
          turnId: (row.event_turn_id ?? row.turn_id) as string,
          ...(row.input_kind === 'steer'
            ? { inputKind: 'steer' as const }
            : {}),
          ...(row.turn_trigger === PROVIDER_TURN_TRIGGER
            ? { trigger: PROVIDER_TURN_TRIGGER }
            : {}),
          attachments: JSON.parse((row.attachments as string) || '[]') as {
            name: string;
            mediaType: string;
            length: number;
          }[],
        };
      case 'tool.completed':
        return {
          id,
          sequence,
          method: 'tool.completed',
          turnId: (row.event_turn_id ?? row.turn_id ?? '') as string,
          toolCallId: row.tool_call_id as string,
          name: row.tool_name as string,
          terminalStatus:
            row.status === 'success'
              ? 'succeeded'
              : row.status === 'error'
                ? 'failed'
                : row.status === 'unresolved'
                  ? 'unresolved'
                  : 'cancelled',
        };
      case 'request.resolved':
        return {
          id,
          sequence,
          method: 'request.resolved',
          requestId: row.request_id as string,
          status:
            row.status === 'approved'
              ? 'accepted'
              : row.status === 'denied'
                ? 'declined'
                : // #3071: `expired` is a request closed with no decision
                  // (an interrupted turn's, a timed-out one). The inventory
                  // vocabulary has no word for it; `cancelled` is the one
                  // that says "closed, nobody decided". `pending` said the
                  // opposite.
                  row.status === 'cancelled' || row.status === 'expired'
                  ? 'cancelled'
                  : 'pending',
        };
      case 'session.configured':
        return {
          id,
          sequence,
          method: 'session.configured',
          ...(typeof row.model === 'string' ? { model: row.model } : {}),
          ...(typeof row.provider === 'string' ? { engine: row.provider } : {}),
        };
      case 'token-usage.updated':
        return {
          id,
          sequence,
          method: 'token-usage.updated',
          ...(typeof row.prompt_tokens === 'number'
            ? { inputTokens: row.prompt_tokens }
            : {}),
          ...(typeof row.completion_tokens === 'number'
            ? { outputTokens: row.completion_tokens }
            : {}),
          ...(typeof row.cache_read_tokens === 'number'
            ? { cachedTokens: row.cache_read_tokens }
            : {}),
          ...(typeof row.reported_cost_usd === 'number'
            ? { costMicros: Math.round(row.reported_cost_usd * 1_000_000) }
            : {}),
        };
      default:
        throw new Error('Unsupported Session inventory event');
    }
  }

  /** Exact-turn, descriptor-only decisions and explicit child Session joins. */
  readAnswerInventoryLineage(
    threadId: string,
    turnId: string,
  ): AnswerInventoryLineageRead {
    const rows = this.db
      .prepare(`SELECT id, method,
      json_extract(payload, '$.requestId') AS request_id,
      json_extract(payload, '$.status') AS status,
      json_extract(payload, '$.delta.kind') AS delta_kind,
      json_extract(payload, '$.delta.item.reporterThreadId') AS reporter,
      json_extract(payload, '$.delta.item.parent.turnId') AS parent_turn,
      json_extract(payload, '$.delta.item.parent.toolCallId') AS tool_call_id,
      json_extract(payload, '$.delta.item.result.handle.kind') AS handle_kind,
      json_extract(payload, '$.delta.item.result.handle.threadId') AS child_session
      FROM orchestration_events WHERE thread_id = ? AND turn_id = ?
      AND method IN ('request.resolved', 'child-work.updated')
      ORDER BY sequence, id LIMIT 1001`)
      .all(threadId, turnId) as Record<string, unknown>[];
    if (
      rows.length > 1000 ||
      Buffer.byteLength(JSON.stringify(rows)) > 128 * 1024
    )
      return { status: 'corrupt' };
    const decisions: Extract<
      AnswerInventoryLineageRead,
      { status: 'found' }
    >['decisions'][number][] = [];
    const delegations: Extract<
      AnswerInventoryLineageRead,
      { status: 'found' }
    >['delegations'][number][] = [];
    let partialDelegations = false;
    for (const row of rows) {
      if (typeof row.id !== 'string') return { status: 'corrupt' };
      if (row.method === 'request.resolved') {
        if (typeof row.request_id !== 'string') return { status: 'corrupt' };
        decisions.push({
          eventId: row.id,
          requestId: row.request_id,
          status:
            row.status === 'approved'
              ? 'accepted'
              : row.status === 'denied'
                ? 'declined'
                : row.status === 'cancelled' || row.status === 'expired'
                  ? 'cancelled'
                  : 'pending',
        });
      } else if (row.delta_kind === 'upsert') {
        if (
          row.reporter !== threadId ||
          row.parent_turn !== turnId ||
          row.handle_kind !== 'session' ||
          typeof row.child_session !== 'string' ||
          typeof row.tool_call_id !== 'string'
        ) {
          partialDelegations = true;
          continue;
        }
        delegations.push({
          eventId: row.id,
          toolCallId: row.tool_call_id,
          childSessionId: row.child_session,
        });
      }
    }
    return { status: 'found', decisions, delegations, partialDelegations };
  }

  /**
   * How much history these Sessions hold, without loading it: their event
   * count and the stored bytes of their events and out-of-line content
   * (`octet_length()` takes each payload's size from its row header without
   * decoding it). A whole-history read checks this before it loads and
   * resolves every payload.
   */
  readSessionsHistoryFootprint(threadIds: readonly string[]): {
    events: number;
    bytes: number;
  } {
    let events = 0;
    let bytes = 0;
    for (const threadId of new Set(threadIds)) {
      const row = this.cachedStatement(
        `SELECT COUNT(*) AS events, COALESCE(SUM(octet_length(payload)), 0) AS bytes
         FROM orchestration_events WHERE thread_id = ?`,
      ).get(threadId) as { events: number; bytes: number };
      const spilled = this.cachedStatement(
        `SELECT COALESCE(SUM(bytes), 0) AS bytes
         FROM orchestration_event_content WHERE thread_id = ?`,
      ).get(threadId) as { bytes: number };
      events += row.events;
      bytes += row.bytes + spilled.bytes;
    }
    return { events, bytes };
  }

  readSessionInventoryHighWater(threadId: string): number {
    return (
      (
        this.db
          .prepare(
            `SELECT COALESCE(MAX(sequence), 0) AS high_water
           FROM orchestration_events WHERE thread_id = ?`,
          )
          .get(threadId) as { high_water?: number } | undefined
      )?.high_water ?? 0
    );
  }

  /**
   * Compose the operational-event authority without exposing SQLite or a
   * generic table API. Runtime wiring supplies only its notification Adapter.
   */
  createOperationalEventPublisher(
    notification?: OperationalEventNotificationAdapter,
  ): OperationalEventPublisher {
    const outbox = this.composeOperationalEventOutbox(notification);
    return Object.freeze({ append: (value: unknown) => outbox.append(value) });
  }

  /**
   * Deliberate composition seam for durable Project/Task rooms.  The caller
   * provides server-owned identity and authority adapters; it never receives
   * SQLite, a table name, an event-store append API, or a channel selection.
   */
  createProjectTaskRoomHistory(input: {
    capabilities: ProjectTaskRoomCapabilityAuthority;
    links?: ProjectTaskRoomLinkAuthority;
    agents?: ProjectTaskRoomAgentGrantAuthority;
    roomWriteAdmissions?: ProjectTaskRoomWriteAdmissionPort;
    outputFeedbackTargets?: ProjectTaskRoomOutputFeedbackTargets;
    /** Test-only response-loss seam for sequential-instance recovery proof. */
    unavailableAfterCommitOnce?: boolean;
  }): ProjectTaskRoomHistory {
    const history = createProjectTaskRoomHistory({
      databasePath: this.databasePath,
      ...input,
      replicaFiles: this.db,
    });
    this.projectTaskRoomHistories.add(history);
    return history;
  }

  /** Read one immutable room append receipt without exposing room storage. */
  readProjectTaskRoomAppendReceipt(input: {
    channelId: string;
    proposalId: string;
  }): ProjectTaskRoomAppendReceiptReadResult {
    if (
      !projectTaskRoomReceiptLookupIdentifier(input.channelId) ||
      !projectTaskRoomReceiptLookupIdentifier(input.proposalId)
    )
      return { kind: 'unavailable' };
    try {
      const row = this.db
        .prepare(
          `SELECT ${PROJECT_TASK_ROOM_APPEND_RECEIPT_COLUMNS} FROM project_task_room_identities WHERE channel_id=? AND proposal_id=?`,
        )
        .get(input.channelId, input.proposalId) as
        | ProjectTaskRoomAppendReceiptRow
        | undefined;
      if (!row) return { kind: 'not-found' };
      const parsed = parseDurableProjectTaskRoomAppendReceipt(
        row,
        input.channelId,
      );
      return parsed
        ? Object.freeze({ kind: 'found', ...parsed })
        : { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /** Canonical first-turn composition receipts, bounded to the latest 100 Task turns. */
  readRecentTaskLearningContributions(projectIds: readonly string[]) {
    if (projectIds.length < 1 || projectIds.length > 2)
      throw new Error('Invalid Project identity set');
    const placeholders = projectIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT id, thread_id, turn_id,
      json_extract(payload, '$.metadata.${TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY}') AS contributions
      FROM orchestration_events WHERE method='turn.started' AND turn_id IS NOT NULL AND json_valid(payload)
      AND thread_id IN (SELECT session_id FROM project_task_room_execution_bindings WHERE shared_scope_digest IS NULL AND project_id IN (${placeholders}))
      ORDER BY global_sequence DESC LIMIT 100`)
      .all(...projectIds) as Array<{
      id: string;
      thread_id: string;
      turn_id: string;
      contributions: string | null;
    }>;
    return rows.flatMap((row) => {
      if (!row.contributions) return [];
      const refs = parseLearningContextContributions(
        JSON.parse(row.contributions),
      );
      if (!refs) return [];
      return [
        {
          eventId: row.id,
          sessionId: row.thread_id,
          turnId: row.turn_id,
          contributions: refs,
        },
      ];
    });
  }

  /** Immutable server-owned scope for provider admission; never inferred from metadata. */
  readProjectTaskRoomExecutionBinding(
    sessionId: string,
  ): { projectId: string; taskId: string } | undefined {
    const row = this.cachedStatement(
      `SELECT project_id AS projectId,task_id AS taskId FROM project_task_room_execution_bindings b
        WHERE session_id=? AND shared_scope_digest IS NULL
        AND NOT EXISTS(SELECT 1 FROM project_task_room_shared_turns t WHERE t.session_id=b.session_id)`,
    ).get(sessionId) as { projectId: string; taskId: string } | undefined;
    return row ? { ...row } : undefined;
  }
  /**
   * #5869: an automation rule's runtime records each Session it starts,
   * before the Agent starts; the chat holding it is held.
   */
  recordAutomationRuleSessionStart(start: AutomationRuleSessionStart): void {
    recordAutomationRuleSessionStart(this.db, start);
  }

  /** #5869: forgets a rule's start that never reached the Agent. */
  clearAutomationRuleSessionStart(sessionId: string, intentId: string): void {
    clearAutomationRuleSessionStart(this.db, sessionId, intentId);
  }

  /** Marks that an authenticated human promoted/replied in this automation Session. */
  promoteAutomationRuleSession(sessionId: string): void {
    promoteAutomationRuleSession(this.db, sessionId);
  }

  /** #5869: the rule start recorded for this Session, if any. */
  readAutomationRuleSessionStart(
    sessionId: string,
  ): AutomationRuleSessionStart | undefined {
    return readAutomationRuleSessionStart(this.db, sessionId);
  }

  /** #5869: when this Station began recording rule starts. */
  automationRuleSessionStartsSince(): string | undefined {
    return readAutomationRuleSessionStartsSince(this.db);
  }

  /**
   * #5869: the Session that delegated this one, only when Station derived
   * it from the verified caller. A parent named in start metadata is a
   * claim and is not returned.
   */
  verifiedSessionOwner(childSessionId: string): string | undefined {
    const row = this.db
      .prepare(
        "SELECT parent_session_id AS parentId FROM orchestration_session_ownership WHERE child_session_id = ? AND binding = 'verified' ORDER BY created_seq LIMIT 1",
      )
      .get(childSessionId) as { parentId: string } | undefined;
    return row?.parentId;
  }

  /** Whether any turn of this Session was ever recorded, or failed as one. */
  hasRecordedTurn(threadId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM orchestration_events WHERE thread_id=? AND (method IN ('turn.started','turn.completed','turn.aborted') OR (method='runtime.error' AND turn_id IS NOT NULL)) LIMIT 1",
        )
        .get(threadId),
    );
  }

  /** Immutable original event for replaying a server-projected input receipt. */
  readPersistedTurnStartMetadata(
    threadId: string,
    eventId: string,
    invocationId: string,
  ): Record<string, unknown> | undefined {
    const row = this.db
      .prepare(
        "SELECT json_extract(payload,'$.metadata') AS metadata FROM orchestration_events WHERE thread_id=? AND id=? AND method='turn.started' AND json_extract(payload,'$.invocationId')=?",
      )
      .get(threadId, eventId, invocationId) as
      | { metadata: string | null }
      | undefined;
    const value = row?.metadata ? JSON.parse(row.metadata) : undefined;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : undefined;
  }

  async bindProjectTaskRoomExecution(input: {
    projectId: string;
    taskId: string;
    sessionId: string;
  }): Promise<{ kind: 'bound' | 'conflict' | 'unavailable' }> {
    return bindRoomWithContentionRetry(this.db, SQLITE_BUSY_TIMEOUT_MS, input);
  }

  async bindSharedTaskRoomTurn(
    input: SharedTaskRoomTurn,
    current: () => boolean,
  ): Promise<{ kind: 'bound' | 'conflict' | 'unavailable' }> {
    const turn = parseSharedTaskRoomTurn(input);
    if (!turn || typeof current !== 'function') return { kind: 'unavailable' };
    return bindRoomWithContentionRetry(
      this.db,
      SQLITE_BUSY_TIMEOUT_MS,
      {
        projectId: turn.roomProjectId,
        taskId: turn.thread.taskId,
        sessionId: turn.sessionId,
      },
      {
        turn,
        current: () =>
          turn.agent.epoch === this.eventStreamEpoch() && current() === true,
      },
    );
  }

  readSharedTaskRoomTurn(sessionId: string, turnId: string) {
    return readSharedTaskRoomTurn(
      this.db,
      sessionId,
      turnId,
      this.eventStreamEpoch(),
    );
  }

  settleSharedTaskRoomTurn(expected: SharedTaskRoomTurn): boolean {
    return settleSharedTaskRoomTurn(this.db, expected, this.eventStreamEpoch());
  }

  /** Private working-state worker over this exact orchestration SQLite file. */
  createProjectTaskRoomWorkingState(input?: {
    maxRetainedOperations?: number;
    maxWorkingSnapshotBytes?: number;
    responseTimeoutMs?: number;
  }): ProjectTaskRoomWorkingState {
    return createProjectTaskRoomWorkingState(this.databasePath, input);
  }

  /**
   * Compose immutable revision/evidence receipts over this exact EventStore.
   * The returned archive#2891 Module and its scope-bound reader never expose SQLite,
   * storage paths, rows, or a generic CRUD surface.
   */
  createRevisionEvidenceModule(input: {
    attribution: RevisionAttributionAuthority;
    proposedChanges?: CanonicalProposedChangeLookup;
    maxRevisions?: number;
    maxImportEntries?: number;
    maxImportBytes?: number;
    maxSnapshotBytes?: number;
    maxTextBytes?: number;
    maxRecordBytes?: number;
    /** Test-only receipt-loss seam after SQLite commits. */
    unavailableAfterCommitOnce?: () => boolean;
    /** Test-only peer barrier after restore and before the write transaction. */
    beforePersistOnce?: () => void;
    /** Test-only lifecycle re-entry after COMMIT and before adapter return. */
    afterPersistCommitOnce?: () => void;
  }): RevisionEvidenceModule {
    const {
      unavailableAfterCommitOnce,
      beforePersistOnce,
      afterPersistCommitOnce,
      ...moduleOptions
    } = input;
    const module = new RevisionEvidenceModule({
      ...moduleOptions,
      deferPersistenceRestore: true,
      persistence: createSqliteRevisionEvidencePersistence(this.db, {
        unavailableAfterCommitOnce,
        beforePersistOnce,
        afterPersistCommitOnce,
      }),
    });
    this.revisionEvidenceModules.add(module);
    module.initializePersistence();
    return module;
  }

  operationalEventReader(): OperationalEventReader {
    const outbox = this.composeOperationalEventOutbox();
    return Object.freeze({
      readAfter: (input: Parameters<OperationalEventReader['readAfter']>[0]) =>
        outbox.readAfter(input),
    });
  }

  openOperationalEventConsumer(
    config: OperationalEventConsumerConfig,
  ): OperationalEventConsumerOpenOutcome {
    const opened = openOperationalEventConsumer({
      coordinator: createSqliteOperationalEventDeliveryCoordinator({
        database: this.db,
      }),
      config,
      processIdentity: this.recoveryProcessIdentity,
    });
    if (opened.kind !== 'opened') return opened;
    const inner = opened.consumer;
    let closed = false;
    const consumer = Object.freeze<OperationalEventConsumer>({
      claim: () => inner.claim(),
      deadLetters: () => inner.deadLetters(),
      close: () => {
        if (closed) return;
        closed = true;
        inner.close();
        this.operationalEventConsumers.delete(consumer);
      },
    });
    this.operationalEventConsumers.add(consumer);
    return { kind: 'opened', consumer };
  }

  createOperationalEventSubscriptionRegistry(
    authorizer: OperationalEventSubscriptionAuthorizer,
  ): OperationalEventSubscriptionRegistry {
    const inner = createOperationalEventSubscriptionRegistry({
      authorizer,
      openConsumer: (config) => this.openOperationalEventConsumer(config),
    });
    const registry = Object.freeze<OperationalEventSubscriptionRegistry>({
      open: (input) => inner.open(input),
      close: () => {
        const outcome = inner.close();
        if (outcome.kind === 'closed')
          this.operationalEventSubscriptionRegistries.delete(registry);
        return outcome;
      },
    });
    this.operationalEventSubscriptionRegistries.add(registry);
    return registry;
  }

  private composeOperationalEventOutbox(
    notification?: OperationalEventNotificationAdapter,
  ) {
    const coordinator = createSqliteOperationalEventCoordinator({
      database: this.db,
    });
    return createOperationalEventOutbox({ coordinator, notification });
  }

  /**
   * The persisted form of an event: identical, except that attachment bytes
   * are replaced by a content-addressed reference (archive#3374) — a
   * `turn.started`'s request attachments, and the images a `tool.completed`
   * returned to the model ({@link persistedToolImages}).
   *
   * This projection is also used for the live event bus, so raw attachment
   * bytes are never an acceptable fallback projection. A blob write failure
   * rejects a `turn.started` before it can persist or reach SSE.
   */
  private persistedForm(event: CanonicalRuntimeEvent): PersistedIngressForm {
    if (event.method === 'tool.completed' && event.attachments?.length) {
      return this.persistedToolImages(event);
    }
    if (event.method === 'content.host-images') {
      return this.persistedHostImages(event);
    }
    if (event.method !== 'turn.started' || !event.attachments?.length) {
      return { payload: event, blobRefs: [] };
    }
    if (
      event.attachments.some((attachment) => attachment.dataUrl !== undefined)
    ) {
      // The ingress projector has already checked the exact byte-bearing path
      // without invoking caller code. This shared validator completes the
      // canonical descriptor/type/declared-size contract before any blob is
      // written, and deliberately rejects mixed raw/reference input.
      const attachmentError = validateChatAttachments(
        event.attachments as Parameters<typeof validateChatAttachments>[0],
      );
      if (attachmentError)
        throw new EventStoreIngressError(attachmentError, {
          eventId: event.eventId,
          method: event.method,
          threadId: event.threadId,
        });
    }
    // #2483: the same binding rule as a tool's images (see
    // `persistedToolImages`). A reference without bytes is bound only when this
    // store wrote it while projecting this same live event — the live path
    // projects, then appends the reference-only form — or when it is already
    // bound to this thread. Otherwise a replayed, imported or relayed event
    // naming a digest held in someone else's private thread would bind it here,
    // and the attachment route would serve it. The name and type stay; only
    // the reference goes, so the transcript shows a chip with no preview.
    const key = this.toolImageKey(event);
    const live = this.pendingToolImages.get(key);
    const blobRefs: string[] = [];
    let stripped = 0;
    let changed = false;
    const attachments = event.attachments.map(
      (attachment): PersistedChatAttachment => {
        if (attachment.dataUrl === undefined) {
          const { blobRef, ...descriptor } = attachment;
          if (
            isAttachmentBlobRef(blobRef) &&
            (live?.refs.has(blobRef) ||
              this.isAttachmentBoundToThread(blobRef, event.threadId))
          ) {
            blobRefs.push(blobRef);
            return attachment;
          }
          if (blobRef === undefined) return attachment;
          changed = true;
          return descriptor;
        }
        const parsed = parseChatAttachmentDataUrl(attachment.dataUrl);
        if (!parsed)
          throw new Error(
            'Attachment projection rejected an invalid data URL.',
          );
        const ref = this.attachmentBlobs.write(parsed.base64);
        if (!ref)
          throw new Error(
            'Attachment projection could not store attachment bytes.',
          );
        this.pendingToolImagesFor(event).refs.add(ref);
        blobRefs.push(ref);
        changed = true;
        stripped += attachment.dataUrl.length;
        const { dataUrl: _bytes, ...metadata } = attachment;
        return { ...metadata, blobRef: ref };
      },
    );
    if (!changed) return { payload: event, blobRefs, toolImageKey: key };
    if (stripped > 0)
      this.observeAttachmentBytesStripped(stripped, event.provider);
    return {
      payload: { ...event, attachments },
      blobRefs,
      toolImageKey: key,
    };
  }

  private observeAttachmentBytesStripped(bytes: number, provider: string) {
    try {
      // Guarded, and the reference is inside the try: a partial test double of
      // the metrics module makes the NAME throw on access, not the `.add`.
      // Telemetry observes persistence; it never decides it.
      attachmentBytesStripped.add(bytes, { provider });
    } catch {
      // Observation only.
    }
  }

  /**
   * Per live event (thread + event id): the blob refs this ingress wrote and,
   * for a tool's images, the quota they will be charged, until the append that
   * persists the event settles them. A `turn.started`'s attachments record
   * their refs here too (#2483); they carry no charge.
   *
   * - `refs` let the append of the same projected event — which arrives
   *   reference-only — bind what this store itself wrote.
   * - `charges` are PLANNED, not written. Projection only reads the budget to
   *   decide whether an image is kept; the charge is written by the append,
   *   inside the same savepoint as the event row
   *   ({@link chargeCommittedToolImages}). So a thrown append rolls it back, a
   *   duplicate event id never reaches it, and a crash between projection and
   *   append leaves nothing charged — no refund bookkeeping exists to lose.
   *   Keyed by blob ref, so one (event, blob) pair is charged at most once.
   *
   * An entry that ages out only costs the image its preview and its charge
   * (the append then finds nothing to bind or charge), never an unauthorized
   * binding.
   */
  private readonly pendingToolImages = new Map<
    string,
    { threadId: string; refs: Set<string>; charges: Map<string, number> }
  >();

  private toolImageKey(event: CanonicalRuntimeEvent): string {
    return `${event.threadId}\u0000${event.eventId}`;
  }

  private pendingToolImagesFor(event: CanonicalRuntimeEvent) {
    const key = this.toolImageKey(event);
    let pending = this.pendingToolImages.get(key);
    if (!pending) {
      pending = {
        threadId: event.threadId,
        refs: new Set(),
        charges: new Map(),
      };
      this.pendingToolImages.set(key, pending);
      while (this.pendingToolImages.size > LIVE_TOOL_IMAGE_REF_MEMORY) {
        const oldest = this.pendingToolImages.keys().next().value;
        if (oldest === undefined) break;
        this.settleToolImageCharges(oldest);
      }
    }
    return pending;
  }

  /**
   * Forget a tool event's pending entry once its append has finished (either
   * way): whatever was charged was charged inside the append's own savepoint.
   */
  private settleToolImageCharges(key: string | undefined) {
    if (key !== undefined) this.pendingToolImages.delete(key);
  }

  /**
   * Why `encodedBytes` more of a tool's images are not kept: this chat's
   * budget, which user uploads draw on too, the disk, or a limit somebody set.
   * Read-only: projection decides with it, and the append writes the charge.
   */
  private toolImageRefusal(
    threadId: string,
    encodedBytes: number,
  ): string | undefined {
    const row = this.db
      .prepare(
        'SELECT encoded_bytes FROM orchestration_attachment_quota WHERE thread_id = ?',
      )
      .get(threadId) as { encoded_bytes: number } | undefined;
    if (
      Number(row?.encoded_bytes ?? 0) + encodedBytes >
      CHAT_ATTACHMENT_MAX_SESSION_ENCODED_BYTES
    )
      return "could not be stored: this chat's attachment storage is full";
    switch (this.attachmentBlobs.refusal(decodedBytes(encodedBytes))?.code) {
      case ATTACHMENT_DISK_LOW_CODE:
        return 'could not be stored: the computer Station runs on is almost full';
      case ATTACHMENT_LIMIT_REACHED_CODE:
        return "could not be stored: this Station's limit for files is reached";
      default:
        return undefined;
    }
  }

  /**
   * Write the planned charges of the tool event being appended. Called only
   * inside the append's savepoint, on the path that inserts the event row, so
   * the charge commits and rolls back with the event.
   *
   * Unconditional by design: the keep-or-drop decision was made at projection
   * from the same budget, and in this process projection and append run
   * synchronously back to back (`orchestration-service.ts` `projectLiveEvent`
   * then `appendEvent`), so nothing charges in between. A second process
   * writing the same home between the two could overshoot by one event's
   * images.
   */
  private chargeCommittedToolImages(key: string | undefined): void {
    const pending =
      key === undefined ? undefined : this.pendingToolImages.get(key);
    if (!pending || pending.charges.size === 0) return;
    const insert = this.db.prepare(
      `INSERT INTO orchestration_attachment_quota (thread_id, encoded_bytes)
       VALUES (?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         encoded_bytes = encoded_bytes + excluded.encoded_bytes`,
    );
    for (const bytes of pending.charges.values()) {
      insert.run(pending.threadId, bytes);
    }
  }

  private isAttachmentBoundToThread(ref: string, threadId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM orchestration_attachment_refs
            WHERE blob_ref = ? AND thread_id = ? LIMIT 1`,
        )
        .get(ref, threadId) !== undefined
    );
  }

  /**
   * The persisted form of the images a `tool.completed` returned.
   *
   * Only bytes that reach THIS ingress become a binding. A reference that
   * arrives without bytes is bound only when this store wrote it while
   * projecting the same live event, or when it is already bound to the same
   * thread. Anything else — a replayed, imported, or relayed event naming a
   * digest — would otherwise bind a blob that may belong to someone else's
   * private thread to this one, and the attachment route would then serve it.
   * Content addressing makes that digest computable by anyone holding the
   * bytes, so possession of the reference proves nothing.
   *
   * An image is never allowed to lose the tool's only terminal (the row would
   * run forever). When it cannot be kept — its bytes are not the type it
   * declares, the chat's attachment budget is spent, the blob write failed, or
   * a bare reference cannot be bound — the event keeps the descriptor WITHOUT
   * bytes or reference (the "no preview" chip) and the output a reader sees
   * says which image was not kept and why.
   */
  private persistedToolImages(
    event: Extract<CanonicalRuntimeEvent, { method: 'tool.completed' }>,
  ): PersistedIngressForm {
    const { persisted, notKept, blobRefs, changed, stripped, key } =
      this.persistEngineImages(event, event.attachments ?? []);
    if (!changed) return { payload: event, blobRefs, toolImageKey: key };
    if (stripped > 0)
      this.observeAttachmentBytesStripped(stripped, event.provider);
    return {
      payload: {
        ...event,
        attachments: persisted,
        ...(notKept.length > 0
          ? { output: withToolImageNotes(event.output, notKept) }
          : {}),
      },
      blobRefs,
      toolImageKey: key,
    };
  }

  /**
   * The persisted form of a `content.host-images` event: its images go
   * through exactly the tool-image path (type check by content, the chat's
   * attachment budget, blob write, binding to this thread), and a source
   * whose image was not kept says so as `not-stored` rather than pointing at
   * a descriptor with no bytes.
   */
  private persistedHostImages(
    event: Extract<CanonicalRuntimeEvent, { method: 'content.host-images' }>,
  ): PersistedIngressForm {
    const { persisted, blobRefs, changed, stripped, key } =
      this.persistEngineImages(event, event.attachments ?? []);
    if (!changed) return { payload: event, blobRefs, toolImageKey: key };
    if (stripped > 0)
      this.observeAttachmentBytesStripped(stripped, event.provider);
    const sources = (event.sources ?? []).map((source) =>
      source.attachmentIndex !== undefined &&
      !persisted[source.attachmentIndex]?.blobRef
        ? { path: source.path, refused: 'not-stored' as const }
        : source,
    );
    return {
      payload: { ...event, attachments: persisted, sources },
      blobRefs,
      toolImageKey: key,
    };
  }

  /**
   * Store an engine-side event's images (a tool's, or a reply's host images)
   * and keep each as a reference, or as a bare descriptor with the reason.
   */
  private persistEngineImages(
    event: CanonicalRuntimeEvent,
    attachments: PersistedChatAttachment[],
  ) {
    if (attachments.some((attachment) => attachment.dataUrl !== undefined)) {
      const attachmentError = validateChatAttachments(
        attachments as Parameters<typeof validateChatAttachments>[0],
      );
      if (attachmentError)
        throw new EventStoreIngressError(attachmentError, {
          eventId: event.eventId,
          method: event.method,
          threadId: event.threadId,
        });
    }
    const live = this.pendingToolImages.get(this.toolImageKey(event));
    const blobRefs: string[] = [];
    const notKept: Array<{ name: string; reason: string }> = [];
    let stripped = 0;
    let changed = false;
    const persisted = attachments.map((attachment): PersistedChatAttachment => {
      const { dataUrl, blobRef, ...descriptor } = attachment;
      if (dataUrl === undefined) {
        if (
          isAttachmentBlobRef(blobRef) &&
          (live?.refs.has(blobRef) ||
            this.isAttachmentBoundToThread(blobRef, event.threadId))
        ) {
          blobRefs.push(blobRef);
          return attachment;
        }
        if (blobRef !== undefined) {
          changed = true;
          notKept.push({
            name: attachment.name,
            reason: 'is not stored on this Station',
          });
        }
        return descriptor;
      }
      changed = true;
      stripped += dataUrl.length;
      const parsed = parseChatAttachmentDataUrl(dataUrl);
      if (!parsed)
        throw new Error('Attachment projection rejected an invalid data URL.');
      if (
        sniffChatImageMimeType(
          Buffer.from(parsed.base64.slice(0, 24), 'base64'),
        ) !== attachment.mimeType
      ) {
        notKept.push({
          name: attachment.name,
          reason: `is not a valid ${attachment.mimeType} image`,
        });
        return descriptor;
      }
      const bytes = Buffer.from(parsed.base64, 'base64');
      const ref = attachmentBlobRefFor(bytes);
      const pending = this.pendingToolImagesFor(event);
      // The digest is known before any write, so a spent budget writes
      // nothing, and one (event, blob) pair is planned at most once. Images
      // already planned for this event count against the budget too.
      if (!pending.charges.has(ref)) {
        let planned = 0;
        for (const bytes of pending.charges.values()) planned += bytes;
        const reason = this.toolImageRefusal(
          event.threadId,
          planned + dataUrl.length,
        );
        if (reason) {
          notKept.push({ name: attachment.name, reason });
          return descriptor;
        }
        pending.charges.set(ref, dataUrl.length);
      }
      if (this.attachmentBlobs.writeBytes(bytes) !== ref) {
        pending.charges.delete(ref);
        notKept.push({ name: attachment.name, reason: 'could not be stored' });
        return descriptor;
      }
      pending.refs.add(ref);
      blobRefs.push(ref);
      return { ...descriptor, blobRef: ref };
    });
    const key = this.toolImageKey(event);
    const pending = this.pendingToolImages.get(key);
    if (pending && pending.refs.size === 0 && pending.charges.size === 0)
      this.pendingToolImages.delete(key);
    return { persisted, notKept, blobRefs, changed, stripped, key };
  }

  /**
   * One ingress seam for every runtime-event insert. The bounded projector
   * makes a data-only copy before any attachment write or database work; the
   * following stringify therefore cannot invoke a caller's getter/proxy or
   * allocate an unbounded JSON payload.
   */
  private prepareEventIngress(
    original: CanonicalRuntimeEvent,
  ): PreparedEventIngress {
    // Stored in the origin shape every Station version reads; what the origin
    // carried beyond it goes in the event's metadata, which older versions
    // ignore. Going back a version must never make a stored event unreadable.
    const event = storableEvent(original);
    // station#2210: every deterministic ingress rejection names its subject.
    // A canonical event's method and thread are the minimum a log reader
    // needs to find the producer; the reason itself stays verbatim.
    const projectWithIdentity = (
      value: unknown,
      options?: { allowCanonicalAttachmentDataUrls?: boolean },
    ): EventStoreIngressJson => {
      try {
        return new BoundedEventStoreIngressProjector(
          options?.allowCanonicalAttachmentDataUrls
            ? RAW_EVENT_INGRESS_LIMITS
            : STORED_EVENT_INGRESS_LIMITS,
        ).project(value, options);
      } catch (error) {
        if (error instanceof EventStoreIngressError) {
          const prefix =
            'Runtime event cannot be safely persisted by EventStore: ';
          const reason = error.message.startsWith(prefix)
            ? error.message.slice(prefix.length).replace(/\.$/, '')
            : error.message;
          const readable =
            typeof (event as { method?: unknown }).method === 'string';
          const identity = readable
            ? `method=${event.method}, threadId=${event.threadId}`
            : 'shape unavailable';
          throw new EventStoreIngressError(
            `(${identity}) ${reason}`,
            readable
              ? {
                  method: event.method,
                  threadId: event.threadId,
                  ...(typeof event.eventId === 'string'
                    ? { eventId: event.eventId }
                    : {}),
                }
              : {},
          );
        }
        throw error;
      }
    };
    // The raw projection (the only one admitting attachment data URLs) may
    // carry engine content up to the per-event ceiling; the stored form
    // below is held to the ordinary backstop.
    const projectedEvent = projectWithIdentity(event, {
      allowCanonicalAttachmentDataUrls: true,
    }) as unknown as CanonicalRuntimeEvent;
    // Never accept a provider/import's claim to these Station-owned fields.
    if (projectedEvent.method === 'tool.completed') {
      delete projectedEvent.htmlReply;
      delete projectedEvent.mcpAppResourceUri;
      if (
        (projectedEvent.provider === 'acp' ||
          projectedEvent.provider === 'codex') &&
        stationControlToolName(projectedEvent.toolName) === 'html_render'
      ) {
        const reference = htmlReplyReference(projectedEvent.output);
        if (
          reference?.sessionId === projectedEvent.threadId &&
          reference.pageId !== projectedEvent.eventId &&
          this.hasEventId(reference.pageId) &&
          this.htmlReplyPages().contains(reference)
        )
          projectedEvent.output = { success: true };
      }
      const replay = this.cachedStatement(
        'SELECT payload FROM orchestration_events WHERE id = ?',
      ).get(projectedEvent.eventId) as { payload: string } | undefined;
      const storedStamp = replay
        ? JSON.parse(replay.payload).mcpAppResourceUri
        : undefined;
      if (replay && typeof storedStamp === 'string')
        projectedEvent.mcpAppResourceUri = storedStamp;
      if (
        !replay &&
        projectedEvent.status === 'success' &&
        !projectedEvent.error &&
        !projectedEvent.outputReceipt?.truncated &&
        isSuccessfulMcpResult(projectedEvent.output)
      ) {
        const uri = this.mcpAppResourceResolver?.(projectedEvent.toolName);
        if (uri) projectedEvent.mcpAppResourceUri = uri;
      }
    }
    this.assertOwnershipImmutable(projectedEvent);
    let persisted: PersistedIngressForm;
    try {
      persisted = this.persistedForm(projectedEvent);
    } catch (error) {
      // Refused part-way through, after some bytes may have been written and
      // recorded as this event's: the event will never persist, so nothing it
      // recorded may vouch for a later append.
      this.settleToolImageCharges(this.toolImageKey(projectedEvent));
      throw error;
    }
    // docs/design/event-content-spill.md: large values in allowlisted
    // content fields move out of line; reserved-key objects are escaped.
    // The planner copies, so `projectedEvent` keeps the raw values that the
    // derived projections (search, title) read inside the append.
    const plan = planEventContentSpill(persisted.payload, {
      trustedUnavailableRoots: this.residualEvents.has(event),
    });
    if (plan.spilledToolResult && plan.payload.method === 'tool.completed') {
      // `snapshotEvent` derives these from the output; a reference cannot
      // be read there, so they are stamped from the raw value here.
      const stamped = plan.payload;
      const raw = plan.spilledToolResult;
      const toolName =
        typeof stamped.toolName === 'string' ? stamped.toolName : undefined;
      const pageReference =
        stationControlToolName(toolName) === 'html_render'
          ? htmlReplyReference(raw.output)
          : undefined;
      if (pageReference) stamped.htmlReply = pageReference;
      const refusal =
        parseStationControlRefusal(
          toolName,
          typeof raw.error === 'string' ? raw.error : undefined,
        ) ?? parseStationControlRefusal(toolName, raw.output);
      if (refusal) stamped.stationControlRefusal = refusal;
      const appearance = appearanceProposalReferenceOfEvent({
        ...stamped,
        output: raw.output,
      });
      if (appearance) stamped.appearanceProposal = appearance;
    }
    persisted = { ...persisted, payload: plan.payload };
    // Attachment projection can replace a very small inline data URL with a
    // longer digest reference, so measure its persisted shape independently.
    // It is now a plain projected value, not caller-controlled structure.
    let persistedPayload: EventStoreIngressJson;
    try {
      persistedPayload = projectWithIdentity(persisted.payload);
    } catch (error) {
      // Refused after its images were planned: the event will never persist.
      this.settleToolImageCharges(persisted.toolImageKey);
      throw error;
    }
    return {
      event: projectedEvent,
      requestId: persistedRequestId(projectedEvent),
      persisted,
      serializedPayload: JSON.stringify(persistedPayload),
      spills: plan.spills,
    };
  }

  /**
   * Events this store marked for the residual case (see
   * {@link markContentUnavailable}). Identity, never content, decides it.
   */
  private readonly residualEvents = new WeakSet<object>();

  /**
   * docs/design/event-content-spill.md#residual-refusal: a copy of `event`
   * whose spillable roots are replaced by `exceeds-ceiling` markers, which
   * this store keeps as markers (any other inbound marker is engine data and
   * is escaped). Undefined when the event has no spillable root to mark.
   */
  markContentUnavailable<T extends CanonicalRuntimeEvent>(
    event: T,
  ): T | undefined {
    const marked = withUnavailableContent(event);
    if (marked) this.residualEvents.add(marked);
    return marked;
  }

  /**
   * The residual case for a turn terminal: only its identity and outcome,
   * with the reply marked `exceeds-ceiling`, so the turn's end is recorded
   * whatever else it carried. Undefined for any other method.
   */
  minimalTurnTerminal(
    event: CanonicalRuntimeEvent,
  ): CanonicalRuntimeEvent | undefined {
    if (event.method !== 'turn.completed') return undefined;
    const minimal: CanonicalRuntimeEvent = {
      eventId: event.eventId,
      provider: event.provider,
      threadId: event.threadId,
      createdAt: event.createdAt,
      method: 'turn.completed',
      turnId: event.turnId,
      ...(event.invocationId !== undefined
        ? { invocationId: event.invocationId }
        : {}),
      ...(event.sessionState !== undefined
        ? { sessionState: event.sessionState }
        : {}),
      ...(event.previousState !== undefined
        ? { previousState: event.previousState }
        : {}),
      ...(event.finishReason !== undefined
        ? { finishReason: event.finishReason }
        : {}),
      ...(event.stopReason !== undefined
        ? { stopReason: event.stopReason }
        : {}),
      outputText: { $stationContent: 1, unavailable: 'exceeds-ceiling' },
    };
    this.residualEvents.add(minimal);
    return minimal;
  }

  /**
   * The ingress each live projection produced, keyed by the exact object
   * `projectLiveEvent` returned. Appending that object reuses it, so a
   * stored reference is never re-projected (which would escape it as engine
   * data, and drop the `mcpAppResourceUri` stamp). Identity cannot be forged
   * by event content.
   */
  private readonly preparedLiveIngress = new WeakMap<
    object,
    PreparedEventIngress
  >();

  private ingressFor(event: CanonicalRuntimeEvent): PreparedEventIngress {
    const prepared = this.preparedLiveIngress.get(event);
    if (prepared) {
      this.preparedLiveIngress.delete(event);
      return prepared;
    }
    // A copy of a live projection would re-ingest its references as engine
    // data (escaped), silently losing the content they name.
    // `spilledContent` is EventStore's to set; an event arriving with it is
    // such a copy or a producer's claim, and is refused either way.
    if (event.spilledContent)
      throw new EventStoreIngressError(
        'it claims spilledContent; append the object projectLiveEvent returned',
        {
          eventId: event.eventId,
          method: event.method,
          threadId: event.threadId,
        },
      );
    return this.prepareEventIngress(event);
  }

  /**
   * Write an append's spilled values, inside its savepoint. Idempotent:
   * the same value in the same thread has the same digest.
   */
  private recordEventContent(threadId: string, spills: PlannedSpill[]): void {
    if (spills.length === 0) return;
    const sql = `INSERT OR IGNORE INTO orchestration_event_content
         (thread_id, digest, kind, body, bytes) VALUES (?, ?, ?, ?, ?)`;
    const insert = this.writeStatement('eventContentInsert', sql);
    for (const spill of spills)
      insert.run(threadId, spill.digest, spill.kind, spill.body, spill.bytes);
  }

  private eventContentInsert?: ReturnType<EventStore['db']['prepare']>;

  private observeEventContentSpilled(
    event: CanonicalRuntimeEvent,
    spills: PlannedSpill[],
  ): void {
    if (spills.length === 0) return;
    try {
      const attributes = { provider: event.provider, method: event.method };
      eventContentValuesSpilled.add(spills.length, attributes);
      eventContentBytesSpilled.add(
        spills.reduce((sum, spill) => sum + spill.bytes, 0),
        attributes,
      );
    } catch {
      // Observation only.
    }
  }

  /**
   * Stored bodies for `digests` in one thread, batched under SQLite's
   * bound-parameter ceiling.
   */
  readEventContent(
    threadId: string,
    digests: readonly string[],
  ): Map<string, RuntimeEventContentBody> {
    const found = new Map<string, RuntimeEventContentBody>();
    const wanted = [...new Set(digests)].filter(isRuntimeEventContentDigest);
    for (let start = 0; start < wanted.length; start += 400) {
      const slice = wanted.slice(start, start + 400);
      const rows = this.retention.read(threadId, (db) =>
        db
          .prepare(
            `SELECT digest, kind, body FROM orchestration_event_content
           WHERE thread_id = ? AND digest IN (${slice.map(() => '?').join(',')})`,
          )
          .all(threadId, ...slice),
      ) as Array<{
        digest: string;
        kind: 'string' | 'json';
        body: string;
      }>;
      for (const row of rows)
        found.set(row.digest, { kind: row.kind, body: row.body });
    }
    return found;
  }

  /**
   * Remove content rows whose thread has no events: an older Station that
   * knows nothing of the table deleted the thread after a downgrade.
   */
  private sweepOrphanedEventContent(): void {
    const result = this.db.prepare(EVENT_CONTENT_ORPHAN_SWEEP).run() as {
      changes: number;
    };
    if (result.changes > 0) {
      try {
        eventContentOrphansSwept.add(result.changes);
      } catch {
        // Observation only.
      }
    }
  }

  /** One stored body, for the content route. */
  readEventContentBody(
    threadId: string,
    digest: string,
  ): (RuntimeEventContentBody & { bytes: number }) | undefined {
    if (!isRuntimeEventContentDigest(digest)) return undefined;
    const row = this.db
      .prepare(
        `SELECT kind, body, bytes FROM orchestration_event_content
         WHERE thread_id = ? AND digest = ?`,
      )
      .get(threadId, digest) as
      | { kind: 'string' | 'json'; body: string; bytes: number }
      | undefined;
    return row
      ? { kind: row.kind, body: row.body, bytes: Number(row.bytes) }
      : undefined;
  }

  /**
   * Opt-in resolution (docs/design/event-content-spill.md#resolution-seam):
   * replace every reference in these events with its stored value, with one
   * batched lookup per thread. Events without `spilledContent` pass through
   * untouched (literal wrappers are still unwrapped).
   */
  resolveEventContent<T extends PersistedRuntimeEvent>(
    events: readonly T[],
  ): T[] {
    const byThread = new Map<string, Set<string>>();
    for (const event of events) {
      if (!event.payload.spilledContent) continue;
      const refs = collectRuntimeEventContentRefs(event.payload);
      if (refs.length === 0) continue;
      const set = byThread.get(event.threadId) ?? new Set<string>();
      for (const ref of refs) set.add(ref.ref);
      byThread.set(event.threadId, set);
    }
    const bodies = new Map<string, Map<string, RuntimeEventContentBody>>();
    for (const [threadId, digests] of byThread)
      bodies.set(threadId, this.readEventContent(threadId, [...digests]));
    return events.map((event) => {
      const found = bodies.get(event.threadId);
      const payload = resolveRuntimeEventContent(event.payload, (ref) =>
        found?.get(ref),
      );
      return { ...event, payload };
    });
  }

  /** {@link resolveEventContent} for a single canonical event of `threadId`. */
  resolveCanonicalEventContent<T extends CanonicalRuntimeEvent>(event: T): T {
    if (!event.spilledContent)
      return resolveRuntimeEventContent(event, () => undefined);
    const refs = collectRuntimeEventContentRefs(event);
    const found = this.readEventContent(
      event.threadId,
      refs.map((ref) => ref.ref),
    );
    const resolved = resolveRuntimeEventContent(event, (ref) => found.get(ref));
    return resolved.method === 'request.opened' &&
      resolved.allowedDecisions === undefined &&
      collectRuntimeEventContentRefs(resolved).length === 0
      ? (publishApprovalDecisions(resolved) as T)
      : resolved;
  }

  /**
   * The only event shape allowed to leave a provider-facing server seam. It
   * writes the server-only blob before any live or persisted projection and
   * throws rather than falling back to a data URL.
   */
  projectLiveEvent(event: CanonicalRuntimeEvent): CanonicalRuntimeEvent {
    const prepared = this.prepareEventIngress(event);
    const live = prepared.persisted.payload;
    this.preparedLiveIngress.set(live, prepared);
    return live;
  }

  /**
   * Bind blobs to the thread that referenced them, inside the caller's
   * savepoint so the binding cannot outlive or precede its event.
   */
  private recordAttachmentRefs(threadId: string, blobRefs: string[]): void {
    if (blobRefs.length === 0) return;
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO orchestration_attachment_refs (blob_ref, thread_id)
       VALUES (?, ?)`,
    );
    for (const ref of blobRefs) insert.run(ref, threadId);
  }

  /**
   * Every thread bound to `ref`, unnarrowed. Diagnostics and tests only — the
   * blob route must use {@link listAttachmentCandidateThreads}, whose cost and
   * timing do not depend on how many threads reference the blob.
   */
  listAttachmentThreads(ref: string): string[] {
    if (!isAttachmentBlobRef(ref)) return [];
    return (
      this.db
        .prepare(
          `SELECT thread_id FROM orchestration_attachment_refs WHERE blob_ref = ?`,
        )
        .all(ref) as Array<{ thread_id: string }>
    ).map((row) => row.thread_id);
  }

  /**
   * Threads bound to `ref` that `ownerUserId` could plausibly read, bounded.
   *
   * This is a NARROWING, never an authorization: it can only ever return
   * fewer candidates than are bound, and the caller still puts every one
   * through the real session-read predicate. A false negative here refuses a
   * read; a false positive cannot grant one.
   *
   * It exists because "check every bound thread" leaked through the clock
   * (archive#3385 review). An unbound digest cost zero predicate calls while a
   * digest bound to N unreadable threads cost N — and the owner fold behind
   * that predicate deliberately never caches a negative, at ~4.4ms of
   * synchronous work each. Response time therefore answered the exact question
   * the 404 refuses to: does anyone on this Station hold these bytes. Filtering
   * by owner in SQL collapses "bound to threads you cannot read" onto "not
   * bound at all" — both return zero rows and cost zero predicate calls — and
   * `LIMIT` keeps the authorized path off N as well.
   *
   * `owner_user_id` comes from the conversation-history projection, which
   * materializes the same `metadata.userId` the owner fold reads, written on
   * this same append path. Rows with no owner stay candidates for the real
   * predicate to decide (it refuses an ownerless session for every caller):
   * narrowing is an optimisation, never the authorization.
   */
  listAttachmentCandidateThreads(
    ref: string,
    ownerUserId: string | undefined,
    limit = ATTACHMENT_CANDIDATE_THREAD_LIMIT,
  ): string[] {
    if (!isAttachmentBlobRef(ref)) return [];
    return (
      this.db
        .prepare(
          `SELECT r.thread_id
             FROM orchestration_attachment_refs r
             LEFT JOIN orchestration_conversation_history h
               ON h.thread_id = r.thread_id
            WHERE r.blob_ref = ?
              AND (h.owner_user_id IS NULL OR h.owner_user_id = ?)
            LIMIT ?`,
        )
        .all(ref, ownerUserId ?? null, limit) as Array<{ thread_id: string }>
    ).map((row) => row.thread_id);
  }

  /**
   * Put the bytes back, where they are still there. An attachment whose blob
   * retention has reclaimed keeps its `blobRef` and gains no `dataUrl` — the
   * transcript projection renders it as a chip without a preview rather than
   * dropping it, so a reclaimed attachment stays visible as something the turn
   * carried instead of becoming a hole.
   *
   * Rows written before the blob store existed already carry `dataUrl` and are
   * returned untouched; there is no migration, only a read that handles both.
   */
  private hydrateAttachments(
    event: PersistedRuntimeEvent,
  ): PersistedRuntimeEvent {
    const payload = event.payload;
    if (payload.method !== 'turn.started' || !payload.attachments?.length) {
      return event;
    }
    let changed = false;
    const attachments = payload.attachments.map(
      (attachment): PersistedChatAttachment => {
        if (attachment.dataUrl !== undefined) return attachment;
        if (!isAttachmentBlobRef(attachment.blobRef)) return attachment;
        const base64 = this.attachmentBlobs.read(attachment.blobRef);
        if (base64 === undefined) return attachment;
        changed = true;
        return {
          ...attachment,
          dataUrl: `data:${attachment.mimeType};base64,${base64}`,
        };
      },
    );
    return changed ? { ...event, payload: { ...payload, attachments } } : event;
  }

  /**
   * Row mapper for every read that owes its caller the complete turn — the
   * transcript projection and, critically, recovery's re-dispatch of a
   * recorded turn.
   *
   * Three reads deliberately use the plain mapper instead and hand on the
   * reference, because inflating megabytes of image into them is the thing
   * this design exists to prevent:
   * - `listEventWindowByTurn` — byte-budgeted; hydrating pushes `turn.started`
   *   past `snapshotEvent`'s ceiling, which strips the payload entirely.
   * - `listEventsAfterGlobalSequence` — the SSE replay, whose frame budget is
   *   computed from the STORED payload length.
   * - `listEventPage` — bounded by an event COUNT, not by bytes, so hydrating
   *   it would make one page's response the sum of its attachments with
   *   nothing to cap it.
   *
   * Their consumers render the reference through the transcript projection's
   * chip, and `GET /api/attachments/:ref` fetches the bytes on demand.
   */
  protected mapEventRow(row: any, hydrate = true): PersistedRuntimeEvent {
    if (row.payload === null)
      throw new Error('Projection payload exceeds read budget');
    const event = mapPersistedEventRow(row);
    return hydrate && !this.deferAttachmentHydration
      ? this.hydrateAttachments(event)
      : event;
  }

  /**
   * `coCommit` (#3561) is a synchronous participant in this append's
   * transaction: it runs inside the savepoint, after the write lock is taken
   * and before the event row, so its writes commit with the event or roll
   * back with it. It is what a durable projection of the event (the session
   * row, a provider turn's boundary row) uses instead of a transaction of its
   * own that could commit when the append does not. It runs once per call,
   * including for an exact replay of a stored event, and a throw from it
   * fails the append.
   */
  appendEvent(
    event: CanonicalRuntimeEvent,
    declaredOutputs: readonly NativeOutputTerminalAdmission[] = [],
    coCommit?: () => void,
  ): number {
    if (
      declaredOutputs.length > 0 &&
      (event.method !== 'turn.completed' || !event.turnId)
    ) {
      throw new Error(
        'Declared output admission requires a durable completed turn.',
      );
    }
    const ingress = this.ingressFor(event);
    // A tool image's quota charge is written inside this append's savepoint
    // (`chargeCommittedToolImages`); afterwards the pending entry is dropped.
    try {
      return this.appendIngressedEvent(ingress, declaredOutputs, coCommit);
    } finally {
      this.settleToolImageCharges(ingress.persisted.toolImageKey);
    }
  }

  private appendIngressedEvent(
    ingress: PreparedEventIngress,
    declaredOutputs: readonly NativeOutputTerminalAdmission[],
    coCommit: (() => void) | undefined,
  ): number {
    const event = ingress.event;
    const startedAt = performance.now();
    const { requestId, persisted, serializedPayload } = ingress;
    // Blob writes happen here, before the savepoint: they are filesystem work
    // that must not run inside a SQLite transaction, and a failed write
    // rejects the append rather than falling back to inline bytes.
    //
    // A rollback below — or `appendEventIfAbsent` skipping a duplicate — can
    // therefore leave bytes on disk that no binding references. They are
    // unreachable (the route authorizes through bindings, and there are none)
    // and removed after a week, so they are wasted space rather than exposure.
    let workItemAdmission: SessionWorkItemTerminalAdmission | undefined;
    // An opening failure is intentionally outside the try: no candidate has
    // been taken yet, so there is no process-local claim to settle.
    this.openAppendEventSavepoint();
    let nextSequence: number;
    let globalSequence: number;
    let replayedSequence: number | undefined;
    try {
      this.reserveEventAppendWriter();
      this.retention.restore(event.threadId);
      coCommit?.();
      // A participant that swallowed an error SQLite answered by rolling
      // back the whole transaction (SQLITE_FULL, IOERR, NOMEM) returns into
      // autocommit mode: every statement below would commit on its own and
      // RELEASE would then report the stored event as failed. Fail it here,
      // while nothing has been written (#3561 review F1). No error reached
      // this frame, so there is no cause to attach: the participant that
      // swallowed it is the one to fix.
      if (!this.db.isTransaction) throw new EventAppendTransactionLostError();
      // Persisted event time is the sole replay authority. A new terminal gets
      // exactly one host observation time, shared by its event and association.
      const observedAt =
        this.readPersistedEventObservedAt(event.eventId) ??
        new Date().toISOString();
      workItemAdmission = this.takeSessionWorkItemAdmission(event, observedAt);
      nextSequence = this.nextSequence(event.threadId);
      globalSequence = this.nextGlobalSequence();
      const insertSlot =
        declaredOutputs.length || event.method === 'tool.completed'
          ? 'appendEventInsertOrIgnore'
          : 'appendEventInsert';
      const insertSql = `${declaredOutputs.length || event.method === 'tool.completed' ? 'INSERT OR IGNORE' : 'INSERT'} INTO orchestration_events
          (id, provider, thread_id, turn_id, method, request_id, session_state, payload, created_at, observed_at, sequence, global_sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      const insertStatement = this.writeStatement(insertSlot, insertSql);
      const insert = insertStatement.run(
        event.eventId,
        event.provider,
        event.threadId,
        event.turnId ?? null,
        event.method,
        requestId,
        event.sessionState ?? null,
        serializedPayload,
        event.createdAt,
        observedAt,
        nextSequence,
        globalSequence,
      ) as { changes: number };
      if (insert.changes === 0) {
        // Exact terminal event replay is idempotent only when every opaque
        // handle was already consumed by that same event. A different event
        // never gets to redeem it.
        const existing = this.db
          .prepare(
            `SELECT sequence, provider, thread_id, turn_id, method, payload, created_at, observed_at
             FROM orchestration_events WHERE id = ?`,
          )
          .get(event.eventId) as
          | {
              sequence?: number;
              provider?: string;
              thread_id?: string;
              turn_id?: string | null;
              method?: string;
              payload?: string;
              created_at?: string;
              observed_at?: string | null;
            }
          | undefined;
        const uses = this.db.prepare(
          'SELECT event_id FROM orchestration_declared_output_handle_uses WHERE handle = ?',
        );
        const storedDeclarations = this.db
          .prepare(
            `SELECT declaration_id, thread_id, turn_id, tool_call_id, declared_at, label, descriptor
           FROM orchestration_declared_outputs WHERE event_id = ? ORDER BY declaration_id`,
          )
          .all(event.eventId) as Array<{
          declaration_id: string;
          thread_id: string;
          turn_id: string;
          tool_call_id: string;
          declared_at: string;
          label: string | null;
          descriptor: string;
        }>;
        const expectedDeclarations = [...declaredOutputs]
          .map((admission) => admission.declaration)
          .sort((a, b) => a.declarationId.localeCompare(b.declarationId));
        const storedAssociation = this.readStoredSessionWorkItemAssociation(
          event.eventId,
        );
        if (
          !existing ||
          existing.provider !== event.provider ||
          existing.thread_id !== event.threadId ||
          existing.turn_id !== (event.turnId ?? null) ||
          existing.method !== event.method ||
          existing.created_at !== event.createdAt ||
          existing.payload !== serializedPayload ||
          storedDeclarations.length !== expectedDeclarations.length ||
          declaredOutputs.some(
            (admission) =>
              (uses.get(admission.handle) as { event_id?: string } | undefined)
                ?.event_id !== event.eventId,
          ) ||
          storedDeclarations.some((stored, index) => {
            const expected = expectedDeclarations[index];
            return (
              !expected ||
              stored.declaration_id !== expected.declarationId ||
              stored.thread_id !== expected.sessionId ||
              stored.turn_id !== expected.turnId ||
              stored.tool_call_id !== expected.toolCallId ||
              stored.declared_at !== expected.declaredAt ||
              stored.label !== (expected.label ?? null) ||
              stored.descriptor !== JSON.stringify(expected.descriptor)
            );
          }) ||
          !this.matchesWorkItemReplay(
            event,
            workItemAdmission,
            storedAssociation,
            existing?.observed_at,
          )
        ) {
          throw new Error(
            'Declared output admission replay does not match its original terminal event.',
          );
        }
        this.db.exec('RELEASE SAVEPOINT append_event_history');
        replayedSequence = Number(existing.sequence);
      } else {
        const highWaterSql =
          'UPDATE orchestration_stream_identity SET high_water = ? WHERE singleton = 1';
        const highWaterUpdate = this.writeStatement(
          'appendEventHighWaterUpdate',
          highWaterSql,
        );
        highWaterUpdate.run(globalSequence);
        this.recordAttachmentRefs(event.threadId, persisted.blobRefs);
        recordSessionOwnership(this.db, event, globalSequence);
        deriveCascadeStopIntents(this.db, event, globalSequence, (childId) =>
          this.isCascadeSessionSettled(childId),
        );
        this.recordEventContent(event.threadId, ingress.spills);
        this.chargeCommittedToolImages(persisted.toolImageKey);
        this.projectAppendedEvent(
          event,
          globalSequence,
          requestId,
          nextSequence,
        );
        this.recordDeclaredOutputs(event, declaredOutputs);
        this.observeInsertedInvocationTerminal(event);
        if (workItemAdmission) this.faults.sessionWorkItemAdmission?.();
        if (workItemAdmission?.kind === 'association')
          this.recordSessionWorkItemAssociation(
            event,
            workItemAdmission.association,
          );
        this.db.exec('RELEASE SAVEPOINT append_event_history');
      }
    } catch (error) {
      try {
        // SQLite may already have rolled the whole transaction back; a
        // ROLLBACK TO would then fail and mask the original error.
        if (this.db.isTransaction)
          this.db.exec(
            'ROLLBACK TO SAVEPOINT append_event_history; RELEASE SAVEPOINT append_event_history',
          );
      } finally {
        // A SQLite rollback error cannot strand a claim; its candidate must be
        // retryable unless the savepoint release above already committed it.
        this.rollbackSessionWorkItemAdmission(workItemAdmission);
      }
      throw error;
    }
    // #3561: past RELEASE the event is durable, so nothing below may report
    // this append as failed or answer with a ROLLBACK TO the released
    // savepoint (SQLite: `no such savepoint`).
    this.commitSessionWorkItemAdmission(workItemAdmission);
    if (replayedSequence !== undefined) return replayedSequence;
    // archive#3433: deliberately OUTSIDE the transaction's error boundary
    // (a throwing instrument here must not be caught as a store failure and
    // answered with a ROLLBACK against a transaction that has already
    // committed), and guarded so it cannot fail THIS call either — see
    // {@link observeEventPersisted}. The row is already committed; a caller
    // must see this append succeed, not fail because an exporter is down.
    observeEventPersisted(
      () => orchestrationEventsPersisted,
      () => orchestrationEventPersistDuration,
      performance.now() - startedAt,
      { provider: event.provider, method: event.method },
    );
    this.observeEventContentSpilled(event, ingress.spills);
    this.notifyEventCommitted(event, globalSequence);
    return nextSequence;
  }

  private observeInsertedInvocationTerminal(
    event: CanonicalRuntimeEvent,
  ): void {
    if (
      event.invocationId === undefined ||
      !['turn.completed', 'turn.aborted', 'runtime.error'].includes(
        event.method,
      )
    )
      return;
    // Exact verification reads the inserted canonical fact on this transaction.
    const observed = this.sessionTurnBoundaries.observe(event);
    if (observed.kind !== 'applied')
      throw new Error('Invocation terminal observation unavailable.');
    if (event.method !== 'turn.completed' || !event.turnId) return;
    this.db.exec('SAVEPOINT context_seed_witness_projection');
    try {
      this.projectConversationSeedWitness(event);
      this.db.exec('RELEASE SAVEPOINT context_seed_witness_projection');
    } catch {
      // Derived proof cannot erase a provider fact. Roll back any partial
      // witness so a projection failure leaves context delivery unverified.
      this.db.exec(
        'ROLLBACK TO SAVEPOINT context_seed_witness_projection; RELEASE SAVEPOINT context_seed_witness_projection',
      );
      logger.warn(
        'Context delivery projection failed; witness update rolled back.',
        {
          threadId: event.threadId,
          invocationId: event.invocationId,
        },
      );
    }
  }

  private projectConversationSeedWitness(event: CanonicalRuntimeEvent): void {
    if (
      event.method !== 'turn.completed' ||
      !event.invocationId ||
      !event.turnId
    )
      return;
    const handoffKey = this.db
      .prepare(`SELECT conversation_id, idempotency_key FROM orchestration_conversation_handoffs
      WHERE session_id = ? AND context_seed_json IS NOT NULL`)
      .get(event.threadId) as
      | { conversation_id: string; idempotency_key: string }
      | undefined;
    const reference = this.conversationForkContextReference(event.threadId);
    const startSeed = this.conversationStartContext(event.threadId);
    if (!handoffKey && reference?.state !== 'ready' && !startSeed) return;
    const capturedKey = this.db
      .prepare(`SELECT client_turn_id FROM orchestration_prepared_turns
      WHERE thread_id = ? AND invocation_id = ?`)
      .get(event.threadId, event.invocationId) as
      | { client_turn_id: string | null }
      | undefined;
    const clientTurnId = capturedKey?.client_turn_id;
    if (!clientTurnId) return;
    let context:
      | {
          kind: ConversationSeedWitness['kind'];
          contextId: string;
          contextDigest: string;
          seed: import('./conversation-handoff-module.js').ConversationContextSeedPin;
        }
      | undefined;
    if (
      handoffKey &&
      clientTurnId ===
        conversationHandoffClientTurnId(
          handoffKey.conversation_id,
          handoffKey.idempotency_key,
        )
    ) {
      const handoff = this.conversationHandoffForSession(event.threadId);
      if (!handoff?.contextSeed) return;
      context = {
        kind: 'handoff',
        contextId: handoff.sessionId,
        contextDigest: handoff.contextSeed.pinDigest,
        seed: handoff.contextSeed,
      };
    } else {
      const start = this.latestEventByMethod(event.threadId, 'session.started');
      const metadata =
        start?.payload.method === 'session.started'
          ? start.payload.metadata
          : undefined;
      const startCarrier = startSeed
        ? readConversationStartSeedCarrier(metadata, startSeed)
        : undefined;
      if (startSeed && startCarrier?.clientTurnId === clientTurnId)
        context = {
          kind: 'boundary',
          contextId: event.threadId,
          contextDigest: startSeed.pinDigest,
          seed: startSeed,
        };
      const carrier = metadata?.forkSeedCarrier;
      if (
        reference?.state === 'ready' &&
        carrier &&
        typeof carrier === 'object' &&
        'clientTurnId' in carrier &&
        carrier.clientTurnId === clientTurnId &&
        'contextDigest' in carrier &&
        carrier.contextDigest === reference.digest
      ) {
        const snapshot = this.conversationForkContextSnapshot(event.threadId);
        if (!snapshot) return;
        context = {
          kind: 'fork',
          contextId: reference.forkEventId,
          contextDigest: reference.digest,
          seed: readConversationContextSeedPin(snapshot.seedPinJson),
        };
      }
    }
    if (!context) return;
    const prepared = this.readPreparedTurnIntent(
      event.threadId,
      event.invocationId,
    );
    if (!prepared || prepared.capture.clientTurnId !== clientTurnId) return;
    const terminal = this.readInvocationTerminal(
      event.threadId,
      event.invocationId,
      event.turnId,
    );
    if (
      terminal.kind !== 'found' ||
      terminal.fact.terminalEventId !== event.eventId
    )
      return;
    if (
      !context ||
      !prepared.capture.adapterInput.ambientContext?.includes(context.seed.text)
    )
      return;
    const capturedNativeIdentity =
      prepared.capture.resumeGuard.binding.nativeIdentityKey;
    const reportedNativeIdentity =
      event.metadata?.[NATIVE_TURN_IDENTITY_METADATA_KEY];
    if (
      capturedNativeIdentity !== undefined &&
      (typeof capturedNativeIdentity !== 'string' ||
        !/^[a-f0-9]{64}$/.test(capturedNativeIdentity))
    )
      return;
    if (
      reportedNativeIdentity !== undefined &&
      (typeof reportedNativeIdentity !== 'string' ||
        !/^[a-f0-9]{64}$/.test(reportedNativeIdentity))
    )
      return;
    if (
      capturedNativeIdentity &&
      reportedNativeIdentity &&
      capturedNativeIdentity !== reportedNativeIdentity
    )
      return;
    // A first identity can arrive after preparation. Only its engine terminal
    // may fill that gap; the mutable carrier binding cannot attest delivery.
    const native = capturedNativeIdentity ?? reportedNativeIdentity;
    const witness = createConversationSeedWitness({
      kind: context.kind,
      contextId: context.contextId,
      contextDigest: context.contextDigest,
      threadId: event.threadId,
      clientTurnId,
      seedDigest: context.seed.seedDigest,
      invocationId: event.invocationId,
      providerTurnId: event.turnId,
      terminalEventId: event.eventId,
      ...(native ? { nativeIdentityKey: native } : {}),
    });
    this.db
      .prepare(`INSERT OR IGNORE INTO orchestration_context_seed_witnesses
      (thread_id, client_turn_id, context_kind, context_id, context_digest, native_identity_key, witness_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(
        event.threadId,
        clientTurnId,
        witness.kind,
        witness.contextId,
        witness.contextDigest,
        witness.nativeIdentityKey ?? null,
        JSON.stringify(witness),
      );
    if (
      this.conversationSeedWitness(event.threadId, clientTurnId)?.digest !==
      witness.digest
    )
      throw new Error(
        'Context delivery evidence conflicts with its completed invocation.',
      );
  }

  conversationSeedWitness(
    threadId: string,
    clientTurnId: string,
  ): ConversationSeedWitness | undefined {
    const row = this.db
      .prepare(`SELECT context_kind, context_id, context_digest, native_identity_key, witness_json
      FROM orchestration_context_seed_witnesses WHERE thread_id = ? AND client_turn_id = ?`)
      .get(threadId, clientTurnId) as
      | {
          context_kind: string;
          context_id: string;
          context_digest: string;
          native_identity_key: string | null;
          witness_json: string;
        }
      | undefined;
    if (!row) return undefined;
    const witness = readConversationSeedWitness(row.witness_json);
    if (
      witness.threadId !== threadId ||
      witness.clientTurnId !== clientTurnId ||
      witness.kind !== row.context_kind ||
      witness.contextId !== row.context_id ||
      witness.contextDigest !== row.context_digest ||
      (witness.nativeIdentityKey ?? null) !== row.native_identity_key
    )
      throw new Error('Context delivery evidence is unavailable.');
    return witness;
  }

  contextSeedWitnessHasCurrentNativeBinding(
    witness: ConversationSeedWitness,
  ): boolean {
    return (
      witness.nativeIdentityKey !== undefined &&
      this.db
        .prepare(`SELECT 1 FROM orchestration_native_session_bindings
      WHERE session_id = ? AND identity_key = ?`)
        .get(witness.threadId, witness.nativeIdentityKey) !== undefined
    );
  }

  /**
   * #2309: register a process-local observer of committed writes (see
   * {@link EventStoreCommitObserver}). Returns the unsubscribe function.
   */
  observeCommits(observer: EventStoreCommitObserver): () => void {
    this.commitObservers.add(observer);
    return () => {
      this.commitObservers.delete(observer);
    };
  }

  private notifyCommitObservers(
    call: (observer: EventStoreCommitObserver) => void,
  ): void {
    for (const observer of this.commitObservers) {
      try {
        call(observer);
      } catch {
        // Observation only: the write already committed.
      }
    }
  }

  private notifyEventCommitted(
    event: CanonicalRuntimeEvent,
    globalSequence: number,
  ): void {
    const capture = this.nativeForkNoticeCapture;
    if (capture) {
      if (
        capture.eventDigests.get(event.eventId) !==
        nativeForkHash(nativeForkJson(event))
      )
        throw new ConversationForkContextError(
          'Unexpected event inside native fork commit.',
        );
      capture.notices.push({ kind: 'event', event, globalSequence });
      return;
    }
    if (this.commitObservers.size === 0) return;
    // Our own savepoint is released; a transaction still open here belongs
    // to a caller and can still roll this row back.
    const deferred = this.db.isTransaction;
    this.notifyCommitObservers((observer) =>
      observer.eventCommitted?.({ event, globalSequence, deferred }),
    );
  }

  private notifyLineageChanged(conversationId: string, sessionId: string) {
    const capture = this.nativeForkNoticeCapture;
    if (capture) {
      if (capture.targetId !== conversationId || capture.targetId !== sessionId)
        throw new ConversationForkContextError(
          'Unexpected lineage inside native fork commit.',
        );
      capture.notices.push({ kind: 'lineage', conversationId, sessionId });
      return;
    }
    if (this.commitObservers.size === 0) return;
    this.notifyCommitObservers((observer) =>
      observer.lineageChanged?.({ conversationId, sessionId }),
    );
  }

  /** Stages a reviewed, pre-terminal candidate without exposing the registry. */
  stageSessionWorkItemCandidate(input: {
    candidate: SessionWorkItemCandidate;
    current: () => boolean;
  }) {
    return this.sessionWorkItemAdmissions.stage(input);
  }

  private reserveEventAppendWriter(): void {
    // A read-first savepoint cannot upgrade under a peer writer: SQLite
    // refuses that upgrade without consulting busy_timeout. Acquire the
    // writer first while leaving the cursor and savepoint lifetime unchanged.
    this.writeStatement(
      'appendEventWriterReservation',
      'UPDATE orchestration_stream_identity SET high_water = high_water WHERE singleton = 1',
    ).run();
  }

  private openAppendEventSavepoint(): void {
    this.faults.sessionWorkItemSavepointOpen?.();
    this.db.exec('SAVEPOINT append_event_history');
  }

  private readPersistedEventObservedAt(eventId: string): string | undefined {
    const row = this.cachedStatement(
      `SELECT observed_at, typeof(observed_at) AS observed_at_type
           FROM orchestration_events WHERE id = ?`,
    ).get(eventId) as
      | { observed_at?: unknown; observed_at_type?: unknown }
      | undefined;
    if (!row) return undefined;
    if (
      row.observed_at_type !== 'text' ||
      typeof row.observed_at !== 'string' ||
      row.observed_at.length === 0
    )
      throw new SessionWorkItemObservationCorruptionError();
    return row.observed_at;
  }

  /** Descriptor-only internal read; callers must project its closed contract. */
  listSessionWorkItemObservations(input: {
    sessionId: string;
    conversationId: string;
  }): readonly unknown[] {
    const rows = this.db
      .prepare(
        `SELECT rowid AS row_id, association_id, session_id, conversation_id,
                event_id, turn_id, tool_call_id, observed_at,
                typeof(association_json) AS association_json_type,
                LENGTH(CAST(association_json AS BLOB)) AS association_json_bytes
          FROM orchestration_session_work_item_associations
          WHERE session_id = ? AND conversation_id = ?
          ORDER BY observed_at ASC, association_id ASC
          LIMIT ?`,
      )
      .all(
        input.sessionId,
        input.conversationId,
        SESSION_WORK_ITEM_READ_MAX_OBSERVATIONS + 1,
      ) as SessionWorkItemAssociationMetadataRow[];
    try {
      let totalBytes = 0;
      for (const row of rows) {
        this.assertSessionWorkItemAssociationMetadata(row);
        totalBytes += row.association_json_bytes as number;
        if (totalBytes > SESSION_WORK_ITEM_READ_MAX_SERIALIZED_BYTES)
          throw new SessionWorkItemObservationCorruptionError();
      }
      return rows.map((row) => this.readSessionWorkItemAssociationContent(row));
    } catch (error) {
      if (error instanceof SessionWorkItemObservationCorruptionError)
        throw error;
      throw new SessionWorkItemObservationCorruptionError();
    }
  }

  private takeSessionWorkItemAdmission(
    event: CanonicalRuntimeEvent,
    observedAt: string,
  ): SessionWorkItemTerminalAdmission | undefined {
    if (event.method !== 'tool.completed' || !event.turnId || !event.toolCallId)
      return undefined;
    const conversationId = this.conversationSessionLineage.sessionForExecution(
      event.threadId,
    )?.conversationId;
    if (!conversationId) return undefined;
    const taken = this.sessionWorkItemAdmissions.take({
      eventId: event.eventId,
      threadId: event.threadId,
      conversationId,
      turnId: event.turnId,
      toolCallId: event.toolCallId,
      method: event.method,
      status: event.status,
      observedAt,
    });
    if (taken.kind === 'taken')
      return {
        kind: 'association',
        claim: taken.claim,
        association: taken.association,
      };
    return taken.kind === 'closed'
      ? { kind: 'closed', claim: taken.claim }
      : undefined;
  }

  private commitSessionWorkItemAdmission(
    admission: SessionWorkItemTerminalAdmission | undefined,
  ): void {
    if (!admission) return;
    // Runs after RELEASE. This can only reject if EventStore itself
    // double-settles a private claim. Persistence is already authoritative,
    // so a rejection is logged and the committed append still succeeds.
    try {
      this.sessionWorkItemAdmissions.commit(admission.claim);
    } catch (error) {
      logger.warn(
        'Session work-item admission settled after its event committed',
        {
          error: errorMessage(error),
        },
      );
    }
  }

  private rollbackSessionWorkItemAdmission(
    admission: SessionWorkItemTerminalAdmission | undefined,
  ): void {
    if (!admission) return;
    this.sessionWorkItemAdmissions.rollback(admission.claim);
  }

  private recordSessionWorkItemAssociation(
    event: CanonicalRuntimeEvent,
    association: SessionWorkItemAssociation,
  ): void {
    if (
      event.method !== 'tool.completed' ||
      association.sessionId !== event.threadId ||
      association.eventId !== event.eventId ||
      association.turnId !== event.turnId ||
      association.toolCallId !== event.toolCallId
    )
      throw new Error('Invalid Session work-item admission.');
    this.db
      .prepare(
        `INSERT INTO orchestration_session_work_item_associations
         (association_id, session_id, conversation_id, event_id, turn_id, tool_call_id, observed_at, association_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        association.associationId,
        association.sessionId,
        association.conversationId,
        association.eventId,
        association.turnId,
        association.toolCallId,
        association.observedAt,
        JSON.stringify(association),
      );
  }

  private readStoredSessionWorkItemAssociation(
    eventId: string,
  ): SessionWorkItemAssociation | undefined {
    const rows = this.db
      .prepare(
        `SELECT rowid AS row_id, association_id, session_id, conversation_id,
                event_id, turn_id, tool_call_id, observed_at,
                typeof(association_json) AS association_json_type,
                LENGTH(CAST(association_json AS BLOB)) AS association_json_bytes
           FROM orchestration_session_work_item_associations
          WHERE event_id = ?
          ORDER BY association_id ASC
          LIMIT 2`,
      )
      .all(eventId) as Array<Record<string, unknown>>;
    if (rows.length === 0) return undefined;
    let totalBytes = 0;
    for (const row of rows) {
      this.assertSessionWorkItemAssociationMetadata(row);
      totalBytes += row.association_json_bytes as number;
      if (totalBytes > SESSION_WORK_ITEM_READ_MAX_SERIALIZED_BYTES)
        throw new SessionWorkItemObservationCorruptionError();
    }
    if (rows.length !== 1)
      throw new SessionWorkItemObservationCorruptionError();
    try {
      return this.readSessionWorkItemAssociationContent(rows[0]!);
    } catch (error) {
      if (error instanceof SessionWorkItemObservationCorruptionError)
        throw error;
      throw new SessionWorkItemObservationCorruptionError();
    }
  }

  private matchesWorkItemReplay(
    event: CanonicalRuntimeEvent,
    admission: SessionWorkItemTerminalAdmission | undefined,
    stored: SessionWorkItemAssociation | undefined,
    eventObservedAt: unknown,
  ): boolean {
    if (stored) {
      if (
        event.method !== 'tool.completed' ||
        stored.sessionId !== event.threadId ||
        stored.eventId !== event.eventId ||
        stored.turnId !== event.turnId ||
        stored.toolCallId !== event.toolCallId ||
        stored.observedAt !== eventObservedAt
      )
        return false;
    }
    if (admission?.kind === 'association')
      return JSON.stringify(admission.association) === JSON.stringify(stored);
    return admission?.kind !== 'closed' || !stored;
  }

  /**
   * Second pass after metadata admission. CASE guarantees an oversized value
   * reaches the adapter as NULL, and repeated metadata closes the mutation
   * window between the two reads.
   */
  private readSessionWorkItemAssociationContent(
    metadata: SessionWorkItemAssociationMetadataRow,
  ): SessionWorkItemAssociation {
    this.assertSessionWorkItemAssociationMetadata(metadata);
    const row = this.db
      .prepare(
        `SELECT rowid AS row_id, association_id, session_id, conversation_id,
                event_id, turn_id, tool_call_id, observed_at,
                typeof(association_json) AS association_json_type,
                LENGTH(CAST(association_json AS BLOB)) AS association_json_bytes,
                CASE
                  WHEN typeof(association_json) = 'text'
                   AND LENGTH(CAST(association_json AS BLOB)) BETWEEN 1 AND ?
                  THEN association_json
                  ELSE NULL
                END AS association_json
           FROM orchestration_session_work_item_associations
          WHERE rowid = ?`,
      )
      .get(MAX_SESSION_WORK_ITEM_ASSOCIATION_ROW_BYTES, metadata.row_id) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new SessionWorkItemObservationCorruptionError();
    this.assertSessionWorkItemAssociationMetadata(row);
    if (
      typeof row.association_json !== 'string' ||
      row.row_id !== metadata.row_id ||
      row.association_id !== metadata.association_id ||
      row.session_id !== metadata.session_id ||
      row.conversation_id !== metadata.conversation_id ||
      row.event_id !== metadata.event_id ||
      row.turn_id !== metadata.turn_id ||
      row.tool_call_id !== metadata.tool_call_id ||
      row.observed_at !== metadata.observed_at ||
      row.association_json_type !== metadata.association_json_type ||
      row.association_json_bytes !== metadata.association_json_bytes
    )
      throw new SessionWorkItemObservationCorruptionError();
    const parsed = parseSessionWorkItemAssociation(
      JSON.parse(row.association_json) as unknown,
    );
    if (
      !parsed ||
      parsed.associationId !== row.association_id ||
      parsed.sessionId !== row.session_id ||
      parsed.conversationId !== row.conversation_id ||
      parsed.eventId !== row.event_id ||
      parsed.turnId !== row.turn_id ||
      parsed.toolCallId !== row.tool_call_id ||
      parsed.observedAt !== row.observed_at
    )
      throw new SessionWorkItemObservationCorruptionError();
    return parsed;
  }

  private assertSessionWorkItemAssociationMetadata(
    row: Record<string, unknown>,
  ): asserts row is Record<string, string | number> {
    if (
      !Number.isSafeInteger(row.row_id) ||
      (row.row_id as number) < 1 ||
      row.association_json_type !== 'text' ||
      !Number.isSafeInteger(row.association_json_bytes) ||
      (row.association_json_bytes as number) < 1 ||
      (row.association_json_bytes as number) >
        MAX_SESSION_WORK_ITEM_ASSOCIATION_ROW_BYTES
    )
      throw new SessionWorkItemObservationCorruptionError();
    for (const key of [
      'association_id',
      'session_id',
      'conversation_id',
      'event_id',
      'turn_id',
      'tool_call_id',
      'observed_at',
    ])
      if (typeof row[key] !== 'string')
        throw new SessionWorkItemObservationCorruptionError();
  }

  /** Called inside appendEvent's savepoint after the terminal row exists. */
  private recordDeclaredOutputs(
    event: CanonicalRuntimeEvent,
    admissions: readonly NativeOutputTerminalAdmission[],
  ): void {
    if (admissions.length === 0) return;
    const use = this.db.prepare(
      'INSERT INTO orchestration_declared_output_handle_uses (handle, event_id) VALUES (?, ?)',
    );
    const output = this.db.prepare(
      `INSERT INTO orchestration_declared_outputs
       (event_id, declaration_id, thread_id, turn_id, tool_call_id, declared_at, label, descriptor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const admission of admissions) {
      const declaration = admission.declaration;
      if (
        declaration.sessionId !== event.threadId ||
        declaration.eventId !== event.eventId ||
        declaration.turnId !== event.turnId ||
        declaration.version !== 'declared-output/v1' ||
        JSON.stringify(declaration.descriptor).length > 16 * 1024
      ) {
        throw new Error('Invalid declared output admission.');
      }
      use.run(admission.handle, event.eventId);
      output.run(
        event.eventId,
        declaration.declarationId,
        declaration.sessionId,
        declaration.turnId,
        declaration.toolCallId,
        declaration.declaredAt,
        declaration.label ?? null,
        JSON.stringify(declaration.descriptor),
      );
      // Only content this Station has read itself: a digest alone, from a
      // replayed or relayed event, would open somebody else's file.
      if (admission.kept && declaration.descriptor.kind === 'workspace-file')
        this.recordAttachmentRefs(event.threadId, [
          `sha256-${declaration.descriptor.digest}`,
        ]);
    }
  }

  /** Additive migration: a NULL legacy value is an explicit coverage gap. */
  private ensureObservedAtColumn(): void {
    try {
      this.db.exec(
        'ALTER TABLE orchestration_events ADD COLUMN observed_at TEXT',
      );
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.includes('duplicate column name')
      ) {
        throw error;
      }
    }
  }

  /** Additive index for the bounded owner/window receipt reader on old DBs. */
  private ensureUsageReceiptIndex(): void {
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS idx_events_usage_observed
       ON orchestration_events(method, observed_at, id, thread_id)`,
    );
  }

  /**
   * The bytes behind a persisted attachment reference, or `undefined` when
   * they are no longer stored (archive#3385).
   *
   * Exposed as a read rather than as the blob store itself: the caller is an
   * HTTP route, and what it needs is one attachment's bytes, not the authority
   * to write or reclaim them.
   */
  readAttachmentBlob(ref: string): Buffer | undefined {
    return this.attachmentBlobs.readBytes(ref);
  }

  /**
   * Store a queued follow-up's file and return
   * its content address, or `undefined` when it could not be written. Only
   * bytes the sender supplied reach here, so the reference proves possession;
   * placement reads them back through {@link readAttachmentBlob}.
   */
  storeQueuedAttachmentBlob(bytes: Buffer): string | undefined {
    const ref = this.attachmentBlobs.writeBytes(bytes);
    return ref === attachmentBlobRefFor(bytes) ? ref : undefined;
  }

  /**
   * Stores the content of a file that an agent delivers. It belongs to no chat
   * until the turn's end ties it to one ({@link recordDeclaredOutputs}). False
   * on a full disk or at a set limit; nothing is removed to make room.
   */
  storeDeliveredFile(bytes: Buffer): boolean {
    return (
      !this.attachmentBlobs.refusal(bytes.length) &&
      this.storeQueuedAttachmentBlob(bytes) !== undefined
    );
  }

  /** Whether a chat's files stay as long as the chat, with no limit in days. */
  keepsFilesWithTheirChat(): boolean {
    return !this.attachmentBlobs.removesByAge;
  }

  /** A delivered file's content as this chat keeps it, or undefined. */
  readDeliveredFile(threadId: string, digest: string): Buffer | undefined {
    const ref = `sha256-${digest}`;
    return isAttachmentBlobRef(ref) &&
      this.isAttachmentBoundToThread(ref, threadId)
      ? this.attachmentBlobs.readBytes(ref)
      : undefined;
  }

  /**
   * Keeps a delivered file that has no copy yet: one from before Station kept
   * them, or from a moment without room. The content must be the recorded one.
   */
  keepDeliveredFile(threadId: string, digest: string, bytes: Buffer): boolean {
    const ref = attachmentBlobRefFor(bytes);
    if (ref !== `sha256-${digest}` || !this.storeDeliveredFile(bytes))
      return false;
    this.recordAttachmentRefs(threadId, [ref]);
    return true;
  }

  /**
   * Pure fold over immutable `conversation.forked` rows.  Do not route this
   * through any projection ensure/rehydrate path: detail reads must never
   * mutate the event store.
   */
  conversationForkContextReference(
    conversationId: string,
  ): ConversationForkContextReference | undefined {
    const row = this.cachedStatement(`SELECT ${FORK_CONTEXT_REFERENCE_COLUMNS}
      FROM orchestration_conversation_fork_context WHERE target_conversation_id = ?`).get(
      conversationId,
    ) as ForkContextReferenceRow | undefined;
    return row ? forkContextReference(row) : undefined;
  }

  conversationForkContextForRequest(
    sourceConversationId: string,
    idempotencyKey: string,
    ownerUserId: string,
    tenantId?: string,
  ): ConversationForkContextReference | undefined {
    const row = this.db
      .prepare(`SELECT ${FORK_CONTEXT_REFERENCE_COLUMNS}
      FROM orchestration_conversation_fork_context
      WHERE source_conversation_id = ? AND idempotency_key = ? AND owner_user_id = ? AND tenant_key = ?`)
      .get(sourceConversationId, idempotencyKey, ownerUserId, tenantId ?? '') as
      | ForkContextReferenceRow
      | undefined;
    return row ? forkContextReference(row) : undefined;
  }

  conversationForkContextSnapshot(
    conversationId: string,
  ): ConversationForkContextSnapshot | undefined {
    const row = this.db
      .prepare(`SELECT ${FORK_CONTEXT_REFERENCE_COLUMNS}, snapshot_json
      FROM orchestration_conversation_fork_context WHERE target_conversation_id = ? AND state != 'deleted'`)
      .get(conversationId) as
      | (ForkContextReferenceRow & { snapshot_json: string | null })
      | undefined;
    if (!row) return undefined;
    if (row.snapshot_json === null)
      throw new ConversationForkContextError(
        'Saved fork context is unavailable.',
      );
    const snapshot = readConversationForkContext(row.snapshot_json);
    if (
      snapshot.digest !== row.context_digest ||
      snapshot.targetConversationId !== row.target_conversation_id ||
      snapshot.forkEventId !== row.fork_event_id ||
      snapshot.sourceConversationId !== row.source_conversation_id ||
      snapshot.sourceAgent !== row.source_agent ||
      snapshot.targetAgent !== row.target_agent ||
      snapshot.ownerUserId !== row.owner_user_id ||
      (snapshot.tenantId ?? '') !== row.tenant_key ||
      (snapshot.projectSlug ?? null) !== row.project_slug ||
      (snapshot.requestedProjectSlug ?? null) !== row.requested_project_slug ||
      (snapshot.requestedBranchPointTurnId ?? null) !==
        row.requested_branch_point_turn_id ||
      (snapshot.idempotencyKey ?? null) !== row.idempotency_key ||
      snapshot.createdAt !== row.created_at
    )
      throw new ConversationForkContextError(
        'Saved fork context is unavailable.',
      );
    return snapshot;
  }

  /** Indexed disposition only: no native record or canonical payload crosses SQL. */
  nativeForkStoredReadDisposition(
    targetId: string,
    forkEventId: string | undefined,
    contextDigest: string,
  ): 'native-intent' | 'replay' | 'absent' | 'unavailable' {
    if (
      !targetId ||
      targetId.length > 512 ||
      (forkEventId !== undefined &&
        (!forkEventId || forkEventId.length > 512)) ||
      !/^[a-f0-9]{64}$/.test(contextDigest)
    )
      return 'unavailable';
    const native = this.db
      .prepare(
        'SELECT 1 AS present FROM orchestration_conversation_native_fork_effect WHERE target_conversation_id = ?',
      )
      .get(targetId);
    if (native) return 'native-intent';
    if (forkEventId === undefined) return 'absent';
    const row = this.db
      .prepare(`SELECT CASE
      WHEN typeof(payload) != 'text' OR length(CAST(payload AS BLOB)) > 2097152 THEN 'unavailable'
      WHEN json_valid(payload) != 1 THEN 'unavailable'
      WHEN json_extract(payload, '$.method') IS NOT 'conversation.forked'
        OR json_extract(payload, '$.provider') IS NOT 'station'
        OR json_extract(payload, '$.targetConversationId') IS NOT ?1
        OR json_extract(payload, '$.contextDigest') IS NOT ?2 THEN 'unavailable'
      WHEN json_extract(payload, '$.continuation') = 'native' THEN 'native-intent'
      WHEN json_extract(payload, '$.continuation') = 'replay-seed' THEN 'replay'
      ELSE 'unavailable' END AS mode
      FROM (SELECT payload FROM orchestration_events WHERE id = ?3
        UNION ALL
        -- The chat it was split from is deleted: its origin was kept.
        SELECT payload FROM conversation_fork_origins WHERE event_id = ?3)
      LIMIT 1`)
      .get(targetId, contextDigest, forkEventId) as
      | { mode: 'native-intent' | 'replay' | 'unavailable' }
      | undefined;
    if (row) return row.mode;
    // A side chat has no fork event on any stream: its ready saved context is
    // the replay record.
    const sideChat = this.db
      .prepare(
        `SELECT 1 AS present FROM orchestration_conversation_fork_context
         WHERE target_conversation_id = ? AND state = 'ready' AND context_digest = ?
           AND relation = 'side-chat'`,
      )
      .get(targetId, contextDigest);
    return sideChat ? 'replay' : 'absent';
  }

  readNativeForkEffect(targetId: string): NativeForkEffectRecord | undefined {
    const row = this.db
      .prepare(
        'SELECT record_json FROM orchestration_conversation_native_fork_effect WHERE target_conversation_id = ?',
      )
      .get(targetId) as { record_json: string } | undefined;
    if (!row) return undefined;
    const record = readNativeForkEffect(row.record_json);
    if (record.targetId !== targetId)
      throw new ConversationForkContextError(
        'Native fork identity is unavailable.',
      );
    return record;
  }

  /** Read-only creation evidence plus current facts; this never grants activation. */
  observeCommittedNativeFork(
    targetId: string,
    contextDigest: string,
  ): NativeForkCreationObservation {
    if (
      !targetId ||
      targetId.length > 512 ||
      !/^[a-f0-9]{64}$/.test(contextDigest)
    )
      return { kind: 'unavailable', reason: 'invalid' };
    // Observation-only transfer budgets; ordinary readers and retained caps are unchanged.
    const maxFieldBytes = 2 * 1024 * 1024;
    const maxRowBytes = 2 * 1024 * 1024;
    const maxTransferBytes = 4 * 1024 * 1024;
    const maxTransferRows = 1024;
    const unbounded = new Error(
      'Native observation SQL transfer budget exceeded.',
    );
    let transferredBytes = 0;
    let transferredRows = 0;
    const account = (rowBytes: number, count: number, largestField: number) => {
      if (
        ![rowBytes, count, largestField].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        )
      )
        throw new Error('Invalid native observation SQL size.');
      if (
        largestField > maxFieldBytes ||
        rowBytes > maxRowBytes ||
        transferredBytes + rowBytes > maxTransferBytes ||
        transferredRows + count > maxTransferRows
      )
        throw unbounded;
      transferredBytes += rowBytes;
      transferredRows += count;
    };
    const admitOne = (
      table: string,
      key: string,
      value: string,
      text: readonly string[],
      nullable: readonly string[] = [],
      integers: readonly string[] = [],
    ) => {
      const columns = [...text, ...integers];
      const row = this.db
        .prepare(
          `SELECT ${columns.map((column, index) => `typeof(${column}) AS t${index}, length(CAST(${column} AS BLOB)) AS b${index}`).join(', ')} FROM ${table} WHERE ${key} = ?`,
        )
        .get(value) as Record<string, unknown> | undefined;
      if (!row) return false;
      let bytes = 0;
      let largest = 0;
      for (const [index, column] of columns.entries()) {
        const type = row[`t${index}`];
        if (type === 'null' && nullable.includes(column)) continue;
        if (type !== (integers.includes(column) ? 'integer' : 'text'))
          throw new Error('Invalid native observation SQL type.');
        const size = row[`b${index}`];
        if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0)
          throw new Error('Invalid native observation SQL bytes.');
        bytes += size;
        largest = Math.max(largest, size);
      }
      account(bytes, 1, largest);
      return true;
    };
    const referenceColumns = FORK_CONTEXT_REFERENCE_COLUMNS.split(',').map(
      (column) => column.trim(),
    );
    const nullableReference = [
      'project_slug',
      'requested_project_slug',
      'requested_branch_point_turn_id',
      'idempotency_key',
    ];
    let reading = false;
    try {
      if (this.db.isTransaction)
        return { kind: 'unavailable', reason: 'corrupt-or-incompatible' };
      this.db.exec('BEGIN');
      reading = true;
      const observation = ((): NativeForkCreationObservation => {
        if (
          !admitOne(
            'orchestration_conversation_native_fork_effect',
            'target_conversation_id',
            targetId,
            ['record_json'],
          )
        )
          return { kind: 'unavailable', reason: 'invalid' };
        const record = this.readNativeForkEffect(targetId);
        if (!record || record.contextDigest !== contextDigest)
          return { kind: 'unavailable', reason: 'invalid' };
        if (record.state !== 'committed') return { kind: 'pending' };
        if (
          !admitOne(
            'orchestration_conversation_fork_context',
            'target_conversation_id',
            targetId,
            [...referenceColumns, 'snapshot_json'],
            nullableReference,
          )
        )
          return { kind: 'unavailable', reason: 'invalid' };
        if (
          !admitOne(
            'orchestration_conversation_fork_context',
            'target_conversation_id',
            targetId,
            referenceColumns,
            nullableReference,
          )
        )
          return { kind: 'unavailable', reason: 'invalid' };
        const snapshot = this.conversationForkContextSnapshot(targetId);
        if (
          !snapshot ||
          snapshot.digest !== contextDigest ||
          this.conversationForkContextReference(targetId)?.state !== 'ready' ||
          !record.commitJson ||
          record.commitDigest !== nativeForkHash(record.commitJson)
        )
          throw new Error('Native creation receipt is not committed.');
        const creation = decodeCommittedNativeForkCreation(record.commitJson);
        const { initialChild, started, configured, fork } = creation;
        const matchesMetadata = (metadata: Record<string, unknown>) =>
          metadata.userId === snapshot.ownerUserId &&
          metadata.agentSlug === snapshot.targetAgent &&
          metadata.agentSlug === record.source.agentId &&
          metadata.environmentId === record.source.environmentId &&
          metadata.projectSlug === snapshot.projectSlug &&
          metadata.connectionId === record.source.connectionId &&
          metadata.nativeResumeBindingKey ===
            record.source.nativeResumeBindingKey &&
          (metadata.agentId === undefined ||
            metadata.agentId === snapshot.targetAgent) &&
          (metadata.targetId === undefined ||
            metadata.targetId === snapshot.targetAgent) &&
          (metadata.tenantId === undefined ||
            metadata.tenantId === snapshot.tenantId) &&
          (metadata.tenantExecutionContext === undefined ||
            (snapshot.tenantId !== undefined &&
              parseTenantExecutionContext(metadata.tenantExecutionContext)
                ?.tenantId === snapshot.tenantId)) &&
          (metadata.nativeResumeIdentity === undefined ||
            metadata.nativeResumeIdentity === 'matched') &&
          (metadata[NATIVE_TURN_IDENTITY_METADATA_KEY] === undefined ||
            metadata[NATIVE_TURN_IDENTITY_METADATA_KEY] ===
              record.childIdentity);
        if (
          initialChild.threadId !== targetId ||
          initialChild.provider !== record.source.provider ||
          initialChild.cwd !== record.source.cwd ||
          nativeForkJson(initialChild.resumeCursor) !== record.cursorJson ||
          (initialChild.controlMode ?? 'station-owned') !== 'station-owned' ||
          (snapshot.tenantId === undefined
            ? initialChild.tenantExecutionContext !== undefined
            : parseTenantExecutionContext(initialChild.tenantExecutionContext)
                ?.tenantId !== snapshot.tenantId) ||
          started.threadId !== targetId ||
          started.sessionId !== targetId ||
          started.provider !== initialChild.provider ||
          !matchesMetadata(started.metadata) ||
          configured.threadId !== targetId ||
          configured.sessionId !== targetId ||
          configured.provider !== initialChild.provider ||
          configured.cwd !== record.source.cwd ||
          !matchesMetadata(configured.metadata) ||
          fork.threadId !== snapshot.sourceConversationId ||
          fork.eventId !== snapshot.forkEventId ||
          fork.sourceConversationId !== snapshot.sourceConversationId ||
          fork.targetConversationId !== targetId ||
          fork.targetAgent !== snapshot.targetAgent ||
          fork.sourceSessionId !== snapshot.sourceSessionId ||
          fork.branchPointTurnId !== snapshot.branchPointTurnId ||
          fork.contextDigest !== contextDigest
        )
          throw new Error('Native creation coordinates conflict.');
        const sequences: number[] = [];
        for (const [index, expected] of [started, configured, fork].entries()) {
          if (
            !admitOne(
              'orchestration_events',
              'id',
              expected.eventId,
              ['thread_id', 'payload'],
              [],
              ['global_sequence'],
            )
          )
            throw new Error('Missing native canonical fact.');
          const row = this.db
            .prepare(
              'SELECT thread_id, payload, global_sequence FROM orchestration_events WHERE id = ? AND length(CAST(payload AS BLOB)) <= 2097152',
            )
            .get(expected.eventId) as
            | { thread_id: string; payload: string; global_sequence: number }
            | undefined;
          if (
            !row ||
            row.thread_id !== expected.threadId ||
            row.payload !== creation.eventJson[index] ||
            !Number.isSafeInteger(row.global_sequence)
          )
            throw new Error('Native creation canonical event conflicts.');
          sequences.push(row.global_sequence);
        }
        if (!(sequences[0]! < sequences[1]! && sequences[1]! < sequences[2]!))
          throw new Error('Native creation order conflicts.');
        if (
          !admitOne(
            'provider_session_state',
            'thread_id',
            targetId,
            [
              'thread_id',
              'provider',
              'status',
              'model',
              'cwd',
              'resume_cursor',
              'control_mode',
              'attached_source',
              'continuation_source_thread_id',
              'adoption_idempotency_key',
              'tenant_execution_context',
              'created_at',
              'updated_at',
            ],
            [
              'model',
              'cwd',
              'resume_cursor',
              'control_mode',
              'attached_source',
              'continuation_source_thread_id',
              'adoption_idempotency_key',
              'tenant_execution_context',
              'persist_session',
              'ephemeral',
            ],
            ['persist_session', 'ephemeral'],
          )
        )
          throw new Error('Missing current native Session.');
        const currentSession = this.readSessionByThread(targetId);
        if (
          !currentSession ||
          currentSession.threadId !== targetId ||
          currentSession.provider !== initialChild.provider ||
          (currentSession.controlMode ?? 'station-owned') !== 'station-owned' ||
          (snapshot.tenantId === undefined
            ? currentSession.tenantExecutionContext !== undefined
            : parseTenantExecutionContext(currentSession.tenantExecutionContext)
                ?.tenantId !== snapshot.tenantId)
        )
          throw new Error('Current native child binding is incompatible.');
        const conversationIds = [
          ...new Set([fork.sourceConversationId, targetId]),
        ];
        const lineageSize = this.db
          .prepare(
            `WITH selected AS (SELECT session_id FROM orchestration_conversation_sessions WHERE conversation_id IN (?, ?) ORDER BY conversation_id, ordinal LIMIT 257) SELECT count(*) AS n, coalesce(sum(length(CAST(session_id AS BLOB))),0) AS bytes, coalesce(max(length(CAST(session_id AS BLOB))),0) AS largest, coalesce(sum(CASE WHEN typeof(session_id)='text' THEN 0 ELSE 1 END),0) AS invalid FROM selected`,
          )
          .get(fork.sourceConversationId, targetId) as {
          n: number;
          bytes: number;
          largest: number;
          invalid: number;
        };
        if (lineageSize.invalid !== 0)
          throw new Error('Invalid native lineage SQL type.');
        if (lineageSize.n > 256 || lineageSize.largest > 512) throw unbounded;
        account(lineageSize.bytes, lineageSize.n, lineageSize.largest);
        const rows = this.db
          .prepare(
            'SELECT session_id FROM orchestration_conversation_sessions WHERE conversation_id IN (?, ?) ORDER BY conversation_id, ordinal LIMIT 257',
          )
          .all(fork.sourceConversationId, targetId) as { session_id: string }[];
        if (rows.length > 256)
          return { kind: 'unavailable', reason: 'unbounded' };
        const lineages = rows.map((row) => {
          if (
            !admitOne(
              'orchestration_conversation_sessions',
              'session_id',
              row.session_id,
              [
                'conversation_id',
                'session_id',
                'predecessor_session_id',
                'created_at',
              ],
              ['predecessor_session_id'],
              ['ordinal'],
            )
          )
            throw new Error('Missing native lineage.');
          return this.conversationForSession(row.session_id);
        });
        for (const conversationId of conversationIds) {
          const members = lineages.filter(
            (row) => row?.conversationId === conversationId,
          );
          if (
            !members.length ||
            members.some(
              (row, index) =>
                !row ||
                row.ordinal !== index ||
                (index === 0
                  ? row.predecessorSessionId !== undefined
                  : row.predecessorSessionId !== members[index - 1]?.sessionId),
            )
          )
            throw new Error('Current native lineage conflicts.');
        }
        if (
          lineages.some((row) => !row) ||
          lineages.find((row) => row?.sessionId === targetId)
            ?.conversationId !== targetId ||
          lineages.find(
            (row) => row?.sessionId === record.source.sourceSessionId,
          )?.conversationId !== fork.sourceConversationId
        )
          throw new Error('Native lineage is unavailable.');
        const threadIds = [
          ...new Set([
            fork.threadId,
            started.threadId,
            configured.threadId,
            ...rows.map((row) => row.session_id),
          ]),
        ];
        if (
          threadIds.length > 256 ||
          threadIds.some((id) => !id || id.length > 512)
        )
          return { kind: 'unavailable', reason: 'unbounded' };
        return {
          kind: 'verified-creation',
          creation,
          currentSession,
          canonicalProjection: 'not-supplied',
          affected: { threadIds, conversationIds },
          activation: 'unwired',
        };
      })();
      this.db.exec('COMMIT');
      reading = false;
      return observation;
    } catch (error) {
      if (reading && this.db.isTransaction) this.db.exec('ROLLBACK');
      return {
        kind: 'unavailable',
        reason: error === unbounded ? 'unbounded' : 'corrupt-or-incompatible',
      };
    }
  }

  reserveNativeForkEffect(input: {
    targetId: string;
    contextDigest: string;
    source: NativeForkSourceSeal;
  }):
    | { kind: 'owner'; effect: NativeForkEffectClaim }
    | { kind: 'existing'; observation: NativeForkEffectRecord } {
    let poisoned = false;
    let used = false;
    const transaction = <T>(work: () => T): T => {
      if (this.db.isTransaction) {
        poisoned = true;
        throw new ConversationForkContextError(
          'Native fork admission requires its own outer transaction.',
        );
      }
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.reserveEventAppendWriter();
        const result = work();
        this.db.exec('COMMIT');
        if (this.db.isTransaction)
          throw new Error('Native fork commit was not confirmed.');
        return result;
      } catch (error) {
        poisoned = true;
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        throw error;
      }
    };
    const save = (record: NativeForkEffectRecord) => {
      const json = nativeForkJson(record);
      readNativeForkEffect(json);
      this.db
        .prepare(
          'INSERT INTO orchestration_conversation_native_fork_effect(target_conversation_id, record_json) VALUES (?, ?) ON CONFLICT(target_conversation_id) DO UPDATE SET record_json=excluded.record_json',
        )
        .run(record.targetId, json);
    };
    const reserved = transaction(() => {
      const snapshot = this.conversationForkContextSnapshot(input.targetId);
      const reference = this.conversationForkContextReference(input.targetId);
      if (
        !snapshot ||
        !reference ||
        reference.state !== 'prepared' ||
        snapshot.digest !== input.contextDigest ||
        this.hasEventId(snapshot.forkEventId)
      )
        throw new ConversationForkContextError(
          'Native fork requires an unpublished prepared fork.',
        );
      const existing = this.readNativeForkEffect(input.targetId);
      if (existing) {
        if (
          existing.contextDigest !== input.contextDigest ||
          nativeForkJson(existing.source) !== nativeForkJson(input.source)
        )
          throw new ConversationForkContextError(
            'Native fork intent conflicts.',
          );
        return { kind: 'existing' as const, observation: existing };
      }
      const record = readNativeForkEffect(
        nativeForkJson({
          version: 1,
          targetId: input.targetId,
          contextDigest: input.contextDigest,
          intentId: randomUUID(),
          source: input.source,
          state: 'prepared',
        }),
      );
      const source = this.readSessionByThread(record.source.sourceSessionId);
      const events = this.listEvents(record.source.sourceSessionId);
      const configuredSource = [...events]
        .reverse()
        .find((event) => event.payload.method === 'session.configured');
      const selected = events.find(
        (event) => event.id === record.source.selectedEventId,
      );
      if (
        snapshot.sourceConversationId !== record.source.sourceConversationId ||
        snapshot.sourceSessionId !== record.source.sourceSessionId ||
        snapshot.branchPointTurnId !== record.source.selectedTurnId ||
        snapshot.sourceAgent !== record.source.agentId ||
        snapshot.targetAgent !== record.source.agentId ||
        configuredSource?.payload.method !== 'session.configured' ||
        configuredSource.payload.metadata?.nativeResumeBindingKey !==
          record.source.nativeResumeBindingKey ||
        configuredSource.payload.metadata?.environmentId !==
          record.source.environmentId ||
        configuredSource.payload.metadata?.agentSlug !==
          record.source.agentId ||
        configuredSource.payload.metadata?.projectSlug !==
          snapshot.projectSlug ||
        configuredSource.payload.cwd !== record.source.cwd ||
        (source?.controlMode ?? 'station-owned') !== 'station-owned' ||
        (source?.tenantExecutionContext !== undefined &&
          !parseTenantExecutionContext(source.tenantExecutionContext)) ||
        parseTenantExecutionContext(source?.tenantExecutionContext)
          ?.tenantId !== snapshot.tenantId ||
        source?.provider !== record.source.provider ||
        source.cwd !== record.source.cwd ||
        selected?.payload.method !== 'turn.completed' ||
        selected.payload.turnId !== record.source.selectedTurnId ||
        selected.payload.finishReason !== 'stop' ||
        events.at(-1)?.id !== record.source.headEventId ||
        this.nativeSessionBindingIdentity(record.source.sourceSessionId) !==
          record.source.nativeIdentityKey
      )
        throw new ConversationForkContextError(
          'Native fork source seal does not match canonical history.',
        );
      const owned = this.sessionTurnBoundaries.claimSessionStart(
        input.targetId,
        new Date().toISOString(),
      );
      if (owned.kind !== 'owner')
        throw new ConversationForkContextError(
          'Native fork start authority is unavailable.',
        );
      save(record);
      return { kind: 'owner' as const, record, raw: owned.claim };
    });
    if (reserved.kind === 'existing') return reserved;
    const { raw } = reserved;
    const load = () => {
      const record = this.readNativeForkEffect(input.targetId);
      if (
        !record ||
        record.intentId !== reserved.record.intentId ||
        record.contextDigest !== input.contextDigest ||
        nativeForkJson(record.source) !== nativeForkJson(reserved.record.source)
      )
        throw new ConversationForkContextError('Native fork handle is stale.');
      return record;
    };
    const assertUsable = () => {
      if (poisoned || !used)
        throw new ConversationForkContextError(
          'Native fork handle cannot admit effects.',
        );
    };
    const sessionStart: NativeForkEffectClaim['sessionStart'] = Object.freeze({
      threadId: input.targetId,
      beginInvocation: (now: string) => {
        if (poisoned || used) return { kind: 'unavailable' as const };
        try {
          transaction(() => {
            const record = load();
            const reference = this.conversationForkContextReference(
              input.targetId,
            );
            const snapshot = this.conversationForkContextSnapshot(
              input.targetId,
            );
            if (
              record.state !== 'prepared' ||
              reference?.state !== 'prepared' ||
              !snapshot ||
              this.hasEventId(snapshot.forkEventId)
            )
              throw new ConversationForkContextError(
                'Native fork cannot invoke after publication.',
              );
            if (raw.beginInvocation(now).kind !== 'applied')
              throw new ConversationForkContextError(
                'Native fork boundary transition was refused.',
              );
            save({ ...record, state: 'invoking' });
          });
          used = true;
          return { kind: 'applied' as const };
        } catch {
          poisoned = true;
          return { kind: 'unavailable' as const };
        }
      },
      started: () => {
        if (poisoned || !used || load().state !== 'committed')
          return { kind: 'unavailable' as const };
        const result = raw.started();
        if (result.kind !== 'applied') poisoned = true;
        return result;
      },
      notInvoked: () => {
        poisoned = true;
        return raw.notInvoked();
      },
      refused: () => {
        poisoned = true;
        return raw.refused?.() ?? { kind: 'unavailable' as const };
      },
      indeterminate: (at: string) => {
        poisoned = true;
        return raw.indeterminate(at);
      },
    });
    const retainedState = (state: 'indeterminate' | 'cleanup-pending') => {
      transaction(() => {
        const record = load();
        if (record.state === 'committed')
          throw new ConversationForkContextError(
            'Committed native fork cannot become pending.',
          );
        save({ ...record, state });
      });
      poisoned = true;
    };
    return {
      kind: 'owner',
      effect: Object.freeze({
        sessionStart,
        observeChild: (cursor: unknown, identity: string) => {
          assertUsable();
          transaction(() => {
            const record = load();
            const cursorJson = nativeForkJson(cursor);
            if (
              !/^[a-f0-9]{64}$/.test(identity) ||
              identity === record.source.nativeIdentityKey ||
              !['invoking', 'child-observed'].includes(record.state) ||
              (record.cursorJson !== undefined &&
                (record.cursorJson !== cursorJson ||
                  record.childIdentity !== identity))
            )
              throw new ConversationForkContextError(
                'Native fork child receipt conflicts.',
              );
            save({
              ...record,
              state: 'child-observed',
              cursorJson,
              cursorDigest: nativeForkHash(cursorJson),
              childIdentity: identity,
            });
          });
        },
        commit: (commit: NativeForkCommitInput) => {
          assertUsable();
          let capture: NativeForkNoticeCapture | undefined;
          try {
            const outcome = transaction(() => {
              const record = load();
              const snapshot = this.conversationForkContextSnapshot(
                input.targetId,
              );
              const reference = this.conversationForkContextReference(
                input.targetId,
              );
              const { child, startedEvent, configuredEvent, forkEvent } =
                commit;
              const commitJson = nativeForkJson(commit);
              const childTenant = parseTenantExecutionContext(
                child.tenantExecutionContext,
              );
              const configuredTenant = parseTenantExecutionContext(
                configuredEvent.metadata?.tenantExecutionContext,
              );
              const metadata = configuredEvent.metadata;
              const started = startedEvent.metadata;
              const startedTenant = parseTenantExecutionContext(
                started?.tenantExecutionContext,
              );
              const startedMatch =
                !!snapshot &&
                startedEvent.method === 'session.started' &&
                startedEvent.threadId === input.targetId &&
                startedEvent.sessionId === input.targetId &&
                startedEvent.provider === child.provider &&
                started?.userId === snapshot.ownerUserId &&
                started.environmentId === record.source.environmentId &&
                started.agentSlug === snapshot.targetAgent &&
                (started.agentId === undefined ||
                  started.agentId === snapshot.targetAgent) &&
                (started.targetId === undefined ||
                  started.targetId === snapshot.targetAgent) &&
                started.projectSlug === snapshot.projectSlug &&
                started.connectionId === record.source.connectionId &&
                (started.tenantId === undefined ||
                  started.tenantId === snapshot.tenantId) &&
                (started.tenantExecutionContext === undefined ||
                  (snapshot.tenantId !== undefined &&
                    startedTenant?.tenantId === snapshot.tenantId)) &&
                started.nativeResumeBindingKey ===
                  record.source.nativeResumeBindingKey &&
                (started.nativeResumeIdentity === undefined ||
                  started.nativeResumeIdentity === 'matched') &&
                (started[NATIVE_TURN_IDENTITY_METADATA_KEY] === undefined ||
                  started[NATIVE_TURN_IDENTITY_METADATA_KEY] ===
                    record.childIdentity);
              const coordinatesMatch =
                !!snapshot &&
                (child.controlMode ?? 'station-owned') === 'station-owned' &&
                (snapshot.tenantId === undefined
                  ? child.tenantExecutionContext === undefined
                  : childTenant?.tenantId === snapshot.tenantId) &&
                configuredEvent.method === 'session.configured' &&
                configuredEvent.sessionId === input.targetId &&
                configuredEvent.cwd === record.source.cwd &&
                metadata?.environmentId === record.source.environmentId &&
                metadata.agentSlug === snapshot.targetAgent &&
                metadata.agentSlug === record.source.agentId &&
                (metadata.agentId === undefined ||
                  metadata.agentId === snapshot.targetAgent) &&
                (metadata.targetId === undefined ||
                  metadata.targetId === snapshot.targetAgent) &&
                metadata.projectSlug === snapshot.projectSlug &&
                metadata.connectionId === record.source.connectionId &&
                (metadata.tenantId === undefined ||
                  metadata.tenantId === snapshot.tenantId) &&
                (metadata.tenantExecutionContext === undefined ||
                  (snapshot.tenantId !== undefined &&
                    configuredTenant?.tenantId === snapshot.tenantId)) &&
                metadata.nativeResumeBindingKey ===
                  record.source.nativeResumeBindingKey &&
                (metadata.nativeResumeIdentity === undefined ||
                  metadata.nativeResumeIdentity === 'matched') &&
                (metadata[NATIVE_TURN_IDENTITY_METADATA_KEY] === undefined ||
                  metadata[NATIVE_TURN_IDENTITY_METADATA_KEY] ===
                    record.childIdentity) &&
                forkEvent.provider === 'station' &&
                forkEvent.threadId === snapshot.sourceConversationId;

              if (
                !startedMatch ||
                new Set([
                  startedEvent.eventId,
                  configuredEvent.eventId,
                  forkEvent.eventId,
                ]).size !== 3 ||
                !coordinatesMatch ||
                !snapshot ||
                !reference ||
                reference.state === 'deleted' ||
                child.threadId !== input.targetId ||
                child.provider !== record.source.provider ||
                child.cwd !== record.source.cwd ||
                nativeForkJson(child.resumeCursor) !== record.cursorJson ||
                this.nativeSessionBindingIdentity(input.targetId) !==
                  record.childIdentity ||
                !this.nativeSessionOwnedBy(input.targetId) ||
                configuredEvent.method !== 'session.configured' ||
                configuredEvent.threadId !== input.targetId ||
                configuredEvent.provider !== child.provider ||
                configuredEvent.metadata?.userId !== snapshot.ownerUserId ||
                forkEvent.method !== 'conversation.forked' ||
                forkEvent.continuation !== 'native' ||
                forkEvent.eventId !== snapshot.forkEventId ||
                forkEvent.contextDigest !== snapshot.digest ||
                forkEvent.sourceConversationId !==
                  snapshot.sourceConversationId ||
                forkEvent.targetConversationId !== input.targetId ||
                forkEvent.targetAgent !== snapshot.targetAgent ||
                forkEvent.branchPointTurnId !== snapshot.branchPointTurnId ||
                forkEvent.sourceSessionId !== snapshot.sourceSessionId
              )
                throw new ConversationForkContextError(
                  'Native fork commit does not match its receipt.',
                );
              if (record.state === 'committed') {
                this.assertCommittedNativeFork(record, commit);
                return 'already-committed' as const;
              }
              if (
                record.state !== 'child-observed' ||
                reference.state !== 'prepared' ||
                this.hasEventId(forkEvent.eventId)
              )
                throw new ConversationForkContextError(
                  'Native fork cannot publish this state.',
                );
              if (this.nativeForkNoticeCapture)
                throw new ConversationForkContextError(
                  'Native fork notice capture is already owned.',
                );
              capture = {
                targetId: input.targetId,
                intentId: record.intentId,
                eventDigests: new Map(
                  [startedEvent, configuredEvent, forkEvent].map((event) => [
                    event.eventId,
                    nativeForkHash(nativeForkJson(event)),
                  ]),
                ),
                notices: [],
              };
              this.nativeForkNoticeCapture = capture;
              this.appendEvent(forkEvent, [], () => {
                this.upsertSession(child);
                this.appendEvent(startedEvent);
                this.appendEvent(configuredEvent);
                save({
                  ...record,
                  state: 'committed',
                  commitJson,
                  commitDigest: nativeForkHash(commitJson),
                });
                this.db
                  .prepare(
                    "UPDATE orchestration_conversation_fork_context SET state='ready' WHERE target_conversation_id=? AND state='prepared'",
                  )
                  .run(input.targetId);
              });
              return 'committed' as const;
            });
            if (capture) {
              const committed = load();
              if (
                this.db.isTransaction ||
                this.nativeForkNoticeCapture !== capture ||
                committed.intentId !== capture.intentId
              )
                throw new ConversationForkContextError(
                  'Native fork outer commit is unconfirmed.',
                );
              this.assertCommittedNativeFork(committed, commit);
              this.nativeForkNoticeCapture = undefined;
              for (const notice of capture.notices) {
                this.notifyCommitObservers((observer) => {
                  if (notice.kind === 'lineage')
                    observer.lineageChanged?.({
                      conversationId: notice.conversationId,
                      sessionId: notice.sessionId,
                    });
                  else
                    observer.eventCommitted?.({
                      event: notice.event,
                      globalSequence: notice.globalSequence,
                      deferred: false,
                    });
                });
              }
            }
            return outcome;
          } catch (error) {
            poisoned = true;
            throw error;
          } finally {
            if (capture && this.nativeForkNoticeCapture === capture)
              this.nativeForkNoticeCapture = undefined;
          }
        },
        indeterminate: () => retainedState('indeterminate'),
        cleanupPending: () => retainedState('cleanup-pending'),
      }),
    };
  }

  private assertCommittedNativeFork(
    record: NativeForkEffectRecord,
    commit: NativeForkCommitInput,
  ): void {
    const snapshot = this.conversationForkContextSnapshot(record.targetId);
    const reference = this.conversationForkContextReference(record.targetId);
    const persisted = this.readSessionByThread(record.targetId);
    const json = nativeForkJson(commit);
    if (
      !snapshot ||
      reference?.state !== 'ready' ||
      record.state !== 'committed' ||
      record.commitJson !== json ||
      record.commitDigest !== nativeForkHash(json) ||
      persisted?.provider !== commit.child.provider ||
      persisted.cwd !== commit.child.cwd ||
      nativeForkJson(persisted.resumeCursor) !== record.cursorJson ||
      this.nativeSessionBindingIdentity(record.targetId) !==
        record.childIdentity ||
      !this.nativeSessionOwnedBy(record.targetId) ||
      this.conversationForSession(record.targetId)?.conversationId !==
        record.targetId
    )
      throw new ConversationForkContextError(
        'Committed native fork binding conflicts.',
      );
    for (const expected of [
      commit.startedEvent,
      commit.configuredEvent,
      commit.forkEvent,
    ]) {
      const stored = this.eventById(expected.threadId, expected.eventId);
      if (
        !stored ||
        nativeForkJson(stored.payload) !== nativeForkJson(expected)
      )
        throw new ConversationForkContextError(
          'Committed native fork event conflicts.',
        );
    }
  }

  reserveConversationForkContext(
    input: ConversationForkContextSnapshot,
  ): ConversationForkContextReference {
    const snapshot = readConversationForkContext(JSON.stringify(input));
    this.db.exec('SAVEPOINT reserve_fork_context');
    try {
      this.reserveEventAppendWriter();
      const existing = snapshot.idempotencyKey
        ? this.conversationForkContextForRequest(
            snapshot.sourceConversationId,
            snapshot.idempotencyKey,
            snapshot.ownerUserId,
            snapshot.tenantId,
          )
        : this.conversationForkContextReference(snapshot.targetConversationId);
      if (existing) {
        if (
          existing.state === 'deleted' ||
          existing.sourceAgent !== snapshot.sourceAgent ||
          existing.targetAgent !== snapshot.targetAgent ||
          existing.requestedProjectSlug !== snapshot.requestedProjectSlug ||
          existing.requestedBranchPointTurnId !==
            snapshot.requestedBranchPointTurnId
        )
          throw new ConversationForkContextError(
            'The fork key already names another request or a deleted fork.',
          );
        this.db.exec('RELEASE SAVEPOINT reserve_fork_context');
        return existing;
      }
      const effect = this.sessionTurnBoundaries.hasPossibleEffect(
        snapshot.targetConversationId,
      );
      if (
        this.readSessionByThread(snapshot.targetConversationId) ||
        effect.kind !== 'available' ||
        effect.active
      )
        throw new ConversationForkContextError(
          'The fork identity already has a possible provider start.',
        );
      // A conversation has at most this many side chats. Counted inside the
      // reservation, so two requests cannot both take the last place.
      if (snapshot.relation === 'side-chat') {
        const held = this.db
          .prepare(
            `SELECT COUNT(*) AS held FROM orchestration_conversation_fork_context
             WHERE source_conversation_id = ? AND state IN ('prepared', 'ready')
               AND relation = 'side-chat'`,
          )
          .get(snapshot.sourceConversationId) as { held: number };
        if (held.held >= SIDE_CHATS_PER_CONVERSATION_MAX)
          throw new ConversationForkContextError(
            'This chat already has the most side chats it can have.',
            CONVERSATION_FORK_REFUSAL_CODES.sideChatLimit,
          );
      }
      this.db
        .prepare(`INSERT INTO orchestration_conversation_fork_context (
        target_conversation_id, fork_event_id, source_conversation_id, source_agent, target_agent,
        owner_user_id, tenant_key, project_slug, requested_project_slug, requested_branch_point_turn_id,
        idempotency_key, context_digest, state, snapshot_json, created_at, relation, branch_point_turn_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?, ?, ?)`)
        .run(
          snapshot.targetConversationId,
          snapshot.forkEventId,
          snapshot.sourceConversationId,
          snapshot.sourceAgent,
          snapshot.targetAgent,
          snapshot.ownerUserId,
          snapshot.tenantId ?? '',
          snapshot.projectSlug ?? null,
          snapshot.requestedProjectSlug ?? null,
          snapshot.requestedBranchPointTurnId ?? null,
          snapshot.idempotencyKey ?? null,
          snapshot.digest,
          JSON.stringify(snapshot),
          snapshot.createdAt,
          snapshot.relation ?? null,
          snapshot.relation ? (snapshot.branchPointTurnId ?? null) : null,
        );
      const reference = this.conversationForkContextReference(
        snapshot.targetConversationId,
      );
      if (!reference)
        throw new ConversationForkContextError(
          'The fork reservation is unavailable.',
        );
      this.db.exec('RELEASE SAVEPOINT reserve_fork_context');
      return reference;
    } catch (error) {
      this.db.exec(
        'ROLLBACK TO SAVEPOINT reserve_fork_context; RELEASE SAVEPOINT reserve_fork_context',
      );
      throw error;
    }
  }

  publishConversationForkContext(
    event: CanonicalRuntimeEvent,
    digest: string,
  ): boolean {
    if (event.method !== 'conversation.forked')
      throw new ConversationForkContextError('A fork fact is required.');
    this.db.exec('SAVEPOINT publish_fork_context');
    try {
      this.reserveEventAppendWriter();
      const reference = this.conversationForkContextReference(
        event.targetConversationId,
      );
      const snapshot = this.conversationForkContextSnapshot(
        event.targetConversationId,
      );
      if (
        !reference ||
        reference.state === 'deleted' ||
        !snapshot ||
        snapshot.digest !== digest ||
        event.contextDigest !== digest ||
        event.eventId !== snapshot.forkEventId ||
        event.sourceConversationId !== snapshot.sourceConversationId ||
        event.targetAgent !== snapshot.targetAgent ||
        event.branchPointTurnId !== snapshot.branchPointTurnId ||
        event.sourceSessionId !== snapshot.sourceSessionId ||
        event.relation !== snapshot.relation
      )
        throw new ConversationForkContextError(
          'The fork publication does not match its reserved context.',
        );
      if (
        event.continuation !== 'replay-seed' ||
        this.readNativeForkEffect(event.targetConversationId)
      )
        throw new ConversationForkContextError(
          'Native fork intent forbids ordinary replay publication.',
        );
      // A side chat records itself on its own saved context and appends
      // nothing to its source's stream: the source's events, history time and
      // archive state stay exactly as they were (#5865).
      if (snapshot.relation === 'side-chat') {
        if (reference.state !== 'ready')
          this.db
            .prepare(`UPDATE orchestration_conversation_fork_context SET state = 'ready'
        WHERE target_conversation_id = ? AND state = 'prepared' AND context_digest = ?`)
            .run(snapshot.targetConversationId, digest);
        this.db.exec('RELEASE SAVEPOINT publish_fork_context');
        return reference.state !== 'ready';
      }
      if (reference.state === 'ready') {
        const persisted = this.eventById(
          event.sourceConversationId,
          event.eventId,
        );
        if (
          !persisted ||
          nativeForkJson(persisted.payload) !== nativeForkJson(event)
        )
          throw new ConversationForkContextError(
            'The fork fact is unavailable.',
          );
        this.db.exec('RELEASE SAVEPOINT publish_fork_context');
        return false;
      }
      if (this.hasEventId(event.eventId))
        throw new ConversationForkContextError(
          'The fork fact predates its context reservation.',
        );
      this.db
        .prepare(`UPDATE orchestration_conversation_fork_context SET state = 'ready'
        WHERE target_conversation_id = ? AND state = 'prepared' AND context_digest = ?`)
        .run(snapshot.targetConversationId, digest);
      this.appendEvent(event);
      this.db.exec('RELEASE SAVEPOINT publish_fork_context');
      return true;
    } catch (error) {
      this.db.exec(
        'ROLLBACK TO SAVEPOINT publish_fork_context; RELEASE SAVEPOINT publish_fork_context',
      );
      throw error;
    }
  }

  deleteUnstartedConversationForkContext(conversationId: string): void {
    this.db.exec('SAVEPOINT delete_fork_context');
    try {
      this.reserveEventAppendWriter();
      if (this.readNativeForkEffect(conversationId))
        throw new ConversationForkContextError(
          'Native fork intent cannot be deleted as unstarted.',
        );
      const effect =
        this.sessionTurnBoundaries.hasPossibleEffect(conversationId);
      if (
        this.readSessionByThread(conversationId) ||
        effect.kind !== 'available' ||
        effect.active
      )
        throw new ConversationForkContextError(
          'The fork has a possible provider start and cannot be deleted as an unstarted fork.',
        );
      this.db
        .prepare(`UPDATE orchestration_conversation_fork_context SET state = 'deleted', snapshot_json = NULL
        WHERE target_conversation_id = ?`)
        .run(conversationId);
      this.db.exec('RELEASE SAVEPOINT delete_fork_context');
    } catch (error) {
      this.db.exec(
        'ROLLBACK TO SAVEPOINT delete_fork_context; RELEASE SAVEPOINT delete_fork_context',
      );
      throw error;
    }
  }

  readConversationForkProvenance(
    conversationId: string,
    options?: { includeSideChats?: boolean },
  ): {
    forkedFrom?: ConversationForkProvenance;
    forkedTo: ConversationForkProvenance[];
  } {
    return this.readConversationForkProvenanceBatch(
      [conversationId],
      options,
    ).get(conversationId)!;
  }

  /**
   * Fold fork facts for an inventory page in one indexed-method query. Side
   * chats (saved rows with a `relation`, no event on their source) are read in
   * a second statement only when `includeSideChats` is not false: a caller
   * that does not show them leaves them out, and the read is then `main`'s.
   * The statement selects row columns only; no fork snapshot is loaded.
   */
  readConversationForkProvenanceBatch(
    conversationIds: readonly string[],
    options: { includeSideChats?: boolean } = {},
  ): Map<
    string,
    {
      forkedFrom?: ConversationForkProvenance;
      forkedTo: ConversationForkProvenance[];
    }
  > {
    const ids = [...new Set(conversationIds)];
    const provenance = new Map<
      string,
      {
        forkedFrom?: ConversationForkProvenance;
        forkedTo: ConversationForkProvenance[];
      }
    >(ids.map((id) => [id, { forkedTo: [] }]));
    if (ids.length === 0) return provenance;
    const placeholders = ids.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT payload FROM (
           SELECT payload, global_sequence FROM orchestration_events
           WHERE method = 'conversation.forked'
             AND (json_extract(payload, '$.sourceConversationId') IN (${placeholders})
               OR json_extract(payload, '$.targetConversationId') IN (${placeholders}))
           UNION ALL
           -- Only the split still exists; the chat it came from is deleted.
           SELECT payload, 0 FROM conversation_fork_origins
           WHERE target_conversation_id IN (${placeholders})
         )
         ORDER BY global_sequence ASC`,
      )
      .all(...ids, ...ids, ...ids) as Array<{ payload: string }>;
    const facts = rows.flatMap((row) => {
      try {
        const event = JSON.parse(row.payload) as Record<string, unknown>;
        const continuation: ConversationForkProvenance['continuation'] =
          event.continuation === 'native' ||
          event.continuation === 'replay-seed'
            ? (event.continuation as ConversationForkProvenance['continuation'])
            : undefined;
        return typeof event.sourceConversationId === 'string' &&
          typeof event.targetConversationId === 'string' &&
          typeof event.targetAgent === 'string' &&
          typeof event.forkedAt === 'string'
          ? [
              {
                sourceConversationId: event.sourceConversationId,
                targetConversationId: event.targetConversationId,
                targetAgent: event.targetAgent,
                forkedAt: event.forkedAt,
                ...(typeof event.branchPointTurnId === 'string'
                  ? { branchPointTurnId: event.branchPointTurnId }
                  : {}),
                ...(typeof event.sourceSessionId === 'string'
                  ? { sourceSessionId: event.sourceSessionId }
                  : {}),
                ...(continuation ? { continuation } : {}),
                ...(event.relation === 'side-chat'
                  ? { relation: 'side-chat' as const }
                  : {}),
              },
            ]
          : [];
      } catch {
        return [];
      }
    });
    // Side chats are recorded on their own saved context, never on the
    // source's stream, so they are read from there, by either end.
    const sideChats =
      options.includeSideChats === false
        ? []
        : (this.db
            .prepare(
              `SELECT source_conversation_id, target_conversation_id, target_agent, created_at,
                branch_point_turn_id
         FROM orchestration_conversation_fork_context
         WHERE state = 'ready'
           AND (source_conversation_id IN (${placeholders})
             OR target_conversation_id IN (${placeholders}))
           AND relation = 'side-chat'
         ORDER BY created_at ASC, target_conversation_id ASC`,
            )
            .all(...ids, ...ids) as Array<{
            source_conversation_id: string;
            target_conversation_id: string;
            target_agent: string;
            created_at: string;
            branch_point_turn_id: string | null;
          }>);
    const listedPerSource = new Map<string, number>();
    for (const row of sideChats) {
      // A conversation lists at most the side chats it may have.
      const listed = listedPerSource.get(row.source_conversation_id) ?? 0;
      if (listed >= SIDE_CHATS_PER_CONVERSATION_MAX) continue;
      listedPerSource.set(row.source_conversation_id, listed + 1);
      // The turn it branched from is a column of the row: no snapshot is read.
      // The source Session id is not carried (no list reader uses it).
      facts.push({
        sourceConversationId: row.source_conversation_id,
        targetConversationId: row.target_conversation_id,
        targetAgent: row.target_agent,
        forkedAt: row.created_at,
        ...(row.branch_point_turn_id
          ? { branchPointTurnId: row.branch_point_turn_id }
          : {}),
        continuation: 'replay-seed' as const,
        relation: 'side-chat' as const,
      });
    }
    // Ordinary forks' facts are listed as they always were, in stream order.
    // Side chats follow them, in creation order: none of them is moved.
    for (const fact of facts) {
      const target = provenance.get(fact.targetConversationId);
      if (target && !target.forkedFrom) target.forkedFrom = fact;
      const source = provenance.get(fact.sourceConversationId);
      if (source) source.forkedTo.push(fact);
    }
    return provenance;
  }

  reserveAttachmentCapacity(
    threadId: string,
    incomingEncodedBytes: number,
  ): void {
    if (incomingEncodedBytes <= 0) return;
    const refusal = this.attachmentBlobs.refusal(
      decodedBytes(incomingEncodedBytes),
    );
    if (refusal) throw refusal;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const session = this.db
        .prepare(
          `SELECT encoded_bytes AS bytes
           FROM orchestration_attachment_quota
           WHERE thread_id = ?`,
        )
        .get(threadId) as { bytes?: number } | undefined;
      const sessionBytes = Number(session?.bytes ?? 0);
      if (
        sessionBytes + incomingEncodedBytes >
        CHAT_ATTACHMENT_MAX_SESSION_ENCODED_BYTES
      ) {
        throw new AttachmentRefusedError(
          ATTACHMENT_LIMIT_REACHED_CODE,
          'This chat has reached its attachment history limit. Start a new chat to attach more files.',
        );
      }
      this.db
        .prepare(
          `INSERT INTO orchestration_attachment_quota (thread_id, encoded_bytes)
           VALUES (?, ?)
           ON CONFLICT(thread_id) DO UPDATE SET
             encoded_bytes = encoded_bytes + excluded.encoded_bytes`,
        )
        .run(threadId, incomingEncodedBytes);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  releaseAttachmentCapacity(threadId: string, encodedBytes: number): void {
    if (encodedBytes <= 0) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE orchestration_attachment_quota
           SET encoded_bytes = MAX(encoded_bytes - ?, 0)
           WHERE thread_id = ?`,
        )
        .run(encodedBytes, threadId);
      this.db
        .prepare(
          `DELETE FROM orchestration_attachment_quota
           WHERE thread_id = ? AND encoded_bytes = 0`,
        )
        .run(threadId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Only for replayable background sources; exhaustion rejects to their poll. */
  async appendEventIfAbsentInBackground(
    event: CanonicalRuntimeEvent,
  ): Promise<number | undefined> {
    // One store self-delegation for every background append (station#1399
    // writer inventory); an always-true guard never refuses.
    const appended = await this.appendEventIfAbsentInBackgroundIf(
      event,
      () => true,
    );
    return appended === false ? undefined : appended;
  }

  upsertSessionInBackground(session: ProviderSession): Promise<void> {
    return this.writeInBackground(session.threadId, () =>
      this.upsertSession(session),
    );
  }

  /**
   * Like appendEventIfAbsentInBackground, but `guard` runs inside the same
   * synchronous write attempt; `false` means it refused and nothing was
   * written.
   */
  appendEventIfAbsentInBackgroundIf(
    event: CanonicalRuntimeEvent,
    guard: () => boolean,
  ): Promise<number | undefined | false> {
    return this.writeInBackground(event.threadId, () =>
      guard() ? this.appendEventIfAbsent(event) : false,
    );
  }

  /**
   * Raw stored columns that define an attachment's owner, subject and
   * progress. Equal values mean no writer changed them; any difference,
   * even a semantically equal rewrite, reads as a change.
   */
  sessionAttachmentFingerprint(threadId: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT control_mode, attached_source, resume_cursor
         FROM provider_session_state WHERE thread_id = ?`,
      )
      .get(threadId) as
      | {
          control_mode: string | null;
          attached_source: string | null;
          resume_cursor: string | null;
        }
      | undefined;
    // Stored JSON escapes NUL, so it cannot appear inside a column value.
    return row
      ? `${row.control_mode}\u0000${row.attached_source}\u0000${row.resume_cursor}`
      : undefined;
  }

  /**
   * `decide` runs inside the same synchronous write attempt as its upsert,
   * after every earlier queued write for the Session, so a precondition it
   * reads cannot go stale before the row is written. It returns the row to
   * write, or a verdict to resolve with and write nothing.
   */
  upsertSessionInBackgroundIf(
    threadId: string,
    decide: () => ProviderSession | boolean,
  ): Promise<ProviderSession | boolean> {
    return this.writeInBackground(threadId, () => {
      const decision = decide();
      if (typeof decision !== 'boolean') this.upsertSession(decision);
      return decision;
    });
  }

  deleteThreadInBackground(threadId: string): Promise<void> {
    return this.writeInBackground(threadId, () => this.deleteThread(threadId));
  }

  /** A retry-capable publisher must leave the loop free for locked room-worker authorization. */
  withImmediateWriteAttempt<T>(publish: () => T): T {
    this.assertNoOuterTransactionForPublication();
    const { timeout } = this.cachedStatement('PRAGMA busy_timeout').get() as {
      timeout: number;
    };
    try {
      this.db.exec('PRAGMA busy_timeout = 0');
      return publish();
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${timeout}`);
    }
  }

  async waitForPublicationWrite(
    threadId: string,
    signal: AbortSignal,
  ): Promise<void> {
    await this.writeInBackground(threadId, () => {
      signal.throwIfAborted();
      this.db.exec('BEGIN IMMEDIATE');
      this.db.exec('ROLLBACK');
    });
  }

  private async writeInBackground<T>(
    threadId: string | symbol,
    write: () => T,
  ): Promise<T> {
    this.assertNoOuterTransactionForPublication();
    // One FIFO across all background operations for a Session. The follower
    // also awaits each event before advancing its page/cursor or publishing.
    const previous =
      this.backgroundWriteTails.get(threadId) ?? Promise.resolve();
    const pending = previous.then(async () => {
      const deadline = performance.now() + SQLITE_BUSY_TIMEOUT_MS;
      let backoff = 2;
      for (;;) {
        this.assertNoOuterTransactionForPublication();
        const { timeout } = this.db.prepare('PRAGMA busy_timeout').get() as {
          timeout: number;
        };
        try {
          // Each attempt is wholly synchronous, including its rollback. Never
          // hold a transaction or this connection's zero timeout across await:
          // room workers need the event loop to authorize their locked write.
          this.db.exec('PRAGMA busy_timeout = 0');
          return write();
        } catch (error) {
          if (!isSqliteContentionError(error) || this.db.isTransaction)
            throw error;
          const remaining = deadline - performance.now();
          if (remaining <= 0) throw error;
        } finally {
          this.db.exec(`PRAGMA busy_timeout = ${timeout}`);
        }
        await new Promise<void>((resolve) =>
          setTimeout(
            resolve,
            Math.min(backoff, Math.max(0, deadline - performance.now())),
          ),
        );
        backoff = Math.min(backoff * 2, 64);
      }
    });
    // A failed page must not poison the next poll's retries. Callers still see
    // the original rejection and must retain their source progress on failure.
    const settled = pending.then(
      () => {},
      () => {},
    );
    this.backgroundWriteTails.set(threadId, settled);
    void settled.then(() => {
      if (this.backgroundWriteTails.get(threadId) === settled)
        this.backgroundWriteTails.delete(threadId);
    });
    return pending;
  }

  appendEventIfAbsent(event: CanonicalRuntimeEvent): number | undefined {
    const ingress = this.ingressFor(event);
    try {
      return this.appendIngressedEventIfAbsent(ingress);
    } finally {
      this.settleToolImageCharges(ingress.persisted.toolImageKey);
    }
  }

  private appendIngressedEventIfAbsent(
    ingress: PreparedEventIngress,
  ): number | undefined {
    const event = ingress.event;
    const startedAt = performance.now();
    const { requestId, persisted, serializedPayload } = ingress;
    this.db.exec('SAVEPOINT append_event_if_absent_history');
    let nextSequence: number;
    let globalSequence: number;
    let absent: boolean;
    try {
      this.reserveEventAppendWriter();
      this.retention.restore(event.threadId);
      nextSequence = this.nextSequence(event.threadId);
      globalSequence = this.nextGlobalSequence();
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO orchestration_events
          (id, provider, thread_id, turn_id, method, request_id, session_state, payload, created_at, observed_at, sequence, global_sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.eventId,
          event.provider,
          event.threadId,
          event.turnId ?? null,
          event.method,
          requestId,
          event.sessionState ?? null,
          serializedPayload,
          event.createdAt,
          new Date().toISOString(),
          nextSequence,
          globalSequence,
        ) as { changes: number };
      absent = result.changes === 0;
      if (!absent) {
        this.db
          .prepare(
            'UPDATE orchestration_stream_identity SET high_water = ? WHERE singleton = 1',
          )
          .run(globalSequence);
        this.recordAttachmentRefs(event.threadId, persisted.blobRefs);
        this.recordEventContent(event.threadId, ingress.spills);
        this.chargeCommittedToolImages(persisted.toolImageKey);
        this.projectAppendedEvent(
          event,
          globalSequence,
          requestId,
          nextSequence,
        );
        this.observeInsertedInvocationTerminal(event);
      }
      this.db.exec('RELEASE SAVEPOINT append_event_if_absent_history');
    } catch (error) {
      this.db.exec(
        'ROLLBACK TO SAVEPOINT append_event_if_absent_history; RELEASE SAVEPOINT append_event_if_absent_history',
      );
      throw error;
    }
    if (absent) return undefined;
    // archive#3433: deliberately OUTSIDE the transaction's error boundary
    // (a throwing instrument here must not be caught as a store failure and
    // answered with a ROLLBACK against a transaction that has already
    // committed), and guarded so it cannot fail THIS call either — see
    // {@link observeEventPersisted}. The row is already committed; a caller
    // must see this append succeed, not fail because an exporter is down.
    observeEventPersisted(
      () => orchestrationEventsPersisted,
      () => orchestrationEventPersistDuration,
      performance.now() - startedAt,
      { provider: event.provider, method: event.method },
    );
    this.observeEventContentSpilled(event, ingress.spills);
    this.notifyEventCommitted(event, globalSequence);
    return nextSequence;
  }

  /**
   * Fixed-width, index-backed message search. Owner and hosted-tenant scope
   * are indexed FTS terms, so SQLite intersects that caller's opaque scope
   * posting before it expands body matches. The ordinary history predicates
   * remain a defence-in-depth response boundary.
   */
  createIsolatedTranscriptReads(): IsolatedTranscriptReads {
    if (this.messageSearchBackfillClosed || this.storeClosed)
      throw new Error('EventStore is closing');
    // One explicit read lifecycle for this data owner, not one worker per request.
    this.isolatedTranscriptReads ??= createIsolatedTranscriptReads(
      this.databasePath,
    );
    return this.isolatedTranscriptReads;
  }

  /** Failed-init ownership handoff only; pending cleanup never permits renewal. */
  releaseClosedIsolatedTranscriptReads(
    expected: IsolatedTranscriptReads,
  ): boolean {
    if (
      this.messageSearchBackfillClosed ||
      this.storeClosed ||
      expected.inspect().phase !== 'closed'
    )
      return false;
    if (this.isolatedTranscriptReads === undefined) return true;
    if (this.isolatedTranscriptReads !== expected) return false;
    this.isolatedTranscriptReads = undefined;
    return true;
  }

  searchConversationMessages(
    options: Parameters<typeof queryTranscriptMessages>[1],
  ) {
    return queryTranscriptMessages(this.db, options);
  }

  /**
   * Return the subset of event ids that are already durable.
   *
   * Attached transcript sources intentionally keep their filesystem cursor in
   * memory, so a server restart replays a bounded window from every source.
   * Sending every replayed row through {@link appendEventIfAbsent} is
   * functionally correct but needlessly enters a write savepoint and computes
   * thread/global sequence values before `INSERT OR IGNORE` discovers the
   * duplicate. On a dogfood store with 23k attached events that cold replay
   * saturated the main thread with synchronous SQLite for minutes (archive#1997).
   *
   * Query in conservative chunks rather than depending on a host SQLite's
   * parameter ceiling. The insert remains the final idempotence boundary for
   * a genuinely new row; this is only the cheap replay fast path.
   */
  existingEventIds(eventIds: readonly string[]): Set<string> {
    const existing = new Set<string>();
    const unique = [...new Set(eventIds)];
    const chunkSize = 500;
    for (let offset = 0; offset < unique.length; offset += chunkSize) {
      const chunk = unique.slice(offset, offset + chunkSize);
      if (chunk.length === 0) continue;
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(
          `SELECT id FROM orchestration_events WHERE id IN (${placeholders})`,
        )
        .all(...chunk) as Array<{ id: string }>;
      for (const row of rows) existing.add(row.id);
    }
    return existing;
  }

  private projectAppendedEvent(
    event: CanonicalRuntimeEvent,
    globalSequence: number,
    requestId: string | null,
    nextSequence: number,
  ): void {
    const startedAt = beginSyncWork();
    try {
      this.projectConversationHistoryEvent(event);
      this.projectThreadContent(event, globalSequence);
      this.projectMessageSearchEvent(event);
      this.projectRequestState(event, requestId, nextSequence);
      this.projectSessionProjectionFacts(event);
    } finally {
      endSyncWork('events.store-projection', startedAt);
    }
  }

  private projectRequestState(
    event: CanonicalRuntimeEvent,
    requestId: string | null,
    sequence: number,
  ): void {
    if (!requestId) return;
    this.db
      .prepare(
        `INSERT INTO orchestration_request_state
          (thread_id, request_id, event_id, method, sequence)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(thread_id, request_id) DO UPDATE SET
           event_id = excluded.event_id,
           method = excluded.method,
           sequence = excluded.sequence
         WHERE excluded.sequence > orchestration_request_state.sequence`,
      )
      .run(event.threadId, requestId, event.eventId, event.method, sequence);
  }

  private projectSessionProjectionFacts(event: CanonicalRuntimeEvent): void {
    for (const fact of projectionFactKeysForEvent(event)) {
      this.db
        .prepare(
          fact.first
            ? `INSERT OR IGNORE INTO orchestration_session_projection_facts
                (thread_id, fact_key, event_id) VALUES (?, ?, ?)`
            : `INSERT INTO orchestration_session_projection_facts
                (thread_id, fact_key, event_id) VALUES (?, ?, ?)
               ON CONFLICT(thread_id, fact_key) DO UPDATE SET
                 event_id = excluded.event_id`,
        )
        .run(event.threadId, fact.key, event.eventId);
    }
    if (
      event.method !== 'turn.started' ||
      !isClientOrigin(event.clientOrigin)
    ) {
      return;
    }
    const first = this.db
      .prepare(
        `SELECT origin.payload
         FROM orchestration_session_projection_facts AS fact
         INNER JOIN orchestration_events AS origin ON origin.id = fact.event_id
         WHERE fact.thread_id = ? AND fact.fact_key = 'turn-origin:first'`,
      )
      .get(event.threadId) as { payload?: unknown } | undefined;
    if (!first) return;
    let firstEvent: CanonicalRuntimeEvent;
    try {
      firstEvent = JSON.parse(String(first.payload)) as CanonicalRuntimeEvent;
    } catch {
      return;
    }
    if (
      !isClientOrigin(firstEvent.clientOrigin) ||
      clientOriginIdentity(firstEvent.clientOrigin) ===
        clientOriginIdentity(event.clientOrigin)
    ) {
      return;
    }
    this.db
      .prepare(
        `INSERT OR IGNORE INTO orchestration_session_projection_facts
          (thread_id, fact_key, event_id) VALUES (?, 'turn-origin:other', ?)`,
      )
      .run(event.threadId, event.eventId);
  }

  listSkillExperienceEvents(
    threadId: string,
    cursor?: string,
    limit = 21,
  ): PersistedRuntimeEvent[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 101)
      throw new Error('Invalid experience history limit');
    const conversationId =
      this.conversationForSession(threadId)?.conversationId ?? threadId;
    let before: number | undefined;
    if (cursor) {
      const row = this.db
        .prepare(`SELECT e.global_sequence FROM orchestration_events e
        WHERE e.id = ? AND e.thread_id IN (SELECT session_id FROM orchestration_conversation_sessions WHERE conversation_id = ? UNION SELECT ?)`)
        .get(cursor, conversationId, conversationId) as
        | { global_sequence?: number }
        | undefined;
      if (row?.global_sequence === undefined)
        throw new Error('Invalid experience history cursor');
      before = row.global_sequence;
    }
    return this.db
      .prepare(`SELECT e.id, e.provider, e.thread_id, e.turn_id, e.method, e.payload, e.created_at, e.observed_at, e.sequence, e.global_sequence
      FROM orchestration_events e
      WHERE e.thread_id IN (SELECT session_id FROM orchestration_conversation_sessions WHERE conversation_id = ? UNION SELECT ?) AND e.method = 'turn.started'
      AND json_type(e.payload, '$.metadata.stationSkillExperience') IS NOT NULL
      ${before === undefined ? '' : 'AND e.global_sequence < ?'} ORDER BY e.global_sequence DESC LIMIT ?`)
      .all(
        conversationId,
        conversationId,
        ...(before === undefined ? [] : [before]),
        limit,
      )
      .map((row) => this.mapEventRow(row));
  }

  private mapTranscriptRows(rows: readonly unknown[]): PersistedRuntimeEvent[] {
    const events = this.projectClaudeTranscriptNotices(
      rows.map(mapPersistedEventRow),
    );
    // These transport readers did not expose the host observation timestamp.
    for (const event of events) delete event.observedAt;
    return events;
  }

  private readLegacyClaudeNoticeHeaders(
    threadId: string,
    digests: readonly string[],
  ): Map<string, string> {
    const headers = new Map<string, string>();
    // Check the envelope in SQLite and return only a bounded header. History
    // reads retain the original reference and never hydrate the prompt body.
    const trimmedBody = 'rtrim(body, char(9, 10, 13, 32))';
    for (let start = 0; start < digests.length; start += 400) {
      const slice = digests.slice(start, start + 400);
      const rows = this.retention.read(threadId, (db) =>
        db
          .prepare(
            `SELECT digest, substr(${trimmedBody}, 1, 512) AS header
           FROM orchestration_event_content
           WHERE thread_id = ? AND kind = 'string' AND bytes <= 32768
             AND digest IN (${slice.map(() => '?').join(',')})
             AND instr(${trimmedBody}, ?) > 0
             AND instr(${trimmedBody}, ?) = length(${trimmedBody}) - length(?) + 1`,
          )
          .all(
            threadId,
            ...slice,
            CLAUDE_NOTICE_END_TAG,
            CLAUDE_NOTICE_END_TAG,
            CLAUDE_NOTICE_END_TAG,
          ),
      ) as Array<{ digest: string; header: string }>;
      for (const { digest, header } of rows) {
        if (header.endsWith(CLAUDE_NOTICE_END_TAG)) headers.set(digest, header);
        else if (hasLegacyClaudeStatusNoticeHeader(header.trimStart()))
          headers.set(digest, `${header}\n${CLAUDE_NOTICE_END_TAG}`);
      }
    }
    return headers;
  }

  private projectClaudeTranscriptNotices<
    T extends Pick<
      PersistedRuntimeEvent,
      'payload' | 'threadId' | 'observedAt'
    >,
  >(events: T[]): T[] {
    const candidates = events.filter(({ payload: event, observedAt }) => {
      if (
        event?.method !== 'turn.started' ||
        event.provider !== 'claude' ||
        !event.eventId?.startsWith('attached:claude:') ||
        event.metadata?.claudeTranscriptPrompt === true ||
        event.metadata?.promptSource === 'typed' ||
        event.metadata?.promptSource === 'sdk'
      )
        return false;
      const origin = event.metadata?.origin;
      if (origin !== undefined)
        return (
          origin !== null &&
          typeof origin === 'object' &&
          'kind' in origin &&
          origin.kind === 'task-notification'
        );
      // These imports did not store the source writer version. Compare the
      // host's insertion time with the first #6120 implementation commit.
      return Boolean(
        observedAt?.length === 24 && observedAt < '2026-12-09T23:40:10.000Z',
      );
    });
    const refsByThread = new Map<string, Set<string>>();
    for (const { payload: event, threadId } of candidates) {
      if (
        event.method !== 'turn.started' ||
        !isRuntimeEventContentRef(event.prompt) ||
        event.prompt.kind !== 'string' ||
        event.prompt.bytes > 32 * 1024 ||
        !event.prompt.preview.trimStart().startsWith('<task-notification>')
      )
        continue;
      const refs = refsByThread.get(threadId) ?? new Set<string>();
      refs.add(event.prompt.ref);
      refsByThread.set(threadId, refs);
    }
    const noticeHeaders = new Map(
      [...refsByThread].map(([threadId, refs]) => [
        threadId,
        this.readLegacyClaudeNoticeHeaders(threadId, [...refs]),
      ]),
    );
    for (const { payload: event, threadId } of candidates) {
      if (event.method !== 'turn.started') continue;
      const origin = event.metadata?.origin;
      const hasOrigin = origin !== undefined;
      const prompt = isRuntimeEventContentRef(event.prompt)
        ? hasOrigin &&
          event.prompt.kind === 'string' &&
          event.metadata?.sourceTextTruncated === true &&
          event.metadata?.source === CLAUDE_TRANSCRIPT_NAMESPACE
          ? event.prompt.preview
          : noticeHeaders.get(threadId)?.get(event.prompt.ref)
        : event.prompt;
      if (!hasOrigin && !hasLegacyClaudeNoticeShape(prompt)) continue;
      const notice = claudeTaskNotification(
        prompt,
        event.metadata?.promptSource,
        origin,
      );
      if (notice)
        event.metadata = { ...event.metadata, claudeTaskNotice: notice };
    }
    return events;
  }

  /** Stored payloads for projections; attachment bytes remain behind blobRef. */
  listEventPayloads(
    threadId: string,
    methods?: readonly string[],
    includeLatest = false,
    omitTranscriptBodies = false,
  ): CanonicalRuntimeEvent[] {
    if (methods?.length === 0) return [];
    // Older stores can contain valid JSON beyond SQLite's nesting limit.
    const payload = omitTranscriptBodies
      ? "CASE WHEN json_valid(payload) THEN json_remove(payload, '$.prompt', '$.attachments', '$.outputText', '$.delta') ELSE payload END"
      : 'payload';
    // `+sequence` sorts the named rows instead of walking the thread's whole
    // history in order. Not INDEXED BY: this also reads the archive database.
    const rows = this.retention.read(threadId, (db) =>
      (db === this.db ? this.cachedStatement.bind(this) : db.prepare.bind(db))(
        `SELECT ${payload} AS payload, observed_at FROM orchestration_events WHERE thread_id = ?
       ${methods ? `AND (method IN (${methods.map(() => '?').join(', ')}) ${includeLatest ? 'OR sequence = (SELECT MAX(sequence) FROM orchestration_events WHERE thread_id = ?)' : ''})` : ''}
       ORDER BY ${methods && !includeLatest ? '+sequence' : 'sequence'} ASC`,
      ).all(
        threadId,
        ...(methods ?? []),
        ...(methods && includeLatest ? [threadId] : []),
      ),
    ) as Array<{ payload: string; observed_at: string | null }>;
    const events = rows.map(({ payload, observed_at }) => ({
      payload: readCanonicalEventPayload(payload, omitTranscriptBodies),
      threadId,
      observedAt: observed_at ?? undefined,
    }));
    return (
      omitTranscriptBodies
        ? events
        : this.projectClaudeTranscriptNotices(events)
    ).map(({ payload }) => payload);
  }

  /** First-turn instruction facts in engine-context order. */
  listTurnInstructionInputs(threadId: string): Array<{
    method: string;
    metadata?: unknown;
    code?: unknown;
  }> {
    const rows = this.cachedStatement(
      `SELECT method,
         CASE
           WHEN method = 'turn.started' THEN NULL
           WHEN NOT json_valid(payload) THEN '!' || payload
           WHEN method = 'runtime.warning' THEN payload -> '$.code'
           ELSE payload -> '$.metadata'
         END AS value
       FROM orchestration_events INDEXED BY idx_events_history_projection
       WHERE thread_id = ?
         AND method IN ('session.started', 'session.configured', 'runtime.warning', 'turn.started')
       ORDER BY sequence ASC`,
    ).all(threadId) as Array<{ method: string; value: string | null }>;
    return rows.map(({ method, value }) => {
      if (value === null) return { method };
      const field = method === 'runtime.warning' ? 'code' : 'metadata';
      // SQLite cannot extract fields beyond its JSON nesting limit.
      const fact = value.startsWith('!')
        ? JSON.parse(value.slice(1))?.[field]
        : JSON.parse(value);
      return { method, [field]: fact };
    });
  }

  /** Ordered input for the final send check's own lifecycle fold. */
  listSessionLifecycleInputs(threadId: string): CanonicalRuntimeEvent[] {
    const methods = [...LIFECYCLE_METHODS, 'session.started', 'request.opened'];
    const placeholders = methods.map(() => '?').join(', ');
    const payload =
      "CASE WHEN json_valid(payload) THEN json_remove(payload, '$.prompt', '$.attachments', '$.outputText', '$.delta', '$.output') ELSE payload END";
    // Both append paths write the stamp alongside its payload. The event-facts
    // migration populated it for pre-column history. Stamps can occur on any
    // method, including methods unknown to this reader.
    const rows = this.cachedStatement(
      `SELECT sequence, ${payload} AS payload
       FROM orchestration_events INDEXED BY idx_events_history_projection
       WHERE thread_id = ? AND method IN (${placeholders})
       UNION ALL
       SELECT sequence, ${payload} AS payload
       FROM orchestration_events INDEXED BY idx_events_thread_session_state_sequence
       WHERE thread_id = ? AND session_state IS NOT NULL
         AND method NOT IN (${placeholders})
       ORDER BY sequence ASC`,
    ).all(threadId, ...methods, threadId, ...methods) as Array<{
      payload: string;
    }>;
    return rows.map((row) => JSON.parse(row.payload));
  }

  /**
   * #373: lifetime usage's projection watermark (`030-usage-projection-cache`).
   * `undefined` when no pass has completed its catch-up under any version.
   */
  readUsageProjectionCheckpoint():
    | { version: string; watermark: number }
    | undefined {
    const row = this.cachedStatement(
      `SELECT version, watermark FROM orchestration_usage_projection_checkpoint
       WHERE singleton = 1`,
    ).get() as { version: string; watermark: number } | undefined;
    return row
      ? { version: row.version, watermark: Number(row.watermark) }
      : undefined;
  }

  /**
   * #373: one pass's catch-up, in one transaction. A rebuild (`since`
   * undefined) forgets every cached thread; otherwise only the threads with
   * a row in `(since, through]` are forgotten. Either way the watermark then
   * moves to `through`, so a later pass never re-reads these rows and a thread
   * forgotten here is refolded whenever it is next read.
   *
   * The range read is pinned to `idx_events_global_sequence`: left to itself
   * SQLite scans the whole `(thread_id, global_sequence)` index instead.
   */
  advanceUsageProjection(input: {
    version: string;
    since?: number;
    through: number;
  }): { rows: number; threads: number } {
    const changed =
      input.since === undefined
        ? []
        : (this.cachedStatement(
            `SELECT thread_id, COUNT(*) AS rows
             FROM orchestration_events INDEXED BY idx_events_global_sequence
             WHERE global_sequence > ? AND global_sequence <= ?
             GROUP BY thread_id`,
          ).all(input.since, input.through) as Array<{
            thread_id: string;
            rows: number;
          }>);
    this.inUsageProjectionWrite(() => {
      if (input.since === undefined)
        this.db
          .prepare('DELETE FROM orchestration_usage_projection_cache')
          .run();
      else {
        const forget = this.cachedStatement(
          'DELETE FROM orchestration_usage_projection_cache WHERE thread_id = ?',
        );
        for (const row of changed) forget.run(row.thread_id);
      }
      this.cachedStatement(
        `INSERT INTO orchestration_usage_projection_checkpoint (singleton, version, watermark)
         VALUES (1, ?, ?)
         ON CONFLICT(singleton) DO UPDATE SET
           version = excluded.version, watermark = excluded.watermark`,
      ).run(input.version, input.through);
    });
    return {
      rows: changed.reduce((sum, row) => sum + Number(row.rows), 0),
      threads: changed.length,
    };
  }

  /** #373: one thread's cached usage fold, as the reader serialized it. */
  readUsageProjection(threadId: string): string | undefined {
    const row = this.cachedStatement(
      'SELECT projection FROM orchestration_usage_projection_cache WHERE thread_id = ?',
    ).get(threadId) as { projection: string } | undefined;
    return row?.projection;
  }

  /**
   * #373: stores refolded threads and drops threads the caller no longer
   * lists. Never moves the watermark: that belongs to
   * {@link advanceUsageProjection}.
   */
  writeUsageProjections(input: {
    upserts: ReadonlyArray<readonly [threadId: string, projection: string]>;
    retainOnly?: ReadonlySet<string>;
  }): void {
    this.inUsageProjectionWrite(() => {
      const upsert = this.cachedStatement(
        `INSERT INTO orchestration_usage_projection_cache (thread_id, projection)
         VALUES (?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET projection = excluded.projection`,
      );
      for (const [threadId, projection] of input.upserts)
        upsert.run(threadId, projection);
      if (!input.retainOnly) return;
      const forget = this.cachedStatement(
        'DELETE FROM orchestration_usage_projection_cache WHERE thread_id = ?',
      );
      for (const { thread_id } of this.cachedStatement(
        'SELECT thread_id FROM orchestration_usage_projection_cache',
      ).all() as Array<{ thread_id: string }>)
        if (!input.retainOnly.has(thread_id)) forget.run(thread_id);
    });
  }

  /** Takes the writer first, as appends do, so a peer writer waits rather than failing the upgrade. */
  private inUsageProjectionWrite(write: () => void): void {
    const nested = this.db.isTransaction;
    this.db.exec(
      nested ? 'SAVEPOINT usage_projection_write' : 'BEGIN IMMEDIATE',
    );
    try {
      write();
      this.db.exec(
        nested ? 'RELEASE SAVEPOINT usage_projection_write' : 'COMMIT',
      );
    } catch (error) {
      this.db.exec(
        nested
          ? 'ROLLBACK TO SAVEPOINT usage_projection_write; RELEASE SAVEPOINT usage_projection_write'
          : 'ROLLBACK',
      );
      throw error;
    }
  }

  /**
   * The usage fold's facts, in canonical order. The method index excludes
   * transcript deltas; SQL removes large input/output fields before JS sees
   * them. Keep optional usage fields absent rather than manufacturing nulls.
   * A method the fold reads (`foldUsageEvents`) must be listed here, or it
   * never reaches the fold in production. Lifetime usage caches what the fold
   * makes of these rows (#373), so a change to the selected facts also bumps
   * `USAGE_PROJECTION_VERSION` in `session-transcript-reads.ts`.
   */
  listUsageEventPayloads(
    threadId: string,
    clock: 'provider' | 'observation' = 'provider',
  ): CanonicalRuntimeEvent[] {
    // Seek the named methods separately so the two boundary rows don't
    // force a walk of every delta. IN counts overlapping rows only once.
    const rows = this.retention.read(threadId, (db) =>
      (db === this.db ? this.cachedStatement.bind(this) : db.prepare.bind(db))(
        `SELECT CASE
         WHEN method = 'turn.started' THEN json_remove(payload, '$.prompt', '$.attachments', '$.metadata')
         WHEN method = 'turn.completed' THEN json_remove(payload, '$.outputText')
         WHEN method = 'tool.completed' THEN json_remove(payload, '$.output', '$.result', '$.images', '$.attachments', '$.metadata')
         WHEN method IN ('session.started', 'session.configured', 'turn.completed', 'token-usage.updated', 'engine-mcp.status') THEN payload
         ELSE json_object('eventId', id, 'threadId', thread_id,
           'provider', provider, 'method', method, 'createdAt', created_at)
         END AS payload, observed_at
       FROM orchestration_events
       WHERE rowid IN (
         SELECT rowid FROM orchestration_events
         WHERE thread_id = ? AND method IN (
           'session.started', 'session.configured', 'turn.started',
           'turn.completed', 'tool.completed', 'token-usage.updated',
           'engine-mcp.status')
         UNION ALL
         SELECT (SELECT rowid FROM orchestration_events
                 WHERE thread_id = ? ORDER BY sequence DESC LIMIT 1)
         UNION ALL
         SELECT (SELECT rowid FROM orchestration_events
                 WHERE thread_id = ? AND provider != 'station-agent' LIMIT 1)
       )
       ORDER BY sequence ASC`,
      ).all(threadId, threadId, threadId),
    ) as Array<{
      payload: string;
      observed_at: string | null;
    }>;
    const events: CanonicalRuntimeEvent[] = rows.map((row) =>
      clock === 'observation'
        ? { ...JSON.parse(row.payload), createdAt: row.observed_at ?? '' }
        : JSON.parse(row.payload),
    );
    return events;
  }

  /**
   * The ids Station gave the messages it sent to the engine: a turn's own, and
   * for a message added to a running turn, that of the event which says so.
   */
  sentMessageIds(threadId: string): string[] {
    const rows = this.retention.read(
      threadId,
      (db) =>
        db
          .prepare(
            `SELECT turn_id AS id FROM orchestration_events
             WHERE thread_id = ? AND turn_id IS NOT NULL
             UNION
             SELECT id FROM orchestration_events
             WHERE thread_id = ? AND method = 'turn.started'
               AND json_extract(payload, '$.inputKind') = 'steer'`,
          )
          .all(threadId, threadId) as { id: string }[],
    );
    return rows.map(({ id }) => id);
  }

  listEvents(threadId?: string): PersistedRuntimeEvent[] {
    const rows = threadId
      ? this.retention.read(threadId, (db) =>
          (db === this.db
            ? this.cachedStatement.bind(this)
            : db.prepare.bind(db))(
            `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
             FROM orchestration_events
             WHERE thread_id = ?
             ORDER BY sequence ASC`,
          ).all(threadId),
        )
      : this.cachedStatement(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
             FROM orchestration_events
             ORDER BY created_at ASC, sequence ASC`,
        ).all();

    return this.projectClaudeTranscriptNotices(
      rows.map((row) => this.mapEventRow(row)),
    );
  }

  /**
   * Bounded, payload-free declared-output inventory.  The caller supplies a
   * frozen high-water mark and exclusive position; SQLite supplies ordering so
   * a restart cannot invent future rows or duplicate an already delivered one.
   */
  listDeclaredOutputDescriptors(input: {
    threadId: string;
    turnId?: string;
    highWater?: number;
    after?: { sequence: number; declarationId: string };
    limit: number;
  }): DeclaredOutputDescriptorPage {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50)
      throw new Error('Declared output page limit must be between 1 and 50.');
    return this.retention.read(input.threadId, (db) =>
      this.declaredOutputPage(db, input),
    );
  }

  private declaredOutputPage(
    db: SqliteDatabase,
    input: Parameters<EventStore['listDeclaredOutputDescriptors']>[0],
  ): DeclaredOutputDescriptorPage {
    const currentHighWater = Number(
      (
        db
          .prepare(
            `SELECT COALESCE(MAX(e.sequence), 0) AS high_water
             FROM orchestration_declared_outputs o
             INNER JOIN orchestration_events e ON e.id = o.event_id
             WHERE o.thread_id = ?`,
          )
          .get(input.threadId) as { high_water?: number } | undefined
      )?.high_water ?? 0,
    );
    const highWater = input.highWater ?? currentHighWater;
    if (
      !Number.isSafeInteger(highWater) ||
      highWater < 0 ||
      highWater > currentHighWater
    )
      throw new Error('Declared output high-water is invalid.');
    if (input.after) {
      if (
        !Number.isSafeInteger(input.after.sequence) ||
        input.after.sequence < 1 ||
        input.after.sequence > highWater ||
        !input.after.declarationId
      )
        throw new Error('Declared output cursor position is invalid.');
      const position = db
        .prepare(
          `SELECT 1
             FROM orchestration_declared_outputs o
             INNER JOIN orchestration_events e ON e.id = o.event_id
            WHERE o.thread_id = ? AND e.sequence = ?
              AND o.declaration_id = ? AND e.sequence <= ?
            LIMIT 1`,
        )
        .get(
          input.threadId,
          input.after.sequence,
          input.after.declarationId,
          highWater,
        );
      if (!position)
        throw new Error('Declared output cursor position is invalid.');
    }
    const rows = db
      .prepare(
        `SELECT o.event_id, o.thread_id, o.turn_id, o.tool_call_id,
                o.declared_at, o.label, o.descriptor, o.declaration_id,
                e.sequence
           FROM orchestration_declared_outputs o
           INNER JOIN orchestration_events e ON e.id = o.event_id
          WHERE o.thread_id = ? AND e.sequence <= ?
            AND (? IS NULL OR o.turn_id = ?)
            AND (? IS NULL OR e.sequence > ?
              OR (e.sequence = ? AND o.declaration_id > ?))
          ORDER BY e.sequence ASC, o.declaration_id ASC
          LIMIT ?`,
      )
      .all(
        input.threadId,
        highWater,
        input.turnId ?? null,
        input.turnId ?? null,
        input.after?.sequence ?? null,
        input.after?.sequence ?? null,
        input.after?.sequence ?? null,
        input.after?.declarationId ?? null,
        input.limit + 1,
      ) as Array<Record<string, unknown>>;
    const visible = rows.slice(0, input.limit).map((row) => ({
      declarationId: row.declaration_id as string,
      eventId: row.event_id as string,
      threadId: row.thread_id as string,
      turnId: row.turn_id as string,
      toolCallId: row.tool_call_id as string,
      declaredAt: row.declared_at as string,
      ...(typeof row.label === 'string' ? { label: row.label } : {}),
      descriptor: (() => {
        try {
          return JSON.parse(String(row.descriptor));
        } catch {
          return undefined;
        }
      })(),
      sequence: Number(row.sequence),
    }));
    return { rows: visible, highWater, hasMore: rows.length > input.limit };
  }

  /** Exact candidate lookup: no event/transcript replay and no descriptor scan. */
  readDeclaredOutputDescriptor(
    threadId: string,
    eventId: string,
  ): DeclaredOutputDescriptorRow | undefined {
    const row = this.retention.read(threadId, (db) =>
      db
        .prepare(
          `SELECT o.event_id, o.declaration_id, o.thread_id, o.turn_id, o.tool_call_id,
                o.declared_at, o.label, o.descriptor, e.sequence
           FROM orchestration_declared_outputs o
           INNER JOIN orchestration_events e ON e.id = o.event_id
          WHERE o.thread_id = ? AND o.event_id = ?
          LIMIT 2`,
        )
        .all(threadId, eventId),
    ) as Array<Record<string, unknown>>;
    if (row.length !== 1) return undefined;
    const value = row[0]!;
    let descriptor: unknown;
    try {
      descriptor = JSON.parse(String(value.descriptor));
    } catch {
      descriptor = undefined;
    }
    return {
      declarationId: value.declaration_id as string,
      eventId: value.event_id as string,
      threadId: value.thread_id as string,
      turnId: value.turn_id as string,
      toolCallId: value.tool_call_id as string,
      declaredAt: value.declared_at as string,
      ...(typeof value.label === 'string' ? { label: value.label } : {}),
      descriptor,
      sequence: Number(value.sequence),
    };
  }

  /**
   * station#3413 (`list_project_activity`): the threads that COULD be in one
   * Project's scope, selected from their `session.started` records by the
   * `localProjectId` the start stamped (a SEEK on `idx_events_method`), so a
   * call can narrow before it folds anything. `projectId` names a Project: its
   * own Sessions and every Session whose start names none; absent means the
   * global space: only Sessions whose start names none.
   *
   * A candidate list, never the check, and always a SUPERSET of what the scope
   * check would admit. The scope owner reads a thread's first start record:
   * its `session.started` metadata, else its `session.configured` metadata
   * (`firstStartedRecordOfThread`). So every `session.started` AND
   * `session.configured` row counts here, and a thread is left out only when
   * ALL of them name another Project: a Session recorded only by a
   * `session.configured` is a candidate too. A Session with no Project can
   * still be scoped to a Project by its folder; the caller decides each
   * Session's scope with `stationControlScopeRefusal`, not from this.
   */
  listThreadIdsStartedIn(projectId: string | undefined): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT thread_id FROM orchestration_events
          WHERE method IN ('session.started', 'session.configured')
            AND json_valid(payload)
            AND (json_extract(payload, '$.metadata.localProjectId') IS NULL
              ${projectId === undefined ? '' : "OR json_extract(payload, '$.metadata.localProjectId') = ?"})`,
      )
      .all(...(projectId === undefined ? [] : [projectId])) as Array<{
      thread_id: string;
    }>;
    return rows.map((row) => row.thread_id);
  }

  /** One candidate per owning conversation. The activity reader checks authority. */
  listWorktreeStartRecords(projectId?: string) {
    const limit = 1024;
    const projectScope =
      projectId !== undefined
        ? `AND ${WORKTREE_START_SCOPE} IN (?, 'legacy')`
        : '';
    const rows = this.db
      .prepare(
        `WITH starts AS (
          SELECT e.thread_id, e.sequence, e.created_at AS first_activity
          FROM orchestration_events e INDEXED BY idx_events_worktree_start_scope_v1
          WHERE ${WORKTREE_START_PREDICATE} ${projectScope}
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_events first INDEXED BY idx_events_worktree_start_thread_v1
              WHERE first.thread_id = e.thread_id AND ${WORKTREE_START_PREDICATE}
                AND ((first.method = e.method AND first.sequence < e.sequence)
                  OR (first.method = 'session.started' AND e.method = 'session.configured'))
            )
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_conversation_sessions lineage
              WHERE lineage.session_id = e.thread_id AND lineage.ordinal > 0
            )
            AND NOT EXISTS (
              SELECT 1 FROM worktree_output_settlements settlement
              WHERE settlement.session_id = e.thread_id AND settlement.state = 'settled'
            )
        ), recent AS (
          SELECT starts.*,
            COALESCE(history.updated_at, session.updated_at, starts.first_activity) AS activity
          FROM starts
          LEFT JOIN orchestration_conversation_history history USING (thread_id)
          LEFT JOIN provider_session_state session USING (thread_id)
          ORDER BY activity DESC, thread_id DESC
          LIMIT ?
        )
        SELECT recent.thread_id,
          json_extract(e.payload, '$.metadata.worktree.path') AS worktree,
          json_extract(e.payload, '$.metadata.workspaceIsolation.path') AS isolation
        FROM recent
        JOIN orchestration_events e USING (thread_id, sequence)
        ORDER BY recent.activity DESC, recent.thread_id DESC`,
      )
      .all(
        ...(projectId === undefined ? [] : [`id:${projectId}`]),
        limit + 1,
      ) as Array<{
      thread_id: string;
      worktree: unknown;
      isolation: unknown;
    }>;
    return {
      records: rows
        .slice(0, limit)
        .map(({ thread_id, worktree, isolation }) => ({
          threadId: thread_id,
          paths: [worktree, isolation].filter(
            (path) => typeof path === 'string',
          ),
        })),
      truncated: rows.length > limit,
    };
  }

  /** Recorded directories protect the checkout containing each Session's cwd. */
  listWorktreeCheckoutDirectories(): string[] | undefined {
    const limit = 4096;
    const folders = this.cachedStatement(
      `SELECT DISTINCT session.cwd AS path
       FROM provider_session_state session INDEXED BY idx_provider_session_cwd_v1
       LEFT JOIN orchestration_conversation_sessions lineage ON lineage.session_id = session.thread_id
       WHERE session.cwd IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM worktree_output_settlements settlement
         WHERE settlement.session_id = COALESCE(lineage.conversation_id, session.thread_id)
           AND settlement.worktree_path = session.cwd
           AND settlement.state = 'settled'
           AND settlement.outcome IN ('discarded', 'cleaned-up-without-decision')
       )
       LIMIT ?`,
    ).all(limit + 1);
    if (folders.length > limit) return undefined;
    // Kept or released output can keep its registration after the Session row goes away.
    const retained = this.cachedStatement(
      `SELECT DISTINCT worktree_path AS path FROM worktree_output_settlements
       WHERE state = 'settled' AND outcome IN ('kept', 'released') LIMIT ?`,
    ).all(limit + 1);
    const results = new Set(
      [...folders, ...retained].flatMap(({ path }) =>
        typeof path === 'string' && path.length > 0 ? [path] : [],
      ),
    );
    return results.size > limit ? undefined : [...results];
  }

  /** Whoever any chat here was started by, each once. For the one look at start. */
  recordedSessionOwnerIds(): string[] {
    return this.db
      .prepare(
        `SELECT DISTINCT json_extract(payload, '$.metadata.userId') AS id
           FROM orchestration_events INDEXED BY idx_events_thread_owner_recency
          WHERE json_valid(payload)
            AND json_extract(payload, '$.metadata.userId') IS NOT NULL
            AND json_type(payload, '$.metadata.userId') = 'text'
            AND method IN ('session.started', 'session.configured')`,
      )
      .all()
      .map((row) => String((row as { id: unknown }).id));
  }

  /**
   * How many chats each paired device started, by device id; 0 for one that
   * only has work an agent handed on. For the one note at the first start.
   */
  recordedDeviceChats(): Map<string, number> {
    const prefix = 'human:device:';
    return new Map(
      [...this.recordedChatsByStarter()]
        .filter(([id]) => id.startsWith(prefix))
        .map(([id, chats]) => [id.slice(prefix.length), chats]),
    );
  }

  /** The same for everybody who started one, by the recorded id. */
  recordedChatsByStarter(): Map<string, number> {
    const rows = this.db
      .prepare(
        // Each chat's starter once first: a long chat is configured many times.
        `WITH own AS MATERIALIZED (
           SELECT DISTINCT thread_id,
                  json_extract(payload, '$.metadata.userId') AS id
             FROM orchestration_events INDEXED BY idx_events_thread_owner_recency
            WHERE json_valid(payload)
              AND json_extract(payload, '$.metadata.userId') IS NOT NULL
              AND json_type(payload, '$.metadata.userId') = 'text'
              AND method IN ('session.started', 'session.configured')
         )
         SELECT own.id AS id,
                COUNT(DISTINCT CASE WHEN own.thread_id NOT IN (
                  SELECT child_session_id FROM orchestration_session_parent_mentions
                   WHERE COALESCE(context_parent, legacy_parent, task_parent) IS NOT NULL
                ) THEN COALESCE(cs.conversation_id, own.thread_id) END) AS chats
           FROM own
           LEFT JOIN orchestration_conversation_sessions cs ON cs.session_id = own.thread_id
          GROUP BY own.id`,
      )
      .all() as { id: string; chats: number }[];
    return new Map(rows.map(({ id, chats }) => [id, Number(chats)]));
  }

  /** Scoped metadata candidates only. The grant reader checks each current lineage before admitting it. */
  *iterateOwnedActiveWorkCandidates(
    ownerId: string,
    projectId: string | undefined,
  ): Iterable<string> {
    const rows = this.cachedStatement(
      `SELECT DISTINCT thread_id FROM orchestration_events
        WHERE method IN ('session.started', 'session.configured')
          AND json_valid(payload)
          AND json_type(payload, '$.metadata.userId') = 'text'
          AND json_extract(payload, '$.metadata.userId') = ?
          AND (json_type(payload, '$.metadata.delegation') IS NULL
            OR json_extract(payload, '$.metadata.delegation.environmentKind') = 'current')
          AND json_extract(payload, '$.metadata.localProjectId')
            ${projectId === undefined ? 'IS NULL' : '= ?'}
        ORDER BY thread_id`,
    ).iterate(ownerId, ...(projectId === undefined ? [] : [projectId]));
    let exhausted = false;
    try {
      while (!exhausted) {
        const startedAt = beginSyncWork();
        let step: ReturnType<typeof rows.next>;
        try {
          step = rows.next();
        } finally {
          endSyncWork(
            'event-store.sqlite.iterateOwnedActiveWorkCandidates',
            startedAt,
            SQLITE_SLOW_STATEMENT_MS,
          );
        }
        exhausted = !!step.done;
        if (!step.done && typeof step.value.thread_id === 'string')
          yield step.value.thread_id;
      }
    } finally {
      if (!exhausted) rows.return?.();
    }
  }

  /** A past host start or full-access decision remains relevant after the current posture narrows. */
  hasHostAccessHistory(threadId: string): boolean {
    return (
      this.cachedStatement(
        `SELECT 1 FROM orchestration_events
        WHERE thread_id = ?
          AND method IN ('session.started', 'session.approval-mode-set', 'session.configured', 'turn.started')
          AND json_valid(payload)
          AND (
            (method = 'session.started'
              AND json_extract(payload, '$.metadata.stationConfinement') = 'host')
            OR (method = 'session.approval-mode-set'
              AND json_extract(payload, '$.approvalMode') = 'never')
            OR (method IN ('session.configured', 'turn.started')
              AND json_extract(payload, '$.metadata.approvalMode') = 'never')
          )
        LIMIT 1`,
      ).get(threadId) !== undefined
    );
  }

  /** Navigation reads indexed metadata without tools or files; later pages can omit the initial count. */
  readTurnDirectoryFacts(
    threadIds: readonly string[],
    options: {
      beforeGlobalSequence?: number;
      turnLimit: number;
      includeCount?: boolean;
    },
  ): {
    turns: Pick<
      TurnDigestFacts,
      | 'threadId'
      | 'turnId'
      | 'startedAt'
      | 'startSequence'
      | 'promptPrefix'
      | 'terminal'
    >[];
    totalTurns?: number;
    hasMore: boolean;
  } {
    const ids = [...new Set(threadIds)];
    if (ids.length > TURN_DIGEST_LINEAGE_MAX)
      throw new TurnDigestLineageTooLongError();
    if (
      !ids.length ||
      !Number.isInteger(options.turnLimit) ||
      options.turnLimit < 1 ||
      options.turnLimit > 100
    )
      throw new Error(
        'Turn directory requires a lineage and a limit between 1 and 100',
      );
    const startsWhere = `thread_id IN (${ids.map(() => '?').join(', ')}) AND method = 'turn.started'
      AND turn_id IS NOT NULL AND json_valid(payload) AND json_extract(payload, '$.inputKind') IS NULL`;
    const totalTurns =
      options.includeCount === false
        ? undefined
        : Number(
            (
              this.db
                .prepare(
                  `SELECT COUNT(*) AS total FROM orchestration_events WHERE ${startsWhere}`,
                )
                .get(...ids) as { total: number }
            ).total,
          );
    const starts = this.db
      .prepare(`
      SELECT thread_id, turn_id, created_at, global_sequence,
        substr(${spilledTextSql('$.prompt', 'orchestration_events.thread_id')}, 1, ${TURN_DIGEST_PROMPT_PREFIX_CHARS}) AS prompt,
        (SELECT json_object('method', terminal.method, 'finishReason', json_extract(terminal.payload, '$.finishReason'))
           FROM orchestration_events terminal
          WHERE terminal.thread_id = orchestration_events.thread_id AND terminal.turn_id = orchestration_events.turn_id
            AND terminal.method IN ('turn.completed', 'turn.aborted', 'runtime.error') AND json_valid(terminal.payload)
          ORDER BY terminal.sequence DESC LIMIT 1) AS terminal_json
      FROM orchestration_events WHERE ${startsWhere} AND global_sequence < ?
      ORDER BY global_sequence DESC LIMIT ?
    `)
      .all(
        ...ids,
        options.beforeGlobalSequence ?? Number.MAX_SAFE_INTEGER,
        options.turnLimit + 1,
      ) as {
      thread_id: string;
      turn_id: string;
      created_at: string;
      global_sequence: number;
      prompt: unknown;
      terminal_json: string | null;
    }[];
    return {
      totalTurns,
      hasMore: starts.length > options.turnLimit,
      turns: starts.slice(0, options.turnLimit).map((start) => ({
        threadId: start.thread_id,
        turnId: start.turn_id,
        startedAt: start.created_at,
        startSequence: start.global_sequence,
        ...(typeof start.prompt === 'string'
          ? { promptPrefix: start.prompt }
          : {}),
        ...(start.terminal_json
          ? {
              terminal: JSON.parse(start.terminal_json) as NonNullable<
                TurnDigestFacts['terminal']
              >,
            }
          : {}),
      })),
    };
  }

  /**
   * How many distinct files one turn changed, counted as the turn digest
   * counts them. `undefined` when the engine reported no tool kinds for the
   * turn, or a change without its file: that is not known, which is not the
   * same as none.
   */
  readTurnFilesChanged(threadId: string, turnId: string): number | undefined {
    const total = (sql: string) =>
      Number(
        (this.db.prepare(sql).get(threadId, turnId) as { total: number }).total,
      );
    if (total(TURN_TOOL_KINDS_SQL) === 0) return undefined;
    if (total(TURN_UNNAMED_CHANGES_SQL) > 0) return undefined;
    return total(TURN_FILE_COUNT_SQL);
  }

  /**
   * station#3413 (`get_session_digest`): the recorded facts of a window of a
   * conversation's turns, newest first, selected and aggregated in SQLite so
   * the digest never replays a transcript or reads a tool's (unbounded)
   * output. Every fact is a column of an event Station already wrote:
   *
   * - the turn: its `turn.started` (a steer's `inputKind` is not a turn),
   *   with the first {@link TURN_DIGEST_PROMPT_PREFIX_CHARS} characters of its
   *   prompt;
   * - its outcome: its LAST terminal event (`turn.completed`, `turn.aborted`
   *   or `runtime.error`), `finishReason` included;
   * - tool use: a count of `tool.started` per tool name;
   * - files: the path argument of a call whose own `tool.completed` reported
   *   an `edit`, `delete` or `move` kind and succeeded. A path nothing
   *   reported is not guessed from a tool's name;
   * - pull requests: the `pull-request` rows in `orchestration_declared_outputs`
   *   for the turn.
   *
   * `beforeGlobalSequence` pages older: it is the `startSequence` of the oldest
   * turn of the previous page. One turn past `turnLimit` is read to say
   * whether older turns remain.
   */
  readTurnDigestFacts(
    threadIds: readonly string[],
    options: { beforeGlobalSequence?: number; turnLimit: number },
  ): {
    turns: TurnDigestFacts[];
    hasMore: boolean;
    totalTurns: number;
    /** When the first turn newer than the newest returned began, if any. */
    newerTurnStartedAt?: string;
  } {
    const ids = [...new Set(threadIds)];
    if (ids.length > TURN_DIGEST_LINEAGE_MAX)
      throw new TurnDigestLineageTooLongError();
    if (ids.length === 0) throw new Error('Turn digest lineage is invalid');
    if (
      !Number.isInteger(options.turnLimit) ||
      options.turnLimit < 1 ||
      options.turnLimit > 100
    )
      throw new Error('Turn digest limit must be between 1 and 100');
    const placeholders = ids.map(() => '?').join(', ');
    const isTurnStart = `thread_id IN (${placeholders}) AND method = 'turn.started'
      AND turn_id IS NOT NULL AND json_valid(payload)
      AND json_extract(payload, '$.inputKind') IS NULL`;
    const totalTurns = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS total FROM orchestration_events WHERE ${isTurnStart}`,
          )
          .get(...ids) as { total: number }
      ).total,
    );
    const starts = this.db
      .prepare(
        `SELECT thread_id, turn_id, created_at, global_sequence,
                substr(${spilledTextSql('$.prompt', 'orchestration_events.thread_id')}, 1, ${TURN_DIGEST_PROMPT_PREFIX_CHARS}) AS prompt,
                json_extract(payload, '$.metadata.trigger') AS turn_trigger,
                json_extract(payload, '$.invocationId') AS invocation_id,
                json_quote(json_extract(payload, '$.clientOrigin.sender')) AS sender_json
           FROM orchestration_events
          WHERE ${isTurnStart} AND global_sequence < ?
          ORDER BY global_sequence DESC LIMIT ?`,
      )
      .all(
        ...ids,
        options.beforeGlobalSequence ?? Number.MAX_SAFE_INTEGER,
        options.turnLimit + 1,
      ) as Array<{
      thread_id: string;
      turn_id: string;
      created_at: string;
      global_sequence: number;
      prompt: unknown;
      turn_trigger: unknown;
      sender_json: string | null;
    }>;
    const selected = starts.slice(0, options.turnLimit);
    const terminal = this.db.prepare(
      `SELECT method, json_extract(payload, '$.finishReason') AS finish_reason
         FROM orchestration_events
        WHERE thread_id = ? AND turn_id = ? AND json_valid(payload)
          AND method IN ('turn.completed', 'turn.aborted', 'runtime.error')
        ORDER BY sequence DESC LIMIT 1`,
    );
    const tools = this.db.prepare(
      `SELECT json_extract(payload, '$.toolName') AS tool_name, COUNT(*) AS calls
         FROM orchestration_events
        WHERE thread_id = ? AND turn_id = ? AND method = 'tool.started'
          AND json_valid(payload)
        GROUP BY tool_name ORDER BY calls DESC, tool_name ASC`,
    );
    const kinded = this.db.prepare(TURN_TOOL_KINDS_SQL);
    const fileCount = this.db.prepare(TURN_FILE_COUNT_SQL);
    const fileList = this.db.prepare(
      `${TURN_FILES_SQL} SELECT path FROM files
        GROUP BY path ORDER BY MIN(sequence) ASC LIMIT ${TURN_DIGEST_FILES_READ}`,
    );
    const pullRequests = this.db.prepare(
      `SELECT descriptor FROM orchestration_declared_outputs
        WHERE thread_id = ? AND turn_id = ? AND json_valid(descriptor)
          AND json_extract(descriptor, '$.kind') = 'pull-request'
        ORDER BY declared_at ASC, declaration_id ASC LIMIT ${TURN_DIGEST_PULL_REQUESTS_READ}`,
    );
    const turns = selected.map((start): TurnDigestFacts => {
      const end = terminal.get(start.thread_id, start.turn_id) as
        | { method: string; finish_reason: unknown }
        | undefined;
      const files = fileCount.get(start.thread_id, start.turn_id) as {
        total: number;
      };
      const declared: unknown[] = [];
      for (const row of pullRequests.all(
        start.thread_id,
        start.turn_id,
      ) as Array<{
        descriptor: string;
      }>) {
        try {
          declared.push(JSON.parse(row.descriptor));
        } catch {
          // json_valid held in SQL; a row that still fails to parse is skipped.
        }
      }
      const sender = start.sender_json
        ? clientOriginSender({ sender: JSON.parse(start.sender_json) })
        : undefined;
      return {
        ...(sender ? { sender } : {}),
        threadId: start.thread_id,
        turnId: start.turn_id,
        startedAt: start.created_at,
        startSequence: Number(start.global_sequence),
        ...(typeof start.prompt === 'string'
          ? { promptPrefix: start.prompt }
          : {}),
        ...(start.turn_trigger === PROVIDER_TURN_TRIGGER
          ? { providerTriggered: true as const }
          : {}),
        ...(end
          ? {
              terminal: {
                method: end.method as TurnDigestTerminalMethod,
                ...(typeof end.finish_reason === 'string'
                  ? { finishReason: end.finish_reason }
                  : {}),
              },
            }
          : {}),
        toolCalls: (
          tools.all(start.thread_id, start.turn_id) as Array<{
            tool_name: unknown;
            calls: number;
          }>
        ).map((row) => ({
          toolName:
            typeof row.tool_name === 'string' ? row.tool_name : '(unnamed)',
          calls: Number(row.calls),
        })),
        toolKindsReported:
          Number(
            (kinded.get(start.thread_id, start.turn_id) as { total: number })
              .total,
          ) > 0,
        filesTotal: Number(files.total),
        files: (
          fileList.all(start.thread_id, start.turn_id) as Array<{
            path: string;
          }>
        ).map((row) => row.path),
        declaredPullRequests: declared,
      };
    });
    // The newest returned turn ran until the next one began (a child started
    // meanwhile belongs to it).
    const newer = selected[0]
      ? (this.db
          .prepare(
            `SELECT created_at FROM orchestration_events WHERE ${isTurnStart}
                AND global_sequence > ? ORDER BY global_sequence ASC LIMIT 1`,
          )
          .get(...ids, selected[0].global_sequence) as
          | { created_at: string }
          | undefined)
      : undefined;
    return {
      turns,
      hasMore: starts.length > options.turnLimit,
      totalTurns,
      ...(newer ? { newerTurnStartedAt: newer.created_at } : {}),
    };
  }

  /**
   * Bounded authoritative usage observations.  This is intentionally an
   * event query, rather than a `readSessions()` loop followed by transcript
   * hydration: owner/tenant, method, observation window and continuation all
   * belong to SQLite's indexed selection boundary.
   */
  listUsageReceiptEvents(options: {
    /** The owners whose usage the caller may read; never empty. */
    ownerUserIds: readonly string[];
    tenantId?: string;
    from: string;
    to: string;
    after?: { observedAt: string; eventId: string };
    limit: number;
    filter?: UsageReceiptFilter;
  }): UsageReceiptEventRow[] {
    const filter = options.filter ?? {};
    const rows = this.db
      .prepare(usageReceiptEventsSql(options.ownerUserIds.length, filter))
      .all(
        `${options.from}T00:00:00.000Z`,
        `${options.to}T23:59:59.999Z`,
        ...options.ownerUserIds,
        options.tenantId ?? null,
        options.tenantId ?? null,
        filter.provider ?? null,
        filter.provider ?? null,
        options.after?.observedAt ?? null,
        options.after?.observedAt ?? null,
        options.after?.observedAt ?? null,
        options.after?.eventId ?? null,
        // Candidate-thread placeholders, then the exact attribution ones,
        // in the order `usageReceiptEventsSql` writes them.
        ...connectionFilterValues(filter),
        ...connectionFilterValues(filter),
        options.limit + 1,
      ) as Array<{ provider: string; thread_id: string }>;
    const costSegments = this.cumulativeCostSegmentsFor(
      rows
        .filter(
          (row) =>
            providerCostScope(row.provider) === 'engine-process-cumulative',
        )
        .map((row) => row.thread_id),
    );
    return rows.map((row) => this.mapUsageReceiptEventRow(row, costSegments));
  }

  private mapUsageReceiptEventRow(
    row: any,
    costSegments: ReadonlyMap<string, string>,
  ): UsageReceiptEventRow {
    const costSegment = costSegments.get(row.id);
    const accountKey: unknown =
      typeof row.credential_profile_json === 'string'
        ? JSON.parse(row.credential_profile_json)
        : undefined;
    const assignment: {
      id: string | null;
      name: string | null;
      sequence: number;
    } | null = row.agent_attribution ? JSON.parse(row.agent_attribution) : null;
    let agentId = assignment?.id;
    if (agentId) {
      try {
        agentId = publicAgentIdFromRuntimeKey(agentId);
      } catch {
        // Legacy IDs outside the public grammar still identify their usage.
      }
    }
    return {
      event: this.mapEventRow(row),
      conversationId: row.conversation_id,
      ...(typeof row.task_id === 'string' ? { taskId: row.task_id } : {}),
      ...(agentId ? { agentId } : {}),
      ...(agentId && assignment?.name
        ? {
            agentName: assignment.name,
            agentNameSourceSequence: assignment.sequence,
          }
        : {}),
      ...(typeof row.project_slug === 'string' && row.project_slug
        ? { projectSlug: row.project_slug }
        : {}),
      ...(typeof row.model === 'string' ? { model: row.model } : {}),
      ...(typeof accountKey === 'string' ? { accountKey } : {}),
      ...(typeof row.connection_id === 'string' && row.connection_id
        ? { connectionId: row.connection_id }
        : {}),
      ...(typeof row.model_connection_id === 'string' && row.model_connection_id
        ? { modelConnectionId: row.model_connection_id }
        : {}),
      ...(costSegment !== undefined ? { costSegment } : {}),
    };
  }

  /**
   * Committed-order selection for paged canonical usage, distinct from
   * interactive rollups. `terminalOutcomes` is set only by the export reader
   * for a grant whose current consent is exactly `terminal-outcomes/v1`; it
   * adds canonical turn terminals to the same ordered, owner/tenant-joined
   * page so one high water and cursor cover both fact kinds.
   */
  readUsageReceiptExportPage(options: {
    ownerUserIds: readonly string[];
    tenantId?: string;
    from: string;
    to: string;
    after: number;
    highWater?: number;
    streamEpoch?: string;
    sourceRevision?: number;
    limit: number;
    terminalOutcomes?: boolean;
  }): {
    streamEpoch: string;
    sourceRevision: number;
    highWater: number;
    rows: Array<
      | { globalSequence: number; usage: UsageReceiptEventRow }
      | { globalSequence: number; terminal: UsageTerminalFact }
    >;
    hasMore: boolean;
  } {
    if (
      !Number.isSafeInteger(options.after) ||
      options.after < 0 ||
      !Number.isSafeInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > 100 ||
      (options.highWater !== undefined &&
        (!Number.isSafeInteger(options.highWater) ||
          options.highWater < options.after))
    )
      throw new Error('Invalid usage export bounds');
    const owners = usageOwnerPlaceholders(options.ownerUserIds);
    this.db.exec('BEGIN');
    try {
      const streamEpoch = this.usageExportEpoch();
      const sourceRevision = this.usageExportRevision();
      const head = this.headGlobalSequence();
      const highWater = options.highWater ?? head;
      if (
        (options.streamEpoch !== undefined &&
          options.streamEpoch !== streamEpoch) ||
        highWater > head ||
        (options.sourceRevision !== undefined &&
          options.sourceRevision !== sourceRevision)
      )
        throw new Error('Usage export source changed');
      const rows = this.db
        .prepare(
          `${USAGE_RECEIPT_EVENT_SELECT}
           FROM orchestration_events e
           INNER JOIN orchestration_conversation_history h ON h.thread_id = e.thread_id
           LEFT JOIN orchestration_conversation_sessions cs ON cs.session_id = e.thread_id
          WHERE (e.method = 'token-usage.updated'${
            options.terminalOutcomes
              ? ` OR ${CANONICAL_TERMINAL_EVENT_SQL}`
              : ''
          })
            AND e.global_sequence > ? AND e.global_sequence <= ?
            AND e.observed_at >= ? AND e.observed_at <= ?
            AND h.owner_user_id IN (${owners})
            AND ((? IS NULL AND h.tenant_id IS NULL) OR h.tenant_id = ?)
          ORDER BY e.global_sequence ASC LIMIT ?`,
        )
        .all(
          options.after,
          highWater,
          `${options.from}T00:00:00.000Z`,
          `${options.to}T23:59:59.999Z`,
          ...options.ownerUserIds,
          options.tenantId ?? null,
          options.tenantId ?? null,
          options.limit + 1,
        ) as Array<Record<string, unknown>>;
      const selected = rows.slice(0, options.limit);
      const cumulativeThreads = selected
        .filter(
          (row) =>
            row.method === 'token-usage.updated' &&
            typeof row.provider === 'string' &&
            providerCostScope(row.provider) === 'engine-process-cumulative',
        )
        .map((row) => {
          if (typeof row.thread_id !== 'string')
            throw new Error('Invalid usage export thread');
          return row.thread_id;
        });
      const segments = this.cumulativeCostSegmentsFor(cumulativeThreads, 1000);
      const page = selected.map((row) => {
        if (
          typeof row.global_sequence !== 'number' ||
          !Number.isSafeInteger(row.global_sequence)
        )
          throw new Error('Invalid usage export sequence');
        if (row.method !== 'token-usage.updated')
          return {
            globalSequence: row.global_sequence,
            terminal: usageTerminalFact(this.mapEventRow(row, false)),
          };
        return {
          globalSequence: row.global_sequence,
          usage: this.mapUsageReceiptEventRow(row, segments),
        };
      });
      this.db.exec('COMMIT');
      return {
        streamEpoch,
        sourceRevision,
        highWater,
        rows: page,
        hasMore: rows.length > options.limit,
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Every usage observation of the given session threads, in observation
   * order, with the same receipt facts {@link listUsageReceiptEvents} joins.
   * Not windowed: a usage tree covers the conversation's whole life. Reads at
   * most `limit` rows; the caller passes its bound plus one so a tree past its
   * bound is refused rather than silently cut. Authorization is the caller's:
   * it passes only threads the reader may read.
   */
  listUsageReceiptEventsForThreads(
    threadIds: readonly string[],
    limit: number,
  ): UsageReceiptEventRow[] {
    const unique = [...new Set(threadIds)];
    if (unique.length === 0 || limit < 1) return [];
    const rows: UsageReceiptEventRow[] = [];
    // Segments replay each thread's whole history, not just the rows read.
    const costSegments = this.cumulativeCostSegmentsFor(unique);
    for (
      let offset = 0;
      offset < unique.length && rows.length < limit;
      offset += EVENT_STORE_BATCH_CHUNK_SIZE
    ) {
      const chunk = unique.slice(offset, offset + EVENT_STORE_BATCH_CHUNK_SIZE);
      const found = this.db
        .prepare(
          `${USAGE_RECEIPT_EVENT_SELECT}
           FROM orchestration_events e
           INNER JOIN orchestration_conversation_history h ON h.thread_id = e.thread_id
           LEFT JOIN orchestration_conversation_sessions cs ON cs.session_id = e.thread_id
          WHERE e.method = 'token-usage.updated'
            AND e.thread_id IN (${chunk.map(() => '?').join(', ')})
          ORDER BY e.global_sequence ASC
          LIMIT ?`,
        )
        .all(...chunk, limit - rows.length) as unknown[];
      for (const row of found)
        rows.push(this.mapUsageReceiptEventRow(row, costSegments));
    }
    return rows;
  }

  /**
   * Sessions that name one of `parentIds` as the conversation that launched
   * them, and how:
   *
   * - `delegation-context`: the delegation context Station stamped at launch
   *   (`metadata.delegation.parentConversationId`), or the copy a
   *   paired-Station dispatch record keeps (`metadata.parentConversationId`).
   *   For an agent's station-control call Station derives it from the calling
   *   session's own record; for a direct request it is the requester's claim.
   * - `parent-task-id`: only `metadata.parentTaskId`, which a delegation
   *   request may set itself. Used only when there is no delegation context.
   *
   * `stationDerived` (#3323) is true only when a `session.started` row of the
   * session names that same parent AND carries the dispatch route's
   * provenance stamp saying Station derived the context from the calling
   * session or its own runtime attested it. The stamp is a reserved key a
   * caller can never set, so a request's bare claim never reads as derived.
   *
   * Per-source-event mentions are indexed at append and backfilled on open.
   * Aggregate only events matching this chunk, preserving the scan's context
   * precedence, MAX selection and first matching sequence. This is naming
   * evidence, never cascade authority. Reads one candidate past
   * `limit` per chunk of parents and reports `truncated` when a chunk has
   * more than `limit`, so the caller can refuse rather than read a cut list.
   */
  listSessionsNamingParents(
    parentIds: readonly string[],
    limit: number,
  ): {
    sessions: SessionNamingParent[];
    truncated: boolean;
  } {
    const unique = [...new Set(parentIds)];
    const result: SessionNamingParent[] = [];
    let truncated = false;
    if (unique.length === 0 || limit < 1)
      return { sessions: result, truncated };
    const seen = new Set<string>();
    for (
      let offset = 0;
      offset < unique.length;
      offset += EVENT_STORE_BATCH_CHUNK_SIZE
    ) {
      const chunk = unique.slice(offset, offset + EVENT_STORE_BATCH_CHUNK_SIZE);
      const list = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(
          `SELECT child_session_id AS thread_id,
                  MAX(COALESCE(context_parent, legacy_parent)) AS verified_parent,
                  MAX(task_parent) AS claimed_parent,
                  MAX(CASE
                    WHEN source_method = 'session.started'
                     AND start_provenance IN ('caller-derived', 'runtime-attested')
                    THEN COALESCE(context_parent, legacy_parent)
                  END) AS derived_parent,
                  MIN(global_sequence) AS first_sequence
             FROM orchestration_session_parent_mentions
            WHERE context_parent IN (${list})
               OR legacy_parent IN (${list})
               OR task_parent IN (${list})
            GROUP BY child_session_id
            ORDER BY first_sequence ASC
            LIMIT ?`,
        )
        .all(...chunk, ...chunk, ...chunk, limit + 1) as Array<{
        thread_id: string;
        verified_parent: unknown;
        claimed_parent: unknown;
        derived_parent: unknown;
      }>;
      // One row past the bound proves there is more than it allows.
      if (rows.length > limit) truncated = true;
      const named = new Set(chunk);
      for (const row of rows) {
        // Matched by another chunk's parents already.
        if (seen.has(row.thread_id)) continue;
        // A delegation context decides; a parent task id counts only when
        // there is none.
        const verified =
          typeof row.verified_parent === 'string'
            ? row.verified_parent
            : undefined;
        const claimed =
          typeof row.claimed_parent === 'string'
            ? row.claimed_parent
            : undefined;
        if (verified !== undefined) {
          // Pushed by the chunk that names the verified parent, if any.
          if (named.has(verified)) {
            seen.add(row.thread_id);
            result.push({
              threadId: row.thread_id,
              parentId: verified,
              binding: 'delegation-context',
              stationDerived: row.derived_parent === verified,
            });
          }
          continue;
        }
        if (claimed !== undefined && named.has(claimed)) {
          seen.add(row.thread_id);
          result.push({
            threadId: row.thread_id,
            parentId: claimed,
            binding: 'parent-task-id',
            stationDerived: false,
          });
        }
      }
    }
    return { sessions: result, truncated };
  }

  /**
   * Event id -> `CumulativeCostSegments` key for every cumulative cost figure
   * in the given threads, replayed over each thread's whole history (not the
   * receipt window) through the same derivation `foldUsageEvents` uses, so a
   * receipt rollup and the session total agree on which figures supersede
   * which (station#3320). Reads only `session.started` and cost-bearing
   * usage rows of threads the caller has already selected under its owner
   * and tenant bounds.
   */
  private cumulativeCostSegmentsFor(
    threadIds: readonly string[],
    maximumEvidenceRows?: number,
  ): Map<string, string> {
    const segments = new Map<string, string>();
    let remainingEvidenceRows = maximumEvidenceRows;
    if (maximumEvidenceRows !== undefined) {
      let evidenceRows = 0;
      for (const threadId of new Set(threadIds)) {
        for (const method of ['session.started', 'token-usage.updated']) {
          // The covering index counts only segment evidence, without reading
          // unrelated terminal/tool payloads or scanning an unbounded history.
          evidenceRows += this.db
            .prepare(
              'SELECT sequence FROM orchestration_events INDEXED BY idx_events_history_projection WHERE thread_id = ? AND method = ? LIMIT ?',
            )
            .all(
              threadId,
              method,
              maximumEvidenceRows - evidenceRows + 1,
            ).length;
          if (evidenceRows > maximumEvidenceRows)
            throw new Error(
              'Cumulative usage projection exceeds its evidence budget',
            );
        }
      }
    }
    // Chunks partition by THREAD, never inside one, so every thread's whole
    // history still replays through one segmenter in sequence order.
    for (const chunk of this.chunkArray(
      [...new Set(threadIds)],
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      const evidence = this.db
        .prepare(
          `SELECT id, thread_id, provider, method,
                  CASE WHEN method = 'session.started'
                        AND json_type(payload, '$.metadata.${NATIVE_SESSION_RESUMED_METADATA_KEY}') = 'true'
                       THEN 1 ELSE 0 END AS resumed,
                  CASE WHEN method = 'token-usage.updated'
                       THEN json_extract(payload, '$.reportedCostUsd') END AS cost
             FROM orchestration_events INDEXED BY idx_events_history_projection
            WHERE thread_id IN (${chunk.map(() => '?').join(', ')})
              AND method IN ('session.started', 'token-usage.updated')
              AND json_valid(payload)
              AND (method = 'session.started'
                OR json_type(payload, '$.reportedCostUsd') IN ('integer', 'real'))
            ORDER BY thread_id, sequence ${remainingEvidenceRows === undefined ? '' : 'LIMIT ?'}`,
        )
        .all(
          ...chunk,
          ...(remainingEvidenceRows === undefined
            ? []
            : [remainingEvidenceRows + 1]),
        ) as Array<{
        id: string;
        thread_id: string;
        provider: string;
        method: string;
        resumed: number;
        cost: unknown;
      }>;
      if (remainingEvidenceRows !== undefined) {
        if (evidence.length > remainingEvidenceRows)
          throw new Error(
            'Cumulative usage projection exceeds its evidence budget',
          );
        remainingEvidenceRows -= evidence.length;
      }
      let thread: string | undefined;
      let segmenter = new CumulativeCostSegments();
      for (const row of evidence) {
        if (row.thread_id !== thread) {
          thread = row.thread_id;
          segmenter = new CumulativeCostSegments();
        }
        if (row.method === 'session.started') {
          segmenter.sessionStarted(row.resumed === 1);
        } else if (
          providerCostScope(row.provider) === 'engine-process-cumulative' &&
          isUsableCost(row.cost)
        ) {
          segments.set(row.id, segmenter.observe(row.cost));
        }
      }
    }
    return segments;
  }

  /**
   * Coverage evidence is selected by the same owner/tenant/window predicate
   * as receipt rows.  Do not discover it by replaying all session logs: that
   * would make an analytics read unbounded and could cross a hosted tenant.
   */
  listUsageCoverageEvents(options: {
    /** The same owner set as {@link listUsageReceiptEvents}. */
    ownerUserIds: readonly string[];
    tenantId?: string;
    from: string;
    to: string;
  }): PersistedRuntimeEvent[] {
    const owners = usageOwnerPlaceholders(options.ownerUserIds);
    const rows = this.db
      .prepare(
        `SELECT e.id, e.provider, e.thread_id, e.turn_id, e.method, e.payload,
                e.created_at, e.observed_at, e.sequence, e.global_sequence
           FROM orchestration_events e
           INNER JOIN orchestration_conversation_history h ON h.thread_id = e.thread_id
          WHERE e.method IN ('turn.completed', 'turn.aborted', 'token-usage.updated', 'session.configured')
            AND e.observed_at >= ? AND e.observed_at <= ?
            AND h.owner_user_id IN (${owners})
            AND (? IS NULL OR h.tenant_id = ?)
          ORDER BY e.observed_at ASC, e.id ASC
          LIMIT 1001`,
      )
      .all(
        `${options.from}T00:00:00.000Z`,
        `${options.to}T23:59:59.999Z`,
        ...options.ownerUserIds,
        options.tenantId ?? null,
        options.tenantId ?? null,
      );
    return rows.map((row) => this.mapEventRow(row));
  }

  /** Live-only fold input. Replay must use `readTurnProvenance` instead. */
  listEventsForTurn(
    threadId: string,
    turnId: string,
    limit?: number,
  ): PersistedRuntimeEvent[] {
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new Error('turn event limit must be a positive integer');
    }
    return this.retention
      .read(threadId, (db) =>
        db
          .prepare(
            `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
         FROM orchestration_events WHERE thread_id = ? AND turn_id = ?
         ORDER BY sequence ASC${limit === undefined ? '' : ' LIMIT ?'}`,
          )
          .all(threadId, turnId, ...(limit === undefined ? [] : [limit])),
      )
      .map((row) => this.mapEventRow(row));
  }

  /**
   * Exact Basis turn window.  This is deliberately a different read from the
   * live fold: it never selects `payload`, never invokes mapEventRow, and has
   * no attachment-blob path.  The `(thread_id, turn_id, sequence)` index
   * (`idx_events_thread_turn_sequence`) supplies both predicate and order.
   */
  listBasisEventsForTurn(
    threadId: string,
    turnId: string,
  ): SessionBasisTurnDescriptorWindow {
    if (
      !hasBoundedDescriptorText(
        threadId,
        MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES,
      ) ||
      !hasBoundedDescriptorText(turnId, MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES)
    )
      return { status: 'corrupt' };
    const preflight = this.db
      .prepare(
        `SELECT id
           FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
          WHERE thread_id = ? AND turn_id = ?
          ORDER BY sequence ASC
          LIMIT ?`,
      )
      .all(threadId, turnId, MAX_BASIS_DESCRIPTOR_ROWS + 1);
    if (preflight.length > MAX_BASIS_DESCRIPTOR_ROWS)
      return { status: 'over-budget' };
    const rows = this.db
      .prepare(
        `WITH candidate AS (
         SELECT e.id, e.thread_id, e.turn_id, e.method, e.sequence, e.created_at, e.payload
           FROM orchestration_events e INDEXED BY idx_events_thread_turn_sequence
          WHERE e.thread_id = ? AND e.turn_id = ?
          ORDER BY e.sequence ASC
          LIMIT ?
       ), facts AS (
         SELECT c.id, c.thread_id, c.turn_id, c.method, c.sequence, c.created_at,
                json_valid(payload) AS valid_json,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.finishReason') END AS finish_type,
                CASE WHEN json_valid(payload) AND json_type(payload, '$.finishReason') = 'text'
                       AND length(CAST(json_extract(payload, '$.finishReason') AS BLOB)) <= ?
                     THEN json_extract(payload, '$.finishReason') END AS finish_reason,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.delta') END AS delta_type,
                CASE WHEN c.method = 'content.text-delta' AND json_valid(payload) AND json_type(payload, '$.delta') = 'text'
                       AND length(CAST(json_extract(payload, '$.delta') AS BLOB)) BETWEEN 1 AND ? THEN 1 ELSE 0 END AS text_delta,
                CASE WHEN c.method = 'turn.completed' AND json_valid(payload) THEN ${spilledTypeSql('$.outputText')} END AS output_text_type,
                CASE WHEN c.method = 'turn.completed' AND json_valid(payload) AND ${spilledTypeSql('$.outputText')} = 'text'
                       AND length(CAST(${spilledTextSql('$.outputText', 'c.thread_id')} AS BLOB)) BETWEEN 1 AND ? THEN 1 ELSE 0 END AS output_text,
                CASE WHEN c.method = 'turn.completed' AND json_valid(payload) AND ${spilledTypeSql('$.outputText')} = 'text'
                       THEN length(CAST(${spilledTextSql('$.outputText', 'c.thread_id')} AS BLOB)) ELSE 0 END AS output_text_bytes,
                CASE WHEN json_valid(payload) THEN ${spilledTypeSql('$.prompt')} END AS prompt_type,
                CASE WHEN json_valid(payload) AND ${spilledTypeSql('$.prompt')} = 'text'
                       AND length(CAST(${spilledTextSql('$.prompt', 'c.thread_id')} AS BLOB)) <= ?
                     THEN ${spilledTextSql('$.prompt', 'c.thread_id')} END AS prompt,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.inputKind') END AS input_kind_type,
                CASE WHEN json_valid(payload) AND json_type(payload, '$.inputKind') = 'text'
                       AND length(CAST(json_extract(payload, '$.inputKind') AS BLOB)) <= ?
                     THEN json_extract(payload, '$.inputKind') END AS input_kind,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.attachments') END AS attachments_type,
                CASE WHEN c.method = 'turn.started' AND json_valid(payload)
                       AND json_extract(payload, '$.metadata.trigger') = ?
                     THEN 1 ELSE 0 END AS provider_trigger,
                a.key AS attachment_key,
                CASE WHEN a.key IS NULL THEN NULL ELSE json_type(a.value) END AS attachment_type,
                CASE WHEN a.key IS NULL THEN NULL ELSE json_extract(a.value, '$.kind') END AS attachment_kind,
                CASE WHEN a.key IS NULL THEN NULL WHEN json_type(a.value, '$.name') = 'text'
                       AND length(CAST(json_extract(a.value, '$.name') AS BLOB)) <= ? THEN json_extract(a.value, '$.name') END AS attachment_name,
                CASE WHEN a.key IS NULL THEN NULL WHEN json_type(a.value, '$.mimeType') = 'text'
                       AND length(CAST(json_extract(a.value, '$.mimeType') AS BLOB)) <= ? THEN json_extract(a.value, '$.mimeType') END AS attachment_mime,
                CASE WHEN a.key IS NULL THEN NULL ELSE json_extract(a.value, '$.size') END AS attachment_size,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.toolCallId') END AS tool_call_type,
                CASE WHEN json_valid(payload) AND json_type(payload, '$.toolCallId') = 'text'
                       AND length(CAST(json_extract(payload, '$.toolCallId') AS BLOB)) <= ? THEN json_extract(payload, '$.toolCallId') END AS tool_call_id,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.toolName') END AS tool_name_type,
                CASE WHEN json_valid(payload) AND json_type(payload, '$.toolName') = 'text'
                       AND length(CAST(json_extract(payload, '$.toolName') AS BLOB)) <= ? THEN json_extract(payload, '$.toolName') END AS tool_name,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.status') END AS tool_status_type,
                CASE WHEN json_valid(payload) AND json_type(payload, '$.status') = 'text'
                       AND length(CAST(json_extract(payload, '$.status') AS BLOB)) <= ? THEN json_extract(payload, '$.status') END AS tool_status,
                CASE WHEN json_valid(payload) THEN ${spilledTypeSql('$.output')} END AS output_type,
                CASE WHEN json_valid(payload) AND ${spilledTypeSql('$.output')} = 'text'
                       AND length(CAST(${spilledTextSql('$.output', 'c.thread_id')} AS BLOB)) <= ?
                     THEN ${spilledTextSql('$.output', 'c.thread_id')} END AS tool_output,
                CASE WHEN json_valid(payload) THEN ${spilledTypeSql('$.error')} END AS error_type,
                CASE WHEN json_valid(payload) AND ${spilledTypeSql('$.error')} = 'text'
                       AND length(CAST(${spilledTextSql('$.error', 'c.thread_id')} AS BLOB)) <= ?
                     THEN ${spilledTextSql('$.error', 'c.thread_id')} END AS tool_error,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.policyDenied') END AS denied_type,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.policyDenied') END AS denied
           FROM candidate c
           LEFT JOIN json_each(CASE WHEN json_valid(c.payload) THEN c.payload ELSE '[]' END, '$.attachments') a
             ON c.method = 'turn.started' AND CAST(a.key AS INTEGER) <= ?
       )
       SELECT * FROM facts`,
      )
      .all(
        threadId,
        turnId,
        MAX_BASIS_DESCRIPTOR_ROWS,
        MAX_BASIS_FINISH_REASON_BYTES,
        MAX_BASIS_PROMPT_BYTES,
        MAX_BASIS_OUTPUT_TEXT_BYTES,
        MAX_BASIS_PROMPT_BYTES,
        MAX_BASIS_INPUT_KIND_BYTES,
        PROVIDER_TURN_TRIGGER,
        MAX_BASIS_ATTACHMENT_NAME_BYTES,
        MAX_BASIS_ATTACHMENT_MIME_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_LABEL_BYTES,
        MAX_BASIS_STATUS_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_OUTPUT_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_OUTPUT_BYTES,
        CHAT_ATTACHMENT_MAX_COUNT,
      );
    if (measuredBasisDescriptorBytes(rows) > MAX_BASIS_DESCRIPTOR_BYTES)
      return { status: 'over-budget' };
    if (rows.some((row) => row.valid_json !== 1)) return { status: 'corrupt' };
    const events = new Map<string, SessionBasisTurnDescriptorEvent>();
    for (const row of rows) {
      if (
        typeof row.id !== 'string' ||
        !hasBoundedDescriptorText(
          row.id,
          MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES,
        ) ||
        row.thread_id !== threadId ||
        row.turn_id !== turnId ||
        typeof row.method !== 'string' ||
        typeof row.created_at !== 'string' ||
        typeof row.sequence !== 'number' ||
        !Number.isSafeInteger(row.sequence)
      )
        return { status: 'corrupt' };
      let event = events.get(row.id);
      if (!event) {
        event = {
          eventId: row.id,
          threadId,
          turnId,
          method: row.method,
          sequence: row.sequence,
          observedAt: row.created_at,
        };
        if (
          row.finish_type !== null &&
          (row.finish_type !== 'text' || typeof row.finish_reason !== 'string')
        )
          return { status: 'corrupt' };
        if (typeof row.finish_reason === 'string')
          event.finishReason = row.finish_reason;
        if (row.method === 'content.text-delta') {
          if (row.delta_type !== 'text' || row.text_delta !== 1)
            return { status: 'corrupt' };
          event.textDelta = true;
        }
        if (row.method === 'turn.completed') {
          if (
            row.output_text_type !== null &&
            (row.output_text_type !== 'text' || row.output_text !== 1)
          )
            return { status: 'corrupt' };
          if (row.output_text === 1) event.outputText = true;
        }
        if (row.method === 'turn.started') {
          if (row.attachments_type !== null && row.attachments_type !== 'array')
            return { status: 'corrupt' };
          if (row.prompt_type !== null && row.prompt_type !== 'text')
            return { status: 'corrupt' };
          if (row.prompt_type === 'text' && typeof row.prompt !== 'string')
            return { status: 'corrupt' };
          if (
            row.input_kind_type !== null &&
            (row.input_kind_type !== 'text' || row.input_kind !== 'steer')
          )
            return { status: 'corrupt' };
          // #2324: a turn the engine opened on its own has no input; its
          // start must not read as an empty message the user sent.
          if (row.provider_trigger !== 1) {
            event.input = {
              kind: row.input_kind === 'steer' ? 'steer' : 'initial',
              prompt: typeof row.prompt === 'string' ? row.prompt : '',
              attachments: [],
            };
          }
        }
        if (row.method === 'tool.completed') {
          if (
            row.tool_call_type !== 'text' ||
            typeof row.tool_call_id !== 'string' ||
            row.tool_name_type !== 'text' ||
            typeof row.tool_name !== 'string' ||
            row.tool_status_type !== 'text' ||
            typeof row.tool_status !== 'string' ||
            !['success', 'error', 'cancelled'].includes(row.tool_status)
          )
            return { status: 'corrupt' };
          if (
            (row.output_type === 'text' &&
              typeof row.tool_output !== 'string') ||
            (row.error_type !== null && row.error_type !== 'text') ||
            (row.error_type === 'text' && typeof row.tool_error !== 'string') ||
            (row.denied_type !== null &&
              row.denied_type !== 'true' &&
              row.denied_type !== 'false')
          )
            return { status: 'corrupt' };
          event.tool = {
            eventId: row.id,
            threadId,
            turnId,
            method: row.method,
            toolCallId: row.tool_call_id,
            toolName: row.tool_name,
            status: row.tool_status,
            ...(typeof row.tool_output === 'string'
              ? { output: row.tool_output }
              : {}),
            ...(typeof row.tool_error === 'string'
              ? { error: row.tool_error }
              : {}),
            ...(row.denied_type === 'true' ? { policyDenied: true } : {}),
          };
        }
        events.set(row.id, event);
      }
      if (event.input && row.attachment_key !== null) {
        const { attachments } = event.input;
        if (attachments.length >= CHAT_ATTACHMENT_MAX_COUNT)
          return { status: 'corrupt' };
        const attachment = readBasisAttachment(row);
        if (!attachment) return { status: 'corrupt' };
        event.input.attachments = [...attachments, attachment];
      }
    }
    for (const event of events.values())
      if (
        event.input &&
        !event.input.prompt.trim() &&
        event.input.attachments.length === 0
      )
        return { status: 'corrupt' };
    return {
      status: 'found',
      events: [...events.values()].sort((a, b) => a.sequence - b.sequence),
    };
  }

  /**
   * One exact event fact, newest-first.  Callers that only need a durable
   * binding or lifecycle marker must not materialize a thread's transcript in
   * order to rediscover it.
   */
  latestEventByMethod(
    threadId: string,
    method: string,
    bounded = false,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, observed_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND method = ?
         ORDER BY sequence DESC
         LIMIT 1`,
    ).get(threadId, method);
    return row ? this.mapEventRow(row, hydrate) : undefined;
  }

  /** Whether the thread has ever recorded any `turn.*` event. */
  hasTurnFacts(threadId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM orchestration_events
           WHERE thread_id = ? AND method LIKE 'turn.%'
           LIMIT 1`,
        )
        .get(threadId) !== undefined
    );
  }

  firstEventByMethod(
    threadId: string,
    method: string,
    bounded = false,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, observed_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND method = ?
         ORDER BY sequence ASC
         LIMIT 1`,
    ).get(threadId, method);
    return row ? this.mapEventRow(row, hydrate) : undefined;
  }

  latestEvent(
    threadId: string,
    bounded = false,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ?
         ORDER BY sequence DESC
         LIMIT 1`,
    ).get(threadId);
    return row ? this.mapEventRow(row, hydrate) : undefined;
  }

  latestEventByMethods(
    threadId: string,
    methods: readonly string[],
    bounded = false,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    if (methods.length === 0) {
      throw new Error('An event-method query requires at least one method');
    }
    let latest: PersistedRuntimeEvent | undefined;
    for (const method of methods) {
      const row = this.cachedStatement(
        `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ? AND method = ?
           ORDER BY sequence DESC
           LIMIT 1`,
      ).get(threadId, method);
      const event = row ? this.mapEventRow(row, hydrate) : undefined;
      if (event && (!latest || event.sequence > latest.sequence)) {
        latest = event;
      }
    }
    return latest;
  }

  /** The turn a keyed send started in this Session, from the log itself. */
  turnStartedByClientTurn(
    threadId: string,
    clientTurnId: string,
  ): string | undefined {
    const row = this.db
      .prepare(
        `SELECT turn_id FROM orchestration_events
          WHERE thread_id = ? AND method = 'turn.started' AND json_valid(payload)
            AND json_extract(payload, '$.clientTurnId') = ?
          ORDER BY sequence ASC LIMIT 1`,
      )
      .get(threadId, clientTurnId) as { turn_id: string | null } | undefined;
    return row?.turn_id ?? undefined;
  }

  /** Read only the opening of a person's first prompt, even when the text
   * spilled. Never hydrate the transcript, attachments or later replies. */
  firstPersonPromptPrefix(threadId: string): string | undefined {
    const row = this.cachedStatement(
      `SELECT substr(${spilledTextSql('$.prompt', 'orchestration_events.thread_id')}, 1, 512) AS prefix
         FROM orchestration_events
        WHERE thread_id = ? AND ${PERSON_AUTHORED_TURN_SQL}
          AND ${PROMPTED_TURN_SQL}
        ORDER BY sequence ASC
        LIMIT 1`,
    ).get(threadId) as { prefix: unknown } | undefined;
    return typeof row?.prefix === 'string' ? row.prefix : undefined;
  }

  firstTurnStartedWithPrompt(
    threadId: string,
    bounded = false,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND method = 'turn.started'
           AND ${PROMPTED_TURN_SQL}
         ORDER BY sequence ASC
         LIMIT 1`,
    ).get(threadId);
    return row ? this.mapEventRow(row, hydrate) : undefined;
  }

  /**
   * #3159: the typed prompts of `threadIds`' turns that contain `needle`,
   * with who sent each (`clientOrigin.actor`, which Station resolved from the
   * request's credential; absent on turns recorded without one). `needle` is
   * only a narrowing prefilter: the caller parses each prompt for the exact
   * reference it is looking for. One indexed lookup per thread
   * (`thread_id, method, sequence`), at most `limitPerThread` rows each.
   */
  turnPromptsContaining(
    threadIds: readonly string[],
    needle: string,
    limitPerThread = 256,
  ): Array<{ prompt: string; actor?: unknown }> {
    const statement = this.db.prepare(
      `SELECT ${spilledTextSql('$.prompt', 'orchestration_events.thread_id')} AS prompt,
              json_extract(payload, '$.clientOrigin.actor') AS actor
       FROM orchestration_events
       WHERE thread_id = ? AND method = 'turn.started'
         AND typeof(${spilledTextSql('$.prompt', 'orchestration_events.thread_id')}) = 'text'
         AND instr(${spilledTextSql('$.prompt', 'orchestration_events.thread_id')}, ?) > 0
       ORDER BY sequence ASC
       LIMIT ?`,
    );
    const prompts: Array<{ prompt: string; actor?: unknown }> = [];
    for (const threadId of new Set(threadIds)) {
      const rows = statement.all(threadId, needle, limitPerThread) as Array<{
        prompt: string;
        actor: string | null;
      }>;
      for (const row of rows) {
        let actor: unknown;
        try {
          actor = row.actor === null ? undefined : JSON.parse(row.actor);
        } catch {
          actor = undefined;
        }
        prompts.push({
          prompt: row.prompt,
          ...(actor === undefined ? {} : { actor }),
        });
      }
    }
    return prompts;
  }

  /**
   * #4827: what a person typed into `threadIds` (one conversation's
   * Sessions), for the approval guardian. Selected by a positive mark, never
   * by who authenticated or where the turn was placed: a turn counts only
   * when Station stamped it `authoredBy: 'person'`, which only the composer
   * entry points set, after `personTypedRequest` proved a person typed it
   * into one of Station's clients. A device or operator credential alone is
   * not enough (a peer Station's delegation, the CLI, a bridge all hold one),
   * and neither is `dispatchOrigin: 'interactive'` (a child's result placed
   * in a person's chat has it). As defence in depth a turn that also names a
   * `clientOrigin.sender` or an MCP `promptSource` is excluded. An adapter
   * cannot set any of these. The prompt is Station's own dispatched input
   * (`displayInput ?? input`); tool results and replies are other methods.
   * Turns recorded before the mark have none, so they do not count.
   *
   * Returns at most `limit` prompts, newest first, each as stored. One
   * indexed lookup per thread (`thread_id, method, sequence`).
   */
  personAuthoredTurnPrompts(
    threadIds: readonly string[],
    limit: number,
  ): Array<{ prompt: string; globalSequence: number }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
      throw new Error('A person prompt limit must be between 1 and 1000');
    }
    const statement = this.db.prepare(
      `SELECT ${spilledTextSql('$.prompt', 'orchestration_events.thread_id')} AS prompt,
              global_sequence,
              json_extract(payload, '$.authoredBy') AS authored_by,
              json_extract(payload, '$.promptSource') AS prompt_source,
              json_type(payload, '$.clientOrigin.sender') AS sender_type
       FROM orchestration_events
       WHERE thread_id = ? AND ${PERSON_AUTHORED_TURN_SQL}
         AND ${PROMPTED_TURN_SQL}
       ORDER BY sequence DESC
       LIMIT ?`,
    );
    const prompts: Array<{ prompt: string; globalSequence: number }> = [];
    for (const threadId of new Set(threadIds)) {
      const rows = statement.all(threadId, limit) as Array<{
        prompt: unknown;
        global_sequence: number | null;
        authored_by: unknown;
        prompt_source: unknown;
        sender_type: string | null;
      }>;
      for (const row of rows) {
        if (typeof row.prompt !== 'string') continue;
        // The shared predicate decides; the SQL above only narrows to it.
        if (
          !isPersonAuthoredTurn({
            method: 'turn.started',
            authoredBy: row.authored_by ?? undefined,
            promptSource: row.prompt_source ?? undefined,
            clientOrigin:
              row.sender_type === null ? {} : { sender: row.sender_type },
          })
        )
          continue;
        prompts.push({
          prompt: row.prompt,
          globalSequence: Number(row.global_sequence ?? 0),
        });
      }
    }
    return prompts
      .sort((a, b) => b.globalSequence - a.globalSequence)
      .slice(0, limit);
  }

  /**
   * #4827: `threadId`'s newest own `turn.started` (never a steer), for
   * `isCurrentTurnPersonAuthored` (`turn-authorship.ts`).
   */
  latestOwnTurnStarted(threadId: string): PersistedRuntimeEvent | undefined {
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(false)}, created_at, observed_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND ${OWN_TURN_START_SQL}
         ORDER BY sequence DESC
         LIMIT 1`,
    ).get(threadId);
    return row ? this.mapEventRow(row, false) : undefined;
  }

  /**
   * #4827: the dispatch origin of `threadId`'s newest own `turn.started`
   * (never a steer), read through {@link turnDispatchOrigin} so an absent or
   * unrecognised value is `unknown`. `undefined` when the thread has no turn.
   */
  latestTurnDispatchOrigin(threadId: string): TurnDispatchOrigin | undefined {
    const row = this.db
      .prepare(
        `SELECT json_extract(payload, '$.dispatchOrigin') AS origin
         FROM orchestration_events
         WHERE thread_id = ? AND ${OWN_TURN_START_SQL}
         ORDER BY sequence DESC
         LIMIT 1`,
      )
      .get(threadId) as { origin: unknown } | undefined;
    return row ? turnDispatchOrigin({ dispatchOrigin: row.origin }) : undefined;
  }

  /**
   * #2540: {@link latestTurnDispatchOrigin}, skipping turns the engine opened
   * on its own (`PROVIDER_TURN_TRIGGER`): such a turn records no origin and
   * continues whatever the last send started. `undefined` with no such turn.
   */
  latestSentTurnDispatchOrigin(
    threadId: string,
  ): TurnDispatchOrigin | undefined {
    const row = this.cachedStatement(
      `SELECT json_extract(payload, '$.dispatchOrigin') AS origin
         FROM orchestration_events
         WHERE thread_id = ? AND ${OWN_TURN_START_SQL}
           AND COALESCE(json_extract(payload, '$.metadata.trigger'), '') <> '${PROVIDER_TURN_TRIGGER}'
         ORDER BY sequence DESC
         LIMIT 1`,
    ).get(threadId) as { origin: unknown } | undefined;
    return row ? turnDispatchOrigin({ dispatchOrigin: row.origin }) : undefined;
  }

  /**
   * Whether a person has, or may have, sent into `threadId`. Any turn start
   * Station placed as a person's (`interactive`, #4512) or marked
   * person-typed (`authoredBy`, #4827) counts, and so, read conservatively,
   * does every steer whatever origin it carries (a steer inherits its turn's
   * origin, so one a person sent from a surface that does not mark
   * authorship reads as the turn's), except one Station itself delivered: a
   * child's result, recorded with Station's internal actor and the
   * server-stamped `delegation-result` sender (`DELEGATION_RESULT_CLIENT_ORIGIN`
   * plus sender), which no person's request can carry. Also counted: any
   * turn start that records no origin
   * this build recognises (one from before the field existed, a newer
   * Station's value). A turn the engine opened on its own
   * (`PROVIDER_TURN_TRIGGER`) is demonstrably no one's send and never counts.
   */
  hasPersonTurn(threadId: string): boolean {
    return (
      this.cachedStatement(
        `SELECT 1 FROM orchestration_events
         WHERE thread_id = ? AND method = 'turn.started' AND json_valid(payload)
           AND (json_extract(payload, '$.dispatchOrigin') = 'interactive'
             OR json_extract(payload, '$.authoredBy') = 'person'
             OR (COALESCE(json_extract(payload, '$.metadata.trigger'), '') <> '${PROVIDER_TURN_TRIGGER}'
               AND ((json_extract(payload, '$.inputKind') = 'steer'
                   AND NOT (COALESCE(json_extract(payload, '$.clientOrigin.actor.kind'), '') = 'internal'
                     AND COALESCE(json_extract(payload, '$.clientOrigin.sender.kind'), '') = 'delegation-result'))
                 OR (json_extract(payload, '$.inputKind') IS NOT 'steer'
                   AND (json_extract(payload, '$.dispatchOrigin') IS NULL
                     OR json_extract(payload, '$.dispatchOrigin') NOT IN (${KNOWN_TURN_DISPATCH_ORIGINS_SQL}))))))
         LIMIT 1`,
      ).get(threadId) !== undefined
    );
  }

  /**
   * #2436: the latest recorded approval-posture decision across `threadIds`
   * (a conversation's sessions), ordered by the server's global sequence —
   * the one order every client and the turn-start resolution agree on. One
   * indexed lookup per thread (`thread_id, method, sequence`), then the
   * newest by global sequence; a conversation has a handful of sessions.
   */
  latestApprovalModeDecision(threadIds: readonly string[]):
    | {
        threadId: string;
        approvalMode: unknown;
        globalSequence: number;
        /** #1796: who recorded it (`clientOrigin.actor`); absent on older events. */
        actor?: unknown;
        /** #4518: `personal-default` when it records a saved default, not a pick. */
        source?: unknown;
      }
    | undefined {
    const statement = this.cachedStatement(
      `SELECT thread_id, json_extract(payload, '$.approvalMode') AS approval_mode, global_sequence,
              json_extract(payload, '$.clientOrigin.actor') AS actor,
              json_extract(payload, '$.source') AS source
       FROM orchestration_events
       WHERE thread_id = ? AND method = 'session.approval-mode-set'
       ORDER BY sequence DESC
       LIMIT 1`,
    );
    let latest:
      | {
          threadId: string;
          approvalMode: unknown;
          globalSequence: number;
          actor?: unknown;
          source?: unknown;
        }
      | undefined;
    for (const threadId of new Set(threadIds)) {
      const row = statement.get(threadId) as
        | {
            thread_id: string;
            approval_mode: unknown;
            global_sequence: number;
            actor: string | null;
            source: unknown;
          }
        | undefined;
      if (!row) continue;
      if (!latest || row.global_sequence > latest.globalSequence) {
        latest = {
          threadId: row.thread_id,
          approvalMode: row.approval_mode,
          globalSequence: row.global_sequence,
          ...(typeof row.actor === 'string'
            ? { actor: parseJsonOrUndefined(row.actor) }
            : {}),
          ...(row.source != null ? { source: row.source } : {}),
        };
      }
    }
    return latest;
  }

  /**
   * #3290: whether an engine on any of `threadIds` (a conversation's
   * sessions) ever reported running an approval mode Station applied
   * (`approvalMode` on a `session.configured` or `turn.started`). For an ACP
   * engine Station governs, that is the durable record that Station took
   * over from the engine's own settings; it survives a respawn, which
   * `ApprovalPosture`'s in-memory record does not.
   */
  engineReportedApprovalMode(threadIds: readonly string[]): boolean {
    const statement = this.db.prepare(
      `SELECT 1 FROM orchestration_events
       WHERE thread_id = ? AND method IN ('session.configured', 'turn.started')
         AND json_extract(payload, '$.metadata.approvalMode') IS NOT NULL
       LIMIT 1`,
    );
    return [...new Set(threadIds)].some(
      (threadId) => statement.get(threadId) !== undefined,
    );
  }

  /**
   * #1796: the threads on which paired device `deviceId` recorded an
   * approval-mode decision (its server-derived `clientOrigin.actor`).
   */
  approvalModeDecisionThreadsByDevice(deviceId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT thread_id FROM orchestration_events
           WHERE method = 'session.approval-mode-set'
             AND json_extract(payload, '$.clientOrigin.actor.kind') = 'device'
             AND json_extract(payload, '$.clientOrigin.actor.deviceId') = ?`,
        )
        .all(deviceId) as { thread_id: string }[]
    ).map((row) => row.thread_id);
  }

  /**
   * #1796: the threads whose `host` start stamp paired device `deviceId`
   * granted (`stationConfinementGrantor` beside the stamp). Reads only
   * `session.started` events, through the method index.
   */
  hostStartThreadsGrantedByDevice(deviceId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT thread_id FROM orchestration_events
           WHERE method = 'session.started'
             AND json_extract(payload, '$.metadata.stationConfinement') = 'host'
             AND json_extract(payload, '$.metadata.stationConfinementGrantor.kind') = 'device'
             AND json_extract(payload, '$.metadata.stationConfinementGrantor.deviceId') = ?`,
        )
        .all(deviceId) as { thread_id: string }[]
    ).map((row) => row.thread_id);
  }

  /**
   * #1796: a conversation's title for the revocation report: the first of
   * `threadIds` (the conversation id, then its sessions) that has one.
   */
  conversationTitle(threadIds: readonly string[]): string | undefined {
    // A name a person gave outranks every automatic title, whatever it says.
    const names = this.conversationNamesForThreads(threadIds);
    for (const threadId of threadIds) {
      const name = names.get(threadId);
      if (name !== undefined) return name;
    }
    const statement = this.db.prepare(
      `SELECT title FROM orchestration_conversation_history WHERE thread_id = ?`,
    );
    // #4266: the first title that names something; a low-content one
    // ("Continue") only when no thread has better.
    let lowContent: string | undefined;
    for (const threadId of new Set(threadIds)) {
      const row = statement.get(threadId) as
        | { title: string | null }
        | undefined;
      if (typeof row?.title !== 'string' || !row.title.trim()) continue;
      if (!isLowContentPrompt(row.title)) return row.title;
      lowContent ??= row.title;
    }
    return lowContent;
  }

  /**
   * Give a conversation the name a person chose, or remove it so its automatic
   * title shows again. `name` is already validated by the caller.
   */
  setConversationName(conversationId: string, name: string | undefined): void {
    if (name === undefined)
      this.db
        .prepare(
          'DELETE FROM orchestration_conversation_names WHERE conversation_id = ?',
        )
        .run(conversationId);
    else
      this.db
        .prepare(
          `INSERT INTO orchestration_conversation_names (conversation_id, name, named_at)
           VALUES (?, ?, ?)
           ON CONFLICT(conversation_id) DO UPDATE SET
             name = excluded.name, named_at = excluded.named_at`,
        )
        .run(conversationId, name, new Date().toISOString());
  }

  /**
   * #4266: whether `threadId`'s conversation is due a generated title, and
   * the turn to title it from. Due only when the thread is the conversation's
   * root, its history title is still prompt-derived (or legacy), and it has
   * completed exactly one turn: a title is generated once, from the first
   * exchange, and never for a conversation the person already knows by name.
   */
  conversationTitleGenerationCandidate(
    threadId: string,
  ): { firstPromptedTurn: PersistedRuntimeEvent } | undefined {
    const lineage =
      this.conversationSessionLineage.sessionForExecution(threadId);
    if (lineage && lineage.conversationId !== threadId) return undefined;
    const row = this.db
      .prepare(
        `SELECT title, title_source FROM orchestration_conversation_history
         WHERE thread_id = ?`,
      )
      .get(threadId) as
      | { title: string | null; title_source: string | null }
      | undefined;
    if (!row?.title || !isReplaceableTitleSource(row.title_source))
      return undefined;
    const completed = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM orchestration_events
           WHERE thread_id = ? AND method = 'turn.completed'`,
        )
        .get(threadId) as { count: number }
    ).count;
    if (completed !== 1) return undefined;
    const firstPromptedTurn = this.firstTurnStartedWithPrompt(threadId);
    return firstPromptedTurn ? { firstPromptedTurn } : undefined;
  }

  /**
   * #4266: store a generated title on the conversation's history row, only
   * while that row's title is still prompt-derived (or legacy). The guard is
   * in the UPDATE itself, so a title supplied or generated meanwhile is never
   * overwritten. True when the row changed.
   */
  recordGeneratedConversationTitle(threadId: string, title: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE orchestration_conversation_history
         SET title = ?, title_source = 'generated'
         WHERE thread_id = ?
           AND (title_source IS NULL OR title_source = 'prompt')`,
      )
      .run(title, threadId) as { changes?: number | bigint };
    return Number(result.changes ?? 0) > 0;
  }

  /**
   * Rename a conversation on every history row of its lineage (the
   * conversation's own row and each Session's), but only rows whose title
   * still starts with one of `prefixes`: a title that is anything else is
   * left alone. The new title is start-supplied (`provider`), so neither a
   * later prompt nor title generation replaces it. The guard is in the
   * UPDATE itself. True when a row changed.
   */
  replaceConversationTitleWithPrefix(
    conversationId: string,
    title: string,
    prefixes: readonly string[],
  ): boolean {
    const next = derivedConversationTitle(title);
    const guards = prefixes.filter((prefix) => prefix.length > 0);
    if (!next || guards.length === 0) return false;
    const result = this.db
      .prepare(
        `UPDATE orchestration_conversation_history
         SET title = ?, title_source = 'provider'
         WHERE (thread_id = ? OR thread_id IN (
             SELECT session_id FROM orchestration_conversation_sessions
             WHERE conversation_id = ?
           ))
           AND (${guards.map(() => 'substr(title, 1, ?) = ?').join(' OR ')})`,
      )
      .run(
        next,
        conversationId,
        conversationId,
        ...guards.flatMap((prefix) => [prefix.length, prefix]),
      ) as { changes?: number | bigint };
    return Number(result.changes ?? 0) > 0;
  }

  /**
   * #1796: threads holding a `never` decision whose recorder is not known
   * (recorded before decisions carried `clientOrigin`).
   */
  unattributedFullAccessDecisionThreads(): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT thread_id FROM orchestration_events
           WHERE method = 'session.approval-mode-set'
             AND json_extract(payload, '$.approvalMode') = 'never'
             AND json_extract(payload, '$.clientOrigin.actor.kind') IS NULL`,
        )
        .all() as { thread_id: string }[]
    ).map((row) => row.thread_id);
  }

  latestEventForSessionState(
    threadId: string,
    sessionState: string,
  ): PersistedRuntimeEvent | undefined {
    const facts = SESSION_STATE_FACT_METHODS.map((method) => {
      const row = this.cachedStatement(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ? AND method = ? AND session_state = ?
           ORDER BY sequence DESC
           LIMIT 1`,
      ).get(threadId, method, sessionState);
      return row ? this.mapEventRow(row) : undefined;
    });
    return facts.reduce<PersistedRuntimeEvent | undefined>(
      (latest, event) =>
        !event || (latest && latest.sequence > event.sequence) ? latest : event,
      undefined,
    );
  }

  latestCwdConfiguredEvent(
    threadId: string,
  ): PersistedRuntimeEvent | undefined {
    const row = this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND method = 'session.configured'
           AND typeof(json_extract(payload, '$.cwd')) = 'text'
           AND trim(json_extract(payload, '$.cwd')) != ''
         ORDER BY sequence DESC
         LIMIT 1`,
      )
      .get(threadId);
    return row ? this.mapEventRow(row) : undefined;
  }

  /**
   * Replay only the two event kinds that can determine one approval's state.
   * Request identity is a normalized, indexed column: filtering after
   * `listEvents()` or a correlated JSON expression would still revisit
   * unrelated payloads on the main thread.
   */
  listEventsForRequest(
    threadId: string,
    requestId: string,
  ): PersistedRuntimeEvent[] {
    return this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ?
             AND request_id = ?
           ORDER BY sequence ASC`,
      )
      .all(threadId, requestId)
      .map((row) => this.mapEventRow(row));
  }

  /**
   * The currently unresolved approval/input requests for one thread. This is
   * an indexed request-id current-row join in SQLite rather than a full event
   * replay followed by an in-memory Set or a correlated history scan. A large
   * completed-request history therefore never reparses unrelated payloads.
   */
  readCurrentRequestEvent(
    threadId: string,
    requestId: string,
  ):
    | { state: 'found'; event: PersistedRuntimeEvent }
    | { state: 'missing' | 'oversized' } {
    const row = this.db
      .prepare(
        `SELECT event.id, event.provider, event.thread_id, event.turn_id,
              event.method, event.created_at, event.sequence, event.global_sequence,
              LENGTH(CAST(event.payload AS BLOB)) AS payload_bytes,
              CASE WHEN LENGTH(CAST(event.payload AS BLOB)) <= ? THEN event.payload END AS payload
       FROM orchestration_request_state AS current
       INNER JOIN orchestration_events AS event
         ON event.id = current.event_id AND event.thread_id = current.thread_id
            AND event.request_id = current.request_id AND event.method = current.method
       WHERE current.thread_id = ? AND current.request_id = ?`,
      )
      .get(ATTENTION_REQUEST_MAX_BYTES, threadId, requestId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return { state: 'missing' };
    if (typeof row.payload !== 'string') return { state: 'oversized' };
    return { state: 'found', event: this.mapEventRow(row) };
  }

  listUnresolvedRequestEvents(threadId: string): PersistedRuntimeEvent[] {
    return this.cachedStatement(
      `SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.sequence, event.global_sequence
           FROM orchestration_request_state AS current
           INNER JOIN orchestration_events AS event
             ON event.id = current.event_id
           WHERE current.thread_id = ?
             AND current.method = 'request.opened'
           ORDER BY current.sequence ASC`,
    )
      .all(threadId)
      .map((row) => this.mapEventRow(row));
  }

  /**
   * Bounded authoritative facts for the session fold. This is intentionally
   * not a recent tail: a Flow or policy binding written before tens of
   * thousands of streaming deltas remains load-bearing. Each fact is an
   * indexed first/latest/current lookup (plus current unresolved requests),
   * so growing state-bearing history cannot become a projection-all-history
   * read.
   */
  listSessionProjectionEvents(
    threadId: string,
    options: { requestId?: string; hydrateAttachments?: boolean } = {},
  ): PersistedRuntimeEvent[] {
    const hydrate = options.hydrateAttachments !== false;
    const bounded = options.requestId !== undefined;
    // archive#3557/#3558 fix-round review BLOCK 1: computed once and shared
    // between the `turn.started` slot below and the turn-scoped terminal
    // slot it anchors — see `latestTerminalEventForTurn`'s docblock for why
    // the terminal slot must be scoped to THIS turn's id, not the thread's
    // latest terminal.
    const latestObservedStart = this.latestEventByMethod(
      threadId,
      'turn.started',
      bounded,
      hydrate,
    );
    const positiveStart = this.latestPositiveTurnStarted(
      threadId,
      bounded,
      hydrate,
    );
    const latestTurnStarted =
      positiveStart?.payload.invocationId !== undefined
        ? positiveStart
        : latestObservedStart;
    // Retain completion evidence for historical false recovery, scoped to
    // the current turn so a stale terminal cannot hide a newer failure.
    const latestCompletion = latestTurnStarted?.turnId
      ? this.latestTerminalEventForTurn(
          threadId,
          latestTurnStarted.turnId,
          bounded,
          latestTurnStarted.payload.invocationId,
          true,
        )
      : undefined;
    const currentTurnCompletion =
      latestTurnStarted &&
      latestCompletion &&
      latestCompletion.turnId === latestTurnStarted.turnId &&
      latestCompletion.sequence > latestTurnStarted.sequence
        ? latestCompletion
        : undefined;
    const latestTurnTerminal = latestTurnStarted?.turnId
      ? this.latestTerminalEventForTurn(
          threadId,
          latestTurnStarted.turnId,
          bounded,
          latestTurnStarted.payload.invocationId,
        )
      : undefined;
    const currentError = this.latestCurrentTurnRuntimeErrorEvent(
      threadId,
      bounded,
      latestTurnStarted,
    );
    // The verified selected open request supplies pending-review evidence;
    // another request's later resolution must not erase it.
    const unresolvedRequests =
      options.requestId !== undefined
        ? (() => {
            const current = this.readCurrentRequestEvent(
              threadId,
              options.requestId,
            );
            if (current.state !== 'found')
              throw new Error('Request fact unavailable');
            return [current.event];
          })()
        : this.listUnresolvedRequestEvents(threadId);
    const facts = [
      this.latestEvent(threadId, bounded, hydrate),
      this.latestEventByMethod(threadId, 'flow.run-attached', bounded, hydrate),
      this.latestEventByMethod(
        threadId,
        'policy.hooks-attached',
        bounded,
        hydrate,
      ),
      this.latestEventByMethod(threadId, 'session.started', bounded, hydrate),
      // The first accepted configuration carries the immutable launch-plan
      // receipt; later configuration events can restate runtime state.
      this.firstEventByMethod(threadId, 'session.configured', bounded, hydrate),
      this.latestEventByMethod(
        threadId,
        'session.configured',
        bounded,
        hydrate,
      ),
      this.firstTurnStartedWithPrompt(threadId, bounded, hydrate),
      // archive#3524: the CURRENT turn's own announcement. Neither existing
      // slot guarantees this fact stays visible — `firstTurnStartedWithPrompt`
      // is pinned to the session's first turn WITH A NON-EMPTY PROMPT
      // (`ORDER BY sequence ASC` filtered on `$.prompt`; a promptless turn 1
      // is skipped in favor of the next turn that has one), and
      // `latestEventByMethods(LIFECYCLE_METHODS)` retains exactly ONE event
      // across all seven lifecycle methods, so any later lifecycle event on
      // the SAME turn — most ordinarily its own outcome (`runtime.error`,
      // `session.state-changed`), but also an unrelated `request.resolved`
      // mid-turn — wins that single slot and evicts the turn's own start.
      //
      // This lookup is unconditional, so it is never EVICTED by the race
      // above — it has its own dedicated slot, independent of whatever wins
      // `latestEventByMethods(LIFECYCLE_METHODS)`. Separately (`turn.started`
      // being one of the `LIFECYCLE_METHODS` supports THIS, not eviction
      // safety): `seq(latestEventByMethods(LIFECYCLE_METHODS)) >= seq(this
      // row)` always holds, so this row is never the HIGHEST-sequence row in
      // the set — either it is the same row as that slot (the ordinary case,
      // deduped below to a genuine no-op) or a strictly later lifecycle row
      // is also present. It therefore cannot make a stale turn look like the
      // newest fact. It DOES change a forward fold's (`activeTurnIdForEvents`,
      // `interruptibleTurnIdForEvents`) terminal answer, by design, whenever
      // the current turn's own start had been evicted and every OTHER
      // lifecycle-relevant event between that start and the read is itself a
      // fold no-op (e.g. `request.resolved`, `session.state-changed` alone) —
      // see the "orphan terminal" test below for one such change, pinned
      // rather than left implicit.
      currentTurnCompletion,
      latestObservedStart,
      positiveStart,
      latestTurnStarted,
      // archive#3557: the counterweight the block above already forecasts.
      // `firstTurnStartedWithPrompt`/`latestEventByMethod('turn.started')`
      // now guarantee the CURRENT turn's start survives, but its COMPLETION
      // has no dedicated slot — bedrock and ollama publish
      // `session.state-changed -> idle` immediately after `turn.completed`
      // (bedrock-adapter.ts's `publishCompletion`, same shape in
      // ollama-adapter.ts; codex reaches idle via a separate
      // `thread/status/changed` notification, claude via
      // `claude-adapter-events.ts`, station-agent via its own relay — station
      // fix-round review NIT: an earlier version of this comment claimed
      // EVERY adapter does this inline, which `session-lifecycle-service.ts`'s
      // own `bedrock/ollama`-scoped comment already contradicted), so on
      // those two providers that trailing state change wins the single
      // `LIFECYCLE_METHODS` slot and evicts the completion while the start
      // survives. A fold that sees `turn.started(turn-N)` with no matching
      // terminal for turn-N reads `hasActiveTurn: true` for a session with
      // nothing running.
      //
      // archive#3557/#3558 fix-round review BLOCK 1: scoped to the turn
      // `latestTurnStarted` names, not the thread's latest terminal — see
      // {@link EventStore.latestTerminalEventForTurn}'s docblock for why.
      latestTurnTerminal,
      this.latestEventByMethods(threadId, LIFECYCLE_METHODS, bounded, hydrate),
      currentError,
      ...this.displacedTurnOutcomeFacts(
        latestTurnTerminal,
        currentTurnCompletion,
        currentError,
        bounded,
      ),
      ...this.listSessionProjectionFactEvents(threadId, bounded, hydrate),
      ...unresolvedRequests,
      ...this.listRequestSettlementFacts(threadId, unresolvedRequests, bounded),
    ].filter((event): event is PersistedRuntimeEvent => Boolean(event));
    return [...new Map(facts.map((event) => [event.id, event])).values()].sort(
      (left, right) => left.sequence - right.sequence,
    );
  }

  private latestPositiveTurnStarted(
    threadId: string,
    bounded: boolean,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    assertPositiveTurnStartIndex(this.db, (sql) => this.cachedStatement(sql));
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence
       FROM orchestration_events INDEXED BY ${POSITIVE_TURN_START_INDEX} WHERE thread_id = ? AND method = 'turn.started' AND (${POSITIVE_TURN_START_SQL})
       ORDER BY sequence DESC LIMIT 1`,
    ).get(threadId);
    return row ? this.mapEventRow(row, hydrate) : undefined;
  }

  /**
   * The latest `runtime.error` that still describes the session NOW.
   *
   * archive#3442: this fact set retains exactly ONE lifecycle event (the
   * highest-sequence row across {@link LIFECYCLE_METHODS}), and every adapter
   * publishes `session.state-changed -> idle` immediately after
   * `turn.completed`, so a later successful `turn.completed` always loses that
   * single slot. Force-retaining the latest `runtime.error` unconditionally
   * therefore made `failed` one-way: a usage-limit failure on turn 1 survived
   * a successful turn 2 and pinned the session (and its `blockedReason`)
   * failed forever, with no way back through the contract's
   * `failed -> queued | running` retry path.
   *
   * A `runtime.error` that names a turn is a fact about THAT TURN. Once a
   * different turn is the current one, the error describes work the session
   * has moved past and must not be replayed as the session's present state.
   *
   * An error that names NO turn is session-scoped — a transport or process
   * failure, a fact about the session itself, which is exactly why the
   * turn-identity rule below cannot reach it. "A different turn is current"
   * proves nothing about it: announcing a turn costs nothing, and a dead
   * transport may well still describe the session when the next turn is
   * merely announced. What DOES prove recovery is a strictly later PROVEN
   * `turn.completed` — an engine ran a whole turn end-to-end through the
   * transport the error indicted (archive#3485; feasible since archive#3557
   * made the completion fact durably observable). "Proven" is
   * {@link PROVIDER_PROVEN_FINISH_REASONS} — the same allowlist, and
   * deliberately the same single decision point, as auth-health clearing
   * (archive#3509 rejected the exclusion-list shape for this exact question
   * as fail-open). So `'cancelled'` (a Stop confirmation — codex publishes
   * one via `mapTurnFinishReason('interrupted')`), `'other'` ("we do not
   * know", per archive#3545), and an ABSENT `finishReason` all fail closed:
   * the error stays until a completion positively proves the session works.
   * `turn.aborted` likewise proves only that a stop was processed. The
   * accepted cost of failing closed: a session whose only post-error
   * completions are `'other'`-mapped (e.g. an ACP refusal) keeps its stale
   * `failed` badge until a proven completion arrives.
   *
   * The recovering completion is deliberately NOT required to name a turn:
   * the session-scoped question is "did ANY whole turn complete since",
   * not "did THIS turn complete" — turn identity has no role to play, so
   * demanding one would only re-pin errors against legacy rows that predate
   * universal turn ids.
   *
   * The check ({@link hasProvenTurnCompletionAfter}) queries the store
   * directly rather than reading the bounded fact set, so it does not
   * depend on — or race — which event holds the single lifecycle slot; and
   * the batched fold (`listSessionProjectionEventsForThreads`) consults the
   * SAME helper for its mirror of this rule, so the two folds cannot drift
   * on this question.
   *
   * Dropping requires PROOF of supersession, never mere inequality with the
   * latest `turn.started`. An adapter can allocate a turn id and publish a
   * failure against it before that turn is ever announced:
   * `claude-adapter.ts` sets `record.activeTurnId` at the top of `sendTurn`
   * and publishes `turn.started` ~165 lines later, and its terminal-result
   * branch (`claude-adapter-events.ts`) stamps that id onto `runtime.error`
   * with no dispatched-turn guard. Such an error names a turn that has no
   * `turn.started` row at all — "not the latest turn" but not superseded by
   * anything. Discarding it deletes the only record of WHY the session
   * failed: `blockedReason` disappears, `findTerminalFailureEvent` finds
   * nothing, `failureKind` is undefined, and the fold reports
   * `retryEligible: false` — a session marked failed with no reason and no
   * retry affordance, which is archive#3442's own complaint recreated.
   *
   * So: resolve the error's OWN turn first, and when it was never started,
   * fall back to the error's own position — retain it while no turn has been
   * announced since, drop it once one has. Both `session-recovery-coordinator`'s
   * `findSourceTurn` and this share that first step (resolve the error's own
   * turn), but their absence-handling is the opposite: `findSourceTurn`
   * returns undefined for a never-started turn and `armForRuntimeError` then
   * arms nothing, whereas this keeps the error rather than lose the only
   * account of the failure.
   *
   * The never-started branch must still ask whether the session moved on, or
   * it recreates archive#3442 from the other side: nothing else can drop a ghost
   * error, so a fully successful retry (whose `turn.completed` never reaches
   * this fact set — the trailing idle takes the single lifecycle slot) would
   * leave it the last word forever, still driving `blockedReason`,
   * `failureKind` and `retryEligible: false`.
   *
   * Deliberately NOT solved by also retaining `turn.completed` as a
   * counterweight: that leaves two racing facts in one slot, which is the
   * shape that produced this defect.
   */
  private latestCurrentTurnRuntimeErrorEvent(
    threadId: string,
    bounded = false,
    latestTurn?: PersistedRuntimeEvent,
  ): PersistedRuntimeEvent | undefined {
    const invocationId = latestTurn?.payload.invocationId;
    const row =
      invocationId === undefined
        ? undefined
        : this.cachedStatement(
            `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence
       FROM orchestration_events WHERE thread_id = ? AND method = 'runtime.error'
       AND ((turn_id = ? AND json_extract(payload, '$.invocationId') = ?) OR
         (turn_id IS NULL AND json_extract(payload, '$.invocationId') IS NULL))
       ORDER BY sequence DESC LIMIT 1`,
          ).get(threadId, latestTurn?.turnId ?? null, invocationId);
    const event =
      invocationId === undefined
        ? this.latestEventByMethod(threadId, 'runtime.error', bounded)
        : row
          ? this.mapEventRow(row)
          : undefined;
    if (!event) return undefined;
    if (!event.turnId && event.payload.invocationId === undefined) {
      // Session-scoped (archive#3485): retained until a strictly later
      // PROVEN completion shows the session recovered — see the docblock
      // for the allowlist decision and what deliberately does not count.
      return this.hasProvenTurnCompletionAfter(threadId, event.sequence)
        ? undefined
        : event;
    }
    if (!event.turnId || !latestTurn) return event;
    // Supersession is a question about turn IDENTITY, not about sequence. One
    // turn can be announced more than once — `claude-adapter.ts`'s steer path
    // publishes a second `turn.started` with the SAME turn id mid-turn — so a
    // later `turn.started` is only proof the session moved on when it names a
    // DIFFERENT turn.
    if (latestTurn.turnId === event.turnId) return event;
    const ownTurnStart = this.turnStartedEvent(
      threadId,
      event.turnId,
      bounded,
      false,
    );
    // A turn that was never announced has no `turn.started` to compare, so
    // supersession is measured from the error itself: a turn announced AFTER
    // the failure is the session moving past it.
    if (!ownTurnStart) {
      return latestTurn.sequence > event.sequence ? undefined : event;
    }
    // `latestTurn` is the highest-sequence `turn.started` on the thread and
    // names another turn, so every announcement of this one precedes it.
    return undefined;
  }

  /**
   * The FIRST `turn.started` row announcing one turn, if that turn ever
   * started. A turn can be announced more than once (a steer re-announces the
   * same id), so the caller must not read this as "the turn's latest
   * announcement" — the only question it answers is whether the turn was ever
   * announced, and when it first was.
   *
   * `ORDER BY sequence ASC` is load-bearing, not style. `method` is a residual
   * filter over `idx_events_thread_turn_sequence(thread_id, turn_id,
   * sequence)`, and `turn.started` is the turn's FIRST row — so walking the
   * turn newest-first visits every streamed delta (each with a payload
   * lookup) before reaching the answer. Measured on a 20,001-event turn:
   * 2.28 ms descending vs 0.0016 ms ascending, on a read that runs once per
   * thread in the sessions/runs list and twice per consumed adapter event.
   * Ascending also matches how the rest of the store resolves a turn's anchor
   * (`turn_anchor_id` in the message-search join takes the turn's `LIMIT 1`
   * `turn.started` with no ordering at all).
   */
  private turnStartedEvent(
    threadId: string,
    turnId: string,
    bounded = false,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND turn_id = ? AND method = 'turn.started'
         ORDER BY sequence ASC
         LIMIT 1`,
    ).get(threadId, turnId);
    return row ? this.mapEventRow(row, hydrate) : undefined;
  }

  /**
   * The latest `turn.completed`/`turn.aborted` for ONE SPECIFIC turn —
   * archive#3557/#3558 fix-round review BLOCK 1. See the call site in
   * {@link listSessionProjectionEvents} for the full defect this replaced
   * (`latestEventByMethods(threadId, ['turn.completed', 'turn.aborted'])`,
   * unscoped to any turn) and why "cannot be the newest fact in the bounded
   * set" was not the same guarantee as "cannot be a STALE fact in the bounded
   * set".
   *
   * Scoping alone does not resolve every terminal for the SAME turn to one
   * ground truth: a user Stop can leave both a `turn.aborted` (published
   * synchronously by `interruptTurn`) and a later `turn.completed` (codex's
   * own async confirmation, `finishReason: 'cancelled'` via
   * `mapTurnFinishReason('interrupted')`) on one turn id, and this query's
   * `ORDER BY sequence DESC` picks the later one either way. That is
   * deliberately left to the fold layer, not resolved here:
   * `deriveLifecycleTransition`/`deriveAgentRunStatus` read
   * `event.finishReason === 'cancelled'` on a `turn.completed` and treat it
   * as a cancellation, so the answer is correct regardless of which of the
   * two physical rows this slot (or the separate, unscoped
   * `latestEventByMethods(LIFECYCLE_METHODS)` slot, which is NOT turn-scoped
   * and will independently surface whichever of the two is the thread's
   * overall latest lifecycle-method row) happens to hand the fold — see
   * archive#3557/#3558 review BLOCK 3.
   */
  private latestTerminalEventForTurn(
    threadId: string,
    turnId: string,
    bounded = false,
    invocationId?: string,
    completionOnly = false,
  ): PersistedRuntimeEvent | undefined {
    const row = this.cachedStatement(
      `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND turn_id = ?
           AND ${completionOnly ? "method = 'turn.completed'" : "method IN ('turn.completed', 'turn.aborted')"}
           ${
             invocationId === undefined
               ? ''
               : // An invocationless recovery abort closes the turn too
                 // (session-lifecycle-service.ts's acceptsTurnTerminalEvent).
                 `AND (json_extract(payload, '$.invocationId') = ?
                   OR (method = 'turn.aborted'
                     AND json_extract(payload, '$.invocationId') IS NULL
                     AND json_extract(payload, '$.recoveryTerminal') = 1))`
           }
         ORDER BY sequence DESC
         LIMIT 1`,
    ).get(
      threadId,
      turnId,
      ...(invocationId === undefined ? [] : [invocationId]),
    );
    return row ? this.mapEventRow(row) : undefined;
  }

  /**
   * #3562: the thread's `turn.started` rows created at or after
   * `sinceCreatedAt`, newest first, at most `limit`. Boot recovery reads one
   * past its own bound so it can tell "these are all of them" from "there
   * were more" and refuse to guess an owner in the second case.
   */
  listTurnStartsSince(
    threadId: string,
    sinceCreatedAt: string,
    limit: number,
  ): PersistedRuntimeEvent[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
      throw new Error('A turn-start page limit must be between 1 and 1000');
    }
    return this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND method = 'turn.started' AND created_at >= ?
         ORDER BY sequence DESC
         LIMIT ?`,
      )
      .all(threadId, sinceCreatedAt, limit)
      .map((row) => this.mapEventRow(row));
  }

  /**
   * The oldest and newest dispatch `turn.started` (not a steer) of one turn
   * at or after `sinceCreatedAt`. Boot recovery compares their invocations
   * to tell a later dispatch that reused a native turn id from the dead turn
   * itself. Two single-row reads with no page bound to overflow; each walks
   * the turn's rows, which only boot recovery pays.
   */
  dispatchStartsOfTurnSince(
    threadId: string,
    turnId: string,
    sinceCreatedAt: string,
  ):
    | { oldest: PersistedRuntimeEvent; newest: PersistedRuntimeEvent }
    | undefined {
    const read = (order: 'ASC' | 'DESC') =>
      this.db
        .prepare(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ? AND turn_id = ? AND method = 'turn.started'
             AND created_at >= ?
             AND json_extract(payload, '$.inputKind') IS NOT 'steer'
           ORDER BY sequence ${order}
           LIMIT 1`,
        )
        .get(threadId, turnId, sinceCreatedAt);
    const oldest = read('ASC');
    const newest = read('DESC');
    return oldest && newest
      ? { oldest: this.mapEventRow(oldest), newest: this.mapEventRow(newest) }
      : undefined;
  }

  private listSessionProjectionFactEvents(
    threadId: string,
    bounded = false,
    hydrate = true,
  ): PersistedRuntimeEvent[] {
    return this.cachedStatement(
      `SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, ${this.projectionPayloadSql(bounded, 'event.')}, event.created_at, event.sequence, event.global_sequence
           FROM orchestration_session_projection_facts AS fact
           INNER JOIN orchestration_events AS event ON event.id = fact.event_id
           WHERE fact.thread_id = ?
           ORDER BY event.sequence ASC`,
    )
      .all(threadId)
      .map((row) => this.mapEventRow(row, hydrate));
  }

  /**
   * The batched counterpart of {@link listSessionProjectionEvents}
   * (archive#4466, review-remediated) — used ONLY by the list-many-sessions
   * read paths (`listSessionReadModel`, `listAgentRuns`). Every other,
   * single-thread caller (including `listSessionProjectionEvents` itself)
   * keeps the flat indexed per-thread reads above, UNCHANGED: an earlier
   * version of this method made `listSessionProjectionEvents` delegate here,
   * which put an unbounded per-batch read behind `consumeAdapterEvents`'s
   * per-streamed-event hot path (independent review, archive#4466 — the
   * exact archive#1867 wedge class) and every other single-thread caller.
   * That inversion is reverted; this method's blast radius is the two named
   * callers only.
   *
   * BOUNDEDNESS is the whole design constraint the first version of this
   * method violated: it fetched `SELECT * FROM orchestration_events WHERE
   * thread_id IN (...)` with no method filter and no row cap — every event
   * on every requested thread, hydrating attachments and materializing
   * payloads for rows the fold never reads. Measured on a real 51k-event/43-
   * thread store: 12.6ms -> 409ms and +212MB heap for identical output.
   *
   * The requested thread/method matrix uses first/latest indexed row-id
   * lookups over PROJECTION_FOLD_METHODS, then joins only the selected
   * payloads. The latest-any companion also performs a top-one seek.
   * Payload materialization is bounded by requested facts, not event history.
   * Other operations (event counts and prompted-turn predicates) own their
   * separate costs; this is not a claim that the whole request is constant-time.
   *
   * `firstTurnStartedWithPrompt`'s JSON predicate genuinely cannot skip
   * reading `payload` (it must inspect the prompt to test it), so that
   * companion query is a plain per-row CTE scoped to `method = 'turn.started'`
   * — the same cost the retired single-thread `firstTurnStartedWithPrompt`
   * already paid, just batched over threads via `IN (...)`. The
   * already-bounded projection-facts and unresolved-request joins are
   * unchanged from before.
   *
   * `id` lists are chunked at {@link EVENT_STORE_BATCH_CHUNK_SIZE} in every
   * query below, so `SQLITE_MAX_VARIABLE_NUMBER` (commonly 32766) can never
   * be reached regardless of how many threads are requested.
   */
  listSessionProjectionEventsForThreads(
    threadIds: readonly string[],
    observe?: (outcome: SessionProjectionCacheOutcome) => void,
  ): Map<string, PersistedRuntimeEvent[]> {
    const uniqueThreadIds = [...new Set(threadIds)];
    if (uniqueThreadIds.length === 0) {
      observe?.({ refreshed: 0, reused: 0 });
      return new Map();
    }
    const marks = this.sessionProjectionCacheMarks(uniqueThreadIds);
    if (!marks) {
      observe?.({ refreshed: uniqueThreadIds.length, reused: 0 });
      return this.foldSessionProjectionEvents(uniqueThreadIds);
    }
    // #4992: the read model folds every readable thread on each list, and it
    // is listed several times a second while any session streams. Only the
    // threads whose mark moved are folded again.
    const cached = new Map<string, readonly PersistedRuntimeEvent[]>();
    const stale: string[] = [];
    for (const threadId of uniqueThreadIds) {
      const events = this.cachedSessionProjection(threadId, marks)?.events;
      if (events === undefined) stale.push(threadId);
      else cached.set(threadId, events);
    }
    observe?.({
      refreshed: stale.length,
      reused: cached.size,
    });
    let folded = new Map<string, PersistedRuntimeEvent[]>();
    if (stale.length > 0) {
      this.deferAttachmentHydration = true;
      try {
        folded = this.foldSessionProjectionEvents(stale);
      } finally {
        this.deferAttachmentHydration = false;
      }
      const oversized = marks.size > SESSION_PROJECTION_CACHE_MAX;
      for (const threadId of stale) {
        const events = folded.get(threadId) ?? [];
        this.storeSessionProjection(threadId, marks, { events }, oversized);
      }
    }
    const result = new Map<string, PersistedRuntimeEvent[]>();
    for (const threadId of uniqueThreadIds) {
      const events = folded.get(threadId) ?? cached.get(threadId) ?? [];
      result.set(
        threadId,
        events.map((event) => this.hydrateAttachments(event)),
      );
    }
    return result;
  }

  /**
   * Each thread's highest `global_sequence`, the key of
   * {@link sessionProjectionCache}, or `undefined` when no cache may be used
   * for this read. A read inside an open transaction is never cached: a
   * rollback would hand its global sequences to different events.
   */
  private sessionProjectionCacheMarks(
    threadIds: readonly string[],
  ): Map<string, number> | undefined {
    if (this.cachesDisabled || this.db.isTransaction) return undefined;
    return this.projectionHighWaters(threadIds);
  }

  private projectionHighWaters(threadIds: readonly string[]) {
    // One min/max-optimised index seek per thread, as a correlated subquery
    // in one statement (#4992). A `GROUP BY` over the same index walks every
    // row of each thread; a `get` per thread paid a statement round trip each.
    const statement = this.cachedStatement(
      `SELECT value AS threadId,
              (SELECT MAX(global_sequence) FROM orchestration_events
                WHERE thread_id = value) AS highWater
         FROM json_each(?)`,
    );
    const marks = new Map<string, number>();
    const rows = statement.all(JSON.stringify(threadIds)) as Array<{
      threadId: unknown;
      highWater: number | null;
    }>;
    for (const row of rows) {
      if (typeof row.threadId !== 'string') continue;
      if (typeof row.highWater === 'number')
        marks.set(row.threadId, row.highWater);
      else this.sessionProjectionCache.delete(row.threadId);
    }
    return marks;
  }

  private cachedSessionProjection(
    threadId: string,
    marks: ReadonlyMap<string, number>,
  ) {
    const highWater = marks.get(threadId);
    const entry = this.sessionProjectionCache.get(threadId);
    if (highWater === undefined || entry?.highWater !== highWater)
      return undefined;
    this.sessionProjectionCache.delete(threadId);
    this.sessionProjectionCache.set(threadId, entry);
    return entry;
  }

  private storeSessionProjection(
    threadId: string,
    marks: ReadonlyMap<string, number>,
    facts: { events?: readonly PersistedRuntimeEvent[]; eventCount?: number },
    oversized: boolean,
  ): void {
    const highWater = marks.get(threadId);
    if (highWater === undefined) return;
    const current = this.sessionProjectionCache.get(threadId);
    // A scan that cannot fit should refresh entries it already owns and fill
    // spare slots. Admitting the rest evicts the warm set, including the
    // projections just populated by the other half of the same read model.
    if (
      oversized &&
      current === undefined &&
      this.sessionProjectionCache.size >= SESSION_PROJECTION_CACHE_MAX
    )
      return;
    const kept = current?.highWater === highWater ? current : { highWater };
    this.sessionProjectionCache.delete(threadId);
    this.sessionProjectionCache.set(threadId, {
      ...kept,
      ...facts,
      ...(facts.events ? { events: facts.events.map(deepFreezeEvent) } : {}),
    });
    while (this.sessionProjectionCache.size > SESSION_PROJECTION_CACHE_MAX) {
      const oldest = this.sessionProjectionCache.keys().next().value;
      if (oldest === undefined) break;
      this.sessionProjectionCache.delete(oldest);
    }
  }

  /**
   * Complete history for a finite, caller-owned set of canonical methods.
   * This is intentionally a method allowlist rather than a row limit: a
   * Console emission or other durable fact written before a large transcript
   * remains observable. An empty method set is a caller bug, not an empty
   * result, because accepting it would make a missing classification look
   * like an honestly eventless thread.
   */
  listEventsByMethods(
    threadId: string,
    methods: readonly string[],
  ): PersistedRuntimeEvent[] {
    if (methods.length === 0) {
      throw new Error('An event-method query requires at least one method');
    }
    const placeholders = methods.map(() => '?').join(', ');
    return this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ? AND method IN (${placeholders})
           ORDER BY +sequence ASC`,
      )
      .all(threadId, ...methods)
      .map((row) => this.mapEventRow(row));
  }

  /**
   * #3158: one turn's events of a finite method set, oldest first, at most
   * `limit` rows, through the `(thread_id, turn_id, sequence)` index, so
   * reading a settled turn's output never scans the rest of a long Session or
   * an unbounded turn. A caller that must know whether the turn had more asks
   * for one row past its bound. `window: 'latest'` keeps the turn's last
   * `limit` rows instead of its first, still oldest first.
   */
  listTurnEventsByMethods(
    threadId: string,
    turnId: string,
    methods: readonly string[],
    limit: number,
    invocationId?: string,
    afterSequence = 0,
    window: 'earliest' | 'latest' = 'earliest',
  ): PersistedRuntimeEvent[] {
    if (methods.length === 0) {
      throw new Error('An event-method query requires at least one method');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 5_000) {
      throw new Error('A turn event read limit must be between 1 and 5000');
    }
    if (!Number.isInteger(afterSequence) || afterSequence < 0) {
      throw new Error('A turn event cursor must be a non-negative integer');
    }
    const placeholders = methods.map(() => '?').join(', ');
    const rows = (
      this.db
        .prepare(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ? AND turn_id = ? AND sequence > ? AND method IN (${placeholders})
             ${invocationId === undefined ? '' : "AND json_extract(payload, '$.invocationId') = ?"}
           ORDER BY sequence ${window === 'latest' ? 'DESC' : 'ASC'}
           LIMIT ?`,
        )
        .all(
          threadId,
          turnId,
          afterSequence,
          ...methods,
          ...(invocationId === undefined ? [] : [invocationId]),
          limit,
        ) as Record<string, unknown>[]
    ).map((row) => this.mapEventRow(row));
    return window === 'latest' ? rows.reverse() : rows;
  }

  listEventsByMethodsAfterSequence(
    threadId: string,
    methods: readonly string[],
    afterSequence: number,
    limit = 250,
  ): PersistedRuntimeEvent[] {
    if (methods.length === 0) {
      throw new Error('An event-method query requires at least one method');
    }
    if (!Number.isInteger(afterSequence) || afterSequence < 0) {
      throw new Error('An event-method cursor must be a non-negative integer');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
      throw new Error('An event-method page limit must be between 1 and 1000');
    }
    const select = `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
                    FROM orchestration_events`;
    // Merge ordered method seeks so sparse pages skip unrelated events and
    // dense pages stop at the limit without sorting payloads. Bound the SQL
    // size for larger lists and preserve IN semantics for repeated methods.
    if (methods.length <= 8) {
      const unique = [...new Set(methods)];
      const seek = `${select} INDEXED BY idx_events_history_projection
                    WHERE thread_id = ? AND method = ? AND sequence > ?`;
      const query = unique.map(() => seek).join(' UNION ALL ');
      return this.cachedStatement(`${query} ORDER BY sequence ASC LIMIT ?`)
        .all(
          ...unique.flatMap((method) => [threadId, method, afterSequence]),
          limit,
        )
        .map((row) => this.mapEventRow(row));
    }
    const placeholders = methods.map(() => '?').join(', ');
    return this.db
      .prepare(
        `${select}
           WHERE thread_id = ? AND method IN (${placeholders}) AND sequence > ?
           ORDER BY sequence ASC
           LIMIT ?`,
      )
      .all(threadId, ...methods, afterSequence, limit)
      .map((row) => this.mapEventRow(row));
  }

  /**
   * #2309: the durable facts the conversation activity projection seeds a
   * thread from, once per thread per process. Every read is index-backed
   * (`thread_id, sequence` / `thread_id, turn_id, sequence`) and reads tool
   * identity through `json_extract`, never a tool's (unbounded) output.
   *
   * - `head`: the thread's newest event (its global sequence and time).
   * - `openTurn`/`tools`: see {@link readOpenTurnActivitySeed}.
   * - `lastTool`: the thread's newest `tool.completed`.
   */
  readTurnActivitySeed(
    threadId: string,
    openTurnId: string | undefined,
    invocationId?: string,
  ): TurnActivitySeed {
    const head = this.db
      .prepare(
        `SELECT global_sequence, created_at FROM orchestration_events
         WHERE thread_id = ? ORDER BY sequence DESC LIMIT 1`,
      )
      .get(threadId) as
      | { global_sequence: number; created_at: string }
      | undefined;
    const lastTool = this.latestToolTerminalsForThreads([threadId]).get(
      threadId,
    );
    const open = openTurnId
      ? this.readOpenTurnActivitySeed(threadId, openTurnId, 2_000, invocationId)
      : { tools: [], toolsTruncated: false };
    return {
      ...(head
        ? {
            head: {
              globalSequence: Number(head.global_sequence),
              createdAt: head.created_at,
            },
          }
        : {}),
      ...open,
      ...(lastTool ? { lastTool } : {}),
    };
  }

  /**
   * Latest turn's tool identity only. Anchor to its first start: a steer
   * re-announces the same turn and must not discard that turn's last tool.
   */
  readCurrentTurnLatestTool(
    threadId: string,
    watermark: number,
  ): NonNullable<OrchestrationSessionEventWindow['latestTool']> | null {
    const started = this.db
      .prepare(
        `SELECT CASE WHEN length(CAST(turn_id AS BLOB)) BETWEEN 1 AND ?
                       THEN turn_id END AS turn_id
         FROM orchestration_events INDEXED BY idx_events_history_projection
         WHERE thread_id = ? AND method = 'turn.started' AND global_sequence <= ?
         ORDER BY sequence DESC LIMIT 1`,
      )
      .get(MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES, threadId, watermark) as
      | { turn_id: string | null }
      | undefined;
    if (!started?.turn_id) return null;
    const tool = this.db
      .prepare(
        `SELECT CASE WHEN json_type(payload, '$.toolName') = 'text'
                       AND length(CAST(json_extract(payload, '$.toolName') AS BLOB)) BETWEEN 1 AND ?
                       THEN json_extract(payload, '$.toolName') END AS name
         FROM orchestration_events INDEXED BY idx_events_history_projection
         WHERE thread_id = ? AND method = 'tool.started' AND turn_id = ?
           AND sequence > (
             SELECT sequence
             FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
             WHERE thread_id = ? AND turn_id = ? AND method = 'turn.started'
             ORDER BY sequence ASC LIMIT 1
           ) AND global_sequence <= ?
         ORDER BY sequence DESC LIMIT 1`,
      )
      .get(
        MAX_SESSION_ACTIVITY_TOOL_NAME_BYTES,
        threadId,
        started.turn_id,
        threadId,
        started.turn_id,
        watermark,
      ) as { name: string | null } | undefined;
    return typeof tool?.name === 'string'
      ? { turnId: started.turn_id, name: tool.name }
      : null;
  }

  readConsoleDeliveryProgress(threadId: string, scopeId: string): number {
    const row = this.db
      .prepare(
        `SELECT delivered_through
         FROM orchestration_console_delivery_progress
         WHERE thread_id = ? AND scope_id = ?`,
      )
      .get(threadId, scopeId) as { delivered_through?: number } | undefined;
    return Number(row?.delivered_through ?? 0);
  }

  writeConsoleDeliveryProgress(
    threadId: string,
    scopeId: string,
    deliveredThrough: number,
  ): void {
    if (!Number.isInteger(deliveredThrough) || deliveredThrough < 0) {
      throw new Error(
        'Console delivery progress must be a non-negative integer',
      );
    }
    this.db
      .prepare(
        `INSERT INTO orchestration_console_delivery_progress
          (thread_id, scope_id, delivered_through)
         VALUES (?, ?, ?)
         ON CONFLICT(thread_id, scope_id) DO UPDATE SET
           delivered_through = MAX(
             orchestration_console_delivery_progress.delivered_through,
             excluded.delivered_through
           )`,
      )
      .run(threadId, scopeId, deliveredThrough);
  }

  /**
   * The source event named by a recovery intent.  The persisted event id is
   * already unique, so a thread-scoped point lookup is both complete and
   * bounded.
   */
  /**
   * The stored `tool.started` events of `threadId` whose call id is one of
   * `callIds`: the calls an approval request gates
   * (`requestBoundCallIds`). Reference-only form.
   */
  boundToolStartedEvents(
    threadId: string,
    callIds: readonly string[],
  ): CanonicalRuntimeEvent[] {
    if (callIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
           FROM orchestration_events
          WHERE thread_id = ? AND method = 'tool.started'
            AND json_extract(payload, '$.toolCallId') IN (${callIds.map(() => '?').join(', ')})
          ORDER BY sequence DESC
          LIMIT 16`,
      )
      .all(threadId, ...callIds);
    // The newest 16 (a re-emitted call's latest arguments are what runs),
    // returned oldest first.
    return rows.reverse().map((row) => this.mapEventRow(row, false).payload);
  }

  /**
   * The stored, reference-only form of one event: what the live bus and SSE
   * carry (out-of-line content stays a reference, attachments stay blob
   * references). For publishers that appended a raw event and must emit what
   * was stored, never the raw value.
   */
  storedLiveEvent(
    threadId: string,
    eventId: string,
  ): CanonicalRuntimeEvent | undefined {
    const row = this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND id = ?
         LIMIT 1`,
      )
      .get(threadId, eventId);
    return row ? this.mapEventRow(row, false).payload : undefined;
  }

  recordedMcpAppCompletion(threadId: string, eventId: string) {
    const event = this.storedLiveEvent(threadId, eventId);
    if (
      event?.method !== 'tool.completed' ||
      event.status !== 'success' ||
      event.error ||
      event.outputReceipt?.truncated ||
      !event.mcpAppResourceUri ||
      !isSuccessfulMcpResult(event.output) ||
      Buffer.byteLength(JSON.stringify(event)) >
        SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES
    )
      return undefined;
    return { ...event, mcpAppResourceUri: event.mcpAppResourceUri };
  }

  recordedMcpAppArguments(
    event: NonNullable<ReturnType<EventStore['recordedMcpAppCompletion']>>,
  ) {
    const row = this.db
      .prepare(
        `SELECT payload, method FROM (
         SELECT payload, method, turn_id, sequence
           FROM orchestration_events
          WHERE thread_id = ? AND sequence < (
            SELECT sequence FROM orchestration_events WHERE id = ?
          )
          ORDER BY sequence DESC LIMIT ?
       )
       WHERE turn_id IS ? AND method IN ('tool.started', 'tool.completed')
         AND json_extract(payload, '$.toolCallId') = ?
       ORDER BY sequence DESC LIMIT 1`,
      )
      .get(
        event.threadId,
        event.eventId,
        SESSION_EVENT_WINDOW_MAX_EVENTS,
        event.turnId ?? null,
        event.toolCallId,
      ) as { payload: string; method: string } | undefined;
    if (
      row?.method !== 'tool.started' ||
      Buffer.byteLength(row.payload) > SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES
    )
      return undefined;
    const start = JSON.parse(row.payload);
    return start.toolName === event.toolName && !start.spilledContent
      ? start.arguments
      : undefined;
  }

  eventById(
    threadId: string,
    eventId: string,
  ): PersistedRuntimeEvent | undefined {
    const row = this.retention.read(threadId, (db) =>
      db
        .prepare(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ? AND id = ? LIMIT 1`,
        )
        .get(threadId, eventId),
    );
    return row ? this.mapEventRow(row) : undefined;
  }

  /**
   * Descriptor-only point lookup for a pinned authored input. Event ids are
   * globally unique (`orchestration_events.id` is the primary key); threadId
   * remains in the result for authorization and lineage validation. This SQL
   * never selects payload or attachment bytes and never hydrates blobs.
   */
  userInputEventById(eventId: string): UserInputEventDescriptor | undefined {
    if (!hasBoundedDescriptorText(eventId, MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES))
      return undefined;
    const row = this.db
      .prepare(
        `SELECT method, ${USER_INPUT_DESCRIPTOR_COLUMNS_SQL}
           FROM orchestration_events
          WHERE id = ?`,
      )
      .get(eventId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const fields = USER_INPUT_DESCRIPTOR_FIELD_EXPRESSIONS.map(
      (_expression, index) => row[`f${index}`],
    );
    const method = row.method;
    // The same rule the inventory listing filters by, so whatever the listing
    // offers this serves, and whatever this refuses was never listed.
    const descriptor = parseUserInputDescriptorFields(
      ...(fields as Parameters<typeof parseUserInputDescriptorFields>),
    );
    if (!descriptor) throw new Error('Invalid user-input event descriptor');
    return { ...descriptor, method: method as string };
  }

  /**
   * Descriptor-only point lookup for one owner-issued terminal tool result.
   * This intentionally selects the exact fields the Thread adapter owns; it
   * does not replay a Session, hydrate attachments, or expose call arguments.
   */
  toolCompletedEventById(
    threadId: string,
    eventId: string,
  ):
    | {
        eventId: string;
        threadId: string;
        turnId?: string;
        method: string;
        toolCallId?: string;
        toolName?: string;
        status?: string;
        output?: unknown;
        error?: string;
        policyDenied?: boolean;
      }
    | undefined {
    const row = this.db
      .prepare(
        `SELECT id, thread_id, turn_id, method,
                json_type(payload, '$.toolCallId') AS tool_call_id_type,
                CASE WHEN json_type(payload, '$.toolCallId') = 'text'
                   AND length(CAST(json_extract(payload, '$.toolCallId') AS BLOB)) <= ?
                  THEN json_extract(payload, '$.toolCallId') ELSE NULL END AS tool_call_id,
                CASE WHEN json_type(payload, '$.toolCallId') = 'text'
                   AND length(CAST(json_extract(payload, '$.toolCallId') AS BLOB)) > ?
                  THEN 1 ELSE 0 END AS tool_call_id_over_limit,
                json_type(payload, '$.toolName') AS tool_name_type,
                CASE WHEN json_type(payload, '$.toolName') = 'text'
                   AND length(CAST(json_extract(payload, '$.toolName') AS BLOB)) <= ?
                  THEN json_extract(payload, '$.toolName') ELSE NULL END AS tool_name,
                CASE WHEN json_type(payload, '$.toolName') = 'text'
                   AND length(CAST(json_extract(payload, '$.toolName') AS BLOB)) > ?
                  THEN 1 ELSE 0 END AS tool_name_over_limit,
                json_extract(payload, '$.status') AS status,
                ${spilledTypeSql('$.output')} AS output_type,
                CASE
                  WHEN ${spilledTypeSql('$.output')} = 'text'
                   AND length(CAST(${spilledTextSql('$.output', 'orchestration_events.thread_id')} AS BLOB)) <= ?
                    THEN ${spilledTextSql('$.output', 'orchestration_events.thread_id')}
                  ELSE NULL
                END AS output,
                CASE
                  WHEN ${spilledTypeSql('$.output')} = 'text'
                   AND length(CAST(${spilledTextSql('$.output', 'orchestration_events.thread_id')} AS BLOB)) > ?
                    THEN 1
                  ELSE 0
                END AS output_over_limit,
                ${spilledTypeSql('$.error')} AS error_type,
                CASE WHEN ${spilledTypeSql('$.error')} = 'text'
                   AND length(CAST(${spilledTextSql('$.error', 'orchestration_events.thread_id')} AS BLOB)) <= ?
                    THEN ${spilledTextSql('$.error', 'orchestration_events.thread_id')} ELSE NULL END AS error,
                CASE WHEN ${spilledTypeSql('$.error')} = 'text'
                   AND length(CAST(${spilledTextSql('$.error', 'orchestration_events.thread_id')} AS BLOB)) > ?
                    THEN 1 ELSE 0 END AS error_over_limit,
                json_type(payload, '$.policyDenied') AS policy_denied_type,
                json_extract(payload, '$.policyDenied') AS policy_denied
           FROM orchestration_events
          WHERE thread_id = ? AND id = ? AND json_valid(payload)
          LIMIT 1`,
      )
      .get(
        MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_ID_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_LABEL_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_LABEL_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_OUTPUT_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_OUTPUT_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_OUTPUT_BYTES,
        MAX_TOOL_RESULT_DESCRIPTOR_OUTPUT_BYTES,
        threadId,
        eventId,
      ) as
      | {
          id: unknown;
          thread_id: unknown;
          turn_id: unknown;
          method: unknown;
          tool_call_id_type: unknown;
          tool_call_id: unknown;
          tool_call_id_over_limit: unknown;
          tool_name_type: unknown;
          tool_name: unknown;
          tool_name_over_limit: unknown;
          status: unknown;
          output_type: unknown;
          output: unknown;
          output_over_limit: unknown;
          error_type: unknown;
          error: unknown;
          error_over_limit: unknown;
          policy_denied_type: unknown;
          policy_denied: unknown;
        }
      | undefined;
    if (!row) return undefined;
    if (
      typeof row.id !== 'string' ||
      typeof row.thread_id !== 'string' ||
      typeof row.method !== 'string' ||
      (row.turn_id !== null && typeof row.turn_id !== 'string') ||
      row.tool_call_id_type !== 'text' ||
      (row.tool_call_id !== null && typeof row.tool_call_id !== 'string') ||
      (row.tool_call_id_over_limit !== 0 &&
        row.tool_call_id_over_limit !== 1) ||
      row.tool_name_type !== 'text' ||
      (row.tool_name !== null && typeof row.tool_name !== 'string') ||
      (row.tool_name_over_limit !== 0 && row.tool_name_over_limit !== 1) ||
      (row.status !== null && typeof row.status !== 'string') ||
      (row.error_type !== null && row.error_type !== 'text') ||
      (row.error !== null && typeof row.error !== 'string') ||
      (row.output_type !== null && typeof row.output_type !== 'string') ||
      (row.output_over_limit !== 0 && row.output_over_limit !== 1) ||
      (row.error_over_limit !== 0 && row.error_over_limit !== 1) ||
      (row.policy_denied_type !== null &&
        row.policy_denied_type !== 'true' &&
        row.policy_denied_type !== 'false') ||
      (row.policy_denied_type === 'true' && row.policy_denied !== 1) ||
      (row.policy_denied_type === 'false' && row.policy_denied !== 0)
    )
      return undefined;
    if (
      row.tool_call_id_over_limit === 1 ||
      row.tool_name_over_limit === 1 ||
      row.output_over_limit === 1 ||
      row.error_over_limit === 1
    )
      return undefined;
    // Source structured values never cross this descriptor.
    const output = row.output_type === 'text' ? row.output : undefined;
    return {
      eventId: row.id,
      threadId: row.thread_id,
      ...(typeof row.turn_id === 'string' ? { turnId: row.turn_id } : {}),
      method: row.method,
      ...(typeof row.tool_call_id === 'string'
        ? { toolCallId: row.tool_call_id }
        : {}),
      ...(typeof row.tool_name === 'string' ? { toolName: row.tool_name } : {}),
      ...(typeof row.status === 'string' ? { status: row.status } : {}),
      ...(output === undefined ? {} : { output }),
      ...(typeof row.error === 'string' ? { error: row.error } : {}),
      ...(row.policy_denied_type === 'true' ? { policyDenied: true } : {}),
    };
  }

  /**
   * Persist the exact envelope the live fold produced. The conflict update
   * makes duplicate terminal delivery harmless while keeping the latest
   * complete fold available after a restart.
   */
  upsertTurnProvenance(envelope: TurnProvenanceEnvelope): void {
    const serialized = JSON.stringify(envelope);
    this.db
      .prepare(
        `INSERT INTO orchestration_turn_provenance
          (thread_id, turn_id, envelope, envelope_bytes)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(thread_id, turn_id) DO UPDATE SET
           envelope = excluded.envelope,
           envelope_bytes = excluded.envelope_bytes`,
      )
      .run(
        envelope.sessionId,
        envelope.turnId,
        serialized,
        Buffer.byteLength(serialized),
      );
  }

  /** Narrow persisted lookup for replay/preflight. Undefined discloses rows written before this projection existed. */
  readTurnProvenance(
    threadId: string,
    turnId: string,
  ): TurnProvenanceEnvelope | undefined {
    const row = this.db
      .prepare(
        `SELECT envelope FROM orchestration_turn_provenance
         WHERE thread_id = ? AND turn_id = ?`,
      )
      .get(threadId, turnId) as { envelope?: string } | undefined;
    return row?.envelope
      ? (JSON.parse(row.envelope) as TurnProvenanceEnvelope)
      : undefined;
  }

  /**
   * #3075: each conversation's content version, the highest
   * `global_sequence` of a readable transcript event (`isReadableContentEvent`)
   * on any Session in its lineage, from the maintained
   * `orchestration_thread_content` projection: one primary-key lookup per
   * Session, never a history scan. Lifecycle bookkeeping never moves it. A
   * conversation with no readable content yet is absent. Callers pass the
   * ids of one bounded page.
   */
  readConversationContentVersions(
    conversationIds: readonly string[],
  ): Map<string, number> {
    const result = new Map<string, number>();
    if (conversationIds.length === 0) return result;
    const rows = this.db
      .prepare(
        `SELECT cs.conversation_id AS conversation_id,
                MAX(tc.content_sequence) AS content_sequence
         FROM orchestration_conversation_sessions cs
         JOIN orchestration_thread_content tc ON tc.thread_id = cs.session_id
         WHERE cs.conversation_id IN (${conversationIds.map(() => '?').join(', ')})
         GROUP BY cs.conversation_id`,
      )
      .all(...conversationIds) as {
      conversation_id: string;
      content_sequence: number | null;
    }[];
    for (const row of rows)
      if (row.content_sequence !== null)
        result.set(row.conversation_id, Number(row.content_sequence));
    return result;
  }

  /** The store's current high-water `global_sequence`. */
  currentGlobalSequence(): number {
    const row = this.db
      .prepare(
        'SELECT high_water FROM orchestration_stream_identity WHERE singleton = 1',
      )
      .get() as { high_water: number | null } | undefined;
    return Number(row?.high_water ?? 0);
  }

  /**
   * #5868: what one milestone read examines. It looks at the next `examine`
   * events after `after`, in `global_sequence` order, and returns the ones
   * that can be a milestone: a turn's end (`turn.completed`, `turn.aborted`,
   * `runtime.error`) or an opened request (`request.opened`). No payload is
   * read here.
   *
   * Both statements are pinned to `idx_events_global_sequence`: the first is
   * an index-only range seek that stops after `examine` entries, and the
   * second a range seek bounded by the last of them, so no read reaches past
   * the window whatever the rest of the store holds. `last` is the position
   * of the last event examined (`after` when there was none). `head` is the
   * store's high-water mark, read in the same read transaction as the window:
   * when the window is not full, nothing the record holds lies between `last`
   * and `head` but positions that no longer hold events (a deleted Session's
   * tail), so a reader may move to `head`.
   */
  scanMilestoneEvents(
    after: number,
    examine: number,
  ): {
    last: number;
    head: number;
    examined: number;
    events: Array<{
      globalSequence: number;
      threadId: string;
      turnId?: string;
      provider: string;
      method: string;
      at: string;
    }>;
  } {
    if (!Number.isSafeInteger(after) || after < 0)
      throw new Error(
        'A milestone read position must be a non-negative integer',
      );
    if (!Number.isSafeInteger(examine) || examine < 1 || examine > 10_000)
      throw new Error('A milestone read examines from 1 to 10000 events');
    const own = !this.db.isTransaction;
    if (own) this.db.exec('BEGIN');
    try {
      const head = this.headGlobalSequence();
      const window = this.cachedStatement(
        `SELECT COUNT(*) AS examined, MAX(global_sequence) AS last FROM (
         SELECT global_sequence FROM orchestration_events
           INDEXED BY idx_events_global_sequence
          WHERE global_sequence > ? ORDER BY global_sequence LIMIT ?)`,
      ).get(after, examine) as { examined: number; last: number | null };
      const examined = Number(window.examined);
      if (examined === 0 || window.last === null)
        return { last: after, head, examined: 0, events: [] };
      const last = Number(window.last);
      const rows = this.cachedStatement(
        `SELECT global_sequence, thread_id, turn_id, provider, method, created_at, observed_at
         FROM orchestration_events INDEXED BY idx_events_global_sequence
        WHERE global_sequence > ? AND global_sequence <= ?
          AND method IN ('turn.completed', 'turn.aborted', 'runtime.error', 'request.opened')
        ORDER BY global_sequence`,
      ).all(after, last) as Array<{
        global_sequence: number;
        thread_id: string;
        turn_id: string | null;
        provider: string;
        method: string;
        created_at: string;
        observed_at: string | null;
      }>;
      return {
        last,
        head,
        examined,
        events: rows.map((row) => ({
          globalSequence: Number(row.global_sequence),
          threadId: row.thread_id,
          ...(row.turn_id ? { turnId: row.turn_id } : {}),
          provider: row.provider,
          method: row.method,
          at: row.observed_at ?? row.created_at,
        })),
      };
    } finally {
      if (own) this.db.exec('COMMIT');
    }
  }

  /**
   * #5868: what a milestone needs to know of one turn-ending event, read by
   * its position (`idx_events_global_sequence`): the two payload fields that
   * tell how it ended. Whether the turn had an earlier terminal event (the
   * server's own classification, `canonicalTerminalOutcome`) is looked for
   * among the `lookback` events of the same Session and turn that immediately
   * precede it, newest first, through `idx_events_thread_turn_sequence`; the
   * look stops at the first terminal one. A turn's milestone is its first
   * terminal event, so one that has an earlier one in reach is not a
   * milestone. `visited` is the number of rows the look read (0 to
   * `lookback`), for a test of the bound.
   */
  readMilestoneTurnEnd(
    globalSequence: number,
    lookback: number,
  ): {
    finishReason?: string;
    retriable?: boolean;
    earlierEnd: boolean;
    visited: number;
  } {
    if (!Number.isSafeInteger(lookback) || lookback < 1 || lookback > 10_000)
      throw new Error('A milestone lookback is from 1 to 10000 events');
    const row = this.cachedStatement(
      `SELECT json_extract(payload, '$.finishReason') AS finish_reason,
              json_extract(payload, '$.retriable') AS retriable,
              thread_id, turn_id, sequence
         FROM orchestration_events INDEXED BY idx_events_global_sequence
        WHERE global_sequence = ? AND json_valid(payload)`,
    ).get(globalSequence) as
      | {
          finish_reason: unknown;
          retriable: unknown;
          thread_id: string;
          turn_id: string | null;
          sequence: number;
        }
      | undefined;
    let visited = 0;
    let earlierEnd = false;
    if (row?.turn_id) {
      const earlier = this.cachedStatement(
        `SELECT method, provider,
                CASE WHEN method = 'runtime.error' AND json_valid(payload)
                     THEN COALESCE(json_extract(payload, '$.retriable'), 0)
                END AS retriable
           FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
          WHERE thread_id = ? AND turn_id = ? AND sequence < ?
          ORDER BY sequence DESC LIMIT ?`,
      ).iterate(
        row.thread_id,
        row.turn_id,
        row.sequence,
        lookback,
      ) as Iterator<{
        method: string;
        provider: string;
        retriable: unknown;
      }>;
      try {
        for (let step = earlier.next(); !step.done; step = earlier.next()) {
          visited += 1;
          if (
            canonicalTerminalOutcome({
              method: step.value.method,
              turnId: row.turn_id,
              provider: step.value.provider,
              ...(step.value.retriable === 1 ? { retriable: true } : {}),
            })
          ) {
            earlierEnd = true;
            break;
          }
        }
      } finally {
        earlier.return?.();
      }
    }
    return {
      ...(typeof row?.finish_reason === 'string'
        ? { finishReason: row.finish_reason }
        : {}),
      ...(row?.retriable === 1 || row?.retriable === true
        ? { retriable: true }
        : {}),
      earlierEnd,
      visited,
    };
  }

  /**
   * #3075: bumps the Session's content version in the same write that
   * appends readable transcript content, monotonically.
   */
  private projectThreadContent(
    event: CanonicalRuntimeEvent,
    globalSequence: number,
  ): void {
    if (!isReadableContentEvent(event)) return;
    this.cachedStatement(
      `INSERT INTO orchestration_thread_content (thread_id, content_sequence)
         VALUES (?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           content_sequence = MAX(content_sequence, excluded.content_sequence)`,
    ).run(event.threadId, globalSequence);
  }

  /**
   * #3075: the upgrade fence, the migration's immutable cutoff: the
   * store-wide `global_sequence` recorded when the content projection's
   * migration began, before its first batch. Every event at or below it
   * existed before content versions were kept (a contiguous prefix by
   * construction); content appended after it is projected but never inside
   * it. `undefined` until the migration completes.
   */
  contentUpgradeFence(): number | undefined {
    const row = this.db
      .prepare(
        `SELECT cutoff_sequence FROM orchestration_thread_content_migration
         WHERE singleton = 1 AND completed_at IS NOT NULL`,
      )
      .get() as { cutoff_sequence: number } | undefined;
    return row === undefined ? undefined : Number(row.cutoff_sequence);
  }

  /**
   * #3075: the content-version projection, and its migration from an
   * existing history.
   *
   * The cutoff is written once, atomically, before the first batch; a
   * resume or a second initializer reads that same cutoff and never
   * recomputes it, and completion never changes it. The backfill walks the
   * store's threads in id order: each thread's version is its newest readable
   * event at or below the cutoff, found by walking back over the thread's
   * own index, so the whole backfill reads each thread's tail once instead
   * of rescanning the table per batch. Each bounded batch of threads re-reads
   * the thread cursor and completion under its own writer lock (doing
   * nothing once another initializer has finished) and commits with its
   * progress, so an interrupted start resumes after the last committed
   * thread. Content appended after the cutoff is projected by its own
   * append. The MAX merge makes re-projecting a thread harmless, which is
   * why a home that began the earlier global-sequence pass (its
   * `cursor_sequence` part-way, no thread cursor) simply runs the thread
   * pass from the first thread.
   *
   * It runs while the store opens. A failure (a writer holding the lock past
   * `busy_timeout`, an interrupted batch) fails the open, which leaves no
   * store; the next open reuses the durable cutoff and resumes at the
   * committed thread cursor.
   */
  private ensureThreadContentProjection(): void {
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS orchestration_thread_content (
         thread_id TEXT NOT NULL PRIMARY KEY,
         content_sequence INTEGER NOT NULL
       );
       CREATE TABLE IF NOT EXISTS orchestration_thread_content_migration (
         singleton INTEGER NOT NULL PRIMARY KEY CHECK (singleton = 1),
         cutoff_sequence INTEGER NOT NULL CHECK (cutoff_sequence >= 0),
         cursor_sequence INTEGER NOT NULL
           CHECK (cursor_sequence >= 0 AND cursor_sequence <= cutoff_sequence),
         completed_at TEXT,
         cursor_thread_id TEXT
       );`,
    );
    this.faults.threadContentMigrationStart?.();
    // The cutoff is written once: a resume or a second initializer reuses it.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // A home that began the earlier global-sequence pass has no thread
      // cursor column; adding it under the writer lock keeps two
      // initializers from racing to add it.
      const hasThreadCursor = (
        this.db
          .prepare('PRAGMA table_info(orchestration_thread_content_migration)')
          .all() as { name: string }[]
      ).some((column) => column.name === 'cursor_thread_id');
      if (!hasThreadCursor)
        this.db.exec(
          'ALTER TABLE orchestration_thread_content_migration ADD COLUMN cursor_thread_id TEXT',
        );
      const begun = this.db
        .prepare(
          'SELECT 1 AS begun FROM orchestration_thread_content_migration WHERE singleton = 1',
        )
        .get();
      if (!begun)
        this.db
          .prepare(
            `INSERT INTO orchestration_thread_content_migration
               (singleton, cutoff_sequence, cursor_sequence)
             VALUES (1, ?, 0)`,
          )
          .run(this.currentGlobalSequence());
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const readMigration = this.db.prepare(
      `SELECT cutoff_sequence, cursor_thread_id, completed_at
       FROM orchestration_thread_content_migration WHERE singleton = 1`,
    );
    const firstThread = this.db.prepare(
      'SELECT MIN(thread_id) AS thread_id FROM orchestration_events',
    );
    const nextThread = this.db.prepare(THREAD_CONTENT_BACKFILL_NEXT_THREAD_SQL);
    const project = this.db.prepare(THREAD_CONTENT_BACKFILL_PROJECT_SQL);
    const advance = this.db.prepare(
      `UPDATE orchestration_thread_content_migration
       SET cursor_thread_id = ?
       WHERE singleton = 1 AND completed_at IS NULL`,
    );
    // Completion leaves the legacy sequence cursor at the cutoff, so the
    // row reads finished to any reader of either cursor.
    const complete = this.db.prepare(
      `UPDATE orchestration_thread_content_migration
       SET cursor_thread_id = ?, cursor_sequence = cutoff_sequence,
           completed_at = ?
       WHERE singleton = 1 AND completed_at IS NULL`,
    );
    const threadOf = (row: unknown): string | null =>
      (row as { thread_id: string | null } | undefined)?.thread_id ?? null;
    while (true) {
      let cursor: string | null;
      let finished: boolean;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const migration = readMigration.get() as {
          cutoff_sequence: number;
          cursor_thread_id: string | null;
          completed_at: string | null;
        };
        if (migration.completed_at !== null) {
          this.db.exec('COMMIT');
          return;
        }
        const cutoff = Number(migration.cutoff_sequence);
        cursor = migration.cursor_thread_id;
        let thread = threadOf(
          cursor === null ? firstThread.get() : nextThread.get(cursor),
        );
        for (
          let projected = 0;
          thread !== null && projected < THREAD_CONTENT_BACKFILL_BATCH;
          projected += 1
        ) {
          project.run(thread, cutoff);
          cursor = thread;
          thread = threadOf(nextThread.get(thread));
        }
        finished = thread === null;
        if (finished) complete.run(cursor, new Date().toISOString());
        else advance.run(cursor);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      if (finished) return;
      // A batch that did not finish projected at least one thread.
      this.faults.threadContentBackfillBatch?.(cursor as string);
    }
  }

  private historyWorker(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.isClosed) throw new Error('Session inventory reader closed');
    if (this.databasePath === ':memory:' || this.db.isTransaction)
      return undefined;
    this.sessionInventory ??= new SessionInventoryReader(this.databasePath);
    return this.sessionInventory;
  }

  rankConversationHistory(query: HistoryQuery, signal?: AbortSignal) {
    return (
      this.historyWorker(signal)?.rankHistory(query, signal) ??
      new WorkerProjectionReader(this.db).rankHistory(query)
    );
  }

  conversationHistoryFacts(selection: HistorySelection, signal?: AbortSignal) {
    return (
      this.historyWorker(signal)?.historyFacts(selection, signal) ??
      new WorkerProjectionReader(this.db).historyFacts(
        selection,
        this.retention,
      )
    );
  }

  /** Whether a ranked page still holds, read on the owning connection. */
  historyCurrent(
    ranked: Pick<
      ReturnType<WorkerProjectionReader['rankHistory']>,
      'revision' | 'stamp' | 'page'
    >,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (this.isClosed) throw new Error('Session inventory reader closed');
    return (
      inventoryRevision(this.db) === ranked.revision ||
      new WorkerProjectionReader(this.db).historyStamp(
        ranked.page.records.map((row) => row.threadId),
      ) === ranked.stamp
    );
  }

  // Only cold activity seeds outlive a page. A local append already seeded
  // by the commit observer wins. A peer append needs a fresh durable seed.
  staleHistorySeeds(
    activity: ReadonlyMap<string, TurnActivitySeed>,
    cold: readonly string[],
  ) {
    const marks = this.projectionHighWaters(cold);
    return cold.filter(
      (id) =>
        !activity.has(id) ||
        activity.get(id)?.head?.globalSequence !== marks.get(id),
    );
  }

  assertConversationHistoryReady() {
    const upgrade = this.db
      .prepare(
        `SELECT status FROM orchestration_conversation_history_upgrade WHERE id = 1`,
      )
      .get() as { status: string } | undefined;
    if (upgrade?.status !== 'complete') {
      throw new Error('Conversation history upgrade is incomplete');
    }
  }

  readConversationHistoryUpgrade(): ConversationHistoryUpgrade {
    this.assertConversationHistoryReady();
    const quarantined = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM orchestration_conversation_history_quarantine`,
      )
      .get() as { count: number };
    return { status: 'complete', quarantinedCount: quarantined.count };
  }

  listConversationHistoryQuarantine(): ConversationHistoryQuarantineRecord[] {
    return this.db
      .prepare(
        `SELECT thread_id, reason, recorded_at
         FROM orchestration_conversation_history_quarantine
         ORDER BY recorded_at ASC, thread_id ASC`,
      )
      .all()
      .map((row: any) => ({
        threadId: row.thread_id,
        reason: row.reason as 'unbound',
        recordedAt: row.recorded_at,
      }));
  }

  /**
   * Accurate event count for a thread without materializing any row payload
   * (archive#1867). `COUNT(*)` over the `(thread_id, sequence)` index is a
   * bounded index-only read; `listEvents(threadId).length` would materialize
   * and JSON.parse every payload synchronously on the event loop, which is the
   * `.all()` that wedged the server on a thread with tens of thousands of
   * events.
   */
  countEventsByThread(threadId: string): number {
    const archived = this.retention.archivedEventCount(threadId);
    if (archived !== undefined) return archived;
    const row = this.cachedStatement(
      `SELECT COUNT(*) AS c
         FROM orchestration_events
         WHERE thread_id = ?`,
    ).get(threadId) as { c: number };
    return row.c;
  }

  /**
   * Batched sibling of {@link countEventsByThread} (archive#4466): a bounded
   * `GROUP BY` query per {@link EVENT_STORE_BATCH_CHUNK_SIZE}-sized chunk of
   * requested thread ids, instead of one `COUNT(*)` round trip per thread. A
   * thread with zero events is absent from SQLite's `GROUP BY` result, so
   * callers read a missing entry as zero — the same answer
   * `countEventsByThread` gives a threadless id.
   */
  countEventsByThreads(
    threadIds: readonly string[],
    observe?: (outcome: SessionProjectionCacheOutcome) => void,
  ): Map<string, number> {
    const uniqueThreadIds = [...new Set(threadIds)];
    if (uniqueThreadIds.length === 0) {
      observe?.({ refreshed: 0, reused: 0 });
      return new Map();
    }
    const marks = this.sessionProjectionCacheMarks(uniqueThreadIds);
    if (!marks) {
      observe?.({ refreshed: uniqueThreadIds.length, reused: 0 });
      return this.queryEventCountsByThreads(uniqueThreadIds);
    }
    // #4992: a count only moves with the thread's mark, so only threads whose
    // mark moved are counted again. A thread without a mark has no events.
    const counts = new Map<string, number>();
    const stale: string[] = [];
    for (const threadId of uniqueThreadIds) {
      if (!marks.has(threadId)) continue;
      const cached = this.cachedSessionProjection(threadId, marks)?.eventCount;
      if (cached === undefined) stale.push(threadId);
      else counts.set(threadId, cached);
    }
    // A thread without a mark has no events and needs no query: neither.
    observe?.({ refreshed: stale.length, reused: counts.size });
    const counted = this.queryEventCountsByThreads(stale);
    const oversized = marks.size > SESSION_PROJECTION_CACHE_MAX;
    for (const threadId of stale) {
      const eventCount = counted.get(threadId) ?? 0;
      this.storeSessionProjection(threadId, marks, { eventCount }, oversized);
      if (eventCount > 0) counts.set(threadId, eventCount);
    }
    return counts;
  }

  /**
   * The `limit` most recent events for a thread, in ascending sequence order
   * (archive#1867). Bounds the synchronous `.all()` so a thread with a very
   * large event log cannot hold the event loop — the unbounded
   * `listEvents(threadId)` over such a thread is what produced 341/2354 main-
   * thread samples inside `sqlite3_step` and stalled the whole server. Reads
   * `DESC LIMIT ?` (the tail) and reverses to ASC so callers' sequential folds
   * see events in the same order `listEvents` returns them. Pair with
   * {@link countEventsByThread} for an accurate `eventCount` that does not
   * depend on how many rows were materialized.
   */
  listRecentEventsByThread(
    threadId: string,
    limit: number,
  ): PersistedRuntimeEvent[] {
    const rows = this.retention.read(threadId, (db) =>
      db
        .prepare(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ?
         ORDER BY sequence DESC
         LIMIT ?`,
        )
        .all(threadId, limit),
    );
    return rows.reverse().map((row) => this.mapEventRow(row));
  }

  /**
   * The thread's owner, or `undefined` when no ownership-shaped event on it
   * carries one (archive#3495).
   *
   * `SessionAuthorization.sessionOwnerUserId()` is the `/events` SSE route's
   * per-event, per-connected-client authorization gate, and it deliberately
   * never caches a NEGATIVE result — so on a read-only-attached thread (which
   * never carries `metadata.userId`) every single event re-ran this read.
   * archive#1867 narrowed it from `listEvents(threadId)` to the
   * ownership-shaped methods, but the read stayed UNBOUNDED and still
   * materialized every matching payload. Measured against the live 694 MB
   * store's hot thread: 517,718 rows in 2,146 ms (rss 45 MB -> 893 MB), then
   * `JSON.parse` on all 517,718 payloads (+661 ms, rss -> 1,206 MB), to read
   * one field off each and return `undefined`. That is what took the backend
   * from 618 MB to 2.7 GB in ten seconds and made the readiness probe time
   * out (677 supervisor restarts in a day).
   *
   * The whole predicate is therefore pushed into SQL and the result is capped
   * at one row: the JS loop kept the FIRST ownership-shaped event carrying a
   * string `metadata.userId` in `created_at DESC, sequence DESC` order, and
   * `ORDER BY ... LIMIT 1` under the same predicate keeps exactly that row.
   * The ordering is byte-identical to the scan it replaces, so the "same
   * rows, same order, same first hit" argument needs no invariant proof.
   *
   * Three WHERE terms that look redundant and are not:
   * - `json_valid(payload)` — `json_extract` RAISES on a non-JSON payload, so
   *   without this an unparseable row anywhere on the thread turns an
   *   authorization check into a thrown error. It is also what makes the
   *   partial index buildable (see the migration).
   * - `... IS NOT NULL` — verbatim the partial index's own WHERE clause.
   *   SQLite only uses a partial index when a query term is identical to (or
   *   provably implies) that clause, and the `typeof(...)` form below is NOT
   *   recognised as implying it.
   * - `json_type(payload, '$.metadata.userId') = 'text'` — the JS predicate
   *   this replaces (`typeof event.metadata?.userId === 'string'`), asked of
   *   the JSON type rather than of SQLite's storage type. Without it a
   *   non-string `userId` would be returned where the loop skipped it and
   *   kept scanning.
   *
   *   Deliberately NOT `typeof(json_extract(...)) = 'text'`, which is what
   *   this shipped as first and is NOT the same predicate: `json_extract`
   *   returns the SERIALIZED JSON TEXT of an object or array, so `typeof`
   *   reads both as `'text'` and the read resolves the literal string
   *   `'{"a":1}'` as the owner. `cacheSessionOwner` then caches that, and
   *   `canReadSession` matches it against no real user — the genuine owner is
   *   locked out of their own session, cached, where the loop would have
   *   skipped that row and kept scanning to an older one that may carry the
   *   real owner. Measured shape by shape on this SQLite build (3.53.3):
   *
   *     value in payload | json_extract | typeof  | json_type | JS loop
   *     "alice"          | 'alice'      | text    | text      | keeps
   *     {"a":1}          | '{"a":1}'    | text    | object    | skips
   *     [1,2]            | '[1,2]'      | text    | array     | skips
   *     42               | 42           | integer | integer   | skips
   *     1.5              | 1.5          | real    | real      | skips
   *     true             | 1            | integer | true      | skips
   *     false            | 0            | integer | false     | skips
   *     null             | NULL         | null    | null      | skips
   *     (absent)         | NULL         | null    | NULL      | skips
   *
   *   So the claim is EQUIVALENCE OVER THE SHAPES ENUMERATED ABOVE — the
   *   nine a `Record<string, unknown>` metadata bag can put at that path —
   *   not a proof over every value SQLite's JSON parser can produce. It is a
   *   weaker claim than "verbatim the JS predicate", which is what this
   *   comment used to say and which the `typeof` form did not earn.
   *
   *   The term is a residual either way — it is not part of the index key and
   *   not the index's own WHERE clause — so it does not change the plan.
   *   Verified rather than assumed, with `EXPLAIN QUERY PLAN` on both forms
   *   over the migrated schema: both emit exactly
   *   `SEARCH orchestration_events USING INDEX idx_events_thread_owner_recency
   *   (thread_id=?)` and neither emits a temp b-tree.
   *
   * Deliberately NOT a bounded `LIMIT` over the old query: truncating could
   * turn "owned by X" into `undefined`, which makes the session unreadable
   * by its own owner. The predicate is what bounds this, not the limit.
   */
  /**
   * archive#4075 stage 2: append-time ownership immutability guard, called
   * first thing from both {@link appendEvent} and {@link appendEventIfAbsent}
   * — before either method does ANY work (blob writes, savepoint,
   * projections). Before this guard, both were bare INSERTs with no
   * ownership check at all (archive#4075 stage-2 probe): the only thing
   * preventing a rewritten owner was command-side gating
   * (`OrchestrationService.dispatchWithReceipt`'s
   * `canReadSessionForCommand`), which only ever protects the ordinary
   * command-dispatch path — a recovery/replay writer, or any future internal
   * caller of this store, could still append a second ownership-shaped event
   * naming a different owner with no check at all. The append layer is the
   * one place that can make "attribution is immutable once recorded" true
   * unconditionally, for every writer.
   *
   * Only `session.started`/`session.configured` are ownership-shaped (the
   * exact method set {@link findSessionOwnerUserId} already trusts as the
   * read side's authority). A session establishing its FIRST owner (no
   * owner yet resolved for the thread) is always accepted — this guard
   * rejects a REWRITE, not the original write. An event with no string
   * `metadata.userId` makes no ownership claim at all and is never compared
   * (an ownerless/read-only-attached session's events must keep appending).
   * A REPEAT of the SAME owner (a reconnect's `session.configured`, or a
   * duplicate replay through `appendEventIfAbsent`) is accepted — only a
   * genuine disagreement is rejected.
   */
  private assertOwnershipImmutable(event: CanonicalRuntimeEvent): void {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    ) {
      return;
    }
    const incomingOwnerUserId = event.metadata?.userId;
    if (
      typeof incomingOwnerUserId !== 'string' ||
      incomingOwnerUserId.length === 0
    ) {
      return;
    }
    const existingOwnerUserId = this.findSessionOwnerUserId(event.threadId);
    if (
      existingOwnerUserId !== undefined &&
      existingOwnerUserId !== incomingOwnerUserId
    ) {
      throw new SessionOwnershipConflictError(
        event.threadId,
        existingOwnerUserId,
        incomingOwnerUserId,
      );
    }
  }

  findSessionOwnerUserId(threadId: string): string | undefined {
    // SQLite short-circuits the marker probe when the hot index finds an owner.
    const row = this.db.prepare(SESSION_OWNER_OR_ARCHIVE_SQL).get(threadId);
    const ownerOrArchived = row?.owner_or_archived;
    if (typeof ownerOrArchived === 'string') return ownerOrArchived;
    if (ownerOrArchived !== 1) return undefined;

    return this.retention.read(threadId, (db) =>
      querySessionOwner(db, threadId),
    );
  }

  /**
   * Station #90 lane D (B2): the session owner AND whether any
   * ownership-shaped event marks the session as started by an
   * unattributed agent (`session-owner-attribution.ts`), in ONE statement,
   * so the acting-principal derivation cannot read the two facts from
   * different store states. The owner half is the exact predicate and
   * ordering of `querySessionOwner`.
   */
  findSessionOwnerAttribution(threadId: string): {
    ownerUserId?: string;
    unattributedAgent: boolean;
    /** RD-1: started for its owner from a narrowed device's turn. */
    narrowedDevice?: boolean;
  } {
    const row = this.retention.read(threadId, (db) =>
      db
        .prepare(
          `SELECT
           (SELECT json_extract(payload, '$.metadata.userId')
              FROM orchestration_events
             WHERE thread_id = ?1
               AND json_valid(payload)
               AND json_type(payload, '$.metadata.userId') = 'text'
               AND method IN ('session.started', 'session.configured')
             ORDER BY created_at DESC, sequence DESC
             LIMIT 1) AS user_id,
           EXISTS (SELECT 1
              FROM orchestration_events
             WHERE thread_id = ?1
               AND json_valid(payload)
               AND json_extract(payload, '$.metadata.${SESSION_OWNER_ATTRIBUTION_METADATA_KEY}') = '${UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION}'
               AND method IN ('session.started', 'session.configured')) AS unattributed,
           EXISTS (SELECT 1
              FROM orchestration_events
             WHERE thread_id = ?1
               AND json_valid(payload)
               AND json_extract(payload, '$.metadata.${SESSION_OWNER_ATTRIBUTION_METADATA_KEY}') = '${NARROWED_DEVICE_OWNER_ATTRIBUTION}'
               AND method IN ('session.started', 'session.configured')) AS narrowed`,
        )
        .get(threadId),
    ) as
      | { user_id?: unknown; unattributed?: number; narrowed?: number }
      | undefined;
    return {
      ...(typeof row?.user_id === 'string' ? { ownerUserId: row.user_id } : {}),
      unattributedAgent: row?.unattributed === 1,
      ...(row?.narrowed === 1 ? { narrowedDevice: true } : {}),
    };
  }

  /**
   * Owner decision RD-1: whether the work this session is running was sent
   * from a paired device without owner standing, from its recorded turn
   * starts. The latest start that decides it is the latest one stamped
   * narrowed, or the latest a person sent as a new turn (operator or device,
   * not a steer): a person's own turn sets the standing, a narrowed steer
   * into it narrows it, and Station's own turns (a retry, a resumed or
   * delegated result, a wake-up) keep the standing before them. No such
   * start (records from before the stamp, or a session only Station drove)
   * is not narrowed, as on main.
   */
  turnStandingNarrowed(threadId: string): boolean {
    const row = this.retention.read(threadId, (db) =>
      db
        .prepare(
          `SELECT coalesce(
                    json_extract(payload, '$.metadata.${CLIENT_ORIGIN_STANDING_METADATA_KEY}.standing'),
                    json_extract(payload, '$.clientOrigin.actor.standing')
                  ) AS standing, created_at
             FROM orchestration_events
            WHERE thread_id = ?1
              AND method = 'turn.started'
              AND json_valid(payload)
              AND (
                json_extract(payload, '$.metadata.${CLIENT_ORIGIN_STANDING_METADATA_KEY}.standing') = 'narrowed'
                OR json_extract(payload, '$.clientOrigin.actor.standing') = 'narrowed'
                OR (
                  json_extract(payload, '$.clientOrigin.actor.kind') IN ('operator', 'device')
                  AND json_extract(payload, '$.inputKind') IS NOT 'steer'
                )
              )
            ORDER BY created_at DESC, sequence DESC
            LIMIT 1`,
        )
        .get(threadId),
    ) as { standing?: unknown; created_at?: unknown } | undefined;
    if (row?.standing === 'narrowed') return true;
    // A child's steer goes into the turn running then without a turn start
    // of its own; one sent narrowed (or recorded before its standing was)
    // after the start that decides narrows it too. It never widens.
    const childSteer = this.db
      .prepare(
        `SELECT 1 FROM orchestration_child_steer_instructions
          WHERE thread_id = ?1
            AND delivery IS NOT 'refused'
            AND (standing IS NULL OR standing = 'narrowed')
            AND (?2 IS NULL OR created_at >= ?2)
          LIMIT 1`,
      )
      .get(
        threadId,
        typeof row?.created_at === 'string' ? row.created_at : null,
      );
    return childSteer !== undefined;
  }

  /**
   * Who sent the latest turn here that Station didn't send by itself, as its
   * record says: the operator, a device, or a sender Station doesn't know. A
   * turn of Station's own counts only when it ran without the chat's full
   * access, so what follows it does too. A steer joins a turn and isn't one.
   */
  lastSentTurnActor(threadId: string): ClientOriginActor | undefined {
    const row = this.retention.read(threadId, (db) =>
      db
        .prepare(
          `SELECT json_extract(payload, '$.clientOrigin.actor.kind') AS kind,
                  json_extract(payload, '$.clientOrigin.actor.deviceId') AS device_id,
                  json_extract(payload, '$.fullAccessRefused') AS refused
             FROM orchestration_events
            WHERE thread_id = ?1
              AND method = 'turn.started'
              AND json_valid(payload)
              AND json_extract(payload, '$.inputKind') IS NOT 'steer'
              AND (
                json_extract(payload, '$.clientOrigin.actor.kind') IN ('operator', 'device', 'unknown')
                OR json_extract(payload, '$.fullAccessRefused') IS NOT NULL
              )
            ORDER BY created_at DESC, sequence DESC
            LIMIT 1`,
        )
        .get(threadId),
    ) as { kind?: unknown; device_id?: unknown; refused?: unknown } | undefined;
    if (!row) return undefined;
    // A turn recorded as the operator's that ran without full access (an
    // entry a device edited) is not the operator's for what follows it.
    if (row.kind === 'operator')
      return row.refused === null || row.refused === undefined
        ? { kind: 'operator' }
        : { kind: 'unknown' };
    if (row.kind === 'device' && typeof row.device_id === 'string')
      return { kind: 'device', deviceId: row.device_id };
    return { kind: 'unknown' };
  }

  sessionAgentPresentation(
    threadId: string,
  ): { agentDisplayName?: string; agentIcon?: string } | undefined {
    const row = this.db
      .prepare(
        `SELECT
           json_extract(payload, '$.metadata.${SESSION_AGENT_DISPLAY_NAME_METADATA_KEY}') AS agent_name,
           json_extract(payload, '$.metadata.${SESSION_AGENT_ICON_METADATA_KEY}') AS agent_icon
         FROM orchestration_events
         WHERE thread_id = ?
           AND method = 'session.configured'
           AND json_valid(payload)
           AND (
             json_type(payload, '$.metadata.${SESSION_AGENT_DISPLAY_NAME_METADATA_KEY}') = 'text'
             OR json_type(payload, '$.metadata.${SESSION_AGENT_ICON_METADATA_KEY}') = 'text'
           )
         ORDER BY sequence ASC
         LIMIT 1`,
      )
      .get(threadId) as
      | { agent_name?: unknown; agent_icon?: unknown }
      | undefined;
    if (!row) return undefined;
    const agentDisplayName =
      typeof row.agent_name === 'string' &&
      row.agent_name.length > 0 &&
      row.agent_name.length <= SESSION_AGENT_DISPLAY_NAME_MAX_LENGTH
        ? row.agent_name
        : undefined;
    const agentIcon = isSupportedAgentIconToken(row.agent_icon)
      ? row.agent_icon
      : undefined;
    return agentDisplayName || agentIcon
      ? {
          ...(agentDisplayName ? { agentDisplayName } : {}),
          ...(agentIcon ? { agentIcon } : {}),
        }
      : undefined;
  }

  /**
   * The thread's newest `session.configured` events, newest-first, bounded
   * (archive#3495).
   *
   * `AttachedSessionFollowService`'s cold path needs one fact from the log —
   * the attribution its newest `session.configured` expresses — and used to
   * read every ownership-shaped row on the thread to find it. On a thread the
   * follow service itself had grown to 259,286 `session.started` rows that is
   * ~1.2 GB of parsed payloads per followed thread AT BOOT, with no client
   * connected.
   *
   * Bounded rather than `LIMIT 1` because "expresses an attribution" is a JS
   * predicate (`metadataAttributionFingerprint`) with an ambiguous branch that
   * SQL cannot express without disagreeing with the writer at the edges. The
   * caller applies the exact predicate to this window. It differs from the old
   * full scan only if the newest `limit` configured events ALL fail that
   * predicate while an older one passes. The caller treats a full window with
   * no claim as unknown, and can key a recovery envelope to its newest
   * configuration row (see `envelopeEventId`).
   *
   * Ordering is identical to the scan it replaces (`created_at DESC,
   * sequence DESC`). `idx_events_turn_window` serves the SEARCH but does NOT
   * cover the ORDER BY: its key is `(thread_id, method, created_at DESC,
   * turn_id DESC)` with no `sequence`, so the last term always sorts —
   *
   *   SEARCH orchestration_events USING INDEX idx_events_turn_window
   *     (thread_id=? AND method=?)
   *   USE TEMP B-TREE FOR LAST TERM OF ORDER BY
   *
   * — and that is accepted, not overlooked. The sorter honours the `LIMIT`,
   * so it holds the window rather than the matching rows: measured over
   * 100,000 `session.configured` rows on one thread across 4 distinct
   * `created_at` values (the live store's shape — the burst writes that
   * caused this outage all share a timestamp, which is the worst case for
   * this index, since the whole burst lands in one equal-`created_at` group)
   * the read is ~21 ms with RSS flat to 0.1 MB, steady across repeats, and it
   * returns the correct newest 64 by `(created_at, sequence)`. That is a
   * once-per-followed-thread cold read, against the 3,808 ms / 1.2 GB it
   * replaces. A second partial index keyed `(thread_id, method, created_at,
   * sequence)` would remove the sort, and is deliberately not added: it grows
   * every database to save 21 ms once per thread per boot.
   */
  listRecentConfiguredEventsByThread(
    threadId: string,
    limit: number,
  ): PersistedRuntimeEvent[] {
    const rows = this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ?
           AND method = 'session.configured'
         ORDER BY created_at DESC, sequence DESC
         LIMIT ?`,
      )
      .all(threadId, limit);
    return rows.map((row) => this.mapEventRow(row));
  }

  /**
   * Newest event timestamp for a thread without materializing payloads.
   * Attached-session cold start used to call `listEvents(threadId)` solely for
   * this value and `persistedEnvelopeFacts` — on large Claude-import threads
   * that synchronous `.all()` starved identity probes and wedged the service.
   */
  latestEventCreatedAtByThread(threadId: string): string | undefined {
    // The index orders timestamps within each method. Seek from one method
    // to the next, taking its maximum in the same snapshot. After 32 methods,
    // scan the remaining range once so arbitrary method names cannot turn
    // a high-cardinality thread into two seeks per event.
    const row = this.cachedStatement(
      `WITH RECURSIVE methods(method, remaining) AS (
         SELECT MIN(method), 32 FROM orchestration_events INDEXED BY idx_events_turn_window
         WHERE thread_id = ?1
         UNION ALL
         SELECT (SELECT MIN(e.method) FROM orchestration_events e INDEXED BY idx_events_turn_window
                 WHERE e.thread_id = ?1 AND e.method > methods.method), remaining - 1
         FROM methods WHERE method IS NOT NULL AND remaining > 0
       )
       SELECT MAX(CASE WHEN remaining = 0 THEN
         (SELECT MAX(created_at) FROM orchestration_events INDEXED BY idx_events_turn_window
          WHERE thread_id = ?1 AND method >= methods.method)
       ELSE
         (SELECT MAX(created_at) FROM orchestration_events INDEXED BY idx_events_turn_window
          WHERE thread_id = ?1 AND method = methods.method)
       END) AS latest FROM methods`,
    ).get(threadId) as { latest: string | null } | undefined;
    return row?.latest ?? undefined;
  }

  /**
   * Deliberately does NOT hydrate attachments — see {@link mapEventRow}. Its
   * `limit` bounds events, not bytes.
   */
  listEventPage(
    threadId: string,
    options: { afterSequence: number; limit: number },
  ): PersistedRuntimeEventPage {
    this.restoreArchivedConversation(threadId);
    // #5077: the page and the thread's high water come from one read
    // snapshot, so no event in the page can lie above the reported bound.
    const owned = !this.db.isTransaction;
    if (owned) this.db.exec('BEGIN');
    let rows: unknown[];
    let highWaterSequence: number;
    try {
      rows = this.db
        .prepare(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
           FROM orchestration_events
           WHERE thread_id = ? AND sequence > ?
           ORDER BY sequence ASC
           LIMIT ?`,
        )
        .all(threadId, options.afterSequence, options.limit + 1);
      highWaterSequence = (
        this.db
          .prepare(
            `SELECT COALESCE(MAX(sequence), 0) AS high_water
             FROM orchestration_events
             WHERE thread_id = ?`,
          )
          .get(threadId) as { high_water: number }
      ).high_water;
      if (owned) this.db.exec('COMMIT');
    } catch (error) {
      if (owned && this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    const hasMore = rows.length > options.limit;
    const events = this.mapTranscriptRows(rows.slice(0, options.limit));
    return {
      events,
      hasMore,
      nextSequence: events.at(-1)?.sequence ?? options.afterSequence,
      highWaterSequence,
    };
  }

  /** A newest-first transport page, returned in canonical display order. */
  private listNewestEventWindow(
    threadIds: readonly string[],
    options: { cursor?: string; turnLimit: number },
  ): PersistedRuntimeEventWindow {
    type Cursor = {
      kind: 'newest-event-window-v1';
      watermark: number;
      before: number;
      rangeStart?: number;
      olderTurnsRemain?: boolean;
    };
    let cursor: Cursor | undefined;
    let ids: string[];
    if (options.cursor) {
      const value = JSON.parse(
        Buffer.from(options.cursor, 'base64url').toString('utf8'),
      );
      // Cursors minted before the lineage pin carry the ids themselves;
      // newer ones resolve the pinned prefix against the live lineage.
      const pinned =
        value && typeof value === 'object'
          ? resolvePinnedLineagePrefix(
              value as Record<string, unknown>,
              threadIds,
            )
          : undefined;
      if (
        value?.kind !== 'newest-event-window-v1' ||
        !pinned ||
        !Number.isSafeInteger(value.watermark) ||
        value.watermark < 0 ||
        !Number.isSafeInteger(value.before) ||
        value.before < 1 ||
        value.before > value.watermark + 1 ||
        (value.rangeStart !== undefined &&
          (!Number.isSafeInteger(value.rangeStart) ||
            value.rangeStart < 1 ||
            value.rangeStart >= value.before)) ||
        (value.olderTurnsRemain !== undefined &&
          typeof value.olderTurnsRemain !== 'boolean')
      )
        throw new Error('Invalid newest event window cursor');
      cursor = {
        kind: 'newest-event-window-v1',
        watermark: value.watermark,
        before: value.before,
        ...(value.rangeStart !== undefined
          ? { rangeStart: value.rangeStart }
          : {}),
        ...(value.olderTurnsRemain !== undefined
          ? { olderTurnsRemain: value.olderTurnsRemain }
          : {}),
      };
      ids = pinned;
    } else {
      ids = [...threadIds];
    }
    if (!ids.length || new Set(ids).size !== ids.length)
      throw new Error('Invalid event window lineage');
    const placeholders = ids.map(() => '?').join(', ');
    this.db.exec('BEGIN');
    try {
      const watermark =
        cursor?.watermark ??
        (
          this.db
            .prepare(
              `SELECT COALESCE(MAX(global_sequence), 0) AS head FROM orchestration_events WHERE thread_id IN (${placeholders})`,
            )
            .get(...ids) as { head: number }
        ).head;
      const before = cursor?.before ?? watermark + 1;
      const starts =
        cursor?.rangeStart !== undefined
          ? []
          : (this.db
              .prepare(
                `SELECT global_sequence FROM orchestration_events WHERE thread_id IN (${placeholders}) AND ${OWN_TURN_START_SQL} AND turn_id IS NOT NULL AND global_sequence < ? ORDER BY global_sequence DESC LIMIT ?`,
              )
              .all(
                ...ids,
                before,
                Math.min(50, Math.max(1, options.turnLimit)) + 1,
              ) as Array<{ global_sequence: number }>);
      const selected = starts.slice(
        0,
        Math.min(50, Math.max(1, options.turnLimit)),
      );
      let rangeStart = cursor?.rangeStart ?? selected.at(-1)?.global_sequence;
      if (
        cursor?.rangeStart === undefined &&
        rangeStart !== undefined &&
        ids.some((id) => id.startsWith('external:claude:'))
      ) {
        // An imported Claude notice immediately precedes its provider turn.
        // Include it when that turn is the oldest one selected for the window.
        const marker = this.db
          .prepare(
            `SELECT marker.global_sequence
           FROM orchestration_events start
           JOIN orchestration_events marker ON marker.thread_id = start.thread_id
             AND marker.sequence = start.sequence - 1
           WHERE start.global_sequence = ?
             AND start.thread_id GLOB 'external:claude:*'
             AND ${CLAUDE_NOTICE_START_PAIR_SQL}`,
          )
          .get(rangeStart) as { global_sequence: number } | undefined;
        rangeStart = marker?.global_sequence ?? rangeStart;
      }
      const olderTurnsRemain =
        cursor?.rangeStart !== undefined
          ? cursor.olderTurnsRemain === true
          : starts.length > selected.length;
      if (rangeStart === undefined) {
        this.db.exec('COMMIT');
        return { events: [], hasMore: false, watermark };
      }
      // One slot and 4 KiB are reserved for the first retained turn's prompt.
      // The final reply is read before the progress flood, never after it.
      const rows = this.db
        .prepare(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence FROM orchestration_events WHERE thread_id IN (${placeholders}) AND global_sequence >= ? AND global_sequence < ? ORDER BY global_sequence DESC LIMIT ?`,
        )
        .all(
          ...ids,
          rangeStart,
          before,
          SESSION_EVENT_WINDOW_MAX_EVENTS,
        ) as Array<{ global_sequence: number }>;
      const events: PersistedRuntimeEvent[] = [];
      let bytes = 0;
      for (const row of this.mapTranscriptRows(
        rows.slice(0, SESSION_EVENT_WINDOW_MAX_EVENTS - 1),
      )) {
        const event = snapshotEvent(
          row,
          row.method === 'turn.completed'
            ? TURN_COMPLETED_SNAPSHOT_MAX_BYTES
            : SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES,
        );
        const size = Buffer.byteLength(
          JSON.stringify({
            sequence: event.globalSequence,
            event: event.payload,
          }),
        );
        if (
          events.length &&
          bytes + size > SESSION_EVENT_WINDOW_MAX_SERIALIZED_BYTES - 4_600
        )
          break;
        events.push(event);
        bytes += size;
      }
      const oldest = events.at(-1);
      const moreInRange = rows.length > events.length;
      // The newest row this page's budget left out, if any.
      const newestOmitted = moreInRange ? rows[events.length] : undefined;
      let turnStartDetached = false;
      // The turn to anchor is the oldest one the page shows: a turnless row
      // (a `session.state-changed`) can be the oldest that fit. Its start is
      // on the page only as the turn's own `turn.started`; a steer
      // re-announces the same turn later and does not stand in for it.
      const oldestTurned = [...events].reverse().find((event) => event.turnId);
      if (
        oldestTurned?.turnId &&
        !events.some(
          (event) =>
            event.payload.method === 'turn.started' &&
            event.payload.inputKind !== 'steer' &&
            event.threadId === oldestTurned.threadId &&
            event.turnId === oldestTurned.turnId,
        )
      ) {
        const anchor = this.db
          .prepare(
            `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence FROM orchestration_events WHERE thread_id = ? AND turn_id = ? AND ${OWN_TURN_START_SQL} AND global_sequence >= ? AND global_sequence < ? ORDER BY sequence ASC LIMIT 1`,
          )
          .get(
            oldestTurned.threadId,
            oldestTurned.turnId,
            rangeStart,
            oldestTurned.globalSequence,
          ) as { global_sequence: number } | undefined;
        if (anchor) {
          const [event] = this.mapTranscriptRows([anchor]);
          events.push(snapshotEvent(event!));
          // Rows between the re-added `turn.started` and the tail were left
          // out: the page is not contiguous, and `nextCursor` pages that gap.
          turnStartDetached =
            newestOmitted !== undefined &&
            newestOmitted.global_sequence > anchor.global_sequence;
        }
      }
      const hasMore = moreInRange || olderTurnsRemain;
      const nextCursorValue =
        hasMore && oldest
          ? {
              kind: 'newest-event-window-v1' as const,
              ...pinLineageThreadIds(ids),
              watermark,
              before: moreInRange ? oldest.globalSequence : rangeStart,
              ...(moreInRange ? { rangeStart, olderTurnsRemain } : {}),
            }
          : undefined;
      const result = {
        events: events.reverse(),
        hasMore,
        ...(nextCursorValue
          ? {
              nextCursor: Buffer.from(JSON.stringify(nextCursorValue)).toString(
                'base64url',
              ),
            }
          : {}),
        ...(turnStartDetached ? { turnStartDetached: true as const } : {}),
        watermark,
      };
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* preserve the read failure */
      }
      throw error;
    }
  }

  listEventWindowByTurn(
    threadId: string,
    options: { cursor?: string; turnLimit: number; direction?: 'newest' },
  ): PersistedRuntimeEventWindow {
    this.restoreArchivedConversation(threadId);
    if (requestsNewestWindow(options))
      return this.listNewestEventWindow([threadId], options);
    const cursor = decodeEventWindowCursor(options.cursor, threadId);
    let windowResult: PersistedRuntimeEventWindow;
    this.db.exec('BEGIN');
    try {
      const starts =
        cursor?.eventSequence === undefined
          ? ((cursor
              ? this.db
                  .prepare(
                    `SELECT turn_id, created_at, sequence FROM orchestration_events
               WHERE thread_id = ? AND method = 'turn.started' AND turn_id IS NOT NULL
                 AND (created_at < ? OR (created_at = ? AND turn_id < ?))
               ORDER BY created_at DESC, turn_id DESC LIMIT ?`,
                  )
                  .all(
                    threadId,
                    cursor.createdAt,
                    cursor.createdAt,
                    cursor.turnId,
                    options.turnLimit + 1,
                  )
              : this.db
                  .prepare(
                    `SELECT turn_id, created_at, sequence FROM orchestration_events
               WHERE thread_id = ? AND method = 'turn.started' AND turn_id IS NOT NULL
               ORDER BY created_at DESC, turn_id DESC LIMIT ?`,
                  )
                  .all(threadId, options.turnLimit + 1)) as Array<{
              turn_id: string;
              created_at: string;
              sequence: number;
            }>)
          : [];
      const selected = starts.slice(0, options.turnLimit);
      const oldest =
        cursor?.eventSequence !== undefined
          ? {
              turn_id: cursor.turnId,
              created_at: cursor.createdAt,
              sequence: cursor.eventSequence,
            }
          : selected.at(-1);
      const selectedTurnIds =
        cursor?.eventSequence !== undefined
          ? (
              this.db
                .prepare(
                  `SELECT turn_id FROM orchestration_events
                 WHERE thread_id = ? AND method = 'turn.started' AND turn_id IS NOT NULL
                   AND (created_at < ? OR (created_at = ? AND turn_id <= ?))
                   AND (created_at > ? OR (created_at = ? AND turn_id >= ?))
                 ORDER BY created_at DESC, turn_id DESC`,
                )
                .all(
                  threadId,
                  cursor.newestCreatedAt,
                  cursor.newestCreatedAt,
                  cursor.newestTurnId,
                  cursor.createdAt,
                  cursor.createdAt,
                  cursor.turnId,
                ) as Array<{ turn_id: string }>
            ).map((row) => row.turn_id)
          : selected.map((start) => start.turn_id);
      const turnIds = selectedTurnIds.map(() => '?').join(', ');
      const replayClaudeNotices = threadId.startsWith('external:claude:');
      const after = cursor?.eventSequence ?? 0;
      const columns = `marker.id, marker.provider, marker.thread_id, marker.turn_id, marker.method,
                       marker.payload, marker.created_at, marker.observed_at, marker.sequence, marker.global_sequence`;
      // With several turns SQLite can walk the whole thread to satisfy ORDER BY.
      // Seek both ends of each turn, then read in sequence order so LIMIT can
      // stop even inside a huge turn. Events can precede their turn.started.
      const seekRange = !replayClaudeNotices && selectedTurnIds.length > 1;
      const markers = seekRange
        ? `WITH selected(turn_id) AS (VALUES ${selectedTurnIds.map(() => '(?)').join(', ')})
           SELECT ${columns} FROM orchestration_events marker INDEXED BY idx_events_thread
           WHERE marker.thread_id = ? AND marker.turn_id IN (SELECT turn_id FROM selected)
             AND marker.sequence BETWEEN
               (SELECT MIN((SELECT MIN(sequence) FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
                            WHERE thread_id = ? AND turn_id = selected.turn_id AND sequence > ?)) FROM selected)
               AND
               (SELECT MAX((SELECT MAX(sequence) FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
                            WHERE thread_id = ? AND turn_id = selected.turn_id)) FROM selected)`
        : `SELECT ${columns} FROM orchestration_events marker
           WHERE marker.thread_id = ? AND marker.turn_id IN (${turnIds}) AND marker.sequence > ?`;
      // An adjacent imported notice belongs to the provider start for page
      // selection, even when the event still carries the previous turn id.
      const notices = replayClaudeNotices
        ? `AND (marker.method != 'extension.notification' OR NOT EXISTS (
             SELECT 1 FROM orchestration_events start
             WHERE start.thread_id = marker.thread_id AND start.sequence = marker.sequence + 1
               AND ${CLAUDE_NOTICE_START_PAIR_SQL}
           ))
           UNION ALL
           SELECT ${columns} FROM orchestration_events start
           JOIN orchestration_events marker ON marker.thread_id = start.thread_id
             AND marker.sequence = start.sequence - 1
           WHERE start.thread_id = ? AND start.turn_id IN (${turnIds})
             AND marker.sequence > ? AND ${CLAUDE_NOTICE_START_PAIR_SQL}`
        : '';
      const rows =
        !oldest || selectedTurnIds.length === 0
          ? []
          : (this.db
              .prepare(`${markers} ${notices} ORDER BY sequence ASC LIMIT ?`)
              .all(
                ...(seekRange
                  ? [...selectedTurnIds, threadId, threadId, after, threadId]
                  : [threadId, ...selectedTurnIds, after]),
                ...(replayClaudeNotices
                  ? [threadId, ...selectedTurnIds, after]
                  : []),
                SESSION_EVENT_WINDOW_MAX_EVENTS + 1,
              ) as Array<{
              id: string;
              turn_id: string | null;
              sequence: number;
              method: string;
              provider: string;
            }>);
      const rawHasMore = rows.length > SESSION_EVENT_WINDOW_MAX_EVENTS;
      const boundedRows = rows.slice(0, SESSION_EVENT_WINDOW_MAX_EVENTS);
      const latestContext = new Map<string, string>();
      for (const row of boundedRows) {
        if (
          row.method === 'token-usage.updated' &&
          row.turn_id &&
          providerUsageScope(row.provider) !== 'per-turn'
        )
          latestContext.set(row.turn_id, row.id);
      }
      const raw = this.mapTranscriptRows(
        boundedRows.filter(
          (row) =>
            row.method !== 'token-usage.updated' ||
            !row.turn_id ||
            providerUsageScope(row.provider) === 'per-turn' ||
            latestContext.get(row.turn_id) === row.id,
        ),
        // Deliberately NOT `mapEventRow`: this window is byte-budgeted, and
        // rehydrating an attachment here would push its `turn.started` past
        // `snapshotEvent`'s per-event ceiling — which strips the payload down
        // to its identity fields, taking the prompt and the attachment with
        // it. Handing on the reference is what lets the transcript keep
        // rendering the chip (archive#3374).
      ).map((row) =>
        snapshotEvent(
          row,
          row.method === 'turn.completed'
            ? TURN_COMPLETED_SNAPSHOT_MAX_BYTES
            : SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES,
        ),
      );
      const toolKey = ({ turnId, payload }: PersistedRuntimeEvent) => {
        const callId = 'toolCallId' in payload ? payload.toolCallId : undefined;
        return `${turnId ?? ''}:${callId ?? ''}`;
      };
      const completed = new Set(
        raw.filter((item) => item.method === 'tool.completed').map(toolKey),
      );
      const retained = raw.filter(
        (item) =>
          item.method !== 'tool.progress' || !completed.has(toolKey(item)),
      );
      const events: PersistedRuntimeEvent[] = [];
      let serializedBytes = 0;
      let byteLimited = false;
      for (const event of retained) {
        const eventBytes = Buffer.byteLength(
          JSON.stringify({ sequence: event.sequence, event: event.payload }),
        );
        if (
          events.length > 0 &&
          serializedBytes + eventBytes >
            SESSION_EVENT_WINDOW_MAX_SERIALIZED_BYTES
        ) {
          byteLimited = true;
          break;
        }
        events.push(event);
        serializedBytes += eventBytes;
      }
      const continuationSequence = byteLimited
        ? events.at(-1)!.sequence
        : boundedRows.at(-1)?.sequence;
      const watermark = (
        this.db
          .prepare(
            'SELECT COALESCE(MAX(global_sequence), 0) AS watermark FROM orchestration_events WHERE thread_id = ?',
          )
          .get(threadId) as { watermark: number }
      ).watermark;
      const hasOlderTurns =
        cursor?.eventSequence !== undefined
          ? Boolean(
              this.db
                .prepare(
                  `SELECT 1 FROM orchestration_events
                 WHERE thread_id = ? AND method = 'turn.started' AND turn_id IS NOT NULL
                   AND (created_at < ? OR (created_at = ? AND turn_id < ?))
                 LIMIT 1`,
                )
                .get(
                  threadId,
                  cursor.createdAt,
                  cursor.createdAt,
                  cursor.turnId,
                ),
            )
          : starts.length > options.turnLimit;
      this.db.exec('COMMIT');
      windowResult = {
        events,
        hasMore: rawHasMore || byteLimited || hasOlderTurns,
        ...((rawHasMore || byteLimited) && oldest
          ? {
              nextCursor: encodeEventWindowCursor(threadId, {
                createdAt: oldest.created_at,
                turnId: oldest.turn_id,
                eventSequence: continuationSequence!,
                newestCreatedAt:
                  cursor?.eventSequence !== undefined
                    ? cursor.newestCreatedAt
                    : selected[0]?.created_at,
                newestTurnId:
                  cursor?.eventSequence !== undefined
                    ? cursor.newestTurnId
                    : selected[0]?.turn_id,
              }),
            }
          : hasOlderTurns && oldest
            ? {
                nextCursor: encodeEventWindowCursor(threadId, {
                  createdAt: oldest.created_at,
                  turnId: oldest.turn_id,
                }),
              }
            : {}),
        watermark,
      };
    } catch (error) {
      // archive#3433 class sweep: `windowResult` assembly above — including
      // its `encodeEventWindowCursor` calls — runs after `COMMIT`, still
      // inside this try. If any of it throws, there is no active
      // transaction left to roll back; matching the mitigation this file's
      // boundary-transition catch already uses elsewhere (its
      // `apply`/`exact` sequence), the ROLLBACK is wrapped so a "cannot
      // rollback - no transaction is active" error can never replace the
      // real one.
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The transaction may already have committed.
      }
      throw error;
    }
    // archive#3386. Deliberately OUTSIDE the transaction's error boundary: a
    // counter that throws inside it would be caught as a store failure and
    // answered with a ROLLBACK against a transaction that has already
    // committed, which is a worse bug than a missing measurement.
    for (const event of windowResult.events) {
      if (event.elided) {
        orchestrationEventWindowElisions.add(1, { reason: event.elided });
      }
    }
    return windowResult;
  }

  /**
   * Bounded conversation transcript selection. Event ids and payload
   * `threadId`s are never rewritten: the global sequence is only the stable
   * cross-session ordering/cursor seam. `turnLimit` applies to the complete
   * lineage, not independently to every child session.
   */
  listConversationEventWindowByTurn(
    threadIds: readonly string[],
    options: { cursor?: string; turnLimit: number; direction?: 'newest' },
  ): PersistedRuntimeEventWindow {
    if (threadIds[0]) this.restoreArchivedConversation(threadIds[0]);
    if (requestsNewestWindow(options))
      return this.listNewestEventWindow(threadIds, options);
    const ids = [...threadIds];
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      throw new Error('Conversation event window lineage is invalid');
    }
    const cursor = decodeConversationEventWindowCursor(options.cursor, ids);
    // A continuation may append a child between transcript pages. Its events
    // are newer than this cursor's watermark, so page the immutable lineage
    // prefix and let the next head reload discover the new child.
    const sourceIds = cursor?.threadIds ?? ids;
    const placeholders = sourceIds.map(() => '?').join(', ');
    this.db.exec('BEGIN');
    try {
      const watermark = (
        this.db
          .prepare(
            `SELECT COALESCE(MAX(global_sequence), 0) AS watermark
             FROM orchestration_events WHERE thread_id IN (${placeholders})`,
          )
          .get(...sourceIds) as { watermark: number }
      ).watermark;
      const stableWatermark = cursor?.watermark ?? watermark;
      const rangeCursor =
        cursor?.rangeStartGlobalSequence !== undefined ? cursor : undefined;
      const upperBound = rangeCursor
        ? rangeCursor.rangeEndExclusive!
        : (cursor?.beforeGlobalSequence ?? stableWatermark + 1);
      const starts = rangeCursor
        ? []
        : (this.db
            .prepare(
              `SELECT global_sequence FROM orchestration_events
           WHERE thread_id IN (${placeholders})
             AND method = 'turn.started' AND turn_id IS NOT NULL
             AND global_sequence < ? AND global_sequence <= ?
           ORDER BY global_sequence DESC LIMIT ?`,
            )
            .all(
              ...sourceIds,
              upperBound,
              stableWatermark,
              options.turnLimit + 1,
            ) as Array<{ global_sequence: number }>);
      const selected = starts.slice(0, options.turnLimit);
      const oldest =
        rangeCursor?.rangeStartGlobalSequence ??
        selected.at(-1)?.global_sequence;
      const rows =
        oldest === undefined
          ? []
          : this.db
              .prepare(
                `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
                 FROM orchestration_events
                 WHERE thread_id IN (${placeholders})
                   AND global_sequence >= ? AND global_sequence < ?
                   AND global_sequence > ?
                 ORDER BY global_sequence ASC LIMIT ?`,
              )
              .all(
                ...sourceIds,
                oldest,
                upperBound,
                rangeCursor?.afterGlobalSequence ?? 0,
                SESSION_EVENT_WINDOW_MAX_EVENTS + 1,
              );
      const boundedRows = rows.slice(0, SESSION_EVENT_WINDOW_MAX_EVENTS);
      const events: PersistedRuntimeEvent[] = [];
      let serializedBytes = 0;
      let byteLimited = false;
      for (const row of this.mapTranscriptRows(boundedRows)) {
        // Reuse the same attachment-safe snapshot projection as the
        // session-window reader. A conversation aggregate must not turn an
        // attachment reference back into an oversized inline payload.
        const event = snapshotEvent(
          row,
          row.method === 'turn.completed'
            ? TURN_COMPLETED_SNAPSHOT_MAX_BYTES
            : SNAPSHOT_EVENT_MAX_SERIALIZED_BYTES,
        );
        const eventBytes = Buffer.byteLength(
          JSON.stringify({
            sequence: event.globalSequence,
            event: event.payload,
          }),
        );
        if (
          events.length > 0 &&
          serializedBytes + eventBytes >
            SESSION_EVENT_WINDOW_MAX_SERIALIZED_BYTES
        ) {
          byteLimited = true;
          break;
        }
        events.push(event);
        serializedBytes += eventBytes;
      }
      const rawHasMore =
        rows.length > SESSION_EVENT_WINDOW_MAX_EVENTS || byteLimited;
      const hasOlderTurns = rangeCursor
        ? cursor!.olderTurnsRemain === true
        : starts.length > options.turnLimit;
      this.db.exec('COMMIT');
      return {
        events,
        hasMore: rawHasMore || hasOlderTurns,
        ...((rawHasMore || hasOlderTurns) && oldest !== undefined
          ? {
              nextCursor: encodeConversationEventWindowCursor({
                threadIds: sourceIds,
                beforeGlobalSequence: oldest,
                watermark: stableWatermark,
                ...(rawHasMore || hasOlderTurns
                  ? { olderTurnsRemain: hasOlderTurns }
                  : {}),
                ...(rawHasMore && events.at(-1)
                  ? {
                      rangeStartGlobalSequence: oldest,
                      rangeEndExclusive: upperBound,
                      afterGlobalSequence: events.at(-1)!.globalSequence,
                    }
                  : {}),
              }),
            }
          : {}),
        watermark: stableWatermark,
      };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Preserve the original durable-read failure.
      }
      throw error;
    }
  }

  /**
   * Current global-sequence head across every thread — the value a fresh
   * `orchestration:snapshot` frame advertises as its resume cursor (archive#1092).
   */
  headGlobalSequence(): number {
    const row = this.db
      .prepare(
        `SELECT high_water AS head FROM orchestration_stream_identity WHERE singleton = 1`,
      )
      .get() as { head: number };
    return row.head;
  }

  /** A bus publish must not escape a caller's still-rollbackable transaction. */
  assertNoOuterTransactionForPublication(): void {
    if (this.db.isTransaction)
      throw new Error(
        'Cannot publish an orchestration event inside an outer transaction',
      );
  }

  /** Scoped replay of committed invalidations; a pruned checkpoint is never an empty success. */
  readUsageExportInvalidations(options: {
    ownerUserIds: readonly string[];
    tenantId?: string;
    after: number;
    highWater?: number;
    streamEpoch?: string;
    limit: number;
  }):
    | { kind: 'gap' | 'changed' }
    | {
        kind: 'page';
        streamEpoch: string;
        highWater: number;
        retainedAfter: number;
        rows: Array<{
          revision: number;
          threadId: string;
          reason: 'thread-deleted' | 'scope-changed' | 'scope-entered';
          observedAt: string;
        }>;
        hasMore: boolean;
      } {
    if (
      !Number.isSafeInteger(options.after) ||
      options.after < 0 ||
      !Number.isSafeInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > 100
    )
      throw new Error('Invalid usage invalidation bounds');
    const owners = usageOwnerPlaceholders(options.ownerUserIds);
    this.db.exec('BEGIN');
    try {
      const state = this.usageExportJournalState();
      const streamEpoch = this.usageExportEpoch();
      const highWater = options.highWater ?? state.revision;
      if (
        (options.streamEpoch !== undefined &&
          options.streamEpoch !== streamEpoch) ||
        !Number.isSafeInteger(highWater) ||
        highWater < options.after ||
        highWater > state.revision
      ) {
        this.db.exec('COMMIT');
        return { kind: 'changed' };
      }
      if (options.after < state.retainedAfter) {
        this.db.exec('COMMIT');
        return { kind: 'gap' };
      }
      const records = this.db
        .prepare(`SELECT revision,thread_id,reason,observed_at
        FROM orchestration_usage_export_invalidations
        WHERE revision>? AND revision<=? AND owner_user_id IN (${owners})
          AND ((? IS NULL AND tenant_id IS NULL) OR tenant_id=?)
        ORDER BY revision LIMIT ?`)
        .all(
          options.after,
          highWater,
          ...options.ownerUserIds,
          options.tenantId ?? null,
          options.tenantId ?? null,
          options.limit + 1,
        );
      const rows: UsageInvalidationPage['invalidations'] = records
        .slice(0, options.limit)
        .map((row) => {
          if (
            typeof row.revision !== 'number' ||
            !Number.isSafeInteger(row.revision) ||
            typeof row.thread_id !== 'string' ||
            typeof row.observed_at !== 'string' ||
            !Number.isFinite(Date.parse(row.observed_at)) ||
            (row.reason !== 'thread-deleted' &&
              row.reason !== 'scope-changed' &&
              row.reason !== 'scope-entered')
          )
            throw new Error('Usage invalidation is invalid');
          return {
            revision: row.revision,
            threadId: row.thread_id,
            reason: row.reason,
            observedAt: row.observed_at,
          };
        });
      this.db.exec('COMMIT');
      return {
        kind: 'page',
        streamEpoch,
        highWater,
        retainedAfter: state.retainedAfter,
        rows,
        hasMore: records.length > options.limit,
      };
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Deletion/scope mutation state is independent of append-only event high water. */
  usageExportRevision(): number {
    return this.usageExportJournalState().revision;
  }

  usageExportJournalState(): { revision: number; retainedAfter: number } {
    const state = this.db
      .prepare(`
      SELECT s.revision,s.retained_after,
        (SELECT COUNT(*) FROM orchestration_usage_export_invalidations) AS retained,
        (SELECT MIN(revision) FROM orchestration_usage_export_invalidations) AS first,
        (SELECT MAX(revision) FROM orchestration_usage_export_invalidations) AS last
      FROM orchestration_usage_export_state s WHERE singleton=1
        AND EXISTS(SELECT 1 FROM orchestration_event_store_backfills WHERE name=?)
    `)
      .get(USAGE_EXPORT_JOURNAL_MARKER);
    if (
      !state ||
      typeof state.revision !== 'number' ||
      !Number.isSafeInteger(state.revision) ||
      state.revision < 0 ||
      state.retained_after !== Math.max(0, state.revision - 10000) ||
      state.retained !== Math.min(state.revision, 10000) ||
      (state.revision === 0
        ? state.first !== null || state.last !== null
        : state.first !== Number(state.retained_after) + 1 ||
          state.last !== state.revision)
    )
      throw new Error('Usage export invalidation journal is unavailable');
    return {
      revision: state.revision,
      retainedAfter: Number(state.retained_after),
    };
  }

  /** Runtime binds this once to the current home activation; it is not a grant. */
  bindUsageExportActivation(readActivation: () => string): void {
    if (this.usageExportActivation)
      throw new Error('Usage export activation already bound');
    this.usageExportActivation = readActivation;
  }

  /** Analytics generations can change without rewriting the generic event stream identity. */
  usageExportEpoch(): string {
    const epoch = this.streamEpoch();
    if (!this.usageExportActivation) return epoch;
    const activation = this.usageExportActivation();
    if (!/^[a-f0-9]{64}$/.test(activation))
      throw new Error('Usage export activation unavailable');
    return createHash('sha256')
      .update(
        JSON.stringify(['station-private-export-epoch/v1', epoch, activation]),
      )
      .digest('hex');
  }

  /**
   * Runtime binds the reader of the home's restore record once. It is what
   * makes {@link eventStreamEpoch} change when an older backup is restored
   * into the same home, which keeps this database's stored identity.
   */
  bindStreamRecoveryId(read: () => string | undefined): void {
    if (this.streamRecoveryId)
      throw new Error('Stream recovery id already bound');
    this.streamRecoveryId = read;
  }

  /**
   * The epoch the orchestration event stream reports: the database's durable
   * identity, and for a restored home also the restore's recovery id. A client
   * compares host sequences only within one epoch, so a restore that rolls the
   * store back (and so lowers its sequences) must change it. Unchanged for a
   * home that was never restored, and across ordinary restarts of a restored
   * one (the recovery id is stable until the next restore).
   */
  eventStreamEpoch(): string {
    const epoch = this.streamEpoch();
    const recoveryId = this.streamRecoveryId?.();
    if (recoveryId === undefined) return epoch;
    return createHash('sha256')
      .update(JSON.stringify(['station-stream-epoch/v1', epoch, recoveryId]))
      .digest('hex');
  }

  sharedComputeGenerations() {
    return new SharedComputeGenerations(this.db, () => this.eventStreamEpoch());
  }

  /** Durable identity of this database, independent of its numeric cursor. */
  streamEpoch(): string {
    const row = this.db
      .prepare(
        'SELECT epoch FROM orchestration_stream_epoch WHERE singleton = 1',
      )
      .get() as { epoch: string };
    return row.epoch;
  }

  /**
   * Looks up the global-sequence cursor already assigned to a persisted
   * event by its canonical `eventId`. Used by the live SSE forwarding path:
   * by the time `EventBus.emit` reaches a subscriber, the event that
   * triggered it has already been synchronously persisted (single-threaded,
   * same call stack), so this lookup always resolves for a real event.
   */
  readGlobalSequence(eventId: string): number | undefined {
    const row = this.cachedStatement(
      `SELECT global_sequence FROM orchestration_events WHERE id = ?`,
    ).get(eventId) as { global_sequence: number } | undefined;
    return row?.global_sequence;
  }

  /**
   * Ordered replay of events after a global-sequence cursor, optionally
   * scoped to one thread (archive#1092 resume). Ordering is always by
   * `global_sequence`, even when `threadId` narrows the result set, so the
   * returned `id:` values stay comparable to what a reconnecting client
   * remembers regardless of which stream variant it is resuming.
   */
  listEventsAfterGlobalSequence(
    afterGlobalSequence: number,
    options: { threadId?: string; limit: number },
  ): PersistedRuntimeEvent[] {
    const rows = options.threadId
      ? this.db
          .prepare(
            `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
             FROM orchestration_events
             WHERE thread_id = ? AND global_sequence > ?
             ORDER BY global_sequence ASC
             LIMIT ?`,
          )
          .all(options.threadId, afterGlobalSequence, options.limit)
      : this.db
          .prepare(
            `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at, sequence, global_sequence
             FROM orchestration_events
             WHERE global_sequence > ?
             ORDER BY global_sequence ASC
             LIMIT ?`,
          )
          .all(afterGlobalSequence, options.limit);

    return this.mapTranscriptRows(rows);
  }

  listEventReplayDescriptors(
    afterGlobalSequence: number,
    options: { threadId?: string; limit: number },
  ): PersistedRuntimeEventReplayDescriptor[] {
    const rows = options.threadId
      ? this.db
          .prepare(
            `SELECT e.thread_id, e.global_sequence,
             LENGTH(CAST(e.payload AS BLOB)) AS payload_bytes,
             LENGTH(CAST(p.envelope AS BLOB)) AS provenance_bytes
           FROM orchestration_events e
           LEFT JOIN orchestration_turn_provenance p
             ON e.method = 'turn.completed'
            AND p.thread_id = e.thread_id
            AND p.turn_id = e.turn_id
           WHERE e.thread_id = ? AND e.global_sequence > ?
           ORDER BY e.global_sequence ASC LIMIT ?`,
          )
          .all(options.threadId, afterGlobalSequence, options.limit)
      : this.db
          .prepare(
            `SELECT e.thread_id, e.global_sequence,
             LENGTH(CAST(e.payload AS BLOB)) AS payload_bytes,
             LENGTH(CAST(p.envelope AS BLOB)) AS provenance_bytes
           FROM orchestration_events e
           LEFT JOIN orchestration_turn_provenance p
             ON e.method = 'turn.completed'
            AND p.thread_id = e.thread_id
            AND p.turn_id = e.turn_id
           WHERE e.global_sequence > ?
           ORDER BY e.global_sequence ASC LIMIT ?`,
          )
          .all(afterGlobalSequence, options.limit);
    return (
      rows as Array<{
        thread_id: string;
        global_sequence: number;
        payload_bytes: number;
        provenance_bytes: number | null;
      }>
    ).map((row) => ({
      threadId: row.thread_id,
      globalSequence: row.global_sequence,
      // This is exactly JSON.stringify({ event, ...(provenance && { provenance }) })
      // without parsing either JSON blob. Both stored JSON strings are already
      // serialized UTF-8 values, and every wrapper byte is ASCII.
      serializedFrameBytes:
        Buffer.byteLength('{"event":') +
        row.payload_bytes +
        (row.provenance_bytes === null || row.provenance_bytes === undefined
          ? 0
          : Buffer.byteLength(',"provenance":') + row.provenance_bytes) +
        Buffer.byteLength('}'),
    }));
  }

  upsertSession(session: ProviderSession): void {
    // A provider may report the same already-persisted root Session again
    // with a fresh adapter timestamp. That is mutable provider state, not a
    // second attempt to claim immutable lineage. Keep the conflict check for
    // a lineage row that has no matching provider session (the hostile/manual
    // claim case pinned by the lineage contract tests).
    const priorPersistedSession = this.cachedStatement(
      `SELECT 1 FROM provider_session_state WHERE thread_id = ? LIMIT 1`,
    ).get(session.threadId);
    const existingLineage = this.conversationSessionLineage.sessionForExecution(
      session.threadId,
    );
    this.db.exec('SAVEPOINT upsert_session_history');
    try {
      // A Session's folder is its workspace binding: the continued-Session
      // admission check compares it with the folder the conversation started
      // in. An engine's later report of where its process now runs (Claude's
      // init after the agent ran `cd`, an adapter's refreshed session) is not
      // a rebinding, so once a row has a folder an upsert keeps it.
      this.cachedStatement(
        `INSERT INTO provider_session_state
          (thread_id, provider, status, model, cwd, resume_cursor, control_mode, attached_source, continuation_source_thread_id, adoption_idempotency_key, persist_session, ephemeral, tenant_execution_context, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           provider = excluded.provider,
           status = excluded.status,
           model = excluded.model,
           cwd = COALESCE(provider_session_state.cwd, excluded.cwd),
           resume_cursor = excluded.resume_cursor,
           control_mode = excluded.control_mode,
           attached_source = excluded.attached_source,
           continuation_source_thread_id = excluded.continuation_source_thread_id,
           adoption_idempotency_key = excluded.adoption_idempotency_key,
           persist_session = excluded.persist_session,
           ephemeral = excluded.ephemeral,
           tenant_execution_context = excluded.tenant_execution_context,
           updated_at = excluded.updated_at`,
      ).run(
        session.threadId,
        session.provider,
        session.status,
        session.model ?? null,
        session.cwd ?? null,
        session.resumeCursor === undefined
          ? null
          : JSON.stringify(session.resumeCursor),
        session.controlMode ?? 'station-owned',
        session.attachedSource === undefined
          ? null
          : JSON.stringify(session.attachedSource),
        session.continuationSourceThreadId ?? null,
        session.adoptionIdempotencyKey ?? null,
        // Keep legacy/undeclared 0 distinct from an explicit refusal (-1).
        // Older readers omit -1 and cannot enforce that refusal on downgrade.
        session.persistSession === true
          ? 1
          : session.persistSession === false
            ? -1
            : 0,
        session.ephemeral === true ? 1 : 0,
        session.tenantExecutionContext === undefined
          ? null
          : JSON.stringify(session.tenantExecutionContext),
        // A reserved child exists durably before the provider starts. Its
        // lineage creation time is therefore the Session's immutable
        // creation fact; an adapter's later process-start timestamp is an
        // observation, not authority to split those two records on restart.
        existingLineage?.createdAt ?? session.createdAt,
        session.updatedAt,
      );
      const conversationId = existingLineage?.predecessorSessionId
        ? existingLineage.conversationId
        : session.threadId;
      // A reserved child already has immutable non-root lineage. A root
      // session, in contrast, must still pass through establishInitial on
      // every upsert so a forged/conflicting legacy claim fails closed.
      if (
        !existingLineage ||
        (!existingLineage.predecessorSessionId && !priorPersistedSession)
      ) {
        this.conversationSessionLineage.establishInitialSession({
          conversationId,
          sessionId: session.threadId,
          createdAt: session.createdAt,
        });
        this.notifyLineageChanged(conversationId, session.threadId);
      }
      // #1536 B4: `conversationId` is the ROOT thread for a continuation
      // child, so writing this session's `createdAt` here stamped the child's
      // start time onto the conversation — every continuation made the
      // conversation look newly created, and `MIN(created_at)` in
      // `listConversationHistoryPage` returned the LATEST child's time
      // (measured: root 17:14:40 read back as the child's 17:14:45). A
      // conversation's creation time is its earliest Session's; only
      // `updated_at` moves forward.
      this.cachedStatement(
        `UPDATE orchestration_conversation_history
         SET tenant_id = ?, created_at = MIN(COALESCE(created_at, ?), ?), updated_at = ?
         WHERE thread_id = ?`,
      ).run(
        session.tenantExecutionContext?.tenantId ?? null,
        session.createdAt,
        session.createdAt,
        session.updatedAt,
        conversationId,
      );
      this.db.exec('RELEASE SAVEPOINT upsert_session_history');
    } catch (error) {
      // SQLite may already have rolled the whole transaction back
      // (SQLITE_FULL, IOERR, NOMEM); a ROLLBACK TO would then fail with
      // `no such savepoint` and hide the original error (#3561).
      if (this.db.isTransaction)
        this.db.exec(
          'ROLLBACK TO SAVEPOINT upsert_session_history; RELEASE SAVEPOINT upsert_session_history',
        );
      throw error;
    }
  }

  markSessionClosed(threadId: string, provider?: string): void {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare(
        `SELECT thread_id, provider, created_at FROM provider_session_state WHERE thread_id = ?`,
      )
      .get(threadId) as
      | { thread_id: string; provider: string; created_at: string }
      | undefined;

    if (!existing && !provider) return;

    this.db.exec('SAVEPOINT mark_session_closed_lineage');
    try {
      // The lineage read below would otherwise open a read snapshot that a
      // peer commit makes stale, and the INSERT's upgrade then fails BUSY
      // without waiting. That throw lands before the caller appends
      // `session.exited`, so the exit fact was lost (#3521).
      this.reserveEventAppendWriter();
      const lineage =
        this.conversationSessionLineage.sessionForExecution(threadId);
      // A peer can materialize the reserved child before this writer is acquired.
      if (
        !existing &&
        lineage?.predecessorSessionId &&
        !this.db
          .prepare('SELECT 1 FROM provider_session_state WHERE thread_id = ?')
          .get(threadId)
      ) {
        this.db.exec('RELEASE SAVEPOINT mark_session_closed_lineage');
        return;
      }
      this.cachedStatement(
        `INSERT INTO provider_session_state
          (thread_id, provider, status, model, resume_cursor, created_at, updated_at)
         VALUES (?, ?, 'closed', NULL, NULL, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           status = 'closed',
           tenant_execution_context = NULL,
           updated_at = excluded.updated_at`,
      ).run(
        threadId,
        provider ?? existing!.provider,
        existing?.created_at ?? now,
        now,
      );
      if (!lineage) {
        this.conversationSessionLineage.establishInitialSession({
          conversationId: threadId,
          sessionId: threadId,
          createdAt: existing?.created_at ?? now,
        });
        this.notifyLineageChanged(threadId, threadId);
      }
      this.db.exec('RELEASE SAVEPOINT mark_session_closed_lineage');
    } catch (error) {
      // SQLite may already have rolled the whole transaction back
      // (SQLITE_FULL, IOERR, NOMEM); a ROLLBACK TO would then fail with
      // `no such savepoint` and hide the original error (#3561).
      if (this.db.isTransaction)
        this.db.exec(
          'ROLLBACK TO SAVEPOINT mark_session_closed_lineage; RELEASE SAVEPOINT mark_session_closed_lineage',
        );
      throw error;
    }
  }

  private sessionInventory?: SessionInventoryReader;
  // A listing can require more than one projection pass. Reuse its raw rows
  // only while the SQLite stamp matches, never the caller's authorization.
  private readonly pendingInventories = new WeakMap<
    object,
    InventorySnapshot
  >();

  /** A list never waits inside a transaction. The service repeats its live
   * selection after each worker response. Validate only that selected set,
   * keeping facts whose per-thread append cursor has not moved. */
  /** The list facts of the archived threads among these. */
  archivedListingProjections(
    threadIds: readonly string[],
  ): Map<string, { events: PersistedRuntimeEvent[]; eventCount: number }> {
    return new Map(
      [...this.retention.archivedListings(threadIds)].map(
        ([id, { rows, eventCount }]) => [
          id,
          { events: rows.map((row) => this.mapEventRow(row)), eventCount },
        ],
      ),
    );
  }

  listingProjections(
    threadIds: readonly string[],
    previous?: ProjectionSnapshot,
    signal?: AbortSignal,
    cold?: readonly string[],
    activity: readonly string[] = [],
    deadline?: number,
  ) {
    signal?.throwIfAborted();
    if (this.isClosed) throw new Error('Session inventory reader closed');
    // The schedule store initializes its tables lazily. Only the writer
    // can do this, before the first read-only listing transaction starts.
    if (cold !== undefined) this.agentScheduleStore();
    if (this.databasePath === ':memory:' || this.db.isTransaction) {
      const outcome = { refreshed: threadIds.length, reused: 0 };
      return {
        events: this.listSessionProjectionEventsForThreads(threadIds),
        counts: this.countEventsByThreads(threadIds),
        projection: outcome,
        count: outcome,
      };
    }

    const marks = this.projectionHighWaters(threadIds);
    const stale: string[] = [];
    const current: ProjectionSnapshot['threads'] = new Map();
    const reused = new Map<
      string,
      { events: readonly PersistedRuntimeEvent[]; eventCount: number }
    >();
    for (const id of threadIds) {
      const pending = previous?.threads.get(id);
      if (pending && pending.highWater === marks.get(id)) {
        current.set(id, pending);
        continue;
      }
      const cached = !this.cachesDisabled
        ? this.cachedSessionProjection(id, marks)
        : undefined;
      if (cached?.events && cached.eventCount !== undefined)
        reused.set(id, {
          events: cached.events,
          eventCount: cached.eventCount,
        });
      else if (!marks.has(id)) current.set(id, { events: [], eventCount: 0 });
      else stale.push(id);
    }
    const listing = previous?.listing;
    const needsFacts =
      cold !== undefined &&
      (!listing ||
        listing.revision !== inventoryRevision(this.db) ||
        listing.drafts.size !== threadIds.length ||
        threadIds.some(
          (id) =>
            !listing.drafts.has(id) || listing.marks.get(id) !== marks.get(id),
        ) ||
        activity.some((id) => !listing.activity.has(id)) ||
        cold.some((id) => !listing.seeded.has(id)));
    if (stale.length || needsFacts) {
      // The deadline limits starting another projection request. The service
      // can still reread the inventory to check access after a late result.
      if (deadline !== undefined && performance.now() >= deadline)
        throw new Error(
          previous
            ? 'Session projections changed throughout the read'
            : 'Session listing took too long',
        );
      this.sessionInventory ??= new SessionInventoryReader(this.databasePath);
      return {
        waitForProjection: this.sessionInventory
          .project(stale, signal, cold && { ids: threadIds, cold, activity })
          .then((result) => {
            for (const [id, row] of result.threads) current.set(id, row);
            return { ...result, threads: current };
          }),
      };
    }
    const events = new Map<string, PersistedRuntimeEvent[]>();
    const counts = new Map<string, number>();
    const oversized = marks.size > SESSION_PROJECTION_CACHE_MAX;
    for (const id of threadIds) {
      const row = current.get(id) ?? reused.get(id)!;
      if (!this.cachesDisabled && current.has(id))
        this.storeSessionProjection(id, marks, row, oversized);
      events.set(
        id,
        row.events.map((event) => this.hydrateAttachments(event)),
      );
      if (row.eventCount) counts.set(id, row.eventCount);
    }
    return {
      events,
      counts,
      listing: listing && {
        ...listing,
        owned: this.resolveOwnedActivities(listing.owned),
        prompted: new Map(
          [...listing.prompted].map(([id, event]) => [
            id,
            this.hydrateAttachments(event),
          ]),
        ),
      },
      projection: { refreshed: current.size, reused: reused.size },
      count: { refreshed: marks.size - reused.size, reused: reused.size },
    };
  }

  readSessions(): ProviderSession[] {
    return this.db
      .prepare(SESSION_INVENTORY_SQL)
      .all()
      .map(mapPersistedSessionRow);
  }

  /** Validate the reader snapshot on the owning connection immediately before
   * applying live authorization. A separate await here could reopen the race. */
  async withSessionInventory<T>(
    consume: (
      sessions: ProviderSession[],
      owner: (id: string) => string | undefined,
    ) => T,
    signal?: AbortSignal,
    listing?: object,
  ): Promise<T> {
    signal?.throwIfAborted();
    if (this.isClosed) throw new Error('Session inventory reader closed');
    if (this.databasePath === ':memory:' || this.db.isTransaction)
      return consume(this.readSessions(), (id) =>
        this.findSessionOwnerUserId(id),
      );
    const deliver = (snapshot: InventorySnapshot) => {
      const owners = new Map<string, string | null>();
      const sessions = snapshot.rows.map((row) => {
        const session = mapPersistedSessionRow(row);
        const owner = row.owner_or_archived;
        if (owner === null || typeof owner === 'string')
          owners.set(session.threadId, owner);
        else if (owner !== 1)
          throw new Error('Invalid session inventory owner');
        return session;
      });
      // An absent entry is either archived or a live-only session. An explicit
      // null is an ownerless row and is valid only during this observation.
      return consume(sessions, (id) =>
        owners.has(id)
          ? (owners.get(id) ?? undefined)
          : this.retention.listedOwner(() => this.findSessionOwnerUserId(id)),
      );
    };
    const previous = listing && this.pendingInventories.get(listing);
    if (previous && previous.revision === inventoryRevision(this.db))
      return deliver(previous);
    this.sessionInventory ??= new SessionInventoryReader(this.databasePath);
    const deadline = performance.now() + 10_000;
    do {
      const snapshot = await this.sessionInventory.read(signal);
      signal?.throwIfAborted();
      if (this.isClosed) throw new Error('Session inventory reader closed');
      if (snapshot.revision === inventoryRevision(this.db)) {
        if (listing) this.pendingInventories.set(listing, snapshot);
        return deliver(snapshot);
      }
    } while (performance.now() < deadline);
    throw new Error('Session inventory changed throughout the read');
  }

  /**
   * The analytics read is intentionally SQL-narrowed before it can enumerate
   * a session id. A hosted caller that names another tenant gets the exact
   * same empty result as one with no matching receipts.
   */
  readUsageSessionThreadIds(input: {
    ownerUserId: string;
    /**
     * RD-2: every id the reader's records may be stored under (the operator
     * and their devices); absent, only `ownerUserId`.
     */
    ownerUserIds?: readonly string[];
    tenantId?: string;
  }): string[] {
    const owners = [...new Set(input.ownerUserIds ?? [input.ownerUserId])];
    if (owners.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT state.thread_id
         FROM provider_session_state state
         INNER JOIN orchestration_conversation_history history
           ON history.thread_id = state.thread_id
         WHERE history.owner_user_id IN (${owners.map(() => '?').join(', ')})
           AND ((? IS NULL AND history.tenant_id IS NULL) OR history.tenant_id = ?)
           AND state.ephemeral = 0
         ORDER BY state.created_at ASC`,
      )
      .all(...owners, input.tenantId ?? null, input.tenantId ?? null) as Array<{
      thread_id: string;
    }>;
    return rows.map((row) => row.thread_id);
  }

  /** Only metadata for the requested sources. Do not read transcripts or wake providers. */
  workMapSessions(ids: readonly string[]) {
    const result = new Map<
      string,
      {
        sessionId: string;
        conversationId: string;
        project?: string;
        agent?: string;
        title?: string;
        status: string;
        at: string;
      }
    >();
    const read =
      this.db.prepare(`SELECT s.thread_id, s.status, s.updated_at, h.title, h.project_slug, h.agent_slug
      FROM provider_session_state s LEFT JOIN orchestration_conversation_history h ON h.thread_id=s.thread_id
      WHERE s.thread_id IN (SELECT value FROM json_each(?)) AND COALESCE(s.ephemeral,0)=0`);
    const names = this.conversationNamesForThreads(ids);
    for (const row of read.all(JSON.stringify(ids))) {
      const sessionId = String(row.thread_id);
      result.set(sessionId, {
        sessionId,
        conversationId:
          this.conversationForSession(sessionId)?.conversationId ?? sessionId,
        project:
          typeof row.project_slug === 'string' ? row.project_slug : undefined,
        title:
          names.get(sessionId) ??
          (typeof row.title === 'string' ? row.title : undefined),
        agent: typeof row.agent_slug === 'string' ? row.agent_slug : undefined,
        status: String(row.status),
        at: String(row.updated_at),
      });
    }
    return result;
  }

  hasWorkSourceTurn(sessionId: string, turnId: string) {
    return !!this.db
      .prepare(
        'SELECT 1 FROM orchestration_events WHERE thread_id=? AND turn_id=? LIMIT 1',
      )
      .get(sessionId, turnId);
  }

  /** Whether the turn this thread's latest error ended had used a tool. */
  latestErrorCutOffWork(threadId: string): boolean {
    return (
      this.cachedStatement(
        `SELECT 1 FROM orchestration_events
          WHERE thread_id = ? AND method = 'tool.started'
            AND turn_id = (
              SELECT turn_id FROM orchestration_events
               WHERE thread_id = ? AND method = 'runtime.error'
                 AND turn_id IS NOT NULL
               ORDER BY rowid DESC LIMIT 1)
          LIMIT 1`,
      ).get(threadId, threadId) !== undefined
    );
  }

  /** Whether two Sessions run the same Agent on the same engine and folder. */
  sameSessionBinding(threadId: string, otherThreadId: string): boolean {
    const binding = this.cachedStatement(
      `SELECT provider,
              json_extract(payload, '$.cwd') AS cwd,
              json_extract(payload, '$.metadata.targetId') AS agent,
              json_extract(payload, '$.metadata.executionAgentId') AS executionAgent,
              json_extract(payload, '$.metadata.connectionId') AS connection
         FROM orchestration_events
        WHERE thread_id = ? AND method = 'session.configured'
          AND json_extract(payload, '$.metadata.targetKind') = 'agent'
        ORDER BY rowid DESC LIMIT 1`,
    );
    const one = binding.get(threadId);
    return (
      one !== undefined && isDeepStrictEqual(one, binding.get(otherThreadId))
    );
  }

  /**
   * The route at a particular outcome. OpenCode's step emits a model-only
   * configuration after the start metadata that names the saved connection.
   */
  readModelRouteAt(
    threadId: string,
    eventId: string,
  ): { connectionId: string; model: string } | undefined {
    const row = this.cachedStatement(
      `SELECT
        (SELECT json_extract(config.payload, '$.metadata.connectionId')
           FROM orchestration_events config
          WHERE config.thread_id = terminal.thread_id AND config.sequence <= terminal.sequence
            AND config.method IN ('session.configured','session.started')
            AND json_type(config.payload, '$.metadata.connectionId') = 'text'
          ORDER BY config.sequence DESC LIMIT 1) AS connectionId,
        (SELECT json_extract(config.payload, '$.model')
           FROM orchestration_events config
          WHERE config.thread_id = terminal.thread_id AND config.sequence <= terminal.sequence
            AND config.method = 'session.configured' AND json_type(config.payload, '$.model') = 'text'
          ORDER BY config.sequence DESC LIMIT 1) AS model
        FROM orchestration_events terminal
       WHERE terminal.id = ? AND terminal.thread_id = ?`,
    ).get(eventId, threadId) as
      | { connectionId?: unknown; model?: unknown }
      | undefined;
    return typeof row?.connectionId === 'string' &&
      typeof row.model === 'string'
      ? { connectionId: row.connectionId, model: row.model }
      : undefined;
  }

  /** The engine connection this thread's Session was started on. */
  readSessionConnectionId(threadId: string): string | undefined {
    const row = this.cachedStatement(
      `SELECT json_extract(payload, '$.metadata.connectionId') AS id
         FROM orchestration_events
        WHERE thread_id = ? AND method = 'session.configured'
        ORDER BY rowid DESC LIMIT 1`,
    ).get(threadId) as { id?: unknown } | undefined;
    return typeof row?.id === 'string' ? row.id : undefined;
  }

  /** The account key the engine session of this thread was started with. */
  readSessionAccountKey(threadId: string): string | undefined {
    const row = this.cachedStatement(
      `SELECT json_extract(payload, '$.metadata.usageAccountKey') AS key
         FROM orchestration_events
        WHERE thread_id = ? AND method = 'session.configured'
        ORDER BY rowid DESC LIMIT 1`,
    ).get(threadId) as { key?: unknown } | undefined;
    return typeof row?.key === 'string' ? row.key : undefined;
  }

  readSessionByThread(threadId: string): ProviderSession | undefined {
    const row = this.cachedStatement(
      `SELECT thread_id, provider, status, model, cwd, resume_cursor, control_mode,
                attached_source, continuation_source_thread_id, adoption_idempotency_key, persist_session, ephemeral,
                tenant_execution_context, created_at, updated_at
         FROM provider_session_state WHERE thread_id = ?`,
    ).get(threadId);
    return row ? mapPersistedSessionRow(row) : undefined;
  }

  /**
   * Persisted session ids under one thread-id prefix, oldest first. Internal
   * inventory for a narrowed read model (#5051); never exposed to callers and
   * not readability-checked here. A half-open range ('p:' <= id < 'p;'), not
   * LIKE, so it is exact regardless of case_sensitive_like and seeks the
   * primary key.
   */
  listSessionIdsByThreadPrefix(prefix: string): string[] {
    if (!prefix) throw new Error('thread prefix is required');
    const upper = `${prefix.slice(0, -1)}${String.fromCharCode(
      prefix.charCodeAt(prefix.length - 1) + 1,
    )}`;
    const rows = this.db
      .prepare(
        `SELECT thread_id FROM provider_session_state
         WHERE thread_id >= ? AND thread_id < ?
         ORDER BY created_at ASC`,
      )
      .all(prefix, upper) as Array<{ thread_id: string }>;
    return rows.map((row) => row.thread_id);
  }

  /**
   * What the agents of the chats in a folder wrote and handed over, for the
   * clean-up of that folder (`files-named-in-chats.ts`). A stored event that
   * can't be read throws: it could name a file.
   */
  readAnswersAndOutputsIn(folder: string): Array<{
    threadId: string;
    cwd: string;
    delivered: Array<{ path: string; digest: string; length: number }>;
    answers: string[];
  }> {
    const inside = `${folder}${sep}`;
    const chats = this.db
      .prepare(
        `SELECT thread_id, cwd FROM provider_session_state
          WHERE cwd = ? OR substr(cwd, 1, ?) = ?`,
      )
      .all(folder, inside.length, inside) as Array<{
      thread_id: string;
      cwd: string;
    }>;
    return chats.map(({ thread_id, cwd }) =>
      this.retention.read(thread_id, (db) => {
        const outputs = db
          .prepare(
            `SELECT json_extract(descriptor, '$.relativePath') AS path,
                    json_extract(descriptor, '$.digest') AS digest,
                    json_extract(descriptor, '$.length') AS length
               FROM orchestration_declared_outputs
              WHERE thread_id = ?
                AND json_extract(descriptor, '$.kind') = 'workspace-file'`,
          )
          .all(thread_id) as Array<{
          path: string;
          digest: string;
          length: number;
        }>;
        const parts = db
          .prepare(
            `SELECT turn_id, json_extract(payload, '$.itemId') AS item,
                    CASE method WHEN 'content.text-delta'
                      THEN json_extract(payload, '$.delta')
                      ELSE ${spilledTextSql('$.outputText', 'orchestration_events.thread_id')}
                    END AS text
               FROM orchestration_events
              WHERE thread_id = ?
                AND method IN ('content.text-delta', 'turn.completed')
              ORDER BY +sequence`,
          )
          .all(thread_id) as Array<{
          turn_id: string | null;
          item: string | null;
          text: string | null;
        }>;
        // A name can be split over the parts of one answer.
        const answers = new Map<string, string[]>();
        for (const { turn_id, item, text } of parts) {
          if (typeof text !== 'string') continue;
          const answer = JSON.stringify([turn_id, item]);
          const known = answers.get(answer);
          if (known) known.push(text);
          else answers.set(answer, [text]);
        }
        return {
          threadId: thread_id,
          cwd,
          delivered: outputs,
          answers: [...answers.values()].map((texts) => texts.join('')),
        };
      }),
    );
  }

  /**
   * Intent-shaped continuation seam. The caller can observe durable lineage
   * and reserve one successor, but cannot mutate arbitrary SQLite rows.
   */
  conversationSessions(
    conversationId: string,
  ): readonly Readonly<ConversationSessionLineage>[] {
    return this.conversationSessionLineage.sessionsForConversation(
      conversationId,
    );
  }

  /** Immutable conversation owner for one exact execution Session. */
  conversationForSession(
    sessionId: string,
  ): Readonly<ConversationSessionLineage> | undefined {
    return this.conversationSessionLineage.sessionForExecution(sessionId);
  }

  /**
   * The conversation's OWN first prompted turn, when the thread asked about is
   * a continuation child rather than the conversation's root Session.
   *
   * #1536 B4: a continuation mints a new thread (`<root>:session:<uuid>`), and
   * `buildOrchestrationSessionSummary` folds one thread's events — so the
   * child's `displayTitle` was the second thing the person said, and every
   * surface that titles a session from it (Home's "Continue most recent work",
   * the dock rail, the open-chats list) renamed the conversation each turn.
   *
   * `undefined` for a root thread: it already folds its own first turn, and
   * returning it here would make two paths answer one question.
   *
   * Derived at read time on purpose, which is also what makes it retroactive: a
   * conversation recorded before this existed gets the right title on its next
   * read. The stored projection rows are NOT repaired — see the migration note
   * in `projectConversationHistoryEvent` (#1536 L6).
   */
  conversationRootFirstPromptedTurn(
    threadId: string,
    hydrate = true,
  ): PersistedRuntimeEvent | undefined {
    const lineage =
      this.conversationSessionLineage.sessionForExecution(threadId);
    if (!lineage?.predecessorSessionId) return undefined;
    if (lineage.conversationId === threadId) return undefined;
    return this.firstTurnStartedWithPrompt(
      lineage.conversationId,
      false,
      hydrate,
    );
  }

  /** Single-thread {@link conversationDraftFactsForThreads}. */
  conversationDraftFacts(threadId: string): ConversationDraftFacts {
    return this.conversationDraftFactsForThreads([threadId]).get(threadId)!;
  }

  conversationStartContext(
    sessionId: string,
  ):
    | import('./conversation-handoff-module.js').ConversationContextSeedPin
    | undefined {
    const row = this.cachedStatement(
      'SELECT seed_pin_json FROM orchestration_conversation_start_context WHERE session_id = ?',
    ).get(sessionId) as { seed_pin_json: string } | undefined;
    return row ? readConversationContextSeedPin(row.seed_pin_json) : undefined;
  }

  reserveConversationStartContext(
    sessionId: string,
    pin: import('./conversation-handoff-module.js').ConversationContextSeedPin,
  ): import('./conversation-handoff-module.js').ConversationContextSeedPin {
    const validated = readConversationContextSeedPin(JSON.stringify(pin));
    this.db.exec('SAVEPOINT reserve_start_context');
    try {
      this.reserveEventAppendWriter();
      const existing = this.conversationStartContext(sessionId);
      if (existing) {
        this.db.exec('RELEASE SAVEPOINT reserve_start_context');
        return existing;
      }
      const lineage = this.conversationForSession(sessionId);
      if (!lineage?.predecessorSessionId || this.readSessionByThread(sessionId))
        throw new ConversationStartContextError(
          'Continuation context must be reserved before its child starts.',
        );
      for (const cutoff of validated.sourceCutoffs) {
        const source = this.conversationForSession(cutoff.sessionId);
        if (
          !source ||
          source.conversationId !== lineage.conversationId ||
          source.ordinal >= lineage.ordinal ||
          this.readSessionInventoryHighWater(cutoff.sessionId) !==
            cutoff.throughSequence
        )
          throw new ConversationStartContextError(
            'Conversation context changed before its continuation reservation.',
          );
      }
      this.db
        .prepare(
          'INSERT INTO orchestration_conversation_start_context(session_id, seed_pin_json) VALUES (?, ?)',
        )
        .run(sessionId, JSON.stringify(validated));
      this.db.exec('RELEASE SAVEPOINT reserve_start_context');
      return validated;
    } catch (error) {
      this.db.exec(
        'ROLLBACK TO SAVEPOINT reserve_start_context; RELEASE SAVEPOINT reserve_start_context',
      );
      throw error;
    }
  }

  reserveNextConversationSession(input: {
    conversationId: string;
    predecessorSessionId: string;
    proposedSessionId: string;
    createdAt: string;
    coordinatorToolsRestart?: boolean;
  }): {
    lineage: Readonly<ConversationSessionLineage>;
    outcome: 'created' | 'existing';
  } {
    const reserved = this.conversationSessionLineage.reserveNextSession(input);
    this.notifyLineageChanged(
      reserved.lineage.conversationId,
      reserved.lineage.sessionId,
    );
    return reserved;
  }

  isCoordinatorToolsRestart(sessionId: string): boolean {
    const exists = this.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_coordinator_tools_restarts'",
      )
      .get();
    return (
      !!exists &&
      !!this.db
        .prepare(
          'SELECT 1 FROM orchestration_coordinator_tools_restarts WHERE session_id = ?',
        )
        .get(sessionId)
    );
  }

  isCoordinatorConversation(conversationId: string): boolean {
    const exists = this.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'coordinator_designations'",
      )
      .get();
    return (
      !!exists &&
      !!this.db
        .prepare(
          'SELECT 1 FROM coordinator_designations WHERE conversation_id = ?',
        )
        .get(conversationId)
    );
  }

  /** Seal a key before any handoff reservation can claim it. */
  withdrawUnreservedConversationHandoff(
    conversationId: string,
    idempotencyKey: string,
  ): boolean {
    const result = this.db
      .prepare(`
      INSERT INTO orchestration_handoff_withdrawals (conversation_id, idempotency_key)
      SELECT ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM orchestration_conversation_handoffs
        WHERE conversation_id = ? AND idempotency_key = ?
      )
      ON CONFLICT (conversation_id, idempotency_key)
      DO UPDATE SET idempotency_key = excluded.idempotency_key
      RETURNING idempotency_key
    `)
      .get(conversationId, idempotencyKey, conversationId, idempotencyKey);
    return result !== undefined;
  }

  /**
   * Persist the Station-owned marker for an explicit Agent/engine handoff.
   * This is intentionally unavailable to ordinary continuation callers.
   */
  reserveConversationHandoff(
    input: ConversationHandoffMarker,
    staged?: boolean,
  ): ReturnType<ConversationHandoffModule['reserve']> {
    return this.conversationHandoffs.reserve(input, staged);
  }

  assertNativeSessionMutable(sessionId: string): void {
    const row = this.db
      .prepare(`SELECT owners.owner_session_id, owners.pending_session_id
      FROM orchestration_native_session_bindings binding
      JOIN orchestration_native_session_owners owners USING(identity_key)
      WHERE binding.session_id = ?`)
      .get(sessionId) as
      | { owner_session_id: string; pending_session_id: string | null }
      | undefined;
    if (row && (row.owner_session_id !== sessionId || row.pending_session_id)) {
      throw new Error(
        'The native conversation is owned by another execution Session.',
      );
    }
  }

  /** Opaque identity recorded in the invocation binding before the provider effect. */
  nativeSessionBindingIdentity(sessionId: string): string | undefined {
    const row = this.db
      .prepare(
        'SELECT identity_key FROM orchestration_native_session_bindings WHERE session_id = ?',
      )
      .get(sessionId) as { identity_key: string } | undefined;
    return row?.identity_key;
  }

  nativeSessionOwnedBy(sessionId: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM orchestration_native_session_bindings binding
      JOIN orchestration_native_session_owners owners USING(identity_key)
      WHERE binding.session_id = ? AND owners.owner_session_id = ? AND owners.pending_session_id IS NULL`)
      .get(sessionId, sessionId);
    return row !== undefined;
  }

  nativeSessionReservedFor(
    sourceSessionId: string,
    targetSessionId: string,
  ): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM orchestration_native_session_bindings binding
      JOIN orchestration_native_session_owners owners USING(identity_key)
      WHERE binding.session_id = ? AND
        ((owners.owner_session_id = ? AND owners.pending_session_id = ?) OR
         (owners.owner_session_id = ? AND owners.pending_session_id IS NULL))`)
        .get(
          sourceSessionId,
          sourceSessionId,
          targetSessionId,
          targetSessionId,
        ) !== undefined
    );
  }

  /**
   * Completion witnesses pin the identity that accepted the literal seed; a
   * carrier may later rebind profiles. Keys stay private and callers authorize
   * the Conversation.
   */
  nativeContextDeliverySessions(
    conversationId: string,
    sessionId: string,
  ): readonly string[] {
    const rows = this.db
      .prepare(`SELECT handoff.session_id
      FROM orchestration_native_session_bindings own
      JOIN orchestration_conversation_handoffs handoff ON handoff.conversation_id = ?
      JOIN orchestration_context_seed_witnesses witness
        ON witness.thread_id = handoff.session_id AND witness.context_kind = 'handoff'
        AND witness.native_identity_key = own.identity_key
      JOIN orchestration_conversation_sessions lineage ON lineage.session_id = handoff.session_id
      WHERE own.session_id = ? AND lineage.conversation_id = ?
      ORDER BY lineage.ordinal ASC`)
      .all(conversationId, sessionId, conversationId) as Array<{
      session_id: string;
    }>;
    return rows.map((row) => row.session_id);
  }

  claimNativeSessionIdentity(
    identityKey: string,
    sessionId: string,
    allowProfileRebind = false,
  ): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const binding = this.db
        .prepare(
          'SELECT identity_key FROM orchestration_native_session_bindings WHERE session_id = ?',
        )
        .get(sessionId) as { identity_key: string } | undefined;
      this.assertNativeSessionMutable(sessionId);
      if (
        binding &&
        binding.identity_key !== identityKey &&
        !allowProfileRebind
      ) {
        throw new Error(
          'An execution Session cannot silently change native identity.',
        );
      }
      const owner = this.db
        .prepare(
          'SELECT owner_session_id, pending_session_id FROM orchestration_native_session_owners WHERE identity_key = ?',
        )
        .get(identityKey) as
        | { owner_session_id: string; pending_session_id: string | null }
        | undefined;
      if (owner?.pending_session_id)
        throw new Error(
          'Native ownership transfer is waiting for confirmed retirement.',
        );
      if (owner && owner.owner_session_id !== sessionId) {
        const lineage = this.conversationForSession(sessionId);
        const prior = this.db
          .prepare(
            'SELECT identity_key, retired FROM orchestration_native_session_bindings WHERE session_id = ?',
          )
          .get(owner.owner_session_id) as
          | { identity_key: string; retired: number }
          | undefined;
        if (
          lineage?.predecessorSessionId !== owner.owner_session_id ||
          prior?.identity_key !== identityKey ||
          prior.retired !== 1
        ) {
          throw new Error(
            'The native conversation is owned by another execution Session.',
          );
        }
      }
      this.db
        .prepare(`INSERT INTO orchestration_native_session_owners(identity_key, owner_session_id)
        VALUES (?, ?) ON CONFLICT(identity_key) DO UPDATE SET owner_session_id=excluded.owner_session_id`)
        .run(identityKey, sessionId);
      this.db
        .prepare(`INSERT INTO orchestration_native_session_bindings(session_id, identity_key, retired)
        VALUES (?, ?, 0) ON CONFLICT(session_id) DO UPDATE SET identity_key=excluded.identity_key, retired=0`)
        .run(sessionId, identityKey);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recordNativeSessionRetired(sessionId: string): void {
    this.db
      .prepare(
        'UPDATE orchestration_native_session_bindings SET retired=1 WHERE session_id=?',
      )
      .run(sessionId);
  }

  completeNativeReturnRetirement(handoffSessionId: string): void {
    const marker = this.conversationHandoffForSession(handoffSessionId);
    if (!marker?.nativeReturnSourceSessionId)
      throw new Error('Native return reservation was not found.');
    this.db
      .prepare(`UPDATE orchestration_native_session_owners
      SET owner_session_id=?, pending_session_id=NULL
      WHERE pending_session_id=? AND owner_session_id=? AND identity_key IN
        (SELECT identity_key FROM orchestration_native_session_bindings WHERE session_id=? AND retired=1)`)
      .run(
        handoffSessionId,
        handoffSessionId,
        marker.nativeReturnSourceSessionId,
        marker.nativeReturnSourceSessionId,
      );
    if (!this.nativeSessionOwnedBy(handoffSessionId)) {
      throw new Error('The source native engine has not confirmed retirement.');
    }
  }

  describeConversationHandoff(
    marker: ConversationHandoffMarker,
    outcome: 'created' | 'existing',
  ): ReturnType<ConversationHandoffModule['reserve']> {
    return this.conversationHandoffs.describe(marker, outcome);
  }

  /** Browser-safe persisted binding; callers authorize the conversation before projecting it. */
  projectConversationHandoff(
    marker: ConversationHandoffMarker,
  ): ConversationHandoffProjection {
    const disclosure = this.describeConversationHandoff(marker, 'existing');
    const targetSession = this.readSessionByThread(marker.sessionId);
    const startEvent = this.latestEventByMethod(
      marker.sessionId,
      'session.started',
    )?.payload;
    const startMetadata =
      startEvent?.method === 'session.started'
        ? startEvent.metadata
        : undefined;
    const expectedDefinitionFingerprint =
      marker.targetExecutionAgentId &&
      typeof startMetadata?.expectedDefinitionFingerprint === 'string' &&
      /^sha256:[0-9a-f]{64}$/.test(startMetadata.expectedDefinitionFingerprint)
        ? startMetadata.expectedDefinitionFingerprint
        : undefined;
    return {
      predecessorSessionId: marker.predecessorSessionId,
      sessionId: marker.sessionId,
      idempotencyKey: marker.idempotencyKey,
      targetAgentId: marker.targetAgentId,
      ...(marker.targetExecutionAgentId
        ? { targetExecutionAgentId: marker.targetExecutionAgentId }
        : {}),
      ...(targetSession ? { targetProvider: targetSession.provider } : {}),
      ...(expectedDefinitionFingerprint
        ? { expectedDefinitionFingerprint }
        : {}),
      ...(marker.targetConnectionId
        ? { targetConnectionId: marker.targetConnectionId }
        : {}),
      ...(marker.targetModelId ? { targetModelId: marker.targetModelId } : {}),
      createdAt: marker.createdAt,
      carried: disclosure.carried,
      reset: disclosure.reset,
      ...(marker.nativeReturnSourceSessionId
        ? {
            nativeReturn: {
              sourceSessionId: marker.nativeReturnSourceSessionId,
            },
          }
        : {}),
    };
  }

  conversationHandoffForSession(
    sessionId: string,
  ): Readonly<ConversationHandoffMarker> | undefined {
    return this.conversationHandoffs.markerForSession(sessionId);
  }

  conversationHandoffForPredecessor(
    sessionId: string,
  ): Readonly<ConversationHandoffMarker> | undefined {
    return this.conversationHandoffs.markerForPredecessor(sessionId);
  }

  conversationHandoffByKey(
    conversationId: string,
    idempotencyKey: string,
  ): Readonly<ConversationHandoffMarker> | undefined {
    return this.conversationHandoffs.markerForKey(
      conversationId,
      idempotencyKey,
    );
  }

  listConversationHandoffs(
    conversationId: string,
  ): readonly Readonly<ConversationHandoffMarker>[] {
    return this.conversationHandoffs.markersForConversation(conversationId);
  }

  reserveConversationContextBoundary(input: ConversationContextBoundaryMarker) {
    return this.conversationContextBoundaries.reserve(input);
  }

  contextCompactionStore() {
    return createSqliteContextCompactionStore(this.db);
  }
  projectSupervisionStore() {
    return createSqliteProjectSupervisionStore(this.db);
  }

  conversationContextBoundaryForSuccessor(sessionId: string) {
    return this.conversationContextBoundaries.forSuccessor(sessionId);
  }

  conversationContextBoundaryByKey(
    conversationId: string,
    idempotencyKey: string,
  ) {
    return this.conversationContextBoundaries.byKey(
      conversationId,
      idempotencyKey,
    );
  }

  claimConversationContextBoundaryColdStart(
    boundaryId: string,
    startCommandId: string,
    at: string,
  ) {
    return this.conversationContextBoundaries.claimColdStart(
      boundaryId,
      startCommandId,
      at,
    );
  }

  listConversationContextBoundaries(conversationId: string) {
    return this.conversationContextBoundaries.listForConversation(
      conversationId,
    );
  }

  consumeConversationContextBoundary(
    boundaryId: string,
    startCommandId: string,
    at: string,
  ) {
    return this.conversationContextBoundaries.consumeAcceptedStart(
      boundaryId,
      startCommandId,
      at,
    );
  }

  releaseConversationContextBoundaryFailedClaim(
    boundaryId: string,
    at: string,
  ) {
    return this.conversationContextBoundaries.releaseProvablyFailedClaim(
      boundaryId,
      at,
    );
  }

  markConversationContextBoundaryIndeterminate(boundaryId: string, at: string) {
    return this.conversationContextBoundaries.markIndeterminate(boundaryId, at);
  }

  cancelConversationContextBoundary(boundaryId: string, at: string) {
    return this.conversationContextBoundaries.cancelReserved(boundaryId, at);
  }

  /**
   * Indexed Session scope for exact-answer authorization. This deliberately
   * reads the durable conversation projection, not a turn window: project
   * attribution can be established by a Session-level event with no turn id.
   */
  readConversationProjectSlug(threadId: string): string | undefined {
    return (
      this.readConversationProjectScope(threadId)?.projectSlug ?? undefined
    );
  }

  /**
   * Every chat that names a Project, archived and ended ones too, from the one
   * row each of them has. Reading their starts would take seconds.
   */
  async chatProjects(): Promise<{ chatId: string; projectSlug: string }[]> {
    // Old rows may not say it yet. In small steps, so that nobody waits long.
    while (!this.fillOldProjectSlugs(50))
      await new Promise((resolve) => setImmediate(resolve));
    return this.db
      .prepare(
        `SELECT COALESCE(cs.conversation_id, h.thread_id) AS chatId,
                h.project_slug AS projectSlug
           FROM orchestration_conversation_history h
           LEFT JOIN orchestration_conversation_sessions cs ON cs.session_id = h.thread_id
          WHERE h.project_slug IS NOT NULL`,
      )
      .all() as { chatId: string; projectSlug: string }[];
  }

  /** Null records an unbound Session. An absent row cannot prove its scope. */
  readConversationProjectScope(
    threadId: string,
  ): { projectSlug: string | null } | undefined {
    const row = this.db
      .prepare(
        `SELECT project_slug FROM orchestration_conversation_history
         WHERE thread_id = ? LIMIT 1`,
      )
      .get(threadId) as { project_slug: string | null } | undefined;
    if (
      row &&
      (row.project_slug === null ||
        (typeof row.project_slug === 'string' && row.project_slug.length > 0))
    )
      return { projectSlug: row.project_slug };
  }

  /**
   * What a Session has said about its Project, in its start or in any later
   * settings event, the newest statement last. Engines publish settings without
   * a Project at each turn; those say nothing about it and are not in here.
   * `readConversationProjectScope` keeps only the first name, so it can't tell
   * whether another one followed. `undefined`: an event could not be read.
   *
   * A long chat has one such event per turn, so the answer is kept until the
   * Session publishes another one.
   */
  readSessionProjectNames(
    threadId: string,
  ): readonly SessionProjectStatement[] | undefined {
    const newest = this.cachedStatement(
      `SELECT (SELECT id FROM orchestration_events
                WHERE thread_id = ?1 AND method = 'session.started'
                ORDER BY sequence DESC LIMIT 1) AS started,
              (SELECT id FROM orchestration_events
                WHERE thread_id = ?1 AND method = 'session.configured'
                ORDER BY sequence DESC LIMIT 1) AS configured`,
    ).get(threadId) as { started: string | null; configured: string | null };
    const through = JSON.stringify([newest.started, newest.configured]);
    const kept = this.sessionProjectNames.get(threadId);
    if (kept?.through === through) return kept.names;
    const names = this.selectSessionProjectNames(threadId);
    if (!this.cachesDisabled) {
      if (this.sessionProjectNames.size >= 2_000)
        this.sessionProjectNames.delete(
          this.sessionProjectNames.keys().next().value!,
        );
      this.sessionProjectNames.set(threadId, { through, names });
    }
    return names;
  }

  private readonly sessionProjectNames = new Map<
    string,
    {
      through: string;
      names: readonly SessionProjectStatement[] | undefined;
    }
  >();

  private selectSessionProjectNames(
    threadId: string,
  ): readonly SessionProjectStatement[] | undefined {
    const rows = this.cachedStatement(
      `SELECT NULLIF(json_type(body, '$.metadata.projectSlug'), 'null') AS slug_type,
              json_extract(body, '$.metadata.projectSlug') AS slug,
              NULLIF(json_type(body, '$.metadata.localProjectId'), 'null') AS id_type,
              json_extract(body, '$.metadata.localProjectId') AS id,
              json_type(body, '$.metadata.projectAttribution') IS NOT NULL AS unproven,
              body IS NULL AS broken,
              MIN(created_at) AS first_said_at, MAX(sequence) AS last_said
         FROM (SELECT created_at, sequence,
                      CASE WHEN json_valid(payload) THEN payload END AS body
                 FROM orchestration_events
                WHERE thread_id = ?
                  AND method IN ('session.started', 'session.configured'))
        WHERE body IS NULL OR slug_type IS NOT NULL OR id_type IS NOT NULL OR unproven
        GROUP BY slug_type, slug, id_type, id, unproven, broken
        ORDER BY last_said`,
    ).all(threadId) as {
      slug_type: string | null;
      slug: unknown;
      id_type: string | null;
      id: unknown;
      broken: number;
      first_said_at: string;
    }[];
    const text = (type: string | null) => type === null || type === 'text';
    if (
      rows.some(
        (row) => row.broken || !text(row.slug_type) || !text(row.id_type),
      )
    )
      return undefined;
    return rows.map((row) => ({
      ...(row.slug_type ? { projectSlug: String(row.slug) } : {}),
      ...(row.id_type ? { localProjectId: String(row.id) } : {}),
      firstSaidAt: row.first_said_at,
    }));
  }

  /** Deliberate composition seam; callers receive conversation intent, never SQLite. */
  private composeConversationSessionLineage(): ConversationSessionLineageModule {
    const read = (row: any): ConversationSessionLineage => ({
      conversationId: row.conversation_id,
      sessionId: row.session_id,
      ordinal: row.ordinal,
      ...(row.predecessor_session_id
        ? { predecessorSessionId: row.predecessor_session_id }
        : {}),
      createdAt: row.created_at,
    });
    const readAllLineage = (): ConversationSessionLineage[] =>
      this.db
        .prepare(
          `SELECT conversation_id, session_id, ordinal,
                    predecessor_session_id, created_at
             FROM orchestration_conversation_sessions
             ORDER BY conversation_id ASC, ordinal ASC, session_id ASC`,
        )
        .all()
        .map(read);
    const validateLineageStructure = (
      lineages: readonly ConversationSessionLineage[],
    ): void => {
      const bySession = new Map(
        lineages.map((lineage) => [lineage.sessionId, lineage]),
      );
      const childrenByPredecessor = new Map<
        string,
        ConversationSessionLineage[]
      >();
      for (const lineage of lineages) {
        if (lineage.ordinal === 0) {
          if (
            lineage.sessionId !== lineage.conversationId ||
            lineage.predecessorSessionId !== undefined
          )
            throw new ConversationSessionLineageStructureError(
              'invalid-root',
              lineage,
            );
          continue;
        }
        if (!lineage.predecessorSessionId)
          throw new ConversationSessionLineageStructureError(
            'missing-predecessor',
            lineage,
          );
        const siblings =
          childrenByPredecessor.get(lineage.predecessorSessionId) ?? [];
        siblings.push(lineage);
        childrenByPredecessor.set(lineage.predecessorSessionId, siblings);
      }
      for (const children of childrenByPredecessor.values())
        if (children.length > 1)
          throw new ConversationSessionLineageStructureError(
            'branch',
            children[1]!,
            children[0],
          );
      for (const lineage of lineages) {
        if (lineage.ordinal === 0) continue;
        const predecessor = bySession.get(lineage.predecessorSessionId!);
        if (!predecessor)
          throw new ConversationSessionLineageStructureError(
            'missing-predecessor',
            lineage,
          );
        const visited = new Set([lineage.sessionId]);
        let cursor: ConversationSessionLineage | undefined = predecessor;
        while (cursor) {
          if (visited.has(cursor.sessionId))
            throw new ConversationSessionLineageStructureError(
              'cycle',
              lineage,
              cursor,
            );
          visited.add(cursor.sessionId);
          cursor = cursor.predecessorSessionId
            ? bySession.get(cursor.predecessorSessionId)
            : undefined;
        }
        if (predecessor.conversationId !== lineage.conversationId)
          throw new ConversationSessionLineageStructureError(
            'conversation-mismatch',
            lineage,
            predecessor,
          );
        if (lineage.ordinal !== predecessor.ordinal + 1)
          throw new ConversationSessionLineageStructureError(
            'ordinal-mismatch',
            lineage,
            predecessor,
          );
      }
    };
    const selectBySession = this.cachedStatement(
      `SELECT conversation_id, session_id, ordinal, predecessor_session_id, created_at
       FROM orchestration_conversation_sessions WHERE session_id = ?`,
    );
    const selectSuccessor = this.cachedStatement(
      `SELECT conversation_id, session_id, ordinal, predecessor_session_id, created_at
       FROM orchestration_conversation_sessions
       WHERE conversation_id = ? AND predecessor_session_id = ?`,
    );
    const selectByOrdinal = this.cachedStatement(
      `SELECT conversation_id, session_id, ordinal, predecessor_session_id, created_at
       FROM orchestration_conversation_sessions
       WHERE conversation_id = ? AND ordinal = ?`,
    );
    const insertInitial = this.db.prepare(
      `INSERT OR IGNORE INTO orchestration_conversation_sessions
        (conversation_id, session_id, ordinal, predecessor_session_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const recordInitial = (lineage: ConversationSessionLineage) => {
      const result = insertInitial.run(
        lineage.conversationId,
        lineage.sessionId,
        lineage.ordinal,
        lineage.predecessorSessionId ?? null,
        lineage.createdAt,
      ) as { changes?: number };
      if (result.changes === 1) {
        return { lineage, outcome: 'created' as const };
      }

      const sessionRow = selectBySession.get(lineage.sessionId);
      if (sessionRow) {
        const existing = read(sessionRow);
        if (isSameConversationSessionLineage(existing, lineage)) {
          return { lineage: existing, outcome: 'existing' as const };
        }
        throw new ConversationSessionLineageConflictError(
          existing.conversationId === lineage.conversationId
            ? 'immutable-facts-mismatch'
            : 'session-already-linked',
          lineage,
          existing,
        );
      }

      const ordinalRow = selectByOrdinal.get(
        lineage.conversationId,
        lineage.ordinal,
      );
      if (ordinalRow) {
        throw new ConversationSessionLineageConflictError(
          'ordinal-already-linked',
          lineage,
          read(ordinalRow),
        );
      }
      throw new Error('Conversation session lineage conflict was not readable');
    };
    return createConversationSessionLineageModule({
      persistence: {
        recordInitial,
        backfillLegacy: () => {
          this.db.exec('SAVEPOINT backfill_conversation_lineage');
          try {
            // Structural truth comes first. A pre-fix child timestamp skew is
            // reconcilable only after its exact parent chain is proven; no
            // timestamp normalization may make a forged graph look valid.
            validateLineageStructure(readAllLineage());
            const mismatches = this.db
              .prepare(
                `SELECT p.thread_id, p.created_at AS provider_created_at,
                        l.conversation_id, l.session_id, l.ordinal,
                        l.predecessor_session_id, l.created_at
                 FROM provider_session_state p
                 INNER JOIN orchestration_conversation_sessions l
                   ON l.session_id = p.thread_id
                 WHERE l.created_at <> p.created_at
                 ORDER BY l.conversation_id ASC, l.ordinal ASC, l.session_id ASC`,
              )
              .all() as Array<{
              thread_id: string;
              provider_created_at: string;
              conversation_id: string;
              session_id: string;
              ordinal: number;
              predecessor_session_id: string | null;
              created_at: string;
            }>;
            let reconciled = 0;
            const normalizeProviderCreatedAt = this.db.prepare(
              `UPDATE provider_session_state SET created_at = ?
               WHERE thread_id = ? AND created_at = ?`,
            );
            for (const mismatch of mismatches) {
              const lineage = read(mismatch);
              if (lineage.ordinal === 0) {
                throw new ConversationSessionLineageConflictError(
                  'immutable-facts-mismatch',
                  {
                    ...lineage,
                    createdAt: mismatch.provider_created_at,
                  },
                  lineage,
                );
              }
              const result = normalizeProviderCreatedAt.run(
                lineage.createdAt,
                lineage.sessionId,
                mismatch.provider_created_at,
              ) as { changes?: number };
              reconciled += result.changes ?? 0;
            }

            // Backfill only provider sessions with no immutable lineage. A
            // linked child intentionally differs from the legacy root shape;
            // those rows were validated and reconciled above, never re-rooted.
            const sessions = this.db
              .prepare(
                `SELECT p.thread_id, p.created_at
                 FROM provider_session_state p
                 LEFT JOIN orchestration_conversation_sessions l
                   ON l.session_id = p.thread_id
                 WHERE l.session_id IS NULL
                 ORDER BY p.created_at ASC, p.thread_id ASC`,
              )
              .all() as Array<{ thread_id: string; created_at: string }>;
            const bindingEvents = this.db.prepare(
              `SELECT payload FROM orchestration_events
               WHERE thread_id = ?
                 AND method IN ('session.started', 'session.configured')
                 AND json_valid(payload)
                 AND typeof(json_extract(payload, '$.metadata.conversationId')) = 'text'
               ORDER BY sequence DESC
               LIMIT 1`,
            );
            let created = 0;
            for (const session of sessions) {
              const bindingEvent = bindingEvents.get(session.thread_id) as
                | { payload: string }
                | undefined;
              const candidateConversationId = bindingEvent
                ? parseHistoryEvent(bindingEvent.payload)?.metadata
                    ?.conversationId
                : undefined;
              const boundConversationId =
                typeof candidateConversationId === 'string'
                  ? candidateConversationId
                  : undefined;
              if (
                boundConversationId &&
                boundConversationId !== session.thread_id
              )
                throw new ConversationSessionLineageStructureError(
                  'provider-session-unmapped',
                  {
                    conversationId: boundConversationId,
                    sessionId: session.thread_id,
                    ordinal: 0,
                    createdAt: session.created_at,
                  },
                );
              if (
                recordInitial({
                  conversationId: session.thread_id,
                  sessionId: session.thread_id,
                  ordinal: 0,
                  createdAt: session.created_at,
                }).outcome === 'created'
              )
                created += 1;
            }
            validateLineageStructure(readAllLineage());
            this.db.exec('RELEASE SAVEPOINT backfill_conversation_lineage');
            return { backfilled: created, reconciled };
          } catch (error) {
            this.db.exec(
              'ROLLBACK TO SAVEPOINT backfill_conversation_lineage; RELEASE SAVEPOINT backfill_conversation_lineage',
            );
            throw error;
          }
        },
        list: (conversationId) =>
          this.cachedStatement(
            `SELECT conversation_id, session_id, ordinal, predecessor_session_id, created_at
                 FROM orchestration_conversation_sessions
                 WHERE conversation_id = ? ORDER BY ordinal ASC`,
          )
            .all(conversationId)
            .map(read),
        findBySession: (sessionId) => {
          const row = selectBySession.get(sessionId);
          return row ? read(row) : undefined;
        },
        reserveNext: (input) => {
          this.db.exec('BEGIN IMMEDIATE');
          try {
            const predecessor = selectBySession.get(input.predecessorSessionId);
            if (!predecessor) {
              throw new Error(
                `Conversation continuation predecessor is not linked: ${input.predecessorSessionId}`,
              );
            }
            const predecessorLineage = read(predecessor);
            if (predecessorLineage.conversationId !== input.conversationId) {
              throw new ConversationSessionLineageConflictError(
                'session-already-linked',
                {
                  conversationId: input.conversationId,
                  sessionId: input.proposedSessionId,
                  ordinal: predecessorLineage.ordinal + 1,
                  predecessorSessionId: input.predecessorSessionId,
                  createdAt: input.createdAt,
                },
                predecessorLineage,
              );
            }
            const successor = selectSuccessor.get(
              input.conversationId,
              input.predecessorSessionId,
            );
            if (successor) {
              this.db.exec('COMMIT');
              return { lineage: read(successor), outcome: 'existing' as const };
            }
            const lineage: ConversationSessionLineage = {
              conversationId: input.conversationId,
              sessionId: input.proposedSessionId,
              ordinal: predecessorLineage.ordinal + 1,
              predecessorSessionId: input.predecessorSessionId,
              createdAt: input.createdAt,
            };
            const inserted = insertInitial.run(
              lineage.conversationId,
              lineage.sessionId,
              lineage.ordinal,
              lineage.predecessorSessionId,
              lineage.createdAt,
            ) as { changes?: number };
            if (inserted.changes !== 1) {
              const existing = selectSuccessor.get(
                input.conversationId,
                input.predecessorSessionId,
              );
              if (!existing)
                throw new Error('Conversation continuation was not durable');
              this.db.exec('COMMIT');
              return { lineage: read(existing), outcome: 'existing' as const };
            }
            if (input.coordinatorToolsRestart) {
              this.db.exec(
                'CREATE TABLE IF NOT EXISTS orchestration_coordinator_tools_restarts (session_id TEXT PRIMARY KEY)',
              );
              this.db
                .prepare(
                  'INSERT INTO orchestration_coordinator_tools_restarts (session_id) VALUES (?)',
                )
                .run(lineage.sessionId);
            }
            this.db.exec('COMMIT');
            return { lineage, outcome: 'created' as const };
          } catch (error) {
            try {
              this.db.exec('ROLLBACK');
            } catch {
              // Preserve the durable failure that caused rollback.
            }
            throw error;
          }
        },
      },
      observeMutation: (outcome) => {
        try {
          conversationSessionLineageMutations.add(1, { outcome });
        } catch {
          // OTel is observation only; a unavailable exporter must not alter durability.
        }
      },
    });
  }

  /**
   * Compose the handoff marker at the SQLite seam.  Its reservation is one
   * transaction with child lineage allocation, so a retry cannot create a
   * sibling execution Session or repoint an idempotency key.
   */
  private composeConversationHandoffs(): ConversationHandoffModule {
    const read = (row: any): ConversationHandoffMarker => ({
      conversationId: row.conversation_id,
      predecessorSessionId: row.predecessor_session_id,
      sessionId: row.session_id,
      idempotencyKey: row.idempotency_key,
      targetAgentId: row.target_agent_id,
      ...(row.target_execution_agent_id
        ? { targetExecutionAgentId: row.target_execution_agent_id }
        : {}),
      targetEnvironmentId: row.target_environment_id,
      ...(row.target_connection_id
        ? { targetConnectionId: row.target_connection_id }
        : {}),
      ...(row.target_model_id ? { targetModelId: row.target_model_id } : {}),
      messageDigest: row.message_digest,
      ...(row.native_return_source_session_id
        ? { nativeReturnSourceSessionId: row.native_return_source_session_id }
        : {}),
      ...(row.native_return_source_event_id
        ? { nativeReturnSourceEventId: row.native_return_source_event_id }
        : {}),
      ...(row.context_seed_json !== null && row.context_seed_json !== undefined
        ? { contextSeed: readConversationContextSeedPin(row.context_seed_json) }
        : {}),
      createdAt: row.created_at,
    });
    const byKey = this.cachedStatement(
      `SELECT conversation_id, predecessor_session_id, session_id, idempotency_key,
              target_agent_id, target_environment_id, target_connection_id, target_execution_agent_id,
              target_model_id, message_digest, native_return_source_session_id, native_return_source_event_id, context_seed_json, created_at
       FROM orchestration_conversation_handoffs
       WHERE conversation_id = ? AND idempotency_key = ?`,
    );
    const byPredecessor = this.cachedStatement(
      `SELECT conversation_id, predecessor_session_id, session_id, idempotency_key,
              target_agent_id, target_environment_id, target_connection_id, target_execution_agent_id,
              target_model_id, message_digest, native_return_source_session_id, native_return_source_event_id, context_seed_json, created_at
       FROM orchestration_conversation_handoffs
       WHERE predecessor_session_id = ?`,
    );
    const byConversation = this.cachedStatement(
      `SELECT conversation_id, predecessor_session_id, session_id, idempotency_key,
              target_agent_id, target_environment_id, target_connection_id, target_execution_agent_id,
              target_model_id, message_digest, native_return_source_session_id, native_return_source_event_id, context_seed_json, created_at
       FROM orchestration_conversation_handoffs
       WHERE conversation_id = ?
       ORDER BY created_at ASC, session_id ASC`,
    );
    const lineage = this.db.prepare(
      `SELECT conversation_id, session_id, ordinal
       FROM orchestration_conversation_sessions WHERE session_id = ?`,
    );
    const successor = this.db.prepare(
      `SELECT session_id FROM orchestration_conversation_sessions
       WHERE conversation_id = ? AND predecessor_session_id = ?`,
    );
    const insertLineage = this.db.prepare(
      `INSERT INTO orchestration_conversation_sessions
        (conversation_id, session_id, ordinal, predecessor_session_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const insertMarker = this.db.prepare(
      `INSERT INTO orchestration_conversation_handoffs
        (conversation_id, predecessor_session_id, session_id, idempotency_key,
         target_agent_id, target_environment_id, target_connection_id, target_execution_agent_id,
         target_model_id, message_digest, native_return_source_session_id, native_return_source_event_id, context_seed_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const sameTarget = (
      left: ConversationHandoffMarker,
      right: ConversationHandoffMarker,
    ) =>
      left.conversationId === right.conversationId &&
      left.predecessorSessionId === right.predecessorSessionId &&
      left.targetAgentId === right.targetAgentId &&
      left.targetExecutionAgentId === right.targetExecutionAgentId &&
      left.targetEnvironmentId === right.targetEnvironmentId &&
      left.targetConnectionId === right.targetConnectionId &&
      left.targetModelId === right.targetModelId &&
      left.messageDigest === right.messageDigest &&
      left.nativeReturnSourceSessionId === right.nativeReturnSourceSessionId &&
      left.nativeReturnSourceEventId === right.nativeReturnSourceEventId &&
      JSON.stringify(left.contextSeed) === JSON.stringify(right.contextSeed);
    return createConversationHandoffModule({
      persistence: {
        listByConversation: (conversationId) =>
          byConversation.all(conversationId).map(read),
        reserve: (input, staged) => {
          const inbox =
            staged &&
            (this.threadInbox ||
              this.db
                .prepare(
                  "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'monument_inbox_entries'",
                )
                .get())
              ? this.threadInboxStore()
              : undefined;
          this.db.exec('BEGIN IMMEDIATE');
          try {
            if (
              this.db
                .prepare(`
              SELECT 1 FROM orchestration_handoff_withdrawals
              WHERE conversation_id = ? AND idempotency_key = ?
            `)
                .get(input.conversationId, input.idempotencyKey)
            ) {
              throw Object.assign(
                new Error('This Agent change was withdrawn.'),
                {
                  code: 'conversation_handoff_withdrawn',
                },
              );
            }
            const existingForKey = byKey.get(
              input.conversationId,
              input.idempotencyKey,
            );
            if (existingForKey) {
              const existing = read(existingForKey);
              if (!sameTarget(existing, input)) {
                throw new ConversationHandoffConflictError(
                  'idempotency_target_mismatch',
                );
              }
              this.db.exec('COMMIT');
              return { marker: existing, outcome: 'existing' as const };
            }
            if (inbox?.hasWaitingFollowUp(input.conversationId, true)) {
              throw Object.assign(
                new Error('Wait for queued messages before switching Agents.'),
                { code: CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE },
              );
            }
            // The cutoffs precede projection. Under the write transaction,
            // reject any intervening append rather than acknowledge text
            // against a different event snapshot.
            for (const cutoff of input.contextSeed?.sourceCutoffs ?? []) {
              if (
                this.readSessionInventoryHighWater(cutoff.sessionId) !==
                cutoff.throughSequence
              )
                throw new Error(
                  'Conversation context changed before its handoff reservation.',
                );
            }
            const predecessor = lineage.get(input.predecessorSessionId) as
              | { conversation_id: string; ordinal: number }
              | undefined;
            if (
              !predecessor ||
              predecessor.conversation_id !== input.conversationId
            ) {
              throw new ConversationHandoffConflictError('successor_exists');
            }
            const existingForPredecessor = byPredecessor.get(
              input.predecessorSessionId,
            );
            if (existingForPredecessor) {
              throw new ConversationHandoffConflictError('successor_exists');
            }
            const existingSuccessor = successor.get(
              input.conversationId,
              input.predecessorSessionId,
            ) as { session_id?: string } | undefined;
            if (
              existingSuccessor &&
              existingSuccessor.session_id !== input.sessionId
            ) {
              throw new ConversationHandoffConflictError('successor_exists');
            }
            if (!existingSuccessor) {
              insertLineage.run(
                input.conversationId,
                input.sessionId,
                predecessor.ordinal + 1,
                input.predecessorSessionId,
                input.createdAt,
              );
              this.notifyLineageChanged(input.conversationId, input.sessionId);
            }
            insertMarker.run(
              input.conversationId,
              input.predecessorSessionId,
              input.sessionId,
              input.idempotencyKey,
              input.targetAgentId,
              input.targetEnvironmentId,
              input.targetConnectionId ?? null,
              input.targetExecutionAgentId ?? null,
              input.targetModelId ?? null,
              input.messageDigest,
              input.nativeReturnSourceSessionId ?? null,
              input.nativeReturnSourceEventId ?? null,
              input.contextSeed
                ? JSON.stringify(
                    readConversationContextSeedPin(
                      JSON.stringify(input.contextSeed),
                    ),
                  )
                : null,
              input.createdAt,
            );
            if (input.nativeReturnSourceSessionId) {
              const binding = this.db
                .prepare(
                  'SELECT identity_key FROM orchestration_native_session_bindings WHERE session_id=?',
                )
                .get(input.nativeReturnSourceSessionId) as
                | { identity_key: string }
                | undefined;
              if (
                !binding ||
                !this.nativeSessionOwnedBy(input.nativeReturnSourceSessionId)
              )
                throw new Error(
                  'The earlier Session no longer owns its native conversation.',
                );
              this.db
                .prepare(
                  'UPDATE orchestration_native_session_owners SET pending_session_id=? WHERE identity_key=?',
                )
                .run(input.sessionId, binding.identity_key);
              this.db
                .prepare(
                  'INSERT INTO orchestration_native_session_bindings(session_id, identity_key, retired) VALUES (?, ?, 0)',
                )
                .run(input.sessionId, binding.identity_key);
            }
            this.db.exec('COMMIT');
            return { marker: input, outcome: 'created' as const };
          } catch (error) {
            try {
              this.db.exec('ROLLBACK');
            } catch {
              // Preserve the first durable error.
            }
            throw error;
          }
        },
        findBySession: (sessionId) => {
          const row = this.cachedStatement(
            `SELECT conversation_id, predecessor_session_id, session_id, idempotency_key,
                      target_agent_id, target_environment_id, target_connection_id, target_execution_agent_id,
                      target_model_id, message_digest, native_return_source_session_id, native_return_source_event_id, context_seed_json, created_at
               FROM orchestration_conversation_handoffs WHERE session_id = ?`,
          ).get(sessionId);
          return row ? read(row) : undefined;
        },
        findByPredecessor: (sessionId) => {
          const row = byPredecessor.get(sessionId);
          return row ? read(row) : undefined;
        },
        findByKey: (conversationId, idempotencyKey) => {
          const row = byKey.get(conversationId, idempotencyKey);
          return row ? read(row) : undefined;
        },
      },
    });
  }

  /** One transaction reserves both exact child lineage and its one-shot boundary. */
  private composeConversationContextBoundaries(): ConversationContextBoundaryModule {
    const read = (row: any): ConversationContextBoundaryMarker => ({
      boundaryId: row.boundary_id,
      conversationId: row.conversation_id,
      predecessorSessionId: row.predecessor_session_id,
      successorSessionId: row.successor_session_id,
      idempotencyKey: row.idempotency_key,
      policy: row.policy,
      status: row.status,
      actorId: row.actor_id,
      ...(row.client_origin ? { clientOrigin: row.client_origin } : {}),
      createdAt: row.created_at,
      ...(row.claimed_at ? { claimedAt: row.claimed_at } : {}),
      ...(row.start_command_id ? { startCommandId: row.start_command_id } : {}),
      ...(row.consumed_at ? { consumedAt: row.consumed_at } : {}),
      ...(row.seed_json ? { seed: JSON.parse(row.seed_json) } : {}),
    });
    const columns =
      'boundary_id, conversation_id, predecessor_session_id, successor_session_id, idempotency_key, policy, status, actor_id, client_origin, created_at, claimed_at, start_command_id, consumed_at, seed_json';
    const byKey = this.db.prepare(
      `SELECT ${columns} FROM orchestration_conversation_context_boundaries WHERE conversation_id = ? AND idempotency_key = ?`,
    );
    const bySuccessor = this.db.prepare(
      `SELECT ${columns} FROM orchestration_conversation_context_boundaries WHERE successor_session_id = ?`,
    );
    const byConversation = this.db.prepare(
      `SELECT ${columns} FROM orchestration_conversation_context_boundaries WHERE conversation_id = ? ORDER BY created_at ASC`,
    );
    const predecessor = this.db.prepare(
      'SELECT conversation_id, ordinal FROM orchestration_conversation_sessions WHERE session_id = ?',
    );
    const successor = this.db.prepare(
      'SELECT session_id FROM orchestration_conversation_sessions WHERE conversation_id = ? AND predecessor_session_id = ?',
    );
    const insertLineage = this.db.prepare(
      'INSERT INTO orchestration_conversation_sessions (conversation_id, session_id, ordinal, predecessor_session_id, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    const insert = this.db.prepare(
      `INSERT INTO orchestration_conversation_context_boundaries (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    return createConversationContextBoundaryModule({
      persistence: {
        reserve: (input) => {
          this.db.exec('BEGIN IMMEDIATE');
          try {
            const row = byKey.get(input.conversationId, input.idempotencyKey);
            if (row) {
              const existing = read(row);
              if (
                existing.policy !== input.policy ||
                existing.predecessorSessionId !== input.predecessorSessionId ||
                existing.actorId !== input.actorId ||
                JSON.stringify(existing.seed ?? null) !==
                  JSON.stringify(input.seed ?? null)
              )
                throw new ConversationContextBoundaryConflictError(
                  'idempotency_mismatch',
                );
              this.db.exec('COMMIT');
              return { marker: existing, outcome: 'existing' as const };
            }
            const parent = predecessor.get(input.predecessorSessionId) as
              | { conversation_id: string; ordinal: number }
              | undefined;
            const existingSuccessor = successor.get(
              input.conversationId,
              input.predecessorSessionId,
            ) as { session_id?: string } | undefined;
            if (
              !parent ||
              parent.conversation_id !== input.conversationId ||
              (existingSuccessor &&
                existingSuccessor.session_id !== input.successorSessionId)
            )
              throw new ConversationContextBoundaryConflictError(
                'successor_exists',
              );
            if (!existingSuccessor) {
              insertLineage.run(
                input.conversationId,
                input.successorSessionId,
                parent.ordinal + 1,
                input.predecessorSessionId,
                input.createdAt,
              );
              this.notifyLineageChanged(
                input.conversationId,
                input.successorSessionId,
              );
            }
            insert.run(
              input.boundaryId,
              input.conversationId,
              input.predecessorSessionId,
              input.successorSessionId,
              input.idempotencyKey,
              input.policy,
              input.status,
              input.actorId,
              input.clientOrigin ?? null,
              input.createdAt,
              null,
              null,
              null,
              input.seed ? JSON.stringify(input.seed) : null,
            );
            this.db.exec('COMMIT');
            return { marker: input, outcome: 'created' as const };
          } catch (error) {
            try {
              this.db.exec('ROLLBACK');
            } catch {}
            throw error;
          }
        },
        bySuccessor: (sessionId) => {
          const row = bySuccessor.get(sessionId);
          return row ? read(row) : undefined;
        },
        byKey: (conversationId, key) => {
          const row = byKey.get(conversationId, key);
          return row ? read(row) : undefined;
        },
        listForConversation: (conversationId) =>
          byConversation.all(conversationId).map(read),
        update: (id, from, status, at, startCommandId) => {
          const allowed = from.map(() => '?').join(',');
          const result = this.db
            .prepare(
              `UPDATE orchestration_conversation_context_boundaries SET status = ?, claimed_at = CASE WHEN ? = 'claimed' THEN ? ELSE claimed_at END, start_command_id = CASE WHEN ? = 'claimed' THEN ? ELSE start_command_id END, consumed_at = CASE WHEN ? = 'consumed' AND start_command_id = ? THEN ? ELSE consumed_at END WHERE boundary_id = ? AND status IN (${allowed}) AND (? != 'consumed' OR start_command_id = ?)`,
            )
            .run(
              status,
              status,
              at,
              status,
              startCommandId ?? null,
              status,
              startCommandId ?? null,
              at,
              id,
              ...from,
              status,
              startCommandId ?? null,
            ) as {
            changes?: number;
          };
          if (result.changes !== 1) return undefined;
          const row = this.db
            .prepare(
              `SELECT ${columns} FROM orchestration_conversation_context_boundaries WHERE boundary_id = ?`,
            )
            .get(id);
          return row ? read(row) : undefined;
        },
        cancelReserved: (id, _at) => {
          // This is one transaction because leaving the successor lineage row
          // behind would make the cancelled, never-materialized child the
          // canonical current session forever.  Do not compensate a claim or
          // a materialized Session: either may already have crossed a
          // provider boundary and must remain fenced for recovery.
          this.db.exec('BEGIN IMMEDIATE');
          try {
            const row = this.db
              .prepare(
                `SELECT ${columns}
                   FROM orchestration_conversation_context_boundaries
                  WHERE boundary_id = ? AND status = 'reserved'`,
              )
              .get(id);
            if (!row) {
              this.db.exec('ROLLBACK');
              return undefined;
            }
            const marker = read(row);
            const materialized = this.db
              .prepare(
                `SELECT 1 FROM provider_session_state
                  WHERE thread_id = ? LIMIT 1`,
              )
              .get(marker.successorSessionId);
            const handoff = this.db
              .prepare(
                `SELECT 1 FROM orchestration_conversation_handoffs
                  WHERE session_id = ? LIMIT 1`,
              )
              .get(marker.successorSessionId);
            if (materialized || handoff) {
              this.db.exec('ROLLBACK');
              return undefined;
            }
            const cancelled = this.db
              .prepare(
                `UPDATE orchestration_conversation_context_boundaries
                    SET status = 'cancelled'
                  WHERE boundary_id = ? AND status = 'reserved'`,
              )
              .run(id) as { changes?: number };
            const retired = this.db
              .prepare(
                `DELETE FROM orchestration_conversation_sessions
                  WHERE conversation_id = ? AND session_id = ?
                    AND predecessor_session_id = ?`,
              )
              .run(
                marker.conversationId,
                marker.successorSessionId,
                marker.predecessorSessionId,
              ) as { changes?: number };
            this.notifyLineageChanged(
              marker.conversationId,
              marker.successorSessionId,
            );
            if (cancelled.changes !== 1 || retired.changes !== 1) {
              this.db.exec('ROLLBACK');
              return undefined;
            }
            this.db.exec('COMMIT');
            return { ...marker, status: 'cancelled' as const };
          } catch (error) {
            try {
              this.db.exec('ROLLBACK');
            } catch {}
            throw error;
          }
        },
        reconcile: () => {
          // A reboot never guesses from a later turn.  The exact persisted
          // start command (or its immutable session.started fact) is the only
          // success proof; no durable start fact releases the retryable claim;
          // partial/corrupt evidence is fenced rather than replayed.
          this.db
            .prepare(
              `UPDATE orchestration_conversation_context_boundaries
                 SET status = CASE
                   WHEN start_command_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM orchestration_command_receipts r
                      WHERE r.command_id = start_command_id
                        AND r.thread_id = successor_session_id
                        AND r.command_type = 'startSession'
                        AND r.status = 'accepted'
                   ) THEN 'consumed'
                   WHEN start_command_id IS NOT NULL
                    AND NOT EXISTS (
                     SELECT 1 FROM orchestration_command_receipts r
                      WHERE r.command_id = start_command_id
                   )
                    AND NOT EXISTS (
                     SELECT 1 FROM orchestration_events e
                      WHERE e.thread_id = successor_session_id
                        AND e.method = 'session.started'
                   ) THEN 'failed'
                   ELSE 'indeterminate'
                 END,
                 consumed_at = CASE WHEN start_command_id IS NOT NULL AND EXISTS (
                   SELECT 1 FROM orchestration_command_receipts r
                    WHERE r.command_id = start_command_id
                      AND r.thread_id = successor_session_id
                      AND r.command_type = 'startSession'
                      AND r.status = 'accepted'
                 ) THEN COALESCE(consumed_at, claimed_at) ELSE consumed_at END
               WHERE status = 'claimed'`,
            )
            .run();
        },
      },
    });
  }

  htmlReplyPages() {
    if (!this.htmlReplyPageStore)
      this.htmlReplyPageStore = createHtmlReplyPages(
        this.db,
        (sessionId) => this.readSessionByThread(sessionId) !== undefined,
      );
    return this.htmlReplyPageStore;
  }

  /** Deliberate composition seam; SQLite coordination remains private. */
  createSkillExperienceSnapshots(): SkillExperienceSnapshots {
    if (!this.skillExperienceSnapshots)
      this.skillExperienceSnapshots = createSkillExperienceSnapshots(this.db);
    return this.skillExperienceSnapshots;
  }

  /** #3413 B: the work-claim store over this database (`work-claims.ts`). */
  createWorkClaimStore(options: {
    maxActivePerClaimant: number;
    now?: () => number;
  }): WorkClaimStore {
    return createSqliteWorkClaimStore(this.db, options);
  }

  createAdoptionLedger(): AdoptionLedger {
    return createAdoptionLedger({
      coordinator: createSqliteAdoptionCoordinator({
        db: this.db,
        upsertSession: (child) => this.upsertSession(child),
        appendCommandReceipt: (receipt) => this.appendCommandReceipt(receipt),
      }),
    });
  }

  createRegistryTrustPolicyDecisions(): RegistryTrustPolicyDecisions {
    if (this.messageSearchBackfillClosed)
      throw new Error('Registry policy decision owner is closing');
    this.registryTrustPolicyDecisions ??= composeRegistryTrustPolicyDecisions(
      this.db,
    );
    return this.registryTrustPolicyDecisions;
  }

  /** Same already-open home store; package callers never open another SQLite path. */
  createPackageMcpAdmissionJournal(): PackageMcpAdmissionJournal {
    if (this.messageSearchBackfillClosed)
      throw new Error('Package MCP journal owner is closing');
    this.packageMcpAdmissionJournal ??= composePackageMcpAdmissionJournal(
      this.db,
      this.recoveryLedgerOwner,
      this.faults.packageMcpCommit,
      (receipt) =>
        registryReceiptMatchesAppliedPolicy(
          receipt,
          this.createRegistryTrustPolicyDecisions().read(),
        ),
      (owner, host) =>
        observePluginRetirementOwner(owner, host, {
          probe: (pid) => this.recoveryProcessIdentity.probe(pid),
        }),
      currentPluginChangeHost,
    );
    return this.packageMcpAdmissionJournal;
  }

  /** Builds the one private direct-invocation authority for this EventStore. */
  private composeNativeInvocationRuns(): ReturnType<
    typeof createNativeInvocationRuns
  > {
    const coordinator = {
      begin: (input: {
        runId: string;
        kind: string;
        sourceId?: string;
        state: 'starting';
        ownerId: string;
        ownerPid: number;
        ownerBirth?: string;
        ownerIdentityKind: string;
        startedAt: string;
        updatedAt: string;
      }) => {
        try {
          this.db
            .prepare(
              `INSERT INTO native_invocation_runs
                (run_id, kind, source_id, state, owner_id, owner_pid, owner_birth, owner_identity_kind, started_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              input.runId,
              input.kind,
              input.sourceId ?? null,
              input.state,
              input.ownerId,
              input.ownerPid,
              input.ownerBirth ?? null,
              input.ownerIdentityKind,
              input.startedAt,
              input.updatedAt,
            );
          return { kind: 'applied' as const };
        } catch {
          return { kind: 'unavailable' as const };
        }
      },
      transition: (input: {
        runId: string;
        ownerId: string;
        from: string[];
        to: 'running' | 'completed' | 'failed' | 'indeterminate';
        now: string;
        failureMessage?: string;
      }) => this.transitionNativeInvocationRun(input),
      read: (runId: string) => this.readNativeInvocationRun(runId),
      list: () => this.listNativeInvocationRuns(),
      active: () => {
        this.faults.nativeInvocationStartup?.();
        return this.readActiveNativeInvocationRuns();
      },
    };
    return createNativeInvocationRuns({
      coordinator,
      owner: this.recoveryLedgerOwner,
      processIdentity: this.recoveryProcessIdentity,
    });
  }

  /**
   * Voice starts are observed provider facts, not local pre-effect claims.
   * The table's `(voice_session_id, provider_turn_id)` uniqueness is the
   * authoritative duplicate/late-event fence.
   */
  private composeVoiceTurnRuns(): VoiceTurnRuns {
    const project = (row: Record<string, unknown>): RunSummary => {
      const state = row.state as string;
      const terminal =
        state === 'completed' ||
        state === 'failed' ||
        state === 'indeterminate';
      return {
        runId: row.run_id as string,
        providerId: row.provider_id as string,
        source: 'voice',
        ...(row.source_id ? { sourceId: row.source_id as string } : {}),
        status:
          state === 'running'
            ? 'running'
            : state === 'completed'
              ? 'completed'
              : 'failed',
        startedAt: row.started_at as string,
        updatedAt: row.updated_at as string,
        ...(terminal ? { completedAt: row.completed_at as string } : {}),
        ...(state === 'failed' || state === 'indeterminate'
          ? {
              failureKind:
                state === 'indeterminate'
                  ? ('unknown' as const)
                  : ('tool_error' as const),
              ...(row.failure_message
                ? { failureMessage: row.failure_message as string }
                : {}),
            }
          : {}),
        retryEligible: false,
        attempt: 1,
        metadata: {
          voiceTurnState: state,
          // Provider identities stay private; the canonical run is the only
          // public observation handle.
        },
      };
    };
    return createVoiceTurnRuns({
      owner: this.recoveryLedgerOwner,
      processIdentity: this.recoveryProcessIdentity,
      coordinator: {
        observe: (record) => {
          try {
            const changed = this.db
              .prepare(
                `INSERT OR IGNORE INTO voice_turn_runs
                  (run_id, voice_session_id, provider_session_id, provider_turn_id, provider_prompt_id, provider_id, source_id,
                   state, owner_id, owner_pid, owner_birth, owner_identity_kind, started_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                record.runId,
                record.voiceSessionId,
                record.providerSessionId,
                record.providerTurnId,
                record.providerPromptId,
                record.providerId,
                record.sourceId ?? null,
                record.ownerId,
                record.ownerPid,
                record.ownerBirth ?? null,
                record.ownerIdentityKind,
                record.startedAt,
                record.updatedAt,
              ) as { changes?: number };
            if (changed.changes === 1) this.faults.voiceTurnTransition?.();
            return changed.changes === 1 ? 'started' : 'duplicate';
          } catch {
            try {
              const row = this.db
                .prepare(
                  `SELECT run_id, owner_id FROM voice_turn_runs
                   WHERE voice_session_id = ? AND provider_session_id = ? AND provider_prompt_id = ? AND provider_turn_id = ?`,
                )
                .get(
                  record.voiceSessionId,
                  record.providerSessionId,
                  record.providerPromptId,
                  record.providerTurnId,
                ) as { run_id: string; owner_id: string } | undefined;
              return row?.run_id === record.runId &&
                row.owner_id === record.ownerId
                ? 'started'
                : 'unavailable';
            } catch {
              return 'unavailable';
            }
          }
        },
        transition: (input) => {
          const exact = (
            row:
              | {
                  state: string;
                  updated_at: string;
                  completed_at: string | null;
                  failure_message: string | null;
                }
              | undefined,
          ) =>
            row?.state === input.to &&
            row.updated_at === input.now &&
            row.completed_at === input.now &&
            (input.failureMessage === undefined ||
              row.failure_message === input.failureMessage);
          const readback = () =>
            this.db
              .prepare(
                `SELECT state, updated_at, completed_at, failure_message FROM voice_turn_runs
                 WHERE run_id = ? AND voice_session_id = ? AND provider_session_id = ? AND provider_prompt_id = ? AND provider_turn_id = ?
                   ${input.ownerId ? 'AND owner_id = ?' : ''}`,
              )
              .get(
                input.runId,
                input.voiceSessionId,
                input.providerSessionId,
                input.providerPromptId,
                input.providerTurnId,
                ...(input.ownerId ? [input.ownerId] : []),
              ) as
              | {
                  state: string;
                  updated_at: string;
                  completed_at: string | null;
                  failure_message: string | null;
                }
              | undefined;
          const applied = () => {
            this.pruneVoiceTurnTerminals();
            return { kind: 'applied' as const };
          };
          try {
            const placeholders = input.from.map(() => '?').join(', ');
            const query = this.db.prepare(
              `UPDATE voice_turn_runs
                 SET state = ?, updated_at = ?, completed_at = ?,
                     terminal_sequence =
                       (SELECT COALESCE(MAX(terminal_sequence), 0) + 1 FROM voice_turn_runs),
                     failure_message = CASE WHEN ? IS NULL THEN failure_message ELSE ? END
               WHERE run_id = ? AND voice_session_id = ? AND provider_session_id = ? AND provider_prompt_id = ? AND provider_turn_id = ?
                 ${input.ownerId ? 'AND owner_id = ?' : ''}
                 AND state IN (${placeholders})`,
            );
            query.run(
              input.to,
              input.now,
              input.now,
              input.failureMessage ?? null,
              input.failureMessage ?? null,
              input.runId,
              input.voiceSessionId,
              input.providerSessionId,
              input.providerPromptId,
              input.providerTurnId,
              ...(input.ownerId ? [input.ownerId] : []),
              ...input.from,
            );
            this.faults.voiceTurnTransition?.();
            // Do not trust the driver's write acknowledgement as proof. The
            // exact durable row is the terminal fact, including after a
            // write-success/readback-boundary fault.
            return exact(readback()) ? applied() : { kind: 'stale' as const };
          } catch {
            try {
              return exact(readback()) ? applied() : { kind: 'stale' as const };
            } catch {
              return { kind: 'unavailable' as const };
            }
          }
        },
        active: () =>
          (
            this.db
              .prepare(
                `SELECT run_id, voice_session_id, provider_session_id, provider_turn_id, provider_prompt_id, provider_id, source_id,
                      owner_id, owner_pid, owner_birth, owner_identity_kind, state, started_at, updated_at
                 FROM voice_turn_runs WHERE state = 'running'`,
              )
              .all() as Array<Record<string, unknown>>
          ).map((row) => ({
            runId: row.run_id as string,
            voiceSessionId: row.voice_session_id as string,
            providerSessionId: row.provider_session_id as string,
            providerTurnId: row.provider_turn_id as string,
            providerPromptId: row.provider_prompt_id as string,
            providerId: row.provider_id as string,
            ...(row.source_id ? { sourceId: row.source_id as string } : {}),
            ownerId: row.owner_id as string,
            ownerPid: row.owner_pid as number,
            ...(row.owner_birth
              ? { ownerBirth: row.owner_birth as string }
              : {}),
            ownerIdentityKind: row.owner_identity_kind as string,
            state: 'running' as const,
            startedAt: row.started_at as string,
            updatedAt: row.updated_at as string,
          })),
        list: () => {
          const active = this.db
            .prepare(
              `SELECT run_id, provider_id, source_id, state, started_at, updated_at, completed_at, failure_message
                 FROM voice_turn_runs WHERE state = 'running'
                 ORDER BY started_at ASC, run_id ASC`,
            )
            .all() as Array<Record<string, unknown>>;
          const terminal = this.db
            .prepare(
              `SELECT run_id, provider_id, source_id, state, started_at, updated_at, completed_at, failure_message
                 FROM voice_turn_runs WHERE state != 'running'
                 ORDER BY terminal_sequence DESC, run_id DESC LIMIT ?`,
            )
            .all(VOICE_TURN_TERMINAL_RETENTION) as Array<
            Record<string, unknown>
          >;
          return [...active, ...terminal]
            .map(project)
            .sort(
              (left, right) =>
                left.startedAt.localeCompare(right.startedAt) ||
                left.runId.localeCompare(right.runId),
            );
        },
        read: (runId) => {
          const row = this.db
            .prepare(
              `SELECT run_id, provider_id, source_id, state, started_at, updated_at, completed_at, failure_message
                 FROM voice_turn_runs WHERE run_id = ?`,
            )
            .get(runId) as Record<string, unknown> | undefined;
          return row ? project(row) : null;
        },
      },
    });
  }

  /** Bounded voice terminal history; observed active effects are never pruned. */
  private pruneVoiceTurnTerminals(): void {
    try {
      this.db
        .prepare(
          `DELETE FROM voice_turn_runs
            WHERE run_id IN (
              SELECT run_id FROM voice_turn_runs
               WHERE state IN ('completed', 'failed', 'indeterminate')
               ORDER BY terminal_sequence DESC, run_id DESC
               LIMIT -1 OFFSET ?
            )`,
        )
        .run(VOICE_TURN_TERMINAL_RETENTION);
    } catch {
      // Retention is best-effort after the exact terminal receipt is proven.
    }
  }

  /** Route composition receives only a pre-effect claim starter. */
  nativeInvocationStarter(): NativeInvocationStarter {
    return this.nativeInvocationStarterAdapter;
  }

  /** RunService composition receives only the canonical run projection. */
  nativeInvocationRunReader(): NativeInvocationRunReader {
    return this.nativeInvocationRunReaderAdapter;
  }

  /** RunService receives voice projection independently from direct invoke. */
  voiceTurnRunReader(): VoiceTurnRunsReader {
    return this.voiceTurnRuns;
  }

  /** Private runtime composition for provider-correlated voice turns. */
  voiceTurnRunAuthority(): VoiceTurnRuns {
    return this.voiceTurnRuns;
  }

  /** An earlier start is fenced, even after its process is gone. No claim is released here. */
  hasUnconfirmedSessionStart(threadId: string): boolean {
    return !!this.cachedStatement(
      "SELECT 1 FROM orchestration_turn_boundaries WHERE thread_id = ? AND state = 'indeterminate' AND boundary_id GLOB 'session-start-boundary:*' LIMIT 1",
    ).get(threadId);
  }

  /** Private runtime composition for session turn provider boundaries. */
  sessionTurnBoundaryAuthority(): SessionTurnBoundaryAuthority {
    return this.sessionTurnBoundaries;
  }

  recordCascadeStopIntent(
    parentId: string,
    childId: string,
    terminalId: string,
  ): boolean {
    return recordCascadeStopIntent(this.db, parentId, childId, terminalId);
  }

  requestCascadeDelivery(parentId: string, terminalId: string): void {
    const trigger = this.eventById(parentId, terminalId);
    if (!trigger) throw new Error('Cascade parent terminal is unavailable.');
    writeTransaction(this.db, 'cascade_delivery', () => {
      deriveCascadeStopIntents(
        this.db,
        trigger.payload,
        trigger.globalSequence,
        (childId) => this.isCascadeSessionSettled(childId, true),
      );
    });
  }

  /** Edge confirmation and pending obligations share one SQLite snapshot. */
  private readOwnershipSnapshot<T>(read: () => T): T {
    return writeTransaction(this.db, 'ownership_read', read, 'deferred');
  }

  ownedDescendantsBottomUp(parentId: string) {
    return this.readOwnershipSnapshot(() =>
      ownedDescendantsBottomUp(this.db, parentId),
    );
  }

  ownedStopTargets(parentId: string) {
    return this.readOwnershipSnapshot(() =>
      ownedDescendantsBottomUp(this.db, parentId).filter(
        (id) => !this.isCascadeSessionSettled(id, true),
      ),
    );
  }

  private sessionBinding?: (threadId: string) => boolean;

  bindSessionActivity(binding: (threadId: string) => boolean): void {
    if (this.sessionBinding)
      throw new Error('Session activity is already bound.');
    this.sessionBinding = binding;
  }

  private hasSessionBinding(threadId: string): boolean {
    return this.sessionBinding?.(threadId) === true;
  }

  private isCascadeSessionSettled(
    childId: string,
    requireBinding = false,
  ): boolean {
    if (requireBinding && !this.sessionBinding) return false;
    return isCascadeStopSettled(
      readCascadeSessionFacts(this.db, [childId]).get(childId)!,
      this.hasSessionBinding(childId),
    );
  }

  ownedSessionActivities(
    parentIds: readonly string[],
    purpose: 'activity' | 'retention' = 'activity',
  ): Map<string, OwnedSessionActivity> {
    return this.readOwnershipSnapshot(() =>
      this.resolveOwnedActivities(this.readOwnedActivities(parentIds, purpose)),
    );
  }

  resolveOwnedActivities(owned: ListingFacts['owned']) {
    if (!owned.bindingDependent.size) return owned.result;
    const result = new Map(owned.result);
    for (const [root, children] of owned.bindingDependent) {
      const activity = result.get(root)!;
      const local = children.filter((id) => this.hasSessionBinding(id));
      result.set(root, {
        ...activity,
        runningChildCount: activity.runningChildCount + local.length,
      });
    }
    return result;
  }

  reserveOwnershipStart(childId: string, metadata?: Record<string, unknown>) {
    reserveOwnershipStart(this.db, childId, metadata);
  }

  hasPendingCascadeDescendant(childId: string, terminalId: string): boolean {
    return this.readOwnershipSnapshot(() => {
      const pending = new Set(
        this.pendingCascadeStops()
          .filter(
            (intent) =>
              intent.terminalId === terminalId &&
              (intent.custody !== 'unknown' || intent.reason === 'unobserved'),
          )
          .map((intent) => intent.childId),
      );
      return ownedDescendantsBottomUp(this.db, childId).some((id) =>
        pending.has(id),
      );
    });
  }

  cascadeStopOwner(childId: string, observedBinding = false): CascadeStopOwner {
    const locallyHeld = observedBinding || this.hasSessionBinding(childId);
    const facts = readCascadeSessionFacts(this.db, [childId]).get(childId)!;
    const snapshot = JSON.stringify(facts);
    const initial = {
      ...this.classifyCascadeStop(facts, locallyHeld),
      snapshot,
    };
    if (initial.reason !== 'unverified-owner' || !facts.owner) return initial;
    const observed = this.recoveryProcessIdentity.probe(facts.owner.pid);
    const current = readCascadeSessionFacts(this.db, [childId]).get(childId)!;
    const currentSnapshot = JSON.stringify(current);
    if (currentSnapshot !== snapshot)
      return {
        custody: 'unknown',
        reason: 'owner-changed',
        snapshot: currentSnapshot,
      };
    return {
      ...this.classifyCascadeStop(current, locallyHeld, observed),
      snapshot: currentSnapshot,
    };
  }

  private classifyCascadeStop(
    facts: CascadeSessionFacts,
    locallyHeld: boolean,
    observed?: ReturnType<TurnIdempotencyProcessIdentity['probe']>,
  ): Omit<CascadeStopOwner, 'snapshot'> {
    if (isCascadeStopSettled(facts, locallyHeld))
      return { custody: 'settled', reason: 'terminal-and-unbound' };
    const row = facts.owner;
    if (!row)
      return {
        custody: locallyHeld ? 'local' : 'unknown',
        reason: locallyHeld ? 'local-adapter' : 'no-session-owner',
      };
    const owner = {
      pid: row.pid,
      ...(row.birth === null ? {} : { birth: row.birth }),
    };
    if (
      row.id === this.recoveryLedgerOwner.id ||
      (row.pid === process.pid &&
        row.identityKind === 'exact' &&
        'birth' in this.recoveryLedgerOwner &&
        row.birth === this.recoveryLedgerOwner.birth)
    )
      return {
        custody: 'local',
        reason: locallyHeld
          ? 'local-boundary-and-adapter'
          : 'local-owner-unbound',
        owner,
      };
    if (row.pid === process.pid)
      return { custody: 'unknown', reason: 'unverified-local-owner', owner };
    if (
      row.identityKind === 'exact' &&
      row.birth &&
      observed?.state === 'exact' &&
      observed.identity.start === row.birth
    )
      return { custody: 'peer', reason: 'live-exact-boundary-owner', owner };
    return {
      custody: 'unknown',
      reason: observed?.state === 'dead' ? 'dead-owner' : 'unverified-owner',
      owner,
    };
  }

  private readCascadeRecheck(childId: string, terminalId: string) {
    return (
      z
        .object({
          generation: z.number().int().nonnegative(),
          requested: z.number(),
        })
        .optional()
        .parse(
          this.db
            .prepare(`SELECT COALESCE(json_extract(evidence_json, '$.recheckGeneration'), 0) AS generation,
        COALESCE(json_extract(evidence_json, '$.needsRecheck'), 0) AS requested
        FROM orchestration_cascade_stop_custody WHERE child_session_id = ? AND terminal_event_id = ?`)
            .get(childId, terminalId),
        ) ?? { generation: 0, requested: 0 }
    );
  }

  cascadeStopRecheckGeneration(childId: string, terminalId: string): number {
    return this.readCascadeRecheck(childId, terminalId).generation;
  }

  recordCascadeStopCustody(
    childId: string,
    terminalId: string,
    custody: 'local' | 'peer' | 'unknown',
    reason: string,
    nextProbeAt = 0,
    expectedSnapshot?: string,
    expectedRecheckGeneration?: number,
  ): boolean {
    return writeTransaction(this.db, 'cascade_custody', () => {
      const recheck = this.readCascadeRecheck(childId, terminalId);
      if (
        expectedRecheckGeneration !== undefined &&
        recheck.generation !== expectedRecheckGeneration
      )
        return false;
      const snapshot = JSON.stringify(
        readCascadeSessionFacts(this.db, [childId]).get(childId)!,
      );
      if (expectedSnapshot !== undefined && snapshot !== expectedSnapshot)
        return false;
      this.db
        .prepare(`INSERT INTO orchestration_cascade_stop_custody VALUES (?, ?, ?, ?)
      ON CONFLICT(child_session_id, terminal_event_id) DO UPDATE SET custody = excluded.custody, evidence_json = excluded.evidence_json
      WHERE custody != excluded.custody OR evidence_json != excluded.evidence_json`)
        .run(
          childId,
          terminalId,
          custody,
          JSON.stringify({
            reason,
            nextProbeAt,
            probedAt: Date.now(),
            snapshot,
            recheckGeneration: recheck.generation,
            needsRecheck:
              expectedRecheckGeneration === undefined ? recheck.requested : 0,
          }),
        );
      return true;
    });
  }

  requestCascadeRecheck(threadId: string): void {
    this.db
      .prepare(`INSERT INTO orchestration_cascade_stop_custody
      SELECT child_session_id, terminal_event_id, 'unknown',
        json_object('reason', 'unobserved', 'nextProbeAt', 0, 'needsRecheck', 1, 'recheckGeneration', 1)
      FROM orchestration_cascade_stop_intents
      WHERE state = 'pending' AND (parent_session_id = ? OR child_session_id = ?)
      ON CONFLICT(child_session_id, terminal_event_id) DO UPDATE SET evidence_json =
        json_set(evidence_json, '$.nextProbeAt', 0, '$.needsRecheck', 1,
          '$.recheckGeneration', COALESCE(json_extract(evidence_json, '$.recheckGeneration'), 0) + 1)`)
      .run(threadId, threadId);
  }

  completeCascadeStop(
    childId: string,
    terminalId: string,
    result?: InterruptTurnResult,
    expectedRecheckGeneration?: number,
  ): boolean {
    return writeTransaction(this.db, 'complete_cascade_observation', () => {
      if (
        expectedRecheckGeneration !== undefined &&
        this.cascadeStopRecheckGeneration(childId, terminalId) !==
          expectedRecheckGeneration
      )
        return false;
      return completeCascadeStop(this.db, childId, terminalId, result);
    });
  }

  readCascadeInterruptResult(childId: string, terminalId: string) {
    return readCascadeInterruptResult(this.db, childId, terminalId);
  }

  /** Only a unique acceptance and its own durable start can identify a lost
   * terminal. Read again inside the marker append to fence a concurrent commit. */
  observationLossTarget(
    event: CanonicalRuntimeEvent,
  ): TurnObservationLoss | undefined {
    const { threadId, turnId, invocationId } = event;
    if (
      !turnId ||
      !canonicalTerminalOutcome(event) ||
      this.hasEventId(event.eventId)
    )
      return undefined;
    const start = this.latestPositiveTurnStarted(threadId, true, false);
    if (
      !start ||
      start.provider !== event.provider ||
      start.turnId !== turnId ||
      start.payload.invocationId !== invocationId
    )
      return undefined;
    const rows = this.cachedStatement(
      `SELECT boundary_id, invocation_id FROM orchestration_turn_boundaries
       WHERE thread_id = ? AND purpose = 'turn' AND state = 'accepted'
         AND provider_turn_id = ? LIMIT 2`,
    ).all(threadId, turnId) as {
      boundary_id: string;
      invocation_id: string | null;
    }[];
    const row = rows[0];
    if (
      !row ||
      rows.length !== 1 ||
      (row.invocation_id ?? undefined) !== invocationId
    )
      return undefined;
    const boundaryId = row.boundary_id;
    if (
      invocationId === undefined &&
      (!isProviderTurnBoundary({ boundaryId }) ||
        !isProviderTriggeredTurn(start.payload))
    )
      return undefined;
    // A different event id can report the same outcome. Compare host
    // sequence, since provider timestamps can travel backwards.
    if (
      this.cachedStatement(
        `SELECT 1 FROM orchestration_events e
       WHERE e.thread_id = ? AND e.turn_id = ? AND e.sequence > ?
         AND json_extract(e.payload,'$.invocationId') IS ? AND ${CANONICAL_TERMINAL_EVENT_SQL}
       LIMIT 1`,
      ).get(threadId, turnId, start.sequence, invocationId ?? null)
    )
      return undefined;
    if (this.hasEventId(`turn-observation-lost:${boundaryId}`))
      return undefined;
    return {
      boundaryId,
      providerTurnId: turnId,
      ...(invocationId ? { invocationId } : {}),
    };
  }

  // Do not manufacture a restart abort or a second send. Leave the accepted
  // boundary intact so that only independent terminal evidence can retire it.
  private hasTurnObservationLoss(record: SessionTurnBoundaryRecord): boolean {
    if (record.state !== 'accepted' || !record.providerTurnId) return false;
    return !!this.cachedStatement(
      `SELECT 1 FROM orchestration_events WHERE id = ? AND thread_id = ?
        AND method = 'session.state-changed' AND turn_id = ?
        AND json_extract(payload, '$.turnObservationLost.boundaryId') = ?
        AND json_extract(payload, '$.turnObservationLost.providerTurnId') = ?
        AND json_extract(payload, '$.turnObservationLost.invocationId') IS ?`,
    ).get(
      `turn-observation-lost:${record.boundaryId}`,
      record.threadId,
      record.providerTurnId,
      record.boundaryId,
      record.providerTurnId,
      record.intent?.invocationId ?? null,
    );
  }

  readInputlessTurnDisposition(threadId: string) {
    return this.sessionTurnBoundaries.readInputlessTurnDisposition(threadId);
  }

  readInvocationTerminal(
    threadId: string,
    invocationId: string,
    providerTurnId?: string,
  ) {
    return this.sessionTurnBoundaries.readInvocationTerminal(
      threadId,
      invocationId,
      providerTurnId,
    );
  }

  /** Recovery removes the live boundary only after publishing the interruption.
   * A normal terminal has its own retirement witness and must use that path. */
  closedPreparedBoundaryId(threadId: string, invocationId: string) {
    const row = this.cachedStatement(
      `SELECT p.boundary_id FROM orchestration_prepared_turns p
       WHERE p.thread_id = ? AND p.invocation_id = ?
         AND p.terminal_retirement IS NULL
         AND NOT EXISTS (SELECT 1 FROM orchestration_turn_boundaries b
                         WHERE b.boundary_id = p.boundary_id)`,
    ).get(threadId, invocationId) as { boundary_id: string } | undefined;
    return row?.boundary_id;
  }

  preparedInvocationForClientTurn(
    threadId: string,
    clientTurnId: string,
  ): string | undefined {
    const row = this.db
      .prepare(
        'SELECT owner_json FROM orchestration_turn_dedup WHERE dedup_key = ?',
      )
      .get(turnDedupKey(threadId, clientTurnId)) as
      | { owner_json: string }
      | undefined;
    if (!row) throw new Error('Turn result custody is unavailable.');
    const owner = JSON.parse(row.owner_json) as {
      preparedInvocationId?: unknown;
      preparedUpdatedAt?: unknown;
    };
    if (
      owner.preparedInvocationId === undefined &&
      owner.preparedUpdatedAt === undefined
    )
      return undefined;
    if (
      typeof owner.preparedInvocationId !== 'string' ||
      typeof owner.preparedUpdatedAt !== 'string'
    )
      throw new Error('Turn result custody is incomplete.');
    const input = this.readPreparedTurnIntent(
      threadId,
      owner.preparedInvocationId,
    );
    if (!input || input.capture.clientTurnId !== clientTurnId)
      throw new Error('Turn result input is unavailable.');
    return owner.preparedInvocationId;
  }

  /** Private persistence read; the service supplies current Session authority before calling. */
  readPreparedTurnIntent(threadId: string, invocationId: string) {
    const row = this.db
      .prepare(`SELECT envelope_json, input_digest, intent_digest
      FROM orchestration_prepared_turns WHERE thread_id = ? AND invocation_id = ?`)
      .get(threadId, invocationId) as
      | {
          envelope_json: string;
          input_digest: string;
          intent_digest: string;
        }
      | undefined;
    if (!row) return null;
    const capture = decodeTurnIntent({
      envelopeJson: row.envelope_json,
      inputDigest: row.input_digest,
      intentDigest: row.intent_digest,
      invocationId,
      threadId,
    });
    const state =
      (
        this.db
          .prepare(`SELECT state FROM orchestration_turn_boundaries
      WHERE thread_id = ? AND invocation_id = ?`)
          .get(threadId, invocationId) as
          | { state: SessionTurnBoundaryRecord['state'] }
          | undefined
      )?.state ?? 'indeterminate';
    return { capture, state };
  }

  /**
   * Route composition does not publish until this startup gate is available.
   * A short bounded backoff handles transient SQLite ownership hand-off; a
   * persistent failure closes construction with one stable typed error rather
   * than leaving starter/reader adapters unavailable forever.
   */
  private initializeNativeInvocationRuns(): void {
    for (
      let attempt = 0;
      attempt < NATIVE_INVOCATION_STARTUP_ATTEMPTS;
      attempt += 1
    ) {
      const reconciled = this.nativeInvocationRuns.reconcile(
        new Date().toISOString(),
      );
      if (reconciled.kind === 'available') {
        this.nativeInvocationRunsReady = true;
        return;
      }
      if (attempt + 1 < NATIVE_INVOCATION_STARTUP_ATTEMPTS) {
        Atomics.wait(nativeInvocationStartupBackoff, 0, 0, 2);
      }
    }
    throw new NativeInvocationStartupUnavailableError();
  }

  private initializeVoiceTurnRuns(): void {
    for (
      let attempt = 0;
      attempt < NATIVE_INVOCATION_STARTUP_ATTEMPTS;
      attempt += 1
    ) {
      if (
        this.voiceTurnRuns.reconcile(new Date().toISOString()).kind ===
        'available'
      ) {
        return;
      }
      if (attempt + 1 < NATIVE_INVOCATION_STARTUP_ATTEMPTS) {
        Atomics.wait(nativeInvocationStartupBackoff, 0, 0, attempt + 1);
      }
    }
    throw new VoiceTurnStartupUnavailableError();
  }

  private composeSessionTurnBoundaries(): SessionTurnBoundaryAuthority {
    return createSessionTurnBoundaryAuthority({
      coordinator: this.turnIdempotence.composePreparedClaims((binding) =>
        createSqliteSessionTurnBoundaryCoordinator({
          db: this.db,
          head: () => this.headGlobalSequence(),
          retiredBoundaryIds: (threadId) =>
            this.retiredSessionTurnBoundaryIds(threadId),
          reconcileTerminals: (threadId) =>
            this.reconcileSessionTurnTerminalsFromEvents(threadId),
          transactionLost: (cause) =>
            new EventAppendTransactionLostError({ cause }),
          preparedClaims: {
            ...binding,
            adopt: (key) => createPreparedTurnClaim(this.turnIdempotence, key),
          },
        }),
      ),
      owner: this.recoveryLedgerOwner,
      processIdentity: this.recoveryProcessIdentity,
    });
  }

  private initializeSessionTurnBoundaries(): void {
    this.reconcileSessionTurnTerminalsFromEvents();
    for (
      let attempt = 0;
      attempt < NATIVE_INVOCATION_STARTUP_ATTEMPTS;
      attempt += 1
    ) {
      const reconciled = this.sessionTurnBoundaries.reconcile(
        new Date().toISOString(),
      );
      if (reconciled.kind === 'available') {
        this.pendingInterruptedTurnBoundaries = reconciled.interrupted;
        return;
      }
      if (attempt + 1 < NATIVE_INVOCATION_STARTUP_ATTEMPTS) {
        Atomics.wait(nativeInvocationStartupBackoff, 0, 0, attempt + 1);
      }
    }
    throw new Error(
      'Session turn boundary recovery is temporarily unavailable.',
    );
  }

  /**
   * archive#4080: drains (does not merely read) this process's
   * boot-time interrupted-turn findings. A single boot consumer calls this
   * once; draining is what makes a second, accidental in-process call a
   * no-op rather than a duplicate banner source — the DURABLE guard against
   * a duplicate banner across a process RESTART is
   * {@link resolveInterruptedTurnBoundary}, called by the consumer once a
   * record's banner is durably written.
   */
  takeInterruptedTurnBoundaries(): SessionTurnBoundaryRecord[] {
    const drained = this.pendingInterruptedTurnBoundaries;
    this.pendingInterruptedTurnBoundaries = [];
    // Banner acknowledgement owns ordinary turn recovery only. Start IDs are
    // minted by the boundary owner, never inferred from caller metadata.
    // Other unresolved records remain durable for their effect-specific owner.
    return drained.filter(
      (record) =>
        record.purpose !== 'task-dispatch' &&
        !record.boundaryId.startsWith('session-start-boundary:') &&
        !this.hasTurnObservationLoss(record),
    );
  }

  /**
   * Closes one interrupted-turn boundary row this process already bannered.
   * The sanctioned closing transition for `accepted`/`indeterminate` is
   * removal — the same one a live claim's `terminalObserved()` applies to
   * `invoking`/`accepted` when a turn's outcome is settled; extended here to
   * `indeterminate` (the crash-reconcile flip's own resting state) because
   * no LIVE claim exists to apply it — the owning process is dead. Call only
   * AFTER the banner is durably recorded: this is what makes a second boot
   * a no-op (the row is gone, so `reconcile()` never reports it again) and
   * what un-blocks a fresh turn on the thread (an unresolved `indeterminate`
   * row is one of the states the boundary's own unique index treats as
   * "thread occupied").
   */
  resolveInterruptedTurnBoundary(record: {
    boundaryId: string;
    ownerId: string;
    state: 'accepted' | 'indeterminate';
  }): void {
    this.db
      .prepare(
        `DELETE FROM orchestration_turn_boundaries
          WHERE boundary_id = ? AND owner_id = ? AND state = ?
            AND purpose != 'task-dispatch'
            AND boundary_id NOT GLOB 'session-start-boundary:*'`,
      )
      .run(record.boundaryId, record.ownerId, record.state);
  }

  /**
   * archive#4080 (review round 1, H1): existence check for
   * `appendEvent`'s deterministic-id dedupe pattern. A caller that derives
   * an event's `eventId` from a stable upstream identity (here, a turn
   * boundary's `boundaryId`) can crash between writing that event and
   * whatever it does next — the boot-time interrupted-turn consumer's own
   * next step is deleting the boundary row — and must not re-publish the
   * same event on retry. `orchestration_events.id` is the table's PRIMARY
   * KEY, so this is a plain existence probe, not a derived judgement.
   */
  hasEventId(eventId: string): boolean {
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM orchestration_events WHERE id = ? LIMIT 1')
        .get(eventId),
    );
  }

  /**
   * Join a boundary with terminal facts already durably appended before a
   * crash or transient boundary-delete fault. Session terminals use the
   * creation fence; legacy rows and turn-id generation checks retain timestamps.
   */
  private retiredSessionTurnBoundaryIds(threadId: string): readonly string[] {
    return (
      this.cachedStatement(
        `SELECT boundary_id FROM orchestration_turn_boundaries
        WHERE ${SESSION_TURN_TERMINAL_RETIREMENT_PREDICATE}`,
      ).all(threadId, threadId, SESSION_START_INDETERMINATE_CODE) as Array<{
        boundary_id: string;
      }>
    ).map((row) => row.boundary_id);
  }

  private reconcileSessionTurnTerminalsFromEvents(threadId?: string): void {
    // Retry the original private acceptance even when its boundary was already retired.
    this.sessionTurnBoundaries.retryPendingTransitions();
    const applicable = this.db
      .prepare(
        `SELECT 1 FROM orchestration_turn_boundaries WHERE (? IS NULL OR thread_id = ?) AND ${CANONICAL_TERMINAL_TARGET} LIMIT 1`,
      )
      .get(threadId ?? null, threadId ?? null);
    const events = applicable
      ? (this.db
          .prepare(
            `SELECT event.payload FROM orchestration_events AS event
       WHERE (? IS NULL OR event.thread_id = ?) AND event.method IN ('turn.completed','turn.aborted','runtime.error','session.exited')
         AND EXISTS (SELECT 1 FROM orchestration_turn_boundaries AS target
           WHERE target.thread_id = event.thread_id AND ${CANONICAL_TERMINAL_TARGET})`,
          )
          .all(threadId ?? null, threadId ?? null) as Array<{
          payload: string;
        }>)
      : [];
    for (const row of events) {
      const event = JSON.parse(row.payload) as CanonicalRuntimeEvent;
      if (
        event.invocationId !== undefined ||
        event.method === 'session.exited' ||
        (event.method === 'runtime.error' && event.turnId === undefined)
      ) {
        const result = this.sessionTurnBoundaries.observe(event);
        if (result.kind !== 'applied')
          throw new Error('Invocation terminal cleanup unavailable.');
      }
    }
    this.db
      .prepare(
        `DELETE FROM orchestration_turn_boundaries
          WHERE invocation_id IS NULL AND input_digest IS NULL AND intent_digest IS NULL AND body_ref IS NULL AND dedup_key IS NULL
          AND ${SESSION_TURN_TERMINAL_RETIREMENT_PREDICATE}`,
      )
      .run(
        threadId ?? null,
        threadId ?? null,
        SESSION_START_INDETERMINATE_CODE,
      );
  }

  /** Deliberate composition seam; SQLite coordination stays private. */
  createRecoveryLedger(
    options: {
      credentialStartup?: {
        inspect(input: {
          provider: string;
          application: CredentialApplicationHandle;
          action: 'commit' | 'rollback';
        }): Promise<
          import('@kontourai/monument/recovery').RecoveryCredentialReceiptOutcome
        >;
        settle(input: {
          provider: string;
          application: CredentialApplicationHandle;
          action: 'commit' | 'rollback';
        }): Promise<
          import('@kontourai/monument/recovery').RecoveryCredentialReceiptOutcome
        >;
        acknowledge(input: {
          provider: string;
          application: CredentialApplicationHandle;
        }): Promise<import('@kontourai/monument/recovery').RecoveryTransition>;
      };
    } = {},
  ): RecoveryLedger {
    const storage = this.recoveryStorage();
    const coordinator: RecoveryLedgerCoordinator = {
      arm: (input) =>
        storage.executeSync({ type: 'armRecoveryIntent', args: [input] }),
      find: (fingerprint) =>
        storage.executeSync({
          type: 'findRecoveryIntent',
          args: [fingerprint],
        }),
      latestProjection: (threadId) =>
        storage.executeSync({
          type: 'readRecoveryProjection',
          args: [threadId],
        }),
      pending: () =>
        storage.executeSync({ type: 'readPendingRecoveryIntents', args: [] }),
      compensationSnapshot: () =>
        storage.executeSync({
          type: 'readRecoveryCompensationSnapshot',
          args: [],
        }),
      claim: (input) =>
        storage.executeSync({ type: 'claimRecoveryDispatch', args: [input] }),
      release: (input) =>
        storage.executeSync({ type: 'releaseRecoveryDispatch', args: [input] }),
      accept: (input) =>
        storage.executeSync({ type: 'acceptRecoveryDispatch', args: [input] }),
      observe: (correlationId, turnId, now) =>
        storage.executeSync({
          type: 'observeRecoveryDispatchCorrelation',
          args: [correlationId, turnId, now],
        }),
      indeterminate: (fingerprint, attemptId, now) =>
        storage.executeSync({
          type: 'markRecoveryDispatchIndeterminate',
          args: [fingerprint, attemptId, now],
        }),
      linkCredential: (input) =>
        storage.executeSync({
          type: 'linkRecoveryCredentialAttempt',
          args: [input],
        }),
      reconcilePrepared: (kind, unlinkedOnly) =>
        storage.executeSync({
          type: 'preparedRecoveryDispatches',
          args: [kind, unlinkedOnly],
        }),
      indeterminatePrepared: (input) =>
        storage.executeSync({
          type: 'indeterminatePreparedRecoveryDispatch',
          args: [input],
        }),
      terminal: (fingerprint, outcome, now) =>
        storage.executeSync({
          type: 'recordRecoveryTerminal',
          args: [fingerprint, outcome, now],
        }),
      compensationRequired: (fingerprint, now, expectedOutcome) =>
        storage.executeSync({
          type: 'markRecoveryCompensation',
          args: [fingerprint, now, expectedOutcome],
        }),
      resolveCompensation: (fingerprint, now) =>
        storage.executeSync({
          type: 'resolveRecoveryCompensationRecord',
          args: [fingerprint, now],
        }),
      cancel: (fingerprint, now, reason) =>
        storage.executeSync({
          type: 'cancelRecovery',
          args: [fingerprint, now, reason],
        }),
      retireWaiting: (input) =>
        storage.executeSync({ type: 'retireWaitingRecovery', args: [input] }),
      awaitingUser: () =>
        storage.executeSync({
          type: 'readUsageLimitIntentsAwaitingUser',
          args: [],
        }),
      cancelSourceTerminated: (now) =>
        storage.executeSync({
          type: 'cancelSourceTerminatedRecoveries',
          args: [now],
        }),
      cancelIfSourceTerminated: (fingerprint, now) =>
        storage.executeSync({
          type: 'cancelRecoveryIfSourceTerminated',
          args: [fingerprint, now],
        }),
      cancelShutdownRequested: (now) =>
        storage.executeSync({ type: 'cancelShutdownRecoveries', args: [now] }),
    };
    const startup = options.credentialStartup;
    return createRecoveryLedger<
      ConnectionRecoveryIntent,
      ConnectionRecoveryProjection,
      ConnectionRecoveryOutcomeReason
    >({
      coordinator,
      owner: this.recoveryLedgerOwner,
      processIdentity: this.recoveryProcessIdentity,
      credentialStartup: {
        inspect: (input) => {
          const application = this.openCredentialApplication(
            input.recoveryFingerprint,
          );
          return application && startup
            ? startup.inspect({
                provider: input.provider,
                application,
                action: input.action,
              })
            : Promise.resolve({ kind: 'indeterminate' as const });
        },
        settle: (input) => {
          const application = this.openCredentialApplication(
            input.recoveryFingerprint,
          );
          return application && startup
            ? startup.settle({
                provider: input.provider,
                application,
                action: input.action,
              })
            : Promise.resolve({ kind: 'indeterminate' as const });
        },
        acknowledge: (input) => {
          const application = this.openCredentialApplication(
            input.recoveryFingerprint,
          );
          return application && startup
            ? startup.acknowledge({
                provider: input.provider,
                application,
              })
            : Promise.resolve({ kind: 'unavailable' as const });
        },
      },
    });
  }

  /** Private SQLite composition for exact credential application obligations. */
  /** Composition-only protocol for ConnectionService; no storage operations project. */
  createCredentialApplicationFactory() {
    return createCredentialApplicationFactory({
      reserve: (input) => {
        this.db.exec('BEGIN IMMEDIATE');
        let row:
          | {
              connection_id: string;
              candidate_profile_ref: string;
              previous_profile_ref: string | null;
              state: 'reserved';
            }
          | undefined;
        try {
          const capacity = this.db
            .prepare(
              `SELECT COUNT(*) AS count FROM credential_profile_applications
               WHERE acknowledged_at IS NULL`,
            )
            .get() as { count: number | bigint };
          if (
            Number(capacity.count) >= MAX_UNACKNOWLEDGED_CREDENTIAL_APPLICATIONS
          ) {
            this.db.exec('COMMIT');
            return null;
          }
          row = this.db
            .prepare(
              `INSERT INTO credential_profile_applications
           (attempt_id, recovery_fingerprint, connection_id, candidate_profile_ref, previous_profile_ref, state, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)
           ON CONFLICT(recovery_fingerprint) DO NOTHING
           RETURNING connection_id, candidate_profile_ref, previous_profile_ref, state`,
            )
            .get(
              input.attemptId,
              input.fingerprint,
              input.connectionId,
              input.candidateProfileRef,
              input.previousProfileRef ?? null,
              input.now,
              input.now,
            ) as typeof row;
          this.db.exec('COMMIT');
        } catch (error) {
          this.db.exec('ROLLBACK');
          if (String(error).includes('UNIQUE constraint failed')) return null;
          throw error;
        }
        return row
          ? {
              connectionId: row.connection_id,
              candidateProfileRef: row.candidate_profile_ref,
              ...(row.previous_profile_ref
                ? { previousProfileRef: row.previous_profile_ref }
                : {}),
              state: row.state,
            }
          : null;
      },
      transition: (input) =>
        credentialApplicationTransition(
          this.db
            .prepare(
              `UPDATE credential_profile_applications SET state = ?, updated_at = ?
         WHERE attempt_id = ? AND state IN (${input.from.map(() => '?').join(',')})`,
            )
            .run(input.to, input.now, input.attemptId, ...input.from) as {
            changes: number | bigint;
          },
        ),
      acknowledge: (input) => {
        const result = credentialApplicationTransition(
          this.db
            .prepare(
              `UPDATE credential_profile_applications SET acknowledged_at = ?
         WHERE attempt_id = ? AND acknowledged_at IS NULL
           AND state IN ('adopted', 'rolled-back', 'superseded')`,
            )
            .run(input.now, input.attemptId) as { changes: number | bigint },
        );
        if (result.kind === 'applied') return result;
        const acknowledged = this.db
          .prepare(
            `SELECT 1 FROM credential_profile_applications
               WHERE attempt_id = ? AND acknowledged_at IS NOT NULL
                 AND state IN ('adopted', 'rolled-back', 'superseded')`,
          )
          .get(input.attemptId);
        return acknowledged ? { kind: 'applied' } : result;
      },
      latest: (connectionId) => {
        const row = this.db
          .prepare(
            `SELECT connection_id, candidate_profile_ref, previous_profile_ref, state
             FROM credential_profile_applications
             WHERE connection_id = ? AND acknowledged_at IS NULL
             ORDER BY updated_at DESC, attempt_id DESC LIMIT 1`,
          )
          .get(connectionId) as
          | {
              connection_id: string;
              candidate_profile_ref: string;
              previous_profile_ref: string | null;
              state:
                | 'reserved'
                | 'staged'
                | 'commit-pending'
                | 'adopted'
                | 'rolled-back'
                | 'superseded'
                | 'indeterminate';
            }
          | undefined;
        return row
          ? {
              connectionId: row.connection_id,
              candidateProfileRef: row.candidate_profile_ref,
              ...(row.previous_profile_ref
                ? { previousProfileRef: row.previous_profile_ref }
                : {}),
              state: row.state,
            }
          : null;
      },
      acquireMutation: (connectionId) => {
        const ownerToken = randomUUID();
        const owner = this.recoveryLedgerOwner;
        this.db.exec('BEGIN IMMEDIATE');
        try {
          const existing = this.db
            .prepare(
              `SELECT owner_token, owner_pid, owner_birth, owner_identity_kind
               FROM credential_profile_connection_locks WHERE connection_id = ?`,
            )
            .get(connectionId) as
            | {
                owner_token: string;
                owner_pid: number;
                owner_birth: string | null;
                owner_identity_kind: string;
              }
            | undefined;
          if (existing) {
            const observed = this.recoveryProcessIdentity.probe(
              existing.owner_pid,
            );
            const dead =
              existing.owner_identity_kind === 'exact' &&
              (observed.state === 'dead' ||
                (observed.state === 'exact' &&
                  observed.identity.start !== existing.owner_birth));
            // Unknown/unverifiable ownership fails closed. A known live owner
            // is never time-stolen; PID reuse proves the old owner is gone.
            if (!dead) {
              this.db.exec('COMMIT');
              return null;
            }
            this.db
              .prepare(
                `DELETE FROM credential_profile_connection_locks
                 WHERE connection_id = ? AND owner_token = ?`,
              )
              .run(connectionId, existing.owner_token);
          }
          const inserted = this.db
            .prepare(
              `INSERT OR IGNORE INTO credential_profile_connection_locks
               (connection_id, owner_token, owner_pid, owner_birth, owner_identity_kind)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .run(
              connectionId,
              ownerToken,
              owner.pid,
              'birth' in owner ? owner.birth : null,
              owner.identityKind,
            ) as {
            changes: number | bigint;
          };
          this.db.exec('COMMIT');
          if (Number(inserted.changes) !== 1) return null;
        } catch (error) {
          this.db.exec('ROLLBACK');
          throw error;
        }
        return {
          stillOwner: () =>
            Boolean(
              this.db
                .prepare(
                  `SELECT 1 FROM credential_profile_connection_locks
                   WHERE connection_id = ? AND owner_token = ?`,
                )
                .get(connectionId, ownerToken),
            ),
          release: () => {
            this.db
              .prepare(
                `DELETE FROM credential_profile_connection_locks
               WHERE connection_id = ? AND owner_token = ?`,
              )
              .run(connectionId, ownerToken);
          },
        };
      },
    });
  }

  /**
   * Startup-only join from a recovery row's private key to its state-bound
   * credential behavior. This is deliberately not part of the factory
   * Interface: no caller can reopen an application from a fingerprint.
   */
  private openCredentialApplication(
    recoveryFingerprint: string,
  ): CredentialApplicationHandle | undefined {
    const row = this.db
      .prepare(
        `SELECT attempt_id, connection_id, candidate_profile_ref, previous_profile_ref, state
         FROM credential_profile_applications WHERE recovery_fingerprint = ?`,
      )
      .get(recoveryFingerprint) as
      | {
          attempt_id: string;
          connection_id: string;
          candidate_profile_ref: string;
          previous_profile_ref: string | null;
          state:
            | 'reserved'
            | 'staged'
            | 'commit-pending'
            | 'adopted'
            | 'rolled-back'
            | 'superseded'
            | 'indeterminate';
        }
      | undefined;
    if (!row) return undefined;
    const attemptId = row.attempt_id;
    const application = Object.freeze({
      connectionId: row.connection_id,
      candidateProfileRef: row.candidate_profile_ref,
      ...(row.previous_profile_ref
        ? { previousProfileRef: row.previous_profile_ref }
        : {}),
      state: row.state,
    });
    let settled = row.state;
    const transition = (
      state:
        | 'staged'
        | 'commit-pending'
        | 'adopted'
        | 'rolled-back'
        | 'superseded'
        | 'indeterminate',
      from: readonly string[],
      now: string,
    ) => {
      if (settled === state) return { kind: 'applied' as const };
      const result = credentialApplicationTransition(
        this.db
          .prepare(
            `UPDATE credential_profile_applications SET state = ?, updated_at = ?
             WHERE attempt_id = ? AND state IN (${from.map(() => '?').join(',')})`,
          )
          .run(state, now, attemptId, ...from) as { changes: number | bigint },
      );
      if (result.kind === 'applied') settled = state;
      return result;
    };
    return Object.freeze({
      application,
      staged: (now: string) => transition('staged', ['reserved'], now),
      settle: (
        state:
          | 'commit-pending'
          | 'adopted'
          | 'rolled-back'
          | 'superseded'
          | 'indeterminate',
        now: string,
      ) =>
        transition(
          state,
          state === 'adopted'
            ? ['staged', 'commit-pending']
            : ['reserved', 'staged', 'indeterminate'],
          now,
        ),
      acknowledge: (now: string) =>
        credentialApplicationTransition(
          this.db
            .prepare(
              `UPDATE credential_profile_applications SET acknowledged_at = ?
               WHERE attempt_id = ? AND acknowledged_at IS NULL
                 AND state IN ('adopted', 'rolled-back', 'superseded')`,
            )
            .run(now, attemptId) as { changes: number | bigint },
        ),
    });
  }

  /**
   * `refusalPhase` (#2310 review F3) is server-internal and never read back
   * onto the public receipt: it records whether a `rejected` command was
   * refused at the authorization gate or after it, so a derivation that
   * reads receipts as evidence about a session (`conversationDraftFacts`)
   * can ignore refusals that say nothing about the session itself.
   */
  appendCommandReceipt(
    receipt: OrchestrationCommandReceipt,
    options: { refusalPhase?: CommandRefusalPhase } = {},
  ): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO orchestration_command_receipts
          (command_id, thread_id, command_type, status, created_at, client_origin, refusal_phase)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        receipt.commandId,
        receipt.threadId,
        receipt.commandType,
        receipt.status,
        receipt.createdAt,
        receipt.clientOrigin
          ? JSON.stringify(storableClientOrigin(receipt.clientOrigin).origin)
          : null,
        receipt.status === 'rejected' ? (options.refusalPhase ?? null) : null,
      );
  }

  /** #3160: the durable request keys of Station Control's Session tools. */
  sessionControlRequestKeys(): SessionControlRequestKeys {
    this.sessionControlKeys ??= createSqliteSessionControlRequestKeys(this.db);
    return this.sessionControlKeys;
  }

  flowAssignmentStore(): FlowAssignmentStore {
    this.flowAssignments ??= new FlowAssignmentStore(this.db);
    return this.flowAssignments;
  }

  /** #3158: who receives a delegated child's results, and what was sent. */
  peerDelegationAttemptStore(): PeerDelegationAttemptStore {
    this.peerDelegationAttempts ??= createPeerDelegationAttemptStore(this.db);
    return this.peerDelegationAttempts;
  }

  delegationResultStore(): DelegationResultStore {
    this.delegationResults ??= createSqliteDelegationResultStore(this.db);
    return this.delegationResults;
  }

  /** #3568: follow-ups held for a conversation's next turn boundary. */
  readPendingThreadInboxSubmission(
    conversationId: string,
    clientTurnId: string,
  ) {
    if (
      !this.threadInbox &&
      !this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'monument_inbox_entries'",
        )
        .get()
    )
      return undefined;
    return this.threadInboxStore().readPendingSubmission(
      conversationId,
      clientTurnId,
    );
  }

  threadInboxStore(): ThreadInboxStore {
    this.threadInbox ??= createSqliteThreadInboxStore(
      this.db,
      (conversationId) =>
        this.notifyCommitObservers((observer) =>
          observer.inboxChanged?.(conversationId),
        ),
    );
    return this.threadInbox;
  }

  /** #4003: Task memory (summary and keyed records). Authority is the caller's. */
  taskMemoryStore(): TaskMemoryStore {
    this.taskMemory ??= createSqliteTaskMemoryStore(this.db);
    return this.taskMemory;
  }

  /** Who changed a Task or a Project. Nothing outside this Station reads it. */
  recordedChangesStore(): RecordedChangesStore {
    this.recordedChanges ??= createSqliteRecordedChangesStore(this.db);
    return this.recordedChanges;
  }

  taskWriteBackStore(): TaskWriteBackStore {
    this.taskWriteBack ??= createSqliteTaskWriteBackStore(this.db);
    return this.taskWriteBack;
  }

  /** #4771: one outcome per worktree Session. Authority is the caller's. */
  worktreeOutputSettlementStore(): WorktreeOutputSettlementStore {
    this.worktreeOutputSettlements ??=
      createSqliteWorktreeOutputSettlementStore(this.db);
    return this.worktreeOutputSettlements;
  }

  taskReviewStore(): TaskReviewStore {
    this.taskReview ??= createSqliteTaskReviewStore(this.db);
    return this.taskReview;
  }

  /** #3157: a person's resume choice per usage-limit stop. */
  usageLimitResumeChoices(): UsageLimitResumeChoices {
    this.resumeChoices ??= createSqliteUsageLimitResumeChoices(this.db);
    return this.resumeChoices;
  }

  /** Agent wake-ups and job proposals (`agent-schedule.ts`). */
  agentScheduleStore(): AgentScheduleStore {
    this.agentSchedule ??= createSqliteAgentScheduleStore(this.db);
    return this.agentSchedule;
  }

  /** #4830: agent-proposed Automation sources and rules (`automation-proposals.ts`). */
  automationProposalStore(): AutomationProposalStore {
    this.automationProposals ??= createSqliteAutomationProposalStore(this.db);
    return this.automationProposals;
  }

  /** #3628: coordinator designations and their wakes (`coordinator-session.ts`). */
  coordinatorStore(): CoordinatorStore {
    this.coordinator ??= createSqliteCoordinatorStore(this.db);
    return this.coordinator;
  }

  private steerReceiptStorage(): SqliteKernelStorage {
    this.steerReceipts ??= openSqliteKernelStorage({
      database: this.db,
      tables: {
        turnDedup: 'unused',
        requestKeys: 'unused',
        turnBoundary: 'unused',
        inbox: 'unused',
        steerReceipts: { table: 'orchestration_steer_inputs' },
      },
    });
    return this.steerReceipts;
  }

  /** A pending steer claim is never reclaimed: its engine may have accepted it. */
  readChildSteerInput(
    input: ChildSteerReceiptInput,
  ):
    | ReturnType<EventStore['readSteerInput']>
    | { outcome: 'unsupported' | 'no-active-task'; threadId: string } {
    const owner = this.db
      .prepare(
        'SELECT thread_id FROM orchestration_child_steer_keys WHERE client_input_id = ?',
      )
      .get(input.clientInputId) as { thread_id: string } | undefined;
    if (owner && owner.thread_id !== input.threadId)
      return {
        outcome: 'indeterminate',
        threadId: input.threadId,
        clientInputId: input.clientInputId,
      };
    const receipt = this.readSteerInput(input);
    if (receipt?.outcome === 'indeterminate') {
      const row = this.db
        .prepare(`SELECT s.input_digest, j.refusal_code FROM orchestration_steer_inputs s
        JOIN orchestration_child_steer_instructions j ON j.thread_id = s.thread_id AND j.client_input_id = s.client_input_id
        WHERE s.thread_id = ? AND s.client_input_id = ? AND j.delivery = 'refused'`)
        .get(input.threadId, input.clientInputId) as
        | { input_digest: string; refusal_code: string }
        | undefined;
      if (
        row?.input_digest === this.steerInputDigest(input) &&
        (row.refusal_code === 'unsupported' ||
          row.refusal_code === 'no-active-task')
      )
        return { outcome: row.refusal_code, threadId: input.threadId };
    }
    return receipt;
  }

  claimChildSteerInput(
    input: ChildSteerReceiptInput,
    attribution: {
      createdAt: string;
      principal?: import('@kontourai/station-contracts/principal').PrincipalRef;
      clientOrigin?: import('@kontourai/station-contracts/client-origin').ClientOrigin;
      /** RD-1: whether the steer narrows the turn it goes into. */
      narrowed: boolean;
    },
  ): boolean {
    this.db.exec('SAVEPOINT child_steer_claim');
    try {
      this.db
        .prepare(
          'INSERT OR IGNORE INTO orchestration_child_steer_keys(client_input_id, thread_id) VALUES (?, ?)',
        )
        .run(input.clientInputId, input.threadId);
      const owner = this.db
        .prepare(
          'SELECT thread_id FROM orchestration_child_steer_keys WHERE client_input_id = ?',
        )
        .get(input.clientInputId) as { thread_id: string } | undefined;
      const claimed =
        owner?.thread_id === input.threadId && this.claimSteerInput(input);
      if (claimed)
        this.db
          .prepare(`INSERT INTO orchestration_child_steer_instructions
        (thread_id, child_id, turn_id, client_input_id, input, created_at, principal_json, client_origin_json, attachments_json, standing, delivery)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'indeterminate')`)
          .run(
            input.threadId,
            input.childId,
            input.turnId,
            input.clientInputId,
            input.input,
            attribution.createdAt,
            attribution.principal
              ? JSON.stringify(attribution.principal)
              : null,
            attribution.clientOrigin
              ? JSON.stringify(
                  storableClientOrigin(attribution.clientOrigin).origin,
                )
              : null,
            input.attachmentRefs?.length
              ? JSON.stringify(
                  input.attachmentRefs.map(
                    ({ name, digest, clientAttachmentId }) => ({
                      name,
                      digest,
                      clientAttachmentId,
                    }),
                  ),
                )
              : null,
            attribution.narrowed ? 'narrowed' : 'full',
          );
      this.db.exec('RELEASE SAVEPOINT child_steer_claim');
      return claimed;
    } catch (error) {
      this.db.exec(
        'ROLLBACK TO SAVEPOINT child_steer_claim; RELEASE SAVEPOINT child_steer_claim',
      );
      throw error;
    }
  }

  confirmChildSteerInput(input: ChildSteerReceiptInput): void {
    this.db.exec('SAVEPOINT child_steer_confirm');
    try {
      this.confirmSteerInput(input, input.turnId);
      const updated = this.db
        .prepare(`UPDATE orchestration_child_steer_instructions SET delivery = 'delivered'
        WHERE thread_id = ? AND child_id = ? AND turn_id = ? AND client_input_id = ? AND delivery = 'indeterminate'`)
        .run(
          input.threadId,
          input.childId,
          input.turnId,
          input.clientInputId,
        ) as { changes: number | bigint };
      if (Number(updated.changes) !== 1)
        throw new Error(
          'Child steer instruction confirmation was not recorded.',
        );
      this.db.exec('RELEASE SAVEPOINT child_steer_confirm');
    } catch (error) {
      this.db.exec(
        'ROLLBACK TO SAVEPOINT child_steer_confirm; RELEASE SAVEPOINT child_steer_confirm',
      );
      throw error;
    }
  }

  refuseChildSteerInput(
    input: {
      threadId: string;
      childId: string;
      turnId: string;
      clientInputId: string;
    },
    outcome: 'unsupported' | 'no-active-task',
  ): void {
    const updated = this.db
      .prepare(`UPDATE orchestration_child_steer_instructions SET delivery = 'refused', refusal_code = ?
      WHERE thread_id = ? AND child_id = ? AND turn_id = ? AND client_input_id = ? AND delivery = 'indeterminate'`)
      .run(
        outcome,
        input.threadId,
        input.childId,
        input.turnId,
        input.clientInputId,
      ) as { changes: number | bigint };
    if (Number(updated.changes) !== 1)
      throw new Error('Child steer refusal was not recorded.');
  }

  listChildSteerInstructions(
    threadId: string,
    childId: string,
    offset: number,
    limit: number,
  ): import('@kontourai/station-contracts/child-work').ChildWorkInstructionPage {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 1_000_000 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 10
    )
      throw new RangeError('Invalid child instruction page.');
    const rows = this.db
      .prepare(`SELECT child_id, turn_id, client_input_id, input, created_at, principal_json, client_origin_json, attachments_json, delivery, refusal_code
      FROM orchestration_child_steer_instructions WHERE thread_id = ? AND child_id = ? ORDER BY sequence LIMIT ? OFFSET ?`)
      .all(threadId, childId, limit + 1, offset) as Array<{
      child_id: string;
      turn_id: string;
      client_input_id: string;
      attachments_json: string | null;
      input: string;
      created_at: string;
      principal_json: string | null;
      client_origin_json: string | null;
      delivery: 'indeterminate' | 'delivered' | 'refused';
      refusal_code: 'unsupported' | 'no-active-task' | null;
    }>;
    return {
      entries: rows.slice(0, limit).map((row) => ({
        childId: row.child_id,
        turnId: row.turn_id,
        clientInputId: row.client_input_id,
        text: row.input,
        ...(row.attachments_json
          ? { attachments: JSON.parse(row.attachments_json) }
          : {}),
        createdAt: row.created_at,
        delivery: row.delivery,
        ...(row.delivery === 'refused' && row.refusal_code
          ? { refusal: row.refusal_code }
          : {}),
        ...(row.principal_json
          ? { principal: JSON.parse(row.principal_json) }
          : {}),
        ...(row.client_origin_json
          ? { clientOrigin: JSON.parse(row.client_origin_json) }
          : {}),
      })),
      ...(rows.length > limit ? { nextOffset: offset + limit } : {}),
    };
  }

  readSteerInput(
    input: SteerReceiptInput,
  ):
    | Extract<SteerTurnResult, { outcome: 'steered' | 'indeterminate' }>
    | undefined {
    const result = this.steerReceiptStorage().executeSync(
      {
        type: 'steerReceipts.read',
        threadId: input.threadId,
        clientInputId: input.clientInputId,
        inputDigest: this.steerInputDigest(input),
      },
      { liveness: () => 'unknown' },
      { withinHostTransaction: true },
    );
    if (result.kind === 'absent') return undefined;
    if (result.kind === 'conflict') throw new ClientTurnInputConflictError();
    if (result.kind === 'confirmed')
      return {
        outcome: 'steered',
        threadId: input.threadId,
        turnId: result.turnId,
      };
    if (result.kind !== 'indeterminate')
      throw new Error('Steer receipt read was refused.');
    return {
      outcome: 'indeterminate',
      threadId: input.threadId,
      clientInputId: input.clientInputId,
    };
  }

  claimSteerInput(input: SteerReceiptInput): boolean {
    const result = this.steerReceiptStorage().executeSync(
      {
        type: 'steerReceipts.claim',
        threadId: input.threadId,
        clientInputId: input.clientInputId,
        inputDigest: this.steerInputDigest(input),
      },
      { liveness: () => 'unknown' },
      { withinHostTransaction: true },
    );
    if (result.kind === 'claimed') return true;
    if (result.kind === 'occupied') return false;
    throw new Error('Steer receipt claim was refused.');
  }

  confirmSteerInput(input: SteerReceiptInput, confirmedTurnId: string): void {
    const result = this.steerReceiptStorage().executeSync(
      {
        type: 'steerReceipts.confirm',
        threadId: input.threadId,
        clientInputId: input.clientInputId,
        inputDigest: this.steerInputDigest(input),
        confirmedTurnId,
      },
      { liveness: () => 'unknown' },
      { withinHostTransaction: true },
    );
    if (result.kind !== 'applied')
      throw new Error('Steer delivery confirmation was not recorded.');
  }

  private steerInputDigest(input: SteerReceiptInput): string {
    return createHash('sha256')
      .update(
        JSON.stringify(
          input.childId === undefined
            ? [input.input, input.turnId ?? null]
            : [
                'child-work-steer-v1',
                input.childId,
                input.turnId ?? null,
                input.input,
                ...(input.attachmentRefs?.length
                  ? [
                      input.attachmentRefs.map((ref) => [
                        ref.stageId,
                        ref.clientAttachmentId,
                        ref.name,
                        ref.mimeType,
                        ref.size,
                        ref.digest,
                      ]),
                    ]
                  : []),
              ],
        ),
      )
      .digest('hex');
  }

  readCommandReceipt(commandId: string): OrchestrationCommandReceipt | null {
    const row = this.db
      .prepare(
        `SELECT command_id, thread_id, command_type, status, created_at, client_origin
         FROM orchestration_command_receipts
         WHERE command_id = ?`,
      )
      .get(commandId) as CommandReceiptRow | undefined;

    return row ? mapCommandReceiptRow(row) : null;
  }

  listCommandReceipts(threadId?: string): OrchestrationCommandReceipt[] {
    const rows = threadId
      ? this.db
          .prepare(
            `SELECT command_id, thread_id, command_type, status, created_at, client_origin
             FROM orchestration_command_receipts
             WHERE thread_id = ?
             ORDER BY created_at ASC, command_id ASC`,
          )
          .all(threadId)
      : this.db
          .prepare(
            `SELECT command_id, thread_id, command_type, status, created_at, client_origin
             FROM orchestration_command_receipts
             ORDER BY created_at ASC, command_id ASC`,
          )
          .all();

    return rows.map((row: any) => mapCommandReceiptRow(row));
  }

  private recoveryStorage(): RecoveryStoragePort<
    ConnectionRecoveryIntent,
    ConnectionRecoveryProjection,
    ConnectionRecoveryOutcomeReason
  > {
    if (!this.recoverySql) {
      this.recoverySql = createSqliteRecoveryStorage({
        db: this.db,
        table: 'orchestration_recovery_intents',
        mapRecord: (row) => mapRecoveryIntentRow(row as RecoveryIntentRow),
        project: (intent) => ({
          failureKind: intent.failureKind,
          scope: intent.scope,
          decision: intent.decision,
          outcome: intent.outcome,
          ...(intent.dueAt ? { dueAt: intent.dueAt } : {}),
          attempts: intent.attempts,
          maxAttempts: intent.maxAttempts,
          ...(intent.outcomeReason
            ? { outcomeReason: intent.outcomeReason }
            : {}),
          ...(intent.usageLimit ? { usageLimit: true as const } : {}),
          updatedAt: intent.updatedAt,
        }),
        sourceTerminalSql: RECOVERY_SOURCE_TERMINATED,
        afterTerminalWrite: () => this.faults.recoveryTransition?.(),
      });
      // Recovery storage sets FULL on this shared connection; a test fixture
      // store keeps its relaxation (#6671). A no-op outside Vitest.
      restoreFixtureSynchronousMode(this.db);
    }
    return this.recoverySql;
  }

  restoreArchivedConversation(threadId: string): void {
    if (
      !this.conversationSessionIds(threadId).some((id) =>
        this.retention.isArchived(id),
      )
    )
      return;
    writeTransaction(this.db, 'restore_conversation_archive', () => {
      this.reserveEventAppendWriter();
      for (const id of this.conversationSessionIds(threadId))
        this.retention.restore(id);
    });
  }

  pruneConversationArchiveCopies(): void {
    if (!this.db.isTransaction) this.retention.prune();
  }

  isConversationMaintenanceIdle(): boolean {
    if (
      this.storeClosed ||
      this.db.isTransaction ||
      this.backgroundWriteTails.size
    )
      return false;
    const last = this.db
      .prepare(
        'SELECT observed_at FROM orchestration_events ORDER BY global_sequence DESC LIMIT 1',
      )
      .get();
    if (
      typeof last?.observed_at === 'string' &&
      Date.now() - Date.parse(last.observed_at) < 60_000
    )
      return false;
    return !this.db
      .prepare(
        "SELECT 1 FROM orchestration_turn_boundaries WHERE state IN ('lifecycle', 'reserved', 'prepared', 'invoking', 'accepted') LIMIT 1",
      )
      .get();
  }

  runConversationRetention(input: {
    days: number;
    now: number;
    runtimeBlocked: (threadId: string) => boolean;
    onMoved?: Parameters<ConversationRetention['run']>[0]['onMoved'];
  }) {
    return this.retention.run({
      ...input,
      lineage: (threadId) => ({
        conversationId:
          this.conversationForSession(threadId)?.conversationId ?? threadId,
        members: this.conversationSessionIds(threadId),
      }),
      blocked: (threadId) =>
        input.runtimeBlocked(threadId) || this.archiveBlocked(threadId),
    });
  }

  private archiveBlocked(threadId: string): boolean {
    if (this.backgroundWriteTails.has(threadId)) return true;
    const conversationId =
      this.conversationForSession(threadId)?.conversationId ?? threadId;
    if (
      this.db
        .prepare(
          `SELECT 1 FROM delegation_result_deliveries
       WHERE state IN ('pending', 'claimed') AND
         (parent_conversation_id = ?1 OR child_conversation_id = ?1 OR child_session_id = ?2)
       LIMIT 1`,
        )
        .get(conversationId, threadId)
    )
      return true;
    if (
      this.readProjectTaskRoomExecutionBinding(threadId) ||
      isSharedTaskRoomSession(this.db, threadId)
    )
      return true;
    if (this.listOpenRequestIdsByThreads([threadId]).get(threadId)?.length)
      return true;
    if (
      this.db
        .prepare(
          `SELECT 1 FROM orchestration_turn_boundaries WHERE thread_id = ? AND state != 'settled' LIMIT 1`,
        )
        .get(threadId)
    )
      return true;
    const session = this.readSessionByThread(threadId);
    if (!session) return true;
    if (this.retention.isArchived(threadId)) return false;
    if (session.ephemeral || session.controlMode === 'read-only-attached')
      return true;
    const events = this.listSessionLifecycleInputs(threadId);
    if (
      activeTurnIdForEvents(events) ||
      !isSessionLifecycleStateAtRest(
        projectSessionLifecycle({ session, events }).lifecycleState,
      )
    )
      return true;
    if (
      this.listEventPayloads(
        threadId,
        ['session.started', 'session.configured'],
        false,
        true,
      ).some(
        (event) =>
          (event.method === 'session.started' ||
            event.method === 'session.configured') &&
          (event.metadata?.pinned === true ||
            event.metadata?.status === 'pinned' ||
            typeof event.metadata?.taskId === 'string'),
      )
    )
      return true;

    const children = this.ownedSessionActivities([threadId], 'retention').get(
      threadId,
    );
    if (children?.runningChildCount || children?.pendingStopCount) return true;
    // Background-boundary and remote delegates are outside the foreground
    // ownership fold. Require positive settlement for those children too.
    if (
      this.db
        .prepare(
          `SELECT 1 FROM orchestration_session_ownership edge
         LEFT JOIN provider_session_state child ON child.thread_id = edge.child_session_id
         WHERE edge.parent_session_id = ?1 AND edge.background_boundary = 1
           AND (child.status IS NULL OR child.status NOT IN ('closed', 'dead'))
       UNION ALL
       SELECT 1 FROM delegation_result_owners owner
         LEFT JOIN provider_session_state child
           ON child.thread_id = COALESCE(
             (SELECT session_id FROM orchestration_conversation_sessions
                WHERE conversation_id = owner.child_conversation_id ORDER BY ordinal DESC LIMIT 1),
             owner.child_conversation_id)
         WHERE owner.parent_conversation_id = ?2 AND
           (child.status IS NULL OR child.status NOT IN ('closed', 'dead'))
       LIMIT 1`,
        )
        .get(threadId, conversationId)
    )
      return true;

    const reports =
      this.listChildWorkHistoryForThreads([threadId]).get(threadId) ?? [];
    return hasRunningChildWorkFromHistory(
      threadId,
      reports.map((event) => event.payload),
    );
  }

  /**
   * #2312: every Session in `threadId`'s conversation lineage, `threadId`
   * included, sorted. A thread with no lineage row is its own conversation.
   */
  conversationSessionIds(threadId: string): string[] {
    const rows = this.cachedStatement(
      `SELECT member.session_id AS session_id
         FROM orchestration_conversation_sessions member
         WHERE member.conversation_id = COALESCE(
           (SELECT conversation_id FROM orchestration_conversation_sessions
            WHERE session_id = ?),
           ?)`,
    ).all(threadId, threadId) as Array<{ session_id: string }>;
    return [
      ...new Set([threadId, ...rows.map((row) => row.session_id)]),
    ].sort();
  }

  /**
   * #2312: retire the conversation-level rows naming Sessions a discard
   * deleted — lineage, and any handoff or context-boundary record between
   * them. `deleteThread` leaves these alone (its other callers own that
   * decision); a discarded Draft conversation must not leave records behind
   * that name Sessions which no longer exist.
   */
  deleteConversationLineageRows(sessionIds: readonly string[]): void {
    const statements = [
      `DELETE FROM orchestration_handoff_withdrawals WHERE conversation_id IN (
        SELECT conversation_id FROM orchestration_conversation_sessions WHERE session_id = ?
      )`,
      'DELETE FROM orchestration_conversation_sessions WHERE session_id = ?',
      `DELETE FROM orchestration_conversation_handoffs
       WHERE session_id = ?1 OR predecessor_session_id = ?1`,
      `DELETE FROM orchestration_conversation_context_boundaries
       WHERE successor_session_id = ?1 OR predecessor_session_id = ?1`,
    ].map((sql) => this.db.prepare(sql));
    if (
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_coordinator_tools_restarts'",
        )
        .get()
    ) {
      statements.push(
        this.db.prepare(
          'DELETE FROM orchestration_coordinator_tools_restarts WHERE session_id = ?',
        ),
      );
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const sessionId of sessionIds)
        for (const statement of statements) statement.run(sessionId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Whether a chat that shares this Session's engine history was split off. */
  hasNativeForkFrom(sessionId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM orchestration_conversation_native_fork_effect
         WHERE json_extract(record_json, '$.source.sourceSessionId') = ? LIMIT 1`,
      )
      .get(sessionId);
  }

  /**
   * One owner's chats copied from other tools into a Project, or from folders
   * in no Project, by the newest thing the chat itself says about that. One
   * whose folder belongs to several Projects is `shared` in each of them.
   */
  copiedChats(
    ownerUserId: string,
    projectSlug: string | undefined,
    threadId?: string,
  ): CopiedChat[] {
    const newest = (field: string) =>
      `(SELECT json_extract(payload, '$.metadata.${field}')
          FROM orchestration_events event
          WHERE event.thread_id = session.thread_id
            AND event.method = 'session.configured'
            AND (json_extract(payload, '$.metadata.projectSlug') IS NOT NULL
              OR json_extract(payload, '$.metadata.projectAttribution') IS NOT NULL)
          ORDER BY event.global_sequence DESC LIMIT 1)`;
    return this.db
      .prepare(
        `SELECT session.thread_id AS id,
                EXISTS (SELECT 1 FROM provider_session_state child
                  WHERE child.continuation_source_thread_id = session.thread_id
                    AND child.control_mode != 'read-only-attached') AS continued,
                ${newest('projectSlug')} IS NULL AND ?2 IS NOT NULL AS shared
         FROM provider_session_state session
         JOIN orchestration_conversation_history history USING (thread_id)
         WHERE session.control_mode = 'read-only-attached'
           AND session.tenant_execution_context IS NULL
           AND history.owner_user_id = ?1
           AND (?3 IS NULL OR session.thread_id = ?3)
           AND CASE COALESCE(${newest('projectAttribution')}, '')
             WHEN 'ambiguous' THEN EXISTS (
               SELECT 1 FROM json_each(${newest('projectCandidates')})
               WHERE value = ?2)
             ELSE ${newest('projectSlug')} IS ?2 END
         ORDER BY session.updated_at DESC, session.thread_id`,
      )
      .all(ownerUserId, projectSlug ?? null, threadId ?? null)
      .map((row) => ({
        threadId: String(row.id),
        continued: Number(row.continued) === 1,
        shared: Number(row.shared) === 1,
        needed: this.hasNativeForkFrom(String(row.id)),
      }));
  }

  /** Chats copied from outside under this engine's id for a conversation. */
  copiesOfEngineSession(provider: string, nativeSessionId: string): string[] {
    return (
      this.db
        .prepare(
          // An engine reached over ACP is found outside under its own name.
          `SELECT thread_id FROM provider_session_state
           WHERE control_mode = 'read-only-attached' AND ?1 IN (provider, 'acp')
             AND json_extract(attached_source, '$.externalSessionId') = ?2`,
        )
        .all(provider, nativeSessionId) as { thread_id: string }[]
    ).map((row) => row.thread_id);
  }

  /**
   * Removes the archived copies of a deleted chat, a few rows at a time.
   * Throws while they can't be removed. An archive that is damaged for good
   * holds back only chats that were in it: any other would wait for ever, and
   * every pass of the archive drops copies that belong to no chat.
   */
  async clearArchivedCopies(note: ConversationDeletion): Promise<void> {
    try {
      for (const { sessionId } of note.sessions)
        await this.retention.clearCopies(sessionId, DELETE_SLICE_MS);
    } catch (error) {
      if (note.wasArchived || !isDamagedDatabase(error)) throw error;
      logger.warn('The archive of older chats is damaged', {
        error: errorMessage(error),
      });
    }
  }

  /**
   * Whose chat it is by the chat list, which never moves to the archive. Only
   * for a chat whose archive can't be read: everything else asks its events.
   */
  listedOwnerOf(threadId: string): string | undefined {
    const owner = this.db
      .prepare(
        'SELECT owner_user_id FROM orchestration_conversation_history WHERE thread_id = ?',
      )
      .get(threadId)?.owner_user_id;
    return typeof owner === 'string' ? owner : undefined;
  }

  get archiveFileName(): string {
    return this.retention.fileName;
  }

  /** Why the archive of older chats can't be read, when that is the cause. */
  archiveProblem(error: unknown): ArchiveProblem | undefined {
    return this.retention.problem(error);
  }

  /** Whether this Session's events lie in the archive now. */
  isSessionArchived(threadId: string): boolean {
    return this.retention.isArchived(threadId);
  }

  /** The Sessions in which somebody went on with these copied chats. */
  continuedFrom(threadIds: readonly string[]): string[] {
    return this.db
      .prepare(
        `SELECT thread_id FROM provider_session_state
         WHERE continuation_source_thread_id IN (SELECT value FROM json_each(?))
           AND control_mode != 'read-only-attached'
         ORDER BY created_at, thread_id`,
      )
      .all(JSON.stringify(threadIds))
      .map((row) => String(row.thread_id));
  }

  /** False while another connection keeps the write-ahead file in use. */
  emptyWriteAhead(): boolean {
    return emptyWriteAhead(this.db);
  }

  /**
   * Takes the bulk of a deleted chat out in short transactions: its events and
   * its search rows. In one piece a long chat would hold up everybody for
   * seconds, because what goes is overwritten. `removeConversation` takes the
   * rest. Safe to repeat, and to stop anywhere.
   *
   * The search rows last: while an event is there, a projection that catches
   * up could still add some for it.
   */
  async removeConversationInSlices(note: ConversationDeletion): Promise<void> {
    if (!overwriteDeletedText(this.db))
      throw new Error('Station’s database is busy. Try again in a moment.');
    const projected = [
      'orchestration_message_search_projection',
      'orchestration_message_search_projection_v3',
    ].map((table) =>
      this.db.prepare(`DELETE FROM ${table} WHERE event_id = ?`),
    );
    const event = this.db.prepare(
      'DELETE FROM orchestration_events WHERE id = ?',
    );
    const content = this.db.prepare(
      'DELETE FROM orchestration_event_content WHERE thread_id = ? AND digest = ?',
    );
    const archivedId = this.db.prepare(
      'DELETE FROM orchestration_archived_ids WHERE kind = ? AND id = ?',
    );
    for (const { sessionId } of note.sessions) {
      if (this.isUsedAgain(note, sessionId)) continue;
      // An archived chat has its events elsewhere, and only their ids here.
      for (const kind of ['event', 'declaration', 'handle'])
        await this.inShortTransactions(
          this.db
            .prepare(
              'SELECT id FROM orchestration_archived_ids WHERE thread_id = ? AND kind = ?',
            )
            .all(sessionId, kind),
          (id) => {
            if (kind === 'event')
              for (const remove of projected) remove.run(id);
            archivedId.run(kind, id);
          },
        );
      await this.inShortTransactions(
        this.db
          .prepare(
            'SELECT digest AS id FROM orchestration_event_content WHERE thread_id = ?',
          )
          .all(sessionId),
        (digest) => content.run(sessionId, digest),
      );
      await this.inShortTransactions(
        this.db
          .prepare('SELECT id FROM orchestration_events WHERE thread_id = ?')
          .all(sessionId),
        (id) => {
          for (const remove of projected) remove.run(id);
          event.run(id);
        },
      );
      for (const table of [
        'orchestration_message_search',
        'orchestration_message_search_v2',
        'orchestration_message_search_v3',
      ]) {
        const remove = this.db.prepare(`DELETE FROM ${table} WHERE rowid = ?`);
        await this.inShortTransactions(
          this.db
            .prepare(`SELECT rowid AS id FROM ${table} WHERE thread_id = ?`)
            .all(sessionId),
          (id) => remove.run(id),
        );
      }
    }
  }

  /**
   * Gives everybody else a turn after each few milliseconds of work. A search
   * table does most of its work only with the commit, so how many rows go
   * together follows from how long the last ones took, commit included.
   */
  private async inShortTransactions(
    rows: readonly Record<string, unknown>[],
    remove: (id: string | number) => void,
  ): Promise<void> {
    let next = 0;
    let together = 8;
    while (next < rows.length) {
      const startedAt = performance.now();
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const { id } of rows.slice(next, next + together))
          remove(id as string | number);
        this.db.exec('COMMIT');
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        throw error;
      }
      next += together;
      const took = performance.now() - startedAt;
      if (took < DELETE_SLICE_MS) together *= 2;
      else if (took > 2 * DELETE_SLICE_MS)
        together = Math.max(1, Math.floor(together / 2));
      await new Promise((resolve) => setTimeout(resolve, DELETE_SLICE_MS / 2));
    }
  }

  /** The id is a newer chat's by now. */
  private isUsedAgain(note: ConversationDeletion, sessionId: string): boolean {
    const current = this.readSessionByThread(sessionId);
    return (
      current !== undefined &&
      Date.parse(current.createdAt) > Date.parse(note.requestedAt)
    );
  }

  /**
   * Removes every row of a chat whose note says so (`startRemoving`), and goes
   * on where an earlier attempt stopped: a Session already removed has nothing
   * left to remove. A Session under a noted id that was created after the
   * delete was asked for is another chat's; it is left alone.
   *
   * Throws when a Session refuses (`deleteThread`), with the note still
   * `removing`: the next start goes on with it.
   *
   * `searchRowsGone`: `removeConversationInSlices` came to its end just now.
   * Those tables have no index by chat, so looking again reads all of them.
   */
  removeConversation(
    note: ConversationDeletion,
    onRemoved: (sessionId: string) => void,
    searchRowsGone = false,
  ): void {
    // A search table whose own switch is not set would keep the words.
    if (!overwriteDeletedText(this.db))
      throw new Error('Station’s database is busy. Try again in a moment.');
    const removed: string[] = [];
    for (const { sessionId } of note.sessions) {
      if (this.isUsedAgain(note, sessionId)) {
        logger.warn('A deleted chat’s id is in use again; it is kept', {
          threadId: sessionId,
        });
        this.conversationDeletions.releaseId(note.conversationId, sessionId);
        continue;
      }
      this.deleteThread(sessionId, { noted: { searchRowsGone } });
      removed.push(sessionId);
      onRemoved(sessionId);
    }
    this.deleteConversationLineageRows(removed);
    this.conversationDeletions.finishRemoving(
      note.conversationId,
      new Date().toISOString(),
    );
  }

  /**
   * Deletes the files among these that no chat uses any more. `deleteThread`
   * does so itself; this is for a stop right after its commit, and for a file
   * that could not be deleted then. False: one is still there.
   */
  removeUnusedFilesOf(refs: readonly string[]): boolean {
    const used = this.attachmentsInUse();
    return refs
      .filter((ref) => isAttachmentBlobRef(ref) && !used(ref))
      .map((ref) => this.attachmentBlobs.removeByRefConfirmed(ref))
      .every(Boolean);
  }

  /** The files of every message a chat's inbox holds, sent ones included. */
  waitingFilesOf(conversationId: string): string[] {
    return threadInboxFiles(this.threadInboxStore().list(conversationId));
  }

  /** Remove a deliberately ephemeral diagnostic session and all of its receipts. */
  deleteThread(
    threadId: string,
    options: {
      releaseUnknownOwnedWork?: boolean;
      /** Part of a chat's deletion, whose note clears the archive itself. */
      noted?: { searchRowsGone: boolean };
    } = {},
  ): void {
    const exists =
      this.readSessionByThread(threadId) !== undefined ||
      (this.countEventsByThreads([threadId]).get(threadId) ?? 0) > 0;
    const committed: (() => void)[] = [];
    if (exists)
      this.notifyCommitObservers((observer) => {
        const notify = observer.threadDeleting?.(threadId);
        if (notify) committed.push(notify);
      });
    // Captured before the deletes, resolved after the commit: deleting a file
    // is not transactional, so unlinking before COMMIT would destroy bytes a
    // rollback then restores reachability to. Dying between the two leaves
    // unreferenced bytes that `removeUnusedAttachments` takes — the
    // recoverable direction.
    // #3568: opened before the transaction, because opening it migrates the
    // inbox's tables in a transaction of its own.
    const threadInbox = this.threadInboxStore();
    const files = new Set([
      ...(
        this.db
          .prepare(
            'SELECT blob_ref FROM orchestration_attachment_refs WHERE thread_id = ?',
          )
          .all(threadId) as Array<{ blob_ref: string }>
      ).map((row) => row.blob_ref),
      // Those of messages still waiting to be sent have no row there.
      ...this.waitingFilesOf(threadId),
    ]);
    // #3628: opened here for the same reason (its schema is created on open).
    const coordinator = this.coordinatorStore();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (options.noted) {
        for (const table of [
          'orchestration_message_search_projection',
          'orchestration_message_search_projection_v3',
        ])
          this.db
            .prepare(
              `DELETE FROM ${table} WHERE event_id IN (
                 SELECT id FROM orchestration_archived_ids
                 WHERE thread_id = ? AND kind = 'event')`,
            )
            .run(threadId);
        this.retention.drop(threadId);
      } else {
        this.retention.restore(threadId);
        this.retention.forget(threadId);
      }
      this.createSkillExperienceSnapshots().deleteThread(threadId);
      const owned = new Set([
        threadId,
        ...this.ownedDescendantsBottomUp(threadId),
      ]);
      const released = new Set<string>();
      if (options.releaseUnknownOwnedWork) {
        const pending = this.pendingCascadeStops();
        for (const intent of pending) {
          if (intent.parentId !== threadId || intent.childId === threadId)
            continue;
          if (
            intent.reason === 'unobserved' ||
            !this.db
              .prepare(
                "SELECT 1 FROM orchestration_cascade_stop_custody WHERE child_session_id = ? AND terminal_event_id = ? AND COALESCE(json_extract(evidence_json, '$.needsRecheck'), 0) = 0",
              )
              .get(intent.childId, intent.terminalId)
          )
            throw new Error(
              'Station is still checking child cleanup. Try again shortly.',
            );
          if (
            pending.some(
              (other) =>
                other.childId === intent.childId && other.custody !== 'unknown',
            )
          )
            throw new Error(
              'A child has a verified stop owner. Wait for its stop to complete.',
            );
          const evidence = this.db
            .prepare(
              "SELECT json_extract(evidence_json, '$.snapshot') AS snapshot FROM orchestration_cascade_stop_custody WHERE child_session_id = ? AND terminal_event_id = ?",
            )
            .get(intent.childId, intent.terminalId);
          if (
            !evidence ||
            evidence.snapshot !==
              JSON.stringify(
                readCascadeSessionFacts(this.db, [intent.childId]).get(
                  intent.childId,
                )!,
              )
          )
            throw new Error(
              'The child’s ownership changed. Check its cleanup again before releasing it.',
            );
          released.add(intent.childId);
        }
        for (const intent of pending) {
          if (intent.parentId !== threadId || !released.has(intent.childId))
            continue;
          // Untracking does not authorize replay of a previously fenced turn.
          this.db
            .prepare(
              'DELETE FROM orchestration_cascade_stop_custody WHERE child_session_id = ? AND terminal_event_id = ?',
            )
            .run(intent.childId, intent.terminalId);
          this.db
            .prepare(
              "DELETE FROM orchestration_cascade_stop_intents WHERE child_session_id = ? AND terminal_event_id = ? AND state = 'pending'",
            )
            .run(intent.childId, intent.terminalId);
        }
      }
      for (const intent of this.pendingCascadeStops()) {
        if (
          (owned.has(intent.childId) || intent.parentId === threadId) &&
          this.isCascadeSessionSettled(intent.childId, true)
        )
          this.completeCascadeStop(intent.childId, intent.terminalId);
      }
      if (
        this.pendingCascadeStops().some(
          (intent) =>
            !released.has(intent.childId) &&
            (owned.has(intent.childId) || intent.parentId === threadId),
        )
      )
        throw new Error(
          'Cannot delete a Session with pending ownership cleanup.',
        );
      for (const childId of owned) {
        if (childId === threadId || released.has(childId)) continue;
        if (!this.isCascadeSessionSettled(childId, true))
          throw new Error(
            'Cannot delete a Session before owned child cleanup is confirmed.',
          );
      }
      this.db
        .prepare(
          'DELETE FROM orchestration_session_ownership WHERE child_session_id = ? OR parent_session_id = ?',
        )
        .run(threadId, threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_ownership_starts WHERE child_session_id = ? OR parent_session_id = ?',
        )
        .run(threadId, threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_cascade_stop_custody WHERE child_session_id = ?',
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_cascade_stop_results WHERE child_session_id = ?',
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_cascade_stop_intents WHERE child_session_id = ?',
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_cancellation_fences WHERE thread_id = ?',
        )
        .run(threadId);
      // A deleted conversation is no one's coordinator any more.
      coordinator.forgetConversation(threadId);
      // The Knowledge index is a file of its own: noted here, cleared after.
      if (exists) this.chatsLeftInIndex.add([threadId]);
      this.db
        .prepare(
          'DELETE FROM orchestration_conversation_start_context WHERE session_id = ?',
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_context_seed_witnesses WHERE thread_id = ?',
        )
        .run(threadId);
      this.db
        .prepare('DELETE FROM orchestration_prepared_turns WHERE thread_id = ?')
        .run(threadId);
      this.htmlReplyPages().deleteThread(threadId);
      // Out-of-line event content lives exactly as long as its thread.
      this.db
        .prepare('DELETE FROM orchestration_event_content WHERE thread_id = ?')
        .run(threadId);
      // Every retired or active search projection retains bodies independently
      // of canonical events, so none may outlive a deliberately deleted thread.
      if (!options.noted?.searchRowsGone)
        for (const table of [
          'orchestration_message_search',
          'orchestration_message_search_v2',
          'orchestration_message_search_v3',
        ])
          this.db
            .prepare(`DELETE FROM ${table} WHERE thread_id = ?`)
            .run(threadId);
      this.db
        .prepare(
          `DELETE FROM orchestration_message_search_projection
          WHERE event_id IN (
             SELECT id FROM orchestration_events WHERE thread_id = ?1
             UNION ALL
             SELECT id || '#earlier' FROM orchestration_events
              WHERE thread_id = ?1 AND method = 'turn.completed'
           )`,
        )
        .run(threadId);
      this.db
        .prepare(
          `DELETE FROM orchestration_message_search_projection_v3
           WHERE event_id IN (
             SELECT id FROM orchestration_events WHERE thread_id = ?1
             UNION ALL
             SELECT id || '#earlier' FROM orchestration_events
              WHERE thread_id = ?1 AND method = 'turn.completed'
           )`,
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_command_receipts WHERE thread_id = ?',
        )
        .run(threadId);
      // Legacy thread ids may contain lone surrogates, but receipt keys cannot.
      // Binding such an id to SQLite would alias a replacement-character key.
      if (
        !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
          threadId,
        )
      ) {
        const steerCleanup = this.steerReceiptStorage().executeSync(
          { type: 'steerReceipts.forgetThread', threadId },
          { liveness: () => 'unknown' },
          { withinHostTransaction: true },
        );
        if (steerCleanup.kind !== 'applied')
          throw new Error('Steer receipt cleanup was refused.');
        // Keep the key occupied after deletion so it cannot address a new parent.
        this.db
          .prepare(
            "UPDATE orchestration_child_steer_keys SET thread_id = '' WHERE thread_id = ?",
          )
          .run(threadId);
        this.db
          .prepare(
            'DELETE FROM orchestration_child_steer_instructions WHERE thread_id = ?',
          )
          .run(threadId);
      }
      this.db
        .prepare(
          'DELETE FROM session_control_request_keys WHERE caller_session_id = ?',
        )
        .run(threadId);
      this.db
        .prepare('DELETE FROM orchestration_request_state WHERE thread_id = ?')
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_session_projection_facts WHERE thread_id = ?',
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_console_delivery_progress WHERE thread_id = ?',
        )
        .run(threadId);
      this.db
        .prepare('DELETE FROM orchestration_events WHERE thread_id = ?')
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_turn_provenance WHERE thread_id = ?',
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_recovery_intents WHERE thread_id = ?',
        )
        .run(threadId);
      this.db
        .prepare('DELETE FROM provider_session_state WHERE thread_id = ?')
        .run(threadId);
      // #2312 verifier H1: a possible-effect record for a thread that no
      // longer exists would keep reporting an active turn and refuse every
      // later start under the id. Lifecycle claims are left to their holder,
      // which releases them itself (a discard deletes while holding one).
      this.db
        .prepare(
          "DELETE FROM orchestration_turn_boundaries WHERE thread_id = ? AND state != 'lifecycle'",
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_conversation_history WHERE thread_id = ?',
        )
        .run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_conversation_names WHERE conversation_id = ?',
        )
        .run(threadId);
      this.cachedStatement(
        'DELETE FROM orchestration_conversation_history_quarantine WHERE thread_id = ?',
      ).run(threadId);
      this.db
        .prepare(
          'DELETE FROM orchestration_attachment_quota WHERE thread_id = ?',
        )
        .run(threadId);
      // A deleted thread must stop authorizing its blobs, or the route keeps
      // answering for a conversation that no longer exists.
      this.db
        .prepare(
          'DELETE FROM orchestration_attachment_refs WHERE thread_id = ?',
        )
        .run(threadId);
      // #3559: a deleted thread's claims and their tombstones leave with it.
      this.turnDedupKernel.executeSync(
        {
          type: 'turnDedup.forgetPrefix',
          prefix: turnDedupThreadPrefix(threadId).replace(
            /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
            '\uFFFD',
          ),
        },
        { liveness: () => 'unknown' },
        { withinHostTransaction: true },
      );
      // #3568: a deleted conversation's queued follow-ups go with it. A
      // conversation is keyed by its root Session, so only that deletion
      // names any entries.
      threadInbox.forget(threadId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    if (!options.noted)
      try {
        this.retention.pruneThread(threadId);
      } catch (error) {
        logger.warn('Conversation archive cleanup deferred', {
          threadId,
          error: errorMessage(error),
        });
      }
    for (const notify of committed) {
      try {
        notify();
      } catch {
        /* Observation cannot fail a committed delete. */
      }
    }
    if (exists && this.commitObservers.size > 0)
      this.notifyCommitObservers((observer) =>
        observer.threadDeleted?.(threadId),
      );
    // Deleting a conversation must delete the pasted screenshot, not merely
    // make it unreachable. Content addressing means the bytes may still belong
    // to another thread, so only a blob nothing names any more goes.
    if (!files.size) return;
    try {
      const used = this.attachmentsInUse();
      for (const ref of files)
        if (!used(ref)) this.attachmentBlobs.removeByRef(ref);
    } catch (error) {
      // The conversation is gone already; the daily check takes its files.
      logger.warn('Files of a deleted conversation are removed later', {
        threadId,
        error: errorMessage(error),
      });
    }
  }

  /**
   * Whether a chat still uses a file: by an event, or by a message that waits
   * to be sent. The second has no event yet, so the table does not know it.
   */
  private attachmentsInUse(): (ref: string) => boolean {
    const bound = this.db.prepare(
      'SELECT 1 FROM orchestration_attachment_refs WHERE blob_ref = ? LIMIT 1',
    );
    const waiting = new Set(
      threadInboxFiles(this.threadInboxStore().listOpen()),
    );
    return (ref) => waiting.has(ref) || !!bound.get(ref);
  }

  private unusedAttachmentsRemovedOn?: number;

  /**
   * Once a day: the files no chat uses. A message taken back before it was
   * sent leaves its files behind, and so does a stop between storing a file
   * and recording its event, or between deleting a chat and deleting its files.
   */
  removeUnusedAttachments(now: number): void {
    const today = Math.floor(now / 86_400_000);
    if (this.unusedAttachmentsRemovedOn === today) return;
    const removed = this.attachmentBlobs.removeUnused(this.attachmentsInUse());
    this.unusedAttachmentsRemovedOn = today;
    if (removed) logger.info('Removed files no chat uses', { removed });
  }

  /**
   * archive#1224 (offline): claims `clientTurnId` for `threadId` so
   * the caller can safely call `adapter.sendTurn` — the crux of server-side
   * turn idempotency. The Monument `TurnIdempotencyStore` owns the claim/resolve/
   * release contract this and its `/chat`-side counterpart
   * (`routes/chat/chat-turn-dedup.ts`) both implement identically. Scoped
   * per-thread by folding `threadId` into the shared store's flat key, so
   * the same `clientTurnId` on two different threads never collides.
   */
  /** Deliberate composition seam; EventStore keeps SQLite ownership private. */
  createTurnDeduplicator(): TurnDeduplicator {
    return createTurnDeduplicator({
      store: this.turnIdempotence,
      keyFor: turnDedupKey,
    });
  }

  /**
   * #3581: a `/chat` claim is tracked like a thread claim. The route calls
   * {@link beginChatTurnInvocation} before the agent call, so a dead owner's
   * claim past that point answers `indeterminate` instead of being reclaimed.
   * An unmarked legacy `chat:` row still reads as untracked (reclaimable).
   */
  claimChatTurn(
    clientTurnId: string,
    inputDigest?: string,
  ):
    | { claimed: true }
    | { claimed: false; conversationId?: string }
    | { claimed: false; outcome: 'conflict' }
    | { claimed: false; outcome: 'indeterminate' | 'expired' } {
    const claim = this.turnIdempotence.claim(
      chatTurnDedupKey(clientTurnId),
      Date.now(),
      'tracked',
      inputDigest,
    );
    if (claim.claimed) return { claimed: true };
    if (claim.conflict) return { claimed: false, outcome: 'conflict' };
    if (claim.indeterminate)
      return { claimed: false, outcome: 'indeterminate' };
    if (claim.expired) return { claimed: false, outcome: 'expired' };
    return { claimed: false, conversationId: claim.value };
  }
  /** Durable before the agent call; do not call the agent if it throws. */
  beginChatTurnInvocation(clientTurnId: string): void {
    this.turnIdempotence.beginInvocation(chatTurnDedupKey(clientTurnId));
  }
  resolveChatTurn(clientTurnId: string, conversationId: string): void {
    this.turnIdempotence.resolve(
      chatTurnDedupKey(clientTurnId),
      conversationId,
    );
  }
  releaseChatTurn(clientTurnId: string): void {
    this.turnIdempotence.release(chatTurnDedupKey(clientTurnId));
  }
  retainChatTurn(clientTurnId: string): void {
    this.turnIdempotence.retain(chatTurnDedupKey(clientTurnId));
  }
  awaitChatTurn(
    clientTurnId: string,
    timeoutMs?: number,
    intervalMs?: number,
    inputDigest?: string,
  ): Promise<string | undefined> {
    return awaitTurnResolution(
      this.turnIdempotence,
      chatTurnDedupKey(clientTurnId),
      timeoutMs,
      intervalMs,
      inputDigest,
    );
  }

  private ensureConversationHistoryUpgrade(): void {
    const selectBatch = this.db.prepare(
      `SELECT thread_id, tenant_execution_context, created_at, updated_at
       FROM provider_session_state
       WHERE thread_id NOT IN (
         SELECT thread_id FROM orchestration_conversation_history
       )
       ORDER BY created_at ASC, thread_id ASC
       LIMIT ?`,
    );
    while (true) {
      const sessions = selectBatch.all(100) as Array<{
        thread_id: string;
        tenant_execution_context: string | null;
        created_at: string;
        updated_at: string;
      }>;
      if (sessions.length === 0) break;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const session of sessions) {
          const ownerEvent = this.db
            .prepare(
              `SELECT payload FROM orchestration_events
               WHERE thread_id = ?
                 AND method IN ('session.started', 'session.configured')
                 AND json_valid(payload)
                 AND json_type(payload, '$.metadata.userId') = 'text'
               ORDER BY sequence DESC
               LIMIT 1`,
            )
            .get(session.thread_id) as { payload: string } | undefined;
          const agentEvent = this.db
            .prepare(
              `SELECT payload FROM orchestration_events
               WHERE thread_id = ?
                 AND method IN ('session.started', 'session.configured')
                 AND json_valid(payload)
                 AND json_type(payload, '$.metadata.agentSlug') = 'text'
               ORDER BY sequence DESC
               LIMIT 1`,
            )
            .get(session.thread_id) as { payload: string } | undefined;
          const projectEvent = this.db
            .prepare(
              `SELECT payload FROM orchestration_events
               WHERE thread_id = ?
                 AND method IN ('session.started', 'session.configured')
                 AND json_valid(payload)
                 AND json_type(payload, '$.metadata.projectSlug') = 'text'
               ORDER BY sequence DESC
               LIMIT 1`,
            )
            .get(session.thread_id) as { payload: string } | undefined;
          const titleEvent = this.db
            .prepare(
              `SELECT payload FROM orchestration_events
               WHERE thread_id = ? AND method = 'turn.started'
               ORDER BY sequence ASC
               LIMIT 1`,
            )
            .get(session.thread_id) as { payload: string } | undefined;
          const messageCount = (
            this.db
              .prepare(
                `SELECT COUNT(*) AS count FROM orchestration_events
                 WHERE thread_id = ?
                   AND method IN ('turn.started', 'turn.completed')
                   AND NOT (
                     method = 'turn.started'
                     AND json_valid(payload)
                     AND json_extract(payload, '$.metadata.trigger') IS ?
                   )`,
              )
              .get(session.thread_id, PROVIDER_TURN_TRIGGER) as {
              count: number;
            }
          ).count;
          let ownerUserId: string | undefined;
          let agentSlug: string | undefined;
          let projectSlug: string | undefined;
          const ownerMetadata = ownerEvent
            ? parseHistoryEvent(ownerEvent.payload)?.metadata
            : undefined;
          const agentMetadata = agentEvent
            ? parseHistoryEvent(agentEvent.payload)?.metadata
            : undefined;
          const projectMetadata = projectEvent
            ? parseHistoryEvent(projectEvent.payload)?.metadata
            : undefined;
          if (typeof ownerMetadata?.userId === 'string') {
            ownerUserId = ownerMetadata.userId;
          }
          if (typeof agentMetadata?.agentSlug === 'string') {
            agentSlug = agentMetadata.agentSlug;
          }
          if (typeof projectMetadata?.projectSlug === 'string') {
            projectSlug = projectMetadata.projectSlug;
          }
          const title =
            typeof agentMetadata?.delegationTitle === 'string'
              ? agentMetadata.delegationTitle
              : titleEvent
                ? parseHistoryEvent(titleEvent.payload)?.prompt
                : undefined;
          const tenant = parsePersistedTenantExecutionContext(
            session.tenant_execution_context,
          );
          this.cachedStatement(
            `INSERT INTO orchestration_conversation_history
                (thread_id, owner_user_id, tenant_id, agent_slug, project_slug, title, message_count, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            session.thread_id,
            ownerUserId ?? null,
            tenant?.tenantId ?? null,
            agentSlug ?? null,
            projectSlug ?? null,
            (typeof title === 'string'
              ? derivedConversationTitle(title)
              : undefined) ?? null,
            messageCount,
            session.created_at,
            session.updated_at,
          );
          this.refreshConversationHistoryQuarantine(session.thread_id);
        }
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
    this.cachedStatement(
      `INSERT INTO orchestration_conversation_history_upgrade (id, status, completed_at)
         VALUES (1, 'complete', ?)
         ON CONFLICT(id) DO UPDATE SET status = 'complete', completed_at = excluded.completed_at`,
    ).run(new Date().toISOString());
  }

  private projectConversationHistoryEvent(event: CanonicalRuntimeEvent): void {
    const existing = this.cachedStatement(
      `SELECT owner_user_id, tenant_id, agent_slug, project_slug, title, title_source, message_count, created_at
         FROM orchestration_conversation_history WHERE thread_id = ?`,
    ).get(event.threadId) as
      | {
          owner_user_id: string | null;
          tenant_id: string | null;
          agent_slug: string | null;
          project_slug: string | null;
          title: string | null;
          title_source: string | null;
          message_count: number;
          created_at: string;
        }
      | undefined;
    const persisted = this.cachedStatement(
      `SELECT tenant_execution_context, created_at
         FROM provider_session_state WHERE thread_id = ?`,
    ).get(event.threadId) as
      | { tenant_execution_context: string | null; created_at: string }
      | undefined;
    const metadata =
      event.method === 'session.started' ||
      event.method === 'session.configured'
        ? event.metadata
        : undefined;
    const tenant = parsePersistedTenantExecutionContext(
      persisted?.tenant_execution_context,
    );
    const prompt = event.method === 'turn.started' ? event.prompt : undefined;
    // #1536 B4: a continuation child Session is a new thread with its own
    // history row, and its first prompted turn is the SECOND thing the person
    // said — so titling that row from this thread alone renamed the
    // conversation on every continuation.
    //
    // NOT MIGRATED, deliberately (#1536 L6): rows written before this change
    // keep the title they were given, and a conversation row whose `created_at`
    // was stamped by a child's upsert keeps that time until some later upsert
    // rewrites it. Reads are correct going forward — `listConversationHistoryPage`
    // prefers the root's title regardless — but an existing conversation's
    // recorded creation time stays wrong, because `MIN(created_at)` over rows
    // that are already wrong is still wrong. Repairing them needs a backfill
    // against the lineage table, which is a migration and not this projection's
    // job. The conversation's title belongs to
    // its ROOT Session. `listConversationHistoryPage`'s `root_title` window
    // already prefers the root when reading a whole conversation; this makes
    // the row itself right, so a direct reader of one row cannot disagree with
    // the list, and the window stays a second line of defence rather than the
    // only one.
    //
    // #1536 L5: both reads are skipped unless they can change the outcome — a
    // row that already has a title keeps it, and an event that carries no
    // prompt has none to write. That leaves the lineage lookup and the root
    // read on a thread's FIRST prompted turn only, not on every appended event.
    //
    // #4266: the one exception is a low-content title ("Continue"): a
    // prompt- or legacy-sourced one is replaced by the first later prompt that
    // names something, and never the other way round. A start-supplied or
    // generated title is never replaced here.
    const existingTitleIsLowContent =
      !!existing?.title &&
      isReplaceableTitleSource(existing.title_source) &&
      isLowContentPrompt(existing.title);
    const needsTitle =
      (!existing?.title || existingTitleIsLowContent) &&
      typeof prompt === 'string' &&
      prompt.trim().length > 0;
    const lineage = needsTitle
      ? this.conversationSessionLineage.sessionForExecution(event.threadId)
      : undefined;
    const inheritedRow =
      lineage?.predecessorSessionId && lineage.conversationId !== event.threadId
        ? (this.db
            .prepare(
              `SELECT title, title_source FROM orchestration_conversation_history
               WHERE thread_id = ?`,
            )
            .get(lineage.conversationId) as
            | { title?: string | null; title_source?: string | null }
            | undefined)
        : undefined;
    // A root titled "Continue" is not inherited: the child titles itself
    // from its own prompt instead.
    const inherited =
      inheritedRow?.title && !isLowContentPrompt(inheritedRow.title)
        ? {
            title: inheritedRow.title,
            source:
              conversationHistoryTitleSource(inheritedRow.title_source) ??
              'prompt',
          }
        : undefined;
    const delegationTitle =
      typeof metadata?.delegationTitle === 'string'
        ? derivedConversationTitle(metadata.delegationTitle)
        : undefined;
    const promptTitle =
      typeof prompt === 'string' ? derivedConversationTitle(prompt) : undefined;
    const candidate:
      | { title: string; source: ConversationHistoryTitleSource }
      | undefined =
      inherited ??
      (delegationTitle
        ? { title: delegationTitle, source: 'provider' }
        : undefined) ??
      (promptTitle ? { title: promptTitle, source: 'prompt' } : undefined);
    const replaceLowContentTitle =
      existingTitleIsLowContent &&
      candidate !== undefined &&
      !isLowContentPrompt(candidate.title);
    const agentSlug =
      existing?.agent_slug ??
      (typeof metadata?.agentSlug === 'string'
        ? metadata.agentSlug
        : undefined);
    const ownerUserId =
      existing?.owner_user_id ??
      (typeof metadata?.userId === 'string' ? metadata.userId : undefined);
    const projectSlug =
      existing?.project_slug ??
      (typeof metadata?.projectSlug === 'string'
        ? metadata.projectSlug
        : undefined);
    // A start is the user's message and a completion the agent's reply. A
    // turn the engine opened on its own (#2324) has a reply but no message
    // of the user's, so its start is not counted.
    const messageCount =
      (existing?.message_count ?? 0) +
      ((event.method === 'turn.started' && !isProviderTriggeredTurn(event)) ||
      event.method === 'turn.completed'
        ? 1
        : 0);
    this.cachedStatement(
      `INSERT INTO orchestration_conversation_history
          (thread_id, owner_user_id, tenant_id, agent_slug, project_slug, title, title_source, message_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           owner_user_id = excluded.owner_user_id,
           tenant_id = excluded.tenant_id,
           agent_slug = excluded.agent_slug,
           project_slug = COALESCE(orchestration_conversation_history.project_slug, excluded.project_slug),
           title_source = CASE
             WHEN ? = 1 OR orchestration_conversation_history.title IS NULL
               THEN excluded.title_source
             ELSE orchestration_conversation_history.title_source
           END,
           title = CASE
             WHEN ? = 1 THEN excluded.title
             ELSE COALESCE(orchestration_conversation_history.title, excluded.title)
           END,
           message_count = excluded.message_count,
           updated_at = excluded.updated_at`,
    ).run(
      event.threadId,
      ownerUserId ?? null,
      tenant?.tenantId ?? existing?.tenant_id ?? null,
      agentSlug ?? null,
      projectSlug ?? null,
      candidate?.title ?? null,
      candidate?.source ?? null,
      messageCount,
      existing?.created_at ?? persisted?.created_at ?? event.createdAt,
      event.createdAt,
      replaceLowContentTitle ? 1 : 0,
      replaceLowContentTitle ? 1 : 0,
    );
    this.refreshConversationHistoryQuarantine(event.threadId);
  }

  /**
   * Additive schema upgrade for homes whose conversation projection predates
   * project binding.  A nullable column is safe because unbound conversations
   * are a supported state.
   */
  private ensureConversationHistoryProjectSlugColumn(): void {
    const columns = this.db
      .prepare('PRAGMA table_info(orchestration_conversation_history)')
      .all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'project_slug')) {
      this.db.exec(
        'ALTER TABLE orchestration_conversation_history ADD COLUMN project_slug TEXT',
      );
    }
  }

  /**
   * Rows from before the column existed get their Project from their events. A
   * start looks at only a small window: a project label must not turn it into
   * an unbounded ledger replay. The next one goes on behind it, since a chat
   * without a Project never leaves the set. `true`: every row was looked at.
   */
  private fillOldProjectSlugs(limit: number): boolean {
    const progress = this.db
      .prepare(
        'SELECT thread_id, complete FROM orchestration_conversation_project_progress WHERE id = 1',
      )
      .get() as { thread_id: string; complete: number } | undefined;
    if (progress?.complete) return true;
    const threads = this.db
      .prepare(
        `SELECT thread_id FROM orchestration_conversation_history
         WHERE project_slug IS NULL AND thread_id > ?
         ORDER BY thread_id ASC
         LIMIT ?`,
      )
      .all(progress?.thread_id ?? '', limit) as Array<{ thread_id: string }>;
    if (threads.length > 0) this.fillProjectSlugsOf(threads);
    const complete = threads.length < limit;
    this.db
      .prepare(
        `INSERT INTO orchestration_conversation_project_progress (id, thread_id, complete)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, complete = excluded.complete`,
      )
      .run(
        threads.at(-1)?.thread_id ?? progress?.thread_id ?? '',
        complete ? 1 : 0,
      );
    return complete;
  }

  private fillProjectSlugsOf(threads: readonly { thread_id: string }[]): void {
    // `+sequence` keeps SQLite on a `(thread_id, method)` index: to satisfy a
    // plain ORDER BY it would walk the thread's whole history.
    const selectProject = this.db.prepare(
      `SELECT payload FROM orchestration_events
       WHERE thread_id = ?
         AND method IN ('session.started', 'session.configured')
         AND json_valid(payload)
         AND json_type(payload, '$.metadata.projectSlug') = 'text'
       ORDER BY +sequence DESC
       LIMIT 1`,
    );
    const updateProject = this.db.prepare(
      `UPDATE orchestration_conversation_history SET project_slug = ?
       WHERE thread_id = ? AND project_slug IS NULL`,
    );
    for (const thread of threads) {
      const row = selectProject.get(thread.thread_id) as
        | { payload: string }
        | undefined;
      const projectSlug = row
        ? parseHistoryEvent(row.payload)?.metadata?.projectSlug
        : undefined;
      if (typeof projectSlug === 'string') {
        updateProject.run(projectSlug, thread.thread_id);
      }
    }
  }

  /**
   * Copy at most one fixed event window from pre-search ledgers. The cursor
   * advances with the committed batch, and the event-id ledger makes a retry
   * idempotent even if a process stops between boots.
   */
  /**
   * Process one 500-event window at a time, even while v2 and v3 coexist.
   * The v3 CJK rebuild therefore inherits the established yielding and cursor
   * guarantees instead of adding a startup-wide migration.
   */
  private backfillNextMessageSearchProjection(): boolean {
    for (const projection of MESSAGE_SEARCH_PROJECTIONS) {
      if (this.backfillMessageSearchProjection(projection)) return true;
    }
    return this.backfillWholeReplies();
  }

  private backfillMessageSearchProjection(
    projection: MessageSearchProjection,
  ): boolean {
    const { backfillTable } = projection;
    const cursor = this.db
      .prepare(
        `SELECT last_global_sequence FROM ${backfillTable}
         WHERE id = 1`,
      )
      .get() as { last_global_sequence: number } | undefined;
    // Count every event toward the yield and cursor. Probe the method index
    // by rowid so only the two inputs to projectMessageSearchEvent need a
    // table read, even when the window is entirely tool progress.
    const events = this.db
      .prepare(
        `SELECT batch.global_sequence, e.id, e.provider, e.thread_id, e.turn_id,
                e.method, e.payload, e.created_at
         FROM orchestration_events batch
         LEFT JOIN orchestration_events e INDEXED BY idx_events_method
           ON e.rowid = batch.rowid AND e.method IN ('turn.started', 'turn.completed')
         WHERE batch.global_sequence > ?
         ORDER BY batch.global_sequence ASC
         LIMIT ?`,
      )
      .all(
        cursor?.last_global_sequence ?? 0,
        MESSAGE_SEARCH_BACKFILL_EVENT_BATCH_SIZE,
      ) as Array<
      | { global_sequence: number; payload: null }
      | {
          global_sequence: number;
          id: string;
          provider: CanonicalRuntimeEvent['provider'];
          thread_id: string;
          turn_id: string | null;
          method: CanonicalRuntimeEvent['method'];
          payload: string;
          created_at: string;
        }
    >;
    if (events.length === 0) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const event of events) {
        if (event.payload === null) continue;
        const payload = parseMessageSearchEvent(event.payload);
        if (!payload) continue;
        this.projectMessageSearchEvent(
          {
            ...payload,
            eventId: event.id,
            provider: event.provider,
            threadId: event.thread_id,
            ...(event.turn_id ? { turnId: event.turn_id } : {}),
            method: event.method,
            createdAt: event.created_at,
          } as CanonicalRuntimeEvent,
          projection,
        );
      }
      this.db
        .prepare(
          `INSERT INTO ${backfillTable}
            (id, last_global_sequence, updated_at)
           VALUES (1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             last_global_sequence = excluded.last_global_sequence,
             updated_at = excluded.updated_at`,
        )
        .run(events.at(-1)!.global_sequence, new Date().toISOString());
      this.db.exec('COMMIT');
      return events.length === MESSAGE_SEARCH_BACKFILL_EVENT_BATCH_SIZE;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Answers indexed by their closing text only: adds what the agent wrote
   * before it. That is a second entry, because this index can find an entry to
   * replace only by reading all of them.
   */
  private backfillWholeReplies(): boolean {
    const cursor = this.db
      .prepare(
        `SELECT last_global_sequence AS last, target_global_sequence AS target
           FROM orchestration_message_search_reply_backfill WHERE id = 1`,
      )
      .get() as { last: number; target: number };
    if (cursor.last >= cursor.target) return false;
    const until = Math.min(
      cursor.last + WHOLE_REPLY_BACKFILL_WINDOW,
      cursor.target,
    );
    const turns = this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, payload, created_at
           FROM orchestration_events
          WHERE global_sequence > ? AND global_sequence <= ?
            AND +method = 'turn.completed' AND turn_id IS NOT NULL
          ORDER BY global_sequence ASC`,
      )
      .all(cursor.last, until) as Array<{
      id: string;
      provider: CanonicalRuntimeEvent['provider'];
      thread_id: string;
      turn_id: string;
      payload: string;
      created_at: string;
    }>;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const turn of turns) {
        const payload = parseMessageSearchEvent(turn.payload);
        if (!payload) continue;
        const event = {
          ...payload,
          eventId: turn.id,
          provider: turn.provider,
          threadId: turn.thread_id,
          turnId: turn.turn_id,
          method: 'turn.completed',
          createdAt: turn.created_at,
        } as Extract<CanonicalRuntimeEvent, { method: 'turn.completed' }>;
        this.projectOlderReply(event);
      }
      this.db
        .prepare(
          `UPDATE orchestration_message_search_reply_backfill
              SET last_global_sequence = ?, updated_at = ? WHERE id = 1`,
        )
        .run(until, new Date().toISOString());
      this.db.exec('COMMIT');
      return until < cursor.target;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  olderRepliesPending(): boolean {
    return olderRepliesPending(this.db);
  }

  /** Yield between fixed windows; shutdown cancels the next background step. */
  private scheduleMessageSearchBackfill(): void {
    setImmediate(() => {
      if (this.messageSearchBackfillClosed) return;
      void this.writeInBackground(MESSAGE_SEARCH_BACKGROUND_WRITE, () =>
        this.messageSearchBackfillClosed
          ? false
          : this.backfillNextMessageSearchProjection(),
      ).then(
        (more) => {
          if (more) this.scheduleMessageSearchBackfill();
        },
        (error: unknown) => {
          if (this.messageSearchBackfillClosed) return;
          const contended = isSqliteContentionError(error);
          logger.warn('Message search backfill failed', {
            error,
            databasePath: this.databasePath,
            recovery: contended ? 'retry-in-2s' : 'restart-required',
          });
          // Non-contention faults stop scheduled backfill until restart;
          // warn with the database and recovery action instead of throwing
          // from the detached scheduler callback.
          if (contended) {
            // Projection and watermark roll back together. Re-read the same
            // durable window on the next pass, including after budget expiry.
            const retry = setTimeout(
              () => this.scheduleMessageSearchBackfill(),
              2_000,
            );
            retry.unref?.();
          }
        },
      );
    });
  }

  private projectMessageSearchEvent(
    event: CanonicalRuntimeEvent,
    projection?: MessageSearchProjection,
  ): void {
    const text = (value: unknown) => this.eventText(event.threadId, value);
    const prompt =
      event.method === 'turn.started' ? text(event.prompt) : undefined;
    const closing =
      event.method === 'turn.completed' ? text(event.outputText) : undefined;
    const reply =
      event.method === 'turn.completed' && event.turnId
        ? wholeReply(
            this.db,
            { threadId: event.threadId, turnId: event.turnId },
            closing,
          ).text || closing
        : closing;
    const entry =
      prompt !== undefined
        ? { role: 'user' as const, content: capSearchText(prompt) }
        : reply !== undefined
          ? {
              role: 'assistant' as const,
              content: capSearchText(reply),
            }
          : undefined;
    if (!entry?.content.trim()) return;
    const searchableScope = this.searchableScope(event.threadId);
    if (!searchableScope) return;
    const projections = projection ? [projection] : MESSAGE_SEARCH_PROJECTIONS;
    for (const target of projections) {
      this.projectMessageSearchEntry(event, entry, searchableScope, target);
    }
  }

  /**
   * The live append passes the raw event (full text); the backfill reads the
   * stored form, whose long text is a reference to its content row.
   */
  private eventText(threadId: string, value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (isRuntimeEventContentRef(value) && value.kind === 'string')
      return this.readEventContentBody(threadId, value.ref)?.body;
    return undefined;
  }

  /** An unbound conversation is quarantined and never becomes searchable. */
  private searchableScope(
    threadId: string,
  ): { ownerUserId: string; tenantId: string | null } | undefined {
    const scope = this.cachedStatement(
      `SELECT owner_user_id, tenant_id FROM orchestration_conversation_history
         WHERE thread_id = ?`,
    ).get(threadId) as
      | { owner_user_id: string | null; tenant_id: string | null }
      | undefined;
    return scope?.owner_user_id
      ? { ownerUserId: scope.owner_user_id, tenantId: scope.tenant_id }
      : undefined;
  }

  /** What `backfillWholeReplies` adds for one answer. */
  private projectOlderReply(
    event: Extract<CanonicalRuntimeEvent, { method: 'turn.completed' }>,
  ): void {
    const scope = event.turnId && this.searchableScope(event.threadId);
    if (!scope) return;
    const closing = this.eventText(event.threadId, event.outputText);
    const { text } = wholeReply(
      this.db,
      { threadId: event.threadId, turnId: event.turnId as string },
      closing,
    );
    const at = closing?.trim() ? text.lastIndexOf(closing.trim()) : -1;
    const earlier =
      at < 0
        ? text
        : text.slice(0, at) + text.slice(at + closing!.trim().length);
    for (const target of MESSAGE_SEARCH_PROJECTIONS) {
      const indexed = this.cachedStatement(
        `SELECT 1 FROM ${target.projectionTable} WHERE event_id = ?`,
      ).get(event.eventId);
      const content = (indexed ? earlier : text).trim();
      if (content)
        this.projectMessageSearchEntry(
          event,
          { role: 'assistant', content },
          scope,
          target,
          indexed ? `${event.eventId}#earlier` : event.eventId,
        );
    }
  }

  /** Write the two message kinds search is allowed to expose. */
  private projectMessageSearchEntry(
    event: CanonicalRuntimeEvent,
    entry: { role: 'user' | 'assistant'; content: string },
    scope: { ownerUserId: string; tenantId: string | null },
    projection: MessageSearchProjection,
    ledgerId = event.eventId,
  ): void {
    const projected = this.cachedStatement(
      `INSERT OR IGNORE INTO ${projection.projectionTable}
          (event_id) VALUES (?)`,
    ).run(ledgerId) as { changes: number };
    if (projected.changes === 0) return;
    if (projection.cjkAware) {
      this.db
        .prepare(
          `INSERT INTO ${projection.table}
            (thread_id, event_id, turn_id, role, owner_scope_key, tenant_scope_key, cjk_terms, content, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.threadId,
          event.eventId,
          event.turnId ?? null,
          entry.role,
          messageOwnerScopeKey(scope.ownerUserId),
          scope.tenantId ? messageTenantScopeKey(scope.tenantId) : '',
          cjkSearchTerms(entry.content),
          entry.content,
          event.createdAt,
        );
      return;
    }
    this.db
      .prepare(
        `INSERT INTO ${projection.table}
          (thread_id, event_id, turn_id, role, owner_scope_key, tenant_scope_key, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.threadId,
        event.eventId,
        event.turnId ?? null,
        entry.role,
        messageOwnerScopeKey(scope.ownerUserId),
        scope.tenantId ? messageTenantScopeKey(scope.tenantId) : '',
        entry.content,
        event.createdAt,
      );
  }

  private refreshConversationHistoryQuarantine(threadId: string): void {
    const record = this.cachedStatement(
      `SELECT owner_user_id, agent_slug FROM orchestration_conversation_history
         WHERE thread_id = ?`,
    ).get(threadId) as
      | { owner_user_id: string | null; agent_slug: string | null }
      | undefined;
    if (!record) return;
    if (!record.owner_user_id || !record.agent_slug) {
      this.cachedStatement(
        `INSERT INTO orchestration_conversation_history_quarantine
            (thread_id, reason, recorded_at) VALUES (?, 'unbound', ?)
           ON CONFLICT(thread_id) DO UPDATE SET reason = 'unbound', recorded_at = excluded.recorded_at`,
      ).run(threadId, new Date().toISOString());
      return;
    }
    this.cachedStatement(
      'DELETE FROM orchestration_conversation_history_quarantine WHERE thread_id = ?',
    ).run(threadId);
  }

  private transitionNativeInvocationRun(input: {
    runId: string;
    ownerId: string;
    from: string[];
    to: 'running' | 'completed' | 'failed' | 'indeterminate';
    now: string;
    failureMessage?: string;
  }): { kind: 'applied' } | { kind: 'stale' } | { kind: 'unavailable' } {
    const terminal =
      input.to === 'completed' ||
      input.to === 'failed' ||
      input.to === 'indeterminate';
    const isExactDurableTransition = (
      row:
        | {
            state: string;
            updated_at: string;
            completed_at: string | null;
            failure_message: string | null;
          }
        | undefined,
    ) =>
      row?.state === input.to &&
      row.updated_at === input.now &&
      (input.to === 'running' || row.completed_at === input.now) &&
      (input.failureMessage === undefined ||
        row.failure_message === input.failureMessage);
    const applied = (): { kind: 'applied' } => {
      // The receipt is first proven durable and observable. Retention is
      // deliberately best-effort afterwards, so a clock-skewed terminal can
      // never make a successful transition report stale/unavailable.
      if (terminal) this.pruneNativeInvocationTerminals();
      return { kind: 'applied' };
    };
    try {
      const placeholders = input.from.map(() => '?').join(', ');
      this.db
        .prepare(
          `UPDATE native_invocation_runs
             SET state = ?, updated_at = ?,
                 completed_at = CASE WHEN ? IN ('completed', 'failed', 'indeterminate') THEN ? ELSE completed_at END,
                 terminal_sequence = CASE
                   WHEN ? IN ('completed', 'failed', 'indeterminate')
                     THEN (SELECT COALESCE(MAX(terminal_sequence), 0) + 1 FROM native_invocation_runs)
                   ELSE terminal_sequence
                 END,
                 failure_message = CASE WHEN ? IS NULL THEN failure_message ELSE ? END
           WHERE run_id = ? AND owner_id = ? AND state IN (${placeholders})`,
        )
        .run(
          input.to,
          input.now,
          input.to,
          input.now,
          input.to,
          input.failureMessage ?? null,
          input.failureMessage ?? null,
          input.runId,
          input.ownerId,
          ...input.from,
        );
      this.faults.nativeInvocationTransition?.();
      const row = this.db
        .prepare(
          `SELECT state, updated_at, completed_at, failure_message
             FROM native_invocation_runs WHERE run_id = ? AND owner_id = ?`,
        )
        .get(input.runId, input.ownerId) as
        | {
            state: string;
            updated_at: string;
            completed_at: string | null;
            failure_message: string | null;
          }
        | undefined;
      if (isExactDurableTransition(row)) return applied();
      return { kind: 'stale' };
    } catch {
      // Read back the exact durable intended fact: SQLite may throw after the
      // write committed, and callers must not downgrade a possible effect.
      try {
        const row = this.db
          .prepare(
            `SELECT state, updated_at, completed_at, failure_message
               FROM native_invocation_runs WHERE run_id = ? AND owner_id = ?`,
          )
          .get(input.runId, input.ownerId) as
          | {
              state: string;
              updated_at: string;
              completed_at: string | null;
              failure_message: string | null;
            }
          | undefined;
        if (isExactDurableTransition(row)) return applied();
        return { kind: 'stale' };
      } catch {
        return { kind: 'unavailable' };
      }
    }
  }

  private readNativeInvocationRun(runId: string): RunSummary | null {
    const row = this.db
      .prepare(
        `SELECT run_id, kind, source_id, state, started_at, updated_at, completed_at, failure_message
           FROM native_invocation_runs WHERE run_id = ?`,
      )
      .get(runId) as Record<string, unknown> | undefined;
    return row ? this.projectNativeInvocationRun(row) : null;
  }

  private listNativeInvocationRuns(): RunSummary[] {
    const activeRows = this.db
      .prepare(
        `SELECT run_id, kind, source_id, state, started_at, updated_at, completed_at, failure_message
           FROM native_invocation_runs
          WHERE state IN ('starting', 'running')
          ORDER BY started_at ASC, run_id ASC`,
      )
      .all() as Record<string, unknown>[];
    const terminalRows = this.db
      .prepare(
        `SELECT run_id, kind, source_id, state, started_at, updated_at, completed_at, failure_message
           FROM native_invocation_runs
          WHERE state IN ('completed', 'failed', 'indeterminate')
          ORDER BY terminal_sequence DESC, run_id DESC
          LIMIT ?`,
      )
      .all(NATIVE_INVOCATION_TERMINAL_RETENTION) as Record<string, unknown>[];
    return [...activeRows, ...terminalRows]
      .map((row) => this.projectNativeInvocationRun(row))
      .sort(
        (left, right) =>
          left.startedAt.localeCompare(right.startedAt) ||
          left.runId.localeCompare(right.runId),
      );
  }

  /** Bounded terminal history; active provider boundaries are never removed. */
  private pruneNativeInvocationTerminals(): void {
    try {
      this.db
        .prepare(
          `DELETE FROM native_invocation_runs
            WHERE run_id IN (
              SELECT run_id FROM native_invocation_runs
               WHERE state IN ('completed', 'failed', 'indeterminate')
               ORDER BY terminal_sequence DESC, run_id DESC
               LIMIT -1 OFFSET ?
            )`,
        )
        .run(NATIVE_INVOCATION_TERMINAL_RETENTION);
    } catch {
      // Retention must not change an already durable provider outcome.
    }
  }

  private readActiveNativeInvocationRuns(): Array<{
    runId: string;
    kind:
      | 'agent-invoke'
      | 'agent-invoke-stream'
      | 'global-invoke'
      | 'global-structure';
    sourceId?: string;
    state: 'starting' | 'running';
    ownerId: string;
    ownerPid: number;
    ownerBirth?: string;
    ownerIdentityKind: string;
    startedAt: string;
    updatedAt: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT run_id, kind, source_id, state, owner_id, owner_pid, owner_birth, owner_identity_kind, started_at, updated_at
           FROM native_invocation_runs WHERE state IN ('starting', 'running')`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      runId: row.run_id as string,
      kind: row.kind as
        | 'agent-invoke'
        | 'agent-invoke-stream'
        | 'global-invoke'
        | 'global-structure',
      ...(row.source_id ? { sourceId: row.source_id as string } : {}),
      state: row.state as 'starting' | 'running',
      ownerId: row.owner_id as string,
      ownerPid: row.owner_pid as number,
      ...(row.owner_birth ? { ownerBirth: row.owner_birth as string } : {}),
      ownerIdentityKind: row.owner_identity_kind as string,
      startedAt: row.started_at as string,
      updatedAt: row.updated_at as string,
    }));
  }

  private projectNativeInvocationRun(row: Record<string, unknown>): RunSummary {
    const state = row.state as string;
    const terminal =
      state === 'completed' || state === 'failed' || state === 'indeterminate';
    return {
      runId: row.run_id as string,
      providerId: 'native-invoke',
      source: 'invoke',
      ...(row.source_id ? { sourceId: row.source_id as string } : {}),
      status:
        state === 'starting'
          ? 'starting'
          : state === 'running'
            ? 'running'
            : state === 'completed'
              ? 'completed'
              : 'failed',
      startedAt: row.started_at as string,
      updatedAt: row.updated_at as string,
      ...(terminal ? { completedAt: row.completed_at as string } : {}),
      ...(state === 'completed'
        ? {}
        : {
            failureKind: state === 'indeterminate' ? 'unknown' : 'agent_error',
            ...(row.failure_message
              ? { failureMessage: row.failure_message as string }
              : {}),
          }),
      // A live starting owner may still cross the provider boundary. There is
      // no public exact retry capability for native invokes, so no projection
      // is ever safe to advertise as retryable.
      retryEligible: false,
      attempt: 1,
      metadata: {
        nativeInvocationKind: row.kind as string,
        nativeInvocationState: state,
      },
    };
  }

  get isClosed(): boolean {
    return this.storeClosed || this.messageSearchBackfillClosed;
  }

  onClosing(listener: () => void): () => void {
    if (this.isClosed) listener();
    else this.closingListeners.add(listener);
    return () => {
      this.closingListeners.delete(listener);
    };
  }

  close(): OperationalEventSubscriptionCloseOutcome {
    void this.sessionInventory?.close();
    this.messageSearchBackfillClosed = true;
    for (const listener of this.closingListeners) listener();
    this.closingListeners.clear();
    this.packageMcpAdmissionJournal?.closeAdmission();
    if (this.storeClosed) return { kind: 'closed' };
    if (
      this.isolatedTranscriptReads &&
      this.isolatedTranscriptReads.inspect().phase !== 'closed'
    ) {
      // close() synchronously fences admission. The retained handle and promise
      // own uncertain termination across this synchronous owner's pending result.
      if (!this.transcriptReadClose) {
        this.transcriptReadClose = this.isolatedTranscriptReads
          .close()
          .finally(() => {
            this.transcriptReadClose = undefined;
          });
      }
      const phase = this.isolatedTranscriptReads.inspect().phase;
      if (phase !== 'closed')
        return { kind: phase === 'incomplete' ? 'unavailable' : 'pending' };
    }
    let registryOutcome: OperationalEventSubscriptionCloseOutcome = {
      kind: 'closed',
    };
    for (const registry of this.operationalEventSubscriptionRegistries) {
      const outcome = registry.close();
      if (outcome.kind === 'unavailable') registryOutcome = outcome;
      else if (outcome.kind === 'pending' && registryOutcome.kind === 'closed')
        registryOutcome = outcome;
    }
    if (registryOutcome.kind !== 'closed') return registryOutcome;
    this.operationalEventSubscriptionRegistries.clear();
    for (const consumer of this.operationalEventConsumers) consumer.close();
    this.operationalEventConsumers.clear();
    for (const history of this.projectTaskRoomHistories) history.dispose();
    this.projectTaskRoomHistories.clear();
    for (const module of this.revisionEvidenceModules) module.close();
    this.revisionEvidenceModules.clear();
    releaseNativeInvocationOwner(this.recoveryLedgerOwner.id);
    releaseVoiceTurnOwner(this.recoveryLedgerOwner.id);
    releaseSessionTurnBoundaryOwner(this.recoveryLedgerOwner.id);
    releaseRecoveryLedgerOwner(this.recoveryLedgerOwner.id);
    void this.recoverySql?.close();
    this.cachedStatements.clear();
    this.db.close();
    this.storeClosed = true;
    return { kind: 'closed' };
  }

  private nextSequence(threadId: string): number {
    const row = this.cachedStatement(
      `SELECT COALESCE(MAX(sequence), 0) AS max_sequence
         FROM orchestration_events
         WHERE thread_id = ?`,
    ).get(threadId) as { max_sequence: number };
    return row.max_sequence + 1;
  }

  /**
   * Next value for the cross-thread `global_sequence` cursor (archive#1092).
   * The durable head survives physical deletion of tail events. The caller
   * advances it in the same savepoint as a successful insert; an ignored
   * insert or rollback leaves it unchanged.
   */
  private nextGlobalSequence(): number {
    const row = this.cachedStatement(
      `SELECT high_water AS max_sequence
         FROM orchestration_stream_identity WHERE singleton = 1`,
    ).get() as { max_sequence: number };
    return row.max_sequence + 1;
  }
}

/**
 * Freezes a cached projection row and everything it holds (#4992). The cache
 * hands the same objects to every later read, so a caller that mutated one
 * would change another request's answer; frozen, it fails where it writes.
 */
function deepFreezeEvent(event: PersistedRuntimeEvent): PersistedRuntimeEvent {
  const pending: object[] = [event];
  const seen = new Set<object>();
  while (pending.length > 0) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    Object.freeze(value);
    for (const child of Object.values(value))
      if (child !== null && typeof child === 'object') pending.push(child);
  }
  return event;
}

function parsePersistedTenantExecutionContext(value: unknown) {
  if (typeof value !== 'string' || value.length > 256) return undefined;
  try {
    return parseTenantExecutionContext(JSON.parse(value));
  } catch {
    return undefined;
  }
}

function parseMessageSearchEvent(
  value: string,
): Record<string, unknown> | undefined {
  try {
    const event = JSON.parse(value) as unknown;
    return event && typeof event === 'object' && !Array.isArray(event)
      ? (event as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function parseHistoryEvent(
  value: string,
):
  | { method?: string; metadata?: Record<string, unknown>; prompt?: unknown }
  | undefined {
  try {
    const event = JSON.parse(value) as {
      method?: unknown;
      metadata?: unknown;
      prompt?: unknown;
    };
    if (
      typeof event.method !== 'string' ||
      (event.metadata !== undefined &&
        (typeof event.metadata !== 'object' || Array.isArray(event.metadata)))
    ) {
      return undefined;
    }
    return {
      method: event.method,
      ...(event.metadata
        ? { metadata: event.metadata as Record<string, unknown> }
        : {}),
      ...(event.prompt !== undefined ? { prompt: event.prompt } : {}),
    };
  } catch {
    // A malformed persisted event cannot establish history ownership.
  }
  return undefined;
}

function mapPersistedSessionRow(row: any): ProviderSession {
  const tenantExecutionContext = parsePersistedTenantExecutionContext(
    row.tenant_execution_context,
  );
  return {
    provider: row.provider,
    threadId: row.thread_id,
    status: row.status,
    model: row.model ?? undefined,
    ...(row.cwd ? { cwd: row.cwd } : {}),
    resumeCursor: row.resume_cursor ? JSON.parse(row.resume_cursor) : undefined,
    controlMode: row.control_mode ?? 'station-owned',
    ...(row.attached_source
      ? { attachedSource: JSON.parse(row.attached_source) }
      : {}),
    ...(row.continuation_source_thread_id
      ? { continuationSourceThreadId: row.continuation_source_thread_id }
      : {}),
    ...(row.adoption_idempotency_key
      ? { adoptionIdempotencyKey: row.adoption_idempotency_key }
      : {}),
    ...(row.persist_session === 1
      ? { persistSession: true }
      : row.persist_session === -1
        ? { persistSession: false }
        : {}),
    ...(row.ephemeral === 1 ? { ephemeral: true as const } : {}),
    ...(tenantExecutionContext ? { tenantExecutionContext } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The `terminal-outcomes/v1` allowlist projection. It copies only the class,
 * engine family, Station-observed time and opaque identities; the payload's
 * message, details, tool data and paths are never read into the fact.
 */
function usageTerminalFact(event: PersistedRuntimeEvent): UsageTerminalFact {
  const payload = event.payload as { retriable?: unknown };
  const outcome = canonicalTerminalOutcome({
    method: event.method,
    ...(event.turnId ? { turnId: event.turnId } : {}),
    provider: event.provider,
    ...(typeof payload.retriable === 'boolean'
      ? { retriable: payload.retriable }
      : {}),
  });
  if (!outcome || !event.observedAt)
    throw new Error('Invalid usage export terminal');
  return {
    outcome,
    engine: terminalEngineFamily(event.provider),
    observedAt: event.observedAt,
    eventId: event.id,
    threadId: event.threadId,
    ...(event.turnId ? { turnId: event.turnId } : {}),
  };
}

const CLAUDE_NOTICE_END_TAG = '</task-notification>';
const CLAUDE_MONITOR_NOTIFICATION_FOOTER =
  "If this event is something the user would act on now, send a PushNotification. Routine or benign output doesn't need one.";

function hasLegacyClaudeNoticeShape(prompt: unknown): boolean {
  if (typeof prompt !== 'string') return false;
  const text = prompt.trim();
  const end = CLAUDE_NOTICE_END_TAG;
  if (!text.endsWith(end) || text.slice(0, -end.length).includes(end))
    return false;
  if (hasLegacyClaudeStatusNoticeHeader(text)) return true;
  const monitorLines = text.split(/\r?\n/);
  if (monitorLines.at(-2) === CLAUDE_MONITOR_NOTIFICATION_FOOTER)
    monitorLines.splice(-2, 1);
  return /^<task-notification>\r?\n<task-id>[ \t]*[^\s<][^<\r\n]*<\/task-id>\r?\n<summary>[ \t]*[^\s<][^<\r\n]*<\/summary>\r?\n<event>[ \t]*[^\s<][^<\r\n]*<\/event>\r?\n<\/task-notification>$/.test(
    monitorLines.join('\n'),
  );
}

function hasLegacyClaudeStatusNoticeHeader(text: string): boolean {
  return /^<task-notification>\r?\n<task-id>[^<\r\n]+<\/task-id>\r?\n(?:<tool-use-id>[^<\r\n]*<\/tool-use-id>\r?\n)?(?:<output-file>[^<\r\n]*<\/output-file>\r?\n)?<status>[^<\r\n]+<\/status>\r?\n<summary>[\s\S]*?<\/summary>\r?\n/.test(
    text,
  );
}

interface CommandReceiptRow {
  command_id: string;
  thread_id: string;
  command_type: OrchestrationCommandReceipt['commandType'];
  status: OrchestrationCommandReceipt['status'];
  created_at: string;
  client_origin: string | null;
}

/**
 * The one source-terminal rule (#3563): shutdown asked to cancel the intent,
 * or its source turn has a durable terminal event. The startup repair and the
 * fire-time fence both use it, so they cannot disagree about an intent.
 */
const RECOVERY_SOURCE_TERMINATED = `(
  intent.shutdown_cancel_requested_at IS NOT NULL
  OR EXISTS (
    SELECT 1 FROM orchestration_events AS event
    WHERE event.thread_id = intent.thread_id
      AND event.turn_id = intent.source_turn_id
      AND event.method IN ('turn.aborted', 'turn.failed')
  )
)`;

function credentialApplicationTransition(result: {
  changes: number | bigint;
}): { kind: 'applied' } | { kind: 'stale' } {
  return Number(result.changes) === 1 ? { kind: 'applied' } : { kind: 'stale' };
}

interface RecoveryIntentRow {
  fingerprint: string;
  thread_id: string;
  provider: string;
  source_event_id: string;
  source_turn_id: string;
  failure_kind: ConnectionRecoveryIntent['failureKind'];
  scope: ConnectionRecoveryIntent['scope'];
  decision: ConnectionRecoveryIntent['decision'];
  due_at: string | null;
  attempts: number;
  max_attempts: number;
  outcome: ConnectionRecoveryIntent['outcome'];
  dispatch_attempt_id: string | null;
  recovery_correlation_id: string | null;
  dispatch_settlement: 'prepared' | 'accepted' | null;
  dispatch_kind: 'due' | 'profile' | null;
  resumed_turn_id: string | null;
  /** Absent from rows selected before #3157's column existed. */
  outcome_reason?: ConnectionRecoveryOutcomeReason | null;
  usage_limit?: number | null;
  created_at: string;
  updated_at: string;
}

function mapRecoveryIntentRow(
  row: RecoveryIntentRow,
): ConnectionRecoveryIntent {
  return {
    fingerprint: row.fingerprint,
    threadId: row.thread_id,
    provider: row.provider,
    sourceEventId: row.source_event_id,
    sourceTurnId: row.source_turn_id,
    failureKind: row.failure_kind,
    scope: row.scope,
    decision: row.decision,
    ...(row.due_at ? { dueAt: row.due_at } : {}),
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    outcome: row.outcome,
    ...(row.dispatch_attempt_id
      ? { dispatchAttemptId: row.dispatch_attempt_id }
      : {}),
    ...(row.recovery_correlation_id
      ? { recoveryCorrelationId: row.recovery_correlation_id }
      : {}),
    ...(row.dispatch_settlement
      ? { dispatchSettlement: row.dispatch_settlement }
      : {}),
    ...(row.dispatch_kind ? { dispatchKind: row.dispatch_kind } : {}),
    ...(row.resumed_turn_id ? { resumedTurnId: row.resumed_turn_id } : {}),
    ...(row.outcome_reason ? { outcomeReason: row.outcome_reason } : {}),
    ...(row.usage_limit === 1 ? { usageLimit: true as const } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCommandReceiptRow(
  row: CommandReceiptRow,
): OrchestrationCommandReceipt {
  const clientOrigin = row.client_origin
    ? JSON.parse(row.client_origin)
    : undefined;
  if (clientOrigin !== undefined && !isClientOrigin(clientOrigin)) {
    throw new Error('Invalid persisted command receipt client origin');
  }
  return {
    commandId: row.command_id,
    threadId: row.thread_id,
    commandType: row.command_type,
    status: row.status,
    createdAt: row.created_at,
    ...(clientOrigin ? { clientOrigin } : {}),
  };
}

function parseJsonOrUndefined(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/**
 * The event as it is stored: its origin in the shape every Station version
 * reads (`storableClientOrigin`), with what that took off kept in metadata
 * under {@link CLIENT_ORIGIN_STANDING_METADATA_KEY}.
 */
function storableEvent(event: CanonicalRuntimeEvent): CanonicalRuntimeEvent {
  const origin = (event as { clientOrigin?: unknown }).clientOrigin;
  if (!isClientOrigin(origin)) return event;
  const stored = storableClientOrigin(origin);
  if (!stored.standing) return event;
  const metadata = (event as { metadata?: Record<string, unknown> }).metadata;
  return {
    ...event,
    clientOrigin: stored.origin,
    metadata: {
      ...(metadata ?? {}),
      [CLIENT_ORIGIN_STANDING_METADATA_KEY]: stored.standing,
    },
  } as CanonicalRuntimeEvent;
}
