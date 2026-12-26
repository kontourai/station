import type {
  ProjectTaskRoomOutputFeedback,
  TaskRoomAttachment,
} from '@kontourai/station-contracts/project-task-room';
import {
  type ProjectTaskRoomBrowserLiveSnapshot,
  parseProjectTaskRoomBrowserLiveSnapshot,
} from '@kontourai/station-contracts/project-task-room-browser';
import {
  isCancelledError,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { _getApiBase } from '../api';
import type { ApiRequestScope } from '../client/http';
import {
  appendProjectTaskRoomHumanMessage,
  appendProjectTaskRoomOutputFeedback,
  commandProjectTaskRoomLive,
  discoverProjectTaskRoom,
  fetchProjectTaskRoomDocument,
  fetchProjectTaskRoomHistory,
  type ProjectTaskRoomDiscovery,
  type ProjectTaskRoomLiveCommand,
  ProjectTaskRoomProtocolError,
  parseAuthoritativeProjectTaskRoomDocumentEvent,
  parseProjectTaskRoomDocumentResponse,
  planProjectTaskRoomEdit,
  submitProjectTaskRoomBatch,
  subscribeProjectTaskRoomEvents,
} from '../client/project-task-rooms';
import type { TaskRoomWorkRequestScope } from './taskRoomWork';

export { TaskRoomWorkNotSentError } from '../client/task-room-work';
export {
  type TaskRoomWorkRequestScope,
  useSharedTaskRoomCapabilitiesQuery,
  useSubmitSharedTaskRoomAgentRequestMutation,
  useSubmitTaskRoomAgentRequestMutation,
  useTaskRoomAgentOptionsQuery,
  useTaskRoomAgentRequestsQuery,
} from './taskRoomWork';

let taskRoomConnectionSequence = 0;

/**
 * Reads again after an event, one reading at a time. Events during a reading
 * share the next one: Station finishes every reading a page asks for, also
 * those the page gave up, and one that began before an event can miss it.
 */
function oneReadingAtATime(read: () => Promise<unknown>): () => void {
  let reading = false;
  let again = false;
  const refresh = () => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    void read()
      .catch(() => {})
      .finally(() => {
        reading = false;
        if (!again) return;
        again = false;
        refresh();
      });
  };
  return refresh;
}

export type { ProjectTaskRoomBrowserLiveSnapshot } from '@kontourai/station-contracts/project-task-room-browser';
export {
  appendProjectTaskRoomHumanMessage,
  appendProjectTaskRoomOutputFeedback,
  commandProjectTaskRoomLive,
  discoverProjectTaskRoom,
  fetchProjectTaskRoomDocument,
  fetchProjectTaskRoomHistory,
  type ProjectTaskRoomBatchResult,
  type ProjectTaskRoomCapabilities,
  type ProjectTaskRoomDiscovery,
  type ProjectTaskRoomDocument,
  type ProjectTaskRoomEditPlan,
  type ProjectTaskRoomLiveCommand,
  type ProjectTaskRoomLiveResult,
  ProjectTaskRoomProtocolError,
  type ProjectTaskRoomSseEvent,
  planProjectTaskRoomEdit,
  submitProjectTaskRoomBatch,
  subscribeProjectTaskRoomEvents,
} from '../client/project-task-rooms';

// Declared here, not in `queryFactories`: Home loads that module, and only
// Task room surfaces, which load on demand, read these keys.
export const projectTaskRoomQueries = {
  discovery: (taskId: string) => ({
    queryKey: ['project-task-room', taskId, 'discovery'],
    staleTime: 10_000,
  }),
  history: (taskId: string) => ({
    queryKey: ['project-task-room', taskId, 'history'],
    staleTime: 0,
  }),
  document: (taskId: string) => ({
    queryKey: ['project-task-room', taskId, 'document'],
    staleTime: 0,
  }),
};

type ProjectTaskRoomDocumentSnapshot = Extract<
  import('../client/project-task-rooms').ProjectTaskRoomDocument,
  { readonly kind: 'snapshot' | 'delta' }
>;

