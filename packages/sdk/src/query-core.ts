import {
  hashKey,
  keepPreviousData,
  replaceEqualDeep,
  type UseQueryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { _getApiBase } from './api';
import type { ConnectionReadTarget } from './connection-read-target';

/**
 * gcTime floor for query keys that station-ui persists to IndexedDB for
 * cache-first offline reads (station#1223 — see src-ui/src/lib/queryPersistence.ts,
 * which imports this same constant and registers it via
 * `queryClient.setQueryDefaults(prefix, { gcTime: PERSISTED_QUERY_GC_TIME_MS })`
 * for every whitelisted queryKey prefix).
 *
 * React Query only ever restores a query that is STILL resident in the live
 * QueryCache at save time — the persister re-dehydrates the whole cache on
 * every cache event, including the `removed` event a query fires once its
 * own `gcTime` elapses with no observers. A query garbage-collected before a
 * save/reload silently drops out of the persisted snapshot even though it's
 * well within the persister's `maxAge`. React Query's own guidance: a
 * persisted query's `gcTime` must be >= the persister's `maxAge`, or it can
 * be collected before it would ever be restored.
 *
 * `useApiQuery` below reads `queryClient.getQueryDefaults(queryKey)` before
 * using its own 10-minute default specifically so that per-key
 * default can win — react-query's own option merge (`{...clientDefaults,
 * ...queryKeyDefaults, ...explicitOptions}`) otherwise lets ANY explicit
 * `gcTime` an individual hook passes (including a hardcoded default like
 * this file's own) silently outrank `setQueryDefaults`. A handful of other
 * whitelisted hooks (`useConversationsQuery`, `useSystemStatusQuery`,
 * `useSystemStatusForApiBaseQuery`) don't go through `useApiQuery` and set
 * this constant directly for the same reason — grep this constant's name to
 * find all of them.
 */
export const PERSISTED_QUERY_GC_TIME_MS = 24 * 60 * 60 * 1000;

export interface QueryConfig<_T> {
  readTarget?: ConnectionReadTarget;
  staleTime?: number;
  gcTime?: number;
  enabled?: boolean;
  /**
   * Explicitly reauthorize a protected read when its observer remounts.
   * Most Station reads may use the app's cache-first default; capability-like
   * answer references may not survive an authority change in that cache.
   */
  refetchOnMount?: boolean | 'always';
  /** Polling interval in ms. Station globally disables refetch-on-focus and
   * refetch-on-mount, so for data that can change outside this client's own
   * mutations, polling is the only refresh path — pass this explicitly. */
  refetchInterval?: number;
  /** Error-specific polling policy; undefined keeps the numeric interval, false pauses it. */
  refetchIntervalForError?: (error: Error | null) => number | false | undefined;
  /** Opt back into refetch-on-focus for a stale answer; see `refetchInterval`. */
  refetchOnWindowFocus?: boolean;
  retry?: boolean | number | ((failureCount: number, error: Error) => boolean);
  retryDelay?: number | ((attemptIndex: number, error: Error) => number);
  /** Cancel an in-flight request or scheduled retry when the final enabled
   * observer becomes inactive. Intended for modal and popover data. */
  cancelWhenInactive?: boolean;
  /**
   * Hold the previous key's successful result (as `placeholderData`) while a
   * key change is refetching, instead of dropping straight to the no-data
   * loading state (station#3092). This is opt-in per query/hook, never a
   * client-wide default: TanStack's `isPlaceholderData` flips to `true` for
   * exactly the held render, so a consumer that turns this on MUST branch on
   * `isPlaceholderData` to visibly mark the render as refreshing (dim it,
   * add an `aria-busy`/"Updating…" affordance) — holding data honestly means
   * the reader can never mistake it for a fresh answer to the new key. A
   * hook that sets this without the consuming component marking
   * `isPlaceholderData` is a defect, not a valid use.
   */
  keepPreviousData?: boolean;
}

/**
 * Opaque caller authority partition for protected query caches. Hosts derive
 * `authorityKey` from public connection state only; credentials never become
 * part of a React Query key.
 */
export {
  type ApiRequestScope,
  isApiRequestScope,
} from './client/http';

const activeCancelableQueries = new WeakMap<
  ReturnType<typeof useQueryClient>,
  Map<string, number>
>();

export function useCancelWhenInactive(
  queryKey: (string | number | object | null)[],
  enabled: boolean,
  cancelWhenInactive: boolean | undefined,
): void {
  const queryClient = useQueryClient();
  const queryHash = hashKey(queryKey);
  useEffect(() => {
    if (!cancelWhenInactive || !enabled) return;
    const counts = activeCancelableQueries.get(queryClient) ?? new Map();
    activeCancelableQueries.set(queryClient, counts);
    counts.set(queryHash, (counts.get(queryHash) ?? 0) + 1);
    return () => {
      const remaining = Math.max(0, (counts.get(queryHash) ?? 1) - 1);
      if (remaining > 0) {
        counts.set(queryHash, remaining);
        return;
      }
      counts.delete(queryHash);
      void queryClient.cancelQueries({
        predicate: (candidate) => candidate.queryHash === queryHash,
      });
    };
  }, [cancelWhenInactive, enabled, queryClient, queryHash]);
}

export interface MutationOptions<TData, TVariables = unknown> {
  onSuccess?: (data: TData, variables: TVariables) => void;
  onError?: (error: Error, variables: TVariables) => void;
}

export async function resolveApiBase(apiBase?: string): Promise<string> {
  return apiBase || (await _getApiBase());
}

export function useApiQuery<T = any>(
  queryKey: (string | number | object | null)[],
  queryFn: (signal?: AbortSignal) => Promise<T>,
  config?: QueryConfig<T> & {
    refetchIntervalForData?: (data: T | undefined) => number | false;
  },
) {
  return useApiQueryWithMountPolicy(queryKey, queryFn, config, undefined);
}

/**
 * TanStack erases sharing inputs to unknown; this query has no select step,
 * so its cached and fetched data share the queryFn return type.
 */
export function useApiQueryWithSharing<T, TSelected = T>(
  queryKey: (string | number | object | null)[],
  queryFn: (signal?: AbortSignal) => Promise<T>,
  share: (previous: T | undefined, next: T) => T,
  config?: Omit<QueryConfig<T>, 'structuralSharing'> & {
    select?: (data: T) => TSelected;
  },
) {
  const select = config?.select;
  return useApiQueryWithMountPolicy<T, TSelected>(
    queryKey,
    queryFn,
    {
      ...config,
      // TanStack runs `structuralSharing` over a `select` result as well as
      // over the fetched data. `share` understands only the fetched shape, so
      // a selection gets ordinary deep sharing: an unchanged selection keeps
      // its reference and its observer is not notified.
      select: select && ((data: T) => markSelection(select(data))),
      structuralSharing: (previous: unknown, next: unknown) =>
        isSelection(next)
          ? replaceEqualDeep(previous, next)
          : share(previous as T | undefined, next as T),
    },
    undefined,
  );
}

const selections = new WeakSet<object>();

function markSelection<TSelected>(selected: TSelected): TSelected {
  if (typeof selected === 'object' && selected !== null)
    selections.add(selected);
  return selected;
}

/** Fetched data is always an object; any primitive is a selection. */
function isSelection(value: unknown): boolean {
  return typeof value !== 'object' || value === null || selections.has(value);
}

/**
 * `refetchOnMount` policy for a read whose contents change OUTSIDE this
 * client: a plugin installed from the CLI, another tab or device, an agent
 * (#2319, #2345).
 *
 * Station's client default is `refetchOnMount: false`, and TanStack applies it
 * even to an invalidated query. So `invalidateQueries` reaches only a query
 * observed at that moment: a lifecycle event, an in-tab mutation, or the
 * reconnect sync that lands while the read is unmounted marks it invalidated,
 * and the next mount then serves the old answer anyway, with nothing left to
 * refetch it.
 *
 * Returning `true` for an invalidated query means "refetch if stale", and an
 * invalidated query is always stale. A remount of an untouched answer does
 * not refetch; it keeps the cache-first default.
 *
 * An invalidated answer that fails to refetch keeps its data and reports
 * `isError` (and `isRefetchError`). Consumers must render that data, marked
 * as not refreshed, rather than an error screen; only a read with no data is
 * an error state.
 */
export function refetchOnMountWhenInvalidated(query: {
  state: { isInvalidated: boolean };
}): boolean {
  return query.state.isInvalidated;
}

/**
 * {@link useApiQuery} with {@link refetchOnMountWhenInvalidated} as the mount
 * policy when the caller sets none. Package-internal: `QueryConfig` carries
 * only the boolean forms, and this keeps the function form off the public
 * surface.
 */
export function useApiQueryRefetchingInvalidatedOnMount<T = any, TSelected = T>(
  queryKey: (string | number | object | null)[],
  queryFn: (signal?: AbortSignal) => Promise<T>,
  config?: QueryConfig<T> & {
    select?: (data: T) => TSelected;
    refetchIntervalForData?: (data: T | undefined) => number | false;
  },
) {
  return useApiQueryWithMountPolicy(
    queryKey,
    queryFn,
    config,
    refetchOnMountWhenInvalidated,
  );
}

function useApiQueryWithMountPolicy<T, TSelected = T>(
  // `null` is a member because an OPTIONAL key segment has to have a spelling
  // that is distinct from "no segment": `['config','provenance', slug ?? null]`
  // and `['config','provenance']` would otherwise be the same cache entry, and
  // the scoped read's answer would be served for the unscoped one. React Query
  // serializes `null` in a key like any other JSON value, and the raw
  // `useQuery` callers in this package (`developerRuntime.ts`) already do this.
  queryKey: (string | number | object | null)[],
  queryFn: (signal?: AbortSignal) => Promise<T>,
  config:
    | (QueryConfig<T> &
        Pick<UseQueryOptions<T>, 'structuralSharing'> & {
          select?: (data: T) => TSelected;
          /** Polls while an answer is not final yet, unless a caller polls. */
          refetchIntervalForData?: (data: T | undefined) => number | false;
        })
    | undefined,
  defaultRefetchOnMount: typeof refetchOnMountWhenInvalidated | undefined,
) {
  const queryClient = useQueryClient();
  const enabled = config?.enabled ?? true;
  const intervalForError = config?.refetchIntervalForError;
  const intervalForData = config?.refetchIntervalForData;
  const query = useQuery<T, Error, TSelected>({
    queryKey,
    queryFn: ({ signal }) => queryFn(signal),
    staleTime: config?.staleTime ?? 5 * 60 * 1000,
    gcTime:
      config?.gcTime ??
      queryClient.getQueryDefaults(queryKey)?.gcTime ??
      10 * 60 * 1000,
    enabled,
    ...(config?.refetchOnMount !== undefined
      ? { refetchOnMount: config.refetchOnMount }
      : defaultRefetchOnMount
        ? { refetchOnMount: defaultRefetchOnMount }
        : {}),
    refetchInterval:
      intervalForError || intervalForData
        ? (query) =>
            intervalForError?.(query.state.error) ??
            config?.refetchInterval ??
            intervalForData?.(query.state.data)
        : config?.refetchInterval,
    ...(config?.refetchOnWindowFocus === undefined
      ? {}
      : { refetchOnWindowFocus: config.refetchOnWindowFocus }),
    // station#2327: only when the caller chose one. query-core merges
    // `{ ...defaults, ...options }`, so an explicit `retry: undefined` erased
    // the QueryClient's own default and its retryer fell back to THREE
    // retries — every unconfigured read quadrupled its traffic against a
    // Station that was already failing to answer.
    ...(config?.retry === undefined ? {} : { retry: config.retry }),
    ...(config?.retryDelay === undefined
      ? {}
      : { retryDelay: config.retryDelay }),
    ...(config?.structuralSharing === undefined
      ? {}
      : { structuralSharing: config.structuralSharing }),
    placeholderData: config?.keepPreviousData ? keepPreviousData : undefined,
    ...(config?.select ? { select: config.select } : {}),
  });

  useCancelWhenInactive(queryKey, enabled, config?.cancelWhenInactive);

  return query;
}

export function useApiMutation<TData = any, TVariables = any>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  options?: {
    onSuccess?: (data: TData, variables: TVariables) => void;
    onError?: (error: Error, variables: TVariables) => void;
    invalidateKeys?: (string | number)[][];
    /**
     * Set for mutations whose variables can carry write-only credentials.
     * Zero retention makes TanStack evict a settled unobserved mutation even
     * when its component unmounted before observer callbacks could scrub it.
     * Opt-in rather than the default: this helper backs ~38 call sites, and a
     * global retention change to solve one surface's secret problem is a
     * blast radius nobody asked for.
     */
    evictSettledVariables?: boolean;
  },
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    ...(options?.evictSettledVariables ? { gcTime: 0 } : {}),
    onSuccess: (data, variables) => {
      try {
        options?.onSuccess?.(data, variables);
      } finally {
        options?.invalidateKeys?.forEach((key) => {
          queryClient.invalidateQueries({ queryKey: key });
        });
      }
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useInvalidateQuery() {
  const queryClient = useQueryClient();
  // station#3796: this is a dependency of consumers' `useCallback`s (and,
  // through them, of context values), so a fresh arrow per render made every
  // memo downstream inert. The client is context-stable, so the identity is.
  // Returns the invalidation's own promise rather than discarding it, so a
  // caller that must not act until the refetch has settled can await it
  // (#2144 slice 3: clearing an override draft before its project record is
  // re-read flashes the pre-save value). Every existing caller ignores the
  // result and is unaffected.
  return useCallback(
    (queryKey: (string | number | object)[]): Promise<void> =>
      queryClient.invalidateQueries({ queryKey }),
    [queryClient],
  );
}
