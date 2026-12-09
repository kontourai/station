import type { EngineCommandOutcome } from '@kontourai/station-contracts/engine-commands';
import type {
  SessionLiveContinuity,
  SessionRewindOutcome,
} from '@kontourai/station-contracts/provider';
import { useMutation, useQuery } from '@tanstack/react-query';
import { StationHttpError } from '../client/api-error-message';
import { reconnectEngineMcpServer as reconnectEngineMcpServerClient } from '../client/engine-mcp-servers';
import type { ApiRequestScope } from '../client/http';
import {
  getConversationUsageTree,
  getSessionBuilderRun,
  getSessionFlowRun,
  type SessionBuilderRunView,
  type SessionFlowRunView,
} from '../client/orchestration';
import {
  getSessionLiveContinuity,
  rewindSessionToTurn as rewindSessionToTurnClient,
} from '../client/session-rewind';
import {
  type ConnectionReadTarget,
  captureConnectionReadTarget,
} from '../connection-read-target';
import {
  type QueryConfig,
  resolveApiBase,
  useApiQuery,
  useCancelWhenInactive,
} from '../query-core';

export interface ReconnectEngineMcpServerInput {
  threadId: string;
  serverName: string;
  /** Begin the server's sign-in; its consent link arrives as a URL request. */
  startOAuth: boolean;
}

/**
 * Ask a Session's engine to restart one MCP server it runs itself (or begin
 * its sign-in). Answers the engine's `EngineCommandOutcome`; a host without
 * the route answers `unsupported`.
 */
export async function reconnectOrchestrationEngineMcpServer(
  input: ReconnectEngineMcpServerInput & { apiBase?: string },
): Promise<EngineCommandOutcome> {
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  return reconnectEngineMcpServerClient(
    resolvedApiBase,
    input.threadId,
    input.serverName,
    { startOAuth: input.startOAuth },
  );
}

export function useReconnectEngineMcpServerMutation(apiBase?: string) {
  return useMutation({
    mutationFn: (input: ReconnectEngineMcpServerInput) =>
      reconnectOrchestrationEngineMcpServer({ ...input, apiBase }),
  });
}

/**
 * What a Session's live engine declared it can do natively (`live: false`
 * when nothing holds it). A host without the read answers nothing offered.
 */
export function useSessionLiveContinuityQuery(
  threadId: string | undefined,
  apiBase?: string,
  config?: QueryConfig<SessionLiveContinuity>,
) {
  const target = captureConnectionReadTarget(config?.readTarget);
  apiBase = target?.targetApiBase ?? apiBase;
  return useApiQuery(
    [
      'orchestration-session-continuity',
      ...(target
        ? [target.requestScope.authorityKey, target.runtimeKey ?? '']
        : []),
      apiBase ?? 'default',
      threadId ?? '',
    ],
    async (signal) =>
      getSessionLiveContinuity(await resolveApiBase(apiBase), threadId ?? '', {
        signal,
        requestScope: target?.requestScope,
      }),
    {
      enabled: Boolean(threadId) && (config?.enabled ?? true),
      staleTime: config?.staleTime ?? 30_000,
      gcTime: config?.gcTime,
      refetchOnMount: config?.refetchOnMount,
      refetchInterval: config?.refetchInterval,
      retry: config?.retry ?? false,
      cancelWhenInactive: config?.cancelWhenInactive ?? true,
    },
  );
}

export interface RewindSessionToTurnInput {
  threadId: string;
  /** The turn to rewind to before; it and every later turn are hidden. */
  turnId: string;
}

/**
 * Rewind a Session's engine context in place to before one turn. Answers the
 * typed `SessionRewindOutcome`; a host without the route answers
 * `unsupported`.
 */
export async function rewindOrchestrationSessionToTurn(
  input: RewindSessionToTurnInput & {
    apiBase?: string;
    requestScope?: ApiRequestScope;
  },
): Promise<SessionRewindOutcome> {
  return rewindSessionToTurnClient(
    await resolveApiBase(input.apiBase),
    input.threadId,
    input.turnId,
    input.requestScope ? { requestScope: input.requestScope } : undefined,
  );
}

export function useRewindSessionToTurnMutation(
  apiBase?: string,
  requestScope?: ApiRequestScope,
) {
  return useMutation({
    mutationFn: (input: RewindSessionToTurnInput) =>
      rewindOrchestrationSessionToTurn({ ...input, apiBase, requestScope }),
  });
}

/**
 * A conversation's usage tree (`getConversationUsageTree`). Enabled by
 * default, and off for an empty id or `config.enabled: false`. It polls only
 * when `config.refetchInterval` is set, and stops polling after a 404 (no
 * orchestration record for this conversation) or a 422 (tree past its
 * bound): neither changes by asking again. Neither is retried.
 */
export function useConversationUsageTreeQuery(
  conversationId: string,
  apiBase?: string,
  config?: {
    enabled?: boolean;
    refetchInterval?: number | false;
    readTarget?: ConnectionReadTarget;
  },
) {
  const target = captureConnectionReadTarget(config?.readTarget);
  apiBase = target?.targetApiBase ?? apiBase;
  return useQuery({
    queryKey: [
      'orchestration-conversation-usage-tree',
      ...(target
        ? [target.runtimeKey ?? target.requestScope.authorityKey]
        : []),
      apiBase ?? 'default',
      conversationId,
    ],
    enabled: Boolean(conversationId) && (config?.enabled ?? true),
    queryFn: async ({ signal }) =>
      getConversationUsageTree(await resolveApiBase(apiBase), conversationId, {
        signal,
        requestScope: target?.requestScope,
      }),
    retry: false,
    staleTime: 2_000,
    refetchInterval: (query) =>
      isSettledUsageTreeRefusal(query.state.error)
        ? false
        : (config?.refetchInterval ?? false),
  });
}

