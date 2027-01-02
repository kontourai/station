import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import {
  CHILD_WORK_TRANSCRIPT_PAGE_MAX,
  type ChildWorkTranscriptPage,
} from '@kontourai/station-contracts/child-work';
import type { ConversationContextBoundaryProjection } from '@kontourai/station-contracts/conversation-context-boundary';
import type { EngineCommandOutcome } from '@kontourai/station-contracts/engine-commands';
import type { HarnessQuestionAnswers } from '@kontourai/station-contracts/harness-questions';
import type { InputRequestContent } from '@kontourai/station-contracts/input-request';
import type {
  AdoptedSessionResult,
  AdoptSessionTarget,
  InterruptTurnResult,
  OrchestrationConversationEventWindow,
  OrchestrationSessionEventWindow,
} from '@kontourai/station-contracts/orchestration';
import {
  COOPERATIVE_STOP_BUDGET_MS,
  withNormalizedAnswerability,
} from '@kontourai/station-contracts/orchestration';
import type {
  SessionLiveContinuity,
  SessionRewindOutcome,
} from '@kontourai/station-contracts/provider';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  type InfiniteData,
  type UseQueryResult,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useContext, useEffect, useMemo } from 'react';
import { apiErrorMessage } from '../api-core';
import { StationHttpError } from '../client/api-error-message';
import { ChatHttpError } from '../client/chatHttpError';
import {
  type DelegatedTaskHandle,
  type DelegatedTaskInterruptResult,
  type DelegateTaskInput,
  type DelegationOptions,
  type DiscoverDelegationOptionsInput,
  delegateTask as delegateTaskClient,
  discoverDelegationOptions as discoverDelegationOptionsClient,
  type InterruptDelegatedTaskInput,
  interruptDelegatedTask as interruptDelegatedTaskClient,
  type ProviderTaskStopResult,
  stopProviderTask as stopProviderTaskClient,
} from '../client/delegations';
import { reconnectEngineMcpServer as reconnectEngineMcpServerClient } from '../client/engine-mcp-servers';
import {
  continueExecutionMessage,
  getConversationContextBoundaryStatus,
} from '../client/execution';
import {
  type ApiRequestScope,
  authenticatedFetch,
  type ClientRequestOptions,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  getJson,
  isApiRequestScope,
  mutateJson,
  StationRequestAuthorityError,
} from '../client/http';
import {
  getChildWorkInstructions,
  getChildWorkTranscript,
  getConversationUsageTree,
  getOrchestrationConversationEventWindow,
  getOrchestrationSessionEventWindow,
  getSessionBuilderRun,
  getSessionFlowRun,
  inspectSteerInput as inspectSteerInputClient,
  type SessionBuilderRunView,
  type SessionFlowRunView,
  type SteerChildWorkInput,
  steerChildWork,
  steerTurn as steerTurnClient,
} from '../client/orchestration';
import { StationRequestTimeoutError } from '../client/request-deadline';
import {
  chooseSentTurnKey,
  hasRecordedTurnFailure,
  rememberSentTurnKey,
} from '../client/sent-turn-key';
import {
  getSessionLiveContinuity,
  rewindSessionToTurn as rewindSessionToTurnClient,
} from '../client/session-rewind';
import { isStationAnswer } from '../client/station-envelope';
import {
  type ConnectionReadTarget,
  captureConnectionReadTarget,
} from '../connection-read-target';
import { OrchestrationSessionsContext } from '../orchestrationSessionsContext';
import {
  type MutationOptions,
  type QueryConfig,
  resolveApiBase,
  useApiQuery,
  useApiQueryWithSharing,
  useCancelWhenInactive,
} from '../query-core';
import { orchestrationQueries } from '../queryFactories';
import type {
  OrchestrationCommandDispatchResult,
  OrchestrationCommandInput,
  OrchestrationCommandReceipt,
  OrchestrationEngineId,
  OrchestrationProviderSummary,
  OrchestrationSessionDetail,
  OrchestrationSessionSummary,
  SessionBoardItem,
  TerminalProcessDetail,
  TerminalProcessSummary,
} from './chatRuntimeTypes';
import { shareSessionReadModel } from './sessionStructuralSharing';

export type {
  DelegatedTaskHandle,
  DelegateTaskInput,
  DelegationOptions,
  DelegationProjectSlugJoin,
  DelegationTargetOption,
} from '../client/delegations';

export type {
  SessionBuilderRunView,
  SessionFlowRunView,
} from '../client/orchestration';
export type {
  OrchestrationCommandDispatchResult,
  OrchestrationCommandInput,
  OrchestrationCommandReceipt,
  OrchestrationEngineId,
  OrchestrationProviderSummary,
  OrchestrationSessionDetail,
  OrchestrationSessionSummary,
  SessionBoardItem,
  SessionControlMode,
  TerminalProcessDetail,
  TerminalProcessSummary,
} from './chatRuntimeTypes';

export type DelegationOptionsInput = DiscoverDelegationOptionsInput;

export type AdoptSessionFailureClass =
  | 'certain-response'
  | 'certain-not-sent'
  | 'uncertain-no-response';

/** A classified adoption failure so callers can make an honest retry decision. */
export class AdoptSessionError extends Error {
  readonly failureClass: AdoptSessionFailureClass;
  readonly retryable: boolean;
  readonly status?: number;
  readonly cause?: unknown;
  /**
   * #3386: Station's own reason for a refusal it says will not change on
   * retry (a folder Station will not continue in), for showing as written.
   */
  readonly refusal?: string;
  /**
   * Station's typed refusal code, when it sent one. `continuation_source_active`
   * means the source is still running and nothing was created; the same
   * request with `continueWhileSourceActive` proceeds.
   */
  readonly code?: string;

  constructor(input: {
    failureClass: AdoptSessionFailureClass;
    message: string;
    retryable: boolean;
    status?: number;
    cause?: unknown;
    refusal?: string;
    code?: string;
  }) {
    super(input.message);
    this.name = 'AdoptSessionError';
    this.failureClass = input.failureClass;
    this.retryable = input.retryable;
    this.status = input.status;
    this.cause = input.cause;
    if (input.refusal) this.refusal = input.refusal;
    if (input.code) this.code = input.code;
  }
}

export async function fetchOrchestrationSessionEventWindow(
  threadId: string,
  apiBase?: string,
  input?: { cursor?: string; turnLimit?: number; direction?: 'newest' },
  opts?: ClientRequestOptions,
): Promise<OrchestrationSessionEventWindow> {
  const page =
    await getOrchestrationSessionEventWindow<OrchestrationSessionEventWindow>(
      await resolveApiBase(apiBase),
      threadId,
      input,
      opts,
    );
  if (page.protocolVersion !== 1) {
    throw new Error('Session history requires a server upgrade');
  }
  return page;
}

