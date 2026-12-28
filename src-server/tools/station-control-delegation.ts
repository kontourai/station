import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve as resolveFilesystemPath } from 'node:path';
import type { AgentDelegationContext } from '@kontourai/station-contracts/agent';
import {
  type AgentId,
  agentId,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import type { AttentionRequestReference } from '@kontourai/station-contracts/attention';
import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import {
  AGENT_PROFILE_CAPABILITIES,
  type AgentProfileCapability,
} from '@kontourai/station-contracts/enriched-agent';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  type PeerStationReadiness,
  STATION_CONNECTION_REFUSED_CODE,
  STATION_READINESS_STATUSES,
  stationReadinessIsReady,
  stationReadinessReason,
} from '@kontourai/station-contracts/environment-security';
import {
  type ExecutionConfinementRecord,
  STATION_CONFINEMENT_RECORD_METADATA_KEY,
} from '@kontourai/station-contracts/execution-confinement';
import {
  EXECUTION_PREPARATION_PROTOCOL,
  isFullGitCommit,
  parseVerifiedWorkspaceRevision,
  verifiedWorkspaceRevisionFromReceipt,
} from '@kontourai/station-contracts/execution-preparation';
import type {
  EnvironmentRef,
  ExecutionModelRequest,
  ExecutionResolutionReceipt,
  ExecutionTarget,
  ResolvedWorkspaceTarget,
  WorkspaceTarget,
} from '@kontourai/station-contracts/execution-target';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import {
  type AllowedApprovalDecision,
  approvalChoicesOutsideOwnerChat,
  readAllowedApprovalDecisions,
} from '@kontourai/station-contracts/input-request';
import type { StagedConversationHandoff } from '@kontourai/station-contracts/orchestration';
import {
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  type ForegroundMessageIndeterminate,
  type InterruptTurnResult,
  normalizeRequestAnswerability,
  type RequestAnswerability,
} from '@kontourai/station-contracts/orchestration';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import {
  type ApprovalMode,
  type CapabilityDeliveryCapability,
  type CapabilityUndeliveredReason,
  type DelegationProvenance,
  type EngineId,
  FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY,
  PORTABLE_EXECUTION_CONSENT_METADATA_KEY,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  SESSION_VISIBILITY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
} from '@kontourai/station-contracts/provider';
import { engineStartupFailureGuidance } from '@kontourai/station-contracts/provider-failure';
import { isRuntimeEventContentRef } from '@kontourai/station-contracts/runtime-event-content';
import {
  type CanonicalRuntimeEventBase,
  describeAcpTurnStopFailure,
  isDeferredRetriableTurnError,
  isProviderTriggeredTurn,
  PROVIDER_TURN_TRIGGER,
  type TokenUsageUpdatedEvent,
  type TurnDispatchOrigin,
} from '@kontourai/station-contracts/runtime-events';
import {
  isSessionLifecycleState,
  isSessionLifecycleStateAtRest,
  isSessionTransitionReason,
  sessionLifecycleOutcome,
} from '@kontourai/station-contracts/session-lifecycle';
import {
  parseStationMachineFacts,
  type StationMachineFacts,
} from '@kontourai/station-contracts/system-status';
import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import {
  type AgentConnectionView,
  type ConnectionConfig,
  connectionMayTryAgain,
  describeConnectionBlockers,
  type ModelOption,
} from '@kontourai/station-contracts/tool';
import {
  PARALLEL_WRITER_REFUSED_CODE,
  type ParallelWriterDecision,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  type ApprovalDecision,
  fetchApprovalContentBinding,
  getAgent,
  getOrchestrationSession,
  getOrchestrationSessionEventPage,
  getProject,
  interruptTurn,
  listOrchestrationSessions,
  respondToRequest,
  StationHttpError,
  StationRequestTimeoutError,
} from '@kontourai/station-sdk/client';
import { DelegationFileRefusal } from '@kontourai/station-shared/delegation-files';
import { type ToolApprovalChoiceLimits } from '@kontourai/station-shared/tool-request-preview';
import { codexDelegatedGitPlan } from '../providers/adapters/codex-confinement.js';
import {
  ACP_UNKNOWN_FAILURE_GUIDANCE,
  delegatedRuntimeFailureGuidance,
  nativeUsageLimitReason,
} from '../providers/delegated-runtime-failure.js';
import { PROVIDER_PROVEN_FINISH_REASONS } from '../providers/finish-reason-authority.js';
import {
  formatProviderQuotaEventText,
  formatProviderQuotaReasonDetail,
  PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE,
  providerQuotaFactsFromDetails,
} from '../providers/provider-plan-quota.js';
import { isHostedTenantExecutionRequired } from '../runtime/bootstrap/runtime-tenant-context.js';
import type { FullAccessGrant } from '../security/coding-authority.js';
import { WORKING_DIRECTORY_NOT_GRANTED_CODE } from '../security/coding-authority.js';
import { readConfinementRecord } from '../security/confinement/confinement-provider.js';
import {
  type DelegationGrant,
  type DelegationLaunch,
  isHighRiskDelegationGitPath,
  selectDelegationGrant,
  type VerifiedDelegationGrantParent,
} from '../security/confinement/delegation-grants.js';
import { managedEngineRefusalFor } from '../security/managed-engine-limits.js';
import { legacyWorktreeContinuationRefusal } from '../services/execution-target/continuation-workspace-error.js';
import {
  assertPreparationRequirementSupported,
  verifyPreparedCheckout,
} from '../services/execution-target/execution-preparation.js';
import {
  createConversationHandoffIntent,
  executeForegroundMessage as executeResolvedForegroundMessage,
  type ForegroundMessageContext,
  type ForegroundMessageHandle,
  ForegroundMessageIndeterminateError,
  type ForegroundMessageInput,
  ForegroundMessageTurnIdentityUnavailableError,
  provisionProjectWorktree,
} from '../services/execution-target/execution-target-execution.js';
import {
  agentExecutionBindingMetadata,
  type EnvironmentAccess,
  type ExecutionTargetAgentView,
  matchVerifiedRemoteProjectPath,
  resolveExecutionTarget,
} from '../services/execution-target/execution-target-resolver.js';
import { sameOwner } from '../services/identity/operator-owner.js';
import {
  CreateRequestConflictError,
  isCreateRequestHandle,
  markCreateRequestStarting,
  recordCreateRequestStartResult,
  reservedParallelWriterIsolation,
  reserveParallelWriterIsolation,
  runDelegationCreate,
} from '../services/orchestration/create-request-claims.js';
import {
  DelegationAttemptCapacityError,
  DelegationAttemptClaimStore,
  DelegationAttemptConflictError,
  DelegationAttemptExistsError,
  DelegationAttemptPendingError,
  delegationAttemptClaimKey,
  delegationAttemptIntentDigest,
  isRunnerAdmissionRefusal,
} from '../services/orchestration/delegation-attempt-claim-store.js';
import {
  type DelegationStagedFiles,
  materializeDelegationFiles,
} from '../services/orchestration/delegation-files.js';
import {
  assertInheritedDelegationToolPolicy,
  captureInheritedDelegationToolContext,
} from '../services/orchestration/delegation-tool-policy.js';
import {
  DISPATCH_CANONICAL_CWD_METADATA_KEY,
  type DispatchCwdAdmission,
  DispatchCwdRefusedError,
} from '../services/orchestration/dispatch-cwd-admission.js';
import { captureExecutionWorkspaceBinding } from '../services/orchestration/execution-workspace-binding.js';
import {
  type ForegroundInvocationAdmission,
  ForegroundInvocationUnavailableError,
} from '../services/orchestration/foreground-invocation-admission.js';
import type {
  OrchestrationService,
  PeerReportedPendingRequest,
} from '../services/orchestration/orchestration-service.js';
import type {
  PeerAttemptObservation,
  PeerDispatchAttempt,
  PeerDispatchReservation,
} from '../services/orchestration/peer-delegation-recovery.js';
import {
  type PresentableOpenRequest,
  presentOpenRequest,
} from '../services/orchestration/request-presentation.js';
import type { StartOwnerAttribution } from '../services/orchestration/session-owner-attribution.js';
import { SessionStartIndeterminateError } from '../services/orchestration/session-turn-boundary-binding.js';
import { SomebodyElsesPartError } from '../services/orchestration/somebody-elses-part.js';
import { snapshotTurnSubmissionFields } from '../services/orchestration/turn-submission-digest.js';
import {
  type PortableExecutionConsentIdentity,
  portableConsentOfStartedMetadata,
  RECEIVER_EXECUTION_REFUSAL_COPY,
  type ReceiverExecutionAdmission,
  ReceiverExecutionRefusal,
  receiverAdmittedCwd,
} from '../services/projects/project-contribution-service.js';
import type { TaskDispatchAgentStart } from '../services/projects/task-dispatcher.js';
import type { TaskRoomInvocationAdmission } from '../services/projects/task-room-work-module.js';
import {
  WorktreeBaseRefError,
  WorktreeProvisioningService,
  WorktreeUnavailableError,
} from '../services/projects/worktree-provisioning-service.js';
import {
  AMBIGUOUS_SSH_DESTINATION,
  fetchRemoteStation,
  isRemoteStationTarget,
  peerGrantBinding,
  type RemoteStationForwarder,
  RemoteStationPeerRequiredError,
  RemoteStationTimeoutError,
} from '../services/remote-stations/remote-station-forwarder.js';
import {
  delegatedTaskFollowUps,
  delegatedTaskInterrupts,
  delegatedTaskRequestResponses,
  delegatedTasks,
} from '../telemetry/metrics.js';
import {
  controlRequestOptions,
  LocalStationRefusal,
  resolveControlApiBase,
} from './station-control-shared.js';

interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  outcome?: unknown;
  receipt?: unknown;
  receiptStatus?: unknown;
  session?: unknown;
}

/**
 * #2708: read the selected Station through an SDK fetcher that keeps a
 * refusal's `code`, and rethrow its words only. A route that finds a typed
 * `code` on an error relays it as its own (the delegate route's
 * `delegationRefusal` and receiver-refusal mapping), and a peer can send any
 * string. So only THIS Station's refusal keeps its code, and only as a
 * `LocalStationRefusal` cause; a peer's code is dropped.
 *
 * #2377 C2b review: another Station's failure is rewritten by
 * `anotherStationFailure` (its words dropped, its timeout reported as this
 * Station's). This Station's own non-refusal failures pass through.
 */
export async function readRelayingLocalRefusal<T>(
  target: SelectedStation,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (target.kind !== 'current') throw anotherStationFailure(target, error);
    if (!(error instanceof StationHttpError)) throw error;
    const cause = error.code
      ? new LocalStationRefusal(error.code, error.message)
      : undefined;
    throw new Error(error.message, cause ? { cause } : undefined);
  }
}

type SelectedStation = {
  readonly kind: string;
  readonly requestOptions?: { readonly timeoutMs?: number };
};

/**
 * An SDK call to the selected Station. This Station's own answer is left as
 * the SDK raised it; another Station's failure is rewritten
 * (`anotherStationFailure`).
 */
async function readSelectedStation<T>(
  target: SelectedStation,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw target.kind === 'current'
      ? error
      : anotherStationFailure(target, error);
  }
}

/**
 * #2377 C2b review: what another Station's failed SDK call becomes. Its words
 * never reach the caller (they would reach an agent's tool result): its HTTP
 * refusal becomes this Station's fixed copy with the status. A call that
 * outlived the target's bound (the SDK deadline the forwarder set,
 * `requestOptions.timeoutMs`) arrives as the SDK's
 * `StationRequestTimeoutError`, whether the deadline fired before the
 * headers or while the body was read, and is reported as this Station's
 * timeout, keeping the SDK's `mutation` fact: a command (respond,
 * interrupt) whose answer never finished arriving may still have been
 * applied, and the caller is told so. Any other failure passes through.
 */
function anotherStationFailure(
  target: SelectedStation,
  error: unknown,
): unknown {
  const timeoutMs = target.requestOptions?.timeoutMs;
  if (timeoutMs !== undefined && error instanceof StationRequestTimeoutError) {
    const timeout = new RemoteStationTimeoutError(
      timeoutMs,
      error.mutation === true,
    );
    return new Error(timeout.message, { cause: timeout });
  }
  if (error instanceof StationHttpError)
    return new Error(
      `The selected Station refused the request (HTTP ${error.status})`,
    );
  return error;
}

/**
 * The selected Station's Agent, its refusal rethrown as words only
 * (`readRelayingLocalRefusal`, #2708). Today only the current Station is read
 * here: a peer target forwards before resolution.
 */
function readTargetAgent(
  access: EnvironmentAccess,
  id: AgentId,
): Promise<ExecutionTargetAgentView> {
  return readRelayingLocalRefusal(
    access,
    async () =>
      (await getAgent(
        access.apiBase,
        id,
        access.requestOptions,
      )) as ExecutionTargetAgentView,
  );
}

/**
 * A local execution view uses the same binding owner as engine admission.
 * The Project read's refusal is rethrown as words only, like the Agent's.
 */
async function readExecutionProject(
  access: EnvironmentAccess,
  slug: string,
  orchestrationService: OrchestrationService,
) {
  const project = (await readRelayingLocalRefusal(access, () =>
    getProject(access.apiBase, slug, access.requestOptions),
  )) as
    | {
        workingDirectory?: string;
        defaultWorkspaceIsolation?: 'shared' | 'worktree';
      }
    | undefined;
  if (
    !project ||
    access.kind !== 'current' ||
    !orchestrationService.resolveProjectSessionDirectory
  )
    return project;
  return {
    ...project,
    workingDirectory:
      await orchestrationService.resolveProjectSessionDirectory(slug),
  };
}

interface StationHandshake {
  environmentId: string;
  capabilities?: {
    portableExecutionOffers?: boolean;
    delegationAttemptClaims?: boolean;
    delegationAttemptSettlement?: boolean;
    executionPreparation?: boolean;
    delegatedInputAnswers?: boolean;
  };
}

interface SshEnvironmentView {
  profile: {
    id: string;
    name: string;
    environmentId: string | null;
    remoteHome: string | null;
    verifiedProjectPath: string | null;
  };
  state: {
    phase: string;
    localUrl?: string;
    action?: string;
    machine?: unknown;
  };
}

/**
 * archive#1123: `'peer'` is a directly-reachable Station this
 * process has an outbound bearer credential for (`PeerCredentialStore`),
 * resolved alongside — never in place of — the SSH tunnel path. A `'peer'`
 * target's `requestOptions` always carries an `Authorization: Bearer`
 * header — that is the entire point of this kind existing.
 *
 * archive#1123: a `'ssh'` target's `requestOptions` now ALSO carries
 * that same `Authorization: Bearer` header when a peer credential happens to
 * be provisioned for the same `environmentId` — see `RemoteStationForwarder`
 * (#2377 C2b; it replaced this module's `connectSshTarget`). This
 * is what lets SSH-tunneled peers satisfy the credential requirement in
 * `runtime-http.ts`. `requestOptions` stays unset for an `'ssh'` target with
 * no peer credential provisioned, so protected requests fail loudly with the
 * remote runtime's `401 authentication_required` rather than receiving an
 * address-derived exception.
 */
/**
 * The request options a target's calls carry. `timeoutMs` is set only on a
 * target the remote forwarder minted (another Station): the SDK fetchers
 * read it as their deadline and `stationFetch` refuses a request to another
 * Station without it. A request to this Station carries none, so a tool's
 * call waits for the route, which owns the peer timeout.
 */
type RemoteRequestOptions = {
  headers: Record<string, string>;
  timeoutMs?: number;
};

interface DelegationTarget {
  peerUpdatedAt?: number;
  apiBase: string;
  environmentId: string;
  environmentName: string;
  kind: 'current' | 'ssh' | 'peer';
  projectPath?: string;
  remoteHome?: string;
  /**
   * Widened from `ReturnType<typeof controlRequestOptions>` (which is only
   * the internal-token header pair) so a `'peer'` target can carry an
   * `Authorization: Bearer` header instead — every caller already treats
   * this as an opaque `{ headers }` bag passed straight to
   * `@kontourai/station-sdk/client` fetchers.
   */
  requestOptions?: RemoteRequestOptions;
  /**
   * #2377 slice C2b: set only on a `current` target a tool resolved for a
   * saved Environment. The call goes to this Station's own route, naming
   * this Environment, and the route forwards it (see `resolveTarget`).
   */
  relayEnvironmentId?: string;
}

interface DelegationEnvironmentSelection {
  environmentId?: string;
  projectSlug?: string;
  projectPath?: string;
}

export interface DelegateTaskInput {
  expectedPeerUpdatedAt?: number;
  /** Reserved by the server's group owner for exactly one initial dispatch. */
  sessionGroupAdmission?: import('../services/orchestration/cli-session-group.js').CliSessionGroupDispatchAdmission;
  appearanceProposal?: boolean;
  /** Server callbacks bound by the owning dispatch route. */
  onLocalStartPending?: (
    handle: Pick<
      DelegatedTaskHandle,
      'conversationId' | 'taskId' | 'environment' | 'target'
    >,
  ) => void;
  onLocalStartRefused?: (sessionId: string, reason: string) => void;
  /** Composed from the verified parent at the local route. */
  delegatedAppearance?: { ownerId: string; parentSessionId: string };
  delegationGrantParent?: VerifiedDelegationGrantParent;
  /** Server-only current-host staging authority, composed by the authenticated route. */
  stagedFiles?: DelegationStagedFiles;
  prompt: string;
  clientTurnId?: string;
  createRequestIntent?: unknown;
  createRequestCallerSessionId?: string;
  /** Route-owned human message, before appending the Task brief. */
  title?: string;
  target: ExecutionTarget;
  sessionId?: string;
  /** Task-owned authority checked inside provider start/turn effects; never public JSON. */
  taskRoomInvocationAdmission?: TaskRoomInvocationAdmission;
  /** Runtime-resolved Task assets; never accepted as public inline bytes. */
  taskRoomAttachments?: ChatAttachmentInput[];
  parentTaskId?: string;
  delegation?: AgentDelegationContext;
  /** #3323: see `AuthorityBearingForegroundMessageInput.delegationProvenance`. */
  delegationProvenance?: DelegationProvenance;
  /** #2601: see `AuthorityBearingForegroundMessageInput.delegationAttestation`. */
  delegationAttestation?: string;
  /** #2601: see `AuthorityBearingForegroundMessageInput.stationControlToolCall`. */
  stationControlToolCall?: true;
  userId?: string;
  /** Station #90 lane D (B2): route-set only; see session-owner-attribution.ts. */
  ownerAttribution?: StartOwnerAttribution;
  /**
   * #2493: route-set only, like `ownerAttribution`: the request's proof that
   * the session this starts may run `host`. Absent (the agent tool, every
   * in-process caller) starts it confined to its workspace.
   */
  fullAccessGrant?: FullAccessGrant | null;
  /**
   * #2873: route-set only: the dispatch route's scope decision for the
   * folder this task starts in, run again where its engine is spawned.
   */
  dispatchCwdAdmission?: DispatchCwdAdmission;
  /** Trusted request authority supplied only by runtime composition. */
  readAuthority?: SessionReadAuthority;
  /** Resolved at the authenticated request seam; never accepted as tool input. */
  clientOrigin?: ClientOrigin;
  /** Resolved alongside clientOrigin when an authenticated actor exists. */
  principal?: PrincipalRef;
  /**
   * #484 phase A: the receiver-owned admission for a `project-portable`
   * workspace intent, composed ONLY by the receiving runtime after the
   * request's credential was verified (it is unreachable from public JSON —
   * the route schema strips it). Required on the RECEIVING Station whenever
   * it executes a `project-portable` workspace locally; a forwarding sender
   * never holds one. Its `recheck` is awaited before the session start and
   * again before the turn dispatch, and is additionally threaded into the
   * service internal options so the provider-effect path rechecks it
   * adjacent to the actual adapter invocation — a withdrawn offer or lost
   * binding refuses at the effect seam rather than at the door only.
   */
  receiverAdmission?: ReceiverExecutionAdmission;
  /**
   * #484 controller/receiver split: server-only callable that mints the
   * receiver admission above, bound by the HTTP route to the CURRENT
   * request's credential BEFORE any await (never public JSON — a function
   * cannot cross it). Invoked ONLY when THIS Station is the actual local
   * executor (the single `resolveTarget` below resolved `current`); a
   * forwarding controller never invokes it, so a controller needs no local
   * offer or association for a saved receiver's intent.
   */
  authorizeReceiverExecution?: (workspace: {
    portableProjectId: string;
    resourceId: string;
  }) => Promise<ReceiverExecutionAdmission>;
  /**
   * #484 no-onward-hop: the server-resolved paired-device kind for the
   * inbound credential (`device` vs `delegation`), composed by the runtime
   * from the verified credential's device record — never body, userId, or
   * metadata. `delegation` marks an enrolled peer host; absent on every
   * non-device caller (operator, internal) and on ordinary devices.
   */
  inboundDeviceKind?: 'device' | 'delegation';
  /** Trusted request closure; never accepted from public JSON. */
  isRequestAuthorityCurrent?: () => boolean;
  /**
   * #485 receiver request-claim slice: the caller's OPT-IN attempt
   * correlation id, validated at the route seam (closed charset/bounds) and
   * forwarded in the portable peer body ONLY when the receiving capability
   * is advertised. Present, not authorization: the receiver keys its
   * durable claim by the VERIFIED caller grant, never by this field alone.
   */
  delegationAttemptId?: string;
  /**
   * #485: the verified delegation-kind device grant behind the CURRENT
   * request (`resolveInboundDelegationDeviceForRequest`, server-derived).
   * Present only when this request could claim at THIS Station; a
   * forwarding controller never holds one for its caller. `attemptId`
   * without this composition refuses on the receiver-local path — a claim
   * is never keyed by body/user labels.
   */
  delegationAttemptCaller?: { readonly deviceId: string };
  /**
   * #485: the receiver's durable attempt-claim owner, composed once by the
   * runtime. Absent (unwired runtime) plus an attempt id refuses rather
   * than silently executing unclaimed.
   */
  delegationAttemptClaimStore?: DelegationAttemptClaimStore;
  peerAttemptRecovery?: PeerDispatchReservation & {
    /** Read from the sender's store for this owner, parent and request key. */
    readonly existingAttempt?: PeerDispatchAttempt;
  };
}

type AuthorityBearingForegroundMessageInput = ForegroundMessageInput & {
  taskRoomInvocationAdmission?: TaskRoomInvocationAdmission;
  /** Trusted request authority supplied only by runtime composition. */
  readAuthority?: SessionReadAuthority;
  /**
   * Fresh portable admission for a follow-up turn, threaded by
   * `continueDelegatedTask` after minting on the executing receiver.
   * Server-only; scoped to the executing thread in the closures below.
   */
  receiverAdmission?: ReceiverExecutionAdmission;
  /**
   * #2601: Station's own engine's attestation for `delegation`
   * (`delegation-attestation.ts`). Forwarded only to THIS Station's route,
   * which verifies it; another Station holds a different key.
   */
  delegationAttestation?: string;
  /**
   * #2601: set only by the station-control tools themselves. Their
   * `delegation` is a model's claim, settled by `delegationToForward` before
   * any forward; a Station route's own call already carries the context its
   * `resolveRequestDelegation` settled, and forwards it as it is.
   */
  stationControlToolCall?: true;
  /**
   * #3323: set only by a dispatch route, beside the `delegation` its
   * `resolveRequestDelegation` settled: how Station came by that context.
   * The start stamps it (`DELEGATION_PROVENANCE_METADATA_KEY`) after the
   * reserved-key strip. Never forwarded to another Station, which judges its
   * own request.
   */
  delegationProvenance?: DelegationProvenance;
};

/**
 * How a `projectSlug` came to name the project the work lands in
 * (archive#1463 — see `resolveProject`'s docblock for the full reasoning).
 *
 * - `local` — the target is this Station, so the slug IS the local identity.
 * - `directory-corroborated` — a remote target whose project working
 *   directory is BYTE-EQUAL to the operator-verified project path for that
 *   environment.
 * - `unverified-cross-machine` — a remote target matched by project *name*
 *   only. Slugs are locally generated, so this is a name collision away from
 *   landing the work in a different project than the caller meant. It is
 *   recorded rather than assumed correct, and it is not identity.
 *
 * archive#1463 fix round — two corrections to the first cut, which called
 * this `path-verified` and treated it as reason to record NOTHING:
 *
 * 1. SSH resolution (`connectSshTarget` then; `RemoteStationForwarder`
 *    since #2377 C2b) throws unless `profile.verifiedProjectPath` exists,
 *    so every SSH delegation arrived here with a `projectPath` and every SSH
 *    delegation was therefore "verified". The disclosure archive#1463 exists to
 *    make only ever fired for peer targets — the entire SSH population, the
 *    one that is cross-machine by construction, was exempted from it.
 * 2. The corroboration is weaker than "verified" claims. It proves a
 *    DIRECTORY, not a project: archive#1462 is the standing proof that two projects
 *    can be configured on one directory, so the remote `getProject(slug)`
 *    may have returned either of them, and the session then runs under a
 *    project scope the caller could not verify. The project paths are remote
 *    values, so local realpath, filesystem probes, and case-folding cannot
 *    establish their identity. Instead, SSH verification captures the remote
 *    home and the shared comparator expands `~/` there before comparing
 *    normalized POSIX strings exactly. A missing legacy `remoteHome` fails
 *    closed; reported symlink aliases intentionally remain mismatches.
 *
 * So: corroboration is now byte-equality only, it is named for what it
 * proves, and it is RECORDED rather than treated as silence. All three
 * values are stamped (archive#189's idiom), so an absent value means
 * "recorded before this branch" and nothing else.
 */
export type DelegationProjectSlugJoin =
  | 'local'
  | 'directory-corroborated'
  | 'unverified-cross-machine';

interface ResolvedDelegationProject {
  slug?: string;
  path: string;
  slugJoin?: DelegationProjectSlugJoin;
}

export interface DelegatedTaskHandle {
  parallelWriterDecision?: ParallelWriterDecision;
  turnId?: string;
  clientTurnId?: string;
  /** Durable conversation identity; `taskId` is the legacy compatibility alias. */
  conversationId: string;
  taskId: string;
  /** The child Session started for this dispatch. */
  sessionId: string;
  /** Explicit name for the Session currently selected by this Conversation. */
  currentSessionId: string;
  /** Activity thread on the sending Station for a task dispatched to a peer. */
  activityThreadId?: string;
  status: 'dispatched';
  environment: {
    id: string;
    name: string;
    kind: 'current' | 'ssh' | 'peer';
  };
  project?: {
    slug?: string;
    path: string;
    slugJoin?: DelegationProjectSlugJoin;
  };
  target: { kind: 'agent'; id: AgentId };
  resolution: ExecutionResolutionReceipt;
  model?: string;
  parentTaskId?: string;
  /** The engine this dispatch resolved to — names the delivery disclosure's channels. */
  provider?: string;
  /**
   * Delivery receipts read back off the just-started session: the
   * resolution-stage drops were stamped before the adapter ran, so they are
   * already durable at dispatch time. Absent when the session has no
   * capability receipts (or a target Station predates the field).
   */
  capabilityDelivery?: DelegatedCapabilityDelivery;
}

export interface DelegationTargetOption {
  id: string;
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
  models: ModelOption[];
  capabilities: {
    resume: boolean;
    interrupt: boolean;
    approvals: boolean;
    modelSelection: boolean;
  };
}

export interface DelegationOptions {
  environment: {
    id: string;
    name: string;
    kind: 'current' | 'ssh' | 'peer';
  };
  project?: { slug?: string; slugJoin?: DelegationProjectSlugJoin };
  targets: DelegationTargetOption[];
}

export interface DelegationEnvironmentOption {
  id: string;
  name: string;
  kind: 'current' | 'ssh' | 'peer';
  ready: boolean;
  connected: boolean;
  unavailableReason?: string;
  /** Known facts about its computer. An absent fact is unknown. */
  machine?: StationMachineFacts;
}

export interface DelegationEnvironments {
  environments: DelegationEnvironmentOption[];
}

function safeProfileCapabilities(
  value: unknown,
): AgentProfileCapability[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length > AGENT_PROFILE_CAPABILITIES.length ||
    !value.every(
      (entry): entry is AgentProfileCapability =>
        typeof entry === 'string' &&
        AGENT_PROFILE_CAPABILITIES.some((capability) => capability === entry),
    )
  )
    return undefined;
  return [...new Set(value)];
}

interface DelegationAgentView {
  slug: string;
  name: string;
  description?: string;
  model?: string;
  execution?: {
    agentConnectionId?: string;
    modelId?: string | null;
    runtimeOptions?: Record<string, unknown>;
  };
  modelOptions?: ModelOption[] | null;
  engineId?: EngineId;
  engineDisplayName?: string;
  available?: boolean;
  definitionFingerprint?: string;
  profileCapabilities?: AgentProfileCapability[];
  unsupportedProfileCapabilities?: AgentProfileCapability[];
  executionDefault?: boolean;
  engineDefault?: boolean;
  enable?: { engineConnectionId: string };
  unavailableReason?: string;
}

export interface DelegatedTaskReferenceInput {
  taskId: string;
  environmentId?: string;
  userId?: string;
  /** Internal-only bound for best-effort Activity reconciliation reads. */
  readTimeoutMs?: number;
  includeSettlement?: '1';
  settlementTurnId?: string;
  /** Trusted request authority supplied only by runtime composition. */
  readAuthority?: SessionReadAuthority;
  /** Resolved at the authenticated request seam; never accepted as tool input. */
  clientOrigin?: ClientOrigin;
  /** Resolved alongside clientOrigin when an authenticated actor exists. */
  principal?: PrincipalRef;
}

export interface DelegatedTaskEventsInput extends DelegatedTaskReferenceInput {
  cursor?: string;
  limit?: number;
}

export interface ContinueDelegatedTaskInput
  extends DelegatedTaskReferenceInput {
  taskRoomInvocationAdmission?: TaskRoomInvocationAdmission;
  /** Runtime-resolved Task assets; never accepted as public inline bytes. */
  taskRoomAttachments?: ChatAttachmentInput[];
  message: string;
  clientTurnId?: string;
  /**
   * `delegatedInputAnswers`: deliver `message` only as the answer to this
   * exact open input request on the task's current Session. Forwarded to
   * another Station only when it advertises the capability; the executing
   * Station refuses with `input_request_changed` when the request is gone
   * or replaced.
   */
  expectedInputRequest?: AttentionRequestReference;
  /**
   * Station #90 lane D (D2): route-set only. A follow-up can start a new
   * child session of the task's conversation, which must carry the same
   * owner attribution as a fresh delegation (session-owner-attribution.ts).
   */
  ownerAttribution?: StartOwnerAttribution;
  /** #2493: route-set only; see `DelegateTaskInput.fullAccessGrant`. */
  fullAccessGrant?: FullAccessGrant | null;
  model?: string;
  /** archive#978: per-invocation settings passthrough on a follow-up turn. */
  modelOptions?: Record<string, unknown>;
  /**
   * A freshly minted offer admission for continuing a portable task,
   * threaded by `continueDelegatedTask` after minting on the executing
   * receiver (or injected by tests). Server-only; never public JSON.
   */
  receiverAdmission?: ReceiverExecutionAdmission;
  /**
   * #484 continuation: the trusted route-bound mint factory for a portable
   * follow-up, bound by the HTTP route to the CURRENT request credential
   * before any await. Minted on the actual executing receiver only — after
   * this tool resolves the target to `current` and reads the thread's OWN
   * persisted consent marker — never from public JSON (a function cannot
   * cross it) and never on a forwarding sender.
   */
  authorizeReceiverExecution?: (workspace: {
    portableProjectId: string;
    resourceId: string;
  }) => Promise<ReceiverExecutionAdmission>;
  // Verified-caller composition (same shape as the create input, composed
  // by the HTTP routes from the verified credential — never public JSON):
  // the no-onward-hop verdict and the post-resolution sender-currency
  // probe on the forwarding branch read them here.
  inboundDeviceKind?: 'device' | 'delegation';
  isRequestAuthorityCurrent?: () => boolean;
}

export interface RespondToDelegatedTaskRequestInput
  extends DelegatedTaskReferenceInput {
  requestId: string;
  decision: ApprovalDecision;
  /**
   * Same re-admission slot as the continue path; a marked portable
   * session without one refuses. Server-only; never public JSON.
   */
  receiverAdmission?: ReceiverExecutionAdmission;
  /**
   * Same trusted mint factory as the continue path; minted on the
   * actual executing receiver only.
   */
  authorizeReceiverExecution?: (workspace: {
    portableProjectId: string;
    resourceId: string;
  }) => Promise<ReceiverExecutionAdmission>;
  // Same verified-caller composition as the continue input.
  inboundDeviceKind?: 'device' | 'delegation';
  isRequestAuthorityCurrent?: () => boolean;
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
   * `provider-plan-quota-exhausted` runtime event whose details re-validate.
   * `resetReported` is provider-reported civil text with no timezone —
   * display only, never a countdown source.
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
  cacheWriteTokens5m?: number;
  cacheWriteTokens1h?: number;
  serviceTier?: string;
  contextTokens?: number;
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
  environment: DelegatedTaskSnapshot['environment'];
  target: DelegatedTaskSnapshot['target'];
  provider?: string;
  model?: string;
  eventCount: number;
  events: DelegatedTaskEvent[];
  nextCursor: string;
  hasMore: boolean;
  canInterrupt: boolean;
  /** Derived from `status`, exactly as on `DelegatedTaskSnapshot`. */
  resumable: boolean;
}

/**
 * archive#3409: no `resumable` here, and none on the dispatch or
 * request-response handles either. These describe an accepted WRITE at the
 * instant it was accepted; none of them reads back a lifecycle state, so
 * none of them can derive whether a LATER turn would be accepted. The three
 * carried a literal `true` that outlived the window it described. A caller
 * that needs the answer reads it off `observeDelegatedTask`, where it is
 * computed.
 */
export interface DelegatedTaskFollowUpHandle {
  conversationId: string;
  taskId: string;
  sessionId: string;
  currentSessionId: string;
  status: 'dispatched';
  environment: DelegatedTaskSnapshot['environment'];
  target: DelegatedTaskSnapshot['target'];
  model?: string;
}

export interface DelegatedTaskRequestResponseHandle {
  conversationId: string;
  taskId: string;
  sessionId: string;
  currentSessionId: string;
  requestId: string;
  status: 'resolved';
  decision: ApprovalDecision;
  environment: DelegatedTaskSnapshot['environment'];
  target: DelegatedTaskSnapshot['target'];
}

/**
 * The delegate seam's disclosed view of what the resolved Agent's authored
 * settings actually did on this engine — derived from the server-owned
 * capability-delivery receipts stamped into `session.started`/
 * `session.configured` event metadata
 * (`SESSION_CAPABILITY_DELIVERY_METADATA_KEY`), never asserted by a caller.
 *
 * A projection, not a passthrough: the raw report is resolution-stage
 * vocabulary (requested ids, receipt entries), while the consumer here is an
 * operator reading `station delegate` output. `prompt` collapses the report's
 * systemPrompt entry into the three outcomes that matter at this seam —
 * delivered on the engine's system-prompt channel, delivered (or still
 * pending) as first-turn instructions, or not delivered with a reason — and
 * `dropped` lists every authored setting the engine could not carry, which is
 * the disclosure this view exists to guarantee (a visible line naming the
 * dropped setting, never a silent drop).
 */
export interface DelegatedCapabilityDelivery {
  prompt?: {
    channel: 'system-prompt' | 'first-turn';
    status: 'delivered' | 'pending' | 'not-delivered';
    reason?: CapabilityUndeliveredReason;
  };
  dropped: Array<{
    capability: CapabilityDeliveryCapability;
    id?: string;
    reason: CapabilityUndeliveredReason;
  }>;
}

/**
 * Fold the capability-delivery receipts out of a session's raw event log.
 * `session.started` carries the resolution-stage report; a later
 * `session.configured` (written by the delivering adapter via
 * `mergeCapabilityDeliveryMetadata`) merges the channel-stage outcome into
 * the same per-capability entries, so the LAST event carrying a capability's
 * entry wins — exactly the merge order the adapters themselves write.
 */
function capabilityDeliveryReport(
  events: Array<Record<string, unknown>>,
): SessionCapabilityDeliveryMetadata | undefined {
  let report: SessionCapabilityDeliveryMetadata | undefined;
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
    const candidate = metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY];
    if (!candidate || typeof candidate !== 'object') continue;
    report = {
      ...report,
      ...(candidate as SessionCapabilityDeliveryMetadata),
    };
  }
  return report;
}

/**
 * #2494: the confinement record on the session's latest `session.started`,
 * or `undefined` when it recorded none (or something that is not one).
 */
export function startedSessionConfinement(
  events: readonly unknown[],
): ExecutionConfinementRecord | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      !event ||
      typeof event !== 'object' ||
      (event as { method?: unknown }).method !== 'session.started'
    )
      continue;
    const metadata = (event as { metadata?: unknown }).metadata;
    return metadata && typeof metadata === 'object'
      ? readConfinementRecord(
          (metadata as Record<string, unknown>)[
            STATION_CONFINEMENT_RECORD_METADATA_KEY
          ],
        )
      : undefined;
  }
  return undefined;
}

/**
 * Derive the delegate seam's delivery disclosure from a session's events.
 * Exported for its unit tests; callers pass the same raw event array
 * `snapshotFor` already holds.
 */
export function delegatedCapabilityDelivery(
  events: Array<Record<string, unknown>>,
): DelegatedCapabilityDelivery | undefined {
  const report = capabilityDeliveryReport(events);
  if (!report) return undefined;
  const dropped: DelegatedCapabilityDelivery['dropped'] = [];
  for (const capability of ['systemPrompt', 'toolServers', 'skills'] as const) {
    for (const entry of report[capability]?.undelivered ?? []) {
      dropped.push({
        capability: entry.capability,
        ...(entry.id !== undefined ? { id: entry.id } : {}),
        reason: entry.reason,
      });
    }
  }
  const systemPrompt = report.systemPrompt;
  let prompt: DelegatedCapabilityDelivery['prompt'];
  if (systemPrompt) {
    const undelivered = systemPrompt.undelivered[0];
    if (undelivered) {
      prompt = {
        channel: 'system-prompt',
        status: 'not-delivered',
        reason: undelivered.reason,
      };
    } else if (systemPrompt.channel === 'first-turn') {
      prompt = {
        channel: 'first-turn',
        // Independent review MEDIUM-1: "a turn started" is not proof
        // composition happened — a receipt can be present while dispatch
        // skipped composing it (a defect this derivation must not read as
        // success). `'delivered'` requires the turn's OWN record to carry
        // the `firstTurnInstructionsComposed` marker orchestration-service.ts
        // stamps ONLY at the moment it actually prepends the receipt into
        // that turn's composed input (see provider.ts's doc comment on the
        // constant).
        status: events.some(
          (event) =>
            event.method === 'turn.started' &&
            (event as { metadata?: Record<string, unknown> }).metadata?.[
              FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY
            ] === true,
        )
          ? 'delivered'
          : 'pending',
      };
    } else {
      prompt = { channel: 'system-prompt', status: 'delivered' };
    }
  }
  if (!prompt && dropped.length === 0) return undefined;
  return { ...(prompt ? { prompt } : {}), dropped };
}

/**
 * #2269: effective per-turn supervision for a delegated task's current turn.
 *
 * Forwarded from the serving Station's canonical facts only: the owning
 * adapter's host-authored `turn.started` supervision declaration, joined to
 * the live watchdog observation (`turnProgress`) so a stale prior turn's
 * facts are never presented as current. Request/child/user metadata is
 * never a source. Adapters that declare no supervision omit this entirely.
 * Each bound is forwarded only when the adapter declared it: an idle window
 * as `idleLimitMs`, a total budget as `deadlineAt`/`remainingMs`/
 * `totalLimitMs`. A declaration with neither (Muse's default since #2269: no
 * production caller declares `turnIdleTimeoutMs` or `turnTimeoutMs`) is
 * forwarded as exactly that — the turn has no Station-imposed bound.
 */
export interface DelegatedTurnSupervision {
  provider: string;
  turnId: string;
  /** Milliseconds elapsed since turn start at read time (>= 0). */
  elapsedMs: number;
  /**
   * Idle window, only when one was declared: a full silence of verified
   * activity (with no tool reported running) this long ends the turn.
   */
  idleLimitMs?: number;
  /**
   * Absolute wall-clock ceiling for the turn (ISO timestamp). Present only
   * with a declared total budget, together with `remainingMs` and
   * `totalLimitMs`.
   */
  deadlineAt?: string;
  /** Milliseconds until the absolute deadline at read time (>= 0). */
  remainingMs?: number;
  /** Declared absolute turn budget; activity never moves it. */
  totalLimitMs?: number;
  /** Last verified protocol activity the watchdog observed, when known. */
  lastProgressEventAt?: string;
}

/**
 * #2269: a typed, safe reason for a delegated task's current outcome. The
 * `code` is an allowlisted value (a known per-turn budget code, the #2265
 * provider-plan quota code, or a `TerminalAttribution` kind); `detail`,
 * when present, is host-synthesized fixed text — never a forwarded
 * attribution detail, event message, or provider log. Unknown errors carry
 * a bare generic code with no detail.
 *
 * #2265: a quota reason additionally carries the bounded validated facts
 * re-derived from the terminal event's details — the plan window, the
 * provider-reported (timezone-less) reset text, and a qualified
 * retry-after only when one was genuinely supplied. All three are optional
 * validated scalars; forged or malformed values are dropped, never relayed.
 */
export interface DelegatedTaskReason {
  code: string;
  detail?: string;
  quotaWindow?: string;
  resetReported?: string;
  retryAfterMs?: number;
}

/** Upper bound accepted for forwarded supervision limits (24 h; mirrors the muse adapter cap). */
const DELEGATED_SUPERVISION_LIMIT_MAX_MS = 24 * 60 * 60_000;

/**
 * #5960: what an isolated delegated writer and its Session record say. The
 * worktree starts from a commit, so the other writer's uncommitted changes
 * in the Project folder are not in it, and the reason says so.
 */
const PARALLEL_WRITER_ISOLATED_REASON =
  'Own worktree: another agent is writing in this folder. Its uncommitted changes there are not in this worktree.';

/** A new Session that may edit its folder; plan-mode starts only read. */
function startsAsWorkspaceWriter(
  provider: EngineId,
  modelOptions: Record<string, unknown> | undefined,
): boolean {
  return !(
    (provider === 'opencode' && modelOptions?.mode === 'plan') ||
    (provider === 'claude' && modelOptions?.permissionMode === 'plan')
  );
}

/**
 * The Project's parallel-writer policy for one new writer in a shared folder
 * (`docs/design/isolated-agent-runs.md#parallel-station-writers`). Returns
 * the decision, if another writer is active there, and who those writers
 * are; a `refuse` policy records why on them and throws. `excluded` names
 * the starting Session and the Session that asked for it, which never count
 * as the other writer. `reserved` is a retried create's earlier decision.
 */
async function decideParallelWriterPlacement(
  orchestrationService: OrchestrationService,
  sharedProject: { projectSlug: string; cwd: string },
  excluded: ReadonlySet<string>,
  reserved: ParallelWriterDecision | undefined,
): Promise<{
  decision: ParallelWriterDecision | undefined;
  activeWriters: string[];
}> {
  if (!orchestrationService.findActiveWorkspaceWriters)
    return { decision: reserved, activeWriters: [] };
  const policy = await orchestrationService.projectParallelWriterPolicy(
    sharedProject.projectSlug,
  );
  const activeWriters = orchestrationService.findActiveWorkspaceWriters(
    sharedProject.cwd,
    excluded,
  );
  if (activeWriters.length === 0) return { decision: reserved, activeWriters };
  if (policy === 'refuse') {
    const reason =
      'Project folder busy: another agent is writing in this folder and the Project policy refuses another writer.';
    for (const id of activeWriters)
      orchestrationService.recordParallelWriterDecision(id, {
        policy,
        reason,
      });
    throw projectFolderBusy(reason, activeWriters);
  }
  return {
    decision: reserved ?? {
      policy,
      reason:
        policy === 'isolate'
          ? PARALLEL_WRITER_ISOLATED_REASON
          : 'Shared folder warning: another agent is writing in this folder',
    },
    activeWriters,
  };
}

/** `activeWriters` are for the server: which Sessions keep the folder. */
function projectFolderBusy(reason: string, activeWriters: string[]): Error {
  return Object.assign(new Error(reason), {
    code: PARALLEL_WRITER_REFUSED_CODE,
    activeWriters,
  });
}

/** What each writer already in a busy folder records about a new one. */
function existingWriterDecision(
  decision: ParallelWriterDecision,
): ParallelWriterDecision {
  return {
    ...decision,
    reason:
      decision.policy === 'isolate'
        ? 'This folder was busy, so the new Session started in its own worktree.'
        : decision.reason,
  };
}

function optionalPositiveBoundedMs(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= DELEGATED_SUPERVISION_LIMIT_MAX_MS
    ? value
    : undefined;
}

function optionalIsoTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? value : undefined;
}

/**
 * #2269: derive the current turn's supervision from canonical facts only.
 * The `turn.started` declaration counts only when its own `turnId` names
 * the turn the watchdog is still observing (`turnProgress.turnId`) — the
 * match is by that identity, not by "the latest start event", so a stale
 * prior turn's declaration and a malformed declaration are both dropped
 * rather than repaired. A declaration whose provider disagrees with the
 * session's own projected provider is dropped too: the session projection
 * is Station-authored while event metadata from a non-owning adapter may
 * repeat caller input. Returns `undefined` when there is no usable
 * declaration (honest unknown) — including when the status event window no
 * longer contains the turn's start event after a long history. Each bound
 * is returned only when declared; a declaration with neither is returned
 * with neither (no Station-imposed bound), and a bound that is present but
 * malformed drops the whole declaration rather than being repaired.
 */
export function delegatedTurnSupervision(
  session: Record<string, unknown>,
  events: Array<Record<string, unknown>>,
  nowMs: number = Date.now(),
): DelegatedTurnSupervision | undefined {
  const progress =
    session.turnProgress && typeof session.turnProgress === 'object'
      ? (session.turnProgress as Record<string, unknown>)
      : undefined;
  const observedTurnId =
    typeof progress?.turnId === 'string' ? progress.turnId : undefined;
  if (!observedTurnId) return undefined;
  const lastProgressEventAt =
    typeof progress?.lastProgressEventAt === 'string'
      ? progress.lastProgressEventAt
      : undefined;
  // Newest-first scan for the declaration that names the observed turn. The
  // status event window is bounded, so a very long turn's start event can
  // age out — that reads as honest unknown, never as a repaired policy.
  const supervision = [...events]
    .reverse()
    .reduce((found: Record<string, unknown> | undefined, event) => {
      if (found || event.method !== 'turn.started') return found;
      const candidate =
        event.metadata && typeof event.metadata === 'object'
          ? ((event.metadata as Record<string, unknown>).supervision as
              | Record<string, unknown>
              | undefined)
          : undefined;
      return candidate &&
        typeof candidate === 'object' &&
        candidate.turnId === observedTurnId
        ? candidate
        : found;
    }, undefined);
  if (!supervision) return undefined;
  const idleLimitMs = optionalPositiveBoundedMs(supervision.idleLimitMs);
  const startedAt = optionalIsoTimestamp(supervision.startedAt);
  if (
    (supervision.idleLimitMs !== undefined && idleLimitMs === undefined) ||
    startedAt === undefined ||
    typeof supervision.provider !== 'string' ||
    !supervision.provider
  ) {
    return undefined;
  }
  // The total budget is optional, but all-or-nothing: a declaration that
  // carries either half must carry both, valid, or it is malformed and
  // dropped rather than repaired into an idle-only one.
  const declaresTotal =
    supervision.totalLimitMs !== undefined ||
    supervision.deadlineAt !== undefined;
  const totalLimitMs = optionalPositiveBoundedMs(supervision.totalLimitMs);
  const deadlineAt = optionalIsoTimestamp(supervision.deadlineAt);
  if (
    declaresTotal &&
    (totalLimitMs === undefined || deadlineAt === undefined)
  ) {
    return undefined;
  }
  // The declaration must agree with the session's own projected provider.
  // A mismatch means the start event is not the owning adapter's fact (a
  // non-owning adapter may forward caller-influenced metadata), so the
  // policy is dropped rather than attributed to the wrong engine.
  if (
    typeof session.provider === 'string' &&
    session.provider &&
    session.provider !== supervision.provider
  ) {
    return undefined;
  }
  const startedMs = Date.parse(startedAt);
  let total: Pick<
    DelegatedTurnSupervision,
    'deadlineAt' | 'remainingMs' | 'totalLimitMs'
  > = {};
  if (deadlineAt !== undefined && totalLimitMs !== undefined) {
    const deadlineMs = Date.parse(deadlineAt);
    if (!(deadlineMs > startedMs)) return undefined;
    total = {
      deadlineAt,
      remainingMs: Math.max(0, deadlineMs - nowMs),
      totalLimitMs,
    };
  }
  return {
    provider: supervision.provider,
    turnId: observedTurnId,
    elapsedMs: Math.max(0, nowMs - startedMs),
    ...(idleLimitMs === undefined ? {} : { idleLimitMs }),
    ...total,
    ...(lastProgressEventAt ? { lastProgressEventAt } : {}),
  };
}

/**
 * Known per-turn budget codes the serving Station's adapters settle with,
 * mapped to the delegation reason and its HOST-SYNTHESIZED detail. The
 * detail is fixed text per code — never the terminal event's message, which
 * can carry child output, paths, or provider errors. Only codes in this
 * table keep a detail; everything else is a bare code or nothing.
 */
const DELEGATED_BUDGET_REASONS: Record<string, DelegatedTaskReason> = {
  'muse-turn-idle-timeout': {
    code: 'muse-turn-idle-timeout',
    detail:
      'The turn ended after a full window with no verified protocol activity.',
  },
  'muse-turn-timeout': {
    code: 'muse-turn-timeout',
    detail: 'The turn ended at its absolute turn budget.',
  },
  'turn-timeout': {
    code: 'turn-timeout',
    detail: 'The turn ended at its absolute turn budget.',
  },
};

/** Attribution kinds whose detail is always a service-fixed string, safe to synthesize. */
const DELEGATED_FIXED_DETAILS: Record<string, string> = {
  requested_stop: 'Stopped by request.',
  stall_stop: 'Station stopped it after no progress was detected.',
  timeout: 'Station ended the session after it timed out.',
  no_output: 'The engine ended without output.',
};

/**
 * #2269: derive the delegation reason from canonical facts only, with no
 * raw detail anywhere in the output.
 *
 * The lifecycle fold deliberately classifies a budget-killed turn as
 * `runtime_error` first (its message is always non-empty), so the
 * attribution alone cannot distinguish an idle expiry from an absolute one
 * — the CURRENT terminal event's code is read for that (newest terminal
 * event first, scoped to the latest turn by identity, never the newest
 * budget code anywhere in history), and only an allowlisted budget code
 * maps to a reason WITH detail (host-synthesized fixed text, never the
 * event message). A clean `turn.completed` — and a `completed` lifecycle —
 * ends the story with no reason even when older budget errors linger.
 * Otherwise the attribution kind maps to a bare code plus a synthesized
 * fixed detail for the service-fixed kinds; `runtime_error` and
 * unrecognized kinds carry no detail at all, so unknown provider errors
 * stay a redacted generic and a sentinel secret or private path in the raw
 * message can never cross the delegation seam.
 */
/**
 * Whether an event can carry the CURRENT terminal outcome for the reason
 * seam. Session-scoped/retriable nonterminal `runtime.error`s are skipped
 * with the canonical predicate shared with the stall watchdog — a codex
 * deferred retry is not proof the turn is over, so it must not mask the
 * genuine terminal behind it nor pose as one itself.
 */
function isDelegationTerminalEvent(event: Record<string, unknown>): boolean {
  if (
    event.method === 'turn.completed' ||
    event.method === 'turn.aborted' ||
    event.method === 'session.exited'
  ) {
    return true;
  }
  if (event.method !== 'runtime.error' && event.method !== 'runtime_error') {
    return false;
  }
  return !isDeferredRetriableTurnError({
    method: 'runtime.error',
    provider:
      typeof event.provider === 'string'
        ? (event.provider as EngineId)
        : undefined,
    retriable:
      typeof event.retriable === 'boolean' ? event.retriable : undefined,
  });
}

export function delegatedTaskReason(
  session: Record<string, unknown>,
  events: Array<Record<string, unknown>> = [],
): DelegatedTaskReason | undefined {
  // A clean success carries no reason: an older turn's budget code must
  // never label it (root review 00:40 — observable wrong status, not style).
  if (
    isSessionLifecycleState(session.lifecycleState) &&
    sessionLifecycleOutcome(session.lifecycleState) === 'completed'
  )
    return undefined;
  const reversed = [...events].reverse();
  // The CURRENT outcome is the newest terminal event, not the newest budget
  // code anywhere in history: a prior budget failure followed by a newer
  // turn's terminal (or a still-running turn) must not reuse the old code.
  const terminal = reversed.find((event) => {
    if (!isDelegationTerminalEvent(event)) return false;
    // Closes a refused start; its cause is the error recorded just before.
    if (event.method === 'session.exited' && event.reason === 'start-refused')
      return false;
    if (session.lifecycleState !== 'failed') return true;
    if (event.method === 'turn.aborted') return false;
    return (
      event.method !== 'turn.completed' ||
      Boolean(describeAcpTurnStopFailure(event)) ||
      (typeof event.finishReason === 'string' &&
        PROVIDER_PROVEN_FINISH_REASONS.has(event.finishReason))
    );
  });
  if (!terminal) return undefined;
  // A clean completion ends the story even when older errors linger.
  const acpFailure = describeAcpTurnStopFailure(terminal);
  if (terminal.method === 'turn.completed' && !acpFailure) return undefined;
  const terminalCode =
    (terminal.method === 'runtime.error' ||
      terminal.method === 'runtime_error') &&
    typeof terminal.code === 'string' &&
    terminal.code
      ? (terminal.code as string)
      : undefined;
  // Scope a terminal code to the latest turn: an error from a superseded
  // turn (older than the newest turn.started, different turn id) is
  // history, not the current outcome. When the start event aged out of the
  // window there is nothing to scope against, so the newest terminal stands
  // on its own (honest bounded behavior, documented on
  // `delegatedTurnSupervision`). A successful continuation or a newer
  // failure therefore never revives a previous turn's reason.
  const newestStart = reversed.find((event) => event.method === 'turn.started');
  const newestStartTurnId = newestStart?.turnId;
  const terminalScopedToLatestTurn =
    typeof newestStartTurnId !== 'string' ||
    typeof terminal.turnId !== 'string' ||
    newestStartTurnId === terminal.turnId;
  if (acpFailure)
    return terminalScopedToLatestTurn
      ? { code: acpFailure.code, detail: acpFailure.message }
      : undefined;
  const usageLimit = nativeUsageLimitReason(terminal);
  if (usageLimit) {
    if (
      !terminalScopedToLatestTurn ||
      (typeof newestStart?.invocationId === 'string' &&
        typeof terminal.invocationId === 'string' &&
        newestStart.invocationId !== terminal.invocationId)
    )
      return undefined;
    return usageLimit;
  }
  const startupGuidance =
    engineStartupFailureGuidance(terminalCode) ??
    delegatedRuntimeFailureGuidance(terminalCode);
  if (startupGuidance && terminalCode) {
    if (!terminalScopedToLatestTurn) return undefined;
    return { code: terminalCode, detail: startupGuidance };
  }
  if (terminalCode && DELEGATED_BUDGET_REASONS[terminalCode]) {
    if (!terminalScopedToLatestTurn) return undefined;
    return { ...DELEGATED_BUDGET_REASONS[terminalCode] };
  }
  // #2265: a classified provider-plan quota exhaustion keeps its own
  // allowlisted code — distinct from Station's per-turn idle/total
  // supervision budgets above and from generic transport errors below.
  // The detail is host-synthesized fixed guidance (wait/check, then
  // continue explicitly — never an automatic retry, model/provider switch,
  // or paid fallback); the bounded facts are re-validated off the
  // terminal event's details, never forwarded as-is.
  if (terminalCode === PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE) {
    if (!terminalScopedToLatestTurn) return undefined;
    const facts = providerQuotaFactsFromDetails(terminal.details);
    if (!facts) return { code: PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE };
    return {
      code: PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE,
      detail: formatProviderQuotaReasonDetail(facts),
      quotaWindow: facts.quotaWindow,
      resetReported: facts.resetReported,
      ...(facts.retryAfterMs !== undefined
        ? { retryAfterMs: facts.retryAfterMs }
        : {}),
    };
  }
  const attribution =
    session.terminalAttribution &&
    typeof session.terminalAttribution === 'object'
      ? (session.terminalAttribution as Record<string, unknown>)
      : undefined;
  const kind =
    typeof attribution?.kind === 'string' && attribution.kind
      ? attribution.kind
      : undefined;
  if (!kind) return undefined;
  if (kind === 'runtime_error' && terminal.provider === 'acp') {
    if (!terminalScopedToLatestTurn) return undefined;
    return { code: 'runtime_error', detail: ACP_UNKNOWN_FAILURE_GUIDANCE };
  }
  if (kind === 'runtime_error') return { code: 'runtime_error' };
  if (kind === 'exit') {
    const exitCode = [...events]
      .reverse()
      .find(
        (event) =>
          event.method === 'session.exited' &&
          typeof event.exitCode === 'number' &&
          Number.isSafeInteger(event.exitCode) &&
          event.exitCode !== 0,
      )?.exitCode as number | undefined;
    return {
      code: 'exit',
      detail:
        exitCode === undefined
          ? 'The engine exited without completing.'
          : `The engine exited with code ${exitCode}.`,
    };
  }
  const fixed = DELEGATED_FIXED_DETAILS[kind];
  // Unrecognized kinds read as no reason rather than a guessed one: a new
  // attribution kind must be allowlisted here before it crosses the seam.
  return fixed ? { code: kind, detail: fixed } : undefined;
}

/**
 * #2880: the latest decision recorded on a delegated task and what its engine
 * has reported since. `status` is the recorded decision; `delivery` is kept
 * separate from it on purpose:
 *
 * - `awaiting-acknowledgement`: the engine acknowledges decisions and has not
 *   yet (normally for well under a second);
 * - `acknowledged`: the engine closed the request after Station's
 *   well-formed reply. It is not proof the decision was applied as given;
 *   `engineStatus` carries the engine's own outcome when it reports one;
 * - `unacknowledged`: `reason` says whether no acknowledgement arrived
 *   within the adapter's window (Station did not re-send) or Station refused
 *   to send a reply that failed the engine's decision vocabulary;
 * - `in-process`: Station's own engine consumed it;
 * - `closed-by-engine`: the engine closed the request on its own before
 *   Station answered (`request.resolved` `response.reason`); Station made
 *   no decision;
 * - `not-reported`: the engine's protocol reports no delivery (Claude, ACP),
 *   or the decision predates delivery reporting.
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

/** #2880: fold the latest recorded decision and its delivery from events. */
export function delegatedLastDecision(
  events: ReadonlyArray<Record<string, unknown>>,
): DelegatedTaskDecision | undefined {
  let resolvedIndex = -1;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (
      event.method === 'request.resolved' &&
      typeof event.requestId === 'string'
    ) {
      resolvedIndex = index;
      break;
    }
  }
  if (resolvedIndex < 0) return undefined;
  return delegatedDecisionAt(events, resolvedIndex);
}

/**
 * #2880: decisions recorded BEFORE `lastDecision` whose engine has reported
 * them unacknowledged, oldest first. `lastDecision` alone could read
 * "acknowledged" for B while an earlier decision A on the same task never
 * was; these keep A visible. Each request is judged on its latest
 * `request.resolved`, exactly as `lastDecision` is.
 */
function delegatedEarlierUnacknowledgedDecisions(
  events: ReadonlyArray<Record<string, unknown>>,
  lastRequestId: string,
): DelegatedTaskDecision[] {
  const latestResolved = new Map<string, number>();
  events.forEach((event, index) => {
    if (
      event.method === 'request.resolved' &&
      typeof event.requestId === 'string' &&
      event.requestId !== lastRequestId
    ) {
      latestResolved.delete(event.requestId);
      latestResolved.set(event.requestId, index);
    }
  });
  return [...latestResolved.values()]
    .map((index) => delegatedDecisionAt(events, index))
    .filter((decision) => decision.delivery === 'unacknowledged');
}

/** The decision recorded by `events[resolvedIndex]` and its delivery since. */
function delegatedDecisionAt(
  events: ReadonlyArray<Record<string, unknown>>,
  resolvedIndex: number,
): DelegatedTaskDecision {
  const resolved = events[resolvedIndex];
  const requestId = resolved.requestId as string;
  const status = optionalString(resolved.status, 32) ?? 'resolved';
  if (
    resolved.response &&
    typeof resolved.response === 'object' &&
    (resolved.response as { reason?: unknown }).reason === 'closed-by-engine'
  ) {
    return { requestId, status, delivery: 'closed-by-engine' };
  }
  if (resolved.acknowledgement === 'in-process') {
    return { requestId, status, delivery: 'in-process' };
  }
  if (resolved.acknowledgement !== 'engine') {
    return { requestId, status, delivery: 'not-reported' };
  }
  // The latest delivery observation wins: a late `acknowledged` supersedes
  // an earlier `unacknowledged` for the same request.
  for (let index = events.length - 1; index > resolvedIndex; index--) {
    const event = events[index];
    if (event.method !== 'request.delivery' || event.requestId !== requestId)
      continue;
    const waitedMs = optionalNumber(event.waitedMs);
    const timing = waitedMs !== undefined ? { waitedMs } : {};
    if (event.outcome === 'acknowledged') {
      const engineStatus = optionalString(event.engineStatus, 32);
      return {
        requestId,
        status,
        delivery: 'acknowledged',
        ...timing,
        ...(engineStatus ? { engineStatus } : {}),
      };
    }
    if (event.outcome === 'unacknowledged') {
      return {
        requestId,
        status,
        delivery: 'unacknowledged',
        reason:
          event.reason === 'invalid-reply'
            ? 'invalid-reply'
            : 'no-acknowledgement',
        ...timing,
      };
    }
  }
  return { requestId, status, delivery: 'awaiting-acknowledgement' };
}

export interface DelegatedTaskSnapshot {
  /** Durable selector for continuation; `taskId` is retained for compatibility. */
  conversationId: string;
  taskId: string;
  /** The current child Session. */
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
  environment: {
    id: string;
    name: string;
    kind: 'current' | 'ssh' | 'peer';
  };
  target: { kind: 'agent'; id: string };
  provider?: string;
  model?: string;
  projectSlug?: string;
  parentTaskId?: string;
  /** Derived delivery disclosure; see `DelegatedCapabilityDelivery`. */
  capabilityDelivery?: DelegatedCapabilityDelivery;
  eventCount: number;
  /** Identifies the current watchdog observation, when stalled. */
  stallEpisode?: string;
  lastEvent?: { method: string; createdAt?: string };
  /** #2880: the latest recorded decision and its delivery, if any. */
  lastDecision?: DelegatedTaskDecision;
  /**
   * #2880: earlier decisions the engine reported unacknowledged, oldest
   * first; absent when there are none. `lastDecision` is never repeated here.
   */
  earlierUnacknowledgedDecisions?: DelegatedTaskDecision[];
  /**
   * #2269: effective supervision for the CURRENT turn, forwarded — never
   * re-derived — from the serving Station's own facts (the owning adapter's
   * `turn.started` supervision declaration joined to the live watchdog
   * observation). Absent means the provider declared no hard budget or the
   * turn already ended: an honest unknown, never a synthesized deadline.
   */
  supervision?: DelegatedTurnSupervision;
  /**
   * #2269 (covers the necessary part of #2265): the serving Station's typed
   * terminal attribution for the current non-clean outcome, allowlisted and
   * re-synthesized — never forwarded as-is. Only known budget codes keep a
   * (host-authored, fixed-text) detail; unknown provider errors stay a
   * redacted generic code with no detail. Raw event messages, attribution
   * details, and provider logs are never forwarded here.
   */
  reason?: DelegatedTaskReason;
  /**
   * #2269: lifecycle transition reason the serving Station folded, if it is
   * a value the `SessionTransitionReason` vocabulary recognizes. Anything
   * else is dropped, never relayed.
   */
  transitionReason?: string;
  pendingRequest?: {
    id: string;
    singleCallApproval?: true;
    approvalOnceUnavailable?: true;
    allowedDecisions?: AllowedApprovalDecision[];
    title?: string;
    type?: string;
    /**
     * archive#1783 (ADR 0012 residual). This tool is an HTTP client to a
     * TARGET environment's Station, and the delegating agent reads this
     * snapshot as a statement about that Station. Reporting an open request
     * with no qualification told the agent to wait on an answer that
     * environment can no longer produce — the same defect the UI surfaces
     * had, arriving through a tool result instead of a screen.
     *
     * Structured passthrough, not prose: the consumer here is an agent, so
     * it gets the observation object (`qualification`/`observedBy`/
     * `observedAt`) verbatim off the target's own response, normalized at
     * this boundary because the response is parsed, not validated. Absent
     * only when the target returned no session for the task.
     */
    answerability?: RequestAnswerability;
    /** `delegatedInputAnswers`: the open request's `request.opened` event id. */
    eventId?: string;
    /** The question as `presentOpenRequest` presents it, when it has one. */
    body?: string;
    /**
     * Whether the caller of THIS read passes this Station's own checks on
     * the route that answers the request — `respond` for an approval,
     * permission or confirmation, `continue` for an input question. Set
     * only by the route for a read this Station serves itself; absent
     * means not evaluated (an older Station, or a forwarded read).
     */
    callerCanRespond?: boolean;
  };
  canInterrupt: boolean;
  /**
   * Whether another turn would be ACCEPTED for this task right now — derived
   * from `status`, never asserted (archive#3409).
   *
   * It was the literal `true` on every handle this module returns, including
   * a `canceled` task whose `delegate continue` refuses. An agent reading the
   * JSON saw `status: "canceled", resumable: true` and branched on it; the
   * field beside it, `canInterrupt`, had been derived from `status` all
   * along, so the two answered the same question from different authorities.
   */
  resumable: boolean;
}

export interface DelegatedTaskListInput {
  environmentId?: string;
  limit?: number;
  userId?: string;
  /** Trusted request authority supplied only by runtime composition. */
  readAuthority?: SessionReadAuthority;
}

export type DelegatedTaskListItem = Omit<
  DelegatedTaskSnapshot,
  'pendingRequest'
>;

export interface DelegatedTaskInventory {
  environment: DelegatedTaskSnapshot['environment'];
  tasks: DelegatedTaskListItem[];
  truncated: boolean;
}

function currentControlApiBase(): string {
  return resolveControlApiBase();
}

/**
 * #2377 C2b review: who answers a request. `kind` is the one label: a
 * `current` endpoint is this Station; anything else is a target the remote
 * forwarder minted (`resolveTarget` refuses any other), so it carries the
 * route's bound. Every decision below (bounded or not, words kept or not,
 * code relayed or not) reads this label, never the URL: a peer record whose
 * address happens to be this Station's own origin is still another Station.
 */
export type StationEndpoint = {
  readonly kind: DelegationTarget['kind'];
  readonly requestOptions?: { readonly timeoutMs?: number };
};

const THIS_STATION: StationEndpoint = { kind: 'current' };

/** A request to another Station that did not carry the route's bound. */
export class UnboundedRemoteRequestError extends Error {
  constructor() {
    super(
      'Station refused to contact another Station without the route-owned request bound',
    );
    this.name = 'UnboundedRemoteRequestError';
  }
}

/**
 * #2377 slice C2b: every request this module makes. One to this Station's
 * own API is unbounded here (a tool's call waits for the route, which owns
 * the timeout); one to another Station, which only server code with the
 * forwarder makes, goes through the seam's bounded fetch, bounded by the
 * `timeoutMs` the forwarder put on the target. A request to another Station
 * without one is refused, before anything is sent.
 */
export function stationFetch(
  endpoint: StationEndpoint,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  if (endpoint.kind === 'current') return fetch(url, init);
  const timeoutMs = endpoint.requestOptions?.timeoutMs;
  if (timeoutMs === undefined)
    return Promise.reject(new UnboundedRemoteRequestError());
  return fetchRemoteStation(url, init, timeoutMs);
}

/** This Station's own report of a failed hop: a timeout or a refused send. */
function hopFailureOf(
  error: unknown,
): RemoteStationTimeoutError | UnboundedRemoteRequestError | undefined {
  const own = (value: unknown) =>
    value instanceof RemoteStationTimeoutError ||
    value instanceof UnboundedRemoteRequestError
      ? value
      : undefined;
  return own(error) ?? (error instanceof Error ? own(error.cause) : undefined);
}

/** A transport failure's caller-safe message: ours for a failed hop. */
function transportFailureMessage(
  error: unknown,
  unavailableMessage: string,
): string {
  const hop = hopFailureOf(error);
  return hop ? `${unavailableMessage}: ${hop.message}` : unavailableMessage;
}

/**
 * The words of a failed answer the caller may see. This Station's own answer
 * keeps its text; another Station's never does (its text reaches an agent's
 * tool result, so it is replaced by this Station's fixed copy and the HTTP
 * status, #2377 C2b review).
 */
function answerText(
  endpoint: StationEndpoint,
  peerText: unknown,
  unavailableMessage: string,
  status: number,
): string {
  if (endpoint.kind !== 'current')
    return `${unavailableMessage} (HTTP ${status})`;
  return typeof peerText === 'string' && peerText
    ? peerText
    : unavailableMessage;
}

/**
 * Another Station's refusal to let this Station's device choose a working
 * folder (403 `working-directory-not-granted`, the closed code of the shared
 * folder rule). The receiver alone knows whether the operator granted that
 * device `coding:exec`, so the folder is sent and its refusal is answered here
 * with this Station's own fixed sentence, never the receiver's text (#2708).
 */
export const REMOTE_FOLDER_NOT_GRANTED_MESSAGE =
  "The selected Station did not allow this Station's device to choose a working folder. Name a Project instead (for example --project), or ask that Station's operator to allow this Station's device to run commands (the coding:exec grant). Nothing was started.";

/** The other Station lets no connected Station do this. */
const REMOTE_STATION_REFUSED_MESSAGE =
  "The selected Station doesn't let another Station do this. Update both Stations, or do it on that Station.";
const REMOTE_REFUSALS: ReadonlyMap<unknown, string> = new Map([
  [WORKING_DIRECTORY_NOT_GRANTED_CODE, REMOTE_FOLDER_NOT_GRANTED_MESSAGE],
  [STATION_CONNECTION_REFUSED_CODE, REMOTE_STATION_REFUSED_MESSAGE],
  [
    'receiver_execution_forwarding_refused',
    "The selected Station doesn't reach a third Station for another one. Connect to it directly.",
  ],
]);

/** This Station's own sentence for a refusal it knows; never the peer's text. */
function remoteRefusal(
  endpoint: StationEndpoint,
  status: number,
  payload: unknown,
): string | undefined {
  return endpoint.kind !== 'current' &&
    status === 403 &&
    typeof payload === 'object' &&
    payload !== null
    ? REMOTE_REFUSALS.get(Reflect.get(payload, 'code'))
    : undefined;
}

type ForwardedDelegation = {
  delegation?: AgentDelegationContext;
  delegationAttestation?: string;
};

/**
 * #2601: the delegation context a station-control tool call sends. Since
 * #2377 slice C2b a tool only ever calls THIS Station's route (a saved
 * Environment is forwarded by that route), and the route derives the
 * context from the verified caller (`resolveRequestDelegation`), or keeps a
 * claim only when Station's own runtime attested it. So only an attested
 * claim is sent, with its attestation: an unattested one could only fail
 * the call's validation. The route's derivation is the same one that used
 * to settle a tool's forward to a saved Environment, depth limit included.
 */
function delegationToForward(input: ForwardedDelegation): ForwardedDelegation {
  return input.delegation && input.delegationAttestation
    ? {
        delegation: input.delegation,
        delegationAttestation: input.delegationAttestation,
      }
    : {};
}

/**
 * Local delegation reads are externally initiated even when the selected
 * environment is this process.  Personal mode retains its established
 * single-user authority; hosted mode accepts only the request authority the
 * HTTP runtime supplied.  In particular, a tool/CLI invocation cannot turn
 * an omitted authority into an internal aggregate read.
 */
function readAuthorityForInput(input: {
  userId?: string;
  readAuthority?: SessionReadAuthority;
}): SessionReadAuthority {
  if (input.readAuthority) {
    if (
      (isHostedTenantExecutionRequired() ||
        input.readAuthority.mode === 'hosted') &&
      !input.readAuthority.tenantExecutionContext
    ) {
      throw new Error('Delegation requires trusted hosted request authority');
    }
    return input.readAuthority;
  }
  if (isHostedTenantExecutionRequired()) {
    throw new Error('Delegation requires trusted hosted request authority');
  }
  return sessionReadAuthorityFromRequest(
    input.userId ?? '',
    undefined,
    undefined,
  );
}

/**
 * Dispatch authority is derived from the opaque request authority, never from
 * tool input. This keeps local service calls on the same user-plus-tenant
 * policy path as the HTTP route that admitted the request.
 */
function dispatchContextForAuthority(
  authority: SessionReadAuthority,
  clientOrigin?: ClientOrigin,
  // archive#4075 stage 2: additive alongside `clientOrigin` — the caller's
  // resolved principal, threaded through to `OrchestrationService.dispatch`
  // so the ONE `sendTurn` production implementation below stamps it onto
  // the dispatch context. Never derived from `authority` itself: unlike
  // `userId` (which the pre-stage-2 code already threaded through
  // `SessionReadAuthority`), a `PrincipalRef` is resolved independently at
  // the HTTP seam (`orchestration.ts`'s `resolveActorPrincipal`) and passed
  // in by callers that have one.
  principal?: PrincipalRef,
  // Station #90 lane D (R1): route-derived owner attribution for a start.
  // The service stamps it on the new session (`prepareStart`), the one
  // place every start passes.
  ownerAttribution?: StartOwnerAttribution,
  // #2493: the route's full-access grant for a start this dispatch causes.
  // `prepareStart` reads it (`startConfinement`); absent confines the start.
  fullAccessGrant?: FullAccessGrant | null,
  // #2873: the route's scope decision for a new session's folder; the
  // service runs it again beside the adapter start.
  dispatchCwdAdmission?: DispatchCwdAdmission,
): {
  userId: string;
  tenantExecutionContext?: SessionReadAuthority['tenantExecutionContext'];
  clientOrigin?: ClientOrigin;
  principal?: PrincipalRef;
  ownerAttribution?: StartOwnerAttribution;
  fullAccessGrant?: FullAccessGrant;
  dispatchCwdAdmission?: DispatchCwdAdmission;
} {
  return {
    userId: authority.userId,
    ...(authority.tenantExecutionContext
      ? { tenantExecutionContext: authority.tenantExecutionContext }
      : {}),
    ...(clientOrigin ? { clientOrigin } : {}),
    ...(principal ? { principal } : {}),
    ...(ownerAttribution ? { ownerAttribution } : {}),
    ...(fullAccessGrant ? { fullAccessGrant } : {}),
    ...(dispatchCwdAdmission ? { dispatchCwdAdmission } : {}),
  };
}

function localServiceRequiredInHostedMode(
  target: DelegationTarget,
  authority: SessionReadAuthority,
  orchestrationService: OrchestrationService | undefined,
): void {
  if (
    target.kind === 'current' &&
    authority.mode === 'hosted' &&
    !orchestrationService
  ) {
    throw new Error(
      'Local delegated task operations require the injected orchestration service in hosted mode',
    );
  }
}
/**
 * archive#4543 LOW-2: the exact shape `delegateTask` itself mints
 * (`task:${randomUUID()}`) — and the only shape `metadata.conversationId`/
 * `metadata.environmentId` may be re-stamped from via the
 * `conversationIdentity` internal escape hatch (see `delegateTask`'s
 * `sessionId` validation below). `environmentId` is always server-resolved
 * (`target.environmentId`), but `conversationId` is stamped from
 * `sessionId`, and an MCP tool caller MAY supply a custom `sessionId`
 * (`station-control-operations-tools.ts`'s `sessionId` param) — an
 * unvalidated arbitrary string would otherwise get laundered through a
 * RESERVED_ORCHESTRATION_METADATA_KEYS key whose contract
 * (`provider.ts`'s `CONVERSATION_ID_RESERVED_METADATA_KEY` docblock) is
 * "always resolved by Station", not caller-supplied.
 */
const TASK_SESSION_ID_PATTERN =
  /^task:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_EVENT_CURSOR_PREFIX = 'station-task-events:v1:';
const DEFAULT_TASK_EVENT_LIMIT = 50;
const MAX_TASK_EVENT_LIMIT = 100;
const MAX_TASK_EVENT_TEXT = 8_192;
const DEFAULT_TASK_LIST_LIMIT = 50;
const MAX_TASK_LIST_LIMIT = 100;
const MAX_TASK_LIST_SCAN = 200;
const TASK_BINDING_EVENT_LIMIT = 10;
const TASK_LIST_VERIFY_BATCH = 8;

/**
 * #2708: the typed refusal in an answer from THIS Station, for the
 * delegation tools to relay (`LocalStationRefusal`). `target.kind` is the
 * only thing that decides origin: `'current'` is this Station's own control
 * API (`resolveTarget`); an SSH or peer target's answer is never a local
 * refusal, whatever code it carries.
 */
function localRefusalOf(
  target: { kind?: DelegationTarget['kind'] },
  payload: unknown,
  message: string,
): LocalStationRefusal | undefined {
  if (target.kind !== 'current') return undefined;
  const body = payload as
    | { code?: unknown; reason?: unknown }
    | null
    | undefined;
  const code = body?.code;
  return typeof code === 'string' && code
    ? new LocalStationRefusal(code, message, body?.reason)
    : undefined;
}

async function readJson<T>(
  endpoint: StationEndpoint,
  url: string,
  init: RequestInit | undefined,
  unavailableMessage: string,
): Promise<T> {
  let response: Response;
  try {
    response = await stationFetch(endpoint, url, init);
  } catch (error) {
    const hop = hopFailureOf(error);
    throw new Error(
      transportFailureMessage(error, unavailableMessage),
      hop ? { cause: hop } : undefined,
    );
  }
  let payload: T & { error?: string };
  try {
    payload = (await response.json()) as T & { error?: string };
  } catch {
    throw new Error(unavailableMessage);
  }
  if (!response.ok) {
    const message =
      remoteRefusal(endpoint, response.status, payload) ??
      answerText(endpoint, payload.error, unavailableMessage, response.status);
    const cause = localRefusalOf(endpoint, payload, message);
    throw new Error(message, cause ? { cause } : undefined);
  }
  return payload;
}

async function postCanonical<T>(
  target: Pick<DelegationTarget, 'apiBase' | 'requestOptions' | 'kind'>,
  path: string,
  body: unknown,
  unavailableMessage: string,
): Promise<T> {
  const payload = await readJson<ApiEnvelope<T>>(
    target,
    `${target.apiBase}${path}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(target.requestOptions?.headers ?? {}),
      },
      body: JSON.stringify(body),
    },
    unavailableMessage,
  );
  if (!payload.success || payload.data === undefined) {
    throw new Error(answerText(target, payload.error, unavailableMessage, 200));
  }
  return payload.data;
}

/** Error envelopes the runtime auth boundary and the delegation route emit. */
interface PeerPortableErrorEnvelope {
  success?: boolean;
  error?: string | { code?: string };
  code?: string;
  data?: unknown;
  /** #485 duplicate-attempt outcomes carry the closed attempt reference. */
  attemptId?: string;
  taskId?: string;
  /** The receiver's real initial turn id, when it named one (exists). */
  turnId?: string;
}

/**
 * #484 peer-hop refusal translation. A KNOWN receiver portable refusal must
 * arrive at the operator as the SAME refusal — same closed code, same fixed
 * copy, same 403 — instead of degrading into a plain `Error`/400 that reads
 * as a generic server fault. A peer 401 or a known `insufficient_scope` is
 * an AUTHORITY fact about the saved peer credential, so it becomes the
 * actionable `receiver_execution_authority_changed` refusal (403 at this
 * Station) without relaying raw peer text or minting a misleading
 * controller-local 401. Anything else — 5xx, malformed bodies, transport
 * failures — is deliberately NOT translated: an unknown failure must never
 * be laundered into an authorization outcome.
 */
function peerPortableRefusalFor(
  status: number,
  payload: PeerPortableErrorEnvelope | null,
): ReceiverExecutionRefusal | undefined {
  if (status === 401) {
    return new ReceiverExecutionRefusal(
      'receiver_execution_authority_changed',
      RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_authority_changed,
    );
  }
  if (status !== 403) return undefined;
  // Top-level known codes share the closed projection (nested known codes
  // stay untranslated here, preserving the reviewed create contract; the
  // follow-up translator accepts both positions, and both stay inside the
  // closed map either way).
  const refusal = closedPortableRefusalFromCode(payload?.code);
  if (refusal) return refusal;
  const nested =
    typeof payload?.error === 'object' && payload.error !== null
      ? payload.error.code
      : undefined;
  if (
    payload?.error === 'insufficient_scope' ||
    nested === 'insufficient_scope'
  ) {
    return new ReceiverExecutionRefusal(
      'receiver_execution_authority_changed',
      RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_authority_changed,
    );
  }
  return undefined;
}

/**
 * #485 receiver request-claim slice: the receiver's typed duplicate
 * outcomes (409 + closed code), relayed to the CONTROLLING caller as the
 * same typed outcome with its attempt reference — never laundered into a
 * generic server fault, and never answered with a manufactured handle. The
 * controller does not interpret these; it forwards them verbatim to its
 * caller, whose remedy is the receiver's authorized attempt lookup.
 */
const PEER_ATTEMPT_DUPLICATE_CODES = new Set([
  'delegation_attempt_pending',
  'delegation_attempt_exists',
  'delegation_attempt_conflict',
  'delegation_attempt_capacity',
]);

export class PeerDelegationAttemptDuplicateError extends Error {
  constructor(
    readonly code:
      | 'delegation_attempt_pending'
      | 'delegation_attempt_exists'
      | 'delegation_attempt_conflict'
      | 'delegation_attempt_capacity',
    readonly attemptId: string | undefined,
    readonly taskId: string | undefined,
    /** The receiver's real initial turn id, when it named one (exists). */
    readonly turnId: string | undefined = undefined,
  ) {
    super(
      'The receiving Station already holds a claim for this attempt; do not resend it.',
    );
    this.name = 'PeerDelegationAttemptDuplicateError';
  }
}

export const PEER_DELEGATION_ATTEMPT_INDETERMINATE_MESSAGE =
  'The selected Station did not confirm the delegation attempt. It may have started. Check the original attempt before starting another.';

export class PeerDelegationAttemptIndeterminateError extends Error {
  readonly code = 'delegation_attempt_indeterminate';

  constructor(
    readonly attemptId: string,
    readonly environmentId: string,
  ) {
    super(PEER_DELEGATION_ATTEMPT_INDETERMINATE_MESSAGE);
    this.name = 'PeerDelegationAttemptIndeterminateError';
  }
}

/**
 * A claimed peer dispatch needs a receipt with the initial turn. Without
 * one, preserve the attempt identity unless the peer reported a typed
 * refusal or duplicate outcome.
 */
async function postPeerPortableDelegation(
  target: Pick<
    DelegationTarget,
    'apiBase' | 'requestOptions' | 'kind' | 'environmentId'
  >,
  path: string,
  body: unknown,
  unavailableMessage: string,
  attemptId?: string,
  redirect?: 'error',
): Promise<DelegatedTaskHandle> {
  const trackedAttemptId = target.kind === 'peer' ? attemptId : undefined;
  const missingReceipt = () =>
    trackedAttemptId
      ? new PeerDelegationAttemptIndeterminateError(
          trackedAttemptId,
          target.environmentId,
        )
      : new Error(unavailableMessage);
  let response: Response;
  try {
    response = await postDelegationJson(target, path, body, redirect);
  } catch {
    throw missingReceipt();
  }
  type CreateReply = ApiEnvelope<DelegatedTaskHandle> &
    PeerPortableErrorEnvelope;
  let payload: CreateReply | null;
  try {
    payload = (await response.json()) as CreateReply;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    if (
      response.status === 409 &&
      typeof payload?.code === 'string' &&
      PEER_ATTEMPT_DUPLICATE_CODES.has(payload.code)
    ) {
      // Only a clean refusal proves the receiver created no claim. A
      // contradictory reply must leave the original attempt recoverable.
      if (
        payload.code === 'delegation_attempt_capacity' &&
        (payload.success !== false ||
          payload.data !== undefined ||
          payload.attemptId !== undefined ||
          payload.taskId !== undefined ||
          payload.turnId !== undefined)
      )
        throw missingReceipt();
      throw new PeerDelegationAttemptDuplicateError(
        payload.code as PeerDelegationAttemptDuplicateError['code'],
        typeof payload.attemptId === 'string' ? payload.attemptId : undefined,
        typeof payload.taskId === 'string' ? payload.taskId : undefined,
        typeof payload.turnId === 'string' ? payload.turnId : undefined,
      );
    }
    const refusal = peerPortableRefusalFor(response.status, payload);
    if (refusal) throw refusal;
    throw missingReceipt();
  }
  const handle = payload?.data;
  if (
    payload?.success !== true ||
    handle === undefined ||
    (trackedAttemptId &&
      (handle?.status !== 'dispatched' ||
        !optionalString(handle.taskId) ||
        !optionalString(handle.turnId) ||
        handle.target?.kind !== 'agent' ||
        !optionalString(handle.target.id)))
  ) {
    throw missingReceipt();
  }
  return handle;
}

/**
 * The shared closed-code projection: a KNOWN portable refusal code (top
 * level or nested error object) becomes the fixed-copy refusal; anything
 * else — unknown codes, inherited map keys (`__proto__`/`constructor`
 * can never match through `Object.hasOwn`), malformed payloads — is not
 * a refusal. Both peer translators use it, so a forged code is never
 * laundered into an authorization outcome on any path.
 */
function closedPortableRefusalFromCode(
  code: unknown,
): ReceiverExecutionRefusal | undefined {
  if (
    typeof code === 'string' &&
    Object.hasOwn(RECEIVER_EXECUTION_REFUSAL_COPY, code)
  ) {
    const known = code as ReceiverExecutionRefusal['code'];
    return new ReceiverExecutionRefusal(
      known,
      RECEIVER_EXECUTION_REFUSAL_COPY[known],
    );
  }
  return undefined;
}

/**
 * The follow-up peer poster's refusal translation. Deliberately NARROWER
 * than the create-path translator: a follow-up body carries no portable
 * ids, so a forwarding sender cannot know whether the task it forwards
 * is portable or legacy. Only a 403 naming a KNOWN portable refusal code
 * is translated — a non-portable receiver never emits those codes, so
 * the translation cannot mislabel a legacy failure. Every other failure
 * becomes the generic caller-safe error below: peer paths, prompts, and
 * credentials never cross this seam.
 */
function peerPortableFollowUpRefusalFor(
  status: number,
  payload: PeerPortableErrorEnvelope | null,
): ReceiverExecutionRefusal | undefined {
  if (status !== 403) return undefined;
  const code =
    typeof payload?.code === 'string'
      ? payload.code
      : typeof payload?.error === 'object' && payload.error !== null
        ? payload.error.code
        : undefined;
  return closedPortableRefusalFromCode(code);
}

/**
 * The sentinel for every NON-refusal follow-up poster failure: transport
 * errors, non-403 statuses, unknown codes, malformed bodies. Its message
 * is ALWAYS the caller-safe generic — peer paths, prompts, credentials,
 * and diagnostics never cross this seam (a deliberate break from
 * `readJson`'s text-preserving path: raw peer disclosure is not
 * preserved). The closed status distinction is refusal (typed,
 * fixed-copy, 403 at the route) versus this sentinel (generic, 400).
 */
class PeerPortableFollowUpError extends Error {
  constructor(message: string, localRefusal?: LocalStationRefusal) {
    super(message, localRefusal ? { cause: localRefusal } : undefined);
    this.name = 'PeerPortableFollowUpError';
  }
}

async function postDelegationJson(
  target: Pick<DelegationTarget, 'apiBase' | 'requestOptions' | 'kind'>,
  path: string,
  body: unknown,
  redirect?: 'error',
): Promise<Response> {
  return stationFetch(target, `${target.apiBase}${path}`, {
    method: 'POST',
    ...(redirect ? { redirect } : {}),
    headers: {
      'content-type': 'application/json',
      ...(target.requestOptions?.headers ?? {}),
    },
    body: JSON.stringify(body),
  });
}

/** A respond naming an environment that is not the task's recorded host. */
export const PEER_RESPOND_ENVIRONMENT_MISMATCH_MESSAGE =
  'This task is not recorded as running on the selected Station; the decision was not sent.';

/** See `postPeerPortableFollowUp`'s `forbiddenMessage`. */
export const PEER_RESPOND_FORBIDDEN_MESSAGE =
  'The paired Station refused this decision: the access this Station holds there does not allow answering its requests.';

/**
 * The portable follow-up's own peer poster: identical wire behavior to
 * `postCanonical` for success, but a receiver's closed portable refusal
 * (403 + known code) keeps its code and 403 at this Station, and every
 * other failure becomes the generic sentinel — never peer text.
 */
async function postPeerPortableFollowUp<T>(
  target: Pick<DelegationTarget, 'apiBase' | 'requestOptions' | 'kind'>,
  path: string,
  body: unknown,
  unavailableMessage: string,
  /**
   * This Station's own sentence for an HTTP 403 from the selected Station.
   * The selected Station's diagnostics still never cross this seam (#2708);
   * only the status is read.
   */
  forbiddenMessage?: string,
): Promise<T> {
  let response: Response;
  try {
    response = await postDelegationJson(target, path, body);
  } catch (error) {
    throw new PeerPortableFollowUpError(
      transportFailureMessage(error, unavailableMessage),
    );
  }
  let payload: (ApiEnvelope<T> & PeerPortableErrorEnvelope) | null;
  try {
    payload = (await response.json()) as ApiEnvelope<T> &
      PeerPortableErrorEnvelope;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const refusal = peerPortableFollowUpRefusalFor(response.status, payload);
    if (refusal) throw refusal;
    // `delegatedInputAnswers`: the receiver's closed binding refusals keep
    // their meaning here (its prose does not cross; only the code does).
    if (response.status === 409) {
      const code = (payload as { code?: unknown } | null)?.code;
      if (code === 'input_request_changed')
        throw new DelegatedInputRequestChangedError();
      if (code === 'input_binding_unsupported')
        throw new DelegatedInputBindingUnsupportedError();
    }
    // The paired-Station sentence is for a paired (peer) target's 403 only.
    // `current` and `ssh` fall through to the local refusal below: this
    // Station's own 403 keeps its typed code (#2708, #2795), and an SSH
    // target is not a paired Station.
    if (response.status === 403 && forbiddenMessage && target.kind === 'peer')
      throw new PeerPortableFollowUpError(forbiddenMessage);
    // The sentinel itself stays code-free: a peer's diagnostics never cross
    // this seam. Only this Station's own answer rides along, as a cause the
    // routes never read (#2708, `LocalStationRefusal`).
    throw new PeerPortableFollowUpError(
      unavailableMessage,
      localRefusalOf(target, payload, unavailableMessage),
    );
  }
  if (!payload?.success || payload.data === undefined) {
    throw new PeerPortableFollowUpError(unavailableMessage);
  }
  return payload.data;
}

async function getCanonical<T>(
  target: Pick<DelegationTarget, 'apiBase' | 'requestOptions' | 'kind'>,
  path: string,
  unavailableMessage: string,
  signal?: AbortSignal,
  redirect?: 'error',
): Promise<T> {
  let response: Response;
  try {
    response = await stationFetch(target, `${target.apiBase}${path}`, {
      method: 'GET',
      headers: target.requestOptions?.headers,
      signal,
      ...(redirect ? { redirect } : {}),
    });
  } catch (cause) {
    throw new CanonicalDelegationReadError(
      'transport',
      transportFailureMessage(cause, unavailableMessage),
      undefined,
      cause,
    );
  }
  let payload: ApiEnvelope<T>;
  try {
    payload = (await response.json()) as ApiEnvelope<T>;
  } catch (cause) {
    throw new CanonicalDelegationReadError(
      'malformed',
      unavailableMessage,
      response.status,
      cause,
    );
  }
  if (!response.ok || !payload.success || payload.data === undefined) {
    const message = answerText(
      target,
      payload.error,
      unavailableMessage,
      response.status,
    );
    throw new CanonicalDelegationReadError(
      'http',
      message,
      response.status,
      // Only this Station's own answer, as a cause (#2708); the error itself
      // carries no code.
      localRefusalOf(target, payload, message),
    );
  }
  return payload.data;
}

export class CanonicalDelegationReadError extends Error {
  constructor(
    readonly kind: 'http' | 'transport' | 'malformed',
    message: string,
    readonly status?: number,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'CanonicalDelegationReadError';
  }
}

/** Older Stations predate explicit conversation/current-child fields. */
function normalizeDelegatedIdentity<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const recordValue = value as Record<string, unknown>;
  const taskId = optionalString(recordValue.taskId);
  const sessionId = optionalString(recordValue.sessionId) ?? taskId;
  if (!taskId || !sessionId) return value;
  return {
    ...recordValue,
    conversationId: optionalString(recordValue.conversationId) ?? taskId,
    sessionId,
    currentSessionId: optionalString(recordValue.currentSessionId) ?? sessionId,
  } as T;
}

function foregroundIndeterminateDetail(
  payload: ApiEnvelope<unknown>,
): ForegroundMessageIndeterminate | null {
  if (
    payload.code !== FOREGROUND_MESSAGE_INDETERMINATE_CODE ||
    payload.outcome !== 'indeterminate' ||
    payload.receiptStatus !== 'unavailable' ||
    typeof payload.receipt !== 'object' ||
    payload.receipt === null ||
    typeof payload.session !== 'object' ||
    payload.session === null
  ) {
    return null;
  }
  return {
    code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
    outcome: 'indeterminate',
    receipt: payload.receipt as ForegroundMessageIndeterminate['receipt'],
    receiptStatus: 'unavailable',
    session: payload.session as ForegroundMessageIndeterminate['session'],
  };
}

/** Preserve no-retry foreground evidence when a remote Station returns it. */
async function postForegroundMessage(
  target: Pick<DelegationTarget, 'apiBase' | 'requestOptions' | 'kind'>,
  path: string,
  body: unknown,
  unavailableMessage: string,
): Promise<ForegroundMessageHandle> {
  const conversationId = record(body).conversationId;
  if (typeof conversationId === 'string')
    await markCreateRequestStarting(conversationId);
  let response: Response;
  try {
    response = await stationFetch(target, `${target.apiBase}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(target.requestOptions?.headers ?? {}),
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    // POST may have reached the peer before its response became unavailable
    // (a timeout included). Preserve no-retry evidence rather than treating
    // this as a safe retry.
    throw new ForegroundMessageTurnIdentityUnavailableError(
      transportFailureMessage(error, unavailableMessage),
    );
  }
  let payload: ApiEnvelope<ForegroundMessageHandle>;
  try {
    payload = (await response.json()) as ApiEnvelope<ForegroundMessageHandle>;
  } catch {
    throw new ForegroundMessageTurnIdentityUnavailableError(unavailableMessage);
  }
  // Another Station's own words never reach the caller (#2377 C2b review).
  const indeterminateText =
    target.kind === 'current'
      ? payload.error || 'Foreground session start is indeterminate.'
      : 'Foreground session start is indeterminate.';
  const indeterminate = foregroundIndeterminateDetail(payload);
  if (indeterminate) {
    throw new ForegroundMessageIndeterminateError(
      indeterminate,
      indeterminateText,
    );
  }
  if (
    payload.code === FOREGROUND_MESSAGE_INDETERMINATE_CODE &&
    payload.outcome === 'indeterminate'
  ) {
    // Peers predating receipt projection still return the stable detail-less
    // 409 contract. Keep it typed all the way to the controlling UI.
    throw new ForegroundMessageTurnIdentityUnavailableError(indeterminateText);
  }
  if (!response.ok || !payload.success || payload.data === undefined) {
    // #2377 C2b: another Station's refusal reaches this Station's route only
    // as the closed receiver-refusal set (a 403 carrying one of its codes,
    // fixed copy); its own code never becomes this Station's answer, since
    // the route now forwards for agents as well as for the operator's UI. A
    // peer 401 is NOT translated here: that mapping (to "authority changed")
    // belongs to portable execution, not an ordinary message.
    if (target.kind !== 'current' && !response.ok) {
      const refusal = peerPortableFollowUpRefusalFor(
        response.status,
        payload as PeerPortableErrorEnvelope,
      );
      if (refusal) throw refusal;
    }
    const message =
      remoteRefusal(target, response.status, payload) ??
      answerText(target, payload.error, unavailableMessage, response.status);
    // #2708/#2795: only this Station's own answer is relayed to the agent,
    // as a `LocalStationRefusal` cause; `code` below is the route contract.
    const cause = localRefusalOf(target, payload, message);
    const error = new Error(message, cause ? { cause } : undefined) as Error & {
      status?: number;
      code?: string;
    };
    error.status = response.status;
    if (target.kind === 'current' && typeof payload.code === 'string')
      error.code = payload.code;
    throw error;
  }
  if (!isCreateRequestHandle(payload.data)) {
    throw new ForegroundMessageTurnIdentityUnavailableError(
      'Foreground message may have started but the target Station did not return a provider turn id',
    );
  }
  return payload.data;
}

async function readSanitizedJson<T>(
  endpoint: StationEndpoint,
  url: string,
  init: RequestInit | undefined,
  unavailableMessage: string,
): Promise<T> {
  try {
    return await readJson<T>(endpoint, url, init, unavailableMessage);
  } catch (error) {
    // Answer text is dropped; this Station's own hop report is kept.
    throw new Error(transportFailureMessage(error, unavailableMessage));
  }
}

function trustedRequest(init?: RequestInit): RequestInit {
  const request = controlRequestOptions();
  return {
    ...init,
    headers: {
      ...request.headers,
      ...(init?.headers ?? {}),
    },
  };
}

async function currentHandshake(): Promise<StationHandshake> {
  const handshake = await readJson<StationHandshake>(
    THIS_STATION,
    `${currentControlApiBase()}/.well-known/station/v1`,
    undefined,
    'Current Station environment is unavailable',
  );
  if (!handshake.environmentId) {
    throw new Error('Current Station environment identity is unavailable');
  }
  return handshake;
}

/**
 * #2377 slice C2b: the target of a dispatch-family call.
 *
 * - No Environment, or this Station's own: this Station.
 * - A saved Environment, on this Station's server (the route composition
 *   passes `remote`): the target the one remote seam resolves
 *   (`RemoteStationForwarder`), after the route applied the caller's scope.
 * - A saved Environment anywhere else (a station-control tool, which never
 *   holds a `remote`): this Station again, carrying `relayEnvironmentId`, so
 *   the call goes to this Station's own route with the Environment named,
 *   and the route forwards it. A tool never resolves, connects to or holds
 *   credentials for another Station.
 */
async function resolveTarget(
  input: Pick<
    DelegationEnvironmentSelection,
    'environmentId' | 'projectPath'
  > & {
    peerOnly?: boolean;
  },
  remote?: RemoteStationForwarder,
  orchestrationService?: OrchestrationService,
): Promise<DelegationTarget> {
  const current = await currentHandshake();
  const here: DelegationTarget = {
    apiBase: currentControlApiBase(),
    environmentId: current.environmentId,
    environmentName: 'Current environment',
    kind: 'current',
    projectPath: input.projectPath,
    requestOptions: controlRequestOptions(),
  };
  if (!input.environmentId || input.environmentId === current.environmentId)
    return here;
  if (!remote) {
    // In-process (server) code that was composed without the forwarder fails
    // closed: relaying to this Station's own route from here would re-enter
    // the dispatch with server authority instead of reaching the peer.
    if (orchestrationService) {
      throw new Error(
        'Another Station is not reachable from this caller; this Station was composed without its remote forwarder',
      );
    }
    return { ...here, relayEnvironmentId: input.environmentId };
  }
  const target = input.peerOnly
    ? await remote.resolve(input.environmentId, input.projectPath, {
        peerOnly: true,
      })
    : await remote.resolve(input.environmentId, input.projectPath);
  if (!isRemoteStationTarget(target))
    throw new Error('A remote Station target must come from its forwarder');
  return {
    apiBase: target.apiBase,
    environmentId: target.environmentId,
    environmentName: target.environmentName,
    kind: target.kind,
    ...(target.projectPath ? { projectPath: target.projectPath } : {}),
    ...(target.remoteHome ? { remoteHome: target.remoteHome } : {}),
    peerUpdatedAt: target.peerUpdatedAt,
    requestOptions: target.requestOptions,
  };
}

/**
 * The resolver reads every execution path uses for a selected target: the
 * Agent, its engine connection and the Project are read from that Station,
 * and only this Station answers its own default workspace isolation (#2144
 * slice 2), since naming a remote Environment's project with the local
 * default would attribute one host's setting to another's project.
 */
function executionResolverDependencies(
  selectedTarget: DelegationTarget,
  orchestrationService: OrchestrationService,
) {
  return {
    resolveEnvironmentAccess: async (_executionTarget: ExecutionTarget) =>
      ({
        apiBase: selectedTarget.apiBase,
        environmentId: selectedTarget.environmentId,
        environmentName: selectedTarget.environmentName,
        kind: selectedTarget.kind,
        ...(selectedTarget.projectPath
          ? { verifiedProjectPath: selectedTarget.projectPath }
          : {}),
        ...(selectedTarget.remoteHome
          ? { remoteHome: selectedTarget.remoteHome }
          : {}),
        ...(selectedTarget.requestOptions
          ? { requestOptions: selectedTarget.requestOptions }
          : {}),
      }) satisfies EnvironmentAccess,
    getAgent: (access: EnvironmentAccess, id: AgentId) =>
      readTargetAgent(access, id),
    getConnection: async (access: EnvironmentAccess, id: string) =>
      readConnection(access as DelegationTarget, id),
    readCredentialSelection: async (access: EnvironmentAccess, id: string) =>
      access.kind === 'current'
        ? await orchestrationService.readCredentialSelection?.(id)
        : undefined,
    getProject: (access: EnvironmentAccess, slug: string) =>
      readExecutionProject(access, slug, orchestrationService),
    getStationDefaultWorkspaceIsolation: async (access: EnvironmentAccess) =>
      access.kind === 'current'
        ? await orchestrationService.resolveStationDefaultWorkspaceIsolation?.()
        : undefined,
    getProviderAdapter: (provider: EngineId) =>
      orchestrationService.getProviderAdapter(provider),
    acpApprovalControl: (connectionId: string) =>
      // A service without ACP connections (or a narrowed test double) answers none.
      orchestrationService.acpApprovalControlOf?.(connectionId),
  } satisfies Parameters<typeof resolveExecutionTarget>[1];
}

/**
 * #4005: how a Task dispatch starts its Session as the Task's Agent on this
 * Station. It resolves the Agent through the same resolver and reads as a
 * foreground `/chat` start, so the Session gets the same provider, model and
 * the same Environment + Agent binding a continuation later verifies.
 *
 * #4507: the workspace isolation is the Project's own, resolved as a
 * foreground start resolves it (the Project's choice, then this Station's
 * default, then `shared`). For `shared`, the Session runs in the Project's
 * working directory. For `worktree`, the returned `cwd` is still the
 * Project's directory (the repository to provision from) and the Task
 * dispatch adapter provisions the Task's own worktree and moves the start
 * there; this resolver creates nothing. Throws, before any effect, when the
 * Agent is unknown or unavailable, its engine is not ready, or the model is
 * not launchable.
 */
export async function resolveTaskDispatchAgentStart(
  input: {
    agentId: string;
    projectSlug: string;
    cwd?: string;
    modelId?: string;
    modelOptions?: Readonly<Record<string, unknown>>;
  },
  orchestrationService: OrchestrationService,
): Promise<TaskDispatchAgentStart> {
  const selectedTarget = await resolveTarget(
    {},
    undefined,
    orchestrationService,
  );
  const resolved = await resolveExecutionTarget(
    {
      environment: { kind: 'current' },
      agent: agentId(input.agentId),
      workspace: {
        kind: 'project',
        projectSlug: input.projectSlug,
      },
      ...(input.modelId?.trim() || input.modelOptions
        ? {
            model: {
              ...(input.modelId?.trim()
                ? { override: input.modelId.trim() }
                : {}),
              ...(input.modelOptions
                ? { options: { ...input.modelOptions } }
                : {}),
            },
          }
        : {}),
    },
    executionResolverDependencies(selectedTarget, orchestrationService),
  );
  const projectCwd =
    resolved.workspace?.kind === 'project' ? resolved.workspace.cwd : undefined;
  const workspaceIsolation =
    resolved.workspace?.kind === 'project'
      ? resolved.workspace.workspaceIsolation
      : { mode: 'shared' as const };
  if (!projectCwd)
    throw new Error(
      `Project '${input.projectSlug}' has no working directory to run the Agent in`,
    );
  // A continuation re-resolves the Project and requires the Session to be in
  // exactly its directory, so a Session started elsewhere could never take a
  // turn. Refuse it here rather than start it.
  if (input.cwd !== undefined && !sameDirectory(input.cwd, projectCwd))
    throw new Error(
      "A Task dispatched to an Agent runs in its Project's working directory; the requested directory differs",
    );
  return {
    agentId: resolved.agentId,
    provider: resolved.provider,
    ...(resolved.modelId ? { modelId: resolved.modelId } : {}),
    ...(resolved.modelOptions
      ? { modelOptions: { ...resolved.modelOptions } }
      : {}),
    cwd: projectCwd,
    environmentId: resolved.access.environmentId,
    workspaceIsolation,
    metadata: {
      ...agentExecutionBindingMetadata(resolved),
      projectSlug: input.projectSlug,
      workspaceIsolation,
    },
  };
}

/**
 * #4005: refuses an Agent this Station does not have, for a seeded Task
 * dispatch that records the Agent without starting it. The same Agent read
 * `/chat` resolution uses; a missing Agent throws its "not found" refusal.
 */
export async function assertTaskDispatchAgentExists(
  id: string,
  orchestrationService: OrchestrationService,
): Promise<void> {
  const selectedTarget = await resolveTarget(
    {},
    undefined,
    orchestrationService,
  );
  const access = executionResolverDependencies(
    selectedTarget,
    orchestrationService,
  );
  const agent = await access.getAgent(
    await access.resolveEnvironmentAccess({
      environment: { kind: 'current' },
      agent: agentId(id),
    }),
    agentId(id),
  );
  if (agent.slug !== undefined && agent.slug !== id)
    throw new Error(`Agent '${id}' is not this Station's Agent`);
}

function sameDirectory(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return resolveFilesystemPath(left) === resolveFilesystemPath(right);
  }
}

/** #2377 slice C2b: the Environment a forwarded body names at its target. */
function relayEnvironment(target: DelegationTarget): EnvironmentRef {
  return target.relayEnvironmentId
    ? { kind: 'saved', id: environmentId(target.relayEnvironmentId) }
    : { kind: 'current' };
}

/** #2377 slice C2b: the Environment a tool's call names to this Station's route. */
function relayQuery(target: DelegationTarget): Record<string, string> {
  return target.relayEnvironmentId
    ? { environmentId: target.relayEnvironmentId }
    : {};
}

function assertVerifiedSshWorkspace(
  target: DelegationTarget,
  cwd: string,
  subject: string,
): void {
  if (!target.projectPath) {
    throw new Error(
      'The selected SSH environment has no verified workspace binding',
    );
  }
  const match = matchVerifiedRemoteProjectPath(
    cwd,
    target.projectPath,
    target.remoteHome,
  );
  if (!match.matches) {
    throw new Error(
      `${subject} does not match the verified SSH environment workspace: ${match.reason}`,
    );
  }
}

/**
 * A saved SSH Environment is authenticated only at this controlling Station:
 * the loopback tunnel is indistinguishable from a local remote caller. Check
 * the selected remote project here, then pin the forwarded workspace so both
 * current and older target Stations execute exactly the verified directory.
 */
async function pinSshDispatchWorkspace(
  target: DelegationTarget,
  executionTarget: ExecutionTarget,
): Promise<ExecutionTarget> {
  if (target.kind !== 'ssh') return executionTarget;
  if (
    executionTarget.workspace?.kind === 'project-portable' ||
    executionTarget.workspace?.kind === 'project-portable-prepared'
  ) {
    // #484 phase A (bounded scope, not a transport claim): the portable
    // intent is admitted ONLY by the receiving runtime's offer authority,
    // and this slice composes that admission on the direct-peer path only —
    // so the SSH forwarding path refuses outright instead of degrading to
    // a verified-directory execution the operator never offered.
    // Non-portable SSH delegation behavior is unchanged. A tunneled peer
    // presenting its own authorization may be admitted by a later slice
    // through the same receiver admission; this refusal is scope, not a
    // claim about transport indistinguishability.
    throw new ReceiverExecutionRefusal(
      'receiver_execution_not_offered',
      'Portable execution requires a direct peer connection; it cannot be forwarded over SSH.',
    );
  }
  if (!target.projectPath) {
    throw new Error(
      'The selected SSH environment has no verified workspace binding',
    );
  }
  const workspace = executionTarget.workspace;
  if (!workspace) {
    return {
      ...executionTarget,
      workspace: { kind: 'directory', cwd: target.projectPath },
    };
  }
  if (workspace.kind === 'directory') {
    assertVerifiedSshWorkspace(
      target,
      workspace.cwd,
      'Execution workspace directory',
    );
    return {
      ...executionTarget,
      workspace: { kind: 'directory', cwd: target.projectPath },
    };
  }

  const slug = workspace.projectSlug.trim();
  if (!slug) throw new Error('Execution workspace project must not be empty');
  const project = (await readSelectedStation(target, () =>
    getProject(target.apiBase, slug, target.requestOptions),
  )) as { workingDirectory?: string } | undefined;
  if (!project?.workingDirectory) {
    throw new Error(`Project '${slug}' has no working directory configured`);
  }
  assertVerifiedSshWorkspace(
    target,
    project.workingDirectory,
    `Project '${slug}'`,
  );
  if (workspace.cwd?.trim()) {
    assertVerifiedSshWorkspace(
      target,
      workspace.cwd.trim(),
      'Execution workspace cwd',
    );
  }
  return {
    ...executionTarget,
    workspace: { kind: 'project', projectSlug: slug, cwd: target.projectPath },
  };
}

/**
 * archive#1463: a `projectSlug` names a project in ONE Station's local
 * namespace. Slugs are generated locally, with local dedupe suffixes
 * (`project-service.ts`), so two Stations holding the same slug for the same
 * project is a coincidence — and two *different* projects can hold the same
 * slug on two machines. Resolving `input.projectSlug` against a remote
 * `target.apiBase` therefore proves only that a project by that name exists
 * there, never that it is the project the caller meant.
 *
 * The durable fix is archive#1425's portable manifest `id` as the cross-machine join
 * key; this is the honest interim. Of the two options the issue names —
 * require confirmation, or record the join as unverified — this takes the
 * second, deliberately:
 *
 * - Requiring confirmation would reject delegations that work today (every
 *   existing remote `projectSlug` caller, including agents with no operator
 *   in the loop), trading a silent wrong answer for a hard stop on the right
 *   ones. That is a bigger behavior change than the defect warrants for an
 *   interim that a later slice deletes.
 * - Recording it is the smaller change and is sufficient for the stated
 *   goal: nothing claims an identity it has not proven. The unverified join
 *   travels in the returned handle, in the discovery options, and in the
 *   started session's own metadata, so the delegation record itself carries
 *   the disclosure rather than the caller having to remember it.
 *
 * A remote match IS corroborated — and so not flagged — when the resolved
 * project's working directory matches the operator-verified project path for
 * that environment: that is a local proof, on the target machine, of which
 * directory the work lands in.
 */
async function resolveProject(
  target: DelegationTarget,
  input: Pick<DelegationEnvironmentSelection, 'projectSlug' | 'projectPath'>,
): Promise<ResolvedDelegationProject | undefined> {
  let projectPath = target.projectPath;
  let slugJoin: ResolvedDelegationProject['slugJoin'];
  if (input.projectSlug) {
    const slug = input.projectSlug;
    const project = (await readSelectedStation(target, () =>
      getProject(target.apiBase, slug, target.requestOptions),
    )) as { workingDirectory?: string } | undefined;
    if (!project?.workingDirectory) {
      throw new Error(
        `Project '${input.projectSlug}' has no working directory configured`,
      );
    }
    const verifiedPathMatch = projectPath
      ? matchVerifiedRemoteProjectPath(
          project.workingDirectory,
          projectPath,
          target.remoteHome,
        )
      : undefined;
    if (verifiedPathMatch && !verifiedPathMatch.matches) {
      throw new Error(
        `Project '${input.projectSlug}' does not match the verified environment project path: ${verifiedPathMatch.reason}`,
      );
    }
    slugJoin =
      target.kind === 'current'
        ? 'local'
        : // Keep corroboration stricter than the gate: the latter can accept
          // normalized tilde expansion, while this label records raw byte
          // equality and is never emitted for a rejected pair.
          projectPath &&
            verifiedPathMatch?.matches === true &&
            project.workingDirectory === projectPath
          ? 'directory-corroborated'
          : 'unverified-cross-machine';
    projectPath ??= project.workingDirectory;
  }
  if (!projectPath) return undefined;
  // Deliberately NOT the existence check the orchestration path gained in archive#791.
  // That issue asked for the same choice in both places, but the two are not
  // symmetric: this resolves a project belonging to `target.apiBase`, which is
  // routinely a *remote* Station reached over SSH or a tunnel. Its working
  // directory lives on that host, so an `existsSync` here would test the wrong
  // filesystem — rejecting valid remote projects whenever the path happens not
  // to exist locally, and passing invalid ones whenever it coincidentally does.
  // The remote Station applies its own check when it starts the session.
  return {
    ...(input.projectSlug ? { slug: input.projectSlug } : {}),
    path: projectPath,
    ...(slugJoin ? { slugJoin } : {}),
  };
}

async function readConnection(
  target: DelegationTarget,
  id: string,
): Promise<ConnectionConfig> {
  const response = await readJson<ApiEnvelope<ConnectionConfig>>(
    target,
    `${target.apiBase}/api/connections/${encodeURIComponent(id)}`,
    target.requestOptions,
    `Engine connection '${id}' is unavailable`,
  );
  if (!response.success || !response.data) {
    throw new Error(
      response.error || `Engine connection '${id}' is unavailable`,
    );
  }
  const connection = response.data;
  if (target.kind === 'current' && connection.kind === 'agent') {
    const refusal = managedEngineRefusalFor(
      typeof connection.config.provider === 'string'
        ? connection.config.provider
        : connection.type,
    );
    if (refusal) throw refusal;
  }
  if (connection.kind !== 'agent') {
    throw new Error(`Connection '${id}' is not an engine connection`);
  }
  if (!connection.enabled || connection.status === 'disabled') {
    throw new Error(`Engine connection '${id}' is disabled`);
  }
  if (
    (connection.status === 'missing_prerequisites' &&
      !connectionMayTryAgain(connection)) ||
    connection.status === 'error' ||
    !connection.capabilities.includes('agent-runtime')
  ) {
    const blockers = describeConnectionBlockers(connection);
    throw new Error(
      `Engine connection '${id}' is not ready for delegated work (${connection.status})${
        blockers
          ? `: ${blockers}`
          : // No prerequisite is recorded (a failed smoke, say): a fixed next
            // step, never the connection's own free text.
            `. Check this connection in Customize → Engines or run \`station connections test ${id}\``
      }`,
    );
  }
  return connection;
}

function connectionUnavailableReason(connection: AgentConnectionView): string {
  if (!connection.enabled || connection.status === 'disabled') {
    return 'Enable this engine connection in Customize → Engines before delegating work.';
  }
  if (!connection.capabilities.includes('agent-runtime')) {
    return 'This connection does not provide an agent runtime.';
  }
  if (connection.status === 'missing_prerequisites') {
    return 'Install the required runtime and finish its setup first.';
  }
  if (connection.status === 'error') {
    return 'Review this engine connection in Customize → Engines and resolve its error first.';
  }
  return 'Finish setting up this engine connection before delegating work.';
}

const MAX_DISCOVERED_TARGETS = 200;
const MAX_DISCOVERED_MODELS = 200;
const MAX_DISCOVERED_ID_LENGTH = 512;

function safeIdentifier(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_DISCOVERED_ID_LENGTH) return undefined;
  return trimmed;
}

function safeLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 200) : fallback;
}

function safeDescription(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 500) : undefined;
}

function safeModels(value: unknown): ModelOption[] {
  if (!Array.isArray(value)) return [];
  const models: ModelOption[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      models.length >= MAX_DISCOVERED_MODELS
    )
      continue;
    const record = candidate as Record<string, unknown>;
    const id = safeIdentifier(record.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      name: safeLabel(record.name, id),
      originalId: safeIdentifier(record.originalId) ?? id,
    });
  }
  return models;
}

function connectionModels(connection: AgentConnectionView): ModelOption[] {
  return safeModels(connection.runtimeCatalog?.models);
}

/**
 * #2266: whether an explicit model can be chosen for this target. For an
 * engine connection that is the adapter's declared launch capability (a
 * selector applied at start or per turn), never whether its catalog listed
 * anything: Muse applies `--model` while its catalog can be empty. A
 * connection with no declaration (an older host) and a Station-engine Agent
 * still answer from the models listed.
 */
function targetModelSelection(
  connection: AgentConnectionView | undefined,
  models: ModelOption[],
): boolean {
  // Read from another Station's answer: only the exact booleans count.
  const launch: unknown = connection?.modelLaunch;
  if (launch && typeof launch === 'object') {
    const declared = launch as Record<string, unknown>;
    return (
      declared.overrideAtStart === true || declared.overridePerTurn === true
    );
  }
  return models.length > 0;
}

/**
 * List only stable, secret-free environment selection state. Unlike target
 * discovery, this never connects an SSH profile or returns its transport and
 * verified filesystem binding.
 */
export async function discoverDelegationEnvironments(): Promise<DelegationEnvironments> {
  const [current, saved, peers, currentMachine] = await Promise.all([
    currentHandshake(),
    readSanitizedJson<ApiEnvelope<SshEnvironmentView[]>>(
      THIS_STATION,
      `${currentControlApiBase()}/api/environments/ssh`,
      trustedRequest(),
      'Saved SSH environments are unavailable',
    ),
    // Paired Stations are listed when this Station can read them; a refused
    // or failed peer read hides only the peers, never the SSH list.
    readSanitizedJson<ApiEnvelope<PeerListEntry[]>>(
      THIS_STATION,
      `${currentControlApiBase()}/api/environments/peers`,
      trustedRequest(),
      'Paired Stations are unavailable',
    ).catch(() => undefined),
    // Facts only help choose; without them the listing still answers.
    readSanitizedJson<ApiEnvelope<unknown>>(
      THIS_STATION,
      `${currentControlApiBase()}/api/system/machine`,
      trustedRequest(),
      'Machine facts are unavailable',
    )
      .then((answer) => machineFacts(answer.data))
      .catch(() => ({})),
  ]);
  if (!saved.success || !Array.isArray(saved.data)) {
    throw new Error('Saved SSH environments are unavailable');
  }

  const environments: DelegationEnvironmentOption[] = [
    {
      id: current.environmentId,
      name: 'Current environment',
      kind: 'current',
      ready: true,
      connected: true,
      ...currentMachine,
    },
  ];
  const seen = new Set([current.environmentId]);
  for (const environment of saved.data) {
    if (environments.length >= MAX_DISCOVERED_TARGETS) break;
    const id = safeIdentifier(environment.profile.environmentId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (
      saved.data.some(
        (other) => other !== environment && other.profile.environmentId === id,
      )
    ) {
      environments.push({
        id,
        name: 'Saved SSH environment',
        kind: 'ssh',
        ready: false,
        connected: false,
        unavailableReason: AMBIGUOUS_SSH_DESTINATION,
      });
      continue;
    }
    const ready = Boolean(environment.profile.verifiedProjectPath);
    environments.push({
      id,
      name: safeLabel(environment.profile.name, 'Saved SSH environment'),
      kind: 'ssh',
      ready,
      connected: environment.state.phase === 'connected',
      ...machineFacts(environment.state.machine),
      ...(!ready
        ? {
            unavailableReason:
              'Verify this SSH environment before delegating work.',
          }
        : {}),
    });
  }
  const pairedPeers =
    peers?.success && Array.isArray(peers.data) ? peers.data : [];
  for (const peer of pairedPeers) {
    if (environments.length >= MAX_DISCOVERED_TARGETS) break;
    const id = safeIdentifier(peer?.environmentId);
    // A peer that is also a saved SSH profile is that SSH entry (SSH wins).
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const readiness = safePeerReadiness(peer.readiness);
    const canOperate =
      typeof peer.scope === 'string' &&
      peer.scope.split(/\s+/).includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE);
    const online = readiness ? stationReadinessIsReady(readiness) : false;
    const ready = canOperate && (readiness ? online : true);
    const unavailableReason = !canOperate
      ? 'This paired Station did not grant orchestration:operate.'
      : readiness && !online
        ? stationReadinessReason(readiness)
        : undefined;
    environments.push({
      id,
      // Like SSH, the listing never returns the peer's transport address.
      name: safeLabel(peer.label, 'Paired Station'),
      kind: 'peer',
      ready,
      connected: online,
      ...machineFacts(peer.machine),
      ...(unavailableReason ? { unavailableReason } : {}),
    });
  }
  return { environments };
}

/** A `GET /api/environments/peers` row as this tool reads it (secret-free). */
interface PeerListEntry {
  environmentId?: unknown;
  label?: unknown;
  scope?: unknown;
  readiness?: unknown;
  machine?: unknown;
}

/** `machine` with only known facts; omitted when none are known. */
function machineFacts(value: unknown): { machine?: StationMachineFacts } {
  const machine = parseStationMachineFacts(value);
  return machine ? { machine } : {};
}

function safePeerReadiness(value: unknown): PeerStationReadiness | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (
    typeof status !== 'string' ||
    !(STATION_READINESS_STATUSES as readonly string[]).includes(status) ||
    typeof record.checkedAt !== 'number'
  )
    return undefined;
  return {
    status: status as PeerStationReadiness['status'],
    checkedAt: record.checkedAt,
    ...(record.reason === 'identity-mismatch'
      ? { reason: 'identity-mismatch' as const }
      : {}),
  };
}

/**
 * Discover a secret-free capability catalog from the exact Station selected
 * for launch. SSH remains an access adapter: its tunnel and credentials never
 * leave this server-side boundary.
 */
export async function discoverDelegationOptions(
  input: DelegationEnvironmentSelection,
  remote?: RemoteStationForwarder,
): Promise<DelegationOptions> {
  const target = await resolveTarget(input, remote);
  // #2377 slice C2b: a tool asks this Station's route, which forwards.
  if (target.relayEnvironmentId)
    return postCanonical<DelegationOptions>(
      target,
      '/api/orchestration/delegations/options',
      {
        environmentId: target.relayEnvironmentId,
        ...(input.projectSlug ? { projectSlug: input.projectSlug } : {}),
        ...(input.projectPath ? { projectPath: input.projectPath } : {}),
      },
      'Station could not discover delegation targets on the selected Station',
    );
  const project = await resolveProject(target, input);
  const [connectionEnvelope, agentEnvelope] = await Promise.all([
    readSanitizedJson<ApiEnvelope<AgentConnectionView[]>>(
      target,
      `${target.apiBase}/api/connections/agents`,
      target.requestOptions,
      'Engine connections are unavailable on the selected Station',
    ),
    readSanitizedJson<ApiEnvelope<DelegationAgentView[]>>(
      target,
      `${target.apiBase}/api/agents`,
      target.requestOptions,
      'Agents are unavailable on the selected Station',
    ),
  ]);
  if (!connectionEnvelope.success || !Array.isArray(connectionEnvelope.data)) {
    throw new Error(
      'Engine connections are unavailable on the selected Station',
    );
  }
  if (!agentEnvelope.success || !Array.isArray(agentEnvelope.data)) {
    throw new Error('Agents are unavailable on the selected Station');
  }

  // Station-engine Agents use the selected Station's model connections, not
  // an external engine's runtime catalog or the requesting Station's models.
  let stationModels: ModelOption[] = [];
  if (agentEnvelope.data.some((agent) => !agent.execution?.agentConnectionId)) {
    const inventory = await readSanitizedJson<
      ApiEnvelope<ConnectionConfig[]> & { failures?: unknown[] }
    >(
      target,
      `${target.apiBase}/api/connections/models`,
      target.requestOptions,
      'Providers are unavailable on the selected Station',
    );
    if (
      !inventory.success ||
      !Array.isArray(inventory.data) ||
      (inventory.failures?.length ?? 0) > 0
    )
      throw new Error('Providers are unavailable on the selected Station');
    stationModels = safeModels(
      inventory.data
        .filter(
          (connection) =>
            connection.kind === 'model' &&
            connection.enabled &&
            connection.status === 'ready',
        )
        .flatMap((connection) => safeModels(connection.config.modelOptions)),
    );
  }

  const connections = new Map(
    connectionEnvelope.data.flatMap((connection) => {
      const id = safeIdentifier(connection.id);
      return id ? [[id, connection] as const] : [];
    }),
  );
  const agents: DelegationTargetOption[] = agentEnvelope.data
    .flatMap((agent) => {
      const id = safeIdentifier(agent.slug);
      if (!id || id.startsWith('__')) return [];
      const connectionId = safeIdentifier(agent.execution?.agentConnectionId);
      const connection = connectionId
        ? connections.get(connectionId)
        : undefined;
      const models = connection
        ? connectionModels(connection)
        : safeModels([
            ...safeModels(agent.modelOptions),
            ...(!connectionId ? stationModels : []),
          ]);
      const defaultModel = safeIdentifier(
        agent.execution?.modelId ||
          agent.model ||
          connection?.config.defaultModel,
      );
      const description = safeDescription(agent.description);
      const profileCapabilities = agent.definitionFingerprint
        ? safeProfileCapabilities(agent.profileCapabilities)
        : undefined;
      const unsupportedProfileCapabilities = safeProfileCapabilities(
        agent.unsupportedProfileCapabilities,
      );
      const connectionReady = connection
        ? connection.enabled &&
          connection.status === 'ready' &&
          connection.capabilities.includes('agent-runtime')
        : true;
      const ready = agent.available !== false && connectionReady;
      const resolvedEngineId =
        parseEngineId(agent.engineId) ??
        (!connectionId
          ? parseEngineId('station')
          : connectionReady
            ? parseEngineId(connection?.config.engineId)
            : undefined);
      const engineName =
        safeDescription(agent.engineDisplayName) ||
        (!connectionId
          ? 'Station'
          : connectionReady
            ? safeDescription(connection?.name)
            : undefined);
      const unavailableReason =
        safeDescription(agent.unavailableReason) ||
        (connection && !connectionReady
          ? connectionUnavailableReason(connection)
          : undefined);
      return [
        {
          id,
          name: safeLabel(agent.name, id),
          ...(description ? { description } : {}),
          kind: 'agent' as const,
          ready,
          ...(profileCapabilities ? { profileCapabilities } : {}),
          ...(unsupportedProfileCapabilities
            ? { unsupportedProfileCapabilities }
            : {}),
          ...(agent.definitionFingerprint &&
          /^sha256:[0-9a-f]{64}$/.test(agent.definitionFingerprint)
            ? { definitionFingerprint: agent.definitionFingerprint }
            : {}),
          ...(agent.executionDefault === true
            ? {
                executionDefault: true,
                executionReady:
                  connectionReady &&
                  (agent.available !== false ||
                    (agent.engineDefault === true &&
                      agent.enable?.engineConnectionId === connectionId &&
                      agent.enable !== undefined)),
              }
            : {}),
          ...(connectionId ? { engineConnectionId: connectionId } : {}),
          ...(resolvedEngineId ? { engineId: resolvedEngineId } : {}),
          ...(engineName ? { engineName } : {}),
          ...(!ready && unavailableReason ? { unavailableReason } : {}),
          ...(defaultModel ? { defaultModel } : {}),
          models,
          capabilities: {
            resume: connection
              ? connection.capabilities.includes('resume')
              : true,
            interrupt: connection
              ? connection.capabilities.includes('interrupt')
              : true,
            approvals: connection
              ? connection.capabilities.includes('approvals')
              : true,
            modelSelection: targetModelSelection(connection, models),
          },
        },
      ];
    })
    .slice(0, MAX_DISCOVERED_TARGETS);

  return {
    environment: {
      id: target.environmentId,
      name: safeLabel(target.environmentName, 'Selected Station'),
      kind: target.kind,
    },
    ...(project
      ? {
          project: {
            ...(project.slug ? { slug: project.slug } : {}),
            ...(project.slugJoin ? { slugJoin: project.slugJoin } : {}),
          },
        }
      : {}),
    targets: agents,
  };
}

function handleFor(
  input: DelegateTaskInput,
  target: DelegationTarget,
  project: ResolvedDelegationProject | undefined,
  sessionId: string,
): Omit<DelegatedTaskHandle, 'target' | 'resolution'> {
  return {
    conversationId: sessionId,
    taskId: sessionId,
    sessionId,
    currentSessionId: sessionId,
    status: 'dispatched',
    environment: {
      id: target.environmentId,
      name: target.environmentName,
      kind: target.kind,
    },
    ...(project ? { project } : {}),
    ...(input.target.model?.override
      ? { model: input.target.model.override }
      : {}),
    ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
  };
}

const SESSION_BINDING_EVENTS = {
  eventMethods: ['session.started', 'session.configured'],
} as const;
const DELEGATION_STATUS_EVENTS = {
  includeLatestEvent: true,
  eventMethods: [
    'session.started',
    'session.configured',
    'session.exited',
    'session.state-changed',
    'turn.started',
    'turn.completed',
    'turn.aborted',
    'runtime.error',
    'runtime_error',
    'request.opened',
    'request.resolved',
    'request.delivery',
  ],
} as const;

async function existingSession(
  target: DelegationTarget,
  sessionId: string,
  orchestrationService?: OrchestrationService,
  readAuthority?: SessionReadAuthority,
  signal?: AbortSignal,
): Promise<{
  session?: Record<string, unknown>;
  events?: Array<Record<string, unknown>>;
} | null> {
  if (target.kind === 'current' && orchestrationService && readAuthority) {
    return (await orchestrationService.readSession(
      sessionId,
      readAuthority,
      DELEGATION_STATUS_EVENTS,
    )) as unknown as {
      session?: Record<string, unknown>;
      events?: Array<Record<string, unknown>>;
    } | null;
  }
  return readSelectedStation(target, async () => {
    try {
      return await getOrchestrationSession<{
        session?: Record<string, unknown>;
        events?: Array<Record<string, unknown>>;
      }>(target.apiBase, sessionId, {
        ...target.requestOptions,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'Session not found') {
        return null;
      }
      throw error;
    }
  });
}

function assertSessionBinding(
  detail: {
    session?: unknown;
    events?: unknown[];
  },
  target: DelegationTarget,
  expectedTarget: { kind: 'agent'; id: string },
  userId?: string,
): void {
  const metadata = sessionBinding(detail);
  const boundTarget = delegationTargetBinding(metadata);
  if (
    metadata?.environmentId !== target.environmentId ||
    boundTarget?.kind !== expectedTarget.kind ||
    boundTarget.id !== expectedTarget.id ||
    (userId !== undefined && metadata?.userId !== userId)
  ) {
    throw new Error(
      'The requested session belongs to a different environment, user, or delegation target',
    );
  }
  if (
    record(metadata?.workspaceIsolation).mode === 'worktree' &&
    !metadata?.worktree
  )
    throw legacyWorktreeContinuationRefusal();
}

function delegationTargetBinding(
  metadata: Record<string, unknown> | undefined,
): { kind: 'agent'; id: string } | undefined {
  const targetKind = metadata?.targetKind;
  const targetId = metadata?.targetId;
  if (targetKind === 'agent' && typeof targetId === 'string') {
    return { kind: 'agent', id: targetId };
  }
  return undefined;
}

function sessionBinding(detail: {
  events?: unknown[];
}): Record<string, unknown> | undefined {
  const bindingEvent = [...(detail.events ?? [])].reverse().find((value) => {
    const event = record(value);
    if (
      event.method !== 'session.configured' &&
      event.method !== 'session.started'
    ) {
      return false;
    }
    const metadata = event.metadata;
    if (!metadata || typeof metadata !== 'object') return false;
    const binding = metadata as Record<string, unknown>;
    return (
      typeof binding.environmentId === 'string' &&
      delegationTargetBinding(binding) !== undefined
    );
  });
  return record(bindingEvent).metadata as Record<string, unknown> | undefined;
}

/**
 * #484 phase A: read the server-minted portable consent marker off a
 * persisted session binding (`PORTABLE_EXECUTION_CONSENT_METADATA_KEY`,
 * stamped at dispatch and re-stamped after the reserved-key strip, so no
 * public caller can forge it — and omitting it cannot claim consent).
 * Returns the admitted consent identity, or undefined for a session that
 * never executed a portable intent (legacy and ordinary tasks).
 */
function portableConsentOfBinding(
  metadata: Record<string, unknown> | undefined,
): PortableExecutionConsentIdentity | undefined {
  return portableConsentOfStartedMetadata(metadata);
}

/**
 * #484 phase A: a follow-up effect on a marked portable session (continue,
 * respond) runs ONLY with a freshly re-admitted offer naming the SAME
 * consent identity — otherwise it refuses outright rather than silently
 * bypassing the explicit portable mode's contract across a
 * persist/recovery boundary. This preserves the mode's contract, not a
 * global confinement: unmarked sessions are unaffected, and the refusal
 * names the missing offer rather than the workspace.
 *
 * #484 continuation: the admission is minted through the trusted
 * route-bound factory (`mintPortableFollowUpAdmission`) on the actual
 * executing receiver only — after the target resolves to `current` and
 * from the thread's OWN persisted marker, never from public JSON.
 */
function requirePortableContinuationAdmission(
  marker: PortableExecutionConsentIdentity | undefined,
  admission: ReceiverExecutionAdmission | undefined,
): void {
  if (!marker) return;
  if (
    !admission ||
    admission.portableProjectId !== marker.portableProjectId ||
    admission.resourceId !== marker.resourceId
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_not_offered',
      'This portable task cannot continue without a current execution offer for its Project resource.',
    );
}

/**
 * #484 continuation: mint the fresh admission for a portable follow-up on
 * the ACTUAL executing receiver. The consent identity comes from the
 * thread's OWN persisted server-minted marker — never from the request
 * body (follow-up bodies carry no portable ids at all) and never from a
 * peer's claim — so a forged or omitted intent cannot bypass the marker's
 * guard: minting for an unmarked thread never happens (the caller returns
 * early), and minting names exactly what the thread consented to.
 *
 * A pre-incarnation (two-field) marker fails closed here with the named
 * stale outcome before any mint: its association cannot be proven, it
 * retains its history, and it requires a new explicit execution rather
 * than a silent upgrade. Returns undefined for unmarked threads (no new
 * authority is ever minted for an ordinary follow-up).
 */
async function mintPortableFollowUpAdmission(
  marker: PortableExecutionConsentIdentity | undefined,
  input: {
    receiverAdmission?: ReceiverExecutionAdmission;
    authorizeReceiverExecution?: (workspace: {
      portableProjectId: string;
      resourceId: string;
    }) => Promise<ReceiverExecutionAdmission>;
  },
): Promise<ReceiverExecutionAdmission | undefined> {
  if (!marker) return undefined;
  if (!marker.localProjectId)
    throw new ReceiverExecutionRefusal(
      'receiver_execution_consent_stale',
      RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_consent_stale,
    );
  const admission =
    input.receiverAdmission ??
    (await input.authorizeReceiverExecution?.({
      portableProjectId: marker.portableProjectId,
      resourceId: marker.resourceId,
    }));
  requirePortableContinuationAdmission(marker, admission);
  // The offer/binding/association/currency recheck runs here — after the
  // mint and before any dispatch — AND again inside the provider-effect
  // path adjacent to the adapter invocation, so a withdrawal, rebind,
  // incarnation replacement, policy change, or caller revocation that
  // lands in between refuses before the effect.
  await admission!.recheck();
  return admission;
}

/**
 * #484 continuation: scope a contribution-level admission to the ACTUAL
 * executing thread for one provider effect. The thread id is coordinated
 * only through the trusted continuation owner (the lineage-resolved
 * current session id or the adapter turn input's thread id) — never an
 * arbitrary body id. The admitted coordinate (exact cwd, project slug,
 * portable identity plus ORIGINAL incarnation) is what the effect guards
 * verify the prepared input and the persisted session against.
 */
function receiverEffectAdmissionFor(
  threadId: string,
  admission: ReceiverExecutionAdmission,
): {
  recheck: () => Promise<void>;
  admitted: {
    threadId: string;
    projectSlug: string;
    cwd: string;
    portableProjectId: string;
    resourceId: string;
    localProjectId: string;
  };
} {
  return {
    recheck: admission.recheck,
    admitted: {
      threadId,
      projectSlug: admission.admittedProject.slug,
      cwd: resolveFilesystemPath(
        receiverAdmittedCwd(admission.admittedProject),
      ),
      portableProjectId: admission.portableProjectId,
      resourceId: admission.resourceId,
      localProjectId: admission.admittedProject.localProjectId,
    },
  };
}

function taskStallEpisode(
  session: Record<string, unknown>,
): string | undefined {
  const progress = record(session.turnProgress);
  const silence = record(progress.progressSilence);
  const turnId = optionalString(progress.turnId, 256);
  const detectedAt = optionalString(silence.detectedAt, 64);
  return turnId && detectedAt
    ? JSON.stringify([turnId, detectedAt])
    : undefined;
}

function taskStatus(
  session: Record<string, unknown>,
): DelegatedTaskSnapshot['status'] {
  const lifecycle = session.lifecycleState;
  // #2540: a delegated session whose turn finished is at rest and reusable;
  // to the delegator the task is done.
  if (lifecycle === 'idle') return 'completed';
  if (
    (lifecycle === 'running' ||
      (lifecycle === undefined && session.status === 'running')) &&
    taskStallEpisode(session)
  )
    return 'stalled';
  if (
    lifecycle === 'queued' ||
    lifecycle === 'running' ||
    lifecycle === 'needs_input' ||
    lifecycle === 'review_pending' ||
    lifecycle === 'blocked' ||
    lifecycle === 'completed' ||
    lifecycle === 'failed' ||
    lifecycle === 'canceled'
  ) {
    return lifecycle;
  }
  if (session.status === 'connecting') return 'queued';
  if (session.status === 'running' || session.status === 'ready') {
    return 'running';
  }
  if (session.status === 'error') return 'failed';
  // archive#1827: a `dead` engine binding (untyped session record, hence
  // the string literal) is a terminal failure exactly like `error` — this
  // fallback only runs when `lifecycleState` is absent, and mirrors
  // `providerStatusToLifecycleState`'s equivalent branch.
  if (session.status === 'dead') return 'failed';
  if (session.status === 'closed') return 'canceled';
  return 'unknown';
}

async function loadDelegatedTask(
  input: DelegatedTaskReferenceInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<{
  target: DelegationTarget;
  detail: {
    session?: Record<string, unknown>;
    events?: Array<Record<string, unknown>>;
  };
  metadata: Record<string, unknown>;
}> {
  const readAuthority = readAuthorityForInput(input);
  const target = await resolveTarget(
    { environmentId: input.environmentId },
    remote,
    orchestrationService,
  );
  // A tool's saved-Environment call is answered by this Station's route
  // before it gets here; reading this Station's records for it would
  // silently answer the wrong Station.
  if (target.relayEnvironmentId)
    throw new Error('Delegated task lookup must go through this Station');
  localServiceRequiredInHostedMode(target, readAuthority, orchestrationService);
  const signal = input.readTimeoutMs
    ? AbortSignal.timeout(input.readTimeoutMs)
    : undefined;
  let detail = await existingSession(
    target,
    input.taskId,
    orchestrationService,
    readAuthority,
    signal,
  );
  // archive#4543 MED-1 (issue-author ruling): a delegated task's real
  // session id always carries the `task:` prefix (`delegateTask` mints
  // `task:${randomUUID()}`). A bare uuid is not a separate identity — it is
  // the same task missing its prefix — so a primary-lookup miss retries
  // once under the prefixed form and, on a hit, resolves through it exactly
  // as the prefixed call would have. `resolvedTaskId` (not `input.taskId`)
  // is what the binding check below and every downstream read must agree
  // with: `metadata.taskId` was stamped as the canonical prefixed form at
  // create time, so comparing it against the still-bare `input.taskId`
  // would immediately fail the binding check this retry just satisfied.
  let resolvedTaskId = input.taskId;
  if (!detail?.session && !input.taskId.startsWith('task:')) {
    const prefixedId = `task:${input.taskId}`;
    const prefixedDetail = await existingSession(
      target,
      prefixedId,
      orchestrationService,
      readAuthority,
      signal,
    );
    if (prefixedDetail?.session) {
      detail = prefixedDetail;
      resolvedTaskId = prefixedId;
    }
  }
  if (!detail?.session) {
    throw new Error('Delegated task not found');
  }
  const metadata = sessionBinding(detail);
  const boundUserId = metadata?.userId;
  const boundTarget = delegationTargetBinding(metadata);
  if (
    metadata?.taskId !== resolvedTaskId ||
    metadata?.environmentId !== target.environmentId ||
    !boundTarget ||
    (typeof boundUserId === 'string' &&
      !sameOwner(boundUserId, readAuthority.userId))
  ) {
    throw new Error(
      'The requested task does not match a delegated-task binding in the selected environment',
    );
  }
  // The recorded start names its parent for Station; the summary names it only
  // for a reader who may see it (`asking-chat.ts`).
  const shownParent = safeIdentifier(
    record(detail.session.delegation).parentTaskId,
  );
  const { parentTaskId: _recorded, ...binding } = metadata;
  const shown = {
    ...binding,
    ...(shownParent ? { parentTaskId: shownParent } : {}),
  };
  const conversationId = delegatedConversationId(metadata, resolvedTaskId);
  if (
    target.kind === 'current' &&
    orchestrationService &&
    typeof orchestrationService.readCurrentConversationSession === 'function'
  ) {
    const current = await orchestrationService.readCurrentConversationSession(
      conversationId,
      readAuthority,
    );
    if (!current?.session) {
      throw new Error('Delegated task current session not found');
    }
    return {
      target,
      detail: {
        session: current.session as unknown as Record<string, unknown>,
        events: current.events as unknown as Array<Record<string, unknown>>,
      },
      // The binding belongs to the durable Conversation. A child Session is
      // intentionally not required to repeat legacy task metadata.
      metadata: shown,
    };
  }
  return { target, detail, metadata: shown };
}

/** Whether this Conversation can accept a follow-up without competing work. */
function conversationCanAcceptFollowUp(
  status: DelegatedTaskSnapshot['status'],
): boolean {
  // A stopped child is replaced by continuation; a queued child can accept
  // its next turn. A running/approval/blocked child is deliberately busy and
  // must be supervised rather than given a concurrent turn.
  //
  // "Stopped" is asked of the lifecycle contract rather than spelled out as
  // `completed || failed || canceled` here. The contract DERIVES it from the
  // transition map — a state is stopped when every transition it permits
  // re-enters the active lifecycle — and its docblock names this exact use:
  // "a stopped state records a run outcome". A hand-listed set can only
  // answer for the states it was written beside: add one to the contract and
  // this reports it as unable to continue, silently, which for a CAPABILITY
  // is the quiet direction to be wrong in. `queued` is named separately
  // because it is deliberately NOT stopped — nothing has run yet — and is the
  // one active state that can still take the next turn.
  //
  // `unknown` is not a lifecycle state and falls out as `false`: the claim is
  // made only for a state the contract recognizes.
  return (
    isSessionLifecycleState(status) &&
    (status === 'queued' || isSessionLifecycleStateAtRest(status))
  );
}

/**
 * The delegation API keeps `taskId` only as a read-compatible alias. Child
 * Session lineage may be introduced independently, so every projection first
 * prefers the durable Conversation identity stamped by the owning service.
 */
function delegatedConversationId(
  metadata: Record<string, unknown>,
  fallback: string,
): string {
  return (
    safeIdentifier(metadata.conversationId) ??
    safeIdentifier(metadata.taskId) ??
    fallback
  );
}

/**
 * Derive the delegate seam's task snapshot. Exported for its unit tests;
 * production callers go through `observeDelegatedTask` and friends below.
 */
export function snapshotFor(options: {
  target: DelegationTarget;
  detail: {
    session?: Record<string, unknown>;
    events?: Array<Record<string, unknown>>;
  };
  metadata: Record<string, unknown>;
}): DelegatedTaskSnapshot {
  const session = options.detail.session!;
  const events = options.detail.events ?? [];
  const resolvedRequests = new Set(
    events
      .filter((event) => event.method === 'request.resolved')
      .map((event) => event.requestId),
  );
  const pendingRequest = [...events]
    .reverse()
    .find(
      (event) =>
        event.method === 'request.opened' &&
        typeof event.requestId === 'string' &&
        !resolvedRequests.has(event.requestId),
    );
  const lastEvent = events.at(-1);
  const status = taskStatus(session);
  const stallEpisode =
    status === 'stalled' ? taskStallEpisode(session) : undefined;
  const capabilityDelivery = delegatedCapabilityDelivery(events);
  const sessionId = String(session.threadId ?? options.metadata.taskId);
  const conversationId = delegatedConversationId(options.metadata, sessionId);
  return {
    conversationId,
    taskId: String(options.metadata.taskId),
    sessionId,
    currentSessionId: sessionId,
    status,
    ...(stallEpisode ? { stallEpisode } : {}),
    environment: {
      id: options.target.environmentId,
      name:
        typeof options.metadata.environmentName === 'string'
          ? options.metadata.environmentName
          : options.target.environmentName,
      kind: options.target.kind,
    },
    target: delegationTargetBinding(options.metadata)!,
    ...(typeof session.provider === 'string'
      ? { provider: session.provider }
      : {}),
    ...(typeof session.model === 'string' ? { model: session.model } : {}),
    ...(typeof options.metadata.projectSlug === 'string'
      ? { projectSlug: options.metadata.projectSlug }
      : {}),
    ...(typeof options.metadata.parentTaskId === 'string'
      ? { parentTaskId: options.metadata.parentTaskId }
      : {}),
    eventCount:
      typeof session.eventCount === 'number'
        ? session.eventCount
        : events.length,
    // The delivery disclosure is derived from the same event log folded above
    // — absent when the session carries no capability receipts at all (an
    // agent-less session or a target Station predating the field).
    ...(capabilityDelivery ? { capabilityDelivery } : {}),
    ...(lastEvent && typeof lastEvent.method === 'string'
      ? {
          lastEvent: {
            method: lastEvent.method,
            ...(typeof lastEvent.createdAt === 'string'
              ? { createdAt: lastEvent.createdAt }
              : {}),
          },
        }
      : {}),
    // #2269: forwarded canonical facts only — the serving Station's own
    // watchdog observation joined to the owning adapter's declaration
    // (`supervision`), plus its typed terminal attribution (`reason`).
    // Never request metadata, never raw logs. Absent is honest unknown.
    ...(() => {
      const supervision = delegatedTurnSupervision(session, events);
      return supervision ? { supervision } : {};
    })(),
    ...(() => {
      const reason = delegatedTaskReason(session, events);
      return reason ? { reason } : {};
    })(),
    // #2269: only a vocabulary value the contract recognizes crosses the
    // seam — a forged or misspelled transition reason is dropped, never
    // relayed as fact.
    ...(isSessionTransitionReason(session.transitionReason)
      ? { transitionReason: session.transitionReason }
      : {}),
    ...(() => {
      const lastDecision = delegatedLastDecision(events);
      if (!lastDecision) return {};
      const earlier = delegatedEarlierUnacknowledgedDecisions(
        events,
        lastDecision.requestId,
      );
      return {
        lastDecision,
        ...(earlier.length > 0
          ? { earlierUnacknowledgedDecisions: earlier }
          : {}),
      };
    })(),
    ...(pendingRequest
      ? {
          pendingRequest: {
            id: String(pendingRequest.requestId),
            ...(typeof pendingRequest.title === 'string'
              ? { title: pendingRequest.title }
              : {}),
            ...(typeof pendingRequest.requestType === 'string'
              ? { type: pendingRequest.requestType }
              : {}),
            // `delegatedInputAnswers`: the request's own event identity, so a
            // sender can bind an answer to exactly this request, and the
            // question as the shared presentation renders it locally.
            ...(typeof pendingRequest.eventId === 'string'
              ? { eventId: pendingRequest.eventId }
              : {}),
            ...pendingRequestPresentation(pendingRequest),
            // The TARGET Station's own observation, forwarded as-is. Never
            // re-derived here: this process holds neither that environment's
            // adapter registry nor its thread attachments (ADR 0012).
            answerability: normalizeRequestAnswerability(session.answerability),
          },
        }
      : {}),
    canInterrupt:
      status === 'queued' || status === 'running' || status === 'stalled',
    resumable: conversationCanAcceptFollowUp(status),
  };
}

/**
 * The open request's shared presentation and adapter-supplied approval scope.
 */
function pendingRequestPresentation(
  event: Record<string, unknown>,
): ToolApprovalChoiceLimits & {
  body?: string;
  allowedDecisions?: AllowedApprovalDecision[];
} {
  const request = presentableOpenRequest(event);
  if (!request) return {};
  const body = presentOpenRequest(request).body;
  const allowedDecisions = approvalChoicesOutsideOwnerChat(
    readAllowedApprovalDecisions(event.allowedDecisions),
  )?.filter(
    (choice) =>
      choice.decision === 'cancel' ||
      (!choice.requiresApprovalMode && !choice.sessionGrantScope),
  );
  return {
    ...(allowedDecisions ? { allowedDecisions } : {}),
    ...(body ? { body } : {}),
    ...(allowedDecisions
      ? {
          ...(!allowedDecisions.some(
            ({ decision }) => decision === 'acceptForSession',
          )
            ? { singleCallApproval: true as const }
            : {}),
          ...(!allowedDecisions.some(({ decision }) => decision === 'accept')
            ? { approvalOnceUnavailable: true as const }
            : {}),
        }
      : {}),
  };
}

/**
 * The fields the presentation reads, each checked off a parsed event record:
 * a known `requestType`, a string `title` (or none), a string `description`
 * and an object `payload` only when present in those shapes.
 */
function presentableOpenRequest(
  event: Record<string, unknown>,
): PresentableOpenRequest | undefined {
  if (event.method !== 'request.opened') return undefined;
  const requestType = event.requestType;
  if (
    requestType !== 'approval' &&
    requestType !== 'permission' &&
    requestType !== 'confirmation' &&
    requestType !== 'input'
  )
    return undefined;
  const payload = event.payload;
  return {
    requestType,
    title: typeof event.title === 'string' ? event.title : '',
    ...(typeof event.description === 'string'
      ? { description: event.description }
      : {}),
    ...(payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { payload: payload as Record<string, unknown> }
      : {}),
  };
}

function parseTaskEventCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  if (!cursor.startsWith(TASK_EVENT_CURSOR_PREFIX)) {
    throw new Error('Invalid task event cursor');
  }
  const value = cursor.slice(TASK_EVENT_CURSOR_PREFIX.length);
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    throw new Error('Invalid task event cursor');
  }
  const sequence = Number(value);
  if (!Number.isSafeInteger(sequence)) {
    throw new Error('Invalid task event cursor');
  }
  return sequence;
}

/**
 * #5077: the bound for a task event cursor is the thread's highest per-thread
 * `sequence`, not its event count: compaction can leave gaps, so a valid
 * sequence can exceed the count. A page from a host that predates
 * `highWaterSequence` has a gap-free log, where the count is the high water.
 * The count is read apart from the page, so it is not compared with the
 * high water: an append landing between the two reads would fail a sound page.
 */
function taskEventHighWater(
  page: Pick<RawTaskEventPage, 'highWaterSequence'>,
  eventCount: number,
): number {
  if (page.highWaterSequence === undefined) return eventCount;
  const highWater = optionalCount(page.highWaterSequence);
  if (highWater === undefined) {
    throw new Error('The selected Station returned invalid task event state');
  }
  return highWater;
}

function taskEventCursor(sequence: number): string {
  return `${TASK_EVENT_CURSOR_PREFIX}${sequence}`;
}

function taskEventLimit(limit: number | undefined): number {
  const resolved = limit ?? DEFAULT_TASK_EVENT_LIMIT;
  if (
    !Number.isSafeInteger(resolved) ||
    resolved < 1 ||
    resolved > MAX_TASK_EVENT_LIMIT
  ) {
    throw new Error(
      `Task event limit must be between 1 and ${MAX_TASK_EVENT_LIMIT}`,
    );
  }
  return resolved;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function optionalString(value: unknown, maxLength = 512): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

/**
 * `optionalString`, but bounded in code points (as the adapters bound their
 * titles) and a cut ends in "…" within `maxLength`, so a reader knows the
 * text went on: a request title's tail can be what matters.
 */
function markedString(value: unknown, maxLength: number): string | undefined {
  const text = optionalString(value, Number.POSITIVE_INFINITY);
  if (!text) return text;
  const points = Array.from(text);
  if (points.length <= maxLength) return text;
  return `${points.slice(0, maxLength - 1).join('')}\u2026`;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/**
 * #225: the usage fields a delegated-task event carries, keyed by the
 * canonical `TokenUsageUpdatedEvent` so a field added to the contract is a
 * compile error here instead of a silent drop. Pricing, serving routes and
 * served-model observations stay on canonical usage records. This projection
 * carries token counters and context occupancy. `reportedCostUsd` has a per-provider scope (per-turn
 * versus cumulative) that this per-event projection cannot state;
 * `reportedCost` is a cost in the engine's own unit, not a counter, and stays
 * on the canonical event too.
 */
type DelegatedUsageField = Exclude<
  keyof TokenUsageUpdatedEvent,
  | keyof CanonicalRuntimeEventBase
  | 'method'
  | 'pricingSnapshot'
  | 'servingRoute'
  | 'servedModelObservation'
  | 'reportedCostUsd'
  | 'reportedCost'
>;

const DELEGATED_USAGE_FIELD_PROJECTORS: {
  readonly [K in DelegatedUsageField]-?: (
    value: unknown,
  ) => TokenUsageUpdatedEvent[K];
} = {
  promptTokens: optionalNumber,
  completionTokens: optionalNumber,
  reasoningTokens: optionalNumber,
  totalTokens: optionalNumber,
  cacheReadTokens: optionalNumber,
  cacheWriteTokens: optionalNumber,
  cacheWriteTokens5m: optionalNumber,
  cacheWriteTokens1h: optionalNumber,
  // Opaque provider text, never enumerated. Over-long text is omitted, not
  // cut: a truncated tier would read as a different, plausible tier.
  serviceTier: (value) => {
    const tier = optionalString(value, 65);
    return tier && tier.length <= 64 ? tier : undefined;
  },
  contextTokens: optionalNumber,
  contextWindowTokens: optionalNumber,
  contextPercent: (value) => {
    const percent = optionalNumber(value);
    return percent !== undefined && percent <= 100 ? percent : undefined;
  },
};

function optionalCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function visibleText(value: unknown): { text?: string; truncated?: true } {
  // A reply stored out of line (event-content-spill) shows its preview,
  // honestly marked truncated.
  if (isRuntimeEventContentRef(value))
    return value.preview ? { text: value.preview, truncated: true } : {};
  if (typeof value !== 'string' || !value) return {};
  if (value.length <= MAX_TASK_EVENT_TEXT) return { text: value };
  return { text: value.slice(0, MAX_TASK_EVENT_TEXT), truncated: true };
}

function commonTaskEvent(
  sequence: number,
  event: Record<string, unknown>,
): Omit<DelegatedTaskEvent, 'kind'> {
  return {
    sequence,
    method: optionalString(event.method, 128) ?? 'runtime.event',
    ...(optionalString(event.eventId)
      ? { eventId: optionalString(event.eventId) }
      : {}),
    ...(optionalString(event.createdAt, 64)
      ? { createdAt: optionalString(event.createdAt, 64) }
      : {}),
    ...(optionalString(event.turnId)
      ? { turnId: optionalString(event.turnId) }
      : {}),
    // #2324: forwarded, never inferred from a turn id or a missing prompt.
    ...(typeof event.method === 'string' &&
    isProviderTriggeredTurn({
      method: event.method,
      metadata:
        event.metadata && typeof event.metadata === 'object'
          ? (event.metadata as Record<string, unknown>)
          : undefined,
    })
      ? { trigger: PROVIDER_TURN_TRIGGER }
      : {}),
  };
}

/**
 * Convert canonical runtime history into the deliberately small remote-control
 * vocabulary. Raw prompt, reasoning, metadata, tool input/output, request
 * payload/response, error, path, and extension fields are not copied. Assistant
 * text and request titles remain bounded display content, not scrubbed text:
 * a worker can still include paths or sensitive details in those strings.
 */
export function projectDelegatedTaskEvent(
  sequence: number,
  rawEvent: unknown,
): DelegatedTaskEvent {
  const event = record(rawEvent);
  const common = commonTaskEvent(sequence, event);
  const acpFailure = describeAcpTurnStopFailure(event);
  if (acpFailure)
    return {
      ...common,
      kind: 'runtime',
      severity: 'error',
      text: acpFailure.message,
      retriable: false,
    };
  switch (event.method) {
    case 'content.text-delta':
      return { ...common, kind: 'message', ...visibleText(event.delta) };
    case 'turn.completed':
      return {
        ...common,
        kind: 'message',
        status: 'completed',
        ...visibleText(event.outputText),
      };
    case 'content.reasoning-delta':
    case 'extension.notification':
      return { ...common, kind: 'activity' };
    case 'tool.started':
      return {
        ...common,
        kind: 'tool',
        status: 'running',
        ...(optionalString(event.toolName)
          ? { toolName: optionalString(event.toolName) }
          : {}),
      };
    case 'tool.progress':
      return {
        ...common,
        kind: 'tool',
        status: 'running',
        ...(optionalNumber(event.progress) !== undefined
          ? { progress: optionalNumber(event.progress) }
          : {}),
      };
    case 'tool.completed':
      return {
        ...common,
        kind: 'tool',
        status: optionalString(event.status, 32) ?? 'completed',
        ...(optionalString(event.toolName)
          ? { toolName: optionalString(event.toolName) }
          : {}),
      };
    case 'request.opened':
      return {
        ...common,
        kind: 'request',
        status: 'open',
        ...(optionalString(event.requestId)
          ? { requestId: optionalString(event.requestId) }
          : {}),
        ...(optionalString(event.requestType, 32)
          ? { requestType: optionalString(event.requestType, 32) }
          : {}),
        ...(markedString(event.title, 200)
          ? { title: markedString(event.title, 200) }
          : {}),
      };
    case 'request.resolved':
      return {
        ...common,
        kind: 'request',
        status: optionalString(event.status, 32) ?? 'resolved',
        ...(optionalString(event.requestId)
          ? { requestId: optionalString(event.requestId) }
          : {}),
      };
    case 'request.delivery':
      // #2880: the engine-side fate of a recorded decision, kept apart from
      // the decision itself.
      return {
        ...common,
        kind: 'request',
        status:
          event.outcome === 'acknowledged' ? 'acknowledged' : 'unacknowledged',
        ...(optionalString(event.requestId)
          ? { requestId: optionalString(event.requestId) }
          : {}),
        ...(event.reason === 'invalid-reply' ||
        event.reason === 'no-acknowledgement'
          ? { reason: event.reason }
          : {}),
      };
    case 'runtime.error': {
      const usageLimit = nativeUsageLimitReason(event);
      const startupGuidance =
        usageLimit?.detail ??
        engineStartupFailureGuidance(event.code) ??
        delegatedRuntimeFailureGuidance(event.code);
      if (startupGuidance)
        return {
          ...common,
          kind: 'runtime',
          severity: 'error',
          text: startupGuidance,
          retriable: false,
        };
      // #2265: a classified provider-plan quota exhaustion projects fixed
      // actionable copy plus re-validated bounded facts instead of the
      // generic line. Anything else — unknown codes, forged details, raw
      // text — stays the redacted generic.
      if (
        typeof event.code === 'string' &&
        event.code === PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE
      ) {
        const facts = providerQuotaFactsFromDetails(event.details);
        if (facts) {
          return {
            ...common,
            kind: 'runtime',
            severity: 'error',
            text: formatProviderQuotaEventText(facts),
            quotaWindow: facts.quotaWindow,
            resetReported: facts.resetReported,
            ...(facts.retryAfterMs !== undefined
              ? { retryAfterMs: facts.retryAfterMs }
              : {}),
            ...(typeof event.retriable === 'boolean'
              ? { retriable: event.retriable }
              : {}),
          };
        }
      }
      return {
        ...common,
        kind: 'runtime',
        severity: 'error',
        text:
          event.provider === 'acp'
            ? ACP_UNKNOWN_FAILURE_GUIDANCE
            : 'The delegated runtime reported an error.',
        ...(typeof event.retriable === 'boolean'
          ? { retriable: event.retriable }
          : {}),
      };
    }
    case 'runtime.warning':
      return {
        ...common,
        kind: 'runtime',
        severity: 'warning',
        text: 'The delegated runtime reported a warning.',
      };
    case 'token-usage.updated': {
      const usage = Object.fromEntries(
        Object.entries(DELEGATED_USAGE_FIELD_PROJECTORS).map(
          ([field, project]) => [field, project(event[field])],
        ),
      );
      return {
        ...common,
        kind: 'usage',
        ...Object.fromEntries(
          Object.entries(usage).filter(([, value]) => value !== undefined),
        ),
      };
    }
    case 'flow.gate-verdict':
    case 'policy.stop-verdict':
      return {
        ...common,
        kind: 'gate',
        ...(optionalString(event.verdict, 32)
          ? { verdict: optionalString(event.verdict, 32) }
          : {}),
        ...(optionalString(event.gateId)
          ? { gateId: optionalString(event.gateId) }
          : {}),
        ...(optionalString(event.runId)
          ? { runId: optionalString(event.runId) }
          : {}),
      };
    case 'flow.run-attached':
      return {
        ...common,
        kind: 'lifecycle',
        ...(optionalString(event.runId)
          ? { runId: optionalString(event.runId) }
          : {}),
      };
    case 'workflow.state-changed':
      return {
        ...common,
        kind: 'lifecycle',
        ...(optionalString(event.status, 32)
          ? { status: optionalString(event.status, 32) }
          : {}),
        ...(optionalString(event.phase, 64)
          ? { phase: optionalString(event.phase, 64) }
          : {}),
      };
    case 'plan.updated': {
      const counts: Record<string, number> = {};
      if (Array.isArray(event.entries)) {
        for (const entry of event.entries.slice(0, 500)) {
          const status = optionalString(record(entry).status, 32);
          if (status) counts[status] = (counts[status] ?? 0) + 1;
        }
      }
      return { ...common, kind: 'plan', counts };
    }
    case 'platform.mutation':
      return {
        ...common,
        kind: 'tool',
        ...(optionalString(event.tool)
          ? { toolName: optionalString(event.tool) }
          : {}),
        ...(optionalString(event.outcome, 32)
          ? { status: optionalString(event.outcome, 32) }
          : {}),
      };
    case 'session.state-changed':
      return {
        ...common,
        kind: 'lifecycle',
        ...(optionalString(event.to, 32)
          ? { state: optionalString(event.to, 32) }
          : {}),
        ...(optionalString(event.from, 32)
          ? { previousState: optionalString(event.from, 32) }
          : {}),
      };
    case 'session.exited':
    case 'turn.aborted':
      return { ...common, kind: 'lifecycle', status: 'stopped' };
    case 'turn.started':
      return { ...common, kind: 'lifecycle', status: 'running' };
    default:
      return { ...common, kind: 'lifecycle' };
  }
}

interface RawTaskEventPage {
  session?: Record<string, unknown>;
  events?: Array<{ sequence?: unknown; event?: unknown }>;
  hasMore?: unknown;
  nextSequence?: unknown;
  highWaterSequence?: unknown;
}

function taskTargetFromDelegation(
  delegation: Record<string, unknown>,
): DelegatedTaskSnapshot['target'] | undefined {
  const kind = delegation.targetKind;
  const id = optionalString(delegation.targetId);
  // The launch binding event uses `agent`, while the canonical orchestration
  // summary names the same external target `agent-app`. Both remain one public
  // delegated-task target: an Agent. Keep accepting only those two explicit
  // production shapes; task/environment/read-authority checks stay separate.
  if ((kind === 'agent' || kind === 'agent-app') && id) {
    return { kind: 'agent', id };
  }
  return undefined;
}

function delegatedTaskListLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TASK_LIST_LIMIT;
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_TASK_LIST_LIMIT
  ) {
    throw new Error(
      `Delegated task list limit must be between 1 and ${MAX_TASK_LIST_LIMIT}`,
    );
  }
  return value;
}

function delegatedTaskCandidate(
  rawSession: unknown,
  environmentId: string,
  readablePeerTasks: ReadonlySet<string> | undefined,
): Record<string, unknown> | undefined {
  const session = record(rawSession);
  const delegation = record(session.delegation);
  const taskId = safeIdentifier(delegation.taskId);
  const threadId = safeIdentifier(session.threadId);
  if (
    !taskId ||
    taskId !== threadId ||
    (readablePeerTasks && !readablePeerTasks.has(taskId)) ||
    delegation.environmentId !== environmentId ||
    !taskTargetFromDelegation(delegation)
  ) {
    return undefined;
  }
  return session;
}

async function verifyDelegatedTaskListItem(options: {
  target: DelegationTarget;
  session: Record<string, unknown>;
  readAuthority: SessionReadAuthority;
  orchestrationService?: OrchestrationService;
}): Promise<DelegatedTaskListItem | undefined> {
  const taskId = safeIdentifier(record(options.session.delegation).taskId);
  if (!taskId) return undefined;

  let page: RawTaskEventPage | undefined;
  try {
    page =
      options.target.kind === 'current' && options.orchestrationService
        ? (((await options.orchestrationService.readSessionEventPage(taskId, {
            afterSequence: 0,
            limit: TASK_BINDING_EVENT_LIMIT,
            authority: options.readAuthority,
          })) as RawTaskEventPage | null) ?? undefined)
        : await readSelectedStation(options.target, () =>
            getOrchestrationSessionEventPage<RawTaskEventPage>(
              options.target.apiBase,
              taskId,
              { afterSequence: 0, limit: TASK_BINDING_EVENT_LIMIT },
              options.target.requestOptions,
            ),
          );
  } catch {
    return undefined;
  }
  if (!page || !Array.isArray(page.events)) return undefined;

  const events = page.events.map((entry) => record(entry.event));
  const metadata = sessionBinding({ events });
  const boundTarget = delegationTargetBinding(metadata);
  const boundTargetId = safeIdentifier(boundTarget?.id);
  const boundUserId = metadata?.userId;
  if (
    metadata?.taskId !== taskId ||
    metadata?.environmentId !== options.target.environmentId ||
    !boundTarget ||
    !boundTargetId ||
    (options.target.kind !== 'peer' &&
      typeof boundUserId === 'string' &&
      !sameOwner(boundUserId, options.readAuthority.userId))
  ) {
    return undefined;
  }

  const session = record(page.session);
  if (safeIdentifier(session.threadId) !== taskId) return undefined;
  const eventCount = optionalCount(session.eventCount);
  if (eventCount === undefined) return undefined;
  const status = taskStatus(session);
  const lastEventMethod = optionalString(session.lastEventMethod, 128);
  const lastEventAt = optionalString(session.lastEventAt, 64);
  const provider = safeIdentifier(session.provider);
  const model = safeIdentifier(session.model);
  const projectSlug = safeIdentifier(metadata.projectSlug);
  // From the reader's own summary, like `loadDelegatedTask`.
  const parentTaskId = safeIdentifier(record(session.delegation).parentTaskId);

  return {
    conversationId: taskId,
    taskId,
    sessionId: taskId,
    currentSessionId: taskId,
    status,
    environment: {
      id: options.target.environmentId,
      name: safeLabel(options.target.environmentName, 'Selected environment'),
      kind: options.target.kind,
    },
    target: { kind: boundTarget.kind, id: boundTargetId },
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(projectSlug ? { projectSlug } : {}),
    ...(parentTaskId ? { parentTaskId } : {}),
    eventCount,
    ...(lastEventMethod
      ? {
          lastEvent: {
            method: lastEventMethod,
            ...(lastEventAt ? { createdAt: lastEventAt } : {}),
          },
        }
      : {}),
    canInterrupt:
      status === 'queued' || status === 'running' || status === 'stalled',
    resumable: conversationCanAcceptFollowUp(status),
  };
}

/**
 * Verify the task, environment and Agent against the first event page.
 * For a paired Station, the sender's Activity controls caller visibility.
 * Local and SSH tasks use the user binding on the event page.
 */
export async function listDelegatedTasks(
  input: DelegatedTaskListInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<DelegatedTaskInventory> {
  const limit = delegatedTaskListLimit(input.limit);
  const readAuthority = readAuthorityForInput(input);
  const target = await resolveTarget(
    { environmentId: input.environmentId },
    remote,
    orchestrationService,
  );
  // #2377 slice C2b: a tool asks this Station's route, which forwards.
  if (target.relayEnvironmentId) {
    const query = new URLSearchParams({
      ...relayQuery(target),
      ...(input.limit !== undefined ? { limit: String(input.limit) } : {}),
    }).toString();
    return getCanonical<DelegatedTaskInventory>(
      target,
      `/api/orchestration/delegations?${query}`,
      'Delegated task inventory is unavailable on the selected Station',
    );
  }
  localServiceRequiredInHostedMode(target, readAuthority, orchestrationService);
  let rawSessions: unknown;
  try {
    rawSessions =
      target.kind === 'current' && orchestrationService
        ? await orchestrationService.listSessionReadModel(readAuthority, {
            purpose: 'delegated-task-inventory',
          })
        : await readSelectedStation(target, () =>
            listOrchestrationSessions(target.apiBase, target.requestOptions),
          );
  } catch (error) {
    // #2708: this Station's own refusal (the station-control guard answering
    // the local control API) rides as a cause; a peer's answer does not.
    const message =
      'Delegated task inventory is unavailable on the selected Station';
    const cause =
      target.kind === 'current' &&
      error instanceof StationHttpError &&
      error.code
        ? new LocalStationRefusal(error.code, error.message)
        : undefined;
    throw new Error(
      transportFailureMessage(error, message),
      cause ? { cause } : undefined,
    );
  }
  if (!Array.isArray(rawSessions)) {
    throw new Error(
      'Delegated task inventory is unavailable on the selected Station',
    );
  }

  // A peer records the receiving delegation device as the owner. Only the
  // sender's Activity records say which of its users may see those tasks.
  // Filter before the scan limit so another user's tasks cannot crowd ours out.
  let readablePeerTasks: Set<string> | undefined;
  if (target.kind === 'peer') {
    readablePeerTasks = new Set<string>();
    const activity =
      await orchestrationService?.listPeerDelegationActivity(readAuthority);
    for (const { delegation } of activity ?? []) {
      if (
        delegation?.environmentKind === 'peer' &&
        delegation.environmentId === target.environmentId
      )
        readablePeerTasks.add(delegation.taskId);
    }
  }
  const candidates = rawSessions
    .map((session) =>
      delegatedTaskCandidate(session, target.environmentId, readablePeerTasks),
    )
    .filter((session): session is Record<string, unknown> => Boolean(session))
    .sort((left, right) =>
      (optionalString(right.updatedAt, 64) ?? '').localeCompare(
        optionalString(left.updatedAt, 64) ?? '',
      ),
    );
  const scanLimited = candidates.length > MAX_TASK_LIST_SCAN;
  const scanned = candidates.slice(0, MAX_TASK_LIST_SCAN);
  const tasks: DelegatedTaskListItem[] = [];

  for (let index = 0; index < scanned.length; index += TASK_LIST_VERIFY_BATCH) {
    const batch = await Promise.all(
      scanned.slice(index, index + TASK_LIST_VERIFY_BATCH).map((session) =>
        verifyDelegatedTaskListItem({
          target,
          session,
          readAuthority,
          orchestrationService,
        }),
      ),
    );
    tasks.push(
      ...batch.filter(
        (task): task is DelegatedTaskListItem => task !== undefined,
      ),
    );
    if (tasks.length > limit) break;
  }

  return {
    environment: {
      id: target.environmentId,
      name: safeLabel(target.environmentName, 'Selected environment'),
      kind: target.kind,
    },
    tasks: tasks.slice(0, limit),
    truncated: scanLimited || tasks.length > limit,
  };
}

/** Read one bounded, secret-minimized page of delegated task activity. */
export async function observeDelegatedTaskEvents(
  input: DelegatedTaskEventsInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<DelegatedTaskEventPage> {
  const afterSequence = parseTaskEventCursor(input.cursor);
  const limit = taskEventLimit(input.limit);
  const readAuthority = readAuthorityForInput(input);
  const selectedTarget = await resolveTarget(
    { environmentId: input.environmentId },
    remote,
    orchestrationService,
  );
  localServiceRequiredInHostedMode(
    selectedTarget,
    readAuthority,
    orchestrationService,
  );
  if (selectedTarget.kind !== 'current' || !orchestrationService) {
    const query = new URLSearchParams({
      ...relayQuery(selectedTarget),
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.limit !== undefined ? { limit: String(input.limit) } : {}),
    }).toString();
    return normalizeDelegatedIdentity(
      await getCanonical<DelegatedTaskEventPage>(
        selectedTarget,
        `/api/orchestration/delegations/${encodeURIComponent(input.taskId)}/events${
          query ? `?${query}` : ''
        }`,
        'The selected Station could not read delegated task events',
      ),
    );
  }
  const loaded = await loadDelegatedTask(input, orchestrationService, remote);
  const currentSessionId = optionalString(loaded.detail.session?.threadId);
  if (!currentSessionId) {
    throw new Error('Delegated task current session has no identity');
  }
  const page =
    loaded.target.kind === 'current' && orchestrationService
      ? await orchestrationService.readSessionEventPage(currentSessionId, {
          afterSequence,
          limit,
          authority: readAuthority,
        })
      : await readSelectedStation(loaded.target, () =>
          getOrchestrationSessionEventPage<RawTaskEventPage>(
            loaded.target.apiBase,
            currentSessionId,
            { afterSequence, limit },
            loaded.target.requestOptions,
          ),
        );
  if (!page) {
    throw new Error('Delegated task not found');
  }
  const session = record(page.session);
  const eventCount = optionalCount(session.eventCount);
  if (eventCount === undefined) {
    throw new Error('The selected Station returned invalid task event state');
  }
  const highWaterSequence = taskEventHighWater(page, eventCount);
  if (afterSequence > highWaterSequence) {
    throw new Error(
      'The task event cursor is ahead of the available task history; restart without a cursor',
    );
  }
  const rawNextSequence = optionalCount(page.nextSequence);
  if (
    rawNextSequence === undefined ||
    rawNextSequence < afterSequence ||
    rawNextSequence > highWaterSequence ||
    !Array.isArray(page.events) ||
    page.events.length > limit ||
    typeof page.hasMore !== 'boolean'
  ) {
    throw new Error('The selected Station returned invalid task event state');
  }
  let previousSequence = afterSequence;
  const events = page.events.map((entry) => {
    const sequence = optionalCount(entry.sequence);
    if (
      sequence === undefined ||
      sequence <= previousSequence ||
      sequence > rawNextSequence
    ) {
      throw new Error('The selected Station returned invalid task event state');
    }
    previousSequence = sequence;
    return projectDelegatedTaskEvent(sequence, entry.event);
  });
  if (
    previousSequence !== rawNextSequence ||
    (page.hasMore && events.length === 0)
  ) {
    throw new Error('The selected Station returned invalid task event state');
  }
  const status = taskStatus(session);
  if (optionalString(session.threadId) !== currentSessionId) {
    throw new Error(
      'The selected Station returned a different current Session',
    );
  }
  const snapshot = snapshotFor(loaded);
  return {
    conversationId: snapshot.conversationId,
    taskId: snapshot.taskId,
    sessionId: currentSessionId,
    currentSessionId,
    status,
    environment: {
      id: loaded.target.environmentId,
      name: loaded.target.environmentName,
      kind: loaded.target.kind,
    },
    target: snapshot.target,
    ...(optionalString(session.provider)
      ? { provider: optionalString(session.provider) }
      : {}),
    ...(optionalString(session.model)
      ? { model: optionalString(session.model) }
      : {}),
    eventCount,
    events,
    nextCursor: taskEventCursor(rawNextSequence),
    hasMore: page.hasMore,
    canInterrupt:
      status === 'queued' || status === 'running' || status === 'stalled',
    resumable: conversationCanAcceptFollowUp(status),
  };
}

/** Apply the same Task and turn checks on create and after restart. */
function hasRecoverablePeerTurn<
  T extends { taskId?: unknown; turnId?: unknown },
>(receipt: T): receipt is T & { taskId: string; turnId: string } {
  return (
    typeof receipt.taskId === 'string' &&
    TASK_SESSION_ID_PATTERN.test(receipt.taskId) &&
    typeof receipt.turnId === 'string' &&
    receipt.turnId.trim().length > 0 &&
    receipt.turnId.length <= 512
  );
}

export async function inspectRemoteDelegationAttempt(
  attempt: Pick<
    PeerDispatchAttempt,
    'environmentId' | 'grantBinding' | 'attemptId'
  >,
  remote: RemoteStationForwarder,
): Promise<PeerAttemptObservation | undefined> {
  try {
    const target = await remote.resolve(attempt.environmentId);
    if (
      !isRemoteStationTarget(target) ||
      peerGrantBinding(target) !== attempt.grantBinding
    )
      return;
    const reply = record(
      await getCanonical<unknown>(
        target,
        `/api/orchestration/delegations/attempts/${encodeURIComponent(attempt.attemptId)}`,
        'The selected Station could not read the delegation attempt',
        undefined,
        'error',
      ),
    );
    if (reply.attemptId !== attempt.attemptId) return;
    const current = await remote.resolve(attempt.environmentId);
    if (
      !isRemoteStationTarget(current) ||
      peerGrantBinding(current) !== attempt.grantBinding
    )
      return;
    if (reply.state === 'refused') return { kind: 'refused' };
    if (reply.state === 'accepted' && hasRecoverablePeerTurn(reply)) {
      const workspaceRevision = parseVerifiedWorkspaceRevision(
        reply.workspaceRevision,
      );
      return {
        kind: 'accepted',
        taskId: reply.taskId,
        turnId: reply.turnId,
        ...(workspaceRevision ? { workspaceRevision } : {}),
      };
    }
  } catch {
    // An unavailable read supplies no evidence of whether the POST took effect.
  }
}

/** Poll an already selected saved Station using the same task read and transport bound. */
export async function observeRemoteDelegatedChild(
  environmentId: string,
  taskId: string,
  remote: RemoteStationForwarder,
  attempt?: { readonly grantBinding: string; readonly attemptId: string },
): Promise<DelegatedTaskSnapshot> {
  const target = await remote.resolve(environmentId);
  const authorityChanged = () =>
    new Error('The selected Station no longer matches the delegated task');
  if (
    !isRemoteStationTarget(target) ||
    target.environmentId !== environmentId ||
    (attempt && peerGrantBinding(target) !== attempt.grantBinding)
  )
    throw authorityChanged();
  const query = new URLSearchParams({ includeSettlement: '1' });
  if (attempt) query.set('settlementAttemptId', attempt.attemptId);
  const child = await getCanonical<DelegatedTaskSnapshot>(
    target,
    `/api/orchestration/delegations/${encodeURIComponent(taskId)}?${query}`,
    'The selected Station could not read the delegated task',
    undefined,
    attempt ? 'error' : undefined,
  );
  if (attempt) {
    const current = await remote.resolve(environmentId);
    if (
      !isRemoteStationTarget(current) ||
      peerGrantBinding(current) !== attempt.grantBinding
    )
      throw authorityChanged();
  }
  return normalizeDelegatedIdentity(child);
}

/** Read a secret-free, provider-neutral delegated task snapshot. */
export async function observeDelegatedTask(
  input: DelegatedTaskReferenceInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<DelegatedTaskSnapshot> {
  const readAuthority = readAuthorityForInput(input);
  const target = await resolveTarget(
    { environmentId: input.environmentId },
    remote,
    orchestrationService,
  );
  localServiceRequiredInHostedMode(target, readAuthority, orchestrationService);
  if (target.kind !== 'current' || !orchestrationService) {
    try {
      const query = new URLSearchParams(relayQuery(target));
      if (input.includeSettlement)
        query.set('includeSettlement', input.includeSettlement);
      const snapshot = normalizeDelegatedIdentity(
        await getCanonical<DelegatedTaskSnapshot>(
          target,
          `/api/orchestration/delegations/${encodeURIComponent(input.taskId)}${
            query.size ? `?${query}` : ''
          }`,
          'The selected Station could not read the delegated task',
          input.readTimeoutMs
            ? AbortSignal.timeout(input.readTimeoutMs)
            : undefined,
        ),
      );
      if (
        target.kind === 'peer' &&
        orchestrationService &&
        isSessionLifecycleState(snapshot.status)
      ) {
        try {
          orchestrationService.recordPeerDelegationActivityOutcome({
            taskId: snapshot.taskId,
            environmentId: target.environmentId,
            status: snapshot.status,
          });
          orchestrationService.recordPeerDelegationPendingRequest({
            taskId: snapshot.taskId,
            environmentId: target.environmentId,
            pendingRequest: peerPendingRequestOf(snapshot),
          });
        } catch {
          // The peer read is authoritative; local Activity bookkeeping is not.
        }
      }
      return snapshot;
    } catch (error) {
      if (
        !(error instanceof CanonicalDelegationReadError) ||
        error.kind !== 'http' ||
        error.status !== 404 ||
        // This Station's own route answered: there is no older projection
        // to fall back to, and its records are not the selected Station's.
        target.relayEnvironmentId
      ) {
        throw error;
      }
      // Older target Stations do not expose the conversation-aware delegation
      // projection. Their 1:1 root Session is still a valid compatibility
      // shape, and the SDK normalizer supplies the additive identity aliases.
      const snapshot = normalizeDelegatedIdentity(
        snapshotFor(
          await loadDelegatedTask(input, orchestrationService, remote),
        ),
      );
      if (
        target.kind === 'peer' &&
        orchestrationService &&
        isSessionLifecycleState(snapshot.status)
      ) {
        try {
          orchestrationService.recordPeerDelegationActivityOutcome({
            taskId: snapshot.taskId,
            environmentId: target.environmentId,
            status: snapshot.status,
          });
          orchestrationService.recordPeerDelegationPendingRequest({
            taskId: snapshot.taskId,
            environmentId: target.environmentId,
            pendingRequest: peerPendingRequestOf(snapshot),
          });
        } catch {
          // The peer read is authoritative; local Activity bookkeeping is not.
        }
      }
      return snapshot;
    }
  }
  return snapshotFor(
    await loadDelegatedTask(input, orchestrationService, remote),
  );
}

/**
 * The paired Station's reported open request, exactly as its status read
 * carried it (id, type, title); `null` when it reported none. Nothing here is
 * derived on this Station.
 */
function peerPendingRequestOf(
  snapshot: DelegatedTaskSnapshot,
): PeerReportedPendingRequest | null {
  const request = snapshot.pendingRequest;
  if (!request || typeof request.id !== 'string' || !request.id.trim())
    return null;
  const allowedDecisions = readAllowedApprovalDecisions(
    request.allowedDecisions,
  );
  const eventId =
    typeof request.eventId === 'string' && request.eventId.trim()
      ? request.eventId
      : undefined;
  return {
    id: request.id,
    ...(typeof request.type === 'string' ? { type: request.type } : {}),
    ...(typeof request.title === 'string' ? { title: request.title } : {}),
    // The binding pair only travels together: an event id names a request
    // on the paired Station's CURRENT Session.
    ...(eventId && typeof snapshot.currentSessionId === 'string'
      ? { eventId, threadId: snapshot.currentSessionId }
      : {}),
    ...(typeof request.body === 'string' ? { body: request.body } : {}),
    ...(typeof request.callerCanRespond === 'boolean'
      ? { callerCanRespond: request.callerCanRespond }
      : {}),
    ...(allowedDecisions ? { allowedDecisions } : {}),
    ...(request.approvalOnceUnavailable === true
      ? { approvalOnceUnavailable: true as const }
      : {}),
  };
}

/**
 * How long one status read of a task on a paired Station may take. Nobody waits
 * for it, and a shorter one calls a Station behind a slow relay silent.
 */
const PEER_TASK_STATUS_TIMEOUT_MS = 5_000;

/**
 * Reconcile compact delegator-side records from the peer's status endpoint.
 * This intentionally reads no peer events or output: Activity learns only the
 * lifecycle the existing delegation channel can prove.
 */
export async function refreshPeerDelegationActivity(
  input: Pick<DelegatedTaskReferenceInput, 'userId' | 'readAuthority'>,
  orchestrationService: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<void> {
  const readAuthority = readAuthorityForInput(input);
  // Only the peer delegation records, not every readable Session (#5051).
  const records = (
    await orchestrationService.listPeerDelegationActivity(readAuthority)
  )
    .filter(
      (session) =>
        session.delegation?.environmentKind === 'peer' &&
        session.delegation.environmentId &&
        !isSessionLifecycleStateAtRest(session.lifecycleState ?? 'queued'),
    )
    .slice(-20);
  await Promise.all(
    records.map(async (session) => {
      const { taskId, environmentId } = session.delegation!;
      if (!environmentId) return;
      const askedAt = performance.now();
      const answered = await observeDelegatedTask(
        {
          taskId,
          environmentId,
          userId: readAuthority.userId,
          readAuthority,
          readTimeoutMs: PEER_TASK_STATUS_TIMEOUT_MS,
        },
        orchestrationService,
        remote,
      ).then(
        () => true,
        // What it said last stays, and is marked as that.
        () => false,
      );
      orchestrationService.recordPeerDelegationRead({
        taskId,
        environmentId,
        askedAt,
        answered,
      });
    }),
  );
}

/** Refusal for a bound answer whose request is gone, replaced, or elsewhere. */
class DelegatedInputRequestChangedError extends Error {
  readonly code = 'input_request_changed';
  constructor() {
    super(
      'The input request changed or was answered. Refresh and answer the current request.',
    );
    this.name = 'DelegatedInputRequestChangedError';
  }
}

/** Refusal for a bound answer that also asks for a model change. */
class DelegatedInputBindingModelChangeError extends Error {
  readonly code = 'input_binding_model_change';
  constructor() {
    super(
      'An answer to an open request cannot change the model; send the answer without a model change.',
    );
    this.name = 'DelegatedInputBindingModelChangeError';
  }
}

/** Refusal for a bound answer to a Station that does not enforce bindings. */
class DelegatedInputBindingUnsupportedError extends Error {
  readonly code = 'input_binding_unsupported';
  constructor() {
    super(
      'The selected Station cannot bind an answer to its open request; answer it on that Station.',
    );
    this.name = 'DelegatedInputBindingUnsupportedError';
  }
}

/**
 * The executing Station's own check before a bound answer: the reference
 * names the task's CURRENT Session and an input request that is open and
 * answerable there for this caller. The orchestration service re-checks the
 * same request immediately before invoking the engine.
 */
function assertInputRequestOpenOnTask(
  expected: AttentionRequestReference,
  currentSessionId: string,
  orchestrationService: OrchestrationService,
  readAuthority: SessionReadAuthority,
): void {
  if (expected.threadId !== currentSessionId)
    throw new DelegatedInputRequestChangedError();
  const context = orchestrationService.inspectInputReplyContext(
    expected,
    readAuthority,
  );
  if (context.state !== 'open') throw new DelegatedInputRequestChangedError();
}

/**
 * The selected Station's public handshake must advertise
 * `delegatedInputAnswers` and name the selected environment back.
 */
async function assertTargetEnforcesInputBinding(
  target: DelegationTarget,
): Promise<void> {
  const handshake = await readJson<StationHandshake>(
    target,
    `${target.apiBase}/.well-known/station/v1`,
    { headers: target.requestOptions?.headers ?? {} },
    'The selected Station could not be reached to confirm answer binding support',
  );
  if (
    handshake.environmentId !== target.environmentId ||
    handshake.capabilities?.delegatedInputAnswers !== true
  )
    throw new DelegatedInputBindingUnsupportedError();
}

/**
 * Continue the durable Conversation through its serving Station's shared
 * foreground seam. A stopped predecessor is intentionally replaced by a
 * child Session; supervision keeps resolving that child separately.
 */
export async function continueDelegatedTask(
  input: ContinueDelegatedTaskInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<DelegatedTaskFollowUpHandle> {
  input = { ...input, clientTurnId: input.clientTurnId ?? randomUUID() };
  // Follow-up turns never inherit the create-time admission — a marked
  // portable session continues only under a freshly minted admission for
  // its own persisted marker (see `mintPortableFollowUpAdmission`).
  if (!input.message.trim()) {
    throw new Error('Task follow-up message is required');
  }
  if (input.taskRoomAttachments?.length && !input.taskRoomInvocationAdmission)
    throw new Error('Task attachments require Task room invocation admission.');
  // A bound answer goes to the request's own Session. A model change can
  // start a successor Session before the turn's binding check runs, moving
  // the task off the question it answers, so the two are never combined.
  if (input.expectedInputRequest && (input.model || input.modelOptions))
    throw new DelegatedInputBindingModelChangeError();
  const readAuthority = readAuthorityForInput(input);
  const selectedTarget = await resolveTarget(
    { environmentId: input.environmentId },
    remote,
    orchestrationService,
  );
  localServiceRequiredInHostedMode(
    selectedTarget,
    readAuthority,
    orchestrationService,
  );
  if (
    (input.taskRoomInvocationAdmission || input.taskRoomAttachments?.length) &&
    selectedTarget.kind !== 'current'
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_authority_changed',
      'A Task room thread must continue on its original Station.',
    );
  if (selectedTarget.kind !== 'current' || !orchestrationService) {
    // No-onward-hop + current sender authority, BEFORE any outbound
    // fetch — mirroring the create path. A delegation peer (an enrolled
    // peer host driving this Station's API, even one whose person
    // binding names the local operator) can never make this Station
    // forward a follow-up on its stored outbound credential to a third
    // station: the guard is portable-agnostic on purpose, since the body
    // carries no portable signal and reading the marker would itself
    // need an outbound round-trip. Operator/device callers fall through
    // to the forward below. Then the sender-currency probe: a revocation
    // that landed during target resolution refuses before the POST.
    if (isInboundDelegationPeer(input.inboundDeviceKind))
      throw new ReceiverExecutionRefusal(
        'receiver_execution_forwarding_refused',
        RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_forwarding_refused,
      );
    if (
      input.isRequestAuthorityCurrent &&
      input.isRequestAuthorityCurrent() !== true
    )
      throw new ReceiverExecutionRefusal(
        'receiver_execution_authority_changed',
        RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_authority_changed,
      );
    // A forwarded follow-up goes through the portable follow-up poster —
    // a receiver's closed portable refusal keeps its code/403 at this
    // Station, while every non-portable failure keeps the plain path
    // byte-for-byte (the narrow translator cannot mislabel a legacy
    // failure, since the body carries no portable signal either way).
    // A bound answer goes only to a Station that advertises enforcing the
    // binding: an older Station's schema would drop the field and deliver
    // the text as an unbound follow-up turn.
    if (input.expectedInputRequest && selectedTarget.kind !== 'current')
      await assertTargetEnforcesInputBinding(selectedTarget);
    return normalizeDelegatedIdentity(
      await postPeerPortableFollowUp<DelegatedTaskFollowUpHandle>(
        selectedTarget,
        `/api/orchestration/delegations/${encodeURIComponent(input.taskId)}/continue`,
        {
          message: input.message,
          clientTurnId: input.clientTurnId,
          ...(input.expectedInputRequest
            ? { expectedInputRequest: input.expectedInputRequest }
            : {}),
          ...relayQuery(selectedTarget),
          ...(input.model ? { model: input.model } : {}),
          ...(input.modelOptions ? { modelOptions: input.modelOptions } : {}),
        },
        'The selected Station could not continue the delegated task',
      ),
    );
  }
  const loaded = await loadDelegatedTask(input, orchestrationService, remote);
  // Minted here, on the actual executing receiver (`current` targets
  // only; peer targets forwarded above), from the thread's own
  // persisted marker — never public JSON.
  const followUpAdmission = await mintPortableFollowUpAdmission(
    portableConsentOfBinding(sessionBinding(loaded.detail)),
    input,
  );
  const snapshot = snapshotFor(loaded);
  if (
    input.taskRoomInvocationAdmission &&
    snapshot.currentSessionId !==
      input.taskRoomInvocationAdmission.expectedSessionId
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_authority_changed',
      'The room reply Session changed.',
    );
  if (input.expectedInputRequest)
    assertInputRequestOpenOnTask(
      input.expectedInputRequest,
      snapshot.currentSessionId,
      orchestrationService,
      readAuthority,
    );
  // The shared execution-target resolver owns model-option capability checks.
  // A completed predecessor may be replaced by a child with another provider,
  // so prevalidating against the predecessor snapshot can reject a valid
  // continuation (or accept an invalid one) before the authoritative resolver.
  const handle = await continueExecutionTargetMessage(
    {
      conversationId: snapshot.conversationId,
      message: input.message,
      ...(input.taskRoomAttachments?.length
        ? { attachments: input.taskRoomAttachments }
        : {}),
      ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
      ...(input.principal ? { principal: input.principal } : {}),
      clientTurnId:
        input.taskRoomInvocationAdmission?.clientTurnId ??
        input.clientTurnId ??
        randomUUID(),
      ...(input.taskRoomInvocationAdmission
        ? { taskRoomInvocationAdmission: input.taskRoomInvocationAdmission }
        : {}),
      // Re-checked by the orchestration service at engine invocation.
      ...(input.expectedInputRequest
        ? { expectedInputRequest: input.expectedInputRequest }
        : {}),
      userId: readAuthority.userId,
      ...(input.ownerAttribution
        ? { ownerAttribution: input.ownerAttribution }
        : {}),
      ...(input.fullAccessGrant
        ? { fullAccessGrant: input.fullAccessGrant }
        : {}),
      // The fresh admission rides to the adapter start/sendTurn
      // effects; ordinary follow-ups carry none.
      ...(followUpAdmission ? { receiverAdmission: followUpAdmission } : {}),
      environment:
        input.environmentId === undefined
          ? { kind: 'current' }
          : { kind: 'saved', id: environmentId(input.environmentId) },
      ...(input.model || input.modelOptions
        ? {
            model: {
              ...(input.model ? { override: input.model } : {}),
              ...(input.modelOptions ? { options: input.modelOptions } : {}),
            },
          }
        : {}),
      readAuthority,
    },
    orchestrationService,
    remote,
  );
  delegatedTaskFollowUps.add(1, {
    target: snapshot.target.kind,
    environment: loaded.target.kind,
  });
  return {
    conversationId: handle.conversationId,
    taskId: snapshot.taskId,
    sessionId: handle.sessionId,
    currentSessionId: handle.sessionId,
    status: 'dispatched',
    environment: snapshot.environment,
    target: snapshot.target,
    ...(input.model || snapshot.model
      ? { model: input.model ?? snapshot.model }
      : {}),
  };
}

function requireDelegatedApprovalChoice(
  choices: readonly AllowedApprovalDecision[] | undefined,
  decision: RespondToDelegatedTaskRequestInput['decision'],
): void {
  if (!choices?.some((choice) => choice.decision === decision))
    throw new Error('Open the request in Station to use its current choices.');
}

/** Resolve one currently open provider request through the task's binding. */
export async function respondToDelegatedTaskRequest(
  input: RespondToDelegatedTaskRequestInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<DelegatedTaskRequestResponseHandle> {
  const readAuthority = readAuthorityForInput(input);
  const selectedTarget = await resolveTarget(
    { environmentId: input.environmentId },
    remote,
    orchestrationService,
  );
  localServiceRequiredInHostedMode(
    selectedTarget,
    readAuthority,
    orchestrationService,
  );
  if (selectedTarget.kind !== 'current' || !orchestrationService) {
    // Same no-onward-hop + sender-currency guards as the continue path.
    if (isInboundDelegationPeer(input.inboundDeviceKind))
      throw new ReceiverExecutionRefusal(
        'receiver_execution_forwarding_refused',
        RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_forwarding_refused,
      );
    const checkSender = () => {
      if (input.isRequestAuthorityCurrent?.() === false)
        throw new ReceiverExecutionRefusal(
          'receiver_execution_authority_changed',
          RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_authority_changed,
        );
    };
    checkSender();
    // A decision goes only to the paired Station this Station recorded as
    // hosting the task: a body naming another environment is refused before
    // any outbound request, so a request id is never decided elsewhere.
    if (selectedTarget.kind === 'peer' && orchestrationService) {
      const hosted = await orchestrationService.peerDelegationHostsTask(
        input.taskId,
        selectedTarget.environmentId,
        readAuthority,
      );
      if (!hosted) throw new Error(PEER_RESPOND_ENVIRONMENT_MISMATCH_MESSAGE);
    }
    const statusPath = `/api/orchestration/delegations/${encodeURIComponent(input.taskId)}`;
    const statusQuery = new URLSearchParams(relayQuery(selectedTarget));
    const observed = await getCanonical<DelegatedTaskSnapshot>(
      selectedTarget,
      statusQuery.size ? `${statusPath}?${statusQuery}` : statusPath,
      'The selected Station could not read the delegated task',
    ).catch((error: unknown) => {
      if (error instanceof CanonicalDelegationReadError && error.status === 404)
        return undefined;
      throw error;
    });
    const pending = observed?.pendingRequest;
    requireDelegatedApprovalChoice(
      pending?.id === input.requestId
        ? readAllowedApprovalDecisions(pending.allowedDecisions)
        : undefined,
      input.decision,
    );
    checkSender();
    // Same follow-up poster as the continue path — a receiver's closed
    // portable refusal keeps its code/403 here too.
    const handle = normalizeDelegatedIdentity(
      await postPeerPortableFollowUp<DelegatedTaskRequestResponseHandle>(
        selectedTarget,
        `/api/orchestration/delegations/${encodeURIComponent(input.taskId)}/respond`,
        {
          requestId: input.requestId,
          decision: input.decision,
          ...relayQuery(selectedTarget),
        },
        'The selected Station could not resolve the delegated task request',
        PEER_RESPOND_FORBIDDEN_MESSAGE,
      ),
    );
    // The paired Station resolved this exact request: the mirror record
    // stops offering it now rather than on the next status poll.
    if (
      selectedTarget.kind === 'peer' &&
      orchestrationService &&
      handle.status === 'resolved' &&
      handle.requestId === input.requestId
    ) {
      try {
        orchestrationService.recordPeerDelegationPendingRequest({
          taskId: input.taskId,
          environmentId: selectedTarget.environmentId,
          pendingRequest: null,
          resolvedRequestId: input.requestId,
        });
      } catch {
        // Local Activity bookkeeping; the next status read reconciles it.
      }
    }
    return handle;
  }
  const loaded = await loadDelegatedTask(input, orchestrationService, remote);
  // Same fresh-admission enforcement as the continue path.
  const followUpAdmission = await mintPortableFollowUpAdmission(
    portableConsentOfBinding(sessionBinding(loaded.detail)),
    input,
  );
  const events = loaded.detail.events ?? [];
  const readRequest = [...events]
    .reverse()
    .find(
      (event) =>
        event.method === 'request.opened' &&
        event.requestId === input.requestId,
    );
  const requestWasResolved = events.some(
    (event) =>
      event.method === 'request.resolved' &&
      event.requestId === input.requestId,
  );
  if (!readRequest || requestWasResolved)
    throw new Error('Delegated task request is not open');
  requireDelegatedApprovalChoice(
    pendingRequestPresentation(readRequest).allowedDecisions,
    input.decision,
  );
  // docs/design/event-content-spill.md: the server defines what an allow
  // must load (the request and the tool calls bound to it) and the digest
  // its gate checks. This tool fetches that binding and echoes its digest
  // without loading the bodies (owner decision: agent approve tools send the
  // digest; the agent is not shown the full content first). The request
  // event it pins is the one this tool read, so a request that changed
  // since is refused rather than allowed unseen. An unreadable binding
  // sends none, and the gate refuses an allow that needed one.
  const snapshot = snapshotFor(loaded);
  const allowing =
    input.decision === 'accept' || input.decision === 'acceptForSession';
  const binding = !allowing
    ? undefined
    : loaded.target.kind === 'current' && orchestrationService
      ? orchestrationService.readApprovalContentBinding?.(
          snapshot.currentSessionId,
          input.requestId,
          readAuthority,
        )
      : await readSelectedStation(loaded.target, () =>
          fetchApprovalContentBinding(
            loaded.target.apiBase,
            snapshot.currentSessionId,
            input.requestId,
            loaded.target.requestOptions,
          ),
        ).catch(() => undefined);
  const readRequestEventId =
    typeof readRequest?.eventId === 'string' ? readRequest.eventId : undefined;
  const contentBinding = binding?.required
    ? {
        expectedRequestEventId: readRequestEventId ?? binding.requestEventId,
        viewedContentDigest: binding.viewedContentDigest,
      }
    : {};
  if (loaded.target.kind === 'current' && orchestrationService) {
    await orchestrationService.dispatchWithReceipt(
      {
        type: 'respondToRequest',
        threadId: snapshot.currentSessionId,
        requestId: input.requestId,
        decision: input.decision,
        ...contentBinding,
      },
      dispatchContextForAuthority(
        readAuthority,
        input.clientOrigin,
        input.principal,
      ),
      // The fresh admission reaches the provider-request response
      // effect (thread id from the trusted lineage owner).
      followUpAdmission
        ? {
            receiverExecutionAdmission: receiverEffectAdmissionFor(
              snapshot.currentSessionId,
              followUpAdmission,
            ),
          }
        : undefined,
    );
  } else {
    await readSelectedStation(loaded.target, () =>
      respondToRequest(
        loaded.target.apiBase,
        {
          threadId: snapshot.currentSessionId,
          requestId: input.requestId,
          decision: input.decision,
          ...contentBinding,
        },
        loaded.target.requestOptions,
      ),
    );
  }
  delegatedTaskRequestResponses.add(1, {
    target: snapshot.target.kind,
    environment: loaded.target.kind,
    decision: input.decision,
  });
  return {
    conversationId: snapshot.conversationId,
    taskId: snapshot.taskId,
    sessionId: snapshot.sessionId,
    currentSessionId: snapshot.currentSessionId,
    requestId: input.requestId,
    status: 'resolved',
    decision: input.decision,
    environment: snapshot.environment,
    target: snapshot.target,
  };
}

const INTERRUPT_TURN_OUTCOMES: ReadonlySet<string> = new Set<
  InterruptTurnResult['outcome']
>([
  'cooperative',
  'forced',
  'turn-completed',
  'pending-turn-start',
  'no-active-turn',
]);

/**
 * #3158: the outcome the stopping Station derived for an `interruptTurn`
 * (`InterruptTurnResult`), read from its command result. Anything else
 * (another Station's older response, an unexpected result) is `undefined`:
 * unknown, never a guessed outcome.
 */
function knownInterruptOutcome(
  outcome: unknown,
): InterruptTurnResult['outcome'] | undefined {
  return typeof outcome === 'string' && INTERRUPT_TURN_OUTCOMES.has(outcome)
    ? (outcome as InterruptTurnResult['outcome'])
    : undefined;
}
const interruptTurnOutcomeOf = (result: unknown) =>
  knownInterruptOutcome(
    result && typeof result === 'object'
      ? (result as { outcome?: unknown }).outcome
      : undefined,
  );

export type DelegatedTaskInterruptResult = DelegatedTaskSnapshot & {
  interruptRequested: true;
  /**
   * #3158: what the stop actually did, as the orchestration service derived
   * it (`InterruptTurnResult['outcome']`). `no-active-turn` means nothing was
   * interrupted (no turn running, or not the requested one). Absent when the
   * Station that ran the stop did not report it.
   */
  interruptOutcome?: InterruptTurnResult['outcome'];
};

/** Interrupt the active turn after re-verifying environment and user binding. */
export async function interruptDelegatedTask(
  input: DelegatedTaskReferenceInput & {
    turnId?: string;
    beforeProviderInterrupt?: (
      threadId: string,
      turnId: string | undefined,
    ) => void;
  },
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
): Promise<DelegatedTaskInterruptResult> {
  const beforeProviderInterrupt = input.beforeProviderInterrupt;
  const readAuthority = readAuthorityForInput(input);
  const selectedTarget = await resolveTarget(
    { environmentId: input.environmentId },
    remote,
    orchestrationService,
  );
  localServiceRequiredInHostedMode(
    selectedTarget,
    readAuthority,
    orchestrationService,
  );
  if (selectedTarget.kind !== 'current' || !orchestrationService) {
    if (beforeProviderInterrupt)
      throw new Error(
        'Session group cancellation requires the local Task owner.',
      );
    // The selected Station's own route ran the stop and reports its outcome;
    // it is passed on only if it is one this Station's contract names.
    const { interruptOutcome, ...forwarded } = normalizeDelegatedIdentity(
      await postCanonical<DelegatedTaskInterruptResult>(
        selectedTarget,
        `/api/orchestration/delegations/${encodeURIComponent(input.taskId)}/interrupt`,
        {
          ...relayQuery(selectedTarget),
          ...(input.turnId ? { turnId: input.turnId } : {}),
        },
        'The selected Station could not interrupt the delegated task',
      ),
    );
    const outcome = knownInterruptOutcome(interruptOutcome);
    return { ...forwarded, ...(outcome ? { interruptOutcome: outcome } : {}) };
  }
  const loaded = await loadDelegatedTask(input, orchestrationService, remote);
  const snapshot = snapshotFor(loaded);
  if (!snapshot.canInterrupt) {
    throw new Error(
      `Delegated task cannot be interrupted while ${snapshot.status}`,
    );
  }
  let interrupted: unknown;
  if (loaded.target.kind === 'current' && orchestrationService) {
    const command = {
      type: 'interruptTurn' as const,
      threadId: snapshot.currentSessionId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
    };
    const context = dispatchContextForAuthority(
      readAuthority,
      input.clientOrigin,
      input.principal,
    );
    const receipt = beforeProviderInterrupt
      ? await orchestrationService.dispatchWithReceipt(command, context, {
          beforeProviderInterrupt,
        })
      : await orchestrationService.dispatchWithReceipt(command, context);
    interrupted = receipt.result;
  } else {
    if (beforeProviderInterrupt)
      throw new Error(
        'Session group cancellation requires the local Task owner.',
      );
    interrupted = await readSelectedStation(loaded.target, () =>
      interruptTurn(
        loaded.target.apiBase,
        {
          threadId: snapshot.currentSessionId,
          ...(input.turnId ? { turnId: input.turnId } : {}),
        },
        loaded.target.requestOptions,
      ),
    );
  }
  delegatedTaskInterrupts.add(1, {
    target: snapshot.target.kind,
    environment: loaded.target.kind,
  });
  const interruptOutcome = interruptTurnOutcomeOf(interrupted);
  return {
    ...snapshot,
    interruptRequested: true,
    ...(interruptOutcome ? { interruptOutcome } : {}),
  };
}

/**
 * #484 no-onward-hop: true only for an INBOUND enrolled peer host bearing
 * an explicit portable intent. The positive signal is the server-resolved
 * paired-device kind `delegation` (an enrolled peer's credential, read off
 * the verified credential's device record by runtime composition — never
 * body, userId, or metadata), and it is DECISIVE: a delegation-kind device
 * credential can carry a human person binding (or a WhoIs ingress
 * identity) that names the local operator, so `principal`/`clientOrigin`
 * are display/attribution facts that must never override the verified
 * device kind into a forward. A true operator/internal caller carries no
 * device-credential authority, so production composition resolves its kind
 * to `undefined` (never a peer); an ordinary personal device resolves
 * `device` and may still select a saved peer as its controller. The
 * predicate therefore takes only the verified device kind, so a caller
 * cannot hand it a display identity to weigh. Exported for unit coverage of
 * the derivation without a runtime.
 */
export function isInboundDelegationPeer(
  inboundDeviceKind: 'device' | 'delegation' | undefined,
): boolean {
  return inboundDeviceKind === 'delegation';
}

function bindDelegationGrantSelection(
  readGrants: () => readonly DelegationGrant[],
  orchestration: OrchestrationService,
  parent: VerifiedDelegationGrantParent,
  project: string,
  agent: string,
  model: string,
): () => DelegationGrant | undefined {
  return () => {
    if (!parent.credentialCurrent()) return undefined;
    const grant = selectDelegationGrant(
      readGrants(),
      {
        agent,
        model,
        project,
        parentConversationId: parent.conversationId,
        parentSessionActive: orchestration.delegationParentActive(
          parent.sessionId,
        ),
      },
      Date.now(),
    );
    if (grant?.scope.kind === 'project' && parent.projectSlug !== project)
      return undefined;
    return grant?.access === 'full-access' &&
      !orchestration.delegationParentHasFullAccess(parent.sessionId)
      ? undefined
      : grant;
  };
}

function bindDelegationGrantCurrent(
  read: (() => DelegationGrant | undefined) | undefined,
  id: string,
): () => boolean {
  return () => read?.()?.id === id;
}

export async function delegateTask(
  input: DelegateTaskInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
  readDelegationGrants?: () => readonly DelegationGrant[],
  operatorOnlyAgent?: (agentId: string) => Promise<boolean>,
  delegationWorktrees?: WorktreeProvisioningService,
): Promise<DelegatedTaskHandle> {
  assertInheritedDelegationToolPolicy(input.delegation);
  input = snapshotTurnSubmissionFields(
    {
      ...input,
      clientTurnId: input.clientTurnId ?? randomUUID(),
      delegation: captureInheritedDelegationToolContext(input.delegation),
    },
    ['target', 'createRequestIntent', 'taskRoomAttachments'],
  );
  if (input.taskRoomAttachments?.length && !input.taskRoomInvocationAdmission)
    throw new Error('Task attachments require Task room invocation admission.');
  if (
    input.taskRoomInvocationAdmission &&
    (input.target.environment.kind !== 'current' ||
      input.target.workspace?.kind !== 'project')
  )
    throw new Error(
      'Task room invocation admission requires the current Task Project.',
    );
  if (
    input.stagedFiles &&
    (input.target.environment.kind !== 'current' ||
      input.target.workspace?.kind === 'project-portable' ||
      input.target.workspace?.kind === 'project-portable-prepared' ||
      input.delegationAttemptId ||
      input.taskRoomInvocationAdmission ||
      input.sessionId)
  )
    throw new DelegationFileRefusal('delegation_files_unsupported');
  const group = input.sessionGroupAdmission
    ? { ...input.sessionGroupAdmission }
    : undefined;
  const assertGroupDispatch = (
    sessionId: string | undefined,
    turnId: string | undefined,
  ) => {
    if (
      !group ||
      group.sessionId !== sessionId ||
      group.initialClientTurnId !== turnId
    )
      throw new Error(
        'The Session group reservation does not match this dispatch.',
      );
    group.assertCurrent();
  };
  if (group) assertGroupDispatch(input.sessionId, input.clientTurnId);
  const readAuthority = readAuthorityForInput(input);
  // #2875: a prepared intent IS a portable intent with a version
  // requirement — every portable rule below (admission, no-onward-hop, SSH
  // refusal, attempt claims) applies to it unchanged.
  const preparedWorkspace =
    input.target.workspace?.kind === 'project-portable-prepared'
      ? input.target.workspace
      : undefined;
  const portableIntent =
    input.target.workspace?.kind === 'project-portable' ||
    preparedWorkspace !== undefined;
  // #484 no-onward-hop, derived BEFORE any effect from the verified caller
  // facts only (never body/userId/metadata) — see isInboundDelegationPeer.
  const inboundPeer =
    portableIntent === true && isInboundDelegationPeer(input.inboundDeviceKind);
  const managedPreparation = input.peerAttemptRecovery && preparedWorkspace;
  const existingAttempt = input.peerAttemptRecovery?.existingAttempt;
  // Peer requests keep their original target. Only an SSH target can be
  // rewritten by pinSshDispatchWorkspace, and it cannot own an attempt.
  const peerIntentDigest = () =>
    delegationAttemptIntentDigest(
      {
        prompt: input.prompt,
        target: input.target,
        parentTaskId: input.parentTaskId,
      },
      input.delegation,
    );
  if (existingAttempt) {
    // A repeat reads the sender's record even if the runner went offline
    // after the first POST. It needs no remote handshake or reservation.
    if (
      !portableIntent ||
      group ||
      inboundPeer ||
      input.receiverAdmission ||
      input.target.environment.kind !== 'saved' ||
      input.target.environment.id !== existingAttempt.environmentId ||
      (await currentHandshake()).environmentId === existingAttempt.environmentId
    )
      throw new CreateRequestConflictError();
    if (input.isRequestAuthorityCurrent?.() !== true)
      throw new ReceiverExecutionRefusal(
        'receiver_execution_authority_changed',
        RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_authority_changed,
      );
    const binding = remote?.readPeerBinding?.(existingAttempt.environmentId);
    if (
      !binding ||
      (input.expectedPeerUpdatedAt !== undefined &&
        binding.peerUpdatedAt !== input.expectedPeerUpdatedAt) ||
      existingAttempt.grantBinding !== binding.grantBinding ||
      existingAttempt.intentDigest !== peerIntentDigest()
    )
      throw new CreateRequestConflictError();
    throw new PeerDelegationAttemptIndeterminateError(
      existingAttempt.attemptId,
      existingAttempt.environmentId,
    );
  }
  const peerOnly =
    Boolean(managedPreparation) || input.expectedPeerUpdatedAt !== undefined;
  // The ONE environment resolution for this dispatch: the route never
  // resolves, so there is no second resolution to race these endpoints.
  const selectedTarget = await resolveTarget(
    {
      environmentId:
        input.target.environment.kind === 'saved'
          ? input.target.environment.id
          : undefined,
      ...(peerOnly ? { peerOnly } : {}),
    },
    remote,
    orchestrationService,
  ).catch((error: unknown) => {
    if (managedPreparation && error instanceof RemoteStationPeerRequiredError)
      throw new ReceiverExecutionRefusal(
        'execution_preparation_attempt_required',
        RECEIVER_EXECUTION_REFUSAL_COPY.execution_preparation_attempt_required,
      );
    if (peerOnly && error instanceof RemoteStationPeerRequiredError)
      throw new ReceiverExecutionRefusal(
        'receiver_execution_authority_changed',
        RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_authority_changed,
      );
    throw error;
  });
  if (
    input.expectedPeerUpdatedAt !== undefined &&
    (selectedTarget.kind !== 'peer' ||
      selectedTarget.peerUpdatedAt !== input.expectedPeerUpdatedAt)
  ) {
    throw new ReceiverExecutionRefusal(
      'receiver_execution_authority_changed',
      'The task connection changed. Review the destination and try again.',
    );
  }
  if (
    group &&
    (portableIntent ||
      input.taskRoomInvocationAdmission ||
      input.stagedFiles ||
      input.delegationAttemptId ||
      selectedTarget.kind !== 'current' ||
      selectedTarget.relayEnvironmentId ||
      !orchestrationService)
  )
    throw new Error('Session group dispatch requires the local Task owner.');
  if (
    input.stagedFiles &&
    (selectedTarget.kind !== 'current' ||
      selectedTarget.relayEnvironmentId ||
      !orchestrationService)
  )
    throw new DelegationFileRefusal('delegation_files_unsupported');
  if (portableIntent && selectedTarget.kind !== 'current') {
    // #484 no-onward-hop: an explicit portable arrival FROM an enrolled
    // peer must execute on THIS verified receiver or refuse — a caller
    // body naming a saved third peer can never make this Station forward
    // on the stored outbound credential. Refused here, before the peer
    // capability read below and before any forward/post: NO outbound
    // fetch and NO provider effect. An operator (or ordinary personal
    // device) controller falls through to the forward below.
    if (inboundPeer) {
      throw new ReceiverExecutionRefusal(
        'receiver_execution_forwarding_refused',
        'A portable execution that arrived from a peer Station cannot be forwarded to another Station.',
      );
    }
    // A forwarding sender never holds the receiver-owned admission: it is
    // minted only by the executing receiver below. Holding one here is a
    // composition violation, refused rather than silently dropped.
    if (input.receiverAdmission) {
      throw new ReceiverExecutionRefusal(
        'receiver_execution_not_offered',
        'This Station does not currently offer execution for the requested Project resource.',
      );
    }
  }
  if (input.peerAttemptRecovery && selectedTarget.kind !== 'peer') {
    if (managedPreparation)
      throw new ReceiverExecutionRefusal(
        'execution_preparation_attempt_required',
        RECEIVER_EXECUTION_REFUSAL_COPY.execution_preparation_attempt_required,
      );
    throw new CreateRequestConflictError();
  }
  // #484 phase A: a portable intent aimed at a PEER is gated on the peer's
  // own advertised capability (its public handshake). An older receiver
  // would refuse the unknown workspace variant at its schema anyway; the
  // check turns that into a caller-local refusal with an actionable error
  // instead of a wire round-trip. The handshake is a PUBLIC capability
  // fact only — no credential is minted here, and the receiver re-verifies
  // the CURRENT credential plus its operator offer when the forwarded
  // intent arrives. The apiBase is pinned from this Station's saved peer
  // credential (never a fresh unvalidated redirect target), and the
  // responder must name the selected environment back.
  if (portableIntent && selectedTarget.kind === 'peer') {
    const handshake = await readJson<StationHandshake>(
      selectedTarget,
      `${selectedTarget.apiBase}/.well-known/station/v1`,
      {
        headers: selectedTarget.requestOptions?.headers ?? {},
        ...(input.peerAttemptRecovery ? { redirect: 'error' as const } : {}),
      },
      'The selected Station could not be reached to confirm portable execution support',
    );
    if (handshake.environmentId !== selectedTarget.environmentId) {
      throw new ReceiverExecutionRefusal(
        'receiver_execution_not_offered',
        'The selected Station did not confirm portable execution support for this environment.',
      );
    }
    if (handshake.capabilities?.portableExecutionOffers !== true) {
      throw new ReceiverExecutionRefusal(
        'receiver_execution_not_offered',
        'The selected Station does not support portable execution offers.',
      );
    }
    // #2875: an older receiver would refuse the unknown workspace variant
    // at its schema; refuse here first, before the wire, with the typed
    // code. Checked before the attempt capability so an older receiver gets
    // the more specific refusal. Never strip the requirement and send a
    // plain portable intent.
    if (
      preparedWorkspace &&
      handshake.capabilities?.executionPreparation !== true
    ) {
      throw new ReceiverExecutionRefusal(
        'execution_preparation_unsupported',
        RECEIVER_EXECUTION_REFUSAL_COPY.execution_preparation_unsupported,
      );
    }
    // #485: an opt-in attempt id may only be forwarded to a receiver that
    // ADVERTISES the attempt-claim capability — an older receiver's schema
    // would silently strip the field and the sender would believe a durable
    // claim exists when none does.
    if (
      ((input.delegationAttemptId || input.peerAttemptRecovery) &&
        handshake.capabilities?.delegationAttemptClaims !== true) ||
      (input.peerAttemptRecovery &&
        handshake.capabilities?.delegationAttemptSettlement !== true)
    ) {
      throw new ReceiverExecutionRefusal(
        'delegation_attempt_unsupported',
        RECEIVER_EXECUTION_REFUSAL_COPY.delegation_attempt_unsupported,
      );
    }
  }
  localServiceRequiredInHostedMode(
    selectedTarget,
    readAuthority,
    orchestrationService,
  );
  if (
    input.appearanceProposal &&
    (selectedTarget.kind !== 'current' || selectedTarget.relayEnvironmentId)
  )
    throw new Error(
      'Appearance proposals can be delegated only on this Station.',
    );
  if (selectedTarget.kind !== 'current' || !orchestrationService) {
    const pinnedTarget = await pinSshDispatchWorkspace(
      selectedTarget,
      input.target,
    );
    const grantBinding = input.peerAttemptRecovery
      ? peerGrantBinding(selectedTarget)
      : undefined;
    if (input.peerAttemptRecovery) {
      const current = await (peerOnly
        ? remote?.resolve(selectedTarget.environmentId, undefined, {
            peerOnly: true,
          })
        : remote?.resolve(selectedTarget.environmentId)
      )?.catch((error: unknown) => {
        if (error instanceof RemoteStationPeerRequiredError) return;
        throw error;
      });
      if (
        !grantBinding ||
        !current ||
        !isRemoteStationTarget(current) ||
        peerGrantBinding(current) !== grantBinding
      )
        throw new ReceiverExecutionRefusal(
          'receiver_execution_authority_changed',
          RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_authority_changed,
        );
    }
    // #2601: settled before the authority recheck below, so no await sits
    // between that recheck and the forward.
    const forwarded = input.stationControlToolCall
      ? delegationToForward(input)
      : input.delegation
        ? { delegation: input.delegation }
        : {};
    // Target discovery and capability probes awaited above. Recheck the
    // sending request before its stored peer credential can cause an effect.
    // postCanonical reaches fetch without another asynchronous preparation.
    if (portableIntent && input.isRequestAuthorityCurrent?.() !== true) {
      throw new ReceiverExecutionRefusal(
        'receiver_execution_authority_changed',
        'Portable execution authority changed before forwarding.',
      );
    }
    // Portable dispatch through the translating poster: a receiver's closed
    // portable refusal keeps its code/403 at this Station; a peer 401 or
    // insufficient_scope becomes the actionable authority-changed refusal;
    // a 409 attempt-duplicate outcome keeps its code and attempt reference
    // (#485). Non-portable peer dispatch below keeps the plain postCanonical
    // path.
    let attemptId = input.delegationAttemptId;
    if (input.peerAttemptRecovery && grantBinding) {
      const preparation = preparedWorkspace?.preparation;
      attemptId = input.peerAttemptRecovery.reserve({
        environmentId: selectedTarget.environmentId,
        grantBinding,
        intentDigest: peerIntentDigest(),
        ...(preparedWorkspace &&
        preparation?.protocol === EXECUTION_PREPARATION_PROTOCOL &&
        preparation.mode === 'existing-realization' &&
        preparation.guarantees.length > 0 &&
        preparation.guarantees.every(
          (value) => value === 'version-matched-when-checked',
        ) &&
        preparation.version.scheme === 'git-commit' &&
        isFullGitCommit(preparation.version.value)
          ? {
              preparation: {
                resourceId: preparedWorkspace.resourceId,
                version: preparation.version,
              },
            }
          : {}),
      });
    }
    const remoteHandle = portableIntent
      ? await postPeerPortableDelegation(
          selectedTarget,
          '/api/orchestration/delegations',
          {
            prompt: input.prompt,
            clientTurnId: input.clientTurnId,
            target: {
              ...pinnedTarget,
              environment: relayEnvironment(selectedTarget),
            },
            ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
            ...forwarded,
            // #485: the opt-in correlation rides the portable forward body
            // ONLY (validated at both seams; the receiver re-derives its
            // claim key from its OWN verified view of the caller grant).
            ...(attemptId ? { attemptId } : {}),
          },
          'The selected Station could not start the delegated task',
          attemptId,
          input.peerAttemptRecovery ? 'error' : undefined,
        )
      : await postCanonical<DelegatedTaskHandle>(
          selectedTarget,
          '/api/orchestration/delegations',
          {
            prompt: input.prompt,
            clientTurnId: input.clientTurnId,
            target: {
              ...pinnedTarget,
              environment: relayEnvironment(selectedTarget),
            },
            ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
            ...(input.appearanceProposal ? { appearanceProposal: true } : {}),
            ...forwarded,
          },
          'The selected Station could not start the delegated task',
        );
    if (input.peerAttemptRecovery && attemptId) {
      if (!hasRecoverablePeerTurn(remoteHandle))
        throw new PeerDelegationAttemptIndeterminateError(
          attemptId,
          selectedTarget.environmentId,
        );
      input.peerAttemptRecovery.confirm(
        remoteHandle.taskId,
        remoteHandle.turnId,
        verifiedWorkspaceRevisionFromReceipt(
          remoteHandle.resolution?.preparation,
        ),
      );
    }
    // Only this Station can supply a local Activity destination.
    const { activityThreadId: _remoteActivity, ...handle } =
      selectedTarget.kind === 'peer'
        ? normalizeDelegatedIdentity(remoteHandle)
        : remoteHandle;
    if (selectedTarget.kind !== 'peer' || !orchestrationService) return handle;
    const activityThreadId =
      orchestrationService.recordPeerDelegationActivityDispatch({
        taskId: handle.taskId,
        conversationId: handle.conversationId,
        prompt: input.prompt,
        userId: readAuthority.userId,
        environment: {
          id: selectedTarget.environmentId,
          name: selectedTarget.environmentName,
          kind: 'peer',
        },
        target: handle.target,
        ...(handle.project?.slug ? { projectSlug: handle.project.slug } : {}),
        ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
        // The context the route resolved for this request (derived from the
        // calling session for an agent's call); a tool-side call carries
        // only an unresolved claim, so it names no parent here.
        ...(!input.stationControlToolCall &&
        input.delegation?.parentConversationId
          ? {
              parentConversationId: input.delegation.parentConversationId,
              ...(input.delegationProvenance
                ? { delegationProvenance: input.delegationProvenance }
                : {}),
            }
          : {}),
      });
    return { ...handle, activityThreadId };
  }
  // #484 phase A, receiver-local only: past this point THIS Station is the
  // receiver (remote peer/ssh targets forwarded above), so the portable
  // intent executes ONLY through the offer admission minted by the
  // receiving runtime — it is never reachable from public JSON and can
  // never exist on a forwarding sender. A receiver-local portable intent
  // without one is refused; there is no slug/path fallback that could
  // silently execute an unoffered project.
  //
  // #484 controller/receiver split: the admission is minted HERE, on the
  // actual local executor, through the server-only factory the HTTP route
  // bound to the current request credential before any await. A
  // controlling sender that forwarded here never invoked it, so it needs
  // no local offer or association of its own.
  // #485 receiver request-claim slice — THIS Station is the actual executing
  // receiver from here on (remote peer/ssh targets were forwarded above), so
  // an OPT-IN attempt is claimed HERE and nowhere else: never at a
  // forwarding controller. The claim is written BEFORE the admission mint,
  // before `resolveExecutionTarget`, and before any engine preparation —
  // host and handshake selection use the captured request. The digest binds
  // the validated prompt, target, parent Task, and verified tool restrictions.
  // Resolved workspaces and incarnations are bound to the same claim after
  // resolution (`bindAdmitted` below), before any provider
  // effect. No lock and no store handle is held across any of the awaits
  // that follow — the store transaction is the short atomic reserve.
  const attemptClaim:
    | {
        key: string;
        ownerToken: string;
        taskId: string;
        initialClientTurnId: string;
      }
    | undefined = await (async () => {
    if (!input.delegationAttemptId) return undefined;
    // Attempt claims are portable-only (the route refuses any other
    // topology at its seam): a direct tool caller naming an attempt id on
    // a non-portable target refuses here, before any claim is reserved —
    // never reserves-then-crashes at the admission bind below.
    if (!portableIntent) {
      throw new ReceiverExecutionRefusal(
        'delegation_attempt_unsupported',
        RECEIVER_EXECUTION_REFUSAL_COPY.delegation_attempt_unsupported,
      );
    }
    const claimStore = input.delegationAttemptClaimStore;
    const attemptCaller = input.delegationAttemptCaller;
    if (!claimStore || !attemptCaller) {
      // An attempt id without the verified delegation caller composition
      // (or without the receiver's claim owner) refuses — a claim is never
      // keyed by a body label, and an unwired receiver never silently
      // executes an opt-in request unclaimed.
      throw new ReceiverExecutionRefusal(
        'delegation_attempt_unsupported',
        RECEIVER_EXECUTION_REFUSAL_COPY.delegation_attempt_unsupported,
      );
    }
    const reservedTaskId =
      input.sessionId && TASK_SESSION_ID_PATTERN.test(input.sessionId)
        ? input.sessionId
        : `task:${randomUUID()}`;
    // The storage key is the unambiguous length-prefixed tuple of the
    // verified caller grant and the attempt id — never a naive
    // colon-join, whose boundary collides across grants.
    const claimKey = delegationAttemptClaimKey(
      attemptCaller.deviceId,
      input.delegationAttemptId,
    );
    const outcome = await claimStore.reserve({
      key: claimKey,
      attemptId: input.delegationAttemptId,
      callerDeviceId: attemptCaller.deviceId,
      intentDigest: delegationAttemptIntentDigest(
        {
          prompt: input.prompt,
          target: input.target,
          ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
        },
        input.delegation,
      ),
      taskId: reservedTaskId,
    });
    // Same tuple + same validated intent: join the existing claim and name
    // it — NEVER launch a second effect. `accepted` names the one real
    // task AND its real initial turn (a lost ACK resolves to exactly
    // that); anything earlier is an explicit pending/unknown with the
    // attempt reference (the caller's remedy is the authorized lookup,
    // never a resend). Mismatched digest under the same tuple refuses.
    if (outcome.kind === 'existing') {
      if (outcome.record.state === 'accepted') {
        // Fail closed on a claim that reads `accepted` without its turn
        // evidence: the store validator guarantees it, so its absence is
        // corruption, never a handle to manufacture.
        if (!outcome.record.initialTurnId) {
          throw new Error(
            'Delegation attempt claim is accepted without its initial turn; refusing rather than naming a handle.',
          );
        }
        throw new DelegationAttemptExistsError(
          input.delegationAttemptId,
          outcome.record.taskId,
          outcome.record.initialTurnId,
        );
      }
      throw new DelegationAttemptPendingError(input.delegationAttemptId);
    }
    if (outcome.kind === 'conflict') {
      throw new DelegationAttemptConflictError(input.delegationAttemptId);
    }
    if (outcome.kind === 'capacity') {
      throw new DelegationAttemptCapacityError();
    }
    return {
      key: claimKey,
      ownerToken: outcome.ownerToken,
      taskId: reservedTaskId,
      initialClientTurnId: outcome.initialClientTurnId,
    };
  })();
  // Claim-lifecycle classification for everything below the reserve:
  // - throws BEFORE the session start is invoked are clean pre-effect
  //   refusals → the claim is retained as terminal `refused` (a refused
  //   key can never re-execute under changed intent);
  // - an invocation that may have happened (indeterminate start, or the
  //   start was invoked but the initial turn's fate is unknown) →
  //   `unresolved`, retained, never a resend authorization;
  // - a durably evidenced session start → `session-started` (marked
  //   immediately, before the first turn dispatch). This is NOT an
  //   accepted work request;
  // - the initial-turn dispatch returning its real provider turn id →
  //   `accepted` with that turn recorded (marked immediately, before
  //   anything else runs).
  // Mark failures inside this handler are swallowed deliberately: a claim
  // that fails to advance stays at its earlier state, which is the
  // conservative projection — it can only understate, never overstate,
  // and it never authorizes a resend.
  let attemptStartInvoked = false;
  let attemptStartCapacityRefusal: string | undefined;
  let attemptTurnFailure: unknown;
  let attemptInitialTurnReturned = false;
  let attemptInitialTurnAccepted = false;
  const settleAttemptClaim = async (
    classify: 'refused' | 'unresolved',
    refusalCode?: string,
  ): Promise<void> => {
    if (!attemptClaim) return;
    const claimStore = input.delegationAttemptClaimStore!;
    try {
      if (classify === 'unresolved') {
        await claimStore.markUnresolved(
          attemptClaim.key,
          attemptClaim.ownerToken,
        );
      } else {
        await claimStore.markRefused(
          attemptClaim.key,
          attemptClaim.ownerToken,
          refusalCode,
        );
      }
    } catch {
      // Deliberately conservative: see the classification comment above.
    }
  };
  let fileBinding: { threadId: string; clientTurnId: string } | undefined;
  let workspaceFiles:
    | Awaited<ReturnType<typeof materializeDelegationFiles>>
    | undefined;
  let retainFiles = false;
  // #2875: the matched version check, bound to the claim and returned on
  // the resolution receipt. Replaced by the pre-start recheck below.
  let preparationReceipt:
    | Awaited<ReturnType<typeof verifyPreparedCheckout>>
    | undefined;
  try {
    if (preparedWorkspace) {
      // Preparation is a phase of one #485 attempt: its outcome is recorded
      // on the claim, so a prepared intent without one refuses (the route
      // refuses first; this covers direct server-internal callers).
      if (!attemptClaim) {
        throw new ReceiverExecutionRefusal(
          'execution_preparation_attempt_required',
          RECEIVER_EXECUTION_REFUSAL_COPY.execution_preparation_attempt_required,
        );
      }
      // Protocol, mode and guarantees need no admission and no read: refuse
      // them before touching the operator's offer or checkout.
      assertPreparationRequirementSupported(preparedWorkspace.preparation);
    }
    let receiverAdmission = input.receiverAdmission;
    if (portableIntent && !receiverAdmission) {
      const workspace = input.target.workspace;
      if (
        !input.authorizeReceiverExecution ||
        (workspace?.kind !== 'project-portable' &&
          workspace?.kind !== 'project-portable-prepared')
      ) {
        throw new ReceiverExecutionRefusal(
          'receiver_execution_not_offered',
          'This Station does not currently offer execution for the requested Project resource.',
        );
      }
      receiverAdmission = await input.authorizeReceiverExecution({
        portableProjectId: workspace.portableProjectId,
        resourceId: workspace.resourceId,
      });
    }
    // archive#4543 LOW-2: a caller-supplied `sessionId` becomes this task's
    // `metadata.conversationId` below (via `conversationIdentity`) — reject a
    // non-conforming custom id here, before any resolution HTTP call, rather
    // than let it be stamped into a reserved key whose contract promises
    // Station resolution. A server-minted id always conforms, so this only
    // ever rejects caller input.
    if (input.sessionId && !TASK_SESSION_ID_PATTERN.test(input.sessionId)) {
      throw new Error(
        `Invalid session id '${input.sessionId}': a custom session id must match the 'task:<uuid>' form Station mints (e.g. 'task:${randomUUID()}').`,
      );
    }
    const resolverDependencies = {
      ...executionResolverDependencies(selectedTarget, orchestrationService),
      // #484 phase A: the portable intent resolves its workspace through the
      // receiver-owned admission — the ADMITTED project, never a caller-named
      // slug or path. Absent admission never reaches here (refused or minted
      // above). The resolver's exact requested ids must equal the
      // admission's captured ids: a wrong portableProjectId/resourceId
      // refuses rather than executing the admitted workspace under a
      // different association.
      ...(receiverAdmission
        ? {
            getPortableProject: async (
              _access,
              portableProjectId,
              resourceId,
            ) => {
              const admitted = receiverAdmission!;
              if (
                portableProjectId !== admitted.portableProjectId ||
                resourceId !== admitted.resourceId
              ) {
                throw new ReceiverExecutionRefusal(
                  'receiver_execution_not_offered',
                  'This Station does not currently offer execution for the requested Project resource.',
                );
              }
              return admitted.admittedProject;
            },
          }
        : {}),
    } satisfies Parameters<typeof resolveExecutionTarget>[1];
    const resolved = await resolveExecutionTarget(
      input.target,
      resolverDependencies,
    );
    // Portable receiver admission binds the exact checkout. This path
    // cannot move execution to a newly provisioned worktree.
    if (
      portableIntent &&
      receiverAdmission &&
      resolved.workspace?.kind === 'project' &&
      resolved.workspace.workspaceIsolation.mode === 'worktree'
    ) {
      // #2875: for a prepared intent the refusal names why — the checked
      // checkout would not be the directory the Agent runs in.
      if (preparedWorkspace)
        throw new ReceiverExecutionRefusal(
          'execution_preparation_isolation_unsupported',
          RECEIVER_EXECUTION_REFUSAL_COPY.execution_preparation_isolation_unsupported,
        );
      throw new ReceiverExecutionRefusal(
        'receiver_worktree_provisioning_unsupported',
        RECEIVER_EXECUTION_REFUSAL_COPY.receiver_worktree_provisioning_unsupported,
      );
    }
    const target: DelegationTarget = {
      apiBase: resolved.access.apiBase,
      environmentId: resolved.access.environmentId,
      environmentName: resolved.access.environmentName,
      kind: resolved.access.kind,
      ...(resolved.access.verifiedProjectPath
        ? { projectPath: resolved.access.verifiedProjectPath }
        : {}),
      ...(resolved.access.requestOptions
        ? { requestOptions: resolved.access.requestOptions }
        : {}),
    };
    const project: ResolvedDelegationProject | undefined = resolved.workspace
      ? {
          ...(resolved.workspace.kind === 'project'
            ? {
                slug: resolved.workspace.projectSlug,
                slugJoin:
                  target.kind === 'current'
                    ? ('local' as const)
                    : resolved.projectDirectoryExactMatch
                      ? ('directory-corroborated' as const)
                      : ('unverified-cross-machine' as const),
              }
            : {}),
          path: resolved.workspace.cwd,
        }
      : undefined;
    let discardUnstartedWorktree: (() => Promise<void>) | undefined;
    let releaseWorktreeStart: (() => void) | undefined;
    const startsAsWriter = startsAsWorkspaceWriter(
      resolved.provider,
      resolved.modelOptions,
    );
    const sharedProject =
      resolved.workspace?.kind === 'project' &&
      resolved.workspace.workspaceIsolation.mode === 'shared'
        ? resolved.workspace
        : undefined;
    const create = async (
      sessionId: string,
      canAdoptUnstartedWorktree: boolean,
    ): Promise<DelegatedTaskHandle> => {
      const resolvedCwd = resolved.workspace?.cwd;
      const grantWorkspace = resolved.workspace;
      const parent = input.delegationGrantParent;
      const applicableGrant =
        readDelegationGrants &&
        parent &&
        input.delegationProvenance === 'caller-derived' &&
        input.delegation?.depth === 1 &&
        input.delegation.parentSessionId === parent.sessionId &&
        grantWorkspace?.kind === 'project' &&
        resolved.modelId
          ? bindDelegationGrantSelection(
              readDelegationGrants,
              orchestrationService,
              parent,
              grantWorkspace.projectSlug,
              resolved.agentId,
              resolved.modelId,
            )
          : undefined;
      const selected = applicableGrant?.();
      const grant =
        selected && (await operatorOnlyAgent?.(resolved.agentId))
          ? selected
          : undefined;
      if (
        grant &&
        (resolved.provider !== 'codex' || grant.network.mode === 'allowlist')
      ) {
        throw new LocalStationRefusal(
          'delegation_grant_network_unavailable',
          'The selected delegation grant requires a network policy this engine cannot apply.',
        );
      }
      if (grant && (input.stagedFiles || portableIntent || input.sessionId)) {
        throw new LocalStationRefusal(
          'delegation_grant_workspace_unavailable',
          'This delegation cannot apply its grant to an existing or prepared workspace.',
        );
      }
      // #484 phase A: the server-minted admitted coordinate for the provider
      // effect path — the EXACT admitted cwd (execution root when it selects
      // the resource, else the resource's bound path), normalized exactly as
      // the resolver normalized it. Composition integrity: the resolved
      // workspace MUST be that directory; anything else refuses here, before
      // any session exists, rather than executing a re-targeted workspace.
      // A foreign-shaped admission without an exact path (only reachable from
      // hand-made server-internal stubs — the factory always mints the exact
      // path) cannot name a workspace and refuses below, never executes.
      const admittedExactRaw =
        receiverAdmission?.admittedProject.executionRoot ??
        receiverAdmission?.admittedProject.resourcePath;
      const portableAdmittedCwd =
        receiverAdmission && admittedExactRaw !== undefined
          ? resolveFilesystemPath(admittedExactRaw)
          : undefined;
      if (portableIntent && receiverAdmission) {
        if (
          portableAdmittedCwd === undefined ||
          resolvedCwd !== portableAdmittedCwd
        )
          throw new ReceiverExecutionRefusal(
            'receiver_execution_unavailable',
            'The offered Project resource is unavailable.',
          );
      }
      const receiverEffectAdmission =
        receiverAdmission && portableAdmittedCwd !== undefined
          ? {
              recheck: receiverAdmission.recheck,
              admitted: {
                threadId: sessionId,
                projectSlug: receiverAdmission.admittedProject.slug,
                cwd: portableAdmittedCwd,
                portableProjectId: receiverAdmission.portableProjectId,
                resourceId: receiverAdmission.resourceId,
                localProjectId:
                  receiverAdmission.admittedProject.localProjectId,
              },
            }
          : undefined;
      // #2875: check the admitted checkout against the requested version.
      // Paths and the adapter's resource kind come from the receiver-owned
      // admission, never the request. Refusals here are pre-effect.
      const checkPreparedCheckout = async () =>
        verifyPreparedCheckout({
          requirement: preparedWorkspace!.preparation,
          resourceId: receiverAdmission!.resourceId,
          resourceKind: receiverAdmission!.admittedProject.resourceKind,
          checkoutRoot: resolveFilesystemPath(
            receiverAdmission!.admittedProject.resourcePath,
          ),
          cwd: portableAdmittedCwd!,
        });
      if (preparedWorkspace) {
        if (!receiverAdmission || portableAdmittedCwd === undefined)
          throw new ReceiverExecutionRefusal(
            'receiver_execution_unavailable',
            'The offered Project resource is unavailable.',
          );
        preparationReceipt = await checkPreparedCheckout();
      }
      const bindingTarget = {
        kind: 'agent' as const,
        id: resolved.agentId,
      };
      // #485: bind the server-derived ADMITTED facts under the SAME claim —
      // after resolution and every placement/refusal check above, before any
      // provider effect. The #484 admission rechecks below and inside the
      // service are unchanged and still gate the effect itself; this record
      // is the durable pre-effect audit of exactly what was admitted.
      if (attemptClaim) {
        const bound = await input.delegationAttemptClaimStore!.bindAdmitted(
          attemptClaim.key,
          attemptClaim.ownerToken,
          {
            provider: resolved.provider,
            ...(resolved.modelId ? { modelId: resolved.modelId } : {}),
            ...(project?.slug ? { projectSlug: project.slug } : {}),
            portableProjectId: receiverAdmission!.portableProjectId,
            resourceId: receiverAdmission!.resourceId,
            localProjectId: receiverAdmission!.admittedProject.localProjectId,
            ...(preparationReceipt ? { preparation: preparationReceipt } : {}),
          },
        );
        if (bound.kind !== 'applied') {
          throw new Error(
            'Delegation attempt claim could not be bound; no session was started.',
          );
        }
      }
      const session = await orchestrationService.readSession(
        sessionId,
        readAuthority,
        SESSION_BINDING_EVENTS,
      );
      // Stage refusals take precedence over admission as another writer.
      fileBinding = { threadId: sessionId, clientTurnId: randomUUID() };
      const attachments = input.stagedFiles?.resolve(fileBinding);
      let workspace = resolved.workspace;
      let parallelWriterDecision =
        !session && canAdoptUnstartedWorktree
          ? reservedParallelWriterIsolation()
          : undefined;
      let activeWriters: string[] = [];
      if (!session && startsAsWriter && sharedProject) {
        const placement = await decideParallelWriterPlacement(
          orchestrationService,
          sharedProject,
          new Set([sessionId, input.createRequestCallerSessionId ?? '']),
          parallelWriterDecision,
        );
        parallelWriterDecision = placement.decision;
        activeWriters = placement.activeWriters;
        if (parallelWriterDecision?.policy === 'isolate') {
          // A Task-room start cannot take its own worktree, so the folder
          // it needs is busy rather than misconfigured.
          if (input.taskRoomInvocationAdmission)
            throw projectFolderBusy(
              "Another agent is working in this Project's folder. Nothing was sent.",
              activeWriters,
            );
          if (attachments)
            throw Object.assign(
              new Error(
                'Project folder busy: another writer requires a separate worktree, which cannot receive staged delegation files.',
              ),
              { code: PARALLEL_WRITER_REFUSED_CODE },
            );
          workspace = {
            ...sharedProject,
            workspaceIsolation: {
              ...sharedProject.workspaceIsolation,
              mode: 'worktree',
            },
          };
        }
      }
      let delegatePrompt = input.prompt;
      if (attachments) {
        if (!resolvedCwd)
          throw new DelegationFileRefusal('delegation_files_unsupported');
        if (
          workspace?.kind === 'project' &&
          workspace.workspaceIsolation.mode !== 'shared'
        )
          throw new DelegationFileRefusal('delegation_files_unsupported');
        input.dispatchCwdAdmission?.recheck(resolvedCwd, 'session');
        workspaceFiles = await materializeDelegationFiles(
          resolvedCwd,
          attachments,
        );
        delegatePrompt += `\n\nAttached files in your workspace (read their bytes; do not transcribe exact values):\n${workspaceFiles.paths.map((path) => JSON.stringify(path)).join('\n')}`;
      }
      const pendingHandle = () =>
        input.onLocalStartPending?.({
          ...handleFor(input, target, project, sessionId),
          target: bindingTarget,
        });
      if (session) {
        assertSessionBinding(
          session,
          target,
          bindingTarget,
          readAuthority.userId,
        );
        pendingHandle();
        // #2875: the reattach path starts no session, so its version check
        // runs here instead, before the claim advances and before the turn.
        if (preparedWorkspace)
          preparationReceipt = await checkPreparedCheckout();
        // #485: reattach path — the read just proved the reserved session
        // exists. Record `session-started` (NOT accepted: the requested
        // initial turn is still unproven) before the turn dispatch below.
        if (attemptClaim) {
          const startedMark =
            await input.delegationAttemptClaimStore!.markSessionStarted(
              attemptClaim.key,
              attemptClaim.ownerToken,
            );
          if (startedMark.kind !== 'applied') {
            throw new Error(
              'Delegation attempt claim could not advance; no turn was dispatched.',
            );
          }
        }
      } else {
        // archive#4543 fix: `environmentId` (like `conversationId`) is a
        // RESERVED_ORCHESTRATION_METADATA_KEYS entry — `prepareStart` strips it
        // from every public `sessionCommands.execute` caller unconditionally,
        // trusted or not (see provider.ts's docblock). Writing it in the plain
        // `metadata` bag below is silently discarded before it ever reaches the
        // adapter or the persisted `session.started`/`session.configured`
        // event, which is exactly the metadata `sessionBinding()` (this file,
        // above) requires to recognize a delegated-task binding at all — so
        // every `station delegate status`/`events` lookup for a task this
        // function just created failed closed with "does not match a
        // delegated-task binding", regardless of target/provider kind.
        // `executeExecutionTargetMessage`'s own `startSession` closure (below,
        // reached indirectly by `continueDelegatedTask` via
        // `continueExecutionTargetMessage`'s tail call into it) already routes
        // through this exact internal-only escape hatch for the same reason
        // (`conversationIdentity` re-stamps `environmentId`/`conversationId`
        // AFTER the strip runs) — commit a8a2dcb01 introduced BOTH the strip
        // and that escape-hatch fix together, migrating the foreground/continue
        // path in the same change that regressed this one. This create path is
        // now migrated to match it.
        // #484 phase A: the offer/binding admission is rechecked immediately
        // before the irreversible session start, after every preceding await —
        // AND threaded into the service internal options, where the
        // provider-effect path rechecks it again adjacent to the actual adapter
        // invocation (a door check alone cannot cover what races the awaits
        // inside the service).
        await receiverAdmission?.recheck();
        // Keep a capacity refusal on the clean side of the durable attempt
        // claim. The actual provider turn takes its slot under the writer lock.
        receiverAdmission?.assertStartCapacity?.();
        // #2875: check the version again immediately before the start, after
        // every preceding await. The receipt then says what was true at this
        // check — and only "when checked": nothing fences later writers.
        if (preparedWorkspace)
          preparationReceipt = await checkPreparedCheckout();
        let startCwd = resolvedCwd;
        let startSignal = group?.signal;
        let worktree: Awaited<
          ReturnType<WorktreeProvisioningService['provision']>
        > = null;
        let executionWorkspace:
          | Awaited<ReturnType<typeof captureExecutionWorkspaceBinding>>
          | undefined;
        if (
          workspace?.kind === 'project' &&
          (workspace.workspaceIsolation.mode === 'worktree' ||
            grant?.ownWorktree)
        ) {
          if (input.taskRoomInvocationAdmission)
            throw new WorktreeUnavailableError(
              new Error(
                'Task-room starts cannot provision a worktree for this Project. Start the work in a fresh Project Session instead.',
              ),
            );
          if (receiverEffectAdmission)
            throw new ReceiverExecutionRefusal(
              'receiver_worktree_provisioning_unsupported',
              RECEIVER_EXECUTION_REFUSAL_COPY.receiver_worktree_provisioning_unsupported,
            );
          if (!startSignal && readAuthority.userId) {
            const cancel = orchestrationService.registerWorktreeStartCancel?.(
              sessionId,
              readAuthority.userId,
              readAuthority.tenantExecutionContext,
              input.clientTurnId,
            );
            startSignal = cancel?.signal;
            releaseWorktreeStart = cancel?.release;
          }
          if (parallelWriterDecision)
            await reserveParallelWriterIsolation(parallelWriterDecision);
          const worktreeGrant =
            grant?.ownWorktree || grant?.access === 'confined'
              ? grant
              : undefined;
          if (worktreeGrant) {
            if (
              !delegationWorktrees ||
              applicableGrant?.()?.id !== worktreeGrant.id
            )
              throw new LocalStationRefusal(
                'delegation_grant_workspace_unavailable',
                'The grant or worktree service is no longer available to start this delegation.',
              );
          }
          const provisioner =
            delegationWorktrees ?? new WorktreeProvisioningService();
          const provisionWorkspace = worktreeGrant
            ? {
                ...workspace,
                workspaceIsolation: {
                  mode: 'worktree' as const,
                  policy: {
                    ...workspace.workspaceIsolation.policy,
                    ...(worktreeGrant.access === 'confined'
                      ? { cleanupOnCompletion: false }
                      : {}),
                    branchPrefix: `station-delegation/${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}`,
                    baseRef:
                      workspace.workspaceIsolation.policy?.baseRef ??
                      'refs/remotes/origin/HEAD',
                  },
                },
              }
            : workspace;
          let sourceProjectDirectory = provisionWorkspace.cwd;
          try {
            worktree = await provisionProjectWorktree(
              provisionWorkspace,
              sessionId,
              resolved.provider,
              {
                admitWorktreeProvisioning: async (_threadId, provision) => {
                  sourceProjectDirectory =
                    input.dispatchCwdAdmission?.recheck(
                      provisionWorkspace.cwd,
                      'session',
                    ) ?? provisionWorkspace.cwd;
                  return provision();
                },
                provisionWorktree: async (request) =>
                  provisioner.provision({
                    ...request,
                    repoPath: sourceProjectDirectory,
                    // #5960: isolated from another writer, this child must
                    // not inherit that writer's uncommitted work, so a
                    // busy folder being dirty is expected, not a refusal.
                    ...(parallelWriterDecision?.policy === 'isolate' &&
                    !worktreeGrant
                      ? { excludeUncommittedSource: true as const }
                      : {}),
                    ...(canAdoptUnstartedWorktree &&
                    !(await orchestrationService.hasSessionStartRecord(
                      sessionId,
                    ))
                      ? { adoptUnstartedWorktree: true }
                      : {}),
                  }),
              },
              startSignal,
            );
            if (!worktree) throw new WorktreeUnavailableError();
            const created = worktree;
            discardUnstartedWorktree = () =>
              provisioner.discardUnstarted(created);
            startSignal?.throwIfAborted();
            executionWorkspace = await captureExecutionWorkspaceBinding({
              threadId: sessionId,
              ownerThreadId: sessionId,
              projectSlug: workspace.projectSlug,
              cwd: worktree.path,
              sourceProjectDirectory,
              worktree,
            });
            startCwd = worktree.path;
            workspace = {
              ...workspace,
              workspaceIsolation: {
                ...workspace.workspaceIsolation,
                mode: 'worktree',
              },
            };
          } catch (cause) {
            if (startSignal?.aborted && cause === startSignal.reason)
              throw cause;
            if (cause instanceof DispatchCwdRefusedError) throw cause;
            if (worktreeGrant && cause instanceof WorktreeBaseRefError)
              throw new LocalStationRefusal(
                'delegation_grant_base_ref_unavailable',
                cause.message,
              );
            if (parallelWriterDecision) {
              const reason = `Project folder busy and its own worktree is unavailable: ${cause instanceof Error ? cause.message : String(cause)}`;
              for (const id of activeWriters)
                orchestrationService.recordParallelWriterDecision(id, {
                  policy: 'isolate',
                  reason:
                    'The Project folder is busy. Station refused another writer because it could not provision a separate worktree.',
                });
              throw new WorktreeUnavailableError(new Error(reason, { cause }));
            }
            throw new WorktreeUnavailableError(cause);
          }
        }
        const delegationLaunch: DelegationLaunch | undefined =
          grant && workspace?.kind === 'project'
            ? {
                grant,
                highRiskGitWrites: Boolean(
                  worktree &&
                    grant.access === 'confined' &&
                    grant.extraGitWritePaths[workspace.projectSlug]?.some(
                      isHighRiskDelegationGitPath,
                    ),
                ),
                current: bindDelegationGrantCurrent(applicableGrant, grant.id),
                ...(grant.access === 'confined'
                  ? {
                      codexGit: worktree
                        ? await codexDelegatedGitPlan(
                            worktree,
                            grant.extraGitWritePaths[workspace.projectSlug] ??
                              [],
                            true,
                            grant.highRiskGitWritesConfirmed,
                          )
                        : {
                            writableDirectories: [],
                            readOnlyPaths: [],
                            openNetwork: true,
                          },
                    }
                  : {}),
              }
            : undefined;
        startSignal?.throwIfAborted();
        // #485: from this point the invocation may happen — classification
        // below (and in the outer catch) flips to `unresolved`.
        attemptStartInvoked = true;
        // A thrown/indeterminate start may have spawned an engine that can read files.
        retainFiles = true;
        await markCreateRequestStarting(sessionId);
        pendingHandle();
        const started = await orchestrationService.startSessionInternal(
          {
            type: 'start-session',
            input: {
              threadId: sessionId,
              provider: resolved.provider,
              // Durable Tasks must retain the native transcript their resume cursor names.
              persistSession: true,
              ...(startSignal ? { signal: startSignal } : {}),
              ...(startCwd ? { cwd: startCwd } : {}),
              ...(worktree
                ? { workspaceIsolation: { mode: 'worktree' as const } }
                : workspace?.kind === 'project'
                  ? { workspaceIsolation: workspace.workspaceIsolation }
                  : {}),
              ...(resolved.modelId ? { modelId: resolved.modelId } : {}),
              ...(resolved.modelOptions
                ? { modelOptions: { ...resolved.modelOptions } }
                : {}),
              metadata: {
                agentId: resolved.agentId,
                agentSlug: resolved.agentId,
                ...(worktree
                  ? { worktree, workspaceIsolation: { mode: 'worktree' } }
                  : {}),
                ...(input.title ? { delegationTitle: input.title } : {}),
                ...(resolved.expectedDefinitionFingerprint
                  ? {
                      expectedDefinitionFingerprint:
                        resolved.expectedDefinitionFingerprint,
                    }
                  : {}),
                ...(resolved.executionAgentId
                  ? { executionAgentId: resolved.executionAgentId }
                  : {}),
                ...(resolved.engine.kind === 'connection'
                  ? { connectionId: resolved.engine.connectionId }
                  : {}),
                targetKind: bindingTarget.kind,
                targetId: bindingTarget.id,
                environmentId: target.environmentId,
                environmentName: target.environmentName,
                taskId: sessionId,
                ...(project?.slug ? { projectSlug: project.slug } : {}),
                // Preserve the resolved creation policy for continuation. The
                // current Project default cannot certify an earlier launch.
                ...(!worktree && workspace?.kind === 'project'
                  ? {
                      workspaceIsolation: workspace.workspaceIsolation,
                    }
                  : {}),
                // archive#1463: record the resolved project join on every Agent.
                ...(project?.slugJoin
                  ? { projectSlugJoin: project.slugJoin }
                  : {}),
                ...(input.parentTaskId
                  ? { parentTaskId: input.parentTaskId }
                  : {}),
                ...(input.delegation ? { delegation: input.delegation } : {}),
                ...(readAuthority.userId
                  ? { userId: readAuthority.userId }
                  : {}),
                // #484 phase A: server-minted portable consent marker. The
                // service re-stamps this same identity after the reserved-key
                // strip, so the persisted session binding carries the exact
                // consent continuation paths enforce. Never caller-supplied.
                ...(receiverAdmission
                  ? {
                      [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: {
                        portableProjectId: receiverAdmission.portableProjectId,
                        resourceId: receiverAdmission.resourceId,
                        localProjectId:
                          receiverAdmission.admittedProject.localProjectId,
                      },
                    }
                  : {}),
              },
            },
          },
          dispatchContextForAuthority(
            readAuthority,
            input.clientOrigin,
            input.principal,
            input.ownerAttribution,
            input.fullAccessGrant,
            input.dispatchCwdAdmission,
          ),
          {
            conversationIdentity: {
              conversationId: sessionId,
              environmentId: target.environmentId,
            },
            resourceAdmissionIntent: 'delegated_background',
            ...(parallelWriterDecision ? { parallelWriterDecision } : {}),
            ...(executionWorkspace ? { executionWorkspace } : {}),
            ...(delegationLaunch ? { delegationLaunch } : {}),
            ...(group || releaseWorktreeStart
              ? {
                  beforeProviderStart: (threadId: string) => {
                    if (group)
                      assertGroupDispatch(threadId, input.clientTurnId);
                    releaseWorktreeStart?.();
                  },
                }
              : {}),
            // #3323: stamped beside `delegation` after the reserved-key strip.
            ...(input.delegation && input.delegationProvenance
              ? {
                  delegationProvenance: {
                    context: input.delegation,
                    provenance: input.delegationProvenance,
                  },
                }
              : {}),
            ...(input.taskRoomInvocationAdmission
              ? {
                  receiverExecutionAdmission: input.taskRoomInvocationAdmission,
                  roomExecutionBinding:
                    input.taskRoomInvocationAdmission.roomBinding,
                }
              : {}),
            // #484 phase A: the service rechecks this inside the start-effect
            // path, adjacent to the adapter invocation, AND verifies the
            // prepared input against the admitted coordinate.
            ...(receiverEffectAdmission
              ? {
                  receiverExecutionAdmission: receiverEffectAdmission,
                  portableExecutionConsent: {
                    portableProjectId:
                      receiverEffectAdmission.admitted.portableProjectId,
                    resourceId: receiverEffectAdmission.admitted.resourceId,
                    localProjectId:
                      receiverEffectAdmission.admitted.localProjectId,
                  },
                }
              : {}),
          },
        );
        if (started.status === 'accepted' || started.status === 'indeterminate')
          discardUnstartedWorktree = undefined;
        await recordCreateRequestStartResult(sessionId, started.status);
        if (started.status === 'indeterminate') {
          if (input.stagedFiles)
            throw new DelegationFileRefusal('delegation_files_outcome_unknown');
          throw Object.assign(
            new Error(
              `${started.message} Session ${started.session?.threadId ?? sessionId} may already be running; do not retry automatically.`,
            ),
            { outcome: 'indeterminate' as const },
          );
        }
        retainFiles = false;
        if (started.status !== 'accepted') {
          // Session preparation can lose capacity after the earlier preflight.
          // Indeterminate starts were excluded above.
          if (isRunnerAdmissionRefusal(started.code))
            attemptStartCapacityRefusal = started.code;
          input.onLocalStartRefused?.(
            sessionId,
            started.code ?? 'engine_start_refused',
          );
          if (input.stagedFiles)
            throw new DelegationFileRefusal('delegation_files_start_refused');
          const startupGuidance =
            engineStartupFailureGuidance(started.code) ??
            delegatedRuntimeFailureGuidance(started.code);
          if (startupGuidance && started.code)
            throw new Error(startupGuidance, {
              cause: new LocalStationRefusal(started.code, startupGuidance),
            });
          const error = new Error(started.message) as Error & { code?: string };
          error.code = started.code;
          throw error;
        }
        if (parallelWriterDecision) {
          orchestrationService.recordParallelWriterDecision(
            sessionId,
            parallelWriterDecision,
          );
          for (const id of activeWriters)
            orchestrationService.recordParallelWriterDecision(
              id,
              existingWriterDecision(parallelWriterDecision),
            );
        }
        // #485: the reserved session start is durably accepted (the existing
        // SessionStartBoundary / session.started evidence path owns that
        // fact). Mark the claim `session-started` BEFORE the first turn
        // dispatch so a crash in the turn path still leaves the truthful,
        // evidence-backed state — a started session alone is NOT an accepted
        // work request. The reserved taskId IS the started session id, so
        // the claim is permanently linked to the one real task.
        if (attemptClaim) {
          const marked =
            await input.delegationAttemptClaimStore!.markSessionStarted(
              attemptClaim.key,
              attemptClaim.ownerToken,
            );
          if (marked.kind !== 'applied') {
            throw new Error(
              'Delegation attempt claim could not advance; no turn was dispatched.',
            );
          }
        }
      }
      // #484 phase A: recheck again at the turn boundary — this covers the
      // resume path (existing session, no start) and everything that raced the
      // start above — AND thread the admission into the service internal
      // options so the turn-effect path rechecks it adjacent to the adapter
      // sendTurn invocation. Refusal fails the turn BEFORE the provider effect.
      await receiverAdmission?.recheck();
      // #485: the one initial-turn dispatch carries the claim's stable
      // `initialClientTurnId`, linking it to existing durable turn evidence
      // (turn.started events, the turn-dedup mapping) for reconciliation.
      // Only the dispatch RETURNING its real provider turn id advances the
      // claim to `accepted` with that turn recorded — never invented, never
      // a second dispatch for the same claim.
      retainFiles = true;
      await markCreateRequestStarting(sessionId);
      const initialClientTurnId =
        attemptClaim?.initialClientTurnId ??
        (input.stagedFiles ? fileBinding.clientTurnId : undefined) ??
        input.taskRoomInvocationAdmission?.clientTurnId ??
        input.clientTurnId ??
        randomUUID();
      const revokeAppearance = input.delegatedAppearance
        ? orchestrationService.grantDelegatedAppearance(sessionId, {
            ...input.delegatedAppearance,
            clientTurnId: initialClientTurnId,
          })
        : undefined;
      const attemptTurnDispatch = await orchestrationService
        .dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId: sessionId,
              input: delegatePrompt,
              ...(input.taskRoomAttachments?.length
                ? { attachments: input.taskRoomAttachments }
                : {}),
              // See the foreground sendTurn: the Agent's declared model is a
              // start-time selection, not a per-turn override.
              ...(input.target.model?.override
                ? { modelId: input.target.model.override }
                : {}),
              ...(resolved.modelOptions
                ? { modelOptions: { ...resolved.modelOptions } }
                : {}),
              clientTurnId: initialClientTurnId,
              ...(group ? { signal: group.signal } : {}),
            },
          },
          dispatchContextForAuthority(
            readAuthority,
            input.clientOrigin,
            input.principal,
          ),
          {
            conversationIdentity: {
              conversationId: sessionId,
              environmentId: target.environmentId,
            },
            resourceAdmissionIntent: 'delegated_background',
            // #4512: the delegated Session's first turn, sent by Station.
            dispatchOrigin: 'delegation',
            ...(group ? { beforeProviderSend: assertGroupDispatch } : {}),
            ...(input.taskRoomInvocationAdmission
              ? {
                  receiverExecutionAdmission: input.taskRoomInvocationAdmission,
                }
              : {}),
            // #484 phase A: the service rechecks this inside the start-effect
            // path, adjacent to the adapter invocation, AND verifies the
            // prepared input against the admitted coordinate.
            ...(receiverEffectAdmission
              ? {
                  receiverExecutionAdmission: receiverEffectAdmission,
                  portableExecutionConsent: {
                    portableProjectId:
                      receiverEffectAdmission.admitted.portableProjectId,
                    resourceId: receiverEffectAdmission.admitted.resourceId,
                    localProjectId:
                      receiverEffectAdmission.admitted.localProjectId,
                  },
                }
              : {}),
          },
        )
        .catch((error: unknown) => {
          attemptTurnFailure = error;
          revokeAppearance?.();
          throw error;
        });
      if (
        revokeAppearance &&
        attemptTurnDispatch.receipt.status !== 'accepted' &&
        !attemptTurnDispatch.receiptStatus
      )
        revokeAppearance();
      input.stagedFiles?.accept(fileBinding);
      // The dispatch returning means the turn was durably accepted by the
      // adapter (the dedup-hit path returns the SAME already-accepted turn
      // rather than executing again). Record that flag before the claim
      // write so a later failure cannot misclassify the claim as
      // never-dispatched.
      const attemptInitialTurnId =
        attemptTurnDispatch.result &&
        typeof attemptTurnDispatch.result === 'object' &&
        'turnId' in attemptTurnDispatch.result &&
        typeof attemptTurnDispatch.result.turnId === 'string' &&
        attemptTurnDispatch.result.turnId.length > 0
          ? attemptTurnDispatch.result.turnId
          : undefined;
      if (attemptClaim) {
        if (!attemptInitialTurnId) {
          throw new Error(
            'Delegation attempt turn acceptance did not include a provider turn id; no turn was proven accepted.',
          );
        }
        attemptInitialTurnReturned = true;
        const marked = await input.delegationAttemptClaimStore!.markAccepted(
          attemptClaim.key,
          attemptClaim.ownerToken,
          attemptInitialTurnId,
        );
        if (marked.kind !== 'applied') {
          throw new Error(
            'Delegation attempt claim could not record its accepted turn; the turn stands as dispatched.',
          );
        }
        attemptInitialTurnAccepted = true;
      }
      delegatedTasks.add(1, {
        target: bindingTarget.kind,
        environment: target.kind,
      });
      // Delivery disclosure at dispatch: read the just-started session's
      // capability receipts back off its event log. The resolution-stage drops
      // (engine-unsupported, not-found, secret-boundary-env) were stamped into
      // `session.started` metadata before the adapter ran, so they are already
      // durable here. Best-effort by design — a read failure must never fail an
      // otherwise-successful dispatch, and `delegate status` re-derives the same
      // view from the same events on every read.
      let capabilityDelivery: DelegatedCapabilityDelivery | undefined;
      // #2494: the receipt is resolved before the session exists, so the
      // confinement the started process was observed under is read back from
      // the session's own start record here, beside the delivery disclosure.
      let confinement: ExecutionConfinementRecord | undefined;
      try {
        const detail = await orchestrationService.readSession(
          sessionId,
          readAuthority,
          DELEGATION_STATUS_EVENTS,
        );
        capabilityDelivery = delegatedCapabilityDelivery(
          (detail?.events ?? []) as unknown as Array<Record<string, unknown>>,
        );
        confinement = startedSessionConfinement(detail?.events ?? []);
      } catch {
        capabilityDelivery = undefined;
        confinement = undefined;
      }
      return {
        ...handleFor(input, target, project, sessionId),
        ...(attemptInitialTurnId ? { turnId: attemptInitialTurnId } : {}),
        ...(input.clientTurnId ? { clientTurnId: input.clientTurnId } : {}),
        target: { kind: 'agent', id: resolved.agentId },
        resolution: {
          ...resolved.receipt,
          ...(workspace ? { workspace } : {}),
          ...(preparationReceipt ? { preparation: preparationReceipt } : {}),
          ...(confinement ? { confinement } : {}),
        },
        provider: resolved.provider,
        ...(parallelWriterDecision ? { parallelWriterDecision } : {}),
        ...(capabilityDelivery ? { capabilityDelivery } : {}),
      };
    };
    return await runDelegationCreate(
      input,
      readAuthority,
      attemptClaim?.taskId,
      async (id, canAdoptUnstartedWorktree) => {
        try {
          const start = () => create(id, canAdoptUnstartedWorktree);
          return sharedProject &&
            startsAsWriter &&
            orchestrationService.serializeDelegatedWorkspaceStart
            ? await orchestrationService.serializeDelegatedWorkspaceStart(
                sharedProject.cwd,
                start,
              )
            : await start();
        } catch (error) {
          try {
            await discardUnstartedWorktree?.();
          } catch (cause) {
            throw new AggregateError(
              [error, cause],
              'Could not remove the unstarted worktree.',
            );
          }
          throw error;
        } finally {
          releaseWorktreeStart?.();
        }
      },
      async (id) => orchestrationService.hasSessionStartRecord(id),
    );
  } catch (attemptError) {
    // This local service's rejection must identify this exact command/thread;
    // unknown outcomes and another command's receipt cannot release these files.
    const failure = record(attemptError);
    const receipt = record(failure.receipt);
    const rejectedTurn =
      attemptError instanceof Error &&
      fileBinding !== undefined &&
      receipt.threadId === fileBinding.threadId &&
      receipt.commandType === 'sendTurn' &&
      receipt.status === 'rejected' &&
      failure.outcome !== 'indeterminate';
    if (rejectedTurn) retainFiles = false;
    if (input.stagedFiles && fileBinding && !retainFiles) {
      try {
        await workspaceFiles?.remove();
      } catch (cause) {
        throw new DelegationFileRefusal('delegation_files_cleanup_failed', {
          cause,
        });
      } finally {
        input.stagedFiles.release(fileBinding);
      }
    }
    if (
      input.stagedFiles &&
      retainFiles &&
      !(attemptError instanceof DelegationFileRefusal)
    )
      throw new DelegationFileRefusal('delegation_files_outcome_unknown', {
        cause: attemptError,
      });
    if (input.stagedFiles && rejectedTurn && !retainFiles)
      throw new DelegationFileRefusal('delegation_files_turn_refused', {
        cause: attemptError,
      });
    if (attemptClaim) {
      if (attemptInitialTurnAccepted || attemptInitialTurnReturned) {
        // The initial turn was durably accepted by the adapter (the
        // dispatch returned its real turn id) and the claim already reads
        // `accepted` — or, if the claim write itself failed, `session-
        // started`, which preserves the reserved task reference and the
        // stable client-turn identity for reconciliation against durable
        // turn evidence. A later failure cannot unaccept the turn, and the
        // claim is retained exactly as it is: never refused, never
        // unresolved into a resend.
      } else if (attemptStartCapacityRefusal) {
        await settleAttemptClaim('refused', attemptStartCapacityRefusal);
      } else if (
        attemptTurnFailure !== undefined &&
        attemptTurnFailure === attemptError
      ) {
        try {
          await input.delegationAttemptClaimStore!.settleTurnFailure(
            attemptClaim.key,
            attemptClaim.ownerToken,
            attemptError,
          );
        } catch {
          // A failed commit leaves session-started, which stays fenced.
        }
      } else if (attemptStartInvoked) {
        await settleAttemptClaim('unresolved');
      } else {
        // #2875: a typed refusal's closed code rides the tombstone, so the
        // lookup can say why without free text.
        await settleAttemptClaim(
          'refused',
          attemptError instanceof ReceiverExecutionRefusal
            ? attemptError.code
            : undefined,
        );
      }
    }
    throw attemptError;
  }
}

/**
 * Controlling-Station foreground entrypoint. API routes call this function;
 * CLI/UI/MCP callers never receive or construct the target Environment's
 * apiBase, SSH tunnel, credential, or engine connection binding.
 */
/**
 * #4512: the origin a delegated send records: `delegation` for a new
 * conversation (the delegated child it starts) or one whose current Session
 * is itself unattended, else `unknown`. A conversation id the send names but
 * no Session holds yet is a new conversation too (#4830: classifying it from
 * the facts of a Session that does not exist read `unknown`); one Station
 * cannot read counts as new, so it is never mistaken for a person's chat.
 */
function delegatedTargetOrigin(
  orchestrationService: OrchestrationService | undefined,
  conversationId: string | undefined,
): TurnDispatchOrigin {
  if (!conversationId) return 'delegation';
  if (!orchestrationService) return 'unknown';
  let existing: boolean;
  try {
    existing =
      orchestrationService.conversationSessionIds(conversationId).length > 0;
  } catch {
    existing = false;
  }
  if (!existing) return 'delegation';
  const facts = orchestrationService.sessionDispatchFacts(
    orchestrationService.currentConversationSessionId(conversationId),
  );
  return facts.taskBound || facts.delegatedChild ? 'delegation' : 'unknown';
}

export async function executeExecutionTargetMessage(
  input: AuthorityBearingForegroundMessageInput,
  orchestrationService?: OrchestrationService,
  admission?: ForegroundInvocationAdmission,
  remote?: RemoteStationForwarder,
  context?: ForegroundMessageContext,
): Promise<ForegroundMessageHandle> {
  assertInheritedDelegationToolPolicy(input.delegation);
  context = context ? { ...context } : undefined;
  if (input.clientTurnId || input.handoffIntent)
    input = snapshotTurnSubmissionFields(input, [
      'target',
      'attachments',
      'expectedInputRequest',
      'skillExperience',
      'clientObservation',
    ]);
  const capturedProject = admission?.project;
  const capturedAgent = admission?.agentSpec;
  if (admission) {
    if (
      !orchestrationService ||
      input.target.environment.kind !== 'current' ||
      input.target.agent !== admission.agentId ||
      input.target.model !== undefined ||
      input.target.workspace?.kind !== 'project' ||
      input.target.workspace.projectSlug !== capturedProject!.slug ||
      input.message !== admission.message ||
      input.conversationId !== undefined ||
      !input.readAuthority ||
      !input.userId?.trim() ||
      input.attachments?.length ||
      input.resolveAttachments ||
      input.ambientContext ||
      input.clientObservation ||
      input.delegation ||
      input.automaticBackground ||
      input.ephemeral ||
      input.webhookTokenId ||
      input.handoffCapability ||
      input.handoffIntent
    )
      throw new ForegroundInvocationUnavailableError();
    // Capture the admitted authored inputs before any resolver awaits. Never
    // follow a mutable caller target or reread another Agent/Project later.
    input = {
      ...input,
      message: admission.message,
      target: {
        environment: { kind: 'current' },
        agent: admission.agentId,
        workspace: { kind: 'project', projectSlug: capturedProject!.slug },
      },
    };
  }
  const readAuthority = readAuthorityForInput(input);
  const selectedTarget = await resolveTarget(
    {
      environmentId:
        input.target.environment.kind === 'saved'
          ? input.target.environment.id
          : undefined,
    },
    remote,
    orchestrationService,
  );
  if (
    input.initialChatMemoryMode &&
    (selectedTarget.kind !== 'current' ||
      selectedTarget.relayEnvironmentId ||
      !orchestrationService)
  )
    throw new Error('Private memory choices are local to this Station.');
  if (
    input.skillExperience &&
    (selectedTarget.kind !== 'current' || selectedTarget.relayEnvironmentId)
  )
    throw new Error(
      'Skill experiences require foreground execution on this Station.',
    );
  if (
    admission &&
    (selectedTarget.kind !== 'current' || selectedTarget.relayEnvironmentId)
  )
    throw new ForegroundInvocationUnavailableError();
  localServiceRequiredInHostedMode(
    selectedTarget,
    readAuthority,
    orchestrationService,
  );
  if (input.conversationId && orchestrationService)
    orchestrationService.assertConversationForkContextEnvironment(
      input.conversationId,
      selectedTarget.kind === 'current' && !selectedTarget.relayEnvironmentId,
      readAuthority,
    );
  if (selectedTarget.kind !== 'current' || !orchestrationService) {
    if (input.resolveAttachments) {
      throw new Error(
        'Current-host staged attachments cannot be sent to another Station.',
      );
    }
    // #480 scope correction: the FOREGROUND path has no portable identity
    // or receiver-offer admission. A non-portable Project workspace
    // (`kind: 'project'`, sender-local slug) resolved onto a PEER would
    // execute an unrelated same-slug Project there — refused BEFORE
    // `postForegroundMessage`, so there is no remote POST and no provider
    // effect. This covers both the ProjectSettings thread default (a saved
    // peer default resolved by `projectDefaultEnvironment`) and explicit
    // peer+Project callers. Verified SSH Project forwarding keeps its
    // explicit `pinSshDispatchWorkspace` contract, and peer foreground
    // WITHOUT a Project workspace keeps its prior contract.
    if (
      selectedTarget.kind === 'peer' &&
      input.target.workspace?.kind === 'project'
    ) {
      throw new ReceiverExecutionRefusal(
        'receiver_execution_not_offered',
        RECEIVER_EXECUTION_REFUSAL_COPY.receiver_execution_not_offered,
      );
    }
    const pinnedTarget = await pinSshDispatchWorkspace(
      selectedTarget,
      input.target,
    );
    // #2493: a grant is this Station's proof about this request; the peer
    // derives its own from the credential that reaches it.
    const {
      automaticBackground: _automaticBackground,
      clientObservation: _clientObservation,
      fullAccessGrant: _fullAccessGrant,
      // #2873: this Station's own scope decision; never forwarded.
      dispatchCwdAdmission: _dispatchCwdAdmission,
      delegation: _claimedDelegation,
      delegationAttestation: _claimedAttestation,
      stationControlToolCall: _stationControlToolCall,
      // #3323: this Station's judgement of its own request; never forwarded.
      delegationProvenance: _delegationProvenance,
      ...remoteInput
    } = input;
    const forwarded = input.stationControlToolCall
      ? delegationToForward(input)
      : input.delegation
        ? { delegation: input.delegation }
        : {};
    return postForegroundMessage(
      selectedTarget,
      forwarded.delegation
        ? '/api/orchestration/chat/delegated'
        : input.automaticBackground
          ? '/api/orchestration/chat/background'
          : '/api/orchestration/chat',
      {
        ...remoteInput,
        ...forwarded,
        target: {
          ...pinnedTarget,
          environment: relayEnvironment(selectedTarget),
          ...remoteApprovalCarry(pinnedTarget.model, input.setApprovalMode),
        },
      },
      'The selected Station could not execute the Agent message',
    );
  }
  // #5960: an agent Session starting a new conversation is a new writer in
  // the Project folder, as its delegated child would be. A person's own new
  // chat keeps the folder they chose. Any delegation context marks an agent
  // start (a claimed one only ever adds isolation); only a context Station
  // derived or attested may name the caller, whose own writing never counts.
  const agentStartedNewConversation =
    input.delegation !== undefined && !input.conversationId;
  const verifiedCallerSessionId =
    input.delegationProvenance === 'caller-derived' ||
    input.delegationProvenance === 'runtime-attested'
      ? input.delegation?.parentSessionId
      : undefined;
  let busyFolderWriters: string[] = [];
  const resolverDependencies = {
    ...(agentStartedNewConversation
      ? {
          placeNewWriter: async (
            workspace: Extract<ResolvedWorkspaceTarget, { kind: 'project' }>,
            sessionId: string,
            writer: {
              provider: EngineId;
              modelOptions: Record<string, unknown> | undefined;
            },
          ) => {
            if (!startsAsWorkspaceWriter(writer.provider, writer.modelOptions))
              return { workspace };
            const placement = await decideParallelWriterPlacement(
              orchestrationService,
              workspace,
              new Set([sessionId, verifiedCallerSessionId ?? '']),
              reservedParallelWriterIsolation(),
            );
            busyFolderWriters = placement.activeWriters;
            const decision = placement.decision;
            if (!decision) return { workspace };
            if (decision.policy !== 'isolate') return { workspace, decision };
            await reserveParallelWriterIsolation(decision);
            return {
              workspace: {
                ...workspace,
                workspaceIsolation: {
                  ...workspace.workspaceIsolation,
                  mode: 'worktree' as const,
                },
              },
              decision,
            };
          },
        }
      : {}),
    readInitialConversationContext: async (
      access: EnvironmentAccess,
      initial: {
        conversationId: string;
        agentId: string;
        projectSlug?: string;
        userId?: string;
      },
    ) => {
      if (access.kind !== 'current')
        throw new Error('Saved fork context is local to its owning Station.');
      return orchestrationService.prepareInitialConversationForkContext(
        initial,
        readAuthority,
      );
    },
    resolveEnvironmentAccess: async (_executionTarget: ExecutionTarget) => {
      const target = selectedTarget;
      return {
        apiBase: target.apiBase,
        environmentId: target.environmentId,
        environmentName: target.environmentName,
        kind: target.kind,
        ...(target.projectPath
          ? { verifiedProjectPath: target.projectPath }
          : {}),
        ...(target.remoteHome ? { remoteHome: target.remoteHome } : {}),
        ...(target.requestOptions
          ? { requestOptions: target.requestOptions }
          : {}),
      } satisfies EnvironmentAccess;
    },
    getAgent: async (access: EnvironmentAccess, id: AgentId) => {
      if (capturedAgent) {
        if (admission?.agentId !== id)
          throw new ForegroundInvocationUnavailableError();
        return structuredClone(capturedAgent);
      }
      return readTargetAgent(access, id);
    },
    getConnection: async (access: EnvironmentAccess, id) =>
      readConnection(access as DelegationTarget, id),
    readCredentialSelection: async (access: EnvironmentAccess, id) =>
      access.kind === 'current'
        ? await orchestrationService.readCredentialSelection?.(id)
        : undefined,
    getProject: async (access: EnvironmentAccess, slug: string) => {
      if (capturedProject) {
        if (capturedProject.slug !== slug)
          throw new ForegroundInvocationUnavailableError();
        return structuredClone(capturedProject);
      }
      return readExecutionProject(access, slug, orchestrationService);
    },
    // #2144 slice 2. Only the CURRENT Station answers: `getProject` above
    // reads the selected Station, and this Station's config describes this
    // host. Naming a remote Environment's project with the local default
    // would attribute one host's setting to another's project, so a remote
    // Environment keeps today's behavior — its project record, else shared.
    getStationDefaultWorkspaceIsolation: async (access: EnvironmentAccess) =>
      access.kind === 'current'
        ? await orchestrationService.resolveStationDefaultWorkspaceIsolation?.()
        : undefined,
    getProviderAdapter: (provider) =>
      orchestrationService.getProviderAdapter(provider),
    acpApprovalControl: (connectionId) =>
      // A service without ACP connections (or a narrowed test double) answers none.
      orchestrationService.acpApprovalControlOf?.(connectionId),
    ...(input.userId && !input.automaticBackground && !input.ephemeral
      ? {
          registerWorktreeStartCancel: (
            threadId: string,
            clientTurnId: string | undefined,
          ) =>
            orchestrationService.registerWorktreeStartCancel?.(
              threadId,
              input.userId!,
              readAuthority.tenantExecutionContext,
              clientTurnId,
            ),
        }
      : {}),
    ...(admission
      ? {
          admitWorktreeProvisioning: (
            threadId: string,
            effect: () => Promise<
              | import('@kontourai/station-contracts/workspace-isolation').WorktreeSessionMetadata
              | null
            >,
          ) =>
            admission.invoke(
              'provision',
              {
                threadId,
                agentId: admission.agentId,
                projectSlug: admission.project.slug,
              },
              effect,
            ),
        }
      : {}),
    ownerWritesInSomebodyElses: (
      access: EnvironmentAccess,
      conversationId: string,
      userId: string,
    ) =>
      access.kind === 'current' &&
      orchestrationService.ownerWritesInSomebodyElses(conversationId, userId),
    canContinueConversation: (
      access: EnvironmentAccess,
      conversationId: string,
      userId: string,
    ) =>
      access.kind === 'current' &&
      readAuthority.mode === 'personal' &&
      readAuthority.userId === userId &&
      orchestrationService.canUserReadSession(conversationId, readAuthority) &&
      // Continuing changes the chat: reading it is not enough (RD-7). Asked
      // without a device's standing: the only chats the operator reads and
      // does not own are their own account's, never a person's, and the
      // routes that have the request ask with its standing first.
      orchestrationService.canUserMutateSession(
        orchestrationService.currentConversationSessionId(conversationId) ??
          conversationId,
        userId,
        undefined,
        false,
      ),
    readSessionBinding: async (
      _access: EnvironmentAccess,
      sessionId: string,
    ) => {
      const rootDetail = await orchestrationService.readSession(
        sessionId,
        readAuthority,
        SESSION_BINDING_EVENTS,
      );
      if (!rootDetail) return null;
      const currentSessionId =
        orchestrationService.currentConversationSessionId(sessionId);
      const currentDetail = await orchestrationService.readSession(
        currentSessionId,
        readAuthority,
        SESSION_BINDING_EVENTS,
      );
      const metadata = sessionBinding(rootDetail);
      const retainedWorkspace =
        _access.kind === 'current' &&
        typeof orchestrationService.authorizedConversationWorkspace ===
          'function'
          ? await orchestrationService.authorizedConversationWorkspace(
              sessionId,
            )
          : undefined;
      // #764: same reserved-but-unstarted plain-continuation
      // tail as continueExecutionTargetMessage — fall back to the
      // lineage-aware read so the predecessor's binding governs instead of
      // dead-ending on the execution-binding error below.
      let currentMetadata = currentDetail
        ? sessionBinding(currentDetail)
        : undefined;
      // The provider the conversation's current session runs on, so a
      // successor on the same connection keeps it (ruling R2).
      let currentProvider: unknown = currentDetail
        ? record(currentDetail.session).provider
        : undefined;
      const reservedHandoff = currentDetail
        ? undefined
        : orchestrationService.reservedConversationHandoff(currentSessionId);
      if (
        !currentDetail &&
        !reservedHandoff &&
        typeof orchestrationService.readCurrentConversationSession ===
          'function'
      ) {
        const continued =
          await orchestrationService.readCurrentConversationSession(
            sessionId,
            readAuthority,
          );
        currentMetadata = continued ? sessionBinding(continued) : undefined;
        currentProvider = continued
          ? record(continued.session).provider
          : undefined;
      }
      const boundTarget = reservedHandoff
        ? { kind: 'agent' as const, id: reservedHandoff.targetAgentId }
        : delegationTargetBinding(currentMetadata);
      if (
        !metadata ||
        !boundTarget ||
        typeof metadata.environmentId !== 'string'
      ) {
        throw new Error(
          'The requested conversation has no verified execution binding',
        );
      }
      return {
        environmentId: metadata.environmentId,
        agentId: boundTarget.id,
        ...(reservedHandoff?.targetExecutionAgentId
          ? { executionAgentId: reservedHandoff.targetExecutionAgentId }
          : typeof currentMetadata?.executionAgentId === 'string'
            ? { executionAgentId: currentMetadata.executionAgentId }
            : {}),
        ...(typeof metadata.projectSlug === 'string'
          ? { projectSlug: metadata.projectSlug }
          : {}),
        ...(typeof rootDetail.session.cwd === 'string'
          ? { cwd: rootDetail.session.cwd }
          : {}),
        // #3429: the folder this conversation was admitted into, recorded
        // by the server alone (an adopted attached conversation, or a scoped
        // dispatch). A follow-up naming only the project continues there.
        ...(typeof metadata[DISPATCH_CANONICAL_CWD_METADATA_KEY] === 'string'
          ? {
              admittedCwd: metadata[
                DISPATCH_CANONICAL_CWD_METADATA_KEY
              ] as string,
            }
          : {}),
        ...(retainedWorkspace ? { admittedCwd: retainedWorkspace.cwd } : {}),
        ...(metadata.workspaceIsolation &&
        typeof metadata.workspaceIsolation === 'object' &&
        ((metadata.workspaceIsolation as { mode?: unknown }).mode ===
          'shared' ||
          (metadata.workspaceIsolation as { mode?: unknown }).mode ===
            'worktree')
          ? {
              workspaceIsolation: metadata.workspaceIsolation as {
                mode: 'shared' | 'worktree';
              },
            }
          : {}),
        ...(metadata.worktree && typeof metadata.worktree === 'object'
          ? {
              worktree:
                metadata.worktree as import('@kontourai/station-contracts/workspace-isolation').WorktreeSessionMetadata,
            }
          : {}),
        ...(typeof metadata.userId === 'string'
          ? { userId: metadata.userId }
          : {}),
        ...(reservedHandoff?.targetConnectionId
          ? { connectionId: reservedHandoff.targetConnectionId }
          : typeof currentMetadata?.connectionId === 'string'
            ? { connectionId: currentMetadata.connectionId }
            : {}),
        // A reserved handoff moves to another target; its provider is the
        // target's, not the current session's.
        ...(!reservedHandoff &&
        typeof currentProvider === 'string' &&
        currentProvider
          ? { provider: currentProvider }
          : {}),
      };
    },
    readPendingConversationSubmission: (
      _access: EnvironmentAccess,
      conversationId: string,
      clientTurnId: string,
      userId?: string,
    ) => {
      if (
        typeof orchestrationService.readPendingConversationSubmission !==
        'function'
      )
        throw new Error('The requested conversation is unavailable.');
      return orchestrationService.readPendingConversationSubmission(
        conversationId,
        clientTurnId,
        readAuthority,
        userId,
      );
    },
    inspectConversationTurnKey: (
      _access: EnvironmentAccess,
      conversationId: string,
      clientTurnId: string,
      inputDigest?: string,
    ) => {
      if (typeof orchestrationService.inspectTurnDelivery !== 'function')
        throw new Error('The requested conversation is unavailable.');
      const inspection = orchestrationService.inspectTurnDelivery(
        conversationId,
        clientTurnId,
        readAuthority,
        inputDigest,
      );
      if (inspection === null)
        throw new Error('The requested conversation is unavailable.');
      return inspection;
    },
    readSessionStartMetadata: (
      _access: EnvironmentAccess,
      sessionId: string,
    ) =>
      typeof orchestrationService.readSessionStartMetadata === 'function'
        ? orchestrationService.readSessionStartMetadata(
            sessionId,
            readAuthority,
          )
        : undefined,
    joinConversationTurnKey: async (
      _access: EnvironmentAccess,
      sessionId: string,
      clientTurnId: string,
      signal?: AbortSignal,
      inputDigest?: string,
    ) =>
      typeof orchestrationService.joinHeldTurnKey === 'function'
        ? await orchestrationService.joinHeldTurnKey(
            sessionId,
            clientTurnId,
            signal,
            inputDigest,
          )
        : { outcome: 'in-flight' as const },
    resolveConversationSession: async (
      _access: EnvironmentAccess,
      conversationId: string,
      requested: {
        provider: EngineId;
        connectionId?: string;
        modelOverride?: string;
        expectedInboxSessionId?: string;
        sameSessionOnly?: true;
      },
    ) => {
      // The runtime service always owns this seam. Keep explicitly scoped
      // lightweight compatibility doubles (and an older remote Station
      // reached through its own HTTP route) from inventing a child locally.
      if (
        typeof orchestrationService.resolveConversationContinuation !==
        'function'
      ) {
        return { sessionId: conversationId, startRequired: false };
      }
      // The service forwards `ConversationLineage`'s result as-is, including
      // `retirePredecessorSessionId`, which its declared return type omits.
      return await orchestrationService.resolveConversationContinuation(
        conversationId,
        readAuthority,
        requested,
      );
    },
    retireSession: async (_access: EnvironmentAccess, sessionId: string) => {
      // Conditional at execution time inside the service, not here: the
      // predecessor may have taken a turn since the successor was reserved.
      const context = dispatchContextForAuthority(readAuthority);
      await orchestrationService.retireNeverRanSession(sessionId, {
        userId: context.userId,
        ...(context.tenantExecutionContext
          ? { tenantExecutionContext: context.tenantExecutionContext }
          : {}),
      });
    },
    prepareConversationHandoff: async (access: EnvironmentAccess, handoff) => {
      // The target was resolved by the foreground seam immediately before
      // this call, so configured-agent/engine readiness is proven before the
      // durable marker mutates. Cross-Environment transfer is deliberately
      // not this v1: the immutable conversation binding above requires this
      // exact Environment and workspace.
      const prepared = await orchestrationService.prepareConversationHandoff(
        handoff.conversationId,
        readAuthority,
        {
          agentId: handoff.agentId,
          provider: handoff.provider,
          ...(handoff.executionAgentId
            ? { executionAgentId: handoff.executionAgentId }
            : {}),
          environmentId: access.environmentId,
          ...(handoff.connectionId
            ? { connectionId: handoff.connectionId }
            : {}),
          ...(handoff.modelId ? { modelId: handoff.modelId } : {}),
          idempotencyKey: handoff.idempotencyKey,
          messageDigest: handoff.messageDigest,
          stagedHandoff: handoff.stagedHandoff,
        },
      );
      return {
        marker: prepared.marker,
        ...(prepared.resumeCursor !== undefined
          ? { resumeCursor: prepared.resumeCursor }
          : {}),
        ...(prepared.nativeResumeBindingKey
          ? { nativeResumeBindingKey: prepared.nativeResumeBindingKey }
          : {}),
        ...(prepared.transcriptSeed
          ? { transcriptSeed: prepared.transcriptSeed }
          : {}),
        outcome: prepared.outcome,
        carried: prepared.carried,
        reset: prepared.reset,
        ...(prepared.contextBoundary
          ? { contextBoundary: prepared.contextBoundary }
          : {}),
      };
    },
    readConversationHandoffEffect: async (_access, handoff) =>
      orchestrationService.readConversationHandoffStatus(
        handoff.conversationId,
        handoff.idempotencyKey,
        readAuthority,
        handoff.inputDigest,
      ),
    retireNativeReturnSource: async (_access, handoffSessionId) =>
      orchestrationService.retireNativeReturnSource(
        handoffSessionId,
        readAuthority,
      ),
    retireNativeContinuationSource: async (_access, sourceId, targetId) =>
      orchestrationService.retireNativeContinuationSource(
        sourceId,
        targetId,
        readAuthority,
      ),
    retireHandoffPredecessor: async (_access, targetId) =>
      orchestrationService.retireHandoffPredecessor(targetId, readAuthority),
    claimConversationContextBoundaryColdStart: (
      _access,
      boundaryId,
      startCommandId,
    ) => {
      orchestrationService.claimConversationContextBoundaryColdStart(
        boundaryId,
        startCommandId,
      );
    },
    consumeConversationContextBoundary: (
      _access,
      boundaryId,
      startCommandId,
    ) => {
      orchestrationService.consumeConversationContextBoundary(
        boundaryId,
        startCommandId,
      );
    },
    releaseConversationContextBoundaryFailedClaim: (
      _access,
      boundaryId,
      indeterminate,
    ) => {
      orchestrationService.releaseConversationContextBoundaryFailedClaim(
        boundaryId,
        indeterminate,
      );
    },
    startSession: async (
      _access: EnvironmentAccess,
      startInput,
      startContext,
    ) => {
      // archive#2821 hardening L3: `sessionVisibility` is a reserved
      // metadata key (no public startSession command may set it — see
      // RESERVED_ORCHESTRATION_METADATA_KEYS), so the ordinary public
      // command surface strips it unconditionally. This foreground seam is
      // the one legitimate, server-internal writer: `startInput.metadata`
      // was composed entirely by `executeForegroundMessage` above, never by
      // an HTTP caller, so reading it here is safe. Route through the
      // internal-only escape hatch so orchestration re-stamps it after the
      // strip instead of relying on it merely surviving.
      const ephemeral =
        startInput.metadata?.[SESSION_VISIBILITY_METADATA_KEY] === 'ephemeral';
      const conversationId = startInput.metadata?.conversationId;
      const environmentId = startInput.metadata?.environmentId;
      if (
        typeof conversationId !== 'string' ||
        typeof environmentId !== 'string'
      ) {
        throw new Error('Foreground execution identity was not resolved');
      }
      const retainedWorktree = startInput.metadata?.worktree;
      const workspaceProject = startInput.metadata?.projectSlug;
      const workspaceOwner = retainedWorktree
        ? await orchestrationService.readSession(
            conversationId,
            readAuthority,
            SESSION_BINDING_EVENTS,
          )
        : undefined;
      const retained = retainedWorktree as
        | import('@kontourai/station-contracts/workspace-isolation').WorktreeSessionMetadata
        | undefined;
      // #4507: a Task-owned worktree is admitted only for a Session the
      // server bound to that same Task when it dispatched it; the
      // metadata's own `owner` names which Task to check, not whether to.
      const owningTask =
        retained?.owner?.kind === 'task'
          ? orchestrationService.readTaskRoomExecutionBinding(conversationId)
              ?.taskId
          : undefined;
      if (retained?.owner && owningTask !== retained.owner.taskId)
        throw new Error('The owned conversation worktree is unavailable.');
      const executionWorkspace =
        retained && typeof workspaceProject === 'string' && startInput.cwd
          ? await captureExecutionWorkspaceBinding({
              threadId: startInput.threadId,
              projectSlug: workspaceProject,
              cwd: startInput.cwd,
              worktree: retained,
              ...(owningTask
                ? { ownerTaskId: owningTask }
                : {
                    ownerThreadId:
                      workspaceOwner?.session.threadId ?? startInput.threadId,
                  }),
            })
          : undefined;
      // #484 continuation: a portable follow-up that needs a new child
      // session starts it under the fresh admission — scoped to the
      // lineage-resolved child thread id (the trusted continuation
      // owner), with the server-minted consent (identity + ORIGINAL
      // incarnation) re-stamped so the child's own binding carries the
      // marker the NEXT follow-up enforces. The child runs in the exact
      // admitted coordinate (execution root when it selects the resource,
      // else the resource's bound path) — the admission owns the portable
      // coordinate the same way `getPortableProject` does on the create
      // path — and the effect path rechecks + verifies it adjacent to the
      // adapter start. Ordinary starts are byte-identical.
      if (
        input.taskRoomInvocationAdmission?.expectedSessionId &&
        startInput.threadId !==
          input.taskRoomInvocationAdmission.expectedSessionId
      )
        throw new ReceiverExecutionRefusal(
          'receiver_execution_authority_changed',
          'A room reply cannot replace its agent Session.',
        );
      const followUpEffectAdmission = input.receiverAdmission
        ? receiverEffectAdmissionFor(
            startInput.threadId,
            input.receiverAdmission,
          )
        : undefined;
      const portableStartInput =
        followUpEffectAdmission && input.receiverAdmission
          ? { ...startInput, cwd: followUpEffectAdmission.admitted.cwd }
          : startInput;
      const started = await orchestrationService.startSessionInternal(
        { type: 'start-session', input: portableStartInput },
        dispatchContextForAuthority(
          readAuthority,
          input.clientOrigin,
          input.principal,
          input.ownerAttribution,
          input.fullAccessGrant,
          input.dispatchCwdAdmission,
        ),
        {
          ...(input.taskRoomInvocationAdmission
            ? {
                receiverExecutionAdmission: input.taskRoomInvocationAdmission,
                roomExecutionBinding:
                  input.taskRoomInvocationAdmission.roomBinding,
              }
            : {}),
          ...(executionWorkspace ? { executionWorkspace } : {}),
          ...(ephemeral ? { ephemeralSessionVisibility: true } : {}),
          ...(admission ? { foregroundInvocationAdmission: admission } : {}),
          ...(followUpEffectAdmission && input.receiverAdmission
            ? {
                receiverExecutionAdmission: followUpEffectAdmission,
                portableExecutionConsent: {
                  portableProjectId: input.receiverAdmission.portableProjectId,
                  resourceId: input.receiverAdmission.resourceId,
                  localProjectId:
                    input.receiverAdmission.admittedProject.localProjectId,
                },
              }
            : {}),
          // #3323: stamped beside `delegation` after the reserved-key strip.
          ...(input.delegation && input.delegationProvenance
            ? {
                delegationProvenance: {
                  context: input.delegation,
                  provenance: input.delegationProvenance,
                },
              }
            : {}),
          ...(input.personChatStart &&
          !ephemeral &&
          !startInput.metadata?.delegation
            ? { personChatStart: true as const }
            : {}),
          pendingStartClientTurnId: startContext?.pendingStartClientTurnId,
          ...(startContext?.parallelWriterDecision
            ? { parallelWriterDecision: startContext.parallelWriterDecision }
            : {}),
          ...(startInput.expectedCredential
            ? { expectedCredential: startInput.expectedCredential }
            : {}),
          resourceAdmissionIntent:
            startContext?.resourceAdmissionIntent ??
            (ephemeral
              ? 'webhook'
              : startInput.metadata?.delegation
                ? 'delegated_background'
                : 'interactive_user'),
          conversationIdentity: { conversationId, environmentId },
          ...(typeof startInput.metadata?.contextBoundary === 'object' &&
          startInput.metadata.contextBoundary !== null &&
          typeof (
            startInput.metadata.contextBoundary as { startCommandId?: unknown }
          ).startCommandId === 'string'
            ? {
                commandId: (
                  startInput.metadata.contextBoundary as {
                    startCommandId: string;
                  }
                ).startCommandId,
              }
            : {}),
        },
      );
      await recordCreateRequestStartResult(startInput.threadId, started.status);
      if (
        started.status === 'accepted' &&
        startContext?.parallelWriterDecision
      ) {
        orchestrationService.recordParallelWriterDecision(
          started.session.threadId,
          startContext.parallelWriterDecision,
        );
        for (const id of busyFolderWriters)
          orchestrationService.recordParallelWriterDecision(
            id,
            existingWriterDecision(startContext.parallelWriterDecision),
          );
      }
      if (started.status === 'indeterminate') {
        if (!started.session)
          throw new SessionStartIndeterminateError(started, started.message);
        throw new ForegroundMessageIndeterminateError(
          {
            code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
            outcome: 'indeterminate',
            receipt: started.receipt,
            receiptStatus: started.receiptStatus,
            session: started.session,
          },
          `${started.message} Session ${started.session.threadId} may already be running; do not retry automatically.`,
        );
      }
      if (started.status !== 'accepted') {
        const error = new Error(started.message);
        if (started.code) Object.assign(error, { code: started.code });
        throw error;
      }
      return {
        commandId: started.receipt.commandId,
        sessionId: started.session.threadId,
      };
    },
    nativeMemoryOwnsTranscript:
      orchestrationService.supportsNativeMemoryContinuity?.() === true,
    // #2436: a carried approval pick is recorded here, on this Station,
    // before the send's session start and turn. An engine with no approval
    // knob records nothing (the pick would be a request nothing honours).
    recordApprovalMode: (
      _access: EnvironmentAccess,
      { connectionId, ...pick },
    ) =>
      orchestrationService.approvalKnobForThread(
        pick.threadId,
        pick.provider,
        connectionId,
      )
        ? orchestrationService.recordApprovalModeDecision(pick)
        : undefined,
    approvalPickReachesFullAccess: (_access: EnvironmentAccess, input) =>
      orchestrationService.approvalPickReachesFullAccess(input),
    recordPersonalApprovalDefault: (_access: EnvironmentAccess, hint) =>
      orchestrationService.recordPersonalApprovalDefault(hint),
    sendTurn: async (_access: EnvironmentAccess, turnInput, context) => {
      if (
        input.taskRoomInvocationAdmission?.expectedSessionId &&
        turnInput.threadId !==
          input.taskRoomInvocationAdmission.expectedSessionId
      )
        throw new ReceiverExecutionRefusal(
          'receiver_execution_authority_changed',
          'The room reply Session changed.',
        );
      const command = { type: 'sendTurn' as const, input: turnInput };
      const dispatchContext = dispatchContextForAuthority(
        readAuthority,
        context?.clientOrigin,
        context?.principal,
      );
      // A portable follow-up turn carries the fresh admission into
      // the service turn-effect path (scoped to the turn input's own
      // thread id). Ordinary turns are byte-identical.
      const dispatched = admission
        ? await orchestrationService.dispatchWithReceipt(
            command,
            dispatchContext,
            {
              foregroundInvocationAdmission: admission,
              nativeMemoryReadAuthority: readAuthority,
              ...(input.taskRoomInvocationAdmission
                ? {
                    receiverExecutionAdmission:
                      input.taskRoomInvocationAdmission,
                  }
                : {}),
              ...(context?.submissionDigest !== undefined
                ? { submissionDigest: context.submissionDigest }
                : {}),
              ...(context?.mcpPromptOrigin
                ? { mcpPromptOrigin: context.mcpPromptOrigin }
                : {}),
              ...(context?.personAuthored
                ? { personAuthored: true as const }
                : {}),
              ...(context?.dispatchOrigin
                ? { dispatchOrigin: context.dispatchOrigin }
                : {}),
              ...(context?.resourceAdmissionIntent
                ? { resourceAdmissionIntent: context.resourceAdmissionIntent }
                : {}),
              ...(input.skillExperience
                ? { skillExperience: input.skillExperience }
                : {}),
              ...(input.receiverAdmission
                ? {
                    receiverExecutionAdmission: receiverEffectAdmissionFor(
                      turnInput.threadId,
                      input.receiverAdmission,
                    ),
                  }
                : {}),
            },
          )
        : await orchestrationService.dispatchWithReceipt(
            command,
            dispatchContext,
            {
              nativeMemoryReadAuthority: readAuthority,
              ...(context?.clientObservation
                ? { clientObservation: context.clientObservation }
                : {}),
              ...(input.taskRoomInvocationAdmission
                ? {
                    receiverExecutionAdmission:
                      input.taskRoomInvocationAdmission,
                  }
                : {}),
              ...(context?.submissionDigest !== undefined
                ? { submissionDigest: context.submissionDigest }
                : {}),
              ...(context?.mcpPromptOrigin
                ? { mcpPromptOrigin: context.mcpPromptOrigin }
                : {}),
              ...(context?.personAuthored
                ? { personAuthored: true as const }
                : {}),
              ...(context?.dispatchOrigin
                ? { dispatchOrigin: context.dispatchOrigin }
                : {}),
              ...(context?.resourceAdmissionIntent
                ? { resourceAdmissionIntent: context.resourceAdmissionIntent }
                : {}),
              ...(input.skillExperience
                ? { skillExperience: input.skillExperience }
                : {}),
              ...(input.receiverAdmission
                ? {
                    receiverExecutionAdmission: receiverEffectAdmissionFor(
                      turnInput.threadId,
                      input.receiverAdmission,
                    ),
                  }
                : {}),
            },
          );
      if (!dispatched.result || !('turnId' in dispatched.result)) {
        throw new ForegroundMessageTurnIdentityUnavailableError(
          'Foreground turn acceptance did not include a provider turn id',
        );
      }
      return { turnId: dispatched.result.turnId };
    },
  } satisfies Parameters<typeof executeResolvedForegroundMessage>[1];
  // #4512: a send carrying a delegation context Station itself derived from
  // the calling Session or its own runtime attested (a Station Control
  // `send_message`) is a delegated turn, but only into a Session that is
  // itself unattended. Into an existing conversation it counts only when that
  // conversation's current Session is bound to a Task or is a delegated child
  // Station derived; an agent messaging a person's own chat leaves that chat
  // the person's (`unknown`). A `direct-claim` context is a requester's own
  // word and never counts.
  const delegatedSend =
    input.delegation &&
    (input.delegationProvenance === 'caller-derived' ||
      input.delegationProvenance === 'runtime-attested') &&
    !context?.dispatchOrigin;
  const turnContext: ForegroundMessageContext | undefined = delegatedSend
    ? {
        ...context,
        dispatchOrigin: delegatedTargetOrigin(
          orchestrationService,
          input.conversationId,
        ),
      }
    : context;
  return executeResolvedForegroundMessage(
    input,
    resolverDependencies,
    turnContext,
  );
}

/**
 * The only public-server entrypoint that can request an Agent/engine change
 * beneath an existing conversation.  It supplies an opaque intent; ordinary
 * foreground chat has no equivalent field or route.
 */
export async function handoffExecutionTargetMessage(
  input: AuthorityBearingForegroundMessageInput & {
    idempotencyKey: string;
    stagedHandoff?: StagedConversationHandoff;
  },
  orchestrationService?: OrchestrationService,
): Promise<ForegroundMessageHandle> {
  if (input.target.environment.kind !== 'current') {
    throw new Error(
      'Agent/engine handoff is available only on the conversation current Environment.',
    );
  }
  return executeExecutionTargetMessage(
    {
      ...input,
      handoffIntent: createConversationHandoffIntent(
        input.idempotencyKey,
        input.stagedHandoff,
      ),
    },
    orchestrationService,
  );
}

export type ContinueForegroundMessageInput = Omit<
  AuthorityBearingForegroundMessageInput,
  'target' | 'conversationId'
> & {
  conversationId: string;
  environment?: EnvironmentRef;
  /** A server-validated next-turn selector for the bound Agent. */
  model?: ExecutionModelRequest;
};

/**
 * #2436 HIGH-1: an approval pick sent to another Station travels twice. As
 * `setApprovalMode`, a Station that speaks the command records it (and
 * reports it back). On `model.options.approvalMode`, a Station that predates
 * the command still applies it to the turn, as it always did; one that
 * speaks it applies that channel only while nothing is recorded, so the
 * duplicate is harmless there. An older Station's schema strips the unknown
 * key, which is why the second channel is needed at all.
 */
function remoteApprovalCarry(
  model: ExecutionModelRequest | undefined,
  pick: ApprovalMode | undefined,
): { model?: ExecutionModelRequest } {
  if (!pick) return {};
  return {
    model: {
      ...(model ?? {}),
      options: { ...(model?.options ?? {}), approvalMode: pick },
    },
  };
}

/** Continue only through the Environment+Agent binding persisted at start. */
/**
 * The workspace a resumed conversation runs in, rebuilt from its own session
 * binding. Returns a spreadable fragment so an unbound conversation (a direct
 * chat with no workspace at all) still yields no `workspace` key, which is the
 * one shape the continuation guard accepts as legitimately absent.
 *
 * archive#3421: the project shape was rebuilt and the directory shape was not,
 * so every conversation bound to a plain directory failed to resume.
 */
export function resumedWorkspaceBinding(
  metadata: Record<string, unknown> | undefined,
  sessionCwd: unknown,
): { workspace?: WorkspaceTarget } {
  if (typeof metadata?.projectSlug === 'string') {
    const isolation = metadata.workspaceIsolation;
    const mode =
      isolation && typeof isolation === 'object'
        ? (isolation as { mode?: unknown }).mode
        : undefined;
    return {
      workspace: {
        kind: 'project',
        projectSlug: metadata.projectSlug,
        ...(mode === 'shared' || mode === 'worktree'
          ? { workspaceIsolation: isolation as { mode: 'shared' | 'worktree' } }
          : {}),
      },
    };
  }
  // A directory binding is just as durable as a project one; it simply has no
  // slug to name it by. It lives on the session record rather than in the
  // binding metadata -- the same place the SSH branch above reads it from.
  if (typeof sessionCwd === 'string' && sessionCwd.trim() !== '') {
    return { workspace: { kind: 'directory', cwd: sessionCwd } };
  }
  return {};
}

/**
 * #3568 fix round (A4): whether a `/chat` follow-up's target names exactly
 * what continuing this conversation will use: its bound Agent (and execution
 * Agent) and its bound workspace, with no engine or Agent-definition
 * precondition. The inbox
 * replays a held follow-up through {@link continueExecutionTargetMessage},
 * which rebuilds the target from the binding, so a body that names anything
 * else must take the live path, which checks it while the sender waits.
 * Conservative: a reserved handoff, an unreadable or unbound conversation,
 * or any shape it does not recognise returns no match.
 */
export async function matchFollowUpTargetBinding(
  orchestrationService: OrchestrationService,
  conversationId: string,
  target: ExecutionTarget,
  readAuthority: SessionReadAuthority,
): Promise<{ expectedInboxSessionId?: string } | undefined> {
  if (target.expectedEngine) return undefined;
  const rootDetail = await orchestrationService.readSession(
    conversationId,
    readAuthority,
    SESSION_BINDING_EVENTS,
  );
  if (!rootDetail) return undefined;
  const currentSessionId =
    orchestrationService.currentConversationSessionId(conversationId);
  if (orchestrationService.reservedConversationHandoff(currentSessionId))
    return undefined;
  const currentDetail =
    (await orchestrationService.readSession(
      currentSessionId,
      readAuthority,
      SESSION_BINDING_EVENTS,
    )) ??
    (await orchestrationService.readPreparingContinuationPredecessor?.(
      conversationId,
      currentSessionId,
      readAuthority,
    )) ??
    // A Session only reserved so far (a reset, a chat started again): with
    // messages already waiting for it, this one waits behind them.
    (await orchestrationService.readCurrentConversationSession?.(
      conversationId,
      readAuthority,
    ));
  if (!currentDetail) return undefined;
  const metadata = sessionBinding(rootDetail);
  const currentMetadata = sessionBinding(currentDetail);
  const bound = delegationTargetBinding(currentMetadata);
  if (!bound || !metadata) return undefined;
  const agent = target.agent;
  // A stale-definition precondition is checked only by the live path.
  if (typeof agent !== 'string' && agent.expectedDefinitionFingerprint)
    return undefined;
  const requestedAgent = typeof agent === 'string' ? agent : agent.agent;
  const requestedExecution =
    typeof agent === 'string' ? undefined : agent.executionAgent;
  const boundExecution =
    typeof currentMetadata?.executionAgentId === 'string'
      ? currentMetadata.executionAgentId
      : undefined;
  if (requestedAgent !== bound.id || requestedExecution !== boundExecution)
    return undefined;
  const workspace = resumedWorkspaceBinding(
    metadata,
    record(rootDetail.session).cwd,
  ).workspace;
  const requested = target.workspace;
  const matched =
    currentDetail.session.threadId === currentSessionId
      ? {}
      : { expectedInboxSessionId: currentSessionId };
  if (!requested) {
    if (!workspace) return matched;
    if (
      workspace.kind === 'directory' &&
      rootDetail.session.cwdManagedWorkspace === true &&
      currentDetail.session.cwd === workspace.cwd
    )
      return { expectedInboxSessionId: currentSessionId };
    return undefined;
  }
  if (
    (requested.kind === 'project' &&
      workspace?.kind === 'project' &&
      workspace.projectSlug === requested.projectSlug &&
      requested.cwd === undefined &&
      requested.workspaceIsolation === undefined) ||
    (requested.kind === 'directory' &&
      workspace?.kind === 'directory' &&
      workspace.cwd === requested.cwd)
  )
    return matched;
  return undefined;
}

export async function continueExecutionTargetMessage(
  input: ContinueForegroundMessageInput,
  orchestrationService?: OrchestrationService,
  remote?: RemoteStationForwarder,
  context?: ForegroundMessageContext,
): Promise<ForegroundMessageHandle> {
  context = context ? { ...context } : undefined;
  if (input.clientTurnId)
    input = snapshotTurnSubmissionFields(input, [
      'model',
      'environment',
      'attachments',
      'expectedInputRequest',
      'skillExperience',
      'clientObservation',
    ]);
  const readAuthority = readAuthorityForInput(input);
  const selectedTarget = await resolveTarget(
    {
      environmentId:
        input.environment?.kind === 'saved' ? input.environment.id : undefined,
    },
    remote,
    orchestrationService,
  );
  if (selectedTarget.kind !== 'current' || !orchestrationService) {
    if (selectedTarget.kind === 'ssh') {
      const detail = await existingSession(
        selectedTarget,
        input.conversationId,
      );
      const cwd = detail?.session?.cwd;
      if (typeof cwd !== 'string') {
        throw new Error(
          'The requested conversation has no persisted workspace binding',
        );
      }
      assertVerifiedSshWorkspace(
        selectedTarget,
        cwd,
        'The requested conversation workspace',
      );
    }
    return postForegroundMessage(
      selectedTarget,
      `/api/orchestration/chat/${encodeURIComponent(input.conversationId)}/continue`,
      {
        message: input.message,
        // Always said: another Station continues a chat only when told that it
        // means one of its own.
        environment: relayEnvironment(selectedTarget),
        ...(input.attachments ? { attachments: input.attachments } : {}),
        ...(input.ambientContext
          ? { ambientContext: input.ambientContext }
          : {}),
        ...(input.clientTurnId ? { clientTurnId: input.clientTurnId } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...remoteApprovalCarry(input.model, input.setApprovalMode),
        ...(input.setApprovalMode
          ? {
              setApprovalMode: input.setApprovalMode,
              ...(input.setApprovalModeBasedOn !== undefined
                ? { setApprovalModeBasedOn: input.setApprovalModeBasedOn }
                : {}),
            }
          : {}),
      },
      'Station could not continue the Agent conversation',
    );
  }
  // Before the first part is read: the owner may not be able to read it.
  if (
    orchestrationService.ownerWritesInSomebodyElses(
      input.conversationId,
      readAuthority.userId,
    )
  )
    throw new SomebodyElsesPartError();
  const rootDetail = await orchestrationService.readSession(
    input.conversationId,
    readAuthority,
    SESSION_BINDING_EVENTS,
  );
  if (!rootDetail) throw new Error('The requested conversation was not found');
  const currentSessionId = orchestrationService.currentConversationSessionId(
    input.conversationId,
  );
  if (
    context?.expectedInboxSessionId !== undefined &&
    currentSessionId !== context.expectedInboxSessionId
  )
    throw new Error('The conversation changed while this message was waiting.');
  const currentDetail = await orchestrationService.readSession(
    currentSessionId,
    readAuthority,
    SESSION_BINDING_EVENTS,
  );
  const metadata = sessionBinding(rootDetail);
  // #764: when the lineage tail is a reserved-but-unstarted
  // plain continuation (no Session record, no handoff marker), the raw child
  // read is null. The lineage-aware read resolves that exact tail back to its
  // authorized predecessor, whose binding still governs the conversation —
  // without it, a retried continue after a failed start dead-ends on the
  // binding error below.
  let currentMetadata = currentDetail
    ? sessionBinding(currentDetail)
    : undefined;
  const reservedHandoff = currentDetail
    ? undefined
    : orchestrationService.reservedConversationHandoff(currentSessionId);
  if (
    !currentDetail &&
    !reservedHandoff &&
    typeof orchestrationService.readCurrentConversationSession === 'function'
  ) {
    const continued = await orchestrationService.readCurrentConversationSession(
      input.conversationId,
      readAuthority,
    );
    currentMetadata = continued ? sessionBinding(continued) : undefined;
  }
  const boundTarget = reservedHandoff
    ? { kind: 'agent' as const, id: reservedHandoff.targetAgentId }
    : delegationTargetBinding(currentMetadata);
  if (
    !boundTarget ||
    metadata?.environmentId !== selectedTarget.environmentId
  ) {
    throw new Error(
      'The requested conversation has no verified local Environment and Agent binding',
    );
  }
  return executeExecutionTargetMessage(
    {
      ...input,
      conversationId: input.conversationId,
      target: {
        environment: { kind: 'current' },
        agent: reservedHandoff?.targetExecutionAgentId
          ? {
              kind: 'agent-execution-override',
              agent: agentId(boundTarget.id),
              executionAgent: agentId(reservedHandoff.targetExecutionAgentId),
            }
          : typeof currentMetadata?.executionAgentId === 'string'
            ? {
                kind: 'agent-execution-override',
                agent: agentId(boundTarget.id),
                executionAgent: agentId(currentMetadata.executionAgentId),
                ...(typeof currentMetadata.expectedDefinitionFingerprint ===
                'string'
                  ? {
                      expectedDefinitionFingerprint:
                        currentMetadata.expectedDefinitionFingerprint,
                    }
                  : {}),
              }
            : agentId(boundTarget.id),
        // archive#3421: a continuation names a conversation, and that
        // conversation already knows its workspace -- so it is rebuilt from the
        // binding, never re-supplied by the caller (the CLI deliberately sends
        // none, and refuses workspace flags on a resume).
        //
        // Only the project shape used to be rebuilt. A conversation bound to a
        // DIRECTORY -- which is every chat started outside a registered project,
        // including every `station chat` from a shell -- got no workspace at
        // all, and the continuation guard reads an absent workspace beside a
        // bound cwd as a mismatch. So the resume command the CLI prints in its
        // own success output could never work.
        ...resumedWorkspaceBinding(metadata, record(rootDetail.session).cwd),
        ...(input.model ? { model: input.model } : {}),
      },
    },
    orchestrationService,
    undefined,
    undefined,
    context,
  );
}
