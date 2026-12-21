import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';

/**
 * Whether this Station serves a feature that graduated from a Feature
 * Preview. It does once its catalog answers, unless the catalog still lists
 * that preview as off: a Station from before the graduation refuses the
 * feature's requests while its preview is off.
 */
export function useGraduatedFeature(previewId: string): boolean {
  const { data } = useFeaturePreviewsQuery();
  return (
    data !== undefined &&
    !data.some((preview) => preview.id === previewId && !preview.enabled)
  );
}