/** Latest turn only; activity reads never paginate or populate session detail. */
export function useOrchestrationSessionActivityQuery(
  threadId: string,
  apiBase?: string,
  config?: QueryConfig<OrchestrationSessionEventWindow>,
) {
  const target = captureConnectionReadTarget(config?.readTarget);
  apiBase = target?.targetApiBase ?? apiBase;
  return useApiQuery(
    [
      'orchestration-session-activity',
      ...(target
        ? [target.requestScope.authorityKey, target.runtimeKey ?? '']
        : []),
      apiBase ?? 'default',
      threadId,
    ],
    (signal) =>
      fetchOrchestrationSessionEventWindow(
        threadId,
        apiBase,
        { direction: 'newest', turnLimit: 1 },
        { signal, requestScope: target?.requestScope },
      ),
    {
      enabled: Boolean(threadId) && (config?.enabled ?? true),
      staleTime: config?.staleTime ?? 0,
      gcTime: config?.gcTime,
      refetchOnMount: config?.refetchOnMount ?? 'always',
      refetchInterval: config?.refetchInterval,
      retry: config?.retry ?? false,
      cancelWhenInactive: config?.cancelWhenInactive ?? true,
    },
  );
}

export async function fetchOrchestrationConversationEventWindow(
  conversationId: string,
  apiBase?: string,
  input?: { cursor?: string; turnLimit?: number; direction?: 'newest' },
  opts?: ClientRequestOptions,
): Promise<OrchestrationConversationEventWindow> {
  const page =
    await getOrchestrationConversationEventWindow<OrchestrationConversationEventWindow>(
      await resolveApiBase(apiBase),
      conversationId,
      input,
      opts,
    );
  if (page.protocolVersion !== 1) {
    throw new Error('Conversation history requires a server upgrade');
  }
  return page;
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

/** Reconciles one persisted context-boundary intent after reload or reconnect. */
export async function fetchConversationContextBoundaryStatus(
  conversationId: string,
  idempotencyKey: string,
  apiBase?: string,
  request?: Pick<ClientRequestOptions, 'signal' | 'requestScope'>,
): Promise<ConversationContextBoundaryProjection> {
  return getConversationContextBoundaryStatus(
    await resolveApiBase(apiBase),
    conversationId,
    idempotencyKey,
    request,
  );
}

export function useConversationContextBoundaryStatusQuery(
  conversationId: string,
  idempotencyKey: string,
  apiBase?: string,
  config?: QueryConfig<ConversationContextBoundaryProjection> &
    Pick<ClientRequestOptions, 'requestScope'>,
) {
  const query = orchestrationQueries.contextBoundary(
    conversationId,
    idempotencyKey,
  );
  const requestScope = config?.requestScope;
  return useApiQuery(
    [
      ...query.queryKey,
      apiBase ?? 'default',
      ...(requestScope ? [requestScope.authorityKey] : []),
    ],
    (signal) =>
      fetchConversationContextBoundaryStatus(
        conversationId,
        idempotencyKey,
        apiBase,
        {
          signal,
          requestScope,
        },
      ),
    {
      enabled:
        Boolean(conversationId && idempotencyKey) && (config?.enabled ?? true),
      staleTime: config?.staleTime ?? query.staleTime,
      gcTime: config?.gcTime,
      refetchOnMount: config?.refetchOnMount ?? 'always',
      refetchInterval: config?.refetchInterval ?? 2_000,
      retry: config?.retry ?? false,
      cancelWhenInactive: config?.cancelWhenInactive ?? true,
    },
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

/**
 * One delegation dispatch, bound to the authority its caller captured (#480
 * review). `apiBase` + `requestScope` are PER-INVOCATION values, frozen by
 * the caller before the call: an explicit `apiBase` is used verbatim and the
 * ambient `_getApiBase()` is never consulted for that invocation, and the
 * scope travels as `ClientRequestOptions` through the transport's
 * dispatch/body authority guards — never in the public request body, which
 * stays exactly `DelegateTaskInput`. A Home/credential rotation that lands
 * across the awaits therefore refuses (`StationRequestAuthorityError`,
 * nothing sent) instead of dispatching the old intent under new credentials.
 * React Query re-renders likewise cannot redirect an in-flight invocation:
 * the mutation function closes over these variables, not hook options.
 */
export interface DelegateOrchestrationTaskInvocation {
  /** Public request body. Scope and functions never belong here. */
  input: DelegateTaskInput;
  /** Per-invocation Home address; hook default applies only when omitted. */
  apiBase?: string;
  /**
   * Per-invocation authority snapshot. Only the `apiBase`/`authorityKey`
   * scalars are retained (copied at the boundary); functions such as
   * `isCurrent` are transport-local and never cross it.
   */
  requestScope?: ApiRequestScope;
}

/** Snapshot the scope scalars at the invocation boundary; never functions. */
function snapshotInvocationScope(
  scope: ApiRequestScope | undefined,
): ApiRequestScope | undefined {
  if (!isApiRequestScope(scope)) return undefined;
  return { apiBase: scope.apiBase, authorityKey: scope.authorityKey };
}

export async function delegateOrchestrationTask(
  input: DelegateTaskInput & { apiBase?: string },
  opts?: ClientRequestOptions,
): Promise<DelegatedTaskHandle> {
  const invocationApiBase = input.apiBase;
  const resolvedApiBase = await resolveApiBase(invocationApiBase);
  const { apiBase: _apiBase, ...body } = input;
  return delegateTaskClient(resolvedApiBase, body, opts);
}

/**
 * What `useDelegateOrchestrationTaskMutation`'s mutation function accepts.
 * The plain `DelegateTaskInput` form is the ORIGINAL published shape
 * (station-core 0.x, exported from the SDK barrel): it keeps its exact old
 * behavior — the hook's `apiBase` default and the ambient authority, no
 * captured scope — so existing consumers are unaffected. Placement callers
 * (#480) use the explicit per-invocation envelope instead.
 */
export type DelegateOrchestrationTaskMutationVariables =
  | DelegateTaskInput
  | DelegateOrchestrationTaskInvocation;

function isDelegateOrchestrationTaskInvocation(
  variables: DelegateOrchestrationTaskMutationVariables,
): variables is DelegateOrchestrationTaskInvocation {
  return (
    typeof variables === 'object' &&
    variables !== null &&
    'input' in variables &&
    typeof (variables as DelegateOrchestrationTaskInvocation).input === 'object'
  );
}

export function useDelegateOrchestrationTaskMutation(
  apiBase?: string,
  options?: MutationOptions<
    DelegatedTaskHandle,
    DelegateOrchestrationTaskMutationVariables
  >,
) {
  return useMutation({
    mutationFn: (variables: DelegateOrchestrationTaskMutationVariables) => {
      // Legacy published shape: the input IS the request body, resolved
      // against the hook default and ambient authority exactly as before.
      if (!isDelegateOrchestrationTaskInvocation(variables)) {
        return delegateOrchestrationTask({ ...variables, apiBase });
      }
      const scope = snapshotInvocationScope(variables.requestScope);
      const invocationApiBase = variables.apiBase ?? apiBase;
      return delegateOrchestrationTask(
        {
          ...variables.input,
          ...(invocationApiBase === undefined
            ? {}
            : { apiBase: invocationApiBase }),
        },
        scope ? { requestScope: scope } : undefined,
      );
    },
    onSuccess: (data, variables) => options?.onSuccess?.(data, variables),
    onError: (error, variables) =>
      options?.onError?.(error as Error, variables),
  });
}

export interface InterruptOrchestrationDelegatedTaskInput
  extends InterruptDelegatedTaskInput {
  taskId: string;
}

export async function interruptOrchestrationDelegatedTask(
  input: InterruptOrchestrationDelegatedTaskInput & { apiBase?: string },
): Promise<DelegatedTaskInterruptResult> {
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  const { apiBase: _apiBase, taskId, ...body } = input;
  return interruptDelegatedTaskClient(resolvedApiBase, taskId, body);
}

export interface StopProviderTaskInput {
  threadId: string;
  taskId: string;
}

/**
 * station#1877: stop one provider-reported subagent. Distinct from
 * `useInterruptDelegatedTaskMutation`, which targets a Station delegate — a
 * task with its own session — rather than an engine's own subagent.
 */
export async function stopOrchestrationProviderTask(
  input: StopProviderTaskInput & { apiBase?: string },
): Promise<ProviderTaskStopResult> {
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  return stopProviderTaskClient(resolvedApiBase, input.threadId, input.taskId);
}

export function useStopProviderTaskMutation(apiBase?: string) {
  return useMutation({
    mutationFn: (input: StopProviderTaskInput) =>
      stopOrchestrationProviderTask({ ...input, apiBase }),
  });
}

export interface ReconnectEngineMcpServerInput {
  threadId: string;
  requestScope?: ApiRequestScope;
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
  const resolvedApiBase =
    input.requestScope?.apiBase ?? (await resolveApiBase(input.apiBase));
  return reconnectEngineMcpServerClient(
    resolvedApiBase,
    input.threadId,
    input.serverName,
    { startOAuth: input.startOAuth },
    { requestScope: input.requestScope },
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

/** #3163: one page of transcript messages per fetch. */
const CHILD_WORK_TRANSCRIPT_PAGE_SIZE = 30;

/**
 * #3163: an engine subagent's own read-only transcript, paged by message.
 * `fetchNextPage` continues where the last page ended. Off until `enabled`,
 * so a closed row reads nothing. Running children poll every two seconds;
 * the live child-work owner disables polling when the child settles.
 */
export function useChildWorkTranscriptQuery(
  input: {
    threadId: string;
    childId: string;
    enabled?: boolean;
    /** Re-read a live child through the query owner; stops when the reader unmounts. */
    running?: boolean;
    requestScope?: ApiRequestScope;
  },
  apiBase?: string,
) {
  return useInfiniteQuery({
    queryKey: [
      'orchestration-child-work-transcript',
      apiBase ?? 'default',
      input.threadId,
      input.childId,
      ...(input.requestScope ? [input.requestScope.authorityKey] : []),
    ],
    enabled:
      (input.enabled ?? true) &&
      input.threadId.length > 0 &&
      input.childId.length > 0,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) =>
      getChildWorkTranscript(
        await resolveApiBase(apiBase),
        input.threadId,
        input.childId,
        { offset: pageParam, limit: CHILD_WORK_TRANSCRIPT_PAGE_SIZE },
        {
          signal,
          ...(input.requestScope ? { requestScope: input.requestScope } : {}),
        },
      ),
    getNextPageParam: (page) => page.nextOffset,
    retry: false,
    staleTime: 30_000,
    refetchInterval: input.running ? 2_000 : false,
  });
}

/** A transcript read from a server that names no page ranges. */
function isLegacyTranscript(
  data: { pages: readonly ChildWorkTranscriptPage[] } | undefined,
): boolean {
  const first = data?.pages[0];
  return first !== undefined && first.endOffset === undefined;
}

/** Where a page of a child's transcript is read from. */
type ChildTranscriptPageParam =
  | { kind: 'tail' }
  | { kind: 'before'; end: number }
  | { kind: 'range'; offset: number; end: number };

/**
 * An engine subagent's transcript read the way a chat reads: the latest
 * messages first, older ones on request (`fetchPreviousPage`, shown above),
 * and, while the child runs, only what follows the last message read. A
 * poll reads from that cursor and appends; against a server with ranges it
 * never re-reads loaded pages (an older server, without them, re-reads its
 * loaded pages each poll, as it always did).
 * `refreshLatest` reads past the cursor now (for a reported change, or the
 * settle that carries the last messages); `reload` starts again from the
 * latest messages.
 */
export function useChildWorkTranscriptTailQuery(
  input: {
    threadId: string;
    childId: string;
    enabled?: boolean;
    /** Poll past the cursor every two seconds while the child runs. */
    running?: boolean;
    requestScope?: ApiRequestScope;
  },
  apiBase?: string,
) {
  const client = useQueryClient();
  const enabled =
    (input.enabled ?? true) &&
    input.threadId.length > 0 &&
    input.childId.length > 0;
  const authorityKey = input.requestScope?.authorityKey ?? null;
  const key = useMemo(
    () => [
      'orchestration-child-work-transcript-tail',
      apiBase ?? 'default',
      input.threadId,
      input.childId,
      authorityKey,
    ],
    [apiBase, input.threadId, input.childId, authorityKey],
  );
  const read = async (
    page: { offset?: number; limit: number; tail?: boolean },
    signal: AbortSignal,
  ) =>
    getChildWorkTranscript(
      await resolveApiBase(apiBase),
      input.threadId,
      input.childId,
      page,
      {
        signal,
        ...(input.requestScope ? { requestScope: input.requestScope } : {}),
      },
    );
  const history = useInfiniteQuery<
    ChildWorkTranscriptPage,
    Error,
    InfiniteData<ChildWorkTranscriptPage, ChildTranscriptPageParam>,
    unknown[],
    ChildTranscriptPageParam
  >({
    queryKey: key,
    enabled,
    initialPageParam: { kind: 'tail' },
    queryFn: ({ pageParam, signal }) => {
      if (pageParam.kind === 'tail')
        return read(
          { tail: true, limit: CHILD_WORK_TRANSCRIPT_PAGE_SIZE },
          signal,
        );
      if (pageParam.kind === 'range')
        return read(
          {
            offset: pageParam.offset,
            limit: Math.max(1, pageParam.end - pageParam.offset),
          },
          signal,
        );
      const offset = Math.max(
        0,
        pageParam.end - CHILD_WORK_TRANSCRIPT_PAGE_SIZE,
      );
      return read({ offset, limit: pageParam.end - offset }, signal);
    },
    // Older messages are the previous pages: they render above.
    getPreviousPageParam: (first) =>
      first.offset !== undefined && first.offset > 0
        ? { kind: 'before', end: first.offset }
        : undefined,
    // The page after the last one. A server that names its pages' range is
    // read forward from `endOffset`: the cursor read below appends those
    // pages, and a refetch (an invalidation) rebuilds every loaded page
    // from the first one instead of keeping only that first page. A server
    // from before ranges ignores `tail` and pages forward from the first
    // message by `nextOffset`, as `useChildWorkTranscriptQuery` does.
    getNextPageParam: (last) => {
      // An empty ranged page is the transcript's end: stop there, so a
      // refetch does not walk one empty read per page the cursor appended.
      if (last.endOffset !== undefined && last.endOffset === last.offset)
        return undefined;
      if (last.endOffset !== undefined)
        return {
          kind: 'range',
          offset: last.endOffset,
          end: last.endOffset + CHILD_WORK_TRANSCRIPT_PAGE_MAX,
        };
      return last.nextOffset !== undefined
        ? {
            kind: 'range',
            offset: last.nextOffset,
            end: last.nextOffset + CHILD_WORK_TRANSCRIPT_PAGE_SIZE,
          }
        : undefined;
    },
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // An older server has no cursor to read past: a running child re-reads
    // its loaded pages, as before ranges existed.
    refetchInterval: (query) =>
      input.running && isLegacyTranscript(query.state.data) ? 2_000 : false,
  });
  const pages = history.data?.pages;
  const legacy = isLegacyTranscript(history.data);
  const cursor = legacy ? undefined : pages?.[pages.length - 1]?.endOffset;
  const since = useQuery({
    queryKey: [...key, 'since', cursor ?? null],
    // Also read once per mount and on window focus, so a reopened reader,
    // or one whose `running` is stale, still catches up past its cursor.
    enabled: enabled && cursor !== undefined,
    queryFn: ({ signal }) =>
      read({ offset: cursor!, limit: CHILD_WORK_TRANSCRIPT_PAGE_MAX }, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: input.running ? 2_000 : false,
  });
  const latest = since.data;
  // The first page was read as "the latest messages". Once it names its
  // range, record that range as its param, so a refetch (any invalidation)
  // re-reads the same messages instead of a newer tail that would drop the
  // pages between them.
  const first = pages?.[0];
  const firstParam = history.data?.pageParams[0];
  useEffect(() => {
    // A server reads from past the end as from the end. A first page that
    // starts before the offset its param asked for, or comes back empty from
    // a nonzero one (rewritten to exactly that length), means the transcript
    // was rewritten shorter while it sat loaded: start again from its latest
    // messages rather than show the empty range past the new end. A first
    // page asked from a nonzero offset was only ever recorded non-empty.
    const asked =
      firstParam?.kind === 'range'
        ? firstParam.offset
        : firstParam?.kind === 'before'
          ? Math.max(0, firstParam.end - CHILD_WORK_TRANSCRIPT_PAGE_SIZE)
          : undefined;
    if (
      asked !== undefined &&
      first?.offset !== undefined &&
      (first.offset < asked || (asked > 0 && first.endOffset === first.offset))
    ) {
      void client.resetQueries({ queryKey: key, exact: true });
      return;
    }
    if (
      firstParam?.kind !== 'tail' ||
      first?.offset === undefined ||
      first.endOffset === undefined
    )
      return;
    const { offset, endOffset } = first;
    client.setQueryData<
      InfiniteData<ChildWorkTranscriptPage, ChildTranscriptPageParam>
    >(key, (data) =>
      data && data.pageParams[0]?.kind === 'tail' && data.pages[0] === first
        ? {
            pages: data.pages,
            pageParams: [
              { kind: 'range', offset, end: Math.max(endOffset, offset + 1) },
              ...data.pageParams.slice(1),
            ],
          }
        : data,
    );
  }, [first, firstParam, client, key]);
  useEffect(() => {
    // A read from past the end names the transcript's end. Behind the
    // cursor means the transcript was rewritten shorter: start again from
    // its latest messages rather than wait at a cursor nothing will reach.
    if (
      latest?.offset !== undefined &&
      cursor !== undefined &&
      latest.offset < cursor
    ) {
      void client.resetQueries({ queryKey: key, exact: true });
      return;
    }
    if (
      !latest ||
      latest.offset === undefined ||
      latest.endOffset === undefined ||
      latest.endOffset <= latest.offset
    )
      return;
    const { offset, endOffset } = latest;
    client.setQueryData<
      InfiniteData<ChildWorkTranscriptPage, ChildTranscriptPageParam>
    >(key, (data) =>
      data && data.pages[data.pages.length - 1]?.endOffset === offset
        ? {
            pages: [...data.pages, latest],
            pageParams: [
              ...data.pageParams,
              {
                kind: 'range',
                offset,
                end: endOffset,
              },
            ],
          }
        : data,
    );
  }, [latest, client, key, cursor]);
  const { refetch: refetchSince } = since;
  const { refetch: refetchHistory } = history;
  const refreshLatest = useCallback(() => {
    if (cursor !== undefined) void refetchSince();
    else if (legacy) void refetchHistory();
  }, [cursor, legacy, refetchSince, refetchHistory]);
  const reload = useCallback(
    () => void client.resetQueries({ queryKey: key, exact: true }),
    [client, key],
  );
  return {
    ...history,
    /**
     * With ranges, later messages arrive past the cursor on their own; there
     * is no later page to fetch, whatever the query's own param says.
     */
    hasNextPage: legacy && history.hasNextPage,
    /**
     * Later pages wait to be read: only from a server that pages forward
     * from the first message (no ranges), where they are not read on their
     * own. With ranges, later messages arrive past the cursor.
     */
    hasLaterPage: legacy && history.hasNextPage,
    /** The cursor read failed; loaded messages stay. */
    latestError: since.error,
    refreshLatest,
    reload,
  };
}

export function useChildWorkInstructionsQuery(
  input: {
    threadId: string;
    childId: string;
    enabled?: boolean;
    requestScope?: ApiRequestScope;
    running?: boolean;
  },
  apiBase?: string,
) {
  return useInfiniteQuery({
    queryKey: [
      'orchestration-child-work-instructions',
      apiBase ?? 'default',
      input.threadId,
      input.childId,
      input.requestScope?.authorityKey ?? null,
    ],
    enabled: (input.enabled ?? true) && !!input.threadId && !!input.childId,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) =>
      getChildWorkInstructions(
        await resolveApiBase(apiBase),
        input.threadId,
        input.childId,
        { offset: pageParam, limit: 10 },
        {
          signal,
          ...(input.requestScope ? { requestScope: input.requestScope } : {}),
        },
      ),
    getNextPageParam: (page) => page.nextOffset,
    retry: false,
    refetchInterval: input.running ? 5_000 : false,
  });
}

export function useSteerChildWorkMutation(
  apiBase?: string,
  requestScope?: ApiRequestScope,
) {
  return useMutation({
    mutationFn: async (input: SteerChildWorkInput) =>
      steerChildWork(
        await resolveApiBase(apiBase),
        input,
        requestScope ? { requestScope } : undefined,
      ),
    retry: false,
  });
}

export function useInterruptDelegatedTaskMutation(apiBase?: string) {
  return useMutation({
    mutationFn: (input: InterruptOrchestrationDelegatedTaskInput) =>
      interruptOrchestrationDelegatedTask({ ...input, apiBase }),
  });
}

export async function fetchDelegationOptions(
  input: DelegationOptionsInput & { apiBase?: string },
  requestScope?: ApiRequestScope,
): Promise<DelegationOptions> {
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  const { apiBase: _apiBase, ...body } = input;
  return discoverDelegationOptionsClient(
    resolvedApiBase,
    body,
    requestScope ? { requestScope } : undefined,
  );
}

export function useDelegationOptionsQuery(
  input: DelegationOptionsInput,
  apiBase?: string,
  config?: QueryConfig<DelegationOptions> & { requestScope?: ApiRequestScope },
) {
  return useApiQuery(
    [
      'orchestration-delegation-options',
      apiBase ?? 'default',
      input.environmentId ?? 'current',
      input.projectSlug ?? '',
      input.projectPath ?? '',
      ...(config?.requestScope ? [config.requestScope.authorityKey] : []),
    ],
    () => fetchDelegationOptions({ ...input, apiBase }, config?.requestScope),
    {
      staleTime: config?.staleTime ?? 10_000,
      gcTime: config?.gcTime,
      enabled: config?.enabled,
    },
  );
}

export async function fetchOrchestrationProviders(
  apiBase?: string,
): Promise<OrchestrationProviderSummary[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/providers`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationProviderSummary[];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  return result.data ?? [];
}

export async function dispatchOrchestrationCommand<T = unknown>(
  command: OrchestrationCommandInput,
  apiBase?: string,
  /**
   * Per-call request deadline. Only supplied by callers that must not hang
   * forever on a transport that never answers — see
   * {@link interruptOrchestrationTurn}, which is dispatched from a UI control
   * that has to leave its pending state either way.
   */
  timeoutMs?: number,
  opts?: Pick<ClientRequestOptions, 'requestScope'>,
): Promise<T> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const url = `${resolvedApiBase}/api/orchestration/commands`;
  const deadline = timeoutMs !== undefined ? { timeoutMs } : {};
  const response = opts?.requestScope
    ? await mutateJson(url, 'POST', { ...opts, ...deadline }, command)
    : await authenticatedFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        ...deadline,
      });
  const result = (await response.json()) as {
    success: boolean;
    data?: T;
    error?: string;
    code?: string;
    details?: unknown;
  };
  if (!response.ok || !result.success) {
    const message = apiErrorMessage(result, `HTTP ${response.status}`);
    // A stable refusal code (e.g. #2436's `approval-full-access-not-granted`)
    // is kept, so a caller can tell a refusal from a transport failure.
    // Its `details` too (#1796's full-access refusal is rendered from them),
    // on the field `StationHttpError` carries them in.
    throw new ChatHttpError(
      new StationHttpError(response.status, message, {
        code: typeof result.code === 'string' ? result.code : undefined,
        details: result.details ?? undefined,
      }),
      isStationAnswer(response, result),
    );
  }
  return result.data as T;
}

/** Create a Station-owned continuation from a read-only attached session. */
/**
 * Errors recorded by keyed sends stay uncertain, even if reused for
 * another call. Outside that set, only the explicit read-only refusal and
 * named connection refusals prove no send. SyntaxError can come from parsing
 * a response, and browsers use TypeError for post-send failures too.
 */
export function isProvablyNotSent(error: unknown): boolean {
  if (!(error instanceof Error) || hasRecordedTurnFailure(error)) return false;
  const name = error.name;
  if (name === 'SyntaxError') return false;
  if (name === 'StationReadOnlyError') return true;
  const message = error.message;
  return (
    /ECONNREFUSED|ENOTFOUND|ERR_NAME_NOT_RESOLVED|refused the connection/i.test(
      message,
    ) && !/timed out|timeout|reset/i.test(message)
  );
}

export interface AdoptOrchestrationSessionIntent {
  readonly idempotencyKey: string;
}

/** One user Continue intent; reuse this object for every retry of that intent. */
export function createAdoptOrchestrationSessionIntent(): AdoptOrchestrationSessionIntent {
  return Object.freeze({ idempotencyKey: randomCorrelationId() });
}

/** Station answered and refused the continuation: certain, with its status. */
function rejectedContinuation(
  status: number,
  detail?: string,
  retryable?: unknown,
  code?: unknown,
): AdoptSessionError {
  const statusMessage =
    status === 401 || status === 403
      ? `Permission denied by Station (HTTP ${status}).`
      : `Station rejected the continuation request (HTTP ${status}).`;
  // #3386: a refusal Station itself marks `retryable: false` (a coded,
  // permanent refusal, such as a folder it will not continue in) is final:
  // the same request is refused again, so no retry is offered. Any other
  // refusal keeps the retryable default.
  const permanent =
    status >= 400 && status < 500 && retryable === false && Boolean(detail);
  return new AdoptSessionError({
    failureClass: 'certain-response',
    message: detail ? `${statusMessage} ${detail}` : statusMessage,
    retryable: !permanent,
    status,
    ...(permanent && detail ? { refusal: detail } : {}),
    ...(typeof code === 'string' && code ? { code } : {}),
  });
}

export async function adoptOrchestrationSession(input: {
  sourceThreadId: string;
  apiBase?: string;
  intent?: AdoptOrchestrationSessionIntent;
  /** #3386: where a conversation no project claims continues. */
  target?: AdoptSessionTarget;
  /** Continue although Station reads the source as still running. */
  continueWhileSourceActive?: true;
}): Promise<AdoptedSessionResult> {
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  const intent = input.intent ?? createAdoptOrchestrationSessionIntent();
  let response: Response;
  try {
    response = await authenticatedFetch(
      `${resolvedApiBase}/api/orchestration/commands`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'adoptSession',
          sourceThreadId: input.sourceThreadId,
          idempotencyKey: intent.idempotencyKey,
          ...(input.target ? { target: input.target } : {}),
          ...(input.continueWhileSourceActive
            ? { continueWhileSourceActive: true }
            : {}),
        }),
      },
    );
  } catch (error) {
    // Fail closed toward UNCERTAIN: the browser rejects many failure modes
    // as bare TypeError, and the native relay surfaces its own
    // timeout/reset outcomes as generic coded Errors. The intent key is held
    // across retries, so ambiguity remains classified honestly but is safe to
    // retry without creating a second continuation.
    if (isProvablyNotSent(error)) {
      throw new AdoptSessionError({
        failureClass: 'certain-not-sent',
        message: 'The continuation request could not reach Station.',
        retryable: true,
        cause: error,
      });
    }
    throw new AdoptSessionError({
      failureClass: 'uncertain-no-response',
      message: 'Station did not answer before the request ended.',
      retryable: true,
      cause: error,
    });
  }

  let result: {
    success?: boolean;
    data?: AdoptedSessionResult;
    error?: string;
    retryable?: unknown;
    code?: unknown;
  };
  try {
    result = (await response.json()) as typeof result;
  } catch (error) {
    // A request deadline that fired while the body was read. After 2xx
    // headers Station may have created the continuation (uncertain, as when
    // it fires before the headers); after a refusal Station did answer, so
    // the refusal is certain and carries its status.
    if (error instanceof StationRequestTimeoutError)
      throw response.ok
        ? new AdoptSessionError({
            failureClass: 'uncertain-no-response',
            message: 'Station did not answer before the request ended.',
            retryable: true,
            cause: error,
          })
        : rejectedContinuation(response.status);
    if (response.ok) {
      // A 2xx whose body cannot be read may have CREATED the continuation
      // (the native relay resolves on headers; the stream can reset while
      // the JSON is still arriving). Retrying could duplicate — uncertain.
      throw new AdoptSessionError({
        failureClass: 'uncertain-no-response',
        message:
          'Station accepted the request but the confirmation could not be read.',
        retryable: true,
        cause: error,
      });
    }
    result = {};
  }
  if (!response.ok || !result.success)
    throw rejectedContinuation(
      response.status,
      result.error?.trim(),
      result.retryable,
      result.code,
    );
  return result.data as AdoptedSessionResult;
}

export async function dispatchOrchestrationCommandWithReceipt<T = unknown>(
  command: OrchestrationCommandInput,
  apiBase?: string,
  timeoutMs?: number,
  opts?: Pick<ClientRequestOptions, 'requestScope'>,
): Promise<OrchestrationCommandDispatchResult<T>> {
  const scope = snapshotInvocationScope(opts?.requestScope);
  const resolvedApiBase = await resolveApiBase(apiBase);
  const url = `${resolvedApiBase}/api/orchestration/commands`;
  const deadline = timeoutMs !== undefined ? { timeoutMs } : {};
  const response = scope
    ? await mutateJson(
        url,
        'POST',
        { requestScope: scope, ...deadline },
        command,
      )
    : await authenticatedFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        ...deadline,
      });
  const result = (await response.json()) as {
    success: boolean;
    data?: T;
    receipt?: OrchestrationCommandReceipt;
    receiptStatus?: unknown;
    error?: string;
    code?: unknown;
  };
  if (!response.ok || !result.success) {
    // The server's typed refusal code (e.g. #2312's `draft_busy`) rides on
    // the error, so a caller can tell a retryable refusal from a failure.
    throw Object.assign(
      new Error(apiErrorMessage(result, `HTTP ${response.status}`)),
      typeof result.code === 'string' ? { code: result.code } : {},
    );
  }
  if (!result.receipt) {
    throw new Error('Orchestration command response missing receipt');
  }
  return {
    receipt: result.receipt,
    result: result.data as T,
    ...(result.receiptStatus === 'unavailable'
      ? { receiptStatus: 'unavailable' as const }
      : {}),
  };
}

export async function fetchOrchestrationCommandReceipts(input?: {
  threadId?: string;
  apiBase?: string;
}): Promise<OrchestrationCommandReceipt[]> {
  const resolvedApiBase = await resolveApiBase(input?.apiBase);
  const params = new URLSearchParams();
  if (input?.threadId) params.set('threadId', input.threadId);
  const query = params.toString();
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/commands/receipts${query ? `?${query}` : ''}`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationCommandReceipt[];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  return result.data ?? [];
}

export async function fetchOrchestrationCommandReceipt(
  commandId: string,
  apiBase?: string,
): Promise<OrchestrationCommandReceipt> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/commands/receipts/${encodeURIComponent(commandId)}`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationCommandReceipt;
    error?: string;
  };
  if (!response.ok || !result.success || !result.data) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  return result.data;
}

export async function fetchOrchestrationSessions(
  apiBase?: string,
  options?: ClientRequestOptions,
): Promise<OrchestrationSessionSummary[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await getJson(
    `${resolvedApiBase}/api/orchestration/sessions/read-model`,
    { ...options, progressTimeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationSessionSummary[];
    error?: string;
    code?: string;
    details?: unknown;
  };
  if (!response.ok || !result.success) {
    // A typed failure keeps the HTTP status and whether Station itself said it,
    // so the shell can tell a refusal that asking again cannot change from a
    // transport failure (one shared decision: `readFailureRetryable`).
    throw new ChatHttpError(
      new StationHttpError(
        response.status,
        apiErrorMessage(result, `HTTP ${response.status}`),
        {
          code: typeof result.code === 'string' ? result.code : undefined,
          details: result.details ?? undefined,
        },
      ),
      isStationAnswer(response, result),
    );
  }
  // station#1778: the cast above is an ASSERTION over HTTP, not a
  // validation. A Station older than ADR 0012 sends no `answerability`,
  // and this is the PUBLISHED package — the real version-skew surface.
  return (result.data ?? []).map(withNormalizedAnswerability);
}

export async function fetchLoadedOrchestrationSessions(
  apiBase?: string,
): Promise<OrchestrationSessionSummary[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/sessions/loaded`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationSessionSummary[];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  // station#1778: the cast above is an ASSERTION over HTTP, not a
  // validation. A Station older than ADR 0012 sends no `answerability`,
  // and this is the PUBLISHED package — the real version-skew surface.
  return (result.data ?? []).map(withNormalizedAnswerability);
}

export async function fetchProjectSessionBoard(
  projectSlug: string,
  apiBase?: string,
): Promise<SessionBoardItem[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/session-board/projects/${encodeURIComponent(projectSlug)}`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: SessionBoardItem[];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  // station#1778: the cast above is an ASSERTION over HTTP, not a
  // validation. A Station older than ADR 0012 sends no `answerability`,
  // and this is the PUBLISHED package — the real version-skew surface.
  return (result.data ?? []).map(withNormalizedAnswerability);
}

export async function fetchOrchestrationSession(
  threadId: string,
  apiBase?: string,
): Promise<OrchestrationSessionDetail> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationSessionDetail;
    error?: string;
  };
  if (!response.ok || !result.success || !result.data) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  // station#1778: the cast above is an ASSERTION over HTTP, not a
  // validation. A Station older than ADR 0012 sends no `answerability`,
  // and this is the PUBLISHED package — the real version-skew surface.
  return {
    ...result.data,
    session: withNormalizedAnswerability(result.data.session),
  };
}

export interface ProviderCommandDescriptor {
  name: string;
  description: string;
  argumentHint?: string;
  passthrough: boolean;
  /** The engine connections that list it; absent: every one of the provider. */
  connectionIds?: string[];
}

export async function fetchProviderCommands(
  provider: OrchestrationEngineId,
  apiBase?: string,
): Promise<ProviderCommandDescriptor[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/providers/${encodeURIComponent(provider)}/commands`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: ProviderCommandDescriptor[];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  return result.data ?? [];
}

export async function fetchTerminalProcesses(
  apiBase?: string,
): Promise<TerminalProcessSummary[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/processes/terminals`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: TerminalProcessSummary[];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  return result.data ?? [];
}

export async function fetchTerminalProcess(
  sessionId: string,
  apiBase?: string,
): Promise<TerminalProcessDetail> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/processes/terminals/${encodeURIComponent(sessionId)}`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: TerminalProcessDetail;
    error?: string;
  };
  if (!response.ok || !result.success || !result.data) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  return result.data;
}

export async function cleanupTerminalProcess(input: {
  sessionId: string;
  apiBase?: string;
}): Promise<void> {
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/processes/terminals/${encodeURIComponent(input.sessionId)}`,
    {
      method: 'DELETE',
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
}

export async function transitionOrchestrationSessionState(input: {
  threadId: string;
  state: SessionBoardItem['lifecycleState'];
  reason?:
    | 'blocked_by_user'
    | 'retry_requested'
    | 'request_resolved'
    | 'manual_update'
    | 'system_recovered';
  message?: string;
  apiBase?: string;
}): Promise<OrchestrationSessionSummary> {
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/orchestration/sessions/${encodeURIComponent(input.threadId)}/lifecycle`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: input.state,
        reason: input.reason,
        message: input.message,
      }),
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationSessionSummary;
    error?: string;
  };
  if (!response.ok || !result.success || !result.data) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  // station#1778: the cast above is an ASSERTION over HTTP, not a
  // validation. A Station older than ADR 0012 sends no `answerability`,
  // and this is the PUBLISHED package — the real version-skew surface.
  return withNormalizedAnswerability(result.data);
}