function notifyProjectTaskRoomCallback(callback: (() => void) | undefined) {
  try {
    callback?.();
  } catch {
    // One host observer cannot turn an authenticated frame into transport loss.
  }
}

function immutableAuthoritativeDocument<T extends object>(document: T): T {
  return Object.freeze({ ...document }) as T;
}

/** The small cache seam the settled-edit authority decision needs. */
export interface ProjectTaskRoomDocumentCache {
  setQueryData(
    queryKey: readonly unknown[],
    updater: (current: unknown) => unknown,
  ): unknown;
}

export type ProjectTaskRoomCommittedSettlement = {
  readonly kind: 'committed';
  readonly revision: string;
  readonly text: string;
};

function isDocumentSnapshot(
  value: unknown,
): value is ProjectTaskRoomDocumentSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const record = value as Record<string, unknown>;
    const { kind, revision, text } = record;
    return !!(
      (kind === 'snapshot' || kind === 'delta') &&
      typeof revision === 'string' &&
      revision.length > 0 &&
      typeof text === 'string'
    );
  } catch {
    return false;
  }
}

/**
 * Resolves a committed edit against the canonical document cache without
 * inventing an order for opaque revisions. The identity captured before the
 * mutation is the sole authority for replacing a still-unchanged cache entry.
 */
export function adoptCommittedProjectTaskRoomDocument(
  cache: ProjectTaskRoomDocumentCache,
  taskId: string,
  observed: object,
  settlement: ProjectTaskRoomCommittedSettlement,
): ProjectTaskRoomDocumentSnapshot | undefined {
  let adoption: ProjectTaskRoomDocumentSnapshot | undefined;
  cache.setQueryData(
    projectTaskRoomQueries.document(taskId).queryKey,
    (current) => {
      if (current === observed) {
        adoption = {
          kind: 'snapshot',
          revision: settlement.revision,
          text: settlement.text,
        };
        return adoption;
      }
      if (isDocumentSnapshot(current)) adoption = current;
      return current;
    },
  );
  return adoption;
}

/**
 * Station answered that it can't read this just now (503), or handed it over as
 * unavailable. Both pass by themselves, so read again until one succeeds. Any
 * other failure, such as lost access, waits for the person.
 */
function rereadWhileUnavailable({
  state: { data, error },
}: {
  state: { data?: { kind: string }; error: unknown };
}): number | false {
  const status = (error as { status?: number } | null)?.status;
  return (error && (status === undefined || status >= 500)) ||
    data?.kind === 'unavailable'
    ? 10_000
    : false;
}

export function useProjectTaskRoomDiscoveryQuery(
  taskId: string,
  config?: {
    requestScope: TaskRoomWorkRequestScope | undefined;
    taskCreatedAt: string;
  },
) {
  return useQuery({
    queryKey: config
      ? [
          ...projectTaskRoomQueries.discovery(taskId).queryKey,
          config.requestScope?.apiBase,
          config.requestScope?.authorityKey,
          config.taskCreatedAt,
        ]
      : projectTaskRoomQueries.discovery(taskId).queryKey,
    enabled:
      taskId.length > 0 && (!config || !!config.requestScope?.isCurrent()),
    queryFn: async ({ client, queryKey }) => {
      if (config && !config.requestScope?.isCurrent())
        throw new ProjectTaskRoomProtocolError('Task room connection changed.');
      const value = await discoverProjectTaskRoom(
        config?.requestScope?.apiBase ?? (await _getApiBase()),
        taskId,
        config?.requestScope
          ? { requestScope: config.requestScope }
          : undefined,
      ).catch((error: unknown) => {
        // A failed refetch keeps the last result. A refusal withdraws its
        // grants, so a later transport failure cannot bring them back.
        if (
          error instanceof ProjectTaskRoomProtocolError &&
          [401, 403, 404].includes(error.status ?? 0)
        )
          client.setQueryData<ProjectTaskRoomDiscovery>(
            queryKey,
            (last) => last && { kind: 'denied' },
          );
        throw error;
      });
      if (config && !config.requestScope?.isCurrent())
        throw new ProjectTaskRoomProtocolError('Task room connection changed.');
      return value;
    },
    staleTime: 10_000,
    refetchInterval: rereadWhileUnavailable,
  });
}
/**
 * Discovery opens a new Task's room, so a history read before it is a 404.
 * Pass `enabled` from discovery's `historyRead` grant. `refetch` and
 * `fetchNextPage` ignore it, as in React Query; hold them to the same grant.
 */
