/**
 * Whether a Station serves a feature that graduated from a Feature Preview,
 * from that Station's preview catalog. It does once the catalog answers,
 * unless the catalog still lists that preview as off: a Station from before
 * the graduation refuses the feature's requests while its preview is off.
 */
export function graduatedOn(
  previews: readonly { id: string; enabled: boolean }[] | undefined,
  previewId: string,
): boolean {
  return (
    previews !== undefined &&
    !previews.some((preview) => preview.id === previewId && !preview.enabled)
  );
}