export async function resolveOrchestrationRequest(input: {
  threadId: string;
  requestId: string;
  expectedRequestEventId?: string;
  decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel';
  /**
   * With `acceptForSession`: `server` grants the whole Station browser
   * server; `rule` only the Bash command prefixes the engine suggested;
   * `all` every later request in the session a grant may answer.
   * Honoured only where the request offered that scope (an engine without
   * the session-wide grant takes the per-tool grant for `all`).
   */
  sessionGrantScope?: 'server' | 'rule' | 'all';
  /** @deprecated since 0.9.0; retained for compatibility. Use `content`. */
  answers?: HarnessQuestionAnswers;
  /** #3390: accepted content for a form input request. */
  content?: InputRequestContent;
  /** docs/design/event-content-spill.md: proof the full request was loaded. */
  viewedContentDigest?: string;
  apiBase?: string;
  /** Deadline for decision admission; a timeout does not cancel the server-side decision. */
  timeoutMs?: number;
  requestScope?: ApiRequestScope;
}): Promise<void> {
  await dispatchOrchestrationCommand(
    {
      type: 'respondToRequest',
      threadId: input.threadId,
      requestId: input.requestId,
      ...(input.expectedRequestEventId
        ? { expectedRequestEventId: input.expectedRequestEventId }
        : {}),
      decision: input.decision,
      ...(input.sessionGrantScope
        ? { sessionGrantScope: input.sessionGrantScope }
        : {}),
      ...(input.answers ? { answers: input.answers } : {}),
      ...(input.content ? { content: input.content } : {}),
      ...(input.viewedContentDigest
        ? { viewedContentDigest: input.viewedContentDigest }
        : {}),
    },
    input.apiBase,
    input.timeoutMs,
    input.requestScope ? { requestScope: input.requestScope } : undefined,
  );
}

