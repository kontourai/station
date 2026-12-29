import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type ConversationKeyInspection,
  conversationKeyDecision,
  keyInFlightError,
} from '@kontourai/monument';
import type { AgentDelegationContext } from '@kontourai/station-contracts/agent';
import type { AgentId } from '@kontourai/station-contracts/agent-identity';
import type { AttentionRequestReference } from '@kontourai/station-contracts/attention';
import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type { ConversationContextBoundaryProjection } from '@kontourai/station-contracts/conversation-context-boundary';
import type { CoordinatorForegroundTurnContext } from '@kontourai/station-contracts/coordinator';
import type {
  ExecutionResolutionReceipt,
  ExecutionTarget,
  ResolvedExecutionEngine,
  ResolvedWorkspaceTarget,
} from '@kontourai/station-contracts/execution-target';
import type { InitialChatMemoryMode } from '@kontourai/station-contracts/knowledge-memory';
import {
  type ConversationHandoffEffectStatus,
  type ConversationInboxEntry,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  type ForegroundMessageIndeterminate,
  type SetApprovalModeResult,
  type StagedConversationHandoff,
} from '@kontourai/station-contracts/orchestration';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type {
  ApprovalMode,
  EngineId,
  ProviderSendTurnInput,
  ProviderSessionStartInput,
} from '@kontourai/station-contracts/provider';
import {
  isAcpFamilyEngine,
  readProviderDurabilityProfile,
  SESSION_VISIBILITY_METADATA_KEY,
  STATION_TOOLS_START_PARAMETER_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { TurnDispatchOrigin } from '@kontourai/station-contracts/runtime-events';
import type { SkillExperienceStartInputV1 } from '@kontourai/station-contracts/skill-experience';
import type {
  ParallelWriterDecision,
  WorkspaceIsolationConfig,
  WorktreeSessionMetadata,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  ClientTurnInputConflictError,
  PersonAuthoredTurnRequiredError,
} from '../../providers/adapter-shape.js';
import { assertProviderChatAttachments } from '../../providers/sessions/chat-attachments.js';
import {
  type FullAccessGrant,
  FullAccessNotGrantedError,
  isFullAccessGrant,
} from '../../security/coding-authority.js';
import { raceWithSignal } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import { canonicalPath } from '../../utils/path-containment.js';
import type { InitialConversationForkContext } from '../orchestration/conversation-fork-context.js';
import type { ConversationContextSeedPin } from '../orchestration/conversation-handoff-module.js';
import { ConversationSameSessionRequiredError } from '../orchestration/conversation-same-session.js';
import { markCreateRequestStarting } from '../orchestration/create-request-claims.js';
import {
  assertInheritedDelegationToolBinding,
  assertInheritedDelegationToolPolicy,
  captureInheritedDelegationToolContext,
} from '../orchestration/delegation-tool-policy.js';
import type { DispatchCwdAdmission } from '../orchestration/dispatch-cwd-admission.js';
import type { StartOwnerAttribution } from '../orchestration/session-owner-attribution.js';
import { SomebodyElsesPartError } from '../orchestration/somebody-elses-part.js';
import { ConversationTurnQueuedError } from '../orchestration/thread-inbox.js';
import {
  foregroundTurnSubmissionDigest,
  type StagedTurnSubmission,
  snapshotTurnSubmissionFields,
  snapshotTurnSubmissionValue,
} from '../orchestration/turn-submission-digest.js';
import { assertProjectWorktreeDirectory } from '../projects/project-service.js';
import {
  WorktreeProvisioningService,
  type WorktreeProvisionRequest,
  WorktreeUnavailableError,
} from '../projects/worktree-provisioning-service.js';
import {
  ContinuationWorkspaceError,
  legacyWorktreeContinuationRefusal,
} from './continuation-workspace-error.js';
import {
  AgentCatalogRefreshingError,
  agentExecutionBindingMetadata,
  type EnvironmentAccess,
  type ExecutionTargetResolverDependencies,
  resolveExecutionTarget,
} from './execution-target-resolver.js';
import {
  boundStart,
  remainingStartMs,
  startDeadline,
} from './start-deadline.js';

export { ContinuationWorkspaceError };

const logger = createLogger({ name: 'execution-target-execution' });

/**
 * #4162: session-start metadata naming the client key of the send a
 * foreground start was for.
 */
const START_CLIENT_TURN_METADATA_KEY = 'startClientTurnId';

function engineConnectionOf(
  engine: ResolvedExecutionEngine,
): string | undefined {
  return engine.kind === 'connection' ? engine.connectionId : undefined;
}

export async function provisionProjectWorktree(
  workspace: Extract<ResolvedWorkspaceTarget, { kind: 'project' }>,
  threadId: string,
  providerKind: EngineId,
  deps: Pick<
    ExecutionTargetExecutionDependencies,
    'provisionWorktree' | 'admitWorktreeProvisioning'
  >,
  signal?: AbortSignal,
  options?: { excludeUncommittedSource?: true },
): Promise<WorktreeSessionMetadata | null> {
  await assertProjectWorktreeDirectory(workspace.projectSlug, workspace.cwd);
  const provision = () =>
    (deps.provisionWorktree ?? defaultWorktreeProvisioner)({
      repoPath: workspace.cwd,
      threadId,
      providerKind,
      isolation: workspace.workspaceIsolation,
      signal,
      ...(options?.excludeUncommittedSource
        ? { excludeUncommittedSource: true as const }
        : {}),
    });
  return await (deps.admitWorktreeProvisioning
    ? deps.admitWorktreeProvisioning(threadId, provision)
    : provision());
}

/**
 * A conversation's worktree holds work in progress, committed or not, and the
 * conversation's next message runs in it. A Session exit is not a decision
 * about that work (#5957): the worktree and its branch stay until a person
 * discards them, unless the start's own policy says in so many words to
 * remove them. This covers every conversation a person can open again (a
 * chat, a scheduled chat, one an agent or a channel started). An ephemeral
 * start is hidden and never continued, so the caller leaves its policy alone;
 * a Task or a delegation states its own policy where it provisions.
 */
function keptAtSessionExit(
  workspace: Extract<ResolvedWorkspaceTarget, { kind: 'project' }>,
): Extract<ResolvedWorkspaceTarget, { kind: 'project' }> {
  const policy = workspace.workspaceIsolation.policy;
  if (policy?.cleanupOnCompletion !== undefined) return workspace;
  return {
    ...workspace,
    workspaceIsolation: {
      ...workspace.workspaceIsolation,
      policy: { ...policy, cleanupOnCompletion: false },
    },
  };
}

/**
 * Server-only facts about a foreground send, set by Station's own callers
 * (the conversation inbox), never read from a request body.
 */
export interface ForegroundMessageContext {
  submissionDigest?: string;
  inboxPlacement?: true;
  expectedInboxSessionId?: string;
  /**
   * #5869: the turn runs in the conversation's current Session as itself,
   * or not at all. A continuation that would start a Session (a reserved
   * child, a handoff's, a successor) is refused before anything starts.
   */
  sameSessionOnly?: true;
  /** #4512: forwarded to `sendTurn` and stamped on `turn.started`. */
  dispatchOrigin?: TurnDispatchOrigin;
}

export interface ForegroundMessageInput
  extends CoordinatorForegroundTurnContext {
  skillExperience?: SkillExperienceStartInputV1;
  expectedInputRequest?: AttentionRequestReference;
  target: ExecutionTarget;
  message: string;
  mcpPromptOrigin?: import('@kontourai/station-contracts/mcp-prompts').VerifiedMcpPromptOrigin;
  /**
   * #4827: set by server code only, at an entry point that proved a person
   * typed `message` into one of Station's clients (`personTypedRequest`).
   * Forwarded to `sendTurn` and stamped on `turn.started` as
   * `authoredBy: 'person'`; absent everywhere else.
   */
  personAuthored?: true;
  initialChatMemoryMode?: InitialChatMemoryMode;
  /** Host-bound closure. Never forwarded as a provider option. */
  initializeChatMemory?: (conversationId: string) => void;
  /**
   * #6067: `none` starts the conversation without Station's default
   * orchestration tools. Carried on the start as the restrict-only
   * `stationTools` metadata the start reads; a send into a conversation that
   * already started ignores it, because the choice is fixed at its start.
   */
  stationTools?: 'none';
  conversationId?: string;
  attachments?: ChatAttachmentInput[];
  stagedSubmission?: StagedTurnSubmission;
  /** Authorized staged bytes; inspection validates an earlier proof holder without binding. */
  resolveAttachments?: (
    binding: {
      threadId: string;
      clientTurnId: string;
    },
    options?: { inspectOnly?: true },
  ) => ChatAttachmentInput[];
  ambientContext?: string;
  clientTurnId?: string;
  /**
   * Stops only the bounded waits before anything is sent, when the caller goes
   * away: for the Agents while they are read again, and the one a same-key
   * retry spends joining another attempt's turn (#3568). The route passes its
   * request's signal here. It is never a send's signal: a send must still go
   * through once Station has it (`sendTurn`'s own `signal` contract).
   */
  joinWaitSignal?: AbortSignal;
  /**
   * #2436: an approval-posture decision this send carries (made before the
   * chat had a session, or while its client was offline). It is recorded
   * BEFORE this send's session start and turn, so the spawn is already in it,
   * compare-and-set against `setApprovalModeBasedOn` (see
   * `SetApprovalModeCommand.basedOnSequence`).
   */
  setApprovalMode?: ApprovalMode;
  setApprovalModeBasedOn?: number | null;
  /** Opaque, expiring capability returned by a critical admission challenge. */
  /** Server-owned fixed-route identity for durable automatic queue replay. */
  automaticBackground?: true;
  delegation?: AgentDelegationContext;
  userId?: string;
  /**
   * archive#4075 stage 2: the caller's resolved `PrincipalRef`, additive
   * alongside `userId`. Resolved at the HTTP/auth seam like `clientOrigin`
   * below; threaded to `deps.sendTurn`'s context so the resulting
   * `turn.started` is attributed at emit time (never inferred after the
   * fact). `undefined` for any caller of this module that has not been
   * updated to resolve one — that caller's turns simply carry no
   * `principal`, an additive/optional field everywhere it lands.
   */
  principal?: PrincipalRef;
  /**
   * Station #90 lane D (B2/R1): set only by the dispatch routes, for an
   * internal-principal request with no verified-bound caller. It rides the
   * start's dispatch context, and `OrchestrationService` stamps it on the
   * new session so it acts for no one (`session-owner-attribution.ts`).
   */
  ownerAttribution?: StartOwnerAttribution;
  /**
   * #2493: set only by the dispatch routes, from the request itself
   * (`resolveDispatchActor`). It rides the start's dispatch context, where
   * `OrchestrationService` lets the session run `host` only with it.
   */
  fullAccessGrant?: FullAccessGrant | null;
  /**
   * #2873: set only by the dispatch route that starts a new session for a
   * scoped station-control caller. It rides the start's dispatch context,
   * where `OrchestrationService` runs the scope decision again beside the
   * engine spawn.
   */
  dispatchCwdAdmission?: DispatchCwdAdmission;
  /** Resolved at the HTTP/auth seam; not accepted by public JSON schemas. */
  clientOrigin?: ClientOrigin;
  /**
   * Server-owned visibility choice for machine-triggered turns. It is not in
   * the public orchestration schema: external callers cannot make an ordinary
   * chat disappear by supplying it in JSON.
   */
  ephemeral?: boolean;
  /**
   * archive#2821 hardening M3: the inbound webhook token identity that
   * started this turn, stamped into session-start metadata beside
   * `sessionVisibility` so an operator can answer "which sessions did this
   * token start?" from disk. Server-owned like `ephemeral` above — never a
   * public-schema field.
   */
  webhookTokenId?: string;
  /**
   * Opaque, server-minted capability for the one explicit Agent/engine
   * handoff path.  Public chat JSON and ordinary callers cannot manufacture
   * it, so they remain bound to the conversation's Agent.
   */
  handoffCapability?: ConversationHandoffLaunchCapability;
  /** Server-only intent; it is converted to a capability only after preflight. */
  handoffIntent?: ConversationHandoffIntent;
  /**
   * Set only by the `/chat` route, from the request itself
   * (`isPersonChatRequest`): a person's own interactive chat, not an agent,
   * a peer Station's delegation credential, a delegation or an automatic
   * replay. Never a public-schema field.
   */
  personChatStart?: true;
  /**
   * The title a server-side starter gives the conversation it creates (a
   * scheduled automation's dedicated chat is titled with its display name).
   * Stamped on the start's existing start-title metadata (`delegationTitle`),
   * which the title projections already read. Server-internal like
   * `personChatStart`: no route reads it from a request body, and it does not
   * make the session a delegated one.
   */
  startTitle?: string;
  /**
   * The person's personal per-engine approval default, sent by their
   * composer on a chat's first send as a HINT, not a pick: the server records
   * it only for a new conversation of a person's own chat, and only when no
   * higher layer (Agent default, Project layer) decides.
   */
  personalApprovalDefault?: ApprovalMode;
}

const conversationHandoffLaunchCapabilityBrand = Symbol(
  'conversationHandoffLaunchCapability',
);

type ConversationHandoffLaunchCapability = Readonly<{
  conversationId: string;
  predecessorSessionId: string;
  sessionId: string;
  targetAgentId: string;
  targetEnvironmentId: string;
  targetConnectionId?: string;
  transcriptSeed: string;
  nativeReturnSourceSessionId?: string;
  resumeCursor?: unknown;
  nativeResumeBindingKey?: string;
  [conversationHandoffLaunchCapabilityBrand]: true;
}>;

/**
 * The handoff authority calls this only after target readiness and durable
 * reservation succeed.  It is intentionally not a boolean escape hatch.
 */
function createConversationHandoffLaunchCapability(
  input: Omit<
    ConversationHandoffLaunchCapability,
    typeof conversationHandoffLaunchCapabilityBrand
  >,
): ConversationHandoffLaunchCapability {
  return Object.freeze({
    ...input,
    [conversationHandoffLaunchCapabilityBrand]: true as const,
  });
}

const conversationHandoffIntentBrand = Symbol('conversationHandoffIntent');
type ConversationHandoffIntent = Readonly<{
  idempotencyKey: string;
  stagedHandoff?: StagedConversationHandoff;
  [conversationHandoffIntentBrand]: true;
}>;
export function createConversationHandoffIntent(
  idempotencyKey: string,
  stagedHandoff?: StagedConversationHandoff,
): ConversationHandoffIntent {
  return Object.freeze({
    idempotencyKey,
    ...(stagedHandoff
      ? { stagedHandoff: Object.freeze({ ...stagedHandoff }) }
      : {}),
    [conversationHandoffIntentBrand]: true as const,
  });
}

export interface ForegroundMessageHandle {
  conversationId: string;
  sessionId: string;
  /** Exact provider turn identity; session identity is not terminal evidence. */
  providerTurnId: string;
  target: { kind: 'agent'; id: AgentId };
  resolution: ExecutionResolutionReceipt;
  /**
   * #4162: this send started `sessionId` (a new conversation, a successor, or
   * a handoff target), so `resolution.engine` is the engine that Session runs
   * on. Absent when the turn went to an already-running Session, whose engine
   * may differ from the Agent's current binding that `resolution` describes.
   */
  sessionStarted?: true;
  /** Present only for the explicit Agent/engine handoff route. */
  handoff?: {
    predecessorSessionId: string;
    sessionId: string;
    currentSessionId: string;
    outcome: 'created' | 'existing';
    target: {
      agentId: AgentId;
      executionAgentId?: AgentId;
      provider?: EngineId;
      expectedDefinitionFingerprint?: string;
      engine: ResolvedExecutionEngine;
      modelId?: string;
    };
    carried: readonly string[];
    reset: readonly string[];
  };
  /**
   * #2436: what became of the approval pick this send carried: recorded, or
   * dropped because a newer decision stands (`recorded: false`). Absent when
   * the send carried none, or the Station that ran it predates the command.
   */
  approvalMode?: SetApprovalModeResult;
}

/**
 * A foreground start reached session effects but cannot prove its accepted
 * command receipt. The route and SDK preserve this exact evidence so a caller
 * can observe the session instead of issuing a duplicate start.
 */
export class ForegroundMessageIndeterminateError extends Error {
  readonly code = FOREGROUND_MESSAGE_INDETERMINATE_CODE;
  readonly outcome = 'indeterminate' as const;

  constructor(
    readonly detail: ForegroundMessageIndeterminate,
    message: string,
  ) {
    super(message);
    this.name = 'ForegroundMessageIndeterminateError';
  }
}

/**
 * A provider call may have succeeded but omitted the terminal correlation
 * required by the foreground Interface. It deliberately carries the same
 * stable outcome code without inventing a receipt or session projection.
 */
export class ForegroundMessageTurnIdentityUnavailableError extends Error {
  readonly code = FOREGROUND_MESSAGE_INDETERMINATE_CODE;
  readonly outcome = 'indeterminate' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ForegroundMessageTurnIdentityUnavailableError';
  }
}

