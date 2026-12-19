import type { OrchestrationQuoteSource } from '@kontourai/station-contracts/orchestration';
import {
  citationLabel,
  newCitationId,
  parseSavedCitation,
  type SavedCitation,
  type SentCitation,
  sentCitationBlock,
  sentCitationFromSaved,
  sentCitationLink,
} from './citations';
import { StationUiError } from './StationUiError';

/** Terminal output and patch comments a draft can hold; citations count apart. */
export const MAX_DRAFT_QUOTES = 3;
export const MAX_QUOTE_CHARS = 4096;
/** Terminal output is longer than an answer excerpt; it is sent as a literal block. */
export const MAX_TERMINAL_QUOTE_CHARS = 32 * 1024;
const PREFIX = '#station-quote=';

export interface SavedAnswerQuote {
  version: 1;
  origin: string;
  sessionId: string;
  turnId: string;
  messageId: string;
  revision: string;
  excerpt: string;
}

/**
 * Terminal output the person added to the draft ("Add to chat", #3994). It
 * names the directory the shell was in; it is context, not a source link.
 */
export interface SavedTerminalQuote {
  version: 1;
  kind: 'terminal';
  /** The Station the terminal ran on. */
  origin: string;
  /** Absent when the host could not tell the shell's directory. */
  cwd?: string;
  excerpt: string;
}

/** What a draft can quote: part of an answer, or terminal output. */
export interface SavedPatchCommentQuote {
  version: 1;
  kind: 'patch-comment';
  origin: string;
  label: string;
  excerpt: string;
}

export type DraftQuote =
  | SavedAnswerQuote
  | SavedTerminalQuote
  | SavedPatchCommentQuote
  | SavedCitation;

export function isCitation(quote: DraftQuote): quote is SavedCitation {
  return 'kind' in quote && quote.kind === 'citation';
}

/** A draft attachment that is not a citation: terminal output or a patch comment. */
export function isAttachedQuote(
  quote: DraftQuote,
): quote is SavedTerminalQuote | SavedPatchCommentQuote {
  return 'kind' in quote && quote.kind !== 'citation';
}

/**
 * A quote saved before citations (#station-quote, v1) as a citation. It has
 * no context: it is found again only while its text is unique.
 */
export function citationFromLegacyQuote(
  quote: SavedAnswerQuote,
): SavedCitation {
  return {
    version: 2,
    kind: 'citation',
    id: newCitationId(),
    origin: quote.origin,
    source: 'answer',
    sessionId: quote.sessionId,
    turnId: quote.turnId,
    messageId: quote.messageId,
    revision: quote.revision,
    text: quote.excerpt,
    prefix: '',
    suffix: '',
    start: 0,
  };
}

export function parseDraftQuote(value: unknown): DraftQuote | null {
  if (
    value &&
    typeof value === 'object' &&
    'kind' in value &&
    value.kind === 'citation'
  )
    return parseSavedCitation(value);
  if (
    value &&
    typeof value === 'object' &&
    'kind' in value &&
    (value.kind === 'terminal' || value.kind === 'patch-comment')
  ) {
    const row = value as Record<string, unknown>;
    if (
      row.version !== 1 ||
      typeof row.origin !== 'string' ||
      row.origin.length > 2048 ||
      typeof row.excerpt !== 'string' ||
      !row.excerpt.trim() ||
      row.excerpt.length > MAX_TERMINAL_QUOTE_CHARS
    )
      return null;
    const { origin, excerpt, cwd, label } = row;
    const literal = { version: 1 as const, origin, excerpt };
    if (value.kind === 'patch-comment')
      return typeof label === 'string' && label.length <= 4096
        ? { ...literal, kind: value.kind, label }
        : null;
    if (cwd === undefined) return { ...literal, kind: value.kind };
    return typeof cwd === 'string' && cwd && cwd.length <= 4096
      ? { ...literal, kind: value.kind, cwd }
      : null;
  }
  return parseSavedAnswerQuote(value);
}

