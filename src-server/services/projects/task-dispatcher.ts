import type {
  SessionStartBoundaryClaim,
  TaskDispatchBoundaryClaim,
} from '@kontourai/monument/session-boundary';
import type {
  TaskAssignmentClaimSummary,
  TaskDispatchInput,
  TaskDispatchRecord,
  TaskDispatchResult,
  TaskRecord,
} from '@kontourai/station-contracts';
import { APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE } from '@kontourai/station-contracts/orchestration';
import type {
  EngineId,
  ProviderSession,
} from '@kontourai/station-contracts/provider';
import { RESOURCE_ENGINE_START_CAPACITY_CODE } from '@kontourai/station-contracts/provider-failure';
import type {
  WorkspaceIsolationConfig,
  WorktreeSessionMetadata,
} from '@kontourai/station-contracts/workspace-isolation';
import { isKnownFullAccessAcpModeId } from '../../providers/adapters/acp-session-mode.js';
import {
  type FullAccessGrant,
  isFullAccessGrant,
} from '../../security/coding-authority.js';
import { errorMessage } from '../../utils/error-message.js';
import type { StartOwnerAttribution } from '../orchestration/session-owner-attribution.js';
import type { ChangeAuthor } from './task-change-author.js';
import type { TaskWorktreeRefusal } from './worktree-provisioning-service.js';

/**
 * The sole public intent for the remote task-dispatch vertical. Cancellation
 * is admitted at this Interface rather than leaked through every Adapter.
 * Once a provider start is requested, an abort or deadline produces an
 * indeterminate outcome: Station cannot honestly promise that a remote
 * session was not created.
 */
/**
 * Server-only execution envelope for a Task admitted by an external monitor.
 * It deliberately does not live in TaskDispatchInput: browser/API callers
 * cannot grant an unattended task more authority by naming monitor limits.
 */
type MonitorTaskDispatchIntent = Readonly<{
  /** The monitor's configured Task Agent; it must equal TaskDispatchInput.agentId. */
  agentId: string;
  /** Scheduler stop and the monitor wall deadline, already combined by its owner. */
  signal: AbortSignal;
  /** Absolute wall clock fence retained for diagnostics and late-start checks. */
  deadlineAt: number;
  maxCompletedTurns: number;
  maxTokens: number;
  /** Arms the private monitor observer before an engine can start this Task. */
  onSessionReserved?: (input: { taskId: string; sessionId: string }) => void;
  /** Accepted readiness/capacity; runs immediately before the provider start. */
  beforeProviderStart?: (sessionId: string) => void;
  /** Removes an observer whose Task dispatch never acquired a session. */
  onSessionAbandoned?: (sessionId: string) => void;
}>;

export type DispatchIntent = TaskDispatchInput & {
  /** Who hands the Task to its agent, for the record of its changes. */
  readonly author?: ChangeAuthor;
  /**
   * #2436: the caller's authority to start this Task's session at full
   * access (`runtimeConfig.modelOptions.approvalMode: 'never'`). Required so
   * that every caller, present and future, states it; `null` for a caller
   * acting without a request that may grant it. Enforced by `dispatch`.
   * #2493: also carried to the session start, which runs `host` only with
   * it, so an Agent or Station default of `never` stays confined otherwise.
   */
  readonly fullAccessGrant: FullAccessGrant | null;
  /**
   * The principal the dispatched session belongs to, recorded as its owner.
   * Required so every caller states it: a request passes its own principal,
   * and a caller acting without a request (a monitor, the acceptance
   * harness) passes the local operator. A session with no recorded owner is
   * readable by no caller.
   */
  readonly ownerUserId: string;
  /**
   * Whether the session acts for `ownerUserId` (see `SessionOwnerStamp`): an
   * unverified agent's or an external sender's dispatch passes
   * `unattributed-agent`, so the session stays readable by the owner's
   * account but acts for no one.
   */
  readonly ownerAttribution?: StartOwnerAttribution;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly monitor?: MonitorTaskDispatchIntent;
  /**
   * #5869: set by the Automation runtime alone, for a rule in steps whose
   * Agent runs on Station's own engine. The Session starts on the engine
   * adapter that answers from the Agent's saved model provider, with the
   * model resolved against that provider, and with no model options. Every
   * other part of the start (the Agent, its Project, its directory, the
   * Session's binding) is what the Agent's own resolution answered. No
   * route accepts this field.
   */
  readonly steppedAutomationStart?: {
    readonly provider: EngineId;
    readonly modelId: string;
  };
  /** Exact standing Task incarnation admitted by the Automation runtime. */
  readonly recurringAutomationTask?: {
    createdAt: string;
    sessionId?: string;
    authorize: (sessionIds: string[]) => boolean;
  };
};

