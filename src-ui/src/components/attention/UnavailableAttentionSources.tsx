import type { AttentionSourceUnavailable } from '@kontourai/station-sdk';
import { ErrorState } from '../state';

function unavailableSourcesNotice(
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

/** Requests that could not be read, so the list beside it may miss some. */
export function UnavailableAttentionSources({
  sources,
  onRetry,
}: {
  sources: readonly AttentionSourceUnavailable[];
  onRetry: () => void;
}) {
  if (!sources.length) return null;
  return (
    <ErrorState
      variant="compact"
      title="Some requests are unavailable"
      description={unavailableSourcesNotice(sources)}
      onRetry={onRetry}
    />
  );
}
