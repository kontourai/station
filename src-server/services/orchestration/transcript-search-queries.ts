/** Canonical read-only SQL shared by EventStore and its isolated transcript reader. No initialization or migrations. */
import { createHash } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';

/** Both EventStore's corruption-watching handle and a native readonly connection. */
interface TranscriptQueryDatabase {
  prepare(sql: string): {
    get(...parameters: SQLInputValue[]): unknown;
    all(...parameters: SQLInputValue[]): unknown[];
  };
}
export class TranscriptReadLimitError extends Error {}
/** Recency only breaks comparable FTS relevance; shared with the write owner's public constant. */
export const MESSAGE_SEARCH_RECENCY_SCORE_PER_DAY = 0.000000001;

function transcriptOwnerIds(options: {
  ownerUserId: string;
  ownerUserIds?: readonly string[];
}): string[] {
  return options.ownerUserIds
    ? [...new Set([options.ownerUserId, ...options.ownerUserIds])]
    : [options.ownerUserId];
}
export function queryTranscriptMessages(
  db: TranscriptQueryDatabase,
  options: {
    query: string;
    ownerUserId: string;
    ownerUserIds?: readonly string[];
    tenantId?: string;
    projectId?: string;
    threadIds?: readonly string[];
    limit: number;
  },
  bounded = false,
): Array<{
  threadId: string;
  eventId: string;
  turnId?: string;
  role: 'user' | 'assistant';
  content: string;
  title?: string;
  createdAt: string;
  agentSlug?: string;
  projectSlug?: string;
  engine?: string;
  turnAnchorId?: string;
}> {
  const ownerIds = transcriptOwnerIds(options);
  const contentTerms = nonCjkSearchTerms(options.query);
  const cjkTerms = cjkSearchTerms(options.query);
  // A punctuation-only query must not degrade into an owner-wide match.
  if (!contentTerms && !cjkTerms) return [];
  const matchTerms = [
    `(${ownerIds
      .filter((owner): owner is string => owner !== null)
      .map((owner) =>
        ftsColumnPhrase('owner_scope_key', messageOwnerScopeKey(owner)),
      )
      .join(' OR ')})`,
  ];
  if (options.tenantId) {
    matchTerms.splice(
      1,
      0,
      ftsColumnPhrase(
        'tenant_scope_key',
        messageTenantScopeKey(options.tenantId),
      ),
    );
  }
  if (contentTerms) {
    matchTerms.push(ftsColumnPhrase('content', contentTerms));
  }
  if (cjkTerms) {
    matchTerms.push(ftsColumnPhrase('cjk_terms', cjkTerms));
  }
  const column = (name: string, limit = 256) =>
    bounded
      ? `CASE WHEN length(CAST(${name} AS BLOB)) <= ${limit} THEN ${name} END`
      : name;
  const turnAnchor = `(SELECT e.id FROM orchestration_events e
                  WHERE e.thread_id = s.thread_id AND e.turn_id = s.turn_id
                    AND e.method = 'turn.started' LIMIT 1)`;
  // A name a person gave the conversation outranks its automatic title.
  const personName = `(SELECT n.name FROM orchestration_conversation_names n
                  WHERE n.conversation_id = COALESCE(
                    (SELECT cs.conversation_id FROM orchestration_conversation_sessions cs
                      WHERE cs.session_id = h.thread_id), h.thread_id))`;
  const overflow = bounded
    ? `(${['s.thread_id', 's.event_id', 's.turn_id', 's.created_at', 'h.agent_slug', 'h.project_slug', 'p.provider', turnAnchor].map((name) => `coalesce(length(CAST(${name} AS BLOB)), 0) > 256`).join(' OR ')} OR length(CAST(s.role AS BLOB)) > 9)`
    : '0';
  const threadIds =
    options.threadIds === undefined ? [] : [JSON.stringify(options.threadIds)];
  const rows = db
    .prepare(
      `SELECT ${column('s.thread_id')} AS thread_id, ${column('s.event_id')} AS event_id,
                ${column('s.turn_id')} AS turn_id, ${column('s.role', 9)} AS role, ${bounded ? `CASE WHEN length(CAST(s.content AS BLOB)) <= 131072 THEN s.content ELSE substr(s.content, max(1, coalesce(nullif(instr(lower(s.content), lower(?)), 0), instr(lower(s.content), lower(?))) - 1000), 32768) END` : 's.content'} AS content,
                ${column('s.created_at')} AS created_at, ${column('h.agent_slug')} AS agent_slug,
                ${column('h.project_slug')} AS project_slug, ${column('p.provider')} AS provider,
                ${column(`COALESCE(${personName}, h.title)`, 1024)} AS title,
                ${overflow} AS oversized,
                ${column(turnAnchor)} AS turn_anchor_id
           FROM orchestration_message_search_v3 s
           INNER JOIN orchestration_conversation_history h
             ON h.thread_id = s.thread_id
           LEFT JOIN provider_session_state p
             ON p.thread_id = s.thread_id
          WHERE orchestration_message_search_v3 MATCH ?
            AND h.owner_user_id IN (${ownerIds.map(() => '?').join(', ')})
            AND (? IS NULL OR h.tenant_id = ?)
            AND (? IS NULL OR h.project_slug = ?)
            ${threadIds.length ? 'AND s.thread_id IN (SELECT value FROM json_each(?))' : ''}
          ORDER BY bm25(orchestration_message_search_v3) +
                     ((julianday('now') - julianday(s.created_at)) * ?) ASC,
                   s.created_at DESC,
                   s.event_id ASC
          LIMIT ?`,
    )
    .all(
      // One very long message is read around its match, or else its first word.
      ...(bounded
        ? [options.query, options.query.trim().split(/\s+/)[0]!]
        : []),
      matchTerms.join(' AND '),
      ...ownerIds,
      options.tenantId ?? null,
      options.tenantId ?? null,
      options.projectId ?? null,
      options.projectId ?? null,
      ...threadIds,
      MESSAGE_SEARCH_RECENCY_SCORE_PER_DAY,
      // Two entries can be one answer.
      options.limit * 2,
    ) as Array<{
    oversized?: number;
    thread_id: string;
    event_id: string;
    turn_id: string | null;
    role: 'user' | 'assistant';
    content: string;
    title: string | null;
    created_at: string;
    agent_slug: string | null;
    project_slug: string | null;
    provider: string | null;
    turn_anchor_id: string | null;
  }>;
  if (
    bounded &&
    rows.some((row) => row.oversized || typeof row.content !== 'string')
  )
    throw new TranscriptReadLimitError(
      'Transcript candidate exceeds its allowance',
    );
  // An older answer has two entries, its end and what came before it. The
  // better one comes first.
  const seen = new Set<string>();
  const messages = rows.filter(
    (row) => !seen.has(row.event_id) && seen.add(row.event_id),
  );
  return messages.slice(0, options.limit).map((row) => ({
    threadId: row.thread_id,
    eventId: row.event_id,
    ...(row.turn_id ? { turnId: row.turn_id } : {}),
    role: row.role,
    content: row.content,
    ...(row.title ? { title: row.title } : {}),
    createdAt: row.created_at,
    ...(row.agent_slug ? { agentSlug: row.agent_slug } : {}),
    ...(row.project_slug ? { projectSlug: row.project_slug } : {}),
    ...(row.provider ? { engine: row.provider } : {}),
    ...(row.turn_anchor_id ? { turnAnchorId: row.turn_anchor_id } : {}),
  }));
}

