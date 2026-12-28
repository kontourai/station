import crypto from 'node:crypto';
import { resolve as resolveFilesystemPath } from 'node:path';
import { type SessionStartBoundaryClaim } from '@kontourai/monument/session-boundary';
import type { AgentDelegationContext } from '@kontourai/station-contracts/agent';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type {
  OrchestrationCommandReceipt,
  OrchestrationStartSessionInput,
} from '@kontourai/station-contracts/orchestration';
import type {
  DelegationProvenance,
  ProviderSession,
  ProviderSessionStartInput,
} from '@kontourai/station-contracts/provider';
import type { ProviderFailure } from '@kontourai/station-contracts/provider-failure';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type { ProviderAdapterShape } from '../../providers/adapter-shape.js';
import {
  ProviderSessionStartingError,
  SessionStartRefusedError,
} from '../../providers/adapter-shape.js';
import { ProviderRefusalError } from '../../providers/provider-failure.js';
import type { FullAccessGrant } from '../../security/coding-authority.js';
import { errorMessage } from '../../utils/error-message.js';
import { expandTilde } from '../../utils/paths.js';
import type { WorkflowSidecarAttachMode } from '../evidence/orchestration-workflow-sidecar.js';
import type { RuntimeEngineStartIntent } from '../infra/resource-posture.js';
import {
  type PortableExecutionConsentIdentity,
  portableConsentOfStartedMetadata,
  ReceiverExecutionRefusal,
  requirePortableIncarnationMatch,
} from '../projects/project-contribution-service.js';
import type { DispatchCwdAdmission } from './dispatch-cwd-admission.js';
import type { ExecutionWorkspaceBinding } from './execution-workspace-binding.js';
import type { ForegroundInvocationAdmission } from './foreground-invocation-admission.js';
import type { StartOwnerAttribution } from './session-owner-attribution.js';
import { SessionStartIndeterminateError } from './session-turn-boundary-binding.js';
import type { StationItself } from './station-itself.js';

/** The only start-session intent callers may issue. */
export type SessionCommand = {
  type: 'start-session';
  input: OrchestrationStartSessionInput;
};

export type SessionCommandContext = {
  userId?: string;
  tenantExecutionContext?: TenantExecutionContext;
  /**
   * Station #90 lane D (R1): derived by the HTTP seam from server facts
   * (never request JSON). `prepareStart` stamps it on the new session, the
   * one place every start passes, so any start an unverified agent caused
   * acts for no one.
   */
  ownerAttribution?: StartOwnerAttribution;
  /**
   * Station #90 lane D (S1): the request's server-resolved client origin.
   * An `internal` actor fails closed to unattributed unless
   * `ownerAttribution` is `verified-bound` (`effectiveOwnerAttribution`).
   */
  clientOrigin?: ClientOrigin;
  /**
   * #2493: the starting caller's proof that it may grant full access, minted
   * by the HTTP seam from the request (`fullAccessGrantFor`). Only an
   * instance that module minted counts (`isFullAccessGrant`), so a value
   * parsed from JSON never does. Absent or `null`: the session starts
   * confined to its workspace unless the conversation recorded `never`.
   */
  fullAccessGrant?: FullAccessGrant | null;
  /**
   * #2873: the dispatch route's scope decision for the folder this start
   * runs in, for a station-control caller the scope rule constrains. The
   * service runs it again beside the adapter start
   * (`dispatch-cwd-admission.ts`). Route-set only, never JSON.
   */
  dispatchCwdAdmission?: DispatchCwdAdmission;
};

export type SessionCommandOutcome =
  | {
      status: 'accepted';
      receipt: OrchestrationCommandReceipt;
      receiptStatus: 'persisted';
      session: ProviderSession;
    }
  | {
      status: 'rejected' | 'failed';
      failure?: ProviderFailure;
      receipt: OrchestrationCommandReceipt;
      receiptStatus: 'persisted' | 'unavailable';
      message: string;
      /** Typed, retryable refusal facts survive to HTTP/delegation callers. */
      code?: string;
    }
  | {
      /** Provider creation or accepted-receipt durability is uncertain. */
      status: 'indeterminate';
      receipt: OrchestrationCommandReceipt;
      receiptStatus: 'unavailable';
      session?: ProviderSession;
      message: string;
      code?: string;
    };

