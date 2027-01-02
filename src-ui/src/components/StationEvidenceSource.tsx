import {
  requestSystemIdentity,
  type SystemStatus,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useApiBase } from '../contexts/ApiBaseContext';
import { setEvidenceSource } from '../lib/confirmed-writes/station-evidence';

/**
 * Tells settled writes about the Station on screen, so one whose answer got
 * lost can find out how it ended (`lib/confirmed-writes`). Draws nothing. App
 * loads it right after first view: it must not hold up Home.
 */
export function StationEvidenceSource() {
  const { apiBase } = useApiBase();
  const client = useQueryClient();
  useEffect(() => {
    setEvidenceSource({
      apiBase,
      lastBoot: () => {
        const status = client.getQueryState<SystemStatus>([
          'system-status',
          apiBase,
        ]);
        const id = status?.data?.build?.bootId;
        return id && status ? { id, at: status.dataUpdatedAt } : undefined;
      },
      // Never the status read: that one looks at each engine's sign-in.
      readBootId: async () => (await requestSystemIdentity(apiBase)).bootId,
    });
    return () => setEvidenceSource(undefined);
  }, [apiBase, client]);
  return null;
}