export async function sendOrchestrationTurn(input: {
  threadId: string;
  text: string;
  attachments?: ChatAttachmentInput[];
  modelId?: string;
  modelOptions?: Record<string, unknown>;
  /**
   * Ambient, model-facing context (timezone, attached files, …) delivered
   * out-of-band (#685). The server composes it into the model input only;
   * the persisted user turn stays `text`.
   */
  ambientContext?: string;
  /**
   * station#1224 (offline slice 2): the per-turn idempotency key minted by
   * station#1207 (`useActiveChatSessionMessaging.ts`'s `resolvedTurnId`).
   * Reused verbatim on retry/replay so the dispatch-layer dedup
   * (`OrchestrationService`'s `sendTurn` case) recognizes a turn that
   * already landed instead of re-executing it. Never put on
   * `modelOptions` — that bag is forwarded verbatim into external-engine
   * invocations.
   */
  clientTurnId?: string;
  apiBase?: string;
}) {
  const clientTurnId = chooseSentTurnKey(input.clientTurnId);
  try {
    const apiBase = await resolveApiBase(input.apiBase);
    return await continueExecutionMessage(apiBase, input.threadId, {
      message: input.text,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.ambientContext ? { ambientContext: input.ambientContext } : {}),
      clientTurnId,
      ...(input.modelId || Object.keys(input.modelOptions ?? {}).length > 0
        ? {
            model: {
              ...(input.modelId ? { override: input.modelId } : {}),
              ...(Object.keys(input.modelOptions ?? {}).length > 0
                ? { options: input.modelOptions }
                : {}),
            },
          }
        : {}),
    });
  } catch (error) {
    rememberSentTurnKey(error, clientTurnId);
    throw error;
  }
}

