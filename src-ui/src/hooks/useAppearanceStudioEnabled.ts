import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { graduatedOn } from './useGraduatedFeature';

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
  const current = !!scope && scope.isCurrent() && !query.isError;
  return {
    // Graduated on 2026-12-21; an older Station may list its preview off.
    studioEnabled: current && graduatedOn(query.data, 'appearance-studio'),
  };
}

export function useAppearanceStudioEnabled(
  scope: (ApiRequestScope & { isCurrent(): boolean }) | null | undefined,
) {
  return useAppearancePreviews(scope).studioEnabled;
}
