import type {
  KitRecord,
  KnowledgeStoreAdapter,
} from '@kontourai/station-contracts/knowledge-store';
import { recallHeading, type recallQuery, termKey } from './recall-ranking.js';

// Each offset identifies a row and a character in the original body. Preserve
// original offsets even when Unicode lowercasing changes the word length.
const stride = 65536;
const maxCharacters = 2 * 1024 * 1024;
const maxWords = 300000;
const maxKeys = 50000;

type WordIndex = {
  words: Map<string, number[]>;
  rows: number;
  count: number;
};

// Spread large body indexes over successive authorized searches. Complete
// each started row and keep the word and key limits across the entire index.
// An unfinished index never restricts which rows are searched.
function build(
  texts: string[],
  lower?: string[],
  previous?: WordIndex,
): WordIndex | undefined {
  const words = previous?.words ?? new Map<string, number[]>();
  // Repeated tokens can append directly to the stem's shared posting list.
  const tokens = new Map<string, number[]>();
  const ascii = /[a-z0-9]+/g;
  const unicode = /[\p{L}\p{M}\p{N}]+/gu;
  let count = previous?.count ?? 0;
  let remaining = lower ? 512 * 1024 : Infinity;
  let row = previous?.rows ?? 0;
  for (; row < texts.length && remaining > 0; row++) {
    const body = texts[row];
    remaining -= body.length;
    // Lowercasing ASCII preserves offsets. Keep the original text for
    // Unicode, where even the number of code units can change.
    const simple = lower && !/[\u0080-\uffff]/.test(body);
    const pattern = simple ? ascii : unicode;
    const source = simple ? lower[row] : body;
    for (
      let match = pattern.exec(source);
      match;
      match = pattern.exec(source)
    ) {
      if (++count > maxWords) return;
      const token = match[0];
      let offsets = tokens.get(token);
      if (!offsets) {
        const key = termKey(token.toLowerCase());
        offsets = words.get(key);
        if (!offsets) {
          if (words.size >= maxKeys) return;
          offsets = [];
          words.set(key, offsets);
        }
        if (tokens.size < maxKeys) tokens.set(token, offsets);
      }
      offsets.push(row * stride + match.index);
    }
  }
  return { words, rows: row, count };
}

type Snapshot = {
  bodies: string[];
  lower: string[];
  bodyIndex?: WordIndex;
  headings: string[];
  headingIndex?: WordIndex;
};

// Keep only the most recent large, single-source search. A disconnect can
// collect its adapter and snapshot even if no further searches arrive.
let snapshots = new WeakMap<KnowledgeStoreAdapter, Snapshot>();

function indexFor(
  adapter: KnowledgeStoreAdapter,
  records: KitRecord[],
  buildIfMissing: boolean,
) {
  const previous = snapshots.get(adapter);
  if (
    previous &&
    records.length === previous.bodies.length &&
    records.every(
      ({ body }, i) =>
        body === previous.bodies[i] &&
        recallHeading(records[i]) === previous.headings[i],
    )
  ) {
    if (
      buildIfMissing &&
      previous.headingIndex &&
      previous.bodyIndex &&
      previous.bodyIndex.rows < records.length
    )
      previous.bodyIndex = build(
        previous.bodies,
        previous.lower,
        previous.bodyIndex,
      );
    return previous;
  }
  if (!buildIfMissing) return;
  snapshots = new WeakMap();
  const bodies: string[] = [];
  const headings: string[] = [];
  let total = 0;
  for (const record of records) {
    const heading = recallHeading(record);
    total += record.body.length + heading.length;
    if (
      record.body.length > stride ||
      heading.length > stride ||
      total > maxCharacters
    )
      return;
    bodies.push(record.body);
    headings.push(heading);
  }
  const lower = bodies.map((text) => text.toLowerCase());
  const snapshot = {
    bodies,
    headings,
    lower,
    bodyIndex: build(bodies, lower),
    headingIndex: build(headings),
  };
  snapshots.set(adapter, snapshot);
  return snapshot;
}

type Position = { key: string; index: number };
const empty = {
  literal: -1,
  occurrences: [] as Position[],
  heading: [] as Position[],
};

function collectPositions(
  words: Map<string, number[]>,
  terms: string[],
  size: number,
) {
  const rows = new Array<Position[]>(size);
  for (const key of terms) {
    const offsets = words.get(key);
    if (!offsets) continue;
    for (const offset of offsets) {
      const row = Math.floor(offset / stride);
      rows[row] ??= [];
      rows[row].push({ key, index: offset % stride });
    }
  }
  return rows;
}

// Each term's offsets are already in document order. Only rows that
// matched more than one term need to interleave their posting lists.
function orderPositions(positions: Position[]) {
  if (
    positions.length > 1 &&
    positions[0].key !== positions[positions.length - 1].key
  )
    positions.sort((a, b) => a.index - b.index);
}

export function recallPostings(
  adapter: KnowledgeStoreAdapter,
  records: KitRecord[],
  query: ReturnType<typeof recallQuery>,
) {
  // Mixed scripts and references have different boundary rules.
  if (
    records.length < 64 ||
    !query.pattern ||
    query.references.length ||
    query.mixedScript ||
    query.phrase.includes('i\u0307')
  )
    return;
  const snapshot = indexFor(adapter, records, !query.tickets.length);
  if (!snapshot?.bodyIndex || !snapshot.headingIndex) return;
  // Ticket matches need the full boundary and citation checks, including
  // record IDs. A missing literal rules out a row cheaply on a warm search.
  // Leave possible matches to the scanner, as with a cold ticket search.
  const [ticket] = query.tickets;
  if (ticket)
    return (row: number) =>
      snapshot.lower[row].includes(ticket) ||
      snapshot.headings[row].toLowerCase().includes(ticket) ||
      records[row].id.toLowerCase().includes(ticket)
        ? undefined
        : empty;
  // Very frequent words are cheaper to scan with the passage scorer's
  // early exit than to materialize and sort across the entire corpus.
  let frequency = 0;
  for (const key of query.terms)
    frequency += snapshot.bodyIndex.words.get(key)?.length ?? 0;
  if (frequency > Math.max(10000, records.length * 32)) return;
  // A literal phrase must include every complete interior word. Only its
  // endpoints can be substrings of larger words in the original document.
  const interior = new Set<string>();
  for (const word of query.phrase.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (!word.index || word.index + word[0].length === query.phrase.length)
      continue;
    const key = termKey(word[0]);
    if (query.terms.includes(key)) interior.add(key);
  }
  const bodies = collectPositions(
    snapshot.bodyIndex.words,
    query.terms,
    records.length,
  );
  const headings = collectPositions(
    snapshot.headingIndex.words,
    query.terms,
    records.length,
  );

  const ready = snapshot.bodyIndex.rows;
  return (row: number) => {
    // Fall through to the direct scanner for the rest of the batch.
    if (row >= ready) return;
    const occurrences = bodies[row] ?? empty.occurrences;
    const heading = headings[row] ?? empty.heading;
    const literal =
      occurrences.length >= interior.size
        ? snapshot.lower[row].indexOf(query.phrase)
        : -1;
    if (literal < 0 && !occurrences.length && !heading.length) return empty;
    orderPositions(occurrences);
    orderPositions(heading);
    return { literal, occurrences, heading };
  };
}