/**
 * A remote Station can serialize the same fact into a different Error class.
 * The stable code/outcome pair is sufficient to preserve its no-cleanup rule.
 */
function mayHaveStartedForegroundSession(error: unknown): boolean {
  return (
    error instanceof ForegroundMessageIndeterminateError ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code ===
        FOREGROUND_MESSAGE_INDETERMINATE_CODE &&
      (error as { outcome?: unknown }).outcome === 'indeterminate')
  );
}

export interface ExecutionSessionBinding {
  environmentId: string;
  agentId: string;
  executionAgentId?: string;
  connectionId?: string;
  userId?: string;
  projectSlug?: string;
  cwd?: string;
  /**
   * #3429: the canonical folder the server admitted this conversation into
   * (`dispatchCanonicalCwd`): an adopted attached conversation's own folder,
   * a scoped dispatch's, or the persisted folder reauthorized against its
   * original Project incarnation and a current attached resource. Never caller-supplied.
   */
  admittedCwd?: string;
  workspaceIsolation?: WorkspaceIsolationConfig;
  worktree?: WorktreeSessionMetadata;
  /** The provider the conversation's current session runs on. */
  provider?: EngineId;
}

/**
 * Ruling R2: a conversation keeps the provider it started with. A saved ACP
 * connection can be run by more than one ACP-family engine (`acp`, and
 * `opencode` behind its Feature Preview), and which one a new chat gets
 * follows the preview. A follow-up, and any successor session it starts,
 * stays on the provider the conversation's current session runs on, so
 * turning the preview on or off never moves an existing chat (and no stored
 * record is rewritten). Another connection, or a provider outside the ACP
 * family, is a real change of engine and resolves as before.
 */
function keepConversationProvider<
  T extends {
    provider: EngineId;
    engine: ResolvedExecutionEngine;
  },
>(resolved: T, binding: ExecutionSessionBinding | null | undefined): T {
  const stored = binding?.provider;
  if (
    !stored ||
    stored === resolved.provider ||
    resolved.engine.kind !== 'connection' ||
    !binding?.connectionId ||
    binding.connectionId !== String(resolved.engine.connectionId) ||
    !isAcpFamilyEngine(stored) ||
    !isAcpFamilyEngine(resolved.provider)
  )
    return resolved;
  return { ...resolved, provider: stored };
}

