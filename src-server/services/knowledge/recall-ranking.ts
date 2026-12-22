import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';
import {
  asksForSpecificUnit,
  clockConstraint,
  hasPrice,
  questionEvidence,
} from './recall-precision.js';

const questionWords = new Set(
  (
    'a an and for from how in it me of on our please show the to we what when where which who why with ' +
    'i my his her they their them your s by at this that these those there as or than about into its ' +
    'am are be been being did do does had has have is was were ' +
    'can could may might must shall should will would'
  ).split(' '),
);

const eastAsian =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

// Expand only English words. Preserve names with digits, identifiers and
// other scripts as typed. A token contributes once per passage for coverage.
export function termKey(word: string) {
  if (!/^[a-z]{4,}$/.test(word)) return word;
  if (/^[a-z]{2,}ies$/.test(word)) return `${word.slice(0, -3)}y`;
  const singular = /(ss|us|is|as)$/.test(word) ? word : word.replace(/s$/, '');
  // Match related verbs and nouns (e.g. deploy/deployment and
  // escalate/escalation), but avoid stripping short roots like "ring".
  return singular.replace(
    /^([a-z]{4,}?)(?:ing|ed|e|ion|ive|ation|ate|ative|ance|ence|al|ly|ity|ic|ment|able|ness)$/,
    '$1',
  );
}

function variant(term: string) {
  if (!/^[a-z]{3,}$/.test(term)) return term;
  // A prefix finds candidates. Only the whole word's termKey decides a
  // match, so "deploy" cannot pull in "deployableXYZ" or "deploy42".
  const suffix = term.length === 3 ? 's?' : '[a-z]*';
  return term.endsWith('y')
    ? `(?:${term}${suffix}|${term.slice(0, -1)}ies)`
    : term + suffix;
}

function queryTerms(phrase: string) {
  // ASCII contains no East Asian scripts or combining marks. Keep ticket
  // boundaries identical without loading Unicode property tables.
  if (!/[\u0080-\uffff]/.test(phrase))
    return (
      phrase.match(/(?<![a-z0-9])[a-z][a-z0-9]*-\d+(?![a-z0-9])|[a-z0-9]+/g) ??
      []
    );
  const separated = phrase.replace(
    new RegExp(`${eastAsian.source}+`, 'gu'),
    ' $& ',
  );
  const words =
    separated.match(
      /(?<![\p{L}\p{M}\p{N}])[a-z][a-z0-9]*-\d+(?![\p{L}\p{M}\p{N}])|[\p{L}\p{M}\p{N}]+/gu,
    ) ?? [];
  // Overlapping pairs let a partial question find words in unspaced text.
  return words.flatMap((word) => {
    if (!eastAsian.test(word)) return word;
    const chars = Array.from(word);
    if (chars.length === 1) return word;
    return chars.slice(1).map((ch, i) => chars[i] + ch);
  });
}

