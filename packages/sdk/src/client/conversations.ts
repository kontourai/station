/**
 * Canonical agent-conversation fetchers (#167 Wave 1): list, get-messages,
 * delete. Shared by the SDK's `chatRuntimeConversations.ts` (thin wrappers),
 * `packages/cli`'s `agents conversations`/`agents messages` verbs, and
 * `station-control-agent-tools.ts`'s `list_conversations`/
 * `get_conversation_messages`/`delete_conversation` tools.
 */

import type {
  ConversationDeletionPreview,
  ConversationForkRelation,
  ConversationListItem,
  ConversationOpenResolution,
  ConversationReadPage,
} from '@kontourai/station-contracts/orchestration';
import { envelopeError } from './api-error-message';
import { parseConversationOpenResolution } from './conversation-open-parser';
import { type ClientRequestOptions, getJson, mutateJson } from './http';
import { rethrowDeadline } from './request-deadline';

interface ConversationEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
}

/** Resolve the current execution without hydrating the transcript. A refusal is never a writable chat. */
export async function resolveChatOpen(
  apiBase: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<ConversationOpenResolution | null> {
  const response = await getJson(
    `${apiBase}/api/conversations/${encodeURIComponent(conversationId)}/open`,
    opts,
  );
  const result =
    await readConversationEnvelope<ConversationOpenResolution>(response);
  if (response.status === 404 && result.success === false) return null;
  if (
    !response.ok ||
    !result.success ||
    !parseConversationOpenResolution(result.data) ||
    result.data.conversation.id !== conversationId
  )
    throw envelopeError(response, result, 'Could not resolve chat');
  return result.data;
}

/** A paired person can rename a chat or clear a manual name with an empty title. */
export async function renameChat(
  apiBase: string,
  agentSlug: string,
  conversationId: string,
  title: string,
  opts?: ClientRequestOptions,
): Promise<{ title?: string }> {
  const response = await mutateJson(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}`,
    'PATCH',
    opts,
    { title },
  );
  const result = await readConversationEnvelope<{ title?: string }>(response);
  if (!response.ok || !result.success || !result.data)
    throw envelopeError(response, result, 'Failed to rename conversation');
  return { title: result.data.title };
}

/** Authorized paged history across every execution Session of a Conversation. */
export async function readConversation(
  apiBase: string,
  conversationId: string,
  query: {
    cursor?: string;
    aroundMessageId?: string;
    /** `end` reads the newest page first; not with cursor or aroundMessageId. */
    from?: 'start' | 'end';
    limit?: number;
  } = {},
  opts?: ClientRequestOptions,
): Promise<ConversationReadPage> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  if (query.aroundMessageId !== undefined)
    params.set('aroundMessageId', query.aroundMessageId);
  if (query.from !== undefined) params.set('from', query.from);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const response = await getJson(
    `${apiBase}/api/conversations/${encodeURIComponent(conversationId)}/read${params.size ? `?${params}` : ''}`,
    opts,
  );
  const result = await readConversationEnvelope<ConversationReadPage>(response);
  if (!response.ok || !result.success || !result.data)
    throw envelopeError(response, result, 'Failed to read conversation');
  return result.data;
}

/** Indexed transcript result returned by `/api/conversations/search`. */
export interface ConversationMessageSearchResult {
  conversationId: string;
  messageId: string;
  role: 'user' | 'assistant';
  excerpt: string;
  projectSlug?: string;
  engine?: string;
  agentSlug?: string;
}

/**
 * The parsed envelope. A failure whose body is not JSON (a proxy's HTML 502)
 * throws the envelope helper's `StationHttpError` with the status it arrived
 * under (#2708); an unreadable 2xx is a protocol failure and rethrows the
 * parse error.
 */
async function readConversationEnvelope<T>(
  response: Response,
): Promise<ConversationEnvelope<T>> {
  try {
    return (await response.json()) as ConversationEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    if (!response.ok) {
      throw envelopeError(
        response,
        undefined,
        `Conversation API error: ${response.status}`,
      );
    }
    throw error;
  }
}

/**
 * `GET /api/conversations/search` — bounded, server-authorized transcript
 * search. This client-layer form is also used for protected peer reads over
 * an SSH tunnel; its caller supplies the remote peer bearer in `opts`.
 */
export async function searchConversationMessages(
  apiBase: string,
  query: string,
  opts?: ClientRequestOptions,
): Promise<ConversationMessageSearchResult[]> {
  const response = await getJson(
    `${apiBase}/api/conversations/search?query=${encodeURIComponent(query)}`,
    opts,
  );
  const unreadable = `Conversation search API error: ${response.status}`;
  let result: ConversationEnvelope<ConversationMessageSearchResult[]> | null =
    null;
  try {
    result = (await response.json()) as ConversationEnvelope<
      ConversationMessageSearchResult[]
    >;
  } catch (error) {
    rethrowDeadline(error);
    // A non-2xx keeps its status; an unreadable 2xx is a protocol failure
    // with no failure status to carry (#2708, as `readEnvelopeOrThrow`).
    if (!response.ok) throw envelopeError(response, undefined, unreadable);
    // The cause keeps why the body was unreadable (a byte ceiling, say).
    throw Object.assign(new Error(unreadable), { cause: error });
  }
  if (!response.ok || !result.success) {
    // #2708: a 2xx `success:false` is a refusal too, and keeps its observed
    // status (200), `code` and `details` — callers branch on the status.
    throw envelopeError(response, result, 'Failed to search messages');
  }
  return result.data ?? [];
}

export interface ConversationInventoryPage<T = unknown> {
  /** On a global runtime page, whether a separate file history can be paged. */
  fileHistoryAvailable?: boolean;
  items: T[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface ConversationInventoryOptions extends ClientRequestOptions {
  cursor?: string;
  limit?: number;
  /**
   * Page the recorded runtime inventory or file history independently.
   * Older hosts can ignore this and return a single mixed compatibility page.
   */
  source?: 'runtime' | 'store';
}

export interface ForkConversationResult {
  conversationId: string;
  seed: string;
  branchPointTurnId?: string;
  sourceSessionId?: string;
  continuation: 'native' | 'replay-seed';
  disclosure?: string;
  idempotent: boolean;
  /** Present when the fork was recorded as a side chat of its source. */
  relation?: ConversationForkRelation;
}

export interface ForkConversationOptions extends ClientRequestOptions {
  branchPointTurnId?: string;
  targetProjectSlug?: string;
  idempotencyKey?: string;
  /**
   * `side-chat` records the fork as a side chat of its source. A host offers
   * it only while its Side chats preview is on, and refuses it otherwise.
   */
  relation?: ConversationForkRelation;
}

export async function forkConversation(
  apiBase: string,
  sourceAgent: string,
  sourceConversationId: string,
  targetAgent: string,
  opts?: ForkConversationOptions,
): Promise<ForkConversationResult> {
  const response = await mutateJson(
    `${apiBase}/agents/${encodeURIComponent(sourceAgent)}/conversations/${encodeURIComponent(sourceConversationId)}/fork`,
    'POST',
    opts,
    {
      targetAgent,
      ...(opts?.branchPointTurnId
        ? { branchPointTurnId: opts.branchPointTurnId }
        : {}),
      ...(opts?.targetProjectSlug
        ? { targetProjectSlug: opts.targetProjectSlug }
        : {}),
      ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      ...(opts?.relation ? { relation: opts.relation } : {}),
    },
  );
  const result =
    await readConversationEnvelope<ForkConversationResult>(response);
  if (!result.success || !result.data)
    throw envelopeError(response, result, 'Failed to fork conversation');
  return result.data;
}

/**
 * `GET /agents/:slug/conversations` — list an agent's conversations. Used
 * by the SDK's `fetchAgentConversations` (thin wrapper, exact original error
 * message preserved) and the CLI's `agents conversations` verb.
 */
export async function listAgentConversations(
  apiBase: string,
  agentSlug: string,
  opts?: ConversationInventoryOptions,
): Promise<unknown[]> {
  return (await listAgentConversationPage(apiBase, agentSlug, opts)).items;
}

export async function listAgentConversationPage(
  apiBase: string,
  agentSlug: string,
  opts?: Omit<ConversationInventoryOptions, 'source'> & {
    source?: 'runtime' | 'store';
  },
): Promise<ConversationInventoryPage> {
  const params = new URLSearchParams();
  if (opts?.source) params.set('source', opts.source);
  if (opts?.cursor) params.set('cursor', opts.cursor);
  if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
  const query = params.size ? `?${params.toString()}` : '';
  const response = await getJson(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/conversations${query}`,
    opts,
  );
  const result = await readConversationEnvelope<
    ConversationInventoryPage | unknown[]
  >(response);
  if (!result.success) {
    throw envelopeError(response, result, 'Failed to fetch conversations');
  }
  if (Array.isArray(result.data)) {
    return { items: result.data, hasMore: false };
  }
  return result.data ?? { items: [], hasMore: false };
}

