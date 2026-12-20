/**
 * The text a reply sends: citation anchors expanded to `[quote N]` links
 * with one `<station_citations>` block, then terminal output and patch
 * comments. Loaded with the send path, not at startup.
 */
import {
  CITATION_ANCHOR,
  type DraftQuote,
  isCitation,
  quoteHref,
} from './answer-quotes';
import type { SavedCitation, SentCitation } from './citation-model';
import {
  sentCitationBlock,
  sentCitationFromSaved,
  sentCitationLink,
} from './citations';
import { StationUiError } from './StationUiError';

/** A fence longer than any backtick run in `text`, so the text stays literal. */
function literalFence(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((match) => match[0].length),
  );
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * Replaces each citation anchor in `text` with a numbered `[quote N]` link
 * and returns the citations in order of first appearance. The same anchor
 * twice shares one number. Throws when an anchor's citation is missing
 * (text pasted from another draft): the person removes it and cites again.
 */
export function expandCitationAnchors(
  text: string,
  quotes: readonly DraftQuote[],
): { text: string; citations: SentCitation[]; used: SavedCitation[] } {
  const saved = new Map(
    quotes.filter(isCitation).map((citation) => [citation.id, citation]),
  );
  const numbers = new Map<string, number>();
  const citations: SentCitation[] = [];
  const used: SavedCitation[] = [];
  const expanded = text.replace(
    CITATION_ANCHOR,
    (_match, _label, id: string) => {
      const citation = saved.get(id);
      if (!citation)
        throw new StationUiError(
          'A quote in this reply lost its source. Remove it and cite the text again.',
        );
      let number = numbers.get(id);
      if (number === undefined) {
        number = numbers.size + 1;
        numbers.set(id, number);
        citations.push(sentCitationFromSaved(citation, number));
        used.push(citation);
      }
      return sentCitationLink(number);
    },
  );
  return { text: expanded, citations, used };
}

export function composeQuotedReply(
  text: string,
  quotes: readonly DraftQuote[],
): string {
  if (!quotes.length && !text.includes('@[q:')) return text;
  const cited = expandCitationAnchors(text, quotes);
  // Escape markdown metacharacters: a copied excerpt cannot create a live image,
  // instruction link or HTML element when the user's reply renders later.
  const escaped = (value: string) =>
    value.replace(/[\\`*_{}[\]()<>!#|]/g, '\\$&');
  return [
    cited.text,
    ...quotes.map((quote) => {
      if (isCitation(quote)) return '';
      if ('kind' in quote) {
        if (quote.kind === 'patch-comment') return quote.excerpt;
        const fence = literalFence(quote.excerpt);
        return [
          quote.cwd
            ? `Terminal output (working directory: ${JSON.stringify(quote.cwd)}):`
            : 'Terminal output:',
          fence,
          quote.excerpt,
          fence,
        ].join('\n');
      }
      return `[Quoted answer](${quoteHref(quote)})\n\n${escaped(quote.excerpt)
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')}`;
    }),
    sentCitationBlock(cited.citations),
  ]
    .filter(Boolean)
    .join('\n\n');
}
