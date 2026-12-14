import { ATTENTION_REQUEST_MAX_BYTES } from '@kontourai/station-contracts/attention';
import { isAcpFamilyEngine } from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
} from '@kontourai/station-contracts/runtime-events';
import {
  assertPositiveTurnStartIndex,
  POSITIVE_TURN_START_INDEX,
  POSITIVE_TURN_START_SQL,
} from '../../domain/migrations/019-positive-turn-start-index.js';
import { PROVIDER_PROVEN_FINISH_REASONS } from '../../providers/finish-reason-authority.js';
import { restoreApprovalDecisions } from './approval-choices.js';
import type { PersistedRuntimeEvent } from './event-store.js';
import type { SqliteDatabase } from './sqlite-database.js';

export const LIFECYCLE_METHODS = [
  'request.resolved',
  'runtime.error',
  'session.exited',
  'session.state-changed',
  'turn.aborted',
  'turn.completed',
  'turn.started',
] as const;

// archive#4466 review remediation: the exact set of methods
// `listSessionProjectionEventsForThreads` ranks — every method any slot in
// `listSessionProjectionEvents`'s fold looks up by name (`LIFECYCLE_METHODS`
// plus `flow.run-attached`/`policy.hooks-attached`/`session.started`/
// `session.configured`). Deliberately NOT "every method" — the whole point
// of ranking by `(thread_id, method)` instead of `(thread_id)` alone is that
// a thread's un-listed methods (`content.text-delta`, tool events, ...) are
// never read, so a 50,000-delta transcript costs the same as a two-event
// thread.
const PROJECTION_FOLD_METHODS = [
  'flow.run-attached',
  'policy.hooks-attached',
  'session.started',
  'session.configured',
  'turn.started',
  'request.resolved',
  'runtime.error',
  'session.exited',
  'session.state-changed',
  'turn.aborted',
  'turn.completed',
] as const;

// archive#4466: SQLite's bound-parameter ceiling (SQLITE_MAX_VARIABLE_NUMBER,
// commonly 32766) bounds how many `?` placeholders one statement can hold.
// Chunking every `thread_id IN (...)` batch at this size keeps the ceiling
// structurally unreachable regardless of how many threads a caller requests
// — tested directly (archive#4466 review remediation) rather than trusted.
export const EVENT_STORE_BATCH_CHUNK_SIZE = 500;

/** The latest and/or first row for one `(threadId, method)` pair. */
interface RankedMethodFact {
  latest?: PersistedRuntimeEvent;
  first?: PersistedRuntimeEvent;
}

/**
 * Encode the full selected identity without delimiter collisions; legacy
 * native-only selections retain an absent invocation discriminator.
 */
function pairKey(
  threadId: string,
  turnId: string,
  invocationId?: string,
): string {
  return JSON.stringify([threadId, turnId, invocationId ?? null]);
}

/**
 * A turn start with a typed prompt: non-blank inline text, or a prompt
 * stored out of line (which ingress only does for a long one).
 */
export const PROMPTED_TURN_SQL = `((typeof(json_extract(payload, '$.prompt')) = 'text'
       AND trim(json_extract(payload, '$.prompt')) != '')
    OR json_extract(payload, '$.prompt."$stationContent"') = 1)`;

export function readCanonicalEventPayload(
  payload: string,
  omitTranscriptBodies = false,
): CanonicalRuntimeEvent {
  const event = JSON.parse(payload);
  if (omitTranscriptBodies && event !== null && typeof event === 'object') {
    // SQLite returns the raw legacy row when it cannot parse its nesting.
    delete event.prompt;
    delete event.attachments;
    delete event.outputText;
    delete event.delta;
  }
  return event?.method === 'request.opened'
    ? restoreApprovalDecisions(event)
    : event;
}

export function mapPersistedEventRow(value: unknown): PersistedRuntimeEvent {
  const row = value as {
    id: string;
    provider: string;
    thread_id: string;
    turn_id: string | null;
    method: string;
    payload: string;
    created_at: string;
    observed_at?: string | null;
    sequence: number;
    global_sequence: number;
  };
  return {
    id: row.id,
    provider: row.provider,
    threadId: row.thread_id,
    turnId: row.turn_id ?? undefined,
    method: row.method,
    payload: readCanonicalEventPayload(row.payload),
    createdAt: row.created_at,
    ...(row.observed_at ? { observedAt: row.observed_at } : {}),
    sequence: row.sequence,
    globalSequence: row.global_sequence,
  };
}

