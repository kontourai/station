import type {
  FleetRoutingReceiptPage,
  FleetServeReceiptPage,
} from '@kontourai/station-contracts/fleet-routing-receipt';
import { useQuery } from '@tanstack/react-query';
import type { QueryConfig } from './query-core';
import {
  fetchFleetRoutingReceiptsForStation,
  fetchFleetServeReceiptsForStation,
  fetchMonitoringMetrics,
  fetchMonitoringStats,
} from './query-domains/monitoring';
import type {
  MonitoringMetric,
  MonitoringStatsData,
} from './query-domains/systemRuntime';
import { pollUnlessTerminal } from './system-request-helpers';

const MONITORING_STATS_POLL_MS = 5_000;

export function resolveMonitoringStatsRefetchInterval(query: {
  state: { status: string; error?: unknown };
}): number | false {
  return pollUnlessTerminal(query, MONITORING_STATS_POLL_MS);
}

export function useMonitoringStatsQuery(
  config?: QueryConfig<MonitoringStatsData | null>,
) {
  return useQuery({
    queryKey: ['monitoring-stats'],
    queryFn: ({ signal }) => fetchMonitoringStats(signal),
    refetchInterval: (query) => resolveMonitoringStatsRefetchInterval(query),
    // The interval above already re-polls transient failures on its own
    // cadence; per-attempt retry would pile extra requests on top of that
    // during exactly the window this fix bounds.
    retry: false,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

export function useMonitoringMetricsQuery(
  range: 'today' | 'week' | 'month' | 'all',
  config?: QueryConfig<MonitoringMetric[]>,
) {
  return useQuery({
    queryKey: ['monitoring-metrics', range],
    queryFn: ({ signal }) => fetchMonitoringMetrics(range, signal),
    refetchInterval: 30_000,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

const FLEET_RECEIPTS_POLL_MS = 30_000;

/**
 * Shared by both fleet receipt queries below. Both fetchers preserve the
 * response status as a `StationHttpError` (`fetchFleetReceipts`,
 * `query-domains/monitoring.ts`) so a 401/403 can be told apart from any other
 * failure.
 */
export function resolveFleetReceiptsRefetchInterval(query: {
  state: { status: string; error?: unknown };
}): number | false {
  return pollUnlessTerminal(query, FLEET_RECEIPTS_POLL_MS);
}

/**
 * #98: the web half of the receipt surface. Same fetcher contract as
 * `station operate`'s pane: a failed read surfaces as an error, never as an
 * empty list.
 */
export function useFleetRoutingReceiptsQuery(
  limit?: number,
  config?: QueryConfig<FleetRoutingReceiptPage>,
) {
  return useQuery({
    queryKey: ['fleet-routing-receipts', limit ?? null],
    queryFn: ({ signal }) => fetchFleetRoutingReceiptsForStation(limit, signal),
    refetchInterval: (query) => resolveFleetReceiptsRefetchInterval(query),
    retry: false,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}

/** The serving half of the receipt surface; same failure contract. */
export function useFleetServeReceiptsQuery(
  limit?: number,
  config?: QueryConfig<FleetServeReceiptPage>,
) {
  return useQuery({
    queryKey: ['fleet-serve-receipts', limit ?? null],
    queryFn: ({ signal }) => fetchFleetServeReceiptsForStation(limit, signal),
    refetchInterval: (query) => resolveFleetReceiptsRefetchInterval(query),
    retry: false,
    staleTime: config?.staleTime,
    gcTime: config?.gcTime,
    enabled: config?.enabled ?? true,
  });
}