/** A total outcome; legacy callers map non-dispatched outcomes at their boundary. */
export type DispatchOutcome =
  | { kind: 'dispatched'; result: TaskDispatchResult }
  | { kind: 'not-found' | 'contended' | 'terminal'; reason: string }
  | { kind: 'failed'; reason: string; worktreeRefusal?: TaskWorktreeRefusal }
  | {
      kind: 'forbidden';
      code: typeof APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE;
      reason: string;
    }
  | { kind: 'indeterminate'; reason: string; sessionId?: string }
  | { kind: 'aborted'; reason: string; retryable: true }
  | { kind: 'unavailable'; reason: string; retryable: boolean };

/**
 * The Interface serializes one dispatch transaction. An unavailable remote
 * Adapter is discovered before claim acquisition and is retryable without a
 * durable reservation or external claim. A possible remote start is instead
 * terminally indeterminate until graph reconciliation confirms it.
 */
export interface TaskDispatcher {
  // A property, so that a caller's intent is compared strictly.
  readonly dispatch: (
    taskId: string,
    intent: DispatchIntent,
  ) => Promise<DispatchOutcome>;
}

/** The dispatcher as the product sees it: a start changes the Task, so it says who does it. */
export interface AuthoredTaskDispatcher {
  readonly dispatch: (
    taskId: string,
    intent: DispatchIntent & { readonly author: ChangeAuthor },
  ) => Promise<DispatchOutcome>;
}

/** Opaque durable reservation passed only among Dispatcher collaborators. */
export interface TaskDispatchReservation {
  readonly task: TaskRecord;
  readonly sessionId: string;
  readonly provider: EngineId;
  readonly sourceSurface: string;
  readonly modelId: string | undefined;
}

export interface TaskDispatchAssociation {
  readonly session: ProviderSession;
  readonly outcome: TaskDispatchRecord['outcome'];
  readonly claim: TaskAssignmentClaimSummary | undefined;
  /** Epic #4003: when the start read the Task's linked work item; recorded
   * as `TaskRecord.workItemObservedAt` with this association. */
  readonly workItemObservedAt?: string;
}

/**
 * Private behavioral Adapter. It owns graph authority and atomic transitions;
 * it does not expose a raw store or arbitrary mutation callbacks.
 */
export interface TaskDispatchGraphState {
  // Every member returns a Promise since archive#2646: the graph's durable
  // transitions take a cross-process file lock, and that acquisition is now
  // awaited rather than busy-waited so a contended dispatch yields the event
  // loop instead of freezing the listener. Sibling seams (`TaskDispatchClaims`,
  // `TaskDispatchRemoteSessions`) were already Promise-based; every consumer
  // reaches these through the already-async `dispatch`.
  reserve(
    taskId: string,
    intent: DispatchIntent,
    /** #4005: the Agent `prepare` resolved; its engine is the start's provider. */
    agentStart?: TaskDispatchAgentStart,
  ): Promise<
    | { kind: 'reserved'; reservation: TaskDispatchReservation }
    | { kind: 'not-found' | 'contended' | 'terminal'; reason: string }
  >;
  markProviderStarting(reservation: TaskDispatchReservation): Promise<void>;
  associate(
    reservation: TaskDispatchReservation,
    intent: DispatchIntent,
    association: TaskDispatchAssociation,
  ): Promise<TaskDispatchResult>;
  markIndeterminate(reservation: TaskDispatchReservation): Promise<void>;
  /** Restoring retryability is itself durable truth, never best effort. */
  releaseReservation(
    reservation: TaskDispatchReservation,
  ): Promise<{ kind: 'released' } | { kind: 'indeterminate'; reason: string }>;
}

/** Assignment-provider ownership and its compensating release are one seam. */
export interface TaskDispatchClaims {
  /**
   * The claim Adapter must observe `signal` before beginning external work.
   * If cancellation wins after a claim has begun, its late settlement is
   * ownership-unknown; the Dispatcher records an indeterminate reservation
   * instead of returning a retryable outcome.
   */
  claim(
    reservation: TaskDispatchReservation,
    signal: AbortSignal | undefined,
  ): Promise<TaskAssignmentClaimSummary | undefined>;
  compensate(
    reservation: TaskDispatchReservation,
    cause: unknown,
  ): Promise<{ kind: 'released' } | { kind: 'indeterminate'; reason: string }>;
}

