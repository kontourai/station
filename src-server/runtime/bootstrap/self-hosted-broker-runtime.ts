import { BrokerTransientRequestError } from '../../services/connections/self-hosted-broker-client.js';
import { BrokerOfferReadTransientError } from '../../services/connections/self-hosted-broker-connector.js';
import type { VirtualApplication } from '../../services/connections/virtual-application.js';
import {
  awaitSettlementWithin,
  raceWithSignal,
} from '../../utils/bounded-async.js';

export interface BrokerConnectorLifecycle {
  register(signal: AbortSignal): Promise<unknown>;
  renew(signal: AbortSignal): Promise<unknown>;
  poll(signal: AbortSignal): Promise<unknown>;
  /** Explicit opt-in native-v2 lane; absent means native offers are never polled. */
  pollNative?(signal: AbortSignal): Promise<unknown>;
  withdraw(signal: AbortSignal): Promise<void>;
  pause?(signal: AbortSignal): Promise<void>;
}
export type SelfHostedBrokerStatusState =
  | 'starting'
  | 'registered'
  | 'reconnecting'
  | 'failed'
  | 'paused'
  | 'withdrawn';
export type SelfHostedBrokerStatusPhase =
  | 'registration'
  | 'heartbeat'
  | 'renewal'
  | 'offer_poll'
  | 'pause'
  | 'withdrawal';
export type SelfHostedBrokerStatusReason =
  | 'transient_request'
  | 'transient_offer_read'
  | 'revision_conflict'
  | 'lease_expired'
  | 'operation_failed'
  | 'pause_failed'
  | 'withdrawal_failed'
  | 'shutdown_requested'
  | 'application_stopped';
/** Content-free broker registration lifecycle fact. It does not assert that
 * the Station application is reachable or ready. */
export interface SelfHostedBrokerStatus {
  state: SelfHostedBrokerStatusState;
  phase: SelfHostedBrokerStatusPhase;
  reason?: SelfHostedBrokerStatusReason;
}
export interface SelfHostedBrokerRuntimeOptions {
  origin: string;
  configuredOrigin: string;
  application: VirtualApplication;
  connector: BrokerConnectorLifecycle;
  heartbeatMs: number;
  renewMs: number;
  pollMs: number;
  /** Native offers require explicit runtime composition, not method detection. */
  nativeOfferPolling?: boolean;
  withdrawTimeoutMs?: number;
  operationSettleMs?: number;
  retryDelayMs?: number;
  /** Host-owned, best-effort lifecycle diagnostics; never authority. */
  observeStatus?: (status: SelfHostedBrokerStatus) => void;
}

const DEFAULT_WITHDRAW_TIMEOUT_MS = 5_000;
const DEFAULT_OPERATION_SETTLE_MS = 5_000;

function withCleanupCause(primary: unknown, cleanup: unknown): unknown {
  if (cleanup === undefined || cleanup === primary) return primary;
  if (primary instanceof Error) {
    // Preserve the original primary object (including its own `cause`) and
    // the cleanup object: AggregateError keeps both by identity and reuses
    // the primary message so callers still match on it.
    return new AggregateError([primary, cleanup], primary.message);
  }
  // A non-Error primary cannot carry a `cause`, so dropping the cleanup
  // would lose the compensation failure. Retain both explicitly.
  const message =
    typeof primary === 'string' ? primary : 'broker_runtime_cleanup_failed';
  return new AggregateError([primary, cleanup], message);
}

