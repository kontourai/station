import {
  classifyConnectionFailure,
  connectionProbeFailureReason,
} from './connectionFailureClassification';
import type { EndpointCompatibilityContext } from './environmentProfiles';
import { rankCompatibleEndpoints } from './environmentProfiles';
import type {
  AccessEndpoint,
  ConnectionFailureReason,
  ConnectionStatus,
} from './types';

/**
 * What the last run learned about one route (docs/design/station-routes.md).
 * `not-checked` is a route ranked after the one that answered: probing it too
 * would cost a request per poll and change nothing.
 */
export interface ConnectionRouteResult {
  endpointId: string;
  state: 'in-use' | 'failed' | 'blocked' | 'not-checked';
  reason?: ConnectionFailureReason;
}

export interface ConnectionHealthSnapshot {
  status: ConnectionStatus;
  checking: boolean;
  reason: ConnectionFailureReason | null;
  /**
   * Consecutive completed failing probes with this reason — where `timeout`
   * and `unreachable` count as one transient-unreachability family, so an
   * outage alternating between them keeps one accumulating streak.
   */
  failureStreak: number;
  /**
   * True when the most recent failure was classified `terminal` by
   * `classifyConnectionFailure` (station#1094 R2/R4) — a credential
   * problem, not a network blip. While blocked, this coordinator does NOT
   * schedule another automatic retry (the hot-loop-on-auth-failure bug
   * station#1094 exists to close); it stays `status: 'error'` until an
   * explicit external signal calls `trigger()` (manual "Try now", the
   * browser regaining network, or a credential change — see
   * `useConnectionStatus`'s effects).
   */
  blocked: boolean;
  /** Device-local windows that crossed the sustained-failure banner threshold. */
  failureWindows: ReadonlyArray<{
    start: string;
    end: string;
    reason: ConnectionFailureReason;
  }>;
  /** Per-route outcome of the last completed run, in probe order. */
  routes: ReadonlyArray<ConnectionRouteResult>;
  /**
   * When the last probe run finished (epoch ms), whatever its outcome; null
   * until one has. An aborted run is not a check and leaves it unchanged; a
   * supervised managed-loopback server is never probed, so it reads null.
   */
  checkedAt: number | null;
  /**
   * Completed runs, whatever their outcome; an aborted run does not count.
   * It changes once per run even where `checking` and `checkedAt` cannot
   * show one: a managed-loopback run publishes `checking` true and false in
   * one synchronous pass and reports no check time.
   */
  completedProbes: number;
}

export type ConnectionHealthFailureEvidence =
  | {
      kind: 'http';
      phase: 'handshake' | 'authenticated';
      status: number;
      code?: string;
    }
  | {
      kind: 'local-authority';
      code:
        | 'station_application_authority_required'
        | 'station_application_authority_invalid';
    };

export type ConnectionHealthCheckResult =
  | boolean
  | { ok: true; bootId?: string }
  | {
      ok: false;
      reason: ConnectionFailureReason;
      evidence?: ConnectionHealthFailureEvidence;
    };

export interface ConnectionHealthCoordinatorOptions {
  endpoints: () => readonly AccessEndpoint[];
  /** The one of them in use now; read when a check begins. */
  endpointInUse?: () => string | undefined;
  compatibility: () => EndpointCompatibilityContext;
  check: (
    endpoint: AccessEndpoint,
    signal: AbortSignal,
  ) => Promise<ConnectionHealthCheckResult>;
  onSuccess?: (
    endpoint: AccessEndpoint,
    result: { ok: true; bootId?: string },
    /** The address in use when this check began; it may have changed since. */
    searchedFrom: string | undefined,
  ) => void;
  onFailure?: (reason: ConnectionFailureReason) => void;
  pollIntervalMs?: number;
  baseRetryMs?: number;
  maxRetryMs?: number;
  jitterRatio?: number;
  random?: () => number;
}

// station#2327: `busy` joins the set because a stalled Station flaps between
// it and `timeout` from probe to probe; that is one outage, not several.
const TRANSIENT_UNREACHABILITY_REASONS: ReadonlySet<ConnectionFailureReason> =
  new Set(['timeout', 'unreachable', 'busy']);

export class ConnectionHealthCoordinator {
  private options: ConnectionHealthCoordinatorOptions;
  private listeners = new Set<() => void>();
  private snapshot: ConnectionHealthSnapshot = {
    status: 'connecting',
    checking: false,
    reason: null,
    failureStreak: 0,
    blocked: false,
    failureWindows: [],
    routes: [],
    checkedAt: null,
    completedProbes: 0,
  };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private windowOpen = false;
  private abortController: AbortController | null = null;
  private inFlight = false;
  private rerunRequested = false;
  private failureCount = 0;

