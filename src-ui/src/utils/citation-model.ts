/**
 * The saved form of a citation: its types, limits and validation, plus the
 * draft anchor's id and label. Kept apart from selectors and sending
 * (`citations.ts`) because the draft store reads it at startup.
 */

export const CITATION_VERSION = 2;
export const MAX_CITATION_TEXT_CHARS = 4096;
export const MAX_CITATION_COMMENT_CHARS = 2000;
export const MAX_DRAFT_CITATIONS = 16;
export const CITATION_CONTEXT_CHARS = 32;
const MAX_ID_CHARS = 1024;
const MAX_LABEL_CHARS = 40;

/** What was cited: a finished answer, any other chat message, or a tool's output. */
export type CitationSource = 'answer' | 'message' | 'tool';

export interface TextQuoteSelector {
  /** The selected text as it read on screen (outer whitespace trimmed). */
  text: string;
  /** Up to 32 characters before it, whitespace collapsed. */
  prefix: string;
  /** Up to 32 characters after it, whitespace collapsed. */
  suffix: string;
  /** Offset of `text` in the whitespace-collapsed rendered message. A hint. */
  start: number;
}

/** A citation saved in a draft. Quotation is context, never a grant. */
export interface SavedCitation extends TextQuoteSelector {
  version: typeof CITATION_VERSION;
  kind: 'citation';
  /** Matches the anchor token in the draft text. */
  id: string;
  /** The Station the cited message belongs to. Never sent to the model. */
  origin: string;
  source: CitationSource;
  sessionId: string;
  turnId?: string;
  messageId: string;
  /** The tool call whose output was cited (`source: 'tool'`). */
  toolCallId?: string;
  /** Server hash of the answer when it was cited (`source: 'answer'`). */
  revision?: string;
  comment?: string;
}

/** One citation as a sent message carries it. */
export interface SentCitation {
  id: number;
  source: CitationSource;
  sessionId: string;
  turnId?: string;
  messageId: string;
  toolCallId?: string;
  revision?: string;
  text: string;
  before: string;
  after: string;
  start: number;
  comment?: string;
}

export const CITATION_SOURCES: readonly CitationSource[] = [
  'answer',
  'message',
  'tool',
];

export function boundedId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_CHARS
  );
}

export function optionalBoundedId(value: unknown): boolean {
  return value === undefined || boundedId(value);
}

export function boundedContext(value: unknown): value is string {
  return typeof value === 'string' && value.length <= CITATION_CONTEXT_CHARS;
}

export function validOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function validComment(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= MAX_CITATION_COMMENT_CHARS)
  );
}

function validOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function parseSavedCitation(value: unknown): SavedCitation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== CITATION_VERSION ||
    row.kind !== 'citation' ||
    typeof row.id !== 'string' ||
    !/^[a-z0-9]{6,32}$/u.test(row.id) ||
    !validOrigin(row.origin) ||
    !CITATION_SOURCES.includes(row.source as CitationSource) ||
    !boundedId(row.sessionId) ||
    !boundedId(row.messageId) ||
    !optionalBoundedId(row.turnId) ||
    !optionalBoundedId(row.toolCallId) ||
    (row.revision !== undefined &&
      (typeof row.revision !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(row.revision))) ||
    typeof row.text !== 'string' ||
    !row.text.trim() ||
    row.text.length > MAX_CITATION_TEXT_CHARS ||
    !boundedContext(row.prefix) ||
    !boundedContext(row.suffix) ||
    !validOffset(row.start) ||
    !validComment(row.comment)
  )
    return null;
  return {
    version: CITATION_VERSION,
    kind: 'citation',
    id: row.id,
    origin: row.origin,
    source: row.source as CitationSource,
    sessionId: row.sessionId,
    ...(row.turnId !== undefined ? { turnId: row.turnId as string } : {}),
    messageId: row.messageId,
    ...(row.toolCallId !== undefined
      ? { toolCallId: row.toolCallId as string }
      : {}),
    ...(row.revision !== undefined ? { revision: row.revision as string } : {}),
    text: row.text,
    prefix: row.prefix,
    suffix: row.suffix,
    start: row.start,
    ...(row.comment !== undefined ? { comment: row.comment as string } : {}),
  };
}

/** A fresh anchor id for a citation in a draft. */
export function newCitationId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => (byte % 36).toString(36)).join('');
}

export function truncateGraphemeSafe(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = max;
  const code = value.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${value.slice(0, end).trimEnd()}…`;
}

/**
 * The short label an anchor shows in the draft: the cited words, collapsed
 * to one line. Labels are unique in a draft, because the composer maps
 * edited display text back to tokens by label.
 */
export function citationLabel(
  text: string,
  taken: ReadonlySet<string>,
): string {
  const base =
    truncateGraphemeSafe(
      text
        .replace(/[[\]|\\]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim(),
      MAX_LABEL_CHARS,
    ) || 'quote';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
}