export function recallQuery(text: string) {
  const phrase = text.trim().toLowerCase();
  const all = queryTerms(phrase);
  const order = all.find((word) =>
    /^(latest|newest|earliest|oldest)$/.test(word),
  );
  const subject = all.filter(
    (word) => word !== order && !questionWords.has(word),
  );
  // A question about who performs an action can use the job title in a note.
  const actor = /^who ([a-z]{4,}?)e?s\b/.exec(phrase)?.[1];
  if (actor) subject.push(`${actor}er`);
  const unique = [...new Set((subject.length ? subject : all).map(termKey))];
  const tickets = unique.filter((term) => term.includes('-'));
  const terms = [
    ...tickets,
    ...unique.filter((term) => !term.includes('-')),
  ].slice(0, 16);
  // Dotted names, filenames and versions are single references. Matching
  // their components independently can cite an unrelated event or release.
  const references = [
    ...new Set(
      phrase.match(
        /#\d+|[\p{Script=Latin}\p{M}\d]+(?:[._][\p{Script=Latin}\p{M}\d]+)+|\b[rv]\d+\b/gu,
      ) ?? [],
    ),
  ]
    .filter(
      (key) =>
        key.startsWith('#') ||
        /^[rv]\d+$/.test(key) ||
        /^v?\d+\.\d+\.\d+$|^v\d+\.\d+$/.test(key) ||
        (key.length >= 5 && /\p{L}/u.test(key)),
    )
    .map((key) => {
      const boundary = '[\\p{Script=Latin}\\p{M}\\p{N}_]';
      const start = key.startsWith('#') ? '' : `(?<!${boundary})`;
      return new RegExp(
        `${start}${key.replaceAll('.', '\\.')}(?!${boundary}|\\.${boundary})`,
        'iu',
      );
    });
  const pairs = terms.filter((t) => eastAsian.test(t));
  const words = terms.filter((t) => !eastAsian.test(t)).map(variant);
  const patterns = [];
  const boundary = eastAsian.test(phrase)
    ? '[\\p{Script=Latin}\\p{M}\\p{N}]'
    : '[\\p{L}\\p{M}\\p{N}]';
  if (words.length)
    patterns.push(`(?<!${boundary})(?:${words.join('|')})(?!${boundary})`);
  if (pairs.length) patterns.push(`(?=(${pairs.join('|')}))`);
  const evidence = questionEvidence(phrase);
  const question = /[?\uff1f]$/.test(phrase);
  // A descriptive ratio can be written out in words in the source. A
  // trailing period alone must never relax an ordinary numeric lookup.
  const ratio =
    phrase.endsWith('.') &&
    terms.length > 4 &&
    /\d(?:%|\/\d|,\d{3}\b)/.test(phrase);
  const shortLookup = terms.length <= 6 && !ratio;
  const clock = question ? clockConstraint(phrase) : undefined;
  // Multiword names may be abbreviated. For a requested value, at least
  // one named term should identify whose price, date, etc. we found.
  const acronyms = new Set(
    text.match(/\b[A-Z]{3,}\b/g)?.map((word) => termKey(word.toLowerCase())),
  );
  const names =
    question && /^(?:what|who|which|where|when|why|how)\b/.test(phrase)
      ? [...text.trim().matchAll(/\b[A-Z][a-zA-Z]{2,}\b/g)]
          .filter(
            (word) =>
              word.index > 0 &&
              /[a-z]/.test(word[0]) &&
              terms.includes(termKey(word[0].toLowerCase())),
          )
          .map((word) => word[0].replace(/(?<![siau])s$/, 's?'))
      : [];
  const subjectPattern =
    (names.length === 1 || (names.length > 1 && evidence)) &&
    terms.length > 1 &&
    !tickets.length &&
    !references.length
      ? new RegExp(
          `(?<![\\p{L}\\p{M}\\p{N}])(?:${names.join('|')})(?![\\p{L}\\p{M}\\p{N}])`,
          'iu',
        )
      : undefined;
  // A letter or alphanumeric unit label can distinguish otherwise identical
  // devices or locations. An omitted label is fine, a conflicting one isn't.
  const label = /\b([a-zA-Z]{3,}) ([A-HJ-Z]|\d+[a-zA-Z])\b/.exec(text);
  const itemLabel =
    label && !questionWords.has(label[1].toLowerCase()) && question
      ? {
          any: new RegExp(`\\b${label[1]} (?:[a-z]|\\d+[a-z])\\b`, 'i'),
          expected: new RegExp(`\\b${label[0]}\\b`, 'i'),
        }
      : undefined;
  // A shared verb alone cannot identify what someone booked, bought or requested.
  const action =
    question &&
    /\b(?:did|do|does|can|could|will|would|should|may) (?:i|we|you|they|he|she) ([a-z]+)\b/.exec(
      phrase,
    )?.[1];
  const attribute =
    /^what(?:'s| is) (?:the )?(?:[a-z-]+ ){0,4}([a-z]+) (?:of|for|at)\b/.exec(
      phrase,
    )?.[1];

  return {
    phrase,
    mixedScript: eastAsian.test(phrase),
    subjectPattern,
    itemLabel,
    acronyms,
    clock,
    terms,
    tickets,
    references,
    action: action && termKey(action),
    attribute: question && attribute && termKey(attribute),
    pattern: patterns.length ? new RegExp(patterns.join('|'), 'giu') : null,
    // Numbers in short lookups, questions and explicit # references are
    // constraints. A longer passage may describe the same fact differently.
    numbers: terms.filter(
      (word) =>
        /^\d+$/.test(word) &&
        !clock?.numbers.includes(word) &&
        (shortLookup || phrase.includes(`#${word}`) || question),
    ),
    order,
    question,
    comparesPrices:
      question &&
      /\b(?:cheaper|cheapest|expensive|prices?|quotes?)\b/.test(phrase),
    evidence,
    asksForPrice: evidence === hasPrice,
    asksForMeasure: /\bhow (?:much longer|long|far|often)\b/.test(phrase),
  };
}

