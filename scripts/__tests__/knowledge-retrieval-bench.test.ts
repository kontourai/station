import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import corpus from '../fixtures/knowledge-retrieval.json' with { type: 'json' };
import {
  benchmarkStation,
  scoreRetrieval,
} from '../knowledge-retrieval-bench.js';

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

function perfect() {
  const documents: Record<string, string> = corpus.documents;
  return {
    engine: 'Fixture',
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
  run.rows[0].hits[0].excerpt = 'forged';
  expect(() => scoreRetrieval(run)).toThrow(/Unverifiable/);
  const invalid = perfect();
  invalid.rows.at(-1)!.ms = -1;
  expect(() => scoreRetrieval(invalid)).toThrow(/Invalid retrieval row/);
});