/**
 * The browser's budget for a Stop round-trip. It must OUTWAIT the server's own
 * cancel-acknowledgement budget, because the forced path only begins after
 * that budget expires and then still has to tear the engine process down — a
 * shorter client deadline would abort a stop that is working and let the UI
 * report a failure that did not happen (UX audit T1). Derived from the shared
 * contract constant rather than re-typed here, so the two cannot drift.
 */
export const STOP_REQUEST_BUDGET_MS = COOPERATIVE_STOP_BUDGET_MS * 2;

/**
 * Interrupt the active turn without closing its resumable task session.
 *
 * Resolves with the outcome the SERVER derived (see {@link InterruptTurnResult});
 * rejects when the request failed or outlived {@link STOP_REQUEST_BUDGET_MS}.
 * A rejection is never proof the turn kept running — the request may have
 * landed — so callers must report an indeterminate stop, not a failed one.
 */
export async function interruptOrchestrationTurn(input: {
  threadId: string;
  turnId?: string;
  /** See the command contract: binds a pre-start cancel to one dispatch. */
  clientTurnId?: string;
  apiBase?: string;
  timeoutMs?: number;
  requestScope?: ApiRequestScope;
}): Promise<InterruptTurnResult> {
  return dispatchOrchestrationCommand<InterruptTurnResult>(
    {
      type: 'interruptTurn',
      threadId: input.threadId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      ...(input.clientTurnId ? { clientTurnId: input.clientTurnId } : {}),
    },
    input.apiBase,
    input.timeoutMs ?? STOP_REQUEST_BUDGET_MS,
    input.requestScope ? { requestScope: input.requestScope } : undefined,
  );
}

