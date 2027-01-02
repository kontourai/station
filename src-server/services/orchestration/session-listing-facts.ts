import type { OwnedSessionActivity } from '@kontourai/station-contracts/orchestration';
import type { ProviderSession } from '@kontourai/station-contracts/provider';
import {
  isProviderTriggeredTurn,
  PROVIDER_TURN_TRIGGER,
} from '@kontourai/station-contracts/runtime-events';
import { isSessionLifecycleStateAtRest } from '@kontourai/station-contracts/session-lifecycle';
import { z } from 'zod';
import {
  isCascadeStopSettled,
  readCascadeSessionFacts,
} from './cancellation-fence.js';
import {
  ConversationHistoryQuery,
  type HistoryQuery,
  type HistorySelection,
  historyTail,
} from './conversation-history-query.js';
import type { ConversationRetention } from './conversation-retention.js';
import type { PersistedRuntimeEvent, TurnActivitySeed } from './event-store.js';
import type { ConversationDraftFacts } from './orchestration-session-state.js';
import {
  DRAFT_ENDING_METHOD_PREFIXES,
  DRAFT_ENDING_TURN_METHODS,
} from './session-draft-methods.js';
import { inventoryRevision } from './session-inventory.js';
import {
  activeTurnIdForEvents,
  observedActiveTurnId,
  projectSessionLifecycle,
  type TurnIdentityAnchor,
  turnIdentityAnchorForEvents,
} from './session-lifecycle-service.js';
import {
  EVENT_STORE_BATCH_CHUNK_SIZE,
  mapPersistedEventRow,
  type ProjectionSnapshot,
} from './session-projection-reader.js';
import type { SqliteDatabase } from './sqlite-database.js';

export interface HistoryActivitySeed extends TurnActivitySeed {
  identity?: TurnIdentityAnchor;
  openTurnId?: string;
}

export interface ListingSelection {
  ids: readonly string[];
  cold: readonly string[];
  activity: readonly string[];
}

// Both readers use the same queries. Only the live store can resolve local
// adapter bindings, hydrate attachments or authorize a response.
export abstract class SessionListingReader extends ConversationHistoryQuery {
  abstract listSessionProjectionEventsForThreads(
    ids: readonly string[],
  ): Map<string, PersistedRuntimeEvent[]>;

  /** Current open request ids for one authorized snapshot's session set. */
  listOpenRequestIdsByThreads(
    threadIds: readonly string[],
  ): Map<string, string[]> {
    const result = new Map(
      threadIds.map((threadId) => [threadId, [] as string[]]),
    );
    for (let offset = 0; offset < threadIds.length; offset += 500) {
      const batch = threadIds.slice(offset, offset + 500);
      const placeholders = batch.map(() => '?').join(',');
      const rows = this.db
        .prepare(
          `SELECT thread_id, request_id FROM orchestration_request_state
           WHERE thread_id IN (${placeholders}) AND method = 'request.opened'
           ORDER BY thread_id, sequence`,
        )
        .all(...batch) as Array<{ thread_id: string; request_id: string }>;
      for (const row of rows) result.get(row.thread_id)?.push(row.request_id);
    }
    return result;
  }

  /** Durable child-work facts for cold process reconstruction, batched by thread. */
  listChildWorkHistoryForThreads(
    threadIds: readonly string[],
  ): Map<string, PersistedRuntimeEvent[]> {
    return this.groupMappedEventRowsByThread(
      this.fetchInChunks([...new Set(threadIds)], (chunk, placeholders) =>
        this.db
          .prepare(
            `SELECT id, provider, thread_id, turn_id, method, payload,
                    created_at, sequence, global_sequence
             FROM orchestration_events
             WHERE thread_id IN (${placeholders})
               AND method IN ('child-work.updated', 'extension.notification', 'session.exited', 'session.started')
             ORDER BY global_sequence ASC`,
          )
          .all(...chunk),
      ),
    );
  }

