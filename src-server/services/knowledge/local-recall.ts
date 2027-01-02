import {
  type KitRecord,
  type KnowledgeStoreAdapter,
  type KnowledgeStoreProvider,
  type KnowledgeStoreRoot,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import { recallPostings } from './recall-postings.js';
import {
  matchRootRecords,
  rankMatches,
  recallQuery,
} from './recall-ranking.js';

export function isCurrentKnowledgeRecord(record: KitRecord) {
  if (record.status === 'retired') return false;
  if (record.expires_at !== undefined)
    return Date.parse(record.expires_at) > Date.now();
  return (
    record.ttl_seconds === undefined ||
    Date.parse(record.created_at) + record.ttl_seconds * 1000 > Date.now()
  );
}

export function canReadDirectly(root: KnowledgeStoreRoot) {
  return (
    !root.readPolicy &&
    [
      MARKDOWN_FOLDER_ADAPTER_ID,
      'kit-default-store',
      'kit-obsidian-store',
      'conversation-store',
    ].includes(root.adapterId)
  );
}

interface RecallBatch {
  rootId: string;
  adapter: KnowledgeStoreAdapter;
  records: KitRecord[];
}

// Fold each authorized batch into rank statistics and excerpts before reading
// the next root. Keep complete bodies only for the single-source index.
function localRanking(query: string, singleSource: boolean) {
  const plan = recallQuery(query);
  const candidates: ReturnType<typeof matchRootRecords> = [];
  let count = 0;
  let characters = 0;
  function add({ rootId, adapter, records }: RecallBatch) {
    const current = records.filter(isCurrentKnowledgeRecord);
    count += current.length;
    for (const record of current) characters += record.body.length;
    const indexed =
      singleSource &&
      !records.some((record) => record.category === 'conversation')
        ? recallPostings(adapter, current, plan)
        : undefined;
    candidates.push(...matchRootRecords(rootId, current, plan, indexed));
  }
  function hits(topK: number) {
    const matches = rankMatches(candidates, plan, count, characters);
    type Match = (typeof matches)[number];
    const compare = (a: Match, b: Match) =>
      b.hit.score - a.hit.score ||
      b.time - a.time ||
      Number(b.cited) - Number(a.cited) ||
      a.hit.rootId.localeCompare(b.hit.rootId) ||
      a.hit.title.localeCompare(b.hit.title) ||
      a.hit.recordId.localeCompare(b.hit.recordId);
    if (
      plan.order ||
      !Number.isInteger(topK) ||
      topK <= 0 ||
      topK > 16 ||
      matches.length <= topK
    )
      return matches
        .sort(compare)
        .slice(0, topK)
        .map(({ hit }) => hit);
    // Large match sets usually need just a handful of results. Insert after
    // ties to keep the same stable order as a full sort.
    const best = matches.slice(0, topK).sort(compare);
    for (let i = topK; i < matches.length; i++) {
      const item = matches[i];
      if (compare(item, best[topK - 1]) >= 0) continue;
      let j = topK - 1;
      while (j > 0 && compare(item, best[j - 1]) < 0) {
        best[j] = best[j - 1];
        j--;
      }
      best[j] = item;
    }
    return best.map(({ hit }) => hit);
  }
  return { add, hits };
}

/** Offline scorer for preloaded records. Live searches always read the stores. */
export function rankLocalRecords(
  batches: RecallBatch[],
  query: string,
  topK: number,
) {
  const ranking = localRanking(query, batches.length === 1);
  for (const batch of batches) ranking.add(batch);
  return ranking.hits(topK);
}

export async function localRecall(
  store: KnowledgeStoreProvider,
  roots: KnowledgeStoreRoot[],
  query: string,
  topK: number,
  signal: AbortSignal,
) {
  const skippedRoots: string[] = [];
  const incompleteRoots: string[] = [];
  let remaining = 1000;
  let scanLimitReached = false;
  const sources = roots.filter((root) => {
    if (!canReadDirectly(root)) {
      skippedRoots.push(root.id);
      return false;
    }
    return true;
  });
  const ranking = localRanking(query, sources.length === 1);
  for (const [i, root] of sources.entries()) {
    const folder = root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID;
    if (!store.withRootRevision)
      throw new Error('Cannot verify the selected store.');
    signal.throwIfAborted();
    if (!remaining) {
      scanLimitReached = true;
      break;
    }
    // Leave a share for later sources, rolling forward unused slots.
    const limit = Math.max(1, Math.floor(remaining / (sources.length - i)));
    // Consume the batch only after its registration lease has completed. A
    // disconnected drive must not suppress matches from other readable roots.
    const batch = await store
      .withRootRevision(root, async (adapter) => {
        signal.throwIfAborted();
        const result = await adapter.readRecordBatch?.(
          limit,
          signal,
          query.trim(),
        );
        return result && { ...result, adapter, rootId: root.id };
      })
      .catch((error: unknown) => {
        if (!folder) throw error;
        return undefined;
      });
    signal.throwIfAborted();
    if (!batch) {
      skippedRoots.push(root.id);
      continue;
    }
    remaining -= batch.examined;
    // A folder can reach its own byte limit before the shared record budget.
    scanLimitReached ||= batch.hasMore;
    if (batch.incomplete) incompleteRoots.push(root.id);
    ranking.add(batch);
  }
  signal.throwIfAborted();
  return {
    data: ranking.hits(topK),
    index: {
      mode: 'local',
      skippedRoots,
      ...(incompleteRoots.length && { incompleteRoots }),
      scanLimitReached,
      staleRoots: [],
      staleRecords: 0,
    },
  };
}

/** Lexical and vector scores have different scales. Alternate ranks, starting
 * with text for a whole phrase, title, alias or ID, otherwise the index. */
export function mergeRecallHits<T extends { score: number }>(
  indexed: T[],
  local: T[],
  topK: number,
): T[] {
  const [first, second] =
    local[0]?.score >= 2 ? [local, indexed] : [indexed, local];
  const results: T[] = [];
  for (let rank = 0; rank < Math.max(first.length, second.length); rank++) {
    if (first[rank]) results.push(first[rank]);
    if (second[rank]) results.push(second[rank]);
    if (results.length >= topK) break;
  }
  return results.slice(0, topK);
}