/** Closed, total command Interface shared by routes, tools, and tests. */
export interface SessionCommandModule {
  execute(
    command: SessionCommand,
    context: SessionCommandContext,
  ): Promise<SessionCommandOutcome>;
}

/**
 * #484 phase A: the receiver-owned admission for one explicit
 * portable-execution intent, honored INSIDE the provider-effect path: the
 * service awaits `recheck` adjacent to the adapter start/sendTurn
 * invocation, so a withdrawn offer or lost binding refuses instead of
 * invoking an effect it no longer authorizes. Deliberately NOT a
 * `ForegroundInvocationAdmission`: that contract is connection-agent
 * specific (its start gate requires an agent-connection join), while this
 * admission authorizes any resolved agent against the operator's current
 * offer. Never accepted from public JSON.
 */
export interface ReceiverExecutionEffectAdmission {
  recheck: () => Promise<void>;
  /**
   * #484 phase A: the server-minted admitted coordinate — the exact
   * thread, project, cwd, and portable consent identity the provider
   * effect must run as. The service verifies the ACTUAL prepared start
   * input (and the turn's thread) against it adjacent to the adapter
   * invocation, so a re-derived or re-targeted input refuses BEFORE the
   * effect instead of executing a workspace the admission never named.
   * Absent only for callers that predate the binding (defense in depth:
   * the recheck still runs); the portable dispatch always sets it.
   */
  admitted?: {
    readonly threadId: string;
    readonly projectSlug: string;
    readonly cwd: string;
    readonly portableProjectId: string;
    readonly resourceId: string;
    /**
     * #484 continuation: the ORIGINAL receiver-local Project incarnation
     * the provider effect must run as. Compared against the persisted
     * consent marker's incarnation, so a same-path Project replacement
     * refuses instead of executing.
     */
    readonly localProjectId: string;
  };
}

