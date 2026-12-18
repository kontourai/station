import { EXTENSION_TRANSCRIPT_MARKER_PART_TYPE } from '@kontourai/station-shared/extension-transcript-markers';
import { StationPill, TranscriptChangeMarker } from './TranscriptChangeMarker';

/**
 * The label of a projected marker row, or undefined for any other row. Every
 * transcript surface asks this one question, so a marker never falls through
 * to a speaker row with no text in it.
 */
export function transcriptMarkerLabel(
  contentParts: ReadonlyArray<{ type: string; content?: string }> | undefined,
): string | undefined {
  return contentParts?.find(
    (part) => part.type === EXTENSION_TRANSCRIPT_MARKER_PART_TYPE,
  )?.content;
}

/**
 * station#3415: an engine fact that is not a message (a context compaction,
 * a rewind to an earlier prompt), as Station's marker row. The label comes
 * from the projection's fixed table (`extension-transcript-markers.ts`),
 * never from engine payload text.
 */
export function TranscriptMarker({
  label,
  anchorKey,
}: {
  label: string;
  anchorKey?: string;
}) {
  return (
    <TranscriptChangeMarker
      kind="event"
      // The name surfaces that list these rows already select by.
      className="transcript-marker"
      anchorKey={anchorKey}
      pill={<StationPill>{label}</StationPill>}
    />
  );
}
