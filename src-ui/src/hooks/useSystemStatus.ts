/**
 * Shared system-status hook for components that need to check provider/CLI
 * availability without duplicating the query setup.
 */

import { useConnections } from '@kontourai/station-connect';
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import {
  useApplyEngineObservation,
  useSystemStatusForApiBaseQuery,
} from '@kontourai/station-sdk';
import { useCallback } from 'react';
import { recheckACPConnectionRegistry } from './useACPConnections';

export function useSystemStatus(pollInterval?: number, enabled = true) {
  const { apiBase } = useConnections();
  return useSystemStatusForApiBaseQuery(apiBase, pollInterval, { enabled });
}

/**
 * What one re-check saw. `observed` carries the engines whose lookup completed
 * in a look the host made after the re-check began; those are also put where
 * `useSystemStatus` readers see them. Anything else (the host refused the
 * re-check, the look failed or ran out of time, or an older host reported no
 * look) is `observed: false`: no engine is reported, and nothing says one is
 * missing.
 */
export type EngineRecheck =
  | { observed: true; engines: readonly ExternalEngineReadinessProjection[] }
  | {
      observed: false;
      /**
       * The host could not read its own saved settings and earlier reads are
       * stuck: asking again will not help until Station restarts.
       */
      settingsUnreadable?: true;
    };

/**
 * Asks the host to look for the engines again, after something changed what is
 * installed, and reads what it found from that answer. The status the host keeps
 * is up to a minute old, so it is not read again for this.
 */
export function useEngineRecheck() {
  const { apiBase } = useConnections();
  const applyObservation = useApplyEngineObservation(apiBase);
  return useCallback(async (): Promise<EngineRecheck> => {
    const result = await recheckACPConnectionRegistry().catch(() => undefined);
    const detection =
      result?.status === 'rechecked' ? result.detection : undefined;
    if (detection?.status !== 'observed')
      return detection?.status === 'unobserved' &&
        detection.cause === 'settings_unreadable'
        ? { observed: false, settingsUnreadable: true }
        : { observed: false };
    applyObservation(detection.engines);
    return { observed: true, engines: detection.engines };
  }, [applyObservation]);
}