/** Service-only recovery choices. They cannot cross the public command seam. */
export type SessionCommandInternalOptions = {
  parallelWriterDecision?: import('@kontourai/station-contracts/workspace-isolation').ParallelWriterDecision;
  /** Derived from the saved fork owner; retains the actual requester for the spawn recheck. */
  forkContextRequester?: {
    userId?: string;
    tenantExecutionContext?: TenantExecutionContext;
  };
  /** Borrowed dispatch capability; provider completion cannot release its parent. */
  sessionStartAdmission?: SessionStartBoundaryClaim;
  /** Server-only final start admission; never accepted from a command body. */
  beforeProviderStart?: (threadId: string) => void;
  /** Server-owned check at the initial turn handoff. */
  beforeProviderSend?: (
    threadId: string,
    clientTurnId: string | undefined,
  ) => void;
  /** Server-owned cancellation authority for an exact delegated turn. */
  beforeProviderInterrupt?: (
    threadId: string,
    turnId: string | undefined,
  ) => void;
  /** Exact server-owned Task reservation scope; never read from public metadata. */
  roomExecutionBinding?: { projectId: string; taskId: string };
  /**
   * Epic #4003: the Task brief built at dispatch. `prepareStart` stamps it as
   * `TASK_BRIEF_METADATA_KEY` after the reserved-key strip; the first turn
   * composes it. Never accepted from public JSON.
   */
  taskBrief?: {
    digest: string;
    text: string;
    mandatoryContextDigest?: string;
    learningContributions?: import('@kontourai/station-contracts/learning-review').LearningReviewTaskContext['contributions'];
  };
  /** Captured server-owned action admission; never accepted from public JSON. */
  foregroundInvocationAdmission?: ForegroundInvocationAdmission;
  /** Receiver-owned portable-execution recheck, run inside the effect path. */
  receiverExecutionAdmission?: ReceiverExecutionEffectAdmission;
  executionWorkspace?: ExecutionWorkspaceBinding;
  delegationLaunch?: import('../../security/confinement/delegation-grants.js').DelegationLaunch;
  /** Server-minted correlation for an exact higher-level start claim. */
  commandId?: string;
  /**
   * Station's own work for the owner that is nobody's chat
   * (`station-itself.ts`). Absent, a start that names nobody is refused.
   */
  stationItself?: StationItself;
  skipModelOptionSupportCheck?: boolean;
  credentialProfileApplication?: boolean;
  workflowSidecarAttachMode?: WorkflowSidecarAttachMode;
  /** Server-owned execution policy for independent review sessions. */
  reviewIsolation?: ProviderSessionStartInput['reviewIsolation'];
  /**
   * The credential selection a foreground first send was shown, judged where
   * the adapter selects its credential. Refuse-only; never accepted from a body.
   */
  expectedCredential?: ProviderSessionStartInput['expectedCredential'];
  /**
   * archive#2821 hardening L3: re-stamps `metadata.sessionVisibility =
   * 'ephemeral'` after `stripReservedCapabilityMetadata` removes any
   * caller-supplied value. Only the foreground webhook execution seam sets
   * this, and only for its own server-composed metadata — never accepted
   * from an HTTP command.
   */
  ephemeralSessionVisibility?: boolean;
  /** Server-resolved durable identity re-stamped after public metadata strip. */
  conversationIdentity?: {
    conversationId: string;
    environmentId: string;
  };
  /**
   * #484 phase A: server-minted portable-execution consent identity,
   * re-stamped into start metadata AFTER the reserved-key strip (mirroring
   * `conversationIdentity`) so the persisted session binding carries the
   * marker continuation paths enforce. Never accepted from public JSON.
   */
  portableExecutionConsent?: {
    portableProjectId: string;
    resourceId: string;
    localProjectId: string;
  };
  /**
   * #3323: the delegation context the dispatch route resolved and how it came
   * by it. `prepareStart` stamps `provenance` as
   * `DELEGATION_PROVENANCE_METADATA_KEY` after the reserved-key strip, and
   * only when the start's `metadata.delegation` is this same context, so a
   * start carrying any other context never inherits the stamp. Never accepted
   * from public JSON.
   */
  delegationProvenance?: {
    context: AgentDelegationContext;
    provenance: DelegationProvenance;
  };
  /** Server-derived caller topology; never accepted from a command body. */
  resourceAdmissionIntent?: RuntimeEngineStartIntent;
  /** Accepted foreground submission key, supplied by server composition only. */
  pendingStartClientTurnId?: string;
  /**
   * A person's own interactive chat, derived by the `/chat` route
   * (`ForegroundMessageInput.personChatStart`). Never accepted from a body.
   */
  personChatStart?: true;
  /**
   * #6583: start without the Project brief and memory a Session in a Project
   * otherwise records for its first turn. Set only by a server owner whose
   * Session must receive nothing beyond its own prompt (a benchmark arm).
   * Never accepted from a command body.
   */
  omitProjectSessionContext?: true;
  /**
   * Somebody besides the session's owner may read its answers: it starts
   * without the owner's private notes, profile and personal instructions.
   * Never accepted from a body.
   */
  readByOthers?: true;
  /** Opaque controller capability; only the foreground route can carry it. */
};

type ExistingSession = {
  adapter?: ProviderAdapterShape;
  session?: ProviderSession;
};