/**
 * #4005: the Agent an engine-started Task Session runs as, resolved before
 * any provider effect. `metadata` is the server-derived Environment + Agent
 * binding (and Project workspace) the start records, the same fields a
 * foreground `/chat` start records, so the Session can take turns.
 */
export interface TaskDispatchAgentStart {
  readonly agentId: string;
  readonly provider: EngineId;
  readonly modelId?: string;
  readonly modelOptions?: Readonly<Record<string, unknown>>;
  /**
   * The directory the Session starts in. #4507: for a worktree-isolated
   * Project the resolver answers the Project directory, and `prepare`
   * replaces it with the Task's worktree path once that is provisioned.
   */
  readonly cwd: string;
  readonly environmentId: string;
  /** #4507: the Project's resolved isolation; absent means `shared`. */
  readonly workspaceIsolation?: WorkspaceIsolationConfig;
  /**
   * #4507: the Task-owned worktree `prepare` provisioned (or reused) before
   * the reservation; `cwd` is its path. Absent for a `shared` Project.
   */
  readonly worktree?: WorktreeSessionMetadata;
  readonly metadata: Readonly<Record<string, unknown>>;
}

/** Provider selection, task-slug policy and session creation form one seam. */
export interface TaskDispatchRemoteSessions {
  /** Readiness is an Adapter fact, not a caller-visible bootstrap ordering rule. */
  readiness(
    reservation: TaskDispatchReservation,
  ):
    | { kind: 'ready' }
    | { kind: 'unavailable'; reason: string; retryable: boolean };
  /** Whether a thrown start can have created an unobservable remote session. */
  mayHaveStarted(reservation: TaskDispatchReservation): boolean;
  /**
   * #4005: resolves the Agent the dispatch runs as, before the reservation,
   * any claim or any provider effect. A refusal is definite and nothing is
   * written. `agentStart` is absent for a seeded (`task-dispatch`) dispatch.
   */
  prepare?(
    taskId: string,
    intent: DispatchIntent,
  ): Promise<
    | { kind: 'ready'; agentStart?: TaskDispatchAgentStart }
    | { kind: 'refused'; reason: string; worktreeRefusal?: TaskWorktreeRefusal }
    | { kind: 'unavailable'; reason: string }
  >;
  startOrSeed(
    reservation: TaskDispatchReservation,
    intent: DispatchIntent,
    admission?: SessionStartBoundaryClaim,
    agentStart?: TaskDispatchAgentStart,
  ): Promise<{
    session: ProviderSession;
    outcome: TaskDispatchRecord['outcome'];
    /** Set only when the start observed the Task's linked work item. */
    workItemObservedAt?: string;
  }>;
}

export interface TaskDispatchExecutionAuthority {
  claim(
    reservation: TaskDispatchReservation,
  ): Promise<
    | { kind: 'owner'; claim: TaskDispatchBoundaryClaim }
    | { kind: 'busy' | 'unavailable' }
  >;
}

export interface TaskDispatchTelemetry {
  succeeded(
    reservation: TaskDispatchReservation,
    result: TaskDispatchResult,
    startedAt: number,
  ): void;
  failed(
    reservation: TaskDispatchReservation,
    startedAt: number,
    blocked: boolean,
  ): void;
}

/**
 * Server-internal publication after the graph has durably associated the
 * exact Task and provider Session. It is observational: publication can never
 * change the already-successful dispatch result.
 */
export interface TaskDispatchLiveWorkPublisher {
  /** Durable outbox checkpoint before publication is observed as attempted. */
  prepareAgentStarted?(result: TaskDispatchResult): Promise<void> | void;
  publishAgentStarted(result: TaskDispatchResult): Promise<void> | void;
}

class TaskDispatcherImplementation implements TaskDispatcher {
  constructor(
    private readonly graph: TaskDispatchGraphState,
    private readonly claims: TaskDispatchClaims,
    private readonly remoteSessions: TaskDispatchRemoteSessions,
    private readonly telemetry: TaskDispatchTelemetry,
    private readonly liveWorkPublisher?: TaskDispatchLiveWorkPublisher,
    private readonly execution?: TaskDispatchExecutionAuthority,
  ) {}

