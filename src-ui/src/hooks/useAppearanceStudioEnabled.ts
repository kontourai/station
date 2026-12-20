import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';

/** Appearance controls follow the Station and signed-in authority that owns the view. */
export function useAppearancePreviews(
  scope: (ApiRequestScope & { isCurrent(): boolean }) | null | undefined,
) {
  const query = useFeaturePreviewsQuery(
    scope?.apiBase,
    {
      enabled: !!scope && scope.isCurrent(),
      refetchOnMount: 'always',
      refetchInterval: 15000,
      retry: false,
    },
    scope ?? undefined,
  );
  const enabled = (id: string) =>
    !!scope &&
    scope.isCurrent() &&
    !query.isError &&
    query.data?.some((preview) => preview.id === id && preview.enabled) ===
      true;
  return {
    studioEnabled: enabled('appearance-studio'),
    notificationInboxEnabled: enabled('notification-inbox'),
  };
}

export function useAppearanceStudioEnabled(
  scope: (ApiRequestScope & { isCurrent(): boolean }) | null | undefined,
) {
  return useAppearancePreviews(scope).studioEnabled;
}
