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

function build(texts: string[]) {
  const words = new Map<string, number[]>();
  const stems = new Map<string, string>();
  let count = 0;
  for (const [row, body] of texts.entries()) {
    for (const match of body.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
      if (++count > maxWords) return;
      const token = match[0].toLowerCase();
      let key = stems.get(token);
      if (!key) {
        key = termKey(token);
        if (stems.size < maxKeys) stems.set(token, key);
      }
      let offsets = words.get(key);
      if (!offsets) {
        if (words.size >= maxKeys) return;
        offsets = [];
        words.set(key, offsets);
      }
      offsets.push(row * stride + match.index);
    }
  }
  return words;
}

type Snapshot = {
  bodies: string[];
  lower: string[];
  words: ReturnType<typeof build>;
  headings: string[];
  metadata: ReturnType<typeof build>;
};

// Keep only the most recent large, single-source search. A disconnect can
// collect its adapter and snapshot even if no further searches arrive.
let snapshots = new WeakMap<KnowledgeStoreAdapter, Snapshot>();

function indexFor(adapter: KnowledgeStoreAdapter, records: KitRecord[]) {
  const previous = snapshots.get(adapter);
  if (
    previous &&
    records.length === previous.bodies.length &&
    records.every(
      ({ body }, i) =>
        body === previous.bodies[i] &&
        recallHeading(records[i]) === previous.headings[i],
    )
  )
    return previous;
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
  const snapshot = {
    bodies,
    headings,
    lower: bodies.map((text) => text.toLowerCase()),
    words: build(bodies),
    metadata: build(headings),
  };
  snapshots.set(adapter, snapshot);
  return snapshot;
}

export function recallPostings(
  adapter: KnowledgeStoreAdapter,
  records: KitRecord[],
  query: ReturnType<typeof recallQuery>,
) {
  // Compound tickets and mixed scripts have different boundary rules.
  if (
    records.length < 64 ||
    !query.pattern ||
    query.references.length ||
    query.tickets.length ||
    query.mixedScript ||
    query.phrase.includes('i\u0307')
  )
    return;
  const snapshot = indexFor(adapter, records);
  if (!snapshot?.words || !snapshot.metadata) return;
  // Very frequent words are cheaper to scan with the passage scorer's
  // early exit than to materialize and sort across the entire corpus.
  let frequency = 0;
  for (const key of query.terms)
    frequency += snapshot.words.get(key)?.length ?? 0;
  if (frequency > Math.max(10000, records.length * 32)) return;
  type Position = { key: string; index: number };
  // A literal phrase must include every complete interior word. Only its
  // endpoints can be substrings of larger words in the original document.
  const interior = new Set<string>();
  for (const word of query.phrase.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (!word.index || word.index + word[0].length === query.phrase.length)
      continue;
    const key = termKey(word[0]);
    if (query.terms.includes(key)) interior.add(key);
  }
  const rows = snapshot.lower.map(() => ({
    literal: -1,
    occurrences: [] as Position[],
    heading: [] as Position[],
  }));
  for (const key of query.terms) {
    for (const offset of snapshot.words.get(key) ?? [])
      rows[Math.floor(offset / stride)].occurrences.push({
        key,
        index: offset % stride,
      });
    for (const offset of snapshot.metadata.get(key) ?? [])
      rows[Math.floor(offset / stride)].heading.push({
        key,
        index: offset % stride,
      });
  }
  const byPosition = (a: Position, b: Position) => a.index - b.index;
  return (row: number) => {
    const value = rows[row];
    if (value.occurrences.length >= interior.size)
      value.literal = snapshot.lower[row].indexOf(query.phrase);
    if (value.occurrences.length > 1) value.occurrences.sort(byPosition);
    if (value.heading.length > 1) value.heading.sort(byPosition);
    return value;
  };
}
