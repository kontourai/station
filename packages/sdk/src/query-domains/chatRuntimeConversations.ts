import type { DeleteConversationResult } from '@kontourai/station-contracts/orchestration';
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { _getApiBase } from '../api';
import {
  acknowledgeConversation as acknowledgeConversationRaw,
  deleteConversation as deleteConversationRaw,
  forkConversation as forkConversationRaw,
  getConversationDeletionPreview,
  getConversationMessages,
  listAgentConversationPage,
  listAgentConversations,
  listConversationInventory,
} from '../client/conversations';
import type { ApiRequestScope } from '../client/http';
import type { ConnectionReadTarget } from '../connection-read-target';
import { captureConnectionReadTarget } from '../connection-read-target';
import {
  type InventorySnapshot,
  markInventoryRead,
  restoreInventory,
} from '../inventory-read-state';
import {
  type MutationOptions,
  PERSISTED_QUERY_GC_TIME_MS,
  type QueryConfig,
  resolveApiBase,
  useCancelWhenInactive,
} from '../query-core';
import { conversationQueries } from '../queryFactories';
import { dispatchOrchestrationCommand } from './chatRuntimeOrchestration';
import { mapConversationMessages } from './chatRuntimeStream';
import type {
  ConversationListItem,
  ConversationLookup,
  ConversationMessage,
  ConversationSummary,
} from './chatRuntimeTypes';
import { readMarkerQueries } from './readMarkers';
import type { NormalizedSessionSummary } from './sessionSummaryNormalize';

export type {
  ConversationListItem,
  ConversationLookup,
  ConversationMessage,
  ConversationMessagePart,
  ConversationSummary,
} from './chatRuntimeTypes';

export interface MessageSearchResult {
  conversationId: string;
  messageId: string;
  /**
   * Present only for a match projected from another connected Station. This is
   * deliberately the local connection's stable source identity, not a remote
   * assertion about the current user's authority.
   */
  sourceInstanceId?: string;
  sourceInstanceName?: string;
  role: 'user' | 'assistant';
  excerpt: string;
  projectSlug?: string;
  engine?: string;
  agentSlug?: string;
}

/** An independently observed outcome for one Station in a federated search. */
export interface MessageSearchInstance {
  instanceId: string;
  instanceName: string;
  status:
    | 'available'
    | 'empty'
    | 'authentication_required'
    | 'timed_out'
    | 'refused'
    | 'unreachable'
    | 'deferred';
}

export interface MessageSearchResponse {
  matches: MessageSearchResult[];
  instances: MessageSearchInstance[];
  /** Connected Stations skipped by the fixed fan-out budget. */
  deferredInstanceCount: number;
}

/** Derived, discardable model output kept outside the conversation transcript. */
/** V2 contract; optional v1 fields keep old persisted reads representable. */
export type SessionSummary = NormalizedSessionSummary;

