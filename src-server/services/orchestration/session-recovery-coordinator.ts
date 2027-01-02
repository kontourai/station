import type {
  RecoveryClaim,
  RecoveryTransition,
} from '@kontourai/monument/recovery';
import { ORCHESTRATION_SHUTDOWN_EXIT_REASON } from '@kontourai/monument/session-boundary';
import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import type {
  ConnectionRecoveryDecision,
  ConnectionRecoveryIntent,
  ConnectionRecoveryOutcome,
  ConnectionRecoveryOutcomeReason,
  ConnectionRecoveryProjection,
  RecoveryAdmissionRefusalReason,
} from '@kontourai/station-contracts/connection-recovery';
import {
  type CanonicalRuntimeEvent,
  type EngineStartAdmissionIntent,
  isDeferredRetriableTurnError,
  isProviderTriggeredTurn,
  type TurnDispatchOrigin,
  type TurnStartedEvent,
  turnDispatchOrigin,
  turnResourceAdmissionIntent,
} from '@kontourai/station-contracts/runtime-events';
import type { ProviderAdapterShape } from '../../providers/adapter-shape.js';
import { dispatchableChatAttachments } from '../../providers/sessions/chat-attachments.js';
import {
  attachmentReplayRefusals,
  connectionRecoveryOutcomes,
  recoveryAdmissionRefused,
} from '../../telemetry/metrics.js';
import type { ClassifiedConnectionFailure } from '../connections/connection-recovery-policy.js';
import {
  classifyConnectionFailure,
  decideConnectionRecovery,
  MAX_RECOVERY_HORIZON_MS,
  resolveRecoveryDueAt,
} from '../connections/connection-recovery-policy.js';
import type { AccessState } from '../ssh/environment-security-service.js';
import { type CredentialRecoveryModule } from './credential-recovery-module.js';
import type { EventStore } from './event-store.js';
import type { RecoveryDispatchAdapter } from './recovery-dispatch-adapter.js';
import type { RecoveryLedger } from './recovery-ledger-binding.js';
import type {
  UsageLimitResumeChoice,
  UsageLimitResumeChoices,
} from './usage-limit-resume-choices.js';

/**
 * A recorded turn start everything of which can be sent again: it has the
 * prompt a send carried (see `replayableSource`).
 */
type ReplayableTurnStart = TurnStartedEvent & {
  prompt: string;
  ambientContext?: string;
};

/**
 * #3157: what a user action on a waiting usage-limit stop did. `not-waiting`
 * means there was nothing left to act on (settled, claimed, or never armed), and
 * the caller should re-read the projection. `resumed` means the dispatch started
 * (a provider refusal after that shows in the projection); `failed` means it
 * could not be sent at all.
 */
export type UsageLimitRecoveryActionResult =
  | { kind: 'resumed' }
  | { kind: 'failed' }
  | { kind: 'canceled' }
  | { kind: 'retired'; reason: ConnectionRecoveryOutcomeReason }
  /** A person chose, for this stop, what happens at its reset. */
  | { kind: 'chosen'; choice: UsageLimitResumeChoice }
  /**
   * "Continue on <label>" did not switch: the profile no longer qualifies,
   * or credential recovery is paused. The stop keeps waiting as it was.
   */
  | { kind: 'not-switched' }
  | { kind: 'not-waiting' };

/**
 * #3157: the shortest wait a refused replay may re-arm for. A refusal that
 * names a reset under a minute away is the provider disagreeing with itself,
 * not a limit worth waiting out; ending the intent as failed keeps the user's
 * next message the way forward. A minute also bounds an unattended
 * resume-refuse-resume cycle to one dispatch per minute at the very worst.
 */
const REARM_MIN_WAIT_MS = 60_000;

/**
 * #3157: how many times in a row a refused replay may re-arm for a later
 * reset before the intent just ends failed. A user turn resets the count. It
 * is process-local: a restart forgets it, which can only allow a few more.
 */
const MAX_CONSECUTIVE_REARMS = 3;

const DEFAULT_MAX_ATTEMPTS = 1;
/**
 * How long shutdown waits for work already under way. It ends at once, but a
 * busy computer can take a while over it. Work that never ends must still
 * leave the rest of a shutdown time: `station stop` kills after 5 s.
 */
export const RECOVERY_SHUTDOWN_SETTLEMENT_MS = 3_000;
const CANCELLATION_RETRY_MS = 100;

/**
 * #3563: when a timer fires and the per-intent source-terminal fence cannot
 * be read, the dispatch waits this long and asks again, for as long as it
 * takes. It never dispatches on an unread fence and never gives up.
 */
const SOURCE_TERMINAL_FENCE_RETRY_MS = 60_000;
const ADMISSION_RETRY_MIN_MS = 60_000;
const ADMISSION_RETRY_MAX_MS = 10 * 60_000;

/**
 * Small recovery owner for the orchestration event seam. It schedules only
 * durable intents, while provider work is delegated to one composed Adapter.
 * It is not a general scheduler or credential recovery implementation.
 */
export class SessionRecoveryCoordinator {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly cancellationRetryTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private stopping = false;
  private resetQueue = Promise.resolve();
  private readonly inFlight = new Set<Promise<void>>();
  private readonly lifecycleByFingerprint = new Map<string, Promise<void>>();
  private readonly dispatchControllers = new Map<string, AbortController>();
  private readonly rearmsByThread = new Map<string, number>();
  private readonly activeByThread = new Map<string, string>();
  private readonly ledger: RecoveryLedger;
  private readonly completingFingerprints = new Set<string>();
  /** First cancellation CAS is carried into serialized cleanup exactly once. */
  private readonly cancellationResults = new Map<string, RecoveryTransition>();
  private credentialRecovery?: CredentialRecoveryModule;
  private disposed = false;
  private dueScanRetry?: ReturnType<typeof setTimeout>;
  private admissionRetry?: { delayMs: number; retryAt: string };
  /**
   * Stops whose session was quarantined but whose retirement could not be
   * written: still recorded as waiting, so a click must not say so.
   */
  private readonly unretiredSessionEnds = new Set<string>();

  constructor(
    private readonly options: {
      eventStore: EventStore;
      adapterForProvider: (
        provider: string,
      ) => ProviderAdapterShape | undefined;
      recoveryDispatchAdapter: RecoveryDispatchAdapter;
      recoveryLedger?: RecoveryLedger;
      credentialRecovery?: CredentialRecoveryModule;
      isCredentialRestarting?: (threadId: string) => boolean;
      onOutcome?: (input: {
        failureKind: ConnectionRecoveryIntent['failureKind'];
        decision: ConnectionRecoveryIntent['decision'];
        outcome: ConnectionRecoveryOutcome;
      }) => void;
      now?: () => Date;
      /**
       * Optional so no existing caller needs new plumbing (the correlation
       * -bindings convention). Its only use is naming WHY a replay was
       * refused: the durable ledger row records `failed` with no reason
       * column, so without this a user's failed recovery is a mystery.
       */
      logger?: {
        warn: (message: string, meta?: Record<string, unknown>) => void;
      };
      /**
       * #3157: whether a usage-limit stop may be resumed without the user —
       * the `usageLimitAutoResume` setting. Applied only when the resume is
       * due (and so again after a restart), so turning it on or off while a
       * resume waits decides that resume. Gates only usage-limit intents:
       * ordinary timed recovery and credential-profile failover are not
       * gated. Absent means allowed; the production wiring always supplies
       * it.
       */
      autoResume?: () => boolean | Promise<boolean>;
      /** Startup can restore timers before the configured Agents are available. */
      usageLimitResumeReady?: Promise<void>;
      /**
       * A person's choice on one stop ("Resume at <reset>" / "Don't
       * resume"), which decides it instead of `autoResume`. Absent: the
       * setting decides every stop, as before.
       */
      resumeChoices?: UsageLimitResumeChoices;
      /** Whether whoever this chat is for may still start something here. */
      accessState?: (threadId: string) => AccessState;
    },
  ) {
    this.credentialRecovery = options.credentialRecovery;
    this.ledger =
      options.recoveryLedger ?? options.eventStore.createRecoveryLedger();
  }

  latestProjection(threadId: string): ConnectionRecoveryProjection | undefined {
    const projection = this.ledger.latestProjection(threadId);
    const reason = this.credentialRecovery?.admission();
    return projection?.outcome === 'armed' && reason
      ? {
          ...projection,
          admission: {
            state: 'blocked',
            reason,
            ...(this.admissionRetry
              ? { retryAt: this.admissionRetry.retryAt }
              : {}),
          },
        }
      : projection;
  }

