import type { AttentionSourceUnavailable } from '@kontourai/station-sdk';

export function unavailableSourcesNotice(
  sources: readonly AttentionSourceUnavailable[],
): string {
  const detail = sources
    .map((entry) =>
      entry.projectSlug
        ? `${entry.projectSlug} (${entry.reason})`
        : entry.reason,
    )
    .join(', ');
  return `Some work needing you could not be read, so this list may be incomplete: ${detail}.`;
}

export function UnavailableAttentionSources({
  sources,
}: {
  sources: readonly AttentionSourceUnavailable[];
}) {
  return sources.length ? (
    <p className="inbox-source-notice" role="alert">
      {unavailableSourcesNotice(sources)}
    </p>
  ) : null;
}
