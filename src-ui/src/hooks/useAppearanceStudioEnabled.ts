import type { ApiRequestScope } from '@kontourai/station-sdk/client';

/**
 * Appearance controls follow the Station and signed-in authority that owns
 * the view. The Appearance studio graduated on 2026-12-21, so it is on for
 * the current authority.
 */
export function useAppearancePreviews(
  scope: (ApiRequestScope & { isCurrent(): boolean }) | null | undefined,
) {
  return { studioEnabled: !!scope && scope.isCurrent() };
}

export function useAppearanceStudioEnabled(
  scope: (ApiRequestScope & { isCurrent(): boolean }) | null | undefined,
) {
  return useAppearancePreviews(scope).studioEnabled;
}