export function useProjectTaskRoomHistoryQuery(
  taskId: string,
  config?: { enabled?: boolean },
) {
  return useInfiniteQuery({
    // Keep an admitted page visible and let the owner retry the failed page.
    retry: false,
    // Without any page there is nothing to keep, and nobody has to ask again.
    refetchInterval: ({
      state: { data, error },
    }: {
      state: {
        data?: {
          pages: Awaited<ReturnType<typeof fetchProjectTaskRoomHistory>>[];
        };
        error: unknown;
      };
    }) => {
      const last = data?.pages[data.pages.length - 1];
      return last && last.kind !== 'unavailable'
        ? false
        : rereadWhileUnavailable({ state: { data: last, error } });
    },
    queryKey: projectTaskRoomQueries.history(taskId).queryKey,
    enabled: taskId.length > 0 && config?.enabled !== false,
    initialPageParam: { cursor: undefined as string | undefined },
    queryFn: async ({ pageParam }) =>
      fetchProjectTaskRoomHistory(await _getApiBase(), taskId, pageParam),
    getNextPageParam: (page) =>
      page.kind === 'available' && page.hasMore
        ? page.nextCursor
          ? { cursor: page.nextCursor }
          : undefined
        : page.kind === 'gap'
          ? { cursor: page.resumeCursor }
          : undefined,
    staleTime: 0,
  });
}
export function useProjectTaskRoomDocumentQuery(taskId: string) {
  return useQuery({
    queryKey: projectTaskRoomQueries.document(taskId).queryKey,
    enabled: taskId.length > 0,
    queryFn: async ({ signal }) =>
      fetchProjectTaskRoomDocument(await _getApiBase(), taskId, undefined, {
        signal,
      }),
    staleTime: 0,
    refetchInterval: rereadWhileUnavailable,
  });
}
export function useAppendProjectTaskRoomHumanMessageMutation(
  taskId: string,
  config?: {
    requestScope: TaskRoomWorkRequestScope | undefined;
    taskCreatedAt: string;
  },
) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (input: {
      proposalId: string;
      text: string;
      attachments?: TaskRoomAttachment[];
      occurredAt?: string;
    }) => {
      const scope = config?.requestScope;
      if (config && (!scope?.isCurrent() || !config.taskCreatedAt))
        throw new ProjectTaskRoomProtocolError(
          'Task message connection or identity is unavailable.',
        );
      const apiBase = scope ? scope.apiBase : await _getApiBase();
      const result = await appendProjectTaskRoomHumanMessage(
        apiBase,
        {
          taskId,
          ...input,
          ...(config ? { expectedTaskCreatedAt: config.taskCreatedAt } : {}),
        },
        scope ? { requestScope: scope } : undefined,
      );
      if (scope && !scope.isCurrent())
        throw new ProjectTaskRoomProtocolError(
          'Task message connection changed after sending. Check history before retrying.',
        );
      return result;
    },
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: projectTaskRoomQueries.history(taskId).queryKey,
      }),
  });
}

export function useAppendProjectTaskRoomOutputFeedbackMutation(
  taskId: string,
  taskCreatedAt: string,
  scope: TaskRoomWorkRequestScope | undefined,
) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (input: {
      proposalId: string;
      occurredAt: string;
      feedback: ProjectTaskRoomOutputFeedback;
    }) => {
      if (
        !scope?.isCurrent() ||
        input.feedback.target.taskCreatedAt !== taskCreatedAt
      )
        throw new ProjectTaskRoomProtocolError(
          'Output feedback connection or Task identity is unavailable.',
        );
      const result = await appendProjectTaskRoomOutputFeedback(
        scope.apiBase,
        { taskId, ...input },
        { requestScope: scope },
      );
      if (!scope.isCurrent())
        throw new ProjectTaskRoomProtocolError(
          'Connection changed after sending. Check room history before retrying.',
        );
      return result;
    },
    onSuccess: () => {
      if (scope?.isCurrent())
        return client.invalidateQueries({
          queryKey: projectTaskRoomQueries.history(taskId).queryKey,
        });
    },
  });
}

