/**
 * The cited words with a little of their surroundings, the cited part
 * marked. Context is trimmed to whole words so it reads as a sentence.
 */
export function CitationExcerpt({
  citation,
  clamp = false,
}: {
  citation: {
    text: string;
    prefix?: string;
    suffix?: string;
    before?: string;
    after?: string;
  };
  clamp?: boolean;
}) {
  const rawBefore = citation.prefix ?? citation.before ?? '';
  const rawAfter = citation.suffix ?? citation.after ?? '';
  // Context shorter than its 32-character window reached the message's edge.
  const before =
    rawBefore.length >= 32 ? `…${trimToWord(rawBefore, 'start')}` : rawBefore;
  const after =
    rawAfter.length >= 32 ? `${trimToWord(rawAfter, 'end')}…` : rawAfter;
  return (
    <blockquote
      className={`citation-excerpt${clamp ? ' citation-excerpt--clamped' : ''}`}
    >
      {before && <span className="citation-excerpt__context">{before}</span>}
      <mark>{citation.text}</mark>
      {after && <span className="citation-excerpt__context">{after}</span>}
    </blockquote>
  );
}

function trimToWord(value: string, from: 'start' | 'end'): string {
  if (!value) return '';
  if (from === 'start') {
    const space = value.indexOf(' ');
    return space > 0 && space < value.length - 1 ? value.slice(space) : value;
  }
  const space = value.lastIndexOf(' ');
  return space > 0 ? value.slice(0, space) : value;
}