export interface ExecutionTargetExecutionDependencies
  extends ExecutionTargetResolverDependencies {
  /** Private local owner: native prompt history supplies its own authorized lineage. */
  nativeMemoryOwnsTranscript?: boolean;
  /** Whether the Station's owner would write in a chat with somebody else's part. */
  ownerWritesInSomebodyElses?: (
    access: EnvironmentAccess,
    conversationId: string,
    userId: string,
  ) => boolean;
  /** Request-bound authorization for shared personal conversations; never caller input. */
  canContinueConversation?: (
    access: EnvironmentAccess,
    conversationId: string,
    userId: string,
  ) => boolean;
  readSessionBinding: (
    access: EnvironmentAccess,
    sessionId: string,
  ) => Promise<ExecutionSessionBinding | null>;
  readInitialConversationContext: (
    access: EnvironmentAccess,
    input: {
      conversationId: string;
      agentId: string;
      projectSlug?: string;
      userId?: string;
    },
  ) => Promise<InitialConversationForkContext | undefined>;
  startSession: (
    access: EnvironmentAccess,
    input: ProviderSessionStartInput,
    context?: {
      resourceAdmissionIntent?: 'queued_background';
      pendingStartClientTurnId?: string;
      /** #5960: recorded on the new Session's start (`placeNewWriter`). */
      parallelWriterDecision?: ParallelWriterDecision;
    },
  ) => Promise<{ commandId: string; sessionId: string } | undefined>;
  /**
   * #5960: where a new conversation an agent Session started writes, when
   * its Project resolves to a shared folder. Applies the Project's
   * parallel-writer policy the way a delegated start does: another writer
   * active there isolates it into its own worktree, warns, or refuses (by
   * throwing). Supplied only for an agent-started new conversation, so a
   * person's own start keeps the folder they chose.
   */
  placeNewWriter?: (
    workspace: Extract<ResolvedWorkspaceTarget, { kind: 'project' }>,
    sessionId: string,
    writer: {
      provider: EngineId;
      modelOptions: Record<string, unknown> | undefined;
    },
  ) => Promise<{
    workspace: Extract<ResolvedWorkspaceTarget, { kind: 'project' }>;
    decision?: ParallelWriterDecision;
  }>;
  sendTurn: (
    access: EnvironmentAccess,
    input: ProviderSendTurnInput,
    context?: {
      clientOrigin?: ClientOrigin;
      principal?: PrincipalRef;
      submissionDigest?: string | null;
      clientObservation?: ForegroundMessageInput['clientObservation'];
      mcpPromptOrigin?: import('@kontourai/station-contracts/mcp-prompts').VerifiedMcpPromptOrigin;
      dispatchOrigin?: TurnDispatchOrigin;
      /**
       * #4568: an automatic send's respawn of a cold Session keeps background
       * admission even when it carries a person's recorded origin.
       */
      resourceAdmissionIntent?: 'queued_background';
      personAuthored?: true;
    },
  ) => Promise<{ turnId: string }>;
  /**
   * #2436: record the approval pick a send carries on the session it is
   * about to start or continue, before either happens. Absent: a Station
   * seam that does not speak the command (the pick is then not recorded,
   * and no result is reported).
   */
  recordApprovalMode?: (
    access: EnvironmentAccess,
    input: {
      threadId: string;
      provider: EngineId;
      /** #3290: the engine connection, which decides an ACP thread's knob. */
      connectionId?: string;
      approvalMode: ApprovalMode;
      basedOnSequence: number | null;
      clientOrigin?: ClientOrigin;
      principal?: PrincipalRef;
    },
  ) => SetApprovalModeResult | undefined;
  /**
   * #2377 slice C1: whether recording `pick` would run `threadId`'s engine at
   * full access (`OrchestrationService.approvalPickReachesFullAccess`).
   * Absent beside `recordApprovalMode`, a Default or `never` pick without a
   * grant is refused as if it did.
   */
  approvalPickReachesFullAccess?: (
    access: EnvironmentAccess,
    input: { threadId: string; pick: ApprovalMode; agentSlug: string },
  ) => Promise<boolean>;
  /**
   * A person's personal default for a new chat, recorded only when no
   * higher layer decides (`OrchestrationService.recordPersonalApprovalDefault`).
   * Absent: a Station seam that does not speak it; the hint is then dropped.
   */
  recordPersonalApprovalDefault?: (
    access: EnvironmentAccess,
    input: {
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
    },
  ) => Promise<
    | { outcome: 'not-applied' }
    | { outcome: 'refused-full-access' }
    | { outcome: 'recorded'; result: SetApprovalModeResult }
  >;
  /** An authorized sender's existing FIFO entry, before any live continuation effect. */
  readPendingConversationSubmission?: (
    access: EnvironmentAccess,
    conversationId: string,
    clientTurnId: string,
    userId?: string,
  ) =>
    | {
        entry: ConversationInboxEntry & { clientTurnId: string };
        inputDigest?: string;
      }
    | undefined;
  /** Read the key across the authorized conversation before reserving a successor. */
  inspectConversationTurnKey?: (
    access: EnvironmentAccess,
    conversationId: string,
    clientTurnId: string,
    inputDigest?: string,
  ) => ConversationKeyInspection;
  /**
   * #3568: join the turn a live claim holds `clientTurnId` for on
   * `sessionId` (bounded), as a same-key send meeting that claim does.
   */
  joinConversationTurnKey?: (
    access: EnvironmentAccess,
    sessionId: string,
    clientTurnId: string,
    signal?: AbortSignal,
    inputDigest?: string,
  ) => Promise<
    | { outcome: 'started'; turnId: string }
    | { outcome: 'indeterminate' | 'in-flight' }
  >;
  /**
   * #4162: the metadata the latest start of `sessionId` recorded, read under
   * the caller's authority; undefined when unknown or unreadable.
   */
  readSessionStartMetadata?: (
    access: EnvironmentAccess,
    sessionId: string,
  ) => Record<string, unknown> | undefined;
  /**
   * Server-owned durable conversation/session resolution. It is optional for
   * remote compatibility until every Station speaks lineage, but the current
   * runtime composes it for all local foreground entries.
   */
  resolveConversationSession?: (
    access: EnvironmentAccess,
    conversationId: string,
    requested: {
      provider: EngineId;
      connectionId?: string;
      modelOverride?: string;
      expectedInboxSessionId?: string;
      sameSessionOnly?: true;
    },
  ) => Promise<{
    sessionId: string;
    startRequired: boolean;
    /** Server-owned cursor copied only from the predecessor Session. */
    resumeCursor?: unknown;
    nativeResumeBindingKey?: string;
    nativeSourceSessionId?: string;
    /** Concrete model observed on the same-engine predecessor. */
    resumeModel?: string;
    /** Bounded provider-neutral transcript fallback when no cursor exists. */
    transcriptSeed?: string;
    contextSeed?: ConversationContextSeedPin;
    /** Explicit one-shot context policy, never inferred from a restart. */
    contextBoundary?: ConversationContextBoundaryProjection;
    /** A never-ran predecessor to stop once this start succeeds. */
    retirePredecessorSessionId?: string;
    coordinatorToolsRestart?: boolean;
  }>;
  /** Best-effort teardown of a retired predecessor's engine process. */
  retireSession?: (
    access: EnvironmentAccess,
    sessionId: string,
  ) => Promise<void>;
  /** Confirm source-engine retirement before another process resumes its identity. */
  retireNativeReturnSource?: (
    access: EnvironmentAccess,
    handoffSessionId: string,
  ) => Promise<void>;
  retireNativeContinuationSource?: (
    access: EnvironmentAccess,
    sourceSessionId: string,
    targetSessionId: string,
  ) => Promise<void>;
  retireHandoffPredecessor?: (
    access: EnvironmentAccess,
    handoffSessionId: string,
  ) => Promise<void>;
  claimConversationContextBoundaryColdStart?: (
    access: EnvironmentAccess,
    boundaryId: string,
    startCommandId: string,
  ) => void;
  consumeConversationContextBoundary?: (
    access: EnvironmentAccess,
    boundaryId: string,
    startCommandId: string,
  ) => void;
  releaseConversationContextBoundaryFailedClaim?: (
    access: EnvironmentAccess,
    boundaryId: string,
    indeterminate?: boolean,
  ) => void;
  /** Explicit handoff authority; ordinary continuation never calls this. */
  prepareConversationHandoff?: (
    access: EnvironmentAccess,
    input: {
      conversationId: string;
      agentId: AgentId;
      provider?: EngineId;
      executionAgentId?: AgentId;
      connectionId?: string;
      modelId?: string;
      idempotencyKey: string;
      messageDigest: string;
      stagedHandoff?: StagedConversationHandoff;
    },
  ) => Promise<{
    marker: {
      predecessorSessionId: string;
      sessionId: string;
      targetAgentId: string;
      targetEnvironmentId: string;
      targetConnectionId?: string;
      nativeReturnSourceSessionId?: string;
    };
    transcriptSeed?: string;
    resumeCursor?: unknown;
    nativeResumeBindingKey?: string;
    outcome: 'created' | 'existing';
    carried: readonly string[];
    reset: readonly string[];
    contextBoundary?: ConversationContextBoundaryProjection;
  }>;
  /** Exact provider effect truth for replaying an explicit handoff safely. */
  readConversationHandoffEffect?: (
    access: EnvironmentAccess,
    input: {
      conversationId: string;
      idempotencyKey: string;
      inputDigest?: string;
    },
  ) => Promise<{
    providerTurnId?: string;
    status?: ConversationHandoffEffectStatus;
    marker?: { sessionId: string };
  } | null>;
  registerWorktreeStartCancel?: (
    threadId: string,
    clientTurnId: string | undefined,
  ) => { signal: AbortSignal; release: () => void } | undefined;
  /** Private captured caller guard at the existing provisioning effect. */
  admitWorktreeProvisioning?: (
    threadId: string,
    effect: () => Promise<WorktreeSessionMetadata | null>,
  ) => Promise<WorktreeSessionMetadata | null>;
  /** Server-local provisioning seam. Remote execution reaches this seam on the target Station. */
  provisionWorktree?: (
    request: WorktreeProvisionRequest,
  ) => ReturnType<WorktreeProvisioningService['provision']>;
  finalizeWorktree?: (
    request: Parameters<WorktreeProvisioningService['finalize']>[0],
  ) => ReturnType<WorktreeProvisioningService['finalize']>;
  /** Loud operational seam for a provisioned worktree whose compensation failed. */
  warn?: (message: string, fields: Record<string, unknown>) => void;
  createConversationId?: () => string;
}

/**
 * #2377 slice C1: a carried pick that would run the engine at full access
 * needs the request's grant, as a literal `never` does at the route
 * (`refuseUngrantedFullAccess`). A Default is decided only here, where its
 * thread and Agent are known.
 */
async function refuseUngrantedCarriedPick(
  input: ForegroundMessageInput,
  deps: ExecutionTargetExecutionDependencies,
  resolved: { access: EnvironmentAccess; agentId: string },
  threadId: string,
): Promise<void> {
  const pick = input.setApprovalMode;
  if (
    !pick ||
    !deps.recordApprovalMode ||
    isFullAccessGrant(input.fullAccessGrant)
  )
    return;
  const fullAccess = deps.approvalPickReachesFullAccess
    ? await deps.approvalPickReachesFullAccess(resolved.access, {
        threadId,
        pick,
        agentSlug: resolved.agentId,
      })
    : pick === 'never' || pick === 'connection-default';
  if (fullAccess) throw new FullAccessNotGrantedError();
}

const AGENTS_LOOK_MS = 200;

/**
 * Resolves the target, and again while Station reads its Agents anew: after a
 * sign-in or a changed setting that takes a moment, and is no reason to refuse
 * a message. Nothing is reserved or sent yet, so whoever goes away meanwhile
 * has sent nothing.
 */
