import type { StorageReport } from '@kontourai/station-contracts/system-status';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage } from '../api-core';
import { authenticatedFetch } from '../client/http';
import { rethrowDeadline } from '../client/request-deadline';
import { useApiQuery } from '../query-core';

export function useStorageReportQuery(apiBase: string, enabled: boolean) {
  return useApiQuery(
    ['storage-report', apiBase],
    async (signal) => {
      const response = await authenticatedFetch(
        `${apiBase}/api/diagnostics/storage`,
        { signal },
      );
      let result: {
        code?: unknown;
        success?: unknown;
        data?: unknown;
        error?: unknown;
        message?: unknown;
      } | null = null;
      try {
        result = await response.json();
      } catch (error) {
        // A deadline that fires mid-body must not read as an older Station.
        rethrowDeadline(error);
      }
      if (
        response.status === 404 &&
        result?.code !== 'feature_preview_disabled'
      )
        throw new Error(
          'This Station does not offer the storage report. Update the Station if it is running an older version.',
        );
      if (!response.ok || result?.success !== true || !result.data)
        throw new Error(
          apiErrorMessage(
            result,
            'Database storage is unavailable on this Station.',
          ),
        );
      return result.data as StorageReport;
    },
    { enabled, retry: false, gcTime: 0, cancelWhenInactive: true },
  );
}

/**
 * "Archive older conversations": starts one archive run on a Station whose
 * storage report carries an `archiveOffer`, then reads the report again.
 */
export function useArchiveOlderConversationsMutation(apiBase: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const response = await authenticatedFetch(
        `${apiBase}/api/diagnostics/storage/archive-conversations`,
        { method: 'POST' },
      );
      let result: { success?: unknown; error?: unknown } | null = null;
      try {
        result = await response.json();
      } catch {
        result = null;
      }
      if (!response.ok || result?.success !== true)
        throw new Error(
          apiErrorMessage(result, 'Station could not start archiving.'),
        );
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['storage-report', apiBase] }),
  });
}