  observe(event: CanonicalRuntimeEvent): void {
    // `dispose()` publishes this gate before its first await. Runtime event
    // consumption can still be re-entrant while shutdown persists its durable
    // cancellation fence; admitting a fresh arm in that interval would leave
    // a dispatchable recovery behind after this Module has stopped owning it.
    if (this.stopping || this.disposed) return;
    if (event.method === 'runtime.error') this.observeRuntimeError(event);
    else if (event.method === 'turn.started') this.observeTurnStarted(event);
    else if (event.method === 'turn.completed')
      this.observeTurnCompleted(event.threadId, event.turnId);
    else if (event.method === 'turn.aborted')
      this.observeTurnAborted(event.threadId, event.turnId);
    else if (event.method === 'session.exited')
      this.observeSessionExited(event.threadId);
  }

  /** Rebuild timers after normal provider-session reconstruction. */
  reconcile(): void {
    // The source terminal is durable even if the original cancellation CAS
    // returned unavailable. Repair it before deriving timers, so restart can
    // never re-dispatch a recovery that the source already ended.
    const repair = this.ledger.cancelSourceTerminated(this.now().toISOString());
    // CredentialRecoveryModule is the only owner that can turn a prepared
    // profile attempt into candidate-profile compensation.  This coordinator
    // may settle ordinary recovery only; otherwise it would erase the
    // credential identity before its owner can make it safe.
    this.reconcileDueClaims();
    // #3563: the bulk repair is defence in depth. Each timer re-checks the
    // same rule for its own intent before it can dispatch, so a failed
    // repair only needs to be said, not to pause every recovery.
    if (repair.kind === 'unavailable' || repair.kind === 'invalid') {
      this.options.logger?.warn(
        'Recovery source-terminal repair is unavailable at startup; each recovery is checked when its timer fires',
        { result: repair.kind },
      );
    }
    for (const intent of this.ledger.pending()) {
      if (intent.outcome !== 'armed' || !intent.dueAt) continue;
      // The owner may take longer to answer than a due time stays valid.
      if (this.accessWaits(intent)) this.scheduleAccessLook(intent.fingerprint);
      else {
        // The horizon bounds provider advice when arming, not time spent offline.
        const due =
          this.isWaitingForReset(intent) &&
          Date.parse(intent.dueAt) <= this.now().getTime()
            ? this.now().toISOString()
            : intent.dueAt;
        this.schedule(intent.fingerprint, due);
      }
    }
    void this.credentialRecovery?.reconcile();
  }

  private reconcileDueClaims(): void {
    if (this.stopping || this.disposed) return;
    const unsettled = this.ledger.reconcilePrepared(
      this.now().toISOString(),
      'due',
    );
    for (const intent of unsettled.obligations ?? [])
      this.recordIntentOutcome(intent, 'indeterminate');
    if (unsettled.kind === 'available') return;
    if (this.dueScanRetry) return;
    this.dueScanRetry = setTimeout(() => {
      this.dueScanRetry = undefined;
      this.reconcileDueClaims();
    }, SOURCE_TERMINAL_FENCE_RETRY_MS);
    this.dueScanRetry.unref();
  }

  /**
   * #3563: the fire-time half of the source-terminal rule. Returns true when
   * this timer may go on to claim. A canceled intent stops here; an unread
   * fence re-arms the timer and asks again later.
   */
  private passesSourceTerminalFence(fingerprint: string): boolean {
    // `undefined` means the read itself failed; `null` means the intent is gone.
    let intent: ReturnType<RecoveryLedger['find']> | undefined;
    let fenced: RecoveryTransition;
    try {
      intent = this.ledger.find(fingerprint);
      fenced = this.ledger.cancelIfSourceTerminated(
        fingerprint,
        this.now().toISOString(),
      );
    } catch {
      fenced = { kind: 'unavailable' };
    }
    if (fenced.kind === 'stale') return true;
    if (fenced.kind === 'applied') {
      if (intent) this.recordIntentOutcome(intent, 'canceled');
      return false;
    }
    // An unread intent is re-armed too: the claim is a compare-and-set, so a
    // timer for an intent that is no longer armed can never dispatch.
    if (intent === undefined || intent?.outcome === 'armed') {
      this.deferUnreadFence(fingerprint);
    }
    return false;
  }

  /**
   * #3563: a fire-time read that failed. The dispatch waits and asks again.
   * Never while stopping: shutdown owns every timer from that point. A store
   * closed without disposing this coordinator keeps re-arming every 60s;
   * production disposes first, and the timers are unref'd.
   */
  private deferUnreadFence(fingerprint: string): void {
    this.options.logger?.warn(
      'Recovery fire-time source-terminal check is unavailable; the dispatch waits and retries',
      { retryInMs: SOURCE_TERMINAL_FENCE_RETRY_MS },
    );
    if (this.stopping || this.disposed) return;
    this.schedule(
      fingerprint,
      new Date(
        this.now().getTime() + SOURCE_TERMINAL_FENCE_RETRY_MS,
      ).toISOString(),
    );
  }

