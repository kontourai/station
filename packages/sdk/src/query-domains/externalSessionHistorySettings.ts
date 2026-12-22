import type { ExternalSessionHistorySettingsUpdate } from '@kontourai/station-contracts/orchestration';
import {
  fetchExternalSessionHistorySettings,
  updateExternalSessionHistorySettings,
} from '../client/external-session-history-settings';
import { StationRequestAuthorityError } from '../client/http';
import {
  type ApiRequestScope,
  useApiMutation,
  useApiQuery,
} from '../query-core';

const settingsKey = (scope: ApiRequestScope | undefined) => [
  'external-session-history-settings',
  scope?.authorityKey ?? null,
];

/** Read only from a host whose `external-session-history` catalog entry is graduated. */
export function useExternalSessionHistorySettingsQuery(
  scope: ApiRequestScope | undefined,
  { enabled = true }: { enabled?: boolean } = {},
) {
  return useApiQuery(
    settingsKey(scope),
    (signal) => {
      if (!scope) throw new StationRequestAuthorityError();
      return fetchExternalSessionHistorySettings(scope.apiBase, {
        requestScope: scope,
        signal,
      });
    },
    { staleTime: 15_000, enabled: enabled && !!scope },
  );
}

/**
 * Saves a change, then refreshes the setting, the feature preview catalog
 * (its graduated entry mirrors the master switch) and every listing.
 */
export function useUpdateExternalSessionHistorySettings(
  scope: ApiRequestScope | undefined,
) {
  return useApiMutation(
    async (update: ExternalSessionHistorySettingsUpdate) => {
      if (!scope) throw new StationRequestAuthorityError();
      return updateExternalSessionHistorySettings(scope.apiBase, update, {
        requestScope: scope,
      });
    },
    {
      invalidateKeys: [
        ['external-session-history-settings'],
        ['feature-previews'],
        ['external-session-history'],
      ],
    },
  );
}