  /**
   * #2309: the conversation and ordered execution children of each thread
   * that has lineage, batched — the same facts `conversationForSession` and
   * `conversationSessions` answer one at a time. A thread without lineage is
   * absent from the result.
   */
  conversationLineageForThreads(
    threadIds: readonly string[],
  ): Map<string, { conversationId: string; sessionIds: string[] }> {
    const conversationByThread = new Map<string, string>();
    for (
      let offset = 0;
      offset < threadIds.length;
      offset += EVENT_STORE_BATCH_CHUNK_SIZE
    ) {
      const chunk = threadIds.slice(
        offset,
        offset + EVENT_STORE_BATCH_CHUNK_SIZE,
      );
      if (chunk.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT session_id, conversation_id
           FROM orchestration_conversation_sessions
           WHERE session_id IN (${chunk.map(() => '?').join(', ')})`,
        )
        .all(...chunk) as Array<{
        session_id: string;
        conversation_id: string;
      }>;
      for (const row of rows)
        conversationByThread.set(row.session_id, row.conversation_id);
    }
    const conversationIds = [...new Set(conversationByThread.values())];
    const sessionsByConversation = new Map<string, string[]>();
    for (
      let offset = 0;
      offset < conversationIds.length;
      offset += EVENT_STORE_BATCH_CHUNK_SIZE
    ) {
      const chunk = conversationIds.slice(
        offset,
        offset + EVENT_STORE_BATCH_CHUNK_SIZE,
      );
      const rows = this.db
        .prepare(
          `SELECT conversation_id, session_id
           FROM orchestration_conversation_sessions
           WHERE conversation_id IN (${chunk.map(() => '?').join(', ')})
           ORDER BY conversation_id ASC, ordinal ASC`,
        )
        .all(...chunk) as Array<{
        conversation_id: string;
        session_id: string;
      }>;
      for (const row of rows) {
        const sessions = sessionsByConversation.get(row.conversation_id) ?? [];
        sessions.push(row.session_id);
        sessionsByConversation.set(row.conversation_id, sessions);
      }
    }
    const result = new Map<
      string,
      { conversationId: string; sessionIds: string[] }
    >();
    for (const [threadId, conversationId] of conversationByThread)
      result.set(threadId, {
        conversationId,
        sessionIds: sessionsByConversation.get(conversationId) ?? [],
      });
    return result;
  }

  /**
   * Batched {@link conversationRootFirstPromptedTurn}. Two chunked queries for
   * the whole set — never one per row: the callers are the session-list reads
   * archive#4466 batched for exactly this reason, and a per-thread lineage
   * lookup inside those `.map()`s would restore the cost it removed.
   */
  conversationRootFirstPromptedTurnForThreads(
    threadIds: readonly string[],
  ): Map<string, PersistedRuntimeEvent> {
    const result = new Map<string, PersistedRuntimeEvent>();
    const unique = [...new Set(threadIds)];
    if (unique.length === 0) return result;
    const rootByThread = new Map<string, string>();
    for (const chunk of this.chunkArray(unique, EVENT_STORE_BATCH_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(
          `SELECT session_id, conversation_id
           FROM orchestration_conversation_sessions
           WHERE session_id IN (${placeholders})
             AND predecessor_session_id IS NOT NULL
             AND conversation_id <> session_id`,
        )
        .all(...chunk) as Array<{
        session_id: string;
        conversation_id: string;
      }>;
      for (const row of rows) {
        rootByThread.set(row.session_id, row.conversation_id);
      }
    }
    if (rootByThread.size === 0) return result;
    const firstByRoot = this.fetchFirstTurnStartedWithPrompt([
      ...new Set(rootByThread.values()),
    ]);
    for (const [threadId, root] of rootByThread) {
      const event = firstByRoot.get(root);
      if (event) result.set(threadId, event);
    }
    return result;
  }

  /**
   * The name a person gave each thread's conversation; a thread whose
   * conversation has none is absent. One chunked query for the whole set, like
   * the reads around it.
   */
  conversationNamesForThreads(
    threadIds: readonly string[],
  ): Map<string, string> {
    const result = new Map<string, string>();
    for (const chunk of this.chunkArray(
      [...new Set(threadIds)],
      EVENT_STORE_BATCH_CHUNK_SIZE,
    )) {
      const rows = this.db
        .prepare(
          `SELECT ids.value AS thread_id, n.name
           FROM json_each(?) ids
           LEFT JOIN orchestration_conversation_sessions s
             ON s.session_id = ids.value
           JOIN orchestration_conversation_names n
             ON n.conversation_id = COALESCE(s.conversation_id, ids.value)`,
        )
        .all(JSON.stringify(chunk)) as Array<{
        thread_id: string;
        name: string;
      }>;
      for (const row of rows) result.set(row.thread_id, row.name);
    }
    return result;
  }

  /**
   * #2310: what the store knows about each thread's whole CONVERSATION that
   * the thread's own events cannot say — the lineage half of the Draft
   * derivation (`deriveSessionDraft`). Over every Session of the conversation
   * (the root and every continuation/handoff child):
   *
   * - `activityObserved`: any turn fact, or any `content.*`/`tool.*` event;
   * - `sendAccepted` / `sendRejected` / `sendFailed`: the `sendTurn` command
   *   receipts, which are the only record of a send that did not take (a
   *   refused send publishes no event). Only EXECUTION-phase rejections
   *   count (`refusal_phase = 'execution'`); an authorization or ownership
   *   refusal says nothing about the session (#2310 review F3);
   * - `hasCopiedHistory`: the conversation is the target of a
   *   `conversation.forked` fact, so it carries copied messages.
   *
   * A child minted for the next turn, or a root whose turns all ran in
   * children, therefore still reads as having activity.
   *
   * Every thread asked about gets an entry. A thread with no lineage row is
   * its own conversation (the store registers every persisted Session as the
   * root of one — `upsertSession`/`markSessionClosed`). Chunked like
   * {@link conversationRootFirstPromptedTurnForThreads}, and for the same
   * reason: the caller is the batched session-list read.
   *
   * Cost, per `EXPLAIN QUERY PLAN` on a copy of a real home (#2310 review
   * F6), per chunk:
   * - activity: one SEEK on `thread_id` per lineage member through the
   *   covering index `idx_events_history_projection`; the method predicate
   *   (turn facts plus the `content.`/`tool.` ranges) is FILTERED over that
   *   member's index entries, not sought. `EXISTS` stops at the first hit, so
   *   a member with activity costs little; a quiet member costs its (small)
   *   event count.
   * - receipts: `orchestration_command_receipts` has no thread index, so the
   *   `sendTurn` rows are SCANNED and grouped once (materialized), then probed
   *   per member through an automatic index. The scan grows by one row per
   *   command.
   * - forks: a SEEK on `idx_events_method` for `conversation.forked`.
   * Measured: 6.2 ms warm, 40.7 ms cold, over 276 threads.
   */
  conversationDraftFactsForThreads(
    threadIds: readonly string[],
  ): Map<string, ConversationDraftFacts> {
    const unique = [...new Set(threadIds)];
    const result = new Map<string, ConversationDraftFacts>(
      unique.map((threadId) => [
        threadId,
        {
          activityObserved: false,
          sendAccepted: false,
          sendRejected: false,
          sendFailed: false,
          hasCopiedHistory: false,
        },
      ]),
    );
    const turnMethods = DRAFT_ENDING_TURN_METHODS.map(() => '?').join(', ');
    // A half-open range per prefix ('content.' <= m < 'content/'), not LIKE:
    // it is exact regardless of case_sensitive_like. The plan filters it over
    // the member's index entries rather than seeking (see the docblock).
    const prefixRanges = DRAFT_ENDING_METHOD_PREFIXES.map(
      () => '(event.method >= ? AND event.method < ?)',
    ).join(' OR ');
    const prefixBounds = DRAFT_ENDING_METHOD_PREFIXES.flatMap((prefix) => [
      prefix,
      `${prefix.slice(0, -1)}/`,
    ]);
    for (const chunk of this.chunkArray(unique, EVENT_STORE_BATCH_CHUNK_SIZE)) {
      const rows = this.db
        .prepare(
          `WITH asked(thread_id, conversation_id) AS (
             SELECT candidate.value,
                    COALESCE(lineage.conversation_id, candidate.value)
             FROM json_each(?) candidate
             LEFT JOIN orchestration_conversation_sessions lineage
               ON lineage.session_id = candidate.value
           ),
           member(thread_id, session_id) AS (
             SELECT thread_id, thread_id FROM asked
             UNION
             SELECT thread_id, conversation_id FROM asked
             UNION
             SELECT asked.thread_id, sibling.session_id
             FROM asked
             INNER JOIN orchestration_conversation_sessions sibling
               ON sibling.conversation_id = asked.conversation_id
           ),
           sends(thread_id, accepted, rejected, failed) AS (
             SELECT thread_id,
                    MAX(status = 'accepted'),
                    MAX(status = 'rejected' AND refusal_phase = 'execution'),
                    MAX(status = 'failed')
             FROM orchestration_command_receipts
             WHERE command_type = 'sendTurn'
             GROUP BY thread_id
           )
           SELECT asked.thread_id AS thread_id,
             EXISTS (
               SELECT 1 FROM member
               INNER JOIN orchestration_events event
                 ON event.thread_id = member.session_id
               WHERE member.thread_id = asked.thread_id
                 AND (event.method IN (${turnMethods}) OR ${prefixRanges})
             ) AS activity_observed,
             COALESCE((
               SELECT MAX(sends.accepted) FROM member
               INNER JOIN sends ON sends.thread_id = member.session_id
               WHERE member.thread_id = asked.thread_id
             ), 0) AS send_accepted,
             COALESCE((
               SELECT MAX(sends.rejected) FROM member
               INNER JOIN sends ON sends.thread_id = member.session_id
               WHERE member.thread_id = asked.thread_id
             ), 0) AS send_rejected,
             COALESCE((
               SELECT MAX(sends.failed) FROM member
               INNER JOIN sends ON sends.thread_id = member.session_id
               WHERE member.thread_id = asked.thread_id
             ), 0) AS send_failed,
             EXISTS (
               SELECT 1 FROM orchestration_events fork
               WHERE fork.method = 'conversation.forked'
                 AND json_extract(fork.payload, '$.targetConversationId')
                   = asked.conversation_id
             ) OR EXISTS (
               SELECT 1 FROM orchestration_conversation_fork_context ctx
               WHERE ctx.target_conversation_id = asked.conversation_id
                 AND ctx.state = 'ready'
                 AND ctx.relation = 'side-chat'
             ) AS has_copied_history
           FROM asked`,
        )
        .all(
          JSON.stringify(chunk),
          ...DRAFT_ENDING_TURN_METHODS,
          ...prefixBounds,
        ) as Array<{
        thread_id: string;
        activity_observed: number;
        send_accepted: number;
        send_rejected: number;
        send_failed: number;
        has_copied_history: number;
      }>;
      for (const row of rows) {
        result.set(row.thread_id, {
          activityObserved: row.activity_observed === 1,
          sendAccepted: row.send_accepted === 1,
          sendRejected: row.send_rejected === 1,
          sendFailed: row.send_failed === 1,
          hasCopiedHistory: row.has_copied_history === 1,
        });
      }
    }
    // Only a conversation without a turn needs its words from the prepared
    // send, so this reads for those few and not for the whole list.
    for (const [threadId, facts] of result) {
      if (facts.activityObserved) continue;
      const firstWords = this.firstPreparedWords(threadId);
      if (firstWords) facts.firstWords = firstWords;
    }
    return result;
  }

  /** The person's own text of the conversation's first send, without what Station adds to it. */
  private firstPreparedWords(threadId: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT substr(COALESCE(
             json_extract(envelope_json, '$.input.personText'),
             json_extract(envelope_json, '$.input.displayInput'),
             json_extract(envelope_json, '$.input.text')
           ), 1, 2000) AS words
         FROM orchestration_prepared_turns
         WHERE thread_id = ?1 OR thread_id IN (
           SELECT sibling.session_id
           FROM orchestration_conversation_sessions lineage
           INNER JOIN orchestration_conversation_sessions sibling
             ON sibling.conversation_id = lineage.conversation_id
           WHERE lineage.session_id = ?1
         )
         ORDER BY prepared_at LIMIT 1`,
      )
      .get(threadId) as { words: string | null } | undefined;
    return row?.words ?? undefined;
  }

  pendingCascadeStops(
    options: { readyAt?: number; limit?: number; childId?: string } = {},
  ) {
    return z
      .array(
        z.object({
          parentId: z.string(),
          childId: z.string(),
          terminalId: z.string(),
          custody: z.enum(['local', 'peer', 'unknown']),
          reason: z.string(),
        }),
      )
      .parse(
        this.db
          .prepare(`SELECT i.parent_session_id AS parentId, i.child_session_id AS childId, i.terminal_event_id AS terminalId,
      COALESCE(c.custody, 'unknown') AS custody, COALESCE(json_extract(c.evidence_json, '$.reason'), 'unobserved') AS reason
      FROM orchestration_cascade_stop_intents i LEFT JOIN orchestration_cascade_stop_custody c
        ON c.child_session_id = i.child_session_id AND c.terminal_event_id = i.terminal_event_id
      WHERE i.state = 'pending'
        AND (? IS NULL OR i.child_session_id = ?)
        AND (? IS NULL OR COALESCE(json_extract(c.evidence_json, '$.nextProbeAt'), 0) <= ?)
      ORDER BY COALESCE(json_extract(c.evidence_json, '$.probedAt'), 0), i.rowid LIMIT ?`)
          .all(
            options.childId ?? null,
            options.childId ?? null,
            options.readyAt ?? null,
            options.readyAt ?? null,
            options.limit ?? -1,
          ),
      );
  }

  protected readOwnedActivities(
    parentIds: readonly string[],
    purpose: 'activity' | 'retention' = 'activity',
  ) {
    const bindingDependent = new Map<string, string[]>();
    const result = new Map<string, OwnedSessionActivity>();
    const unique = [...new Set(parentIds)];
    const pending = unique.length ? this.pendingCascadeStops() : [];
    const activeByChild = new Map<string, boolean | 'binding'>();
    for (
      let offset = 0;
      offset < unique.length;
      offset += EVENT_STORE_BATCH_CHUNK_SIZE
    ) {
      const chunk = unique.slice(offset, offset + EVENT_STORE_BATCH_CHUNK_SIZE);
      const relations = z
        .array(
          z.object({
            root_id: z.string(),
            child_id: z.string(),
            starting: z.number(),
          }),
        )
        .parse(
          this.db
            .prepare(`WITH RECURSIVE
          requested(root_id) AS (VALUES ${chunk.map(() => '(?)').join(', ')}),
          edges(parent_id, child_id) AS (
            SELECT parent_session_id, child_session_id FROM orchestration_session_ownership WHERE binding = 'verified' AND background_boundary = 0
            UNION SELECT parent_session_id, child_session_id FROM orchestration_ownership_starts
          ),
          owned(root_id, child_id) AS (
            SELECT root_id, root_id FROM requested
            UNION SELECT owned.root_id, edges.child_id FROM owned JOIN edges ON edges.parent_id = owned.child_id
          ) SELECT root_id, child_id,
            EXISTS (SELECT 1 FROM orchestration_ownership_starts WHERE child_session_id = owned.child_id) AS starting
            FROM owned`)
            .all(...chunk),
        );
      const childIds = [
        ...new Set(
          relations
            .filter(
              (row) =>
                row.child_id !== row.root_id &&
                !activeByChild.has(row.child_id),
            )
            .map((row) => row.child_id),
        ),
      ];
      // Only children's facts are read below. Every root heads its own
      // relation set, so asking for every relation's facts scanned each
      // listed Session's events on every list read (#4992).
      const facts = readCascadeSessionFacts(this.db, childIds);
      const starting = new Set(
        relations.filter((row) => row.starting).map((row) => row.child_id),
      );
      const events = childIds.length
        ? this.listSessionProjectionEventsForThreads(childIds)
        : new Map<string, PersistedRuntimeEvent[]>();
      const sessions = new Map<string, ProviderSession>();
      for (
        let offset = 0;
        offset < childIds.length;
        offset += EVENT_STORE_BATCH_CHUNK_SIZE
      ) {
        const ids = childIds.slice(
          offset,
          offset + EVENT_STORE_BATCH_CHUNK_SIZE,
        );
        for (const session of this.db
          .prepare(
            `SELECT thread_id AS threadId, provider, status, created_at AS createdAt,
                      updated_at AS updatedAt, 'station-owned' AS controlMode
               FROM provider_session_state WHERE thread_id IN (${ids.map(() => '?').join(',')})`,
          )
          .all(...ids) as ProviderSession[])
          sessions.set(session.threadId, session);
      }
      for (const childId of childIds) {
        const current = facts.get(childId)!;
        const session = sessions.get(childId);
        const pendingInvocation =
          current.owner &&
          ['prepared', 'invoking', 'accepted', 'indeterminate'].includes(
            current.owner.state,
          );
        const childEvents = (events.get(childId) ?? []).map(
          (event) => event.payload,
        );
        const lifecycle = session
          ? projectSessionLifecycle({ session, events: childEvents })
              .lifecycleState
          : undefined;
        // Retention also protects ownership reserved before invocation.
        const active =
          pendingInvocation ||
          (purpose === 'retention' && starting.has(childId)) ||
          (lifecycle !== undefined &&
            !isSessionLifecycleStateAtRest(lifecycle) &&
            (lifecycle !== 'queued' ||
              purpose === 'retention' ||
              activeTurnIdForEvents(childEvents) !== undefined));
        // A local adapter may attach or detach during the worker wait.
        // Return only the children whose contribution depends on it.
        activeByChild.set(
          childId,
          active && !isCascadeStopSettled(current, true)
            ? isCascadeStopSettled(current, false)
              ? 'binding'
              : true
            : false,
        );
      }
      for (const rootId of chunk) {
        const children = new Set(
          relations
            .filter((row) => row.root_id === rootId)
            .map((row) => row.child_id),
        );
        const stops = pending.filter((intent) => children.has(intent.childId));
        const counts = new Map<
          string,
          OwnedSessionActivity['pendingStops'][number]
        >();
        for (const stop of stops) {
          const key = JSON.stringify([stop.custody, stop.reason]);
          const entry = counts.get(key);
          if (entry) entry.count++;
          else
            counts.set(key, {
              custody: stop.custody,
              reason: stop.reason,
              count: 1,
            });
        }
        let runningChildCount = 0;
        for (const childId of children) {
          if (childId === rootId) continue;
          const active = activeByChild.get(childId);
          if (active === true) runningChildCount++;
          if (active === 'binding') {
            const ids = bindingDependent.get(rootId) ?? [];
            ids.push(childId);
            bindingDependent.set(rootId, ids);
          }
        }
        result.set(rootId, {
          runningChildCount,
          pendingStopCount: stops.length,
          pendingStops: [...counts.values()],
        });
      }
    }
    return { result, bindingDependent };
  }

  /**
   * #2309: the FIRST `turn.started` of `turnId` (a steer re-emits
   * `turn.started` under the same id and must not move the start), and the tool starts/terminals after it in order, bounded
   * by `toolLimit` (`toolsTruncated` says the bound fired).
   */
  readOpenTurnActivitySeed(
    threadId: string,
    turnId: string,
    toolLimit = 2_000,
    invocationId?: string,
  ): Pick<TurnActivitySeed, 'openTurn' | 'tools' | 'toolsTruncated'> {
    const started = this.db
      .prepare(
        `SELECT sequence, created_at,
                json_extract(payload, '$.metadata.trigger') AS turn_trigger,
                json_extract(payload, '$.invocationId') AS invocation_id
         FROM orchestration_events
         WHERE thread_id = ? AND turn_id = ? AND method = 'turn.started'
           ${invocationId === undefined ? '' : "AND json_extract(payload, '$.invocationId') = ?"}
         ORDER BY sequence ASC LIMIT 1`,
      )
      .get(
        threadId,
        turnId,
        ...(invocationId === undefined ? [] : [invocationId]),
      ) as
      | {
          sequence: number;
          created_at: string;
          turn_trigger: unknown;
          invocation_id: unknown;
        }
      | undefined;
    if (!started) return { tools: [], toolsTruncated: false };
    const rows = this.db
      .prepare(
        `SELECT method,
                json_extract(payload, '$.toolCallId') AS call_id,
                json_extract(payload, '$.toolName') AS tool_name,
                json_extract(payload, '$.status') AS status,
                created_at
         FROM orchestration_events
         WHERE thread_id = ? AND method IN ('tool.started', 'tool.completed')
           AND sequence > ?
           ${invocationId === undefined ? '' : "AND json_extract(payload, '$.invocationId') = ?"}
         ORDER BY sequence ASC LIMIT ?`,
      )
      .all(
        threadId,
        started.sequence,
        ...(invocationId === undefined ? [] : [invocationId]),
        toolLimit + 1,
      ) as Array<{
      method: 'tool.started' | 'tool.completed';
      call_id: unknown;
      tool_name: unknown;
      status: unknown;
      created_at: string;
    }>;
    const tools: TurnActivitySeed['tools'] = [];
    for (const row of rows.slice(0, toolLimit)) {
      if (typeof row.call_id !== 'string' || typeof row.tool_name !== 'string')
        continue;
      tools.push({
        method: row.method,
        callId: row.call_id,
        name: row.tool_name,
        ...(typeof row.status === 'string' ? { status: row.status } : {}),
        createdAt: row.created_at,
      });
    }
    return {
      openTurn: {
        startedAt: started.created_at,
        ...(typeof started.invocation_id === 'string'
          ? { invocationId: started.invocation_id }
          : {}),
        ...(started.turn_trigger === PROVIDER_TURN_TRIGGER
          ? { trigger: PROVIDER_TURN_TRIGGER }
          : {}),
      },
      tools,
      toolsTruncated: rows.length > toolLimit,
    };
  }

  /**
   * #2309: each thread's newest `tool.completed` identity, batched: one
   * statement per chunk, each thread resolved by an indexed backward seek.
   */
  latestToolTerminalsForThreads(
    threadIds: readonly string[],
  ): Map<string, NonNullable<TurnActivitySeed['lastTool']>> {
    const result = new Map<string, NonNullable<TurnActivitySeed['lastTool']>>();
    for (
      let offset = 0;
      offset < threadIds.length;
      offset += EVENT_STORE_BATCH_CHUNK_SIZE
    ) {
      const chunk = threadIds.slice(
        offset,
        offset + EVENT_STORE_BATCH_CHUNK_SIZE,
      );
      if (chunk.length === 0) continue;
      const rows = this.db
        .prepare(
          `WITH tool_threads(thread_id) AS (VALUES ${chunk.map(() => '(?)').join(', ')})
           SELECT event.thread_id AS thread_id,
                  json_extract(event.payload, '$.toolCallId') AS call_id,
                  json_extract(event.payload, '$.toolName') AS tool_name,
                  json_extract(event.payload, '$.status') AS status,
                  event.created_at AS created_at
           FROM tool_threads
           JOIN orchestration_events AS event ON event.id = (
             SELECT latest.id FROM orchestration_events AS latest
             WHERE latest.thread_id = tool_threads.thread_id
               AND latest.method = 'tool.completed'
             ORDER BY latest.sequence DESC LIMIT 1
           )`,
        )
        .all(...chunk) as Array<{
        thread_id: string;
        call_id: unknown;
        tool_name: unknown;
        status: unknown;
        created_at: string;
      }>;
      for (const row of rows) {
        if (
          typeof row.call_id !== 'string' ||
          typeof row.tool_name !== 'string'
        )
          continue;
        result.set(row.thread_id, {
          callId: row.call_id,
          name: row.tool_name,
          ...(typeof row.status === 'string' ? { status: row.status } : {}),
          createdAt: row.created_at,
        });
      }
    }
    return result;
  }

  nextArmedWakeUps(): Map<string, string> {
    const rows = this.db
      .prepare(
        "SELECT conversation_id, MIN(due_at) AS due_at FROM agent_wake_ups WHERE state = 'pending' GROUP BY conversation_id",
      )
      .all() as { conversation_id: string; due_at: number }[];
    return new Map(
      rows.map((row) => [
        row.conversation_id,
        new Date(row.due_at).toISOString(),
      ]),
    );
  }
}
export type ListingFacts = ReturnType<WorkerProjectionReader['readListing']>;

export class WorkerProjectionReader extends SessionListingReader {
  protected readonly db: SqliteDatabase;
  private mappedRows = 0;
  private projected = new Map<string, PersistedRuntimeEvent[]>();

