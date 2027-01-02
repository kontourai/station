import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import type { EngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  parseEngineConnectionId,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import type { ChatAttachmentKind } from '@kontourai/station-contracts/chat-attachment';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type { ConnectionQuotaResult } from '@kontourai/station-contracts/connection-quota';
import type { ConnectionRecoveryCapability } from '@kontourai/station-contracts/connection-recovery';
import type {
  EngineCommandOutcome,
  EngineCommandRoute,
} from '@kontourai/station-contracts/engine-commands';
import type {
  InputRequestContent,
  SessionGrantScope,
} from '@kontourai/station-contracts/input-request';
import type { ModelInventoryExecutionIdentity } from '@kontourai/station-contracts/model-inventory';
import type { RelayPreEffectRefusalCode } from '@kontourai/station-contracts/model-provider-ambiguous';
import type { EngineCopyStays } from '@kontourai/station-contracts/orchestration';
import type {
  EngineApprovalDecisions,
  EngineId,
  ModelLaunchCapabilities,
  ProviderContinuityCapabilities,
  ProviderDurabilityProfile,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionAdoptInput,
  ProviderSessionRetirement,
  ProviderSessionSourceAffinity,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
  SessionLiveContinuity,
  SessionRewindOutcome,
} from '@kontourai/station-contracts/provider';
import {
  ACP_APPROVAL_GOVERNANCE_REFUSED_CODE,
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  CLIENT_TURN_IN_FLIGHT_CODE,
  CLIENT_TURN_INPUT_CONFLICT_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
} from '@kontourai/station-contracts/provider';
import {
  PROVIDER_FAILURE_KINDS,
  PROVIDER_FAILURE_RETRYABLE,
  type ProviderFailureCode,
  type ProviderFailureKind,
} from '@kontourai/station-contracts/provider-failure';
import type {
  SessionGoalCommand,
  SessionGoalControlResult,
  SessionGoalRead,
} from '@kontourai/station-contracts/session-goal';
import type { ModelOption } from '@kontourai/station-contracts/tool';
import { ProviderRefusalError } from './provider-failure.js';

/** The provider's live turn ended before mid-turn input could be enqueued. */
export class ProviderTurnEndedError extends ProviderRefusalError {
  constructor() {
    super(
      'The provider turn ended before the input could be enqueued.',
      'conflict',
    );
    this.name = 'ProviderTurnEndedError';
  }
}

/**
 * An adapter refused a turn BEFORE its first provider-visible effect: no
 * engine was invoked, no prompt was sent, and no `turn.started` was
 * published. Input validation (unsupported attachment kinds, an engine that
 * did not advertise a needed capability) is the expected source.
 *
 * Throw ONLY before the first provider-visible effect. Orchestration treats
 * this as a refusal to act — the turn boundary is retired, the client-turn
 * claim is released, the dispatch receipt is `rejected`, and the message is
 * surfaced honestly — instead of the fail-closed indeterminate path. An
 * adapter failure that MAY have reached the provider must stay a plain
 * error so callers keep refusing to retry it blindly.
 *
 * A send that races the session's still-running turn is the other expected
 * source (#2415), and the adapter is the first layer to refuse it:
 * `SessionExecutionCoordinator` serializes turn STARTS and refuses ("turn
 * start in progress") only while another start is still being prepared or
 * invoked, or was left indeterminate; an accepted turn that is still running
 * does not block the claim. An adapter's "already has an active turn" guard
 * must therefore throw this type. A plain error there is recorded as an
 * indeterminate turn start, and that lingering boundary row reads as an
 * in-flight turn that blocks later continuations of the thread.
 *
 * A send while the engine runs a turn it opened on its own is the third
 * source (#2324): {@link ProviderTurnInProgressError}, retryable by its kind.
 */
export class SendTurnRefusedError extends Error {
  readonly failurePhase = 'refused';
  get retryable(): boolean {
    return PROVIDER_FAILURE_RETRYABLE[this.kind];
  }
  constructor(
    message: string,
    readonly kind: ProviderFailureKind,
  ) {
    super(message);
    this.name = 'SendTurnRefusedError';
  }
}

export class RelayedTurnRefusedError extends SendTurnRefusedError {
  constructor(
    message: string,
    readonly code: RelayPreEffectRefusalCode,
    readonly finishAfterSettlement: (settled: boolean) => void,
  ) {
    super(message, PROVIDER_FAILURE_KINDS[code]);
    this.name = 'RelayedTurnRefusedError';
  }
}

/**
 * #3290: Station cannot apply its approval mode to this ACP engine (see
 * `ACP_APPROVAL_GOVERNANCE_REFUSED_CODE`). Thrown before the start or turn
 * has any effect, so it is a `SendTurnRefusedError`, carrying a structured
 * code so clients withhold a blind retry.
 */
export class ApprovalGovernanceRefusedError extends SendTurnRefusedError {
  readonly code = ACP_APPROVAL_GOVERNANCE_REFUSED_CODE;

  constructor(message: string) {
    super(message, 'permission_denied');
    this.name = 'ApprovalGovernanceRefusedError';
  }
}

/**
 * A pre-effect refusal of the send's ATTACHMENTS, carrying a structured code
 * so orchestration can forward it and clients can translate it without
 * matching prose. Deterministic: a retry with the same attachments is refused
 * again, which is exactly what a generic "retrying may help" hint got wrong.
 */
export class AttachmentInputUnsupportedError extends SendTurnRefusedError {
  readonly code = ATTACHMENT_INPUT_UNSUPPORTED_CODE;

  constructor(
    message: string,
    readonly unsupportedAttachmentKinds?: ChatAttachmentKind[],
  ) {
    super(message, 'input_unsupported');
    this.name = 'AttachmentInputUnsupportedError';
  }
}

/**
 * An adapter's `startSession` refused the session DEFINITIVELY: the engine
 * answered with a refusal and the adapter has torn down what it spawned, so
 * nothing of this start is left running. The expected source is a requested
 * model the engine's own fresh session options did not offer
 * ({@link MODEL_NOT_ADVERTISED_CODE}). Throwing it is also a promise to publish
 * the cause and then `session.exited` for a `session.started` already sent (the
 * ACP adapter does): the service binds the thread to the adapter on the first
 * event, and only that exit ends the session it announced.
 *
 * Throw ONLY when that is true. The start boundary otherwise records every
 * adapter failure as an indeterminate start and keeps the thread fenced until
 * it is inspected, which is right for a start that MAY have created a session.
 * This type is how the adapter, the only layer that knows, tells it the start
 * is settled; the dispatch receipt is then `rejected` and `code` is forwarded.
 */
export class SessionStartRefusedError extends Error {
  readonly failurePhase = 'refused';
  get kind(): ProviderFailureKind {
    return PROVIDER_FAILURE_KINDS[this.code];
  }
  get retryable(): boolean {
    return PROVIDER_FAILURE_RETRYABLE[this.kind];
  }
  constructor(
    message: string,
    readonly code: ProviderFailureCode,
  ) {
    super(message);
    this.name = 'SessionStartRefusedError';
  }
}

/**
 * #2324: a send refused because the engine is running a turn it opened on
 * its own (`PROVIDER_TURN_TRIGGER`). Accepting it would fold the message
 * into a reply nobody asked for. Before dispatch entry, a busy request may
 * wait in the inbox. A keyed send that has begun and is definitively refused
 * closes that key; a new explicit request requires a new key.
 */
export class ProviderTurnInProgressError extends SendTurnRefusedError {
  readonly code = PROVIDER_TURN_IN_PROGRESS_CODE;

  constructor() {
    super(
      'The agent is replying on its own; your message will be sent when it finishes.',
      'busy',
    );
    this.name = 'ProviderTurnInProgressError';
  }
}

/**
 * A send refused because the session's engine is rewinding its context in
 * place and has not answered yet. It shares the provider-turn code: the
 * engine is busy with work that is not this send's turn, the send never
 * reached it, and the same send succeeds once that work ends, so the inbox
 * holds it and clients send it then.
 */
export class SessionRewindingError extends SendTurnRefusedError {
  readonly code = PROVIDER_TURN_IN_PROGRESS_CODE;

  constructor() {
    super(
      'Station is rewinding this conversation; send again when it finishes.',
      'busy',
    );
    this.name = 'SessionRewindingError';
  }
}

/**
 * A send that waited for its session's engine start and gave up before the
 * start finished. Nothing reached the engine. Retryable: orchestration
 * forwards the code and clients keep the message queued.
 */
export class ProviderSessionStartingError extends SendTurnRefusedError {
  readonly code = PROVIDER_SESSION_STARTING_CODE;

  constructor() {
    super(
      'The session is still starting. Nothing was sent; try again in a moment.',
      'busy',
    );
    this.name = 'ProviderSessionStartingError';
  }
}

/** Refused because this engine takes only what a person typed. */
export const PERSON_AUTHORED_TURN_REQUIRED_CODE =
  'person-authored-turn-required';

/**
 * A start or send refused before any effect because the engine declares
 * `turnAuthorship: 'person-only'` and the request is not a person's own
 * (an agent, an automation, a schedule, a delegation, a review).
 */
export class PersonAuthoredTurnRequiredError extends SendTurnRefusedError {
  readonly code = PERSON_AUTHORED_TURN_REQUIRED_CODE;

  constructor() {
    super(
      'This engine sends work off this computer, so only a message a person types in Station chat can reach it.',
      'permission_denied',
    );
    this.name = 'PersonAuthoredTurnRequiredError';
  }
}

/**
 * A send whose session's engine start failed while it waited. Nothing was
 * sent; `reason` is short and user-facing (engine detail belongs in logs).
 * Kept by clients with a Retry rather than dropped.
 */
export class ProviderSessionStartFailedError extends SendTurnRefusedError {
  readonly code = PROVIDER_SESSION_START_FAILED_CODE;

  constructor(reason: string) {
    super(`The agent's session couldn't start: ${reason}`, 'unavailable');
    this.name = 'ProviderSessionStartFailedError';
  }
}

export class ClientTurnInputConflictError extends SendTurnRefusedError {
  readonly code = CLIENT_TURN_INPUT_CONFLICT_CODE;
  constructor(
    message = 'This client turn key already names a different submitted input.',
  ) {
    super(message, 'conflict');
    this.name = 'ClientTurnInputConflictError';
  }
}

/**
 * A send whose `clientTurnId` another attempt still holds, or released
 * without sending. Nothing new was sent; the same key may be sent again.
 */
export class ClientTurnInFlightError extends SendTurnRefusedError {
  readonly code = CLIENT_TURN_IN_FLIGHT_CODE;

  constructor() {
    super(
      'An earlier attempt of this message has not finished. Nothing new was sent; try again in a moment.',
      'busy',
    );
    this.name = 'ClientTurnInFlightError';
  }
}

import type {
  ApprovalAcknowledgement,
  CanonicalRuntimeEvent,
} from '@kontourai/station-contracts/runtime-events';
import type {
  ConnectionCapability,
  Prerequisite,
} from '@kontourai/station-contracts/tool';
import type { AsyncEventStreamOptions } from './sessions/async-event-queue.js';
import type {
  SteppedAutomationDeclaration,
  SteppedModelProviderResolver,
} from './stepped-automation.js';

export type {
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionAdoptInput,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '@kontourai/station-contracts/provider';
export type {
  CanonicalRuntimeEvent,
  ProviderRuntimeEvent,
} from '@kontourai/station-contracts/runtime-events';

export interface ProviderAdapterMetadata {
  displayName: string;
  description: string;
  capabilities: readonly ConnectionCapability[];
  /** Stable public registry/navigation identity for this Adapter. */
  connectionId?: EngineConnectionId;
  builtin?: boolean;
  /**
   * Canonical engine identity (docs/design/agent-engine-unification.md §4.1):
   * `'station'` for Station's own engine, otherwise the engine's canonical
   * id (e.g. `'claude'`, `'codex'`, `'acp'`). Derive the adapter identity via
   * `engineIdForAdapter` (adapter-identity.ts).
   */
  engineId?: EngineId;
  /**
   * `acp-registry`: the adapter has no connection of its own. It runs saved
   * ACP connection records (those {@link ProviderAdapterShape.claimsAcpConnection}
   * accepts), so its engine id never reserves a connection id (#3355) and it
   * is not listed as an engine connection of its own; its sessions run on
   * the ACP connection they name.
   */
  connectionBacking?: 'acp-registry';
  /** Evidence-scoping identity for models launched through this adapter. */
  modelExecution?: ModelInventoryExecutionIdentity;
  /** Abort does not settle discovery until adapter-owned resources are closed. */
  abortSettlement?: 'await';
  /**
   * `engine-process`: each session's engine is a child process launched
   * through the shared workload launcher, so where Linux workload enforcement
   * runs, the engine and every command it starts share one bounded scope.
   * Station then tells the engine its budget. Absent: no such claim.
   */
  workloadScope?: 'engine-process';
  /** Optional bounded same-session recovery declaration; absence is unsupported. */
  recovery?: ConnectionRecoveryCapability;
  /**
   * #2540 `complete`: {@link ProviderAdapterShape.hasOpenEngineWork} and
   * {@link ProviderAdapterShape.earlyParkRefusal} together account for
   * everything this engine keeps in its process past a turn (tasks,
   * subagents, scheduled wakeups, stateful tool servers). Only then may
   * Station park a finished-by-design Session or trim excess warm chats
   * before ordinary idle expiry.
   */
  openEngineWork?: 'complete';
  /**
   * Plugin-safe additive continuity declaration. Absent third-party adapters
   * are read as `none` until they opt in with a version they actually support.
   */
  continuity?: ProviderContinuityCapabilities;
  /** Absent on legacy plugins means unreported, never an inferred guarantee. */
  durability?: ProviderDurabilityProfile;
  /** Accepts a verified owner’s Private Memory brief on a fresh native turn. */
  privateMemoryFirstTurn?: true;
  /** Native process sandbox can enforce Station's independent-review policy. */
  reviewIsolation?: 'read-only';
  /**
   * The session-grant scopes this adapter honours. Absent: none. A `rule`
   * answer to an adapter that does not declare it is a one-call accept,
   * because the adapter would read it as its wider per-tool grant. An `all`
   * answer to one that does not declare it is the per-tool grant, which is
   * narrower.
   */
  sessionGrantScopes?: readonly ('rule' | 'all')[];
  /** Approval actions the adapter can offer on its runtime requests. */
  approvalDecisions?: EngineApprovalDecisions;
  /**
   * #5869: declared only by an adapter whose engine may run an automation
   * rule in steps, with the ground it qualifies on (`stepped-automation.ts`).
   * Absent, which is the default, the engine is refused for stepped rules.
   * Admission, the refusal text and the list of engines a person is shown
   * all read this declaration; nothing else names an engine.
   */
  steppedAutomation?: SteppedAutomationDeclaration;
  /**
   * Positive declaration of model omission and override behavior at each
   * lifecycle point. Absence is intentionally fail-closed for model input.
   */
  modelLaunch?: ModelLaunchCapabilities;
  /**
   * Local default model id for an external native engine (archive#977 —
   * "local default + defer to engine"). Used ONLY by the connected-CLI
   * launchability gate as a fallback when no explicit `modelId` was
   * requested. It is not picker contents. Station-engine adapters
   * (Bedrock/Ollama/OpenAI) and ACP connections deliberately leave this
   * unset — Station-engine model resolution stays exact-match against its
   * own reliable catalog, and ACP already defers per-connection.
   */
  defaultModel?: string;
  /**
   * Well-known short aliases an external native engine accepts directly
   * (`sonnet`/`opus`/`haiku` for Claude Code). Used only to match a
   * launch selector when the live catalog is empty — never as picker
   * contents. The picker is the adapter's live catalog.
   */
  knownModels?: ReadonlyArray<{ id: string; name: string }>;
  /**
   * #2482: the adapter declares that every entry its `listModelCatalog` /
   * `listModels` returns has `originalId === id` — its catalog names each
   * model by the selector the engine is launched with, so there is no alias
   * to rewrite. Connected-CLI selector validation (`model-launch-planning`)
   * reads the catalog only to rewrite an alias, and passes an unlisted
   * selector through to the engine anyway (archive#977); for an adapter
   * declaring this it therefore skips the catalog read, which for Claude
   * Code is a whole CLI spawn before every start. Absent means the catalog
   * may rewrite, and validation keeps reading it. Declare it only where the
   * catalog's own construction sets `originalId` from `id`, and pin that
   * with a test against the adapter's real catalog.
   */
  modelCatalogIdentityMapped?: boolean;
  /**
   * #2880: what this adapter can report after Station records an approval
   * decision (see `ApprovalAcknowledgement`). The adapter stamps the same
   * value on each decision's `request.resolved`. Absent reads as `none`: a
   * plugin adapter claims no acknowledgement until it declares one.
   */
  approvalAcknowledgement?: ApprovalAcknowledgement;
  /**
   * `person-only`: only a session a person started in Station's chat, and
   * only a turn a person typed there, may reach this engine (orchestration
   * enforces it from the composer routes' person-start and person-typed
   * marks). For
   * an engine that sends work off this host: an agent, an automation, a
   * schedule, a delegation or a review never can. Absent: no such rule.
   */
  turnAuthorship?: 'person-only';
}

export interface ProviderAdapterModelCatalog {
  models: ModelOption[];
  /** True when a bounded entry limit omitted additional adapter results. */
  truncated?: boolean;
}

export interface ProviderAdoptionHooks {
  /** Persist the creation boundary immediately before an external child may be created. */
  onProviderChildCreationStarted?(): void | Promise<void>;
  onProviderChildCreated(resumeCursor: unknown): void | Promise<void>;
}

/** Provider-owned native identity projected from an opaque resume cursor. */
export interface ProviderNativeSessionIdentity {
  sessionId: string;
  affinity?: ProviderSessionSourceAffinity;
}

/** Live launch facts held by the adapter, rather than inferred from persisted events. */
interface ProviderPreparedTurnBinding {
  readonly bindingKey: string;
  readonly nativeIdentity: ProviderNativeSessionIdentity;
}

export interface ProviderDiscardSessionRecovery {
  sourceAffinity?: ProviderSessionSourceAffinity;
  sourceSessionId?: string;
  sourceKind?: string;
  adoptionKey?: string;
  createdAt?: string;
  cwd?: string;
  resumeCursor?: unknown;
}

/**
 * Outcome of a task-scoped stop.
 *
 * `no-active-task` is a normal race, not a failure: a subagent can settle
 * between a client rendering its stop control and the request arriving.
 */
export type ProviderTaskStopResult =
  | { outcome: 'stopped'; taskId: string }
  | { outcome: 'no-active-task'; taskId: string }
  | { outcome: 'unsupported' };

/** Target-specific result of an interrupt request. */
export type ProviderInterruptTurnResult =
  | { outcome: 'cancelled'; turnId: string }
  | { outcome: 'no-active-turn' }
  | { outcome: 'target-mismatch'; activeTurnId?: string }
  | { outcome: 'termination-unconfirmed'; turnId: string };

export type ProviderChildSteerResult =
  | { outcome: 'steered'; turnId: string }
  | { outcome: 'unsupported' }
  | { outcome: 'no-active-task' };

/**
 * Provider adapters can arrive from runtime-loaded JavaScript plugins, where
 * the TypeScript contract is not enforcement. Keep the boundary check here so
 * callers never have to dereference an untrusted interrupt result.
 */
export function isProviderInterruptTurnResult(
  value: unknown,
): value is ProviderInterruptTurnResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as {
    outcome?: unknown;
    turnId?: unknown;
    activeTurnId?: unknown;
  };
  switch (candidate.outcome) {
    case 'cancelled':
    case 'termination-unconfirmed':
      return typeof candidate.turnId === 'string';
    case 'no-active-turn':
      return true;
    case 'target-mismatch':
      return (
        candidate.activeTurnId === undefined ||
        typeof candidate.activeTurnId === 'string'
      );
    default:
      return false;
  }
}

export type BuiltinProviderAdapterMetadata = ProviderAdapterMetadata & {
  approvalDecisions: EngineApprovalDecisions;
};

export type SessionEngineModeResult =
  | { state: 'applied'; modeId: string }
  | {
      state: 'refused';
      reason:
        | 'busy'
        | 'unsupported-mode'
        | 'permission-required'
        | 'session-not-live';
    }
  | { state: 'indeterminate' };

/** What proves that an engine's conversation is Station's to delete. */
export interface OwnNativeSession {
  /** When Station's chat began. An older conversation is never Station's. */
  startedAt: string;
  /**
   * The ids Station gave the messages it sent there. The engine writes each
   * message down under its id, so one with any other was typed in the engine's
   * own app, and that makes the copy a person's.
   */
  sentMessageIds: readonly string[];
  /** Where the engine ran, which is how it finds its own copy. */
  cwd?: string;
}

/** Private to the local HTTP relay. Never part of the persisted engine input. */
export interface LocalRelayStart {
  /** A handoff's displayed key differs from the internal deduplication key. */
  clientTurnId?: string;
  /** The early start has been attributed or released by orchestration. */
  settled: Promise<void>;
}

export interface ProviderAdapterShape {
  /** This adapter can add coordinator tools to this Session without a successor. */
  readonly coordinatorToolsRefresh?: true;
  coordinatorToolsNeedSuccessor?(threadId: string): boolean;
  /** Positive declaration that adoption calls the creation-start hook before its first child effect. */
  readonly adoptionLifecycle?: 'reported';
  readonly provider: EngineId;
  readonly metadata: ProviderAdapterMetadata;
  /** Read-only runtime preflight; a restricted launch verifies its own handshake. */
  assertContextSyncRuntime?(): Promise<void>;

  /** Absent means unsupported. Neither operation may materialize an engine session. */
  readonly goals?: {
    read(threadId: string): Promise<SessionGoalRead>;
    control(
      threadId: string,
      command: SessionGoalCommand,
    ): Promise<SessionGoalControlResult>;
  };

  /** Read-only projection used to suppress duplicate attached-session aliases. */
  nativeSessionIdentity?(
    resumeCursor: unknown,
  ): ProviderNativeSessionIdentity | undefined;
  preparedTurnBinding?(
    threadId: string,
  ): ProviderPreparedTurnBinding | undefined;

  setLiveEngineMode?(
    threadId: string,
    modeId: string,
    access: { current(): boolean; mayGrantFullAccess(): boolean },
  ): Promise<SessionEngineModeResult>;
  startSession(input: ProviderSessionStartInput): Promise<ProviderSession>;
  /** Optional independent-continuation capability for attached sessions. */
  adoptSession?(
    input: ProviderSessionAdoptInput,
    hooks?: ProviderAdoptionHooks,
  ): Promise<ProviderSession>;
  /** Permanently discard an abandoned adopted provider transcript. */
  discardSession?(
    threadId: string,
    recovery?: ProviderDiscardSessionRecovery,
  ): Promise<void>;
  /**
   * Delete the engine's own copy of a conversation, by the engine's id for it.
   * Only for one Station started and a person deleted. Absent: the engine
   * offers no way. `not-found`: none where the engine's own tools look, which
   * is not a promise that there is none. `not-ours`: it may have been there
   * before Station's chat, or a person went on with it elsewhere, so it stays.
   */
  deleteNativeSession?(
    nativeSessionId: string,
    own: OwnNativeSession,
  ): Promise<'deleted' | 'not-found' | 'not-ours'>;
  /** Why `deleteNativeSession` would leave that copy, or nothing. Reads only. */
  nativeSessionStays?(
    nativeSessionId: string,
    own: OwnNativeSession,
  ): Promise<EngineCopyStays | undefined>;
  /**
   * Wait until the thread's session can take a turn, for an adapter whose
   * session becomes visible before its engine start finishes. Orchestration
   * awaits this BEFORE taking the thread's turn-start claim, so a long start
   * never holds the lock Stop/End/park need. Resolves at once when nothing
   * is pending; rejects with a `SendTurnRefusedError` (start failed, or
   * {@link ProviderSessionStartingError} when still starting after the
   * adapter's bound) or the signal's abort error. Nothing reaches the engine.
   */
  whenSessionReady?(
    threadId: string,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  /**
   * Whether the live engine cannot apply this turn's resolved `modelOptions`
   * but a fresh start of the same session would: Claude's full access, whose
   * permission grant the engine only takes at spawn. Orchestration then
   * relaunches the idle engine in place, from its resume cursor, before the
   * turn. Absent or `false`: the turn goes to the live engine as is.
   */
  turnNeedsEngineRelaunch?(
    threadId: string,
    modelOptions: Record<string, unknown> | undefined,
  ): boolean;
  sendTurn(
    input: ProviderSendTurnInput,
    relayStart?: LocalRelayStart,
  ): Promise<ProviderTurnStartResult>;
  /** Private target for a local Agent call that can precede its stream header. */
  localRelayTurn?(
    threadId: string,
  ): { turnId: string; clientTurnId?: string } | undefined;
  /** Only an exact dispatch still waiting before preparation can be cancelled here. */
  cancelPendingAdmission?(
    threadId: string,
    clientTurnId: string,
    turnId?: string,
  ): boolean;
  interruptTurn(
    threadId: string,
    turnId?: string,
  ): Promise<ProviderInterruptTurnResult>;
  /** Adds input to a running turn through native steering or a declared interrupting fallback. */
  steerTurn?(threadId: string, input: string, turnId: string): Promise<void>;
  /**
   * Whether this session can take a steer, for an adapter whose sessions
   * differ (Muse: a `muse serve` session can, one on the `muse exec`
   * fallback cannot). `false` refuses the steer as `unsupported-engine`
   * before the adapter is called. Absent: every session of an adapter that
   * declares steering can.
   */
  canSteerTurn?(threadId: string): boolean;
  /** Observed transport fidelity for one live session. */
  sessionDurability?(threadId: string): ProviderDurabilityProfile | undefined;
  readonly childSteerImages?: true;
  /** Targets an observed child turn owned by this session, never the parent. */
  steerChildWork?(
    threadId: string,
    childId: string,
    turnId: string,
    input: string,
    images?: import('@kontourai/station-contracts/chat-attachment').ChatAttachmentInput[],
  ): Promise<ProviderChildSteerResult>;
  /**
   * A child this adapter reports running still takes a steer after the turn
   * that launched it ended (Muse: a workflow's turn ends at launch while its
   * children run). Orchestration then admits a child steer with no active
   * parent turn, but only for a child the child-work projection holds
   * running with that steer token (`controls.steer.turnId`). Absent: a child
   * steer needs a running parent turn.
   */
  readonly childSteerOutlivesParentTurn?: true;
  /**
   * Stop ONE provider-reported subagent, targeted rather than a blanket
   * turn interrupt.
   *
   * Present only where the engine exposes a task-scoped stop. Absent is the
   * honest answer for an engine whose only stop is turn-scoped: the caller
   * must not fall back to interrupting the turn, because that ends every
   * other running subagent too — the precise outcome this seam exists to
   * avoid for an engine that CAN leave the turn running.
   *
   * #2486: an engine with no softer path (Codex — no client method unblocks
   * a parent whose turn is waiting on the child any other way) may still end
   * the reporting session's own active turn as part of this call, though
   * never any OTHER sibling. The matrix's `subagentControl.stop.
   * endsParentTurn` cell says which is true for a given engine; a client
   * reads that flag rather than assuming every engine's stop behaves the
   * same way.
   */
  stopProviderTask?(
    threadId: string,
    taskId: string,
  ): Promise<ProviderTaskStopResult>;
  /**
   * Ask the session's engine to restart one MCP server it runs itself (one
   * an `engine-mcp.status` event named), optionally starting that server's
   * OAuth sign-in; the consent link then arrives as a URL input request.
   * Present only where some engine the adapter runs has such a call; an
   * engine of the adapter's without one answers `not-declared`.
   */
  reconnectMcpServer?(
    threadId: string,
    serverName: string,
    options: { startOAuth: boolean },
  ): Promise<EngineCommandOutcome>;
  /**
   * This live session's continuity as its own engine declared it. `live:
   * false` when no engine process holds the session. Present only on an
   * adapter some of whose engines can declare a native mechanism; absent
   * reads as `none` for both.
   */
  sessionContinuity?(threadId: string): SessionLiveContinuity;
  /**
   * Rewind the engine's context in place to before `turnId`: that turn and
   * every later one are hidden from the engine. The transcript keeps every
   * turn. Refused with a typed reason before anything reaches the engine
   * when the session declares no in-place rewind, is not live, is running a
   * turn, or never reported an id for the turn.
   */
  rewindSession?(
    threadId: string,
    turnId: string,
  ): Promise<SessionRewindOutcome>;
  /**
   * For an adapter whose `metadata.connectionBacking` is `acp-registry`:
   * whether a new session on this saved ACP connection runs on this adapter
   * now. Read when a connection is projected (its engine id and the provider
   * a new chat starts with); a chat keeps the provider it started with.
   * False hands the connection to the ACP adapter.
   */
  claimsAcpConnection?(config: ACPConnectionConfig): boolean;
  /**
   * Whether the provider inventory (`GET /api/orchestration/providers`)
   * lists this adapter now. Absent: always. An adapter behind a Feature
   * Preview answers false while it is off, so turning the preview on is the
   * only thing that adds its row.
   */
  listedInProviderInventory?(): boolean;
  respondToRequest(
    threadId: string,
    requestId: string,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    /**
     * Who answered (#2344). Only adapters that record the decision
     * themselves read it; the command receipt carries it for every engine.
     */
    context?: {
      clientOrigin?: ClientOrigin;
      /**
       * #3390: accepted content for a form input request (a harness question
       * or a tool server's elicitation), already validated against the
       * stored request. An adapter that holds its own copy of the form
       * checks it again before it reaches the engine.
       */
      inputContent?: InputRequestContent;
      expectedRequestEventId?: string;
      /**
       * With `acceptForSession`: `server` widens the grant to the whole
       * in-process Station browser server; `rule` narrows it to the Bash
       * command prefixes the engine suggested. Honoured only by the Claude
       * adapter, and only for a request that offered that scope (otherwise a
       * one-call accept); other adapters ignore it and grant as
       * `acceptForSession` always did. `all` reaches only an adapter that
       * declares it (`metadata.sessionGrantScopes`): the session-wide grant.
       */
      sessionGrantScope?: SessionGrantScope;
    },
  ): Promise<void>;
  stopSession(threadId: string): Promise<void>;
  /** Native ownership may move only after this reports confirmed retirement. */
  retireSession?(threadId: string): Promise<ProviderSessionRetirement>;
  listSessions(): Promise<ProviderSession[]>;
  /**
   * Whether THIS PROCESS currently holds a live engine binding for the
   * thread — never durable state (archive#3493 residual 5). Answering from
   * persisted rows or resume cursors would be a lie the whole dormant/live
   * derivation is built on: boot recovery (archive#3476) binds an adapter
   * only when this returns true, and every command's engine-free branch
   * trusts that a `false` here meant "no process to act on". After a
   * restart the correct answer is almost always `false`, even for sessions
   * this adapter could resume — resumability is the ROW's claim
   * (`resumeCursor`), not this method's. The exception that makes the
   * contract load-bearing: an adapter attached to an external process that
   * genuinely survives restarts may truthfully report `true`.
   */
  hasSession(threadId: string): Promise<boolean>;
  /**
   * True only when this adapter has itself observed that no engine process
   * can still run a turn for the thread: none is bound in this process, or
   * the bound one's own exit was seen. False whenever it cannot tell. A held
   * turn start (one that may have reached the engine) is settled at runtime
   * only on `true`; absent, such a start stays held until the next boot's
   * interrupted-turn recovery. Never answer from durable state or a status
   * label: a wrong `true` lets a second turn start beside a running one.
   */
  engineEnded?(threadId: string): boolean;
  /**
   * Positive declaration that `sendTurn` refuses every turn on a Session
   * whose status is `error` (a failed stream or turn), so a binding in
   * `error` takes no more turns. Absent: an engine may stay alive after a
   * failed turn and keep accepting turns, so `error` is not an ended
   * binding. Distinct from {@link engineEnded}, which reports an observed
   * process exit, not whether a failed binding still accepts turns.
   */
  readonly refusesTurnsAfterFailure?: true;
  /**
   * Whether the live engine for the thread still runs work past its turn
   * that dies with its process: background tasks, subagents, and commands
   * it has not reported an end for. An idle park never stops such an
   * engine, whatever Station's own child-work record says. Absent: the
   * adapter cannot tell, and the child-work record alone decides.
   */
  hasOpenEngineWork?(threadId: string): boolean;
  /** True only for an observed read-only or plan posture on this live Session. */
  isSessionWorkspaceReadOnly?(threadId: string): boolean;
  /**
   * #2540: state a restart would lose or facts the engine has not reported,
   * beyond {@link hasOpenEngineWork}. Only the finished-session park and
   * warm chat limit consult this. Return `undefined` when nothing refuses.
   */
  earlyParkRefusal?(threadId: string): string | undefined;
  stopAll(): Promise<void>;
  /**
   * #6858: Station is shutting down and will stop sessions in more than one
   * step, all within the few seconds its launcher allows. Engine stops from
   * here on share a grace counted from this call, with a short minimum.
   */
  beginShutdown?(): void;
  /** Implementations must settle pending reads when the signal is aborted. */
  streamEvents(
    options?: AsyncEventStreamOptions<CanonicalRuntimeEvent>,
  ): AsyncIterable<CanonicalRuntimeEvent>;
  /**
   * #5869: implemented by an adapter that declares
   * `steppedAutomation.modelProviderTypes`. It is handed the resolver that
   * says which saved model provider a Session's stepped run is bound to.
   */
  configureSteppedModelProvider?(resolver: SteppedModelProviderResolver): void;
  /** The person just signed in: an answer from before is not reused. */
  forgetSignInAnswer?(): void;
  getPrerequisites?(options?: {
    signal?: AbortSignal;
    /**
     * chat-dock-maximize-readiness (AC8): scope prerequisites to a single
     * connection when the adapter manages multiple (e.g. ACP's OpenCode +
     * Cursor siblings). Absent preserves the aggregate behavior for adapters
     * that own a single connection (Bedrock, Ollama, etc.).
     */
    connectionId?: string;
    /**
     * #5869: the Session a start is being checked for, when there is one.
     * An adapter whose readiness depends on what that Session is bound to
     * (a stepped automation run's saved model provider) reads it; every
     * other adapter ignores it.
     */
    threadId?: string;
    /**
     * Detect without starting: read the path, files and what the engine's own
     * files say, and run no program of the engine (no `--version`, no sign-in
     * status command, no handshake). For an engine that is not added and
     * turned on, which must never be started to be listed. Absent: the full
     * check, which may run the engine's program.
     */
    detectOnly?: boolean;
    /**
     * For an adapter that runs several saved connections (ACP): whether one
     * is added and turned on. A connection it says no for is detected only,
     * as with `detectOnly`. Absent: the adapter's own per-connection switch.
     */
    mayStartConnection?: (connectionId: string) => boolean;
  }): Promise<Prerequisite[]>;
  /**
   * #3290: a pre-effect check the orchestrator runs before it claims the
   * start boundary. A refusal thrown here is definitive (nothing was
   * started), unlike a failure of `startSession` itself, which the boundary
   * must treat as possibly started.
   */
  preflightStart?(input: ProviderSessionStartInput): Promise<void>;
  /** Reads provider-reported connection quota data when the engine supports it. */
  readQuotaSnapshot?(options: {
    connectionId: string;
    /** Omitted follows the active profile. Null selects the default account. */
    credentialProfileRef?: string | null;
  }): Promise<ConnectionQuotaResult>;
  /** Drops a cached provider read after connection credentials/config change. */
  invalidateQuotaSnapshot?(options?: { connectionId?: string }): void;
  getCommands?(options?: { signal?: AbortSignal }): Promise<
    Array<{
      name: string;
      description: string;
      argumentHint?: string;
      passthrough: boolean;
      /**
       * How the command runs on the engine: prompt text, or the engine's own
       * request where the live session declared one. Absent: prompt text.
       */
      route?: EngineCommandRoute;
      /** The engine connections that list it, where one adapter runs several. */
      connectionIds?: string[];
    }>
  >;
  listModels?(options?: { signal?: AbortSignal; maxEntries?: number }): Promise<
    Array<{
      id: string;
      name: string;
      originalId: string;
    }>
  >;
  listModelCatalog?(options?: {
    signal?: AbortSignal;
    maxEntries?: number;
    /**
     * archive#1430 review, H-2: passed through to a provider's own
     * `ModelCatalogRequest` (`model-provider-types.ts`) for adapters whose
     * underlying provider does per-model capability enrichment beyond its
     * base catalog call (currently: Ollama's `/api/show` `supportsTools`
     * lookups). A caller whose own return shape has no capability field to
     * populate (this adapter-level `ProviderAdapterModelCatalog.models` is
     * `{id, name, originalId}` — no capabilities at all) should set this so
     * it doesn't pay for work it structurally cannot use. Adapters with no
     * enrichment step of their own are free to ignore it.
     */
    skipCapabilityEnrichment?: boolean;
  }): Promise<ProviderAdapterModelCatalog>;
}

export function isProviderAdapterShape(
  value: unknown,
): value is ProviderAdapterShape {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ProviderAdapterShape>;
  const metadata = candidate.metadata as
    | ProviderAdapterShape['metadata']
    | undefined;
  const requiredMethods: Array<keyof ProviderAdapterShape> = [
    'startSession',
    'sendTurn',
    'interruptTurn',
    'respondToRequest',
    'stopSession',
    'listSessions',
    'hasSession',
    'stopAll',
    'streamEvents',
  ];
  return (
    typeof candidate.provider === 'string' &&
    !!metadata &&
    typeof metadata.displayName === 'string' &&
    typeof metadata.description === 'string' &&
    Array.isArray(metadata.capabilities) &&
    (metadata.connectionId === undefined ||
      parseEngineConnectionId(metadata.connectionId) !== undefined) &&
    (metadata.engineId === undefined ||
      parseEngineId(metadata.engineId) !== undefined) &&
    requiredMethods.every((method) => typeof candidate[method] === 'function')
  );
}

type ProviderAdapterRegistrationProvenance = 'builtin' | 'plugin';

const providerAdapterProvenance = new WeakMap<
  ProviderAdapterShape,
  ProviderAdapterRegistrationProvenance
>();

export function setProviderAdapterRegistrationProvenance(
  adapter: ProviderAdapterShape,
  provenance: ProviderAdapterRegistrationProvenance,
): void {
  providerAdapterProvenance.set(adapter, provenance);
}

export function getProviderAdapterRegistrationProvenance(
  adapter: ProviderAdapterShape,
): ProviderAdapterRegistrationProvenance {
  return providerAdapterProvenance.get(adapter) ?? 'plugin';
}