type RecallQuery = ReturnType<typeof recallQuery>;

type Occurrence = { key: string; index: number };
type IndexedBody = {
  literal: number;
  occurrences: Occurrence[];
  heading: Occurrence[];
};

function* occurrences(text: string, query: RecallQuery) {
  if (!query.pattern) return;
  for (const match of text.matchAll(query.pattern)) {
    const key = termKey((match[0] || match[1]).toLowerCase());
    if (query.terms.includes(key)) yield { key, index: match.index };
  }
}

// An indexed miss has no occurrences. Share its read-only result across
// rows instead of allocating two maps for every unmatched heading.
const noCounts: ReadonlyMap<string, number> = new Map();
const emptyPassage = {
  counts: noCounts,
  anchor: 0,
  ticketAnchor: undefined,
  coverage: 0,
  width: Infinity,
};

// Track distinct nearby terms for the citation, but count occurrences
// throughout the record for relevance. Pair matches overlap by one character.
function passage(text: string, query: RecallQuery, indexed?: Occurrence[]) {
  if (indexed?.length === 0) return emptyPassage;
  const counts = new Map<string, number>();
  if (indexed?.length === 1) {
    const { key, index: anchor } = indexed[0];
    counts.set(key, 1);
    const ticketAnchor = key.includes('-') ? anchor : undefined;
    return { counts, anchor, ticketAnchor, coverage: 1, width: 0 };
  }
  const recent = new Map<string, number>();
  let anchor = 0;
  let ticketAnchor: number | undefined;
  let coverage = 0;
  let width = Infinity;
  for (const { key, index } of indexed ?? occurrences(text, query)) {
    if (key.includes('-')) ticketAnchor ??= index;
    counts.set(key, Math.min(8, (counts.get(key) ?? 0) + 1));
    recent.set(key, index);
    for (const [term, start] of recent)
      if (start < index - 360) recent.delete(term);
    if (
      coverage === query.terms.length &&
      counts.get(key) === 8 &&
      [...counts.values()].every((n) => n >= 8)
    )
      break;
    if (recent.size < coverage) continue;
    let start = index;
    for (const position of recent.values()) start = Math.min(start, position);
    const span = index - start;
    if (recent.size > coverage || span < width) {
      anchor = start;
      width = span;
      coverage = recent.size;
    }
  }
  return { counts, anchor, ticketAnchor, coverage, width };
}

// A second term can be written as two words, for example "back up"
// instead of "backup". Check only otherwise weak candidates and require
// a whole adjoining word pair, not a substring across arbitrary text.
function hasSplitTerm(text: string, terms: string[], seen: Set<string>) {
  const missing = new Set(
    terms.filter((term) => term.length >= 5 && !seen.has(term)),
  );
  if (!missing.size) return false;
  // Stemming only changes endings. Skip full normalization of a pair
  // unless the first two letters could belong to a missing term.
  const prefixes = new Set(Array.from(missing, (term) => term.slice(0, 2)));
  const words = text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  for (let i = 1; i < words.length; i++) {
    const previous = words[i - 1].toLowerCase();
    const prefix =
      previous.length > 1
        ? previous.slice(0, 2)
        : previous + words[i].toLowerCase().slice(0, 1);
    if (
      prefixes.has(prefix) &&
      missing.has(termKey(previous + words[i].toLowerCase()))
    )
      return true;
  }
  return false;
}

