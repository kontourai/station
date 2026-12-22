import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../src-server/domain/file-storage-adapter.js';
import corpus from '../fixtures/knowledge-retrieval.json' with { type: 'json' };
import challenge from '../fixtures/knowledge-retrieval-challenge.json' with {
  type: 'json',
};
import independent from '../fixtures/knowledge-retrieval-independent.json' with {
  type: 'json',
};
import missing from '../fixtures/knowledge-retrieval-missing.json' with {
  type: 'json',
};
import replication from '../fixtures/knowledge-retrieval-replication.json' with {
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

// Keep both the first blind trial and its independent replication. Check
// support alongside noise so abstaining indiscriminately cannot pass.
test.each([
  {
    name: 'challenge',
    notes: challenge,
    first: 57,
    supported: 60,
    negatives: 36,
    unwanted: 15,
  },
  {
    name: 'replication',
    notes: replication,
    first: 47,
    supported: 47,
    negatives: 27,
    unwanted: 10,
  },
  {
    name: 'missing facts',
    notes: missing,
    first: 85,
    supported: 86,
    negatives: 71,
    unwanted: 36,
  },
])(
  '$name keeps supported passages while rejecting more missing facts than the original search',
  async ({ notes, first, supported, negatives, unwanted }) => {
    const run = await benchmarkStation(
      temp('station-retrieval-regression-'),
      notes,
    );
    const score = scoreRetrieval(run, notes);
    expect(score.answerable).toBe(supported);
    expect(score.negatives).toBe(negatives);
    expect(score.first).toBeGreaterThanOrEqual(first);
    expect(score.evidenceInTopFive).toBe(supported);
    expect(score.unwantedResults).toBeLessThanOrEqual(unwanted);
  },
  60000,
);

test('preloaded and live searches return the same ranked citations on repeated lookups', async () => {
  const notes = {
    documents: Object.fromEntries(
      Array.from({ length: 64 }, (_, i) => [
        `${i}.md`,
        [
          'The canyon observatory has a silver telescope.',
          'An old telescope sits in storage.',
        ][i] ?? `Outpost ${i} has a sundial.`,
      ]),
    ),
    cases: [
      ['0.md', 'silver telescope', 'silver telescope'],
      [null, 'compass', null],
      ['0.md', 'canyon observatory', 'canyon observatory'],
    ],
  };
  const live = await benchmarkStation(temp('station-live-'), notes);
  const preloaded = await benchmarkStation(
    temp('station-preloaded-'),
    notes,
    true,
  );
  expect(scoreRetrieval(live, notes)).toMatchObject({
    engine: 'Station local',
    first: 2,
    evidenceInTopFive: 2,
    unwantedResults: 0,
  });
  expect(live.rows[0].hits.map((hit) => hit.title)).toEqual(['0.md', '1.md']);
  expect(preloaded.engine).toBe('Station preloaded');
  expect(preloaded.rows.map((row) => row.hits)).toEqual(
    live.rows.map((row) => row.hits),
  );
});

test('the public scorer refuses a skipped live read even when the preloaded notes would answer', async () => {
  const set = {
    name: 'Unavailable source',
    documents: [['1', 'The telescope is silver.']] as [string, string][],
    queries: { a: 'telescope' },
    pairs: [['a', '1']] as [string, string][],
  };
  const lease = vi
    .spyOn(FileStorageAdapter.prototype, 'withKnowledgeStoreRoot')
    .mockRejectedValue(new Error('Disconnected'));
  try {
    await expect(scorePublicRetrieval(set)).rejects.toThrow(
      'Incomplete source read',
    );
    await expect(scorePublicRetrieval(set, 'preloaded')).resolves.toMatchObject(
      { engine: 'Station preloaded', rank1: 1 },
    );
  } finally {
    lease.mockRestore();
  }
});

test('two-page questions retrieve both records from the same live folder', async () => {
  const pairs = [
    [
      'Who drives the Brookside spring backpack truck?',
      'page-059.md',
      'page-060.md',
    ],
    [
      'Which dock gets the Brookside winter coats?',
      'page-061.md',
      'page-062.md',
    ],
    [
      'What color are the life jackets for the novice rowing race?',
      'page-063.md',
      'page-064.md',
    ],
    [
      'What inspection date applies to the novice sailing boat?',
      'page-066.md',
      'page-065.md',
    ],
    [
      'Where is the signed checklist for the Atlas audit key?',
      'page-017.md',
      'page-019.md',
    ],
    [
      'Which shelf should I use for the RAW originals from Camera A?',
      'page-021.md',
      'page-024.md',
    ],
  ] as const;
  const run = await benchmarkStation(temp('station-retrieval-pairs-'), {
    documents: missing.documents,
    cases: pairs.map(([query]) => [null, query, null]),
  });
  expect(run.rows).toHaveLength(pairs.length);
  for (const [index, [query, first, second]] of pairs.entries()) {
    const row = run.rows[index];
    expect(row.query).toBe(query);
    expect(
      row.hits.slice(0, 5).map((hit) => hit.title),
      query,
    ).toEqual(expect.arrayContaining([first, second]));
  }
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
  expect(
    await scorePublicRetrieval(set, { engine: 'External', run }),
  ).toMatchObject({
    firstQueryMs: 3,
    p50Ms: 1,
    p95Ms: 3,
    rank1: 0,
    hit5: 1,
    empty: 1,
    recall5: 0.25,
    mrr5: 0.25,
    ndcg5: 0.19343,
  });
  await expect(
    scorePublicRetrieval(set, {
      engine: 'External',
      run: { ...run, corpusSha256: 'other' },
    }),
  ).rejects.toThrow();
  run.rows[0].hits = ['2', '2'];
  await expect(
    scorePublicRetrieval(set, { engine: 'External', run }),
  ).rejects.toThrow(/Invalid document IDs/);
});