/** Exact Session metadata under current owner/tenant scope; no lineage substitution. */
export function queryTranscriptSession(
  db: TranscriptQueryDatabase,
  options: {
    threadId: string;
    ownerUserId: string;
    ownerUserIds?: readonly string[];
    tenantId?: string;
  },
): { conversationId: string; projectSlug?: string } | null {
  const ownerIds = transcriptOwnerIds(options);
  const row = db
    .prepare(`SELECT thread_id, CASE WHEN length(CAST(project_slug AS BLOB)) <= 256 THEN project_slug END AS project_slug,
    coalesce(length(CAST(project_slug AS BLOB)), 0) > 256 AS oversized
    FROM orchestration_conversation_history WHERE thread_id = ? AND owner_user_id IN (${ownerIds.map(() => '?').join(', ')})
      AND (? IS NULL OR tenant_id = ?) LIMIT 1`)
    .get(
      options.threadId,
      ...ownerIds,
      options.tenantId ?? null,
      options.tenantId ?? null,
    ) as
    | { thread_id: string; project_slug: string | null; oversized: number }
    | undefined;
  if (!row) return null;
  if (row.oversized)
    throw new TranscriptReadLimitError('Session navigation is unavailable');
  return {
    conversationId: row.thread_id,
    ...(row.project_slug ? { projectSlug: row.project_slug } : {}),
  };
}

