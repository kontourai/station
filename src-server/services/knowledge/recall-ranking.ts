import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';

const questionWords = new Set(
  (
    'a an and for from how in it me of on our please show the to we what when where which who why with ' +
    'i my his her they their them your s ' +
    'am are be been being did do does had has have is was were ' +
    'can could may might must shall should will would'
  ).split(' '),
);

// Fold simple English plurals only. Keep IDs, version numbers and other
// scripts intact, and count both spellings as one term in a passage.
function termKey(word: string) {
  return /^[a-z]{3,}s$/.test(word) && !/(ss|us|is|as)$/.test(word)
    ? word.slice(0, -1)
    : word;
}

export function recallQuery(text: string) {
  const phrase = text.trim().toLowerCase();
  const words: string[] =
    phrase.match(
      /(?<![\p{L}\p{M}\p{N}])[a-z][a-z0-9]*-\d+(?![\p{L}\p{M}\p{N}])|[\p{L}\p{M}\p{N}]+/gu,
    ) ?? [];
  const order = words.find((word) =>
    /^(latest|newest|earliest|oldest)$/.test(word),
  );
  const subject = words.filter(
    (word) => word !== order && !questionWords.has(word),
  );
  const unique = [...new Set((subject.length ? subject : words).map(termKey))];
  // Keep all ticket constraints, including those after a long question.
  // Missing a required token beyond the cap withholds the record.
  const tickets = unique.filter((term) => term.includes('-'));
  const terms = [
    ...tickets,
    ...unique.filter((term) => !term.includes('-')),
  ].slice(0, 16);
  const variants = terms.map((term) =>
    /^[a-z]{3,}$/.test(term) && termKey(`${term}s`) === term
      ? `${term}s?`
      : term,
  );
  // Terms contain letters, marks, numbers and the hyphen in a ticket.
  // Keep INC-12 distinct from QA-12 and INC-123 in both rankings.
  const pattern = terms.length
    ? new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}])(?:${variants.join('|')})(?![\\p{L}\\p{M}\\p{N}])`,
        'giu',
      )
    : null;
  return {
    phrase,
    terms,
    pattern,
    tickets,
    numbers: terms.filter((word) => /^\d+$/.test(word)),
    order,
    asksForMeasure: /\bhow (?:much longer|long|far|often)\b/.test(phrase),
  };
}

type RecallQuery = ReturnType<typeof recallQuery>;

// Quote the passage containing the most distinct terms. A term appearing in
// the heading or introduction should not bury a complete answer much later.
function passage(text: string, query: RecallQuery) {
  const seen = new Set<string>();
  const recent = new Map<string, number>();
  let anchor = 0;
  let ticketAnchor: number | undefined;
  let coverage = 0;
  let width = Infinity;
  let repeats = 0;
  if (query.pattern) {
    for (const match of text.matchAll(query.pattern)) {
      const word = termKey(match[0].toLowerCase());
      if (word.includes('-')) ticketAnchor ??= match.index;
      if (seen.has(word)) repeats++;
      seen.add(word);
      recent.set(word, match.index);
      for (const [term, offset] of recent)
        if (offset < match.index - 360) recent.delete(term);
      if (recent.size < coverage) continue;
      const start = Math.min(...recent.values());
      const span = match.index - start;
      if (recent.size > coverage || span < width) {
        anchor = start;
        width = span;
        coverage = recent.size;
        if (coverage === query.terms.length) break;
      }
    }
  }
  return { seen, anchor, ticketAnchor, coverage, width, repeats };
}

// A second term can be written as two words, for example "back up"
// instead of "backup". Check only otherwise weak candidates and require
// a whole adjoining word pair, not a substring across arbitrary text.
function hasSplitTerm(text: string, terms: string[], seen: Set<string>) {
  const missing = new Set(
    terms.filter((term) => term.length >= 5 && !seen.has(term)),
  );
  if (!missing.size) return false;
  let previous = '';
  for (const word of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const current = word[0].toLowerCase();
    if (previous && missing.has(previous + current)) return true;
    previous = current;
  }
  return false;
}

// A nearby duration or distance is a second signal for questions that
// paraphrase the rest of the note. Keep this inside the cited passage.
const measure =
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|miles?|kilometers?|meters?|km|mi|feet|yards?)\b/i;

function match(record: KitRecord, query: RecallQuery) {
  const { phrase } = query;
  const names = [record.id, ...(record.aliases ?? [])];
  const exact = names.some((name) => name.toLowerCase() === phrase);
  const title = record.title.toLowerCase();
  const heading = passage(
    [
      title,
      ...(query.tickets.length ? names : (record.aliases ?? [])),
      ...(record.tags ?? []),
    ].join(' '),
    query,
  );
  const body = passage(record.body, query);
  const seen = new Set([...heading.seen, ...body.seen]);
  const literal = record.body.toLowerCase().indexOf(phrase);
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
  // Preserve literal phrases (including scripts without word separators).
  if (!exact && literal < 0 && !title.includes(phrase)) {
    if (!seen.size) return;
    if (
      !query.tickets.length &&
      query.terms.length >= 3 &&
      seen.size === 1 &&
      !heading.seen.size &&
      !measured &&
      !hasSplitTerm(record.body, query.terms, seen)
    )
      return;
  }

  const score = exact
    ? 5
    : title === phrase
      ? 4
      : title.includes(phrase)
        ? 3
        : literal >= 0
          ? 2
          : (seen.size +
              (measured && query.terms.length >= 3 ? 1 : 0) +
              0.25 * heading.coverage +
              0.25 * body.coverage +
              // Among partial matches, prefer nearby terms and limit the
              // benefit from repetition to less than one heading match.
              0.1 / (1 + body.width) +
              0.1 * (body.repeats / (1 + body.repeats))) /
            query.terms.length;
  const start = Math.max(
    0,
    Math.min(
      record.body.length - 500,
      (body.ticketAnchor ?? (literal >= 0 ? literal : body.anchor)) - 70,
    ),
  );
  return {
    recordId: record.id,
    title: record.title,
    category: record.category,
    excerpt: record.body.slice(start, start + 500),
    score,
  };
}

/** A vector neighbor cannot answer for another ticket. Require the
 * reference in the current heading or the actual excerpt being returned. */
export function matchesRecallTickets(
  query: RecallQuery,
  record: KitRecord,
  excerpt: string,
) {
  if (!query.tickets.length) return true;
  const metadata = [
    record.id,
    record.title,
    ...(record.aliases ?? []),
    ...(record.tags ?? []),
  ];
  const seen = passage([...metadata, excerpt].join(' '), query).seen;
  return query.tickets.every((ticket) => seen.has(ticket));
}

function timePreference(record: KitRecord, order: RecallQuery['order']) {
  if (order === 'latest' || order === 'newest')
    return Date.parse(record.updated_at);
  if (order === 'earliest' || order === 'oldest')
    return -Date.parse(record.created_at);
  return 0;
}

export function rankRootRecords(
  rootId: string,
  records: KitRecord[],
  query: RecallQuery,
) {
  const matches = [];
  // A link may break a tie between current matches within this root. Never
  // follow it to another registration or read an extra record to resolve it.
  const cited = new Set<string>();
  for (const record of records) {
    const result = match(record, query);
    if (!result) continue;
    for (const link of record.links ?? [])
      if (link.target_id !== record.id) cited.add(link.target_id);
    matches.push({
      hit: { ...result, rootId },
      time: timePreference(record, query.order),
    });
  }
  return matches.map((candidate) => ({
    ...candidate,
    cited: cited.has(candidate.hit.recordId),
  }));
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