  constructor(options: ConnectionHealthCoordinatorOptions) {
    this.options = options;
  }

  updateOptions(options: ConnectionHealthCoordinatorOptions): void {
    this.options = options;
  }

  getSnapshot = (): ConnectionHealthSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.trigger();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  };

  /** Reports whether a probe was started, queued behind a running probe, or skipped. */
  trigger = (): 'started' | 'queued' | 'skipped' => {
    this.clearTimer();
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    )
      return 'skipped';
    if (this.listeners.size === 0) return 'skipped';
    if (this.inFlight) {
      this.rerunRequested = true;
      return 'queued';
    }
    void this.run();
    return 'started';
  };

  stop(): void {
    this.clearTimer();
    this.abortController?.abort();
    this.abortController = null;
    this.rerunRequested = false;
  }

  /** An application request rejected this session between probes. */
  blockRejectedSession(): void {
    this.stop();
    if (this.snapshot.blocked && !this.snapshot.checking) return;
    // Preserve the last real check's time, routes and count.
    this.publish({
      ...this.snapshot,
      status: 'error',
      checking: false,
      reason: 'authentication-failed',
      blocked: true,
      failureStreak: 0,
    });
  }

  private async run(): Promise<void> {
    if (this.listeners.size === 0) return;
    this.inFlight = true;
    const controller = new AbortController();
    this.abortController = controller;
    this.publish({ ...this.snapshot, checking: true });
    const searchedFrom = this.options.endpointInUse?.();
    const selection = rankCompatibleEndpoints(
      this.options.endpoints(),
      this.options.compatibility(),
    );
    const compatible = selection.endpoints;
    // A managed loopback base is supervised by the native host; the browser
    // must not probe it and must trust the supervisor for liveness.
    if (
      compatible.length > 0 &&
      compatible.every((endpoint) => endpoint.kind === 'managed-loopback')
    ) {
      this.inFlight = false;
      if (this.abortController === controller) this.abortController = null;
      if (controller.signal.aborted || this.listeners.size === 0) {
        this.runQueuedCheck();
        return;
      }
      this.failureCount = 0;
      this.publish({
        status: 'connected',
        checking: false,
        reason: null,
        failureStreak: 0,
        blocked: false,
        failureWindows: this.snapshot.failureWindows,
        routes: compatible.map((endpoint, index) => ({
          endpointId: endpoint.id,
          state: index === 0 ? 'in-use' : 'not-checked',
        })),
        // Nothing was probed: the supervisor vouches for this server, so
        // there is no check time to report, including an earlier probe's.
        checkedAt: null,
        completedProbes: this.snapshot.completedProbes + 1,
      });
      this.schedule(this.options.pollIntervalMs ?? 10_000);
      this.runQueuedCheck();
      return;
    }
    let connected: AccessEndpoint | null = null;
    let success: { ok: true; bootId?: string } = { ok: true };
    // station#3297: every default in this method used to be 'unreachable',
    // which names a network condition. None of the three had observed one.
    // A run with no compatible endpoint and no classified incompatibility has
    // simply not learned anything yet.
    let reason: ConnectionFailureReason =
      selection.failures.values().next().value ?? 'undetermined';
    const routes = new Map<string, ConnectionRouteResult>(
      compatible.map((endpoint) => [
        endpoint.id,
        { endpointId: endpoint.id, state: 'not-checked' },
      ]),
    );
    for (const [endpointId, failure] of selection.failures) {
      routes.set(endpointId, { endpointId, state: 'blocked', reason: failure });
    }
    for (const endpoint of compatible) {
      try {
        const result = await this.options.check(endpoint, controller.signal);
        if (result === true || (typeof result === 'object' && result.ok)) {
          connected = endpoint;
          success = result === true ? { ok: true } : result;
          routes.set(endpoint.id, { endpointId: endpoint.id, state: 'in-use' });
          break;
        }
        // A bare `false` is a check that failed without saying why — the
        // shape `ConnectionManagerModal`'s own prop doc has warned about
        // since station#1094 ("a reachable Station that rejects the
        // credential answers 401, and reporting that as 'unreachable' sends
        // the user to check an address that is fine"). This is the site that
        // did it. Report the absence of a reason as one.
        reason =
          result === false || typeof result !== 'object'
            ? 'undetermined'
            : connectionProbeFailureReason(result);
        routes.set(endpoint.id, {
          endpointId: endpoint.id,
          state: 'failed',
          reason,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          this.inFlight = false;
          if (this.abortController === controller) this.abortController = null;
          this.runQueuedCheck();
          return;
        }
        // Both probes catch their own transport failures and return a reason,
        // so anything thrown past them is unrecognized — not evidence of an
        // unreachable host. A timeout is the one exception that identifies
        // itself.
        reason =
          error instanceof DOMException && error.name === 'TimeoutError'
            ? 'timeout'
            : 'undetermined';
        routes.set(endpoint.id, {
          endpointId: endpoint.id,
          state: 'failed',
          reason,
        });
      }
    }
    const routeResults = [...routes.values()];
    this.inFlight = false;
    if (this.abortController === controller) this.abortController = null;
    if (controller.signal.aborted || this.listeners.size === 0) {
      this.runQueuedCheck();
      return;
    }
    if (connected) {
      this.failureCount = 0;
      this.options.onSuccess?.(connected, success, searchedFrom);
      this.publish({
        status: 'connected',
        checking: false,
        reason: null,
        failureStreak: 0,
        blocked: false,
        failureWindows: this.closeFailureWindow(),
        routes: routeResults,
        checkedAt: Date.now(),
        completedProbes: this.snapshot.completedProbes + 1,
      });
      this.schedule(this.options.pollIntervalMs ?? 10_000);
    } else {
      this.failureCount += 1;
      this.options.onFailure?.(reason);
      // station#1094 R2/R4: a terminal failure (currently just
      // 'authentication-failed') stops the automatic retry ladder dead —
      // no schedule() call — so this coordinator never hot-loops against a
      // stale credential. It stays put until an explicit external signal
      // reaches trigger() (see the ConnectionHealthSnapshot.blocked doc).
      const blocked = classifyConnectionFailure(reason) === 'terminal';
      // timeout and unreachable are one transient-unreachability family: an
      // outage whose probes alternate between them must accumulate ONE
      // streak, or the banner threshold would reset on every alternation
      // and flicker (sol review of #2630, finding 4).
      const previousReason =
        this.snapshot.status === 'error' ? this.snapshot.reason : null;
      const continuesStreak =
        previousReason !== null &&
        (previousReason === reason ||
          (TRANSIENT_UNREACHABILITY_REASONS.has(previousReason) &&
            TRANSIENT_UNREACHABILITY_REASONS.has(reason)));
      const failureStreak = continuesStreak
        ? this.snapshot.failureStreak + 1
        : 1;
      let failureWindows: Array<{
        start: string;
        end: string;
        reason: ConnectionFailureReason;
      }> = [...this.snapshot.failureWindows];
      if (failureStreak === 3) {
        failureWindows = [
          ...failureWindows,
          {
            start: new Date().toISOString(),
            end: new Date().toISOString(),
            reason,
          },
        ].slice(-20);
        this.windowOpen = true;
      } else if (this.windowOpen) {
        // The outage continues past the threshold: keep the open window's
        // end current so a crash mid-outage still reads a truthful span.
        const last = failureWindows.at(-1);
        if (last)
          failureWindows[failureWindows.length - 1] = {
            ...last,
            end: new Date().toISOString(),
          };
      }
      this.publish({
        status: 'error',
        checking: false,
        reason,
        failureStreak,
        blocked,
        failureWindows,
        routes: routeResults,
        checkedAt: Date.now(),
        completedProbes: this.snapshot.completedProbes + 1,
      });
      if (!blocked) this.schedule(this.retryDelay());
    }
    this.runQueuedCheck();
  }

  private runQueuedCheck(): void {
    if (this.rerunRequested) {
      this.rerunRequested = false;
      this.trigger();
    }
  }

  private retryDelay(): number {
    const base = this.options.baseRetryMs ?? 500;
    const cap = this.options.maxRetryMs ?? 30_000;
    const jitter = this.options.jitterRatio ?? 0.2;
    const raw = Math.min(cap, base * 2 ** Math.max(0, this.failureCount - 1));
    const random = this.options.random?.() ?? Math.random();
    return Math.min(cap, Math.round(raw * (1 - jitter + random * jitter * 2)));
  }

  private schedule(delay: number): void {
    this.clearTimer();
    // useConnectionStatus owns foreground recovery, including native resumes.
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    )
      return;
    this.timer = setTimeout(this.trigger, delay);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private closeFailureWindow(): ReadonlyArray<{
    start: string;
    end: string;
    reason: ConnectionFailureReason;
  }> {
    // Only an OPEN window closes; ordinary successful polling after a
    // recovery must never rewrite a historical window's end (sol review,
    // finding 3).
    if (!this.windowOpen) return this.snapshot.failureWindows;
    this.windowOpen = false;
    const windows = [...this.snapshot.failureWindows];
    const last = windows.at(-1);
    if (last)
      windows[windows.length - 1] = { ...last, end: new Date().toISOString() };
    return windows;
  }

  private publish(snapshot: ConnectionHealthSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