// A nearby duration or distance is a second signal for questions that
// paraphrase the rest of the note. Keep this inside the cited passage.
const measure =
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|miles?|kilometers?|meters?|km|mi|feet|yards?)\b/i;

export function recallHeading(record: KitRecord, includeId = false) {
  const title = record.title.toLowerCase();
  if (!includeId && !record.aliases?.length && !record.tags?.length)
    return title;
  return [
    title,
    ...(includeId ? [record.id] : []),
    ...(record.aliases ?? []),
    ...(record.tags ?? []),
  ].join(' ');
}

function match(record: KitRecord, query: RecallQuery, indexed?: IndexedBody) {
  const { phrase } = query;
  const exact =
    record.id.toLowerCase() === phrase ||
    record.aliases?.some((name) => name.toLowerCase() === phrase);
  const title = record.title.toLowerCase();
  const metadata = indexed
    ? ''
    : recallHeading(
        record,
        !!(query.tickets.length || query.references.length),
      );
  const lower = indexed ? '' : record.body.toLowerCase();
  if (
    !exact &&
    query.tickets.some(
      (ticket) =>
        !lower.includes(ticket) && !metadata.toLowerCase().includes(ticket),
    )
  )
    return;
  const literal = indexed?.literal ?? lower.indexOf(phrase);
  // With postings most records don't need passage scoring. A literal phrase
  // can still match a substring, and headings are outside the body index.
  const needsTerms =
    !exact &&
    literal < 0 &&
    !title.includes(phrase) &&
    !query.references.length;

  if (
    needsTerms &&
    indexed &&
    !indexed.heading.length &&
    !indexed.occurrences.length
  )
    return;
  const heading = passage(metadata, query, indexed?.heading);
  const body = passage(record.body, query, indexed?.occurrences);
  const seen = new Set(heading.counts.keys());
  for (const term of body.counts.keys()) seen.add(term);
  const measured =
    query.asksForMeasure &&
    body.coverage > 0 &&
    measure.test(
      record.body.slice(Math.max(0, body.anchor - 70), body.anchor + 70),
    );
  if (
    !exact &&
    (query.tickets.some((ticket) => !seen.has(ticket)) ||
      query.numbers.some((word) => !seen.has(word)))
  )
    return;
  if (needsTerms && !seen.size) return;
  const score = exact
    ? 5
    : title === phrase
      ? 4
      : title.includes(phrase)
        ? 3
        : literal >= 0
          ? 2
          : 0;
  const reference = query.references.find((pattern) => !pattern.test(metadata));
  const anchor =
    body.ticketAnchor ??
    reference?.exec(record.body)?.index ??
    (literal >= 0 ? literal : body.anchor);
  const start = Math.max(0, Math.min(record.body.length - 500, anchor - 70));
  const excerpt = record.body.slice(start, start + 500);
  if (!exact && !matchesRecallEvidence(query, record, excerpt)) return;
  const priced =
    (query.asksForPrice || query.comparesPrices) && hasPrice(excerpt);
  if (
    !score &&
    query.asksForPrice &&
    !query.tickets.length &&
    !query.references.length &&
    (!priced ||
      (seen.size === 1 && /^(cost|price|fee|rent)$/.test([...seen][0])))
  )
    return;
  const weak =
    !query.tickets.length &&
    !query.references.length &&
    (query.terms.length >= 3 ||
      (query.terms.length === 2 && !!query.action && seen.has(query.action))) &&
    seen.size === 1 &&
    !heading.counts.size &&
    !measured &&
    !asksForSpecificUnit(query.evidence) &&
    !(query.asksForPrice && priced);
  return {
    seen,
    heading,
    body,
    measured,
    priced,
    weak:
      weak &&
      !(
        (query.question || query.terms.length < 4) &&
        hasSplitTerm(record.body, query.terms, seen)
      ),
    hit: {
      recordId: record.id,
      title: record.title,
      category: record.category,
      excerpt,
      score,
    },
  };
}