/** Exact indexed event in the supplied Session. Never follows a conversation lineage. */
export function queryTranscriptMessage(
  db: TranscriptQueryDatabase,
  options: {
    threadId: string;
    matchedEventId: string;
    ownerUserId: string;
    ownerUserIds?: readonly string[];
    tenantId?: string;
  },
): {
  conversationId: string;
  matchedEventId: string;
  messageId: string;
  projectSlug?: string;
} | null {
  const ownerIds = transcriptOwnerIds(options);
  const anchor = `(SELECT e.id FROM orchestration_events e WHERE e.thread_id = s.thread_id
    AND e.turn_id = matched.turn_id AND e.method = 'turn.started' LIMIT 1)`;
  const bounded = (name: string, max = 256) =>
    `CASE WHEN length(CAST(${name} AS BLOB)) <= ${max} THEN ${name} END`;
  const row = db
    .prepare(`SELECT ${bounded('s.event_id')} AS event_id, ${bounded('s.thread_id')} AS thread_id,
    ${bounded('s.role', 9)} AS role, ${bounded('h.project_slug')} AS project_slug, ${bounded(anchor)} AS anchor,
    (coalesce(length(CAST(h.project_slug AS BLOB)), 0) > 256 OR coalesce(length(CAST(${anchor} AS BLOB)), 0) > 256) AS oversized
    FROM orchestration_message_search_v3 s
    INNER JOIN orchestration_conversation_history h ON h.thread_id = s.thread_id
    INNER JOIN orchestration_events matched ON matched.thread_id = s.thread_id AND matched.id = s.event_id
    WHERE s.thread_id = ? AND s.event_id = ? AND h.owner_user_id IN (${ownerIds.map(() => '?').join(', ')})
      AND ((s.role = 'user' AND matched.method = 'turn.started') OR (s.role = 'assistant' AND matched.method = 'turn.completed'))
      AND (? IS NULL OR h.tenant_id = ?) LIMIT 1`)
    .get(
      options.threadId,
      options.matchedEventId,
      ...ownerIds,
      options.tenantId ?? null,
      options.tenantId ?? null,
    ) as
    | {
        event_id: string;
        thread_id: string;
        role: string;
        project_slug: string | null;
        anchor: string | null;
        oversized: number;
      }
    | undefined;
  if (!row) return null;
  if (
    row.oversized ||
    !row.event_id ||
    !row.thread_id ||
    !['user', 'assistant'].includes(row.role) ||
    (row.role === 'assistant' && !row.anchor)
  )
    throw new TranscriptReadLimitError(
      'Exact message navigation is unavailable',
    );
  return {
    conversationId: row.thread_id,
    matchedEventId: row.event_id,
    messageId:
      row.role === 'assistant'
        ? `${row.anchor}:assistant`
        : `${row.event_id}:user`,
    ...(row.project_slug ? { projectSlug: row.project_slug } : {}),
  };
}

const SESSION_OWNER_VALUE = "json_extract(payload, '$.metadata.userId')";
const SESSION_OWNER_FROM_SQL = `FROM orchestration_events
         WHERE thread_id = ?1
           AND json_valid(payload)
           AND ${SESSION_OWNER_VALUE} IS NOT NULL
           AND json_type(payload, '$.metadata.userId') = 'text'
           AND method IN ('session.started', 'session.configured')
         ORDER BY created_at DESC, sequence DESC
         LIMIT 1`;

export const SESSION_OWNER_SQL = `SELECT ${SESSION_OWNER_VALUE} ${SESSION_OWNER_FROM_SQL}`;

export function querySessionOwner(
  db: TranscriptQueryDatabase,
  threadId: string,
  bounded = false,
): string | undefined {
  const owner = SESSION_OWNER_VALUE;
  const selected = bounded
    ? `CASE WHEN length(CAST(${owner} AS BLOB)) <= 256 THEN ${owner} END`
    : owner;
  const overflow = bounded
    ? `, length(CAST(${owner} AS BLOB)) > 256 AS oversized`
    : '';
  const row = db
    .prepare(
      `SELECT ${selected} AS user_id${overflow} ${SESSION_OWNER_FROM_SQL}`,
    )
    .get(threadId) as { user_id?: unknown; oversized?: number } | undefined;
  if (bounded && row?.oversized)
    throw new TranscriptReadLimitError('Session owner exceeds its allowance');
  return typeof row?.user_id === 'string' ? row.user_id : undefined;
}

