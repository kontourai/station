/**
 * One ranking rule for the composer's menus and the lists that search the
 * same catalogs (slash commands, `@` file suggestions, the `/model` picker,
 * skills). A result's place comes from how well the query matches, never from
 * where its source happened to list it, so the best match is always first.
 *
 * Tiers, best first:
 *   0 exact            the whole name is the query
 *   1 prefix           the name starts with the query
 *   2 word boundary    a word inside the name starts with the query
 *   3 contains         the query appears anywhere in the name
 *   4 fuzzy            the query's characters appear in order, starting at a word
 *   5 description      a word in the description starts with the query
 *   6 description text the description contains a query of 3+ characters
 *
 * Aliases rank as names. Descriptions only ever add results below every name
 * match. Ties fall back to the earlier match, the shorter text, the label in
 * code-unit order and finally the input order, so equal input gives equal
 * output.
 */

export type SearchFieldKind = 'name' | 'alias' | 'description';

export interface SearchField {
  text: string | null | undefined;
  kind: SearchFieldKind;
  /** Allow in-order character matches. Defaults to true for names and aliases. */
  fuzzy?: boolean;
}

export const SEARCH_TIER = {
  exact: 0,
  prefix: 1,
  wordBoundary: 2,
  contains: 3,
  fuzzy: 4,
  description: 5,
  descriptionContains: 6,
} as const;

/** Shorter queries match a description only at a word start. */
const MIN_DESCRIPTION_CONTAINS = 3;

export interface SearchMatch {
  tier: number;
  /** Where the match starts (fuzzy: how far it spreads). Lower is better. */
  position: number;
  /** Length of the matched field's text. Shorter is better. */
  length: number;
}

const FIELD_RANK: Record<SearchFieldKind, number> = {
  name: 0,
  alias: 1,
  description: 2,
};

/** Longer texts are not fuzzy-scanned: the result would be noise anyway. */
const MAX_FUZZY_TEXT = 512;

function isWordChar(character: string): boolean {
  return /[\p{L}\p{N}]/u.test(character);
}

function isWordStart(text: string, index: number): boolean {
  if (index <= 0) return true;
  const previous = text[index - 1];
  const current = text[index];
  if (!isWordChar(previous)) return true;
  // camelCase and PascalCase humps: `ChatInputArea` has words at C, I and A.
  return (
    previous === previous.toLowerCase() &&
    previous !== previous.toUpperCase() &&
    current === current.toUpperCase() &&
    current !== current.toLowerCase()
  );
}

function wordBoundaryIndex(
  text: string,
  lower: string,
  needle: string,
  from: number,
): number {
  let index = lower.indexOf(needle, from);
  while (index !== -1) {
    if (isWordStart(text, index)) return index;
    index = lower.indexOf(needle, index + 1);
  }
  return -1;
}

/** The tightest in-order span of `needle` in `lower` that starts at a word. */
function fuzzySpan(text: string, lower: string, needle: string): number {
  if (needle.length < 2 || lower.length > MAX_FUZZY_TEXT) return -1;
  let best = -1;
  for (let start = 0; start < lower.length; start++) {
    if (lower[start] !== needle[0] || !isWordStart(text, start)) continue;
    let cursor = start + 1;
    let matched = 1;
    while (cursor < lower.length && matched < needle.length) {
      if (lower[cursor] === needle[matched]) matched++;
      cursor++;
    }
    if (matched < needle.length) break;
    const span = cursor - start;
    if (best === -1 || span < best) best = span;
  }
  return best;
}

/** How one field matches an already lower-cased, trimmed query, or null. */
export function matchField(
  field: SearchField,
  needle: string,
): SearchMatch | null {
  const text = field.text;
  if (!text || !needle) return null;
  const lower = text.toLowerCase();
  const length = text.length;
  if (field.kind === 'description') {
    const index = wordBoundaryIndex(text, lower, needle, 0);
    if (index !== -1)
      return { tier: SEARCH_TIER.description, position: index, length };
    const contains =
      needle.length >= MIN_DESCRIPTION_CONTAINS ? lower.indexOf(needle) : -1;
    return contains === -1
      ? null
      : { tier: SEARCH_TIER.descriptionContains, position: contains, length };
  }
  if (lower === needle) return { tier: SEARCH_TIER.exact, position: 0, length };
  if (lower.startsWith(needle))
    return { tier: SEARCH_TIER.prefix, position: 0, length };
  const boundary = wordBoundaryIndex(text, lower, needle, 1);
  if (boundary !== -1)
    return { tier: SEARCH_TIER.wordBoundary, position: boundary, length };
  const contains = lower.indexOf(needle);
  if (contains !== -1)
    return { tier: SEARCH_TIER.contains, position: contains, length };
  if (field.fuzzy === false) return null;
  const span = fuzzySpan(text, lower, needle);
  return span === -1
    ? null
    : { tier: SEARCH_TIER.fuzzy, position: span, length };
}

interface RankedEntry<T> {
  item: T;
  index: number;
  label: string;
  match: SearchMatch;
  fieldRank: number;
}

function compareMatches<T>(a: RankedEntry<T>, b: RankedEntry<T>): number {
  return (
    compareFieldMatches(a, b) ||
    (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) ||
    a.index - b.index
  );
}

function compareFieldMatches(
  a: { match: SearchMatch; fieldRank: number },
  b: { match: SearchMatch; fieldRank: number },
): number {
  return (
    a.match.tier - b.match.tier ||
    a.fieldRank - b.fieldRank ||
    a.match.position - b.match.position ||
    a.match.length - b.match.length
  );
}

/** The best match among an item's fields, or null when none matches. */
export function bestFieldMatch(
  fields: readonly SearchField[],
  needle: string,
): { match: SearchMatch; fieldRank: number } | null {
  let best: { match: SearchMatch; fieldRank: number } | null = null;
  for (const field of fields) {
    const match = matchField(field, needle);
    if (!match) continue;
    const candidate = { match, fieldRank: FIELD_RANK[field.kind] };
    if (!best || compareFieldMatches(candidate, best) < 0) best = candidate;
  }
  return best;
}

/**
 * The items that match `query`, best first. An empty query keeps every item in
 * its input order.
 */
export function rankSearchResults<T>(
  items: readonly T[],
  query: string,
  fields: (item: T) => readonly SearchField[],
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  const ranked: RankedEntry<T>[] = [];
  items.forEach((item, index) => {
    const itemFields = fields(item);
    const best = bestFieldMatch(itemFields, needle);
    if (!best) return;
    const label = (
      itemFields.find((field) => field.kind === 'name')?.text ?? ''
    ).toLowerCase();
    ranked.push({ item, index, label, ...best });
  });
  return ranked.sort(compareMatches).map((entry) => entry.item);
}