  async dispatch(
    taskId: string,
    intent: DispatchIntent,
  ): Promise<DispatchOutcome> {
    const startedAt = performance.now();
    // #2436: full access needs the caller's grant. Checked before anything
    // is reserved, so a refusal leaves the Task exactly as it was.
    // #2569: an ACP agent's own full-access mode is the same request.
    const options = intent.runtimeConfig?.modelOptions;
    if (
      (options?.approvalMode === 'never' ||
        isKnownFullAccessAcpModeId(options?.mode)) &&
      !isFullAccessGrant(intent.fullAccessGrant)
    ) {
      return {
        kind: 'forbidden',
        code: APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE,
        reason: 'This caller may not start a session with full access.',
      };
    }
    if (
      intent.monitor &&
      (!intent.agentId || intent.agentId !== intent.monitor.agentId)
    ) {
      return {
        kind: 'failed',
        reason:
          'Monitor Task Agent must exactly match the dispatched Task Agent',
      };
    }
    const signal = dispatchSignal(intent);
    const cancelled = dispatchCancelledReason(signal, intent.timeoutMs);
    if (cancelled)
      return { kind: 'aborted', reason: cancelled, retryable: true };
    // #4005: the Agent is resolved before anything durable is written, inside
    // the dispatch deadline. A refusal or a timeout here leaves the Task
    // exactly as it was, with no reservation to release.
    let prepared:
      | Awaited<ReturnType<NonNullable<TaskDispatchRemoteSessions['prepare']>>>
      | undefined;
    try {
      prepared = this.remoteSessions.prepare
        ? await awaitDispatchPhase(
            this.remoteSessions.prepare(
              taskId,
              signal ? { ...intent, signal } : intent,
            ),
            signal,
            intent.timeoutMs,
          )
        : undefined;
    } catch (error) {
      if (error instanceof DispatchInterruptedError)
        return { kind: 'aborted', reason: error.message, retryable: true };
      prepared = { kind: 'refused', reason: errorMessage(error) };
    }
    if (prepared?.kind === 'refused') return { ...prepared, kind: 'failed' };
    if (prepared?.kind === 'unavailable')
      return { kind: 'unavailable', reason: prepared.reason, retryable: true };
    const agentStart = prepared?.agentStart;
    let admission: Awaited<ReturnType<TaskDispatchGraphState['reserve']>>;
    try {
      admission = await this.graph.reserve(taskId, intent, agentStart);
    } catch (error) {
      return { kind: 'failed', reason: errorMessage(error) };
    }
    if (admission.kind !== 'reserved') return admission;

    const { reservation } = admission;
    try {
      intent.monitor?.onSessionReserved?.({
        taskId: reservation.task.id,
        sessionId: reservation.sessionId,
      });
    } catch (error) {
      const cleanup = await this.releaseReservation(reservation);
      this.reportFailure(reservation, startedAt, false);
      return cleanup.kind === 'indeterminate'
        ? cleanup
        : { kind: 'failed', reason: errorMessage(error) };
    }
    const claimRequiresExternal = reservation.task.workItemRef?.includes(':');
    let claimResult: TaskAssignmentClaimSummary | undefined;
    let claimAttempted = false;
    let blocked = false;
    let providerStartAttempted = false;
    let execution: TaskDispatchBoundaryClaim | undefined;
    let effectsBegan = false;
    let executionHandled = false;
    const finishExecution = (known: boolean) => {
      if (!execution) return;
      const outcome = known
        ? effectsBegan
          ? execution.settled()
          : execution.notInvoked()
        : execution.indeterminate(new Date().toISOString());
      executionHandled = outcome.kind === 'applied';
    };
    try {
      const readiness = this.remoteSessions.readiness(reservation);
      if (readiness.kind === 'unavailable') {
        const cleanup = await this.releaseReservation(reservation);
        this.reportFailure(reservation, startedAt, false);
        if (cleanup.kind === 'indeterminate') {
          return cleanup;
        }
        return readiness;
      }
      const cancelled = dispatchCancelledReason(signal, intent.timeoutMs);
      if (cancelled) {
        const cleanup = await this.releaseReservation(reservation);
        this.reportFailure(reservation, startedAt, false);
        return cleanup.kind === 'indeterminate'
          ? cleanup
          : { kind: 'aborted', reason: cancelled, retryable: true };
      }
      if (this.execution) {
        const admitted = await this.execution.claim(reservation);
        if (admitted.kind !== 'owner')
          throw new Error('Room dispatch admission is unavailable.');
        execution = admitted.claim;
        if (execution.beginEffects(new Date().toISOString()).kind !== 'applied')
          throw new Error('Room dispatch admission could not be recorded.');
        effectsBegan = true;
      }
      await this.graph.markProviderStarting(reservation);
      claimAttempted = true;
      claimResult = await awaitDispatchPhase(
        this.claims.claim(reservation, signal),
        signal,
        intent.timeoutMs,
      );
      if (claimResult?.outcome === 'blocked') {
        blocked = true;
        throw new Error(
          claimResult.kind === 'conflict'
            ? `Task is claimed by another actor: ${claimResult.reason}`
            : `Task dispatch blocked: assignment claim status is indeterminate (${claimResult.reason})`,
        );
      }
      const afterClaimCancellation = dispatchCancelledReason(
        signal,
        intent.timeoutMs,
      );
      if (afterClaimCancellation) {
        throw new DispatchInterruptedError(afterClaimCancellation);
      }
      providerStartAttempted = this.remoteSessions.mayHaveStarted(reservation);
      const remote = await awaitDispatchPhase(
        this.remoteSessions.startOrSeed(
          reservation,
          intent,
          execution?.sessionStart,
          agentStart,
        ),
        signal,
        intent.timeoutMs,
      );
      const result = await this.graph.associate(reservation, intent, {
        session: remote.session,
        outcome: remote.outcome,
        ...(remote.workItemObservedAt
          ? { workItemObservedAt: remote.workItemObservedAt }
          : {}),
        claim: claimResult,
      });
      let publicationPrepared = false;
      try {
        await this.liveWorkPublisher?.prepareAgentStarted?.(result);
        publicationPrepared = true;
        await this.liveWorkPublisher?.publishAgentStarted(result);
      } catch {
        // The remote session and graph association are durable already.
      }
      finishExecution(publicationPrepared);
      this.reportSuccess(reservation, result, startedAt);
      return { kind: 'dispatched', result };
    } catch (error) {
      const interrupted = error instanceof DispatchInterruptedError;
      const startRefused = error instanceof TaskDispatchStartRefusedError;
      const indeterminate =
        (providerStartAttempted && !startRefused) ||
        (claimRequiresExternal && claimAttempted && !claimResult);
      // Once provider start was attempted, the monitor must retain its
      // observer: the remote session can still publish the Task's canonical
      // first turn after this local caller returns indeterminate.
      if (!indeterminate)
        intent.monitor?.onSessionAbandoned?.(reservation.sessionId);
      if (indeterminate) {
        await this.markIndeterminate(reservation);
      } else if (claimResult?.outcome === 'claimed') {
        const compensation = await this.claims.compensate(reservation, error);
        if (compensation.kind === 'indeterminate') {
          await this.markIndeterminate(reservation);
          this.reportFailure(reservation, startedAt, blocked);
          return {
            kind: 'indeterminate',
            reason: compensation.reason,
          };
        }
      }
      const cleanup = indeterminate
        ? undefined
        : await this.releaseReservation(reservation);
      this.reportFailure(reservation, startedAt, blocked);
      finishExecution(!indeterminate && cleanup?.kind !== 'indeterminate');
      if (cleanup?.kind === 'indeterminate') return cleanup;
      if (indeterminate) {
        return {
          kind: 'indeterminate',
          reason: errorMessage(error),
          ...(providerStartAttempted
            ? { sessionId: reservation.sessionId }
            : {}),
        };
      }
      if (interrupted) {
        return {
          kind: 'aborted',
          reason: errorMessage(error),
          retryable: true,
        };
      }
      if (startRefused && error.code === RESOURCE_ENGINE_START_CAPACITY_CODE)
        return {
          kind: 'unavailable',
          reason: errorMessage(error),
          retryable: true,
        };
      if (blocked) return { kind: 'contended', reason: errorMessage(error) };
      return {
        kind: 'failed',
        reason: errorMessage(error),
        ...(startRefused && error.worktreeRefusal
          ? { worktreeRefusal: error.worktreeRefusal }
          : {}),
      };
    } finally {
      if (execution && !executionHandled) finishExecution(false);
    }
  }