/**
 * #2436: record the conversation's approval posture. The server orders it by
 * receipt and applies it at the next session start or turn start, whatever
 * path sends that turn; every client folds it from the event stream. The
 * result's `sequence` is the recorded event's server global sequence.
 */
export async function setOrchestrationApprovalMode(input: {
  threadId: string;
  approvalMode: import('@kontourai/station-contracts/provider').ApprovalMode;
  /**
   * The sequence of the latest decision this client had folded when the
   * user picked (`null`: none). The server records the pick only if no newer
   * decision exists; otherwise the result has `recorded: false` and names
   * the decision that stands.
   */
  basedOnSequence: number | null;
  apiBase?: string;
  requestScope?: import('../client/http').ApiRequestScope;
}): Promise<
  import('@kontourai/station-contracts/orchestration').SetApprovalModeResult
> {
  return dispatchOrchestrationCommand(
    {
      type: 'setApprovalMode',
      threadId: input.threadId,
      approvalMode: input.approvalMode,
      basedOnSequence: input.basedOnSequence,
    },
    input.apiBase,
    undefined,
    { requestScope: input.requestScope },
  );
}

/** Receipt inspection is safe against older servers: an unknown command never steers. */
export async function inspectOrchestrationSteerInput(input: {
  threadId: string;
  text: string;
  turnId?: string;
  clientInputId: string;
  apiBase?: string;
  requestScope?: import('../client/http').ApiRequestScope;
}) {
  return inspectSteerInputClient(await resolveApiBase(input.apiBase), input, {
    requestScope: input.requestScope,
  });
}

