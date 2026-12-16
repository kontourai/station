/**
 * Detection for pull request agent feedback: one bounded forge read per
 * claimed pull request when it is due, riding the built-in scheduler's
 * existing minute tick (no timer of its own), on its own single flight so a
 * slow read never holds the scheduler's automation chain.
 *
 * Which pull requests: claimed, a switch that sends or review of each new
 * head is on (`pullRequestFeedbackActive`), not closed, and
 * the owning conversation's agent has not stopped. At most
 * `MAX_PER_TICK` per tick, oldest due first, inside a deadline; a read the
 * deadline cut is still marked read, so one slow pull request cannot sort
 * first forever.
 *
 * Cadence per pull request (`next_due_at`): every 2 minutes while its
 * agent had a turn in the last 2 hours or feedback is waiting; every 15
 * minutes once nothing changed for an hour; otherwise every 10. When the
 * owning agent's turn ends, that conversation's pull requests are read
 * again at once, at most once a minute each, so a push is seen before
 * anything stale is sent. A closed or merged pull request is read every six
 * hours, and watched again if it reopens. A claim whose pull request is no
 * longer linked to its conversation is released, not read.
 *
 * Not signed in to the forge: that host backs off 15 minutes (in memory)
 * and the claim reads `unavailable`; switches stay on. Rate limited: every
 * read backs off 15 minutes.
 */
import { createHash } from 'node:crypto';
import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  PullRequestFeedbackObservation,
  PullRequestFeedbackObservationResult,
} from '@kontourai/station-contracts/pull-request-feedback';
import {
  pullRequestFeedbackActive,
  pullRequestFeedbackKey,
} from '@kontourai/station-contracts/pull-request-feedback';
import type { IPullRequestProvider } from '@kontourai/station-contracts/pull-request-provider';
import { errorMessage } from '../../utils/error-message.js';
import type {
  FeedbackSessionState,
  PullRequestFeedbackDelivery,
} from './pull-request-feedback-delivery.js';
import type {
  PullRequestFeedbackClaim,
  PullRequestFeedbackStore,
} from './pull-request-feedback-store.js';

const MINUTE = 60_000;
export const MAX_PER_TICK = 20;
const TICK_DEADLINE_MS = 60_000;
const BACKOFF_MS = 15 * MINUTE;
const ACTIVE_WINDOW_MS = 2 * 60 * MINUTE;
const ACTIVE_INTERVAL_MS = 2 * MINUTE;
const QUIET_INTERVAL_MS = 15 * MINUTE;
const DEFAULT_INTERVAL_MS = 10 * MINUTE;
const QUIET_AFTER_MS = 60 * MINUTE;
const TURN_END_DEBOUNCE_MS = MINUTE;
/** A closed or merged pull request is read this rarely, in case it reopens. */
const CLOSED_INTERVAL_MS = 6 * 60 * MINUTE;

export interface PullRequestFeedbackPollerPorts {
  enabled(): boolean;
  store(): PullRequestFeedbackStore | undefined;
  providers(): readonly Pick<
    IPullRequestProvider,
    'id' | 'canServeHost' | 'getFeedbackObservation'
  >[];
  statusWatches?(): readonly {
    prKey: string;
    identity: PullRequestLinkIdentity;
  }[];
  observeStatus?(
    prKey: string,
    observation: PullRequestFeedbackObservation,
  ): void;
  session(conversationId: string): FeedbackSessionState;
  /** When the owning conversation's newest turn started or ended. */
  lastTurnAt(conversationId: string): number | undefined;
  delivery(): PullRequestFeedbackDelivery | undefined;
  /**
   * Station's review of each new head, considered after delivery decided
   * (a message it queued keeps the agent busy, so no review starts under
   * it). Never throws.
   */
  headReview?():
    | { consider(conversationId: string): Promise<void> }
    | undefined;
  /** The head review preview: while off, `reviewEachHead` alone reads nothing. */
  headReviewEnabled?(): boolean;
  /** As the delivery's: a claim no longer linked is released, not read. */
  linked?(conversationId: string): readonly PullRequestLinkIdentity[];
  /**
   * Project defaults' Task-branch discovery, first on each tick, inside the
   * same deadline and backoff: `rate-limited` backs every read off.
   */
  discover?(input: {
    now: number;
    signal: AbortSignal;
  }): Promise<'ok' | 'rate-limited'>;
  /**
   * #5105: told which pull requests one poll (or one refresh) saw merge,
   * and for which chats. Called once, after that poll's deliveries and head
   * reviews have finished, and only when it saw at least one merge; never
   * during a read. What it does or throws reaches no read and no delivery.
   */
  onMerged?(reports: readonly MergedPullRequestReport[]): void;
  readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  now?(): number;
  deadlineMs?: number;
}