  constructor(db: SqliteDatabase) {
    super();
    this.db = db;
  }

  protected cachedStatement(sql: string) {
    return this.db.prepare(sql);
  }

  protected mapEventRow(row: unknown) {
    this.mappedRows++;
    return mapPersistedEventRow(row);
  }

  listSessionProjectionEventsForThreads(ids: readonly string[]) {
    // Children often appear in the same projection batch as their parent.
    const missing = ids.filter((id) => !this.projected.has(id));
    if (missing.length) {
      const rows = this.foldSessionProjectionEvents(missing);
      for (const id of missing) this.projected.set(id, rows.get(id) ?? []);
    }
    return this.projected;
  }

  private activitySeeds(ids: readonly string[]) {
    const activity = new Map<string, HistoryActivitySeed>();
    if (!ids.length) return activity;
    const lastTools = this.latestToolTerminalsForThreads(ids);
    const events = this.listSessionProjectionEventsForThreads(ids);
    for (const id of ids) {
      const payloads = (events.get(id) ?? []).map((event) => event.payload);
      const open = observedActiveTurnId(payloads);
      const anchor = turnIdentityAnchorForEvents(payloads);
      const lastTool = lastTools.get(id);
      const head = events.get(id)?.at(-1);
      const seed: HistoryActivitySeed = {
        identity: anchor,
        openTurnId: open,
        ...(head
          ? {
              head: {
                globalSequence: head.globalSequence,
                createdAt: head.createdAt,
              },
            }
          : {}),
        ...(open
          ? this.readOpenTurnActivitySeed(
              id,
              open,
              2000,
              typeof anchor === 'object' ? anchor.invocationId : undefined,
            )
          : { tools: [], toolsTruncated: false }),
        ...(lastTool ? { lastTool } : {}),
      };
      if (open && !seed.openTurn) {
        const start = events
          .get(id)
          ?.find(
            (row) =>
              row.payload.method === 'turn.started' &&
              row.payload.turnId === open,
          );
        if (start)
          seed.openTurn = {
            startedAt: start.createdAt,
            invocationId: start.payload.invocationId,
            ...(isProviderTriggeredTurn(start.payload)
              ? { trigger: PROVIDER_TURN_TRIGGER }
              : {}),
          };
      }
      activity.set(id, seed);
    }
    return activity;
  }

