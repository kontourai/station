import type { SQLOutputValue } from 'node:sqlite';
import {
  isLowContentPrompt,
  UNTITLED_CHAT_TITLE,
} from '@kontourai/station-contracts/conversation-title';
import type { ProviderSession } from '@kontourai/station-contracts/provider';
import { withoutCompletedTurnRecovery } from '@kontourai/station-shared/runtime-event-projection';
import type { ConversationRetention } from './conversation-retention.js';
import type {
  ConversationHistoryCursor,
  ConversationHistoryPage,
  ConversationHistoryRecord,
  ConversationHistoryTitleSource,
} from './event-store.js';
import {
  EVENT_STORE_BATCH_CHUNK_SIZE,
  readCanonicalEventPayload,
  SessionProjectionReader,
} from './session-projection-reader.js';
import { foldSessionSummaryFacts } from './session-summary-facts.js';

/**
 * #4266: a history title, or NULL when it is low-content
 * (`isLowContentPrompt`), so a conversation listing can prefer the first
 * title of the conversation that names something.
 */
const MEANINGFUL_TITLE_SQL_FUNCTION = 'station_meaningful_title';

export function registerHistoryTitle(connection: {
  function(
    name: string,
    options: { deterministic: boolean },
    fn: (...args: SQLOutputValue[]) => SQLOutputValue,
  ): void;
}) {
  connection.function(
    MEANINGFUL_TITLE_SQL_FUNCTION,
    { deterministic: true },
    (title) =>
      typeof title === 'string' && !isLowContentPrompt(title) ? title : null,
  );
}

export function conversationHistoryTitleSource(
  value: unknown,
): ConversationHistoryTitleSource | undefined {
  return value === 'prompt' ||
    value === 'provider' ||
    value === 'generated' ||
    value === 'user'
    ? value
    : undefined;
}

export interface HistoryQuery {
  ownerUserId: string;
  /** Candidate owners already admitted by the personal-account read policy. */
  ownerUserIds?: readonly string[];
  tenantId?: string;
  agentSlug?: string;
  requireBound?: boolean;
  limit: number;
  cursor?: ConversationHistoryCursor;
}

export interface HistorySelection {
  records: readonly (Pick<
    ConversationHistoryRecord,
    'threadId' | 'conversationId' | 'environmentId'
  > &
    Pick<ProviderSession, 'status' | 'controlMode'>)[];
  cold: readonly string[];
}

// A stamp on any method can change lifecycle. Fold the exact tail in the
// worker and return only the fields projected into a conversation row.
export function historyTail(
  retention: ConversationRetention,
  session: HistorySelection['records'][number],
) {
  const { rows, archived } = retention.read(
    session.threadId,
    (db, archived) => ({
      archived,
      rows: db
        .prepare(
          `SELECT payload FROM orchestration_events WHERE thread_id = ? ORDER BY sequence DESC LIMIT 1000`,
        )
        .all(session.threadId),
    }),
  );
  const events = rows.reverse().map((row) => {
    if (
      !row ||
      typeof row !== 'object' ||
      !('payload' in row) ||
      typeof row.payload !== 'string'
    )
      throw new Error('Invalid conversation history event');
    return readCanonicalEventPayload(row.payload, true);
  });
  const facts = foldSessionSummaryFacts(
    session,
    withoutCompletedTurnRecovery(events),
  );
  const { lifecycleState, lifecycleChangedAt, pendingReview } =
    facts.foldedLifecycle;
  return {
    archived,
    delegated: !!facts.delegation,
    status: session.status,
    controlMode: facts.controlMode,
    lifecycleState,
    lifecycleChangedAt,
    pendingReview,
    projectSlug: facts.projectSlug,
    delegationTitle: facts.delegation?.title,
    model: facts.reportedModel ?? facts.effectiveSelection.effectiveModel,
    hasActiveTurn: facts.hasActiveTurn,
  };
}