// Keep the transactional reader and the worker on exactly the same fold.
// A worker never opens an EventStore, runs migrations or touches attachment files.
export abstract class SessionProjectionReader {
  protected abstract readonly db: SqliteDatabase;
  protected abstract readStatement(
    sql: string,
  ): ReturnType<SqliteDatabase['prepare']>;
  protected abstract mapEventRow(row: unknown): PersistedRuntimeEvent;
  protected projectionPayloadSql(bounded: boolean, alias = ''): string {
    const column = `${alias}payload`;
    return bounded
      ? `CASE WHEN LENGTH(CAST(${column} AS BLOB)) <= ${ATTENTION_REQUEST_MAX_BYTES} THEN ${column} END AS payload`
      : column;
  }

  private fetchPositiveTurnStarted(
    threadIds: readonly string[],
  ): Map<string, PersistedRuntimeEvent> {
    assertPositiveTurnStartIndex(this.db);
    const result = new Map<string, PersistedRuntimeEvent>();
    for (const chunk of this.chunkArray(
      threadIds,
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      const rows = this.db
        .prepare(
          `WITH start_identity_threads(thread_id) AS (VALUES ${chunk.map(() => '(?)').join(', ')})
         SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.sequence, event.global_sequence
         FROM start_identity_threads JOIN orchestration_events AS event ON event.rowid = (
           SELECT rowid FROM orchestration_events INDEXED BY ${POSITIVE_TURN_START_INDEX} WHERE thread_id = start_identity_threads.thread_id
             AND method = 'turn.started' AND (${POSITIVE_TURN_START_SQL}) ORDER BY sequence DESC LIMIT 1
         )`,
        )
        .all(...chunk);
      for (const row of rows) {
        const event = this.mapEventRow(row);
        result.set(event.threadId, event);
      }
    }
    return result;
  }

  /**
   * Whether a `turn.completed` that PROVES recovery exists strictly after
   * `sequence` on this thread — `finishReason` in
   * {@link PROVIDER_PROVEN_FINISH_REASONS} (allowlist; an absent or
   * unlisted reason proves nothing — fail closed). Backs the session-scoped
   * `runtime.error` supersession rule for BOTH folds:
   * {@link latestCurrentTurnRuntimeErrorEvent} and the batched mirror in
   * {@link listSessionProjectionEventsForThreads} — one implementation so
   * the single-thread and batched projections cannot disagree (archive#3485
   * review BLOCK 1: the first version fixed only the single-thread path,
   * and the Activity list kept reporting `failed` for a session the detail
   * view showed recovered).
   *
   * Cost: one `LIMIT 1` probe over
   * `idx_events_history_projection(thread_id, method, sequence)`, with the
   * JSON residual applied only to rows already matching
   * `(thread_id, 'turn.completed', > sequence)`. It runs only for a thread
   * whose LATEST `runtime.error` is session-scoped — including indefinitely
   * after recovery, since that row stays the thread's latest error forever;
   * that steady state is one indexed probe per projection read, accepted
   * rather than cached because caching a verdict here would be a second
   * place the answer could go stale.
   */
  protected hasProvenTurnCompletionAfter(
    threadId: string,
    sequence: number,
  ): boolean {
    const reasons = [...PROVIDER_PROVEN_FINISH_REASONS];
    const placeholders = reasons.map(() => '?').join(', ');
    const row = this.db
      .prepare(
        `SELECT 1
         FROM orchestration_events
         WHERE thread_id = ? AND method = 'turn.completed'
           AND sequence > ?
           AND json_extract(payload, '$.finishReason') IN (${placeholders})
         LIMIT 1`,
      )
      .get(threadId, sequence, ...reasons);
    return Boolean(row);
  }

  /**
   * A late cancellation can evict both a legacy ACP failure and an earlier
   * proven recovery from the latest-terminal slots. Only probe that exact
   * turn when those slots show a weak terminal, using its indexed history.
   */
  protected displacedTurnOutcomeFacts(
    terminal: PersistedRuntimeEvent | undefined,
    completion: PersistedRuntimeEvent | undefined,
    error: PersistedRuntimeEvent | undefined,
    bounded = false,
  ): PersistedRuntimeEvent[] {
    if (!terminal?.turnId) return [];
    if (
      terminal.payload.method === 'turn.completed' &&
      PROVIDER_PROVEN_FINISH_REASONS.has(terminal.payload.finishReason ?? '')
    )
      return [];
    const readCompletion = (
      filter: string,
      after: number,
      parameters: string[],
    ) => {
      const row = this.readStatement(
        `SELECT id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, observed_at, sequence, global_sequence
          FROM orchestration_events
          WHERE thread_id = ? AND turn_id = ? AND method = 'turn.completed'
          AND sequence > ? AND sequence < ?
          AND json_extract(payload, '$.invocationId') IS ?
          AND ${filter}
          ORDER BY sequence DESC LIMIT 1`,
      ).get(
        terminal.threadId,
        terminal.turnId,
        after,
        terminal.sequence,
        terminal.payload.invocationId ?? null,
        ...parameters,
      );
      return row ? this.mapEventRow(row) : undefined;
    };
    const legacyFailure =
      completion?.payload.method === 'turn.completed' &&
      completion.payload.finishReason === 'cancelled' &&
      isAcpFamilyEngine(completion.provider)
        ? readCompletion(
            "json_extract(payload, '$.finishReason') = 'other' AND (provider = 'acp' OR length(json_extract(payload, '$.stopReason')) > 0)",
            0,
            [],
          )
        : undefined;
    const recordedFailure =
      error?.payload.method === 'runtime.error' &&
      error.turnId === terminal.turnId &&
      error.payload.invocationId === terminal.payload.invocationId &&
      !isDeferredRetriableTurnError(error.payload)
        ? error
        : undefined;
    const failureSequence = Math.max(
      legacyFailure?.sequence ?? 0,
      recordedFailure?.sequence ?? 0,
    );
    const reasons = [...PROVIDER_PROVEN_FINISH_REASONS];
    const recovery =
      failureSequence > 0 &&
      failureSequence < terminal.sequence &&
      !(
        completion?.payload.method === 'turn.completed' &&
        PROVIDER_PROVEN_FINISH_REASONS.has(
          completion.payload.finishReason ?? '',
        )
      )
        ? readCompletion(
            `json_extract(payload, '$.finishReason') IN (${reasons.map(() => '?').join(', ')})`,
            failureSequence,
            reasons,
          )
        : undefined;
    return [legacyFailure, recovery].filter((row) => row !== undefined);
  }

  /**
   * #3071: the turn facts `requestIdsSettledByTurnAbort` needs for a thread's
   * unresolved requests, so the bounded projection settles exactly what the
   * full log does. The other slots keep only the LATEST turn's start and
   * terminal; a request orphaned by an earlier turn would otherwise read
   * open again as soon as a newer turn started.
   *
   * Two reads, mirroring the fold's two arms, and none at all for a thread
   * with no unresolved request (the ordinary case):
   * - every recovery abort after the earliest unresolved request, with the
   *   `turn.started` of the turn it names and the first different turn's
   *   start between the two (the upper bound of what that abort settles);
   * - for each unresolved request that names a turn, that turn's terminals
   *   after the request.
   * Bounded by the thread's unresolved requests and its recovery aborts,
   * never by history length.
   */
  /**
   * #3071: the first `turn.started` of a DIFFERENT turn after `afterSequence`
   * (and before `beforeSequence`, when given). It is the upper bound of the
   * window a recovery abort settles: a request opened once another turn has
   * started is not the dead turn's.
   */
  firstOtherTurnStartedAfter(
    threadId: string,
    turnId: string,
    afterSequence: number,
    beforeSequence?: number,
  ): PersistedRuntimeEvent | undefined {
    const row = this.db
      .prepare(
        `SELECT id, provider, thread_id, turn_id, method, payload, created_at, sequence, global_sequence
         FROM orchestration_events
         WHERE thread_id = ? AND method = 'turn.started' AND sequence > ?
           AND (? IS NULL OR sequence < ?)
           AND (turn_id IS NULL OR turn_id != ?)
         ORDER BY sequence ASC
         LIMIT 1`,
      )
      .get(
        threadId,
        afterSequence,
        beforeSequence ?? null,
        beforeSequence ?? null,
        turnId,
      );
    return row ? this.mapEventRow(row) : undefined;
  }

  protected listRequestSettlementFacts(
    threadId: string,
    unresolvedRequests: readonly PersistedRuntimeEvent[],
    bounded = false,
  ): PersistedRuntimeEvent[] {
    if (unresolvedRequests.length === 0) return [];
    const columns = `id, provider, thread_id, turn_id, method, ${this.projectionPayloadSql(bounded)}, created_at, sequence, global_sequence`;
    const earliest = Math.min(
      ...unresolvedRequests.map((event) => event.sequence),
    );
    const recoveryAborts = this.db
      .prepare(
        `SELECT ${columns}
           FROM orchestration_events
           WHERE thread_id = ? AND method = 'turn.aborted' AND sequence > ?
             AND json_extract(payload, '$.recoveryTerminal') = 1
           ORDER BY sequence ASC`,
      )
      .all(threadId, earliest)
      .map((row) => this.mapEventRow(row));
    const startOfTurn = this.db.prepare(
      `SELECT ${columns}
       FROM orchestration_events
       WHERE thread_id = ? AND turn_id = ? AND method = 'turn.started'
         AND sequence < ?
       ORDER BY sequence DESC
       LIMIT 1`,
    );
    const terminalsOfTurn = this.db.prepare(
      `SELECT ${columns}
       FROM orchestration_events
       WHERE thread_id = ? AND turn_id = ? AND sequence > ?
         AND method IN ('turn.completed', 'turn.aborted')
       ORDER BY sequence ASC`,
    );
    const facts: PersistedRuntimeEvent[] = [...recoveryAborts];
    for (const abort of recoveryAborts) {
      if (!abort.turnId) continue;
      const row = startOfTurn.get(threadId, abort.turnId, abort.sequence);
      if (!row) continue;
      const started = this.mapEventRow(row);
      facts.push(started);
      // The window's upper bound: without it the bounded fold would settle
      // a request a later turn opened before this abort landed.
      const superseding = this.firstOtherTurnStartedAfter(
        threadId,
        abort.turnId,
        started.sequence,
        abort.sequence,
      );
      if (superseding) facts.push(superseding);
    }
    for (const request of unresolvedRequests) {
      if (!request.turnId) continue;
      for (const row of terminalsOfTurn.all(
        threadId,
        request.turnId,
        request.sequence,
      )) {
        facts.push(this.mapEventRow(row));
      }
    }
    return facts;
  }

  protected foldSessionProjectionEvents(
    uniqueThreadIds: readonly string[],
  ): Map<string, PersistedRuntimeEvent[]> {
    const result = new Map<string, PersistedRuntimeEvent[]>();
    if (uniqueThreadIds.length === 0) return result;

    const rankedMethodFacts = this.fetchRankedMethodFacts(uniqueThreadIds);
    const latestAnyEventByThread = this.fetchLatestAnyEvent(uniqueThreadIds);
    const positiveStartByThread =
      this.fetchPositiveTurnStarted(uniqueThreadIds);
    const firstPromptedTurnByThread =
      this.fetchFirstTurnStartedWithPrompt(uniqueThreadIds);
    const projectionFactsByThread = this.groupMappedEventRowsByThread(
      this.fetchInChunks(uniqueThreadIds, (chunk, placeholders) =>
        this.db
          .prepare(
            `SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.sequence, event.global_sequence
             FROM orchestration_session_projection_facts AS fact
             INNER JOIN orchestration_events AS event ON event.id = fact.event_id
             WHERE fact.thread_id IN (${placeholders})
             ORDER BY fact.thread_id ASC, event.sequence ASC`,
          )
          .all(...chunk),
      ),
    );
    const unresolvedRequestsByThread = this.groupMappedEventRowsByThread(
      this.fetchInChunks(uniqueThreadIds, (chunk, placeholders) =>
        this.db
          .prepare(
            `SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.sequence, event.global_sequence
             FROM orchestration_request_state AS current
             INNER JOIN orchestration_events AS event ON event.id = current.event_id
             WHERE current.thread_id IN (${placeholders}) AND current.method = 'request.opened'
             ORDER BY current.thread_id ASC, current.sequence ASC`,
          )
          .all(...chunk),
      ),
    );

    // The two data-dependent companion lookups: which (threadId, turnId)
    // pairs need a turn-scoped terminal, and which need the runtime-error's
    // own turn-started row. Both depend on facts the ranked-method query
    // above already resolved, so they run as a SECOND small round of
    // queries rather than growing the first one's shape.
    const terminalPairs: Array<{
      threadId: string;
      turnId: string;
      invocationId?: string;
    }> = [];
    const ownTurnStartPairs: Array<{ threadId: string; turnId: string }> = [];
    for (const threadId of uniqueThreadIds) {
      const methodFacts = rankedMethodFacts.get(threadId);
      const latestObservedStart = methodFacts?.get('turn.started')?.latest;
      const positiveStart = positiveStartByThread.get(threadId);
      const latestTurnStarted =
        positiveStart?.payload.invocationId !== undefined
          ? positiveStart
          : latestObservedStart;
      if (latestTurnStarted?.turnId) {
        terminalPairs.push({
          threadId,
          turnId: latestTurnStarted.turnId,
          invocationId: latestTurnStarted.payload.invocationId,
        });
      }
      const runtimeError = methodFacts?.get('runtime.error')?.latest;
      if (
        runtimeError?.turnId &&
        latestTurnStarted &&
        latestTurnStarted.turnId !== runtimeError.turnId
      ) {
        ownTurnStartPairs.push({ threadId, turnId: runtimeError.turnId });
      }
    }
    const terminalByPair = this.fetchTurnScopedEvent(
      terminalPairs,
      "method IN ('turn.completed', 'turn.aborted')",
      'DESC',
    );
    const completionByPair = this.fetchTurnScopedEvent(
      terminalPairs,
      "method = 'turn.completed'",
      'DESC',
    );
    const currentErrorByPair = this.fetchTurnScopedEvent(
      terminalPairs.filter((pair) => pair.invocationId !== undefined),
      "method = 'runtime.error'",
      'DESC',
      true,
    );
    const ownTurnStartByPair = this.fetchTurnScopedEvent(
      ownTurnStartPairs,
      "method = 'turn.started'",
      'ASC',
    );

    for (const threadId of uniqueThreadIds) {
      const methodFacts = rankedMethodFacts.get(threadId);
      const latestObservedStart = methodFacts?.get('turn.started')?.latest;
      const positiveStart = positiveStartByThread.get(threadId);
      const latestTurnStarted =
        positiveStart?.payload.invocationId !== undefined
          ? positiveStart
          : latestObservedStart;
      const latestCompletion = latestTurnStarted?.turnId
        ? completionByPair.get(
            pairKey(
              threadId,
              latestTurnStarted.turnId,
              latestTurnStarted.payload.invocationId,
            ),
          )
        : undefined;
      const currentTurnCompletion =
        latestTurnStarted &&
        latestCompletion &&
        latestCompletion.turnId === latestTurnStarted.turnId &&
        latestCompletion.sequence > latestTurnStarted.sequence
          ? latestCompletion
          : undefined;
      const unscopedRuntimeError = methodFacts?.get('runtime.error')?.latest;
      const latestRuntimeError =
        latestTurnStarted?.payload.invocationId !== undefined
          ? currentErrorByPair.get(
              pairKey(
                threadId,
                latestTurnStarted.turnId ?? '',
                latestTurnStarted.payload.invocationId,
              ),
            )
          : unscopedRuntimeError;
      // Mirrors `latestCurrentTurnRuntimeErrorEvent` exactly (archive#3442):
      // see that method's docblock above for the full reasoning. The
      // session-scoped branch (archive#3485) calls the SAME
      // `hasProvenTurnCompletionAfter` helper the single-thread path uses —
      // one indexed probe, only for threads whose latest error is
      // session-scoped — because review BLOCK 1 on that change caught this
      // mirror still carrying the pre-#3485 unconditional retention while
      // the single-thread fold had been fixed: the Activity list said
      // `failed` for a session whose detail view said recovered.
      const latestCurrentTurnRuntimeError = (() => {
        if (!latestRuntimeError) return latestRuntimeError;
        if (!latestRuntimeError.turnId) {
          return this.hasProvenTurnCompletionAfter(
            threadId,
            latestRuntimeError.sequence,
          )
            ? undefined
            : latestRuntimeError;
        }
        if (!latestTurnStarted) return latestRuntimeError;
        if (latestTurnStarted.turnId === latestRuntimeError.turnId) {
          return latestRuntimeError;
        }
        const ownTurnStart = ownTurnStartByPair.get(
          pairKey(threadId, latestRuntimeError.turnId),
        );
        if (!ownTurnStart) {
          return latestTurnStarted.sequence > latestRuntimeError.sequence
            ? undefined
            : latestRuntimeError;
        }
        return undefined;
      })();
      // Mirrors `latestEventByMethods(LIFECYCLE_METHODS)`: the single
      // highest-sequence row among the latest row of each lifecycle method —
      // equivalent to "the overall latest row whose method is in the set",
      // computed here from the same per-method `latest` facts already
      // fetched rather than a second query.
      const latestLifecycleEvent = LIFECYCLE_METHODS.reduce<
        PersistedRuntimeEvent | undefined
      >((latest, method) => {
        const candidate = methodFacts?.get(method)?.latest;
        return candidate && (!latest || candidate.sequence > latest.sequence)
          ? candidate
          : latest;
      }, undefined);

      const latestTurnTerminal = latestTurnStarted?.turnId
        ? terminalByPair.get(
            pairKey(
              threadId,
              latestTurnStarted.turnId,
              latestTurnStarted.payload.invocationId,
            ),
          )
        : undefined;
      const facts = [
        latestAnyEventByThread.get(threadId),
        methodFacts?.get('flow.run-attached')?.latest,
        methodFacts?.get('policy.hooks-attached')?.latest,
        methodFacts?.get('session.started')?.latest,
        methodFacts?.get('session.configured')?.first,
        methodFacts?.get('session.configured')?.latest,
        firstPromptedTurnByThread.get(threadId),
        currentTurnCompletion,
        latestObservedStart,
        positiveStart,
        latestTurnStarted,
        latestTurnTerminal,
        latestLifecycleEvent,
        latestCurrentTurnRuntimeError,
        ...this.displacedTurnOutcomeFacts(
          latestTurnTerminal,
          currentTurnCompletion,
          latestCurrentTurnRuntimeError,
        ),
        ...(projectionFactsByThread.get(threadId) ?? []),
        ...(unresolvedRequestsByThread.get(threadId) ?? []),
        // #3071: per-thread reads, but only for a thread that holds an
        // unresolved request — see `listRequestSettlementFacts`.
        ...this.listRequestSettlementFacts(
          threadId,
          unresolvedRequestsByThread.get(threadId) ?? [],
        ),
      ].filter((event): event is PersistedRuntimeEvent => Boolean(event));
      result.set(
        threadId,
        [...new Map(facts.map((event) => [event.id, event])).values()].sort(
          (left, right) => left.sequence - right.sequence,
        ),
      );
    }
    return result;
  }

  /**
   * First/latest indexed row-id bounds per requested thread and method.
   * Only those payloads are materialized; history length does not determine
   * how many rows the extrema lookup ranks or sorts.
   */
  private fetchRankedMethodFacts(
    threadIds: readonly string[],
  ): Map<string, Map<string, RankedMethodFact>> {
    const result = new Map<string, Map<string, RankedMethodFact>>();
    const methodPlaceholders = PROJECTION_FOLD_METHODS.map(() => '(?)').join(
      ', ',
    );
    for (const chunk of this.chunkArray(
      threadIds,
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      const threadPlaceholders = chunk.map(() => '(?)').join(', ');
      const rows = this.db
        .prepare(
          `WITH requested(thread_id) AS (VALUES ${threadPlaceholders}),
             methods(method) AS (VALUES ${methodPlaceholders}),
             bounds AS (
               SELECT
                 (SELECT rowid FROM orchestration_events
                  WHERE thread_id = requested.thread_id AND method = methods.method
                  ORDER BY sequence DESC LIMIT 1) AS last_id,
                 (SELECT rowid FROM orchestration_events
                  WHERE thread_id = requested.thread_id AND method = methods.method
                  ORDER BY sequence ASC LIMIT 1) AS first_id
               FROM requested CROSS JOIN methods
             )
           SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.observed_at, event.sequence, event.global_sequence, 1 AS rn_desc, 0 AS rn_asc
           FROM bounds JOIN orchestration_events AS event ON event.rowid = bounds.last_id
           UNION ALL
           SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.observed_at, event.sequence, event.global_sequence, 0 AS rn_desc, 1 AS rn_asc
           FROM bounds JOIN orchestration_events AS event ON event.rowid = bounds.first_id`,
        )
        .all(...chunk, ...PROJECTION_FOLD_METHODS) as Array<{
        rn_desc: 0 | 1;
        rn_asc: 0 | 1;
      }>;
      for (const row of rows) {
        const event = this.mapEventRow(row);
        let byMethod = result.get(event.threadId);
        if (!byMethod) {
          byMethod = new Map<string, RankedMethodFact>();
          result.set(event.threadId, byMethod);
        }
        let slot = byMethod.get(event.method);
        if (!slot) {
          slot = {};
          byMethod.set(event.method, slot);
        }
        if (row.rn_desc === 1) slot.latest = event;
        if (row.rn_asc === 1) slot.first = event;
      }
    }
    return result;
  }

  /**
   * Latest event of ANY method per thread — mirrors {@link latestEvent},
   * batched using one indexed top-one seek per requested thread. Payloads
   * are read only after selecting the row id.
   */
  private fetchLatestAnyEvent(
    threadIds: readonly string[],
  ): Map<string, PersistedRuntimeEvent> {
    const result = new Map<string, PersistedRuntimeEvent>();
    for (const chunk of this.chunkArray(
      threadIds,
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      const placeholders = chunk.map(() => '(?)').join(', ');
      const rows = this.db
        .prepare(
          `WITH requested(thread_id) AS (VALUES ${placeholders})
           SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.observed_at, event.sequence, event.global_sequence
           FROM requested
           JOIN orchestration_events AS event ON event.rowid = (
             SELECT rowid FROM orchestration_events
             WHERE thread_id = requested.thread_id
             ORDER BY sequence DESC LIMIT 1
           )`,
        )
        .all(...chunk);
      for (const row of rows) {
        const event = this.mapEventRow(row);
        result.set(event.threadId, event);
      }
    }
    return result;
  }

  /**
   * Keep evaluating the prompt predicate on every start, including malformed
   * later rows. SQLite takes the other columns from the row with the single
   * MIN aggregate (https://sqlite.org/lang_select.html#bareagg). The writer
   * assigns strictly increasing sequences per thread, so the winner is unique.
   * This avoids ranking and copying every eligible payload into a window.
   */
  protected fetchFirstTurnStartedWithPrompt(
    threadIds: readonly string[],
  ): Map<string, PersistedRuntimeEvent> {
    const result = new Map<string, PersistedRuntimeEvent>();
    for (const chunk of this.chunkArray(
      threadIds,
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(
          `SELECT id, provider, thread_id, turn_id, method, payload, created_at, observed_at,
                  MIN(sequence) AS sequence, global_sequence
           FROM orchestration_events INDEXED BY idx_events_history_projection
           WHERE thread_id IN (${placeholders}) AND method = 'turn.started'
             AND ${PROMPTED_TURN_SQL}
           GROUP BY thread_id`,
        )
        .all(...chunk);
      for (const row of rows) {
        const event = this.mapEventRow(row);
        result.set(event.threadId, event);
      }
    }
    return result;
  }

  /**
   * The latest (`order === 'DESC'`) or first (`'ASC'`) row matching
   * `methodFilter` for each requested `(threadId, turnId)` pair — mirrors
   * {@link latestTerminalEventForTurn} and {@link turnStartedEvent}, batched
   * by looking up the winning row for each requested native/invocation identity
   * before reading its payload. Runtime errors can also belong to the session
   * itself, so they rank both scopes together. The turn-only path seeks by
   * method within the turn’s sequence bounds, including when there is no
   * matching terminal yet.
   */
  private fetchTurnScopedEvent(
    pairs: ReadonlyArray<{
      threadId: string;
      turnId: string;
      invocationId?: string;
    }>,
    methodFilter: string,
    order: 'ASC' | 'DESC',
    includeSessionErrors = false,
  ): Map<string, PersistedRuntimeEvent> {
    const result = new Map<string, PersistedRuntimeEvent>();
    if (pairs.length === 0) return result;
    for (const chunk of this.chunkArray(pairs, EVENT_STORE_BATCH_CHUNK_SIZE)) {
      const valuesPlaceholders = chunk.map(() => '(?, ?, ?)').join(', ');
      const values = chunk.flatMap((pair) => [
        pair.threadId,
        pair.turnId,
        pair.invocationId ?? null,
      ]);
      const invocationMatches = `(requested.invocation IS NULL OR json_extract(candidate.payload, '$.invocationId') = requested.invocation
        OR (candidate.method = 'turn.aborted' AND json_extract(candidate.payload, '$.invocationId') IS NULL AND json_extract(candidate.payload, '$.recoveryTerminal') = 1))`;
      const requested = `requested(thread, native, invocation) AS (VALUES ${valuesPlaceholders})`;
      const winners = includeSessionErrors
        ? `ranked AS (
             SELECT candidate.rowid AS rid, requested.thread, requested.native, requested.invocation,
               ROW_NUMBER() OVER (PARTITION BY requested.thread, requested.native, requested.invocation ORDER BY candidate.sequence ${order}) AS rn
             FROM orchestration_events AS candidate JOIN requested
               ON candidate.thread_id = requested.thread AND (
                 (candidate.turn_id = requested.native AND ${invocationMatches})
                 OR (candidate.turn_id IS NULL AND json_extract(candidate.payload, '$.invocationId') IS NULL)
               )
             WHERE ${methodFilter}
           ), winners AS (SELECT rid, thread, native, invocation FROM ranked WHERE rn = 1)`
        : `winners AS (
             SELECT requested.*, (
               SELECT candidate.rowid
               FROM orchestration_events AS candidate INDEXED BY idx_events_history_projection
               WHERE candidate.thread_id = requested.thread AND candidate.turn_id = requested.native
                 AND ${methodFilter} AND ${invocationMatches}
                 AND candidate.sequence BETWEEN
                   (SELECT MIN(sequence) FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
                    WHERE thread_id = requested.thread AND turn_id = requested.native)
                   AND
                   (SELECT MAX(sequence) FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
                    WHERE thread_id = requested.thread AND turn_id = requested.native)
               ORDER BY candidate.sequence ${order} LIMIT 1
             ) AS rid FROM requested
           )`;
      const rows = this.db
        .prepare(
          `WITH ${requested}, ${winners}
           SELECT event.id, event.provider, event.thread_id, event.turn_id, event.method, event.payload, event.created_at, event.observed_at, event.sequence, event.global_sequence,
             winners.thread AS selected_thread, winners.native AS selected_native, winners.invocation AS selected_invocation
           FROM winners
           INNER JOIN orchestration_events AS event ON event.rowid = winners.rid`,
        )
        .all(...values) as Array<{
        selected_thread: string;
        selected_native: string;
        selected_invocation: string | null;
      }>;
      for (const row of rows) {
        result.set(
          pairKey(
            row.selected_thread,
            row.selected_native,
            row.selected_invocation ?? undefined,
          ),
          this.mapEventRow(row),
        );
      }
    }
    return result;
  }

  /** Splits `items` into `size`-bounded groups, preserving order. */
  protected chunkArray<T>(items: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let index = 0; index < items.length; index += size) {
      chunks.push(items.slice(index, index + size));
    }
    return chunks;
  }

  /**
   * Runs `query` once per {@link EVENT_STORE_BATCH_CHUNK_SIZE}-sized chunk
   * of `threadIds` and concatenates the rows. Shared by the two
   * already-bounded join queries (projection facts, unresolved requests).
   */
  protected fetchInChunks(
    threadIds: readonly string[],
    query: (chunk: readonly string[], placeholders: string) => unknown[],
  ): unknown[] {
    const rows: unknown[] = [];
    for (const chunk of this.chunkArray(
      threadIds,
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      rows.push(...query(chunk, chunk.map(() => '?').join(', ')));
    }
    return rows;
  }

  /** Row-mapped batch results, grouped by each mapped row's own thread id. */
  protected groupMappedEventRowsByThread(
    rows: unknown[],
  ): Map<string, PersistedRuntimeEvent[]> {
    const grouped = new Map<string, PersistedRuntimeEvent[]>();
    for (const row of rows) {
      const event = this.mapEventRow(row);
      const existing = grouped.get(event.threadId);
      if (existing) existing.push(event);
      else grouped.set(event.threadId, [event]);
    }
    return grouped;
  }

  protected queryEventCountsByThreads(
    uniqueThreadIds: readonly string[],
  ): Map<string, number> {
    const counts = new Map<string, number>();
    if (uniqueThreadIds.length === 0) return counts;
    for (const chunk of this.chunkArray(
      uniqueThreadIds,
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(
          `SELECT thread_id AS threadId, COUNT(*) AS c
           FROM orchestration_events
           WHERE thread_id IN (${placeholders})
           GROUP BY thread_id`,
        )
        .all(...chunk) as Array<{ threadId: string; c: number }>;
      for (const row of rows) counts.set(row.threadId, row.c);
    }
    return counts;
  }
}

export interface ProjectionSnapshot {
  threads: Map<
    string,
    {
      highWater?: number;
      events: PersistedRuntimeEvent[];
      eventCount: number;
    }
  >;
  mappedRows: number;
}

export class WorkerProjectionReader extends SessionProjectionReader {
  protected readonly db: SqliteDatabase;
  private mappedRows = 0;

  constructor(db: SqliteDatabase) {
    super();
    this.db = db;
  }

  protected readStatement(sql: string) {
    return this.db.prepare(sql);
  }

  protected mapEventRow(row: unknown) {
    this.mappedRows++;
    return mapPersistedEventRow(row);
  }

  read(ids: readonly string[]): ProjectionSnapshot {
    const events = this.foldSessionProjectionEvents(ids);
    const counts = this.queryEventCountsByThreads(ids);
    const latest = this.db.prepare(
      'SELECT MAX(global_sequence) AS highWater FROM orchestration_events WHERE thread_id = ?',
    );
    const threads: ProjectionSnapshot['threads'] = new Map();
    for (const id of ids) {
      const { highWater } = latest.get(id) as { highWater: number | null };
      threads.set(id, {
        highWater: highWater ?? undefined,
        events: events.get(id) ?? [],
        eventCount: counts.get(id) ?? 0,
      });
    }
    return { threads, mappedRows: this.mappedRows };
  }
}