/**
 * #5105: one merge the Station saw happen. The stored observation of
 * `prKey` was not merged and the read that replaced it is. A first read that
 * is already merged is not one: there was nothing stored to change.
 */
export interface MergedPullRequestReport {
  prKey: string;
  /**
   * The chat that held the pull request's claim when the change was
   * written: read from the claim store at that moment, not when the forge
   * read began.
   */
  conversationIds: string[];
}

export interface PullRequestFeedbackPollSummary {
  outcome: 'disabled' | 'polled' | 'stopped' | 'backing-off';
  read: number;
}

/** Feedback inputs that can keep a claim active. Display-only changes do not. */
function observationDigest(observation: PullRequestFeedbackObservation) {
  const { observedAt: _observedAt, snapshot, ...rest } = observation;
  return createHash('sha256')
    .update(
      JSON.stringify({
        ...rest,
        queueRemovalId:
          snapshot?.landing?.state === 'removed'
            ? snapshot.landing.id
            : undefined,
      }),
    )
    .digest('hex');
}

export class PullRequestFeedbackPoller {
  private inFlight: Promise<unknown> | undefined;
  private backoffUntil = 0;
  private readonly hostBackoff = new Map<string, number>();
  private readonly refreshing = new Set<string>();
  private readonly closing = new AbortController();

  constructor(private readonly ports: PullRequestFeedbackPollerPorts) {}

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  /** Start a poll on its own single flight; never waits for it. */
  tick(input: { now: number; signal: AbortSignal }): void {
    if (this.inFlight || this.closing.signal.aborted) return;
    this.inFlight = this.poll({
      now: input.now,
      signal: AbortSignal.any([input.signal, this.closing.signal]),
    })
      .catch((error) =>
        this.ports.logger.warn('Pull request feedback poll failed', {
          error: errorMessage(error),
        }),
      )
      .finally(() => {
        this.inFlight = undefined;
      });
  }

  settled(): Promise<unknown> {
    return this.inFlight ?? Promise.resolve();
  }

  async close(): Promise<void> {
    this.closing.abort(new Error('Pull request feedback is stopping'));
    await this.settled();
    await Promise.allSettled(this.observations.values());
  }

  private readonly statusDue = new Map<string, number>();

  private headReviewOn(): boolean {
    return this.ports.headReviewEnabled?.() ?? false;
  }

  /**
   * #5105: passes on the merges one poll saw, after its deliveries and head
   * reviews. With none it calls nothing. Never throws.
   */
  private reportMerged(merged: readonly MergedPullRequestReport[]): void {
    if (merged.length === 0) return;
    try {
      this.ports.onMerged?.(merged);
    } catch (error) {
      this.ports.logger.warn('Merged pull requests were not passed on', {
        error: errorMessage(error),
      });
    }
  }

  /** Whether a claim is read at all; the lifecycle read is last (it costs most). */
  private polled(claim: PullRequestFeedbackClaim): boolean {
    return (
      pullRequestFeedbackActive(claim.settings, this.headReviewOn()) &&
      this.ports.session(claim.conversationId).state !== 'stopped'
    );
  }

  /** Whether the claim's pull request is still linked to its conversation. */
  private async stillLinked(
    store: PullRequestFeedbackStore,
    claim: PullRequestFeedbackClaim,
    cache: Map<string, Set<string>>,
    now: number,
  ): Promise<boolean> {
    if (!this.ports.linked) return true;
    let keys = cache.get(claim.conversationId);
    if (!keys) {
      keys = new Set(
        this.ports.linked(claim.conversationId).map(pullRequestFeedbackKey),
      );
      cache.set(claim.conversationId, keys);
    }
    if (keys.has(claim.prKey)) return true;
    store.releaseClaim(claim.prKey, new Date(now).toISOString());
    return false;
  }