async function sessionSummaryRequest<T>(
  agentSlug: string,
  conversationId: string,
  method: 'GET' | 'POST' | 'DELETE',
  action?: 'dismiss' | 'show',
): Promise<T> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}/summary${action ? `/${action}` : ''}`,
    { method },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: T;
    error?: string;
  };
  if (!response.ok || !result.success)
    throw new Error(apiErrorMessage(result, 'Session summary request failed'));
  return result.data as T;
}

export async function fetchSessionSummary(
  agentSlug: string,
  conversationId: string,
) {
  const [{ normalizeSessionSummary }, value] = await Promise.all([
    import('./sessionSummaryNormalize'),
    sessionSummaryRequest<unknown>(agentSlug, conversationId, 'GET'),
  ]);
  return normalizeSessionSummary(value);
}

export function useSessionSummaryQuery(
  agentSlug: string | undefined,
  conversationId: string | undefined,
  /** Canonical history/evidence revision, not merely the newest visible turn. */
  transcriptExtent?: string | number,
) {
  return useQuery({
    queryKey: ['session-summary', agentSlug, conversationId, transcriptExtent],
    queryFn: () => fetchSessionSummary(agentSlug!, conversationId!),
    enabled: Boolean(agentSlug && conversationId),
    staleTime: 0,
  });
}

/**
 * kontourai/station#3310: a stable mutation key so any surface can observe
 * in-flight/failed generation via `useMutationState` — the entry point (the
 * chat-settings menu) and the transcript's summary card are different
 * components with independent mutation instances.
 */
export const SESSION_SUMMARY_GENERATE_MUTATION_KEY = [
  'session-summary-generate',
] as const;

export function useGenerateSessionSummaryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: SESSION_SUMMARY_GENERATE_MUTATION_KEY,
    mutationFn: ({
      agentSlug,
      conversationId,
    }: {
      agentSlug: string;
      conversationId: string;
    }) =>
      sessionSummaryRequest<SessionSummary>(agentSlug, conversationId, 'POST'),
    onSuccess: (_data, variables) =>
      queryClient.invalidateQueries({
        queryKey: [
          'session-summary',
          variables.agentSlug,
          variables.conversationId,
        ],
      }),
  });
}

export function useDismissSessionSummaryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      agentSlug,
      conversationId,
    }: {
      agentSlug: string;
      conversationId: string;
    }) =>
      sessionSummaryRequest<void>(agentSlug, conversationId, 'POST', 'dismiss'),
    onSuccess: (_data, variables) =>
      queryClient.invalidateQueries({
        queryKey: [
          'session-summary',
          variables.agentSlug,
          variables.conversationId,
        ],
      }),
  });
}

/** Restores a dismissed derived summary without regenerating or deleting it. */
export function useShowSessionSummaryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      agentSlug,
      conversationId,
    }: {
      agentSlug: string;
      conversationId: string;
    }) =>
      sessionSummaryRequest<void>(agentSlug, conversationId, 'POST', 'show'),
    onSuccess: (_data, variables) =>
      queryClient.invalidateQueries({
        queryKey: [
          'session-summary',
          variables.agentSlug,
          variables.conversationId,
        ],
      }),
  });
}

/** Separate destructive UI identity; it must never borrow dismiss state. */
export function useDeleteSessionSummaryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['session-summary-delete'] as const,
    mutationFn: ({
      agentSlug,
      conversationId,
    }: {
      agentSlug: string;
      conversationId: string;
    }) => sessionSummaryRequest<void>(agentSlug, conversationId, 'DELETE'),
    onSuccess: (_data, variables) =>
      queryClient.invalidateQueries({
        queryKey: [
          'session-summary',
          variables.agentSlug,
          variables.conversationId,
        ],
      }),
  });
}

/** Command-palette transcript search. The server owns ACL and indexing. */
export async function fetchMessageSearch(
  query: string,
  apiBase?: string,
  signal?: AbortSignal,
): Promise<MessageSearchResponse> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/conversations/search?query=${encodeURIComponent(query)}`,
    { signal },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: MessageSearchResult[];
    instances?: MessageSearchInstance[];
    deferredInstanceCount?: number;
    error?: string;
  };
  if (!response.ok || !result.success) {
    // With its status, so a caller can tell a refusal from an outage.
    throw Object.assign(
      new Error(apiErrorMessage(result, 'Failed to search messages')),
      { status: response.status },
    );
  }
  return {
    matches: result.data ?? [],
    instances: result.instances ?? [],
    deferredInstanceCount: result.deferredInstanceCount ?? 0,
  };
}

export function useMessageSearchQuery(
  query: string,
  config?: QueryConfig<MessageSearchResponse>,
) {
  const normalized = query.trim();
  return useQuery({
    queryKey: ['message-search', normalized],
    queryFn: ({ signal }) => fetchMessageSearch(normalized, undefined, signal),
    enabled: normalized.length >= 2 && (config?.enabled ?? true),
    staleTime: 0,
    gcTime: config?.gcTime ?? PERSISTED_QUERY_GC_TIME_MS,
    retry: config?.retry,
  });
}

export async function fetchAgentConversations(
  agentSlug: string,
): Promise<ConversationSummary[]> {
  const apiBase = await _getApiBase();
  return listAgentConversations(apiBase, agentSlug) as Promise<
    ConversationSummary[]
  >;
}

export async function fetchAgentConversationPage(
  agentSlug: string,
  options?: { cursor?: string; limit?: number; signal?: AbortSignal },
) {
  const apiBase = await _getApiBase();
  return listAgentConversationPage(apiBase, agentSlug, options);
}