/**
 * #484 phase A follow-up: a portable start that reattaches to an ALREADY
 * RUNNING thread (a caller-supplied task id colliding with another live
 * session, same owner or not) SKIPS `adapter.startSession` entirely — so the
 * start-effect admission never runs, and `recordStarted` never stamps a new
 * marker. The reattach must still prove the EXISTING runtime session IS the
 * admitted portable execution: its actual `cwd` (the runtime fact, not the
 * new input's coordinate) must equal the server-minted admitted directory,
 * its thread must be the admitted one, AND the thread's OWN server-owned
 * persisted consent (`persistedConsent`, any-marker-wins over the binding
 * history) must carry the EXACT admitted portableProjectId/resourceId. A
 * directory is not a project identity — two projects can legitimately share
 * a path — so an unmarked legacy session is never implicitly promoted into
 * a portable project by cwd alone: absent or different consent refuses, and
 * when the association cannot be proven at all it fails closed.
 * `startedMeta` (latest binding metadata, when the caller has it) must agree
 * too when it states a project or consent identity. Legacy reattaches
 * (no admitted coordinate) are unaffected.
 */
function verifyReceiverReattachEffect(
  admitted: NonNullable<ReceiverExecutionEffectAdmission['admitted']>,
  existingSession: ProviderSession | undefined,
  startedMeta: Record<string, unknown> | undefined,
  persistedConsent: PortableExecutionConsentIdentity | undefined,
): void {
  const actualCwd =
    existingSession?.cwd === undefined
      ? undefined
      : resolveFilesystemPath(expandTilde(existingSession.cwd));
  if (
    existingSession?.threadId !== admitted.threadId ||
    actualCwd !== admitted.cwd
  )
    throw new ReceiverExecutionRefusal(
      'receiver_execution_unavailable',
      'The offered Project resource is unavailable.',
    );
  // #484 continuation: the EXISTING session's own persisted association
  // must prove the exact admitted identity AND incarnation — stale for a
  // pre-incarnation marker, unavailable for a replaced one. Never promoted
  // by cwd alone.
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
 * Private composition root. Each capability owns a coherent concern; no
 * public caller can use these operations to bypass the closed command intent.
 */
interface SessionCommandDependencies {
  receiptLedger: {
    initialize(): void;
    recordDispatch(input: OrchestrationStartSessionInput): void;
    persist(receipt: OrchestrationCommandReceipt): void;
    /** Optional exact readback after a write may have succeeded then thrown. */
    read?(commandId: string): OrchestrationCommandReceipt | null;
    /** Observation must not make the public command Interface reject. */
    reportUnavailable?(input: {
      phase:
        | 'initialize'
        | 'record-dispatch'
        | 'persist-accepted'
        | 'read-accepted'
        | 'read-terminal'
        | 'persist-terminal';
      error: unknown;
      receipt: OrchestrationCommandReceipt;
    }): void;
  };
  sessionState: {
    boundTenant(threadId: string): TenantExecutionContext | undefined;
    recordTenantMismatch(): void;
    isQuarantined(threadId: string): boolean;
    isReadOnlyAttached(threadId: string): boolean;
    recordAttachedMutationRejection(): void;
    canRead(
      threadId: string,
      userId: string,
      tenant: TenantExecutionContext | undefined,
    ): boolean;
    existing(threadId: string): ExistingSession;
    claimStart(threadId: string): boolean;
    releaseStart(threadId: string): void;
    attachStarted(
      session: ProviderSession,
      adapter: ProviderAdapterShape,
      tenant: TenantExecutionContext | undefined,
      startInput: OrchestrationStartSessionInput,
      /**
       * The principal that requested the start: a fork's admitted requester
       * (its context names the fork owner instead), else the dispatching
       * principal; undefined for an internal start.
       */
      startedBy: string | undefined,
    ): void | Promise<void>;
  };
  launchPolicy: {
    assertStartAllowed(
      input: OrchestrationStartSessionInput,
      context: SessionCommandContext,
      internal: SessionCommandInternalOptions | undefined,
    ): void | Promise<void>;
    validateReattach(
      input: OrchestrationStartSessionInput,
      existing: Required<ExistingSession>,
    ): void;
    /**
     * archive#3493 residual 6: the adapter-free half of
     * {@link validateReattach}, run against the PERSISTED session BEFORE
     * {@link materializeRestoredSession} — a reattach conflict must refuse
     * before the engine spawn it would otherwise only be raised after.
     */
    validateReattachAgainstPersisted?(
      input: OrchestrationStartSessionInput,
      session: ProviderSession,
    ): void;
    /**
     * #484 phase A follow-up: the service-owned persisted portable-binding
     * read (event-store authority, never a parallel registry, never the
     * request). The reattach effect proves the EXISTING session's portable
     * association through it: without this dep the association cannot be
     * proven and an admitted reattach fails closed.
     */
    persistedPortableBinding?: {
      consentOfThread(
        threadId: string,
      ): PortableExecutionConsentIdentity | undefined;
      latestStartedMetadata(
        threadId: string,
      ): Record<string, unknown> | undefined;
    };
    requireAdapter(
      provider: OrchestrationStartSessionInput['provider'],
    ): ProviderAdapterShape;
    /**
     * archive#3476: start the engine for a session this process restored at
     * boot without spawning one, so a reattach can bind to a real engine
     * instead of failing on the half-populated state below. Resolves to
     * `undefined` when the thread is not a dormant restored session, which
     * leaves every pre-existing outcome unchanged.
     */
    materializeRestoredSession?(
      threadId: string,
      admission?: SessionStartBoundaryClaim,
      receiverAdmission?: ReceiverExecutionEffectAdmission,
      context?: SessionCommandContext,
    ): Promise<ProviderAdapterShape | undefined>;
    prepareStart(
      input: OrchestrationStartSessionInput,
      context: SessionCommandContext,
      internal: SessionCommandInternalOptions | undefined,
      adapter: ProviderAdapterShape,
    ): Promise<ProviderSessionStartInput>;
    start(
      adapter: ProviderAdapterShape,
      input: ProviderSessionStartInput,
      context: SessionCommandContext,
      internal: SessionCommandInternalOptions | undefined,
    ): Promise<ProviderSession>;
    cleanupFailedStart(
      adapter: ProviderAdapterShape,
      threadId: string,
    ): Promise<void>;
    recordStarted(
      adapter: ProviderAdapterShape,
      input: ProviderSessionStartInput,
      context: SessionCommandContext,
      internal: SessionCommandInternalOptions | undefined,
    ): void;
    ensureStartedSessionCurrent(
      adapter: ProviderAdapterShape,
      session: ProviderSession,
      signal: AbortSignal | undefined,
    ): Promise<void>;
    logStarted(
      adapter: ProviderAdapterShape,
      input: ProviderSessionStartInput,
    ): void;
    recordGateBlocked(adapter: ProviderAdapterShape, error: unknown): void;
  };
  bindings: {
    bind(
      input: OrchestrationStartSessionInput | ProviderSessionStartInput,
      internal: SessionCommandInternalOptions | undefined,
    ): Promise<void>;
  };
  publicSession(session: ProviderSession): ProviderSession;
  isRejectedError(error: unknown): boolean;
  attachedSessionReadOnlyMessage: string;
}

export interface SessionCommandImplementation extends SessionCommandModule {
  /** Private service seam for recovery; never handed to routes or tools. */
  executeInternal(
    command: SessionCommand,
    context: SessionCommandContext,
    internal: SessionCommandInternalOptions,
  ): Promise<SessionCommandOutcome>;
}

export function createSessionCommandModule(
  deps: SessionCommandDependencies,
): SessionCommandImplementation {
  const execute = async (
    command: SessionCommand,
    context: SessionCommandContext,
    internal?: SessionCommandInternalOptions,
  ): Promise<SessionCommandOutcome> => {
    const input = command.input;
    // #1796: a start records who asked for it, as every other command's
    // receipt does, so revoking a device can find the sessions it started
    // with its full-access grant.
    const receipt: OrchestrationCommandReceipt = {
      commandId: internal?.commandId ?? crypto.randomUUID(),
      threadId: input.threadId,
      commandType: 'startSession',
      status: 'accepted',
      createdAt: new Date().toISOString(),
      ...(context.clientOrigin ? { clientOrigin: context.clientOrigin } : {}),
    };
    const reportUnavailable = (
      phase:
        | 'initialize'
        | 'record-dispatch'
        | 'persist-accepted'
        | 'read-accepted'
        | 'read-terminal'
        | 'persist-terminal',
      error: unknown,
      observedReceipt: OrchestrationCommandReceipt,
    ) => {
      try {
        deps.receiptLedger.reportUnavailable?.({
          phase,
          error,
          receipt: observedReceipt,
        });
      } catch {
        // Receipt-failure observation is best effort. It must not make a
        // total public command Interface reject.
      }
    };
    const persist = (
      persistedReceipt: OrchestrationCommandReceipt,
      phase: 'persist-accepted' | 'persist-terminal',
    ): { kind: 'persisted' } | { kind: 'unavailable'; error: unknown } => {
      try {
        deps.receiptLedger.persist(persistedReceipt);
        return { kind: 'persisted' };
      } catch (error) {
        reportUnavailable(phase, error, persistedReceipt);
        return { kind: 'unavailable', error };
      }
    };
    const readReceipt = (
      expected: OrchestrationCommandReceipt,
      phase: 'read-accepted' | 'read-terminal',
    ): OrchestrationCommandReceipt | null => {
      if (!deps.receiptLedger.read) return null;
      try {
        const readback = deps.receiptLedger.read(expected.commandId);
        return readback?.commandId === expected.commandId &&
          readback.threadId === expected.threadId &&
          readback.commandType === expected.commandType &&
          readback.status === expected.status
          ? readback
          : null;
      } catch (error) {
        reportUnavailable(phase, error, expected);
        return null;
      }
    };
    const acceptedAfterReceiptFault = (
      error: unknown,
      session: ProviderSession,
    ): SessionCommandOutcome => {
      const readback = readReceipt(receipt, 'read-accepted');
      if (readback) {
        return {
          status: 'accepted',
          receipt: readback,
          receiptStatus: 'persisted',
          session,
        };
      }
      return {
        status: 'indeterminate',
        receipt,
        receiptStatus: 'unavailable',
        session,
        message: `Session started, but the accepted command receipt is unavailable: ${errorMessage(
          error,
        )}`,
      };
    };
    const fail = (error: unknown, rejected = false): SessionCommandOutcome => {
      const terminalReceipt = {
        ...receipt,
        status: rejected ? ('rejected' as const) : ('failed' as const),
      };
      // Do not recurse if durable failure persistence is also unavailable. A
      // matching exact readback is the only proof that the terminal receipt is
      // durable; otherwise callers receive the terminal result with explicit
      // unavailable receipt certainty.
      const persisted = persist(terminalReceipt, 'persist-terminal');
      const readback =
        persisted.kind === 'persisted'
          ? terminalReceipt
          : readReceipt(terminalReceipt, 'read-terminal');
      return {
        status: terminalReceipt.status,
        receipt: readback ?? terminalReceipt,
        receiptStatus: readback ? 'persisted' : 'unavailable',
        message: errorMessage(error),
        ...(error instanceof SessionStartRefusedError ||
        error instanceof ProviderRefusalError
          ? {
              failure: {
                kind: error.kind,
                retryable: error.retryable,
                failurePhase: error.failurePhase,
              },
            }
          : {}),
        ...(typeof error === 'object' &&
        error !== null &&
        typeof (error as { code?: unknown }).code === 'string'
          ? { code: (error as { code: string }).code }
          : {}),
      };
    };

    try {
      try {
        deps.receiptLedger.initialize();
      } catch (error) {
        reportUnavailable('initialize', error, receipt);
        return fail(error);
      }
      try {
        deps.receiptLedger.recordDispatch(input);
      } catch (error) {
        reportUnavailable('record-dispatch', error, receipt);
        return fail(error);
      }

      const checkSessionAccess = (): SessionCommandOutcome | undefined => {
        const boundTenant = deps.sessionState.boundTenant(input.threadId);
        if (
          boundTenant &&
          context.tenantExecutionContext &&
          boundTenant.tenantId !== context.tenantExecutionContext.tenantId
        ) {
          deps.sessionState.recordTenantMismatch();
          return fail(
            `Tenant execution context does not match session: ${input.threadId}`,
            true,
          );
        }
        if (deps.sessionState.isQuarantined(input.threadId)) {
          return fail(`Session is unavailable: ${input.threadId}`, true);
        }
        if (deps.sessionState.isReadOnlyAttached(input.threadId)) {
          deps.sessionState.recordAttachedMutationRejection();
          return fail(deps.attachedSessionReadOnlyMessage, true);
        }
      };
      const beforeAdmission = checkSessionAccess();
      if (beforeAdmission) return beforeAdmission;
      await deps.launchPolicy.assertStartAllowed(input, context, internal);
      // Admission may yield for a room write lock; access must still hold.
      const afterAdmission = checkSessionAccess();
      if (afterAdmission) return afterAdmission;

      if (!deps.sessionState.claimStart(input.threadId)) {
        throw new ProviderSessionStartingError();
      }
      let adapter: ProviderAdapterShape | undefined;
      try {
        let existing = deps.sessionState.existing(input.threadId);
        if (existing.adapter || existing.session) {
          if (
            context.userId !== undefined &&
            !deps.sessionState.canRead(
              input.threadId,
              context.userId,
              context.tenantExecutionContext,
            )
          ) {
            throw new Error(`Session not found: ${input.threadId}`);
          }
          // archive#3476: boot recovery restores a session's state without
          // starting an engine, so a restored thread arrives here with a
          // `session` and no `adapter` — a shape that used to be impossible
          // and that the reattach branch below rejects as
          // "Session already exists". Give it its engine first, then reattach
          // exactly as before. Only for a thread whose persisted provider is
          // the one being asked for: a genuine provider mismatch must still
          // fail rather than spawn the wrong engine.
          //
          // This runs BELOW the ownership check above, and must stay there:
          // starting an engine is the first side effect this command has, and
          // a caller who may not read the session must not be able to cause
          // one — the start would run with the OWNER's cwd, credential
          // profile and tenant context, and a failed start durably writes a
          // `runtime.error` into the owner's thread.
          // #484 phase A follow-up: snapshot the admitted coordinate BEFORE
          // any await, and fail a marked portable thread closed BEFORE the
          // engine spawn when there is no fresh admission to validate it
          // (recovered/auto-dispatched reattach without a current offer).
          // The refusal retains the persisted record and resumeCursor — the
          // session stays dormant, never quarantined or closed. With a fresh
          // admission the spawn itself is gated at the effect inside
          // `materializeRestoredSession` (recheck adjacent to the spawn);
          // the post-spawn verify below then answers for the live session.
          const reattachAdmission = internal?.receiverExecutionAdmission;
          const reattachAdmitted = reattachAdmission?.admitted
            ? { ...reattachAdmission.admitted }
            : undefined;
          const portableBinding = deps.launchPolicy.persistedPortableBinding;
          if (
            !reattachAdmitted &&
            portableBinding?.consentOfThread(input.threadId)
          )
            throw new ReceiverExecutionRefusal(
              'receiver_execution_not_offered',
              'This portable task cannot continue without a current execution offer for its Project resource.',
            );
          if (
            existing.session &&
            !existing.adapter &&
            existing.session.provider === input.provider &&
            deps.launchPolicy.materializeRestoredSession
          ) {
            // archive#3493 residual 6: a reattach that conflicts with the
            // persisted row must refuse HERE, before the engine spawns —
            // raising it only from `validateReattach` below meant the
            // conflict arrived after `materializeRestoredSession` had
            // already started a process the command then abandons.
            deps.launchPolicy.validateReattachAgainstPersisted?.(
              input,
              existing.session,
            );
            await deps.launchPolicy.materializeRestoredSession(
              input.threadId,
              internal?.sessionStartAdmission,
              reattachAdmission,
              context,
            );
            existing = deps.sessionState.existing(input.threadId);
          }
          if (
            !existing.adapter ||
            !existing.session ||
            existing.adapter.provider !== input.provider
          ) {
            throw new Error(
              `Session already exists for thread: ${input.threadId}`,
            );
          }
          deps.launchPolicy.validateReattach(input, {
            adapter: existing.adapter,
            session: existing.session,
          });
          // #484 phase A follow-up: the reattach effect runs the SAME
          // admission the fresh-start effect runs — a withdrawn offer or
          // lost binding that lands while this command was queued refuses
          // here instead of attaching to a session it no longer
          // authorizes. The recheck runs AFTER the materialize await above,
          // adjacent to the attach; the EXISTING runtime session (not the
          // new input) is then verified against the pre-await snapshot
          // (thread + exact cwd + REQUIRED persisted portable association
          // + stated project), so a colliding task id can never silently
          // inherit another checkout's engine — or be implicitly promoted
          // into a portable project it never started as.
          await reattachAdmission?.recheck();
          if (reattachAdmitted)
            verifyReceiverReattachEffect(
              reattachAdmitted,
              existing.session,
              portableBinding?.latestStartedMetadata(input.threadId),
              portableBinding?.consentOfThread(input.threadId),
            );
          await deps.bindings.bind(input, internal);
          const persisted = persist(receipt, 'persist-accepted');
          const publicSession = deps.publicSession(existing.session);
          if (persisted.kind === 'unavailable')
            return acceptedAfterReceiptFault(persisted.error, publicSession);
          return {
            status: 'accepted',
            receipt,
            receiptStatus: 'persisted',
            session: publicSession,
          };
        }
        adapter = deps.launchPolicy.requireAdapter(input.provider);
        const startInput = await deps.launchPolicy.prepareStart(
          input,
          context,
          internal,
          adapter,
        );
        const session = await deps.launchPolicy.start(
          adapter,
          startInput,
          context,
          internal,
        );
        try {
          deps.launchPolicy.recordStarted(
            adapter,
            startInput,
            context,
            internal,
          );
          await deps.sessionState.attachStarted(
            session,
            adapter,
            context.tenantExecutionContext,
            startInput,
            internal?.forkContextRequester?.userId ?? context.userId,
          );
          await deps.launchPolicy.ensureStartedSessionCurrent(
            adapter,
            session,
            startInput.signal,
          );
          deps.launchPolicy.logStarted(adapter, startInput);
          await deps.bindings.bind(startInput, internal);
          const persisted = persist(receipt, 'persist-accepted');
          const publicSession = deps.publicSession(session);
          if (persisted.kind === 'unavailable')
            return acceptedAfterReceiptFault(persisted.error, publicSession);
          return {
            status: 'accepted',
            receipt,
            receiptStatus: 'persisted',
            session: publicSession,
          };
        } catch (error) {
          await deps.launchPolicy.cleanupFailedStart(adapter, session.threadId);
          throw error;
        }
      } catch (error) {
        if (adapter) deps.launchPolicy.recordGateBlocked(adapter, error);
        throw error;
      } finally {
        deps.sessionState.releaseStart(input.threadId);
      }
    } catch (error) {
      if (error instanceof SessionStartIndeterminateError)
        return {
          status: 'indeterminate',
          receipt,
          receiptStatus: 'unavailable',
          message: error.message,
          code: error.code,
        };
      return fail(error, deps.isRejectedError(error));
    }
  };

  return {
    execute: (command, context) => execute(command, context),
    executeInternal: (command, context, internal) =>
      execute(command, context, internal),
  };
}