/**
 * `GET /agents/:slug/conversations/:id/messages` — raw (untransformed)
 * message list. The SDK's `fetchConversationMessages` thin wrapper applies
 * `mapConversationMessages(...)` on top of this fetcher's return value —
 * that mapping stays in `chatRuntimeConversations.ts`, not here, since it is
 * UI-message-shaping logic with no CLI/station-control equivalent.
 */
export async function getConversationMessages(
  apiBase: string,
  agentSlug: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<unknown[]> {
  const response = await getJson(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}/messages`,
    opts,
  );
  const result = await readConversationEnvelope<unknown[]>(response);
  if (!result.success) {
    throw envelopeError(
      response,
      result,
      'Failed to fetch conversation messages',
    );
  }
  return result.data ?? [];
}

/** What the question before a chat is deleted names. It changes nothing. */
export async function getConversationDeletionPreview(
  apiBase: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<ConversationDeletionPreview> {
  const response = await getJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/deletion`,
    opts,
  );
  const result =
    await readConversationEnvelope<ConversationDeletionPreview>(response);
  if (!result.success || !result.data)
    throw envelopeError(response, result, 'Failed to check the chat');
  return result.data;
}

/**
 * `DELETE /agents/:slug/conversations/:id`. The CLI has no verb for this
 * today (per the audit, `#165`-adjacent needed-P3) — only the SDK and
 * station-control legs of this triplication are deduped here.
 */