/** Fetch one page of the global Conversation inventory. */
export async function fetchConversationInventory(
  apiBase?: string,
  options?: {
    cursor?: string;
    limit?: number;
    signal?: AbortSignal;
    requestScope?: ApiRequestScope;
    source?: 'store';
  },
): Promise<{
  items: ConversationListItem[];
  hasMore: boolean;
  nextCursor?: string;
}> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  // station#1778: the assertion below is over HTTP, not a validation — see
  // `normalizeRequestAnswerability`. Same version-skew surface as the
  // orchestration fetches.
  const page = (await listConversationInventory(resolvedApiBase, {
    limit: options?.limit ?? 100,
    ...(options?.cursor ? { cursor: options.cursor } : {}),
    ...(options?.source ? { source: options.source } : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(options?.requestScope ? { requestScope: options.requestScope } : {}),
  })) as {
    items: ConversationListItem[];
    hasMore: boolean;
    nextCursor?: string;
  };
  return {
    items: page.items
      .filter((item) => !options?.source || item.source === options.source)
      .map(withNormalizedAnswerability),
    hasMore: page.hasMore,
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
  };
}

export async function acknowledgeConversation(
  conversationId: string,
  updatedAt: string,
  readVersion?: number,
  options?: { keepalive?: boolean },
): Promise<void> {
  const apiBase = await _getApiBase();
  await acknowledgeConversationRaw(
    apiBase,
    conversationId,
    updatedAt,
    options,
    readVersion,
  );
}

export async function renameConversation(
  agentSlug: string,
  conversationId: string,
  /** An empty name clears the one a person gave an engine's chat. */
  title: string,
): Promise<{ title?: string }> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: unknown;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to rename conversation'));
  }
  return result.data as { title?: string };
}

export async function regenerateConversationTitle(
  agentSlug: string,
  conversationId: string,
  options?: { replaceManualTitle?: boolean },
): Promise<unknown> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}/regenerate-title`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options ?? {}),
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: unknown;
    error?: string;
  };
  if (!result.success)
    throw new Error(
      apiErrorMessage(result, 'Failed to regenerate conversation title'),
    );
  return result.data;
}

export async function deleteConversation(
  agentSlug: string,
  conversationId: string,
): Promise<void> {
  const apiBase = await _getApiBase();
  await deleteConversationRaw(apiBase, agentSlug, conversationId);
}

export async function forkConversation(
  sourceAgent: string,
  sourceConversationId: string,
  targetAgent: string,
  options?: Parameters<typeof forkConversationRaw>[4],
) {
  return forkConversationRaw(
    await _getApiBase(),
    sourceAgent,
    sourceConversationId,
    targetAgent,
    options,
  );
}

export async function fetchConversationMessages(
  agentSlug: string,
  conversationId: string,
  toolMappings: Record<
    string,
    { server?: string; toolName?: string; originalName?: string }
  > = {},
  target?: ConnectionReadTarget,
): Promise<ConversationMessage[]> {
  const apiBase = target?.targetApiBase ?? (await _getApiBase());
  const data = await getConversationMessages(
    apiBase,
    agentSlug,
    conversationId,
    target ? { requestScope: target.requestScope } : undefined,
  );
  return mapConversationMessages(
    data as Parameters<typeof mapConversationMessages>[0],
    toolMappings,
  );
}

/**
 * Look a conversation up by id.
 *
 * `null` means ONE thing: STATION'S CONVERSATIONS ROUTE answered that it has no
 * such conversation — a 404 carrying that route's own `{ success: false }`
 * envelope. Every other outcome throws a `StationHttpError` carrying the status
 * and the server's message.
 *
 * The distinction is load-bearing rather than tidy (#1582). This used to
 * return `null` for any `{ success: false }` envelope, and the route emits
 * that shape for a 500 (`conversationRouteFailure`), a 400 (a reserved agent
 * identity) and a 401 as readily as for a miss. Its one caller,
 * `useChatDockActiveChatSync`, treats `null` as "this id names nothing" and
 * drops the `?chat=` pointer on it — so a transient server or auth blip during
 * a reload silently discarded a REAL conversation's pointer, the exact failure
 * archive#1284 exists to prevent. A thrown error keeps that caller on its
 * retry-then-reveal path, where an unresolved lookup belongs.
 *
 * BOTH halves are required, which is why the status alone is not the test: a
 * reverse proxy, a stale service worker or a misrouted API base can answer 404
 * for a conversation that exists, and none of them speak this envelope. Such a
 * 404 is an unresolved lookup, not an absence, and throws.
 */
export async function fetchConversationById(
  conversationId: string,
  apiBase?: string,
): Promise<ConversationLookup | null> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/conversations/${encodeURIComponent(conversationId)}`,
  );
  const result = (await response.json().catch(unlessDeadline(() => null))) as {
    success?: boolean;
    data?: ConversationLookup;
    error?: string;
  } | null;
  // The route's own answer, not the status on its own: only this pairing means
  // "no such conversation here".
  if (response.status === 404 && result?.success === false) return null;
  if (!response.ok || !result?.success) {
    throw new StationHttpError(
      response.status,
      apiErrorMessage(result ?? {}, 'Conversation lookup failed'),
    );
  }
  return result.data ?? null;
}

