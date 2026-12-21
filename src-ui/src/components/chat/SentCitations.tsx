import type { SentCitation } from '../../utils/citations';
import { CitationExcerpt } from './CitationExcerpt';
import { useOpenCitationSource } from './citation-navigation';

/**
 * The passages a sent reply cited, as cards: the quote in context and the
 * person's comment. Opening one shows its source with the words
 * highlighted. Not itself citable.
 */
export function SentCitations({
  citations,
}: {
  citations: readonly SentCitation[];
}) {
  const openSource = useOpenCitationSource();
  return (
    <ol className="sent-citations" aria-label="Quoted" data-citation-skip="">
      {citations.map((citation) => (
        <li key={citation.id}>
          <button
            type="button"
            className="sent-citation"
            data-sent-citation={citation.id}
            aria-label={`Quote ${citation.id}: ${citation.text.slice(0, 120)}. Go to source`}
            onClick={() =>
              openSource({
                source: citation.source,
                sessionId: citation.sessionId,
                messageId: citation.messageId,
                ...(citation.turnId ? { turnId: citation.turnId } : {}),
                ...(citation.toolCallId
                  ? { toolCallId: citation.toolCallId }
                  : {}),
                selector: {
                  text: citation.text,
                  prefix: citation.before,
                  suffix: citation.after,
                  start: citation.start,
                },
              })
            }
          >
            <span className="sent-citation__number" aria-hidden="true">
              {citation.id}
            </span>
            <CitationExcerpt citation={citation} clamp />
          </button>
          {citation.comment && (
            <p className="sent-citation__comment">{citation.comment}</p>
          )}
        </li>
      ))}
    </ol>
  );
}