  /** One read, unless another read of the same pull request is running. */
  private async readOnce(
    store: PullRequestFeedbackStore,
    claim: PullRequestFeedbackClaim,
    now: number,
    signal: AbortSignal,
    merged: MergedPullRequestReport[],
  ): Promise<'observed' | 'unavailable' | 'rate-limited' | 'busy'> {
    if (this.refreshing.has(claim.prKey)) return 'busy';
    this.refreshing.add(claim.prKey);
    try {
      return await this.read(store, claim, now, signal, merged);
    } finally {
      this.refreshing.delete(claim.prKey);
    }
  }

  async poll(input: {
    now: number;
    signal: AbortSignal;
  }): Promise<PullRequestFeedbackPollSummary> {
    if (!this.ports.enabled()) return { outcome: 'disabled', read: 0 };
    if (input.now < this.backoffUntil)
      return { outcome: 'backing-off', read: 0 };
    const store = this.ports.store();
    if (!store) return { outcome: 'stopped', read: 0 };
    store.prune(input.now);
    const deadline = AbortSignal.timeout(
      this.ports.deadlineMs ?? TICK_DEADLINE_MS,
    );
    const signal = AbortSignal.any([input.signal, deadline]);
    // Before the reads: a pull request claimed now is read this tick.
    if (
      (await this.ports.discover?.({ now: input.now, signal })) ===
      'rate-limited'
    ) {
      this.backoffUntil = input.now + BACKOFF_MS;
      return { outcome: 'backing-off', read: 0 };
    }
    const due = store
      .allClaims()
      .filter((claim) =>
        pullRequestFeedbackActive(claim.settings, this.headReviewOn()),
      )
      .map((claim) => ({ claim, at: store.nextDueAt(claim.prKey) }))
      .filter(({ at }) => at <= input.now)
      .sort((a, b) => a.at - b.at)
      .filter(({ claim }) => this.polled(claim))
      .slice(0, MAX_PER_TICK);
    const touched = new Set<string>();
    const linked = new Map<string, Set<string>>();
    // #5105: the merges this poll sees, kept until its deliveries are done.
    const merged: MergedPullRequestReport[] = [];
    let read = 0;
    for (const { claim } of due) {
      if (signal.aborted) break;
      if (!(await this.stillLinked(store, claim, linked, input.now))) continue;
      const outcome = await this.readOnce(
        store,
        claim,
        input.now,
        signal,
        merged,
      );
      if (outcome === 'busy') continue;
      read += 1;
      touched.add(claim.conversationId);
      if (outcome === 'rate-limited') {
        this.backoffUntil = input.now + BACKOFF_MS;
        this.ports.logger.warn('Pull request feedback paused: rate limited', {
          until: new Date(this.backoffUntil).toISOString(),
        });
        break;
      }
    }
    read += await this.pollStatusWatches(
      input.now,
      signal,
      MAX_PER_TICK - read,
    );
    for (const conversationId of touched) {
      await this.ports.delivery()?.deliver(conversationId);
      await this.ports.headReview?.()?.consider(conversationId);
    }
    this.reportMerged(merged);
    return {
      outcome: signal.aborted
        ? 'stopped'
        : input.now < this.backoffUntil
          ? 'backing-off'
          : 'polled',
      read,
    };
  }

  /**
   * Read a conversation's pull requests again now (at most once a minute
   * each), then decide: when its agent's turn ends, and when a person turns
   * feedback on. Never throws.
   */
  async refresh(conversationId: string): Promise<void> {
    try {
      const store = this.ports.store();
      if (!store || !this.ports.enabled()) return;
      const now = this.now();
      if (now < this.backoffUntil) {
        await this.ports.delivery()?.deliver(conversationId);
        return;
      }
      const linked = new Map<string, Set<string>>();
      const merged: MergedPullRequestReport[] = [];
      for (const claim of store.claimsForConversation(conversationId)) {
        // A closed pull request is only read on its six-hourly re-read.
        if (claim.condition?.state === 'closed' || !this.polled(claim))
          continue;
        if (!(await this.stillLinked(store, claim, linked, now))) continue;
        const last = store.observation(claim.prKey);
        if (last && now - Date.parse(last.observedAt) < TURN_END_DEBOUNCE_MS)
          continue;
        await this.readOnce(
          store,
          claim,
          now,
          AbortSignal.any([
            this.closing.signal,
            AbortSignal.timeout(this.ports.deadlineMs ?? TICK_DEADLINE_MS),
          ]),
          merged,
        );
      }
      await this.ports.delivery()?.deliver(conversationId);
      await this.ports.headReview?.()?.consider(conversationId);
      this.reportMerged(merged);
    } catch (error) {
      this.ports.logger.warn('Pull request feedback refresh failed', {
        conversationId,
        error: errorMessage(error),
      });
    }
  }

