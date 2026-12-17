import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import corpus from '../fixtures/knowledge-retrieval.json' with { type: 'json' };
import independent from '../fixtures/knowledge-retrieval-independent.json' with {
  type: 'json',
};
import {
  benchmarkStation,
  scoreRetrieval,
} from '../knowledge-retrieval-bench.js';

import { scorePublicRetrieval } from '../knowledge-retrieval-public.js';

const temp = trackTempDirs();

test('real local folder recall finds supporting text for at least 95% of answerable questions', async () => {
  const run = await benchmarkStation(temp('station-retrieval-proof-'));
  const score = scoreRetrieval(run);
  expect(score.documents).toBe(30);
  expect(score.answerable).toBe(28);
  expect(score.negatives).toBe(5);
  expect(score.evidenceInTopFive / score.answerable).toBeGreaterThanOrEqual(
    0.95,
  );
  expect(score.unwantedResults).toBe(0);
}, 60000);

test('multilingual questions reach supporting passages with bounded noise', async () => {
  const run = await benchmarkStation(
    temp('station-retrieval-independent-'),
    independent,
  );
  const score = scoreRetrieval(run, independent);
  expect(score.answerable).toBe(54);
  expect(score.negatives).toBe(20);
  expect(score.first).toBeGreaterThanOrEqual(50);
  expect(score.evidenceInTopFive).toBeGreaterThanOrEqual(52);
  expect(score.unwantedResults).toBeLessThanOrEqual(11);
}, 60000);

function perfect() {
  const documents: Record<string, string> = corpus.documents;
  return {
    engine: 'Fixture',
    corpusSha256: createHash('sha256')
      .update(JSON.stringify(documents))
      .digest('hex'),
    rows: corpus.cases.map(([title, query], i) => ({
      query: query!,
      ms: i,
      hits: title ? [{ title, excerpt: documents[title] }] : [],
    })),
  };
}

test('scores rank, evidence, irrelevant results and nearest-rank latency independently', () => {
  const run = perfect();
  run.rows[0].hits[0].excerpt = 'Decision';
  run.rows[1].hits.unshift(...run.rows[2].hits);
  run.rows.at(-1)!.hits = run.rows[0].hits;
  expect(scoreRetrieval(run)).toMatchObject({
    first: 27,
    topFive: 28,
    evidenceInTopFive: 27,
    unwantedResults: 1,
    p95Ms: 31,
    misses: [run.rows[0].query, run.rows.at(-1)!.query],
  });
});

test('a competing run must include every question in order and verifiable citations', () => {
  const run = perfect();
  expect(() => scoreRetrieval({ ...run, rows: run.rows.slice(0, -1) })).toThrow(
    /Incomplete/,
  );
  expect(() =>
    scoreRetrieval({ ...run, rows: [...run.rows].reverse() }),
  ).toThrow(/Invalid retrieval row/);
  expect(() => scoreRetrieval({ ...run, corpusSha256: 'other' })).toThrow(
    /Wrong retrieval corpus/,
  );
  run.rows[0].hits[0].excerpt = 'forged';
  expect(() => scoreRetrieval(run)).toThrow(/Unverifiable/);
  const invalid = perfect();
  invalid.rows.at(-1)!.ms = -1;
  expect(() => scoreRetrieval(invalid)).toThrow(/Invalid retrieval row/);
});

test('public scoring distinguishes a relevant result from complete recall and binds rows to the corpus', async () => {
  const documents: [string, string][] = [
    ['1', 'first'],
    ['2', 'second'],
    ['3', 'other'],
  ];
  const pairs: [string, string][] = [
    ['a', '1'],
    ['a', '2'],
    ['b', '3'],
  ];
  const set = {
    name: 'Judgments',
    documents,
    queries: { a: 'one', b: 'two' },
    pairs,
  };
  const run = {
    name: set.name,
    corpusSha256: createHash('sha256')
      .update(JSON.stringify(documents))
      .digest('hex'),
    rows: [
      { id: 'a', query: 'one', hits: ['3', '2'], ms: 3 },
      { id: 'b', query: 'two', hits: [], ms: 1 },
    ],
  };
  expect(await scorePublicRetrieval(set, 'External', run)).toMatchObject({
    rank1: 0,
    hit5: 1,
    empty: 1,
    recall5: 0.25,
    mrr5: 0.25,
    ndcg5: 0.19343,
  });
  await expect(
    scorePublicRetrieval(set, 'External', { ...run, corpusSha256: 'other' }),
  ).rejects.toThrow();
  run.rows[0].hits = ['2', '2'];
  await expect(scorePublicRetrieval(set, 'External', run)).rejects.toThrow(
    /Invalid document IDs/,
  );
});