/** Quotation is the user's saved context, never a grant or a verification claim. */
export function parseSavedAnswerQuote(value: unknown): SavedAnswerQuote | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== 1 ||
    typeof row.origin !== 'string' ||
    row.origin.length > 2048 ||
    !['sessionId', 'turnId', 'messageId'].every(
      (key) =>
        typeof row[key] === 'string' &&
        (row[key] as string).length > 0 &&
        (row[key] as string).length <= 1024,
    ) ||
    typeof row.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.revision) ||
    typeof row.excerpt !== 'string' ||
    !row.excerpt.trim() ||
    row.excerpt.length > MAX_QUOTE_CHARS
  )
    return null;
  try {
    const url = new URL(row.origin);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
  } catch {
    return null;
  }
  return {
    version: 1,
    origin: row.origin,
    sessionId: row.sessionId as string,
    turnId: row.turnId as string,
    messageId: row.messageId as string,
    revision: row.revision,
    excerpt: row.excerpt,
  };
}

export function quoteHref(quote: SavedAnswerQuote): string {
  const href = PREFIX + encodeURIComponent(JSON.stringify(quote));
  if (href.length > 48_000)
    throw new Error(
      'This quote is too large to retain its source link. Select a shorter excerpt.',
    );
  return href;
}
export function quoteFromHref(
  href: string | undefined,
): SavedAnswerQuote | null {
  if (!href?.startsWith(PREFIX) || href.length > 48_000) return null;
  try {
    return parseSavedAnswerQuote(
      JSON.parse(decodeURIComponent(href.slice(PREFIX.length))),
    );
  } catch {
    return null;
  }
}
export function quoteMatchesSource(
  quote: SavedAnswerQuote,
  source: OrchestrationQuoteSource,
): boolean {
  return (
    quote.sessionId === source.sessionId &&
    quote.turnId === source.turnId &&
    quote.messageId === source.messageId &&
    quote.revision === source.revision
  );
}
/** A fence longer than any backtick run in `text`, so the text stays literal. */
function literalFence(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((match) => match[0].length),
  );
  return '`'.repeat(Math.max(3, longest + 1));
}

const CITATION_ANCHOR = /@\[q:([^\]|]{1,400})\|([a-z0-9]{6,32})\]/gu;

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

/** The citation ids anchored in a draft's text, in order. */
export function citationAnchorIds(text: string): string[] {
  return [...text.matchAll(CITATION_ANCHOR)].map((match) => match[2]);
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

/** Citations a draft keeps, anchored or not (an undo can bring an anchor back). */
const MAX_STORED_CITATIONS = 32;

/**
 * A draft's quotes within their limits: the first three terminal outputs or
 * patch comments, and up to 32 citations. Citations the draft's text still
 * anchors are kept first; unanchored ones (removed chips an undo could
 * bring back) give way oldest first.
 */
export function boundDraftQuotes(
  quotes: readonly DraftQuote[],
  text?: string,
): DraftQuote[] {
  const attached = new Set<DraftQuote>(
    quotes.filter((quote) => !isCitation(quote)).slice(0, MAX_DRAFT_QUOTES),
  );
  const anchored = new Set(text === undefined ? [] : citationAnchorIds(text));
  const all = quotes.filter(isCitation);
  const kept = all.filter((citation) => anchored.has(citation.id));
  const spare = all.filter((citation) => !anchored.has(citation.id));
  const citations = new Set<DraftQuote>([
    ...kept,
    ...spare.slice(
      Math.max(0, spare.length - (MAX_STORED_CITATIONS - kept.length)),
    ),
  ]);
  return quotes.filter((quote) => attached.has(quote) || citations.has(quote));
}

/**
 * A draft saved before citations: each v1 answer quote becomes a citation
 * whose anchor is appended to the text, so it keeps its place in the reply.
 */
export function migrateLegacyDraftQuotes(
  text: string,
  quotes: readonly DraftQuote[],
): { text: string; quotes: DraftQuote[] } {
  if (!quotes.some((quote) => !('kind' in quote)))
    return { text, quotes: [...quotes] };
  let migratedText = text;
  const taken = new Set<string>();
  const migrated = quotes.map((quote) => {
    if ('kind' in quote) return quote;
    const citation = citationFromLegacyQuote(quote);
    const label = citationLabel(citation.text, taken);
    taken.add(label);
    migratedText = `${migratedText}${migratedText && !/\s$/u.test(migratedText) ? ' ' : ''}@[q:${label}|${citation.id}] `;
    return citation;
  });
  return { text: migratedText, quotes: migrated };
}

/**
 * A draft's quotes as one comparable key: two drafts hold the same quotes
 * when their keys match. Used to tell whether a retried handoff still owns
 * the composer's draft.
 */
export function draftQuoteKeys(quotes: readonly DraftQuote[]): string {
  return JSON.stringify(quotes);
}