/** Indexed text per message: the search covers its first 256 KiB. */
export const MESSAGE_SEARCH_MAX_INDEXED_BYTES = 256 * 1024;

export function capSearchText(text: string): string {
  if (Buffer.byteLength(text, 'utf8') <= MESSAGE_SEARCH_MAX_INDEXED_BYTES)
    return text;
  // A cut inside a multi-byte character decodes to U+FFFD; drop it.
  return Buffer.from(text, 'utf8')
    .subarray(0, MESSAGE_SEARCH_MAX_INDEXED_BYTES)
    .toString('utf8')
    .replace(/\uFFFD+$/u, '');
}

/**
 * Everything the agent wrote in a turn, in order, whatever the engine: also
 * what came before it used a tool. `outputText` is the engine's closing text,
 * for some engines only the last piece of it. `cut`: there is more than the
 * search covers.
 */
export function wholeReply(
  db: TranscriptQueryDatabase,
  turn: { threadId: string; turnId: string },
  outputText: string | undefined,
): { text: string; cut: boolean } {
  const pieces = db
    .prepare(
      `SELECT item, delta FROM (
         SELECT item, delta, sequence,
                sum(length(delta)) OVER (ORDER BY sequence) - length(delta) AS before
           FROM (
             SELECT sequence, json_extract(payload, '$.itemId') AS item,
                    substr(json_extract(payload, '$.delta'), 1, ${MESSAGE_SEARCH_MAX_INDEXED_BYTES + 1}) AS delta
               FROM orchestration_events INDEXED BY idx_events_thread_turn_sequence
              WHERE thread_id = ? AND turn_id = ? AND method = 'content.text-delta'
                AND json_valid(payload) AND json_type(payload, '$.delta') = 'text'))
        WHERE before <= ${MESSAGE_SEARCH_MAX_INDEXED_BYTES}
        ORDER BY sequence ASC`,
    )
    .all(turn.threadId, turn.turnId) as Array<{ item: unknown; delta: string }>;
  let whole = '';
  pieces.forEach(({ item, delta }, index) => {
    // A new piece of text is a paragraph of its own.
    if (whole && item !== pieces[index - 1]?.item) whole += '\n\n';
    whole += delta;
  });
  const closing = outputText?.trim();
  if (closing && !whole.includes(closing))
    whole = whole ? `${whole}\n\n${closing}` : (outputText as string);
  const text = capSearchText(whole);
  return { text, cut: text !== whole };
}

/** Whether answers from before the search knew them whole are still added. */
export function olderRepliesPending(db: TranscriptQueryDatabase): boolean {
  const row = db
    .prepare(
      `SELECT last_global_sequence < target_global_sequence AS pending
         FROM orchestration_message_search_reply_backfill WHERE id = 1`,
    )
    .get() as { pending: number } | undefined;
  return row?.pending === 1;
}

/** ACP completions can carry their reply only in preceding text deltas. */
export const ACP_TRANSCRIPT_REPLY_SQL = `CASE WHEN e.provider = 'acp' THEN (
  SELECT CASE WHEN sum(length(CAST(delta AS BLOB))) <= 131072
              THEN group_concat(delta, '' ORDER BY sequence) END
  FROM (
    SELECT d.sequence, CASE WHEN json_valid(d.payload) THEN
      CASE WHEN json_type(d.payload, '$.delta') = 'text' THEN json_extract(d.payload, '$.delta') END
    END AS delta
    FROM orchestration_events d INDEXED BY idx_events_thread_turn_sequence
    WHERE d.thread_id = e.thread_id AND d.turn_id = e.turn_id AND d.sequence < e.sequence
      AND d.method = 'content.text-delta'
  )
) END`;