/** Apply the same subject, value and reference constraints to direct hits
 * and vector neighbors. A ticket number cannot supply a missing value. */
export function matchesRecallEvidence(
  query: RecallQuery,
  record: KitRecord,
  excerpt: string,
) {
  if (
    query.subjectPattern &&
    !query.subjectPattern.test(excerpt) &&
    !query.subjectPattern.test(recallHeading(record, true))
  )
    return false;
  if (
    query.itemLabel?.any.test(excerpt) &&
    !query.itemLabel.expected.test(excerpt)
  )
    return false;
  if (query.clock && !query.clock.pattern.test(excerpt)) return false;
  if (query.evidence) {
    let value = excerpt;
    for (const ticket of query.tickets)
      value = value.replaceAll(new RegExp(ticket, 'gi'), ' ');
    for (const pattern of query.references)
      value = value.replaceAll(new RegExp(pattern, 'giu'), ' ');
    if (!query.evidence(value)) return false;
  }
  if (!query.tickets.length && !query.references.length) return true;
  const text = `${recallHeading(record, true)} ${excerpt}`;
  if (query.references.some((pattern) => !pattern.test(text))) return false;
  if (!query.tickets.length) return true;
  const seen = passage(text, query).counts;
  return query.tickets.every((ticket) => seen.has(ticket));
}

function timePreference(record: KitRecord, order: RecallQuery['order']) {
  if (order === 'latest' || order === 'newest')
    return Date.parse(record.updated_at);
  if (order === 'earliest' || order === 'oldest')
    return -Date.parse(record.created_at);
  return 0;
}

// Link two already relevant excerpts by an exact identifier or a named
// object in the question. Both excerpts must come from the same root.
function sharedReferences(text: string, query: RecallQuery, anchor: boolean) {
  const keys = new Set<string>();
  for (const { 0: key, 1: noun, index } of text.matchAll(
    /\b[A-Z]{2,}-\d+\b|\b[A-Z][a-z]{3,} ([a-z]{3,})\b/g,
  )) {
    if (
      !noun ||
      (query.terms.includes(termKey(noun)) &&
        (!anchor || /[a-z] $/.test(text.slice(0, index))))
    )
      keys.add(key);
  }
  return keys;
}

export function matchRootRecords(
  rootId: string,
  records: KitRecord[],
  query: RecallQuery,
  indexed?: (index: number) => IndexedBody | undefined,
) {
  const matches = [];
  const related = [];
  const references = new Set<string>();
  const allowRelated =
    query.subjectPattern &&
    !query.evidence &&
    !query.clock &&
    !query.numbers.length &&
    query.terms.length >= 3;
  const plan = allowRelated ? { ...query, subjectPattern: undefined } : query;
  // A link may break a tie between current matches within this root. Never
  // follow it to another registration or read an extra record to resolve it.
  const cited = new Set<string>();
  for (const [index, record] of records.entries()) {
    const result = match(record, plan, indexed?.(index));
    if (!result) continue;
    const candidate = {
      ...result,
      cited: false,
      length: record.body.length,
      hit: { ...result.hit, rootId },
      time: timePreference(record, query.order),
    };
    if (allowRelated && result.hit.score !== 5) {
      if (!matchesRecallEvidence(query, record, result.hit.excerpt)) {
        related.push(candidate);
        continue;
      }
      if (result.seen.size * 2 >= query.terms.length)
        for (const key of sharedReferences(result.hit.excerpt, query, true))
          references.add(key);
    }
    for (const link of record.links ?? [])
      if (link.target_id !== record.id) cited.add(link.target_id);
    matches.push(candidate);
  }
  if (references.size)
    for (const candidate of related) {
      const keys = sharedReferences(candidate.hit.excerpt, query, false);
      if (
        [...keys].some(
          (key) =>
            references.has(key) &&
            (candidate.seen.size >= 2 || !key.includes(' ')),
        )
      ) {
        candidate.weak = false;
        matches.push(candidate);
      }
    }
  if (cited.size)
    for (const candidate of matches)
      candidate.cited = cited.has(candidate.hit.recordId);
  return matches;
}