  /** Telemetry is observational; an observer cannot alter a durable outcome. */
  private reportSuccess(
    reservation: TaskDispatchReservation,
    result: TaskDispatchResult,
    startedAt: number,
  ): void {
    try {
      this.telemetry.succeeded(reservation, result, startedAt);
    } catch {
      // The durable association already succeeded.
    }
  }

  private reportFailure(
    reservation: TaskDispatchReservation,
    startedAt: number,
    blocked: boolean,
  ): void {
    try {
      this.telemetry.failed(reservation, startedAt, blocked);
    } catch {
      // The caller receives the total outcome even when observation fails.
    }
  }

  // `await` sits INSIDE the try on purpose: the graph transition is a promise
  // since archive#2646, and returning it unawaited would route a rejection past this
  // catch and out as an unhandled rejection instead of the indeterminate
  // outcome the caller is entitled to.
  private async markIndeterminate(
    reservation: TaskDispatchReservation,
  ): Promise<void> {
    try {
      await this.graph.markIndeterminate(reservation);
    } catch {
      // A graph storage failure is already indeterminate; never misreport it.
    }
  }

  private async releaseReservation(
    reservation: TaskDispatchReservation,
  ): Promise<{ kind: 'released' } | { kind: 'indeterminate'; reason: string }> {
    try {
      // Awaited inside the try for the same reason as markIndeterminate: a
      // rejected restoration must surface as 'indeterminate', not escape.
      return await this.graph.releaseReservation(reservation);
    } catch (error) {
      // A failed restoration is indeterminate from the caller's perspective.
      await this.markIndeterminate(reservation);
      return { kind: 'indeterminate', reason: errorMessage(error) };
    }
  }
}