  /** All consumers share the bounded provider read. Only the feedback path owns fixes. */
  private readonly observations = new Map<
    string,
    Promise<PullRequestFeedbackObservationResult>
  >();
  private readObservation(
    identity: PullRequestLinkIdentity,
    signal: AbortSignal,
  ) {
    const key = pullRequestFeedbackKey(identity);
    const existing = this.observations.get(key);
    if (existing) return existing;
    const read = this.fetchObservation(identity, signal).finally(() =>
      this.observations.delete(key),
    );
    this.observations.set(key, read);
    return read;
  }

  async baseline(identity: PullRequestLinkIdentity) {
    const now = this.now();
    const host = identity.host.toLowerCase();
    if (
      !this.ports.enabled() ||
      this.closing.signal.aborted ||
      now < this.backoffUntil ||
      now < (this.hostBackoff.get(host) ?? 0)
    )
      return;
    const signal = AbortSignal.any([
      this.closing.signal,
      AbortSignal.timeout(this.ports.deadlineMs ?? TICK_DEADLINE_MS),
    ]);
    const result = await this.readObservation(identity, signal);
    if (signal.aborted || !this.ports.enabled()) return;
    if (result.state === 'unavailable') {
      if (result.cause === 'credentials')
        this.hostBackoff.set(host, now + BACKOFF_MS);
      if (result.cause === 'rate-limited') this.backoffUntil = now + BACKOFF_MS;
      return;
    }
    const key = pullRequestFeedbackKey(identity);
    this.statusDue.set(key, now + ACTIVE_INTERVAL_MS);
    return result.observation;
  }

  private async fetchObservation(
    identity: PullRequestLinkIdentity,
    signal: AbortSignal,
  ): Promise<PullRequestFeedbackObservationResult> {
    const host = identity.host.toLowerCase();
    const provider = this.ports
      .providers()
      .find(
        (candidate) =>
          candidate.id === identity.provider &&
          candidate.canServeHost(host) &&
          candidate.getFeedbackObservation,
      );
    let result: PullRequestFeedbackObservationResult;
    if (!provider?.getFeedbackObservation)
      result = {
        state: 'unavailable',
        cause: 'unsupported',
        reason: 'This forge has no feedback read.',
      };
    else
      try {
        result = await provider.getFeedbackObservation(
          { host, repository: identity.repository },
          identity.ref,
          signal,
        );
      } catch (error) {
        result = {
          state: 'unavailable',
          cause: 'error',
          reason: errorMessage(error),
        };
      }
    return result;
  }

  private async pollStatusWatches(
    now: number,
    signal: AbortSignal,
    capacity: number,
  ): Promise<number> {
    const watches = this.ports.statusWatches?.() ?? [];
    const liveKeys = new Set(watches.map(({ prKey }) => prKey));
    for (const prKey of this.statusDue.keys())
      if (!liveKeys.has(prKey)) this.statusDue.delete(prKey);
    let read = 0;
    for (const { prKey, identity } of watches) {
      if (signal.aborted || read >= capacity || now < this.backoffUntil) break;
      if (this.refreshing.has(prKey) || now < (this.statusDue.get(prKey) ?? 0))
        continue;
      const host = identity.host.toLowerCase();
      if (now < (this.hostBackoff.get(host) ?? 0)) continue;
      this.refreshing.add(prKey);
      try {
        read += 1;
        const result = await this.readObservation(identity, signal);
        this.statusDue.set(prKey, now + ACTIVE_INTERVAL_MS);
        if (result.state === 'unavailable') {
          if (result.cause === 'credentials')
            this.hostBackoff.set(host, now + BACKOFF_MS);
          if (result.cause === 'rate-limited')
            this.backoffUntil = now + BACKOFF_MS;
        } else {
          this.ports.observeStatus?.(prKey, result.observation);
        }
      } finally {
        this.refreshing.delete(prKey);
      }
    }
    return read;
  }

