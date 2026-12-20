/** Offline document retrieval. Use extracted, hash-pinned Glasgow ADI and BEIR SciFact data. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  benchmarkStation,
  withBenchmarkDirectory,
} from './knowledge-retrieval-bench.js';

type Pair = [string, string];
interface Collection {
  name: string;
  documents: Pair[];
  queries: Record<string, string>;
  pairs: Pair[];
}

const sha = (data: Buffer | string) =>
  createHash('sha256').update(data).digest('hex');

const [, , directory, mode] = process.argv;

async function lines(file: string, digest: string) {
  const data = await readFile(join(directory, file));
  assert.equal(sha(data), digest, file);
  return data.toString().trim().split(/\r?\n/);
}

async function adi(): Promise<Collection> {
  // Unwrap line breaks, retaining the first title and abstract. Ignore author fields.
  function records(rows: string[]) {
    return rows
      .join('\n')
      .split(/^\.I /m)
      .slice(1)
      .map((chunk): Pair => {
        const [id, ...fields] = chunk.trim().split(/^\.([TAW])\n/m);
        const field = (key: string) =>
          fields.includes(key)
            ? fields[fields.indexOf(key) + 1].trim().replace(/\s+/g, ' ')
            : '';
        assert(field('W'));
        return [
          id.trim(),
          (field('T') ? `# ${field('T')}\n\n` : '') + field('W'),
        ];
      });
  }
  return {
    name: 'Glasgow ADI',
    documents: records(
      await lines(
        'ADI.ALL',
        '7154f3d91194ca290e306da8803b24eef311064479ec33ab88dac7a9ecd4a3fa',
      ),
    ),
    queries: Object.fromEntries(
      records(
        await lines(
          'ADI.QRY',
          '845e2691fe54018e1ab3b8251c3b0b07e87aa5229de7b91f0c2d426ccdf92e61',
        ),
      ),
    ),
    // Each row denotes a relevant pair, including rows with zero in the last column.
    pairs: (
      await lines(
        'ADI.REL',
        '8c75a2e1f0f02011ba1e6b25893d70ddd2f5602fc9a694a2ab6781e0ec66d745',
      )
    ).map((line) => {
      const [query, doc] = line.split(/\s+/);
      return [query, doc];
    }),
  };
}

async function scifact(): Promise<Collection> {
  const docs: { _id: string; title: string; text: string }[] = (
    await lines(
      'scifact/corpus.jsonl',
      'dec31c8182f3d744c7d2c09423756fd1d17cbef75808db13ba01cc0aab4d1ac6',
    )
  ).map((line) => JSON.parse(line));
  const queries: { _id: string; text: string }[] = (
    await lines(
      'scifact/queries.jsonl',
      '8ff84a7c903f722981cd8d595c022660140c51867b27608a6d4910db86080313',
    )
  ).map((line) => JSON.parse(line));
  const pairs = (
    await lines(
      'scifact/qrels/test.tsv',
      '0864bb985e0ca2367ba217977e72004d549054b2b06666ed9d4825ac7c21284c',
    )
  )
    .slice(1)
    .map((line): Pair => {
      const [query, doc, grade] = line.split('\t');
      assert.equal(grade, '1');
      return [query, doc];
    });
  // Keep all 283 positive papers and the first 617 distractors by SHA-256(ID).
  // The reduced corpus fits the scan budget. Scores are not full BEIR scores.
  const chosen = new Set(pairs.map(([, d]) => d));
  const tests = new Set(pairs.map(([q]) => q));
  const extras = docs
    .filter((d) => !chosen.has(d._id))
    .map((d) => [sha(d._id), d._id])
    .sort()
    .slice(0, 617);
  for (const [, id] of extras) chosen.add(id);
  return {
    name: 'BEIR SciFact-900',
    documents: docs
      .filter((d) => chosen.has(d._id))
      .map((d) => [d._id, `# ${d.title}\n\n${d.text}`]),
    queries: Object.fromEntries(
      queries.filter((q) => tests.has(q._id)).map((q) => [q._id, q.text]),
    ),
    pairs,
  };
}

interface Run {
  name: string;
  corpusSha256: string;
  rows: { id: string; query: string; hits: string[]; ms: number }[];
}

function station(
  { name, documents, queries }: Collection,
  ids: string[],
  preloaded: boolean,
) {
  return withBenchmarkDirectory(async (dir) => {
    const { rows, engine } = await benchmarkStation(
      dir,
      {
        documents: Object.fromEntries(
          documents.map(([id, body]) => [`${id}.md`, body]),
        ),
        cases: ids.map((id) => [null, queries[id], null]),
      },
      preloaded,
    );
    return {
      engine,
      name,
      corpusSha256: sha(JSON.stringify(documents)),
      rows: rows.map(({ query, hits, ms }, i) => ({
        id: ids[i],
        query,
        ms,
        hits: hits.map((hit) => hit.title.replace(/\.md$/, '')),
      })),
    };
  });
}

// Both engines submit ranked IDs. Public judgments concern documents, not passages.
export async function scorePublicRetrieval(
  set: Collection,
  input: 'local' | 'preloaded' | { engine: string; run: Run } = 'local',
) {
  const { name, documents, queries, pairs } = set;
  const expected = new Map<string, Set<string>>();
  for (const [query, doc] of pairs) {
    const wanted = expected.get(query) ?? new Set<string>();
    expected.set(query, wanted.add(doc));
  }
  const ids = [...expected.keys()];
  const { engine, rows, ...source } =
    typeof input === 'string'
      ? await station(set, ids, input === 'preloaded')
      : { ...input.run, engine: input.engine };
  assert(typeof engine === 'string' && engine.trim(), 'Missing engine');
  assert.equal(source.name, name);
  assert.equal(source.corpusSha256, sha(JSON.stringify(documents)));
  assert(
    Array.isArray(rows) && rows.length === ids.length,
    'Incomplete query set',
  );
  const known = new Map(documents);
  const dcg = (ranks: number[]) =>
    ranks.reduce((sum, k) => sum + 1 / Math.log2(k + 1), 0);
  const scores = rows.map(({ id, query, hits, ms }, i) => {
    assert(id === ids[i] && query === queries[id], 'Unexpected query');
    assert(Number.isFinite(ms) && ms >= 0, 'Invalid query timing');
    assert(
      Array.isArray(hits) &&
        hits.length <= 5 &&
        new Set(hits).size === hits.length &&
        hits.every((doc) => known.has(doc)),
      'Invalid document IDs',
    );
    const wanted = expected.get(id);
    assert(wanted?.size);
    const ranks = hits.flatMap((doc, k) => (wanted.has(doc) ? [k + 1] : []));
    return {
      ranks,
      recall: ranks.length / wanted.size,
      ndcg: dcg(ranks) / dcg([1, 2, 3, 4, 5].slice(0, wanted.size)),
    };
  });
  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const percentile = (q: number) =>
    +times[Math.ceil(rows.length * q) - 1].toFixed(2);
  const avg = (metric: (row: (typeof scores)[number]) => number) =>
    +(scores.reduce((sum, r) => sum + metric(r), 0) / scores.length).toFixed(5);
  return {
    engine,
    name,
    documents: documents.length,
    queries: rows.length,
    judgedRelevant: pairs.length,
    rank1: scores.filter((r) => r.ranks[0] === 1).length,
    hit5: scores.filter((r) => r.ranks.length).length,
    empty: rows.filter((r) => !r.hits.length).length,
    found: scores.reduce((sum, r) => sum + r.ranks.length, 0),
    recall5: avg((r) => r.recall),
    mrr5: avg((r) => (r.ranks.length ? 1 / r.ranks[0] : 0)),
    ndcg5: avg((r) => r.ndcg),
    firstQueryMs: +rows[0].ms.toFixed(2),
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    corpusSha256: source.corpusSha256,
  };
}

if (import.meta.main) {
  if (!directory || process.argv.length > 4)
    throw new Error(
      'Expected <extracted-data-directory> [--export | --preloaded | external-results.json]',
    );
  const sets = [await adi(), await scifact()];
  for (const [i, { documents, queries, pairs }] of sets.entries()) {
    const ids = new Map(documents);
    assert.deepEqual(
      [ids.size, new Set(pairs.map(([q]) => q)).size, pairs.length],
      i ? [900, 300, 339] : [82, 35, 170],
    );
    for (const [q, d] of pairs) assert(queries[q] && ids.has(d));
  }
  if (mode === '--export') {
    // Give external engines only the questions in order, never the judgments.
    const inputs = sets.map(({ pairs, ...set }) => ({
      ...set,
      ids: [...new Set(pairs.map(([query]) => query))],
    }));
    process.stdout.write(JSON.stringify(inputs));
  } else {
    const reports = [];
    if (!mode || mode === '--preloaded') {
      for (const set of sets)
        reports.push(
          await scorePublicRetrieval(set, mode ? 'preloaded' : 'local'),
        );
    } else {
      const { engine, runs }: { engine: string; runs: Run[] } = JSON.parse(
        await readFile(mode, 'utf8'),
      );
      assert(
        Array.isArray(runs) &&
          runs.length === sets.length &&
          runs.every(Boolean),
        'Incomplete external results',
      );
      for (const [i, set] of sets.entries())
        reports.push(await scorePublicRetrieval(set, { engine, run: runs[i] }));
    }
    process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
  }
}