/** Add user input to the currently open turn; this never queues a future turn. */
export async function steerOrchestrationTurn(input: {
  threadId: string;
  text: string;
  turnId?: string;
  clientInputId?: string;
  apiBase?: string;
  requestScope?: import('../client/http').ApiRequestScope;
}) {
  return steerTurnClient(await resolveApiBase(input.apiBase), input, {
    requestScope: input.requestScope,
  });
}

export function useOrchestrationProvidersQuery(
  config?: QueryConfig<OrchestrationProviderSummary[]>,
) {
  const readTarget = captureConnectionReadTarget(config?.readTarget);
  const query = orchestrationQueries.providers(readTarget);
  return useApiQuery(
    query.queryKey,
    () => (readTarget ? query.queryFn() : fetchOrchestrationProviders()),
    {
      staleTime:
        config?.staleTime ?? orchestrationQueries.providers().staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled,
    },
  );
}

/**
 * `select` narrows what an observer re-renders for. The session list is read
 * again on every turn-progress tick while any session runs, so a reader that
 * needs a count or a lookup should select it: the selection is deep-shared,
 * and the observer is notified only when it changes. Keep `select` stable
 * (module scope or `useCallback`); a new function runs again on every render.
 */
export function useOrchestrationSessionsQuery<TSelected>(
  config: QueryConfig<OrchestrationSessionSummary[]> & {
    select: (sessions: OrchestrationSessionSummary[]) => TSelected;
  },
  requestScope?: ApiRequestScope | null,
): UseQueryResult<TSelected, Error>;
export function useOrchestrationSessionsQuery(
  config?: QueryConfig<OrchestrationSessionSummary[]>,
  requestScope?: ApiRequestScope | null,
): UseQueryResult<OrchestrationSessionSummary[], Error>;
export function useOrchestrationSessionsQuery(
  config?: QueryConfig<OrchestrationSessionSummary[]> & {
    select?: (sessions: OrchestrationSessionSummary[]) => unknown;
  },
  requestScope?: ApiRequestScope | null,
) {
  const host = useContext(OrchestrationSessionsContext);
  const target = captureConnectionReadTarget(config?.readTarget);
  const scope =
    requestScope === null
      ? undefined
      : (target?.requestScope ?? requestScope ?? host?.scope);
  const streamLive =
    !target &&
    host?.streamLive === true &&
    host.scope?.apiBase === scope?.apiBase &&
    host.scope?.authorityKey === scope?.authorityKey;
  return useApiQueryWithSharing(
    requestScope === null
      ? ['orchestration-sessions-unavailable']
      : orchestrationQueries.sessions(scope, target).queryKey,
    (signal) => {
      if (requestScope === null) throw new StationRequestAuthorityError();
      return fetchOrchestrationSessions(
        target?.targetApiBase ?? scope?.apiBase,
        {
          signal,
          ...(scope ? { requestScope: scope } : {}),
        },
      );
    },
    shareSessionReadModel,
    {
      staleTime: streamLive ? Infinity : (config?.staleTime ?? 60_000),
      gcTime: config?.gcTime,
      refetchIntervalForError: (error) => (error ? 60_000 : undefined),
      retry: config?.retry,
      refetchOnWindowFocus: config?.refetchOnWindowFocus,
      enabled: config?.enabled,
      refetchOnMount: config?.refetchOnMount ?? true,
      // Peer reconciliation is still read-driven; SSE cannot replace this safety poll.
      refetchInterval: config?.refetchInterval ?? 60_000,
      select: config?.select,
    },
  );
}