export async function deleteConversation(
  apiBase: string,
  agentSlug: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}`,
    'DELETE',
    opts,
  );
  const result = await readConversationEnvelope<never>(response);
  if (!result.success) {
    throw envelopeError(response, result, 'Failed to delete conversation');
  }
}

/**
 * `GET /api/conversations` — the global conversation-inventory endpoint
 * The default personal view combines recent file and recorded chats.
 * To page through history, request runtime first, then store when available.
 */
export async function listConversationInventory(
  apiBase: string,
  options?: ConversationInventoryOptions & {
    /** On store pages, skip files whose runtime chat is already listed. */
    excludeRuntime?: boolean;
  },
): Promise<ConversationInventoryPage<ConversationListItem>> {
  const params = new URLSearchParams();
  if (options?.cursor) params.set('cursor', options.cursor);
  if (options?.limit !== undefined) params.set('limit', String(options.limit));
  if (options?.source) params.set('source', options.source);
  if (options?.source === 'store' && options.excludeRuntime)
    params.set('excludeRuntime', 'true');
  const query = params.size ? `?${params.toString()}` : '';
  const response = await getJson(
    `${apiBase}/api/conversations${query}`,
    options,
  );
  const result =
    await readConversationEnvelope<
      ConversationInventoryPage<ConversationListItem>
    >(response);
  if (!result.success) {
    throw envelopeError(
      response,
      result,
      'Failed to fetch conversation inventory',
    );
  }
  return result.data ?? { items: [], hasMore: false };
}

export interface ChatInventoryPage {
  items: ConversationListItem[];
  nextCursor: string | null;
  /** An older host or a missing continuation prevented a complete history read. */
  partial: boolean;
}

/**
 * Page recorded chats first, then any remaining personal files. Pass the
 * opaque cursor back unchanged, even after an empty page. Older hosts can
 * return a mixed personal page without advertising the file history.
 */
export async function listChatInventory(
  apiBase: string,
  options?: Omit<ConversationInventoryOptions, 'source'> & {
    source?: 'runtime' | 'history';
  },
): Promise<ChatInventoryPage> {
  const runtimeOnly = options?.source === 'runtime';
  const cursor = options?.cursor;
  if (
    cursor !== undefined &&
    (!/^(store|runtime):.{0,4096}$/.test(cursor) ||
      (runtimeOnly && cursor.startsWith('store:')))
  )
    throw new RangeError('Invalid chat cursor.');
  const source = cursor?.startsWith('store:') ? 'store' : 'runtime';
  const after = cursor?.slice(source.length + 1) || undefined;
  const page = await listConversationInventory(apiBase, {
    ...options,
    source,
    excludeRuntime: source === 'store',
    cursor: after,
  });
  const nextCursor = page.hasMore
    ? page.nextCursor && page.nextCursor !== after
      ? `${source}:${page.nextCursor}`
      : null
    : !runtimeOnly && source === 'runtime' && page.fileHistoryAvailable === true
      ? 'store:'
      : null;
  return {
    items: runtimeOnly
      ? page.items.filter((item) => item.source === 'runtime')
      : page.items,
    nextCursor,
    partial:
      (page.hasMore && !nextCursor) ||
      (source === 'runtime' && page.fileHistoryAvailable === undefined),
  };
}

/**
 * Marks the exact version of a globally-addressable conversation as opened.
 * `updatedAt` must be the value returned by the inventory, never a client
 * wall-clock timestamp: it is the "last viewed" record. `readVersion` is the
 * content version the client rendered (`readState.version`); the server
 * marks exactly that content read. Without it the server records only "last
 * viewed" and marks nothing read (#3075).
 */
export async function acknowledgeConversation(
  apiBase: string,
  conversationId: string,
  updatedAt: string,
  opts?: ClientRequestOptions,
  readVersion?: number,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/conversations/${encodeURIComponent(conversationId)}/acknowledgement`,
    'POST',
    opts,
    { updatedAt, ...(readVersion === undefined ? {} : { readVersion }) },
  );
  const result = await readConversationEnvelope<never>(response);
  if (!result.success) {
    throw envelopeError(response, result, 'Failed to acknowledge conversation');
  }
}

