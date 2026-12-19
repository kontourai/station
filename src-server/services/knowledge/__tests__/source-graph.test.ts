import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';
import { expect, test } from 'vitest';
import { sourceGraph } from '../source-graph.js';

function record(id: string): KitRecord {
  return {
    id,
    title: `${id}.md`,
    body: '',
    type: 'raw',
    category: 'notes',
    provenance: { agent: 'test' },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function graph(records: KitRecord[], adapterId: string) {
  return sourceGraph(
    {
      readRecordBatch: async () => ({
        records,
        examined: records.length,
        hasMore: false,
      }),
    },
    adapterId,
    new AbortController().signal,
  );
}

test('keeps provenance alongside related links and preserves an explicit source label once', async () => {
  const summary = record('summary');
  summary.links = [
    { target_id: 'a', kind: 'related' },
    { target_id: 'b', kind: 'source', label: 'Brief' },
  ];
  summary.provenance.source_ids = ['a', 'a', 'b', 'missing', 'summary'];
  const result = await graph(
    [summary, record('a'), record('b')],
    'kit-default-store',
  );
  expect(result.edges).toEqual([
    { source: 'summary', target: 'a', kind: 'related' },
    { source: 'summary', target: 'b', kind: 'source', label: 'Brief' },
    { source: 'summary', target: 'a', kind: 'source' },
  ]);
});

test.each(['markdown-folder', 'kit-default-store'])(
  '%s stops resolving links only when a valid edge exceeds the budget',
  async (adapterId) => {
    const targets = Array.from({ length: 50 }, (_, i) => record(`target-${i}`));
    const sources = Array.from({ length: 100 }, (_, i) =>
      record(`source-${i}`),
    );
    const folder = adapterId === 'markdown-folder';
    for (const source of sources) {
      if (folder) source.body = targets.map(({ id }) => `[[${id}]]`).join(' ');
      else
        source.links = targets.map(({ id }) => ({
          target_id: id,
          kind: 'related',
        }));
    }
    const records = [...sources, ...targets];
    const full = await graph(records, adapterId);
    expect(full.edges).toHaveLength(5_000);
    expect(full.partial).toBe(false);
    expect(full.edgesTruncated).toBeUndefined();

    if (folder) targets[0].body = '[[source-0]]';
    else targets[0].provenance.source_ids = ['source-0'];
    // A post-processing slice would still read this record's outgoing links.
    Object.defineProperty(targets[1], folder ? 'body' : 'links', {
      get() {
        throw new Error('Read beyond the edge budget');
      },
    });
    const limited = await graph(records, adapterId);
    expect(limited.nodes).toHaveLength(records.length);
    expect(limited.edges).toHaveLength(5_000);
    expect(limited).toMatchObject({ partial: true, edgesTruncated: true });
  },
);