  rankHistory(query: HistoryQuery) {
    const page = this.listConversationHistoryPage(query);
    const ids = page.records.map((row) => row.threadId);
    const lineage = this.conversationLineageForThreads(ids);
    return {
      revision: inventoryRevision(this.db),
      stamp: this.historyStamp(ids, lineage),
      page,
      lineage,
    };
  }

  /**
   * #6915: what a ranked page depends on. The inventory revision also moves on
   * every stored event, because each one touches its session row, so a page
   * read beside a stream compares this instead. It leaves out timestamps and
   * the resume cursor, and counts sessions so one added or removed elsewhere
   * still restarts the read.
   */
  historyStamp(
    ids: readonly string[],
    lineage = this.conversationLineageForThreads(ids),
  ): string {
    // Earlier Sessions can supply the title, counts and creation date even
    // when the winning Session stays visible. Check their scope too.
    const members = new Set(ids);
    for (const { sessionIds } of lineage.values())
      for (const id of sessionIds) members.add(id);
    const rows = this.fetchInChunks(
      [...members].sort(),
      (chunk, placeholders) =>
        this.db
          .prepare(
            `SELECT h.thread_id, h.owner_user_id, h.tenant_id, h.agent_slug,
                    s.provider, s.status, s.model, s.cwd, s.control_mode,
                    s.tenant_execution_context,
                    (SELECT e.sequence FROM orchestration_events e
                     WHERE e.thread_id = h.thread_id
                       AND e.method IN ('session.started', 'session.configured')
                     ORDER BY e.sequence DESC LIMIT 1) AS configured
             FROM orchestration_conversation_history h
             LEFT JOIN provider_session_state s ON s.thread_id = h.thread_id
             WHERE h.thread_id IN (${placeholders})
             ORDER BY h.thread_id`,
          )
          .all(...chunk),
    );
    const sessions = this.db
      .prepare(
        'SELECT COUNT(*) AS count FROM orchestration_conversation_sessions',
      )
      .get();
    return JSON.stringify([
      sessions,
      rows,
      [...lineage].sort(([a], [b]) => (a < b ? -1 : 1)),
    ]);
  }

