import type { ExternalSessionHistorySettingsUpdate } from '@kontourai/station-contracts/orchestration';
import {
  fetchExternalSessionHistory,
  fetchExternalSessionHistorySettings,
  fetchExternalSessionTranscript,
  importExternalSessionHistory,
  updateExternalSessionHistorySettings,
} from '../client/external-session-history';
import { StationHttpError, StationRequestAuthorityError } from '../client/http';

export { cancelExternalSessionHistoryImport } from '../client/external-session-history';

import {
  type ApiRequestScope,
  useApiMutation,
  useApiQuery,
} from '../query-core';

const queryConfig = {
  staleTime: 15_000,
  gcTime: 60_000,
  refetchOnMount: 'always',
  cancelWhenInactive: true,
  retry: (count: number, error: Error) =>
    count < 2 &&
    error instanceof StationHttpError &&
    error.code === 'external_history_busy',
  retryDelay: 500,
  refetchOnWindowFocus: false,
} as const;

export function useExternalSessionHistoryQuery(
  scope: ApiRequestScope | undefined,
  offset: number,
  search: string,
  provider?: string,
) {
  return useApiQuery(
    [
      'external-session-history',
      scope?.authorityKey ?? null,
      provider ?? null,
      offset,
      search,
    ],
    (signal) => {
      if (!scope) throw new StationRequestAuthorityError();
      return fetchExternalSessionHistory(
        scope.apiBase,
        offset,
        search,
        provider,
        {
          requestScope: scope,
          signal,
        },
      );
    },
    { ...queryConfig, enabled: !!scope },
  );
}

export function useExternalSessionTranscriptQuery(
  scope: ApiRequestScope | undefined,
  id: string,
  cursor: string | null,
  fromStart: boolean,
) {
  return useApiQuery(
    [
      'external-session-transcript',
      scope?.authorityKey ?? null,
      id,
      cursor,
      fromStart ? 'start' : 'latest',
    ],
    (signal) => {
      if (!scope) throw new StationRequestAuthorityError();
      return fetchExternalSessionTranscript(
        scope.apiBase,
        id,
        cursor,
        fromStart,
        {
          requestScope: scope,
          signal,
        },
      );
    },
    { ...queryConfig, enabled: !!scope },
  );
}

export function useImportExternalSessionHistory(
  scope: ApiRequestScope | undefined,
) {
  return useApiMutation(
    async ({
      id,
      operationId,
      signal,
    }: {
      id: string;
      operationId: string;
      signal: AbortSignal;
    }) => {
      if (!scope) throw new StationRequestAuthorityError();
      let result: Awaited<ReturnType<typeof importExternalSessionHistory>>;
      do {
        signal.throwIfAborted();
        result = await importExternalSessionHistory(
          scope.apiBase,
          id,
          operationId,
          {
            requestScope: scope,
            signal,
          },
        );
      } while (result.more);
      return result;
    },
  );
}

const settingsKey = (scope: ApiRequestScope | undefined) => [
  'external-session-history-settings',
  scope?.authorityKey ?? null,
];

/** Pass `enabled: false` for a host whose catalog entry is not graduated. */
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