export abstract class ConversationHistoryQuery extends SessionProjectionReader {
  listConversationHistoryPage(options: HistoryQuery): ConversationHistoryPage {
    type HistoryRow = {
      thread_id: string;
      conversation_id: string;
      environment_id: string | null;
      owner_user_id: string | null;
      tenant_id: string | null;
      agent_slug: string | null;
      title: string | null;
      title_source: string | null;
      message_count: number;
      created_at: string;
      updated_at: string;
    };
    const readRows = (owners: readonly string[]): HistoryRow[] => {
      const memberPredicates = [
        owners.length === 1
          ? 'h.owner_user_id = ?'
          : `h.owner_user_id IN (${owners.map(() => '?').join(', ')})`,
      ];
      const pagePredicates: string[] = [];
      const page: Record<string, string | number> = { take: options.limit + 1 };
      const values: unknown[] = [...owners];
      if (options.tenantId !== undefined) {
        memberPredicates.push('h.tenant_id = ?');
        values.push(options.tenantId);
      }
      if (options.agentSlug !== undefined) {
        pagePredicates.push('agent_slug = :agent');
        page.agent = options.agentSlug;
      }
      if (options.requireBound) pagePredicates.push('agent_slug IS NOT NULL');
      if (options.cursor) {
        pagePredicates.push('(updated_at, thread_id) < (:updated, :thread)');
        page.updated = options.cursor.updatedAt;
        page.thread = options.cursor.threadId;
      }
      const eligible = pagePredicates.join(' AND ') || '1';
      // Environment identity is server-owned, independent of the requesting client.
      const environmentId = `COALESCE((
        SELECT environment_id FROM orchestration_retention
        WHERE thread_id = members.thread_id AND archived_at IS NOT NULL
      ), (
        SELECT json_extract(e.payload, '$.metadata.environmentId')
        FROM orchestration_events e
        WHERE e.thread_id = members.thread_id
          AND e.method IN ('session.started', 'session.configured')
          AND json_valid(e.payload)
          AND json_type(e.payload, '$.metadata.environmentId') = 'text'
        ORDER BY e.sequence DESC
        LIMIT 1
      ), '')`;
      const partition = 'environment_id, conversation_id';
      // Every possible winner is an eligible Session. Two pages of them
      // suffice if exhausted or if at least take are guaranteed winners
      // (no siblings). Otherwise rank the full scope in the same snapshot.
      // Expand whole lineages before ranking: a sibling outside the prefix
      // can supply the title, contribute counts or disqualify a candidate.
      return this.db
        .prepare(
          `WITH scoped AS NOT MATERIALIZED (
             SELECT * FROM orchestration_conversation_history h
             WHERE ${memberPredicates.join(' AND ')}
           ), prefix AS MATERIALIZED (
             SELECT cs.conversation_id, h.thread_id
             FROM scoped h
             JOIN orchestration_conversation_sessions cs ON cs.session_id = h.thread_id
             WHERE ${eligible}
             ORDER BY h.updated_at DESC, h.thread_id DESC
             LIMIT 2 * :take
           ), coverage AS MATERIALIZED (
             SELECT COUNT(*) < 2 * :take OR COUNT(*) FILTER (WHERE NOT EXISTS (
               SELECT 1 FROM orchestration_conversation_sessions sibling
               WHERE sibling.conversation_id = p.conversation_id
                 AND sibling.session_id <> p.thread_id
             )) >= :take AS sufficient
             FROM prefix p
           ), members AS (
             SELECT h.*, cs.conversation_id
             FROM coverage
             CROSS JOIN orchestration_conversation_sessions cs
             CROSS JOIN scoped h ON h.thread_id = cs.session_id
             WHERE sufficient
               AND cs.conversation_id IN (SELECT conversation_id FROM prefix)
             UNION ALL
             SELECT h.*, cs.conversation_id
             FROM coverage
             CROSS JOIN scoped h
             CROSS JOIN orchestration_conversation_sessions cs ON cs.session_id = h.thread_id
             WHERE NOT sufficient
           ), identified AS MATERIALIZED (
             SELECT members.*, ${environmentId} AS environment_id FROM members
           ), ranked AS (
             SELECT thread_id, owner_user_id, tenant_id, agent_slug,
                    conversation_id,
                    environment_id,
                    title,
                    title_source,
                    created_at,
                    updated_at,
                    ROW_NUMBER() OVER (
                      PARTITION BY ${partition}
                      ORDER BY updated_at DESC, thread_id DESC
                    ) AS row_rank,
                    SUM(message_count) OVER (
                      PARTITION BY ${partition}
                    ) AS message_count,
                    MIN(created_at) OVER (
                      PARTITION BY ${partition}
                    ) AS conversation_created_at,
                    FIRST_VALUE(title) OVER (
                      PARTITION BY ${partition}
                      ORDER BY created_at ASC, thread_id ASC
                    ) AS root_title,
                    FIRST_VALUE(title_source) OVER (
                      PARTITION BY ${partition}
                      ORDER BY created_at ASC, thread_id ASC
                    ) AS root_title_source,
                    -- #4266: the earliest title in the conversation that
                    -- names something, so a root row titled "Continue"
                    -- (written before low-content prompts were skipped, or
                    -- whose thread never said more) yields to a later
                    -- Session's real title. Read time, so existing rows need
                    -- no backfill.
                    FIRST_VALUE(title) OVER meaningful AS meaningful_title,
                    FIRST_VALUE(title_source) OVER meaningful
                      AS meaningful_title_source
             FROM identified
             WINDOW meaningful AS (
               PARTITION BY ${partition}
               ORDER BY ${MEANINGFUL_TITLE_SQL_FUNCTION}(title) IS NULL,
                        created_at ASC, thread_id ASC
             )
           )
           SELECT thread_id, ranked.conversation_id,
                  NULLIF(environment_id, '') AS environment_id,
                  owner_user_id, tenant_id, agent_slug,
                  CASE
                    WHEN n.name IS NOT NULL THEN n.name
                    WHEN ${MEANINGFUL_TITLE_SQL_FUNCTION}(meaningful_title) IS NOT NULL
                      THEN meaningful_title
                    ELSE COALESCE(root_title, title)
                  END AS title,
                  CASE
                    WHEN n.name IS NOT NULL THEN 'user'
                    WHEN ${MEANINGFUL_TITLE_SQL_FUNCTION}(meaningful_title) IS NOT NULL
                      THEN meaningful_title_source
                    WHEN root_title IS NOT NULL THEN root_title_source
                    ELSE title_source
                  END AS title_source,
                  message_count, conversation_created_at AS created_at,
                  updated_at
           FROM ranked
           LEFT JOIN orchestration_conversation_names n
             ON n.conversation_id = ranked.conversation_id
           WHERE row_rank = 1 AND ${eligible}
           ORDER BY updated_at DESC, thread_id DESC
           LIMIT :take`,
        )
        .all(page, ...values) as HistoryRow[];
    };
    const owners =
      options.tenantId === undefined && !options.requireBound
        ? [...new Set([options.ownerUserId, ...(options.ownerUserIds ?? [])])]
        : [options.ownerUserId];
    const rows = readRows(owners);
    const hasMore = rows.length > options.limit;
    const records = rows.slice(0, options.limit).map((row) => ({
      threadId: row.thread_id,
      conversationId: row.conversation_id,
      ...(row.environment_id ? { environmentId: row.environment_id } : {}),
      ...(row.owner_user_id ? { ownerUserId: row.owner_user_id } : {}),
      ...(row.tenant_id ? { tenantId: row.tenant_id } : {}),
      ...(row.agent_slug ? { agentSlug: row.agent_slug } : {}),
      title: row.title ?? UNTITLED_CHAT_TITLE,
      ...(row.title !== null && conversationHistoryTitleSource(row.title_source)
        ? { titleSource: conversationHistoryTitleSource(row.title_source) }
        : {}),
      messageCount: row.message_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    const last = records.at(-1);
    return {
      records,
      hasMore,
      ...(hasMore && last
        ? { nextCursor: { updatedAt: last.updatedAt, threadId: last.threadId } }
        : {}),
    };
  }

  /**
   * The engines each conversation actually ran on: distinct providers of its
   * execution sessions, in lineage order (#4266). A handoff to another engine
   * is a lineage session too, so it appears once that session exists; a
   * reserved handoff whose session never started ran nothing and is absent.
   */
  readConversationExecutionProviders(
    conversationIds: readonly string[],
  ): Map<string, string[]> {
    const unique = [...new Set(conversationIds)];
    const providers = new Map<string, string[]>();
    for (const chunk of this.chunkArray(unique, EVENT_STORE_BATCH_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(
          `SELECT m.conversation_id AS conversationId, s.provider AS provider,
                  m.ordinal AS ordinal
           FROM orchestration_conversation_sessions m
           JOIN provider_session_state s ON s.thread_id = m.session_id
           WHERE m.conversation_id IN (${placeholders})
           ORDER BY conversationId, ordinal`,
        )
        .all(...chunk) as Array<{
        conversationId: string;
        provider: string;
      }>;
      for (const row of rows) {
        const list = providers.get(row.conversationId) ?? [];
        if (!list.includes(row.provider)) list.push(row.provider);
        providers.set(row.conversationId, list);
      }
    }
    return providers;
  }

  /** Latest adapter-accepted model across every child Session in a lineage. */
  readLatestAcceptedConversationModel(input: {
    conversationId: string;
    environmentId?: string;
  }): string | undefined {
    const row = this.db
      .prepare(
        `WITH candidates(thread_id) AS (
           SELECT session_id FROM orchestration_conversation_sessions
           WHERE conversation_id = ?
         )
         SELECT json_extract(e.payload, '$.metadata.modelSelectionReceipt.appliedModel') AS model
         FROM orchestration_events e INDEXED BY idx_events_accepted_model
         WHERE e.thread_id IN (SELECT thread_id FROM candidates)
           AND e.method IN ('session.started', 'session.configured', 'turn.started')
           AND json_valid(e.payload)
           AND json_type(e.payload, '$.metadata.modelSelectionReceipt.appliedModel') = 'text'
           AND COALESCE((
             SELECT json_extract(environment_event.payload, '$.metadata.environmentId')
             FROM orchestration_events environment_event
             WHERE environment_event.thread_id = e.thread_id
               AND environment_event.method IN ('session.started', 'session.configured')
               AND json_valid(environment_event.payload)
               AND json_type(environment_event.payload, '$.metadata.environmentId') = 'text'
             ORDER BY environment_event.sequence DESC
             LIMIT 1
           ), '') = ?
         ORDER BY e.created_at DESC, e.global_sequence DESC
         LIMIT 1`,
      )
      .get(input.conversationId, input.environmentId ?? '') as
      | { model: string }
      | undefined;
    return typeof row?.model === 'string' && row.model.trim()
      ? row.model.trim()
      : undefined;
  }
}