  historyFacts(
    { records, cold }: HistorySelection,
    retention: ConversationRetention,
  ) {
    const ids = records.map((row) => row.threadId);
    const tails = new Map(
      records.map((row) => [row.threadId, historyTail(retention, row)]),
    );
    const accepted = new Map(
      records.map((row) => [
        row.threadId,
        this.readLatestAcceptedConversationModel(row),
      ]),
    );
    const providers = this.readConversationExecutionProviders(
      records.map((row) => row.conversationId),
    );
    const activity = this.activitySeeds(cold);
    return {
      tails,
      accepted,
      providers,
      activity,
      owned: this.readOwnedActivities(ids),
    };
  }

  readListing(
    { ids, cold, activity }: ListingSelection,
    marks: Map<string, number>,
  ) {
    return {
      revision: inventoryRevision(this.db),
      marks,
      activity: this.activitySeeds(activity),
      seeded: new Set(cold),
      history: this.listChildWorkHistoryForThreads(cold),
      owned: this.readOwnedActivities(ids),
      open: this.listOpenRequestIdsByThreads(ids),
      prompted: this.conversationRootFirstPromptedTurnForThreads(ids),
      drafts: this.conversationDraftFactsForThreads(ids),
      lineage: this.conversationLineageForThreads(ids),
      wakeUps: this.nextArmedWakeUps(),
    };
  }

  read(
    ids: readonly string[],
    selection?: ListingSelection,
  ): ProjectionSnapshot {
    this.projected.clear();
    const events = this.listSessionProjectionEventsForThreads(ids);
    const counts = this.queryEventCountsByThreads(ids);
    const latest = this.db.prepare(
      'SELECT MAX(global_sequence) AS highWater FROM orchestration_events WHERE thread_id = ?',
    );
    const threads: ProjectionSnapshot['threads'] = new Map();
    const marks = new Map<string, number>();
    for (const id of selection?.ids ?? ids) {
      const { highWater } = latest.get(id) as { highWater: number | null };
      if (highWater !== null) marks.set(id, highWater);
    }
    for (const id of ids) {
      threads.set(id, {
        highWater: marks.get(id),
        events: events.get(id) ?? [],
        eventCount: counts.get(id) ?? 0,
      });
    }
    const listing = selection && this.readListing(selection, marks);
    return { threads, mappedRows: this.mappedRows, listing };
  }
}
