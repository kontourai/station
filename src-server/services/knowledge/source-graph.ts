import {
  type KitRecord,
  type KnowledgeStoreAdapter,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import { folderLinks } from './folder-links.js';
import { isCurrentKnowledgeRecord } from './local-recall.js';

// Dense 1,000-note folders can contain nearly a million directed links. Stop
// resolving on the first excess edge, without materializing the rest.
const edgeLimit = 5_000;

/** One bounded, authorized source. Never traverse an edge to read another record. */
export async function sourceGraph(
  adapter: Pick<KnowledgeStoreAdapter, 'readRecordBatch'>,
  adapterId: string,
  signal: AbortSignal,
) {
  const batch = await adapter.readRecordBatch?.(1000, signal);
  if (!batch) throw new Error('Source cannot provide a bounded graph.');
  signal.throwIfAborted();
  const partial =
    batch.hasMore ||
    !!batch.incomplete ||
    batch.examined > batch.records.length;
  const records = batch.records.filter(isCurrentKnowledgeRecord);
  const nodes = records.map(
    ({ id, title, type, category, provenance, updated_at }) => ({
      id,
      title,
      type,
      category,
      agent: provenance.agent,
      updatedAt: updated_at,
    }),
  );
  const candidates =
    adapterId === MARKDOWN_FOLDER_ADAPTER_ID
      ? folderLinks(records, !partial)
      : kitLinks(records);
  const edges: {
    source: string;
    target: string;
    kind: string;
    label?: string;
  }[] = [];
  for (const edge of candidates) {
    if (edges.length === edgeLimit)
      return { nodes, edges, partial: true, edgesTruncated: true };
    edges.push(edge);
  }
  return { nodes, edges, partial };
}

function* kitLinks(records: readonly KitRecord[]) {
  const ids = new Set(records.map((record) => record.id));
  for (const record of records) {
    const source = record.id;
    const sources = new Set<string>();
    for (const { target_id: target, kind, label } of record.links ?? []) {
      if (target === source || !ids.has(target)) continue;
      if (kind === 'source') {
        if (sources.has(target)) continue;
        sources.add(target);
      }
      yield { source, target, kind, label };
    }
    // A related link to the same record does not convey creation provenance.
    const provenance = record.provenance.source_ids;
    if (!Array.isArray(provenance)) continue;
    for (const target of provenance) {
      if (target === source || sources.has(target) || !ids.has(target))
        continue;
      sources.add(target);
      yield { source, target, kind: 'source' };
    }
  }
}