// Compare all authorized roots on one scale. Statistics live for one query
// and retain only term counts and excerpts, never another source read.
export function rankMatches(
  matches: ReturnType<typeof matchRootRecords>,
  query: RecallQuery,
  count: number,
  characters: number,
) {
  if (!matches.length) return [];
  const df = new Map<string, number>();
  for (const { seen } of matches)
    for (const term of seen) df.set(term, (df.get(term) ?? 0) + 1);
  // Apply rarity to both the document match and the query, with a softer
  // square-root factor on the query side. Common words can otherwise bury
  // a single distinctive subject in a longer description.
  const weights = new Map<string, number>();
  for (const [term, frequency] of df) {
    const idf = Math.log((count + 1) / (frequency + 0.5));
    weights.set(term, idf * Math.sqrt(idf));
  }
  // Treat one-line notes alike. A few extra words should not cancel the
  // advantage of matching a distinctive term in a short note.
  const lineLength = 80;
  const average = Math.max(lineLength, characters / count);
  return matches.filter(
    ({ seen, heading, body, measured, priced, hit, length, weak }) => {
      if (hit.score) return true;

      if (weak) {
        const [term] = seen;
        // Short lookups need more than one generic word. A rare term can
        // stand alone in a longer description or natural-language question.
        if (
          (query.evidence &&
            query.terms.length >= 4 &&
            !query.subjectPattern) ||
          term === query.action ||
          query.asksForMeasure ||
          eastAsian.test(term) ||
          (df.get(term) ?? 0) > Math.max(1, count / 10) ||
          (!query.question && query.terms.length < 4) ||
          (query.question &&
            query.terms.length <= 3 &&
            !query.acronyms.has(term) &&
            term.length < 7 &&
            term !== query.terms.at(-1))
        )
          return false;
      }
      if (
        query.attribute &&
        query.terms.includes(query.attribute) &&
        !seen.has(query.attribute) &&
        !query.tickets.length &&
        !query.references.length &&
        seen.size <= query.terms.length / 2
      )
        return false;
      // For an explicit date order, compare complete matches by time.
      // A shorter note must not outrank the requested newest or oldest one.
      if (query.order && seen.size === query.terms.length) {
        hit.score = 1;
        return true;
      }
      // BM25 with character length as a proxy for token count. Repetition
      // saturates and widely shared terms contribute less than rare ones.
      const norm =
        1.2 * (0.25 + (0.75 * Math.max(lineLength, length)) / average);
      let score = 0;
      for (const term of seen) {
        const weight = weights.get(term) ?? 0;
        const freq =
          (body.counts.get(term) ?? 0) + (heading.counts.get(term) ?? 0);
        score += (weight * freq) / (freq + norm);
      }
      if (measured || priced) score += 2;
      if (body.coverage > 1) score *= 1 + 0.3 / (1 + body.width / 24);
      if (body.coverage && body.anchor < 80) score *= 1.15;
      // Keep partial matches below the literal, title and exact-ID tiers.
      hit.score = score / (score + 1);
      return true;
    },
  );
}

/** Reciprocal rank fusion. One vote per record in each ranking, even when
 * several chunks match. Exact IDs and aliases outrank semantic neighbors. */
export function fuseRecallHits<
  T extends { rootId: string; recordId: string; score: number },
>(indexed: T[], local: T[], topK: number) {
  const hits = new Map<string, T>();
  for (const ranking of [local, indexed]) {
    const voted = new Set<string>();
    for (const hit of ranking) {
      const key = JSON.stringify([hit.rootId, hit.recordId]);
      if (voted.has(key)) continue;
      voted.add(key);
      const previous = hits.get(key);
      const exact = ranking === local && hit.score === 5;
      const score =
        (previous?.score ?? 0) + (exact ? 1 : 0) + 1 / (60 + voted.size);
      hits.set(key, { ...(previous ?? hit), score });
    }
  }
  return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, topK);
}
