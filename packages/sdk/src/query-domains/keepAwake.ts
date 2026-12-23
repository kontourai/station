import type { KeepAwakeStatus } from '@kontourai/station-contracts/system-status';
import { apiErrorMessage } from '../api-core';
import { authenticatedFetch } from '../client/http';
import { unlessDeadline } from '../client/request-deadline';
import { type QueryConfig, resolveApiBase, useApiQuery } from '../query-core';

export type { KeepAwakeStatus };

/**
 * Whether Station keeps its computer awake now, and for what. `null` when
 * this Station cannot say (an older host, or a hosted deployment).
 */
export async function fetchKeepAwake(
  apiBase?: string,
): Promise<KeepAwakeStatus | null> {
  const base = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(`${base}/api/system/keep-awake`);
  if (response.status === 404) return null;
  const result = (await response.json().catch(unlessDeadline(() => ({})))) as {
    success?: boolean;
    data?: KeepAwakeStatus;
    error?: string;
  };
  if (!response.ok || !result.success || !result.data)
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  return result.data;
}

export function useKeepAwakeQuery(
  apiBase?: string,
  config?: QueryConfig<KeepAwakeStatus | null>,
) {
  return useApiQuery(
    ['keep-awake', apiBase ?? 'default'],
    () => fetchKeepAwake(apiBase),
    config,
  );
}
