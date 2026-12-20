import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  EngineAccountRequestError,
  engineAccountsQueryOptions,
  engineAccountUsageQueryOptions,
} from '@kontourai/station-sdk/engine-accounts';
import { useQueries } from '@tanstack/react-query';

export function useAccountAllowances(
  connections: readonly {
    id: string;
    enabled: boolean;
    profileRef?: string | null;
  }[],
  scope: ApiRequestScope,
) {
  const accounts = useQueries({
    queries: connections.map(({ id, enabled }) =>
      engineAccountsQueryOptions(id, scope, enabled),
    ),
  });
  const selected = accounts.map(({ data, isSuccess }, index) =>
    isSuccess
      ? data.accounts.find(
          ({ ref }) =>
            ref === (connections[index].profileRef ?? data.activeProfileRef),
        )
      : undefined,
  );
  const usage = useQueries({
    queries: connections.map(({ id, enabled }, index) =>
      engineAccountUsageQueryOptions(
        id,
        selected[index]?.ref ?? null,
        scope,
        enabled && selected[index]?.authState === 'authenticated',
      ),
    ),
  });
  return connections.map(({ enabled }, index) => {
    const account = selected[index];
    const listing = accounts[index];
    const limits = usage[index];
    const canRead = enabled && account?.authState === 'authenticated';
    const report = canRead && limits.isSuccess ? limits.data : undefined;
    const error = listing.error ?? (canRead ? limits.error : null);
    return {
      accountLabel: account?.label,
      loading: enabled && (listing.isLoading || (canRead && limits.isLoading)),
      unavailable: enabled && Boolean(error),
      restricted:
        error instanceof EngineAccountRequestError &&
        (error.status === 401 || error.status === 403),
      windows: report?.status === 'ok' ? report.windows : [],
      reason: report?.status === 'unknown' ? report.reason : undefined,
      retry: () =>
        void (listing.isError ? listing.refetch() : limits.refetch()),
    };
  });
}