/** Canonical event content, not the search index. Bound every selected field in SQLite. */
export function queryTranscriptMessagePage(
  db: TranscriptQueryDatabase,
  options: {
    threadId: string;
    matchedEventId: string;
    ownerUserId: string;
    ownerUserIds?: readonly string[];
    tenantId?: string;
    continuation?: string;
  },
) {
  const ownerIds = transcriptOwnerIds(options);
  // The continuation's offset is read before the query so SQLite returns
  // only the requested page; its revision is checked against the row below.
  let cursor: { revision: string; offset: number } | undefined;
  if (options.continuation !== undefined) {
    const parsed = JSON.parse(
      Buffer.from(options.continuation, 'base64url').toString('utf8'),
    );
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      Object.keys(parsed).length !== 2 ||
      typeof parsed.revision !== 'string' ||
      !Number.isSafeInteger(parsed.offset) ||
      parsed.offset <= 0 ||
      parsed.offset % TRANSCRIPT_PAGE_CHARS !== 0
    )
      throw new TranscriptReadLimitError('Message continuation is unavailable');
    cursor = parsed;
  }
  const offset = cursor?.offset ?? 0;
  // A prompt or reply EventStore stored out of line
  // (docs/design/event-content-spill.md) is read from its content row. The
  // page is cut in SQL (SQLite counts characters as code points, the same
  // unit as `Array.from`), so the worker never holds a whole long body.
  const spilled = (field: string) =>
    `(json_extract(e.payload, '${field}."$stationContent"') = 1 AND json_extract(e.payload, '${field}.kind') = 'string')`;
  const spilledBody = (field: string) =>
    `(SELECT spill.body FROM orchestration_event_content AS spill
       WHERE spill.thread_id = e.thread_id AND spill.digest = json_extract(e.payload, '${field}.ref'))`;
  const content = `CASE WHEN json_valid(e.payload) THEN CASE e.method
    WHEN 'turn.started' THEN CASE WHEN ${spilled('$.prompt')} THEN ${spilledBody('$.prompt')}
      WHEN json_type(e.payload, '$.prompt') = 'text' THEN json_extract(e.payload, '$.prompt') END
    WHEN 'turn.completed' THEN CASE WHEN ${spilled('$.outputText')} THEN ${spilledBody('$.outputText')}
      WHEN json_type(e.payload, '$.outputText') = 'text' THEN json_extract(e.payload, '$.outputText')
      ELSE ${ACP_TRANSCRIPT_REPLY_SQL} END END END`;
  const spilledRef = `CASE e.method
    WHEN 'turn.started' THEN CASE WHEN ${spilled('$.prompt')} THEN json_extract(e.payload, '$.prompt.ref') END
    WHEN 'turn.completed' THEN CASE WHEN ${spilled('$.outputText')} THEN json_extract(e.payload, '$.outputText.ref') END END`;
  const bounded = (value: string, max: number) =>
    `CASE WHEN length(CAST(${value} AS BLOB)) <= ${max} THEN ${value} END`;
  const row = db
    .prepare(`SELECT e.method, ${bounded('e.turn_id', 256)} AS turn_id,
    ${spilledRef} AS spilled_ref,
    CASE WHEN (${spilledRef}) IS NULL THEN ${bounded(content, 131072)} END AS content,
    length(${content}) AS content_chars,
    substr(${content}, ?, ${TRANSCRIPT_PAGE_CHARS}) AS page,
    ${bounded('h.agent_slug', 256)} AS agent_slug,
    ${bounded('h.project_slug', 256)} AS project_slug,
    ((${spilledRef}) IS NULL AND length(CAST(${content} AS BLOB)) > 131072 OR
     coalesce(length(CAST(h.agent_slug AS BLOB)), 0) > 256 OR
     coalesce(length(CAST(h.project_slug AS BLOB)), 0) > 256) AS oversized
    FROM orchestration_events e
    INNER JOIN orchestration_conversation_history h ON h.thread_id = e.thread_id
    WHERE e.thread_id = ? AND e.id = ? AND e.method IN ('turn.started', 'turn.completed')
      AND h.owner_user_id IN (${ownerIds.map(() => '?').join(', ')}) AND (? IS NULL OR h.tenant_id = ?) LIMIT 1`)
    .get(
      offset + 1,
      options.threadId,
      options.matchedEventId,
      ...ownerIds,
      options.tenantId ?? null,
      options.tenantId ?? null,
    ) as
    | {
        method: string;
        turn_id: string | null;
        spilled_ref: string | null;
        content: string | null;
        content_chars: number | null;
        page: string | null;
        agent_slug: string | null;
        project_slug: string | null;
        oversized: number;
      }
    | undefined;
  if (!row) return null;
  if (row.method === 'turn.completed' && row.turn_id && !row.spilled_ref) {
    // The same text the search looked through, if it fits.
    const { text, cut } = wholeReply(
      db,
      { threadId: options.threadId, turnId: row.turn_id },
      row.content ?? undefined,
    );
    if (text && !cut) {
      const characters = Array.from(text);
      row.content = text;
      row.content_chars = characters.length;
      row.page = characters
        .slice(offset, offset + TRANSCRIPT_PAGE_CHARS)
        .join('');
    }
  }
  if (
    row.oversized ||
    typeof row.page !== 'string' ||
    typeof row.content_chars !== 'number' ||
    (row.spilled_ref === null && typeof row.content !== 'string')
  )
    throw new TranscriptReadLimitError('Canonical message is unavailable');
  const role =
    row.method === 'turn.started' ? ('user' as const) : ('assistant' as const);
  // An inline body revises by its text; a spilled body by its content
  // digest, which already hashes the text.
  const contentRevision = createHash('sha256')
    .update(
      JSON.stringify([
        options.threadId,
        options.matchedEventId,
        role,
        row.spilled_ref === null ? row.content : `spilled:${row.spilled_ref}`,
        row.agent_slug,
        row.project_slug,
      ]),
    )
    .digest('hex');
  if (cursor && cursor.revision !== contentRevision)
    throw new TranscriptReadLimitError('Message continuation is unavailable');
  const characters = row.content_chars;
  if (offset > 0 && offset >= characters)
    throw new TranscriptReadLimitError('Message continuation is unavailable');
  const nextOffset = offset + TRANSCRIPT_PAGE_CHARS;
  return {
    sessionId: options.threadId,
    matchedEventId: options.matchedEventId,
    role,
    text: row.page,
    contentRevision,
    offset,
    ...(nextOffset < characters
      ? {
          nextContinuation: Buffer.from(
            JSON.stringify({ revision: contentRevision, offset: nextOffset }),
          ).toString('base64url'),
        }
      : {}),
    ...(row.project_slug ? { projectId: row.project_slug } : {}),
    ...(row.agent_slug ? { agentSlug: row.agent_slug } : {}),
  };
}