  private async read(
    store: PullRequestFeedbackStore,
    claim: PullRequestFeedbackClaim,
    now: number,
    signal: AbortSignal,
    merged: MergedPullRequestReport[],
  ): Promise<'observed' | 'unavailable' | 'rate-limited'> {
    const host = claim.identity.host.toLowerCase();
    const prior = store.observation(claim.prKey);
    const markDue = (at: number) => store.setNextDueAt(claim.prKey, at);
    if ((this.hostBackoff.get(host) ?? 0) > now) {
      markDue(this.hostBackoff.get(host)!);
      return 'unavailable';
    }
    const result = await this.readObservation(claim.identity, signal);
    if (result.state === 'unavailable') {
      if (result.cause === 'credentials')
        this.hostBackoff.set(host, now + BACKOFF_MS);
      if (result.cause !== 'rate-limited')
        store.setCondition(claim.prKey, {
          state: 'unavailable',
          cause: result.cause,
        });
      markDue(now + BACKOFF_MS);
      return result.cause === 'rate-limited' ? 'rate-limited' : 'unavailable';
    }
    const observation = result.observation;
    const digest = observationDigest(observation);
    const observedAt = new Date(now).toISOString();
    const unchangedSince =
      prior && prior.digest === digest ? prior.unchangedSince : observedAt;
    // A read that started earlier than one already stored says less.
    const latest = store.observation(claim.prKey);
    if (latest && Date.parse(latest.observedAt) > now) return 'observed';
    if (this.ports.statusWatches) {
      this.statusDue.set(claim.prKey, now + ACTIVE_INTERVAL_MS);
      this.ports.observeStatus?.(claim.prKey, observation);
    }
    if (
      claim.condition?.state === 'unavailable' ||
      (claim.condition?.state === 'closed' && observation.state === 'OPEN')
    )
      store.setCondition(claim.prKey, null);
    if (observation.state !== 'OPEN' && claim.condition?.state !== 'closed')
      store.setCondition(claim.prKey, { state: 'closed', at: observedAt });
    const lastTurn = this.ports.lastTurnAt(claim.conversationId);
    const waiting =
      store
        .pendingDeliveries(claim.conversationId)
        .some((delivery) => delivery.prKey === claim.prKey) ||
      !!store.openBatch(claim.conversationId);
    const interval =
      observation.state !== 'OPEN'
        ? CLOSED_INTERVAL_MS
        : waiting ||
            (lastTurn !== undefined && now - lastTurn < ACTIVE_WINDOW_MS)
          ? ACTIVE_INTERVAL_MS
          : now - Date.parse(unchangedSince) >= QUIET_AFTER_MS
            ? QUIET_INTERVAL_MS
            : DEFAULT_INTERVAL_MS;
    // When each check was first seen incomplete on this head, so a check
    // that never finishes stops holding the rest (`checksStillRunning`).
    const priorSince =
      prior?.observation.headSha === observation.headSha
        ? (prior.incompleteSince ?? {})
        : {};
    const incompleteSince = Object.fromEntries(
      observation.checks
        .filter((check) => !check.completed)
        .map((check) => [check.name, priorSince[check.name] ?? observedAt]),
    );
    // When this head was first seen, so a head review waits for a second
    // read (or a finished turn) before it starts: a push often follows
    // another within the same turn.
    const headFirstSeenAt =
      prior?.observation.headSha === observation.headSha
        ? (prior.headFirstSeenAt ?? prior.observedAt)
        : observedAt;
    store.writeObservation(claim.prKey, {
      observation,
      observedAt,
      unchangedSince,
      ...(Object.keys(incompleteSince).length ? { incompleteSince } : {}),
      digest,
      headFirstSeenAt,
    });
    markDue(now + interval);
    // #5105: after the write, and only for a change the Station saw: an
    // observation that was stored and was not merged, replaced by one that
    // is. A first read that is already merged adds nothing, and neither
    // does reading a merged pull request again. Only a line is added to
    // this poll's list: nothing is called and no file is read here.
    //
    // The chat named is the one that holds the claim now, read from the
    // claim store in this same step as the observation write, with nothing
    // awaited in between. `claim` was read before the forge was asked and
    // may have moved to another chat since; a claim that is gone names none.
    if (
      latest !== undefined &&
      latest.observation.state !== 'MERGED' &&
      observation.state === 'MERGED'
    ) {
      const claimant = store.claim(claim.prKey)?.conversationId;
      if (claimant !== undefined)
        merged.push({ prKey: claim.prKey, conversationIds: [claimant] });
    }
    return 'observed';
  }
}