export class SelfHostedBrokerRuntime {
  readonly #abort = new AbortController();
  readonly #withdrawTimeoutMs: number;
  readonly #operationSettleMs: number;
  readonly #retryDelayMs: number;
  #start: Promise<void> | undefined;
  #shutdown: Promise<void> | undefined;
  #loops: Promise<void>[] = [];
  #loopsDone: Promise<void> | undefined;
  #withdraw: Promise<void> | undefined;
  #autoWithdraw: Promise<void> | undefined;
  #failure: unknown;
  #hasFailure = false;
  #shutdownRequested = false;
  // The reported status is aggregate: registered is emitted only after every
  // operation phase that entered recovery has completed its own recovery.
  readonly #recoveringPhases = new Set<SelfHostedBrokerStatusPhase>();
  #detachApplicationAbort: (() => void) | undefined;
  constructor(private readonly options: SelfHostedBrokerRuntimeOptions) {
    if (
      new URL(options.origin).origin !== options.origin ||
      new URL(options.configuredOrigin).origin !== options.configuredOrigin
    )
      throw new Error('broker_runtime_origin_mismatch');
    for (const value of [options.heartbeatMs, options.renewMs, options.pollMs])
      if (!Number.isSafeInteger(value) || value < 1_000 || value > 86_400_000)
        throw new Error('broker_runtime_interval_invalid');
    if (options.heartbeatMs > 30_000)
      throw new Error('broker_runtime_heartbeat_too_slow');
    for (const value of [
      options.withdrawTimeoutMs,
      options.operationSettleMs,
      options.retryDelayMs,
    ])
      if (
        value !== undefined &&
        (!Number.isSafeInteger(value) || value < 1 || value > 86_400_000)
      )
        throw new Error('broker_runtime_bound_invalid');
    if (options.application.signal.aborted)
      throw new Error('broker_runtime_application_unavailable');
    if (options.nativeOfferPolling && !options.connector.pollNative)
      throw new Error('broker_runtime_native_offer_adapter_required');
    this.#withdrawTimeoutMs =
      options.withdrawTimeoutMs ?? DEFAULT_WITHDRAW_TIMEOUT_MS;
    this.#operationSettleMs =
      options.operationSettleMs ?? DEFAULT_OPERATION_SETTLE_MS;
    this.#retryDelayMs = options.retryDelayMs ?? 250;
  }
  start() {
    return (this.#start ??= (async () => {
      if (this.#shutdownRequested) throw this.#abortReason();
      this.#report('starting', 'registration');
      this.#linkApplicationAbort();
      try {
        const started = await this.#registerWithRecovery();
        if (this.#abort.signal.aborted) throw this.#abortReason();
        this.#reportRecovered('registration', true);
        // Observed lease expiry bounds every future deadline: never renew
        // after a known expiry.
        let knownExpiry: number | undefined =
          typeof (started as { expiresAt?: unknown } | undefined)?.expiresAt ===
          'number'
            ? (started as { expiresAt: number }).expiresAt
            : undefined;
        const onExpiry = (value: unknown): void => {
          const expiresAt = (value as { expiresAt?: unknown } | undefined)
            ?.expiresAt;
          if (typeof expiresAt === 'number') knownExpiry = expiresAt;
        };
        const settleLoop = (
          work: Promise<void>,
          phase?: SelfHostedBrokerStatusPhase,
        ): Promise<void> =>
          work.then(
            () => {
              this.#unlinkApplicationAbort();
              if (
                this.#abort.signal.aborted ||
                this.options.application.signal.aborted
              ) {
                this.#retireAutomatically();
              }
            },
            (error: unknown) => {
              this.#unlinkApplicationAbort();
              if (this.#isCleanAbortCancellation(error)) {
                this.#retireAutomatically();
                return;
              }
              if (phase) this.#report('failed', phase, this.#reason(error));
              this.#recordFailure(error);
              if (!this.#abort.signal.aborted) this.#abort.abort(error);
              this.#retireAutomatically();
            },
          );
        // Independent heartbeat/renew control loop and single poll loop; a
        // unrecoverable failure in either stops both (abort) and both are
        // settled before withdrawal. Control recovery remains lease-bounded.
        const control = settleLoop(
          this.#runControl(() => knownExpiry, onExpiry),
        );
        const poller = settleLoop(
          this.#runPoll(() => knownExpiry),
          'offer_poll',
        );
        this.#loops = [control, poller];
        this.#loopsDone = Promise.allSettled(this.#loops).then(() => undefined);
        void this.#loopsDone;
      } catch (error) {
        this.#unlinkApplicationAbort();
        if (!this.#isCleanAbortCancellation(error))
          this.#report('failed', 'registration', this.#reason(error));
        if (!this.#abort.signal.aborted) this.#abort.abort(error);
        let withdrawError: unknown;
        try {
          await this.#requestWithdraw();
        } catch (cleanupError) {
          withdrawError = cleanupError;
        }
        throw withCleanupCause(error, withdrawError);
      }
    })());
  }
  async #runControl(
    knownExpiry: () => number | undefined,
    onExpiry: (value: unknown) => void,
  ) {
    let heartbeat = Date.now() + this.options.heartbeatMs,
      renew = Date.now() + this.options.renewMs;
    let failurePhase: SelfHostedBrokerStatusPhase = 'heartbeat';
    try {
      while (
        !this.#abort.signal.aborted &&
        !this.options.application.signal.aborted
      ) {
        const now = Date.now();
        const expiry = knownExpiry();
        if (expiry !== undefined && now >= expiry)
          throw new Error('broker_runtime_lease_expired');
        // Registration may finish near expiry without extending the lease.
        // Reserve half the remaining window for renewal and its response.
        if (expiry !== undefined)
          renew = Math.min(renew, now + (expiry - now) / 2);
        if (now >= renew) {
          failurePhase = 'renewal';
          const expiryNow = knownExpiry();
          if (expiryNow !== undefined && Date.now() >= expiryNow)
            throw new Error('broker_runtime_lease_expired');
          const result = await this.#renewWithRecovery(knownExpiry, onExpiry);
          onExpiry(result);
          renew = Date.now() + this.options.renewMs;
        }
        if (Date.now() >= heartbeat) {
          failurePhase = 'heartbeat';
          const result = await this.#registerWithRecovery(
            knownExpiry,
            'heartbeat',
          );
          onExpiry(result);
          this.#reportRecovered('heartbeat');
          heartbeat = Date.now() + this.options.heartbeatMs;
        }
        if (
          this.#abort.signal.aborted ||
          this.options.application.signal.aborted
        )
          break;
        failurePhase = 'heartbeat';
        const sleepStart = Date.now();
        const sleepExpiry = knownExpiry();
        if (sleepExpiry !== undefined)
          renew = Math.min(renew, sleepStart + (sleepExpiry - sleepStart) / 2);
        await this.#sleep(Math.max(1, Math.min(heartbeat, renew) - sleepStart));
      }
    } catch (error) {
      if (!this.#isCleanAbortCancellation(error))
        this.#report('failed', failurePhase, this.#reason(error));
      throw error;
    }
  }
  async #registerWithRecovery(
    knownExpiry?: () => number | undefined,
    phase: SelfHostedBrokerStatusPhase = 'registration',
  ): Promise<unknown> {
    let attempts = 0;
    while (true) {
      if (this.#abort.signal.aborted) throw this.#abortReason();
      const expiry = knownExpiry?.();
      if (expiry !== undefined && Date.now() >= expiry)
        throw new Error('broker_runtime_lease_expired');
      try {
        return await this.#joinAbortable(
          this.options.connector.register(this.#abort.signal),
          'broker_runtime_register_unsettled',
        );
      } catch (error) {
        if (this.#abort.signal.aborted) throw error;
        if (!(error instanceof BrokerTransientRequestError)) throw error;
        this.#reportReconnecting(phase, 'transient_request');
        // An optional connector must recover when a transient startup outage
        // clears. With no lease yet, retries remain bounded by cancellation
        // and backoff rather than an arbitrary attempt count.
        attempts++;
        await this.#retryWait(attempts, expiry);
      }
    }
  }
  async #renewWithRecovery(
    knownExpiry: () => number | undefined,
    onExpiry: (value: unknown) => void,
  ): Promise<unknown> {
    let attempts = 0;
    while (true) {
      if (this.#abort.signal.aborted) throw this.#abortReason();
      const expiry = knownExpiry();
      if (expiry !== undefined && Date.now() >= expiry)
        throw new Error('broker_runtime_lease_expired');
      try {
        const result = await this.#joinAbortable(
          this.options.connector.renew(this.#abort.signal),
          'broker_runtime_renew_unsettled',
        );
        this.#reportRecovered('renewal');
        return result;
      } catch (error) {
        if (this.#abort.signal.aborted) throw error;
        // A renewal can commit before its response is lost. Re-read the
        // authenticated lease revision through register before another CAS.
        if (
          !(error instanceof BrokerTransientRequestError) &&
          !(
            error instanceof Error &&
            error.message === 'broker_request_refused_409'
          )
        )
          throw error;
        this.#reportReconnecting('renewal', this.#reason(error));
        attempts++;
        if (expiry === undefined && attempts >= 3) throw error;
        await this.#retryWait(attempts, expiry);
        onExpiry(await this.#registerWithRecovery(knownExpiry, 'renewal'));
      }
    }
  }
  async #retryWait(attempts: number, expiry?: number): Promise<void> {
    const backoff = Math.min(
      this.#retryDelayMs * 2 ** Math.min(attempts, 5),
      5_000,
    );
    if (expiry !== undefined && Date.now() + backoff >= expiry)
      throw new Error('broker_runtime_lease_expired');
    await this.#sleep(backoff);
    if (this.#abort.signal.aborted) throw this.#abortReason();
  }
  async #runPoll(knownExpiry: () => number | undefined) {
    let emptyTicks = 0;
    const empty = (result: unknown) =>
      typeof result === 'object' &&
      result !== null &&
      'observed' in result &&
      result.observed === 0;
    while (
      !this.#abort.signal.aborted &&
      !this.options.application.signal.aborted
    ) {
      const browser = await this.#pollLaneWithRecovery(
        () => this.options.connector.poll(this.#abort.signal),
        knownExpiry,
      );
      const native = this.options.nativeOfferPolling
        ? await this.#pollLaneWithRecovery(
            () => this.options.connector.pollNative!(this.#abort.signal),
            knownExpiry,
          )
        : undefined;
      this.#reportRecovered('offer_poll');
      // Only slow down after every enabled lane positively reported no work.
      emptyTicks =
        empty(browser) && (!this.options.nativeOfferPolling || empty(native))
          ? emptyTicks + 1
          : 0;
      const delay =
        emptyTicks >= 5
          ? Math.max(this.options.pollMs, 3_000)
          : this.options.pollMs;
      await this.#sleep(delay);
    }
  }
  async #pollLaneWithRecovery(
    lane: () => Promise<unknown>,
    knownExpiry: () => number | undefined,
  ) {
    let attempts = 0;
    while (true) {
      try {
        return await this.#joinAbortable(
          lane(),
          'broker_runtime_poll_unsettled',
        );
      } catch (error) {
        if (this.#abort.signal.aborted) throw error;
        if (!(error instanceof BrokerOfferReadTransientError)) throw error;
        this.#reportReconnecting('offer_poll', 'transient_offer_read');
        attempts++;
        const expiry = knownExpiry();
        if (expiry === undefined && attempts >= 3) throw error;
        await this.#retryWait(attempts, expiry);
      }
    }
  }
  shutdown() {
    return (this.#shutdown ??= (async () => {
      this.#shutdownRequested = true;
      if (!this.#abort.signal.aborted)
        this.#abort.abort(new Error('broker_runtime_shutdown'));
      // Join startup and the background loop without adopting clean abort
      // cancellations: start() reports its own failure to its caller, and
      // the background failure is reported below from the recorded value.
      // Joining here only guarantees the in-flight work actually settled
      // before withdrawal. A startup that never settles (unsettled
      // registration) must still fail shutdown instead of resolving clean.
      let startError: unknown;
      let hasStartError = false;
      await this.#start?.then(
        () => undefined,
        (error: unknown) => {
          hasStartError = true;
          startError = error;
        },
      );
      await this.#loopJoin();
      this.#unlinkApplicationAbort();
      let withdrawError: unknown;
      let withdrawFailed = false;
      try {
        await this.#requestWithdraw();
      } catch (error) {
        withdrawError = error;
        withdrawFailed = true;
      }
      if (this.#hasFailure)
        throw withCleanupCause(
          this.#failure,
          withdrawFailed ? withdrawError : undefined,
        );
      if (hasStartError && !this.#isCleanAbortCancellation(startError)) {
        // start() already combined its own withdraw attempt into startError.
        // The shared memoized withdrawal below joins the same promise, so
        // rethrow the combined start error instead of masking it as success.
        if (withdrawFailed) {
          const alreadyCombined =
            (startError instanceof AggregateError &&
              startError.errors.includes(withdrawError)) ||
            (startError instanceof Error && startError.cause === withdrawError);
          if (!alreadyCombined)
            throw withCleanupCause(startError, withdrawError);
        }
        throw startError;
      }
      if (withdrawFailed) throw withdrawError;
    })());
  }
  #linkApplicationAbort(): void {
    const applicationSignal = this.options.application.signal;
    if (applicationSignal.aborted) {
      if (!this.#abort.signal.aborted)
        this.#abort.abort(applicationSignal.reason);
      return;
    }
    const onApplicationAbort = () => {
      this.#abort.abort(applicationSignal.reason);
    };
    applicationSignal.addEventListener('abort', onApplicationAbort, {
      once: true,
    });
    this.#detachApplicationAbort = () => {
      applicationSignal.removeEventListener('abort', onApplicationAbort);
      this.#detachApplicationAbort = undefined;
    };
  }
  #unlinkApplicationAbort(): void {
    this.#detachApplicationAbort?.();
  }
  #recordFailure(error: unknown): void {
    if (!this.#hasFailure) {
      this.#hasFailure = true;
      this.#failure = error;
    }
  }
  #reason(error: unknown): SelfHostedBrokerStatusReason {
    if (error instanceof BrokerTransientRequestError)
      return 'transient_request';
    if (error instanceof BrokerOfferReadTransientError)
      return 'transient_offer_read';
    if (error instanceof Error) {
      if (error.message === 'broker_request_refused_409')
        return 'revision_conflict';
      if (error.message === 'broker_runtime_lease_expired')
        return 'lease_expired';
    }
    return 'operation_failed';
  }
  #withdrawReason(): SelfHostedBrokerStatusReason {
    if (this.#shutdownRequested) return 'shutdown_requested';
    if (this.options.application.signal.aborted) return 'application_stopped';
    return 'operation_failed';
  }
  #report(
    state: SelfHostedBrokerStatusState,
    phase: SelfHostedBrokerStatusPhase,
    reason?: SelfHostedBrokerStatusReason,
  ): void {
    const observer = this.options.observeStatus;
    if (!observer) return;
    try {
      const result: unknown = observer(
        Object.freeze({ state, phase, ...(reason ? { reason } : {}) }),
      );
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        typeof (result as { then?: unknown }).then === 'function'
      )
        void Promise.resolve(result).catch(() => {});
    } catch {
      // Diagnostics are host-owned observers and cannot change authority,
      // recovery, or cleanup.
    }
  }
  #reportReconnecting(
    phase: SelfHostedBrokerStatusPhase,
    reason: SelfHostedBrokerStatusReason,
  ): void {
    this.#recoveringPhases.add(phase);
    this.#report('reconnecting', phase, reason);
  }
  #reportRecovered(
    phase: SelfHostedBrokerStatusPhase,
    reportIfUntracked = false,
  ): void {
    const recovered = this.#recoveringPhases.delete(phase);
    if (this.#recoveringPhases.size === 0 && (recovered || reportIfUntracked))
      this.#report('registered', phase);
  }
  #isCleanAbortCancellation(error: unknown): boolean {
    if (!this.#abort.signal.aborted) return false;
    // Identity only: a distinct Error object with the same message is a real
    // failure, not a clean cancellation.
    return error === this.#abort.signal.reason;
  }
  #retireAutomatically(): void {
    // Loop completion and shutdown share a single retirement attempt.
    this.#autoWithdraw = this.#requestWithdraw().then(
      () => undefined,
      () => undefined,
    );
    void this.#autoWithdraw;
  }
  #requestWithdraw(): Promise<void> {
    return (this.#withdraw ??= (async () => {
      // A loop can observe shutdown while the other is still settling.
      // Decide only after both lanes have reported any failures.
      const planned =
        this.options.connector.pause !== undefined &&
        this.#shutdownRequested &&
        this.#loopsDone !== undefined;
      if (planned) await this.#loopJoin();
      const pause = planned && !this.#hasFailure;
      const phase = pause ? 'pause' : 'withdrawal';
      const failure = pause ? 'pause_failed' : 'withdrawal_failed';
      const bound = AbortSignal.timeout(this.#withdrawTimeoutMs);
      const operation = pause
        ? this.options.connector.pause!(bound)
        : this.options.connector.withdraw(bound);
      try {
        await raceWithSignal(operation, bound);
      } catch (error) {
        // The signal alone proves nothing about an operation that ignores
        // it: require the withdrawal itself to settle within a bound and
        // report an unconfirmed cleanup as a failure.
        const settled = await awaitSettlementWithin(
          operation,
          this.#operationSettleMs,
        );
        if (!settled) {
          this.#report('failed', phase, failure);
          throw new Error(
            pause
              ? 'broker_runtime_pause_unconfirmed'
              : 'broker_runtime_withdraw_unconfirmed',
            {
              cause: error,
            },
          );
        }
        try {
          throw await this.#settledRejectionOr(operation, error);
        } catch (settledError) {
          this.#report('failed', phase, failure);
          throw settledError;
        }
      }
      this.#report(
        pause ? 'paused' : 'withdrawn',
        phase,
        this.#withdrawReason(),
      );
    })());
  }
  async #joinAbortable(
    operation: Promise<unknown>,
    unsettledCode: string,
  ): Promise<unknown> {
    try {
      return await raceWithSignal(operation, this.#abort.signal);
    } catch (error) {
      const settled = await awaitSettlementWithin(
        operation,
        this.#operationSettleMs,
      );
      if (!settled) throw new Error(unsettledCode, { cause: error });
      throw await this.#settledRejectionOr(operation, error);
    }
  }
  // The operation has settled: if it rejected with an unexpected error
  // (a different object from the race abort reason), preserve that actual
  // failure instead of swallowing it behind the abort. A clean resolution
  // keeps the owned abort reason (no false cleanup success).
  async #settledRejectionOr(
    operation: Promise<unknown>,
    raceError: unknown,
  ): Promise<unknown> {
    try {
      await operation;
    } catch (actual) {
      if (actual !== raceError) throw actual;
    }
    throw raceError;
  }
  async #loopJoin(): Promise<void> {
    if (this.#loopsDone) await this.#loopsDone;
    else if (this.#loops.length) await Promise.allSettled(this.#loops);
  }
  #sleep(delayMs: number): Promise<void> {
    const owned = this.#abort.signal;
    const applicationSignal = this.options.application.signal;
    if (owned.aborted || applicationSignal.aborted) return Promise.resolve();
    const delay = delayMs;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(onWake, delay);
      function onWake(): void {
        cleanup();
        resolve();
      }
      function onAbort(): void {
        cleanup();
        resolve();
      }
      function cleanup(): void {
        clearTimeout(timer);
        owned.removeEventListener('abort', onAbort);
        applicationSignal.removeEventListener('abort', onAbort);
      }
      owned.addEventListener('abort', onAbort, { once: true });
      applicationSignal.addEventListener('abort', onAbort, { once: true });
    });
  }
  #abortReason(): unknown {
    const reason = this.#abort.signal.reason;
    if (reason !== undefined && reason !== null) return reason;
    return new Error('broker_runtime_shutdown');
  }
}