/** Characters per transcript message page. */
const TRANSCRIPT_PAGE_CHARS = 4096;

/** Opaque FTS scope terms keep user/tenant postings disjoint from body terms. */
function messageSearchScopeKey(
  kind: 'owner' | 'tenant',
  value: string,
): string {
  return createHash('sha256').update(`${kind}\0${value}`).digest('hex');
}

export function messageOwnerScopeKey(ownerUserId: string): string {
  return messageSearchScopeKey('owner', ownerUserId);
}

export function messageTenantScopeKey(tenantId: string): string {
  return messageSearchScopeKey('tenant', tenantId);
}

/** Quote exactly one FTS5 column phrase; user text never becomes syntax. */
function ftsColumnPhrase(column: string, value: string): string {
  return `${column} : "${value.replaceAll('"', '""')}"`;
}

const CJK_CODE_POINT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_RUN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

/**
 * unicode61 treats a CJK run as one token, so a substring query cannot match
 * it. Index each CJK code point and adjacent pair as a quoted FTS phrase;
 * this preserves phrase order while making one- and two-character queries
 * searchable without changing tokenization of scope hashes or Latin text.
 */
export function cjkSearchTerms(value: string): string {
  const terms: string[] = [];
  let run: string[] = [];
  const flush = () => {
    for (let index = 0; index < run.length; index += 1) {
      terms.push(run[index]!);
      if (index + 1 < run.length) {
        terms.push(`${run[index]}${run[index + 1]}`);
      }
    }
    run = [];
  };
  for (const character of value) {
    if (CJK_CODE_POINT.test(character)) {
      run.push(character);
    } else if (run.length > 0) {
      flush();
    }
  }
  if (run.length > 0) flush();
  return terms.join(' ');
}

/** Keep unicode61's established behavior for non-CJK text in a mixed query. */
function nonCjkSearchTerms(value: string): string {
  return value.replace(CJK_RUN, ' ').trim();
}

export function messageSearchExcerpt(content: string, query: string): string {
  const text = content.toLocaleLowerCase();
  const whole = query.trim().toLocaleLowerCase();
  // With punctuation between the words: from the first one that is found.
  const matchAt =
    [whole, ...whole.split(/\s+/)]
      .map((words) => text.indexOf(words))
      .find((at) => at >= 0) ?? -1;
  if (matchAt < 0 || content.length <= 240) return content.slice(0, 240);
  const start = Math.max(0, matchAt - 80);
  const end = Math.min(content.length, start + 240);
  return `${start > 0 ? '…' : ''}${content.slice(start, end)}${end < content.length ? '…' : ''}`;
}
