import type { StorageReport } from '@kontourai/station-contracts/system-status';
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