async function resolveOnceAgentsAreRead<T>(
  resolve: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  const giveUpAt = startDeadline();
  for (;;) {
    signal?.throwIfAborted();
    try {
      // The very first read can itself be waiting on shared discovery.
      // Abandon this start without cancelling discovery for other callers.
      const resolved = await raceWithSignal(resolve(), signal);
      signal?.throwIfAborted();
      return resolved;
    } catch (error) {
      if (!(error instanceof AgentCatalogRefreshingError)) throw error;
      const left = remainingStartMs(giveUpAt);
      if (!left) throw error;
      await sleep(Math.min(AGENTS_LOOK_MS, left), undefined, { signal });
      if (!remainingStartMs(giveUpAt)) throw error;
    }
  }
}

/**
 * Shared foreground execution seam for API, SDK, CLI, MCP, and UI.
 *
 * It deliberately returns a dispatch handle rather than transport state or a
 * provider-specific response. Streaming/history continue through the normal
 * orchestration session APIs using `sessionId`.
 */
export const executeForegroundMessage = boundStart(startForegroundMessage);

async function startForegroundMessage(
  input: ForegroundMessageInput,
  deps: ExecutionTargetExecutionDependencies,
  context?: ForegroundMessageContext,
): Promise<ForegroundMessageHandle> {
  context = context ? { ...context } : undefined;
  if (input.clientTurnId || input.handoffIntent) {
    input = snapshotTurnSubmissionFields(input, [
      'target',
      'attachments',
      'stagedSubmission',
      'expectedInputRequest',
      'skillExperience',
      'mcpPromptOrigin',
      'clientObservation',
    ]);
  }
  const message = input.message.trim();
  // The route admits an attachment-only foreground turn. Keep the execution
  // seam aligned with that contract after staged references hydrate JIT; a
  // caption-less screenshot is still a meaningful user request.
  if (!message && !input.attachments?.length && !input.resolveAttachments) {
    throw new Error('Execution message must not be empty');
  }

  assertInheritedDelegationToolPolicy(input.delegation);
  input = {
    ...input,
    delegation: captureInheritedDelegationToolContext(input.delegation),
  };
  let resolved = await resolveOnceAgentsAreRead(
    () =>
      resolveExecutionTarget(
        input.target,
        deps,
        input.handoffIntent?.stagedHandoff
          ? { stagedAgentChange: true }
          : undefined,
      ),
    input.joinWaitSignal,
  );
  if (input.mcpPromptOrigin && resolved.access.kind !== 'current')
    throw new Error(
      'MCP prompt origin cannot be safely carried to another Station.',
    );
  // Target resolution makes both explicit saved and project-default saved
  // Environments concrete. Refuse process-local staged bytes before their
  // resolver can hydrate or send anything to a non-current Station.
  if (input.resolveAttachments && resolved.access.kind !== 'current') {
    throw new Error(
      'Current-host staged attachments cannot be sent to another Station.',
    );
  }
  const conversationId =
    input.conversationId ??
    deps.createConversationId?.() ??
    `conversation:${randomUUID()}`;
  // A binding belongs to the durable Conversation, not its replaceable
  // execution Session. Read it before selecting/reserving a child so a
  // crashed continuation cannot inherit current-route identity.
  const binding = await deps.readSessionBinding(
    resolved.access,
    conversationId,
  );
  if (
    context?.expectedInboxSessionId &&
    (!binding || !deps.resolveConversationSession)
  )
    throw new Error('The conversation changed while this message was waiting.');
  if (!input.handoffIntent?.stagedHandoff)
    resolved = keepConversationProvider(resolved, binding);
  // #5869: a turn bound to its own Session (`sameSessionOnly`, a stepped
  // automation's) runs on the engine that Session started on. The Agent
  // resolves to Station's own engine; its stepped runs start on the adapter
  // that answers from its saved model provider, and stay there. Only an
  // adapter that declares it serves such runs is kept, and only for an
  // Agent bound to no engine connection. Whether the engine still
  // qualifies is the run's own check, before this and at the handoff.
  if (
    context?.sameSessionOnly &&
    binding?.provider &&
    binding.provider !== resolved.provider &&
    resolved.engine.kind === 'station' &&
    !binding.connectionId &&
    deps.getProviderAdapter(binding.provider)?.metadata.steppedAutomation
      ?.modelProviderTypes
  )
    resolved = { ...resolved, provider: binding.provider };
  const initialContext = binding
    ? undefined
    : await deps.readInitialConversationContext(resolved.access, {
        conversationId,
        agentId: resolved.agentId,
        userId: input.userId,
        ...(resolved.workspace?.kind === 'project'
          ? { projectSlug: resolved.workspace.projectSlug }
          : {}),
      });
  const requestedHandoff =
    input.handoffIntent?.[conversationHandoffIntentBrand] === true;
  const handoffPayloadDigest = requestedHandoff
    ? canonicalHandoffEffectDigest({
        message,
        ...(input.handoffIntent!.stagedHandoff
          ? { stagedHandoff: input.handoffIntent!.stagedHandoff }
          : {}),
        attachments: input.attachments ?? [],
        ambientContext: input.ambientContext ?? '',
        provider: resolved.provider,
        executionAgentId: resolved.executionAgentId,
        expectedDefinitionFingerprint: resolved.expectedDefinitionFingerprint,
        engine: resolved.engine,
        modelId: resolved.modelId ?? null,
        modelLaunchPlan: resolved.modelLaunchPlan,
        modelOptions: resolved.modelOptions ?? {},
      })
    : undefined;
  if (requestedHandoff && !binding) {
    throw new Error(
      'An Agent/engine handoff requires an existing conversation binding.',
    );
  }
  // Ownership, Environment and workspace are immutable conversation facts.
  // Check them before any handoff reservation so an unauthorized request is
  // strictly read-only.
  if (
    binding &&
    input.userId !== undefined &&
    deps.ownerWritesInSomebodyElses?.(
      resolved.access,
      conversationId,
      input.userId,
    )
  )
    throw new SomebodyElsesPartError();
  if (
    binding &&
    (binding.environmentId !== resolved.access.environmentId ||
      (binding.userId !== undefined &&
        binding.userId !== input.userId &&
        !(
          input.userId !== undefined &&
          deps.canContinueConversation?.(
            resolved.access,
            conversationId,
            input.userId,
          )
        )))
  ) {
    throw new Error(
      'The requested conversation belongs to a different Environment, Agent, or Station user',
    );
  }
  if (binding) {
    const projectOnly =
      input.target.workspace?.kind === 'project' &&
      input.target.workspace.cwd === undefined &&
      input.target.workspace.workspaceIsolation === undefined;
    // A Project-only reply omits the first send's worktree choice. Keep
    // validating today's repository root, but report and use the owned mode.
    if (
      projectOnly &&
      binding.worktree &&
      resolved.workspace?.kind === 'project'
    ) {
      const workspace = {
        ...resolved.workspace,
        workspaceIsolation: binding.workspaceIsolation ?? {
          mode: 'worktree' as const,
        },
      };
      resolved = {
        ...resolved,
        workspace,
        receipt: { ...resolved.receipt, workspace },
      };
    }
    validateContinuationWorkspace(binding, resolved.workspace, projectOnly);
  }
  // Resolution checks today's target; a validated continuation still executes
  // in its server-read binding. Keep worktree receipts' repository-root form.
  const resolution: ExecutionResolutionReceipt =
    binding?.cwd !== undefined && !binding.worktree
      ? {
          ...resolved.receipt,
          workspace:
            binding.projectSlug && binding.workspaceIsolation
              ? {
                  kind: 'project',
                  projectSlug: binding.projectSlug,
                  cwd: binding.cwd,
                  workspaceIsolation: binding.workspaceIsolation,
                }
              : { kind: 'directory', cwd: binding.cwd },
        }
      : resolved.receipt;
  const effectiveClientTurnId = requestedHandoff
    ? `handoff:${createHash('sha256')
        .update(`${conversationId}\0${input.handoffIntent!.idempotencyKey}`)
        .digest('hex')}`
    : input.clientTurnId;
  let attachments: ChatAttachmentInput[] | undefined;
  let submissionDigest: string | undefined;
  let inspectedAttachments = false;
  const captureSubmission = (sessionId: string, inspectOnly = false) => {
    inspectedAttachments = inspectOnly;
    const binding = {
      threadId: sessionId,
      clientTurnId: effectiveClientTurnId ?? '',
    };
    attachments =
      inspectOnly && input.stagedSubmission
        ? undefined
        : input.resolveAttachments
          ? inspectOnly
            ? input.resolveAttachments(binding, { inspectOnly: true })
            : input.resolveAttachments(binding)
          : input.attachments;
    if (effectiveClientTurnId && attachments)
      attachments = snapshotTurnSubmissionValue(attachments);
    submissionDigest =
      effectiveClientTurnId &&
      !(context?.inboxPlacement && context.submissionDigest === undefined)
        ? (context?.submissionDigest ??
          foregroundTurnSubmissionDigest({ ...input, attachments }))
        : undefined;
  };
  // Compare original proof before the legacy handoff effect check or accepted replay.
  const priorHandoff = requestedHandoff
    ? await deps.readConversationHandoffEffect?.(resolved.access, {
        conversationId,
        idempotencyKey: input.handoffIntent!.idempotencyKey,
      })
    : undefined;
  if (priorHandoff?.marker) {
    captureSubmission(priorHandoff.marker.sessionId);
    await deps.readConversationHandoffEffect?.(resolved.access, {
      conversationId,
      idempotencyKey: input.handoffIntent!.idempotencyKey,
      inputDigest: submissionDigest,
    });
  }
  if (input.handoffIntent?.stagedHandoff && !priorHandoff?.marker) {
    const adapter = deps.getProviderAdapter(resolved.provider);
    if (!adapter) throw new Error('The selected engine is unavailable.');
    assertProviderChatAttachments(adapter.metadata, input.attachments ?? []);
  }
  const preparedHandoff = requestedHandoff
    ? await deps.prepareConversationHandoff?.(resolved.access, {
        conversationId,
        agentId: resolved.agentId,
        provider: resolved.provider,
        ...(resolved.executionAgentId
          ? { executionAgentId: resolved.executionAgentId }
          : {}),
        ...(resolved.engine.kind === 'connection'
          ? { connectionId: resolved.engine.connectionId }
          : {}),
        ...(resolved.modelId ? { modelId: resolved.modelId } : {}),
        idempotencyKey: input.handoffIntent!.idempotencyKey,
        messageDigest: handoffPayloadDigest!,
        ...(input.handoffIntent!.stagedHandoff
          ? { stagedHandoff: input.handoffIntent!.stagedHandoff }
          : {}),
      })
    : undefined;
  if (requestedHandoff && !preparedHandoff) {
    throw new Error('Agent/engine handoff is unavailable on this Station.');
  }
  const handoff = preparedHandoff
    ? createConversationHandoffLaunchCapability({
        conversationId,
        predecessorSessionId: preparedHandoff.marker.predecessorSessionId,
        sessionId: preparedHandoff.marker.sessionId,
        targetAgentId: preparedHandoff.marker.targetAgentId,
        targetEnvironmentId: preparedHandoff.marker.targetEnvironmentId,
        ...(preparedHandoff.marker.targetConnectionId
          ? { targetConnectionId: preparedHandoff.marker.targetConnectionId }
          : {}),
        transcriptSeed: preparedHandoff.transcriptSeed ?? '',
        ...(preparedHandoff.resumeCursor !== undefined
          ? { resumeCursor: preparedHandoff.resumeCursor }
          : {}),
        ...(preparedHandoff.nativeResumeBindingKey
          ? { nativeResumeBindingKey: preparedHandoff.nativeResumeBindingKey }
          : {}),
        ...(preparedHandoff.marker.nativeReturnSourceSessionId
          ? {
              nativeReturnSourceSessionId:
                preparedHandoff.marker.nativeReturnSourceSessionId,
            }
          : {}),
      })
    : input.handoffCapability;
  const validHandoff =
    handoff?.[conversationHandoffLaunchCapabilityBrand] === true &&
    handoff.conversationId === conversationId &&
    handoff.targetAgentId === resolved.agentId &&
    handoff.targetEnvironmentId === resolved.access.environmentId &&
    (handoff.targetConnectionId === undefined ||
      (resolved.engine.kind === 'connection' &&
        handoff.targetConnectionId === resolved.engine.connectionId));
  const changedOverride =
    binding &&
    (binding.executionAgentId !== undefined ||
      resolved.executionAgentId !== undefined) &&
    (binding.executionAgentId !== resolved.executionAgentId ||
      binding.connectionId !==
        (resolved.engine.kind === 'connection'
          ? resolved.engine.connectionId
          : undefined));
  if (
    binding &&
    (binding.agentId !== resolved.agentId || changedOverride) &&
    !validHandoff
  ) {
    throw new Error(
      'The requested conversation belongs to a different Environment, Agent, or Station user',
    );
  }
  // The durable handoff marker is reserved before its provider turn. Once
  // that turn has an exact identity, a same-key retry observes and returns
  // the existing effect. Re-starting the marker's Session would either send
  // twice or, after settlement, fail only because that Session is terminal.
  if (preparedHandoff?.outcome === 'existing') {
    if (submissionDigest === undefined)
      captureSubmission(preparedHandoff.marker.sessionId);
    const existingEffect = await deps.readConversationHandoffEffect?.(
      resolved.access,
      {
        conversationId,
        idempotencyKey: input.handoffIntent!.idempotencyKey,
        inputDigest: submissionDigest,
      },
    );
    if (
      input.handoffIntent?.stagedHandoff &&
      existingEffect?.status === 'indeterminate'
    ) {
      throw new ForegroundMessageTurnIdentityUnavailableError(
        'The earlier Agent change may have started. Check its status before sending again.',
      );
    }
    if (existingEffect?.providerTurnId) {
      return {
        conversationId,
        sessionId: preparedHandoff.marker.sessionId,
        providerTurnId: existingEffect.providerTurnId,
        target: { kind: 'agent', id: resolved.agentId },
        resolution,
        // A handoff starts its target Session, so the earlier attempt this
        // replays started it. `prepareConversationHandoff` answers `existing`
        // only for a marker whose target (Agent, connection, model) is the
        // one `resolution` names, so that is the engine it runs on.
        sessionStarted: true,
        handoff: {
          predecessorSessionId: preparedHandoff.marker.predecessorSessionId,
          sessionId: preparedHandoff.marker.sessionId,
          currentSessionId: preparedHandoff.marker.sessionId,
          outcome: 'existing',
          target: {
            agentId: resolved.agentId,
            provider: resolved.provider,
            ...(resolved.executionAgentId
              ? { executionAgentId: resolved.executionAgentId }
              : {}),
            ...(resolved.expectedDefinitionFingerprint
              ? {
                  expectedDefinitionFingerprint:
                    resolved.expectedDefinitionFingerprint,
                }
              : {}),
            engine: resolved.engine,
            ...(resolved.modelId ? { modelId: resolved.modelId } : {}),
          },
          carried: preparedHandoff.carried,
          reset: preparedHandoff.reset,
        },
      };
    }
  }
  // #3568: a key some Session of the conversation already holds is answered
  // from there, before the continuation can reserve a successor: that
  // successor's own per-Session claim would take it again (a same-key retry
  // with a model change, or after its Session ended). A handoff turn carries
  // a key of its own, derived from its intent, and is not checked here.
  if (binding && !validHandoff && !requestedHandoff && input.clientTurnId) {
    const clientTurnId = input.clientTurnId;
    const queued = context?.inboxPlacement
      ? undefined
      : deps.readPendingConversationSubmission?.(
          resolved.access,
          conversationId,
          clientTurnId,
          input.userId,
        );
    if (queued) {
      captureSubmission(
        queued.entry.sessionId ?? conversationId,
        Boolean(input.stagedSubmission),
      );
      if (
        (input.stagedSubmission || queued.inputDigest !== undefined) &&
        queued.inputDigest !== submissionDigest
      )
        throw new ClientTurnInputConflictError();
      throw new ConversationTurnQueuedError(queued.entry);
    }
    if (!input.resolveAttachments) captureSubmission(conversationId);
    const inspection = deps.inspectConversationTurnKey?.(
      resolved.access,
      conversationId,
      clientTurnId,
      submissionDigest,
    );
    let decision = conversationKeyDecision(inspection);
    if (
      input.resolveAttachments &&
      inspection &&
      'sessionId' in inspection &&
      typeof inspection.sessionId === 'string'
    ) {
      if (input.stagedSubmission && inspection.outcome !== 'started')
        input.resolveAttachments(
          { threadId: inspection.sessionId, clientTurnId },
          { inspectOnly: true },
        );
      captureSubmission(inspection.sessionId, true);
      decision = conversationKeyDecision(
        deps.inspectConversationTurnKey?.(
          resolved.access,
          conversationId,
          clientTurnId,
          submissionDigest,
        ),
      );
    }
    // A live claim on a known Session: join its turn (bounded), as a
    // same-key send meeting that claim in its own Session does.
    if (
      decision.kind === 'in-flight' &&
      decision.sessionId &&
      deps.joinConversationTurnKey
    ) {
      const holder = decision.sessionId;
      const joined = await deps.joinConversationTurnKey(
        resolved.access,
        holder,
        clientTurnId,
        input.joinWaitSignal,
        submissionDigest,
      );
      decision =
        joined.outcome === 'started'
          ? { kind: 'started', sessionId: holder, turnId: joined.turnId }
          : joined.outcome === 'indeterminate'
            ? { kind: 'may-have-been-sent' }
            : decision;
    }
    if (decision.kind === 'started') {
      // A witnessed replay compares the original ordered references in the
      // durable claim. The route must not hydrate or accept files again.
      if (submissionDigest === undefined)
        captureSubmission(decision.sessionId, Boolean(input.stagedSubmission));
      else if (inspectedAttachments && !input.stagedSubmission)
        input.resolveAttachments?.({
          threadId: decision.sessionId,
          clientTurnId,
        });
      // The earlier attempt's reply said whether it started its Session; a
      // replay says so when that Session's start was recorded for this very
      // key, on the engine `resolution` names (the Agent may have been
      // repointed since).
      const start = deps.readSessionStartMetadata?.(
        resolved.access,
        decision.sessionId,
      );
      const startedHere =
        start?.[START_CLIENT_TURN_METADATA_KEY] === clientTurnId &&
        (typeof start.connectionId === 'string'
          ? start.connectionId
          : undefined) === engineConnectionOf(resolved.engine);
      return {
        conversationId,
        sessionId: decision.sessionId,
        providerTurnId: decision.turnId,
        target: { kind: 'agent', id: resolved.agentId },
        resolution,
        ...(startedHere ? { sessionStarted: true as const } : {}),
      };
    }
    if (decision.kind === 'may-have-been-sent')
      throw Object.assign(
        new Error(
          'An earlier attempt of this message may have reached the agent.',
        ),
        {
          code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
          outcome: 'indeterminate',
        },
      );
    if (decision.kind === 'in-flight') throw keyInFlightError();
  }
  // Validate every durable binding before a continuation can reserve its next
  // child. A rejected Agent/Environment/user/workspace request is read-only.
  const continuation:
    | Awaited<
        ReturnType<
          NonNullable<
            ExecutionTargetExecutionDependencies['resolveConversationSession']
          >
        >
      >
    | undefined = validHandoff
    ? {
        sessionId: handoff.sessionId,
        // A retry after an accepted cold start must send the one durable
        // handoff turn, not start a second successor.  Its idempotency key
        // still deduplicates a crash after send acceptance.
        startRequired: !(
          preparedHandoff?.outcome === 'existing' &&
          preparedHandoff.contextBoundary?.status === 'consumed'
        ),
        transcriptSeed: handoff.transcriptSeed,
        ...(handoff.resumeCursor !== undefined
          ? { resumeCursor: handoff.resumeCursor }
          : {}),
        ...(handoff.nativeResumeBindingKey
          ? { nativeResumeBindingKey: handoff.nativeResumeBindingKey }
          : {}),
        ...(preparedHandoff?.contextBoundary
          ? { contextBoundary: preparedHandoff.contextBoundary }
          : {}),
      }
    : binding
      ? await deps.resolveConversationSession?.(
          resolved.access,
          conversationId,
          {
            provider: resolved.provider,
            expectedInboxSessionId: context?.expectedInboxSessionId,
            ...(context?.sameSessionOnly ? { sameSessionOnly: true } : {}),
            ...(resolved.engine.kind === 'connection'
              ? { connectionId: resolved.engine.connectionId }
              : {}),
            ...(input.target.model?.override
              ? { modelOverride: input.target.model.override }
              : {}),
          },
        )
      : initialContext
        ? {
            sessionId: conversationId,
            startRequired: true,
            transcriptSeed: initialContext.seed.text,
          }
        : undefined;
  // #5869: whatever chose it (the resolver refuses before reserving; a
  // staged handoff or a first-context start is caught here), a turn bound
  // to its own Session never starts one. Nothing has been launched yet.
  if (context?.sameSessionOnly && continuation?.startRequired)
    throw new ConversationSameSessionRequiredError();
  const sessionId = continuation?.sessionId ?? conversationId;
  if (binding && !continuation?.startRequired) {
    const retained = deps.readSessionStartMetadata?.(
      resolved.access,
      sessionId,
    )?.delegation;
    assertInheritedDelegationToolPolicy(retained);
    assertInheritedDelegationToolBinding(input.delegation, retained);
  }
  const transcriptSeed =
    readProviderDurabilityProfile(
      deps.getProviderAdapter(resolved.provider)?.metadata,
    )?.contextCarriage.history === 'station-memory' &&
    deps.nativeMemoryOwnsTranscript
      ? initialContext?.checkpointContext
      : continuation?.transcriptSeed;
  const sendClientTurnId =
    effectiveClientTurnId ??
    (initialContext && transcriptSeed
      ? initialContext.fallbackClientTurnId
      : continuation?.contextSeed && transcriptSeed
        ? `context:${createHash('sha256').update(sessionId).digest('hex')}`
        : undefined);
  // A fresh or successor session records `userId` as its owner, and a
  // session with no recorded owner is readable by no caller. Refuse the start
  // here, before its approval-mode receipt, a boundary claim, a worktree or
  // an engine start. Two effects can already have happened above, both only
  // for a conversation that already has a binding (the binding check above
  // refuses a caller naming no user when that binding records an owner):
  // `prepareConversationHandoff` may have written a handoff marker, and
  // `resolveConversationSession` may have reserved the successor child.
  // A fresh conversation reaches this point with neither.
  if ((!binding || continuation?.startRequired) && !input.userId?.trim()) {
    throw new Error(
      'A session start requires the principal it belongs to (userId).',
    );
  }
  // An engine whose work leaves this computer takes only a person's own chat
  // (`turnAuthorship: 'person-only'`). A delegation, a Task dispatch or any
  // other start that is not the person's, or a message they did not type, is
  // refused here: before an approval receipt, a worktree or an engine effect.
  // Orchestration refuses the same at the engine start and send.
  if (
    deps.getProviderAdapter(resolved.provider)?.metadata.turnAuthorship ===
      'person-only' &&
    (input.personAuthored !== true ||
      ((!binding || continuation?.startRequired) &&
        input.personChatStart !== true))
  )
    throw new PersonAuthoredTurnRequiredError();
  if (input.initialChatMemoryMode) {
    if (
      binding ||
      resolved.access.kind !== 'current' ||
      !input.personAuthored ||
      !input.initializeChatMemory ||
      input.delegation ||
      input.automaticBackground
    )
      throw new Error(
        'Private memory choices on send require a new personal chat on this Station.',
      );
    input.initializeChatMemory(conversationId);
  }
  // #2436 MEDIUM-1: a carried pick is recorded before anything starts, so the
  // session this send starts (or continues) is already in it, and it is
  // ordered by this receipt against every other decision (compare-and-set).
  if (input.setApprovalMode && input.setApprovalModeBasedOn === undefined) {
    // The routes refuse this shape; an in-process caller that forgets the
    // basis must fail loudly rather than skip compare-and-set.
    throw new Error(
      'A carried approval pick needs setApprovalModeBasedOn (null when no decision had been seen).',
    );
  }
  await refuseUngrantedCarriedPick(input, deps, resolved, sessionId);
  let approvalMode = input.setApprovalMode
    ? deps.recordApprovalMode?.(resolved.access, {
        threadId: sessionId,
        provider: resolved.provider,
        ...(resolved.engine.kind === 'connection'
          ? { connectionId: resolved.engine.connectionId }
          : {}),
        approvalMode: input.setApprovalMode,
        basedOnSequence: input.setApprovalModeBasedOn ?? null,
        ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
        ...(input.principal ? { principal: input.principal } : {}),
      })
    : undefined;
  const resumeModel =
    continuation && 'resumeModel' in continuation
      ? continuation.resumeModel
      : undefined;
  // Continuing through a native cursor or a transcript-seeded fresh process
  // must retain the model. Check the capability for the actual launch path;
  // cursorless engines such as Muse support start overrides, not resume.
  const modelLaunch = deps.getProviderAdapter(resolved.provider)?.metadata
    .modelLaunch;
  const inheritResumeModel =
    resumeModel &&
    !input.target.model?.override?.trim() &&
    resolved.modelLaunchPlan.kind === 'engine-selected' &&
    (continuation?.resumeCursor !== undefined
      ? modelLaunch?.overrideAtResume
      : modelLaunch?.overrideAtStart) === true;
  const startModelId = inheritResumeModel ? resumeModel : resolved.modelId;
  const conversationProjectSlug =
    binding?.projectSlug ??
    (resolved.workspace?.kind === 'project'
      ? resolved.workspace.projectSlug
      : undefined);
  // The person's personal default, below the Agent's and the Project's: a
  // new conversation of their own chat, with no pick carried.
  if (
    !binding &&
    !input.setApprovalMode &&
    input.personalApprovalDefault &&
    input.personChatStart &&
    deps.recordPersonalApprovalDefault
  ) {
    const personal = await deps.recordPersonalApprovalDefault(resolved.access, {
      threadId: sessionId,
      provider: resolved.provider,
      ...(resolved.engine.kind === 'connection'
        ? { connectionId: resolved.engine.connectionId }
        : {}),
      approvalMode: input.personalApprovalDefault,
      agentSlug: resolved.agentId,
      ...(conversationProjectSlug
        ? { projectSlug: conversationProjectSlug }
        : {}),
      ...(input.userId ? { userId: input.userId } : {}),
      personChat: true,
      mayGrantFullAccess: isFullAccessGrant(input.fullAccessGrant),
      ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
      ...(input.principal ? { principal: input.principal } : {}),
    });
    if (personal.outcome === 'refused-full-access')
      throw new FullAccessNotGrantedError();
    if (personal.outcome === 'recorded') approvalMode = personal.result;
  }
  let parallelWriterDecision: ParallelWriterDecision | undefined;
  if (
    !binding &&
    deps.placeNewWriter &&
    resolved.workspace?.kind === 'project' &&
    resolved.workspace.workspaceIsolation.mode === 'shared'
  ) {
    const placed = await deps.placeNewWriter(resolved.workspace, sessionId, {
      provider: resolved.provider,
      modelOptions: resolved.modelOptions,
    });
    resolved = { ...resolved, workspace: placed.workspace };
    parallelWriterDecision = placed.decision;
  }
  const conversationWorkspaceIsolation =
    binding?.workspaceIsolation ??
    (resolved.workspace?.kind === 'project'
      ? resolved.workspace.workspaceIsolation
      : undefined);
  if (!binding || continuation?.startRequired) {
    if (validHandoff && deps.retireHandoffPredecessor)
      await deps.retireHandoffPredecessor(resolved.access, sessionId);
    if (handoff?.nativeReturnSourceSessionId) {
      if (!deps.retireNativeReturnSource)
        throw new Error(
          'Native return requires confirmed source-engine retirement.',
        );
      await deps.retireNativeReturnSource(resolved.access, sessionId);
    } else if (
      continuation &&
      'nativeSourceSessionId' in continuation &&
      continuation.nativeSourceSessionId &&
      deps.getProviderAdapter(resolved.provider)?.metadata.continuity
        ?.nativeReturn === 'same-binding'
    ) {
      if (!deps.retireNativeContinuationSource)
        throw new Error(
          'Native continuation requires confirmed source-engine retirement.',
        );
      await deps.retireNativeContinuationSource(
        resolved.access,
        continuation.nativeSourceSessionId,
        sessionId,
      );
    }
    // A boundary is claimed at the real cold-start seam, never by a warm turn
    // or ordinary recovery.  Empty policy intentionally has no transcript seed.
    const contextBoundaryStartCommandId = continuation?.contextBoundary
      ? randomUUID()
      : undefined;
    if (continuation?.contextBoundary) {
      if (
        continuation.contextBoundary.status !== 'reserved' &&
        continuation.contextBoundary.status !== 'failed'
      )
        throw new Error('Conversation context boundary requires a cold start.');
      deps.claimConversationContextBoundaryColdStart?.(
        resolved.access,
        continuation.contextBoundary.boundaryId,
        contextBoundaryStartCommandId!,
      );
    }
    // A child Session inherits the already-owned worktree. Provisioning a
    // second worktree for the same Conversation would both change its
    // workspace identity and create competing cleanup owners.
    const workspace = resolved.workspace;
    const needsWorktree =
      !binding &&
      workspace?.kind === 'project' &&
      workspace.workspaceIsolation.mode === 'worktree';
    const cancel = needsWorktree
      ? deps.registerWorktreeStartCancel?.(sessionId, effectiveClientTurnId)
      : undefined;
    let worktree: WorktreeSessionMetadata | null = null;
    try {
      if (needsWorktree) {
        try {
          worktree = await provisionProjectWorktree(
            input.ephemeral ? workspace : keptAtSessionExit(workspace),
            sessionId,
            resolved.provider,
            deps,
            cancel?.signal,
            // #5960: isolated from another writer, as a delegated writer is.
            parallelWriterDecision?.policy === 'isolate'
              ? { excludeUncommittedSource: true }
              : undefined,
          );
        } catch (cause) {
          if (cancel?.signal.aborted && cause === cancel.signal.reason)
            throw cause;
          throw new WorktreeUnavailableError(cause);
        }
        cancel?.signal.throwIfAborted();
        if (!worktree?.path || sameRealPath(worktree.path, workspace.cwd))
          throw new WorktreeUnavailableError();
      }
      const sessionStartInput: ProviderSessionStartInput = {
        threadId: sessionId,
        provider: resolved.provider,
        ...(cancel ? { signal: cancel.signal } : {}),
        ...(worktree
          ? { cwd: worktree.path }
          : binding?.worktree?.path
            ? { cwd: binding.worktree.path }
            : binding?.cwd
              ? { cwd: binding.cwd }
              : resolved.workspace?.cwd
                ? { cwd: resolved.workspace.cwd }
                : {}),
        ...(conversationWorkspaceIsolation
          ? { workspaceIsolation: conversationWorkspaceIsolation }
          : {}),
        ...(startModelId ? { modelId: startModelId } : {}),
        // Judged again where the adapter selects its credential: the resolver's
        // own check and that read are two reads.
        ...(resolved.expectedCredential
          ? { expectedCredential: resolved.expectedCredential }
          : {}),
        ...(continuation?.resumeCursor !== undefined
          ? {
              resumeCursor: continuation.resumeCursor,
              ...('nativeResumeBindingKey' in continuation &&
              continuation.nativeResumeBindingKey
                ? {
                    nativeResumeBindingKey: continuation.nativeResumeBindingKey,
                  }
                : {}),
              ...(deps.getProviderAdapter(resolved.provider)?.metadata
                .continuity?.resumeIdentity === 'require-match'
                ? { requireNativeResumeIdentity: true as const }
                : {}),
            }
          : {}),
        // #765 A1: a durable conversation's Sessions must keep their native
        // engine transcript. `resolveConversationContinuation` reserves a
        // child Session per stopped predecessor and resumes it via the
        // predecessor's `resumeCursor` — but the Claude adapter maps an
        // unset `persistSession` to an explicit `--no-session-persistence`
        // spawn (`input.persistSession === true`, claude-adapter.ts), so the
        // engine never wrote the transcript that cursor names and every
        // second turn died with the CLI's raw "No conversation found with
        // session ID" error. Ephemeral (machine-triggered) turns keep their
        // deliberate no-transcript posture.
        persistSession: !input.ephemeral,
        ...(resolved.modelOptions
          ? { modelOptions: { ...resolved.modelOptions } }
          : {}),
        metadata: {
          // Continuations validate this canonical Environment + Agent binding
          // before they can reuse a persisted conversation. Keep it alongside
          // the legacy agent fields so a foreground-created session is as
          // resumable as every delegated session.
          ...agentExecutionBindingMetadata(resolved),
          conversationId,
          ...(input.stationTools === 'none'
            ? { [STATION_TOOLS_START_PARAMETER_METADATA_KEY]: 'none' }
            : {}),
          ...(continuation?.coordinatorToolsRestart
            ? { coordinatorToolsRestart: true }
            : {}),
          // #4162: the key of the send this start is for, so a same-key
          // retry answered from that send's turn can say it started here.
          ...(effectiveClientTurnId
            ? { [START_CLIENT_TURN_METADATA_KEY]: effectiveClientTurnId }
            : {}),
          ...(continuation?.contextSeed && transcriptSeed
            ? {
                conversationStartSeedCarrier: {
                  pinDigest: continuation.contextSeed.pinDigest,
                  seedDigest: continuation.contextSeed.seedDigest,
                  clientTurnId: sendClientTurnId,
                },
              }
            : {}),
          ...(initialContext
            ? {
                forkContextOrigin: {
                  contextId: initialContext.contextId,
                  contextDigest: initialContext.contextDigest,
                },
                ...(transcriptSeed
                  ? {
                      forkSeedCarrier: {
                        contextId: initialContext.contextId,
                        contextDigest: initialContext.contextDigest,
                        seedDigest: initialContext.seed.seedDigest,
                        clientTurnId: sendClientTurnId,
                      },
                    }
                  : {}),
              }
            : {}),
          ...(continuation?.contextBoundary
            ? {
                contextBoundary: {
                  boundaryId: continuation.contextBoundary.boundaryId,
                  startCommandId: contextBoundaryStartCommandId,
                  policy: continuation.contextBoundary.policy,
                  priorTranscriptInjected:
                    continuation.contextBoundary.priorTranscriptInjected,
                },
              }
            : {}),
          ...(conversationProjectSlug
            ? {
                projectSlug: conversationProjectSlug,
                ...(conversationWorkspaceIsolation
                  ? { workspaceIsolation: conversationWorkspaceIsolation }
                  : {}),
              }
            : {}),
          ...(worktree
            ? { worktree }
            : binding?.worktree
              ? { worktree: binding.worktree }
              : {}),
          userId: input.userId,
          ...(input.delegation ? { delegation: input.delegation } : {}),
          ...(input.ephemeral
            ? { [SESSION_VISIBILITY_METADATA_KEY]: 'ephemeral' }
            : {}),
          ...(input.webhookTokenId
            ? { webhookTokenId: input.webhookTokenId }
            : {}),
          ...(input.startTitle ? { delegationTitle: input.startTitle } : {}),
        },
      };
      const startContext = {
        ...(effectiveClientTurnId
          ? { pendingStartClientTurnId: effectiveClientTurnId }
          : {}),
        ...(input.automaticBackground
          ? { resourceAdmissionIntent: 'queued_background' as const }
          : {}),
        ...(parallelWriterDecision ? { parallelWriterDecision } : {}),
      };
      await markCreateRequestStarting(sessionId);
      const startReceipt = await (Object.keys(startContext).length > 0
        ? deps.startSession(resolved.access, sessionStartInput, {
            ...startContext,
          })
        : deps.startSession(resolved.access, sessionStartInput));
      if (continuation?.contextBoundary) {
        // A cold context is spent by the exact accepted start command. The
        // first user turn is deliberately a separate provider effect and may
        // fail without reopening or consuming a different boundary.
        if (
          !startReceipt ||
          startReceipt.commandId !== contextBoundaryStartCommandId ||
          startReceipt.sessionId !== sessionId
        ) {
          throw new ForegroundMessageIndeterminateError(
            {
              code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
              outcome: 'indeterminate',
              receipt: {
                commandId: contextBoundaryStartCommandId!,
                threadId: sessionId,
                commandType: 'startSession',
                status: 'accepted',
                createdAt: new Date().toISOString(),
              },
              receiptStatus: 'unavailable',
              session: {
                threadId: sessionId,
                provider: resolved.provider,
                status: 'ready',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            },
            'Cold session start did not return its exact accepted receipt; do not retry automatically.',
          );
        }
        try {
          deps.consumeConversationContextBoundary?.(
            resolved.access,
            continuation.contextBoundary.boundaryId,
            contextBoundaryStartCommandId,
          );
        } catch (error) {
          // The provider start is already accepted. A failed local settlement
          // is not proof the transaction did not commit, so fence it rather
          // than releasing and allowing a second empty start.
          throw new ForegroundMessageIndeterminateError(
            {
              code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
              outcome: 'indeterminate',
              receipt: {
                commandId: contextBoundaryStartCommandId,
                threadId: sessionId,
                commandType: 'startSession',
                status: 'accepted',
                createdAt: new Date().toISOString(),
              },
              receiptStatus: 'unavailable',
              session: {
                threadId: sessionId,
                provider: resolved.provider,
                status: 'ready',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            },
            `Cold session start is accepted but boundary settlement is indeterminate: ${errorMessage(error)}`,
          );
        }
      }
    } catch (error) {
      if (continuation?.contextBoundary) {
        deps.releaseConversationContextBoundaryFailedClaim?.(
          resolved.access,
          continuation.contextBoundary.boundaryId,
          mayHaveStartedForegroundSession(error),
        );
      }
      // An indeterminate command may have created and attached the session.
      // Its worktree is now owned by that possible session, so compensation
      // must not erase it. The typed error remains unchanged for the route,
      // SDK, and caller to observe rather than retry.
      if (worktree && !mayHaveStartedForegroundSession(error)) {
        try {
          const settled = await (
            deps.finalizeWorktree ?? defaultWorktreeFinalizer
          )({
            // A start that never persisted cannot be preserved safely: no
            // session event will own or reconcile it. Override preservation
            // only for this compensating transaction.
            metadata: {
              ...worktree,
              cleanupPolicy: 'cleanup',
              preserveOnFailure: false,
            },
            terminalState: 'cancelled',
          });
          // No chat will ever name this copy, so its place is said here.
          if (settled === 'preserved')
            throw new Error(
              'it was kept because it may hold work that is not saved anywhere else',
            );
        } catch (cleanupError) {
          const cleanupMessage = errorMessage(cleanupError);
          const message = `LEAKED WORKTREE: session start failed and compensating cleanup failed; manual cleanup is required for path=${worktree.path} branch=${worktree.branch} repo=${worktree.repoPath}: ${cleanupMessage}`;
          const leakFields = {
            worktreePath: worktree.path,
            worktreeBranch: worktree.branch,
            worktreeRepoPath: worktree.repoPath,
            cleanupError: cleanupMessage,
          };
          logger.warn(message, leakFields);
          deps.warn?.(message, leakFields);
          if (error instanceof Error)
            error.message = `${error.message} (${message})`;
        }
      }
      throw error;
    } finally {
      cancel?.release();
    }
    if (continuation?.retirePredecessorSessionId) {
      // Detached: a stop waits on the predecessor's engine teardown (and any
      // in-flight start), and the user's send must not wait on that. The
      // successor is already running, so a predecessor that stays resident
      // until the idle park is a cost, not a reason to fail or delay the send.
      const predecessorId = continuation.retirePredecessorSessionId;
      void Promise.resolve()
        .then(() => deps.retireSession?.(resolved.access, predecessorId))
        .catch((error: unknown) => {
          const message = `Could not stop the never-used predecessor session: ${errorMessage(error)}`;
          logger.warn(message, { sessionId: predecessorId });
          deps.warn?.(message, { sessionId: predecessorId });
        });
    }
  }
  if (
    submissionDigest === undefined ||
    (inspectedAttachments && input.stagedSubmission)
  )
    captureSubmission(sessionId);
  else if (inspectedAttachments && effectiveClientTurnId)
    input.resolveAttachments?.({
      threadId: sessionId,
      clientTurnId: effectiveClientTurnId,
    });
  const turn = await deps.sendTurn(
    resolved.access,
    {
      threadId: sessionId,
      input: message,
      ...(input.expectedInputRequest
        ? { expectedInputRequest: input.expectedInputRequest }
        : {}),
      ...(attachments ? { attachments } : {}),
      ...(transcriptSeed || input.ambientContext
        ? {
            ambientContext: [transcriptSeed, input.ambientContext]
              .filter(
                (value): value is string =>
                  typeof value === 'string' && value.trim().length > 0,
              )
              .join('\n\n'),
          }
        : {}),
      ...(sendClientTurnId ? { clientTurnId: sendClientTurnId } : {}),
      // A handoff is deduplicated under a key derived from its conversation;
      // its turn.started carries the key the client actually sent with it.
      ...(requestedHandoff
        ? { clientKey: `handoff:${input.handoffIntent!.idempotencyKey}` }
        : {}),
      // Only an override the CALLER sent for this turn goes on a sendTurn. The
      // Agent's declared model is applied once, at session start, where the
      // adapter declares it can apply one; engines describe their per-turn
      // omission as engine-selected, meaning the model chosen at start still
      // governs. Re-sending it every turn would present the Agent's own model as
      // a per-turn override to adapters that declare they cannot take one.
      ...(input.target.model?.override
        ? { modelId: input.target.model.override }
        : {}),
      ...(resolved.modelOptions
        ? { modelOptions: { ...resolved.modelOptions } }
        : {}),
    },
    input.clientOrigin ||
      input.principal ||
      input.mcpPromptOrigin ||
      input.personAuthored ||
      input.clientObservation ||
      submissionDigest ||
      context?.inboxPlacement ||
      context?.dispatchOrigin ||
      input.automaticBackground
      ? {
          ...(context?.dispatchOrigin
            ? { dispatchOrigin: context.dispatchOrigin }
            : {}),
          ...(input.automaticBackground
            ? { resourceAdmissionIntent: 'queued_background' as const }
            : {}),
          ...(context?.inboxPlacement && submissionDigest === undefined
            ? { submissionDigest: null }
            : submissionDigest
              ? { submissionDigest }
              : {}),
          ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
          ...(input.principal ? { principal: input.principal } : {}),
          ...(input.mcpPromptOrigin
            ? { mcpPromptOrigin: input.mcpPromptOrigin }
            : {}),
          ...(input.personAuthored ? { personAuthored: true as const } : {}),
          ...(input.clientObservation
            ? { clientObservation: input.clientObservation }
            : {}),
        }
      : undefined,
  );
  if (!turn.turnId) {
    throw new ForegroundMessageTurnIdentityUnavailableError(
      'Foreground turn acceptance did not include a provider turn id',
    );
  }
  return {
    conversationId,
    sessionId,
    providerTurnId: turn.turnId,
    target: { kind: 'agent', id: resolved.agentId },
    resolution,
    ...(!binding || continuation?.startRequired
      ? { sessionStarted: true as const }
      : {}),
    ...(approvalMode ? { approvalMode } : {}),
    ...(preparedHandoff
      ? {
          handoff: {
            predecessorSessionId: preparedHandoff.marker.predecessorSessionId,
            sessionId,
            currentSessionId: sessionId,
            outcome: preparedHandoff.outcome,
            target: {
              agentId: resolved.agentId,
              provider: resolved.provider,
              ...(resolved.executionAgentId
                ? { executionAgentId: resolved.executionAgentId }
                : {}),
              ...(resolved.expectedDefinitionFingerprint
                ? {
                    expectedDefinitionFingerprint:
                      resolved.expectedDefinitionFingerprint,
                  }
                : {}),
              engine: resolved.engine,
              ...(resolved.modelId ? { modelId: resolved.modelId } : {}),
            },
            carried: preparedHandoff.carried,
            reset: preparedHandoff.reset,
          },
        }
      : {}),
  };
}

const defaultWorktreeProvisioningService = new WorktreeProvisioningService();
const defaultWorktreeProvisioner =
  defaultWorktreeProvisioningService.provision.bind(
    defaultWorktreeProvisioningService,
  );
const defaultWorktreeFinalizer =
  defaultWorktreeProvisioningService.finalize.bind(
    defaultWorktreeProvisioningService,
  );

function validateContinuationWorkspace(
  binding: ExecutionSessionBinding,
  workspace: ResolvedWorkspaceTarget | undefined,
  projectOnly = false,
): void {
  const requestedIsolation =
    workspace?.kind === 'project'
      ? workspace.workspaceIsolation.mode
      : 'shared';
  const originalIsolation = binding.worktree
    ? 'worktree'
    : binding.workspaceIsolation?.mode;
  if (originalIsolation === 'worktree' && !binding.worktree)
    throw legacyWorktreeContinuationRefusal();
  // UX audit T3: a conversation that was never bound to a workspace at all is
  // a DIFFERENT situation from one bound somewhere else, and only this one is
  // recoverable — nothing is in the wrong place, the conversation simply has
  // no directory and the caller supplied one. It used to collapse into either
  // an untyped `Error` (project workspace) or
  // `continuation_workspace_direct_mismatch` (directory workspace), both of
  // which read to the client as "belongs elsewhere", so the queued follow-up
  // that triggered it was treated as permanently rejected and destroyed.
  //
  // NOT lazily bound here, deliberately: an engine process's working
  // directory is fixed when it is spawned, so writing a `cwd` onto this
  // conversation's binding would record a directory the running engine is not
  // in — a stored fact nothing derives, which is the exact defect class this
  // audit is about. The honest recovery is the caller's: continue this
  // conversation as it is, or start a new one in the workspace.
  const neverBound =
    !binding.worktree &&
    binding.cwd === undefined &&
    binding.workspaceIsolation === undefined;
  if (workspace && neverBound) {
    throw new ContinuationWorkspaceError(
      'continuation_workspace_unbound',
      'This conversation was started without a workspace, so it cannot be continued inside one. Continue it as it is, or start a new chat in this workspace.',
    );
  }
  // #3429: a conversation the server admitted into a verified folder (an
  // adopted attached conversation: the project folder, a folder inside it,
  // or a worktree of its repository) is bound to that folder. A request that
  // names only the conversation's project continues it there, in the folder
  // and isolation it already has; it never moves it to the project root. A
  // request naming a folder or an isolation still meets the exact checks
  // below.
  if (
    workspace?.kind === 'project' &&
    projectOnly &&
    binding.admittedCwd !== undefined &&
    !binding.worktree
  ) {
    if (binding.projectSlug !== workspace.projectSlug)
      throw new ContinuationWorkspaceError(
        'continuation_workspace_different_project',
        'This conversation belongs to a different project.',
      );
    // `admittedCwd` is already canonical; the bound folder must still
    // resolve to exactly it (a folder swapped for a link does not).
    if (
      binding.cwd === undefined ||
      canonicalPathOrUndefined(binding.cwd) !== binding.admittedCwd
    )
      throw new ContinuationWorkspaceError(
        'continuation_workspace_direct_mismatch',
        'This conversation belongs to a different workspace directory.',
      );
    return;
  }
  if (workspace?.kind === 'project' && !originalIsolation) {
    throw new Error(
      'The requested conversation has no verified workspace isolation',
    );
  }
  if (binding.worktree) {
    const worktree = binding.worktree;
    if (workspace?.kind !== 'project')
      throw new ContinuationWorkspaceError(
        'continuation_workspace_project_context_missing',
        'This conversation must be resumed from its original project.',
      );
    if (binding.projectSlug !== workspace.projectSlug)
      throw new ContinuationWorkspaceError(
        'continuation_workspace_different_project',
        'This conversation belongs to a different project.',
      );
    if (originalIsolation !== requestedIsolation) {
      throw new Error(
        'The requested conversation belongs to a different workspace isolation',
      );
    }
    if (!existsSync(worktree.path))
      throw new ContinuationWorkspaceError(
        'continuation_workspace_worktree_gone',
        "This conversation's worktree is gone and cannot be resumed.",
      );
    if (!sameRealPath(worktree.repoPath, workspace.cwd))
      throw new ContinuationWorkspaceError(
        'continuation_workspace_different_project',
        'This conversation belongs to a different project.',
      );
    if (binding.cwd === undefined)
      throw new ContinuationWorkspaceError(
        'continuation_workspace_corrupt_worktree_binding',
        'This conversation has a corrupt worktree binding.',
      );
    if (!sameRealPath(binding.cwd, worktree.path))
      throw new ContinuationWorkspaceError(
        'continuation_workspace_worktree_moved',
        "This conversation's worktree has moved and cannot be resumed.",
      );
    if (binding.cwd !== worktree.path)
      throw new ContinuationWorkspaceError(
        'continuation_workspace_corrupt_worktree_binding',
        'This conversation has a corrupt worktree binding.',
      );
    if (sameRealPath(worktree.path, workspace.cwd))
      throw new WorktreeUnavailableError();
    return;
  }
  if (originalIsolation && originalIsolation !== requestedIsolation) {
    throw new Error(
      'The requested conversation belongs to a different workspace isolation',
    );
  }
  // Omitting workspace context on a continuation preserves the existing
  // session binding. This is necessary for global/directory conversations:
  // their provider process has a concrete cwd even though the UI has no
  // project slug or directory picker to resend. It is not a permissive
  // rebind: an explicit workspace still reaches the exact checks below.
  if (!workspace && binding.cwd !== undefined) return;

  // A direct conversation has no workspace binding. A partial binding is
  // hostile/corrupt; only the fully unbound direct shape may continue.
  if (!workspace && binding.cwd === undefined && !originalIsolation) return;
  // sameRealPath, not raw `!==`. The worktree branch above has always used it;
  // this one did not, so a trailing slash or a symlinked path (/tmp vs
  // /private/tmp on macOS) read as "a different directory" while being the
  // same one. The root cause of archive#3147 was upstream — an unexpanded
  // `~/…` reaching here — and is fixed at the resolver, but a guard that
  // rejects equivalent spellings of one directory is its own defect, and this
  // one refuses to continue a conversation, which is not a failure mode worth
  // being brittle about.
  //
  // Deliberately NOT applied to the worktree binding check above: that
  // exactness is intentional there and is covered by its own test.
  // The `binding.cwd === undefined` arm preserves the previous behaviour
  // exactly: raw `undefined !== '/x'` was true, so an unbound binding reaching
  // here with a workspace present already threw. Spelling it out rather than
  // letting it fall out of a type coercion.
  if (
    !workspace ||
    binding.cwd === undefined ||
    !sameRealPath(binding.cwd, workspace.cwd)
  ) {
    throw new ContinuationWorkspaceError(
      'continuation_workspace_direct_mismatch',
      'This conversation belongs to a different workspace directory.',
    );
  }
}

function canonicalPathOrUndefined(path: string): string | undefined {
  try {
    return canonicalPath(path);
  } catch {
    return undefined;
  }
}

function sameRealPath(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return resolve(left) === resolve(right);
  }
}

function canonicalHandoffEffectDigest(value: unknown): string {
  const canonicalize = (candidate: unknown): unknown => {
    if (Array.isArray(candidate)) return candidate.map(canonicalize);
    if (candidate && typeof candidate === 'object') {
      return Object.fromEntries(
        Object.entries(candidate as Record<string, unknown>)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, entry]) => [key, canonicalize(entry)]),
      );
    }
    return candidate;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex');
}
