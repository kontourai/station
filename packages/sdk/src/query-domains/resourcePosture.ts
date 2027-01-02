import type {
  HostResourceSnapshot,
  PeerMachineLoad,
} from '@kontourai/station-contracts/system-status';
import { useQuery } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { apiErrorMessage } from '../api-core';
import {
  type ApiRequestScope,
  authenticatedFetch,
  readEnvelopeData,
} from '../client/http';
import { type QueryConfig, useApiQuery } from '../query-core';
// ── Runtime resource posture (station#3089) ───────────────────────────────
//
// Developer-facing CPU diagnostics from `GET /api/system/resource-posture`.
// Product behavior must never branch on this display-only projection.

export type ResourcePostureKind =
  | 'healthy'
  | 'degraded'
  | 'critical'
  | 'unavailable';

export interface ResourcePostureVM {
  /** Absent on older hosts. Resource samples have their own observation time. */
  resources?: HostResourceSnapshot;
  kind: ResourcePostureKind;
  /** Latest raw sample; absent only when observation is unavailable. */
  busyPercent?: number;
  cpuCount: number;
  sampledAt: number | null;
  ageMs?: number | null;
  sampleMs: number | null;
  thresholdPercent: number;
  criticalThresholdPercent?: number;
  source: string;
}

export async function fetchResourcePosture(): Promise<ResourcePostureVM> {
  const apiBase = await _getApiBase();
  return fetchResourcePostureForApiBase(apiBase);
}

export async function fetchResourcePostureForApiBase(
  apiBase: string,
  options?: { requestScope?: ApiRequestScope; signal?: AbortSignal },
): Promise<ResourcePostureVM> {
  const response = await authenticatedFetch(
    `${apiBase}/api/system/resource-posture`,
    options,
  );
  const result = await response.json();
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to load resource posture'));
  }
  return result.data as ResourcePostureVM;
}

export function useResourcePostureForApiBaseQuery(
  apiBase: string,
  config?: QueryConfig<ResourcePostureVM> & { requestScope?: ApiRequestScope },
) {
  const requestScope = config?.requestScope;
  return useApiQuery<ResourcePostureVM>(
    requestScope
      ? ['resource-posture', apiBase, requestScope.authorityKey]
      : ['resource-posture', apiBase],
    (signal) =>
      fetchResourcePostureForApiBase(apiBase, { requestScope, signal }),
    {
      ...config,
      staleTime: config?.staleTime ?? 10_000,
      refetchInterval: config?.refetchInterval ?? RESOURCE_POSTURE_POLL_MS,
    },
  );
}

/**
 * Polling honesty: this diagnostic is time-varying and this app
 * globally disables refetch-on-focus/refetch-on-mount (`query-core.ts`), so
 * the poll interval is the ONLY freshness mechanism — a 15s cadence bounds
 * how stale a rendered reading can be, matching `operatingState.ts`'s
 * interval for the same class of host-state poll. `staleTime` is kept below
 * the poll interval so a second mount (e.g. the composer and a Schedule view
 * open at once) shares the same cached read rather than double-sampling —
 * each server-side observation costs a real sampling window, so this is not
 * free to over-poll.
 */
const RESOURCE_POSTURE_POLL_MS = 15_000;

/** A connection that shares nothing is asked again rarely, in case that changes. */
const UNSHARED_POLL_MS = 60_000;

/**
 * How a paired Station's machine is coping, read by the open Station. It is
 * asked only while something on screen shows it. The saved connection's
 * revision is part of the request, so a changed connection never answers for
 * the one on screen.
 */
export function usePeerMachineLoadQuery(
  apiBase: string,
  peer: { environmentId: string; updatedAt: number },
  config?: QueryConfig<PeerMachineLoad> & { requestScope?: ApiRequestScope },
) {
  const { requestScope, ...options } = config ?? {};
  return useQuery<PeerMachineLoad>({
    queryKey: [
      'peer-machine-load',
      apiBase,
      requestScope?.authorityKey,
      peer.environmentId,
      peer.updatedAt,
    ],
    queryFn: async ({ signal }): Promise<PeerMachineLoad> => {
      const query = new URLSearchParams({
        environmentId: peer.environmentId,
        updatedAt: String(peer.updatedAt),
      });
      const response = await authenticatedFetch(
        `${apiBase}/api/environments/peers/machine-load?${query}`,
        { requestScope, signal },
      );
      // An older Station, or one with Fleet turned off, has no such reading.
      if (response.status === 404) return { state: 'unsupported' };
      return readEnvelopeData<PeerMachineLoad>(
        response,
        'Failed to load machine load',
      );
    },
    retry: false,
    refetchOnMount: 'always',
    refetchInterval: ({ state }) =>
      state.data?.state === 'not-shared' || state.data?.state === 'unsupported'
        ? UNSHARED_POLL_MS
        : RESOURCE_POSTURE_POLL_MS,
    ...options,
  });
}

export function useResourcePostureQuery(
  config?: QueryConfig<ResourcePostureVM>,
) {
  return useApiQuery<ResourcePostureVM>(
    ['resource-posture'],
    fetchResourcePosture,
    {
      ...config,
      staleTime: config?.staleTime ?? 10_000,
      refetchInterval: config?.refetchInterval ?? RESOURCE_POSTURE_POLL_MS,
    },
  );
}