export function usePlanProjectTaskRoomEditMutation(taskId: string) {
  return useMutation({
    mutationFn: async ({
      requestScope,
      ...input
    }: {
      intentId: string;
      desiredText: string;
      baseText?: string;
      selection: { anchor: number; focus: number };
      requestScope?: ApiRequestScope;
    }) =>
      planProjectTaskRoomEdit(
        requestScope?.apiBase ?? (await _getApiBase()),
        taskId,
        input,
        { requestScope },
      ),
  });
}
export function useSubmitProjectTaskRoomBatchMutation(taskId: string) {
  return useMutation({
    mutationFn: async ({
      requestScope,
      ...input
    }: {
      intentId: string;
      intentDigest: string;
      requestScope?: ApiRequestScope;
    }) =>
      submitProjectTaskRoomBatch(
        requestScope?.apiBase ?? (await _getApiBase()),
        taskId,
        input,
        { requestScope },
      ),
  });
}
export function useCommandProjectTaskRoomLiveMutation(taskId: string) {
  return useMutation({
    mutationFn: async ({
      requestScope,
      ...command
    }: ProjectTaskRoomLiveCommand & {
      requestScope?: TaskRoomWorkRequestScope;
    }) => {
      if (requestScope && !requestScope.isCurrent())
        throw new ProjectTaskRoomProtocolError('Task room connection changed.');
      return commandProjectTaskRoomLive(
        requestScope?.apiBase ?? (await _getApiBase()),
        taskId,
        command,
        { requestScope },
      );
    },
  });
}

function cancelProjectTaskRoomDocumentQuery(
  client: ReturnType<typeof useQueryClient>,
  taskId: string,
) {
  return client.cancelQueries(
    { queryKey: projectTaskRoomQueries.document(taskId).queryKey, exact: true },
    { revert: false, silent: true },
  );
}