export function useLoadedOrchestrationSessionsQuery(
  config?: QueryConfig<OrchestrationSessionSummary[]>,
) {
  return useApiQuery(
    orchestrationQueries.loadedSessions().queryKey,
    () => fetchLoadedOrchestrationSessions(),
    {
      staleTime:
        config?.staleTime ?? orchestrationQueries.loadedSessions().staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled,
    },
  );
}

export function useProjectSessionBoardQuery(
  projectSlug: string,
  config?: QueryConfig<SessionBoardItem[]>,
) {
  return useApiQuery(
    orchestrationQueries.sessionBoard(projectSlug).queryKey,
    () => fetchProjectSessionBoard(projectSlug),
    {
      staleTime:
        config?.staleTime ??
        orchestrationQueries.sessionBoard(projectSlug).staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? projectSlug.length > 0,
    },
  );
}

export function useOrchestrationSessionQuery(
  threadId: string,
  config?: QueryConfig<OrchestrationSessionDetail>,
) {
  return useApiQuery(
    orchestrationQueries.session(threadId).queryKey,
    () => fetchOrchestrationSession(threadId),
    {
      staleTime:
        config?.staleTime ?? orchestrationQueries.session(threadId).staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? threadId.length > 0,
      refetchInterval: config?.refetchInterval,
      retry: config?.retry,
      retryDelay: config?.retryDelay,
      cancelWhenInactive: config?.cancelWhenInactive,
    },
  );
}

export function useOrchestrationCommandReceiptsQuery(
  threadId?: string,
  config?: QueryConfig<OrchestrationCommandReceipt[]>,
) {
  return useApiQuery(
    orchestrationQueries.commandReceipts(threadId).queryKey,
    () => fetchOrchestrationCommandReceipts({ threadId }),
    {
      staleTime:
        config?.staleTime ??
        orchestrationQueries.commandReceipts(threadId).staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled,
    },
  );
}

export function useOrchestrationCommandReceiptQuery(
  commandId: string,
  config?: QueryConfig<OrchestrationCommandReceipt>,
) {
  return useApiQuery(
    orchestrationQueries.commandReceipt(commandId).queryKey,
    () => fetchOrchestrationCommandReceipt(commandId),
    {
      staleTime:
        config?.staleTime ??
        orchestrationQueries.commandReceipt(commandId).staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? commandId.length > 0,
    },
  );
}

export function useProviderCommandsQuery(
  provider: OrchestrationEngineId | null | undefined,
  config?: QueryConfig<ProviderCommandDescriptor[]>,
) {
  return useApiQuery(
    ['orchestration-provider-commands', provider ?? 'unknown'],
    () => fetchProviderCommands(provider!),
    { ...config, enabled: !!provider && (config?.enabled ?? true) },
  );
}

export function useTerminalProcessesQuery(
  config?: QueryConfig<TerminalProcessSummary[]>,
) {
  return useApiQuery(
    orchestrationQueries.terminalProcesses().queryKey,
    () => fetchTerminalProcesses(),
    {
      staleTime:
        config?.staleTime ?? orchestrationQueries.terminalProcesses().staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled,
    },
  );
}

export function useTerminalProcessQuery(
  sessionId: string,
  config?: QueryConfig<TerminalProcessDetail>,
) {
  return useApiQuery(
    orchestrationQueries.terminalProcess(sessionId).queryKey,
    () => fetchTerminalProcess(sessionId),
    {
      staleTime:
        config?.staleTime ??
        orchestrationQueries.terminalProcess(sessionId).staleTime,
      gcTime: config?.gcTime,
      enabled: config?.enabled ?? sessionId.length > 0,
    },
  );
}
