/**
 * useSystemStatus — fetches /api/system/status through shared SDK queries.
 * Used by OnboardingGate, Agents page, Schedule page.
 */

import { useConnections } from '@kontourai/station-connect';
import {
  useFreshSystemStatus,
  useSystemStatusForApiBaseQuery,
} from '@kontourai/station-sdk';

export function useSystemStatus(pollInterval?: number) {
  const { apiBase } = useConnections();
  return useSystemStatusForApiBaseQuery(apiBase, pollInterval);
}

/**
 * Reads the status again from a discovery that begins now, not the one the host
 * kept. For after something changed what is installed.
 */
export function useFreshStatusRead() {
  const { apiBase } = useConnections();
  return useFreshSystemStatus(apiBase);
}