/**
 * #4005: the session service refused the start before any provider effect
 * (its receipt is `rejected`: a model that cannot launch, a cwd refusal, an
 * unresolvable Agent, engine capacity). Nothing was started, so the Dispatcher
 * restores the Task instead of recording an indeterminate start.
 */
export class TaskDispatchStartRefusedError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly worktreeRefusal?: TaskWorktreeRefusal,
  ) {
    super(message);
    this.name = 'TaskDispatchStartRefusedError';
  }
}

class DispatchInterruptedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DispatchInterruptedError';
  }
}

function dispatchSignal(intent: DispatchIntent): AbortSignal | undefined {
  const signals: AbortSignal[] = [];
  if (intent.signal) signals.push(intent.signal);
  if (intent.monitor) {
    signals.push(intent.monitor.signal);
    const remaining = intent.monitor.deadlineAt - Date.now();
    signals.push(
      remaining <= 0
        ? AbortSignal.abort(
            new DOMException('Monitor task deadline exceeded', 'TimeoutError'),
          )
        : AbortSignal.timeout(remaining),
    );
  }
  if (intent.timeoutMs === undefined)
    return signals.length === 0
      ? undefined
      : signals.length === 1
        ? signals[0]
        : AbortSignal.any(signals);
  if (!Number.isFinite(intent.timeoutMs) || intent.timeoutMs <= 0) {
    return AbortSignal.abort(
      new DOMException('Task dispatch timed out', 'TimeoutError'),
    );
  }
  signals.push(AbortSignal.timeout(intent.timeoutMs));
  return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
}

function dispatchCancelledReason(
  signal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): string | undefined {
  if (!signal?.aborted) return undefined;
  const reason = signal.reason;
  if (
    timeoutMs !== undefined &&
    reason instanceof Error &&
    reason.name === 'TimeoutError'
  ) {
    return 'Task dispatch timed out';
  }
  if (reason instanceof Error && reason.name === 'AbortError') {
    return 'Task dispatch aborted';
  }
  return reason instanceof Error && reason.message
    ? `Task dispatch aborted: ${reason.message}`
    : 'Task dispatch aborted';
}

async function awaitDispatchPhase<T>(
  pending: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): Promise<T> {
  const interrupted = dispatchCancelledReason(signal, timeoutMs);
  if (interrupted) throw new DispatchInterruptedError(interrupted);
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        new DispatchInterruptedError(
          dispatchCancelledReason(signal, timeoutMs) ?? 'Task dispatch aborted',
        ),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void pending.then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export function createTaskDispatcher(
  graph: TaskDispatchGraphState,
  claims: TaskDispatchClaims,
  remoteSessions: TaskDispatchRemoteSessions,
  telemetry: TaskDispatchTelemetry,
  liveWorkPublisher?: TaskDispatchLiveWorkPublisher,
  execution?: TaskDispatchExecutionAuthority,
): TaskDispatcher {
  return new TaskDispatcherImplementation(
    graph,
    claims,
    remoteSessions,
    telemetry,
    liveWorkPublisher,
    execution,
  );
}
