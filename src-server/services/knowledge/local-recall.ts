import type {
  KitRecord,
  KnowledgeStoreProvider,
  KnowledgeStoreRoot,
} from '@kontourai/station-contracts/knowledge-store';

export function isCurrentKnowledgeRecord(record: KitRecord) {
  if (record.status === 'retired') return false;
  const expiry =
    record.expires_at !== undefined
      ? Date.parse(record.expires_at)
      : record.ttl_seconds !== undefined
        ? Date.parse(record.created_at) + record.ttl_seconds * 1000
        : Infinity;
  return expiry > Date.now();
}

function match(record: KitRecord, phrase: string, terms: string[]) {
  if (!isCurrentKnowledgeRecord(record)) return;
  const title = record.title.toLowerCase();
  const body = record.body.toLowerCase();
  const exact = [record.id, ...(record.aliases ?? [])].some(
    (value) => value.toLowerCase() === phrase,
  );
  const hits = terms.filter(
    (term) => title.includes(term) || body.includes(term),
  );
  if (!exact && hits.length === 0) return;
  const score = exact
    ? 5
    : title === phrase
      ? 4
      : title.includes(phrase)
        ? 3
        : body.includes(phrase)
          ? 2
          : hits.length / terms.length;
  const anchor = body.includes(phrase)
    ? phrase
    : hits.find((term) => body.includes(term));
  const start = anchor ? Math.max(0, body.indexOf(anchor) - 100) : 0;
  return {
    recordId: record.id,
    title: record.title,
    category: record.category,
    excerpt: record.body.slice(start, start + 500),
    score,
  };
}

export async function localRecall(
  store: KnowledgeStoreProvider,
  roots: KnowledgeStoreRoot[],
  query: string,
  topK: number,
  signal: AbortSignal,
) {
  const phrase = query.trim().toLowerCase();
  const terms = [...new Set(phrase.split(/\s+/))].slice(0, 16);
  const matches: Array<
    NonNullable<ReturnType<typeof match>> & { rootId: string }
  > = [];
  const skippedRoots: string[] = [];
  let remaining = 1000;
  let scanLimitReached = false;
  for (const root of roots) {
    if (
      !['kit-default-store', 'kit-obsidian-store'].includes(root.adapterId) ||
      root.readPolicy
    ) {
      skippedRoots.push(root.id);
      continue;
    }
    if (!store.withRootRevision)
      throw new Error('Cannot verify the selected store.');
    signal.throwIfAborted();
    await store.withRootRevision(root, async (adapter) => {
      signal.throwIfAborted();
      if (!adapter.readRecordBatch) {
        skippedRoots.push(root.id);
        return;
      }
      const batch = await adapter.readRecordBatch(remaining);
      signal.throwIfAborted();
      remaining -= batch.examined;
      scanLimitReached = batch.hasMore;
      for (const record of batch.records) {
        const result = match(record, phrase, terms);
        if (result) matches.push({ ...result, rootId: root.id });
      }
    });
    if (scanLimitReached) break;
  }
  signal.throwIfAborted();
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      a.rootId.localeCompare(b.rootId) ||
      a.recordId.localeCompare(b.recordId),
  );
  return {
    data: matches.slice(0, topK),
    index: {
      mode: 'local',
      skippedRoots,
      scanLimitReached,
      staleRoots: [],
      staleRecords: 0,
    },
  };
}
