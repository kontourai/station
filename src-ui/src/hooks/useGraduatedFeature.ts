/**
 * Whether a Station serves a feature only some hosts serve (for example only
 * personal Stations), from that Station's preview catalog: the entry must be
 * listed and on. A host that does not serve the feature leaves the entry out,
 * so a missing entry, or a catalog that has not answered, means not served.
 * A feature every host serves needs no read at all.
 */
export function servedOn(
  previews: readonly { id: string; enabled: boolean }[] | undefined,
  previewId: string,
): boolean {
  return (
    previews?.some((preview) => preview.id === previewId && preview.enabled) ===
    true
  );
}