export async function refetchAuthoritativeProjectTaskRoomDocument(
  client: ReturnType<typeof useQueryClient>,
  taskId: string,
  requestScope?: ApiRequestScope,
) {
  const queryKey = projectTaskRoomQueries.document(taskId).queryKey;
  const observed = client.getQueryData(queryKey);
  await cancelProjectTaskRoomDocumentQuery(client, taskId);
  const current = client.getQueryData(queryKey);
  // A newer accepted stream document can arrive during cancellation. It is
  // already authoritative; do not start an older recovery after its fence.
  if (current !== observed && isDocumentSnapshot(current)) return current;
  try {
    return await client.fetchQuery({
      queryKey,
      staleTime: 0,
      queryFn: async ({ signal }) =>
        fetchProjectTaskRoomDocument(
          requestScope?.apiBase ?? (await _getApiBase()),
          taskId,
          undefined,
          { headers: { 'Cache-Control': 'no-cache' }, signal, requestScope },
        ),
    });
  } catch (error) {
    // An accepted stream document cancels the older GET. Its replacement also
    // settles callers waiting to reconcile a receipt with current truth.
    const replacement = client.getQueryData(queryKey);
    if (
      isCancelledError(error) &&
      replacement !== current &&
      isDocumentSnapshot(replacement)
    )
      return replacement;
    throw error;
  }
}
/** Ephemeral live state is delivered to the caller; durable queries are only invalidated. */
export function useProjectTaskRoomStream(
  taskId: string,
  callbacks?: {
    onRoom?(value: ProjectTaskRoomBrowserLiveSnapshot): void;
    onDocument?(value: unknown): void;
    /** Parsed ordered document suitable for immediate host-owned application. */
    onAuthoritativeDocument?(value: ProjectTaskRoomDocumentSnapshot): void;
    onTerminal?(): void;
    onCheckpoint?(id: string): void;
    onConnectionCreated?(id: string): void;
    onConnectionClosed?(id: string): void;
  },
  connectionGeneration = 0,
) {
  const client = useQueryClient();
  const streamKey = `${taskId}\u0000${connectionGeneration}`;
  const callbackRef = useRef(callbacks);
  const streamIdentityRef = useRef({
    key: streamKey,
    generation: 1,
  });
  const connectionRef = useRef<
    ReturnType<typeof subscribeProjectTaskRoomEvents> | undefined
  >(undefined);
  useLayoutEffect(() => {
    if (streamIdentityRef.current.key !== streamKey) {
      streamIdentityRef.current = {
        key: streamKey,
        generation: streamIdentityRef.current.generation + 1,
      };
      // A restart request after this Task commits but before passive cleanup
      // must not target the previous Task/generation's connection.
      connectionRef.current = undefined;
    }
    callbackRef.current = callbacks;
  }, [callbacks, streamKey]);
  useEffect(() => {
    // Hosts may rotate the one stream instance without changing Task identity.
    void connectionGeneration;
    if (!taskId) return;
    let closed = false;
    let connection:
      | ReturnType<typeof subscribeProjectTaskRoomEvents>
      | undefined;
    const streamGeneration = streamIdentityRef.current.generation;
    const isCurrentStream = () =>
      !closed &&
      streamIdentityRef.current.key === streamKey &&
      streamIdentityRef.current.generation === streamGeneration;
    const notifyCurrent = (callback: (() => void) | undefined) => {
      if (!isCurrentStream()) return;
      notifyProjectTaskRoomCallback(callback);
    };
    const invalidateHistory = oneReadingAtATime(async () => {
      if (!isCurrentStream()) return;
      const queryKey = projectTaskRoomQueries.history(taskId).queryKey;
      await client.invalidateQueries(
        {
          queryKey,
          // Presence snapshots must not silently retry a failed admitted page.
          refetchType:
            client.getQueryState(queryKey)?.status === 'error'
              ? 'none'
              : 'active',
        },
        { cancelRefetch: false },
      );
    });
    const invalidateGraph = oneReadingAtATime(async () => {
      if (!isCurrentStream()) return;
      await client.invalidateQueries({ queryKey: ['task-graph', taskId] });
    });
    const recoverDocument = (
      gap: { kind: 'gap'; floor: string } | { kind: 'unavailable' } = {
        kind: 'unavailable',
      },
    ) => {
      if (!isCurrentStream()) return;
      // Fetching retains the last successful React Query data. Publish lost
      // authority before starting recovery so displayed text cannot still
      // authorize ordinary editing while the no-cache request is pending.
      client.setQueryData(
        projectTaskRoomQueries.document(taskId).queryKey,
        gap,
      );
      void refetchAuthoritativeProjectTaskRoomDocument(client, taskId).catch(
        () => {},
      );
    };
    void _getApiBase().then((base) => {
      if (!isCurrentStream()) return;
      connection = subscribeProjectTaskRoomEvents(base, taskId, {
        onError: (error) => {
          if (
            !isCurrentStream() ||
            !(error instanceof ProjectTaskRoomProtocolError)
          ) {
            return;
          }
          recoverDocument();
        },
        onCheckpoint: (id) =>
          notifyCurrent(() => callbackRef.current?.onCheckpoint?.(id)),
        onEvent: (event) => {
          if (!isCurrentStream()) return;
          if (event.kind === 'document') {
            const parsedDocument =
              parseAuthoritativeProjectTaskRoomDocumentEvent(event.value);
            const document = parsedDocument
              ? immutableAuthoritativeDocument(parsedDocument)
              : undefined;
            notifyCurrent(() => callbackRef.current?.onDocument?.(event.value));
            if (document?.kind === 'snapshot' || document?.kind === 'delta')
              notifyCurrent(() =>
                callbackRef.current?.onAuthoritativeDocument?.(document),
              );
            if (!isCurrentStream()) return;
            if (document?.kind === 'gap') recoverDocument(document);
            else if (
              document?.kind === 'snapshot' ||
              document?.kind === 'delta'
            ) {
              void cancelProjectTaskRoomDocumentQuery(client, taskId).catch(
                () => {},
              );
              client.setQueryData(
                projectTaskRoomQueries.document(taskId).queryKey,
                document,
              );
            } else recoverDocument();
          } else if (event.kind === 'room') {
            const live = parseProjectTaskRoomBrowserLiveSnapshot(event.value);
            if (live?.scope.taskId === taskId)
              notifyCurrent(() => callbackRef.current?.onRoom?.(live));
            else {
              invalidateHistory();
              invalidateGraph();
            }
          } else if (event.kind === 'snapshot') {
            const live = parseProjectTaskRoomBrowserLiveSnapshot(event.value);
            if (live?.scope.taskId === taskId)
              notifyCurrent(() => callbackRef.current?.onRoom?.(live));
            if (!isCurrentStream()) return;
            let document:
              | ReturnType<typeof parseProjectTaskRoomDocumentResponse>
              | undefined;
            try {
              const parsedDocument = parseProjectTaskRoomDocumentResponse(
                event.value && typeof event.value === 'object'
                  ? (event.value as { document?: unknown }).document
                  : undefined,
              );
              document = parsedDocument
                ? immutableAuthoritativeDocument(parsedDocument)
                : undefined;
            } catch {
              // Unknown snapshot document shapes remain a cache invalidation,
              // never an optimistic cache write.
            }
            if (document?.kind === 'snapshot' || document?.kind === 'delta')
              notifyCurrent(() =>
                callbackRef.current?.onAuthoritativeDocument?.(document),
              );
            if (!isCurrentStream()) return;
            if (document)
              notifyCurrent(() => callbackRef.current?.onDocument?.(document));
            if (!isCurrentStream()) return;
            void client.invalidateQueries({
              queryKey: projectTaskRoomQueries.discovery(taskId).queryKey,
            });
            invalidateHistory();
            if (document?.kind === 'snapshot' || document?.kind === 'delta') {
              // The ordinary document GET commonly starts before this initial
              // stream snapshot. Abort its exact query before publishing the
              // newer stream object, or its late response can regress both
              // canonical cache and the mounted editor.
              void cancelProjectTaskRoomDocumentQuery(client, taskId).catch(
                () => {},
              );
              client.setQueryData(
                projectTaskRoomQueries.document(taskId).queryKey,
                document,
              );
            } else
              recoverDocument(document?.kind === 'gap' ? document : undefined);
          } else notifyCurrent(() => callbackRef.current?.onTerminal?.());
        },
      });
      if (!isCurrentStream()) {
        connection.close();
        connection = undefined;
        return;
      }
      const connectionId = `${taskId}:${++taskRoomConnectionSequence}`;
      // Lifecycle closure is owed to the exact observer that received this
      // connection id. Unlike data events it must still run after the stream
      // becomes stale, so bind it now rather than dereferencing Task B's
      // callback or routing it through the current-generation data fence.
      const lifecycleCallbacks = callbackRef.current;
      let notifiedClosed = false;
      const notifyClosed = () => {
        if (notifiedClosed) return;
        notifiedClosed = true;
        notifyProjectTaskRoomCallback(() =>
          lifecycleCallbacks?.onConnectionClosed?.(connectionId),
        );
      };
      notifyProjectTaskRoomCallback(() =>
        lifecycleCallbacks?.onConnectionCreated?.(connectionId),
      );
      void connection.completed.finally(notifyClosed);
      if (isCurrentStream()) connectionRef.current = connection;
      else connection.close();
    });
    return () => {
      closed = true;
      connection?.close();
      if (connectionRef.current === connection)
        connectionRef.current = undefined;
    };
  }, [client, connectionGeneration, streamKey, taskId]);
  return useCallback(() => connectionRef.current?.restart(), []);
}

export {
  fetchTaskRoomAttachment,
  uploadTaskRoomAttachments,
} from '../client/project-task-rooms';