/**
 * Personal explicit resolution. A 404 means this host does not offer the
 * preview. `hidden` (third-party Session thread id to when it was hidden) is
 * absent from a host that cannot hide third-party Sessions.
 *
 * `autoSettled` is, per chat, when the host settled it because its pull
 * requests merged (the `settle-when-done` preview). That settlement stands
 * while the value equals the chat's `settled` time.
 */
export interface ConversationWorkState {
  settled: Record<string, string>;
  hidden?: Record<string, string>;
  autoSettled?: Record<string, string>;
  /** Supply this observation with changes so an unseen request wins over an offline snooze. */
  snoozeSnapshot?: number;
  /** Epoch ms, or null after a wake. Omitted by hosts without chat snooze sync. */
  snoozes?: Record<string, { until: number | null; revision: number }>;
  /** Pinned chats and Tasks to when each was pinned, epoch ms. */
  pins?: Record<string, number>;
  /** Tasks can be snoozed and pinned too, under `taskWorkKey`. */
  keepsTasks?: true;
}
export async function getConversationWorkState(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<ConversationWorkState | null> {
  const response = await getJson(
    `${apiBase}/api/conversations/work-state`,
    opts,
  );
  if (response.status === 404) return null;
  const result =
    await readConversationEnvelope<ConversationWorkState>(response);
  if (!response.ok || !result.success || !result.data)
    throw envelopeError(response, result, 'Could not read inbox resolution');
  return result.data;
}
export async function setConversationWorkState(
  apiBase: string,
  conversationId: string,
  change:
    | boolean
    | {
        snoozeUntil: number | null;
        expectedRevision: number;
        snapshot: number;
      }
    /** `ago`: ms since the person chose it, so device clocks don't matter. */
    | { pinned: boolean; ago: number },
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/conversations/${encodeURIComponent(conversationId)}/work-state`,
    'PUT',
    opts,
    typeof change === 'boolean' ? { settled: change } : change,
  );
  const result = await readConversationEnvelope<unknown>(response);
  if (!response.ok || !result.success)
    throw envelopeError(
      response,
      result,
      response.status === 404
        ? 'This host does not support conversation resolution. Enable its preview or update Station.'
        : 'Could not update conversation resolution',
    );
}

/**
 * Hide or unhide a third-party Session (by thread id) in the caller's own
 * inbox, on every device. Call only against a host whose work state carries
 * `hidden`.
 */
export async function setConversationInboxHidden(
  apiBase: string,
  sessionId: string,
  hidden: boolean,
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/conversations/${encodeURIComponent(sessionId)}/inbox-hidden`,
    'PUT',
    opts,
    { hidden },
  );
  const result = await readConversationEnvelope<unknown>(response);
  if (!response.ok || !result.success)
    throw envelopeError(
      response,
      result,
      'Could not update this session in your inbox',
    );
}

/** Metadata-only turn directory, backed by the host's indexed Session digest. */
export interface ConversationTurnDirectory {
  session: { conversationId: string; turnCount: number };
  turns: {
    turnId: string;
    startedAt: string;
    request?: string;
    outcome: 'completed' | 'failed' | 'interrupted' | 'open';
  }[];
  nextCursor: string | null;
}
export async function getConversationTurnDirectory(
  apiBase: string,
  conversationId: string,
  cursor?: string,
  opts?: ClientRequestOptions & { turnCountSnapshot?: number },
): Promise<ConversationTurnDirectory | null> {
  const { turnCountSnapshot, ...requestOptions } = opts ?? {};
  const params = new URLSearchParams({ turnLimit: '100' });
  if (cursor) params.set('cursor', cursor);
  if (turnCountSnapshot !== undefined) params.set('includeCount', 'false');
  const response = await getJson(
    `${apiBase}/api/orchestration/session-reads/${encodeURIComponent(conversationId)}/turn-directory?${params}`,
    requestOptions,
  );
  if (response.status === 404) return null;
  const result =
    await readConversationEnvelope<ConversationTurnDirectory>(response);
  if (!response.ok || !result.success || !result.data)
    throw envelopeError(response, result, 'Could not read the turn directory');
  const turnCount = result.data.session.turnCount ?? turnCountSnapshot;
  if (turnCount === undefined)
    throw new Error('Turn directory count was not supplied');
  return { ...result.data, session: { ...result.data.session, turnCount } };
}