export function useConversationsQuery(
  agentSlug: string | undefined,
  config?: QueryConfig<any>,
) {
  return useQuery({
    ...(agentSlug
      ? conversationQueries.list(agentSlug, config?.readTarget)
      : {
          queryKey: ['conversations'],
          queryFn: async () => [],
          staleTime: 0,
        }),
    enabled: !!agentSlug && (config?.enabled ?? true),
    staleTime: config?.staleTime,
    // station#1223: see PERSISTED_QUERY_GC_TIME_MS.
    gcTime: config?.gcTime ?? PERSISTED_QUERY_GC_TIME_MS,
  });
}

export function useConversationInventoryQuery(
  config?: QueryConfig<ConversationListItem[]> & {
    /** Only the chats saved as files (see `ConversationInventoryOptions`). */
    source?: 'store';
  },
) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  const queryClient = useQueryClient();
  const source = config?.source;
  const read = source
    ? conversationQueries.fileChats(readTarget)
    : conversationQueries.inventory(readTarget);
  const { queryKey } = read;
  const enabled = config?.enabled ?? true;
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      fetchConversationInventory(readTarget?.targetApiBase, {
        ...(readTarget ? { requestScope: readTarget.requestScope } : {}),
        ...(typeof pageParam === 'string' ? { cursor: pageParam } : {}),
        ...(source ? { source, limit: 50 } : {}),
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.nextCursor : undefined),
    staleTime: config?.staleTime ?? read.staleTime,
    gcTime:
      config?.gcTime ??
      queryClient.getQueryDefaults(queryKey)?.gcTime ??
      PERSISTED_QUERY_GC_TIME_MS,
    enabled,
    refetchInterval: config?.refetchInterval,
    retry: config?.retry,
    retryDelay: config?.retryDelay,
    // Only when given: an explicit undefined would hide the client's default.
    ...(config?.refetchOnMount !== undefined && {
      refetchOnMount: config.refetchOnMount,
    }),
  });
  useCancelWhenInactive(queryKey, enabled, config?.cancelWhenInactive);
  const pages = query.data?.pages;
  const data = useMemo(() => pages?.flatMap((page) => page.items), [pages]);
  return {
    ...query,
    data,
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMoreError: query.isFetchNextPageError,
    loadMore: () => query.fetchNextPage(),
  };
}

/**
 * `updatedAt` is the inventory version shown (the "last viewed" record);
 * `readVersion` the content version rendered (`readState.version`), which
 * is what the server marks read.
 */
export interface AcknowledgeConversationVariables {
  conversationId: string;
  updatedAt: string;
  readVersion?: number;
  /** Lets the write outlive the page, for one sent while it is closing. */
  keepalive?: boolean;
}

export function useAcknowledgeConversationMutation(
  options?: MutationOptions<void, AcknowledgeConversationVariables>,
) {
  const queryClient = useQueryClient();
  const inventoryKey = conversationQueries.inventory().queryKey;
  return useMutation<
    void,
    Error,
    AcknowledgeConversationVariables,
    InventorySnapshot | undefined
  >({
    mutationFn: ({ conversationId, updatedAt, readVersion, keepalive }) =>
      acknowledgeConversation(
        conversationId,
        updatedAt,
        readVersion,
        keepalive ? { keepalive } : undefined,
      ),
    // #3075: the row reads as read the moment it is opened, by the server's
    // own rule; a refusal restores it. Only the rendered content version can
    // say what was read; without one the server's answer decides.
    onMutate: ({ conversationId, readVersion }) =>
      readVersion === undefined
        ? undefined
        : markInventoryRead(queryClient, conversationId, readVersion),
    onSuccess: (data, variables) => {
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables, snapshot) => {
      restoreInventory(queryClient, snapshot);
      options?.onError?.(error as Error, variables);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: inventoryKey });
      void queryClient.invalidateQueries({
        queryKey: readMarkerQueries.all(),
      });
    },
  });
}