  async dispose(): Promise<void> {
    if (this.dueScanRetry) clearTimeout(this.dueScanRetry);
    this.dueScanRetry = undefined;
    if (this.disposed) return;
    this.stopping = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    // Persist cancellation while this Module can still schedule its bounded
    // exact retry. Marking disposed first used to suppress that retry and
    // allowed an armed recovery to survive shutdown without an obligation.
    // #3157: an intent only waiting for its reset has nothing in flight to
    // stop. It outlives shutdown, and `reconcile` rebuilds its timer.
    const pending = this.ledger
      .pending()
      .filter((intent) => !this.isWaitingForReset(intent));
    // This write is independent of the normal cancellation CAS. It is the
    // durable restart fence if storage stays unavailable for the bounded
    // shutdown window. It skips waiting intents the same way.
    this.ledger.cancelShutdownRequested(this.now().toISOString());
    for (const intent of pending) {
      this.requestIntentCancellation(intent);
    }
    for (const controller of this.dispatchControllers.values())
      controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RECOVERY_SHUTDOWN_SETTLEMENT_MS);
    });
    await this.awaitInFlightSettlement(limit);
    this.disposed = true;
    for (const timer of this.cancellationRetryTimers.values())
      clearTimeout(timer);
    this.cancellationRetryTimers.clear();
    this.activeByThread.clear();
    this.completingFingerprints.clear();
    await this.awaitInFlightSettlement(limit);
    clearTimeout(timer);
    if (this.inFlight.size === 0) {
      this.lifecycleByFingerprint.clear();
    }
    const unsettled = this.ledger
      .pending()
      .filter(
        (intent) =>
          (intent.outcome === 'armed' || intent.outcome === 'resumed') &&
          !this.isWaitingForReset(intent),
      );
    if (unsettled.length > 0) {
      throw Object.assign(
        new Error(
          `Recovery shutdown left ${unsettled.length} cancellation obligations unsettled.`,
        ),
        { code: 'RECOVERY_SHUTDOWN_UNSETTLED', pending: unsettled.length },
      );
    }
  }

  private observeRuntimeError(
    event: Extract<CanonicalRuntimeEvent, { method: 'runtime.error' }>,
  ): void {
    // Recovery is strictly observational: malformed provider detail must
    // never escape into (and terminate) adapter event consumption.
    try {
      const resumed = this.findResumedIntent(event.threadId, event.turnId);
      if (!resumed) {
        this.armForRuntimeError(event);
        return;
      }
      if (this.completingFingerprints.has(resumed.fingerprint)) return;
      // #3157: a resume sent before the reset (the user's Resume now) can be
      // refused by the same limit. That is a new stop of the replayed turn, not
      // the end of the wait: settle the spent intent, then arm the replay's own
      // (its fingerprint names the replay turn) so the reset still resumes it.
      // The old one is settled first, so the new one is the Session's latest.
      const limitedAgain =
        resumed.usageLimit === true &&
        classifyConnectionFailure(event).usageLimit === true;
      this.enqueueLifecycle(resumed.fingerprint, async () => {
        await this.failIntent(resumed);
        if (!limitedAgain || this.disposed || this.stopping) return;
        const rearms = this.rearmsByThread.get(event.threadId) ?? 0;
        if (rearms >= MAX_CONSECUTIVE_REARMS) return;
        this.rearmsByThread.set(event.threadId, rearms + 1);
        try {
          this.armForRuntimeError(event, REARM_MIN_WAIT_MS);
        } catch {
          // Fail closed, as the rest of this observer does.
        }
      });
    } catch {
      // Fail closed: preserve the runtime event without a recovery action.
    }
  }

  private observeTurnStarted(event: TurnStartedEvent): void {
    try {
      const correlationId = event.metadata?.recoveryCorrelationId;
      if (typeof correlationId !== 'string') {
        this.rearmsByThread.delete(event.threadId);
        this.retireSupersededBy(event);
        return;
      }
      const intent = this.ledger.observe({
        recoveryCorrelationId: correlationId,
        turnId: event.turnId,
        now: this.now().toISOString(),
      });
      if (!intent || intent.threadId !== event.threadId) return;
    } catch {
      // Observability cannot terminate the provider event stream.
    }
  }

  private observeTurnCompleted(threadId: string, turnId: string): void {
    const intent = this.ledger
      .pending()
      .find(
        (candidate) =>
          candidate.threadId === threadId && candidate.resumedTurnId === turnId,
      );
    if (!intent) return;
    if (this.completingFingerprints.has(intent.fingerprint)) return;
    this.completingFingerprints.add(intent.fingerprint);
    this.enqueueLifecycle(intent.fingerprint, () =>
      this.completeRecoveredIntent(intent),
    );
  }

  private observeTurnAborted(threadId: string, turnId: string): void {
    const pending = this.ledger
      .pending()
      .filter(
        (intent) =>
          intent.threadId === threadId &&
          (intent.sourceTurnId === turnId || intent.resumedTurnId === turnId),
      );
    for (const intent of pending) {
      this.requestIntentCancellation(intent, turnId);
    }
  }

  private observeSessionExited(threadId: string): void {
    if (this.options.isCredentialRestarting?.(threadId)) return;
    const pending = this.ledger
      .pending()
      .filter((intent) => intent.threadId === threadId);
    for (const intent of pending) {
      this.requestIntentCancellation(intent, undefined, 'session-ended');
    }
  }

  /**
   * #3157: a newer turn anywhere in the limited conversation replaces the
   * one a waiting resume would send again. The resume is retired the moment
   * that turn starts, so the reason is visible before the reset. A steer on
   * the limited turn itself keeps its turn id and supersedes nothing.
   */
  private retireSupersededBy(event: TurnStartedEvent): void {
    // Left to the user too: a turn the user moved past must not be offered
    // for "Resume now".
    const waiting = [
      ...this.ledger.pending(),
      ...this.ledger.awaitingUser(),
    ].filter(
      (intent) =>
        intent.usageLimit === true &&
        (intent.outcome === 'armed' || intent.outcome === 'manual') &&
        intent.sourceTurnId !== event.turnId,
    );
    if (waiting.length === 0) return;
    const conversation = new Set(
      this.options.eventStore.conversationSessionIds(event.threadId),
    );
    for (const intent of waiting) {
      if (!conversation.has(intent.threadId)) continue;
      this.enqueueLifecycle(intent.fingerprint, async () => {
        this.retireWaiting(intent, 'canceled', 'superseded');
      });
    }
  }

  private armForRuntimeError(
    event: Extract<CanonicalRuntimeEvent, { method: 'runtime.error' }>,
    /**
     * #3157: arm only a wait that ends at least this long from now. A replay
     * refused again re-arms through here, and a reset that is already past
     * (a stale provider time, clock skew) classifies as `retry-now`, which
     * would send the replay again at once, forever.
     */
    minWaitMs?: number,
  ): void {
    const adapter = this.options.adapterForProvider(event.provider);
    const failure = classifyConnectionFailure(event);
    const decision = decideConnectionRecovery({
      capability: adapter?.metadata.recovery,
      failure,
      now: this.now(),
    });
    if (
      minWaitMs !== undefined &&
      !(
        decision.decision === 'wait-until-reset' &&
        decision.dueAt !== undefined &&
        Date.parse(decision.dueAt) - this.now().getTime() >= minWaitMs
      )
    )
      return;
    const source = this.findSourceTurn(event.threadId, event.turnId);
    if (!source) return;
    // #2324: a turn the engine opened on its own has no send to replay.
    // Arming for it would re-send whatever input its start carries — none —
    // as a brand-new user turn.
    if (this.isProviderTurn(event.threadId, source)) return;
    const intent = this.armRecovery(
      event,
      source,
      failure,
      decision,
      adapter?.metadata.recovery?.maxAttempts,
    );
    this.recordIntentOutcome(intent, intent.outcome);
    if (this.disposed) return;
    if (this.credentialRecovery) {
      this.enqueueLifecycle(intent.fingerprint, async () => {
        // An unreplayable source (no prompt, reclaimed attachment bytes)
        // keeps ordinary timing-based recovery, which fails it at replay.
        const handled = this.replayableSource(source)
          ? await this.tryProfileRecoveryOrSchedule(intent, source)
          : false;
        if (
          !handled &&
          !this.disposed &&
          intent.outcome === 'armed' &&
          intent.dueAt
        ) {
          this.schedule(intent.fingerprint, intent.dueAt);
        }
      });
    } else if (intent.outcome === 'armed' && intent.dueAt) {
      this.schedule(intent.fingerprint, intent.dueAt);
    }
  }

  private armRecovery(
    event: Extract<CanonicalRuntimeEvent, { method: 'runtime.error' }>,
    source: TurnStartedEvent,
    failure: ClassifiedConnectionFailure,
    decision: { decision: ConnectionRecoveryDecision; dueAt?: string },
    declaredMaxAttempts?: number,
  ): ConnectionRecoveryIntent {
    const now = this.now().toISOString();
    const dueAt =
      decision.dueAt ??
      (decision.decision === 'retry-now'
        ? resolveRecoveryDueAt(failure.timing, this.now())
        : undefined);
    // Station exposes no reconnect callback. Keep that decision visible but
    // terminal instead of leaving an unactionable intent armed forever.
    const decisionName = decision.decision;
    const terminalManual =
      decisionName === 'manual' || decisionName === 'reconnect';
    return this.ledger.arm({
      fingerprint: `${event.threadId}:${source.turnId}:${failure.kind}:${failure.scope}`,
      threadId: event.threadId,
      provider: event.provider,
      sourceEventId: source.eventId,
      sourceTurnId: source.turnId,
      failureKind: failure.kind,
      scope: failure.scope,
      decision: decisionName,
      ...(dueAt ? { dueAt } : {}),
      ...(failure.usageLimit ? { usageLimit: true as const } : {}),
      maxAttempts: Math.max(
        1,
        Math.min(3, declaredMaxAttempts ?? DEFAULT_MAX_ATTEMPTS),
      ),
      outcome:
        decisionName === 'unsupported'
          ? 'unsupported'
          : terminalManual
            ? 'manual'
            : 'armed',
      createdAt: now,
      updatedAt: now,
    });
  }

  private schedule(fingerprint: string, dueAt: string): void {
    if (this.disposed) return;
    this.clearTimer(fingerprint);
    const dueAtMs = Date.parse(dueAt);
    const rawDelay = dueAtMs - this.now().getTime();
    if (
      !Number.isSafeInteger(dueAtMs) ||
      rawDelay < -MAX_RECOVERY_HORIZON_MS ||
      rawDelay > MAX_RECOVERY_HORIZON_MS
    ) {
      return;
    }
    const delay = Math.max(0, rawDelay);
    const timer = setTimeout(() => {
      this.timers.delete(fingerprint);
      if (!this.disposed) this.trackClaimAndResume(fingerprint);
    }, delay);
    timer.unref?.();
    this.timers.set(fingerprint, timer);
  }

  private async claimAndResume(
    fingerprint: string,
    autoResumeAllowed = true,
    onDispatch?: (sent: Promise<void>) => void,
  ): Promise<void> {
    if (this.stopping || this.disposed) return;
    if (!this.passesSourceTerminalFence(fingerprint)) return;
    const due = this.ledger.find(fingerprint);
    if (due?.outcome === 'armed' && this.accessWaits(due)) {
      // Nobody can say yet, so nothing is sent and nothing is closed either.
      this.scheduleAccessLook(fingerprint);
      return;
    }
    // A reconstructed due intent still gets the same credential-recovery
    // Module before ordinary replay. Its durable claim remains the authority.
    if (this.credentialRecovery) {
      const pending = this.ledger.find(fingerprint);
      const source = pending ? this.findSourceEvent(pending) : undefined;
      if (pending?.outcome === 'armed' && this.replayableSource(source)) {
        const handled = await this.tryProfileRecoveryOrSchedule(
          pending,
          source,
        );
        if (handled) return;
      }
    }
    // #3157: the last look before an unattended resume. Retiring here is a
    // compare-and-set on a still-waiting intent, so it cannot race a claim.
    const waiting = this.ledger.find(fingerprint);
    if (waiting?.outcome === 'armed' && waiting.usageLimit) {
      const obstacle = this.dispatchObstacle(waiting);
      if (obstacle) {
        this.retireWaiting(waiting, 'canceled', obstacle);
        return;
      }
      // A choice made while the setting loaded still wins.
      const choice = this.readResumeChoice(fingerprint);
      if (choice ? choice === 'hold' : !autoResumeAllowed) {
        this.retireWaiting(waiting, 'manual', 'auto-resume-off');
        return;
      }
    }
    const prepared = this.ledger.claim({
      fingerprint,
      kind: 'due',
      now: this.now().toISOString(),
    });
    if (prepared.kind !== 'owner') return;
    await this.dispatchPrepared(fingerprint, prepared.attempt, onDispatch);
  }

  private async dispatchPrepared(
    fingerprint: string,
    attempt: RecoveryClaim,
    onDispatch?: (sent: Promise<void>) => void,
  ): Promise<void> {
    const intent = this.ledger.find(fingerprint);
    if (!intent) return;
    if (this.disposed) {
      await this.cancelClaimedIntent(intent);
      return;
    }
    this.recordIntentOutcome(intent, 'resumed');
    const source = this.findSourceEvent(intent);
    if (!this.replayableSource(source)) {
      await this.failIntent(intent);
      return;
    }
    const dispatch = this.dispatchClaimedIntent(intent, source, attempt);
    this.trackOperation(dispatch);
    onDispatch?.(dispatch);
  }

  /**
   * #3157: the newest usage-limit intent for this Session that still only
   * waits (armed for its reset, or left to the user). Neither it nor a settled
   * one is ever offered for a user action again.
   */
  private waitingUsageLimitIntent(
    threadId: string,
  ): ConnectionRecoveryIntent | undefined {
    return [...this.ledger.pending(), ...this.ledger.awaitingUser()]
      .filter(
        (intent) =>
          intent.threadId === threadId &&
          intent.usageLimit === true &&
          (intent.outcome === 'armed' || intent.outcome === 'manual'),
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
  }

  /**
   * #3157: the user's "Resume now" on a usage-limit stop. It is the user's own
   * consent, so the auto-resume setting and the reset time do not gate it,
   * but the pre-dispatch checks do: a conversation that moved on, an open
   * request or a closed Session retires the intent with that reason instead.
   * It replays on the same account; failover to another credential profile
   * stays an unattended-recovery decision.
   */
  async resumeUsageLimitNow(
    threadId: string,
  ): Promise<UsageLimitRecoveryActionResult> {
    if (this.stopping || this.disposed) return { kind: 'not-waiting' };
    const waiting = this.waitingUsageLimitIntent(threadId);
    if (!waiting) return { kind: 'not-waiting' };
    let result: UsageLimitRecoveryActionResult = { kind: 'not-waiting' };
    await this.enqueueLifecycle(waiting.fingerprint, async () => {
      const current = this.ledger.find(waiting.fingerprint);
      if (
        !current?.usageLimit ||
        (current.outcome !== 'armed' && current.outcome !== 'manual')
      )
        return;
      if (this.accessWaits(current)) return;
      const obstacle = this.dispatchObstacle(current);
      if (obstacle) {
        result = this.retireWaiting(current, 'canceled', obstacle)
          ? { kind: 'retired', reason: obstacle }
          : { kind: 'not-waiting' };
        return;
      }
      const prepared = this.ledger.claim({
        fingerprint: current.fingerprint,
        kind: 'due',
        immediate: true,
        now: this.now().toISOString(),
      });
      if (prepared.kind !== 'owner') return;
      this.clearTimer(current.fingerprint);
      await this.dispatchPrepared(current.fingerprint, prepared.attempt);
      // A turn that cannot be sent again (its attachment bytes are gone) is
      // failed before any dispatch; saying it was resumed would be false.
      result =
        this.ledger.find(current.fingerprint)?.outcome === 'failed'
          ? { kind: 'failed' }
          : { kind: 'resumed' };
    });
    return result;
  }

  /**
   * "Continue on <label>": the person's consent to continue this stop on one
   * other enrolled credential profile now, through the same stage, restart
   * and replay protocol as automatic credential recovery, with their click in
   * place of the `automatic` opt-in. The pre-dispatch checks apply first. A
   * profile that no longer qualifies leaves the stop waiting as it was. While
   * credential recovery admission is blocked it does nothing: deferring would
   * replace the reset timer with an admission retry that runs unconsented.
   */
  async continueUsageLimitOnProfile(
    threadId: string,
    profileRef: string,
    /** The stop the person was offered this for (`usageLimitStopId`). */
    stopId: string,
  ): Promise<UsageLimitRecoveryActionResult> {
    if (this.stopping || this.disposed || !this.credentialRecovery)
      return { kind: 'not-waiting' };
    const waiting = this.waitingUsageLimitIntent(threadId);
    // A click from an older banner never acts on a newer stop.
    if (!waiting || waiting.fingerprint !== stopId)
      return { kind: 'not-waiting' };
    let result: UsageLimitRecoveryActionResult = { kind: 'not-waiting' };
    await this.enqueueLifecycle(waiting.fingerprint, async () => {
      const current = this.ledger.find(waiting.fingerprint);
      if (
        !current?.usageLimit ||
        (current.outcome !== 'armed' && current.outcome !== 'manual')
      )
        return;
      if (this.accessWaits(current)) return;
      const obstacle = this.dispatchObstacle(current);
      if (obstacle) {
        result = this.retireWaiting(current, 'canceled', obstacle)
          ? { kind: 'retired', reason: obstacle }
          : { kind: 'not-waiting' };
        return;
      }
      if (this.credentialRecovery?.admission()) {
        result = { kind: 'not-switched' };
        return;
      }
      const source = this.findSourceEvent(current);
      if (!this.replayableSource(source)) {
        await this.failIntent(current);
        result = { kind: 'failed' };
        return;
      }
      const handled = await this.tryProfileRecoveryOrSchedule(
        current,
        source,
        profileRef,
      );
      const after = this.ledger.find(current.fingerprint);
      if (this.unretiredSessionEnds.delete(current.fingerprint)) {
        result = { kind: 'not-waiting' };
        return;
      }
      if (!handled) {
        // Not staged: the stop is back to waiting, so its reset still counts.
        if (after?.outcome === 'armed' && after.dueAt)
          this.schedule(after.fingerprint, after.dueAt);
        result = { kind: 'not-switched' };
        return;
      }
      result =
        after?.outcome === 'resumed' || after?.outcome === 'succeeded'
          ? { kind: 'resumed' }
          : after?.outcome === 'armed' || after?.outcome === 'manual'
            ? { kind: 'not-switched' }
            : after?.outcome === 'canceled' && after.outcomeReason
              ? { kind: 'retired', reason: after.outcomeReason }
              : { kind: 'failed' };
    });
    return result;
  }

  /**
   * The opaque identity of the usage-limit stop still waiting in this
   * Session, which "Continue on <label>" is offered for and must name back.
   */
  usageLimitStopId(threadId: string): string | undefined {
    return this.waitingUsageLimitIntent(threadId)?.fingerprint;
  }

  /** #3157: the user's "Cancel auto-resume": retire the waiting intent unsent. */
  async cancelUsageLimitWaiting(
    threadId: string,
  ): Promise<UsageLimitRecoveryActionResult> {
    if (this.stopping || this.disposed) return { kind: 'not-waiting' };
    const waiting = this.waitingUsageLimitIntent(threadId);
    if (!waiting) return { kind: 'not-waiting' };
    let result: UsageLimitRecoveryActionResult = { kind: 'not-waiting' };
    await this.enqueueLifecycle(waiting.fingerprint, async () => {
      const current = this.ledger.find(waiting.fingerprint);
      if (!current?.usageLimit) return;
      if (this.retireWaiting(current, 'canceled', 'user-canceled'))
        result = { kind: 'canceled' };
    });
    return result;
  }

  /**
   * A different enrolled account is actionable immediately; its adoption
   * must not wait for the exhausted account's reset time. Unreadable or
   * indeterminate credential readiness blocks all automatic recovery, including
   * ordinary replay. After reconciliation, ordinary recovery remains available
   * when no eligible profile can be staged.
   */
  private async tryProfileRecoveryOrSchedule(
    intent: ConnectionRecoveryIntent,
    source: ReplayableTurnStart,
    consentedProfileRef?: string,
  ): Promise<boolean> {
    const module = this.credentialRecovery;
    if (!module) return false;
    const blocked = module.admission();
    if (
      blocked &&
      (!this.admissionRetry ||
        Date.parse(this.admissionRetry.retryAt) > this.now().getTime())
    ) {
      this.deferAdmission(intent, blocked);
      return true;
    }
    const controller = new AbortController();
    this.dispatchControllers.set(intent.fingerprint, controller);
    const outcome = await module.recover({
      intent,
      replay: this.buildReplayInput(
        intent.threadId,
        source,
        '',
        controller.signal,
      ),
      ...(consentedProfileRef !== undefined ? { consentedProfileRef } : {}),
    });
    if (outcome.kind !== 'unavailable') this.admissionRetry = undefined;
    if (outcome.kind === 'unnecessary') {
      this.clearIntentRuntime(intent, false);
      return false;
    }
    if (outcome.kind === 'restarted') {
      const claimed = this.ledger.find(intent.fingerprint);
      if (claimed?.outcome === 'resumed') {
        this.clearTimer(intent.fingerprint);
        this.activeByThread.set(intent.threadId, intent.fingerprint);
        this.recordIntentOutcome(claimed, 'resumed');
      }
      return true;
    }
    if (outcome.kind === 'unavailable') {
      if (consentedProfileRef !== undefined) {
        // A person's click is not consent to an unattended admission retry;
        // the stop keeps waiting for its own reset.
        this.clearIntentRuntime(intent, false);
        const waiting = this.ledger.find(intent.fingerprint);
        if (waiting?.outcome === 'armed' && waiting.dueAt)
          this.schedule(waiting.fingerprint, waiting.dueAt);
        return true;
      }
      this.deferAdmission(intent, outcome.reason);
      return true;
    }
    if (outcome.kind === 'session-ended') {
      // The session was quarantined: nothing may still resume it.
      this.clearIntentRuntime(intent, true);
      if (outcome.retired) {
        this.clearTimer(intent.fingerprint);
        this.recordIntentOutcome(intent, 'canceled');
      } else if (consentedProfileRef !== undefined) {
        // The reset timer stays: its pre-dispatch check finds the closed
        // session and retires the stop then.
        this.unretiredSessionEnds.add(intent.fingerprint);
      }
      return true;
    }
    if (outcome.kind === 'conflicted') {
      // A different Module instance owns the durable claim. Do not convert its
      // live recovery into a local failure, and do not start ordinary replay.
      this.clearIntentRuntime(intent, false);
      return true;
    }
    this.clearIntentRuntime(intent, true);
    const current = this.ledger.find(intent.fingerprint);
    if (outcome.kind === 'indeterminate') {
      this.recordIntentOutcome(intent, 'compensation-required');
    } else if (
      outcome.kind === 'rolled-back' &&
      (current?.outcome === 'failed' || current?.outcome === 'canceled')
    ) {
      // The module settled it itself (a definite pre-send refusal).
      this.clearTimer(intent.fingerprint);
      this.recordIntentOutcome(intent, current.outcome);
    } else if (current?.outcome === 'resumed') {
      const failed = this.ledger.terminal(
        intent.fingerprint,
        'failed',
        this.now().toISOString(),
      );
      if (failed.kind === 'applied') this.recordIntentOutcome(intent, 'failed');
    }
    return true;
  }

  private deferAdmission(
    intent: ConnectionRecoveryIntent,
    reason: RecoveryAdmissionRefusalReason,
  ): void {
    const now = this.now().getTime();
    const previous = this.admissionRetry;
    const delayMs = previous
      ? Math.min(previous.delayMs * 2, ADMISSION_RETRY_MAX_MS)
      : ADMISSION_RETRY_MIN_MS;
    const retry =
      previous && Date.parse(previous.retryAt) > now
        ? previous
        : { delayMs, retryAt: new Date(now + delayMs).toISOString() };
    this.admissionRetry = retry;
    recoveryAdmissionRefused.add(1, { reason });
    this.clearIntentRuntime(intent, false);
    this.schedule(intent.fingerprint, retry.retryAt);
  }

  private async completeRecoveredIntent(
    intent: ConnectionRecoveryIntent,
  ): Promise<void> {
    try {
      const current = this.ledger.find(intent.fingerprint);
      const credentialRecovery = this.credentialRecovery;
      const profileCompletion =
        current?.dispatchKind === 'profile' && credentialRecovery !== undefined;
      if (
        current?.outcome !== 'resumed' ||
        (!profileCompletion && current.dispatchSettlement !== 'accepted')
      ) {
        return;
      }
      if (this.disposed) {
        await this.cancelClaimedIntent(intent);
        return;
      }
      const outcome = profileCompletion
        ? await credentialRecovery.complete(intent)
        : { kind: 'recovered' as const };
      if (outcome.kind === 'indeterminate') {
        this.clearIntentRuntime(intent, true);
        this.recordIntentOutcome(intent, 'compensation-required');
        return;
      }
      if (outcome.kind === 'rolled-back' || outcome.kind === 'conflicted') {
        this.clearIntentRuntime(intent, true);
        this.recordIntentOutcome(intent, 'failed');
        return;
      }
      if (current.dispatchKind !== 'profile') {
        const succeeded = this.ledger.terminal(
          intent.fingerprint,
          'succeeded',
          this.now().toISOString(),
        );
        if (succeeded.kind !== 'applied') return;
      }
      this.clearIntentRuntime(intent, false);
      this.recordIntentOutcome(intent, 'succeeded');
    } finally {
      this.completingFingerprints.delete(intent.fingerprint);
    }
  }

  private async dispatchClaimedIntent(
    intent: ConnectionRecoveryIntent,
    source: ReplayableTurnStart,
    dispatchAttempt: RecoveryClaim,
  ): Promise<void> {
    const fingerprint = intent.fingerprint;
    if (this.activeByThread.has(intent.threadId)) {
      await this.enqueueLifecycle(fingerprint, () => this.failIntent(intent));
      return;
    }
    const controller = new AbortController();
    this.dispatchControllers.set(fingerprint, controller);
    this.activeByThread.set(intent.threadId, fingerprint);
    try {
      if (!this.canDispatch(intent, controller.signal)) {
        await this.enqueueLifecycle(fingerprint, () =>
          this.cancelClaimedIntent(intent),
        );
        return;
      }
      const replay = dispatchAttempt.replay(
        this.buildReplayInput(intent.threadId, source, '', controller.signal),
      );
      const outcome = await this.options.recoveryDispatchAdapter.dispatch({
        intent,
        replay,
      });
      if (outcome.kind === 'rejected') {
        await this.enqueueLifecycle(fingerprint, () => this.failIntent(intent));
        return;
      }
      if (outcome.kind === 'accepted') {
        const accepted = dispatchAttempt.acceptFromProvider({
          turnId: outcome.turnId,
          now: this.now().toISOString(),
        });
        if (accepted.kind !== 'applied')
          await this.interruptLateRecoveredTurn(intent, outcome.turnId);
        else this.replayObservedTerminal(intent, outcome.turnId);
        return;
      }
      if (outcome.kind === 'observed') {
        // A local turn.started proves correlation, not provider acceptance.
        // Persist the observation while retaining the prepared capability;
        // only a later startup owner may classify the unknown invocation.
        this.ledger.observe({
          recoveryCorrelationId: replay.recoveryCorrelationId,
          turnId: outcome.turnId,
          now: this.now().toISOString(),
        });
        return;
      }
      if (
        dispatchAttempt.indeterminate(this.now().toISOString()).kind ===
        'applied'
      )
        this.recordIntentOutcome(intent, 'indeterminate');
    } catch {
      await this.enqueueLifecycle(fingerprint, () =>
        this.handleDispatchFailure(intent, controller.signal),
      );
    } finally {
      this.finishDispatchAttempt(intent);
    }
  }

  private async handleDispatchFailure(
    intent: ConnectionRecoveryIntent,
    signal: AbortSignal,
  ): Promise<void> {
    const outcome = this.ledger.find(intent.fingerprint)?.outcome;
    if (
      outcome === 'canceled' ||
      outcome === 'failed' ||
      outcome === 'succeeded'
    ) {
      return;
    }
    if (this.disposed || signal.aborted) await this.cancelClaimedIntent(intent);
    else await this.failIntent(intent);
  }

  private finishDispatchAttempt(intent: ConnectionRecoveryIntent): void {
    const outcome = this.ledger.find(intent.fingerprint)?.outcome;
    if (outcome !== 'resumed') this.clearIntentRuntime(intent, false);
  }

  private trackClaimAndResume(fingerprint: string): void {
    // This runs in the timer callback itself, so a throwing read must not
    // escape it (#3563 review M1): it is an unread fence like any other.
    let usageLimit: boolean | undefined;
    try {
      usageLimit = this.options.autoResume
        ? this.ledger.find(fingerprint)?.usageLimit
        : undefined;
    } catch {
      this.deferUnreadFence(fingerprint);
      return;
    }
    if (!this.options.autoResume || !usageLimit) {
      this.enqueueLifecycle(fingerprint, () =>
        this.claimAndResume(fingerprint),
      );
      return;
    }
    // A burst of overdue resets shares the one engine-start lease. Leave
    // each stop armed and cancellable until its turn. Join the handoff
    // outside the fingerprint lock (settlement itself takes that lock).
    const next = this.resetQueue.then(async () => {
      await this.options.usageLimitResumeReady;
      if (this.stopping || this.disposed) return;
      if (this.ledger.find(fingerprint)?.outcome !== 'armed') return;
      const choice = this.readResumeChoice(fingerprint);
      const allowed = choice
        ? choice === 'resume'
        : await this.autoResumeAllowed();
      if (this.stopping || this.disposed) return;
      let dispatch: Promise<void> | undefined;
      await this.enqueueLifecycle(fingerprint, () =>
        this.claimAndResume(fingerprint, allowed, (sent) => {
          dispatch = sent;
        }),
      );
      await dispatch;
    });
    this.resetQueue = next.catch(() => {
      if (!this.stopping && !this.disposed) this.deferUnreadFence(fingerprint);
    });
  }

  private async interruptLateRecoveredTurn(
    intent: ConnectionRecoveryIntent,
    turnId: string,
  ): Promise<void> {
    try {
      await this.options.recoveryDispatchAdapter.interrupt?.({
        threadId: intent.threadId,
        turnId,
      });
    } catch {
      // The durable recovery is already canceled; provider cleanup is
      // best-effort and must not reopen the terminal state.
    }
  }

  /**
   * Provider streams can publish a canonical terminal event before their
   * dispatch promise returns acceptance. Settlement stays one-way, then this
   * catches that already-durable event without treating `turn.started` as
   * provider proof.
   *
   * archive#3510: `runtime.error` is also a canonical terminal (archive#3442)
   * — a failed turn publishes it INSTEAD of `turn.completed`, never
   * alongside — so a search that only recognized `turn.completed`/
   * `turn.aborted` could find nothing for a turn that failed before dispatch
   * acceptance resolved, leaving the recovery intent pending forever. Uses
   * `isDeferredRetriableTurnError` to exclude codex's willRetry error: that
   * one `runtime.error` shape is explicitly not proof the turn is over.
   *
   * NOT literally "the same predicate the stall watchdog uses" (an earlier
   * version of this comment claimed that): the watchdog gates its clear on
   * TWO predicates, `!isDeferredRetriableTurnError(event) &&
   * !isSessionScopedRetriableError(event)` — the second excludes a
   * SESSION-scoped retriable error (`runtime.error` with no `turnId`). This
   * search is correct using only the first, for a reason specific to its own
   * query rather than parity with the watchdog: `listEventsForTurn(threadId,
   * turnId)` filters on `turn_id = ?` in SQL, and a session-scoped error is
   * stored with a NULL `turn_id` — it can never match this query's `turnId`
   * parameter, so `isSessionScopedRetriableError`'s wider predicate is
   * unreachable here regardless of whether this search checks it.
   *
   * DISCLOSED, NOT FIXED — the other half of the same race, CONFIRMED by
   * independent review: this closes the ORIGINAL intent (the durable-state
   * leak), but does not undo the SECOND intent
   * `observeRuntimeError`/`armForRuntimeError` may already have armed live,
   * before this replay ran, for the SAME failure. `findResumedIntent`
   * (`observeRuntimeError`'s live path) fails to find the resumed intent in
   * exactly this window because `observeRecoveryDispatchCorrelation`'s
   * `resumed_turn_id` UPDATE is itself gated `WHERE ... outcome = 'resumed'`
   * (`event-store.ts`) — pre-acceptance the row has not reached that
   * outcome yet, so the UPDATE matches nothing and `findSourceTurn` matches
   * instead. Reading `armForRuntimeError`/`findSourceTurn`: when the race in
   * archive#3510's issue text occurs, the live `runtime.error` carries the
   * RECOVERED turn's own `turnId`, and every adapter publishes that
   * recovered turn's `turn.started` synchronously at the start of `sendTurn`
   * — before any failure can occur — so `findSourceTurn(threadId,
   * event.turnId)` finds a match and `armForRuntimeError` arms a second,
   * independent intent keyed on the recovered turn as its OWN source. This
   * method has no visibility into that intent (different fingerprint) and
   * does not search for or cancel it. Whether it then double-dispatches
   * depends on `activeByThread` timing this method does not control. Left
   * open rather than attempting an
   * unverified change to the live-observation ordering under time pressure;
   * archive#3510's own title names this half explicitly and it is still
   * unaddressed.
   */
  private replayObservedTerminal(
    intent: ConnectionRecoveryIntent,
    turnId: string,
  ): void {
    const terminal = this.options.eventStore
      .listEventsForTurn(intent.threadId, turnId)
      .map((event) => event.payload)
      .reverse()
      .find(
        (event) =>
          (event.method === 'turn.completed' ||
            event.method === 'turn.aborted' ||
            event.method === 'runtime.error') &&
          !isDeferredRetriableTurnError(event),
      );
    if (terminal?.method === 'turn.completed') {
      this.observeTurnCompleted(intent.threadId, turnId);
    } else if (terminal?.method === 'turn.aborted') {
      this.observeTurnAborted(intent.threadId, turnId);
    } else if (terminal?.method === 'runtime.error') {
      this.observeRuntimeError(terminal);
    }
  }

  private enqueueLifecycle(
    fingerprint: string,
    operation: () => Promise<void>,
  ): Promise<void> {
    const predecessor = this.lifecycleByFingerprint.get(fingerprint);
    let current: Promise<void>;
    if (predecessor) {
      current = predecessor.catch(() => undefined).then(operation);
    } else {
      try {
        current = operation();
      } catch (error) {
        current = Promise.reject(error);
      }
    }
    this.lifecycleByFingerprint.set(fingerprint, current);
    this.trackOperation(current);
    const cleanup = () => {
      if (this.lifecycleByFingerprint.get(fingerprint) === current) {
        this.lifecycleByFingerprint.delete(fingerprint);
      }
    };
    void current.then(cleanup, cleanup);
    return current;
  }

  private trackOperation(operation: Promise<void>): void {
    this.inFlight.add(operation);
    void operation.then(
      () => this.inFlight.delete(operation),
      () => this.inFlight.delete(operation),
    );
  }

  /**
   * A recorded turn can be replayed only when everything it carried can be
   * sent again. `prompt` has always been that test; attachment bytes are now
   * part of it (archive#3374), because retention can reclaim a blob and
   * re-running the turn without the image the user attached asks the model a
   * different question than the user did.
   */
  private replayableSource(
    source: TurnStartedEvent | undefined,
  ): source is ReplayableTurnStart {
    if (!source || source.prompt === undefined) return false;
    // A reference left unresolved (its content row is gone) is never replayed
    // as its preview.
    if (
      typeof source.prompt !== 'string' ||
      (source.ambientContext !== undefined &&
        typeof source.ambientContext !== 'string')
    )
      return false;
    // #2324: never replay a turn the engine opened on its own.
    if (isProviderTriggeredTurn(source)) return false;
    if (!source.attachments?.length) return true;
    if (dispatchableChatAttachments(source.attachments) !== undefined) {
      return true;
    }
    const unresolved = source.attachments
      .filter((attachment) => attachment.dataUrl === undefined)
      .map((attachment) => attachment.name);
    this.options.logger?.warn(
      'Recovery cannot replay this turn: its attachment bytes are no longer stored',
      {
        threadId: source.threadId,
        turnId: source.turnId,
        attachments: unresolved,
      },
    );
    try {
      attachmentReplayRefusals.add(1, { provider: source.provider });
    } catch {
      // Observation only.
    }
    return false;
  }

  private buildReplayInput(
    threadId: string,
    source: ReplayableTurnStart,
    recoveryCorrelationId: string,
    signal: AbortSignal,
  ): {
    threadId: string;
    input: string;
    attachments?: ChatAttachmentInput[];
    ambientContext?: string;
    modelId?: string;
    modelOptions?: Record<string, string | number | boolean>;
    recoveryCorrelationId: string;
    signal: AbortSignal;
    dispatchOrigin: TurnDispatchOrigin;
    resourceAdmissionIntent?: EngineStartAdmissionIntent;
    sourceTurnId: string;
    sourceClientTurnId?: string;
  } {
    const dispatchable = dispatchableChatAttachments(source.attachments);
    return {
      threadId,
      input: source.prompt,
      ...(dispatchable ? { attachments: dispatchable } : {}),
      ...(source.ambientContext
        ? { ambientContext: source.ambientContext }
        : {}),
      ...this.sourceModelConfiguration(source),
      recoveryCorrelationId,
      signal,
      // Attribution and admission policy are independent server-owned facts.
      dispatchOrigin: turnDispatchOrigin(source),
      resourceAdmissionIntent: turnResourceAdmissionIntent(source),
      sourceTurnId: source.turnId,
      ...(source.clientTurnId
        ? { sourceClientTurnId: source.clientTurnId }
        : {}),
    };
  }

  private sourceModelConfiguration(source: TurnStartedEvent): {
    modelId?: string;
    modelOptions?: Record<string, string | number | boolean>;
  } {
    const metadata = source.metadata;
    if (!metadata || typeof metadata !== 'object') return {};
    const modelId = metadata.effectiveModel;
    const rawOptions = metadata.effectiveModelOptions;
    const effectiveOptions =
      rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
        ? Object.fromEntries(
            Object.entries(rawOptions)
              .slice(0, 16)
              .filter(
                (entry): entry is [string, string | number | boolean] =>
                  entry[0].length <= 128 &&
                  (typeof entry[1] === 'string'
                    ? entry[1].length <= 128
                    : typeof entry[1] === 'boolean' ||
                      (typeof entry[1] === 'number' &&
                        Number.isFinite(entry[1]))),
              ),
          )
        : undefined;
    const approvalOptions = this.sourceApprovalConfiguration(metadata);
    const modelOptions = {
      ...effectiveOptions,
      ...approvalOptions,
    };
    return {
      ...(typeof modelId === 'string' && modelId.length <= 256
        ? { modelId }
        : {}),
      ...(Object.keys(modelOptions).length > 0 ? { modelOptions } : {}),
    };
  }

  private sourceApprovalConfiguration(
    metadata: Record<string, unknown>,
  ): Record<string, string> {
    const approvalMode = metadata.approvalMode;
    if (
      approvalMode === 'ask' ||
      approvalMode === 'auto' ||
      approvalMode === 'never'
    ) {
      return { approvalMode };
    }
    if (metadata.permissionMode === 'plan') return { permissionMode: 'plan' };
    const claudeMode = {
      default: 'ask',
      acceptEdits: 'auto',
      bypassPermissions: 'never',
    }[String(metadata.permissionMode)];
    if (claudeMode) return { approvalMode: claudeMode };
    const codexPair = `${String(metadata.approvalPolicy)}:${String(metadata.sandbox)}`;
    // #2493: `never` is sent as either pair; which one a respawn gets is
    // the session's confinement stamp, never this mode.
    const codexMode = {
      'untrusted:workspace-write': 'ask',
      'on-request:workspace-write': 'auto',
      'never:danger-full-access': 'never',
      'never:workspace-write': 'never',
    }[codexPair];
    return codexMode ? { approvalMode: codexMode } : {};
  }

  private canDispatch(
    intent: ConnectionRecoveryIntent,
    signal: AbortSignal,
  ): boolean {
    if (this.disposed || this.stopping || signal.aborted) return false;
    const current = this.ledger.find(intent.fingerprint);
    return (
      current?.outcome === 'resumed' &&
      current.dispatchSettlement === 'prepared'
    );
  }

  private async cancelIntentWork(
    intent: ConnectionRecoveryIntent,
    abortedTurnId?: string,
    reason?: ConnectionRecoveryOutcomeReason,
  ): Promise<void> {
    const current = this.ledger.find(intent.fingerprint);
    if (current?.outcome === 'succeeded' || current?.outcome === 'failed')
      return;
    let canceled =
      this.cancellationResults.get(intent.fingerprint) ??
      this.ledger.cancel(intent.fingerprint, this.now().toISOString(), reason);
    this.cancellationResults.delete(intent.fingerprint);
    // The request-path CAS is intentionally early so an abort reaches the
    // Adapter promptly. If its storage result was unavailable, the serialized
    // lifecycle turn retries the exact cancellation before projecting it.
    if (canceled.kind === 'unavailable') {
      canceled = this.ledger.cancel(
        intent.fingerprint,
        this.now().toISOString(),
        reason,
      );
    }
    if (canceled.kind === 'unavailable') {
      // Keep the durable intent visible. A later retry or the startup source
      // terminal fence owns cancellation; callers must not see a false
      // canceled projection while SQLite is unavailable.
      this.scheduleCancellationRetry(intent, abortedTurnId, reason);
      return;
    }
    this.clearTimer(intent.fingerprint);
    this.clearIntentRuntime(intent, true);
    if (intent.resumedTurnId && abortedTurnId !== intent.resumedTurnId) {
      this.trackOperation(
        this.options.recoveryDispatchAdapter
          .interrupt?.({
            threadId: intent.threadId,
            turnId: intent.resumedTurnId,
          })
          ?.catch(() => undefined) ?? Promise.resolve(),
      );
    }
    if (canceled.kind === 'applied')
      this.recordIntentOutcome(intent, 'canceled');
    await this.credentialRecovery?.abandon(intent);
  }

  private async cancelClaimedIntent(
    intent: ConnectionRecoveryIntent,
  ): Promise<void> {
    const current = this.ledger.find(intent.fingerprint);
    if (current?.outcome === 'succeeded' || current?.outcome === 'failed')
      return;
    if (current?.outcome !== 'canceled') {
      const canceled = this.ledger.cancel(
        intent.fingerprint,
        this.now().toISOString(),
      );
      if (canceled.kind === 'unavailable') {
        this.scheduleCancellationRetry(intent);
        return;
      }
      if (canceled.kind !== 'applied') return;
    }
    this.clearIntentRuntime(intent, true);
    this.recordIntentOutcome(intent, 'canceled');
    await this.credentialRecovery?.abandon(intent);
  }

  private requestIntentCancellation(
    intent: ConnectionRecoveryIntent,
    abortedTurnId?: string,
    reason?: ConnectionRecoveryOutcomeReason,
  ): void {
    this.clearTimer(intent.fingerprint);
    if (!this.completingFingerprints.has(intent.fingerprint)) {
      const canceled = this.ledger.cancel(
        intent.fingerprint,
        this.now().toISOString(),
        reason,
      );
      this.cancellationResults.set(intent.fingerprint, canceled);
      this.dispatchControllers.get(intent.fingerprint)?.abort();
    }
    this.enqueueLifecycle(intent.fingerprint, () =>
      this.cancelIntentWork(intent, abortedTurnId, reason),
    );
  }

  private scheduleCancellationRetry(
    intent: ConnectionRecoveryIntent,
    abortedTurnId?: string,
    reason?: ConnectionRecoveryOutcomeReason,
  ): void {
    if (this.disposed || this.cancellationRetryTimers.has(intent.fingerprint))
      return;
    const timer = setTimeout(() => {
      this.cancellationRetryTimers.delete(intent.fingerprint);
      this.enqueueLifecycle(intent.fingerprint, () =>
        this.cancelIntentWork(intent, abortedTurnId, reason),
      );
    }, CANCELLATION_RETRY_MS);
    this.cancellationRetryTimers.set(intent.fingerprint, timer);
  }

  /** #3157: a usage-limit intent whose only obligation is a timer at its reset. */
  private isWaitingForReset(intent: ConnectionRecoveryIntent): boolean {
    return (
      intent.usageLimit === true &&
      intent.outcome === 'armed' &&
      intent.decision === 'wait-until-reset' &&
      !this.dispatchControllers.has(intent.fingerprint)
    );
  }

  private readResumeChoice(
    fingerprint: string,
  ): UsageLimitResumeChoice | undefined {
    try {
      return this.options.resumeChoices?.read(fingerprint);
    } catch {
      // An unreadable choice falls back to the setting, which fails closed.
      return undefined;
    }
  }

  /**
   * The person's choice on the stop still waiting for its reset in this
   * Session, if they made one.
   */
  usageLimitResumeChoice(threadId: string): UsageLimitResumeChoice | undefined {
    const waiting = this.waitingUsageLimitIntent(threadId);
    if (waiting?.outcome !== 'armed') return undefined;
    return this.readResumeChoice(waiting.fingerprint);
  }

  /**
   * The banner's "Resume at <reset>" (`resume`) and "Don't resume"
   * (`hold`) on a stop still waiting for its reset. Nothing is sent now:
   * the choice decides what happens at the reset, in place of the setting.
   */
  async chooseUsageLimitResume(
    threadId: string,
    choice: UsageLimitResumeChoice,
  ): Promise<UsageLimitRecoveryActionResult> {
    if (this.stopping || this.disposed || !this.options.resumeChoices)
      return { kind: 'not-waiting' };
    const waiting = this.waitingUsageLimitIntent(threadId);
    if (!waiting) return { kind: 'not-waiting' };
    let result: UsageLimitRecoveryActionResult = { kind: 'not-waiting' };
    await this.enqueueLifecycle(waiting.fingerprint, async () => {
      const current = this.ledger.find(waiting.fingerprint);
      if (
        !current?.usageLimit ||
        current.outcome !== 'armed' ||
        current.decision !== 'wait-until-reset'
      )
        return;
      this.options.resumeChoices!.write(
        current.fingerprint,
        choice,
        this.now().getTime(),
      );
      result = { kind: 'chosen', choice };
    });
    return result;
  }

  private async autoResumeAllowed(): Promise<boolean> {
    const autoResume = this.options.autoResume;
    if (!autoResume) return true;
    try {
      return (await autoResume()) === true;
    } catch {
      // An unreadable setting is not consent to spend quota unattended.
      return false;
    }
  }

  /** The owner is still asked about whoever this is for. */
  private accessWaits(intent: ConnectionRecoveryIntent): boolean {
    return this.options.accessState?.(intent.threadId) === 'waits';
  }

  /** Asks again soon, however long ago the resume was due. */
  private scheduleAccessLook(fingerprint: string): void {
    this.schedule(
      fingerprint,
      new Date(
        this.now().getTime() + SOURCE_TERMINAL_FENCE_RETRY_MS,
      ).toISOString(),
    );
  }

  /** Only the replay that owns this turn can rematerialize a shutdown binding. */
  canRestartForReset(threadId: string, sourceTurnId: string): boolean {
    const key = this.activeByThread.get(threadId);
    if (!key) return false;
    const intent = this.ledger.find(key);
    return (
      intent?.sourceTurnId === sourceTurnId &&
      intent.outcome === 'resumed' &&
      intent.dispatchSettlement === 'prepared' &&
      this.closedForShutdown(intent)
    );
  }

  private closedForShutdown(intent: ConnectionRecoveryIntent): boolean {
    if (!intent.usageLimit || intent.decision !== 'wait-until-reset')
      return false;
    const store = this.options.eventStore;
    const exit = store.latestEventByMethod(intent.threadId, 'session.exited');
    const source = store.eventById(intent.threadId, intent.sourceEventId);
    return (
      exit?.payload.method === 'session.exited' &&
      exit.payload.reason === ORCHESTRATION_SHUTDOWN_EXIT_REASON &&
      exit.payload.provider === intent.provider &&
      source?.turnId === intent.sourceTurnId &&
      exit.globalSequence > source.globalSequence
    );
  }

  /**
   * #3157: why a due resume must not be sent: the conversation moved on, the
   * Session is waiting on the user, or the Session is gone.
   */
  private dispatchObstacle(
    intent: ConnectionRecoveryIntent,
  ): ConnectionRecoveryOutcomeReason | undefined {
    const store = this.options.eventStore;
    const session = store.readSessionByThread(intent.threadId);
    if (
      (session?.status === 'closed' && !this.closedForShutdown(intent)) ||
      session?.status === 'dead'
    )
      return 'session-ended';
    if (this.options.accessState?.(intent.threadId) === 'ended')
      return 'access-ended';
    const source = store.eventById(intent.threadId, intent.sourceEventId);
    if (
      source &&
      store
        .conversationSessionIds(intent.threadId)
        .map((sessionId) =>
          store.latestEventByMethod(sessionId, 'turn.started'),
        )
        .some(
          (latest) =>
            latest !== undefined &&
            latest.globalSequence > source.globalSequence &&
            latest.turnId !== intent.sourceTurnId,
        )
    )
      return 'superseded';
    if (store.listUnresolvedRequestEvents(intent.threadId).length > 0)
      return 'request-pending';
    return undefined;
  }

  private retireWaiting(
    intent: ConnectionRecoveryIntent,
    outcome: 'manual' | 'canceled',
    reason: ConnectionRecoveryOutcomeReason,
  ): boolean {
    const retired = this.ledger.retireWaiting({
      fingerprint: intent.fingerprint,
      outcome,
      reason,
      now: this.now().toISOString(),
    });
    if (retired.kind !== 'applied') return false;
    this.clearTimer(intent.fingerprint);
    this.recordIntentOutcome(intent, outcome);
    return true;
  }

  private async failIntent(intent: ConnectionRecoveryIntent): Promise<void> {
    const failed = this.ledger.terminal(
      intent.fingerprint,
      'failed',
      this.now().toISOString(),
    );
    this.clearIntentRuntime(intent, true);
    if (failed.kind === 'applied') this.recordIntentOutcome(intent, 'failed');
    await this.credentialRecovery?.abandon(intent);
  }

  private clearIntentRuntime(
    intent: ConnectionRecoveryIntent,
    abort: boolean,
  ): void {
    const controller = this.dispatchControllers.get(intent.fingerprint);
    if (abort) controller?.abort();
    this.dispatchControllers.delete(intent.fingerprint);
    this.cancellationResults.delete(intent.fingerprint);
    const cancellationTimer = this.cancellationRetryTimers.get(
      intent.fingerprint,
    );
    if (cancellationTimer) clearTimeout(cancellationTimer);
    this.cancellationRetryTimers.delete(intent.fingerprint);
    if (this.activeByThread.get(intent.threadId) === intent.fingerprint) {
      this.activeByThread.delete(intent.threadId);
    }
  }

  private recordIntentOutcome(
    intent: ConnectionRecoveryIntent,
    outcome: ConnectionRecoveryOutcome,
  ): void {
    this.record(
      outcome,
      intent.provider,
      intent.failureKind,
      intent.scope,
      intent.decision,
    );
    try {
      this.options.onOutcome?.({
        failureKind: intent.failureKind,
        decision: intent.decision,
        outcome,
      });
    } catch {
      // Optional telemetry must never affect recovery's durable state machine.
    }
  }

  private async awaitInFlightSettlement(limit: Promise<void>): Promise<void> {
    if (this.inFlight.size === 0) return;
    await Promise.race([Promise.allSettled([...this.inFlight]), limit]);
  }

  /**
   * #2324: whether `source`'s turn is one the engine opened on its own. Read
   * from every start the turn has: a steer on a provider turn adds a start
   * of its own that carries the steer's text and no trigger.
   */
  private isProviderTurn(threadId: string, source: TurnStartedEvent): boolean {
    if (isProviderTriggeredTurn(source)) return true;
    if (!source.turnId) return false;
    return this.options.eventStore
      .listEventsForTurn(threadId, source.turnId)
      .some((entry) => isProviderTriggeredTurn(entry.payload));
  }

  private findSourceTurn(
    threadId: string,
    turnId?: string,
  ): TurnStartedEvent | undefined {
    if (turnId) {
      return this.options.eventStore
        .listEventsForTurn(threadId, turnId)
        .map((entry) => entry.payload)
        .reverse()
        .find(
          (candidate): candidate is TurnStartedEvent =>
            candidate.method === 'turn.started',
        );
    }
    const event = this.options.eventStore.latestEventByMethod(
      threadId,
      'turn.started',
    )?.payload;
    return event?.method === 'turn.started' ? event : undefined;
  }

  private findSourceEvent(
    intent: ConnectionRecoveryIntent,
  ): TurnStartedEvent | undefined {
    const event = this.options.eventStore.eventById(
      intent.threadId,
      intent.sourceEventId,
    )?.payload;
    // Replay re-sends the prompt to the engine, so a prompt or ambient
    // context stored out of line is resolved here (exact, never a preview).
    return event?.method === 'turn.started'
      ? (this.options.eventStore.resolveCanonicalEventContent?.(event) ?? event)
      : undefined;
  }

  private findResumedIntent(threadId: string, turnId?: string) {
    if (!turnId) return undefined;
    return this.ledger
      .pending()
      .find(
        (candidate) =>
          candidate.threadId === threadId && candidate.resumedTurnId === turnId,
      );
  }

  private clearTimer(fingerprint: string): void {
    const timer = this.timers.get(fingerprint);
    if (timer) clearTimeout(timer);
    this.timers.delete(fingerprint);
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private record(
    outcome: ConnectionRecoveryOutcome,
    provider: string,
    failureKind: string,
    scope: string,
    decision: string,
  ): void {
    connectionRecoveryOutcomes.add(1, {
      outcome,
      provider,
      failure_kind: failureKind,
      scope,
      decision,
    });
  }
}
