import type { LayoutCatalogItem } from '@kontourai/station-contracts/distribution';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { fetchAvailableLayouts } from '../api';
import { StationHttpError } from '../client/http';
import {
  type QueryConfig,
  useApiQueryRefetchingInvalidatedOnMount,
} from '../query-core';
import { telemetry } from '../telemetry';

export const LAYOUT_CATALOG_MAX_RETRIES = 3;
export const LAYOUT_CATALOG_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;
const LAYOUT_CATALOG_QUERY_KEY = ['projects', 'layouts', 'available'] as const;

export type LayoutCatalogErrorReason =
  | 'authentication'
  | 'connection'
  | 'server'
  | 'unknown';

interface LayoutCatalogTransition {
  reason: LayoutCatalogErrorReason;
  cached: number;
}

const layoutCatalogTransitions = new WeakMap<
  ReturnType<typeof useQueryClient>,
  LayoutCatalogTransition
>();

export function layoutCatalogErrorReason(
  error: unknown,
): LayoutCatalogErrorReason {
  if (error instanceof StationHttpError) {
    if ([401, 403].includes(error.status)) return 'authentication';
    if (error.status >= 500) return 'server';
  }
  if (error instanceof TypeError) return 'connection';
  return 'unknown';
}

export function shouldRetryLayoutCatalog(
  failureCount: number,
  error: Error,
): boolean {
  if (error instanceof StationHttpError && [401, 403].includes(error.status)) {
    return false;
  }
  return failureCount < LAYOUT_CATALOG_MAX_RETRIES;
}

export function layoutCatalogRetryDelay(attemptIndex: number): number {
  return LAYOUT_CATALOG_RETRY_DELAYS_MS[
    Math.min(attemptIndex, LAYOUT_CATALOG_RETRY_DELAYS_MS.length - 1)
  ];
}

export function useAvailableProjectLayoutsQuery(
  config?: QueryConfig<LayoutCatalogItem[]>,
) {
  const queryClient = useQueryClient();
  const enabled = config?.enabled ?? true;
  // Plugins add and remove layouts outside this client, so an invalidation
  // that lands while the catalog is unmounted must refetch on the next mount
  // (#2345, the policy #2319 gave the pane catalog).
  const query = useApiQueryRefetchingInvalidatedOnMount(
    [...LAYOUT_CATALOG_QUERY_KEY],
    async (signal) => fetchAvailableLayouts(signal),
    {
      ...config,
      cancelWhenInactive: true,
      retry: shouldRetryLayoutCatalog,
      retryDelay: layoutCatalogRetryDelay,
    },
  );

  useEffect(() => {
    if (!enabled) return;

    const previous = layoutCatalogTransitions.get(queryClient);
    if (query.error) {
      const current = {
        reason: layoutCatalogErrorReason(query.error),
        cached: query.data?.length ? 1 : 0,
      };
      if (
        !previous ||
        previous.reason !== current.reason ||
        previous.cached !== current.cached
      ) {
        telemetry.track('ui.layout_catalog.state', {
          outcome: 'failure',
          ...current,
        });
        layoutCatalogTransitions.set(queryClient, current);
      }
      return;
    }

    if (previous && query.isSuccess) {
      telemetry.track('ui.layout_catalog.state', {
        outcome: 'recovered',
        ...previous,
      });
      layoutCatalogTransitions.delete(queryClient);
    }
  }, [enabled, query.data?.length, query.error, query.isSuccess, queryClient]);

  return query;
}