export function useRenameConversationMutation(
  options?: MutationOptions<
    { title?: string },
    { agentSlug: string; conversationId: string; title: string }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      agentSlug,
      conversationId,
      title,
    }: {
      agentSlug: string;
      conversationId: string;
      title: string;
    }) => renameConversation(agentSlug, conversationId, title),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['conversations', variables.agentSlug],
      });
      queryClient.invalidateQueries({
        queryKey: conversationQueries.inventory().queryKey,
      });
      queryClient.invalidateQueries({
        queryKey: conversationQueries.fileChats().queryKey,
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useRegenerateConversationTitleMutation(
  options?: MutationOptions<
    unknown,
    {
      agentSlug: string;
      conversationId: string;
      replaceManualTitle?: boolean;
    }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      agentSlug,
      conversationId,
      replaceManualTitle,
    }: {
      agentSlug: string;
      conversationId: string;
      replaceManualTitle?: boolean;
    }) =>
      regenerateConversationTitle(agentSlug, conversationId, {
        replaceManualTitle,
      }),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['conversations', variables.agentSlug],
      });
      queryClient.invalidateQueries({
        queryKey: conversationQueries.inventory().queryKey,
      });
      queryClient.invalidateQueries({
        queryKey: conversationQueries.fileChats().queryKey,
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) =>
      options?.onError?.(error as Error, variables),
  });
}

const RETRY_LONGEST_MS = 15_000;

/** Deleted meanwhile, or somewhere else: asking again changes nothing. */
const isGone = (error: unknown) =>
  [404, 410].includes(Number((error as { status?: unknown } | null)?.status));

/**
 * What deleting each of these chats would take, stop and leave, as it stands
 * now. One that can't be read is asked again by itself, until the question is
 * closed.
 */
export function useConversationDeletionPreviews(
  conversationIds: readonly string[],
) {
  return useQueries({
    queries: conversationIds.map((conversationId) => ({
      queryKey: ['conversation-deletion', conversationId],
      queryFn: async () =>
        getConversationDeletionPreview(await _getApiBase(), conversationId),
      // Never an earlier answer: a person decides by this one.
      staleTime: 0,
      gcTime: 0,
      retry: false,
      refetchInterval: ({
        state,
      }: {
        state: { status: string; error: unknown; errorUpdateCount: number };
      }) =>
        state.status === 'error' && !isGone(state.error)
          ? Math.min(1_000 * 2 ** state.errorUpdateCount, RETRY_LONGEST_MS)
          : (false as const),
    })),
    combine: (results) =>
      results.map(({ data, isError, error }) => ({
        data,
        isError,
        gone: isError && isGone(error),
      })),
  });
}

/** Deletes a chat that Station keeps, for good. */
export function useDeleteChatMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (threadId: string) =>
      dispatchOrchestrationCommand<DeleteConversationResult>({
        type: 'deleteConversation',
        threadId,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({
        queryKey: conversationQueries.inventory().queryKey,
      });
    },
  });
}

export function useDeleteConversationMutation(
  options?: MutationOptions<
    void,
    { agentSlug: string; conversationId: string }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      agentSlug,
      conversationId,
    }: {
      agentSlug: string;
      conversationId: string;
    }) => deleteConversation(agentSlug, conversationId),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['conversations', variables.agentSlug],
      });
      queryClient.invalidateQueries({
        queryKey: conversationQueries.inventory().queryKey,
      });
      queryClient.invalidateQueries({
        queryKey: conversationQueries.fileChats().queryKey,
      });
      queryClient.removeQueries({
        queryKey: ['messages', variables.agentSlug, variables.conversationId],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

import { withNormalizedAnswerability } from '@kontourai/station-contracts/orchestration';
import { apiErrorMessage } from '../api-core';
import { authenticatedFetch, StationHttpError } from '../client/http';
import { unlessDeadline } from '../client/request-deadline';