/** A usage-tree answer that asking again cannot change. */
function isSettledUsageTreeRefusal(error: unknown): boolean {
  return (
    error instanceof StationHttpError &&
    (error.status === 404 || error.status === 422)
  );
}

/** Same retention `useApiQuery` gives an unconfigured read. */
const SESSION_RUN_PROBE_GC_TIME_MS = 10 * 60 * 1000;

/**
 * How often a "no run bound" answer is asked again while a caller still
 * polls. A run can be joined after the first look (a Builder sidecar written
 * mid-task), so a null does not stop the probe outright; it only slows it
 * from the 2s/10s bound-run cadence to this.
 */
const SESSION_RUN_ABSENT_REPROBE_MS = 30_000;

/**
 * The session's Flow/Builder run probes answer `null` only for a 404: the
 * server looked and found no run bound or joined to this session. The detail
 * used to re-ask that every 2s and 10s for as long as it stayed open (two
 * expected 404s per interval for a direct chat or an unjoined task), so a
 * null answer drops to {@link SESSION_RUN_ABSENT_REPROBE_MS}. A caller that
 * passes `refetchInterval: 0` (a finished session) polls neither. A failed
 * read is not an answer: it keeps whatever data it had, so a transient error
 * never slows the poll of a run that was bound.
 *
 * The function forms need `useQuery` directly; `QueryConfig.refetchInterval`
 * is a plain number on the public surface and stays that way.
 */
function pollWhileRunBound(intervalMs: number) {
  return (query: { state: { data: unknown } }) => {
    if (!intervalMs) return false;
    return query.state.data === null
      ? Math.max(intervalMs, SESSION_RUN_ABSENT_REPROBE_MS)
      : intervalMs;
  };
}

/**
 * Reopening a detail whose cached answer was "no run" re-asks once (when
 * stale), so a run joined after the first look is found on the next visit
 * instead of waiting out the cache. A bound run keeps Station's cache-first
 * mount default; its interval already refreshes it.
 */
function reprobeAbsentRunOnMount(query: { state: { data: unknown } }) {
  return query.state.data === null;
}

export function useSessionFlowRunQuery(
  threadId: string,
  apiBase?: string,
  config?: QueryConfig<SessionFlowRunView | null>,
) {
  const queryKey = [
    'orchestration-session-flow-run',
    apiBase ?? 'default',
    threadId,
  ];
  const enabled = Boolean(threadId) && (config?.enabled ?? true);
  useCancelWhenInactive(queryKey, enabled, config?.cancelWhenInactive);
  return useQuery({
    queryKey,
    queryFn: async () => {
      const resolvedApiBase = await resolveApiBase(apiBase);
      return getSessionFlowRun<SessionFlowRunView>(resolvedApiBase, threadId);
    },
    enabled,
    staleTime: config?.staleTime ?? 2_000,
    gcTime: config?.gcTime ?? SESSION_RUN_PROBE_GC_TIME_MS,
    refetchInterval: pollWhileRunBound(config?.refetchInterval ?? 2_000),
    refetchOnMount: reprobeAbsentRunOnMount,
  });
}

/**
 * The Builder run joined to this session (station#189 S4).
 *
 * A SEPARATE query from `useSessionFlowRunQuery`, not a field folded into it:
 * the auto-attached `station-delivery` run and the Builder run are different
 * runs, and a view that merges them cannot tell a stalled one from a live one.
 *
 * Ten seconds, not the Flow-run query's two. Every poll costs the server a
 * whole-workspace sidecar scan (readdir plus a parse of every `state.json`) on
 * its event loop, per open session detail — and the thing being polled is a
 * projection with no currency stamp, so a 2s cadence buys precision this row
 * is not entitled to claim anyway. Paying five times the I/O for it would be
 * pure cost.
 */
export function useSessionBuilderRunQuery(
  threadId: string,
  apiBase?: string,
  config?: QueryConfig<SessionBuilderRunView | null>,
) {
  const queryKey = [
    'orchestration-session-builder-run',
    apiBase ?? 'default',
    threadId,
  ];
  const enabled = Boolean(threadId) && (config?.enabled ?? true);
  useCancelWhenInactive(queryKey, enabled, config?.cancelWhenInactive);
  return useQuery({
    queryKey,
    queryFn: async () => {
      const resolvedApiBase = await resolveApiBase(apiBase);
      return getSessionBuilderRun<SessionBuilderRunView>(
        resolvedApiBase,
        threadId,
      );
    },
    enabled,
    staleTime: config?.staleTime ?? 10_000,
    gcTime: config?.gcTime ?? SESSION_RUN_PROBE_GC_TIME_MS,
    refetchInterval: pollWhileRunBound(config?.refetchInterval ?? 10_000),
    refetchOnMount: reprobeAbsentRunOnMount,
  });
}
